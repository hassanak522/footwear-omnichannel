BEGIN;

-- ==========================================================
-- AUTHORIZED EMPLOYEE PAYROLL EVIDENCE
-- ==========================================================

CREATE VIEW "R13PayrollAuthorizedEmployeeEvidence" AS
SELECT
 a."id" AS "authorizationId",
 a."periodId",
 a."authorizedById",
 a."createdAt" AS "authorizedAt",
 p."id" AS "runId",
 e."id" AS "payrollEmployeeId",
 e."employeeId",
 e."locationId",
 e."currency",
 e."grossPaisa",
 e."deductionPaisa",
 e."netPaisa",
 e."calculationSnapshot"
FROM "HrPayrollAuthorization" a
JOIN "HrPayrollReview" r
 ON r."id"=a."reviewId"
JOIN "HrPayrollSubmission" s
 ON s."id"=r."submissionId"
JOIN "HrPayrollRun" p
 ON p."id"=s."runId"
JOIN "HrPayrollEmployee" e
 ON e."runId"=p."id"
WHERE r."decision"='APPROVED';

-- ==========================================================
-- PAYROLL ECONOMIC EVENTS
-- ==========================================================

CREATE VIEW "R13PayrollAccountingEvent" AS

SELECT
 'PAYROLL_AUTHORIZATION'::text AS "eventType",
 e."payrollEmployeeId" AS "sourceId",
 e."locationId",
 e."authorizedAt" AS "eventAt",
 e."authorizedById" AS "actorId",
 e."authorizationId"::text AS reference,
 e."grossPaisa"::numeric/100 AS amount,
 e."deductionPaisa"::numeric/100 AS "secondaryAmount",
 'PAYROLL'::text AS channel,
 'SALARY'::text AS category,
 'PAYROLL_DEDUCTION_MAPPING_REQUIRED'::text AS "evidenceState"
FROM "R13PayrollAuthorizedEmployeeEvidence" e
WHERE e."grossPaisa">0

UNION ALL

SELECT
 'PAYROLL_SALARY_PAYMENT'::text,
 p."id",
 e."locationId",
 p."paidAt",
 p."executedById",
 p."paymentReference"::text,
 p."amountPaisa"::numeric/100,
 0::numeric,
 p."method"::text,
 'SALARY'::text,
 CASE
  WHEN p."method" IN ('BANK_TRANSFER','CASH')
   THEN 'PAYROLL_ACCOUNT_MAPPING_REQUIRED'
  ELSE 'PAYROLL_PAYMENT_METHOD_REVIEW_REQUIRED'
 END::text
FROM "HrPayrollSalaryPayment" p
JOIN "R13PayrollAuthorizedEmployeeEvidence" e
 ON e."authorizationId"=p."authorizationId"
 AND e."payrollEmployeeId"=p."payrollEmployeeId"

UNION ALL

SELECT
 'PAYROLL_CREDIT_RECOVERY'::text,
 r."id",
 e."locationId",
 r."createdAt",
 r."recordedById",
 r."installmentId"::text,
 r."amountPaisa"::numeric/100,
 0::numeric,
 'PAYROLL'::text,
 g."kind"::text,
 'PAYROLL_RECOVERY_RECOGNITION_REQUIRED'::text
FROM "HrPayrollCreditRecovery" r
JOIN "HrPayrollCreditDisbursement" d
 ON d."id"=r."disbursementId"
JOIN "HrPayrollCreditAgreement" g
 ON g."id"=d."agreementId"
JOIN "HrPayrollLine" l
 ON l."id"=r."payrollLineId"
JOIN "R13PayrollAuthorizedEmployeeEvidence" e
 ON e."authorizationId"=r."authorizationId"
 AND e."payrollEmployeeId"=l."payrollEmployeeId"

UNION ALL

SELECT
 'PAYROLL_STATUTORY_REMITTANCE'::text,
 r."id",
 e."locationId",
 r."remittedAt",
 r."remittedById",
 r."paymentReference"::text,
 r."amountPaisa"::numeric/100,
 0::numeric,
 'UNVERIFIED_FUNDING_SOURCE'::text,
 l."category"::text,
 'PAYROLL_REMITTANCE_FUNDING_REQUIRED'::text
