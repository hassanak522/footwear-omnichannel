import {
 reconcileAuthoritativeSettlementEvidence
} from './hr-payroll-settlement-authoritative';

import {
 BadRequestException,
 ConflictException,
 ForbiddenException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';
import {randomUUID} from 'node:crypto';

import {
 settlementCertificationStatus
} from './hr-payroll-settlement-certification';

type Tx=Prisma.TransactionClient;

const CATEGORIES=[
 'LAST_WORKING_DATE',
 'OUTSTANDING_SALARY',
 'LEAVE_ENCASHMENT',
 'GRATUITY',
 'NOTICE',
 'COMMISSION',
 'BONUS',
 'INCOME_TAX'
];

function uuid(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException('Invalid identifier');
 }

 return value.toLowerCase();

}

function text(
 value:unknown,
 min:number,
 max:number,
 label:string
):string{

 if(typeof value!=='string'){
  throw new BadRequestException(label+' required');
 }

 const result=value.trim();

 if(result.length<min||result.length>max){
  throw new BadRequestException('Invalid '+label);
 }

 return result;

}

function amount(value:unknown):bigint{

 if(
  typeof value!=='string'||
  !/^\d{1,19}$/.test(value)
 ){
  throw new BadRequestException(
   'Amount must be an integer paisa string'
  );
 }

 const result=BigInt(value);

 if(result>BigInt('9223372036854775807')){
  throw new BadRequestException('Amount exceeds capacity');
 }

 return result;

}

async function lock(tx:Tx){

 const changed=await tx.$executeRaw`
  UPDATE "HrPayrollWriteGuard"
  SET version=version+1
  WHERE id=1
 `;

 if(changed!==1){
  throw new ConflictException(
   'Payroll serialization guard unavailable'
  );
 }

}

