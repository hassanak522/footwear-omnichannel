BEGIN;

CREATE TABLE "R12PettyCashAdjustment" (

    "countId" UUID PRIMARY KEY
        REFERENCES "R12PettyCashCount"("id")
        ON DELETE RESTRICT,

    "reviewId" UUID NOT NULL UNIQUE
        REFERENCES "R12AccountingPostingReview"("id")
        ON DELETE RESTRICT,

    "journalId" UUID NOT NULL UNIQUE
        REFERENCES "FinanceJournal"("id")
        ON DELETE RESTRICT,

    "locationId" UUID NOT NULL
        REFERENCES "Location"("id")
        ON DELETE RESTRICT,

    "amount" NUMERIC(18,2) NOT NULL,

    "previousBalance" NUMERIC(18,2) NOT NULL,

    "newBalance" NUMERIC(18,2) NOT NULL,

    "postedById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("amount" <> 0),

    CHECK ("previousBalance" >= 0),

    CHECK ("newBalance" >= 0),

    CHECK (
        "newBalance" =
        "previousBalance" + "amount"
    )

);

CREATE INDEX "R12PettyCashAdjustment_locationId_createdAt_idx"

ON "R12PettyCashAdjustment"(
    "locationId",
    "createdAt"
);

CREATE TRIGGER r12_petty_cash_adjustment_immutable

BEFORE UPDATE OR DELETE

ON "R12PettyCashAdjustment"

FOR EACH ROW

EXECUTE FUNCTION r12_expense_history_immutable();

CREATE OR REPLACE FUNCTION r12_petty_cash_balance(
    p_location UUID
)
RETURNS NUMERIC
LANGUAGE SQL
VOLATILE
AS $$

    SELECT

        COALESCE((

            SELECT SUM(

                CASE

                    WHEN r."kind" = 'PETTY_CASH_FUNDING'

                        THEN r."amount"

                    WHEN r."kind" = 'PETTY_CASH_RETURN'

                        THEN -r."amount"

                    WHEN r."kind" = 'EXPENSE'

                         AND r."method" = 'PETTY_CASH'

                        THEN -r."amount"

                    ELSE 0

                END

            )

            FROM "R12ExpenseRequest" r

            JOIN "R12ExpensePosting" p

                ON p."requestId" = r."id"

            WHERE r."locationId" = p_location

        ),0)

        +

        COALESCE((

            SELECT SUM("amount")

            FROM "R12ExpenseReversalRegister"

            WHERE "locationId" = p_location

              AND "method" = 'PETTY_CASH'

        ),0)

        +

        COALESCE((

            SELECT SUM("amount")

            FROM "R12PettyCashAdjustment"

            WHERE "locationId" = p_location

        ),0);

$$;

CREATE VIEW "R12AccountingReceiptEvidence" AS

SELECT

    r."id" AS "receiptId",

    r."orderId",

    r."receiptNumber",

    po."warehouseId" AS "locationId",

    r."postedAt",

    r."postedById",

    COUNT(*) FILTER (

        WHERE rl."acceptedQty" + rl."quarantinedQty" > 0

    ) AS "valuedLines",

    COUNT(*) FILTER (

        WHERE rl."acceptedQty" + rl."quarantinedQty" > 0

          AND e."costEventId" IS NOT NULL

          AND e."locationId" = po."warehouseId"

          AND e."quantity" =
              rl."acceptedQty" + rl."quarantinedQty"

          AND e."capitalizedValue" =

              rl."unitCostSnapshot" *
              (rl."acceptedQty" + rl."quarantinedQty")

              + rl."landedCostAllocated"

    ) AS "validCostLines",

    COALESCE(SUM(

        rl."unitCostSnapshot" *

        (rl."acceptedQty" + rl."quarantinedQty")

    ),0) AS "acquisitionValue",

    COALESCE(SUM(

        rl."landedCostAllocated"

    ),0) AS "landedValue",

    COALESCE(SUM(

        e."capitalizedValue"

    ),0) AS "capitalizedValue",

    COALESCE(SUM(

        rl."quarantinedQty"

    ),0) AS "quarantinedQuantity"

FROM "ProcurementGoodsReceipt" r

JOIN "PurchaseOrder" po

    ON po."id" = r."orderId"

JOIN "ProcurementGoodsReceiptLine" rl

    ON rl."receiptId" = r."id"

LEFT JOIN "InventoryProcurementCapitalizationEvidence" e

    ON e."receiptLineId" = rl."id"

    AND e."receiptId" = r."id"

WHERE r."status"::TEXT = 'POSTED'

  AND r."postedAt" IS NOT NULL

  AND r."postedById" IS NOT NULL

GROUP BY

    r."id",

    r."orderId",

    r."receiptNumber",

    po."warehouseId",

    r."postedAt",

    r."postedById";

-- ==========================================================
-- EXACT FULL-ORDER SUPPLIER INVOICE MATCHING
-- ==========================================================

CREATE VIEW "R12AccountingSupplierInvoiceEvidence" AS

