BEGIN;

CREATE TABLE "HrPayrollFundingProposal" (
    "id" UUID PRIMARY KEY,
    "eventType" TEXT NOT NULL,
    "sourceId" UUID NOT NULL,
    "version" INTEGER NOT NULL CHECK ("version">0),
    "locationId" UUID NOT NULL,
    "fundingMethod" TEXT NOT NULL,
    "fundingAccountCode" VARCHAR(32) NOT NULL,
    "amountPaisa" BIGINT NOT NULL CHECK ("amountPaisa">0),
    "currency" TEXT NOT NULL DEFAULT 'PKR',
    "fundingReference" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "fundedAt" TIMESTAMP(3) NOT NULL,
    "proposedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK ("currency"='PKR'),

    CHECK ("eventType" IN (
        'PAYROLL_SALARY_PAYMENT',
        'PAYROLL_CREDIT_DISBURSEMENT',
        'PAYROLL_STATUTORY_REMITTANCE',
        'PAYROLL_SETTLEMENT_PAYMENT'
    )),

    CHECK ("fundingMethod" IN ('BANK','CASH')),

    CHECK (
        "fundingAccountCode" ~ '^[A-Za-z0-9_-]{2,32}$'
    ),

    CHECK (
        length(btrim("fundingReference"))
        BETWEEN 3 AND 200
    ),

    CHECK (
        length(btrim("evidence"))
        BETWEEN 10 AND 2000
    ),

    FOREIGN KEY ("locationId")
        REFERENCES "Location"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE,

    FOREIGN KEY ("proposedById")
        REFERENCES "User"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX
    "HrPayrollFundingProposal_eventType_sourceId_version_key"
ON "HrPayrollFundingProposal"
    ("eventType","sourceId","version");

CREATE INDEX
    "HrPayrollFundingProposal_locationId_createdAt_idx"
ON "HrPayrollFundingProposal"
    ("locationId","createdAt");

CREATE TABLE "HrPayrollFundingDecision" (
    "id" UUID PRIMARY KEY,
    "proposalId" UUID NOT NULL,
    "allocationId" UUID,
    "decision" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "decidedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CHECK ("decision" IN ('APPROVED','REJECTED')),

    CHECK (
        ("decision"='APPROVED' AND "allocationId" IS NOT NULL)
        OR
        ("decision"='REJECTED' AND "allocationId" IS NULL)
    ),

    CHECK (
        length(btrim("reason")) BETWEEN 5 AND 2000
    ),

    FOREIGN KEY ("proposalId")
        REFERENCES "HrPayrollFundingProposal"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE,

    FOREIGN KEY ("allocationId")
        REFERENCES "HrPayrollFundingAllocation"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE,

    FOREIGN KEY ("decidedById")
        REFERENCES "User"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX
    "HrPayrollFundingDecision_proposalId_key"
ON "HrPayrollFundingDecision" ("proposalId");

CREATE UNIQUE INDEX
    "HrPayrollFundingDecision_allocationId_key"
ON "HrPayrollFundingDecision" ("allocationId");

CREATE FUNCTION r13d4f_validate_proposal()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    previous_version INTEGER;
    source_amount BIGINT;
    source_currency TEXT;
    source_at TIMESTAMP(3);
    source_method TEXT;
BEGIN

    CASE NEW."eventType"

        WHEN 'PAYROLL_SALARY_PAYMENT' THEN

            SELECT "amountPaisa","currency","paidAt","method"
            INTO source_amount,source_currency,source_at,source_method
            FROM "HrPayrollSalaryPayment"
            WHERE "id"=NEW."sourceId";

        WHEN 'PAYROLL_CREDIT_DISBURSEMENT' THEN

            SELECT "amountPaisa","currency","disbursedAt","method"
            INTO source_amount,source_currency,source_at,source_method
            FROM "HrPayrollCreditDisbursement"
            WHERE "id"=NEW."sourceId";

        WHEN 'PAYROLL_STATUTORY_REMITTANCE' THEN

            SELECT "amountPaisa","currency","remittedAt"
            INTO source_amount,source_currency,source_at
            FROM "HrPayrollStatutoryRemittance"
            WHERE "id"=NEW."sourceId";

        WHEN 'PAYROLL_SETTLEMENT_PAYMENT' THEN

            SELECT "amountPaisa","currency","paidAt"
            INTO source_amount,source_currency,source_at
            FROM "HrPayrollSettlementPayment"
            WHERE "id"=NEW."sourceId";

        ELSE

            RAISE EXCEPTION 'Unsupported payroll funding source';

    END CASE;

    IF source_amount IS NULL THEN
        RAISE EXCEPTION 'Payroll funding source not found';
    END IF;

    IF NEW."amountPaisa" IS DISTINCT FROM source_amount
       OR NEW."currency" IS DISTINCT FROM source_currency
       OR NEW."fundedAt" IS DISTINCT FROM source_at
       OR NEW."fundedAt">CURRENT_TIMESTAMP
    THEN
        RAISE EXCEPTION 'Payroll funding evidence mismatch';
    END IF;

    IF source_method IS NOT NULL AND NOT (
        (source_method='BANK_TRANSFER' AND NEW."fundingMethod"='BANK')
        OR
        (source_method='CASH' AND NEW."fundingMethod"='CASH')
    ) THEN
        RAISE EXCEPTION 'Payroll funding method mismatch';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "R13PayrollFundingRegister" f
        WHERE f."eventType"=NEW."eventType"
        AND f."sourceId"=NEW."sourceId"
    ) THEN
        RAISE EXCEPTION 'Funding already allocated';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "HrPayrollFundingProposal" p
        LEFT JOIN "HrPayrollFundingDecision" d
            ON d."proposalId"=p."id"
        WHERE p."eventType"=NEW."eventType"
        AND p."sourceId"=NEW."sourceId"
        AND (
            d."id" IS NULL
            OR d."decision"='APPROVED'
        )
    ) THEN
        RAISE EXCEPTION 'Existing pending or approved funding proposal';
    END IF;

    SELECT COALESCE(MAX("version"),0)
    INTO previous_version
    FROM "HrPayrollFundingProposal"
    WHERE "eventType"=NEW."eventType"
    AND "sourceId"=NEW."sourceId";

    IF NEW."version"<>previous_version+1 THEN
        RAISE EXCEPTION 'Invalid funding proposal version';
    END IF;

    RETURN NEW;

