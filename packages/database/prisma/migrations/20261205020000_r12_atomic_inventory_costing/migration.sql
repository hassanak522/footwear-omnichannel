BEGIN;

-- ===========================================================
-- COSTING ACTIVATION STATE
-- ===========================================================

CREATE FUNCTION r12_costing_enabled()
RETURNS BOOLEAN
LANGUAGE sql
VOLATILE
AS $$
    SELECT COALESCE(
        (
            SELECT "enabled"
            FROM "InventoryCostControl"
            WHERE "id" = 'GLOBAL'
        ),
        FALSE
    );
$$;

-- ===========================================================
-- CENTRAL ATOMIC COST EVENT POSTING
-- ===========================================================

CREATE FUNCTION r12_post_inventory_cost_event(
    p_movement UUID,
    p_type "InventoryCostEventType",
    p_value NUMERIC,
    p_evidence JSONB
)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
    m "StockMovement"%ROWTYPE;
    b "InventoryCostBalance"%ROWTYPE;
    event_id UUID;
    next_quantity INTEGER;
    next_value NUMERIC;
    event_value NUMERIC;
BEGIN
    SELECT *
    INTO STRICT m
    FROM "StockMovement"
    WHERE "id" = p_movement;

    IF m."quantityDelta" = 0 THEN
        RAISE EXCEPTION
            'Zero quantity movement cannot create a physical cost event';
    END IF;

    IF p_value IS NULL THEN
        RAISE EXCEPTION
            'Authoritative inventory cost evidence is missing';
    END IF;

    IF p_evidence IS NULL THEN
        RAISE EXCEPTION
            'Cost event evidence is required';
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtext(
            m."locationId"::TEXT || ':' ||
            m."variantId"::TEXT
        )
    );

    IF EXISTS (
        SELECT 1
        FROM "InventoryCostEvent"
        WHERE "movementId" = m."id"
    ) THEN
        RAISE EXCEPTION
            'Physical movement has already been valued';
    END IF;

    INSERT INTO "InventoryCostBalance" (
        "id",
        "locationId",
        "variantId",
        "quantity",
        "totalValue",
        "version",
        "updatedAt"
    )
    VALUES (
        gen_random_uuid(),
        m."locationId",
        m."variantId",
        0,
        0,
        0,
        CURRENT_TIMESTAMP
    )
    ON CONFLICT ("locationId","variantId")
    DO NOTHING;

    SELECT *
    INTO STRICT b
    FROM "InventoryCostBalance"
    WHERE "locationId" = m."locationId"
      AND "variantId" = m."variantId"
    FOR UPDATE;

    event_value := ROUND(p_value,6);

    IF m."quantityDelta" > 0
       AND event_value < 0
    THEN
        RAISE EXCEPTION
            'Inbound inventory value cannot be negative';
    END IF;

    IF m."quantityDelta" < 0
       AND event_value > 0
    THEN
        RAISE EXCEPTION
            'Outbound inventory value cannot be positive';
    END IF;

    next_quantity :=
        b."quantity" + m."quantityDelta";

    next_value :=
        b."totalValue" + event_value;

    IF next_quantity < 0 OR next_value < 0 THEN
        RAISE EXCEPTION
            'Inventory valuation would become negative';
    END IF;

    IF next_quantity = 0 AND next_value <> 0 THEN
        RAISE EXCEPTION
            'Depleted inventory cannot retain carrying value';
    END IF;

    event_id := gen_random_uuid();

    INSERT INTO "InventoryCostEvent" (
        "id",
        "requestId",
        "movementId",
        "locationId",
        "variantId",
        "type",
        "quantityDelta",
        "valueDelta",
        "quantityBefore",
        "quantityAfter",
        "valueBefore",
        "valueAfter",
        "unitCost",
        "referenceType",
        "referenceId",
        "actorId",
        "evidence"
    )
    VALUES (
        event_id,
        'movement:' || m."id"::TEXT,
        m."id",
        m."locationId",
        m."variantId",
        p_type,
        m."quantityDelta",
        event_value,
        b."quantity",
        next_quantity,
        b."totalValue",
        next_value,
        ROUND(
            ABS(event_value) /
            ABS(m."quantityDelta"),
            6
        ),
        COALESCE(
            NULLIF(m."referenceType",''),
            'STOCK_MOVEMENT'
        ),
        COALESCE(
            NULLIF(m."referenceId",''),
            m."id"::TEXT
        ),
        m."actorId",
        p_evidence
    );

    UPDATE "InventoryCostBalance"
    SET
        "quantity" = next_quantity,
        "totalValue" = next_value,
        "version" = "version" + 1,
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "id" = b."id";

    RETURN event_id;
