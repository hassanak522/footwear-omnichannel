import {
 BadRequestException,
 ConflictException,
 ForbiddenException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 prepareSettlementReceivableCollection
} from './hr-payroll-settlement-receivable';

import {
 assertPayrollOperationEnabled
} from './hr-payroll-activation-controls';

import {
 assertPayrollAccountingPeriod
} from './hr-payroll-accounting-period';

import {
 validatePayrollAccountMapping
} from './hr-payroll-accounting-mapping';

type Tx=Prisma.TransactionClient;

export async function recordSettlementReceivableCollection(
 tx:Tx,
 verifierId:string,
 body:any
){

 await assertPayrollOperationEnabled(
  tx,'SETTLEMENT_RECEIVABLE_COLLECTION'
 );

 const collectorId=String(
  body?.collectorId??''
 ).toLowerCase();

 if(
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
   .test(collectorId)
 ){

  throw new BadRequestException(
   'Valid collector identifier required'
  );

 }

 if(collectorId===verifierId.toLowerCase()){

  throw new ForbiddenException(
   'Independent collection verification required'
  );

 }

 const preview=
  await prepareSettlementReceivableCollection(
   tx,collectorId,body
  );

 const approval=
  await tx.hrPayrollSettlementApproval.findUnique({

   where:{id:preview.approvalId},

   include:{
    proposal:{
     include:{settlementCase:true}
    }
   }

  });

 if(!approval||approval.decision!=='APPROVED'){

  throw new ConflictException(
   'Approved settlement required'
  );

 }

 if([

  approval.approvedById,

  approval.proposal.proposedById,

  approval.proposal.settlementCase.createdById

 ].includes(verifierId)){

  throw new ForbiddenException(
   'Independent collection verifier required'
  );

 }

 const collector=await tx.user.findUnique({

  where:{id:collectorId},

  select:{id:true}

 });

 if(!collector){

  throw new BadRequestException(
   'Collector does not exist'
  );

 }

 const journals=await tx.$queryRaw<
  {journalId:string;locationId:string}[]
 >`

  SELECT "journalId","locationId"

  FROM "R13PayrollPostedJournalRegister"

  WHERE "eventType"=
   'PAYROLL_SETTLEMENT_AUTHORIZATION'

  AND "sourceId"=${preview.approvalId}::uuid

  AND "journalStatus"='POSTED'

 `;

 if(journals.length!==1){

  throw new ConflictException(
   'Exactly one posted settlement journal required'
  );

 }

 if(journals[0].locationId!==preview.locationId){

  throw new ConflictException(
   'Cross-location collection is not supported'
  );

 }

 const collectedAt=new Date(preview.collectedAt);

 await assertPayrollAccountingPeriod(
  tx,
  preview.locationId,
  collectedAt
 );

 const accountMap=validatePayrollAccountMapping(

  preview.locationId,

  [
   preview.proposedDebitAccountRole,
   preview.proposedCreditAccountRole
  ]

 );

 const collection=
  await tx.hrPayrollSettlementReceivableCollection.create({

   data:{

    approvalId:preview.approvalId,

    locationId:preview.locationId,

    amountPaisa:BigInt(
     preview.proposedCollectionPaisa
    ),

    currency:'PKR',

    method:preview.method,

    receiptReference:preview.receiptReference,

    evidence:preview.evidence,

    collectedById:collectorId,

    verifiedById:verifierId,

    collectedAt

   }

  });

 return {

  collection,

  settlementJournalId:journals[0].journalId,

  accountMap,

  outstandingPaisa:
   preview.projectedOutstandingPaisa,

  collectionRecorded:true,

  journalPosted:false,

  accountingPostingAuthorized:false

 };

}
