BEGIN;

CREATE TABLE "InventoryCostActivation" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "requestId" UUID NOT NULL UNIQUE,

    "requestedBy" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "approvedBy" UUID
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "reason" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "status" TEXT NOT NULL DEFAULT 'PENDING',

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    "approvedAt" TIMESTAMP(3),

    "activatedAt" TIMESTAMP(3),

    "openingRows" INTEGER,

    "openingQuantity" BIGINT,

    "openingValue" NUMERIC(30,6),

    CHECK (length(trim("reason")) >= 10),

    CHECK (length(trim("documentReference")) >= 3),

    CHECK (
        "approvedBy" IS NULL
        OR "approvedBy" <> "requestedBy"
    ),

    CHECK (
        "status" IN (
            'PENDING',
            'REJECTED',
            'ACTIVATED'
        )
    ),

    CHECK (
        (
            "status" = 'PENDING'
            AND "approvedBy" IS NULL
            AND "approvedAt" IS NULL
            AND "activatedAt" IS NULL
            AND "openingRows" IS NULL
            AND "openingQuantity" IS NULL
            AND "openingValue" IS NULL
        )
        OR
        (
            "status" = 'REJECTED'
            AND "approvedBy" IS NOT NULL
            AND "approvedAt" IS NOT NULL
            AND "activatedAt" IS NULL
            AND "openingRows" IS NULL
            AND "openingQuantity" IS NULL
            AND "openingValue" IS NULL
        )
        OR
        (
            "status" = 'ACTIVATED'
            AND "approvedBy" IS NOT NULL
            AND "approvedAt" IS NOT NULL
            AND "activatedAt" IS NOT NULL
            AND "openingRows" IS NOT NULL
            AND "openingRows" >= 0
            AND "openingQuantity" IS NOT NULL
            AND "openingQuantity" >= 0
            AND "openingValue" IS NOT NULL
            AND "openingValue" >= 0
        )
    )
);

CREATE UNIQUE INDEX "InventoryCostActivation_single_pending"
ON "InventoryCostActivation" ("status")
WHERE "status" = 'PENDING';

CREATE UNIQUE INDEX "InventoryCostActivation_single_completed"
ON "InventoryCostActivation" ("status")
WHERE "status" = 'ACTIVATED';

CREATE FUNCTION r12_activation_record_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION
            'Activation evidence cannot be deleted';
    END IF;

    IF TG_OP = 'INSERT' THEN

        IF NEW."status" <> 'PENDING' THEN
            RAISE EXCEPTION
                'Activation requests must begin pending';
        END IF;

        RETURN NEW;

    END IF;

    IF OLD."status" <> 'PENDING' THEN
        RAISE EXCEPTION
            'Completed activation evidence is immutable';
    END IF;

    IF ROW(
        NEW."id",
        NEW."requestId",
        NEW."requestedBy",
        NEW."reason",
        NEW."documentReference",
        NEW."createdAt"
    ) IS DISTINCT FROM ROW(
        OLD."id",
        OLD."requestId",
        OLD."requestedBy",
        OLD."reason",
        OLD."documentReference",
        OLD."createdAt"
    ) THEN

        RAISE EXCEPTION
            'Original activation evidence is immutable';

    END IF;

    IF NEW."status" NOT IN (
        'REJECTED',
        'ACTIVATED'
    ) THEN

        RAISE EXCEPTION
            'Invalid activation transition';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_activation_record_guard_trigger
BEFORE INSERT OR UPDATE OR DELETE
ON "InventoryCostActivation"
FOR EACH ROW
EXECUTE FUNCTION r12_activation_record_guard();

-- ===========================================================
-- IMMUTABLE OPENING STOCK SNAPSHOTS
-- ===========================================================

CREATE FUNCTION r12_opening_snapshot_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF ROW(
        NEW."openingStockBalanceId",
        NEW."openingStockVersion",
        NEW."openingStockUpdatedAt"
    ) IS DISTINCT FROM ROW(
        OLD."openingStockBalanceId",
        OLD."openingStockVersion",
        OLD."openingStockUpdatedAt"
    ) THEN

        RAISE EXCEPTION
            'Opening valuation stock snapshot is immutable';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_opening_snapshot_immutable_trigger
BEFORE UPDATE
ON "InventoryValuationAuthorization"
FOR EACH ROW
EXECUTE FUNCTION r12_opening_snapshot_immutable();

-- ===========================================================
-- GLOBAL COSTING RECONCILIATION
-- ===========================================================

