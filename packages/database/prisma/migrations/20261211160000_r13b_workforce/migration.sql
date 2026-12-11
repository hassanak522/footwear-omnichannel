BEGIN;

CREATE TABLE "HrWorkShift" (
 "id" UUID PRIMARY KEY,
 "locationId" UUID NOT NULL REFERENCES "Location"("id"),
 "name" TEXT NOT NULL,
 "startMinute" INTEGER NOT NULL CHECK ("startMinute" BETWEEN 0 AND 1439),
 "durationMinutes" INTEGER NOT NULL CHECK ("durationMinutes" BETWEEN 1 AND 1440),
 "breakMinutes" INTEGER NOT NULL CHECK ("breakMinutes" >= 0 AND "breakMinutes" < "durationMinutes"),
 "graceMinutes" INTEGER NOT NULL DEFAULT 0 CHECK ("graceMinutes" BETWEEN 0 AND 120),
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrWorkShift_locationId_name_key"
 ON "HrWorkShift"("locationId","name");

CREATE TABLE "HrWorkRoster" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id"),
 "locationId" UUID NOT NULL REFERENCES "Location"("id"),
 "shiftId" UUID NOT NULL REFERENCES "HrWorkShift"("id"),
 "workDate" DATE NOT NULL,
 "scheduledStart" TIMESTAMP(3) NOT NULL,
 "scheduledEnd" TIMESTAMP(3) NOT NULL,
 "breakMinutes" INTEGER NOT NULL CHECK ("breakMinutes" >= 0),
 "graceMinutes" INTEGER NOT NULL CHECK ("graceMinutes" BETWEEN 0 AND 120),
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK ("scheduledEnd" > "scheduledStart")
);

CREATE UNIQUE INDEX "HrWorkRoster_employeeId_workDate_key"
 ON "HrWorkRoster"("employeeId","workDate");

CREATE INDEX "HrWorkRoster_locationId_workDate_idx"
 ON "HrWorkRoster"("locationId","workDate");

