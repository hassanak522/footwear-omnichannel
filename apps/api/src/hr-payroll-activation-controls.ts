import type {Principal} from './auth';
import {reauthenticateOwner} from './owner-authorization';
import {releaseReadiness} from './financial-release-readiness';
import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

const OPERATIONS=new Set([

 'PAYROLL_AUTHORIZATION',

 'SALARY_PAYMENT',

 'CREDIT_DISBURSEMENT',

 'CREDIT_RECOVERY',

 'STATUTORY_RECOGNITION',

 'STATUTORY_REMITTANCE',

 'SETTLEMENT_APPROVAL',

 'SETTLEMENT_PAYMENT',

 'SETTLEMENT_RECEIVABLE_COLLECTION',

 'FUNDING_VERIFICATION',

 'ACCOUNTING_POSTING'

]);

function operation(value:unknown,allowAll=false){

 const result=String(value??'').trim();

 if(
  !OPERATIONS.has(result)&&
  !(allowAll&&result==='ALL')
 ){

  throw new BadRequestException(
   'Invalid financial operation'
  );

 }

 return result;

}

function text(
 value:unknown,
 minimum:number,
 maximum:number
){

 if(typeof value!=='string'){

  throw new BadRequestException(
   'Documentary text required'
  );

 }

 const result=value.trim();

 if(
  result.length<minimum||
  result.length>maximum
 ){

  throw new BadRequestException(
   'Invalid documentary text length'
  );

 }

 return result;

}

function uuid(value:unknown){

 const result=String(value??'');

 if(
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result)
 ){

  throw new BadRequestException(
   'Valid request identifier required'
  );

 }

 return result;

}

export async function payrollActivationStatus(tx:Tx){

 const operations=await tx.$queryRaw<any[]>`

  SELECT

   r.*,

   q."evidenceReference",

   q."reason" AS "requestReason",

   c."reviewedById" AS "releaseReviewedById",

   c."assessment" AS "releaseAssessment",

   c."createdAt" AS "releaseCertifiedAt",
   o."ownerId" AS "directOwnerId",o."decision" AS "ownerDecision"

  FROM "HrPayrollFinancialReleaseRegister" r

  LEFT JOIN "HrPayrollActivationRequest" q

   ON q.id=r."latestRequestId"

  LEFT JOIN "HrPayrollReleaseCertification" c

   ON c."requestId"=q.id

  LEFT JOIN "R22PayrollOwnerRelease" o ON o."requestId"=q.id

  ORDER BY r."operation"

 `;

 return {

  operations,

  releaseCertified:operations.some(
   row=>row.executionAuthorized===true
  ),

  financialExecutionAuthorized:operations.some(
   row=>
    row.executionAuthorized===true&&
    row.releaseStatus==='ACTIVATION_READY'
  )

 };

}

export async function requestPayrollActivation(
 tx:Tx,
 actorId:string,
 body:any
){

 const target=operation(body?.operation);

 const action=String(body?.action??'');

 if(!['ENABLE','SUSPEND'].includes(action)){

  throw new BadRequestException(
   'Invalid activation action'
  );

 }

 const reason=text(body?.reason,10,2000);

 const reference=text(
  body?.evidenceReference,5,500
 );

 const rows=await tx.$queryRaw<any[]>`

  INSERT INTO "HrPayrollActivationRequest"(

   "operation",

   "action",

   "reason",

   "evidenceReference",

   "requestedById"

  )

  VALUES(

   ${target},

   ${action},

   ${reason},

   ${reference},

   ${actorId}::uuid

  )

  RETURNING *

 `;

 return {

  request:rows[0],

  executionAuthorized:false

 };

}

