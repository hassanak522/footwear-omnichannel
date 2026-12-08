BEGIN;

CREATE TABLE "R12AccountingPostingReview" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "locationId" UUID NOT NULL
        REFERENCES "Location"("id") ON DELETE RESTRICT,

    "eventType" TEXT NOT NULL,

    "sourceId" UUID NOT NULL,

    "eventAt" TIMESTAMP(3) NOT NULL,

    "cutoverAt" TIMESTAMP(3) NOT NULL,

    "accountMap" JSONB NOT NULL,

    "lines" JSONB NOT NULL DEFAULT '[]'::JSONB,

    "note" TEXT NOT NULL,

    "preparedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK (
        "eventType" IN (
            'WHOLESALE_INVOICE',
            'WHOLESALE_COGS',
            'WHOLESALE_PAYMENT',
            'WHOLESALE_CREDIT_NOTE',
            'WHOLESALE_CREDIT_APPLICATION',
            'WHOLESALE_RETURN_COST',
            'OPERATING_EXPENSE',
            'PETTY_CASH_FUNDING',
            'PETTY_CASH_RETURN',
            'EXPENSE_RECOVERY'
        )
    ),

    CHECK (jsonb_typeof("accountMap") = 'object'),

    CHECK (jsonb_typeof("lines") = 'array'),

    CHECK (length(trim("note")) BETWEEN 20 AND 1000)

);

CREATE INDEX "R12AccountingPostingReview_locationId_eventAt_idx"

ON "R12AccountingPostingReview"("locationId","eventAt");

CREATE INDEX "R12AccountingPostingReview_eventType_sourceId_idx"

ON "R12AccountingPostingReview"("eventType","sourceId");

CREATE TABLE "R12AccountingPostingDecision" (

    "reviewId" UUID PRIMARY KEY
        REFERENCES "R12AccountingPostingReview"("id")
        ON DELETE RESTRICT,

    "decision" TEXT NOT NULL,

    "journalId" UUID UNIQUE
        REFERENCES "FinanceJournal"("id")
        ON DELETE RESTRICT
        DEFERRABLE INITIALLY DEFERRED,

    "note" TEXT NOT NULL,

    "decidedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK (

        (
            "decision" = 'POSTED'
            AND "journalId" IS NOT NULL
        )

        OR

        (
            "decision" = 'REJECTED'
            AND "journalId" IS NULL
        )

    ),

    CHECK (length(trim("note")) BETWEEN 20 AND 1000)

);

CREATE TRIGGER r12_accounting_review_immutable

BEFORE UPDATE OR DELETE

ON "R12AccountingPostingReview"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_accounting_decision_immutable

BEFORE UPDATE OR DELETE

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_history_immutable();

CREATE VIEW "R12AccountingReviewRegister" AS

SELECT

    r.*,

    COALESCE(d."decision",'PENDING') AS "status",

    d."journalId",

    d."note" AS "decisionNote",

    d."decidedById",

    d."createdAt" AS "decidedAt"

FROM "R12AccountingPostingReview" r

LEFT JOIN "R12AccountingPostingDecision" d

    ON d."reviewId" = r."id";

-- ==========================================================
-- AUTHORITATIVE ACCOUNTING LINE SNAPSHOT
-- ==========================================================

CREATE FUNCTION r12_accounting_mapped_lines(

    p_type TEXT,

    p_source UUID,

    p_location UUID,

    p_map JSONB

)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE

    e RECORD;

    v_lines JSONB;

    v_count INTEGER;

    v_distinct INTEGER;

    v_debit NUMERIC;

    v_credit NUMERIC;

