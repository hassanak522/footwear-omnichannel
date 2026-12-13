BEGIN;

CREATE OR REPLACE FUNCTION r13d2_validate_credit_recovery()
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
        evidence."reviewedById",
        evidence."submittedById",
        evidence."calculatedById"
    ) THEN
        RAISE EXCEPTION
            'Independent recovery recognition required';
    END IF;

    IF NEW."recordedById"=evidence."authorizedById" THEN

        IF NEW.evidence IS DISTINCT FROM (
            'ATOMIC_PAYROLL_AUTHORIZATION:'||
            NEW."authorizationId"::TEXT
        ) OR NOT EXISTS (
            SELECT 1
            FROM "HrPayrollAuthorization" a
            WHERE a.id=NEW."authorizationId"
              AND a.xmin::TEXT=
                  (txid_current() % 4294967296)::TEXT
        ) THEN
            RAISE EXCEPTION
                'Atomic recovery must accompany new payroll authorization';
        END IF;

    ELSIF NEW.evidence LIKE
        'ATOMIC_PAYROLL_AUTHORIZATION:%'
    THEN
        RAISE EXCEPTION
            'Reserved atomic recovery evidence reference';
    END IF;

    PERFORM 1
    FROM "HrPayrollCreditDisbursement"
    WHERE id=NEW."disbursementId"
    FOR UPDATE;

    SELECT
        COALESCE((
            SELECT SUM("amountPaisa")
            FROM "HrPayrollCreditRecovery"
            WHERE "disbursementId"=NEW."disbursementId"
        ),0)
        +
        COALESCE((
            SELECT SUM("amountPaisa")
            FROM "HrPayrollSettlementCreditRecovery"
            WHERE "disbursementId"=NEW."disbursementId"
        ),0)
    INTO recovered;

    IF recovered+NEW."amountPaisa">evidence.principal THEN
        RAISE EXCEPTION
            'Recovery exceeds outstanding credit principal';
    END IF;

    RETURN NEW;
END;
$$;


CREATE FUNCTION r13dc22_assert_atomic_recoveries()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollReview" v

        JOIN "HrPayrollSubmission" s
          ON s.id=v."submissionId"

        JOIN "HrPayrollEmployee" e
          ON e."runId"=s."runId"

        JOIN "HrPayrollLine" l
          ON l."payrollEmployeeId"=e.id

        LEFT JOIN "HrPayrollCreditRecovery" c
          ON c."authorizationId"=NEW.id
         AND c."payrollLineId"=l.id

        WHERE v.id=NEW."reviewId"

          AND (
              l.code IN (
                  'LOAN_RECOVERY',
                  'SALARY_ADVANCE_RECOVERY',
                  'CREDIT_RECOVERY'
              )
              OR l."sourceReference"
                 LIKE 'CREDIT_INSTALLMENT:%'
          )

          AND (
              c.id IS NULL
              OR c."amountPaisa"<>l."amountPaisa"
              OR c.currency<>e.currency
              OR c."recordedById"<>NEW."authorizedById"
              OR c.evidence IS DISTINCT FROM (
                  'ATOMIC_PAYROLL_AUTHORIZATION:'||
                  NEW.id::TEXT
              )
          )

    ) THEN

        RAISE EXCEPTION
            'Payroll authorization requires atomic credit recognition';

    END IF;

    RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
    z_r13dc22_atomic_recovery_required

AFTER INSERT ON "HrPayrollAuthorization"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r13dc22_assert_atomic_recoveries();


COMMIT;