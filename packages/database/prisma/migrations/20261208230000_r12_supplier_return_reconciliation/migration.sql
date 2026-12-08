BEGIN;

SET LOCAL search_path = public,pg_catalog;

-- =====================================================
-- EXACT PHYSICAL SUPPLIER RETURN EVIDENCE
-- =====================================================

CREATE VIEW "R12F5FReturnEvidence" AS

WITH f5f_result AS MATERIALIZED (
SELECT

    ce.id AS "costEventId",

    ce."locationId",

    ce."variantId",

    ce."movementId",

    ce."createdAt" AS "eventAt",

    ce."actorId",

    d.id AS "dispositionId",

    d."documentReference",

    d.quantity,

    d."acquisitionValue"::numeric AS amount,

    rl.id AS "receiptLineId",

    gr.id AS "receiptId",

    gr."receiptNumber",

    po.id AS "orderId",

    c.id AS "claimId",

    c."claimNumber",

    c."createdById" AS "claimCreatorId",

    cl.id AS "claimLineId"

FROM "InventoryCostEvent" ce

JOIN "InventoryCommercialCostEvidence" e
    ON e."costEventId"=ce.id
    AND e."evidenceType"='SUPPLIER_RETURN'
    AND e."locationId"=ce."locationId"
    AND e."variantId"=ce."variantId"

JOIN "ProcurementDisposition" d
    ON d.id=e."documentLineId"

JOIN "ProcurementSupplierClaimLine" cl
    ON cl.id=d."claimLineId"

JOIN "ProcurementSupplierClaim" c
    ON c.id=cl."claimId"
    AND c.id=e."documentId"

JOIN "ProcurementGoodsReceiptLine" rl
    ON rl.id=d."receiptLineId"
    AND rl.id=cl."receiptLineId"

JOIN "ProcurementGoodsReceipt" gr
    ON gr.id=rl."receiptId"

JOIN "PurchaseOrderLine" pl
    ON pl.id=rl."orderLineId"

JOIN "PurchaseOrder" po
    ON po.id=gr."orderId"
    AND po.id=pl."orderId"
    AND po.id=c."orderId"
    AND po."supplierId"=c."supplierId"

JOIN "StockMovement" m
    ON m.id=ce."movementId"

WHERE ce.type::text='SUPPLIER_RETURN'

  AND d.type::text='RETURN_QUARANTINE'

  AND c.type::text='PURCHASE_RETURN'

  AND c.status::text IN (
      'RETURNED',
      'SUPPLIER_ACCEPTED',
      'RESOLVED'
  )

  AND gr.status::text='POSTED'

  AND po."warehouseId"=ce."locationId"

  AND pl."variantId"=ce."variantId"

  AND rl."acceptedQty"=0

  AND rl."quarantinedQty">0

  AND d.quantity>0

  AND d.quantity<=rl."quarantinedQty"

  AND cl.quantity=d.quantity

  AND e.quantity=d.quantity

  AND ce."quantityDelta"=-d.quantity

  AND ce."quantityAfter"=
      ce."quantityBefore"+ce."quantityDelta"

  AND ce."valueAfter"=
      ce."valueBefore"+ce."valueDelta"

  AND d."landedValue"=0

  AND rl."landedCostAllocated"=0

  AND d."acquisitionValue">0

  AND d."acquisitionValue"=
      d.quantity*rl."unitCostSnapshot"

  AND e."inventoryValue"=d."acquisitionValue"

  AND e."commercialValue"=d."acquisitionValue"

  AND -ce."valueDelta"=d."acquisitionValue"

  AND ce."actorId"=d."actorId"

  AND ce."actorId"<>c."createdById"

  AND m."actorId"=ce."actorId"

  AND m."locationId"=ce."locationId"

  AND m."variantId"=ce."variantId"

  AND m."quantityDelta"=ce."quantityDelta"

  AND m."referenceType"='PROCUREMENT_SUPPLIER_RETURN'

  AND m."referenceId"::text=d.id::text

  AND length(btrim(d."documentReference"))>=3

  AND ce."createdAt">=gr."postedAt"
)
SELECT * FROM f5f_result;

-- =====================================================
-- FULLY RETURNED QUARANTINE RECEIPTS
-- =====================================================

CREATE VIEW "R12F5FQuarantineReceipt" AS



        WITH f5f_return_rows AS MATERIALIZED (

          SELECT *
          FROM "R12F5FReturnEvidence"

        ),

        f5f_result AS MATERIALIZED (

          SELECT r.*

FROM "R12AccountingReceiptEvidence" r

WHERE r."quarantinedQuantity">0

  AND r."valuedLines">0

  AND r."valuedLines"=r."validCostLines"

  AND r."landedValue"=0

  AND r."capitalizedValue"=r."acquisitionValue"

  AND r."acquisitionValue">0

  AND r."acquisitionValue"=
      round(r."acquisitionValue",2)

  -- All valued receipt lines must be quarantined and
  -- completely returned with exact cost evidence.

  AND NOT EXISTS (

      SELECT 1

      FROM "ProcurementGoodsReceiptLine" rl

      WHERE rl."receiptId"=r."receiptId"

        AND (

            rl."acceptedQty"<>0

            OR rl."landedCostAllocated"<>0

            OR (

                rl."quarantinedQty">0

                AND (

                    SELECT coalesce(sum(e.quantity),0)

                    FROM f5f_return_rows e

                    WHERE e."receiptLineId"=rl.id

                )<>rl."quarantinedQty"

            )

            OR EXISTS (

                SELECT 1

                FROM "ProcurementDisposition" d

                WHERE d."receiptLineId"=rl.id

                  AND (

                      d.type::text<>'RETURN_QUARANTINE'

                      OR NOT EXISTS (

                          SELECT 1

                          FROM f5f_return_rows e

                          WHERE e."dispositionId"=d.id

                      )

                  )

            )

        )

  )

  AND NOT EXISTS (

      SELECT 1

      FROM "ProcurementGoodsReceiptLine" rl

      JOIN "R12SupplierInvoiceAllocation" a
        ON a."receiptLineId"=rl.id

      WHERE rl."receiptId"=r."receiptId"

  )

  AND (

      SELECT coalesce(sum(e.amount),0)

      FROM f5f_return_rows e

      WHERE e."receiptId"=r."receiptId"

  )=r."acquisitionValue"

        )

        SELECT *
        FROM f5f_result

      ;

-- =====================================================
-- SUPPLIER RETURN ACCOUNTING ADAPTER
-- =====================================================

CREATE VIEW "R12F5FSupplierReturnEvent" AS

WITH f5f_result AS MATERIALIZED (
SELECT

    'SUPPLIER_RETURN_GRNI'::text AS "eventType",

    e."costEventId" AS "sourceId",

    e."locationId",

    e."eventAt"::timestamp(3) AS "eventAt",

    e."actorId",

    e."documentReference"::text AS reference,

    e.amount::numeric,

    0::numeric AS "secondaryAmount",

    'PROCUREMENT'::text AS channel,

    'UNBILLED_QUARANTINE_RETURN'::text AS category,

    CASE

        WHEN NOT EXISTS (

            SELECT 1

            FROM "R12F5FQuarantineReceipt" q

            WHERE q."receiptId"=e."receiptId"

        )

        THEN 'FULL_QUARANTINE_RECONCILIATION_REQUIRED'

        WHEN NOT EXISTS (

            SELECT 1

            FROM "R12AccountingPostedEvent" p

            WHERE p."eventType"='PROCUREMENT_RECEIPT'

              AND p."sourceId"=e."receiptId"

              AND p."locationId"=e."locationId"

        )

        THEN 'QUARANTINE_RECEIPT_JOURNAL_REQUIRED'

        ELSE 'EVIDENCE_PRESENT'

    END::text AS "evidenceState"

FROM "R12F5FReturnEvidence" e
)
SELECT * FROM f5f_result;

-- =====================================================
-- EXTEND THE EXISTING ECONOMIC EVENT REGISTER
-- =====================================================



CREATE VIEW "R12F5FCoreEvent" AS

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

CREATE OR REPLACE VIEW "R12AccountingEventRegister" AS

SELECT *
FROM "R12F5FCoreEvent"

UNION ALL

SELECT
 a."eventType",
 a."sourceId",
 a."locationId",
 a."eventAt"::timestamp(3),
 a."actorId",
 a.reference,
 a.amount,
 a."secondaryAmount",
 a.channel,
 a.category,

 CASE
  WHEN a."eventType"='PROCUREMENT_RECEIPT'

   AND EXISTS (
    SELECT 1
    FROM "R12F5FQuarantineReceipt" q
    WHERE q."receiptId"=a."sourceId"
      AND q."locationId"=a."locationId"
   )

  THEN 'EVIDENCE_PRESENT'

  ELSE a."evidenceState"

 END::text AS "evidenceState"

FROM "R12AccountingAdditionalEvent" a

UNION ALL
SELECT * FROM "R12AccountingRetailTransferEvent"

UNION ALL
SELECT * FROM "R12AccountingSettlementEvent"

UNION ALL
SELECT * FROM "R12AccountingValuationEvent"

UNION ALL
SELECT * FROM "R12CommercialAccountingEvent"

UNION ALL
SELECT * FROM "R12F5ECostAllocationEvent"

UNION ALL

SELECT *
FROM "R12F5FSupplierReturnEvent";



-- =====================================================
-- QUARANTINE AND SUPPLIER RETURN JOURNAL LINES
-- =====================================================

CREATE VIEW "R12F5FQuarantineAccountingLine" AS

WITH f5f_result AS MATERIALIZED (
SELECT

    'PROCUREMENT_RECEIPT'::text AS "eventType",

    q."receiptId" AS "sourceId",

    q."locationId",

    q."postedAt"::timestamp(3) AS "eventAt",

    x."lineNumber",

    x."accountRole",

    x.debit,

    x.credit

FROM "R12F5FQuarantineReceipt" q

CROSS JOIN LATERAL (

    VALUES

    (
        1,

        'QUARANTINED_INVENTORY'::text,

        q."acquisitionValue"::numeric,

        0::numeric
    ),

    (
        2,

        'GOODS_RECEIVED_NOT_INVOICED'::text,

        0::numeric,

        q."acquisitionValue"::numeric
    )

) x("lineNumber","accountRole",debit,credit)

UNION ALL

SELECT

    e."eventType",

    e."sourceId",

    e."locationId",

    e."eventAt",

    x."lineNumber",

    x."accountRole",

    x.debit,

    x.credit

FROM "R12F5FSupplierReturnEvent" e

CROSS JOIN LATERAL (

    VALUES

    (
        1,

        'GOODS_RECEIVED_NOT_INVOICED'::text,

        e.amount,

        0::numeric
    ),

    (
        2,

        'QUARANTINED_INVENTORY'::text,

        0::numeric,

        e.amount
    )

) x("lineNumber","accountRole",debit,credit)

WHERE e."evidenceState"='EVIDENCE_PRESENT'
)
SELECT * FROM f5f_result;



CREATE VIEW "R12F5FCoreLine" AS

WITH amounts AS (

    SELECT

        e.*,

        ROUND(e."amount",2) AS "money",

        ROUND(e."secondaryAmount",2) AS "secondaryMoney"

    FROM "R12F5FCoreEvent" e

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

CREATE OR REPLACE VIEW "R12AccountingProposedLine" AS

SELECT *
FROM "R12F5FCoreLine"

UNION ALL

SELECT l.*

FROM "R12AccountingAdditionalLine" l

WHERE NOT (

 l."eventType"='PROCUREMENT_RECEIPT'

 AND EXISTS (

  SELECT 1

  FROM "R12F5FQuarantineReceipt" q

  WHERE q."receiptId"=l."sourceId"

    AND q."locationId"=l."locationId"

 )

)

UNION ALL
SELECT * FROM "R12AccountingRetailTransferLine"

UNION ALL
SELECT * FROM "R12AccountingSettlementLine"

UNION ALL
SELECT * FROM "R12AccountingValuationLine"

UNION ALL
SELECT * FROM "R12CommercialAccountingLine"

UNION ALL
SELECT * FROM "R12F5ECostAllocationLine"

UNION ALL

SELECT *
FROM "R12F5FQuarantineAccountingLine";



-- =====================================================
-- EXTEND SUPPORTED ACCOUNTING EVENT TYPES
-- =====================================================

DO $block$
DECLARE

    expression text;

    cname text :=
        'R12AccountingPostingReview_eventType_check';

BEGIN

    SELECT pg_get_expr(c.conbin,c.conrelid)

    INTO STRICT expression

    FROM pg_constraint c

    WHERE c.conrelid=
        '"R12AccountingPostingReview"'::regclass

      AND c.conname=cname

      AND c.contype='c';

    IF position(
        'COMMERCIAL_COGS_ALLOCATION' IN expression
    )=0 THEN

        RAISE EXCEPTION
            'Unexpected accounting constraint baseline';

    END IF;

    EXECUTE format(

        'ALTER TABLE "R12AccountingPostingReview"
         DROP CONSTRAINT %I',

        cname

    );

    EXECUTE format(

        'ALTER TABLE "R12AccountingPostingReview"
         ADD CONSTRAINT %I CHECK (

           (%s)

           OR "eventType"=''SUPPLIER_RETURN_GRNI''

         )',

        cname,

        expression

    );

END;
$block$;

-- =====================================================
-- INDEPENDENT QUARANTINE POSTING PROTECTION
-- =====================================================

CREATE FUNCTION r12_f5f_return_posting_guard()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

DECLARE

    r "R12AccountingPostingReview"%ROWTYPE;

    q RECORD;

    e RECORD;

    original RECORD;

    related TEXT[];

    recognized NUMERIC;

    returned NUMERIC;

BEGIN

    IF NEW.decision<>'POSTED' THEN
        RETURN NEW;
    END IF;

    SELECT *

    INTO STRICT r

    FROM "R12AccountingPostingReview"

    WHERE id=NEW."reviewId";

    IF r."eventType"='PROCUREMENT_RECEIPT'

       AND EXISTS (

           SELECT 1

           FROM "R12F5FQuarantineReceipt"

           WHERE "receiptId"=r."sourceId"

             AND "locationId"=r."locationId"

       )

    THEN

        SELECT *

        INTO STRICT q

        FROM "R12F5FQuarantineReceipt"

        WHERE "receiptId"=r."sourceId"

          AND "locationId"=r."locationId";

        IF position(

            lower(q."receiptNumber")

            IN lower(NEW.note)

        )=0 THEN

            RAISE EXCEPTION
                'Include original quarantine receipt reference';

        END IF;

        IF r."accountMap"->>'QUARANTINED_INVENTORY'
            IS NULL

        THEN

            RAISE EXCEPTION
                'Dedicated quarantined inventory account required';

        END IF;

        IF EXISTS (

            SELECT 1

            FROM "SupplierInvoice" i

            WHERE i."purchaseOrderId"=q."orderId"

        ) THEN

            RAISE EXCEPTION
                'Legacy supplier liability requires reconciliation';

        END IF;

        RETURN NEW;

    END IF;

    IF r."eventType"<>'SUPPLIER_RETURN_GRNI' THEN
        RETURN NEW;
    END IF;

    IF current_setting('transaction_isolation')
        <>'serializable'
    THEN
        RAISE EXCEPTION
            'Serializable supplier return accounting required';
    END IF;

    SELECT *

    INTO STRICT e

    FROM "R12F5FReturnEvidence"

    WHERE "costEventId"=r."sourceId"

      AND "locationId"=r."locationId";

    SELECT *

    INTO STRICT q

    FROM "R12F5FQuarantineReceipt"

    WHERE "receiptId"=e."receiptId"

      AND "locationId"=r."locationId";

    PERFORM pg_advisory_xact_lock(

        hashtext(

            'r12-f5f-receipt:'||
            q."receiptId"::text

        )

    );

    IF NEW."decidedById"=e."claimCreatorId"

       OR NEW."decidedById"=e."actorId"

    THEN

        RAISE EXCEPTION
            'Independent financial supplier return approval required';

    END IF;

    IF position(

        lower(e."documentReference")

        IN lower(r.note)

    )=0

    OR position(

        lower(e."documentReference")

        IN lower(NEW.note)

    )=0 THEN

        RAISE EXCEPTION
            'Physical return document reference required in both notes';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "SupplierInvoice" i

        WHERE i."purchaseOrderId"=e."orderId"

    ) THEN

        RAISE EXCEPTION
            'Legacy supplier invoice requires financial reconciliation';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "R12SupplierInvoiceAllocation" a

        JOIN "ProcurementGoodsReceiptLine" rl

          ON rl.id=a."receiptLineId"

        WHERE rl."receiptId"=e."receiptId"

    ) THEN

        RAISE EXCEPTION
            'Receipt invoice allocation prevents unbilled return treatment';

    END IF;

    SELECT *

    INTO STRICT original

    FROM "R12AccountingPostedEvent"

    WHERE "eventType"='PROCUREMENT_RECEIPT'

      AND "sourceId"=e."receiptId"

      AND "locationId"=r."locationId";

    IF original."accountMap"->>
           'QUARANTINED_INVENTORY'

       IS DISTINCT FROM

       r."accountMap"->>
           'QUARANTINED_INVENTORY'

       OR original."accountMap"->>
           'GOODS_RECEIVED_NOT_INVOICED'

       IS DISTINCT FROM

       r."accountMap"->>
           'GOODS_RECEIVED_NOT_INVOICED'

    THEN

        RAISE EXCEPTION
            'Original quarantine and GRNI account mappings required';

    END IF;

    SELECT coalesce(sum(credit-debit),0)

    INTO recognized

    FROM "FinanceJournalLine"

    WHERE "journalId"=original."journalId"

      AND "accountCode"=

          r."accountMap"->>
              'GOODS_RECEIVED_NOT_INVOICED';

    IF recognized<>q."acquisitionValue" THEN

        RAISE EXCEPTION
            'Original GRNI journal does not reconcile';

    END IF;

    IF (

        SELECT coalesce(sum(debit-credit),0)

        FROM "FinanceJournalLine"

        WHERE "journalId"=original."journalId"

          AND "accountCode"=

              r."accountMap"->>
                  'QUARANTINED_INVENTORY'

    )<>recognized THEN

        RAISE EXCEPTION
            'Original quarantine inventory journal does not reconcile';

    END IF;

    related := ARRAY[

        e."costEventId"::text,

        e."movementId"::text,

        e."dispositionId"::text,

        e."claimId"::text,

        e."receiptId"::text,

        e."orderId"::text

    ];

    PERFORM r12_accounting_assert_no_legacy_source(

        r."locationId",

        related

    );

    SELECT coalesce(sum(x.amount),0)

    INTO returned

    FROM "R12F5FReturnEvidence" x

    JOIN "R12AccountingPostedEvent" p

      ON p."eventType"='SUPPLIER_RETURN_GRNI'

      AND p."sourceId"=x."costEventId"

      AND p."locationId"=x."locationId"

    WHERE x."receiptId"=e."receiptId";

    IF returned>recognized THEN

        RAISE EXCEPTION
            'Financial return exceeds original quarantine receipt accrual';

    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5f_return_posting_guard_trigger

AFTER INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_f5f_return_posting_guard();

-- =====================================================
-- HISTORICAL COMMERCIAL PAYMENT RECONCILIATION
-- =====================================================

CREATE FUNCTION r12_f5f_assert_historical_payment(

    c "R12FinanceCompletionCase",

    p_approver UUID,

    p_note TEXT

)

RETURNS VOID

LANGUAGE plpgsql

AS $function$

DECLARE

    d "R12CommercialDocument"%ROWTYPE;

    parent RECORD;

    j RECORD;

BEGIN

    SELECT *

    INTO STRICT d

    FROM "R12CommercialDocument"

    WHERE id=c."sourceId"

      AND kind=c."sourceType"

      AND "locationId"=c."locationId"

      AND "voidedAt" IS NULL;

    SELECT *

    INTO STRICT parent

    FROM "R12F5DPayableEvidence"

    WHERE "parentId"=d."parentId"

      AND "parentJournalId"=d."parentJournalId"

      AND "locationId"=d."locationId";

    SELECT *

    INTO STRICT j

    FROM "FinanceJournal"

    WHERE id=c."candidateJournalId"

      AND "locationId"=c."locationId";

    IF j.status::text<>'POSTED'

       OR j."reversedAt" IS NOT NULL

       OR lower(btrim(j."sourceId"))

          IS DISTINCT FROM d.id::text

       OR starts_with(
           upper(j."sourceType"),
           'R12_ACCOUNTING_'
       )

       OR starts_with(
           upper(j."sourceType"),
           'POS_CORRECTION'
       )

       OR j."createdAt"<d."economicAt"

    THEN

        RAISE EXCEPTION
            'Eligible existing document-linked journal required';

    END IF;

    IF c."accountMap"->>parent."accountRole"

       IS DISTINCT FROM parent."accountCode"

    THEN

        RAISE EXCEPTION
            'Historical settlement must use original payable account';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "R12AccountingReviewRegister" r

        WHERE r."sourceId"=d.id

          AND r."eventType"=d.kind

          AND r."locationId"=d."locationId"

          AND r.status IN ('PENDING','POSTED')

    ) THEN

        RAISE EXCEPTION
            'Competing accounting review or posting exists';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "FinanceJournal" other

        WHERE other."locationId"=d."locationId"

          AND lower(btrim(other."sourceId"))=

              d.id::text

          AND other.id<>j.id

    ) THEN

        RAISE EXCEPTION
            'Multiple journals reference the commercial document';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "FinancePostingBatch" b

        WHERE b."locationId"=d."locationId"

          AND b."sourceId"=d.id

    ) THEN

        RAISE EXCEPTION
            'Competing financial posting batch requires reconciliation';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "SupplierPaymentSettlement" s

        WHERE lower(btrim(s."bankReference"))=

              lower(btrim(d.reference))

    ) THEN

        RAISE EXCEPTION
            'Competing legacy supplier bank reference';

    END IF;

    IF position(

        lower(btrim(d.reference))

        IN lower(c.note)

    )=0

    OR position(

        lower(btrim(d."evidenceReference"))

        IN lower(c.note)

    )=0 THEN

        RAISE EXCEPTION
            'Actual bank and evidence references required';

    END IF;

    IF p_approver IS NOT NULL THEN

        IF p_approver=d."recordedById"

           OR p_approver=j."createdById"

           OR p_approver=c."preparedById"

        THEN

            RAISE EXCEPTION
                'Independent historical payment approval required';

        END IF;

        IF position(

            lower(btrim(d.reference))

            IN lower(p_note)

        )=0

        OR position(

            lower(btrim(d."evidenceReference"))

            IN lower(p_note)

        )=0 THEN

            RAISE EXCEPTION
                'Historical approval evidence references required';

        END IF;

    END IF;

    -- Existing F4 validation also verifies exact
    -- journal account codes, amounts and event dates.

END;

$function$;

-- Replace the blanket F5D historical restriction only
-- for supported, existing document-linked payments.

