BEGIN;

SET LOCAL search_path = public,pg_catalog;

-- =====================================================
-- RECOGNIZED CLEARING SOURCES
-- =====================================================

CREATE VIEW "R12F5ECostAllocationSource" AS

WITH invoices AS (

    SELECT
        i.id AS "invoiceId",
        p."locationId",
        p."journalId",
        p."reviewId",
        p."eventAt",
        p."accountMap",
        i."invoiceNumber"::text AS reference,
        i."documentReference",
        i."merchandiseTotal",
        i."taxTotal",
        i."discountTotal"

    FROM "ProcurementSupplierInvoice" i

    JOIN "R12AccountingPostedEvent" p
      ON p."eventType"='PROCUREMENT_INVOICE'
      AND p."sourceId"=i.id

    JOIN "PurchaseOrder" po
      ON po.id=i."orderId"
      AND po."warehouseId"=p."locationId"
      AND po."supplierId"=i."supplierId"

    WHERE i.status::text='MATCHED'
      AND i.currency='PKR'

      AND EXISTS (
          SELECT 1
          FROM "R12SupplierInvoiceAllocation" a
          WHERE a."reviewId"=p."reviewId"
      )
),

sources AS (

    SELECT
        'SUPPLIER_DISCOUNT_CLEARING'::text AS "sourceType",

        i."invoiceId" AS "sourceId",

        i."invoiceId",

        i."locationId",

        i."journalId" AS "sourceJournalId",

        i."eventAt",

        i.reference,

        i."documentReference"::text,

        i."discountTotal"::numeric AS amount,

        'PURCHASE_DISCOUNT_CLEARING'::text AS "clearingRole",

        i."accountMap"->>'PURCHASE_DISCOUNT_CLEARING'
            AS "clearingCode",

        'REDUCTION'::text AS direction

    FROM invoices i

    WHERE i."discountTotal">0

    UNION ALL

    SELECT
        'SUPPLIER_CREDIT_CLEARING'::text,

        d.id,

        i."invoiceId",

        i."locationId",

        p."journalId",

        p."eventAt",

        d.reference,

        d."evidenceReference",

        d.amount,

        'SUPPLIER_CREDIT_CLEARING'::text,

        p."accountMap"->>'SUPPLIER_CREDIT_CLEARING',

        'REDUCTION'::text

    FROM "R12CommercialDocument" d

    JOIN invoices i
      ON i."invoiceId"=d."parentId"
      AND i."journalId"=d."parentJournalId"
      AND i."locationId"=d."locationId"

    JOIN "R12AccountingPostedEvent" p
      ON p."eventType"='SUPPLIER_CREDIT_NOTE'
      AND p."sourceId"=d.id
      AND p."locationId"=d."locationId"

    WHERE d.kind='SUPPLIER_CREDIT_NOTE'
      AND d."voidedAt" IS NULL

      -- Tax-bearing credits require separate tax allocation.
      AND i."taxTotal"=0

      AND i."discountTotal"+(
          SELECT coalesce(sum(x.amount),0)

          FROM "R12CommercialDocument" x

          JOIN "R12AccountingPostedEvent" xp
            ON xp."eventType"='SUPPLIER_CREDIT_NOTE'
            AND xp."sourceId"=x.id
            AND xp."locationId"=x."locationId"

          WHERE x."parentJournalId"=i."journalId"
            AND x.kind='SUPPLIER_CREDIT_NOTE'
            AND x."voidedAt" IS NULL

      )<=i."merchandiseTotal"

    UNION ALL

    SELECT
        'PROCUREMENT_INVOICE'::text,

        i."invoiceId",

        i."invoiceId",

        i."locationId",

        i."journalId",

        i."eventAt",

        i.reference,

        i."documentReference"::text,

        i."taxTotal"::numeric,

        'RECOVERABLE_INPUT_TAX'::text,

        i."accountMap"->>'RECOVERABLE_INPUT_TAX',

        'INCREASE'::text

    FROM invoices i

    WHERE i."taxTotal">0

)

SELECT s.*

FROM sources s

WHERE s.amount>0

  AND s."clearingCode" ~ '^[A-Za-z0-9_-]{2,32}$'

  AND (
      SELECT coalesce(sum(
          CASE
            WHEN s.direction='REDUCTION'
              THEN l.credit-l.debit
            ELSE l.debit-l.credit
          END
      ),0)

      FROM "FinanceJournalLine" l

      WHERE l."journalId"=s."sourceJournalId"
        AND l."accountCode"=s."clearingCode"

  )=s.amount;