CREATE TABLE "HrAttendancePunch" (
 "id" UUID PRIMARY KEY,
 "rosterId" UUID NOT NULL REFERENCES "HrWorkRoster"("id"),
 "kind" TEXT NOT NULL CHECK ("kind" IN ('IN','OUT')),
 "occurredAt" TIMESTAMP(3) NOT NULL,
 "recordedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrAttendancePunch_rosterId_kind_key"
 ON "HrAttendancePunch"("rosterId","kind");

CREATE TABLE "HrAttendanceReview" (
 "id" UUID PRIMARY KEY,
 "rosterId" UUID NOT NULL REFERENCES "HrWorkRoster"("id"),
 "checkIn" TIMESTAMP(3) NOT NULL,
 "checkOut" TIMESTAMP(3) NOT NULL,
 "workedMinutes" INTEGER NOT NULL CHECK ("workedMinutes" >= 0),
 "lateMinutes" INTEGER NOT NULL CHECK ("lateMinutes" >= 0),
 "earlyMinutes" INTEGER NOT NULL CHECK ("earlyMinutes" >= 0),
 "overtimeMinutes" INTEGER NOT NULL CHECK ("overtimeMinutes" >= 0),
 "approvedOvertimeMinutes" INTEGER NOT NULL,
 "reason" TEXT NOT NULL,
 "reviewedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK ("checkOut" > "checkIn"),
 CHECK ("approvedOvertimeMinutes" BETWEEN 0 AND "overtimeMinutes"),
 CHECK (length("reason") BETWEEN 5 AND 1000)
);

CREATE UNIQUE INDEX "HrAttendanceReview_rosterId_key"
 ON "HrAttendanceReview"("rosterId");

CREATE TABLE "HrWorkHoliday" (
 "id" UUID PRIMARY KEY,
 "locationId" UUID NOT NULL REFERENCES "Location"("id"),
 "workDate" DATE NOT NULL,
 "name" TEXT NOT NULL,
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrWorkHoliday_locationId_workDate_key"
 ON "HrWorkHoliday"("locationId","workDate");

CREATE TABLE "HrWorkPeriodLock" (
 "id" UUID PRIMARY KEY,
 "locationId" UUID NOT NULL REFERENCES "Location"("id"),
 "workDate" DATE NOT NULL,
 "reason" TEXT NOT NULL,
 "lockedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrWorkPeriodLock_locationId_workDate_key"
 ON "HrWorkPeriodLock"("locationId","workDate");

CREATE FUNCTION r13b_immutable_workforce()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Workforce history is immutable';
END;
$$;

CREATE TRIGGER r13b_shift_immutable
 BEFORE UPDATE OR DELETE ON "HrWorkShift"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

CREATE TRIGGER r13b_roster_immutable
 BEFORE UPDATE OR DELETE ON "HrWorkRoster"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

CREATE TRIGGER r13b_punch_immutable
 BEFORE UPDATE OR DELETE ON "HrAttendancePunch"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

CREATE TRIGGER r13b_review_immutable
 BEFORE UPDATE OR DELETE ON "HrAttendanceReview"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

CREATE TRIGGER r13b_holiday_immutable
 BEFORE UPDATE OR DELETE ON "HrWorkHoliday"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

CREATE TRIGGER r13b_lock_immutable
 BEFORE UPDATE OR DELETE ON "HrWorkPeriodLock"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

CREATE FUNCTION r13b_assert_open_day()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 workplace UUID;
 working_day DATE;
BEGIN
 IF TG_TABLE_NAME IN ('HrWorkRoster','HrWorkHoliday') THEN
  workplace := NEW."locationId";
  working_day := NEW."workDate";
 ELSE
  SELECT "locationId","workDate"
   INTO STRICT workplace,working_day
   FROM "HrWorkRoster"
   WHERE id=NEW."rosterId";
 END IF;

 PERFORM pg_advisory_xact_lock(
  hashtextextended(workplace::text || ':' || working_day::text,0)
 );

 IF EXISTS (
  SELECT 1 FROM "HrWorkPeriodLock"
  WHERE "locationId"=workplace AND "workDate"=working_day
 ) THEN
  RAISE EXCEPTION 'Attendance day is locked';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_roster_open_day
 BEFORE INSERT ON "HrWorkRoster"
 FOR EACH ROW EXECUTE FUNCTION r13b_assert_open_day();

CREATE TRIGGER r13b_punch_open_day
 BEFORE INSERT ON "HrAttendancePunch"
 FOR EACH ROW EXECUTE FUNCTION r13b_assert_open_day();

CREATE TRIGGER r13b_review_open_day
 BEFORE INSERT ON "HrAttendanceReview"
 FOR EACH ROW EXECUTE FUNCTION r13b_assert_open_day();

CREATE TRIGGER r13b_holiday_open_day
 BEFORE INSERT ON "HrWorkHoliday"
 FOR EACH ROW EXECUTE FUNCTION r13b_assert_open_day();

CREATE FUNCTION r13b_validate_day_lock()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(
  hashtextextended(NEW."locationId"::text || ':' || NEW."workDate"::text,0)
 );

 IF EXISTS (
  SELECT 1 FROM "HrWorkRoster" r
  WHERE r."locationId"=NEW."locationId"
    AND r."workDate"=NEW."workDate"
    AND NOT EXISTS (
     SELECT 1 FROM "HrAttendanceReview" a
     WHERE a."rosterId"=r.id
    )
 ) THEN
  RAISE EXCEPTION 'Unreviewed attendance exists';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_validate_lock
 BEFORE INSERT ON "HrWorkPeriodLock"
 FOR EACH ROW EXECUTE FUNCTION r13b_validate_day_lock();



CREATE TABLE "HrLeaveType" (
 "id" UUID PRIMARY KEY,
 "code" TEXT NOT NULL UNIQUE,
 "name" TEXT NOT NULL,
 "paid" BOOLEAN NOT NULL,
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "HrLeaveEntitlement" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id"),
 "leaveTypeId" UUID NOT NULL REFERENCES "HrLeaveType"("id"),
 "year" INTEGER NOT NULL CHECK ("year" BETWEEN 2000 AND 2100),
 "days" INTEGER NOT NULL CHECK ("days" BETWEEN 0 AND 366),
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE ("employeeId","leaveTypeId","year")
);

CREATE TABLE "HrLeaveApplication" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL REFERENCES "HrEmployee"("id"),
 "locationId" UUID NOT NULL REFERENCES "Location"("id"),
 "leaveTypeId" UUID NOT NULL REFERENCES "HrLeaveType"("id"),
 "startDate" DATE NOT NULL,
 "endDate" DATE NOT NULL,
 "days" INTEGER NOT NULL CHECK ("days" BETWEEN 1 AND 366),
 "reason" TEXT NOT NULL CHECK (length("reason") BETWEEN 5 AND 1000),
 "requestedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK ("endDate" >= "startDate"),
 CHECK ("days" = "endDate" - "startDate" + 1),
 CHECK (EXTRACT(YEAR FROM "startDate") = EXTRACT(YEAR FROM "endDate"))
);

CREATE INDEX "HrLeaveApplication_employeeId_startDate_endDate_idx"
 ON "HrLeaveApplication"("employeeId","startDate","endDate");

CREATE INDEX "HrLeaveApplication_locationId_startDate_idx"
 ON "HrLeaveApplication"("locationId","startDate");

CREATE TABLE "HrLeaveDecision" (
 "id" UUID PRIMARY KEY,
 "applicationId" UUID NOT NULL UNIQUE REFERENCES "HrLeaveApplication"("id"),
 "decision" TEXT NOT NULL CHECK ("decision" IN ('APPROVED','REJECTED')),
 "reason" TEXT NOT NULL CHECK (length("reason") BETWEEN 5 AND 1000),
 "decidedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "HrAttendanceResolution" (
 "id" UUID PRIMARY KEY,
 "rosterId" UUID NOT NULL REFERENCES "HrWorkRoster"("id"),
 "outcome" TEXT NOT NULL CHECK (
  "outcome" IN ('CORRECTED','ABSENT','LEAVE','CANCELLED')
 ),
 "checkIn" TIMESTAMP(3),
 "checkOut" TIMESTAMP(3),
 "workedMinutes" INTEGER NOT NULL DEFAULT 0 CHECK ("workedMinutes" >= 0),
 "approvedOvertimeMinutes" INTEGER NOT NULL DEFAULT 0
  CHECK ("approvedOvertimeMinutes" >= 0),
 "leaveApplicationId" UUID REFERENCES "HrLeaveApplication"("id"),
 "reason" TEXT NOT NULL CHECK (length("reason") BETWEEN 5 AND 1000),
 "requestedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (
  ("outcome"='CORRECTED' AND "checkIn" IS NOT NULL
   AND "checkOut" IS NOT NULL AND "checkOut">"checkIn")
  OR
  ("outcome"<>'CORRECTED' AND "checkIn" IS NULL
   AND "checkOut" IS NULL AND "workedMinutes"=0
   AND "approvedOvertimeMinutes"=0)
 ),
 CHECK (
  ("outcome"='LEAVE') = ("leaveApplicationId" IS NOT NULL)
 )
);

CREATE TABLE "HrAttendanceResolutionDecision" (
 "id" UUID PRIMARY KEY,
 "resolutionId" UUID NOT NULL UNIQUE
  REFERENCES "HrAttendanceResolution"("id"),
 "decision" TEXT NOT NULL CHECK ("decision" IN ('APPROVED','REJECTED')),
 "reason" TEXT NOT NULL CHECK (length("reason") BETWEEN 5 AND 1000),
 "decidedById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

DO $$
DECLARE t TEXT;
BEGIN
 FOREACH t IN ARRAY ARRAY[
  'HrLeaveType',
  'HrLeaveEntitlement',
  'HrLeaveApplication',
  'HrLeaveDecision',
  'HrAttendanceResolution',
  'HrAttendanceResolutionDecision'
 ]
 LOOP
  EXECUTE format(
   'CREATE TRIGGER r13b_history_immutable
    BEFORE UPDATE OR DELETE ON %I
    FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce()',t
  );
 END LOOP;
END;
$$;

CREATE TRIGGER r13b_resolution_open_day
 BEFORE INSERT ON "HrAttendanceResolution"
 FOR EACH ROW EXECUTE FUNCTION r13b_assert_open_day();

CREATE FUNCTION r13b_resolution_decision_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 request_row "HrAttendanceResolution"%ROWTYPE;
 roster_row "HrWorkRoster"%ROWTYPE;
BEGIN
 SELECT * INTO STRICT request_row
 FROM "HrAttendanceResolution"
 WHERE id=NEW."resolutionId";

 SELECT * INTO STRICT roster_row
 FROM "HrWorkRoster"
 WHERE id=request_row."rosterId";

 PERFORM pg_advisory_xact_lock(
  hashtextextended(
   roster_row."locationId"::text || ':' ||
   roster_row."workDate"::text,0
  )
 );

 IF request_row."requestedById"=NEW."decidedById" THEN
  RAISE EXCEPTION 'Independent reviewer required';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrWorkPeriodLock"
  WHERE "locationId"=roster_row."locationId"
  AND "workDate"=roster_row."workDate"
 ) THEN
  RAISE EXCEPTION 'Attendance day is locked';
 END IF;

 IF NEW."decision"='APPROVED' THEN

  IF request_row."outcome" IN ('ABSENT','LEAVE','CANCELLED')
  AND EXISTS (
   SELECT 1 FROM "HrAttendancePunch"
   WHERE "rosterId"=roster_row.id
  ) THEN
   RAISE EXCEPTION 'Recorded punches require correction';
  END IF;

  IF request_row."outcome"='LEAVE' AND NOT EXISTS (
   SELECT 1
   FROM "HrLeaveApplication" a
   JOIN "HrLeaveDecision" d ON d."applicationId"=a.id
   WHERE a.id=request_row."leaveApplicationId"
    AND a."employeeId"=roster_row."employeeId"
    AND a."locationId"=roster_row."locationId"
    AND roster_row."workDate" BETWEEN a."startDate" AND a."endDate"
    AND d."decision"='APPROVED'
  ) THEN
   RAISE EXCEPTION 'Approved leave evidence required';
  END IF;

 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_resolution_decision_integrity
 BEFORE INSERT ON "HrAttendanceResolutionDecision"
 FOR EACH ROW EXECUTE FUNCTION r13b_resolution_decision_guard();


CREATE TABLE "HrLeaveCancellation" (
 "id" UUID PRIMARY KEY,
 "applicationId" UUID NOT NULL
  REFERENCES "HrLeaveApplication"("id"),
 "reason" TEXT NOT NULL
  CHECK (length("reason") BETWEEN 5 AND 1000),
 "requestedById" UUID NOT NULL
  REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL
  DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "HrLeaveCancellation_applicationId_createdAt_idx"
 ON "HrLeaveCancellation"("applicationId","createdAt");

CREATE TABLE "HrLeaveCancellationDecision" (
 "id" UUID PRIMARY KEY,
 "cancellationId" UUID NOT NULL
  REFERENCES "HrLeaveCancellation"("id"),
 "decision" TEXT NOT NULL
  CHECK ("decision" IN ('APPROVED','REJECTED')),
 "reason" TEXT NOT NULL
  CHECK (length("reason") BETWEEN 5 AND 1000),
 "decidedById" UUID NOT NULL
  REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL
  DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "HrLeaveCancellationDecision_cancellationId_key"
 ON "HrLeaveCancellationDecision"("cancellationId");

CREATE FUNCTION r13b_leave_is_cancelled(application UUID)
RETURNS BOOLEAN
LANGUAGE SQL STABLE AS $$
 SELECT EXISTS (
  SELECT 1 FROM "HrLeaveCancellation" c
  JOIN "HrLeaveCancellationDecision" d
   ON d."cancellationId"=c.id
  WHERE c."applicationId"=application
   AND d."decision"='APPROVED'
 );
$$;

CREATE FUNCTION r13b_leave_decision_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 application_row "HrLeaveApplication"%ROWTYPE;
 entitlement_days INTEGER;
 consumed_days INTEGER;
 working_day DATE;
BEGIN
 SELECT * INTO STRICT application_row
 FROM "HrLeaveApplication"
 WHERE id=NEW."applicationId";

 IF application_row."requestedById"=NEW."decidedById" THEN
  RAISE EXCEPTION 'Independent leave reviewer required';
 END IF;

 IF NEW."decision"='APPROVED' THEN

  PERFORM pg_advisory_xact_lock(
   hashtextextended(application_row."employeeId"::text,0)
  );

  FOR working_day IN
   SELECT generate_series(
    application_row."startDate",
    application_row."endDate",
    interval '1 day'
   )::date
  LOOP
   PERFORM pg_advisory_xact_lock(
    hashtextextended(
     application_row."locationId"::text || ':' ||
     working_day::text,0
    )
   );
  END LOOP;

  IF EXISTS (
   SELECT 1 FROM "HrWorkPeriodLock"
   WHERE "locationId"=application_row."locationId"
   AND "workDate" BETWEEN
    application_row."startDate" AND application_row."endDate"
  ) THEN
   RAISE EXCEPTION 'Leave overlaps locked attendance';
  END IF;

  SELECT "days" INTO entitlement_days
  FROM "HrLeaveEntitlement"
  WHERE "employeeId"=application_row."employeeId"
   AND "leaveTypeId"=application_row."leaveTypeId"
   AND "year"=EXTRACT(YEAR FROM application_row."startDate");

  SELECT COALESCE(SUM(a."days"),0)
  INTO consumed_days
  FROM "HrLeaveApplication" a
  JOIN "HrLeaveDecision" d ON d."applicationId"=a.id
  WHERE a."employeeId"=application_row."employeeId"
   AND a."leaveTypeId"=application_row."leaveTypeId"
   AND EXTRACT(YEAR FROM a."startDate")=
       EXTRACT(YEAR FROM application_row."startDate")
   AND d."decision"='APPROVED' AND NOT r13b_leave_is_cancelled(a.id);

  IF entitlement_days IS NULL OR
   consumed_days+application_row."days">entitlement_days
  THEN
   RAISE EXCEPTION 'Insufficient leave entitlement';
  END IF;

  IF EXISTS (
   SELECT 1
   FROM "HrLeaveApplication" a
   JOIN "HrLeaveDecision" d ON d."applicationId"=a.id
   WHERE a."employeeId"=application_row."employeeId"
    AND a."startDate"<=application_row."endDate"
    AND a."endDate">=application_row."startDate"
    AND d."decision"='APPROVED' AND NOT r13b_leave_is_cancelled(a.id)
  ) THEN
   RAISE EXCEPTION 'Overlapping approved leave';
  END IF;

 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_leave_decision_integrity
 BEFORE INSERT ON "HrLeaveDecision"
 FOR EACH ROW EXECUTE FUNCTION r13b_leave_decision_guard();

CREATE OR REPLACE FUNCTION r13b_validate_day_lock()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(
  hashtextextended(
   NEW."locationId"::text || ':' || NEW."workDate"::text,0
  )
 );

 IF EXISTS (
  SELECT 1
  FROM "HrWorkRoster" r
  WHERE r."locationId"=NEW."locationId"
   AND r."workDate"=NEW."workDate"
   AND NOT EXISTS (
    SELECT 1 FROM "HrAttendanceReview" a
    WHERE a."rosterId"=r.id
   )
   AND NOT EXISTS (
    SELECT 1 FROM "HrAttendanceResolution" a
    JOIN "HrAttendanceResolutionDecision" d
     ON d."resolutionId"=a.id
    WHERE a."rosterId"=r.id
     AND d."decision"='APPROVED'
   )
 ) THEN
  RAISE EXCEPTION 'Unresolved attendance exists';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrAttendanceResolution" a
  JOIN "HrWorkRoster" r ON r.id=a."rosterId"
  WHERE r."locationId"=NEW."locationId"
   AND r."workDate"=NEW."workDate"
   AND NOT EXISTS (
    SELECT 1 FROM "HrAttendanceResolutionDecision" d
    WHERE d."resolutionId"=a.id
   )
 ) THEN
  RAISE EXCEPTION 'Pending attendance resolution exists';
 END IF;

 RETURN NEW;
END;
$$;

CREATE FUNCTION r13b_resolved_attendance_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (
  SELECT 1
  FROM "HrAttendanceResolution" a
  JOIN "HrAttendanceResolutionDecision" d
   ON d."resolutionId"=a.id
  WHERE a."rosterId"=NEW."rosterId"
   AND d."decision"='APPROVED'
 ) THEN
  RAISE EXCEPTION 'Attendance has an approved resolution';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_resolved_punch_guard
 BEFORE INSERT ON "HrAttendancePunch"
 FOR EACH ROW EXECUTE FUNCTION r13b_resolved_attendance_guard();

CREATE TRIGGER r13b_resolved_review_guard
 BEFORE INSERT ON "HrAttendanceReview"
 FOR EACH ROW EXECUTE FUNCTION r13b_resolved_attendance_guard();



CREATE INDEX "HrAttendanceResolution_rosterId_idx"
 ON "HrAttendanceResolution"("rosterId");

CREATE FUNCTION r13b_resolution_request_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 roster_row "HrWorkRoster"%ROWTYPE;
BEGIN
 SELECT * INTO STRICT roster_row
 FROM "HrWorkRoster"
 WHERE id=NEW."rosterId";

 PERFORM pg_advisory_xact_lock(
  hashtextextended(
   roster_row."locationId"::text || ':' ||
   roster_row."workDate"::text,0
  )
 );

 IF EXISTS (
  SELECT 1
  FROM "HrAttendanceResolution" r
  LEFT JOIN "HrAttendanceResolutionDecision" d
   ON d."resolutionId"=r.id
  WHERE r."rosterId"=NEW."rosterId"
   AND (d.id IS NULL OR d."decision"='APPROVED')
 ) THEN
  RAISE EXCEPTION 'Pending or approved resolution already exists';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_resolution_request_integrity
 BEFORE INSERT ON "HrAttendanceResolution"
 FOR EACH ROW EXECUTE FUNCTION r13b_resolution_request_guard();

CREATE FUNCTION r13b_resolution_pending_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 roster_row "HrWorkRoster"%ROWTYPE;
BEGIN
 SELECT * INTO STRICT roster_row
 FROM "HrWorkRoster"
 WHERE id=NEW."rosterId";

 PERFORM pg_advisory_xact_lock(
  hashtextextended(
   roster_row."locationId"::text || ':' ||
   roster_row."workDate"::text,0
  )
 );

 IF EXISTS (
  SELECT 1
  FROM "HrAttendanceResolution" r
  LEFT JOIN "HrAttendanceResolutionDecision" d
   ON d."resolutionId"=r.id
  WHERE r."rosterId"=NEW."rosterId"
   AND (d.id IS NULL OR d."decision"='APPROVED')
 ) THEN
  RAISE EXCEPTION 'Attendance resolution must be completed first';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_pending_punch_guard
 BEFORE INSERT ON "HrAttendancePunch"
 FOR EACH ROW EXECUTE FUNCTION r13b_resolution_pending_guard();

CREATE TRIGGER r13b_pending_review_guard
 BEFORE INSERT ON "HrAttendanceReview"
 FOR EACH ROW EXECUTE FUNCTION r13b_resolution_pending_guard();

CREATE VIEW "HrEffectiveAttendance" AS
SELECT
 r.id AS "rosterId",
 r."employeeId",
 r."locationId",
 r."workDate",
 r."scheduledStart",
 r."scheduledEnd",

 CASE
  WHEN approved."outcome" IS NOT NULL
   THEN approved."outcome"
  WHEN pending.id IS NOT NULL
   THEN 'PENDING_RESOLUTION'
  WHEN review.id IS NOT NULL
   THEN 'PRESENT'
  ELSE 'UNRESOLVED'
 END AS "outcome",

 CASE
  WHEN approved."outcome" IS NOT NULL
   THEN approved."checkIn"
  WHEN pending.id IS NOT NULL THEN NULL
  ELSE review."checkIn"
 END AS "effectiveCheckIn",

 CASE
  WHEN approved."outcome" IS NOT NULL
   THEN approved."checkOut"
  WHEN pending.id IS NOT NULL THEN NULL
  ELSE review."checkOut"
 END AS "effectiveCheckOut",

 CASE
  WHEN approved."outcome" IS NOT NULL
   THEN approved."workedMinutes"
  WHEN pending.id IS NOT NULL THEN 0
  ELSE COALESCE(review."workedMinutes",0)
 END AS "workedMinutes",

 CASE
  WHEN approved."outcome" IS NOT NULL
   THEN approved."approvedOvertimeMinutes"
  WHEN pending.id IS NOT NULL THEN 0
  ELSE COALESCE(review."approvedOvertimeMinutes",0)
 END AS "approvedOvertimeMinutes",

 CASE
  WHEN approved."outcome"='LEAVE'
   THEN leave_type."paid"
  ELSE NULL
 END AS "paidLeave",

 lock_row.id IS NOT NULL AS "dayLocked",

 (
  lock_row.id IS NOT NULL
  AND pending.id IS NULL
  AND (
   approved.id IS NOT NULL
   OR review.id IS NOT NULL
  )
 ) AS "payrollReady"

FROM "HrWorkRoster" r

LEFT JOIN "HrAttendanceReview" review
 ON review."rosterId"=r.id

LEFT JOIN LATERAL (
 SELECT resolution.*
 FROM "HrAttendanceResolution" resolution
 JOIN "HrAttendanceResolutionDecision" decision
  ON decision."resolutionId"=resolution.id
 WHERE resolution."rosterId"=r.id
  AND decision."decision"='APPROVED'
 ORDER BY decision."createdAt" DESC,decision.id DESC
 LIMIT 1
) approved ON TRUE

LEFT JOIN LATERAL (
 SELECT resolution.id
 FROM "HrAttendanceResolution" resolution
 LEFT JOIN "HrAttendanceResolutionDecision" decision
  ON decision."resolutionId"=resolution.id
 WHERE resolution."rosterId"=r.id
  AND decision.id IS NULL
 LIMIT 1
) pending ON TRUE

LEFT JOIN "HrLeaveApplication" leave_application
 ON leave_application.id=approved."leaveApplicationId"

LEFT JOIN "HrLeaveType" leave_type
 ON leave_type.id=leave_application."leaveTypeId"

LEFT JOIN "HrWorkPeriodLock" lock_row
 ON lock_row."locationId"=r."locationId"
 AND lock_row."workDate"=r."workDate";



CREATE TABLE "HrWeeklyRestPolicy" (
 "id" UUID PRIMARY KEY,
 "locationId" UUID NOT NULL REFERENCES "Location"("id"),
 "effectiveFrom" DATE NOT NULL,
 "restDays" INTEGER[] NOT NULL,
 "reason" TEXT NOT NULL CHECK (
  length("reason") BETWEEN 5 AND 1000
 ),
 "createdById" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (
  "restDays" <@ ARRAY[0,1,2,3,4,5,6]
  AND array_position("restDays",NULL) IS NULL
  AND cardinality("restDays") BETWEEN 1 AND 6
 )
);

CREATE UNIQUE INDEX "HrWeeklyRestPolicy_locationId_effectiveFrom_key"
 ON "HrWeeklyRestPolicy"("locationId","effectiveFrom");

CREATE TRIGGER r13b_weekly_rest_immutable
 BEFORE UPDATE OR DELETE ON "HrWeeklyRestPolicy"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

CREATE FUNCTION r13b_is_rest_day(
 workplace UUID,
 working_day DATE
)
RETURNS BOOLEAN
LANGUAGE SQL STABLE AS $$
 SELECT COALESCE((
  SELECT EXTRACT(DOW FROM working_day)::integer
   = ANY(p."restDays")
  FROM "HrWeeklyRestPolicy" p
  WHERE p."locationId"=workplace
   AND p."effectiveFrom"<=working_day
  ORDER BY p."effectiveFrom" DESC
  LIMIT 1
 ),FALSE);
$$;

CREATE FUNCTION r13b_rest_policy_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM 1 FROM "Location"
 WHERE id=NEW."locationId" AND active;

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Workplace is not active';
 END IF;

 IF NEW."effectiveFrom" <=
    (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date
 THEN
  RAISE EXCEPTION 'Rest policy must begin on a future date';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrWorkRoster"
  WHERE "locationId"=NEW."locationId"
   AND "workDate">=NEW."effectiveFrom"
 ) THEN
  RAISE EXCEPTION 'Existing future rosters must be reconciled first';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrWorkPeriodLock"
  WHERE "locationId"=NEW."locationId"
   AND "workDate">=NEW."effectiveFrom"
 ) THEN
  RAISE EXCEPTION 'Policy conflicts with locked attendance';
 END IF;

 IF cardinality(NEW."restDays")<>(
  SELECT count(DISTINCT d)
  FROM unnest(NEW."restDays") AS d
 ) THEN
  RAISE EXCEPTION 'Duplicate rest weekdays';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_rest_policy_integrity
 BEFORE INSERT ON "HrWeeklyRestPolicy"
 FOR EACH ROW EXECUTE FUNCTION r13b_rest_policy_guard();

CREATE FUNCTION r13b_roster_calendar_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF r13b_is_rest_day(
  NEW."locationId",NEW."workDate"
 ) THEN
  RAISE EXCEPTION 'Roster conflicts with workplace weekly rest policy';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrWorkHoliday"
  WHERE "locationId"=NEW."locationId"
   AND "workDate"=NEW."workDate"
 ) THEN
  RAISE EXCEPTION 'Roster conflicts with workplace holiday';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_roster_calendar_integrity
 BEFORE INSERT ON "HrWorkRoster"
 FOR EACH ROW EXECUTE FUNCTION r13b_roster_calendar_guard();

