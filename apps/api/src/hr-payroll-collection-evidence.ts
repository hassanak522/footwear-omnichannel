import {
 BadRequestException,
 ConflictException,
 ForbiddenException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {randomUUID} from 'crypto';

import {
 prepareSettlementReceivableCollection
} from './hr-payroll-settlement-receivable';

import {
 recordSettlementReceivableCollection
} from './hr-payroll-receivable-execution';

type Tx=Prisma.TransactionClient;

function identifier(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException(
   'Valid submission identifier required'
  );
 }

 return value.toLowerCase();

}

export async function submitCollectionEvidence(
 tx:Tx,
 actorId:string,
 body:any
){

 const preview=
  await prepareSettlementReceivableCollection(
   tx,actorId,body
  );

 const id=randomUUID();

 await tx.$executeRaw`

  INSERT INTO "HrPayrollCollectionSubmission" (

   "id","approvalId","locationId",
   "collectorId","amountPaisa","currency",
   "method","receiptReference","evidence",
   "collectedAt"

  ) VALUES (

   ${id}::uuid,

   ${preview.approvalId}::uuid,

   ${preview.locationId}::uuid,

   ${actorId}::uuid,

   ${BigInt(preview.proposedCollectionPaisa)}::bigint,

   'PKR',

   ${preview.method},

   ${preview.receiptReference},

   ${preview.evidence},

   ${preview.collectedAt}::timestamptz
    AT TIME ZONE 'UTC'

  )

 `;

 return {

  submissionId:id,

  collectorId:actorId,

  status:'PENDING',

  collectionRecorded:false,

  journalPosted:false

 };

}

export async function decideCollectionEvidence(
 tx:Tx,
 actorId:string,
 body:any
){

 const submissionId=identifier(
  body?.submissionId
 );

 const decision=body?.decision;

 const reason=String(body?.reason??'').trim();

 if(
  !['APPROVED','REJECTED'].includes(decision)||
  reason.length<5||
  reason.length>2000
 ){

  throw new BadRequestException(
   'Valid decision and reason required'
  );

 }

 const rows=await tx.$queryRaw<{

  id:string;

  approvalId:string;

  locationId:string;

  collectorId:string;

  amountPaisa:bigint;

  method:string;

  receiptReference:string;

  evidence:string;

  collectedAt:Date;

  status:string;

 }[]>`

  SELECT *

  FROM "HrPayrollCollectionSubmissionRegister"

  WHERE "id"=${submissionId}::uuid

 `;

 if(
  rows.length!==1||
  rows[0].status!=='PENDING'
 ){

  throw new ConflictException(
   'Pending collection submission required'
  );

 }

 const submission=rows[0];

 if(submission.collectorId===actorId){

  throw new ForbiddenException(
   'Independent verifier required'
  );

 }

 let collectionId:string|null=null;

 let execution:unknown=null;

 if(decision==='APPROVED'){

  const result=
   await recordSettlementReceivableCollection(
    tx,
    actorId,
    {

     collectorId:submission.collectorId,

     approvalId:submission.approvalId,

     locationId:submission.locationId,

     amountPaisa:submission.amountPaisa.toString(),

     method:submission.method,

     receiptReference:submission.receiptReference,

     evidence:submission.evidence,

     collectedAt:
      submission.collectedAt.toISOString()

    }
   );

  collectionId=result.collection.id;

  execution=result;

 }

 const decisionId=randomUUID();

 await tx.$executeRaw`

  INSERT INTO "HrPayrollCollectionDecision" (

   "id","submissionId","collectionId",

   "decision","reason","decidedById"

  ) VALUES (

   ${decisionId}::uuid,

   ${submissionId}::uuid,

   ${collectionId}::uuid,

   ${decision},

   ${reason},

   ${actorId}::uuid

  )

 `;

 return {

  submissionId,

  decisionId,

  decision,

  collectionId,

  execution

 };

}

export async function collectionEvidenceRegister(
 tx:Tx,
 approvalId:unknown
){

 const id=identifier(approvalId);

 return tx.$queryRaw`

  SELECT *

  FROM "HrPayrollCollectionSubmissionRegister"

  WHERE "approvalId"=${id}::uuid

  ORDER BY "createdAt" DESC,"id" DESC

  LIMIT 200

 `;

}
