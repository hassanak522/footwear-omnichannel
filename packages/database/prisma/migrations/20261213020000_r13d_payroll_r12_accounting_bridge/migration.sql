BEGIN;

-- ==================================================
-- 1. Payroll accounting bridge readiness
-- ==================================================

CREATE VIEW "R13PayrollAccountingBridgeReadiness" AS

SELECT

    a.*,

    COALESCE(t."distinctRoles",0)
        AS "distinctAccountRoles",

    CASE

        WHEN a."reconciliationStatus"
            <> 'BALANCED_CANDIDATE'
            THEN 'UNRECONCILED'

        WHEN a."lineCount" NOT BETWEEN 2 AND 50
            THEN 'INVALID_LINE_COUNT'

        WHEN a."amount"<=0
            THEN 'INVALID_EVENT_AMOUNT'

        WHEN COALESCE(t."invalidLines",0)>0
            THEN 'INVALID_ACCOUNTING_LINE'

        WHEN t."distinctRoles"<>a."lineCount"
            THEN 'DUPLICATE_ACCOUNT_ROLE'

        WHEN t."distinctLineNumbers"<>a."lineCount"
            THEN 'DUPLICATE_LINE_NUMBER'

        WHEN EXISTS (

            SELECT 1

            FROM "R13PayrollVerifiedFundingEvidence" f

            WHERE f."eventType"=a."eventType"

            AND f."sourceId"=a."sourceId"

            AND f."locationId"<>a."locationId"

        )
            THEN 'FUNDING_LOCATION_MISMATCH'

        ELSE 'BRIDGE_READY'

    END AS "bridgeStatus"

FROM "R13PayrollAccountingCandidateRegister" a

LEFT JOIN LATERAL (

    SELECT

        COUNT(DISTINCT l."accountRole")
            AS "distinctRoles",

        COUNT(DISTINCT l."lineNumber")
            AS "distinctLineNumbers",

        COUNT(*) FILTER (

            WHERE l."accountRole" IS NULL

            OR l."debit" IS NULL

            OR l."credit" IS NULL

            OR l."debit"<0

            OR l."credit"<0

            OR l."debit">999999999999.99

            OR l."credit">999999999999.99

            OR l."debit"<>ROUND(l."debit",2)

            OR l."credit"<>ROUND(l."credit",2)

            OR (
                l."debit">0 AND l."credit">0
            )

            OR (
                l."debit"=0 AND l."credit"=0
            )

        ) AS "invalidLines"

    FROM "R13PayrollReconciledAccountingLine" l

    WHERE l."eventType"=a."eventType"

    AND l."sourceId"=a."sourceId"

    AND l."locationId"=a."locationId"

) t ON TRUE;


-- ==================================================
-- 2. Payroll event actor and reference evidence
-- ==================================================

CREATE VIEW "R13PayrollAccountingEventIdentity" AS

SELECT

    'PAYROLL_AUTHORIZATION'::TEXT AS "eventType",

    e."payrollEmployeeId" AS "sourceId",

    e."authorizedById" AS "actorId",

    e."authorizationId"::TEXT AS "reference"

FROM "R13PayrollAuthorizedEmployeeEvidence" e

UNION ALL

SELECT

    'PAYROLL_EMPLOYER_CONTRIBUTION'::TEXT,

    s."id",

    e."authorizedById",

    s."sourceReference"::TEXT

FROM "HrPayrollStatutoryLiability" s

JOIN "R13PayrollAuthorizedEmployeeEvidence" e

    ON e."authorizationId"=s."authorizationId"

    AND e."payrollEmployeeId"=s."payrollEmployeeId"

WHERE s."contributionKind"='EMPLOYER'

UNION ALL

SELECT

    'PAYROLL_SALARY_PAYMENT'::TEXT,

    p."id",

    p."executedById",

    p."paymentReference"::TEXT

FROM "HrPayrollSalaryPayment" p

UNION ALL

SELECT

    'PAYROLL_CREDIT_DISBURSEMENT'::TEXT,

    d."id",

    d."executedById",

    d."paymentReference"::TEXT

FROM "HrPayrollCreditDisbursement" d

UNION ALL

SELECT

    'PAYROLL_CREDIT_RECOVERY'::TEXT,

    r."id",

    r."recordedById",

    r."installmentId"::TEXT

FROM "HrPayrollCreditRecovery" r

