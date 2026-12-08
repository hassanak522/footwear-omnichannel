BEGIN;

SET LOCAL search_path = public, pg_catalog;

-- ======================================================
-- IMMUTABLE RECEIPT-LEVEL INVOICE ALLOCATION SNAPSHOTS
-- ======================================================

CREATE TABLE "R12SupplierInvoiceAllocation" (
    "reviewId" UUID NOT NULL
        REFERENCES "R12AccountingPostingReview"("id")
        ON DELETE RESTRICT,

    "invoiceLineId" UUID NOT NULL
        REFERENCES "ProcurementSupplierInvoiceLine"("id")
        ON DELETE RESTRICT,

    "receiptLineId" UUID NOT NULL
        REFERENCES "ProcurementGoodsReceiptLine"("id")
        ON DELETE RESTRICT,

    "quantity" INTEGER NOT NULL CHECK ("quantity" > 0),

    "grossAmount" NUMERIC(18,2) NOT NULL
        CHECK ("grossAmount" > 0),

    "taxAmount" NUMERIC(18,2) NOT NULL
        CHECK ("taxAmount" >= 0),

    "discountAmount" NUMERIC(18,2) NOT NULL
        CHECK ("discountAmount" >= 0),

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("reviewId","invoiceLineId","receiptLineId"),

    CHECK ("discountAmount" <= "grossAmount")
);

CREATE INDEX "R12SupplierInvoiceAllocation_receiptLineId_idx"
ON "R12SupplierInvoiceAllocation"("receiptLineId");

CREATE INDEX "R12SupplierInvoiceAllocation_invoiceLineId_idx"
ON "R12SupplierInvoiceAllocation"("invoiceLineId");

CREATE TRIGGER r12_f5c_allocation_immutable
BEFORE UPDATE OR DELETE
ON "R12SupplierInvoiceAllocation"
FOR EACH ROW
EXECUTE FUNCTION r12_expense_history_immutable();

-- Preserve original full-order historical evidence.

DO $block$
DECLARE d text;
BEGIN
    d := regexp_replace(
        pg_get_viewdef(
            '"R12AccountingSupplierInvoiceEvidence"'::regclass,
            false
        ),
        ';[[:space:]]*$',''
    );

    EXECUTE
        'CREATE VIEW "R12F5CLegacySupplierInvoiceEvidence" AS '
        || d;
END;
$block$;

-- ======================================================
-- DETERMINISTIC RECEIPT ALLOCATION
-- ======================================================

CREATE FUNCTION r12_f5c_invoice_plan(p_invoice UUID)
RETURNS TABLE (
    "invoiceLineId" UUID,
    "receiptLineId" UUID,
    "quantity" INTEGER,
    "grossAmount" NUMERIC,
    "taxAmount" NUMERIC,
    "discountAmount" NUMERIC
)
LANGUAGE SQL
STABLE
AS $function$

WITH candidates AS (
    SELECT
        il.id AS invoice_line,
        rl.id AS receipt_line,
        il.quantity AS required_quantity,
        il."unitCost" AS unit_cost,
        r."postedAt" AS receipt_at,
        r.id AS receipt_id,

        greatest(
            rl."acceptedQty" -
            coalesce(used.quantity,0),
            0
        ) AS available

    FROM "ProcurementSupplierInvoice" i

    JOIN "ProcurementSupplierInvoiceLine" il
        ON il."invoiceId" = i.id

    JOIN "PurchaseOrderLine" pl
        ON pl.id = il."orderLineId"
        AND pl."orderId" = i."orderId"

    JOIN "ProcurementOrderLineTerms" t
        ON t."orderLineId" = pl.id

    JOIN "ProcurementGoodsReceiptLine" rl
        ON rl."orderLineId" = il."orderLineId"

    JOIN "ProcurementGoodsReceipt" r
        ON r.id = rl."receiptId"
        AND r."orderId" = i."orderId"

    JOIN "R12AccountingReceiptEvidence" e
        ON e."receiptId" = r.id

    JOIN "R12AccountingPostedEvent" posted
        ON posted."eventType" = 'PROCUREMENT_RECEIPT'
        AND posted."sourceId" = r.id
        AND posted."locationId" = e."locationId"

    JOIN LATERAL (
        SELECT m.*
        FROM "ProcurementInvoiceMatch" m
        WHERE m."invoiceId" = i.id
        ORDER BY m."createdAt" DESC,m.id DESC
        LIMIT 1
    ) m ON TRUE

    LEFT JOIN LATERAL (
        SELECT sum(a.quantity) AS quantity

        FROM "R12SupplierInvoiceAllocation" a

        JOIN "ProcurementSupplierInvoiceLine" other
            ON other.id = a."invoiceLineId"

        JOIN "R12AccountingPostingDecision" d
            ON d."reviewId" = a."reviewId"
            AND d.decision = 'POSTED'

        WHERE a."receiptLineId" = rl.id
          AND other."invoiceId" <> i.id
    ) used ON TRUE

    WHERE i.id = p_invoice

      AND r.status::text = 'POSTED'

      AND r."postedAt" <= m."createdAt"

      AND e."valuedLines" > 0

      AND e."valuedLines" = e."validCostLines"

      AND e."quarantinedQuantity" = 0

      AND e."capitalizedValue" =
          e."acquisitionValue" + e."landedValue"

      AND rl."acceptedQty" > 0

      AND rl."quarantinedQty" = 0

      AND il."unitCost" = rl."unitCostSnapshot"

      AND il."unitCost" = pl."unitCost"

      AND il."unitCost" = t."unitCostSnapshot"

      AND NOT EXISTS (
          SELECT 1
          FROM "ProcurementDisposition" disposition
          WHERE disposition."receiptLineId" = rl.id
      )
),
running AS (
    SELECT c.*,

        coalesce(
            sum(available) OVER (
                PARTITION BY invoice_line
                ORDER BY receipt_at,receipt_id,receipt_line
                ROWS BETWEEN UNBOUNDED PRECEDING
                         AND 1 PRECEDING
            ),0
        ) AS prior_available

    FROM candidates c
),
allocated AS (
    SELECT
        invoice_line,
        receipt_line,

        least(
            available,
            greatest(
                required_quantity-prior_available,0
            )
        )::integer AS quantity,

        unit_cost

    FROM running
),
gross AS (
    SELECT
        a.*,

        a.quantity * a.unit_cost AS gross_value

    FROM allocated a

    WHERE a.quantity > 0
),
weighted AS (
    SELECT g.*,

        sum(gross_value) OVER (
            ORDER BY invoice_line,receipt_line
            ROWS UNBOUNDED PRECEDING
        ) AS cumulative_gross

    FROM gross g
)

