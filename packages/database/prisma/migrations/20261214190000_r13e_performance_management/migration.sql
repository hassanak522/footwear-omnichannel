CREATE TABLE "HrPerformanceCycle" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "createdById" UUID NOT NULL REFERENCES "User"(id),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ("endsOn" >= "startsOn"),
    CHECK (length(trim(title)) BETWEEN 3 AND 200),
    CHECK (length(trim(code)) BETWEEN 2 AND 50)
);

CREATE TABLE "HrPerformanceCycleClosure" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "cycleId" UUID NOT NULL UNIQUE
        REFERENCES "HrPerformanceCycle"(id),
    "closedById" UUID NOT NULL REFERENCES "User"(id),
    reason TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (length(trim(reason)) BETWEEN 5 AND 2000)
);

CREATE TABLE "HrPerformanceObjective" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "cycleId" UUID NOT NULL
        REFERENCES "HrPerformanceCycle"(id),
    "employeeId" UUID NOT NULL REFERENCES "HrEmployee"(id),
    "locationId" UUID NOT NULL REFERENCES "Location"(id),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    "targetMeasure" TEXT NOT NULL,
    "weightBasisPoints" INTEGER NOT NULL,
    "createdById" UUID NOT NULL REFERENCES "User"(id),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ("weightBasisPoints" BETWEEN 1 AND 10000),
    CHECK (length(trim(title)) BETWEEN 3 AND 200),
    CHECK (length(trim(description)) BETWEEN 5 AND 4000),
    CHECK (length(trim("targetMeasure")) BETWEEN 1 AND 1000),
    UNIQUE ("cycleId","employeeId",title)
);

CREATE INDEX "HrPerformanceObjective_employee_cycle_idx"
    ON "HrPerformanceObjective"("employeeId","cycleId");

CREATE INDEX "HrPerformanceObjective_location_idx"
    ON "HrPerformanceObjective"("locationId");

CREATE TABLE "HrPerformanceAssessment" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "objectiveId" UUID NOT NULL UNIQUE
        REFERENCES "HrPerformanceObjective"(id),
    rating INTEGER NOT NULL,
    evidence TEXT NOT NULL,
    remarks TEXT NOT NULL,
    "assessedById" UUID NOT NULL REFERENCES "User"(id),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (rating BETWEEN 1 AND 5),
    CHECK (length(trim(evidence)) BETWEEN 5 AND 4000),
    CHECK (length(trim(remarks)) BETWEEN 5 AND 4000)
);

CREATE TABLE "HrPerformanceAppraisal" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "cycleId" UUID NOT NULL REFERENCES "HrPerformanceCycle"(id),
    "employeeId" UUID NOT NULL REFERENCES "HrEmployee"(id),
    "locationId" UUID NOT NULL REFERENCES "Location"(id),
    "weightedScoreBasisPoints" INTEGER NOT NULL,
    strengths TEXT NOT NULL,
    "improvementAreas" TEXT NOT NULL,
    "developmentPlan" TEXT NOT NULL,
    "finalizedById" UUID NOT NULL REFERENCES "User"(id),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ("weightedScoreBasisPoints" BETWEEN 2000 AND 10000),
    CHECK (length(trim(strengths)) BETWEEN 5 AND 4000),
    CHECK (length(trim("improvementAreas")) BETWEEN 5 AND 4000),
    CHECK (length(trim("developmentPlan")) BETWEEN 5 AND 4000),
    UNIQUE ("cycleId","employeeId")
);

CREATE TABLE "HrPerformanceAcknowledgement" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "appraisalId" UUID NOT NULL UNIQUE
        REFERENCES "HrPerformanceAppraisal"(id),
    "employeeUserId" UUID NOT NULL REFERENCES "User"(id),
    feedback TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (length(trim(feedback)) BETWEEN 1 AND 4000)
);

CREATE TABLE "HrPerformanceDevelopmentAction" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "appraisalId" UUID NOT NULL
        REFERENCES "HrPerformanceAppraisal"(id),
    title TEXT NOT NULL,
    "successMeasure" TEXT NOT NULL,
    "dueOn" DATE NOT NULL,
    "assignedById" UUID NOT NULL REFERENCES "User"(id),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (length(trim(title)) BETWEEN 3 AND 200),
    CHECK (length(trim("successMeasure")) BETWEEN 5 AND 2000)
);

CREATE TABLE "HrPerformanceDevelopmentCompletion" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "actionId" UUID NOT NULL UNIQUE
        REFERENCES "HrPerformanceDevelopmentAction"(id),
    evidence TEXT NOT NULL,
    "completedById" UUID NOT NULL REFERENCES "User"(id),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (length(trim(evidence)) BETWEEN 5 AND 4000)
);

