BEGIN;

CREATE TABLE "HrPayrollStatutoryLiability" (
 "id" UUID PRIMARY KEY,
 "authorizationId" UUID NOT NULL
  REFERENCES "HrPayrollAuthorization"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
 "payrollEmployeeId" UUID NOT NULL
  REFERENCES "HrPayrollEmployee"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
 "category" TEXT NOT NULL CHECK (
  "category" IN (
   'INCOME_TAX','EOBI','SESSI','PROVIDENT_FUND'
  )
 ),
 "contributionKind" TEXT NOT NULL CHECK (
  "contributionKind" IN ('EMPLOYEE','EMPLOYER')
 ),
 "amountPaisa" BIGINT NOT NULL CHECK ("amountPaisa">0),
 "currency" TEXT NOT NULL DEFAULT 'PKR'
  CHECK ("currency"='PKR'),
 "sourceReference" TEXT NOT NULL,
 "evidence" JSONB NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE ("payrollEmployeeId","sourceReference"),
 CHECK (
  "category"<>'INCOME_TAX'
  OR "contributionKind"='EMPLOYEE'
 ),
 CHECK (jsonb_typeof("evidence")='object')
);

CREATE INDEX "HrPayrollStatutoryLiability_authorizationId_category_idx"
 ON "HrPayrollStatutoryLiability"("authorizationId","category");

CREATE TABLE "HrPayrollStatutoryRemittance" (
 "id" UUID PRIMARY KEY,
 "liabilityId" UUID NOT NULL
  REFERENCES "HrPayrollStatutoryLiability"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
 "amountPaisa" BIGINT NOT NULL CHECK ("amountPaisa">0),
 "currency" TEXT NOT NULL DEFAULT 'PKR'
  CHECK ("currency"='PKR'),
 "paymentReference" TEXT NOT NULL UNIQUE,
 "evidence" TEXT NOT NULL,
 "remittedById" UUID NOT NULL
  REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
 "remittedAt" TIMESTAMP(3) NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (length(btrim("paymentReference")) BETWEEN 3 AND 200),
 CHECK (length(btrim("evidence")) BETWEEN 10 AND 2000)
);

CREATE INDEX "HrPayrollStatutoryRemittance_liabilityId_idx"
 ON "HrPayrollStatutoryRemittance"("liabilityId");

CREATE TABLE "HrPayrollSettlementProposal" (
 "id" UUID PRIMARY KEY,
 "settlementCaseId" UUID NOT NULL
  REFERENCES "HrPayrollSettlementCase"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
 "version" INTEGER NOT NULL CHECK ("version">0),
 "currency" TEXT NOT NULL DEFAULT 'PKR'
  CHECK ("currency"='PKR'),
 "grossPaisa" BIGINT NOT NULL CHECK ("grossPaisa">=0),
 "deductionPaisa" BIGINT NOT NULL CHECK ("deductionPaisa">=0),
 "netPaisa" BIGINT NOT NULL,
 "calculationEvidence" JSONB NOT NULL,
 "supportingReference" TEXT NOT NULL,
 "reason" TEXT NOT NULL,
 "proposedById" UUID NOT NULL
  REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE ("settlementCaseId","version"),
 CHECK ("grossPaisa"-"deductionPaisa"="netPaisa"),
 CHECK (jsonb_typeof("calculationEvidence")='object'),
 CHECK (length(btrim("supportingReference")) BETWEEN 3 AND 200),
 CHECK (length(btrim("reason")) BETWEEN 5 AND 2000)
);

CREATE TABLE "HrPayrollSettlementApproval" (
 "id" UUID PRIMARY KEY,
 "proposalId" UUID NOT NULL UNIQUE
  REFERENCES "HrPayrollSettlementProposal"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
 "decision" TEXT NOT NULL
  CHECK ("decision" IN ('APPROVED','REJECTED')),
 "reason" TEXT NOT NULL,
 "approvedById" UUID NOT NULL
  REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (length(btrim("reason")) BETWEEN 5 AND 2000)
);

