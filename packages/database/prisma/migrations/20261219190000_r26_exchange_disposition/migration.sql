BEGIN;

-- A disposition is documentary only: the full collection and the full
-- reimbursement have already occurred, with no executed merchandise exchange.
CREATE TABLE "R26ExchangeReleaseEvidence" (
 "releaseId" UUID PRIMARY KEY REFERENCES "PosFinancialCorrectionRelease"(id) DEFERRABLE INITIALLY DEFERRED,
 "correctionId" UUID NOT NULL UNIQUE REFERENCES "PosFinancialCorrection"(id),
 "eventId" UUID NOT NULL UNIQUE REFERENCES "PosFinancialCorrectionEconomicEvent"(id),
 "exchangeAttemptId" UUID NOT NULL UNIQUE REFERENCES "PosExchangeAttempt"(id),
 "counterJournalId" UUID NOT NULL UNIQUE REFERENCES "FinanceJournal"(id),
 "reviewedById" UUID NOT NULL REFERENCES "User"(id),
 "reviewedAt" TIMESTAMP(3) NOT NULL,
 "counterEventAt" TIMESTAMP(3) NOT NULL,
 "reviewReference" VARCHAR(200) NOT NULL CHECK(length(btrim("reviewReference"))>=5),
 "counterEvidenceReference" VARCHAR(200) NOT NULL CHECK(length(btrim("counterEvidenceReference"))>=5),
 "inventoryEvidenceReference" VARCHAR(200) NOT NULL CHECK(length(btrim("inventoryEvidenceReference"))>=5)
);

