import {clientRegister,withOpenings} from './opening-khata';
import {financeItems} from './finance-items';
import {compareBooks} from './simple-finance';
import {runtimeSetting} from './runtime-configuration';
import {Logger} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {Db} from './db';
import {enrichRetailBalances} from './retail-availability';

type Tx=Prisma.TransactionClient;
type Row=Record<string,any>;

const logger=new Logger('BusinessOverview');

function money(value:unknown){

 if(value===null||value===undefined)return '0.00';

 return new Prisma.Decimal(String(value)).toFixed(2);
}

function paisa(value:bigint){

 return new Prisma.Decimal(value.toString())
  .div(100).toFixed(2);
}

function snapshot<T>(
 db:Db,
 work:(tx:Tx)=>Promise<T>
){

 return db.$transaction(work,{
  isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
  maxWait:15000,
  timeout:45000
 });
}

async function section<T>(
 name:string,
 work:()=>Promise<T>
){

 try{

  return {
   status:'AVAILABLE',
   observedAt:new Date().toISOString(),
   data:await work()
  };

 }catch(error){

  logger.warn(
   name+' summary unavailable ('+
   (error instanceof Error?error.name:'unknown')+')'
  );

  return {
   status:'UNAVAILABLE',
   observedAt:new Date().toISOString(),
   data:null,
   message:name+' data could not be reconciled or loaded'
  };
 }
}

async function retail(
 tx:Tx,
 from:Date,
 to:Date,
 previousFrom:Date,
 offsetMinutes:number
){

 const current=await tx.posSale.aggregate({
  where:{status:'ACCEPTED',soldAt:{gte:from,lt:to}},
  _count:{_all:true},
  _sum:{total:true}
 });

 const previous=await tx.posSale.aggregate({
  where:{status:'ACCEPTED',soldAt:{gte:previousFrom,lt:from}},
  _count:{_all:true},
  _sum:{total:true}
 });

 const units=await tx.posSaleLine.aggregate({
  where:{
   sale:{status:'ACCEPTED',soldAt:{gte:from,lt:to}}
  },
  _sum:{quantity:true}
 });

 const returns=await tx.posReturnLine.aggregate({
  where:{
   return:{status:'APPROVED',createdAt:{gte:from,lt:to}}
  },
  _sum:{quantity:true,refundAmount:true}
 });

 const returnCount=await tx.posReturn.count({
  where:{status:'APPROVED',createdAt:{gte:from,lt:to}}
 });

 const branches=await tx.$queryRaw<Row[]>`
  SELECT
   l.id AS "locationId",
   l.code,
   l.name,
   l.active,
   COUNT(s.id)::text AS "transactions",
   COALESCE(SUM(s.total),0)::text AS "gross"
  FROM "Location" l
  LEFT JOIN "PosSale" s
   ON s."locationId"=l.id
   AND s.status='ACCEPTED'
   AND s."soldAt">=${from}
   AND s."soldAt"<${to}
  GROUP BY l.id,l.code,l.name,l.active,l.type
  HAVING l.type='BRANCH' OR COUNT(s.id)>0
  ORDER BY COALESCE(SUM(s.total),0) DESC,l.code
 `;

 const trend=await tx.$queryRaw<Row[]>`
  SELECT
   TO_CHAR("soldAt" + (${offsetMinutes}::int * interval '1 minute'),'YYYY-MM-DD') AS "day",
   COUNT(*)::text AS "transactions",
   COALESCE(SUM(total),0)::text AS "gross"
  FROM "PosSale"
  WHERE status='ACCEPTED'
   AND "soldAt">=${from}
   AND "soldAt"<${to}
  GROUP BY 1
  ORDER BY "day"
 `;

 return {
  gross:money(current._sum.total),
  transactions:current._count._all,
  previousGross:money(previous._sum.total),
  previousTransactions:previous._count._all,
  units:units._sum.quantity??0,
  approvedReturns:returnCount,
  approvedReturnUnits:returns._sum.quantity??0,
  approvedReturnAmount:money(returns._sum.refundAmount),
  branches,
  trend
 };
}

