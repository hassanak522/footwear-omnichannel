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
 assertFundingReferenceAvailable
} from './hr-payroll-funding-integrity';

type Tx=Prisma.TransactionClient;

const EVENTS=new Set([

 'PAYROLL_SALARY_PAYMENT',

 'PAYROLL_CREDIT_DISBURSEMENT',

 'PAYROLL_STATUTORY_REMITTANCE',

 'PAYROLL_SETTLEMENT_PAYMENT'

]);

function uuid(value:unknown):string{

 const result=String(value??'').trim();

 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result)){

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
   'Invalid text length'
  );

 }

 return result;

}

function money(value:unknown):bigint{

 if(
  typeof value!=='string'||
  !/^\d{1,19}$/.test(value)
 ){

  throw new BadRequestException(
   'Amount must be an integer paisa string'
  );

 }

 const amount=BigInt(value);

 if(
  amount<=0n||
  amount>9223372036854775807n
 ){

  throw new BadRequestException(
   'Invalid funding amount'
  );

 }

 return amount;

}

async function clock(tx:Tx):Promise<Date>{

 const rows=await tx.$queryRaw<{
  now:Date
 }[]>`

  SELECT
   CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
   AS now

 `;

 return rows[0].now;

}

async function lock(tx:Tx){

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

}

async function targetCapacity(
 tx:Tx,
 eventType:string,
 targetId:string,
 locationId:string
):Promise<bigint>{

 let rows:{
  locationId:string;
  availablePaisa:bigint;
 }[]=[];

 if(eventType==='PAYROLL_SALARY_PAYMENT'){

  rows=await tx.$queryRaw<typeof rows>`

   SELECT

    e."locationId",

    (
     e."netPaisa"-COALESCE((

      SELECT SUM(p."amountPaisa")

      FROM "HrPayrollSalaryPayment" p

      WHERE p."payrollEmployeeId"=e.id

     ),0)
    )::bigint AS "availablePaisa"

   FROM "HrPayrollEmployee" e

   JOIN "HrPayrollSubmission" s
    ON s."runId"=e."runId"

   JOIN "HrPayrollReview" r
    ON r."submissionId"=s.id

   JOIN "HrPayrollAuthorization" a
    ON a."reviewId"=r.id

   WHERE e.id=${targetId}::uuid

    AND e.currency='PKR'

  `;

 }else if(
  eventType==='PAYROLL_CREDIT_DISBURSEMENT'
 ){

  rows=await tx.$queryRaw<typeof rows>`

   SELECT

    ${locationId}::uuid AS "locationId",

    a."principalPaisa" AS "availablePaisa"

   FROM "HrPayrollCreditAgreement" a

   JOIN "HrPayrollCreditDecision" d
    ON d."agreementId"=a.id

   WHERE a.id=${targetId}::uuid

    AND d.decision='APPROVED'

    AND NOT EXISTS (

     SELECT 1

     FROM "HrPayrollCreditDisbursement" p

     WHERE p."agreementId"=a.id

    )

  `;

 }else if(
  eventType==='PAYROLL_STATUTORY_REMITTANCE'
 ){

  rows=await tx.$queryRaw<typeof rows>`

   SELECT

    e."locationId",

    (
     l."amountPaisa"-COALESCE((

      SELECT SUM(r."amountPaisa")

      FROM "HrPayrollStatutoryRemittance" r

      WHERE r."liabilityId"=l.id

     ),0)
    )::bigint AS "availablePaisa"

   FROM "HrPayrollStatutoryLiability" l

   JOIN "HrPayrollEmployee" e
    ON e.id=l."payrollEmployeeId"

   WHERE l.id=${targetId}::uuid

    AND l.currency='PKR'

  `;

 }else if(
  eventType==='PAYROLL_SETTLEMENT_PAYMENT'
 ){

  rows=await tx.$queryRaw<typeof rows>`

   SELECT

    e."locationId",

    (
     p."netPaisa"-COALESCE((

      SELECT SUM(m."amountPaisa")

      FROM "HrPayrollSettlementPayment" m

      WHERE m."approvalId"=a.id

     ),0)
    )::bigint AS "availablePaisa"

   FROM "HrPayrollSettlementApproval" a

   JOIN "HrPayrollSettlementProposal" p
    ON p.id=a."proposalId"

   JOIN "HrPayrollSettlementAccountingEvent" e
    ON e."approvalId"=a.id

   WHERE a.id=${targetId}::uuid

    AND a.decision='APPROVED'

    AND p.currency='PKR'

  `;

 }

 if(
  rows.length!==1||
  rows[0].locationId!==locationId||
  rows[0].availablePaisa<=0n
 ){

  throw new ConflictException(
   'Funding target or outstanding liability unavailable'
  );

 }

 return rows[0].availablePaisa;

}

