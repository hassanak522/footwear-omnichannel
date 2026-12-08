-- CreateEnum
CREATE TYPE "EnterpriseItemClass" AS ENUM ('FOOTWEAR', 'ACCESSORY', 'PACKAGING', 'CONSUMABLE', 'FIXED_ASSET', 'SERVICE');

-- CreateEnum
CREATE TYPE "EnterpriseStockChannel" AS ENUM ('RETAIL', 'WHOLESALE', 'NON_TRADE');

-- CreateEnum
CREATE TYPE "EnterpriseCostCenterType" AS ENUM ('BRANCH', 'WAREHOUSE', 'WHOLESALE', 'HEAD_OFFICE');

-- CreateEnum
CREATE TYPE "EnterpriseAssortmentPolicy" AS ENUM ('FULL_ASSORTMENT', 'FULL_CARTON', 'MINIMUM_BULK', 'INDIVIDUAL_UNIT', 'CUSTOM_APPROVAL');

-- CreateEnum
CREATE TYPE "EnterpriseChannelMovementType" AS ENUM ('INITIAL_ALLOCATION', 'RECEIPT_ALLOCATION', 'CHANNEL_TRANSFER', 'RESERVATION', 'RELEASE', 'DISPATCH', 'RETURN', 'CONSUMPTION', 'ADJUSTMENT');

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "enterpriseItemClass" "EnterpriseItemClass" NOT NULL DEFAULT 'FOOTWEAR';

-- AlterTable
ALTER TABLE "WholesaleCustomer" ADD COLUMN     "assignedRepresentativeId" UUID,
ADD COLUMN     "buyerTierId" UUID,
ADD COLUMN     "creditHold" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "creditHoldReason" TEXT,
ADD COLUMN     "ntn" TEXT,
ADD COLUMN     "registrationNumber" TEXT,
ADD COLUMN     "strn" TEXT;

-- AlterTable
ALTER TABLE "WholesaleOrder" ADD COLUMN     "enterpriseCostCenterId" UUID;

-- CreateTable
CREATE TABLE "EnterpriseUnit" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseUnitConversion" (
    "id" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "unitId" UUID NOT NULL,
    "baseQuantity" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseUnitConversion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseAssortment" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "policy" "EnterpriseAssortmentPolicy" NOT NULL DEFAULT 'FULL_ASSORTMENT',
    "minimumPacks" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EnterpriseAssortment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseAssortmentLine" (
    "id" UUID NOT NULL,
    "assortmentId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "EnterpriseAssortmentLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseWholesaleOrderPack" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "assortmentId" UUID NOT NULL,
    "packQuantity" INTEGER NOT NULL,
    "packSnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EnterpriseWholesaleOrderPack_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseBuyerTier" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseBuyerTier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseBuyerAddress" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "recipientName" TEXT,
    "phone" TEXT,
    "address" TEXT NOT NULL,
    "city" TEXT,
    "postalCode" TEXT,
    "country" TEXT NOT NULL DEFAULT 'Pakistan',
    "billing" BOOLEAN NOT NULL DEFAULT false,
    "shipping" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseBuyerAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseCostCenter" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "EnterpriseCostCenterType" NOT NULL,
    "locationId" UUID,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseCostCenter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseChannelStock" (
    "id" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "channel" "EnterpriseStockChannel" NOT NULL,
    "allocated" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseChannelStock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseChannelMovement" (
    "id" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "channel" "EnterpriseStockChannel" NOT NULL,
    "type" "EnterpriseChannelMovementType" NOT NULL,
    "allocatedDelta" INTEGER NOT NULL DEFAULT 0,
    "reservedDelta" INTEGER NOT NULL DEFAULT 0,
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EnterpriseChannelMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterprisePolicy" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterprisePolicy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseUnit_code_key" ON "EnterpriseUnit"("code");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseUnitConversion_variantId_unitId_key" ON "EnterpriseUnitConversion"("variantId", "unitId");

