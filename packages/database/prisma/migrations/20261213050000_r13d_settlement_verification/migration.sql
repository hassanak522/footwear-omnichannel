BEGIN;

CREATE TABLE "HrPayrollSettlementVerification" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "settlementCaseId" UUID NOT NULL
  REFERENCES "HrPayrollSettlementCase"("id")
  ON DELETE RESTRICT,

 "policyId" UUID NOT NULL
  REFERENCES "HrPayrollSettlementPolicy"("id")
  ON DELETE RESTRICT,

 "version" INTEGER NOT NULL CHECK ("version">0),

 "currency" TEXT NOT NULL DEFAULT 'PKR'
  CHECK ("currency"='PKR'),

 "grossPaisa" BIGINT NOT NULL
  CHECK ("grossPaisa">=0),

 "deductionPaisa" BIGINT NOT NULL
  CHECK ("deductionPaisa">=0),

 "netPaisa" BIGINT NOT NULL,

 "calculationInput" JSONB NOT NULL
  CHECK (jsonb_typeof("calculationInput")='object'),

 "calculationSnapshot" JSONB NOT NULL
  CHECK (jsonb_typeof("calculationSnapshot")='object'),

 "calculationDigest" TEXT NOT NULL
  CHECK ("calculationDigest" ~ '^[0-9a-f]{64}$'),

 "supportingReference" TEXT NOT NULL
  CHECK (length(btrim("supportingReference")) BETWEEN 5 AND 200),

 "preparedById" UUID NOT NULL
  REFERENCES "User"("id") ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

 UNIQUE ("settlementCaseId","version"),

 CHECK ("grossPaisa"-"deductionPaisa"="netPaisa")

);

CREATE TABLE "HrPayrollSettlementVerificationDecision" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "verificationId" UUID NOT NULL UNIQUE
  REFERENCES "HrPayrollSettlementVerification"("id")
  ON DELETE RESTRICT,

 "decision" TEXT NOT NULL
  CHECK ("decision" IN ('REVIEWED','REJECTED')),

 "reviewEvidence" JSONB NOT NULL
  CHECK (jsonb_typeof("reviewEvidence")='object'),

 "reason" TEXT NOT NULL
  CHECK (length(btrim("reason")) BETWEEN 5 AND 2000),

 "reviewedById" UUID NOT NULL
  REFERENCES "User"("id") ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP

);

CREATE FUNCTION r13df_validate_settlement_verification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 case_record RECORD;
 expected_version INTEGER;
 effective_policy UUID;
BEGIN

 SELECT *
 INTO case_record
 FROM "HrPayrollSettlementCase"
 WHERE "id"=NEW."settlementCaseId";

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Settlement case unavailable';
 END IF;

 SELECT p."id"
 INTO effective_policy
 FROM r13df_effective_settlement_policy(
  case_record."effectiveDate"
 ) p;

 IF effective_policy IS DISTINCT FROM NEW."policyId" THEN
  RAISE EXCEPTION 'Settlement policy mismatch';
 END IF;

 SELECT COALESCE(MAX("version"),0)+1
 INTO expected_version
 FROM "HrPayrollSettlementVerification"
 WHERE "settlementCaseId"=NEW."settlementCaseId";

 IF NEW."version"<>expected_version THEN
  RAISE EXCEPTION 'Invalid settlement verification version';
 END IF;

 IF EXISTS (
  SELECT 1
  FROM "HrPayrollSettlementVerification" v
  LEFT JOIN "HrPayrollSettlementVerificationDecision" d
   ON d."verificationId"=v."id"
  WHERE v."settlementCaseId"=NEW."settlementCaseId"
  AND d."id" IS NULL
 ) THEN
  RAISE EXCEPTION 'Pending settlement verification exists';
 END IF;

 IF EXISTS (
  SELECT 1
  FROM "HrPayrollSettlementProposal" p
  JOIN "HrPayrollSettlementApproval" a
   ON a."proposalId"=p."id"
  WHERE p."settlementCaseId"=NEW."settlementCaseId"
  AND a."decision"='APPROVED'
 ) THEN
  RAISE EXCEPTION 'Settlement already financially approved';
 END IF;

 IF NEW."calculationSnapshot"->>'settlementCaseId'
    IS DISTINCT FROM NEW."settlementCaseId"::text
 OR NEW."calculationSnapshot"->>'employeeId'
    IS DISTINCT FROM case_record."employeeId"::text
 OR NEW."calculationSnapshot"->>'policyId'
    IS DISTINCT FROM NEW."policyId"::text
 OR NEW."calculationSnapshot"->>'currency'
    IS DISTINCT FROM NEW."currency"
 OR NEW."calculationSnapshot"->>'grossPaisa'
    IS DISTINCT FROM NEW."grossPaisa"::text
 OR NEW."calculationSnapshot"->>'deductionPaisa'
    IS DISTINCT FROM NEW."deductionPaisa"::text
 OR NEW."calculationSnapshot"->>'netPaisa'
    IS DISTINCT FROM NEW."netPaisa"::text
 THEN
  RAISE EXCEPTION 'Settlement calculation snapshot mismatch';
 END IF;

 IF NEW."calculationSnapshot"->>'status'
    IS DISTINCT FROM 'POLICY_CALCULATED_UNVERIFIED'
 OR NEW."calculationSnapshot"->>'financialActivation'
    IS DISTINCT FROM 'false'
 THEN
  RAISE EXCEPTION 'Invalid settlement calculation status';
 END IF;

 RETURN NEW;

