BEGIN;

CREATE TABLE "HrPayrollDocumentaryEntitlement" (

    id UUID PRIMARY KEY,

    "proposalId" UUID NOT NULL
        REFERENCES "HrPayrollSettlementProposal"(id),

    "calculationDigest" TEXT NOT NULL,

    "evidenceDigest" TEXT NOT NULL,

    category TEXT NOT NULL CHECK (

        category IN (

            'LAST_WORKING_DATE',
            'OUTSTANDING_SALARY',
            'LEAVE_ENCASHMENT',
            'GRATUITY',
            'NOTICE',
            'COMMISSION',
            'BONUS',
            'INCOME_TAX'

        )

    ),

    determination TEXT NOT NULL CHECK (

        determination IN (

            'CONFIRMED',
            'NOT_APPLICABLE'

        )

    ),

    "amountPaisa" BIGINT NOT NULL
        CHECK ("amountPaisa">=0),

    currency TEXT NOT NULL
        CHECK (currency='PKR'),

    "evidenceReference" TEXT NOT NULL
        CHECK (

            length(trim("evidenceReference"))
                BETWEEN 3 AND 500

        ),

    "authorityAssessment" TEXT NOT NULL
        CHECK (

            length(trim("authorityAssessment"))
                BETWEEN 20 AND 4000

        ),

    "entitlementAssessment" TEXT NOT NULL
        CHECK (

            length(trim("entitlementAssessment"))
                BETWEEN 20 AND 4000

        ),

    "preparedById" UUID NOT NULL
        REFERENCES "User"(id),

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT (clock_timestamp() AT TIME ZONE 'UTC'),

    CHECK (

        "calculationDigest" ~ '^[0-9a-fA-F]{64}$'

        AND

        "evidenceDigest" ~ '^[0-9a-fA-F]{64}$'

    ),

    CHECK (

        determination<>'NOT_APPLICABLE'

        OR "amountPaisa"=0

    )

);

CREATE INDEX "HrPayrollDocumentaryEntitlement_proposal_idx"

ON "HrPayrollDocumentaryEntitlement"(

    "proposalId",

    category,

    "createdAt"

);


CREATE TABLE "HrPayrollDocumentaryEntitlementDecision" (

    id UUID PRIMARY KEY,

    "entitlementId" UUID NOT NULL UNIQUE
        REFERENCES "HrPayrollDocumentaryEntitlement"(id),

    decision TEXT NOT NULL CHECK (

        decision IN ('APPROVED','REJECTED')

    ),

    "reviewAssessment" TEXT NOT NULL CHECK (

        length(trim("reviewAssessment"))
            BETWEEN 20 AND 4000

    ),

    "decidedById" UUID NOT NULL
        REFERENCES "User"(id),

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT (clock_timestamp() AT TIME ZONE 'UTC')

);


CREATE FUNCTION r13dc4_documentary_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    RAISE EXCEPTION
        'Documentary entitlement history is immutable';

END;
$$;


CREATE TRIGGER r13dc4_documentary_immutable

BEFORE UPDATE OR DELETE

ON "HrPayrollDocumentaryEntitlement"

FOR EACH ROW EXECUTE FUNCTION

r13dc4_documentary_immutable();


CREATE TRIGGER r13dc4_documentary_decision_immutable

BEFORE UPDATE OR DELETE

ON "HrPayrollDocumentaryEntitlementDecision"

FOR EACH ROW EXECUTE FUNCTION

r13dc4_documentary_immutable();


CREATE FUNCTION r13dc4_documentary_expected_amount(

    requested_proposal UUID,

    requested_category TEXT

)
RETURNS NUMERIC
LANGUAGE plpgsql
AS $$
DECLARE

    proposal_record RECORD;

    result NUMERIC;

BEGIN

    SELECT *

    INTO proposal_record

    FROM "HrPayrollSettlementProposal"

    WHERE id=requested_proposal;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Settlement proposal unavailable';

    END IF;

    IF proposal_record.currency::TEXT<>'PKR' THEN

        RAISE EXCEPTION
            'Unsupported settlement currency';

    END IF;

    IF jsonb_typeof(

        proposal_record."calculationEvidence"::JSONB

            ->'lines'

    ) IS DISTINCT FROM 'array'

    THEN

        RAISE EXCEPTION
            'Settlement calculation evidence unavailable';

    END IF;

    IF requested_category='LAST_WORKING_DATE' THEN

        RETURN 0;

    END IF;

    SELECT COALESCE(

        SUM((item->>'amountPaisa')::NUMERIC),

        0

    )

    INTO result

    FROM jsonb_array_elements(

        proposal_record."calculationEvidence"::JSONB

            ->'lines'

    ) AS line(item)

    WHERE (

        requested_category='NOTICE'

        AND item->>'code' IN (

            'NOTICE_PAY',

            'NOTICE_RECOVERY'

        )

    )

    OR item->>'code'=requested_category;

    IF result<0 OR result>9223372036854775807 THEN

        RAISE EXCEPTION
            'Invalid documentary entitlement amount';

    END IF;

    RETURN result;

