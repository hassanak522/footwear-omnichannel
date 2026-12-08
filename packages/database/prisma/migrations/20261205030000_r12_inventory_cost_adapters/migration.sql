BEGIN;

-- The new adapter runs before the original costing trigger.
-- The original dispatcher will skip movements already valued.

CREATE FUNCTION r12_extended_inventory_cost_adapter()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    amount NUMERIC;
    original_value NUMERIC;
    original_quantity INTEGER;
    event_type "InventoryCostEventType";
    evidence JSONB;
    disposition "ProcurementDisposition"%ROWTYPE;
    sale_row "PosSale"%ROWTYPE;
    sale_quantity INTEGER;
BEGIN
    IF NOT r12_costing_enabled()
       OR NEW."quantityDelta" = 0
    THEN
        RETURN NEW;
    END IF;

    evidence := jsonb_build_object(
        'method','WEIGHTED_AVERAGE',
        'movementId',NEW."id",
        'movementType',NEW."type"::TEXT
    );

    -- =======================================================
    -- RETAIL SALES
    -- =======================================================

    IF NEW."type"::TEXT = 'SALE'
       AND NEW."referenceType" = 'POS_SALE'
       AND NEW."quantityDelta" < 0
    THEN
        SELECT *
        INTO STRICT sale_row
        FROM "PosSale"
        WHERE "id" = NEW."referenceId"::UUID;

        IF sale_row."locationId" <> NEW."locationId"
           OR sale_row."status"::TEXT <> 'ACCEPTED'
        THEN
            RAISE EXCEPTION
                'Retail sale cost evidence is invalid';
        END IF;

        SELECT COALESCE(SUM("quantity"),0)
        INTO sale_quantity
        FROM "PosSaleLine"
        WHERE "saleId" = sale_row."id"
          AND "variantId" = NEW."variantId";

        IF sale_quantity <> ABS(NEW."quantityDelta") THEN
            RAISE EXCEPTION
                'Retail sale and inventory quantity mismatch';
        END IF;

        amount := -r12_inventory_issue_cost(
            NEW."locationId",
            NEW."variantId",
            ABS(NEW."quantityDelta")
        );

        event_type := 'RETAIL_SALE';

        evidence := evidence ||
            jsonb_build_object(
                'saleId',sale_row."id",
                'recognizedCOGS',ABS(amount),
                'historicalSnapshotPreserved',TRUE
            );

    -- =======================================================
    -- WHOLESALE DISPATCH
    -- =======================================================

    ELSIF NEW."type"::TEXT = 'SALE'
          AND NEW."referenceType" = 'WHOLESALE_INVOICE'
          AND NEW."quantityDelta" < 0
    THEN
        IF NEW."metadata"->>'channel'
           IS DISTINCT FROM 'WHOLESALE'
           OR NULLIF(
               NEW."metadata"->>'orderLineId',''
           ) IS NULL
           OR NULLIF(
               NEW."metadata"->>'orderId',''
           ) IS NULL
        THEN
            RAISE EXCEPTION
                'Wholesale dispatch cost evidence is incomplete';
        END IF;

        amount := -r12_inventory_issue_cost(
            NEW."locationId",
            NEW."variantId",
            ABS(NEW."quantityDelta")
        );

        event_type := 'WHOLESALE_SALE';

        evidence := evidence ||
            jsonb_build_object(
                'invoiceId',NEW."referenceId",
                'orderId',NEW."metadata"->>'orderId',
                'orderLineId',NEW."metadata"->>'orderLineId',
                'recognizedCOGS',ABS(amount)
            );

    -- =======================================================
    -- PHYSICAL SUPPLIER RETURNS
    -- =======================================================

    ELSIF NEW."type"::TEXT = 'ADJUSTMENT'
          AND NEW."referenceType" =
              'PROCUREMENT_SUPPLIER_RETURN'
          AND NEW."quantityDelta" < 0
    THEN
        SELECT *
        INTO STRICT disposition
        FROM "ProcurementDisposition"
        WHERE "id" = NEW."referenceId"::UUID;

        IF disposition."type"::TEXT <> 'RETURN_QUARANTINE'
           OR disposition."quantity" <>
              ABS(NEW."quantityDelta")
           OR disposition."actorId"
              IS DISTINCT FROM NEW."actorId"
        THEN
            RAISE EXCEPTION
                'Supplier return disposition evidence mismatch';
        END IF;

        original_value :=
            disposition."acquisitionValue" +
            disposition."landedValue";

        original_quantity :=
            disposition."quantity";

        amount := -r12_inventory_issue_cost(
            NEW."locationId",
            NEW."variantId",
            original_quantity
        );

        event_type := 'SUPPLIER_RETURN';

        evidence := evidence ||
            jsonb_build_object(
                'dispositionId',disposition."id",
                'claimLineId',disposition."claimLineId",
                'receiptLineId',disposition."receiptLineId",
                'originalAcquisitionValue',
                    disposition."acquisitionValue",
                'originalLandedValue',
                    disposition."landedValue",
                'originalProcurementValue',
                    original_value,
                'carryingValueRemoved',
                    ABS(amount),
                'procurementToCarryingVariance',
                    original_value - ABS(amount),
                'financialSettlementPosted',FALSE
            );

    ELSE
        RETURN NEW;
    END IF;

    PERFORM r12_post_inventory_cost_event(
        NEW."id",
        event_type,
        amount,
        evidence
    );

    RETURN NEW;