SELECT
    w.invoice_line,
    w.receipt_line,
    w.quantity,
    w.gross_value,

    round(
        i."taxTotal"*w.cumulative_gross/
        nullif(i."merchandiseTotal",0),2
    ) -

    round(
        i."taxTotal"*(w.cumulative_gross-w.gross_value)/
        nullif(i."merchandiseTotal",0),2
    ),

    round(
        i."discountTotal"*w.cumulative_gross/
        nullif(i."merchandiseTotal",0),2
    ) -

    round(
        i."discountTotal"*(w.cumulative_gross-w.gross_value)/
        nullif(i."merchandiseTotal",0),2
    )

FROM weighted w

JOIN "ProcurementSupplierInvoice" i
    ON i.id = p_invoice;

$function$;

-- ======================================================
-- SUPPLIER INVOICE FINANCIAL ELIGIBILITY
-- ======================================================

CREATE FUNCTION r12_f5c_invoice_eligible(p_invoice UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
AS $function$
DECLARE
    i "ProcurementSupplierInvoice"%ROWTYPE;
    m "ProcurementInvoiceMatch"%ROWTYPE;
    g numeric;
    t numeric;
    d numeric;
BEGIN
    SELECT * INTO i
    FROM "ProcurementSupplierInvoice"
    WHERE id=p_invoice;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    SELECT * INTO m
    FROM "ProcurementInvoiceMatch"
    WHERE "invoiceId"=i.id
    ORDER BY "createdAt" DESC,id DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    IF i.status::text <> 'MATCHED'
       OR i.currency <> 'PKR'
       OR i."invoiceTotal" <= 0
       OR i."merchandiseTotal" <= 0
       OR i."taxTotal" < 0
       OR i."discountTotal" < 0
       OR i."discountTotal" > i."merchandiseTotal"
       OR i."invoiceTotal" <>
          i."merchandiseTotal"+i."taxTotal"-i."discountTotal"
       OR m.result::text <> 'MATCHED'
       OR m."quantityVariance" <> 0
       OR m."expectedAmount" <> i."merchandiseTotal"
       OR m."invoicedAmount" <> i."invoiceTotal"
       OR m."amountVariance" <> i."taxTotal"-i."discountTotal"
       OR m."reviewedById" = i."createdById"
       OR length(btrim(coalesce(
          i."documentReference",''
       ))) < 3
    THEN
        RETURN FALSE;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM "ProcurementSupplierInvoiceLine"
        WHERE "invoiceId"=i.id
    ) THEN
        RETURN FALSE;
    END IF;

    -- Existing historical invoices without receipt-level
    -- allocations must not be reused as fresh entitlement.

    IF EXISTS (
        SELECT 1

        FROM "ProcurementSupplierInvoice" other

        JOIN "R12AccountingPostedEvent" p
          ON p."eventType"='PROCUREMENT_INVOICE'
          AND p."sourceId"=other.id

        WHERE other."orderId"=i."orderId"
          AND other.id<>i.id

          AND NOT EXISTS (
              SELECT 1
              FROM "R12SupplierInvoiceAllocation" a
              WHERE a."reviewId"=p."reviewId"
          )
    ) THEN
        RETURN FALSE;
    END IF;

    IF EXISTS (
        SELECT 1

        FROM "ProcurementSupplierInvoice" other

        JOIN "R12FinanceCompletionCase" c
          ON c."sourceId"=other.id
          AND c."sourceType"='PROCUREMENT_INVOICE'
          AND c.kind='HISTORICAL_MATCH'

        JOIN "R12FinanceCompletionDecision" d
          ON d."caseId"=c.id
          AND d.decision='ACCEPTED'

        WHERE other."orderId"=i."orderId"
          AND other.id<>i.id
    ) THEN
        RETURN FALSE;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "ProcurementSupplierInvoiceLine" il

        LEFT JOIN LATERAL (
            SELECT
                sum(p.quantity) AS quantity,
                sum(p."grossAmount") AS gross
            FROM r12_f5c_invoice_plan(i.id) p
            WHERE p."invoiceLineId"=il.id
        ) plan ON TRUE

        WHERE il."invoiceId"=i.id
          AND (
              il.quantity<=0
              OR il."unitCost"<=0
              OR il."lineTotal"<>il.quantity*il."unitCost"
              OR coalesce(plan.quantity,0)<>il.quantity
              OR coalesce(plan.gross,0)<>il."lineTotal"
          )
    ) THEN
        RETURN FALSE;
    END IF;

    SELECT
        coalesce(sum("grossAmount"),0),
        coalesce(sum("taxAmount"),0),
        coalesce(sum("discountAmount"),0)

    INTO g,t,d

    FROM r12_f5c_invoice_plan(i.id);

    RETURN
        g=i."merchandiseTotal"
        AND t=i."taxTotal"
        AND d=i."discountTotal";

