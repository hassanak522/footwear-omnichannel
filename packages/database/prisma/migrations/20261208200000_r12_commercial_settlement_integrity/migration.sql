BEGIN;

SET LOCAL search_path = public,pg_catalog;

-- =====================================================
-- COMMERCIAL DOCUMENT REGISTER
-- =====================================================

CREATE TABLE "R12CommercialDocument" (
    id UUID PRIMARY KEY,

    kind TEXT NOT NULL CHECK (
        kind IN (
            'SUPPLIER_CREDIT_NOTE',
            'DIRECT_SUPPLIER_SETTLEMENT',
            'LANDED_COST_SETTLEMENT'
        )
    ),

    "parentId" UUID NOT NULL,

    "parentJournalId" UUID NOT NULL
        REFERENCES "FinanceJournal"(id)
        ON DELETE RESTRICT,

    "locationId" UUID NOT NULL
        REFERENCES "Location"(id)
        ON DELETE RESTRICT,

    "orderId" UUID NOT NULL,

    "partyKey" TEXT NOT NULL,

    beneficiary TEXT NOT NULL,

    amount NUMERIC(14,2) NOT NULL
        CHECK (amount>0),

    reference TEXT NOT NULL
        CHECK (length(btrim(reference)) BETWEEN 3 AND 160),

    "evidenceReference" TEXT NOT NULL
        CHECK (
            length(btrim("evidenceReference"))
            BETWEEN 3 AND 200
        ),

    note TEXT NOT NULL
        CHECK (length(btrim(note)) BETWEEN 20 AND 1000),

    "economicAt" TIMESTAMP(3) NOT NULL,

    "recordedById" UUID NOT NULL
        REFERENCES "User"(id)
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    "voidedById" UUID
        REFERENCES "User"(id)
        ON DELETE RESTRICT,

    "voidedAt" TIMESTAMP(3),

    "voidReason" TEXT,

    CHECK (
        (
            "voidedAt" IS NULL
            AND "voidedById" IS NULL
            AND "voidReason" IS NULL
        )
        OR
        (
            "voidedAt" IS NOT NULL
            AND "voidedById" IS NOT NULL
            AND "voidedById"<>"recordedById"
            AND length(btrim("voidReason"))
                BETWEEN 20 AND 1000
        )
    )
);

CREATE INDEX "R12CommercialDocument_locationId_economicAt_idx"
ON "R12CommercialDocument"("locationId","economicAt");

CREATE INDEX "R12CommercialDocument_parentJournalId_idx"
ON "R12CommercialDocument"("parentJournalId");

CREATE UNIQUE INDEX "R12CommercialDocument_active_credit_ref"
ON "R12CommercialDocument"(
    "partyKey",lower(btrim(reference))
)
WHERE kind='SUPPLIER_CREDIT_NOTE'
  AND "voidedAt" IS NULL;

CREATE UNIQUE INDEX "R12CommercialDocument_active_payment_ref"
ON "R12CommercialDocument"(lower(btrim(reference)))
WHERE kind IN (
    'DIRECT_SUPPLIER_SETTLEMENT',
    'LANDED_COST_SETTLEMENT'
)
AND "voidedAt" IS NULL;

-- =====================================================
-- ACTUAL RECOGNIZED SUPPLIER AND LANDED COST PAYABLES
-- =====================================================

CREATE VIEW "R12F5DPayableEvidence" AS

SELECT
    'SUPPLIER_INVOICE'::text AS "parentType",

    i.id AS "parentId",

    p."journalId" AS "parentJournalId",

    po."warehouseId" AS "locationId",

    po.id AS "orderId",

    i."supplierId"::text AS "partyKey",

    s.name::text AS beneficiary,

    i."invoiceNumber"::text AS reference,

    p."eventAt",

    p."postedAt" AS "recognizedAt",

    i."invoiceTotal"::numeric AS "recognizedAmount",

    'ACCOUNTS_PAYABLE'::text AS "accountRole",

    p."accountMap"->>'ACCOUNTS_PAYABLE' AS "accountCode"

FROM "ProcurementSupplierInvoice" i

JOIN "PurchaseOrder" po
    ON po.id=i."orderId"
    AND po."supplierId"=i."supplierId"

JOIN "Supplier" s
    ON s.id=i."supplierId"