-- Single predicate for operational status; do not change the original attempt.
CREATE FUNCTION r26_exchange_reconciled(attempt_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(
  SELECT 1 FROM "R26ExchangeReleaseEvidence" q
  JOIN "PosFinancialCorrectionRelease" r ON r.id=q."releaseId" AND r."correctionId"=q."correctionId"
  JOIN "PosFinancialCorrectionPosting" p ON p."correctionId"=q."correctionId"
  JOIN "FinanceJournal" j ON j.id=q."counterJournalId" AND j.status='POSTED' AND j."reversedAt" IS NULL
  JOIN "FinanceJournal" o ON o.id=p."journalId" AND o.status='POSTED' AND o."reversedAt" IS NULL
  WHERE q."exchangeAttemptId"=attempt_id
 )
$$;

CREATE FUNCTION r26_exchange_disposition_issue(c_id uuid)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
 c "PosFinancialCorrection"%ROWTYPE;
 x "PosExchangeAttempt"%ROWTYPE;
 ev "PosFinancialCorrectionEconomicEvent"%ROWTYPE;
 ex "PosFinancialCorrectionExecution"%ROWTYPE;
 p "PosFinancialCorrectionPosting"%ROWTYPE;
 j "FinanceJournal"%ROWTYPE;
 sh "PosShift"%ROWTYPE;
 cfg jsonb;
 maps jsonb;
 classes jsonb;
 tender text;
 asset text;
 liability text;
 debit_code text;
 credit_code text;
BEGIN
 SELECT * INTO c FROM "PosFinancialCorrection" WHERE id=c_id;
 IF NOT FOUND THEN RETURN 'CORRECTION_NOT_FOUND'; END IF;
 IF c."correctionType" NOT IN ('CONTRADICTORY_EXCHANGE_COLLECTION','UNRESOLVED_EXCHANGE_REVERSAL') OR c.status<>'APPROVED'
    OR c."exchangeAttemptId" IS NULL OR c.amount<=0 THEN RETURN 'EXCHANGE_CORRECTION_NOT_ELIGIBLE'; END IF;
 SELECT * INTO x FROM "PosExchangeAttempt" WHERE id=c."exchangeAttemptId";
 IF NOT FOUND OR x."payloadHash" IS DISTINCT FROM c."payloadHash" OR x."locationId" IS DISTINCT FROM c."locationId"
    OR x."deviceId" IS DISTINCT FROM c."originalDeviceId" OR x."shiftId" IS DISTINCT FROM c."originalShiftId"
    THEN RETURN 'EXCHANGE_ATTEMPT_IDENTITY_MISMATCH'; END IF;
 IF EXISTS(SELECT 1 FROM "PosExchange" WHERE "idempotencyKey"=x.id::text)
    OR EXISTS(SELECT 1 FROM "PosReturn" WHERE "idempotencyKey"='exchange:'||x.id::text)
    OR EXISTS(SELECT 1 FROM "PosSale" WHERE "deviceId"=x."deviceId" AND "localSaleId"=x.id::text)
    OR NOT EXISTS(SELECT 1 FROM "PosSale" WHERE id=x."originalSaleId" AND status='ACCEPTED' AND "locationId"=x."locationId")
    THEN RETURN 'MERCHANDISE_EXECUTION_REQUIRES_SEPARATE_RECONCILIATION'; END IF;
 IF EXISTS(SELECT 1 FROM "PosFinancialCorrection" other WHERE other."exchangeAttemptId"=x.id AND other.id<>c.id
      AND other.status IN ('PENDING','APPROVED'))
    OR EXISTS(SELECT 1 FROM "PosPaymentReconciliation" i WHERE i."exchangeAttemptId"=x.id
      AND (i.status='PENDING' OR (i.status='APPROVED' AND i.id<>c."investigationId")))
    THEN RETURN 'COMPETING_EXCHANGE_EVIDENCE'; END IF;
 SELECT * INTO ev FROM "PosFinancialCorrectionEconomicEvent" WHERE "correctionId"=c.id;
 IF NOT FOUND OR ev.amount<>c.amount OR ev."locationId"<>c."locationId" OR ev."originalShiftId"<>c."originalShiftId"
    THEN RETURN 'ECONOMIC_EVENT_REQUIRED'; END IF;
 IF ev."cashAmount"=c.amount AND ev."cardAmount"=0 AND ev."otherAmount"=0 THEN tender:='CASH';
 ELSIF ev."cardAmount"=c.amount AND ev."cashAmount"=0 AND ev."otherAmount"=0 THEN tender:='CARD';
 ELSIF ev."otherAmount"=c.amount AND ev."cashAmount"=0 AND ev."cardAmount"=0 THEN tender:='OTHER';
 ELSE RETURN 'SINGLE_TENDER_FULL_AMOUNT_REQUIRED'; END IF;
 IF jsonb_typeof(x.payload::jsonb->'additionalTenders') IS DISTINCT FROM 'array'
    THEN RETURN 'REGISTERED_TENDER_REQUIRED'; END IF;
 IF jsonb_array_length(x.payload::jsonb->'additionalTenders')<>1
    OR x.payload::jsonb->'additionalTenders'->0->>'type' IS DISTINCT FROM tender
    OR (x.payload::jsonb->'additionalTenders'->0->>'amount')::numeric IS DISTINCT FROM c.amount
    THEN RETURN 'SINGLE_TENDER_FULL_AMOUNT_REQUIRED'; END IF;
 SELECT * INTO sh FROM "PosShift" WHERE id=x."shiftId";
 IF NOT FOUND OR sh."locationId"<>x."locationId" OR sh."deviceId"<>x."deviceId"
    OR ev."economicEventAt"<sh."openedAt" OR ev."economicEventAt">COALESCE(sh."closedAt",clock_timestamp() AT TIME ZONE 'UTC')
    OR x."paymentAuthorizedAt" IS NULL OR ev."economicEventAt"<x."paymentAuthorizedAt"
    THEN RETURN 'SAME_ORIGINAL_SHIFT_EVIDENCE_REQUIRED'; END IF;
 IF c."correctionType"='CONTRADICTORY_EXCHANGE_COLLECTION' THEN
  IF x.status<>'RESOLVED_NO_EXCHANGE' OR x."paymentState"<>'NOT_COLLECTED' OR x."reversalStatus"<>'NONE'
     OR ev.direction<>'INFLOW' OR x."paymentConfirmedAt" IS NOT NULL
     THEN RETURN 'ORIGINAL_COLLECTION_STATE_MISMATCH'; END IF;
 ELSE
  IF x.status NOT IN ('REGISTERED','UNKNOWN') OR x."paymentState"<>'CONFIRMED' OR x."reversalStatus"<>'AUTHORIZED'
     OR ev.direction<>'OUTFLOW' OR x."paymentConfirmedAt" IS NULL OR x."reversalExecutionAt" IS NULL
     OR ev."economicEventAt"<x."reversalExecutionAt" OR x."paymentConfirmedAt">ev."economicEventAt"
     THEN RETURN 'ORIGINAL_REVERSAL_STATE_MISMATCH'; END IF;
 END IF;
 SELECT * INTO ex FROM "PosFinancialCorrectionExecution" WHERE "correctionId"=c.id;
 IF NOT FOUND OR ev."executionId"<>ex.id THEN RETURN 'EXECUTION_EVIDENCE_REQUIRED'; END IF;
 SELECT * INTO p FROM "PosFinancialCorrectionPosting" WHERE "correctionId"=c.id;
 IF NOT FOUND OR p."executionId"<>ex.id OR p."locationId"<>c."locationId" OR p.amount<>c.amount
    OR p."postedById"=ev."recordedById" OR p."postedAt"<ev."recordedAt"
    THEN RETURN 'POSTED_CORRECTION_REQUIRED'; END IF;
 SELECT value::jsonb INTO cfg FROM "EnterprisePolicy" WHERE code='R22_RUNTIME_CONFIGURATION';
 maps:=((cfg->'values'->>'R12_ACCOUNTING_ACCOUNT_MAP')::jsonb)->(c."locationId"::text);
 classes:=(cfg->'values'->>'R12_STATEMENT_ACCOUNT_CLASS_MAP')::jsonb;
 asset:=maps->>(CASE tender WHEN 'CASH' THEN 'RETAIL_CASH' WHEN 'CARD' THEN 'RETAIL_CARD_CLEARING' ELSE 'RETAIL_OTHER_CLEARING' END);
 liability:=maps->>'CUSTOMER_CREDIT_LIABILITY';
 IF asset IS NULL OR liability IS NULL OR asset=liability OR classes->>asset IS DISTINCT FROM 'ASSET'
    OR classes->>liability IS DISTINCT FROM 'LIABILITY' THEN RETURN 'APPROVED_TENDER_AND_CUSTOMER_LIABILITY_MAPPING_REQUIRED'; END IF;
 debit_code:=CASE WHEN ev.direction='INFLOW' THEN asset ELSE liability END;
 credit_code:=CASE WHEN ev.direction='INFLOW' THEN liability ELSE asset END;
 IF ex."debitAccountCode"<>debit_code OR ex."creditAccountCode"<>credit_code
    THEN RETURN 'POSTED_CORRECTION_ACCOUNT_MAPPING_MISMATCH'; END IF;
 SELECT * INTO j FROM "FinanceJournal" WHERE id=p."journalId";
 IF NOT FOUND OR j.status<>'POSTED' OR j."reversedAt" IS NOT NULL OR j."sourceType"<>'POS_FINANCIAL_CORRECTION'
    OR j."sourceId" IS DISTINCT FROM c.id::text OR j."externalKey"<>'POS_CORRECTION:'||c.id::text
    OR j."locationId"<>c."locationId" OR j."createdById"<>p."postedById"
    OR j."createdAt"<>p."postedAt"
    OR (SELECT count(*) FROM "FinanceJournalLine" WHERE "journalId"=j.id)<>2
    OR NOT EXISTS(SELECT 1 FROM "FinanceJournalLine" WHERE "journalId"=j.id AND "accountCode"=debit_code AND debit=c.amount AND credit=0)
    OR NOT EXISTS(SELECT 1 FROM "FinanceJournalLine" WHERE "journalId"=j.id AND "accountCode"=credit_code AND credit=c.amount AND debit=0)
    THEN RETURN 'ORIGINAL_JOURNAL_INTEGRITY_FAILURE'; END IF;
 IF EXISTS(SELECT 1 FROM "FinancePeriodLock" WHERE "locationId"=c."locationId"
      AND "periodStart"<=(clock_timestamp() AT TIME ZONE 'UTC') AND "periodEnd">(clock_timestamp() AT TIME ZONE 'UTC'))
    THEN RETURN 'CURRENT_ACCOUNTING_PERIOD_LOCKED'; END IF;
 RETURN NULL;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
 RETURN 'INVALID_REGISTERED_TENDER_OR_MAPPING';
END;
$$;

CREATE FUNCTION r26_guard_exchange_release(release_id uuid,c_id uuid,actor uuid,released timestamp)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
 c "PosFinancialCorrection"%ROWTYPE;
 x "PosExchangeAttempt"%ROWTYPE;
 ev "PosFinancialCorrectionEconomicEvent"%ROWTYPE;
 ex "PosFinancialCorrectionExecution"%ROWTYPE;
 inv "PosPaymentReconciliation"%ROWTYPE;
 sh "PosShift"%ROWTYPE;
 cl "PosFinancialCorrectionClosure"%ROWTYPE;
 j "FinanceJournal"%ROWTYPE;
 q "R26ExchangeReleaseEvidence"%ROWTYPE;
 cfg jsonb;
 problem text;
 refs text[];
BEGIN
 SELECT * INTO STRICT c FROM "PosFinancialCorrection" WHERE id=c_id;
 PERFORM pg_advisory_xact_lock(hashtext('pos-exchange:'||c."exchangeAttemptId"::text));
 PERFORM 1 FROM "PosExchangeAttempt" WHERE id=c."exchangeAttemptId" FOR UPDATE;
 LOCK TABLE "FinancePeriodLock" IN SHARE MODE;
 PERFORM pg_advisory_xact_lock(hashtext('r26-release-reference-register'));
 SELECT value::jsonb INTO STRICT cfg FROM "EnterprisePolicy" WHERE code='R22_RUNTIME_CONFIGURATION' FOR SHARE;
 IF cfg->'values'->>'POS_FINANCIAL_CORRECTION_RELEASE_ENABLED' IS DISTINCT FROM 'true'
    OR cfg->'values'->>'R12_ACCOUNTING_POSTING_ENABLED' IS DISTINCT FROM 'true'
    OR cfg->'values'->>'POS_FINANCIAL_CORRECTION_RECORDING_ENABLED' IS DISTINCT FROM 'true'
    OR cfg->'values'->>'POS_FINANCIAL_CORRECTION_ECONOMIC_EVENT_ENABLED' IS DISTINCT FROM 'true'
    OR cfg->'values'->>'POS_FINANCIAL_CORRECTION_POSTING_ENABLED' IS DISTINCT FROM 'true'
    OR cfg->'values'->>'POS_FINANCIAL_CORRECTION_CLOSURE_ENABLED' IS DISTINCT FROM 'true'
    OR cfg->'values'->>'POS_FINANCIAL_CORRECTION_PERIOD_POLICY' IS DISTINCT FROM 'CURRENT_PERIOD_ADJUSTMENT'
    THEN RAISE EXCEPTION 'Exchange release policy disabled or prerequisites missing'; END IF;
 IF NOT EXISTS(SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId"=u.id
   JOIN "Role" r ON r.id=ur."roleId" WHERE u.id=actor AND u.status='ACTIVE' AND r.code='SUPER_ADMIN')
    THEN RAISE EXCEPTION 'Active owner required'; END IF;
 problem:=r26_exchange_disposition_issue(c_id);
 IF problem IS NOT NULL THEN RAISE EXCEPTION '%',problem; END IF;
 SELECT * INTO STRICT x FROM "PosExchangeAttempt" WHERE id=c."exchangeAttemptId";
 SELECT * INTO STRICT sh FROM "PosShift" WHERE id=x."shiftId";
 SELECT * INTO STRICT ev FROM "PosFinancialCorrectionEconomicEvent" WHERE "correctionId"=c.id;
 SELECT * INTO STRICT ex FROM "PosFinancialCorrectionExecution" WHERE id=ev."executionId";
 SELECT * INTO STRICT inv FROM "PosPaymentReconciliation" WHERE id=c."investigationId";
 SELECT * INTO STRICT cl FROM "PosFinancialCorrectionClosure" WHERE "correctionId"=c.id;
 SELECT * INTO STRICT q FROM "R26ExchangeReleaseEvidence" WHERE "releaseId"=release_id;
 IF q."correctionId"<>c.id OR q."exchangeAttemptId"<>x.id OR q."eventId"<>ev.id OR q."reviewedById"<>actor
    OR actor=ev."recordedById" OR q."reviewedAt"<cl."authorizedAt" OR q."reviewedAt">released
    OR q."counterEventAt"<sh."openedAt" OR q."counterEventAt">COALESCE(sh."closedAt",released)
    OR q."counterEventAt">released OR q."counterEventAt"<x."paymentAuthorizedAt"
    OR (ev.direction='INFLOW' AND q."counterEventAt"<ev."economicEventAt")
    OR (ev.direction='OUTFLOW' AND (q."counterEventAt">ev."economicEventAt" OR q."counterEventAt">x."paymentConfirmedAt"))
    THEN RAISE EXCEPTION 'Independent same-shift paired tender evidence does not reconcile'; END IF;
 refs:=ARRAY[lower(btrim(q."reviewReference")),lower(btrim(q."counterEvidenceReference")),lower(btrim(q."inventoryEvidenceReference"))];
 IF (SELECT count(DISTINCT k) FROM unnest(refs) AS t(k))<>3
    OR EXISTS(SELECT 1 FROM unnest(ARRAY[inv."evidenceReference",c."evidenceReference",ex."evidenceReference",ev."evidenceReference"]) AS t(k)
        WHERE lower(btrim(k))=ANY(refs))
    OR EXISTS(SELECT 1 FROM "R26ExchangeReleaseEvidence" o WHERE o."releaseId"<>q."releaseId"
        AND ARRAY[lower(btrim(o."reviewReference")),lower(btrim(o."counterEvidenceReference")),lower(btrim(o."inventoryEvidenceReference"))]&&refs)
    OR EXISTS(SELECT 1 FROM "R24RefundReleaseEvidence" o WHERE lower(btrim(o."reviewReference"))=ANY(refs))
    THEN RAISE EXCEPTION 'Distinct unused documentary evidence references required'; END IF;
 SELECT * INTO STRICT j FROM "FinanceJournal" WHERE id=q."counterJournalId";
 IF j."locationId"<>c."locationId" OR j."sourceType"<>'POS_EXCHANGE_COUNTER_EVIDENCE'
    OR j."sourceId" IS DISTINCT FROM c.id::text OR j."externalKey"<>'POS_EXCHANGE_COUNTER:'||c.id::text
    OR j.status<>'POSTED' OR j."reversedAt" IS NOT NULL OR j."createdById"<>actor OR j."createdAt"<>released
    OR (SELECT count(*) FROM "FinanceJournalLine" WHERE "journalId"=j.id)<>2
    OR NOT EXISTS(SELECT 1 FROM "FinanceJournalLine" WHERE "journalId"=j.id AND "accountCode"=ex."creditAccountCode" AND debit=c.amount AND credit=0)
    OR NOT EXISTS(SELECT 1 FROM "FinanceJournalLine" WHERE "journalId"=j.id AND "accountCode"=ex."debitAccountCode" AND credit=c.amount AND debit=0)
    THEN RAISE EXCEPTION 'Counter-event journal is not the exact paired disposition'; END IF;
END;
$$;

CREATE FUNCTION r26_immutable_exchange_evidence()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Exchange release evidence is immutable'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER r26_exchange_evidence_immutable BEFORE INSERT OR UPDATE OR DELETE ON "R26ExchangeReleaseEvidence"
 FOR EACH ROW EXECUTE FUNCTION r26_immutable_exchange_evidence();

-- Prevent a later reversal or mutation invalidating a completed disposition.
CREATE FUNCTION r26_guard_paired_journal()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 old_id uuid;
 new_id uuid;
BEGIN
 IF TG_TABLE_NAME='FinanceJournal' THEN
  IF TG_OP<>'INSERT' THEN old_id:=OLD.id; END IF;
  IF TG_OP<>'DELETE' THEN new_id:=NEW.id; END IF;
 ELSE
  IF TG_OP<>'INSERT' THEN old_id:=OLD."journalId"; END IF;
  IF TG_OP<>'DELETE' THEN new_id:=NEW."journalId"; END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM "R26ExchangeReleaseEvidence" q
    JOIN "PosFinancialCorrectionPosting" p ON p."correctionId"=q."correctionId"
    WHERE q."counterJournalId" IN (old_id,new_id) OR p."journalId" IN (old_id,new_id))
    THEN RAISE EXCEPTION 'Released exchange disposition journals are immutable'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER r26_paired_journal_immutable BEFORE UPDATE OR DELETE ON "FinanceJournal"
 FOR EACH ROW EXECUTE FUNCTION r26_guard_paired_journal();
