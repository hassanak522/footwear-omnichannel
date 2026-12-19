import {
 prepareDocumentaryEntitlement,
 decideDocumentaryEntitlement,
 documentaryEntitlementRegister
} from './hr-payroll-documentary-entitlement';

import {
 reviewPayrollPaymentEvidence,
 payrollPaymentEvidenceRegister
} from './hr-payroll-payment-evidence';

import {
 executeWithFundingInstruction
} from './hr-payroll-atomic-funding';

import {
 requestFundingInstruction,
 decideFundingInstruction,
 fundingInstructionRegister
} from './hr-payroll-funding-instructions';

import {
 persistAtomicPayrollRecoveries
} from './hr-payroll-atomic-recovery';

import {
 submitCollectionEvidence,
 decideCollectionEvidence,
 collectionEvidenceRegister
} from './hr-payroll-collection-evidence';
import {
 assertPayrollOperationEnabled
} from './hr-payroll-activation-controls';
import {
 payrollActivationStatus,
 requestPayrollActivation,
 decidePayrollActivation,
 authorizeOwnerPayrollRelease,
 suspendPayrollOperation
} from './hr-payroll-activation-controls';
import {
 prepareCertifiedSettlementApproval
} from './hr-payroll-settlement-final-approval';

import {
 prepareSettlementCertification,
 decideSettlementCertification,
 settlementCertificationStatus
} from './hr-payroll-settlement-certification';

import {
 createVerifiedSettlementProposal
} from './hr-payroll-settlement-proposal-integration';

import {
 settlementFinancialReadiness
} from './hr-payroll-settlement-readiness';

import {
 prepareSettlementCreditAllocation,
 decideSettlementCreditAllocation
} from './hr-payroll-settlement-allocation';

import {
 prepareSettlementReceivableCollection
} from './hr-payroll-settlement-receivable';

import {
 prepareSettlementVerification,
 reviewSettlementVerification,
 settlementVerificationDetail
} from './hr-payroll-settlement-verification';

import {
 calculateSettlementEntitlements
} from './hr-payroll-settlement-calculation';

import {
 loadSettlementFinancialEvidence
} from './hr-payroll-settlement-evidence';

import {
 validatePayrollAccountMapping as validateR13BridgeMapping
} from './hr-payroll-accounting-mapping';

import {
 proposeSettlement,
 decideSettlement,
 recordSettlementPayment
} from './hr-payroll-settlement-execution';

import {
 proposePayrollFunding,
 decidePayrollFunding
} from './hr-payroll-funding-execution';

import {
 preparePayrollAuthorization,
 prepareSalaryPayment,
 prepareCreditDisbursement,
 prepareCreditRecovery
} from './hr-payroll-monetary-handlers';

import {
 recordStatutoryRemittance
} from './hr-payroll-remittance-execution';

import {
 prepareStatutoryRecognitionWrites
} from './hr-payroll-statutory-recognition';

import {
 payrollAccountMappingReadiness
} from './hr-payroll-accounting-mapping';

import {
 Controller,
 Get,
 Post,
 Body,
 Query,
 Header,
 UseGuards,
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Db} from './db';

import {
 CurrentUser,
 JwtAuthGuard,
 RolesGuard,
 Roles,
 Principal
} from './auth';

