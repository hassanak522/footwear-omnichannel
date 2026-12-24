BEGIN;
CREATE TABLE "EcomReturnPolicy" (
 "businessId" UUID PRIMARY KEY REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "version" INTEGER NOT NULL CHECK ("version">0),
 "refundDays" INTEGER NOT NULL CHECK ("refundDays" BETWEEN 0 AND 365),
 "exchangeDays" INTEGER NOT NULL CHECK ("exchangeDays" BETWEEN 0 AND 365),
 "sendDays" INTEGER NOT NULL CHECK ("sendDays" BETWEEN 1 AND 90),
 "branch" BOOLEAN NOT NULL,
 "courier" BOOLEAN NOT NULL,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CHECK ("branch" OR "courier")
);
CREATE TABLE "EcomReturnCase" (
 "id" UUID PRIMARY KEY,
 "reference" TEXT NOT NULL UNIQUE,
 "lineId" UUID NOT NULL REFERENCES "EcomOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "kind" TEXT NOT NULL CHECK ("kind" IN ('REFUND','EXCHANGE')),
 "quantity" INTEGER NOT NULL CHECK ("quantity">0),
 "replacementSku" TEXT,
 "reason" TEXT NOT NULL,
 "policy" JSONB NOT NULL,
 "status" TEXT NOT NULL CHECK ("status" IN ('REQUESTED','APPROVED','ROUTED','DECLARED','RECEIVED','INSPECTED','REJECTED','DECLINED','EXPIRED','AUTHORIZED')),
 "version" INTEGER NOT NULL CHECK ("version">0),
 "deadline" TIMESTAMP(3),
 "route" TEXT CHECK ("route" IN ('BRANCH','COURIER')),
 "branchCode" TEXT,
 "tracking" TEXT,
 "declaredAt" TIMESTAMP(3),
 "receivedAt" TIMESTAMP(3),
 "received" INTEGER NOT NULL DEFAULT 0 CHECK ("received" BETWEEN 0 AND "quantity"),
 "sellable" INTEGER NOT NULL DEFAULT 0,
 "damaged" INTEGER NOT NULL DEFAULT 0,
 "quarantine" INTEGER NOT NULL DEFAULT 0,
 "authorized" INTEGER NOT NULL DEFAULT 0,
 "refundLimit" DECIMAL(16,2) NOT NULL DEFAULT 0,
 "postedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CHECK ("sellable">=0 AND "damaged">=0 AND "quarantine">=0 AND "sellable"+"damaged"+"quarantine"<="received"),
 CHECK ("authorized" BETWEEN 0 AND "received" AND "refundLimit">=0),
 CHECK (("kind"='EXCHANGE')=("replacementSku" IS NOT NULL)),
 CHECK (("route" IS NOT DISTINCT FROM 'BRANCH')=("branchCode" IS NOT NULL)),
 CHECK ("postedAt" IS NULL OR "status"='AUTHORIZED')
);
CREATE INDEX "EcomReturnCase_lineId_status_idx" ON "EcomReturnCase"("lineId","status");
CREATE INDEX "EcomReturnCase_status_createdAt_idx" ON "EcomReturnCase"("status","createdAt");
COMMIT;