CREATE FUNCTION r13b_employee_day_coverage(
 workplace UUID,
 working_day DATE
)
RETURNS TABLE (
 "employeeId" UUID,
 "employeeNumber" TEXT,
 "fullName" TEXT,
 "coverage" TEXT,
 "rosterId" UUID
)
LANGUAGE SQL STABLE AS $$
 SELECT
  e.id,
  e."employeeNumber"::text,
  e."fullName"::text,
  CASE
   WHEN r.id IS NOT NULL THEN 'ROSTERED'
   WHEN EXISTS (
    SELECT 1
    FROM "HrLeaveApplication" la
    JOIN "HrLeaveDecision" ld
     ON ld."applicationId"=la.id
    WHERE la."employeeId"=e.id
     AND la."locationId"=workplace
     AND ld."decision"='APPROVED' AND NOT r13b_leave_is_cancelled(la.id)
     AND working_day BETWEEN la."startDate" AND la."endDate"
   ) THEN 'APPROVED_LEAVE'
   WHEN EXISTS (
    SELECT 1 FROM "HrWorkHoliday" h
    WHERE h."locationId"=workplace
     AND h."workDate"=working_day
   ) THEN 'HOLIDAY'
   WHEN r13b_is_rest_day(workplace,working_day)
    THEN 'WEEKLY_REST'
   ELSE 'MISSING_ROSTER'
  END,
  r.id
 FROM "HrEmployee" e
 LEFT JOIN "HrWorkRoster" r
  ON r."employeeId"=e.id
  AND r."locationId"=workplace
  AND r."workDate"=working_day
 WHERE e."locationId"=workplace
  AND e."status" IN ('ACTIVE','PROBATION')
  AND e."joiningDate"<=working_day;
