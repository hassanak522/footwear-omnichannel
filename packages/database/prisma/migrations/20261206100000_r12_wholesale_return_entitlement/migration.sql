BEGIN;

CREATE TABLE "WholesaleReturnRequest" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "requestId" UUID NOT NULL UNIQUE,

    "returnNumber" TEXT NOT NULL UNIQUE,

    "invoiceId" UUID NOT NULL
        REFERENCES "WholesaleInvoice"("id")
        ON DELETE RESTRICT,

    "requestedById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "reason" TEXT NOT NULL,

    "documentReference" TEXT NOT NULL,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK (length(trim("reason")) BETWEEN 5 AND 500),

    CHECK (
        length(trim("documentReference"))
        BETWEEN 3 AND 200
    )
);

CREATE INDEX "WholesaleReturnRequest_invoiceId_idx"
ON "WholesaleReturnRequest"("invoiceId");

CREATE TABLE "WholesaleReturnRequestLine" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "returnId" UUID NOT NULL
        REFERENCES "WholesaleReturnRequest"("id")
        ON DELETE RESTRICT,

    "invoiceLineId" UUID NOT NULL
        REFERENCES "WholesaleInvoiceLine"("id")
        ON DELETE RESTRICT,

    "quantity" INTEGER NOT NULL,

    "originalUnitPrice" NUMERIC(12,2) NOT NULL,

    "requestedCredit" NUMERIC(18,2) NOT NULL,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    UNIQUE ("returnId","invoiceLineId"),

    CHECK ("quantity" > 0),

    CHECK ("originalUnitPrice" >= 0),

    CHECK (
        "requestedCredit" =
        "quantity" * "originalUnitPrice"
    )
);

CREATE INDEX "WholesaleReturnRequestLine_invoiceLineId_idx"
ON "WholesaleReturnRequestLine"("invoiceLineId");

CREATE TABLE "WholesaleReturnDecision" (
    "returnId" UUID PRIMARY KEY
        REFERENCES "WholesaleReturnRequest"("id")
        ON DELETE RESTRICT,

    "requestId" UUID NOT NULL UNIQUE,

    "decision" TEXT NOT NULL,

    "decidedById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "reason" TEXT NOT NULL,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("decision" IN ('APPROVED','REJECTED')),

    CHECK (length(trim("reason")) BETWEEN 5 AND 500)
);

CREATE FUNCTION r12_wholesale_return_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'Wholesale return evidence is immutable';
END;
$$;

CREATE TRIGGER r12_wholesale_return_request_immutable
BEFORE UPDATE OR DELETE
ON "WholesaleReturnRequest"
FOR EACH ROW
EXECUTE FUNCTION r12_wholesale_return_immutable();

CREATE TRIGGER r12_wholesale_return_line_immutable
BEFORE UPDATE OR DELETE
ON "WholesaleReturnRequestLine"
FOR EACH ROW
EXECUTE FUNCTION r12_wholesale_return_immutable();

CREATE TRIGGER r12_wholesale_return_decision_immutable
BEFORE UPDATE OR DELETE
ON "WholesaleReturnDecision"
FOR EACH ROW
EXECUTE FUNCTION r12_wholesale_return_immutable();

CREATE FUNCTION r12_validate_wholesale_return_line()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_invoice UUID;
    v_line_invoice UUID;
    v_sold INTEGER;
    v_reserved BIGINT;
    v_price NUMERIC;
BEGIN

    SELECT "invoiceId"
    INTO STRICT v_invoice
    FROM "WholesaleReturnRequest"
    WHERE "id" = NEW."returnId"
    FOR UPDATE;

    IF EXISTS (
        SELECT 1
        FROM "WholesaleReturnDecision"
        WHERE "returnId" = NEW."returnId"
    ) THEN
        RAISE EXCEPTION
            'Decided return cannot accept additional lines';
    END IF;

    SELECT
        "invoiceId",
        "quantity",
        "unitPrice"
    INTO STRICT
        v_line_invoice,
        v_sold,
        v_price
    FROM "WholesaleInvoiceLine"
    WHERE "id" = NEW."invoiceLineId"
    FOR UPDATE;

    IF v_invoice <> v_line_invoice THEN
        RAISE EXCEPTION
            'Return line belongs to another invoice';
    END IF;

    IF NEW."originalUnitPrice" <> v_price THEN
        RAISE EXCEPTION
            'Return price must match original invoice';
    END IF;

    SELECT COALESCE(SUM(l."quantity"),0)
    INTO v_reserved
    FROM "WholesaleReturnRequestLine" l
    LEFT JOIN "WholesaleReturnDecision" d
        ON d."returnId" = l."returnId"
    WHERE l."invoiceLineId" = NEW."invoiceLineId"
      AND COALESCE(d."decision",'PENDING')
          <> 'REJECTED';

    IF v_reserved + NEW."quantity" > v_sold THEN
        RAISE EXCEPTION
            'Return exceeds remaining invoice entitlement';
    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_wholesale_return_line_guard
