import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 loadUnifiedCreditBalance
} from './hr-payroll-credit-execution';

import {
 assertPayrollAccountingPeriod
} from './hr-payroll-accounting-period';

type Tx=Prisma.TransactionClient;

function identifier(value:unknown):string {

 if(typeof value!=='string'||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
  throw new BadRequestException('Invalid identifier');

 return value.toLowerCase();
}

function requiredText(
 value:unknown,
 minimum:number,
 maximum:number,
 label:string
):string {

 if(typeof value!=='string')
  throw new BadRequestException(label+' required');

 const text=value.trim();

 if(text.length<minimum||text.length>maximum)
  throw new BadRequestException(label+' length invalid');

 return text;
}

function paisa(value:unknown):bigint {

 if(typeof value!=='string'||
    !/^[1-9][0-9]{0,18}$/.test(value))
  throw new BadRequestException(
   'Amount must be a positive integer paisa string'
  );

 const amount=BigInt(value);

 if(amount>9223372036854775807n)
  throw new BadRequestException('Amount exceeds monetary capacity');

 return amount;
}

function paymentMethod(value:unknown):string {

 if(typeof value!=='string'||
    !['BANK_TRANSFER','CASH','CHEQUE','OTHER'].includes(value))
  throw new BadRequestException('Invalid payment method');

 return value;
}

function paymentDate(value:unknown):Date {

 if(typeof value!=='string'||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value))
  throw new BadRequestException(
   'Payment timestamp must be UTC ISO-8601'
  );

 const date=new Date(value);

 if(!Number.isFinite(date.getTime())||
    date.getTime()>Date.now())
  throw new BadRequestException('Invalid payment timestamp');

 return date;
}

function independent(
 actorId:string,
 participants:string[]
){

 if(participants.includes(actorId))
  throw new ForbiddenException(
   'Independent financial execution actor required'
  );
}

async function audit(
 tx:Tx,
 actorId:string,
 action:string,
 entityType:string,
 entityId:string,
 after:Prisma.InputJsonValue
){

 await tx.auditLog.create({
  data:{
   actorId,
   action,
   entityType,
   entityId,
   after
  }
 });
}

