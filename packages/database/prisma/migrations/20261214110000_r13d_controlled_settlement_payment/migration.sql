BEGIN;

-- R13-D.FINAL-C4C1

CREATE OR REPLACE FUNCTION
r13d3c_block_financial_activation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

 IF TG_TABLE_NAME='HrPayrollSettlementProposal' THEN

  IF NEW."calculationEvidence"->>'evidenceOrigin'
     IS DISTINCT FROM 'REVIEWED_CALCULATION' THEN

   RAISE EXCEPTION
    'Reviewed settlement calculation required';

  END IF;

  IF COALESCE(
   NEW."calculationEvidence"->>'financialApprovalAuthorized',
   ''
  )<>'false' THEN

   RAISE EXCEPTION
    'Proposal cannot authorize financial execution';

  END IF;

  IF COALESCE(
   NEW."calculationEvidence"->>'entitlementVerified',
   ''
  )<>'false' THEN

   RAISE EXCEPTION
    'Proposal cannot certify financial entitlement';

  END IF;

  RETURN NEW;

 END IF;

 -- Rejection does not recognize a payable,
 -- receivable or employee credit recovery.

 IF TG_TABLE_NAME='HrPayrollSettlementApproval' THEN

  IF NEW."decision"='REJECTED' THEN

   RETURN NEW;

  END IF;

 END IF;

 -- Financial approval and monetary execution
 -- remain prohibited.

 IF TG_TABLE_NAME='HrPayrollStatutoryLiability' THEN

    PERFORM r13d8a_assert_operation_enabled(
        'STATUTORY_RECOGNITION'
    );

    RETURN NEW;

 END IF;

 IF TG_TABLE_NAME='HrPayrollStatutoryRemittance' THEN

    PERFORM r13d8a_assert_operation_enabled(
        'STATUTORY_REMITTANCE'
    );

    RETURN NEW;

 END IF;

 IF TG_TABLE_NAME='HrPayrollSettlementPayment' THEN

    PERFORM r13d8a_assert_operation_enabled(
        'SETTLEMENT_PAYMENT'
    );

    RETURN NEW;

 END IF;

 RAISE EXCEPTION
    'Settlement financial approval remains blocked';

END;
$$;

CREATE FUNCTION
r13dc4c1_assert_settlement_payment_source()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    settlement_record RECORD;

    accounting_count BIGINT;

    previously_paid NUMERIC;

BEGIN

    PERFORM r13d8a_assert_operation_enabled(
        'SETTLEMENT_PAYMENT'
    );

    SELECT

        a.id AS "approvalId",

        a.decision,

        a."approvedById",

        a."createdAt" AS "approvedAt",

        p.currency,

        p."netPaisa",

        p."proposedById"

    INTO settlement_record

    FROM "HrPayrollSettlementApproval" a

    JOIN "HrPayrollSettlementProposal" p

        ON p.id=a."proposalId"

    WHERE a.id=NEW."approvalId"

    FOR UPDATE OF a;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Settlement approval unavailable';

    END IF;

    IF settlement_record.decision::TEXT
       IS DISTINCT FROM 'APPROVED'

       OR settlement_record."netPaisa"<=0

       OR NEW."amountPaisa"<=0

       OR NEW.currency::TEXT
          IS DISTINCT FROM
          settlement_record.currency::TEXT

       OR NEW.currency::TEXT
          IS DISTINCT FROM 'PKR'

    THEN

        RAISE EXCEPTION
            'Settlement payable evidence invalid';

    END IF;

    IF NEW."paidById"=

       settlement_record."approvedById"

       OR NEW."paidById"=

          settlement_record."proposedById"

    THEN

        RAISE EXCEPTION
            'Independent settlement payment executor required';

    END IF;

    IF NEW."paidAt"<settlement_record."approvedAt"

       OR NEW."paidAt">

          (clock_timestamp() AT TIME ZONE 'UTC')

    THEN

        RAISE EXCEPTION
            'Invalid settlement payment timestamp';

    END IF;

    SELECT COUNT(*)

    INTO accounting_count

    FROM "HrPayrollSettlementAccountingEvent" e

    WHERE e."approvalId"=NEW."approvalId"

    AND e."netPaisa"=settlement_record."netPaisa"

    AND e.currency::TEXT=NEW.currency::TEXT

    AND e."actorId"=settlement_record."approvedById";

    IF accounting_count<>1 THEN

        RAISE EXCEPTION
            'Authoritative settlement accounting event required';

    END IF;

    SELECT COALESCE(

        SUM(p."amountPaisa"::NUMERIC),

        0

    )

    INTO previously_paid

    FROM "HrPayrollSettlementPayment" p

    WHERE p."approvalId"=NEW."approvalId";

    IF previously_paid+NEW."amountPaisa"::NUMERIC

       >settlement_record."netPaisa"::NUMERIC

    THEN

        RAISE EXCEPTION
            'Settlement payment exceeds outstanding payable';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER
b_r13dc4c1_settlement_payment_source

BEFORE INSERT ON "HrPayrollSettlementPayment"

FOR EACH ROW

EXECUTE FUNCTION

r13dc4c1_assert_settlement_payment_source();


CREATE VIEW "HrPayrollSettlementPaymentReconciliation" AS

SELECT

    a.id AS "approvalId",

    p.id AS "proposalId",

    e."locationId",

    p.currency,

    p."netPaisa" AS "approvedPayablePaisa",

    COALESCE(payment."paidPaisa",0)

        AS "paidPaisa",

    p."netPaisa"::NUMERIC

        -COALESCE(payment."paidPaisa",0)

        AS "outstandingPaisa",

    COALESCE(payment."paymentCount",0)

        AS "paymentCount",

    CASE

        WHEN e.id IS NULL

            THEN 'ACCOUNTING_EVENT_MISSING'

        WHEN e."netPaisa" IS DISTINCT FROM p."netPaisa"

            THEN 'ACCOUNTING_AMOUNT_MISMATCH'

        WHEN COALESCE(payment."paidPaisa",0)

             >p."netPaisa"

            THEN 'OVERPAID'

        WHEN COALESCE(payment."paidPaisa",0)

             =p."netPaisa"

            THEN 'FULLY_PAID'

        WHEN COALESCE(payment."paidPaisa",0)>0

            THEN 'PARTIALLY_PAID'

        ELSE 'UNPAID'

    END::TEXT AS "paymentStatus"

FROM "HrPayrollSettlementApproval" a

JOIN "HrPayrollSettlementProposal" p

    ON p.id=a."proposalId"

LEFT JOIN "HrPayrollSettlementAccountingEvent" e

    ON e."approvalId"=a.id

LEFT JOIN LATERAL (

    SELECT

        COUNT(*) AS "paymentCount",

        SUM(s."amountPaisa"::NUMERIC)

            AS "paidPaisa"

    FROM "HrPayrollSettlementPayment" s

    WHERE s."approvalId"=a.id

) payment ON TRUE

WHERE a.decision::TEXT='APPROVED'

AND p."netPaisa">0;

COMMIT;
