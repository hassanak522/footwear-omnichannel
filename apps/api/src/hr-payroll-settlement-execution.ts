import {
 assertPayrollOperationEnabled
} from './hr-payroll-activation-controls';
import {
 persistSettlementAccountingEvent
} from './hr-payroll-settlement-accounting-execution';
import {
 persistAtomicSettlementRecoveries
} from './hr-payroll-settlement-recovery';
import {
 prepareCertifiedSettlementApproval
} from './hr-payroll-settlement-final-approval';

import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

const MAX_BIGINT=9223372036854775807n;

const EARNING_CODES=new Set([
 'OUTSTANDING_SALARY',
 'LEAVE_ENCASHMENT',
 'GRATUITY',
 'NOTICE_PAY',
 'BONUS',
 'OTHER_EARNINGS'
]);

const DEDUCTION_CODES=new Set([
 'INCOME_TAX',
 'CREDIT_RECOVERY',
 'NOTICE_RECOVERY',
 'OTHER_DEDUCTIONS'
]);

function identifier(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
   .test(value)
 ){
  throw new BadRequestException('Invalid identifier');
 }

 return value.toLowerCase();

}

function text(
 value:unknown,
 minimum:number,
 maximum:number
):string{

 if(
  typeof value!=='string'||
  value.trim().length<minimum||
  value.trim().length>maximum
 ){
  throw new BadRequestException(
   'Invalid settlement documentary evidence'
  );
 }

 return value.trim();

}

function money(value:unknown):bigint{

 if(
  typeof value!=='string'||
  !/^\d{1,19}$/.test(value)
 ){
  throw new BadRequestException(
   'Integer paisa string required'
  );
 }

 const result=BigInt(value);

 if(result<=0n||result>MAX_BIGINT){
  throw new BadRequestException(
   'Invalid settlement monetary amount'
  );
 }

 return result;

}