CREATE FUNCTION r13e_performance_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Performance history is immutable';
END;
$$;

DO $$
DECLARE
    table_name TEXT;
BEGIN
    FOREACH table_name IN ARRAY ARRAY[
        'HrPerformanceCycle',
        'HrPerformanceCycleClosure',
        'HrPerformanceObjective',
        'HrPerformanceAssessment',
        'HrPerformanceAppraisal',
        'HrPerformanceAcknowledgement',
        'HrPerformanceDevelopmentAction',
        'HrPerformanceDevelopmentCompletion'
    ]
    LOOP
        EXECUTE format(
            'CREATE TRIGGER r13e_performance_immutable
             BEFORE UPDATE OR DELETE ON %I
             FOR EACH ROW EXECUTE FUNCTION
             r13e_performance_immutable()',
            table_name
        );
    END LOOP;
END;
$$;

CREATE FUNCTION r13e_performance_objective_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    employee_row "HrEmployee"%ROWTYPE;
    total_weight INTEGER;
BEGIN
    PERFORM 1 FROM "HrPerformanceCycle"
    WHERE id=NEW."cycleId" FOR UPDATE;

    IF EXISTS (
        SELECT 1 FROM "HrPerformanceCycleClosure"
        WHERE "cycleId"=NEW."cycleId"
    ) THEN
        RAISE EXCEPTION 'Performance cycle is closed';
    END IF;

    SELECT * INTO STRICT employee_row
    FROM "HrEmployee"
    WHERE id=NEW."employeeId";

    IF employee_row."locationId"<>NEW."locationId"
       OR employee_row.status::TEXT NOT IN ('ACTIVE','PROBATION')
    THEN
        RAISE EXCEPTION 'Employee workplace or eligibility mismatch';
    END IF;

    IF employee_row."userId"=NEW."createdById" THEN
        RAISE EXCEPTION 'Self-assignment is prohibited';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "HrPerformanceAppraisal"
        WHERE "cycleId"=NEW."cycleId"
          AND "employeeId"=NEW."employeeId"
    ) THEN
        RAISE EXCEPTION 'Appraisal already finalized';
    END IF;

    SELECT COALESCE(SUM("weightBasisPoints"),0)::INTEGER
    INTO total_weight
    FROM "HrPerformanceObjective"
    WHERE "cycleId"=NEW."cycleId"
      AND "employeeId"=NEW."employeeId";

    IF total_weight+NEW."weightBasisPoints">10000 THEN
        RAISE EXCEPTION 'Objective weights exceed 100 percent';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13e_performance_objective_integrity
BEFORE INSERT ON "HrPerformanceObjective"
FOR EACH ROW EXECUTE FUNCTION
r13e_performance_objective_guard();

CREATE FUNCTION r13e_performance_assessment_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    objective_row "HrPerformanceObjective"%ROWTYPE;
    employee_user UUID;
BEGIN
    SELECT * INTO STRICT objective_row
    FROM "HrPerformanceObjective"
    WHERE id=NEW."objectiveId";

    PERFORM 1 FROM "HrPerformanceCycle"
    WHERE id=objective_row."cycleId" FOR UPDATE;

    IF EXISTS (
        SELECT 1 FROM "HrPerformanceCycleClosure"
        WHERE "cycleId"=objective_row."cycleId"
    ) THEN
        RAISE EXCEPTION 'Performance cycle is closed';
    END IF;

    SELECT "userId" INTO employee_user
    FROM "HrEmployee"
    WHERE id=objective_row."employeeId";

    IF employee_user=NEW."assessedById" THEN
        RAISE EXCEPTION 'Self-assessment is prohibited';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "HrPerformanceAppraisal"
        WHERE "cycleId"=objective_row."cycleId"
          AND "employeeId"=objective_row."employeeId"
    ) THEN
        RAISE EXCEPTION 'Appraisal already finalized';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13e_performance_assessment_integrity
BEFORE INSERT ON "HrPerformanceAssessment"
FOR EACH ROW EXECUTE FUNCTION
r13e_performance_assessment_guard();

CREATE FUNCTION r13e_performance_appraisal_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    employee_row "HrEmployee"%ROWTYPE;
    total_weight INTEGER;
    objective_count INTEGER;
    assessment_count INTEGER;
    expected_score INTEGER;
