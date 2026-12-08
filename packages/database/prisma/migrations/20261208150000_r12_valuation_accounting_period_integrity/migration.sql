BEGIN;

SET LOCAL search_path = public, pg_catalog;

-- ==========================================================
-- CONSISTENT HALF-OPEN FINANCIAL PERIODS
-- ==========================================================

CREATE OR REPLACE FUNCTION
public.r12_assert_inventory_cost_period_open(
    p_location uuid,
    p_effective_at timestamp without time zone
)
RETURNS void
LANGUAGE plpgsql
AS $function$
BEGIN

    IF p_location IS NULL OR p_effective_at IS NULL THEN

        RAISE EXCEPTION
            'Inventory costing location and effective date required';

    END IF;

    LOCK TABLE "FinancePeriodLock" IN SHARE MODE;

    IF EXISTS (

        SELECT 1
        FROM "FinancePeriodLock"

        WHERE "locationId" = p_location

          AND "periodStart" <= p_effective_at

          AND "periodEnd" > p_effective_at

    ) THEN

        RAISE EXCEPTION
            'Inventory costing period is financially locked';

    END IF;

END;
$function$;


CREATE OR REPLACE FUNCTION
public.r12_expense_assert_period_open(
    p_location uuid,
    p_effective_at timestamp without time zone
)
RETURNS void
LANGUAGE plpgsql
AS $function$
BEGIN

    IF p_location IS NULL OR p_effective_at IS NULL THEN

        RAISE EXCEPTION
            'Expense location and effective date required';

    END IF;

    LOCK TABLE "FinancePeriodLock" IN SHARE MODE;

    IF EXISTS (

        SELECT 1
        FROM "FinancePeriodLock"

        WHERE "locationId" = p_location

          AND "periodStart" <= p_effective_at

          AND "periodEnd" > p_effective_at

    ) THEN

        RAISE EXCEPTION
            'Expense transaction falls within a locked financial period';

    END IF;

END;
$function$;


-- ==========================================================
-- AUTHORITATIVE INVENTORY VALUATION EVIDENCE
-- ==========================================================

CREATE VIEW "R12AccountingValuationEvidence" AS

SELECT

    e.id AS "costEventId",

    e."locationId",

    e."variantId",

    e.type::text AS "valuationType",

    e."requestId",

    e."referenceType",

    e."referenceId",

    e."movementId",

    e."actorId",

    e."createdAt",

    e."quantityBefore",

    e."quantityDelta",

    e."quantityAfter",

    e."valueBefore",

    e."valueDelta",

    e."valueAfter",

    a.id AS "authorizationId",

    a."requestedBy",

    a."approvedBy",

    a."approvedAt",

    a."consumedAt",

    a."documentReference",

    CASE

        WHEN e.type::text = 'OPENING'

            THEN 'INVENTORY_OPENING'

        WHEN e.type::text = 'POSITIVE_ADJUSTMENT'

            THEN 'INVENTORY_POSITIVE_ADJUSTMENT'

        WHEN e."valueDelta" > 0

            THEN 'INVENTORY_REVALUATION_GAIN'

        ELSE 'INVENTORY_REVALUATION_LOSS'

    END AS "eventType",

    abs(e."valueDelta")::numeric AS amount,

    CASE

        WHEN a.id IS NULL

            THEN 'VALUATION_AUTHORIZATION_REQUIRED'

        WHEN a."locationId" IS DISTINCT FROM e."locationId"

          OR a."variantId" IS DISTINCT FROM e."variantId"

            THEN 'VALUATION_AUTHORIZATION_IDENTITY_MISMATCH'

        WHEN a."approvedBy" IS NULL

          OR a."approvedAt" IS NULL

          OR a."consumedAt" IS NULL

          OR a."approvedBy" = a."requestedBy"

          OR a."approvedAt" > e."createdAt"

          OR a."consumedAt" < a."approvedAt"

            THEN 'VALUATION_AUTHORIZATION_REVIEW_REQUIRED'

        WHEN e."actorId" IS NULL

          OR length(btrim(coalesce(
                a."documentReference",''
             ))) < 3

            THEN 'VALUATION_DOCUMENT_REQUIRED'

        WHEN e."quantityBefore" + e."quantityDelta"

                <> e."quantityAfter"

          OR e."valueBefore" + e."valueDelta"

                <> e."valueAfter"

          OR e."quantityBefore" < 0

          OR e."quantityAfter" < 0

          OR e."valueBefore" < 0

          OR e."valueAfter" < 0

            THEN 'VALUATION_LEDGER_RECONCILIATION_REQUIRED'

        WHEN e."valueDelta" = 0

            THEN 'ZERO_VALUE_REVIEW'

        WHEN round(e."valueDelta",2) <> e."valueDelta"

            THEN 'VALUATION_ROUNDING_ALLOCATION_REQUIRED'

        WHEN e.type::text = 'OPENING'

          AND (

              e."quantityBefore" <> 0

              OR e."valueBefore" <> 0

              OR e."quantityDelta" <= 0

              OR e."valueDelta" <= 0

              OR a."openingStockBalanceId" IS NULL

          )

            THEN 'OPENING_BALANCE_EVIDENCE_REQUIRED'

        WHEN e.type::text = 'POSITIVE_ADJUSTMENT'

          AND (

              e."quantityDelta" <= 0

              OR e."valueDelta" <= 0

          )

            THEN 'INVENTORY_GAIN_EVIDENCE_REQUIRED'

        WHEN e.type::text = 'REVALUATION'

          AND (

              e."quantityDelta" <> 0

              OR e."quantityAfter" <= 0

          )

            THEN 'REVALUATION_EVIDENCE_REQUIRED'

        ELSE 'EVIDENCE_PRESENT'

    END AS "evidenceState"

