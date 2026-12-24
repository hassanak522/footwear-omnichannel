BEGIN;
CREATE TABLE "EcomVoucher" (
 "id" UUID PRIMARY KEY,
 "businessId" UUID NOT NULL REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "kind" TEXT NOT NULL,
 "source" TEXT NOT NULL,
 "claim" TEXT,
 "effectiveAt" TIMESTAMP(3) NOT NULL,
 "memo" TEXT NOT NULL,
 "evidence" JSONB NOT NULL,
 "state" TEXT NOT NULL CHECK ("state" IN ('PENDING','APPROVED','REJECTED')),
 "makerId" UUID NOT NULL,
 "reviewerId" UUID,
 "decision" TEXT,
 "reviewedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("businessId","makerId") REFERENCES "EcomMember"("businessId","id") ON DELETE RESTRICT ON UPDATE CASCADE,
 FOREIGN KEY ("businessId","reviewerId") REFERENCES "EcomMember"("businessId","id") ON DELETE RESTRICT ON UPDATE CASCADE,
 UNIQUE ("businessId","claim"),
 CHECK ("reviewerId" IS DISTINCT FROM "makerId"),
 CHECK (("state"='PENDING')=("reviewerId" IS NULL)),
 CHECK (("state"='PENDING')=("reviewedAt" IS NULL)),
 CHECK (("state"='PENDING')=("decision" IS NULL)),
 CHECK (CASE WHEN "state"='REJECTED' THEN "claim" IS NULL ELSE "claim" IS NOT DISTINCT FROM "source" END)
);
CREATE INDEX "EcomVoucher_businessId_state_effectiveAt_idx" ON "EcomVoucher"("businessId","state","effectiveAt");
CREATE TABLE "EcomJournalPair" (
 "voucherId" UUID NOT NULL REFERENCES "EcomVoucher"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "position" INTEGER NOT NULL CHECK ("position">=0),
 "debit" TEXT NOT NULL,
 "credit" TEXT NOT NULL,
 "amount" DECIMAL(26,6) NOT NULL CHECK ("amount">0 AND "amount"<>'NaN'::numeric),
 PRIMARY KEY ("voucherId","position"),
 CHECK ("debit"<>"credit")
);
CREATE FUNCTION "ecom06a_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Financial history is permanent'; END IF;
 IF TG_TABLE_NAME='EcomJournalPair' THEN
  IF TG_OP<>'INSERT' OR NOT EXISTS (SELECT 1 FROM public."EcomVoucher" WHERE id=NEW."voucherId" AND state='PENDING' FOR UPDATE)
  THEN RAISE EXCEPTION 'Journal is locked'; END IF;
 ELSIF TG_OP='INSERT' THEN
  IF NEW.state<>'PENDING' THEN RAISE EXCEPTION 'Submit before review'; END IF;
 ELSE
  IF OLD.state<>'PENDING' OR NEW.state='PENDING' OR
   (to_jsonb(NEW)-ARRAY['state','claim','reviewerId','decision','reviewedAt']) IS DISTINCT FROM
   (to_jsonb(OLD)-ARRAY['state','claim','reviewerId','decision','reviewedAt']) OR
   NOT EXISTS (SELECT 1 FROM public."EcomJournalPair" WHERE "voucherId"=OLD.id)
  THEN RAISE EXCEPTION 'Invalid financial decision'; END IF;
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER "ecom06a_voucher" BEFORE INSERT OR UPDATE OR DELETE ON "EcomVoucher" FOR EACH ROW EXECUTE FUNCTION "ecom06a_guard"();
CREATE TRIGGER "ecom06a_pair" BEFORE INSERT OR UPDATE OR DELETE ON "EcomJournalPair" FOR EACH ROW EXECUTE FUNCTION "ecom06a_guard"();
COMMIT;
