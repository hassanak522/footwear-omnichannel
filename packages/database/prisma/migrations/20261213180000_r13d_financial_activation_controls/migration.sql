BEGIN;

CREATE TABLE "HrPayrollActivationRequest" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "operation" TEXT NOT NULL,

    "action" TEXT NOT NULL,

    "reason" TEXT NOT NULL,

    "evidenceReference" TEXT NOT NULL,

    "requestedById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("operation" IN (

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

    )),

    CHECK ("action" IN ('ENABLE','SUSPEND')),

    CHECK (
        length(trim("reason")) BETWEEN 10 AND 2000
    ),

    CHECK (
        length(trim("evidenceReference"))
        BETWEEN 5 AND 500
    )

);


CREATE TABLE "HrPayrollActivationDecision" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "requestId" UUID NOT NULL UNIQUE
        REFERENCES "HrPayrollActivationRequest"("id")
        ON DELETE RESTRICT,

    "decision" TEXT NOT NULL,

    "reason" TEXT NOT NULL,

    "decidedById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("decision" IN ('APPROVED','REJECTED')),

    CHECK (
        length(trim("reason")) BETWEEN 10 AND 2000
    )

);


CREATE TABLE "HrPayrollEmergencySuspension" (

    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    "operation" TEXT NOT NULL,

    "reason" TEXT NOT NULL,

    "suspendedById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("operation" IN (

        'ALL',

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

    )),

    CHECK (
        length(trim("reason")) BETWEEN 10 AND 2000
    )

);


CREATE INDEX "HrPayrollActivationRequest_operation_idx"

ON "HrPayrollActivationRequest"(
    "operation","createdAt"
);


CREATE INDEX "HrPayrollEmergencySuspension_operation_idx"

ON "HrPayrollEmergencySuspension"(
    "operation","createdAt"
);


CREATE FUNCTION r13d8a_validate_activation_request()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollActivationRequest" r

        LEFT JOIN "HrPayrollActivationDecision" d

            ON d."requestId"=r."id"

        WHERE r."operation"=NEW."operation"

        AND d."id" IS NULL

    ) THEN

        RAISE EXCEPTION
            'An activation request is already pending';

    END IF;

    RETURN NEW;

END;
$$;


CREATE FUNCTION r13d8a_validate_activation_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    request RECORD;

BEGIN

    SELECT r.*

    INTO STRICT request

    FROM "HrPayrollActivationRequest" r

    WHERE r."id"=NEW."requestId";

    IF request."requestedById"=NEW."decidedById"

    THEN

        RAISE EXCEPTION
            'Independent activation decision required';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollActivationRequest" r

        WHERE r."operation"=request."operation"

        AND r."createdAt">request."createdAt"

    ) THEN

        RAISE EXCEPTION
            'Activation request has been superseded';

    END IF;

    IF request."action"='ENABLE'

       AND NEW."decision"='APPROVED'

       AND EXISTS (

           SELECT 1

           FROM "HrPayrollEmergencySuspension" s

           WHERE s."operation" IN (
               'ALL',request."operation"
           )

           AND s."createdAt">=request."createdAt"

       )

    THEN

        RAISE EXCEPTION
            'New activation request required after suspension';

    END IF;

    -- Release certification is not complete.
    -- Enabling financial operations remains prohibited.

    IF request."action"='ENABLE'

       AND NEW."decision"='APPROVED'

    THEN

        RAISE EXCEPTION
            'Financial release certification required';

    END IF;

    RETURN NEW;

END;
$$;


CREATE TRIGGER a_r13d8a_serialize_request

BEFORE INSERT

ON "HrPayrollActivationRequest"

FOR EACH ROW

EXECUTE FUNCTION r13d_serialize_payroll_execution();


CREATE TRIGGER a_r13d8a_serialize_decision

BEFORE INSERT

ON "HrPayrollActivationDecision"

FOR EACH ROW

EXECUTE FUNCTION r13d_serialize_payroll_execution();


CREATE TRIGGER a_r13d8a_serialize_suspension

BEFORE INSERT

ON "HrPayrollEmergencySuspension"

FOR EACH ROW

EXECUTE FUNCTION r13d_serialize_payroll_execution();


CREATE TRIGGER b_r13d8a_validate_request

BEFORE INSERT

ON "HrPayrollActivationRequest"

FOR EACH ROW

EXECUTE FUNCTION r13d8a_validate_activation_request();


CREATE TRIGGER b_r13d8a_validate_decision

BEFORE INSERT

ON "HrPayrollActivationDecision"

FOR EACH ROW

EXECUTE FUNCTION r13d8a_validate_activation_decision();


CREATE TRIGGER r13d8a_immutable_request

BEFORE UPDATE OR DELETE

ON "HrPayrollActivationRequest"

FOR EACH ROW

EXECUTE FUNCTION r13d_immutable_financial_history();


CREATE TRIGGER r13d8a_immutable_decision

BEFORE UPDATE OR DELETE

ON "HrPayrollActivationDecision"

FOR EACH ROW

EXECUTE FUNCTION r13d_immutable_financial_history();


CREATE TRIGGER r13d8a_immutable_suspension

BEFORE UPDATE OR DELETE

ON "HrPayrollEmergencySuspension"

FOR EACH ROW

EXECUTE FUNCTION r13d_immutable_financial_history();


CREATE VIEW "HrPayrollActivationRegister" AS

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

            THEN 'RELEASE_CERTIFICATION_REQUIRED'

        WHEN r."id" IS NOT NULL

             AND d."id" IS NULL

            THEN 'PENDING_REVIEW'

        ELSE 'DISABLED'

    END::TEXT AS "status",

    FALSE AS "executionAuthorized"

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


CREATE FUNCTION r13d8a_assert_operation_enabled(
    requested_operation TEXT
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN

    IF NOT EXISTS (

        SELECT 1

        FROM "HrPayrollActivationRegister" r

        WHERE r."operation"=requested_operation

        AND r."executionAuthorized"=TRUE

    ) THEN

        RAISE EXCEPTION
            'Payroll financial operation disabled: %',
            requested_operation;

    END IF;

END;
$$;

COMMIT;