function timestamp(value:unknown):Date{

 if(
  typeof value!=='string'||
  !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
   .test(value)
 ){
  throw new BadRequestException(
   'UTC ISO timestamp required'
  );
 }

 const result=new Date(value);

 if(
  !Number.isFinite(result.getTime())||
  result.toISOString()!==value||
  result.getTime()>Date.now()
 ){
  throw new BadRequestException(
   'Invalid settlement payment timestamp'
  );
 }

 return result;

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

function independent(
 actorId:string,
 participants:string[]
){

 if(participants.includes(actorId)){
  throw new ForbiddenException(
   'Independent settlement financial actor required'
  );
 }

}

export async function proposeSettlement(
 tx:Tx,
 actorId:string,
 body:any
){

 const settlementCaseId=identifier(
  body?.settlementCaseId
 );

 const reason=text(body?.reason,5,2000);

 const supportingReference=text(
  body?.supportingReference,3,200
 );

 const settlementCase=
  await tx.hrPayrollSettlementCase.findUnique({
   where:{id:settlementCaseId}
  });

 if(!settlementCase){
  throw new NotFoundException(
   'Settlement case not found'
  );
 }

 if(settlementCase.effectiveDate.getTime()>Date.now()){
  throw new ConflictException(
   'Settlement effective date has not arrived'
  );
 }

 if(
  !Array.isArray(body?.lines)||
  body.lines.length<1||
  body.lines.length>30
 ){
  throw new BadRequestException(
   'Settlement evidence lines required'
  );
 }

 const references=new Set<string>();
 const codes=new Set<string>();

 let grossPaisa=0n;
 let deductionPaisa=0n;

 const lines:Prisma.InputJsonObject[]=[];

 for(const input of body.lines){

  const kind=text(input?.kind,3,20);
  const code=text(input?.code,3,60);

  const sourceReference=text(
   input?.sourceReference,3,200
  );

  const evidence=text(
   input?.evidence,10,2000
  );

  const amountPaisa=money(input?.amountPaisa);

  if(
   !(
    (kind==='EARNING'&&EARNING_CODES.has(code))||
    (kind==='DEDUCTION'&&DEDUCTION_CODES.has(code))
   )
  ){
   throw new BadRequestException(
    'Unsupported settlement line classification'
   );
  }

  if(references.has(sourceReference.toLowerCase())){
   throw new ConflictException(
    'Duplicate settlement source reference'
   );
  }

  if(codes.has(code)){
   throw new ConflictException(
    'Duplicate settlement classification'
   );
  }

  references.add(sourceReference.toLowerCase());
  codes.add(code);

  // These classifications require authoritative
  // entitlement or recovery integration.

  if([
   'OUTSTANDING_SALARY',
   'CREDIT_RECOVERY',
   'INCOME_TAX'
  ].includes(code)){
   throw new ConflictException(
    'Authoritative entitlement or deduction integration required: '+code
   );
  }

  if(kind==='EARNING'){
   grossPaisa+=amountPaisa;
  }else{
   deductionPaisa+=amountPaisa;
  }

  lines.push({
   kind,
   code,
   sourceReference,
   evidence,
   amountPaisa:amountPaisa.toString()
  });

 }

 if(
  grossPaisa>MAX_BIGINT||
  deductionPaisa>MAX_BIGINT
 ){
  throw new ConflictException(
   'Settlement monetary total exceeds supported range'
  );
 }

 const netPaisa=grossPaisa-deductionPaisa;

 const approved=
  await tx.hrPayrollSettlementProposal.findFirst({
   where:{
    settlementCaseId,
    approval:{
     is:{decision:'APPROVED'}
    }
   },
   select:{id:true}
  });

 if(approved){
  throw new ConflictException(
   'Settlement already financially approved'
  );
 }

 const latest=
  await tx.hrPayrollSettlementProposal.findFirst({
   where:{settlementCaseId},
   include:{approval:true},
   orderBy:{version:'desc'}
  });

 if(latest&&!latest.approval){
  throw new ConflictException(
   'Existing settlement proposal requires a decision'
  );
 }

 const proposal=
  await tx.hrPayrollSettlementProposal.create({
   data:{
    settlementCaseId,
    version:(latest?.version??0)+1,
    currency:'PKR',
    grossPaisa,
    deductionPaisa,
    netPaisa,
    calculationEvidence:{
     employeeId:settlementCase.employeeId,
     effectiveDate:
      settlementCase.effectiveDate.toISOString(),
     lines,
     grossPaisa:grossPaisa.toString(),
     deductionPaisa:deductionPaisa.toString(),
     netPaisa:netPaisa.toString(),
     evidenceOrigin:'DOCUMENTARY_PROPOSAL',
     entitlementVerified:false,
     statutoryComplianceCertified:false
    },
    supportingReference,
    reason,
    proposedById:actorId
   }
  });

 await audit(
  tx,
  actorId,
  'HR_PAYROLL_SETTLEMENT_PROPOSED',
  'HrPayrollSettlementProposal',
  proposal.id,
  {
   settlementCaseId,
   version:proposal.version,
   grossPaisa:grossPaisa.toString(),
   deductionPaisa:deductionPaisa.toString(),
   netPaisa:netPaisa.toString()
  }
 );

 return proposal;

}

export async function decideSettlement(
 tx:Tx,
 actorId:string,
 body:any
){

 const proposalId=identifier(body?.proposalId);
 const decision=text(body?.decision,3,10);
 const reason=text(body?.reason,5,2000);

 if(!['APPROVED','REJECTED'].includes(decision)){
  throw new BadRequestException(
   'Invalid settlement decision'
  );
 }

 const proposal=
  await tx.hrPayrollSettlementProposal.findUnique({
   where:{id:proposalId},
   include:{
    settlementCase:true,
    approval:true
   }
  });

 if(!proposal){
  throw new NotFoundException(
   'Settlement proposal not found'
  );
 }

 independent(actorId,[
  proposal.proposedById,
  proposal.settlementCase.createdById
 ]);

 if(proposal.approval){


  throw new ConflictException(
   'Settlement proposal already decided'
  );

 }

 const newer=
  await tx.hrPayrollSettlementProposal.findFirst({
   where:{
    settlementCaseId:proposal.settlementCaseId,
    version:{gt:proposal.version}
   },
   select:{id:true}
  });

 if(newer){
  throw new ConflictException(
   'Settlement proposal superseded'
  );
 }

 const approvalPlan=decision==='APPROVED'
  ?await prepareCertifiedSettlementApproval(
    tx,
    actorId,
    proposalId
   )
  :null;

 if(approvalPlan){

  // The approval transaction cannot proceed until
  // authoritative entitlement and accounting
  // authorization are implemented and verified.
  await assertSettlementFinancialActivation(
   tx,
   actorId,
   approvalPlan
  );

 }

 const approval=
  await tx.hrPayrollSettlementApproval.create({
   data:{
    proposalId,
    decision,
    reason,
    approvedById:actorId
   }
  });

 if(approvalPlan){

  await persistAtomicSettlementRecoveries(
   tx,
   actorId,
   approval.id,
   reason,
   approvalPlan.recoveryPlan
  );
  await persistSettlementAccountingEvent(
   tx,
   actorId,
   approval.id,
   approvalPlan
  );

 }

 await audit(
  tx,
  actorId,
  'HR_PAYROLL_SETTLEMENT_DECIDED',
  'HrPayrollSettlementApproval',
  approval.id,
  {proposalId,decision,reason}
 );

 return approval;

}

export async function recordSettlementPayment(
 tx:Tx,
 actorId:string,
 body:any
){

 const approvalId=identifier(body?.approvalId);
 const amountPaisa=money(body?.amountPaisa);

 const paymentReference=text(
  body?.paymentReference,3,200
 );

 const evidence=text(
  body?.evidence,10,2000
 );

 const paidAt=timestamp(body?.paidAt);

 const approval=
  await tx.hrPayrollSettlementApproval.findUnique({
   where:{id:approvalId},
   include:{
    proposal:{
     include:{settlementCase:true}
    }
   }
  });

 if(!approval){
  throw new NotFoundException(
   'Settlement approval not found'
  );
 }

 if(approval.decision!=='APPROVED'){
  throw new ConflictException(
   'Approved settlement required'
  );
 }

 independent(actorId,[
  approval.approvedById,
  approval.proposal.proposedById,
  approval.proposal.settlementCase.createdById
 ]);

 if(
  approval.proposal.currency!=='PKR'||
  approval.proposal.netPaisa<=0n
 ){
  throw new ConflictException(
   'Positive settlement payable required'
  );
 }

 if(paidAt<approval.createdAt){
  throw new ConflictException(
   'Payment precedes settlement approval'
  );
 }

 const filter={
  equals:paymentReference,
  mode:'insensitive' as const
 };

 const existing=
  await tx.hrPayrollSettlementPayment.findFirst({
   where:{paymentReference:filter}
  });

 if(existing){

  if(
   existing.approvalId===approvalId&&
   existing.amountPaisa===amountPaisa&&
   existing.paidById===actorId&&
   existing.evidence===evidence&&
   existing.paidAt.getTime()===paidAt.getTime()
  ){
   return existing;
  }

  throw new ConflictException(
   'Settlement payment reference already used'
  );

 }

 const duplicates=await Promise.all([

  tx.hrPayrollSalaryPayment.findFirst({
   where:{paymentReference:filter},
   select:{id:true}
  }),

  tx.hrPayrollCreditDisbursement.findFirst({
   where:{paymentReference:filter},
   select:{id:true}
  }),

  tx.hrPayrollStatutoryRemittance.findFirst({
   where:{paymentReference:filter},
   select:{id:true}
  })

 ]);

 if(duplicates.some(Boolean)){
  throw new ConflictException(
   'Payment reference used by another payroll operation'
  );
 }

 const aggregate=
  await tx.hrPayrollSettlementPayment.aggregate({
   where:{approvalId},
   _sum:{amountPaisa:true}
  });

 const paid=aggregate._sum.amountPaisa??0n;

 const outstanding=
  approval.proposal.netPaisa-paid;

 if(outstanding<0n||amountPaisa>outstanding){
  throw new ConflictException(
   'Settlement payment exceeds outstanding payable'
  );
 }

 const payment=
  await tx.hrPayrollSettlementPayment.create({
   data:{
    approvalId,
    amountPaisa,
    currency:'PKR',
    paymentReference,
    evidence,
    paidById:actorId,
    paidAt
   }
  });

 await audit(
  tx,
  actorId,
  'HR_PAYROLL_SETTLEMENT_PAYMENT_RECORDED',
  'HrPayrollSettlementPayment',
  payment.id,
  {
   approvalId,
   amountPaisa:amountPaisa.toString(),
   outstandingPaisa:
    (outstanding-amountPaisa).toString(),
   paymentReference
  }
 );

 return payment;

}

async function assertSettlementFinancialActivation(
 tx:Tx,
 actorId:string,
 plan:Awaited<
  ReturnType<typeof prepareCertifiedSettlementApproval>
 >
):Promise<void>{

 await assertPayrollOperationEnabled(
  tx,
  'SETTLEMENT_APPROVAL'
 );

 if(
  plan.approvalPlanReconciled!==true||
  plan.certificationEvidenceFresh!==true||
  plan.documentaryCertificationReviewed!==true||
  plan.independentApprovalActorVerified!==true||
  plan.documentaryApproval.documentaryEvidenceComplete!==true||
  plan.documentaryApproval.recordedEvidenceReconciled!==true||
  plan.documentaryApproval.finalApproverIndependent!==true||
  plan.documentaryApproval.recordedEmploymentPrecedenceVerified!==true||
  plan.documentaryApproval.recordedCompensationPrecedenceVerified!==true||
  plan.documentaryApproval.certificationDeterminationsMatched!==true||
  plan.documentaryApproval.missingCategories.length!==0||
  plan.documentaryApproval.reconciledDeterminations.length!==8||
  plan.authoritativeEligibility.recordedEvidenceReconciled!==true||
  plan.authoritativeEligibility.recordedEvidenceBlockers.length!==0||
  plan.entitlementDeterminations.allCategoriesResolved!==true||
  plan.entitlementDeterminations.allApplicableEntitlementsConfirmed!==true||
  plan.settlementJournal.balanced!==true
 ){

  throw new ConflictException(
   'Settlement approval evidence is incomplete'
  );

 }

 if(
  plan.settlementJournal.totalDebitPaisa!==
  plan.settlementJournal.totalCreditPaisa
 ){

  throw new ConflictException(
   'Settlement journal is not balanced'
  );

 }

 if(
  BigInt(plan.recoveryPlan.expectedRecoveryPaisa)>0n
 ){

  await assertPayrollOperationEnabled(
   tx,
   'CREDIT_RECOVERY'
  );

 }

 await tx.$queryRaw<any[]>`

  SELECT
   r13dc4_assert_documentary_approval(
    ${plan.proposalId}::uuid,
    ${actorId}::uuid
   )::text AS "documentaryCheck"

 `;

 await tx.$queryRaw<any[]>`

  SELECT
   r13dc4_assert_current_certification(
    ${plan.proposalId}::uuid,
    ${actorId}::uuid
   )::text AS "certificationCheck"

 `;

}