END;
$function$;

CREATE OR REPLACE VIEW
"R12AccountingSupplierInvoiceEvidence" AS

SELECT
    old."invoiceId",
    old."orderId",
    old."supplierId",
    old."invoiceNumber",
    old."locationId",
    old."invoiceTotal",
    old."invoiceDate",
    old."matchedAt",
    old."reviewedById",

    CASE

      WHEN EXISTS (
          SELECT 1
          FROM "R12AccountingPostedEvent" p
          WHERE p."eventType"='PROCUREMENT_INVOICE'
            AND p."sourceId"=old."invoiceId"
            AND NOT EXISTS (
                SELECT 1
                FROM "R12SupplierInvoiceAllocation" a
                WHERE a."reviewId"=p."reviewId"
            )
      )
      THEN old."evidenceState"

      WHEN EXISTS (
          SELECT 1
          FROM "R12FinanceCompletionCase" c
          JOIN "R12FinanceCompletionDecision" d
            ON d."caseId"=c.id
            AND d.decision='ACCEPTED'
          WHERE c.kind='HISTORICAL_MATCH'
            AND c."sourceType"='PROCUREMENT_INVOICE'
            AND c."sourceId"=old."invoiceId"
      )
      THEN old."evidenceState"

      WHEN r12_f5c_invoice_eligible(old."invoiceId")
      THEN 'EVIDENCE_PRESENT'

      ELSE 'RECEIPT_LEVEL_FINANCIAL_ALLOCATION_REQUIRED'

    END::text AS "evidenceState"

FROM "R12F5CLegacySupplierInvoiceEvidence" old;

-- ======================================================
-- LANDED COST LIABILITY EVIDENCE
-- ======================================================

CREATE VIEW "R12LandedCostAccountingEvidence" AS

SELECT
    c.id AS "costId",
    c."receiptId",
    e."locationId",
    e."orderId",
    c."documentRef",
    c.type::text AS category,
    c."createdById" AS "actorId",
    e."postedAt" AS "eventAt",
    c.amount,

    CASE
      WHEN c.currency<>'PKR'
        OR c.amount<=0
        OR length(btrim(c."documentRef"))<3

        THEN 'LANDED_COST_DOCUMENT_REVIEW_REQUIRED'

      WHEN e."valuedLines"<=0
        OR e."valuedLines"<>e."validCostLines"
        OR e."quarantinedQuantity"<>0
        OR e."capitalizedValue"<>
           e."acquisitionValue"+e."landedValue"

        THEN 'LANDED_COST_CAPITALIZATION_REVIEW_REQUIRED'

      WHEN e."landedValue"<>(
          SELECT coalesce(sum(other.amount),0)
          FROM "ProcurementLandedCost" other
          WHERE other."receiptId"=c."receiptId"
      )
        THEN 'LANDED_COST_TOTAL_MISMATCH'

      WHEN EXISTS (
          SELECT 1

          FROM "ProcurementLandedCost" other

          JOIN "ProcurementGoodsReceipt" r
            ON r.id=other."receiptId"

          JOIN "PurchaseOrder" po
            ON po.id=r."orderId"

          WHERE other.id<>c.id
            AND r.status::text='POSTED'
            AND po."warehouseId"=e."locationId"
            AND lower(btrim(other."documentRef"))=
                lower(btrim(c."documentRef"))
      )
        THEN 'DUPLICATE_LANDED_COST_DOCUMENT'

      WHEN NOT EXISTS (
          SELECT 1
          FROM "R12AccountingPostedEvent" p
          WHERE p."eventType"='PROCUREMENT_RECEIPT'
            AND p."sourceId"=c."receiptId"
            AND p."locationId"=e."locationId"
      )
        THEN 'RECEIPT_JOURNAL_REQUIRED'

      ELSE 'EVIDENCE_PRESENT'

    END::text AS "evidenceState"

FROM "ProcurementLandedCost" c

JOIN "R12AccountingReceiptEvidence" e
    ON e."receiptId"=c."receiptId";

-- ======================================================
-- EXTEND EXISTING ECONOMIC EVENTS
-- ======================================================

DO $block$
DECLARE d text;
BEGIN

    d := regexp_replace(
        pg_get_viewdef(
            '"R12AccountingAdditionalEvent"'::regclass,
            false
        ),
        ';[[:space:]]*$',''
    );

    EXECUTE
    'CREATE OR REPLACE VIEW "R12AccountingAdditionalEvent" AS

    SELECT
        e."eventType",
        e."sourceId",
        e."locationId",
        e."eventAt",
        e."actorId",
        e.reference,

        CASE
          WHEN e."eventType"=''PROCUREMENT_INVOICE''
          THEN (i."merchandiseTotal"+i."taxTotal")::numeric
          ELSE e.amount
        END AS amount,

        e."secondaryAmount",
        e.channel,
        e.category,

        CASE

          WHEN e."eventType"=''SUPPLIER_SETTLEMENT''

          AND e."evidenceState"=''EVIDENCE_PRESENT''

          AND NOT EXISTS (
              SELECT 1
              FROM "SupplierPaymentSettlement" s
              JOIN "SupplierSettlementReview" v
                ON v."settlementId"=s.id
              WHERE s.id=e."sourceId"
                AND v.decision::text=''VERIFIED''
                AND v."warehouseId"=s."warehouseId"
                AND v."reviewerId"<>s."recordedById"
                AND v."reviewedAt">=s."createdAt"
                AND length(btrim(v."evidenceReference"))>0
          )

          THEN ''SUPPLIER_SETTLEMENT_VERIFICATION_REQUIRED''

          ELSE e."evidenceState"

        END::text AS "evidenceState"

    FROM (' || d || ') e

    LEFT JOIN "ProcurementSupplierInvoice" i
      ON e."eventType"=''PROCUREMENT_INVOICE''
      AND i.id=e."sourceId"

    UNION ALL

    SELECT
        ''LANDED_COST_LIABILITY''::text,
        "costId",
        "locationId",
        "eventAt",
        "actorId",
        "documentRef"::text,
        amount::numeric,
        0::numeric,
        ''PROCUREMENT''::text,
        category,
        "evidenceState"

    FROM "R12LandedCostAccountingEvidence"';

