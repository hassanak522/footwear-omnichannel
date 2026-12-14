import {
 reconcileDocumentaryApproval
} from './hr-payroll-documentary-approval';

import {
 reconcileSettlementPolicy
} from './hr-payroll-settlement-policy-reconciliation';

import {
 reconcileAuthoritativeSettlementEvidence
} from './hr-payroll-settlement-authoritative';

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

function assertEntitlementDeterminations(
 certification:any,
 proposal:any
){

 const categories=certification.categoryEvidence;

 if(
  !categories||
  typeof categories!=='object'||
  Array.isArray(categories)
 ){

  throw new ConflictException(
   'Structured entitlement evidence required'
  );

 }

 const requiredCategories=[
  'EMPLOYMENT',
  'COMPENSATION',
  'OUTSTANDING_SALARY',
  'LEAVE_ENCASHMENT',
  'GRATUITY',
  'NOTICE',
  'COMMISSION',
  'BONUS',
  'CREDIT_RECOVERY',
  'INCOME_TAX'
 ];

 const evidence=proposal.calculationEvidence as any;

 if(!Array.isArray(evidence?.lines)){

  throw new ConflictException(
   'Settlement entitlement lines unavailable'
  );

 }

 const codeCategories:Record<string,string>={

  OUTSTANDING_SALARY:'OUTSTANDING_SALARY',

  LEAVE_ENCASHMENT:'LEAVE_ENCASHMENT',

  GRATUITY:'GRATUITY',

  NOTICE_PAY:'NOTICE',

  NOTICE_RECOVERY:'NOTICE',

  COMMISSION:'COMMISSION',

  BONUS:'BONUS',

  CREDIT_RECOVERY:'CREDIT_RECOVERY',

  INCOME_TAX:'INCOME_TAX'

 };

 const applicable=new Set<string>([
  'EMPLOYMENT',
  'COMPENSATION'
 ]);

 const amounts:Record<string,bigint>={};

 for(const line of evidence.lines){

  const category=codeCategories[
   String(line?.code??'')
  ];

  const raw=String(line?.amountPaisa??'');

  if(!/^\d+$/.test(raw)){

   throw new ConflictException(
    'Invalid settlement entitlement amount'
   );

  }

  const amount=BigInt(raw);

  if(amount===0n){
   continue;
  }

  if(!category){

   throw new ConflictException(
    'Unsupported entitlement classification: '+
    String(line?.code??'')
   );

  }

  applicable.add(category);

  amounts[category]=
   (amounts[category]??0n)+amount;

 }

 const determinations:Record<string,any>={};

 for(const category of requiredCategories){

  const item=categories[category];

  const determination=item?.determination;

  if(
   determination!=='CONFIRMED'&&
   determination!=='NOT_APPLICABLE'
  ){

   throw new ConflictException(
    'Unresolved entitlement determination: '+category
   );

  }

  if(
   applicable.has(category)&&
   determination!=='CONFIRMED'
  ){

   throw new ConflictException(
    'Applicable entitlement must be confirmed: '+category
   );

  }

  determinations[category]={

   determination,

   applicable:applicable.has(category),

   amountPaisa:
    (amounts[category]??0n).toString(),

   reference:item.reference

  };

 }

 return {

  determinations,

  allApplicableEntitlementsConfirmed:true,

  allCategoriesResolved:true,

  independentDocumentaryReview:true,

  policyEligibilityIndependentlyVerified:false

 };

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
  !certificationStatus.evidenceFresh||
  certificationStatus.categoryEvidenceBound!==true||
  certificationStatus.certificationEvidenceVersion!==
   'R13D_CERTIFICATION_V2'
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

 const authoritativeEligibility=
  await reconcileAuthoritativeSettlementEvidence(
   tx,
   link.verificationId
  );

 if(
  authoritativeEligibility.recordedEvidenceReconciled
   !==true||
  authoritativeEligibility.recordedEvidenceBlockers
   .length!==0||
  authoritativeEligibility.employment
   .employmentChangeMatched!==true||
  authoritativeEligibility.employment
   .employmentTransitionMatched!==true||
  authoritativeEligibility.employment
   .employmentChangeDateMatched!==true||
  authoritativeEligibility.employment
   .employmentInactive!==true||
  authoritativeEligibility.employment
   .settlementDateReached!==true||
  authoritativeEligibility.compensation
   .salaryStructureSealed!==true
 ){

  throw new ConflictException(
   'Current authoritative settlement eligibility is not reconciled'
  );

 }

 const entitlementDeterminations=
  assertEntitlementDeterminations(
   certification,
   proposal
  );

 const policyReconciliation=
  await reconcileSettlementPolicy(

   tx,

   actorId,

   link.verificationId,

   proposal,

   authoritativeEligibility

  );

 const documentaryApproval=
  await reconcileDocumentaryApproval(

   tx,

   actorId,

   proposal,

   certification,

   policyReconciliation,

   authoritativeEligibility

  );

 if(
  documentaryApproval.documentaryEvidenceComplete!==true||
  documentaryApproval.recordedEvidenceReconciled!==true||
  documentaryApproval.finalApproverIndependent!==true||
  documentaryApproval.recordedEmploymentPrecedenceVerified!==true||
  documentaryApproval.recordedCompensationPrecedenceVerified!==true||
  documentaryApproval.certificationDeterminationsMatched!==true||
  documentaryApproval.missingCategories.length!==0||
  documentaryApproval.reconciledDeterminations.length!==8
 ){

  throw new ConflictException(
   'Complete independent documentary entitlement evidence required: '+
   documentaryApproval.missingCategories.join(', ')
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

  authoritativeEligibility,

  entitlementDeterminations,

  policyReconciliation,

  documentaryApproval,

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