export async function preparePayrollAuthorization(
 tx:Tx,
 actorId:string,
 body:any
){

 const reviewId=identifier(body?.reviewId);
 const reason=requiredText(body?.reason,5,2000,'Reason');

 const review=await tx.hrPayrollReview.findUnique({
  where:{id:reviewId},
  include:{
   authorization:true,
   submission:{
    include:{
     run:{
      include:{seal:true}
     }
    }
   }
  }
 });

 if(!review)
  throw new NotFoundException('Payroll review unavailable');

 if(review.decision!=='APPROVED')
  throw new ConflictException('Approved payroll review required');

 const submission=review.submission;
 const run=submission.run;

 independent(actorId,[
  review.reviewedById,
  submission.submittedById,
  run.calculatedById
 ]);

 if(review.authorization){

  if(review.authorization.authorizedById===actorId&&
     review.authorization.reason===reason)
   return review.authorization;

  throw new ConflictException('Payroll already authorized');
 }

 if(!run.seal)
  throw new ConflictException('Sealed payroll required');

 const newer=await tx.hrPayrollRun.findFirst({
  where:{
   periodId:run.periodId,
   version:{gt:run.version}
  },
  select:{id:true}
 });

 if(newer)
  throw new ConflictException('Payroll run superseded');

 const previous=await tx.hrPayrollAuthorization.findUnique({
  where:{periodId:run.periodId}
 });

 if(previous)
  throw new ConflictException('Payroll period already authorized');

 const employees=await tx.hrPayrollEmployee.findMany({
  where:{runId:run.id},
  select:{
   id:true,
   employeeId:true,
   locationId:true,
   currency:true,
   grossPaisa:true,
   deductionPaisa:true,
   netPaisa:true,
   calculationSnapshot:true,
   lines:{
    select:{
     id:true,
     kind:true,
     code:true,
     amountPaisa:true,
     sourceReference:true
    }
   }
  }
 });

 if(employees.length===0)
  throw new ConflictException('Payroll has no employee records');

 let gross=0n;
 let deduction=0n;
 let net=0n;

 const employeeIdentities=new Set<string>();

 const accountingLocations=new Set<string>();

 const recoveryInstallments=new Set<string>();

 const recoveryByDisbursement=
  new Map<string,bigint>();

 let reconciledLineCount=0;

 let reconciledRecoveryCount=0;

 for(const employee of employees){

  if(employeeIdentities.has(employee.employeeId)){
   throw new ConflictException(
    'Duplicate employee in sealed payroll run'
   );
  }

  employeeIdentities.add(employee.employeeId);

  accountingLocations.add(
   identifier(employee.locationId)
  );

  if(!employee.lines.length){
   throw new ConflictException(
    'Payroll employee has no sealed calculation lines'
   );
  }

  const sourceIdentities=new Set<string>();

  let lineGross=0n;

  let lineDeduction=0n;

  const snapshot=employee.calculationSnapshot as any;

  const recoveryEvidence=
   snapshot?.fundedCreditEvidence;

  if(
   recoveryEvidence!==undefined&&
   !Array.isArray(recoveryEvidence)
  ){
   throw new ConflictException(
    'Invalid funded credit evidence snapshot'
   );
  }

  const matchedRecoveries=new Set<string>();

  for(const line of employee.lines){

   const reference=String(
    line.sourceReference??''
   ).trim();

   if(
    !reference||
    reference!==line.sourceReference||
    sourceIdentities.has(reference)
   ){
    throw new ConflictException(
     'Invalid or duplicate payroll source reference'
    );
   }

   sourceIdentities.add(reference);

   if(line.amountPaisa<0n){
    throw new ConflictException(
     'Negative sealed payroll line amount'
    );
   }

   if(line.kind==='EARNING'){

    lineGross+=line.amountPaisa;

   }else if(line.kind==='DEDUCTION'){

    lineDeduction+=line.amountPaisa;

   }else{

    throw new ConflictException(
     'Unsupported sealed payroll line classification'
    );

   }

   const creditCode=[
    'LOAN_RECOVERY',
    'SALARY_ADVANCE_RECOVERY',
    'CREDIT_RECOVERY'
   ].includes(line.code);

   const creditReference=
    reference.startsWith('CREDIT_INSTALLMENT:');

   if(creditCode||creditReference){

    if(
     line.kind!=='DEDUCTION'||
     !creditReference||
     ![
      'LOAN_RECOVERY',
      'SALARY_ADVANCE_RECOVERY'
     ].includes(line.code)||
     line.amountPaisa<=0n
    ){
     throw new ConflictException(
      'Invalid funded credit recovery line'
     );
    }

    const installmentId=identifier(
     reference.slice('CREDIT_INSTALLMENT:'.length)
    );

    if(recoveryInstallments.has(installmentId)){
     throw new ConflictException(
      'Duplicate funded installment in payroll run'
     );
    }

    recoveryInstallments.add(installmentId);

    const matches=(recoveryEvidence??[]).filter(
     (entry:any)=>
      entry?.sourceReference===reference&&
      entry?.code===line.code&&
      String(entry?.amountPaisa)===
       line.amountPaisa.toString()
    );

    if(matches.length!==1){
     throw new ConflictException(
      'Funded credit recovery snapshot mismatch'
     );
    }

    const sealedRecovery=matches[0];

    const installment=
     await tx.hrPayrollCreditInstallment.findUnique({
      where:{id:installmentId},
      include:{
       financialRecovery:true,
       agreement:{
        include:{
         decision:true,
         disbursement:true
        }
       }
      }
     });

    if(
     !installment||
     installment.periodId!==run.periodId||
     installment.financialRecovery||
     installment.amountPaisa!==line.amountPaisa
    ){
     throw new ConflictException(
      'Scheduled recovery changed after payroll calculation'
     );
    }

    const agreement=installment.agreement;

    const funded=agreement.disbursement;

    if(
     !funded||
     agreement.employeeId!==employee.employeeId||
     agreement.decision?.decision!=='APPROVED'||
     !['LOAN','SALARY_ADVANCE'].includes(agreement.kind)||
     funded.amountPaisa!==agreement.principalPaisa||
     funded.currency!=='PKR'||
     sealedRecovery.agreementId!==agreement.id||
     sealedRecovery.disbursementId!==funded.id||
     sealedRecovery.installmentId!==installment.id||
     sealedRecovery.employeeId!==employee.employeeId||
     sealedRecovery.periodId!==run.periodId||
     sealedRecovery.creditKind!==agreement.kind||
     line.code!==(
      agreement.kind==='LOAN'
       ?'LOAN_RECOVERY'
       :'SALARY_ADVANCE_RECOVERY'
     )
    ){
     throw new ConflictException(
      'Current funded recovery identity mismatch'
     );
    }

    const balance=await loadUnifiedCreditBalance(
     tx,funded.id
    );

    if(
     balance.agreementId!==agreement.id||
     balance.principalPaisa!==funded.amountPaisa||
     line.amountPaisa>balance.outstandingPaisa||
     String(sealedRecovery.principalPaisa)!==
      balance.principalPaisa.toString()||
     String(sealedRecovery.previouslyRecoveredPaisa)!==
      balance.recoveredPaisa.toString()||
     String(sealedRecovery.outstandingBeforePaisa)!==
      balance.outstandingPaisa.toString()||
     String(sealedRecovery.projectedOutstandingPaisa)!==
      (
       balance.outstandingPaisa-line.amountPaisa
      ).toString()
    ){
     throw new ConflictException(
      'Funded credit balance changed. Recalculate and review payroll.'
     );
    }

    const cumulativeRecovery=
     (recoveryByDisbursement.get(funded.id)??0n)+
     line.amountPaisa;

    if(cumulativeRecovery>balance.outstandingPaisa){

     throw new ConflictException(
      'Combined payroll recoveries exceed funded credit balance'
     );

    }

    recoveryByDisbursement.set(
     funded.id,cumulativeRecovery
    );

    matchedRecoveries.add(reference);

    reconciledRecoveryCount++;

   }

   reconciledLineCount++;

  }

  if(
   (recoveryEvidence??[]).length!==
    matchedRecoveries.size
  ){
   throw new ConflictException(
    'Unmatched funded credit recovery evidence'
   );
  }

  if(
   lineGross!==employee.grossPaisa||
   lineDeduction!==employee.deductionPaisa||
   lineGross-lineDeduction!==employee.netPaisa
  ){
   throw new ConflictException(
    'Sealed payroll lines do not reconcile to employee totals'
   );
  }

  if(employee.currency!=='PKR'||
     employee.grossPaisa<0n||
     employee.deductionPaisa<0n||
     employee.netPaisa<0n||
     employee.grossPaisa-employee.deductionPaisa!==employee.netPaisa)
   throw new ConflictException('Payroll employee totals invalid');

  gross+=employee.grossPaisa;
  deduction+=employee.deductionPaisa;
  net+=employee.netPaisa;
 }

 if(
  gross<=0n||
  deduction<0n||
  net<0n||
  gross-deduction!==net
 ){
  throw new ConflictException(
   'Payroll authorization totals are invalid'
  );
 }

 const clock=await tx.$queryRaw<
  {authorizationAt:Date}[]
 >`
  SELECT
   clock_timestamp() AT TIME ZONE 'UTC'
   AS "authorizationAt"
 `;

 const authorizationAt=clock[0]?.authorizationAt;

 if(
  !(authorizationAt instanceof Date)||
  !Number.isFinite(authorizationAt.getTime())
 ){
  throw new ConflictException(
   'Database authorization clock unavailable'
  );
 }

 for(const locationId of accountingLocations){

  await assertPayrollAccountingPeriod(
   tx,
   locationId,
   authorizationAt
  );

 }

 const record=await tx.hrPayrollAuthorization.create({
  data:{
   reviewId,
   periodId:run.periodId,
   authorizedById:actorId,
   grossPaisa:gross,
   deductionPaisa:deduction,
   netPaisa:net,
   reason
  }
 });

 await audit(
  tx,actorId,
  'HR_PAYROLL_FINANCIALLY_AUTHORIZED',
  'HrPayrollAuthorization',
  record.id,
  {
   reviewId,
   periodId:run.periodId,
   grossPaisa:gross.toString(),
   deductionPaisa:deduction.toString(),
   netPaisa:net.toString(),
   reconciledEmployeeCount:employeeIdentities.size,
   reconciledLineCount,
   reconciledRecoveryCount,
   accountingLocations:[...accountingLocations],
   accountingPeriodCheckedAt:
    authorizationAt.toISOString(),
   reason
  }
 );

 return record;
}

