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

  SELECT *

  FROM "HrPayrollActivationRegister"

  ORDER BY "operation"

 `;

 return {

  operations,

  releaseCertified:false,

  financialExecutionAuthorized:false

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

  throw new ConflictException(
   'Financial release certification required'
  );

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

 return {

  decision:result[0],

  executionAuthorized:false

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
  }[]
 >`

  SELECT
   "executionAuthorized",
   "releaseStatus"

  FROM "HrPayrollFinancialReleaseRegister"

  WHERE "operation"=${target}

 `;

 if(
  rows.length!==1||
  rows[0].executionAuthorized!==true||
  rows[0].releaseStatus!=='ACTIVATION_READY'
 ){

  throw new ConflictException(
   'Financial operation or dependency disabled: '+target
  );

 }

}
