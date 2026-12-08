BEGIN;

CREATE TABLE "WholesaleCustomerCreditLiability" (

    "creditNoteId" UUID PRIMARY KEY
        REFERENCES "WholesaleCreditNote"("id")
        ON DELETE RESTRICT,

    "amount" NUMERIC(18,2) NOT NULL,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("amount" > 0)

);

CREATE TABLE "WholesaleCustomerCreditApplication" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "requestId" UUID NOT NULL UNIQUE,

    "applicationNumber" TEXT NOT NULL UNIQUE,

    "creditNoteId" UUID NOT NULL
        REFERENCES "WholesaleCustomerCreditLiability"("creditNoteId")
        ON DELETE RESTRICT,

    "invoiceId" UUID NOT NULL
        REFERENCES "WholesaleInvoice"("id")
        ON DELETE RESTRICT,

    "amount" NUMERIC(18,2) NOT NULL,

    "reason" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "appliedById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("amount" > 0),

    CHECK (
        length(trim("reason")) BETWEEN 5 AND 500
    ),

    CHECK (
        length(trim("documentReference"))
        BETWEEN 3 AND 200
    )

);

CREATE INDEX "WholesaleCustomerCreditApplication_creditNoteId_idx"
ON "WholesaleCustomerCreditApplication"("creditNoteId");

CREATE INDEX "WholesaleCustomerCreditApplication_invoiceId_idx"
ON "WholesaleCustomerCreditApplication"("invoiceId");

CREATE TRIGGER r12_wholesale_credit_liability_immutable
BEFORE UPDATE OR DELETE
ON "WholesaleCustomerCreditLiability"
FOR EACH ROW
EXECUTE FUNCTION r12_wholesale_return_immutable();

CREATE TRIGGER r12_wholesale_credit_application_immutable
BEFORE UPDATE OR DELETE
ON "WholesaleCustomerCreditApplication"
FOR EACH ROW
EXECUTE FUNCTION r12_wholesale_return_immutable();

CREATE FUNCTION r12_wholesale_liability_issued(
    p_invoice UUID
)
RETURNS NUMERIC
LANGUAGE SQL
STABLE
AS $$
    SELECT COALESCE(SUM(l."amount"),0)
    FROM "WholesaleCustomerCreditLiability" l
    JOIN "WholesaleCreditNote" c
      ON c."id" = l."creditNoteId"
    WHERE c."invoiceId" = p_invoice;
$$;

CREATE FUNCTION r12_wholesale_credit_applied(
    p_invoice UUID
)
RETURNS NUMERIC
LANGUAGE SQL
STABLE
AS $$
    SELECT COALESCE(SUM(a."amount"),0)
    FROM "WholesaleCustomerCreditApplication" a
    WHERE a."invoiceId" = p_invoice;
$$;

CREATE OR REPLACE VIEW
"WholesaleInvoiceSettlementSummary" AS

SELECT

    i."id" AS "invoiceId",
    i."customerId",
    o."warehouseId",
    i."total" AS "invoiceTotal",

    COALESCE(SUM(p."amount"),0)
        AS "recordedPayments",

    COALESCE(SUM(p."amount") FILTER (
        WHERE v."decision" = 'VERIFIED'
    ),0) AS "verifiedPayments",

    COALESCE(SUM(p."amount") FILTER (
        WHERE v."id" IS NULL
    ),0) AS "pendingPayments",

    COALESCE(SUM(p."amount") FILTER (
        WHERE v."decision" = 'REJECTED'
    ),0) AS "rejectedPayments",

    i."total"
        - r12_wholesale_invoice_credit_total(i."id")
        - COALESCE(SUM(p."amount") FILTER (
            WHERE v."decision" = 'VERIFIED'
          ),0)
        - r12_wholesale_credit_applied(i."id")
        + r12_wholesale_liability_issued(i."id")
        AS "outstanding",

    i."dueAt",

    r12_wholesale_invoice_credit_total(i."id")
        AS "creditNotes",

    i."total"
        - r12_wholesale_invoice_credit_total(i."id")
        AS "netInvoiceTotal",

    r12_wholesale_credit_applied(i."id")
        AS "appliedCustomerCredit",

    r12_wholesale_liability_issued(i."id")
        AS "customerCreditIssued"

FROM "WholesaleInvoice" i

JOIN "WholesaleOrder" o
    ON o."id" = i."orderId"

LEFT JOIN "WholesalePayment" p
    ON p."invoiceId" = i."id"

