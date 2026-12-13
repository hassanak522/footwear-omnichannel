import {
 BadRequestException,
 ConflictException,
 ForbiddenException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 settlementVerificationDetail
} from './hr-payroll-settlement-verification';

import {
 settlementFinancialReadiness
} from './hr-payroll-settlement-readiness';

type Tx=Prisma.TransactionClient;

function identifier(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException('Invalid identifier');
 }

 return value.toLowerCase();

}

function reason(value:unknown):string{

 if(
  typeof value!=='string'||
  value.trim().length<5||
  value.trim().length>2000
 ){
  throw new BadRequestException('Valid reason required');
 }

 return value.trim();

}

export async function createVerifiedSettlementProposal(
 tx:Tx,
 actorId:string,
 body:any
){

 const verificationId=identifier(body?.verificationId);

 const locationId=identifier(body?.locationId);

 const note=reason(body?.reason);

 const detail=await settlementVerificationDetail(
  tx,
  verificationId
 );

 const verification=detail.verification;

 if(
  verification.decision?.decision!=='REVIEWED'||
  !detail.digestValid||
  detail.superseded||
  !detail.recalculationMatched
 ){
  throw new ConflictException(
   'Current reviewed settlement calculation required'
  );
 }

 if(
  body?.calculationDigest!==
  verification.calculationDigest
 ){
  throw new ConflictException(
   'Calculation digest changed'
  );
 }

 const settlementCase=
  await tx.hrPayrollSettlementCase.findUniqueOrThrow({
   where:{id:verification.settlementCaseId}
  });

 if([
  verification.preparedById,
  verification.decision.reviewedById,
  settlementCase.createdById
 ].includes(actorId)){
  throw new ForbiddenException(
   'Independent proposal preparer required'
  );
 }

 const existing=
  await tx.hrPayrollSettlementProposalVerification.findUnique({
   where:{verificationId},
   include:{proposal:true}
  });

 if(existing){

  if(existing.linkedById!==actorId){
   throw new ConflictException(
    'Verification already linked to a settlement proposal'
   );
  }

  return {
   proposal:existing.proposal,
   verificationLink:existing,
   existing:true,
   entitlementVerified:false,
   financialApprovalAuthorized:false,
   financialActivation:false
  };

 }

 const readiness=await settlementFinancialReadiness(
  tx,
  verificationId,
  locationId
 );

 if(!readiness.preparationReady){
  throw new ConflictException(
   'Settlement preparation reconciliation required'
  );
 }

 const snapshot=verification.calculationSnapshot as any;

 if(
  !Array.isArray(snapshot.lines)||
  snapshot.lines.length<1||
  snapshot.lines.length>30
 ){
  throw new ConflictException(
   'Invalid settlement calculation line count'
  );
 }

 const lines=snapshot.lines.map((line:any)=>{

  const code=String(line.code);

  return {

   kind:line.kind,

   code,

   amountPaisa:String(line.amountPaisa),

   description:code.replace(/_/g,' '),

   sourceReference:
    'VERIFICATION:'+verificationId+':'+code,

   evidence:
    verification.supportingReference

  };

 });

 const latest=
  await tx.hrPayrollSettlementProposal.findFirst({
   where:{
    settlementCaseId:verification.settlementCaseId
   },
   orderBy:{version:'desc'},
   include:{approval:true}
  });

 if(latest&&!latest.approval){
  throw new ConflictException(
   'Existing settlement proposal requires a decision'
  );
 }

 if(latest?.approval?.decision==='APPROVED'){
  throw new ConflictException(
   'Settlement already financially approved'
  );
 }

 const calculationEvidence={

  employeeId:settlementCase.employeeId,

  effectiveDate:
   settlementCase.effectiveDate.toISOString(),

  verificationId,

  calculationDigest:
   verification.calculationDigest,

  policyId:verification.policyId,

  proposedAccountingLocationId:locationId,

  allocationDecisionId:
   readiness.allocationDecisionId,

  evidenceOrigin:'REVIEWED_CALCULATION',

  lines,

  grossPaisa:
   verification.grossPaisa.toString(),

  deductionPaisa:
   verification.deductionPaisa.toString(),

  netPaisa:
   verification.netPaisa.toString(),

  entitlementVerified:false,

  statutoryComplianceCertified:false,

  accountingLocationVerified:false,

  financialApprovalAuthorized:false

 };

 const proposal=
  await tx.hrPayrollSettlementProposal.create({
   data:{

    settlementCaseId:
     verification.settlementCaseId,

    version:(latest?.version??0)+1,

    currency:verification.currency,

    grossPaisa:verification.grossPaisa,

    deductionPaisa:verification.deductionPaisa,

    netPaisa:verification.netPaisa,

    calculationEvidence:
     calculationEvidence as Prisma.InputJsonValue,

    supportingReference:
     verification.supportingReference,

    reason:note,

    proposedById:actorId

   }
  });

 const link=
  await tx.hrPayrollSettlementProposalVerification.create({
   data:{

    proposalId:proposal.id,

    verificationId,

    allocationDecisionId:
     readiness.allocationDecisionId,

    calculationDigest:
     verification.calculationDigest,

    linkedById:actorId

   }
  });

 await tx.auditLog.create({
  data:{
   actorId,
   action:'HR_VERIFIED_SETTLEMENT_PROPOSAL_CREATED',
   entityType:'HrPayrollSettlementProposal',
   entityId:proposal.id,
   after:{
    verificationId,
    calculationDigest:
     verification.calculationDigest,
    allocationDecisionId:
     readiness.allocationDecisionId,
    financialApprovalAuthorized:false
   }
  }
 });

 return {

  proposal,

  verificationLink:link,

  existing:false,

  documentaryReviewed:true,

  entitlementVerified:false,

  creditRecoveryExecuted:false,

  financialApprovalAuthorized:false,

  accountingPostingAuthorized:false,

  financialActivation:false

 };

}