async function wholesale(
 tx:Tx,
 from:Date,
 to:Date,
 previousFrom:Date,
 offsetMinutes:number
){

 const current=await tx.wholesaleInvoice.aggregate({
  where:{createdAt:{gte:from,lt:to}},
  _count:{_all:true},
  _sum:{total:true}
 });

 const previous=await tx.wholesaleInvoice.aggregate({
  where:{createdAt:{gte:previousFrom,lt:from}},
  _count:{_all:true},
  _sum:{total:true}
 });

 const units=await tx.wholesaleInvoiceLine.aggregate({
  where:{invoice:{createdAt:{gte:from,lt:to}}},
  _sum:{quantity:true}
 });

 const statuses=await tx.wholesaleOrder.groupBy({
  by:['status'],
  _count:{_all:true}
 });

 const customers=await tx.wholesaleCustomer.count({
  where:{active:true}
 });

 const trend=await tx.$queryRaw<Row[]>`
  SELECT
   TO_CHAR("createdAt" + (${offsetMinutes}::int * interval '1 minute'),'YYYY-MM-DD') AS "day",
   COALESCE(SUM(total),0)::text AS "gross"
  FROM "WholesaleInvoice"
  WHERE "createdAt">=${from} AND "createdAt"<${to}
  GROUP BY 1
  ORDER BY "day"
 `;

 const packing=await tx.$queryRaw<Row[]>`
  SELECT
   COUNT(*)::text AS "events",
   COUNT(DISTINCT i.id)::text AS "packedInvoices",
   COALESCE(SUM(
    (a."after"->'composition'->>'cartonCount')::numeric
   ),0)::text AS "cartons",
   COALESCE(SUM(
    (a."after"->'composition'->>'cartonPairs')::numeric
   ),0)::text AS "cartonPairs",
   COALESCE(SUM(
    (a."after"->'composition'->>'loosePairs')::numeric
   ),0)::text AS "loosePairs"
  FROM "AuditLog" a
  JOIN "WholesaleInvoice" i
   ON i.id::text=a."after"->>'invoiceId'
  WHERE a.action='WHOLESALE_PACKING_DISPATCHED'
   AND a."entityType"='WholesaleOrder'
   AND i."createdAt">=${from}
   AND i."createdAt"<${to}
 `;

 const breakdown=packing[0];

 return {
  gross:money(current._sum.total),
  invoices:current._count._all,
  previousGross:money(previous._sum.total),
  units:units._sum.quantity??0,
  customers,
  statuses:statuses.map(row=>({
   status:row.status,count:row._count._all
  })),
  trend,
  packing:breakdown.events===breakdown.packedInvoices
   ?breakdown:null
 };
}

async function receivables(tx:Tx){

 const rows=await tx.$queryRaw<Row[]>`
  SELECT

   COUNT(*)::text AS "rowCount",
   COUNT(DISTINCT i.id)::text AS "invoiceCount",

   COUNT(*) FILTER (
    WHERE NOT COALESCE(
     s."invoiceId" IS NOT NULL
     AND s."invoiceTotal"=i.total
     AND s."creditNotes">=0
     AND s."netInvoiceTotal">=0
     AND s."netInvoiceTotal"=
      s."invoiceTotal"-s."creditNotes"
     AND s."verifiedPayments">=0
     AND s."pendingPayments">=0
     AND s."rejectedPayments">=0
     AND s."recordedPayments"=
      s."verifiedPayments"+s."pendingPayments"+s."rejectedPayments"
     AND s."appliedCustomerCredit">=0
     AND s."customerCreditIssued">=0
     AND s."customerCreditIssued"<=s."creditNotes"
     AND s."outstanding">=0
     AND s."pendingPayments"<=s."outstanding"
     AND s."outstanding"=
      s."netInvoiceTotal"-s."verifiedPayments"
      -s."appliedCustomerCredit"+s."customerCreditIssued",
     FALSE
    )
   )::text AS "invalidRows",

   COALESCE(SUM(s."outstanding"),0)::text AS "outstanding",

   COALESCE(SUM(s."outstanding") FILTER (
    WHERE i."dueAt"<CURRENT_TIMESTAMP
   ),0)::text AS "overdue",

   COALESCE(SUM(s."pendingPayments"),0)::text AS "pendingPayments",

   COALESCE(SUM(s."verifiedPayments"),0)::text AS "verifiedPayments"

  FROM "WholesaleInvoice" i
  LEFT JOIN "WholesaleInvoiceSettlementSummary" s
   ON s."invoiceId"=i.id
 `;

 const row=rows[0];

 if(Number(row.invalidRows)!==0||
    row.rowCount!==row.invoiceCount){

  return {
   reconciled:false,
   invalidRows:row.invalidRows,
   outstanding:null,
   overdue:null,
   pendingPayments:null,
   verifiedPayments:null
  };
 }

 return {...row,reconciled:true};
}

