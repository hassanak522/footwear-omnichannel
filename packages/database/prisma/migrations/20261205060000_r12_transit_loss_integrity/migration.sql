BEGIN;

CREATE TABLE "InventoryTransitLoss" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "transitCostId" UUID NOT NULL UNIQUE
        REFERENCES "InventoryTransitCost"("id")
        ON DELETE RESTRICT,

    "transferId" UUID NOT NULL
        REFERENCES "StockTransfer"("id")
        ON DELETE RESTRICT,

    "variantId" UUID NOT NULL
        REFERENCES "ProductVariant"("id")
        ON DELETE RESTRICT,

    "sourceId" UUID NOT NULL
        REFERENCES "Location"("id")
        ON DELETE RESTRICT,

    "destinationId" UUID NOT NULL
        REFERENCES "Location"("id")
        ON DELETE RESTRICT,

    "quantity" INTEGER NOT NULL,

    "lossValue" NUMERIC(24,6) NOT NULL,

    "reason" TEXT NOT NULL,

    "requestKey" TEXT NOT NULL,

    "actorId" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    UNIQUE ("transferId","variantId"),

    CHECK ("quantity" > 0),

    CHECK ("lossValue" >= 0),

    CHECK (length(trim("reason")) >= 10),

    CHECK (length(trim("requestKey")) >= 8),

    CHECK ("sourceId" <> "destinationId")
);

CREATE INDEX "InventoryTransitLoss_source_date_idx"
ON "InventoryTransitLoss" ("sourceId","createdAt");

-- ===========================================================
-- IMMUTABLE TRANSIT LOSS EVIDENCE
-- ===========================================================

CREATE FUNCTION r12_transit_loss_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'Posted inventory transit losses are immutable';
END;
$$;

CREATE TRIGGER r12_transit_loss_immutable_trigger
BEFORE UPDATE OR DELETE
ON "InventoryTransitLoss"
FOR EACH ROW
EXECUTE FUNCTION r12_transit_loss_immutable();

-- ===========================================================
-- FINANCE PERIOD PROTECTION
-- ===========================================================

