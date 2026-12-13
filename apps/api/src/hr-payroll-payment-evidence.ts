import {
 BadRequestException,
 ConflictException,
 ForbiddenException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {randomUUID} from 'crypto';

type Tx=Prisma.TransactionClient;

function uuid(value:unknown):string{

 const result=String(value??'').trim().toLowerCase();

 if(
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
   .test(result)
 ){

  throw new BadRequestException(
   'Valid UUID required'
  );

 }

 return result;

}

function text(
 value:unknown,
 minimum:number,
 maximum:number
):string{

 if(typeof value!=='string'){

  throw new BadRequestException(
   'Text value required'
  );

 }

 const result=value.trim();

 if(
  result.length<minimum||
  result.length>maximum
 ){

  throw new BadRequestException(
   'Invalid evidence text length'
  );

 }

 return result;

}

export async function reviewPayrollPaymentEvidence(
 tx:Tx,
 actorId:string,
 body:any
){

 const allocationId=uuid(
  body.fundingAllocationId
 );

 const decision=text(body.decision,3,20);

 if(!['VERIFIED','REJECTED'].includes(decision)){

  throw new BadRequestException(
   'Unsupported payment evidence decision'
  );

 }

 const externalEvidenceReference=text(

  body.externalEvidenceReference,

  3,

  500

 );

 const assessment=text(
  body.assessment,20,4000
 );

 const locked=await tx.$executeRaw`

  UPDATE "HrPayrollWriteGuard"

  SET version=version+1

  WHERE id=1

 `;

 if(locked!==1){

  throw new ConflictException(
   'Payroll serialization guard unavailable'
  );

 }

 const rows=await tx.$queryRaw<any[]>`

  SELECT *

  FROM "HrPayrollPaymentEvidenceRegister"

  WHERE "fundingAllocationId"=${allocationId}::uuid

 `;

 const funding=rows[0];

 if(
  rows.length!==1||
  funding.reconciliationStatus!==
   'ALLOCATION_RECONCILED'
 ){

  throw new ConflictException(
   'Reconciled atomic funding allocation required'
  );

 }

 if(funding.paymentEvidenceVerified){

  throw new ConflictException(
   'Payment evidence already verified'
  );

 }

 if([

  funding.requestedById,

  funding.decidedById,

  funding.executedById

 ].includes(actorId)){

  throw new ForbiddenException(
   'Independent post-execution reviewer required'
  );

 }

 if(
  typeof body.confirmedAmountPaisa!=='string'||
  body.confirmedAmountPaisa!==
   funding.amountPaisa.toString()
 ){

  throw new ConflictException(
   'Confirmed amount differs from recorded payment'
  );

 }

 if(
  text(body.confirmedFundingReference,3,200)
   .toLowerCase()!==
  funding.fundingReference.trim().toLowerCase()
 ){

  throw new ConflictException(
   'Confirmed funding reference differs from recorded payment'
  );

 }

 if(
  decision==='VERIFIED'&&
  body.externalEvidenceInspected!==true
 ){

  throw new BadRequestException(
   'Independent inspection of external payment evidence required'
  );

 }

 const id=randomUUID();

 const version=
  Number(funding.evidenceReviewVersion??0)+1;

 await tx.$executeRaw`

  INSERT INTO "HrPayrollPaymentEvidenceReview" (

   id,

   "fundingAllocationId",

   "consumptionId",

   version,

   decision,

   "amountPaisa",

   currency,

   "fundingReference",

   "externalEvidenceReference",

   assessment,

   "reviewedById"

  )

  VALUES (

   ${id}::uuid,

   ${allocationId}::uuid,

   ${funding.consumptionId}::uuid,

   ${version},

   ${decision},

   ${funding.amountPaisa},

   ${funding.currency},

   ${funding.fundingReference},

   ${externalEvidenceReference},

   ${assessment},

   ${actorId}::uuid

  )

 `;

 await tx.auditLog.create({

  data:{

   actorId,

   action:'HR_PAYROLL_PAYMENT_EVIDENCE_REVIEWED',

   entityType:'HrPayrollPaymentEvidenceReview',

   entityId:id,

   after:{

    fundingAllocationId:allocationId,

    consumptionId:funding.consumptionId,

    eventType:funding.eventType,

    sourceId:funding.sourceId,

    version,

    decision,

    amountPaisa:funding.amountPaisa.toString(),

    externalEvidenceReference,

    assessment

   }

  }

 });

 return {

  evidenceReviewId:id,

  fundingAllocationId:allocationId,

  sourceId:funding.sourceId,

  eventType:funding.eventType,

  version,

  decision,

  reviewedById:actorId,

  paymentEvidenceVerified:
   decision==='VERIFIED',

  journalPosted:false,

  financialActivation:false

 };

}

export async function payrollPaymentEvidenceRegister(
 tx:Tx,
 sourceId?:string
){

 const source=sourceId
  ?uuid(sourceId)
  :null;

 const rows=await tx.$queryRaw<any[]>`

  SELECT *

  FROM "HrPayrollPaymentEvidenceRegister"

  WHERE (

   ${source}::uuid IS NULL

   OR "sourceId"=${source}::uuid

  )

  ORDER BY "consumedAt" DESC

  LIMIT 200

 `;

 return rows.map(row=>({

  ...row,

  amountPaisa:row.amountPaisa.toString()

 }));

}