import {
 BadRequestException,
 ConflictException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 loadSettlementFinancialEvidence
} from './hr-payroll-settlement-evidence';

type Tx=Prisma.TransactionClient;

const MAX=9223372036854775807n;

function integer(
 value:unknown,
 minimum:number,
 maximum:number,
 label:string
):number{

 if(
  typeof value!=='number'||
  !Number.isSafeInteger(value)||
  value<minimum||
  value>maximum
 ){
  throw new BadRequestException(
   'Invalid settlement quantity: '+label
  );
 }

 return value;

}

function money(
 value:unknown,
 label:string
):bigint{

 if(
  typeof value!=='string'||
  !/^\d{1,19}$/.test(value)
 ){
  throw new BadRequestException(
   'Integer paisa string required: '+label
  );
 }

 const amount=BigInt(value);

 if(amount<0n||amount>MAX){
  throw new BadRequestException(
   'Settlement monetary amount out of range: '+label
  );
 }

 return amount;

}

function checked(
 value:bigint,
 label:string
):bigint{

 if(value<0n||value>MAX){
  throw new ConflictException(
   'Settlement calculation overflow: '+label
  );
 }

 return value;

}

function divide(
 numerator:bigint,
 denominator:bigint
):bigint{

 if(numerator<0n||denominator<=0n){
  throw new ConflictException(
   'Invalid settlement division'
  );
 }

 return (
  numerator+denominator/2n
 )/denominator;

}

function dateOnly(
 value:unknown,
 label:string
):Date{

 if(
  typeof value!=='string'||
  !/^\d{4}-\d{2}-\d{2}$/.test(value)
 ){
  throw new BadRequestException(
   'Date required: '+label
  );
 }

 const date=new Date(value+'T00:00:00.000Z');

 if(
  !Number.isFinite(date.getTime())||
  date.toISOString().slice(0,10)!==value
 ){
  throw new BadRequestException(
   'Invalid date: '+label
  );
 }

 return date;

}

function reference(value:unknown):string{

 if(
  typeof value!=='string'||
  value.trim().length<5||
  value.trim().length>200
 ){
  throw new BadRequestException(
   'Documentary supporting reference required'
  );
 }

 return value.trim();

}

function completedMonths(
 start:Date,
 end:Date
):number{

 let months=
  (end.getUTCFullYear()-start.getUTCFullYear())*12+
  end.getUTCMonth()-start.getUTCMonth();

 if(end.getUTCDate()<start.getUTCDate()){
  months--;
 }

 return Math.max(0,months);

}