END;
$block$;

-- ======================================================
-- SUPPLIER INVOICE AND LANDED COST JOURNAL LINES
-- ======================================================

DO $block$
DECLARE d text;
BEGIN

    d := regexp_replace(
        pg_get_viewdef(
            '"R12AccountingAdditionalLine"'::regclass,
            false
        ),
        ';[[:space:]]*$',''
    );

    EXECUTE
    'CREATE OR REPLACE VIEW "R12AccountingAdditionalLine" AS

    SELECT old.*
    FROM (' || d || ') old
    WHERE old."eventType"<>''PROCUREMENT_INVOICE''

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

    FROM "R12AccountingAdditionalEvent" e

    JOIN "ProcurementSupplierInvoice" i
      ON i.id=e."sourceId"

    CROSS JOIN LATERAL (
        VALUES
        (
          1,
          ''GOODS_RECEIVED_NOT_INVOICED''::text,
          i."merchandiseTotal"::numeric,
          0::numeric
        ),
        (
          2,
          ''ACCOUNTS_PAYABLE''::text,
          0::numeric,
          i."invoiceTotal"::numeric
        ),
        (
          3,
          ''RECOVERABLE_INPUT_TAX''::text,
          i."taxTotal"::numeric,
          0::numeric
        ),
        (
          4,
          ''PURCHASE_DISCOUNT_CLEARING''::text,
          0::numeric,
          i."discountTotal"::numeric
        )
    ) x("lineNumber","accountRole",debit,credit)

    WHERE e."eventType"=''PROCUREMENT_INVOICE''
      AND e."evidenceState"=''EVIDENCE_PRESENT''
      AND (x.debit>0 OR x.credit>0)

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

    FROM "R12AccountingAdditionalEvent" e

    CROSS JOIN LATERAL (
        VALUES
        (
          1,
          ''LANDED_COST_CLEARING''::text,
          e.amount,
          0::numeric
        ),
        (
          2,
          ''LANDED_COST_PAYABLE''::text,
          0::numeric,
          e.amount
        )
    ) x("lineNumber","accountRole",debit,credit)

    WHERE e."eventType"=''LANDED_COST_LIABILITY''
      AND e."evidenceState"=''EVIDENCE_PRESENT''
      AND e.amount>0';

END;
$block$;

-- ======================================================
-- AUTHORIZE NEW ECONOMIC EVENT TYPE
-- ======================================================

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
        'INVENTORY_OPENING' IN expression
    )=0 THEN
        RAISE EXCEPTION
            'Unexpected accounting constraint baseline';
    END IF;

    EXECUTE format(
        'ALTER TABLE "R12AccountingPostingReview"
         DROP CONSTRAINT %I',cname
    );

    EXECUTE format(
        'ALTER TABLE "R12AccountingPostingReview"
         ADD CONSTRAINT %I CHECK (
           (%s)
           OR "eventType"=''LANDED_COST_LIABILITY''
         )',
        cname,expression
    );

END;
$block$;

-- ======================================================
-- APPROVED TAX AND DISCOUNT TREATMENT
-- ======================================================

CREATE FUNCTION r12_f5c_invoice_treatment(
    p_invoice UUID,
    p_note TEXT
)
RETURNS VOID
LANGUAGE plpgsql
AS $function$
DECLARE
    i "ProcurementSupplierInvoice"%ROWTYPE;
BEGIN

    SELECT * INTO STRICT i
    FROM "ProcurementSupplierInvoice"
    WHERE id=p_invoice;

    IF i."taxTotal">0 AND (
        position(
            '[RECOVERABLE_INPUT_TAX]'
            IN upper(p_note)
        )=0

        OR position(
            lower(btrim(i."documentReference"))
            IN lower(p_note)
        )=0
    ) THEN
        RAISE EXCEPTION
            'Documented recoverable input tax authorization required';
    END IF;

    IF i."discountTotal">0 AND (
        position(
            '[PURCHASE_DISCOUNT_CLEARING]'
            IN upper(p_note)
        )=0

        OR position(
            lower(btrim(i."documentReference"))
            IN lower(p_note)
        )=0
    ) THEN
        RAISE EXCEPTION
            'Documented purchase discount clearing authorization required';
    END IF;

END;
$function$;

-- ======================================================
-- SNAPSHOT ALLOCATIONS AT REVIEW PREPARATION
-- ======================================================

