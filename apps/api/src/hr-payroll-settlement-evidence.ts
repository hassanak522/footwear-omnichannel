import {
 loadHistoricalSettlementEvidence
} from './hr-payroll-settlement-history';

import {
 ConflictException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

function nonnegative(
 value:unknown,
 label:string
):bigint{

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
   'Invalid settlement financial evidence: '+label
  );
 }

 if(result<0n){
  throw new ConflictException(
   'Negative settlement financial evidence: '+label
  );
 }

 return result;

}

export async function loadSettlementFinancialEvidence(
 tx:Tx,
 settlementCaseId:string
){

 const settlementCase=
  await tx.hrPayrollSettlementCase.findUnique({
   where:{id:settlementCaseId}
  });

 if(!settlementCase){
  throw new NotFoundException(
   'Settlement case not found'
  );
 }

 if(settlementCase.effectiveDate.getTime()>Date.now()){
  throw new ConflictException(
   'Settlement effective date has not arrived'
  );
 }

 const employeeId=settlementCase.employeeId;

 // --------------------------------------------------
 // Effective independently approved settlement policy
 // --------------------------------------------------

 const policy=
  await tx.hrPayrollSettlementPolicy.findFirst({
   where:{
    effectiveFrom:{
     lte:settlementCase.effectiveDate
    },
    decision:{
     is:{
      decision:'APPROVED'
     }
    }
   },
   include:{
    decision:true
   },
   orderBy:[
    {effectiveFrom:'desc'},
    {version:'desc'}
   ]
  });

 // --------------------------------------------------
 // Existing authorized salary obligations
 // --------------------------------------------------

 const salaryRows=await tx.$queryRaw<any[]>`
  SELECT
   s.*,
   p."year",
   p."month",
   p."startsOn",
   p."endsOn"

  FROM "HrPayrollSalaryLiabilityView" s

  JOIN "HrPayrollPeriod" p
   ON p."id"=s."periodId"

  WHERE s."employeeId"=${employeeId}::uuid

  ORDER BY p."year",p."month",s."payrollEmployeeId"
  LIMIT 1201
 `;

 if(salaryRows.length>1200){
  throw new ConflictException(
   'Employee salary history exceeds reconciliation capacity'
  );
 }

 let salaryAuthorizedPaisa=0n;
 let salaryPaidPaisa=0n;
 let salaryOutstandingPaisa=0n;

 const salaryPeriods=new Set<string>();

 const salaryEvidence=salaryRows.map(row=>{

  if(row.currency!=='PKR'){
   throw new ConflictException(
    'Unsupported salary liability currency'
   );
  }

  const authorized=nonnegative(
   row.authorizedPaisa,'authorized salary'
  );

  const paid=nonnegative(
   row.paidPaisa,'paid salary'
  );

  const outstanding=nonnegative(
   row.outstandingPaisa,'outstanding salary'
  );

  if(authorized!==paid+outstanding){
   throw new ConflictException(
    'Salary liability does not reconcile'
   );
  }

  if(salaryPeriods.has(row.periodId)){
   throw new ConflictException(
    'Duplicate authorized employee payroll period'
   );
  }

  salaryPeriods.add(row.periodId);

  salaryAuthorizedPaisa+=authorized;
  salaryPaidPaisa+=paid;
  salaryOutstandingPaisa+=outstanding;

  return {
   ...row,
   authorizedPaisa:authorized.toString(),
   paidPaisa:paid.toString(),
   outstandingPaisa:outstanding.toString(),
   alreadyRecognized:true,
   eligibleForAutomaticSettlementExpense:false
  };

 });

 // --------------------------------------------------
 // Actual funded employee loans and salary advances
 // --------------------------------------------------

 const creditRows=await tx.$queryRaw<any[]>`
  SELECT *
  FROM "HrPayrollCreditBalanceView"
  WHERE "employeeId"=${employeeId}::uuid
  ORDER BY "agreementId"
  LIMIT 501
 `;

 if(creditRows.length>500){
  throw new ConflictException(
   'Employee credit history exceeds reconciliation capacity'
  );
 }

 let fundedCreditPaisa=0n;
 let recoveredCreditPaisa=0n;
 let outstandingLoanPaisa=0n;
 let outstandingAdvancePaisa=0n;

 const creditEvidence=creditRows.map(row=>{

  if(!['LOAN','SALARY_ADVANCE'].includes(row.kind)){
   throw new ConflictException(
    'Unsupported employee credit classification'
   );
  }

  const requested=nonnegative(
   row.requestedPrincipalPaisa,'requested credit'
  );

  const funded=nonnegative(
   row.disbursedPaisa,'funded credit'
  );

  const recovered=nonnegative(
   row.recoveredPaisa,'recovered credit'
  );

  const outstanding=nonnegative(
   row.outstandingPaisa,'outstanding credit'
  );

  if(funded!==0n&&funded!==requested){
   throw new ConflictException(
    'Credit principal and funding mismatch'
   );
  }

  if(funded!==recovered+outstanding){
   throw new ConflictException(
    'Employee credit balance does not reconcile'
   );
  }

  fundedCreditPaisa+=funded;
  recoveredCreditPaisa+=recovered;

  if(row.kind==='LOAN'){
   outstandingLoanPaisa+=outstanding;
  }else{
   outstandingAdvancePaisa+=outstanding;
  }

  return {
   ...row,
   requestedPrincipalPaisa:requested.toString(),
   disbursedPaisa:funded.toString(),
   recoveredPaisa:recovered.toString(),
   outstandingPaisa:outstanding.toString(),
   funded:funded>0n,
   recoveryExecutionAuthorized:false
  };

 });

 // --------------------------------------------------
 // Existing statutory payroll liabilities
 // --------------------------------------------------

 const statutoryRows=await tx.$queryRaw<any[]>`
  SELECT *
  FROM "HrPayrollStatutoryBalanceView"
  WHERE "employeeId"=${employeeId}::uuid
  ORDER BY "periodId","category","liabilityId"
  LIMIT 5001
 `;

 if(statutoryRows.length>5000){
  throw new ConflictException(
   'Statutory evidence exceeds reconciliation capacity'
  );
 }

 let statutoryRecognizedPaisa=0n;
 let statutoryRemittedPaisa=0n;
 let statutoryOutstandingPaisa=0n;

 const statutoryEvidence=statutoryRows.map(row=>{

  if(row.currency!=='PKR'){
   throw new ConflictException(
    'Unsupported statutory liability currency'
   );
  }

  const recognized=nonnegative(
   row.recognizedPaisa,'recognized statutory liability'
  );

  const remitted=nonnegative(
   row.remittedPaisa,'statutory remittance'
  );

  const outstanding=nonnegative(
   row.outstandingPaisa,'statutory outstanding'
  );

  if(recognized!==remitted+outstanding){
   throw new ConflictException(
    'Statutory liability does not reconcile'
   );
  }

  statutoryRecognizedPaisa+=recognized;
  statutoryRemittedPaisa+=remitted;
  statutoryOutstandingPaisa+=outstanding;

  return {
   ...row,
   recognizedPaisa:recognized.toString(),
   remittedPaisa:remitted.toString(),
   outstandingPaisa:outstanding.toString(),
   alreadyRecognized:true
  };

 });

 // --------------------------------------------------
 // Previously approved settlement obligations
 // --------------------------------------------------

 const existingSettlements=await tx.$queryRaw<any[]>`
  SELECT *
  FROM "HrPayrollSettlementBalanceView"
  WHERE "employeeId"=${employeeId}::uuid
  ORDER BY "settlementCaseId"
  LIMIT 101
 `;

 if(existingSettlements.length>100){
  throw new ConflictException(
   'Settlement history exceeds reconciliation capacity'
  );
 }

 const alreadyApproved=existingSettlements.some(
  row=>row.settlementCaseId===settlementCaseId
 );

 const outstandingCreditPaisa=
  outstandingLoanPaisa+outstandingAdvancePaisa;

 if(
  fundedCreditPaisa!==
  recoveredCreditPaisa+outstandingCreditPaisa
 ){
  throw new ConflictException(
   'Consolidated employee credit reconciliation failed'
  );
 }

 const blockers:string[]=[];

 if(!policy){
  blockers.push('EFFECTIVE_APPROVED_POLICY_REQUIRED');
 }

 if(alreadyApproved){
  blockers.push('SETTLEMENT_ALREADY_APPROVED');
 }

 blockers.push(
  'AUTHORITATIVE_UNRECOGNIZED_SALARY_CALCULATION_REQUIRED',
  'LEAVE_AND_SERVICE_ENTITLEMENT_CALCULATION_REQUIRED',
  'SETTLEMENT_TAX_RECONCILIATION_REQUIRED',
  'SETTLEMENT_ACCOUNTING_INTEGRATION_REQUIRED'
 );

 return {

  settlementCaseId,
  employeeId,

  effectiveDate:
   settlementCase.effectiveDate.toISOString(),

  currency:'PKR',

  policy,

  salary:{
   authorizedPaisa:salaryAuthorizedPaisa.toString(),
   paidPaisa:salaryPaidPaisa.toString(),
   outstandingPaisa:salaryOutstandingPaisa.toString(),
   recognizedPeriods:salaryPeriods.size,
   evidence:salaryEvidence,
   automaticExpenseRecognition:false
  },

  employeeCredit:{
   fundedPaisa:fundedCreditPaisa.toString(),
   recoveredPaisa:recoveredCreditPaisa.toString(),
   outstandingLoanPaisa:outstandingLoanPaisa.toString(),
   outstandingAdvancePaisa:
    outstandingAdvancePaisa.toString(),
   outstandingPaisa:outstandingCreditPaisa.toString(),
   policyPermitsRecovery:
    policy?.creditRecoveryEnabled===true,
   evidence:creditEvidence,
   recoveryExecutionAuthorized:false
  },

  statutory:{
   recognizedPaisa:statutoryRecognizedPaisa.toString(),
   remittedPaisa:statutoryRemittedPaisa.toString(),
   outstandingPaisa:statutoryOutstandingPaisa.toString(),
   evidence:statutoryEvidence,
   statutoryComplianceCertified:false
  },

  existingSettlements,
  alreadyApproved,

  blockers,

  historicalEvidence:
   await loadHistoricalSettlementEvidence(
    tx,
    employeeId,
    settlementCase.effectiveDate
   ),

  evidenceScope:'CURRENT_AND_HISTORICAL_RECORDED_FINANCIAL_BALANCES',

  historicalEffectiveDateBalanceCertified:false,

  existingFinancialBalancesReconciled:true,

  entitlementVerified:false,

  settlementApprovalAuthorized:false,

  settlementPaymentAuthorized:false,

  settlementReceivableCollectionAuthorized:false,

  accountingPostingAuthorized:false,

  financialActivation:false

 };

}
