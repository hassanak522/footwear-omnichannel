import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 settlementVerificationDetail
} from './hr-payroll-settlement-verification';

import {
 settlementFinancialReadiness
} from './hr-payroll-settlement-readiness';

type Tx=Prisma.TransactionClient;

const MAX_BIGINT=9223372036854775807n;

function identifier(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException(
   'Invalid settlement identifier'
  );
 }

 return value.toLowerCase();

}

function amount(value:unknown):bigint{

 let result:bigint;

 if(typeof value==='bigint'){

  result=value;

 }else if(
  typeof value==='string'&&
  /^\d{1,19}$/.test(value)
 ){

  result=BigInt(value);

 }else if(
  value instanceof Prisma.Decimal&&
  value.isInteger()
 ){

  result=BigInt(value.toFixed(0));

 }else{

  throw new ConflictException(
   'Invalid settlement recovery amount'
  );

 }

 if(result<0n||result>MAX_BIGINT){
  throw new ConflictException(
   'Settlement recovery amount outside supported range'
  );
 }

 return result;

}

function documentaryEvidence(value:unknown):string{

 if(
  typeof value!=='string'||
  value.trim().length<10||
  value.trim().length>2000
 ){
  throw new BadRequestException(
   'Settlement recovery evidence required'
  );
 }

 return value.trim();

}

