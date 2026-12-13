BEGIN;

-- ==================================================
-- 1. Extend R12 event classification without removing
--    previously supported accounting event types.
-- ==================================================

DO $$
DECLARE
    existing_expression TEXT;
BEGIN

    SELECT pg_get_expr(c.conbin,c.conrelid)
    INTO existing_expression

    FROM pg_constraint c

    WHERE c.conrelid=
        '"R12AccountingPostingReview"'::REGCLASS

    AND c.conname=
        'R12AccountingPostingReview_eventType_check'

    AND c.contype='c';

    IF existing_expression IS NULL THEN

        RAISE EXCEPTION
            'R12 accounting event constraint not found';

    END IF;

    ALTER TABLE "R12AccountingPostingReview"

    DROP CONSTRAINT
        "R12AccountingPostingReview_eventType_check";

    EXECUTE

        'ALTER TABLE "R12AccountingPostingReview" '

        || 'ADD CONSTRAINT '
        || '"R12AccountingPostingReview_eventType_check" '

        || 'CHECK (('
        || existing_expression
        || ') OR "eventType" IN ('

        || '''PAYROLL_AUTHORIZATION'','
        || '''PAYROLL_EMPLOYER_CONTRIBUTION'','
        || '''PAYROLL_SALARY_PAYMENT'','
        || '''PAYROLL_CREDIT_DISBURSEMENT'','
        || '''PAYROLL_CREDIT_RECOVERY'','
        || '''PAYROLL_STATUTORY_REMITTANCE'''

        || '))';

END;
$$;


-- ==================================================
-- 2. Employer contribution evidence reconciliation
-- ==================================================

CREATE FUNCTION r13d4j_validate_employer_evidence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    employee_evidence RECORD;
    contribution JSONB;
    matched_count INTEGER := 0;
    total_amount NUMERIC := 0;
    contribution_amount NUMERIC;
    expected_reference TEXT;
    employer_evidence JSONB;
    seen_categories TEXT[] := ARRAY[]::TEXT[];
BEGIN

    IF NEW."contributionKind"<>'EMPLOYER' THEN
        RETURN NEW;
    END IF;

    SELECT e.*

    INTO employee_evidence

    FROM "R13PayrollAuthorizedEmployeeEvidence" e

    WHERE e."authorizationId"=NEW."authorizationId"

    AND e."payrollEmployeeId"=NEW."payrollEmployeeId";

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Authorized payroll employee evidence required';

    END IF;

    IF employee_evidence."currency"
        IS DISTINCT FROM NEW."currency"
    THEN

        RAISE EXCEPTION
            'Employer contribution currency mismatch';

    END IF;

    employer_evidence :=

        employee_evidence."calculationSnapshot"
        ->'employerContributionEvidence';

    IF jsonb_typeof(
        employer_evidence->'contributions'
    ) IS DISTINCT FROM 'array'
    THEN

        RAISE EXCEPTION
            'Sealed employer contribution evidence required';

    END IF;

    FOR contribution IN

        SELECT value

        FROM jsonb_array_elements(
            employer_evidence->'contributions'
        )

    LOOP

        IF COALESCE(
            contribution->>'category',''
        ) NOT IN (
            'EOBI',
            'SESSI',
            'PROVIDENT_FUND'
        )
        THEN

            RAISE EXCEPTION
                'Unsupported employer contribution category';

        END IF;

        IF (contribution->>'category')
            =ANY(seen_categories)
        THEN

            RAISE EXCEPTION
                'Duplicate employer contribution category';

        END IF;

        seen_categories := array_append(
            seen_categories,
            contribution->>'category'
        );

        IF contribution->'employeeDeduction'
            IS DISTINCT FROM 'false'::JSONB
        THEN

            RAISE EXCEPTION
                'Employer contribution cannot be employee deduction';

        END IF;

        IF COALESCE(
            contribution->>'amountPaisa',''
        ) !~ '^[0-9]{1,19}$'
        THEN

            RAISE EXCEPTION
                'Invalid employer contribution amount';

        END IF;

        IF COALESCE(
            contribution->>'policyId',''
        ) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN

            RAISE EXCEPTION
                'Invalid employer contribution policy';

        END IF;

        contribution_amount :=

            (contribution->>'amountPaisa')::NUMERIC;

        IF contribution_amount<0

           OR contribution_amount>9223372036854775807

        THEN

            RAISE EXCEPTION
                'Employer contribution amount out of range';

        END IF;

        total_amount :=

            total_amount+contribution_amount;

        expected_reference :=

            'EMPLOYER_CONTRIBUTION:'
            || lower(contribution->>'policyId');

        IF contribution->>'category'=NEW."category"

           AND expected_reference=NEW."sourceReference"

           AND contribution_amount=NEW."amountPaisa"

        THEN

            matched_count := matched_count+1;

        END IF;

    END LOOP;

    IF matched_count<>1 THEN

        RAISE EXCEPTION
            'Unique sealed employer contribution evidence required';

    END IF;

    IF COALESCE(
        employer_evidence->>'totalEmployerContributionPaisa',''
    ) !~ '^[0-9]{1,19}$'
    THEN

        RAISE EXCEPTION
            'Employer contribution total evidence required';

    END IF;

    IF total_amount IS DISTINCT FROM (

        employer_evidence
        ->>'totalEmployerContributionPaisa'

    )::NUMERIC

    THEN

        RAISE EXCEPTION
            'Employer contribution total mismatch';

    END IF;

    IF COALESCE(
        employer_evidence->>'estimatedEmployerCostPaisa',''
    ) !~ '^[0-9]{1,19}$'
    THEN

        RAISE EXCEPTION
            'Employer cost evidence required';

    END IF;

    IF employee_evidence."grossPaisa"::NUMERIC
       +total_amount

       IS DISTINCT FROM (

           employer_evidence
           ->>'estimatedEmployerCostPaisa'

       )::NUMERIC

    THEN

        RAISE EXCEPTION
            'Employer cost reconciliation mismatch';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER b_r13d4j_employer_evidence_guard

BEFORE INSERT
ON "HrPayrollStatutoryLiability"

FOR EACH ROW

EXECUTE FUNCTION r13d4j_validate_employer_evidence();


-- ==================================================
-- 3. Authoritative posted payroll journal register
-- ==================================================

CREATE VIEW "R13PayrollPostedJournalRegister" AS

SELECT

    r."id" AS "reviewId",

    r."eventType",

    r."sourceId",

    r."locationId",

    r."eventAt",

    p."journalId",

    p."decidedById",

    p."createdAt" AS "postedAt",

    j."status"::TEXT AS "journalStatus"

FROM "R12AccountingPostingReview" r

JOIN "R12AccountingPostingDecision" p

    ON p."reviewId"=r."id"

JOIN "FinanceJournal" j

    ON j."id"=p."journalId"

    AND j."locationId"=r."locationId"

WHERE left(r."eventType",8)='PAYROLL_'

AND p."decision"='POSTED';


-- ==================================================
-- 4. Payroll accounting dependency enforcement
-- ==================================================

CREATE FUNCTION r13d4j_assert_dependencies(
    requested_event TEXT,
    requested_source UUID,
    requested_location UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    dependency RECORD;
    posted_count INTEGER;
BEGIN

    FOR dependency IN

        SELECT *

        FROM "R13PayrollAccountingDependency" d

        WHERE d."eventType"=requested_event

        AND d."sourceId"=requested_source

    LOOP

        SELECT COUNT(*)

        INTO posted_count

        FROM "R13PayrollPostedJournalRegister" p

        WHERE p."eventType"=
            dependency."requiredEventType"

        AND p."sourceId"=
            dependency."requiredSourceId"

        AND p."locationId"=requested_location

        AND p."journalStatus"='POSTED';

        IF posted_count<>1 THEN

            RAISE EXCEPTION
                'Required payroll journal missing or invalid: % / %',
                dependency."requiredEventType",
                dependency."requiredSourceId";

        END IF;

    END LOOP;

END;
$$;


-- ==================================================
-- 5. Accounting candidate and funding enforcement
-- ==================================================

CREATE FUNCTION r13d4j_assert_accounting_candidate(
    requested_event TEXT,
    requested_source UUID,
    requested_location UUID,
    requested_map JSONB
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    candidate_count INTEGER;
    funding RECORD;
    funding_count INTEGER;
    account_role TEXT;
    account_code TEXT;
    mapped_codes TEXT[] := ARRAY[]::TEXT[];
BEGIN

    SELECT COUNT(*)

    INTO candidate_count

    FROM "R13PayrollAccountingBridgeReadiness" a

    WHERE a."eventType"=requested_event

    AND a."sourceId"=requested_source

    AND a."locationId"=requested_location

    AND a."bridgeStatus"='BRIDGE_READY';

    IF candidate_count<>1 THEN

        RAISE EXCEPTION
            'Unique reconciled payroll accounting candidate required';

    END IF;

    IF jsonb_typeof(requested_map)
        IS DISTINCT FROM 'object'
    THEN

        RAISE EXCEPTION
            'Payroll account mapping required';

    END IF;

    FOR account_role IN

        SELECT DISTINCT l."accountRole"

        FROM "R13PayrollR12LineAdapter" l

        WHERE l."eventType"=requested_event

        AND l."sourceId"=requested_source

        AND l."locationId"=requested_location

    LOOP

        account_code :=
            requested_map->>account_role;

        IF COALESCE(account_code,'')
            !~ '^[A-Za-z0-9_-]{2,32}$'
        THEN

            RAISE EXCEPTION
                'Missing or invalid payroll account mapping: %',
                account_role;

        END IF;

        IF lower(account_code)=ANY(mapped_codes) THEN

            RAISE EXCEPTION
                'Duplicate mapped payroll account code';

        END IF;

        mapped_codes := array_append(
            mapped_codes,
            lower(account_code)
        );

    END LOOP;

    IF requested_event IN (

        'PAYROLL_SALARY_PAYMENT',

        'PAYROLL_CREDIT_DISBURSEMENT',

        'PAYROLL_STATUTORY_REMITTANCE'

    ) THEN

        SELECT COUNT(*)

        INTO funding_count

        FROM "R13PayrollVerifiedFundingEvidence" f

        WHERE f."eventType"=requested_event

        AND f."sourceId"=requested_source

        AND f."locationId"=requested_location;

        IF funding_count<>1 THEN

            RAISE EXCEPTION
                'Unique verified payroll funding required';

        END IF;

        SELECT f.*

        INTO funding

        FROM "R13PayrollVerifiedFundingEvidence" f

        WHERE f."eventType"=requested_event

        AND f."sourceId"=requested_source

        AND f."locationId"=requested_location;

        IF requested_map->>funding."fundingAccountRole"

            IS DISTINCT FROM funding."fundingAccountCode"

        THEN

            RAISE EXCEPTION
                'Payroll funding account mapping mismatch';

        END IF;

    END IF;

    PERFORM r13d4j_assert_dependencies(

        requested_event,

        requested_source,

        requested_location

    );

END;
$$;


-- ==================================================
-- 6. Posting review integrity
-- ==================================================

CREATE FUNCTION r13d4j_validate_posting_review()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN

    IF left(NEW."eventType",8)<>'PAYROLL_' THEN

        RETURN NEW;

    END IF;

    PERFORM r13d4j_assert_accounting_candidate(

        NEW."eventType",

        NEW."sourceId",

        NEW."locationId",

        NEW."accountMap"

    );

    IF EXISTS (

        SELECT 1

        FROM "R13PayrollPostedJournalRegister" p

        WHERE p."eventType"=NEW."eventType"

        AND p."sourceId"=NEW."sourceId"

    ) THEN

        RAISE EXCEPTION
            'Payroll economic event already recognized';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER b_r13d4j_payroll_review_integrity

BEFORE INSERT
ON "R12AccountingPostingReview"

FOR EACH ROW

EXECUTE FUNCTION r13d4j_validate_posting_review();


-- ==================================================
-- 7. Posting decision integrity
-- ==================================================

CREATE FUNCTION r13d4j_validate_posting_decision()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    review RECORD;
BEGIN

    IF NEW."decision"<>'POSTED' THEN

        RETURN NEW;

    END IF;

    SELECT r.*

    INTO review

    FROM "R12AccountingPostingReview" r

    WHERE r."id"=NEW."reviewId";

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Accounting posting review required';

    END IF;

    IF left(review."eventType",8)<>'PAYROLL_' THEN

        RETURN NEW;

    END IF;

    IF review."preparedById"=NEW."decidedById" THEN

        RAISE EXCEPTION
            'Independent payroll posting decision required';

    END IF;

    PERFORM r13d4j_assert_accounting_candidate(

        review."eventType",

        review."sourceId",

        review."locationId",

        review."accountMap"

    );

    IF EXISTS (

        SELECT 1

        FROM "R13PayrollPostedJournalRegister" p

        WHERE p."eventType"=review."eventType"

        AND p."sourceId"=review."sourceId"

    ) THEN

        RAISE EXCEPTION
            'Duplicate payroll journal recognition';

    END IF;

    -- Existing R12 posting controls remain authoritative.
    -- Payroll posting remains disabled until activation.

    RAISE EXCEPTION
        'Payroll journal posting activation required';

END;
$$;

CREATE TRIGGER b_r13d4j_payroll_decision_integrity

BEFORE INSERT
ON "R12AccountingPostingDecision"

FOR EACH ROW

EXECUTE FUNCTION r13d4j_validate_posting_decision();


-- ==================================================
-- 8. Database accounting readiness register
-- ==================================================

CREATE VIEW "R13PayrollPostingIntegrityRegister" AS

SELECT

    a."eventType",

    a."sourceId",

    a."locationId",

    a."eventAt",

    a."amount",

    a."bridgeStatus",

    COALESCE(d."dependencyCount",0)
        AS "dependencyCount",

    COALESCE(d."missingDependencyCount",0)
        AS "missingDependencyCount",

    COALESCE(p."postedCount",0)
        AS "postedCount",

    CASE

        WHEN COALESCE(p."postedCount",0)>1

            THEN 'DUPLICATE_RECOGNITION'

        WHEN COALESCE(p."postedCount",0)=1

            THEN 'ALREADY_RECOGNIZED'

        WHEN a."bridgeStatus"<>'BRIDGE_READY'

            THEN 'ACCOUNTING_EVIDENCE_REQUIRED'

        WHEN COALESCE(d."missingDependencyCount",0)>0

            THEN 'POSTING_DEPENDENCIES_REQUIRED'

        ELSE 'ACTIVATION_REQUIRED'

    END AS "postingIntegrityStatus",

    FALSE AS "postingAuthorized"

FROM "R13PayrollAccountingBridgeReadiness" a

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "dependencyCount",

        COUNT(*) FILTER (

            WHERE NOT EXISTS (

                SELECT 1

                FROM "R13PayrollPostedJournalRegister" j

                WHERE j."eventType"=
                    dependency."requiredEventType"

                AND j."sourceId"=
                    dependency."requiredSourceId"

                AND j."locationId"=a."locationId"

                AND j."journalStatus"='POSTED'

            )

        ) AS "missingDependencyCount"

    FROM "R13PayrollAccountingDependency" dependency

    WHERE dependency."eventType"=a."eventType"

    AND dependency."sourceId"=a."sourceId"

) d ON TRUE

LEFT JOIN LATERAL (

    SELECT COUNT(*) AS "postedCount"

    FROM "R13PayrollPostedJournalRegister" j

    WHERE j."eventType"=a."eventType"

    AND j."sourceId"=a."sourceId"

) p ON TRUE;

COMMIT;
