BEGIN;

CREATE TABLE "HrPayrollSettlementCreditRecovery" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "approvalId" UUID NOT NULL
 REFERENCES "HrPayrollSettlementApproval"("id")
 ON DELETE RESTRICT,

 "allocationDecisionId" UUID NOT NULL
 REFERENCES "HrPayrollSettlementCreditAllocationDecision"("id")
 ON DELETE RESTRICT,

 "disbursementId" UUID NOT NULL
 REFERENCES "HrPayrollCreditDisbursement"("id")
 ON DELETE RESTRICT,

 "amountPaisa" BIGINT NOT NULL
 CHECK ("amountPaisa">0),

 "currency" TEXT NOT NULL DEFAULT 'PKR'
 CHECK ("currency"='PKR'),

 "evidence" TEXT NOT NULL
 CHECK (length(btrim("evidence")) BETWEEN 10 AND 2000),

 "recordedById" UUID NOT NULL
 REFERENCES "User"("id")
 ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL
 DEFAULT CURRENT_TIMESTAMP,

 UNIQUE ("approvalId","disbursementId"),

 UNIQUE ("allocationDecisionId","disbursementId")

);

CREATE INDEX
 "HrPayrollSettlementCreditRecovery_disbursementId_idx"
ON "HrPayrollSettlementCreditRecovery"("disbursementId");

-- Common recovery history across both payroll workflows.

CREATE VIEW "HrPayrollUnifiedCreditRecoveryRegister" AS

SELECT

 r."id" AS "recoveryId",

 r."disbursementId",

 'REGULAR_PAYROLL'::text AS "recoveryType",

 r."authorizationId" AS "authorizationId",

 NULL::uuid AS "settlementApprovalId",

 r."amountPaisa",

 r."currency",

 r."recordedById",

 r."createdAt"

FROM "HrPayrollCreditRecovery" r

UNION ALL

SELECT

 r."id",

 r."disbursementId",

 'FINAL_SETTLEMENT'::text,

 NULL::uuid,

 r."approvalId",

 r."amountPaisa",

 r."currency",

 r."recordedById",

 r."createdAt"

FROM "HrPayrollSettlementCreditRecovery" r;

-- Shared credit balance enforcement.

