BEGIN;

CREATE FUNCTION r13dc4_assert_current_certification(
    requested_proposal UUID,
    requested_approver UUID
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE

    proposal_record RECORD;
    verification_record RECORD;
    certification_record RECORD;
    decision_record RECORD;
    documentary_record RECORD;

    category_name TEXT;
    certified_category TEXT;
    expected_determination TEXT;

    approved_count BIGINT;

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

    SELECT *
    INTO verification_record
    FROM "HrPayrollSettlementProposalVerification"
    WHERE "proposalId"=requested_proposal;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Verified settlement proposal required';
    END IF;

    SELECT *
    INTO certification_record
    FROM "HrPayrollSettlementCertification"
    WHERE "verificationId"=
        verification_record."verificationId"
    ORDER BY version DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Current settlement certification required';
    END IF;

    SELECT *
    INTO decision_record
    FROM "HrPayrollSettlementCertificationDecision"
    WHERE "certificationId"=
        certification_record.id;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Current certification has not been reviewed';
    END IF;

    IF decision_record.decision::TEXT<>'REVIEWED'

       OR decision_record."evidenceDigest"
          IS DISTINCT FROM
          certification_record."evidenceDigest"

       OR certification_record."calculationDigest"
          IS DISTINCT FROM
          verification_record."calculationDigest"

       OR certification_record."locationId"::TEXT
          IS DISTINCT FROM
          (
            proposal_record."calculationEvidence"::JSONB
            ->>'proposedAccountingLocationId'
          )

    THEN

        RAISE EXCEPTION
            'Current certification identity mismatch';

    END IF;

    IF requested_approver=
        certification_record."preparedById"

       OR requested_approver=
        decision_record."decidedById"

       OR certification_record."preparedById"=
        decision_record."decidedById"

       OR requested_approver=
        proposal_record."proposedById"

    THEN

        RAISE EXCEPTION
            'Independent settlement approver required';

    END IF;

    PERFORM r13dc23_assert_certification_v2(

        certification_record."evidenceSnapshot"::JSONB,

        certification_record."categoryEvidence"::JSONB

    );

    SELECT COUNT(*)
    INTO approved_count

    FROM "HrPayrollDocumentaryEntitlementRegister"

    WHERE "proposalId"=requested_proposal

      AND "calculationDigest"=
          certification_record."calculationDigest"

      AND "evidenceDigest"=
          certification_record."evidenceDigest"

      AND status='DOCUMENTARY_APPROVED';

    IF approved_count<>8 THEN

        RAISE EXCEPTION
            'Eight current documentary approvals required';

    END IF;

    FOREACH category_name IN ARRAY ARRAY[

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

          AND category=category_name

          AND "calculationDigest"=
              certification_record."calculationDigest"

          AND "evidenceDigest"=
              certification_record."evidenceDigest"

          AND status='DOCUMENTARY_APPROVED';

        IF NOT FOUND THEN

            RAISE EXCEPTION
                'Current documentary evidence missing: %',
                category_name;

        END IF;

        certified_category := CASE

            WHEN category_name='LAST_WORKING_DATE'
            THEN 'EMPLOYMENT'

            ELSE category_name

        END;

        expected_determination :=

            certification_record."categoryEvidence"::JSONB

                ->certified_category

                ->>'determination';

        IF expected_determination IS NULL

           OR expected_determination NOT IN (

               'CONFIRMED',

               'NOT_APPLICABLE'

           )

           OR documentary_record.determination
              IS DISTINCT FROM expected_determination

        THEN

            RAISE EXCEPTION
                'Certification determination mismatch: %',
                category_name;

        END IF;

        IF requested_approver=
            documentary_record."preparedById"

           OR requested_approver=
            documentary_record."decidedById"

        THEN

            RAISE EXCEPTION
                'Documentary approver independence violation';

        END IF;

        IF category_name='LAST_WORKING_DATE' THEN

            IF (

                documentary_record
                    ."entitlementAssessment"::JSONB
                    ->>'lastWorkingDate'

            ) IS DISTINCT FROM (

                certification_record
                    ."evidenceSnapshot"::JSONB

                    #>>'{authoritativeEvidence,employment,documentedLastWorkingDate}'

            ) THEN

                RAISE EXCEPTION
                    'Certified last working date mismatch';

            END IF;

        END IF;

    END LOOP;

END;
$$;


CREATE FUNCTION r13dc4_guard_current_certification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF NEW.decision::TEXT='APPROVED' THEN

        PERFORM r13dc4_assert_current_certification(

            NEW."proposalId",

            NEW."approvedById"

        );

    END IF;

    RETURN NEW;

END;
$$;


CREATE TRIGGER b_r13dc4_current_certification

BEFORE INSERT

ON "HrPayrollSettlementApproval"

FOR EACH ROW EXECUTE FUNCTION

r13dc4_guard_current_certification();

COMMIT;
