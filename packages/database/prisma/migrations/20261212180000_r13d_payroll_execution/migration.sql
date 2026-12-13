BEGIN;

CREATE TABLE "HrPayrollSubmission" (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "submittedById" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HrPayrollSubmission_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "HrPayrollSubmission_reason_check"
        CHECK (length(btrim("reason")) BETWEEN 3 AND 2000)
);

CREATE UNIQUE INDEX "HrPayrollSubmission_runId_key"
ON "HrPayrollSubmission"("runId");

ALTER TABLE "HrPayrollSubmission"
ADD CONSTRAINT "HrPayrollSubmission_runId_fkey"
FOREIGN KEY ("runId") REFERENCES "HrPayrollRun"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HrPayrollSubmission"
ADD CONSTRAINT "HrPayrollSubmission_submittedById_fkey"
FOREIGN KEY ("submittedById") REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "HrPayrollReview" (
    "id" UUID NOT NULL,
    "submissionId" UUID NOT NULL,
    "reviewedById" UUID NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HrPayrollReview_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "HrPayrollReview_decision_check"
        CHECK ("decision" IN ('APPROVED','REJECTED')),
    CONSTRAINT "HrPayrollReview_reason_check"
        CHECK (length(btrim("reason")) BETWEEN 3 AND 2000)
);

CREATE UNIQUE INDEX "HrPayrollReview_submissionId_key"
ON "HrPayrollReview"("submissionId");

ALTER TABLE "HrPayrollReview"
ADD CONSTRAINT "HrPayrollReview_submissionId_fkey"
FOREIGN KEY ("submissionId") REFERENCES "HrPayrollSubmission"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HrPayrollReview"
ADD CONSTRAINT "HrPayrollReview_reviewedById_fkey"
FOREIGN KEY ("reviewedById") REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "HrPayrollAuthorization" (
    "id" UUID NOT NULL,
    "reviewId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "authorizedById" UUID NOT NULL,
    "grossPaisa" BIGINT NOT NULL,
    "deductionPaisa" BIGINT NOT NULL,
    "netPaisa" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HrPayrollAuthorization_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "HrPayrollAuthorization_amount_check"
        CHECK (
            "grossPaisa" >= 0
            AND "deductionPaisa" >= 0
            AND "netPaisa" >= 0
            AND "grossPaisa" - "deductionPaisa" = "netPaisa"
        ),
    CONSTRAINT "HrPayrollAuthorization_reason_check"
        CHECK (length(btrim("reason")) BETWEEN 3 AND 2000)
);

CREATE UNIQUE INDEX "HrPayrollAuthorization_reviewId_key"
ON "HrPayrollAuthorization"("reviewId");

CREATE UNIQUE INDEX "HrPayrollAuthorization_periodId_key"
ON "HrPayrollAuthorization"("periodId");

ALTER TABLE "HrPayrollAuthorization"
ADD CONSTRAINT "HrPayrollAuthorization_reviewId_fkey"
FOREIGN KEY ("reviewId") REFERENCES "HrPayrollReview"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HrPayrollAuthorization"
ADD CONSTRAINT "HrPayrollAuthorization_periodId_fkey"
FOREIGN KEY ("periodId") REFERENCES "HrPayrollPeriod"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HrPayrollAuthorization"
ADD CONSTRAINT "HrPayrollAuthorization_authorizedById_fkey"
FOREIGN KEY ("authorizedById") REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

-- Immutable financial authorization history.

CREATE FUNCTION r13d_immutable_financial_history()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION
        'Payroll financial history cannot be modified or deleted';
END;
$$;

CREATE TRIGGER r13d_submission_immutable
BEFORE UPDATE OR DELETE ON "HrPayrollSubmission"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE TRIGGER r13d_review_immutable
BEFORE UPDATE OR DELETE ON "HrPayrollReview"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE TRIGGER r13d_authorization_immutable
BEFORE UPDATE OR DELETE ON "HrPayrollAuthorization"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

-- Serialize financial decisions with existing payroll writes.

CREATE FUNCTION r13d_serialize_payroll_execution()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    UPDATE "HrPayrollWriteGuard"
    SET "version" = "version" + 1
    WHERE "id" = 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payroll write guard unavailable';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER a_r13d_serialize_submission
BEFORE INSERT ON "HrPayrollSubmission"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER a_r13d_serialize_review
BEFORE INSERT ON "HrPayrollReview"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER a_r13d_serialize_authorization
BEFORE INSERT ON "HrPayrollAuthorization"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

-- Submission must reference a sealed, current draft.

CREATE FUNCTION r13d_validate_submission()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    selected_run RECORD;
BEGIN
    SELECT * INTO selected_run
    FROM "HrPayrollRun"
    WHERE "id" = NEW."runId";

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payroll run unavailable';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM "HrPayrollRunSeal"
        WHERE "runId" = NEW."runId"
    ) THEN
        RAISE EXCEPTION 'Unsealed payroll cannot be submitted';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "HrPayrollRun"
        WHERE "periodId" = selected_run."periodId"
          AND "version" > selected_run."version"
    ) THEN
        RAISE EXCEPTION 'Superseded payroll cannot be submitted';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "HrPayrollAuthorization"
        WHERE "periodId" = selected_run."periodId"
    ) THEN
        RAISE EXCEPTION 'Payroll period already authorized';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM "HrPayrollEmployee"
        WHERE "runId" = NEW."runId"
    ) THEN
        RAISE EXCEPTION 'Empty payroll cannot be submitted';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13d_submission_guard
