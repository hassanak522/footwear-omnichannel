BEGIN;

CREATE VIEW "R12RetailTenderAccountingEvidence" AS

SELECT

    t."saleId",

    t."type"::TEXT AS "tenderType",

    SUM(t."amount") AS "amount",

    BOOL_AND(

        t."amount" >= 0

        AND (

            t."type"::TEXT IN (
                'CASH',
                'EXCHANGE_CREDIT'
            )

            OR length(
                trim(COALESCE(t."reference",''))
            ) >= 3

        )

    ) AS "validEvidence"

FROM "PosSaleTender" t

GROUP BY

    t."saleId",

    t."type";

CREATE VIEW "R12RetailRevenueAccountingEvidence" AS

SELECT

    s."id" AS "saleId",

    s."locationId",

    s."cashierId",

    s."soldAt",

    s."localSaleId",

    s."total",

    COALESCE(t."tenderTotal",0) AS "tenderTotal",

    COALESCE(t."exchangeCredit",0) AS "exchangeCredit",

    CASE

        WHEN s."total" <= 0

        THEN 'ZERO_OR_INVALID_SALE_VALUE'

        WHEN COALESCE(l."lineCount",0) = 0

          OR l."validLines" IS DISTINCT FROM true

          OR l."netTotal" <> s."total"

        THEN 'RETAIL_LINE_VALUE_REVIEW_REQUIRED'

        WHEN COALESCE(t."tenderCount",0) = 0

          OR t."validTenders" IS DISTINCT FROM true

          OR t."tenderTotal" <> s."total"

        THEN 'RETAIL_TENDER_RECONCILIATION_REQUIRED'

        WHEN COALESCE(t."exchangeCredit",0) > 0

          AND NOT EXISTS (

              SELECT 1

              FROM "PosExchange" x

              JOIN "PosReturn" r

                  ON r."id" = x."returnId"

              WHERE x."replacementSaleId" = s."id"

                AND r."locationId" = s."locationId"

                AND r."status"::TEXT = 'APPROVED'

          )

        THEN 'EXCHANGE_LIABILITY_LINK_REQUIRED'

        ELSE 'EVIDENCE_PRESENT'

    END::TEXT AS "evidenceState"

FROM "PosSale" s

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "lineCount",

        BOOL_AND(

            l."quantity" > 0

            AND l."unitPrice" >= 0

            AND COALESCE(

                d."netAmount",

                c."netAmount",

                l."quantity" * l."unitPrice"

            ) >= 0

        ) AS "validLines",

        SUM(

            COALESCE(

                d."netAmount",

                c."netAmount",

                l."quantity" * l."unitPrice"

            )

        ) AS "netTotal"

    FROM "PosSaleLine" l

    LEFT JOIN "PosManualDiscountAllocation" d

        ON d."saleLineId" = l."id"

    LEFT JOIN "PosClearanceAllocation" c

        ON c."saleLineId" = l."id"

    WHERE l."saleId" = s."id"

) l ON TRUE

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "tenderCount",

        SUM(t."amount") AS "tenderTotal",

        BOOL_AND(t."validEvidence") AS "validTenders",

        SUM(t."amount") FILTER (

            WHERE t."tenderType" = 'EXCHANGE_CREDIT'

        ) AS "exchangeCredit"

    FROM "R12RetailTenderAccountingEvidence" t

    WHERE t."saleId" = s."id"

) t ON TRUE

WHERE s."status"::TEXT = 'ACCEPTED';

CREATE VIEW "R12RetailReturnAccountingEvidence" AS

SELECT

    r."id" AS "returnId",

    r."saleId",

    r."locationId",

    r."approvedById",

    r."createdAt",

    s."localSaleId",

    COALESCE(l."refundTotal",0) AS "refundTotal",

    COALESCE(p."paidRefunds",0) AS "paidRefunds",

    COALESCE(x."appliedExchangeCredit",0)
        AS "appliedExchangeCredit",

    COALESCE(l."refundTotal",0)

        - COALESCE(p."paidRefunds",0)

        - COALESCE(x."appliedExchangeCredit",0)

        AS "remainingRefundLiability",

    CASE

        WHEN s."status"::TEXT <> 'ACCEPTED'

          OR s."locationId" <> r."locationId"

          OR r."createdAt" < s."soldAt"

        THEN 'ORIGINAL_SALE_REVIEW_REQUIRED'

        WHEN COALESCE(l."lineCount",0) = 0

          OR l."validLines" IS DISTINCT FROM true

          OR COALESCE(l."refundTotal",0) <= 0

        THEN 'RETURN_VALUE_REVIEW_REQUIRED'

        WHEN COALESCE(p."paidRefunds",0)

             + COALESCE(x."appliedExchangeCredit",0)

             > l."refundTotal"

        THEN 'REFUND_ENTITLEMENT_EXCEEDED'

        WHEN COALESCE(p."validRefunds",true) = false

        THEN 'REFUND_PAYMENT_EVIDENCE_REVIEW_REQUIRED'

        WHEN EXISTS (

            SELECT 1

            FROM "PosExchange" exchange

            JOIN "PosSale" replacement

                ON replacement."id" =
                   exchange."replacementSaleId"

            WHERE exchange."returnId" = r."id"

              AND (

                  replacement."status"::TEXT <> 'ACCEPTED'

                  OR replacement."locationId" <>
                     r."locationId"

              )

        )

        THEN 'EXCHANGE_RECONCILIATION_REQUIRED'

        ELSE 'EVIDENCE_PRESENT'

    END::TEXT AS "evidenceState"

