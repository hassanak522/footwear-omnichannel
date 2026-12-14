BEGIN;

-- Preserve the existing dependency graph and extend
-- the atomic authorization prerequisites.

CREATE OR REPLACE VIEW
"HrPayrollActivationDependency" AS

SELECT *

FROM (

    VALUES

        ('PAYROLL_AUTHORIZATION',
         'STATUTORY_RECOGNITION'),

        ('PAYROLL_AUTHORIZATION',
         'CREDIT_RECOVERY'),

        ('SALARY_PAYMENT',
         'PAYROLL_AUTHORIZATION'),

        ('SALARY_PAYMENT',
         'FUNDING_VERIFICATION'),

        ('CREDIT_DISBURSEMENT',
         'FUNDING_VERIFICATION'),

        ('CREDIT_RECOVERY',
         'CREDIT_DISBURSEMENT'),

        ('STATUTORY_REMITTANCE',
         'STATUTORY_RECOGNITION'),

        ('STATUTORY_REMITTANCE',
         'FUNDING_VERIFICATION'),

        ('SETTLEMENT_APPROVAL',
         'CREDIT_RECOVERY'),

        ('SETTLEMENT_PAYMENT',
         'SETTLEMENT_APPROVAL'),

        ('SETTLEMENT_PAYMENT',
         'FUNDING_VERIFICATION'),

        ('SETTLEMENT_RECEIVABLE_COLLECTION',
         'SETTLEMENT_APPROVAL')

) AS dependency(

    "operation",

    "requiredOperation"

);


-- Expand dependencies transitively and identify cycles.
-- The graph is deliberately small and finite.

CREATE VIEW
"HrPayrollTransitiveActivationDependency" AS

WITH RECURSIVE dependency_walk AS (

    SELECT

        d."operation",

        d."requiredOperation",

        ARRAY[
            d."operation",
            d."requiredOperation"
        ]::TEXT[] AS path,

        (
            d."operation"=d."requiredOperation"
        ) AS cycle

    FROM "HrPayrollActivationDependency" d

    UNION ALL

    SELECT

        w."operation",

        d."requiredOperation",

        w.path || d."requiredOperation",

        (
            d."requiredOperation"=ANY(w.path)
        ) AS cycle

    FROM dependency_walk w

    JOIN "HrPayrollActivationDependency" d

        ON d."operation"=
           w."requiredOperation"

    WHERE NOT w.cycle

)

SELECT

    "operation",

    "requiredOperation",

    bool_or(cycle) AS "cycleDetected"

FROM dependency_walk

GROUP BY

    "operation",

    "requiredOperation";


-- Reject invalid dependency configuration before
-- installing the authoritative release register.

DO $$
BEGIN

    IF EXISTS (

        SELECT 1

        FROM
        "HrPayrollTransitiveActivationDependency"

        WHERE "cycleDetected"

    ) THEN

        RAISE EXCEPTION
            'Financial activation dependency cycle';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollActivationDependency" d

        LEFT JOIN "HrPayrollActivationRegister" a

            ON a."operation"=d."operation"

        LEFT JOIN "HrPayrollActivationRegister" b

            ON b."operation"=d."requiredOperation"

        WHERE a."operation" IS NULL

           OR b."operation" IS NULL

    ) THEN

        RAISE EXCEPTION
            'Unknown financial activation dependency';

    END IF;

END;
$$;


-- Preserve existing release-register column names
-- and types while enforcing all transitive dependencies.

CREATE OR REPLACE VIEW
"HrPayrollFinancialReleaseRegister" AS

SELECT

    r.*,

    COALESCE(d."dependencyCount",0)
        AS "dependencyCount",

    COALESCE(d."disabledDependencyCount",0)
        AS "disabledDependencyCount",

    CASE

        WHEN r."executionAuthorized"=FALSE

            THEN 'OPERATION_DISABLED'

        WHEN COALESCE(d."cycleDetected",FALSE)

            THEN 'DEPENDENCY_CONFIGURATION_INVALID'

        WHEN COALESCE(
            d."disabledDependencyCount",0
        )>0

            THEN 'DEPENDENCY_DISABLED'

        ELSE 'ACTIVATION_READY'

    END::TEXT AS "releaseStatus"

FROM "HrPayrollActivationRegister" r

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "dependencyCount",

        COUNT(*) FILTER (

            WHERE required."executionAuthorized"
                IS DISTINCT FROM TRUE

        ) AS "disabledDependencyCount",

        bool_or(
            dependency."cycleDetected"
        ) AS "cycleDetected"

    FROM
        "HrPayrollTransitiveActivationDependency"
        dependency

    LEFT JOIN "HrPayrollActivationRegister" required

        ON required."operation"=
            dependency."requiredOperation"

    WHERE dependency."operation"=r."operation"

) d ON TRUE;


-- Detailed dependency evidence for operational
-- review and controlled release decisions.

CREATE VIEW
"HrPayrollReleaseDependencyEvidence" AS

SELECT

    d."operation",

    d."requiredOperation",

    d."cycleDetected",

    COALESCE(
        required."executionAuthorized",
        FALSE
    ) AS "dependencyAuthorized",

    COALESCE(
        required."status",
        'DEPENDENCY_NOT_FOUND'
    ) AS "dependencyStatus",

    CASE

        WHEN d."cycleDetected"

            THEN 'INVALID_DEPENDENCY_CYCLE'

        WHEN required."operation" IS NULL

            THEN 'DEPENDENCY_NOT_FOUND'

        WHEN required."executionAuthorized"
             IS DISTINCT FROM TRUE

            THEN 'DEPENDENCY_DISABLED'

        ELSE 'DEPENDENCY_READY'

    END::TEXT AS "evidenceStatus"

FROM "HrPayrollTransitiveActivationDependency" d

LEFT JOIN "HrPayrollActivationRegister" required

    ON required."operation"=
       d."requiredOperation";


-- Every existing database financial-write trigger
-- continues to call this authoritative function.

CREATE OR REPLACE FUNCTION
r13d8a_assert_operation_enabled(

    requested_operation TEXT

)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF NOT EXISTS (

        SELECT 1

        FROM "HrPayrollFinancialReleaseRegister" r

        WHERE r."operation"=requested_operation

        AND r."executionAuthorized"=TRUE

        AND r."disabledDependencyCount"=0

        AND r."releaseStatus"='ACTIVATION_READY'

    ) THEN

        RAISE EXCEPTION
            'Financial operation or transitive dependency disabled: %',
            requested_operation;

    END IF;

END;
$$;

COMMIT;
