BEGIN;

-- ===========================================================
-- COMMERCIAL COST EVIDENCE REGISTER
-- ===========================================================

CREATE TABLE "InventoryCommercialCostEvidence" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "costEventId" UUID NOT NULL UNIQUE
        REFERENCES "InventoryCostEvent"("id")
        ON DELETE RESTRICT,

    "evidenceType" TEXT NOT NULL,

    "documentId" UUID NOT NULL,

    "documentLineId" UUID NOT NULL,

    "locationId" UUID NOT NULL
        REFERENCES "Location"("id")
        ON DELETE RESTRICT,

    "variantId" UUID NOT NULL
        REFERENCES "ProductVariant"("id")
        ON DELETE RESTRICT,

    "quantity" INTEGER NOT NULL,

    "inventoryValue" NUMERIC(24,6) NOT NULL,

    "commercialValue" NUMERIC(24,6),

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    UNIQUE ("evidenceType","documentLineId"),

    CHECK (
        "evidenceType" IN (
            'PROCUREMENT_RECEIPT',
            'WHOLESALE_INVOICE',
            'SUPPLIER_RETURN'
        )
    ),

    CHECK ("quantity" > 0),

    CHECK ("inventoryValue" >= 0),

    CHECK (
        "commercialValue" IS NULL
        OR "commercialValue" >= 0
    )
);

CREATE INDEX "InventoryCommercialCostEvidence_location_date_idx"
ON "InventoryCommercialCostEvidence" (
    "locationId",
    "createdAt"
);

CREATE FUNCTION r12_commercial_cost_evidence_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'Commercial inventory cost evidence is immutable';
END;
$$;

CREATE TRIGGER r12_commercial_cost_evidence_immutable_trigger
BEFORE UPDATE OR DELETE
ON "InventoryCommercialCostEvidence"
FOR EACH ROW
EXECUTE FUNCTION r12_commercial_cost_evidence_immutable();

-- ===========================================================
-- DEFERRED COMMERCIAL EVIDENCE VALIDATION
-- ===========================================================

CREATE FUNCTION r12_validate_commercial_cost_event()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    m "StockMovement"%ROWTYPE;

    document_id UUID;
    document_line_id UUID;

    evidence_type TEXT;
    evidence_quantity INTEGER;
    evidence_value NUMERIC;

    receipt_line RECORD;
    invoice_line RECORD;
    supplier_return RECORD;
