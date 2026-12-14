BEGIN;

-- R13-D.FINAL-C4B2
-- Statutory liabilities must exactly match the
-- sealed payroll authorization evidence.
--
-- No existing financial records are modified.

CREATE VIEW "R13PayrollExpectedStatutoryLiability" AS

WITH authorized_employees AS (

    SELECT

        a.id AS "authorizationId",

        e.id AS "payrollEmployeeId",

        e."employeeId",

        e."locationId",

        e.currency,

        e."grossPaisa",

        e."calculationSnapshot"

    FROM "HrPayrollAuthorization" a

    JOIN "HrPayrollReview" r

        ON r.id=a."reviewId"

    JOIN "HrPayrollSubmission" s

        ON s.id=r."submissionId"

    JOIN "HrPayrollEmployee" e

        ON e."runId"=s."runId"

)

SELECT

    e."authorizationId",

    e."payrollEmployeeId",

    e."employeeId",

    e."locationId",

    e.currency,

    l.code::TEXT AS category,

    'EMPLOYEE'::TEXT AS "contributionKind",

    l."sourceReference"::TEXT,

    l."amountPaisa"::BIGINT,

    l.id::TEXT AS "evidenceIdentity"

FROM authorized_employees e

JOIN "HrPayrollLine" l

    ON l."payrollEmployeeId"=
       e."payrollEmployeeId"

WHERE l.kind::TEXT='DEDUCTION'

AND l.code::TEXT IN (

    'INCOME_TAX',

    'EOBI',

    'SESSI',

    'PROVIDENT_FUND'

)

AND l."amountPaisa">0

UNION ALL

SELECT

    e."authorizationId",

    e."payrollEmployeeId",

    e."employeeId",

    e."locationId",

    e.currency,

    contribution.item->>'category',

    'EMPLOYER'::TEXT,

    'EMPLOYER_CONTRIBUTION:' ||
        lower(contribution.item->>'policyId'),

    CASE

        WHEN contribution.item->>'amountPaisa'
             ~ '^[0-9]{1,19}$'

        THEN (

            contribution.item->>'amountPaisa'

        )::BIGINT

        ELSE NULL

    END,

    lower(contribution.item->>'policyId')

FROM authorized_employees e

CROSS JOIN LATERAL jsonb_array_elements(

    CASE

        WHEN jsonb_typeof(

            e."calculationSnapshot"::JSONB

                ->'employerContributionEvidence'

                ->'contributions'

        )='array'

        THEN

            e."calculationSnapshot"::JSONB

                ->'employerContributionEvidence'

                ->'contributions'

        ELSE '[]'::JSONB

    END

) AS contribution(item)

WHERE CASE

    WHEN contribution.item->>'amountPaisa'
         ~ '^[0-9]{1,19}$'

    THEN (

        contribution.item->>'amountPaisa'

    )::NUMERIC>0

    ELSE FALSE

END;


-- Verify the complete employer contribution
-- snapshot, including zero-value contributions.

