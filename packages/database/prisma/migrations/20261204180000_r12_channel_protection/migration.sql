-- R12: protect independently allocated wholesale inventory.
-- Existing unallocated stock remains retail-eligible.
-- No physical inventory is modified by this migration.

CREATE FUNCTION r12_assert_channel_capacity(
 p_location uuid,
 p_variant uuid
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
 b RECORD;
 protected_qty bigint;
BEGIN

 SELECT
  "onHand",
  "reservedOnline",
  "reservedReplenish",
  "reservedOffline",
  "quarantined",
  "safetyBuffer"
 INTO b
 FROM "StockBalance"
 WHERE "locationId"=p_location
 AND "variantId"=p_variant
 FOR UPDATE;

 SELECT COALESCE(SUM("allocated"),0)
 INTO protected_qty
 FROM "EnterpriseChannelStock"
 WHERE "locationId"=p_location
 AND "variantId"=p_variant
 AND "channel" IN ('WHOLESALE','NON_TRADE');

 IF protected_qty=0 THEN
  RETURN;
 END IF;

 IF b."onHand" IS NULL THEN
  RAISE EXCEPTION
   'R12: protected allocation requires a physical stock balance';
 END IF;

 IF protected_qty >
  b."onHand"::bigint
  - b."reservedOnline"
  - b."reservedReplenish"
  - b."reservedOffline"
  - b."quarantined"
  - b."safetyBuffer"
 THEN
  RAISE EXCEPTION
   'R12: physical stock cannot consume protected channel inventory';
 END IF;

END;
$$;

CREATE FUNCTION r12_channel_capacity_trigger()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN

 IF TG_OP='DELETE' THEN

  PERFORM r12_assert_channel_capacity(
   OLD."locationId",
   OLD."variantId"
  );

  RETURN OLD;

 END IF;

 IF TG_OP='UPDATE' THEN

  IF OLD."locationId" IS DISTINCT FROM NEW."locationId"
   OR OLD."variantId" IS DISTINCT FROM NEW."variantId"
  THEN

   PERFORM r12_assert_channel_capacity(
    OLD."locationId",
    OLD."variantId"
   );

  END IF;

 END IF;

 PERFORM r12_assert_channel_capacity(
  NEW."locationId",
  NEW."variantId"
 );

 RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER r12_physical_channel_capacity
AFTER INSERT OR UPDATE OR DELETE ON "StockBalance"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_channel_capacity_trigger();

CREATE CONSTRAINT TRIGGER r12_owned_channel_capacity
AFTER INSERT OR UPDATE OR DELETE ON "EnterpriseChannelStock"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_channel_capacity_trigger();

CREATE FUNCTION r12_lock_channel_balance()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
 v_location uuid;
 v_variant uuid;
BEGIN

 IF TG_OP='DELETE' THEN
  v_location := OLD."locationId";
  v_variant := OLD."variantId";
 ELSE
  v_location := NEW."locationId";
  v_variant := NEW."variantId";
 END IF;

 IF TG_OP='UPDATE' THEN
  IF OLD."locationId" IS DISTINCT FROM NEW."locationId"
   OR OLD."variantId" IS DISTINCT FROM NEW."variantId"
   OR OLD."channel" IS DISTINCT FROM NEW."channel"
  THEN
   RAISE EXCEPTION 'R12: channel identity is immutable';
  END IF;
 END IF;

 PERFORM 1
 FROM "StockBalance"
 WHERE "locationId"=v_location
 AND "variantId"=v_variant
 FOR UPDATE;

 IF NOT FOUND THEN
  RAISE EXCEPTION 'R12: physical balance required';
 END IF;

 IF TG_OP='DELETE' THEN
  RETURN OLD;
 END IF;

 RETURN NEW;

END;
$$;

CREATE TRIGGER r12_channel_balance_lock
BEFORE INSERT OR UPDATE OR DELETE
ON "EnterpriseChannelStock"
FOR EACH ROW
EXECUTE FUNCTION r12_lock_channel_balance();
