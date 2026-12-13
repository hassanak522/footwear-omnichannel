BEGIN;

CREATE TABLE "HrPayrollFundingAllocation" (
    "id" UUID NOT NULL,

    "salaryPaymentId" UUID,
    "creditDisbursementId" UUID,
    "statutoryRemittanceId" UUID,
    "settlementPaymentId" UUID,

    "locationId" UUID NOT NULL,
    "fundingMethod" TEXT NOT NULL,
    "fundingAccountCode" VARCHAR(32) NOT NULL,

    "amountPaisa" BIGINT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PKR',

    "fundingReference" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,

    "recordedById" UUID NOT NULL,
    "verifiedById" UUID NOT NULL,

    "fundedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrPayrollFundingAllocation_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "r13d4e_funding_single_source"
        CHECK (
            num_nonnulls(
                "salaryPaymentId",
                "creditDisbursementId",
                "statutoryRemittanceId",
                "settlementPaymentId"
            )=1
        ),

    CONSTRAINT "r13d4e_funding_positive_amount"
        CHECK ("amountPaisa">0),

    CONSTRAINT "r13d4e_funding_currency"
        CHECK ("currency"='PKR'),

    CONSTRAINT "r13d4e_funding_method"
        CHECK ("fundingMethod" IN ('BANK','CASH')),

    CONSTRAINT "r13d4e_funding_account"
        CHECK (
            "fundingAccountCode" ~ '^[A-Za-z0-9_-]{2,32}$'
        ),

    CONSTRAINT "r13d4e_funding_reference"
        CHECK (
            length(btrim("fundingReference"))
            BETWEEN 3 AND 200
        ),

    CONSTRAINT "r13d4e_funding_evidence"
        CHECK (
            length(btrim("evidence"))
            BETWEEN 10 AND 2000
        ),

    CONSTRAINT "r13d4e_funding_independent_actor"
        CHECK ("recordedById"<>"verifiedById")
);

CREATE UNIQUE INDEX
    "HrPayrollFundingAllocation_salaryPaymentId_key"
ON "HrPayrollFundingAllocation" ("salaryPaymentId");

CREATE UNIQUE INDEX
    "HrPayrollFundingAllocation_creditDisbursementId_key"
ON "HrPayrollFundingAllocation" ("creditDisbursementId");

CREATE UNIQUE INDEX
    "HrPayrollFundingAllocation_statutoryRemittanceId_key"
ON "HrPayrollFundingAllocation" ("statutoryRemittanceId");

CREATE UNIQUE INDEX
    "HrPayrollFundingAllocation_settlementPaymentId_key"
ON "HrPayrollFundingAllocation" ("settlementPaymentId");

CREATE INDEX
    "HrPayrollFundingAllocation_locationId_fundedAt_idx"
ON "HrPayrollFundingAllocation" ("locationId","fundedAt");

CREATE INDEX
    "HrPayrollFundingAllocation_fundingMethod_fundedAt_idx"
ON "HrPayrollFundingAllocation" ("fundingMethod","fundedAt");

ALTER TABLE "HrPayrollFundingAllocation"
ADD CONSTRAINT "HrPayrollFundingAllocation_salaryPaymentId_fkey"
FOREIGN KEY ("salaryPaymentId")
REFERENCES "HrPayrollSalaryPayment"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HrPayrollFundingAllocation"
ADD CONSTRAINT "HrPayrollFundingAllocation_creditDisbursementId_fkey"
FOREIGN KEY ("creditDisbursementId")
REFERENCES "HrPayrollCreditDisbursement"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HrPayrollFundingAllocation"
ADD CONSTRAINT "HrPayrollFundingAllocation_statutoryRemittanceId_fkey"
FOREIGN KEY ("statutoryRemittanceId")
REFERENCES "HrPayrollStatutoryRemittance"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HrPayrollFundingAllocation"
ADD CONSTRAINT "HrPayrollFundingAllocation_settlementPaymentId_fkey"
FOREIGN KEY ("settlementPaymentId")
REFERENCES "HrPayrollSettlementPayment"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HrPayrollFundingAllocation"
ADD CONSTRAINT "HrPayrollFundingAllocation_locationId_fkey"
FOREIGN KEY ("locationId")
REFERENCES "Location"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HrPayrollFundingAllocation"
ADD CONSTRAINT "HrPayrollFundingAllocation_recordedById_fkey"
FOREIGN KEY ("recordedById")
REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HrPayrollFundingAllocation"
ADD CONSTRAINT "HrPayrollFundingAllocation_verifiedById_fkey"
FOREIGN KEY ("verifiedById")
REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION r13d4e_validate_funding()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    source_amount BIGINT;
    source_currency TEXT;
    source_actor UUID;
    source_at TIMESTAMP(3);
    source_method TEXT;
