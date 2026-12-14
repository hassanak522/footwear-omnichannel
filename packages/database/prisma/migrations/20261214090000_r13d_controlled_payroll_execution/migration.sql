BEGIN;

-- R13-D.FINAL-C4B1
--
-- Replace obsolete unconditional prohibitions with
-- authoritative operation-specific release checks.
--
-- Existing financial validation triggers, funding
-- evidence, accounting periods, independent actors,
-- immutable records and transaction guards remain.
--
-- No activation request or decision is created.
-- Settlement and accounting posting remain blocked.


CREATE OR REPLACE FUNCTION r13d_validate_authorization()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    evidence RECORD;
    totals RECORD;
BEGIN
    SELECT
        v."decision",
        v."reviewedById",
        s."submittedById",
        r."calculatedById",
        r."id" AS run_id,
        r."periodId",
        r."version"
    INTO evidence
    FROM "HrPayrollReview" v
    JOIN "HrPayrollSubmission" s
      ON s."id" = v."submissionId"
    JOIN "HrPayrollRun" r
      ON r."id" = s."runId"
    WHERE v."id" = NEW."reviewId";

    IF NOT FOUND OR evidence."decision" <> 'APPROVED' THEN
        RAISE EXCEPTION 'Approved payroll review required';
    END IF;

    IF NEW."periodId" <> evidence."periodId" THEN
        RAISE EXCEPTION 'Payroll period mismatch';
    END IF;

    IF NEW."authorizedById" = evidence."reviewedById"
       OR NEW."authorizedById" = evidence."submittedById"
       OR NEW."authorizedById" = evidence."calculatedById"
    THEN
        RAISE EXCEPTION 'Independent financial authorizer required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM "HrPayrollRunSeal"
        WHERE "runId" = evidence.run_id
    ) THEN
        RAISE EXCEPTION 'Payroll run seal missing';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "HrPayrollRun"
        WHERE "periodId" = evidence."periodId"
          AND "version" > evidence."version"
    ) THEN
        RAISE EXCEPTION 'Superseded payroll cannot be authorized';
    END IF;

    SELECT
        COUNT(*) AS employee_count,
        COALESCE(SUM("grossPaisa"),0) AS gross,
        COALESCE(SUM("deductionPaisa"),0) AS deductions,
        COALESCE(SUM("netPaisa"),0) AS net
    INTO totals
    FROM "HrPayrollEmployee"
    WHERE "runId" = evidence.run_id;

    IF totals.employee_count = 0 THEN
        RAISE EXCEPTION 'Empty payroll cannot be authorized';
    END IF;

    IF NEW."grossPaisa" <> totals.gross
       OR NEW."deductionPaisa" <> totals.deductions
       OR NEW."netPaisa" <> totals.net
    THEN
        RAISE EXCEPTION 'Payroll authorization totals mismatch';
    END IF;

    -- Financial activation deliberately disabled until
    -- reconciliation, permissions and accounting integration
    -- are implemented in the consolidated R13-D package.

    PERFORM r13d8a_assert_operation_enabled(
        'PAYROLL_AUTHORIZATION'
    );

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION
r13d2_block_monetary_activation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    requested_operation TEXT;
BEGIN

    CASE TG_TABLE_NAME

        WHEN 'HrPayrollSalaryPayment' THEN

            requested_operation :=
                'SALARY_PAYMENT';

        WHEN 'HrPayrollCreditDisbursement' THEN

            requested_operation :=
                'CREDIT_DISBURSEMENT';

        WHEN 'HrPayrollCreditRecovery' THEN

            requested_operation :=
                'CREDIT_RECOVERY';

        ELSE

            RAISE EXCEPTION
                'Unknown payroll monetary boundary: %',
                TG_TABLE_NAME;

    END CASE;

    PERFORM r13d8a_assert_operation_enabled(
        requested_operation
    );

    RETURN NEW;

END;
$$;

CREATE OR REPLACE FUNCTION r13d3c_validate_statutory_liability()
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
  PERFORM r13d8a_assert_operation_enabled(
       'STATUTORY_RECOGNITION'
   );
 END IF;

 RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION
r13d3c_block_financial_activation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

 IF TG_TABLE_NAME='HrPayrollSettlementProposal' THEN

  IF NEW."calculationEvidence"->>'evidenceOrigin'
     IS DISTINCT FROM 'REVIEWED_CALCULATION' THEN

   RAISE EXCEPTION
    'Reviewed settlement calculation required';

  END IF;

  IF COALESCE(
   NEW."calculationEvidence"->>'financialApprovalAuthorized',
   ''
  )<>'false' THEN

   RAISE EXCEPTION
    'Proposal cannot authorize financial execution';

  END IF;

  IF COALESCE(
   NEW."calculationEvidence"->>'entitlementVerified',
   ''
  )<>'false' THEN

   RAISE EXCEPTION
    'Proposal cannot certify financial entitlement';

  END IF;

  RETURN NEW;

 END IF;

 -- Rejection does not recognize a payable,
 -- receivable or employee credit recovery.

 IF TG_TABLE_NAME='HrPayrollSettlementApproval' THEN

  IF NEW."decision"='REJECTED' THEN

   RETURN NEW;

  END IF;

 END IF;

 -- Financial approval and monetary execution
 -- remain prohibited.

 IF TG_TABLE_NAME='HrPayrollStatutoryLiability' THEN

    PERFORM r13d8a_assert_operation_enabled(
        'STATUTORY_RECOGNITION'
    );

    RETURN NEW;

 END IF;

 IF TG_TABLE_NAME='HrPayrollStatutoryRemittance' THEN

    PERFORM r13d8a_assert_operation_enabled(
        'STATUTORY_REMITTANCE'
    );

    RETURN NEW;

 END IF;

 RAISE EXCEPTION
    'Settlement financial execution remains blocked';

END;
$$;

CREATE OR REPLACE FUNCTION
r13d4e_block_funding_activation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF TG_TABLE_NAME<>'HrPayrollFundingAllocation'
    THEN

        RAISE EXCEPTION
            'Unknown payroll funding boundary: %',
            TG_TABLE_NAME;

    END IF;

    PERFORM r13d8a_assert_operation_enabled(
        'FUNDING_VERIFICATION'
    );

    RETURN NEW;

END;
$$;

COMMIT;