JOIN "R12AccountingPostedEvent" p
    ON p."eventType"='PROCUREMENT_INVOICE'
    AND p."sourceId"=i.id
    AND p."locationId"=po."warehouseId"

WHERE i.status::text='MATCHED'

  AND i.currency='PKR'

  AND i."invoiceTotal">0

  AND EXISTS (
      SELECT 1
      FROM "R12SupplierInvoiceAllocation" a
      WHERE a."reviewId"=p."reviewId"
  )

  -- The direct route and legacy settlement route
  -- must not compete for the same purchase order.

  AND NOT EXISTS (
      SELECT 1
      FROM "SupplierInvoice" old
      WHERE old."purchaseOrderId"=po.id
  )

  AND (
      SELECT coalesce(sum(l.credit-l.debit),0)
      FROM "FinanceJournalLine" l
      WHERE l."journalId"=p."journalId"
        AND l."accountCode"=
            p."accountMap"->>'ACCOUNTS_PAYABLE'
  )=i."invoiceTotal"

UNION ALL

SELECT
    'LANDED_COST'::text,

    l."costId",

    l."journalId",

    l."locationId",

    l."orderId",

    lower(btrim(l.payee)),

    l.payee,

    l."documentRef"::text,

    l."eventAt",

    l."postedAt",

    l.amount::numeric,

    'LANDED_COST_PAYABLE'::text,

    l."payableAccount"

FROM "R12LandedCostLiabilityRegister" l

WHERE l.amount>0

  AND length(btrim(l.payee))>=3

  AND (
      SELECT coalesce(sum(j.credit-j.debit),0)
      FROM "FinanceJournalLine" j
      WHERE j."journalId"=l."journalId"
        AND j."accountCode"=l."payableAccount"
  )=l.amount;

-- =====================================================
-- COMMERCIAL DOCUMENT LIFECYCLE
-- =====================================================

CREATE FUNCTION r12_f5d_document_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
DECLARE
    p RECORD;
    reserved NUMERIC;
    now_utc TIMESTAMP;