FROM "InventoryCostEvent" e

LEFT JOIN "InventoryValuationAuthorization" a

    ON a."costEventId" = e.id

WHERE e.type::text IN (

    'OPENING',

    'POSITIVE_ADJUSTMENT',

    'REVALUATION'

);


-- ==========================================================
-- INVENTORY VALUATION ACCOUNTING EVENTS
-- ==========================================================

CREATE VIEW "R12AccountingValuationEvent" AS

SELECT

    v."eventType",

    v."costEventId" AS "sourceId",

    v."locationId",

    v."createdAt" AS "eventAt",

    v."actorId",

    coalesce(

        nullif(btrim(v."documentReference"),''),

        v."requestId"

    )::text AS reference,

    v.amount::numeric,

    0::numeric AS "secondaryAmount",

    'INVENTORY'::text AS channel,

    v."valuationType"::text AS category,

    v."evidenceState"

FROM "R12AccountingValuationEvidence" v;


-- ==========================================================
-- BALANCED INVENTORY VALUATION ACCOUNTING LINES
-- ==========================================================

CREATE VIEW "R12AccountingValuationLine" AS

SELECT

    e."eventType",

    e."sourceId",

    e."locationId",

    e."eventAt",

    x."lineNumber",

    x."accountRole",

    x.debit,

    x.credit

FROM "R12AccountingValuationEvent" e

CROSS JOIN LATERAL (

    VALUES

    (

        1,

        CASE

            WHEN e."eventType" =
                'INVENTORY_REVALUATION_LOSS'

            THEN 'INVENTORY_REVALUATION_LOSS'

            ELSE 'INVENTORY'

        END,

        e.amount,

        0::numeric

    ),

    (

        2,

        CASE e."eventType"

            WHEN 'INVENTORY_OPENING'

                THEN 'INVENTORY_OPENING_OFFSET'

            WHEN 'INVENTORY_POSITIVE_ADJUSTMENT'

                THEN 'INVENTORY_GAIN'

            WHEN 'INVENTORY_REVALUATION_GAIN'

                THEN 'INVENTORY_REVALUATION_GAIN'

            WHEN 'INVENTORY_REVALUATION_LOSS'

                THEN 'INVENTORY'

        END,

        0::numeric,

        e.amount

    )

) x("lineNumber","accountRole",debit,credit)

WHERE e."evidenceState" = 'EVIDENCE_PRESENT'

  AND e.amount > 0

  AND x."accountRole" IS NOT NULL;


-- ==========================================================
-- EXTEND EXISTING ACCOUNTING ENGINE
-- Preserve all previously deployed event adapters.
-- ==========================================================

DO $block$
DECLARE

    existing_definition text;

BEGIN

    existing_definition := regexp_replace(

        pg_get_viewdef(
            '"R12AccountingEventRegister"'::regclass,
            false
        ),

        ';[[:space:]]*$',

        ''

    );

    IF existing_definition IS NULL

       OR position(

           '"R12AccountingSettlementEvent"'

           IN existing_definition

       ) = 0

    THEN

        RAISE EXCEPTION
            'Unexpected accounting event baseline';

    END IF;

    EXECUTE

        'CREATE OR REPLACE VIEW '

        || '"R12AccountingEventRegister" AS '

        || existing_definition

        || ' UNION ALL SELECT * '

        || 'FROM "R12AccountingValuationEvent"';

