BEGIN;

CREATE FUNCTION r13df_allocation_reviewer_independence()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
 documentary_reviewer UUID;
BEGIN

 SELECT d."reviewedById"
 INTO documentary_reviewer

 FROM "HrPayrollSettlementCreditAllocation" a

 JOIN "HrPayrollSettlementVerificationDecision" d
  ON d."verificationId"=a."verificationId"

 WHERE a."id"=NEW."allocationId"
 AND d."decision"='REVIEWED';

 IF NOT FOUND THEN
  RAISE EXCEPTION
   'Reviewed settlement verification required';
 END IF;

 IF NEW."decidedById"=documentary_reviewer THEN
  RAISE EXCEPTION
   'Documentary reviewer cannot decide credit allocation';
 END IF;

 RETURN NEW;

END;
$$;

CREATE TRIGGER c_r13df_allocation_reviewer_independence
BEFORE INSERT
ON "HrPayrollSettlementCreditAllocationDecision"
FOR EACH ROW
EXECUTE FUNCTION
 r13df_allocation_reviewer_independence();

COMMIT;
