BEGIN;

CREATE TABLE "WholesalePaymentVerification" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "paymentId" UUID NOT NULL UNIQUE
        REFERENCES "WholesalePayment"("id")
        ON DELETE RESTRICT,

    "requestId" UUID NOT NULL UNIQUE,

    "decision" TEXT NOT NULL,

    "amount" NUMERIC(12,2) NOT NULL,

    "settlementReference" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "reason" TEXT NOT NULL,

    "decidedById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("decision" IN ('VERIFIED','REJECTED')),

    CHECK ("amount" > 0),

    CHECK (length(trim("settlementReference")) >= 3),

    CHECK (length(trim("documentReference")) >= 3),

    CHECK (length(trim("reason")) >= 10)
);

CREATE UNIQUE INDEX
    "WholesalePaymentVerification_settlement_unique"
ON "WholesalePaymentVerification" (
    lower(trim("settlementReference"))
)
WHERE "decision" = 'VERIFIED';

CREATE FUNCTION r12_wholesale_payment_verification_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    payment "WholesalePayment"%ROWTYPE;
    invoice "WholesaleInvoice"%ROWTYPE;
    warehouse UUID;
    verified_amount NUMERIC;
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

        IF verified_amount + NEW."amount" > invoice."total" THEN

            RAISE EXCEPTION
                'Verified payments exceed invoice total';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER
    r12_wholesale_payment_verification_guard_trigger
BEFORE INSERT OR UPDATE OR DELETE
ON "WholesalePaymentVerification"
FOR EACH ROW
EXECUTE FUNCTION
    r12_wholesale_payment_verification_guard();

CREATE FUNCTION r12_wholesale_payment_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    RAISE EXCEPTION
        'Wholesale payment history is immutable';

END;
$$;

CREATE TRIGGER
    r12_wholesale_payment_immutable_trigger
BEFORE UPDATE OR DELETE
ON "WholesalePayment"
FOR EACH ROW
EXECUTE FUNCTION
    r12_wholesale_payment_immutable();

CREATE VIEW "WholesalePaymentSettlementRegister" AS

SELECT
    p."id" AS "paymentId",
    p."invoiceId",
    i."invoiceNumber",
    i."customerId",
    o."warehouseId",
    p."receiptNumber",
    p."amount",
    p."method",
    p."reference",
    p."recordedById",
    p."createdAt",
    COALESCE(v."decision",'PENDING') AS "verificationStatus",
    v."settlementReference",
    v."documentReference",
    v."reason",
    v."decidedById",
    v."createdAt" AS "decidedAt"

FROM "WholesalePayment" p

JOIN "WholesaleInvoice" i
  ON i."id" = p."invoiceId"

JOIN "WholesaleOrder" o
  ON o."id" = i."orderId"

LEFT JOIN "WholesalePaymentVerification" v
  ON v."paymentId" = p."id";

CREATE VIEW "WholesaleInvoiceSettlementSummary" AS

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

    i."total" - COALESCE(SUM(p."amount") FILTER (
        WHERE v."decision" = 'VERIFIED'
    ),0) AS "outstanding",

    i."dueAt"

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

COMMIT;
