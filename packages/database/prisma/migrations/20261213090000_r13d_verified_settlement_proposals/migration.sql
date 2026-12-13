BEGIN;

CREATE OR REPLACE FUNCTION r13d4g_validate_settlement_evidence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    line JSONB;
    line_amount NUMERIC;
    gross_total NUMERIC := 0;
    deduction_total NUMERIC := 0;
    seen_codes TEXT[] := ARRAY[]::TEXT[];
    seen_references TEXT[] := ARRAY[]::TEXT[];
    line_code TEXT;
    line_reference TEXT;
BEGIN

    IF jsonb_typeof(
        NEW."calculationEvidence"->'lines'
    ) IS DISTINCT FROM 'array'
    THEN

        RAISE EXCEPTION
            'Settlement evidence lines required';

    END IF;

    IF jsonb_array_length(
        NEW."calculationEvidence"->'lines'
    ) NOT BETWEEN 1 AND 30
    THEN

        RAISE EXCEPTION
            'Invalid settlement evidence line count';

    END IF;

    FOR line IN

        SELECT value

        FROM jsonb_array_elements(
            NEW."calculationEvidence"->'lines'
        )

    LOOP

        line_code := line->>'code';

        line_reference :=
            lower(btrim(line->>'sourceReference'));

        IF line_code IS NULL
           OR line_reference IS NULL
           OR length(line_reference) NOT BETWEEN 3 AND 200
           OR line_code=ANY(seen_codes)
           OR line_reference=ANY(seen_references)
        THEN

            RAISE EXCEPTION
                'Invalid or duplicate settlement evidence';

        END IF;

        seen_codes :=
            array_append(seen_codes,line_code);

        seen_references :=
            array_append(seen_references,line_reference);

        IF COALESCE(line->>'amountPaisa','')
            !~ '^[0-9]{1,19}$'
        THEN

            RAISE EXCEPTION
                'Invalid settlement monetary evidence';

        END IF;

        line_amount :=
            (line->>'amountPaisa')::NUMERIC;

        IF line_amount<=0
           OR line_amount>9223372036854775807
        THEN

            RAISE EXCEPTION
                'Settlement amount out of range';

        END IF;

        IF line->>'kind'='EARNING'
           AND line_code IN (
               'OUTSTANDING_SALARY',
               'LEAVE_ENCASHMENT',
               'GRATUITY',
               'NOTICE_PAY',
               'BONUS',
               'OTHER_EARNINGS','COMMISSION'
           )
        THEN

            gross_total := gross_total+line_amount;

        ELSIF line->>'kind'='DEDUCTION'
           AND line_code IN (
               'INCOME_TAX',
               'CREDIT_RECOVERY',
               'NOTICE_RECOVERY',
               'OTHER_DEDUCTIONS'
           )
        THEN

            deduction_total :=
                deduction_total+line_amount;

        ELSE

            RAISE EXCEPTION
                'Unsupported settlement evidence classification';

        END IF;

    END LOOP;

    IF gross_total IS DISTINCT FROM NEW."grossPaisa"::NUMERIC

       OR deduction_total
          IS DISTINCT FROM NEW."deductionPaisa"::NUMERIC

       OR gross_total-deduction_total
          IS DISTINCT FROM NEW."netPaisa"::NUMERIC

    THEN

        RAISE EXCEPTION
            'Settlement financial totals do not reconcile';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TABLE "HrPayrollSettlementProposalVerification" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "proposalId" UUID NOT NULL UNIQUE
 REFERENCES "HrPayrollSettlementProposal"("id")
 ON DELETE RESTRICT,

 "verificationId" UUID NOT NULL UNIQUE
 REFERENCES "HrPayrollSettlementVerification"("id")
 ON DELETE RESTRICT,

 "allocationDecisionId" UUID UNIQUE
 REFERENCES "HrPayrollSettlementCreditAllocationDecision"("id")
 ON DELETE RESTRICT,

 "calculationDigest" TEXT NOT NULL
 CHECK ("calculationDigest" ~ '^[0-9a-f]{64}$'),

 "linkedById" UUID NOT NULL
 REFERENCES "User"("id")
 ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL
 DEFAULT CURRENT_TIMESTAMP

);

CREATE FUNCTION r13df_validate_proposal_verification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 v RECORD;
 p RECORD;
 allocation RECORD;
 credit_total NUMERIC;
 line_count INTEGER;
 matched_count INTEGER;
