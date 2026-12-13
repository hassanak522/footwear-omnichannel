import {ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

function money(value:unknown):bigint{

 let result:bigint;

 if(typeof value==='bigint'){
  result=value;
 }else if(
  typeof value==='string'&&
  /^[0-9]+$/.test(value)
 ){
  result=BigInt(value);
 }else if(
  value instanceof Prisma.Decimal&&
  value.isInteger()
 ){
  result=BigInt(value.toFixed(0));
 }else{
  throw new ConflictException(
   'Invalid historical settlement monetary evidence'
  );
 }

 if(result<0n){
  throw new ConflictException(
   'Negative historical settlement monetary evidence'
  );
 }

 return result;

}

function reconcile(
 recognized:bigint,
 before:bigint,
 after:bigint,
 label:string
){

 if(before+after>recognized){
  throw new ConflictException(
   'Historical financial reconciliation failed: '+label
  );
 }

 return {
  recognizedPaisa:recognized.toString(),
  executedBeforeCutoffPaisa:before.toString(),
  executedAfterCutoffPaisa:after.toString(),
  outstandingAtCutoffPaisa:
   (recognized-before).toString(),
  currentOutstandingPaisa:
   (recognized-before-after).toString()
 };

}

export async function loadHistoricalSettlementEvidence(
 tx:Tx,
 employeeId:string,
 effectiveDate:Date
){

 if(!Number.isFinite(effectiveDate.getTime())){
  throw new ConflictException(
   'Invalid settlement effective date'
  );
 }

 // Employment effective dates are stored as date-only
 // values. Interpret the cutoff as the end of that
 // calendar date in Pakistan Standard Time.

 const effectiveDay=
  effectiveDate.toISOString().slice(0,10);

 const cutoff=new Date(
  effectiveDay+'T00:00:00.000+05:00'
 );

 cutoff.setUTCDate(cutoff.getUTCDate()+1);

 // PostgreSQL payroll timestamps are stored without
 // timezone. Existing application timestamps are
 // interpreted using the UTC storage convention.

 const cutoffUtc=cutoff.toISOString();

 // --------------------------------------------------
 // 2. Historical salary authorization and payments
 // --------------------------------------------------

 const salaryRows=await tx.$queryRaw<any[]>`

  SELECT

   a."id" AS "authorizationId",

   a."createdAt" AS "authorizedAt",

   e."id" AS "payrollEmployeeId",

   e."currency",

   e."grossPaisa",

   e."deductionPaisa",

   e."netPaisa",

   p."id" AS "periodId",

   p."startsOn",

   p."endsOn",

   p."year",

   p."month",

   (
    a."createdAt" <
    (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')
   ) AS "recognizedBeforeCutoff",

   (
    p."startsOn"<=${effectiveDay}::date
    AND p."endsOn">${effectiveDay}::date
   ) AS "overlapsTermination",

   COALESCE(payments.before_amount,0)
    AS "paidBeforeCutoffPaisa",

   COALESCE(payments.after_amount,0)
    AS "paidAfterCutoffPaisa",

   COALESCE(payments.late_recorded_amount,0)
    AS "lateRecordedPaymentPaisa"

  FROM "HrPayrollAuthorization" a

  JOIN "HrPayrollReview" r
   ON r."id"=a."reviewId"

  JOIN "HrPayrollSubmission" s
   ON s."id"=r."submissionId"

  JOIN "HrPayrollEmployee" e
   ON e."runId"=s."runId"

  JOIN "HrPayrollPeriod" p
   ON p."id"=a."periodId"

  LEFT JOIN LATERAL (

   SELECT

    SUM(x."amountPaisa") FILTER (

     WHERE x."paidAt" <
      (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

    ) AS before_amount,

    SUM(x."amountPaisa") FILTER (

     WHERE x."paidAt" >=
      (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

    ) AS after_amount,

    SUM(x."amountPaisa") FILTER (

     WHERE x."paidAt" <
      (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

     AND x."createdAt" >=
      (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

    ) AS late_recorded_amount

   FROM "HrPayrollSalaryPayment" x

   WHERE x."authorizationId"=a."id"

   AND x."payrollEmployeeId"=e."id"

  ) payments ON TRUE

  WHERE e."employeeId"=${employeeId}::uuid

  AND r."decision"='APPROVED'

  ORDER BY p."year",p."month"

  LIMIT 1201

 `;

 if(salaryRows.length>1200){
  throw new ConflictException(
   'Historical salary evidence exceeds capacity'
  );
 }

 let salaryRecognized=0n;
 let salaryPaidBefore=0n;
 let salaryPaidAfter=0n;
 let salaryRecognizedAfter=0n;
 let salaryCurrentOutstanding=0n;
 let salaryLateRecorded=0n;

 const overlappingPeriods:string[]=[];
 const laterAuthorizations:string[]=[];
 const seenPeriods=new Set<string>();

 const salary=salaryRows.map(row=>{

  if(row.currency!=='PKR'){
   throw new ConflictException(
    'Historical salary currency mismatch'
   );
  }

  if(seenPeriods.has(row.periodId)){
   throw new ConflictException(
    'Duplicate historical payroll authorization'
   );
  }

  seenPeriods.add(row.periodId);

  const gross=money(row.grossPaisa);
  const deductions=money(row.deductionPaisa);
  const net=money(row.netPaisa);

  if(gross!==deductions+net){
   throw new ConflictException(
    'Historical salary net total mismatch'
   );
  }

  const before=money(row.paidBeforeCutoffPaisa);
  const after=money(row.paidAfterCutoffPaisa);
  const late=money(row.lateRecordedPaymentPaisa);

  const balances=reconcile(
   net,before,after,'salary'
  );

  salaryCurrentOutstanding+=net-before-after;
  salaryLateRecorded+=late;

  if(row.recognizedBeforeCutoff){

   salaryRecognized+=net;
   salaryPaidBefore+=before;
   salaryPaidAfter+=after;

  }else{

   if(before!==0n){
    throw new ConflictException(
     'Salary payment precedes historical authorization'
    );
   }

   salaryRecognizedAfter+=net;

   laterAuthorizations.push(row.authorizationId);

  }

  if(row.overlapsTermination){
   overlappingPeriods.push(row.periodId);
  }

  return {
   authorizationId:row.authorizationId,
   payrollEmployeeId:row.payrollEmployeeId,
   periodId:row.periodId,
   startsOn:row.startsOn,
   endsOn:row.endsOn,
   authorizedAt:row.authorizedAt,
   recognizedBeforeCutoff:
    row.recognizedBeforeCutoff,
   overlapsTermination:
    row.overlapsTermination,
   grossPaisa:gross.toString(),
   deductionPaisa:deductions.toString(),
   netPaisa:net.toString(),
   paidBeforeCutoffPaisa:before.toString(),
   paidAfterCutoffPaisa:after.toString(),
   lateRecordedPaymentPaisa:late.toString(),
   outstandingAtCutoffPaisa:
    row.recognizedBeforeCutoff
     ?balances.outstandingAtCutoffPaisa
     :'0',
   currentOutstandingPaisa:
    balances.currentOutstandingPaisa,
   additionalSalaryExpenseAuthorized:false
  };

 });

 // --------------------------------------------------
 // 3. Historical employee credit balances
 // --------------------------------------------------

 const creditRows=await tx.$queryRaw<any[]>`

  SELECT

   c."id" AS "agreementId",

   c."kind",

   c."principalPaisa",

   d."id" AS "disbursementId",

   d."currency",

   d."disbursedAt",

   COALESCE(d."amountPaisa",0)
    AS "fundedPaisa",

   COALESCE(

    d."disbursedAt" <
     (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC'),

    FALSE

   ) AS "fundedBeforeCutoff",

   COALESCE(recovery.before_amount,0)
    AS "recoveredBeforeCutoffPaisa",

   COALESCE(recovery.after_amount,0)
    AS "recoveredAfterCutoffPaisa",

   COALESCE(

    d."disbursedAt" <
     (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

    AND d."createdAt" >=
     (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC'),

    FALSE

   ) AS "lateRecordedFunding"

  FROM "HrPayrollCreditAgreement" c

  LEFT JOIN "HrPayrollCreditDisbursement" d
   ON d."agreementId"=c."id"

  LEFT JOIN LATERAL (

   SELECT

    SUM(x."amountPaisa") FILTER (

     WHERE x."createdAt" <
      (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

    ) AS before_amount,

    SUM(x."amountPaisa") FILTER (

     WHERE x."createdAt" >=
      (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

    ) AS after_amount

   FROM "HrPayrollUnifiedCreditRecoveryRegister" x

   WHERE x."disbursementId"=d."id"

  ) recovery ON TRUE

  WHERE c."employeeId"=${employeeId}::uuid

  ORDER BY c."id"

  LIMIT 501

 `;

 if(creditRows.length>500){
  throw new ConflictException(
   'Historical credit evidence exceeds capacity'
  );
 }

 let fundedBefore=0n;
 let fundedAfter=0n;
 let recoveredBefore=0n;
 let recoveredAfter=0n;
 let currentCreditOutstanding=0n;
 let loanOutstandingAtCutoff=0n;
 let advanceOutstandingAtCutoff=0n;

 const laterFunding:string[]=[];
 const lateRecordedFunding:string[]=[];

 const credit=creditRows.map(row=>{

  if(!['LOAN','SALARY_ADVANCE'].includes(row.kind)){
   throw new ConflictException(
    'Invalid historical credit classification'
   );
  }

  const principal=money(row.principalPaisa);
  const funded=money(row.fundedPaisa);

  const before=money(
   row.recoveredBeforeCutoffPaisa
  );

  const after=money(
   row.recoveredAfterCutoffPaisa
  );

  if(
   funded>0n&&
   (
    funded!==principal||
    row.currency!=='PKR'
   )
  ){
   throw new ConflictException(
    'Historical credit funding mismatch'
   );
  }

  const balances=reconcile(
   funded,before,after,'employee credit'
  );

  currentCreditOutstanding+=funded-before-after;

  let historicalOutstanding=0n;

  if(row.fundedBeforeCutoff){

   fundedBefore+=funded;
   recoveredBefore+=before;
   recoveredAfter+=after;

   historicalOutstanding=funded-before;

   if(row.kind==='LOAN'){
    loanOutstandingAtCutoff+=historicalOutstanding;
   }else{
    advanceOutstandingAtCutoff+=historicalOutstanding;
   }

  }else{

   if(before!==0n){
    throw new ConflictException(
     'Credit recovery precedes historical funding'
    );
   }

   fundedAfter+=funded;

   if(funded>0n){
    laterFunding.push(row.agreementId);
   }

  }

  if(row.lateRecordedFunding){
   lateRecordedFunding.push(row.agreementId);
  }

  return {
   agreementId:row.agreementId,
   disbursementId:row.disbursementId,
   kind:row.kind,
   disbursedAt:row.disbursedAt,
   fundedBeforeCutoff:row.fundedBeforeCutoff,
   fundedPaisa:funded.toString(),
   recoveredBeforeCutoffPaisa:before.toString(),
   recoveredAfterCutoffPaisa:after.toString(),
   outstandingAtCutoffPaisa:
    historicalOutstanding.toString(),
   currentOutstandingPaisa:
    balances.currentOutstandingPaisa,
   lateRecordedFunding:
    row.lateRecordedFunding,
   recoveryExecutionAuthorized:false
  };

 });

 // --------------------------------------------------
 // 4. Historical statutory recognition and remittance
 // --------------------------------------------------

 const statutoryRows=await tx.$queryRaw<any[]>`

  SELECT

   l."id" AS "liabilityId",

   l."category",

   l."contributionKind",

   l."currency",

   l."amountPaisa",

   l."createdAt" AS "recognizedAt",

   (
    l."createdAt" <
    (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')
   ) AS "recognizedBeforeCutoff",

   COALESCE(remittance.before_amount,0)
    AS "remittedBeforeCutoffPaisa",

   COALESCE(remittance.after_amount,0)
    AS "remittedAfterCutoffPaisa",

   COALESCE(remittance.late_recorded_amount,0)
    AS "lateRecordedRemittancePaisa"

  FROM "HrPayrollStatutoryLiability" l

  JOIN "HrPayrollEmployee" e
   ON e."id"=l."payrollEmployeeId"

  LEFT JOIN LATERAL (

   SELECT

    SUM(x."amountPaisa") FILTER (

     WHERE x."remittedAt" <
      (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

    ) AS before_amount,

    SUM(x."amountPaisa") FILTER (

     WHERE x."remittedAt" >=
      (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

    ) AS after_amount,

    SUM(x."amountPaisa") FILTER (

     WHERE x."remittedAt" <
      (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

     AND x."createdAt" >=
      (${cutoffUtc}::timestamptz AT TIME ZONE 'UTC')

    ) AS late_recorded_amount

   FROM "HrPayrollStatutoryRemittance" x

   WHERE x."liabilityId"=l."id"

  ) remittance ON TRUE

  WHERE e."employeeId"=${employeeId}::uuid

  ORDER BY l."createdAt",l."id"

  LIMIT 5001

 `;

 if(statutoryRows.length>5000){
  throw new ConflictException(
   'Historical statutory evidence exceeds capacity'
  );
 }

 let statutoryRecognized=0n;
 let statutoryRecognizedAfter=0n;
 let statutoryRemittedBefore=0n;
 let statutoryRemittedAfter=0n;
 let statutoryCurrentOutstanding=0n;
 let statutoryLateRecorded=0n;

 const statutory=statutoryRows.map(row=>{

  if(row.currency!=='PKR'){
   throw new ConflictException(
    'Historical statutory currency mismatch'
   );
  }

  const recognized=money(row.amountPaisa);

  const before=money(
   row.remittedBeforeCutoffPaisa
  );

  const after=money(
   row.remittedAfterCutoffPaisa
  );

  const late=money(
   row.lateRecordedRemittancePaisa
  );

  const balances=reconcile(
   recognized,before,after,'statutory liability'
  );

  statutoryCurrentOutstanding+=
   recognized-before-after;

  statutoryLateRecorded+=late;

  if(row.recognizedBeforeCutoff){

   statutoryRecognized+=recognized;
   statutoryRemittedBefore+=before;
   statutoryRemittedAfter+=after;

  }else{

   if(before!==0n){
    throw new ConflictException(
     'Remittance precedes statutory recognition'
    );
   }

   statutoryRecognizedAfter+=recognized;

  }

  return {
   liabilityId:row.liabilityId,
   category:row.category,
   contributionKind:row.contributionKind,
   recognizedAt:row.recognizedAt,
   recognizedBeforeCutoff:
    row.recognizedBeforeCutoff,
   recognizedPaisa:recognized.toString(),
   remittedBeforeCutoffPaisa:before.toString(),
   remittedAfterCutoffPaisa:after.toString(),
   lateRecordedRemittancePaisa:late.toString(),
   outstandingAtCutoffPaisa:
    row.recognizedBeforeCutoff
     ?balances.outstandingAtCutoffPaisa
     :'0',
   currentOutstandingPaisa:
    balances.currentOutstandingPaisa
  };

 });

 // --------------------------------------------------
 // 5. Consolidated settlement reconciliation
 // --------------------------------------------------

 const warnings:string[]=[];

 if(overlappingPeriods.length){
  warnings.push(
   'PAYROLL_PERIOD_OVERLAPS_TERMINATION'
  );
 }

 if(laterAuthorizations.length){
  warnings.push(
   'PAYROLL_AUTHORIZED_AFTER_TERMINATION'
  );
 }

 if(laterFunding.length){
  warnings.push(
   'EMPLOYEE_CREDIT_FUNDED_AFTER_TERMINATION'
  );
 }

 if(
  salaryPaidAfter>0n||
  recoveredAfter>0n||
  statutoryRemittedAfter>0n
 ){
  warnings.push(
   'POST_TERMINATION_FINANCIAL_ACTIVITY'
  );
 }

 if(
  salaryLateRecorded>0n||
  statutoryLateRecorded>0n||
  lateRecordedFunding.length
 ){
  warnings.push(
   'BACKDATED_FINANCIAL_ACTIVITY_RECORDED_AFTER_CUTOFF'
  );
 }

 return {

  employeeId,

  effectiveDate:effectiveDay,

  exclusiveCutoffUtc:cutoffUtc,

  timezone:'Asia/Karachi',

  currency:'PKR',

  salary:{

   recognizedBeforeCutoffPaisa:
    salaryRecognized.toString(),

   recognizedAfterCutoffPaisa:
    salaryRecognizedAfter.toString(),

   paidBeforeCutoffPaisa:
    salaryPaidBefore.toString(),

   paidAfterCutoffAgainstEarlierLiabilityPaisa:
    salaryPaidAfter.toString(),

   outstandingAtCutoffPaisa:
    (salaryRecognized-salaryPaidBefore).toString(),

   currentOutstandingPaisa:
    salaryCurrentOutstanding.toString(),

   lateRecordedPaymentPaisa:
    salaryLateRecorded.toString(),

   overlappingPeriods,

   laterAuthorizations,

   evidence:salary

  },

  employeeCredit:{

   fundedBeforeCutoffPaisa:
    fundedBefore.toString(),

   fundedAfterCutoffPaisa:
    fundedAfter.toString(),

   recoveredBeforeCutoffPaisa:
    recoveredBefore.toString(),

   recoveredAfterCutoffAgainstEarlierFundingPaisa:
    recoveredAfter.toString(),

   loanOutstandingAtCutoffPaisa:
    loanOutstandingAtCutoff.toString(),

   advanceOutstandingAtCutoffPaisa:
    advanceOutstandingAtCutoff.toString(),

   outstandingAtCutoffPaisa:
    (fundedBefore-recoveredBefore).toString(),

   currentOutstandingPaisa:
    currentCreditOutstanding.toString(),

   laterFunding,

   lateRecordedFunding,

   evidence:credit

  },

  statutory:{

   recognizedBeforeCutoffPaisa:
    statutoryRecognized.toString(),

   recognizedAfterCutoffPaisa:
    statutoryRecognizedAfter.toString(),

   remittedBeforeCutoffPaisa:
    statutoryRemittedBefore.toString(),

   remittedAfterCutoffAgainstEarlierLiabilityPaisa:
    statutoryRemittedAfter.toString(),

   outstandingAtCutoffPaisa:
    (
     statutoryRecognized-
     statutoryRemittedBefore
    ).toString(),

   currentOutstandingPaisa:
    statutoryCurrentOutstanding.toString(),

   lateRecordedRemittancePaisa:
    statutoryLateRecorded.toString(),

   evidence:statutory

  },

  warnings,

  recordedTransactionHistoryReconciled:true,

  historicalBalancesCertified:false,

  additionalEntitlementsVerified:false,

  currentPayableOrReceivableAuthorized:false,

  financialActivation:false

 };

}