CREATE TRIGGER r26_paired_journal_line_immutable BEFORE INSERT OR UPDATE OR DELETE ON "FinanceJournalLine"
 FOR EACH ROW EXECUTE FUNCTION r26_guard_paired_journal();

-- Released attempt and investigation records remain immutable, including
-- against direct exceptional-resolution attempts outside the normal workflow.
CREATE FUNCTION r26_guard_released_exchange_attempt()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE attempt_id uuid;
BEGIN
 IF TG_TABLE_NAME='PosExchangeAttempt' THEN attempt_id:=OLD.id;
 ELSIF TG_OP='INSERT' THEN attempt_id:=NEW."exchangeAttemptId";
 ELSE attempt_id:=OLD."exchangeAttemptId"; END IF;
 IF attempt_id IS NOT NULL AND r26_exchange_reconciled(attempt_id)
 THEN RAISE EXCEPTION 'Released exchange attempt cannot be reopened'; END IF;
 IF TG_OP='UPDATE' AND TG_TABLE_NAME='PosPaymentReconciliation' THEN
  IF NEW."exchangeAttemptId" IS DISTINCT FROM attempt_id AND r26_exchange_reconciled(NEW."exchangeAttemptId")
  THEN RAISE EXCEPTION 'Released exchange attempt cannot receive new investigation'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER r26_released_exchange_attempt_guard BEFORE UPDATE OR DELETE ON "PosExchangeAttempt"
 FOR EACH ROW EXECUTE FUNCTION r26_guard_released_exchange_attempt();
