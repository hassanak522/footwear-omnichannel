BEGIN;

-- Every financial write must satisfy the operation-specific
-- activation control within its database transaction.

CREATE FUNCTION r13d8b_enforce_financial_operation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    requested_operation TEXT;

    posting_event_type TEXT;

BEGIN

    CASE TG_TABLE_NAME

        WHEN 'HrPayrollAuthorization' THEN

            requested_operation :=
                'PAYROLL_AUTHORIZATION';

        WHEN 'HrPayrollSalaryPayment' THEN

            requested_operation :=
                'SALARY_PAYMENT';

        WHEN 'HrPayrollCreditDisbursement' THEN

            requested_operation :=
                'CREDIT_DISBURSEMENT';

        WHEN 'HrPayrollCreditRecovery' THEN

            requested_operation :=
                'CREDIT_RECOVERY';

        WHEN 'HrPayrollStatutoryLiability' THEN

            requested_operation :=
                'STATUTORY_RECOGNITION';

        WHEN 'HrPayrollStatutoryRemittance' THEN

            requested_operation :=
                'STATUTORY_REMITTANCE';

        WHEN 'HrPayrollSettlementApproval' THEN

            IF NEW."decision"='REJECTED' THEN

                RETURN NEW;

            END IF;

            requested_operation :=
                'SETTLEMENT_APPROVAL';

        WHEN 'HrPayrollSettlementCreditRecovery' THEN

            PERFORM r13d8a_assert_operation_enabled(
                'SETTLEMENT_APPROVAL'
            );

            requested_operation :=
                'CREDIT_RECOVERY';

        WHEN 'HrPayrollSettlementAccountingEvent' THEN

            requested_operation :=
                'SETTLEMENT_APPROVAL';

        WHEN 'HrPayrollSettlementPayment' THEN

            requested_operation :=
                'SETTLEMENT_PAYMENT';

        WHEN 'HrPayrollSettlementReceivableCollection' THEN

            requested_operation :=
                'SETTLEMENT_RECEIVABLE_COLLECTION';

        WHEN 'HrPayrollFundingAllocation' THEN

            requested_operation :=
                'FUNDING_VERIFICATION';

        WHEN 'R12AccountingPostingReview' THEN

            IF left(NEW."eventType",8)<>'PAYROLL_' THEN

                RETURN NEW;

            END IF;

            requested_operation :=
                'ACCOUNTING_POSTING';

        WHEN 'R12AccountingPostingDecision' THEN

            SELECT r."eventType"

            INTO STRICT posting_event_type

            FROM "R12AccountingPostingReview" r

            WHERE r."id"=NEW."reviewId";

            IF left(posting_event_type,8)<>'PAYROLL_'

               OR NEW."decision"<>'POSTED'

            THEN

                RETURN NEW;

            END IF;

            requested_operation :=
                'ACCOUNTING_POSTING';

        ELSE

            RAISE EXCEPTION
                'Unrecognized financial execution boundary: %',
                TG_TABLE_NAME;

    END CASE;


    -- Serialize financial execution and activation changes
    -- against the existing payroll transaction guard.

    UPDATE "HrPayrollWriteGuard"

    SET "version"="version"+1

    WHERE "id"=1;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Payroll financial serialization guard missing';

    END IF;


    PERFORM r13d8a_assert_operation_enabled(
        requested_operation
    );

    RETURN NEW;

END;
$$;


-- Install the same enforcement function on every
-- financial transaction boundary.

DO $$
DECLARE

    target TEXT;