END;
$$;

-- ===========================================================
-- AUTHORITATIVE OUTBOUND WEIGHTED AVERAGE
-- ===========================================================

CREATE FUNCTION r12_inventory_issue_cost(
    p_location UUID,
    p_variant UUID,
    p_quantity INTEGER
)
RETURNS NUMERIC
LANGUAGE plpgsql
AS $$
DECLARE
    b "InventoryCostBalance"%ROWTYPE;
BEGIN
    PERFORM pg_advisory_xact_lock(
        hashtext(
            p_location::TEXT || ':' ||
            p_variant::TEXT
        )
    );

    SELECT *
    INTO b
    FROM "InventoryCostBalance"
    WHERE "locationId" = p_location
      AND "variantId" = p_variant
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Opening inventory valuation is missing';
    END IF;

    RETURN r12_weighted_average_issue_value(
        b."quantity",
        b."totalValue",
        p_quantity
    );
END;
$$;

-- ===========================================================
-- STOCK MOVEMENT COSTING DISPATCHER
-- ===========================================================

CREATE FUNCTION r12_cost_stock_movement()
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

CREATE TRIGGER r12_cost_stock_movement_trigger
AFTER INSERT ON "StockMovement"
FOR EACH ROW
EXECUTE FUNCTION r12_cost_stock_movement();

-- ===========================================================
-- DEFERRED PHYSICAL AND VALUED QUANTITY RECONCILIATION
-- ===========================================================

CREATE FUNCTION r12_assert_inventory_cost_quantity(
    p_location UUID,
    p_variant UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    physical_quantity INTEGER;
    valued_quantity INTEGER;
BEGIN
    IF NOT r12_costing_enabled() THEN
        RETURN;
    END IF;

    SELECT "onHand"
    INTO physical_quantity
    FROM "StockBalance"
    WHERE "locationId" = p_location
      AND "variantId" = p_variant;

    SELECT "quantity"
    INTO valued_quantity
    FROM "InventoryCostBalance"
    WHERE "locationId" = p_location
      AND "variantId" = p_variant;

    IF COALESCE(physical_quantity,0)
       <> COALESCE(valued_quantity,0)
    THEN
        RAISE EXCEPTION
            'Inventory quantity and cost ledger mismatch: location %, variant %',
            p_location,
            p_variant;
    END IF;
END;
$$;

CREATE FUNCTION r12_inventory_cost_quantity_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP IN ('UPDATE','DELETE') THEN
        PERFORM r12_assert_inventory_cost_quantity(
            OLD."locationId",
            OLD."variantId"
        );
    END IF;

    IF TG_OP IN ('INSERT','UPDATE') THEN
        PERFORM r12_assert_inventory_cost_quantity(
            NEW."locationId",
            NEW."variantId"
        );
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER r12_physical_cost_quantity_guard
AFTER INSERT OR UPDATE OR DELETE ON "StockBalance"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_inventory_cost_quantity_guard();

CREATE CONSTRAINT TRIGGER r12_valued_cost_quantity_guard
AFTER INSERT OR UPDATE OR DELETE ON "InventoryCostBalance"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_inventory_cost_quantity_guard();

-- ===========================================================
-- PREVENT PREMATURE COSTING ACTIVATION
-- ===========================================================

CREATE FUNCTION r12_inventory_cost_activation_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."enabled"
       AND NOT OLD."enabled"
    THEN
        RAISE EXCEPTION
            'Costing activation is blocked until transaction adapters and opening valuation are complete';
    END IF;

    IF OLD."enabled"
       AND NOT NEW."enabled"
    THEN
        RAISE EXCEPTION
            'Authoritative costing cannot be disabled without a controlled transition';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_inventory_cost_activation_guard_trigger
BEFORE UPDATE ON "InventoryCostControl"
FOR EACH ROW
EXECUTE FUNCTION r12_inventory_cost_activation_guard();

-- ===========================================================
-- TRANSIT VALUATION REPORT
-- ===========================================================

CREATE VIEW "InventoryTransitCostReconciliation" AS
SELECT
    "transferId",
    "variantId",
    "sourceId",
    "destinationId",
    "dispatchedQty",
    "receivedQty",
    "dispatchedQty" - "receivedQty"
        AS "outstandingQuantity",
    "dispatchedValue",
    "receivedValue",
    "dispatchedValue" - "receivedValue"
        AS "outstandingValue"
FROM "InventoryTransitCost";

COMMIT;