async function inventory(tx:Tx){

 const locations=await tx.location.findMany({
  select:{id:true,code:true,name:true,type:true,active:true},
  orderBy:{code:'asc'}
 });

 const balances=await tx.stockBalance.findMany({
  select:{
   locationId:true,
   variantId:true,
   onHand:true,
   reservedOnline:true,
   reservedOffline:true,
   reservedReplenish:true,
   quarantined:true,
   safetyBuffer:true
  },
  take:50001
 });

 if(balances.length>50000){
  throw new Error('Inventory summary capacity exceeded');
 }

 const byLocation=new Map(locations.map(location=>[
  location.id,{
   ...location,
   physical:0,
   retailAvailable:0,
   wholesaleAvailable:0,
   wholesaleOwned:0,
   nonTradeOwned:0,
   reserved:0,
   quarantined:0,
   integrityExceptions:0,
   lowRetailRows:0
  }
 ]));

 for(let offset=0;offset<balances.length;offset+=4000){

  const enriched=await enrichRetailBalances(
   tx,balances.slice(offset,offset+4000)
  );

  for(const row of enriched){

   const location=byLocation.get(row.locationId);

   if(!location)continue;

   location.physical+=row.onHand;
   location.wholesaleOwned+=row.wholesaleOwned;
   location.nonTradeOwned+=row.nonTradeOwned;
   location.reserved+=row.reservedOnline+
    row.reservedOffline+row.reservedReplenish;
   location.quarantined+=row.quarantined;

   if(!row.integrityValid){
    location.integrityExceptions++;
    continue;
   }

   if(location.active){
    location.retailAvailable+=row.retailAvailable;
    location.wholesaleAvailable+=row.wholesaleAvailable;

    if(
     location.type==='BRANCH'&&
     row.tradeEligible&&
     row.retailAvailable<=row.safetyBuffer
    ){
     location.lowRetailRows++;
    }
   }
  }
 }

 const rows=[...byLocation.values()];

 const totals=rows.reduce((out,row)=>{

  for(const key of [
   'physical','retailAvailable','wholesaleAvailable',
   'wholesaleOwned','nonTradeOwned','reserved',
   'quarantined','integrityExceptions','lowRetailRows'
  ] as const){

   out[key]+=row[key];
  }

  return out;

 },{
  physical:0,
  retailAvailable:0,
  wholesaleAvailable:0,
  wholesaleOwned:0,
  nonTradeOwned:0,
  reserved:0,
  quarantined:0,
  integrityExceptions:0,
  lowRetailRows:0
 });

 const products=await tx.product.count({
  where:{
   active:true,
   enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY']}
  }
 });

 const skus=await tx.productVariant.count({
  where:{
   active:true,
   product:{
    active:true,
    enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY']}
   }
  }
 });

 const cartons=await tx.enterpriseAssortment.count({
  where:{
   active:true,
   policy:{in:['FULL_CARTON','FULL_ASSORTMENT']}
  }
 });

 return {
  ...totals,
  activeLocations:locations.filter(row=>row.active).length,
  products,skus,cartons,
  locations:rows
 };
}

async function valuation(tx:Tx){

 const control=await tx.inventoryCostControl.findUnique({
  where:{id:'GLOBAL'}
 });

 const rows=await tx.$queryRaw<Row[]>`
  SELECT
   COUNT(*)::text AS "skuLocationRows",
   COALESCE(SUM("inventoryValue"),0)::text AS "recordedValue",
   COALESCE(SUM("physicalQuantity"),0)::text AS "physicalUnits",
   COALESCE(SUM("valuedQuantity"),0)::text AS "valuedUnits",
   COUNT(*) FILTER (
    WHERE "status" IN ('UNVALUED','QUANTITY_MISMATCH')
   )::text AS "unreconciledRows"
  FROM "InventoryCostReconciliation"
 `;

 return {
  ...rows[0],
  enabled:control?.enabled===true,
  method:control?.method??'WEIGHTED_AVERAGE',
  historicalCoverageComplete:false
 };
}

