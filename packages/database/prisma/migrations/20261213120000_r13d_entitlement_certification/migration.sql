BEGIN;

CREATE TABLE "HrPayrollSettlementCertification" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "verificationId" UUID NOT NULL
  REFERENCES "HrPayrollSettlementVerification"("id")
  ON DELETE RESTRICT,

 "locationId" UUID NOT NULL
  REFERENCES "Location"("id")
  ON DELETE RESTRICT,

 "version" INTEGER NOT NULL CHECK ("version">0),

 "calculationDigest" TEXT NOT NULL
  CHECK ("calculationDigest" ~ '^[0-9a-f]{64}$'),

 "evidenceDigest" TEXT NOT NULL
  CHECK ("evidenceDigest" ~ '^[0-9a-f]{64}$'),

 "evidenceSnapshot" JSONB NOT NULL
  CHECK (jsonb_typeof("evidenceSnapshot")='object'),

 "categoryEvidence" JSONB NOT NULL
  CHECK (jsonb_typeof("categoryEvidence")='object'),

 "reason" TEXT NOT NULL
  CHECK (length(trim("reason")) BETWEEN 5 AND 2000),

 "preparedById" UUID NOT NULL
  REFERENCES "User"("id") ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

 UNIQUE ("verificationId","version")

);

CREATE TABLE "HrPayrollSettlementCertificationDecision" (

 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

 "certificationId" UUID NOT NULL UNIQUE
  REFERENCES "HrPayrollSettlementCertification"("id")
  ON DELETE RESTRICT,

 "decision" TEXT NOT NULL
  CHECK ("decision" IN ('REVIEWED','REJECTED')),

 "evidenceDigest" TEXT NOT NULL
  CHECK ("evidenceDigest" ~ '^[0-9a-f]{64}$'),

 "reason" TEXT NOT NULL
  CHECK (length(trim("reason")) BETWEEN 5 AND 2000),

 "decidedById" UUID NOT NULL
  REFERENCES "User"("id") ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP

);

CREATE FUNCTION r13df_validate_certification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 v RECORD;
 expected_version INTEGER;
 category TEXT;
BEGIN

 SELECT

  x."calculationDigest",
  x."settlementCaseId",
  x."version",
  x."preparedById",
  d."decision",
  d."reviewedById"

 INTO v

 FROM "HrPayrollSettlementVerification" x

 JOIN "HrPayrollSettlementVerificationDecision" d
  ON d."verificationId"=x."id"

 WHERE x."id"=NEW."verificationId";

 IF NOT FOUND OR v."decision"<>'REVIEWED' THEN

  RAISE EXCEPTION
   'Reviewed settlement verification required';

 END IF;

 IF NEW."calculationDigest"<>v."calculationDigest" THEN

  RAISE EXCEPTION
   'Certification calculation digest mismatch';

 END IF;

 IF EXISTS (

  SELECT 1

  FROM "HrPayrollSettlementVerification" x

  WHERE x."settlementCaseId"=v."settlementCaseId"

  AND x."version">v."version"

 ) THEN

  RAISE EXCEPTION
   'Settlement verification superseded';

 END IF;

 IF EXISTS (

  SELECT 1

  FROM "HrPayrollSettlementProposal" p

  JOIN "HrPayrollSettlementApproval" a
   ON a."proposalId"=p."id"

  WHERE p."settlementCaseId"=v."settlementCaseId"

  AND a."decision"='APPROVED'

 ) THEN

  RAISE EXCEPTION
   'Settlement already financially approved';

 END IF;

 SELECT COALESCE(MAX("version"),0)+1

 INTO expected_version

 FROM "HrPayrollSettlementCertification"

 WHERE "verificationId"=NEW."verificationId";

 IF NEW."version"<>expected_version THEN

  RAISE EXCEPTION
   'Invalid certification version';

 END IF;

 IF EXISTS (

  SELECT 1

  FROM "HrPayrollSettlementCertification" c

  LEFT JOIN "HrPayrollSettlementCertificationDecision" d
   ON d."certificationId"=c."id"

  WHERE c."verificationId"=NEW."verificationId"

  AND d."id" IS NULL

 ) THEN

  RAISE EXCEPTION
   'Pending certification already exists';

 END IF;

 IF NEW."evidenceSnapshot"->>'calculationDigest'
    IS DISTINCT FROM NEW."calculationDigest"

 OR NEW."evidenceSnapshot"->>'verificationId'
    IS DISTINCT FROM NEW."verificationId"::text

 OR NEW."evidenceSnapshot"->>'locationId'
    IS DISTINCT FROM NEW."locationId"::text

 OR NEW."evidenceSnapshot"->>'preparationReady'
    IS DISTINCT FROM 'true'

 THEN

  RAISE EXCEPTION
   'Certification evidence snapshot mismatch';

 END IF;

 FOREACH category IN ARRAY ARRAY[

  'EMPLOYMENT',
  'COMPENSATION',
  'OUTSTANDING_SALARY',
  'LEAVE_ENCASHMENT',
  'GRATUITY',
  'NOTICE',
  'COMMISSION',
  'BONUS',
  'CREDIT_RECOVERY',
  'INCOME_TAX'

 ] LOOP

  IF jsonb_typeof(
   NEW."categoryEvidence"->category
  ) IS DISTINCT FROM 'object'

  OR COALESCE(
   length(trim(
    NEW."categoryEvidence"->category->>'reference'
   )),0
  ) NOT BETWEEN 5 AND 500

  OR COALESCE(
   length(trim(
    NEW."categoryEvidence"->category->>'assessment'
   )),0
  ) NOT BETWEEN 10 AND 2000

  THEN

   RAISE EXCEPTION
    'Incomplete entitlement evidence: %',category;

  END IF;

 END LOOP;

 RETURN NEW;

