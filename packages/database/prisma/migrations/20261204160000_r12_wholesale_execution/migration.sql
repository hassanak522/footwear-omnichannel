-- AlterTable
ALTER TABLE "WholesaleOrder" ADD COLUMN     "committedCreditDays" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "confirmedAt" TIMESTAMP(3),
ADD COLUMN     "confirmedById" UUID,
ADD COLUMN     "paymentTerms" TEXT NOT NULL DEFAULT 'IMMEDIATE';

-- CreateTable
CREATE TABLE "WholesaleAllocation" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "orderLineId" UUID NOT NULL,
    "reservedQty" INTEGER NOT NULL,
    "dispatchedQty" INTEGER NOT NULL DEFAULT 0,
    "releasedQty" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WholesaleAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WholesaleInvoice" (
    "id" UUID NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "requestId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "total" DECIMAL(12,2) NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WholesaleInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WholesaleInvoiceLine" (
    "id" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "orderLineId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL(12,2) NOT NULL,
    "unitCost" DECIMAL(12,2),
    "lineTotal" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "WholesaleInvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WholesalePayment" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "receiptNumber" TEXT NOT NULL,
    "invoiceId" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "recordedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WholesalePayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WholesaleAllocation_orderLineId_key" ON "WholesaleAllocation"("orderLineId");

-- CreateIndex
CREATE INDEX "WholesaleAllocation_orderId_idx" ON "WholesaleAllocation"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "WholesaleInvoice_invoiceNumber_key" ON "WholesaleInvoice"("invoiceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "WholesaleInvoice_requestId_key" ON "WholesaleInvoice"("requestId");

-- CreateIndex
CREATE INDEX "WholesaleInvoice_customerId_dueAt_idx" ON "WholesaleInvoice"("customerId", "dueAt");

-- CreateIndex
CREATE INDEX "WholesaleInvoice_orderId_createdAt_idx" ON "WholesaleInvoice"("orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WholesaleInvoiceLine_invoiceId_orderLineId_key" ON "WholesaleInvoiceLine"("invoiceId", "orderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "WholesalePayment_requestId_key" ON "WholesalePayment"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "WholesalePayment_receiptNumber_key" ON "WholesalePayment"("receiptNumber");

-- CreateIndex
CREATE INDEX "WholesalePayment_invoiceId_createdAt_idx" ON "WholesalePayment"("invoiceId", "createdAt");

-- AddForeignKey
ALTER TABLE "WholesaleAllocation" ADD CONSTRAINT "WholesaleAllocation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "WholesaleOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleAllocation" ADD CONSTRAINT "WholesaleAllocation_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "WholesaleOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleInvoice" ADD CONSTRAINT "WholesaleInvoice_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "WholesaleOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleInvoice" ADD CONSTRAINT "WholesaleInvoice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "WholesaleCustomer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleInvoice" ADD CONSTRAINT "WholesaleInvoice_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleInvoiceLine" ADD CONSTRAINT "WholesaleInvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "WholesaleInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesaleInvoiceLine" ADD CONSTRAINT "WholesaleInvoiceLine_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "WholesaleOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesalePayment" ADD CONSTRAINT "WholesalePayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "WholesaleInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WholesalePayment" ADD CONSTRAINT "WholesalePayment_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Wholesale execution integrity.

ALTER TABLE "WholesaleAllocation"
ADD CONSTRAINT "WholesaleAllocation_quantity_check"
CHECK (
    "reservedQty" > 0
    AND "dispatchedQty" >= 0
    AND "releasedQty" >= 0
    AND "dispatchedQty" + "releasedQty" <= "reservedQty"
);

ALTER TABLE "WholesaleInvoice"
ADD CONSTRAINT "WholesaleInvoice_total_check"
CHECK ("total" > 0);

ALTER TABLE "WholesaleInvoiceLine"
ADD CONSTRAINT "WholesaleInvoiceLine_amount_check"
CHECK (
    "quantity" > 0
    AND "unitPrice" > 0
    AND "lineTotal" = "unitPrice" * "quantity"
);

ALTER TABLE "WholesalePayment"
ADD CONSTRAINT "WholesalePayment_amount_check"
CHECK (
    "amount" > 0
    AND "method" IN (
        'CASH',
        'BANK_TRANSFER',
        'CARD',
        'CHEQUE'
    )
);

ALTER TABLE "WholesaleOrder"
ADD CONSTRAINT "WholesaleOrder_payment_terms_check"
CHECK (
    "paymentTerms" IN ('IMMEDIATE', 'CREDIT')
    AND "committedCreditDays" BETWEEN 0 AND 365
);

CREATE FUNCTION wholesale_financial_history_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Wholesale financial history is immutable';
END;
$$;

CREATE TRIGGER wholesale_invoice_immutable
BEFORE UPDATE OR DELETE ON "WholesaleInvoice"
FOR EACH ROW
EXECUTE FUNCTION wholesale_financial_history_immutable();

CREATE TRIGGER wholesale_invoice_line_immutable
BEFORE UPDATE OR DELETE ON "WholesaleInvoiceLine"
FOR EACH ROW
EXECUTE FUNCTION wholesale_financial_history_immutable();

CREATE TRIGGER wholesale_payment_immutable
BEFORE UPDATE OR DELETE ON "WholesalePayment"
FOR EACH ROW
EXECUTE FUNCTION wholesale_financial_history_immutable();
