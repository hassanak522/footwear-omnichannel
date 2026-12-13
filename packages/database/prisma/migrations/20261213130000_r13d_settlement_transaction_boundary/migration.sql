BEGIN;

-- Permit reviewed, non-monetary proposal preparation.
-- All existing proposal validation, serialization,
-- immutability and deferred verification-link
-- constraints remain in force.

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

 RAISE EXCEPTION
  'Payroll financial execution is not activated';

END;
$$;

COMMIT;
