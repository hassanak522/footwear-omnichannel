-- R12 controlled procurement quarantine integrity.
-- Original posted receipt evidence remains immutable.

CREATE FUNCTION r12_controlled_quarantine_required(
    p_location UUID,
    p_variant UUID
)
RETURNS BIGINT
LANGUAGE sql
STABLE
AS $$
    SELECT COALESCE(
        SUM(
            l."quarantinedQty" -
            COALESCE(d."disposedQuantity",0)
        ),
        0
    )::BIGINT
    FROM "ProcurementGoodsReceiptLine" l
    JOIN "ProcurementGoodsReceipt" r
      ON r."id" = l."receiptId"
    JOIN "PurchaseOrder" p
      ON p."id" = r."orderId"
    JOIN "PurchaseOrderLine" pl
      ON pl."id" = l."orderLineId"
    LEFT JOIN LATERAL (
        SELECT SUM(x."quantity") AS "disposedQuantity"
        FROM "ProcurementDisposition" x
        WHERE x."receiptLineId" = l."id"
    ) d ON TRUE
    WHERE r."status" = 'POSTED'
      AND p."warehouseId" = p_location
      AND pl."variantId" = p_variant;
$$;

CREATE FUNCTION r12_assert_controlled_quarantine(
    p_location UUID,
    p_variant UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    required_quantity BIGINT;
    physical_quantity INTEGER;
    quarantine_quantity INTEGER;
BEGIN

    SELECT b."onHand", b."quarantined"
    INTO physical_quantity, quarantine_quantity
    FROM "StockBalance" b
    WHERE b."locationId" = p_location
      AND b."variantId" = p_variant
    FOR UPDATE;

    required_quantity :=
        r12_controlled_quarantine_required(
            p_location,
            p_variant
        );

    IF required_quantity < 0 THEN
        RAISE EXCEPTION
            'Invalid controlled quarantine entitlement';
    END IF;

    IF COALESCE(quarantine_quantity,0)
        < required_quantity THEN

        RAISE EXCEPTION
            'Controlled procurement quarantine protected: location %, variant %, required %, recorded %',
            p_location,
            p_variant,
            required_quantity,
            COALESCE(quarantine_quantity,0);
    END IF;

    IF COALESCE(physical_quantity,0)
        < COALESCE(quarantine_quantity,0) THEN

        RAISE EXCEPTION
            'Physical inventory below quarantined inventory';
    END IF;
END;
$$;

CREATE FUNCTION r12_quarantine_balance_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN

    IF TG_OP = 'DELETE' THEN

        PERFORM r12_assert_controlled_quarantine(
            OLD."locationId",
            OLD."variantId"
        );

    ELSE

        PERFORM r12_assert_controlled_quarantine(
            NEW."locationId",
            NEW."variantId"
        );

        IF TG_OP = 'UPDATE' THEN

            IF OLD."locationId" IS DISTINCT FROM NEW."locationId"
                OR OLD."variantId" IS DISTINCT FROM NEW."variantId" THEN

                PERFORM r12_assert_controlled_quarantine(
                    OLD."locationId",
                    OLD."variantId"
                );

            END IF;
        END IF;
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER r12_quarantine_balance_constraint
AFTER INSERT OR UPDATE OR DELETE ON "StockBalance"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_quarantine_balance_guard();

CREATE FUNCTION r12_quarantine_receipt_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    position RECORD;
BEGIN

    IF NEW."status" <> 'POSTED' THEN
        RETURN NULL;
    END IF;

    FOR position IN
        SELECT DISTINCT
            p."warehouseId" AS location_id,
            pl."variantId" AS variant_id
        FROM "ProcurementGoodsReceiptLine" l
        JOIN "PurchaseOrderLine" pl
          ON pl."id" = l."orderLineId"
        JOIN "PurchaseOrder" p
          ON p."id" = NEW."orderId"
        WHERE l."receiptId" = NEW."id"
        ORDER BY location_id, variant_id
    LOOP

        PERFORM r12_assert_controlled_quarantine(
            position.location_id,
            position.variant_id
        );

    END LOOP;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER r12_quarantine_receipt_constraint
AFTER INSERT OR UPDATE ON "ProcurementGoodsReceipt"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_quarantine_receipt_guard();

CREATE FUNCTION r12_quarantine_disposition_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    position RECORD;
BEGIN

    SELECT
        p."warehouseId" AS location_id,
        pl."variantId" AS variant_id
    INTO position
    FROM "ProcurementGoodsReceiptLine" l
    JOIN "ProcurementGoodsReceipt" r
      ON r."id" = l."receiptId"
    JOIN "PurchaseOrder" p
      ON p."id" = r."orderId"
    JOIN "PurchaseOrderLine" pl
      ON pl."id" = l."orderLineId"
    WHERE l."id" = NEW."receiptLineId";

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Disposition inventory position not found';
    END IF;

    PERFORM r12_assert_controlled_quarantine(
        position.location_id,
        position.variant_id
    );

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER r12_quarantine_disposition_constraint
AFTER INSERT ON "ProcurementDisposition"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_quarantine_disposition_guard();

-- Reject migration if existing controlled quarantine
-- cannot be reconciled to physical inventory.

DO $$
DECLARE
    position RECORD;
BEGIN

    FOR position IN
        SELECT DISTINCT
            p."warehouseId" AS location_id,
            pl."variantId" AS variant_id
        FROM "ProcurementGoodsReceiptLine" l
        JOIN "ProcurementGoodsReceipt" r
          ON r."id" = l."receiptId"
        JOIN "PurchaseOrder" p
          ON p."id" = r."orderId"
        JOIN "PurchaseOrderLine" pl
          ON pl."id" = l."orderLineId"
        WHERE r."status" = 'POSTED'
          AND l."quarantinedQty" > 0
        ORDER BY location_id, variant_id
    LOOP

        PERFORM r12_assert_controlled_quarantine(
            position.location_id,
            position.variant_id
        );

    END LOOP;
END;
$$;