BEGIN

    SELECT *

    INTO STRICT e

    FROM "R12AccountingEventRegister"

    WHERE "eventType" = p_type

      AND "sourceId" = p_source

      AND "locationId" = p_location;

    IF e."evidenceState" <> 'EVIDENCE_PRESENT' THEN

        RAISE EXCEPTION
            'Authoritative accounting evidence unavailable';

    END IF;

    IF e."amount" <= 0

       OR e."secondaryAmount" < 0

       OR e."secondaryAmount" > e."amount" THEN

        RAISE EXCEPTION 'Invalid economic event amount';

    END IF;

    IF jsonb_typeof(p_map) IS DISTINCT FROM 'object' THEN

        RAISE EXCEPTION 'Invalid accounting mapping';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "R12AccountingProposedLine" l

        WHERE l."eventType" = p_type

          AND l."sourceId" = p_source

          AND l."locationId" = p_location

          AND (

              COALESCE(
                  p_map ->> l."accountRole",
                  ''
              ) !~ '^[A-Za-z0-9_-]{2,32}$'

              OR l."debit" < 0

              OR l."credit" < 0

              OR l."debit" > 999999999999.99

              OR l."credit" > 999999999999.99

              OR (

                  l."debit" > 0
                  AND l."credit" > 0

              )

              OR (

                  l."debit" = 0
                  AND l."credit" = 0

              )

          )

    ) THEN

        RAISE EXCEPTION
            'Invalid or missing mapped account code';

    END IF;

    SELECT

        COUNT(*),

        COUNT(DISTINCT lower(
            p_map ->> l."accountRole"
        )),

        COALESCE(SUM(l."debit"),0),

        COALESCE(SUM(l."credit"),0),

        jsonb_agg(

            jsonb_build_object(

                'lineNumber',l."lineNumber",

                'accountRole',l."accountRole",

                'accountCode',
                    p_map ->> l."accountRole",

                'debit',l."debit"::TEXT,

                'credit',l."credit"::TEXT

            )

            ORDER BY l."lineNumber"

        )

    INTO

        v_count,

        v_distinct,

        v_debit,

        v_credit,

        v_lines

    FROM "R12AccountingProposedLine" l

    WHERE l."eventType" = p_type

      AND l."sourceId" = p_source

      AND l."locationId" = p_location;

    IF v_count < 2

       OR v_count > 50

       OR v_distinct <> v_count

       OR v_debit <= 0

       OR v_debit <> v_credit

       OR v_debit <> ROUND(e."amount",2) THEN

        RAISE EXCEPTION
            'Accounting proposal is not balanced or contains conflicting account mappings';

    END IF;

    RETURN v_lines;

END;
$$;

-- ==========================================================
-- HISTORICAL AND CLOSED-PERIOD PROTECTION
-- ==========================================================

