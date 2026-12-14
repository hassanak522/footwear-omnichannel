import {
 ConflictException,
 ForbiddenException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

const REQUIREMENTS:Record<string,string>={
 LAST_WORKING_DATE_AUTHORITATIVE_CONFIRMATION:
  'LAST_WORKING_DATE',

 PAYABLE_ATTENDANCE_DAY_ENTITLEMENT:
  'OUTSTANDING_SALARY',

 HISTORICAL_ELIGIBLE_LEAVE_BALANCE:
  'LEAVE_ENCASHMENT',

 STATUTORY_GRATUITY_APPLICABILITY:
  'GRATUITY',

 CONTRACTUAL_NOTICE_ENTITLEMENT:
  'NOTICE',

 APPROVED_UNRECOGNIZED_COMMISSION:
  'COMMISSION',

 APPROVED_UNPAID_BONUS:
  'BONUS',

 STATUTORY_TAX_RECONCILIATION:
  'INCOME_TAX'
};

const CATEGORY_CODES:Record<string,string[]>={
 LAST_WORKING_DATE:[],
 OUTSTANDING_SALARY:['OUTSTANDING_SALARY'],
 LEAVE_ENCASHMENT:['LEAVE_ENCASHMENT'],
 GRATUITY:['GRATUITY'],
 NOTICE:['NOTICE_PAY','NOTICE_RECOVERY'],
 COMMISSION:['COMMISSION'],
 BONUS:['BONUS'],
 INCOME_TAX:['INCOME_TAX']
};

function fail(message:string):never{

 throw new ConflictException(message);

}

function money(value:unknown):bigint{

 if(
  typeof value!=='string'&&
  typeof value!=='bigint'
 ){
  return fail('Invalid settlement monetary evidence');
 }

 const raw=String(value);

 if(!/^\d{1,19}$/.test(raw)){
  return fail('Invalid settlement monetary amount');
 }

 const result=BigInt(raw);

 if(result>BigInt('9223372036854775807')){
  return fail('Settlement amount exceeds capacity');
 }

 return result;

}

export async function reconcileDocumentaryApproval(
 tx:Tx,
 actorId:string,
 proposal:any,
 certification:any,
 policyReconciliation:any,
 authoritative:any
){

 if(
  authoritative.recordedEvidenceReconciled!==true||
  !Array.isArray(authoritative.recordedEvidenceBlockers)||
  authoritative.recordedEvidenceBlockers.length!==0
 ){
  return fail(
   'Documentary evidence cannot override recorded evidence failures'
  );
 }

 if(
  policyReconciliation.calculationIntegrityVerified!==true||
  policyReconciliation.policyApprovalVerified!==true||
  policyReconciliation.monetaryLinesReconciled!==true||
  policyReconciliation.proposalLinesReconciled!==true||
  policyReconciliation.policyAmountsReconciled!==true
 ){
  return fail(
   'Current settlement policy reconciliation required'
  );
 }

 if(
  !Array.isArray(policyReconciliation.outstandingEvidence)||
  !Array.isArray(policyReconciliation.reconciledLines)
 ){
  return fail(
   'Settlement entitlement requirements unavailable'
  );
 }

 const required=new Set<string>(
  Object.keys(CATEGORY_CODES)
 );

 for(
  const requirement
  of policyReconciliation.outstandingEvidence
 ){

  const category=REQUIREMENTS[String(requirement)];

  if(!category){
   return fail(
    'Unsupported entitlement requirement: '+requirement
   );
  }

  required.add(category);

 }

 required.add('LAST_WORKING_DATE');

 const expected=new Map<string,bigint>();

 for(const category of Object.keys(CATEGORY_CODES)){
  expected.set(category,BigInt(0));
 }

 for(const line of policyReconciliation.reconciledLines){

  const code=String(line.code??'');

  const amount=money(line.amountPaisa);

  for(
   const [category,codes]
   of Object.entries(CATEGORY_CODES)
  ){

   if(codes.includes(code)){

    const total=expected.get(category)!+amount;

    if(total>BigInt('9223372036854775807')){

     return fail(
      'Documentary entitlement total exceeds capacity'
     );

    }

    expected.set(category,total);

    if(amount>BigInt(0)){
     required.add(category);
    }

   }

  }

 }

 const rows=await tx.$queryRaw<any[]>`
  SELECT *
  FROM "HrPayrollDocumentaryEntitlementRegister"
  WHERE "proposalId"=${proposal.id}::uuid
    AND "calculationDigest"=
     ${certification.calculationDigest}
    AND "evidenceDigest"=
     ${certification.evidenceDigest}
    AND status='DOCUMENTARY_APPROVED'
  ORDER BY category,id
 `;

 const approved=new Map<string,any>();

 for(const row of rows){

  if(
   !Object.prototype.hasOwnProperty.call(
    CATEGORY_CODES,row.category
   )
  ){
   return fail(
    'Unsupported documentary category'
   );
  }

  if(approved.has(row.category)){
   return fail(
    'Duplicate current documentary approvals'
   );
  }

  if(
   !row.decisionId||
   !row.decidedById||
   row.preparedById===row.decidedById||
   row.preparedById===proposal.proposedById||
   row.decidedById===proposal.proposedById
  ){
   return fail(
    'Documentary actor independence not established'
   );
  }

  if(
   actorId===row.preparedById||
   actorId===row.decidedById
  ){
   throw new ForbiddenException(
    'Final approver must be independent of documentary actors'
   );
  }

  if(
   row.currency!=='PKR'||
   money(row.amountPaisa)!==
    expected.get(row.category)
  ){
   return fail(
    'Documentary amount mismatch: '+row.category
   );
  }

  if(
   !['CONFIRMED','NOT_APPLICABLE']
    .includes(row.determination)
  ){
   return fail(
    'Invalid documentary determination'
   );
  }

  if(
   row.determination==='NOT_APPLICABLE'&&
   money(row.amountPaisa)!==BigInt(0)
  ){
   return fail(
    'Non-applicable entitlement contains monetary amount'
   );
  }

  let assessment:any;

  try{

   assessment=JSON.parse(
    row.entitlementAssessment
   );

  }catch{

   return fail(
    'Structured documentary evidence unavailable'
   );

  }

  if(
   typeof assessment?.assessment!=='string'||
   assessment.assessment.trim().length<20
  ){
   return fail(
    'Documentary entitlement assessment incomplete'
   );
  }

  if(row.category==='LAST_WORKING_DATE'){

   if(
    row.determination!=='CONFIRMED'||
    assessment.lastWorkingDate!==
     authoritative.employment.documentedLastWorkingDate||
    assessment.lastWorkingDate>
     authoritative.employment.effectiveDate||
    assessment.lastWorkingDate<
     authoritative.employment.joiningDate
   ){
    return fail(
     'Documentary last working date mismatch'
    );
   }

  }

  const certificationCategory=
   row.category==='LAST_WORKING_DATE'
    ?'EMPLOYMENT'
    :row.category;

  const certifiedDetermination=
   certification.categoryEvidence
    ?.[certificationCategory]?.determination;

  if(
   !['CONFIRMED','NOT_APPLICABLE']
    .includes(certifiedDetermination)||
   certifiedDetermination!==row.determination
  ){

   return fail(
    'Documentary determination conflicts with certification: '+
    row.category
   );

  }

  approved.set(row.category,row);

 }

 const missing:string[]=[];

 const reconciled:any[]=[];

 for(const category of required){

  const row=approved.get(category);

  if(!row){

   missing.push(category);

   continue;

  }

  const expectedAmount=expected.get(category);

  if(expectedAmount===undefined){

   return fail(
    'Expected entitlement amount unavailable: '+category
   );

  }

  const determinationValid=

   row.determination==='CONFIRMED'||

   (
    row.determination==='NOT_APPLICABLE'&&
    expectedAmount===BigInt(0)&&
    category!=='LAST_WORKING_DATE'
   );

  if(!determinationValid){

   missing.push(category);

   continue;

  }

  reconciled.push({

   category,

   entitlementId:row.id,

   decisionId:row.decisionId,

   preparedById:row.preparedById,

   decidedById:row.decidedById,

   amountPaisa:
    money(row.amountPaisa).toString(),

   determination:row.determination,

   evidenceReference:row.evidenceReference

  });

 }

 return {

  proposalId:proposal.id,

  calculationDigest:
   certification.calculationDigest,

  evidenceDigest:
   certification.evidenceDigest,

  requiredCategories:
   Array.from(required),

  missingCategories:missing,

  reconciledDeterminations:reconciled,

  documentaryEvidenceComplete:
   missing.length===0,

  recordedEvidenceReconciled:true,

  finalApproverIndependent:true,

  recordedEmploymentPrecedenceVerified:true,

  recordedCompensationPrecedenceVerified:true,

  certificationDeterminationsMatched:true,

  authoritativePrecedenceVerified:false,

  financialApprovalAuthorized:false

 };

}
