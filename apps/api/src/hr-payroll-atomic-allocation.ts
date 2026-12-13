import {
 ConflictException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 proposePayrollFunding,
 decidePayrollFunding
} from './hr-payroll-funding-execution';

type Tx=Prisma.TransactionClient;

export async function persistAtomicFundingAllocation(
 tx:Tx,
 instruction:any,
 sourceId:string,
 evidence:string
){

 if(
  !instruction.id||
  !instruction.requestedById||
  !instruction.decidedById||
  instruction.requestedById===
   instruction.decidedById||
  instruction.executorId===
   instruction.decidedById||
  instruction.executorId===
   instruction.requestedById
 ){

  throw new ConflictException(
   'Independent funding instruction required'
  );

 }

 const consumed=await tx.$queryRaw<{
  id:string
 }[]>`

  SELECT id

  FROM "HrPayrollFundingInstructionConsumption"

  WHERE "instructionId"=${instruction.id}::uuid

   AND "sourceId"=${sourceId}::uuid

   AND "eventType"=${instruction.eventType}

   AND "executedById"=${instruction.executorId}::uuid

 `;

 if(consumed.length!==1){

  throw new ConflictException(
   'Atomic instruction consumption required'
  );

 }

 const proposal=await proposePayrollFunding(

  tx,

  instruction.requestedById,

  {

   eventType:instruction.eventType,

   sourceId,

   locationId:instruction.locationId,

   fundingMethod:instruction.fundingMethod,

   fundingReference:instruction.fundingReference,

   evidence

  }

 );

 if(
  proposal.amountPaisa!==instruction.amountPaisa||
  proposal.currency!=='PKR'||
  proposal.fundingAccountCode!==
   instruction.fundingAccountCode
 ){

  throw new ConflictException(
   'Funding proposal differs from approved instruction'
  );

 }

 const decision=await decidePayrollFunding(

  tx,

  instruction.decidedById,

  {

   proposalId:proposal.id,

   decision:'APPROVED',

   reason:
    'Atomic execution of independently approved funding instruction '+
    instruction.id

  }

 );

 if(!decision.allocationId){

  throw new ConflictException(
   'Atomic funding allocation was not created'
  );

 }

 const allocation=
  await tx.hrPayrollFundingAllocation.findUnique({

   where:{id:decision.allocationId}

  });

 if(
  !allocation||
  allocation.amountPaisa!==instruction.amountPaisa||
  allocation.locationId!==instruction.locationId||
  allocation.fundingAccountCode!==
   instruction.fundingAccountCode||
  allocation.recordedById!==
   instruction.requestedById||
  allocation.verifiedById!==
   instruction.decidedById
 ){

  throw new ConflictException(
   'Atomic funding allocation reconciliation failed'
  );

 }

 return {

  proposalId:proposal.id,

  decisionId:decision.id,

  allocationId:allocation.id,

  fundingAllocationVerified:true

 };

}