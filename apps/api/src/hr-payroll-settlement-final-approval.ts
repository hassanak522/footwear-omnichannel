import {
 assertPayrollAccountingPeriod
} from './hr-payroll-accounting-period';
import {
 constructSettlementJournal
} from './hr-payroll-settlement-journal';
import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 settlementCertificationStatus
} from './hr-payroll-settlement-certification';

import {
 settlementFinancialReadiness
} from './hr-payroll-settlement-readiness';

import {
 prepareAtomicSettlementRecovery
} from './hr-payroll-settlement-recovery';

type Tx=Prisma.TransactionClient;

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

export async function prepareCertifiedSettlementApproval(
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

 const link=
  await tx.hrPayrollSettlementProposalVerification.findUnique({
   where:{proposalId}
  });

 if(!link){
  throw new ConflictException(
   'Verified settlement proposal required'
  );
 }

 const evidence=proposal.calculationEvidence as any;

 const locationId=identifier(
  evidence.proposedAccountingLocationId
 );

 const certificationStatus=
  await settlementCertificationStatus(
   tx,
   link.verificationId
  );

 const certification=certificationStatus.rows[0];

 if(
  !certification||
  certification.status!=='REVIEWED'||
  !certificationStatus.evidenceFresh
 ){
  throw new ConflictException(
   'Current independently reviewed certification required'
  );
 }

 if(
  certification.calculationDigest!==
   link.calculationDigest||
  certification.locationId!==locationId||
  certification.settlementCaseId!==
   proposal.settlementCaseId||
  certification.employeeId!==
   proposal.settlementCase.employeeId
 ){
  throw new ConflictException(
   'Certification does not match settlement proposal'
  );
 }

 if(
  actorId===certification.preparedById||
  actorId===certification.decidedById
 ){
  throw new ForbiddenException(
   'Final approver must be independent of certification actors'
  );
 }

 const readiness=await settlementFinancialReadiness(
  tx,
  link.verificationId,
  locationId
 );

 if(
  !readiness.preparationReady||
  !readiness.calculationFresh||
  !readiness.totalsReconciled||
  !readiness.creditAllocationReady
 ){
  throw new ConflictException(
   'Settlement financial evidence is not reconciled'
  );
 }

 if(
  readiness.calculationDigest!==
   certification.calculationDigest||
  readiness.allocationDecisionId!==
   link.allocationDecisionId||
  readiness.grossPaisa!==
   proposal.grossPaisa.toString()||
  readiness.deductionPaisa!==
   proposal.deductionPaisa.toString()||
  readiness.netPaisa!==
   proposal.netPaisa.toString()
 ){
  throw new ConflictException(
   'Settlement approval evidence mismatch'
  );
 }

 if(!readiness.accounting.accountMappingReady){
  throw new ConflictException(
   'Settlement accounting mapping is incomplete'
  );
 }

 const recoveryPlan=
  await prepareAtomicSettlementRecovery(
   tx,
   actorId,
   proposalId
  );

 if(
  recoveryPlan.verificationId!==
   link.verificationId||
  recoveryPlan.calculationDigest!==
   certification.calculationDigest||
  recoveryPlan.locationId!==locationId||
  recoveryPlan.expectedRecoveryPaisa!==
   readiness.creditDeductionPaisa
 ){
  throw new ConflictException(
   'Settlement recovery plan mismatch'
  );
 }

 const settlementJournal=constructSettlementJournal(
  locationId,
  proposal,
  recoveryPlan.recoveryLines
 );

 const accountingPeriod=
  await assertPayrollAccountingPeriod(
   tx,
   locationId,
   proposal.settlementCase.effectiveDate
  );

 return {

  settlementJournal,

  accountingPeriod,

  proposalId,

  settlementCaseId:proposal.settlementCaseId,

  employeeId:proposal.settlementCase.employeeId,

  verificationId:link.verificationId,

  certificationId:certification.id,

  certificationDecisionId:certification.decisionId,

  calculationDigest:link.calculationDigest,

  evidenceDigest:certification.evidenceDigest,

  locationId,

  currency:proposal.currency,

  grossPaisa:proposal.grossPaisa.toString(),

  deductionPaisa:proposal.deductionPaisa.toString(),

  netPaisa:proposal.netPaisa.toString(),

  payablePaisa:readiness.payablePaisa,

  receivablePaisa:readiness.receivablePaisa,

  accounting:readiness.accounting,

  recoveryPlan,

  documentaryCertificationReviewed:true,

  certificationEvidenceFresh:true,

  independentApprovalActorVerified:true,

  approvalPlanReconciled:true,

  remainingBlockers:readiness.blockers,

  entitlementVerified:false,

  financialApprovalAuthorized:false,

  accountingPostingAuthorized:false,

  financialActivation:false

 };

}