$$;

CREATE FUNCTION r13b_coverage_lock_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (
  SELECT 1
  FROM r13b_employee_day_coverage(
   NEW."locationId",NEW."workDate"
  ) c
  WHERE c."coverage"='MISSING_ROSTER'
 ) THEN
  RAISE EXCEPTION 'Employee coverage incomplete: missing rosters';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_coverage_before_lock
 BEFORE INSERT ON "HrWorkPeriodLock"
 FOR EACH ROW EXECUTE FUNCTION r13b_coverage_lock_guard();



CREATE TABLE "HrRosterRevision" (
 "id" UUID PRIMARY KEY,
 "rosterId" UUID NOT NULL REFERENCES "HrWorkRoster"("id"),
 "previousSchedule" JSONB NOT NULL,
 "replacementSchedule" JSONB NOT NULL,
 "reason" TEXT NOT NULL CHECK (
  length("reason") BETWEEN 5 AND 1000
 ),
 "actorId" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "HrRosterRevision_rosterId_createdAt_idx"
 ON "HrRosterRevision"("rosterId","createdAt");

CREATE TABLE "HrLeaveEntitlementRevision" (
 "id" UUID PRIMARY KEY,
 "entitlementId" UUID NOT NULL
  REFERENCES "HrLeaveEntitlement"("id"),
 "previousDays" INTEGER NOT NULL
  CHECK ("previousDays" BETWEEN 0 AND 366),
 "replacementDays" INTEGER NOT NULL
  CHECK ("replacementDays" BETWEEN 0 AND 366),
 "reason" TEXT NOT NULL CHECK (
  length("reason") BETWEEN 5 AND 1000
 ),
 "actorId" UUID NOT NULL REFERENCES "User"("id"),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK ("previousDays"<>"replacementDays")
);

CREATE INDEX "HrLeaveEntitlementRevision_entitlementId_createdAt_idx"
 ON "HrLeaveEntitlementRevision"("entitlementId","createdAt");

CREATE TRIGGER r13b_roster_revision_immutable
 BEFORE UPDATE OR DELETE ON "HrRosterRevision"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

CREATE TRIGGER r13b_entitlement_revision_immutable
 BEFORE UPDATE OR DELETE ON "HrLeaveEntitlementRevision"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

-- A shared transaction guard prevents conflicting workforce
-- writes from proceeding against stale serializable snapshots.

CREATE TABLE "HrWorkforceWriteGuard" (
 "id" INTEGER PRIMARY KEY CHECK ("id"=1),
 "version" BIGINT NOT NULL DEFAULT 0
);

INSERT INTO "HrWorkforceWriteGuard"("id") VALUES(1);

CREATE FUNCTION r13b_serialize_workforce_write()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE "HrWorkforceWriteGuard"
 SET "version"="version"+1
 WHERE "id"=1;

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Workforce transaction guard missing';
 END IF;

 RETURN NEW;
END;
$$;

DO $$
DECLARE
 t TEXT;
BEGIN
 FOREACH t IN ARRAY ARRAY[
  'HrWorkRoster',
  'HrAttendancePunch',
  'HrAttendanceReview',
  'HrWorkHoliday',
  'HrWorkPeriodLock',
  'HrWeeklyRestPolicy',
  'HrLeaveApplication',
  'HrLeaveDecision',
  'HrLeaveEntitlement',
  'HrAttendanceResolution',
  'HrAttendanceResolutionDecision',
  'HrRosterRevision',
  'HrLeaveEntitlementRevision'
 ]
 LOOP
  EXECUTE format(
   'CREATE TRIGGER a_r13b_serialize_write
    BEFORE INSERT OR UPDATE ON %I
    FOR EACH ROW EXECUTE FUNCTION
    r13b_serialize_workforce_write()',
   t
  );
 END LOOP;
END;
$$;

-- Existing roster identities and attendance evidence
-- remain unchanged. Only future schedule fields may change.

CREATE FUNCTION r13b_roster_amendment_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 revision_row "HrRosterRevision"%ROWTYPE;
 shift_row "HrWorkShift"%ROWTYPE;
 revision_id UUID;
BEGIN
 IF TG_OP='DELETE' THEN
  RAISE EXCEPTION 'Roster deletion is prohibited';
 END IF;

 IF OLD."employeeId"<>NEW."employeeId"
 OR OLD."locationId"<>NEW."locationId"
 OR OLD."workDate"<>NEW."workDate"
 OR OLD.id<>NEW.id
 OR OLD."createdById"<>NEW."createdById"
 OR OLD."createdAt"<>NEW."createdAt" THEN
  RAISE EXCEPTION 'Roster identity is immutable';
 END IF;

 IF OLD."scheduledStart"<=
  (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
 OR NEW."scheduledStart"<=
  (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') THEN
  RAISE EXCEPTION 'Only future rosters may be amended';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrWorkPeriodLock"
  WHERE "locationId"=OLD."locationId"
   AND "workDate"=OLD."workDate"
 ) THEN
  RAISE EXCEPTION 'Attendance day is locked';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrAttendancePunch"
  WHERE "rosterId"=OLD.id
 ) OR EXISTS (
  SELECT 1 FROM "HrAttendanceReview"
  WHERE "rosterId"=OLD.id
 ) OR EXISTS (
  SELECT 1 FROM "HrAttendanceResolution"
  WHERE "rosterId"=OLD.id
 ) THEN
  RAISE EXCEPTION 'Roster already has attendance evidence';
 END IF;

 IF NOT EXISTS (
  SELECT 1 FROM "HrEmployee"
  WHERE id=OLD."employeeId"
   AND "locationId"=OLD."locationId"
   AND status IN ('ACTIVE','PROBATION')
 ) THEN
  RAISE EXCEPTION 'Employee assignment is no longer eligible';
 END IF;

 SELECT * INTO STRICT shift_row
 FROM "HrWorkShift"
 WHERE id=NEW."shiftId";

 IF shift_row."locationId"<>OLD."locationId" THEN
  RAISE EXCEPTION 'Replacement shift belongs to another workplace';
 END IF;

 IF NEW."scheduledStart"<>
  OLD."workDate"::timestamp
   - INTERVAL '5 hours'
   + make_interval(mins=>shift_row."startMinute")
 OR NEW."scheduledEnd"<>
  NEW."scheduledStart"
   + make_interval(mins=>shift_row."durationMinutes")
 OR NEW."breakMinutes"<>shift_row."breakMinutes"
 OR NEW."graceMinutes"<>shift_row."graceMinutes" THEN
  RAISE EXCEPTION 'Replacement schedule does not match shift';
 END IF;

 IF r13b_is_rest_day(OLD."locationId",OLD."workDate")
 OR EXISTS (
  SELECT 1 FROM "HrWorkHoliday"
  WHERE "locationId"=OLD."locationId"
   AND "workDate"=OLD."workDate"
 ) THEN
  RAISE EXCEPTION 'Replacement schedule conflicts with calendar';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrWorkRoster" r
  WHERE r."employeeId"=OLD."employeeId"
   AND r.id<>OLD.id
   AND r."scheduledStart"<NEW."scheduledEnd"
   AND r."scheduledEnd">NEW."scheduledStart"
 ) THEN
  RAISE EXCEPTION 'Replacement shift overlaps another roster';
 END IF;

 revision_id:=NULLIF(
  current_setting('walkify.roster_revision_id',true),''
 )::uuid;

 SELECT * INTO STRICT revision_row
 FROM "HrRosterRevision"
 WHERE id=revision_id AND "rosterId"=OLD.id;

 IF revision_row."previousSchedule"<>to_jsonb(OLD)
 OR revision_row."replacementSchedule"<>to_jsonb(NEW)
 THEN
  RAISE EXCEPTION 'Roster amendment audit does not match change';
 END IF;

 RETURN NEW;
