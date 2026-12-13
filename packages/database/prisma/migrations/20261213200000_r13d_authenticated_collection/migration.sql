BEGIN;

CREATE TABLE "HrPayrollCollectionSubmission" (

 "id" UUID PRIMARY KEY,

 "approvalId" UUID NOT NULL
 REFERENCES "HrPayrollSettlementApproval"("id")
 ON DELETE RESTRICT,

 "locationId" UUID NOT NULL
 REFERENCES "Location"("id")
 ON DELETE RESTRICT,

 "collectorId" UUID NOT NULL
 REFERENCES "User"("id")
 ON DELETE RESTRICT,

 "amountPaisa" BIGINT NOT NULL
 CHECK ("amountPaisa">0),

 "currency" TEXT NOT NULL
 CHECK ("currency"='PKR'),

 "method" TEXT NOT NULL
 CHECK ("method" IN ('BANK_TRANSFER','CASH')),

 "receiptReference" TEXT NOT NULL
 CHECK (
  length(trim("receiptReference"))
  BETWEEN 3 AND 200
 ),

 "evidence" TEXT NOT NULL
 CHECK (
  length(trim("evidence"))
  BETWEEN 10 AND 2000
 ),

 "collectedAt" TIMESTAMP(3) NOT NULL,

 "createdAt" TIMESTAMP(3) NOT NULL
 DEFAULT CURRENT_TIMESTAMP,

 CHECK ("collectedAt"<="createdAt")

);

CREATE TABLE "HrPayrollCollectionDecision" (

 "id" UUID PRIMARY KEY,

 "submissionId" UUID NOT NULL UNIQUE
 REFERENCES "HrPayrollCollectionSubmission"("id")
 ON DELETE RESTRICT,

 "collectionId" UUID UNIQUE
 REFERENCES "HrPayrollSettlementReceivableCollection"("id")
 ON DELETE RESTRICT,

 "decision" TEXT NOT NULL
 CHECK ("decision" IN ('APPROVED','REJECTED')),

 "reason" TEXT NOT NULL
 CHECK (length(trim("reason")) BETWEEN 5 AND 2000),

 "decidedById" UUID NOT NULL
 REFERENCES "User"("id")
 ON DELETE RESTRICT,

 "createdAt" TIMESTAMP(3) NOT NULL
 DEFAULT CURRENT_TIMESTAMP,

 CHECK (

  ("decision"='APPROVED'
   AND "collectionId" IS NOT NULL)

  OR

  ("decision"='REJECTED'
   AND "collectionId" IS NULL)

 )

);

CREATE INDEX "HrPayrollCollectionSubmission_approval_idx"
ON "HrPayrollCollectionSubmission"("approvalId");

CREATE INDEX "HrPayrollCollectionSubmission_reference_idx"
ON "HrPayrollCollectionSubmission"(
 lower(trim("receiptReference"))
);

CREATE FUNCTION r13d8d3_validate_submission()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

 IF NOT EXISTS (

  SELECT 1

  FROM "HrPayrollSettlementApproval" a

  JOIN "HrPayrollSettlementProposal" p
   ON p."id"=a."proposalId"

  JOIN "HrPayrollSettlementCase" c
   ON c."id"=p."settlementCaseId"

  WHERE a."id"=NEW."approvalId"

  AND a."decision"='APPROVED'

  AND p."netPaisa"<0

  AND p."currency"=NEW."currency"

  AND NEW."collectorId" NOT IN (
   a."approvedById",
   p."proposedById",
   c."createdById"
  )

  AND NEW."collectedAt">=a."createdAt"

 ) THEN

  RAISE EXCEPTION
   'Invalid settlement collection submission';

 END IF;

 IF EXISTS (

  SELECT 1

  FROM "HrPayrollCollectionSubmission" s

  LEFT JOIN "HrPayrollCollectionDecision" d
   ON d."submissionId"=s."id"

  WHERE lower(trim(s."receiptReference"))=
   lower(trim(NEW."receiptReference"))

  AND (
   d."id" IS NULL
   OR d."decision"='APPROVED'
  )

 ) THEN

  RAISE EXCEPTION
   'Receipt already submitted or approved';

 END IF;

 RETURN NEW;

END;
$$;

CREATE FUNCTION r13d8d3_validate_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

 submission "HrPayrollCollectionSubmission"%ROWTYPE;

BEGIN

 SELECT *

 INTO STRICT submission

 FROM "HrPayrollCollectionSubmission"

 WHERE "id"=NEW."submissionId";

 IF submission."collectorId"=NEW."decidedById" THEN

  RAISE EXCEPTION
   'Independent collection decision required';

 END IF;

 IF NEW."decision"='APPROVED' THEN

  IF NOT EXISTS (

   SELECT 1

   FROM "HrPayrollSettlementReceivableCollection" c

   WHERE c."id"=NEW."collectionId"

   AND c."approvalId"=submission."approvalId"

   AND c."locationId"=submission."locationId"

   AND c."amountPaisa"=submission."amountPaisa"

   AND c."currency"=submission."currency"

   AND c."method"=submission."method"

   AND c."receiptReference"=
    submission."receiptReference"

   AND c."evidence"=submission."evidence"

   AND c."collectedById"=submission."collectorId"

   AND c."verifiedById"=NEW."decidedById"

   AND c."collectedAt"=submission."collectedAt"

  ) THEN

   RAISE EXCEPTION
    'Collection differs from authenticated evidence';

  END IF;

 END IF;

 RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13d8d3_submission_serialize
BEFORE INSERT ON "HrPayrollCollectionSubmission"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13d8d3_submission_validate
BEFORE INSERT ON "HrPayrollCollectionSubmission"
FOR EACH ROW
EXECUTE FUNCTION r13d8d3_validate_submission();

CREATE TRIGGER a_r13d8d3_decision_serialize
BEFORE INSERT ON "HrPayrollCollectionDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13d8d3_decision_validate
BEFORE INSERT ON "HrPayrollCollectionDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d8d3_validate_decision();

CREATE TRIGGER z_r13d8d3_submission_immutable
BEFORE UPDATE OR DELETE
ON "HrPayrollCollectionSubmission"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE TRIGGER z_r13d8d3_decision_immutable
BEFORE UPDATE OR DELETE
ON "HrPayrollCollectionDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE FUNCTION r13d8d3_require_collection_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

 IF NOT EXISTS (

  SELECT 1

  FROM "HrPayrollCollectionDecision" d

  WHERE d."collectionId"=NEW."id"

  AND d."decision"='APPROVED'

 ) THEN

  RAISE EXCEPTION
   'Authenticated collection decision required';

 END IF;

 RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
 r13d8d3_collection_decision_required

AFTER INSERT
ON "HrPayrollSettlementReceivableCollection"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
 r13d8d3_require_collection_decision();

CREATE VIEW "HrPayrollCollectionSubmissionRegister" AS

SELECT

 s.*,

 d."id" AS "decisionId",

 d."collectionId",

 d."decision",

 d."reason" AS "decisionReason",

 d."decidedById",

 d."createdAt" AS "decidedAt",

 COALESCE(
  d."decision",'PENDING'
 ) AS "status"

FROM "HrPayrollCollectionSubmission" s

LEFT JOIN "HrPayrollCollectionDecision" d
 ON d."submissionId"=s."id";

COMMIT;
