BEGIN;

CREATE OR REPLACE FUNCTION r12_accounting_assert_period(

    p_location UUID,

    p_event_at TIMESTAMP,

    p_cutover TIMESTAMP,

    p_post_at TIMESTAMP

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF p_event_at < p_cutover

       OR p_event_at > p_post_at

       OR p_cutover > p_post_at THEN

        RAISE EXCEPTION
            'Economic event falls outside approved accounting cutover';

    END IF;

    IF date_trunc('month',p_event_at) <>

       date_trunc('month',p_post_at) THEN

        RAISE EXCEPTION
            'Historical-period events require dedicated accounting treatment';

    END IF;

    LOCK TABLE "FinancePeriodLock" IN SHARE MODE;

    IF EXISTS (

        SELECT 1

        FROM "FinancePeriodLock" p

        WHERE p."locationId" = p_location

          AND (

              (
                  p."periodStart" <= p_event_at

                  AND p."periodEnd" > p_event_at
              )

              OR

              (
                  p."periodStart" <= p_post_at

                  AND p."periodEnd" > p_post_at
              )

          )

    ) THEN

        RAISE EXCEPTION
            'Source or posting accounting period is locked';

    END IF;

END;
$$;

CREATE OR REPLACE VIEW "R12AccountingReadiness" AS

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

          AND p."periodEnd" > e."eventAt"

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

              AND p."periodEnd" > e."eventAt"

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


CREATE VIEW "R12ExternalSettlementAccountingEvidence" AS

SELECT
    e."id" AS "sourceId",
    b."locationId",
    b."statementDate" AS "eventAt",
    e."reviewedById" AS "actorId",
    e."externalId" AS "reference",
    e."grossAmount",
    e."feeAmount",
    e."netAmount",
    e."matchedTenderId",
    t."saleId",
    t."type"::TEXT AS "tenderType",
    b."statementReference",
    b."provider",

    CASE
        WHEN e."status"::TEXT <> 'MATCHED'
            THEN 'SETTLEMENT_MATCH_REQUIRED'

        WHEN e."reviewedById" IS NULL
          OR e."reviewedById" = b."createdById"
            THEN 'INDEPENDENT_SETTLEMENT_REVIEW_REQUIRED'

        WHEN t."id" IS NULL
          OR s."id" IS NULL
          OR t."type"::TEXT NOT IN ('CARD','OTHER')
          OR s."status"::TEXT <> 'ACCEPTED'
          OR s."locationId" <> b."locationId"
            THEN 'ORIGINAL_TENDER_RECONCILIATION_REQUIRED'

        WHEN e."grossAmount" <= 0
          OR e."feeAmount" < 0
          OR e."netAmount" < 0
          OR e."grossAmount" <> t."amount"
          OR e."netAmount" + e."feeAmount" <> e."grossAmount"
            THEN 'SETTLEMENT_AMOUNT_MISMATCH'

        WHEN b."statementDate"::DATE < s."soldAt"::DATE
            THEN 'SETTLEMENT_DATE_REVIEW_REQUIRED'

        WHEN length(trim(b."statementReference")) < 3
          OR length(trim(e."externalId")) < 3
            THEN 'SETTLEMENT_DOCUMENT_REQUIRED'

        ELSE 'EVIDENCE_PRESENT'
    END::TEXT AS "evidenceState"

FROM "SettlementEntry" e

JOIN "SettlementBatch" b
    ON b."id" = e."batchId"

LEFT JOIN "PosSaleTender" t
    ON t."id" = e."matchedTenderId"

LEFT JOIN "PosSale" s
    ON s."id" = t."saleId";

CREATE VIEW "R12AccountingSettlementEvent" AS

SELECT
    'EXTERNAL_TENDER_SETTLEMENT'::TEXT AS "eventType",
    e."sourceId",
    e."locationId",
    e."eventAt",
    COALESCE(e."actorId",b."createdById") AS "actorId",
    e."reference"::TEXT,
    e."grossAmount"::NUMERIC AS "amount",
    e."feeAmount"::NUMERIC AS "secondaryAmount",
    COALESCE(e."tenderType",'UNKNOWN')::TEXT AS "channel",
    ''::TEXT AS "category",
    e."evidenceState"

FROM "R12ExternalSettlementAccountingEvidence" e

JOIN "SettlementEntry" se
    ON se."id" = e."sourceId"

JOIN "SettlementBatch" b
    ON b."id" = se."batchId";

CREATE VIEW "R12AccountingSettlementLine" AS

SELECT
    e."eventType",
    e."sourceId",
    e."locationId",
    e."eventAt",
    x."lineNumber",
    x."accountRole",
    x."debit",
    x."credit"

FROM "R12AccountingSettlementEvent" e

CROSS JOIN LATERAL (

    VALUES

    (
        1,
        'RETAIL_SETTLEMENT_BANK'::TEXT,
        e."amount" - e."secondaryAmount",
        0::NUMERIC
    ),

    (
        2,
        'PAYMENT_PROCESSING_EXPENSE',
        e."secondaryAmount",
        0::NUMERIC
    ),

    (
        3,
        CASE e."channel"
            WHEN 'CARD' THEN 'RETAIL_CARD_CLEARING'
            WHEN 'OTHER' THEN 'RETAIL_OTHER_CLEARING'
        END,
        0::NUMERIC,
        e."amount"
    )

) x("lineNumber","accountRole","debit","credit")

WHERE e."evidenceState" = 'EVIDENCE_PRESENT'
  AND e."amount" > 0
  AND x."accountRole" IS NOT NULL
  AND (x."debit" > 0 OR x."credit" > 0);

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

SELECT * FROM "R12AccountingRetailTransferEvent"
UNION ALL
SELECT * FROM "R12AccountingSettlementEvent";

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

SELECT * FROM "R12AccountingRetailTransferLine"
UNION ALL
SELECT * FROM "R12AccountingSettlementLine";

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

        'TRANSFER_LOSS',
        'EXTERNAL_TENDER_SETTLEMENT'

    )

);

