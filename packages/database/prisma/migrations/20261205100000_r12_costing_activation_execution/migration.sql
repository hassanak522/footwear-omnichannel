BEGIN;

-- ===========================================================
-- AUTHORIZED GLOBAL CONTROL TRANSITION
-- ===========================================================

CREATE OR REPLACE FUNCTION r12_inventory_cost_activation_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    activation "InventoryCostActivation"%ROWTYPE;
BEGIN

    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION
            'Inventory costing control cannot be deleted';
    END IF;

    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."method" IS DISTINCT FROM OLD."method"
    THEN
        RAISE EXCEPTION
            'Inventory costing control identity is immutable';
    END IF;

    IF OLD."enabled" THEN

        IF NOT NEW."enabled"
           OR NEW."activatedAt"
              IS DISTINCT FROM OLD."activatedAt"
           OR NEW."activatedBy"
              IS DISTINCT FROM OLD."activatedBy"
        THEN
            RAISE EXCEPTION
                'Activated inventory costing cannot be disabled or rewritten';
        END IF;

        RETURN NEW;

    END IF;

    IF NOT NEW."enabled" THEN

        IF NEW."activatedAt" IS NOT NULL
           OR NEW."activatedBy" IS NOT NULL
        THEN
            RAISE EXCEPTION
                'Disabled costing cannot have activation evidence';
        END IF;

        RETURN NEW;

    END IF;

    SELECT *
    INTO STRICT activation
    FROM "InventoryCostActivation"
    WHERE "status" = 'ACTIVATED';

    IF activation."approvedBy"
          IS DISTINCT FROM NEW."activatedBy"
       OR activation."activatedAt"
          IS DISTINCT FROM NEW."activatedAt"
       OR activation."requestedBy"
          = activation."approvedBy"
    THEN

        RAISE EXCEPTION
            'Global costing activation lacks matching independent authorization';

    END IF;

    PERFORM r12_assert_complete_opening_costing();

    RETURN NEW;

END;
$$;

-- ===========================================================
-- RECIPROCAL ACTIVATION EVIDENCE
-- ===========================================================

CREATE FUNCTION r12_assert_activation_evidence()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    control "InventoryCostControl"%ROWTYPE;
    activation "InventoryCostActivation"%ROWTYPE;
BEGIN

    SELECT *
    INTO STRICT control
    FROM "InventoryCostControl"
    WHERE "id" = 'GLOBAL';

    SELECT *
    INTO activation
    FROM "InventoryCostActivation"
    WHERE "status" = 'ACTIVATED';

    IF control."enabled" THEN

        IF activation."id" IS NULL
           OR activation."approvedBy"
              IS DISTINCT FROM control."activatedBy"
           OR activation."activatedAt"
              IS DISTINCT FROM control."activatedAt"
        THEN
            RAISE EXCEPTION
                'Activated costing lacks reciprocal authorization evidence';
        END IF;

    ELSIF activation."id" IS NOT NULL THEN

        RAISE EXCEPTION
            'Activation authorization cannot complete while costing is disabled';

    END IF;

    RETURN NULL;

END;
$$;

CREATE CONSTRAINT TRIGGER r12_activation_evidence_control
AFTER INSERT OR UPDATE
ON "InventoryCostControl"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_assert_activation_evidence();

CREATE CONSTRAINT TRIGGER r12_activation_evidence_register
AFTER INSERT OR UPDATE
ON "InventoryCostActivation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r12_assert_activation_evidence();

CREATE TRIGGER r12_cost_control_delete_guard
BEFORE DELETE
ON "InventoryCostControl"
FOR EACH ROW
EXECUTE FUNCTION r12_inventory_cost_activation_guard();

-- ===========================================================
-- DATABASE ACTOR AUTHORIZATION
-- ===========================================================

CREATE FUNCTION r12_assert_cost_activation_actor(
    p_actor UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF NOT EXISTS (

        SELECT 1
        FROM "User" u
        JOIN "UserRole" ur
          ON ur."userId" = u."id"
        JOIN "Role" r
          ON r."id" = ur."roleId"
        WHERE u."id" = p_actor
          AND u."status"::TEXT = 'ACTIVE'
          AND r."code" = 'SUPER_ADMIN'

    ) THEN

        RAISE EXCEPTION
            'Active headquarters administrator required';

    END IF;

END;
$$;

-- ===========================================================
-- COMPLETE ATOMIC ACTIVATION
-- ===========================================================

CREATE FUNCTION r12_execute_costing_activation(
    p_activation UUID,
    p_actor UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    a "InventoryCostActivation"%ROWTYPE;
    prepared JSONB;
    activation_time TIMESTAMP(3);
BEGIN

    LOCK TABLE
        "StockBalance",
        "StockMovement",
        "StockTransfer",
        "StockTransferItem",
        "PosOfflineAuthorization",
        "InventoryValuationAuthorization",
        "InventoryCostBalance",
        "InventoryCostEvent",
        "InventoryCostActivation",
        "InventoryCostControl"
    IN SHARE ROW EXCLUSIVE MODE;

    PERFORM r12_assert_cost_activation_actor(p_actor);

    SELECT *
    INTO STRICT a
    FROM "InventoryCostActivation"
    WHERE "id" = p_activation
    FOR UPDATE;

    IF a."requestedBy" = p_actor THEN

        RAISE EXCEPTION
            'Independent activation approval required';

    END IF;

    IF a."status" = 'ACTIVATED' THEN

        IF a."approvedBy" <> p_actor THEN
            RAISE EXCEPTION
                'Activation already completed by another administrator';
        END IF;

        RETURN jsonb_build_object(
            'activationId',a."id",
            'status',a."status",
            'activatedAt',a."activatedAt",
            'openingRows',a."openingRows",
            'openingQuantity',a."openingQuantity"::TEXT,
            'openingValue',a."openingValue"::TEXT,
            'replayed',TRUE
        );

    END IF;

    IF a."status" <> 'PENDING' THEN

        RAISE EXCEPTION
            'Activation request is not pending';

    END IF;

    PERFORM r12_assert_cost_activation_actor(
        a."requestedBy"
    );

    prepared :=
        r12_prepare_atomic_costing_cutover(
            p_activation,
            p_actor
        );

    PERFORM r12_assert_complete_opening_costing();

    activation_time := clock_timestamp();

    UPDATE "InventoryCostActivation"
    SET
        "status" = 'ACTIVATED',
        "approvedBy" = p_actor,
        "approvedAt" = activation_time,
        "activatedAt" = activation_time,
        "openingRows" =
            (prepared->>'openingRows')::INTEGER,
        "openingQuantity" =
            (prepared->>'openingQuantity')::BIGINT,
        "openingValue" =
            (prepared->>'openingValue')::NUMERIC
    WHERE "id" = p_activation
      AND "status" = 'PENDING';

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Activation authorization changed unexpectedly';

    END IF;

    UPDATE "InventoryCostControl"
    SET
        "enabled" = TRUE,
        "activatedBy" = p_actor,
        "activatedAt" = activation_time,
        "updatedAt" = activation_time
    WHERE "id" = 'GLOBAL'
      AND "enabled" = FALSE;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Global costing control changed unexpectedly';

    END IF;

    RETURN prepared || jsonb_build_object(
        'status','ACTIVATED',
        'activatedAt',activation_time,
        'replayed',FALSE
    );

END;
$$;

COMMIT;