SELECT

    i."id" AS "invoiceId",

    i."orderId",

    i."supplierId",

    i."invoiceNumber",

    po."warehouseId" AS "locationId",

    i."invoiceTotal",

    i."invoiceDate",

    m."createdAt" AS "matchedAt",

    m."reviewedById",

    CASE

        WHEN i."status"::TEXT <> 'MATCHED'

          OR m."result"::TEXT IS DISTINCT FROM 'MATCHED'

        THEN 'INVOICE_MATCH_REVIEW_REQUIRED'

        WHEN i."currency" <> 'PKR'

          OR i."taxTotal" <> 0

          OR i."discountTotal" <> 0

        THEN 'TAX_DISCOUNT_OR_CURRENCY_REVIEW_REQUIRED'

        WHEN i."invoiceTotal" <= 0

          OR i."invoiceTotal" <> i."merchandiseTotal"

          OR m."quantityVariance" <> 0

          OR m."amountVariance" <> 0

          OR m."expectedAmount" <> i."invoiceTotal"

          OR m."invoicedAmount" <> i."invoiceTotal"

        THEN 'INVOICE_VALUE_REVIEW_REQUIRED'

        WHEN EXISTS (

            SELECT 1

            FROM "ProcurementSupplierInvoice" other

            WHERE other."orderId" = i."orderId"

              AND other."id" <> i."id"

              AND other."status"::TEXT <> 'CANCELLED'

        )

        THEN 'MULTIPLE_INVOICE_ALLOCATION_REQUIRED'

        WHEN NOT EXISTS (

            SELECT 1

            FROM "PurchaseOrderLine" pl

            WHERE pl."orderId" = i."orderId"

        )

        THEN 'ORDER_LINES_MISSING'

        WHEN EXISTS (

            SELECT 1

            FROM "PurchaseOrderLine" pl

            LEFT JOIN "ProcurementSupplierInvoiceLine" il

                ON il."orderLineId" = pl."id"

                AND il."invoiceId" = i."id"

            LEFT JOIN LATERAL (

                SELECT

                    COALESCE(SUM(rl."acceptedQty"),0)
                        AS "accepted",

                    COALESCE(SUM(rl."quarantinedQty"),0)
                        AS "quarantined",

                    COALESCE(SUM(

                        rl."acceptedQty" *
                        rl."unitCostSnapshot"

                    ),0) AS "acquisition"

                FROM "ProcurementGoodsReceiptLine" rl

                JOIN "ProcurementGoodsReceipt" r

                    ON r."id" = rl."receiptId"

                WHERE rl."orderLineId" = pl."id"

                  AND r."orderId" = i."orderId"

                  AND r."status"::TEXT = 'POSTED'

            ) received ON TRUE

            WHERE pl."orderId" = i."orderId"

              AND (

                  il."id" IS NULL

                  OR received."quarantined" <> 0

                  OR received."accepted" <> pl."orderedQty"

                  OR il."quantity" <> received."accepted"

                  OR il."lineTotal" <> received."acquisition"

                  OR il."lineTotal" <>

                      il."quantity" * il."unitCost"

              )

        )

        THEN 'RECEIPT_INVOICE_ALLOCATION_REQUIRED'

        WHEN EXISTS (

            SELECT 1

            FROM "ProcurementSupplierInvoiceLine" il

            JOIN "PurchaseOrderLine" pl

                ON pl."id" = il."orderLineId"

            WHERE il."invoiceId" = i."id"

              AND pl."orderId" <> i."orderId"

        )

        THEN 'CROSS_ORDER_INVOICE_LINE'

        WHEN COALESCE((

            SELECT SUM(il."lineTotal")

            FROM "ProcurementSupplierInvoiceLine" il

            WHERE il."invoiceId" = i."id"

        ),0) <> i."invoiceTotal"

        THEN 'INVOICE_LINE_TOTAL_MISMATCH'

        WHEN EXISTS (

            SELECT 1

            FROM "ProcurementDisposition" d

            JOIN "ProcurementGoodsReceiptLine" rl

                ON rl."id" = d."receiptLineId"

            JOIN "ProcurementGoodsReceipt" r

                ON r."id" = rl."receiptId"

            WHERE r."orderId" = i."orderId"

        )

        THEN 'SUPPLIER_DISPOSITION_REVIEW_REQUIRED'

        WHEN NOT EXISTS (

            SELECT 1

            FROM "R12AccountingReceiptEvidence" r

            WHERE r."orderId" = i."orderId"

        )

        THEN 'RECEIPT_COST_EVIDENCE_MISSING'

        WHEN EXISTS (

            SELECT 1

            FROM "R12AccountingReceiptEvidence" r

            WHERE r."orderId" = i."orderId"

              AND (

                  r."valuedLines" <= 0

                  OR r."valuedLines" <> r."validCostLines"

                  OR r."capitalizedValue" <>

                      r."acquisitionValue" + r."landedValue"

                  OR r."postedAt" > m."createdAt"

              )

        )

        THEN 'RECEIPT_COST_EVIDENCE_REVIEW_REQUIRED'

        WHEN COALESCE((

            SELECT SUM(r."acquisitionValue")

            FROM "R12AccountingReceiptEvidence" r

            WHERE r."orderId" = i."orderId"

        ),0) <> i."invoiceTotal"

        THEN 'GRNI_VALUE_MISMATCH'

        ELSE 'EVIDENCE_PRESENT'

    END::TEXT AS "evidenceState"

FROM "ProcurementSupplierInvoice" i

JOIN "PurchaseOrder" po

    ON po."id" = i."orderId"

    AND po."supplierId" = i."supplierId"

LEFT JOIN LATERAL (

    SELECT *

    FROM "ProcurementInvoiceMatch" m

    WHERE m."invoiceId" = i."id"

    ORDER BY m."createdAt" DESC,m."id" DESC

    LIMIT 1

) m ON TRUE;

-- ==========================================================
-- LEGACY AND MODERN SUPPLIER INVOICE RELATIONSHIP
-- ==========================================================

CREATE VIEW "R12AccountingSupplierInvoiceLink" AS

SELECT

    old."id" AS "legacyInvoiceId",

    i."invoiceId",

    i."orderId",

    i."supplierId",

    i."locationId",

    i."invoiceTotal",

    i."invoiceNumber"

FROM "SupplierInvoice" old

JOIN "R12AccountingSupplierInvoiceEvidence" i

    ON i."orderId" = old."purchaseOrderId"

    AND i."supplierId" = old."supplierId"

    AND i."locationId" = old."warehouseId"

    AND i."invoiceNumber" = old."invoiceNumber"

    AND i."invoiceTotal" = old."totalAmount"

WHERE old."status"::TEXT = 'REVIEWED'

  AND i."evidenceState" = 'EVIDENCE_PRESENT';

CREATE VIEW "R12AccountingRetailCostEvidence" AS

WITH sold AS (

    SELECT

        l."saleId",

        l."variantId",

        SUM(l."quantity") AS "quantity"

    FROM "PosSaleLine" l

    GROUP BY l."saleId",l."variantId"

),

costed AS (

    SELECT

        e."referenceId",

        e."locationId",

        e."variantId",

        SUM(-e."quantityDelta") AS "quantity",

        SUM(-e."valueDelta") AS "cost",

        BOOL_AND(

            e."quantityDelta" < 0

            AND e."valueDelta" <= 0

            AND e."movementId" IS NOT NULL

        ) AS "valid"

    FROM "InventoryCostEvent" e

    WHERE e."type"::TEXT = 'RETAIL_SALE'

      AND e."referenceType" = 'POS_SALE'

    GROUP BY

        e."referenceId",

        e."locationId",

        e."variantId"

)

SELECT

    s."id" AS "saleId",

    s."locationId",

    s."cashierId",

    s."soldAt",

    s."localSaleId",

    COALESCE(SUM(c."cost"),0) AS "cost",

    CASE

        WHEN COUNT(l."variantId") = 0

        THEN 'SALE_LINES_MISSING'

        WHEN COUNT(l."variantId") <>

             COUNT(l."variantId") FILTER (

                 WHERE c."valid" IS TRUE

                   AND c."quantity" = l."quantity"

                   AND l."quantity" > 0

             )

        THEN 'RETAIL_COST_EVIDENCE_REVIEW_REQUIRED'

        WHEN EXISTS (

            SELECT 1

            FROM costed extra

            WHERE extra."referenceId" = s."id"::TEXT

              AND (

                  extra."locationId" <> s."locationId"

                  OR NOT EXISTS (

                      SELECT 1

                      FROM sold expected

                      WHERE expected."saleId" = s."id"

                        AND expected."variantId" =

                            extra."variantId"

                  )

              )

        )

        THEN 'UNEXPECTED_RETAIL_COST_EVIDENCE'

        ELSE 'EVIDENCE_PRESENT'

    END::TEXT AS "evidenceState"

FROM "PosSale" s

LEFT JOIN sold l

    ON l."saleId" = s."id"

LEFT JOIN costed c

    ON c."referenceId" = s."id"::TEXT

    AND c."locationId" = s."locationId"

    AND c."variantId" = l."variantId"

WHERE s."status"::TEXT = 'ACCEPTED'

GROUP BY

    s."id",

    s."locationId",

    s."cashierId",

    s."soldAt",

    s."localSaleId";

CREATE VIEW "R12AccountingAdditionalEvent" AS

-- PROCUREMENT RECEIPT

