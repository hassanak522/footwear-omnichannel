import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';
import {createHash} from 'crypto';

import {
 calculateSettlementEntitlements
} from './hr-payroll-settlement-calculation';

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
   'Valid settlement verification evidence required'
  );
 }

 return value.trim();

}

function canonical(value:any):any{

 if(typeof value==='bigint'){
  return value.toString();
 }

 if(value instanceof Date){
  return value.toISOString();
 }

 if(Array.isArray(value)){
  return value.map(canonical);
 }

 if(value!==null&&typeof value==='object'){

  return Object.fromEntries(
   Object.keys(value)
    .sort()
    .filter(key=>value[key]!==undefined)
    .map(key=>[key,canonical(value[key])])
  );

 }

 return value;

}

function json(value:any):Prisma.InputJsonValue{
 return canonical(value) as Prisma.InputJsonValue;
}

function digest(value:any):string{

 return createHash('sha256')
  .update(JSON.stringify(canonical(value)))
  .digest('hex');

}

const INPUT_FIELDS=[
 'policyId',
 'lastWorkingDate',
 'supportingReference',
 'salaryBasePaisa',
 'salaryBasis',
 'unpaidSalaryDays',
 'eligibleLeaveDays',
 'noticeAdjustmentDays',
 'noticeDirection',
 'unpaidSalaryFrom',
 'unpaidSalaryTo',
 'creditRecoveryPaisa',
 'commissionPaisa',
 'bonusPaisa',
 'incomeTaxPaisa'
] as const;

function calculationInput(body:any):Record<string,any>{

 if(
  !body||
  typeof body!=='object'||
  Array.isArray(body)
 ){
  throw new BadRequestException(
   'Settlement calculation input required'
  );
 }

 const input:Record<string,any>={};

 for(const field of INPUT_FIELDS){

  if(body[field]!==undefined){
   input[field]=body[field];
  }

 }

 return input;

}

async function calculateSnapshot(
 tx:Tx,
 settlementCaseId:string,
 input:any
){

 const result=await calculateSettlementEntitlements(
  tx,
  settlementCaseId,
  input
 );

 const snapshot={
  ...result,
  recoverableCredits:[
   ...result.recoverableCredits
  ].sort((a,b)=>
   a.agreementId.localeCompare(b.agreementId)
  )
 };

 return {
  snapshot,
  calculationDigest:digest(snapshot)
 };

}

export async function prepareSettlementVerification(
 tx:Tx,
 actorId:string,
 body:any
){

 const settlementCaseId=identifier(
  body?.settlementCaseId
 );

 const input=calculationInput(
  body?.calculation
 );

 const result=await calculateSnapshot(
  tx,
  settlementCaseId,
  input
 );

 const snapshot=result.snapshot;

 const latest=
  await tx.hrPayrollSettlementVerification.findFirst({
   where:{settlementCaseId},
   orderBy:{version:'desc'},
   include:{decision:true}
  });

 if(latest&&!latest.decision){

  if(
   latest.preparedById===actorId&&
   latest.calculationDigest===result.calculationDigest&&
   digest(latest.calculationInput)===digest(input)
  ){
   return {
    verification:latest,
    existing:true,
    financialApproval:false,
    financialActivation:false
   };
  }

  throw new ConflictException(
   'Pending settlement verification requires a decision'
  );

 }

 const record=
  await tx.hrPayrollSettlementVerification.create({
   data:{

    settlementCaseId,

    policyId:snapshot.policyId,

    version:(latest?.version??0)+1,

    currency:'PKR',

    grossPaisa:BigInt(snapshot.grossPaisa),

    deductionPaisa:BigInt(snapshot.deductionPaisa),

    netPaisa:BigInt(snapshot.netPaisa),

    calculationInput:json(input),

    calculationSnapshot:json(snapshot),

    calculationDigest:result.calculationDigest,

    supportingReference:snapshot.supportingReference,

    preparedById:actorId

   }
  });

 await tx.auditLog.create({
  data:{
   actorId,
   action:'HR_SETTLEMENT_VERIFICATION_PREPARED',
   entityType:'HrPayrollSettlementVerification',
   entityId:record.id,
   after:json({
    settlementCaseId,
    policyId:record.policyId,
    version:record.version,
    calculationDigest:record.calculationDigest,
    financialApproval:false
   })
  }
 });

 return {
  verification:record,
  existing:false,
  financialApproval:false,
  financialActivation:false
 };

}