function uuid(v:unknown):string {
 if(typeof v!=='string'||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
  throw new BadRequestException('Invalid identifier');

 return v;
}

function reason(v:unknown):string {
 if(typeof v!=='string'||
    v.trim().length<5||
    v.trim().length>2000)
  throw new BadRequestException(
   'Reason must contain 5 to 2000 characters'
  );

 return v.trim();
}

function serialize(v:unknown) {
 return JSON.parse(JSON.stringify(v,(_,x)=>
  typeof x==='bigint'?x.toString():x
 ));
}

@Controller('hr/payroll/execution')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN')
export class HrPayrollExecutionController {

 @Header('Cache-Control','private, no-store')
 @Post('settlement-collection-submissions')
 @Roles(
  'SUPER_ADMIN',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 async submitSettlementCollection(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return this.execute(async tx=>

   serialize(
    await submitCollectionEvidence(
     tx,actor.id,body
    )
   )

  );

 }

 @Header('Cache-Control','private, no-store')
 @Get('settlement-collection-submissions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async settlementCollectionRegister(
  @Query('approvalId') approvalId:string
 ){

  return serialize(

   await collectionEvidenceRegister(
    this.db,approvalId
   )

  );

 }



 @Header('Cache-Control','private, no-store')
 @Post('settlement-receivable-collections')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async executeSettlementReceivableCollection(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return this.execute(async tx=>

   serialize(
    await decideCollectionEvidence(
     tx,
     actor.id,
     body
    )
   )

  );

 }



 @Header('Cache-Control','private, no-store')
 @Get('documentary-entitlements')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','FINANCE_MANAGER')
 async documentaryEntitlements(
  @Query('proposalId') proposalId:string
 ){

  return this.execute(async tx=>
   serialize(
    await documentaryEntitlementRegister(
     tx,proposalId
    )
   )
  );

 }

 @Header('Cache-Control','private, no-store')
 @Post('documentary-entitlements')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER')
 async prepareDocumentaryEntitlement(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return this.execute(async tx=>
   serialize(
    await prepareDocumentaryEntitlement(
     tx,actor.id,body
    )
   )
  );

 }

 @Header('Cache-Control','private, no-store')
 @Post('documentary-entitlement-decisions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async decideDocumentaryEntitlement(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return this.execute(async tx=>
   serialize(
    await decideDocumentaryEntitlement(
     tx,actor.id,body
    )
   )
  );

 }

 @Get('activation-controls')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async activationControls(@CurrentUser() actor:Principal){
  return this.db.$transaction(async tx=>{
   const status=await payrollActivationStatus(tx);
   const dependencies=await tx.$queryRaw<any[]>`
    SELECT "operation","requiredOperation","cycleDetected","dependencyAuthorized","dependencyStatus"
    FROM "HrPayrollReleaseDependencyEvidence" ORDER BY "operation","requiredOperation"
   `;
   return serialize({...status,dependencies,actorId:actor.id});
  });
 }

 @Post('activation-requests')
 @Roles('SUPER_ADMIN')
 async activationRequest(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){

  return this.execute(
   tx=>requestPayrollActivation(tx,actor.id,body)
  );

 }

 @Post('activation-decisions')
 @Roles('SUPER_ADMIN')
 async activationDecision(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){

  return this.execute(
   tx=>decidePayrollActivation(tx,actor.id,body)
  );

 }

 @Post('owner-activation')
 @Roles('SUPER_ADMIN')
 async ownerActivation(@Body() body:any,@CurrentUser() actor:Principal){
  return this.execute(tx=>authorizeOwnerPayrollRelease(tx,actor,body),60000);
 }

 @Post('emergency-suspensions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async emergencySuspension(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){

  return this.execute(
   tx=>suspendPayrollOperation(tx,actor.id,body)
  );

 }



 constructor(private readonly db:Db){}

 private async execute<T>(
  fn:(tx:any)=>Promise<T>,timeout=5000
 ):Promise<T>{

  try {

   return await this.db.$transaction(async tx=>{

    const changed=await tx.$executeRaw`
     UPDATE "HrPayrollWriteGuard"
     SET version=version+1
     WHERE id=1
    `;

    if(changed!==1)
     throw new ConflictException(
      'Payroll serialization guard unavailable'
     );

    return fn(tx);

   },{isolationLevel:'Serializable',timeout});

  } catch(e:any){

   if(['P2002','P2003','P2004','P2010','P2034']
      .includes(e?.code))
    throw new ConflictException(
     'Payroll integrity conflict. Refresh before retrying.'
    );

   throw e;
  }
 }

 private blocked():never {
  throw new ConflictException(
   'Payroll monetary execution is not activated. '+
   'Accounting and reconciliation integration required.'
  );
 }

 @Header('Cache-Control','private, no-store')
 @Get('status')
 @Roles(
  'SUPER_ADMIN',
  'PAYROLL_MANAGER',
  'PAYROLL_OFFICER',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 status(){

  return {
   currency:'PKR',
   monetaryPrecision:'INTEGER_PAISA',
   submissionAvailable:true,
   independentReviewAvailable:true,
   financialAuthorizationAvailable:false,
   salaryPaymentAvailable:false,
   creditDisbursementAvailable:false,
   creditRecoveryAvailable:false,
   accountingPostingAvailable:false,
   financialActivation:false
  };
 }

 @Header('Cache-Control','private, no-store')
 @Get('workflow')
 @Roles(
  'SUPER_ADMIN',
  'PAYROLL_MANAGER',
  'PAYROLL_OFFICER',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 async workflow(@Query('runId') runId:string){

  const id=uuid(runId);

  return serialize(await this.db.$transaction(
   async tx=>{

    const run=await tx.hrPayrollRun.findUnique({
     where:{id},
     include:{seal:true,period:true}
    });

    if(!run)
     throw new NotFoundException(
      'Payroll run unavailable'
     );

    const submission=
     await tx.hrPayrollSubmission.findUnique({
      where:{runId:id},
      include:{
       review:{
        include:{authorization:true}
       }
      }
     });

    const newer=await tx.hrPayrollRun.findFirst({
     where:{
      periodId:run.periodId,
      version:{gt:run.version}
     },
     select:{id:true}
    });

    const totals=
     await tx.hrPayrollEmployee.aggregate({
      where:{runId:id},
      _count:{_all:true},
      _sum:{
       grossPaisa:true,
       deductionPaisa:true,
       netPaisa:true
      }
     });

    return {
     run,
     submission,
     totals,
     superseded:!!newer,
     sealed:!!run.seal,
     financialActivation:false
    };

   },{isolationLevel:'RepeatableRead'}
  ));
 }

 @Header('Cache-Control','private, no-store')
 @Post('submissions')
 @Roles(
  'SUPER_ADMIN',
  'PAYROLL_MANAGER',
  'PAYROLL_OFFICER'
 )
 async submit(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  const runId=uuid(body?.runId);
  const note=reason(body?.reason);

  return serialize(await this.execute(async tx=>{

   const run=await tx.hrPayrollRun.findUnique({
    where:{id:runId},
    include:{seal:true}
   });

   if(!run||!run.seal)
    throw new ConflictException(
     'Sealed payroll run required'
    );

   const existing=
    await tx.hrPayrollSubmission.findUnique({
     where:{runId}
    });

   if(existing){

    if(existing.submittedById===actor.id&&
       existing.reason===note)
     return existing;

    throw new ConflictException(
     'Payroll run already submitted'
    );
   }

   const record=
    await tx.hrPayrollSubmission.create({
     data:{
      runId,
      submittedById:actor.id,
      reason:note
     }
    });

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'HR_PAYROLL_SUBMITTED',
     entityType:'HrPayrollSubmission',
     entityId:record.id,
     after:{runId,reason:note}
    }
   });

   return record;

  }));
 }

 @Header('Cache-Control','private, no-store')
 @Post('reviews')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER')
 async review(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  const submissionId=uuid(body?.submissionId);
  const note=reason(body?.reason);
  const decision=body?.decision;

  if(!['APPROVED','REJECTED'].includes(decision))
   throw new BadRequestException(
    'Invalid review decision'
   );

  return serialize(await this.execute(async tx=>{

   const submission=
    await tx.hrPayrollSubmission.findUnique({
     where:{id:submissionId},
     include:{run:true,review:true}
    });

   if(!submission)
    throw new NotFoundException(
     'Payroll submission unavailable'
    );

   if(submission.submittedById===actor.id||
      submission.run.calculatedById===actor.id)
    throw new ForbiddenException(
     'Independent payroll reviewer required'
    );

   if(submission.review){

    if(submission.review.reviewedById===actor.id&&
       submission.review.decision===decision&&
       submission.review.reason===note)
     return submission.review;

    throw new ConflictException(
     'Payroll submission already reviewed'
    );
   }

   const record=await tx.hrPayrollReview.create({
    data:{
     submissionId,
     reviewedById:actor.id,
     decision,
     reason:note
    }
   });

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'HR_PAYROLL_REVIEWED',
     entityType:'HrPayrollReview',
     entityId:record.id,
     after:{
      submissionId,
      decision,
      reason:note
     }
    }
   });

   return record;

  }));
 }

 @Header('Cache-Control','private, no-store')
 @Get('salary-liabilities')
 @Roles(
  'SUPER_ADMIN',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 async salaryLiabilities(
  @Query('periodId') periodId:string
 ){

  const id=uuid(periodId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "HrPayrollSalaryLiabilityView"
   WHERE "periodId"=${id}::uuid
   ORDER BY "employeeId"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000)
   throw new ConflictException(
    'Salary liability register capacity exceeded'
   );

  return serialize({
   periodId:id,
   currency:'PKR',
   rows,
   financialActivation:false
  });
 }

 @Header('Cache-Control','private, no-store')
 @Get('credit-balances')
 @Roles(
  'SUPER_ADMIN',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 async creditBalances(
  @Query('employeeId') employeeId:string
 ){

  const id=uuid(employeeId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "HrPayrollCreditBalanceView"
   WHERE "employeeId"=${id}::uuid
   ORDER BY "agreementId"
   LIMIT 501
  ` as any[];

  if(rows.length>500)
   throw new ConflictException(
    'Employee credit register capacity exceeded'
   );

  return serialize({
   employeeId:id,
   currency:'PKR',
   rows,
   financialActivation:false
  });
 }

 @Header('Cache-Control','private, no-store')
 @Post('authorizations')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async authorize(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){



  return this.execute(async tx=>{

   await assertPayrollOperationEnabled(
    tx,'PAYROLL_AUTHORIZATION'
   );

   await assertPayrollOperationEnabled(
    tx,'STATUTORY_RECOGNITION'
   );

   const authorization=
    await preparePayrollAuthorization(
     tx,actor.id,body
    );

   const atomicRecoveries=
    await persistAtomicPayrollRecoveries(
     tx,
     actor.id,
     authorization.id
    );

   const statutory=
    await prepareStatutoryRecognitionWrites(
     tx,authorization.id
    );

   for(const liability of statutory.pending){

    const record=
     await tx.hrPayrollStatutoryLiability.create({
      data:liability
     });

    await tx.auditLog.create({
     data:{
      actorId:actor.id,
      action:'HR_PAYROLL_STATUTORY_LIABILITY_RECOGNIZED',
      entityType:'HrPayrollStatutoryLiability',
      entityId:record.id,
      after:{
       authorizationId:authorization.id,
       category:liability.category,
       contributionKind:liability.contributionKind,
       amountPaisa:liability.amountPaisa.toString(),
       sourceReference:liability.sourceReference
      }
     }
    });

   }

   return serialize({
    authorization,
    creditRecoveriesCreated:
     atomicRecoveries.created,
    creditRecoveredPaisa:
     atomicRecoveries.recoveredPaisa,
    statutoryLiabilitiesCreated:
     statutory.pending.length,
    statutoryLiabilitiesExisting:
     statutory.existingLiabilities,
    accountingPostingAuthorized:false
   });

  });

 }

 @Header('Cache-Control','private, no-store')
 @Post('salary-payments')
 @Roles('SUPER_ADMIN','FINANCE_OFFICER')
 async salaryPayment(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){



  return this.execute(async tx=>{

   await assertPayrollOperationEnabled(tx,'SALARY_PAYMENT');

   return serialize(
    await executeWithFundingInstruction(
     tx,
     actor.id,
     'PAYROLL_SALARY_PAYMENT',
     body,
     payload=>prepareSalaryPayment(
      tx,actor.id,payload
     )
    )
   );

  });

 }

 @Header('Cache-Control','private, no-store')
 @Post('credit-disbursements')
 @Roles('SUPER_ADMIN','FINANCE_OFFICER')
 async creditDisbursement(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){



  return this.execute(async tx=>{

   await assertPayrollOperationEnabled(tx,'CREDIT_DISBURSEMENT');

   return serialize(
    await executeWithFundingInstruction(
     tx,
     actor.id,
     'PAYROLL_CREDIT_DISBURSEMENT',
     body,
     payload=>prepareCreditDisbursement(
      tx,actor.id,payload
     )
    )
   );

  });

 }

 @Header('Cache-Control','private, no-store')
 @Post('credit-recoveries')
 @Roles('SUPER_ADMIN','FINANCE_OFFICER')
 async creditRecovery(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){



  return this.execute(async tx=>{

   await assertPayrollOperationEnabled(tx,'CREDIT_RECOVERY');

   return serialize(
    await prepareCreditRecovery(
     tx,actor.id,body
    )
   );

  });

 }


 @Header('Cache-Control','private, no-store')
 @Get('accounting-mapping')
 @Roles('SUPER_ADMIN')
 accountingMapping(
  @Query('locationId') rawLocationId:string
 ){

  const locationId=uuid(rawLocationId);

  return payrollAccountMappingReadiness(
   locationId
  );

 }



 @Header('Cache-Control','private, no-store')
 @Get('statutory-recognition')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async statutoryRecognition(
  @Query('authorizationId') rawAuthorizationId:string
 ){

  const authorizationId=uuid(
   rawAuthorizationId
  );

  return this.db.$transaction(
   async tx=>serialize(
    await prepareStatutoryRecognitionWrites(
     tx,
     authorizationId
    )
   ),
   {
    isolationLevel:'RepeatableRead',
    timeout:30000
   }
  );

 }





 @Header('Cache-Control','private, no-store')
 @Post('statutory-remittances')
 @Roles('SUPER_ADMIN','FINANCE_OFFICER')
 async statutoryRemittance(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){



  return this.execute(async tx=>{

   await assertPayrollOperationEnabled(tx,'STATUTORY_REMITTANCE');

   return serialize(
    await executeWithFundingInstruction(
     tx,
     actor.id,
     'PAYROLL_STATUTORY_REMITTANCE',
     body,
     payload=>recordStatutoryRemittance(
      tx,actor.id,payload
     )
    )
   );

  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('statutory-balances')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER','FINANCE_OFFICER')
 async statutoryBalances(
  @Query('periodId') rawPeriodId:string
 ){

  const periodId=uuid(rawPeriodId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "HrPayrollStatutoryBalanceView"
   WHERE "periodId"=${periodId}::uuid
   ORDER BY "employeeId","category","contributionKind"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000){
   throw new ConflictException(
    'Statutory register capacity exceeded'
   );
  }

  return serialize({
   periodId,
   currency:'PKR',
   rows,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('commission-recognition')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER','FINANCE_OFFICER')
 async commissionRecognition(
  @Query('periodId') rawPeriodId:string
 ){

  const periodId=uuid(rawPeriodId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "HrPayrollCommissionRecognitionView"
   WHERE "periodId"=${periodId}::uuid
   ORDER BY "employeeId","payrollLineId"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000){
   throw new ConflictException(
    'Commission register capacity exceeded'
   );
  }

  return serialize({
   periodId,
   currency:'PKR',
   rows,
   separateCommissionPaymentAuthorized:false,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('settlement-balances')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER','FINANCE_OFFICER')
 async settlementBalances(
  @Query('employeeId') rawEmployeeId:string
 ){

  const employeeId=uuid(rawEmployeeId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "HrPayrollSettlementBalanceView"
   WHERE "employeeId"=${employeeId}::uuid
   ORDER BY "settlementCaseId"
   LIMIT 501
  ` as any[];

  if(rows.length>500){
   throw new ConflictException(
    'Settlement register capacity exceeded'
   );
  }

  return serialize({
   employeeId,
   currency:'PKR',
   rows,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('journal-reconciliation')
 @Roles('SUPER_ADMIN')
 async journalReconciliation(
  @Query('locationId') rawLocationId:string
 ){

  const locationId=uuid(rawLocationId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "R13PayrollJournalReconciliation"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "postedAt" DESC,"reviewId"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000){
   throw new ConflictException(
    'Payroll journal register capacity exceeded'
   );
  }

  const reconciled=rows.filter(
   row=>row.reconciliationStatus==='JOURNAL_RECONCILED'
  ).length;

  return serialize({
   locationId,
   currency:'PKR',
   journalCount:rows.length,
   reconciledCount:reconciled,
   exceptionCount:rows.length-reconciled,
   rows,
   journalPostingAuthorized:false,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('monetary-accounting')
 @Roles('SUPER_ADMIN')
 async monetaryAccounting(
  @Query('locationId') rawLocationId:string
 ){

  const locationId=uuid(rawLocationId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "HrPayrollMonetaryAccountingRegister"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "eventType","sourceId"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000){
   throw new ConflictException(
    'Payroll monetary register capacity exceeded'
   );
  }

  const groups=new Map<string,{
   eventType:string;
   transactionCount:number;
   amountPaisa:bigint;
   reconciledPaisa:bigint;
   pendingEvidencePaisa:bigint;
   unreconciledPaisa:bigint;
  }>();

  for(const row of rows){

   if(row.currency!=='PKR'){
    throw new ConflictException(
     'Unsupported payroll accounting currency'
    );
   }

   const amount=BigInt(String(row.amountPaisa));

   if(amount<=BigInt(0)){
    throw new ConflictException(
     'Invalid payroll monetary accounting amount'
    );
   }

   const eventType=String(row.eventType);

   let group=groups.get(eventType);

   if(!group){

    group={
     eventType,
     transactionCount:0,
     amountPaisa:BigInt(0),
     reconciledPaisa:BigInt(0),
     pendingEvidencePaisa:BigInt(0),
     unreconciledPaisa:BigInt(0)
    };

    groups.set(eventType,group);

   }

   group.transactionCount++;
   group.amountPaisa+=amount;

   if(
    row.accountingStatus===
    'MONETARY_ACCOUNTING_RECONCILED'
   ){

    group.reconciledPaisa+=amount;

   }else{

    group.unreconciledPaisa+=amount;

    if(row.paymentEvidenceVerified!==true){
     group.pendingEvidencePaisa+=amount;
    }

   }

  }

  return serialize({
   locationId,
   currency:'PKR',
   transactionCount:rows.length,
   summaries:Array.from(groups.values()),
   rows,
   journalPostingAuthorized:false,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('accounting-release-readiness')
 @Roles('SUPER_ADMIN')
 async accountingReleaseReadiness(
  @Query('locationId') rawLocationId:string
 ){

  const locationId=uuid(rawLocationId);

  const result=await this.db.$transaction(
   async tx=>{

    const locations=await tx.$queryRaw`
     SELECT id,active
     FROM "Location"
     WHERE id=${locationId}::uuid
    ` as any[];

    if(locations.length!==1){
     throw new ConflictException(
      'Accounting location unavailable'
     );
    }

    const candidates=await tx.$queryRaw`
     SELECT
      "eventType",
      "bridgeStatus",
      COUNT(*) AS "eventCount"
     FROM "R13PayrollAccountingBridgeReadiness"
     WHERE "locationId"=${locationId}::uuid
     GROUP BY "eventType","bridgeStatus"
     ORDER BY "eventType","bridgeStatus"
    ` as any[];

    const monetary=await tx.$queryRaw`
     SELECT
      "eventType",
      "accountingStatus",
      COUNT(*) AS "eventCount",
      COALESCE(
       SUM("amountPaisa"),0
      )::TEXT AS "amountPaisa"
     FROM "HrPayrollMonetaryAccountingRegister"
     WHERE "locationId"=${locationId}::uuid
     GROUP BY "eventType","accountingStatus"
     ORDER BY "eventType","accountingStatus"
    ` as any[];

    const journals=await tx.$queryRaw`
     SELECT
      "eventType",
      "reconciliationStatus",
      COUNT(*) AS "journalCount"
     FROM "R13PayrollJournalReconciliation"
     WHERE "locationId"=${locationId}::uuid
     GROUP BY "eventType","reconciliationStatus"
     ORDER BY "eventType","reconciliationStatus"
    ` as any[];

    const operations=await tx.$queryRaw`
     SELECT *
     FROM "HrPayrollFinancialReleaseRegister"
     ORDER BY operation
    ` as any[];

    return {
     locationId,
     locationActive:locations[0].active===true,
     currency:'PKR',
     candidates,
     monetary,
     journals,
     operations,
     journalPostingAuthorized:false,
     financialActivation:false,
     releaseStatus:'CONTROLLED_ACTIVATION_REQUIRED'
    };

   },
   {
    isolationLevel:'RepeatableRead'
   }
  );

  return serialize(result);

 }

 @Header('Cache-Control','private, no-store')
 @Get('accounting-reconciliation')
 @Roles('SUPER_ADMIN')
 async accountingReconciliation(
  @Query('locationId') rawLocationId:string
 ){

  const locationId=uuid(rawLocationId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "R13PayrollAccountingReconciliation"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "eventAt" DESC,"sourceId"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000){
   throw new ConflictException(
    'Payroll accounting register capacity exceeded'
   );
  }

  return serialize({
   locationId,
   currency:'PKR',
   rows,
   journalPostingAuthorized:false,
   financialActivation:false
  });

 }



 @Header('Cache-Control','private, no-store')
 @Get('funding-register')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async fundingRegister(
  @Query('locationId') rawLocationId:string
 ){

  const locationId=uuid(rawLocationId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "R13PayrollFundingRegister"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "fundedAt" DESC,"sourceId"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000){
   throw new ConflictException(
    'Payroll funding register capacity exceeded'
   );
  }

  return serialize({
   locationId,
   currency:'PKR',
   rows,
   fundingExecutionAuthorized:false,
   journalPostingAuthorized:false,
   financialActivation:false
  });

 }



 @Header('Cache-Control','private, no-store')
 @Post('funding-proposals')
 @Roles('SUPER_ADMIN','FINANCE_OFFICER')
 async fundingProposal(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){



  return this.execute(async tx=>{

   // Documentary preparation only.

   return serialize(
    await proposePayrollFunding(tx,actor.id,body)
   );

  });

 }

 @Header('Cache-Control','private, no-store')
 @Post('funding-decisions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async fundingDecision(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){



  return this.execute(async tx=>{

   if(body?.decision!=='REJECTED'){await assertPayrollOperationEnabled(tx,'FUNDING_VERIFICATION');}

   return serialize(
    await decidePayrollFunding(tx,actor.id,body)
   );

  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('funding-proposals')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async fundingProposals(
  @Query('locationId') rawLocationId:string
 ){

  const locationId=uuid(rawLocationId);

  const rows=await this.db.hrPayrollFundingProposal.findMany({
   where:{locationId},
   include:{decision:true},
   orderBy:{createdAt:'desc'},
   take:501
  });

  if(rows.length>500){
   throw new ConflictException(
    'Funding proposal register capacity exceeded'
   );
  }

  return serialize({
   locationId,
   rows,
   financialActivation:false
  });

 }



 @Header('Cache-Control','private, no-store')
 @Post('settlement-proposals')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','FINANCE_OFFICER')
 async settlementProposal(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){



  return this.execute(async tx=>{

   // Documentary preparation only.

   return serialize(
    await proposeSettlement(tx,actor.id,body)
   );

  });

 }

 @Header('Cache-Control','private, no-store')
 @Post('settlement-decisions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async settlementDecision(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){

  // Rejection is non-monetary. All other decisions
  // remain subject to the financial execution gate.


  return this.execute(async tx=>{

   if(body?.decision!=='REJECTED'){await assertPayrollOperationEnabled(tx,'SETTLEMENT_APPROVAL');}

   return serialize(
    await decideSettlement(tx,actor.id,body)
   );

  });

 }

 @Header('Cache-Control','private, no-store')
 @Post('settlement-payments')
 @Roles('SUPER_ADMIN','FINANCE_OFFICER')
 async settlementPayment(
  @Body() body:any,
  @CurrentUser() actor:Principal
 ){



  return this.execute(async tx=>{

   await assertPayrollOperationEnabled(tx,'SETTLEMENT_PAYMENT');

   return serialize(
    await executeWithFundingInstruction(
     tx,
     actor.id,
     'PAYROLL_SETTLEMENT_PAYMENT',
     body,
     payload=>recordSettlementPayment(
      tx,actor.id,payload
     )
    )
   );

  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('settlement-proposals')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','FINANCE_MANAGER')
 async settlementProposals(
  @Query('settlementCaseId') rawCaseId:string
 ){

  const settlementCaseId=uuid(rawCaseId);

  const rows=
   await this.db.hrPayrollSettlementProposal.findMany({
    where:{settlementCaseId},
    include:{
     approval:{
      include:{payments:true}
     }
    },
    orderBy:{version:'desc'},
    take:101
   });

  if(rows.length>100){
   throw new ConflictException(
    'Settlement proposal register capacity exceeded'
   );
  }

  return serialize({
   settlementCaseId,
   currency:'PKR',
   rows,
   financialActivation:false
  });

 }



 @Header('Cache-Control','private, no-store')
 @Get('accounting-candidates')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async accountingCandidates(
  @Query('locationId') rawLocationId:string
 ){

  const locationId=uuid(rawLocationId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "R13PayrollAccountingCandidateRegister"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "eventAt" DESC,"eventType","sourceId"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000){
   throw new ConflictException(
    'Payroll accounting candidate capacity exceeded'
   );
  }

  return serialize({
   locationId,
   currency:'PKR',
   rows,
   journalPostingAuthorized:false,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('authorization-reconciliation')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async authorizationReconciliation(
  @Query('periodId') rawPeriodId:string
 ){

  const periodId=uuid(rawPeriodId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "R13PayrollAuthorizationReconciliation"
   WHERE "periodId"=${periodId}::uuid
   ORDER BY "employeeId","payrollEmployeeId"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000){
   throw new ConflictException(
    'Payroll reconciliation register capacity exceeded'
   );
  }

  return serialize({
   periodId,
   currency:'PKR',
   rows,
   journalPostingAuthorized:false,
   financialActivation:false
  });

 }



 @Header('Cache-Control','private, no-store')
 @Get('accounting-bridge')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async accountingBridge(
  @Query('locationId') rawLocationId:string,
  @Query('sourceId') rawSourceId:string,
  @Query('eventType') eventType:string
 ){

  const locationId=uuid(rawLocationId);
  const sourceId=uuid(rawSourceId);

  const allowed=[
   'PAYROLL_AUTHORIZATION',
   'PAYROLL_EMPLOYER_CONTRIBUTION',
   'PAYROLL_SALARY_PAYMENT',
   'PAYROLL_CREDIT_DISBURSEMENT',
   'PAYROLL_CREDIT_RECOVERY',
   'PAYROLL_STATUTORY_REMITTANCE'
  ];

  if(!allowed.includes(eventType)){
   throw new BadRequestException(
    'Unsupported payroll accounting event'
   );
  }

  return this.db.$transaction(async tx=>{

   const events=await tx.$queryRaw`
    SELECT *
    FROM "R13PayrollAccountingBridgeReadiness"
    WHERE "eventType"=${eventType}
    AND "sourceId"=${sourceId}::uuid
    AND "locationId"=${locationId}::uuid
    LIMIT 2
   ` as any[];

   if(events.length!==1){
    throw new ConflictException(
     'Unique payroll accounting candidate required'
    );
   }

   const event=events[0];

   const lines=await tx.$queryRaw`
    SELECT *
    FROM "R13PayrollR12LineAdapter"
    WHERE "eventType"=${eventType}
    AND "sourceId"=${sourceId}::uuid
    AND "locationId"=${locationId}::uuid
    ORDER BY "lineNumber"
   ` as any[];

   const dependencies=await tx.$queryRaw`
    SELECT *
    FROM "R13PayrollAccountingDependencyStatus"
    WHERE "eventType"=${eventType}
    AND "sourceId"=${sourceId}::uuid
   ` as any[];

   const funding=await tx.$queryRaw`
    SELECT *
    FROM "R13PayrollVerifiedFundingEvidence"
    WHERE "eventType"=${eventType}
    AND "sourceId"=${sourceId}::uuid
    AND "locationId"=${locationId}::uuid
   ` as any[];

   let accountMap:Record<string,string>={};
   let mappingReady=false;
   let mappingError:string|null=null;

   if(event.bridgeStatus==='BRIDGE_READY'){

    try{

     const roles=Array.from(
      new Set<string>(
       lines.map(line=>String(line.accountRole))
      )
     );

     accountMap=validateR13BridgeMapping(
      locationId,
      roles
     );

     mappingReady=true;

     for(const row of funding){

      if(
       accountMap[row.fundingAccountRole]
       !==row.fundingAccountCode
      ){
       mappingReady=false;
       mappingError=
        'Verified funding account differs from current mapping';
      }

     }

    }catch(error){

     mappingError=error instanceof Error
      ?error.message
      :'Account mapping unavailable';

    }

   }

   const dependenciesReady=dependencies.every(
    dependency=>dependency.dependencyPosted===true
   );

   return serialize({
    event,
    lines,
    accountMap,
    mappingReady,
    mappingError,
    funding,
    dependencies,
    dependenciesReady,
    journalPostingAuthorized:false,
    financialActivation:false
   });

  },{
   isolationLevel:'RepeatableRead',
   timeout:30000
  });

 }



 @Header('Cache-Control','private, no-store')
 @Get('posting-integrity')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async postingIntegrity(
  @Query('locationId') rawLocationId:string
 ){

  const locationId=uuid(rawLocationId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "R13PayrollPostingIntegrityRegister"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "eventAt" DESC,"eventType","sourceId"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000){
   throw new ConflictException(
    'Payroll posting integrity register capacity exceeded'
   );
  }

  return serialize({
   locationId,
   currency:'PKR',
   rows,
   journalPostingAuthorized:false,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('posted-journals')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async postedPayrollJournals(
  @Query('locationId') rawLocationId:string
 ){

  const locationId=uuid(rawLocationId);

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "R13PayrollPostedJournalRegister"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "postedAt" DESC,"eventType","sourceId"
   LIMIT 5001
  ` as any[];

  if(rows.length>5000){
   throw new ConflictException(
    'Payroll posted journal register capacity exceeded'
   );
  }

  return serialize({
   locationId,
   rows,
   journalPostingAuthorized:false,
   financialActivation:false
  });

 }



 @Header('Cache-Control','private, no-store')
 @Get('settlement-policies')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','FINANCE_MANAGER')
 async settlementPolicies(){

  const rows=await this.db.$queryRaw`
   SELECT *
   FROM "HrPayrollSettlementPolicyRegister"
   ORDER BY "version" DESC
   LIMIT 501
  ` as any[];

  if(rows.length>500){
   throw new ConflictException(
    'Settlement policy register capacity exceeded'
   );
  }

  return serialize({
   rows,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Post('settlement-policies')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER')
 async prepareSettlementPolicy(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  const integer=(value:unknown,min:number,max:number)=>{
   if(
    typeof value!=='number'||
    !Number.isInteger(value)||
    value<min||value>max
   ){
    throw new BadRequestException(
     'Invalid settlement policy integer'
    );
   }
   return value;
  };

  const boolean=(value:unknown)=>{
   if(typeof value!=='boolean'){
    throw new BadRequestException(
     'Explicit settlement policy boolean required'
    );
   }
   return value;
  };

  const effectiveFrom=body?.effectiveFrom;

  if(
   typeof effectiveFrom!=='string'||
   !/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)
  ){
   throw new BadRequestException(
    'Valid settlement policy effective date required'
   );
  }

  const parsed=new Date(effectiveFrom+'T00:00:00.000Z');

  if(
   !Number.isFinite(parsed.getTime())||
   parsed.toISOString().slice(0,10)!==effectiveFrom
  ){
   throw new BadRequestException(
    'Invalid settlement policy effective date'
   );
  }

  const salaryBasis=body?.salaryBasis;

  if(!['BASIC','RECURRING'].includes(salaryBasis)){
   throw new BadRequestException(
    'Invalid settlement salary basis'
   );
  }

  const salaryDivisor=integer(body?.salaryDivisor,1,31);

  const leaveEnabled=boolean(body?.leaveEncashmentEnabled);
  const leaveDays=integer(
   body?.leaveEncashmentMaximumDays,0,365
  );

  const gratuityEnabled=boolean(body?.gratuityEnabled);

  const serviceMonths=integer(
   body?.gratuityMinimumServiceMonths,0,600
  );

  const gratuityDays=integer(
   body?.gratuityDaysPerServiceYear,0,365
  );

  const noticeDays=integer(body?.noticePeriodDays,0,365);

  const creditEnabled=boolean(body?.creditRecoveryEnabled);

  const commissionEnabled=boolean(
   body?.commissionSettlementEnabled
  );

  const bonusEnabled=boolean(
   body?.bonusSettlementEnabled
  );

  const taxEnabled=boolean(body?.incomeTaxEnabled);

  const reference=body?.policyReference;

  if(
   typeof reference!=='string'||
   reference.trim().length<3||
   reference.trim().length>200
  ){
   throw new BadRequestException(
    'Valid settlement policy reference required'
   );
  }

  const explanation=reason(body?.reason);

  return this.execute(async tx=>{

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPayrollSettlementPolicy" (
     "version",
     "effectiveFrom",
     "salaryDivisor",
     "salaryBasis",
     "leaveEncashmentEnabled",
     "leaveEncashmentMaximumDays",
     "gratuityEnabled",
     "gratuityMinimumServiceMonths",
     "gratuityDaysPerServiceYear",
     "noticePeriodDays",
     "creditRecoveryEnabled",
     "commissionSettlementEnabled",
     "bonusSettlementEnabled",
     "incomeTaxEnabled",
     "policyReference",
     "reason",
     "preparedById"
    )
    VALUES (
     (
      SELECT COALESCE(MAX("version"),0)+1
      FROM "HrPayrollSettlementPolicy"
     ),
     ${effectiveFrom}::date,
     ${salaryDivisor}::integer,
     ${salaryBasis},
     ${leaveEnabled},
     ${leaveDays}::integer,
     ${gratuityEnabled},
     ${serviceMonths}::integer,
     ${gratuityDays}::integer,
     ${noticeDays}::integer,
     ${creditEnabled},
     ${commissionEnabled},
     ${bonusEnabled},
     ${taxEnabled},
     ${reference.trim()},
     ${explanation},
     ${actor.id}::uuid
    )
    RETURNING *
   ` as any[];

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'HR_SETTLEMENT_POLICY_PREPARED',
     entityType:'HrPayrollSettlementPolicy',
     entityId:rows[0].id,
     after:serialize(rows[0])
    }
   });

   return serialize({
    policy:rows[0],
    financialActivation:false
   });

  });

 }

 @Header('Cache-Control','private, no-store')
 @Post('settlement-policy-decisions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async decideSettlementPolicy(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  const policyId=uuid(body?.policyId);
  const decision=body?.decision;
  const explanation=reason(body?.reason);

  if(!['APPROVED','REJECTED'].includes(decision)){
   throw new BadRequestException(
    'Invalid settlement policy decision'
   );
  }

  return this.execute(async tx=>{

   const rows=await tx.$queryRaw`
    INSERT INTO "HrPayrollSettlementPolicyDecision" (
     "policyId",
     "decision",
     "reason",
     "decidedById"
    )
    VALUES (
     ${policyId}::uuid,
     ${decision},
     ${explanation},
     ${actor.id}::uuid
    )
    RETURNING *
   ` as any[];

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'HR_SETTLEMENT_POLICY_DECIDED',
     entityType:'HrPayrollSettlementPolicyDecision',
     entityId:rows[0].id,
     after:serialize(rows[0])
    }
   });

   return serialize({
    decision:rows[0],
    financialActivation:false
   });

  });

 }



 @Header('Cache-Control','private, no-store')
 @Get('settlement-financial-evidence')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','FINANCE_MANAGER')
 async settlementFinancialEvidence(
  @Query('settlementCaseId') rawSettlementCaseId:string
 ){

  const settlementCaseId=uuid(rawSettlementCaseId);

  const result=await this.db.$transaction(
   async tx=>loadSettlementFinancialEvidence(
    tx,
    settlementCaseId
   ),
   {
    isolationLevel:'RepeatableRead',
    timeout:30000
   }
  );

  return serialize(result);

 }



 @Header('Cache-Control','private, no-store')
 @Post('settlement-calculation')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','FINANCE_MANAGER')
 async settlementCalculation(
  @Body() body:any
 ){

  const settlementCaseId=uuid(
   body?.settlementCaseId
  );

  const result=await this.db.$transaction(
   async tx=>calculateSettlementEntitlements(
    tx,
    settlementCaseId,
    body
   ),
   {
    isolationLevel:'RepeatableRead',
    timeout:30000
   }
  );

  return serialize(result);

 }



 @Header('Cache-Control','private, no-store')
 @Post('settlement-verifications')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER')
 async submitSettlementVerification(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return this.execute(async tx=>
   serialize(
    await prepareSettlementVerification(
     tx,
     actor.id,
     body
    )
   )
  );

 }

 @Header('Cache-Control','private, no-store')
 @Post('settlement-verification-decisions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async decideSettlementVerification(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return this.execute(async tx=>
   serialize(
    await reviewSettlementVerification(
     tx,
     actor.id,
     body
    )
   )
  );

 }

 @Header('Cache-Control','private, no-store')
 @Get('settlement-verifications')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','FINANCE_MANAGER')
 async settlementVerificationRegister(
  @Query('settlementCaseId') rawSettlementCaseId:string
 ){

  const settlementCaseId=uuid(rawSettlementCaseId);

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "HrPayrollSettlementVerificationRegister"
   WHERE "settlementCaseId"=${settlementCaseId}::uuid
   ORDER BY "version" DESC
   LIMIT 501
  `;

  if(rows.length>500){
   throw new ConflictException(
    'Settlement verification register capacity exceeded'
   );
  }

  return serialize({
   rows,
   financialApproval:false,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('settlement-verification-detail')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','FINANCE_MANAGER')
 async getSettlementVerificationDetail(
  @Query('verificationId') rawVerificationId:string
 ){

  const verificationId=uuid(rawVerificationId);

  const result=await this.db.$transaction(
   async tx=>settlementVerificationDetail(
    tx,
    verificationId
   ),
   {
    isolationLevel:'RepeatableRead',
    timeout:30000
   }
  );

  return serialize(result);

 }



 @Header('Cache-Control','private, no-store')
 @Get('settlement-receivables')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER','FINANCE_OFFICER')
 async settlementReceivableRegister(
  @Query('employeeId') rawEmployeeId:string
 ){

  const employeeId=uuid(rawEmployeeId);

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "HrPayrollSettlementReceivableRegister"
   WHERE "employeeId"=${employeeId}::uuid
   ORDER BY "approvedAt" DESC
   LIMIT 501
  `;

  if(rows.length>500){
   throw new ConflictException(
    'Settlement receivable register capacity exceeded'
   );
  }

  return serialize({
   rows,
   collectionAuthorized:false,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('settlement-receivable-collections')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER','FINANCE_OFFICER')
 async settlementReceivableCollections(
  @Query('approvalId') rawApprovalId:string
 ){

  const approvalId=uuid(rawApprovalId);

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "R13PayrollSettlementCollectionEvidence"
   WHERE "approvalId"=${approvalId}::uuid
   ORDER BY "collectedAt" DESC,"sourceId"
   LIMIT 501
  `;

  if(rows.length>500){
   throw new ConflictException(
    'Settlement collection register capacity exceeded'
   );
  }

  return serialize({
   rows,
   collectionAuthorized:false,
   accountingPostingAuthorized:false,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Post('settlement-receivable-collection-preview')
 @Roles('SUPER_ADMIN','FINANCE_OFFICER')
 async settlementReceivableCollectionPreview(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  const result=await this.db.$transaction(
   async tx=>prepareSettlementReceivableCollection(
    tx,
    actor.id,
    body
   ),
   {
    isolationLevel:'RepeatableRead',
    timeout:30000
   }
  );

  return serialize(result);

 }



 @Header('Cache-Control','private, no-store')
 @Post('settlement-credit-allocations')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','FINANCE_OFFICER')
 async settlementCreditAllocation(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return serialize(
   await this.execute(
    tx=>prepareSettlementCreditAllocation(
     tx,actor.id,body
    )
   )
  );

 }

 @Header('Cache-Control','private, no-store')
 @Post('settlement-credit-allocation-decisions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async settlementCreditAllocationDecision(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return serialize(
   await this.execute(
    tx=>decideSettlementCreditAllocation(
     tx,actor.id,body
    )
   )
  );

 }

 @Header('Cache-Control','private, no-store')
 @Get('settlement-credit-allocations')
 @Roles(
  'SUPER_ADMIN',
  'PAYROLL_MANAGER',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 async settlementCreditAllocationRegister(
  @Query('verificationId') rawVerificationId:string
 ){

  const verificationId=uuid(rawVerificationId);

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "HrPayrollSettlementCreditAllocationRegister"
   WHERE "verificationId"=${verificationId}::uuid
   ORDER BY "version" DESC
   LIMIT 501
  `;

  if(rows.length>500){
   throw new ConflictException(
    'Allocation register capacity exceeded'
   );
  }

  return serialize({
   rows,
   creditRecoveryExecuted:false,
   financialActivation:false
  });

 }



 @Header('Cache-Control','private, no-store')
 @Post('settlement-certifications')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER')
 async prepareCertification(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return serialize(
   await this.execute(
    tx=>prepareSettlementCertification(
     tx,actor.id,body
    )
   )
  );

 }

 @Header('Cache-Control','private, no-store')
 @Post('settlement-certification-decisions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async decideCertification(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return serialize(
   await this.execute(
    tx=>decideSettlementCertification(
     tx,actor.id,body
    )
   )
  );

 }

 @Header('Cache-Control','private, no-store')
 @Get('settlement-certifications')
 @Roles(
  'SUPER_ADMIN',
  'PAYROLL_MANAGER',
  'FINANCE_MANAGER'
 )
 async getSettlementCertifications(
  @Query('verificationId') rawVerificationId:string
 ){

  const verificationId=uuid(rawVerificationId);

  const result=await this.db.$transaction(

   async tx=>settlementCertificationStatus(
    tx,verificationId
   ),

   {
    isolationLevel:'RepeatableRead',
    timeout:30000
   }

  );

  return serialize(result);

 }

 @Header('Cache-Control','private, no-store')
 @Get('settlement-final-approval-plan')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async settlementFinalApprovalPlan(
  @CurrentUser() actor:Principal,
  @Query('proposalId') rawProposalId:string
 ){

  const proposalId=uuid(rawProposalId);

  const result=await this.db.$transaction(

   async tx=>prepareCertifiedSettlementApproval(
    tx,
    actor.id,
    proposalId
   ),

   {
    isolationLevel:'RepeatableRead',
    timeout:30000
   }

  );

  return serialize(result);

 }

 @Header('Cache-Control','private, no-store')
 @Get('settlement-financial-readiness')
 @Roles(
  'SUPER_ADMIN',
  'PAYROLL_MANAGER',
  'FINANCE_MANAGER'
 )
 async getSettlementFinancialReadiness(
  @Query('verificationId') rawVerificationId:string,
  @Query('locationId') rawLocationId:string
 ){

  const verificationId=uuid(rawVerificationId);
  const locationId=uuid(rawLocationId);

  const result=await this.db.$transaction(
   async tx=>settlementFinancialReadiness(
    tx,
    verificationId,
    locationId
   ),
   {
    isolationLevel:'RepeatableRead',
    timeout:30000
   }
  );

  return serialize(result);

 }



 @Header('Cache-Control','private, no-store')
 @Post('verified-settlement-proposals')
 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','FINANCE_MANAGER')
 async verifiedSettlementProposal(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return serialize(
   await this.execute(
    tx=>createVerifiedSettlementProposal(
     tx,actor.id,body
    )
   )
  );

 }

 @Header('Cache-Control','private, no-store')
 @Get('verified-settlement-proposals')
 @Roles(
  'SUPER_ADMIN',
  'PAYROLL_MANAGER',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 async verifiedSettlementProposalRegister(
  @Query('settlementCaseId') rawCaseId:string
 ){

  const settlementCaseId=uuid(rawCaseId);

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "HrPayrollVerifiedSettlementProposalRegister"
   WHERE "settlementCaseId"=${settlementCaseId}::uuid
   ORDER BY "version" DESC
   LIMIT 501
  `;

  if(rows.length>500){
   throw new ConflictException(
    'Verified proposal register capacity exceeded'
   );
  }

  return serialize({
   rows,
   financialApprovalAuthorized:false,
   financialActivation:false
  });

 }



 @Header('Cache-Control','private, no-store')
 @Get('unified-credit-reconciliation')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER','FINANCE_OFFICER')
 async unifiedCreditReconciliation(
  @Query('employeeId') rawEmployeeId:string
 ){

  const employeeId=uuid(rawEmployeeId);

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "HrPayrollUnifiedCreditReconciliation"
   WHERE "employeeId"=${employeeId}::uuid
   ORDER BY "agreementId"
   LIMIT 501
  `;

  if(rows.length>500){
   throw new ConflictException(
    'Credit reconciliation capacity exceeded'
   );
  }

  return serialize({
   employeeId,
   rows,
   financialActivation:false
  });

 }

 @Header('Cache-Control','private, no-store')
 @Get('unified-credit-recoveries')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER','FINANCE_OFFICER')
 async unifiedCreditRecoveries(
  @Query('disbursementId') rawDisbursementId:string
 ){

  const disbursementId=uuid(rawDisbursementId);

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "HrPayrollUnifiedCreditRecoveryRegister"
   WHERE "disbursementId"=${disbursementId}::uuid
   ORDER BY "createdAt","recoveryId"
   LIMIT 1001
  `;

  if(rows.length>1000){
   throw new ConflictException(
    'Credit recovery history capacity exceeded'
   );
  }

  return serialize({
   disbursementId,
   rows,
   financialActivation:false
  });

 }



 @Get('funding-instructions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async fundingInstructions(
  @Query('targetId') targetId?:string
 ){

  return this.execute(
   tx=>fundingInstructionRegister(tx,targetId)
  );

 }

 @Post('funding-instructions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async createFundingInstruction(
  @CurrentUser() user:Principal,
  @Body() body:any
 ){

  return this.execute(
   tx=>requestFundingInstruction(
    tx,user.id,body
   )
  );

 }

 @Post('funding-instruction-decisions')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async fundingInstructionDecision(
  @CurrentUser() user:Principal,
  @Body() body:any
 ){

  return this.execute(
   tx=>decideFundingInstruction(
    tx,user.id,body
   )
  );

 }



 @Header('Cache-Control','private, no-store')
 @Get('payment-evidence')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async paymentEvidenceRegister(
  @Query('sourceId') sourceId?:string
 ){

  return serialize(

   await this.execute(

    tx=>payrollPaymentEvidenceRegister(
     tx,sourceId
    )

   )

  );

 }

 @Header('Cache-Control','private, no-store')
 @Post('payment-evidence-reviews')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async paymentEvidenceReview(
  @CurrentUser() actor:Principal,
  @Body() body:any
 ){

  return serialize(

   await this.execute(

    tx=>reviewPayrollPaymentEvidence(
     tx,actor.id,body
    )

   )

  );

 }

}