SELECT

    'PROCUREMENT_RECEIPT'::TEXT AS "eventType",

    r."receiptId" AS "sourceId",

    r."locationId",

    r."postedAt" AS "eventAt",

    r."postedById" AS "actorId",

    r."receiptNumber"::TEXT AS "reference",

    r."capitalizedValue"::NUMERIC AS "amount",

    r."landedValue"::NUMERIC AS "secondaryAmount",

    'PROCUREMENT'::TEXT AS "channel",

    ''::TEXT AS "category",

    CASE

        WHEN r."quarantinedQuantity" <> 0

        THEN 'QUARANTINE_ACCOUNT_ALLOCATION_REQUIRED'

        WHEN r."valuedLines" > 0

          AND r."valuedLines" = r."validCostLines"

          AND r."capitalizedValue" =

              r."acquisitionValue" + r."landedValue"

        THEN 'EVIDENCE_PRESENT'

        ELSE 'RECEIPT_COST_EVIDENCE_REVIEW_REQUIRED'

    END::TEXT AS "evidenceState"

FROM "R12AccountingReceiptEvidence" r

UNION ALL

-- MATCHED SUPPLIER INVOICE

SELECT

    'PROCUREMENT_INVOICE',

    i."invoiceId",

    i."locationId",

    i."matchedAt",

    i."reviewedById",

    i."invoiceNumber",

    i."invoiceTotal",

    0::NUMERIC,

    'PROCUREMENT',

    '',

    i."evidenceState"

FROM "R12AccountingSupplierInvoiceEvidence" i

WHERE i."matchedAt" IS NOT NULL

  AND i."reviewedById" IS NOT NULL

UNION ALL

-- SUPPLIER SETTLEMENT EVIDENCE

SELECT

    'SUPPLIER_SETTLEMENT',

    s."id",

    s."warehouseId",

    s."settledAt",

    s."recordedById",

    s."bankReference",

    s."amount",

    0::NUMERIC,

    'BANK_TRANSFER',

    '',

    CASE

        WHEN link."invoiceId" IS NULL

        THEN 'SUPPLIER_INVOICE_LINK_REQUIRED'

        WHEN p."id" IS NULL

          OR p."status" <> 'APPROVED'

          OR p."invoiceId" <> s."invoiceId"

          OR p."warehouseId" <> s."warehouseId"

          OR p."amount" <> s."amount"

          OR s."amount" <= 0

          OR s."settledAt" > s."createdAt"

        THEN 'SETTLEMENT_EVIDENCE_REVIEW_REQUIRED'

        WHEN EXISTS (

            SELECT 1

            FROM "SupplierPaymentSettlement" duplicate

            WHERE duplicate."id" <> s."id"

              AND lower(trim(duplicate."bankReference")) =

                  lower(trim(s."bankReference"))

        )

        THEN 'DUPLICATE_BANK_REFERENCE_REVIEW'

        ELSE 'EVIDENCE_PRESENT'

    END

FROM "SupplierPaymentSettlement" s

LEFT JOIN "SupplierPaymentRequest" p

    ON p."id" = s."paymentRequestId"

LEFT JOIN "R12AccountingSupplierInvoiceLink" link

    ON link."legacyInvoiceId" = s."invoiceId"

    AND link."locationId" = s."warehouseId"

UNION ALL

-- RETAIL COST OF GOODS SOLD

SELECT

    'RETAIL_COGS',

    s."saleId",

    s."locationId",

    s."soldAt",

    s."cashierId",

    s."localSaleId",

    s."cost",

    0::NUMERIC,

    'RETAIL',

    '',

    s."evidenceState"

FROM "R12AccountingRetailCostEvidence" s

UNION ALL

-- NEGATIVE INVENTORY ADJUSTMENT

SELECT

    'INVENTORY_LOSS',

    e."id",

    e."locationId",

    e."createdAt",

    e."actorId",

    e."requestId",

    -e."valueDelta",

    0::NUMERIC,

    'INVENTORY',

    '',

    CASE

        WHEN e."quantityDelta" < 0

          AND e."valueDelta" < 0

          AND e."actorId" IS NOT NULL

          AND m."id" IS NOT NULL

          AND m."locationId" = e."locationId"

          AND m."variantId" = e."variantId"

          AND m."quantityDelta" = e."quantityDelta"

          AND m."type"::TEXT = 'ADJUSTMENT'

          AND m."referenceType"

              IS DISTINCT FROM 'PROCUREMENT_SUPPLIER_RETURN'

        THEN 'EVIDENCE_PRESENT'

        ELSE 'INVENTORY_ADJUSTMENT_REVIEW_REQUIRED'

    END

FROM "InventoryCostEvent" e

LEFT JOIN "StockMovement" m

    ON m."id" = e."movementId"

WHERE e."type"::TEXT = 'NEGATIVE_ADJUSTMENT'

UNION ALL

-- INDEPENDENTLY REVIEWED PETTY CASH VARIANCE

SELECT

    'PETTY_CASH_VARIANCE',

    c."id",

    c."locationId",

    g."postedAt",

    c."countedById",

    c."documentReference",

    ABS(c."variance"),

    0::NUMERIC,

    CASE

        WHEN c."variance" < 0

        THEN 'SHORTAGE'

        ELSE 'OVERAGE'

    END,

    '',

    'EVIDENCE_PRESENT'

FROM "R12PettyCashCount" c

JOIN "R12ExpenseGovernanceRegister" g

    ON g."countId" = c."id"

    AND g."locationId" = c."locationId"

WHERE c."variance" <> 0

  AND g."kind" = 'VARIANCE_REVIEW'

  AND g."status" = 'POSTED';

CREATE VIEW "R12AccountingAdditionalLine" AS

WITH events AS (

    SELECT

        e.*,

        ROUND(e."amount",2) AS "money",

        ROUND(e."secondaryAmount",2) AS "secondaryMoney"

    FROM "R12AccountingAdditionalEvent" e

    WHERE e."evidenceState" = 'EVIDENCE_PRESENT'

      AND e."amount" > 0

      AND e."secondaryAmount"

          BETWEEN 0 AND e."amount"

)

SELECT

    e."eventType",

    e."sourceId",

    e."locationId",

    e."eventAt",

    l."lineNumber",

    l."accountRole",

    l."debit",

    l."credit"

FROM events e

