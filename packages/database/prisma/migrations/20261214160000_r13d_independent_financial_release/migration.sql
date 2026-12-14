BEGIN;

CREATE TABLE "HrPayrollReleaseCertification" (

    "requestId" UUID PRIMARY KEY
        REFERENCES "HrPayrollActivationRequest"(id)
        ON DELETE RESTRICT,

    "reviewedById" UUID NOT NULL
        REFERENCES "User"(id)
        ON DELETE RESTRICT,

    "evidenceReference" TEXT NOT NULL,

    "assessment" TEXT NOT NULL,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT (clock_timestamp() AT TIME ZONE 'UTC'),

    CHECK (
        length(trim("evidenceReference"))
        BETWEEN 5 AND 500
    ),

    CHECK (
        length(trim("assessment"))
        BETWEEN 20 AND 2000
    )

);


CREATE FUNCTION r13dc4_assert_release_dependencies(
    requested_operation TEXT
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF NOT EXISTS (

        SELECT 1
        FROM "HrPayrollActivationRegister"
        WHERE operation=requested_operation

    ) THEN

        RAISE EXCEPTION
            'Unknown financial operation';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollTransitiveActivationDependency" d

        LEFT JOIN "HrPayrollActivationRegister" r

          ON r.operation=d."requiredOperation"

        WHERE d.operation=requested_operation

          AND (

              d."cycleDetected"

              OR r."executionAuthorized"
                 IS DISTINCT FROM TRUE

          )

    ) THEN

        RAISE EXCEPTION
            'Required financial dependencies are disabled';

    END IF;

END;
$$;


CREATE FUNCTION r13dc4_validate_release_certification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    request_record RECORD;

BEGIN

    SELECT *

    INTO STRICT request_record

    FROM "HrPayrollActivationRequest"

    WHERE id=NEW."requestId"

    FOR UPDATE;

    IF request_record.action<>'ENABLE'

       OR request_record."requestedById"=
          NEW."reviewedById"

       OR request_record."evidenceReference"
          IS DISTINCT FROM NEW."evidenceReference"

    THEN

        RAISE EXCEPTION
            'Independent release certification mismatch';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollActivationDecision"

        WHERE "requestId"=NEW."requestId"

    ) THEN

        RAISE EXCEPTION
            'Activation request already decided';

    END IF;

    IF NEW."createdAt"<request_record."createdAt"

       OR NEW."createdAt">
          (clock_timestamp() AT TIME ZONE 'UTC')

    THEN

        RAISE EXCEPTION
            'Invalid release certification chronology';

    END IF;

    RETURN NEW;

END;
$$;


CREATE TRIGGER a_r13dc4_release_serialize

BEFORE INSERT

ON "HrPayrollReleaseCertification"

FOR EACH ROW EXECUTE FUNCTION

r13d_serialize_payroll_execution();


CREATE TRIGGER b_r13dc4_release_validate

BEFORE INSERT

ON "HrPayrollReleaseCertification"

FOR EACH ROW EXECUTE FUNCTION

r13dc4_validate_release_certification();


CREATE TRIGGER r13dc4_release_immutable

BEFORE UPDATE OR DELETE

ON "HrPayrollReleaseCertification"

FOR EACH ROW EXECUTE FUNCTION

r13d_immutable_financial_history();


CREATE OR REPLACE FUNCTION
r13d8a_validate_activation_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    request RECORD;

BEGIN

    SELECT *

    INTO STRICT request

    FROM "HrPayrollActivationRequest"

    WHERE id=NEW."requestId"

    FOR UPDATE;

    IF request."requestedById"=NEW."decidedById"

    THEN

        RAISE EXCEPTION
            'Independent activation decision required';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollActivationRequest" r

        WHERE r.operation=request.operation

          AND r.id<>request.id

          AND r."createdAt">=request."createdAt"

    ) THEN

        RAISE EXCEPTION
            'Activation request superseded';

    END IF;

    IF request.action='ENABLE'

       AND NEW.decision='APPROVED'

    THEN

        IF EXISTS (

            SELECT 1

            FROM "HrPayrollEmergencySuspension" s

            WHERE s.operation IN (
                'ALL',request.operation
            )

              AND s."createdAt">=request."createdAt"

        ) THEN

            RAISE EXCEPTION
                'New activation request required after suspension';

        END IF;

        IF NOT EXISTS (

            SELECT 1

            FROM "HrPayrollReleaseCertification" c

            WHERE c."requestId"=request.id

              AND c."reviewedById"=NEW."decidedById"

              AND c."evidenceReference"=
                  request."evidenceReference"

        ) THEN

            RAISE EXCEPTION
                'Independent release certification required';

        END IF;

        PERFORM r13dc4_assert_release_dependencies(
            request.operation
        );

    END IF;

    RETURN NEW;