CREATE FUNCTION r12_assert_inventory_cost_period_open(
    p_location UUID,
    p_effective_at TIMESTAMP
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    LOCK TABLE "FinancePeriodLock" IN SHARE MODE;

    IF EXISTS (
        SELECT 1
        FROM "FinancePeriodLock"
        WHERE "locationId" = p_location
          AND "periodStart" <= p_effective_at
          AND "periodEnd" >= p_effective_at
    ) THEN
        RAISE EXCEPTION
            'Inventory costing period is financially locked';
    END IF;

END;
$$;

CREATE FUNCTION r12_inventory_cost_period_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    PERFORM r12_assert_inventory_cost_period_open(
        NEW."locationId",
        NEW."createdAt"
    );

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_inventory_cost_period_guard_trigger
BEFORE INSERT
ON "InventoryCostEvent"
FOR EACH ROW
EXECUTE FUNCTION r12_inventory_cost_period_guard();

-- ===========================================================
-- ATOMIC TRANSIT SHORTAGE VALUATION
-- ===========================================================

CREATE FUNCTION r12_settle_transit_shortage(
    p_transfer UUID,
    p_variant UUID,
    p_quantity INTEGER,
    p_actor UUID,
    p_reason TEXT,
    p_request_key TEXT
)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
    t "StockTransfer"%ROWTYPE;
    i "StockTransferItem"%ROWTYPE;
    c "InventoryTransitCost"%ROWTYPE;
    prior "InventoryTransitLoss"%ROWTYPE;

    outstanding_quantity INTEGER;
    outstanding_value NUMERIC;
    loss_id UUID;
BEGIN

    IF NOT r12_costing_enabled() THEN
        RETURN NULL;
    END IF;

    IF p_quantity IS NULL
       OR p_quantity <= 0
       OR p_actor IS NULL
       OR length(trim(COALESCE(p_reason,''))) < 10
       OR length(trim(COALESCE(p_request_key,''))) < 8
    THEN
        RAISE EXCEPTION
            'Invalid transit shortage settlement evidence';
    END IF;

    SELECT *
    INTO STRICT t
    FROM "StockTransfer"
    WHERE "id" = p_transfer
    FOR UPDATE;

    SELECT *
    INTO prior
    FROM "InventoryTransitLoss"
    WHERE "transferId" = p_transfer
      AND "variantId" = p_variant;

    IF FOUND THEN

        IF prior."quantity" <> p_quantity
           OR prior."actorId" <> p_actor
           OR prior."reason" <> trim(p_reason)
           OR prior."requestKey" <> p_request_key
        THEN
            RAISE EXCEPTION
                'Transit loss request evidence mismatch';
        END IF;

        RETURN prior."id";

    END IF;

    IF t."status"::TEXT NOT IN (
        'DISPATCHED',
        'PARTIALLY_RECEIVED'
    ) THEN
        RAISE EXCEPTION
            'Transfer is not eligible for shortage settlement';
    END IF;

    SELECT *
    INTO STRICT i
    FROM "StockTransferItem"
    WHERE "transferId" = p_transfer
      AND "variantId" = p_variant
    FOR UPDATE;

    SELECT *
    INTO STRICT c
    FROM "InventoryTransitCost"
    WHERE "transferId" = p_transfer
      AND "variantId" = p_variant
    FOR UPDATE;

    IF c."sourceId" <> t."sourceId"
       OR c."destinationId" <> t."destinationId"
       OR c."dispatchedQty" <> i."dispatchedQty"
       OR c."receivedQty" <>
          i."receivedQty" + i."damagedQty"
       OR i."shortageQty" <> 0
    THEN
        RAISE EXCEPTION
            'Physical and valued transit evidence mismatch';
    END IF;

    outstanding_quantity :=
        c."dispatchedQty" - c."receivedQty";

    outstanding_value :=
        c."dispatchedValue" - c."receivedValue";

    IF outstanding_quantity <> p_quantity
       OR outstanding_quantity <= 0
       OR outstanding_value < 0
    THEN
        RAISE EXCEPTION
            'Outstanding transit valuation mismatch';
    END IF;

    PERFORM r12_assert_inventory_cost_period_open(
        t."sourceId",
        CURRENT_TIMESTAMP::TIMESTAMP
    );

    PERFORM r12_assert_inventory_cost_period_open(
        t."destinationId",
        CURRENT_TIMESTAMP::TIMESTAMP
    );

    INSERT INTO "InventoryTransitLoss" (
        "transitCostId",
        "transferId",
        "variantId",
        "sourceId",
        "destinationId",
        "quantity",
        "lossValue",
        "reason",
        "requestKey",
        "actorId"
    )
    VALUES (
        c."id",
        p_transfer,
        p_variant,
        t."sourceId",
        t."destinationId",
        outstanding_quantity,
        outstanding_value,
        trim(p_reason),
        p_request_key,
        p_actor
    )
    RETURNING "id"
    INTO loss_id;

    RETURN loss_id;

END;
$$;

-- ===========================================================
-- RECIPROCAL TRANSIT LOSS VALIDATION
-- ===========================================================

CREATE FUNCTION r12_assert_transit_loss_evidence(
    p_transfer UUID,
    p_variant UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    t "StockTransfer"%ROWTYPE;
    i "StockTransferItem"%ROWTYPE;
    c "InventoryTransitCost"%ROWTYPE;
    l "InventoryTransitLoss"%ROWTYPE;
    has_cost BOOLEAN;
    has_loss BOOLEAN;
BEGIN

    SELECT *
    INTO t
    FROM "StockTransfer"
    WHERE "id" = p_transfer;

    SELECT *
    INTO i
    FROM "StockTransferItem"
    WHERE "transferId" = p_transfer
      AND "variantId" = p_variant;

    SELECT *
    INTO c
    FROM "InventoryTransitCost"
    WHERE "transferId" = p_transfer
      AND "variantId" = p_variant;

    has_cost := FOUND;

    SELECT *
    INTO l
    FROM "InventoryTransitLoss"
    WHERE "transferId" = p_transfer
      AND "variantId" = p_variant;

    has_loss := FOUND;

    IF NOT has_cost THEN

        IF has_loss THEN
            RAISE EXCEPTION
                'Transit loss has no original transit valuation';
        END IF;

        IF r12_costing_enabled()
           AND i."shortageQty" > 0
        THEN
            RAISE EXCEPTION
                'Active shortage closure requires transit valuation';
        END IF;

        RETURN;

    END IF;

    IF t."id" IS NULL
       OR i."id" IS NULL
       OR c."sourceId" <> t."sourceId"
       OR c."destinationId" <> t."destinationId"
       OR c."dispatchedQty" <> i."dispatchedQty"
       OR c."receivedQty" <>
          i."receivedQty" + i."damagedQty"
    THEN
        RAISE EXCEPTION
            'Transit physical quantity reconciliation failed';
    END IF;

    IF has_loss THEN

        IF t."status"::TEXT <> 'SHORTAGE_CLOSED'
           OR l."transitCostId" <> c."id"
           OR l."sourceId" <> c."sourceId"
           OR l."destinationId" <> c."destinationId"
           OR l."quantity" <> i."shortageQty"
           OR l."quantity" <>
              c."dispatchedQty" - c."receivedQty"
           OR l."lossValue" <>
              c."dispatchedValue" - c."receivedValue"
        THEN
            RAISE EXCEPTION
                'Transit loss settlement does not reconcile';
        END IF;

    ELSIF i."shortageQty" > 0 THEN

        RAISE EXCEPTION
            'Valued transfer shortage has no loss settlement';

    END IF;

    IF t."status"::TEXT IN (
        'RECEIVED',
        'SHORTAGE_CLOSED'
    ) AND (
        c."dispatchedQty" <>
        c."receivedQty" +
        COALESCE(l."quantity",0)
        OR
        c."dispatchedValue" <>
        c."receivedValue" +
        COALESCE(l."lossValue",0)
    ) THEN

        RAISE EXCEPTION
            'Closed transfer contains unsettled inventory value';

    END IF;

END;
$$;

CREATE FUNCTION r12_transit_loss_reconcile_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    PERFORM r12_assert_transit_loss_evidence(
        NEW."transferId",
        NEW."variantId"
    );

    RETURN NULL;

END;
$$;

CREATE CONSTRAINT TRIGGER r12_transit_loss_reconcile
AFTER INSERT
ON "InventoryTransitLoss"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_transit_loss_reconcile_trigger();

CREATE CONSTRAINT TRIGGER r12_transit_cost_reconcile
AFTER INSERT OR UPDATE
ON "InventoryTransitCost"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_transit_loss_reconcile_trigger();

CREATE CONSTRAINT TRIGGER r12_transfer_item_cost_reconcile
AFTER INSERT OR UPDATE
ON "StockTransferItem"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_transit_loss_reconcile_trigger();

-- ===========================================================
-- TRANSFER HEADER RECONCILIATION
-- ===========================================================

CREATE FUNCTION r12_transfer_header_cost_reconcile()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    line RECORD;
BEGIN

    IF NOT r12_costing_enabled() THEN
        RETURN NULL;
    END IF;

    IF NEW."status"::TEXT NOT IN (
        'RECEIVED',
        'SHORTAGE_CLOSED'
    ) THEN
        RETURN NULL;
    END IF;

    FOR line IN
        SELECT "variantId"
        FROM "StockTransferItem"
        WHERE "transferId" = NEW."id"
    LOOP

        PERFORM r12_assert_transit_loss_evidence(
            NEW."id",
            line."variantId"
        );

    END LOOP;

    RETURN NULL;

END;
$$;

CREATE CONSTRAINT TRIGGER r12_transfer_header_cost_guard
AFTER UPDATE
ON "StockTransfer"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_transfer_header_cost_reconcile();

-- ===========================================================
-- AUTHORITATIVE TRANSIT VALUATION
-- ===========================================================

CREATE VIEW "InventoryTransitSettlementSummary" AS
SELECT
    c."id" AS "transitCostId",
    c."transferId",
    c."variantId",
    c."sourceId",
    c."destinationId",

    c."dispatchedQty",
    c."dispatchedValue",

    c."receivedQty",
    c."receivedValue",

    COALESCE(l."quantity",0)
        AS "lostQuantity",

    COALESCE(l."lossValue",0)
        AS "lostValue",

    c."dispatchedQty"
        - c."receivedQty"
        - COALESCE(l."quantity",0)
        AS "outstandingQuantity",

    c."dispatchedValue"
        - c."receivedValue"
        - COALESCE(l."lossValue",0)
        AS "outstandingValue",

    t."status"::TEXT AS "transferStatus",

    CASE
        WHEN c."dispatchedQty"
             = c."receivedQty"
               + COALESCE(l."quantity",0)
        THEN 'SETTLED'
        ELSE 'IN_TRANSIT'
    END AS "valuationStatus"

FROM "InventoryTransitCost" c

JOIN "StockTransfer" t
    ON t."id" = c."transferId"

LEFT JOIN "InventoryTransitLoss" l
    ON l."transitCostId" = c."id";

CREATE VIEW "InventoryRecognizedTransitLoss" AS
SELECT
    "id",
    "transferId",
    "variantId",
    "sourceId" AS "locationId",
    "destinationId",
    "quantity",
    "lossValue",
    "reason",
    "actorId",
    "createdAt"
FROM "InventoryTransitLoss";

COMMIT;