CROSS JOIN LATERAL (

    VALUES

    (

        1,

        CASE e."eventType"

            WHEN 'PROCUREMENT_RECEIPT'

                THEN 'INVENTORY'

            WHEN 'PROCUREMENT_INVOICE'

                THEN 'GOODS_RECEIVED_NOT_INVOICED'

            WHEN 'SUPPLIER_SETTLEMENT'

                THEN 'ACCOUNTS_PAYABLE'

            WHEN 'RETAIL_COGS'

                THEN 'COST_OF_GOODS_SOLD'

            WHEN 'INVENTORY_LOSS'

                THEN 'INVENTORY_LOSS_EXPENSE'

            WHEN 'PETTY_CASH_VARIANCE'

                THEN CASE

                    WHEN e."channel" = 'SHORTAGE'

                    THEN 'CASH_SHORTAGE_EXPENSE'

                    ELSE 'PETTY_CASH'

                END

        END,

        e."money",

        0::NUMERIC

    ),

    (

        2,

        CASE e."eventType"

            WHEN 'PROCUREMENT_RECEIPT'

                THEN 'GOODS_RECEIVED_NOT_INVOICED'

            WHEN 'PROCUREMENT_INVOICE'

                THEN 'ACCOUNTS_PAYABLE'

            WHEN 'SUPPLIER_SETTLEMENT'

                THEN 'SUPPLIER_BANK_PAYMENT'

            WHEN 'RETAIL_COGS'

                THEN 'INVENTORY'

            WHEN 'INVENTORY_LOSS'

                THEN 'INVENTORY'

            WHEN 'PETTY_CASH_VARIANCE'

                THEN CASE

                    WHEN e."channel" = 'SHORTAGE'

                    THEN 'PETTY_CASH'

                    ELSE 'CASH_OVERAGE_CLEARING'

                END

        END,

        0::NUMERIC,

        CASE

            WHEN e."eventType" = 'PROCUREMENT_RECEIPT'

            THEN e."money" - e."secondaryMoney"

            ELSE e."money"

        END

    ),

    (

        3,

        CASE

            WHEN e."eventType" = 'PROCUREMENT_RECEIPT'

            THEN 'LANDED_COST_CLEARING'

            ELSE NULL

        END,

        0::NUMERIC,

        CASE

            WHEN e."eventType" = 'PROCUREMENT_RECEIPT'

            THEN e."secondaryMoney"

            ELSE 0::NUMERIC

        END

    )

) l("lineNumber","accountRole","debit","credit")

WHERE l."accountRole" IS NOT NULL

  AND (l."debit" > 0 OR l."credit" > 0);

CREATE OR REPLACE VIEW "R12AccountingEventRegister" AS

WITH invoice_cost AS (

    SELECT

        l."invoiceId",

        COUNT(*) AS "lineCount",

        COUNT(*) FILTER (

            WHERE e."invoiceLineId" IS NOT NULL

              AND e."invoiceId" = l."invoiceId"

              AND e."quantity" = l."quantity"

              AND e."recognizedRevenue" = l."lineTotal"

              AND e."recognizedCOGS" >= 0

        ) AS "validCostLines",

        COALESCE(

            SUM(e."recognizedCOGS") FILTER (

                WHERE e."invoiceId" = l."invoiceId"

                  AND e."quantity" = l."quantity"

                  AND e."recognizedRevenue" = l."lineTotal"

                  AND e."recognizedCOGS" >= 0

            ),0

        ) AS "cost"

    FROM "WholesaleInvoiceLine" l

    LEFT JOIN "InventoryWholesaleInvoiceCostEvidence" e

        ON e."invoiceLineId" = l."id"

    GROUP BY l."invoiceId"

),

return_cost AS (

    SELECT

        h."id" AS "receiptId",

        COALESCE(SUM(l."restoredCost"),0) AS "cost",

        COALESCE(

            SUM(l."restoredCost") FILTER (

                WHERE l."quality" = 'QUARANTINED'

            ),0

        ) AS "quarantineCost",

        COUNT(*) AS "lineCount",

        COUNT(*) FILTER (

            WHERE l."costBasis" = 'AUTHORITATIVE_LEDGER'

              AND e."id" IS NOT NULL

              AND e."valueDelta" = l."restoredCost"

        ) AS "validCostLines"

    FROM "WholesaleReturnReceipt" h

    JOIN "WholesaleReturnReceiptLine" l

        ON l."receiptId" = h."id"

    LEFT JOIN "InventoryCostEvent" e

        ON e."movementId" = l."movementId"

    GROUP BY h."id"

)

-- ==========================================================
-- WHOLESALE INVOICE REVENUE
-- ==========================================================

SELECT

    'WHOLESALE_INVOICE'::TEXT AS "eventType",

    i."id" AS "sourceId",

    o."warehouseId" AS "locationId",

    i."createdAt" AS "eventAt",

    i."createdById" AS "actorId",

    i."invoiceNumber"::TEXT AS "reference",

    i."total"::NUMERIC AS "amount",

    0::NUMERIC AS "secondaryAmount",

    'WHOLESALE'::TEXT AS "channel",

    ''::TEXT AS "category",

    CASE

        WHEN COALESCE((

            SELECT SUM(l."lineTotal")

            FROM "WholesaleInvoiceLine" l

            WHERE l."invoiceId" = i."id"

        ),0) = i."total"

        THEN 'EVIDENCE_PRESENT'

        ELSE 'INVOICE_VALUE_REVIEW_REQUIRED'

    END::TEXT AS "evidenceState"

FROM "WholesaleInvoice" i

JOIN "WholesaleOrder" o

    ON o."id" = i."orderId"

UNION ALL

-- ==========================================================
-- AUTHORITATIVE WHOLESALE COGS
-- ==========================================================

SELECT

    'WHOLESALE_COGS',

    i."id",

    o."warehouseId",

    i."createdAt",

    i."createdById",

    i."invoiceNumber",

    COALESCE(c."cost",0),

    0::NUMERIC,

    'WHOLESALE',

    '',

    CASE

        WHEN c."lineCount" > 0

         AND c."lineCount" = c."validCostLines"

        THEN 'EVIDENCE_PRESENT'

        ELSE 'COST_EVIDENCE_REVIEW_REQUIRED'

    END

FROM "WholesaleInvoice" i

JOIN "WholesaleOrder" o

    ON o."id" = i."orderId"

LEFT JOIN invoice_cost c

    ON c."invoiceId" = i."id"

UNION ALL

-- ==========================================================
-- VERIFIED WHOLESALE PAYMENTS ONLY
-- ==========================================================

SELECT

    'WHOLESALE_PAYMENT',

    v."id",

    o."warehouseId",

    v."createdAt",

    v."decidedById",

    p."receiptNumber",

    v."amount",

    0::NUMERIC,

    p."method",

    '',

    CASE

        WHEN v."amount" = p."amount"

        THEN 'EVIDENCE_PRESENT'

        ELSE 'PAYMENT_EVIDENCE_REVIEW_REQUIRED'

    END

FROM "WholesalePaymentVerification" v

JOIN "WholesalePayment" p

    ON p."id" = v."paymentId"

JOIN "WholesaleInvoice" i

    ON i."id" = p."invoiceId"

JOIN "WholesaleOrder" o

    ON o."id" = i."orderId"

WHERE v."decision" = 'VERIFIED'

UNION ALL

-- ==========================================================
-- COMMERCIAL CREDIT NOTE AND LIABILITY SPLIT
-- ==========================================================

SELECT

    'WHOLESALE_CREDIT_NOTE',

    c."id",

    o."warehouseId",

    c."createdAt",

    c."postedById",

    c."creditNoteNumber",

    c."amount",

    COALESCE(l."amount",0),

    'WHOLESALE',

    '',

    CASE

        WHEN COALESCE(l."amount",0)

             BETWEEN 0 AND c."amount"

        THEN 'EVIDENCE_PRESENT'

        ELSE 'LIABILITY_SPLIT_REVIEW_REQUIRED'

    END

FROM "WholesaleCreditNote" c

JOIN "WholesaleInvoice" i

    ON i."id" = c."invoiceId"

JOIN "WholesaleOrder" o

    ON o."id" = i."orderId"

LEFT JOIN "WholesaleCustomerCreditLiability" l

    ON l."creditNoteId" = c."id"

UNION ALL

-- ==========================================================
-- NON-CASH CUSTOMER CREDIT APPLICATION
-- ==========================================================

