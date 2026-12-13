import {
 reconcileAuthoritativeSettlementEvidence
} from './hr-payroll-settlement-authoritative';

import {
 BadRequestException,
 ConflictException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 settlementVerificationDetail
} from './hr-payroll-settlement-verification';

import {
 validatePayrollAccountMapping
} from './hr-payroll-accounting-mapping';

type Tx=Prisma.TransactionClient;

function identifier(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException('Invalid identifier');
 }

 return value.toLowerCase();

}

function monetary(value:unknown):bigint{

 if(typeof value==='bigint'){
  return value;
 }

 if(
  typeof value==='string'&&
  /^-?[0-9]{1,20}$/.test(value)
 ){
  return BigInt(value);
 }

 if(value instanceof Prisma.Decimal){

  if(!value.isInteger()){
   throw new ConflictException(
    'Non-integer monetary evidence'
   );
  }

  return BigInt(value.toFixed(0));

 }

 throw new ConflictException(
  'Invalid monetary evidence'
 );

}

export async function settlementFinancialReadiness(
 tx:Tx,
 rawVerificationId:string,
 rawLocationId:string
){

 const verificationId=identifier(rawVerificationId);
 const locationId=identifier(rawLocationId);

 const location=await tx.location.findUnique({
  where:{id:locationId},
  select:{id:true}
 });

 if(!location){
  throw new NotFoundException(
   'Accounting location not found'
  );
 }

 const detail=await settlementVerificationDetail(
  tx,
  verificationId
 );

 const verification=detail.verification;

 const snapshot=verification.calculationSnapshot as any;

 const blockers:string[]=[];

 const documentaryReviewed=
  verification.decision?.decision==='REVIEWED';

 if(!documentaryReviewed){
  blockers.push(
   'DOCUMENTARY_REVIEW_REQUIRED'
  );
 }

 if(!detail.digestValid){
  blockers.push(
   'CALCULATION_DIGEST_INVALID'
  );
 }

 if(detail.superseded){
  blockers.push(
   'VERIFICATION_SUPERSEDED'
  );
 }

 if(!detail.recalculationMatched){
  blockers.push(
   'CALCULATION_EVIDENCE_CHANGED'
  );
 }

 if(
  !snapshot||
  !Array.isArray(snapshot.lines)
 ){
  throw new ConflictException(
   'Settlement calculation lines unavailable'
  );
 }

 // Reconcile the immutable calculation snapshot.

 let gross=0n;
 let deductions=0n;
 let creditDeduction=0n;

 const lineCodes=new Set<string>();

 for(const line of snapshot.lines){

  const value=monetary(line.amountPaisa);

  if(value<=0n){
   throw new ConflictException(
    'Invalid settlement line amount'
   );
  }

  if(lineCodes.has(String(line.code))){
   throw new ConflictException(
    'Duplicate settlement calculation code'
   );
  }

  lineCodes.add(String(line.code));

  if(line.kind==='EARNING'){

   gross+=value;

  }else if(line.kind==='DEDUCTION'){

   deductions+=value;

   if(line.code==='CREDIT_RECOVERY'){
    creditDeduction+=value;
   }

  }else{

   throw new ConflictException(
    'Invalid settlement calculation line type'
   );

  }

 }

 const net=gross-deductions;

 const totalsReconciled=
  gross===verification.grossPaisa&&
  deductions===verification.deductionPaisa&&
  net===verification.netPaisa&&
  gross===monetary(snapshot.grossPaisa)&&
  deductions===monetary(snapshot.deductionPaisa)&&
  net===monetary(snapshot.netPaisa);

 if(!totalsReconciled){
  blockers.push(
   'SETTLEMENT_TOTALS_NOT_RECONCILED'
  );
 }

 // Identify an existing financial approval.

 const approved=await tx.$queryRaw<any[]>`
  SELECT
   a."id",
   a."proposalId",
   a."createdAt",
   p."netPaisa"
  FROM "HrPayrollSettlementApproval" a
  JOIN "HrPayrollSettlementProposal" p
   ON p."id"=a."proposalId"
  WHERE p."settlementCaseId"=
   ${verification.settlementCaseId}::uuid
  AND a."decision"='APPROVED'
  LIMIT 2
 `;

 if(approved.length>1){
  throw new ConflictException(
   'Multiple financial approvals detected'
  );
 }

 if(approved.length===1){
  blockers.push(
   'SETTLEMENT_ALREADY_FINANCIALLY_APPROVED'
  );
 }

 // Reconcile the latest credit allocation.

 const allocation=
  await tx.hrPayrollSettlementCreditAllocation.findFirst({
   where:{verificationId},
   orderBy:{version:'desc'},
   include:{decision:true}
  });

 let allocationReady=creditDeduction===0n;

 let allocated=0n;

 const creditEvidence:any[]=[];

 if(creditDeduction>0n){

  if(
   !allocation||
   allocation.decision?.decision!=='APPROVED'
  ){

   blockers.push(
    'APPROVED_CREDIT_ALLOCATION_REQUIRED'
   );

  }else{

   allocationReady=true;

   if(
    allocation.calculationDigest!==
     verification.calculationDigest||
    allocation.amountPaisa!==creditDeduction
   ){

    allocationReady=false;

    blockers.push(
     'CREDIT_ALLOCATION_DIGEST_OR_TOTAL_MISMATCH'
    );

   }

   const lines=allocation.allocations as any;

   if(
    !Array.isArray(lines)||
    lines.length<1||
    lines.length>500
   ){
    throw new ConflictException(
     'Invalid approved allocation lines'
    );
   }

   const seen=new Set<string>();

   const eligibleCredits=
    Array.isArray(snapshot.recoverableCredits)
     ?snapshot.recoverableCredits
     :[];

   for(const line of lines){

    const agreementId=identifier(line.agreementId);

    if(seen.has(agreementId)){
     throw new ConflictException(
      'Duplicate approved credit agreement'
     );
    }

    seen.add(agreementId);

    const amount=monetary(line.amountPaisa);

    if(amount<=0n){
     throw new ConflictException(
      'Invalid allocated credit amount'
     );
    }

    allocated+=amount;

    const eligible=eligibleCredits.find(
     (item:any)=>item.agreementId===agreementId
    );

    const rows=await tx.$queryRaw<any[]>`
     SELECT
      b."agreementId",
      b."employeeId",
      b."kind",
      b."outstandingPaisa",
      f."id" AS "disbursementId"
     FROM "HrPayrollCreditBalanceView" b
     JOIN "HrPayrollCreditDisbursement" f
      ON f."agreementId"=b."agreementId"
     WHERE b."agreementId"=${agreementId}::uuid
     LIMIT 2
    `;

    const current=rows[0];

    const currentOutstanding=
     current
      ?monetary(current.outstandingPaisa)
      :0n;

    const historicalMaximum=
     eligible
      ?monetary(eligible.maximumRecoveryPaisa)
      :0n;

    const ownershipMatched=
     rows.length===1&&
     current.employeeId===snapshot.employeeId;

    const disbursementMatched=
     Boolean(
      eligible&&
      current&&
      current.disbursementId===
       eligible.disbursementId
     );

    const valid=
     ownershipMatched&&
     disbursementMatched&&
     amount<=currentOutstanding&&
     amount<=historicalMaximum;

    if(!valid){
     allocationReady=false;
    }

    creditEvidence.push({

     agreementId,

     disbursementId:
      current?.disbursementId??null,

     allocatedPaisa:amount.toString(),

     currentOutstandingPaisa:
      currentOutstanding.toString(),

     historicalMaximumPaisa:
      historicalMaximum.toString(),

     ownershipMatched,

     disbursementMatched,

     allocationValid:valid

    });

   }

   if(allocated!==creditDeduction){
    allocationReady=false;
   }

   if(!allocationReady){
    blockers.push(
     'CREDIT_ALLOCATION_RECONCILIATION_REQUIRED'
    );
   }

  }

 }else if(allocation){

  allocationReady=false;

  blockers.push(
   'UNEXPECTED_CREDIT_ALLOCATION'
  );

 }

 // Determine prospective accounting mapping requirements.
 // These are readiness requirements, not journal entries.

 const roles=new Set<string>();

 if(gross>0n){
  roles.add('PAYROLL_SETTLEMENT_EXPENSE');
 }

 if(net>0n){
  roles.add('PAYROLL_SETTLEMENT_PAYABLE');
 }

 if(net<0n){
  roles.add('PAYROLL_SETTLEMENT_RECEIVABLE');
 }

 if(creditDeduction>0n){

  for(const row of snapshot.recoverableCredits??[]){

   if(row.kind==='LOAN'){
    roles.add('PAYROLL_LOAN_RECEIVABLE');
   }

   if(row.kind==='SALARY_ADVANCE'){
    roles.add('PAYROLL_ADVANCE_RECEIVABLE');
   }

  }

 }

 if(lineCodes.has('GRATUITY')){
  roles.add('PAYROLL_GRATUITY_EXPENSE');
 }

 if(lineCodes.has('LEAVE_ENCASHMENT')){
  roles.add('PAYROLL_LEAVE_ENCASHMENT_EXPENSE');
 }

 if(lineCodes.has('COMMISSION')){
  roles.add('PAYROLL_COMMISSION_EXPENSE');
 }

 if(lineCodes.has('INCOME_TAX')){
  roles.add('PAYROLL_INCOME_TAX_PAYABLE');
 }

 if(lineCodes.has('NOTICE_RECOVERY')){
  roles.add('PAYROLL_OTHER_DEDUCTION_PAYABLE');
 }

 let accountMap:Record<string,string>={};

 let accountMappingReady=false;

 let accountMappingError:string|null=null;

 if(roles.size>0){

  try{

   accountMap=validatePayrollAccountMapping(
    locationId,
    Array.from(roles)
   );

   accountMappingReady=true;

  }catch(error){

   accountMappingError=
    error instanceof Error
     ?error.message
     :'Accounting mapping unavailable';

  }

 }else{

  accountMappingError=
   'No monetary accounting event identified';

 }

 if(!accountMappingReady){
  blockers.push(
   'SETTLEMENT_ACCOUNT_MAPPING_REQUIRED'
  );
 }

 // Documentary review is not authoritative certification.

 const authoritativeEvidence=
  await reconcileAuthoritativeSettlementEvidence(
   tx,
   verificationId
  );

 blockers.push(
  ...authoritativeEvidence.blockers
 );

 const preparationReady=
  authoritativeEvidence.recordedEvidenceReconciled&&
  documentaryReviewed&&
  detail.digestValid&&
  !detail.superseded&&
  detail.recalculationMatched&&
  totalsReconciled&&
  allocationReady&&
  approved.length===0;

 const calculationBlockers=
  Array.isArray(snapshot.blockers)
   ?snapshot.blockers.filter(
     (value:unknown)=>typeof value==='string'
    )
   :[];

 blockers.push(
  'AUTHORITATIVE_ENTITLEMENT_CERTIFICATION_REQUIRED',
  'ACCOUNTING_LOCATION_VERIFICATION_REQUIRED',
  'FINANCIAL_PERIOD_VERIFICATION_REQUIRED',
  'SETTLEMENT_JOURNAL_INTEGRATION_REQUIRED',
  'FINANCIAL_ACTIVATION_REQUIRED'
 );

 return {

  verificationId,

  settlementCaseId:
   verification.settlementCaseId,

  employeeId:snapshot.employeeId,

  proposedAccountingLocationId:locationId,

  calculationDigest:
   verification.calculationDigest,

  currency:'PKR',

  documentaryReviewed,

  calculationDigestValid:detail.digestValid,

  calculationFresh:detail.recalculationMatched,

  superseded:detail.superseded,

  totalsReconciled,

  grossPaisa:gross.toString(),

  deductionPaisa:deductions.toString(),

  netPaisa:net.toString(),

  payablePaisa:
   (net>0n?net:0n).toString(),

  receivablePaisa:
   (net<0n?-net:0n).toString(),

  creditDeductionPaisa:
   creditDeduction.toString(),

  allocatedCreditPaisa:
   allocated.toString(),

  creditAllocationRequired:
   creditDeduction>0n,

  creditAllocationReady:allocationReady,

  allocationId:allocation?.id??null,

  allocationDecisionId:
   allocation?.decision?.id??null,

  creditEvidence,

  existingFinancialApproval:
   approved[0]??null,

  accounting:{
   requiredRoles:Array.from(roles),
   accountMap,
   accountMappingReady,
   accountMappingError,
   accountingLocationVerified:false,
   financialPeriodVerified:false,
   journalPrepared:false,
   postingAuthorized:false
  },

  authoritativeEvidence,

  preparationReady,

  calculationBlockers:calculationBlockers.filter(
   (value:string)=>
    !(
     value==='COMPENSATION_BASE_VERIFICATION_REQUIRED'&&
     authoritativeEvidence.compensation
      .compensationEvidenceReconciled
    )
  ),

  blockers:Array.from(new Set(blockers)),

  status:preparationReady
   ?'PREPARATION_RECONCILED'
   :'PREPARATION_INCOMPLETE',

  entitlementVerified:false,

  creditRecoveryExecuted:false,

  financialApprovalAuthorized:false,

  settlementPaymentAuthorized:false,

  settlementCollectionAuthorized:false,

  accountingPostingAuthorized:false,

  financialActivation:false

 };

}
