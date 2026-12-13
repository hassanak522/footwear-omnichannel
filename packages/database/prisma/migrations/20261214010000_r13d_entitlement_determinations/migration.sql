BEGIN;

CREATE FUNCTION r13dc23c_validate_entitlement_review()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    certification RECORD;
    category TEXT;
    determination TEXT;
BEGIN

    IF NEW.decision <> 'REVIEWED' THEN
        RETURN NEW;
    END IF;

    SELECT *
    INTO certification
    FROM "HrPayrollSettlementCertification"
    WHERE id=NEW."certificationId";

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Settlement certification unavailable';
    END IF;

    PERFORM r13dc23_assert_certification_v2(
        certification."evidenceSnapshot",
        certification."categoryEvidence"
    );

    FOREACH category IN ARRAY ARRAY[
        'EMPLOYMENT',
        'COMPENSATION',
        'OUTSTANDING_SALARY',
        'LEAVE_ENCASHMENT',
        'GRATUITY',
        'NOTICE',
        'COMMISSION',
        'BONUS',
        'CREDIT_RECOVERY',
        'INCOME_TAX'
    ]
    LOOP

        determination :=
            certification."categoryEvidence"
            ->category->>'determination';

        IF determination IS NULL
           OR determination NOT IN (
               'CONFIRMED',
               'NOT_APPLICABLE'
           )
        THEN
            RAISE EXCEPTION
                'Unresolved entitlement: %',
                category;
        END IF;

        IF category IN (
            'EMPLOYMENT',
            'COMPENSATION'
        )
        AND determination <> 'CONFIRMED'
        THEN
            RAISE EXCEPTION
                'Mandatory entitlement confirmation: %',
                category;
        END IF;

    END LOOP;

    RETURN NEW;

END;
$$;

CREATE TRIGGER c_r13dc23c_entitlement_review

BEFORE INSERT
ON "HrPayrollSettlementCertificationDecision"

FOR EACH ROW

EXECUTE FUNCTION
    r13dc23c_validate_entitlement_review();

COMMIT;