BEGIN

    IF TG_OP='DELETE' THEN
        RAISE EXCEPTION
            'Commercial document history is immutable';
    END IF;

    IF current_setting('transaction_isolation')
        <> 'serializable'
    THEN
        RAISE EXCEPTION
            'Serializable commercial transaction required';
    END IF;

    now_utc :=
        clock_timestamp() AT TIME ZONE 'UTC';

    PERFORM pg_advisory_xact_lock(
        hashtext(
            'r12-f5d-payable:'||
            NEW."parentJournalId"::text
        )
    );

    IF TG_OP='UPDATE' THEN

        IF OLD."voidedAt" IS NOT NULL

           OR NEW."voidedAt" IS NULL

           OR NEW."voidedById" IS NULL

           OR NEW."voidedById"=OLD."recordedById"

           OR length(btrim(coalesce(
                NEW."voidReason",''
              )))<20

           OR (
               to_jsonb(NEW)-
               ARRAY[
                   'voidedAt',
                   'voidedById',
                   'voidReason'
               ]
           ) IS DISTINCT FROM (
               to_jsonb(OLD)-
               ARRAY[
                   'voidedAt',
                   'voidedById',
                   'voidReason'
               ]
           )

        THEN
            RAISE EXCEPTION
                'Only independent unposted-document cancellation is permitted';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM "R12AccountingReviewRegister" r
            WHERE r."sourceId"=OLD.id
              AND r."eventType"=OLD.kind
              AND r."locationId"=OLD."locationId"
              AND r.status IN ('PENDING','POSTED')
        ) THEN
            RAISE EXCEPTION
                'Reject pending review before cancellation; posted documents require correction';
        END IF;

        PERFORM r12_f3_assert_journal_period_open(
            OLD."locationId",OLD."economicAt"
        );

        PERFORM r12_f3_assert_journal_period_open(
            OLD."locationId",now_utc
        );

        NEW."voidedAt" := now_utc;

        RETURN NEW;

    END IF;

    SELECT * INTO STRICT p

    FROM "R12F5DPayableEvidence"

    WHERE "parentId"=NEW."parentId"

      AND "parentJournalId"=NEW."parentJournalId"

      AND "locationId"=NEW."locationId";

    IF (
        NEW.kind='LANDED_COST_SETTLEMENT'
        AND p."parentType"<>'LANDED_COST'
    ) OR (
        NEW.kind IN (
            'SUPPLIER_CREDIT_NOTE',
            'DIRECT_SUPPLIER_SETTLEMENT'
        )
        AND p."parentType"<>'SUPPLIER_INVOICE'
    ) THEN
        RAISE EXCEPTION
            'Commercial document and parent liability mismatch';
    END IF;

    NEW."partyKey" := p."partyKey";
    NEW.beneficiary := p.beneficiary;
    NEW."orderId" := p."orderId";

    NEW."createdAt" := now_utc;
    NEW."voidedAt" := NULL;
    NEW."voidedById" := NULL;
    NEW."voidReason" := NULL;

    NEW.reference := btrim(NEW.reference);
    NEW."evidenceReference" :=
        btrim(NEW."evidenceReference");

    IF NOT EXISTS (
        SELECT 1
        FROM "Location"
        WHERE id=NEW."locationId"
          AND active=true
    ) THEN
        RAISE EXCEPTION 'Active financial location required';
    END IF;

    IF NEW.kind<>'LANDED_COST_SETTLEMENT' THEN

        PERFORM pg_advisory_xact_lock(
            hashtext(
                'r12-f5d-order:'||
                p."orderId"::text
            )
        );

        IF EXISTS (
            SELECT 1
            FROM "SupplierInvoice"
            WHERE "purchaseOrderId"=p."orderId"
        ) THEN
            RAISE EXCEPTION
                'Legacy supplier invoice requires separate reconciliation';
        END IF;

    END IF;

    IF NEW."economicAt"<p."eventAt"

       OR NEW."economicAt">now_utc

       OR date_trunc('month',NEW."economicAt")
          <>date_trunc('month',now_utc)

    THEN
        RAISE EXCEPTION
            'Valid current-period commercial document date required';
    END IF;

    PERFORM r12_f3_assert_journal_period_open(
        NEW."locationId",NEW."economicAt"
    );

    PERFORM r12_f3_assert_journal_period_open(
        NEW."locationId",now_utc
    );

    IF NEW.kind IN (
        'DIRECT_SUPPLIER_SETTLEMENT',
        'LANDED_COST_SETTLEMENT'
    ) THEN

        PERFORM pg_advisory_xact_lock(
            hashtext(
                'r12-f5d-bank:'||
                lower(NEW.reference)
            )
        );

        IF EXISTS (
            SELECT 1
            FROM "SupplierPaymentSettlement" s
            WHERE lower(btrim(s."bankReference"))=
                  lower(NEW.reference)
        ) THEN
            RAISE EXCEPTION
                'Bank reference already exists in legacy supplier settlements';
        END IF;

    END IF;

    SELECT coalesce(sum(amount),0)

    INTO reserved

    FROM "R12CommercialDocument"

    WHERE "parentJournalId"=p."parentJournalId"

      AND "voidedAt" IS NULL;

    IF reserved+NEW.amount>p."recognizedAmount" THEN

        RAISE EXCEPTION
            'Payments and credits exceed available recognized liability';

    END IF;

    RETURN NEW;

END;
$function$;

CREATE TRIGGER r12_f5d_document_guard_trigger

BEFORE INSERT OR UPDATE OR DELETE

ON "R12CommercialDocument"

FOR EACH ROW

EXECUTE FUNCTION r12_f5d_document_guard();

-- =====================================================
-- PREVENT COMPETING LEGACY LIABILITY ROUTES
-- =====================================================

CREATE FUNCTION r12_f5d_legacy_invoice_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN

    PERFORM pg_advisory_xact_lock(
        hashtext(
            'r12-f5d-order:'||
            NEW."purchaseOrderId"::text
        )
    );

    IF EXISTS (
        SELECT 1
        FROM "R12CommercialDocument" d
        WHERE d."orderId"=NEW."purchaseOrderId"
          AND d.kind IN (
              'SUPPLIER_CREDIT_NOTE',
              'DIRECT_SUPPLIER_SETTLEMENT'
          )
          AND d."voidedAt" IS NULL
    ) THEN

        RAISE EXCEPTION
            'Purchase order uses authoritative direct commercial settlement';

    END IF;

    RETURN NEW;

END;
$function$;

CREATE TRIGGER r12_f5d_legacy_invoice_guard_trigger

BEFORE INSERT OR UPDATE

ON "SupplierInvoice"

FOR EACH ROW

EXECUTE FUNCTION r12_f5d_legacy_invoice_guard();


