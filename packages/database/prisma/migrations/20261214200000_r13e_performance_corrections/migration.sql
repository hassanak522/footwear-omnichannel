CREATE TABLE "HrPerformanceCorrectionRequest" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "appraisalId" UUID NOT NULL
        REFERENCES "HrPerformanceAppraisal"(id),
    "objectiveId" UUID NOT NULL
        REFERENCES "HrPerformanceObjective"(id),
    "previousRating" INTEGER NOT NULL
        CHECK ("previousRating" BETWEEN 1 AND 5),
    "proposedRating" INTEGER NOT NULL
        CHECK ("proposedRating" BETWEEN 1 AND 5),
    reason TEXT NOT NULL
        CHECK (length(trim(reason)) BETWEEN 5 AND 4000),
    evidence TEXT NOT NULL
        CHECK (length(trim(evidence)) BETWEEN 5 AND 4000),
    "requestedById" UUID NOT NULL REFERENCES "User"(id),
    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,
    CHECK ("previousRating" <> "proposedRating")
);

CREATE INDEX "HrPerformanceCorrectionRequest_appraisal_idx"
    ON "HrPerformanceCorrectionRequest"("appraisalId");

CREATE INDEX "HrPerformanceCorrectionRequest_objective_idx"
    ON "HrPerformanceCorrectionRequest"("objectiveId");

CREATE TABLE "HrPerformanceCorrectionDecision" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "requestId" UUID NOT NULL UNIQUE
        REFERENCES "HrPerformanceCorrectionRequest"(id),
    decision TEXT NOT NULL
        CHECK (decision IN ('APPROVED','REJECTED')),
    reason TEXT NOT NULL
        CHECK (length(trim(reason)) BETWEEN 5 AND 4000),
    "decidedById" UUID NOT NULL REFERENCES "User"(id),
    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "HrPerformanceCorrectionAcknowledgement" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "decisionId" UUID NOT NULL UNIQUE
        REFERENCES "HrPerformanceCorrectionDecision"(id),
    "employeeUserId" UUID NOT NULL REFERENCES "User"(id),
    feedback TEXT NOT NULL
        CHECK (length(trim(feedback)) BETWEEN 1 AND 4000),
    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP
);

DO $$
DECLARE
    table_name TEXT;
BEGIN
    FOREACH table_name IN ARRAY ARRAY[
        'HrPerformanceCorrectionRequest',
        'HrPerformanceCorrectionDecision',
        'HrPerformanceCorrectionAcknowledgement'
    ]
    LOOP
        EXECUTE format(
            'CREATE TRIGGER r13e_correction_immutable
             BEFORE UPDATE OR DELETE ON %I
             FOR EACH ROW EXECUTE FUNCTION
             r13e_performance_immutable()',
            table_name
        );
    END LOOP;
END;
$$;

CREATE VIEW "HrPerformanceEffectiveAssessment" AS
SELECT
    o.id AS "objectiveId",
    o."cycleId",
    o."employeeId",
    o."locationId",
    o."weightBasisPoints",
    s.rating AS "originalRating",
    COALESCE(
        latest."proposedRating",
        s.rating
    ) AS "effectiveRating",
    latest."decisionId" AS "correctionDecisionId"
FROM "HrPerformanceObjective" o
JOIN "HrPerformanceAssessment" s
    ON s."objectiveId"=o.id
LEFT JOIN LATERAL (
    SELECT
        r."proposedRating",
        d.id AS "decisionId"
    FROM "HrPerformanceCorrectionRequest" r
    JOIN "HrPerformanceCorrectionDecision" d
        ON d."requestId"=r.id
    WHERE r."objectiveId"=o.id
        AND d.decision='APPROVED'
    ORDER BY d."createdAt" DESC,d.id DESC
    LIMIT 1
) latest ON TRUE;

CREATE FUNCTION r13e_correction_request_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    appraisal_row "HrPerformanceAppraisal"%ROWTYPE;
    objective_row "HrPerformanceObjective"%ROWTYPE;
    current_rating INTEGER;
BEGIN
    SELECT * INTO STRICT appraisal_row
    FROM "HrPerformanceAppraisal"
    WHERE id=NEW."appraisalId"
    FOR UPDATE;

    SELECT * INTO STRICT objective_row
    FROM "HrPerformanceObjective"
    WHERE id=NEW."objectiveId";

    IF objective_row."cycleId" <>
        appraisal_row."cycleId"
       OR objective_row."employeeId" <>
        appraisal_row."employeeId"
    THEN
        RAISE EXCEPTION
            'Objective does not belong to appraisal';
    END IF;

    SELECT "effectiveRating" INTO STRICT current_rating
    FROM "HrPerformanceEffectiveAssessment"
    WHERE "objectiveId"=NEW."objectiveId";

    IF current_rating <> NEW."previousRating" THEN
        RAISE EXCEPTION
            'Correction rating is no longer current';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "HrPerformanceCorrectionRequest" r
        LEFT JOIN "HrPerformanceCorrectionDecision" d
            ON d."requestId"=r.id
        WHERE r."appraisalId"=NEW."appraisalId"
            AND d.id IS NULL
    ) THEN
        RAISE EXCEPTION
            'Appraisal already has a pending correction';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13e_correction_request_guard