SELECT

    'WHOLESALE_CREDIT_APPLICATION',

    a."id",

    o."warehouseId",

    a."createdAt",

    a."appliedById",

    a."applicationNumber",

    a."amount",

    0::NUMERIC,

    'NON_CASH',

    '',

    'EVIDENCE_PRESENT'

FROM "WholesaleCustomerCreditApplication" a

JOIN "WholesaleInvoice" i

    ON i."id" = a."invoiceId"

JOIN "WholesaleOrder" o

    ON o."id" = i."orderId"

UNION ALL

-- ==========================================================
-- PHYSICAL RETURN INVENTORY COST RESTORATION
-- ==========================================================

SELECT

    'WHOLESALE_RETURN_COST',

    h."id",

    o."warehouseId",

    h."createdAt",

    h."receivedById",

    r."returnNumber",

    COALESCE(c."cost",0),

    COALESCE(c."quarantineCost",0),

    'WHOLESALE',

    '',

    CASE

        WHEN c."lineCount" > 0

         AND c."lineCount" = c."validCostLines"

         AND c."quarantineCost"

             BETWEEN 0 AND c."cost"

        THEN 'EVIDENCE_PRESENT'

        ELSE 'RETURN_COST_REVIEW_REQUIRED'

    END

FROM "WholesaleReturnReceipt" h

JOIN "WholesaleReturnRequest" r

    ON r."id" = h."returnId"

JOIN "WholesaleInvoice" i

    ON i."id" = r."invoiceId"

JOIN "WholesaleOrder" o

    ON o."id" = i."orderId"

LEFT JOIN return_cost c

    ON c."receiptId" = h."id"

UNION ALL

-- ==========================================================
-- OPERATING EXPENSES AND PETTY CASH MOVEMENTS
-- ==========================================================

SELECT

    CASE r."kind"

        WHEN 'EXPENSE'

            THEN 'OPERATING_EXPENSE'

        WHEN 'PETTY_CASH_FUNDING'

            THEN 'PETTY_CASH_FUNDING'

        WHEN 'PETTY_CASH_RETURN'

            THEN 'PETTY_CASH_RETURN'

    END,

    r."id",

    r."locationId",

    p."createdAt",

    p."postedById",

    p."postingNumber",

    r."amount",

    0::NUMERIC,

    r."method",

    r."category",

    'EVIDENCE_PRESENT'

FROM "R12ExpenseRequest" r

JOIN "R12ExpensePosting" p

    ON p."requestId" = r."id"

UNION ALL

-- ==========================================================
-- CONFIRMED EXPENSE RECOVERY
-- ==========================================================

SELECT

    'EXPENSE_RECOVERY',

    r."id",

    r."locationId",

    r."postedAt",

    r."postedById",

    r."postingReference",

    r."amount",

    0::NUMERIC,

    r."method",

    r."category",

    'EVIDENCE_PRESENT'

FROM "R12ExpenseReversalRegister" r

UNION ALL

SELECT * FROM "R12AccountingAdditionalEvent";

CREATE OR REPLACE VIEW "R12AccountingProposedLine" AS

WITH amounts AS (

    SELECT

        e.*,

        ROUND(e."amount",2) AS "money",

        ROUND(e."secondaryAmount",2) AS "secondaryMoney"

    FROM "R12AccountingEventRegister" e

    WHERE e."evidenceState" = 'EVIDENCE_PRESENT'

      AND e."amount" >= 0

      AND e."secondaryAmount"

          BETWEEN 0 AND e."amount"

),

roles AS (

    SELECT

        a.*,

        CASE a."eventType"

            WHEN 'WHOLESALE_INVOICE'

                THEN 'ACCOUNTS_RECEIVABLE'

            WHEN 'WHOLESALE_COGS'

                THEN 'COST_OF_GOODS_SOLD'

            WHEN 'WHOLESALE_PAYMENT'

                THEN 'COLLECTION_' || a."channel"

            WHEN 'WHOLESALE_CREDIT_NOTE'

                THEN 'SALES_RETURNS'

            WHEN 'WHOLESALE_CREDIT_APPLICATION'

                THEN 'CUSTOMER_CREDIT_LIABILITY'

            WHEN 'WHOLESALE_RETURN_COST'

                THEN 'RESALABLE_INVENTORY'

            WHEN 'OPERATING_EXPENSE'

                THEN 'EXPENSE_' || a."category"

            WHEN 'PETTY_CASH_FUNDING'

                THEN 'PETTY_CASH'

            WHEN 'PETTY_CASH_RETURN'

                THEN 'CASH_RETURN_DESTINATION_' || a."channel"

            WHEN 'EXPENSE_RECOVERY'

                THEN 'EXPENSE_PAYMENT_' || a."channel"

        END AS "debitRole",

        CASE a."eventType"

            WHEN 'WHOLESALE_INVOICE'

                THEN 'WHOLESALE_SALES'

            WHEN 'WHOLESALE_COGS'

                THEN 'INVENTORY'

            WHEN 'WHOLESALE_PAYMENT'

                THEN 'ACCOUNTS_RECEIVABLE'

            WHEN 'WHOLESALE_CREDIT_NOTE'

                THEN 'ACCOUNTS_RECEIVABLE'

            WHEN 'WHOLESALE_CREDIT_APPLICATION'

                THEN 'ACCOUNTS_RECEIVABLE'

            WHEN 'WHOLESALE_RETURN_COST'

                THEN 'COST_OF_GOODS_SOLD'

            WHEN 'OPERATING_EXPENSE'

                THEN 'EXPENSE_PAYMENT_' || a."channel"

            WHEN 'PETTY_CASH_FUNDING'

                THEN 'CASH_FUNDING_SOURCE_' || a."channel"

            WHEN 'PETTY_CASH_RETURN'

                THEN 'PETTY_CASH'

            WHEN 'EXPENSE_RECOVERY'

                THEN 'EXPENSE_' || a."category"

        END AS "creditRole"

    FROM amounts a

)

SELECT

    r."eventType",

    r."sourceId",

    r."locationId",

    r."eventAt",

    x."lineNumber",

    CASE

        WHEN x."accountRole" = 'EXPENSE_PAYMENT_PETTY_CASH'

        THEN 'PETTY_CASH'

        ELSE x."accountRole"

    END AS "accountRole",

    x."debit",

    x."credit"

FROM roles r

CROSS JOIN LATERAL (

    VALUES

    (

        1,

        r."debitRole",

        CASE

            WHEN r."eventType" = 'WHOLESALE_RETURN_COST'

            THEN r."money" - r."secondaryMoney"

            ELSE r."money"

        END,

        0::NUMERIC

    ),

    (

        2,

        r."creditRole",

        0::NUMERIC,

        CASE

            WHEN r."eventType" = 'WHOLESALE_CREDIT_NOTE'

            THEN r."money" - r."secondaryMoney"

            ELSE r."money"

        END

    ),

    (

        3,

        CASE

            WHEN r."eventType" = 'WHOLESALE_RETURN_COST'

            THEN 'QUARANTINED_INVENTORY'

            WHEN r."eventType" = 'WHOLESALE_CREDIT_NOTE'

            THEN 'CUSTOMER_CREDIT_LIABILITY'

            ELSE NULL

        END,

        CASE

            WHEN r."eventType" = 'WHOLESALE_RETURN_COST'

            THEN r."secondaryMoney"

            ELSE 0::NUMERIC

        END,

        CASE

            WHEN r."eventType" = 'WHOLESALE_CREDIT_NOTE'

            THEN r."secondaryMoney"

            ELSE 0::NUMERIC

        END

    )

) x("lineNumber","accountRole","debit","credit")

