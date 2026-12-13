import {
 ConflictException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 settlementVerificationDetail
} from './hr-payroll-settlement-verification';

type Tx=Prisma.TransactionClient;

const MAX=9223372036854775807n;

const EARNING_CODES=new Set([

 'OUTSTANDING_SALARY',

 'LEAVE_ENCASHMENT',

 'GRATUITY',

 'NOTICE_PAY',

 'COMMISSION',

 'BONUS'

]);

const DEDUCTION_CODES=new Set([

 'CREDIT_RECOVERY',

 'NOTICE_RECOVERY',

 'INCOME_TAX'

]);

function fail(message:string):never{

 throw new ConflictException(message);

}

function money(value:unknown):bigint{

 const raw=String(value??'');

 if(!/^\d{1,19}$/.test(raw)){

  return fail(
   'Invalid settlement monetary evidence'
  );

 }

 const amount=BigInt(raw);

 if(amount>MAX){

  return fail(
   'Settlement amount exceeds monetary capacity'
  );

 }

 return amount;

}

function quantity(
 value:unknown,
 maximum:number
):number{

 if(
  typeof value!=='number'||
  !Number.isSafeInteger(value)||
  value<0||
  value>maximum
 ){

  return fail(
   'Invalid settlement policy quantity'
  );

 }

 return value;

}

function divide(
 numerator:bigint,
 denominator:bigint
):bigint{

 if(numerator<0n||denominator<=0n){

  return fail(
   'Invalid settlement policy division'
  );

 }

 return (
  numerator+denominator/2n
 )/denominator;

}

function equalMoney(
 actual:bigint,
 expected:bigint,
 label:string
){

 if(
  expected<0n||
  expected>MAX||
  actual!==expected
 ){

  fail(
   'Settlement policy amount mismatch: '+label
  );

 }

}

function normalizedLines(
 raw:unknown,
 caseId:string,
 policyId:string
){

 if(!Array.isArray(raw)){

  return fail(
   'Settlement calculation lines unavailable'
  );

 }

 const lines=new Map<string,{

  code:string;

  kind:string;

  amountPaisa:bigint;

  sourceReference:string;

 }>();

 const references=new Set<string>();

 let gross=0n;

 let deduction=0n;

 for(const item of raw){

  const code=String(item?.code??'');

  const kind=String(item?.kind??'');

  const sourceReference=String(
   item?.sourceReference??''
  );

  const amountPaisa=money(
   item?.amountPaisa
  );

  const validKind=

   (
    kind==='EARNING'&&
    EARNING_CODES.has(code)
   )||

   (
    kind==='DEDUCTION'&&
    DEDUCTION_CODES.has(code)
   );

  const expectedReference=

   'SETTLEMENT:'+

   caseId+':'+

   policyId+':'+

   kind+':'+

   code;

  if(
   !validKind||
   amountPaisa<=0n||
   lines.has(code)||
   references.has(sourceReference)||
   sourceReference!==expectedReference
  ){

   return fail(
    'Invalid or duplicate settlement line: '+code
   );

  }

  references.add(sourceReference);

  lines.set(code,{

   code,

   kind,

   amountPaisa,

   sourceReference

  });

  if(kind==='EARNING'){

   gross+=amountPaisa;

  }else{

   deduction+=amountPaisa;

  }

 }

 if(gross>MAX||deduction>MAX){

  return fail(
   'Settlement total exceeds monetary capacity'
  );

 }

 return {

  lines,

  gross,

  deduction,

  net:gross-deduction

 };

}

