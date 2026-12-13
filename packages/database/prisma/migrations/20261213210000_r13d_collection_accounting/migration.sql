BEGIN;

-- Authenticated and independently verified collections.

CREATE VIEW "R13PayrollCollectionAccountingEvidence" AS

SELECT

 c."id" AS "sourceId",

 c."approvalId",

 c."locationId",

 c."currency",

 c."amountPaisa",

 c."method",

 c."receiptReference",

 c."collectedAt" AS "eventAt",

 c."collectedById",

 c."verifiedById" AS "actorId",

 s."id" AS "submissionId",

 d."id" AS "decisionId",

 CASE

  WHEN c."method"='BANK_TRANSFER'
   THEN 'PAYROLL_BANK'

  WHEN c."method"='CASH'
   THEN 'PAYROLL_CASH'

 END::TEXT AS "debitAccountRole",

 'PAYROLL_SETTLEMENT_RECEIVABLE'::TEXT
  AS "creditAccountRole"

FROM "HrPayrollSettlementReceivableCollection" c

JOIN "HrPayrollCollectionDecision" d

 ON d."collectionId"=c."id"

 AND d."decision"='APPROVED'

 AND d."decidedById"=c."verifiedById"

JOIN "HrPayrollCollectionSubmission" s

 ON s."id"=d."submissionId"

 AND s."approvalId"=c."approvalId"

 AND s."locationId"=c."locationId"

 AND s."collectorId"=c."collectedById"

 AND s."amountPaisa"=c."amountPaisa"

 AND s."currency"=c."currency"

 AND s."method"=c."method"

 AND s."receiptReference"=c."receiptReference"

 AND s."evidence"=c."evidence"

 AND s."collectedAt"=c."collectedAt"

WHERE c."amountPaisa">0

AND c."currency"='PKR'

AND c."method" IN ('BANK_TRANSFER','CASH')

AND c."collectedById"<>c."verifiedById";


-- R12-compatible accounting event.

CREATE VIEW "R13CollectionR12EventAdapter" AS

SELECT

 'PAYROLL_SETTLEMENT_COLLECTION'::TEXT
  AS "eventType",

 e."sourceId"::UUID AS "sourceId",

 e."locationId"::UUID AS "locationId",

 e."eventAt",

 e."actorId"::UUID AS "actorId",

 e."receiptReference"::TEXT AS "reference",

 e."amountPaisa"::NUMERIC/100 AS "amount",

 0::NUMERIC AS "secondaryAmount",

 e."method"::TEXT AS "channel",

 'SETTLEMENT_RECEIVABLE_COLLECTION'::TEXT
  AS "category",

 'PAYROLL_POSTING_ACTIVATION_REQUIRED'::TEXT
  AS "evidenceState"

FROM "R13PayrollCollectionAccountingEvidence" e

WHERE e."amountPaisa"::NUMERIC/100
 <=999999999999.99;


-- Debit cash/bank and credit settlement receivable.

CREATE VIEW "R13CollectionR12LineAdapter" AS

SELECT

 a."eventType",

 a."sourceId",

 a."locationId",

 a."eventAt",

 l."lineNumber",

 l."accountRole",

 l."debit",

 l."credit"

FROM "R13CollectionR12EventAdapter" a

JOIN "R13PayrollCollectionAccountingEvidence" e

 ON e."sourceId"=a."sourceId"

CROSS JOIN LATERAL (

 VALUES

 (
  1::INTEGER,
  e."debitAccountRole"::TEXT,
  a."amount"::NUMERIC,
  0::NUMERIC
 ),

 (
  2::INTEGER,
  e."creditAccountRole"::TEXT,
  0::NUMERIC,
  a."amount"::NUMERIC
 )

) l(

 "lineNumber",

 "accountRole",

 "debit",

 "credit"

);


-- Integrate into existing accounting candidates.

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

  || '<>''PAYROLL_SETTLEMENT_COLLECTION'' '

  || 'UNION ALL SELECT '

  || '"eventType","sourceId","locationId",'

  || '"eventAt","amount","channel","category" '

  || 'FROM "R13CollectionR12EventAdapter"';

END;
$$;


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

  || '<>''PAYROLL_SETTLEMENT_COLLECTION'' '

  || 'UNION ALL SELECT '

  || '"eventType","sourceId","locationId",'

  || '"eventAt","lineNumber","accountRole",'

  || '"debit","credit" '

  || 'FROM "R13CollectionR12LineAdapter"';

END;
$$;


-- Add authenticated event identity.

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

  || '<>''PAYROLL_SETTLEMENT_COLLECTION'' '

  || 'UNION ALL SELECT '

  || '"eventType","sourceId","actorId","reference" '

  || 'FROM "R13CollectionR12EventAdapter"';

END;
$$;


-- Collection posting requires original settlement recognition.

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

  || '<>''PAYROLL_SETTLEMENT_COLLECTION'' '

  || 'UNION ALL SELECT '

  || '''PAYROLL_SETTLEMENT_COLLECTION''::TEXT,'

  || '"sourceId",'

  || '''PAYROLL_SETTLEMENT_AUTHORIZATION''::TEXT,'

  || '"approvalId" '

  || 'FROM "R13PayrollCollectionAccountingEvidence"';

