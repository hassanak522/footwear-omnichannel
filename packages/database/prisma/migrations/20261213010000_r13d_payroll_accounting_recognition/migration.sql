BEGIN;

-- ==================================================
-- 1. Authorized payroll deduction classification
-- ==================================================

CREATE VIEW "R13PayrollDeductionClassification" AS

SELECT
    e."authorizationId",
    e."periodId",
    e."payrollEmployeeId",
    e."employeeId",
    e."locationId",

    l."id" AS "payrollLineId",
    l."code",
    l."sourceReference",
    l."amountPaisa",

    CASE

        WHEN l."code"='INCOME_TAX'
            THEN 'PAYROLL_INCOME_TAX_PAYABLE'

        WHEN l."code"='EOBI'
            THEN 'PAYROLL_EOBI_PAYABLE'

        WHEN l."code"='SESSI'
            THEN 'PAYROLL_SESSI_PAYABLE'

        WHEN l."code"='PROVIDENT_FUND'
            THEN 'PAYROLL_PROVIDENT_FUND_PAYABLE'

        WHEN l."code" IN (
            'LOAN_RECOVERY',
            'SALARY_ADVANCE_RECOVERY'
        )
            THEN 'PAYROLL_DEDUCTION_CLEARING'

        ELSE
            'PAYROLL_OTHER_DEDUCTION_PAYABLE'

    END AS "accountRole",

    CASE

        WHEN l."code" IN (
            'INCOME_TAX',
            'EOBI',
            'SESSI',
            'PROVIDENT_FUND'
        )
        THEN EXISTS (

            SELECT 1

            FROM "HrPayrollStatutoryLiability" s

            WHERE s."authorizationId"=e."authorizationId"

            AND s."payrollEmployeeId"=e."payrollEmployeeId"

            AND s."sourceReference"=l."sourceReference"

            AND s."category"=l."code"

            AND s."contributionKind"='EMPLOYEE'

            AND s."amountPaisa"=l."amountPaisa"

            AND s."currency"=e."currency"

        )

        WHEN l."code" IN (
            'LOAN_RECOVERY',
            'SALARY_ADVANCE_RECOVERY'
        )
        THEN EXISTS (

            SELECT 1

            FROM "HrPayrollCreditRecovery" r

            WHERE r."authorizationId"=e."authorizationId"

            AND r."payrollLineId"=l."id"

            AND r."amountPaisa"=l."amountPaisa"

            AND r."currency"=e."currency"

        )

        ELSE FALSE

    END AS "sourceReconciled"

FROM "R13PayrollAuthorizedEmployeeEvidence" e

JOIN "HrPayrollLine" l
    ON l."payrollEmployeeId"=e."payrollEmployeeId"

WHERE l."kind"='DEDUCTION'

AND l."amountPaisa">0;


-- ==================================================
-- 2. Payroll authorization reconciliation
-- ==================================================

CREATE VIEW "R13PayrollAuthorizationReconciliation" AS

SELECT
    e."authorizationId",
    e."periodId",
    e."payrollEmployeeId",
    e."employeeId",
    e."locationId",
    e."authorizedAt",
    e."currency",
    e."grossPaisa",
    e."deductionPaisa",
    e."netPaisa",

    COALESCE(t."earningsPaisa",0)
        AS "lineEarningsPaisa",

    COALESCE(t."deductionsPaisa",0)
        AS "lineDeductionsPaisa",

    COALESCE(c."unreconciledCount",0)
        AS "unreconciledDeductionCount",

    CASE

        WHEN e."currency"<>'PKR'
            THEN 'CURRENCY_MISMATCH'

        WHEN e."grossPaisa"<0
          OR e."deductionPaisa"<0
          OR e."netPaisa"<0
            THEN 'INVALID_MONETARY_TOTAL'

        WHEN e."grossPaisa"-e."deductionPaisa"
            <>e."netPaisa"
            THEN 'NET_TOTAL_MISMATCH'

        WHEN COALESCE(t."earningsPaisa",0)
            <>e."grossPaisa"
            THEN 'EARNINGS_TOTAL_MISMATCH'

        WHEN COALESCE(t."deductionsPaisa",0)
            <>e."deductionPaisa"
            THEN 'DEDUCTION_TOTAL_MISMATCH'

        WHEN COALESCE(c."unreconciledCount",0)>0
            THEN 'DEDUCTION_EVIDENCE_REQUIRED'

        ELSE 'RECONCILED'

    END AS "reconciliationStatus"

FROM "R13PayrollAuthorizedEmployeeEvidence" e