async function currentEvidence(
 tx:Tx,
 proposalId:string
){

 const proposal=
  await tx.hrPayrollSettlementProposal.findUnique({
   where:{id:proposalId},
   include:{
    settlementCase:true,
    approval:true
   }
  });

 if(!proposal||proposal.approval){
  throw new ConflictException(
   'Undecided settlement proposal required'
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

 const status=await settlementCertificationStatus(
  tx,link.verificationId
 );

 const certification=status.rows[0];

 if(
  !certification||
  certification.status!=='REVIEWED'||
  status.evidenceFresh!==true||
  status.categoryEvidenceBound!==true||
  status.certificationEvidenceVersion!==
   'R13D_CERTIFICATION_V2'||
  certification.calculationDigest!==link.calculationDigest||
  certification.settlementCaseId!==proposal.settlementCaseId||
  certification.employeeId!==proposal.settlementCase.employeeId
 ){
  throw new ConflictException(
   'Current independently reviewed certification required'
  );
 }

 const authoritative=
  await reconcileAuthoritativeSettlementEvidence(
   tx,
   link.verificationId
  );

 if(
  authoritative.recordedEvidenceReconciled!==true||
  authoritative.recordedEvidenceBlockers.length!==0||
  authoritative.employment.employmentDatesConsistent!==true||
  authoritative.employment.serviceDurationMatched!==true||
  authoritative.compensation.compensationEvidenceReconciled!==true
 ){

  throw new ConflictException(
   'Documentary evidence cannot override recorded employment or compensation conflicts'
  );

 }

 return {
  proposal,
  link,
  certification,
  authoritative
 };

}

export async function prepareDocumentaryEntitlement(
 tx:Tx,
 actorId:string,
 body:any
){

 await lock(tx);

 const proposalId=uuid(body?.proposalId);

 const category=text(body?.category,3,60,'category');

 if(!CATEGORIES.includes(category)){
  throw new BadRequestException(
   'Unsupported entitlement category'
  );
 }

 const determination=body?.determination;

 if(!['CONFIRMED','NOT_APPLICABLE'].includes(determination)){
  throw new BadRequestException(
   'Explicit entitlement determination required'
  );
 }

 const amountPaisa=amount(body?.amountPaisa);

 if(
  determination==='NOT_APPLICABLE'&&
  amountPaisa!==BigInt(0)
 ){
  throw new ConflictException(
   'Non-applicable entitlement must have zero amount'
  );
 }

 const evidenceReference=text(
  body?.evidenceReference,3,500,'evidence reference'
 );

 const authorityAssessment=text(
  body?.authorityAssessment,20,4000,
  'authoritative record assessment'
 );

 const entitlementAssessment=text(
  body?.entitlementAssessment,20,4000,
  'entitlement assessment'
 );

 const {
  proposal,
  link,
  certification,
  authoritative
 }=await currentEvidence(tx,proposalId);

 if(actorId===proposal.proposedById){
  throw new ForbiddenException(
   'Independent documentary preparer required'
  );
 }

 if(category==='LAST_WORKING_DATE'){

  const lastWorkingDate=text(
   body?.lastWorkingDate,10,10,'last working date'
  );

  if(
   !/^\d{4}-\d{2}-\d{2}$/.test(lastWorkingDate)||
   lastWorkingDate!==
    authoritative.employment.documentedLastWorkingDate||
   lastWorkingDate>
    authoritative.employment.effectiveDate||
   lastWorkingDate<
    authoritative.employment.joiningDate||
   determination!=='CONFIRMED'||
   amountPaisa!==BigInt(0)
  ){
   throw new ConflictException(
    'Last working date must reconcile with settlement closure'
   );
  }

 }

 const certificationCategory=
  category==='LAST_WORKING_DATE'
   ?'EMPLOYMENT'
   :category;

 const certifiedDetermination=
  (certification.categoryEvidence as any)
   ?.[certificationCategory]?.determination;

 if(
  !['CONFIRMED','NOT_APPLICABLE']
   .includes(certifiedDetermination)||
  certifiedDetermination!==determination
 ){

  throw new ConflictException(
   'Documentary determination conflicts with reviewed certification'
  );

 }

 const rows=await tx.$queryRaw<any[]>`
  SELECT
   r13dc4_documentary_expected_amount(
    ${proposalId}::uuid,
    ${category}
   )::text AS amount
 `;

 if(
  rows.length!==1||
  BigInt(rows[0].amount)!==amountPaisa
 ){
  throw new ConflictException(
   'Documentary amount must match settlement calculation'
  );
 }

 const id=randomUUID();

 const assessment=JSON.stringify({
  assessment:entitlementAssessment,
  lastWorkingDate:
   category==='LAST_WORKING_DATE'
    ?body.lastWorkingDate
    :null
 });

 if(assessment.length>4000){
  throw new BadRequestException(
   'Entitlement assessment exceeds storage capacity'
  );
 }

 const created=await tx.$queryRaw<any[]>`
  INSERT INTO "HrPayrollDocumentaryEntitlement"(
   id,
   "proposalId",
   "calculationDigest",
   "evidenceDigest",
   category,
   determination,
   "amountPaisa",
   currency,
   "evidenceReference",
   "authorityAssessment",
   "entitlementAssessment",
   "preparedById"
  )
  VALUES(
   ${id}::uuid,
   ${proposalId}::uuid,
   ${link.calculationDigest},
   ${certification.evidenceDigest},
   ${category},
   ${determination},
   ${amountPaisa},
   'PKR',
   ${evidenceReference},
   ${authorityAssessment},
   ${assessment},
   ${actorId}::uuid
  )
  RETURNING *
 `;

 await tx.auditLog.create({
  data:{
   actorId,
   action:'PAYROLL_DOCUMENTARY_ENTITLEMENT_PREPARED',
   entityType:'HrPayrollDocumentaryEntitlement',
   entityId:id,
   after:{
    proposalId,
    category,
    determination,
    amountPaisa:amountPaisa.toString(),
    financialApprovalAuthorized:false
   }
  }
 });

 return {
  ...created[0],
  status:'PENDING',
  financialApprovalAuthorized:false
 };

}

export async function decideDocumentaryEntitlement(
 tx:Tx,
 actorId:string,
 body:any
){

 await lock(tx);

 const entitlementId=uuid(body?.entitlementId);

 const decision=body?.decision;

 if(!['APPROVED','REJECTED'].includes(decision)){
  throw new BadRequestException('Invalid decision');
 }

 const reviewAssessment=text(
  body?.reviewAssessment,20,4000,'review assessment'
 );

 const rows=await tx.$queryRaw<any[]>`
  SELECT *
  FROM "HrPayrollDocumentaryEntitlementRegister"
  WHERE id=${entitlementId}::uuid
 `;

 if(rows.length!==1||rows[0].status!=='PENDING'){
  throw new ConflictException(
   'Pending documentary determination required'
  );
 }

 const entitlement=rows[0];

 const {
  proposal,
  link,
  certification,
  authoritative
 }=await currentEvidence(tx,entitlement.proposalId);

 const certificationCategory=
  entitlement.category==='LAST_WORKING_DATE'
   ?'EMPLOYMENT'
   :entitlement.category;

 if(
  decision==='APPROVED'&&
  (certification.categoryEvidence as any)
   ?.[certificationCategory]?.determination!==
    entitlement.determination
 ){

  throw new ConflictException(
   'Documentary determination no longer matches certification'
  );

 }

 if(
  decision==='APPROVED'&&
  entitlement.category==='LAST_WORKING_DATE'
 ){

  let assessment:any;

  try{

   assessment=JSON.parse(
    entitlement.entitlementAssessment
   );

  }catch{

   throw new ConflictException(
    'Invalid structured last working date evidence'
   );

  }

  if(
   assessment.lastWorkingDate!==
    authoritative.employment.documentedLastWorkingDate
  ){

   throw new ConflictException(
    'Documentary last working date is inconsistent'
   );

  }

 }

 if(
  actorId===entitlement.preparedById||
  actorId===proposal.proposedById
 ){
  throw new ForbiddenException(
   'Independent documentary reviewer required'
  );
 }

 if(
  entitlement.calculationDigest!==link.calculationDigest||
  entitlement.evidenceDigest!==certification.evidenceDigest
 ){
  throw new ConflictException(
   'Documentary determination is stale'
  );
 }

 if(decision==='APPROVED'){

  if(
   body?.documentsInspected!==true||
   body?.authoritativeRecordsInspected!==true||
   body?.entitlementConfirmed!==true
  ){
   throw new BadRequestException(
    'Explicit independent evidence review required'
   );
  }

  if(amount(body?.confirmedAmountPaisa)!==
     BigInt(entitlement.amountPaisa)){
   throw new ConflictException(
    'Independently confirmed amount does not match'
   );
  }

  if(
   text(
    body?.confirmedEvidenceReference,
    3,500,'confirmed evidence reference'
   )!==entitlement.evidenceReference
  ){
   throw new ConflictException(
    'Reviewed evidence reference does not match'
   );
  }

 }

 const id=randomUUID();

 const created=await tx.$queryRaw<any[]>`
  INSERT INTO "HrPayrollDocumentaryEntitlementDecision"(
   id,
   "entitlementId",
   decision,
   "reviewAssessment",
   "decidedById"
  )
  VALUES(
   ${id}::uuid,
   ${entitlementId}::uuid,
   ${decision},
   ${reviewAssessment},
   ${actorId}::uuid
  )
  RETURNING *
 `;

 await tx.auditLog.create({
  data:{
   actorId,
   action:'PAYROLL_DOCUMENTARY_ENTITLEMENT_'+decision,
   entityType:'HrPayrollDocumentaryEntitlement',
   entityId:entitlementId,
   after:{
    decisionId:id,
    decision,
    proposalId:entitlement.proposalId,
    documentsInspected:
     body?.documentsInspected===true,
    authoritativeRecordsInspected:
     body?.authoritativeRecordsInspected===true,
    financialApprovalAuthorized:false
   }
  }
 });

 return {
  ...created[0],
  financialApprovalAuthorized:false
 };

}

export async function documentaryEntitlementRegister(
 tx:Tx,
 rawProposalId:string
){

 const proposalId=uuid(rawProposalId);

 const rows=await tx.$queryRaw<any[]>`
  SELECT *
  FROM "HrPayrollDocumentaryEntitlementRegister"
  WHERE "proposalId"=${proposalId}::uuid
  ORDER BY "createdAt" DESC,id
  LIMIT 501
 `;

 if(rows.length>500){
  throw new ConflictException(
   'Documentary entitlement register capacity exceeded'
  );
 }

 return {
  proposalId,
  rows,
  financialApprovalAuthorized:false
 };

}
