BEGIN;

CREATE TABLE "HrPayrollFundingInstruction" (

    id UUID PRIMARY KEY,

    "eventType" TEXT NOT NULL,

    "targetId" UUID NOT NULL,

    "locationId" UUID NOT NULL
        REFERENCES "Location"(id)
        ON DELETE RESTRICT,

    "amountPaisa" BIGINT NOT NULL
        CHECK ("amountPaisa">0),

    currency TEXT NOT NULL
        CHECK (currency='PKR'),

    "fundingMethod" TEXT NOT NULL
        CHECK ("fundingMethod" IN ('BANK','CASH')),

    "fundingAccountCode" TEXT NOT NULL,

    "fundingReference" TEXT NOT NULL,

    "executorId" UUID NOT NULL
        REFERENCES "User"(id)
        ON DELETE RESTRICT,

    "requestedById" UUID NOT NULL
        REFERENCES "User"(id)
        ON DELETE RESTRICT,

    reason TEXT NOT NULL,

    "expiresAt" TIMESTAMP(3) NOT NULL,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK ("eventType" IN (

        'PAYROLL_SALARY_PAYMENT',

        'PAYROLL_CREDIT_DISBURSEMENT',

        'PAYROLL_STATUTORY_REMITTANCE',

        'PAYROLL_SETTLEMENT_PAYMENT'

    )),

    CHECK ("requestedById"<>"executorId"),

    CHECK (
        length(btrim("fundingReference"))
        BETWEEN 3 AND 200
    ),

    CHECK (
        length(btrim(reason))
        BETWEEN 10 AND 2000
    ),

    CHECK (
        "fundingAccountCode"
        ~ '^[A-Za-z0-9_.-]{2,32}$'
    ),

    CHECK ("expiresAt">"createdAt")

);

CREATE TABLE "HrPayrollFundingInstructionDecision" (

    id UUID PRIMARY KEY,

    "instructionId" UUID NOT NULL UNIQUE
        REFERENCES "HrPayrollFundingInstruction"(id)
        ON DELETE RESTRICT,

    decision TEXT NOT NULL
        CHECK (decision IN ('APPROVED','REJECTED')),

    reason TEXT NOT NULL
        CHECK (
            length(btrim(reason))
            BETWEEN 10 AND 2000
        ),

    "decidedById" UUID NOT NULL
        REFERENCES "User"(id)
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP

);

CREATE TABLE "HrPayrollFundingInstructionConsumption" (

    id UUID PRIMARY KEY,

    "instructionId" UUID NOT NULL UNIQUE
        REFERENCES "HrPayrollFundingInstruction"(id)
        ON DELETE RESTRICT,

    "eventType" TEXT NOT NULL,

    "sourceId" UUID NOT NULL,

    "executedById" UUID NOT NULL
        REFERENCES "User"(id)
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    UNIQUE ("eventType","sourceId")

);

CREATE INDEX "HrPayrollFundingInstruction_target_idx"

ON "HrPayrollFundingInstruction" (
    "eventType",
    "targetId"
);

CREATE FUNCTION r13dc24b_validate_instruction()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    target_location UUID;

    available_amount BIGINT;

    normalized_reference TEXT;

BEGIN

    normalized_reference :=
        lower(btrim(NEW."fundingReference"));

    IF NEW."expiresAt">
       NEW."createdAt"+INTERVAL '7 days'
    THEN
        RAISE EXCEPTION
            'Funding instruction validity exceeds seven days';
    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollFundingInstruction" i

        LEFT JOIN "HrPayrollFundingInstructionDecision" d
          ON d."instructionId"=i.id

        WHERE lower(btrim(i."fundingReference"))=
            normalized_reference

          AND (
              d.id IS NULL
              OR d.decision='APPROVED'
          )

    ) THEN

        RAISE EXCEPTION
            'Funding instruction reference already reserved';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollFundingAllocation"

        WHERE lower(btrim("fundingReference"))=
            normalized_reference

    ) THEN

        RAISE EXCEPTION
            'Funding reference already allocated';

    END IF;

    IF NEW."eventType"='PAYROLL_SALARY_PAYMENT'
    THEN

        SELECT
            e."locationId",
            e."netPaisa"-COALESCE((

                SELECT SUM(p."amountPaisa")

                FROM "HrPayrollSalaryPayment" p

                WHERE p."payrollEmployeeId"=e.id

            ),0)

        INTO target_location,available_amount

        FROM "HrPayrollEmployee" e

        JOIN "HrPayrollSubmission" s
          ON s."runId"=e."runId"

        JOIN "HrPayrollReview" r
          ON r."submissionId"=s.id

        JOIN "HrPayrollAuthorization" a
          ON a."reviewId"=r.id

        WHERE e.id=NEW."targetId"
          AND e.currency='PKR';

    ELSIF NEW."eventType"=
        'PAYROLL_CREDIT_DISBURSEMENT'
    THEN

        SELECT
            NEW."locationId",
            a."principalPaisa"

        INTO target_location,available_amount

        FROM "HrPayrollCreditAgreement" a

        JOIN "HrPayrollCreditDecision" d
          ON d."agreementId"=a.id

        WHERE a.id=NEW."targetId"

          AND d.decision='APPROVED'

          AND NOT EXISTS (

              SELECT 1

              FROM "HrPayrollCreditDisbursement" p

              WHERE p."agreementId"=a.id

          );

        IF available_amount IS DISTINCT FROM
           NEW."amountPaisa"
        THEN

            RAISE EXCEPTION
                'Credit instruction must fund full approved principal';

        END IF;

    ELSIF NEW."eventType"=
        'PAYROLL_STATUTORY_REMITTANCE'
    THEN

        SELECT
            e."locationId",
            l."amountPaisa"-COALESCE((

                SELECT SUM(r."amountPaisa")

                FROM "HrPayrollStatutoryRemittance" r

                WHERE r."liabilityId"=l.id

            ),0)

        INTO target_location,available_amount

        FROM "HrPayrollStatutoryLiability" l

        JOIN "HrPayrollEmployee" e
          ON e.id=l."payrollEmployeeId"

        WHERE l.id=NEW."targetId"
          AND l.currency='PKR';

    ELSIF NEW."eventType"=
        'PAYROLL_SETTLEMENT_PAYMENT'
    THEN

        SELECT
            e."locationId",
            p."netPaisa"-COALESCE((

                SELECT SUM(m."amountPaisa")

                FROM "HrPayrollSettlementPayment" m

                WHERE m."approvalId"=a.id

            ),0)

        INTO target_location,available_amount

        FROM "HrPayrollSettlementApproval" a

        JOIN "HrPayrollSettlementProposal" p
          ON p.id=a."proposalId"

        JOIN "HrPayrollSettlementAccountingEvent" e
          ON e."approvalId"=a.id

        WHERE a.id=NEW."targetId"

          AND a.decision='APPROVED'

          AND p.currency='PKR';

    END IF;

    IF target_location IS NULL

       OR target_location<>NEW."locationId"

       OR available_amount IS NULL

       OR available_amount<NEW."amountPaisa"

    THEN

        RAISE EXCEPTION
            'Funding instruction target or amount unavailable';

    END IF;

    RETURN NEW;