FROM "PosReturn" r

JOIN "PosSale" s

    ON s."id" = r."saleId"

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "lineCount",

        SUM(l."refundAmount") AS "refundTotal",

        BOOL_AND(

            l."quantity" > 0

            AND l."refundAmount" >= 0

        ) AS "validLines"

    FROM "PosReturnLine" l

    WHERE l."returnId" = r."id"

) l ON TRUE

LEFT JOIN LATERAL (

    SELECT

        SUM(p."amount") AS "paidRefunds",

        BOOL_AND(

            p."amount" > 0

            AND p."method"::TEXT IN (
                'CASH','CARD','OTHER'
            )

            AND p."settledAt" >= r."createdAt"

            AND (

                p."method"::TEXT = 'CASH'

                OR length(
                    trim(COALESCE(p."reference",''))
                ) >= 3

            )

        ) AS "validRefunds"

    FROM "PosRefundSettlement" p

    WHERE p."returnId" = r."id"

) p ON TRUE

LEFT JOIN LATERAL (

    SELECT

        SUM(t."amount") AS "appliedExchangeCredit"

    FROM "PosExchange" e

    JOIN "PosSaleTender" t

        ON t."saleId" = e."replacementSaleId"

    WHERE e."returnId" = r."id"

      AND t."type"::TEXT = 'EXCHANGE_CREDIT'

) x ON TRUE

WHERE r."status"::TEXT = 'APPROVED';

-- ==========================================================
-- AUTHORITATIVE RETURN COST RESTORATION
-- ==========================================================

CREATE VIEW "R12RetailReturnCostAccountingEvidence" AS

SELECT

    r."id" AS "returnId",

    r."saleId",

    r."locationId",

    r."approvedById",

    r."createdAt",

    COUNT(l."id") AS "lineCount",

    COUNT(l."id") FILTER (

        WHERE a."id" IS NOT NULL

          AND a."quantity" = l."quantity"

          AND a."restoredCost" >= 0

          AND e."type"::TEXT = 'CUSTOMER_RETURN'

          AND e."quantityDelta" = a."quantity"

          AND e."valueDelta" = a."restoredCost"

          AND e."locationId" = r."locationId"

          AND e."variantId" = l."variantId"

          AND original."id" IS NOT NULL

          AND original."type"::TEXT = 'RETAIL_SALE'

          AND original."referenceId" = r."saleId"::TEXT

          AND original."locationId" = r."locationId"

          AND original."variantId" = l."variantId"

          AND entitlement."saleId" = r."saleId"

          AND entitlement."variantId" = l."variantId"

    ) AS "validCostLines",

    COALESCE(SUM(a."restoredCost"),0)
        AS "restoredCost",

    COALESCE(SUM(a."restoredCost") FILTER (

        WHERE l."quarantined" = true

    ),0) AS "quarantineCost"

FROM "PosReturn" r

JOIN "PosReturnLine" l

    ON l."returnId" = r."id"

LEFT JOIN "InventoryReturnCostAllocation" a

    ON a."returnLineId" = l."id"

LEFT JOIN "InventoryReturnCostEntitlement" entitlement

    ON entitlement."id" = a."entitlementId"

LEFT JOIN "InventoryCostEvent" original

    ON original."id" =
       entitlement."originalCostEventId"

LEFT JOIN "InventoryCostEvent" e

    ON e."id" = a."costEventId"

WHERE r."status"::TEXT = 'APPROVED'

GROUP BY

    r."id",

    r."saleId",

    r."locationId",

    r."approvedById",

    r."createdAt";

CREATE VIEW "R12TransferAccountingEvidence" AS

SELECT

    e."id" AS "costEventId",

    t."id" AS "transferId",

    t."transferNumber",

    t."sourceId" AS "sourceLocationId",

    t."destinationId" AS "destinationLocationId",

    e."locationId",

    e."variantId",

    e."actorId",

    e."createdAt",

    e."movementId",

    e."type"::TEXT AS "eventType",

    ABS(e."valueDelta") AS "amount",

    ABS(e."quantityDelta") AS "quantity",

    transit."id" AS "transitCostId",

    CASE

        WHEN e."actorId" IS NULL

          OR movement."id" IS NULL

          OR transit."id" IS NULL

          OR movement."locationId" <> e."locationId"

          OR movement."variantId" <> e."variantId"

          OR movement."quantityDelta" <> e."quantityDelta"

          OR movement."referenceType" <> 'STOCK_TRANSFER'

          OR movement."referenceId" <> t."id"::TEXT

          OR t."sourceId" = t."destinationId"

        THEN 'TRANSFER_EVIDENCE_REVIEW_REQUIRED'

        WHEN e."type"::TEXT = 'TRANSFER_DISPATCH'

          AND (

              e."locationId" <> t."sourceId"

              OR e."quantityDelta" >= 0

              OR e."valueDelta" > 0

              OR ABS(e."quantityDelta") <>
                 transit."dispatchedQty"

              OR ABS(e."valueDelta") <>
                 transit."dispatchedValue"

          )

        THEN 'TRANSFER_DISPATCH_VALUE_REVIEW_REQUIRED'

        WHEN e."type"::TEXT = 'TRANSFER_RECEIPT'

          AND (

              e."locationId" <> t."destinationId"

              OR e."quantityDelta" <= 0

              OR e."valueDelta" < 0

              OR e."quantityDelta" >
                 transit."receivedQty"

              OR e."valueDelta" >
                 transit."receivedValue"

          )

        THEN 'TRANSFER_RECEIPT_VALUE_REVIEW_REQUIRED'

        ELSE 'EVIDENCE_PRESENT'

    END::TEXT AS "evidenceState"