export async function prepareSalaryPayment(
 tx:Tx,
 actorId:string,
 body:any
){

 const authorizationId=identifier(body?.authorizationId);
 const payrollEmployeeId=identifier(body?.payrollEmployeeId);
 const amount=paisa(body?.amountPaisa);
 const method=paymentMethod(body?.method);
 const reference=requiredText(
  body?.paymentReference,3,200,'Payment reference'
 );
 const evidence=requiredText(
  body?.evidence,10,2000,'Payment evidence'
 );
 const paidAt=paymentDate(body?.paidAt);

 const authorization=await tx.hrPayrollAuthorization.findUnique({
  where:{id:authorizationId},
  include:{
   review:{
    include:{
     submission:{include:{run:true}}
    }
   }
  }
 });

 if(!authorization)
  throw new NotFoundException('Payroll authorization unavailable');

 const review=authorization.review;
 const submission=review.submission;
 const run=submission.run;

 independent(actorId,[
  authorization.authorizedById,
  review.reviewedById,
  submission.submittedById,
  run.calculatedById
 ]);

 const employee=await tx.hrPayrollEmployee.findUnique({
  where:{id:payrollEmployeeId}
 });

 if(!employee||employee.runId!==run.id||
    employee.currency!=='PKR')
  throw new ConflictException('Authorized employee payroll unavailable');

 if(paidAt<authorization.createdAt)
  throw new ConflictException('Payment precedes authorization');

 const existing=await tx.hrPayrollSalaryPayment.findFirst({
  where:{
   paymentReference:{
    equals:reference,
    mode:'insensitive'
   }
  }
 });

 if(existing){

  if(existing.authorizationId===authorizationId&&
     existing.payrollEmployeeId===payrollEmployeeId&&
     existing.executedById===actorId&&
     existing.amountPaisa===amount&&
     existing.method===method&&
     existing.evidence===evidence&&
     existing.paidAt.getTime()===paidAt.getTime())
   return existing;

  throw new ConflictException('Payment reference already used');
 }

 const creditReference=await tx.hrPayrollCreditDisbursement.findFirst({
  where:{
   paymentReference:{
    equals:reference,
    mode:'insensitive'
   }
  }
 });

 if(creditReference)
  throw new ConflictException('Reference already used for employee credit');

 const aggregate=await tx.hrPayrollSalaryPayment.aggregate({
  where:{authorizationId,payrollEmployeeId},
  _sum:{amountPaisa:true}
 });

 const paid=aggregate._sum.amountPaisa??0n;
 const outstanding=employee.netPaisa-paid;

 if(amount>outstanding)
  throw new ConflictException('Payment exceeds outstanding salary');

 const record=await tx.hrPayrollSalaryPayment.create({
  data:{
   authorizationId,
   payrollEmployeeId,
   amountPaisa:amount,
   currency:'PKR',
   method,
   paymentReference:reference,
   evidence,
   executedById:actorId,
   paidAt
  }
 });

 await audit(
  tx,actorId,
  'HR_PAYROLL_SALARY_PAYMENT_RECORDED',
  'HrPayrollSalaryPayment',
  record.id,
  {
   authorizationId,
   payrollEmployeeId,
   amountPaisa:amount.toString(),
   outstandingPaisa:(outstanding-amount).toString(),
   paymentReference:reference
  }
 );

 return record;
}

