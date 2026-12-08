BEGIN;

CREATE TABLE "WholesaleAssortmentSnapshot" (
    "orderId" UUID PRIMARY KEY
        REFERENCES "WholesaleOrder"("id")
        ON DELETE RESTRICT,

    "policies" JSONB NOT NULL,

    "createdById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK (jsonb_typeof("policies") = 'array')
);

CREATE TABLE "WholesaleDispatchDocument" (
    "invoiceId" UUID PRIMARY KEY
        REFERENCES "WholesaleInvoice"("id")
        ON DELETE RESTRICT,

    "deliveryChallanNumber" TEXT NOT NULL UNIQUE,

    "gatePassNumber" TEXT NOT NULL UNIQUE,

    "transportMode" TEXT NOT NULL,

    "carrierName" TEXT NOT NULL,

    "vehicleNumber" TEXT NOT NULL,

    "biltyReference" TEXT NOT NULL,

    "recipientName" TEXT NOT NULL,

    "deliveryAddress" TEXT NOT NULL,

    "documentSnapshot" JSONB NOT NULL,

    "createdById" UUID NOT NULL
        REFERENCES "User"("id")
        ON DELETE RESTRICT,

    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CHECK (
        "transportMode" IN (
            'SELF_COLLECTION',
            'OWN_VEHICLE',
            'THIRD_PARTY'
        )
    ),

    CHECK (length(trim("recipientName")) >= 3),

    CHECK (length(trim("deliveryAddress")) >= 5),

    CHECK (
        "transportMode" <> 'THIRD_PARTY'
        OR (
            length(trim("carrierName")) >= 3
            AND length(trim("biltyReference")) >= 3
        )
    ),

    CHECK (
        "transportMode" = 'SELF_COLLECTION'
        OR length(trim("vehicleNumber")) >= 3
    ),

    CHECK (
        jsonb_typeof("documentSnapshot") = 'object'
    )
);

CREATE FUNCTION r12_wholesale_commercial_evidence_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'Wholesale commercial evidence is immutable';
END;
$$;

CREATE TRIGGER r12_wholesale_assortment_snapshot_immutable
BEFORE UPDATE OR DELETE
ON "WholesaleAssortmentSnapshot"
FOR EACH ROW
EXECUTE FUNCTION
    r12_wholesale_commercial_evidence_immutable();

CREATE TRIGGER r12_wholesale_dispatch_document_immutable
BEFORE UPDATE OR DELETE
ON "WholesaleDispatchDocument"
FOR EACH ROW
EXECUTE FUNCTION
    r12_wholesale_commercial_evidence_immutable();

COMMIT;
