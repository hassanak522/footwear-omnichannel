import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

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
   currency:true,
   grossPaisa:true,
   deductionPaisa:true,
   netPaisa:true
  }
 });

 if(employees.length===0)
  throw new ConflictException('Payroll has no employee records');

 let gross=0n;
 let deduction=0n;
 let net=0n;

 for(const employee of employees){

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

 const aggregate=await tx.hrPayrollCreditRecovery.aggregate({
  where:{disbursementId:funded.id},
  _sum:{amountPaisa:true}
 });

 const recovered=aggregate._sum.amountPaisa??0n;
 const outstanding=funded.amountPaisa-recovered;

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
   outstandingPaisa:(outstanding-line.amountPaisa).toString()
  }
 );

 return record;
}
