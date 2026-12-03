-- R11-D2B manual discount financial integrity.
-- Additive migration only.

CREATE TABLE "PosManualDiscountApproval" (
    "id" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "shiftId" UUID NOT NULL,
    "localSaleId" UUID NOT NULL,
    "cashierId" UUID NOT NULL,
    "approvedById" UUID NOT NULL,
    "cartHash" TEXT NOT NULL,
    "discountKind" TEXT NOT NULL,
    "discountValue" DECIMAL(12,2) NOT NULL,
    "baseAmount" DECIMAL(12,2) NOT NULL,
    "approvedAmount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "consumedSaleId" UUID,

    CONSTRAINT "PosManualDiscountApproval_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "r11_discount_approval_independent"
        CHECK ("cashierId" <> "approvedById"),

    CONSTRAINT "r11_discount_approval_kind"
        CHECK ("discountKind" IN ('PERCENT','FIXED')),

    CONSTRAINT "r11_discount_approval_amount"
        CHECK (
            "baseAmount" > 0
            AND "approvedAmount" > 0
            AND "approvedAmount" <= "baseAmount"
            AND "discountValue" > 0
            AND (
                "discountKind" <> 'PERCENT'
                OR "discountValue" <= 100
            )
        ),

    CONSTRAINT "r11_discount_approval_reason"
        CHECK (
            length(btrim("reason")) BETWEEN 3 AND 500
        ),

    CONSTRAINT "r11_discount_approval_expiry"
        CHECK ("expiresAt" > "createdAt"),

    CONSTRAINT "r11_discount_approval_consumption"
        CHECK (
            ("consumedAt" IS NULL AND "consumedSaleId" IS NULL)
            OR
            (
                "consumedAt" IS NOT NULL
                AND "consumedSaleId" IS NOT NULL
                AND "consumedAt" >= "createdAt"
                AND "consumedAt" <= "expiresAt"
            )
        )
);

CREATE UNIQUE INDEX "PosManualDiscountApproval_consumedSaleId_key"
    ON "PosManualDiscountApproval"("consumedSaleId");

CREATE INDEX "PosManualDiscountApproval_deviceId_localSaleId_idx"
    ON "PosManualDiscountApproval"("deviceId","localSaleId");

CREATE INDEX "PosManualDiscountApproval_locationId_createdAt_idx"
    ON "PosManualDiscountApproval"("locationId","createdAt");

CREATE INDEX "PosManualDiscountApproval_approvedById_createdAt_idx"
    ON "PosManualDiscountApproval"("approvedById","createdAt");

CREATE INDEX "PosManualDiscountApproval_expiresAt_consumedAt_idx"
    ON "PosManualDiscountApproval"("expiresAt","consumedAt");

CREATE TABLE "PosManualDiscountAllocation" (
    "id" UUID NOT NULL,
    "saleId" UUID NOT NULL,
    "saleLineId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "cashierId" UUID NOT NULL,
    "approvalId" UUID,
    "quantity" INTEGER NOT NULL,
    "discountKind" TEXT NOT NULL,
    "discountValue" DECIMAL(12,2) NOT NULL,
    "grossAmount" DECIMAL(12,2) NOT NULL,
    "clearanceAmount" DECIMAL(12,2) NOT NULL,
    "manualDiscountAmount" DECIMAL(12,2) NOT NULL,
    "netAmount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosManualDiscountAllocation_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "r11_discount_allocation_kind"
        CHECK ("discountKind" IN ('PERCENT','FIXED')),

    CONSTRAINT "r11_discount_allocation_quantity"
        CHECK ("quantity" > 0),

    CONSTRAINT "r11_discount_allocation_amounts"
        CHECK (
            "grossAmount" >= 0
            AND "clearanceAmount" >= 0
            AND "manualDiscountAmount" >= 0
            AND "netAmount" >= 0
            AND "discountValue" > 0
            AND (
                "discountKind" <> 'PERCENT'
                OR "discountValue" <= 100
            )
            AND "grossAmount" =
                "clearanceAmount" +
                "manualDiscountAmount" +
                "netAmount"
        ),

    CONSTRAINT "r11_discount_allocation_reason"
        CHECK (
            length(btrim("reason")) BETWEEN 3 AND 500
        )
);

CREATE UNIQUE INDEX "PosManualDiscountAllocation_saleLineId_key"
    ON "PosManualDiscountAllocation"("saleLineId");