BEGIN

    FOREACH target IN ARRAY ARRAY[

        'HrPayrollAuthorization',

        'HrPayrollSalaryPayment',

        'HrPayrollCreditDisbursement',

        'HrPayrollCreditRecovery',

        'HrPayrollStatutoryLiability',

        'HrPayrollStatutoryRemittance',

        'HrPayrollSettlementApproval',

        'HrPayrollSettlementCreditRecovery',

        'HrPayrollSettlementAccountingEvent',

        'HrPayrollSettlementPayment',

        'HrPayrollSettlementReceivableCollection',

        'HrPayrollFundingAllocation',

        'R12AccountingPostingReview',

        'R12AccountingPostingDecision'

    ]

    LOOP

        IF to_regclass(
            format('%I',target)
        ) IS NULL

        THEN

            RAISE EXCEPTION
                'Required financial table missing: %',
                target;

        END IF;

        EXECUTE format(

            'CREATE TRIGGER
                a0_r13d8b_operation_guard
             BEFORE INSERT ON %I
             FOR EACH ROW
             EXECUTE FUNCTION
                r13d8b_enforce_financial_operation()',

            target

        );

    END LOOP;

END;
$$;


-- Financial operation dependency configuration.
-- These dependencies describe the required release order.

CREATE VIEW "HrPayrollActivationDependency" AS

SELECT *

FROM (

    VALUES

        (
            'PAYROLL_AUTHORIZATION',
            'STATUTORY_RECOGNITION'
        ),

        (
            'SALARY_PAYMENT',
            'PAYROLL_AUTHORIZATION'
        ),

        (
            'SALARY_PAYMENT',
            'FUNDING_VERIFICATION'
        ),

        (
            'CREDIT_DISBURSEMENT',
            'FUNDING_VERIFICATION'
        ),

        (
            'CREDIT_RECOVERY',
            'CREDIT_DISBURSEMENT'
        ),

        (
            'STATUTORY_REMITTANCE',
            'STATUTORY_RECOGNITION'
        ),

        (
            'STATUTORY_REMITTANCE',
            'FUNDING_VERIFICATION'
        ),

        (
            'SETTLEMENT_PAYMENT',
            'SETTLEMENT_APPROVAL'
        ),

        (
            'SETTLEMENT_PAYMENT',
            'FUNDING_VERIFICATION'
        ),

        (
            'SETTLEMENT_RECEIVABLE_COLLECTION',
            'SETTLEMENT_APPROVAL'
        )

) AS dependency(

    "operation",

    "requiredOperation"

);


-- Consolidated release status and dependency visibility.

CREATE VIEW "HrPayrollFinancialReleaseRegister" AS

SELECT

    r.*,

    COALESCE(d."dependencyCount",0)
        AS "dependencyCount",

    COALESCE(d."disabledDependencyCount",0)
        AS "disabledDependencyCount",

    CASE

        WHEN r."executionAuthorized"=FALSE

            THEN 'OPERATION_DISABLED'

        WHEN COALESCE(
            d."disabledDependencyCount",0
        )>0

            THEN 'DEPENDENCY_DISABLED'

        ELSE 'ACTIVATION_READY'

    END::TEXT AS "releaseStatus"

FROM "HrPayrollActivationRegister" r

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "dependencyCount",

        COUNT(*) FILTER (

            WHERE required."executionAuthorized"
                IS DISTINCT FROM TRUE

        ) AS "disabledDependencyCount"

    FROM "HrPayrollActivationDependency" dependency

    LEFT JOIN "HrPayrollActivationRegister" required

        ON required."operation"=
            dependency."requiredOperation"

    WHERE dependency."operation"=r."operation"

) d ON TRUE;


-- Enforce activation dependencies in addition to the
-- operation's own activation decision.

CREATE OR REPLACE FUNCTION
    r13d8a_assert_operation_enabled(
        requested_operation TEXT
    )
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF NOT EXISTS (

        SELECT 1

        FROM "HrPayrollFinancialReleaseRegister" r

        WHERE r."operation"=requested_operation

        AND r."executionAuthorized"=TRUE

        AND r."disabledDependencyCount"=0

    ) THEN

        RAISE EXCEPTION
            'Payroll financial operation or dependency disabled: %',
            requested_operation;

    END IF;

END;
$$;

COMMIT;
