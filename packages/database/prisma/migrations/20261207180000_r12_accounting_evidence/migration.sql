BEGIN;

CREATE VIEW "R12AccountingEventRegister" AS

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

FROM "R12ExpenseReversalRegister" r;

CREATE VIEW "R12AccountingProposedLine" AS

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

  AND (x."debit" > 0 OR x."credit" > 0);

CREATE VIEW "R12AccountingReadiness" AS

WITH line_summary AS (

    SELECT

        "eventType",

        "sourceId",

        "locationId",

        SUM("debit") AS "totalDebit",

        SUM("credit") AS "totalCredit",

        COUNT(*) AS "lineCount",

        jsonb_agg(

            jsonb_build_object(

                'accountRole',"accountRole",

                'debit',"debit"::TEXT,

                'credit',"credit"::TEXT,

                'lineNumber',"lineNumber"

            )

            ORDER BY "lineNumber"

        ) AS "proposedLines"

    FROM "R12AccountingProposedLine"

    GROUP BY

        "eventType",

        "sourceId",

        "locationId"

)

SELECT

    e.*,

    COALESCE(s."totalDebit",0) AS "totalDebit",

    COALESCE(s."totalCredit",0) AS "totalCredit",

    COALESCE(s."lineCount",0) AS "lineCount",

    COALESCE(s."proposedLines",'[]'::JSONB)

        AS "proposedLines",

    EXISTS (

        SELECT 1

        FROM "FinancePeriodLock" p

        WHERE p."locationId" = e."locationId"

          AND p."periodStart" <= e."eventAt"

          AND p."periodEnd" >= e."eventAt"

    ) AS "periodLocked",

    j."candidateJournalCount",

    j."candidateJournals",

    b."candidateBatchCount",

    b."candidateBatches",

    CASE

        WHEN e."evidenceState" <> 'EVIDENCE_PRESENT'

        THEN e."evidenceState"

        WHEN e."amount" < 0

          OR e."secondaryAmount" < 0

          OR e."secondaryAmount" > e."amount"

        THEN 'INVALID_EVENT_AMOUNT'

        WHEN ROUND(e."amount",2) = 0

        THEN 'ZERO_VALUE_REVIEW'

        WHEN COALESCE(s."lineCount",0) < 2

          OR COALESCE(s."totalDebit",0)

             <> COALESCE(s."totalCredit",0)

          OR COALESCE(s."totalDebit",0)

             <> ROUND(e."amount",2)

        THEN 'UNBALANCED_PROPOSAL'

        WHEN j."candidateJournalCount" > 0

          OR b."candidateBatchCount" > 0

        THEN 'EXISTING_POSTING_RECONCILIATION_REQUIRED'

        WHEN EXISTS (

            SELECT 1

            FROM "FinancePeriodLock" p

            WHERE p."locationId" = e."locationId"

              AND p."periodStart" <= e."eventAt"

              AND p."periodEnd" >= e."eventAt"

        )

        THEN 'LOCKED_PERIOD_REVIEW'

        ELSE 'ACCOUNT_MAPPING_REQUIRED'

    END AS "readinessStatus"

FROM "R12AccountingEventRegister" e

LEFT JOIN line_summary s

    ON s."eventType" = e."eventType"

    AND s."sourceId" = e."sourceId"

    AND s."locationId" = e."locationId"

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "candidateJournalCount",

        COALESCE(

            jsonb_agg(

                jsonb_build_object(

                    'id',j."id",

                    'externalKey',j."externalKey",

                    'sourceType',j."sourceType",

                    'status',j."status"::TEXT,

                    'createdAt',j."createdAt"

                )

            ),'[]'::JSONB

        ) AS "candidateJournals"

    FROM "FinanceJournal" j

    WHERE j."locationId" = e."locationId"

      AND j."sourceId" = e."sourceId"::TEXT

) j ON TRUE

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "candidateBatchCount",

        COALESCE(

            jsonb_agg(

                jsonb_build_object(

                    'id',b."id",

                    'idempotencyKey',b."idempotencyKey",

                    'sourceType',b."sourceType",

                    'status',b."status"

                )

            ),'[]'::JSONB

        ) AS "candidateBatches"

    FROM "FinancePostingBatch" b

    WHERE b."locationId" = e."locationId"

      AND b."sourceId" = e."sourceId"

) b ON TRUE;

COMMIT;