async function assertCapacity(
 tx:Tx,
 eventType:string,
 targetId:string,
 locationId:string,
 amount:bigint,
 excludedId:string|null
){

 const available=await targetCapacity(

  tx,eventType,targetId,locationId

 );

 const reserved=await tx.$queryRaw<{
  amount:bigint
 }[]>`

  SELECT COALESCE(
   SUM(i."amountPaisa"),0
  )::bigint AS amount

  FROM "HrPayrollFundingInstruction" i

  LEFT JOIN "HrPayrollFundingInstructionDecision" d
   ON d."instructionId"=i.id

  LEFT JOIN "HrPayrollFundingInstructionConsumption" c
   ON c."instructionId"=i.id

  WHERE i."eventType"=${eventType}

   AND i."targetId"=${targetId}::uuid

   AND i."expiresAt">
    (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')

   AND c.id IS NULL

   AND (
    d.id IS NULL
    OR d.decision='APPROVED'
   )

   AND (
    ${excludedId}::uuid IS NULL
    OR i.id<>${excludedId}::uuid
   )

 `;

 if(
  amount+reserved[0].amount>available
 ){

  throw new ConflictException(
   'Funding exceeds unreserved outstanding liability'
  );

 }

 if(
  eventType==='PAYROLL_CREDIT_DISBURSEMENT'&&
  amount!==available
 ){

  throw new ConflictException(
   'Full approved credit principal required'
  );

 }

 return {

  availablePaisa:available.toString(),

  reservedPaisa:reserved[0].amount.toString()

 };

}

export async function requestFundingInstruction(
 tx:Tx,
 actorId:string,
 body:any
){

 await lock(tx);

 const eventType=text(body.eventType,3,80);

 if(!EVENTS.has(eventType)){

  throw new BadRequestException(
   'Unsupported funding event'
  );

 }

 const targetId=uuid(body.targetId);

 const locationId=uuid(body.locationId);

 const executorId=uuid(body.executorId);

 const amount=money(body.amountPaisa);

 const reason=text(body.reason,10,2000);

 const fundingReference=text(
  body.fundingReference,3,200
 );

 const fundingMethod=text(
  body.fundingMethod,3,10
 );

 if(!['BANK','CASH'].includes(fundingMethod)){

  throw new BadRequestException(
   'Unsupported funding method'
  );

 }

 if(executorId===actorId){

  throw new ForbiddenException(
   'Independent designated executor required'
  );

 }

 const executor=await tx.user.findUnique({

  where:{id:executorId},

  select:{id:true}

 });

 if(!executor){

  throw new BadRequestException(
   'Designated executor unavailable'
  );

 }

 const now=await clock(tx);

 const expiresAt=new Date(
  String(body.expiresAt??'')
 );

 if(
  !Number.isFinite(expiresAt.getTime())||
  expiresAt<=now||
  expiresAt.getTime()-now.getTime()>
   7*24*3600000
 ){

  throw new BadRequestException(
   'Funding instruction expiry must be within seven days'
  );

 }

 const accountCode=
  validatePayrollFundingAccount(

   locationId,

   fundingMethod==='BANK'
    ?'PAYROLL_BANK'
    :'PAYROLL_CASH'

  );

 await assertPayrollAccountingPeriod(

  tx,locationId,now

 );

 await assertFundingReferenceAvailable(

  tx,fundingReference

 );

 const capacity=await assertCapacity(

  tx,eventType,targetId,locationId,amount,null

 );

 const id=randomUUID();

 await tx.$executeRaw`

  INSERT INTO "HrPayrollFundingInstruction" (

   id,

   "eventType",

   "targetId",

   "locationId",

   "amountPaisa",

   currency,

   "fundingMethod",

   "fundingAccountCode",

   "fundingReference",

   "executorId",

   "requestedById",

   reason,

   "expiresAt",

   "createdAt"

  )

  VALUES (

   ${id}::uuid,

   ${eventType},

   ${targetId}::uuid,

   ${locationId}::uuid,

   ${amount},

   'PKR',

   ${fundingMethod},

   ${accountCode},

   ${fundingReference},

   ${executorId}::uuid,

   ${actorId}::uuid,

   ${reason},

   ${expiresAt},

   ${now}

  )

 `;

 return {

  instructionId:id,

  eventType,

  targetId,

  locationId,

  executorId,

  amountPaisa:amount.toString(),

  fundingAccountCode:accountCode,

  expiresAt,

  capacity,

  status:'PENDING',

  executionAuthorized:false

 };

}

