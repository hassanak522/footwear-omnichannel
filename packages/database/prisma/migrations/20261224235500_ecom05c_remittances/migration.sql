BEGIN;
CREATE TABLE "EcomRemittance" (
 "id" UUID PRIMARY KEY,
 "carrierId" UUID NOT NULL REFERENCES "EcomCarrier"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "statement" TEXT NOT NULL,
 "statementKey" TEXT UNIQUE,
 "bankKey" TEXT UNIQUE,
 "evidence" TEXT NOT NULL,
 "gross" DECIMAL(20,2) NOT NULL CHECK ("gross">=0),
 "charges" DECIMAL(20,2) NOT NULL CHECK ("charges">=0),
 "received" DECIMAL(20,2) NOT NULL CHECK ("received">=0),
 "state" TEXT NOT NULL CHECK ("state" IN ('PENDING','DISPUTED','VERIFIED','REJECTED')),
 "submittedBy" UUID NOT NULL,
 "reviewedBy" UUID,
 "reason" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "reviewedAt" TIMESTAMP(3),
 CHECK ("reviewedBy" IS DISTINCT FROM "submittedBy"),
 CHECK (("state" IN ('VERIFIED','REJECTED'))=("reviewedBy" IS NOT NULL)),
 CHECK (("reviewedAt" IS NULL)=("reviewedBy" IS NULL)),
 CHECK (("state"='REJECTED')=("statementKey" IS NULL)),
 CHECK (("received">0 AND "state"<>'REJECTED')=("bankKey" IS NOT NULL)),
 CHECK ("state"<>'VERIFIED' OR "gross"-"charges"="received")
);
CREATE TABLE "EcomRemittanceLine" (
 "batchId" UUID NOT NULL REFERENCES "EcomRemittance"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "orderId" UUID NOT NULL REFERENCES "EcomShipment"("orderId") ON DELETE RESTRICT ON UPDATE CASCADE,
 "claim" UUID UNIQUE CHECK ("claim" IS NULL OR "claim"="orderId"),
 "outcome" TEXT NOT NULL CHECK ("outcome" IN ('DELIVERED','RTO_ARRIVED')),
 "due" DECIMAL(16,2) NOT NULL CHECK ("due">=0),
 "collected" DECIMAL(16,2) NOT NULL CHECK ("collected">=0),
 "freight" DECIMAL(16,2) NOT NULL CHECK ("freight">=0),
 "rto" DECIMAL(16,2) NOT NULL CHECK ("rto">=0),
 "other" DECIMAL(16,2) NOT NULL CHECK ("other">=0),
 "note" TEXT NOT NULL,
 PRIMARY KEY ("batchId","orderId"),
 CHECK (("outcome"='DELIVERED' AND "rto"=0) OR ("outcome"='RTO_ARRIVED' AND "due"=0))
);
CREATE INDEX "EcomRemittance_carrierId_state_createdAt_idx" ON "EcomRemittance"("carrierId","state","createdAt");
CREATE INDEX "EcomRemittanceLine_orderId_idx" ON "EcomRemittanceLine"("orderId");
COMMIT;
