BEGIN;

CREATE FUNCTION r12_allocate_wholesale_return_channel()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_line RECORD;
    v_existing UUID;
BEGIN

    IF NEW."referenceType"
       IS DISTINCT FROM 'WHOLESALE_RETURN' THEN

        RETURN NEW;

    END IF;

    SELECT
        l."id",
        l."quantity",
        l."quality",
        h."receivedById",
        h."returnId"
    INTO STRICT v_line

    FROM "WholesaleReturnReceiptLine" l

    JOIN "WholesaleReturnReceipt" h
        ON h."id" = l."receiptId"

    WHERE l."movementId" = NEW."id";

    IF NEW."type"::TEXT <> 'SALE_RETURN'
       OR NEW."quantityDelta" <> v_line."quantity"
       OR NEW."actorId" IS DISTINCT FROM
          v_line."receivedById" THEN

        RAISE EXCEPTION
            'Invalid wholesale return allocation evidence';

    END IF;

    IF v_line."quality" = 'QUARANTINED' THEN

        RETURN NEW;

    END IF;

    IF v_line."quality" <> 'RESALABLE' THEN

        RAISE EXCEPTION
            'Unsupported wholesale return quality';

    END IF;

    PERFORM 1
    FROM "StockBalance"
    WHERE "locationId" = NEW."locationId"
      AND "variantId" = NEW."variantId"
    FOR UPDATE;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Physical stock balance required';

    END IF;

    SELECT "id"
    INTO v_existing
    FROM "EnterpriseChannelMovement"
    WHERE "idempotencyKey" =
        'WHOLESALE_RETURN_CHANNEL:' ||
        v_line."id"::TEXT;

    IF FOUND THEN

        RAISE EXCEPTION
            'Duplicate wholesale return allocation';

    END IF;

    INSERT INTO "EnterpriseChannelStock" (
        "id",
        "locationId",
        "variantId",
        "channel",
        "allocated",
        "reserved",
        "version",
        "createdAt",
        "updatedAt"
    )
    VALUES (
        gen_random_uuid(),
        NEW."locationId",
        NEW."variantId",
        'WHOLESALE',
        v_line."quantity",
        0,
        1,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
    )
    ON CONFLICT (
        "locationId",
        "variantId",
        "channel"
    )
    DO UPDATE SET

        "allocated" =
            "EnterpriseChannelStock"."allocated" +
            EXCLUDED."allocated",

        "version" =
            "EnterpriseChannelStock"."version" + 1,

        "updatedAt" = CURRENT_TIMESTAMP;

    INSERT INTO "EnterpriseChannelMovement" (
        "id",
        "locationId",
        "variantId",
        "channel",
        "type",
        "allocatedDelta",
        "reservedDelta",
        "referenceType",
        "referenceId",
        "idempotencyKey",
        "reason",
        "actorId",
        "createdAt"
    )
    VALUES (
        gen_random_uuid(),
        NEW."locationId",
        NEW."variantId",
        'WHOLESALE',
        'RETURN',
        v_line."quantity",
        0,
        'WHOLESALE_RETURN',
        v_line."returnId"::TEXT,
        'WHOLESALE_RETURN_CHANNEL:' ||
            v_line."id"::TEXT,
        'Resalable wholesale return receipt',
        v_line."receivedById",
        CURRENT_TIMESTAMP
    );

    RETURN NEW;

END;
$$;

CREATE TRIGGER r12_z_wholesale_return_channel
AFTER INSERT
ON "StockMovement"
FOR EACH ROW
EXECUTE FUNCTION
    r12_allocate_wholesale_return_channel();

CREATE FUNCTION r12_assert_wholesale_return_channel()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_count INTEGER;
BEGIN

    SELECT COUNT(*)
    INTO v_count

    FROM "EnterpriseChannelMovement" c

    JOIN "StockMovement" m
        ON m."id" = NEW."movementId"

    WHERE c."idempotencyKey" =
        'WHOLESALE_RETURN_CHANNEL:' ||
        NEW."id"::TEXT

      AND c."locationId" = m."locationId"
      AND c."variantId" = m."variantId"
      AND c."channel" = 'WHOLESALE'
      AND c."type" = 'RETURN'
      AND c."allocatedDelta" = NEW."quantity"
      AND c."reservedDelta" = 0;

    IF NEW."quality" = 'RESALABLE'
       AND v_count <> 1 THEN

        RAISE EXCEPTION
            'Missing wholesale return channel evidence';

    END IF;

    IF NEW."quality" = 'QUARANTINED'
       AND EXISTS (
           SELECT 1
           FROM "EnterpriseChannelMovement"
           WHERE "idempotencyKey" =
               'WHOLESALE_RETURN_CHANNEL:' ||
               NEW."id"::TEXT
       ) THEN

        RAISE EXCEPTION
            'Quarantined return cannot enter wholesale ownership';

    END IF;

    RETURN NULL;

END;
$$;

CREATE CONSTRAINT TRIGGER
r12_wholesale_return_channel_complete

AFTER INSERT
ON "WholesaleReturnReceiptLine"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r12_assert_wholesale_return_channel();

CREATE VIEW "WholesaleInvoiceReturnSummary" AS

SELECT

    r."invoiceId",

    COUNT(*) AS "receivedReturnCount",

    COALESCE(
        SUM(e."postedCredit"),0
    ) AS "postedCredits",

    COALESCE(
        SUM(e."restoredInventoryCost"),0
    ) AS "restoredInventoryCost",

    COALESCE(
        SUM(e."resalableInventoryCost"),0
    ) AS "resalableInventoryCost",

    COALESCE(
        SUM(e."quarantinedInventoryCost"),0
    ) AS "quarantinedInventoryCost",

    COUNT(*) FILTER (
        WHERE e."creditNoteId" IS NULL
    ) AS "unsettledReturnCount"

FROM "WholesaleReturnRequest" r

JOIN "WholesaleReturnFinancialEvidence" e
    ON e."returnId" = r."id"

WHERE e."receiptId" IS NOT NULL

GROUP BY r."invoiceId";

COMMIT;
