BEGIN;

CREATE TABLE "R24RefundReleaseEvidence" (
    "releaseId" UUID PRIMARY KEY REFERENCES "PosFinancialCorrectionRelease"(id) DEFERRABLE INITIALLY DEFERRED,
    "correctionId" UUID NOT NULL UNIQUE REFERENCES "PosFinancialCorrection"(id),
    "eventId" UUID NOT NULL UNIQUE REFERENCES "PosFinancialCorrectionEconomicEvent"(id),
    "reviewReference" VARCHAR(200) NOT NULL CHECK(length(btrim("reviewReference")) >= 5),
    "reviewedById" UUID NOT NULL REFERENCES "User"(id),
    "reviewedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX r24_refund_release_reference_unique ON "R24RefundReleaseEvidence"(lower(btrim("reviewReference")));

CREATE FUNCTION r24_guard_refund_release_evidence()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Refund release evidence is immutable'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER r24_refund_release_evidence_immutable BEFORE INSERT OR UPDATE OR DELETE ON "R24RefundReleaseEvidence"
 FOR EACH ROW EXECUTE FUNCTION r24_guard_refund_release_evidence();

DO $preflight$
BEGIN
 IF position('Financial release integration is not yet complete' in pg_get_functiondef('r103d24_guard_correction_release()'::regprocedure))=0 THEN
  RAISE EXCEPTION 'Unexpected prior correction release guard';
 END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION r103d24_guard_correction_release()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    c "PosFinancialCorrection"%ROWTYPE;
    cl "PosFinancialCorrectionClosure"%ROWTYPE;
    e "PosFinancialCorrectionExecution"%ROWTYPE;
    p "PosFinancialCorrectionPosting"%ROWTYPE;
    i "PosPaymentReconciliation"%ROWTYPE;
    r "PosRefundAttempt"%ROWTYPE;
    x "PosExchangeAttempt"%ROWTYPE;
    ev "PosFinancialCorrectionEconomicEvent"%ROWTYPE;
    proof "R24RefundReleaseEvidence"%ROWTYPE;
    approved NUMERIC;
    ordinary NUMERIC;
    historical NUMERIC;
    credit NUMERIC;
    cfg JSONB;
BEGIN

    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION
            'Financial correction release is immutable';
    END IF;

    SELECT * INTO STRICT c
    FROM "PosFinancialCorrection"
    WHERE id = NEW."correctionId"
    FOR UPDATE;

    SELECT * INTO STRICT cl
    FROM "PosFinancialCorrectionClosure"
    WHERE id = NEW."closureId";

    SELECT * INTO STRICT e
    FROM "PosFinancialCorrectionExecution"
    WHERE id = cl."executionId";

    SELECT * INTO STRICT p
    FROM "PosFinancialCorrectionPosting"
    WHERE id = cl."postingId";

    SELECT * INTO STRICT i
    FROM "PosPaymentReconciliation"
    WHERE id = c."investigationId";

    PERFORM r103d24_verify_correction_journal(
        p."journalId"
    );

    IF c.status <> 'APPROVED'
       OR i.status <> 'APPROVED'
       OR i."executionAbandoned" IS DISTINCT FROM TRUE
       OR cl."correctionId" IS DISTINCT FROM c.id
       OR e."correctionId" IS DISTINCT FROM c.id
       OR p."correctionId" IS DISTINCT FROM c.id
       OR p."executionId" IS DISTINCT FROM e.id
       OR NEW."locationId" IS DISTINCT FROM c."locationId"
       OR NEW.amount IS DISTINCT FROM c.amount
       OR NEW."releasedAt" < cl."authorizedAt"
       OR NEW."releasedAt" >
           clock_timestamp() AT TIME ZONE 'UTC'
       OR NEW."releasedById" = cl."authorizedById"
       OR NEW."releasedById" = c."submittedById"
       OR NEW."releasedById" = i."paymentOperatorId"
       OR NEW."releasedById" = e."recordedById"
       OR NEW."releasedById" = p."postedById"
    THEN
        RAISE EXCEPTION
            'Financial correction release integrity failure';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "PosPaymentReconciliation" pending
        WHERE pending.status = 'PENDING'
          AND (
              pending."refundAttemptId" = c."refundAttemptId"
              OR
              pending."exchangeAttemptId" = c."exchangeAttemptId"
          )
    ) THEN
        RAISE EXCEPTION
            'Competing payment investigation remains pending';
    END IF;

    IF c."correctionType" = 'CONTRADICTORY_REFUND_PAYMENT' THEN

        SELECT * INTO STRICT r
        FROM "PosRefundAttempt"
        WHERE id = c."refundAttemptId";

        IF r.status <> 'RESOLVED_NO_PAYMENT'
           OR r."paymentState" <> 'NOT_PAID'
           OR r."settlementId" IS NOT NULL
           OR r."payloadHash" IS DISTINCT FROM c."payloadHash"
           OR r."locationId" IS DISTINCT FROM c."locationId"
           OR r.amount IS DISTINCT FROM c.amount
        THEN
            RAISE EXCEPTION
                'Original refund state requires reconciliation';
        END IF;

    ELSIF c."correctionType" IN (
        'CONTRADICTORY_EXCHANGE_COLLECTION',
        'UNRESOLVED_EXCHANGE_REVERSAL'
    ) THEN

        SELECT * INTO STRICT x
        FROM "PosExchangeAttempt"
        WHERE id = c."exchangeAttemptId";

        IF x."payloadHash" IS DISTINCT FROM c."payloadHash"
           OR x."locationId" IS DISTINCT FROM c."locationId"
           OR x."shiftId" IS DISTINCT FROM c."originalShiftId"
           OR x."deviceId" IS DISTINCT FROM c."originalDeviceId"
        THEN
            RAISE EXCEPTION
                'Original exchange identity mismatch';
        END IF;

        IF c."correctionType" =
            'CONTRADICTORY_EXCHANGE_COLLECTION'
        THEN

            IF x.status <> 'RESOLVED_NO_EXCHANGE'
               OR x."paymentState" <> 'NOT_COLLECTED'
               OR x."reversalStatus" <> 'NONE'
            THEN
                RAISE EXCEPTION
                    'Original collection state mismatch';
            END IF;

        ELSE

            IF x.status NOT IN ('REGISTERED','UNKNOWN')
               OR x."paymentState" <> 'CONFIRMED'
               OR x."reversalStatus" <> 'AUTHORIZED'
            THEN
                RAISE EXCEPTION
                    'Original reversal state mismatch';
            END IF;

        END IF;

    ELSE

        RAISE EXCEPTION
            'Unsupported financial correction type';

    END IF;


    -- Bounded final release: only a refund that is fully settled by existing
    -- authoritative records. The original refunded attempt is never reopened.
    -- Existing reciprocal attempt and settlement guards remain unchanged.
    IF c."correctionType" <> 'CONTRADICTORY_REFUND_PAYMENT' THEN
      RAISE EXCEPTION 'Exchange liability or reversal disposition is not supported by the settled-refund release';
    END IF;
    SELECT value::jsonb INTO STRICT cfg FROM "EnterprisePolicy"
      WHERE code='R22_RUNTIME_CONFIGURATION' FOR SHARE;
    IF cfg->'values'->>'POS_FINANCIAL_CORRECTION_RELEASE_ENABLED' IS DISTINCT FROM 'true'
      OR cfg->'values'->>'R12_ACCOUNTING_POSTING_ENABLED' IS DISTINCT FROM 'true'
      OR cfg->'values'->>'POS_FINANCIAL_CORRECTION_RECORDING_ENABLED' IS DISTINCT FROM 'true'
      OR cfg->'values'->>'POS_FINANCIAL_CORRECTION_ECONOMIC_EVENT_ENABLED' IS DISTINCT FROM 'true'
      OR cfg->'values'->>'POS_FINANCIAL_CORRECTION_POSTING_ENABLED' IS DISTINCT FROM 'true'
      OR cfg->'values'->>'POS_FINANCIAL_CORRECTION_CLOSURE_ENABLED' IS DISTINCT FROM 'true'
      OR cfg->'values'->>'POS_FINANCIAL_CORRECTION_PERIOD_POLICY' IS DISTINCT FROM 'CURRENT_PERIOD_ADJUSTMENT'
    THEN RAISE EXCEPTION 'Refund final release policy disabled or prerequisites missing'; END IF;

    PERFORM pg_advisory_xact_lock(hashtext('pos-refund-settlement:' || r."returnId"::text));
    IF NOT EXISTS(SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId"=u.id
        JOIN "Role" rr ON rr.id=ur."roleId" WHERE u.id=NEW."releasedById" AND u.status='ACTIVE' AND rr.code='SUPER_ADMIN')
    THEN RAISE EXCEPTION 'Active owner release actor required'; END IF;

    SELECT * INTO STRICT ev FROM "PosFinancialCorrectionEconomicEvent" WHERE "correctionId"=c.id;
    SELECT * INTO STRICT proof FROM "R24RefundReleaseEvidence" WHERE "releaseId"=NEW.id;
    IF ev."executionId"<>e.id OR ev."locationId"<>c."locationId" OR ev."originalShiftId"<>c."originalShiftId"
      OR ev.direction<>'OUTFLOW' OR ev.amount<>c.amount
      OR ev."cashAmount"+ev."cardAmount"+ev."otherAmount"<>ev.amount
      OR ev."cashAmount"<0 OR ev."cardAmount"<0 OR ev."otherAmount"<0
      OR r."shiftId"<>c."originalShiftId" OR r."deviceId"<>c."originalDeviceId"
      OR r.method::text NOT IN ('CASH','CARD','OTHER')
      OR ev."cashAmount"<>(CASE WHEN r.method::text='CASH' THEN ev.amount ELSE 0 END)
      OR ev."cardAmount"<>(CASE WHEN r.method::text='CARD' THEN ev.amount ELSE 0 END)
      OR ev."otherAmount"<>(CASE WHEN r.method::text='OTHER' THEN ev.amount ELSE 0 END)
      OR ev."recordedById"=NEW."releasedById" OR ev."recordedAt">p."postedAt"
      OR proof."correctionId"<>c.id OR proof."eventId"<>ev.id OR proof."reviewedById"<>NEW."releasedById"
      OR proof."reviewedAt"<cl."authorizedAt" OR proof."reviewedAt">NEW."releasedAt"
      OR lower(btrim(proof."reviewReference")) IN (
        lower(btrim(i."evidenceReference")),lower(btrim(c."evidenceReference")),
        lower(btrim(e."evidenceReference")),lower(btrim(ev."evidenceReference")))
    THEN RAISE EXCEPTION 'Independent release tender evidence does not reconcile'; END IF;

    PERFORM 1 FROM "PosReturn" WHERE id=r."returnId" AND status='APPROVED'
      AND "locationId"=c."locationId" FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Approved matching return required'; END IF;
    IF EXISTS(SELECT 1 FROM "RefundRecord" WHERE "returnId"=r."returnId")
       OR EXISTS(SELECT 1 FROM "PosRefundAttempt" a WHERE a."returnId"=r."returnId"
          AND a.status NOT IN ('ACCEPTED','RESOLVED_NO_PAYMENT'))
       OR EXISTS(SELECT 1 FROM "PosFinancialCorrection" other JOIN "PosRefundAttempt" a ON a.id=other."refundAttemptId"
         WHERE a."returnId"=r."returnId" AND (other.status='PENDING' OR (other.status='APPROVED' AND
           NOT EXISTS(SELECT 1 FROM "PosFinancialCorrectionEconomicEvent" oe WHERE oe."correctionId"=other.id))))
    THEN RAISE EXCEPTION 'Competing or legacy refund evidence unresolved'; END IF;

    IF EXISTS(SELECT 1 FROM "PosRefundSettlement" WHERE "returnId"=r."returnId"
      AND (amount<=0 OR method::text NOT IN ('CASH','CARD','OTHER')))
      OR EXISTS(SELECT 1 FROM "PosExchange" ex JOIN "PosSale" ss ON ss.id=ex."replacementSaleId"
      WHERE ex."returnId"=r."returnId" AND (ss.status<>'ACCEPTED' OR ss."locationId"<>c."locationId"))
    THEN RAISE EXCEPTION 'Ordinary settlement or replacement sale integrity failure'; END IF;

    SELECT COALESCE(sum("refundAmount"),0) INTO approved FROM "PosReturnLine" WHERE "returnId"=r."returnId";
    SELECT COALESCE(sum(amount),0) INTO ordinary FROM "PosRefundSettlement" WHERE "returnId"=r."returnId";
    SELECT COALESCE(sum(t.amount),0) INTO credit FROM "PosExchange" ex JOIN "PosSaleTender" t
      ON t."saleId"=ex."replacementSaleId" WHERE ex."returnId"=r."returnId" AND t.type::text='EXCHANGE_CREDIT';
    historical:=r103d24_historical_refund_total(r."returnId");
    IF approved<=0 OR credit<0 OR ordinary<0 OR historical<ev.amount OR ordinary+historical+credit<>approved
    THEN RAISE EXCEPTION 'Only a fully settled and non-overpaid refund may be released'; END IF;

    RETURN NEW;

END;
$$;


COMMIT;