-- =====================================================
-- SOLD INVENTORY RECONCILIATION
-- =====================================================

CREATE FUNCTION r12_f5e_sold_cost_proof(

    p_invoice UUID,

    p_location UUID,

    p_at TIMESTAMP,

    p_require_current BOOLEAN

)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
AS $function$
DECLARE

    invoice_review UUID;

    invoice_order UUID;

    v RECORD;

    e RECORD;

    first_event RECORD;

    last_event RECORD;

    sale_codes TEXT[];

    cogs_code TEXT;

    sale_ids UUID[] := ARRAY[]::UUID[];

    first_sequence INTEGER;

    last_sequence INTEGER;

    sequence_count BIGINT;

    receipt_count BIGINT;

    quantity_sum BIGINT;

    value_sum NUMERIC;

BEGIN

    SELECT
        p."reviewId",
        i."orderId"

    INTO invoice_review,invoice_order

    FROM "R12AccountingPostedEvent" p

    JOIN "ProcurementSupplierInvoice" i
      ON i.id=p."sourceId"

    WHERE p."eventType"='PROCUREMENT_INVOICE'
      AND p."sourceId"=p_invoice
      AND p."locationId"=p_location;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM "R12SupplierInvoiceAllocation" a
        WHERE a."reviewId"=invoice_review
    ) THEN
        RETURN NULL;
    END IF;

    -- Claims and physical supplier returns need their own
    -- commercial and inventory reconciliation.

    IF EXISTS (
        SELECT 1

        FROM "ProcurementSupplierClaim" c

        WHERE c."orderId"=invoice_order
          AND c.status::text NOT IN (
              'REJECTED','CANCELLED'
          )
    ) THEN
        RETURN NULL;
    END IF;

    -- Every allocated receipt line must be completely
    -- covered by this invoice. Shared receipt allocation
    -- requires a more detailed cost allocation policy.

    IF EXISTS (

        SELECT 1

        FROM "R12SupplierInvoiceAllocation" a

        JOIN "ProcurementGoodsReceiptLine" rl
          ON rl.id=a."receiptLineId"

        JOIN "ProcurementSupplierInvoiceLine" il
          ON il.id=a."invoiceLineId"

        JOIN "PurchaseOrderLine" pl
          ON pl.id=rl."orderLineId"

        LEFT JOIN "InventoryProcurementCapitalizationEvidence" c
          ON c."receiptLineId"=rl.id
          AND c."receiptId"=rl."receiptId"

        LEFT JOIN "InventoryCostEvent" ce
          ON ce.id=c."costEventId"

        LEFT JOIN "InventoryCostLedgerSequence" seq
          ON seq."costEventId"=ce.id

        WHERE a."reviewId"=invoice_review

          AND (

              il."invoiceId"<>p_invoice

              OR il."orderLineId"<>rl."orderLineId"

              OR pl."orderId"<>invoice_order

              OR a.quantity<>rl."acceptedQty"

              OR rl."quarantinedQty"<>0

              OR a."grossAmount"<>
                  a.quantity*rl."unitCostSnapshot"

              OR c."costEventId" IS NULL

              OR ce.id IS NULL

              OR seq."costEventId" IS NULL

              OR ce."locationId"<>p_location

              OR ce."variantId"<>pl."variantId"

              OR ce.type::text<>'PURCHASE_RECEIPT'

              OR ce."quantityDelta"<>a.quantity

              OR ce."valueDelta"<>c."capitalizedValue"

              OR ce."createdAt">p_at

          )

    ) THEN
        RETURN NULL;
    END IF;

    FOR v IN

        SELECT
            pl."variantId",

            array_agg(
                DISTINCT c."costEventId"
            ) AS "receiptCostIds",

            count(*) AS "allocatedLines",

            sum(a.quantity) AS quantity

        FROM "R12SupplierInvoiceAllocation" a

        JOIN "ProcurementGoodsReceiptLine" rl
          ON rl.id=a."receiptLineId"

        JOIN "PurchaseOrderLine" pl
          ON pl.id=rl."orderLineId"

        JOIN "InventoryProcurementCapitalizationEvidence" c
          ON c."receiptLineId"=rl.id
          AND c."receiptId"=rl."receiptId"

        WHERE a."reviewId"=invoice_review

        GROUP BY pl."variantId"

        ORDER BY pl."variantId"

    LOOP

        IF cardinality(v."receiptCostIds")
            <>v."allocatedLines"
        THEN
            RETURN NULL;
        END IF;

        SELECT min(s.sequence)

        INTO first_sequence

        FROM "InventoryCostLedgerSequence" s

        WHERE s."locationId"=p_location

          AND s."variantId"=v."variantId"

          AND s."costEventId"=ANY(v."receiptCostIds");

        IF first_sequence IS NULL THEN
            RETURN NULL;
        END IF;

        SELECT ce.*

        INTO first_event

        FROM "InventoryCostLedgerSequence" s

        JOIN "InventoryCostEvent" ce
          ON ce.id=s."costEventId"

        WHERE s."locationId"=p_location

          AND s."variantId"=v."variantId"

          AND s.sequence=first_sequence;

        IF NOT FOUND
           OR first_event."quantityBefore"<>0
           OR first_event."valueBefore"<>0
        THEN

            -- Earlier mixed weighted-average inventory
            -- cannot be assigned to this invoice.

            RETURN NULL;

        END IF;

        SELECT
            max(s.sequence),
            count(*),
            coalesce(sum(ce."quantityDelta"),0),
            coalesce(sum(ce."valueDelta"),0),

            count(*) FILTER (
                WHERE ce.id=ANY(v."receiptCostIds")
            )

        INTO
            last_sequence,
            sequence_count,
            quantity_sum,
            value_sum,
            receipt_count

        FROM "InventoryCostLedgerSequence" s

        JOIN "InventoryCostEvent" ce
          ON ce.id=s."costEventId"

        WHERE s."locationId"=p_location

          AND s."variantId"=v."variantId"

          AND s.sequence>=first_sequence

          AND ce."createdAt"<=p_at;

        IF last_sequence IS NULL

           OR sequence_count<>
              last_sequence-first_sequence+1

           OR receipt_count<>
              cardinality(v."receiptCostIds")

           OR quantity_sum<>0

           OR value_sum<>0

        THEN

            RETURN NULL;

        END IF;

        SELECT ce.*

        INTO last_event

        FROM "InventoryCostLedgerSequence" s

        JOIN "InventoryCostEvent" ce
          ON ce.id=s."costEventId"

        WHERE s."locationId"=p_location

          AND s."variantId"=v."variantId"

          AND s.sequence=last_sequence;

        IF NOT FOUND

           OR last_event."quantityAfter"<>0

           OR last_event."valueAfter"<>0

        THEN
            RETURN NULL;
        END IF;

        -- Require both physical and cost balances to agree
        -- when the finance case is first authorized.

        IF p_require_current THEN

            IF NOT EXISTS (

                SELECT 1

                FROM "InventoryCostBalance" b

                JOIN "StockBalance" sb
                  ON sb."locationId"=b."locationId"
                  AND sb."variantId"=b."variantId"

                WHERE b."locationId"=p_location

                  AND b."variantId"=v."variantId"

                  AND b.quantity=0

                  AND b."totalValue"=0

                  AND sb."onHand"=0

                  AND sb.quarantined=0

            ) THEN
                RETURN NULL;
            END IF;

        END IF;

        -- No unsequenced inventory cost event is accepted.

        IF EXISTS (

            SELECT 1

            FROM "InventoryCostEvent" ce

            LEFT JOIN "InventoryCostLedgerSequence" s
              ON s."costEventId"=ce.id

            WHERE ce."locationId"=p_location
              AND ce."variantId"=v."variantId"

              AND ce."createdAt">=
                  first_event."createdAt"

              AND ce."createdAt"<=p_at

              AND s."costEventId" IS NULL

        ) THEN
            RETURN NULL;
        END IF;

        FOR e IN

            SELECT ce.*

            FROM "InventoryCostLedgerSequence" s

            JOIN "InventoryCostEvent" ce
              ON ce.id=s."costEventId"

            WHERE s."locationId"=p_location

              AND s."variantId"=v."variantId"

              AND s.sequence BETWEEN
                  first_sequence AND last_sequence

            ORDER BY s.sequence

        LOOP

            IF e.id=ANY(v."receiptCostIds") THEN

                IF e.type::text<>'PURCHASE_RECEIPT'
                   OR e."quantityDelta"<=0
                   OR e."valueDelta"<=0
                THEN
                    RETURN NULL;
                END IF;

                CONTINUE;

            END IF;

            -- No transfers, unrelated receipts, opening
            -- balances, returns or revaluations are allowed
            -- inside the isolated inventory cost sequence.

            IF e.type::text NOT IN (
                'RETAIL_SALE','WHOLESALE_SALE'
            )

            OR e."quantityDelta">=0

            OR e."valueDelta">=0

            THEN
                RETURN NULL;
            END IF;

            SELECT array_agg(
                DISTINCT p."accountMap"->>
                    'COST_OF_GOODS_SOLD'
            )

            INTO sale_codes

            FROM "R12AccountingPostedEvent" p

            WHERE p."locationId"=p_location

              AND p."postedAt"<=p_at

              AND (

                  (
                      e.type::text='RETAIL_SALE'

                      AND e."referenceType"='POS_SALE'

                      AND p."eventType"='RETAIL_COGS'

                      AND p."sourceId"::text=e."referenceId"
                  )

                  OR

                  (
                      e.type::text='WHOLESALE_SALE'

                      AND p."eventType"='WHOLESALE_COGS'

                      AND EXISTS (

                          SELECT 1

                          FROM "InventoryCommercialCostEvidence" c

                          WHERE c."costEventId"=e.id

                            AND c."documentId"=p."sourceId"

                            AND c."locationId"=p_location

                            AND c."variantId"=v."variantId"

                      )
                  )

              )

              AND EXISTS (

                  SELECT 1

                  FROM "FinanceJournalLine" l

                  WHERE l."journalId"=p."journalId"

                    AND l."accountCode"=
                        p."accountMap"->>
                            'COST_OF_GOODS_SOLD'

                    AND l.debit>0

              );

            IF coalesce(cardinality(sale_codes),0)<>1

               OR sale_codes[1] IS NULL

            THEN

                RETURN NULL;

            END IF;

            IF cogs_code IS NULL THEN

                cogs_code := sale_codes[1];

            ELSIF cogs_code IS DISTINCT FROM
                  sale_codes[1]
            THEN

                RETURN NULL;

            END IF;

            sale_ids := array_append(sale_ids,e.id);

        END LOOP;

    END LOOP;

    IF cogs_code IS NULL

       OR cardinality(sale_ids)=0

    THEN
        RETURN NULL;
    END IF;

    RETURN jsonb_build_object(

        'cogsCode',cogs_code,

        'saleCostIds',to_jsonb(sale_ids),

        'proofAt',p_at,

        'inventoryTreatment','FULLY_SOLD_ISOLATED_COST_SEQUENCE'

    );