END;
$block$;


DO $block$
DECLARE

    existing_definition text;

BEGIN

    existing_definition := regexp_replace(

        pg_get_viewdef(
            '"R12AccountingProposedLine"'::regclass,
            false
        ),

        ';[[:space:]]*$',

        ''

    );

    IF existing_definition IS NULL

       OR position(

           '"R12AccountingSettlementLine"'

           IN existing_definition

       ) = 0

    THEN

        RAISE EXCEPTION
            'Unexpected proposed accounting line baseline';

    END IF;

    EXECUTE

        'CREATE OR REPLACE VIEW '

        || '"R12AccountingProposedLine" AS '

        || existing_definition

        || ' UNION ALL SELECT * '

        || 'FROM "R12AccountingValuationLine"';

END;
$block$;


-- ==========================================================
-- EXTEND EXISTING EVENT TYPE CONSTRAINT
-- ==========================================================

DO $block$
DECLARE

    old_expression text;

    constraint_name text :=
        'R12AccountingPostingReview_eventType_check';

BEGIN

    SELECT pg_get_expr(c.conbin,c.conrelid)

    INTO STRICT old_expression

    FROM pg_constraint c

    WHERE c.conrelid =
        '"R12AccountingPostingReview"'::regclass

      AND c.conname = constraint_name

      AND c.contype = 'c';

    IF position(

        'EXTERNAL_TENDER_SETTLEMENT'

        IN old_expression

    ) = 0 THEN

        RAISE EXCEPTION
            'Unexpected accounting review constraint';

    END IF;

    EXECUTE format(

        'ALTER TABLE "R12AccountingPostingReview"
         DROP CONSTRAINT %I',

        constraint_name

    );

    EXECUTE format(

        'ALTER TABLE "R12AccountingPostingReview"
         ADD CONSTRAINT %I
         CHECK (
             (%s)
             OR "eventType" IN (
                ''INVENTORY_OPENING'',
                ''INVENTORY_POSITIVE_ADJUSTMENT'',
                ''INVENTORY_REVALUATION_GAIN'',
                ''INVENTORY_REVALUATION_LOSS''
             )
         )',

        constraint_name,

        old_expression

    );

END;
$block$;


-- ==========================================================
-- AUTHORITATIVE VALUATION POSTING GUARD
-- ==========================================================

CREATE FUNCTION r12_f5_valuation_posting_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE

    r "R12AccountingPostingReview"%ROWTYPE;

    v RECORD;

    related_sources text[];

    inventory_code text;