BEGIN

 SELECT
  x.*,
  d."decision" AS review_decision,
  d."reviewedById" AS reviewer_id,
  c."createdById" AS case_creator

 INTO v

 FROM "HrPayrollSettlementVerification" x

 JOIN "HrPayrollSettlementVerificationDecision" d
  ON d."verificationId"=x."id"

 JOIN "HrPayrollSettlementCase" c
  ON c."id"=x."settlementCaseId"

 WHERE x."id"=NEW."verificationId";

 IF NOT FOUND OR v.review_decision<>'REVIEWED' THEN
  RAISE EXCEPTION 'Reviewed verification required';
 END IF;

 IF v."calculationDigest"<>NEW."calculationDigest" THEN
  RAISE EXCEPTION 'Settlement calculation digest mismatch';
 END IF;

 IF EXISTS (

  SELECT 1
  FROM "HrPayrollSettlementVerification" newer
  WHERE newer."settlementCaseId"=v."settlementCaseId"
  AND newer."version">v."version"

 ) THEN
  RAISE EXCEPTION 'Settlement verification superseded';
 END IF;

 IF NEW."linkedById" IN (
  v."preparedById",
  v.reviewer_id,
  v.case_creator
 ) THEN
  RAISE EXCEPTION 'Independent proposal preparer required';
 END IF;

 SELECT *
 INTO p
 FROM "HrPayrollSettlementProposal"
 WHERE "id"=NEW."proposalId";

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Settlement proposal missing';
 END IF;

 IF p."settlementCaseId"<>v."settlementCaseId"
 OR p."currency"<>v."currency"
 OR p."grossPaisa"<>v."grossPaisa"
 OR p."deductionPaisa"<>v."deductionPaisa"
 OR p."netPaisa"<>v."netPaisa"
 OR p."proposedById"<>NEW."linkedById"
 THEN
  RAISE EXCEPTION 'Settlement proposal evidence mismatch';
 END IF;

 IF p."calculationEvidence"->>'calculationDigest'
  IS DISTINCT FROM NEW."calculationDigest"
 THEN
  RAISE EXCEPTION 'Proposal calculation digest mismatch';
 END IF;

 IF p."calculationEvidence"->>'verificationId'
  IS DISTINCT FROM NEW."verificationId"::text
 THEN
  RAISE EXCEPTION 'Proposal verification identity mismatch';
 END IF;

 SELECT COUNT(*)
 INTO line_count
 FROM jsonb_array_elements(
  v."calculationSnapshot"->'lines'
 );

 SELECT COUNT(*)
 INTO matched_count

 FROM jsonb_array_elements(
  v."calculationSnapshot"->'lines'
 ) original_line

 JOIN jsonb_array_elements(
  p."calculationEvidence"->'lines'
 ) proposal_line

 ON original_line->>'code'=proposal_line->>'code'

 AND original_line->>'kind'=proposal_line->>'kind'

 AND (original_line->>'amountPaisa')::numeric=
     (proposal_line->>'amountPaisa')::numeric;

 IF line_count<>matched_count
 OR line_count<>jsonb_array_length(
  p."calculationEvidence"->'lines'
 )
 THEN
  RAISE EXCEPTION 'Settlement proposal lines do not match verification';
 END IF;

 SELECT COALESCE(
  SUM((line->>'amountPaisa')::numeric),0
 )
 INTO credit_total

 FROM jsonb_array_elements(
  v."calculationSnapshot"->'lines'
 ) line

 WHERE line->>'kind'='DEDUCTION'
 AND line->>'code'='CREDIT_RECOVERY';

 IF credit_total>0 THEN

  SELECT
   a.*,
   d."decision" AS allocation_decision

  INTO allocation

  FROM "HrPayrollSettlementCreditAllocationDecision" d

  JOIN "HrPayrollSettlementCreditAllocation" a
   ON a."id"=d."allocationId"

  WHERE d."id"=NEW."allocationDecisionId";

  IF NOT FOUND
   OR allocation.allocation_decision<>'APPROVED'
   OR allocation."verificationId"<>NEW."verificationId"
   OR allocation."calculationDigest"<>NEW."calculationDigest"
   OR allocation."amountPaisa"<>credit_total
  THEN
   RAISE EXCEPTION 'Approved matching credit allocation required';
  END IF;

  PERFORM r13df_assert_credit_allocation(
   allocation."verificationId",
   allocation."calculationDigest",
   allocation."amountPaisa",
   allocation."allocations"
  );

 ELSIF NEW."allocationDecisionId" IS NOT NULL THEN

  RAISE EXCEPTION 'Unexpected credit allocation';

 END IF;

 RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13df_proposal_link_serialize
BEFORE INSERT
ON "HrPayrollSettlementProposalVerification"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13df_proposal_link_validate
BEFORE INSERT
ON "HrPayrollSettlementProposalVerification"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_proposal_verification();

CREATE TRIGGER r13df_proposal_link_immutable
BEFORE UPDATE OR DELETE
ON "HrPayrollSettlementProposalVerification"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE FUNCTION r13df_require_verified_proposal_link()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

 IF NEW."calculationEvidence"->>'evidenceOrigin'
  ='REVIEWED_CALCULATION'

 AND NOT EXISTS (

  SELECT 1
  FROM "HrPayrollSettlementProposalVerification" l
  WHERE l."proposalId"=NEW."id"

 ) THEN

  RAISE EXCEPTION 'Verified settlement proposal linkage required';

 END IF;

 RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER r13df_verified_proposal_link_required
AFTER INSERT
ON "HrPayrollSettlementProposal"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION r13df_require_verified_proposal_link();

CREATE VIEW "HrPayrollVerifiedSettlementProposalRegister" AS

SELECT

 l."id" AS "linkId",

 l."verificationId",

 l."allocationDecisionId",

 l."calculationDigest",

 p."id" AS "proposalId",

 p."settlementCaseId",

 c."employeeId",

 p."version",

 p."currency",

 p."grossPaisa",

 p."deductionPaisa",

 p."netPaisa",

 p."proposedById",

 p."createdAt",

 a."id" AS "approvalId",

 COALESCE(a."decision",'PENDING') AS "status",

 EXISTS (

  SELECT 1

  FROM "HrPayrollSettlementVerification" newer

  WHERE newer."settlementCaseId"=v."settlementCaseId"

  AND newer."version">v."version"

 ) AS "verificationSuperseded",

 FALSE AS "entitlementVerified",

 FALSE AS "financialApprovalAuthorized",

 FALSE AS "financialActivation"

FROM "HrPayrollSettlementProposalVerification" l

JOIN "HrPayrollSettlementProposal" p
 ON p."id"=l."proposalId"

JOIN "HrPayrollSettlementVerification" v
 ON v."id"=l."verificationId"

JOIN "HrPayrollSettlementCase" c
 ON c."id"=p."settlementCaseId"

LEFT JOIN "HrPayrollSettlementApproval" a
 ON a."proposalId"=p."id";

COMMIT;
