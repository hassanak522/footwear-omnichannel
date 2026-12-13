BEGIN;

CREATE TABLE "HrPayrollSalaryPayment" (
    "id" UUID PRIMARY KEY,
    "authorizationId" UUID NOT NULL,
    "payrollEmployeeId" UUID NOT NULL,
    "amountPaisa" BIGINT NOT NULL CHECK ("amountPaisa">0),
    "currency" TEXT NOT NULL DEFAULT 'PKR' CHECK ("currency"='PKR'),
    "method" TEXT NOT NULL CHECK ("method" IN ('BANK_TRANSFER','CASH','CHEQUE','OTHER')),
    "paymentReference" TEXT NOT NULL UNIQUE,
    "evidence" TEXT NOT NULL CHECK (length(btrim("evidence")) BETWEEN 10 AND 2000),
    "executedById" UUID NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK (length(btrim("paymentReference")) BETWEEN 3 AND 200),

    FOREIGN KEY ("authorizationId")
      REFERENCES "HrPayrollAuthorization"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    FOREIGN KEY ("payrollEmployeeId")
      REFERENCES "HrPayrollEmployee"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    FOREIGN KEY ("executedById")
      REFERENCES "User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "HrPayrollSalaryPayment_authorizationId_payrollEmployeeId_idx"
ON "HrPayrollSalaryPayment"("authorizationId","payrollEmployeeId");

CREATE TABLE "HrPayrollCreditDisbursement" (
    "id" UUID PRIMARY KEY,
    "agreementId" UUID NOT NULL UNIQUE,
    "amountPaisa" BIGINT NOT NULL CHECK ("amountPaisa">0),
    "currency" TEXT NOT NULL DEFAULT 'PKR' CHECK ("currency"='PKR'),
    "method" TEXT NOT NULL CHECK ("method" IN ('BANK_TRANSFER','CASH','CHEQUE','OTHER')),
    "paymentReference" TEXT NOT NULL UNIQUE,
    "evidence" TEXT NOT NULL CHECK (length(btrim("evidence")) BETWEEN 10 AND 2000),
    "executedById" UUID NOT NULL,
    "disbursedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK (length(btrim("paymentReference")) BETWEEN 3 AND 200),

    FOREIGN KEY ("agreementId")
      REFERENCES "HrPayrollCreditAgreement"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    FOREIGN KEY ("executedById")
      REFERENCES "User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "HrPayrollCreditRecovery" (
    "id" UUID PRIMARY KEY,
    "disbursementId" UUID NOT NULL,
    "authorizationId" UUID NOT NULL,
    "installmentId" UUID NOT NULL UNIQUE,
    "payrollLineId" UUID NOT NULL UNIQUE,
    "amountPaisa" BIGINT NOT NULL CHECK ("amountPaisa">0),
    "currency" TEXT NOT NULL DEFAULT 'PKR' CHECK ("currency"='PKR'),
    "evidence" TEXT NOT NULL CHECK (length(btrim("evidence")) BETWEEN 10 AND 2000),
    "recordedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY ("disbursementId")
      REFERENCES "HrPayrollCreditDisbursement"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    FOREIGN KEY ("authorizationId")
      REFERENCES "HrPayrollAuthorization"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    FOREIGN KEY ("installmentId")
      REFERENCES "HrPayrollCreditInstallment"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    FOREIGN KEY ("payrollLineId")
      REFERENCES "HrPayrollLine"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE,

    FOREIGN KEY ("recordedById")
      REFERENCES "User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "HrPayrollCreditRecovery_disbursementId_idx"
ON "HrPayrollCreditRecovery"("disbursementId");

CREATE INDEX "HrPayrollCreditRecovery_authorizationId_idx"
ON "HrPayrollCreditRecovery"("authorizationId");

-- Reuse the authoritative payroll serialization guard.
-- Reuse existing immutable financial history protection.

DO $$
DECLARE
    table_name TEXT;
BEGIN
    FOREACH table_name IN ARRAY ARRAY[
        'HrPayrollSalaryPayment',
        'HrPayrollCreditDisbursement',
        'HrPayrollCreditRecovery'
    ]
    LOOP
        EXECUTE format(
            'CREATE TRIGGER a_r13d2_serialize
             BEFORE INSERT ON %I
             FOR EACH ROW
             EXECUTE FUNCTION r13d_serialize_payroll_execution()',
            table_name
        );

        EXECUTE format(
            'CREATE TRIGGER r13d2_immutable
             BEFORE UPDATE OR DELETE ON %I
             FOR EACH ROW
             EXECUTE FUNCTION r13d_immutable_financial_history()',
            table_name
        );
    END LOOP;
END;
$$;

-- Salary payments must match an authorized payroll snapshot.

CREATE FUNCTION r13d2_validate_salary_payment()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    evidence RECORD;
    previously_paid NUMERIC;
BEGIN
    SELECT
        a."authorizedById",
        a."createdAt" AS authorized_at,
        v."reviewedById",
        s."submittedById",
        r."calculatedById",
        e."netPaisa",
        e."currency"
    INTO evidence
    FROM "HrPayrollAuthorization" a
    JOIN "HrPayrollReview" v
      ON v.id=a."reviewId"
    JOIN "HrPayrollSubmission" s
      ON s.id=v."submissionId"
    JOIN "HrPayrollRun" r
      ON r.id=s."runId"
    JOIN "HrPayrollEmployee" e
      ON e."runId"=r.id
    WHERE a.id=NEW."authorizationId"
      AND e.id=NEW."payrollEmployeeId";

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Authorized payroll employee snapshot required';
    END IF;

    IF evidence.currency<>NEW.currency THEN
        RAISE EXCEPTION 'Salary currency mismatch';
    END IF;

    IF NEW."executedById" IN (
        evidence."authorizedById",
        evidence."reviewedById",
        evidence."submittedById",
        evidence."calculatedById"
    ) THEN
        RAISE EXCEPTION
            'Independent salary payment executor required';
    END IF;

    IF NEW."paidAt"<evidence.authorized_at
       OR NEW."paidAt">CURRENT_TIMESTAMP
    THEN
        RAISE EXCEPTION 'Invalid salary payment timestamp';
    END IF;

    SELECT COALESCE(SUM("amountPaisa"),0)
    INTO previously_paid
    FROM "HrPayrollSalaryPayment"
    WHERE "payrollEmployeeId"=NEW."payrollEmployeeId";

    IF previously_paid+NEW."amountPaisa">evidence."netPaisa"
    THEN
        RAISE EXCEPTION
            'Salary payment exceeds outstanding liability';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER b_r13d2_salary_payment_guard
BEFORE INSERT ON "HrPayrollSalaryPayment"
FOR EACH ROW
EXECUTE FUNCTION r13d2_validate_salary_payment();

-- Approved credit agreements are not actual disbursements.

CREATE FUNCTION r13d2_validate_credit_disbursement()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    evidence RECORD;
    scheduled_total NUMERIC;
    scheduled_count BIGINT;
BEGIN
    SELECT
        a."principalPaisa",
        a."createdById",
        a.installments,
        a.kind,
        d.decision,
        d."decidedById",
        d."createdAt" AS approved_at,
        e.status AS employee_status
    INTO evidence
    FROM "HrPayrollCreditAgreement" a
    JOIN "HrPayrollCreditDecision" d
      ON d."agreementId"=a.id
    JOIN "HrEmployee" e
      ON e.id=a."employeeId"
    WHERE a.id=NEW."agreementId";

    IF NOT FOUND OR evidence.decision<>'APPROVED' THEN
        RAISE EXCEPTION
            'Approved employee credit agreement required';
    END IF;

    IF evidence.kind NOT IN ('LOAN','SALARY_ADVANCE') THEN
        RAISE EXCEPTION 'Unsupported employee credit kind';
    END IF;

    IF evidence.employee_status NOT IN ('ACTIVE','PROBATION')
    THEN
        RAISE EXCEPTION 'Employee is not eligible for disbursement';
    END IF;

    IF NEW."executedById" IN (
        evidence."createdById",
        evidence."decidedById"
    ) THEN
        RAISE EXCEPTION
            'Independent credit disbursement executor required';
    END IF;

    IF NEW."amountPaisa"<>evidence."principalPaisa" THEN
        RAISE EXCEPTION
            'Disbursement must equal approved credit principal';
    END IF;

    SELECT COUNT(*),COALESCE(SUM("amountPaisa"),0)
    INTO scheduled_count,scheduled_total
    FROM "HrPayrollCreditInstallment"
    WHERE "agreementId"=NEW."agreementId";

    IF scheduled_count<>evidence.installments
       OR scheduled_total<>evidence."principalPaisa"
    THEN
        RAISE EXCEPTION
            'Credit recovery schedule does not reconcile';
    END IF;

    IF NEW."disbursedAt"<evidence.approved_at
       OR NEW."disbursedAt">CURRENT_TIMESTAMP
    THEN
        RAISE EXCEPTION 'Invalid credit disbursement timestamp';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER b_r13d2_credit_disbursement_guard
BEFORE INSERT ON "HrPayrollCreditDisbursement"
FOR EACH ROW
EXECUTE FUNCTION r13d2_validate_credit_disbursement();

-- Recoveries must match the actual disbursement,
-- scheduled installment and authorized payroll line.

CREATE FUNCTION r13d2_validate_credit_recovery()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    evidence RECORD;
    recovered NUMERIC;
BEGIN
    SELECT
        d."amountPaisa" AS principal,
        d."disbursedAt",
        d."executedById",
        c."employeeId",
        c.kind AS credit_kind,
        i."amountPaisa" AS installment_amount,
        l."amountPaisa" AS line_amount,
        l.kind AS line_kind,
        l.code AS line_code,
        l."sourceReference",
        a."authorizedById",
        a."createdAt" AS authorized_at,
        v."reviewedById",
        s."submittedById",
        r."calculatedById"
    INTO evidence
    FROM "HrPayrollCreditDisbursement" d
    JOIN "HrPayrollCreditAgreement" c
      ON c.id=d."agreementId"
    JOIN "HrPayrollCreditInstallment" i
      ON i."agreementId"=c.id
    JOIN "HrPayrollAuthorization" a
      ON a."periodId"=i."periodId"
    JOIN "HrPayrollReview" v
      ON v.id=a."reviewId"
    JOIN "HrPayrollSubmission" s
      ON s.id=v."submissionId"
    JOIN "HrPayrollRun" r
      ON r.id=s."runId"
    JOIN "HrPayrollEmployee" e
      ON e."runId"=r.id
      AND e."employeeId"=c."employeeId"
    JOIN "HrPayrollLine" l
      ON l."payrollEmployeeId"=e.id
    WHERE d.id=NEW."disbursementId"
      AND i.id=NEW."installmentId"
      AND a.id=NEW."authorizationId"
      AND l.id=NEW."payrollLineId";

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Matching funded credit and authorized payroll evidence required';
    END IF;

    IF evidence."disbursedAt">evidence.authorized_at THEN
        RAISE EXCEPTION
            'Credit was not funded before payroll authorization';
    END IF;

    IF evidence.line_kind<>'DEDUCTION'
       OR evidence.line_amount<>NEW."amountPaisa"
       OR evidence.installment_amount<>NEW."amountPaisa"
    THEN
        RAISE EXCEPTION 'Recovery deduction amount mismatch';
    END IF;

    -- Explicit canonical recovery evidence contract.
    -- Payroll calculation must emit this reference before activation.

    IF evidence."sourceReference"<>
        'CREDIT_INSTALLMENT:'||NEW."installmentId"::TEXT
    THEN
        RAISE EXCEPTION
            'Authoritative installment source reference required';
    END IF;

    IF evidence.line_code IS DISTINCT FROM (
        CASE
            WHEN evidence.credit_kind='LOAN'
            THEN 'LOAN_RECOVERY'
            ELSE 'SALARY_ADVANCE_RECOVERY'
        END
    ) THEN
        RAISE EXCEPTION 'Recovery deduction classification mismatch';
    END IF;

    IF NEW."recordedById" IN (
        evidence."authorizedById",
        evidence."reviewedById",
        evidence."submittedById",
        evidence."calculatedById"
    ) THEN
        RAISE EXCEPTION
            'Independent recovery executor required';
    END IF;

    SELECT COALESCE(SUM("amountPaisa"),0)
    INTO recovered
    FROM "HrPayrollCreditRecovery"
    WHERE "disbursementId"=NEW."disbursementId";

    IF recovered+NEW."amountPaisa">evidence.principal THEN
        RAISE EXCEPTION
            'Recovery exceeds outstanding credit principal';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER b_r13d2_credit_recovery_guard
BEFORE INSERT ON "HrPayrollCreditRecovery"
FOR EACH ROW
EXECUTE FUNCTION r13d2_validate_credit_recovery();

-- Prevent reused monetary references across both payment registers.

CREATE FUNCTION r13d2_unique_payment_reference()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "HrPayrollSalaryPayment"
        WHERE lower(btrim("paymentReference"))=
              lower(btrim(NEW."paymentReference"))
    ) OR EXISTS (
        SELECT 1 FROM "HrPayrollCreditDisbursement"
        WHERE lower(btrim("paymentReference"))=
              lower(btrim(NEW."paymentReference"))
    ) THEN
        RAISE EXCEPTION 'Duplicate monetary payment reference';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER c_r13d2_salary_reference_guard
BEFORE INSERT ON "HrPayrollSalaryPayment"
FOR EACH ROW
EXECUTE FUNCTION r13d2_unique_payment_reference();

CREATE TRIGGER c_r13d2_credit_reference_guard
BEFORE INSERT ON "HrPayrollCreditDisbursement"
FOR EACH ROW
EXECUTE FUNCTION r13d2_unique_payment_reference();

-- Authoritative salary liability register.
-- Draft and unapproved payroll is excluded.

CREATE VIEW "HrPayrollSalaryLiabilityView" AS
SELECT
    a.id AS "authorizationId",
    a."periodId",
    e.id AS "payrollEmployeeId",
    e."employeeId",
    e."locationId",
    e.currency,
    e."netPaisa" AS "authorizedPaisa",
    COALESCE(p.paid,0) AS "paidPaisa",
    e."netPaisa"-COALESCE(p.paid,0) AS "outstandingPaisa",
    CASE
        WHEN e."netPaisa"=COALESCE(p.paid,0) THEN 'PAID'
        WHEN COALESCE(p.paid,0)>0 THEN 'PARTIALLY_PAID'
        ELSE 'UNPAID'
    END AS status
FROM "HrPayrollAuthorization" a
JOIN "HrPayrollReview" v
  ON v.id=a."reviewId"
JOIN "HrPayrollSubmission" s
  ON s.id=v."submissionId"
JOIN "HrPayrollEmployee" e
  ON e."runId"=s."runId"
LEFT JOIN LATERAL (
    SELECT SUM(x."amountPaisa") AS paid
    FROM "HrPayrollSalaryPayment" x
    WHERE x."authorizationId"=a.id
      AND x."payrollEmployeeId"=e.id
) p ON TRUE;

-- Credit balances derive from actual monetary execution.

CREATE VIEW "HrPayrollCreditBalanceView" AS
SELECT
    c.id AS "agreementId",
    c."employeeId",
    c.kind,
    c."principalPaisa" AS "requestedPrincipalPaisa",
    COALESCE(d."amountPaisa",0) AS "disbursedPaisa",
    COALESCE(r.recovered,0) AS "recoveredPaisa",
    COALESCE(d."amountPaisa",0)-
        COALESCE(r.recovered,0) AS "outstandingPaisa",
    CASE
        WHEN d.id IS NULL THEN 'NOT_DISBURSED'
        WHEN d."amountPaisa"=COALESCE(r.recovered,0)
            THEN 'RECOVERED'
        WHEN COALESCE(r.recovered,0)>0
            THEN 'PARTIALLY_RECOVERED'
        ELSE 'OUTSTANDING'
    END AS "financialStatus"
FROM "HrPayrollCreditAgreement" c
LEFT JOIN "HrPayrollCreditDisbursement" d
  ON d."agreementId"=c.id
LEFT JOIN LATERAL (
    SELECT SUM(x."amountPaisa") AS recovered
    FROM "HrPayrollCreditRecovery" x
    WHERE x."disbursementId"=d.id
) r ON TRUE;

-- Mandatory fail-closed activation protection.
-- Do not activate monetary execution before accounting,
-- reconciliation, permissions and recovery integration.

CREATE FUNCTION r13d2_block_monetary_activation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION
        'Payroll monetary execution is not activated';
END;
$$;

DO $$
DECLARE
    table_name TEXT;
BEGIN
    FOREACH table_name IN ARRAY ARRAY[
        'HrPayrollSalaryPayment',
        'HrPayrollCreditDisbursement',
        'HrPayrollCreditRecovery'
    ]
    LOOP
        EXECUTE format(
            'CREATE TRIGGER z_r13d2_activation_block
             BEFORE INSERT ON %I
             FOR EACH ROW
             EXECUTE FUNCTION r13d2_block_monetary_activation()',
            table_name
        );
    END LOOP;
END;
$$;

COMMIT;
