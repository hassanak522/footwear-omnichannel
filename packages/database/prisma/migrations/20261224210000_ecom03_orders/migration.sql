BEGIN;
CREATE TABLE "EcomOrder" (
  "id" UUID PRIMARY KEY,
  "businessId" UUID NOT NULL REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "requestId" UUID NOT NULL,
  "requestHash" TEXT NOT NULL,
  "number" TEXT NOT NULL UNIQUE,
  "customerName" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "city" TEXT NOT NULL,
  "method" TEXT NOT NULL CHECK ("method" IN ('COD','CARD','EASYPAISA','JAZZCASH')),
  "paymentStatus" TEXT NOT NULL DEFAULT 'PENDING',
  "currency" TEXT NOT NULL DEFAULT 'PKR' CHECK ("currency"='PKR'),
  "subtotal" DECIMAL(16,2) NOT NULL CHECK ("subtotal">0),
  "shipping" DECIMAL(12,2) NOT NULL CHECK ("shipping">=0),
  "total" DECIMAL(16,2) NOT NULL CHECK ("total"="subtotal"+"shipping"),
  "status" TEXT NOT NULL DEFAULT 'PLACED' CHECK ("status" IN ('PLACED','CONFIRMED','READY','CANCELLED')),
  "version" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  UNIQUE ("businessId","requestId")
);
CREATE INDEX "EcomOrder_businessId_createdAt_id_idx" ON "EcomOrder" ("businessId","createdAt","id");
CREATE TABLE "EcomOrderLine" (
  "id" UUID PRIMARY KEY,
  "orderId" UUID NOT NULL REFERENCES "EcomOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "holdId" UUID NOT NULL UNIQUE REFERENCES "EcomHold"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "title" TEXT NOT NULL,
  "sku" TEXT NOT NULL,
  "size" TEXT NOT NULL,
  "color" TEXT NOT NULL
);
CREATE INDEX "EcomOrderLine_orderId_idx" ON "EcomOrderLine" ("orderId");
COMMIT;
