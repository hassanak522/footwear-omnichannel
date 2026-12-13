BEGIN;

-- ==================================================
-- 1. Independent monetary accounting evidence
-- ==================================================

CREATE FUNCTION r13dc25c_assert_monetary_evidence(
    requested_event TEXT,
    requested_source UUID,
    requested_location UUID,
    requested_map JSONB,
    requested_actor UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    evidence_record RECORD;
    funding_role TEXT;
    event_amount NUMERIC;
BEGIN

    IF requested_event NOT IN (
        'PAYROLL_SALARY_PAYMENT',
        'PAYROLL_CREDIT_DISBURSEMENT',
        'PAYROLL_STATUTORY_REMITTANCE',
        'PAYROLL_SETTLEMENT_PAYMENT'
    ) THEN
        RETURN;
    END IF;

    SELECT
        e.*,
        f."fundingAccountRole"
    INTO STRICT evidence_record
    FROM "HrPayrollPaymentEvidenceRegister" e
    JOIN "R13PayrollVerifiedFundingEvidence" f
      ON f."fundingAllocationId"=
         e."fundingAllocationId"
     AND f."eventType"=e."eventType"
     AND f."sourceId"=e."sourceId"
     AND f."locationId"=e."locationId"
     AND f."amountPaisa"=e."amountPaisa"
     AND f.currency=e.currency
     AND f."fundingAccountCode"=
         e."fundingAccountCode"
    WHERE e."eventType"=requested_event
      AND e."sourceId"=requested_source
      AND e."locationId"=requested_location
      AND e."paymentEvidenceVerified" IS TRUE
      AND e."evidenceDecision"='VERIFIED'
      AND e."evidenceReviewId" IS NOT NULL
      AND e."evidenceReviewedById" IS NOT NULL
      AND e."evidenceReviewedAt">=e."consumedAt";

    IF requested_actor IS NULL
       OR requested_actor IN (
           evidence_record."requestedById",
           evidence_record."decidedById",
           evidence_record."executedById",
           evidence_record."evidenceReviewedById"
       )
    THEN
        RAISE EXCEPTION
            'Independent monetary accounting actor required';
    END IF;

    IF evidence_record.currency<>'PKR'
       OR evidence_record."amountPaisa"<=0
    THEN
        RAISE EXCEPTION
            'Invalid verified payroll monetary amount';
    END IF;

    funding_role :=
        evidence_record."fundingAccountRole";

    IF funding_role IS NULL
       OR funding_role NOT IN (
           'PAYROLL_BANK',
           'PAYROLL_CASH'
       )
       OR requested_map->>funding_role
          IS DISTINCT FROM
          evidence_record."fundingAccountCode"
    THEN
        RAISE EXCEPTION
            'Accounting funding account differs from verified payment';
    END IF;

    SELECT e.amount
    INTO STRICT event_amount
    FROM "R13PayrollReconciledAccountingEvent" e
    WHERE e."eventType"=requested_event
      AND e."sourceId"=requested_source
      AND e."locationId"=requested_location;

    IF event_amount IS DISTINCT FROM
       evidence_record."amountPaisa"::NUMERIC/100
    THEN
        RAISE EXCEPTION
            'Accounting event differs from verified payment amount';
    END IF;

END;
$$;

-- ==================================================
-- 2. Preserve original ledger account identity
-- ==================================================

CREATE FUNCTION r13dc25c_assert_dependency_accounts(
    requested_event TEXT,
    requested_source UUID,
    requested_location UUID,
    requested_map JSONB
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    dependency RECORD;
    original_map JSONB;
    role_record RECORD;
BEGIN

    PERFORM r13d4j_assert_dependencies(
        requested_event,
        requested_source,
        requested_location
    );

    FOR dependency IN
        SELECT DISTINCT
            d."requiredEventType",
            d."requiredSourceId"
        FROM "R13PayrollAccountingDependency" d
        WHERE d."eventType"=requested_event
          AND d."sourceId"=requested_source
    LOOP

        SELECT r."accountMap"
        INTO STRICT original_map
        FROM "R12AccountingPostingReview" r
        JOIN "R12AccountingPostingDecision" d
          ON d."reviewId"=r.id
        JOIN "FinanceJournal" j
          ON j.id=d."journalId"
        WHERE r."eventType"=
              dependency."requiredEventType"
          AND r."sourceId"=
              dependency."requiredSourceId"
          AND r."locationId"=requested_location
          AND d.decision='POSTED'
          AND j.status::TEXT='POSTED';

        FOR role_record IN
            SELECT key,value
            FROM jsonb_each_text(requested_map)
            WHERE key IN (
                'PAYROLL_SALARY_PAYABLE',
                'PAYROLL_DEDUCTION_CLEARING',
                'PAYROLL_INCOME_TAX_PAYABLE',
                'PAYROLL_EOBI_PAYABLE',
                'PAYROLL_SESSI_PAYABLE',
                'PAYROLL_PROVIDENT_FUND_PAYABLE',
                'PAYROLL_OTHER_DEDUCTION_PAYABLE',
                'PAYROLL_LOAN_RECEIVABLE',
                'PAYROLL_ADVANCE_RECEIVABLE',
                'PAYROLL_SETTLEMENT_PAYABLE',
                'PAYROLL_SETTLEMENT_RECEIVABLE'
            )
        LOOP

            IF original_map ? role_record.key
               AND original_map->>role_record.key
                   IS DISTINCT FROM role_record.value
            THEN
                RAISE EXCEPTION
                    'Payroll dependency account mismatch: %',
                    role_record.key;
            END IF;

        END LOOP;

    END LOOP;

END;
$$;

-- ==================================================
-- 3. Accounting review enforcement
-- ==================================================

CREATE FUNCTION r13dc25c_accounting_review_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF left(NEW."eventType",8)<>'PAYROLL_' THEN
        RETURN NEW;
    END IF;

    PERFORM r13dc25c_assert_monetary_evidence(
        NEW."eventType",
        NEW."sourceId",
        NEW."locationId",
        NEW."accountMap",
        NEW."preparedById"
    );

    PERFORM r13dc25c_assert_dependency_accounts(
        NEW."eventType",
        NEW."sourceId",
        NEW."locationId",
        NEW."accountMap"
    );

    RETURN NEW;

END;
$$;

CREATE TRIGGER b_r13dc25c_accounting_review

BEFORE INSERT
ON "R12AccountingPostingReview"

FOR EACH ROW

EXECUTE FUNCTION
    r13dc25c_accounting_review_guard();

-- ==================================================
-- 4. Independent posting decision enforcement
-- ==================================================

CREATE FUNCTION r13dc25c_accounting_decision_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    review_record RECORD;
BEGIN

    IF NEW.decision<>'POSTED' THEN
        RETURN NEW;
    END IF;

    SELECT *
    INTO STRICT review_record
    FROM "R12AccountingPostingReview"
    WHERE id=NEW."reviewId";

    IF left(review_record."eventType",8)
       <>'PAYROLL_'
    THEN
        RETURN NEW;
    END IF;

    IF NEW."decidedById"=
       review_record."preparedById"
    THEN
        RAISE EXCEPTION
            'Independent payroll journal decision required';
    END IF;

    PERFORM r13dc25c_assert_monetary_evidence(
        review_record."eventType",
        review_record."sourceId",
        review_record."locationId",
        review_record."accountMap",
        NEW."decidedById"
    );

    PERFORM r13dc25c_assert_dependency_accounts(
        review_record."eventType",
        review_record."sourceId",
        review_record."locationId",
        review_record."accountMap"
    );

    RETURN NEW;

END;
$$;

CREATE TRIGGER b_r13dc25c_accounting_decision

BEFORE INSERT
ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION
    r13dc25c_accounting_decision_guard();

-- ==================================================
-- 5. Exact posted journal reconciliation
-- ==================================================

CREATE VIEW "R13PayrollJournalReconciliation" AS

SELECT
    r.id AS "reviewId",
    r."eventType",
    r."sourceId",
    r."locationId",
    r."eventAt",
    d."journalId",
    d."decidedById",
    d."createdAt" AS "postedAt",
    j.status::TEXT AS "journalStatus",
    expected."expectedDebit",
    expected."expectedCredit",
    actual."actualDebit",
    actual."actualCredit",
    expected."expectedLineCount",
    actual."actualLineCount",
    actual."matchingLineCount",

    CASE

        WHEN j.id IS NULL
        THEN 'JOURNAL_MISSING'

        WHEN j.status::TEXT<>'POSTED'
        THEN 'JOURNAL_STATUS_INVALID'

        WHEN j."locationId"
             IS DISTINCT FROM r."locationId"
          OR j."sourceId"
             IS DISTINCT FROM r."sourceId"::TEXT
          OR j."sourceType"
             IS DISTINCT FROM
             ('R12_ACCOUNTING_'||r."eventType")
        THEN 'JOURNAL_IDENTITY_MISMATCH'

        WHEN expected."expectedLineCount"<2
          OR expected."expectedDebit"<=0
          OR expected."expectedDebit"<>
             expected."expectedCredit"
        THEN 'INVALID_APPROVED_SNAPSHOT'

        WHEN actual."actualLineCount"<>
             expected."expectedLineCount"
          OR actual."matchingLineCount"<>
             expected."expectedLineCount"
          OR actual."actualDebit"<>
             expected."expectedDebit"
          OR actual."actualCredit"<>
             expected."expectedCredit"
        THEN 'JOURNAL_LINE_MISMATCH'

        ELSE 'JOURNAL_RECONCILED'

    END::TEXT AS "reconciliationStatus"

FROM "R12AccountingPostingReview" r

JOIN "R12AccountingPostingDecision" d
  ON d."reviewId"=r.id
 AND d.decision='POSTED'

LEFT JOIN "FinanceJournal" j
  ON j.id=d."journalId"

CROSS JOIN LATERAL (

    SELECT
        COUNT(*) AS "expectedLineCount",
        COALESCE(
            SUM((x->>'debit')::NUMERIC),0
        ) AS "expectedDebit",
        COALESCE(
            SUM((x->>'credit')::NUMERIC),0
        ) AS "expectedCredit"

    FROM jsonb_array_elements(r.lines) x

) expected

CROSS JOIN LATERAL (

    SELECT
        COUNT(*) AS "actualLineCount",

        COALESCE(
            SUM(l.debit),0
        ) AS "actualDebit",

        COALESCE(
            SUM(l.credit),0
        ) AS "actualCredit",

        COUNT(*) FILTER (
            WHERE EXISTS (
                SELECT 1
                FROM jsonb_array_elements(r.lines) x
                WHERE x->>'accountCode'=l."accountCode"
                  AND (x->>'debit')::NUMERIC=l.debit
                  AND (x->>'credit')::NUMERIC=l.credit
            )
        ) AS "matchingLineCount"

    FROM "FinanceJournalLine" l
    WHERE l."journalId"=d."journalId"

) actual

WHERE left(r."eventType",8)='PAYROLL_';

-- ==================================================
-- 6. Deferred final journal integrity enforcement
-- ==================================================

CREATE FUNCTION r13dc25c_assert_posted_journal()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    review_event TEXT;
    reconciled_count BIGINT;
BEGIN

    IF NEW.decision<>'POSTED' THEN
        RETURN NEW;
    END IF;

    SELECT "eventType"
    INTO STRICT review_event
    FROM "R12AccountingPostingReview"
    WHERE id=NEW."reviewId";

    IF left(review_event,8)<>'PAYROLL_' THEN
        RETURN NEW;
    END IF;

    SELECT COUNT(*)
    INTO reconciled_count
    FROM "R13PayrollJournalReconciliation"
    WHERE "reviewId"=NEW."reviewId"
      AND "journalId"=NEW."journalId"
      AND "reconciliationStatus"=
          'JOURNAL_RECONCILED';

    IF reconciled_count<>1 THEN
        RAISE EXCEPTION
            'Payroll journal failed final reconciliation';
    END IF;

    RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
    r13dc25c_posted_journal_integrity

AFTER INSERT
ON "R12AccountingPostingDecision"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r13dc25c_assert_posted_journal();

-- ==================================================
-- 7. Monetary accounting reconciliation register
-- ==================================================

CREATE VIEW "HrPayrollMonetaryAccountingRegister" AS

SELECT
    e.*,
    p."postedCount",
    p."reconciledCount",
    p."postedDebit",
    p."postedCredit",

    CASE

        WHEN e."paymentEvidenceVerified" IS NOT TRUE
        THEN 'PAYMENT_EVIDENCE_REQUIRED'

        WHEN p."postedCount">1
        THEN 'DUPLICATE_JOURNAL'

        WHEN p."postedCount"=0
        THEN 'AWAITING_ACCOUNTING_POSTING'

        WHEN p."reconciledCount"<>1
        THEN 'JOURNAL_RECONCILIATION_REQUIRED'

        WHEN p."postedDebit"<>
             e."amountPaisa"::NUMERIC/100
          OR p."postedCredit"<>
             e."amountPaisa"::NUMERIC/100
        THEN 'MONETARY_ACCOUNTING_MISMATCH'

        ELSE 'MONETARY_ACCOUNTING_RECONCILED'

    END::TEXT AS "accountingStatus"

FROM "HrPayrollPaymentEvidenceRegister" e

CROSS JOIN LATERAL (

    SELECT
        COUNT(*) AS "postedCount",

        COUNT(*) FILTER (
            WHERE j."reconciliationStatus"=
                  'JOURNAL_RECONCILED'
        ) AS "reconciledCount",

        COALESCE(
            SUM(j."actualDebit"),0
        ) AS "postedDebit",

        COALESCE(
            SUM(j."actualCredit"),0
        ) AS "postedCredit"

    FROM "R13PayrollJournalReconciliation" j
    WHERE j."eventType"=e."eventType"
      AND j."sourceId"=e."sourceId"
      AND j."locationId"=e."locationId"

) p;

COMMIT;