END;
$$;

DROP TRIGGER r13b_roster_immutable ON "HrWorkRoster";

CREATE TRIGGER r13b_roster_amendment_integrity
 BEFORE UPDATE OR DELETE ON "HrWorkRoster"
 FOR EACH ROW EXECUTE FUNCTION r13b_roster_amendment_guard();

CREATE FUNCTION r13b_apply_roster_revision()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 replacement "HrWorkRoster"%ROWTYPE;
BEGIN
 replacement:=jsonb_populate_record(
  NULL::"HrWorkRoster",NEW."replacementSchedule"
 );

 PERFORM set_config(
  'walkify.roster_revision_id',NEW.id::text,true
 );

 UPDATE "HrWorkRoster"
 SET "shiftId"=replacement."shiftId",
     "scheduledStart"=replacement."scheduledStart",
     "scheduledEnd"=replacement."scheduledEnd",
     "breakMinutes"=replacement."breakMinutes",
     "graceMinutes"=replacement."graceMinutes"
 WHERE id=NEW."rosterId";

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Roster not found';
 END IF;

 PERFORM set_config('walkify.roster_revision_id','',true);

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_apply_roster_revision
 AFTER INSERT ON "HrRosterRevision"
 FOR EACH ROW EXECUTE FUNCTION r13b_apply_roster_revision();

