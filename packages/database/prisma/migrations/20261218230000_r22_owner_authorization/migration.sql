BEGIN;

-- An explicit, immutable owner decision. No financial settings are activated here.
CREATE TABLE "R22OwnerAuthorization" (
    "scope" TEXT NOT NULL CHECK ("scope" IN (
        'OPENING_APPROVED','OPENING_REJECTED','ACTIVATION_ACTIVATED','ACTIVATION_REJECTED'
    )),
    "recordId" UUID NOT NULL,
    "actorId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
    "reason" TEXT NOT NULL CHECK (length(btrim("reason")) BETWEEN 10 AND 500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("scope","recordId")
);

CREATE FUNCTION r22_owner_evidence(p_scope TEXT,p_record UUID,p_actor UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM "R22OwnerAuthorization"
        WHERE "scope"=p_scope AND "recordId"=p_record AND "actorId"=p_actor
    )
$$;

CREATE FUNCTION r22_owner_valid_insert()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'Owner authorization evidence is immutable';
    END IF;
    IF (SELECT count(DISTINCT u.id) FROM "User" u
        JOIN "UserRole" ur ON ur."userId"=u.id
        JOIN "Role" r ON r.id=ur."roleId"
        WHERE u.status::text='ACTIVE' AND r.code='SUPER_ADMIN') <> 1
       OR NOT EXISTS (
        SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId"=u.id
        JOIN "Role" r ON r.id=ur."roleId"
        WHERE u.id=NEW."actorId" AND u.status::text='ACTIVE' AND r.code='SUPER_ADMIN'
       )
    THEN
        RAISE EXCEPTION 'Sole active Super Admin required';
    END IF;
    IF NEW."scope" IN ('OPENING_APPROVED','OPENING_REJECTED') THEN
        IF NOT EXISTS (SELECT 1 FROM "InventoryValuationAuthorization"
            WHERE id=NEW."recordId" AND "requestedBy"=NEW."actorId"
            AND purpose='OPENING' AND status='PENDING') THEN
            RAISE EXCEPTION 'Current owner opening request required';
        END IF;
    ELSE
        IF NOT EXISTS (SELECT 1 FROM "InventoryCostActivation"
            WHERE id=NEW."recordId" AND "requestedBy"=NEW."actorId" AND status='PENDING') THEN
            RAISE EXCEPTION 'Current owner activation request required';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER r22_owner_evidence_immutable
BEFORE INSERT OR UPDATE OR DELETE ON "R22OwnerAuthorization"
FOR EACH ROW EXECUTE FUNCTION r22_owner_valid_insert();

-- Preserve all existing state, quantity and ledger checks. Replace only
-- the two original requester/approver inequality checks.
DO $$
DECLARE t TEXT; c TEXT; n INT;
BEGIN
    FOREACH t IN ARRAY ARRAY['InventoryValuationAuthorization','InventoryCostActivation'] LOOP
        SELECT count(*),min(conname::text) INTO n,c FROM pg_constraint
        WHERE conrelid=to_regclass(format('%I',t)) AND contype='c'
          AND pg_get_constraintdef(oid) LIKE '%"approvedBy" <> "requestedBy"%';
        IF n<>1 THEN
            RAISE EXCEPTION 'Unexpected independent approval constraint inventory for %: %',t,n;
        END IF;
        EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I',t,c);
    END LOOP;
END;
$$;

ALTER TABLE "InventoryValuationAuthorization"
ADD CONSTRAINT r22_opening_owner_boundary CHECK (
    "approvedBy" IS NULL OR "approvedBy"<>"requestedBy" OR
    ("purpose"='OPENING' AND "status" IN ('APPROVED','REJECTED','CONSUMED'))
);
ALTER TABLE "InventoryCostActivation"
ADD CONSTRAINT r22_activation_owner_boundary CHECK (
    "approvedBy" IS NULL OR "approvedBy"<>"requestedBy" OR
    "status" IN ('ACTIVATED','REJECTED')
);

CREATE FUNCTION r22_require_owner_evidence()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE scope TEXT;
BEGIN
    IF NEW."approvedBy" IS NULL OR NEW."approvedBy"<>NEW."requestedBy" THEN
        RETURN NEW;
    END IF;
    IF TG_TABLE_NAME='InventoryValuationAuthorization' THEN
        IF NEW."purpose"<>'OPENING' THEN
            RAISE EXCEPTION 'Stock adjustments require independent approval';
        END IF;
        scope:=CASE WHEN NEW."status"='REJECTED' THEN 'OPENING_REJECTED' ELSE 'OPENING_APPROVED' END;
    ELSE
        scope:=CASE WHEN NEW."status"='REJECTED' THEN 'ACTIVATION_REJECTED' ELSE 'ACTIVATION_ACTIVATED' END;
    END IF;
    IF NOT r22_owner_evidence(scope,NEW.id,NEW."approvedBy") THEN
        RAISE EXCEPTION 'Matching immutable owner authorization evidence required';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER r22_opening_owner_evidence
BEFORE INSERT OR UPDATE ON "InventoryValuationAuthorization"
FOR EACH ROW EXECUTE FUNCTION r22_require_owner_evidence();
CREATE TRIGGER r22_activation_owner_evidence
BEFORE INSERT OR UPDATE ON "InventoryCostActivation"
FOR EACH ROW EXECUTE FUNCTION r22_require_owner_evidence();

-- Modify the installed function bodies, not historical migrations.
-- Exact single-match checks ensure unrelated safeguards cannot be replaced.
DO $patch$
DECLARE f TEXT; original TEXT; replacement TEXT; signature TEXT; match_count INTEGER;
BEGIN
    original:='IF a."requestedBy" = p_actor THEN';
    replacement:='IF a."requestedBy" = p_actor AND NOT r22_owner_evidence(''ACTIVATION_ACTIVATED'',a.id,p_actor) THEN';
    FOREACH signature IN ARRAY ARRAY[
        'r12_prepare_atomic_costing_cutover(uuid,uuid)',
        'r12_execute_costing_activation(uuid,uuid)'
    ] LOOP
        f:=pg_get_functiondef(to_regprocedure(signature));
        IF f IS NULL OR length(f)-length(replace(f,original,''))<>length(original) THEN
            RAISE EXCEPTION 'Unexpected activation function definition: %',signature;
        END IF;
        EXECUTE replace(f,original,replacement);
    END LOOP;

    f:=pg_get_functiondef(to_regprocedure('r12_inventory_cost_activation_guard()'));

    SELECT count(*), min(m[1])
    INTO match_count, original
    FROM regexp_matches(
        f,
        $rx$(activation[[:space:]]*[.][[:space:]]*"requestedBy"[[:space:]]*(=|IS[[:space:]]+NOT[[:space:]]+DISTINCT[[:space:]]+FROM)[[:space:]]*activation[[:space:]]*[.][[:space:]]*"approvedBy"|activation[[:space:]]*[.][[:space:]]*"approvedBy"[[:space:]]*(=|IS[[:space:]]+NOT[[:space:]]+DISTINCT[[:space:]]+FROM)[[:space:]]*activation[[:space:]]*[.][[:space:]]*"requestedBy")$rx$,
        'g'
    ) AS x(m);

    IF f IS NULL OR match_count <> 1 OR original IS NULL THEN
        RAISE EXCEPTION 'Unexpected costing control guard comparison count: %', match_count;
    END IF;

    replacement := '(' || original ||
        $tail$ AND NOT r22_owner_evidence('ACTIVATION_ACTIVATED',activation.id,activation."approvedBy"))$tail$;

    EXECUTE replace(f,original,replacement);
