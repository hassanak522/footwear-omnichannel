BEGIN;

-- R12-I independent review of submitted reconciliation evidence.
-- Acceptance means documentary evidence reviewed, not automatic
-- certification of an authoritative operational balance.

CREATE TABLE "R12ReconciliationDocumentReview" (
    "evidenceId" UUID PRIMARY KEY
        REFERENCES "R12OperationalReconciliationEvidence"("id"),

    "decision" TEXT NOT NULL
        CHECK ("decision" IN ('REVIEWED','REJECTED')),

    "documentReference" TEXT NOT NULL
        CHECK (
            char_length(trim("documentReference"))
            BETWEEN 3 AND 200
        ),

    "note" TEXT NOT NULL
        CHECK (
            char_length(trim("note"))
            BETWEEN 20 AND 2000
        ),

    "reviewedById" UUID NOT NULL
        REFERENCES "User"("id"),

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP
);

CREATE FUNCTION r12_i_document_review_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    e "R12OperationalReconciliationEvidence"%ROWTYPE;
BEGIN

    SELECT *
    INTO STRICT e
    FROM "R12OperationalReconciliationEvidence"
    WHERE "id" = NEW."evidenceId"
    FOR UPDATE;

    PERFORM r12_g_assert_finance_actor(
        NEW."reviewedById",
        e."locationId"
    );

    IF NEW."reviewedById" = e."preparedById" THEN
        RAISE EXCEPTION
            'Independent documentary review required';
    END IF;

    IF NEW."decision" = 'REVIEWED' THEN

        IF e."ledgerBalance" <> e."operationalBalance" THEN
            RAISE EXCEPTION
                'Unresolved operational balance difference';
        END IF;

        IF r12_h_ledger_balance(
            e."locationId",
            e."accountCode",
            e."cutoverAt"
        ) <> e."ledgerBalance" THEN
            RAISE EXCEPTION
                'Stale ledger evidence';
        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_i_document_review_guard_trigger
BEFORE INSERT
ON "R12ReconciliationDocumentReview"
FOR EACH ROW
EXECUTE FUNCTION r12_i_document_review_guard();

CREATE TRIGGER r12_i_document_review_immutable
BEFORE UPDATE OR DELETE
ON "R12ReconciliationDocumentReview"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

CREATE VIEW "R12ReconciliationDocumentRegister" AS

SELECT
    e.*,

    COALESCE(d."decision",'PENDING')
        AS "documentReviewStatus",

    d."reviewedById",

    d."documentReference"
        AS "reviewDocumentReference",

    d."note" AS "documentReviewNote",

    d."createdAt" AS "documentReviewedAt"

FROM "R12OperationalReconciliationRegister" e

LEFT JOIN "R12ReconciliationDocumentReview" d
    ON d."evidenceId" = e."id";

CREATE VIEW "R12FinalReconciliationReadiness" AS

WITH coverage AS (

    SELECT
        "locationId",
        COUNT(*)::INTEGER AS "requiredRoles"
    FROM "R12OpeningReconciliationCoverage"
    GROUP BY "locationId"

),

documents AS (

    SELECT
        "locationId",

        COUNT(DISTINCT "accountRole")
            FILTER (
                WHERE "documentReviewStatus" = 'REVIEWED'
                  AND "difference" = 0
                  AND "currentCutoverLedgerBalance" =
                      "ledgerBalance"
            )::INTEGER AS "documentReviewedRoles"

    FROM "R12ReconciliationDocumentRegister"

    GROUP BY "locationId"

),

events AS (

    SELECT
        "locationId",

        COUNT(*) FILTER (
            WHERE "cutoverScope" = 'HISTORICAL'
              AND NOT "authoritativelyPosted"
              AND NOT "verifiedHistoricalMatch"
        )::INTEGER AS "unresolvedHistoricalEvents",

        COUNT(*) FILTER (
            WHERE "cutoverScope" = 'PROSPECTIVE'
              AND NOT "authoritativelyPosted"
        )::INTEGER AS "unpostedProspectiveEvents"

    FROM "R12CutoverEconomicEventRegister"

    GROUP BY "locationId"

)

SELECT

    l."id" AS "locationId",
    l."code" AS "locationCode",

    COALESCE(c."requiredRoles",0)
        AS "requiredOpeningRoles",

    COALESCE(d."documentReviewedRoles",0)
        AS "documentReviewedRoles",

    COALESCE(e."unresolvedHistoricalEvents",0)
        AS "unresolvedHistoricalEvents",

    COALESCE(e."unpostedProspectiveEvents",0)
        AS "unpostedProspectiveEvents",

    FALSE AS "operationalBalancesCertified",
    FALSE AS "financialCompletionAuthorized",
    FALSE AS "automaticClosure"

FROM "Location" l

LEFT JOIN coverage c ON c."locationId" = l."id"
LEFT JOIN documents d ON d."locationId" = l."id"
LEFT JOIN events e ON e."locationId" = l."id"

WHERE l."active" = TRUE;

COMMIT;