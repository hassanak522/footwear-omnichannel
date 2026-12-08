CREATE TYPE "ProcurementDispositionType" AS ENUM (
    'ACCEPT_QUARANTINE',
    'RETURN_QUARANTINE'
);

CREATE TABLE "ProcurementDisposition" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "receiptLineId" UUID NOT NULL,
    "type" "ProcurementDispositionType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "acquisitionValue" DECIMAL(12,2) NOT NULL,
    "landedValue" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "documentReference" TEXT NOT NULL,
    "actorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcurementDisposition_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "r12_disposition_quantity_check"
        CHECK ("quantity" > 0),

    CONSTRAINT "r12_disposition_value_check"
        CHECK (
            "acquisitionValue" > 0
            AND "landedValue" >= 0
        ),

    CONSTRAINT "r12_disposition_evidence_check"
        CHECK (
            length(trim("reason")) >= 5
            AND length(trim("documentReference")) >= 3
        )
);

CREATE UNIQUE INDEX "ProcurementDisposition_requestId_key"
ON "ProcurementDisposition"("requestId");

CREATE INDEX "ProcurementDisposition_receiptLineId_createdAt_idx"
ON "ProcurementDisposition"("receiptLineId", "createdAt");

CREATE INDEX "ProcurementDisposition_actorId_createdAt_idx"
ON "ProcurementDisposition"("actorId", "createdAt");

ALTER TABLE "ProcurementDisposition"
ADD CONSTRAINT "ProcurementDisposition_receiptLineId_fkey"
FOREIGN KEY ("receiptLineId")
REFERENCES "ProcurementGoodsReceiptLine"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ProcurementDisposition"
ADD CONSTRAINT "ProcurementDisposition_actorId_fkey"
FOREIGN KEY ("actorId")
REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION r12_disposition_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Procurement disposition history is immutable';
END;
$$;

CREATE TRIGGER r12_disposition_immutable_trigger
BEFORE UPDATE OR DELETE ON "ProcurementDisposition"
FOR EACH ROW
EXECUTE FUNCTION r12_disposition_immutable();

CREATE FUNCTION r12_disposition_entitlement()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    original_quantity INTEGER;
    receipt_status TEXT;
    used_quantity BIGINT;
BEGIN

    SELECT l."quarantinedQty", r."status"::TEXT
    INTO original_quantity, receipt_status
    FROM "ProcurementGoodsReceiptLine" l
    JOIN "ProcurementGoodsReceipt" r
      ON r."id" = l."receiptId"
    WHERE l."id" = NEW."receiptLineId"
    FOR UPDATE OF l;

    IF NOT FOUND OR receipt_status <> 'POSTED' THEN
        RAISE EXCEPTION 'Posted receipt evidence required';
    END IF;

    SELECT COALESCE(SUM("quantity"),0)
    INTO used_quantity
    FROM "ProcurementDisposition"
    WHERE "receiptLineId" = NEW."receiptLineId";

    IF used_quantity + NEW."quantity" > original_quantity THEN
        RAISE EXCEPTION 'Quarantine disposition entitlement exceeded';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r12_disposition_entitlement_trigger
BEFORE INSERT ON "ProcurementDisposition"
FOR EACH ROW
EXECUTE FUNCTION r12_disposition_entitlement();
