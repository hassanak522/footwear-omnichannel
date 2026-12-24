BEGIN;
CREATE TABLE "EcomClose" (
 "id" UUID PRIMARY KEY,
 "businessId" UUID NOT NULL REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "startAt" TIMESTAMP(3) NOT NULL,
 "endAt" TIMESTAMP(3) NOT NULL,
 "cadence" TEXT NOT NULL CHECK ("cadence" IN ('WEEKLY','MONTHLY','QUARTERLY')),
 "reserveBps" INTEGER NOT NULL CHECK ("reserveBps" BETWEEN 0 AND 10000),
 "snapshot" JSONB NOT NULL,
 "state" TEXT NOT NULL CHECK ("state" IN ('PENDING','APPROVED','REJECTED')),
 "slot" TEXT,
 "makerId" UUID NOT NULL,
 "reviewerId" UUID,
 "reason" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "reviewedAt" TIMESTAMP(3),
 FOREIGN KEY ("businessId","makerId") REFERENCES "EcomMember"("businessId","id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY ("businessId","reviewerId") REFERENCES "EcomMember"("businessId","id") ON DELETE RESTRICT ON UPDATE CASCADE,
 UNIQUE ("businessId","slot"),
 CHECK ("startAt"<"endAt"),
 CHECK ("makerId" IS DISTINCT FROM "reviewerId"),
 CHECK (("state"='PENDING')=("reviewerId" IS NULL)),
 CHECK (("state"='PENDING')=("reviewedAt" IS NULL)),
 CHECK (("state"='PENDING')=("reason" IS NULL)),
 CHECK (CASE WHEN state='REJECTED' THEN slot IS NULL WHEN state='PENDING' THEN slot IS NOT DISTINCT FROM 'OPEN' ELSE slot IS NOT DISTINCT FROM id::text END)
);
CREATE INDEX "EcomClose_businessId_state_endAt_idx" ON "EcomClose"("businessId","state","endAt");
CREATE FUNCTION "ecom06b_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='EcomVoucher' THEN
  IF NEW.state<>'REJECTED' AND EXISTS (SELECT 1 FROM public."EcomClose"
    WHERE "businessId"=NEW."businessId" AND state='APPROVED' AND "endAt">NEW."effectiveAt")
  THEN RAISE EXCEPTION 'Period closed'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Closing history is permanent'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.state<>'PENDING' THEN RAISE EXCEPTION 'Submit close first'; END IF;
 ELSIF OLD.state<>'PENDING' OR NEW.state='PENDING' OR
  (to_jsonb(NEW)-ARRAY['state','slot','reviewerId','reason','reviewedAt']) IS DISTINCT FROM
  (to_jsonb(OLD)-ARRAY['state','slot','reviewerId','reason','reviewedAt'])
 THEN RAISE EXCEPTION 'Closing record locked'; END IF;
 IF NEW.state='APPROVED' AND (EXISTS (SELECT 1 FROM public."EcomVoucher" WHERE "businessId"=NEW."businessId" AND state='PENDING' AND "effectiveAt"<NEW."endAt")
  OR EXISTS (SELECT 1 FROM public."EcomClose" WHERE "businessId"=NEW."businessId" AND state='APPROVED' AND "endAt">NEW."startAt"))
 THEN RAISE EXCEPTION 'Pending vouchers or overlapping close'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER "ecom06b_close" BEFORE INSERT OR UPDATE OR DELETE ON "EcomClose" FOR EACH ROW EXECUTE FUNCTION "ecom06b_guard"();
CREATE TRIGGER "ecom06b_period" BEFORE INSERT OR UPDATE ON "EcomVoucher" FOR EACH ROW EXECUTE FUNCTION "ecom06b_guard"();
COMMIT;
