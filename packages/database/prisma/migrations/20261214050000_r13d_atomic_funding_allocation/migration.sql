BEGIN;

CREATE FUNCTION r13dc24e_require_funding_allocation()

RETURNS TRIGGER

LANGUAGE plpgsql

AS $$
DECLARE

    matched_count BIGINT;

BEGIN

    SELECT COUNT(*)

    INTO matched_count

    FROM "HrPayrollFundingInstruction" i

    JOIN "HrPayrollFundingInstructionDecision" d
      ON d."instructionId"=i.id

    JOIN "HrPayrollFundingProposal" p
      ON p."eventType"=i."eventType"
     AND p."sourceId"=NEW."sourceId"

    JOIN "HrPayrollFundingDecision" f
      ON f."proposalId"=p.id

    JOIN "HrPayrollFundingAllocation" a
      ON a.id=f."allocationId"

    WHERE i.id=NEW."instructionId"

      AND d.decision='APPROVED'

      AND f.decision='APPROVED'

      AND i."eventType"=NEW."eventType"

      AND i."executorId"=NEW."executedById"

      AND p."proposedById"=i."requestedById"

      AND f."decidedById"=d."decidedById"

      AND a."recordedById"=i."requestedById"

      AND a."verifiedById"=d."decidedById"

      AND a."locationId"=i."locationId"

      AND p."locationId"=i."locationId"

      AND a."amountPaisa"=i."amountPaisa"

      AND p."amountPaisa"=i."amountPaisa"

      AND a.currency=i.currency

      AND p.currency=i.currency

      AND a."fundingMethod"=i."fundingMethod"

      AND p."fundingMethod"=i."fundingMethod"

      AND a."fundingAccountCode"=
          i."fundingAccountCode"

      AND p."fundingAccountCode"=
          i."fundingAccountCode"

      AND lower(btrim(a."fundingReference"))=
          lower(btrim(i."fundingReference"))

      AND lower(btrim(p."fundingReference"))=
          lower(btrim(i."fundingReference"))

      AND a."fundedAt"=p."fundedAt"

      AND a.evidence=p.evidence

      AND (

          (
              NEW."eventType"='PAYROLL_SALARY_PAYMENT'

              AND a."salaryPaymentId"=NEW."sourceId"
          )

          OR

          (
              NEW."eventType"='PAYROLL_CREDIT_DISBURSEMENT'

              AND a."creditDisbursementId"=NEW."sourceId"
          )

          OR

          (
              NEW."eventType"='PAYROLL_STATUTORY_REMITTANCE'

              AND a."statutoryRemittanceId"=NEW."sourceId"
          )

          OR

          (
              NEW."eventType"='PAYROLL_SETTLEMENT_PAYMENT'

              AND a."settlementPaymentId"=NEW."sourceId"
          )

      );

    IF matched_count<>1 THEN

        RAISE EXCEPTION
            'Consumed funding instruction requires exact funding allocation';

    END IF;

    RETURN NEW;

END;
$$;

CREATE CONSTRAINT TRIGGER
    r13dc24e_atomic_funding_allocation

AFTER INSERT
ON "HrPayrollFundingInstructionConsumption"

DEFERRABLE INITIALLY DEFERRED

FOR EACH ROW

EXECUTE FUNCTION
    r13dc24e_require_funding_allocation();

CREATE VIEW "HrPayrollAtomicFundingRegister" AS

SELECT

    c.id AS "consumptionId",

    i.id AS "instructionId",

    i."eventType",

    i."targetId",

    c."sourceId",

    i."locationId",

    i."amountPaisa",

    i.currency,

    i."fundingMethod",

    i."fundingAccountCode",

    i."fundingReference",

    i."requestedById",

    d."decidedById",

    c."executedById",

    p.id AS "fundingProposalId",

    f.id AS "fundingDecisionId",

    a.id AS "fundingAllocationId",

    a."fundedAt",

    c."createdAt" AS "consumedAt",

    CASE

        WHEN a.id IS NULL

        THEN 'ALLOCATION_MISSING'

        WHEN a."amountPaisa"<>i."amountPaisa"

          OR a."locationId"<>i."locationId"

          OR a."fundingAccountCode"<>
             i."fundingAccountCode"

          OR a.currency<>i.currency

          OR a."verifiedById"<>d."decidedById"

        THEN 'ALLOCATION_MISMATCH'

        ELSE 'ALLOCATION_RECONCILED'

    END AS "reconciliationStatus"

FROM "HrPayrollFundingInstructionConsumption" c

JOIN "HrPayrollFundingInstruction" i
  ON i.id=c."instructionId"

JOIN "HrPayrollFundingInstructionDecision" d
  ON d."instructionId"=i.id

LEFT JOIN "HrPayrollFundingProposal" p
  ON p."eventType"=c."eventType"
 AND p."sourceId"=c."sourceId"

LEFT JOIN "HrPayrollFundingDecision" f
  ON f."proposalId"=p.id
 AND f.decision='APPROVED'

LEFT JOIN "HrPayrollFundingAllocation" a
  ON a.id=f."allocationId";

COMMIT;