END;
$$;

-- PostgreSQL executes same-kind triggers alphabetically.

CREATE TRIGGER r12_a_extended_inventory_cost_adapter
AFTER INSERT ON "StockMovement"
FOR EACH ROW
EXECUTE FUNCTION r12_extended_inventory_cost_adapter();

-- ===========================================================
-- DEFERRED SALE COST EVIDENCE
-- ===========================================================

CREATE FUNCTION r12_assert_sale_cost_evidence()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NOT r12_costing_enabled() THEN
        RETURN NULL;
    END IF;

    IF NEW."quantityDelta" <> 0
       AND NOT EXISTS (
           SELECT 1
           FROM "InventoryCostEvent" e
           WHERE e."movementId" = NEW."id"
             AND e."locationId" = NEW."locationId"
             AND e."variantId" = NEW."variantId"
             AND e."quantityDelta" =
                 NEW."quantityDelta"
       )
    THEN
        RAISE EXCEPTION
            'Physical movement lacks authoritative cost evidence';
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER r12_complete_movement_cost_evidence
AFTER INSERT ON "StockMovement"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_assert_sale_cost_evidence();

-- ===========================================================
-- AUTHORITATIVE COST REPORTING
-- ===========================================================

CREATE VIEW "InventoryRecognizedCOGS" AS
SELECT
    e."id" AS "costEventId",
    e."movementId",
    e."locationId",
    e."variantId",
    e."referenceType",
    e."referenceId",
    e."type",
    ABS(e."quantityDelta") AS "quantity",
    -e."valueDelta" AS "recognizedCOGS",
    e."unitCost",
    e."createdAt",
    e."evidence"
FROM "InventoryCostEvent" e
WHERE e."type" IN (
    'RETAIL_SALE',
    'WHOLESALE_SALE',
    'CUSTOMER_RETURN'
);

CREATE VIEW "InventoryRetailSaleCostEvidence" AS
SELECT
    s."id" AS "saleId",
    s."locationId",
    l."variantId",
    SUM(l."quantity") AS "soldQuantity",
    CASE
        WHEN COUNT(l."unitCostAtSale") = COUNT(*)
        THEN SUM(
            l."quantity" * l."unitCostAtSale"
        )
        ELSE NULL
    END AS "historicalSnapshotCOGS",
    c."recognizedCOGS" AS "authoritativeCOGS",
    CASE
        WHEN c."recognizedCOGS" IS NOT NULL
        THEN 'AUTHORITATIVE_LEDGER'
        WHEN COUNT(l."unitCostAtSale") = COUNT(*)
        THEN 'LEGACY_SNAPSHOT'
        ELSE 'MISSING_COST_EVIDENCE'
    END AS "costBasis"
