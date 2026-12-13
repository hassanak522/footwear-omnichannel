BEGIN;

-- Require approved settlements to have exactly one
-- reconciled accounting event before transaction commit.

CREATE FUNCTION r13d7g_assert_atomic_accounting()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    event_count INTEGER;

BEGIN

    IF NEW."decision" <> 'APPROVED' THEN

        RETURN NEW;

    END IF;

    SELECT COUNT(*)

    INTO event_count

    FROM "HrPayrollSettlementAccountingEvent" e

    WHERE e."approvalId" = NEW."id"

    AND e."actorId" = NEW."approvedById"

    AND e."eventAt" = NEW."createdAt";

    IF event_count <> 1 THEN

        RAISE EXCEPTION
            'Approved settlement requires atomic accounting recognition';

    END IF;

    RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
    r13d7g_atomic_accounting_required

AFTER INSERT

ON "HrPayrollSettlementApproval"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r13d7g_assert_atomic_accounting();


-- Ensure credit recovery records and accounting
-- recognition remain financially consistent.

CREATE FUNCTION r13d7g_assert_credit_accounting()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    expected_loan NUMERIC;

    expected_advance NUMERIC;

    recognized_loan NUMERIC;

    recognized_advance NUMERIC;

BEGIN

    SELECT

        COALESCE(SUM(

            CASE WHEN a."kind" = 'LOAN'

                THEN r."amountPaisa"::NUMERIC

                ELSE 0

            END

        ),0),

        COALESCE(SUM(

            CASE WHEN a."kind" = 'SALARY_ADVANCE'

                THEN r."amountPaisa"::NUMERIC

                ELSE 0

            END

        ),0)

    INTO

        expected_loan,

        expected_advance

    FROM "HrPayrollSettlementCreditRecovery" r

    JOIN "HrPayrollCreditDisbursement" d

        ON d."id" = r."disbursementId"

    JOIN "HrPayrollCreditAgreement" a

        ON a."id" = d."agreementId"

    WHERE r."approvalId" = NEW."approvalId";


    SELECT

        COALESCE(SUM(

            CASE

                WHEN x.value->>'accountRole' =
                    'PAYROLL_LOAN_RECEIVABLE'

                THEN
                    (x.value->>'creditPaisa')::NUMERIC

                ELSE 0

            END

        ),0),

        COALESCE(SUM(

            CASE

                WHEN x.value->>'accountRole' =
                    'PAYROLL_ADVANCE_RECEIVABLE'

                THEN
                    (x.value->>'creditPaisa')::NUMERIC

                ELSE 0

            END

        ),0)

    INTO

        recognized_loan,

        recognized_advance

    FROM jsonb_array_elements(NEW."lines") x(value);


    IF expected_loan <> recognized_loan

       OR expected_advance <> recognized_advance

    THEN

        RAISE EXCEPTION
            'Settlement credit recovery accounting mismatch';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM jsonb_array_elements(NEW."lines") x(value)

        WHERE x.value->>'accountRole' IN (

            'PAYROLL_LOAN_RECEIVABLE',

            'PAYROLL_ADVANCE_RECEIVABLE'

        )

        AND (x.value->>'debitPaisa')::NUMERIC <> 0

    ) THEN

        RAISE EXCEPTION
            'Settlement credit recovery direction mismatch';

    END IF;

    RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
    r13d7g_credit_accounting_required

AFTER INSERT

ON "HrPayrollSettlementAccountingEvent"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r13d7g_assert_credit_accounting();

COMMIT;
