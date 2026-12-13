import {
 assertPayrollFundingIntegrity
} from './hr-payroll-funding-integrity';

import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 validatePayrollFundingAccount
} from './hr-payroll-accounting-mapping';

type Tx=Prisma.TransactionClient;

const TYPES=[
 'PAYROLL_SALARY_PAYMENT',
 'PAYROLL_CREDIT_DISBURSEMENT',
 'PAYROLL_STATUTORY_REMITTANCE',
 'PAYROLL_SETTLEMENT_PAYMENT'
];

function identifier(value:unknown):string{
 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
   .test(value)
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
  throw new BadRequestException('Invalid funding evidence');
 }
 return value.trim();
}

function accountCode(
 locationId:string,
 method:string
):string{

 if(method!=='BANK'&&method!=='CASH'){

  throw new BadRequestException(
   'Unsupported funding method'
  );

 }

 return validatePayrollFundingAccount(
  locationId,
  method==='BANK'
   ?'PAYROLL_BANK'
   :'PAYROLL_CASH'
 );

}

interface FundingSource{
 amountPaisa:bigint;
 currency:string;
 fundedAt:Date;
 executorId:string;
 method:string|null;
}

async function loadSource(
 tx:Tx,
 eventType:string,
 sourceId:string
):Promise<FundingSource>{

 if(eventType==='PAYROLL_SALARY_PAYMENT'){

  const row=await tx.hrPayrollSalaryPayment.findUnique({
   where:{id:sourceId}
  });

  if(row)return {
   amountPaisa:row.amountPaisa,
   currency:row.currency,
   fundedAt:row.paidAt,
   executorId:row.executedById,
   method:row.method
  };

 }else if(eventType==='PAYROLL_CREDIT_DISBURSEMENT'){

  const row=await tx.hrPayrollCreditDisbursement.findUnique({
   where:{id:sourceId}
  });

  if(row)return {
   amountPaisa:row.amountPaisa,
   currency:row.currency,
   fundedAt:row.disbursedAt,
   executorId:row.executedById,
   method:row.method
  };

 }else if(eventType==='PAYROLL_STATUTORY_REMITTANCE'){

  const row=await tx.hrPayrollStatutoryRemittance.findUnique({
   where:{id:sourceId}
  });

  if(row)return {
   amountPaisa:row.amountPaisa,
   currency:row.currency,
   fundedAt:row.remittedAt,
   executorId:row.remittedById,
   method:null
  };

 }else if(eventType==='PAYROLL_SETTLEMENT_PAYMENT'){

  const row=await tx.hrPayrollSettlementPayment.findUnique({
   where:{id:sourceId}
  });

  if(row)return {
   amountPaisa:row.amountPaisa,
   currency:row.currency,
   fundedAt:row.paidAt,
   executorId:row.paidById,
   method:null
  };

 }

 throw new NotFoundException('Funding source not found');

}

function validateSource(
 source:FundingSource,
 fundingMethod:string
):void{

 if(
  source.currency!=='PKR'||
  source.amountPaisa<=0n||
  source.fundedAt.getTime()>Date.now()
 ){
  throw new ConflictException('Invalid funding source');
 }

 if(
  source.method!==null&&
  !(
   (source.method==='BANK_TRANSFER'&&fundingMethod==='BANK')||
   (source.method==='CASH'&&fundingMethod==='CASH')
  )
 ){
  throw new ConflictException('Funding method mismatch');
 }

}

export async function proposePayrollFunding(
 tx:Tx,
 actorId:string,
 body:any
){

 const eventType=text(body?.eventType,3,60);

 if(!TYPES.includes(eventType)){
  throw new BadRequestException('Unsupported funding event');
 }

 const sourceId=identifier(body?.sourceId);
 const locationId=identifier(body?.locationId);
 const fundingMethod=text(body?.fundingMethod,3,10);
 const fundingReference=text(body?.fundingReference,3,200);
 const evidence=text(body?.evidence,10,2000);

 if(!['BANK','CASH'].includes(fundingMethod)){
  throw new BadRequestException('Unsupported funding method');
 }

 const source=await loadSource(tx,eventType,sourceId);

 validateSource(source,fundingMethod);

 const fundingIntegrity=
  await assertPayrollFundingIntegrity(

   tx,

   eventType,

   sourceId,

   locationId,

   fundingReference,

   source.fundedAt

  );

 const fundingAccountCode=accountCode(
  locationId,fundingMethod
 );

 const location=await tx.location.findUnique({
  where:{id:locationId},
  select:{id:true}
 });

 if(!location){
  throw new NotFoundException('Funding location not found');
 }

 const latest=await tx.hrPayrollFundingProposal.findFirst({
  where:{eventType,sourceId},
  include:{decision:true},
  orderBy:{version:'desc'}
 });

 if(latest&&latest.decision?.decision!=='REJECTED'){
  throw new ConflictException(
   'Existing pending or approved funding proposal'
  );
 }

 const record=await tx.hrPayrollFundingProposal.create({
  data:{
   eventType,
   sourceId,
   version:(latest?.version??0)+1,
   locationId,
   fundingMethod,
   fundingAccountCode,
   amountPaisa:source.amountPaisa,
   currency:source.currency,
   fundingReference,
   evidence,
   fundedAt:source.fundedAt,
   proposedById:actorId
  }
 });

 await tx.auditLog.create({
  data:{
   actorId,
   action:'HR_PAYROLL_FUNDING_PROPOSED',
   entityType:'HrPayrollFundingProposal',
   entityId:record.id,
   after:{
    eventType,
    sourceId,
    locationId,
    fundingAccountCode,
    amountPaisa:source.amountPaisa.toString(),

    authoritativeLocationMatched:
     fundingIntegrity.authoritativeLocationMatched,

    fundingReferenceAvailable:
     fundingIntegrity.fundingReferenceAvailable
   }
  }
 });

 return record;

}