export async function decidePayrollActivation(
 tx:Tx,
 actorId:string,
 body:any
){

 const requestId=uuid(body?.requestId);

 const decision=String(body?.decision??'');

 const reason=text(body?.reason,10,2000);

 if(
  !['APPROVED','REJECTED'].includes(decision)
 ){

  throw new BadRequestException(
   'Invalid activation decision'
  );

 }

 const rows=await tx.$queryRaw<any[]>`

  SELECT *

  FROM "HrPayrollActivationRequest"

  WHERE "id"=${requestId}::uuid

 `;

 const request=rows[0];

 if(!request){

  throw new NotFoundException(
   'Activation request not found'
  );

 }

 if(request.requestedById===actorId){

  throw new ForbiddenException(
   'Independent activation decision required'
  );

 }

 if(
  request.action==='ENABLE'&&
  decision==='APPROVED'
 ){

  if(
   body?.releaseEvidenceReviewed!==true&&
   body?.releaseEvidenceReviewed!=='true'
  ){

   throw new BadRequestException(
    'Independent release evidence review required'
   );

  }

  if(body?.confirmedEvidenceReference!==request.evidenceReference){

   throw new ConflictException(
    'Release evidence reference mismatch'
   );

  }

  await tx.$queryRaw<any[]>`

   SELECT r13dc4_assert_release_dependencies(
    ${request.operation}::text
   )::text AS "dependencyCheck"

  `;

  await tx.$executeRaw`

   INSERT INTO "HrPayrollReleaseCertification"(
    "requestId",
    "reviewedById",
    "evidenceReference",
    "assessment"
   )

   VALUES(
    ${requestId}::uuid,
    ${actorId}::uuid,
    ${request.evidenceReference},
    ${text(body?.releaseAssessment,20,2000)}
   )

  `;

 }

 const result=await tx.$queryRaw<any[]>`

  INSERT INTO "HrPayrollActivationDecision"(

   "requestId",

   "decision",

   "reason",

   "decidedById"

  )

  VALUES(

   ${requestId}::uuid,

   ${decision},

   ${reason},

   ${actorId}::uuid

  )

  RETURNING *

 `;

 const release=await tx.$queryRaw<any[]>`

  SELECT *

  FROM "HrPayrollFinancialReleaseRegister"

  WHERE "operation"=${request.operation}

 `;

 return {

  decision:result[0],

  release:release[0],

  executionAuthorized:
   release[0]?.executionAuthorized===true&&
   release[0]?.releaseStatus==='ACTIVATION_READY'

 };

}

export async function suspendPayrollOperation(
 tx:Tx,
 actorId:string,
 body:any
){

 const target=operation(body?.operation,true);

 const reason=text(body?.reason,10,2000);

 const rows=await tx.$queryRaw<any[]>`

  INSERT INTO "HrPayrollEmergencySuspension"(

   "operation",

   "reason",

   "suspendedById"

  )

  VALUES(

   ${target},

   ${reason},

   ${actorId}::uuid

  )

  RETURNING *

 `;

 return {

  suspension:rows[0],

  executionAuthorized:false

 };

}

export async function assertPayrollOperationEnabled(
 tx:Tx,
 rawOperation:string
):Promise<void>{

 const target=operation(rawOperation);

 const rows=await tx.$queryRaw<
  {
   executionAuthorized:boolean;
   releaseStatus:string;
   disabledDependencyCount:bigint;
  }[]
 >`

  SELECT

   "executionAuthorized",

   "releaseStatus",

   "disabledDependencyCount"

  FROM "HrPayrollFinancialReleaseRegister"

  WHERE "operation"=${target}

 `;

 if(
  rows.length!==1||
  rows[0].executionAuthorized!==true||
  rows[0].releaseStatus!=='ACTIVATION_READY'||
  rows[0].disabledDependencyCount!==BigInt(0)
 ){

  throw new ConflictException(
   'Financial operation or transitive dependency disabled: '+target
  );

 }

 await tx.$queryRaw<any[]>`

  SELECT

   r13d8a_assert_operation_enabled(
    ${target}::text
   )::text AS "releaseCheck"

 `;

}

