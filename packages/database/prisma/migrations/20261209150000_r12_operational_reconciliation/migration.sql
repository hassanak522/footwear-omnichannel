BEGIN;

-- R12-H: Durable operational reconciliation evidence.
-- This migration does not create journals, alter historical
-- transactions or authorize financial period closure.

CREATE TABLE "R12OperationalReconciliationEvidence" (
    "id" UUID PRIMARY KEY,
    "locationId" UUID NOT NULL REFERENCES "Location"("id"),
    "cutoverAt" TIMESTAMP(3) NOT NULL,
    "accountRole" TEXT NOT NULL,
    "accountCode" TEXT NOT NULL,
    "ledgerBalance" NUMERIC(14,2) NOT NULL,
    "operationalBalance" NUMERIC(14,2) NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "evidenceSnapshot" JSONB NOT NULL,
    "note" TEXT NOT NULL,
    "preparedById" UUID NOT NULL REFERENCES "User"("id"),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "R12H_evidence_cutover"
        CHECK (
            "cutoverAt" =
            TIMESTAMP '2026-12-09 07:50:50.450'
        ),

    CONSTRAINT "R12H_evidence_role"
        CHECK ("accountRole" IN (
            'RETAIL_CASH',
            'RETAIL_CARD_CLEARING',
            'RETAIL_OTHER_CLEARING',
            'RETAIL_SETTLEMENT_BANK',
            'ACCOUNTS_RECEIVABLE',
            'PETTY_CASH',
            'ACCOUNTS_PAYABLE',
            'GOODS_RECEIVED_NOT_INVOICED',
            'CUSTOMER_CREDIT_LIABILITY',
            'RETAIL_REFUND_LIABILITY',
            'LANDED_COST_PAYABLE'
        )),

    CONSTRAINT "R12H_evidence_code"
        CHECK (
            "accountCode" ~ '^[A-Za-z0-9_-]{2,32}$'
        ),

    CONSTRAINT "R12H_evidence_reference"
        CHECK (
            char_length(trim("evidenceReference"))
            BETWEEN 3 AND 200
        ),

    CONSTRAINT "R12H_evidence_note"
        CHECK (
            char_length(trim("note"))
            BETWEEN 20 AND 2000
        ),

    CONSTRAINT "R12H_evidence_snapshot"
        CHECK (
            jsonb_typeof("evidenceSnapshot") = 'object'
            AND "evidenceSnapshot" <> '{}'::jsonb
        )
);

CREATE INDEX "R12H_evidence_location_role_idx"
ON "R12OperationalReconciliationEvidence" (
    "locationId",
    "accountRole",
    "cutoverAt"
);