CREATE FUNCTION r13df_assert_unified_credit_capacity(
 funding_id UUID,
 proposed_amount BIGINT
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
 principal NUMERIC;
 recovered NUMERIC;
BEGIN

 IF proposed_amount IS NULL OR proposed_amount<=0 THEN
  RAISE EXCEPTION 'Positive credit recovery required';
 END IF;

 SELECT "amountPaisa"
 INTO principal
 FROM "HrPayrollCreditDisbursement"
 WHERE "id"=funding_id
 FOR UPDATE;

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Actual credit disbursement required';
 END IF;

 SELECT COALESCE(SUM("amountPaisa"),0)
 INTO recovered
 FROM "HrPayrollUnifiedCreditRecoveryRegister"
 WHERE "disbursementId"=funding_id;

 IF recovered+proposed_amount>principal THEN
  RAISE EXCEPTION
   'Combined payroll and settlement recovery exceeds funded balance';
 END IF;

END;
$$;

CREATE FUNCTION r13df_validate_regular_unified_recovery()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

 PERFORM r13df_assert_unified_credit_capacity(
  NEW."disbursementId",
  NEW."amountPaisa"
 );

 RETURN NEW;

END;
$$;

CREATE TRIGGER y_r13df_regular_unified_recovery
BEFORE INSERT
ON "HrPayrollCreditRecovery"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_regular_unified_recovery();

-- Settlement recovery must originate from an approved
-- verified proposal and its independently approved allocation.

CREATE FUNCTION r13df_validate_settlement_credit_recovery()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 approval RECORD;
 allocation RECORD;
 funding RECORD;
 matching_lines INTEGER;
 allocated_amount NUMERIC;
BEGIN

 SELECT

  a."decision",

  a."approvedById",

  a."createdAt" AS approved_at,

  p."proposedById",

  p."settlementCaseId",

  p."currency",

  c."employeeId",

  c."createdById" AS case_creator,

  l."verificationId",

  l."allocationDecisionId",

  l."calculationDigest"

 INTO approval

 FROM "HrPayrollSettlementApproval" a

 JOIN "HrPayrollSettlementProposal" p
  ON p."id"=a."proposalId"

 JOIN "HrPayrollSettlementCase" c
  ON c."id"=p."settlementCaseId"

 JOIN "HrPayrollSettlementProposalVerification" l
  ON l."proposalId"=p."id"

 WHERE a."id"=NEW."approvalId";

 IF NOT FOUND OR approval."decision"<>'APPROVED' THEN
  RAISE EXCEPTION 'Approved verified settlement required';
 END IF;

 IF approval."allocationDecisionId"
  IS DISTINCT FROM NEW."allocationDecisionId"
 THEN
  RAISE EXCEPTION 'Settlement allocation identity mismatch';
 END IF;

 IF approval."currency"<>NEW."currency" THEN
  RAISE EXCEPTION 'Settlement recovery currency mismatch';
 END IF;

 SELECT

  x.*,

  d."decision" AS allocation_decision,

  d."decidedById" AS allocation_reviewer

 INTO allocation

 FROM "HrPayrollSettlementCreditAllocationDecision" d

 JOIN "HrPayrollSettlementCreditAllocation" x
  ON x."id"=d."allocationId"

 WHERE d."id"=NEW."allocationDecisionId";

 IF NOT FOUND
  OR allocation.allocation_decision<>'APPROVED'
  OR allocation."verificationId"<>approval."verificationId"
  OR allocation."calculationDigest"<>approval."calculationDigest"
 THEN
  RAISE EXCEPTION 'Matching approved allocation required';
 END IF;

 IF NEW."recordedById" IN (

  approval."proposedById",

  approval.case_creator,

  allocation.allocation_reviewer

 ) THEN
  RAISE EXCEPTION 'Independent settlement recovery actor required';
 END IF;

 -- The final approval actor records the recovery as part
 -- of the same financial authorization transaction.

 IF NEW."recordedById"<>approval."approvedById" THEN
  RAISE EXCEPTION 'Recovery must originate from final approval actor';
 END IF;

 SELECT

  d."agreementId",

  d."currency",

  d."disbursedAt",

  c."employeeId"

 INTO funding

 FROM "HrPayrollCreditDisbursement" d

 JOIN "HrPayrollCreditAgreement" c
  ON c."id"=d."agreementId"

 WHERE d."id"=NEW."disbursementId";

 IF NOT FOUND
  OR funding."employeeId"<>approval."employeeId"
  OR funding."currency"<>NEW."currency"
  OR funding."disbursedAt">approval.approved_at
 THEN
  RAISE EXCEPTION 'Invalid settlement credit funding evidence';
 END IF;

 SELECT

  COUNT(*),

  COALESCE(SUM((line->>'amountPaisa')::numeric),0)

 INTO matching_lines,allocated_amount

 FROM jsonb_array_elements(
  allocation."allocations"
 ) line

 WHERE line->>'agreementId'=funding."agreementId"::text

 AND line->>'disbursementId'=NEW."disbursementId"::text;

 IF matching_lines<>1
  OR allocated_amount<>NEW."amountPaisa"
 THEN
  RAISE EXCEPTION 'Settlement recovery does not match allocation';
 END IF;

 PERFORM r13df_assert_unified_credit_capacity(
  NEW."disbursementId",
  NEW."amountPaisa"
 );

 RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13df_settlement_recovery_serialize
BEFORE INSERT
ON "HrPayrollSettlementCreditRecovery"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13df_settlement_recovery_validate
BEFORE INSERT
ON "HrPayrollSettlementCreditRecovery"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_settlement_credit_recovery();

CREATE TRIGGER r13df_settlement_recovery_immutable
BEFORE UPDATE OR DELETE
ON "HrPayrollSettlementCreditRecovery"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

-- Extend the existing balance view without changing
-- its public column names or monetary data types.

CREATE OR REPLACE VIEW "HrPayrollCreditBalanceView" AS

SELECT

 c.id AS "agreementId",

 c."employeeId",

 c.kind,

 c."principalPaisa" AS "requestedPrincipalPaisa",

 COALESCE(d."amountPaisa",0) AS "disbursedPaisa",

 COALESCE(r.recovered,0) AS "recoveredPaisa",

 COALESCE(d."amountPaisa",0)-
  COALESCE(r.recovered,0) AS "outstandingPaisa",

 CASE

  WHEN d.id IS NULL THEN 'NOT_DISBURSED'

  WHEN d."amountPaisa"=COALESCE(r.recovered,0)
   THEN 'RECOVERED'

  WHEN COALESCE(r.recovered,0)>0
   THEN 'PARTIALLY_RECOVERED'

  ELSE 'OUTSTANDING'

 END AS "financialStatus"

FROM "HrPayrollCreditAgreement" c

LEFT JOIN "HrPayrollCreditDisbursement" d
 ON d."agreementId"=c.id

LEFT JOIN LATERAL (

 SELECT SUM(x."amountPaisa") AS recovered

 FROM "HrPayrollUnifiedCreditRecoveryRegister" x

 WHERE x."disbursementId"=d.id

) r ON TRUE;

-- Deferred integrity enforcement ensures settlement
-- approval cannot commit with missing allocated recoveries.

CREATE FUNCTION r13df_assert_atomic_settlement_recovery()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 expected NUMERIC;
 actual NUMERIC;
 linked_decision UUID;
BEGIN

 IF NEW."decision"<>'APPROVED' THEN
  RETURN NEW;
 END IF;

 SELECT

  l."allocationDecisionId",

  COALESCE((

   SELECT SUM((line->>'amountPaisa')::numeric)

   FROM jsonb_array_elements(
    p."calculationEvidence"->'lines'
   ) line

   WHERE line->>'kind'='DEDUCTION'
   AND line->>'code'='CREDIT_RECOVERY'

  ),0)

 INTO linked_decision,expected

 FROM "HrPayrollSettlementProposal" p

 JOIN "HrPayrollSettlementProposalVerification" l
  ON l."proposalId"=p."id"

 WHERE p."id"=NEW."proposalId";

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Verified settlement proposal required';
 END IF;

 IF expected>0 AND linked_decision IS NULL THEN
  RAISE EXCEPTION 'Approved settlement allocation required';
 END IF;

 SELECT COALESCE(SUM("amountPaisa"),0)
 INTO actual

 FROM "HrPayrollSettlementCreditRecovery"

 WHERE "approvalId"=NEW."id";

 IF actual<>expected THEN
  RAISE EXCEPTION
   'Settlement approval and credit recovery must reconcile atomically';
 END IF;

 RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
 r13df_atomic_settlement_recovery_required

AFTER INSERT
ON "HrPayrollSettlementApproval"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION r13df_assert_atomic_settlement_recovery();

-- Keep financial execution blocked until the remaining
-- entitlement and accounting authorization is implemented.

CREATE FUNCTION r13df_block_settlement_credit_activation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

 RAISE EXCEPTION
  'Settlement credit financial execution is not activated';

END;
$$;

CREATE TRIGGER z_r13df_settlement_credit_activation_block
BEFORE INSERT
ON "HrPayrollSettlementCreditRecovery"
FOR EACH ROW
EXECUTE FUNCTION r13df_block_settlement_credit_activation();

-- Unified credit reconciliation for financial reporting.

CREATE VIEW "HrPayrollUnifiedCreditReconciliation" AS

SELECT

 b."agreementId",

 b."employeeId",

 b."kind",

 b."requestedPrincipalPaisa",

 b."disbursedPaisa",

 COALESCE(r.regular_recovery,0)
  AS "regularPayrollRecoveryPaisa",

 COALESCE(r.settlement_recovery,0)
  AS "settlementRecoveryPaisa",

 b."recoveredPaisa",

 b."outstandingPaisa",

 b."financialStatus",

 CASE

  WHEN b."outstandingPaisa"<0
   THEN 'OVER_RECOVERY'

  WHEN b."recoveredPaisa"<>
   COALESCE(r.regular_recovery,0)+
   COALESCE(r.settlement_recovery,0)
   THEN 'RECOVERY_MISMATCH'

  WHEN b."disbursedPaisa"<>
   b."recoveredPaisa"+b."outstandingPaisa"
   THEN 'BALANCE_MISMATCH'

  ELSE 'RECONCILED'

 END AS "reconciliationStatus"

FROM "HrPayrollCreditBalanceView" b

LEFT JOIN "HrPayrollCreditDisbursement" d
 ON d."agreementId"=b."agreementId"

LEFT JOIN LATERAL (

 SELECT

  SUM(x."amountPaisa") FILTER (
   WHERE x."recoveryType"='REGULAR_PAYROLL'
  ) AS regular_recovery,

  SUM(x."amountPaisa") FILTER (
   WHERE x."recoveryType"='FINAL_SETTLEMENT'
  ) AS settlement_recovery

 FROM "HrPayrollUnifiedCreditRecoveryRegister" x

 WHERE x."disbursementId"=d."id"

) r ON TRUE;

COMMIT;