CREATE FUNCTION r12_f5c_capture_invoice_plan()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN

    IF NEW."eventType"<>'PROCUREMENT_INVOICE' THEN
        RETURN NEW;
    END IF;

    IF NOT r12_f5c_invoice_eligible(
        NEW."sourceId"
    ) THEN
        RAISE EXCEPTION
            'Supplier invoice allocation evidence incomplete';
    END IF;

    PERFORM r12_f5c_invoice_treatment(
        NEW."sourceId",
        NEW.note
    );

    INSERT INTO "R12SupplierInvoiceAllocation"(
        "reviewId",
        "invoiceLineId",
        "receiptLineId",
        quantity,
        "grossAmount",
        "taxAmount",
        "discountAmount"
    )

    SELECT
        NEW.id,
        p."invoiceLineId",
        p."receiptLineId",
        p.quantity,
        p."grossAmount",
        p."taxAmount",
        p."discountAmount"

    FROM r12_f5c_invoice_plan(
        NEW."sourceId"
    ) p;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Invoice allocation snapshot is empty';
    END IF;

    RETURN NEW;

END;
$function$;

CREATE TRIGGER r12_f5c_invoice_plan_capture
AFTER INSERT
ON "R12AccountingPostingReview"
FOR EACH ROW
EXECUTE FUNCTION r12_f5c_capture_invoice_plan();

-- ======================================================
-- ATOMIC INVOICE ALLOCATION POSTING VERIFICATION
-- ======================================================

CREATE FUNCTION r12_f5c_assert_invoice_posting(
    p_review UUID,
    p_note TEXT,
    p_approver UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $function$
DECLARE
    r "R12AccountingPostingReview"%ROWTYPE;
    i "ProcurementSupplierInvoice"%ROWTYPE;
    x RECORD;
    sources TEXT[];
    actual NUMERIC;
BEGIN

    SELECT * INTO STRICT r
    FROM "R12AccountingPostingReview"
    WHERE id=p_review;

    SELECT * INTO STRICT i
    FROM "ProcurementSupplierInvoice"
    WHERE id=r."sourceId";

    LOCK TABLE "R12SupplierInvoiceAllocation"
        IN SHARE ROW EXCLUSIVE MODE;

    PERFORM pg_advisory_xact_lock(
        hashtext('procurement-order:'||i."orderId"::text)
    );

    IF NOT r12_f5c_invoice_eligible(i.id) THEN
        RAISE EXCEPTION
            'Supplier receipt entitlement no longer available';
    END IF;

    IF p_approver=i."createdById" THEN
        RAISE EXCEPTION
            'Invoice creator cannot authorize its journal';
    END IF;

    PERFORM r12_f5c_invoice_treatment(
        i.id,p_note
    );

    IF EXISTS (

        (
            SELECT
                "invoiceLineId","receiptLineId",
                quantity,"grossAmount",
                "taxAmount","discountAmount"

            FROM "R12SupplierInvoiceAllocation"
            WHERE "reviewId"=r.id

            EXCEPT

            SELECT *
            FROM r12_f5c_invoice_plan(i.id)
        )

        UNION ALL

        (
            SELECT *
            FROM r12_f5c_invoice_plan(i.id)

            EXCEPT

            SELECT
                "invoiceLineId","receiptLineId",
                quantity,"grossAmount",
                "taxAmount","discountAmount"

            FROM "R12SupplierInvoiceAllocation"
            WHERE "reviewId"=r.id
        )
    ) THEN
        RAISE EXCEPTION
            'Receipt allocation changed; reject and prepare a new review';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM "R12SupplierInvoiceAllocation"
        WHERE "reviewId"=r.id
    ) THEN
        RAISE EXCEPTION
            'Immutable receipt allocation review required';
    END IF;

    sources := ARRAY(
        SELECT i.id::text
        UNION
        SELECT i."orderId"::text
        UNION
        SELECT old.id::text
        FROM "SupplierInvoice" old
        WHERE old."purchaseOrderId"=i."orderId"
    );

    PERFORM r12_accounting_assert_no_legacy_source(
        r."locationId",
        sources
    );

    FOR x IN

        SELECT DISTINCT
            e."receiptId",
            e."acquisitionValue",
            p."journalId",
            p."accountMap"

        FROM "R12SupplierInvoiceAllocation" a

        JOIN "ProcurementGoodsReceiptLine" rl
          ON rl.id=a."receiptLineId"

        JOIN "R12AccountingReceiptEvidence" e
          ON e."receiptId"=rl."receiptId"

        JOIN "R12AccountingPostedEvent" p
          ON p."sourceId"=e."receiptId"
          AND p."eventType"='PROCUREMENT_RECEIPT'
          AND p."locationId"=r."locationId"

        WHERE a."reviewId"=r.id

    LOOP

        IF x."accountMap"->>'GOODS_RECEIVED_NOT_INVOICED'
            IS DISTINCT FROM
            r."accountMap"->>'GOODS_RECEIVED_NOT_INVOICED'
        THEN
            RAISE EXCEPTION
                'Receipt and invoice GRNI accounts differ';
        END IF;

        SELECT coalesce(sum(credit-debit),0)
        INTO actual

        FROM "FinanceJournalLine"

        WHERE "journalId"=x."journalId"

          AND "accountCode"=
              r."accountMap"->>'GOODS_RECEIVED_NOT_INVOICED';

        IF actual<>x."acquisitionValue" THEN
            RAISE EXCEPTION
                'Receipt GRNI ledger value does not reconcile';
        END IF;

    END LOOP;

    -- Includes the current posting and all previous
    -- successful accounting decisions.

    IF EXISTS (
        SELECT 1

        FROM "ProcurementGoodsReceiptLine" rl

        JOIN "R12SupplierInvoiceAllocation" a
          ON a."receiptLineId"=rl.id

        JOIN "R12AccountingPostingDecision" d
          ON d."reviewId"=a."reviewId"
          AND d.decision='POSTED'

        WHERE rl.id IN (
            SELECT "receiptLineId"
            FROM "R12SupplierInvoiceAllocation"
            WHERE "reviewId"=r.id
        )

        GROUP BY rl.id,rl."acceptedQty"

        HAVING sum(a.quantity)>rl."acceptedQty"
    ) THEN
        RAISE EXCEPTION
            'Receipt quantity would be invoiced more than once';
    END IF;

