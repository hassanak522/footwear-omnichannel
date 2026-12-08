ALTER TABLE "ProcurementDisposition"
ADD COLUMN "claimLineId" UUID;

CREATE UNIQUE INDEX "ProcurementDisposition_claimLineId_key"
ON "ProcurementDisposition"("claimLineId");

ALTER TABLE "ProcurementDisposition"
ADD CONSTRAINT "ProcurementDisposition_claimLineId_fkey"
FOREIGN KEY ("claimLineId")
REFERENCES "ProcurementSupplierClaimLine"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ProcurementDisposition"
ADD CONSTRAINT "r12_disposition_claim_link_check"
CHECK (
    (
        "type" = 'RETURN_QUARANTINE'
        AND "claimLineId" IS NOT NULL
    )
    OR
    (
        "type" = 'ACCEPT_QUARANTINE'
        AND "claimLineId" IS NULL
    )
);

CREATE FUNCTION r12_supplier_return_claim_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    claim_record RECORD;
BEGIN

    IF NEW."type" <> 'RETURN_QUARANTINE' THEN
        RETURN NEW;
    END IF;

    SELECT
        c."type"::TEXT AS claim_type,
        c."status"::TEXT AS claim_status,
        c."createdById" AS creator_id,
        c."orderId" AS claim_order_id,
        cl."receiptLineId" AS receipt_line_id,
        cl."quantity" AS claim_quantity,
        cl."claimedAmount" AS claim_amount,
        r."orderId" AS receipt_order_id
    INTO claim_record
    FROM "ProcurementSupplierClaimLine" cl
    JOIN "ProcurementSupplierClaim" c
      ON c."id" = cl."claimId"
    JOIN "ProcurementGoodsReceiptLine" l
      ON l."id" = cl."receiptLineId"
    JOIN "ProcurementGoodsReceipt" r
      ON r."id" = l."receiptId"
    WHERE cl."id" = NEW."claimLineId"
    FOR UPDATE OF c;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Return claim evidence missing';
    END IF;

    IF claim_record.claim_type <> 'PURCHASE_RETURN'
       OR claim_record.claim_status <> 'APPROVED'
       OR claim_record.receipt_line_id <> NEW."receiptLineId"
       OR claim_record.claim_quantity <> NEW."quantity"
       OR claim_record.claim_amount <> NEW."acquisitionValue"
       OR claim_record.claim_order_id <> claim_record.receipt_order_id
       OR claim_record.creator_id = NEW."actorId"
    THEN
        RAISE EXCEPTION 'Invalid physical supplier return entitlement';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_supplier_return_claim_guard_trigger
BEFORE INSERT ON "ProcurementDisposition"
FOR EACH ROW
EXECUTE FUNCTION r12_supplier_return_claim_guard();
