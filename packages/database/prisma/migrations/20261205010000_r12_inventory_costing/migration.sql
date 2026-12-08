CREATE TYPE "InventoryCostEventType" AS ENUM (
    'OPENING',
    'PURCHASE_RECEIPT',
    'SUPPLIER_RETURN',
    'TRANSFER_DISPATCH',
    'TRANSFER_RECEIPT',
    'RETAIL_SALE',
    'WHOLESALE_SALE',
    'CUSTOMER_RETURN',
    'POSITIVE_ADJUSTMENT',
    'NEGATIVE_ADJUSTMENT',
    'REVALUATION'
);

CREATE TABLE "InventoryCostControl" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "enabled" BOOLEAN NOT NULL DEFAULT FALSE,
    "method" TEXT NOT NULL DEFAULT 'WEIGHTED_AVERAGE',
    "activatedAt" TIMESTAMP(3),
    "activatedBy" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryCostControl_method_check"
        CHECK ("method" = 'WEIGHTED_AVERAGE'),

    CONSTRAINT "InventoryCostControl_activation_check"
        CHECK (
            NOT "enabled"
            OR (
                "activatedAt" IS NOT NULL
                AND "activatedBy" IS NOT NULL
            )
        ),

    CONSTRAINT "InventoryCostControl_actor_fkey"
        FOREIGN KEY ("activatedBy")
        REFERENCES "User"("id")
        ON DELETE RESTRICT
);

INSERT INTO "InventoryCostControl" ("id")
VALUES ('GLOBAL');

CREATE TABLE "InventoryCostBalance" (
    "id" UUID NOT NULL PRIMARY KEY,
    "locationId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "totalValue" DECIMAL(24,6) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryCostBalance_quantity_check"
        CHECK ("quantity" >= 0),

    CONSTRAINT "InventoryCostBalance_value_check"
        CHECK (
            "totalValue" >= 0
            AND ("quantity" <> 0 OR "totalValue" = 0)
        ),

    CONSTRAINT "InventoryCostBalance_version_check"
        CHECK ("version" >= 0),

    CONSTRAINT "InventoryCostBalance_location_fkey"
        FOREIGN KEY ("locationId")
        REFERENCES "Location"("id")
        ON DELETE RESTRICT,

    CONSTRAINT "InventoryCostBalance_variant_fkey"
        FOREIGN KEY ("variantId")
        REFERENCES "ProductVariant"("id")
        ON DELETE RESTRICT
);

CREATE UNIQUE INDEX "InventoryCostBalance_locationId_variantId_key"
ON "InventoryCostBalance" ("locationId","variantId");

CREATE INDEX "InventoryCostBalance_variantId_idx"
ON "InventoryCostBalance" ("variantId");

CREATE TABLE "InventoryCostEvent" (
    "id" UUID NOT NULL PRIMARY KEY,
    "requestId" TEXT NOT NULL,
    "movementId" UUID,
    "locationId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "type" "InventoryCostEventType" NOT NULL,
    "quantityDelta" INTEGER NOT NULL,
    "valueDelta" DECIMAL(24,6) NOT NULL,
    "quantityBefore" INTEGER NOT NULL,
    "quantityAfter" INTEGER NOT NULL,
    "valueBefore" DECIMAL(24,6) NOT NULL,
    "valueAfter" DECIMAL(24,6) NOT NULL,
    "unitCost" DECIMAL(24,6) NOT NULL,
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "actorId" UUID,
    "evidence" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryCostEvent_quantity_check"
        CHECK (
            "quantityBefore" >= 0
            AND "quantityAfter" >= 0
            AND "quantityAfter" =
                "quantityBefore" + "quantityDelta"
        ),

    CONSTRAINT "InventoryCostEvent_value_check"
        CHECK (
            "valueBefore" >= 0
            AND "valueAfter" >= 0
            AND "unitCost" >= 0
            AND "valueAfter" =
                "valueBefore" + "valueDelta"
            AND (
                "quantityAfter" <> 0
                OR "valueAfter" = 0
            )
        ),

    CONSTRAINT "InventoryCostEvent_direction_check"
        CHECK (
            ("quantityDelta" > 0 AND "valueDelta" >= 0)
            OR
            ("quantityDelta" < 0 AND "valueDelta" <= 0)
            OR
            (
                "quantityDelta" = 0
                AND "type" = 'REVALUATION'
            )
        ),

    CONSTRAINT "InventoryCostEvent_reference_check"
        CHECK (
            length(trim("referenceType")) > 0
            AND length(trim("referenceId")) > 0
            AND length(trim("requestId")) > 0
        ),

    CONSTRAINT "InventoryCostEvent_location_fkey"
        FOREIGN KEY ("locationId")
        REFERENCES "Location"("id")
        ON DELETE RESTRICT,

    CONSTRAINT "InventoryCostEvent_variant_fkey"
        FOREIGN KEY ("variantId")
        REFERENCES "ProductVariant"("id")
        ON DELETE RESTRICT,

    CONSTRAINT "InventoryCostEvent_movement_fkey"
        FOREIGN KEY ("movementId")
        REFERENCES "StockMovement"("id")
        ON DELETE RESTRICT,

    CONSTRAINT "InventoryCostEvent_actor_fkey"
        FOREIGN KEY ("actorId")
        REFERENCES "User"("id")
        ON DELETE RESTRICT
);

CREATE UNIQUE INDEX "InventoryCostEvent_requestId_key"
ON "InventoryCostEvent" ("requestId");

CREATE UNIQUE INDEX "InventoryCostEvent_movementId_key"
ON "InventoryCostEvent" ("movementId");

CREATE INDEX "InventoryCostEvent_locationId_variantId_createdAt_idx"
ON "InventoryCostEvent" ("locationId","variantId","createdAt");

