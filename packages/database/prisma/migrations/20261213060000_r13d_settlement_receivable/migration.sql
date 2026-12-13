BEGIN;

CREATE TABLE "HrPayrollSettlementReceivableCollection" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "approvalId" UUID NOT NULL
  REFERENCES "HrPayrollSettlementApproval"("id")
  ON DELETE RESTRICT,

 "locationId" UUID NOT NULL
  REFERENCES "Location"("id")
  ON DELETE RESTRICT,

 "amountPaisa" BIGINT NOT NULL
  CHECK ("amountPaisa">0),

 "currency" TEXT NOT NULL DEFAULT 'PKR'
  CHECK ("currency"='PKR'),

 "method" TEXT NOT NULL
  CHECK ("method" IN ('BANK_TRANSFER','CASH')),

 "receiptReference" TEXT NOT NULL UNIQUE
  CHECK (
   length(btrim("receiptReference"))
   BETWEEN 3 AND 200
  ),

 "evidence" TEXT NOT NULL
  CHECK (
   length(btrim("evidence"))
   BETWEEN 10 AND 2000
  ),

 "collectedById" UUID NOT NULL
  REFERENCES "User"("id")
  ON DELETE RESTRICT,

 "verifiedById" UUID NOT NULL
  REFERENCES "User"("id")
  ON DELETE RESTRICT,

 "collectedAt" TIMESTAMP(3) NOT NULL,

 "createdAt" TIMESTAMP(3) NOT NULL
  DEFAULT CURRENT_TIMESTAMP,

 CHECK ("collectedById"<>"verifiedById")

);

CREATE INDEX
 "HrPayrollSettlementReceivableCollection_approvalId_idx"
 ON "HrPayrollSettlementReceivableCollection"("approvalId");

CREATE INDEX
 "HrPayrollSettlementReceivableCollection_locationId_idx"
 ON "HrPayrollSettlementReceivableCollection"("locationId");

CREATE UNIQUE INDEX
 "HrPayrollSettlementReceivableCollection_normalized_ref_idx"
 ON "HrPayrollSettlementReceivableCollection"
 (lower(btrim("receiptReference")));

CREATE FUNCTION r13df_validate_receivable_collection()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 settlement RECORD;
 previously_collected NUMERIC;
 receivable NUMERIC;
BEGIN

 SELECT

  a."decision",
  a."approvedById",
  a."createdAt" AS approved_at,

  p."proposedById",
  p."currency",
  p."netPaisa",

  c."createdById" AS case_creator

 INTO settlement

 FROM "HrPayrollSettlementApproval" a

 JOIN "HrPayrollSettlementProposal" p
  ON p."id"=a."proposalId"

 JOIN "HrPayrollSettlementCase" c
  ON c."id"=p."settlementCaseId"

 WHERE a."id"=NEW."approvalId";

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Settlement approval unavailable';
 END IF;

 IF settlement."decision"<>'APPROVED' THEN
  RAISE EXCEPTION 'Approved settlement required';
 END IF;

 IF settlement."netPaisa">=0 THEN
  RAISE EXCEPTION 'Settlement has no receivable';
 END IF;

 IF settlement."currency"<>NEW."currency" THEN
  RAISE EXCEPTION 'Settlement currency mismatch';
 END IF;

 IF NEW."collectedById" IN (
  settlement."approvedById",
  settlement."proposedById",
  settlement.case_creator
 ) THEN
  RAISE EXCEPTION 'Independent collection actor required';
 END IF;

 IF NEW."verifiedById" IN (
  settlement."approvedById",
  settlement."proposedById",
  settlement.case_creator,
  NEW."collectedById"
 ) THEN
  RAISE EXCEPTION 'Independent collection verifier required';
 END IF;

 IF NEW."collectedAt"<settlement.approved_at
 OR NEW."collectedAt">CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
 THEN
  RAISE EXCEPTION 'Invalid settlement collection date';
 END IF;

 receivable:=-settlement."netPaisa"::numeric;

 SELECT COALESCE(SUM("amountPaisa"),0)
 INTO previously_collected
 FROM "HrPayrollSettlementReceivableCollection"
 WHERE "approvalId"=NEW."approvalId";

 IF previously_collected+NEW."amountPaisa">receivable THEN
  RAISE EXCEPTION 'Collection exceeds settlement receivable';
 END IF;

 RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13df_receivable_serialize
BEFORE INSERT ON "HrPayrollSettlementReceivableCollection"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13df_receivable_guard
BEFORE INSERT ON "HrPayrollSettlementReceivableCollection"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_receivable_collection();

CREATE TRIGGER r13df_receivable_immutable
BEFORE UPDATE OR DELETE
ON "HrPayrollSettlementReceivableCollection"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

-- Shared reference namespace for payroll monetary records.