CREATE FUNCTION r12_accounting_assert_period(

    p_location UUID,

    p_event_at TIMESTAMP,

    p_cutover TIMESTAMP,

    p_post_at TIMESTAMP

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF p_event_at < p_cutover

       OR p_event_at > p_post_at

       OR p_cutover > p_post_at THEN

        RAISE EXCEPTION
            'Economic event falls outside approved accounting cutover';

    END IF;

    IF date_trunc('month',p_event_at) <>

       date_trunc('month',p_post_at) THEN

        RAISE EXCEPTION
            'Historical-period events require dedicated accounting treatment';

    END IF;

    LOCK TABLE "FinancePeriodLock" IN SHARE MODE;

    IF EXISTS (

        SELECT 1

        FROM "FinancePeriodLock" p

        WHERE p."locationId" = p_location

          AND (

              (
                  p."periodStart" <= p_event_at

                  AND p."periodEnd" >= p_event_at
              )

              OR

              (
                  p."periodStart" <= p_post_at

                  AND p."periodEnd" >= p_post_at
              )

          )

    ) THEN

        RAISE EXCEPTION
            'Source or posting accounting period is locked';

    END IF;

END;
$$;

-- ==========================================================
-- EXISTING JOURNAL AND POSTING BATCH RECONCILIATION
-- ==========================================================

CREATE FUNCTION r12_accounting_assert_unposted(

    p_type TEXT,

    p_source UUID,

    p_location UUID

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    PERFORM pg_advisory_xact_lock(

        hashtext('r12-accounting:' || p_source::TEXT)

    );

    IF EXISTS (

        SELECT 1

        FROM "R12AccountingPostingReview" r

        JOIN "R12AccountingPostingDecision" d

            ON d."reviewId" = r."id"

        WHERE r."eventType" = p_type

          AND r."sourceId" = p_source

          AND r."locationId" = p_location

          AND d."decision" = 'POSTED'

    ) THEN

        RAISE EXCEPTION
            'Economic event already has an authoritative journal';

    END IF;

    -- Existing journals sharing the source identifier
    -- require reconciliation. Properly linked R12 sibling
    -- events, such as invoice revenue and COGS, are excluded.

    IF EXISTS (

        SELECT 1

        FROM "FinanceJournal" j

        WHERE j."locationId" = p_location

          AND lower(trim(j."sourceId")) =
              p_source::TEXT

          AND NOT EXISTS (

              SELECT 1

              FROM "R12AccountingPostingDecision" d

              JOIN "R12AccountingPostingReview" r

                  ON r."id" = d."reviewId"

              WHERE d."journalId" = j."id"

                AND d."decision" = 'POSTED'

                AND r."eventType" <> p_type

                AND r."sourceId" = p_source

                AND r."locationId" = p_location

          )

    ) THEN

        RAISE EXCEPTION
            'Existing journal reconciliation required';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "FinancePostingBatch" b

        WHERE b."locationId" = p_location

          AND b."sourceId" = p_source

    ) THEN

        RAISE EXCEPTION
            'Existing posting batch reconciliation required';

    END IF;

END;
$$;

-- ==========================================================
-- REVIEW CREATION GUARD
-- ==========================================================

CREATE FUNCTION r12_accounting_review_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    e RECORD;

BEGIN

    PERFORM r12_accounting_assert_unposted(

        NEW."eventType",

        NEW."sourceId",

        NEW."locationId"

    );

    IF EXISTS (

        SELECT 1

        FROM "R12AccountingReviewRegister" r

        WHERE r."eventType" = NEW."eventType"

          AND r."sourceId" = NEW."sourceId"

          AND r."locationId" = NEW."locationId"

          AND r."status" = 'PENDING'

    ) THEN

        RAISE EXCEPTION
            'An accounting review is already pending';

    END IF;

    SELECT *

    INTO STRICT e

    FROM "R12AccountingEventRegister"

    WHERE "eventType" = NEW."eventType"

      AND "sourceId" = NEW."sourceId"

      AND "locationId" = NEW."locationId";

    IF NOT EXISTS (

        SELECT 1

        FROM "Location"

        WHERE "id" = NEW."locationId"

          AND "active" = true

    ) THEN

        RAISE EXCEPTION 'Active accounting location required';

    END IF;

    NEW."createdAt" :=

        clock_timestamp() AT TIME ZONE 'UTC';

    NEW."eventAt" := e."eventAt";

    PERFORM r12_accounting_assert_period(

        NEW."locationId",

        NEW."eventAt",

        NEW."cutoverAt",

        NEW."createdAt"

    );

    NEW."lines" := r12_accounting_mapped_lines(

        NEW."eventType",

        NEW."sourceId",

        NEW."locationId",

        NEW."accountMap"

    );

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_accounting_review_guard_trigger

BEFORE INSERT

ON "R12AccountingPostingReview"

FOR EACH ROW

EXECUTE FUNCTION r12_accounting_review_guard();

-- ==========================================================
-- INDEPENDENT JOURNAL POSTING DECISION
-- ==========================================================

CREATE FUNCTION r12_accounting_decision_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    r "R12AccountingPostingReview"%ROWTYPE;

    e RECORD;

    v_lines JSONB;

BEGIN

    SELECT *

    INTO STRICT r

    FROM "R12AccountingPostingReview"

    WHERE "id" = NEW."reviewId"

    FOR UPDATE;

    IF NEW."decidedById" = r."preparedById" THEN

        RAISE EXCEPTION
            'Independent accounting decision required';

    END IF;

    NEW."createdAt" :=

        clock_timestamp() AT TIME ZONE 'UTC';

    IF NEW."decision" = 'REJECTED' THEN

        NEW."journalId" := NULL;

        RETURN NEW;

    END IF;

    SELECT *

    INTO STRICT e

    FROM "R12AccountingEventRegister"

    WHERE "eventType" = r."eventType"

      AND "sourceId" = r."sourceId"

      AND "locationId" = r."locationId";

    IF NEW."decidedById" = e."actorId" THEN

        RAISE EXCEPTION
            'Source transaction actor cannot authorize its journal';

    END IF;

    IF NOT EXISTS (

        SELECT 1 FROM "Location"

        WHERE "id" = r."locationId"

          AND "active" = true

    ) THEN

        RAISE EXCEPTION 'Accounting location is inactive';

    END IF;

    -- Serialize journal creation and reconciliation checks.

    LOCK TABLE "FinanceJournal"
        IN SHARE ROW EXCLUSIVE MODE;

    LOCK TABLE "FinancePostingBatch"
        IN SHARE ROW EXCLUSIVE MODE;

    PERFORM r12_accounting_assert_unposted(

        r."eventType",

        r."sourceId",

        r."locationId"

    );

    PERFORM r12_accounting_assert_period(

        r."locationId",

        r."eventAt",

        r."cutoverAt",

        NEW."createdAt"

    );

    v_lines := r12_accounting_mapped_lines(

        r."eventType",

        r."sourceId",

        r."locationId",

        r."accountMap"

    );

    IF v_lines IS DISTINCT FROM r."lines"

       OR e."eventAt" IS DISTINCT FROM r."eventAt" THEN

        RAISE EXCEPTION
            'Accounting evidence changed after preparation';

    END IF;

    NEW."journalId" := gen_random_uuid();

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_accounting_decision_guard_trigger

BEFORE INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_accounting_decision_guard();

-- ==========================================================
-- RESERVED GENERAL LEDGER NAMESPACE
-- ==========================================================

CREATE FUNCTION r12_accounting_journal_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    r RECORD;

BEGIN

    IF TG_OP <> 'INSERT' THEN

        IF upper(trim(OLD."sourceType"))
               LIKE 'R12_ACCOUNTING_%'

           OR upper(trim(OLD."externalKey"))
               LIKE 'R12_ACCOUNTING:%' THEN

            RAISE EXCEPTION
                'R12 authoritative journals are immutable';

        END IF;

        IF TG_OP = 'DELETE' THEN

            RETURN OLD;

        END IF;

    END IF;

    IF upper(trim(NEW."sourceType"))
           NOT LIKE 'R12_ACCOUNTING_%'

       AND upper(trim(NEW."externalKey"))
           NOT LIKE 'R12_ACCOUNTING:%' THEN

        RETURN NEW;

    END IF;

    IF TG_OP <> 'INSERT' THEN

        RAISE EXCEPTION
            'Existing journal cannot enter reserved accounting namespace';

    END IF;

    SELECT

        x."eventType",

        x."sourceId",

        x."locationId",

        d."decidedById",

        d."createdAt"

    INTO STRICT r

    FROM "R12AccountingPostingDecision" d

    JOIN "R12AccountingPostingReview" x

        ON x."id" = d."reviewId"

    WHERE d."journalId" = NEW."id"

      AND d."decision" = 'POSTED';

    IF NEW."sourceType" IS DISTINCT FROM

           ('R12_ACCOUNTING_' || r."eventType")

       OR NEW."sourceId" IS DISTINCT FROM

           r."sourceId"::TEXT

       OR NEW."externalKey" IS DISTINCT FROM

           (

               'R12_ACCOUNTING:' ||

               r."eventType" || ':' ||

               r."sourceId"::TEXT

           )

       OR NEW."locationId" IS DISTINCT FROM

           r."locationId"

       OR NEW."createdById" IS DISTINCT FROM

           r."decidedById"

       OR NEW."createdAt" IS DISTINCT FROM

           r."createdAt"

       OR NEW."status"::TEXT <> 'POSTED'

       OR NEW."reversedAt" IS NOT NULL

       OR NEW."reversedById" IS NOT NULL

       OR NEW."reversalReason" IS NOT NULL THEN

        RAISE EXCEPTION
            'Authoritative accounting journal identity mismatch';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_accounting_journal_guard_trigger

BEFORE INSERT OR UPDATE OR DELETE

ON "FinanceJournal"

FOR EACH ROW

EXECUTE FUNCTION r12_accounting_journal_guard();

-- ==========================================================
-- IMMUTABLE JOURNAL LINE PROTECTION
-- ==========================================================

CREATE FUNCTION r12_accounting_journal_line_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    v_lines JSONB;

BEGIN

    IF TG_OP <> 'INSERT' THEN

        IF EXISTS (

            SELECT 1

            FROM "FinanceJournal"

            WHERE "id" = OLD."journalId"

              AND "sourceType"
                  LIKE 'R12_ACCOUNTING_%'

        ) THEN

            RAISE EXCEPTION
                'Authoritative accounting lines are immutable';

        END IF;

        IF TG_OP = 'DELETE' THEN

            RETURN OLD;

        END IF;

    END IF;

    IF NOT EXISTS (

        SELECT 1

        FROM "FinanceJournal"

        WHERE "id" = NEW."journalId"

          AND "sourceType"
              LIKE 'R12_ACCOUNTING_%'

    ) THEN

        RETURN NEW;

    END IF;

    IF TG_OP <> 'INSERT' THEN

        RAISE EXCEPTION
            'Existing line cannot enter authoritative journal';

    END IF;

    SELECT r."lines"

    INTO STRICT v_lines

    FROM "R12AccountingPostingDecision" d

    JOIN "R12AccountingPostingReview" r

        ON r."id" = d."reviewId"

    WHERE d."journalId" = NEW."journalId";

    IF NOT EXISTS (

        SELECT 1

        FROM jsonb_array_elements(v_lines) x

        WHERE x ->> 'accountCode' = NEW."accountCode"

          AND (x ->> 'debit')::NUMERIC = NEW."debit"

          AND (x ->> 'credit')::NUMERIC = NEW."credit"

    ) THEN

        RAISE EXCEPTION
            'Journal line does not match approved accounting snapshot';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "FinanceJournalLine"

        WHERE "journalId" = NEW."journalId"

          AND lower("accountCode") =

              lower(NEW."accountCode")

    ) THEN

        RAISE EXCEPTION
            'Approved journal line already exists';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_accounting_journal_line_guard_trigger

