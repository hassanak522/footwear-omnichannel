BEGIN;

CREATE TABLE "HrPayrollPaymentEvidenceReview" (

    id UUID PRIMARY KEY,

    "fundingAllocationId" UUID NOT NULL
        REFERENCES "HrPayrollFundingAllocation"(id)
        ON DELETE RESTRICT,

    "consumptionId" UUID NOT NULL
        REFERENCES "HrPayrollFundingInstructionConsumption"(id)
        ON DELETE RESTRICT,

    version INTEGER NOT NULL
        CHECK (version>0),

    decision TEXT NOT NULL
        CHECK (decision IN ('VERIFIED','REJECTED')),

    "amountPaisa" BIGINT NOT NULL
        CHECK ("amountPaisa">0),

    currency TEXT NOT NULL
        CHECK (currency='PKR'),

    "fundingReference" TEXT NOT NULL,

    "externalEvidenceReference" TEXT NOT NULL
        CHECK (
            length(btrim("externalEvidenceReference"))
            BETWEEN 3 AND 500
        ),

    assessment TEXT NOT NULL
        CHECK (
            length(btrim(assessment))
            BETWEEN 20 AND 4000
        ),

    "reviewedById" UUID NOT NULL
        REFERENCES "User"(id)
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),

    UNIQUE ("fundingAllocationId",version)

);

CREATE UNIQUE INDEX
    "HrPayrollPaymentEvidenceReview_verified_unique"

ON "HrPayrollPaymentEvidenceReview" (
    "fundingAllocationId"
)

WHERE decision='VERIFIED';

CREATE FUNCTION r13dc25a_validate_payment_evidence()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $$
DECLARE

    funding RECORD;

    next_version INTEGER;

BEGIN

    SELECT

        a.id AS allocation_id,

        a."amountPaisa",

        a.currency,

        a."fundingReference",

        a."recordedById",

        a."verifiedById",

        a."createdAt" AS allocation_created_at,

        c."executedById",

        c."createdAt" AS consumed_at,

        i."requestedById",

        i."executorId",

        d."decidedById"

    INTO funding

    FROM "HrPayrollFundingInstructionConsumption" c

    JOIN "HrPayrollFundingInstruction" i
      ON i.id=c."instructionId"

    JOIN "HrPayrollFundingInstructionDecision" d
      ON d."instructionId"=i.id
     AND d.decision='APPROVED'

    JOIN "HrPayrollFundingProposal" p
      ON p."eventType"=c."eventType"
     AND p."sourceId"=c."sourceId"

    JOIN "HrPayrollFundingDecision" f
      ON f."proposalId"=p.id
     AND f.decision='APPROVED'

    JOIN "HrPayrollFundingAllocation" a
      ON a.id=f."allocationId"

    WHERE c.id=NEW."consumptionId"

      AND a.id=NEW."fundingAllocationId"

      AND a."amountPaisa"=i."amountPaisa"

      AND a."locationId"=i."locationId"

      AND a.currency=i.currency

      AND a."fundingAccountCode"=
          i."fundingAccountCode"

      AND a."fundingMethod"=i."fundingMethod"

      AND lower(btrim(a."fundingReference"))=
          lower(btrim(i."fundingReference"))

      AND a."recordedById"=i."requestedById"

      AND a."verifiedById"=d."decidedById"

      AND c."executedById"=i."executorId";

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Reconciled atomic funding allocation required';

    END IF;

    IF NEW."reviewedById" IN (

        funding."recordedById",

        funding."verifiedById",

        funding."executedById",

        funding."requestedById",

        funding."executorId",

        funding."decidedById"

    ) THEN

        RAISE EXCEPTION
            'Independent post-execution reviewer required';

    END IF;

    IF NEW."amountPaisa" IS DISTINCT FROM
       funding."amountPaisa"

       OR NEW.currency IS DISTINCT FROM
          funding.currency

       OR lower(btrim(NEW."fundingReference"))
          IS DISTINCT FROM
          lower(btrim(funding."fundingReference"))

    THEN

        RAISE EXCEPTION
            'Payment evidence monetary identity mismatch';

    END IF;

    IF NEW."createdAt"<funding.allocation_created_at

       OR NEW."createdAt"<funding.consumed_at

       OR NEW."createdAt">
          (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')

    THEN

        RAISE EXCEPTION
            'Invalid post-execution evidence review date';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollPaymentEvidenceReview"

        WHERE "fundingAllocationId"=
              NEW."fundingAllocationId"

          AND decision='VERIFIED'

    ) THEN

        RAISE EXCEPTION
            'Payment evidence already verified';

    END IF;

    SELECT COALESCE(MAX(version),0)+1

    INTO next_version

    FROM "HrPayrollPaymentEvidenceReview"

    WHERE "fundingAllocationId"=
          NEW."fundingAllocationId";

    IF NEW.version<>next_version THEN

        RAISE EXCEPTION
            'Invalid payment evidence review version';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER a_r13dc25a_evidence_serialize