async function aging(tx:Tx){

 const cutoff=new Date(Date.now()-90*86400000);

 const rows=await tx.$queryRaw<Row[]>`
  WITH candidates AS (
   SELECT
    b."onHand",
    v.cost
   FROM "StockBalance" b
   JOIN "Location" l ON l.id=b."locationId"
   JOIN "ProductVariant" v ON v.id=b."variantId"
   JOIN "Product" p ON p.id=v."productId"
   WHERE b."onHand">0
    AND l.active=TRUE
    AND l.type='BRANCH'
    AND p."enterpriseItemClass" IN ('FOOTWEAR','ACCESSORY')
    AND EXISTS (
     SELECT 1 FROM "StockMovement" m
     WHERE m."locationId"=b."locationId"
      AND m."variantId"=b."variantId"
      AND m."quantityDelta">0
      AND m.type IN (
       'OPENING_BALANCE','SUPPLIER_RECEIPT',
       'TRANSFER_RECEIPT','SALE_RETURN','ADJUSTMENT'
      )
      AND m."createdAt"<=${cutoff}
    )
    AND NOT EXISTS (
     SELECT 1
     FROM "PosSaleLine" item
     JOIN "PosSale" s ON s.id=item."saleId"
     WHERE item."variantId"=b."variantId"
      AND s."locationId"=b."locationId"
      AND s.status='ACCEPTED'
      AND s."soldAt">=${cutoff}
    )
  )
  SELECT
   COUNT(*)::text AS "candidateRows",
   COALESCE(SUM("onHand"),0)::text AS "units",
   COALESCE(SUM("onHand"*cost),0)::text AS "estimatedCost",
   COUNT(*) FILTER (WHERE cost IS NULL)::text AS "unknownCostRows"
  FROM candidates
 `;

 return {...rows[0],thresholdDays:90,estimated:true};
}

async function procurement(
 tx:Tx,
 from:Date,
 to:Date
){

 const execution=await tx.procurementOrderExecution.groupBy({
  by:['status'],
  _count:{_all:true}
 });

 const requisitions=await tx.procurementRequisition.aggregate({
  where:{
   purchaseOrderId:null,
   status:{in:['DRAFT','SUBMITTED','MANAGER_APPROVED','APPROVED']}
  },
  _count:{_all:true},
  _sum:{estimatedTotal:true}
 });

 const ordered=await tx.procurementOrderExecution.aggregate({
  where:{
   issuedAt:{gte:from,lt:to},
   status:{in:['ISSUED','PARTIALLY_RECEIVED','RECEIVED','CLOSED']}
  },
  _count:{_all:true},
  _sum:{approvedTotal:true}
 });

 const receipts=await tx.procurementGoodsReceiptLine.aggregate({
  where:{
   receipt:{status:'POSTED',postedAt:{gte:from,lt:to}}
  },
  _sum:{acceptedQty:true}
 });

 const commitments=await tx.$queryRaw<Row[]>`
  SELECT
   COUNT(DISTINCT p.id)::text AS "openOrders",
   COALESCE(SUM(
    GREATEST(l."orderedQty"-l."receivedQty",0)
   ),0)::text AS "outstandingPairs",
   COALESCE(SUM(
    GREATEST(l."orderedQty"-l."receivedQty",0)*l."unitCost"
   ),0)::text AS "remainingLineValue",
   COUNT(*) FILTER (
    WHERE l."receivedQty">l."orderedQty"
     OR l."receivedQty"<0
     OR l."orderedQty"<0
   )::text AS "invalidRows"
  FROM "PurchaseOrderLine" l
  JOIN "PurchaseOrder" p ON p.id=l."orderId"
  JOIN "ProcurementOrderExecution" e ON e."orderId"=p.id
  WHERE p.status='SUBMITTED'
   AND e.status IN ('ISSUED','PARTIALLY_RECEIVED')
 `;

 const legacy=await tx.purchaseOrder.count({
  where:{status:'SUBMITTED',procurementExecution:{is:null}}
 });

 const overdue=await tx.procurementOrderExecution.count({
  where:{
   status:{in:['ISSUED','PARTIALLY_RECEIVED']},
   promisedDeliveryAt:{lt:new Date()}
  }
 });

 const claims=await tx.procurementSupplierClaim.count({
  where:{
   status:{in:[
    'OPEN','APPROVED','RETURN_PENDING','RETURNED','SUPPLIER_ACCEPTED'
   ]}
  }
 });

 const suppliers=await tx.supplier.count({
  where:{active:true,procurementBlocked:false}
 });

 return {
  statuses:execution.map(row=>({
   status:row.status,count:row._count._all
  })),
  requisitions:requisitions._count._all,
  estimatedRequisitionValue:money(requisitions._sum.estimatedTotal),
  issuedOrders:ordered._count._all,
  issuedValue:money(ordered._sum.approvedTotal),
  acceptedReceiptPairs:receipts._sum.acceptedQty??0,
  commitments:commitments[0],
  legacyOpenOrders:legacy,
  overdueOrders:overdue,
  unresolvedClaims:claims,
  activeSuppliers:suppliers
 };
}