CREATE FUNCTION r12_f4_settlement_posting_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    r RECORD;
    e RECORD;
    original RECORD;
    clearing_role TEXT;
    clearing_code TEXT;
    source_ids TEXT[];
BEGIN

    IF NEW."decision" <> 'POSTED' THEN
        RETURN NEW;
    END IF;

    SELECT * INTO STRICT r
    FROM "R12AccountingPostingReview"
    WHERE "id" = NEW."reviewId";

    IF r."eventType" <> 'EXTERNAL_TENDER_SETTLEMENT' THEN
        RETURN NEW;
    END IF;

    SELECT * INTO STRICT e
    FROM "R12ExternalSettlementAccountingEvidence"
    WHERE "sourceId" = r."sourceId"
      AND "locationId" = r."locationId"
      AND "evidenceState" = 'EVIDENCE_PRESENT';

    SELECT * INTO STRICT original
    FROM "R12AccountingPostedEvent"
    WHERE "eventType" = 'RETAIL_REVENUE'
      AND "sourceId" = e."saleId"
      AND "locationId" = r."locationId";

    clearing_role := CASE e."tenderType"
        WHEN 'CARD' THEN 'RETAIL_CARD_CLEARING'
        WHEN 'OTHER' THEN 'RETAIL_OTHER_CLEARING'
    END;

    clearing_code := r."accountMap" ->> clearing_role;

    IF clearing_code IS NULL
       OR clearing_code IS DISTINCT FROM
          original."accountMap" ->> clearing_role THEN

        RAISE EXCEPTION
            'Original retail tender clearing account mismatch';

    END IF;

    IF position(
        lower(trim(e."statementReference"))
        IN lower(NEW."note")
    ) = 0 THEN

        RAISE EXCEPTION
            'Approval must include independently verified statement reference';

    END IF;

    SELECT ARRAY[
        e."sourceId"::TEXT,
        e."matchedTenderId"::TEXT,
        e."saleId"::TEXT,
        se."batchId"::TEXT
    ]
    INTO source_ids
    FROM "SettlementEntry" se
    WHERE se."id" = e."sourceId";

    PERFORM r12_accounting_assert_no_legacy_source(
        r."locationId",
        source_ids
    );

    IF EXISTS (

        SELECT 1
        FROM "SettlementEntry" duplicate

        JOIN "SettlementBatch" db
            ON db."id" = duplicate."batchId"

        WHERE duplicate."id" <> e."sourceId"
          AND db."provider" = e."provider"
          AND duplicate."externalId" = e."reference"

    ) THEN

        RAISE EXCEPTION
            'Duplicate external settlement reference requires reconciliation';

    END IF;

    IF EXISTS (

        SELECT 1
        FROM "PosRefundSettlement" refund

        JOIN "PosReturn" ret
            ON ret."id" = refund."returnId"

        WHERE ret."saleId" = e."saleId"
          AND refund."method"::TEXT <> 'CASH'

    ) THEN

        RAISE EXCEPTION
            'Refund-linked processor settlement requires dedicated net allocation';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_accounting_zzzzz_settlement_guard

AFTER INSERT
ON "R12AccountingPostingDecision"
FOR EACH ROW

EXECUTE FUNCTION r12_f4_settlement_posting_guard();