CREATE TABLE "HrPayrollSettlementPayment" (
 "id" UUID PRIMARY KEY,
 "approvalId" UUID NOT NULL
  REFERENCES "HrPayrollSettlementApproval"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
 "amountPaisa" BIGINT NOT NULL CHECK ("amountPaisa">0),
 "currency" TEXT NOT NULL DEFAULT 'PKR'
  CHECK ("currency"='PKR'),
 "paymentReference" TEXT NOT NULL UNIQUE,
 "evidence" TEXT NOT NULL,
 "paidById" UUID NOT NULL
  REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
 "paidAt" TIMESTAMP(3) NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (length(btrim("paymentReference")) BETWEEN 3 AND 200),
 CHECK (length(btrim("evidence")) BETWEEN 10 AND 2000)
);

CREATE INDEX "HrPayrollSettlementPayment_approvalId_idx"
 ON "HrPayrollSettlementPayment"("approvalId");

DO $$
DECLARE t TEXT;
BEGIN
 FOREACH t IN ARRAY ARRAY[
  'HrPayrollStatutoryLiability',
  'HrPayrollStatutoryRemittance',
  'HrPayrollSettlementProposal',
  'HrPayrollSettlementApproval',
  'HrPayrollSettlementPayment'
 ]
 LOOP
  EXECUTE format(
   'CREATE TRIGGER a_r13d3c_serialize
    BEFORE INSERT ON %I
    FOR EACH ROW
    EXECUTE FUNCTION r13d_serialize_payroll_execution()',
   t
  );

  EXECUTE format(
   'CREATE TRIGGER r13d3c_immutable
    BEFORE UPDATE OR DELETE ON %I
    FOR EACH ROW
    EXECUTE FUNCTION r13d_immutable_financial_history()',
   t
  );
 END LOOP;
END;
$$;

CREATE FUNCTION r13d3c_validate_statutory_liability()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
 source RECORD;
BEGIN
 SELECT e."id",e."currency"
 INTO source
 FROM "HrPayrollAuthorization" a
 JOIN "HrPayrollReview" r ON r."id"=a."reviewId"
 JOIN "HrPayrollSubmission" s ON s."id"=r."submissionId"
 JOIN "HrPayrollEmployee" e ON e."runId"=s."runId"
 WHERE a."id"=NEW."authorizationId"
 AND e."id"=NEW."payrollEmployeeId";

 IF NOT FOUND OR source.currency<>NEW.currency THEN
  RAISE EXCEPTION 'Statutory payroll evidence mismatch';
 END IF;

 IF NEW."contributionKind"='EMPLOYEE' THEN
  IF NOT EXISTS (
   SELECT 1 FROM "HrPayrollLine" l
   WHERE l."payrollEmployeeId"=NEW."payrollEmployeeId"
   AND l."kind"='DEDUCTION'
   AND l."code"=NEW."category"
   AND l."sourceReference"=NEW."sourceReference"
   AND l."amountPaisa"=NEW."amountPaisa"
  ) THEN
   RAISE EXCEPTION 'Statutory deduction evidence mismatch';
  END IF;
 ELSE
  -- Employer contributions require authoritative snapshot
  -- reconciliation before financial activation.
  RAISE EXCEPTION
   'Employer contribution recognition not activated';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER b_r13d3c_statutory_guard
BEFORE INSERT ON "HrPayrollStatutoryLiability"
FOR EACH ROW
EXECUTE FUNCTION r13d3c_validate_statutory_liability();

CREATE FUNCTION r13d3c_validate_remittance()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
 source RECORD;
 paid NUMERIC;
