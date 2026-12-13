BEGIN;

-- Extend the existing payroll accounting event pipeline.
-- All existing event types and records remain preserved.

DO $$
DECLARE
    definition TEXT;
BEGIN

    SELECT pg_get_viewdef(
        '"R13PayrollReconciledAccountingEvent"'::REGCLASS,
        FALSE
    )
    INTO definition;

    definition := regexp_replace(
        definition,
        ';[[:space:]]*$',
        ''
    );

    EXECUTE

        'CREATE OR REPLACE VIEW '
        || '"R13PayrollReconciledAccountingEvent" AS '

        || 'SELECT * FROM ('
        || definition
        || ') existing_events '

        || 'UNION ALL '

        || 'SELECT '

        || '"eventType",'
        || '"sourceId",'
        || '"locationId",'
        || '"eventAt",'
        || '"amount",'
        || '"channel",'
        || '"category" '

        || 'FROM "R13SettlementR12EventAdapter"';

END;
$$;


-- Extend the existing reconciled journal-line pipeline.

DO $$
DECLARE
    definition TEXT;
BEGIN

    SELECT pg_get_viewdef(
        '"R13PayrollReconciledAccountingLine"'::REGCLASS,
        FALSE
    )
    INTO definition;

    definition := regexp_replace(
        definition,
        ';[[:space:]]*$',
        ''
    );

    EXECUTE

        'CREATE OR REPLACE VIEW '
        || '"R13PayrollReconciledAccountingLine" AS '

        || 'SELECT * FROM ('
        || definition
        || ') existing_lines '

        || 'UNION ALL SELECT * FROM '
        || '"R13SettlementR12LineAdapter"';

END;
$$;


-- Extend authoritative actor and reference evidence.

DO $$
DECLARE
    definition TEXT;
BEGIN

    SELECT pg_get_viewdef(
        '"R13PayrollAccountingEventIdentity"'::REGCLASS,
        FALSE
    )
    INTO definition;

    definition := regexp_replace(
        definition,
        ';[[:space:]]*$',
        ''
    );

    EXECUTE

        'CREATE OR REPLACE VIEW '
        || '"R13PayrollAccountingEventIdentity" AS '

        || 'SELECT * FROM ('
        || definition
        || ') existing_identity '

        || 'UNION ALL '

        || 'SELECT '

        || '"eventType",'
        || '"sourceId",'
        || '"actorId",'
        || '"reference" '

        || 'FROM "R13SettlementR12EventAdapter"';

END;
$$;


-- Remove the duplicate settlement adapter introduced
-- by the earlier direct R12 integration.
-- Settlement events now flow through the shared pipeline.

DO $$
DECLARE
    definition TEXT;
BEGIN

    SELECT pg_get_viewdef(
        '"R12AccountingEventRegister"'::REGCLASS,
        FALSE
    )
    INTO definition;

    definition := regexp_replace(
        definition,
        ';[[:space:]]*$',
        ''
    );

    EXECUTE

        'CREATE OR REPLACE VIEW '
        || '"R12AccountingEventRegister" AS '

        || 'SELECT * FROM ('
        || definition
        || ') existing_events '

        || 'WHERE "eventType" <> '
        || '''PAYROLL_SETTLEMENT_AUTHORIZATION'' '

        || 'UNION ALL SELECT * FROM '
        || '"R13SettlementR12EventAdapter"';

END;
$$;


DO $$
DECLARE
    definition TEXT;
BEGIN

    SELECT pg_get_viewdef(
        '"R12AccountingProposedLine"'::REGCLASS,
        FALSE
    )
    INTO definition;

    definition := regexp_replace(
        definition,
        ';[[:space:]]*$',
        ''
    );

    EXECUTE

        'CREATE OR REPLACE VIEW '
        || '"R12AccountingProposedLine" AS '

        || 'SELECT * FROM ('
        || definition
        || ') existing_lines '

        || 'WHERE "eventType" <> '
        || '''PAYROLL_SETTLEMENT_AUTHORIZATION'' '

        || 'UNION ALL SELECT * FROM '
        || '"R13SettlementR12LineAdapter"';