END;
$function$;

-- =====================================================
-- IMMUTABLE APPROVED COST ALLOCATION REGISTER
-- =====================================================

CREATE TABLE "R12F5ECostAllocation" (

    "caseId" UUID PRIMARY KEY
        REFERENCES "R12FinanceCompletionCase"(id)
        ON DELETE RESTRICT,

    "sourceType" TEXT NOT NULL,

    "sourceId" UUID NOT NULL,

    "invoiceId" UUID NOT NULL,

    "locationId" UUID NOT NULL,

    "sourceJournalId" UUID NOT NULL,

    amount NUMERIC(14,2) NOT NULL
        CHECK (amount>0),

    "clearingRole" TEXT NOT NULL,

    "clearingCode" TEXT NOT NULL,

    "cogsCode" TEXT NOT NULL,

    direction TEXT NOT NULL
        CHECK (direction IN ('REDUCTION','INCREASE')),

    proof JSONB NOT NULL
        CHECK (jsonb_typeof(proof)='object'),

    "authorizedById" UUID NOT NULL,

    "authorizedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT r12_f5e_source_unique

        UNIQUE("sourceType","sourceId","locationId"),

    CHECK (

        "sourceType" IN (

            'SUPPLIER_DISCOUNT_CLEARING',

            'SUPPLIER_CREDIT_CLEARING',

            'PROCUREMENT_INVOICE'

        )

    ),

    CHECK (

        lower("clearingCode")<>lower("cogsCode")

    )

);