export async function prepareCreditDisbursement(
 tx:Tx,
 actorId:string,
 body:any
){

 const agreementId=identifier(body?.agreementId);
 const amount=paisa(body?.amountPaisa);
 const method=paymentMethod(body?.method);
 const reference=requiredText(
  body?.paymentReference,3,200,'Payment reference'
 );
 const evidence=requiredText(
  body?.evidence,10,2000,'Payment evidence'
 );
 const disbursedAt=paymentDate(body?.disbursedAt);

 const agreement=await tx.hrPayrollCreditAgreement.findUnique({
  where:{id:agreementId},
  include:{
   decision:true,
   schedule:true,
   disbursement:true
  }
 });

 if(!agreement)
  throw new NotFoundException('Credit agreement unavailable');

 if(agreement.decision?.decision!=='APPROVED')
  throw new ConflictException('Approved credit agreement required');

 independent(actorId,[
  agreement.createdById,
  agreement.decision.decidedById
 ]);

 if(!['LOAN','SALARY_ADVANCE'].includes(agreement.kind))
  throw new ConflictException('Unsupported credit classification');

 if(agreement.disbursement){

  const previous=agreement.disbursement;

  if(previous.executedById===actorId&&
     previous.amountPaisa===amount&&
     previous.method===method&&
     previous.paymentReference===reference&&
     previous.evidence===evidence&&
     previous.disbursedAt.getTime()===disbursedAt.getTime())
   return previous;

  throw new ConflictException('Credit already disbursed');
 }

 if(amount!==agreement.principalPaisa)
  throw new ConflictException('Disbursement must equal approved principal');

 if(disbursedAt<agreement.decision.createdAt)
  throw new ConflictException('Disbursement precedes credit approval');

 const scheduled=agreement.schedule.reduce(
  (sum,row)=>sum+row.amountPaisa,0n
 );

 if(agreement.schedule.length!==agreement.installments||
    scheduled!==amount||
    agreement.schedule.some(row=>row.amountPaisa<=0n))
  throw new ConflictException('Credit repayment schedule invalid');

 const salaryReference=await tx.hrPayrollSalaryPayment.findFirst({
  where:{
   paymentReference:{
    equals:reference,
    mode:'insensitive'
   }
  }
 });

 const creditReference=await tx.hrPayrollCreditDisbursement.findFirst({
  where:{
   paymentReference:{
    equals:reference,
    mode:'insensitive'
   }
  }
 });

 if(salaryReference||creditReference)
  throw new ConflictException('Payment reference already used');

 const record=await tx.hrPayrollCreditDisbursement.create({
  data:{
   agreementId,
   amountPaisa:amount,
   currency:'PKR',
   method,
   paymentReference:reference,
   evidence,
   executedById:actorId,
   disbursedAt
  }
 });

 await audit(
  tx,actorId,
  'HR_PAYROLL_CREDIT_DISBURSEMENT_RECORDED',
  'HrPayrollCreditDisbursement',
  record.id,
  {
   agreementId,
   amountPaisa:amount.toString(),
   kind:agreement.kind,
   paymentReference:reference
  }
 );

 return record;
}

