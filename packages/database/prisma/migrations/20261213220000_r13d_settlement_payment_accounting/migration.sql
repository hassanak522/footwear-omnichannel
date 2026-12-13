BEGIN;

-- ==================================================
-- 1. Authoritative settlement payment evidence
-- ==================================================

CREATE VIEW "R13SettlementPaymentAccountingEvidence" AS

SELECT

 p."id" AS "sourceId",

 p."approvalId",

 a."locationId",

 p."currency",

 p."amountPaisa",

 p."paymentReference",

 p."paidAt" AS "eventAt",

 p."paidById" AS "actorId",

 f."fundingAllocationId",

 f."fundingDecisionId",

 f."fundingMethod",

 f."fundingAccountCode",

 f."fundingAccountRole",

 f."recordedById" AS "fundingRecordedById",

 f."verifiedById" AS "fundingVerifiedById"

FROM "HrPayrollSettlementPayment" p

JOIN "HrPayrollSettlementApproval" approval

 ON approval."id"=p."approvalId"

 AND approval."decision"='APPROVED'

JOIN "HrPayrollSettlementProposal" proposal

 ON proposal."id"=approval."proposalId"

JOIN "HrPayrollSettlementAccountingEvent" a

 ON a."approvalId"=approval."id"

JOIN "R13PayrollVerifiedFundingEvidence" f

 ON f."eventType"='PAYROLL_SETTLEMENT_PAYMENT'

 AND f."sourceId"=p."id"

 AND f."locationId"=a."locationId"

 AND f."amountPaisa"=p."amountPaisa"

 AND f."currency"=p."currency"

WHERE p."currency"='PKR'

AND p."amountPaisa">0

AND proposal."netPaisa">0

AND p."paidAt">=approval."createdAt"

AND f."fundingAccountRole" IN (

 'PAYROLL_BANK',

 'PAYROLL_CASH'

)

AND p."paidById"<>f."verifiedById"

AND p."amountPaisa"::NUMERIC/100
 <=999999999999.99;


-- ==================================================
-- 2. Settlement payment economic event
-- ==================================================

CREATE VIEW "R13SettlementPaymentEventAdapter" AS

SELECT

 'PAYROLL_SETTLEMENT_PAYMENT'::TEXT
  AS "eventType",

 e."sourceId",

 e."locationId",

 e."eventAt",

 e."amountPaisa"::NUMERIC/100 AS "amount",

 e."fundingMethod"::TEXT AS "channel",

 'FINAL_SETTLEMENT_PAYMENT'::TEXT AS "category"

FROM "R13SettlementPaymentAccountingEvidence" e;


-- ==================================================
-- 3. Balanced settlement payment journal
-- ==================================================

CREATE VIEW "R13SettlementPaymentLineAdapter" AS

SELECT

 a."eventType",

 a."sourceId",

 a."locationId",

 a."eventAt",

 l."lineNumber",

 l."accountRole",

 l."debit",

 l."credit"

FROM "R13SettlementPaymentEventAdapter" a

JOIN "R13SettlementPaymentAccountingEvidence" e

 ON e."sourceId"=a."sourceId"

CROSS JOIN LATERAL (

 VALUES

 (
  1::INTEGER,

  'PAYROLL_SETTLEMENT_PAYABLE'::TEXT,

  a."amount"::NUMERIC,

  0::NUMERIC
 ),

 (
  2::INTEGER,

  e."fundingAccountRole"::TEXT,

  0::NUMERIC,

  a."amount"::NUMERIC
 )

) l(

 "lineNumber",

 "accountRole",

 "debit",

 "credit"

);


-- ==================================================
-- 4. Integrate into reconciled payroll event register
-- ==================================================

DO $$
DECLARE

 previous_definition TEXT;

BEGIN

 SELECT pg_get_viewdef(

  '"R13PayrollReconciledAccountingEvent"'::REGCLASS,

  FALSE

 )

 INTO STRICT previous_definition;

 previous_definition:=regexp_replace(

  previous_definition,

  ';[[:space:]]*$',

  ''

 );

 EXECUTE

  'CREATE OR REPLACE VIEW '

  || '"R13PayrollReconciledAccountingEvent" AS '

  || 'SELECT * FROM ('

  || previous_definition

  || ') previous_events '

  || 'WHERE previous_events."eventType" '

  || '<>''PAYROLL_SETTLEMENT_PAYMENT'' '

  || 'UNION ALL SELECT '

  || '"eventType","sourceId","locationId",'

  || '"eventAt","amount","channel","category" '

  || 'FROM "R13SettlementPaymentEventAdapter"';

END;
$$;


-- ==================================================
-- 5. Integrate balanced proposed journal lines
-- ==================================================

DO $$
DECLARE

 previous_definition TEXT;