CREATE INDEX "R12F5ECostAllocation_invoiceId_idx"

ON "R12F5ECostAllocation"("invoiceId");

CREATE FUNCTION r12_f5e_allocation_write_protection()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

BEGIN

    IF TG_OP<>'INSERT' THEN

        RAISE EXCEPTION
            'Authorized commercial cost allocation is immutable';

    END IF;

    IF pg_trigger_depth()<2 THEN

        RAISE EXCEPTION
            'Cost allocation must originate from an authorized finance decision';

    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5e_allocation_write_guard

BEFORE INSERT OR UPDATE OR DELETE

ON "R12F5ECostAllocation"

FOR EACH ROW

EXECUTE FUNCTION r12_f5e_allocation_write_protection();

-- =====================================================
-- EXISTING FINANCE CASE AUTHORIZATION
-- =====================================================

CREATE FUNCTION r12_f5e_capture_finance_decision()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

DECLARE

    c "R12FinanceCompletionCase"%ROWTYPE;

    s RECORD;

    verified_proof JSONB;

BEGIN

    IF NEW.decision<>'ACCEPTED' THEN
        RETURN NEW;
    END IF;

    SELECT * INTO STRICT c

    FROM "R12FinanceCompletionCase"

    WHERE id=NEW."caseId";

    IF c.kind<>'ACCOUNTING_EXCEPTION'

       OR position(

           '[COGS_ALLOCATION]'

           IN upper(c.note)

       )=0

    THEN

        RETURN NEW;

    END IF;

    IF current_setting('transaction_isolation')
        <>'serializable'
    THEN

        RAISE EXCEPTION
            'Serializable finance authorization required';

    END IF;

    IF NEW."decidedById"=c."preparedById" THEN

        RAISE EXCEPTION
            'Independent cost allocation authorization required';

    END IF;

    IF position(

        '[COGS_ALLOCATION]'

        IN upper(NEW.note)

    )=0

    OR lower(btrim(NEW."documentReference"))

       IS DISTINCT FROM

       lower(btrim(c."documentReference"))

    THEN

        RAISE EXCEPTION
            'Independent approval must confirm the same allocation evidence';

    END IF;

    PERFORM pg_advisory_xact_lock(

        hashtext(

            'r12-f5e:'||

            c."sourceType"||':'||

            c."sourceId"::text

        )

    );

    SELECT * INTO STRICT s

    FROM "R12F5ECostAllocationSource"

    WHERE "sourceType"=c."sourceType"

      AND "sourceId"=c."sourceId"

      AND "locationId"=c."locationId";

    IF c."candidateJournalId"

       IS DISTINCT FROM s."sourceJournalId"

    THEN

        RAISE EXCEPTION
            'Original clearing journal must be explicitly selected';

    END IF;

    IF position(

        lower(btrim(s.reference))

        IN lower(c.note)

    )=0

    OR position(

        lower(btrim(s.reference))

        IN lower(NEW.note)

    )=0

    THEN

        RAISE EXCEPTION
            'Original commercial document reference required in both notes';

    END IF;

    IF s."sourceType"='SUPPLIER_CREDIT_CLEARING'

       AND (

           position(

               '[PRICE_ONLY_CREDIT]'

               IN upper(c.note)

           )=0

           OR position(

               '[PRICE_ONLY_CREDIT]'

               IN upper(NEW.note)

           )=0

       )

    THEN

        RAISE EXCEPTION
            'Supplier credit must be independently confirmed as price-only';

    END IF;

    IF s."sourceType"='PROCUREMENT_INVOICE'

       AND (

           position(

               '[INPUT_TAX_DENIED]'

               IN upper(c.note)

           )=0

           OR position(

               '[INPUT_TAX_DENIED]'

               IN upper(NEW.note)

           )=0

           OR position(

               '[NO_TAX_RECOVERY]'

               IN upper(c.note)

           )=0

           OR position(

               '[NO_TAX_RECOVERY]'

               IN upper(NEW.note)

           )=0

       )

    THEN

        RAISE EXCEPTION
            'Tax recovery denial and absence of prior recovery must be independently documented';

    END IF;

    IF NOT EXISTS (

        SELECT 1

        FROM "Location"

        WHERE id=c."locationId"

          AND active=true

    ) THEN

        RAISE EXCEPTION
            'Active financial location required';

    END IF;

    PERFORM r12_f3_assert_journal_period_open(

        c."locationId",

        NEW."createdAt"

    );

    verified_proof := r12_f5e_sold_cost_proof(

        s."invoiceId",

        c."locationId",

        NEW."createdAt",

        TRUE

    );

    IF verified_proof IS NULL THEN

        RAISE EXCEPTION
            'Invoice inventory is not eligible for isolated fully-sold cost allocation';

    END IF;

    INSERT INTO "R12F5ECostAllocation"(

        "caseId",

        "sourceType",

        "sourceId",

        "invoiceId",

        "locationId",

        "sourceJournalId",

        amount,

        "clearingRole",

        "clearingCode",

        "cogsCode",

        direction,

        proof,

        "authorizedById",

        "authorizedAt"

    )

    VALUES(

        c.id,

        s."sourceType",

        s."sourceId",

        s."invoiceId",

        s."locationId",

        s."sourceJournalId",

        s.amount,

        s."clearingRole",

        s."clearingCode",

        verified_proof->>'cogsCode',

        s.direction,

        verified_proof,

        NEW."decidedById",

        NEW."createdAt"

    );

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5e_finance_decision_guard