async function payables(tx:Tx){

 const rows=await tx.$queryRaw<Row[]>`
  SELECT
   COUNT(*)::text AS "recognizedDocuments",
   COUNT(*) FILTER (
    WHERE "outstandingPayable"<0
     OR "outstandingPayable" IS NULL
   )::text AS "invalidDocuments",
   COALESCE(SUM("outstandingPayable"),0)::text AS "outstanding"
  FROM "R12F5DPayableRegister"
 `;

 const row=rows[0];

 return {
  ...row,
  outstanding:Number(row.invalidDocuments)===0
   ?row.outstanding:null,
  basis:'RECOGNIZED_SUPPLIER_AND_LANDED_COST_PAYABLES'
 };
}

async function cash(tx:Tx){

 const raw=runtimeSetting('R12_ACCOUNTING_ACCOUNT_MAP');
 const classification=runtimeSetting('R12_STATEMENT_ACCOUNT_CLASS_MAP');

 if(!raw||!classification){

  return {
   available:false,
   reason:'Approved cash account mappings are not configured',
   cash:null,bank:null
  };
 }

 const configuration=JSON.parse(raw);
 const classes=JSON.parse(classification);

 const rows=await tx.$queryRaw<Row[]>`
  SELECT
   j."locationId",
   l."accountCode",
   COALESCE(SUM(l.debit-l.credit),0)::text AS "balance"
  FROM "FinanceJournal" j
  JOIN "FinanceJournalLine" l ON l."journalId"=j.id
  WHERE j.status='POSTED'
  GROUP BY j."locationId",l."accountCode"
 `;

 const locationIds=[...new Set(rows.map(row=>String(row.locationId)))];

 let cashBalance=new Prisma.Decimal(0);
 let bankBalance=new Prisma.Decimal(0);
 let missing=0;

 for(const locationId of locationIds){

  const mapping=configuration?.[locationId];

  const cashCodes=[
   mapping?.RETAIL_CASH,
   mapping?.PETTY_CASH
  ];

  const bankCode=mapping?.RETAIL_SETTLEMENT_BANK;

  const codes=[...cashCodes,bankCode];

  if(
   codes.some(code=>typeof code!=='string'||
    !/^[A-Za-z0-9_-]{2,32}$/.test(code)||
    classes?.[code]!=='ASSET'
   )||
   new Set(codes.map(String)).size!==3
  ){

   missing++;
   continue;
  }

  for(const row of rows.filter(r=>r.locationId===locationId)){

   if(cashCodes.includes(row.accountCode)){
    cashBalance=cashBalance.plus(row.balance);
   }

   if(row.accountCode===bankCode){
    bankBalance=bankBalance.plus(row.balance);
   }
  }
 }

 const available=locationIds.length>0&&missing===0;

 return {
  available,
  ledgerLocations:locationIds.length,
  missingMappings:missing,
  cash:available?cashBalance.toFixed(2):null,
  bank:available?bankBalance.toFixed(2):null,
  reason:available?null:'Posted balances or approved mappings are incomplete',
  basis:'MAPPED_RETAIL_CASH_PETTY_CASH_AND_SETTLEMENT_BANK'
 };
}

