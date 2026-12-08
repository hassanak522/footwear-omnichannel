-- CreateEnum
CREATE TYPE "WholesaleCustomerType" AS ENUM ('WHOLESALER', 'RETAILER', 'DISTRIBUTOR', 'DEALER', 'CORPORATE', 'OTHER');

-- CreateEnum
CREATE TYPE "WholesaleOrderStatus" AS ENUM ('DRAFT', 'QUOTATION', 'CONFIRMED', 'PARTIALLY_DISPATCHED', 'DISPATCHED', 'COMPLETED', 'CANCELLED');

-- CreateTable
CREATE TABLE "WholesaleCustomer" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "businessName" TEXT NOT NULL,
    "type" "WholesaleCustomerType" NOT NULL,
    "contactName" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "billingAddress" TEXT,
    "shippingAddress" TEXT,
    "city" TEXT,
    "taxNumber" TEXT,
    "creditLimit" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "creditDays" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WholesaleCustomer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WholesalePrice" (
    "id" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "customerId" UUID,
    "minimumQty" INTEGER NOT NULL DEFAULT 1,
    "unitPrice" DECIMAL(12,2) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WholesalePrice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WholesaleOrder" (
    "id" UUID NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "requestId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "status" "WholesaleOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "customerName" TEXT NOT NULL,
    "customerAddress" TEXT,
    "customerTaxNo" TEXT,
    "subtotal" DECIMAL(12,2) NOT NULL,
    "total" DECIMAL(12,2) NOT NULL,
    "notes" TEXT,
    "validUntil" TIMESTAMP(3),
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WholesaleOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WholesaleOrderLine" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "size" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL(12,2) NOT NULL,
    "lineTotal" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "WholesaleOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WholesaleCustomer_code_key" ON "WholesaleCustomer"("code");

-- CreateIndex
CREATE INDEX "WholesaleCustomer_businessName_idx" ON "WholesaleCustomer"("businessName");

-- CreateIndex
CREATE INDEX "WholesaleCustomer_type_active_idx" ON "WholesaleCustomer"("type", "active");

-- CreateIndex
CREATE INDEX "WholesalePrice_variantId_customerId_minimumQty_active_idx" ON "WholesalePrice"("variantId", "customerId", "minimumQty", "active");

-- CreateIndex
CREATE UNIQUE INDEX "WholesaleOrder_orderNumber_key" ON "WholesaleOrder"("orderNumber");

-- CreateIndex
CREATE UNIQUE INDEX "WholesaleOrder_requestId_key" ON "WholesaleOrder"("requestId");

-- CreateIndex
CREATE INDEX "WholesaleOrder_warehouseId_status_createdAt_idx" ON "WholesaleOrder"("warehouseId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "WholesaleOrder_customerId_createdAt_idx" ON "WholesaleOrder"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "WholesaleOrderLine_variantId_idx" ON "WholesaleOrderLine"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "WholesaleOrderLine_orderId_variantId_key" ON "WholesaleOrderLine"("orderId", "variantId");

-- AddForeignKey
ALTER TABLE "WholesaleCustomer" ADD CONSTRAINT "WholesaleCustomer_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesalePrice" ADD CONSTRAINT "WholesalePrice_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesalePrice" ADD CONSTRAINT "WholesalePrice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "WholesaleCustomer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesalePrice" ADD CONSTRAINT "WholesalePrice_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleOrder" ADD CONSTRAINT "WholesaleOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "WholesaleCustomer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleOrder" ADD CONSTRAINT "WholesaleOrder_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleOrder" ADD CONSTRAINT "WholesaleOrder_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleOrderLine" ADD CONSTRAINT "WholesaleOrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "WholesaleOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleOrderLine" ADD CONSTRAINT "WholesaleOrderLine_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Wholesale foundation integrity constraints.

ALTER TABLE "WholesaleCustomer"
ADD CONSTRAINT "WholesaleCustomer_credit_check"
CHECK ("creditLimit" >= 0 AND "creditDays" BETWEEN 0 AND 365);

ALTER TABLE "WholesalePrice"
ADD CONSTRAINT "WholesalePrice_amount_check"
CHECK ("minimumQty" > 0 AND "unitPrice" > 0);

CREATE UNIQUE INDEX "WholesalePrice_active_general_tier"
ON "WholesalePrice" ("variantId", "minimumQty")
WHERE "active" = true AND "customerId" IS NULL;

CREATE UNIQUE INDEX "WholesalePrice_active_customer_tier"
ON "WholesalePrice" ("variantId", "customerId", "minimumQty")
WHERE "active" = true AND "customerId" IS NOT NULL;

ALTER TABLE "WholesaleOrder"
ADD CONSTRAINT "WholesaleOrder_amount_check"
CHECK ("subtotal" > 0 AND "total" > 0 AND "total" <= "subtotal");

ALTER TABLE "WholesaleOrderLine"
ADD CONSTRAINT "WholesaleOrderLine_amount_check"
CHECK (
    "quantity" > 0
    AND "unitPrice" > 0
    AND "lineTotal" = "unitPrice" * "quantity"
);