BEGIN
 SELECT l."amountPaisa",
        l."currency",
        l."createdAt",
        a."authorizedById",
        r."reviewedById",
        s."submittedById",
        p."calculatedById"
 INTO source
 FROM "HrPayrollStatutoryLiability" l
 JOIN "HrPayrollAuthorization" a
  ON a."id"=l."authorizationId"
 JOIN "HrPayrollReview" r ON r."id"=a."reviewId"
 JOIN "HrPayrollSubmission" s ON s."id"=r."submissionId"
 JOIN "HrPayrollRun" p ON p."id"=s."runId"
 WHERE l."id"=NEW."liabilityId";

 IF NOT FOUND OR source.currency<>NEW.currency THEN
  RAISE EXCEPTION 'Statutory liability unavailable';
 END IF;

 IF NEW."remittedById" IN (
  source."authorizedById",
  source."reviewedById",
  source."submittedById",
  source."calculatedById"
 ) THEN
  RAISE EXCEPTION 'Independent remittance actor required';
 END IF;

 IF NEW."remittedAt"<source."createdAt"
 OR NEW."remittedAt">CURRENT_TIMESTAMP THEN
  RAISE EXCEPTION 'Invalid remittance timestamp';
 END IF;

 SELECT COALESCE(SUM("amountPaisa"),0)
 INTO paid
 FROM "HrPayrollStatutoryRemittance"
 WHERE "liabilityId"=NEW."liabilityId";

 IF paid+NEW."amountPaisa">source."amountPaisa" THEN
  RAISE EXCEPTION 'Remittance exceeds outstanding liability';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER b_r13d3c_remittance_guard
BEFORE INSERT ON "HrPayrollStatutoryRemittance"
FOR EACH ROW
EXECUTE FUNCTION r13d3c_validate_remittance();

CREATE FUNCTION r13d3c_validate_settlement_proposal()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
 latest INTEGER;
BEGIN
 IF EXISTS (
  SELECT 1
  FROM "HrPayrollSettlementProposal" p
  JOIN "HrPayrollSettlementApproval" a
   ON a."proposalId"=p."id"
  WHERE p."settlementCaseId"=NEW."settlementCaseId"
  AND a."decision"='APPROVED'
 ) THEN
  RAISE EXCEPTION 'Settlement already approved';
 END IF;

 SELECT COALESCE(MAX("version"),0)
 INTO latest
 FROM "HrPayrollSettlementProposal"
 WHERE "settlementCaseId"=NEW."settlementCaseId";

 IF NEW."version"<>latest+1 THEN
  RAISE EXCEPTION 'Invalid settlement proposal version';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER b_r13d3c_proposal_guard
BEFORE INSERT ON "HrPayrollSettlementProposal"
FOR EACH ROW
EXECUTE FUNCTION r13d3c_validate_settlement_proposal();

CREATE FUNCTION r13d3c_validate_settlement_approval()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
 source RECORD;
BEGIN
 SELECT p.*,c."createdById" AS case_creator
 INTO source
 FROM "HrPayrollSettlementProposal" p
 JOIN "HrPayrollSettlementCase" c
 ON c."id"=p."settlementCaseId"
 WHERE p."id"=NEW."proposalId";

 IF NOT FOUND THEN
  RAISE EXCEPTION 'Settlement proposal unavailable';
 END IF;

 IF NEW."approvedById" IN (
  source."proposedById",source.case_creator
 ) THEN
  RAISE EXCEPTION 'Independent settlement approval required';
 END IF;

 IF EXISTS (
  SELECT 1 FROM "HrPayrollSettlementProposal" p
  WHERE p."settlementCaseId"=source."settlementCaseId"
  AND p."version">source."version"
 ) THEN
  RAISE EXCEPTION 'Settlement proposal superseded';
 END IF;

 IF EXISTS (
  SELECT 1
  FROM "HrPayrollSettlementProposal" p
  JOIN "HrPayrollSettlementApproval" a
   ON a."proposalId"=p."id"
  WHERE p."settlementCaseId"=source."settlementCaseId"
  AND a."decision"='APPROVED'
 ) THEN
  RAISE EXCEPTION 'Settlement already approved';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER b_r13d3c_approval_guard