END;
$function$;

-- Replace only the obsolete full-order invoice branch.
-- Preserve receipt, settlement, retail and petty cash guards.

DO $block$
DECLARE
    d TEXT;
    first_position INTEGER;
    last_position INTEGER;
    first_anchor TEXT :=
        'ELSIF r."eventType" = ''PROCUREMENT_INVOICE'' THEN';

    last_anchor TEXT :=
        'ELSIF r."eventType" = ''SUPPLIER_SETTLEMENT'' THEN';
BEGIN

    d := pg_get_functiondef(
        'r12_accounting_additional_posting_guard()'
        ::regprocedure
    );

    first_position := position(first_anchor IN d);
    last_position := position(last_anchor IN d);

    IF first_position=0
       OR last_position<=first_position
       OR position(
           'Receipt GRNI amount does not equal matched supplier invoice'
           IN d
       )=0
    THEN
        RAISE EXCEPTION
            'Unexpected authoritative posting function baseline';
    END IF;

    d := substr(d,1,first_position-1)

        || first_anchor

        || E'\nPERFORM r12_f5c_assert_invoice_posting('

        || 'r.id,NEW.note,NEW."decidedById");'

        || E'\n\n'

        || substr(d,last_position);

    EXECUTE d;

END;
$block$;

-- ======================================================
-- INDEPENDENT SETTLEMENT AND LANDED COST GUARDS
-- ======================================================

CREATE FUNCTION r12_f5c_commercial_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
DECLARE
    r "R12AccountingPostingReview"%ROWTYPE;
    e RECORD;
    receipt RECORD;
    verified RECORD;
    payee TEXT;
    prepared_payee TEXT;
    actual NUMERIC;
    recognized NUMERIC;
    clearing_code TEXT;
BEGIN

    IF NEW.decision<>'POSTED' THEN
        RETURN NEW;
    END IF;

    SELECT * INTO STRICT r
    FROM "R12AccountingPostingReview"
    WHERE id=NEW."reviewId";

    IF r."eventType"='SUPPLIER_SETTLEMENT' THEN

        SELECT
            v."reviewerId",
            v."evidenceReference",
            s."bankReference"

        INTO STRICT verified

        FROM "SupplierPaymentSettlement" s

        JOIN "SupplierSettlementReview" v
          ON v."settlementId"=s.id

        WHERE s.id=r."sourceId"
          AND s."warehouseId"=r."locationId"
          AND v."warehouseId"=s."warehouseId"
          AND v.decision::text='VERIFIED'
          AND v."reviewerId"<>s."recordedById"
          AND v."reviewedAt">=s."createdAt"
          AND length(btrim(v."evidenceReference"))>0;

        IF position(
            lower(btrim(verified."evidenceReference"))
            IN lower(NEW.note)
        )=0 THEN
            RAISE EXCEPTION
                'Include the independent settlement evidence reference';
        END IF;

    ELSIF r."eventType"='LANDED_COST_LIABILITY' THEN

        SELECT * INTO STRICT e

        FROM "R12LandedCostAccountingEvidence"

        WHERE "costId"=r."sourceId"
          AND "locationId"=r."locationId";

        IF e."evidenceState"<>'EVIDENCE_PRESENT' THEN
            RAISE EXCEPTION
                'Landed cost evidence not eligible';
        END IF;

        payee := btrim(
            substring(NEW.note FROM
                '\[PAYEE:([^]]+)\]'
            )
        );

        prepared_payee := btrim(
            substring(r.note FROM
                '\[PAYEE:([^]]+)\]'
            )
        );

        IF payee IS NULL
           OR length(payee) NOT BETWEEN 3 AND 160
           OR lower(payee) IS DISTINCT FROM
              lower(prepared_payee)
           OR position(
              lower(btrim(e."documentRef"))
              IN lower(NEW.note)
           )=0
           OR position(
              lower(btrim(e."documentRef"))
              IN lower(r.note)
           )=0
        THEN
            RAISE EXCEPTION
                'Matching documented payee and landed cost reference required';
        END IF;

        SELECT
            p."journalId",
            p."accountMap",
            x."landedValue"

        INTO STRICT receipt

        FROM "R12AccountingPostedEvent" p

        JOIN "R12AccountingReceiptEvidence" x
          ON x."receiptId"=p."sourceId"

        WHERE p."eventType"='PROCUREMENT_RECEIPT'
          AND p."sourceId"=e."receiptId"
          AND p."locationId"=r."locationId";

        clearing_code :=
            r."accountMap"->>'LANDED_COST_CLEARING';

        IF clearing_code IS NULL OR
           clearing_code IS DISTINCT FROM
           receipt."accountMap"->>'LANDED_COST_CLEARING'
        THEN
            RAISE EXCEPTION
                'Landed cost clearing account mismatch';
        END IF;

        SELECT coalesce(sum(credit-debit),0)
        INTO actual

        FROM "FinanceJournalLine"

        WHERE "journalId"=receipt."journalId"
          AND "accountCode"=clearing_code;

        IF actual<>receipt."landedValue" THEN
            RAISE EXCEPTION
                'Receipt landed cost clearing value does not reconcile';
        END IF;

        PERFORM r12_accounting_assert_no_legacy_source(
            r."locationId",
            ARRAY[
                e."costId"::text,
                e."receiptId"::text,
                e."orderId"::text
            ]
        );

        SELECT coalesce(sum(c.amount),0)

        INTO recognized

        FROM "ProcurementLandedCost" c

        JOIN "R12AccountingPostedEvent" p
          ON p."eventType"='LANDED_COST_LIABILITY'
          AND p."sourceId"=c.id
          AND p."locationId"=r."locationId"

        WHERE c."receiptId"=e."receiptId";

        IF recognized>actual THEN
            RAISE EXCEPTION
                'Landed cost liability exceeds capitalized clearing';
        END IF;

    END IF;

    RETURN NEW;