export async function decideFundingInstruction(
 tx:Tx,
 actorId:string,
 body:any
){

 await lock(tx);

 const instructionId=uuid(
  body.instructionId
 );

 const decision=text(body.decision,3,20);

 const reason=text(body.reason,10,2000);

 if(!['APPROVED','REJECTED'].includes(decision)){

  throw new BadRequestException(
   'Invalid funding instruction decision'
  );

 }

 const rows=await tx.$queryRaw<any[]>`

  SELECT *

  FROM "HrPayrollFundingInstructionRegister"

  WHERE id=${instructionId}::uuid

 `;

 const instruction=rows[0];

 if(!instruction||instruction.decisionId){

  throw new ConflictException(
   'Pending funding instruction required'
  );

 }

 if(

  actorId===instruction.requestedById||

  actorId===instruction.executorId

 ){

  throw new ForbiddenException(
   'Independent funding authorizer required'
  );

 }

 const now=await clock(tx);

 if(decision==='APPROVED'){

  if(instruction.expiresAt<=now){

   throw new ConflictException(
    'Funding instruction expired'
   );

  }

  await assertCapacity(

   tx,

   instruction.eventType,

   instruction.targetId,

   instruction.locationId,

   instruction.amountPaisa,

   instructionId

  );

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

  await assertFundingReferenceAvailable(

   tx,instruction.fundingReference

  );

  await assertPayrollAccountingPeriod(

   tx,instruction.locationId,now

  );

 }

 const id=randomUUID();

 await tx.$executeRaw`

  INSERT INTO
   "HrPayrollFundingInstructionDecision" (

    id,

    "instructionId",

    decision,

    reason,

    "decidedById",

    "createdAt"

   )

  VALUES (

   ${id}::uuid,

   ${instructionId}::uuid,

   ${decision},

   ${reason},

   ${actorId}::uuid,

   ${now}

  )

 `;

 return {

  instructionId,

  decisionId:id,

  decision,

  decidedById:actorId,

  decidedAt:now,

  executionAuthorized:false

 };

}

export async function fundingInstructionRegister(
 tx:Tx,
 targetId?:string
){

 const target=targetId
  ?uuid(targetId)
  :null;

 const rows=await tx.$queryRaw<any[]>`

  SELECT *

  FROM "HrPayrollFundingInstructionRegister"

  WHERE (

   ${target}::uuid IS NULL

   OR "targetId"=${target}::uuid

  )

  ORDER BY "createdAt" DESC

  LIMIT 200

 `;

 return rows.map(row=>({

  ...row,

  amountPaisa:row.amountPaisa.toString()

 }));

}