FROM "PosSale" s
JOIN "PosSaleLine" l
    ON l."saleId" = s."id"
LEFT JOIN (
    SELECT
        "referenceId",
        "locationId",
        "variantId",
        SUM(-"valueDelta") AS "recognizedCOGS"
    FROM "InventoryCostEvent"
    WHERE "type" = 'RETAIL_SALE'
      AND "referenceType" = 'POS_SALE'
    GROUP BY
        "referenceId",
        "locationId",
        "variantId"
) c
    ON c."referenceId" = s."id"::TEXT
    AND c."locationId" = s."locationId"
    AND c."variantId" = l."variantId"
WHERE s."status"::TEXT = 'ACCEPTED'
GROUP BY
    s."id",
    s."locationId",
    l."variantId",
    c."recognizedCOGS";

CREATE VIEW "InventorySupplierReturnCostVariance" AS
SELECT
    "id" AS "costEventId",
    "locationId",
    "variantId",
    "referenceId" AS "dispositionId",
    ABS("quantityDelta") AS "returnedQuantity",
    (
        "evidence"->>'originalProcurementValue'
    )::NUMERIC AS "originalProcurementValue",
    ABS("valueDelta") AS "carryingValueRemoved",
    (
        "evidence"->>'procurementToCarryingVariance'
    )::NUMERIC AS "costVariance",
    "createdAt"
FROM "InventoryCostEvent"
WHERE "type" = 'SUPPLIER_RETURN';

CREATE OR REPLACE FUNCTION r12_cost_stock_movement()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    amount NUMERIC;
    acquisition NUMERIC;
    landed NUMERIC;
    unit_cost NUMERIC;
    event_type "InventoryCostEventType";
    evidence JSONB;
    transfer_row "StockTransfer"%ROWTYPE;
    transit "InventoryTransitCost"%ROWTYPE;
    transfer_uuid UUID;
    remaining_quantity INTEGER;
    remaining_value NUMERIC;