CREATE OR REPLACE FUNCTION r12_f5d_historical_guard()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

BEGIN

    IF NEW.kind<>'HISTORICAL_MATCH' THEN
        RETURN NEW;
    END IF;

    IF NEW."sourceType"='SUPPLIER_CREDIT_NOTE' THEN

        RAISE EXCEPTION
            'Supplier credits require authoritative cost allocation';

    END IF;

    IF NEW."sourceType" IN (

        'DIRECT_SUPPLIER_SETTLEMENT',

        'LANDED_COST_SETTLEMENT'

    ) THEN

        PERFORM r12_f5f_assert_historical_payment(

            NEW,

            NULL::uuid,

            NULL::text

        );

    END IF;

    RETURN NEW;

END;

$function$;

CREATE FUNCTION r12_f5f_historical_case_guard()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

BEGIN

    IF NEW.kind='HISTORICAL_MATCH'

       AND (

           NEW."sourceType"='SUPPLIER_RETURN_GRNI'

           OR (

               NEW."sourceType"='PROCUREMENT_RECEIPT'

               AND EXISTS (

                   SELECT 1

                   FROM "R12F5FQuarantineReceipt" q

                   WHERE q."receiptId"=NEW."sourceId"

                     AND q."locationId"=NEW."locationId"

               )

           )

       )

    THEN

        RAISE EXCEPTION
            'Quarantine return accounting requires authoritative posting';

    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5f_historical_case_guard_trigger

BEFORE INSERT

ON "R12FinanceCompletionCase"

FOR EACH ROW

EXECUTE FUNCTION r12_f5f_historical_case_guard();

CREATE FUNCTION r12_f5f_historical_decision_guard()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

DECLARE

    c "R12FinanceCompletionCase"%ROWTYPE;

BEGIN

    IF NEW.decision<>'ACCEPTED' THEN
        RETURN NEW;
    END IF;

    SELECT *

    INTO STRICT c

    FROM "R12FinanceCompletionCase"

    WHERE id=NEW."caseId";

    IF c.kind='HISTORICAL_MATCH'

       AND c."sourceType" IN (

           'DIRECT_SUPPLIER_SETTLEMENT',

           'LANDED_COST_SETTLEMENT'

       )

    THEN

        IF current_setting('transaction_isolation')
            <>'serializable'
        THEN

            RAISE EXCEPTION
                'Serializable historical reconciliation required';

        END IF;

        PERFORM pg_advisory_xact_lock(

            hashtext(

                'r12-f5f-history:'||

                c."sourceId"::text

            )

        );

        IF lower(btrim(NEW."documentReference"))

           IS DISTINCT FROM

           lower(btrim(c."documentReference"))

        THEN

            RAISE EXCEPTION
                'Independent approval must use the same supporting evidence';

        END IF;

        PERFORM r12_f5f_assert_historical_payment(

            c,

            NEW."decidedById",

            NEW.note

        );

    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5f_historical_decision_guard_trigger

AFTER INSERT

ON "R12FinanceCompletionDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_f5f_historical_decision_guard();

-- =====================================================
-- PROTECT HISTORICALLY RECOGNIZED COMMERCIAL DOCUMENTS
-- =====================================================

CREATE FUNCTION r12_f5f_document_history_guard()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

BEGIN

    IF EXISTS (

        SELECT 1

        FROM "R12FinanceCompletionCase" c

        LEFT JOIN "R12FinanceCompletionDecision" d

          ON d."caseId"=c.id

        WHERE c.kind='HISTORICAL_MATCH'

          AND c."sourceId"=OLD.id

          AND c."sourceType"=OLD.kind

          AND c."locationId"=OLD."locationId"

          AND (

              d."caseId" IS NULL

              OR d.decision='ACCEPTED'

          )

    ) THEN

        RAISE EXCEPTION
            'Pending or accepted historical reconciliation prevents cancellation';

    END IF;

    IF TG_OP='DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5f_document_history_guard_trigger

BEFORE UPDATE OR DELETE

ON "R12CommercialDocument"

FOR EACH ROW

EXECUTE FUNCTION r12_f5f_document_history_guard();

-- =====================================================
-- PROTECT VERIFIED HISTORICAL JOURNALS
-- =====================================================

CREATE FUNCTION r12_f5f_assert_history_immutable(

    p_journal UUID

)

RETURNS VOID

LANGUAGE plpgsql

AS $function$

BEGIN

    IF EXISTS (

        SELECT 1

        FROM "R12FinanceCompletionCase" c

        JOIN "R12FinanceCompletionDecision" d

          ON d."caseId"=c.id

          AND d.decision='ACCEPTED'

        WHERE c.kind='HISTORICAL_MATCH'

          AND c."candidateJournalId"=p_journal

          AND c."sourceType" IN (

              'DIRECT_SUPPLIER_SETTLEMENT',

              'LANDED_COST_SETTLEMENT'

          )

    ) THEN

        RAISE EXCEPTION
            'Reconciled historical commercial journal is immutable';

    END IF;

END;

$function$;

CREATE FUNCTION r12_f5f_journal_history_guard()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

BEGIN

    PERFORM r12_f5f_assert_history_immutable(OLD.id);

    IF TG_OP='DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5f_journal_history_guard_trigger

BEFORE UPDATE OR DELETE

ON "FinanceJournal"

FOR EACH ROW

EXECUTE FUNCTION r12_f5f_journal_history_guard();

CREATE FUNCTION r12_f5f_line_history_guard()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

BEGIN

    IF TG_OP IN ('UPDATE','DELETE') THEN

        PERFORM r12_f5f_assert_history_immutable(

            OLD."journalId"

        );

    END IF;

    IF TG_OP IN ('INSERT','UPDATE') THEN

        PERFORM r12_f5f_assert_history_immutable(

            NEW."journalId"

        );

    END IF;

    IF TG_OP='DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5f_line_history_guard_trigger

BEFORE INSERT OR UPDATE OR DELETE

ON "FinanceJournalLine"

FOR EACH ROW

EXECUTE FUNCTION r12_f5f_line_history_guard();

-- =====================================================
-- HISTORICAL SETTLEMENT REGISTER
-- =====================================================

CREATE VIEW "R12F5FHistoricalSettlementRegister" AS

WITH f5f_result AS MATERIALIZED (
SELECT

    h."caseId",

    h."locationId",

    h."eventType",

    h."sourceId",

    h."journalId",

    h."journalAt"::timestamp(3) AS "journalAt",

    h."verifiedAt"::timestamp(3) AS "verifiedAt",

    d."decidedById"

FROM "R12VerifiedHistoricalMatch" h

JOIN "R12FinanceCompletionDecision" d

    ON d."caseId"=h."caseId"

WHERE h."eventType" IN (

    'DIRECT_SUPPLIER_SETTLEMENT',

    'LANDED_COST_SETTLEMENT'

)
)
SELECT * FROM f5f_result;

-- Preserve the exact existing commercial register
-- column contract, including timestamp precision.

CREATE OR REPLACE VIEW "R12CommercialDocumentRegister" AS

SELECT

    d.*,

    coalesce(p."journalId",h."journalId")
        AS "journalId",

    coalesce(

        p."postedAt",

        h."journalAt"

    )::timestamp(3) AS "postedAt",

    coalesce(

        p."decidedById",

        h."decidedById"

    ) AS "decidedById",

    CASE

        WHEN d."voidedAt" IS NOT NULL

            THEN 'VOIDED'

        WHEN p."journalId" IS NOT NULL

          OR h."journalId" IS NOT NULL

            THEN 'POSTED'

        WHEN EXISTS (

            SELECT 1

            FROM "R12FinanceCompletionCase" c

            JOIN "R12FinanceCompletionDecision" x

              ON x."caseId"=c.id

              AND x.decision='ACCEPTED'

            WHERE c.kind='HISTORICAL_MATCH'

              AND c."sourceId"=d.id

              AND c."sourceType"=d.kind

              AND c."locationId"=d."locationId"

        )

            THEN 'RECONCILIATION_REQUIRED'

        WHEN EXISTS (

            SELECT 1

            FROM "R12AccountingReviewRegister" r

            WHERE r."sourceId"=d.id

              AND r."eventType"=d.kind

              AND r."locationId"=d."locationId"

              AND r.status='PENDING'

        )

            THEN 'PENDING_REVIEW'

        ELSE 'REGISTERED'

    END::text AS status

FROM "R12CommercialDocument" d

LEFT JOIN "R12AccountingPostedEvent" p

    ON p."eventType"=d.kind

    AND p."sourceId"=d.id

    AND p."locationId"=d."locationId"

LEFT JOIN "R12F5FHistoricalSettlementRegister" h

    ON h."eventType"=d.kind

    AND h."sourceId"=d.id

    AND h."locationId"=d."locationId";

-- Existing R12F5DPayableRegister automatically
-- incorporates the verified historical POSTED status.

-- =====================================================
-- SUPPLIER RETURN FINANCIAL RECONCILIATION
-- =====================================================

CREATE VIEW "R12F5FSupplierReturnRegister" AS

WITH f5f_result AS MATERIALIZED (
SELECT

    e.*,

    p."journalId",

    p."postedAt",

    p."decidedById",

    CASE

        WHEN p."journalId" IS NOT NULL

            THEN 'POSTED'

        WHEN q."receiptId" IS NULL

            THEN 'ALLOCATION_REQUIRED'

        ELSE 'AWAITING_ACCOUNTING'

    END::text AS status

FROM "R12F5FReturnEvidence" e

LEFT JOIN "R12F5FQuarantineReceipt" q

    ON q."receiptId"=e."receiptId"

LEFT JOIN "R12AccountingPostedEvent" p

    ON p."eventType"='SUPPLIER_RETURN_GRNI'

    AND p."sourceId"=e."costEventId"

    AND p."locationId"=e."locationId"
)
SELECT * FROM f5f_result;

CREATE VIEW "R12F5FResolvedReturnClaim" AS

WITH f5f_result AS MATERIALIZED (
SELECT

    c.id AS "claimId",

    po."warehouseId" AS "locationId",

    c."claimNumber",

    c."supplierReference",

    c."claimedAmount"::numeric AS amount

FROM "ProcurementSupplierClaim" c

JOIN "PurchaseOrder" po

    ON po.id=c."orderId"

WHERE c.type::text='PURCHASE_RETURN'

  AND c.status::text IN (
      'SUPPLIER_ACCEPTED',
      'RESOLVED'
  )

  AND length(btrim(coalesce(
      c."supplierReference",''
  )))>=3

  AND EXISTS (

      SELECT 1

      FROM "ProcurementSupplierClaimLine" cl

      WHERE cl."claimId"=c.id

  )

  AND NOT EXISTS (

      SELECT 1

      FROM "ProcurementSupplierClaimLine" cl

      WHERE cl."claimId"=c.id

        AND NOT EXISTS (

            SELECT 1

            FROM "R12F5FSupplierReturnRegister" r

            WHERE r."claimLineId"=cl.id

              AND r."claimId"=c.id

              AND r."locationId"=po."warehouseId"

              AND r.quantity=cl.quantity

              AND r.amount=cl."claimedAmount"

              AND r.status='POSTED'

        )

  )

  AND (

      SELECT coalesce(sum(r.amount),0)

      FROM "R12F5FSupplierReturnRegister" r

      WHERE r."claimId"=c.id

        AND r.status='POSTED'

  )=c."claimedAmount"
)
SELECT * FROM f5f_result;

-- =====================================================
-- CLEAR ONLY RECONCILED FINANCIAL EXCEPTIONS
-- =====================================================