-- Entitlement amendments cannot reduce allocation below
-- already approved leave consumption.

CREATE FUNCTION r13b_entitlement_amendment_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 revision_row "HrLeaveEntitlementRevision"%ROWTYPE;
 consumed INTEGER;
 revision_id UUID;
BEGIN
 IF TG_OP='DELETE' THEN
  RAISE EXCEPTION 'Entitlement deletion is prohibited';
 END IF;

 IF (to_jsonb(OLD)-'days')<>(to_jsonb(NEW)-'days') THEN
  RAISE EXCEPTION 'Entitlement identity is immutable';
 END IF;

 revision_id:=NULLIF(
  current_setting('walkify.entitlement_revision_id',true),''
 )::uuid;

 SELECT * INTO STRICT revision_row
 FROM "HrLeaveEntitlementRevision"
 WHERE id=revision_id
  AND "entitlementId"=OLD.id;

 IF revision_row."previousDays"<>OLD.days
 OR revision_row."replacementDays"<>NEW.days THEN
  RAISE EXCEPTION 'Entitlement amendment audit mismatch';
 END IF;

 IF OLD.year<
  EXTRACT(YEAR FROM CURRENT_TIMESTAMP
   AT TIME ZONE 'Asia/Karachi')::integer THEN
  RAISE EXCEPTION 'Historical entitlement amendment prohibited';
 END IF;

 SELECT COALESCE(SUM(a.days),0)::integer INTO consumed
 FROM "HrLeaveApplication" a
 JOIN "HrLeaveDecision" d
  ON d."applicationId"=a.id
 WHERE a."employeeId"=OLD."employeeId"
  AND a."leaveTypeId"=OLD."leaveTypeId"
  AND EXTRACT(YEAR FROM a."startDate")=OLD.year
  AND d.decision='APPROVED' AND NOT r13b_leave_is_cancelled(a.id);

 IF NEW.days<consumed THEN
  RAISE EXCEPTION 'Allocation cannot be below approved leave';
 END IF;

 RETURN NEW;