CREATE FUNCTION r13df_assert_payroll_receipt_reference(
 requested_reference TEXT
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

 IF EXISTS (

  SELECT 1
  FROM "HrPayrollSalaryPayment"
  WHERE lower(btrim("paymentReference"))=
   lower(btrim(requested_reference))

  UNION ALL

  SELECT 1
  FROM "HrPayrollCreditDisbursement"
  WHERE lower(btrim("paymentReference"))=
   lower(btrim(requested_reference))

  UNION ALL

  SELECT 1
  FROM "HrPayrollStatutoryRemittance"
  WHERE lower(btrim("paymentReference"))=
   lower(btrim(requested_reference))

  UNION ALL

  SELECT 1
  FROM "HrPayrollSettlementPayment"
  WHERE lower(btrim("paymentReference"))=
   lower(btrim(requested_reference))

  UNION ALL

  SELECT 1
  FROM "HrPayrollSettlementReceivableCollection"
  WHERE lower(btrim("receiptReference"))=
   lower(btrim(requested_reference))

 ) THEN

  RAISE EXCEPTION 'Payroll monetary reference already recorded';

 END IF;

END;
$$;

CREATE FUNCTION r13df_payroll_receipt_reference_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

 IF TG_TABLE_NAME='HrPayrollSettlementReceivableCollection' THEN

  PERFORM r13df_assert_payroll_receipt_reference(
   NEW."receiptReference"
  );

 ELSE

  PERFORM r13df_assert_payroll_receipt_reference(
   NEW."paymentReference"
  );

 END IF;

 RETURN NEW;

END;
$$;

DO $$
DECLARE
 table_name TEXT;
BEGIN

 FOREACH table_name IN ARRAY ARRAY[
  'HrPayrollSalaryPayment',
  'HrPayrollCreditDisbursement',
  'HrPayrollStatutoryRemittance',
  'HrPayrollSettlementPayment',
  'HrPayrollSettlementReceivableCollection'
 ]
 LOOP

  EXECUTE format(
   'CREATE TRIGGER e_r13df_receipt_reference_guard
    BEFORE INSERT ON %I
    FOR EACH ROW
    EXECUTE FUNCTION r13df_payroll_receipt_reference_guard()',
   table_name
  );

 END LOOP;

END;
$$;

-- Keep monetary execution disabled until consolidated activation.

CREATE FUNCTION r13df_block_receivable_activation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

 RAISE EXCEPTION
  'Settlement receivable collection is not activated';

END;
$$;

CREATE TRIGGER z_r13df_receivable_activation_block
BEFORE INSERT ON "HrPayrollSettlementReceivableCollection"
FOR EACH ROW
EXECUTE FUNCTION r13df_block_receivable_activation();

-- Authoritative recorded receivable balances.

CREATE VIEW "HrPayrollSettlementReceivableRegister" AS

SELECT

 c."id" AS "settlementCaseId",

 c."employeeId",

 p."id" AS "proposalId",

 a."id" AS "approvalId",

 a."createdAt" AS "approvedAt",

 p."currency",

 -p."netPaisa"::numeric AS "recognizedReceivablePaisa",

 COALESCE(x.collected,0) AS "collectedPaisa",

 -p."netPaisa"::numeric-
  COALESCE(x.collected,0) AS "outstandingPaisa",

 COALESCE(x.collection_count,0) AS "collectionCount",

 CASE

  WHEN COALESCE(x.collected,0)>
   -p."netPaisa"::numeric
  THEN 'RECONCILIATION_REQUIRED'

  WHEN COALESCE(x.collected,0)=
   -p."netPaisa"::numeric
  THEN 'COLLECTED'

  WHEN COALESCE(x.collected,0)>0
  THEN 'PARTIALLY_COLLECTED'

  ELSE 'OUTSTANDING'

 END AS "status",

 FALSE AS "collectionAuthorized",

 FALSE AS "accountingPostingAuthorized"

FROM "HrPayrollSettlementApproval" a

JOIN "HrPayrollSettlementProposal" p
 ON p."id"=a."proposalId"

JOIN "HrPayrollSettlementCase" c
 ON c."id"=p."settlementCaseId"

LEFT JOIN LATERAL (

 SELECT

  SUM(r."amountPaisa") AS collected,

  COUNT(*) AS collection_count

 FROM "HrPayrollSettlementReceivableCollection" r

 WHERE r."approvalId"=a."id"

) x ON TRUE

WHERE a."decision"='APPROVED'

AND p."netPaisa"<0;

CREATE VIEW "R13PayrollSettlementCollectionEvidence" AS

SELECT

 r."id" AS "sourceId",

 r."approvalId",

 c."employeeId",

 c."id" AS "settlementCaseId",

 r."locationId",

 r."amountPaisa",

 r."currency",

 r."method",

 r."receiptReference",

 r."collectedById",

 r."verifiedById",

 r."collectedAt",

 r."createdAt",

 CASE

  WHEN r."method"='BANK_TRANSFER'
  THEN 'PAYROLL_BANK'

  ELSE 'PAYROLL_CASH'

 END AS "debitAccountRole",

 'PAYROLL_SETTLEMENT_RECEIVABLE'::text
  AS "creditAccountRole",

 'COLLECTION_ACCOUNT_VERIFICATION_REQUIRED'::text
  AS "evidenceState",

 FALSE AS "postingAuthorized"

FROM "HrPayrollSettlementReceivableCollection" r

JOIN "HrPayrollSettlementApproval" a
 ON a."id"=r."approvalId"

JOIN "HrPayrollSettlementProposal" p
 ON p."id"=a."proposalId"

JOIN "HrPayrollSettlementCase" c
 ON c."id"=p."settlementCaseId";

COMMIT;
