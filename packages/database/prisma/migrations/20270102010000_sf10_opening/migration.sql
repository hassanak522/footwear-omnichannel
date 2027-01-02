BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path=public,pg_catalog;
CREATE TABLE "WFOpeningCash" (
 "journalId" uuid PRIMARY KEY REFERENCES "FinanceJournal"(id),
 "locationId" uuid UNIQUE NOT NULL REFERENCES "Location"(id),
 "accountCode" varchar(32) NOT NULL,
 "amount" numeric(14,2) NOT NULL CHECK ("amount">0),
 "evidence" varchar(160) NOT NULL CHECK(length(trim("evidence"))>=3),
 "verifiedBy" uuid NOT NULL REFERENCES "User"(id),
 "verifiedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION wf_opening_cash_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Opening cash records are immutable'; END IF;
 IF NOT EXISTS (
   SELECT 1 FROM "FinanceJournal" j JOIN "FinanceJournalLine" l ON l."journalId"=j.id
   WHERE j.id=NEW."journalId" AND j."locationId"=NEW."locationId" AND j."createdById"=NEW."verifiedBy"
   AND j.status='POSTED' AND j."sourceType"='WF_CLIENT_OPEN_06' AND l."accountCode"=NEW."accountCode"
   AND l.debit=NEW.amount AND l.credit=0
 ) OR r12_petty_cash_balance(NEW."locationId") IS DISTINCT FROM 0 THEN
  RAISE EXCEPTION 'Opening petty cash requires a matching journal and unused cash balance';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER wf_opening_cash_validate BEFORE INSERT OR UPDATE OR DELETE ON "WFOpeningCash"
 FOR EACH ROW EXECUTE FUNCTION wf_opening_cash_check();

-- Keep the existing function identity for views and use a copy of the installed calculation.
DO $copy$
DECLARE original text;
BEGIN
 SELECT prosrc INTO STRICT original FROM pg_proc
 WHERE oid='public.r12_petty_cash_balance(uuid)'::regprocedure AND prolang=(SELECT oid FROM pg_language WHERE lanname='sql')
 AND proargnames[1]='p_location' AND NOT prosecdef AND proconfig IS NULL;
 IF original NOT LIKE '%R12ExpensePosting%' OR original NOT LIKE '%R12PettyCashAdjustment%' OR
    original NOT LIKE '%R12ExpenseReversalRegister%' OR original LIKE '%WFOpeningCash%' THEN
  RAISE EXCEPTION 'Unexpected petty cash definition';
 END IF;
 EXECUTE format('CREATE FUNCTION public.wf_cash_movements_10(p_location uuid) RETURNS numeric LANGUAGE sql VOLATILE AS %L',original);
END;
$copy$;
CREATE OR REPLACE FUNCTION r12_petty_cash_balance(p_location uuid)
RETURNS numeric LANGUAGE sql VOLATILE AS $$
 SELECT public.wf_cash_movements_10(p_location)+COALESCE((
  SELECT c.amount FROM public."WFOpeningCash" c JOIN public."FinanceJournal" j ON j.id=c."journalId"
  WHERE c."locationId"=p_location AND j.status='POSTED'
 ),0);
$$;
COMMIT;
