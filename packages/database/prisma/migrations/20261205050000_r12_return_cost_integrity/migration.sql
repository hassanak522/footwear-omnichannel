BEGIN;

CREATE TABLE "InventoryReturnCostEntitlement" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "saleId" UUID NOT NULL
        REFERENCES "PosSale"("id")
        ON DELETE RESTRICT,

    "variantId" UUID NOT NULL
        REFERENCES "ProductVariant"("id")
        ON DELETE RESTRICT,

    "locationId" UUID NOT NULL
        REFERENCES "Location"("id")
        ON DELETE RESTRICT,

    "originalCostEventId" UUID UNIQUE
        REFERENCES "InventoryCostEvent"("id")
        ON DELETE RESTRICT,

    "costBasis" TEXT NOT NULL,

    "soldQuantity" INTEGER NOT NULL,

    "originalCost" NUMERIC(24,6) NOT NULL,

    "returnedQuantity" INTEGER NOT NULL DEFAULT 0,

    "restoredCost" NUMERIC(24,6) NOT NULL DEFAULT 0,

    "version" INTEGER NOT NULL DEFAULT 0,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    "updatedAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    UNIQUE ("saleId","variantId"),

    CHECK ("soldQuantity" > 0),

    CHECK ("originalCost" >= 0),

    CHECK (
        "returnedQuantity" >= 0
        AND "returnedQuantity" <= "soldQuantity"
    ),

    CHECK (
        "restoredCost" >= 0
        AND "restoredCost" <= "originalCost"
    ),

    CHECK (
        "returnedQuantity" <> "soldQuantity"
        OR "restoredCost" = "originalCost"
    ),

    CHECK (
        (
            "costBasis" = 'AUTHORITATIVE_LEDGER'
            AND "originalCostEventId" IS NOT NULL
        )
        OR
        (
            "costBasis" = 'LEGACY_SNAPSHOT'
            AND "originalCostEventId" IS NULL
        )
    )
);

CREATE TABLE "InventoryReturnCostAllocation" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "entitlementId" UUID NOT NULL
        REFERENCES "InventoryReturnCostEntitlement"("id")
        ON DELETE RESTRICT,

    "returnLineId" UUID NOT NULL UNIQUE
        REFERENCES "PosReturnLine"("id")
        ON DELETE RESTRICT,

    "costEventId" UUID NOT NULL UNIQUE
        REFERENCES "InventoryCostEvent"("id")
        ON DELETE RESTRICT,

    "quantity" INTEGER NOT NULL,

    "restoredCost" NUMERIC(24,6) NOT NULL,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("quantity" > 0),

    CHECK ("restoredCost" >= 0)
);

CREATE INDEX "InventoryReturnCostAllocation_entitlement_idx"
ON "InventoryReturnCostAllocation" ("entitlementId");

-- ===========================================================
-- IMMUTABLE RETURN COST ALLOCATIONS
-- ===========================================================

CREATE FUNCTION r12_return_cost_allocation_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'Posted return cost allocations are immutable';
END;
$$;

CREATE TRIGGER r12_return_cost_allocation_immutable_trigger
BEFORE UPDATE OR DELETE
ON "InventoryReturnCostAllocation"
FOR EACH ROW
EXECUTE FUNCTION r12_return_cost_allocation_immutable();

-- ===========================================================
-- ENTITLEMENT UPDATE PROTECTION
-- ===========================================================

CREATE FUNCTION r12_return_cost_entitlement_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION
            'Return cost entitlement cannot be deleted';
    END IF;

    IF (
        to_jsonb(NEW) -
        ARRAY[
            'returnedQuantity',
            'restoredCost',
            'version',
            'updatedAt'
        ]
    ) IS DISTINCT FROM (
        to_jsonb(OLD) -
        ARRAY[
            'returnedQuantity',
            'restoredCost',
            'version',
            'updatedAt'
        ]
    ) THEN
        RAISE EXCEPTION
            'Original sale cost entitlement is immutable';
    END IF;

    IF NEW."returnedQuantity" < OLD."returnedQuantity"
       OR NEW."restoredCost" < OLD."restoredCost"
       OR NEW."version" <> OLD."version" + 1
    THEN
        RAISE EXCEPTION
            'Invalid return cost entitlement transition';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_return_cost_entitlement_guard_trigger