BEGIN

    IF NEW."type"::TEXT NOT IN (
        'PURCHASE_RECEIPT',
        'WHOLESALE_SALE',
        'SUPPLIER_RETURN'
    ) THEN
        RETURN NULL;
    END IF;

    SELECT *
    INTO STRICT m
    FROM "StockMovement"
    WHERE "id" = NEW."movementId";

    IF m."locationId" <> NEW."locationId"
       OR m."variantId" <> NEW."variantId"
       OR m."quantityDelta" <> NEW."quantityDelta"
       OR m."actorId" IS DISTINCT FROM NEW."actorId"
       OR m."referenceId"
          IS DISTINCT FROM NEW."referenceId"
       OR m."referenceType"
          IS DISTINCT FROM NEW."referenceType"
    THEN
        RAISE EXCEPTION
            'Commercial cost movement evidence mismatch';
    END IF;

    -- =======================================================
    -- PROCUREMENT RECEIPT
    -- =======================================================

    IF NEW."type"::TEXT = 'PURCHASE_RECEIPT' THEN

        IF m."referenceType"
           IS DISTINCT FROM 'PURCHASE_ORDER'
           OR m."type"::TEXT <> 'SUPPLIER_RECEIPT'
           OR NEW."quantityDelta" <= 0
        THEN
            RAISE EXCEPTION
                'Invalid procurement cost movement';
        END IF;

        SELECT
            rl."id" AS "lineId",
            rl."receiptId",
            rl."acceptedQty",
            rl."quarantinedQty",
            rl."unitCostSnapshot",
            rl."landedCostAllocated",

            r."orderId",
            r."status"::TEXT AS "receiptStatus",
            r."postedById",

            pl."variantId",
            po."warehouseId"

        INTO STRICT receipt_line

        FROM "ProcurementGoodsReceiptLine" rl

        JOIN "ProcurementGoodsReceipt" r
          ON r."id" = rl."receiptId"

        JOIN "PurchaseOrderLine" pl
          ON pl."id" = rl."orderLineId"

        JOIN "PurchaseOrder" po
          ON po."id" = r."orderId"

        WHERE rl."id" =
            (m."metadata"->>'receiptLineId')::UUID

          AND pl."orderId" = r."orderId";

        evidence_quantity :=
            receipt_line."acceptedQty" +
            receipt_line."quarantinedQty";

        evidence_value := ROUND(
            receipt_line."unitCostSnapshot" *
            evidence_quantity +
            receipt_line."landedCostAllocated",
            6
        );

        IF receipt_line."receiptStatus" <> 'POSTED'

           OR receipt_line."orderId"::TEXT
              <> m."referenceId"

           OR receipt_line."receiptId"::TEXT
              IS DISTINCT FROM
              m."metadata"->>'receiptId'

           OR receipt_line."warehouseId"
              <> NEW."locationId"

           OR receipt_line."variantId"
              <> NEW."variantId"

           OR receipt_line."postedById"
              IS DISTINCT FROM NEW."actorId"

           OR evidence_quantity
              <> NEW."quantityDelta"

           OR evidence_value
              <> NEW."valueDelta"

        THEN
            RAISE EXCEPTION
                'Posted procurement cost evidence mismatch';
        END IF;

        document_id := receipt_line."receiptId";

        document_line_id := receipt_line."lineId";

        evidence_type := 'PROCUREMENT_RECEIPT';

    -- =======================================================
    -- WHOLESALE INVOICE
    -- =======================================================

    ELSIF NEW."type"::TEXT = 'WHOLESALE_SALE' THEN

        IF m."referenceType"
           IS DISTINCT FROM 'WHOLESALE_INVOICE'

           OR m."type"::TEXT <> 'SALE'

           OR NEW."quantityDelta" >= 0

           OR m."metadata"->>'channel'
              IS DISTINCT FROM 'WHOLESALE'

        THEN
            RAISE EXCEPTION
                'Invalid wholesale cost movement';
        END IF;

        SELECT
            il."id" AS "lineId",
            il."invoiceId",
            il."quantity",
            il."unitPrice",
            il."lineTotal",

            inv."orderId",
            inv."createdById",
            inv."customerId",

            ol."variantId",
            ol."orderId" AS "lineOrderId",

            wo."warehouseId",
            wo."customerId" AS "orderCustomerId"

        INTO STRICT invoice_line

        FROM "WholesaleInvoiceLine" il

        JOIN "WholesaleInvoice" inv
          ON inv."id" = il."invoiceId"

        JOIN "WholesaleOrderLine" ol
          ON ol."id" = il."orderLineId"

        JOIN "WholesaleOrder" wo
          ON wo."id" = inv."orderId"

        WHERE il."invoiceId" =
            m."referenceId"::UUID

          AND il."orderLineId" =
            (m."metadata"->>'orderLineId')::UUID;

        IF invoice_line."orderId"
           <> invoice_line."lineOrderId"

           OR invoice_line."orderId"::TEXT
              IS DISTINCT FROM
              m."metadata"->>'orderId'

           OR invoice_line."customerId"
              <> invoice_line."orderCustomerId"

           OR invoice_line."warehouseId"
              <> NEW."locationId"

           OR invoice_line."variantId"
              <> NEW."variantId"

           OR invoice_line."createdById"
              IS DISTINCT FROM NEW."actorId"

           OR invoice_line."quantity"
              <> ABS(NEW."quantityDelta")

           OR invoice_line."lineTotal"
              <> invoice_line."quantity" *
                 invoice_line."unitPrice"

        THEN
            RAISE EXCEPTION
                'Wholesale invoice cost evidence mismatch';
        END IF;

        document_id := invoice_line."invoiceId";

        document_line_id := invoice_line."lineId";

        evidence_type := 'WHOLESALE_INVOICE';

        evidence_quantity := invoice_line."quantity";

        evidence_value := invoice_line."lineTotal";

    -- =======================================================
    -- PHYSICAL SUPPLIER RETURN
    -- =======================================================

    ELSE

        IF m."referenceType"
           IS DISTINCT FROM 'PROCUREMENT_SUPPLIER_RETURN'

           OR m."type"::TEXT <> 'ADJUSTMENT'

           OR NEW."quantityDelta" >= 0

        THEN
            RAISE EXCEPTION
                'Invalid supplier return cost movement';
        END IF;

        SELECT
            d."id",
            d."quantity",
            d."actorId",
            d."type"::TEXT AS "dispositionType",
            d."acquisitionValue",
            d."landedValue",
            d."claimLineId",

            cl."claimId",
            cl."quantity" AS "claimQuantity",

            c."status"::TEXT AS "claimStatus",
            c."type"::TEXT AS "claimType",

            pl."variantId",
            po."warehouseId"

        INTO STRICT supplier_return

        FROM "ProcurementDisposition" d

        JOIN "ProcurementSupplierClaimLine" cl
          ON cl."id" = d."claimLineId"

        JOIN "ProcurementSupplierClaim" c
          ON c."id" = cl."claimId"

        JOIN "ProcurementGoodsReceiptLine" rl
          ON rl."id" = d."receiptLineId"

        JOIN "ProcurementGoodsReceipt" r
          ON r."id" = rl."receiptId"

        JOIN "PurchaseOrderLine" pl
          ON pl."id" = rl."orderLineId"

        JOIN "PurchaseOrder" po
          ON po."id" = r."orderId"

        WHERE d."id" = m."referenceId"::UUID

          AND cl."receiptLineId" = rl."id"

          AND c."orderId" = po."id"

          AND pl."orderId" = po."id";

        IF supplier_return."dispositionType"
           <> 'RETURN_QUARANTINE'

           OR supplier_return."claimType"
              <> 'PURCHASE_RETURN'

           OR supplier_return."claimStatus"
              <> 'RETURNED'

           OR supplier_return."quantity"
              <> ABS(NEW."quantityDelta")

           OR supplier_return."claimQuantity"
              <> supplier_return."quantity"

           OR supplier_return."warehouseId"
              <> NEW."locationId"

           OR supplier_return."variantId"
              <> NEW."variantId"

           OR supplier_return."actorId"
              IS DISTINCT FROM NEW."actorId"

           OR supplier_return."claimId"::TEXT
              IS DISTINCT FROM
              m."metadata"->>'claimId'

           OR supplier_return."claimLineId"::TEXT
              IS DISTINCT FROM
              m."metadata"->>'claimLineId'

        THEN
            RAISE EXCEPTION
                'Supplier return cost evidence mismatch';
        END IF;

        document_id := supplier_return."claimId";

        document_line_id := supplier_return."id";

        evidence_type := 'SUPPLIER_RETURN';

        evidence_quantity := supplier_return."quantity";

        evidence_value :=
            supplier_return."acquisitionValue" +
            supplier_return."landedValue";

    END IF;

    INSERT INTO "InventoryCommercialCostEvidence" (
        "costEventId",
        "evidenceType",
        "documentId",
        "documentLineId",
        "locationId",
        "variantId",
        "quantity",
        "inventoryValue",
        "commercialValue"
    )
    VALUES (
        NEW."id",
        evidence_type,
        document_id,
        document_line_id,
        NEW."locationId",
        NEW."variantId",
        evidence_quantity,
        ABS(NEW."valueDelta"),
        evidence_value
    );

    RETURN NULL;