CREATE FUNCTION r12_f5d_legacy_payment_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN

    PERFORM pg_advisory_xact_lock(
        hashtext(
            'r12-f5d-bank:'||
            lower(btrim(NEW."bankReference"))
        )
    );

    IF EXISTS (
        SELECT 1
        FROM "R12CommercialDocument" d
        WHERE d.kind IN (
            'DIRECT_SUPPLIER_SETTLEMENT',
            'LANDED_COST_SETTLEMENT'
        )
        AND d."voidedAt" IS NULL
        AND lower(btrim(d.reference))=
            lower(btrim(NEW."bankReference"))
    ) THEN
        RAISE EXCEPTION
            'Bank reference belongs to an authoritative commercial settlement';
    END IF;

    RETURN NEW;

END;
$function$;

CREATE TRIGGER r12_f5d_legacy_payment_guard_trigger

BEFORE INSERT OR UPDATE

ON "SupplierPaymentSettlement"

FOR EACH ROW

EXECUTE FUNCTION r12_f5d_legacy_payment_guard();

-- =====================================================
-- COMMERCIAL ACCOUNTING EVENT ADAPTER
-- =====================================================

CREATE VIEW "R12CommercialAccountingEvent" AS

SELECT
    d.kind AS "eventType",

    d.id AS "sourceId",

    d."locationId",

    d."economicAt" AS "eventAt",

    d."recordedById" AS "actorId",

    d.reference,

    d.amount::numeric,

    0::numeric AS "secondaryAmount",

    CASE

        WHEN d.kind='SUPPLIER_CREDIT_NOTE'

            THEN 'NON_CASH'

        ELSE 'BANK_TRANSFER'

    END::text AS channel,

    d.kind AS category,

    CASE

        WHEN p."parentJournalId" IS NULL

            THEN 'PARENT_PAYABLE_RECONCILIATION_REQUIRED'

        ELSE 'EVIDENCE_PRESENT'

    END::text AS "evidenceState"

FROM "R12CommercialDocument" d

LEFT JOIN "R12F5DPayableEvidence" p

    ON p."parentJournalId"=d."parentJournalId"

    AND p."parentId"=d."parentId"

    AND p."locationId"=d."locationId"

WHERE d."voidedAt" IS NULL;


CREATE VIEW "R12CommercialAccountingLine" AS

SELECT
    e."eventType",

    e."sourceId",

    e."locationId",

    e."eventAt",

    x."lineNumber",

    x."accountRole",

    x.debit,

    x.credit

FROM "R12CommercialAccountingEvent" e

CROSS JOIN LATERAL (

    VALUES

    (
        1,

        CASE

            WHEN e."eventType"=
                'LANDED_COST_SETTLEMENT'

            THEN 'LANDED_COST_PAYABLE'

            ELSE 'ACCOUNTS_PAYABLE'

        END::text,

        e.amount,

        0::numeric
    ),

    (
        2,

        CASE e."eventType"

            WHEN 'SUPPLIER_CREDIT_NOTE'

                THEN 'SUPPLIER_CREDIT_CLEARING'

            WHEN 'DIRECT_SUPPLIER_SETTLEMENT'

                THEN 'SUPPLIER_BANK_PAYMENT'

            WHEN 'LANDED_COST_SETTLEMENT'

                THEN 'LANDED_COST_BANK_PAYMENT'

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
DECLARE
    d TEXT;
BEGIN

    d := regexp_replace(
        pg_get_viewdef(
            '"R12AccountingEventRegister"'::regclass,
            false
        ),
        ';[[:space:]]*$',''
    );

    IF position(
        '"R12AccountingValuationEvent"' IN d
    )=0 THEN

        RAISE EXCEPTION
            'Unexpected accounting event register baseline';

    END IF;

    EXECUTE

        'CREATE OR REPLACE VIEW '

        || '"R12AccountingEventRegister" AS '

        || d

        || ' UNION ALL SELECT * '

        || 'FROM "R12CommercialAccountingEvent"';

END;
$block$;


DO $block$
DECLARE
    d TEXT;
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

        || 'FROM "R12CommercialAccountingLine"';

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
        'LANDED_COST_LIABILITY' IN expression
    )=0 THEN
        RAISE EXCEPTION
            'R12-F.5C event constraint not found';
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

           OR "eventType" IN (

               ''SUPPLIER_CREDIT_NOTE'',

               ''DIRECT_SUPPLIER_SETTLEMENT'',

               ''LANDED_COST_SETTLEMENT''

           )

         )',

        cname,

        expression

    );

