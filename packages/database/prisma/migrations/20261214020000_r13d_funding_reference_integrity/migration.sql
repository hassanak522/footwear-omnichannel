BEGIN;

CREATE FUNCTION r13dc24_assert_funding_reference()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    normalized_reference TEXT;
BEGIN

    normalized_reference :=
        lower(btrim(NEW."fundingReference"));

    IF normalized_reference IS NULL
       OR length(normalized_reference)<3
    THEN
        RAISE EXCEPTION
            'Invalid payroll funding reference';
    END IF;

    UPDATE "HrPayrollWriteGuard"
    SET version=version+1
    WHERE id=1;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Payroll serialization guard unavailable';
    END IF;

    IF EXISTS (

        SELECT 1

        FROM "HrPayrollFundingAllocation" a

        WHERE lower(btrim(a."fundingReference"))=
            normalized_reference

    ) THEN

        RAISE EXCEPTION
            'Payroll funding reference already allocated';

    END IF;

    IF TG_TABLE_NAME='HrPayrollFundingProposal' THEN

        IF EXISTS (

            SELECT 1

            FROM "HrPayrollFundingProposal" p

            LEFT JOIN "HrPayrollFundingDecision" d
              ON d."proposalId"=p.id

            WHERE lower(btrim(p."fundingReference"))=
                normalized_reference

              AND (
                  d.id IS NULL
                  OR d.decision='APPROVED'
              )

        ) THEN

            RAISE EXCEPTION
                'Payroll funding reference already reserved';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER b_r13dc24_funding_proposal_reference

BEFORE INSERT ON "HrPayrollFundingProposal"

FOR EACH ROW

EXECUTE FUNCTION
    r13dc24_assert_funding_reference();

CREATE TRIGGER b_r13dc24_funding_allocation_reference

BEFORE INSERT ON "HrPayrollFundingAllocation"

FOR EACH ROW

EXECUTE FUNCTION
    r13dc24_assert_funding_reference();

COMMIT;