BEFORE INSERT ON "HrPayrollSettlementApproval"
FOR EACH ROW
EXECUTE FUNCTION r13d3c_validate_settlement_approval();

CREATE FUNCTION r13d3c_validate_settlement_payment()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
 source RECORD;
 paid NUMERIC;
BEGIN
 SELECT a."decision",
        a."approvedById",
        a."createdAt",
        p."proposedById",
        p."netPaisa",
        p."currency",
        c."createdById" AS case_creator
 INTO source
 FROM "HrPayrollSettlementApproval" a
 JOIN "HrPayrollSettlementProposal" p
  ON p."id"=a."proposalId"
 JOIN "HrPayrollSettlementCase" c
  ON c."id"=p."settlementCaseId"
 WHERE a."id"=NEW."approvalId";

 IF NOT FOUND OR source.decision<>'APPROVED' THEN
  RAISE EXCEPTION 'Approved settlement required';
 END IF;

 IF NEW."paidById" IN (
  source."approvedById",
  source."proposedById",
  source.case_creator
 ) THEN
  RAISE EXCEPTION 'Independent settlement payer required';
 END IF;

 IF source.currency<>NEW.currency
 OR source."netPaisa"<=0 THEN
  RAISE EXCEPTION 'Settlement has no payable balance';
 END IF;

 IF NEW."paidAt"<source."createdAt"
 OR NEW."paidAt">CURRENT_TIMESTAMP THEN
  RAISE EXCEPTION 'Invalid settlement payment timestamp';
 END IF;

 SELECT COALESCE(SUM("amountPaisa"),0)
 INTO paid
 FROM "HrPayrollSettlementPayment"
 WHERE "approvalId"=NEW."approvalId";

 IF paid+NEW."amountPaisa">source."netPaisa" THEN
  RAISE EXCEPTION 'Settlement payment exceeds liability';
 END IF;

 RETURN NEW;
END;
$$;

CREATE TRIGGER b_r13d3c_settlement_payment_guard
BEFORE INSERT ON "HrPayrollSettlementPayment"
FOR EACH ROW
EXECUTE FUNCTION r13d3c_validate_settlement_payment();

CREATE FUNCTION r13d3c_unique_payment_reference()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE ref TEXT;
BEGIN
 ref=lower(btrim(NEW."paymentReference"));

 IF EXISTS (
  SELECT 1 FROM "HrPayrollSalaryPayment"
  WHERE lower(btrim("paymentReference"))=ref
 ) OR EXISTS (
  SELECT 1 FROM "HrPayrollCreditDisbursement"
  WHERE lower(btrim("paymentReference"))=ref
 ) OR EXISTS (
  SELECT 1 FROM "HrPayrollStatutoryRemittance"
  WHERE lower(btrim("paymentReference"))=ref
 ) OR EXISTS (
  SELECT 1 FROM "HrPayrollSettlementPayment"
  WHERE lower(btrim("paymentReference"))=ref
 ) THEN
  RAISE EXCEPTION 'Payroll payment reference already used';
 END IF;

 RETURN NEW;
END;
$$;

DO $$
DECLARE t TEXT;
BEGIN
 FOREACH t IN ARRAY ARRAY[
  'HrPayrollSalaryPayment',
  'HrPayrollCreditDisbursement',
  'HrPayrollStatutoryRemittance',
  'HrPayrollSettlementPayment'
 ]
 LOOP
  EXECUTE format(
   'CREATE TRIGGER d_r13d3c_reference_guard
    BEFORE INSERT ON %I
    FOR EACH ROW
    EXECUTE FUNCTION r13d3c_unique_payment_reference()',
   t
  );
 END LOOP;
END;
$$;