AFTER INSERT

ON "R12FinanceCompletionDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_f5e_capture_finance_decision();

-- =====================================================
-- COMMERCIAL COST ALLOCATION ECONOMIC EVENTS
-- =====================================================

CREATE VIEW "R12F5ECostAllocationEvent" AS

SELECT

    'COMMERCIAL_COGS_ALLOCATION'::text AS "eventType",

    a."caseId" AS "sourceId",

    a."locationId",

    a."authorizedAt" AS "eventAt",

    c."preparedById" AS "actorId",

    c."documentReference"::text AS reference,

    a.amount::numeric,

    0::numeric AS "secondaryAmount",

    'PROCUREMENT'::text AS channel,

    a."sourceType" AS category,

    CASE

        WHEN s."sourceId" IS NULL

            THEN 'ORIGINAL_CLEARING_EVIDENCE_REQUIRED'

        WHEN s.amount<>a.amount

          OR s."sourceJournalId"<>a."sourceJournalId"

          OR s."clearingCode"<>a."clearingCode"

            THEN 'ORIGINAL_CLEARING_EVIDENCE_CHANGED'

        ELSE 'EVIDENCE_PRESENT'

    END::text AS "evidenceState"

FROM "R12F5ECostAllocation" a

JOIN "R12FinanceCompletionCase" c

    ON c.id=a."caseId"