LEFT JOIN LATERAL (

    SELECT

        SUM(l."amountPaisa") FILTER (
            WHERE l."kind"='EARNING'
        ) AS "earningsPaisa",

        SUM(l."amountPaisa") FILTER (
            WHERE l."kind"='DEDUCTION'
        ) AS "deductionsPaisa"

    FROM "HrPayrollLine" l

    WHERE l."payrollEmployeeId"=e."payrollEmployeeId"

) t ON TRUE

LEFT JOIN LATERAL (

    SELECT COUNT(*) AS "unreconciledCount"

    FROM "R13PayrollDeductionClassification" d

    WHERE d."payrollEmployeeId"=e."payrollEmployeeId"

    AND d."authorizationId"=e."authorizationId"

    AND d."sourceReconciled" IS NOT TRUE

) c ON TRUE;


-- ==================================================
-- 3. Independently verified funding evidence
-- ==================================================

CREATE VIEW "R13PayrollVerifiedFundingEvidence" AS

SELECT
    f."fundingAllocationId",
    f."eventType",
    f."sourceId",
    f."locationId",
    f."fundingMethod",
    f."fundingAccountCode",
    f."amountPaisa",
    f."currency",
    f."fundingReference",
    f."recordedById",
    f."verifiedById",
    f."fundedAt",

    d."id" AS "fundingDecisionId",

    CASE
        WHEN f."fundingMethod"='BANK'
            THEN 'PAYROLL_BANK'
        WHEN f."fundingMethod"='CASH'
            THEN 'PAYROLL_CASH'
    END AS "fundingAccountRole"

FROM "R13PayrollFundingRegister" f

JOIN "HrPayrollFundingDecision" d

    ON d."allocationId"=f."fundingAllocationId"

    AND d."decision"='APPROVED'

    AND d."decidedById"=f."verifiedById"

JOIN "HrPayrollFundingProposal" p

    ON p."id"=d."proposalId"

    AND p."eventType"=f."eventType"

    AND p."sourceId"=f."sourceId"

    AND p."locationId"=f."locationId"

    AND p."amountPaisa"=f."amountPaisa"

    AND p."fundingMethod"=f."fundingMethod"

    AND p."fundingAccountCode"=f."fundingAccountCode"

    AND p."fundedAt"=f."fundedAt"

    AND p."proposedById"=f."recordedById";


-- ==================================================
-- 4. Reconciled payroll accounting event candidates
-- ==================================================

CREATE VIEW "R13PayrollReconciledAccountingEvent" AS

-- Salary recognition includes commission already.
-- Do not create a separate commission expense event.

SELECT

    'PAYROLL_AUTHORIZATION'::TEXT AS "eventType",

    e."payrollEmployeeId" AS "sourceId",

    e."locationId",

    e."authorizedAt" AS "eventAt",

    e."grossPaisa"::NUMERIC/100 AS "amount",

    'PAYROLL'::TEXT AS "channel",

    'SALARY'::TEXT AS "category"

FROM "R13PayrollAuthorizationReconciliation" e

WHERE e."reconciliationStatus"='RECONCILED'

AND e."grossPaisa">0

UNION ALL

-- Employer contribution expense is additional to
-- employee gross salary, unlike employee deductions.

SELECT

    'PAYROLL_EMPLOYER_CONTRIBUTION'::TEXT,

    s."id",

    e."locationId",

    e."authorizedAt",

    s."amountPaisa"::NUMERIC/100,

    'PAYROLL'::TEXT,

    s."category"

FROM "HrPayrollStatutoryLiability" s

JOIN "R13PayrollAuthorizedEmployeeEvidence" e

    ON e."authorizationId"=s."authorizationId"

    AND e."payrollEmployeeId"=s."payrollEmployeeId"

WHERE s."contributionKind"='EMPLOYER'

AND s."currency"='PKR'

AND s."amountPaisa">0

UNION ALL

-- Credit recovery clears an existing employee
-- receivable rather than creating additional income.

SELECT

    'PAYROLL_CREDIT_RECOVERY'::TEXT,

    r."id",

    e."locationId",

    e."authorizedAt",

    r."amountPaisa"::NUMERIC/100,

    'PAYROLL'::TEXT,

    g."kind"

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

JOIN "R13PayrollVerifiedFundingEvidence" f

    ON f."eventType"='PAYROLL_CREDIT_DISBURSEMENT'

    AND f."sourceId"=d."id"

WHERE r."amountPaisa">0

AND r."currency"='PKR'

AND f."locationId"=e."locationId"

UNION ALL

-- Salary payment requires verified funding at the
-- same location as the salary liability.

SELECT

    'PAYROLL_SALARY_PAYMENT'::TEXT,

    p."id",

    f."locationId",

    p."paidAt",

    p."amountPaisa"::NUMERIC/100,

    f."fundingMethod",

    'SALARY'::TEXT