END;
$$;

CREATE FUNCTION r13df_validate_verification_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 verification RECORD;
 latest_version INTEGER;
 case_creator UUID;
BEGIN

 SELECT *
 INTO verification
 FROM "HrPayrollSettlementVerification"
 WHERE "id"=NEW."verificationId";

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Settlement verification unavailable';
 END IF;

 SELECT "createdById"
 INTO case_creator
 FROM "HrPayrollSettlementCase"
 WHERE "id"=verification."settlementCaseId";

 IF NEW."reviewedById"=verification."preparedById"
 OR NEW."reviewedById"=case_creator
 THEN
  RAISE EXCEPTION 'Independent settlement review required';
 END IF;

 SELECT MAX("version")
 INTO latest_version
 FROM "HrPayrollSettlementVerification"
 WHERE "settlementCaseId"=verification."settlementCaseId";

 IF verification."version"<>latest_version THEN
  RAISE EXCEPTION 'Superseded settlement verification';
 END IF;

 IF NEW."decision"='REVIEWED' THEN

  IF NEW."reviewEvidence"->>'calculationDigest'
     IS DISTINCT FROM verification."calculationDigest"
  THEN
   RAISE EXCEPTION 'Reviewed calculation digest mismatch';
  END IF;

  IF NEW."reviewEvidence"->>'financialApproval'
     IS DISTINCT FROM 'false'
  THEN
   RAISE EXCEPTION 'Documentary review cannot authorize settlement';
  END IF;

 END IF;

 RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13df_verification_serialize
BEFORE INSERT ON "HrPayrollSettlementVerification"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER a_r13df_verification_decision_serialize
BEFORE INSERT ON "HrPayrollSettlementVerificationDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13df_verification_guard
BEFORE INSERT ON "HrPayrollSettlementVerification"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_settlement_verification();

CREATE TRIGGER b_r13df_verification_decision_guard
BEFORE INSERT ON "HrPayrollSettlementVerificationDecision"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_verification_decision();

CREATE TRIGGER r13df_verification_immutable
BEFORE UPDATE OR DELETE ON "HrPayrollSettlementVerification"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE TRIGGER r13df_verification_decision_immutable
BEFORE UPDATE OR DELETE ON "HrPayrollSettlementVerificationDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE VIEW "HrPayrollSettlementVerificationRegister" AS

SELECT

 v."id",
 v."settlementCaseId",
 v."policyId",
 v."version",
 v."currency",
 v."grossPaisa",
 v."deductionPaisa",
 v."netPaisa",
 v."calculationDigest",
 v."supportingReference",
 v."preparedById",
 v."createdAt",

 d."id" AS "decisionId",
 d."reviewedById",
 d."createdAt" AS "reviewedAt",
 d."reason" AS "decisionReason",

 CASE

  WHEN EXISTS (
   SELECT 1
   FROM "HrPayrollSettlementVerification" newer
   WHERE newer."settlementCaseId"=v."settlementCaseId"
   AND newer."version">v."version"
  ) THEN 'SUPERSEDED'

  WHEN d."id" IS NULL THEN 'PENDING'

  WHEN d."decision"='REJECTED' THEN 'REJECTED'

  ELSE 'DOCUMENTARY_REVIEWED'

 END AS "status",

 FALSE AS "entitlementVerified",

 FALSE AS "financialApproval",

 FALSE AS "financialActivation"

FROM "HrPayrollSettlementVerification" v

LEFT JOIN "HrPayrollSettlementVerificationDecision" d
 ON d."verificationId"=v."id";

COMMIT;