FROM "InventoryCostEvent" e

JOIN "StockTransfer" t

    ON t."id"::TEXT = e."referenceId"

LEFT JOIN "InventoryTransitCost" transit

    ON transit."transferId" = t."id"

    AND transit."variantId" = e."variantId"

    AND transit."sourceId" = t."sourceId"

    AND transit."destinationId" = t."destinationId"

LEFT JOIN "StockMovement" movement

    ON movement."id" = e."movementId"

WHERE e."type"::TEXT IN (

    'TRANSFER_DISPATCH',

    'TRANSFER_RECEIPT'

)

AND e."referenceType" = 'STOCK_TRANSFER';

CREATE VIEW "R12AccountingRetailTransferEvent" AS

-- RETAIL SALES REVENUE

SELECT

    'RETAIL_REVENUE'::TEXT AS "eventType",

    s."saleId" AS "sourceId",

    s."locationId",

    s."soldAt" AS "eventAt",

    s."cashierId" AS "actorId",

    s."localSaleId"::TEXT AS "reference",

    s."total"::NUMERIC AS "amount",

    0::NUMERIC AS "secondaryAmount",

    'RETAIL'::TEXT AS "channel",

    ''::TEXT AS "category",

    s."evidenceState"

FROM "R12RetailRevenueAccountingEvidence" s

UNION ALL

-- RETAIL RETURN FINANCIAL LIABILITY

SELECT

    'RETAIL_RETURN',

    r."returnId",

    r."locationId",

    r."createdAt",

    r."approvedById",

    r."returnId"::TEXT,

    r."refundTotal",

    0::NUMERIC,

    'RETAIL',

    '',

    r."evidenceState"

FROM "R12RetailReturnAccountingEvidence" r

UNION ALL

-- COMPLETED REFUND PAYMENT

SELECT

    'RETAIL_REFUND_PAYMENT',

    p."id",

    r."locationId",

    p."settledAt",

    p."settledById",

    COALESCE(p."reference",p."id"::TEXT),

    p."amount",

    0::NUMERIC,

    p."method"::TEXT,

    '',

    CASE

        WHEN r."evidenceState" <> 'EVIDENCE_PRESENT'

        THEN r."evidenceState"

        WHEN p."amount" <= 0

          OR p."method"::TEXT NOT IN (
              'CASH','CARD','OTHER'
          )

        THEN 'REFUND_PAYMENT_REVIEW_REQUIRED'

        ELSE 'EVIDENCE_PRESENT'

    END

FROM "PosRefundSettlement" p

JOIN "R12RetailReturnAccountingEvidence" r

    ON r."returnId" = p."returnId"

UNION ALL

-- RETURN INVENTORY COST RESTORATION

SELECT

    'RETAIL_RETURN_COST',

    r."returnId",

    r."locationId",

    r."createdAt",

    r."approvedById",

    r."returnId"::TEXT,

    r."restoredCost",

    r."quarantineCost",

    'RETAIL',

    '',

    CASE

        WHEN r."lineCount" > 0

          AND r."lineCount" = r."validCostLines"

          AND r."quarantineCost"

              BETWEEN 0 AND r."restoredCost"

        THEN 'EVIDENCE_PRESENT'

        ELSE 'RETURN_COST_REVIEW_REQUIRED'

    END

FROM "R12RetailReturnCostAccountingEvidence" r

UNION ALL

-- INVENTORY DISPATCH AND RECEIPT

SELECT

    e."eventType",

    e."costEventId",

    e."locationId",

    e."createdAt",

    e."actorId",

    e."transferNumber",

    e."amount",

    0::NUMERIC,

    'INVENTORY_TRANSFER',

    '',

    e."evidenceState"

FROM "R12TransferAccountingEvidence" e

WHERE e."actorId" IS NOT NULL

UNION ALL

-- CONFIRMED TRANSIT LOSS

SELECT

    'TRANSFER_LOSS',

    loss."id",

    loss."sourceId",

    loss."createdAt",

    loss."actorId",

    t."transferNumber",

    loss."lossValue",

    0::NUMERIC,

    'INVENTORY_TRANSFER',

    '',

    CASE

        WHEN loss."quantity" > 0

          AND loss."lossValue" > 0

          AND loss."transferId" = transit."transferId"

          AND loss."variantId" = transit."variantId"

          AND loss."sourceId" = transit."sourceId"

          AND loss."destinationId" =
              transit."destinationId"

          AND loss."quantity" <=

              transit."dispatchedQty" -
              transit."receivedQty"

          AND loss."lossValue" <=

              transit."dispatchedValue" -
              transit."receivedValue"

        THEN 'EVIDENCE_PRESENT'

        ELSE 'TRANSIT_LOSS_REVIEW_REQUIRED'

    END