export async function reviewSettlementVerification(
 tx:Tx,
 actorId:string,
 body:any
){

 const verificationId=identifier(
  body?.verificationId
 );

 const decision=body?.decision;

 if(!['REVIEWED','REJECTED'].includes(decision)){
  throw new BadRequestException(
   'Invalid settlement verification decision'
  );
 }

 const reason=text(body?.reason,5,2000);

 const verification=
  await tx.hrPayrollSettlementVerification.findUnique({
   where:{id:verificationId},
   include:{
    decision:true,
    settlementCase:true
   }
  });

 if(!verification){
  throw new NotFoundException(
   'Settlement verification not found'
  );
 }

 if(
  verification.preparedById===actorId||
  verification.settlementCase.createdById===actorId
 ){
  throw new ForbiddenException(
   'Independent settlement reviewer required'
  );
 }

 if(verification.decision){
  throw new ConflictException(
   'Settlement verification already decided'
  );
 }

 const latest=
  await tx.hrPayrollSettlementVerification.findFirst({
   where:{
    settlementCaseId:verification.settlementCaseId
   },
   orderBy:{version:'desc'},
   select:{id:true}
  });

 if(latest?.id!==verification.id){
  throw new ConflictException(
   'Settlement verification superseded'
  );
 }

 const reviewEvidence:Record<string,any>={
  calculationDigest:verification.calculationDigest,
  financialApproval:false,
  entitlementVerified:false,
  statutoryComplianceCertified:false
 };

 if(decision==='REVIEWED'){

  if(body?.calculationDigest!==verification.calculationDigest){
   throw new ConflictException(
    'Reviewed calculation digest mismatch'
   );
  }

  if(
   digest(verification.calculationSnapshot)!==
   verification.calculationDigest
  ){
   throw new ConflictException(
    'Stored calculation integrity mismatch'
   );
  }

  const recalculated=await calculateSnapshot(
   tx,
   verification.settlementCaseId,
   verification.calculationInput
  );

  if(
   recalculated.calculationDigest!==
   verification.calculationDigest
  ){
   throw new ConflictException(
    'Settlement evidence changed. Reject and recalculate.'
   );
  }

  const required=[
   'employment',
   'compensation',
   'attendance',
   'leave',
   'gratuity',
   'notice',
   'credit',
   'commission',
   'bonus',
   'tax'
  ];

  const documentaryReferences:Record<string,string>={};

  for(const category of required){

   documentaryReferences[category]=text(
    body?.documentaryReferences?.[category],
    5,
    500
   );

  }

  reviewEvidence.documentaryReferences=
   documentaryReferences;

  reviewEvidence.recalculationMatched=true;

  reviewEvidence.reviewType=
   'DOCUMENTARY_REVIEW_ONLY';

  reviewEvidence.remainingBlockers=
   recalculated.snapshot.blockers;

 }

 const record=
  await tx.hrPayrollSettlementVerificationDecision.create({
   data:{
    verificationId,
    decision,
    reason,
    reviewEvidence:json(reviewEvidence),
    reviewedById:actorId
   }
  });

 await tx.auditLog.create({
  data:{
   actorId,
   action:'HR_SETTLEMENT_VERIFICATION_DECIDED',
   entityType:'HrPayrollSettlementVerificationDecision',
   entityId:record.id,
   after:json({
    verificationId,
    decision,
    financialApproval:false
   })
  }
 });

 return {
  decision:record,
  documentaryReviewed:decision==='REVIEWED',
  entitlementVerified:false,
  financialApproval:false,
  financialActivation:false
 };

}

export async function settlementVerificationDetail(
 tx:Tx,
 verificationId:string
){

 const verification=
  await tx.hrPayrollSettlementVerification.findUnique({
   where:{id:verificationId},
   include:{decision:true}
  });

 if(!verification){
  throw new NotFoundException(
   'Settlement verification not found'
  );
 }

 const latest=
  await tx.hrPayrollSettlementVerification.findFirst({
   where:{
    settlementCaseId:verification.settlementCaseId
   },
   orderBy:{version:'desc'},
   select:{id:true}
  });

 const digestValid=
  digest(verification.calculationSnapshot)===
  verification.calculationDigest;

 let recalculationMatched=false;

 let recalculationError:string|null=null;

 if(latest?.id===verification.id&&digestValid){

  try{

   const recalculated=await calculateSnapshot(
    tx,
    verification.settlementCaseId,
    verification.calculationInput
   );

   recalculationMatched=
    recalculated.calculationDigest===
    verification.calculationDigest;

  }catch(error:any){

   if(
    error instanceof BadRequestException||
    error instanceof ConflictException||
    error instanceof NotFoundException
   ){
    recalculationError=error.message;
   }else{
    throw error;
   }

  }

 }

 return {
  verification,
  digestValid,
  superseded:latest?.id!==verification.id,
  recalculationMatched,
  recalculationError,
  entitlementVerified:false,
  financialApproval:false,
  financialActivation:false
 };

}
