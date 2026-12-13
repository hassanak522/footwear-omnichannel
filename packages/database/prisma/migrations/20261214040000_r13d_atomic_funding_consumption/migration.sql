BEGIN;

CREATE OR REPLACE FUNCTION
    r13dc24b_validate_consumption()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $$
DECLARE

    instruction RECORD;

    source RECORD;

BEGIN

    SELECT

        i.*,

        d."decidedById",

        d."createdAt" AS "decidedAt"

    INTO instruction

    FROM "HrPayrollFundingInstruction" i

    JOIN "HrPayrollFundingInstructionDecision" d
      ON d."instructionId"=i.id

    WHERE i.id=NEW."instructionId"

      AND d.decision='APPROVED';

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Approved funding instruction required';

    END IF;

    IF instruction."eventType"<>NEW."eventType"

       OR instruction."executorId"<>
          NEW."executedById"

       OR instruction."requestedById"=
          NEW."executedById"

       OR instruction."decidedById"=
          NEW."executedById"

       OR instruction."requestedById"=
          instruction."decidedById"

       OR instruction."expiresAt"<=
          (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')

    THEN

        RAISE EXCEPTION
            'Funding instruction execution identity invalid';

    END IF;

    IF NEW."eventType"='PAYROLL_SALARY_PAYMENT'
    THEN

        PERFORM r13d8a_assert_operation_enabled(
            'SALARY_PAYMENT'
        );

        SELECT

            p."payrollEmployeeId" AS target,

            p."amountPaisa" AS amount,

            p.currency,

            p."executedById" AS actor,

            p."paymentReference" AS reference,

            p."paidAt" AS event_at,

            e."locationId" AS location,

            p.method,

            p.xmin::text::bigint AS transaction_id

        INTO source

        FROM "HrPayrollSalaryPayment" p

        JOIN "HrPayrollEmployee" e
          ON e.id=p."payrollEmployeeId"

        WHERE p.id=NEW."sourceId";

    ELSIF NEW."eventType"=
        'PAYROLL_CREDIT_DISBURSEMENT'
    THEN

        PERFORM r13d8a_assert_operation_enabled(
            'CREDIT_DISBURSEMENT'
        );

        SELECT

            p."agreementId" AS target,

            p."amountPaisa" AS amount,

            p.currency,

            p."executedById" AS actor,

            p."paymentReference" AS reference,

            p."disbursedAt" AS event_at,

            instruction."locationId" AS location,

            p.method,

            p.xmin::text::bigint AS transaction_id

        INTO source

        FROM "HrPayrollCreditDisbursement" p

        WHERE p.id=NEW."sourceId";

    ELSIF NEW."eventType"=
        'PAYROLL_STATUTORY_REMITTANCE'
    THEN

        PERFORM r13d8a_assert_operation_enabled(
            'STATUTORY_REMITTANCE'
        );

        SELECT

            p."liabilityId" AS target,

            p."amountPaisa" AS amount,

            p.currency,

            p."remittedById" AS actor,

            p."paymentReference" AS reference,

            p."remittedAt" AS event_at,

            e."locationId" AS location,

            NULL::TEXT AS method,

            p.xmin::text::bigint AS transaction_id

        INTO source

        FROM "HrPayrollStatutoryRemittance" p

        JOIN "HrPayrollStatutoryLiability" l
          ON l.id=p."liabilityId"

        JOIN "HrPayrollEmployee" e
          ON e.id=l."payrollEmployeeId"

        WHERE p.id=NEW."sourceId";

    ELSIF NEW."eventType"=
        'PAYROLL_SETTLEMENT_PAYMENT'
    THEN

        PERFORM r13d8a_assert_operation_enabled(
            'SETTLEMENT_PAYMENT'
        );

        SELECT

            p."approvalId" AS target,

            p."amountPaisa" AS amount,

            p.currency,

            p."paidById" AS actor,

            p."paymentReference" AS reference,

            p."paidAt" AS event_at,

            e."locationId" AS location,

            NULL::TEXT AS method,

            p.xmin::text::bigint AS transaction_id

        INTO source

        FROM "HrPayrollSettlementPayment" p

        JOIN "HrPayrollSettlementAccountingEvent" e
          ON e."approvalId"=p."approvalId"

        WHERE p.id=NEW."sourceId";

    ELSE

        RAISE EXCEPTION
            'Unsupported funding consumption event';

    END IF;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Monetary source unavailable';

    END IF;

    IF source.target IS DISTINCT FROM
        instruction."targetId"

       OR source.amount IS DISTINCT FROM
        instruction."amountPaisa"

       OR source.currency IS DISTINCT FROM 'PKR'

       OR source.actor IS DISTINCT FROM
        NEW."executedById"

       OR source.location IS DISTINCT FROM
        instruction."locationId"

       OR lower(btrim(source.reference))
          IS DISTINCT FROM
          lower(btrim(instruction."fundingReference"))

       OR source.event_at<instruction."decidedAt"

       OR source.event_at>=instruction."expiresAt"

       OR source.event_at>
          (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')

       OR source.transaction_id<>
          (txid_current()%4294967296)

    THEN

        RAISE EXCEPTION
            'Atomic funding consumption evidence mismatch';

    END IF;

    IF source.method IS NOT NULL AND

       NOT (

           (
               source.method='BANK_TRANSFER'
               AND instruction."fundingMethod"='BANK'
           )

           OR

           (
               source.method='CASH'
               AND instruction."fundingMethod"='CASH'
           )

       )

    THEN

        RAISE EXCEPTION
            'Funding method mismatch';

    END IF;

    PERFORM r13d8a_assert_operation_enabled(
        'FUNDING_VERIFICATION'
    );

    RETURN NEW;

END;
$$;

CREATE FUNCTION r13dc24d_require_consumption()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    expected_event TEXT;

    matched_count BIGINT;

BEGIN

    expected_event := CASE TG_TABLE_NAME

        WHEN 'HrPayrollSalaryPayment'
        THEN 'PAYROLL_SALARY_PAYMENT'

        WHEN 'HrPayrollCreditDisbursement'
        THEN 'PAYROLL_CREDIT_DISBURSEMENT'

        WHEN 'HrPayrollStatutoryRemittance'
        THEN 'PAYROLL_STATUTORY_REMITTANCE'

        WHEN 'HrPayrollSettlementPayment'
        THEN 'PAYROLL_SETTLEMENT_PAYMENT'

        ELSE NULL

    END;

    IF expected_event IS NULL THEN

        RAISE EXCEPTION
            'Unsupported atomic monetary source';

    END IF;

    SELECT COUNT(*)

    INTO matched_count

    FROM "HrPayrollFundingInstructionConsumption"

    WHERE "eventType"=expected_event

      AND "sourceId"=NEW.id;

    IF matched_count<>1 THEN

        RAISE EXCEPTION
            'Monetary transaction requires atomic funding consumption';

    END IF;

    RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
    r13dc24d_salary_consumption

AFTER INSERT ON "HrPayrollSalaryPayment"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r13dc24d_require_consumption();

CREATE CONSTRAINT TRIGGER
    r13dc24d_credit_consumption

AFTER INSERT ON "HrPayrollCreditDisbursement"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r13dc24d_require_consumption();

CREATE CONSTRAINT TRIGGER
    r13dc24d_statutory_consumption

AFTER INSERT ON "HrPayrollStatutoryRemittance"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r13dc24d_require_consumption();

CREATE CONSTRAINT TRIGGER
    r13dc24d_settlement_consumption

AFTER INSERT ON "HrPayrollSettlementPayment"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r13dc24d_require_consumption();

COMMIT;