async function workforce(tx:Tx){

 const statuses=await tx.hrEmployee.groupBy({
  by:['status'],
  _count:{_all:true}
 });

 const leave=await tx.hrLeaveApplication.count({
  where:{r13b_LeaveDecision_applicationId:{is:null}}
 });

 const latest=await tx.hrPayrollAuthorization.findFirst({
  include:{period:true},
  orderBy:[
   {period:{startsOn:'desc'}},
   {createdAt:'desc'}
  ]
 });

 let payroll=null;

 if(latest){

  const payments=await tx.hrPayrollSalaryPayment.aggregate({
   where:{authorizationId:latest.id},
   _sum:{amountPaisa:true}
  });

  const paid=payments._sum.amountPaisa??0n;

  const reconciled=
   latest.grossPaisa>=0n&&
   latest.deductionPaisa>=0n&&
   latest.netPaisa>=0n&&
   latest.grossPaisa-latest.deductionPaisa===latest.netPaisa&&
   paid>=0n&&paid<=latest.netPaisa;

  payroll={
   year:latest.period.year,
   month:latest.period.month,
   reconciled,
   authorizedGross:paisa(latest.grossPaisa),
   authorizedNet:paisa(latest.netPaisa),
   recordedPayments:paisa(paid),
   outstanding:reconciled?paisa(latest.netPaisa-paid):null
  };
 }

 return {
  statuses:statuses.map(row=>({
   status:row.status,count:row._count._all
  })),
  pendingLeaveApplications:leave,
  payroll
 };
}

async function operations(tx:Tx){

 const requests=await tx.replenishmentRequest.aggregate({
  where:{status:'REQUESTED',transferId:null},
  _count:{_all:true},
  _sum:{quantity:true}
 });

 // Pending cashier drafts are demand only, not stock reserved or committed;
 // once decided, their native transfer is the sole fulfillment record.
 const pending=await tx.$queryRaw<Row[]>`
  WITH drafts AS (
   SELECT e.payload, e."eventType"
   FROM "IntegrationEvent" e
   WHERE e.source='R22_BRANCH_REQUEST_DRAFT'
    AND NOT EXISTS(SELECT 1 FROM "IntegrationEvent" d
      WHERE d."idempotencyKey"='r22b:decision:'||e."eventType")
  )
  SELECT COUNT(*) FILTER (WHERE COALESCE(payload->'transfer'->>'stockChannel','')<>'NON_TRADE')::int AS "tradeDrafts",
   COUNT(*) FILTER (WHERE payload->'transfer'->>'stockChannel'='NON_TRADE')::int AS "operationalDrafts",
   COALESCE(SUM((SELECT SUM((line->>'quantity')::bigint) FROM jsonb_array_elements(payload->'transfer'->'items') AS line))
    FILTER (WHERE COALESCE(payload->'transfer'->>'stockChannel','')<>'NON_TRADE'),0)::text AS "draftPairs"
  FROM drafts
 `;
 const native=await tx.$queryRaw<Row[]>`
  WITH branch_transfers AS (
   SELECT t.id,t.status,EXISTS(SELECT 1 FROM "IntegrationEvent" e
     WHERE e.source='TRANSFER_CREATE' AND e."eventType"=t.id::text AND e.payload->>'stockChannel'='NON_TRADE') AS operational
   FROM "StockTransfer" t JOIN "Location" l ON l.id=t."destinationId" AND l.type='BRANCH'
   WHERE t.status IN ('REQUESTED','APPROVED','PICKING','DISPATCHED','PARTIALLY_RECEIVED')
  )
  SELECT COUNT(*) FILTER (WHERE status='REQUESTED' AND NOT operational)::int AS "pendingTradeTransfers",
   COUNT(*) FILTER (WHERE status='REQUESTED' AND operational)::int AS "pendingOperationalTransfers",
   COUNT(*) FILTER (WHERE status IN ('APPROVED','PICKING'))::int AS "approvedTransfers",
   COALESCE(SUM((SELECT SUM(i."requestedQty") FROM "StockTransferItem" i WHERE i."transferId"=t.id))
    FILTER (WHERE status='REQUESTED' AND NOT operational),0)::text AS "transferPairs"
  FROM branch_transfers t
 `;
 const transfers=await tx.stockTransfer.count({
  where:{status:{in:['DISPATCHED','PARTIALLY_RECEIVED']}}
 });

 const counts=await tx.stockCount.count({
  where:{status:'OPEN'}
 });

 const expenses=await tx.$queryRaw<Row[]>`
  SELECT COUNT(*)::text AS "pendingExpenses"
  FROM "R12ExpenseRegister"
  WHERE status IN ('PENDING','APPROVED')
 `;

 return {
  pendingBranchRequests:requests._count._all+pending[0].tradeDrafts+native[0].pendingTradeTransfers,
  requestedPairs:(BigInt(requests._sum.quantity??0)+BigInt(pending[0].draftPairs)+BigInt(native[0].transferPairs)).toString(),
  pendingManagerReviews:pending[0].tradeDrafts,
  pendingOperationalManagerReviews:pending[0].operationalDrafts,
  pendingWarehouseApprovals:native[0].pendingTradeTransfers,
  pendingOperationalWarehouseApprovals:native[0].pendingOperationalTransfers,
  legacyPendingRequests:requests._count._all,
  approvedBranchTransfers:native[0].approvedTransfers,
  inTransitTransfers:transfers,
  openPhysicalCounts:counts,
  pendingExpenses:expenses[0].pendingExpenses,
  pendingOperationalUsage:(await tx.$queryRaw<Row[]>`SELECT COUNT(*)::text AS count FROM "IntegrationEvent" e WHERE e.source='R22_OPERATIONAL_USAGE_REQUEST' AND NOT EXISTS(SELECT 1 FROM "IntegrationEvent" d WHERE d."idempotencyKey"='r22:usage:decision:'||e."eventType")`)[0].count
 };
}