LEFT JOIN "WholesalePaymentVerification" v
    ON v."paymentId" = p."id"

GROUP BY
    i."id",
    i."customerId",
    o."warehouseId",
    i."total",
    i."dueAt";

CREATE VIEW "WholesaleCustomerCreditRegister" AS

SELECT

    l."creditNoteId",

    c."creditNoteNumber",

    c."invoiceId" AS "sourceInvoiceId",

    i."invoiceNumber" AS "sourceInvoiceNumber",

    i."customerId",

    o."warehouseId",

    l."amount" AS "issuedCredit",

    COALESCE(a."usedCredit",0)
        AS "appliedCredit",

    l."amount" - COALESCE(a."usedCredit",0)
        AS "availableCredit",

    l."createdAt"

FROM "WholesaleCustomerCreditLiability" l

JOIN "WholesaleCreditNote" c
    ON c."id" = l."creditNoteId"

JOIN "WholesaleInvoice" i
    ON i."id" = c."invoiceId"

JOIN "WholesaleOrder" o
    ON o."id" = i."orderId"

LEFT JOIN LATERAL (

    SELECT SUM(x."amount") AS "usedCredit"

    FROM "WholesaleCustomerCreditApplication" x

    WHERE x."creditNoteId" = l."creditNoteId"

) a ON TRUE;

CREATE VIEW "WholesaleCustomerCreditApplicationRegister" AS

SELECT

    a.*,

    c."creditNoteNumber",

    c."invoiceId" AS "sourceInvoiceId",

    i."invoiceNumber",

    i."customerId",

    o."warehouseId"

FROM "WholesaleCustomerCreditApplication" a

JOIN "WholesaleCreditNote" c
    ON c."id" = a."creditNoteId"

JOIN "WholesaleInvoice" i
    ON i."id" = a."invoiceId"

JOIN "WholesaleOrder" o
    ON o."id" = i."orderId";


CREATE OR REPLACE FUNCTION r12_validate_wholesale_credit_note()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_invoice UUID;
    v_receipt UUID;
    v_requester UUID;
    v_receiver UUID;
    v_warehouse UUID;
    v_total NUMERIC;
    v_return_value NUMERIC;
    v_payments NUMERIC;
    v_existing_credits NUMERIC;
    v_outstanding NUMERIC;
BEGIN

    SELECT
        r."invoiceId",
        r."requestedById",
        h."id",
        h."receivedById"
    INTO STRICT
        v_invoice,
        v_requester,
        v_receipt,
        v_receiver
    FROM "WholesaleReturnRequest" r

    JOIN "WholesaleReturnReceipt" h
        ON h."returnId" = r."id"

    JOIN "WholesaleReturnDecision" d
        ON d."returnId" = r."id"
        AND d."decision" = 'APPROVED'

    WHERE r."id" = NEW."returnId";

    IF NEW."invoiceId" <> v_invoice
       OR NEW."receiptId" <> v_receipt THEN

        RAISE EXCEPTION
            'Credit note return evidence mismatch';

    END IF;

    IF NEW."postedById" = v_requester
       OR NEW."postedById" = v_receiver THEN

        RAISE EXCEPTION
            'Independent credit note posting required';

    END IF;

    SELECT
        i."total",
        o."warehouseId"
    INTO STRICT
        v_total,
        v_warehouse
    FROM "WholesaleInvoice" i

    JOIN "WholesaleOrder" o
        ON o."id" = i."orderId"

    WHERE i."id" = NEW."invoiceId"

    FOR UPDATE OF i;

    PERFORM r12_assert_inventory_cost_period_open(
        v_warehouse,
        NEW."createdAt"
    );

    SELECT COALESCE(
        SUM(rl."quantity" * q."originalUnitPrice"),
        0
    )
    INTO v_return_value

    FROM "WholesaleReturnReceiptLine" rl

    JOIN "WholesaleReturnRequestLine" q
        ON q."id" = rl."requestLineId"

    WHERE rl."receiptId" = NEW."receiptId";

    IF v_return_value <= 0
       OR NEW."amount" <> v_return_value THEN

        RAISE EXCEPTION
            'Credit note must equal received return value';

    END IF;

    SELECT
        s."outstanding",
        s."pendingPayments",
        s."creditNotes"

    INTO STRICT
        v_outstanding,
        v_payments,
        v_existing_credits

    FROM "WholesaleInvoiceSettlementSummary" s

    WHERE s."invoiceId" = NEW."invoiceId";

    IF v_outstanding < 0
       OR v_payments > v_outstanding THEN

        RAISE EXCEPTION
            'Existing invoice settlement is inconsistent';

    END IF;

    IF v_existing_credits + NEW."amount" > v_total THEN

        RAISE EXCEPTION
            'Credit exceeds original invoice commercial value';

    END IF;

    IF v_payments >
        GREATEST(0,v_outstanding - NEW."amount") THEN

        RAISE EXCEPTION
            'Resolve conflicting pending payments before posting return credit';

    END IF;


    RETURN NEW;