CREATE TRIGGER r26_released_exchange_investigation_guard BEFORE INSERT OR UPDATE OR DELETE ON "PosPaymentReconciliation"
 FOR EACH ROW EXECUTE FUNCTION r26_guard_released_exchange_attempt();

-- Prevent later use of the same exchange documentary references by a refund.
CREATE FUNCTION r26_guard_refund_reference()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('r26-release-reference-register'));
 IF EXISTS(SELECT 1 FROM "R26ExchangeReleaseEvidence" q WHERE lower(btrim(NEW."reviewReference"))=ANY(
    ARRAY[lower(btrim(q."reviewReference")),lower(btrim(q."counterEvidenceReference")),lower(btrim(q."inventoryEvidenceReference"))]))
 THEN RAISE EXCEPTION 'Release evidence reference already used'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER r26_refund_reference_guard BEFORE INSERT ON "R24RefundReleaseEvidence"
 FOR EACH ROW EXECUTE FUNCTION r26_guard_refund_reference();

-- Preserve the complete R24-B refund and reciprocal controls, extending only
-- the fail-closed exchange branch after all original integrity checks.
DO $migration$
DECLARE
 old_definition text;
 needle text:=$anchor$IF c."correctionType" <> 'CONTRADICTORY_REFUND_PAYMENT' THEN
      RAISE EXCEPTION 'Exchange liability or reversal disposition is not supported by the settled-refund release';
    END IF;$anchor$;
 replacement text:=$replacement$IF c."correctionType" <> 'CONTRADICTORY_REFUND_PAYMENT' THEN
      PERFORM r26_guard_exchange_release(NEW.id,NEW."correctionId",NEW."releasedById",NEW."releasedAt");
      RETURN NEW;
    END IF;$replacement$;
BEGIN
 old_definition:=pg_get_functiondef('r103d24_guard_correction_release()'::regprocedure);
 IF length(old_definition)-length(replace(old_definition,needle,''))<>length(needle)
    THEN RAISE EXCEPTION 'Unexpected R24-B release guard definition'; END IF;
 EXECUTE replace(old_definition,needle,replacement);
END;
$migration$;

COMMIT;
