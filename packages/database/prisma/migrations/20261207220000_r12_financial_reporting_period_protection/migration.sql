BEGIN;

-- Existing financial period locks are reused.
-- No new period locks are created by this migration.

CREATE FUNCTION r12_f3_assert_journal_period_open(

    p_location UUID,

    p_effective_at TIMESTAMP

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF p_location IS NULL
       OR p_effective_at IS NULL THEN

        RAISE EXCEPTION
            'Valid journal location and effective date required';

    END IF;

    LOCK TABLE "FinancePeriodLock" IN SHARE MODE;

    IF EXISTS (

        SELECT 1

        FROM "FinancePeriodLock" p

        WHERE p."locationId" = p_location

          AND p."periodStart" <= p_effective_at

          AND p."periodEnd" > p_effective_at

    ) THEN

        RAISE EXCEPTION
            'General ledger journal belongs to a locked financial period';

    END IF;

END;
$$;

CREATE FUNCTION r12_f3_journal_period_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF TG_OP = 'INSERT' THEN

        PERFORM r12_f3_assert_journal_period_open(

            NEW."locationId",

            NEW."createdAt"

        );

        RETURN NEW;

    END IF;

    PERFORM r12_f3_assert_journal_period_open(

        OLD."locationId",

        OLD."createdAt"

    );

    IF TG_OP = 'DELETE' THEN

        RETURN OLD;

    END IF;

    PERFORM r12_f3_assert_journal_period_open(

        NEW."locationId",

        NEW."createdAt"

    );

    IF NEW."status" IS DISTINCT FROM OLD."status"

       AND NEW."status"::TEXT = 'REVERSED' THEN

        PERFORM r12_f3_assert_journal_period_open(

            NEW."locationId",

            clock_timestamp() AT TIME ZONE 'UTC'

        );

        IF NEW."reversedAt" IS NOT NULL THEN

            PERFORM r12_f3_assert_journal_period_open(

                NEW."locationId",

                NEW."reversedAt"

            );

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_f3_journal_period_guard_trigger

BEFORE INSERT OR UPDATE OR DELETE

ON "FinanceJournal"

FOR EACH ROW

EXECUTE FUNCTION r12_f3_journal_period_guard();

-- ==========================================================
-- PROTECTION OF JOURNAL LINES
-- ==========================================================

CREATE FUNCTION r12_f3_journal_line_period_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    j RECORD;

BEGIN

    IF TG_OP <> 'INSERT' THEN

        SELECT

            "locationId",

            "createdAt"

        INTO STRICT j

        FROM "FinanceJournal"

        WHERE "id" = OLD."journalId";

        PERFORM r12_f3_assert_journal_period_open(

            j."locationId",

            j."createdAt"

        );

    END IF;

    IF TG_OP = 'DELETE' THEN

        RETURN OLD;

    END IF;

    SELECT

        "locationId",

        "createdAt"

    INTO STRICT j

    FROM "FinanceJournal"

    WHERE "id" = NEW."journalId";

    PERFORM r12_f3_assert_journal_period_open(

        j."locationId",

        j."createdAt"

    );

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_f3_journal_line_period_guard_trigger

BEFORE INSERT OR UPDATE OR DELETE

ON "FinanceJournalLine"

FOR EACH ROW

EXECUTE FUNCTION r12_f3_journal_line_period_guard();

-- ==========================================================
-- GENERAL LEDGER INTEGRITY REGISTER
-- ==========================================================

CREATE VIEW "R12FinancialJournalIntegrity" AS

SELECT

    j."id" AS "journalId",

    j."locationId",

    j."externalKey",

    j."sourceType",

    j."sourceId",

    j."status"::TEXT AS "status",

    j."createdAt",

    j."reversedAt",

    COUNT(l."id") AS "lineCount",

    COALESCE(SUM(l."debit"),0) AS "debit",

    COALESCE(SUM(l."credit"),0) AS "credit",

    COALESCE(SUM(l."debit"),0)

        - COALESCE(SUM(l."credit"),0)

        AS "difference",

    COUNT(l."id") FILTER (

        WHERE l."debit" < 0

           OR l."credit" < 0

           OR (

               l."debit" = 0

               AND l."credit" = 0

           )

           OR (

               l."debit" > 0

               AND l."credit" > 0

           )

           OR length(trim(l."accountCode")) = 0

    ) AS "invalidLineCount",

    CASE

        WHEN COUNT(l."id") < 2

        THEN 'INSUFFICIENT_JOURNAL_LINES'

        WHEN COUNT(l."id") FILTER (

            WHERE l."debit" < 0

               OR l."credit" < 0

               OR (

                   l."debit" = 0

                   AND l."credit" = 0

               )

               OR (

                   l."debit" > 0

                   AND l."credit" > 0

               )

               OR length(trim(l."accountCode")) = 0

        ) > 0

        THEN 'INVALID_JOURNAL_LINES'

        WHEN COALESCE(SUM(l."debit"),0)

             <> COALESCE(SUM(l."credit"),0)

        THEN 'UNBALANCED_JOURNAL'

        WHEN COALESCE(SUM(l."debit"),0) <= 0

        THEN 'INVALID_JOURNAL_TOTAL'

        ELSE 'BALANCED'

    END::TEXT AS "integrityStatus"

FROM "FinanceJournal" j

LEFT JOIN "FinanceJournalLine" l

    ON l."journalId" = j."id"

GROUP BY j."id";

COMMIT;