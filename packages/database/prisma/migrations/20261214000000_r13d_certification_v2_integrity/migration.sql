BEGIN;

CREATE FUNCTION r13dc23_assert_certification_v2(
    snapshot JSONB,
    categories JSONB
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    authoritative JSONB;
    category TEXT;
    item JSONB;
BEGIN

    IF jsonb_typeof(snapshot)
        IS DISTINCT FROM 'object'

       OR jsonb_typeof(categories)
        IS DISTINCT FROM 'object'

       OR snapshot->>'certificationEvidenceVersion'
        IS DISTINCT FROM 'R13D_CERTIFICATION_V2'

       OR snapshot->'categoryEvidence'
        IS DISTINCT FROM categories

       OR snapshot->'preparationReady'
        IS DISTINCT FROM 'true'::JSONB

    THEN
        RAISE EXCEPTION
            'Current bound settlement certification required';
    END IF;

    authoritative :=
        snapshot->'authoritativeEvidence';

    IF jsonb_typeof(authoritative)
        IS DISTINCT FROM 'object'

       OR authoritative->'recordedEvidenceReconciled'
        IS DISTINCT FROM 'true'::JSONB

       OR authoritative->'recordedEvidenceBlockers'
        IS DISTINCT FROM '[]'::JSONB

       OR jsonb_typeof(
           authoritative->'pendingCertificationRequirements'
       ) IS DISTINCT FROM 'array'

       OR authoritative#>
           '{employment,employmentDatesConsistent}'
        IS DISTINCT FROM 'true'::JSONB

       OR authoritative#>
           '{employment,serviceDurationMatched}'
        IS DISTINCT FROM 'true'::JSONB

       OR authoritative#>
           '{compensation,compensationMatched}'
        IS DISTINCT FROM 'true'::JSONB

       OR authoritative#>
           '{compensation,salaryIntervalConsistent}'
        IS DISTINCT FROM 'true'::JSONB

       OR authoritative#>
           '{compensation,compensationEvidenceReconciled}'
        IS DISTINCT FROM 'true'::JSONB

    THEN
        RAISE EXCEPTION
            'Authoritative settlement evidence is not reconciled';
    END IF;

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

        item := categories->category;

        IF jsonb_typeof(item)
            IS DISTINCT FROM 'object'

           OR jsonb_typeof(item->'reference')
            IS DISTINCT FROM 'string'

           OR jsonb_typeof(item->'assessment')
            IS DISTINCT FROM 'string'

           OR COALESCE(
               length(btrim(item->>'reference')),0
           ) NOT BETWEEN 5 AND 500

           OR COALESCE(
               length(btrim(item->>'assessment')),0
           ) NOT BETWEEN 10 AND 2000

        THEN
            RAISE EXCEPTION
                'Invalid certification category: %',
                category;
        END IF;

    END LOOP;

END;
$$;

CREATE FUNCTION r13dc23_validate_certification_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    PERFORM r13dc23_assert_certification_v2(
        NEW."evidenceSnapshot",
        NEW."categoryEvidence"
    );

    IF NEW."evidenceDigest"
        !~ '^[0-9a-f]{64}$'

       OR NEW."calculationDigest"
        !~ '^[0-9a-f]{64}$'

       OR NEW."evidenceSnapshot"->>'verificationId'
        IS DISTINCT FROM NEW."verificationId"::TEXT

       OR NEW."evidenceSnapshot"->>'locationId'
        IS DISTINCT FROM NEW."locationId"::TEXT

       OR NEW."evidenceSnapshot"->>'calculationDigest'
        IS DISTINCT FROM NEW."calculationDigest"

    THEN
        RAISE EXCEPTION
            'Settlement certification identity mismatch';
    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER b_r13dc23_certification_v2

BEFORE INSERT ON "HrPayrollSettlementCertification"

FOR EACH ROW

EXECUTE FUNCTION
    r13dc23_validate_certification_insert();

CREATE FUNCTION r13dc23_validate_certification_review()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    certification RECORD;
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

    IF NEW."evidenceDigest"
        IS DISTINCT FROM certification."evidenceDigest"

       OR NEW."decidedById"
        = certification."preparedById"

    THEN
        RAISE EXCEPTION
            'Independent bound certification review required';
    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER b_r13dc23_certification_review

BEFORE INSERT
ON "HrPayrollSettlementCertificationDecision"

FOR EACH ROW

EXECUTE FUNCTION
    r13dc23_validate_certification_review();

COMMIT;