END;
$$;

CREATE CONSTRAINT TRIGGER r12_commercial_cost_event_guard
AFTER INSERT
ON "InventoryCostEvent"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_validate_commercial_cost_event();

-- ===========================================================
-- LEDGER TRANSITION REGISTER
-- ===========================================================

CREATE TABLE "InventoryCostLedgerSequence" (
    "costEventId" UUID PRIMARY KEY
        REFERENCES "InventoryCostEvent"("id")
        ON DELETE RESTRICT,

    "locationId" UUID NOT NULL
        REFERENCES "Location"("id")
        ON DELETE RESTRICT,

    "variantId" UUID NOT NULL
        REFERENCES "ProductVariant"("id")
        ON DELETE RESTRICT,

    "sequence" INTEGER NOT NULL,

    "previousEventId" UUID UNIQUE
        REFERENCES "InventoryCostEvent"("id")
        ON DELETE RESTRICT,

    UNIQUE (
        "locationId",
        "variantId",
        "sequence"
    ),

    CHECK ("sequence" > 0),

    CHECK (
        (
            "sequence" = 1
            AND "previousEventId" IS NULL
        )
        OR
        (
            "sequence" > 1
            AND "previousEventId" IS NOT NULL
        )
    )
);

CREATE FUNCTION r12_cost_sequence_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'Inventory cost ledger sequence is immutable';
END;
$$;

