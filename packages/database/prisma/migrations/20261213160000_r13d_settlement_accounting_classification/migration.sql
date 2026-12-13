BEGIN;

CREATE FUNCTION r13d7h_assert_settlement_classification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    proposal RECORD;

    source_line JSONB;

    amount_value NUMERIC;

    account_role TEXT;

    direction_value TEXT;

    mismatch_count INTEGER;

    expected_gross NUMERIC := 0;

    expected_deductions NUMERIC := 0;

    expected_credit NUMERIC := 0;

    actual_credit NUMERIC := 0;

BEGIN

    SELECT p.*

    INTO STRICT proposal

    FROM "HrPayrollSettlementProposal" p

    JOIN "HrPayrollSettlementApproval" a

        ON a."proposalId" = p."id"

    WHERE a."id" = NEW."approvalId"

    AND a."decision" = 'APPROVED';


    IF jsonb_typeof(
        proposal."calculationEvidence"->'lines'
    ) IS DISTINCT FROM 'array'

    THEN

        RAISE EXCEPTION
            'Settlement calculation evidence required';

    END IF;


    IF jsonb_array_length(
        proposal."calculationEvidence"->'lines'
    ) NOT BETWEEN 1 AND 30

    THEN

        RAISE EXCEPTION
            'Invalid settlement calculation line count';

    END IF;


    FOR source_line IN

        SELECT value

        FROM jsonb_array_elements(
            proposal."calculationEvidence"->'lines'
        )

    LOOP

        IF COALESCE(
            source_line->>'amountPaisa',''
        ) !~ '^[0-9]+$'

        THEN

            RAISE EXCEPTION
                'Invalid settlement source amount';

        END IF;

        amount_value :=
            (source_line->>'amountPaisa')::NUMERIC;

        IF amount_value <= 0 THEN

            RAISE EXCEPTION
                'Settlement source amount must be positive';

        END IF;


        IF source_line->>'kind' = 'EARNING' THEN

            expected_gross :=
                expected_gross + amount_value;

            IF source_line->>'code' NOT IN (

                'OUTSTANDING_SALARY',

                'GRATUITY',

                'LEAVE_ENCASHMENT',

                'COMMISSION',

                'NOTICE_PAY',

                'BONUS',

                'OTHER_EARNINGS'

            )

            OR source_line->>'code' IS NULL

            THEN

                RAISE EXCEPTION
                    'Unsupported settlement earning';

            END IF;


        ELSIF source_line->>'kind' = 'DEDUCTION' THEN

            expected_deductions :=
                expected_deductions + amount_value;

            IF source_line->>'code' = 'CREDIT_RECOVERY'

            THEN

                expected_credit :=
                    expected_credit + amount_value;

            ELSIF source_line->>'code'
                IS DISTINCT FROM 'INCOME_TAX'

            THEN

                RAISE EXCEPTION
                    'Unresolved settlement deduction classification';

            END IF;

        ELSE

            RAISE EXCEPTION
                'Unsupported settlement line direction';

        END IF;

    END LOOP;


    IF expected_gross <> NEW."grossPaisa"

       OR expected_deductions <> NEW."deductionPaisa"

       OR expected_gross - expected_deductions
          <> NEW."netPaisa"

    THEN

        RAISE EXCEPTION
            'Settlement source totals do not reconcile';

    END IF;


    SELECT COALESCE(SUM(r."amountPaisa"),0)

    INTO actual_credit

    FROM "HrPayrollSettlementCreditRecovery" r

    WHERE r."approvalId" = NEW."approvalId";


    IF expected_credit <> actual_credit THEN

        RAISE EXCEPTION
            'Settlement credit source reconciliation failed';

    END IF;


    WITH source_lines AS (

        SELECT

            value->>'kind' AS kind,

            value->>'code' AS code,

            (value->>'amountPaisa')::NUMERIC AS amount

        FROM jsonb_array_elements(
            proposal."calculationEvidence"->'lines'
        )

    ),

    classified AS (

        SELECT

            CASE code

                WHEN 'OUTSTANDING_SALARY'
                    THEN 'PAYROLL_SALARY_EXPENSE'

                WHEN 'GRATUITY'
                    THEN 'PAYROLL_GRATUITY_EXPENSE'

                WHEN 'LEAVE_ENCASHMENT'
                    THEN 'PAYROLL_LEAVE_ENCASHMENT_EXPENSE'

                WHEN 'COMMISSION'
                    THEN 'PAYROLL_COMMISSION_EXPENSE'

                ELSE 'PAYROLL_SETTLEMENT_EXPENSE'

            END AS role,

            amount AS debit,

            0::NUMERIC AS credit

        FROM source_lines

        WHERE kind = 'EARNING'


        UNION ALL


        SELECT

            'PAYROLL_INCOME_TAX_PAYABLE',

            0::NUMERIC,

            amount

        FROM source_lines

        WHERE kind = 'DEDUCTION'

        AND code = 'INCOME_TAX'


        UNION ALL


        SELECT

            CASE a."kind"

                WHEN 'LOAN'
                    THEN 'PAYROLL_LOAN_RECEIVABLE'

                WHEN 'SALARY_ADVANCE'
                    THEN 'PAYROLL_ADVANCE_RECEIVABLE'

                ELSE 'UNSUPPORTED_CREDIT_KIND'

            END,

            0::NUMERIC,

            r."amountPaisa"::NUMERIC

        FROM "HrPayrollSettlementCreditRecovery" r

        JOIN "HrPayrollCreditDisbursement" d

            ON d."id" = r."disbursementId"

        JOIN "HrPayrollCreditAgreement" a

            ON a."id" = d."agreementId"

        WHERE r."approvalId" = NEW."approvalId"


        UNION ALL


        SELECT

            'PAYROLL_SETTLEMENT_PAYABLE',

            0::NUMERIC,

            NEW."netPaisa"::NUMERIC

        WHERE NEW."netPaisa" > 0


        UNION ALL


        SELECT

            'PAYROLL_SETTLEMENT_RECEIVABLE',

            -NEW."netPaisa"::NUMERIC,

            0::NUMERIC

        WHERE NEW."netPaisa" < 0

    ),

    expected AS (

        SELECT

            role,

            SUM(debit) AS debit,

            SUM(credit) AS credit

        FROM classified

        GROUP BY role

    ),

    actual AS (

        SELECT

            value->>'accountRole' AS role,

            SUM(
                (value->>'debitPaisa')::NUMERIC
            ) AS debit,

            SUM(
                (value->>'creditPaisa')::NUMERIC
            ) AS credit

        FROM jsonb_array_elements(NEW."lines")

        GROUP BY value->>'accountRole'

    )

    SELECT COUNT(*)

    INTO mismatch_count

    FROM expected e

    FULL OUTER JOIN actual a

        ON a.role = e.role

    WHERE e.role IS NULL

       OR a.role IS NULL

       OR e.role = 'UNSUPPORTED_CREDIT_KIND'

       OR e.debit IS DISTINCT FROM a.debit

       OR e.credit IS DISTINCT FROM a.credit;


    IF mismatch_count <> 0 THEN

        RAISE EXCEPTION
            'Settlement accounting classification mismatch';

    END IF;


    RETURN NEW;

END;
$$;


CREATE CONSTRAINT TRIGGER
    r13d7h_settlement_classification_required

AFTER INSERT

ON "HrPayrollSettlementAccountingEvent"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r13d7h_assert_settlement_classification();

COMMIT;