BEGIN
    IF NOT r12_costing_enabled() THEN
        RETURN NEW;
    END IF;

    IF NEW."quantityDelta" = 0 THEN
        RETURN NEW;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "InventoryCostEvent"
        WHERE "movementId" = NEW."id"
    ) THEN
        RETURN NEW;
    END IF;

    evidence := jsonb_build_object(
        'method','WEIGHTED_AVERAGE',
        'movementType',NEW."type"::TEXT,
        'movementId',NEW."id"
    );

    -- -------------------------------------------------------
    -- PROCUREMENT RECEIPTS
    -- -------------------------------------------------------

    IF NEW."type"::TEXT = 'SUPPLIER_RECEIPT'
       AND NEW."quantityDelta" > 0
    THEN
        IF NEW."metadata" ? 'acquisitionUnitCost'
           AND NEW."metadata" ? 'landedCostAllocated'
           AND NEW."metadata" ? 'receiptLineId'
        THEN
            unit_cost :=
                (NEW."metadata"->>'acquisitionUnitCost')::NUMERIC;

            landed :=
                (NEW."metadata"->>'landedCostAllocated')::NUMERIC;

            IF unit_cost IS NULL OR landed IS NULL
               OR unit_cost < 0 OR landed < 0
            THEN
                RAISE EXCEPTION
                    'Invalid procurement cost evidence';
            END IF;

            acquisition :=
                unit_cost * NEW."quantityDelta";

            amount := acquisition + landed;

            event_type := 'PURCHASE_RECEIPT';

            evidence := evidence ||
                jsonb_build_object(
                    'receiptLineId',
                    NEW."metadata"->>'receiptLineId',
                    'acquisitionValue',acquisition,
                    'landedValue',landed
                );

        ELSE
            RAISE EXCEPTION
                'Supplier receipt lacks controlled acquisition and landed cost evidence';
        END IF;

    -- -------------------------------------------------------
    -- TRANSFER DISPATCH
    -- -------------------------------------------------------

    ELSIF NEW."type"::TEXT = 'TRANSFER_DISPATCH'
          AND NEW."quantityDelta" < 0
    THEN
        IF NEW."referenceType"
           IS DISTINCT FROM 'STOCK_TRANSFER'
        THEN
            RAISE EXCEPTION
                'Transfer dispatch reference is invalid';
        END IF;

        transfer_uuid := NEW."referenceId"::UUID;

        SELECT *
        INTO STRICT transfer_row
        FROM "StockTransfer"
        WHERE "id" = transfer_uuid;

        IF transfer_row."sourceId" <> NEW."locationId" THEN
            RAISE EXCEPTION
                'Transfer source valuation mismatch';
        END IF;

        amount := -r12_inventory_issue_cost(
            NEW."locationId",
            NEW."variantId",
            ABS(NEW."quantityDelta")
        );

        INSERT INTO "InventoryTransitCost" (
            "id",
            "transferId",
            "variantId",
            "sourceId",
            "destinationId",
            "dispatchedQty",
            "receivedQty",
            "dispatchedValue",
            "receivedValue",
            "version"
        )
        VALUES (
            gen_random_uuid(),
            transfer_uuid,
            NEW."variantId",
            transfer_row."sourceId",
            transfer_row."destinationId",
            ABS(NEW."quantityDelta"),
            0,
            ABS(amount),
            0,
            0
        );

        event_type := 'TRANSFER_DISPATCH';

        evidence := evidence ||
            jsonb_build_object(
                'transferId',transfer_uuid,
                'transitValue',ABS(amount)
            );

    -- -------------------------------------------------------
    -- TRANSFER RECEIPT
    -- -------------------------------------------------------

    ELSIF NEW."type"::TEXT = 'TRANSFER_RECEIPT'
          AND NEW."quantityDelta" > 0
    THEN
        IF NEW."referenceType"
           IS DISTINCT FROM 'STOCK_TRANSFER'
        THEN
            RAISE EXCEPTION
                'Transfer receipt reference is invalid';
        END IF;

        transfer_uuid := NEW."referenceId"::UUID;

        SELECT *
        INTO transit
        FROM "InventoryTransitCost"
        WHERE "transferId" = transfer_uuid
          AND "variantId" = NEW."variantId"
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'Transfer has no authoritative dispatch cost';
        END IF;

        IF transit."destinationId" <> NEW."locationId" THEN
            RAISE EXCEPTION
                'Transfer destination valuation mismatch';
        END IF;

        remaining_quantity :=
            transit."dispatchedQty" -
            transit."receivedQty";

        remaining_value :=
            transit."dispatchedValue" -
            transit."receivedValue";

        amount := r12_weighted_average_issue_value(
            remaining_quantity,
            remaining_value,
            NEW."quantityDelta"
        );

        UPDATE "InventoryTransitCost"
        SET
            "receivedQty" =
                "receivedQty" + NEW."quantityDelta",
            "receivedValue" =
                "receivedValue" + amount,
            "version" = "version" + 1,
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = transit."id";

        event_type := 'TRANSFER_RECEIPT';

        evidence := evidence ||
            jsonb_build_object(
                'transferId',transfer_uuid,
                'transitCostId',transit."id"
            );

    -- -------------------------------------------------------
    -- NEGATIVE INVENTORY ADJUSTMENTS
    -- -------------------------------------------------------

    ELSIF NEW."type"::TEXT = 'ADJUSTMENT'
          AND NEW."quantityDelta" < 0
          AND NEW."referenceType"
              IS DISTINCT FROM 'PROCUREMENT_SUPPLIER_RETURN'
    THEN
        amount := -r12_inventory_issue_cost(
            NEW."locationId",
            NEW."variantId",
            ABS(NEW."quantityDelta")
        );

        event_type := 'NEGATIVE_ADJUSTMENT';

    -- -------------------------------------------------------
    -- UNSUPPORTED MOVEMENTS FAIL CLOSED
    -- -------------------------------------------------------

    ELSE
        RAISE EXCEPTION
            'Authoritative costing adapter missing for movement type % / reference %',
            NEW."type",
            NEW."referenceType";
    END IF;

    PERFORM r12_post_inventory_cost_event(
        NEW."id",
        event_type,
        amount,
        evidence
    );

    RETURN NEW;
END;
$$;

COMMIT;