END;
$block$;

-- =====================================================
-- AUTHORITATIVE JOURNAL POSTING GUARD
-- =====================================================

CREATE FUNCTION r12_f5d_posting_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
DECLARE
    r "R12AccountingPostingReview"%ROWTYPE;

    d "R12CommercialDocument"%ROWTYPE;

    p RECORD;

    reserved NUMERIC;

    ledger_debit NUMERIC;

BEGIN

    IF NEW.decision<>'POSTED' THEN
        RETURN NEW;
    END IF;

    SELECT * INTO STRICT r

    FROM "R12AccountingPostingReview"

    WHERE id=NEW."reviewId";

    IF r."eventType" NOT IN (

        'SUPPLIER_CREDIT_NOTE',

        'DIRECT_SUPPLIER_SETTLEMENT',

        'LANDED_COST_SETTLEMENT'

    ) THEN
        RETURN NEW;
    END IF;

    IF current_setting('transaction_isolation')
        <> 'serializable'
    THEN
        RAISE EXCEPTION
            'Serializable financial posting required';
    END IF;

    SELECT * INTO STRICT d

    FROM "R12CommercialDocument"

    WHERE id=r."sourceId"

      AND kind=r."eventType"

      AND "locationId"=r."locationId"

    FOR UPDATE;

    PERFORM pg_advisory_xact_lock(

        hashtext(
            'r12-f5d-payable:'||
            d."parentJournalId"::text
        )

    );

    IF d."voidedAt" IS NOT NULL THEN
        RAISE EXCEPTION
            'Commercial document was cancelled';
    END IF;

    SELECT * INTO STRICT p

    FROM "R12F5DPayableEvidence"

    WHERE "parentId"=d."parentId"

      AND "parentJournalId"=d."parentJournalId"

      AND "locationId"=d."locationId";

    IF NEW."decidedById"=d."recordedById" THEN

        RAISE EXCEPTION
            'Independent commercial settlement approval required';

    END IF;

    IF position(

        lower(btrim(d.reference))

        IN lower(r.note)

    )=0

    OR position(

        lower(btrim(d."evidenceReference"))

        IN lower(r.note)

    )=0

    OR position(

        lower(btrim(d.reference))

        IN lower(NEW.note)

    )=0

    OR position(

        lower(btrim(d."evidenceReference"))

        IN lower(NEW.note)

    )=0 THEN

        RAISE EXCEPTION
            'Preparation and approval must contain document and evidence references';

    END IF;

    IF d.kind='SUPPLIER_CREDIT_NOTE'

       AND position(

           '[SUPPLIER_CREDIT_CLEARING]'

           IN upper(NEW.note)

       )=0

    THEN

        RAISE EXCEPTION
            'Explicit supplier credit clearing treatment required';

    END IF;

    IF r."accountMap"->>p."accountRole"

        IS DISTINCT FROM p."accountCode"

    THEN

        RAISE EXCEPTION
            'Settlement payable account differs from original liability journal';

    END IF;

    IF d.kind<>'LANDED_COST_SETTLEMENT' THEN

        PERFORM pg_advisory_xact_lock(
            hashtext(
                'r12-f5d-order:'||
                d."orderId"::text
            )
        );

        IF EXISTS (
            SELECT 1
            FROM "SupplierInvoice"
            WHERE "purchaseOrderId"=d."orderId"
        ) THEN

            RAISE EXCEPTION
                'Competing legacy supplier liability found';

        END IF;

    END IF;

    IF d.kind<>'SUPPLIER_CREDIT_NOTE' THEN

        PERFORM pg_advisory_xact_lock(

            hashtext(
                'r12-f5d-bank:'||
                lower(btrim(d.reference))
            )

        );

        IF EXISTS (

            SELECT 1

            FROM "SupplierPaymentSettlement" s

            WHERE lower(btrim(s."bankReference"))=

                  lower(btrim(d.reference))

        ) THEN

            RAISE EXCEPTION
                'Duplicate supplier bank settlement reference';

        END IF;

    END IF;

    PERFORM r12_accounting_assert_no_legacy_source(

        r."locationId",

        ARRAY[

            d.id::text,

            d."parentId"::text,

            d."orderId"::text

        ]

    );

    SELECT coalesce(sum(amount),0)

    INTO reserved

    FROM "R12CommercialDocument"

    WHERE "parentJournalId"=d."parentJournalId"

      AND "voidedAt" IS NULL;

    IF reserved>p."recognizedAmount" THEN

        RAISE EXCEPTION
            'Commercial document reservations exceed recognized payable';

    END IF;

    -- Existing accounting trigger has created the journal
    -- atomically within this same posting transaction.

    SELECT coalesce(sum(l.debit-l.credit),0)

    INTO ledger_debit

    FROM "FinanceJournalLine" l

    WHERE l."journalId"=NEW."journalId"

      AND l."accountCode"=p."accountCode";

    IF ledger_debit<>d.amount THEN

        RAISE EXCEPTION
            'Commercial settlement journal does not reconcile';

    END IF;

    RETURN NEW;