BEFORE INSERT ON "HrPerformanceCorrectionRequest"
FOR EACH ROW EXECUTE FUNCTION
    r13e_correction_request_guard();

CREATE FUNCTION r13e_correction_decision_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    request_row "HrPerformanceCorrectionRequest"%ROWTYPE;
    employee_user UUID;
    current_rating INTEGER;
BEGIN
    SELECT * INTO STRICT request_row
    FROM "HrPerformanceCorrectionRequest"
    WHERE id=NEW."requestId";

    PERFORM 1
    FROM "HrPerformanceAppraisal"
    WHERE id=request_row."appraisalId"
    FOR UPDATE;

    SELECT e."userId" INTO employee_user
    FROM "HrPerformanceAppraisal" p
    JOIN "HrEmployee" e ON e.id=p."employeeId"
    WHERE p.id=request_row."appraisalId";

    IF NEW."decidedById"=request_row."requestedById"
       OR NEW."decidedById"=employee_user
    THEN
        RAISE EXCEPTION
            'Independent correction decision required';
    END IF;

    IF NEW.decision='APPROVED' THEN

        SELECT "effectiveRating" INTO STRICT current_rating
        FROM "HrPerformanceEffectiveAssessment"
        WHERE "objectiveId"=request_row."objectiveId";

        IF current_rating <> request_row."previousRating" THEN
            RAISE EXCEPTION
                'Correction request is stale';
        END IF;

    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13e_correction_decision_guard
BEFORE INSERT ON "HrPerformanceCorrectionDecision"
FOR EACH ROW EXECUTE FUNCTION
    r13e_correction_decision_guard();

CREATE FUNCTION r13e_correction_acknowledgement_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    employee_user UUID;
    decision_value TEXT;
BEGIN
    SELECT
        e."userId",
        d.decision
    INTO STRICT
        employee_user,
        decision_value
    FROM "HrPerformanceCorrectionDecision" d
    JOIN "HrPerformanceCorrectionRequest" r
        ON r.id=d."requestId"
    JOIN "HrPerformanceAppraisal" p
        ON p.id=r."appraisalId"
    JOIN "HrEmployee" e
        ON e.id=p."employeeId"
    WHERE d.id=NEW."decisionId";

    IF decision_value <> 'APPROVED'
       OR employee_user IS DISTINCT FROM
          NEW."employeeUserId"
    THEN
        RAISE EXCEPTION
            'Correction acknowledgement is not authorized';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13e_correction_acknowledgement_guard
BEFORE INSERT ON "HrPerformanceCorrectionAcknowledgement"
FOR EACH ROW EXECUTE FUNCTION
    r13e_correction_acknowledgement_guard();

CREATE VIEW "HrPerformanceCorrectionRegister" AS
SELECT
    r.*,
    p."employeeId",
    p."locationId",
    p."cycleId",
    d.id AS "decisionId",
    d.decision,
    d.reason AS "decisionReason",
    d."decidedById",
    d."createdAt" AS "decidedAt",
    k.id AS "acknowledgementId",
    k.feedback AS "acknowledgementFeedback",
    k."createdAt" AS "acknowledgedAt",
    CASE
        WHEN d.id IS NULL THEN 'PENDING'
        WHEN d.decision='REJECTED' THEN 'REJECTED'
        WHEN k.id IS NULL
            THEN 'AWAITING_ACKNOWLEDGEMENT'
        ELSE 'ACKNOWLEDGED'
    END AS status
FROM "HrPerformanceCorrectionRequest" r
JOIN "HrPerformanceAppraisal" p
    ON p.id=r."appraisalId"
LEFT JOIN "HrPerformanceCorrectionDecision" d
    ON d."requestId"=r.id
LEFT JOIN "HrPerformanceCorrectionAcknowledgement" k
    ON k."decisionId"=d.id;

CREATE VIEW "HrPerformanceEffectiveAppraisal" AS
SELECT
    p.id AS "appraisalId",
    p."employeeId",
    p."locationId",
    p."cycleId",
    p."weightedScoreBasisPoints"
        AS "originalScoreBasisPoints",
    score."effectiveScoreBasisPoints",
    correction."approvedCorrections",
    correction."pendingAcknowledgements"
FROM "HrPerformanceAppraisal" p
JOIN LATERAL (
    SELECT
        ROUND(
            SUM(
                s."weightBasisPoints" *
                s."effectiveRating"
            )::numeric / 5
        )::integer AS "effectiveScoreBasisPoints"
    FROM "HrPerformanceEffectiveAssessment" s
    WHERE s."cycleId"=p."cycleId"
        AND s."employeeId"=p."employeeId"
) score ON TRUE
JOIN LATERAL (
    SELECT
        COUNT(*) FILTER (
            WHERE c.decision='APPROVED'
        )::integer AS "approvedCorrections",
        COUNT(*) FILTER (
            WHERE c.status='AWAITING_ACKNOWLEDGEMENT'
        )::integer AS "pendingAcknowledgements"
    FROM "HrPerformanceCorrectionRegister" c
    WHERE c."appraisalId"=p.id
) correction ON TRUE;