END;
$$;


CREATE FUNCTION r13dc4_validate_documentary_entitlement()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    proposal_record RECORD;

    expected_amount NUMERIC;

BEGIN

    UPDATE "HrPayrollWriteGuard"

    SET version=version+1

    WHERE id=1;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Payroll serialization guard unavailable';

    END IF;

    SELECT *

    INTO proposal_record

    FROM "HrPayrollSettlementProposal"

    WHERE id=NEW."proposalId"

    FOR UPDATE;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Settlement proposal unavailable';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollSettlementApproval"

        WHERE "proposalId"=NEW."proposalId"

    ) THEN

        RAISE EXCEPTION
            'Settlement proposal already decided';

    END IF;

    IF NEW."calculationDigest" IS DISTINCT FROM (

        proposal_record."calculationEvidence"::JSONB

            ->>'calculationDigest'

    ) THEN

        RAISE EXCEPTION
            'Documentary calculation digest mismatch';

    END IF;

    IF NEW."preparedById"=proposal_record."proposedById"

    THEN

        RAISE EXCEPTION
            'Independent documentary preparer required';

    END IF;

    expected_amount :=

        r13dc4_documentary_expected_amount(

            NEW."proposalId",

            NEW.category

        );

    IF NEW."amountPaisa"::NUMERIC

       IS DISTINCT FROM expected_amount

    THEN

        RAISE EXCEPTION
            'Documentary amount does not match proposal';

    END IF;

    IF NEW.category='LAST_WORKING_DATE'

       AND NEW.determination<>'CONFIRMED'

    THEN

        RAISE EXCEPTION
            'Last working date must be confirmed';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollDocumentaryEntitlement" e

        LEFT JOIN

            "HrPayrollDocumentaryEntitlementDecision" d

            ON d."entitlementId"=e.id

        WHERE e."proposalId"=NEW."proposalId"

        AND e.category=NEW.category

        AND e."calculationDigest"=NEW."calculationDigest"

        AND e."evidenceDigest"=NEW."evidenceDigest"

        AND (

            d.id IS NULL

            OR d.decision='APPROVED'

        )

    ) THEN

        RAISE EXCEPTION
            'Current documentary determination already exists';

    END IF;

    RETURN NEW;

END;
$$;


CREATE TRIGGER r13dc4_documentary_validate

BEFORE INSERT

ON "HrPayrollDocumentaryEntitlement"

FOR EACH ROW EXECUTE FUNCTION

r13dc4_validate_documentary_entitlement();


CREATE FUNCTION r13dc4_validate_documentary_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    entitlement RECORD;

    proposer UUID;

BEGIN

    UPDATE "HrPayrollWriteGuard"

    SET version=version+1

    WHERE id=1;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Payroll serialization guard unavailable';

    END IF;

    SELECT *

    INTO entitlement

    FROM "HrPayrollDocumentaryEntitlement"

    WHERE id=NEW."entitlementId"

    FOR UPDATE;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Documentary determination unavailable';

    END IF;

    SELECT "proposedById"

    INTO proposer

    FROM "HrPayrollSettlementProposal"

    WHERE id=entitlement."proposalId";

    IF NEW."decidedById"=entitlement."preparedById"

       OR NEW."decidedById"=proposer

    THEN

        RAISE EXCEPTION
            'Independent documentary reviewer required';

    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollSettlementApproval"

        WHERE "proposalId"=entitlement."proposalId"

    ) THEN

        RAISE EXCEPTION
            'Settlement proposal already decided';

    END IF;

    IF NEW."createdAt"<entitlement."createdAt"

       OR NEW."createdAt">

          (clock_timestamp() AT TIME ZONE 'UTC')

    THEN

        RAISE EXCEPTION
            'Invalid documentary review timestamp';

    END IF;

    RETURN NEW;

END;
$$;


CREATE TRIGGER r13dc4_documentary_decision_validate

BEFORE INSERT

ON "HrPayrollDocumentaryEntitlementDecision"

FOR EACH ROW EXECUTE FUNCTION

r13dc4_validate_documentary_decision();


CREATE VIEW "HrPayrollDocumentaryEntitlementRegister" AS

SELECT

    e.*,

    d.id AS "decisionId",

    d.decision,

    d."decidedById",

    d."createdAt" AS "decidedAt",

    d."reviewAssessment",

    CASE

        WHEN d.id IS NULL THEN 'PENDING'

        WHEN d.decision='REJECTED' THEN 'REJECTED'

        ELSE 'DOCUMENTARY_APPROVED'

    END::TEXT AS status,

    FALSE AS "financialApprovalAuthorized"

FROM "HrPayrollDocumentaryEntitlement" e

LEFT JOIN "HrPayrollDocumentaryEntitlementDecision" d

    ON d."entitlementId"=e.id;

COMMIT;
