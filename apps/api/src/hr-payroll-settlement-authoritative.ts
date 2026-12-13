import {
 loadSettlementEmploymentEvidence
} from './hr-payroll-settlement-employment-evidence';

import {
 ConflictException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

function dateOnly(
 value:unknown,
 label:string
):Date{

 if(
  typeof value!=='string'||
  !/^\d{4}-\d{2}-\d{2}$/.test(value)
 ){
  throw new ConflictException(
   'Invalid settlement date: '+label
  );
 }

 const date=new Date(value+'T00:00:00.000Z');

 if(
  !Number.isFinite(date.getTime())||
  date.toISOString().slice(0,10)!==value
 ){
  throw new ConflictException(
   'Invalid settlement date: '+label
  );
 }

 return date;

}

function money(value:unknown):bigint{

 if(typeof value==='bigint'){
  return value;
 }

 if(
  typeof value==='string'&&
  /^[0-9]{1,20}$/.test(value)
 ){
  return BigInt(value);
 }

 if(
  value instanceof Prisma.Decimal&&
  value.isInteger()
 ){
  return BigInt(value.toFixed(0));
 }

 throw new ConflictException(
  'Invalid compensation monetary evidence'
 );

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

export async function reconcileAuthoritativeSettlementEvidence(
 tx:Tx,
 verificationId:string
){

 const verification=
  await tx.hrPayrollSettlementVerification.findUnique({
   where:{id:verificationId},
   include:{settlementCase:true}
  });

 if(!verification){
  throw new NotFoundException(
   'Settlement verification not found'
  );
 }

 const snapshot=verification.calculationSnapshot as any;

 const settlementCase=verification.settlementCase;

 const employee=await tx.hrEmployee.findUnique({
  where:{id:settlementCase.employeeId},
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

 if(snapshot.employeeId!==employee.id){
  throw new ConflictException(
   'Settlement employee evidence mismatch'
  );
 }

 const effectiveDate=dateOnly(
  snapshot.effectiveDate,
  'effective date'
 );

 const lastWorkingDate=dateOnly(
  snapshot.documentedLastWorkingDate,
  'last working date'
 );

 const blockers:string[]=[];

 const effectiveDateMatched=
  effectiveDate.toISOString().slice(0,10)===
  settlementCase.effectiveDate.toISOString().slice(0,10);

 const employmentDatesConsistent=
  effectiveDateMatched&&
  lastWorkingDate.getTime()>=
   employee.joiningDate.getTime()&&
  lastWorkingDate.getTime()<=
   effectiveDate.getTime();

 if(!employmentDatesConsistent){
  blockers.push(
   'EMPLOYMENT_DATE_RECONCILIATION_REQUIRED'
  );
 }

 // Resolve the recorded salary structure applicable
 // on the documented last working date.

 const structures=await tx.$queryRaw<any[]>`
  SELECT

   s."id",

   s."employeeId",

   s."effectiveFrom",

   s."currency",

   s."basicPaisa",

   s."createdAt",

   COALESCE((
    SELECT SUM(c."amountPaisa")
    FROM "HrSalaryComponent" c
    WHERE c."structureId"=s."id"
   ),0) AS "componentPaisa"

  FROM "HrSalaryStructure" s

  WHERE s."employeeId"=${employee.id}::uuid

  AND s."effectiveFrom"<=
   ${lastWorkingDate.toISOString().slice(0,10)}::date

  ORDER BY s."effectiveFrom" DESC

  LIMIT 2
 `;

 const structure=structures[0];

 let compensationMatched=false;

 let basic=0n;

 let recurring=0n;

 let expectedBase=0n;

 const documentedBase=money(
  snapshot.salaryBasePaisa
 );

 if(!structure){

  blockers.push(
   'EFFECTIVE_SALARY_STRUCTURE_REQUIRED'
  );

 }else{

  basic=money(structure.basicPaisa);

  const components=money(
   structure.componentPaisa
  );

  if(
   basic<=0n||
   components<0n||
   structure.currency!=='PKR'
  ){
   throw new ConflictException(
    'Invalid recorded compensation structure'
   );
  }

  recurring=basic+components;

  if(snapshot.salaryBasis==='BASIC'){

   expectedBase=basic;

  }else if(snapshot.salaryBasis==='RECURRING'){

   expectedBase=recurring;

  }else{

   throw new ConflictException(
    'Unsupported settlement compensation basis'
   );

  }

  compensationMatched=
   expectedBase===documentedBase;

  if(!compensationMatched){
   blockers.push(
    'DOCUMENTED_COMPENSATION_BASE_MISMATCH'
   );
  }

 }

 // Detect compensation changes inside the proposed
 // unpaid salary interval. A single salary base must
 // not silently cover multiple salary structures.

 let salaryIntervalConsistent=true;

 let intervalStructures:any[]=[];

 if(Number(snapshot.unpaidSalaryDays)>0){

  const salaryFrom=dateOnly(
   snapshot.unpaidSalaryFrom,
   'unpaid salary start'
  );

  const salaryTo=dateOnly(
   snapshot.unpaidSalaryTo,
   'unpaid salary end'
  );

  if(
   salaryFrom.getTime()>salaryTo.getTime()||
   salaryFrom.getTime()<
    employee.joiningDate.getTime()||
   salaryTo.getTime()>lastWorkingDate.getTime()
  ){
   salaryIntervalConsistent=false;
  }

  intervalStructures=await tx.$queryRaw<any[]>`
   SELECT

    s."id",

    s."effectiveFrom",

    s."basicPaisa",

    s."currency"

   FROM "HrSalaryStructure" s

   WHERE s."employeeId"=${employee.id}::uuid

   AND (

    s."id"=(

     SELECT earlier."id"

     FROM "HrSalaryStructure" earlier

     WHERE earlier."employeeId"=${employee.id}::uuid

     AND earlier."effectiveFrom"<=
      ${salaryFrom.toISOString().slice(0,10)}::date

     ORDER BY earlier."effectiveFrom" DESC

     LIMIT 1

    )

    OR (

     s."effectiveFrom">
      ${salaryFrom.toISOString().slice(0,10)}::date

     AND s."effectiveFrom"<=
      ${salaryTo.toISOString().slice(0,10)}::date

    )

   )

   ORDER BY s."effectiveFrom"

   LIMIT 101
  `;

  if(
   intervalStructures.length!==1||
   intervalStructures[0]?.id!==structure?.id
  ){
   salaryIntervalConsistent=false;
  }

  if(!salaryIntervalConsistent){
   blockers.push(
    'UNPAID_SALARY_STRUCTURE_RECONCILIATION_REQUIRED'
   );
  }

 }

 // Service duration is reconciled against recorded
 // joining date, but the last working date remains
 // documentary evidence until separately certified.

 const serviceMonths=completedMonths(
  employee.joiningDate,
  lastWorkingDate
 );

 const serviceYears=Math.floor(
  serviceMonths/12
 );

 const serviceDurationMatched=
  employmentDatesConsistent&&
  serviceMonths===snapshot.completedServiceMonths&&
  serviceYears===snapshot.completedServiceYears;

 if(!serviceDurationMatched){
  blockers.push(
   'SERVICE_DURATION_RECONCILIATION_REQUIRED'
  );
 }

 const employmentEvidence=
  await loadSettlementEmploymentEvidence(
   tx,
   verificationId
  );

 blockers.push(
  ...employmentEvidence.blockers
 );

 const compensationEvidenceReconciled=
  compensationMatched&&
  salaryIntervalConsistent;

 return {

  verificationId,

  settlementCaseId:settlementCase.id,

  employeeId:employee.id,

  currency:'PKR',

  employment:{

   currentEmployeeStatus:employee.status,

   joiningDate:
    employee.joiningDate.toISOString().slice(0,10),

   documentedLastWorkingDate:
    lastWorkingDate.toISOString().slice(0,10),

   effectiveDate:
    effectiveDate.toISOString().slice(0,10),

   effectiveDateMatched,

   employmentDatesConsistent,

   completedServiceMonths:serviceMonths,

   completedServiceYears:serviceYears,

   serviceDurationMatched,

   lastWorkingDateCertified:false

  },

  compensation:{

   structureId:structure?.id??null,

   effectiveFrom:structure?.effectiveFrom??null,

   structureRecordedAt:structure?.createdAt??null,

   salaryBasis:snapshot.salaryBasis,

   recordedBasicPaisa:basic.toString(),

   recordedRecurringPaisa:recurring.toString(),

   documentedBasePaisa:documentedBase.toString(),

   expectedBasePaisa:expectedBase.toString(),

   compensationMatched,

   salaryIntervalConsistent,

   intervalStructures,

   compensationEvidenceReconciled

  },

  employmentEvidence,

  blockers,

  recordedEvidenceReconciled:
   compensationEvidenceReconciled&&
   serviceDurationMatched&&
   employmentEvidence.recordedEvidenceReconciled,

  attendanceEntitlementCertified:false,

  leaveEntitlementCertified:false,

  gratuityEntitlementCertified:false,

  noticeEntitlementCertified:false,

  commissionEntitlementCertified:false,

  bonusEntitlementCertified:false,

  statutoryComplianceCertified:false,

  entitlementVerified:false,

  financialApprovalAuthorized:false,

  financialActivation:false

 };

}