FROM "InventoryTransitLoss" loss

JOIN "InventoryTransitCost" transit

    ON transit."id" = loss."transitCostId"

JOIN "StockTransfer" t

    ON t."id" = loss."transferId";

CREATE VIEW "R12AccountingRetailTransferLine" AS

WITH eligible AS (

    SELECT *

    FROM "R12AccountingRetailTransferEvent"

    WHERE "evidenceState" = 'EVIDENCE_PRESENT'

      AND ROUND("amount",2) > 0

      AND "secondaryAmount"

          BETWEEN 0 AND "amount"

)

-- Individual recorded retail tender amounts.

SELECT

    e."eventType",

    e."sourceId",

    e."locationId",

    e."eventAt",

    CASE t."tenderType"

        WHEN 'CASH' THEN 1

        WHEN 'CARD' THEN 2

        WHEN 'OTHER' THEN 3

        WHEN 'EXCHANGE_CREDIT' THEN 4

    END AS "lineNumber",

    CASE t."tenderType"

        WHEN 'CASH' THEN 'RETAIL_CASH'

        WHEN 'CARD' THEN 'RETAIL_CARD_CLEARING'

        WHEN 'OTHER' THEN 'RETAIL_OTHER_CLEARING'

        WHEN 'EXCHANGE_CREDIT'
            THEN 'RETAIL_REFUND_LIABILITY'

    END::TEXT AS "accountRole",

    ROUND(t."amount",2) AS "debit",

    0::NUMERIC AS "credit"

FROM eligible e

JOIN "R12RetailTenderAccountingEvidence" t

    ON t."saleId" = e."sourceId"

WHERE e."eventType" = 'RETAIL_REVENUE'

  AND t."amount" > 0

UNION ALL

-- Retail sales recognition.

SELECT

    e."eventType",

    e."sourceId",

    e."locationId",

    e."eventAt",

    5,

    'RETAIL_SALES',

    0::NUMERIC,

    ROUND(e."amount",2)

FROM eligible e

WHERE e."eventType" = 'RETAIL_REVENUE'

UNION ALL

-- Other balanced retail and transfer events.

SELECT

    e."eventType",

    e."sourceId",

    e."locationId",

    e."eventAt",

    l."lineNumber",

    l."accountRole",

    l."debit",

    l."credit"

FROM eligible e

CROSS JOIN LATERAL (

    VALUES

    (

        1,

        CASE e."eventType"

            WHEN 'RETAIL_RETURN'

                THEN 'SALES_RETURNS'

            WHEN 'RETAIL_REFUND_PAYMENT'

                THEN 'RETAIL_REFUND_LIABILITY'

            WHEN 'RETAIL_RETURN_COST'

                THEN 'RESALABLE_INVENTORY'

            WHEN 'TRANSFER_DISPATCH'

                THEN 'INVENTORY_IN_TRANSIT'

            WHEN 'TRANSFER_RECEIPT'

                THEN 'INVENTORY'

            WHEN 'TRANSFER_LOSS'

                THEN 'INVENTORY_LOSS_EXPENSE'

        END,

        CASE

            WHEN e."eventType" = 'RETAIL_RETURN_COST'

            THEN ROUND(e."amount",2) -
                 ROUND(e."secondaryAmount",2)

            ELSE ROUND(e."amount",2)

        END,

        0::NUMERIC

    ),

    (

        2,

        CASE e."eventType"

            WHEN 'RETAIL_RETURN'

                THEN 'RETAIL_REFUND_LIABILITY'

            WHEN 'RETAIL_REFUND_PAYMENT'

                THEN CASE e."channel"

                    WHEN 'CASH'

                        THEN 'RETAIL_CASH'

                    WHEN 'CARD'

                        THEN 'RETAIL_CARD_CLEARING'

                    WHEN 'OTHER'

                        THEN 'RETAIL_OTHER_CLEARING'

                END

            WHEN 'RETAIL_RETURN_COST'

                THEN 'COST_OF_GOODS_SOLD'

            WHEN 'TRANSFER_DISPATCH'

                THEN 'INVENTORY'

            WHEN 'TRANSFER_RECEIPT'

                THEN 'INVENTORY_IN_TRANSIT'

            WHEN 'TRANSFER_LOSS'

                THEN 'INVENTORY_IN_TRANSIT'

        END,

        0::NUMERIC,

        ROUND(e."amount",2)

    ),

    (

        3,

        CASE

            WHEN e."eventType" = 'RETAIL_RETURN_COST'

            THEN 'QUARANTINED_INVENTORY'

            ELSE NULL

        END,

        CASE

            WHEN e."eventType" = 'RETAIL_RETURN_COST'

            THEN ROUND(e."secondaryAmount",2)

            ELSE 0::NUMERIC

        END,

        0::NUMERIC

    )

) l("lineNumber","accountRole","debit","credit")

WHERE e."eventType" <> 'RETAIL_REVENUE'

  AND l."accountRole" IS NOT NULL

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