FROM "HrPayrollSalaryPayment" p

JOIN "R13PayrollAuthorizedEmployeeEvidence" e

    ON e."authorizationId"=p."authorizationId"

    AND e."payrollEmployeeId"=p."payrollEmployeeId"

JOIN "R13PayrollVerifiedFundingEvidence" f

    ON f."eventType"='PAYROLL_SALARY_PAYMENT'

    AND f."sourceId"=p."id"

WHERE f."locationId"=e."locationId"

AND f."amountPaisa"=p."amountPaisa"

AND p."currency"='PKR'

UNION ALL

-- Credit disbursement establishes an employee
-- receivable at the verified funding location.

SELECT

    'PAYROLL_CREDIT_DISBURSEMENT'::TEXT,

    d."id",

    f."locationId",

    d."disbursedAt",

    d."amountPaisa"::NUMERIC/100,

    f."fundingMethod",

    g."kind"

FROM "HrPayrollCreditDisbursement" d

JOIN "HrPayrollCreditAgreement" g

    ON g."id"=d."agreementId"

JOIN "R13PayrollVerifiedFundingEvidence" f

    ON f."eventType"='PAYROLL_CREDIT_DISBURSEMENT'

    AND f."sourceId"=d."id"

WHERE f."amountPaisa"=d."amountPaisa"

AND d."currency"='PKR'

AND g."kind" IN ('LOAN','SALARY_ADVANCE')

UNION ALL

-- Statutory remittance reduces an existing
-- statutory liability.

SELECT

    'PAYROLL_STATUTORY_REMITTANCE'::TEXT,

    r."id",

    f."locationId",

    r."remittedAt",

    r."amountPaisa"::NUMERIC/100,

    f."fundingMethod",

    s."category"

FROM "HrPayrollStatutoryRemittance" r

JOIN "HrPayrollStatutoryLiability" s

    ON s."id"=r."liabilityId"

JOIN "R13PayrollAuthorizedEmployeeEvidence" e

    ON e."authorizationId"=s."authorizationId"

    AND e."payrollEmployeeId"=s."payrollEmployeeId"

JOIN "R13PayrollVerifiedFundingEvidence" f

    ON f."eventType"='PAYROLL_STATUTORY_REMITTANCE'

    AND f."sourceId"=r."id"

WHERE f."locationId"=e."locationId"

AND f."amountPaisa"=r."amountPaisa"

AND r."currency"='PKR';


-- ==================================================
-- 5. Payroll accounting journal candidates
-- ==================================================

CREATE VIEW "R13PayrollReconciledAccountingLine" AS

-- Gross salary expense.

SELECT

    a."eventType",
    a."sourceId",
    a."locationId",
    a."eventAt",

    1::INTEGER AS "lineNumber",

    'PAYROLL_SALARY_EXPENSE'::TEXT AS "accountRole",

    a."amount" AS "debit",

    0::NUMERIC AS "credit"

FROM "R13PayrollReconciledAccountingEvent" a

WHERE a."eventType"='PAYROLL_AUTHORIZATION'

UNION ALL

-- Net salary liability.

SELECT

    a."eventType",
    a."sourceId",
    a."locationId",
    a."eventAt",

    2::INTEGER,

    'PAYROLL_SALARY_PAYABLE'::TEXT,

    0::NUMERIC,

    e."netPaisa"::NUMERIC/100

FROM "R13PayrollReconciledAccountingEvent" a

JOIN "R13PayrollAuthorizedEmployeeEvidence" e

    ON e."payrollEmployeeId"=a."sourceId"

WHERE a."eventType"='PAYROLL_AUTHORIZATION'

AND e."netPaisa">0

UNION ALL

-- Employee deduction liabilities.

SELECT

    a."eventType",
    a."sourceId",
    a."locationId",
    a."eventAt",

    (
        2+ROW_NUMBER() OVER (

            PARTITION BY a."sourceId"

            ORDER BY d."accountRole"

        )
    )::INTEGER,

    d."accountRole",

    0::NUMERIC,

    SUM(d."amountPaisa")::NUMERIC/100

FROM "R13PayrollReconciledAccountingEvent" a

JOIN "R13PayrollDeductionClassification" d

    ON d."payrollEmployeeId"=a."sourceId"

WHERE a."eventType"='PAYROLL_AUTHORIZATION'

GROUP BY

    a."eventType",
    a."sourceId",
    a."locationId",
    a."eventAt",
    d."accountRole"

UNION ALL

-- Remaining event debit and credit pairs.

SELECT

    a."eventType",
    a."sourceId",
    a."locationId",
    a."eventAt",

    x."lineNumber",

    x."accountRole",

    CASE
        WHEN x."lineNumber"=1
            THEN a."amount"
        ELSE 0::NUMERIC
    END,

    CASE
        WHEN x."lineNumber"=2
            THEN a."amount"
        ELSE 0::NUMERIC
    END

