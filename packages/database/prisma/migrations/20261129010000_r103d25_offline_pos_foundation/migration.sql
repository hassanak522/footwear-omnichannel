-- CreateEnum
CREATE TYPE "PosOfflineAuthorizationStatus" AS ENUM ('ISSUED', 'RECONCILING', 'RECONCILED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "PosOfflineTransactionStatus" AS ENUM ('RECEIVED', 'ACCEPTED', 'EXCEPTION');

-- CreateTable
CREATE TABLE "PosOfflineAuthorization" (
    "id" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "shiftId" UUID NOT NULL,
    "cashierId" UUID NOT NULL,
    "issuedById" UUID NOT NULL,
    "status" "PosOfflineAuthorizationStatus" NOT NULL DEFAULT 'ISSUED',
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "reconciledAt" TIMESTAMP(3),
    "reconciledById" UUID,
    "authorizationHash" TEXT NOT NULL,
    "reconciliationNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PosOfflineAuthorization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosOfflineAllocation" (
    "id" UUID NOT NULL,
    "authorizationId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "allocatedQty" INTEGER NOT NULL,
    "consumedQty" INTEGER NOT NULL DEFAULT 0,
    "releasedQty" INTEGER NOT NULL DEFAULT 0,
    "authorizedPrice" DECIMAL(12,2) NOT NULL,
    "authorizedCost" DECIMAL(12,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PosOfflineAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosOfflineTransaction" (
    "id" UUID NOT NULL,
    "authorizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "localSaleId" UUID NOT NULL,
    "saleId" UUID,
    "sequence" INTEGER NOT NULL,
    "soldAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "payloadHash" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "cashTotal" DECIMAL(12,2) NOT NULL,
    "status" "PosOfflineTransactionStatus" NOT NULL DEFAULT 'RECEIVED',
    "exceptionReason" TEXT,

    CONSTRAINT "PosOfflineTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PosOfflineAuthorization_deviceId_status_idx" ON "PosOfflineAuthorization"("deviceId", "status");

-- CreateIndex
CREATE INDEX "PosOfflineAuthorization_shiftId_status_idx" ON "PosOfflineAuthorization"("shiftId", "status");

-- CreateIndex
CREATE INDEX "PosOfflineAuthorization_locationId_status_idx" ON "PosOfflineAuthorization"("locationId", "status");

-- CreateIndex
CREATE INDEX "PosOfflineAuthorization_expiresAt_status_idx" ON "PosOfflineAuthorization"("expiresAt", "status");

-- CreateIndex
CREATE INDEX "PosOfflineAllocation_variantId_idx" ON "PosOfflineAllocation"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "PosOfflineAllocation_authorizationId_variantId_key" ON "PosOfflineAllocation"("authorizationId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "PosOfflineTransaction_saleId_key" ON "PosOfflineTransaction"("saleId");

-- CreateIndex
CREATE INDEX "PosOfflineTransaction_authorizationId_status_idx" ON "PosOfflineTransaction"("authorizationId", "status");

-- CreateIndex
CREATE INDEX "PosOfflineTransaction_receivedAt_status_idx" ON "PosOfflineTransaction"("receivedAt", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PosOfflineTransaction_deviceId_localSaleId_key" ON "PosOfflineTransaction"("deviceId", "localSaleId");

-- CreateIndex
CREATE UNIQUE INDEX "PosOfflineTransaction_authorizationId_sequence_key" ON "PosOfflineTransaction"("authorizationId", "sequence");

-- AddForeignKey
ALTER TABLE "PosOfflineAllocation" ADD CONSTRAINT "PosOfflineAllocation_authorizationId_fkey" FOREIGN KEY ("authorizationId") REFERENCES "PosOfflineAuthorization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosOfflineTransaction" ADD CONSTRAINT "PosOfflineTransaction_authorizationId_fkey" FOREIGN KEY ("authorizationId") REFERENCES "PosOfflineAuthorization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- R10_3D25_OFFLINE_DATABASE_INTEGRITY

ALTER TABLE "PosOfflineAuthorization"
ADD CONSTRAINT "offline_authorization_valid_period"
CHECK (
  "expiresAt" > "issuedAt"
  AND "expiresAt" <= "issuedAt" + INTERVAL '4 hours'
);

ALTER TABLE "PosOfflineAllocation"
ADD CONSTRAINT "offline_allocation_quantity_integrity"
CHECK (
  "allocatedQty" > 0
  AND "consumedQty" >= 0
  AND "releasedQty" >= 0
  AND "consumedQty" + "releasedQty" <= "allocatedQty"
);

ALTER TABLE "PosOfflineAllocation"
ADD CONSTRAINT "offline_allocation_price_integrity"
CHECK (
  "authorizedPrice" >= 0
  AND (
    "authorizedCost" IS NULL
    OR "authorizedCost" >= 0
  )
);

ALTER TABLE "PosOfflineTransaction"
ADD CONSTRAINT "offline_transaction_value_integrity"
CHECK (
  "sequence" > 0
  AND "cashTotal" >= 0
);

ALTER TABLE "PosOfflineTransaction"
ADD CONSTRAINT "offline_transaction_acceptance_integrity"
CHECK (
  (
    "status" = 'ACCEPTED'
    AND "saleId" IS NOT NULL
    AND "acceptedAt" IS NOT NULL
  )
  OR
  (
    "status" <> 'ACCEPTED'
    AND "saleId" IS NULL
    AND "acceptedAt" IS NULL
  )
);

CREATE UNIQUE INDEX "offline_one_unresolved_authorization_per_device"
ON "PosOfflineAuthorization" ("deviceId")
WHERE "status" IN (
  'ISSUED',
  'RECONCILING',
  'SUSPENDED'
);

ALTER TABLE "PosOfflineAuthorization"
ADD CONSTRAINT "offline_authorization_device_fk"
FOREIGN KEY ("deviceId")
REFERENCES "PosDevice" ("id")
ON DELETE RESTRICT;

ALTER TABLE "PosOfflineAuthorization"
ADD CONSTRAINT "offline_authorization_location_fk"
FOREIGN KEY ("locationId")
REFERENCES "Location" ("id")
ON DELETE RESTRICT;

ALTER TABLE "PosOfflineAuthorization"
ADD CONSTRAINT "offline_authorization_shift_fk"
FOREIGN KEY ("shiftId")
REFERENCES "PosShift" ("id")
ON DELETE RESTRICT;

ALTER TABLE "PosOfflineAuthorization"
ADD CONSTRAINT "offline_authorization_cashier_fk"
FOREIGN KEY ("cashierId")
REFERENCES "User" ("id")
ON DELETE RESTRICT;

ALTER TABLE "PosOfflineAuthorization"
ADD CONSTRAINT "offline_authorization_issuer_fk"
FOREIGN KEY ("issuedById")
REFERENCES "User" ("id")
ON DELETE RESTRICT;

ALTER TABLE "PosOfflineAuthorization"
ADD CONSTRAINT "offline_authorization_reconciler_fk"
FOREIGN KEY ("reconciledById")
REFERENCES "User" ("id")
ON DELETE RESTRICT;

ALTER TABLE "PosOfflineAllocation"
ADD CONSTRAINT "offline_allocation_variant_fk"
FOREIGN KEY ("variantId")
REFERENCES "ProductVariant" ("id")
ON DELETE RESTRICT;

ALTER TABLE "PosOfflineTransaction"
ADD CONSTRAINT "offline_transaction_device_fk"
FOREIGN KEY ("deviceId")
REFERENCES "PosDevice" ("id")
ON DELETE RESTRICT;

ALTER TABLE "PosOfflineTransaction"
ADD CONSTRAINT "offline_transaction_sale_fk"
FOREIGN KEY ("saleId")
REFERENCES "PosSale" ("id")
ON DELETE RESTRICT;


-- R10_3D25_INDEPENDENT_OFFLINE_RESERVATION

ALTER TABLE "StockBalance"
ADD COLUMN "reservedOffline" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "StockBalance"
ADD CONSTRAINT "StockBalance_reservedOffline_nonnegative"
CHECK ("reservedOffline" >= 0);

CREATE FUNCTION "protect_offline_stock_reservation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  required_quantity BIGINT;
BEGIN

  SELECT COALESCE(
    SUM(
      a."allocatedQty" -
      a."consumedQty" -
      a."releasedQty"
    ),
    0
  )
  INTO required_quantity
  FROM "PosOfflineAllocation" a
  JOIN "PosOfflineAuthorization" h
    ON h."id" = a."authorizationId"
  WHERE h."locationId" = OLD."locationId"
    AND a."variantId" = OLD."variantId";

  IF TG_OP = 'DELETE' THEN

    IF required_quantity > 0
       OR OLD."reservedOffline" > 0 THEN
      RAISE EXCEPTION
        'Outstanding offline inventory prevents balance deletion';
    END IF;

    RETURN OLD;

  END IF;

  IF required_quantity > 0
     OR OLD."reservedOffline" > 0
     OR NEW."reservedOffline" > 0 THEN

    IF NEW."locationId" <> OLD."locationId"
       OR NEW."variantId" <> OLD."variantId" THEN

      RAISE EXCEPTION
        'Offline inventory prevents balance reassignment';

    END IF;

    IF NEW."reservedOffline" < required_quantity THEN

      RAISE EXCEPTION
        'Outstanding offline inventory cannot be released';

    END IF;

    IF NEW."onHand" <
       NEW."reservedOnline" +
       NEW."reservedReplenish" +
       NEW."reservedOffline" +
       NEW."quarantined" +
       NEW."safetyBuffer" THEN

      RAISE EXCEPTION
        'Stock movement compromises protected inventory';

    END IF;

  END IF;

  RETURN NEW;

END;
$$;

CREATE TRIGGER "protect_offline_stock_reservation_trigger"
BEFORE UPDATE OR DELETE
ON "StockBalance"
FOR EACH ROW
EXECUTE FUNCTION "protect_offline_stock_reservation"();


-- R10_3D25_DURABLE_EXCEPTIONS

CREATE TYPE "PosOfflineExceptionStatus"
AS ENUM ('OPEN', 'RESOLVED');

CREATE TABLE "PosOfflineException" (
  "id" UUID NOT NULL,
  "authorizationId" UUID NOT NULL,
  "locationId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "localSaleId" UUID NOT NULL,
  "sequence" INTEGER NOT NULL,
  "payloadHash" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "reason" TEXT NOT NULL,
  "status" "PosOfflineExceptionStatus"
    NOT NULL DEFAULT 'OPEN',
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "firstReceivedAt" TIMESTAMP(3)
    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastReceivedAt" TIMESTAMP(3)
    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  "resolvedById" UUID,
  "resolutionNote" TEXT,
  "acceptedSaleId" UUID,

  CONSTRAINT "PosOfflineException_pkey"
    PRIMARY KEY ("id"),

  CONSTRAINT "PosOfflineException_sequence_check"
    CHECK ("sequence" > 0),

  CONSTRAINT "PosOfflineException_attempts_check"
    CHECK ("attempts" > 0),

  CONSTRAINT "PosOfflineException_resolution_check"
    CHECK (
      (
        "status" = 'OPEN'
        AND "resolvedAt" IS NULL
        AND "acceptedSaleId" IS NULL
      )
      OR
      (
        "status" = 'RESOLVED'
        AND "resolvedAt" IS NOT NULL
        AND "acceptedSaleId" IS NOT NULL
      )
    ),

  CONSTRAINT "PosOfflineException_authorization_fkey"
    FOREIGN KEY ("authorizationId")
    REFERENCES "PosOfflineAuthorization"("id")
    ON DELETE RESTRICT,

  CONSTRAINT "PosOfflineException_acceptedSale_fkey"
    FOREIGN KEY ("acceptedSaleId")
    REFERENCES "PosSale"("id")
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX
"PosOfflineException_authorizationId_localSaleId_payloadHash_key"
ON "PosOfflineException"(
  "authorizationId",
  "localSaleId",
  "payloadHash"
);

CREATE INDEX
"PosOfflineException_authorizationId_status_idx"
ON "PosOfflineException"(
  "authorizationId",
  "status"
);

CREATE INDEX
"PosOfflineException_locationId_status_lastReceivedAt_idx"
ON "PosOfflineException"(
  "locationId",
  "status",
  "lastReceivedAt"
);

CREATE INDEX
"PosOfflineException_deviceId_localSaleId_idx"
ON "PosOfflineException"(
  "deviceId",
  "localSaleId"
);