SELECT * FROM "R12AccountingAdditionalEvent"

UNION ALL

SELECT * FROM "R12AccountingRetailTransferEvent";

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

SELECT * FROM "R12AccountingAdditionalLine"

UNION ALL

SELECT * FROM "R12AccountingRetailTransferLine";

ALTER TABLE "R12AccountingPostingReview"

DROP CONSTRAINT "R12AccountingPostingReview_eventType_check";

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

        'PETTY_CASH_VARIANCE',

        'RETAIL_REVENUE',

        'RETAIL_RETURN',

        'RETAIL_REFUND_PAYMENT',

        'RETAIL_RETURN_COST',

        'TRANSFER_DISPATCH',

        'TRANSFER_RECEIPT',

        'TRANSFER_LOSS'

    )

);

-- ==========================================================
-- ORIGINAL RETAIL EVENT DEPENDENCY
-- ==========================================================

CREATE FUNCTION r12_accounting_require_retail_event(

    p_type TEXT,

    p_source UUID,

    p_location UUID

)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE

    v_map JSONB;

BEGIN

    SELECT p."accountMap"

    INTO STRICT v_map

    FROM "R12AccountingPostedEvent" p

    WHERE p."eventType" = p_type

      AND p."sourceId" = p_source

      AND p."locationId" = p_location;

    RETURN v_map;

EXCEPTION

    WHEN NO_DATA_FOUND THEN

        RAISE EXCEPTION
            'Required original retail accounting event has not been posted';

END;
$$;

-- ==========================================================
-- ACCOUNT CONSISTENCY
-- ==========================================================