BEFORE INSERT
ON "HrPayrollPaymentEvidenceReview"

FOR EACH ROW

EXECUTE FUNCTION
    r13d_serialize_payroll_execution();

CREATE TRIGGER b_r13dc25a_evidence_validate

BEFORE INSERT
ON "HrPayrollPaymentEvidenceReview"

FOR EACH ROW

EXECUTE FUNCTION
    r13dc25a_validate_payment_evidence();

CREATE TRIGGER z_r13dc25a_evidence_immutable

BEFORE UPDATE OR DELETE
ON "HrPayrollPaymentEvidenceReview"

FOR EACH ROW

EXECUTE FUNCTION
    r13d_immutable_financial_history();

-- =============================================
-- Independent payment evidence register
-- =============================================

CREATE VIEW "HrPayrollPaymentEvidenceRegister" AS

SELECT

    f.*,

    r.id AS "evidenceReviewId",

    r.version AS "evidenceReviewVersion",

    r.decision AS "evidenceDecision",

    r."externalEvidenceReference",

    r.assessment AS "evidenceAssessment",

    r."reviewedById" AS "evidenceReviewedById",

    r."createdAt" AS "evidenceReviewedAt",

    CASE

        WHEN f."reconciliationStatus"<>
             'ALLOCATION_RECONCILED'

        THEN 'ALLOCATION_NOT_RECONCILED'

        WHEN r.decision='VERIFIED'

        THEN 'PAYMENT_EVIDENCE_VERIFIED'

        WHEN r.decision='REJECTED'

        THEN 'PAYMENT_EVIDENCE_REJECTED'

        ELSE 'PAYMENT_EVIDENCE_PENDING'

    END AS "paymentEvidenceStatus",

    (

        f."reconciliationStatus"=
        'ALLOCATION_RECONCILED'

        AND COALESCE(
            r.decision='VERIFIED',
            FALSE
        )

    ) AS "paymentEvidenceVerified"

FROM "HrPayrollAtomicFundingRegister" f

LEFT JOIN LATERAL (

    SELECT *

    FROM "HrPayrollPaymentEvidenceReview" r

    WHERE r."fundingAllocationId"=
          f."fundingAllocationId"

    ORDER BY r.version DESC

    LIMIT 1

) r ON TRUE;

-- =============================================
-- Extend existing verified funding accounting
-- view without changing its column contract.
-- =============================================

DO $migration$
DECLARE

    previous_definition TEXT;

BEGIN

    SELECT pg_get_viewdef(

        '"R13PayrollVerifiedFundingEvidence"'::regclass,

        TRUE

    )

    INTO previous_definition;

    IF previous_definition IS NULL THEN

        RAISE EXCEPTION
            'Existing verified funding adapter unavailable';

    END IF;

    previous_definition :=
        regexp_replace(
            previous_definition,
            ';[[:space:]]*$',
            ''
        );

    EXECUTE

        'CREATE OR REPLACE VIEW '
        || '"R13PayrollVerifiedFundingEvidence" AS '

        || 'SELECT existing.* FROM ('

        || previous_definition

        || ') existing '

        || 'WHERE EXISTS ('

        || 'SELECT 1 '

        || 'FROM "HrPayrollPaymentEvidenceRegister" r '

        || 'WHERE r."fundingAllocationId"='
        || 'existing."fundingAllocationId" '

        || 'AND r."eventType"=existing."eventType" '

        || 'AND r."sourceId"=existing."sourceId" '

        || 'AND r."locationId"=existing."locationId" '

        || 'AND r."amountPaisa"=existing."amountPaisa" '

        || 'AND r.currency=existing.currency '

        || 'AND r."fundingAccountCode"='
        || 'existing."fundingAccountCode" '

        || 'AND r."paymentEvidenceVerified"=TRUE'

        || ')';

END;
$migration$;

COMMIT;