LEFT JOIN "R12F5ECostAllocationSource" s

    ON s."sourceType"=a."sourceType"

    AND s."sourceId"=a."sourceId"

    AND s."locationId"=a."locationId";


CREATE VIEW "R12F5ECostAllocationLine" AS

SELECT

    e."eventType",

    e."sourceId",

    e."locationId",

    e."eventAt",

    x."lineNumber",

    x."accountRole",

    x.debit,

    x.credit

FROM "R12F5ECostAllocationEvent" e

JOIN "R12F5ECostAllocation" a

    ON a."caseId"=e."sourceId"

CROSS JOIN LATERAL (

    VALUES

    (

        1,

        CASE

            WHEN a.direction='REDUCTION'

            THEN a."clearingRole"

            ELSE 'COST_OF_GOODS_SOLD'

        END::text,

        e.amount,

        0::numeric

    ),

    (

        2,

        CASE

            WHEN a.direction='REDUCTION'

            THEN 'COST_OF_GOODS_SOLD'

            ELSE a."clearingRole"

        END::text,

        0::numeric,

        e.amount

    )

) x("lineNumber","accountRole",debit,credit)

WHERE e."evidenceState"='EVIDENCE_PRESENT'

  AND e.amount>0;

-- =====================================================
-- EXTEND EXISTING ACCOUNTING ENGINE
-- =====================================================

DO $block$

DECLARE d TEXT;

BEGIN

    d := regexp_replace(

        pg_get_viewdef(

            '"R12AccountingEventRegister"'::regclass,

            false

        ),

        ';[[:space:]]*$',''

    );

    IF position(

        '"R12CommercialAccountingEvent"'

        IN d

    )=0 THEN

        RAISE EXCEPTION
            'Unexpected R12-F.5D event register baseline';

    END IF;

    EXECUTE

        'CREATE OR REPLACE VIEW '

        || '"R12AccountingEventRegister" AS '

        || d

        || ' UNION ALL SELECT * '

        || 'FROM "R12F5ECostAllocationEvent"';

END;

$block$;


DO $block$

DECLARE d TEXT;

BEGIN

    d := regexp_replace(

        pg_get_viewdef(

            '"R12AccountingProposedLine"'::regclass,

            false

        ),

        ';[[:space:]]*$',''

    );

    EXECUTE

        'CREATE OR REPLACE VIEW '

        || '"R12AccountingProposedLine" AS '

        || d

        || ' UNION ALL SELECT * '

        || 'FROM "R12F5ECostAllocationLine"';