export async function businessOverview(
 db:Db,
 from:Date,
 to:Date,
 calendar:'UTC'|'Asia/Karachi'='UTC'
){

 const startedAt=new Date().toISOString();
 const offsetMinutes=calendar==='Asia/Karachi'?300:0;

 const previousFrom=new Date(
  from.getTime()-(to.getTime()-from.getTime())
 );

 const [
  retailResult,
  wholesaleResult,
  inventoryResult,
  procurementResult
 ]=await Promise.all([
  section('Retail',()=>snapshot(db,tx=>retail(tx,from,to,previousFrom,offsetMinutes))),
  section('Wholesale',()=>snapshot(db,tx=>wholesale(tx,from,to,previousFrom,offsetMinutes))),
  section('Inventory',()=>snapshot(db,inventory)),
  section('Procurement',()=>snapshot(db,tx=>procurement(tx,from,to)))
 ]);

 const [
  receivablesResult,
  payablesResult,
  valuationResult,
  agingResult
 ]=await Promise.all([
  section('Wholesale receivables',()=>snapshot(db,receivables)),
  section('Recognized payables',()=>snapshot(db,payables)),
  section('Inventory valuation',()=>snapshot(db,valuation)),
  section('Inventory aging',()=>snapshot(db,aging))
 ]);

 const [
  cashResult,
  workforceResult,
  operationsResult
 ]=await Promise.all([
  section('Mapped liquidity',()=>snapshot(db,cash)),
  section('Workforce',()=>snapshot(db,workforce)),
  section('Operations',()=>snapshot(db,operations))
 ]);

 return {
  schemaVersion:1,
  currency:'PKR',
  period:{
   from:from.toISOString(),
   toExclusive:to.toISOString(),
   previousFrom:previousFrom.toISOString(),
   previousToExclusive:from.toISOString(),
   timezone:calendar
  },
  startedAt,
  generatedAt:new Date().toISOString(),
  sections:{
   retail:retailResult,
   wholesale:wholesaleResult,
   inventory:inventoryResult,
   procurement:procurementResult,
   receivables:receivablesResult,
   payables:payablesResult,
   valuation:valuationResult,
   aging:agingResult,
   cash:cashResult,
   workforce:workforceResult,
   operations:operationsResult
  }
 };
}

