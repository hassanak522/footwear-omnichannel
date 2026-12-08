BEGIN;

CREATE TABLE "InventoryValuationAuthorization" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "requestId" UUID NOT NULL UNIQUE,
    "locationId" UUID NOT NULL
        REFERENCES "Location"("id") ON DELETE RESTRICT,
    "variantId" UUID NOT NULL
        REFERENCES "ProductVariant"("id") ON DELETE RESTRICT,
    "purpose" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "totalValue" NUMERIC(24,6) NOT NULL,
    "reason" TEXT NOT NULL,
    "documentReference" TEXT NOT NULL,
    "requestedBy" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,
    "approvedBy" UUID
        REFERENCES "User"("id") ON DELETE RESTRICT,
    "approvedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "costEventId" UUID UNIQUE
        REFERENCES "InventoryCostEvent"("id")
        ON DELETE RESTRICT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("purpose" IN (
        'OPENING',
        'POSITIVE_ADJUSTMENT'
    )),

    CHECK ("quantity" > 0),
    CHECK ("totalValue" >= 0),
    CHECK (length(trim("reason")) >= 10),
    CHECK (length(trim("documentReference")) >= 3),

    CHECK ("status" IN (
        'PENDING',
        'APPROVED',
        'REJECTED',
        'CONSUMED'
    )),

    CHECK (
        "approvedBy" IS NULL
        OR "approvedBy" <> "requestedBy"
    ),

    CHECK (
        (
            "status" = 'PENDING'
            AND "approvedBy" IS NULL
            AND "approvedAt" IS NULL
            AND "consumedAt" IS NULL
            AND "costEventId" IS NULL
        )
        OR
        (
            "status" IN ('APPROVED','REJECTED')
            AND "approvedBy" IS NOT NULL
            AND "approvedAt" IS NOT NULL
            AND "consumedAt" IS NULL
            AND "costEventId" IS NULL
        )
        OR
        (
            "status" = 'CONSUMED'
            AND "approvedBy" IS NOT NULL
            AND "approvedAt" IS NOT NULL
            AND "consumedAt" IS NOT NULL
            AND "costEventId" IS NOT NULL
        )
    )
);

CREATE INDEX "InventoryValuationAuthorization_scope_idx"
ON "InventoryValuationAuthorization" (
    "locationId","variantId","status"
);

CREATE FUNCTION r12_valuation_authorization_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION
            'Valuation authorization cannot be deleted';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PENDING' THEN
            RAISE EXCEPTION
                'Valuation authorization must begin pending';
        END IF;

        RETURN NEW;
    END IF;

    IF (
        to_jsonb(NEW) -
        ARRAY[
            'status',
            'approvedBy',
            'approvedAt',
            'consumedAt',
            'costEventId'
        ]
    ) IS DISTINCT FROM (
        to_jsonb(OLD) -
        ARRAY[
            'status',
            'approvedBy',
            'approvedAt',
            'consumedAt',
            'costEventId'
        ]
    ) THEN
        RAISE EXCEPTION
            'Original valuation authorization evidence is immutable';
    END IF;

    IF OLD."status" = 'PENDING'
       AND NEW."status" IN ('APPROVED','REJECTED')
    THEN
        RETURN NEW;
    END IF;

    IF OLD."status" = 'APPROVED'
       AND NEW."status" = 'CONSUMED'
       AND NEW."approvedBy"
           IS NOT DISTINCT FROM OLD."approvedBy"
       AND NEW."approvedAt"
           IS NOT DISTINCT FROM OLD."approvedAt"
    THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION
        'Invalid valuation authorization transition';
END;
$$;

CREATE TRIGGER r12_valuation_authorization_guard_trigger
BEFORE INSERT OR UPDATE OR DELETE
ON "InventoryValuationAuthorization"
FOR EACH ROW
EXECUTE FUNCTION r12_valuation_authorization_guard();

-- ===========================================================
-- OPENING INVENTORY POSTING
-- ===========================================================

CREATE FUNCTION r12_post_opening_valuation(
    p_authorization UUID,
    p_actor UUID
)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
    a "InventoryValuationAuthorization"%ROWTYPE;
    physical_quantity INTEGER;
    event_id UUID;