CREATE FUNCTION r12_assert_complete_opening_costing()
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF EXISTS (
        SELECT 1
        FROM "StockBalance"
        WHERE "onHand" < 0
           OR "reservedOffline" <> 0
    ) THEN

        RAISE EXCEPTION
            'Negative stock or offline reservations remain';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM "StockTransferItem"
        WHERE "dispatchedQty" <>
              "receivedQty"
              + "damagedQty"
              + "shortageQty"
    ) THEN

        RAISE EXCEPTION
            'Unsettled transfer inventory remains';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM "PosOfflineAuthorization"
        WHERE "status"::TEXT <> 'RECONCILED'
    ) THEN

        RAISE EXCEPTION
            'Unreconciled offline authorizations remain';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM "InventoryCostReconciliation"
        WHERE "status" IN (
            'UNVALUED',
            'QUANTITY_MISMATCH'
        )
    ) THEN

        RAISE EXCEPTION
            'Physical and valued inventory are not reconciled';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM "InventoryCostEvent"
        WHERE "type" <> 'OPENING'
    ) THEN

        RAISE EXCEPTION
            'Unexpected non-opening costing activity';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM "InventoryCostEvent" e
        LEFT JOIN "InventoryValuationAuthorization" a
          ON a."costEventId" = e."id"
         AND a."purpose" = 'OPENING'
         AND a."status" = 'CONSUMED'
        WHERE e."type" = 'OPENING'
          AND (
              a."id" IS NULL
              OR a."locationId" <> e."locationId"
              OR a."variantId" <> e."variantId"
              OR a."quantity" <> e."quantityDelta"
              OR a."totalValue" <> e."valueDelta"
          )
    ) THEN

        RAISE EXCEPTION
            'Opening cost event lacks consumed authorization';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM "InventoryCostBalance" b
        WHERE NOT EXISTS (
            SELECT 1
            FROM "InventoryCostEvent" e
            WHERE e."locationId" = b."locationId"
              AND e."variantId" = b."variantId"
              AND e."type" = 'OPENING'
        )
    ) THEN

        RAISE EXCEPTION
            'Opening cost balance lacks ledger evidence';

    END IF;

END;
$$;

-- ===========================================================
-- ATOMIC OPENING VALUATION PREPARATION
-- ===========================================================

CREATE FUNCTION r12_prepare_atomic_costing_cutover(
    p_activation UUID,
    p_actor UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    a "InventoryCostActivation"%ROWTYPE;
    valuation RECORD;
    opening_rows INTEGER;
    opening_quantity BIGINT;
    opening_value NUMERIC(30,6);
BEGIN

    -- All inventory-affecting activity must be paused
    -- operationally before invoking this function.
    -- These locks provide an additional database barrier.

    LOCK TABLE
        "StockBalance",
        "StockMovement",
        "StockTransfer",
        "StockTransferItem",
        "PosOfflineAuthorization",
        "InventoryValuationAuthorization",
        "InventoryCostBalance",
        "InventoryCostEvent",
        "InventoryCostActivation",
        "InventoryCostControl"
    IN SHARE ROW EXCLUSIVE MODE;

    SELECT *
    INTO STRICT a
    FROM "InventoryCostActivation"
    WHERE "id" = p_activation
    FOR UPDATE;

    IF a."status" <> 'PENDING' THEN

        RAISE EXCEPTION
            'Activation request is not pending';

    END IF;

    IF a."requestedBy" = p_actor THEN

        RAISE EXCEPTION
            'Independent activation approval is required';

    END IF;

    IF r12_costing_enabled() THEN

        RAISE EXCEPTION
            'Inventory costing is already active';

    END IF;

    IF EXISTS (
        SELECT 1 FROM "InventoryCostEvent"
    ) OR EXISTS (
        SELECT 1 FROM "InventoryCostBalance"
    ) THEN

        RAISE EXCEPTION
            'Existing opening ledger requires reconciliation';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM "InventoryOpeningValuationReadiness"
        WHERE "currentAuthorizations" <> 1
    ) THEN

        RAISE EXCEPTION
            'Every positive stock balance requires exactly one current approved valuation';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM "StockTransferItem"
        WHERE "dispatchedQty" <>
              "receivedQty"
              + "damagedQty"
              + "shortageQty"
    ) THEN

        RAISE EXCEPTION
            'Unsettled transfer inventory remains';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM "PosOfflineAuthorization"
        WHERE "status"::TEXT <> 'RECONCILED'
    ) THEN

        RAISE EXCEPTION
            'Unreconciled offline authorizations remain';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM "StockBalance"
        WHERE "reservedOffline" <> 0
           OR "onHand" < 0
    ) THEN

        RAISE EXCEPTION
            'Offline reservations or negative stock remain';

    END IF;

    FOR valuation IN

        SELECT
            v."id",
            v."approvedBy"
        FROM "InventoryValuationAuthorization" v
        JOIN "StockBalance" b
          ON b."locationId" = v."locationId"
         AND b."variantId" = v."variantId"
        WHERE v."purpose" = 'OPENING'
          AND v."status" = 'APPROVED'
          AND b."onHand" > 0
          AND v."openingStockBalanceId" = b."id"
          AND v."openingStockVersion" = b."version"
          AND v."openingStockUpdatedAt" = b."updatedAt"
          AND v."quantity" = b."onHand"
          AND NOT EXISTS (
              SELECT 1
              FROM "StockMovement" m
              WHERE m."locationId" = b."locationId"
                AND m."variantId" = b."variantId"
                AND m."quantityDelta" <> 0
                AND m."createdAt" >= v."createdAt"
          )
        ORDER BY
            v."locationId",
            v."variantId"

    LOOP

        PERFORM r12_assert_opening_snapshot_current(
            valuation."id"
        );

        PERFORM r12_post_opening_valuation(
            valuation."id",
            valuation."approvedBy"
        );

    END LOOP;

    PERFORM r12_assert_complete_opening_costing();

    SELECT
        COUNT(*)::INTEGER,
        COALESCE(SUM("quantity"),0),
        COALESCE(SUM("totalValue"),0)
    INTO
        opening_rows,
        opening_quantity,
        opening_value
    FROM "InventoryCostBalance";

    RETURN jsonb_build_object(
        'activationId',p_activation,
        'openingRows',opening_rows,
        'openingQuantity',opening_quantity::TEXT,
        'openingValue',opening_value::TEXT
    );

END;
$$;

-- The existing activation guard is deliberately preserved.
-- The deferred opening-cutover trigger prevents this
-- preparation function from committing opening events
-- without a successful authorized activation.

COMMIT;