FROM "HrPayrollStatutoryRemittance" r
JOIN "HrPayrollStatutoryLiability" l
 ON l."id"=r."liabilityId"
JOIN "R13PayrollAuthorizedEmployeeEvidence" e
 ON e."authorizationId"=l."authorizationId"
 AND e."payrollEmployeeId"=l."payrollEmployeeId";

-- ==========================================================
-- PROPOSED PAYROLL ACCOUNTING LINES
--
-- These lines are preparation evidence only.
-- They are deliberately not eligible for journal posting.
-- ==========================================================

CREATE VIEW "R13PayrollAccountingDraftLine" AS

SELECT
 e."eventType",
 e."sourceId",
 e."locationId",
 e."eventAt",
 x."lineNumber",
 x."accountRole",
 x.debit,
 x.credit
FROM "R13PayrollAccountingEvent" e
CROSS JOIN LATERAL (
 VALUES
 (
  1,
  'PAYROLL_SALARY_EXPENSE'::text,
  e.amount,
  0::numeric
 ),
 (
  2,
  'PAYROLL_SALARY_PAYABLE'::text,
  0::numeric,
  e.amount-e."secondaryAmount"
 ),
 (
  3,
  'PAYROLL_DEDUCTION_CLEARING'::text,
  0::numeric,
  e."secondaryAmount"
 )
) x("lineNumber","accountRole",debit,credit)
WHERE e."eventType"='PAYROLL_AUTHORIZATION'
AND (x.debit>0 OR x.credit>0)

UNION ALL

SELECT
 e."eventType",
 e."sourceId",
 e."locationId",
 e."eventAt",
 x."lineNumber",
 x."accountRole",
 x.debit,
 x.credit
FROM "R13PayrollAccountingEvent" e
CROSS JOIN LATERAL (
 VALUES
 (
  1,
  'PAYROLL_SALARY_PAYABLE'::text,
  e.amount,
  0::numeric
 ),
 (
  2,
  CASE e.channel
   WHEN 'BANK_TRANSFER' THEN 'PAYROLL_BANK'
   WHEN 'CASH' THEN 'PAYROLL_CASH'
   ELSE 'PAYROLL_FUNDING_REVIEW_REQUIRED'
  END::text,
  0::numeric,
  e.amount
 )
) x("lineNumber","accountRole",debit,credit)
WHERE e."eventType"='PAYROLL_SALARY_PAYMENT'

UNION ALL

SELECT
 e."eventType",
 e."sourceId",
 e."locationId",
 e."eventAt",
 x."lineNumber",
 x."accountRole",
 x.debit,
 x.credit
FROM "R13PayrollAccountingEvent" e
CROSS JOIN LATERAL (
 VALUES
 (
  1,
  'PAYROLL_DEDUCTION_CLEARING'::text,
  e.amount,
  0::numeric
 ),
 (
  2,
  CASE e.category
   WHEN 'LOAN' THEN 'PAYROLL_LOAN_RECEIVABLE'
   WHEN 'SALARY_ADVANCE' THEN 'PAYROLL_ADVANCE_RECEIVABLE'
   ELSE 'PAYROLL_CREDIT_CLASSIFICATION_REQUIRED'
  END::text,
  0::numeric,
  e.amount
 )
) x("lineNumber","accountRole",debit,credit)
WHERE e."eventType"='PAYROLL_CREDIT_RECOVERY';

-- ==========================================================
-- CREDIT DISBURSEMENT ACCOUNTING EVIDENCE
--
-- Location allocation must be established independently.
-- Do not infer a historical funding location from the
-- employee's current assignment.
-- ==========================================================