BEGIN

    IF NEW."salaryPaymentId" IS NOT NULL THEN

        SELECT
            "amountPaisa",
            "currency",
            "executedById",
            "paidAt",
            "method"
        INTO
            source_amount,
            source_currency,
            source_actor,
            source_at,
            source_method
        FROM "HrPayrollSalaryPayment"
        WHERE "id"=NEW."salaryPaymentId";

    ELSIF NEW."creditDisbursementId" IS NOT NULL THEN

        SELECT
            "amountPaisa",
            "currency",
            "executedById",
            "disbursedAt",
            "method"
        INTO
            source_amount,
            source_currency,
            source_actor,
            source_at,
            source_method
        FROM "HrPayrollCreditDisbursement"
        WHERE "id"=NEW."creditDisbursementId";

    ELSIF NEW."statutoryRemittanceId" IS NOT NULL THEN

        SELECT
            "amountPaisa",
            "currency",
            "remittedById",
            "remittedAt"
        INTO
            source_amount,
            source_currency,
            source_actor,
            source_at
        FROM "HrPayrollStatutoryRemittance"
        WHERE "id"=NEW."statutoryRemittanceId";

    ELSIF NEW."settlementPaymentId" IS NOT NULL THEN

        SELECT
            "amountPaisa",
            "currency",
            "paidById",
            "paidAt"
        INTO
            source_amount,
            source_currency,
            source_actor,
            source_at
        FROM "HrPayrollSettlementPayment"
        WHERE "id"=NEW."settlementPaymentId";

    ELSE

        RAISE EXCEPTION
            'Payroll funding source is required';

    END IF;

    IF source_amount IS NULL THEN

        RAISE EXCEPTION
            'Payroll funding source not found';

    END IF;

    IF NEW."amountPaisa"
        IS DISTINCT FROM source_amount
    THEN

        RAISE EXCEPTION
            'Payroll funding amount mismatch';

    END IF;

    IF NEW."currency"
        IS DISTINCT FROM source_currency
    THEN

        RAISE EXCEPTION
            'Payroll funding currency mismatch';

    END IF;

    IF NEW."verifiedById"=source_actor
       OR NEW."verifiedById"=NEW."recordedById"
    THEN

        RAISE EXCEPTION
            'Independent funding verifier required';

    END IF;

    IF NEW."fundedAt" IS DISTINCT FROM source_at
       OR NEW."fundedAt">CURRENT_TIMESTAMP
    THEN

        RAISE EXCEPTION
            'Payroll funding timestamp mismatch';

    END IF;

    IF source_method='BANK_TRANSFER'
       AND NEW."fundingMethod"<>'BANK'
    THEN

        RAISE EXCEPTION
            'Bank funding classification mismatch';

    END IF;

    IF source_method='CASH'
       AND NEW."fundingMethod"<>'CASH'
    THEN

        RAISE EXCEPTION
            'Cash funding classification mismatch';

    END IF;

    IF source_method IS NOT NULL
       AND source_method NOT IN (
           'BANK_TRANSFER',
           'CASH'
       )
    THEN

        RAISE EXCEPTION
            'Unsupported payroll funding method';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13d4e_serialize
BEFORE INSERT ON "HrPayrollFundingAllocation"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13d4e_funding_guard
BEFORE INSERT ON "HrPayrollFundingAllocation"
FOR EACH ROW
EXECUTE FUNCTION r13d4e_validate_funding();

CREATE TRIGGER r13d4e_funding_immutable
BEFORE UPDATE OR DELETE
ON "HrPayrollFundingAllocation"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE FUNCTION r13d4e_block_funding_activation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN

    RAISE EXCEPTION
        'Payroll funding execution is not activated';

END;
$$;

CREATE TRIGGER z_r13d4e_funding_activation_block
BEFORE INSERT ON "HrPayrollFundingAllocation"
FOR EACH ROW
EXECUTE FUNCTION r13d4e_block_funding_activation();

CREATE VIEW "R13PayrollFundingRegister" AS

SELECT
    f."id" AS "fundingAllocationId",

    CASE
        WHEN f."salaryPaymentId" IS NOT NULL
            THEN 'PAYROLL_SALARY_PAYMENT'
        WHEN f."creditDisbursementId" IS NOT NULL
            THEN 'PAYROLL_CREDIT_DISBURSEMENT'
        WHEN f."statutoryRemittanceId" IS NOT NULL
            THEN 'PAYROLL_STATUTORY_REMITTANCE'
        WHEN f."settlementPaymentId" IS NOT NULL
            THEN 'PAYROLL_SETTLEMENT_PAYMENT'
    END AS "eventType",

    COALESCE(
        f."salaryPaymentId",
        f."creditDisbursementId",
        f."statutoryRemittanceId",
        f."settlementPaymentId"
    ) AS "sourceId",

    f."locationId",
    f."fundingMethod",
    f."fundingAccountCode",
    f."amountPaisa",
    f."currency",
    f."fundingReference",
    f."recordedById",
    f."verifiedById",
    f."fundedAt",
    f."createdAt",

    FALSE AS "postingAuthorized"

FROM "HrPayrollFundingAllocation" f;

COMMIT;
