BEGIN;
CREATE TABLE "EcomListing" (
  "id" UUID NOT NULL PRIMARY KEY,
  "businessId" UUID NOT NULL,
  "warehouseId" UUID NOT NULL,
  "variantId" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "price" DECIMAL(12,2),
  "published" BOOLEAN NOT NULL,
  "allocated" INTEGER NOT NULL,
  "held" INTEGER NOT NULL,
  "lowAt" INTEGER NOT NULL,
  "target" INTEGER NOT NULL,
  "version" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  FOREIGN KEY ("businessId") REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY ("warehouseId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  UNIQUE ("businessId", "variantId"),
  CHECK ("allocated" >= "held" AND "held" >= 0),
  CHECK ("lowAt" >= 0 AND "target" > "lowAt" AND "target" <= 1000000),
  CHECK ("price" IS NULL OR ("price" > 0 AND "price" < 10000000000)),
  CHECK (NOT "published" OR "price" IS NOT NULL)
);
CREATE TABLE "EcomRestock" (
  "id" UUID NOT NULL PRIMARY KEY,
  "listingId" UUID NOT NULL,
  "quantity" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "automatic" BOOLEAN NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  FOREIGN KEY ("listingId") REFERENCES "EcomListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("quantity" BETWEEN 1 AND 1000000),
  CHECK ("status" IN ('PENDING','APPROVED','REJECTED','CANCELLED'))
);
CREATE TABLE "EcomHold" (
  "id" UUID NOT NULL PRIMARY KEY,
  "listingId" UUID NOT NULL,
  "orderId" UUID NOT NULL,
  "quantity" INTEGER NOT NULL,
  "unitPrice" DECIMAL(12,2) NOT NULL,
  "unitCost" DECIMAL(24,6) NOT NULL,
  "status" TEXT NOT NULL,
  "transferId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  FOREIGN KEY ("listingId") REFERENCES "EcomListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY ("transferId") REFERENCES "StockTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  UNIQUE ("listingId", "orderId"),
  CHECK ("quantity" > 0 AND "unitPrice" > 0 AND "unitCost" > 0),
  CHECK (("status" IN ('HELD','RELEASED') AND "transferId" IS NULL) OR ("status" IN ('REQUESTED','TRANSFERRED') AND "transferId" IS NOT NULL))
);
CREATE TABLE "EcomCommand" (
  "id" UUID NOT NULL PRIMARY KEY,
  "businessId" UUID NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "result" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("businessId") REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EcomRestock_pending" ON "EcomRestock" ("listingId") WHERE "status" = 'PENDING';
COMMIT;