export async function reconcileSettlementPolicy(
 tx:Tx,
 actorId:string,
 verificationId:string,
 proposal:any,
 authoritative:any
){

 const detail=
  await settlementVerificationDetail(
   tx,
   verificationId
  );

 const verification=detail.verification;

 if(
  !detail.digestValid||
  detail.superseded||
  !detail.recalculationMatched||
  verification.decision?.decision!=='REVIEWED'
 ){

  return fail(
   'Current independently reviewed calculation required'
  );

 }

 if(
  verification.preparedById===actorId||
  verification.decision.reviewedById===actorId
 ){

  return fail(
   'Final approval requires independent calculation actors'
  );

 }

 if(
  verification.settlementCaseId!==
   proposal.settlementCaseId||
  verification.currency!=='PKR'||
  proposal.currency!=='PKR'
 ){

  return fail(
   'Settlement verification identity mismatch'
  );

 }

 const snapshot=
  verification.calculationSnapshot as any;

 const input=
  verification.calculationInput as any;

 const evidence=
  proposal.calculationEvidence as any;

 const policy=
  await tx.hrPayrollSettlementPolicy.findUnique({

   where:{
    id:verification.policyId
   },

   include:{
    decision:true
   }

  });

 if(
  !policy||
  policy.decision?.decision!=='APPROVED'||
  policy.preparedById===
   policy.decision.decidedById
 ){

  return fail(
   'Independently approved settlement policy required'
  );

 }

 if(
  snapshot.policyId!==policy.id||
  input.policyId!==policy.id||
  snapshot.policyVersion!==policy.version||
  snapshot.salaryBasis!==policy.salaryBasis||
  input.salaryBasis!==policy.salaryBasis||
  snapshot.salaryDivisor!==policy.salaryDivisor||
  snapshot.currency!=='PKR'||
  snapshot.settlementCaseId!==
   verification.settlementCaseId||
  evidence.verificationId!==verificationId||
  evidence.calculationDigest!==
   verification.calculationDigest
 ){

  return fail(
   'Settlement policy identity mismatch'
  );

 }

 const divisor=BigInt(
  quantity(policy.salaryDivisor,31)
 );

 if(divisor===0n){

  return fail(
   'Invalid settlement policy divisor'
  );

 }

 const salaryBase=money(
  snapshot.salaryBasePaisa
 );

 if(
  salaryBase<=0n||
  salaryBase!==money(input.salaryBasePaisa)||
  salaryBase!==money(
   authoritative.compensation.expectedBasePaisa
  )
 ){

  return fail(
   'Authoritative compensation base mismatch'
  );

 }

 const unpaidDays=quantity(
  snapshot.unpaidSalaryDays,
  policy.salaryDivisor
 );

 const leaveDays=quantity(
  snapshot.eligibleLeaveDays,
  365
 );

 const noticeDays=quantity(
  snapshot.noticeAdjustmentDays,
  policy.noticePeriodDays
 );

 const serviceMonths=quantity(
  snapshot.completedServiceMonths,
  Number.MAX_SAFE_INTEGER
 );

 const serviceYears=Math.floor(
  serviceMonths/12
 );

 if(
  unpaidDays!==input.unpaidSalaryDays||
  leaveDays!==input.eligibleLeaveDays||
  noticeDays!==input.noticeAdjustmentDays||
  serviceYears!==snapshot.completedServiceYears||
  serviceMonths!==
   authoritative.employment.completedServiceMonths||
  serviceYears!==
   authoritative.employment.completedServiceYears
 ){

  return fail(
   'Settlement quantity evidence mismatch'
  );

 }

 if(
  (!policy.leaveEncashmentEnabled&&leaveDays>0)||
  leaveDays>policy.leaveEncashmentMaximumDays
 ){

  return fail(
   'Leave exceeds approved settlement policy'
  );

 }

 const direction=snapshot.noticeDirection;

 if(
  !['NONE','PAY','RECOVER'].includes(direction)||
  direction!==input.noticeDirection||
  (direction==='NONE'&&noticeDays!==0)||
  (direction!=='NONE'&&noticeDays===0)
 ){

  return fail(
   'Invalid notice policy evidence'
  );

 }

 const stored=normalizedLines(

  snapshot.lines,

  verification.settlementCaseId,

  policy.id

 );

 const proposed=normalizedLines(

  evidence.lines,

  verification.settlementCaseId,

  policy.id

 );

 if(stored.lines.size!==proposed.lines.size){

  return fail(
   'Settlement proposal line inventory mismatch'
  );

 }

 for(const [code,line] of stored.lines){

  const other=proposed.lines.get(code);

  if(
   !other||
   other.kind!==line.kind||
   other.sourceReference!==line.sourceReference||
   other.amountPaisa!==line.amountPaisa
  ){

   return fail(
    'Settlement proposal line mismatch: '+code
   );

  }

 }

 const amount=(code:string)=>
  stored.lines.get(code)?.amountPaisa??0n;

 equalMoney(

  amount('OUTSTANDING_SALARY'),

  divide(
   salaryBase*BigInt(unpaidDays),
   divisor
  ),

  'OUTSTANDING_SALARY'

 );

 equalMoney(

  amount('LEAVE_ENCASHMENT'),

  divide(
   salaryBase*BigInt(leaveDays),
   divisor
  ),

  'LEAVE_ENCASHMENT'

 );

 const gratuityEligible=

  policy.gratuityEnabled&&

  serviceMonths>=
   policy.gratuityMinimumServiceMonths;

 if(
  snapshot.gratuityPolicyEligible!==
   gratuityEligible
 ){

  return fail(
   'Gratuity policy eligibility mismatch'
  );

 }

 const gratuity=gratuityEligible

  ?divide(

    salaryBase*

    BigInt(policy.gratuityDaysPerServiceYear)*

    BigInt(serviceYears),

    divisor

   )

  :0n;

 equalMoney(

  amount('GRATUITY'),

  gratuity,

  'GRATUITY'

 );

 const notice=divide(

  salaryBase*BigInt(noticeDays),

  divisor

 );

 equalMoney(

  amount('NOTICE_PAY'),

  direction==='PAY'?notice:0n,

  'NOTICE_PAY'

 );

 equalMoney(

  amount('NOTICE_RECOVERY'),

  direction==='RECOVER'?notice:0n,

  'NOTICE_RECOVERY'

 );

 const policyControlled=[

  {
   code:'CREDIT_RECOVERY',
   enabled:policy.creditRecoveryEnabled,
   input:input.creditRecoveryPaisa
  },

  {
   code:'COMMISSION',
   enabled:policy.commissionSettlementEnabled,
   input:input.commissionPaisa
  },

  {
   code:'BONUS',
   enabled:policy.bonusSettlementEnabled,
   input:input.bonusPaisa
  },

  {
   code:'INCOME_TAX',
   enabled:policy.incomeTaxEnabled,
   input:input.incomeTaxPaisa
  }

 ];

 for(const item of policyControlled){

  const actual=amount(item.code);

  if(!item.enabled&&actual>0n){

   return fail(
    'Settlement category disabled: '+item.code
   );

  }

  equalMoney(

   actual,

   money(item.input),

   item.code

  );

 }

 if(
  amount('CREDIT_RECOVERY')>
   money(snapshot.maximumCreditRecoveryPaisa)
 ){

  return fail(
   'Settlement credit exceeds reconciled ceiling'
  );

 }

 if(
  stored.gross!==verification.grossPaisa||
  stored.deduction!==verification.deductionPaisa||
  stored.net!==verification.netPaisa||
  proposed.gross!==proposal.grossPaisa||
  proposed.deduction!==proposal.deductionPaisa||
  proposed.net!==proposal.netPaisa||
  stored.gross.toString()!==snapshot.grossPaisa||
  stored.deduction.toString()!==
   snapshot.deductionPaisa||
  stored.net.toString()!==snapshot.netPaisa
 ){

  return fail(
   'Settlement monetary totals do not reconcile'
  );

 }

 // Documentary confirmation is not automatically
 // equivalent to authoritative entitlement evidence.

 const outstandingEvidence:string[]=[

  'LAST_WORKING_DATE_AUTHORITATIVE_CONFIRMATION'

 ];

 if(unpaidDays>0){

  outstandingEvidence.push(
   'PAYABLE_ATTENDANCE_DAY_ENTITLEMENT'
  );

 }

 if(leaveDays>0){

  outstandingEvidence.push(
   'HISTORICAL_ELIGIBLE_LEAVE_BALANCE'
  );

 }

 if(gratuityEligible){

  outstandingEvidence.push(
   'STATUTORY_GRATUITY_APPLICABILITY'
  );

 }

 if(noticeDays>0){

  outstandingEvidence.push(
   'CONTRACTUAL_NOTICE_ENTITLEMENT'
  );

 }

 if(amount('COMMISSION')>0n){

  outstandingEvidence.push(
   'APPROVED_UNRECOGNIZED_COMMISSION'
  );

 }

 if(amount('BONUS')>0n){

  outstandingEvidence.push(
   'APPROVED_UNPAID_BONUS'
  );

 }

 if(policy.incomeTaxEnabled){

  outstandingEvidence.push(
   'STATUTORY_TAX_RECONCILIATION'
  );

 }

 return {

  verificationId,

  policyId:policy.id,

  policyVersion:policy.version,

  policyReference:policy.policyReference,

  policyDecisionId:policy.decision.id,

  calculationDigest:
   verification.calculationDigest,

  calculationIntegrityVerified:true,

  independentCalculationReviewVerified:true,

  currentCalculationMatched:true,

  policyApprovalVerified:true,

  compensationBaseReconciled:true,

  monetaryLinesReconciled:true,

  policyAmountsReconciled:true,

  proposalLinesReconciled:true,

  grossPaisa:stored.gross.toString(),

  deductionPaisa:stored.deduction.toString(),

  netPaisa:stored.net.toString(),

  reconciledLineCount:stored.lines.size,

  reconciledLines:[

   ...stored.lines.values()

  ].map(line=>({

   ...line,

   amountPaisa:line.amountPaisa.toString()

  })),

  outstandingEvidence,

  policyEligibilityIndependentlyVerified:false,

  entitlementVerified:false,

  financialApprovalAuthorized:false,

  financialActivation:false

 };

}