-- CreateIndex
CREATE INDEX "EnterpriseAssortment_productId_active_idx" ON "EnterpriseAssortment"("productId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseAssortment_code_version_key" ON "EnterpriseAssortment"("code", "version");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseAssortmentLine_assortmentId_variantId_key" ON "EnterpriseAssortmentLine"("assortmentId", "variantId");

-- CreateIndex
CREATE INDEX "EnterpriseWholesaleOrderPack_orderId_idx" ON "EnterpriseWholesaleOrderPack"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseBuyerTier_code_key" ON "EnterpriseBuyerTier"("code");

-- CreateIndex
CREATE INDEX "EnterpriseBuyerAddress_customerId_active_idx" ON "EnterpriseBuyerAddress"("customerId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseCostCenter_code_key" ON "EnterpriseCostCenter"("code");

-- CreateIndex
CREATE INDEX "EnterpriseCostCenter_locationId_active_idx" ON "EnterpriseCostCenter"("locationId", "active");

-- CreateIndex
CREATE INDEX "EnterpriseChannelStock_locationId_channel_idx" ON "EnterpriseChannelStock"("locationId", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseChannelStock_locationId_variantId_channel_key" ON "EnterpriseChannelStock"("locationId", "variantId", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseChannelMovement_idempotencyKey_key" ON "EnterpriseChannelMovement"("idempotencyKey");

-- CreateIndex
CREATE INDEX "EnterpriseChannelMovement_locationId_variantId_channel_crea_idx" ON "EnterpriseChannelMovement"("locationId", "variantId", "channel", "createdAt");

-- CreateIndex
CREATE INDEX "EnterpriseChannelMovement_referenceType_referenceId_idx" ON "EnterpriseChannelMovement"("referenceType", "referenceId");

-- CreateIndex
CREATE UNIQUE INDEX "EnterprisePolicy_code_key" ON "EnterprisePolicy"("code");

-- AddForeignKey
ALTER TABLE "WholesaleCustomer" ADD CONSTRAINT "WholesaleCustomer_buyerTierId_fkey" FOREIGN KEY ("buyerTierId") REFERENCES "EnterpriseBuyerTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleCustomer" ADD CONSTRAINT "WholesaleCustomer_assignedRepresentativeId_fkey" FOREIGN KEY ("assignedRepresentativeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleOrder" ADD CONSTRAINT "WholesaleOrder_enterpriseCostCenterId_fkey" FOREIGN KEY ("enterpriseCostCenterId") REFERENCES "EnterpriseCostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseUnitConversion" ADD CONSTRAINT "EnterpriseUnitConversion_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseUnitConversion" ADD CONSTRAINT "EnterpriseUnitConversion_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "EnterpriseUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseAssortment" ADD CONSTRAINT "EnterpriseAssortment_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseAssortmentLine" ADD CONSTRAINT "EnterpriseAssortmentLine_assortmentId_fkey" FOREIGN KEY ("assortmentId") REFERENCES "EnterpriseAssortment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseAssortmentLine" ADD CONSTRAINT "EnterpriseAssortmentLine_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseWholesaleOrderPack" ADD CONSTRAINT "EnterpriseWholesaleOrderPack_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "WholesaleOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseWholesaleOrderPack" ADD CONSTRAINT "EnterpriseWholesaleOrderPack_assortmentId_fkey" FOREIGN KEY ("assortmentId") REFERENCES "EnterpriseAssortment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseBuyerAddress" ADD CONSTRAINT "EnterpriseBuyerAddress_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "WholesaleCustomer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseCostCenter" ADD CONSTRAINT "EnterpriseCostCenter_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseChannelStock" ADD CONSTRAINT "EnterpriseChannelStock_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseChannelStock" ADD CONSTRAINT "EnterpriseChannelStock_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseChannelMovement" ADD CONSTRAINT "EnterpriseChannelMovement_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseChannelMovement" ADD CONSTRAINT "EnterpriseChannelMovement_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseChannelMovement" ADD CONSTRAINT "EnterpriseChannelMovement_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterprisePolicy" ADD CONSTRAINT "EnterprisePolicy_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- R12 enterprise integrity constraints.

ALTER TABLE "EnterpriseUnitConversion"
ADD CONSTRAINT "EnterpriseUnitConversion_positive_quantity"
CHECK ("baseQuantity" > 0);

ALTER TABLE "EnterpriseAssortment"
ADD CONSTRAINT "EnterpriseAssortment_positive_values"
CHECK ("version" > 0 AND "minimumPacks" > 0);

ALTER TABLE "EnterpriseAssortmentLine"
ADD CONSTRAINT "EnterpriseAssortmentLine_positive_quantity"
CHECK ("quantity" > 0);

ALTER TABLE "EnterpriseWholesaleOrderPack"
ADD CONSTRAINT "EnterpriseWholesaleOrderPack_positive_quantity"
CHECK ("packQuantity" > 0);

ALTER TABLE "EnterpriseChannelStock"
ADD CONSTRAINT "EnterpriseChannelStock_quantity_integrity"
CHECK (
    "allocated" >= 0
    AND "reserved" >= 0
    AND "reserved" <= "allocated"
    AND "version" >= 0
);

ALTER TABLE "EnterpriseChannelMovement"
ADD CONSTRAINT "EnterpriseChannelMovement_nonzero"
CHECK (
    "allocatedDelta" <> 0
    OR "reservedDelta" <> 0
);

ALTER TABLE "EnterprisePolicy"
ADD CONSTRAINT "EnterprisePolicy_positive_version"
CHECK ("version" > 0);

ALTER TABLE "EnterpriseCostCenter"
ADD CONSTRAINT "EnterpriseCostCenter_location_required"
CHECK (
    "type" NOT IN ('BRANCH', 'WAREHOUSE')
    OR "locationId" IS NOT NULL
);

CREATE UNIQUE INDEX "EnterpriseCostCenter_active_location"
ON "EnterpriseCostCenter" ("locationId", "type")
WHERE "active" = true AND "locationId" IS NOT NULL;

CREATE FUNCTION enterprise_channel_history_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Enterprise channel history is immutable';
END;
$$;

CREATE TRIGGER enterprise_channel_movement_immutable
BEFORE UPDATE OR DELETE ON "EnterpriseChannelMovement"
FOR EACH ROW
EXECUTE FUNCTION enterprise_channel_history_immutable();