BEFORE UPDATE OR DELETE
ON "InventoryReturnCostEntitlement"
FOR EACH ROW
EXECUTE FUNCTION r12_return_cost_entitlement_guard();

-- ===========================================================
-- CUSTOMER RETURN COST RESTORATION
-- ===========================================================

CREATE FUNCTION r12_customer_return_cost_adapter()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    r "PosReturn"%ROWTYPE;
    l "PosReturnLine"%ROWTYPE;
    s "PosSale"%ROWTYPE;
    original_event "InventoryCostEvent"%ROWTYPE;
    entitlement "InventoryReturnCostEntitlement"%ROWTYPE;

    sold_quantity INTEGER;
    historical_return_quantity INTEGER;
    snapshot_cost NUMERIC;
    missing_snapshot_count BIGINT;
    original_cost NUMERIC;
    cost_basis TEXT;
    original_event_id UUID;

    prior_quantity INTEGER;
    next_quantity INTEGER;

    cumulative_before NUMERIC;
    cumulative_after NUMERIC;
    restoration NUMERIC;

    event_id UUID;
BEGIN
    IF NOT r12_costing_enabled()
       OR NEW."type"::TEXT <> 'SALE_RETURN'
       OR NEW."quantityDelta" <= 0
    THEN
        RETURN NEW;
    END IF;

    IF NEW."referenceType"
       IS DISTINCT FROM 'POS_RETURN'
    THEN
        RAISE EXCEPTION
            'Unsupported customer return reference';
    END IF;

    SELECT *
    INTO STRICT r
    FROM "PosReturn"
    WHERE "id" = NEW."referenceId"::UUID;

    SELECT *
    INTO STRICT l
    FROM "PosReturnLine"
    WHERE "returnId" = r."id"
      AND "variantId" = NEW."variantId";

    SELECT *
    INTO STRICT s
    FROM "PosSale"
    WHERE "id" = r."saleId";

    IF r."status"::TEXT <> 'APPROVED'
       OR s."status"::TEXT <> 'ACCEPTED'
       OR r."locationId" <> NEW."locationId"
       OR s."locationId" <> NEW."locationId"
       OR l."quantity" <> NEW."quantityDelta"
       OR r."approvedById"
           IS DISTINCT FROM NEW."actorId"
    THEN
        RAISE EXCEPTION
            'Customer return evidence mismatch';
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtext(
            'return-cost:' ||
            s."id"::TEXT || ':' ||
            NEW."variantId"::TEXT
        )
    );

    SELECT *
    INTO entitlement
    FROM "InventoryReturnCostEntitlement"
    WHERE "saleId" = s."id"
      AND "variantId" = NEW."variantId"
    FOR UPDATE;

    IF NOT FOUND THEN

        SELECT
            COALESCE(SUM("quantity"),0),
            SUM("quantity" * "unitCostAtSale"),
            COUNT(*) FILTER (
                WHERE "unitCostAtSale" IS NULL
            )
        INTO
            sold_quantity,
            snapshot_cost,
            missing_snapshot_count
        FROM "PosSaleLine"
        WHERE "saleId" = s."id"
          AND "variantId" = NEW."variantId";

        IF sold_quantity <= 0 THEN
            RAISE EXCEPTION
                'Original sold quantity is unavailable';
        END IF;

        SELECT *
        INTO original_event
        FROM "InventoryCostEvent"
        WHERE "referenceType" = 'POS_SALE'
          AND "referenceId" = s."id"::TEXT
          AND "locationId" = NEW."locationId"
          AND "variantId" = NEW."variantId"
          AND "type" = 'RETAIL_SALE';

        IF FOUND THEN

            IF ABS(original_event."quantityDelta")
               <> sold_quantity
            THEN
                RAISE EXCEPTION
                    'Original sale cost quantity mismatch';
            END IF;

            original_cost :=
                ABS(original_event."valueDelta");

            original_event_id :=
                original_event."id";

            cost_basis :=
                'AUTHORITATIVE_LEDGER';

        ELSE

            IF missing_snapshot_count <> 0
               OR snapshot_cost IS NULL
               OR snapshot_cost < 0
            THEN
                RAISE EXCEPTION
                    'Historical sale cost evidence is missing';
            END IF;

            original_cost :=
                ROUND(snapshot_cost,6);

            original_event_id := NULL;

            cost_basis := 'LEGACY_SNAPSHOT';

        END IF;

        INSERT INTO "InventoryReturnCostEntitlement" (
            "saleId",
            "variantId",
            "locationId",
            "originalCostEventId",
            "costBasis",
            "soldQuantity",
            "originalCost"
        )
        VALUES (
            s."id",
            NEW."variantId",
            NEW."locationId",
            original_event_id,
            cost_basis,
            sold_quantity,
            original_cost
        )
        RETURNING *
        INTO entitlement;

    END IF;

    -- Include approved historical returns when calculating
    -- remaining original-sale entitlement.

    SELECT COALESCE(SUM(rl."quantity"),0)
    INTO historical_return_quantity
    FROM "PosReturnLine" rl
    JOIN "PosReturn" pr
      ON pr."id" = rl."returnId"
    WHERE pr."saleId" = s."id"
      AND pr."status"::TEXT = 'APPROVED'
      AND rl."variantId" = NEW."variantId"
      AND rl."id" <> l."id"
      AND NOT EXISTS (
          SELECT 1
          FROM "InventoryReturnCostAllocation" a
          WHERE a."returnLineId" = rl."id"
      );

    prior_quantity :=
        historical_return_quantity +
        entitlement."returnedQuantity";

    next_quantity :=
        prior_quantity + NEW."quantityDelta";

    IF next_quantity > entitlement."soldQuantity"
       OR prior_quantity < 0
    THEN
        RAISE EXCEPTION
            'Original sale return cost entitlement exceeded';
    END IF;

    cumulative_before := TRUNC(
        entitlement."originalCost" *
        prior_quantity /
        entitlement."soldQuantity",
        6
    );

    IF next_quantity = entitlement."soldQuantity" THEN

        cumulative_after :=
            entitlement."originalCost";

    ELSE

        cumulative_after := TRUNC(
            entitlement."originalCost" *
            next_quantity /
            entitlement."soldQuantity",
            6
        );

    END IF;

    restoration :=
        cumulative_after - cumulative_before;

    IF restoration < 0 THEN
        RAISE EXCEPTION
            'Invalid customer return cost restoration';
    END IF;

    event_id := r12_post_inventory_cost_event(
        NEW."id",
        'CUSTOMER_RETURN',
        restoration,
        jsonb_build_object(
            'saleId',s."id",
            'returnId',r."id",
            'returnLineId',l."id",
            'entitlementId',entitlement."id",
            'costBasis',entitlement."costBasis",
            'originalCostEventId',
                entitlement."originalCostEventId",
            'originalCost',entitlement."originalCost",
            'soldQuantity',entitlement."soldQuantity",
            'previouslyReturnedQuantity',prior_quantity,
            'restoredCost',restoration,
            'quarantined',l."quarantined"
        )
    );

    INSERT INTO "InventoryReturnCostAllocation" (
        "entitlementId",
        "returnLineId",
        "costEventId",
        "quantity",
        "restoredCost"
    )
    VALUES (
        entitlement."id",
        l."id",
        event_id,
        NEW."quantityDelta",
        restoration
    );

    UPDATE "InventoryReturnCostEntitlement"
    SET
        "returnedQuantity" =
            "returnedQuantity" + NEW."quantityDelta",

        "restoredCost" =
            "restoredCost" + restoration,

        "version" = "version" + 1,

        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "id" = entitlement."id";

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_c_customer_return_cost_adapter
AFTER INSERT ON "StockMovement"
FOR EACH ROW
EXECUTE FUNCTION r12_customer_return_cost_adapter();