END;
$patch$;

-- Accounting evidence recognizes the actual approval mode. The independent
-- journal authorization and posting controls are intentionally not changed.
DO $patch$
DECLARE f TEXT; original TEXT; replacement TEXT; match_count INTEGER;
BEGIN
    f:=pg_get_viewdef(to_regclass('"R12AccountingValuationEvidence"'),false);

    SELECT count(*), min(m[1])
    INTO match_count, original
    FROM regexp_matches(
        f,
        $rx$(a[[:space:]]*[.][[:space:]]*"approvedBy"[[:space:]]*=[[:space:]]*a[[:space:]]*[.][[:space:]]*"requestedBy"|a[[:space:]]*[.][[:space:]]*"requestedBy"[[:space:]]*=[[:space:]]*a[[:space:]]*[.][[:space:]]*"approvedBy")$rx$,
        'g'
    ) AS x(m);

    IF f IS NULL OR match_count <> 1 OR original IS NULL THEN
        RAISE EXCEPTION 'Unexpected valuation evidence comparison count: %', match_count;
    END IF;

    replacement := '(' || original ||
        $tail$ AND NOT (a."purpose" = 'OPENING' AND r22_owner_evidence('OPENING_APPROVED',a.id,a."approvedBy")))$tail$;

    EXECUTE 'CREATE OR REPLACE VIEW "R12AccountingValuationEvidence" AS ' ||
        replace(f,original,replacement);
END;
$patch$;

COMMIT;