BEFORE INSERT ON "HrPayrollSubmission"
FOR EACH ROW
EXECUTE FUNCTION r13d_validate_submission();

-- Review must be independent of preparation and submission.

CREATE FUNCTION r13d_validate_review()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    evidence RECORD;
BEGIN
    SELECT
        s."submittedById",
        r."calculatedById",
        r."periodId",
        r."version"
    INTO evidence
    FROM "HrPayrollSubmission" s
    JOIN "HrPayrollRun" r
      ON r."id" = s."runId"
    WHERE s."id" = NEW."submissionId";

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payroll submission unavailable';
    END IF;

    IF NEW."reviewedById" = evidence."submittedById"
       OR NEW."reviewedById" = evidence."calculatedById"
    THEN
        RAISE EXCEPTION 'Independent payroll review required';
    END IF;

    IF NEW."decision" = 'APPROVED' THEN

        IF EXISTS (
            SELECT 1 FROM "HrPayrollRun"
            WHERE "periodId" = evidence."periodId"
              AND "version" > evidence."version"
        ) THEN
            RAISE EXCEPTION 'Superseded payroll cannot be approved';
        END IF;

        IF EXISTS (
            SELECT 1 FROM "HrPayrollAuthorization"
            WHERE "periodId" = evidence."periodId"
        ) THEN
            RAISE EXCEPTION 'Payroll period already authorized';
        END IF;

    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13d_review_guard
BEFORE INSERT ON "HrPayrollReview"
FOR EACH ROW
EXECUTE FUNCTION r13d_validate_review();

-- Authorization must match approved immutable payroll totals.

CREATE FUNCTION r13d_validate_authorization()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    evidence RECORD;
    totals RECORD;
BEGIN
    SELECT
        v."decision",
        v."reviewedById",
        s."submittedById",
        r."calculatedById",
        r."id" AS run_id,
        r."periodId",
        r."version"
    INTO evidence
    FROM "HrPayrollReview" v
    JOIN "HrPayrollSubmission" s
      ON s."id" = v."submissionId"
    JOIN "HrPayrollRun" r
      ON r."id" = s."runId"
    WHERE v."id" = NEW."reviewId";

    IF NOT FOUND OR evidence."decision" <> 'APPROVED' THEN
        RAISE EXCEPTION 'Approved payroll review required';
    END IF;

    IF NEW."periodId" <> evidence."periodId" THEN
        RAISE EXCEPTION 'Payroll period mismatch';
    END IF;

    IF NEW."authorizedById" = evidence."reviewedById"
       OR NEW."authorizedById" = evidence."submittedById"
       OR NEW."authorizedById" = evidence."calculatedById"
    THEN
        RAISE EXCEPTION 'Independent financial authorizer required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM "HrPayrollRunSeal"
        WHERE "runId" = evidence.run_id
    ) THEN
        RAISE EXCEPTION 'Payroll run seal missing';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "HrPayrollRun"
        WHERE "periodId" = evidence."periodId"
          AND "version" > evidence."version"
    ) THEN
        RAISE EXCEPTION 'Superseded payroll cannot be authorized';
    END IF;

    SELECT
        COUNT(*) AS employee_count,
        COALESCE(SUM("grossPaisa"),0) AS gross,
        COALESCE(SUM("deductionPaisa"),0) AS deductions,
        COALESCE(SUM("netPaisa"),0) AS net
    INTO totals
    FROM "HrPayrollEmployee"
    WHERE "runId" = evidence.run_id;

    IF totals.employee_count = 0 THEN
        RAISE EXCEPTION 'Empty payroll cannot be authorized';
    END IF;

    IF NEW."grossPaisa" <> totals.gross
       OR NEW."deductionPaisa" <> totals.deductions
       OR NEW."netPaisa" <> totals.net
    THEN
        RAISE EXCEPTION 'Payroll authorization totals mismatch';
    END IF;

    -- Financial activation deliberately disabled until
    -- reconciliation, permissions and accounting integration
    -- are implemented in the consolidated R13-D package.

    RAISE EXCEPTION
        'Payroll financial authorization is not activated';

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13d_authorization_guard
BEFORE INSERT ON "HrPayrollAuthorization"
FOR EACH ROW
EXECUTE FUNCTION r13d_validate_authorization();

-- Prevent new payroll versions after financial authorization.

CREATE FUNCTION r13d_protect_authorized_period()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "HrPayrollAuthorization"
        WHERE "periodId" = NEW."periodId"
    ) THEN
        RAISE EXCEPTION
            'Authorized payroll period cannot be recalculated';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r13d_authorized_period_guard
BEFORE INSERT ON "HrPayrollRun"
FOR EACH ROW
EXECUTE FUNCTION r13d_protect_authorized_period();

COMMIT;