BEGIN

 SELECT pg_get_viewdef(

  '"R13PayrollReconciledAccountingLine"'::REGCLASS,

  FALSE

 )

 INTO STRICT previous_definition;

 previous_definition:=regexp_replace(

  previous_definition,

  ';[[:space:]]*$',

  ''

 );

 EXECUTE

  'CREATE OR REPLACE VIEW '

  || '"R13PayrollReconciledAccountingLine" AS '

  || 'SELECT * FROM ('

  || previous_definition

  || ') previous_lines '

  || 'WHERE previous_lines."eventType" '

  || '<>''PAYROLL_SETTLEMENT_PAYMENT'' '

  || 'UNION ALL SELECT '

  || '"eventType","sourceId","locationId",'

  || '"eventAt","lineNumber","accountRole",'

  || '"debit","credit" '

  || 'FROM "R13SettlementPaymentLineAdapter"';

END;
$$;


-- ==================================================
-- 6. Authenticated accounting event identity
-- ==================================================

DO $$
DECLARE

 previous_definition TEXT;

BEGIN

 SELECT pg_get_viewdef(

  '"R13PayrollAccountingEventIdentity"'::REGCLASS,

  FALSE

 )

 INTO STRICT previous_definition;

 previous_definition:=regexp_replace(

  previous_definition,

  ';[[:space:]]*$',

  ''

 );

 EXECUTE

  'CREATE OR REPLACE VIEW '

  || '"R13PayrollAccountingEventIdentity" AS '

  || 'SELECT * FROM ('

  || previous_definition

  || ') previous_identity '

  || 'WHERE previous_identity."eventType" '

  || '<>''PAYROLL_SETTLEMENT_PAYMENT'' '

  || 'UNION ALL SELECT '

  || '''PAYROLL_SETTLEMENT_PAYMENT''::TEXT,'

  || '"sourceId","actorId",'

  || '"paymentReference"::TEXT '

  || 'FROM "R13SettlementPaymentAccountingEvidence"';

END;
$$;


-- ==================================================
-- 7. Original settlement journal dependency
-- ==================================================

DO $$
DECLARE

 previous_definition TEXT;

BEGIN

 SELECT pg_get_viewdef(

  '"R13PayrollAccountingDependency"'::REGCLASS,

  FALSE

 )

 INTO STRICT previous_definition;

 previous_definition:=regexp_replace(

  previous_definition,

  ';[[:space:]]*$',

  ''

 );

 EXECUTE

  'CREATE OR REPLACE VIEW '

  || '"R13PayrollAccountingDependency" AS '

  || 'SELECT * FROM ('

  || previous_definition

  || ') previous_dependencies '

  || 'WHERE previous_dependencies."eventType" '

  || '<>''PAYROLL_SETTLEMENT_PAYMENT'' '

  || 'UNION ALL SELECT '

  || '''PAYROLL_SETTLEMENT_PAYMENT''::TEXT,'

  || '"sourceId",'

  || '''PAYROLL_SETTLEMENT_AUTHORIZATION''::TEXT,'

  || '"approvalId" '

  || 'FROM "R13SettlementPaymentAccountingEvidence"';

END;
$$;


-- ==================================================
-- 8. Extend existing R12 posting constraint
-- ==================================================

DO $$
DECLARE

 existing_expression TEXT;

BEGIN

 SELECT pg_get_expr(c.conbin,c.conrelid)

 INTO STRICT existing_expression

 FROM pg_constraint c

 WHERE c.conrelid=
  '"R12AccountingPostingReview"'::REGCLASS

 AND c.conname=
  'R12AccountingPostingReview_eventType_check'

 AND c.contype='c';

 EXECUTE

  'ALTER TABLE "R12AccountingPostingReview" '

  || 'DROP CONSTRAINT '

  || '"R12AccountingPostingReview_eventType_check"';

 EXECUTE

  'ALTER TABLE "R12AccountingPostingReview" '

  || 'ADD CONSTRAINT '

  || '"R12AccountingPostingReview_eventType_check" '

  || 'CHECK (('

  || existing_expression

  || ') OR "eventType"='

  || '''PAYROLL_SETTLEMENT_PAYMENT'')';

END;
$$;


-- ==================================================
-- 9. Settlement payment accounting safeguards
-- ==================================================