WHERE x."accountRole" IS NOT NULL

  AND (x."debit" > 0 OR x."credit" > 0)

UNION ALL

SELECT * FROM "R12AccountingAdditionalLine";

DO $$
DECLARE

    v_constraint TEXT;

    v_count INTEGER;

BEGIN

    SELECT COUNT(*),MIN(c.conname)

    INTO v_count,v_constraint

    FROM pg_constraint c

    WHERE c.conrelid =

        '"R12AccountingPostingReview"'::REGCLASS

      AND c.contype = 'c'

      AND pg_get_constraintdef(c.oid)

          LIKE '%WHOLESALE_INVOICE%'

      AND pg_get_constraintdef(c.oid)

          LIKE '%EXPENSE_RECOVERY%';

    IF v_count <> 1 THEN

        RAISE EXCEPTION
            'Unable to locate unique accounting event type constraint';

    END IF;

    EXECUTE format(

        'ALTER TABLE "R12AccountingPostingReview" DROP CONSTRAINT %I',

        v_constraint

    );

END;
$$;

ALTER TABLE "R12AccountingPostingReview"

ADD CONSTRAINT "R12AccountingPostingReview_eventType_check"

CHECK (

    "eventType" IN (

        'WHOLESALE_INVOICE',

        'WHOLESALE_COGS',

        'WHOLESALE_PAYMENT',

        'WHOLESALE_CREDIT_NOTE',

        'WHOLESALE_CREDIT_APPLICATION',

        'WHOLESALE_RETURN_COST',

        'OPERATING_EXPENSE',

        'PETTY_CASH_FUNDING',

        'PETTY_CASH_RETURN',

        'EXPENSE_RECOVERY',

        'PROCUREMENT_RECEIPT',

        'PROCUREMENT_INVOICE',

        'SUPPLIER_SETTLEMENT',

        'RETAIL_COGS',

        'INVENTORY_LOSS',

        'PETTY_CASH_VARIANCE'

    )

);

-- ==========================================================
-- CONFIRMED AUTHORITATIVE JOURNALS
-- ==========================================================

CREATE VIEW "R12AccountingPostedEvent" AS

SELECT

    r."id" AS "reviewId",

    r."eventType",

    r."sourceId",

    r."locationId",

    r."eventAt",

    r."accountMap",

    r."lines",

    d."journalId",

    d."decidedById",

    d."createdAt" AS "postedAt"

FROM "R12AccountingPostingReview" r

JOIN "R12AccountingPostingDecision" d

    ON d."reviewId" = r."id"

JOIN "FinanceJournal" j

    ON j."id" = d."journalId"

WHERE d."decision" = 'POSTED'

  AND j."status"::TEXT = 'POSTED';

-- ==========================================================
-- RELATED SOURCE DUPLICATE RECOGNITION PROTECTION
-- ==========================================================

CREATE FUNCTION r12_accounting_assert_no_legacy_source(

    p_location UUID,

    p_sources TEXT[]

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF EXISTS (

        SELECT 1

        FROM "FinanceJournal" j

        WHERE j."locationId" = p_location

          AND lower(trim(j."sourceId")) = ANY(p_sources)

          AND NOT EXISTS (

              SELECT 1

              FROM "R12AccountingPostedEvent" p

              WHERE p."journalId" = j."id"

          )

    ) THEN

        RAISE EXCEPTION
            'Related existing journal requires reconciliation';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "FinancePostingBatch" b

        WHERE b."locationId" = p_location

          AND b."sourceId"::TEXT = ANY(p_sources)

    ) THEN

        RAISE EXCEPTION
            'Related existing posting batch requires reconciliation';

    END IF;

END;
$$;

CREATE FUNCTION r12_petty_cash_adjustment_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    c "R12PettyCashCount"%ROWTYPE;

    p RECORD;

    g RECORD;

    v_balance NUMERIC;

BEGIN

    SELECT *

    INTO STRICT c

    FROM "R12PettyCashCount"

    WHERE "id" = NEW."countId"

    FOR UPDATE;

    SELECT *

    INTO STRICT p

    FROM "R12AccountingPostedEvent"

    WHERE "reviewId" = NEW."reviewId"

      AND "journalId" = NEW."journalId"

      AND "eventType" = 'PETTY_CASH_VARIANCE'

      AND "sourceId" = c."id";

    SELECT *

    INTO STRICT g

    FROM "R12ExpenseGovernanceRegister"

    WHERE "countId" = c."id"

      AND "kind" = 'VARIANCE_REVIEW'

      AND "status" = 'POSTED';

    IF p."locationId" <> c."locationId"

       OR g."locationId" <> c."locationId"

       OR p."decidedById" = c."countedById"

       OR p."decidedById" = g."requestedById"

       OR p."decidedById" = g."approvedById"

       OR p."decidedById" = g."postedById"

    THEN

        RAISE EXCEPTION
            'Independent cash adjustment authorization required';

    END IF;

    PERFORM r12_expense_assert_period_open(

        c."locationId",

        c."createdAt"

    );

    PERFORM r12_expense_assert_period_open(

        c."locationId",

        p."postedAt"

    );

    PERFORM r12_expense_serialize_location(

        c."locationId"

    );

    IF EXISTS (

        SELECT 1

        FROM "R12PettyCashCount" later

        WHERE later."locationId" = c."locationId"

          AND later."id" <> c."id"

          AND later."createdAt" >= c."createdAt"

    ) THEN

        RAISE EXCEPTION
            'A newer cash count exists; review the latest count';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "R12ExpenseRegister" r

        WHERE r."locationId" = c."locationId"

          AND r."postedAt" >= c."createdAt"

          AND r."pettyCashMovement" <> 0

    ) OR EXISTS (

        SELECT 1

        FROM "R12ExpenseReversalRegister" r

        WHERE r."locationId" = c."locationId"

          AND r."method" = 'PETTY_CASH'

          AND r."postedAt" >= c."createdAt"

    ) OR EXISTS (

        SELECT 1

        FROM "R12PettyCashAdjustment" a

        WHERE a."locationId" = c."locationId"

          AND a."createdAt" >= c."createdAt"

    ) THEN

        RAISE EXCEPTION
            'Cash has moved since this count; a fresh count and review are required';

    END IF;

    v_balance := r12_petty_cash_balance(

        c."locationId"

    );

    IF v_balance <> c."expectedBalance"

       OR c."variance" = 0

       OR v_balance + c."variance" <> c."actualBalance"

    THEN

        RAISE EXCEPTION
            'Cash variance no longer reconciles to the authoritative balance';

    END IF;

    NEW."locationId" := c."locationId";

    NEW."amount" := c."variance";

    NEW."previousBalance" := v_balance;

    NEW."newBalance" := c."actualBalance";

    NEW."postedById" := p."decidedById";

    NEW."createdAt" := p."postedAt";

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_petty_cash_adjustment_guard_trigger

BEFORE INSERT

ON "R12PettyCashAdjustment"

FOR EACH ROW

