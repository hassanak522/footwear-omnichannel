import {
 ConflictException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 assertPayrollAccountingPeriod
} from './hr-payroll-accounting-period';

type Tx=Prisma.TransactionClient;

interface LocationEvidence{

 locationId:string;

}

export async function resolvePayrollFundingLocation(
 tx:Tx,
 eventType:string,
 sourceId:string
):Promise<string>{

 let rows:LocationEvidence[]=[];

 if(eventType==='PAYROLL_SALARY_PAYMENT'){

  rows=await tx.$queryRaw<LocationEvidence[]>`

   SELECT e."locationId"

   FROM "HrPayrollSalaryPayment" p

   JOIN "HrPayrollEmployee" e
     ON e.id=p."payrollEmployeeId"

   WHERE p.id=${sourceId}::uuid

  `;

 }else if(
  eventType==='PAYROLL_STATUTORY_REMITTANCE'
 ){

  rows=await tx.$queryRaw<LocationEvidence[]>`

   SELECT e."locationId"

   FROM "HrPayrollStatutoryRemittance" r

   JOIN "HrPayrollStatutoryLiability" l
     ON l.id=r."liabilityId"

   JOIN "HrPayrollEmployee" e
     ON e.id=l."payrollEmployeeId"

   WHERE r.id=${sourceId}::uuid

  `;

 }else if(
  eventType==='PAYROLL_SETTLEMENT_PAYMENT'
 ){

  rows=await tx.$queryRaw<LocationEvidence[]>`

   SELECT e."locationId"

   FROM "HrPayrollSettlementPayment" p

   JOIN "HrPayrollSettlementAccountingEvent" e
     ON e."approvalId"=p."approvalId"

   WHERE p.id=${sourceId}::uuid

  `;

 }else if(
  eventType==='PAYROLL_CREDIT_DISBURSEMENT'
 ){

  rows=await tx.$queryRaw<LocationEvidence[]>`

   SELECT i."locationId"

   FROM "HrPayrollFundingInstructionConsumption" c

   JOIN "HrPayrollFundingInstruction" i
    ON i.id=c."instructionId"

   JOIN "HrPayrollFundingInstructionDecision" d
    ON d."instructionId"=i.id

   JOIN "HrPayrollCreditDisbursement" p
    ON p.id=c."sourceId"

   WHERE c."sourceId"=${sourceId}::uuid

    AND c."eventType"='PAYROLL_CREDIT_DISBURSEMENT'

    AND i."eventType"=c."eventType"

    AND i."targetId"=p."agreementId"

    AND i."amountPaisa"=p."amountPaisa"

    AND i."executorId"=p."executedById"

    AND d.decision='APPROVED'

  `;

 }else{

  throw new ConflictException(
   'Unsupported payroll funding event'
  );

 }

 if(
  rows.length!==1||
  !rows[0].locationId
 ){

  throw new ConflictException(
   'Authoritative funding location unavailable'
  );

 }

 return rows[0].locationId;

}

export async function assertFundingReferenceAvailable(
 tx:Tx,
 reference:string,
 excludedProposalId:string|null=null
){

 const normalized=reference.trim().toLowerCase();

 if(normalized.length<3){

  throw new ConflictException(
   'Invalid funding reference'
  );

 }

 const allocations=await tx.$queryRaw<{
  id:string
 }[]>`

  SELECT id

  FROM "HrPayrollFundingAllocation"

  WHERE lower(btrim("fundingReference"))=
   ${normalized}

  LIMIT 1

 `;

 if(allocations.length){

  throw new ConflictException(
   'Funding reference already allocated'
  );

 }

 const proposals=await tx.$queryRaw<{
  id:string
 }[]>`

  SELECT p.id

  FROM "HrPayrollFundingProposal" p

  LEFT JOIN "HrPayrollFundingDecision" d
    ON d."proposalId"=p.id

  WHERE lower(btrim(p."fundingReference"))=
   ${normalized}

   AND (
    ${excludedProposalId}::uuid IS NULL

    OR p.id<>${excludedProposalId}::uuid
   )

   AND (
    d.id IS NULL

    OR d.decision='APPROVED'
   )

  LIMIT 1

 `;

 if(proposals.length){

  throw new ConflictException(
   'Funding reference already reserved'
  );

 }

}

export async function assertPayrollFundingIntegrity(
 tx:Tx,
 eventType:string,
 sourceId:string,
 locationId:string,
 fundingReference:string,
 fundedAt:Date,
 excludedProposalId:string|null=null
){

 const authoritativeLocationId=
  await resolvePayrollFundingLocation(

   tx,

   eventType,

   sourceId

  );

 if(authoritativeLocationId!==locationId){

  throw new ConflictException(
   'Funding location does not match monetary source'
  );

 }

 await assertFundingReferenceAvailable(

  tx,

  fundingReference,

  excludedProposalId

 );

 const period=
  await assertPayrollAccountingPeriod(

   tx,

   authoritativeLocationId,

   fundedAt

  );

 return {

  eventType,

  sourceId,

  locationId:authoritativeLocationId,

  fundingReference,

  accountingPeriod:period,

  authoritativeLocationMatched:true,

  fundingReferenceAvailable:true

 };

}