UNION ALL

SELECT

    'PAYROLL_STATUTORY_REMITTANCE'::TEXT,

    r."id",

    r."remittedById",

    r."paymentReference"::TEXT

FROM "HrPayrollStatutoryRemittance" r;


-- ==================================================
-- 3. R12-compatible payroll event adapter
-- ==================================================

CREATE VIEW "R13PayrollR12EventAdapter" AS

SELECT

    a."eventType"::TEXT AS "eventType",

    a."sourceId"::UUID AS "sourceId",

    a."locationId"::UUID AS "locationId",

    a."eventAt" AS "eventAt",

    i."actorId"::UUID AS "actorId",

    i."reference"::TEXT AS "reference",

    a."amount"::NUMERIC AS "amount",

    CASE

        WHEN a."eventType"='PAYROLL_AUTHORIZATION'

            THEN COALESCE(
                e."deductionPaisa",0
            )::NUMERIC/100

        ELSE 0::NUMERIC

    END AS "secondaryAmount",

    a."channel"::TEXT AS "channel",

    a."category"::TEXT AS "category",

    'PAYROLL_POSTING_ACTIVATION_REQUIRED'::TEXT
        AS "evidenceState"

FROM "R13PayrollAccountingBridgeReadiness" a

JOIN "R13PayrollAccountingEventIdentity" i

    ON i."eventType"=a."eventType"

    AND i."sourceId"=a."sourceId"

LEFT JOIN "R13PayrollAuthorizedEmployeeEvidence" e

    ON a."eventType"='PAYROLL_AUTHORIZATION'

    AND e."payrollEmployeeId"=a."sourceId"

WHERE a."bridgeStatus"='BRIDGE_READY';


-- ==================================================
-- 4. R12-compatible payroll line adapter
-- ==================================================

CREATE VIEW "R13PayrollR12LineAdapter" AS

SELECT

    l."eventType"::TEXT AS "eventType",

    l."sourceId"::UUID AS "sourceId",

    l."locationId"::UUID AS "locationId",

    l."eventAt" AS "eventAt",

    l."lineNumber"::INTEGER AS "lineNumber",

    l."accountRole"::TEXT AS "accountRole",

    l."debit"::NUMERIC AS "debit",

    l."credit"::NUMERIC AS "credit"

FROM "R13PayrollReconciledAccountingLine" l

JOIN "R13PayrollR12EventAdapter" a

    ON a."eventType"=l."eventType"

    AND a."sourceId"=l."sourceId"

    AND a."locationId"=l."locationId";


-- ==================================================
-- 5. Preserve existing R12 events while replacing
--    preliminary payroll candidates.
-- ==================================================

DO $$
DECLARE
    previous_definition TEXT;
    updated_definition TEXT;
BEGIN

    SELECT pg_get_viewdef(
        '"R12AccountingEventRegister"'::REGCLASS,
        FALSE
    )
    INTO previous_definition;

    IF previous_definition IS NULL
       OR position(
           'R13PayrollAccountingEvent'
           IN previous_definition
       )=0
    THEN

        RAISE EXCEPTION
            'Expected preliminary payroll event adapter missing';

    END IF;

    previous_definition :=
        regexp_replace(
            previous_definition,
            ';[[:space:]]*$',
            ''
        );

    updated_definition :=

        'CREATE OR REPLACE VIEW '
        || '"R12AccountingEventRegister" AS '

        || 'SELECT * FROM ('

        || previous_definition

        || ') previous_events '

        || 'WHERE previous_events."eventType" '
        || 'NOT LIKE ''PAYROLL_%'' '

        || 'UNION ALL SELECT '
        || '"eventType",'
        || '"sourceId",'
        || '"locationId",'
        || '"eventAt",'
        || '"actorId",'
        || '"reference",'
        || '"amount",'
        || '"secondaryAmount",'
        || '"channel",'
        || '"category",'
        || '"evidenceState" '

        || 'FROM "R13PayrollR12EventAdapter"';

    EXECUTE updated_definition;

END;
$$;


-- ==================================================
-- 6. Extend existing R12 proposed-line register
-- ==================================================

DO $$
DECLARE
    previous_definition TEXT;
