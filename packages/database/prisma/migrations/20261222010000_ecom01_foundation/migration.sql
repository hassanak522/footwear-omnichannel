BEGIN;

-- CreateEnum
CREATE TYPE "EcomMemberRole" AS ENUM ('FOOTWEAR_PARTNER', 'OPERATING_PARTNER');

-- CreateTable
CREATE TABLE "EcomBusiness" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PKR',
    "active" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EcomBusiness_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomMember" (
    "id" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "EcomMemberRole" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "authVersion" INTEGER NOT NULL DEFAULT 1,
    "failedLogins" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EcomMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomProfitPolicy" (
    "id" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "footwearPartnerBps" INTEGER NOT NULL DEFAULT 6000,
    "operatingPartnerBps" INTEGER NOT NULL DEFAULT 4000,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "version" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomProfitPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomSession" (
    "id" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "authVersion" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomAuditEvent" (
    "id" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "actorId" UUID,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomAuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EcomBusiness_code_key" ON "EcomBusiness"("code");

-- CreateIndex
CREATE UNIQUE INDEX "EcomMember_email_key" ON "EcomMember"("email");

-- CreateIndex
CREATE INDEX "EcomMember_businessId_active_idx" ON "EcomMember"("businessId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "EcomMember_businessId_role_key" ON "EcomMember"("businessId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "EcomMember_businessId_id_key" ON "EcomMember"("businessId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "EcomProfitPolicy_businessId_version_key" ON "EcomProfitPolicy"("businessId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "EcomProfitPolicy_businessId_effectiveFrom_key" ON "EcomProfitPolicy"("businessId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "EcomSession_tokenHash_key" ON "EcomSession"("tokenHash");

-- CreateIndex
CREATE INDEX "EcomSession_memberId_expiresAt_idx" ON "EcomSession"("memberId", "expiresAt");

-- CreateIndex
CREATE INDEX "EcomAuditEvent_businessId_createdAt_idx" ON "EcomAuditEvent"("businessId", "createdAt");

-- CreateIndex
CREATE INDEX "EcomAuditEvent_businessId_entityType_entityId_idx" ON "EcomAuditEvent"("businessId", "entityType", "entityId");

-- AddForeignKey
ALTER TABLE "EcomMember" ADD CONSTRAINT "EcomMember_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcomProfitPolicy" ADD CONSTRAINT "EcomProfitPolicy_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcomSession" ADD CONSTRAINT "EcomSession_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "EcomMember"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcomAuditEvent" ADD CONSTRAINT "EcomAuditEvent_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcomAuditEvent" ADD CONSTRAINT "EcomAuditEvent_businessId_actorId_fkey" FOREIGN KEY ("businessId", "actorId") REFERENCES "EcomMember"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ECOM-01 business integrity controls

ALTER TABLE "EcomProfitPolicy"
ADD CONSTRAINT "EcomProfitPolicy_valid_shares"
CHECK (
  "footwearPartnerBps" >= 0
  AND "operatingPartnerBps" >= 0
  AND "footwearPartnerBps" <= 10000
  AND "operatingPartnerBps" <= 10000
  AND "footwearPartnerBps" + "operatingPartnerBps" = 10000
  AND "version" > 0
);

ALTER TABLE "EcomProfitPolicy"
ADD CONSTRAINT "EcomProfitPolicy_valid_period"
CHECK (
  "effectiveTo" IS NULL OR "effectiveTo" > "effectiveFrom"
);

CREATE UNIQUE INDEX "EcomProfitPolicy_one_open_period"
ON "EcomProfitPolicy" ("businessId")
WHERE "effectiveTo" IS NULL;

ALTER TABLE "EcomMember"
ADD CONSTRAINT "EcomMember_valid_identity"
CHECK (
  "email" = lower(btrim("email"))
  AND length("email") > 3
  AND "authVersion" > 0
  AND "failedLogins" >= 0
);

ALTER TABLE "EcomSession"
ADD CONSTRAINT "EcomSession_valid_expiry"
CHECK (
  "expiresAt" > "createdAt"
  AND "authVersion" > 0
);

CREATE FUNCTION "ecom01_protect_history"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'ECOM audit history is append-only';
END;
$$;

CREATE TRIGGER "EcomAuditEvent_append_only"
BEFORE UPDATE OR DELETE ON "EcomAuditEvent"
FOR EACH ROW EXECUTE FUNCTION "ecom01_protect_history"();

CREATE FUNCTION "ecom01_policy_period_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1 FROM "EcomBusiness"
  WHERE "id" = NEW."businessId"
  FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM "EcomProfitPolicy" p
    WHERE p."businessId" = NEW."businessId"
      AND p."id" <> NEW."id"
      AND (
        NEW."effectiveTo" IS NULL
        OR p."effectiveFrom" < NEW."effectiveTo"
      )
      AND (
        p."effectiveTo" IS NULL
        OR NEW."effectiveFrom" < p."effectiveTo"
      )
  ) THEN
    RAISE EXCEPTION 'Overlapping ECOM profit policy period';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "EcomProfitPolicy_period_guard"
BEFORE INSERT OR UPDATE ON "EcomProfitPolicy"
FOR EACH ROW EXECUTE FUNCTION "ecom01_policy_period_guard"();

COMMIT;