CREATE TABLE "R12FinanceCompletionCase" (

    "id" UUID PRIMARY KEY,

    "locationId" UUID NOT NULL
        REFERENCES "Location"("id") ON DELETE RESTRICT,

    "kind" TEXT NOT NULL,

    "sourceType" TEXT,

    "sourceId" UUID,

    "candidateJournalId" UUID
        REFERENCES "FinanceJournal"("id") ON DELETE RESTRICT,

    "periodStart" DATE,

    "periodEnd" DATE,

    "documentReference" TEXT NOT NULL,

    "note" TEXT NOT NULL,

    "accountMap" JSONB NOT NULL DEFAULT '{}'::JSONB,

    "snapshot" JSONB NOT NULL DEFAULT '[]'::JSONB,

    "preparedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK (
        "kind" IN (
            'HISTORICAL_MATCH',
            'ACCOUNTING_EXCEPTION',
            'MANUAL_COMPENSATION',
            'CLOSING_REVIEW'
        )
    ),

    CHECK (length(trim("documentReference")) BETWEEN 3 AND 200),

    CHECK (length(trim("note")) BETWEEN 20 AND 1000),

    CHECK (jsonb_typeof("accountMap") = 'object'),

    CHECK (jsonb_typeof("snapshot") = 'array'),

    CHECK (

        (
            "kind" = 'HISTORICAL_MATCH'
            AND "sourceType" IS NOT NULL
            AND "sourceId" IS NOT NULL
            AND "candidateJournalId" IS NOT NULL
            AND "periodStart" IS NULL
            AND "periodEnd" IS NULL
        )

        OR

        (
            "kind" = 'ACCOUNTING_EXCEPTION'
            AND "sourceType" IS NOT NULL
            AND "sourceId" IS NOT NULL
            AND "periodStart" IS NULL
            AND "periodEnd" IS NULL
        )

        OR

        (
            "kind" = 'MANUAL_COMPENSATION'
            AND "candidateJournalId" IS NOT NULL
            AND "sourceId" IS NULL
            AND "sourceType" IS NULL
            AND "periodStart" IS NULL
            AND "periodEnd" IS NULL
        )

        OR

        (
            "kind" = 'CLOSING_REVIEW'
            AND "sourceType" IS NULL
            AND "sourceId" IS NULL
            AND "candidateJournalId" IS NULL
            AND "periodStart" IS NOT NULL
            AND "periodEnd" IS NOT NULL
            AND "periodEnd" > "periodStart"
        )

    )

);

CREATE INDEX "R12FinanceCompletionCase_locationId_createdAt_idx"
ON "R12FinanceCompletionCase"("locationId","createdAt");

CREATE TABLE "R12FinanceCompletionDecision" (

    "caseId" UUID PRIMARY KEY
        REFERENCES "R12FinanceCompletionCase"("id")
        ON DELETE RESTRICT,

    "decision" TEXT NOT NULL,

    "note" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "journalId" UUID UNIQUE
        REFERENCES "FinanceJournal"("id")
        ON DELETE RESTRICT
        DEFERRABLE INITIALLY DEFERRED,

    "decidedById" UUID NOT NULL
        REFERENCES "User"("id") ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK (
        "decision" IN ('ACCEPTED','REJECTED')
    ),

    CHECK (length(trim("note")) BETWEEN 20 AND 1000),

    CHECK (length(trim("documentReference")) BETWEEN 3 AND 200)

);

CREATE TRIGGER r12_f4_case_immutable

BEFORE UPDATE OR DELETE
ON "R12FinanceCompletionCase"
FOR EACH ROW

EXECUTE FUNCTION r12_expense_history_immutable();

CREATE TRIGGER r12_f4_decision_immutable

BEFORE UPDATE OR DELETE
ON "R12FinanceCompletionDecision"
FOR EACH ROW

EXECUTE FUNCTION r12_expense_history_immutable();

CREATE VIEW "R12FinanceCompletionRegister" AS

SELECT
    c.*,
    COALESCE(d."decision",'PENDING') AS "status",
    d."note" AS "decisionNote",
    d."documentReference" AS "decisionReference",
    d."decidedById",
    d."createdAt" AS "decidedAt",
    d."journalId" AS "compensationJournalId"

FROM "R12FinanceCompletionCase" c

LEFT JOIN "R12FinanceCompletionDecision" d
    ON d."caseId" = c."id";

CREATE FUNCTION r12_f4_journal_snapshot(p_journal UUID)
RETURNS JSONB
LANGUAGE SQL
STABLE
AS $$

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'accountCode',"accountCode",
                'debit',"debit",
                'credit',"credit"
            )
            ORDER BY "accountCode","id"
        ),
        '[]'::JSONB
    )

    FROM "FinanceJournalLine"
    WHERE "journalId" = p_journal;

