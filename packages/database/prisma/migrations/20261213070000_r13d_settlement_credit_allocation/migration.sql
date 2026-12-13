BEGIN;

CREATE TABLE "HrPayrollSettlementCreditAllocation" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "verificationId" UUID NOT NULL
 REFERENCES "HrPayrollSettlementVerification"("id")
 ON DELETE RESTRICT,

 "version" INTEGER NOT NULL CHECK ("version">0),

 "calculationDigest" TEXT NOT NULL
 CHECK ("calculationDigest" ~ '^[0-9a-f]{64}$'),

 "amountPaisa" BIGINT NOT NULL CHECK ("amountPaisa">0),

 "allocations" JSONB NOT NULL
 CHECK (jsonb_typeof("allocations")='array'),

 "reason" TEXT NOT NULL
 CHECK (length(btrim("reason")) BETWEEN 5 AND 2000),

 "preparedById" UUID NOT NULL
 REFERENCES "User"("id") ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL
 DEFAULT CURRENT_TIMESTAMP,

 UNIQUE ("verificationId","version")

);

CREATE TABLE "HrPayrollSettlementCreditAllocationDecision" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "allocationId" UUID NOT NULL UNIQUE
 REFERENCES "HrPayrollSettlementCreditAllocation"("id")
 ON DELETE RESTRICT,

 "decision" TEXT NOT NULL
 CHECK ("decision" IN ('APPROVED','REJECTED')),

 "reason" TEXT NOT NULL
 CHECK (length(btrim("reason")) BETWEEN 5 AND 2000),

 "decidedById" UUID NOT NULL
 REFERENCES "User"("id") ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL
 DEFAULT CURRENT_TIMESTAMP

);