END;
$$;

-- Replace only the existing immutable entitlement trigger.
DO $$
DECLARE
 trigger_name TEXT;
BEGIN
 SELECT t.tgname INTO STRICT trigger_name
 FROM pg_trigger t
 JOIN pg_class c ON c.oid=t.tgrelid
 JOIN pg_proc p ON p.oid=t.tgfoid
 WHERE c.relname='HrLeaveEntitlement'
  AND p.proname='r13b_immutable_workforce'
  AND NOT t.tgisinternal;

 EXECUTE format(
  'DROP TRIGGER %I ON "HrLeaveEntitlement"',
  trigger_name
 );
END;
$$;

CREATE TRIGGER r13b_entitlement_amendment_integrity
 BEFORE UPDATE OR DELETE ON "HrLeaveEntitlement"
 FOR EACH ROW EXECUTE FUNCTION r13b_entitlement_amendment_guard();

CREATE FUNCTION r13b_apply_entitlement_revision()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config(
  'walkify.entitlement_revision_id',NEW.id::text,true
 );

 UPDATE "HrLeaveEntitlement"
 SET days=NEW."replacementDays"
 WHERE id=NEW."entitlementId";

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Entitlement not found';
 END IF;

 PERFORM set_config(
  'walkify.entitlement_revision_id','',true
 );

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_apply_entitlement_revision
 AFTER INSERT ON "HrLeaveEntitlementRevision"
 FOR EACH ROW EXECUTE FUNCTION
 r13b_apply_entitlement_revision();



CREATE TRIGGER r13b_cancellation_immutable
 BEFORE UPDATE OR DELETE ON "HrLeaveCancellation"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

CREATE TRIGGER r13b_cancellation_decision_immutable
 BEFORE UPDATE OR DELETE ON "HrLeaveCancellationDecision"
 FOR EACH ROW EXECUTE FUNCTION r13b_immutable_workforce();

CREATE TRIGGER a_r13b_serialize_write
 BEFORE INSERT ON "HrLeaveCancellation"
 FOR EACH ROW EXECUTE FUNCTION
 r13b_serialize_workforce_write();

CREATE TRIGGER a_r13b_serialize_write
 BEFORE INSERT ON "HrLeaveCancellationDecision"
 FOR EACH ROW EXECUTE FUNCTION
 r13b_serialize_workforce_write();

CREATE FUNCTION r13b_assert_leave_cancellable(application UUID)
RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
 a "HrLeaveApplication"%ROWTYPE;
BEGIN
 SELECT * INTO STRICT a
 FROM "HrLeaveApplication"
 WHERE id=application;

 IF NOT EXISTS (
  SELECT 1 FROM "HrLeaveDecision"
  WHERE "applicationId"=application
   AND "decision"='APPROVED'
 ) THEN
  RAISE EXCEPTION 'Only approved leave can be cancelled';
 END IF;

 IF r13b_leave_is_cancelled(application) THEN
  RAISE EXCEPTION 'Leave is already cancelled';
 END IF;

 IF a."startDate"<=
  (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date
 THEN
  RAISE EXCEPTION 'Only future approved leave can be cancelled';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrWorkPeriodLock" l
  WHERE l."locationId"=a."locationId"
   AND l."workDate" BETWEEN a."startDate" AND a."endDate"
 ) THEN
  RAISE EXCEPTION 'Leave overlaps locked attendance';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrAttendanceResolution" r
  LEFT JOIN "HrAttendanceResolutionDecision" d
   ON d."resolutionId"=r.id
  WHERE r."leaveApplicationId"=application
   AND (d.id IS NULL OR d."decision"='APPROVED')
 ) THEN
  RAISE EXCEPTION 'Leave is linked to pending or approved attendance resolution';
 END IF;
END;
$$;

CREATE FUNCTION r13b_cancellation_request_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM r13b_assert_leave_cancellable(
  NEW."applicationId"
 );

 IF EXISTS (
  SELECT 1 FROM "HrLeaveCancellation" c
  LEFT JOIN "HrLeaveCancellationDecision" d
   ON d."cancellationId"=c.id
  WHERE c."applicationId"=NEW."applicationId"
   AND d.id IS NULL
 ) THEN
  RAISE EXCEPTION 'Cancellation request is already pending';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_cancellation_request_integrity
 BEFORE INSERT ON "HrLeaveCancellation"
 FOR EACH ROW EXECUTE FUNCTION
 r13b_cancellation_request_guard();

CREATE FUNCTION r13b_cancellation_decision_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 c "HrLeaveCancellation"%ROWTYPE;
BEGIN
 SELECT * INTO STRICT c
 FROM "HrLeaveCancellation"
 WHERE id=NEW."cancellationId";

 IF c."requestedById"=NEW."decidedById" THEN
  RAISE EXCEPTION 'Independent cancellation reviewer required';
 END IF;

 IF NEW."decision"='APPROVED' THEN
  PERFORM r13b_assert_leave_cancellable(
   c."applicationId"
  );
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_cancellation_decision_integrity
 BEFORE INSERT ON "HrLeaveCancellationDecision"
 FOR EACH ROW EXECUTE FUNCTION
 r13b_cancellation_decision_guard();

CREATE FUNCTION r13b_cancelled_leave_resolution_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 application UUID;
BEGIN
 IF TG_TABLE_NAME='HrAttendanceResolution' THEN
  application:=NEW."leaveApplicationId";
 ELSE
  IF NEW."decision"<>'APPROVED' THEN
   RETURN NEW;
  END IF;

  SELECT "leaveApplicationId" INTO application
  FROM "HrAttendanceResolution"
  WHERE id=NEW."resolutionId";
 END IF;

 IF application IS NOT NULL
  AND r13b_leave_is_cancelled(application) THEN
  RAISE EXCEPTION 'Cancelled leave cannot resolve attendance';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_cancelled_leave_request_guard
 BEFORE INSERT ON "HrAttendanceResolution"
 FOR EACH ROW EXECUTE FUNCTION
 r13b_cancelled_leave_resolution_guard();

CREATE TRIGGER r13b_cancelled_leave_approval_guard
 BEFORE INSERT ON "HrAttendanceResolutionDecision"
 FOR EACH ROW EXECUTE FUNCTION
 r13b_cancelled_leave_resolution_guard();



CREATE TABLE "HrWorkforceHistoryControl" (
 "id" INTEGER PRIMARY KEY CHECK ("id"=1),
 "establishedAt" TIMESTAMP(3) NOT NULL
);

INSERT INTO "HrWorkforceHistoryControl"(
 "id","establishedAt"
)
VALUES (
 1,CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
);