END;
$$;


-- Extend the posting review event type constraint.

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

  || '''PAYROLL_SETTLEMENT_COLLECTION'')';

END;
$$;


-- Collection posting must be independently reviewed
-- and use the original settlement receivable account.

CREATE FUNCTION r13d8d4_validate_collection_review()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

 collection_record RECORD;

 original_map JSONB;

BEGIN

 IF NEW."eventType"<>
  'PAYROLL_SETTLEMENT_COLLECTION'

 THEN

  RETURN NEW;

 END IF;

 SELECT *

 INTO STRICT collection_record

 FROM "R13PayrollCollectionAccountingEvidence"

 WHERE "sourceId"=NEW."sourceId"

 AND "locationId"=NEW."locationId";

 IF NEW."preparedById" IN (

  collection_record."collectedById",

  collection_record."actorId"

 ) THEN

  RAISE EXCEPTION
   'Independent collection posting preparer required';

 END IF;

 SELECT r."accountMap"

 INTO STRICT original_map

 FROM "R12AccountingPostingReview" r

 JOIN "R12AccountingPostingDecision" d

  ON d."reviewId"=r."id"

 JOIN "FinanceJournal" j

  ON j."id"=d."journalId"

 WHERE r."eventType"=
  'PAYROLL_SETTLEMENT_AUTHORIZATION'

 AND r."sourceId"=
  collection_record."approvalId"

 AND r."locationId"=NEW."locationId"

 AND d."decision"='POSTED'

 AND j."status"::TEXT='POSTED';

 IF original_map->>'PAYROLL_SETTLEMENT_RECEIVABLE'
  IS NULL

 OR NEW."accountMap"->>'PAYROLL_SETTLEMENT_RECEIVABLE'

  IS DISTINCT FROM

  original_map->>'PAYROLL_SETTLEMENT_RECEIVABLE'

 THEN

  RAISE EXCEPTION
   'Collection receivable account differs from original journal';

 END IF;

 RETURN NEW;

END;
$$;


CREATE TRIGGER b_r13d8d4_collection_review

BEFORE INSERT

ON "R12AccountingPostingReview"

FOR EACH ROW

EXECUTE FUNCTION r13d8d4_validate_collection_review();


-- Independent final journal posting decision.

CREATE FUNCTION r13d8d4_validate_collection_posting()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

 review_record RECORD;

 collection_record RECORD;

BEGIN

 IF NEW."decision"<>'POSTED' THEN

  RETURN NEW;

 END IF;

 SELECT *

 INTO STRICT review_record

 FROM "R12AccountingPostingReview"

 WHERE "id"=NEW."reviewId";

 IF review_record."eventType"<>
  'PAYROLL_SETTLEMENT_COLLECTION'

 THEN

  RETURN NEW;

 END IF;

 SELECT *

 INTO STRICT collection_record

 FROM "R13PayrollCollectionAccountingEvidence"

 WHERE "sourceId"=review_record."sourceId"

 AND "locationId"=review_record."locationId";

 IF NEW."decidedById" IN (

  review_record."preparedById",

  collection_record."collectedById",

  collection_record."actorId"

 ) THEN

  RAISE EXCEPTION
   'Independent collection journal approver required';

 END IF;

 PERFORM r13d4j_assert_dependencies(

  review_record."eventType",

  review_record."sourceId",

  review_record."locationId"

 );

 RETURN NEW;

END;
$$;


CREATE TRIGGER b_r13d8d4_collection_posting

BEFORE INSERT

ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r13d8d4_validate_collection_posting();


-- Collection-to-journal reconciliation.

CREATE VIEW "R13PayrollCollectionAccountingRegister" AS

SELECT

 e.*,

 a."amount",

 COALESCE(p."postedCount",0) AS "postedCount",

 CASE

  WHEN a."sourceId" IS NULL

   THEN 'INVALID_ACCOUNTING_CANDIDATE'

  WHEN COALESCE(p."postedCount",0)>1

   THEN 'DUPLICATE_POSTING'

  WHEN COALESCE(p."postedCount",0)=1

   THEN 'POSTED'

  ELSE 'AWAITING_ACCOUNTING_POSTING'

 END::TEXT AS "accountingStatus"

FROM "R13PayrollCollectionAccountingEvidence" e

LEFT JOIN "R13CollectionR12EventAdapter" a

 ON a."sourceId"=e."sourceId"

LEFT JOIN LATERAL (

 SELECT COUNT(*) AS "postedCount"

 FROM "R12AccountingPostingReview" r

 JOIN "R12AccountingPostingDecision" d

  ON d."reviewId"=r."id"

 JOIN "FinanceJournal" j

  ON j."id"=d."journalId"

 WHERE r."eventType"=
  'PAYROLL_SETTLEMENT_COLLECTION'

 AND r."sourceId"=e."sourceId"

 AND r."locationId"=e."locationId"

 AND d."decision"='POSTED'

 AND j."status"::TEXT='POSTED'

) p ON TRUE;

COMMIT;
