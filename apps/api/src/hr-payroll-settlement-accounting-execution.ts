import {ConflictException} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 prepareCertifiedSettlementApproval
} from './hr-payroll-settlement-final-approval';

import {
 assertPayrollAccountingPeriod
} from './hr-payroll-accounting-period';

type Tx=Prisma.TransactionClient;

type ApprovalPlan=Awaited<
 ReturnType<typeof prepareCertifiedSettlementApproval>
>;

export async function persistSettlementAccountingEvent(
 tx:Tx,
 actorId:string,
 approvalId:string,
 plan:ApprovalPlan
){

 const approval=
  await tx.hrPayrollSettlementApproval.findUnique({

   where:{id:approvalId}

  });

 if(
  !approval||
  approval.decision!=='APPROVED'||
  approval.approvedById!==actorId||
  approval.proposalId!==plan.proposalId
 ){

  throw new ConflictException(
   'Approved settlement source required'
  );

 }

 const journal=plan.settlementJournal;

 if(
  !journal.balanced||
  journal.locationId!==plan.locationId||
  journal.currency!=='PKR'||
  journal.grossPaisa!==plan.grossPaisa||
  journal.deductionPaisa!==plan.deductionPaisa||
  journal.netPaisa!==plan.netPaisa||
  journal.totalDebitPaisa!==journal.totalCreditPaisa
 ){

  throw new ConflictException(
   'Settlement accounting plan does not reconcile'
  );

 }

 const period=await assertPayrollAccountingPeriod(

  tx,

  plan.locationId,

  approval.createdAt

 );

 const rows=await tx.$queryRaw<
  {id:string}[]
 >`

  INSERT INTO "HrPayrollSettlementAccountingEvent"(

   "approvalId",

   "locationId",

   "currency",

   "amountPaisa",

   "grossPaisa",

   "deductionPaisa",

   "netPaisa",

   "accountMap",

   "lines",

   "calculationDigest",

   "evidenceDigest",

   "actorId",

   "eventAt",

   "cutoverAt"

  )

  VALUES(

   ${approvalId}::uuid,

   ${plan.locationId}::uuid,

   'PKR',

   ${journal.totalDebitPaisa}::bigint,

   ${journal.grossPaisa}::bigint,

   ${journal.deductionPaisa}::bigint,

   ${journal.netPaisa}::bigint,

   ${JSON.stringify(journal.accountMap)}::jsonb,

   ${JSON.stringify(journal.lines)}::jsonb,

   ${plan.calculationDigest},

   ${plan.evidenceDigest},

   ${actorId}::uuid,

   ${approval.createdAt.toISOString()}::timestamptz
     AT TIME ZONE 'UTC',

   ${period.cutoverAt}::timestamptz
     AT TIME ZONE 'UTC'

  )

  RETURNING "id"

 `;

 if(rows.length!==1){

  throw new ConflictException(
   'Settlement accounting event persistence failed'
  );

 }

 return {

  accountingEventId:rows[0].id,

  approvalId,

  locationId:plan.locationId,

  eventType:'PAYROLL_SETTLEMENT_AUTHORIZATION',

  accountingEventPersisted:true,

  journalPosted:false,

  postingAuthorized:false

 };

}