END;
$function$;


CREATE TRIGGER r12_f5d_posting_guard_trigger

AFTER INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r12_f5d_posting_guard();

-- =====================================================
-- PREVENT HISTORICAL MATCHING BYPASS
-- =====================================================

CREATE FUNCTION r12_f5d_historical_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN

    IF NEW.kind='HISTORICAL_MATCH'

       AND NEW."sourceType" IN (

           'SUPPLIER_CREDIT_NOTE',

           'DIRECT_SUPPLIER_SETTLEMENT',

           'LANDED_COST_SETTLEMENT'

       )

    THEN

        RAISE EXCEPTION
            'New commercial documents require authoritative posting, not historical matching';

    END IF;

    RETURN NEW;

END;
$function$;

CREATE TRIGGER r12_f5d_historical_guard_trigger

BEFORE INSERT

ON "R12FinanceCompletionCase"

FOR EACH ROW

EXECUTE FUNCTION r12_f5d_historical_guard();

-- =====================================================
-- COMMERCIAL DOCUMENT REPORTING
-- =====================================================

CREATE VIEW "R12CommercialDocumentRegister" AS

SELECT

    d.*,

    p."journalId",

    p."postedAt",

    p."decidedById",

    CASE

        WHEN d."voidedAt" IS NOT NULL

            THEN 'VOIDED'

        WHEN p."journalId" IS NOT NULL

            THEN 'POSTED'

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

    AND p."locationId"=d."locationId";


CREATE VIEW "R12F5DPayableRegister" AS

SELECT

    p.*,

    coalesce(t."postedPayments",0)
        AS "postedPayments",

    coalesce(t."postedCredits",0)
        AS "postedCredits",

    coalesce(t."reservedAmount",0)
        AS "reservedAmount",

    p."recognizedAmount"

      -coalesce(t."postedPayments",0)

      -coalesce(t."postedCredits",0)

        AS "outstandingPayable",

    p."recognizedAmount"

      -coalesce(t."reservedAmount",0)

        AS "availablePayable"

FROM "R12F5DPayableEvidence" p

LEFT JOIN LATERAL (

    SELECT

        sum(d.amount) FILTER (

            WHERE d.status='POSTED'

              AND d.kind IN (

                  'DIRECT_SUPPLIER_SETTLEMENT',

                  'LANDED_COST_SETTLEMENT'

              )

        ) AS "postedPayments",

        sum(d.amount) FILTER (

            WHERE d.status='POSTED'

              AND d.kind='SUPPLIER_CREDIT_NOTE'

        ) AS "postedCredits",

        sum(d.amount) FILTER (

            WHERE d.status<>'VOIDED'

        ) AS "reservedAmount"

    FROM "R12CommercialDocumentRegister" d

    WHERE d."parentJournalId"=
          p."parentJournalId"

) t ON TRUE;

-- =====================================================
-- CREDIT CLEARING REMAINS AN EXPLICIT CLOSING BLOCKER
-- =====================================================

DO $block$
DECLARE
    d TEXT;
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

        || d

        || ' UNION ALL

        SELECT

            ''SUPPLIER_CREDIT_CLEARING''::text,

            x.id,

            x."locationId",

            x.reference,

            x.amount::numeric,

            x."economicAt",

            ''SUPPLIER_CREDIT_FINAL_COST_ALLOCATION_REQUIRED''::text

        FROM "R12CommercialDocumentRegister" x

        WHERE x.kind=''SUPPLIER_CREDIT_NOTE''

          AND x.status=''POSTED''';

END;
$block$;

COMMIT;