END;

$block$;


DO $block$

DECLARE

    expression TEXT;

    cname TEXT :=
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

        'DIRECT_SUPPLIER_SETTLEMENT'

        IN expression

    )=0 THEN

        RAISE EXCEPTION
            'Unexpected commercial accounting constraint';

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

             OR "eventType"=
                ''COMMERCIAL_COGS_ALLOCATION''

         )',

        cname,

        expression

    );

END;

$block$;

-- =====================================================
-- FINAL POSTING RECONCILIATION
-- =====================================================

CREATE FUNCTION r12_f5e_assert_cost_posting()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

DECLARE

    r "R12AccountingPostingReview"%ROWTYPE;

    a "R12F5ECostAllocation"%ROWTYPE;

    c "R12FinanceCompletionCase"%ROWTYPE;

    verified_proof JSONB;

BEGIN

    IF NEW.decision<>'POSTED' THEN
        RETURN NEW;
    END IF;

    SELECT * INTO STRICT r

    FROM "R12AccountingPostingReview"

    WHERE id=NEW."reviewId";

    IF r."eventType"<>'COMMERCIAL_COGS_ALLOCATION'

    THEN

        RETURN NEW;

    END IF;

    IF current_setting('transaction_isolation')
        <>'serializable'
    THEN

        RAISE EXCEPTION
            'Serializable cost posting required';

    END IF;

    SELECT * INTO STRICT a

    FROM "R12F5ECostAllocation"

    WHERE "caseId"=r."sourceId"

      AND "locationId"=r."locationId";

    SELECT * INTO STRICT c

    FROM "R12FinanceCompletionCase"

    WHERE id=a."caseId";

    IF NEW."decidedById"<>a."authorizedById" THEN

        RAISE EXCEPTION
            'Final journal must be approved by the independent allocation authorizer';

    END IF;

    IF r."accountMap"->>a."clearingRole"

       IS DISTINCT FROM a."clearingCode"

       OR r."accountMap"->>'COST_OF_GOODS_SOLD'

          IS DISTINCT FROM a."cogsCode"

    THEN

        RAISE EXCEPTION
            'Allocation must use the original clearing and recognized COGS account codes';

    END IF;

    IF position(

        lower(btrim(c."documentReference"))

        IN lower(r.note)

    )=0

    OR position(

        lower(btrim(c."documentReference"))

        IN lower(NEW.note)

    )=0

    THEN

        RAISE EXCEPTION
            'Allocation evidence reference required in journal review and approval';

    END IF;

    -- Revalidate the historical cost sequence captured
    -- at authorization. Subsequent unrelated replenishment
    -- does not change the original fully-sold sequence.

    verified_proof := r12_f5e_sold_cost_proof(

        a."invoiceId",

        a."locationId",

        a."authorizedAt",

        FALSE

    );

    IF verified_proof IS DISTINCT FROM a.proof THEN

        RAISE EXCEPTION
            'Authorized sold inventory cost evidence changed';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "InventoryReturnCostAllocation" ra

        JOIN "InventoryReturnCostEntitlement" ent

          ON ent.id=ra."entitlementId"

        WHERE ra."createdAt">a."authorizedAt"

          AND ent."originalCostEventId"::text IN (

              SELECT jsonb_array_elements_text(

                  a.proof->'saleCostIds'

              )

          )

    ) THEN

        RAISE EXCEPTION
            'Subsequent customer return requires cost allocation reconciliation';

    END IF;

    IF (

        SELECT coalesce(sum(

            CASE

                WHEN a.direction='REDUCTION'

                    THEN l.debit-l.credit

                ELSE l.credit-l.debit

            END

        ),0)

        FROM "FinanceJournalLine" l

        WHERE l."journalId"=NEW."journalId"

          AND l."accountCode"=a."clearingCode"

    )<>a.amount THEN

        RAISE EXCEPTION
            'Final clearing journal amount does not reconcile';

    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5e_posting_guard

AFTER INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_f5e_assert_cost_posting();

-- =====================================================
-- PREVENT HISTORICAL MATCHING BYPASS
-- =====================================================

CREATE FUNCTION r12_f5e_prevent_historical_bypass()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

BEGIN

    IF NEW.kind='HISTORICAL_MATCH'

       AND NEW."sourceType"=

           'COMMERCIAL_COGS_ALLOCATION'

    THEN

        RAISE EXCEPTION
            'Commercial cost allocation requires a new authorized journal';

    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5e_historical_guard