// Per-request owner snapshot. The three comparisons must see the same committed state.
export function simpleFinanceSnapshot(db:Db,side?:'customers'|'suppliers'){
 return snapshot(db,async tx=>{
  const config=runtimeSetting('R12_ACCOUNTING_ACCOUNT_MAP');
  const classes=runtimeSetting('R12_STATEMENT_ACCOUNT_CLASS_MAP');
  const sites=await tx.location.findMany({select:{id:true,code:true,active:true},orderBy:{code:'asc'}});
  const rows=await tx.$queryRaw<{site:string;code:string;balance:string;sample:string}[]>`
   SELECT j."locationId"::text AS site,l."accountCode" AS code,
    SUM(l.debit-l.credit)::text AS balance,
    SUM(CASE WHEN j."sourceType" IN ('WF_TEST_GL_04','WF_TEST_GL_04_ACCOUNTS_RECEIVABLE','WF_TEST_GL_04_ACCOUNTS_PAYABLE')
     THEN l.debit-l.credit ELSE 0 END)::text AS sample
   FROM "FinanceJournal" j JOIN "FinanceJournalLine" l ON l."journalId"=j.id
   WHERE j.status='POSTED' GROUP BY j."locationId",l."accountCode"
  `;
  const funds=await tx.$queryRaw<{site:string;amount:string}[]>`
   SELECT id::text AS site,r12_petty_cash_balance(id)::text AS amount FROM "Location"
  `;
  const [integrity]=await tx.$queryRaw<{bad:number}[]>`
   SELECT COUNT(*)::int AS bad FROM "R12FinancialJournalIntegrity"
   WHERE status='POSTED' AND "integrityStatus" IS DISTINCT FROM 'BALANCED'
  `;
  const ar:Row=await receivables(tx);
  const ap:Row=await payables(tx);
  const comparison=compareBooks(sites,rows,funds,JSON.parse(config||'{}'),JSON.parse(classes||'{}'),
   ar.reconciled?ar.outstanding:null,ap.outstanding,integrity.bad);
  const detail=side&&comparison.checks.length===3
   ?await financeItems(tx,side,comparison.checks[side==='customers'?0:1].register):null;
  const {entries}=await clientRegister(tx);
  const checks=comparison.checks.map((c,i)=>{
   const x=withOpenings(i<2?entries:[],i===0,c.register);
   return {...c,opening:x.opening,gap:c.gap===null?null:new Prisma.Decimal(c.gap).minus(x.opening).toFixed(2)};
  });
  const extended=detail?.items&&side?{items:[...withOpenings(entries,side==='customers',null).rows,...detail.items]}:detail;
  return {...comparison,checks,detail:extended,generatedAt:new Date().toISOString()};
 });
}

// Current obligations across all sites. Follow the same rules as the overview cards.
export function overdueRegister(db:Db,kind:'orders'|'invoices',page:number){
 return snapshot(db,async tx=>{
  const limit=25,offset=(page-1)*limit;
  type Due={reference:string;party:string;site:string;due:Date;amount:string;detail:string};
  if(kind==='orders'){
   const now=new Date();
   const count=await tx.procurementOrderExecution.count({where:{
    status:{in:['ISSUED','PARTIALLY_RECEIVED']},promisedDeliveryAt:{lt:now}
   }});
   const rows=await tx.$queryRaw<Due[]>`
    SELECT p.reference AS reference,s.name AS party,l.code AS site,e."promisedDeliveryAt" AS due,
     e."approvedTotal"::text AS amount,e.status::text AS detail
    FROM "ProcurementOrderExecution" e JOIN "PurchaseOrder" p ON p.id=e."orderId"
    JOIN "Supplier" s ON s.id=p."supplierId" JOIN "Location" l ON l.id=p."warehouseId"
    WHERE e.status IN ('ISSUED','PARTIALLY_RECEIVED') AND e."promisedDeliveryAt"<${now}
    ORDER BY e."promisedDeliveryAt",e.id LIMIT ${limit} OFFSET ${offset}`;
   return {count,rows,total:null};
  }
  const ar=await receivables(tx);
  if(!ar.reconciled)return {error:'Review wholesale balances before using the overdue list.'};
  const [summary]=await tx.$queryRaw<{n:number}[]>`
   SELECT COUNT(*)::int AS n FROM "WholesaleInvoice" i
   JOIN "WholesaleInvoiceSettlementSummary" s ON s."invoiceId"=i.id
   WHERE s.outstanding>0 AND i."dueAt"<CURRENT_TIMESTAMP`;
  const rows=await tx.$queryRaw<Due[]>`
   SELECT i."invoiceNumber" AS reference,c."businessName" AS party,l.code AS site,i."dueAt" AS due,
    s.outstanding::text AS amount,s."pendingPayments"::text AS detail
   FROM "WholesaleInvoice" i JOIN "WholesaleInvoiceSettlementSummary" s ON s."invoiceId"=i.id
   JOIN "WholesaleOrder" o ON o.id=i."orderId" JOIN "Location" l ON l.id=o."warehouseId"
   JOIN "WholesaleCustomer" c ON c.id=i."customerId"
   WHERE s.outstanding>0 AND i."dueAt"<CURRENT_TIMESTAMP
   ORDER BY i."dueAt",i.id LIMIT ${limit} OFFSET ${offset}`;
  return {count:summary.n,rows,total:ar.overdue};
 });
}
