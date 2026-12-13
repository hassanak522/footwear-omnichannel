import {
 ConflictException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

function integer(value:unknown):number{

 const result=Number(value);

 if(!Number.isSafeInteger(result)){
  throw new ConflictException(
   'Invalid employment entitlement quantity'
  );
 }

 return result;

}

function dateOnly(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^\d{4}-\d{2}-\d{2}$/.test(value)
 ){
  throw new ConflictException(
   'Invalid employment evidence date'
  );
 }

 const parsed=new Date(value+'T00:00:00.000Z');

 if(
  !Number.isFinite(parsed.getTime())||
  parsed.toISOString().slice(0,10)!==value
 ){
  throw new ConflictException(
   'Invalid employment evidence date'
  );
 }

 return value;

}

export async function loadSettlementEmploymentEvidence(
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

 const settlementCase=verification.settlementCase;

 const employeeId=settlementCase.employeeId;

 const snapshot=verification.calculationSnapshot as any;

 const lastWorkingDate=dateOnly(
  snapshot.documentedLastWorkingDate
 );

 const effectiveDate=
  settlementCase.effectiveDate
   .toISOString().slice(0,10);

 const blockers:string[]=[];

 // =================================================
 // Employment closure evidence
 // =================================================

 const employmentChange=
  await tx.hrEmploymentChange.findUnique({
   where:{
    id:settlementCase.employmentChangeId
   }
  });

 if(
  !employmentChange||
  employmentChange.employeeId!==employeeId
 ){
  throw new ConflictException(
   'Settlement employment change evidence mismatch'
  );
 }

 const closureEvidence={

  employmentChangeId:employmentChange.id,

  changeType:employmentChange.changeType,

  employeeId,

  recordedById:employmentChange.actorId,

  recordedAt:employmentChange.createdAt,

  before:employmentChange.before,

  after:employmentChange.after,

  effectiveDate,

  documentedLastWorkingDate:lastWorkingDate,

  employmentChangeLinked:true,

  lastWorkingDateCertified:false

 };

 blockers.push(
  'INDEPENDENT_LAST_WORKING_DATE_CERTIFICATION_REQUIRED'
 );

 // =================================================
 // Attendance evidence
 // =================================================

 const requestedSalaryDays=integer(
  snapshot.unpaidSalaryDays??0
 );

 if(
  requestedSalaryDays<0||
  requestedSalaryDays>31
 ){
  throw new ConflictException(
   'Invalid unpaid salary days'
  );
 }

 let attendanceRows:any[]=[];

 let reviewedDays=0;

 let approvedResolutionDays=0;

 let unresolvedDays=0;

 let ambiguousDays=0;

 let salaryAttendanceCoverage=true;

 let duplicateRosterDays=0;

 let positiveAttendanceDays=0;

 let zeroAttendanceDays=0;

 let invalidAttendanceDays=0;

 let recordedAttendanceCapacity=0;

 if(requestedSalaryDays>0){

  const from=dateOnly(
   snapshot.unpaidSalaryFrom
  );

  const to=dateOnly(
   snapshot.unpaidSalaryTo
  );

  if(from>to||to>lastWorkingDate){
   throw new ConflictException(
    'Invalid unpaid salary attendance interval'
   );
  }

  const intervalDays=

   Math.floor(

    (
     new Date(to+'T00:00:00.000Z').getTime()-
     new Date(from+'T00:00:00.000Z').getTime()
    )/86400000

   )+1;

  if(
   !Number.isSafeInteger(intervalDays)||
   intervalDays<1||
   intervalDays>31||
   requestedSalaryDays>intervalDays
  ){
   throw new ConflictException(
    'Claimed unpaid salary days exceed the recorded salary interval'
   );
  }

  attendanceRows=await tx.$queryRaw<any[]>`

   SELECT

    r."id" AS "rosterId",

    r."workDate",

    r."locationId",

    a."id" AS "reviewId",

    a."workedMinutes",

    a."approvedOvertimeMinutes",

    a."reviewedById",

    a."createdAt" AS "reviewedAt",

    COALESCE(x."approvedCount",0)
     AS "approvedResolutionCount",

    x."approvedResolutions"

   FROM "HrWorkRoster" r

   LEFT JOIN "HrAttendanceReview" a
    ON a."rosterId"=r."id"

   LEFT JOIN LATERAL (

    SELECT

     COUNT(*) AS "approvedCount",

     jsonb_agg(

      jsonb_build_object(

       'resolutionId',s."id",

       'outcome',s."outcome",

       'workedMinutes',s."workedMinutes",

       'leaveApplicationId',
        s."leaveApplicationId",

       'approvedById',d."decidedById",

       'approvedAt',d."createdAt"

      )

      ORDER BY d."createdAt",d."id"

     ) AS "approvedResolutions"

    FROM "HrAttendanceResolution" s

    JOIN "HrAttendanceResolutionDecision" d
     ON d."resolutionId"=s."id"

    WHERE s."rosterId"=r."id"

    AND d."decision"='APPROVED'

   ) x ON TRUE

   WHERE r."employeeId"=${employeeId}::uuid

   AND r."workDate">=${from}::date

   AND r."workDate"<=${to}::date

   ORDER BY r."workDate"

   LIMIT 367

  `;

  if(attendanceRows.length>366){
   throw new ConflictException(
    'Attendance evidence capacity exceeded'
   );
  }

  const observedDates=new Set<string>();

  for(const row of attendanceRows){

   const workDate=
    row.workDate instanceof Date
     ?row.workDate.toISOString().slice(0,10)
     :String(row.workDate).slice(0,10);

   if(
    workDate<from||
    workDate>to||
    !/^\d{4}-\d{2}-\d{2}$/.test(workDate)
   ){
    throw new ConflictException(
     'Attendance evidence outside settlement salary interval'
    );
   }

   if(observedDates.has(workDate)){
    duplicateRosterDays++;
   }

   observedDates.add(workDate);

   const resolutionCount=integer(
    row.approvedResolutionCount
   );

   if(
    resolutionCount<=1&&
    !(resolutionCount===1&&row.reviewId)
   ){

    let minutes:unknown=null;

    if(resolutionCount===1){

     const resolutions=row.approvedResolutions;

     if(
      !Array.isArray(resolutions)||
      resolutions.length!==1
     ){
      throw new ConflictException(
       'Invalid approved attendance resolution evidence'
      );
     }

     minutes=resolutions[0].workedMinutes;

    }else if(row.reviewId){

     minutes=row.workedMinutes;

    }

    if(minutes===null||minutes===undefined){

     invalidAttendanceDays++;

    }else{

     const worked=Number(minutes);

     if(
      !Number.isSafeInteger(worked)||
      worked<0||
      worked>1440
     ){

      invalidAttendanceDays++;

     }else if(worked>0){

      positiveAttendanceDays++;

     }else{

      zeroAttendanceDays++;

     }

    }

   }

   const approved=integer(
    row.approvedResolutionCount
   );

   if(
    approved>1||
    (approved>0&&row.reviewId)
   ){

    ambiguousDays++;

   }else if(approved===1){

    approvedResolutionDays++;

   }else if(row.reviewId){

    reviewedDays++;

   }else{

    unresolvedDays++;

   }

  }

  recordedAttendanceCapacity=
   positiveAttendanceDays+
   zeroAttendanceDays;

  salaryAttendanceCoverage=

   attendanceRows.length>0&&

   unresolvedDays===0&&

   ambiguousDays===0&&

   duplicateRosterDays===0&&

   invalidAttendanceDays===0&&

   requestedSalaryDays<=recordedAttendanceCapacity;

  if(duplicateRosterDays>0){

   blockers.push(
    'DUPLICATE_SETTLEMENT_ATTENDANCE_DATES'
   );

  }

  if(invalidAttendanceDays>0){

   blockers.push(
    'INVALID_SETTLEMENT_ATTENDANCE_MINUTES'
   );

  }

  if(requestedSalaryDays>recordedAttendanceCapacity){

   blockers.push(
    'SALARY_CLAIM_EXCEEDS_RECORDED_ATTENDANCE_CAPACITY'
   );

  }

  if(!salaryAttendanceCoverage){

   blockers.push(
    'UNPAID_SALARY_ATTENDANCE_RECONCILIATION_REQUIRED'
   );

  }

  // Reviewed attendance establishes recorded evidence,
  // not automatically the number of payable salary days.

  blockers.push(
   'PAYABLE_SALARY_DAY_CERTIFICATION_REQUIRED'
  );

 }

 // =================================================
 // Leave entitlement and approved consumption
 // =================================================

 const settlementYear=Number(
  effectiveDate.slice(0,4)
 );

 const yearStart=
  settlementYear.toString()+'-01-01';

 const yearEnd=
  settlementYear.toString()+'-12-31';

 const requestedLeaveDays=integer(
  snapshot.eligibleLeaveDays??0
 );

 if(
  requestedLeaveDays<0||
  requestedLeaveDays>365
 ){
  throw new ConflictException(
   'Invalid requested leave encashment days'
  );
 }

 const leaveRows=await tx.$queryRaw<any[]>`

  SELECT

   e."id" AS "entitlementId",

   e."leaveTypeId",

   t."code",

   t."name",

   t."paid",

   e."year",

   e."days" AS "originalDays",

   COALESCE(
    revision."replacementDays",
    e."days"
   ) AS "currentEntitlementDays",

   revision."id" AS "latestRevisionId",

   revision."createdAt" AS "latestRevisionAt",

   COALESCE(usage."consumedDays",0)
    AS "approvedConsumedDays",

   COALESCE(usage."crossYearCount",0)
    AS "crossYearApplicationCount",

   COALESCE(usage."futureCount",0)
    AS "futureApprovedApplicationCount",

   COALESCE(usage."crossCutoffCount",0)
    AS "crossCutoffApplicationCount"

  FROM "HrLeaveEntitlement" e

  JOIN "HrLeaveType" t
   ON t."id"=e."leaveTypeId"

  LEFT JOIN LATERAL (

   SELECT

    v."id",

    v."replacementDays",

    v."createdAt"

   FROM "HrLeaveEntitlementRevision" v

   WHERE v."entitlementId"=e."id"

   ORDER BY v."createdAt" DESC,v."id" DESC

   LIMIT 1

  ) revision ON TRUE

  LEFT JOIN LATERAL (

   SELECT

    SUM(a."days") FILTER (

     WHERE a."startDate">=${yearStart}::date

     AND a."endDate"<=${effectiveDate}::date

    ) AS "consumedDays",

    COUNT(*) FILTER (

     WHERE a."startDate"<${yearStart}::date

     OR a."endDate">${yearEnd}::date

    ) AS "crossYearCount",

    COUNT(*) FILTER (

     WHERE a."startDate">${effectiveDate}::date

    ) AS "futureCount",

    COUNT(*) FILTER (

     WHERE a."startDate"<=${effectiveDate}::date

     AND a."endDate">${effectiveDate}::date

    ) AS "crossCutoffCount"

   FROM "HrLeaveApplication" a

   JOIN "HrLeaveDecision" d
    ON d."applicationId"=a."id"

   WHERE a."employeeId"=e."employeeId"

   AND a."leaveTypeId"=e."leaveTypeId"

   AND a."startDate"<=${yearEnd}::date

   AND a."endDate">=${yearStart}::date

   AND d."decision"='APPROVED'

   AND NOT EXISTS (

    SELECT 1

    FROM "HrLeaveCancellation" c

    JOIN "HrLeaveCancellationDecision" cd
     ON cd."cancellationId"=c."id"

    WHERE c."applicationId"=a."id"

    AND cd."decision"='APPROVED'

   )

  ) usage ON TRUE

  WHERE e."employeeId"=${employeeId}::uuid

  AND e."year"=${settlementYear}

  ORDER BY t."code"

  LIMIT 501

 `;

 if(leaveRows.length>500){
  throw new ConflictException(
   'Leave evidence capacity exceeded'
  );
 }

 let totalPaidLeaveAvailable=0;

 let leaveBalancesReconciled=true;

 let totalUnpaidLeaveAvailable=0;

 let duplicateLeaveCategories=0;

 const observedLeaveCategories=new Set<string>();

 const leaveBalances=leaveRows.map(row=>{

  const categoryId=String(row.leaveTypeId);

  if(observedLeaveCategories.has(categoryId)){

   duplicateLeaveCategories++;

   leaveBalancesReconciled=false;

  }

  observedLeaveCategories.add(categoryId);

  const entitlement=integer(
   row.currentEntitlementDays
  );

  const consumed=integer(
   row.approvedConsumedDays
  );

  const crossYear=integer(
   row.crossYearApplicationCount
  );

  const future=integer(
   row.futureApprovedApplicationCount
  );

  const crossCutoff=integer(
   row.crossCutoffApplicationCount
  );

  const available=entitlement-consumed;

  const reconciled=

   entitlement>=0&&

   consumed>=0&&

   available>=0&&

   crossYear===0&&

   future===0&&

   crossCutoff===0;

  if(!reconciled){
   leaveBalancesReconciled=false;
  }

  if(row.paid===true&&reconciled){

   totalPaidLeaveAvailable+=available;

  }else if(row.paid===false&&reconciled){

   totalUnpaidLeaveAvailable+=available;

  }

  return {

   entitlementId:row.entitlementId,

   leaveTypeId:row.leaveTypeId,

   code:row.code,

   name:row.name,

   paid:row.paid,

   originalDays:integer(row.originalDays),

   currentEntitlementDays:entitlement,

   approvedConsumedDays:consumed,

   availableDays:available,

   latestRevisionId:row.latestRevisionId,

   latestRevisionAt:row.latestRevisionAt,

   crossYearApplicationCount:crossYear,

   futureApprovedApplicationCount:future,

   crossCutoffApplicationCount:crossCutoff,

   reconciled,

   encashmentEligibilityCertified:false

  };

 });

 if(duplicateLeaveCategories>0){

  blockers.push(
   'DUPLICATE_SETTLEMENT_LEAVE_CATEGORIES'
  );

 }

 const leaveClaimWithinRecordedBalance=

  requestedLeaveDays===0||

  (

   leaveBalancesReconciled&&

   requestedLeaveDays<=totalPaidLeaveAvailable

  );

 if(!leaveClaimWithinRecordedBalance){

  blockers.push(
   'LEAVE_ENCASHMENT_EXCEEDS_RECONCILED_BALANCE'
  );

 }

 if(requestedLeaveDays>0){

  blockers.push(
   'LEAVE_CATEGORY_ENCASHMENT_POLICY_REQUIRED'
  );

  blockers.push(
   'HISTORICAL_LEAVE_BALANCE_CERTIFICATION_REQUIRED'
  );

 }

 return {

  verificationId,

  settlementCaseId:settlementCase.id,

  employeeId,

  employment:closureEvidence,

  attendance:{

   requestedSalaryDays,

   rosterCount:attendanceRows.length,

   reviewedDays,

   approvedResolutionDays,

   unresolvedDays,

   ambiguousDays,

   salaryAttendanceCoverage,

   recordedAttendanceCapacity,

   duplicateRosterDays,

   positiveAttendanceDays,

   zeroAttendanceDays,

   invalidAttendanceDays,

   rows:attendanceRows,

   payableSalaryDaysCertified:false

  },

  leave:{

   year:settlementYear,

   requestedLeaveDays,

   totalPaidLeaveAvailable,

   totalUnpaidLeaveAvailable,

   duplicateLeaveCategories,

   leaveBalancesReconciled,

   leaveClaimWithinRecordedBalance,

   balances:leaveBalances,

   evidenceScope:'CURRENT_RECORDED_LEAVE_BALANCES',

   historicalBalanceCertified:false,

   encashmentEligibilityCertified:false

  },

  recordedEvidenceReconciled:

   salaryAttendanceCoverage&&

   leaveClaimWithinRecordedBalance,

  blockers,

  entitlementVerified:false,

  financialApprovalAuthorized:false,

  financialActivation:false

 };

}
