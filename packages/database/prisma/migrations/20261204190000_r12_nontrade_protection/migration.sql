-- R12: authoritative non-trade inventory protection.
-- No existing business records are modified.

CREATE FUNCTION r12_assert_trade_variant(
    p_variant uuid
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
    item_class text;
BEGIN
    SELECT p."enterpriseItemClass"::text
    INTO item_class
    FROM "ProductVariant" v
    JOIN "Product" p
      ON p."id" = v."productId"
    WHERE v."id" = p_variant
    FOR SHARE OF p;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'R12: product variant does not exist'
            USING ERRCODE = '23514';
    END IF;

    IF item_class NOT IN ('FOOTWEAR','ACCESSORY') THEN
        RAISE EXCEPTION
            'R12: non-trade product is not eligible for sale or retail reservation'
            USING ERRCODE = '23514';
    END IF;
END;
$$;

CREATE FUNCTION r12_guard_trade_sale()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."type"::text = 'SALE' THEN
        PERFORM r12_assert_trade_variant(
            NEW."variantId"
        );
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_trade_sale_guard
BEFORE INSERT ON "StockMovement"
FOR EACH ROW
EXECUTE FUNCTION r12_guard_trade_sale();

CREATE FUNCTION r12_guard_trade_reservation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."status"::text = 'ACTIVE'
       AND NEW."purpose"::text = 'ONLINE_ORDER'
    THEN
        PERFORM r12_assert_trade_variant(
            NEW."variantId"
        );
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_trade_reservation_guard
BEFORE INSERT OR UPDATE ON "StockReservation"
FOR EACH ROW
EXECUTE FUNCTION r12_guard_trade_reservation();

CREATE FUNCTION r12_guard_trade_balance()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN

        IF NEW."reservedOnline" > 0
           OR NEW."reservedOffline" > 0
        THEN
            PERFORM r12_assert_trade_variant(
                NEW."variantId"
            );
        END IF;

    ELSE

        IF NEW."reservedOnline" > OLD."reservedOnline"
           OR NEW."reservedOffline" > OLD."reservedOffline"
        THEN
            PERFORM r12_assert_trade_variant(
                NEW."variantId"
            );
        END IF;

    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_trade_balance_guard
BEFORE INSERT OR UPDATE ON "StockBalance"
FOR EACH ROW
EXECUTE FUNCTION r12_guard_trade_balance();

CREATE FUNCTION r12_guard_wholesale_classification()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."channel"::text = 'WHOLESALE'
       AND NEW."allocated" > 0
    THEN
        PERFORM r12_assert_trade_variant(
            NEW."variantId"
        );
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_wholesale_classification_guard
BEFORE INSERT OR UPDATE ON "EnterpriseChannelStock"
FOR EACH ROW
EXECUTE FUNCTION r12_guard_wholesale_classification();