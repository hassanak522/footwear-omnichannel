import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {createHash} from 'crypto';

import {
 settlementFinancialReadiness
} from './hr-payroll-settlement-readiness';

type Tx=Prisma.TransactionClient;

const CATEGORIES=[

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

] as const;

function identifier(value:unknown):string{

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
 max:number
):string{

 if(
  typeof value!=='string'||
  value.trim().length<min||
  value.trim().length>max
 ){
  throw new BadRequestException(
   'Invalid certification evidence'
  );
 }

 return value.trim();

}

function canonical(value:any):any{

 if(value===null||value===undefined){
  return null;
 }

 if(typeof value==='bigint'){
  return value.toString();
 }

 if(value instanceof Date){
  return value.toISOString();
 }

 if(value instanceof Prisma.Decimal){
  return value.toString();
 }

 if(Array.isArray(value)){
  return value.map(canonical);
 }

 if(typeof value==='object'){

  const result:Record<string,any>={};

  for(const key of Object.keys(value).sort()){
   result[key]=canonical(value[key]);
  }

  return result;

 }

 return value;

}

function digest(value:any):string{

 return createHash('sha256')
  .update(JSON.stringify(canonical(value)))
  .digest('hex');

}

function categoryEvidence(body:any){

 if(
  !body||
  typeof body!=='object'||
  Array.isArray(body)
 ){
  throw new BadRequestException(
   'Complete entitlement category evidence required'
  );
 }

 const result:Record<string,any>={};

 for(const category of CATEGORIES){

  const item=body[category];

  result[category]={

   reference:text(item?.reference,5,500),

   assessment:text(item?.assessment,10,2000)

  };

 }

 return result;

}

async function currentEvidence(
 tx:Tx,
 verificationId:string,
 locationId:string
){

 const readiness=await settlementFinancialReadiness(
  tx,
  verificationId,
  locationId
 );

 if(!readiness.preparationReady){
  throw new ConflictException(
   'Settlement preparation is not reconciled'
  );
 }

 const evidence=canonical({

  verificationId,

  locationId,

  calculationDigest:readiness.calculationDigest,

  settlementCaseId:readiness.settlementCaseId,

  employeeId:readiness.employeeId,

  preparationReady:readiness.preparationReady,

  grossPaisa:readiness.grossPaisa,

  deductionPaisa:readiness.deductionPaisa,

  netPaisa:readiness.netPaisa,

  allocationId:readiness.allocationId,

  allocationDecisionId:readiness.allocationDecisionId,

  creditEvidence:[...readiness.creditEvidence].sort(
   (a,b)=>a.agreementId.localeCompare(b.agreementId)
  ),

  authoritativeEvidence:readiness.authoritativeEvidence,

  calculationBlockers:[
   ...readiness.calculationBlockers
  ].sort()

 });

 return {

  evidence,

  evidenceDigest:digest(evidence)

 };

}

export async function prepareSettlementCertification(
 tx:Tx,
 actorId:string,
 body:any
){

 const verificationId=identifier(
  body?.verificationId
 );

 const locationId=identifier(
  body?.locationId
 );

 const reason=text(body?.reason,5,2000);

 const categories=categoryEvidence(
  body?.categoryEvidence
 );

 const current=await currentEvidence(
  tx,verificationId,locationId
 );

 if(
  body?.calculationDigest!==
   current.evidence.calculationDigest
 ){
  throw new ConflictException(
   'Settlement calculation digest mismatch'
  );
 }

 const versions=await tx.$queryRaw<any[]>`

  SELECT COALESCE(MAX("version"),0)+1
   AS "nextVersion"

  FROM "HrPayrollSettlementCertification"

  WHERE "verificationId"=${verificationId}::uuid

 `;

 const version=Number(versions[0].nextVersion);

 const rows=await tx.$queryRaw<any[]>`

  INSERT INTO "HrPayrollSettlementCertification" (

   "verificationId",

   "locationId",

   "version",

   "calculationDigest",

   "evidenceDigest",

   "evidenceSnapshot",

   "categoryEvidence",

   "reason",

   "preparedById"

  ) VALUES (

   ${verificationId}::uuid,

   ${locationId}::uuid,

   ${version}::integer,

   ${current.evidence.calculationDigest},

   ${current.evidenceDigest},

   ${JSON.stringify(current.evidence)}::jsonb,

   ${JSON.stringify(categories)}::jsonb,

   ${reason},

   ${actorId}::uuid

  )

  RETURNING *

 `;

 const certification=rows[0];

 await tx.auditLog.create({

  data:{

   actorId,

   action:'HR_SETTLEMENT_CERTIFICATION_PREPARED',

   entityType:'HrPayrollSettlementCertification',

   entityId:certification.id,

   after:{

    verificationId,

    locationId,

    version,

    evidenceDigest:current.evidenceDigest

   }

  }

 });

 return {

  certification,

  entitlementVerified:false,

  financialApprovalAuthorized:false,

  financialActivation:false

 };

}