END;
$$;


-- Preserve every existing permitted accounting event type
-- while adding settlement authorization.

DO $$
DECLARE
    expression TEXT;
BEGIN

    SELECT pg_get_expr(c.conbin,c.conrelid)

    INTO expression

    FROM pg_constraint c

    WHERE c.conrelid =
        '"R12AccountingPostingReview"'::REGCLASS

    AND c.conname =
        'R12AccountingPostingReview_eventType_check'

    AND c.contype='c';

    IF expression IS NULL THEN

        RAISE EXCEPTION
            'Existing R12 event-type constraint missing';

    END IF;

    ALTER TABLE "R12AccountingPostingReview"

        DROP CONSTRAINT
            "R12AccountingPostingReview_eventType_check";

    EXECUTE

        'ALTER TABLE "R12AccountingPostingReview" '

        || 'ADD CONSTRAINT '
        || '"R12AccountingPostingReview_eventType_check" '

        || 'CHECK (('

        || expression

        || ') OR "eventType" = '

        || '''PAYROLL_SETTLEMENT_AUTHORIZATION'')';

END;
$$;


-- Bind the posting review to the immutable account map
-- originally recorded during settlement approval.

CREATE FUNCTION r13d7i_assert_settlement_posting_map(
    requested_source UUID,
    requested_location UUID,
    requested_map JSONB
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE

    source RECORD;

    item JSONB;

    role_value TEXT;

BEGIN

    SELECT e.*

    INTO STRICT source

    FROM "HrPayrollSettlementAccountingEvent" e

    WHERE e."approvalId"=requested_source

    AND e."locationId"=requested_location;

    IF jsonb_typeof(requested_map)
       IS DISTINCT FROM 'object'
    THEN

        RAISE EXCEPTION
            'Settlement posting account map required';

    END IF;

    FOR item IN

        SELECT value

        FROM jsonb_array_elements(source."lines")

    LOOP

        role_value := item->>'accountRole';

        IF requested_map->>role_value

           IS DISTINCT FROM

           source."accountMap"->>role_value

        THEN

            RAISE EXCEPTION
                'Settlement posting account mapping changed: %',
                role_value;

        END IF;

    END LOOP;

    PERFORM r13d4j_assert_accounting_candidate(

        'PAYROLL_SETTLEMENT_AUTHORIZATION',

        requested_source,

        requested_location,

        requested_map

    );

    PERFORM r12_accounting_assert_period(

        source."locationId",

        source."eventAt",

        source."cutoverAt",

        clock_timestamp() AT TIME ZONE 'UTC'

    );

END;
$$;


CREATE FUNCTION r13d7i_validate_settlement_review()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF NEW."eventType"
       IS DISTINCT FROM
       'PAYROLL_SETTLEMENT_AUTHORIZATION'

    THEN

        RETURN NEW;

    END IF;

    PERFORM r13d7i_assert_settlement_posting_map(

        NEW."sourceId",

        NEW."locationId",

        NEW."accountMap"

    );

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollSettlementAccountingEvent" e

        WHERE e."approvalId"=NEW."sourceId"

        AND (

            e."actorId"=NEW."preparedById"

            OR e."eventAt"<>NEW."eventAt"

            OR e."cutoverAt"<>NEW."cutoverAt"

        )

    ) THEN

        RAISE EXCEPTION
            'Settlement posting review independence or date mismatch';

    END IF;

    RETURN NEW;

END;
$$;


CREATE TRIGGER b_r13d7i_settlement_review_integrity

BEFORE INSERT

ON "R12AccountingPostingReview"

FOR EACH ROW

EXECUTE FUNCTION
    r13d7i_validate_settlement_review();


-- Revalidate the immutable account mapping and
-- financial period at the posting decision boundary.

CREATE FUNCTION r13d7i_validate_settlement_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    review RECORD;

BEGIN

    SELECT r.*

    INTO STRICT review

    FROM "R12AccountingPostingReview" r

    WHERE r."id"=NEW."reviewId";

    IF review."eventType"
       IS DISTINCT FROM
       'PAYROLL_SETTLEMENT_AUTHORIZATION'

       OR NEW."decision"<>'POSTED'

    THEN

        RETURN NEW;

    END IF;

    IF NEW."decidedById"=review."preparedById"

       OR EXISTS (

           SELECT 1

           FROM "HrPayrollSettlementAccountingEvent" e

           WHERE e."approvalId"=review."sourceId"

           AND e."actorId"=NEW."decidedById"

       )

    THEN

        RAISE EXCEPTION
            'Independent settlement posting decision required';

    END IF;

    PERFORM r13d7i_assert_settlement_posting_map(

        review."sourceId",

        review."locationId",

        review."accountMap"

    );

    RETURN NEW;

END;
$$;


CREATE TRIGGER b_r13d7i_settlement_decision_integrity

BEFORE INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION
    r13d7i_validate_settlement_decision();


-- Unified settlement accounting reconciliation.

CREATE VIEW "R13SettlementPostingReconciliation" AS

SELECT

    e."approvalId",

    e."locationId",

    e."eventAt",

    e."grossPaisa",

    e."deductionPaisa",

    e."netPaisa",

    e."amountPaisa",

    c."reconciliationStatus",

    b."bridgeStatus",

    COALESCE(p."postedCount",0)
        AS "postedCount",

    COALESCE(d."dependencyCount",0)
        AS "dependencyCount",

    COALESCE(d."missingDependencyCount",0)
        AS "missingDependencyCount",

    CASE

        WHEN COALESCE(p."postedCount",0)>1

            THEN 'DUPLICATE_POSTING'

        WHEN COALESCE(p."postedCount",0)=1

            THEN 'POSTED'

        WHEN b."bridgeStatus"
            IS DISTINCT FROM 'BRIDGE_READY'

            THEN 'ACCOUNTING_BRIDGE_REQUIRED'

        WHEN COALESCE(
            d."missingDependencyCount",0
        )>0

            THEN 'DEPENDENCY_POSTING_REQUIRED'

        ELSE 'POSTING_ACTIVATION_REQUIRED'

    END::TEXT AS "postingStatus",

    FALSE AS "postingAuthorized"

FROM "HrPayrollSettlementAccountingEvent" e

LEFT JOIN "R13PayrollAccountingCandidateRegister" c

    ON c."eventType"=
        'PAYROLL_SETTLEMENT_AUTHORIZATION'

    AND c."sourceId"=e."approvalId"

    AND c."locationId"=e."locationId"

LEFT JOIN "R13PayrollAccountingBridgeReadiness" b

    ON b."eventType"=
        'PAYROLL_SETTLEMENT_AUTHORIZATION'

    AND b."sourceId"=e."approvalId"

    AND b."locationId"=e."locationId"

LEFT JOIN LATERAL (

    SELECT COUNT(*) AS "postedCount"

    FROM "R13PayrollPostedJournalRegister" j

    WHERE j."eventType"=
        'PAYROLL_SETTLEMENT_AUTHORIZATION'

    AND j."sourceId"=e."approvalId"

    AND j."locationId"=e."locationId"

    AND j."journalStatus"='POSTED'

) p ON TRUE

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "dependencyCount",

        COUNT(*) FILTER (

            WHERE NOT EXISTS (

                SELECT 1

                FROM "R13PayrollPostedJournalRegister" j

                WHERE j."eventType"=
                    x."requiredEventType"

                AND j."sourceId"=
                    x."requiredSourceId"

                AND j."locationId"=e."locationId"

                AND j."journalStatus"='POSTED'

            )

        ) AS "missingDependencyCount"

    FROM "R13PayrollAccountingDependency" x

    WHERE x."eventType"=
        'PAYROLL_SETTLEMENT_AUTHORIZATION'

    AND x."sourceId"=e."approvalId"

) d ON TRUE;

COMMIT;
