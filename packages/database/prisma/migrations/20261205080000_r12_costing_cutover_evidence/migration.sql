BEGIN;

ALTER TABLE "InventoryValuationAuthorization"
ADD COLUMN "openingStockBalanceId" UUID,
ADD COLUMN "openingStockVersion" INTEGER,
ADD COLUMN "openingStockUpdatedAt" TIMESTAMP(3);

ALTER TABLE "InventoryValuationAuthorization"
ADD CONSTRAINT "InventoryValuationAuthorization_opening_snapshot_check"
CHECK (
    (
        "openingStockBalanceId" IS NULL
        AND "openingStockVersion" IS NULL
        AND "openingStockUpdatedAt" IS NULL
    )
    OR
    (
        "purpose" = 'OPENING'
        AND "openingStockBalanceId" IS NOT NULL
        AND "openingStockVersion" IS NOT NULL
        AND "openingStockVersion" >= 0
        AND "openingStockUpdatedAt" IS NOT NULL
    )
);

CREATE FUNCTION r12_capture_opening_stock_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    b "StockBalance"%ROWTYPE;
BEGIN
    IF NEW."purpose" <> 'OPENING' THEN

        IF NEW."openingStockBalanceId" IS NOT NULL
           OR NEW."openingStockVersion" IS NOT NULL
           OR NEW."openingStockUpdatedAt" IS NOT NULL
        THEN
            RAISE EXCEPTION
                'Opening snapshot is not valid for adjustment authorization';
        END IF;

        RETURN NEW;

    END IF;

    IF r12_costing_enabled() THEN
        RAISE EXCEPTION
            'Opening valuation requests are closed';
    END IF;

    SELECT *
    INTO STRICT b
    FROM "StockBalance"
    WHERE "locationId" = NEW."locationId"
      AND "variantId" = NEW."variantId"
    FOR UPDATE;

    IF b."onHand" <> NEW."quantity" THEN
        RAISE EXCEPTION
            'Opening valuation quantity does not match stock';
    END IF;

    NEW."openingStockBalanceId" := b."id";
    NEW."openingStockVersion" := b."version";
    NEW."openingStockUpdatedAt" := b."updatedAt";

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_a_capture_opening_stock_snapshot
BEFORE INSERT
ON "InventoryValuationAuthorization"
FOR EACH ROW
EXECUTE FUNCTION r12_capture_opening_stock_snapshot();

CREATE FUNCTION r12_assert_opening_snapshot_current(
    p_authorization UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    a "InventoryValuationAuthorization"%ROWTYPE;
    b "StockBalance"%ROWTYPE;
BEGIN
    SELECT *
    INTO STRICT a
    FROM "InventoryValuationAuthorization"
    WHERE "id" = p_authorization;

    IF a."purpose" <> 'OPENING' THEN
        RETURN;
    END IF;

    SELECT *
    INTO STRICT b
    FROM "StockBalance"
    WHERE "locationId" = a."locationId"
      AND "variantId" = a."variantId"
    FOR UPDATE;

    IF a."openingStockBalanceId" IS DISTINCT FROM b."id"
       OR a."openingStockVersion" IS DISTINCT FROM b."version"
       OR a."openingStockUpdatedAt" IS DISTINCT FROM b."updatedAt"
       OR a."quantity" IS DISTINCT FROM b."onHand"
    THEN
        RAISE EXCEPTION
            'Opening valuation evidence is stale; submit a new authorization';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "StockMovement" m
        WHERE m."locationId" = a."locationId"
          AND m."variantId" = a."variantId"
          AND m."quantityDelta" <> 0
          AND m."createdAt" >= a."createdAt"
    ) THEN
        RAISE EXCEPTION
            'Stock movement occurred after opening valuation request';
    END IF;
END;
$$;

CREATE FUNCTION r12_guard_opening_approval_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."purpose" = 'OPENING'
       AND (
          (
              OLD."status" = 'PENDING'
              AND NEW."status" = 'APPROVED'
          )
          OR
          (
              OLD."status" = 'APPROVED'
              AND NEW."status" = 'CONSUMED'
          )
       )
    THEN
        PERFORM r12_assert_opening_snapshot_current(
            OLD."id"
        );
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_a_guard_opening_approval_snapshot
BEFORE UPDATE
ON "InventoryValuationAuthorization"
FOR EACH ROW
EXECUTE FUNCTION r12_guard_opening_approval_snapshot();

-- Opening cost events cannot be committed while costing
-- remains disabled. A future atomic cutover must post
-- all opening values and activate in the same transaction.

CREATE FUNCTION r12_assert_opening_cutover_atomic()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."type" = 'OPENING'
       AND NOT r12_costing_enabled()
    THEN
        RAISE EXCEPTION
            'Opening valuation requires an atomic costing cutover';
    END IF;

    RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER r12_opening_cutover_atomic_trigger
AFTER INSERT
ON "InventoryCostEvent"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_assert_opening_cutover_atomic();

-- Read-only opening valuation readiness.
-- Does not itself authorize activation.

CREATE VIEW "InventoryOpeningValuationReadiness" AS
SELECT
    b."id" AS "stockBalanceId",
    b."locationId",
    b."variantId",
    b."onHand" AS "physicalQuantity",
    b."version" AS "stockVersion",

    COUNT(a."id")::INTEGER AS "approvedAuthorizations",

    COUNT(a."id") FILTER (
        WHERE a."openingStockBalanceId" = b."id"
          AND a."openingStockVersion" = b."version"
          AND a."openingStockUpdatedAt" = b."updatedAt"
          AND a."quantity" = b."onHand"
          AND NOT EXISTS (
              SELECT 1
              FROM "StockMovement" m
              WHERE m."locationId" = b."locationId"
                AND m."variantId" = b."variantId"
                AND m."quantityDelta" <> 0
                AND m."createdAt" >= a."createdAt"
          )
    )::INTEGER AS "currentAuthorizations"

FROM "StockBalance" b
LEFT JOIN "InventoryValuationAuthorization" a
    ON a."locationId" = b."locationId"
    AND a."variantId" = b."variantId"
    AND a."purpose" = 'OPENING'
    AND a."status" = 'APPROVED'

WHERE b."onHand" > 0

GROUP BY
    b."id",
    b."locationId",
    b."variantId",
    b."onHand",
    b."version",
    b."updatedAt";

COMMIT;