CREATE FUNCTION r13df_assert_credit_allocation(
 verification_id UUID,
 calculation_digest TEXT,
 allocation_amount BIGINT,
 allocation_lines JSONB
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
 v RECORD;
 item JSONB;
 eligible JSONB;
 requested NUMERIC;
 total NUMERIC:=0;
 deduction NUMERIC;
 current_balance NUMERIC;
 credit_employee UUID;
 credit_disbursement UUID;
 agreement_id UUID;
 seen UUID[]:=ARRAY[]::UUID[];
BEGIN

 SELECT
  x.*,
  c."employeeId",
  d."decision" AS review_decision
 INTO v
 FROM "HrPayrollSettlementVerification" x
 JOIN "HrPayrollSettlementCase" c
  ON c."id"=x."settlementCaseId"
 JOIN "HrPayrollSettlementVerificationDecision" d
  ON d."verificationId"=x."id"
 WHERE x."id"=verification_id;

 IF NOT FOUND OR v.review_decision<>'REVIEWED' THEN
  RAISE EXCEPTION 'Documentary reviewed verification required';
 END IF;

 IF v."calculationDigest"<>calculation_digest THEN
  RAISE EXCEPTION 'Calculation digest mismatch';
 END IF;

 IF EXISTS (
  SELECT 1
  FROM "HrPayrollSettlementVerification" newer
  WHERE newer."settlementCaseId"=v."settlementCaseId"
  AND newer."version">v."version"
 ) THEN
  RAISE EXCEPTION 'Settlement verification superseded';
 END IF;

 IF EXISTS (
  SELECT 1
  FROM "HrPayrollSettlementApproval" a
  JOIN "HrPayrollSettlementProposal" p
   ON p."id"=a."proposalId"
  WHERE p."settlementCaseId"=v."settlementCaseId"
  AND a."decision"='APPROVED'
 ) THEN
  RAISE EXCEPTION 'Settlement already financially approved';
 END IF;

 SELECT COALESCE(SUM((line->>'amountPaisa')::numeric),0)
 INTO deduction
 FROM jsonb_array_elements(
  v."calculationSnapshot"->'lines'
 ) line
 WHERE line->>'kind'='DEDUCTION'
 AND line->>'code'='CREDIT_RECOVERY';

 IF deduction<=0 OR deduction<>allocation_amount THEN
  RAISE EXCEPTION 'Allocation must match verified credit deduction';
 END IF;

 IF jsonb_typeof(allocation_lines) IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'Allocation array required';
 END IF;

 IF jsonb_array_length(allocation_lines) NOT BETWEEN 1 AND 500 THEN
  RAISE EXCEPTION 'Invalid allocation count';
 END IF;

 FOR item IN
  SELECT value FROM jsonb_array_elements(allocation_lines)
 LOOP

  IF jsonb_typeof(item) IS DISTINCT FROM 'object'
   OR COALESCE(item->>'amountPaisa','') !~ '^[0-9]{1,19}$'
  THEN
   RAISE EXCEPTION 'Invalid credit allocation line';
  END IF;

  agreement_id:=(item->>'agreementId')::uuid;
  requested:=(item->>'amountPaisa')::numeric;

  IF agreement_id IS NULL
   OR requested<=0
   OR requested>9223372036854775807
   OR agreement_id=ANY(seen)
  THEN
   RAISE EXCEPTION 'Invalid or duplicate credit agreement';
  END IF;

  seen:=array_append(seen,agreement_id);

  SELECT value
  INTO eligible
  FROM jsonb_array_elements(
   v."calculationSnapshot"->'recoverableCredits'
  )
  WHERE value->>'agreementId'=agreement_id::text;

  IF NOT FOUND
   OR eligible->>'maximumRecoveryPaisa' IS NULL
   OR requested>(eligible->>'maximumRecoveryPaisa')::numeric
  THEN
   RAISE EXCEPTION 'Allocation exceeds historical eligible credit';
  END IF;

  SELECT
   b."employeeId",
   b."outstandingPaisa",
   f."id"
  INTO
   credit_employee,
   current_balance,
   credit_disbursement
  FROM "HrPayrollCreditBalanceView" b
  JOIN "HrPayrollCreditDisbursement" f
   ON f."agreementId"=b."agreementId"
  WHERE b."agreementId"=agreement_id;

  IF NOT FOUND
   OR credit_employee<>v."employeeId"
   OR credit_disbursement IS DISTINCT FROM
    (eligible->>'disbursementId')::uuid
   OR current_balance IS NULL
   OR requested>current_balance
  THEN
   RAISE EXCEPTION 'Current funded credit balance insufficient';
  END IF;

  total:=total+requested;

 END LOOP;

 IF total<>allocation_amount THEN
  RAISE EXCEPTION 'Credit allocation total mismatch';
 END IF;

END;
$$;

CREATE FUNCTION r13df_validate_credit_allocation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 expected_version INTEGER;
BEGIN

 SELECT COALESCE(MAX("version"),0)+1
 INTO expected_version
 FROM "HrPayrollSettlementCreditAllocation"
 WHERE "verificationId"=NEW."verificationId";

 IF NEW."version"<>expected_version THEN
  RAISE EXCEPTION 'Invalid allocation version';
 END IF;

 IF EXISTS (
  SELECT 1
  FROM "HrPayrollSettlementCreditAllocation" a
  LEFT JOIN "HrPayrollSettlementCreditAllocationDecision" d
   ON d."allocationId"=a."id"
  WHERE a."verificationId"=NEW."verificationId"
  AND (
   d."id" IS NULL OR d."decision"='APPROVED'
  )
 ) THEN
  RAISE EXCEPTION 'Pending or approved allocation already exists';
 END IF;

 PERFORM r13df_assert_credit_allocation(
  NEW."verificationId",
  NEW."calculationDigest",
  NEW."amountPaisa",
  NEW."allocations"
 );

 RETURN NEW;

END;
$$;

CREATE FUNCTION r13df_validate_credit_allocation_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 a RECORD;
BEGIN

 SELECT
  x.*,
  v."preparedById" AS verification_preparer,
  c."createdById" AS case_creator
 INTO a
 FROM "HrPayrollSettlementCreditAllocation" x
 JOIN "HrPayrollSettlementVerification" v
  ON v."id"=x."verificationId"
 JOIN "HrPayrollSettlementCase" c
  ON c."id"=v."settlementCaseId"
 WHERE x."id"=NEW."allocationId";

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Credit allocation not found';
 END IF;

 IF NEW."decidedById" IN (
  a."preparedById",
  a.verification_preparer,
  a.case_creator
 ) THEN
  RAISE EXCEPTION 'Independent allocation reviewer required';
 END IF;

 IF EXISTS (
  SELECT 1
  FROM "HrPayrollSettlementCreditAllocation" newer
  WHERE newer."verificationId"=a."verificationId"
  AND newer."version">a."version"
 ) THEN
  RAISE EXCEPTION 'Allocation superseded';
 END IF;

 IF NEW."decision"='APPROVED' THEN

  PERFORM r13df_assert_credit_allocation(
   a."verificationId",
   a."calculationDigest",
   a."amountPaisa",
   a."allocations"
  );

 END IF;

 RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13df_allocation_serialize
BEFORE INSERT ON "HrPayrollSettlementCreditAllocation"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13df_allocation_validate
BEFORE INSERT ON "HrPayrollSettlementCreditAllocation"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_credit_allocation();

CREATE TRIGGER r13df_allocation_immutable
BEFORE UPDATE OR DELETE
ON "HrPayrollSettlementCreditAllocation"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE TRIGGER a_r13df_allocation_decision_serialize
BEFORE INSERT
ON "HrPayrollSettlementCreditAllocationDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13df_allocation_decision_validate
BEFORE INSERT
ON "HrPayrollSettlementCreditAllocationDecision"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_credit_allocation_decision();

CREATE TRIGGER r13df_allocation_decision_immutable
BEFORE UPDATE OR DELETE
ON "HrPayrollSettlementCreditAllocationDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE VIEW "HrPayrollSettlementCreditAllocationRegister" AS

SELECT

 a.*,

 v."settlementCaseId",

 c."employeeId",

 d."id" AS "decisionId",

 d."decidedById",

 d."createdAt" AS "decidedAt",

 d."reason" AS "decisionReason",

 CASE

  WHEN EXISTS (
   SELECT 1
   FROM "HrPayrollSettlementVerification" newer
   WHERE newer."settlementCaseId"=v."settlementCaseId"
   AND newer."version">v."version"
  ) THEN 'SUPERSEDED'

  ELSE COALESCE(d."decision",'PENDING')

 END AS "status",

 FALSE AS "creditRecoveryExecuted",

 FALSE AS "financialActivation"

FROM "HrPayrollSettlementCreditAllocation" a

JOIN "HrPayrollSettlementVerification" v
 ON v."id"=a."verificationId"

JOIN "HrPayrollSettlementCase" c
 ON c."id"=v."settlementCaseId"

LEFT JOIN "HrPayrollSettlementCreditAllocationDecision" d
 ON d."allocationId"=a."id";

COMMIT;