CREATE TABLE "R12OperationalReconciliationDecision" (
    "evidenceId" UUID PRIMARY KEY
        REFERENCES "R12OperationalReconciliationEvidence"("id"),

    "decision" TEXT NOT NULL
        CHECK ("decision" IN ('ACCEPTED','REJECTED')),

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

    "decidedById" UUID NOT NULL REFERENCES "User"("id"),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE FUNCTION r12_h_ledger_balance(
    p_location UUID,
    p_account TEXT,
    p_cutover TIMESTAMP
)
RETURNS NUMERIC
LANGUAGE SQL
STABLE
AS $$
    SELECT COALESCE(
        SUM(l."debit" - l."credit"),
        0
    )
    FROM "FinanceJournal" j
    JOIN "FinanceJournalLine" l
      ON l."journalId" = j."id"
    WHERE j."locationId" = p_location
      AND j."status"::text = 'POSTED'
      AND j."createdAt" <= p_cutover
      AND l."accountCode" = p_account;
$$;

CREATE FUNCTION r12_h_evidence_prepare_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    actual_balance NUMERIC;
BEGIN
    PERFORM r12_g_assert_finance_actor(
        NEW."preparedById",
        NEW."locationId"
    );

    IF NOT EXISTS (
        SELECT 1
        FROM "Location"
        WHERE "id" = NEW."locationId"
          AND "active" = TRUE
    ) THEN
        RAISE EXCEPTION 'Inactive reconciliation location';
    END IF;

    actual_balance := r12_h_ledger_balance(
        NEW."locationId",
        NEW."accountCode",
        NEW."cutoverAt"
    );

    IF actual_balance <> NEW."ledgerBalance" THEN
        RAISE EXCEPTION 'Reconciliation ledger balance mismatch';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_h_evidence_prepare
BEFORE INSERT
ON "R12OperationalReconciliationEvidence"
FOR EACH ROW
EXECUTE FUNCTION r12_h_evidence_prepare_guard();

CREATE FUNCTION r12_h_evidence_decision_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    evidence "R12OperationalReconciliationEvidence"%ROWTYPE;
BEGIN
    SELECT *
    INTO STRICT evidence
    FROM "R12OperationalReconciliationEvidence"
    WHERE "id" = NEW."evidenceId"
    FOR UPDATE;

    PERFORM r12_g_assert_finance_actor(
        NEW."decidedById",
        evidence."locationId"
    );

    IF NEW."decidedById" = evidence."preparedById" THEN
        RAISE EXCEPTION 'Independent reconciliation review required';
    END IF;

    IF NEW."decision" = 'ACCEPTED' THEN

        IF evidence."ledgerBalance" <>
           evidence."operationalBalance" THEN
            RAISE EXCEPTION 'Unresolved reconciliation difference';
        END IF;

        IF r12_h_ledger_balance(
            evidence."locationId",
            evidence."accountCode",
            evidence."cutoverAt"
        ) <> evidence."ledgerBalance" THEN
            RAISE EXCEPTION 'Reconciliation ledger evidence is stale';
        END IF;

        -- Until authoritative operational source adapters
        -- are implemented, submitted evidence cannot be
        -- certified merely because two amounts agree.

        RAISE EXCEPTION
            'Operational source certification is not enabled';

    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_h_evidence_decision
BEFORE INSERT
ON "R12OperationalReconciliationDecision"
FOR EACH ROW
EXECUTE FUNCTION r12_h_evidence_decision_guard();

CREATE TRIGGER r12_h_evidence_immutable
BEFORE UPDATE OR DELETE
ON "R12OperationalReconciliationEvidence"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_h_decision_immutable
BEFORE UPDATE OR DELETE
ON "R12OperationalReconciliationDecision"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

CREATE VIEW "R12OperationalReconciliationRegister" AS
SELECT
    e.*,
    e."operationalBalance" - e."ledgerBalance"
        AS "difference",

    r12_h_ledger_balance(
        e."locationId",
        e."accountCode",
        e."cutoverAt"
    ) AS "currentCutoverLedgerBalance",

    COALESCE(d."decision",'PENDING') AS "reviewStatus",

    d."decidedById",
    d."createdAt" AS "decidedAt",
    d."documentReference" AS "decisionReference",
    d."note" AS "decisionNote",

    FALSE AS "operationalSourceCertified"

FROM "R12OperationalReconciliationEvidence" e
LEFT JOIN "R12OperationalReconciliationDecision" d
  ON d."evidenceId" = e."id";

-- Complete location/account coverage, including locations
-- with no existing journal activity.

CREATE VIEW "R12OpeningReconciliationCoverage" AS
WITH roles("accountRole") AS (
    VALUES
        ('RETAIL_CASH'),
        ('RETAIL_CARD_CLEARING'),
        ('RETAIL_OTHER_CLEARING'),
        ('RETAIL_SETTLEMENT_BANK'),
        ('ACCOUNTS_RECEIVABLE'),
        ('PETTY_CASH'),
        ('ACCOUNTS_PAYABLE'),
        ('GOODS_RECEIVED_NOT_INVOICED'),
        ('CUSTOMER_CREDIT_LIABILITY'),
        ('RETAIL_REFUND_LIABILITY'),
        ('LANDED_COST_PAYABLE')
)
SELECT
    l."id" AS "locationId",
    l."code" AS "locationCode",
    l."name" AS "locationName",
    r."accountRole",

    TIMESTAMP '2026-12-09 07:50:50.450'
        AS "cutoverAt",

    (
        SELECT COUNT(*)::INTEGER
        FROM "R12OperationalReconciliationEvidence" e
        WHERE e."locationId" = l."id"
          AND e."accountRole" = r."accountRole"
    ) AS "evidenceCount",

    FALSE AS "operationalSourceCertified",

    'OPERATIONAL_RECONCILIATION_REQUIRED'::TEXT
        AS "status"

FROM "Location" l
CROSS JOIN roles r
WHERE l."active" = TRUE;

-- Historical activity remains separate from prospective
-- accounting and is never represented as posted by default.

CREATE VIEW "R12CutoverEconomicEventRegister" AS
SELECT
    e.*,

    CASE
        WHEN e."eventAt" <
             TIMESTAMP '2026-12-09 07:50:50.450'
        THEN 'HISTORICAL'
        ELSE 'PROSPECTIVE'
    END AS "cutoverScope",

    EXISTS (
        SELECT 1
        FROM "R12AccountingPostedEvent" p
        WHERE p."locationId" = e."locationId"
          AND p."eventType" = e."eventType"
          AND p."sourceId" = e."sourceId"
    ) AS "authoritativelyPosted",

    EXISTS (
        SELECT 1
        FROM "R12VerifiedHistoricalMatch" h
        WHERE h."locationId" = e."locationId"
          AND h."eventType" = e."eventType"
          AND h."sourceId" = e."sourceId"
    ) AS "verifiedHistoricalMatch"

FROM "R12AccountingEventRegister" e;

COMMIT;