export async function decidePayrollFunding(
 tx:Tx,
 actorId:string,
 body:any
){

 const proposalId=identifier(body?.proposalId);
 const decision=text(body?.decision,3,10);
 const reason=text(body?.reason,5,2000);

 if(!['APPROVED','REJECTED'].includes(decision)){
  throw new BadRequestException('Invalid funding decision');
 }

 const proposal=await tx.hrPayrollFundingProposal.findUnique({
  where:{id:proposalId},
  include:{decision:true}
 });

 if(!proposal){
  throw new NotFoundException('Funding proposal not found');
 }

 if(proposal.proposedById===actorId){
  throw new ForbiddenException(
   'Independent funding reviewer required'
  );
 }

 if(proposal.decision){
  throw new ConflictException('Funding proposal already decided');
 }

 const source=await loadSource(
  tx,proposal.eventType,proposal.sourceId
 );

 if(source.executorId===actorId){
  throw new ForbiddenException(
   'Payment executor cannot verify its own funding'
  );
 }

 let allocationId:string|null=null;

 if(decision==='APPROVED'){

  validateSource(source,proposal.fundingMethod);

  await assertPayrollFundingIntegrity(

   tx,

   proposal.eventType,

   proposal.sourceId,

   proposal.locationId,

   proposal.fundingReference,

   proposal.fundedAt,

   proposal.id

  );

  if(
   source.amountPaisa!==proposal.amountPaisa||
   source.currency!==proposal.currency||
   source.fundedAt.getTime()!==proposal.fundedAt.getTime()
  ){
   throw new ConflictException('Funding source evidence changed');
  }

  const mapped=accountCode(
   proposal.locationId,
   proposal.fundingMethod
  );

  if(mapped!==proposal.fundingAccountCode){
   throw new ConflictException(
    'Funding account mapping changed; prepare a new proposal'
   );
  }

  const allocation=await tx.hrPayrollFundingAllocation.create({
   data:{
    salaryPaymentId:
     proposal.eventType==='PAYROLL_SALARY_PAYMENT'
      ?proposal.sourceId:null,

    creditDisbursementId:
     proposal.eventType==='PAYROLL_CREDIT_DISBURSEMENT'
      ?proposal.sourceId:null,

    statutoryRemittanceId:
     proposal.eventType==='PAYROLL_STATUTORY_REMITTANCE'
      ?proposal.sourceId:null,

    settlementPaymentId:
     proposal.eventType==='PAYROLL_SETTLEMENT_PAYMENT'
      ?proposal.sourceId:null,

    locationId:proposal.locationId,
    fundingMethod:proposal.fundingMethod,
    fundingAccountCode:proposal.fundingAccountCode,
    amountPaisa:proposal.amountPaisa,
    currency:proposal.currency,
    fundingReference:proposal.fundingReference,
    evidence:proposal.evidence,
    recordedById:proposal.proposedById,
    verifiedById:actorId,
    fundedAt:proposal.fundedAt
   }
  });

  allocationId=allocation.id;

 }

 const record=await tx.hrPayrollFundingDecision.create({
  data:{
   proposalId,
   allocationId,
   decision,
   reason,
   decidedById:actorId
  }
 });

 await tx.auditLog.create({
  data:{
   actorId,
   action:'HR_PAYROLL_FUNDING_DECIDED',
   entityType:'HrPayrollFundingDecision',
   entityId:record.id,
   after:{
    proposalId,
    allocationId,
    decision,
    reason
   }
  }
 });

 return record;

}
