BEGIN;

CREATE TABLE "WholesaleReplacement" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "requestId" UUID NOT NULL UNIQUE,

    "replacementNumber" TEXT NOT NULL UNIQUE,

    "returnId" UUID NOT NULL UNIQUE
        REFERENCES "WholesaleReturnRequest"("id")
        ON DELETE RESTRICT,

    "creditNoteId" UUID NOT NULL UNIQUE
        REFERENCES "WholesaleCreditNote"("id")
        ON DELETE RESTRICT,

    "replacementOrderId" UUID NOT NULL UNIQUE
        REFERENCES "WholesaleOrder"("id")
        ON DELETE RESTRICT,

    "createdById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "reason" TEXT NOT NULL,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK (
        length(trim("reason"))
        BETWEEN 5 AND 500
    )

);

CREATE TRIGGER r12_wholesale_replacement_immutable

BEFORE UPDATE OR DELETE
ON "WholesaleReplacement"

FOR EACH ROW

EXECUTE FUNCTION
    r12_wholesale_return_immutable();

CREATE FUNCTION r12_validate_wholesale_replacement()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_original RECORD;
    v_replacement RECORD;
BEGIN

    SELECT

        r."invoiceId",
        c."id" AS "creditNoteId",
        i."orderId",
        i."customerId",
        o."warehouseId"

    INTO STRICT v_original

    FROM "WholesaleReturnRequest" r

    JOIN "WholesaleCreditNote" c
        ON c."returnId" = r."id"

    JOIN "WholesaleInvoice" i
        ON i."id" = r."invoiceId"

    JOIN "WholesaleOrder" o
        ON o."id" = i."orderId"

    WHERE r."id" = NEW."returnId"

    FOR UPDATE OF r;

    IF NEW."creditNoteId" <>
       v_original."creditNoteId" THEN

        RAISE EXCEPTION
            'Replacement credit evidence mismatch';

    END IF;

    SELECT *

    INTO STRICT v_replacement

    FROM "WholesaleOrder"

    WHERE "id" = NEW."replacementOrderId"

    FOR UPDATE;

    IF NEW."replacementOrderId" =
       v_original."orderId" THEN

        RAISE EXCEPTION
            'Original order cannot be its own replacement';

    END IF;

    IF v_replacement."customerId" <>
       v_original."customerId"

       OR v_replacement."warehouseId" <>
          v_original."warehouseId" THEN

        RAISE EXCEPTION
            'Replacement customer or warehouse mismatch';

    END IF;

    IF v_replacement."status"::TEXT
       NOT IN ('DRAFT','QUOTATION') THEN

        RAISE EXCEPTION
            'Replacement must be linked before confirmation';

    END IF;

    PERFORM r12_assert_inventory_cost_period_open(
        v_original."warehouseId",
        NEW."createdAt"
    );

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_wholesale_replacement_guard

BEFORE INSERT
ON "WholesaleReplacement"

FOR EACH ROW

EXECUTE FUNCTION
    r12_validate_wholesale_replacement();

CREATE VIEW "WholesaleReplacementRegister" AS

SELECT

    x.*,

    r."returnNumber",

    c."creditNoteNumber",

    c."amount" AS "originalCreditAmount",

    i."invoiceNumber" AS "originalInvoiceNumber",

    i."customerId",

    o."warehouseId",

    o."status" AS "replacementOrderStatus",

    FALSE AS "additionalCreditIssued",

    FALSE AS "freeStockAuthorized"

FROM "WholesaleReplacement" x

JOIN "WholesaleReturnRequest" r
    ON r."id" = x."returnId"

JOIN "WholesaleCreditNote" c
    ON c."id" = x."creditNoteId"

JOIN "WholesaleInvoice" i
    ON i."id" = r."invoiceId"

JOIN "WholesaleOrder" o
    ON o."id" = x."replacementOrderId";

COMMIT;