$$;

CREATE FUNCTION r12_f4_proposed_snapshot(
    p_type TEXT,
    p_source UUID,
    p_location UUID,
    p_map JSONB
)
RETURNS JSONB
LANGUAGE SQL
STABLE
AS $$

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'accountCode',p_map ->> l."accountRole",
                'debit',l."debit",
                'credit',l."credit"
            )
            ORDER BY p_map ->> l."accountRole",
                     l."lineNumber"
        ),
        '[]'::JSONB
    )

    FROM "R12AccountingProposedLine" l

    WHERE l."eventType" = p_type
      AND l."sourceId" = p_source
      AND l."locationId" = p_location;

$$;

CREATE FUNCTION r12_f4_validate_historical_match(
    c "R12FinanceCompletionCase"
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    e RECORD;
    j RECORD;
    mapped JSONB;
    expected JSONB;
    actual JSONB;
BEGIN

    SELECT * INTO STRICT e
    FROM "R12AccountingEventRegister"
    WHERE "eventType" = c."sourceType"
      AND "sourceId" = c."sourceId"
      AND "locationId" = c."locationId";

    SELECT * INTO STRICT j
    FROM "R12FinancialJournalIntegrity"
    WHERE "journalId" = c."candidateJournalId"
      AND "locationId" = c."locationId";

    IF e."evidenceState" <> 'EVIDENCE_PRESENT'
       OR j."status" <> 'POSTED'
       OR j."integrityStatus" <> 'BALANCED'
       OR lower(trim(j."sourceId"))
          IS DISTINCT FROM c."sourceId"::TEXT
       OR date_trunc('month',j."createdAt")
          IS DISTINCT FROM date_trunc('month',e."eventAt")
       OR j."createdAt" < e."eventAt" THEN

        RAISE EXCEPTION
            'Historical source, journal or period mismatch';

    END IF;

    IF EXISTS (

        SELECT 1
        FROM "R12AccountingPostedEvent" p
        WHERE p."journalId" = j."journalId"
           OR (
                p."eventType" = c."sourceType"
                AND p."sourceId" = c."sourceId"
                AND p."locationId" = c."locationId"
           )

    ) THEN

        RAISE EXCEPTION
            'Existing authoritative R12 posting already recorded';

    END IF;

    mapped := r12_accounting_mapped_lines(
        c."sourceType",
        c."sourceId",
        c."locationId",
        c."accountMap"
    );

    expected := r12_f4_proposed_snapshot(
        c."sourceType",
        c."sourceId",
        c."locationId",
        c."accountMap"
    );

    actual := r12_f4_journal_snapshot(
        c."candidateJournalId"
    );

    IF jsonb_array_length(mapped) < 2
       OR expected IS DISTINCT FROM actual THEN

        RAISE EXCEPTION
            'Existing journal does not exactly match approved account codes and amounts';

    END IF;

    RETURN expected;

END;
$$;

CREATE VIEW "R12VerifiedHistoricalMatch" AS

SELECT
    c."id" AS "caseId",
    c."locationId",
    c."sourceType" AS "eventType",
    c."sourceId",
    c."candidateJournalId" AS "journalId",
    j."createdAt" AS "journalAt",
    d."createdAt" AS "verifiedAt"

FROM "R12FinanceCompletionCase" c

JOIN "R12FinanceCompletionDecision" d
    ON d."caseId" = c."id"
    AND d."decision" = 'ACCEPTED'

JOIN "R12FinancialJournalIntegrity" j
    ON j."journalId" = c."candidateJournalId"
    AND j."locationId" = c."locationId"

JOIN "R12AccountingEventRegister" e
    ON e."eventType" = c."sourceType"
    AND e."sourceId" = c."sourceId"
    AND e."locationId" = c."locationId"

WHERE c."kind" = 'HISTORICAL_MATCH'
  AND j."status" = 'POSTED'
  AND j."integrityStatus" = 'BALANCED'
  AND lower(trim(j."sourceId")) = c."sourceId"::TEXT
  AND e."evidenceState" = 'EVIDENCE_PRESENT'
  AND date_trunc('month',j."createdAt") =
      date_trunc('month',e."eventAt")
  AND j."createdAt" >= e."eventAt"
  AND c."snapshot" = r12_f4_journal_snapshot(j."journalId")
  AND c."snapshot" = r12_f4_proposed_snapshot(
        c."sourceType",
        c."sourceId",
        c."locationId",
        c."accountMap"
      )
  AND NOT EXISTS (
      SELECT 1
      FROM "R12AccountingPostedEvent" p
      WHERE p."eventType" = c."sourceType"
        AND p."sourceId" = c."sourceId"
        AND p."locationId" = c."locationId"
  );

CREATE FUNCTION r12_f4_manual_snapshot(
    p_journal UUID,
    p_location UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    j RECORD;
BEGIN

    SELECT * INTO STRICT j
    FROM "FinanceJournal"
    WHERE "id" = p_journal
      AND "locationId" = p_location;

    IF upper(trim(j."sourceType")) <> 'MANUAL'
       OR j."sourceId" IS NOT NULL
       OR j."status"::TEXT <> 'POSTED'
       OR j."reversedAt" IS NOT NULL THEN

        RAISE EXCEPTION
            'Only eligible standalone manual journals can be compensated';

    END IF;

    IF NOT EXISTS (

        SELECT 1
        FROM "R12FinancialJournalIntegrity"
        WHERE "journalId" = p_journal
          AND "integrityStatus" = 'BALANCED'

    ) THEN

        RAISE EXCEPTION 'Original journal integrity failure';

    END IF;

    IF EXISTS (

        SELECT 1
        FROM "FinanceJournalLine"
        WHERE "journalId" = p_journal
        GROUP BY lower("accountCode")
        HAVING COUNT(*) > 1

    ) THEN

        RAISE EXCEPTION
            'Repeated account lines require dedicated correction allocation';

    END IF;

    IF EXISTS (

        SELECT 1
        FROM "R12AccountingPostedEvent"
        WHERE "journalId" = p_journal

    ) OR EXISTS (

        SELECT 1
        FROM "PosFinancialCorrectionPosting"
        WHERE "journalId" = p_journal

    ) THEN

        RAISE EXCEPTION
            'Operational accounting correction is not a standalone manual correction';

    END IF;

    RETURN r12_f4_journal_snapshot(p_journal);

END;
$$;

CREATE FUNCTION r12_f4_case_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    PERFORM pg_advisory_xact_lock(
        hashtext('r12-f4:' || NEW."locationId"::TEXT)
    );

    NEW."createdAt" :=
        clock_timestamp() AT TIME ZONE 'UTC';

    IF NEW."kind" = 'HISTORICAL_MATCH' THEN

        NEW."snapshot" :=
            r12_f4_validate_historical_match(NEW);

    ELSIF NEW."kind" = 'MANUAL_COMPENSATION' THEN

        NEW."snapshot" :=
            r12_f4_manual_snapshot(
                NEW."candidateJournalId",
                NEW."locationId"
            );

        NEW."accountMap" := '{}'::JSONB;

    ELSIF NEW."kind" = 'ACCOUNTING_EXCEPTION' THEN

        IF NOT EXISTS (

            SELECT 1
            FROM "R12AccountingUnresolvedEvidence"
            WHERE "sourceType" = NEW."sourceType"
              AND "sourceId" = NEW."sourceId"
              AND "locationId" = NEW."locationId"

        ) AND NOT EXISTS (

            SELECT 1
            FROM "R12AccountingEventRegister"
            WHERE "eventType" = NEW."sourceType"
              AND "sourceId" = NEW."sourceId"
              AND "locationId" = NEW."locationId"

        ) THEN

            RAISE EXCEPTION
                'Accounting exception source not found';

        END IF;

        IF NEW."candidateJournalId" IS NOT NULL
           AND NOT EXISTS (

               SELECT 1
               FROM "FinanceJournal"
               WHERE "id" = NEW."candidateJournalId"
                 AND "locationId" = NEW."locationId"

           ) THEN

            RAISE EXCEPTION
                'Supporting journal location mismatch';

        END IF;

        NEW."snapshot" := '[]'::JSONB;
        NEW."accountMap" := '{}'::JSONB;

    ELSIF NEW."kind" = 'CLOSING_REVIEW' THEN

        IF NEW."periodEnd" >
           (clock_timestamp() AT TIME ZONE 'UTC')::DATE

           OR NEW."periodEnd" - NEW."periodStart" > 366

        THEN

            RAISE EXCEPTION
                'Completed financial reporting period required';

        END IF;

        NEW."snapshot" := '[]'::JSONB;
        NEW."accountMap" := '{}'::JSONB;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_f4_case_guard_trigger

BEFORE INSERT
ON "R12FinanceCompletionCase"
FOR EACH ROW

EXECUTE FUNCTION r12_f4_case_guard();

CREATE FUNCTION r12_f4_decision_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    c "R12FinanceCompletionCase"%ROWTYPE;
    actual JSONB;
BEGIN

    SELECT * INTO STRICT c
    FROM "R12FinanceCompletionCase"
    WHERE "id" = NEW."caseId"
    FOR UPDATE;

    IF NEW."decidedById" = c."preparedById" THEN
        RAISE EXCEPTION 'Independent finance review required';
    END IF;

    NEW."createdAt" :=
        clock_timestamp() AT TIME ZONE 'UTC';

    NEW."journalId" := NULL;

    IF NEW."decision" = 'REJECTED' THEN
        RETURN NEW;
    END IF;

    IF c."kind" IN (
        'HISTORICAL_MATCH',
        'MANUAL_COMPENSATION'
    ) THEN

        LOCK TABLE "FinanceJournal"
            IN SHARE ROW EXCLUSIVE MODE;

        LOCK TABLE "FinanceJournalLine"
            IN SHARE ROW EXCLUSIVE MODE;

        LOCK TABLE "R12AccountingPostingDecision"
            IN SHARE MODE;

    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtext('r12-f4:' || c."locationId"::TEXT)
    );

    IF c."kind" = 'HISTORICAL_MATCH' THEN

        actual := r12_f4_validate_historical_match(c);

        IF actual IS DISTINCT FROM c."snapshot" THEN
            RAISE EXCEPTION 'Historical evidence changed';
        END IF;

        IF EXISTS (

            SELECT 1
            FROM "R12FinanceCompletionCase" x

            JOIN "R12FinanceCompletionDecision" d
                ON d."caseId" = x."id"
                AND d."decision" = 'ACCEPTED'

            WHERE x."kind" = 'HISTORICAL_MATCH'
              AND (

                  x."candidateJournalId" = c."candidateJournalId"

                  OR (

                      x."sourceType" = c."sourceType"
                      AND x."sourceId" = c."sourceId"
                      AND x."locationId" = c."locationId"

                  )

              )

        ) THEN

            RAISE EXCEPTION
                'Journal or economic event already reconciled';

        END IF;

    ELSIF c."kind" = 'MANUAL_COMPENSATION' THEN

        actual := r12_f4_manual_snapshot(
            c."candidateJournalId",
            c."locationId"
        );

        IF actual IS DISTINCT FROM c."snapshot" THEN
            RAISE EXCEPTION 'Original manual journal changed';
        END IF;

        IF EXISTS (

            SELECT 1
            FROM "FinanceJournal"
            WHERE "id" = c."candidateJournalId"
              AND "createdById" = NEW."decidedById"

        ) THEN

            RAISE EXCEPTION
                'Original journal actor cannot authorize its compensation';

        END IF;

        IF EXISTS (

            SELECT 1
            FROM "R12FinanceCompletionCase" x

            JOIN "R12FinanceCompletionDecision" d
                ON d."caseId" = x."id"
                AND d."decision" = 'ACCEPTED'

            WHERE x."candidateJournalId" =
                  c."candidateJournalId"

              AND x."kind" IN (
                  'MANUAL_COMPENSATION',
                  'HISTORICAL_MATCH'
              )

        ) THEN

            RAISE EXCEPTION
                'Journal already compensated or reconciled to an economic event';

        END IF;

        PERFORM r12_f3_assert_journal_period_open(
            c."locationId",
            NEW."createdAt"
        );

        NEW."journalId" := gen_random_uuid();

    END IF;

    -- ACCOUNTING_EXCEPTION acceptance documents evidence.
    -- CLOSING_REVIEW acceptance documents finance review.
    -- Neither acceptance clears an allocation or locks a period.

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_f4_decision_guard_trigger

BEFORE INSERT
ON "R12FinanceCompletionDecision"
FOR EACH ROW

EXECUTE FUNCTION r12_f4_decision_guard();

CREATE FUNCTION r12_f4_compensation_journal_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    c RECORD;
BEGIN

    IF TG_OP <> 'INSERT' THEN

        IF OLD."sourceType" = 'R12_LEDGER_COMPENSATION'
           OR OLD."externalKey" LIKE 'R12_LEDGER_COMPENSATION:%'

           OR EXISTS (

               SELECT 1
               FROM "R12FinanceCompletionCase" x

               JOIN "R12FinanceCompletionDecision" d
                   ON d."caseId" = x."id"

               WHERE x."kind" = 'MANUAL_COMPENSATION'
                 AND x."candidateJournalId" = OLD."id"
                 AND d."decision" = 'ACCEPTED'

           ) THEN

            RAISE EXCEPTION
                'Compensated original and correction journals are immutable';

        END IF;

        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;

    END IF;

    IF upper(trim(NEW."sourceType")) <>
       'R12_LEDGER_COMPENSATION'

       AND upper(trim(NEW."externalKey"))
           NOT LIKE 'R12_LEDGER_COMPENSATION:%' THEN

        RETURN NEW;

    END IF;

    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'Reserved compensation journal namespace';
    END IF;

    SELECT
        x."candidateJournalId",
        x."locationId",
        d."decidedById",
        d."createdAt"

    INTO STRICT c

    FROM "R12FinanceCompletionCase" x

    JOIN "R12FinanceCompletionDecision" d
        ON d."caseId" = x."id"

    WHERE x."kind" = 'MANUAL_COMPENSATION'
      AND d."decision" = 'ACCEPTED'
      AND d."journalId" = NEW."id";

    IF NEW."sourceType" <> 'R12_LEDGER_COMPENSATION'
       OR NEW."sourceId" IS DISTINCT FROM
          c."candidateJournalId"::TEXT
       OR NEW."externalKey" IS DISTINCT FROM
          'R12_LEDGER_COMPENSATION:' ||
          c."candidateJournalId"::TEXT
       OR NEW."locationId" IS DISTINCT FROM c."locationId"
       OR NEW."createdById" IS DISTINCT FROM c."decidedById"
       OR NEW."createdAt" IS DISTINCT FROM c."createdAt"
       OR NEW."status"::TEXT <> 'POSTED'
       OR NEW."reversedAt" IS NOT NULL
       OR NEW."reversedById" IS NOT NULL
       OR NEW."reversalReason" IS NOT NULL THEN

        RAISE EXCEPTION
            'Compensation journal identity mismatch';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_f4_compensation_journal_guard_trigger

BEFORE INSERT OR UPDATE OR DELETE
ON "FinanceJournal"
FOR EACH ROW

EXECUTE FUNCTION r12_f4_compensation_journal_guard();

CREATE FUNCTION r12_f4_compensation_line_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    snap JSONB;
BEGIN

    IF TG_OP <> 'INSERT' THEN

        IF EXISTS (

            SELECT 1
            FROM "FinanceJournal"
            WHERE "id" = OLD."journalId"
              AND "sourceType" = 'R12_LEDGER_COMPENSATION'

        ) OR EXISTS (

            SELECT 1
            FROM "R12FinanceCompletionCase" c

            JOIN "R12FinanceCompletionDecision" d
                ON d."caseId" = c."id"

            WHERE c."kind" = 'MANUAL_COMPENSATION'
              AND c."candidateJournalId" = OLD."journalId"
              AND d."decision" = 'ACCEPTED'

        ) THEN

            RAISE EXCEPTION
                'Compensation accounting history is immutable';

        END IF;

        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;

    END IF;

    IF EXISTS (

        SELECT 1
        FROM "R12FinanceCompletionCase" c

        JOIN "R12FinanceCompletionDecision" d
            ON d."caseId" = c."id"

        WHERE c."kind" = 'MANUAL_COMPENSATION'
          AND c."candidateJournalId" = NEW."journalId"
          AND d."decision" = 'ACCEPTED'

    ) THEN

        RAISE EXCEPTION
            'Compensated original journal lines are immutable';

    END IF;

    IF NOT EXISTS (

        SELECT 1
        FROM "FinanceJournal"
        WHERE "id" = NEW."journalId"
          AND "sourceType" = 'R12_LEDGER_COMPENSATION'

    ) THEN

        RETURN NEW;

    END IF;

    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'Compensation lines are immutable';
    END IF;

    SELECT c."snapshot" INTO STRICT snap

    FROM "R12FinanceCompletionCase" c

    JOIN "R12FinanceCompletionDecision" d
        ON d."caseId" = c."id"

    WHERE d."journalId" = NEW."journalId";

    IF NOT EXISTS (

        SELECT 1
        FROM jsonb_array_elements(snap) x

        WHERE x ->> 'accountCode' = NEW."accountCode"
          AND (x ->> 'credit')::NUMERIC = NEW."debit"
          AND (x ->> 'debit')::NUMERIC = NEW."credit"

    ) THEN

        RAISE EXCEPTION
            'Compensation line differs from approved original journal';

    END IF;

    IF EXISTS (

        SELECT 1
        FROM "FinanceJournalLine"
        WHERE "journalId" = NEW."journalId"
          AND lower("accountCode") = lower(NEW."accountCode")

    ) THEN

        RAISE EXCEPTION 'Duplicate compensation line';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_f4_compensation_line_guard_trigger

BEFORE INSERT OR UPDATE OR DELETE
ON "FinanceJournalLine"
FOR EACH ROW

EXECUTE FUNCTION r12_f4_compensation_line_guard();

CREATE FUNCTION r12_f4_create_compensation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    c RECORD;
    v_count INTEGER;
    v_debit NUMERIC;
    v_credit NUMERIC;
BEGIN

    IF NEW."journalId" IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT * INTO STRICT c
    FROM "R12FinanceCompletionCase"
    WHERE "id" = NEW."caseId";

    INSERT INTO "FinanceJournal"(
        "id",
        "locationId",
        "externalKey",
        "description",
        "sourceType",
        "sourceId",
        "status",
        "createdById",
        "createdAt"
    )

    VALUES(
        NEW."journalId",
        c."locationId",
        'R12_LEDGER_COMPENSATION:' ||
            c."candidateJournalId"::TEXT,
        'Independent manual journal compensation; original ' ||
            c."candidateJournalId"::TEXT,
        'R12_LEDGER_COMPENSATION',
        c."candidateJournalId"::TEXT,
        'POSTED',
        NEW."decidedById",
        NEW."createdAt"
    );

    INSERT INTO "FinanceJournalLine"(
        "id",
        "journalId",
        "accountCode",
        "description",
        "debit",
        "credit"
    )

    SELECT
        gen_random_uuid(),
        NEW."journalId",
        x ->> 'accountCode',
        'Compensating original manual journal',
        (x ->> 'credit')::NUMERIC,
        (x ->> 'debit')::NUMERIC

    FROM jsonb_array_elements(c."snapshot") x;

    SELECT
        COUNT(*),
        COALESCE(SUM("debit"),0),
        COALESCE(SUM("credit"),0)

    INTO v_count,v_debit,v_credit

    FROM "FinanceJournalLine"
    WHERE "journalId" = NEW."journalId";

    IF v_count <> jsonb_array_length(c."snapshot")
       OR v_count < 2
       OR v_debit <= 0
       OR v_debit <> v_credit THEN

        RAISE EXCEPTION
            'Compensating journal final reconciliation failed';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_f4_create_compensation_trigger

AFTER INSERT
ON "R12FinanceCompletionDecision"
FOR EACH ROW

EXECUTE FUNCTION r12_f4_create_compensation();

CREATE FUNCTION r12_f4_historical_posting_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    r RECORD;
BEGIN

    IF TG_TABLE_NAME = 'R12AccountingPostingReview' THEN

        r := NEW;

    ELSE

        IF NEW."decision" <> 'POSTED' THEN
            RETURN NEW;
        END IF;

        SELECT * INTO STRICT r
        FROM "R12AccountingPostingReview"
        WHERE "id" = NEW."reviewId";

    END IF;

    IF EXISTS (

        SELECT 1
        FROM "R12FinanceCompletionCase" c

        JOIN "R12FinanceCompletionDecision" d
            ON d."caseId" = c."id"

        WHERE c."kind" = 'HISTORICAL_MATCH'
          AND d."decision" = 'ACCEPTED'
          AND c."sourceType" = r."eventType"
          AND c."sourceId" = r."sourceId"
          AND c."locationId" = r."locationId"

    ) THEN

        RAISE EXCEPTION
            'Previously reconciled economic event requires dedicated finance review';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_f4_historical_review_guard

BEFORE INSERT
ON "R12AccountingPostingReview"
FOR EACH ROW

EXECUTE FUNCTION r12_f4_historical_posting_guard();

CREATE TRIGGER r12_f4_historical_decision_guard

BEFORE INSERT
ON "R12AccountingPostingDecision"
FOR EACH ROW

EXECUTE FUNCTION r12_f4_historical_posting_guard();


CREATE FUNCTION r12_f4_tender_utilization_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    r RECORD;
    tender_id UUID;
BEGIN

    IF NEW."decision" <> 'POSTED' THEN
        RETURN NEW;
    END IF;

    SELECT *
    INTO STRICT r
    FROM "R12AccountingPostingReview"
    WHERE "id" = NEW."reviewId";

    IF r."eventType" <> 'EXTERNAL_TENDER_SETTLEMENT' THEN
        RETURN NEW;
    END IF;

    SELECT "matchedTenderId"
    INTO STRICT tender_id
    FROM "SettlementEntry"
    WHERE "id" = r."sourceId";

    IF tender_id IS NULL THEN
        RAISE EXCEPTION
            'Matched original tender required';
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtext('r12-settlement-tender:' || tender_id::TEXT)
    );

    IF EXISTS (

        SELECT 1

        FROM "SettlementEntry" s

        JOIN "R12AccountingPostedEvent" p

            ON p."sourceId" = s."id"

            AND p."eventType" =
                'EXTERNAL_TENDER_SETTLEMENT'

        WHERE s."matchedTenderId" = tender_id

          AND s."id" <> r."sourceId"

    ) THEN

        RAISE EXCEPTION
            'Original tender already has a posted external settlement';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_f4_zz_tender_utilization_guard

AFTER INSERT
ON "R12AccountingPostingDecision"
FOR EACH ROW

EXECUTE FUNCTION r12_f4_tender_utilization_guard();

COMMIT;