export async function prepareAtomicSettlementRecovery(
 tx:Tx,
 actorId:string,
 rawProposalId:string
){

 const proposalId=identifier(rawProposalId);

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

 const link=
  await tx.hrPayrollSettlementProposalVerification.findUnique({
   where:{proposalId}
  });

 if(!link){
  throw new ConflictException(
   'Verified settlement proposal required'
  );
 }

 const detail=await settlementVerificationDetail(
  tx,
  link.verificationId
 );

 const verification=detail.verification;

 if(
  verification.decision?.decision!=='REVIEWED'||
  !detail.digestValid||
  detail.superseded||
  !detail.recalculationMatched
 ){
  throw new ConflictException(
   'Current reviewed settlement verification required'
  );
 }

 if(
  verification.calculationDigest!==
   link.calculationDigest||
  verification.settlementCaseId!==
   proposal.settlementCaseId||
  verification.currency!==proposal.currency||
  verification.grossPaisa!==proposal.grossPaisa||
  verification.deductionPaisa!==proposal.deductionPaisa||
  verification.netPaisa!==proposal.netPaisa
 ){
  throw new ConflictException(
   'Settlement proposal no longer matches verification'
  );
 }

 const participants=new Set<string>([

  proposal.proposedById,

  proposal.settlementCase.createdById,

  verification.preparedById,

  verification.decision.reviewedById,

  link.linkedById

 ]);

 const proposalEvidence=
  proposal.calculationEvidence as any;

 const snapshot=
  verification.calculationSnapshot as any;

 const locationId=identifier(
  proposalEvidence.proposedAccountingLocationId
 );

 const readiness=await settlementFinancialReadiness(
  tx,
  verification.id,
  locationId
 );

 if(!readiness.preparationReady){
  throw new ConflictException(
   'Settlement financial preparation is not reconciled'
  );
 }

 if(
  !Array.isArray(snapshot.lines)||
  !Array.isArray(proposalEvidence.lines)
 ){
  throw new ConflictException(
   'Settlement calculation lines unavailable'
  );
 }

 let expectedRecovery=0n;

 for(const line of snapshot.lines){

  if(
   line.kind==='DEDUCTION'&&
   line.code==='CREDIT_RECOVERY'
  ){

   expectedRecovery+=amount(
    line.amountPaisa
   );

  }

 }

 const recoveryLines:{
  agreementId:string;
  disbursementId:string;
  kind:string;
  amountPaisa:string;
  allocationDecisionId:string;
 }[]=[];

 let totalRecovery=0n;

 if(expectedRecovery>0n){

  if(!link.allocationDecisionId){
   throw new ConflictException(
    'Approved settlement credit allocation required'
   );
  }

  const decision=
   await tx.hrPayrollSettlementCreditAllocationDecision.findUnique({
    where:{id:link.allocationDecisionId}
   });

  if(
   !decision||
   decision.decision!=='APPROVED'
  ){
   throw new ConflictException(
    'Approved allocation decision required'
   );
  }

  const allocation=
   await tx.hrPayrollSettlementCreditAllocation.findUnique({
    where:{id:decision.allocationId}
   });

  if(
   !allocation||
   allocation.verificationId!==verification.id||
   allocation.calculationDigest!==link.calculationDigest||
   allocation.amountPaisa!==expectedRecovery
  ){
   throw new ConflictException(
    'Settlement allocation evidence mismatch'
   );
  }

  participants.add(decision.decidedById);
  participants.add(allocation.preparedById);

  const latestAllocation=
   await tx.hrPayrollSettlementCreditAllocation.findFirst({
    where:{verificationId:verification.id},
    orderBy:{version:'desc'},
    select:{id:true}
   });

  if(latestAllocation?.id!==allocation.id){
   throw new ConflictException(
    'Settlement credit allocation superseded'
   );
  }

  const allocations=allocation.allocations as any;

  if(
   !Array.isArray(allocations)||
   allocations.length<1||
   allocations.length>500
  ){
   throw new ConflictException(
    'Invalid settlement credit allocation'
   );
  }

  const seen=new Set<string>();

  for(const line of allocations){

   const agreementId=identifier(
    line.agreementId
   );

   if(seen.has(agreementId)){
    throw new ConflictException(
     'Duplicate settlement credit agreement'
    );
   }

   seen.add(agreementId);

   const allocated=amount(
    line.amountPaisa
   );

   if(allocated<=0n){
    throw new ConflictException(
     'Positive allocated recovery required'
    );
   }

   const eligible=
    Array.isArray(snapshot.recoverableCredits)
     ?snapshot.recoverableCredits.find(
       (item:any)=>
        item.agreementId===agreementId
      )
     :undefined;

   if(!eligible){
    throw new ConflictException(
     'Historical credit eligibility missing'
    );
   }

   const funding=
    await tx.hrPayrollCreditDisbursement.findUnique({
     where:{agreementId},
     include:{agreement:true}
    });

   if(
    !funding||
    funding.agreement.employeeId!==
     proposal.settlementCase.employeeId||
    funding.currency!==proposal.currency||
    funding.id!==eligible.disbursementId
   ){
    throw new ConflictException(
     'Credit disbursement evidence mismatch'
    );
   }

   if(
    line.disbursementId!==undefined&&
    line.disbursementId!==funding.id
   ){
    throw new ConflictException(
     'Allocated credit disbursement mismatch'
    );
   }

   if(
    !['LOAN','SALARY_ADVANCE'].includes(
     funding.agreement.kind
    )
   ){
    throw new ConflictException(
     'Unsupported credit classification'
    );
   }

   const historicalMaximum=amount(
    eligible.maximumRecoveryPaisa
   );

   const rows=await tx.$queryRaw<any[]>`
    SELECT
     "outstandingPaisa"
    FROM "HrPayrollCreditBalanceView"
    WHERE "agreementId"=${agreementId}::uuid
    LIMIT 2
   `;

   if(rows.length!==1){
    throw new ConflictException(
     'Unified credit balance unavailable'
    );
   }

   const outstanding=amount(
    rows[0].outstandingPaisa
   );

   if(
    allocated>historicalMaximum||
    allocated>outstanding
   ){
    throw new ConflictException(
     'Settlement recovery exceeds eligible credit balance'
    );
   }

   totalRecovery+=allocated;

   recoveryLines.push({

    agreementId,

    disbursementId:funding.id,

    kind:funding.agreement.kind,

    amountPaisa:allocated.toString(),

    allocationDecisionId:decision.id

   });

  }

 }else if(link.allocationDecisionId){

  throw new ConflictException(
   'Unexpected settlement credit allocation'
  );

 }

 if(totalRecovery!==expectedRecovery){
  throw new ConflictException(
   'Settlement credit recovery total mismatch'
  );
 }

 if(participants.has(actorId)){
  throw new ForbiddenException(
   'Independent final settlement approval actor required'
  );
 }

 recoveryLines.sort(
  (a,b)=>a.disbursementId.localeCompare(
   b.disbursementId
  )
 );

 return {

  proposalId,

  settlementCaseId:proposal.settlementCaseId,

  verificationId:verification.id,

  calculationDigest:link.calculationDigest,

  employeeId:proposal.settlementCase.employeeId,

  locationId,

  currency:proposal.currency,

  expectedRecoveryPaisa:
   expectedRecovery.toString(),

  recoveryLines,

  actorId,

  recoveryPlanReconciled:true,

  entitlementVerified:false,

  financialApprovalAuthorized:false,

  accountingPostingAuthorized:false,

  financialActivation:false

 };

}

