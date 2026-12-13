BEGIN;

CREATE TABLE "HrPayrollSettlementPolicy" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "version" INTEGER NOT NULL UNIQUE
  CHECK ("version">0),

 "effectiveFrom" DATE NOT NULL,

 "salaryDivisor" INTEGER NOT NULL
  CHECK ("salaryDivisor" BETWEEN 1 AND 31),

 "salaryBasis" TEXT NOT NULL
  CHECK ("salaryBasis" IN ('BASIC','RECURRING')),

 "leaveEncashmentEnabled" BOOLEAN NOT NULL,

 "leaveEncashmentMaximumDays" INTEGER NOT NULL
  CHECK ("leaveEncashmentMaximumDays" BETWEEN 0 AND 365),

 "gratuityEnabled" BOOLEAN NOT NULL,

 "gratuityMinimumServiceMonths" INTEGER NOT NULL
  CHECK ("gratuityMinimumServiceMonths" BETWEEN 0 AND 600),

 "gratuityDaysPerServiceYear" INTEGER NOT NULL
  CHECK ("gratuityDaysPerServiceYear" BETWEEN 0 AND 365),

 "noticePeriodDays" INTEGER NOT NULL
  CHECK ("noticePeriodDays" BETWEEN 0 AND 365),

 "creditRecoveryEnabled" BOOLEAN NOT NULL,

 "commissionSettlementEnabled" BOOLEAN NOT NULL,

 "bonusSettlementEnabled" BOOLEAN NOT NULL,

 "incomeTaxEnabled" BOOLEAN NOT NULL,

 "policyReference" TEXT NOT NULL
  CHECK (length(btrim("policyReference")) BETWEEN 3 AND 200),

 "reason" TEXT NOT NULL
  CHECK (length(btrim("reason")) BETWEEN 5 AND 2000),

 "preparedById" UUID NOT NULL
  REFERENCES "User"("id") ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

 CHECK (
  "leaveEncashmentEnabled"
  OR "leaveEncashmentMaximumDays"=0
 ),

 CHECK (
  "gratuityEnabled"
  OR "gratuityDaysPerServiceYear"=0
 ),

 CHECK (
  NOT "gratuityEnabled"
  OR "gratuityDaysPerServiceYear">0
 ),

 CHECK (
  NOT "leaveEncashmentEnabled"
  OR "leaveEncashmentMaximumDays">0
 )

);

CREATE TABLE "HrPayrollSettlementPolicyDecision" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "policyId" UUID NOT NULL UNIQUE
  REFERENCES "HrPayrollSettlementPolicy"("id")
  ON DELETE RESTRICT,

 "decision" TEXT NOT NULL
  CHECK ("decision" IN ('APPROVED','REJECTED')),

 "reason" TEXT NOT NULL
  CHECK (length(btrim("reason")) BETWEEN 5 AND 2000),

 "decidedById" UUID NOT NULL
  REFERENCES "User"("id") ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP

);

CREATE FUNCTION r13df_validate_policy()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 latest_version INTEGER;
BEGIN

 SELECT COALESCE(MAX("version"),0)
 INTO latest_version
 FROM "HrPayrollSettlementPolicy";

 IF NEW."version"<>latest_version+1 THEN
  RAISE EXCEPTION 'Invalid settlement policy version';
 END IF;

 IF EXISTS (
  SELECT 1
  FROM "HrPayrollSettlementPolicy" p
  LEFT JOIN "HrPayrollSettlementPolicyDecision" d
   ON d."policyId"=p."id"
  WHERE d."id" IS NULL
 ) THEN
  RAISE EXCEPTION 'Existing settlement policy requires decision';
 END IF;

 IF NEW."effectiveFrom"<CURRENT_DATE THEN
  RAISE EXCEPTION 'Retroactive settlement policy prohibited';
 END IF;

 RETURN NEW;

END;
$$;

CREATE FUNCTION r13df_validate_policy_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 policy RECORD;
BEGIN

 SELECT *
 INTO policy
 FROM "HrPayrollSettlementPolicy"
 WHERE "id"=NEW."policyId";

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Settlement policy unavailable';
 END IF;

 IF policy."preparedById"=NEW."decidedById" THEN
  RAISE EXCEPTION 'Independent settlement policy approval required';
 END IF;

 IF NEW."decision"='APPROVED' THEN

  IF policy."effectiveFrom"<CURRENT_DATE THEN
   RAISE EXCEPTION 'Policy effective date has expired';
  END IF;

  IF EXISTS (
   SELECT 1
   FROM "HrPayrollSettlementPolicy" p
   JOIN "HrPayrollSettlementPolicyDecision" d
    ON d."policyId"=p."id"
   WHERE d."decision"='APPROVED'
   AND p."effectiveFrom">=policy."effectiveFrom"
  ) THEN
   RAISE EXCEPTION 'Policy effective date conflicts with approved policy';
  END IF;

 END IF;

 RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13df_policy_serialize
BEFORE INSERT ON "HrPayrollSettlementPolicy"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER a_r13df_policy_decision_serialize
BEFORE INSERT ON "HrPayrollSettlementPolicyDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13df_policy_guard
BEFORE INSERT ON "HrPayrollSettlementPolicy"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_policy();

CREATE TRIGGER b_r13df_policy_decision_guard
BEFORE INSERT ON "HrPayrollSettlementPolicyDecision"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_policy_decision();

CREATE TRIGGER r13df_policy_immutable
BEFORE UPDATE OR DELETE ON "HrPayrollSettlementPolicy"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE TRIGGER r13df_policy_decision_immutable
BEFORE UPDATE OR DELETE ON "HrPayrollSettlementPolicyDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE VIEW "HrPayrollSettlementPolicyRegister" AS

SELECT
 p.*,
 d."id" AS "decisionId",
 d."decidedById",
 d."createdAt" AS "decidedAt",
 COALESCE(d."decision",'PENDING') AS "status",
 d."reason" AS "decisionReason",
 FALSE AS "financialActivation"

FROM "HrPayrollSettlementPolicy" p

LEFT JOIN "HrPayrollSettlementPolicyDecision" d
 ON d."policyId"=p."id";

CREATE FUNCTION r13df_effective_settlement_policy(
 requested_date DATE
)
RETURNS SETOF "HrPayrollSettlementPolicy"
LANGUAGE SQL
STABLE
AS $$
 SELECT p.*
 FROM "HrPayrollSettlementPolicy" p
 JOIN "HrPayrollSettlementPolicyDecision" d
  ON d."policyId"=p."id"
 WHERE d."decision"='APPROVED'
 AND p."effectiveFrom"<=requested_date
 ORDER BY p."effectiveFrom" DESC,p."version" DESC
 LIMIT 1;
$$;

COMMIT;
