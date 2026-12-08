-- CreateEnum
CREATE TYPE "ProcurementExecutionStatus" AS ENUM ('PREPARED', 'APPROVED', 'ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ProcurementReceiptStatus" AS ENUM ('DRAFT', 'QC_PENDING', 'QC_COMPLETE', 'POSTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ProcurementLandedCostType" AS ENUM ('FREIGHT', 'CUSTOMS', 'LOADING', 'INSURANCE', 'PACKAGING', 'HANDLING', 'OTHER');

-- CreateEnum
CREATE TYPE "ProcurementInvoiceStatus" AS ENUM ('REGISTERED', 'MATCH_PENDING', 'MATCHED', 'EXCEPTION', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ProcurementMatchResult" AS ENUM ('MATCHED', 'QUANTITY_MISMATCH', 'PRICE_MISMATCH', 'AMOUNT_MISMATCH', 'RECEIPT_INCOMPLETE', 'MULTIPLE_EXCEPTIONS');

-- CreateEnum
CREATE TYPE "ProcurementClaimType" AS ENUM ('SHORTAGE', 'DEFECT', 'WRONG_ITEM', 'PRICE_DISCREPANCY', 'PURCHASE_RETURN', 'OTHER');

-- CreateEnum
CREATE TYPE "ProcurementClaimStatus" AS ENUM ('OPEN', 'APPROVED', 'RETURN_PENDING', 'RETURNED', 'SUPPLIER_ACCEPTED', 'RESOLVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ProcurementBarcodeStatus" AS ENUM ('PENDING', 'PRINTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "ProcurementOrderExecution" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "contractId" UUID,
    "status" "ProcurementExecutionStatus" NOT NULL DEFAULT 'PREPARED',
    "purpose" "ProcurementRequestPurpose" NOT NULL,
    "destinationChannel" "EnterpriseStockChannel" NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PKR',
    "merchandiseTotal" DECIMAL(12,2) NOT NULL,
    "approvedTotal" DECIMAL(12,2) NOT NULL,
    "paymentDays" INTEGER NOT NULL DEFAULT 0,
    "advancePercentage" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "rebatePercentage" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "promisedDeliveryAt" TIMESTAMP(3),
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "issuedById" UUID,
    "issuedAt" TIMESTAMP(3),
    "commercialSnapshot" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcurementOrderExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementOrderLineTerms" (
    "id" UUID NOT NULL,
    "orderLineId" UUID NOT NULL,
    "contractLineId" UUID,
    "unitConversionId" UUID,
    "orderedPacks" INTEGER NOT NULL,
    "baseUnitsPerPack" INTEGER NOT NULL,
    "orderedBaseUnits" INTEGER NOT NULL,
    "unitCostSnapshot" DECIMAL(12,2) NOT NULL,
    "skuSnapshot" TEXT NOT NULL,
    "productSnapshot" TEXT NOT NULL,
    "sizeSnapshot" TEXT NOT NULL,
    "colorSnapshot" TEXT NOT NULL,
    "commercialSnapshot" JSONB NOT NULL,

    CONSTRAINT "ProcurementOrderLineTerms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementOrderPack" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "assortmentId" UUID NOT NULL,
    "packQuantity" INTEGER NOT NULL,
    "packSnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcurementOrderPack_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementGoodsReceipt" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "receiptNumber" TEXT NOT NULL,
    "orderId" UUID NOT NULL,
    "supplierDocument" TEXT,
    "deliveryReference" TEXT,
    "status" "ProcurementReceiptStatus" NOT NULL DEFAULT 'DRAFT',
    "arrivedAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID NOT NULL,
    "postedById" UUID,
    "postedAt" TIMESTAMP(3),
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcurementGoodsReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementGoodsReceiptLine" (
    "id" UUID NOT NULL,
    "receiptId" UUID NOT NULL,
    "orderLineId" UUID NOT NULL,
    "deliveredQty" INTEGER NOT NULL,
    "acceptedQty" INTEGER NOT NULL DEFAULT 0,
    "rejectedQty" INTEGER NOT NULL DEFAULT 0,
    "quarantinedQty" INTEGER NOT NULL DEFAULT 0,
    "unitCostSnapshot" DECIMAL(12,2) NOT NULL,
    "landedCostAllocated" DECIMAL(12,2) NOT NULL DEFAULT 0,

    CONSTRAINT "ProcurementGoodsReceiptLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementQualityReview" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "receiptId" UUID NOT NULL,
    "receiptLineId" UUID NOT NULL,
    "inspectedQty" INTEGER NOT NULL,
    "acceptedQty" INTEGER NOT NULL,
    "rejectedQty" INTEGER NOT NULL,
    "quarantinedQty" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "evidence" JSONB,
    "inspectedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcurementQualityReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementLandedCost" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "receiptId" UUID NOT NULL,
    "type" "ProcurementLandedCostType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PKR',
    "documentRef" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "allocationBasis" TEXT NOT NULL DEFAULT 'ACQUISITION_VALUE',
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcurementLandedCost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementSupplierInvoice" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "invoiceDate" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PKR',
    "merchandiseTotal" DECIMAL(12,2) NOT NULL,
    "taxTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "discountTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "invoiceTotal" DECIMAL(12,2) NOT NULL,
    "status" "ProcurementInvoiceStatus" NOT NULL DEFAULT 'REGISTERED',
    "documentReference" TEXT,
    "createdById" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcurementSupplierInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementSupplierInvoiceLine" (
    "id" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "orderLineId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitCost" DECIMAL(12,2) NOT NULL,
    "lineTotal" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "ProcurementSupplierInvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementInvoiceMatch" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "result" "ProcurementMatchResult" NOT NULL,
    "expectedAmount" DECIMAL(12,2) NOT NULL,
    "invoicedAmount" DECIMAL(12,2) NOT NULL,
    "quantityVariance" INTEGER NOT NULL,
    "amountVariance" DECIMAL(12,2) NOT NULL,
    "evidence" JSONB NOT NULL,
    "reviewedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcurementInvoiceMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementSupplierClaim" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "claimNumber" TEXT NOT NULL,
    "supplierId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "type" "ProcurementClaimType" NOT NULL,
    "status" "ProcurementClaimStatus" NOT NULL DEFAULT 'OPEN',
    "claimedAmount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "supplierReference" TEXT,
    "createdById" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcurementSupplierClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementSupplierClaimLine" (
    "id" UUID NOT NULL,
    "claimId" UUID NOT NULL,
    "receiptLineId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitCost" DECIMAL(12,2) NOT NULL,
    "claimedAmount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "ProcurementSupplierClaimLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcurementBarcodeJob" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "receiptId" UUID NOT NULL,
    "receiptLineId" UUID NOT NULL,
    "skuSnapshot" TEXT NOT NULL,
    "barcodeSnapshot" TEXT NOT NULL,
    "labelQuantity" INTEGER NOT NULL,
    "status" "ProcurementBarcodeStatus" NOT NULL DEFAULT 'PENDING',
    "createdById" UUID NOT NULL,
    "printedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcurementBarcodeJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementOrderExecution_orderId_key" ON "ProcurementOrderExecution"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementOrderExecution_requestId_key" ON "ProcurementOrderExecution"("requestId");

-- CreateIndex
CREATE INDEX "ProcurementOrderExecution_status_promisedDeliveryAt_idx" ON "ProcurementOrderExecution"("status", "promisedDeliveryAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementOrderLineTerms_orderLineId_key" ON "ProcurementOrderLineTerms"("orderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementOrderPack_orderId_assortmentId_key" ON "ProcurementOrderPack"("orderId", "assortmentId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementGoodsReceipt_requestId_key" ON "ProcurementGoodsReceipt"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementGoodsReceipt_receiptNumber_key" ON "ProcurementGoodsReceipt"("receiptNumber");

-- CreateIndex
CREATE INDEX "ProcurementGoodsReceipt_orderId_status_idx" ON "ProcurementGoodsReceipt"("orderId", "status");

-- CreateIndex
CREATE INDEX "ProcurementGoodsReceipt_arrivedAt_idx" ON "ProcurementGoodsReceipt"("arrivedAt");

-- CreateIndex
CREATE INDEX "ProcurementGoodsReceiptLine_orderLineId_idx" ON "ProcurementGoodsReceiptLine"("orderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementGoodsReceiptLine_receiptId_orderLineId_key" ON "ProcurementGoodsReceiptLine"("receiptId", "orderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementQualityReview_requestId_key" ON "ProcurementQualityReview"("requestId");

-- CreateIndex
CREATE INDEX "ProcurementQualityReview_receiptLineId_createdAt_idx" ON "ProcurementQualityReview"("receiptLineId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementLandedCost_requestId_key" ON "ProcurementLandedCost"("requestId");

-- CreateIndex
CREATE INDEX "ProcurementLandedCost_receiptId_idx" ON "ProcurementLandedCost"("receiptId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementSupplierInvoice_requestId_key" ON "ProcurementSupplierInvoice"("requestId");

-- CreateIndex
CREATE INDEX "ProcurementSupplierInvoice_orderId_status_idx" ON "ProcurementSupplierInvoice"("orderId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementSupplierInvoice_supplierId_invoiceNumber_key" ON "ProcurementSupplierInvoice"("supplierId", "invoiceNumber");

-- CreateIndex
CREATE INDEX "ProcurementSupplierInvoiceLine_orderLineId_idx" ON "ProcurementSupplierInvoiceLine"("orderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementSupplierInvoiceLine_invoiceId_orderLineId_key" ON "ProcurementSupplierInvoiceLine"("invoiceId", "orderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementInvoiceMatch_requestId_key" ON "ProcurementInvoiceMatch"("requestId");

-- CreateIndex
CREATE INDEX "ProcurementInvoiceMatch_invoiceId_createdAt_idx" ON "ProcurementInvoiceMatch"("invoiceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementSupplierClaim_requestId_key" ON "ProcurementSupplierClaim"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementSupplierClaim_claimNumber_key" ON "ProcurementSupplierClaim"("claimNumber");

-- CreateIndex
CREATE INDEX "ProcurementSupplierClaim_supplierId_status_idx" ON "ProcurementSupplierClaim"("supplierId", "status");

-- CreateIndex
CREATE INDEX "ProcurementSupplierClaim_orderId_idx" ON "ProcurementSupplierClaim"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementSupplierClaimLine_claimId_receiptLineId_key" ON "ProcurementSupplierClaimLine"("claimId", "receiptLineId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcurementBarcodeJob_requestId_key" ON "ProcurementBarcodeJob"("requestId");

-- CreateIndex
CREATE INDEX "ProcurementBarcodeJob_status_createdAt_idx" ON "ProcurementBarcodeJob"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ProcurementBarcodeJob_receiptLineId_idx" ON "ProcurementBarcodeJob"("receiptLineId");

-- AddForeignKey
ALTER TABLE "ProcurementOrderExecution" ADD CONSTRAINT "ProcurementOrderExecution_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementOrderExecution" ADD CONSTRAINT "ProcurementOrderExecution_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "ProcurementRateContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementOrderExecution" ADD CONSTRAINT "ProcurementOrderExecution_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementOrderExecution" ADD CONSTRAINT "ProcurementOrderExecution_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementOrderLineTerms" ADD CONSTRAINT "ProcurementOrderLineTerms_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "PurchaseOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementOrderLineTerms" ADD CONSTRAINT "ProcurementOrderLineTerms_contractLineId_fkey" FOREIGN KEY ("contractLineId") REFERENCES "ProcurementRateContractLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementOrderLineTerms" ADD CONSTRAINT "ProcurementOrderLineTerms_unitConversionId_fkey" FOREIGN KEY ("unitConversionId") REFERENCES "EnterpriseUnitConversion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementOrderPack" ADD CONSTRAINT "ProcurementOrderPack_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementOrderPack" ADD CONSTRAINT "ProcurementOrderPack_assortmentId_fkey" FOREIGN KEY ("assortmentId") REFERENCES "EnterpriseAssortment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementGoodsReceipt" ADD CONSTRAINT "ProcurementGoodsReceipt_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementGoodsReceipt" ADD CONSTRAINT "ProcurementGoodsReceipt_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementGoodsReceipt" ADD CONSTRAINT "ProcurementGoodsReceipt_postedById_fkey" FOREIGN KEY ("postedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementGoodsReceiptLine" ADD CONSTRAINT "ProcurementGoodsReceiptLine_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "ProcurementGoodsReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementGoodsReceiptLine" ADD CONSTRAINT "ProcurementGoodsReceiptLine_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "PurchaseOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementQualityReview" ADD CONSTRAINT "ProcurementQualityReview_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "ProcurementGoodsReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementQualityReview" ADD CONSTRAINT "ProcurementQualityReview_receiptLineId_fkey" FOREIGN KEY ("receiptLineId") REFERENCES "ProcurementGoodsReceiptLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementQualityReview" ADD CONSTRAINT "ProcurementQualityReview_inspectedById_fkey" FOREIGN KEY ("inspectedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementLandedCost" ADD CONSTRAINT "ProcurementLandedCost_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "ProcurementGoodsReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementLandedCost" ADD CONSTRAINT "ProcurementLandedCost_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementSupplierInvoice" ADD CONSTRAINT "ProcurementSupplierInvoice_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementSupplierInvoice" ADD CONSTRAINT "ProcurementSupplierInvoice_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementSupplierInvoice" ADD CONSTRAINT "ProcurementSupplierInvoice_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementSupplierInvoiceLine" ADD CONSTRAINT "ProcurementSupplierInvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "ProcurementSupplierInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementSupplierInvoiceLine" ADD CONSTRAINT "ProcurementSupplierInvoiceLine_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "PurchaseOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementInvoiceMatch" ADD CONSTRAINT "ProcurementInvoiceMatch_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "ProcurementSupplierInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementInvoiceMatch" ADD CONSTRAINT "ProcurementInvoiceMatch_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementSupplierClaim" ADD CONSTRAINT "ProcurementSupplierClaim_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementSupplierClaim" ADD CONSTRAINT "ProcurementSupplierClaim_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementSupplierClaim" ADD CONSTRAINT "ProcurementSupplierClaim_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementSupplierClaimLine" ADD CONSTRAINT "ProcurementSupplierClaimLine_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ProcurementSupplierClaim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementSupplierClaimLine" ADD CONSTRAINT "ProcurementSupplierClaimLine_receiptLineId_fkey" FOREIGN KEY ("receiptLineId") REFERENCES "ProcurementGoodsReceiptLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementBarcodeJob" ADD CONSTRAINT "ProcurementBarcodeJob_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "ProcurementGoodsReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementBarcodeJob" ADD CONSTRAINT "ProcurementBarcodeJob_receiptLineId_fkey" FOREIGN KEY ("receiptLineId") REFERENCES "ProcurementGoodsReceiptLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementBarcodeJob" ADD CONSTRAINT "ProcurementBarcodeJob_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- R12-C1 PROCUREMENT EXECUTION INTEGRITY

ALTER TABLE "ProcurementOrderExecution"
ADD CONSTRAINT "r12_order_execution_values"
CHECK (
 "currency" = 'PKR'
 AND "merchandiseTotal" > 0
 AND "approvedTotal" >= "merchandiseTotal"
 AND "paymentDays" BETWEEN 0 AND 365
 AND "advancePercentage" BETWEEN 0 AND 100
 AND "rebatePercentage" BETWEEN 0 AND 100
 AND "version" >= 0
 AND (
  ("approvedById" IS NULL AND "approvedAt" IS NULL)
  OR
  ("approvedById" IS NOT NULL AND "approvedAt" IS NOT NULL)
 )
 AND (
  ("issuedById" IS NULL AND "issuedAt" IS NULL)
  OR
  ("issuedById" IS NOT NULL AND "issuedAt" IS NOT NULL)
 )
 AND (
  "status" NOT IN (
   'APPROVED','ISSUED','PARTIALLY_RECEIVED','RECEIVED','CLOSED'
  )
  OR "approvedById" IS NOT NULL
 )
 AND (
  "status" NOT IN (
   'ISSUED','PARTIALLY_RECEIVED','RECEIVED','CLOSED'
  )
  OR "issuedById" IS NOT NULL
 )
 AND (
  (
   "purpose" = 'RETAIL_MERCHANDISE'
   AND "destinationChannel" = 'RETAIL'
  )
  OR (
   "purpose" = 'WHOLESALE_MERCHANDISE'
   AND "destinationChannel" = 'WHOLESALE'
  )
  OR (
   "purpose" IN (
    'OPERATIONAL_SUPPLIES','CAPITAL_EQUIPMENT','SERVICES'
   )
   AND "destinationChannel" = 'NON_TRADE'
  )
 )
);

ALTER TABLE "ProcurementOrderLineTerms"
ADD CONSTRAINT "r12_order_line_terms_values"
CHECK (
 "orderedPacks" > 0
 AND "baseUnitsPerPack" > 0
 AND "orderedBaseUnits" =
  "orderedPacks"::bigint * "baseUnitsPerPack"::bigint
 AND "unitCostSnapshot" > 0
);

ALTER TABLE "ProcurementOrderPack"
ADD CONSTRAINT "r12_order_pack_quantity"
CHECK ("packQuantity" > 0);

ALTER TABLE "ProcurementGoodsReceipt"
ADD CONSTRAINT "r12_receipt_posting_values"
CHECK (
 "version" >= 0
 AND (
  (
   "status" = 'POSTED'
   AND "postedById" IS NOT NULL
   AND "postedAt" IS NOT NULL
  )
  OR (
   "status" <> 'POSTED'
   AND "postedById" IS NULL
   AND "postedAt" IS NULL
  )
 )
);

ALTER TABLE "ProcurementGoodsReceiptLine"
ADD CONSTRAINT "r12_receipt_line_values"
CHECK (
 "deliveredQty" > 0
 AND "acceptedQty" >= 0
 AND "rejectedQty" >= 0
 AND "quarantinedQty" >= 0
 AND (
  "acceptedQty"::bigint +
  "rejectedQty"::bigint +
  "quarantinedQty"::bigint
 ) <= "deliveredQty"
 AND "unitCostSnapshot" > 0
 AND "landedCostAllocated" >= 0
);

ALTER TABLE "ProcurementQualityReview"
ADD CONSTRAINT "r12_quality_review_values"
CHECK (
 "inspectedQty" > 0
 AND "acceptedQty" >= 0
 AND "rejectedQty" >= 0
 AND "quarantinedQty" >= 0
 AND (
  "acceptedQty"::bigint +
  "rejectedQty"::bigint +
  "quarantinedQty"::bigint
 ) = "inspectedQty"
 AND length(trim("reason")) >= 5
);

ALTER TABLE "ProcurementLandedCost"
ADD CONSTRAINT "r12_landed_cost_values"
CHECK (
 "amount" > 0
 AND "currency" = 'PKR'
 AND length(trim("documentRef")) > 0
 AND "allocationBasis" IN (
  'ACQUISITION_VALUE','ACCEPTED_QUANTITY'
 )
);

ALTER TABLE "ProcurementSupplierInvoice"
ADD CONSTRAINT "r12_supplier_invoice_values"
CHECK (
 "currency" = 'PKR'
 AND "merchandiseTotal" > 0
 AND "taxTotal" >= 0
 AND "discountTotal" >= 0
 AND "invoiceTotal" > 0
 AND "invoiceTotal" =
  "merchandiseTotal" + "taxTotal" - "discountTotal"
 AND "version" >= 0
 AND length(trim("invoiceNumber")) > 0
);

ALTER TABLE "ProcurementSupplierInvoiceLine"
ADD CONSTRAINT "r12_supplier_invoice_line_values"
CHECK (
 "quantity" > 0
 AND "unitCost" > 0
 AND "lineTotal" = "quantity" * "unitCost"
);

ALTER TABLE "ProcurementInvoiceMatch"
ADD CONSTRAINT "r12_invoice_match_values"
CHECK (
 "expectedAmount" >= 0
 AND "invoicedAmount" > 0
 AND "amountVariance" =
  "invoicedAmount" - "expectedAmount"
 AND (
  "result" <> 'MATCHED'
  OR (
   "quantityVariance" = 0
   AND "amountVariance" = 0
  )
 )
);

ALTER TABLE "ProcurementSupplierClaim"
ADD CONSTRAINT "r12_supplier_claim_values"
CHECK (
 "claimedAmount" >= 0
 AND "version" >= 0
 AND length(trim("reason")) >= 5
);

ALTER TABLE "ProcurementSupplierClaimLine"
ADD CONSTRAINT "r12_supplier_claim_line_values"
CHECK (
 "quantity" > 0
 AND "unitCost" > 0
 AND "claimedAmount" = "quantity" * "unitCost"
);

ALTER TABLE "ProcurementBarcodeJob"
ADD CONSTRAINT "r12_barcode_job_values"
CHECK (
 "labelQuantity" > 0
 AND "version" >= 0
 AND length(trim("barcodeSnapshot")) > 0
 AND (
  "status" <> 'PRINTED'
  OR "printedAt" IS NOT NULL
 )
);

-- Immutable evidence records.

CREATE OR REPLACE FUNCTION r12_procurement_evidence_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
 RAISE EXCEPTION 'Procurement evidence is immutable'
 USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER r12_quality_review_immutable
BEFORE UPDATE OR DELETE ON "ProcurementQualityReview"
FOR EACH ROW
EXECUTE FUNCTION r12_procurement_evidence_immutable();

CREATE TRIGGER r12_invoice_match_immutable
BEFORE UPDATE OR DELETE ON "ProcurementInvoiceMatch"
FOR EACH ROW
EXECUTE FUNCTION r12_procurement_evidence_immutable();

-- Prevent alteration or deletion of posted receipt headers.

CREATE OR REPLACE FUNCTION r12_posted_receipt_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
 IF OLD."status" = 'POSTED' THEN
  RAISE EXCEPTION 'Posted goods receipt is immutable'
  USING ERRCODE = '23514';
 END IF;

 IF TG_OP = 'DELETE' THEN
  RETURN OLD;
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r12_posted_receipt_header
BEFORE UPDATE OR DELETE ON "ProcurementGoodsReceipt"
FOR EACH ROW
EXECUTE FUNCTION r12_posted_receipt_immutable();

-- Protect posted receipt quantities and landed-cost evidence.

CREATE OR REPLACE FUNCTION r12_posted_receipt_child_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
 receipt_status text;
BEGIN
 IF TG_OP <> 'INSERT' THEN
  SELECT "status"::text
  INTO receipt_status
  FROM "ProcurementGoodsReceipt"
  WHERE "id" = OLD."receiptId"
  FOR UPDATE;

  IF receipt_status = 'POSTED' THEN
   RAISE EXCEPTION 'Posted receipt evidence is immutable'
   USING ERRCODE = '23514';
  END IF;
 END IF;

 IF TG_OP <> 'DELETE' THEN
  SELECT "status"::text
  INTO receipt_status
  FROM "ProcurementGoodsReceipt"
  WHERE "id" = NEW."receiptId"
  FOR UPDATE;

  IF receipt_status = 'POSTED' THEN
   RAISE EXCEPTION 'Cannot append to posted receipt evidence'
   USING ERRCODE = '23514';
  END IF;
 END IF;

 IF TG_OP = 'DELETE' THEN
  RETURN OLD;
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER r12_posted_receipt_line_guard
BEFORE INSERT OR UPDATE OR DELETE
ON "ProcurementGoodsReceiptLine"
FOR EACH ROW
EXECUTE FUNCTION r12_posted_receipt_child_guard();

CREATE TRIGGER r12_posted_landed_cost_guard
BEFORE INSERT OR UPDATE OR DELETE
ON "ProcurementLandedCost"
FOR EACH ROW
EXECUTE FUNCTION r12_posted_receipt_child_guard();

CREATE TRIGGER r12_posted_quality_review_guard
BEFORE INSERT ON "ProcurementQualityReview"
FOR EACH ROW
EXECUTE FUNCTION r12_posted_receipt_child_guard();