END;
$$;

CREATE FUNCTION r13d4f_validate_decision()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    proposal RECORD;
    allocation RECORD;
BEGIN

    SELECT *
    INTO proposal
    FROM "HrPayrollFundingProposal"
    WHERE "id"=NEW."proposalId";

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Funding proposal not found';
    END IF;

    IF NEW."decidedById"=proposal."proposedById" THEN
        RAISE EXCEPTION 'Independent funding decision required';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "HrPayrollFundingProposal" p
        WHERE p."eventType"=proposal."eventType"
        AND p."sourceId"=proposal."sourceId"
        AND p."version">proposal."version"
    ) THEN
        RAISE EXCEPTION 'Superseded funding proposal';
    END IF;

    IF NEW."decision"='APPROVED' THEN

        SELECT *
        INTO allocation
        FROM "HrPayrollFundingAllocation"
        WHERE "id"=NEW."allocationId";

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Verified funding allocation required';
        END IF;

        IF COALESCE(
            allocation."salaryPaymentId",
            allocation."creditDisbursementId",
            allocation."statutoryRemittanceId",
            allocation."settlementPaymentId"
        ) IS DISTINCT FROM proposal."sourceId"
        OR allocation."locationId"
            IS DISTINCT FROM proposal."locationId"
        OR allocation."amountPaisa"
            IS DISTINCT FROM proposal."amountPaisa"
        OR allocation."currency"
            IS DISTINCT FROM proposal."currency"
        OR allocation."fundingMethod"
            IS DISTINCT FROM proposal."fundingMethod"
        OR allocation."fundingAccountCode"
            IS DISTINCT FROM proposal."fundingAccountCode"
        OR allocation."fundingReference"
            IS DISTINCT FROM proposal."fundingReference"
        OR allocation."evidence"
            IS DISTINCT FROM proposal."evidence"
        OR allocation."fundedAt"
            IS DISTINCT FROM proposal."fundedAt"
        OR allocation."recordedById"
            IS DISTINCT FROM proposal."proposedById"
        OR allocation."verifiedById"
            IS DISTINCT FROM NEW."decidedById"
        THEN
            RAISE EXCEPTION 'Funding allocation decision mismatch';
        END IF;

        IF NOT (
            (proposal."eventType"='PAYROLL_SALARY_PAYMENT'
             AND allocation."salaryPaymentId"=proposal."sourceId")
            OR
            (proposal."eventType"='PAYROLL_CREDIT_DISBURSEMENT'
             AND allocation."creditDisbursementId"=proposal."sourceId")
            OR
            (proposal."eventType"='PAYROLL_STATUTORY_REMITTANCE'
             AND allocation."statutoryRemittanceId"=proposal."sourceId")
            OR
            (proposal."eventType"='PAYROLL_SETTLEMENT_PAYMENT'
             AND allocation."settlementPaymentId"=proposal."sourceId")
        ) IS TRUE THEN
            RAISE EXCEPTION 'Funding event classification mismatch';
        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13d4f_proposal_serialize
BEFORE INSERT ON "HrPayrollFundingProposal"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13d4f_proposal_guard
BEFORE INSERT ON "HrPayrollFundingProposal"
FOR EACH ROW
EXECUTE FUNCTION r13d4f_validate_proposal();

CREATE TRIGGER r13d4f_proposal_immutable
BEFORE UPDATE OR DELETE ON "HrPayrollFundingProposal"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

CREATE TRIGGER a_r13d4f_decision_serialize
BEFORE INSERT ON "HrPayrollFundingDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13d4f_decision_guard
BEFORE INSERT ON "HrPayrollFundingDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d4f_validate_decision();

CREATE TRIGGER r13d4f_decision_immutable
BEFORE UPDATE OR DELETE ON "HrPayrollFundingDecision"
FOR EACH ROW
EXECUTE FUNCTION r13d_immutable_financial_history();

COMMIT;