BEFORE INSERT OR UPDATE OR DELETE

ON "FinanceJournalLine"

FOR EACH ROW

EXECUTE FUNCTION r12_accounting_journal_line_guard();

-- ==========================================================
-- ATOMIC AUTHORITATIVE JOURNAL GENERATION
-- ==========================================================

CREATE FUNCTION r12_accounting_create_journal()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    r "R12AccountingPostingReview"%ROWTYPE;

    v_count INTEGER;

    v_debit NUMERIC;

    v_credit NUMERIC;

BEGIN

    IF NEW."decision" <> 'POSTED' THEN

        RETURN NEW;

    END IF;

    SELECT *

    INTO STRICT r

    FROM "R12AccountingPostingReview"

    WHERE "id" = NEW."reviewId";

    INSERT INTO "FinanceJournal"(

        "id",

        "locationId",

        "externalKey",

        "description",

        "sourceType",

        "sourceId",

        "status",

        "createdById",

        "createdAt"

    )

    VALUES(

        NEW."journalId",

        r."locationId",

        'R12_ACCOUNTING:' ||

            r."eventType" || ':' ||

            r."sourceId"::TEXT,

        'Verified R12 accounting: ' ||

            r."eventType" ||

            '; source ' || r."sourceId"::TEXT ||

            '; economic event ' || r."eventAt"::TEXT,

        'R12_ACCOUNTING_' || r."eventType",

        r."sourceId"::TEXT,

        'POSTED',

        NEW."decidedById",

        NEW."createdAt"

    );

    INSERT INTO "FinanceJournalLine"(

        "id",

        "journalId",

        "accountCode",

        "description",

        "debit",

        "credit"

    )

    SELECT

        gen_random_uuid(),

        NEW."journalId",

        x ->> 'accountCode',

        x ->> 'accountRole',

        (x ->> 'debit')::NUMERIC,

        (x ->> 'credit')::NUMERIC

    FROM jsonb_array_elements(r."lines") x;

    SELECT

        COUNT(*),

        COALESCE(SUM("debit"),0),

        COALESCE(SUM("credit"),0)

    INTO

        v_count,

        v_debit,

        v_credit

    FROM "FinanceJournalLine"

    WHERE "journalId" = NEW."journalId";

    IF v_count <> jsonb_array_length(r."lines")

       OR v_count < 2

       OR v_debit <= 0

       OR v_debit <> v_credit THEN

        RAISE EXCEPTION
            'Authoritative journal failed final accounting reconciliation';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_accounting_create_journal_trigger

AFTER INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_accounting_create_journal();

COMMIT;