BEFORE INSERT

ON "R12FinanceCompletionCase"

FOR EACH ROW

EXECUTE FUNCTION r12_f5e_prevent_historical_bypass();

-- =====================================================
-- ALLOCATION REGISTER
-- =====================================================

CREATE VIEW "R12F5ECostAllocationRegister" AS

SELECT

    a.*,

    c."documentReference",

    c."preparedById",

    p."journalId",

    p."postedAt",

    CASE

        WHEN p."journalId" IS NOT NULL

            THEN 'POSTED'

        WHEN EXISTS (

            SELECT 1

            FROM "R12AccountingReviewRegister" r

            WHERE r."eventType"=

                  'COMMERCIAL_COGS_ALLOCATION'

              AND r."sourceId"=a."caseId"

              AND r."locationId"=a."locationId"

              AND r.status='PENDING'

        )

            THEN 'PENDING_REVIEW'

        ELSE 'AUTHORIZED'

    END::text AS status

FROM "R12F5ECostAllocation" a

JOIN "R12FinanceCompletionCase" c

    ON c.id=a."caseId"

LEFT JOIN "R12AccountingPostedEvent" p

    ON p."eventType"='COMMERCIAL_COGS_ALLOCATION'

    AND p."sourceId"=a."caseId"

    AND p."locationId"=a."locationId";

-- =====================================================
-- RESOLVE ONLY ACTUALLY POSTED CLEARING ALLOCATIONS
-- =====================================================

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

        'CREATE OR REPLACE VIEW '

        || '"R12AccountingUnresolvedEvidence" AS '

        || 'SELECT u.* FROM ('

        || d

        || ') u WHERE NOT (

            u."sourceType" IN (

                ''SUPPLIER_DISCOUNT_CLEARING'',

                ''SUPPLIER_CREDIT_CLEARING''

            )

            AND EXISTS (

                SELECT 1

                FROM "R12F5ECostAllocationRegister" a

                WHERE a."sourceType"=u."sourceType"

                  AND a."sourceId"=u."sourceId"

                  AND a."locationId"=u."locationId"

                  AND a.amount=u.amount

                  AND a.status=''POSTED''

            )

        )

        UNION ALL

        SELECT

            ''COMMERCIAL_COGS_RETURN_RECONCILIATION''::text,

            a."caseId",

            a."locationId",

            a."documentReference"::text,

            a.amount::numeric,

            MIN(ra."createdAt")::timestamp(3) without time zone,

            ''SUBSEQUENT_RETURN_COST_ALLOCATION_REQUIRED''::text

        FROM "R12F5ECostAllocationRegister" a

        JOIN "InventoryReturnCostEntitlement" ent

          ON ent."originalCostEventId"::text IN (

              SELECT jsonb_array_elements_text(

                  a.proof->''saleCostIds''

              )

          )

        JOIN "InventoryReturnCostAllocation" ra

          ON ra."entitlementId"=ent.id

          AND ra."createdAt">a."authorizedAt"

        WHERE a.status=''POSTED''

        GROUP BY

            a."caseId",

            a."locationId",

            a."documentReference",

            a.amount';

END;

$block$;

-- =====================================================
-- HISTORICAL PERIOD CLOSING PROTECTION
-- =====================================================

CREATE FUNCTION r12_f5e_period_closing_guard()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $function$

BEGIN

    -- A clearing balance cannot be treated as resolved
    -- in an earlier period merely because its final
    -- allocation was posted in a later period.

    IF EXISTS (

        SELECT 1

        FROM "R12F5ECostAllocationRegister" a

        JOIN "FinanceJournal" j

          ON j.id=a."sourceJournalId"

        WHERE a."locationId"=NEW."locationId"

          AND a.direction='REDUCTION'

          AND j."createdAt"<NEW."periodEnd"

          AND (

              a."postedAt" IS NULL

              OR a."postedAt">=NEW."periodEnd"

          )

    ) THEN

        RAISE EXCEPTION
            'Commercial clearing allocation was not posted within the requested closing period';

    END IF;

    RETURN NEW;

END;

$function$;

CREATE TRIGGER r12_f5e_period_guard

BEFORE INSERT

ON "FinancePeriodLock"

FOR EACH ROW

EXECUTE FUNCTION r12_f5e_period_closing_guard();

COMMIT;