export async function calculateSettlementEntitlements(
 tx:Tx,
 settlementCaseId:string,
 body:any
){

 const evidence=
  await loadSettlementFinancialEvidence(
   tx,
   settlementCaseId
  );

 const policy=evidence.policy;

 if(!policy){
  throw new ConflictException(
   'Effective independently approved settlement policy required'
  );
 }

 if(evidence.alreadyApproved){
  throw new ConflictException(
   'Settlement case already financially approved'
  );
 }

 if(body?.policyId!==policy.id){
  throw new ConflictException(
   'Settlement policy changed. Reload before calculation.'
  );
 }

 const employee=await tx.hrEmployee.findUnique({
  where:{id:evidence.employeeId},
  select:{
   id:true,
   joiningDate:true,
   status:true
  }
 });

 if(!employee){
  throw new NotFoundException(
   'Settlement employee not found'
  );
 }

 const effectiveDate=dateOnly(
  evidence.effectiveDate.slice(0,10),
  'settlement effective date'
 );

 const lastWorkingDate=dateOnly(
  body?.lastWorkingDate,
  'documented last working date'
 );

 if(
  lastWorkingDate.getTime()<
   employee.joiningDate.getTime()||
  lastWorkingDate.getTime()>
   effectiveDate.getTime()
 ){
  throw new BadRequestException(
   'Last working date outside employment period'
  );
 }

 const supportingReference=reference(
  body?.supportingReference
 );

 // The compensation base is a documentary input.
 // It must not be represented as independently
 // verified compensation evidence.

 const salaryBase=money(
  body?.salaryBasePaisa,
  'documented monthly salary base'
 );

 if(salaryBase===0n){
  throw new BadRequestException(
   'Positive monthly salary base required'
  );
 }

 if(body?.salaryBasis!==policy.salaryBasis){
  throw new ConflictException(
   'Salary basis does not match approved policy'
  );
 }

 const divisor=BigInt(policy.salaryDivisor);

 if(divisor<1n||divisor>31n){
  throw new ConflictException(
   'Invalid approved salary divisor'
  );
 }

 const unpaidDays=integer(
  body?.unpaidSalaryDays,
  0,
  policy.salaryDivisor,
  'unpaid salary days'
 );

 const leaveDays=integer(
  body?.eligibleLeaveDays,
  0,
  365,
  'eligible leave days'
 );

 const noticeDays=integer(
  body?.noticeAdjustmentDays,
  0,
  policy.noticePeriodDays,
  'notice adjustment days'
 );

 const noticeDirection=body?.noticeDirection;

 if(!['NONE','PAY','RECOVER'].includes(noticeDirection)){
  throw new BadRequestException(
   'Invalid notice adjustment direction'
  );
 }

 if(
  (noticeDirection==='NONE'&&noticeDays!==0)||
  (noticeDirection!=='NONE'&&noticeDays===0)
 ){
  throw new BadRequestException(
   'Notice direction and quantity mismatch'
  );
 }

 if(
  !policy.leaveEncashmentEnabled&&
  leaveDays!==0
 ){
  throw new ConflictException(
   'Leave encashment disabled by approved policy'
  );
 }

 if(
  leaveDays>policy.leaveEncashmentMaximumDays
 ){
  throw new ConflictException(
   'Leave encashment exceeds approved policy maximum'
  );
 }

 // -----------------------------------------------
 // Additional salary: reject overlap with any
 // already authorized payroll period.
 // -----------------------------------------------

 let salary=0n;

 let salaryFrom:string|null=null;
 let salaryTo:string|null=null;

 if(unpaidDays>0){

  const from=dateOnly(
   body?.unpaidSalaryFrom,
   'unpaid salary start'
  );

  const to=dateOnly(
   body?.unpaidSalaryTo,
   'unpaid salary end'
  );

  if(
   from.getTime()>to.getTime()||
   from.getTime()<employee.joiningDate.getTime()||
   to.getTime()>lastWorkingDate.getTime()
  ){
   throw new BadRequestException(
    'Unpaid salary interval outside employment dates'
   );
  }

  const calendarDays=
   Math.floor(
    (to.getTime()-from.getTime())/86400000
   )+1;

  if(unpaidDays>calendarDays){
   throw new BadRequestException(
    'Unpaid salary days exceed documented interval'
   );
  }

  const overlap=
   evidence.historicalEvidence.salary.evidence.some(
    row=>
     new Date(row.startsOn).getTime()<=to.getTime()&&
     new Date(row.endsOn).getTime()>=from.getTime()
   );

  if(overlap){
   throw new ConflictException(
    'Unpaid salary overlaps previously authorized payroll'
   );
  }

  salary=checked(
   divide(
    salaryBase*BigInt(unpaidDays),
    divisor
   ),
   'additional salary'
  );

  salaryFrom=from.toISOString().slice(0,10);
  salaryTo=to.toISOString().slice(0,10);

 }

 // -----------------------------------------------
 // Leave encashment calculation.
 // Documentary days remain subject to verification.
 // -----------------------------------------------

 const leave=checked(
  divide(
   salaryBase*BigInt(leaveDays),
   divisor
  ),
  'leave encashment'
 );

 // -----------------------------------------------
 // Gratuity: completed service years.
 // No automatic rounding of partial service years.
 // -----------------------------------------------

 const serviceMonths=completedMonths(
  employee.joiningDate,
  lastWorkingDate
 );

 const serviceYears=Math.floor(serviceMonths/12);

 const gratuityEligible=
  policy.gratuityEnabled&&
  serviceMonths>=policy.gratuityMinimumServiceMonths;

 const gratuity=gratuityEligible
  ?checked(
    divide(
     salaryBase*
     BigInt(policy.gratuityDaysPerServiceYear)*
     BigInt(serviceYears),
     divisor
    ),
    'gratuity'
   )
  :0n;

 // -----------------------------------------------
 // Notice compensation or recovery.
 // -----------------------------------------------

 const notice=checked(
  divide(
   salaryBase*BigInt(noticeDays),
   divisor
  ),
  'notice adjustment'
 );

 const noticePay=
  noticeDirection==='PAY'?notice:0n;

 const noticeRecovery=
  noticeDirection==='RECOVER'?notice:0n;

 // -----------------------------------------------
 // Credit recovery ceiling based on actual funding.
 // Limit to both historical and current outstanding
 // amounts, separately for each agreement.
 // -----------------------------------------------

 let maximumCreditRecovery=0n;

 const recoverableCredits=
  evidence.historicalEvidence.employeeCredit.evidence
   .filter(row=>row.fundedBeforeCutoff)
   .map(row=>{

    const historical=money(
     row.outstandingAtCutoffPaisa,
     'historical credit outstanding'
    );

    const current=money(
     row.currentOutstandingPaisa,
     'current credit outstanding'
    );

    const maximum=
     historical<current?historical:current;

    maximumCreditRecovery+=maximum;

    return {
     agreementId:row.agreementId,
     disbursementId:row.disbursementId,
     kind:row.kind,
     maximumRecoveryPaisa:maximum.toString()
    };

   });

 maximumCreditRecovery=checked(
  maximumCreditRecovery,
  'maximum credit recovery'
 );

 const requestedCreditRecovery=money(
  body?.creditRecoveryPaisa,
  'proposed credit recovery'
 );

 if(
  !policy.creditRecoveryEnabled&&
  requestedCreditRecovery>0n
 ){
  throw new ConflictException(
   'Credit recovery disabled by approved policy'
  );
 }

 if(requestedCreditRecovery>maximumCreditRecovery){
  throw new ConflictException(
   'Proposed credit recovery exceeds eligible funded balance'
  );
 }

 // -----------------------------------------------
 // Commission, bonus and tax require documentary
 // evidence and independent reconciliation.
 // -----------------------------------------------

 const commission=money(
  body?.commissionPaisa,
  'proposed commission'
 );

 const bonus=money(
  body?.bonusPaisa,
  'proposed bonus'
 );

 const incomeTax=money(
  body?.incomeTaxPaisa,
  'proposed income tax'
 );

 if(
  commission>0n&&
  !policy.commissionSettlementEnabled
 ){
  throw new ConflictException(
   'Commission settlement disabled by policy'
  );
 }

 if(
  bonus>0n&&
  !policy.bonusSettlementEnabled
 ){
  throw new ConflictException(
   'Bonus settlement disabled by policy'
  );
 }

 if(
  incomeTax>0n&&
  !policy.incomeTaxEnabled
 ){
  throw new ConflictException(
   'Income tax deduction disabled by policy'
  );
 }

 const lines=[
  {
   kind:'EARNING',
   code:'OUTSTANDING_SALARY',
   amount:salary
  },
  {
   kind:'EARNING',
   code:'LEAVE_ENCASHMENT',
   amount:leave
  },
  {
   kind:'EARNING',
   code:'GRATUITY',
   amount:gratuity
  },
  {
   kind:'EARNING',
   code:'NOTICE_PAY',
   amount:noticePay
  },
  {
   kind:'EARNING',
   code:'COMMISSION',
   amount:commission
  },
  {
   kind:'EARNING',
   code:'BONUS',
   amount:bonus
  },
  {
   kind:'DEDUCTION',
   code:'CREDIT_RECOVERY',
   amount:requestedCreditRecovery
  },
  {
   kind:'DEDUCTION',
   code:'NOTICE_RECOVERY',
   amount:noticeRecovery
  },
  {
   kind:'DEDUCTION',
   code:'INCOME_TAX',
   amount:incomeTax
  }
 ].filter(line=>line.amount>0n);

 const gross=checked(
  lines
   .filter(line=>line.kind==='EARNING')
   .reduce((sum,line)=>sum+line.amount,0n),
  'settlement gross'
 );

 const deductions=checked(
  lines
   .filter(line=>line.kind==='DEDUCTION')
   .reduce((sum,line)=>sum+line.amount,0n),
  'settlement deductions'
 );

 const net=gross-deductions;

 const blockers=[
  'COMPENSATION_BASE_VERIFICATION_REQUIRED',
  'LAST_WORKING_DATE_VERIFICATION_REQUIRED',
  'SETTLEMENT_ACCOUNTING_INTEGRATION_REQUIRED'
 ];

 if(unpaidDays>0){
  blockers.push(
   'UNPAID_SALARY_ATTENDANCE_VERIFICATION_REQUIRED'
  );
 }

 if(leaveDays>0){
  blockers.push(
   'ELIGIBLE_LEAVE_BALANCE_VERIFICATION_REQUIRED'
  );
 }

 if(gratuityEligible){
  blockers.push(
   'GRATUITY_SERVICE_AND_ELIGIBILITY_VERIFICATION_REQUIRED'
  );
 }

 if(noticeDays>0){
  blockers.push(
   'NOTICE_ENTITLEMENT_VERIFICATION_REQUIRED'
  );
 }

 if(requestedCreditRecovery>0n){
  blockers.push(
   'CREDIT_RECOVERY_ALLOCATION_REQUIRED'
  );
 }

 if(commission>0n){
  blockers.push(
   'UNRECOGNIZED_COMMISSION_VERIFICATION_REQUIRED'
  );
 }

 if(bonus>0n){
  blockers.push(
   'APPROVED_UNPAID_BONUS_VERIFICATION_REQUIRED'
  );
 }

 if(policy.incomeTaxEnabled){
  blockers.push(
   'STATUTORY_TAX_RECONCILIATION_REQUIRED'
  );
 }

 return {

  settlementCaseId,
  employeeId:employee.id,

  policyId:policy.id,
  policyVersion:policy.version,

  currency:'PKR',

  effectiveDate:
   effectiveDate.toISOString().slice(0,10),

  documentedLastWorkingDate:
   lastWorkingDate.toISOString().slice(0,10),

  supportingReference,

  salaryBasis:policy.salaryBasis,

  salaryBasePaisa:salaryBase.toString(),

  salaryDivisor:policy.salaryDivisor,

  unpaidSalaryDays:unpaidDays,

  unpaidSalaryFrom:salaryFrom,

  unpaidSalaryTo:salaryTo,

  eligibleLeaveDays:leaveDays,

  completedServiceMonths:serviceMonths,

  completedServiceYears:serviceYears,

  gratuityPolicyEligible:gratuityEligible,

  gratuityRoundingPolicy:'COMPLETED_SERVICE_YEARS',

  noticeDirection,

  noticeAdjustmentDays:noticeDays,

  maximumCreditRecoveryPaisa:
   maximumCreditRecovery.toString(),

  recoverableCredits,

  existingSalaryLiabilityPaisa:
   evidence.salary.outstandingPaisa,

  existingSalaryLiabilityIncludedInNewExpense:false,

  lines:lines.map(line=>({
   kind:line.kind,
   code:line.code,
   sourceReference:
    'SETTLEMENT:'+
    settlementCaseId+':'+
    policy.id+':'+
    line.kind+':'+
    line.code,
   amountPaisa:line.amount.toString()
  })),

  grossPaisa:gross.toString(),

  deductionPaisa:deductions.toString(),

  netPaisa:net.toString(),

  proposedPayablePaisa:
   (net>0n?net:0n).toString(),

  proposedReceivablePaisa:
   (net<0n?-net:0n).toString(),

  historicalWarnings:
   evidence.historicalEvidence.warnings,

  blockers,

  status:'POLICY_CALCULATED_UNVERIFIED',

  calculationCompleted:true,

  entitlementVerified:false,

  statutoryComplianceCertified:false,

  persisted:false,

  settlementApprovalAuthorized:false,

  settlementPaymentAuthorized:false,

  settlementReceivableCollectionAuthorized:false,

  accountingPostingAuthorized:false,

  financialActivation:false

 };

}
