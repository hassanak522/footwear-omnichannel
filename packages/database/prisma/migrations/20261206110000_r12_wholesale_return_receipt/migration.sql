BEGIN;

CREATE TABLE "WholesaleReturnReceipt" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "returnId" UUID NOT NULL UNIQUE
        REFERENCES "WholesaleReturnRequest"("id")
        ON DELETE RESTRICT,

    "requestId" UUID NOT NULL UNIQUE,

    "receivedById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "inspectionReference" TEXT NOT NULL,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK (
        length(trim("inspectionReference"))
        BETWEEN 3 AND 200
    )

);

CREATE TABLE "WholesaleReturnReceiptLine" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "receiptId" UUID NOT NULL
        REFERENCES "WholesaleReturnReceipt"("id")
        ON DELETE RESTRICT,

    "requestLineId" UUID NOT NULL UNIQUE
        REFERENCES "WholesaleReturnRequestLine"("id")
        ON DELETE RESTRICT,

    "quantity" INTEGER NOT NULL,

    "quality" TEXT NOT NULL,

    "restoredCost" NUMERIC(24,6) NOT NULL,

    "costBasis" TEXT NOT NULL,

    "movementId" UUID NOT NULL UNIQUE,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("quantity" > 0),

    CHECK (
        "quality" IN ('RESALABLE','QUARANTINED')
    ),

    CHECK ("restoredCost" >= 0),

    CHECK (
        "costBasis" IN (
            'AUTHORITATIVE_LEDGER',
            'LEGACY_SNAPSHOT'
        )
    )

);

ALTER TABLE "WholesaleReturnReceiptLine"
ADD CONSTRAINT "WholesaleReturnReceiptLine_movementId_fkey"
FOREIGN KEY ("movementId")
REFERENCES "StockMovement"("id")
DEFERRABLE INITIALLY DEFERRED;

CREATE TRIGGER r12_wholesale_receipt_immutable
BEFORE UPDATE OR DELETE
ON "WholesaleReturnReceipt"
FOR EACH ROW
EXECUTE FUNCTION r12_wholesale_return_immutable();

CREATE TRIGGER r12_wholesale_receipt_line_immutable
BEFORE UPDATE OR DELETE
ON "WholesaleReturnReceiptLine"
FOR EACH ROW
EXECUTE FUNCTION r12_wholesale_return_immutable();

CREATE FUNCTION r12_validate_wholesale_receipt()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_decision TEXT;
    v_approver UUID;
BEGIN

    SELECT "decision","decidedById"
    INTO v_decision,v_approver
    FROM "WholesaleReturnDecision"
    WHERE "returnId" = NEW."returnId";

    IF v_decision IS DISTINCT FROM 'APPROVED' THEN
        RAISE EXCEPTION
            'Approved wholesale return required';
    END IF;

    IF v_approver = NEW."receivedById" THEN
        RAISE EXCEPTION
            'Return receiver must be independent of approver';
    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_wholesale_receipt_guard
BEFORE INSERT
ON "WholesaleReturnReceipt"
FOR EACH ROW
EXECUTE FUNCTION r12_validate_wholesale_receipt();