export async function decideSettlementCertification(
 tx:Tx,
 actorId:string,
 body:any
){

 const certificationId=identifier(
  body?.certificationId
 );

 const decision=text(body?.decision,3,10);

 const reason=text(body?.reason,5,2000);

 if(!['REVIEWED','REJECTED'].includes(decision)){
  throw new BadRequestException(
   'Invalid certification decision'
  );
 }

 const rows=await tx.$queryRaw<any[]>`

  SELECT *

  FROM "HrPayrollSettlementCertification"

  WHERE "id"=${certificationId}::uuid

 `;

 const certification=rows[0];

 if(!certification){
  throw new NotFoundException(
   'Settlement certification not found'
  );
 }

 if(certification.preparedById===actorId){
  throw new ForbiddenException(
   'Independent certification reviewer required'
  );
 }

 if(
  digest(certification.evidenceSnapshot)!==
   certification.evidenceDigest
 ){
  throw new ConflictException(
   'Stored certification evidence digest invalid'
  );
 }

 if(
  body?.evidenceDigest!==
   certification.evidenceDigest
 ){
  throw new ConflictException(
   'Certification evidence digest mismatch'
  );
 }

 if(decision==='REVIEWED'){

  const current=await currentEvidence(

   tx,

   certification.verificationId,

   certification.locationId

  );

  if(
   current.evidenceDigest!==
    certification.evidenceDigest
  ){
   throw new ConflictException(
    'Settlement evidence changed; new certification required'
   );
  }

 }

 const decisions=await tx.$queryRaw<any[]>`

  INSERT INTO "HrPayrollSettlementCertificationDecision" (

   "certificationId",

   "decision",

   "evidenceDigest",

   "reason",

   "decidedById"

  ) VALUES (

   ${certificationId}::uuid,

   ${decision},

   ${certification.evidenceDigest},

   ${reason},

   ${actorId}::uuid

  )

  RETURNING *

 `;

 const result=decisions[0];

 await tx.auditLog.create({

  data:{

   actorId,

   action:'HR_SETTLEMENT_CERTIFICATION_DECIDED',

   entityType:
    'HrPayrollSettlementCertificationDecision',

   entityId:result.id,

   after:{

    certificationId,

    decision,

    evidenceDigest:certification.evidenceDigest

   }

  }

 });

 return {

  decision:result,

  documentaryCertificationReviewed:
   decision==='REVIEWED',

  entitlementVerified:false,

  financialApprovalAuthorized:false,

  financialActivation:false

 };

}

export async function settlementCertificationStatus(
 tx:Tx,
 verificationId:string
){

 const rows=await tx.$queryRaw<any[]>`

  SELECT *

  FROM "HrPayrollSettlementCertificationRegister"

  WHERE "verificationId"=${verificationId}::uuid

  ORDER BY "version" DESC

  LIMIT 501

 `;

 if(rows.length>500){
  throw new ConflictException(
   'Certification register capacity exceeded'
  );
 }

 const latest=rows[0];

 let evidenceFresh=false;

 let freshnessError:string|null=null;

 if(latest&&latest.status==='REVIEWED'){

  try{

   const current=await currentEvidence(

    tx,

    verificationId,

    latest.locationId

   );

   evidenceFresh=

    current.evidenceDigest===latest.evidenceDigest;

  }catch(error){

   freshnessError=error instanceof Error

    ?error.message

    :'Evidence freshness unavailable';

  }

 }

 return {

  rows,

  latestCertificationId:latest?.id??null,

  documentaryCertificationReviewed:
   latest?.status==='REVIEWED',

  evidenceFresh,

  freshnessError,

  entitlementVerified:false,

  financialApprovalAuthorized:false,

  financialActivation:false

 };

}
