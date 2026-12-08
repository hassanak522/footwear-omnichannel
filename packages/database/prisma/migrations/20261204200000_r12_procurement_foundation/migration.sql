-- CreateEnum
CREATE TYPE "ProcurementSupplierCategory" AS ENUM ('UNCLASSIFIED', 'FOOTWEAR_FACTORY', 'ACCESSORY_SUPPLIER', 'PACKAGING_SUPPLIER', 'OPERATIONAL_SUPPLIER', 'EQUIPMENT_SUPPLIER', 'SERVICE_PROVIDER', 'IMPORTER', 'OTHER');

-- CreateEnum
CREATE TYPE "ProcurementContractStatus" AS ENUM ('DRAFT', 'ACTIVE', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ProcurementRequisitionStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'MANAGER_APPROVED', 'APPROVED', 'REJECTED', 'CANCELLED', 'CONVERTED');

-- CreateEnum
CREATE TYPE "ProcurementRequestPurpose" AS ENUM ('RETAIL_MERCHANDISE', 'WHOLESALE_MERCHANDISE', 'OPERATIONAL_SUPPLIES', 'CAPITAL_EQUIPMENT', 'SERVICES');

-- CreateEnum
CREATE TYPE "ProcurementRequestOrigin" AS ENUM ('MANUAL', 'REORDER_RECOMMENDATION', 'BRANCH_REQUEST', 'WAREHOUSE_REQUEST');

-- CreateEnum
CREATE TYPE "ProcurementApprovalDecision" AS ENUM ('APPROVE', 'REJECT');

-- AlterTable
ALTER TABLE "Supplier" ADD COLUMN     "address" TEXT,
ADD COLUMN     "advancePercentage" DECIMAL(5,2) NOT NULL DEFAULT 0,
ADD COLUMN     "city" TEXT,
ADD COLUMN     "contactPerson" TEXT,
ADD COLUMN     "leadTimeDays" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "legalName" TEXT,
ADD COLUMN     "minimumOrderValue" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "ntn" TEXT,
ADD COLUMN     "paymentDays" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "procurementBlockReason" TEXT,
ADD COLUMN     "procurementBlocked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "procurementCategory" "ProcurementSupplierCategory" NOT NULL DEFAULT 'UNCLASSIFIED',
ADD COLUMN     "procurementVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "registrationNumber" TEXT,
ADD COLUMN     "strn" TEXT;