CREATE TRIGGER r12_cost_sequence_immutable_trigger
BEFORE UPDATE OR DELETE
ON "InventoryCostLedgerSequence"
FOR EACH ROW
EXECUTE FUNCTION r12_cost_sequence_immutable();

-- ===========================================================
-- COST EVENT CHAIN PROTECTION
-- ===========================================================

CREATE FUNCTION r12_register_cost_ledger_sequence()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    previous_sequence INTEGER;
    previous_event_id UUID;
    previous_quantity INTEGER;
    previous_value NUMERIC;
BEGIN

    PERFORM pg_advisory_xact_lock(
        hashtext(
            NEW."locationId"::TEXT ||
            ':' ||
            NEW."variantId"::TEXT
        )
    );

    SELECT
        s."sequence",
        e."id",
        e."quantityAfter",
        e."valueAfter"

    INTO
        previous_sequence,
        previous_event_id,
        previous_quantity,
        previous_value

    FROM "InventoryCostLedgerSequence" s

    JOIN "InventoryCostEvent" e
      ON e."id" = s."costEventId"

    WHERE s."locationId" = NEW."locationId"
      AND s."variantId" = NEW."variantId"

    ORDER BY s."sequence" DESC

    LIMIT 1;

    IF NOT FOUND THEN

        IF NEW."quantityBefore" <> 0
           OR NEW."valueBefore" <> 0
        THEN
            RAISE EXCEPTION
                'Initial cost event must begin from zero';
        END IF;

        previous_sequence := 0;
        previous_event_id := NULL;

    ELSE

        IF NEW."quantityBefore" <> previous_quantity
           OR NEW."valueBefore" <> previous_value
        THEN
            RAISE EXCEPTION
                'Inventory cost ledger chain is discontinuous';
        END IF;

        IF NEW."type"::TEXT = 'OPENING' THEN
            RAISE EXCEPTION
                'Opening cost event cannot follow existing ledger';
        END IF;

    END IF;

    INSERT INTO "InventoryCostLedgerSequence" (
        "costEventId",
        "locationId",
        "variantId",
        "sequence",
        "previousEventId"
    )
    VALUES (
        NEW."id",
        NEW."locationId",
        NEW."variantId",
        previous_sequence + 1,
        previous_event_id
    );

    RETURN NEW;

END;
$$;

-- Refuse installation if earlier cost events exist.
-- These migrations are intended for a pre-activation ledger.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "InventoryCostEvent"
    ) THEN
        RAISE EXCEPTION
            'Existing cost events require explicit sequence backfill';
    END IF;
END;
$$;

CREATE TRIGGER r12_cost_ledger_sequence_trigger
AFTER INSERT
ON "InventoryCostEvent"
FOR EACH ROW
EXECUTE FUNCTION r12_register_cost_ledger_sequence();

-- ===========================================================
-- COST BALANCE AND LEDGER HEAD RECONCILIATION
-- ===========================================================