END;
$function$;

CREATE TRIGGER r12_f5c_commercial_posting_guard
AFTER INSERT
ON "R12AccountingPostingDecision"
FOR EACH ROW
EXECUTE FUNCTION r12_f5c_commercial_guard();

-- ======================================================
-- ALLOCATION REPORTING
-- ======================================================

CREATE VIEW "R12SupplierInvoiceAllocationRegister" AS

SELECT
    a.*,
    il."invoiceId",
    i."invoiceNumber",
    i."orderId",
    po."warehouseId" AS "locationId",
    rl."receiptId",
    gr."receiptNumber",
    review."eventAt",
    review."preparedById",

    coalesce(d.decision,'PENDING') AS status,

    d."journalId",

    a."grossAmount"+a."taxAmount"-a."discountAmount"
        AS "netPayable"

FROM "R12SupplierInvoiceAllocation" a

JOIN "ProcurementSupplierInvoiceLine" il
    ON il.id=a."invoiceLineId"

JOIN "ProcurementSupplierInvoice" i
    ON i.id=il."invoiceId"

JOIN "PurchaseOrder" po
    ON po.id=i."orderId"

JOIN "ProcurementGoodsReceiptLine" rl
    ON rl.id=a."receiptLineId"

JOIN "ProcurementGoodsReceipt" gr
    ON gr.id=rl."receiptId"

JOIN "R12AccountingPostingReview" review
    ON review.id=a."reviewId"

LEFT JOIN "R12AccountingPostingDecision" d
    ON d."reviewId"=a."reviewId";

CREATE VIEW "R12LandedCostLiabilityRegister" AS

SELECT
    e.*,
    p."journalId",
    p."postedAt",
    p."decidedById",

    btrim(substring(d.note FROM
        '\[PAYEE:([^]]+)\]'
    )) AS payee,

    p."accountMap"->>'LANDED_COST_PAYABLE'
        AS "payableAccount"

FROM "R12LandedCostAccountingEvidence" e

JOIN "R12AccountingPostedEvent" p
    ON p."eventType"='LANDED_COST_LIABILITY'
    AND p."sourceId"=e."costId"
    AND p."locationId"=e."locationId"

JOIN "R12AccountingPostingDecision" d
    ON d."reviewId"=p."reviewId";

-- ======================================================
-- DO NOT BYPASS ALLOCATION THROUGH HISTORICAL MATCHING
-- ======================================================

CREATE FUNCTION r12_f5c_historical_match_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
DECLARE
    c "R12FinanceCompletionCase"%ROWTYPE;
BEGIN

    IF NEW.decision<>'ACCEPTED' THEN
        RETURN NEW;
    END IF;

    SELECT * INTO STRICT c
    FROM "R12FinanceCompletionCase"
    WHERE id=NEW."caseId";

    IF c.kind='HISTORICAL_MATCH' THEN

        IF c."sourceType"='PROCUREMENT_INVOICE'
           AND NOT EXISTS (
               SELECT 1
               FROM "R12F5CLegacySupplierInvoiceEvidence"
               WHERE "invoiceId"=c."sourceId"
                 AND "evidenceState"='EVIDENCE_PRESENT'
           )
        THEN
            RAISE EXCEPTION
                'Historical partial invoices require dedicated receipt allocation reconciliation';
        END IF;

        IF c."sourceType"='LANDED_COST_LIABILITY' THEN
            RAISE EXCEPTION
                'Historical landed cost liabilities require dedicated payee reconciliation';
        END IF;

    END IF;

    RETURN NEW;

END;
$function$;

CREATE TRIGGER r12_f5c_historical_guard
BEFORE INSERT
ON "R12FinanceCompletionDecision"
FOR EACH ROW
EXECUTE FUNCTION r12_f5c_historical_match_guard();

-- ======================================================
-- UNRESOLVED COMMERCIAL ACCOUNTING
-- ======================================================

DO $block$
DECLARE d TEXT;
BEGIN

    d := regexp_replace(
        pg_get_viewdef(
            '"R12AccountingUnresolvedEvidence"'::regclass,
            false
        ),
        ';[[:space:]]*$',''
    );

    EXECUTE

    'CREATE OR REPLACE VIEW "R12AccountingUnresolvedEvidence" AS

    SELECT u.*

    FROM ('||d||') u

    WHERE NOT (
        u."sourceType"=''LANDED_COST_DOCUMENT''

        AND EXISTS (
            SELECT 1
            FROM "R12LandedCostLiabilityRegister" l
            WHERE l."costId"=u."sourceId"
              AND l."locationId"=u."locationId"
              AND l."evidenceState"=''EVIDENCE_PRESENT''
        )
    )

    UNION ALL

    SELECT
        ''SUPPLIER_DISCOUNT_CLEARING''::text,
        i.id,
        po."warehouseId",
        i."invoiceNumber"::text,
        i."discountTotal"::numeric,
        p."eventAt",
        ''PURCHASE_DISCOUNT_FINAL_COST_ALLOCATION_REQUIRED''::text

    FROM "ProcurementSupplierInvoice" i

    JOIN "PurchaseOrder" po
      ON po.id=i."orderId"

    JOIN "R12AccountingPostedEvent" p
      ON p."eventType"=''PROCUREMENT_INVOICE''
      AND p."sourceId"=i.id

    WHERE i."discountTotal">0';