export async function prepareCreditRecovery(
 tx:Tx,
 actorId:string,
 body:any
){

 const authorizationId=identifier(body?.authorizationId);
 const installmentId=identifier(body?.installmentId);
 const payrollLineId=identifier(body?.payrollLineId);
 const evidence=requiredText(
  body?.evidence,10,2000,'Recovery evidence'
 );

 if(evidence.startsWith(
  'ATOMIC_PAYROLL_AUTHORIZATION:'
 )){

  throw new ConflictException(
   'Reserved atomic payroll evidence reference'
  );

 }

 const authorization=await tx.hrPayrollAuthorization.findUnique({
  where:{id:authorizationId},
  include:{
   review:{
    include:{
     submission:{include:{run:true}}
    }
   }
  }
 });

 if(!authorization)
  throw new NotFoundException('Payroll authorization unavailable');

 const review=authorization.review;
 const submission=review.submission;
 const run=submission.run;

 independent(actorId,[
  authorization.authorizedById,
  review.reviewedById,
  submission.submittedById,
  run.calculatedById
 ]);

 const installment=await tx.hrPayrollCreditInstallment.findUnique({
  where:{id:installmentId},
  include:{
   financialRecovery:true,
   agreement:{
    include:{disbursement:true}
   }
  }
 });

 if(!installment||
    installment.periodId!==authorization.periodId)
  throw new ConflictException('Authorized installment unavailable');

 const agreement=installment.agreement;
 const funded=agreement.disbursement;

 if(!funded||funded.currency!=='PKR')
  throw new ConflictException('Funded credit required');

 if(funded.disbursedAt>authorization.createdAt)
  throw new ConflictException('Credit funding follows authorization');

 if(installment.financialRecovery){

  const previous=installment.financialRecovery;

  if(previous.authorizationId===authorizationId&&
     previous.payrollLineId===payrollLineId&&
     previous.recordedById===actorId&&
     previous.evidence===evidence)
   return previous;

  throw new ConflictException('Installment already recovered');
 }

 const line=await tx.hrPayrollLine.findUnique({
  where:{id:payrollLineId}
 });

 if(!line)
  throw new NotFoundException('Payroll deduction line unavailable');

 const employee=await tx.hrPayrollEmployee.findUnique({
  where:{id:line.payrollEmployeeId}
 });

 if(!employee||
    employee.runId!==run.id||
    employee.employeeId!==agreement.employeeId||
    employee.currency!=='PKR')
  throw new ConflictException('Recovery employee evidence mismatch');

 const code=agreement.kind==='LOAN'
  ?'LOAN_RECOVERY'
  :'SALARY_ADVANCE_RECOVERY';

 if(!['LOAN','SALARY_ADVANCE'].includes(agreement.kind)||
    line.kind!=='DEDUCTION'||
    line.code!==code||
    line.sourceReference!=='CREDIT_INSTALLMENT:'+installment.id||
    line.amountPaisa!==installment.amountPaisa||
    line.amountPaisa<=0n)
  throw new ConflictException('Recovery deduction evidence invalid');

 const balance=await loadUnifiedCreditBalance(
  tx,funded.id
 );

 if(
  balance.agreementId!==agreement.id||
  balance.principalPaisa!==funded.amountPaisa
 ){
  throw new ConflictException(
   'Funded recovery balance identity mismatch'
  );
 }

 const outstanding=balance.outstandingPaisa;

 if(line.amountPaisa>outstanding)
  throw new ConflictException('Recovery exceeds outstanding principal');

 const record=await tx.hrPayrollCreditRecovery.create({
  data:{
   authorizationId,
   installmentId,
   payrollLineId,
   disbursementId:funded.id,
   amountPaisa:line.amountPaisa,
   currency:'PKR',
   evidence,
   recordedById:actorId
  }
 });

 await audit(
  tx,actorId,
  'HR_PAYROLL_CREDIT_RECOVERY_RECORDED',
  'HrPayrollCreditRecovery',
  record.id,
  {
   authorizationId,
   installmentId,
   payrollLineId,
   amountPaisa:line.amountPaisa.toString(),
   outstandingPaisa:(outstanding-line.amountPaisa).toString(),
   previouslyPayrollRecoveredPaisa:
    balance.payrollRecoveredPaisa.toString(),
   previouslySettlementRecoveredPaisa:
    balance.settlementRecoveredPaisa.toString(),
   unifiedOutstandingBeforePaisa:
    balance.outstandingPaisa.toString()
  }
 );

 return record;
}