CREATE FUNCTION r12_wholesale_return_cost(
    p_invoice_line UUID,
    p_quantity INTEGER
)
RETURNS TABLE (
    "restoredCost" NUMERIC,
    "costBasis" TEXT
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_sold INTEGER;
    v_original NUMERIC;
    v_snapshot NUMERIC;
    v_invoice_date TIMESTAMP;
    v_activated TIMESTAMP;
    v_returned BIGINT;
    v_restored NUMERIC;
    v_basis TEXT;
BEGIN

    SELECT
        l."quantity",
        l."unitCost",
        i."createdAt"
    INTO STRICT
        v_sold,
        v_snapshot,
        v_invoice_date
    FROM "WholesaleInvoiceLine" l
    JOIN "WholesaleInvoice" i
        ON i."id" = l."invoiceId"
    WHERE l."id" = p_invoice_line
    FOR UPDATE OF l;

    SELECT "activatedAt"
    INTO v_activated
    FROM "InventoryCostControl"
    WHERE "id" = 'GLOBAL';

    SELECT "recognizedCOGS"
    INTO v_original
    FROM "InventoryWholesaleInvoiceCostEvidence"
    WHERE "invoiceLineId" = p_invoice_line;

    IF FOUND THEN

        v_basis := 'AUTHORITATIVE_LEDGER';

    ELSE

        IF v_activated IS NOT NULL
           AND v_invoice_date >= v_activated THEN

            RAISE EXCEPTION
                'Missing authoritative wholesale cost evidence';

        END IF;

        IF v_snapshot IS NULL OR v_snapshot < 0 THEN
            RAISE EXCEPTION
                'Missing valid historical invoice cost';
        END IF;

        v_original := v_snapshot * v_sold;
        v_basis := 'LEGACY_SNAPSHOT';

    END IF;

    SELECT
        COALESCE(SUM(rl."quantity"),0),
        COALESCE(SUM(rl."restoredCost"),0)
    INTO
        v_returned,
        v_restored
    FROM "WholesaleReturnReceiptLine" rl
    JOIN "WholesaleReturnRequestLine" q
        ON q."id" = rl."requestLineId"
    WHERE q."invoiceLineId" = p_invoice_line;

    IF p_quantity <= 0
       OR v_returned + p_quantity > v_sold THEN

        RAISE EXCEPTION
            'Physical return exceeds original quantity';

    END IF;

    IF v_original < 0 OR v_restored > v_original THEN
        RAISE EXCEPTION
            'Invalid original cost entitlement';
    END IF;

    IF v_returned + p_quantity = v_sold THEN

        "restoredCost" := v_original - v_restored;

    ELSE

        "restoredCost" :=
            trunc(
                v_original *
                (v_returned + p_quantity) /
                v_sold,
                6
            ) - v_restored;

    END IF;

    IF "restoredCost" < 0 THEN
        RAISE EXCEPTION
            'Negative wholesale return cost allocation';
    END IF;

    "costBasis" := v_basis;

    RETURN NEXT;

END;
$$;

CREATE FUNCTION r12_validate_wholesale_receipt_line()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_return UUID;
    v_line_return UUID;
    v_invoice_line UUID;
    v_quantity INTEGER;
    v_cost RECORD;
BEGIN

    SELECT "returnId"
    INTO STRICT v_return
    FROM "WholesaleReturnReceipt"
    WHERE "id" = NEW."receiptId"
    FOR UPDATE;

    SELECT
        "returnId",
        "invoiceLineId",
        "quantity"
    INTO STRICT
        v_line_return,
        v_invoice_line,
        v_quantity
    FROM "WholesaleReturnRequestLine"
    WHERE "id" = NEW."requestLineId";

    IF v_return <> v_line_return
       OR NEW."quantity" <> v_quantity THEN

        RAISE EXCEPTION
            'Receipt must match approved return entitlement';

    END IF;

    SELECT *
    INTO STRICT v_cost
    FROM r12_wholesale_return_cost(
        v_invoice_line,
        NEW."quantity"
    );

    IF NEW."restoredCost" <> v_cost."restoredCost"
       OR NEW."costBasis" <> v_cost."costBasis" THEN

        RAISE EXCEPTION
            'Wholesale return cost evidence mismatch';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_wholesale_receipt_line_guard
BEFORE INSERT
ON "WholesaleReturnReceiptLine"
FOR EACH ROW
EXECUTE FUNCTION
    r12_validate_wholesale_receipt_line();

-- Dedicated wholesale costing adapter.
-- Alphabetical trigger ordering places this adapter
-- before the existing generic costing dispatcher.

CREATE FUNCTION r12_wholesale_return_cost_adapter()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_line RECORD;
BEGIN

    IF NEW."referenceType"
       IS DISTINCT FROM 'WHOLESALE_RETURN' THEN

        RETURN NEW;

    END IF;

    SELECT
        rl."restoredCost",
        rl."quantity",
        rl."quality",
        rl."costBasis",
        r."id" AS "returnId",
        h."receivedById",
        o."warehouseId",
        ol."variantId"
    INTO STRICT v_line

    FROM "WholesaleReturnReceiptLine" rl

    JOIN "WholesaleReturnReceipt" h
        ON h."id" = rl."receiptId"

    JOIN "WholesaleReturnRequest" r
        ON r."id" = h."returnId"

    JOIN "WholesaleReturnRequestLine" q
        ON q."id" = rl."requestLineId"

    JOIN "WholesaleInvoiceLine" il
        ON il."id" = q."invoiceLineId"

    JOIN "WholesaleOrderLine" ol
        ON ol."id" = il."orderLineId"

    JOIN "WholesaleInvoice" i
        ON i."id" = il."invoiceId"

    JOIN "WholesaleOrder" o
        ON o."id" = i."orderId"

    WHERE rl."movementId" = NEW."id";

    IF NEW."type"::TEXT <> 'SALE_RETURN'
       OR NEW."quantityDelta" <> v_line."quantity"
       OR NEW."locationId" <> v_line."warehouseId"
       OR NEW."variantId" <> v_line."variantId"
       OR NEW."actorId" IS DISTINCT FROM
          v_line."receivedById"
       OR NEW."referenceId" IS DISTINCT FROM
          v_line."returnId"::TEXT THEN

        RAISE EXCEPTION
            'Invalid wholesale return stock movement';

    END IF;

    IF r12_costing_enabled() THEN

        PERFORM r12_post_inventory_cost_event(
            NEW."id",
            'CUSTOMER_RETURN',
            v_line."restoredCost",
            jsonb_build_object(
                'returnId',v_line."returnId",
                'quality',v_line."quality",
                'costBasis',v_line."costBasis",
                'channel','WHOLESALE'
            )
        );

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_0_wholesale_return_cost_adapter
AFTER INSERT
ON "StockMovement"
FOR EACH ROW
EXECUTE FUNCTION r12_wholesale_return_cost_adapter();

CREATE FUNCTION r12_assert_wholesale_receipt_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_expected INTEGER;
    v_received INTEGER;
BEGIN

    SELECT COUNT(*)
    INTO v_expected
    FROM "WholesaleReturnRequestLine"
    WHERE "returnId" = NEW."returnId";

    SELECT COUNT(*)
    INTO v_received
    FROM "WholesaleReturnReceiptLine"
    WHERE "receiptId" = NEW."id";

    IF v_expected = 0 OR v_expected <> v_received THEN

        RAISE EXCEPTION
            'Wholesale receipt must include every approved line';

    END IF;

    IF EXISTS (

        SELECT 1
        FROM "WholesaleReturnReceiptLine" l
        LEFT JOIN "StockMovement" m
            ON m."id" = l."movementId"

        WHERE l."receiptId" = NEW."id"

          AND (
              m."id" IS NULL
              OR m."referenceType"
                 IS DISTINCT FROM 'WHOLESALE_RETURN'
              OR m."quantityDelta" <> l."quantity"
          )

    ) THEN

        RAISE EXCEPTION
            'Wholesale receipt stock evidence is incomplete';

    END IF;

    RETURN NULL;

END;
$$;

CREATE CONSTRAINT TRIGGER r12_wholesale_receipt_complete
AFTER INSERT
ON "WholesaleReturnReceipt"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION
    r12_assert_wholesale_receipt_complete();

CREATE VIEW "WholesaleReturnReceiptRegister" AS

SELECT

    h."id",
    h."returnId",
    r."invoiceId",
    r."returnNumber",
    h."receivedById",
    h."inspectionReference",
    h."createdAt",

    SUM(l."quantity") AS "receivedQuantity",

    COALESCE(
        SUM(l."quantity") FILTER (
            WHERE l."quality" = 'RESALABLE'
        ),
        0
    ) AS "resalableQuantity",

    COALESCE(
        SUM(l."quantity") FILTER (
            WHERE l."quality" = 'QUARANTINED'
        ),
        0
    ) AS "quarantinedQuantity",

    SUM(l."restoredCost") AS "restoredCost"

FROM "WholesaleReturnReceipt" h

JOIN "WholesaleReturnRequest" r
    ON r."id" = h."returnId"

JOIN "WholesaleReturnReceiptLine" l
    ON l."receiptId" = h."id"

GROUP BY
    h."id",
    r."invoiceId",
    r."returnNumber";

COMMIT;
