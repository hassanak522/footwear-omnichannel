import { isDeepStrictEqual } from 'node:util';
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

function money(value:unknown):bigint{

 if(
  typeof value!=='string'||
  !/^[0-9]{1,19}$/.test(value)
 ){
  throw new BadRequestException(
   'Integer paisa amount required'
  );
 }

 const result=BigInt(value);

 if(result<=0n||result>9223372036854775807n){
  throw new BadRequestException('Invalid allocation amount');
 }

 return result;

}

async function assertFreshVerification(
 tx:Tx,
 verificationId:string
){

 const detail=await settlementVerificationDetail(
  tx,
  verificationId
 );

 if(
  detail.verification.decision?.decision!=='REVIEWED'||
  !detail.digestValid||
  detail.superseded||
  !detail.recalculationMatched
 ){
  throw new ConflictException(
   'Current reviewed settlement verification required'
  );
 }

 return detail.verification;

}

export async function prepareSettlementCreditAllocation(
 tx:Tx,
 actorId:string,
 body:any
){

 const verificationId=identifier(body?.verificationId);

 const note=reason(body?.reason);

 const verification=await assertFreshVerification(
  tx,
  verificationId
 );

 if(
  body?.calculationDigest!==verification.calculationDigest
 ){
  throw new ConflictException(
   'Settlement calculation digest changed'
  );
 }

 if(
  !Array.isArray(body?.allocations)||
  body.allocations.length<1||
  body.allocations.length>500
 ){
  throw new BadRequestException(
   'Between 1 and 500 allocations required'
  );
 }

 const seen=new Set<string>();

 let total=0n;

 const allocations=body.allocations.map((item:any)=>{

  const agreementId=identifier(item?.agreementId);

  if(seen.has(agreementId)){
   throw new BadRequestException(
    'Duplicate credit agreement allocation'
   );
  }

  seen.add(agreementId);

  const amount=money(item?.amountPaisa);

  total+=amount;

  return {
   agreementId,
   amountPaisa:amount.toString()
  };

 });

 if(total>9223372036854775807n){
  throw new BadRequestException(
   'Allocation total exceeds monetary limit'
  );
 }

 allocations.sort(
  (a:any,b:any)=>
   a.agreementId.localeCompare(b.agreementId)
 );

 const previous=await tx.$queryRaw<any[]>`
  SELECT *
  FROM "HrPayrollSettlementCreditAllocationRegister"
  WHERE "verificationId"=${verificationId}::uuid
  ORDER BY "version" DESC
  LIMIT 1
 `;

 const latest=previous[0];

 if(latest?.status==='PENDING'){

  if(
   latest.preparedById===actorId&&
   latest.calculationDigest===verification.calculationDigest&&
   String(latest.amountPaisa)===total.toString()&&
   isDeepStrictEqual(latest.allocations,allocations)
  ){
   return {
    allocation:latest,
    existing:true,
    creditRecoveryExecuted:false,
    financialActivation:false
   };
  }

  throw new ConflictException(
   'Pending allocation requires a decision'
  );

 }

 if(latest?.status==='APPROVED'){
  throw new ConflictException(
   'Credit allocation already approved'
  );
 }

 const version=Number(latest?.version??0)+1;

 const records=await tx.$queryRaw<any[]>`
  INSERT INTO "HrPayrollSettlementCreditAllocation" (
   "verificationId",
   "version",
   "calculationDigest",
   "amountPaisa",
   "allocations",
   "reason",
   "preparedById"
  )
  VALUES (
   ${verificationId}::uuid,
   ${version}::integer,
   ${verification.calculationDigest},
   ${total}::bigint,
   ${JSON.stringify(allocations)}::jsonb,
   ${note},
   ${actorId}::uuid
  )
  RETURNING *
 `;

 const allocation=records[0];

 await tx.auditLog.create({
  data:{
   actorId,
   action:'HR_SETTLEMENT_CREDIT_ALLOCATION_PREPARED',
   entityType:'HrPayrollSettlementCreditAllocation',
   entityId:allocation.id,
   after:{
    verificationId,
    version,
    amountPaisa:total.toString(),
    creditRecoveryExecuted:false
   }
  }
 });

 return {
  allocation,
  existing:false,
  creditRecoveryExecuted:false,
  financialActivation:false
 };

}

export async function decideSettlementCreditAllocation(
 tx:Tx,
 actorId:string,
 body:any
){

 const allocationId=identifier(body?.allocationId);

 const decision=body?.decision;

 const note=reason(body?.reason);

 if(!['APPROVED','REJECTED'].includes(decision)){
  throw new BadRequestException(
   'Invalid allocation decision'
  );
 }

 const rows=await tx.$queryRaw<any[]>`
  SELECT *
  FROM "HrPayrollSettlementCreditAllocationRegister"
  WHERE "id"=${allocationId}::uuid
 `;

 const allocation=rows[0];

 if(!allocation){
  throw new NotFoundException(
   'Credit allocation not found'
  );
 }

 if(allocation.preparedById===actorId){
  throw new ForbiddenException(
   'Independent allocation reviewer required'
  );
 }

 const documentaryReview =
  await tx.hrPayrollSettlementVerificationDecision.findUnique({
   where:{
    verificationId:allocation.verificationId
   }
  });

 if(documentaryReview?.decision!=='REVIEWED'){
  throw new ConflictException(
   'Reviewed settlement verification required'
  );
 }

 if(documentaryReview.reviewedById===actorId){
  throw new ForbiddenException(
   'Documentary reviewer cannot decide credit allocation'
  );
 }

 if(allocation.decisionId){
  throw new ConflictException(
   'Allocation already decided'
  );
 }

 if(decision==='APPROVED'){

  const verification=await assertFreshVerification(
   tx,
   allocation.verificationId
  );

  if(
   verification.calculationDigest!==
   allocation.calculationDigest
  ){
   throw new ConflictException(
    'Allocation calculation changed'
   );
  }

 }

 const records=await tx.$queryRaw<any[]>`
  INSERT INTO "HrPayrollSettlementCreditAllocationDecision" (
   "allocationId",
   "decision",
   "reason",
   "decidedById"
  )
  VALUES (
   ${allocationId}::uuid,
   ${decision},
   ${note},
   ${actorId}::uuid
  )
  RETURNING *
 `;

 const record=records[0];

 await tx.auditLog.create({
  data:{
   actorId,
   action:'HR_SETTLEMENT_CREDIT_ALLOCATION_DECIDED',
   entityType:'HrPayrollSettlementCreditAllocationDecision',
   entityId:record.id,
   after:{
    allocationId,
    decision,
    creditRecoveryExecuted:false
   }
  }
 });

 return {
  decision:record,
  allocationApproved:decision==='APPROVED',
  creditRecoveryExecuted:false,
  settlementApprovalAuthorized:false,
  accountingPostingAuthorized:false,
  financialActivation:false
 };

}
