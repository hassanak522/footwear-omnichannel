import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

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
   'Valid collection evidence required'
  );
 }

 return value.trim();

}

function amount(value:unknown):bigint{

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
  throw new BadRequestException(
   'Invalid collection amount'
  );
 }

 return result;

}

export async function prepareSettlementReceivableCollection(
 tx:Tx,
 actorId:string,
 body:any
){

 const approvalId=identifier(body?.approvalId);
 const locationId=identifier(body?.locationId);

 const collectionAmount=amount(body?.amountPaisa);

 const receiptReference=text(
  body?.receiptReference,3,200
 );

 const evidence=text(body?.evidence,10,2000);

 const method=body?.method;

 if(!['BANK_TRANSFER','CASH'].includes(method)){
  throw new BadRequestException(
   'Unsupported settlement collection method'
  );
 }

 if(
  typeof body?.collectedAt!=='string'||
  !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
   .test(body.collectedAt)
 ){
  throw new BadRequestException(
   'UTC collection timestamp required'
  );
 }

 const collectedAt=new Date(body.collectedAt);

 if(
  !Number.isFinite(collectedAt.getTime())||
  collectedAt.toISOString()!==body.collectedAt||
  collectedAt.getTime()>Date.now()
 ){
  throw new BadRequestException(
   'Invalid collection timestamp'
  );
 }

 const approval=
  await tx.hrPayrollSettlementApproval.findUnique({
   where:{id:approvalId},
   include:{
    proposal:{
     include:{settlementCase:true}
    }
   }
  });

 if(!approval){
  throw new NotFoundException(
   'Settlement approval not found'
  );
 }

 if(approval.decision!=='APPROVED'){
  throw new ConflictException(
   'Financially approved settlement required'
  );
 }

 const proposal=approval.proposal;

 if(
  proposal.currency!=='PKR'||
  proposal.netPaisa>=0n
 ){
  throw new ConflictException(
   'Settlement has no collectible PKR receivable'
  );
 }

 if([
  approval.approvedById,
  proposal.proposedById,
  proposal.settlementCase.createdById
 ].includes(actorId)){
  throw new ForbiddenException(
   'Independent collection actor required'
  );
 }

 if(collectedAt.getTime()<approval.createdAt.getTime()){
  throw new ConflictException(
   'Collection precedes settlement approval'
  );
 }

 const location=await tx.location.findUnique({
  where:{id:locationId},
  select:{id:true}
 });

 if(!location){
  throw new NotFoundException(
   'Collection location not found'
  );
 }

 const previous=
  await tx.hrPayrollSettlementReceivableCollection.aggregate({
   where:{approvalId},
   _sum:{amountPaisa:true}
  });

 const recognized=-proposal.netPaisa;

 const collected=previous._sum.amountPaisa??0n;

 const outstanding=recognized-collected;

 if(outstanding<0n){
  throw new ConflictException(
   'Settlement receivable reconciliation required'
  );
 }

 if(collectionAmount>outstanding){
  throw new ConflictException(
   'Collection exceeds outstanding settlement receivable'
  );
 }

 await tx.$queryRaw`
  SELECT r13df_assert_payroll_receipt_reference(
   ${receiptReference}::text
  )::text AS "referenceCheck"
 `;

 return {

  approvalId,

  settlementCaseId:proposal.settlementCaseId,

  employeeId:proposal.settlementCase.employeeId,

  locationId,

  currency:'PKR',

  method,

  receiptReference,

  evidence,

  collectedAt:collectedAt.toISOString(),

  proposedCollectorId:actorId,

  recognizedReceivablePaisa:recognized.toString(),

  previouslyCollectedPaisa:collected.toString(),

  outstandingBeforeCollectionPaisa:
   outstanding.toString(),

  proposedCollectionPaisa:
   collectionAmount.toString(),

  projectedOutstandingPaisa:
   (outstanding-collectionAmount).toString(),

  proposedDebitAccountRole:
   method==='BANK_TRANSFER'
    ?'PAYROLL_BANK'
    :'PAYROLL_CASH',

  proposedCreditAccountRole:
   'PAYROLL_SETTLEMENT_RECEIVABLE',

  blockers:[
   'INDEPENDENT_COLLECTION_VERIFICATION_REQUIRED',
   'COLLECTION_ACCOUNT_VERIFICATION_REQUIRED',
   'SETTLEMENT_ACCOUNTING_RECOGNITION_REQUIRED',
   'FINANCIAL_PERIOD_VERIFICATION_REQUIRED',
   'FINANCIAL_ACTIVATION_REQUIRED'
  ],

  status:'COLLECTION_PREPARED_UNVERIFIED',

  persisted:false,

  collectionAuthorized:false,

  accountingPostingAuthorized:false,

  financialActivation:false

 };

}