CREATE VIEW "HrPayrollStatutoryBalanceView" AS
SELECT
 l."id" AS "liabilityId",
 l."authorizationId",
 a."periodId",
 l."payrollEmployeeId",
 e."employeeId",
 l."category",
 l."contributionKind",
 l."currency",
 l."amountPaisa" AS "recognizedPaisa",
 COALESCE(p.paid,0) AS "remittedPaisa",
 l."amountPaisa"-COALESCE(p.paid,0) AS "outstandingPaisa"
FROM "HrPayrollStatutoryLiability" l
JOIN "HrPayrollAuthorization" a
 ON a."id"=l."authorizationId"
JOIN "HrPayrollEmployee" e
 ON e."id"=l."payrollEmployeeId"
LEFT JOIN LATERAL (
 SELECT SUM(r."amountPaisa") AS paid
 FROM "HrPayrollStatutoryRemittance" r
 WHERE r."liabilityId"=l."id"
) p ON TRUE;

CREATE VIEW "HrPayrollCommissionRecognitionView" AS
SELECT
 a."id" AS "authorizationId",
 a."periodId",
 e."employeeId",
 e."id" AS "payrollEmployeeId",
 l."id" AS "payrollLineId",
 l."sourceReference",
 l."amountPaisa" AS "recognizedCommissionPaisa",
 e."currency",
 TRUE AS "includedInSalaryLiability",
 FALSE AS "separateCommissionPaymentAuthorized"
FROM "HrPayrollAuthorization" a
JOIN "HrPayrollReview" r ON r."id"=a."reviewId"
JOIN "HrPayrollSubmission" s ON s."id"=r."submissionId"
JOIN "HrPayrollEmployee" e ON e."runId"=s."runId"
JOIN "HrPayrollLine" l ON l."payrollEmployeeId"=e."id"
WHERE l."kind"='EARNING'
AND l."code"='COMMISSION'
AND l."amountPaisa">0;

CREATE VIEW "HrPayrollSettlementBalanceView" AS
SELECT
 c."id" AS "settlementCaseId",
 c."employeeId",
 p."id" AS "proposalId",
 a."id" AS "approvalId",
 p."currency",
 p."grossPaisa",
 p."deductionPaisa",
 p."netPaisa",
 GREATEST(p."netPaisa",0) AS "payablePaisa",
 GREATEST(-p."netPaisa"::numeric,0) AS "receivablePaisa",
 COALESCE(x.paid,0) AS "paidPaisa",
 GREATEST(p."netPaisa",0)-COALESCE(x.paid,0)
  AS "outstandingPayablePaisa"
FROM "HrPayrollSettlementCase" c
JOIN "HrPayrollSettlementProposal" p
 ON p."settlementCaseId"=c."id"
JOIN "HrPayrollSettlementApproval" a
 ON a."proposalId"=p."id"
LEFT JOIN LATERAL (
 SELECT SUM(v."amountPaisa") AS paid
 FROM "HrPayrollSettlementPayment" v
 WHERE v."approvalId"=a."id"
) x ON TRUE
WHERE a."decision"='APPROVED';

CREATE FUNCTION r13d3c_block_financial_activation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION
  'Payroll statutory and settlement financial execution is not activated';
END;
$$;

DO $$
DECLARE t TEXT;
BEGIN
 FOREACH t IN ARRAY ARRAY[
  'HrPayrollStatutoryLiability',
  'HrPayrollStatutoryRemittance',
  'HrPayrollSettlementProposal',
  'HrPayrollSettlementApproval',
  'HrPayrollSettlementPayment'
 ]
 LOOP
  EXECUTE format(
   'CREATE TRIGGER z_r13d3c_activation_block
    BEFORE INSERT ON %I
    FOR EACH ROW
    EXECUTE FUNCTION r13d3c_block_financial_activation()',
   t
  );
 END LOOP;
END;
$$;

COMMIT;
