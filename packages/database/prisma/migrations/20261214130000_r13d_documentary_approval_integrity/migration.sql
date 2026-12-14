BEGIN;

CREATE FUNCTION r13dc4_assert_documentary_approval(
    requested_proposal UUID,
    requested_approver UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE

    proposal_record RECORD;

    expected_category TEXT;

    expected_amount NUMERIC;

    current_calculation_digest TEXT;

    selected_evidence_digest TEXT;

    documentary_record RECORD;

    documentary_count BIGINT;

    category_count BIGINT;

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
    WHERE id=requested_proposal
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Settlement proposal unavailable';
    END IF;

    IF requested_approver=
       proposal_record."proposedById"
    THEN
        RAISE EXCEPTION
            'Independent settlement approver required';
    END IF;

    IF proposal_record.currency::TEXT<>'PKR'
    THEN
        RAISE EXCEPTION
            'Unsupported settlement currency';
    END IF;

    current_calculation_digest :=
        proposal_record."calculationEvidence"::JSONB
            ->>'calculationDigest';

    IF current_calculation_digest IS NULL
       OR current_calculation_digest
          !~ '^[0-9a-fA-F]{64}$'
    THEN
        RAISE EXCEPTION
            'Current settlement calculation digest required';
    END IF;

    SELECT
        COUNT(*),
        COUNT(DISTINCT category),
        MIN("evidenceDigest")
    INTO
        documentary_count,
        category_count,
        selected_evidence_digest
    FROM "HrPayrollDocumentaryEntitlementRegister"
    WHERE "proposalId"=requested_proposal
      AND "calculationDigest"=
          current_calculation_digest
      AND status='DOCUMENTARY_APPROVED';

    IF documentary_count<>8
       OR category_count<>8
    THEN
        RAISE EXCEPTION
            'Eight independent documentary determinations required';
    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollDocumentaryEntitlementRegister"

        WHERE "proposalId"=requested_proposal

          AND "calculationDigest"=
              current_calculation_digest

          AND status='DOCUMENTARY_APPROVED'

          AND "evidenceDigest" IS DISTINCT FROM
              selected_evidence_digest

    ) THEN

        RAISE EXCEPTION
            'Mixed documentary certification digests';

    END IF;

    FOREACH expected_category IN ARRAY ARRAY[

        'LAST_WORKING_DATE',
        'OUTSTANDING_SALARY',
        'LEAVE_ENCASHMENT',
        'GRATUITY',
        'NOTICE',
        'COMMISSION',
        'BONUS',
        'INCOME_TAX'

    ]

    LOOP

        SELECT *
        INTO documentary_record

        FROM "HrPayrollDocumentaryEntitlementRegister"

        WHERE "proposalId"=requested_proposal

          AND "calculationDigest"=
              current_calculation_digest

          AND "evidenceDigest"=
              selected_evidence_digest

          AND category=expected_category

          AND status='DOCUMENTARY_APPROVED';

        IF NOT FOUND THEN

            RAISE EXCEPTION
                'Missing documentary entitlement: %',
                expected_category;

        END IF;

        IF documentary_record."preparedById"=
           documentary_record."decidedById"

           OR requested_approver=
              documentary_record."preparedById"

           OR requested_approver=
              documentary_record."decidedById"

           OR proposal_record."proposedById"=
              documentary_record."preparedById"

           OR proposal_record."proposedById"=
              documentary_record."decidedById"

        THEN

            RAISE EXCEPTION
                'Documentary actor independence violation';

        END IF;

        expected_amount :=
            r13dc4_documentary_expected_amount(
                requested_proposal,
                expected_category
            );

        IF documentary_record."amountPaisa"::NUMERIC
           IS DISTINCT FROM expected_amount

           OR documentary_record.currency<>'PKR'

        THEN

            RAISE EXCEPTION
                'Documentary entitlement amount mismatch: %',
                expected_category;

        END IF;

        IF expected_amount>0

           AND documentary_record.determination
               <>'CONFIRMED'

        THEN

            RAISE EXCEPTION
                'Positive entitlement requires confirmation';

        END IF;

        IF expected_category='LAST_WORKING_DATE'

           AND (

               documentary_record.determination
                   <>'CONFIRMED'

               OR expected_amount<>0

               OR COALESCE(

                   documentary_record
                       ."entitlementAssessment"::JSONB
                       ->>'lastWorkingDate',

                   ''

               ) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'

           )

        THEN

            RAISE EXCEPTION
                'Structured last working date required';

        END IF;

        IF documentary_record."decidedAt"
           <documentary_record."createdAt"

           OR documentary_record."decidedAt">
              (clock_timestamp() AT TIME ZONE 'UTC')

        THEN

            RAISE EXCEPTION
                'Invalid documentary approval chronology';

        END IF;

    END LOOP;

END;
$$;


CREATE FUNCTION r13dc4_guard_settlement_documentary_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF NEW.decision::TEXT='APPROVED' THEN

        PERFORM r13dc4_assert_documentary_approval(

            NEW."proposalId",

            NEW."approvedById"

        );

    END IF;

    RETURN NEW;

END;
$$;


CREATE TRIGGER b_r13dc4_documentary_approval_guard

BEFORE INSERT

ON "HrPayrollSettlementApproval"

FOR EACH ROW EXECUTE FUNCTION

r13dc4_guard_settlement_documentary_approval();


CREATE VIEW "HrPayrollDocumentaryApprovalCompleteness" AS

SELECT

    "proposalId",

    "calculationDigest",

    "evidenceDigest",

    COUNT(*)::BIGINT AS "approvedCount",

    COUNT(DISTINCT category)::BIGINT
        AS "approvedCategoryCount",

    SUM("amountPaisa") AS "documentaryAmountPaisa",

    CASE

        WHEN COUNT(*)=8
         AND COUNT(DISTINCT category)=8

        THEN 'CATEGORY_COMPLETE'

        ELSE 'CATEGORY_INCOMPLETE'

    END::TEXT AS "completenessStatus",

    FALSE AS "financialApprovalAuthorized"

FROM "HrPayrollDocumentaryEntitlementRegister"

WHERE status='DOCUMENTARY_APPROVED'

GROUP BY

    "proposalId",

    "calculationDigest",

    "evidenceDigest";

COMMIT;