END;
$$;

CREATE OR REPLACE VIEW "HrPayrollActivationRegister" AS

WITH operations AS (

    SELECT unnest(ARRAY[

        'PAYROLL_AUTHORIZATION',

        'SALARY_PAYMENT',

        'CREDIT_DISBURSEMENT',

        'CREDIT_RECOVERY',

        'STATUTORY_RECOGNITION',

        'STATUTORY_REMITTANCE',

        'SETTLEMENT_APPROVAL',

        'SETTLEMENT_PAYMENT',

        'SETTLEMENT_RECEIVABLE_COLLECTION',

        'FUNDING_VERIFICATION',

        'ACCOUNTING_POSTING'

    ]::TEXT[]) AS operation

)

SELECT

    o.operation AS "operation",

    r."id" AS "latestRequestId",

    r."action" AS "requestedAction",

    r."requestedById",

    r."createdAt" AS "requestedAt",

    d."id" AS "latestDecisionId",

    d."decision",

    d."decidedById",

    d."createdAt" AS "decidedAt",

    s."id" AS "latestSuspensionId",

    s."createdAt" AS "suspendedAt",

    CASE

        WHEN s."id" IS NOT NULL

             AND (

                 approved."decidedAt" IS NULL

                 OR s."createdAt">=
                    approved."decidedAt"

             )

            THEN 'EMERGENCY_SUSPENDED'

        WHEN approved."action"='SUSPEND'

            THEN 'SUSPENDED'

        WHEN approved."action"='ENABLE'

            THEN 'ENABLED'

        WHEN r."id" IS NOT NULL

             AND d."id" IS NULL

            THEN 'PENDING_REVIEW'

        ELSE 'DISABLED'

    END::TEXT AS "status",

    COALESCE(

        approved."action"='ENABLE'

        AND (

            s."id" IS NULL

            OR s."createdAt"<approved."decidedAt"

        ),

        FALSE

    ) AS "executionAuthorized"

FROM operations o

LEFT JOIN LATERAL (

    SELECT x.*

    FROM "HrPayrollActivationRequest" x

    WHERE x."operation"=o.operation

    ORDER BY x."createdAt" DESC,x."id" DESC

    LIMIT 1

) r ON TRUE

LEFT JOIN "HrPayrollActivationDecision" d

    ON d."requestId"=r."id"

LEFT JOIN LATERAL (

    SELECT

        x."action",

        y."createdAt" AS "decidedAt"

    FROM "HrPayrollActivationRequest" x

    JOIN "HrPayrollActivationDecision" y

        ON y."requestId"=x."id"

    WHERE x."operation"=o.operation

    AND y."decision"='APPROVED'

    AND (

        x.action='SUSPEND'

        OR EXISTS (

            SELECT 1

            FROM "HrPayrollReleaseCertification" c

            WHERE c."requestId"=x.id

              AND c."reviewedById"=y."decidedById"

              AND c."evidenceReference"=
                  x."evidenceReference"

        )

    )

    ORDER BY y."createdAt" DESC,y."id" DESC

    LIMIT 1

) approved ON TRUE

LEFT JOIN LATERAL (

    SELECT x.*

    FROM "HrPayrollEmergencySuspension" x

    WHERE x."operation" IN ('ALL',o.operation)

    ORDER BY x."createdAt" DESC,x."id" DESC

    LIMIT 1

) s ON TRUE;

COMMIT;