BEGIN
    IF r12_costing_enabled() THEN
        RAISE EXCEPTION
            'Opening valuation is closed after activation';
    END IF;

    SELECT *
    INTO STRICT a
    FROM "InventoryValuationAuthorization"
    WHERE "id" = p_authorization
    FOR UPDATE;

    IF a."purpose" <> 'OPENING' THEN
        RAISE EXCEPTION
            'Authorization is not an opening valuation';
    END IF;

    IF p_actor IS DISTINCT FROM a."approvedBy" THEN
        RAISE EXCEPTION
            'Opening valuation must be posted by its approver';
    END IF;

    IF a."status" = 'CONSUMED' THEN
        RETURN a."costEventId";
    END IF;

    IF a."status" <> 'APPROVED' THEN
        RAISE EXCEPTION
            'Opening valuation requires independent approval';
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtext(
            a."locationId"::TEXT || ':' ||
            a."variantId"::TEXT
        )
    );

    SELECT "onHand"
    INTO physical_quantity
    FROM "StockBalance"
    WHERE "locationId" = a."locationId"
      AND "variantId" = a."variantId"
    FOR UPDATE;

    IF physical_quantity IS NULL
       OR physical_quantity <> a."quantity"
    THEN
        RAISE EXCEPTION
            'Physical stock has changed since authorization';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "InventoryCostBalance"
        WHERE "locationId" = a."locationId"
          AND "variantId" = a."variantId"
    ) OR EXISTS (
        SELECT 1
        FROM "InventoryCostEvent"
        WHERE "locationId" = a."locationId"
          AND "variantId" = a."variantId"
    ) THEN
        RAISE EXCEPTION
            'Opening inventory has already been valued';
    END IF;

    event_id := gen_random_uuid();

    INSERT INTO "InventoryCostEvent" (
        "id",
        "requestId",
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
        'opening:' || a."id"::TEXT,
        a."locationId",
        a."variantId",
        'OPENING',
        a."quantity",
        a."totalValue",
        0,
        a."quantity",
        0,
        a."totalValue",
        ROUND(a."totalValue"/a."quantity",6),
        'VALUATION_AUTHORIZATION',
        a."id"::TEXT,
        p_actor,
        jsonb_build_object(
            'authorizationId',a."id",
            'requestedBy',a."requestedBy",
            'approvedBy',a."approvedBy",
            'documentReference',a."documentReference",
            'reason',a."reason",
            'method','WEIGHTED_AVERAGE'
        )
    );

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
        a."locationId",
        a."variantId",
        a."quantity",
        a."totalValue",
        1,
        CURRENT_TIMESTAMP
    );

    UPDATE "InventoryValuationAuthorization"
    SET
        "status" = 'CONSUMED',
        "consumedAt" = CURRENT_TIMESTAMP,
        "costEventId" = event_id
    WHERE "id" = a."id";

    RETURN event_id;
END;
$$;

-- ===========================================================
-- AUTHORIZED POSITIVE ADJUSTMENT COSTING
-- ===========================================================

CREATE FUNCTION r12_positive_adjustment_cost_adapter()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    a "InventoryValuationAuthorization"%ROWTYPE;
    event_id UUID;
BEGIN
    IF NOT r12_costing_enabled()
       OR NEW."type"::TEXT <> 'ADJUSTMENT'
       OR NEW."quantityDelta" <= 0
    THEN
        RETURN NEW;
    END IF;

    IF NULLIF(
        NEW."metadata"->>'valuationAuthorizationId',
        ''
    ) IS NULL THEN
        RAISE EXCEPTION
            'Positive adjustment requires approved valuation';
    END IF;

    SELECT *
    INTO STRICT a
    FROM "InventoryValuationAuthorization"
    WHERE "id" = (
        NEW."metadata"->>'valuationAuthorizationId'
    )::UUID
    FOR UPDATE;

    IF a."purpose" <> 'POSITIVE_ADJUSTMENT'
       OR a."status" <> 'APPROVED'
       OR a."locationId" <> NEW."locationId"
       OR a."variantId" <> NEW."variantId"
       OR a."quantity" <> NEW."quantityDelta"
       OR a."approvedBy"
           IS DISTINCT FROM NEW."actorId"
    THEN
        RAISE EXCEPTION
            'Positive adjustment authorization mismatch';
    END IF;

    event_id := r12_post_inventory_cost_event(
        NEW."id",
        'POSITIVE_ADJUSTMENT',
        a."totalValue",
        jsonb_build_object(
            'authorizationId',a."id",
            'requestedBy',a."requestedBy",
            'approvedBy',a."approvedBy",
            'documentReference',a."documentReference",
            'reason',a."reason"
        )
    );

    UPDATE "InventoryValuationAuthorization"
    SET
        "status" = 'CONSUMED',
        "consumedAt" = CURRENT_TIMESTAMP,
        "costEventId" = event_id
    WHERE "id" = a."id";

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_b_positive_adjustment_cost_adapter
AFTER INSERT ON "StockMovement"
FOR EACH ROW
EXECUTE FUNCTION r12_positive_adjustment_cost_adapter();

-- ===========================================================
-- LEDGER RECONCILIATION
-- ===========================================================