END;
$block$;

-- ======================================================
-- FINANCIAL PERIOD LOCK AUTHORIZATION
-- ======================================================

CREATE FUNCTION r12_f5c_assert_period_lock()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN

    IF NEW."periodStart">=NEW."periodEnd"
       OR NEW."periodEnd">
          (clock_timestamp() AT TIME ZONE 'UTC')
       OR date_trunc('day',NEW."periodStart")<>
          NEW."periodStart"
       OR date_trunc('day',NEW."periodEnd")<>
          NEW."periodEnd"
    THEN
        RAISE EXCEPTION
            'Completed half-open reporting period required';
    END IF;

    IF NOT EXISTS (

        SELECT 1

        FROM "R12FinanceCompletionCase" c

        JOIN "R12FinanceCompletionDecision" d
          ON d."caseId"=c.id
          AND d.decision='ACCEPTED'

        WHERE c.kind='CLOSING_REVIEW'

          AND c."locationId"=NEW."locationId"

          AND c."periodStart"::timestamp=
              NEW."periodStart"

          AND c."periodEnd"::timestamp=
              NEW."periodEnd"

          AND d."decidedById"=NEW."lockedById"

          AND c."preparedById"<>NEW."lockedById"

    ) THEN
        RAISE EXCEPTION
            'Independent accepted closing review required for the exact reporting period';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "FinancePeriodLock" p
        WHERE p."locationId"=NEW."locationId"
          AND p."periodStart"<NEW."periodEnd"
          AND p."periodEnd">NEW."periodStart"
    ) THEN
        RAISE EXCEPTION
            'Overlapping financial period lock';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM "FinanceJournal" j
        WHERE j."locationId"=NEW."locationId"
          AND j."createdAt"<NEW."periodEnd"
          AND j.status::text='POSTED'
    ) THEN
        RAISE EXCEPTION
            'No recognized ledger balances';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "R12AccountingUnresolvedEvidence" u
        WHERE u."locationId"=NEW."locationId"
          AND u."eventAt"<NEW."periodEnd"
    ) THEN
        RAISE EXCEPTION
            'Unresolved economic allocations prevent period locking';
    END IF;

    IF EXISTS (
        SELECT 1

        FROM "R12AccountingEventRegister" e

        WHERE e."locationId"=NEW."locationId"
          AND e."eventAt"<NEW."periodEnd"

          AND NOT EXISTS (
              SELECT 1
              FROM "R12AccountingPostedEvent" p
              WHERE p."eventType"=e."eventType"
                AND p."sourceId"=e."sourceId"
                AND p."locationId"=e."locationId"
          )

          AND NOT EXISTS (
              SELECT 1
              FROM "R12VerifiedHistoricalMatch" h
              WHERE h."eventType"=e."eventType"
                AND h."sourceId"=e."sourceId"
                AND h."locationId"=e."locationId"
          )
    ) THEN
        RAISE EXCEPTION
            'Unrecognized economic events prevent period locking';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "R12FinancialJournalIntegrity" j
        WHERE j."locationId"=NEW."locationId"
          AND j."createdAt"<NEW."periodEnd"
          AND (
              j."integrityStatus"<>'BALANCED'
              OR j.status='REVERSED'
          )
    ) THEN
        RAISE EXCEPTION
            'Invalid or historically reversed journals prevent period locking';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "FinancePostingBatch" b
        WHERE b."locationId"=NEW."locationId"
          AND b."createdAt"<NEW."periodEnd"
          AND b.status NOT IN (
              'POSTED','CANCELLED','REJECTED'
          )
    ) THEN
        RAISE EXCEPTION
            'Outstanding financial posting batches';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "R12AccountingReviewRegister" r
        WHERE r."locationId"=NEW."locationId"
          AND r."eventAt"<NEW."periodEnd"
          AND r.status='PENDING'
    ) THEN
        RAISE EXCEPTION
            'Pending accounting reviews';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "R12ExpenseRegister" r
        WHERE r."locationId"=NEW."locationId"
          AND r."createdAt"<NEW."periodEnd"
          AND r.status IN ('PENDING','APPROVED')
    ) THEN
        RAISE EXCEPTION
            'Outstanding expense approvals or postings';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "R12PettyCashCount" c
        WHERE c."locationId"=NEW."locationId"
          AND c."createdAt"<NEW."periodEnd"
          AND c.variance<>0
          AND NOT EXISTS (
              SELECT 1
              FROM "R12PettyCashAdjustment" a
              WHERE a."countId"=c.id
          )
    ) THEN
        RAISE EXCEPTION
            'Unadjusted petty cash variance';
    END IF;

    RETURN NEW;

END;
$function$;

CREATE TRIGGER r12_f5c_period_lock_guard
BEFORE INSERT
ON "FinancePeriodLock"
FOR EACH ROW
EXECUTE FUNCTION r12_f5c_assert_period_lock();

COMMIT;