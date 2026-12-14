BEGIN;

CREATE OR REPLACE FUNCTION r13d4i_block_payroll_posting_review()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN

    IF NEW."eventType" LIKE 'PAYROLL_%' THEN

        PERFORM r13d8a_assert_operation_enabled(
            'ACCOUNTING_POSTING'
        );

        PERFORM r13d4j_assert_accounting_candidate(
            NEW."eventType",
            NEW."sourceId",
            NEW."locationId",
            NEW."accountMap"
        );

    END IF;

    RETURN NEW;

END;
$$;

CREATE OR REPLACE FUNCTION r13d4j_validate_posting_decision()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    review RECORD;
BEGIN

    IF NEW."decision"<>'POSTED' THEN

        RETURN NEW;

    END IF;

    SELECT r.*

    INTO review

    FROM "R12AccountingPostingReview" r

    WHERE r."id"=NEW."reviewId";

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Accounting posting review required';

    END IF;

    IF left(review."eventType",8)<>'PAYROLL_' THEN

        RETURN NEW;

    END IF;

    IF review."preparedById"=NEW."decidedById" THEN

        RAISE EXCEPTION
            'Independent payroll posting decision required';

    END IF;

    PERFORM r13d4j_assert_accounting_candidate(

        review."eventType",

        review."sourceId",

        review."locationId",

        review."accountMap"

    );

    IF EXISTS (

        SELECT 1

        FROM "R13PayrollPostedJournalRegister" p

        WHERE p."eventType"=review."eventType"

        AND p."sourceId"=review."sourceId"

    ) THEN

        RAISE EXCEPTION
            'Duplicate payroll journal recognition';

    END IF;

    -- Existing R12 posting controls remain authoritative.
    -- Payroll posting remains disabled until activation.

    PERFORM r13d8a_assert_operation_enabled(
        'ACCOUNTING_POSTING'
    );

    RETURN NEW;

END;
$$;

CREATE OR REPLACE VIEW "R13PayrollR12EventAdapter" AS

SELECT

    a."eventType"::TEXT AS "eventType",

    a."sourceId"::UUID AS "sourceId",

    a."locationId"::UUID AS "locationId",

    a."eventAt" AS "eventAt",

    i."actorId"::UUID AS "actorId",

    i."reference"::TEXT AS "reference",

    a."amount"::NUMERIC AS "amount",

    CASE

        WHEN a."eventType"='PAYROLL_AUTHORIZATION'

            THEN COALESCE(
                e."deductionPaisa",0
            )::NUMERIC/100

        ELSE 0::NUMERIC

    END AS "secondaryAmount",

    a."channel"::TEXT AS "channel",

    a."category"::TEXT AS "category",

    CASE

        WHEN EXISTS (

            SELECT 1

            FROM "HrPayrollFinancialReleaseRegister" r

            WHERE r.operation='ACCOUNTING_POSTING'

              AND r."executionAuthorized" IS TRUE

              AND r."disabledDependencyCount"=0

              AND r."releaseStatus"='ACTIVATION_READY'

        )

        THEN 'EVIDENCE_PRESENT'::TEXT

        ELSE 'PAYROLL_POSTING_ACTIVATION_REQUIRED'::TEXT

    END
        AS "evidenceState"

FROM "R13PayrollAccountingBridgeReadiness" a

JOIN "R13PayrollAccountingEventIdentity" i

    ON i."eventType"=a."eventType"

    AND i."sourceId"=a."sourceId"

LEFT JOIN "R13PayrollAuthorizedEmployeeEvidence" e

    ON a."eventType"='PAYROLL_AUTHORIZATION'

    AND e."payrollEmployeeId"=a."sourceId"

WHERE a."bridgeStatus"='BRIDGE_READY';

COMMIT;
