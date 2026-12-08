BEGIN;

CREATE TABLE "WholesaleCreditNote" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "requestId" UUID NOT NULL UNIQUE,

    "creditNoteNumber" TEXT NOT NULL UNIQUE,

    "returnId" UUID NOT NULL UNIQUE
        REFERENCES "WholesaleReturnRequest"("id")
        ON DELETE RESTRICT,

    "receiptId" UUID NOT NULL UNIQUE
        REFERENCES "WholesaleReturnReceipt"("id")
        ON DELETE RESTRICT,

    "invoiceId" UUID NOT NULL
        REFERENCES "WholesaleInvoice"("id")
        ON DELETE RESTRICT,

    "amount" NUMERIC(18,2) NOT NULL,

    "reason" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "postedById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("amount" > 0),

    CHECK (
        length(trim("reason"))
        BETWEEN 5 AND 500
    ),

    CHECK (
        length(trim("documentReference"))
        BETWEEN 3 AND 200
    )

);

CREATE INDEX "WholesaleCreditNote_invoiceId_idx"
ON "WholesaleCreditNote"("invoiceId");

CREATE TRIGGER r12_wholesale_credit_note_immutable
BEFORE UPDATE OR DELETE
ON "WholesaleCreditNote"
FOR EACH ROW
EXECUTE FUNCTION r12_wholesale_return_immutable();

CREATE FUNCTION r12_wholesale_invoice_credit_total(
    p_invoice UUID
)
RETURNS NUMERIC
LANGUAGE SQL
STABLE
AS $$
    SELECT COALESCE(SUM("amount"),0)
    FROM "WholesaleCreditNote"
    WHERE "invoiceId" = p_invoice;
$$;

CREATE FUNCTION r12_validate_wholesale_credit_note()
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

    SELECT COALESCE(SUM(p."amount"),0)
    INTO v_payments

    FROM "WholesalePayment" p

    LEFT JOIN "WholesalePaymentVerification" v
        ON v."paymentId" = p."id"

    WHERE p."invoiceId" = NEW."invoiceId"

      AND COALESCE(v."decision",'PENDING')
          <> 'REJECTED';

    v_existing_credits :=
        r12_wholesale_invoice_credit_total(
            NEW."invoiceId"
        );

    IF
        v_existing_credits +
        v_payments +
        NEW."amount"
        > v_total
    THEN

        RAISE EXCEPTION
            'Credit exceeds unpaid invoice balance; refund or customer credit liability required';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_wholesale_credit_note_guard
BEFORE INSERT
ON "WholesaleCreditNote"
FOR EACH ROW
EXECUTE FUNCTION
    r12_validate_wholesale_credit_note();

-- Protect future payment recording against posted credits.
-- Pending payments reserve the remaining invoice balance.

CREATE FUNCTION r12_wholesale_payment_credit_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_total NUMERIC;
    v_credits NUMERIC;
    v_payments NUMERIC;
BEGIN

    SELECT "total"
    INTO STRICT v_total
    FROM "WholesaleInvoice"
    WHERE "id" = NEW."invoiceId"
    FOR UPDATE;

    v_credits :=
        r12_wholesale_invoice_credit_total(
            NEW."invoiceId"
        );

    SELECT COALESCE(SUM(p."amount"),0)
    INTO v_payments

    FROM "WholesalePayment" p

    LEFT JOIN "WholesalePaymentVerification" v
        ON v."paymentId" = p."id"

    WHERE p."invoiceId" = NEW."invoiceId"

      AND COALESCE(v."decision",'PENDING')
          <> 'REJECTED';

    IF NEW."amount" <= 0 THEN

        RAISE EXCEPTION
            'Payment amount must be positive';

    END IF;

    IF v_payments + v_credits + NEW."amount"
       > v_total THEN

        RAISE EXCEPTION
            'Payment exceeds credit-adjusted invoice balance';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_wholesale_payment_credit_guard_trigger
BEFORE INSERT
ON "WholesalePayment"
FOR EACH ROW
EXECUTE FUNCTION
    r12_wholesale_payment_credit_guard();

-- Preserve independent payment verification while
-- incorporating the credit-adjusted invoice ceiling.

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

        credit_amount :=
            r12_wholesale_invoice_credit_total(
                invoice."id"
            );

        IF
            verified_amount +
            NEW."amount" +
            credit_amount
            > invoice."total"
        THEN

            RAISE EXCEPTION
                'Verified payments exceed credit-adjusted invoice total';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

-- Preserve existing settlement view columns and append
-- credit-adjusted commercial evidence.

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

    i."total" -

    COALESCE(SUM(p."amount") FILTER (
        WHERE v."decision" = 'VERIFIED'
    ),0) -

    r12_wholesale_invoice_credit_total(i."id")

        AS "outstanding",

    i."dueAt",

    r12_wholesale_invoice_credit_total(i."id")
        AS "creditNotes",

    i."total" -
        r12_wholesale_invoice_credit_total(i."id")
        AS "netInvoiceTotal"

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

CREATE VIEW "WholesaleCreditNoteRegister" AS

SELECT

    c.*,

    i."invoiceNumber",
    i."customerId",

    o."warehouseId",
    o."customerName",

    r."returnNumber",

    h."inspectionReference",

    i."total" AS "originalInvoiceTotal"

FROM "WholesaleCreditNote" c

JOIN "WholesaleInvoice" i
    ON i."id" = c."invoiceId"

JOIN "WholesaleOrder" o
    ON o."id" = i."orderId"

JOIN "WholesaleReturnRequest" r
    ON r."id" = c."returnId"

JOIN "WholesaleReturnReceipt" h
    ON h."id" = c."receiptId";

CREATE VIEW "WholesaleReturnFinancialEvidence" AS

SELECT

    r."id" AS "returnId",
    r."invoiceId",

    h."id" AS "receiptId",

    c."id" AS "creditNoteId",

    COALESCE(c."amount",0)
        AS "postedCredit",

    COALESCE(t."restoredCost",0)
        AS "restoredInventoryCost",

    COALESCE(t."resalableCost",0)
        AS "resalableInventoryCost",

    COALESCE(t."quarantinedCost",0)
        AS "quarantinedInventoryCost",

    CASE

        WHEN c."id" IS NOT NULL
            THEN 'CREDIT_NOTE_POSTED'

        WHEN h."id" IS NOT NULL
            THEN 'RECEIVED_AWAITING_SETTLEMENT'

        ELSE 'NOT_RECEIVED'

    END AS "financialStatus"

FROM "WholesaleReturnRequest" r

LEFT JOIN "WholesaleReturnReceipt" h
    ON h."returnId" = r."id"

LEFT JOIN "WholesaleCreditNote" c
    ON c."returnId" = r."id"

LEFT JOIN LATERAL (

    SELECT

        SUM(l."restoredCost")
            AS "restoredCost",

        SUM(l."restoredCost") FILTER (
            WHERE l."quality" = 'RESALABLE'
        ) AS "resalableCost",

        SUM(l."restoredCost") FILTER (
            WHERE l."quality" = 'QUARANTINED'
        ) AS "quarantinedCost"

    FROM "WholesaleReturnReceiptLine" l

    WHERE l."receiptId" = h."id"

) t ON TRUE;

COMMIT;