BEGIN

    SELECT pg_get_viewdef(
        '"R12AccountingProposedLine"'::REGCLASS,
        FALSE
    )
    INTO previous_definition;

    IF previous_definition IS NULL THEN

        RAISE EXCEPTION
            'R12 accounting proposed-line register missing';

    END IF;

    IF position(
        'R13PayrollR12LineAdapter'
        IN previous_definition
    )>0 THEN

        RAISE EXCEPTION
            'Payroll proposed-line adapter already installed';

    END IF;

    previous_definition :=
        regexp_replace(
            previous_definition,
            ';[[:space:]]*$',
            ''
        );

    EXECUTE

        'CREATE OR REPLACE VIEW '
        || '"R12AccountingProposedLine" AS '

        || 'SELECT * FROM ('

        || previous_definition

        || ') previous_lines '

        || 'WHERE previous_lines."eventType" '
        || 'NOT LIKE ''PAYROLL_%'' '

        || 'UNION ALL SELECT '
        || '"eventType",'
        || '"sourceId",'
        || '"locationId",'
        || '"eventAt",'
        || '"lineNumber",'
        || '"accountRole",'
        || '"debit",'
        || '"credit" '

        || 'FROM "R13PayrollR12LineAdapter"';

END;
$$;


-- ==================================================
-- 7. Independent database posting safeguard
-- ==================================================

CREATE FUNCTION r13d4i_block_payroll_posting_review()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN

    IF NEW."eventType" LIKE 'PAYROLL_%' THEN

        RAISE EXCEPTION
            'Payroll authoritative posting is not activated';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13d4i_payroll_review_block

BEFORE INSERT
ON "R12AccountingPostingReview"

FOR EACH ROW

EXECUTE FUNCTION r13d4i_block_payroll_posting_review();


-- ==================================================
-- 8. Posting dependency register
-- ==================================================

CREATE VIEW "R13PayrollAccountingDependency" AS

-- Salary payment depends on salary recognition.

SELECT

    'PAYROLL_SALARY_PAYMENT'::TEXT AS "eventType",

    p."id" AS "sourceId",

    'PAYROLL_AUTHORIZATION'::TEXT
        AS "requiredEventType",

    p."payrollEmployeeId" AS "requiredSourceId"

FROM "HrPayrollSalaryPayment" p

UNION ALL

-- Credit recovery depends on credit disbursement.

SELECT

    'PAYROLL_CREDIT_RECOVERY'::TEXT,

    r."id",

    'PAYROLL_CREDIT_DISBURSEMENT'::TEXT,

    r."disbursementId"

FROM "HrPayrollCreditRecovery" r

UNION ALL

-- Credit recovery also depends on salary recognition.

SELECT

    'PAYROLL_CREDIT_RECOVERY'::TEXT,

    r."id",

    'PAYROLL_AUTHORIZATION'::TEXT,

    l."payrollEmployeeId"

FROM "HrPayrollCreditRecovery" r

JOIN "HrPayrollLine" l

    ON l."id"=r."payrollLineId"

UNION ALL

-- Statutory remittance depends on the original
-- employee or employer liability recognition.

SELECT

    'PAYROLL_STATUTORY_REMITTANCE'::TEXT,

    r."id",

    CASE

        WHEN s."contributionKind"='EMPLOYER'
            THEN 'PAYROLL_EMPLOYER_CONTRIBUTION'

        ELSE 'PAYROLL_AUTHORIZATION'

    END,

    CASE

        WHEN s."contributionKind"='EMPLOYER'
            THEN s."id"

        ELSE s."payrollEmployeeId"

    END

FROM "HrPayrollStatutoryRemittance" r

JOIN "HrPayrollStatutoryLiability" s

    ON s."id"=r."liabilityId";


-- ==================================================
-- 9. Dependency posting reconciliation
-- ==================================================

CREATE VIEW "R13PayrollAccountingDependencyStatus" AS

SELECT

    d.*,

    EXISTS (

        SELECT 1

        FROM "R12AccountingPostingReview" r

        JOIN "R12AccountingPostingDecision" p

            ON p."reviewId"=r."id"

        JOIN "FinanceJournal" j

            ON j."id"=p."journalId"

        WHERE r."eventType"=d."requiredEventType"

        AND r."sourceId"=d."requiredSourceId"

        AND p."decision"='POSTED'

        AND j."status"::TEXT='POSTED'

    ) AS "dependencyPosted"

FROM "R13PayrollAccountingDependency" d;

COMMIT;