CREATE FUNCTION r13dfa_assert_payment_accounting(

 requested_source UUID,

 requested_location UUID,

 requested_map JSONB,

 requested_actor UUID

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE

 payment_record RECORD;

 original_map JSONB;

BEGIN

 SELECT *

 INTO STRICT payment_record

 FROM "R13SettlementPaymentAccountingEvidence"

 WHERE "sourceId"=requested_source

 AND "locationId"=requested_location;

 IF requested_actor IN (

  payment_record."actorId",

  payment_record."fundingRecordedById",

  payment_record."fundingVerifiedById"

 ) THEN

  RAISE EXCEPTION
   'Independent settlement payment accounting actor required';

 END IF;

 PERFORM r13d4j_assert_dependencies(

  'PAYROLL_SETTLEMENT_PAYMENT',

  requested_source,

  requested_location

 );

 SELECT r."accountMap"

 INTO STRICT original_map

 FROM "R12AccountingPostingReview" r

 JOIN "R12AccountingPostingDecision" d

  ON d."reviewId"=r."id"

 JOIN "FinanceJournal" j

  ON j."id"=d."journalId"

 WHERE r."eventType"=
  'PAYROLL_SETTLEMENT_AUTHORIZATION'

 AND r."sourceId"=payment_record."approvalId"

 AND r."locationId"=requested_location

 AND d."decision"='POSTED'

 AND j."status"::TEXT='POSTED';

 IF original_map->>'PAYROLL_SETTLEMENT_PAYABLE'
  IS NULL

 OR requested_map->>'PAYROLL_SETTLEMENT_PAYABLE'

  IS DISTINCT FROM

  original_map->>'PAYROLL_SETTLEMENT_PAYABLE'

 THEN

  RAISE EXCEPTION
   'Settlement payable account differs from original journal';

 END IF;

 IF requested_map->>payment_record."fundingAccountRole"

  IS DISTINCT FROM

  payment_record."fundingAccountCode"

 THEN

  RAISE EXCEPTION
   'Settlement payment funding account mismatch';

 END IF;

END;
$$;


CREATE FUNCTION r13dfa_validate_payment_review()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

 IF NEW."eventType"='PAYROLL_SETTLEMENT_PAYMENT'

 THEN

  PERFORM r13dfa_assert_payment_accounting(

   NEW."sourceId",

   NEW."locationId",

   NEW."accountMap",

   NEW."preparedById"

  );

 END IF;

 RETURN NEW;

END;
$$;


CREATE TRIGGER b_r13dfa_payment_review

BEFORE INSERT

ON "R12AccountingPostingReview"

FOR EACH ROW

EXECUTE FUNCTION r13dfa_validate_payment_review();


CREATE FUNCTION r13dfa_validate_payment_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

 review_record RECORD;

BEGIN

 IF NEW."decision"<>'POSTED' THEN

  RETURN NEW;

 END IF;

 SELECT *

 INTO STRICT review_record

 FROM "R12AccountingPostingReview"

 WHERE "id"=NEW."reviewId";

 IF review_record."eventType"<>
  'PAYROLL_SETTLEMENT_PAYMENT'

 THEN

  RETURN NEW;

 END IF;

 IF NEW."decidedById"=review_record."preparedById"

 THEN

  RAISE EXCEPTION
   'Independent settlement payment posting decision required';

 END IF;

 PERFORM r13dfa_assert_payment_accounting(

  review_record."sourceId",

  review_record."locationId",

  review_record."accountMap",

  NEW."decidedById"

 );

 RETURN NEW;

END;
$$;


CREATE TRIGGER b_r13dfa_payment_decision

BEFORE INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r13dfa_validate_payment_decision();


-- ==================================================
-- 10. Unified settlement monetary accounting register
-- ==================================================

CREATE VIEW "R13SettlementMonetaryAccountingRegister" AS

WITH monetary_sources AS (

 SELECT

  'PAYROLL_SETTLEMENT_PAYMENT'::TEXT AS "eventType",

  p."id" AS "sourceId",

  p."approvalId",

  a."locationId",

  p."amountPaisa",

  p."currency",

  p."paidAt" AS "eventAt",

  p."paymentReference"::TEXT AS "reference",

  EXISTS (

   SELECT 1

   FROM "R13SettlementPaymentAccountingEvidence" e

   WHERE e."sourceId"=p."id"

  ) AS "evidenceReconciled"

 FROM "HrPayrollSettlementPayment" p

 LEFT JOIN "HrPayrollSettlementAccountingEvent" a

  ON a."approvalId"=p."approvalId"

 UNION ALL

 SELECT

  'PAYROLL_SETTLEMENT_COLLECTION'::TEXT,

  c."id",

  c."approvalId",

  c."locationId",

  c."amountPaisa",

  c."currency",

  c."collectedAt",

  c."receiptReference"::TEXT,

  EXISTS (

   SELECT 1

   FROM "R13PayrollCollectionAccountingEvidence" e

   WHERE e."sourceId"=c."id"

  )

 FROM "HrPayrollSettlementReceivableCollection" c

)

SELECT

 s.*,

 COALESCE(p."postedCount",0) AS "postedCount",

 CASE

  WHEN COALESCE(p."postedCount",0)>1

   THEN 'DUPLICATE_POSTING'

  WHEN s."evidenceReconciled" IS NOT TRUE

   THEN 'EVIDENCE_RECONCILIATION_REQUIRED'

  WHEN COALESCE(p."postedCount",0)=1

   THEN 'POSTED'

  WHEN s."locationId" IS NULL

   THEN 'ACCOUNTING_LOCATION_REQUIRED'

  ELSE 'AWAITING_ACCOUNTING_POSTING'

 END::TEXT AS "accountingStatus"

FROM monetary_sources s

LEFT JOIN LATERAL (

 SELECT COUNT(*) AS "postedCount"

 FROM "R12AccountingPostingReview" r

 JOIN "R12AccountingPostingDecision" d

  ON d."reviewId"=r."id"

 JOIN "FinanceJournal" j

  ON j."id"=d."journalId"

 WHERE r."eventType"=s."eventType"

 AND r."sourceId"=s."sourceId"

 AND r."locationId"=s."locationId"

 AND d."decision"='POSTED'

 AND j."status"::TEXT='POSTED'

) p ON TRUE;

COMMIT;