END;
$$;


CREATE FUNCTION r12_wholesale_credit_liability_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    v_invoice UUID;
    v_credit NUMERIC;
    v_outstanding NUMERIC;

BEGIN

    SELECT "invoiceId","amount"
    INTO STRICT v_invoice,v_credit

    FROM "WholesaleCreditNote"

    WHERE "id" = NEW."creditNoteId";

    PERFORM 1
    FROM "WholesaleInvoice"
    WHERE "id" = v_invoice
    FOR UPDATE;

    SELECT "outstanding"
    INTO STRICT v_outstanding

    FROM "WholesaleInvoiceSettlementSummary"

    WHERE "invoiceId" = v_invoice;

    IF v_outstanding >= 0
       OR NEW."amount" <> -v_outstanding
       OR NEW."amount" > v_credit THEN

        RAISE EXCEPTION
            'Invalid return-generated customer credit liability';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_wholesale_credit_liability_guard_trigger

BEFORE INSERT
ON "WholesaleCustomerCreditLiability"

FOR EACH ROW

EXECUTE FUNCTION r12_wholesale_credit_liability_guard();

CREATE FUNCTION r12_create_wholesale_return_liability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    v_outstanding NUMERIC;
    v_pending NUMERIC;

BEGIN

    SELECT "outstanding"
    INTO STRICT v_outstanding

    FROM "WholesaleInvoiceSettlementSummary"

    WHERE "invoiceId" = NEW."invoiceId";

    IF v_outstanding < 0 THEN

        INSERT INTO "WholesaleCustomerCreditLiability"(
            "creditNoteId",
            "amount",
            "createdAt"
        )

        VALUES(
            NEW."id",
            -v_outstanding,
            NEW."createdAt"
        );

    END IF;

    SELECT "outstanding","pendingPayments"
    INTO STRICT v_outstanding,v_pending

    FROM "WholesaleInvoiceSettlementSummary"

    WHERE "invoiceId" = NEW."invoiceId";

    IF v_outstanding < 0 OR v_pending > v_outstanding THEN

        RAISE EXCEPTION
            'Credit note settlement failed to reconcile';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_wholesale_credit_liability_create

AFTER INSERT
ON "WholesaleCreditNote"

FOR EACH ROW

EXECUTE FUNCTION r12_create_wholesale_return_liability();



CREATE FUNCTION r12_validate_wholesale_credit_application()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    v_source RECORD;
    v_target RECORD;
    v_available NUMERIC;
    v_outstanding NUMERIC;
    v_pending NUMERIC;

BEGIN

    SELECT

        l."amount" AS "issuedCredit",
        c."invoiceId",
        i."customerId",
        o."warehouseId"

    INTO STRICT v_source

    FROM "WholesaleCustomerCreditLiability" l

    JOIN "WholesaleCreditNote" c
        ON c."id" = l."creditNoteId"

    JOIN "WholesaleInvoice" i
        ON i."id" = c."invoiceId"

    JOIN "WholesaleOrder" o
        ON o."id" = i."orderId"

    WHERE l."creditNoteId" = NEW."creditNoteId"

    FOR UPDATE OF l;

    SELECT

        i."customerId",
        o."warehouseId"

    INTO STRICT v_target

    FROM "WholesaleInvoice" i

    JOIN "WholesaleOrder" o
        ON o."id" = i."orderId"

    WHERE i."id" = NEW."invoiceId"

    FOR UPDATE OF i;

    IF v_source."invoiceId" = NEW."invoiceId" THEN

        RAISE EXCEPTION
            'Customer credit cannot be applied to its originating invoice';

    END IF;

    IF v_source."customerId" <> v_target."customerId" THEN

        RAISE EXCEPTION
            'Cross-customer credit application prohibited';

    END IF;

    IF v_source."warehouseId" <> v_target."warehouseId" THEN

        RAISE EXCEPTION
            'Cross-warehouse credit application prohibited';

    END IF;

    PERFORM r12_assert_inventory_cost_period_open(
        v_target."warehouseId",
        NEW."createdAt"
    );

    SELECT

        v_source."issuedCredit"
            - COALESCE(SUM(a."amount"),0)

    INTO v_available

    FROM "WholesaleCustomerCreditApplication" a

    WHERE a."creditNoteId" = NEW."creditNoteId";

    IF NEW."amount" <= 0
       OR NEW."amount" > v_available THEN

        RAISE EXCEPTION
            'Customer credit exceeds available liability';

    END IF;

    SELECT "outstanding","pendingPayments"

    INTO STRICT v_outstanding,v_pending

    FROM "WholesaleInvoiceSettlementSummary"

    WHERE "invoiceId" = NEW."invoiceId";

    IF NEW."amount" > v_outstanding - v_pending THEN

        RAISE EXCEPTION
            'Credit application exceeds unreserved invoice balance';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_wholesale_credit_application_guard

