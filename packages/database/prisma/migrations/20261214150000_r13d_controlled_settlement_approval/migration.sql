BEGIN;

CREATE OR REPLACE FUNCTION
r13d3c_block_financial_activation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF TG_TABLE_NAME='HrPayrollSettlementApproval'
       AND NEW.decision::TEXT='APPROVED'
    THEN

        PERFORM r13d8a_assert_operation_enabled(
            'SETTLEMENT_APPROVAL'
        );

        PERFORM r13dc4_assert_documentary_approval(
            NEW."proposalId",
            NEW."approvedById"
        );

        PERFORM r13dc4_assert_current_certification(
            NEW."proposalId",
            NEW."approvedById"
        );

        RETURN NEW;

    END IF;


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

COMMIT;
