BEGIN;

CREATE FUNCTION r13d4g_require_funding_decision()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN

    IF NOT EXISTS (

        SELECT 1

        FROM "HrPayrollFundingDecision" d

        JOIN "HrPayrollFundingProposal" p
          ON p."id"=d."proposalId"

        WHERE d."allocationId"=NEW."id"

        AND d."decision"='APPROVED'

        AND d."decidedById"=NEW."verifiedById"

        AND p."proposedById"=NEW."recordedById"

        AND p."locationId"=NEW."locationId"

        AND p."amountPaisa"=NEW."amountPaisa"

        AND p."currency"=NEW."currency"

        AND p."fundingMethod"=NEW."fundingMethod"

        AND p."fundingAccountCode"=NEW."fundingAccountCode"

        AND p."fundingReference"=NEW."fundingReference"

        AND p."evidence"=NEW."evidence"

        AND p."fundedAt"=NEW."fundedAt"

        AND (

            (
                p."eventType"='PAYROLL_SALARY_PAYMENT'
                AND p."sourceId"=NEW."salaryPaymentId"
            )

            OR

            (
                p."eventType"='PAYROLL_CREDIT_DISBURSEMENT'
                AND p."sourceId"=NEW."creditDisbursementId"
            )

            OR

            (
                p."eventType"='PAYROLL_STATUTORY_REMITTANCE'
                AND p."sourceId"=NEW."statutoryRemittanceId"
            )

            OR

            (
                p."eventType"='PAYROLL_SETTLEMENT_PAYMENT'
                AND p."sourceId"=NEW."settlementPaymentId"
            )

        ) IS TRUE

    ) THEN

        RAISE EXCEPTION
            'Approved independent funding decision required';

    END IF;

    RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
    r13d4g_funding_decision_required

AFTER INSERT
ON "HrPayrollFundingAllocation"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION r13d4g_require_funding_decision();

CREATE FUNCTION r13d4g_validate_settlement_evidence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    line JSONB;
    line_amount NUMERIC;
    gross_total NUMERIC := 0;
    deduction_total NUMERIC := 0;
    seen_codes TEXT[] := ARRAY[]::TEXT[];
    seen_references TEXT[] := ARRAY[]::TEXT[];
    line_code TEXT;
    line_reference TEXT;
BEGIN

    IF jsonb_typeof(
        NEW."calculationEvidence"->'lines'
    ) IS DISTINCT FROM 'array'
    THEN

        RAISE EXCEPTION
            'Settlement evidence lines required';

    END IF;

    IF jsonb_array_length(
        NEW."calculationEvidence"->'lines'
    ) NOT BETWEEN 1 AND 30
    THEN

        RAISE EXCEPTION
            'Invalid settlement evidence line count';

    END IF;

    FOR line IN

        SELECT value

        FROM jsonb_array_elements(
            NEW."calculationEvidence"->'lines'
        )

    LOOP

        line_code := line->>'code';

        line_reference :=
            lower(btrim(line->>'sourceReference'));

        IF line_code IS NULL
           OR line_reference IS NULL
           OR length(line_reference) NOT BETWEEN 3 AND 200
           OR line_code=ANY(seen_codes)
           OR line_reference=ANY(seen_references)
        THEN

            RAISE EXCEPTION
                'Invalid or duplicate settlement evidence';

        END IF;

        seen_codes :=
            array_append(seen_codes,line_code);

        seen_references :=
            array_append(seen_references,line_reference);

        IF COALESCE(line->>'amountPaisa','')
            !~ '^[0-9]{1,19}$'
        THEN

            RAISE EXCEPTION
                'Invalid settlement monetary evidence';

        END IF;

        line_amount :=
            (line->>'amountPaisa')::NUMERIC;

        IF line_amount<=0
           OR line_amount>9223372036854775807
        THEN

            RAISE EXCEPTION
                'Settlement amount out of range';

        END IF;

        IF line->>'kind'='EARNING'
           AND line_code IN (
               'OUTSTANDING_SALARY',
               'LEAVE_ENCASHMENT',
               'GRATUITY',
               'NOTICE_PAY',
               'BONUS',
               'OTHER_EARNINGS'
           )
        THEN

            gross_total := gross_total+line_amount;

        ELSIF line->>'kind'='DEDUCTION'
           AND line_code IN (
               'INCOME_TAX',
               'CREDIT_RECOVERY',
               'NOTICE_RECOVERY',
               'OTHER_DEDUCTIONS'
           )
        THEN

            deduction_total :=
                deduction_total+line_amount;

        ELSE

            RAISE EXCEPTION
                'Unsupported settlement evidence classification';

        END IF;

    END LOOP;

    IF gross_total IS DISTINCT FROM NEW."grossPaisa"::NUMERIC

       OR deduction_total
          IS DISTINCT FROM NEW."deductionPaisa"::NUMERIC

       OR gross_total-deduction_total
          IS DISTINCT FROM NEW."netPaisa"::NUMERIC

    THEN

        RAISE EXCEPTION
            'Settlement financial totals do not reconcile';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER b_r13d4g_settlement_evidence_guard

BEFORE INSERT
ON "HrPayrollSettlementProposal"

FOR EACH ROW

EXECUTE FUNCTION r13d4g_validate_settlement_evidence();

COMMIT;