BEFORE INSERT
ON "WholesaleCustomerCreditApplication"

FOR EACH ROW

EXECUTE FUNCTION r12_validate_wholesale_credit_application();



CREATE OR REPLACE FUNCTION r12_wholesale_payment_credit_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    v_outstanding NUMERIC;
    v_pending NUMERIC;

BEGIN

    PERFORM 1
    FROM "WholesaleInvoice"
    WHERE "id" = NEW."invoiceId"
    FOR UPDATE;

    SELECT "outstanding","pendingPayments"

    INTO STRICT v_outstanding,v_pending

    FROM "WholesaleInvoiceSettlementSummary"

    WHERE "invoiceId" = NEW."invoiceId";

    IF NEW."amount" <= 0 THEN

        RAISE EXCEPTION
            'Payment amount must be positive';

    END IF;

    IF NEW."amount" > v_outstanding - v_pending THEN

        RAISE EXCEPTION
            'Payment exceeds credit-adjusted available invoice balance';

    END IF;

    RETURN NEW;

END;
$$;


CREATE OR REPLACE FUNCTION
r12_wholesale_payment_verification_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    payment "WholesalePayment"%ROWTYPE;
    invoice "WholesaleInvoice"%ROWTYPE;
    warehouse UUID;
    verified_amount NUMERIC;
    credit_amount NUMERIC;
BEGIN

    IF TG_OP <> 'INSERT' THEN

        RAISE EXCEPTION
            'Wholesale payment verification is immutable';

    END IF;

    SELECT *
    INTO STRICT payment
    FROM "WholesalePayment"
    WHERE "id" = NEW."paymentId";

    SELECT *
    INTO STRICT invoice
    FROM "WholesaleInvoice"
    WHERE "id" = payment."invoiceId"
    FOR UPDATE;

    IF payment."recordedById" = NEW."decidedById" THEN

        RAISE EXCEPTION
            'Independent payment verification required';

    END IF;

    IF payment."amount" <> NEW."amount" THEN

        RAISE EXCEPTION
            'Verification amount must equal recorded payment';

    END IF;

    SELECT "warehouseId"
    INTO STRICT warehouse
    FROM "WholesaleOrder"
    WHERE "id" = invoice."orderId";

    PERFORM r12_assert_inventory_cost_period_open(
        warehouse,
        NEW."createdAt"
    );

    IF NEW."decision" = 'VERIFIED' THEN

        SELECT COALESCE(SUM(v."amount"),0)
        INTO verified_amount

        FROM "WholesalePaymentVerification" v

        JOIN "WholesalePayment" p
            ON p."id" = v."paymentId"

        WHERE p."invoiceId" = invoice."id"
          AND v."decision" = 'VERIFIED';

        SELECT "outstanding"
        INTO STRICT credit_amount

        FROM "WholesaleInvoiceSettlementSummary"

        WHERE "invoiceId" = invoice."id";

        IF NEW."amount" > credit_amount THEN

            RAISE EXCEPTION
                'Verified payments exceed credit-adjusted invoice total';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;


DO $$
BEGIN

    IF EXISTS (

        SELECT 1

        FROM "WholesaleInvoiceSettlementSummary"

        WHERE "outstanding" < 0

           OR "pendingPayments" > "outstanding"

           OR "netInvoiceTotal" < 0

    ) THEN

        RAISE EXCEPTION
            'Existing wholesale financial balances require reconciliation';

    END IF;

END;
$$;

COMMIT;