CREATE VIEW "R13PayrollCreditFundingEvidence" AS
SELECT
 d."id" AS "sourceId",
 d."agreementId",
 g."employeeId",
 g."kind" AS category,
 d."currency",
 d."amountPaisa",
 d."method",
 d."paymentReference",
 d."executedById",
 d."disbursedAt",
 CASE g."kind"
  WHEN 'LOAN' THEN 'PAYROLL_LOAN_RECEIVABLE'
  WHEN 'SALARY_ADVANCE' THEN 'PAYROLL_ADVANCE_RECEIVABLE'
  ELSE 'PAYROLL_CREDIT_CLASSIFICATION_REQUIRED'
 END::text AS "debitAccountRole",
 CASE d."method"
  WHEN 'BANK_TRANSFER' THEN 'PAYROLL_BANK'
  WHEN 'CASH' THEN 'PAYROLL_CASH'
  ELSE 'PAYROLL_FUNDING_REVIEW_REQUIRED'
 END::text AS "creditAccountRole",
 'PAYROLL_FUNDING_LOCATION_REQUIRED'::text AS "evidenceState"
FROM "HrPayrollCreditDisbursement" d
JOIN "HrPayrollCreditAgreement" g
 ON g."id"=d."agreementId";

-- ==========================================================
-- PAYROLL ACCOUNTING BALANCE RECONCILIATION
-- ==========================================================

CREATE VIEW "R13PayrollAccountingReconciliation" AS
SELECT
 e."eventType",
 e."sourceId",
 e."locationId",
 e."eventAt",
 e.amount,
 e."evidenceState",
 COALESCE(l."lineCount",0) AS "lineCount",
 COALESCE(l.debit,0) AS debit,
 COALESCE(l.credit,0) AS credit,
 CASE
  WHEN COALESCE(l."lineCount",0)<2
   THEN 'ACCOUNTING_LINES_REQUIRED'
  WHEN l.debit<>l.credit
   THEN 'UNBALANCED'
  WHEN l.debit<>e.amount
   THEN 'SOURCE_AMOUNT_MISMATCH'
  ELSE 'BALANCED_PREPARATION'
 END::text AS "reconciliationStatus",
 FALSE AS "postingAuthorized"
FROM "R13PayrollAccountingEvent" e
LEFT JOIN LATERAL (
 SELECT
  COUNT(*) AS "lineCount",
  SUM(d.debit) AS debit,
  SUM(d.credit) AS credit
 FROM "R13PayrollAccountingDraftLine" d
 WHERE d."eventType"=e."eventType"
 AND d."sourceId"=e."sourceId"
 AND d."locationId"=e."locationId"
) l ON TRUE;

-- ==========================================================
-- EXTEND EXISTING R12 ECONOMIC EVENT REGISTER
--
-- Payroll events remain explicitly ineligible for posting.
-- Existing R12 event definitions are preserved.
-- ==========================================================

DO $block$
DECLARE
 existing_definition TEXT;
BEGIN
 existing_definition:=regexp_replace(
  pg_get_viewdef(
   '"R12AccountingEventRegister"'::regclass,
   false
  ),
  ';[[:space:]]*$',
  ''
 );

 IF existing_definition IS NULL
 OR position(
  '"R12AccountingValuationEvent"'
  IN existing_definition
 )=0 THEN
  RAISE EXCEPTION
   'Unexpected R12 accounting event baseline';
 END IF;

 IF position(
  '"R13PayrollAccountingEvent"'
  IN existing_definition
 )>0 THEN
  RAISE EXCEPTION
   'Payroll accounting adapter already registered';
 END IF;

 EXECUTE
  'CREATE OR REPLACE VIEW "R12AccountingEventRegister" AS '
  || existing_definition
  || ' UNION ALL SELECT '
  || '"eventType"::text, '
  || '"sourceId"::uuid, '
  || '"locationId"::uuid, '
  || '"eventAt", '
  || '"actorId"::uuid, '
  || '"reference"::text, '
  || '"amount"::numeric, '
  || '"secondaryAmount"::numeric, '
  || '"channel"::text, '
  || '"category"::text, '
  || '"evidenceState"::text '
  || 'FROM "R13PayrollAccountingEvent"';
END;
$block$;

-- Existing proposed accounting lines are intentionally
-- unchanged until payroll account mappings are approved.
--
-- Existing posting constraints remain unchanged.
--
-- Existing payroll financial activation triggers remain
-- unchanged.
--
-- No journal is created by this migration.

COMMIT;
