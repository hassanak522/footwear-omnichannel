BEGIN;

CREATE TABLE "R12OpeningBalanceDeclaration" (
    "id" UUID PRIMARY KEY,
    "locationId" UUID NOT NULL
        REFERENCES "Location"("id") ON DELETE RESTRICT,
    "cutoverAt" TIMESTAMP(3) NOT NULL,
    "accountRole" TEXT NOT NULL,
    "accountCode" TEXT NOT NULL,
    "amount" NUMERIC(14,2) NOT NULL DEFAULT 0,
    "documentReference" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "preparedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,
    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("amount" = 0),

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

    CHECK (length(trim("documentReference")) BETWEEN 3 AND 200),
    CHECK (length(trim("note")) BETWEEN 20 AND 1000)
);

CREATE TABLE "R12OpeningBalanceDecision" (
    "declarationId" UUID PRIMARY KEY
        REFERENCES "R12OpeningBalanceDeclaration"("id")
        ON DELETE RESTRICT,
    "decision" TEXT NOT NULL
        CHECK ("decision" IN ('APPROVED','REJECTED')),
    "documentReference" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "decidedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,
    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK (length(trim("documentReference")) BETWEEN 3 AND 200),
    CHECK (length(trim("note")) BETWEEN 20 AND 1000)
);

CREATE TABLE "R12HistoricalCutoverDeclaration" (
    "id" UUID PRIMARY KEY,
    "locationId" UUID NOT NULL
        REFERENCES "Location"("id") ON DELETE RESTRICT,
    "eventType" TEXT NOT NULL,
    "sourceId" UUID NOT NULL,
    "eventAt" TIMESTAMP(3) NOT NULL,
    "cutoverAt" TIMESTAMP(3) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "documentReference" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "preparedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,
    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("eventAt" < "cutoverAt"),
    CHECK ("eventType" IN (
        'RETAIL_REVENUE',
        'RETAIL_RETURN',
        'RETAIL_REFUND_PAYMENT',
        'RETAIL_COGS',
        'RETAIL_RETURN_COST'
    )),
    CHECK (length(trim("documentReference")) BETWEEN 3 AND 200),
    CHECK (length(trim("note")) BETWEEN 20 AND 1000)
);

CREATE TABLE "R12HistoricalCutoverDecision" (
    "declarationId" UUID PRIMARY KEY
        REFERENCES "R12HistoricalCutoverDeclaration"("id")
        ON DELETE RESTRICT,
    "decision" TEXT NOT NULL
        CHECK ("decision" IN ('APPROVED','REJECTED')),
    "documentReference" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "decidedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,
    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK (length(trim("documentReference")) BETWEEN 3 AND 200),
    CHECK (length(trim("note")) BETWEEN 20 AND 1000)
);

CREATE INDEX "R12OpeningBalanceDeclaration_location_idx"
ON "R12OpeningBalanceDeclaration"(
    "locationId","cutoverAt","accountRole"
);

CREATE INDEX "R12HistoricalCutoverDeclaration_event_idx"
ON "R12HistoricalCutoverDeclaration"(
    "locationId","eventType","sourceId"
);

CREATE FUNCTION r12_g_assert_finance_actor(
    p_actor UUID,
    p_location UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM "User" u
        JOIN "UserRole" ur
          ON ur."userId"=u.id
        JOIN "Role" r
          ON r.id=ur."roleId"
        WHERE u.id=p_actor
          AND u.status::text='ACTIVE'
          AND (
              r.code='SUPER_ADMIN'
              OR (
                  r.code='FINANCE_MANAGER'
                  AND EXISTS (
                      SELECT 1
                      FROM "UserLocation" ul
                      WHERE ul."userId"=p_actor
                        AND ul."locationId"=p_location
                  )
              )
          )
    ) THEN
        RAISE EXCEPTION
            'Authorized finance actor required';
    END IF;
END;
$$;

CREATE FUNCTION r12_g_opening_prepare_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM r12_g_assert_finance_actor(
        NEW."preparedById",
        NEW."locationId"
    );

    IF NEW."cutoverAt" <>
       TIMESTAMP '2026-12-09 07:50:50.450'
    THEN
        RAISE EXCEPTION
            'Approved accounting cutover cannot be changed';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "FinanceJournal" j
        JOIN "FinanceJournalLine" l
          ON l."journalId"=j.id
        WHERE j."locationId"=NEW."locationId"
          AND j.status::text='POSTED'
          AND l."accountCode"=NEW."accountCode"
          AND j."createdAt"<=NEW."cutoverAt"
        GROUP BY l."accountCode"
        HAVING SUM(l.debit-l.credit)<>0
    ) THEN
        RAISE EXCEPTION
            'Nonzero opening ledger balance requires reconciliation';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_g_opening_prepare
BEFORE INSERT ON "R12OpeningBalanceDeclaration"
FOR EACH ROW
EXECUTE FUNCTION r12_g_opening_prepare_guard();