CREATE FUNCTION r12_accounting_assert_role_consistency(

    p_location UUID,

    p_role TEXT,

    p_code TEXT

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF EXISTS (

        SELECT 1

        FROM "R12AccountingPostedEvent" p

        WHERE p."locationId" = p_location

          AND p."accountMap" ? p_role

          AND p."accountMap" ->> p_role

              IS DISTINCT FROM p_code

    ) THEN

        RAISE EXCEPTION
            'Account mapping differs from previously posted accounting role: %',
            p_role;

    END IF;

END;
$$;

CREATE FUNCTION r12_accounting_retail_posting_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    r "R12AccountingPostingReview"%ROWTYPE;

    return_row RECORD;

    refund_row RECORD;

    sale_row RECORD;

    v_sale UUID;

    v_return UUID;

    v_map JSONB;

    v_sources TEXT[];

    v_role RECORD;

    v_refunded NUMERIC;

    v_exchange NUMERIC;

    v_return_value NUMERIC;

BEGIN

    IF NEW."decision" <> 'POSTED' THEN

        RETURN NEW;

    END IF;

    SELECT *

    INTO STRICT r

    FROM "R12AccountingPostingReview"

    WHERE "id" = NEW."reviewId";

    IF r."eventType" NOT IN (

        'RETAIL_REVENUE',

        'RETAIL_RETURN',

        'RETAIL_REFUND_PAYMENT',

        'RETAIL_RETURN_COST'

    ) THEN

        RETURN NEW;

    END IF;

    FOR v_role IN

        SELECT *

        FROM jsonb_each_text(r."accountMap")

    LOOP

        PERFORM r12_accounting_assert_role_consistency(

            r."locationId",

            v_role.key,

            v_role.value

        );

    END LOOP;

    -- Determine the original commercial relationship.

    IF r."eventType" = 'RETAIL_REVENUE' THEN

        SELECT *

        INTO STRICT sale_row

        FROM "R12RetailRevenueAccountingEvidence"

        WHERE "saleId" = r."sourceId";

        v_sale := sale_row."saleId";

        SELECT x."returnId"

        INTO v_return

        FROM "PosExchange" x

        WHERE x."replacementSaleId" = v_sale;

        IF sale_row."exchangeCredit" > 0 THEN

            IF v_return IS NULL THEN

                RAISE EXCEPTION
                    'Replacement sale lacks original refund liability';

            END IF;

            SELECT *

            INTO STRICT return_row

            FROM "R12RetailReturnAccountingEvidence"

            WHERE "returnId" = v_return

              AND "locationId" = r."locationId"

              AND "evidenceState" = 'EVIDENCE_PRESENT';

            v_map := r12_accounting_require_retail_event(

                'RETAIL_RETURN',

                v_return,

                r."locationId"

            );

            IF v_map ->> 'RETAIL_REFUND_LIABILITY'

                IS DISTINCT FROM

                r."accountMap" ->>
                    'RETAIL_REFUND_LIABILITY'

            THEN

                RAISE EXCEPTION
                    'Exchange liability account mismatch';

            END IF;

        END IF;

    ELSIF r."eventType" = 'RETAIL_REFUND_PAYMENT' THEN

        SELECT *

        INTO STRICT refund_row

        FROM "PosRefundSettlement"

        WHERE "id" = r."sourceId";

        v_return := refund_row."returnId";

        SELECT *

        INTO STRICT return_row

        FROM "R12RetailReturnAccountingEvidence"

        WHERE "returnId" = v_return

          AND "locationId" = r."locationId"

          AND "evidenceState" = 'EVIDENCE_PRESENT';

        v_sale := return_row."saleId";

        v_map := r12_accounting_require_retail_event(

            'RETAIL_RETURN',

            v_return,

            r."locationId"

        );

        IF v_map ->> 'RETAIL_REFUND_LIABILITY'

            IS DISTINCT FROM

            r."accountMap" ->> 'RETAIL_REFUND_LIABILITY'

        THEN

            RAISE EXCEPTION
                'Refund liability account mismatch';

        END IF;

        IF refund_row."method"::TEXT <> 'CASH'

           AND position(

               lower(trim(
                   COALESCE(refund_row."reference",'')
               ))

               IN lower(NEW."note")

           ) = 0

        THEN

            RAISE EXCEPTION
                'Approval must reference actual refund payment evidence';

        END IF;

    ELSE

        v_return := r."sourceId";

        SELECT *

        INTO STRICT return_row

        FROM "R12RetailReturnAccountingEvidence"

        WHERE "returnId" = v_return

          AND "locationId" = r."locationId";

        v_sale := return_row."saleId";

        IF r."eventType" = 'RETAIL_RETURN' THEN

            PERFORM r12_accounting_require_retail_event(

                'RETAIL_REVENUE',

                v_sale,

                r."locationId"

            );

            IF EXISTS (

                SELECT 1

                FROM "PosReturnLine" current_line

                WHERE current_line."returnId" = v_return

                  AND (

                      SELECT COALESCE(SUM(l."quantity"),0)

                      FROM "PosReturnLine" l

                      JOIN "PosReturn" original_return

                          ON original_return."id" =
                             l."returnId"

                      WHERE original_return."saleId" =
                            v_sale

                        AND l."variantId" =
                            current_line."variantId"

                  ) > (

                      SELECT COALESCE(SUM(l."quantity"),0)

                      FROM "PosSaleLine" l

                      WHERE l."saleId" = v_sale

                        AND l."variantId" =
                            current_line."variantId"

                  )

            ) THEN

                RAISE EXCEPTION
                    'Returned quantity exceeds original sale entitlement';

            END IF;

            IF (

                SELECT COALESCE(SUM(l."refundAmount"),0)

                FROM "PosReturnLine" l

                JOIN "PosReturn" original_return

                    ON original_return."id" = l."returnId"

                WHERE original_return."saleId" = v_sale

            ) > (

                SELECT "total"

                FROM "PosSale"

                WHERE "id" = v_sale

            ) THEN

                RAISE EXCEPTION
                    'Return liabilities exceed original retail revenue';

            END IF;

        ELSE

            v_map := r12_accounting_require_retail_event(

                'RETAIL_COGS',

                v_sale,

                r."locationId"

            );

            IF v_map ->> 'COST_OF_GOODS_SOLD'

                IS DISTINCT FROM

                r."accountMap" ->> 'COST_OF_GOODS_SOLD'

            THEN

                RAISE EXCEPTION
                    'Return COGS account differs from original recognition';

            END IF;

        END IF;

    END IF;

    -- Detect original financial correction or legacy
    -- accounting sources associated with this operation.

    SELECT ARRAY(

        SELECT DISTINCT source_id

        FROM (

            SELECT v_sale::TEXT AS source_id

            UNION ALL

            SELECT v_return::TEXT

            UNION ALL

            SELECT r."sourceId"::TEXT

            UNION ALL

            SELECT p."id"::TEXT

            FROM "PosRefundSettlement" p

            WHERE p."returnId" = v_return

            UNION ALL

            SELECT a."id"::TEXT

            FROM "PosRefundAttempt" a

            WHERE a."returnId" = v_return

            UNION ALL

            SELECT a."id"::TEXT

            FROM "PosExchangeAttempt" a

            WHERE a."originalSaleId" = v_sale

            UNION ALL

            SELECT x."id"::TEXT

            FROM "PosExchange" x

            WHERE x."returnId" = v_return

               OR x."replacementSaleId" = v_sale

            UNION ALL

            SELECT correction."id"::TEXT

            FROM "PosFinancialCorrection" correction

            WHERE correction."refundAttemptId" IN (

                SELECT a."id"

                FROM "PosRefundAttempt" a

                WHERE a."returnId" = v_return

            )

            OR correction."exchangeAttemptId" IN (

                SELECT a."id"

                FROM "PosExchangeAttempt" a

                WHERE a."originalSaleId" = v_sale

            )

        ) sources

        WHERE source_id IS NOT NULL

    ) INTO v_sources;

    PERFORM r12_accounting_assert_no_legacy_source(

        r."locationId",

        v_sources

    );

    IF EXISTS (

        SELECT 1

        FROM "PosFinancialCorrection" correction

        WHERE (

            correction."refundAttemptId" IN (

                SELECT a."id"

                FROM "PosRefundAttempt" a

                WHERE a."returnId" = v_return

            )

            OR correction."exchangeAttemptId" IN (

                SELECT a."id"

                FROM "PosExchangeAttempt" a

                WHERE a."originalSaleId" = v_sale

            )

        )

        AND correction."status" <> 'REJECTED'

    ) THEN

        RAISE EXCEPTION
            'Existing POS financial correction requires dedicated reconciliation';

    END IF;

    -- Reconcile actual posted refund and exchange utilization
    -- with the original return liability.

    IF v_return IS NOT NULL THEN

        SELECT COALESCE(SUM(p."amount"),0)

        INTO v_refunded

        FROM "PosRefundSettlement" p

        JOIN "R12AccountingPostedEvent" j

            ON j."eventType" = 'RETAIL_REFUND_PAYMENT'

            AND j."sourceId" = p."id"

            AND j."locationId" = r."locationId"

        WHERE p."returnId" = v_return;

        SELECT COALESCE(SUM(t."amount"),0)

        INTO v_exchange

        FROM "PosExchange" x

        JOIN "PosSaleTender" t

            ON t."saleId" = x."replacementSaleId"

        JOIN "R12AccountingPostedEvent" j

            ON j."eventType" = 'RETAIL_REVENUE'

            AND j."sourceId" = x."replacementSaleId"

            AND j."locationId" = r."locationId"

        WHERE x."returnId" = v_return

          AND t."type"::TEXT = 'EXCHANGE_CREDIT';

        SELECT "refundTotal"

        INTO STRICT v_return_value

        FROM "R12RetailReturnAccountingEvidence"

        WHERE "returnId" = v_return;

        IF v_refunded + v_exchange > v_return_value THEN

            RAISE EXCEPTION
                'Posted refund or exchange utilization exceeds return liability';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_accounting_zzz_retail_posting_guard

AFTER INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_accounting_retail_posting_guard();

CREATE FUNCTION r12_accounting_transfer_posting_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    r "R12AccountingPostingReview"%ROWTYPE;

    transfer_row RECORD;

    transit RECORD;

    v_transfer UUID;

    v_variant UUID;

    v_sources TEXT[];

    v_dispatch NUMERIC;

    v_received NUMERIC;

    v_loss NUMERIC;

    v_transit_account TEXT;

    v_account TEXT;

    v_dispatch_count INTEGER;

BEGIN

    IF NEW."decision" <> 'POSTED' THEN

        RETURN NEW;

    END IF;

    SELECT *

    INTO STRICT r

    FROM "R12AccountingPostingReview"

    WHERE "id" = NEW."reviewId";

    IF r."eventType" NOT IN (

        'TRANSFER_DISPATCH',

        'TRANSFER_RECEIPT',

        'TRANSFER_LOSS'

    ) THEN

        RETURN NEW;

    END IF;

    IF r."eventType" = 'TRANSFER_LOSS' THEN

        SELECT

            "transferId",

            "variantId"

        INTO STRICT

            v_transfer,

            v_variant

        FROM "InventoryTransitLoss"

        WHERE "id" = r."sourceId";

    ELSE

        SELECT

            "transferId",

            "variantId"

        INTO STRICT

            v_transfer,

            v_variant

        FROM "R12TransferAccountingEvidence"

        WHERE "costEventId" = r."sourceId";

    END IF;

    SELECT *

    INTO STRICT transfer_row

    FROM "StockTransfer"

    WHERE "id" = v_transfer;

    SELECT *

    INTO STRICT transit

    FROM "InventoryTransitCost"

    WHERE "transferId" = v_transfer

      AND "variantId" = v_variant;

    v_account := r."accountMap" ->>
        'INVENTORY_IN_TRANSIT';

    IF v_account IS NULL THEN

        RAISE EXCEPTION
            'Approved inventory-in-transit account required';

    END IF;

    SELECT ARRAY(

        SELECT DISTINCT source_id

        FROM (

            SELECT v_transfer::TEXT AS source_id

            UNION ALL

            SELECT transit."id"::TEXT

            UNION ALL

            SELECT e."id"::TEXT

            FROM "InventoryCostEvent" e

            WHERE e."referenceType" = 'STOCK_TRANSFER'

              AND e."referenceId" = v_transfer::TEXT

              AND e."variantId" = v_variant

            UNION ALL

            SELECT e."movementId"::TEXT

            FROM "InventoryCostEvent" e

            WHERE e."referenceType" = 'STOCK_TRANSFER'

              AND e."referenceId" = v_transfer::TEXT

              AND e."variantId" = v_variant

            UNION ALL

            SELECT loss."id"::TEXT

            FROM "InventoryTransitLoss" loss

            WHERE loss."transitCostId" = transit."id"

        ) sources

        WHERE source_id IS NOT NULL

    ) INTO v_sources;

    PERFORM r12_accounting_assert_no_legacy_source(

        transfer_row."sourceId",

        v_sources

    );

    PERFORM r12_accounting_assert_no_legacy_source(

        transfer_row."destinationId",

        v_sources

    );

    SELECT

        COUNT(*),

        COALESCE(SUM(l."debit" - l."credit"),0),

        MIN(p."accountMap" ->> 'INVENTORY_IN_TRANSIT')

    INTO

        v_dispatch_count,

        v_dispatch,

        v_transit_account

    FROM "R12TransferAccountingEvidence" e

    JOIN "R12AccountingPostedEvent" p

        ON p."eventType" = 'TRANSFER_DISPATCH'

        AND p."sourceId" = e."costEventId"

        AND p."locationId" = e."locationId"

    JOIN "FinanceJournalLine" l

        ON l."journalId" = p."journalId"

        AND l."accountCode" =

            p."accountMap" ->> 'INVENTORY_IN_TRANSIT'

    WHERE e."transferId" = v_transfer

      AND e."variantId" = v_variant;

    IF v_dispatch_count <> 1

       OR v_dispatch <> ROUND(transit."dispatchedValue",2)

       OR v_transit_account IS DISTINCT FROM v_account

    THEN

        RAISE EXCEPTION
            'Original dispatch journal or shared transit account does not reconcile';

    END IF;

    SELECT COALESCE(SUM(l."credit" - l."debit"),0)

    INTO v_received

    FROM "R12TransferAccountingEvidence" e

    JOIN "R12AccountingPostedEvent" p

        ON p."eventType" = 'TRANSFER_RECEIPT'

        AND p."sourceId" = e."costEventId"

        AND p."locationId" = e."locationId"

    JOIN "FinanceJournalLine" l

        ON l."journalId" = p."journalId"

        AND l."accountCode" = v_account

    WHERE e."transferId" = v_transfer

      AND e."variantId" = v_variant;

    SELECT COALESCE(SUM(l."credit" - l."debit"),0)

    INTO v_loss

    FROM "InventoryTransitLoss" loss

    JOIN "R12AccountingPostedEvent" p

        ON p."eventType" = 'TRANSFER_LOSS'

        AND p."sourceId" = loss."id"

        AND p."locationId" = loss."sourceId"

    JOIN "FinanceJournalLine" l

        ON l."journalId" = p."journalId"

        AND l."accountCode" = v_account

    WHERE loss."transitCostId" = transit."id";

    IF v_received < 0

       OR v_loss < 0

       OR v_received + v_loss > v_dispatch

    THEN

        RAISE EXCEPTION
            'Posted inventory transit settlement exceeds dispatched value';

    END IF;

    PERFORM r12_accounting_assert_role_consistency(

        r."locationId",

        'INVENTORY_IN_TRANSIT',

        v_account

    );

    IF r."accountMap" ? 'INVENTORY' THEN

        PERFORM r12_accounting_assert_role_consistency(

            r."locationId",

            'INVENTORY',

            r."accountMap" ->> 'INVENTORY'

        );

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_accounting_zzzz_transfer_posting_guard

AFTER INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_accounting_transfer_posting_guard();

CREATE VIEW "R12AccountingUnresolvedEvidence" AS

-- Supplier invoices which cannot yet clear GRNI.

SELECT

    'SUPPLIER_INVOICE'::TEXT AS "sourceType",

    i."invoiceId" AS "sourceId",

    i."locationId",

    i."invoiceNumber"::TEXT AS "reference",

    i."invoiceTotal"::NUMERIC AS "amount",

    i."invoiceDate" AS "eventAt",

    i."evidenceState"::TEXT AS "exception"

FROM "R12AccountingSupplierInvoiceEvidence" i

WHERE i."evidenceState" <> 'EVIDENCE_PRESENT'

UNION ALL

-- Supplier claims are not automatically credit notes.

SELECT

    'SUPPLIER_CLAIM',

    c."id",

    po."warehouseId",

    c."claimNumber",

    c."claimedAmount",

    c."createdAt",

    'SUPPLIER_CREDIT_OR_RETURN_ALLOCATION_REQUIRED'

FROM "ProcurementSupplierClaim" c

JOIN "PurchaseOrder" po

    ON po."id" = c."orderId"

WHERE c."status"::TEXT NOT IN (

    'REJECTED',

    'CANCELLED'

)

UNION ALL

-- Capitalized landed costs are not necessarily
-- independently recognized supplier liabilities.

SELECT

    'LANDED_COST_DOCUMENT',

    c."id",

    po."warehouseId",

    c."documentRef",

    c."amount",

    c."createdAt",

    'LANDED_COST_PAYABLE_CLEARANCE_REQUIRED'

FROM "ProcurementLandedCost" c

JOIN "ProcurementGoodsReceipt" r

    ON r."id" = c."receiptId"

JOIN "PurchaseOrder" po

    ON po."id" = r."orderId"

WHERE r."status"::TEXT = 'POSTED'

UNION ALL

-- Opening inventory and valuation changes require
-- finance-approved opening and valuation policies.

SELECT

    'INVENTORY_VALUATION',

    e."id",

    e."locationId",

    e."requestId",

    ABS(e."valueDelta"),

    e."createdAt",

    CASE e."type"::TEXT

        WHEN 'OPENING'

            THEN 'OPENING_BALANCE_RECONCILIATION_REQUIRED'

        WHEN 'REVALUATION'

            THEN 'VALUATION_ACCOUNTING_POLICY_REQUIRED'

        WHEN 'POSITIVE_ADJUSTMENT'

            THEN 'INVENTORY_GAIN_CLASSIFICATION_REQUIRED'

        WHEN 'SUPPLIER_RETURN'

            THEN 'SUPPLIER_RETURN_FINANCIAL_ALLOCATION_REQUIRED'

    END

FROM "InventoryCostEvent" e

WHERE e."type"::TEXT IN (

    'OPENING',

    'REVALUATION',

    'POSITIVE_ADJUSTMENT',

    'SUPPLIER_RETURN'

);

COMMIT;