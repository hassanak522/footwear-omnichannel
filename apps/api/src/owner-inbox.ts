import {BadRequestException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {Db} from './db';

// Read models only. All decisions go back to the owning controller.
function sources(actor:string){
 return {
  purchase:Prisma.sql`
   SELECT o.id,o.reference ref,o."warehouseId" loc,o."createdAt" stamp,
    (e."commercialSnapshot"->>'createdById')::uuid maker,e."approvedTotal"::text amount,
    e.version, jsonb_build_object('Supplier',s.name,'Purpose',e.purpose,'Reason',e."commercialSnapshot"->>'reason',
    'Document',e."commercialSnapshot"->>'documentReference','Policy limit',e."commercialSnapshot"->>'policyLimit',
    'Payment days',e."paymentDays",'Advance %',e."advancePercentage"::text,
    'Order lines',(SELECT string_agg(concat(v.sku,' × ',l."orderedQty",' @ ',l."unitCost"),', ' ORDER BY v.sku)
     FROM "PurchaseOrderLine" l JOIN "ProductVariant" v ON v.id=l."variantId" WHERE l."orderId"=o.id)) details
   FROM "ProcurementOrderExecution" e JOIN "PurchaseOrder" o ON o.id=e."orderId"
   JOIN "Supplier" s ON s.id=o."supplierId"
   WHERE e.status='PREPARED' AND o.status='DRAFT' AND e."commercialSnapshot"->>'workflow'='RETAIL_DIRECT_V1'
    AND e."commercialSnapshot"->>'authorization'='OWNER_REQUIRED'`,
  supplier:Prisma.sql`
   SELECT p.id,p.reference ref,p."warehouseId" loc,p."createdAt" stamp,p."requestedById" maker,p.amount::text amount,
    jsonb_build_object('Supplier',s.name,'Invoice',i."invoiceNumber",'Invoice total',i."totalAmount"::text,
    'Invoice status',i.status,'Note',p.note) details
   FROM "SupplierPaymentRequest" p JOIN "SupplierInvoice" i ON i.id=p."invoiceId"
   JOIN "Supplier" s ON s.id=i."supplierId" WHERE p.status='PENDING'`,
  commercial:Prisma.sql`
   SELECT d.id,d.reference ref,d."locationId" loc,d."createdAt" stamp,d."recordedById" maker,d.amount::text amount,
    jsonb_build_object('Document type',d.kind,'Beneficiary',d.beneficiary,'Evidence',d."evidenceReference",
    'Event date',d."economicAt",'Note',d.note) details
   FROM "R12CommercialDocument" d JOIN "R12CommercialDocumentRegister" r ON r.id=d.id
   WHERE r.status='REGISTERED'`,
  expense:Prisma.sql`
   SELECT e.id,e."requestNumber" ref,e."locationId" loc,e."createdAt" stamp,e."requestedById" maker,e.amount::text amount,
    jsonb_build_object('Type',e.kind,'Category',e.category,'Method',e.method,'Beneficiary',e.beneficiary,
    'Document',e."documentReference",'Description',e.description) details
   FROM "R12ExpenseRequest" e WHERE NOT EXISTS(SELECT 1 FROM "R12ExpenseDecision" d WHERE d."requestId"=e.id)`,
  governance:Prisma.sql`
   SELECT g.id,g."documentReference" ref,g."locationId" loc,g."createdAt" stamp,g."requestedById" maker,g.amount::text amount,
    jsonb_build_object('Proposal',g.kind,'Category',g.category,'Month',g."monthStart",'Threshold',g."approvalThreshold"::text,
    'Expense',g."expenseId",'Count',g."countId",'Reason',g.reason) details
   FROM "R12ExpenseGovernanceRequest" g WHERE NOT EXISTS(
    SELECT 1 FROM "R12ExpenseGovernanceAction" a WHERE a."proposalId"=g.id AND a.stage='DECISION')`,
  accounting:Prisma.sql`
   SELECT r.id,r."eventType" ref,r."locationId" loc,r."createdAt" stamp,r."preparedById" maker,
    jsonb_build_object('Source',r."sourceId",'Event date',r."eventAt",'Preparation note',r.note) details
   FROM "R12AccountingPostingReview" r WHERE NOT EXISTS(
    SELECT 1 FROM "R12AccountingPostingDecision" d WHERE d."reviewId"=r.id)`,
  cash:Prisma.sql`
   SELECT c.id,c."shiftId"::text ref,c."locationId" loc,c."submittedAt" stamp,c."submittedById" maker,
    c.variance::text amount,c.status::text state,s."cashierId"=${actor}::uuid blocked,
    jsonb_build_object('Expected',c."expectedCash"::text,'Counted',c."countedCash"::text,
    'Difference',c.variance::text,'Cashier note',c."cashierNote",'Review note',c."reviewNote") details
   FROM "CashReconciliation" c JOIN "PosShift" s ON s.id=c."shiftId"
   WHERE c.status IN ('SUBMITTED','DISPUTED')`,
  valuation:Prisma.sql`
   SELECT a.id,a."documentReference" ref,a."locationId" loc,a."createdAt" stamp,a."requestedBy" maker,
    a."totalValue"::text amount,jsonb_build_object('SKU',v.sku,'Quantity',a.quantity,'Purpose',a.purpose,'Reason',a.reason) details
   FROM "InventoryValuationAuthorization" a JOIN "ProductVariant" v ON v.id=a."variantId"
   WHERE a.status='PENDING' AND a.purpose='POSITIVE_ADJUSTMENT'`,
  transfer:Prisma.sql`
   SELECT t.id,t."transferNumber" ref,t."destinationId" loc,t."updatedAt" stamp,NULL::uuid maker,t.status::text state,
    jsonb_build_object('From',src.code,'Dispatched',t."dispatchedAt",'Lines to check',
     string_agg(concat(v.sku,' outstanding ',i."dispatchedQty"-i."receivedQty"-i."damagedQty"-i."shortageQty",
     ', damaged ',i."damagedQty"),' / ' ORDER BY v.sku)) details
   FROM "StockTransfer" t JOIN "Location" src ON src.id=t."sourceId"
   JOIN "StockTransferItem" i ON i."transferId"=t.id JOIN "ProductVariant" v ON v.id=i."variantId"
   WHERE src.type IN ('BRANCH','WAREHOUSE') AND t.status IN ('PARTIALLY_RECEIVED','DISPATCHED')
    AND (i."damagedQty">0 OR i."dispatchedQty">i."receivedQty"+i."damagedQty"+i."shortageQty")
   GROUP BY t.id,src.code`,
  price:Prisma.sql`
   SELECT p.id,v.sku ref,NULL::uuid loc,p."createdAt" stamp,p."requestedById" maker,p."proposedPrice"::text amount,
    jsonb_build_object('Current price',v.price::text,'Proposed price',p."proposedPrice"::text,'Reason',p.reason) details
   FROM "PriceChangeRequest" p JOIN "ProductVariant" v ON v.id=p."variantId" WHERE p.status='PENDING'`,
  credit:Prisma.sql`
   SELECT c.id,c."businessName" ref,NULL::uuid loc,c."updatedAt" stamp,NULL::uuid maker,'ON HOLD' state,
    jsonb_build_object('Customer',c.code,'Hold reason',c."creditHoldReason",'Limit',c."creditLimit"::text,'Days',c."creditDays") details
   FROM "WholesaleCustomer" c WHERE c."creditHold"=true`,
  wholesaleReturn:Prisma.sql`
   SELECT r.id,r."returnNumber" ref,o."warehouseId" loc,(to_jsonb(r)->>'createdAt')::timestamp stamp,
    r."requestedById" maker,r."requestedCredit"::text amount,
    jsonb_build_object('Customer',o."customerName",'Invoice',i."invoiceNumber",'Reason',r.reason,'Evidence',r."documentReference") details
   FROM "WholesaleReturnRegister" r JOIN "WholesaleInvoice" i ON i.id=r."invoiceId"
   JOIN "WholesaleOrder" o ON o.id=i."orderId" WHERE r.status='PENDING'`,
  receipt:Prisma.sql`
   SELECT p."paymentId" id,p."receiptNumber" ref,p."warehouseId" loc,p."createdAt" stamp,p."recordedById" maker,
    p.amount::text amount,jsonb_build_object('Invoice',p."invoiceNumber",'Method',p.method,'Reference',p.reference) details
   FROM "WholesalePaymentSettlementRegister" p WHERE p."verificationStatus"='PENDING'`,
  refund:Prisma.sql`
   SELECT r.id,r."returnId"::text ref,r."locationId" loc,r."createdAt" stamp,r."requestedById" maker,r.amount::text amount,
    jsonb_build_object('Return',r."returnId",'Method',r.method,'Reference',r.reference) details
   FROM "RefundRecord" r WHERE r.status='REQUESTED'`,
  investigation:Prisma.sql`
   SELECT r.id,r.kind ref,r."locationId" loc,r."submittedAt" stamp,r."submittedById" maker,r.amount::text amount,
    r."paymentOperatorId"=${actor}::uuid blocked,r."refundAttemptId" refund,r."exchangeAttemptId" "exchange",
    jsonb_build_object('Shift',r."shiftId",'Proposed outcome',r."proposedOutcome",'Payment state',r."originalPaymentState",
    'Execution abandoned',r."executionAbandoned",'Reason',r.reason,'Evidence',r."evidenceReference") details
   FROM "PosPaymentReconciliation" r WHERE r.status='PENDING'`,
  finance:Prisma.sql`
   SELECT c.id,c."sourceType" ref,c."locationId" loc,c."createdAt" stamp,c."openedById" maker,c.status::text state,
    jsonb_build_object('Source',c."sourceId",'Summary',c.summary,'Assigned to',c."assignedToId") details
   FROM "FinanceExceptionCase" c WHERE c.status IN ('OPEN','INVESTIGATING')`
 };
}

export async function ownerInbox(db:Db,actor:string,category?:string,offset?:string){
 const skip=Number(offset??0);
 const available=Object.entries(sources(actor));
 const queries=available.filter(([key])=>!category||category===key);
 if(!queries.length||!Number.isSafeInteger(skip)||skip<0||skip>1000000||(!category&&skip)){
  throw new BadRequestException('Invalid approval page');
 }
 const batches:{key:string;rows:Record<string,unknown>[];more:boolean;failed?:boolean}[]=[];
 for(const [key,query] of queries){
  try{
   const result=await db.$queryRaw<Record<string,unknown>[]>`
    SELECT q.*,l.code location,u.name requester,COALESCE(q.maker=${actor}::uuid,false) AS "own"
    FROM (${query}) q LEFT JOIN "Location" l ON l.id=q.loc LEFT JOIN "User" u ON u.id=q.maker
    WHERE q.loc IS NULL OR l.type IN ('WAREHOUSE','BRANCH')
    ORDER BY q.stamp ASC NULLS LAST,q.id LIMIT 51 OFFSET ${skip}
   `;
   batches.push({key,rows:result.slice(0,50),more:result.length>50});
  }catch{
   batches.push({key,rows:[],more:false,failed:true});
  }
 }
 return {batches,checked:new Date().toISOString()};
}