BEFORE INSERT
ON "WholesaleReturnRequestLine"
FOR EACH ROW
EXECUTE FUNCTION r12_validate_wholesale_return_line();

CREATE FUNCTION r12_validate_wholesale_return_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_requester UUID;
BEGIN

    SELECT "requestedById"
    INTO STRICT v_requester
    FROM "WholesaleReturnRequest"
    WHERE "id" = NEW."returnId"
    FOR UPDATE;

    IF v_requester = NEW."decidedById" THEN
        RAISE EXCEPTION
            'Independent return approval required';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM "WholesaleReturnRequestLine"
        WHERE "returnId" = NEW."returnId"
    ) THEN
        RAISE EXCEPTION
            'Return request has no lines';
    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_wholesale_return_decision_guard
BEFORE INSERT
ON "WholesaleReturnDecision"
FOR EACH ROW
EXECUTE FUNCTION
    r12_validate_wholesale_return_decision();

CREATE FUNCTION r12_assert_wholesale_return_has_lines()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF NOT EXISTS (
        SELECT 1
        FROM "WholesaleReturnRequestLine"
        WHERE "returnId" = NEW."id"
    ) THEN
        RAISE EXCEPTION
            'Wholesale return requires at least one line';
    END IF;

    RETURN NULL;

END;
$$;

CREATE CONSTRAINT TRIGGER r12_wholesale_return_lines_required
AFTER INSERT
ON "WholesaleReturnRequest"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION
    r12_assert_wholesale_return_has_lines();

CREATE VIEW "WholesaleReturnEntitlement" AS

SELECT
    l."id" AS "invoiceLineId",
    l."invoiceId",
    l."quantity" AS "soldQuantity",
    l."unitPrice" AS "originalUnitPrice",

    COALESCE(r."reservedQuantity",0)
        AS "reservedReturnQuantity",

    COALESCE(r."approvedQuantity",0)
        AS "approvedReturnQuantity",

    l."quantity" -
        COALESCE(r."reservedQuantity",0)
        AS "remainingQuantity"

FROM "WholesaleInvoiceLine" l

LEFT JOIN LATERAL (

    SELECT

        SUM(rl."quantity") FILTER (
            WHERE COALESCE(d."decision",'PENDING')
                <> 'REJECTED'
        ) AS "reservedQuantity",

        SUM(rl."quantity") FILTER (
            WHERE d."decision" = 'APPROVED'
        ) AS "approvedQuantity"

    FROM "WholesaleReturnRequestLine" rl

    LEFT JOIN "WholesaleReturnDecision" d
        ON d."returnId" = rl."returnId"

    WHERE rl."invoiceLineId" = l."id"

) r ON TRUE;

CREATE VIEW "WholesaleReturnRegister" AS

SELECT
    r."id",
    r."requestId",
    r."returnNumber",
    r."invoiceId",
    i."invoiceNumber",
    i."customerId",
    o."warehouseId",
    r."requestedById",
    r."reason",
    r."documentReference",
    r."createdAt",

    COALESCE(d."decision",'PENDING')
        AS "status",

    d."decidedById",
    d."reason" AS "decisionReason",
    d."createdAt" AS "decidedAt",

    COALESCE(t."quantity",0)
        AS "requestedQuantity",

    COALESCE(t."value",0)
        AS "requestedCredit"

FROM "WholesaleReturnRequest" r

JOIN "WholesaleInvoice" i
    ON i."id" = r."invoiceId"

JOIN "WholesaleOrder" o
    ON o."id" = i."orderId"

LEFT JOIN "WholesaleReturnDecision" d
    ON d."returnId" = r."id"

LEFT JOIN LATERAL (

    SELECT
        SUM(l."quantity") AS "quantity",
        SUM(l."requestedCredit") AS "value"
    FROM "WholesaleReturnRequestLine" l
    WHERE l."returnId" = r."id"

) t ON TRUE;

COMMIT;