CREATE OR REPLACE FUNCTION
r13dc4b2_assert_employer_snapshot(

    requested_employee UUID

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE

    employee_record RECORD;

    snapshot JSONB;

    contribution JSONB;

    contribution_amount NUMERIC;

    contribution_total NUMERIC := 0;

    categories TEXT[] := ARRAY[]::TEXT[];

    category TEXT;

    policy_id TEXT;

BEGIN

    SELECT

        e."grossPaisa",

        e.currency,

        e."calculationSnapshot"

    INTO employee_record

    FROM "HrPayrollEmployee" e

    WHERE e.id=requested_employee;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Payroll employee evidence unavailable';

    END IF;

    IF employee_record.currency::TEXT
       IS DISTINCT FROM 'PKR'

    THEN

        RAISE EXCEPTION
            'Unsupported statutory recognition currency';

    END IF;

    snapshot :=

        employee_record."calculationSnapshot"::JSONB

            ->'employerContributionEvidence';

    IF jsonb_typeof(snapshot)

       IS DISTINCT FROM 'object'

       OR jsonb_typeof(snapshot->'contributions')

       IS DISTINCT FROM 'array'

    THEN

        RAISE EXCEPTION
            'Employer contribution snapshot unavailable';

    END IF;

    FOR contribution IN

        SELECT value

        FROM jsonb_array_elements(

            snapshot->'contributions'

        )

    LOOP

        IF jsonb_typeof(contribution)

           IS DISTINCT FROM 'object'

        THEN

            RAISE EXCEPTION
                'Invalid employer contribution evidence';

        END IF;

        category := contribution->>'category';

        policy_id := contribution->>'policyId';

        IF category IS NULL

           OR category NOT IN (

               'EOBI',

               'SESSI',

               'PROVIDENT_FUND'

           )

           OR category=ANY(categories)

        THEN

            RAISE EXCEPTION
                'Invalid or duplicate employer contribution category';

        END IF;

        categories := array_append(

            categories,

            category

        );

        IF policy_id IS NULL

           OR policy_id !~*

           '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

        THEN

            RAISE EXCEPTION
                'Invalid employer contribution policy identity';

        END IF;

        IF contribution->'employeeDeduction'

           IS DISTINCT FROM 'false'::JSONB

        THEN

            RAISE EXCEPTION
                'Employer contribution classification mismatch';

        END IF;

        IF contribution->>'amountPaisa' IS NULL

           OR contribution->>'amountPaisa'

              !~ '^[0-9]{1,19}$'

        THEN

            RAISE EXCEPTION
                'Invalid employer contribution amount';

        END IF;

        contribution_amount :=

            (contribution->>'amountPaisa')::NUMERIC;

        IF contribution_amount>9223372036854775807

        THEN

            RAISE EXCEPTION
                'Employer contribution amount exceeds range';

        END IF;

        contribution_total :=

            contribution_total + contribution_amount;

    END LOOP;

    IF snapshot->>'totalEmployerContributionPaisa'

       IS NULL

       OR snapshot->>'totalEmployerContributionPaisa'

          !~ '^[0-9]{1,19}$'

       OR snapshot->>'estimatedEmployerCostPaisa'

          IS NULL

       OR snapshot->>'estimatedEmployerCostPaisa'

          !~ '^[0-9]{1,19}$'

    THEN

        RAISE EXCEPTION
            'Employer contribution totals unavailable';

    END IF;

    IF contribution_total>9223372036854775807

       OR employee_record."grossPaisa"::NUMERIC

          + contribution_total>9223372036854775807

       OR (

           snapshot->>'totalEmployerContributionPaisa'

       )::NUMERIC<>contribution_total

       OR (

           snapshot->>'estimatedEmployerCostPaisa'

       )::NUMERIC<>(

           employee_record."grossPaisa"::NUMERIC

           + contribution_total

       )

    THEN

        RAISE EXCEPTION
            'Employer contribution totals do not reconcile';

    END IF;

END;
$$;


-- Match every expected liability to the exact
-- persisted financial recognition record.

CREATE VIEW "HrPayrollStatutoryReconciliation" AS

SELECT

    COALESCE(

        expected."authorizationId",

        actual."authorizationId"

    ) AS "authorizationId",

    COALESCE(

        expected."payrollEmployeeId",

        actual."payrollEmployeeId"

    ) AS "payrollEmployeeId",

    COALESCE(

        expected."sourceReference",

        actual."sourceReference"

    ) AS "sourceReference",

    expected."locationId",

    expected."employeeId",

    expected.category AS "expectedCategory",

    actual.category::TEXT AS "actualCategory",

    expected."contributionKind"

        AS "expectedContributionKind",

    actual."contributionKind"::TEXT

        AS "actualContributionKind",

    expected."amountPaisa"

        AS "expectedPaisa",

    actual."amountPaisa"

        AS "recognizedPaisa",

    expected.currency AS "expectedCurrency",

    actual.currency AS "recognizedCurrency",

    actual.id AS "liabilityId",

    CASE

        WHEN expected."authorizationId" IS NULL

            THEN 'UNEXPECTED_LIABILITY'

        WHEN actual.id IS NULL

            THEN 'MISSING_LIABILITY'

        WHEN expected."amountPaisa"

             IS DISTINCT FROM actual."amountPaisa"

            THEN 'AMOUNT_MISMATCH'

        WHEN expected.category

             IS DISTINCT FROM actual.category::TEXT

            THEN 'CATEGORY_MISMATCH'

        WHEN expected."contributionKind"

             IS DISTINCT FROM

             actual."contributionKind"::TEXT

            THEN 'CLASSIFICATION_MISMATCH'

        WHEN expected.currency::TEXT

             IS DISTINCT FROM actual.currency::TEXT

            THEN 'CURRENCY_MISMATCH'

        WHEN expected."contributionKind"='EMPLOYEE'

             AND (

                 actual.evidence::JSONB

                     ->>'payrollLineId'

             ) IS DISTINCT FROM

                 expected."evidenceIdentity"

            THEN 'EMPLOYEE_EVIDENCE_MISMATCH'

        WHEN expected."contributionKind"='EMPLOYER'

             AND lower(

                 actual.evidence::JSONB

                     ->>'policyId'

             ) IS DISTINCT FROM

                 expected."evidenceIdentity"

            THEN 'EMPLOYER_EVIDENCE_MISMATCH'

        ELSE 'RECONCILED'

    END::TEXT AS "reconciliationStatus"

FROM "R13PayrollExpectedStatutoryLiability" expected

FULL OUTER JOIN "HrPayrollStatutoryLiability" actual

    ON actual."authorizationId"=

       expected."authorizationId"

    AND actual."payrollEmployeeId"=

        expected."payrollEmployeeId"

    AND actual."sourceReference"=

        expected."sourceReference";


-- Authorization-level completeness register.

CREATE VIEW "HrPayrollStatutoryCompletenessRegister" AS

SELECT

    a.id AS "authorizationId",

    a."periodId",

    COUNT(r."sourceReference")

        AS "recognitionCount",

    COUNT(r."sourceReference") FILTER (

        WHERE r."reconciliationStatus"='RECONCILED'

    ) AS "reconciledCount",

    COUNT(r."sourceReference") FILTER (

        WHERE r."reconciliationStatus"<>'RECONCILED'

    ) AS "exceptionCount",

    COALESCE(

        SUM(r."expectedPaisa") FILTER (

            WHERE r."expectedContributionKind"='EMPLOYEE'

        ),

        0

    ) AS "expectedEmployeePaisa",

    COALESCE(

        SUM(r."recognizedPaisa") FILTER (

            WHERE r."actualContributionKind"='EMPLOYEE'

        ),

        0

    ) AS "recognizedEmployeePaisa",

    COALESCE(

        SUM(r."expectedPaisa") FILTER (

            WHERE r."expectedContributionKind"='EMPLOYER'

        ),

        0

    ) AS "expectedEmployerPaisa",

    COALESCE(

        SUM(r."recognizedPaisa") FILTER (

            WHERE r."actualContributionKind"='EMPLOYER'

        ),

        0

    ) AS "recognizedEmployerPaisa",

    CASE

        WHEN COUNT(r."sourceReference") FILTER (

            WHERE r."reconciliationStatus"<>'RECONCILED'

        )>0

            THEN 'RECOGNITION_INCOMPLETE'

        ELSE 'LIABILITIES_RECONCILED'

    END::TEXT AS "recognitionStatus",

    FALSE AS "statutoryComplianceCertified"

FROM "HrPayrollAuthorization" a

LEFT JOIN "HrPayrollStatutoryReconciliation" r

    ON r."authorizationId"=a.id

GROUP BY

    a.id,

    a."periodId";


-- Authoritative transaction completeness check.

CREATE OR REPLACE FUNCTION
r13dc4b2_assert_statutory_completeness(

    requested_authorization UUID

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE

    employee_record RECORD;

    employee_count INTEGER := 0;

    expected_count BIGINT;

    actual_count BIGINT;

BEGIN

    FOR employee_record IN

        SELECT e.id

        FROM "HrPayrollAuthorization" a

        JOIN "HrPayrollReview" r

            ON r.id=a."reviewId"

        JOIN "HrPayrollSubmission" s

            ON s.id=r."submissionId"

        JOIN "HrPayrollEmployee" e

            ON e."runId"=s."runId"

        WHERE a.id=requested_authorization

    LOOP

        employee_count := employee_count + 1;

        PERFORM r13dc4b2_assert_employer_snapshot(

            employee_record.id

        );

    END LOOP;

    IF employee_count=0 THEN

        RAISE EXCEPTION
            'Authorized payroll employee evidence missing';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "R13PayrollExpectedStatutoryLiability"

        WHERE "authorizationId"=

              requested_authorization

        GROUP BY

            "payrollEmployeeId",

            "sourceReference"

        HAVING COUNT(*)<>1

    ) THEN

        RAISE EXCEPTION
            'Duplicate expected statutory liability';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollStatutoryReconciliation"

        WHERE "authorizationId"=

              requested_authorization

        AND "reconciliationStatus"<>'RECONCILED'

    ) THEN

        RAISE EXCEPTION
            'Incomplete or inconsistent statutory recognition';

    END IF;

    SELECT COUNT(*)

    INTO expected_count

    FROM "R13PayrollExpectedStatutoryLiability"

    WHERE "authorizationId"=

          requested_authorization;

    SELECT COUNT(*)

    INTO actual_count

    FROM "HrPayrollStatutoryLiability"

    WHERE "authorizationId"=

          requested_authorization;

    IF expected_count<>actual_count THEN

        RAISE EXCEPTION
            'Statutory liability count mismatch';

    END IF;

END;
$$;


-- Authorization and statutory recognition must
-- reconcile before the transaction can commit.

CREATE FUNCTION
r13dc4b2_validate_authorization_commit()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    PERFORM r13dc4b2_assert_statutory_completeness(

        NEW.id

    );

    RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
r13dc4b2_authorization_completeness

AFTER INSERT ON "HrPayrollAuthorization"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION

r13dc4b2_validate_authorization_commit();


-- Prevent additional recognition from creating
-- a discrepancy after authorization.

CREATE FUNCTION
r13dc4b2_validate_liability_commit()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    PERFORM r13dc4b2_assert_statutory_completeness(

        NEW."authorizationId"

    );

    RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
r13dc4b2_liability_completeness

AFTER INSERT ON "HrPayrollStatutoryLiability"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION

r13dc4b2_validate_liability_commit();

COMMIT;