BEGIN
    PERFORM 1 FROM "HrPerformanceCycle"
    WHERE id=NEW."cycleId" FOR UPDATE;

    IF EXISTS (
        SELECT 1 FROM "HrPerformanceCycleClosure"
        WHERE "cycleId"=NEW."cycleId"
    ) THEN
        RAISE EXCEPTION 'Performance cycle is closed';
    END IF;

    SELECT * INTO STRICT employee_row
    FROM "HrEmployee"
    WHERE id=NEW."employeeId";

    IF employee_row."locationId"<>NEW."locationId" THEN
        RAISE EXCEPTION 'Employee workplace mismatch';
    END IF;

    IF employee_row."userId"=NEW."finalizedById" THEN
        RAISE EXCEPTION 'Self-finalization is prohibited';
    END IF;

    SELECT
        COUNT(o.id)::INTEGER,
        COUNT(a.id)::INTEGER,
        COALESCE(SUM(o."weightBasisPoints"),0)::INTEGER,
        ROUND(
            COALESCE(
                SUM(o."weightBasisPoints"*a.rating),0
            )::NUMERIC/5
        )::INTEGER
    INTO
        objective_count,
        assessment_count,
        total_weight,
        expected_score
    FROM "HrPerformanceObjective" o
    LEFT JOIN "HrPerformanceAssessment" a
        ON a."objectiveId"=o.id
    WHERE o."cycleId"=NEW."cycleId"
      AND o."employeeId"=NEW."employeeId";

    IF objective_count=0
       OR objective_count<>assessment_count
       OR total_weight<>10000
    THEN
        RAISE EXCEPTION 'Incomplete performance assessment';
    END IF;

    IF expected_score<>NEW."weightedScoreBasisPoints" THEN
        RAISE EXCEPTION 'Appraisal score does not reconcile';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13e_performance_appraisal_integrity
BEFORE INSERT ON "HrPerformanceAppraisal"
FOR EACH ROW EXECUTE FUNCTION
r13e_performance_appraisal_guard();

CREATE FUNCTION r13e_performance_acknowledgement_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    employee_user UUID;
BEGIN
    SELECT e."userId" INTO employee_user
    FROM "HrPerformanceAppraisal" a
    JOIN "HrEmployee" e ON e.id=a."employeeId"
    WHERE a.id=NEW."appraisalId";

    IF employee_user IS NULL
       OR employee_user<>NEW."employeeUserId"
    THEN
        RAISE EXCEPTION 'Employee acknowledgement ownership mismatch';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13e_performance_acknowledgement_integrity
BEFORE INSERT ON "HrPerformanceAcknowledgement"
FOR EACH ROW EXECUTE FUNCTION
r13e_performance_acknowledgement_guard();

CREATE FUNCTION r13e_performance_closure_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM "HrPerformanceCycle"
    WHERE id=NEW."cycleId" FOR UPDATE;

    IF EXISTS (
        SELECT 1 FROM "HrPerformanceObjective" o
        WHERE o."cycleId"=NEW."cycleId"
          AND NOT EXISTS (
              SELECT 1 FROM "HrPerformanceAppraisal" a
              WHERE a."cycleId"=o."cycleId"
                AND a."employeeId"=o."employeeId"
          )
    ) THEN
        RAISE EXCEPTION 'Outstanding employee appraisals';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13e_performance_closure_integrity
BEFORE INSERT ON "HrPerformanceCycleClosure"
FOR EACH ROW EXECUTE FUNCTION
r13e_performance_closure_guard();

CREATE VIEW "HrPerformanceObjectiveRegister" AS
SELECT
    o.*,
    a.id AS "assessmentId",
    a.rating,
    a."createdAt" AS "assessedAt",
    CASE
        WHEN a.id IS NULL THEN 'PENDING'
        ELSE 'ASSESSED'
    END AS "assessmentStatus"
FROM "HrPerformanceObjective" o
LEFT JOIN "HrPerformanceAssessment" a
    ON a."objectiveId"=o.id;

CREATE VIEW "HrPerformanceAppraisalRegister" AS
SELECT
    a.*,
    k.id AS "acknowledgementId",
    k."createdAt" AS "acknowledgedAt",
    CASE
        WHEN k.id IS NULL THEN 'AWAITING_ACKNOWLEDGEMENT'
        ELSE 'ACKNOWLEDGED'
    END AS "acknowledgementStatus"
FROM "HrPerformanceAppraisal" a
LEFT JOIN "HrPerformanceAcknowledgement" k
    ON k."appraisalId"=a.id;

CREATE VIEW "HrPerformanceDevelopmentRegister" AS
SELECT
    d.*,
    a."employeeId",
    a."locationId",
    c.id AS "completionId",
    c."createdAt" AS "completedAt",
    CASE
        WHEN c.id IS NOT NULL THEN 'COMPLETED'
        WHEN d."dueOn" <
            (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::DATE
            THEN 'OVERDUE'
        ELSE 'PENDING'
    END AS status
FROM "HrPerformanceDevelopmentAction" d
JOIN "HrPerformanceAppraisal" a
    ON a.id=d."appraisalId"
LEFT JOIN "HrPerformanceDevelopmentCompletion" c
    ON c."actionId"=d.id;