-- ===========================================================
-- RECIPROCAL ALLOCATION EVIDENCE
-- ===========================================================

CREATE FUNCTION r12_assert_return_cost_allocation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    e "InventoryCostEvent"%ROWTYPE;
    l "PosReturnLine"%ROWTYPE;
    r "PosReturn"%ROWTYPE;
    t "InventoryReturnCostEntitlement"%ROWTYPE;
BEGIN
    SELECT *
    INTO STRICT e
    FROM "InventoryCostEvent"
    WHERE "id" = NEW."costEventId";

    SELECT *
    INTO STRICT l
    FROM "PosReturnLine"
    WHERE "id" = NEW."returnLineId";

    SELECT *
    INTO STRICT r
    FROM "PosReturn"
    WHERE "id" = l."returnId";

    SELECT *
    INTO STRICT t
    FROM "InventoryReturnCostEntitlement"
    WHERE "id" = NEW."entitlementId";

    IF e."type"::TEXT <> 'CUSTOMER_RETURN'
       OR e."referenceType" <> 'POS_RETURN'
       OR e."referenceId" <> r."id"::TEXT
       OR e."variantId" <> l."variantId"
       OR e."variantId" <> t."variantId"
       OR e."locationId" <> t."locationId"
       OR r."saleId" <> t."saleId"
       OR e."quantityDelta" <> NEW."quantity"
       OR l."quantity" <> NEW."quantity"
       OR e."valueDelta" <> NEW."restoredCost"
    THEN
        RAISE EXCEPTION
            'Return cost allocation evidence mismatch';
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER r12_return_cost_allocation_guard
AFTER INSERT
ON "InventoryReturnCostAllocation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_assert_return_cost_allocation();

