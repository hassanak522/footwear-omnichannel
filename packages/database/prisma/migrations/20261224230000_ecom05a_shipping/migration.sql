BEGIN;
CREATE TABLE "EcomCarrier" (
 "id" UUID PRIMARY KEY,
 "businessId" UUID NOT NULL REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "code" TEXT NOT NULL,
 "name" TEXT NOT NULL,
 "mode" TEXT NOT NULL DEFAULT 'MANUAL' CHECK ("mode" IN ('MANUAL','CONFIRM','PACK')),
 "active" BOOLEAN NOT NULL,
 "preferred" BOOLEAN NOT NULL,
 "version" INTEGER NOT NULL CHECK ("version">0),
 UNIQUE ("businessId","code"),
 CHECK (NOT "preferred" OR "active")
);
CREATE UNIQUE INDEX "EcomCarrier_preferred" ON "EcomCarrier"("businessId") WHERE "preferred";
CREATE TABLE "EcomShipment" (
 "orderId" UUID PRIMARY KEY REFERENCES "EcomOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "carrierId" UUID NOT NULL REFERENCES "EcomCarrier"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "tracking" TEXT,
 "status" TEXT NOT NULL CHECK ("status" IN ('DRAFT','QUEUED','BOOKED','DISPATCHED','IN_TRANSIT','ATTEMPTED','DELIVERED','REFUSED','RETURNING','RTO_ARRIVED')),
 "packedAt" TIMESTAMP(3),
 "dispatchedAt" TIMESTAMP(3),
 "deliveredAt" TIMESTAMP(3),
 "due" DECIMAL(16,2) NOT NULL CHECK ("due">=0),
 "version" INTEGER NOT NULL CHECK ("version">0),
 "updatedAt" TIMESTAMP(3) NOT NULL,
 UNIQUE ("carrierId","tracking"),
 CHECK (("status" IN ('DRAFT','QUEUED'))=("tracking" IS NULL)),
 CHECK ("dispatchedAt" IS NULL OR ("packedAt" IS NOT NULL AND "tracking" IS NOT NULL)),
 CHECK (("status"='DELIVERED')=("deliveredAt" IS NOT NULL))
);
CREATE INDEX "EcomShipment_status_updatedAt_idx" ON "EcomShipment"("status","updatedAt");
COMMIT;