END;
$$;

CREATE FUNCTION r13dc24b_validate_instruction_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    instruction RECORD;

BEGIN

    SELECT *

    INTO instruction

    FROM "HrPayrollFundingInstruction"

    WHERE id=NEW."instructionId";

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Funding instruction unavailable';

    END IF;

    IF NEW."decidedById" IN (

        instruction."requestedById",

        instruction."executorId"

    ) THEN

        RAISE EXCEPTION
            'Independent funding authorizer required';

    END IF;

    IF NEW.decision='APPROVED' AND

       NEW."createdAt">=instruction."expiresAt"

    THEN

        RAISE EXCEPTION
            'Funding instruction expired';

    END IF;

    RETURN NEW;

END;
$$;

CREATE FUNCTION r13dc24b_validate_consumption()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    -- Consumption remains disabled until the
    -- atomic monetary execution contract is installed.

    RAISE EXCEPTION
        'Atomic funding instruction consumption not released';

END;
$$;

CREATE TRIGGER a_r13dc24b_instruction_serialize

BEFORE INSERT ON "HrPayrollFundingInstruction"

FOR EACH ROW

EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13dc24b_instruction_validate

BEFORE INSERT ON "HrPayrollFundingInstruction"

FOR EACH ROW

EXECUTE FUNCTION r13dc24b_validate_instruction();

CREATE TRIGGER a_r13dc24b_decision_serialize

BEFORE INSERT ON "HrPayrollFundingInstructionDecision"

FOR EACH ROW

EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13dc24b_decision_validate

BEFORE INSERT ON "HrPayrollFundingInstructionDecision"

FOR EACH ROW

EXECUTE FUNCTION
    r13dc24b_validate_instruction_decision();

CREATE TRIGGER a_r13dc24b_consumption_serialize

BEFORE INSERT ON "HrPayrollFundingInstructionConsumption"

FOR EACH ROW

EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13dc24b_consumption_validate

BEFORE INSERT ON "HrPayrollFundingInstructionConsumption"

FOR EACH ROW

EXECUTE FUNCTION r13dc24b_validate_consumption();

CREATE TRIGGER z_r13dc24b_instruction_immutable

BEFORE UPDATE OR DELETE
ON "HrPayrollFundingInstruction"

FOR EACH ROW

EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE TRIGGER z_r13dc24b_decision_immutable

BEFORE UPDATE OR DELETE
ON "HrPayrollFundingInstructionDecision"

FOR EACH ROW

EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE TRIGGER z_r13dc24b_consumption_immutable

BEFORE UPDATE OR DELETE
ON "HrPayrollFundingInstructionConsumption"

FOR EACH ROW

EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE VIEW "HrPayrollFundingInstructionRegister" AS

SELECT

    i.*,

    d.id AS "decisionId",

    d.decision,

    d."decidedById",

    d."createdAt" AS "decidedAt",

    c.id AS "consumptionId",

    c."sourceId",

    CASE

        WHEN c.id IS NOT NULL
        THEN 'CONSUMED'

        WHEN d.decision='REJECTED'
        THEN 'REJECTED'

        WHEN i."expiresAt"<=
            (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        THEN 'EXPIRED'

        WHEN d.decision='APPROVED'
        THEN 'APPROVED'

        ELSE 'PENDING'

    END AS status,

    FALSE AS "executionAuthorized"

FROM "HrPayrollFundingInstruction" i

LEFT JOIN "HrPayrollFundingInstructionDecision" d
    ON d."instructionId"=i.id

LEFT JOIN "HrPayrollFundingInstructionConsumption" c
    ON c."instructionId"=i.id;

COMMIT;