FROM "R13PayrollReconciledAccountingEvent" a

CROSS JOIN LATERAL (

    VALUES

    (

        1,

        CASE

            WHEN a."eventType"='PAYROLL_EMPLOYER_CONTRIBUTION'
                THEN 'PAYROLL_EMPLOYER_CONTRIBUTION_EXPENSE'

            WHEN a."eventType"='PAYROLL_SALARY_PAYMENT'
                THEN 'PAYROLL_SALARY_PAYABLE'

            WHEN a."eventType"='PAYROLL_CREDIT_RECOVERY'
                THEN 'PAYROLL_DEDUCTION_CLEARING'

            WHEN a."eventType"='PAYROLL_CREDIT_DISBURSEMENT'
                THEN CASE
                    WHEN a."category"='LOAN'
                        THEN 'PAYROLL_LOAN_RECEIVABLE'
                    ELSE 'PAYROLL_ADVANCE_RECEIVABLE'
                END

            WHEN a."eventType"='PAYROLL_STATUTORY_REMITTANCE'
                THEN CASE a."category"
                    WHEN 'INCOME_TAX'
                        THEN 'PAYROLL_INCOME_TAX_PAYABLE'
                    WHEN 'EOBI'
                        THEN 'PAYROLL_EOBI_PAYABLE'
                    WHEN 'SESSI'
                        THEN 'PAYROLL_SESSI_PAYABLE'
                    WHEN 'PROVIDENT_FUND'
                        THEN 'PAYROLL_PROVIDENT_FUND_PAYABLE'
                END

        END

    ),

    (

        2,

        CASE

            WHEN a."eventType"='PAYROLL_EMPLOYER_CONTRIBUTION'
                THEN CASE a."category"
                    WHEN 'EOBI'
                        THEN 'PAYROLL_EOBI_PAYABLE'
                    WHEN 'SESSI'
                        THEN 'PAYROLL_SESSI_PAYABLE'
                    WHEN 'PROVIDENT_FUND'
                        THEN 'PAYROLL_PROVIDENT_FUND_PAYABLE'
                END

            WHEN a."eventType"='PAYROLL_CREDIT_RECOVERY'
                THEN CASE
                    WHEN a."category"='LOAN'
                        THEN 'PAYROLL_LOAN_RECEIVABLE'
                    ELSE 'PAYROLL_ADVANCE_RECEIVABLE'
                END

            WHEN a."eventType" IN (
                'PAYROLL_SALARY_PAYMENT',
                'PAYROLL_CREDIT_DISBURSEMENT',
                'PAYROLL_STATUTORY_REMITTANCE'
            )
                THEN CASE
                    WHEN a."channel"='BANK'
                        THEN 'PAYROLL_BANK'
                    WHEN a."channel"='CASH'
                        THEN 'PAYROLL_CASH'
                END

        END

    )

) x("lineNumber","accountRole")

WHERE a."eventType"<>'PAYROLL_AUTHORIZATION';


-- ==================================================
-- 6. Accounting candidate reconciliation
-- ==================================================

CREATE VIEW "R13PayrollAccountingCandidateRegister" AS

SELECT

    a."eventType",
    a."sourceId",
    a."locationId",
    a."eventAt",
    a."amount",
    a."channel",
    a."category",

    COALESCE(t."lineCount",0) AS "lineCount",

    COALESCE(t."debit",0) AS "debit",

    COALESCE(t."credit",0) AS "credit",

    CASE

        WHEN COALESCE(t."lineCount",0)<2
            THEN 'ACCOUNTING_LINES_REQUIRED'

        WHEN COALESCE(t."invalidRoles",0)>0
            THEN 'ACCOUNT_CLASSIFICATION_REQUIRED'

        WHEN t."debit"<>t."credit"
            THEN 'UNBALANCED'

        WHEN t."debit"<>a."amount"
            THEN 'SOURCE_AMOUNT_MISMATCH'

        ELSE 'BALANCED_CANDIDATE'

    END AS "reconciliationStatus",

    FALSE AS "postingAuthorized"

FROM "R13PayrollReconciledAccountingEvent" a

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "lineCount",

        COUNT(*) FILTER (
            WHERE l."accountRole" IS NULL
        ) AS "invalidRoles",

        SUM(l."debit") AS "debit",

        SUM(l."credit") AS "credit"

    FROM "R13PayrollReconciledAccountingLine" l

    WHERE l."eventType"=a."eventType"

    AND l."sourceId"=a."sourceId"

    AND l."locationId"=a."locationId"

) t ON TRUE;

COMMIT;
