BEGIN;

CREATE OR REPLACE FUNCTION r13df_validate_settlement_credit_recovery()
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

 AND (

 line->>'disbursementId' IS NULL

 OR line->>'disbursementId'=NEW."disbursementId"::text

);

 IF matching_lines<>1
  OR allocated_amount<>NEW."amountPaisa"
 THEN
  RAISE EXCEPTION 'Settlement recovery does not match allocation';
 END IF;

 IF NOT EXISTS (

  SELECT 1

  FROM "HrPayrollSettlementVerification" v

  CROSS JOIN LATERAL jsonb_array_elements(
   v."calculationSnapshot"->'recoverableCredits'
  ) eligible

  WHERE v."id"=approval."verificationId"

  AND eligible->>'agreementId'=
   funding."agreementId"::text

  AND eligible->>'disbursementId'=
   NEW."disbursementId"::text

  AND (eligible->>'maximumRecoveryPaisa')::numeric
   >=NEW."amountPaisa"

 ) THEN

  RAISE EXCEPTION
   'Historical funded credit identity or recovery ceiling mismatch';

 END IF;

 PERFORM r13df_assert_unified_credit_capacity(
  NEW."disbursementId",
  NEW."amountPaisa"
 );

 RETURN NEW;

END;
$$;

COMMIT;