BEGIN

    IF NEW.decision <> 'POSTED' THEN

        RETURN NEW;

    END IF;

    SELECT *

    INTO STRICT r

    FROM "R12AccountingPostingReview"

    WHERE id = NEW."reviewId";


    IF r."eventType" NOT IN (

        'INVENTORY_OPENING',

        'INVENTORY_POSITIVE_ADJUSTMENT',

        'INVENTORY_REVALUATION_GAIN',

        'INVENTORY_REVALUATION_LOSS'

    ) THEN

        RETURN NEW;

    END IF;


    SELECT *

    INTO STRICT v

    FROM "R12AccountingValuationEvidence"

    WHERE "costEventId" = r."sourceId"

      AND "locationId" = r."locationId"

      AND "eventType" = r."eventType";


    IF v."evidenceState" <> 'EVIDENCE_PRESENT' THEN

        RAISE EXCEPTION
            'Authoritative valuation evidence is not eligible';

    END IF;


    IF NEW."decidedById" = v."requestedBy"

       OR NEW."decidedById" = v."approvedBy"

       OR NEW."decidedById" = v."actorId"

    THEN

        RAISE EXCEPTION
            'Independent valuation accounting reviewer required';

    END IF;


    IF position(

        lower(btrim(v."documentReference"))

        IN lower(NEW.note)

    ) = 0 THEN

        RAISE EXCEPTION
            'Accounting approval must reference valuation authorization evidence';

    END IF;


    inventory_code := r."accountMap"->>'INVENTORY';

    IF inventory_code IS NULL

       OR length(btrim(inventory_code)) < 2

    THEN

        RAISE EXCEPTION
            'Approved inventory account mapping required';

    END IF;


    IF EXISTS (

        SELECT 1

        FROM "R12AccountingPostedEvent" p

        WHERE p."locationId" = r."locationId"

          AND p."accountMap" ? 'INVENTORY'

          AND lower(btrim(

                p."accountMap"->>'INVENTORY'

              )) <> lower(btrim(inventory_code))

    ) THEN

        RAISE EXCEPTION
            'Inventory account differs from previously recognized inventory accounting';

    END IF;


    related_sources := array_remove(

        ARRAY[

            v."costEventId"::text,

            v."requestId"::text,

            v."movementId"::text,

            v."referenceId"::text,

            v."authorizationId"::text

        ],

        NULL

    );


    IF EXISTS (

        SELECT 1

        FROM "FinanceJournal" j

        WHERE j."locationId" = r."locationId"

          AND j.id IS DISTINCT FROM NEW."journalId"

          AND j."sourceId"::text = ANY(related_sources)

    ) THEN

        RAISE EXCEPTION
            'Related inventory valuation journal requires reconciliation';

    END IF;


    IF EXISTS (

        SELECT 1

        FROM "FinancePostingBatch" b

        WHERE b."locationId" = r."locationId"

          AND b."sourceId"::text = ANY(related_sources)

    ) THEN

        RAISE EXCEPTION
            'Related inventory posting batch requires reconciliation';

    END IF;


    IF r."eventType" = 'INVENTORY_OPENING' THEN

        -- Opening stock must not be recognized a second time
        -- merely because an operational cost ledger was activated.

        IF position(

            '[OPENING_BALANCE_RECONCILED]'

            IN upper(NEW.note)

        ) = 0 THEN

            RAISE EXCEPTION
                'Documented opening balance reconciliation required';

        END IF;


        IF EXISTS (

            SELECT 1

            FROM "FinanceJournal" j

            JOIN "FinanceJournalLine" l

                ON l."journalId" = j.id

            WHERE j."locationId" = r."locationId"

              AND j.id IS DISTINCT FROM NEW."journalId"

              AND j.status::text = 'POSTED'

              AND lower(btrim(l."accountCode")) =
                  lower(btrim(inventory_code))

              AND NOT EXISTS (

                  SELECT 1

                  FROM "R12AccountingPostedEvent" p

                  WHERE p."journalId" = j.id

                    AND p."eventType" = 'INVENTORY_OPENING'

              )

        ) THEN

            RAISE EXCEPTION
                'Existing inventory ledger requires dedicated opening balance reconciliation';

        END IF;

    END IF;


    RETURN NEW;

END;
$function$;


CREATE TRIGGER r12_f5_valuation_posting_guard

AFTER INSERT
ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_f5_valuation_posting_guard();


-- ==========================================================
-- RECONCILED UNRESOLVED VALUATION REPORTING
-- ==========================================================

DO $block$
DECLARE

    existing_definition text;

BEGIN

    existing_definition := regexp_replace(

        pg_get_viewdef(
            '"R12AccountingUnresolvedEvidence"'::regclass,
            false
        ),

        ';[[:space:]]*$',

        ''

    );

    EXECUTE

        'CREATE OR REPLACE VIEW '

        || '"R12AccountingUnresolvedEvidence" AS '

        || 'SELECT u.* FROM ('

        || existing_definition

        || ') u WHERE NOT ('

        || 'u."sourceType" = ''INVENTORY_VALUATION'' '

        || 'AND EXISTS ('

        || 'SELECT 1 FROM "R12AccountingValuationEvidence" v '

        || 'WHERE v."costEventId" = u."sourceId" '

        || 'AND v."locationId" = u."locationId" '

        || 'AND v."evidenceState" = ''EVIDENCE_PRESENT'' '

        || 'AND (EXISTS ('

        || 'SELECT 1 FROM "R12AccountingPostedEvent" p '

        || 'WHERE p."sourceId" = v."costEventId" '

        || 'AND p."locationId" = v."locationId" '

        || 'AND p."eventType" = v."eventType"'

        || ') OR EXISTS ('

        || 'SELECT 1 FROM "R12VerifiedHistoricalMatch" h '

        || 'WHERE h."sourceId" = v."costEventId" '

        || 'AND h."locationId" = v."locationId" '

        || 'AND h."eventType" = v."eventType"'

        || '))))';

END;
$block$;

COMMIT;