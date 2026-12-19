BEGIN;

-- Use the approved database-managed cutover, not a historical deployment date.
CREATE FUNCTION r22e_accounting_cutover()
RETURNS timestamp(3) LANGUAGE plpgsql STABLE AS $$
DECLARE v jsonb; raw text; result timestamp(3);
BEGIN
 SELECT "value"->'values' INTO v FROM "EnterprisePolicy" WHERE "code"='R22_RUNTIME_CONFIGURATION';
 IF v->>'R12_ACCOUNTING_POSTING_ENABLED' IS DISTINCT FROM 'true' THEN RETURN NULL; END IF;
 raw:=v->>'R12_ACCOUNTING_CUTOVER_AT';
 IF raw IS NULL OR raw !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' THEN RETURN NULL; END IF;
 result:=(raw::timestamptz AT TIME ZONE 'UTC')::timestamp(3);
 IF result>(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') THEN RETURN NULL; END IF;
 RETURN result;
END;
$$;

-- Preserve existing documents. Validate the current cutover on new records only.
ALTER TABLE "R12OperationalReconciliationEvidence" DROP CONSTRAINT "R12H_evidence_cutover";
CREATE FUNCTION r22e_require_current_cutover()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF r22e_accounting_cutover() IS NULL OR NEW."cutoverAt" IS DISTINCT FROM r22e_accounting_cutover() THEN
  RAISE EXCEPTION 'Current approved accounting cutover required';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER r22e_reconciliation_cutover BEFORE INSERT ON "R12OperationalReconciliationEvidence"
FOR EACH ROW EXECUTE FUNCTION r22e_require_current_cutover();

CREATE FUNCTION r22e_replace_once(body text,anchor text,replacement text)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 IF body IS NULL OR length(body)-length(replace(body,anchor,''))<>length(anchor) THEN
  RAISE EXCEPTION 'R22-E exact function anchor mismatch: %',left(anchor,120);
 END IF;
 RETURN replace(body,anchor,replacement);
END;
$$;

CREATE OR REPLACE VIEW "R12OpeningReconciliationCoverage" AS
WITH roles("accountRole") AS (
 VALUES ('RETAIL_CASH'),('RETAIL_CARD_CLEARING'),('RETAIL_OTHER_CLEARING'),
 ('RETAIL_SETTLEMENT_BANK'),('ACCOUNTS_RECEIVABLE'),('PETTY_CASH'),('ACCOUNTS_PAYABLE'),
 ('GOODS_RECEIVED_NOT_INVOICED'),('CUSTOMER_CREDIT_LIABILITY'),('RETAIL_REFUND_LIABILITY'),('LANDED_COST_PAYABLE')
)
SELECT l.id AS "locationId",l.code AS "locationCode",l.name AS "locationName",r."accountRole",
 r22e_accounting_cutover()::timestamp without time zone AS "cutoverAt",
 (SELECT count(*)::integer FROM "R12OperationalReconciliationEvidence" e
  WHERE e."locationId"=l.id AND e."accountRole"=r."accountRole" AND e."cutoverAt"=r22e_accounting_cutover()) AS "evidenceCount",
 FALSE AS "operationalSourceCertified",
 'OPERATIONAL_RECONCILIATION_REQUIRED'::text AS "status"
FROM "Location" l CROSS JOIN roles r WHERE l.active=TRUE;

CREATE OR REPLACE VIEW "R12CutoverEconomicEventRegister" AS
SELECT e.*,
 CASE WHEN r22e_accounting_cutover() IS NULL THEN 'UNCONFIGURED'
      WHEN e."eventAt"<r22e_accounting_cutover() THEN 'HISTORICAL' ELSE 'PROSPECTIVE' END AS "cutoverScope",
 EXISTS (SELECT 1 FROM "R12AccountingPostedEvent" p
   WHERE p."locationId"=e."locationId" AND p."eventType"=e."eventType" AND p."sourceId"=e."sourceId") AS "authoritativelyPosted",
 EXISTS (SELECT 1 FROM "R12VerifiedHistoricalMatch" h
   WHERE h."locationId"=e."locationId" AND h."eventType"=e."eventType" AND h."sourceId"=e."sourceId") AS "verifiedHistoricalMatch"
FROM "R12AccountingEventRegister" e;

CREATE OR REPLACE VIEW "R12FinalReconciliationReadiness" AS
WITH coverage AS (
 SELECT "locationId",count(*)::integer AS "requiredRoles" FROM "R12OpeningReconciliationCoverage" GROUP BY "locationId"
), documents AS (
 SELECT "locationId",count(DISTINCT "accountRole") FILTER (
 WHERE "documentReviewStatus"='REVIEWED' AND "difference"=0 AND "currentCutoverLedgerBalance"="ledgerBalance"
 AND "cutoverAt"=r22e_accounting_cutover()
 AND "accountCode"=(SELECT (("value"->'values'->>'R12_ACCOUNTING_ACCOUNT_MAP')::jsonb->("R12ReconciliationDocumentRegister"."locationId"::text)->>"R12ReconciliationDocumentRegister"."accountRole") FROM "EnterprisePolicy" WHERE code='R22_RUNTIME_CONFIGURATION'))::integer AS "documentReviewedRoles"
 FROM "R12ReconciliationDocumentRegister" GROUP BY "locationId"
), events AS (
 SELECT "locationId",
 count(*) FILTER (WHERE "cutoverScope"='HISTORICAL' AND NOT "authoritativelyPosted" AND NOT "verifiedHistoricalMatch")::integer AS "unresolvedHistoricalEvents",
 count(*) FILTER (WHERE "cutoverScope"='PROSPECTIVE' AND NOT "authoritativelyPosted")::integer AS "unpostedProspectiveEvents"
 FROM "R12CutoverEconomicEventRegister" GROUP BY "locationId"
)
SELECT l.id AS "locationId",l.code AS "locationCode",
 COALESCE(c."requiredRoles",0) AS "requiredOpeningRoles",
 COALESCE(d."documentReviewedRoles",0) AS "documentReviewedRoles",
 COALESCE(e."unresolvedHistoricalEvents",0) AS "unresolvedHistoricalEvents",
 COALESCE(e."unpostedProspectiveEvents",0) AS "unpostedProspectiveEvents",
 FALSE AS "operationalBalancesCertified",FALSE AS "financialCompletionAuthorized",FALSE AS "automaticClosure"
FROM "Location" l LEFT JOIN coverage c ON c."locationId"=l.id
LEFT JOIN documents d ON d."locationId"=l.id LEFT JOIN events e ON e."locationId"=l.id WHERE l.active=TRUE;

-- Explicit owner decisions are distinct from independent review. No user, journal,
-- opening value, historical document or configuration is created by this migration.
CREATE TABLE "R22FinancialOwnerDecision"(
 "scope" text NOT NULL CHECK ("scope" IN ('OPENING_JOURNAL_POST','DOCUMENT_REVIEW','HISTORICAL_MATCH')),
 "recordId" uuid NOT NULL,
 "ownerId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
 "runtimeVersion" integer NOT NULL CHECK ("runtimeVersion">0),
 "cutoverAt" timestamp(3) NOT NULL,
 "documentReference" text NOT NULL CHECK (length(btrim("documentReference")) BETWEEN 3 AND 200),
 "note" text NOT NULL CHECK (length(btrim("note")) BETWEEN 20 AND 1000),
 "reason" text NOT NULL CHECK (length(btrim("reason")) BETWEEN 10 AND 500),
 "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY ("scope","recordId")
);

CREATE FUNCTION r22e_sole_owner(p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT count(DISTINCT u.id)=1 AND bool_or(u.id=p_actor) IS TRUE
 FROM "User" u JOIN "UserRole" ur ON ur."userId"=u.id JOIN "Role" r ON r.id=ur."roleId"
 WHERE u.status::text='ACTIVE' AND r.code='SUPER_ADMIN'
$$;

CREATE FUNCTION r22e_owner_decision_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE policy RECORD; review RECORD; v RECORD; e RECORD; c "R12FinanceCompletionCase"%ROWTYPE; classes jsonb; maps jsonb;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Financial owner decision evidence is immutable'; END IF;
 IF NOT r22e_sole_owner(NEW."ownerId") THEN RAISE EXCEPTION 'Sole active owner required'; END IF;
 SELECT "version","value"->'values' AS vals INTO STRICT policy FROM "EnterprisePolicy"
 WHERE "code"='R22_RUNTIME_CONFIGURATION' FOR SHARE;
 IF NEW."runtimeVersion"<>policy.version OR r22e_accounting_cutover() IS NULL
    OR NEW."cutoverAt" IS DISTINCT FROM r22e_accounting_cutover() THEN
  RAISE EXCEPTION 'Approved accounting configuration changed';
 END IF;
 IF NEW.scope='OPENING_JOURNAL_POST' THEN
  SELECT * INTO STRICT review FROM "R12AccountingPostingReview" WHERE id=NEW."recordId" FOR UPDATE;
  IF review."eventType"<>'INVENTORY_OPENING' OR review."cutoverAt" IS DISTINCT FROM NEW."cutoverAt"
    OR EXISTS(SELECT 1 FROM "R12AccountingPostingDecision" WHERE "reviewId"=review.id) THEN
   RAISE EXCEPTION 'Pending opening inventory review required';
  END IF;
  SELECT * INTO STRICT v FROM "R12AccountingValuationEvidence"
  WHERE "costEventId"=review."sourceId" AND "locationId"=review."locationId" AND "eventType"='INVENTORY_OPENING';
  IF v."evidenceState"<>'EVIDENCE_PRESENT' OR v."createdAt" IS DISTINCT FROM review."eventAt"
     OR position('[OPENING_BALANCE_RECONCILED]' IN upper(NEW.note))=0
     OR position(lower(btrim(v."documentReference")) IN lower(NEW.note))=0 THEN
   RAISE EXCEPTION 'Verified opening authorization and documented ledger reconciliation required';
  END IF;
  classes:=(policy.vals->>'R12_STATEMENT_ACCOUNT_CLASS_MAP')::jsonb;
  maps:=(policy.vals->>'R12_ACCOUNTING_ACCOUNT_MAP')::jsonb;
  IF classes->>(review."accountMap"->>'INVENTORY') IS DISTINCT FROM 'ASSET'
     OR classes->>(review."accountMap"->>'INVENTORY_OPENING_OFFSET') IS DISTINCT FROM 'EQUITY'
     OR NOT COALESCE((maps->(review."locationId"::text)) @> review."accountMap",FALSE)
     OR r12_accounting_mapped_lines(review."eventType",review."sourceId",review."locationId",review."accountMap") IS DISTINCT FROM review.lines THEN
   RAISE EXCEPTION 'Opening journal mapping, classification or evidence changed';
  END IF;
 ELSIF NEW.scope='DOCUMENT_REVIEW' THEN
  SELECT * INTO STRICT e FROM "R12OperationalReconciliationEvidence" WHERE id=NEW."recordId" FOR UPDATE;
  IF e."cutoverAt" IS DISTINCT FROM NEW."cutoverAt" OR e."ledgerBalance"<>e."operationalBalance"
     OR r12_h_ledger_balance(e."locationId",e."accountCode",e."cutoverAt")<>e."ledgerBalance"
     OR ((policy.vals->>'R12_ACCOUNTING_ACCOUNT_MAP')::jsonb->(e."locationId"::text)->>e."accountRole") IS DISTINCT FROM e."accountCode"
     OR EXISTS(SELECT 1 FROM "R12ReconciliationDocumentReview" WHERE "evidenceId"=e.id) THEN
   RAISE EXCEPTION 'Current matched documentary evidence required';
  END IF;
 ELSIF NEW.scope='HISTORICAL_MATCH' THEN
  SELECT * INTO STRICT c FROM "R12FinanceCompletionCase" WHERE id=NEW."recordId" FOR UPDATE;
  IF c.kind<>'HISTORICAL_MATCH' OR EXISTS(SELECT 1 FROM "R12FinanceCompletionDecision" WHERE "caseId"=c.id)
     OR NOT EXISTS(SELECT 1 FROM "R12AccountingEventRegister" h WHERE h."locationId"=c."locationId"
       AND h."eventType"=c."sourceType" AND h."sourceId"=c."sourceId" AND h."eventAt"<NEW."cutoverAt")
     OR NOT EXISTS(SELECT 1 FROM "FinanceJournal" j WHERE j.id=c."candidateJournalId" AND j."locationId"=c."locationId" AND j.status::text='POSTED' AND j."createdAt"<NEW."cutoverAt") THEN
   RAISE EXCEPTION 'Pending pre-cutover exact historical match required';
  END IF;
  IF r12_f4_validate_historical_match(c) IS DISTINCT FROM c.snapshot THEN
   RAISE EXCEPTION 'Historical journal snapshot changed';
  END IF;
 ELSE RAISE EXCEPTION 'Unsupported owner decision';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER r22e_owner_decision_immutable BEFORE INSERT OR UPDATE OR DELETE ON "R22FinancialOwnerDecision"
FOR EACH ROW EXECUTE FUNCTION r22e_owner_decision_guard();

CREATE FUNCTION r22e_financial_owner_evidence(p_scope text,p_record uuid,p_actor uuid,p_note text,p_reference text)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT r22e_sole_owner(p_actor) AND EXISTS(
  SELECT 1 FROM "R22FinancialOwnerDecision" d
  JOIN "EnterprisePolicy" p ON p.code='R22_RUNTIME_CONFIGURATION' AND p.version=d."runtimeVersion"
  WHERE d.scope=p_scope AND d."recordId"=p_record AND d."ownerId"=p_actor
   AND d."cutoverAt"=r22e_accounting_cutover() AND d.note=p_note
   AND (p_reference IS NULL OR d."documentReference"=p_reference)
 )
$$;

-- Preserve the original posting/period/source/valuation/duplicate/reconciliation guards.
-- Replace only the explicitly scoped actor-separation predicates.
DO $patch$
DECLARE f text; old text; replacement text; matches integer;
BEGIN
 f:=pg_get_functiondef(to_regprocedure('r12_accounting_decision_guard()'));
 f:=r22e_replace_once(f,$a$IF NEW."decidedById" = r."preparedById" THEN$a$,
 $b$IF NEW."decidedById" = r."preparedById" AND NOT (NEW."decision"='POSTED' AND r."eventType"='INVENTORY_OPENING' AND r22e_financial_owner_evidence('OPENING_JOURNAL_POST',r.id,NEW."decidedById",NEW.note,NULL)) THEN$b$);
 f:=r22e_replace_once(f,$a$IF NEW."decidedById" = e."actorId" THEN$a$,
 $b$IF NEW."decidedById" = e."actorId" AND NOT (r."eventType"='INVENTORY_OPENING' AND r22e_financial_owner_evidence('OPENING_JOURNAL_POST',r.id,NEW."decidedById",NEW.note,NULL)) THEN$b$);
 EXECUTE f;

 f:=pg_get_functiondef(to_regprocedure('r12_f5_valuation_posting_guard()'));
 SELECT count(*),min(m[1]) INTO matches,old FROM regexp_matches(f,
 $rx$(IF[[:space:]]+NEW[.]"decidedById"[[:space:]]*=[[:space:]]*v[.]"requestedBy"[[:space:]]+OR[[:space:]]+NEW[.]"decidedById"[[:space:]]*=[[:space:]]*v[.]"approvedBy"[[:space:]]+OR[[:space:]]+NEW[.]"decidedById"[[:space:]]*=[[:space:]]*v[.]"actorId"[[:space:]]+THEN)$rx$,'g') AS q(m);
 IF matches<>1 THEN RAISE EXCEPTION 'Unexpected valuation independent actor comparison: %',matches; END IF;
 replacement:=$b$IF (NEW."decidedById"=v."requestedBy" OR NEW."decidedById"=v."approvedBy" OR NEW."decidedById"=v."actorId") AND NOT (r."eventType"='INVENTORY_OPENING' AND r22e_financial_owner_evidence('OPENING_JOURNAL_POST',r.id,NEW."decidedById",NEW.note,NULL)) THEN$b$;
 EXECUTE r22e_replace_once(f,old,replacement);

 f:=pg_get_functiondef(to_regprocedure('r12_i_document_review_guard()'));
 EXECUTE r22e_replace_once(f,$a$IF NEW."reviewedById" = e."preparedById" THEN$a$,
 $b$IF NEW."reviewedById" = e."preparedById" AND NOT (NEW."decision"='REVIEWED' AND r22e_financial_owner_evidence('DOCUMENT_REVIEW',e.id,NEW."reviewedById",NEW.note,NEW."documentReference")) THEN$b$);

 f:=pg_get_functiondef(to_regprocedure('r12_f4_decision_guard()'));
 EXECUTE r22e_replace_once(f,$a$IF NEW."decidedById" = c."preparedById" THEN$a$,
 $b$IF NEW."decidedById" = c."preparedById" AND NOT (NEW."decision"='ACCEPTED' AND c.kind='HISTORICAL_MATCH' AND r22e_financial_owner_evidence('HISTORICAL_MATCH',c.id,NEW."decidedById",NEW.note,NEW."documentReference")) THEN$b$);
END;
$patch$;
DROP FUNCTION r22e_replace_once(text,text,text);

COMMIT;