// The owner can authorize availability of payroll operations, not execute or
// self-review a salary payment, credit, funding instruction or accounting event.
export async function authorizeOwnerPayrollRelease(tx:Tx,user:Principal,body:any){
 const reason=await reauthenticateOwner(tx,user,body);
 const reference=text(body?.evidenceReference,5,500);
 const assessment=text(body?.releaseAssessment,20,2000);
 if(body?.releaseEvidenceReviewed!==true)throw new BadRequestException('Review the actual release evidence before authorization');
 const rows=await tx.$queryRaw<any[]>`
  SELECT version,value FROM "EnterprisePolicy" WHERE code='R22_RUNTIME_CONFIGURATION' FOR SHARE
 `;
 const config=rows[0];
 if(rows.length!==1||!Number.isInteger(body?.expectedVersion)||body.expectedVersion!==Number(config.version)){
  throw new ConflictException('Runtime configuration changed; refresh release readiness');
 }
 const state=config.value as {values:Record<string,string|null>;pending:unknown};
 if(!state?.values)throw new ConflictException('Database-managed accounting configuration required');
 const mode=String(body?.mode??'ENABLE');
 const results:any[]=[];
 const decide=async(request:any,decision:'APPROVED'|'REJECTED')=>{
  if(request.requestedById!==user.id||request.evidenceReference!==reference)throw new ConflictException('Use the exact request evidence reference and the original owner');
  await tx.$executeRaw`
   INSERT INTO "R22PayrollOwnerRelease"("requestId","ownerId","operation","decision","runtimeVersion","evidenceReference","assessment","reason")
   VALUES (${request.id}::uuid,${user.id}::uuid,${request.operation},${decision},${Number(config.version)},${reference},${assessment},${reason})
  `;
  if(decision==='APPROVED'){
   await tx.$executeRaw`
    INSERT INTO "HrPayrollReleaseCertification"("requestId","reviewedById","evidenceReference","assessment")
    VALUES (${request.id}::uuid,${user.id}::uuid,${reference},${assessment})
   `;
  }
  await tx.$executeRaw`
   INSERT INTO "HrPayrollActivationDecision"("requestId","decision","reason","decidedById")
   VALUES (${request.id}::uuid,${decision},${reason},${user.id}::uuid)
  `;
  await tx.auditLog.create({data:{actorId:user.id,entityType:'PayrollOwnerRelease',entityId:request.id,action:'PAYROLL_OWNER_RELEASE_'+decision,
   after:{operation:request.operation,decision,reason,reference,assessment,runtimeVersion:Number(config.version),authorizationMode:'OWNER_DIRECT_POLICY',moneyMoved:false}}});
  results.push({operation:request.operation,requestId:request.id,status:decision});
 };
 if(mode==='CANCEL_PENDING'){
  const id=uuid(body?.requestId);
  const pending=await tx.$queryRaw<any[]>`
   SELECT r.* FROM "HrPayrollActivationRequest" r LEFT JOIN "HrPayrollActivationDecision" d ON d."requestId"=r.id
   WHERE r.id=${id}::uuid AND d.id IS NULL FOR UPDATE OF r
  `;
  if(pending.length!==1)throw new ConflictException('Pending request unavailable');
  await decide(pending[0],'REJECTED');
  return {results};
 }
 if(mode!=='ENABLE')throw new BadRequestException('Unsupported payroll owner release mode');
 if(state.pending)throw new ConflictException('Resolve the pending runtime configuration proposal before release');
 const readiness=await releaseReadiness(tx,state.values);
 if(!readiness.payrollReady)throw new ConflictException('Active accounting cutover and complete, distinct, correctly classified payroll mappings at all active locations required');
 if(!Array.isArray(body?.operations)||body.operations.length<1||body.operations.length>OPERATIONS.size)throw new BadRequestException('Select payroll operations explicitly');
 const requested=new Set<string>(body.operations.map((v:unknown)=>operation(v)));
 if(requested.size!==body.operations.length)throw new BadRequestException('Duplicate operation selection');
 const dependencies=await tx.$queryRaw<any[]>`SELECT "operation","requiredOperation","cycleDetected" FROM "HrPayrollTransitiveActivationDependency"`;
 if(dependencies.some(d=>d.cycleDetected))throw new ConflictException('Payroll dependency cycle');
 const existing=await tx.$queryRaw<any[]>`SELECT "operation","executionAuthorized","releaseStatus" FROM "HrPayrollFinancialReleaseRegister"`;
 const available=new Set<string>(existing.filter(r=>r.executionAuthorized===true).map(r=>r.operation));
 // Transitive dependency ordering; never implicitly authorize unselected operations.
 const waiting=new Set(requested);
 while(waiting.size){
  const next=[...waiting].find(op=>dependencies.filter(d=>d.operation===op).every(d=>available.has(d.requiredOperation)));
  if(!next)throw new ConflictException('Select or authorize required payroll dependencies: '+[...waiting].join(', '));
  waiting.delete(next);
  if(available.has(next)){
   results.push({operation:next,status:'ALREADY_ENABLED'});
   continue;
  }
  const pending=await tx.$queryRaw<any[]>`
   SELECT r.* FROM "HrPayrollActivationRequest" r LEFT JOIN "HrPayrollActivationDecision" d ON d."requestId"=r.id
   WHERE r.operation=${next} AND d.id IS NULL FOR UPDATE OF r
  `;
  if(pending.length>1)throw new ConflictException('Multiple pending requests for '+next);
  if(pending.length===1){
   if(pending[0].action!=='ENABLE'||pending[0].requestedById!==user.id||pending[0].evidenceReference!==reference)throw new ConflictException('Resolve pending request for '+next+' first; use its exact evidence reference or cancel it');
   await decide(pending[0],'APPROVED');
  }else{
   const created=await requestPayrollActivation(tx,user.id,{operation:next,action:'ENABLE',evidenceReference:reference,reason});
   await decide(created.request,'APPROVED');
  }
  const release=await tx.$queryRaw<any[]>`SELECT "releaseStatus","executionAuthorized" FROM "HrPayrollFinancialReleaseRegister" WHERE "operation"=${next}`;
  if(release.length!==1||release[0].executionAuthorized!==true||release[0].releaseStatus!=='ACTIVATION_READY'){
   throw new ConflictException('Operation did not reach activation ready: '+next);
  }
  available.add(next);
 }
 return {results};
}