CREATE TABLE "HrWorkforceAssignmentEvent" (
 "id" UUID PRIMARY KEY,
 "employeeId" UUID NOT NULL
  REFERENCES "HrEmployee"("id"),
 "locationId" UUID NOT NULL
  REFERENCES "Location"("id"),
 "employmentStatus" TEXT NOT NULL,
 "joiningDate" DATE NOT NULL,
 "effectiveAt" TIMESTAMP(3) NOT NULL,
 "source" TEXT NOT NULL
  CHECK ("source" IN (
   'BASELINE','EMPLOYEE_CREATED','ASSIGNMENT_CHANGED'
  )),
 "createdAt" TIMESTAMP(3) NOT NULL
  DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "HrWorkforceAssignmentEvent_employeeId_effectiveAt_idx"
 ON "HrWorkforceAssignmentEvent"(
  "employeeId","effectiveAt"
 );

CREATE INDEX "HrWorkforceAssignmentEvent_locationId_effectiveAt_idx"
 ON "HrWorkforceAssignmentEvent"(
  "locationId","effectiveAt"
 );

-- Existing employee records are captured as a baseline.
-- This does not claim knowledge of earlier assignments.

INSERT INTO "HrWorkforceAssignmentEvent"(
 "id","employeeId","locationId",
 "employmentStatus","joiningDate",
 "effectiveAt","source"
)
SELECT
 gen_random_uuid(),
 e.id,
 e."locationId",
 e.status::text,
 e."joiningDate",
 h."establishedAt",
 'BASELINE'
FROM "HrEmployee" e
CROSS JOIN "HrWorkforceHistoryControl" h
WHERE h.id=1;

CREATE TRIGGER r13b_assignment_event_immutable
 BEFORE UPDATE OR DELETE ON "HrWorkforceAssignmentEvent"
 FOR EACH ROW EXECUTE FUNCTION
 r13b_immutable_workforce();

CREATE TRIGGER r13b_history_control_immutable
 BEFORE UPDATE OR DELETE ON "HrWorkforceHistoryControl"
 FOR EACH ROW EXECUTE FUNCTION
 r13b_immutable_workforce();

CREATE FUNCTION r13b_capture_assignment_event()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 event_source TEXT;
BEGIN
 IF TG_OP='INSERT' THEN
  event_source:='EMPLOYEE_CREATED';
 ELSE
  IF OLD."locationId" IS NOT DISTINCT FROM NEW."locationId"
   AND OLD.status IS NOT DISTINCT FROM NEW.status
   AND OLD."joiningDate" IS NOT DISTINCT FROM NEW."joiningDate"
  THEN
   RETURN NEW;
  END IF;

  event_source:='ASSIGNMENT_CHANGED';
 END IF;

 UPDATE "HrWorkforceWriteGuard"
 SET version=version+1
 WHERE id=1;

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Workforce transaction guard missing';
 END IF;

 INSERT INTO "HrWorkforceAssignmentEvent"(
  "id","employeeId","locationId",
  "employmentStatus","joiningDate",
  "effectiveAt","source"
 )
 VALUES (
  gen_random_uuid(),
  NEW.id,
  NEW."locationId",
  NEW.status::text,
  NEW."joiningDate",
  clock_timestamp() AT TIME ZONE 'UTC',
  event_source
 );

 RETURN NEW;
END;
$$;

CREATE TRIGGER r13b_capture_employee_assignment
 AFTER INSERT OR UPDATE ON "HrEmployee"
 FOR EACH ROW EXECUTE FUNCTION
 r13b_capture_assignment_event();

-- Only complete local calendar days following the
-- history establishment date can be assessed historically.

CREATE FUNCTION r13b_history_available(working_day DATE)
RETURNS BOOLEAN
LANGUAGE SQL STABLE AS $$
 SELECT COALESCE((
  SELECT working_day >
   ("establishedAt"+INTERVAL '5 hours')::date
  FROM "HrWorkforceHistoryControl"
  WHERE id=1
 ),FALSE);
$$;

CREATE OR REPLACE FUNCTION r13b_employee_day_coverage(
 workplace UUID,
 working_day DATE
)
RETURNS TABLE (
 "employeeId" UUID,
 "employeeNumber" TEXT,
 "fullName" TEXT,
 "coverage" TEXT,
 "rosterId" UUID
)
LANGUAGE SQL STABLE AS $$
 WITH latest_assignment AS (
  SELECT DISTINCT ON (h."employeeId")
   h."employeeId",
   h."locationId",
   h."employmentStatus",
   h."joiningDate"
  FROM "HrWorkforceAssignmentEvent" h
  WHERE h."effectiveAt" <
   working_day::timestamp+INTERVAL '19 hours'
  ORDER BY
   h."employeeId",
   h."effectiveAt" DESC,
   h."createdAt" DESC,
   h.id DESC
 ),
 eligible AS (
  SELECT a."employeeId"
  FROM latest_assignment a
  WHERE a."locationId"=workplace
   AND a."employmentStatus" IN ('ACTIVE','PROBATION')
   AND a."joiningDate"<=working_day

  UNION

  SELECT r."employeeId"
  FROM "HrWorkRoster" r
  WHERE r."locationId"=workplace
   AND r."workDate"=working_day
 )
 SELECT
  e.id,
  e."employeeNumber"::text,
  e."fullName"::text,
  CASE
   WHEN r.id IS NOT NULL THEN 'ROSTERED'
   WHEN NOT r13b_history_available(working_day)
    THEN 'HISTORY_UNVERIFIED'
   WHEN EXISTS (
    SELECT 1
    FROM "HrLeaveApplication" la
    JOIN "HrLeaveDecision" ld
     ON ld."applicationId"=la.id
    WHERE la."employeeId"=e.id
     AND la."locationId"=workplace
     AND ld."decision"='APPROVED'
     AND NOT r13b_leave_is_cancelled(la.id)
     AND working_day BETWEEN
      la."startDate" AND la."endDate"
   ) THEN 'APPROVED_LEAVE'
   WHEN EXISTS (
    SELECT 1 FROM "HrWorkHoliday" h
    WHERE h."locationId"=workplace
     AND h."workDate"=working_day
   ) THEN 'HOLIDAY'
   WHEN r13b_is_rest_day(workplace,working_day)
    THEN 'WEEKLY_REST'
   ELSE 'MISSING_ROSTER'
  END,
  r.id
 FROM eligible x
 JOIN "HrEmployee" e
  ON e.id=x."employeeId"
 LEFT JOIN "HrWorkRoster" r
  ON r."employeeId"=e.id
  AND r."locationId"=workplace
  AND r."workDate"=working_day;
$$;

CREATE OR REPLACE FUNCTION r13b_coverage_lock_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT r13b_history_available(NEW."workDate") THEN
  RAISE EXCEPTION 'Historical assignment baseline unavailable';
 END IF;

 IF EXISTS (
  SELECT 1
  FROM r13b_employee_day_coverage(
   NEW."locationId",NEW."workDate"
  ) c
  WHERE c."coverage" IN (
   'MISSING_ROSTER','HISTORY_UNVERIFIED'
  )
 ) THEN
  RAISE EXCEPTION 'Employee coverage incomplete';
 END IF;

 RETURN NEW;
END;
$$;

COMMIT;