export async function persistAtomicSettlementRecoveries(
 tx:Tx,
 actorId:string,
 rawApprovalId:string,
 rawEvidence:string,
 plan:Awaited<
  ReturnType<typeof prepareAtomicSettlementRecovery>
 >
){

 const approvalId=identifier(rawApprovalId);

 const evidence=documentaryEvidence(
  rawEvidence
 );

 const approval=
  await tx.hrPayrollSettlementApproval.findUnique({
   where:{id:approvalId},
   include:{proposal:true}
  });

 if(
  !approval||
  approval.decision!=='APPROVED'||
  approval.approvedById!==actorId||
  approval.proposalId!==plan.proposalId||
  plan.actorId!==actorId
 ){
  throw new ConflictException(
   'Matching settlement approval transaction required'
  );
 }

 const link=
  await tx.hrPayrollSettlementProposalVerification.findUnique({
   where:{proposalId:approval.proposalId}
  });

 if(
  !link||
  link.verificationId!==plan.verificationId||
  link.calculationDigest!==plan.calculationDigest
 ){
  throw new ConflictException(
   'Settlement recovery verification mismatch'
  );
 }

 const expected=amount(
  plan.expectedRecoveryPaisa
 );

 const proposalEvidence=
  approval.proposal.calculationEvidence as any;

 let proposalRecovery=0n;

 for(const line of proposalEvidence.lines??[]){

  if(
   line.kind==='DEDUCTION'&&
   line.code==='CREDIT_RECOVERY'
  ){
   proposalRecovery+=amount(
    line.amountPaisa
   );
  }

 }

 if(proposalRecovery!==expected){
  throw new ConflictException(
   'Approved recovery deduction mismatch'
  );
 }

 const existing=
  await tx.hrPayrollSettlementCreditRecovery.count({
   where:{approvalId}
  });

 if(existing!==0){
  throw new ConflictException(
   'Settlement recoveries already recorded'
  );
 }

 let persistedTotal=0n;

 const recoveryIds:string[]=[];

 for(const line of plan.recoveryLines){

  if(
   line.allocationDecisionId!==
    link.allocationDecisionId
  ){
   throw new ConflictException(
    'Recovery allocation decision mismatch'
   );
  }

  const recoveryAmount=amount(
   line.amountPaisa
  );

  if(recoveryAmount<=0n){
   throw new ConflictException(
    'Positive settlement recovery required'
   );
  }

  const recovery=
   await tx.hrPayrollSettlementCreditRecovery.create({
    data:{

     approvalId,

     allocationDecisionId:
      line.allocationDecisionId,

     disbursementId:
      line.disbursementId,

     amountPaisa:recoveryAmount,

     currency:approval.proposal.currency,

     evidence,

     recordedById:actorId

    }
   });

  persistedTotal+=recoveryAmount;

  recoveryIds.push(recovery.id);

  await tx.auditLog.create({
   data:{

    actorId,

    action:'HR_SETTLEMENT_CREDIT_RECOVERY_RECORDED',

    entityType:
     'HrPayrollSettlementCreditRecovery',

    entityId:recovery.id,

    after:{

     approvalId,

     proposalId:plan.proposalId,

     verificationId:plan.verificationId,

     disbursementId:line.disbursementId,

     allocationDecisionId:
      line.allocationDecisionId,

     amountPaisa:
      recoveryAmount.toString()

    }

   }
  });

 }

 if(persistedTotal!==expected){
  throw new ConflictException(
   'Persisted settlement recovery total mismatch'
  );
 }

 return {

  approvalId,

  recoveryIds,

  recoveryCount:recoveryIds.length,

  recoveredPaisa:
   persistedTotal.toString()

 };

}