CREATE FUNCTION r12_g_opening_decision_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    d RECORD;
BEGIN
    SELECT * INTO STRICT d
    FROM "R12OpeningBalanceDeclaration"
    WHERE id=NEW."declarationId"
    FOR UPDATE;

    PERFORM r12_g_assert_finance_actor(
        NEW."decidedById",
        d."locationId"
    );

    IF d."preparedById"=NEW."decidedById" THEN
        RAISE EXCEPTION
            'Independent finance decision required';
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtext(
            'r12-g-opening:' ||
            d."locationId"::text || ':' ||
            d."accountRole"
        )
    );

    IF NEW.decision='APPROVED' THEN

        IF EXISTS (
            SELECT 1
            FROM "R12OpeningBalanceDeclaration" x
            JOIN "R12OpeningBalanceDecision" y
              ON y."declarationId"=x.id
            WHERE x."locationId"=d."locationId"
              AND x."accountRole"=d."accountRole"
              AND x."cutoverAt"=d."cutoverAt"
              AND y.decision='APPROVED'
        ) THEN
            RAISE EXCEPTION
                'Opening account already approved';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM "FinanceJournal" j
            JOIN "FinanceJournalLine" l
              ON l."journalId"=j.id
            WHERE j."locationId"=d."locationId"
              AND j.status::text='POSTED'
              AND l."accountCode"=d."accountCode"
              AND j."createdAt"<=d."cutoverAt"
            GROUP BY l."accountCode"
            HAVING SUM(l.debit-l.credit)<>0
        ) THEN
            RAISE EXCEPTION
                'Opening ledger balance changed';
        END IF;

    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_g_opening_decision
BEFORE INSERT ON "R12OpeningBalanceDecision"
FOR EACH ROW
EXECUTE FUNCTION r12_g_opening_decision_guard();

CREATE FUNCTION r12_g_historical_prepare_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    e RECORD;
BEGIN
    PERFORM r12_g_assert_finance_actor(
        NEW."preparedById",
        NEW."locationId"
    );

    IF NEW."cutoverAt" <>
       TIMESTAMP '2026-12-09 07:50:50.450'
    THEN
        RAISE EXCEPTION
            'Approved accounting cutover cannot be changed';
    END IF;

    SELECT * INTO STRICT e
    FROM "R12AccountingEventRegister"
    WHERE "locationId"=NEW."locationId"
      AND "eventType"=NEW."eventType"
      AND "sourceId"=NEW."sourceId";

    IF e."eventAt">=NEW."cutoverAt" THEN
        RAISE EXCEPTION
            'Prospective accounting events cannot be excluded';
    END IF;

    NEW."eventAt":=e."eventAt";
    NEW."snapshot":=to_jsonb(e);

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_g_historical_prepare
BEFORE INSERT ON "R12HistoricalCutoverDeclaration"
FOR EACH ROW
EXECUTE FUNCTION r12_g_historical_prepare_guard();

CREATE FUNCTION r12_g_historical_decision_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    d RECORD;
    e RECORD;
BEGIN
    SELECT * INTO STRICT d
    FROM "R12HistoricalCutoverDeclaration"
    WHERE id=NEW."declarationId"
    FOR UPDATE;

    PERFORM r12_g_assert_finance_actor(
        NEW."decidedById",
        d."locationId"
    );

    IF d."preparedById"=NEW."decidedById" THEN
        RAISE EXCEPTION
            'Independent historical decision required';
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtext(
            'r12-g-history:' ||
            d."locationId"::text || ':' ||
            d."eventType" || ':' ||
            d."sourceId"::text
        )
    );

    IF NEW.decision='APPROVED' THEN

        SELECT * INTO STRICT e
        FROM "R12AccountingEventRegister"
        WHERE "locationId"=d."locationId"
          AND "eventType"=d."eventType"
          AND "sourceId"=d."sourceId";

        IF to_jsonb(e) IS DISTINCT FROM d."snapshot" THEN
            RAISE EXCEPTION
                'Historical economic evidence changed';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM "R12AccountingPostedEvent" p
            WHERE p."locationId"=d."locationId"
              AND p."eventType"=d."eventType"
              AND p."sourceId"=d."sourceId"
        ) THEN
            RAISE EXCEPTION
                'Economic event already recognized';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM "R12HistoricalCutoverDeclaration" x
            JOIN "R12HistoricalCutoverDecision" y
              ON y."declarationId"=x.id
            WHERE x."locationId"=d."locationId"
              AND x."eventType"=d."eventType"
              AND x."sourceId"=d."sourceId"
              AND y.decision='APPROVED'
        ) THEN
            RAISE EXCEPTION
                'Historical event already classified';
        END IF;

    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_g_historical_decision
BEFORE INSERT ON "R12HistoricalCutoverDecision"
FOR EACH ROW
EXECUTE FUNCTION r12_g_historical_decision_guard();

CREATE TRIGGER r12_g_opening_immutable
BEFORE UPDATE OR DELETE ON "R12OpeningBalanceDeclaration"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_g_opening_decision_immutable
BEFORE UPDATE OR DELETE ON "R12OpeningBalanceDecision"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_g_history_immutable
BEFORE UPDATE OR DELETE ON "R12HistoricalCutoverDeclaration"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_g_history_decision_immutable
BEFORE UPDATE OR DELETE ON "R12HistoricalCutoverDecision"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

CREATE VIEW "R12OpeningBalanceGovernanceRegister" AS
SELECT
    d.*,
    COALESCE(a.decision,'PENDING') AS status,
    a."decidedById",
    a."createdAt" AS "decidedAt",
    a.note AS "decisionNote"
FROM "R12OpeningBalanceDeclaration" d
LEFT JOIN "R12OpeningBalanceDecision" a
  ON a."declarationId"=d.id;

CREATE VIEW "R12HistoricalCutoverGovernanceRegister" AS
SELECT
    d.*,
    COALESCE(a.decision,'PENDING') AS status,
    a."decidedById",
    a."createdAt" AS "decidedAt",
    a.note AS "decisionNote"
FROM "R12HistoricalCutoverDeclaration" d
LEFT JOIN "R12HistoricalCutoverDecision" a
  ON a."declarationId"=d.id;

COMMIT;