CREATE INDEX "PosManualDiscountAllocation_saleId_idx"
    ON "PosManualDiscountAllocation"("saleId");

CREATE INDEX "PosManualDiscountAllocation_approvalId_idx"
    ON "PosManualDiscountAllocation"("approvalId");

CREATE INDEX "PosManualDiscountAllocation_locationId_createdAt_idx"
    ON "PosManualDiscountAllocation"("locationId","createdAt");

CREATE INDEX "PosManualDiscountAllocation_cashierId_createdAt_idx"
    ON "PosManualDiscountAllocation"("cashierId","createdAt");

-- Referential integrity.

ALTER TABLE "PosManualDiscountApproval"
    ADD CONSTRAINT "r11_approval_location_fk"
    FOREIGN KEY ("locationId") REFERENCES "Location"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountApproval"
    ADD CONSTRAINT "r11_approval_device_fk"
    FOREIGN KEY ("deviceId") REFERENCES "PosDevice"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountApproval"
    ADD CONSTRAINT "r11_approval_shift_fk"
    FOREIGN KEY ("shiftId") REFERENCES "PosShift"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountApproval"
    ADD CONSTRAINT "r11_approval_cashier_fk"
    FOREIGN KEY ("cashierId") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountApproval"
    ADD CONSTRAINT "r11_approval_manager_fk"
    FOREIGN KEY ("approvedById") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountApproval"
    ADD CONSTRAINT "r11_approval_sale_fk"
    FOREIGN KEY ("consumedSaleId") REFERENCES "PosSale"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountAllocation"
    ADD CONSTRAINT "r11_allocation_sale_fk"
    FOREIGN KEY ("saleId") REFERENCES "PosSale"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountAllocation"
    ADD CONSTRAINT "r11_allocation_line_fk"
    FOREIGN KEY ("saleLineId") REFERENCES "PosSaleLine"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountAllocation"
    ADD CONSTRAINT "r11_allocation_variant_fk"
    FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountAllocation"
    ADD CONSTRAINT "r11_allocation_location_fk"
    FOREIGN KEY ("locationId") REFERENCES "Location"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountAllocation"
    ADD CONSTRAINT "r11_allocation_cashier_fk"
    FOREIGN KEY ("cashierId") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "PosManualDiscountAllocation"
    ADD CONSTRAINT "r11_allocation_approval_fk"
    FOREIGN KEY ("approvalId") REFERENCES "PosManualDiscountApproval"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Financial allocations are immutable.

CREATE FUNCTION r11_protect_manual_discount_allocation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'Accepted manual discount allocations are immutable';
END;
$$;

CREATE TRIGGER r11_manual_discount_allocation_immutable
BEFORE UPDATE OR DELETE ON "PosManualDiscountAllocation"
FOR EACH ROW
EXECUTE FUNCTION r11_protect_manual_discount_allocation();

-- Approval details cannot be rewritten.
-- Only a single valid consumption transition is permitted.

CREATE FUNCTION r11_protect_manual_discount_approval()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION
            'Manual discount approval history cannot be deleted';
    END IF;

    IF OLD."consumedAt" IS NOT NULL THEN
        RAISE EXCEPTION
            'Manual discount approval has already been consumed';
    END IF;

    IF (
        to_jsonb(NEW) - 'consumedAt' - 'consumedSaleId'
    ) IS DISTINCT FROM (
        to_jsonb(OLD) - 'consumedAt' - 'consumedSaleId'
    ) THEN
        RAISE EXCEPTION
            'Manual discount approval details are immutable';
    END IF;

    IF NEW."consumedAt" IS NULL
       OR NEW."consumedSaleId" IS NULL
       OR clock_timestamp() > OLD."expiresAt" THEN
        RAISE EXCEPTION
            'Invalid or expired discount approval consumption';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM "PosSale" s
        WHERE s."id" = NEW."consumedSaleId"
          AND s."deviceId" = OLD."deviceId"
          AND s."shiftId" = OLD."shiftId"
          AND s."locationId" = OLD."locationId"
          AND s."cashierId" = OLD."cashierId"
          AND s."localSaleId" = OLD."localSaleId"::text
          AND s."status" = 'ACCEPTED'
    ) THEN
        RAISE EXCEPTION
            'Approval does not match accepted sale identity';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r11_manual_discount_approval_immutable
BEFORE UPDATE OR DELETE ON "PosManualDiscountApproval"
FOR EACH ROW
EXECUTE FUNCTION r11_protect_manual_discount_approval();