DO $block$
DECLARE d text;
BEGIN

    d := regexp_replace(

        pg_get_viewdef(
            '"R12AccountingUnresolvedEvidence"'::regclass,
            false
        ),

        ';[[:space:]]*$',''

    );

    EXECUTE

        'CREATE OR REPLACE VIEW '

        || '"R12AccountingUnresolvedEvidence" AS

        SELECT u.*

        FROM ('||d||') u

        WHERE NOT (

            (

                u."sourceType"=''INVENTORY_VALUATION''

                AND u.exception=
                    ''SUPPLIER_RETURN_FINANCIAL_ALLOCATION_REQUIRED''

                AND EXISTS (

                    SELECT 1

                    FROM "R12F5FSupplierReturnRegister" r

                    WHERE r."costEventId"=u."sourceId"

                      AND r."locationId"=u."locationId"

                      AND r.status=''POSTED''

                )

            )

            OR

            (

                u."sourceType"=''SUPPLIER_CLAIM''

                AND EXISTS (

                    SELECT 1

                    FROM "R12F5FResolvedReturnClaim" c

                    WHERE c."claimId"=u."sourceId"

                      AND c."locationId"=u."locationId"

                )

            )

        )

        UNION ALL

        SELECT

            ''HISTORICAL_COMMERCIAL_PAYMENT''::text,

            d.id,

            d."locationId",

            d.reference::text,

            d.amount::numeric,

            d."economicAt"::timestamp(3),

            ''HISTORICAL_SETTLEMENT_EVIDENCE_CHANGED''::text

        FROM "R12CommercialDocumentRegister" d

        WHERE d.status=''RECONCILIATION_REQUIRED''';

END;
$block$;

-- =====================================================
-- PERIOD CLOSING PROTECTION
-- =====================================================

CREATE FUNCTION r12_f5f_period_guard()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

BEGIN

    IF EXISTS (

        SELECT 1

        FROM "R12F5FSupplierReturnRegister" r

        WHERE r."locationId"=NEW."locationId"

          AND r."eventAt"<NEW."periodEnd"

          AND (

              r."postedAt" IS NULL

              OR r."postedAt">=NEW."periodEnd"

          )

    ) THEN

        RAISE EXCEPTION
            'Supplier return journals must be recognized within the closing period';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "R12F5FQuarantineReceipt" q

        LEFT JOIN "R12AccountingPostedEvent" p

          ON p."eventType"='PROCUREMENT_RECEIPT'

          AND p."sourceId"=q."receiptId"

          AND p."locationId"=q."locationId"

        WHERE q."locationId"=NEW."locationId"

          AND q."postedAt"<NEW."periodEnd"

          AND (

              p."postedAt" IS NULL

              OR p."postedAt">=NEW."periodEnd"

          )

    ) THEN

        RAISE EXCEPTION
            'Quarantine receipt journal remains outstanding for the closing period';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "R12F5FHistoricalSettlementRegister" h

        JOIN "R12CommercialDocument" d

          ON d.id=h."sourceId"

        WHERE h."locationId"=NEW."locationId"

          AND d."economicAt"<NEW."periodEnd"

          AND h."journalAt">=NEW."periodEnd"

    ) THEN

        RAISE EXCEPTION
            'Historical settlement journal falls outside the closing period';

    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5f_period_guard_trigger

BEFORE INSERT

ON "FinancePeriodLock"

FOR EACH ROW

EXECUTE FUNCTION r12_f5f_period_guard();



-- =====================================================
-- R12-F.5F READINESS PLANNING ISOLATION
-- =====================================================

CREATE FUNCTION public.r12_f5f_readiness_events()

RETURNS SETOF public."R12AccountingEventRegister"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

AS $readiness_events$

BEGIN

    RETURN QUERY EXECUTE

        'SELECT *
         FROM public."R12AccountingEventRegister"';

END;

$readiness_events$;


CREATE FUNCTION public.r12_f5f_readiness_lines()

RETURNS SETOF public."R12AccountingProposedLine"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

AS $readiness_lines$

BEGIN

    RETURN QUERY EXECUTE

        'SELECT *
         FROM public."R12AccountingProposedLine"';

END;

$readiness_lines$;


CREATE VIEW "R12F5FReadinessEventInput" AS

SELECT *

FROM public.r12_f5f_readiness_events();


CREATE VIEW "R12F5FReadinessLineInput" AS

SELECT *

FROM public.r12_f5f_readiness_lines();


-- Preserve the authoritative existing readiness SQL.
-- Replace only its two complex query inputs.

DO $readiness_rebuild$

DECLARE

    d TEXT;

    old_d TEXT;

BEGIN

    d := regexp_replace(

        pg_get_viewdef(

            '"R12AccountingReadiness"'::regclass,

            false

        ),

        ';[[:space:]]*$',

        ''

    );

    old_d := d;

    IF position(

        '"R12AccountingEventRegister"' IN d

    )=0

    OR position(

        '"R12AccountingProposedLine"' IN d

    )=0

    THEN

        RAISE EXCEPTION
            'Unexpected accounting readiness dependency contract';

    END IF;

    d := replace(

        d,

        '"R12AccountingEventRegister"',

        '"R12F5FReadinessEventInput"'

    );

    d := replace(

        d,

        '"R12AccountingProposedLine"',

        '"R12F5FReadinessLineInput"'

    );

    IF d=old_d THEN

        RAISE EXCEPTION
            'Readiness dependency correction not applied';

    END IF;

    EXECUTE

        'CREATE OR REPLACE VIEW "R12AccountingReadiness" AS '

        || d;

END;

$readiness_rebuild$;


-- =====================================================
-- DOCUMENT-SPECIFIC HISTORICAL EVENT LOOKUPS
-- =====================================================

CREATE FUNCTION public.r12_f5f_historical_event(

    p_type TEXT,

    p_source UUID,

    p_location UUID

)

RETURNS SETOF public."R12AccountingEventRegister"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

AS $historical_event$

BEGIN

    RETURN QUERY EXECUTE

        'SELECT e.*

         FROM public."R12AccountingEventRegister" e

         WHERE e."eventType"=$1

           AND e."sourceId"=$2

           AND e."locationId"=$3'

    USING

        p_type,

        p_source,

        p_location;

END;

$historical_event$;


DO $historical_rebuild$

DECLARE

    d TEXT;

    old_d TEXT;

    anchor TEXT :=

        'JOIN "R12AccountingEventRegister" e';

    replacement TEXT :=

        'JOIN LATERAL public.r12_f5f_historical_event(

            c."sourceType",

            c."sourceId",

            c."locationId"

        ) e';

BEGIN

    d := regexp_replace(

        pg_get_viewdef(

            '"R12VerifiedHistoricalMatch"'::regclass,

            false

        ),

        ';[[:space:]]*$',

        ''

    );

    old_d := d;

    IF (

        length(d)-length(replace(d,anchor,''))

    ) / length(anchor) <> 1

    THEN

        RAISE EXCEPTION
            'Unexpected historical event join anchor';

    END IF;

    d := replace(

        d,

        anchor,

        replacement

    );

    IF d=old_d THEN

        RAISE EXCEPTION
            'Historical event dependency correction not applied';

    END IF;

    EXECUTE

        'CREATE OR REPLACE VIEW "R12VerifiedHistoricalMatch" AS '

        || d;

END;

$historical_rebuild$;


-- CONSOLIDATED EXECUTION BOUNDARIES


DO $f5f_permission_gate$

BEGIN

 IF EXISTS (

  SELECT 1

  FROM pg_class c

  JOIN pg_namespace n
   ON n.oid=c.relnamespace

  WHERE n.nspname='public'

   AND c.relrowsecurity

 ) THEN

  RAISE EXCEPTION

   'Row-level security requires explicit boundary review';

 END IF;

 IF EXISTS (

  SELECT 1

  FROM pg_class c

  JOIN pg_namespace n
   ON n.oid=c.relnamespace

  WHERE n.nspname='public'

   AND c.relname=ANY(ARRAY['R12AccountingReceiptEvidence','R12F5CLegacySupplierInvoiceEvidence','R12AccountingSupplierInvoiceEvidence','R12LandedCostAccountingEvidence','R12AccountingAdditionalEvent','R12AccountingAdditionalLine','R12RetailReturnAccountingEvidence','R12RetailReturnCostAccountingEvidence','R12RetailRevenueAccountingEvidence','R12TransferAccountingEvidence','R12AccountingRetailTransferEvent','R12ExternalSettlementAccountingEvidence','R12AccountingSettlementEvent','R12AccountingValuationEvent','R12LandedCostLiabilityRegister','R12F5DPayableEvidence','R12CommercialAccountingEvent','R12F5ECostAllocationSource','R12F5ECostAllocationEvent','R12F5FCoreEvent','R12F5FReturnEvidence','R12F5FQuarantineReceipt','R12F5FSupplierReturnEvent','R12AccountingRetailTransferLine','R12F5FQuarantineAccountingLine','R12VerifiedHistoricalMatch','R12CommercialDocumentRegister','R12F5ECostAllocationRegister','R12F5FSupplierReturnRegister','R12AccountingUnresolvedEvidence','R12F5DPayableRegister','R12SupplierInvoiceAllocationRegister']::text[])

   AND (

    pg_get_userbyid(c.relowner)<>current_user

    OR c.relacl IS NOT NULL

    OR c.reloptions IS NOT NULL

   )

 ) THEN

  RAISE EXCEPTION

   'Accounting view privilege contract changed';

 END IF;

END;

$f5f_permission_gate$;




CREATE VIEW public."R12F5FImpl_bb055346f2b93f"

("receiptId", "orderId", "receiptNumber", "locationId", "postedAt", "postedById", "valuedLines", "validCostLines", "acquisitionValue", "landedValue", "capitalizedValue", "quarantinedQuantity")

AS

 SELECT r.id AS "receiptId",
    r."orderId",
    r."receiptNumber",
    po."warehouseId" AS "locationId",
    r."postedAt",
    r."postedById",
    count(*) FILTER (WHERE ((rl."acceptedQty" + rl."quarantinedQty") > 0)) AS "valuedLines",
    count(*) FILTER (WHERE (((rl."acceptedQty" + rl."quarantinedQty") > 0) AND (e."costEventId" IS NOT NULL) AND (e."locationId" = po."warehouseId") AND (e.quantity = (rl."acceptedQty" + rl."quarantinedQty")) AND (e."capitalizedValue" = ((rl."unitCostSnapshot" * ((rl."acceptedQty" + rl."quarantinedQty"))::numeric) + rl."landedCostAllocated")))) AS "validCostLines",
    COALESCE(sum((rl."unitCostSnapshot" * ((rl."acceptedQty" + rl."quarantinedQty"))::numeric)), (0)::numeric) AS "acquisitionValue",
    COALESCE(sum(rl."landedCostAllocated"), (0)::numeric) AS "landedValue",
    COALESCE(sum(e."capitalizedValue"), (0)::numeric) AS "capitalizedValue",
    COALESCE(sum(rl."quarantinedQty"), (0)::bigint) AS "quarantinedQuantity"
   FROM ((("ProcurementGoodsReceipt" r
     JOIN "PurchaseOrder" po ON ((po.id = r."orderId")))
     JOIN "ProcurementGoodsReceiptLine" rl ON ((rl."receiptId" = r.id)))
     LEFT JOIN "InventoryProcurementCapitalizationEvidence" e ON (((e."receiptLineId" = rl.id) AND (e."receiptId" = r.id))))
  WHERE (((r.status)::text = 'POSTED'::text) AND (r."postedAt" IS NOT NULL) AND (r."postedById" IS NOT NULL))
  GROUP BY r.id, r."orderId", r."receiptNumber", po."warehouseId", r."postedAt", r."postedById";


CREATE FUNCTION public."r12_f5f_exec_bb055346f2b93f"()

RETURNS SETOF public."R12F5FImpl_bb055346f2b93f"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_bb055346f2b93f"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_bb055346f2b93f"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12AccountingReceiptEvidence" AS

SELECT

x."receiptId"::uuid AS "receiptId",
x."orderId"::uuid AS "orderId",
x."receiptNumber"::text COLLATE pg_catalog."default" AS "receiptNumber",
x."locationId"::uuid AS "locationId",
x."postedAt"::timestamp(3) without time zone AS "postedAt",
x."postedById"::uuid AS "postedById",
x."valuedLines"::bigint AS "valuedLines",
x."validCostLines"::bigint AS "validCostLines",
x."acquisitionValue"::numeric AS "acquisitionValue",
x."landedValue"::numeric AS "landedValue",
x."capitalizedValue"::numeric AS "capitalizedValue",
x."quarantinedQuantity"::bigint AS "quarantinedQuantity"

FROM public."r12_f5f_exec_bb055346f2b93f"() x;




CREATE VIEW public."R12F5FImpl_48c6b24e2e405a"

("invoiceId", "orderId", "supplierId", "invoiceNumber", "locationId", "invoiceTotal", "invoiceDate", "matchedAt", "reviewedById", "evidenceState")

AS

 SELECT i.id AS "invoiceId",
    i."orderId",
    i."supplierId",
    i."invoiceNumber",
    po."warehouseId" AS "locationId",
    i."invoiceTotal",
    i."invoiceDate",
    m."createdAt" AS "matchedAt",
    m."reviewedById",
        CASE
            WHEN (((i.status)::text <> 'MATCHED'::text) OR ((m.result)::text IS DISTINCT FROM 'MATCHED'::text)) THEN 'INVOICE_MATCH_REVIEW_REQUIRED'::text
            WHEN ((i.currency <> 'PKR'::text) OR (i."taxTotal" <> (0)::numeric) OR (i."discountTotal" <> (0)::numeric)) THEN 'TAX_DISCOUNT_OR_CURRENCY_REVIEW_REQUIRED'::text
            WHEN ((i."invoiceTotal" <= (0)::numeric) OR (i."invoiceTotal" <> i."merchandiseTotal") OR (m."quantityVariance" <> 0) OR (m."amountVariance" <> (0)::numeric) OR (m."expectedAmount" <> i."invoiceTotal") OR (m."invoicedAmount" <> i."invoiceTotal")) THEN 'INVOICE_VALUE_REVIEW_REQUIRED'::text
            WHEN (EXISTS ( SELECT 1
               FROM "ProcurementSupplierInvoice" other
              WHERE ((other."orderId" = i."orderId") AND (other.id <> i.id) AND ((other.status)::text <> 'CANCELLED'::text)))) THEN 'MULTIPLE_INVOICE_ALLOCATION_REQUIRED'::text
            WHEN (NOT (EXISTS ( SELECT 1
               FROM "PurchaseOrderLine" pl
              WHERE (pl."orderId" = i."orderId")))) THEN 'ORDER_LINES_MISSING'::text
            WHEN (EXISTS ( SELECT 1
               FROM (("PurchaseOrderLine" pl
                 LEFT JOIN "ProcurementSupplierInvoiceLine" il ON (((il."orderLineId" = pl.id) AND (il."invoiceId" = i.id))))
                 LEFT JOIN LATERAL ( SELECT COALESCE(sum(rl."acceptedQty"), (0)::bigint) AS accepted,
                        COALESCE(sum(rl."quarantinedQty"), (0)::bigint) AS quarantined,
                        COALESCE(sum(((rl."acceptedQty")::numeric * rl."unitCostSnapshot")), (0)::numeric) AS acquisition
                       FROM ("ProcurementGoodsReceiptLine" rl
                         JOIN "ProcurementGoodsReceipt" r ON ((r.id = rl."receiptId")))
                      WHERE ((rl."orderLineId" = pl.id) AND (r."orderId" = i."orderId") AND ((r.status)::text = 'POSTED'::text))) received ON (true))
              WHERE ((pl."orderId" = i."orderId") AND ((il.id IS NULL) OR (received.quarantined <> 0) OR (received.accepted <> pl."orderedQty") OR (il.quantity <> received.accepted) OR (il."lineTotal" <> received.acquisition) OR (il."lineTotal" <> ((il.quantity)::numeric * il."unitCost")))))) THEN 'RECEIPT_INVOICE_ALLOCATION_REQUIRED'::text
            WHEN (EXISTS ( SELECT 1
               FROM ("ProcurementSupplierInvoiceLine" il
                 JOIN "PurchaseOrderLine" pl ON ((pl.id = il."orderLineId")))
              WHERE ((il."invoiceId" = i.id) AND (pl."orderId" <> i."orderId")))) THEN 'CROSS_ORDER_INVOICE_LINE'::text
            WHEN (COALESCE(( SELECT sum(il."lineTotal") AS sum
               FROM "ProcurementSupplierInvoiceLine" il
              WHERE (il."invoiceId" = i.id)), (0)::numeric) <> i."invoiceTotal") THEN 'INVOICE_LINE_TOTAL_MISMATCH'::text
            WHEN (EXISTS ( SELECT 1
               FROM (("ProcurementDisposition" d
                 JOIN "ProcurementGoodsReceiptLine" rl ON ((rl.id = d."receiptLineId")))
                 JOIN "ProcurementGoodsReceipt" r ON ((r.id = rl."receiptId")))
              WHERE (r."orderId" = i."orderId"))) THEN 'SUPPLIER_DISPOSITION_REVIEW_REQUIRED'::text
            WHEN (NOT (EXISTS ( SELECT 1
               FROM "R12AccountingReceiptEvidence" r
              WHERE (r."orderId" = i."orderId")))) THEN 'RECEIPT_COST_EVIDENCE_MISSING'::text
            WHEN (EXISTS ( SELECT 1
               FROM "R12AccountingReceiptEvidence" r
              WHERE ((r."orderId" = i."orderId") AND ((r."valuedLines" <= 0) OR (r."valuedLines" <> r."validCostLines") OR (r."capitalizedValue" <> (r."acquisitionValue" + r."landedValue")) OR (r."postedAt" > m."createdAt"))))) THEN 'RECEIPT_COST_EVIDENCE_REVIEW_REQUIRED'::text
            WHEN (COALESCE(( SELECT sum(r."acquisitionValue") AS sum
               FROM "R12AccountingReceiptEvidence" r
              WHERE (r."orderId" = i."orderId")), (0)::numeric) <> i."invoiceTotal") THEN 'GRNI_VALUE_MISMATCH'::text
            ELSE 'EVIDENCE_PRESENT'::text
        END AS "evidenceState"
   FROM (("ProcurementSupplierInvoice" i
     JOIN "PurchaseOrder" po ON (((po.id = i."orderId") AND (po."supplierId" = i."supplierId"))))
     LEFT JOIN LATERAL ( SELECT m_1.id,
            m_1."requestId",
            m_1."invoiceId",
            m_1.result,
            m_1."expectedAmount",
            m_1."invoicedAmount",
            m_1."quantityVariance",
            m_1."amountVariance",
            m_1.evidence,
            m_1."reviewedById",
            m_1."createdAt"
           FROM "ProcurementInvoiceMatch" m_1
          WHERE (m_1."invoiceId" = i.id)
          ORDER BY m_1."createdAt" DESC, m_1.id DESC
         LIMIT 1) m ON (true));


CREATE FUNCTION public."r12_f5f_exec_48c6b24e2e405a"()

RETURNS SETOF public."R12F5FImpl_48c6b24e2e405a"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_48c6b24e2e405a"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_48c6b24e2e405a"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5CLegacySupplierInvoiceEvidence" AS

SELECT

x."invoiceId"::uuid AS "invoiceId",
x."orderId"::uuid AS "orderId",
x."supplierId"::uuid AS "supplierId",
x."invoiceNumber"::text COLLATE pg_catalog."default" AS "invoiceNumber",
x."locationId"::uuid AS "locationId",
x."invoiceTotal"::numeric(12,2) AS "invoiceTotal",
x."invoiceDate"::timestamp(3) without time zone AS "invoiceDate",
x."matchedAt"::timestamp(3) without time zone AS "matchedAt",
x."reviewedById"::uuid AS "reviewedById",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_48c6b24e2e405a"() x;




CREATE VIEW public."R12F5FImpl_0f0e2e5ff5ea4a"

("invoiceId", "orderId", "supplierId", "invoiceNumber", "locationId", "invoiceTotal", "invoiceDate", "matchedAt", "reviewedById", "evidenceState")

AS

 SELECT "invoiceId",
    "orderId",
    "supplierId",
    "invoiceNumber",
    "locationId",
    "invoiceTotal",
    "invoiceDate",
    "matchedAt",
    "reviewedById",
        CASE
            WHEN (EXISTS ( SELECT 1
               FROM "R12AccountingPostedEvent" p
              WHERE ((p."eventType" = 'PROCUREMENT_INVOICE'::text) AND (p."sourceId" = old."invoiceId") AND (NOT (EXISTS ( SELECT 1
                       FROM "R12SupplierInvoiceAllocation" a
                      WHERE (a."reviewId" = p."reviewId"))))))) THEN "evidenceState"
            WHEN (EXISTS ( SELECT 1
               FROM ("R12FinanceCompletionCase" c
                 JOIN "R12FinanceCompletionDecision" d ON (((d."caseId" = c.id) AND (d.decision = 'ACCEPTED'::text))))
              WHERE ((c.kind = 'HISTORICAL_MATCH'::text) AND (c."sourceType" = 'PROCUREMENT_INVOICE'::text) AND (c."sourceId" = old."invoiceId")))) THEN "evidenceState"
            WHEN r12_f5c_invoice_eligible("invoiceId") THEN 'EVIDENCE_PRESENT'::text
            ELSE 'RECEIPT_LEVEL_FINANCIAL_ALLOCATION_REQUIRED'::text
        END AS "evidenceState"
   FROM "R12F5CLegacySupplierInvoiceEvidence" old;


CREATE FUNCTION public."r12_f5f_exec_0f0e2e5ff5ea4a"()

RETURNS SETOF public."R12F5FImpl_0f0e2e5ff5ea4a"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_0f0e2e5ff5ea4a"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_0f0e2e5ff5ea4a"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12AccountingSupplierInvoiceEvidence" AS

SELECT

x."invoiceId"::uuid AS "invoiceId",
x."orderId"::uuid AS "orderId",
x."supplierId"::uuid AS "supplierId",
x."invoiceNumber"::text COLLATE pg_catalog."default" AS "invoiceNumber",
x."locationId"::uuid AS "locationId",
x."invoiceTotal"::numeric(12,2) AS "invoiceTotal",
x."invoiceDate"::timestamp(3) without time zone AS "invoiceDate",
x."matchedAt"::timestamp(3) without time zone AS "matchedAt",
x."reviewedById"::uuid AS "reviewedById",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_0f0e2e5ff5ea4a"() x;




CREATE VIEW public."R12F5FImpl_f1a4a13a39a02f"

("costId", "receiptId", "locationId", "orderId", "documentRef", "category", "actorId", "eventAt", "amount", "evidenceState")

AS

 SELECT c.id AS "costId",
    c."receiptId",
    e."locationId",
    e."orderId",
    c."documentRef",
    (c.type)::text AS category,
    c."createdById" AS "actorId",
    e."postedAt" AS "eventAt",
    c.amount,
        CASE
            WHEN ((c.currency <> 'PKR'::text) OR (c.amount <= (0)::numeric) OR (length(btrim(c."documentRef")) < 3)) THEN 'LANDED_COST_DOCUMENT_REVIEW_REQUIRED'::text
            WHEN ((e."valuedLines" <= 0) OR (e."valuedLines" <> e."validCostLines") OR (e."quarantinedQuantity" <> 0) OR (e."capitalizedValue" <> (e."acquisitionValue" + e."landedValue"))) THEN 'LANDED_COST_CAPITALIZATION_REVIEW_REQUIRED'::text
            WHEN (e."landedValue" <> ( SELECT COALESCE(sum(other.amount), (0)::numeric) AS "coalesce"
               FROM "ProcurementLandedCost" other
              WHERE (other."receiptId" = c."receiptId"))) THEN 'LANDED_COST_TOTAL_MISMATCH'::text
            WHEN (EXISTS ( SELECT 1
               FROM (("ProcurementLandedCost" other
                 JOIN "ProcurementGoodsReceipt" r ON ((r.id = other."receiptId")))
                 JOIN "PurchaseOrder" po ON ((po.id = r."orderId")))
              WHERE ((other.id <> c.id) AND ((r.status)::text = 'POSTED'::text) AND (po."warehouseId" = e."locationId") AND (lower(btrim(other."documentRef")) = lower(btrim(c."documentRef")))))) THEN 'DUPLICATE_LANDED_COST_DOCUMENT'::text
            WHEN (NOT (EXISTS ( SELECT 1
               FROM "R12AccountingPostedEvent" p
              WHERE ((p."eventType" = 'PROCUREMENT_RECEIPT'::text) AND (p."sourceId" = c."receiptId") AND (p."locationId" = e."locationId"))))) THEN 'RECEIPT_JOURNAL_REQUIRED'::text
            ELSE 'EVIDENCE_PRESENT'::text
        END AS "evidenceState"
   FROM ("ProcurementLandedCost" c
     JOIN "R12AccountingReceiptEvidence" e ON ((e."receiptId" = c."receiptId")));


CREATE FUNCTION public."r12_f5f_exec_f1a4a13a39a02f"()

RETURNS SETOF public."R12F5FImpl_f1a4a13a39a02f"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_f1a4a13a39a02f"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_f1a4a13a39a02f"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12LandedCostAccountingEvidence" AS

SELECT

x."costId"::uuid AS "costId",
x."receiptId"::uuid AS "receiptId",
x."locationId"::uuid AS "locationId",
x."orderId"::uuid AS "orderId",
x."documentRef"::text COLLATE pg_catalog."default" AS "documentRef",
x."category"::text COLLATE pg_catalog."default" AS "category",
x."actorId"::uuid AS "actorId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."amount"::numeric(12,2) AS "amount",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_f1a4a13a39a02f"() x;




CREATE VIEW public."R12F5FImpl_6f1c4d1c97ac78"

("eventType", "sourceId", "locationId", "eventAt", "actorId", "reference", "amount", "secondaryAmount", "channel", "category", "evidenceState")

AS

 SELECT e."eventType",
    e."sourceId",
    e."locationId",
    e."eventAt",
    e."actorId",
    e.reference,
        CASE
            WHEN (e."eventType" = 'PROCUREMENT_INVOICE'::text) THEN (i."merchandiseTotal" + i."taxTotal")
            ELSE e.amount
        END AS amount,
    e."secondaryAmount",
    e.channel,
    e.category,
        CASE
            WHEN ((e."eventType" = 'SUPPLIER_SETTLEMENT'::text) AND (e."evidenceState" = 'EVIDENCE_PRESENT'::text) AND (NOT (EXISTS ( SELECT 1
               FROM ("SupplierPaymentSettlement" s
                 JOIN "SupplierSettlementReview" v ON ((v."settlementId" = s.id)))
              WHERE ((s.id = e."sourceId") AND ((v.decision)::text = 'VERIFIED'::text) AND (v."warehouseId" = s."warehouseId") AND (v."reviewerId" <> s."recordedById") AND (v."reviewedAt" >= s."createdAt") AND (length(btrim((v."evidenceReference")::text)) > 0)))))) THEN 'SUPPLIER_SETTLEMENT_VERIFICATION_REQUIRED'::text
            ELSE e."evidenceState"
        END AS "evidenceState"
   FROM (( SELECT 'PROCUREMENT_RECEIPT'::text AS "eventType",
            r."receiptId" AS "sourceId",
            r."locationId",
            r."postedAt" AS "eventAt",
            r."postedById" AS "actorId",
            r."receiptNumber" AS reference,
            r."capitalizedValue" AS amount,
            r."landedValue" AS "secondaryAmount",
            'PROCUREMENT'::text AS channel,
            ''::text AS category,
                CASE
                    WHEN (r."quarantinedQuantity" <> 0) THEN 'QUARANTINE_ACCOUNT_ALLOCATION_REQUIRED'::text
                    WHEN ((r."valuedLines" > 0) AND (r."valuedLines" = r."validCostLines") AND (r."capitalizedValue" = (r."acquisitionValue" + r."landedValue"))) THEN 'EVIDENCE_PRESENT'::text
                    ELSE 'RECEIPT_COST_EVIDENCE_REVIEW_REQUIRED'::text
                END AS "evidenceState"
           FROM "R12AccountingReceiptEvidence" r
        UNION ALL
         SELECT 'PROCUREMENT_INVOICE'::text AS "eventType",
            i_1."invoiceId" AS "sourceId",
            i_1."locationId",
            i_1."matchedAt" AS "eventAt",
            i_1."reviewedById" AS "actorId",
            i_1."invoiceNumber" AS reference,
            i_1."invoiceTotal" AS amount,
            (0)::numeric AS "secondaryAmount",
            'PROCUREMENT'::text AS channel,
            ''::text AS category,
            i_1."evidenceState"
           FROM "R12AccountingSupplierInvoiceEvidence" i_1
          WHERE ((i_1."matchedAt" IS NOT NULL) AND (i_1."reviewedById" IS NOT NULL))
        UNION ALL
         SELECT 'SUPPLIER_SETTLEMENT'::text AS "eventType",
            s.id AS "sourceId",
            s."warehouseId" AS "locationId",
            s."settledAt" AS "eventAt",
            s."recordedById" AS "actorId",
            s."bankReference" AS reference,
            s.amount,
            (0)::numeric AS "secondaryAmount",
            'BANK_TRANSFER'::text AS channel,
            ''::text AS category,
                CASE
                    WHEN (link."invoiceId" IS NULL) THEN 'SUPPLIER_INVOICE_LINK_REQUIRED'::text
                    WHEN ((p.id IS NULL) OR ((p.status)::text <> 'APPROVED'::text) OR (p."invoiceId" <> s."invoiceId") OR (p."warehouseId" <> s."warehouseId") OR (p.amount <> s.amount) OR (s.amount <= (0)::numeric) OR (s."settledAt" > s."createdAt")) THEN 'SETTLEMENT_EVIDENCE_REVIEW_REQUIRED'::text
                    WHEN (EXISTS ( SELECT 1
                       FROM "SupplierPaymentSettlement" duplicate
                      WHERE ((duplicate.id <> s.id) AND (lower(TRIM(BOTH FROM duplicate."bankReference")) = lower(TRIM(BOTH FROM s."bankReference")))))) THEN 'DUPLICATE_BANK_REFERENCE_REVIEW'::text
                    ELSE 'EVIDENCE_PRESENT'::text
                END AS "evidenceState"
           FROM (("SupplierPaymentSettlement" s
             LEFT JOIN "SupplierPaymentRequest" p ON ((p.id = s."paymentRequestId")))
             LEFT JOIN "R12AccountingSupplierInvoiceLink" link ON (((link."legacyInvoiceId" = s."invoiceId") AND (link."locationId" = s."warehouseId"))))
        UNION ALL
         SELECT 'RETAIL_COGS'::text AS "eventType",
            s."saleId" AS "sourceId",
            s."locationId",
            s."soldAt" AS "eventAt",
            s."cashierId" AS "actorId",
            s."localSaleId" AS reference,
            s.cost AS amount,
            (0)::numeric AS "secondaryAmount",
            'RETAIL'::text AS channel,
            ''::text AS category,
            s."evidenceState"
           FROM "R12AccountingRetailCostEvidence" s
        UNION ALL
         SELECT 'INVENTORY_LOSS'::text AS "eventType",
            e_1.id AS "sourceId",
            e_1."locationId",
            e_1."createdAt" AS "eventAt",
            e_1."actorId",
            e_1."requestId" AS reference,
            (- e_1."valueDelta") AS amount,
            (0)::numeric AS "secondaryAmount",
            'INVENTORY'::text AS channel,
            ''::text AS category,
                CASE
                    WHEN ((e_1."quantityDelta" < 0) AND (e_1."valueDelta" < (0)::numeric) AND (e_1."actorId" IS NOT NULL) AND (m.id IS NOT NULL) AND (m."locationId" = e_1."locationId") AND (m."variantId" = e_1."variantId") AND (m."quantityDelta" = e_1."quantityDelta") AND ((m.type)::text = 'ADJUSTMENT'::text) AND (m."referenceType" IS DISTINCT FROM 'PROCUREMENT_SUPPLIER_RETURN'::text)) THEN 'EVIDENCE_PRESENT'::text
                    ELSE 'INVENTORY_ADJUSTMENT_REVIEW_REQUIRED'::text
                END AS "evidenceState"
           FROM ("InventoryCostEvent" e_1
             LEFT JOIN "StockMovement" m ON ((m.id = e_1."movementId")))
          WHERE ((e_1.type)::text = 'NEGATIVE_ADJUSTMENT'::text)
        UNION ALL
         SELECT 'PETTY_CASH_VARIANCE'::text AS "eventType",
            c.id AS "sourceId",
            c."locationId",
            g."postedAt" AS "eventAt",
            c."countedById" AS "actorId",
            c."documentReference" AS reference,
            abs(c.variance) AS amount,
            (0)::numeric AS "secondaryAmount",
                CASE
                    WHEN (c.variance < (0)::numeric) THEN 'SHORTAGE'::text
                    ELSE 'OVERAGE'::text
                END AS channel,
            ''::text AS category,
            'EVIDENCE_PRESENT'::text AS "evidenceState"
           FROM ("R12PettyCashCount" c
             JOIN "R12ExpenseGovernanceRegister" g ON (((g."countId" = c.id) AND (g."locationId" = c."locationId"))))
          WHERE ((c.variance <> (0)::numeric) AND (g.kind = 'VARIANCE_REVIEW'::text) AND (g.status = 'POSTED'::text))) e
     LEFT JOIN "ProcurementSupplierInvoice" i ON (((e."eventType" = 'PROCUREMENT_INVOICE'::text) AND (i.id = e."sourceId"))))
UNION ALL
 SELECT 'LANDED_COST_LIABILITY'::text AS "eventType",
    "R12LandedCostAccountingEvidence"."costId" AS "sourceId",
    "R12LandedCostAccountingEvidence"."locationId",
    "R12LandedCostAccountingEvidence"."eventAt",
    "R12LandedCostAccountingEvidence"."actorId",
    "R12LandedCostAccountingEvidence"."documentRef" AS reference,
    ("R12LandedCostAccountingEvidence".amount)::numeric AS amount,
    (0)::numeric AS "secondaryAmount",
    'PROCUREMENT'::text AS channel,
    "R12LandedCostAccountingEvidence".category,
    "R12LandedCostAccountingEvidence"."evidenceState"
   FROM "R12LandedCostAccountingEvidence";


CREATE FUNCTION public."r12_f5f_exec_6f1c4d1c97ac78"()

RETURNS SETOF public."R12F5FImpl_6f1c4d1c97ac78"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_6f1c4d1c97ac78"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_6f1c4d1c97ac78"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12AccountingAdditionalEvent" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."amount"::numeric AS "amount",
x."secondaryAmount"::numeric AS "secondaryAmount",
x."channel"::text COLLATE pg_catalog."default" AS "channel",
x."category"::text COLLATE pg_catalog."default" AS "category",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_6f1c4d1c97ac78"() x;




CREATE VIEW public."R12F5FImpl_a536dd64109dc8"

("eventType", "sourceId", "locationId", "eventAt", "lineNumber", "accountRole", "debit", "credit")

AS

 SELECT old."eventType",
    old."sourceId",
    old."locationId",
    old."eventAt",
    old."lineNumber",
    old."accountRole",
    old.debit,
    old.credit
   FROM ( WITH events AS (
                 SELECT e_1."eventType",
                    e_1."sourceId",
                    e_1."locationId",
                    e_1."eventAt",
                    e_1."actorId",
                    e_1.reference,
                    e_1.amount,
                    e_1."secondaryAmount",
                    e_1.channel,
                    e_1.category,
                    e_1."evidenceState",
                    round(e_1.amount, 2) AS money,
                    round(e_1."secondaryAmount", 2) AS "secondaryMoney"
                   FROM "R12AccountingAdditionalEvent" e_1
                  WHERE ((e_1."evidenceState" = 'EVIDENCE_PRESENT'::text) AND (e_1.amount > (0)::numeric) AND ((e_1."secondaryAmount" >= (0)::numeric) AND (e_1."secondaryAmount" <= e_1.amount)))
                )
         SELECT e."eventType",
            e."sourceId",
            e."locationId",
            e."eventAt",
            l."lineNumber",
            l."accountRole",
            l.debit,
            l.credit
           FROM (events e
             CROSS JOIN LATERAL ( VALUES (1,
                        CASE e."eventType"
                            WHEN 'PROCUREMENT_RECEIPT'::text THEN 'INVENTORY'::text
                            WHEN 'PROCUREMENT_INVOICE'::text THEN 'GOODS_RECEIVED_NOT_INVOICED'::text
                            WHEN 'SUPPLIER_SETTLEMENT'::text THEN 'ACCOUNTS_PAYABLE'::text
                            WHEN 'RETAIL_COGS'::text THEN 'COST_OF_GOODS_SOLD'::text
                            WHEN 'INVENTORY_LOSS'::text THEN 'INVENTORY_LOSS_EXPENSE'::text
                            WHEN 'PETTY_CASH_VARIANCE'::text THEN
                            CASE
                                WHEN (e.channel = 'SHORTAGE'::text) THEN 'CASH_SHORTAGE_EXPENSE'::text
                                ELSE 'PETTY_CASH'::text
                            END
                            ELSE NULL::text
                        END,e.money,(0)::numeric), (2,
                        CASE e."eventType"
                            WHEN 'PROCUREMENT_RECEIPT'::text THEN 'GOODS_RECEIVED_NOT_INVOICED'::text
                            WHEN 'PROCUREMENT_INVOICE'::text THEN 'ACCOUNTS_PAYABLE'::text
                            WHEN 'SUPPLIER_SETTLEMENT'::text THEN 'SUPPLIER_BANK_PAYMENT'::text
                            WHEN 'RETAIL_COGS'::text THEN 'INVENTORY'::text
                            WHEN 'INVENTORY_LOSS'::text THEN 'INVENTORY'::text
                            WHEN 'PETTY_CASH_VARIANCE'::text THEN
                            CASE
                                WHEN (e.channel = 'SHORTAGE'::text) THEN 'PETTY_CASH'::text
                                ELSE 'CASH_OVERAGE_CLEARING'::text
                            END
                            ELSE NULL::text
                        END,(0)::numeric,
                        CASE
                            WHEN (e."eventType" = 'PROCUREMENT_RECEIPT'::text) THEN (e.money - e."secondaryMoney")
                            ELSE e.money
                        END), (3,
                        CASE
                            WHEN (e."eventType" = 'PROCUREMENT_RECEIPT'::text) THEN 'LANDED_COST_CLEARING'::text
                            ELSE NULL::text
                        END,(0)::numeric,
                        CASE
                            WHEN (e."eventType" = 'PROCUREMENT_RECEIPT'::text) THEN e."secondaryMoney"
                            ELSE (0)::numeric
                        END)) l("lineNumber", "accountRole", debit, credit))
          WHERE ((l."accountRole" IS NOT NULL) AND ((l.debit > (0)::numeric) OR (l.credit > (0)::numeric)))) old
  WHERE (old."eventType" <> 'PROCUREMENT_INVOICE'::text)
UNION ALL
 SELECT e."eventType",
    e."sourceId",
    e."locationId",
    e."eventAt",
    x."lineNumber",
    x."accountRole",
    x.debit,
    x.credit
   FROM (("R12AccountingAdditionalEvent" e
     JOIN "ProcurementSupplierInvoice" i ON ((i.id = e."sourceId")))
     CROSS JOIN LATERAL ( VALUES (1,'GOODS_RECEIVED_NOT_INVOICED'::text,(i."merchandiseTotal")::numeric,(0)::numeric), (2,'ACCOUNTS_PAYABLE'::text,(0)::numeric,(i."invoiceTotal")::numeric), (3,'RECOVERABLE_INPUT_TAX'::text,(i."taxTotal")::numeric,(0)::numeric), (4,'PURCHASE_DISCOUNT_CLEARING'::text,(0)::numeric,(i."discountTotal")::numeric)) x("lineNumber", "accountRole", debit, credit))
  WHERE ((e."eventType" = 'PROCUREMENT_INVOICE'::text) AND (e."evidenceState" = 'EVIDENCE_PRESENT'::text) AND ((x.debit > (0)::numeric) OR (x.credit > (0)::numeric)))
UNION ALL
 SELECT e."eventType",
    e."sourceId",
    e."locationId",
    e."eventAt",
    x."lineNumber",
    x."accountRole",
    x.debit,
    x.credit
   FROM ("R12AccountingAdditionalEvent" e
     CROSS JOIN LATERAL ( VALUES (1,'LANDED_COST_CLEARING'::text,e.amount,(0)::numeric), (2,'LANDED_COST_PAYABLE'::text,(0)::numeric,e.amount)) x("lineNumber", "accountRole", debit, credit))
  WHERE ((e."eventType" = 'LANDED_COST_LIABILITY'::text) AND (e."evidenceState" = 'EVIDENCE_PRESENT'::text) AND (e.amount > (0)::numeric));


CREATE FUNCTION public."r12_f5f_exec_a536dd64109dc8"()

RETURNS SETOF public."R12F5FImpl_a536dd64109dc8"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_a536dd64109dc8"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_a536dd64109dc8"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12AccountingAdditionalLine" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."lineNumber"::integer AS "lineNumber",
x."accountRole"::text COLLATE pg_catalog."default" AS "accountRole",
x."debit"::numeric AS "debit",
x."credit"::numeric AS "credit"

FROM public."r12_f5f_exec_a536dd64109dc8"() x;




CREATE VIEW public."R12F5FImpl_d3b2dc83211364"

("returnId", "saleId", "locationId", "approvedById", "createdAt", "localSaleId", "refundTotal", "paidRefunds", "appliedExchangeCredit", "remainingRefundLiability", "evidenceState")

AS

 SELECT r.id AS "returnId",
    r."saleId",
    r."locationId",
    r."approvedById",
    r."createdAt",
    s."localSaleId",
    COALESCE(l."refundTotal", (0)::numeric) AS "refundTotal",
    COALESCE(p."paidRefunds", (0)::numeric) AS "paidRefunds",
    COALESCE(x."appliedExchangeCredit", (0)::numeric) AS "appliedExchangeCredit",
    ((COALESCE(l."refundTotal", (0)::numeric) - COALESCE(p."paidRefunds", (0)::numeric)) - COALESCE(x."appliedExchangeCredit", (0)::numeric)) AS "remainingRefundLiability",
        CASE
            WHEN (((s.status)::text <> 'ACCEPTED'::text) OR (s."locationId" <> r."locationId") OR (r."createdAt" < s."soldAt")) THEN 'ORIGINAL_SALE_REVIEW_REQUIRED'::text
            WHEN ((COALESCE(l."lineCount", (0)::bigint) = 0) OR (l."validLines" IS DISTINCT FROM true) OR (COALESCE(l."refundTotal", (0)::numeric) <= (0)::numeric)) THEN 'RETURN_VALUE_REVIEW_REQUIRED'::text
            WHEN ((COALESCE(p."paidRefunds", (0)::numeric) + COALESCE(x."appliedExchangeCredit", (0)::numeric)) > l."refundTotal") THEN 'REFUND_ENTITLEMENT_EXCEEDED'::text
            WHEN (COALESCE(p."validRefunds", true) = false) THEN 'REFUND_PAYMENT_EVIDENCE_REVIEW_REQUIRED'::text
            WHEN (EXISTS ( SELECT 1
               FROM ("PosExchange" exchange
                 JOIN "PosSale" replacement ON ((replacement.id = exchange."replacementSaleId")))
              WHERE ((exchange."returnId" = r.id) AND (((replacement.status)::text <> 'ACCEPTED'::text) OR (replacement."locationId" <> r."locationId"))))) THEN 'EXCHANGE_RECONCILIATION_REQUIRED'::text
            ELSE 'EVIDENCE_PRESENT'::text
        END AS "evidenceState"
   FROM (((("PosReturn" r
     JOIN "PosSale" s ON ((s.id = r."saleId")))
     LEFT JOIN LATERAL ( SELECT count(*) AS "lineCount",
            sum(l_1."refundAmount") AS "refundTotal",
            bool_and(((l_1.quantity > 0) AND (l_1."refundAmount" >= (0)::numeric))) AS "validLines"
           FROM "PosReturnLine" l_1
          WHERE (l_1."returnId" = r.id)) l ON (true))
     LEFT JOIN LATERAL ( SELECT sum(p_1.amount) AS "paidRefunds",
            bool_and(((p_1.amount > (0)::numeric) AND ((p_1.method)::text = ANY (ARRAY['CASH'::text, 'CARD'::text, 'OTHER'::text])) AND (p_1."settledAt" >= r."createdAt") AND (((p_1.method)::text = 'CASH'::text) OR (length(TRIM(BOTH FROM COALESCE(p_1.reference, ''::text))) >= 3)))) AS "validRefunds"
           FROM "PosRefundSettlement" p_1
          WHERE (p_1."returnId" = r.id)) p ON (true))
     LEFT JOIN LATERAL ( SELECT sum(t.amount) AS "appliedExchangeCredit"
           FROM ("PosExchange" e
             JOIN "PosSaleTender" t ON ((t."saleId" = e."replacementSaleId")))
          WHERE ((e."returnId" = r.id) AND ((t.type)::text = 'EXCHANGE_CREDIT'::text))) x ON (true))
  WHERE ((r.status)::text = 'APPROVED'::text);


CREATE FUNCTION public."r12_f5f_exec_d3b2dc83211364"()

RETURNS SETOF public."R12F5FImpl_d3b2dc83211364"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_d3b2dc83211364"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_d3b2dc83211364"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12RetailReturnAccountingEvidence" AS

SELECT

x."returnId"::uuid AS "returnId",
x."saleId"::uuid AS "saleId",
x."locationId"::uuid AS "locationId",
x."approvedById"::uuid AS "approvedById",
x."createdAt"::timestamp(3) without time zone AS "createdAt",
x."localSaleId"::text COLLATE pg_catalog."default" AS "localSaleId",
x."refundTotal"::numeric AS "refundTotal",
x."paidRefunds"::numeric AS "paidRefunds",
x."appliedExchangeCredit"::numeric AS "appliedExchangeCredit",
x."remainingRefundLiability"::numeric AS "remainingRefundLiability",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_d3b2dc83211364"() x;




CREATE VIEW public."R12F5FImpl_9c0d1da4db8009"

("returnId", "saleId", "locationId", "approvedById", "createdAt", "lineCount", "validCostLines", "restoredCost", "quarantineCost")

AS

 SELECT r.id AS "returnId",
    r."saleId",
    r."locationId",
    r."approvedById",
    r."createdAt",
    count(l.id) AS "lineCount",
    count(l.id) FILTER (WHERE ((a.id IS NOT NULL) AND (a.quantity = l.quantity) AND (a."restoredCost" >= (0)::numeric) AND ((e.type)::text = 'CUSTOMER_RETURN'::text) AND (e."quantityDelta" = a.quantity) AND (e."valueDelta" = a."restoredCost") AND (e."locationId" = r."locationId") AND (e."variantId" = l."variantId") AND (original.id IS NOT NULL) AND ((original.type)::text = 'RETAIL_SALE'::text) AND (original."referenceId" = (r."saleId")::text) AND (original."locationId" = r."locationId") AND (original."variantId" = l."variantId") AND (entitlement."saleId" = r."saleId") AND (entitlement."variantId" = l."variantId"))) AS "validCostLines",
    COALESCE(sum(a."restoredCost"), (0)::numeric) AS "restoredCost",
    COALESCE(sum(a."restoredCost") FILTER (WHERE (l.quarantined = true)), (0)::numeric) AS "quarantineCost"
   FROM ((((("PosReturn" r
     JOIN "PosReturnLine" l ON ((l."returnId" = r.id)))
     LEFT JOIN "InventoryReturnCostAllocation" a ON ((a."returnLineId" = l.id)))
     LEFT JOIN "InventoryReturnCostEntitlement" entitlement ON ((entitlement.id = a."entitlementId")))
     LEFT JOIN "InventoryCostEvent" original ON ((original.id = entitlement."originalCostEventId")))
     LEFT JOIN "InventoryCostEvent" e ON ((e.id = a."costEventId")))
  WHERE ((r.status)::text = 'APPROVED'::text)
  GROUP BY r.id, r."saleId", r."locationId", r."approvedById", r."createdAt";


CREATE FUNCTION public."r12_f5f_exec_9c0d1da4db8009"()

RETURNS SETOF public."R12F5FImpl_9c0d1da4db8009"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_9c0d1da4db8009"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_9c0d1da4db8009"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12RetailReturnCostAccountingEvidence" AS

SELECT

x."returnId"::uuid AS "returnId",
x."saleId"::uuid AS "saleId",
x."locationId"::uuid AS "locationId",
x."approvedById"::uuid AS "approvedById",
x."createdAt"::timestamp(3) without time zone AS "createdAt",
x."lineCount"::bigint AS "lineCount",
x."validCostLines"::bigint AS "validCostLines",
x."restoredCost"::numeric AS "restoredCost",
x."quarantineCost"::numeric AS "quarantineCost"

FROM public."r12_f5f_exec_9c0d1da4db8009"() x;




CREATE VIEW public."R12F5FImpl_471d1ae6f795bb"

("saleId", "locationId", "cashierId", "soldAt", "localSaleId", "total", "tenderTotal", "exchangeCredit", "evidenceState")

AS

 SELECT s.id AS "saleId",
    s."locationId",
    s."cashierId",
    s."soldAt",
    s."localSaleId",
    s.total,
    COALESCE(t."tenderTotal", (0)::numeric) AS "tenderTotal",
    COALESCE(t."exchangeCredit", (0)::numeric) AS "exchangeCredit",
        CASE
            WHEN (s.total <= (0)::numeric) THEN 'ZERO_OR_INVALID_SALE_VALUE'::text
            WHEN ((COALESCE(l."lineCount", (0)::bigint) = 0) OR (l."validLines" IS DISTINCT FROM true) OR (l."netTotal" <> s.total)) THEN 'RETAIL_LINE_VALUE_REVIEW_REQUIRED'::text
            WHEN ((COALESCE(t."tenderCount", (0)::bigint) = 0) OR (t."validTenders" IS DISTINCT FROM true) OR (t."tenderTotal" <> s.total)) THEN 'RETAIL_TENDER_RECONCILIATION_REQUIRED'::text
            WHEN ((COALESCE(t."exchangeCredit", (0)::numeric) > (0)::numeric) AND (NOT (EXISTS ( SELECT 1
               FROM ("PosExchange" x
                 JOIN "PosReturn" r ON ((r.id = x."returnId")))
              WHERE ((x."replacementSaleId" = s.id) AND (r."locationId" = s."locationId") AND ((r.status)::text = 'APPROVED'::text)))))) THEN 'EXCHANGE_LIABILITY_LINK_REQUIRED'::text
            ELSE 'EVIDENCE_PRESENT'::text
        END AS "evidenceState"
   FROM (("PosSale" s
     LEFT JOIN LATERAL ( SELECT count(*) AS "lineCount",
            bool_and(((l_1.quantity > 0) AND (l_1."unitPrice" >= (0)::numeric) AND (COALESCE(d."netAmount", c."netAmount", ((l_1.quantity)::numeric * l_1."unitPrice")) >= (0)::numeric))) AS "validLines",
            sum(COALESCE(d."netAmount", c."netAmount", ((l_1.quantity)::numeric * l_1."unitPrice"))) AS "netTotal"
           FROM (("PosSaleLine" l_1
             LEFT JOIN "PosManualDiscountAllocation" d ON ((d."saleLineId" = l_1.id)))
             LEFT JOIN "PosClearanceAllocation" c ON ((c."saleLineId" = l_1.id)))
          WHERE (l_1."saleId" = s.id)) l ON (true))
     LEFT JOIN LATERAL ( SELECT count(*) AS "tenderCount",
            sum(t_1.amount) AS "tenderTotal",
            bool_and(t_1."validEvidence") AS "validTenders",
            sum(t_1.amount) FILTER (WHERE (t_1."tenderType" = 'EXCHANGE_CREDIT'::text)) AS "exchangeCredit"
           FROM "R12RetailTenderAccountingEvidence" t_1
          WHERE (t_1."saleId" = s.id)) t ON (true))
  WHERE ((s.status)::text = 'ACCEPTED'::text);


CREATE FUNCTION public."r12_f5f_exec_471d1ae6f795bb"()

RETURNS SETOF public."R12F5FImpl_471d1ae6f795bb"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_471d1ae6f795bb"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_471d1ae6f795bb"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12RetailRevenueAccountingEvidence" AS

SELECT

x."saleId"::uuid AS "saleId",
x."locationId"::uuid AS "locationId",
x."cashierId"::uuid AS "cashierId",
x."soldAt"::timestamp(3) without time zone AS "soldAt",
x."localSaleId"::text COLLATE pg_catalog."default" AS "localSaleId",
x."total"::numeric(12,2) AS "total",
x."tenderTotal"::numeric AS "tenderTotal",
x."exchangeCredit"::numeric AS "exchangeCredit",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_471d1ae6f795bb"() x;




CREATE VIEW public."R12F5FImpl_8eea6c86d535b7"

("costEventId", "transferId", "transferNumber", "sourceLocationId", "destinationLocationId", "locationId", "variantId", "actorId", "createdAt", "movementId", "eventType", "amount", "quantity", "transitCostId", "evidenceState")

AS

 SELECT e.id AS "costEventId",
    t.id AS "transferId",
    t."transferNumber",
    t."sourceId" AS "sourceLocationId",
    t."destinationId" AS "destinationLocationId",
    e."locationId",
    e."variantId",
    e."actorId",
    e."createdAt",
    e."movementId",
    (e.type)::text AS "eventType",
    abs(e."valueDelta") AS amount,
    abs(e."quantityDelta") AS quantity,
    transit.id AS "transitCostId",
        CASE
            WHEN ((e."actorId" IS NULL) OR (movement.id IS NULL) OR (transit.id IS NULL) OR (movement."locationId" <> e."locationId") OR (movement."variantId" <> e."variantId") OR (movement."quantityDelta" <> e."quantityDelta") OR (movement."referenceType" <> 'STOCK_TRANSFER'::text) OR (movement."referenceId" <> (t.id)::text) OR (t."sourceId" = t."destinationId")) THEN 'TRANSFER_EVIDENCE_REVIEW_REQUIRED'::text
            WHEN (((e.type)::text = 'TRANSFER_DISPATCH'::text) AND ((e."locationId" <> t."sourceId") OR (e."quantityDelta" >= 0) OR (e."valueDelta" > (0)::numeric) OR (abs(e."quantityDelta") <> transit."dispatchedQty") OR (abs(e."valueDelta") <> transit."dispatchedValue"))) THEN 'TRANSFER_DISPATCH_VALUE_REVIEW_REQUIRED'::text
            WHEN (((e.type)::text = 'TRANSFER_RECEIPT'::text) AND ((e."locationId" <> t."destinationId") OR (e."quantityDelta" <= 0) OR (e."valueDelta" < (0)::numeric) OR (e."quantityDelta" > transit."receivedQty") OR (e."valueDelta" > transit."receivedValue"))) THEN 'TRANSFER_RECEIPT_VALUE_REVIEW_REQUIRED'::text
            ELSE 'EVIDENCE_PRESENT'::text
        END AS "evidenceState"
   FROM ((("InventoryCostEvent" e
     JOIN "StockTransfer" t ON (((t.id)::text = e."referenceId")))
     LEFT JOIN "InventoryTransitCost" transit ON (((transit."transferId" = t.id) AND (transit."variantId" = e."variantId") AND (transit."sourceId" = t."sourceId") AND (transit."destinationId" = t."destinationId"))))
     LEFT JOIN "StockMovement" movement ON ((movement.id = e."movementId")))
  WHERE (((e.type)::text = ANY (ARRAY['TRANSFER_DISPATCH'::text, 'TRANSFER_RECEIPT'::text])) AND (e."referenceType" = 'STOCK_TRANSFER'::text));


CREATE FUNCTION public."r12_f5f_exec_8eea6c86d535b7"()

RETURNS SETOF public."R12F5FImpl_8eea6c86d535b7"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_8eea6c86d535b7"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_8eea6c86d535b7"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12TransferAccountingEvidence" AS

SELECT

x."costEventId"::uuid AS "costEventId",
x."transferId"::uuid AS "transferId",
x."transferNumber"::text COLLATE pg_catalog."default" AS "transferNumber",
x."sourceLocationId"::uuid AS "sourceLocationId",
x."destinationLocationId"::uuid AS "destinationLocationId",
x."locationId"::uuid AS "locationId",
x."variantId"::uuid AS "variantId",
x."actorId"::uuid AS "actorId",
x."createdAt"::timestamp(3) without time zone AS "createdAt",
x."movementId"::uuid AS "movementId",
x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."amount"::numeric AS "amount",
x."quantity"::integer AS "quantity",
x."transitCostId"::uuid AS "transitCostId",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_8eea6c86d535b7"() x;




CREATE VIEW public."R12F5FImpl_7084ebdb7c6a22"

("eventType", "sourceId", "locationId", "eventAt", "actorId", "reference", "amount", "secondaryAmount", "channel", "category", "evidenceState")

AS

 SELECT 'RETAIL_REVENUE'::text AS "eventType",
    s."saleId" AS "sourceId",
    s."locationId",
    s."soldAt" AS "eventAt",
    s."cashierId" AS "actorId",
    s."localSaleId" AS reference,
    (s.total)::numeric AS amount,
    (0)::numeric AS "secondaryAmount",
    'RETAIL'::text AS channel,
    ''::text AS category,
    s."evidenceState"
   FROM "R12RetailRevenueAccountingEvidence" s
UNION ALL
 SELECT 'RETAIL_RETURN'::text AS "eventType",
    r."returnId" AS "sourceId",
    r."locationId",
    r."createdAt" AS "eventAt",
    r."approvedById" AS "actorId",
    (r."returnId")::text AS reference,
    r."refundTotal" AS amount,
    (0)::numeric AS "secondaryAmount",
    'RETAIL'::text AS channel,
    ''::text AS category,
    r."evidenceState"
   FROM "R12RetailReturnAccountingEvidence" r
UNION ALL
 SELECT 'RETAIL_REFUND_PAYMENT'::text AS "eventType",
    p.id AS "sourceId",
    r."locationId",
    p."settledAt" AS "eventAt",
    p."settledById" AS "actorId",
    COALESCE(p.reference, (p.id)::text) AS reference,
    p.amount,
    (0)::numeric AS "secondaryAmount",
    (p.method)::text AS channel,
    ''::text AS category,
        CASE
            WHEN (r."evidenceState" <> 'EVIDENCE_PRESENT'::text) THEN r."evidenceState"
            WHEN ((p.amount <= (0)::numeric) OR ((p.method)::text <> ALL (ARRAY['CASH'::text, 'CARD'::text, 'OTHER'::text]))) THEN 'REFUND_PAYMENT_REVIEW_REQUIRED'::text
            ELSE 'EVIDENCE_PRESENT'::text
        END AS "evidenceState"
   FROM ("PosRefundSettlement" p
     JOIN "R12RetailReturnAccountingEvidence" r ON ((r."returnId" = p."returnId")))
UNION ALL
 SELECT 'RETAIL_RETURN_COST'::text AS "eventType",
    r."returnId" AS "sourceId",
    r."locationId",
    r."createdAt" AS "eventAt",
    r."approvedById" AS "actorId",
    (r."returnId")::text AS reference,
    r."restoredCost" AS amount,
    r."quarantineCost" AS "secondaryAmount",
    'RETAIL'::text AS channel,
    ''::text AS category,
        CASE
            WHEN ((r."lineCount" > 0) AND (r."lineCount" = r."validCostLines") AND ((r."quarantineCost" >= (0)::numeric) AND (r."quarantineCost" <= r."restoredCost"))) THEN 'EVIDENCE_PRESENT'::text
            ELSE 'RETURN_COST_REVIEW_REQUIRED'::text
        END AS "evidenceState"
   FROM "R12RetailReturnCostAccountingEvidence" r
UNION ALL
 SELECT e."eventType",
    e."costEventId" AS "sourceId",
    e."locationId",
    e."createdAt" AS "eventAt",
    e."actorId",
    e."transferNumber" AS reference,
    e.amount,
    (0)::numeric AS "secondaryAmount",
    'INVENTORY_TRANSFER'::text AS channel,
    ''::text AS category,
    e."evidenceState"
   FROM "R12TransferAccountingEvidence" e
  WHERE (e."actorId" IS NOT NULL)
UNION ALL
 SELECT 'TRANSFER_LOSS'::text AS "eventType",
    loss.id AS "sourceId",
    loss."sourceId" AS "locationId",
    loss."createdAt" AS "eventAt",
    loss."actorId",
    t."transferNumber" AS reference,
    loss."lossValue" AS amount,
    (0)::numeric AS "secondaryAmount",
    'INVENTORY_TRANSFER'::text AS channel,
    ''::text AS category,
        CASE
            WHEN ((loss.quantity > 0) AND (loss."lossValue" > (0)::numeric) AND (loss."transferId" = transit."transferId") AND (loss."variantId" = transit."variantId") AND (loss."sourceId" = transit."sourceId") AND (loss."destinationId" = transit."destinationId") AND (loss.quantity <= (transit."dispatchedQty" - transit."receivedQty")) AND (loss."lossValue" <= (transit."dispatchedValue" - transit."receivedValue"))) THEN 'EVIDENCE_PRESENT'::text
            ELSE 'TRANSIT_LOSS_REVIEW_REQUIRED'::text
        END AS "evidenceState"
   FROM (("InventoryTransitLoss" loss
     JOIN "InventoryTransitCost" transit ON ((transit.id = loss."transitCostId")))
     JOIN "StockTransfer" t ON ((t.id = loss."transferId")));


CREATE FUNCTION public."r12_f5f_exec_7084ebdb7c6a22"()

RETURNS SETOF public."R12F5FImpl_7084ebdb7c6a22"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_7084ebdb7c6a22"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_7084ebdb7c6a22"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12AccountingRetailTransferEvent" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."amount"::numeric AS "amount",
x."secondaryAmount"::numeric AS "secondaryAmount",
x."channel"::text COLLATE pg_catalog."default" AS "channel",
x."category"::text COLLATE pg_catalog."default" AS "category",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_7084ebdb7c6a22"() x;




CREATE VIEW public."R12F5FImpl_6238d2a32f5583"

("sourceId", "locationId", "eventAt", "actorId", "reference", "grossAmount", "feeAmount", "netAmount", "matchedTenderId", "saleId", "tenderType", "statementReference", "provider", "evidenceState")

AS

 SELECT e.id AS "sourceId",
    b."locationId",
    b."statementDate" AS "eventAt",
    e."reviewedById" AS "actorId",
    e."externalId" AS reference,
    e."grossAmount",
    e."feeAmount",
    e."netAmount",
    e."matchedTenderId",
    t."saleId",
    (t.type)::text AS "tenderType",
    b."statementReference",
    b.provider,
        CASE
            WHEN ((e.status)::text <> 'MATCHED'::text) THEN 'SETTLEMENT_MATCH_REQUIRED'::text
            WHEN ((e."reviewedById" IS NULL) OR (e."reviewedById" = b."createdById")) THEN 'INDEPENDENT_SETTLEMENT_REVIEW_REQUIRED'::text
            WHEN ((t.id IS NULL) OR (s.id IS NULL) OR ((t.type)::text <> ALL (ARRAY['CARD'::text, 'OTHER'::text])) OR ((s.status)::text <> 'ACCEPTED'::text) OR (s."locationId" <> b."locationId")) THEN 'ORIGINAL_TENDER_RECONCILIATION_REQUIRED'::text
            WHEN ((e."grossAmount" <= (0)::numeric) OR (e."feeAmount" < (0)::numeric) OR (e."netAmount" < (0)::numeric) OR (e."grossAmount" <> t.amount) OR ((e."netAmount" + e."feeAmount") <> e."grossAmount")) THEN 'SETTLEMENT_AMOUNT_MISMATCH'::text
            WHEN ((b."statementDate")::date < (s."soldAt")::date) THEN 'SETTLEMENT_DATE_REVIEW_REQUIRED'::text
            WHEN ((length(TRIM(BOTH FROM b."statementReference")) < 3) OR (length(TRIM(BOTH FROM e."externalId")) < 3)) THEN 'SETTLEMENT_DOCUMENT_REQUIRED'::text
            ELSE 'EVIDENCE_PRESENT'::text
        END AS "evidenceState"
   FROM ((("SettlementEntry" e
     JOIN "SettlementBatch" b ON ((b.id = e."batchId")))
     LEFT JOIN "PosSaleTender" t ON ((t.id = e."matchedTenderId")))
     LEFT JOIN "PosSale" s ON ((s.id = t."saleId")));


CREATE FUNCTION public."r12_f5f_exec_6238d2a32f5583"()

RETURNS SETOF public."R12F5FImpl_6238d2a32f5583"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_6238d2a32f5583"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_6238d2a32f5583"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12ExternalSettlementAccountingEvidence" AS

SELECT

x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."reference"::character varying(200) COLLATE pg_catalog."default" AS "reference",
x."grossAmount"::numeric(12,2) AS "grossAmount",
x."feeAmount"::numeric(12,2) AS "feeAmount",
x."netAmount"::numeric(12,2) AS "netAmount",
x."matchedTenderId"::uuid AS "matchedTenderId",
x."saleId"::uuid AS "saleId",
x."tenderType"::text COLLATE pg_catalog."default" AS "tenderType",
x."statementReference"::character varying(200) COLLATE pg_catalog."default" AS "statementReference",
x."provider"::character varying(100) COLLATE pg_catalog."default" AS "provider",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_6238d2a32f5583"() x;




CREATE VIEW public."R12F5FImpl_0fd2dde81419e5"

("eventType", "sourceId", "locationId", "eventAt", "actorId", "reference", "amount", "secondaryAmount", "channel", "category", "evidenceState")

AS

 SELECT 'EXTERNAL_TENDER_SETTLEMENT'::text AS "eventType",
    e."sourceId",
    e."locationId",
    e."eventAt",
    COALESCE(e."actorId", b."createdById") AS "actorId",
    (e.reference)::text AS reference,
    (e."grossAmount")::numeric AS amount,
    (e."feeAmount")::numeric AS "secondaryAmount",
    COALESCE(e."tenderType", 'UNKNOWN'::text) AS channel,
    ''::text AS category,
    e."evidenceState"
   FROM (("R12ExternalSettlementAccountingEvidence" e
     JOIN "SettlementEntry" se ON ((se.id = e."sourceId")))
     JOIN "SettlementBatch" b ON ((b.id = se."batchId")));


CREATE FUNCTION public."r12_f5f_exec_0fd2dde81419e5"()

RETURNS SETOF public."R12F5FImpl_0fd2dde81419e5"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_0fd2dde81419e5"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_0fd2dde81419e5"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12AccountingSettlementEvent" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."amount"::numeric AS "amount",
x."secondaryAmount"::numeric AS "secondaryAmount",
x."channel"::text COLLATE pg_catalog."default" AS "channel",
x."category"::text COLLATE pg_catalog."default" AS "category",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_0fd2dde81419e5"() x;




CREATE VIEW public."R12F5FImpl_a2c69dd3ba40cc"

("eventType", "sourceId", "locationId", "eventAt", "actorId", "reference", "amount", "secondaryAmount", "channel", "category", "evidenceState")

AS

 SELECT "eventType",
    "costEventId" AS "sourceId",
    "locationId",
    "createdAt" AS "eventAt",
    "actorId",
    COALESCE(NULLIF(btrim("documentReference"), ''::text), "requestId") AS reference,
    amount,
    (0)::numeric AS "secondaryAmount",
    'INVENTORY'::text AS channel,
    "valuationType" AS category,
    "evidenceState"
   FROM "R12AccountingValuationEvidence" v;


CREATE FUNCTION public."r12_f5f_exec_a2c69dd3ba40cc"()

RETURNS SETOF public."R12F5FImpl_a2c69dd3ba40cc"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_a2c69dd3ba40cc"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_a2c69dd3ba40cc"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12AccountingValuationEvent" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."amount"::numeric AS "amount",
x."secondaryAmount"::numeric AS "secondaryAmount",
x."channel"::text COLLATE pg_catalog."default" AS "channel",
x."category"::text COLLATE pg_catalog."default" AS "category",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_a2c69dd3ba40cc"() x;




CREATE VIEW public."R12F5FImpl_be0486fd301aea"

("costId", "receiptId", "locationId", "orderId", "documentRef", "category", "actorId", "eventAt", "amount", "evidenceState", "journalId", "postedAt", "decidedById", "payee", "payableAccount")

AS

 SELECT e."costId",
    e."receiptId",
    e."locationId",
    e."orderId",
    e."documentRef",
    e.category,
    e."actorId",
    e."eventAt",
    e.amount,
    e."evidenceState",
    p."journalId",
    p."postedAt",
    p."decidedById",
    btrim("substring"(d.note, '\[PAYEE:([^]]+)\]'::text)) AS payee,
    (p."accountMap" ->> 'LANDED_COST_PAYABLE'::text) AS "payableAccount"
   FROM (("R12LandedCostAccountingEvidence" e
     JOIN "R12AccountingPostedEvent" p ON (((p."eventType" = 'LANDED_COST_LIABILITY'::text) AND (p."sourceId" = e."costId") AND (p."locationId" = e."locationId"))))
     JOIN "R12AccountingPostingDecision" d ON ((d."reviewId" = p."reviewId")));


CREATE FUNCTION public."r12_f5f_exec_be0486fd301aea"()

RETURNS SETOF public."R12F5FImpl_be0486fd301aea"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_be0486fd301aea"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_be0486fd301aea"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12LandedCostLiabilityRegister" AS

SELECT

x."costId"::uuid AS "costId",
x."receiptId"::uuid AS "receiptId",
x."locationId"::uuid AS "locationId",
x."orderId"::uuid AS "orderId",
x."documentRef"::text COLLATE pg_catalog."default" AS "documentRef",
x."category"::text COLLATE pg_catalog."default" AS "category",
x."actorId"::uuid AS "actorId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."amount"::numeric(12,2) AS "amount",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState",
x."journalId"::uuid AS "journalId",
x."postedAt"::timestamp(3) without time zone AS "postedAt",
x."decidedById"::uuid AS "decidedById",
x."payee"::text COLLATE pg_catalog."default" AS "payee",
x."payableAccount"::text COLLATE pg_catalog."default" AS "payableAccount"

FROM public."r12_f5f_exec_be0486fd301aea"() x;




CREATE VIEW public."R12F5FImpl_52169bdcaf89cf"

("parentType", "parentId", "parentJournalId", "locationId", "orderId", "partyKey", "beneficiary", "reference", "eventAt", "recognizedAt", "recognizedAmount", "accountRole", "accountCode")

AS

 SELECT 'SUPPLIER_INVOICE'::text AS "parentType",
    i.id AS "parentId",
    p."journalId" AS "parentJournalId",
    po."warehouseId" AS "locationId",
    po.id AS "orderId",
    (i."supplierId")::text AS "partyKey",
    s.name AS beneficiary,
    i."invoiceNumber" AS reference,
    p."eventAt",
    p."postedAt" AS "recognizedAt",
    (i."invoiceTotal")::numeric AS "recognizedAmount",
    'ACCOUNTS_PAYABLE'::text AS "accountRole",
    (p."accountMap" ->> 'ACCOUNTS_PAYABLE'::text) AS "accountCode"
   FROM ((("ProcurementSupplierInvoice" i
     JOIN "PurchaseOrder" po ON (((po.id = i."orderId") AND (po."supplierId" = i."supplierId"))))
     JOIN "Supplier" s ON ((s.id = i."supplierId")))
     JOIN "R12AccountingPostedEvent" p ON (((p."eventType" = 'PROCUREMENT_INVOICE'::text) AND (p."sourceId" = i.id) AND (p."locationId" = po."warehouseId"))))
  WHERE (((i.status)::text = 'MATCHED'::text) AND (i.currency = 'PKR'::text) AND (i."invoiceTotal" > (0)::numeric) AND (EXISTS ( SELECT 1
           FROM "R12SupplierInvoiceAllocation" a
          WHERE (a."reviewId" = p."reviewId"))) AND (NOT (EXISTS ( SELECT 1
           FROM "SupplierInvoice" old
          WHERE (old."purchaseOrderId" = po.id)))) AND (( SELECT COALESCE(sum((l.credit - l.debit)), (0)::numeric) AS "coalesce"
           FROM "FinanceJournalLine" l
          WHERE ((l."journalId" = p."journalId") AND ((l."accountCode")::text = (p."accountMap" ->> 'ACCOUNTS_PAYABLE'::text)))) = i."invoiceTotal"))
UNION ALL
 SELECT 'LANDED_COST'::text AS "parentType",
    l."costId" AS "parentId",
    l."journalId" AS "parentJournalId",
    l."locationId",
    l."orderId",
    lower(btrim(l.payee)) AS "partyKey",
    l.payee AS beneficiary,
    l."documentRef" AS reference,
    l."eventAt",
    l."postedAt" AS "recognizedAt",
    (l.amount)::numeric AS "recognizedAmount",
    'LANDED_COST_PAYABLE'::text AS "accountRole",
    l."payableAccount" AS "accountCode"
   FROM "R12LandedCostLiabilityRegister" l
  WHERE ((l.amount > (0)::numeric) AND (length(btrim(l.payee)) >= 3) AND (( SELECT COALESCE(sum((j.credit - j.debit)), (0)::numeric) AS "coalesce"
           FROM "FinanceJournalLine" j
          WHERE ((j."journalId" = l."journalId") AND ((j."accountCode")::text = l."payableAccount"))) = l.amount));


CREATE FUNCTION public."r12_f5f_exec_52169bdcaf89cf"()

RETURNS SETOF public."R12F5FImpl_52169bdcaf89cf"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_52169bdcaf89cf"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_52169bdcaf89cf"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5DPayableEvidence" AS

SELECT

x."parentType"::text COLLATE pg_catalog."default" AS "parentType",
x."parentId"::uuid AS "parentId",
x."parentJournalId"::uuid AS "parentJournalId",
x."locationId"::uuid AS "locationId",
x."orderId"::uuid AS "orderId",
x."partyKey"::text COLLATE pg_catalog."default" AS "partyKey",
x."beneficiary"::text COLLATE pg_catalog."default" AS "beneficiary",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."recognizedAt"::timestamp(3) without time zone AS "recognizedAt",
x."recognizedAmount"::numeric AS "recognizedAmount",
x."accountRole"::text COLLATE pg_catalog."default" AS "accountRole",
x."accountCode"::text COLLATE pg_catalog."default" AS "accountCode"

FROM public."r12_f5f_exec_52169bdcaf89cf"() x;




CREATE VIEW public."R12F5FImpl_c9a9d3b8e30e32"

("eventType", "sourceId", "locationId", "eventAt", "actorId", "reference", "amount", "secondaryAmount", "channel", "category", "evidenceState")

AS

 SELECT d.kind AS "eventType",
    d.id AS "sourceId",
    d."locationId",
    d."economicAt" AS "eventAt",
    d."recordedById" AS "actorId",
    d.reference,
    (d.amount)::numeric AS amount,
    (0)::numeric AS "secondaryAmount",
        CASE
            WHEN (d.kind = 'SUPPLIER_CREDIT_NOTE'::text) THEN 'NON_CASH'::text
            ELSE 'BANK_TRANSFER'::text
        END AS channel,
    d.kind AS category,
        CASE
            WHEN (p."parentJournalId" IS NULL) THEN 'PARENT_PAYABLE_RECONCILIATION_REQUIRED'::text
            ELSE 'EVIDENCE_PRESENT'::text
        END AS "evidenceState"
   FROM ("R12CommercialDocument" d
     LEFT JOIN "R12F5DPayableEvidence" p ON (((p."parentJournalId" = d."parentJournalId") AND (p."parentId" = d."parentId") AND (p."locationId" = d."locationId"))))
  WHERE (d."voidedAt" IS NULL);


CREATE FUNCTION public."r12_f5f_exec_c9a9d3b8e30e32"()

RETURNS SETOF public."R12F5FImpl_c9a9d3b8e30e32"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_c9a9d3b8e30e32"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_c9a9d3b8e30e32"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12CommercialAccountingEvent" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."amount"::numeric AS "amount",
x."secondaryAmount"::numeric AS "secondaryAmount",
x."channel"::text COLLATE pg_catalog."default" AS "channel",
x."category"::text COLLATE pg_catalog."default" AS "category",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_c9a9d3b8e30e32"() x;




CREATE VIEW public."R12F5FImpl_c00937e70e13af"

("sourceType", "sourceId", "invoiceId", "locationId", "sourceJournalId", "eventAt", "reference", "documentReference", "amount", "clearingRole", "clearingCode", "direction")

AS

 WITH invoices AS (
         SELECT i.id AS "invoiceId",
            p."locationId",
            p."journalId",
            p."reviewId",
            p."eventAt",
            p."accountMap",
            i."invoiceNumber" AS reference,
            i."documentReference",
            i."merchandiseTotal",
            i."taxTotal",
            i."discountTotal"
           FROM (("ProcurementSupplierInvoice" i
             JOIN "R12AccountingPostedEvent" p ON (((p."eventType" = 'PROCUREMENT_INVOICE'::text) AND (p."sourceId" = i.id))))
             JOIN "PurchaseOrder" po ON (((po.id = i."orderId") AND (po."warehouseId" = p."locationId") AND (po."supplierId" = i."supplierId"))))
          WHERE (((i.status)::text = 'MATCHED'::text) AND (i.currency = 'PKR'::text) AND (EXISTS ( SELECT 1
                   FROM "R12SupplierInvoiceAllocation" a
                  WHERE (a."reviewId" = p."reviewId"))))
        ), sources AS (
         SELECT 'SUPPLIER_DISCOUNT_CLEARING'::text AS "sourceType",
            i."invoiceId" AS "sourceId",
            i."invoiceId",
            i."locationId",
            i."journalId" AS "sourceJournalId",
            i."eventAt",
            i.reference,
            i."documentReference",
            (i."discountTotal")::numeric AS amount,
            'PURCHASE_DISCOUNT_CLEARING'::text AS "clearingRole",
            (i."accountMap" ->> 'PURCHASE_DISCOUNT_CLEARING'::text) AS "clearingCode",
            'REDUCTION'::text AS direction
           FROM invoices i
          WHERE (i."discountTotal" > (0)::numeric)
        UNION ALL
         SELECT 'SUPPLIER_CREDIT_CLEARING'::text AS text,
            d.id,
            i."invoiceId",
            i."locationId",
            p."journalId",
            p."eventAt",
            d.reference,
            d."evidenceReference",
            d.amount,
            'SUPPLIER_CREDIT_CLEARING'::text AS text,
            (p."accountMap" ->> 'SUPPLIER_CREDIT_CLEARING'::text),
            'REDUCTION'::text AS text
           FROM (("R12CommercialDocument" d
             JOIN invoices i ON (((i."invoiceId" = d."parentId") AND (i."journalId" = d."parentJournalId") AND (i."locationId" = d."locationId"))))
             JOIN "R12AccountingPostedEvent" p ON (((p."eventType" = 'SUPPLIER_CREDIT_NOTE'::text) AND (p."sourceId" = d.id) AND (p."locationId" = d."locationId"))))
          WHERE ((d.kind = 'SUPPLIER_CREDIT_NOTE'::text) AND (d."voidedAt" IS NULL) AND (i."taxTotal" = (0)::numeric) AND ((i."discountTotal" + ( SELECT COALESCE(sum(x.amount), (0)::numeric) AS "coalesce"
                   FROM ("R12CommercialDocument" x
                     JOIN "R12AccountingPostedEvent" xp ON (((xp."eventType" = 'SUPPLIER_CREDIT_NOTE'::text) AND (xp."sourceId" = x.id) AND (xp."locationId" = x."locationId"))))
                  WHERE ((x."parentJournalId" = i."journalId") AND (x.kind = 'SUPPLIER_CREDIT_NOTE'::text) AND (x."voidedAt" IS NULL)))) <= i."merchandiseTotal"))
        UNION ALL
         SELECT 'PROCUREMENT_INVOICE'::text AS text,
            i."invoiceId",
            i."invoiceId",
            i."locationId",
            i."journalId",
            i."eventAt",
            i.reference,
            i."documentReference",
            (i."taxTotal")::numeric AS "taxTotal",
            'RECOVERABLE_INPUT_TAX'::text AS text,
            (i."accountMap" ->> 'RECOVERABLE_INPUT_TAX'::text),
            'INCREASE'::text AS text
           FROM invoices i
          WHERE (i."taxTotal" > (0)::numeric)
        )
 SELECT "sourceType",
    "sourceId",
    "invoiceId",
    "locationId",
    "sourceJournalId",
    "eventAt",
    reference,
    "documentReference",
    amount,
    "clearingRole",
    "clearingCode",
    direction
   FROM sources s
  WHERE ((amount > (0)::numeric) AND ("clearingCode" ~ '^[A-Za-z0-9_-]{2,32}$'::text) AND (( SELECT COALESCE(sum(
                CASE
                    WHEN (s.direction = 'REDUCTION'::text) THEN (l.credit - l.debit)
                    ELSE (l.debit - l.credit)
                END), (0)::numeric) AS "coalesce"
           FROM "FinanceJournalLine" l
          WHERE ((l."journalId" = s."sourceJournalId") AND ((l."accountCode")::text = s."clearingCode"))) = amount));


CREATE FUNCTION public."r12_f5f_exec_c00937e70e13af"()

RETURNS SETOF public."R12F5FImpl_c00937e70e13af"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_c00937e70e13af"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_c00937e70e13af"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5ECostAllocationSource" AS

SELECT

x."sourceType"::text COLLATE pg_catalog."default" AS "sourceType",
x."sourceId"::uuid AS "sourceId",
x."invoiceId"::uuid AS "invoiceId",
x."locationId"::uuid AS "locationId",
x."sourceJournalId"::uuid AS "sourceJournalId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."documentReference"::text COLLATE pg_catalog."default" AS "documentReference",
x."amount"::numeric AS "amount",
x."clearingRole"::text COLLATE pg_catalog."default" AS "clearingRole",
x."clearingCode"::text COLLATE pg_catalog."default" AS "clearingCode",
x."direction"::text COLLATE pg_catalog."default" AS "direction"

FROM public."r12_f5f_exec_c00937e70e13af"() x;




CREATE VIEW public."R12F5FImpl_e2cf2424ae98b3"

("eventType", "sourceId", "locationId", "eventAt", "actorId", "reference", "amount", "secondaryAmount", "channel", "category", "evidenceState")

AS

 SELECT 'COMMERCIAL_COGS_ALLOCATION'::text AS "eventType",
    a."caseId" AS "sourceId",
    a."locationId",
    a."authorizedAt" AS "eventAt",
    c."preparedById" AS "actorId",
    c."documentReference" AS reference,
    (a.amount)::numeric AS amount,
    (0)::numeric AS "secondaryAmount",
    'PROCUREMENT'::text AS channel,
    a."sourceType" AS category,
        CASE
            WHEN (s."sourceId" IS NULL) THEN 'ORIGINAL_CLEARING_EVIDENCE_REQUIRED'::text
            WHEN ((s.amount <> a.amount) OR (s."sourceJournalId" <> a."sourceJournalId") OR (s."clearingCode" <> a."clearingCode")) THEN 'ORIGINAL_CLEARING_EVIDENCE_CHANGED'::text
            ELSE 'EVIDENCE_PRESENT'::text
        END AS "evidenceState"
   FROM (("R12F5ECostAllocation" a
     JOIN "R12FinanceCompletionCase" c ON ((c.id = a."caseId")))
     LEFT JOIN "R12F5ECostAllocationSource" s ON (((s."sourceType" = a."sourceType") AND (s."sourceId" = a."sourceId") AND (s."locationId" = a."locationId"))));


CREATE FUNCTION public."r12_f5f_exec_e2cf2424ae98b3"()

RETURNS SETOF public."R12F5FImpl_e2cf2424ae98b3"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_e2cf2424ae98b3"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_e2cf2424ae98b3"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5ECostAllocationEvent" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."amount"::numeric AS "amount",
x."secondaryAmount"::numeric AS "secondaryAmount",
x."channel"::text COLLATE pg_catalog."default" AS "channel",
x."category"::text COLLATE pg_catalog."default" AS "category",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_e2cf2424ae98b3"() x;




CREATE VIEW public."R12F5FImpl_64ae07fb349b15"

("eventType", "sourceId", "locationId", "eventAt", "actorId", "reference", "amount", "secondaryAmount", "channel", "category", "evidenceState")

AS

 WITH invoice_cost AS (
         SELECT l."invoiceId",
            count(*) AS "lineCount",
            count(*) FILTER (WHERE ((e."invoiceLineId" IS NOT NULL) AND (e."invoiceId" = l."invoiceId") AND (e.quantity = l.quantity) AND (e."recognizedRevenue" = l."lineTotal") AND (e."recognizedCOGS" >= (0)::numeric))) AS "validCostLines",
            COALESCE(sum(e."recognizedCOGS") FILTER (WHERE ((e."invoiceId" = l."invoiceId") AND (e.quantity = l.quantity) AND (e."recognizedRevenue" = l."lineTotal") AND (e."recognizedCOGS" >= (0)::numeric))), (0)::numeric) AS cost
           FROM ("WholesaleInvoiceLine" l
             LEFT JOIN "InventoryWholesaleInvoiceCostEvidence" e ON ((e."invoiceLineId" = l.id)))
          GROUP BY l."invoiceId"
        ), return_cost AS (
         SELECT h.id AS "receiptId",
            COALESCE(sum(l."restoredCost"), (0)::numeric) AS cost,
            COALESCE(sum(l."restoredCost") FILTER (WHERE (l.quality = 'QUARANTINED'::text)), (0)::numeric) AS "quarantineCost",
            count(*) AS "lineCount",
            count(*) FILTER (WHERE ((l."costBasis" = 'AUTHORITATIVE_LEDGER'::text) AND (e.id IS NOT NULL) AND (e."valueDelta" = l."restoredCost"))) AS "validCostLines"
           FROM (("WholesaleReturnReceipt" h
             JOIN "WholesaleReturnReceiptLine" l ON ((l."receiptId" = h.id)))
             LEFT JOIN "InventoryCostEvent" e ON ((e."movementId" = l."movementId")))
          GROUP BY h.id
        )
 SELECT 'WHOLESALE_INVOICE'::text AS "eventType",
    i.id AS "sourceId",
    o."warehouseId" AS "locationId",
    i."createdAt" AS "eventAt",
    i."createdById" AS "actorId",
    i."invoiceNumber" AS reference,
    (i.total)::numeric AS amount,
    (0)::numeric AS "secondaryAmount",
    'WHOLESALE'::text AS channel,
    ''::text AS category,
        CASE
            WHEN (COALESCE(( SELECT sum(l."lineTotal") AS sum
               FROM "WholesaleInvoiceLine" l
              WHERE (l."invoiceId" = i.id)), (0)::numeric) = i.total) THEN 'EVIDENCE_PRESENT'::text
            ELSE 'INVOICE_VALUE_REVIEW_REQUIRED'::text
        END AS "evidenceState"
   FROM ("WholesaleInvoice" i
     JOIN "WholesaleOrder" o ON ((o.id = i."orderId")))
UNION ALL
 SELECT 'WHOLESALE_COGS'::text AS "eventType",
    i.id AS "sourceId",
    o."warehouseId" AS "locationId",
    i."createdAt" AS "eventAt",
    i."createdById" AS "actorId",
    i."invoiceNumber" AS reference,
    COALESCE(c.cost, (0)::numeric) AS amount,
    (0)::numeric AS "secondaryAmount",
    'WHOLESALE'::text AS channel,
    ''::text AS category,
        CASE
            WHEN ((c."lineCount" > 0) AND (c."lineCount" = c."validCostLines")) THEN 'EVIDENCE_PRESENT'::text
            ELSE 'COST_EVIDENCE_REVIEW_REQUIRED'::text
        END AS "evidenceState"
   FROM (("WholesaleInvoice" i
     JOIN "WholesaleOrder" o ON ((o.id = i."orderId")))
     LEFT JOIN invoice_cost c ON ((c."invoiceId" = i.id)))
UNION ALL
 SELECT 'WHOLESALE_PAYMENT'::text AS "eventType",
    v.id AS "sourceId",
    o."warehouseId" AS "locationId",
    v."createdAt" AS "eventAt",
    v."decidedById" AS "actorId",
    p."receiptNumber" AS reference,
    v.amount,
    (0)::numeric AS "secondaryAmount",
    p.method AS channel,
    ''::text AS category,
        CASE
            WHEN (v.amount = p.amount) THEN 'EVIDENCE_PRESENT'::text
            ELSE 'PAYMENT_EVIDENCE_REVIEW_REQUIRED'::text
        END AS "evidenceState"
   FROM ((("WholesalePaymentVerification" v
     JOIN "WholesalePayment" p ON ((p.id = v."paymentId")))
     JOIN "WholesaleInvoice" i ON ((i.id = p."invoiceId")))
     JOIN "WholesaleOrder" o ON ((o.id = i."orderId")))
  WHERE (v.decision = 'VERIFIED'::text)
UNION ALL
 SELECT 'WHOLESALE_CREDIT_NOTE'::text AS "eventType",
    c.id AS "sourceId",
    o."warehouseId" AS "locationId",
    c."createdAt" AS "eventAt",
    c."postedById" AS "actorId",
    c."creditNoteNumber" AS reference,
    c.amount,
    COALESCE(l.amount, (0)::numeric) AS "secondaryAmount",
    'WHOLESALE'::text AS channel,
    ''::text AS category,
        CASE
            WHEN ((COALESCE(l.amount, (0)::numeric) >= (0)::numeric) AND (COALESCE(l.amount, (0)::numeric) <= c.amount)) THEN 'EVIDENCE_PRESENT'::text
            ELSE 'LIABILITY_SPLIT_REVIEW_REQUIRED'::text
        END AS "evidenceState"
   FROM ((("WholesaleCreditNote" c
     JOIN "WholesaleInvoice" i ON ((i.id = c."invoiceId")))
     JOIN "WholesaleOrder" o ON ((o.id = i."orderId")))
     LEFT JOIN "WholesaleCustomerCreditLiability" l ON ((l."creditNoteId" = c.id)))
UNION ALL
 SELECT 'WHOLESALE_CREDIT_APPLICATION'::text AS "eventType",
    a.id AS "sourceId",
    o."warehouseId" AS "locationId",
    a."createdAt" AS "eventAt",
    a."appliedById" AS "actorId",
    a."applicationNumber" AS reference,
    a.amount,
    (0)::numeric AS "secondaryAmount",
    'NON_CASH'::text AS channel,
    ''::text AS category,
    'EVIDENCE_PRESENT'::text AS "evidenceState"
   FROM (("WholesaleCustomerCreditApplication" a
     JOIN "WholesaleInvoice" i ON ((i.id = a."invoiceId")))
     JOIN "WholesaleOrder" o ON ((o.id = i."orderId")))
UNION ALL
 SELECT 'WHOLESALE_RETURN_COST'::text AS "eventType",
    h.id AS "sourceId",
    o."warehouseId" AS "locationId",
    h."createdAt" AS "eventAt",
    h."receivedById" AS "actorId",
    r."returnNumber" AS reference,
    COALESCE(c.cost, (0)::numeric) AS amount,
    COALESCE(c."quarantineCost", (0)::numeric) AS "secondaryAmount",
    'WHOLESALE'::text AS channel,
    ''::text AS category,
        CASE
            WHEN ((c."lineCount" > 0) AND (c."lineCount" = c."validCostLines") AND ((c."quarantineCost" >= (0)::numeric) AND (c."quarantineCost" <= c.cost))) THEN 'EVIDENCE_PRESENT'::text
            ELSE 'RETURN_COST_REVIEW_REQUIRED'::text
        END AS "evidenceState"
   FROM (((("WholesaleReturnReceipt" h
     JOIN "WholesaleReturnRequest" r ON ((r.id = h."returnId")))
     JOIN "WholesaleInvoice" i ON ((i.id = r."invoiceId")))
     JOIN "WholesaleOrder" o ON ((o.id = i."orderId")))
     LEFT JOIN return_cost c ON ((c."receiptId" = h.id)))
UNION ALL
 SELECT
        CASE r.kind
            WHEN 'EXPENSE'::text THEN 'OPERATING_EXPENSE'::text
            WHEN 'PETTY_CASH_FUNDING'::text THEN 'PETTY_CASH_FUNDING'::text
            WHEN 'PETTY_CASH_RETURN'::text THEN 'PETTY_CASH_RETURN'::text
            ELSE NULL::text
        END AS "eventType",
    r.id AS "sourceId",
    r."locationId",
    p."createdAt" AS "eventAt",
    p."postedById" AS "actorId",
    p."postingNumber" AS reference,
    r.amount,
    (0)::numeric AS "secondaryAmount",
    r.method AS channel,
    r.category,
    'EVIDENCE_PRESENT'::text AS "evidenceState"
   FROM ("R12ExpenseRequest" r
     JOIN "R12ExpensePosting" p ON ((p."requestId" = r.id)))
UNION ALL
 SELECT 'EXPENSE_RECOVERY'::text AS "eventType",
    r.id AS "sourceId",
    r."locationId",
    r."postedAt" AS "eventAt",
    r."postedById" AS "actorId",
    r."postingReference" AS reference,
    r.amount,
    (0)::numeric AS "secondaryAmount",
    r.method AS channel,
    r.category,
    'EVIDENCE_PRESENT'::text AS "evidenceState"
   FROM "R12ExpenseReversalRegister" r;


CREATE FUNCTION public."r12_f5f_exec_64ae07fb349b15"()

RETURNS SETOF public."R12F5FImpl_64ae07fb349b15"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_64ae07fb349b15"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_64ae07fb349b15"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5FCoreEvent" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."amount"::numeric AS "amount",
x."secondaryAmount"::numeric AS "secondaryAmount",
x."channel"::text COLLATE pg_catalog."default" AS "channel",
x."category"::text COLLATE pg_catalog."default" AS "category",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_64ae07fb349b15"() x;




CREATE VIEW public."R12F5FImpl_f1d149867e414e"

("costEventId", "locationId", "variantId", "movementId", "eventAt", "actorId", "dispositionId", "documentReference", "quantity", "amount", "receiptLineId", "receiptId", "receiptNumber", "orderId", "claimId", "claimNumber", "claimCreatorId", "claimLineId")

AS

 WITH f5f_result AS MATERIALIZED (
         SELECT ce.id AS "costEventId",
            ce."locationId",
            ce."variantId",
            ce."movementId",
            ce."createdAt" AS "eventAt",
            ce."actorId",
            d.id AS "dispositionId",
            d."documentReference",
            d.quantity,
            (d."acquisitionValue")::numeric AS amount,
            rl.id AS "receiptLineId",
            gr.id AS "receiptId",
            gr."receiptNumber",
            po.id AS "orderId",
            c.id AS "claimId",
            c."claimNumber",
            c."createdById" AS "claimCreatorId",
            cl.id AS "claimLineId"
           FROM ((((((((("InventoryCostEvent" ce
             JOIN "InventoryCommercialCostEvidence" e ON (((e."costEventId" = ce.id) AND (e."evidenceType" = 'SUPPLIER_RETURN'::text) AND (e."locationId" = ce."locationId") AND (e."variantId" = ce."variantId"))))
             JOIN "ProcurementDisposition" d ON ((d.id = e."documentLineId")))
             JOIN "ProcurementSupplierClaimLine" cl ON ((cl.id = d."claimLineId")))
             JOIN "ProcurementSupplierClaim" c ON (((c.id = cl."claimId") AND (c.id = e."documentId"))))
             JOIN "ProcurementGoodsReceiptLine" rl ON (((rl.id = d."receiptLineId") AND (rl.id = cl."receiptLineId"))))
             JOIN "ProcurementGoodsReceipt" gr ON ((gr.id = rl."receiptId")))
             JOIN "PurchaseOrderLine" pl ON ((pl.id = rl."orderLineId")))
             JOIN "PurchaseOrder" po ON (((po.id = gr."orderId") AND (po.id = pl."orderId") AND (po.id = c."orderId") AND (po."supplierId" = c."supplierId"))))
             JOIN "StockMovement" m ON ((m.id = ce."movementId")))
          WHERE (((ce.type)::text = 'SUPPLIER_RETURN'::text) AND ((d.type)::text = 'RETURN_QUARANTINE'::text) AND ((c.type)::text = 'PURCHASE_RETURN'::text) AND ((c.status)::text = ANY (ARRAY['RETURNED'::text, 'SUPPLIER_ACCEPTED'::text, 'RESOLVED'::text])) AND ((gr.status)::text = 'POSTED'::text) AND (po."warehouseId" = ce."locationId") AND (pl."variantId" = ce."variantId") AND (rl."acceptedQty" = 0) AND (rl."quarantinedQty" > 0) AND (d.quantity > 0) AND (d.quantity <= rl."quarantinedQty") AND (cl.quantity = d.quantity) AND (e.quantity = d.quantity) AND (ce."quantityDelta" = (- d.quantity)) AND (ce."quantityAfter" = (ce."quantityBefore" + ce."quantityDelta")) AND (ce."valueAfter" = (ce."valueBefore" + ce."valueDelta")) AND (d."landedValue" = (0)::numeric) AND (rl."landedCostAllocated" = (0)::numeric) AND (d."acquisitionValue" > (0)::numeric) AND (d."acquisitionValue" = ((d.quantity)::numeric * rl."unitCostSnapshot")) AND (e."inventoryValue" = d."acquisitionValue") AND (e."commercialValue" = d."acquisitionValue") AND ((- ce."valueDelta") = d."acquisitionValue") AND (ce."actorId" = d."actorId") AND (ce."actorId" <> c."createdById") AND (m."actorId" = ce."actorId") AND (m."locationId" = ce."locationId") AND (m."variantId" = ce."variantId") AND (m."quantityDelta" = ce."quantityDelta") AND (m."referenceType" = 'PROCUREMENT_SUPPLIER_RETURN'::text) AND (m."referenceId" = (d.id)::text) AND (length(btrim(d."documentReference")) >= 3) AND (ce."createdAt" >= gr."postedAt"))
        )
 SELECT "costEventId",
    "locationId",
    "variantId",
    "movementId",
    "eventAt",
    "actorId",
    "dispositionId",
    "documentReference",
    quantity,
    amount,
    "receiptLineId",
    "receiptId",
    "receiptNumber",
    "orderId",
    "claimId",
    "claimNumber",
    "claimCreatorId",
    "claimLineId"
   FROM f5f_result;


CREATE FUNCTION public."r12_f5f_exec_f1d149867e414e"()

RETURNS SETOF public."R12F5FImpl_f1d149867e414e"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_f1d149867e414e"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_f1d149867e414e"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5FReturnEvidence" AS

SELECT

x."costEventId"::uuid AS "costEventId",
x."locationId"::uuid AS "locationId",
x."variantId"::uuid AS "variantId",
x."movementId"::uuid AS "movementId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."dispositionId"::uuid AS "dispositionId",
x."documentReference"::text COLLATE pg_catalog."default" AS "documentReference",
x."quantity"::integer AS "quantity",
x."amount"::numeric AS "amount",
x."receiptLineId"::uuid AS "receiptLineId",
x."receiptId"::uuid AS "receiptId",
x."receiptNumber"::text COLLATE pg_catalog."default" AS "receiptNumber",
x."orderId"::uuid AS "orderId",
x."claimId"::uuid AS "claimId",
x."claimNumber"::text COLLATE pg_catalog."default" AS "claimNumber",
x."claimCreatorId"::uuid AS "claimCreatorId",
x."claimLineId"::uuid AS "claimLineId"

FROM public."r12_f5f_exec_f1d149867e414e"() x;




CREATE VIEW public."R12F5FImpl_60a37e132dbe77"

("receiptId", "orderId", "receiptNumber", "locationId", "postedAt", "postedById", "valuedLines", "validCostLines", "acquisitionValue", "landedValue", "capitalizedValue", "quarantinedQuantity")

AS

 WITH f5f_return_rows AS MATERIALIZED (
         SELECT "R12F5FReturnEvidence"."costEventId",
            "R12F5FReturnEvidence"."locationId",
            "R12F5FReturnEvidence"."variantId",
            "R12F5FReturnEvidence"."movementId",
            "R12F5FReturnEvidence"."eventAt",
            "R12F5FReturnEvidence"."actorId",
            "R12F5FReturnEvidence"."dispositionId",
            "R12F5FReturnEvidence"."documentReference",
            "R12F5FReturnEvidence".quantity,
            "R12F5FReturnEvidence".amount,
            "R12F5FReturnEvidence"."receiptLineId",
            "R12F5FReturnEvidence"."receiptId",
            "R12F5FReturnEvidence"."receiptNumber",
            "R12F5FReturnEvidence"."orderId",
            "R12F5FReturnEvidence"."claimId",
            "R12F5FReturnEvidence"."claimNumber",
            "R12F5FReturnEvidence"."claimCreatorId",
            "R12F5FReturnEvidence"."claimLineId"
           FROM "R12F5FReturnEvidence"
        ), f5f_result AS MATERIALIZED (
         SELECT r."receiptId",
            r."orderId",
            r."receiptNumber",
            r."locationId",
            r."postedAt",
            r."postedById",
            r."valuedLines",
            r."validCostLines",
            r."acquisitionValue",
            r."landedValue",
            r."capitalizedValue",
            r."quarantinedQuantity"
           FROM "R12AccountingReceiptEvidence" r
          WHERE ((r."quarantinedQuantity" > 0) AND (r."valuedLines" > 0) AND (r."valuedLines" = r."validCostLines") AND (r."landedValue" = (0)::numeric) AND (r."capitalizedValue" = r."acquisitionValue") AND (r."acquisitionValue" > (0)::numeric) AND (r."acquisitionValue" = round(r."acquisitionValue", 2)) AND (NOT (EXISTS ( SELECT 1
                   FROM "ProcurementGoodsReceiptLine" rl
                  WHERE ((rl."receiptId" = r."receiptId") AND ((rl."acceptedQty" <> 0) OR (rl."landedCostAllocated" <> (0)::numeric) OR ((rl."quarantinedQty" > 0) AND (( SELECT COALESCE(sum(e.quantity), (0)::bigint) AS "coalesce"
                           FROM f5f_return_rows e
                          WHERE (e."receiptLineId" = rl.id)) <> rl."quarantinedQty")) OR (EXISTS ( SELECT 1
                           FROM "ProcurementDisposition" d
                          WHERE ((d."receiptLineId" = rl.id) AND (((d.type)::text <> 'RETURN_QUARANTINE'::text) OR (NOT (EXISTS ( SELECT 1
                                   FROM f5f_return_rows e
                                  WHERE (e."dispositionId" = d.id))))))))))))) AND (NOT (EXISTS ( SELECT 1
                   FROM ("ProcurementGoodsReceiptLine" rl
                     JOIN "R12SupplierInvoiceAllocation" a ON ((a."receiptLineId" = rl.id)))
                  WHERE (rl."receiptId" = r."receiptId")))) AND (( SELECT COALESCE(sum(e.amount), (0)::numeric) AS "coalesce"
                   FROM f5f_return_rows e
                  WHERE (e."receiptId" = r."receiptId")) = r."acquisitionValue"))
        )
 SELECT "receiptId",
    "orderId",
    "receiptNumber",
    "locationId",
    "postedAt",
    "postedById",
    "valuedLines",
    "validCostLines",
    "acquisitionValue",
    "landedValue",
    "capitalizedValue",
    "quarantinedQuantity"
   FROM f5f_result;


CREATE FUNCTION public."r12_f5f_exec_60a37e132dbe77"()

RETURNS SETOF public."R12F5FImpl_60a37e132dbe77"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_60a37e132dbe77"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_60a37e132dbe77"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5FQuarantineReceipt" AS

SELECT

x."receiptId"::uuid AS "receiptId",
x."orderId"::uuid AS "orderId",
x."receiptNumber"::text COLLATE pg_catalog."default" AS "receiptNumber",
x."locationId"::uuid AS "locationId",
x."postedAt"::timestamp(3) without time zone AS "postedAt",
x."postedById"::uuid AS "postedById",
x."valuedLines"::bigint AS "valuedLines",
x."validCostLines"::bigint AS "validCostLines",
x."acquisitionValue"::numeric AS "acquisitionValue",
x."landedValue"::numeric AS "landedValue",
x."capitalizedValue"::numeric AS "capitalizedValue",
x."quarantinedQuantity"::bigint AS "quarantinedQuantity"

FROM public."r12_f5f_exec_60a37e132dbe77"() x;




CREATE VIEW public."R12F5FImpl_83f02de2fa81f3"

("eventType", "sourceId", "locationId", "eventAt", "actorId", "reference", "amount", "secondaryAmount", "channel", "category", "evidenceState")

AS

 WITH f5f_result AS MATERIALIZED (
         SELECT 'SUPPLIER_RETURN_GRNI'::text AS "eventType",
            e."costEventId" AS "sourceId",
            e."locationId",
            e."eventAt",
            e."actorId",
            e."documentReference" AS reference,
            e.amount,
            (0)::numeric AS "secondaryAmount",
            'PROCUREMENT'::text AS channel,
            'UNBILLED_QUARANTINE_RETURN'::text AS category,
                CASE
                    WHEN (NOT (EXISTS ( SELECT 1
                       FROM "R12F5FQuarantineReceipt" q
                      WHERE (q."receiptId" = e."receiptId")))) THEN 'FULL_QUARANTINE_RECONCILIATION_REQUIRED'::text
                    WHEN (NOT (EXISTS ( SELECT 1
                       FROM "R12AccountingPostedEvent" p
                      WHERE ((p."eventType" = 'PROCUREMENT_RECEIPT'::text) AND (p."sourceId" = e."receiptId") AND (p."locationId" = e."locationId"))))) THEN 'QUARANTINE_RECEIPT_JOURNAL_REQUIRED'::text
                    ELSE 'EVIDENCE_PRESENT'::text
                END AS "evidenceState"
           FROM "R12F5FReturnEvidence" e
        )
 SELECT "eventType",
    "sourceId",
    "locationId",
    "eventAt",
    "actorId",
    reference,
    amount,
    "secondaryAmount",
    channel,
    category,
    "evidenceState"
   FROM f5f_result;


CREATE FUNCTION public."r12_f5f_exec_83f02de2fa81f3"()

RETURNS SETOF public."R12F5FImpl_83f02de2fa81f3"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_83f02de2fa81f3"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_83f02de2fa81f3"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5FSupplierReturnEvent" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."amount"::numeric AS "amount",
x."secondaryAmount"::numeric AS "secondaryAmount",
x."channel"::text COLLATE pg_catalog."default" AS "channel",
x."category"::text COLLATE pg_catalog."default" AS "category",
x."evidenceState"::text COLLATE pg_catalog."default" AS "evidenceState"

FROM public."r12_f5f_exec_83f02de2fa81f3"() x;




CREATE VIEW public."R12F5FImpl_5c0e0358f74274"

("eventType", "sourceId", "locationId", "eventAt", "lineNumber", "accountRole", "debit", "credit")

AS

 WITH eligible AS (
         SELECT "R12AccountingRetailTransferEvent"."eventType",
            "R12AccountingRetailTransferEvent"."sourceId",
            "R12AccountingRetailTransferEvent"."locationId",
            "R12AccountingRetailTransferEvent"."eventAt",
            "R12AccountingRetailTransferEvent"."actorId",
            "R12AccountingRetailTransferEvent".reference,
            "R12AccountingRetailTransferEvent".amount,
            "R12AccountingRetailTransferEvent"."secondaryAmount",
            "R12AccountingRetailTransferEvent".channel,
            "R12AccountingRetailTransferEvent".category,
            "R12AccountingRetailTransferEvent"."evidenceState"
           FROM "R12AccountingRetailTransferEvent"
          WHERE (("R12AccountingRetailTransferEvent"."evidenceState" = 'EVIDENCE_PRESENT'::text) AND (round("R12AccountingRetailTransferEvent".amount, 2) > (0)::numeric) AND (("R12AccountingRetailTransferEvent"."secondaryAmount" >= (0)::numeric) AND ("R12AccountingRetailTransferEvent"."secondaryAmount" <= "R12AccountingRetailTransferEvent".amount)))
        )
 SELECT e."eventType",
    e."sourceId",
    e."locationId",
    e."eventAt",
        CASE t."tenderType"
            WHEN 'CASH'::text THEN 1
            WHEN 'CARD'::text THEN 2
            WHEN 'OTHER'::text THEN 3
            WHEN 'EXCHANGE_CREDIT'::text THEN 4
            ELSE NULL::integer
        END AS "lineNumber",
        CASE t."tenderType"
            WHEN 'CASH'::text THEN 'RETAIL_CASH'::text
            WHEN 'CARD'::text THEN 'RETAIL_CARD_CLEARING'::text
            WHEN 'OTHER'::text THEN 'RETAIL_OTHER_CLEARING'::text
            WHEN 'EXCHANGE_CREDIT'::text THEN 'RETAIL_REFUND_LIABILITY'::text
            ELSE NULL::text
        END AS "accountRole",
    round(t.amount, 2) AS debit,
    (0)::numeric AS credit
   FROM (eligible e
     JOIN "R12RetailTenderAccountingEvidence" t ON ((t."saleId" = e."sourceId")))
  WHERE ((e."eventType" = 'RETAIL_REVENUE'::text) AND (t.amount > (0)::numeric))
UNION ALL
 SELECT e."eventType",
    e."sourceId",
    e."locationId",
    e."eventAt",
    5 AS "lineNumber",
    'RETAIL_SALES'::text AS "accountRole",
    (0)::numeric AS debit,
    round(e.amount, 2) AS credit
   FROM eligible e
  WHERE (e."eventType" = 'RETAIL_REVENUE'::text)
UNION ALL
 SELECT e."eventType",
    e."sourceId",
    e."locationId",
    e."eventAt",
    l."lineNumber",
    l."accountRole",
    l.debit,
    l.credit
   FROM (eligible e
     CROSS JOIN LATERAL ( VALUES (1,
                CASE e."eventType"
                    WHEN 'RETAIL_RETURN'::text THEN 'SALES_RETURNS'::text
                    WHEN 'RETAIL_REFUND_PAYMENT'::text THEN 'RETAIL_REFUND_LIABILITY'::text
                    WHEN 'RETAIL_RETURN_COST'::text THEN 'RESALABLE_INVENTORY'::text
                    WHEN 'TRANSFER_DISPATCH'::text THEN 'INVENTORY_IN_TRANSIT'::text
                    WHEN 'TRANSFER_RECEIPT'::text THEN 'INVENTORY'::text
                    WHEN 'TRANSFER_LOSS'::text THEN 'INVENTORY_LOSS_EXPENSE'::text
                    ELSE NULL::text
                END,
                CASE
                    WHEN (e."eventType" = 'RETAIL_RETURN_COST'::text) THEN (round(e.amount, 2) - round(e."secondaryAmount", 2))
                    ELSE round(e.amount, 2)
                END,(0)::numeric), (2,
                CASE e."eventType"
                    WHEN 'RETAIL_RETURN'::text THEN 'RETAIL_REFUND_LIABILITY'::text
                    WHEN 'RETAIL_REFUND_PAYMENT'::text THEN
                    CASE e.channel
                        WHEN 'CASH'::text THEN 'RETAIL_CASH'::text
                        WHEN 'CARD'::text THEN 'RETAIL_CARD_CLEARING'::text
                        WHEN 'OTHER'::text THEN 'RETAIL_OTHER_CLEARING'::text
                        ELSE NULL::text
                    END
                    WHEN 'RETAIL_RETURN_COST'::text THEN 'COST_OF_GOODS_SOLD'::text
                    WHEN 'TRANSFER_DISPATCH'::text THEN 'INVENTORY'::text
                    WHEN 'TRANSFER_RECEIPT'::text THEN 'INVENTORY_IN_TRANSIT'::text
                    WHEN 'TRANSFER_LOSS'::text THEN 'INVENTORY_IN_TRANSIT'::text
                    ELSE NULL::text
                END,(0)::numeric,round(e.amount, 2)), (3,
                CASE
                    WHEN (e."eventType" = 'RETAIL_RETURN_COST'::text) THEN 'QUARANTINED_INVENTORY'::text
                    ELSE NULL::text
                END,
                CASE
                    WHEN (e."eventType" = 'RETAIL_RETURN_COST'::text) THEN round(e."secondaryAmount", 2)
                    ELSE (0)::numeric
                END,(0)::numeric)) l("lineNumber", "accountRole", debit, credit))
  WHERE ((e."eventType" <> 'RETAIL_REVENUE'::text) AND (l."accountRole" IS NOT NULL) AND ((l.debit > (0)::numeric) OR (l.credit > (0)::numeric)));


CREATE FUNCTION public."r12_f5f_exec_5c0e0358f74274"()

RETURNS SETOF public."R12F5FImpl_5c0e0358f74274"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_5c0e0358f74274"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_5c0e0358f74274"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12AccountingRetailTransferLine" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."lineNumber"::integer AS "lineNumber",
x."accountRole"::text COLLATE pg_catalog."default" AS "accountRole",
x."debit"::numeric AS "debit",
x."credit"::numeric AS "credit"

FROM public."r12_f5f_exec_5c0e0358f74274"() x;




CREATE VIEW public."R12F5FImpl_a6916681ae5cd1"

("eventType", "sourceId", "locationId", "eventAt", "lineNumber", "accountRole", "debit", "credit")

AS

 WITH f5f_result AS MATERIALIZED (
         SELECT 'PROCUREMENT_RECEIPT'::text AS "eventType",
            q."receiptId" AS "sourceId",
            q."locationId",
            q."postedAt" AS "eventAt",
            x."lineNumber",
            x."accountRole",
            x.debit,
            x.credit
           FROM ("R12F5FQuarantineReceipt" q
             CROSS JOIN LATERAL ( VALUES (1,'QUARANTINED_INVENTORY'::text,q."acquisitionValue",(0)::numeric), (2,'GOODS_RECEIVED_NOT_INVOICED'::text,(0)::numeric,q."acquisitionValue")) x("lineNumber", "accountRole", debit, credit))
        UNION ALL
         SELECT e."eventType",
            e."sourceId",
            e."locationId",
            e."eventAt",
            x."lineNumber",
            x."accountRole",
            x.debit,
            x.credit
           FROM ("R12F5FSupplierReturnEvent" e
             CROSS JOIN LATERAL ( VALUES (1,'GOODS_RECEIVED_NOT_INVOICED'::text,e.amount,(0)::numeric), (2,'QUARANTINED_INVENTORY'::text,(0)::numeric,e.amount)) x("lineNumber", "accountRole", debit, credit))
          WHERE (e."evidenceState" = 'EVIDENCE_PRESENT'::text)
        )
 SELECT "eventType",
    "sourceId",
    "locationId",
    "eventAt",
    "lineNumber",
    "accountRole",
    debit,
    credit
   FROM f5f_result;


CREATE FUNCTION public."r12_f5f_exec_a6916681ae5cd1"()

RETURNS SETOF public."R12F5FImpl_a6916681ae5cd1"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_a6916681ae5cd1"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_a6916681ae5cd1"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5FQuarantineAccountingLine" AS

SELECT

x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."lineNumber"::integer AS "lineNumber",
x."accountRole"::text COLLATE pg_catalog."default" AS "accountRole",
x."debit"::numeric AS "debit",
x."credit"::numeric AS "credit"

FROM public."r12_f5f_exec_a6916681ae5cd1"() x;




CREATE VIEW public."R12F5FImpl_f9e78532c91308"

("caseId", "locationId", "eventType", "sourceId", "journalId", "journalAt", "verifiedAt")

AS

 SELECT c.id AS "caseId",
    c."locationId",
    c."sourceType" AS "eventType",
    c."sourceId",
    c."candidateJournalId" AS "journalId",
    j."createdAt" AS "journalAt",
    d."createdAt" AS "verifiedAt"
   FROM ((("R12FinanceCompletionCase" c
     JOIN "R12FinanceCompletionDecision" d ON (((d."caseId" = c.id) AND (d.decision = 'ACCEPTED'::text))))
     JOIN "R12FinancialJournalIntegrity" j ON (((j."journalId" = c."candidateJournalId") AND (j."locationId" = c."locationId"))))
     JOIN LATERAL r12_f5f_historical_event(c."sourceType", c."sourceId", c."locationId") e("eventType", "sourceId", "locationId", "eventAt", "actorId", reference, amount, "secondaryAmount", channel, category, "evidenceState") ON (((e."eventType" = c."sourceType") AND (e."sourceId" = c."sourceId") AND (e."locationId" = c."locationId"))))
  WHERE ((c.kind = 'HISTORICAL_MATCH'::text) AND (j.status = 'POSTED'::text) AND (j."integrityStatus" = 'BALANCED'::text) AND (lower(TRIM(BOTH FROM j."sourceId")) = (c."sourceId")::text) AND (e."evidenceState" = 'EVIDENCE_PRESENT'::text) AND (date_trunc('month'::text, j."createdAt") = date_trunc('month'::text, e."eventAt")) AND (j."createdAt" >= e."eventAt") AND (c.snapshot = r12_f4_journal_snapshot(j."journalId")) AND (c.snapshot = r12_f4_proposed_snapshot(c."sourceType", c."sourceId", c."locationId", c."accountMap")) AND (NOT (EXISTS ( SELECT 1
           FROM "R12AccountingPostedEvent" p
          WHERE ((p."eventType" = c."sourceType") AND (p."sourceId" = c."sourceId") AND (p."locationId" = c."locationId"))))));


CREATE FUNCTION public."r12_f5f_exec_f9e78532c91308"()

RETURNS SETOF public."R12F5FImpl_f9e78532c91308"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_f9e78532c91308"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_f9e78532c91308"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12VerifiedHistoricalMatch" AS

SELECT

x."caseId"::uuid AS "caseId",
x."locationId"::uuid AS "locationId",
x."eventType"::text COLLATE pg_catalog."default" AS "eventType",
x."sourceId"::uuid AS "sourceId",
x."journalId"::uuid AS "journalId",
x."journalAt"::timestamp(3) without time zone AS "journalAt",
x."verifiedAt"::timestamp(3) without time zone AS "verifiedAt"

FROM public."r12_f5f_exec_f9e78532c91308"() x;




CREATE VIEW public."R12F5FImpl_bc1cdf1e6188d0"

("id", "kind", "parentId", "parentJournalId", "locationId", "orderId", "partyKey", "beneficiary", "amount", "reference", "evidenceReference", "note", "economicAt", "recordedById", "createdAt", "voidedById", "voidedAt", "voidReason", "journalId", "postedAt", "decidedById", "status")

AS

 SELECT d.id,
    d.kind,
    d."parentId",
    d."parentJournalId",
    d."locationId",
    d."orderId",
    d."partyKey",
    d.beneficiary,
    d.amount,
    d.reference,
    d."evidenceReference",
    d.note,
    d."economicAt",
    d."recordedById",
    d."createdAt",
    d."voidedById",
    d."voidedAt",
    d."voidReason",
    COALESCE(p."journalId", h."journalId") AS "journalId",
    COALESCE(p."postedAt", h."journalAt") AS "postedAt",
    COALESCE(p."decidedById", h."decidedById") AS "decidedById",
        CASE
            WHEN (d."voidedAt" IS NOT NULL) THEN 'VOIDED'::text
            WHEN ((p."journalId" IS NOT NULL) OR (h."journalId" IS NOT NULL)) THEN 'POSTED'::text
            WHEN (EXISTS ( SELECT 1
               FROM ("R12FinanceCompletionCase" c
                 JOIN "R12FinanceCompletionDecision" x ON (((x."caseId" = c.id) AND (x.decision = 'ACCEPTED'::text))))
              WHERE ((c.kind = 'HISTORICAL_MATCH'::text) AND (c."sourceId" = d.id) AND (c."sourceType" = d.kind) AND (c."locationId" = d."locationId")))) THEN 'RECONCILIATION_REQUIRED'::text
            WHEN (EXISTS ( SELECT 1
               FROM "R12AccountingReviewRegister" r
              WHERE ((r."sourceId" = d.id) AND (r."eventType" = d.kind) AND (r."locationId" = d."locationId") AND (r.status = 'PENDING'::text)))) THEN 'PENDING_REVIEW'::text
            ELSE 'REGISTERED'::text
        END AS status
   FROM (("R12CommercialDocument" d
     LEFT JOIN "R12AccountingPostedEvent" p ON (((p."eventType" = d.kind) AND (p."sourceId" = d.id) AND (p."locationId" = d."locationId"))))
     LEFT JOIN "R12F5FHistoricalSettlementRegister" h ON (((h."eventType" = d.kind) AND (h."sourceId" = d.id) AND (h."locationId" = d."locationId"))));


CREATE FUNCTION public."r12_f5f_exec_bc1cdf1e6188d0"()

RETURNS SETOF public."R12F5FImpl_bc1cdf1e6188d0"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_bc1cdf1e6188d0"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_bc1cdf1e6188d0"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12CommercialDocumentRegister" AS

SELECT

x."id"::uuid AS "id",
x."kind"::text COLLATE pg_catalog."default" AS "kind",
x."parentId"::uuid AS "parentId",
x."parentJournalId"::uuid AS "parentJournalId",
x."locationId"::uuid AS "locationId",
x."orderId"::uuid AS "orderId",
x."partyKey"::text COLLATE pg_catalog."default" AS "partyKey",
x."beneficiary"::text COLLATE pg_catalog."default" AS "beneficiary",
x."amount"::numeric(14,2) AS "amount",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."evidenceReference"::text COLLATE pg_catalog."default" AS "evidenceReference",
x."note"::text COLLATE pg_catalog."default" AS "note",
x."economicAt"::timestamp(3) without time zone AS "economicAt",
x."recordedById"::uuid AS "recordedById",
x."createdAt"::timestamp(3) without time zone AS "createdAt",
x."voidedById"::uuid AS "voidedById",
x."voidedAt"::timestamp(3) without time zone AS "voidedAt",
x."voidReason"::text COLLATE pg_catalog."default" AS "voidReason",
x."journalId"::uuid AS "journalId",
x."postedAt"::timestamp(3) without time zone AS "postedAt",
x."decidedById"::uuid AS "decidedById",
x."status"::text COLLATE pg_catalog."default" AS "status"

FROM public."r12_f5f_exec_bc1cdf1e6188d0"() x;




CREATE VIEW public."R12F5FImpl_16798d5a1c0093"

("caseId", "sourceType", "sourceId", "invoiceId", "locationId", "sourceJournalId", "amount", "clearingRole", "clearingCode", "cogsCode", "direction", "proof", "authorizedById", "authorizedAt", "documentReference", "preparedById", "journalId", "postedAt", "status")

AS

 SELECT a."caseId",
    a."sourceType",
    a."sourceId",
    a."invoiceId",
    a."locationId",
    a."sourceJournalId",
    a.amount,
    a."clearingRole",
    a."clearingCode",
    a."cogsCode",
    a.direction,
    a.proof,
    a."authorizedById",
    a."authorizedAt",
    c."documentReference",
    c."preparedById",
    p."journalId",
    p."postedAt",
        CASE
            WHEN (p."journalId" IS NOT NULL) THEN 'POSTED'::text
            WHEN (EXISTS ( SELECT 1
               FROM "R12AccountingReviewRegister" r
              WHERE ((r."eventType" = 'COMMERCIAL_COGS_ALLOCATION'::text) AND (r."sourceId" = a."caseId") AND (r."locationId" = a."locationId") AND (r.status = 'PENDING'::text)))) THEN 'PENDING_REVIEW'::text
            ELSE 'AUTHORIZED'::text
        END AS status
   FROM (("R12F5ECostAllocation" a
     JOIN "R12FinanceCompletionCase" c ON ((c.id = a."caseId")))
     LEFT JOIN "R12AccountingPostedEvent" p ON (((p."eventType" = 'COMMERCIAL_COGS_ALLOCATION'::text) AND (p."sourceId" = a."caseId") AND (p."locationId" = a."locationId"))));


CREATE FUNCTION public."r12_f5f_exec_16798d5a1c0093"()

RETURNS SETOF public."R12F5FImpl_16798d5a1c0093"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_16798d5a1c0093"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_16798d5a1c0093"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5ECostAllocationRegister" AS

SELECT

x."caseId"::uuid AS "caseId",
x."sourceType"::text COLLATE pg_catalog."default" AS "sourceType",
x."sourceId"::uuid AS "sourceId",
x."invoiceId"::uuid AS "invoiceId",
x."locationId"::uuid AS "locationId",
x."sourceJournalId"::uuid AS "sourceJournalId",
x."amount"::numeric(14,2) AS "amount",
x."clearingRole"::text COLLATE pg_catalog."default" AS "clearingRole",
x."clearingCode"::text COLLATE pg_catalog."default" AS "clearingCode",
x."cogsCode"::text COLLATE pg_catalog."default" AS "cogsCode",
x."direction"::text COLLATE pg_catalog."default" AS "direction",
x."proof"::jsonb AS "proof",
x."authorizedById"::uuid AS "authorizedById",
x."authorizedAt"::timestamp(3) without time zone AS "authorizedAt",
x."documentReference"::text COLLATE pg_catalog."default" AS "documentReference",
x."preparedById"::uuid AS "preparedById",
x."journalId"::uuid AS "journalId",
x."postedAt"::timestamp(3) without time zone AS "postedAt",
x."status"::text COLLATE pg_catalog."default" AS "status"

FROM public."r12_f5f_exec_16798d5a1c0093"() x;




CREATE VIEW public."R12F5FImpl_1d9ff8d867d0fe"

("costEventId", "locationId", "variantId", "movementId", "eventAt", "actorId", "dispositionId", "documentReference", "quantity", "amount", "receiptLineId", "receiptId", "receiptNumber", "orderId", "claimId", "claimNumber", "claimCreatorId", "claimLineId", "journalId", "postedAt", "decidedById", "status")

AS

 WITH f5f_result AS MATERIALIZED (
         SELECT e."costEventId",
            e."locationId",
            e."variantId",
            e."movementId",
            e."eventAt",
            e."actorId",
            e."dispositionId",
            e."documentReference",
            e.quantity,
            e.amount,
            e."receiptLineId",
            e."receiptId",
            e."receiptNumber",
            e."orderId",
            e."claimId",
            e."claimNumber",
            e."claimCreatorId",
            e."claimLineId",
            p."journalId",
            p."postedAt",
            p."decidedById",
                CASE
                    WHEN (p."journalId" IS NOT NULL) THEN 'POSTED'::text
                    WHEN (q."receiptId" IS NULL) THEN 'ALLOCATION_REQUIRED'::text
                    ELSE 'AWAITING_ACCOUNTING'::text
                END AS status
           FROM (("R12F5FReturnEvidence" e
             LEFT JOIN "R12F5FQuarantineReceipt" q ON ((q."receiptId" = e."receiptId")))
             LEFT JOIN "R12AccountingPostedEvent" p ON (((p."eventType" = 'SUPPLIER_RETURN_GRNI'::text) AND (p."sourceId" = e."costEventId") AND (p."locationId" = e."locationId"))))
        )
 SELECT "costEventId",
    "locationId",
    "variantId",
    "movementId",
    "eventAt",
    "actorId",
    "dispositionId",
    "documentReference",
    quantity,
    amount,
    "receiptLineId",
    "receiptId",
    "receiptNumber",
    "orderId",
    "claimId",
    "claimNumber",
    "claimCreatorId",
    "claimLineId",
    "journalId",
    "postedAt",
    "decidedById",
    status
   FROM f5f_result;


CREATE FUNCTION public."r12_f5f_exec_1d9ff8d867d0fe"()

RETURNS SETOF public."R12F5FImpl_1d9ff8d867d0fe"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_1d9ff8d867d0fe"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_1d9ff8d867d0fe"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5FSupplierReturnRegister" AS

SELECT

x."costEventId"::uuid AS "costEventId",
x."locationId"::uuid AS "locationId",
x."variantId"::uuid AS "variantId",
x."movementId"::uuid AS "movementId",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."actorId"::uuid AS "actorId",
x."dispositionId"::uuid AS "dispositionId",
x."documentReference"::text COLLATE pg_catalog."default" AS "documentReference",
x."quantity"::integer AS "quantity",
x."amount"::numeric AS "amount",
x."receiptLineId"::uuid AS "receiptLineId",
x."receiptId"::uuid AS "receiptId",
x."receiptNumber"::text COLLATE pg_catalog."default" AS "receiptNumber",
x."orderId"::uuid AS "orderId",
x."claimId"::uuid AS "claimId",
x."claimNumber"::text COLLATE pg_catalog."default" AS "claimNumber",
x."claimCreatorId"::uuid AS "claimCreatorId",
x."claimLineId"::uuid AS "claimLineId",
x."journalId"::uuid AS "journalId",
x."postedAt"::timestamp(3) without time zone AS "postedAt",
x."decidedById"::uuid AS "decidedById",
x."status"::text COLLATE pg_catalog."default" AS "status"

FROM public."r12_f5f_exec_1d9ff8d867d0fe"() x;




CREATE VIEW public."R12F5FImpl_b43e1b49b4290b"

("sourceType", "sourceId", "locationId", "reference", "amount", "eventAt", "exception")

AS

 SELECT u."sourceType",
    u."sourceId",
    u."locationId",
    u.reference,
    u.amount,
    u."eventAt",
    u.exception
   FROM ( SELECT u_1."sourceType",
            u_1."sourceId",
            u_1."locationId",
            u_1.reference,
            u_1.amount,
            u_1."eventAt",
            u_1.exception
           FROM ( SELECT u_1_1."sourceType",
                    u_1_1."sourceId",
                    u_1_1."locationId",
                    u_1_1.reference,
                    u_1_1.amount,
                    u_1_1."eventAt",
                    u_1_1.exception
                   FROM ( SELECT u_1_1_1."sourceType",
                            u_1_1_1."sourceId",
                            u_1_1_1."locationId",
                            u_1_1_1.reference,
                            u_1_1_1.amount,
                            u_1_1_1."eventAt",
                            u_1_1_1.exception
                           FROM ( SELECT 'SUPPLIER_INVOICE'::text AS "sourceType",
                                    i."invoiceId" AS "sourceId",
                                    i."locationId",
                                    i."invoiceNumber" AS reference,
                                    (i."invoiceTotal")::numeric AS amount,
                                    i."invoiceDate" AS "eventAt",
                                    i."evidenceState" AS exception
                                   FROM "R12AccountingSupplierInvoiceEvidence" i
                                  WHERE (i."evidenceState" <> 'EVIDENCE_PRESENT'::text)
                                UNION ALL
                                 SELECT 'SUPPLIER_CLAIM'::text AS "sourceType",
                                    c.id AS "sourceId",
                                    po."warehouseId" AS "locationId",
                                    c."claimNumber" AS reference,
                                    c."claimedAmount" AS amount,
                                    c."createdAt" AS "eventAt",
                                    'SUPPLIER_CREDIT_OR_RETURN_ALLOCATION_REQUIRED'::text AS exception
                                   FROM ("ProcurementSupplierClaim" c
                                     JOIN "PurchaseOrder" po ON ((po.id = c."orderId")))
                                  WHERE ((c.status)::text <> ALL (ARRAY['REJECTED'::text, 'CANCELLED'::text]))
                                UNION ALL
                                 SELECT 'LANDED_COST_DOCUMENT'::text AS "sourceType",
                                    c.id AS "sourceId",
                                    po."warehouseId" AS "locationId",
                                    c."documentRef" AS reference,
                                    c.amount,
                                    c."createdAt" AS "eventAt",
                                    'LANDED_COST_PAYABLE_CLEARANCE_REQUIRED'::text AS exception
                                   FROM (("ProcurementLandedCost" c
                                     JOIN "ProcurementGoodsReceipt" r ON ((r.id = c."receiptId")))
                                     JOIN "PurchaseOrder" po ON ((po.id = r."orderId")))
                                  WHERE ((r.status)::text = 'POSTED'::text)
                                UNION ALL
                                 SELECT 'INVENTORY_VALUATION'::text AS "sourceType",
                                    e.id AS "sourceId",
                                    e."locationId",
                                    e."requestId" AS reference,
                                    abs(e."valueDelta") AS amount,
                                    e."createdAt" AS "eventAt",
CASE (e.type)::text
 WHEN 'OPENING'::text THEN 'OPENING_BALANCE_RECONCILIATION_REQUIRED'::text
 WHEN 'REVALUATION'::text THEN 'VALUATION_ACCOUNTING_POLICY_REQUIRED'::text
 WHEN 'POSITIVE_ADJUSTMENT'::text THEN 'INVENTORY_GAIN_CLASSIFICATION_REQUIRED'::text
 WHEN 'SUPPLIER_RETURN'::text THEN 'SUPPLIER_RETURN_FINANCIAL_ALLOCATION_REQUIRED'::text
 ELSE NULL::text
END AS exception
                                   FROM "InventoryCostEvent" e
                                  WHERE ((e.type)::text = ANY (ARRAY['OPENING'::text, 'REVALUATION'::text, 'POSITIVE_ADJUSTMENT'::text, 'SUPPLIER_RETURN'::text]))) u_1_1_1
                          WHERE (NOT ((u_1_1_1."sourceType" = 'INVENTORY_VALUATION'::text) AND (EXISTS ( SELECT 1
                                   FROM "R12AccountingValuationEvidence" v
                                  WHERE ((v."costEventId" = u_1_1_1."sourceId") AND (v."locationId" = u_1_1_1."locationId") AND (v."evidenceState" = 'EVIDENCE_PRESENT'::text) AND ((EXISTS ( SELECT 1
   FROM "R12AccountingPostedEvent" p
  WHERE ((p."sourceId" = v."costEventId") AND (p."locationId" = v."locationId") AND (p."eventType" = v."eventType")))) OR (EXISTS ( SELECT 1
   FROM "R12VerifiedHistoricalMatch" h
  WHERE ((h."sourceId" = v."costEventId") AND (h."locationId" = v."locationId") AND (h."eventType" = v."eventType"))))))))))) u_1_1
                  WHERE (NOT ((u_1_1."sourceType" = 'LANDED_COST_DOCUMENT'::text) AND (EXISTS ( SELECT 1
                           FROM "R12LandedCostLiabilityRegister" l
                          WHERE ((l."costId" = u_1_1."sourceId") AND (l."locationId" = u_1_1."locationId") AND (l."evidenceState" = 'EVIDENCE_PRESENT'::text))))))
                UNION ALL
                 SELECT 'SUPPLIER_DISCOUNT_CLEARING'::text AS "sourceType",
                    i.id AS "sourceId",
                    po."warehouseId" AS "locationId",
                    i."invoiceNumber" AS reference,
                    (i."discountTotal")::numeric AS amount,
                    p."eventAt",
                    'PURCHASE_DISCOUNT_FINAL_COST_ALLOCATION_REQUIRED'::text AS exception
                   FROM (("ProcurementSupplierInvoice" i
                     JOIN "PurchaseOrder" po ON ((po.id = i."orderId")))
                     JOIN "R12AccountingPostedEvent" p ON (((p."eventType" = 'PROCUREMENT_INVOICE'::text) AND (p."sourceId" = i.id))))
                  WHERE (i."discountTotal" > (0)::numeric)
                UNION ALL
                 SELECT 'SUPPLIER_CREDIT_CLEARING'::text AS "sourceType",
                    x.id AS "sourceId",
                    x."locationId",
                    x.reference,
                    (x.amount)::numeric AS amount,
                    x."economicAt" AS "eventAt",
                    'SUPPLIER_CREDIT_FINAL_COST_ALLOCATION_REQUIRED'::text AS exception
                   FROM "R12CommercialDocumentRegister" x
                  WHERE ((x.kind = 'SUPPLIER_CREDIT_NOTE'::text) AND (x.status = 'POSTED'::text))) u_1
          WHERE (NOT ((u_1."sourceType" = ANY (ARRAY['SUPPLIER_DISCOUNT_CLEARING'::text, 'SUPPLIER_CREDIT_CLEARING'::text])) AND (EXISTS ( SELECT 1
                   FROM "R12F5ECostAllocationRegister" a
                  WHERE ((a."sourceType" = u_1."sourceType") AND (a."sourceId" = u_1."sourceId") AND (a."locationId" = u_1."locationId") AND (a.amount = u_1.amount) AND (a.status = 'POSTED'::text))))))
        UNION ALL
         SELECT 'COMMERCIAL_COGS_RETURN_RECONCILIATION'::text AS "sourceType",
            a."caseId" AS "sourceId",
            a."locationId",
            a."documentReference" AS reference,
            (a.amount)::numeric AS amount,
            (min(ra."createdAt"))::timestamp(3) without time zone AS "eventAt",
            'SUBSEQUENT_RETURN_COST_ALLOCATION_REQUIRED'::text AS exception
           FROM (("R12F5ECostAllocationRegister" a
             JOIN "InventoryReturnCostEntitlement" ent ON (((ent."originalCostEventId")::text IN ( SELECT jsonb_array_elements_text((a.proof -> 'saleCostIds'::text)) AS jsonb_array_elements_text))))
             JOIN "InventoryReturnCostAllocation" ra ON (((ra."entitlementId" = ent.id) AND (ra."createdAt" > a."authorizedAt"))))
          WHERE (a.status = 'POSTED'::text)
          GROUP BY a."caseId", a."locationId", a."documentReference", a.amount) u
  WHERE (NOT (((u."sourceType" = 'INVENTORY_VALUATION'::text) AND (u.exception = 'SUPPLIER_RETURN_FINANCIAL_ALLOCATION_REQUIRED'::text) AND (EXISTS ( SELECT 1
           FROM "R12F5FSupplierReturnRegister" r
          WHERE ((r."costEventId" = u."sourceId") AND (r."locationId" = u."locationId") AND (r.status = 'POSTED'::text))))) OR ((u."sourceType" = 'SUPPLIER_CLAIM'::text) AND (EXISTS ( SELECT 1
           FROM "R12F5FResolvedReturnClaim" c
          WHERE ((c."claimId" = u."sourceId") AND (c."locationId" = u."locationId")))))))
UNION ALL
 SELECT 'HISTORICAL_COMMERCIAL_PAYMENT'::text AS "sourceType",
    d.id AS "sourceId",
    d."locationId",
    d.reference,
    (d.amount)::numeric AS amount,
    d."economicAt" AS "eventAt",
    'HISTORICAL_SETTLEMENT_EVIDENCE_CHANGED'::text AS exception
   FROM "R12CommercialDocumentRegister" d
  WHERE (d.status = 'RECONCILIATION_REQUIRED'::text);


CREATE FUNCTION public."r12_f5f_exec_b43e1b49b4290b"()

RETURNS SETOF public."R12F5FImpl_b43e1b49b4290b"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_b43e1b49b4290b"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_b43e1b49b4290b"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12AccountingUnresolvedEvidence" AS

SELECT

x."sourceType"::text COLLATE pg_catalog."default" AS "sourceType",
x."sourceId"::uuid AS "sourceId",
x."locationId"::uuid AS "locationId",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."amount"::numeric AS "amount",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."exception"::text COLLATE pg_catalog."default" AS "exception"

FROM public."r12_f5f_exec_b43e1b49b4290b"() x;




CREATE VIEW public."R12F5FImpl_dcecce178a1973"

("parentType", "parentId", "parentJournalId", "locationId", "orderId", "partyKey", "beneficiary", "reference", "eventAt", "recognizedAt", "recognizedAmount", "accountRole", "accountCode", "postedPayments", "postedCredits", "reservedAmount", "outstandingPayable", "availablePayable")

AS

 SELECT p."parentType",
    p."parentId",
    p."parentJournalId",
    p."locationId",
    p."orderId",
    p."partyKey",
    p.beneficiary,
    p.reference,
    p."eventAt",
    p."recognizedAt",
    p."recognizedAmount",
    p."accountRole",
    p."accountCode",
    COALESCE(t."postedPayments", (0)::numeric) AS "postedPayments",
    COALESCE(t."postedCredits", (0)::numeric) AS "postedCredits",
    COALESCE(t."reservedAmount", (0)::numeric) AS "reservedAmount",
    ((p."recognizedAmount" - COALESCE(t."postedPayments", (0)::numeric)) - COALESCE(t."postedCredits", (0)::numeric)) AS "outstandingPayable",
    (p."recognizedAmount" - COALESCE(t."reservedAmount", (0)::numeric)) AS "availablePayable"
   FROM ("R12F5DPayableEvidence" p
     LEFT JOIN LATERAL ( SELECT sum(d.amount) FILTER (WHERE ((d.status = 'POSTED'::text) AND (d.kind = ANY (ARRAY['DIRECT_SUPPLIER_SETTLEMENT'::text, 'LANDED_COST_SETTLEMENT'::text])))) AS "postedPayments",
            sum(d.amount) FILTER (WHERE ((d.status = 'POSTED'::text) AND (d.kind = 'SUPPLIER_CREDIT_NOTE'::text))) AS "postedCredits",
            sum(d.amount) FILTER (WHERE (d.status <> 'VOIDED'::text)) AS "reservedAmount"
           FROM "R12CommercialDocumentRegister" d
          WHERE (d."parentJournalId" = p."parentJournalId")) t ON (true));


CREATE FUNCTION public."r12_f5f_exec_dcecce178a1973"()

RETURNS SETOF public."R12F5FImpl_dcecce178a1973"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_dcecce178a1973"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_dcecce178a1973"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12F5DPayableRegister" AS

SELECT

x."parentType"::text COLLATE pg_catalog."default" AS "parentType",
x."parentId"::uuid AS "parentId",
x."parentJournalId"::uuid AS "parentJournalId",
x."locationId"::uuid AS "locationId",
x."orderId"::uuid AS "orderId",
x."partyKey"::text COLLATE pg_catalog."default" AS "partyKey",
x."beneficiary"::text COLLATE pg_catalog."default" AS "beneficiary",
x."reference"::text COLLATE pg_catalog."default" AS "reference",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."recognizedAt"::timestamp(3) without time zone AS "recognizedAt",
x."recognizedAmount"::numeric AS "recognizedAmount",
x."accountRole"::text COLLATE pg_catalog."default" AS "accountRole",
x."accountCode"::text COLLATE pg_catalog."default" AS "accountCode",
x."postedPayments"::numeric AS "postedPayments",
x."postedCredits"::numeric AS "postedCredits",
x."reservedAmount"::numeric AS "reservedAmount",
x."outstandingPayable"::numeric AS "outstandingPayable",
x."availablePayable"::numeric AS "availablePayable"

FROM public."r12_f5f_exec_dcecce178a1973"() x;




CREATE VIEW public."R12F5FImpl_a86cb0937d650d"

("reviewId", "invoiceLineId", "receiptLineId", "quantity", "grossAmount", "taxAmount", "discountAmount", "createdAt", "invoiceId", "invoiceNumber", "orderId", "locationId", "receiptId", "receiptNumber", "eventAt", "preparedById", "status", "journalId", "netPayable")

AS

 SELECT a."reviewId",
    a."invoiceLineId",
    a."receiptLineId",
    a.quantity,
    a."grossAmount",
    a."taxAmount",
    a."discountAmount",
    a."createdAt",
    il."invoiceId",
    i."invoiceNumber",
    i."orderId",
    po."warehouseId" AS "locationId",
    rl."receiptId",
    gr."receiptNumber",
    review."eventAt",
    review."preparedById",
    COALESCE(d.decision, 'PENDING'::text) AS status,
    d."journalId",
    ((a."grossAmount" + a."taxAmount") - a."discountAmount") AS "netPayable"
   FROM ((((((("R12SupplierInvoiceAllocation" a
     JOIN "ProcurementSupplierInvoiceLine" il ON ((il.id = a."invoiceLineId")))
     JOIN "ProcurementSupplierInvoice" i ON ((i.id = il."invoiceId")))
     JOIN "PurchaseOrder" po ON ((po.id = i."orderId")))
     JOIN "ProcurementGoodsReceiptLine" rl ON ((rl.id = a."receiptLineId")))
     JOIN "ProcurementGoodsReceipt" gr ON ((gr.id = rl."receiptId")))
     JOIN "R12AccountingPostingReview" review ON ((review.id = a."reviewId")))
     LEFT JOIN "R12AccountingPostingDecision" d ON ((d."reviewId" = a."reviewId")));


CREATE FUNCTION public."r12_f5f_exec_a86cb0937d650d"()

RETURNS SETOF public."R12F5FImpl_a86cb0937d650d"

LANGUAGE plpgsql

STABLE

SECURITY INVOKER

SET search_path TO pg_catalog,public

SET jit TO off

SET join_collapse_limit TO 4

SET from_collapse_limit TO 4

SET geqo_threshold TO 8

SET work_mem TO '4MB'

SET max_parallel_workers_per_gather TO 0

AS 'BEGIN RETURN QUERY EXECUTE ''SELECT * FROM public."R12F5FImpl_a86cb0937d650d"''; END;';


REVOKE ALL ON FUNCTION public."r12_f5f_exec_a86cb0937d650d"()

FROM PUBLIC;


CREATE OR REPLACE VIEW public."R12SupplierInvoiceAllocationRegister" AS

SELECT

x."reviewId"::uuid AS "reviewId",
x."invoiceLineId"::uuid AS "invoiceLineId",
x."receiptLineId"::uuid AS "receiptLineId",
x."quantity"::integer AS "quantity",
x."grossAmount"::numeric(18,2) AS "grossAmount",
x."taxAmount"::numeric(18,2) AS "taxAmount",
x."discountAmount"::numeric(18,2) AS "discountAmount",
x."createdAt"::timestamp(3) without time zone AS "createdAt",
x."invoiceId"::uuid AS "invoiceId",
x."invoiceNumber"::text COLLATE pg_catalog."default" AS "invoiceNumber",
x."orderId"::uuid AS "orderId",
x."locationId"::uuid AS "locationId",
x."receiptId"::uuid AS "receiptId",
x."receiptNumber"::text COLLATE pg_catalog."default" AS "receiptNumber",
x."eventAt"::timestamp(3) without time zone AS "eventAt",
x."preparedById"::uuid AS "preparedById",
x."status"::text COLLATE pg_catalog."default" AS "status",
x."journalId"::uuid AS "journalId",
x."netPayable"::numeric AS "netPayable"

FROM public."r12_f5f_exec_a86cb0937d650d"() x;




DO $f5f_helper_permissions$

BEGIN

 IF EXISTS (

  SELECT 1

  FROM pg_class c

  JOIN pg_namespace n
   ON n.oid=c.relnamespace

  CROSS JOIN LATERAL aclexplode(

   COALESCE(
    c.relacl,
    acldefault('r',c.relowner)
   )

  ) x

  WHERE n.nspname='public'

   AND starts_with(c.relname,'R12F5FImpl_')

   AND x.grantee<>c.relowner

 ) THEN

  RAISE EXCEPTION

   'Unexpected implementation view privileges';

 END IF;

 IF EXISTS (

  SELECT 1

  FROM pg_proc p

  JOIN pg_namespace n
   ON n.oid=p.pronamespace

  CROSS JOIN LATERAL aclexplode(

   COALESCE(
    p.proacl,
    acldefault('f',p.proowner)
   )

  ) x

  WHERE n.nspname='public'

   AND starts_with(p.proname,'r12_f5f_exec_')

   AND x.grantee<>p.proowner

 ) THEN

  RAISE EXCEPTION

   'Unexpected accounting helper function privileges';

 END IF;

END;

$f5f_helper_permissions$;


COMMIT;