EXECUTE FUNCTION r12_petty_cash_adjustment_guard();

CREATE FUNCTION r12_accounting_additional_posting_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    r "R12AccountingPostingReview"%ROWTYPE;

    receipt RECORD;

    invoice RECORD;

    settlement RECORD;

    link RECORD;

    cost RECORD;

    v_sources TEXT[];

    v_expected NUMERIC;

    v_posted NUMERIC;

    v_before NUMERIC;

    v_amount NUMERIC;

    v_account TEXT;

BEGIN

    IF NEW."decision" <> 'POSTED' THEN

        RETURN NEW;

    END IF;

    SELECT *

    INTO STRICT r

    FROM "R12AccountingPostingReview"

    WHERE "id" = NEW."reviewId";

    -- ------------------------------------------------------
    -- PROCUREMENT RECEIPT
    -- ------------------------------------------------------

    IF r."eventType" = 'PROCUREMENT_RECEIPT' THEN

        SELECT *

        INTO STRICT receipt

        FROM "R12AccountingReceiptEvidence"

        WHERE "receiptId" = r."sourceId"

          AND "locationId" = r."locationId";

        SELECT ARRAY(

            SELECT DISTINCT x.source_id

            FROM (

                SELECT receipt."orderId"::TEXT AS source_id

                UNION ALL

                SELECT receipt."receiptId"::TEXT

                UNION ALL

                SELECT e."costEventId"::TEXT

                FROM "InventoryProcurementCapitalizationEvidence" e

                WHERE e."receiptId" = r."sourceId"

                UNION ALL

                SELECT c."movementId"::TEXT

                FROM "InventoryProcurementCapitalizationEvidence" e

                JOIN "InventoryCostEvent" c

                    ON c."id" = e."costEventId"

                WHERE e."receiptId" = r."sourceId"

                UNION ALL

                SELECT i."id"::TEXT

                FROM "SupplierInvoice" i

                WHERE i."purchaseOrderId" = receipt."orderId"

                UNION ALL

                SELECT i."id"::TEXT

                FROM "ProcurementSupplierInvoice" i

                WHERE i."orderId" = receipt."orderId"

            ) x

            WHERE x.source_id IS NOT NULL

        ) INTO v_sources;

        PERFORM r12_accounting_assert_no_legacy_source(

            r."locationId",

            v_sources

        );

    -- ------------------------------------------------------
    -- SUPPLIER INVOICE: CLEAR GRNI, DO NOT CAPITALIZE AGAIN
    -- ------------------------------------------------------

    ELSIF r."eventType" = 'PROCUREMENT_INVOICE' THEN

        SELECT *

        INTO STRICT invoice

        FROM "R12AccountingSupplierInvoiceEvidence"

        WHERE "invoiceId" = r."sourceId"

          AND "locationId" = r."locationId";

        IF invoice."evidenceState" <> 'EVIDENCE_PRESENT' THEN

            RAISE EXCEPTION
                'Matched invoice evidence is not eligible';

        END IF;

        SELECT ARRAY(

            SELECT invoice."orderId"::TEXT

            UNION ALL

            SELECT invoice."invoiceId"::TEXT

            UNION ALL

            SELECT old."id"::TEXT

            FROM "SupplierInvoice" old

            WHERE old."purchaseOrderId" = invoice."orderId"

        ) INTO v_sources;

        PERFORM r12_accounting_assert_no_legacy_source(

            r."locationId",

            v_sources

        );

        IF EXISTS (

            SELECT 1

            FROM "R12AccountingReceiptEvidence" e

            LEFT JOIN "R12AccountingPostedEvent" p

                ON p."eventType" = 'PROCUREMENT_RECEIPT'

                AND p."sourceId" = e."receiptId"

                AND p."locationId" = e."locationId"

            WHERE e."orderId" = invoice."orderId"

              AND (

                  p."journalId" IS NULL

                  OR (

                      e."acquisitionValue" > 0

                      AND p."accountMap" ->>

                          'GOODS_RECEIVED_NOT_INVOICED'

                          IS DISTINCT FROM

                          r."accountMap" ->>

                          'GOODS_RECEIVED_NOT_INVOICED'

                  )

              )

        ) THEN

            RAISE EXCEPTION
                'Receipt capitalization journals and matching GRNI accounts are required';

        END IF;

        SELECT COALESCE(SUM(

            l."credit" - l."debit"

        ),0)

        INTO v_posted

        FROM "R12AccountingReceiptEvidence" e

        JOIN "R12AccountingPostedEvent" p

            ON p."eventType" = 'PROCUREMENT_RECEIPT'

            AND p."sourceId" = e."receiptId"

            AND p."locationId" = e."locationId"

        JOIN "FinanceJournalLine" l

            ON l."journalId" = p."journalId"

        WHERE e."orderId" = invoice."orderId"

          AND l."accountCode" =

              r."accountMap" ->>

              'GOODS_RECEIVED_NOT_INVOICED';

        IF v_posted <> invoice."invoiceTotal" THEN

            RAISE EXCEPTION
                'Receipt GRNI amount does not equal matched supplier invoice';

        END IF;

    -- ------------------------------------------------------
    -- SUPPLIER SETTLEMENT: CLEAR RECOGNIZED PAYABLE
    -- ------------------------------------------------------

    ELSIF r."eventType" = 'SUPPLIER_SETTLEMENT' THEN

        SELECT *

        INTO STRICT settlement

        FROM "SupplierPaymentSettlement"

        WHERE "id" = r."sourceId"

          AND "warehouseId" = r."locationId";

        SELECT *

        INTO STRICT link

        FROM "R12AccountingSupplierInvoiceLink"

        WHERE "legacyInvoiceId" = settlement."invoiceId"

          AND "locationId" = r."locationId";

        IF position(

            lower(trim(settlement."bankReference"))

            IN lower(NEW."note")

        ) = 0 THEN

            RAISE EXCEPTION
                'Independent approval note must contain the actual bank evidence reference';

        END IF;

        IF EXISTS (

            SELECT 1

            FROM "SupplierPayableEvent"

            WHERE "supplierInvoiceId" = link."legacyInvoiceId"

              AND "kind" = 'CREDIT'

        ) THEN

            RAISE EXCEPTION
                'Supplier credit reconciliation required before settlement accounting';

        END IF;

        v_sources := ARRAY[

            settlement."id"::TEXT,

            settlement."paymentRequestId"::TEXT,

            settlement."invoiceId"::TEXT,

            link."invoiceId"::TEXT,

            link."orderId"::TEXT

        ];

        PERFORM r12_accounting_assert_no_legacy_source(

            r."locationId",

            v_sources

        );

        SELECT

            COALESCE(SUM(l."credit" - l."debit"),0)

        INTO v_expected

        FROM "R12AccountingPostedEvent" p

        JOIN "FinanceJournalLine" l

            ON l."journalId" = p."journalId"

        WHERE p."eventType" = 'PROCUREMENT_INVOICE'

          AND p."sourceId" = link."invoiceId"

          AND p."locationId" = r."locationId"

          AND p."eventAt" <= settlement."settledAt"

          AND l."accountCode" =

              r."accountMap" ->> 'ACCOUNTS_PAYABLE';

        IF v_expected <> link."invoiceTotal" THEN

            RAISE EXCEPTION
                'Recognized supplier payable with matching account code required';

        END IF;

        SELECT COALESCE(SUM(s."amount"),0)

        INTO v_posted

        FROM "SupplierPaymentSettlement" s

        JOIN "R12AccountingPostedEvent" p

            ON p."eventType" = 'SUPPLIER_SETTLEMENT'

            AND p."sourceId" = s."id"

            AND p."locationId" = s."warehouseId"

        WHERE s."invoiceId" = settlement."invoiceId";

        -- Includes the current posting, which is created
        -- by the existing atomic accounting trigger.

        IF v_posted > v_expected THEN

            RAISE EXCEPTION
                'Supplier settlement would exceed recognized payable';

        END IF;

        IF EXISTS (

            SELECT 1

            FROM "SupplierPaymentSettlement" s

            JOIN "R12AccountingPostedEvent" p

                ON p."eventType" = 'SUPPLIER_SETTLEMENT'

                AND p."sourceId" = s."id"

                AND p."locationId" = s."warehouseId"

            WHERE s."invoiceId" = settlement."invoiceId"

              AND p."accountMap" ->> 'ACCOUNTS_PAYABLE'

                  IS DISTINCT FROM

                  r."accountMap" ->> 'ACCOUNTS_PAYABLE'

        ) THEN

            RAISE EXCEPTION
                'Supplier settlement payable account mismatch';

        END IF;

    -- ------------------------------------------------------
    -- RETAIL COST OF GOODS SOLD
    -- ------------------------------------------------------

    ELSIF r."eventType" = 'RETAIL_COGS' THEN

        SELECT ARRAY(

            SELECT r."sourceId"::TEXT

            UNION ALL

            SELECT e."id"::TEXT

            FROM "InventoryCostEvent" e

            WHERE e."referenceType" = 'POS_SALE'

              AND e."referenceId" = r."sourceId"::TEXT

              AND e."type"::TEXT = 'RETAIL_SALE'

            UNION ALL

            SELECT e."movementId"::TEXT

            FROM "InventoryCostEvent" e

            WHERE e."referenceType" = 'POS_SALE'

              AND e."referenceId" = r."sourceId"::TEXT

              AND e."type"::TEXT = 'RETAIL_SALE'

              AND e."movementId" IS NOT NULL

        ) INTO v_sources;

        PERFORM r12_accounting_assert_no_legacy_source(

            r."locationId",

            v_sources

        );

    -- ------------------------------------------------------
    -- NEGATIVE INVENTORY ADJUSTMENT
    -- ------------------------------------------------------

    ELSIF r."eventType" = 'INVENTORY_LOSS' THEN

        SELECT *

        INTO STRICT cost

        FROM "InventoryCostEvent"

        WHERE "id" = r."sourceId"

          AND "locationId" = r."locationId"

          AND "type"::TEXT = 'NEGATIVE_ADJUSTMENT';

        v_sources := ARRAY[

            cost."id"::TEXT,

            cost."movementId"::TEXT,

            lower(cost."referenceId")

        ];

        PERFORM r12_accounting_assert_no_legacy_source(

            r."locationId",

            v_sources

        );

    -- ------------------------------------------------------
    -- PETTY CASH VARIANCE: JOURNAL + CASH BALANCE ATOMICALLY
    -- ------------------------------------------------------

    ELSIF r."eventType" = 'PETTY_CASH_VARIANCE' THEN

        IF EXISTS (

            SELECT 1

            FROM "R12PettyCashCount" c

            WHERE c."id" = r."sourceId"

              AND c."createdAt" < r."cutoverAt"

        ) THEN

            RAISE EXCEPTION
                'Historical cash count requires separate accounting treatment';

        END IF;

        IF EXISTS (

            SELECT 1

            FROM "R12AccountingPostedEvent" p

            WHERE p."locationId" = r."locationId"

              AND p."eventType" IN (

                  'PETTY_CASH_FUNDING',

                  'PETTY_CASH_RETURN',

                  'OPERATING_EXPENSE',

                  'EXPENSE_RECOVERY',

                  'PETTY_CASH_VARIANCE'

              )

              AND p."accountMap" ? 'PETTY_CASH'

              AND p."accountMap" ->> 'PETTY_CASH'

                  IS DISTINCT FROM

                  r."accountMap" ->> 'PETTY_CASH'

        ) THEN

            RAISE EXCEPTION
                'Petty cash account differs from previous authoritative accounting';

        END IF;

        v_account := r."accountMap" ->> 'PETTY_CASH';

        SELECT COALESCE(SUM(

            l."debit" - l."credit"

        ),0)

        INTO v_before

        FROM "FinanceJournal" j

        JOIN "FinanceJournalLine" l

            ON l."journalId" = j."id"

        WHERE j."locationId" = r."locationId"

          AND j."status"::TEXT = 'POSTED'

          AND j."id" <> NEW."journalId"

          AND l."accountCode" = v_account;

        IF v_before <>

           r12_petty_cash_balance(r."locationId")

        THEN

            RAISE EXCEPTION
                'Reconcile recorded petty cash and general ledger before monetary variance adjustment';

        END IF;

        INSERT INTO "R12PettyCashAdjustment"(

            "countId",

            "reviewId",

            "journalId",

            "locationId",

            "amount",

            "previousBalance",

            "newBalance",

            "postedById"

        )

        SELECT

            c."id",

            r."id",

            NEW."journalId",

            c."locationId",

            c."variance",

            c."expectedBalance",

            c."actualBalance",

            NEW."decidedById"

        FROM "R12PettyCashCount" c

        WHERE c."id" = r."sourceId";

        SELECT COALESCE(SUM(

            l."debit" - l."credit"

        ),0)

        INTO v_amount

        FROM "FinanceJournalLine" l

        WHERE l."journalId" = NEW."journalId"

          AND l."accountCode" = v_account;

        IF v_amount IS DISTINCT FROM (

            SELECT "amount"

            FROM "R12PettyCashAdjustment"

            WHERE "countId" = r."sourceId"

        ) THEN

            RAISE EXCEPTION
                'Cash adjustment and general ledger journal mismatch';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

-- PostgreSQL executes triggers of the same kind in
-- alphabetical order. This trigger follows the existing
-- r12_accounting_create_journal_trigger.
-- Any rejection rolls back both journal and source adjustment.

CREATE TRIGGER r12_accounting_zz_additional_posting_guard

AFTER INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_accounting_additional_posting_guard();

CREATE VIEW "R12AccountingExecutionStatus" AS

SELECT

    e."eventType",

    e."sourceId",

    e."locationId",

    CASE

        WHEN p."journalId" IS NOT NULL

        THEN 'POSTED'

        WHEN EXISTS (

            SELECT 1

            FROM "R12AccountingReviewRegister" r

            WHERE r."eventType" = e."eventType"

              AND r."sourceId" = e."sourceId"

              AND r."locationId" = e."locationId"

              AND r."status" = 'PENDING'

        )

        THEN 'PENDING_REVIEW'

        ELSE 'NOT_PREPARED'

    END AS "postingStatus",

    p."journalId",

    p."postedAt"

FROM "R12AccountingEventRegister" e

LEFT JOIN "R12AccountingPostedEvent" p

    ON p."eventType" = e."eventType"

    AND p."sourceId" = e."sourceId"

    AND p."locationId" = e."locationId";

COMMIT;