CREATE FUNCTION r12_assert_cost_ledger_balance(
    p_location UUID,
    p_variant UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    ledger_quantity BIGINT;
    ledger_value NUMERIC;
    balance_quantity INTEGER;
    balance_value NUMERIC;
BEGIN
    SELECT
        COALESCE(SUM("quantityDelta"),0),
        COALESCE(SUM("valueDelta"),0)
    INTO ledger_quantity,ledger_value
    FROM "InventoryCostEvent"
    WHERE "locationId" = p_location
      AND "variantId" = p_variant;

    SELECT "quantity","totalValue"
    INTO balance_quantity,balance_value
    FROM "InventoryCostBalance"
    WHERE "locationId" = p_location
      AND "variantId" = p_variant;

    IF ledger_quantity <>
       COALESCE(balance_quantity,0)
       OR ledger_value <>
       COALESCE(balance_value,0)
    THEN
        RAISE EXCEPTION
            'Cost balance does not reconcile with immutable ledger';
    END IF;
END;
$$;

CREATE FUNCTION r12_cost_ledger_balance_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP IN ('UPDATE','DELETE') THEN
        PERFORM r12_assert_cost_ledger_balance(
            OLD."locationId",
            OLD."variantId"
        );
    END IF;

    IF TG_OP IN ('INSERT','UPDATE') THEN
        PERFORM r12_assert_cost_ledger_balance(
            NEW."locationId",
            NEW."variantId"
        );
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER r12_cost_balance_ledger_guard
AFTER INSERT OR UPDATE OR DELETE
ON "InventoryCostBalance"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_cost_ledger_balance_guard();

CREATE CONSTRAINT TRIGGER r12_cost_event_balance_guard
AFTER INSERT ON "InventoryCostEvent"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_cost_ledger_balance_guard();

-- ===========================================================
-- AUTHORIZATION TO COST EVENT RECONCILIATION
-- ===========================================================

CREATE FUNCTION r12_authorization_consumption_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    e "InventoryCostEvent"%ROWTYPE;
BEGIN
    IF NEW."status" <> 'CONSUMED' THEN
        RETURN NULL;
    END IF;

    SELECT *
    INTO STRICT e
    FROM "InventoryCostEvent"
    WHERE "id" = NEW."costEventId";

    IF e."locationId" <> NEW."locationId"
       OR e."variantId" <> NEW."variantId"
       OR e."quantityDelta" <> NEW."quantity"
       OR e."valueDelta" <> NEW."totalValue"
       OR e."type"::TEXT <> NEW."purpose"
       OR e."actorId"
           IS DISTINCT FROM NEW."approvedBy"
       OR e."evidence"->>'authorizationId'
           IS DISTINCT FROM NEW."id"::TEXT
    THEN
        RAISE EXCEPTION
            'Consumed authorization does not match cost event';
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER r12_authorization_consumption_guard_trigger
AFTER INSERT OR UPDATE
ON "InventoryValuationAuthorization"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_authorization_consumption_guard();

-- ===========================================================
-- LOCATION VALUATION SUMMARY
-- ===========================================================

CREATE VIEW "InventoryLocationValuationSummary" AS
SELECT
    "locationId",
    SUM("physicalQuantity") AS "physicalQuantity",
    SUM(COALESCE("valuedQuantity",0)) AS "valuedQuantity",
    COUNT(*) FILTER (
        WHERE "status" IN (
            'UNVALUED',
            'QUANTITY_MISMATCH'
        )
    ) AS "unreconciledRows",
    SUM("inventoryValue") AS "recordedInventoryValue",
    CASE
        WHEN COUNT(*) FILTER (
            WHERE "status" IN (
                'UNVALUED',
                'QUANTITY_MISMATCH'
            )
        ) = 0
        THEN COALESCE(SUM("inventoryValue"),0)
        ELSE NULL
    END AS "reconciledInventoryValue"
FROM "InventoryCostReconciliation"
GROUP BY "locationId";

CREATE VIEW "InventoryCostLedgerReconciliation" AS
WITH ledger AS (
    SELECT
        "locationId",
        "variantId",
        SUM("quantityDelta") AS "ledgerQuantity",
        SUM("valueDelta") AS "ledgerValue"
    FROM "InventoryCostEvent"
    GROUP BY "locationId","variantId"
)
SELECT
    COALESCE(b."locationId",l."locationId")
        AS "locationId",
    COALESCE(b."variantId",l."variantId")
        AS "variantId",
    COALESCE(b."quantity",0) AS "balanceQuantity",
    COALESCE(l."ledgerQuantity",0) AS "ledgerQuantity",
    COALESCE(b."totalValue",0) AS "balanceValue",
    COALESCE(l."ledgerValue",0) AS "ledgerValue",
    (
        COALESCE(b."quantity",0) =
        COALESCE(l."ledgerQuantity",0)
        AND
        COALESCE(b."totalValue",0) =
        COALESCE(l."ledgerValue",0)
    ) AS "reconciled"
FROM "InventoryCostBalance" b
FULL OUTER JOIN ledger l
    ON b."locationId" = l."locationId"
    AND b."variantId" = l."variantId";

COMMIT;