-- CreateTable
CREATE TABLE "ProcurementRateContract" (
    "id" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "title" TEXT NOT NULL,
    "status" "ProcurementContractStatus" NOT NULL DEFAULT 'DRAFT',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PKR',
    "paymentDays" INTEGER NOT NULL DEFAULT 0,
    "advancePercentage" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "rebatePercentage" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "minimumOrderValue" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcurementRateContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementRateContractLine" (
    "id" UUID NOT NULL,
    "contractId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "unitCost" DECIMAL(12,2) NOT NULL,
    "minimumQuantity" INTEGER NOT NULL DEFAULT 1,
    "orderMultiple" INTEGER NOT NULL DEFAULT 1,
    "leadTimeDays" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProcurementRateContractLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementRequisition" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "requestingLocationId" UUID NOT NULL,
    "destinationLocationId" UUID NOT NULL,
    "supplierId" UUID,
    "purchaseOrderId" UUID,
    "requestedById" UUID NOT NULL,
    "purpose" "ProcurementRequestPurpose" NOT NULL,
    "origin" "ProcurementRequestOrigin" NOT NULL DEFAULT 'MANUAL',
    "status" "ProcurementRequisitionStatus" NOT NULL DEFAULT 'DRAFT',
    "estimatedTotal" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PKR',
    "reason" TEXT NOT NULL,
    "requiredBy" TIMESTAMP(3),
    "approvalLimitSnapshot" DECIMAL(12,2),
    "approvalPolicyVersion" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 0,
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcurementRequisition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementRequisitionLine" (
    "id" UUID NOT NULL,
    "requisitionId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "estimatedUnitCost" DECIMAL(12,2) NOT NULL,
    "estimatedTotal" DECIMAL(12,2) NOT NULL,
    "skuSnapshot" TEXT NOT NULL,
    "productSnapshot" TEXT NOT NULL,
    "sizeSnapshot" TEXT NOT NULL,
    "colorSnapshot" TEXT NOT NULL,
    "reason" TEXT,

    CONSTRAINT "ProcurementRequisitionLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementApproval" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "requisitionId" UUID NOT NULL,
    "approverId" UUID NOT NULL,
    "approvalLevel" INTEGER NOT NULL,
    "decision" "ProcurementApprovalDecision" NOT NULL,
    "reason" TEXT NOT NULL,
    "amountSnapshot" DECIMAL(12,2) NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "requisitionVersion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcurementApproval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProcurementRateContract_supplierId_status_startsAt_endsAt_idx" ON "ProcurementRateContract"("supplierId", "status", "startsAt", "endsAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementRateContract_supplierId_code_version_key" ON "ProcurementRateContract"("supplierId", "code", "version");

-- CreateIndex
CREATE INDEX "ProcurementRateContractLine_variantId_idx" ON "ProcurementRateContractLine"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementRateContractLine_contractId_variantId_minimumQua_key" ON "ProcurementRateContractLine"("contractId", "variantId", "minimumQuantity");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementRequisition_requestId_key" ON "ProcurementRequisition"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementRequisition_reference_key" ON "ProcurementRequisition"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementRequisition_purchaseOrderId_key" ON "ProcurementRequisition"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "ProcurementRequisition_requestingLocationId_status_idx" ON "ProcurementRequisition"("requestingLocationId", "status");

-- CreateIndex
CREATE INDEX "ProcurementRequisition_destinationLocationId_status_idx" ON "ProcurementRequisition"("destinationLocationId", "status");

-- CreateIndex
CREATE INDEX "ProcurementRequisition_supplierId_status_idx" ON "ProcurementRequisition"("supplierId", "status");

-- CreateIndex
CREATE INDEX "ProcurementRequisitionLine_variantId_idx" ON "ProcurementRequisitionLine"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementRequisitionLine_requisitionId_variantId_key" ON "ProcurementRequisitionLine"("requisitionId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementApproval_requestId_key" ON "ProcurementApproval"("requestId");

-- CreateIndex
CREATE INDEX "ProcurementApproval_approverId_createdAt_idx" ON "ProcurementApproval"("approverId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementApproval_requisitionId_approvalLevel_key" ON "ProcurementApproval"("requisitionId", "approvalLevel");

-- AddForeignKey
ALTER TABLE "ProcurementRateContract" ADD CONSTRAINT "ProcurementRateContract_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementRateContract" ADD CONSTRAINT "ProcurementRateContract_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementRateContractLine" ADD CONSTRAINT "ProcurementRateContractLine_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ProcurementRateContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementRateContractLine" ADD CONSTRAINT "ProcurementRateContractLine_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementRequisition" ADD CONSTRAINT "ProcurementRequisition_requestingLocationId_fkey" FOREIGN KEY ("requestingLocationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementRequisition" ADD CONSTRAINT "ProcurementRequisition_destinationLocationId_fkey" FOREIGN KEY ("destinationLocationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementRequisition" ADD CONSTRAINT "ProcurementRequisition_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementRequisition" ADD CONSTRAINT "ProcurementRequisition_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementRequisition" ADD CONSTRAINT "ProcurementRequisition_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementRequisitionLine" ADD CONSTRAINT "ProcurementRequisitionLine_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "ProcurementRequisition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementRequisitionLine" ADD CONSTRAINT "ProcurementRequisitionLine_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementApproval" ADD CONSTRAINT "ProcurementApproval_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "ProcurementRequisition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementApproval" ADD CONSTRAINT "ProcurementApproval_approverId_fkey" FOREIGN KEY ("approverId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- R12-B1 PROCUREMENT INTEGRITY

ALTER TABLE "Supplier"
ADD CONSTRAINT "r12_supplier_commercial_values"
CHECK (
 "paymentDays" BETWEEN 0 AND 365
 AND "leadTimeDays" BETWEEN 0 AND 365
 AND "minimumOrderValue" >= 0
 AND "advancePercentage" BETWEEN 0 AND 100
 AND "procurementVersion" >= 0
 AND (
  NOT "procurementBlocked"
  OR length(trim(coalesce("procurementBlockReason",''))) >= 5
 )
);

ALTER TABLE "ProcurementRateContract"
ADD CONSTRAINT "r12_procurement_contract_values"
CHECK (
 "version" > 0
 AND "endsAt" > "startsAt"
 AND "currency" = 'PKR'
 AND "paymentDays" BETWEEN 0 AND 365
 AND "advancePercentage" BETWEEN 0 AND 100
 AND "rebatePercentage" BETWEEN 0 AND 100
 AND "minimumOrderValue" >= 0
);

ALTER TABLE "ProcurementRateContractLine"
ADD CONSTRAINT "r12_procurement_contract_line_values"
CHECK (
 "unitCost" > 0
 AND "minimumQuantity" > 0
 AND "orderMultiple" > 0
 AND "leadTimeDays" BETWEEN 0 AND 365
);

ALTER TABLE "ProcurementRequisition"
ADD CONSTRAINT "r12_procurement_requisition_values"
CHECK (
 "estimatedTotal" > 0
 AND "currency" = 'PKR'
 AND "version" >= 0
 AND length(trim("reason")) >= 5
 AND (
  "approvalLimitSnapshot" IS NULL
  OR "approvalLimitSnapshot" >= 0
 )
 AND (
  "approvalPolicyVersion" IS NULL
  OR "approvalPolicyVersion" > 0
 )
);

ALTER TABLE "ProcurementRequisitionLine"
ADD CONSTRAINT "r12_procurement_requisition_line_values"
CHECK (
 "quantity" > 0
 AND "estimatedUnitCost" > 0
 AND "estimatedTotal" =
  "quantity" * "estimatedUnitCost"
);

ALTER TABLE "ProcurementApproval"
ADD CONSTRAINT "r12_procurement_approval_values"
CHECK (
 "approvalLevel" IN (1,2)
 AND "amountSnapshot" > 0
 AND "policyVersion" > 0
 AND "requisitionVersion" >= 0
 AND length(trim("reason")) >= 5
);

CREATE UNIQUE INDEX "r12_procurement_active_contract_version"
ON "ProcurementRateContract" ("supplierId","code")
WHERE "status" = 'ACTIVE';

CREATE OR REPLACE FUNCTION r12_procurement_approval_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
 RAISE EXCEPTION 'Procurement approval history is immutable'
 USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER r12_procurement_approval_history
BEFORE UPDATE OR DELETE ON "ProcurementApproval"
FOR EACH ROW
EXECUTE FUNCTION r12_procurement_approval_immutable();