END;
$$;

CREATE FUNCTION r13df_validate_certification_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 c RECORD;
BEGIN

 SELECT

  x."id",
  x."verificationId",
  x."version",
  x."preparedById",
  x."evidenceDigest",
  v."preparedById" AS "verificationPreparer",
  v."version" AS "verificationVersion",
  v."settlementCaseId",
  d."reviewedById",
  s."createdById" AS "caseCreator"

 INTO c

 FROM "HrPayrollSettlementCertification" x

 JOIN "HrPayrollSettlementVerification" v
  ON v."id"=x."verificationId"

 JOIN "HrPayrollSettlementVerificationDecision" d
  ON d."verificationId"=v."id"

 JOIN "HrPayrollSettlementCase" s
  ON s."id"=v."settlementCaseId"

 WHERE x."id"=NEW."certificationId";

 IF NOT FOUND THEN

  RAISE EXCEPTION
   'Certification evidence not found';

 END IF;

 IF NEW."decidedById" IN (

  c."preparedById",
  c."verificationPreparer",
  c."reviewedById",
  c."caseCreator"

 ) THEN

  RAISE EXCEPTION
   'Independent certification reviewer required';

 END IF;

 IF NEW."evidenceDigest"<>c."evidenceDigest" THEN

  RAISE EXCEPTION
   'Certification evidence digest mismatch';

 END IF;

 IF EXISTS (

  SELECT 1

  FROM "HrPayrollSettlementCertification" x

  WHERE x."verificationId"=c."verificationId"

  AND x."version">c."version"

 ) THEN

  RAISE EXCEPTION
   'Certification superseded';

 END IF;

 IF NEW."decision"='REVIEWED' AND EXISTS (

  SELECT 1

  FROM "HrPayrollSettlementVerification" v

  WHERE v."settlementCaseId"=c."settlementCaseId"

  AND v."version">c."verificationVersion"

 ) THEN

  RAISE EXCEPTION
   'Settlement verification superseded';

 END IF;

 RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13df_certification_serialize
BEFORE INSERT ON "HrPayrollSettlementCertification"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13df_certification_validate
BEFORE INSERT ON "HrPayrollSettlementCertification"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_certification();

CREATE TRIGGER r13df_certification_immutable
BEFORE UPDATE OR DELETE
ON "HrPayrollSettlementCertification"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE TRIGGER a_r13df_certification_decision_serialize
BEFORE INSERT ON "HrPayrollSettlementCertificationDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13df_certification_decision_validate
BEFORE INSERT ON "HrPayrollSettlementCertificationDecision"
FOR EACH ROW
EXECUTE FUNCTION r13df_validate_certification_decision();

CREATE TRIGGER r13df_certification_decision_immutable
BEFORE UPDATE OR DELETE
ON "HrPayrollSettlementCertificationDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE VIEW "HrPayrollSettlementCertificationRegister" AS

SELECT

 c."id",

 c."verificationId",

 v."settlementCaseId",

 s."employeeId",

 c."locationId",

 c."version",

 c."calculationDigest",

 c."evidenceDigest",

 c."categoryEvidence",

 c."preparedById",

 c."createdAt",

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

  WHEN EXISTS (

   SELECT 1

   FROM "HrPayrollSettlementCertification" newer

   WHERE newer."verificationId"=c."verificationId"

   AND newer."version">c."version"

  ) THEN 'SUPERSEDED'

  WHEN d."id" IS NULL THEN 'PENDING'

  ELSE d."decision"

 END AS "status",

 FALSE AS "entitlementVerified",

 FALSE AS "financialApprovalAuthorized",

 FALSE AS "financialActivation"

FROM "HrPayrollSettlementCertification" c

JOIN "HrPayrollSettlementVerification" v
 ON v."id"=c."verificationId"

JOIN "HrPayrollSettlementCase" s
 ON s."id"=v."settlementCaseId"

LEFT JOIN "HrPayrollSettlementCertificationDecision" d
 ON d."certificationId"=c."id";

COMMIT;