CREATE FUNCTION r12_assert_cost_ledger_head(
    p_location UUID,
    p_variant UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    b "InventoryCostBalance"%ROWTYPE;

    head_sequence INTEGER;
    head_quantity INTEGER;
    head_value NUMERIC;

    has_balance BOOLEAN;
    has_head BOOLEAN;
BEGIN

    SELECT *
    INTO b
    FROM "InventoryCostBalance"
    WHERE "locationId" = p_location
      AND "variantId" = p_variant;

    has_balance := FOUND;

    SELECT
        s."sequence",
        e."quantityAfter",
        e."valueAfter"

    INTO
        head_sequence,
        head_quantity,
        head_value

    FROM "InventoryCostLedgerSequence" s

    JOIN "InventoryCostEvent" e
      ON e."id" = s."costEventId"

    WHERE s."locationId" = p_location
      AND s."variantId" = p_variant

    ORDER BY s."sequence" DESC

    LIMIT 1;

    has_head := FOUND;

    IF NOT has_head THEN

        IF has_balance AND (
            b."quantity" <> 0
            OR b."totalValue" <> 0
            OR b."version" <> 0
        ) THEN
            RAISE EXCEPTION
                'Cost balance exists without supporting ledger';
        END IF;

        RETURN;

    END IF;

    IF NOT has_balance
       OR b."quantity" <> head_quantity
       OR b."totalValue" <> head_value
       OR b."version" <> head_sequence
    THEN
        RAISE EXCEPTION
            'Cost balance does not match authoritative ledger head';
    END IF;

END;
$$;

CREATE FUNCTION r12_cost_ledger_head_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF TG_OP = 'DELETE' THEN

        PERFORM r12_assert_cost_ledger_head(
            OLD."locationId",
            OLD."variantId"
        );

    ELSE

        PERFORM r12_assert_cost_ledger_head(
            NEW."locationId",
            NEW."variantId"
        );

        IF TG_OP = 'UPDATE' THEN

            IF NEW."locationId"
               IS DISTINCT FROM OLD."locationId"

               OR NEW."variantId"
               IS DISTINCT FROM OLD."variantId"

            THEN
                RAISE EXCEPTION
                    'Cost balance identity cannot be changed';
            END IF;

        END IF;

    END IF;

    RETURN NULL;

END;
$$;

CREATE CONSTRAINT TRIGGER r12_cost_balance_head_guard
AFTER INSERT OR UPDATE OR DELETE
ON "InventoryCostBalance"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_cost_ledger_head_guard();

CREATE CONSTRAINT TRIGGER r12_cost_event_head_guard
AFTER INSERT
ON "InventoryCostEvent"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_cost_ledger_head_guard();

-- ===========================================================
-- AUTHORITATIVE WHOLESALE COST REPORTING
-- ===========================================================

CREATE VIEW "InventoryWholesaleInvoiceCostEvidence" AS
SELECT
    c."documentId" AS "invoiceId",

    c."documentLineId" AS "invoiceLineId",

    c."costEventId",

    c."locationId",

    c."variantId",

    c."quantity",

    c."commercialValue" AS "recognizedRevenue",

    c."inventoryValue" AS "recognizedCOGS",

    c."commercialValue" -
    c."inventoryValue" AS "grossProfit",

    CASE
        WHEN c."commercialValue" > 0
        THEN ROUND(
            (
                c."commercialValue" -
                c."inventoryValue"
            ) * 100 /
            c."commercialValue",
            4
        )
        ELSE NULL
    END AS "grossMarginPercentage",

    e."createdAt"

FROM "InventoryCommercialCostEvidence" c

JOIN "InventoryCostEvent" e
  ON e."id" = c."costEventId"

WHERE c."evidenceType" = 'WHOLESALE_INVOICE';

-- ===========================================================
-- PROCUREMENT CAPITALIZATION REPORTING
-- ===========================================================

CREATE VIEW "InventoryProcurementCapitalizationEvidence" AS
SELECT
    c."documentId" AS "receiptId",

    c."documentLineId" AS "receiptLineId",

    c."costEventId",

    c."locationId",

    c."variantId",

    c."quantity",

    rl."unitCostSnapshot",

    rl."landedCostAllocated",

    c."inventoryValue" AS "capitalizedValue",

    ROUND(
        c."inventoryValue" / c."quantity",
        6
    ) AS "capitalizedUnitCost",

    e."createdAt"

FROM "InventoryCommercialCostEvidence" c

JOIN "ProcurementGoodsReceiptLine" rl
  ON rl."id" = c."documentLineId"

JOIN "InventoryCostEvent" e
  ON e."id" = c."costEventId"

WHERE c."evidenceType" = 'PROCUREMENT_RECEIPT';

-- ===========================================================
-- LEDGER SEQUENCE REPORTING
-- ===========================================================

CREATE VIEW "InventoryCostLedgerHistory" AS
SELECT
    s."sequence",

    s."previousEventId",

    e.*

FROM "InventoryCostLedgerSequence" s

JOIN "InventoryCostEvent" e
  ON e."id" = s."costEventId";

-- ===========================================================
-- TRANSIT INSERT TIMESTAMP SAFEGUARD
-- ===========================================================

ALTER TABLE "InventoryTransitCost"
ALTER COLUMN "updatedAt"
SET DEFAULT CURRENT_TIMESTAMP;

COMMIT;
