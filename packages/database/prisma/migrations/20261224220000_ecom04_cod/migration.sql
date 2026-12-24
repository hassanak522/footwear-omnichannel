BEGIN;
CREATE TABLE "EcomDeliveryPolicy" (
 "businessId" UUID PRIMARY KEY REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "version" INTEGER NOT NULL CHECK ("version">0),
 "rules" JSONB NOT NULL CHECK (jsonb_typeof("rules")='object'),
 "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "EcomCod" (
 "orderId" UUID PRIMARY KEY REFERENCES "EcomOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "policyVersion" INTEGER NOT NULL CHECK ("policyVersion">=0),
 "rule" TEXT NOT NULL,
 "state" TEXT NOT NULL DEFAULT 'STANDARD',
 "requested" DECIMAL(16,2) NOT NULL DEFAULT 0,
 "credited" DECIMAL(16,2) NOT NULL DEFAULT 0,
 "receiptKey" TEXT UNIQUE,
 "refundKey" TEXT UNIQUE,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CHECK ("requested">=0 AND "credited">=0 AND "credited"<="requested"),
 CHECK (
 ("state"='STANDARD' AND "requested"=0 AND "credited"=0 AND "receiptKey" IS NULL AND "refundKey" IS NULL) OR
 ("state"='REQUESTED' AND "requested">0 AND "credited"=0 AND "receiptKey" IS NULL AND "refundKey" IS NULL) OR
 ("state"='VERIFIED' AND "credited"="requested" AND "requested">0 AND "receiptKey" IS NOT NULL AND "refundKey" IS NULL) OR
 ("state"='REFUNDED' AND "requested">0 AND "credited"=0 AND "receiptKey" IS NOT NULL AND "refundKey" IS NOT NULL)
 )
);
COMMIT;