CREATE INDEX "InventoryCostEvent_referenceType_referenceId_idx"
ON "InventoryCostEvent" ("referenceType","referenceId");

CREATE TABLE "InventoryTransitCost" (
    "id" UUID NOT NULL PRIMARY KEY,
    "transferId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "sourceId" UUID NOT NULL,
    "destinationId" UUID NOT NULL,
    "dispatchedQty" INTEGER NOT NULL,
    "receivedQty" INTEGER NOT NULL DEFAULT 0,
    "dispatchedValue" DECIMAL(24,6) NOT NULL,
    "receivedValue" DECIMAL(24,6) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryTransitCost_quantity_check"
        CHECK (
            "dispatchedQty" > 0
            AND "receivedQty" >= 0
            AND "receivedQty" <= "dispatchedQty"
        ),

    CONSTRAINT "InventoryTransitCost_value_check"
        CHECK (
            "dispatchedValue" >= 0
            AND "receivedValue" >= 0
            AND "receivedValue" <= "dispatchedValue"
            AND (
                "receivedQty" <> "dispatchedQty"
                OR "receivedValue" = "dispatchedValue"
            )
        ),

    CONSTRAINT "InventoryTransitCost_location_check"
        CHECK ("sourceId" <> "destinationId"),

    CONSTRAINT "InventoryTransitCost_version_check"
        CHECK ("version" >= 0),

    CONSTRAINT "InventoryTransitCost_transfer_fkey"
        FOREIGN KEY ("transferId")
        REFERENCES "StockTransfer"("id")
        ON DELETE RESTRICT,

    CONSTRAINT "InventoryTransitCost_variant_fkey"
        FOREIGN KEY ("variantId")
        REFERENCES "ProductVariant"("id")
        ON DELETE RESTRICT,

    CONSTRAINT "InventoryTransitCost_source_fkey"
        FOREIGN KEY ("sourceId")
        REFERENCES "Location"("id")
        ON DELETE RESTRICT,

    CONSTRAINT "InventoryTransitCost_destination_fkey"
        FOREIGN KEY ("destinationId")
        REFERENCES "Location"("id")
        ON DELETE RESTRICT
);

CREATE UNIQUE INDEX "InventoryTransitCost_transferId_variantId_key"
ON "InventoryTransitCost" ("transferId","variantId");

-- Historical valuation evidence cannot be rewritten.

CREATE FUNCTION r12_inventory_cost_event_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'Inventory cost events are immutable';
END;
$$;

CREATE TRIGGER r12_inventory_cost_event_immutable_trigger
BEFORE UPDATE OR DELETE ON "InventoryCostEvent"
FOR EACH ROW
EXECUTE FUNCTION r12_inventory_cost_event_immutable();

-- A cost event must reference the same physical movement.

CREATE FUNCTION r12_inventory_cost_movement_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    m "StockMovement"%ROWTYPE;
BEGIN
    IF NEW."movementId" IS NULL THEN
        IF NEW."type" NOT IN ('OPENING','REVALUATION') THEN
            RAISE EXCEPTION
                'Physical costing requires stock movement evidence';
        END IF;

        RETURN NEW;
    END IF;

    SELECT *
    INTO m
    FROM "StockMovement"
    WHERE "id" = NEW."movementId";

    IF NOT FOUND
       OR m."locationId" <> NEW."locationId"
       OR m."variantId" <> NEW."variantId"
       OR m."quantityDelta" <> NEW."quantityDelta"
    THEN
        RAISE EXCEPTION
            'Cost event and physical movement mismatch';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_inventory_cost_movement_guard_trigger
BEFORE INSERT ON "InventoryCostEvent"
FOR EACH ROW
EXECUTE FUNCTION r12_inventory_cost_movement_guard();

-- Weighted-average outbound valuation.
-- Full depletion consumes the exact remaining value.

CREATE FUNCTION r12_weighted_average_issue_value(
    p_quantity INTEGER,
    p_value NUMERIC,
    p_issue INTEGER
)
RETURNS NUMERIC
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
    IF p_quantity IS NULL
       OR p_value IS NULL
       OR p_issue IS NULL
       OR p_quantity <= 0
       OR p_value < 0
       OR p_issue <= 0
       OR p_issue > p_quantity
    THEN
        RAISE EXCEPTION
            'Invalid weighted-average issue quantity or value';
    END IF;

    IF p_issue = p_quantity THEN
        RETURN p_value;
    END IF;

    RETURN ROUND(
        p_value * p_issue / p_quantity,
        6
    );
END;
$$;

-- Read-only reconciliation view.
-- Missing valuations remain explicitly visible.

CREATE VIEW "InventoryCostReconciliation" AS
SELECT
    COALESCE(s."locationId",c."locationId") AS "locationId",
    COALESCE(s."variantId",c."variantId") AS "variantId",
    COALESCE(s."onHand",0) AS "physicalQuantity",
    c."quantity" AS "valuedQuantity",
    c."totalValue" AS "inventoryValue",

    CASE
        WHEN c."quantity" > 0
        THEN ROUND(c."totalValue"/c."quantity",6)
        ELSE NULL
    END AS "averageUnitCost",

    CASE
        WHEN c."id" IS NULL
             AND COALESCE(s."onHand",0) > 0
        THEN 'UNVALUED'

        WHEN COALESCE(s."onHand",0)
             <> COALESCE(c."quantity",0)
        THEN 'QUANTITY_MISMATCH'

        WHEN c."id" IS NULL
        THEN 'EMPTY'

        ELSE 'QUANTITY_RECONCILED'
    END AS "status"

FROM "StockBalance" s
FULL OUTER JOIN "InventoryCostBalance" c
ON s."locationId" = c."locationId"
AND s."variantId" = c."variantId";