-- ===========================================================
-- ENTITLEMENT TOTAL RECONCILIATION
-- ===========================================================

CREATE FUNCTION r12_assert_return_cost_entitlement(
    p_entitlement UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    t "InventoryReturnCostEntitlement"%ROWTYPE;
    allocated_quantity BIGINT;
    allocated_cost NUMERIC;
BEGIN
    SELECT *
    INTO STRICT t
    FROM "InventoryReturnCostEntitlement"
    WHERE "id" = p_entitlement;

    SELECT
        COALESCE(SUM("quantity"),0),
        COALESCE(SUM("restoredCost"),0)
    INTO allocated_quantity,allocated_cost
    FROM "InventoryReturnCostAllocation"
    WHERE "entitlementId" = p_entitlement;

    IF allocated_quantity <> t."returnedQuantity"
       OR allocated_cost <> t."restoredCost"
    THEN
        RAISE EXCEPTION
            'Return cost entitlement totals do not reconcile';
    END IF;
END;
$$;

CREATE FUNCTION r12_return_cost_entitlement_reconcile()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_TABLE_NAME = 'InventoryReturnCostAllocation' THEN

        PERFORM r12_assert_return_cost_entitlement(
            NEW."entitlementId"
        );

    ELSE

        PERFORM r12_assert_return_cost_entitlement(
            NEW."id"
        );

    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER r12_return_entitlement_reconcile
AFTER INSERT OR UPDATE
ON "InventoryReturnCostEntitlement"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_return_cost_entitlement_reconcile();

CREATE CONSTRAINT TRIGGER r12_return_allocation_reconcile
AFTER INSERT
ON "InventoryReturnCostAllocation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_return_cost_entitlement_reconcile();

-- ===========================================================
-- COSTED PHYSICAL MOVEMENT IMMUTABILITY
-- ===========================================================

CREATE FUNCTION r12_costed_movement_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "InventoryCostEvent"
        WHERE "movementId" = OLD."id"
    ) THEN
        RAISE EXCEPTION
            'Valued stock movements cannot be modified or deleted';
    END IF;

    IF r12_costing_enabled() THEN
        RAISE EXCEPTION
            'Stock movement history is immutable during active costing';
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_costed_movement_immutable_trigger
BEFORE UPDATE OR DELETE
ON "StockMovement"
FOR EACH ROW
EXECUTE FUNCTION r12_costed_movement_immutable();

-- ===========================================================
-- RETURN COST REPORTING
-- ===========================================================

CREATE VIEW "InventoryCustomerReturnCostEvidence" AS
SELECT
    a."id" AS "allocationId",
    a."costEventId",
    a."returnLineId",
    r."id" AS "returnId",
    t."saleId",
    t."locationId",
    t."variantId",
    t."costBasis",
    t."originalCostEventId",
    t."soldQuantity",
    t."originalCost",
    a."quantity" AS "returnedQuantity",
    a."restoredCost",
    l."quarantined",
    a."createdAt"
FROM "InventoryReturnCostAllocation" a
JOIN "InventoryReturnCostEntitlement" t
    ON t."id" = a."entitlementId"
JOIN "PosReturnLine" l
    ON l."id" = a."returnLineId"
JOIN "PosReturn" r
    ON r."id" = l."returnId";

COMMIT;
