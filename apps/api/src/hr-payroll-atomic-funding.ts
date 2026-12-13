import {
 persistAtomicFundingAllocation
} from './hr-payroll-atomic-allocation';

import {
 BadRequestException,
 ConflictException,
 ForbiddenException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {randomUUID} from 'crypto';

import {
 validatePayrollFundingAccount
} from './hr-payroll-accounting-mapping';

import {
 assertPayrollAccountingPeriod
} from './hr-payroll-accounting-period';

import {
 assertPayrollOperationEnabled
} from './hr-payroll-activation-controls';

type Tx=Prisma.TransactionClient;

const CONTRACTS:Record<string,{
 target:string;
 operation:string;
}>={
 PAYROLL_SALARY_PAYMENT:{
  target:'payrollEmployeeId',
  operation:'SALARY_PAYMENT'
 },
 PAYROLL_CREDIT_DISBURSEMENT:{
  target:'agreementId',
  operation:'CREDIT_DISBURSEMENT'
 },
 PAYROLL_STATUTORY_REMITTANCE:{
  target:'liabilityId',
  operation:'STATUTORY_REMITTANCE'
 },
 PAYROLL_SETTLEMENT_PAYMENT:{
  target:'approvalId',
  operation:'SETTLEMENT_PAYMENT'
 }
};

function uuid(value:unknown):string{

 const result=String(value??'').trim().toLowerCase();

 if(
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
   .test(result)
 ){

  throw new BadRequestException(
   'Valid funding instruction identifier required'
  );

 }

 return result;

}

export async function executeWithFundingInstruction<T>(
 tx:Tx,
 actorId:string,
 eventType:string,
 body:any,
 execute:(payload:any)=>Promise<T>
){

 const contract=CONTRACTS[eventType];

 if(!contract){

  throw new BadRequestException(
   'Unsupported monetary execution event'
  );

 }

 const instructionId=uuid(
  body?.fundingInstructionId
 );

 const count=await tx.$executeRaw`

  UPDATE "HrPayrollWriteGuard"
  SET version=version+1
  WHERE id=1

 `;

 if(count!==1){

  throw new ConflictException(
   'Payroll serialization guard unavailable'
  );

 }

 await assertPayrollOperationEnabled(
  tx,contract.operation
 );

 await assertPayrollOperationEnabled(
  tx,'FUNDING_VERIFICATION'
 );

 const rows=await tx.$queryRaw<any[]>`

  SELECT *

  FROM "HrPayrollFundingInstructionRegister"

  WHERE id=${instructionId}::uuid

 `;

 const instruction=rows[0];

 if(
  rows.length!==1||
  instruction.status!=='APPROVED'||
  instruction.consumptionId||
  instruction.eventType!==eventType
 ){

  throw new ConflictException(
   'Approved unused funding instruction required'
  );

 }

 if(
  instruction.executorId!==actorId||
  instruction.requestedById===actorId||
  instruction.decidedById===actorId||
  instruction.requestedById===
   instruction.decidedById
 ){

  throw new ForbiddenException(
   'Independent designated executor required'
  );

 }

 if(
  uuid(body[contract.target])!==
   instruction.targetId
 ){

  throw new ConflictException(
   'Funding instruction target mismatch'
  );

 }

 if(
  String(body.amountPaisa)!==
   instruction.amountPaisa.toString()
 ){

  throw new ConflictException(
   'Funding instruction amount mismatch'
  );

 }

 if(
  body.currency!==undefined&&
  body.currency!=='PKR'
 ){

  throw new ConflictException(
   'Funding currency mismatch'
  );

 }

 if(
  String(body.paymentReference??'').trim()
   .toLowerCase()!==
  instruction.fundingReference.trim()
   .toLowerCase()
 ){

  throw new ConflictException(
   'Authorized payment reference required'
  );

 }

 const method=
  instruction.fundingMethod==='BANK'
   ?'BANK_TRANSFER'
   :'CASH';

 if(
  body.method!==undefined&&
  body.method!==method
 ){

  throw new ConflictException(
   'Authorized payment method required'
  );

 }

 const currentAccount=
  validatePayrollFundingAccount(

   instruction.locationId,

   instruction.fundingMethod==='BANK'
    ?'PAYROLL_BANK'
    :'PAYROLL_CASH'

  );

 if(
  currentAccount!==
   instruction.fundingAccountCode
 ){

  throw new ConflictException(
   'Funding account mapping has changed'
  );

 }

 const clock=await tx.$queryRaw<{
  now:Date
 }[]>`

  SELECT
   CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
   AS now

 `;

 const now=clock[0].now;

 if(instruction.expiresAt<=now){

  throw new ConflictException(
   'Funding instruction expired'
  );

 }

 await assertPayrollAccountingPeriod(
  tx,instruction.locationId,now
 );

 const evidence=String(
  body.evidence??''
 ).trim();

 if(
  evidence.length<10||
  evidence.length>2000
 ){

  throw new BadRequestException(
   'Actual payment evidence required'
  );

 }

 const result=await execute({

  ...body,

  currency:'PKR',

  method,

  paymentReference:
   instruction.fundingReference

 });

 // Locate the actual monetary record rather
 // than assuming the handler's return shape.

 let sources:any[]=[];

 if(eventType==='PAYROLL_SALARY_PAYMENT'){

  sources=await tx.$queryRaw<any[]>`

   SELECT

    id,

    "payrollEmployeeId" AS "targetId",

    "amountPaisa",

    currency,

    "executedById" AS "actorId",

    "paidAt" AS "eventAt"

   FROM "HrPayrollSalaryPayment"

   WHERE lower(btrim("paymentReference"))=
    ${instruction.fundingReference.trim().toLowerCase()}

  `;

 }else if(
  eventType==='PAYROLL_CREDIT_DISBURSEMENT'
 ){

  sources=await tx.$queryRaw<any[]>`

   SELECT

    id,

    "agreementId" AS "targetId",

    "amountPaisa",

    currency,

    "executedById" AS "actorId",

    "disbursedAt" AS "eventAt"

   FROM "HrPayrollCreditDisbursement"

   WHERE lower(btrim("paymentReference"))=
    ${instruction.fundingReference.trim().toLowerCase()}

  `;

 }else if(
  eventType==='PAYROLL_STATUTORY_REMITTANCE'
 ){

  sources=await tx.$queryRaw<any[]>`

   SELECT

    id,

    "liabilityId" AS "targetId",

    "amountPaisa",

    currency,

    "remittedById" AS "actorId",

    "remittedAt" AS "eventAt"

   FROM "HrPayrollStatutoryRemittance"

   WHERE lower(btrim("paymentReference"))=
    ${instruction.fundingReference.trim().toLowerCase()}

  `;

 }else{

  sources=await tx.$queryRaw<any[]>`

   SELECT

    id,

    "approvalId" AS "targetId",

    "amountPaisa",

    currency,

    "paidById" AS "actorId",

    "paidAt" AS "eventAt"

   FROM "HrPayrollSettlementPayment"

   WHERE lower(btrim("paymentReference"))=
    ${instruction.fundingReference.trim().toLowerCase()}

  `;

 }

 const source=sources[0];

 if(
  sources.length!==1||
  source.targetId!==instruction.targetId||
  source.actorId!==actorId||
  source.currency!=='PKR'||
  source.amountPaisa!==instruction.amountPaisa||
  source.eventAt<instruction.decidedAt||
  source.eventAt>now
 ){

  throw new ConflictException(
   'Monetary execution does not match funding authorization'
  );

 }

 await assertPayrollAccountingPeriod(

  tx,

  instruction.locationId,

  source.eventAt

 );

 const consumptionId=randomUUID();

 await tx.$executeRaw`

  INSERT INTO
   "HrPayrollFundingInstructionConsumption" (

    id,

    "instructionId",

    "eventType",

    "sourceId",

    "executedById"

   )

  VALUES (

   ${consumptionId}::uuid,

   ${instructionId}::uuid,

   ${eventType},

   ${source.id}::uuid,

   ${actorId}::uuid

  )

 `;

 const fundingAllocation=
  await persistAtomicFundingAllocation(

   tx,

   instruction,

   source.id,

   evidence

  );

 await tx.auditLog.create({

  data:{

   actorId,

   action:'HR_PAYROLL_FUNDING_INSTRUCTION_CONSUMED',

   entityType:'HrPayrollFundingInstruction',

   entityId:instructionId,

   after:{

    consumptionId,

    eventType,

    sourceId:source.id,

    targetId:source.targetId,

    locationId:instruction.locationId,

    amountPaisa:
     instruction.amountPaisa.toString(),

    fundingAccountCode:
     instruction.fundingAccountCode

   }

  }

 });

 return {

  result,

  instructionId,

  consumptionId,

  sourceId:source.id,

  fundingLocationId:instruction.locationId,

  amountPaisa:instruction.amountPaisa.toString(),

  instructionConsumed:true,

  fundingAllocationVerified:true,

  fundingAllocationId:
   fundingAllocation.allocationId,

  fundingProposalId:
   fundingAllocation.proposalId,

  fundingDecisionId:
   fundingAllocation.decisionId,

  journalPosted:false

 };

}