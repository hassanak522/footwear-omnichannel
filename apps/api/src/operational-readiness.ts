import {BadRequestException,ConflictException} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import {Prisma} from '@prisma/client';
import type {Principal} from './auth';
import {reauthenticateOwner,soleOwner} from './owner-authorization';
import {releaseReadiness} from './financial-release-readiness';

type Tx=Prisma.TransactionClient;
type Values=Record<string,string|null>;
type Scope='CORE'|'PROCUREMENT'|'WHOLESALE'|'PAYROLL';
type Check={key:string;scope:Scope;ready:boolean;detail:string;href:string};
type Counts={
 products:number;variants:number;missingVariants:number;invalidVariants:number;
 cartons:number;suppliers:number;customers:number;badStock:number;costMismatch:number;
 inactiveStock:number;transitLines:number;openCounts:number;reservations:number;
 openShifts:number;offlineAuthorizations:number;offlineExceptions:number;
 paymentReviews:number;correctionHolds:number;stockConflicts:number;unresolvedExchanges:number;
 sales:number;movements:number;costEvents:number;journals:number;
 requisitions:number;purchaseOrders:number;receipts:number;supplierInvoices:number;
 wholesaleOrders:number;wholesaleInvoices:number;wholesalePayments:number;payrollRuns:number;
};
type Site={
 id:string;code:string;name:string;type:string;devices:number;cashiers:number;
 managers:number;stockRows:number;units:number;
};
const REVIEW_TYPE='R23GoLiveReview';
const PAYROLL_OPERATIONS=[
 'PAYROLL_AUTHORIZATION','SALARY_PAYMENT','CREDIT_DISBURSEMENT','CREDIT_RECOVERY',
 'STATUTORY_RECOGNITION','STATUTORY_REMITTANCE','SETTLEMENT_APPROVAL','SETTLEMENT_PAYMENT',
 'SETTLEMENT_RECEIVABLE_COLLECTION','FUNDING_VERIFICATION','ACCOUNTING_POSTING'
];
const OPTIONAL=['PROCUREMENT','WHOLESALE','PAYROLL'] as const;
const EVIDENCE_KEYS=['dataset','backup','physicalStock','finance','devicesAndStaff','openCommitments'] as const;

export async function operationalReadiness(tx:Tx,values:Values,version:number,pending:boolean,user:Principal){
 // These are observations of the connected database, never a certification of its business data.
 const [counts]=await tx.$queryRaw<Counts[]>`
  SELECT
   (SELECT count(*)::int FROM "Product" WHERE active AND "enterpriseItemClass" IN ('FOOTWEAR','ACCESSORY')) AS products,
   (SELECT count(*)::int FROM "ProductVariant" v JOIN "Product" p ON p.id=v."productId" WHERE p.active AND v.active AND p."enterpriseItemClass" IN ('FOOTWEAR','ACCESSORY')) AS variants,
   (SELECT count(*)::int FROM "Product" p WHERE p.active AND p."enterpriseItemClass" IN ('FOOTWEAR','ACCESSORY')
      AND NOT EXISTS(SELECT 1 FROM "ProductVariant" v WHERE v."productId"=p.id AND v.active)) AS "missingVariants",
   (SELECT count(*)::int FROM "ProductVariant" v JOIN "Product" p ON p.id=v."productId"
      WHERE v.active AND p.active AND p."enterpriseItemClass" IN ('FOOTWEAR','ACCESSORY')
      AND (v.price<=0 OR btrim(v.sku)='' OR btrim(v.barcode)='')) AS "invalidVariants",
   (SELECT count(*)::int FROM "EnterpriseAssortment" a JOIN "Product" p ON p.id=a."productId" WHERE a.active AND p.active) AS cartons,
   (SELECT count(*)::int FROM "Supplier" WHERE active AND NOT "procurementBlocked") AS suppliers,
   (SELECT count(*)::int FROM "WholesaleCustomer" WHERE active) AS customers,
   (SELECT count(*)::int FROM "StockBalance" WHERE "onHand"<0 OR quarantined<0 OR quarantined>"onHand"
      OR "reservedOnline"<0 OR "reservedReplenish"<0 OR "reservedOffline"<0 OR "safetyBuffer"<0
      OR "reservedOnline"+"reservedReplenish"+"reservedOffline"+quarantined>"onHand") AS "badStock",
   (SELECT count(*)::int FROM "StockBalance" s FULL JOIN "InventoryCostBalance" c
      ON s."locationId"=c."locationId" AND s."variantId"=c."variantId"
      WHERE COALESCE(s."onHand",0)<>COALESCE(c.quantity,0) OR COALESCE(c.quantity,0)<0
      OR COALESCE(c."totalValue",0)<0 OR (COALESCE(c.quantity,0)=0 AND COALESCE(c."totalValue",0)<>0)) AS "costMismatch",
   (SELECT count(*)::int FROM "StockBalance" s JOIN "Location" l ON l.id=s."locationId" WHERE NOT l.active AND s."onHand"<>0) AS "inactiveStock",
   (SELECT count(*)::int FROM "StockTransferItem" WHERE "dispatchedQty">"receivedQty"+"damagedQty"+"shortageQty") AS "transitLines",
   (SELECT count(*)::int FROM "StockCount" WHERE status='OPEN') AS "openCounts",
   (SELECT count(*)::int FROM "StockReservation" WHERE status='ACTIVE') AS reservations,
   (SELECT count(*)::int FROM "PosShift" WHERE status='OPEN') AS "openShifts",
   (SELECT count(*)::int FROM "PosOfflineAuthorization" WHERE status<>'RECONCILED') AS "offlineAuthorizations",
   (SELECT count(*)::int FROM "PosOfflineException" WHERE status='OPEN') AS "offlineExceptions",
   (SELECT count(*)::int FROM "PosPaymentReconciliation" WHERE status='PENDING') AS "paymentReviews",
   (SELECT count(*)::int FROM "PosFinancialCorrection" c WHERE c.status IN ('PENDING','APPROVED')
      AND NOT EXISTS(SELECT 1 FROM "PosFinancialCorrectionRelease" r WHERE r."correctionId"=c.id)) AS "correctionHolds",
   (SELECT count(*)::int FROM "PosExchangeAttempt" WHERE status NOT IN ('ACCEPTED','RESOLVED_NO_EXCHANGE')
      AND NOT r26_exchange_reconciled(id)) AS "unresolvedExchanges",
   (SELECT count(*)::int FROM "PosSale" WHERE status='STOCK_CONFLICT') AS "stockConflicts",
   (SELECT count(*)::int FROM "PosSale") AS sales,
   (SELECT count(*)::int FROM "StockMovement") AS movements,
   (SELECT count(*)::int FROM "InventoryCostEvent") AS "costEvents",
   (SELECT count(*)::int FROM "FinanceJournal") AS journals,
   (SELECT count(*)::int FROM "ProcurementRequisition") AS requisitions,
   (SELECT count(*)::int FROM "ProcurementOrderExecution") AS "purchaseOrders",
   (SELECT count(*)::int FROM "ProcurementGoodsReceipt") AS receipts,
   (SELECT count(*)::int FROM "ProcurementSupplierInvoice") AS "supplierInvoices",
   (SELECT count(*)::int FROM "WholesaleOrder") AS "wholesaleOrders",
   (SELECT count(*)::int FROM "WholesaleInvoice") AS "wholesaleInvoices",
   (SELECT count(*)::int FROM "WholesalePayment") AS "wholesalePayments",
   (SELECT count(*)::int FROM "HrPayrollRun") AS "payrollRuns"
 `;
 const sites=await tx.$queryRaw<Site[]>`
  SELECT l.id,l.code,l.name,l.type::text AS type,
   (SELECT count(*)::int FROM "PosDevice" d WHERE d."locationId"=l.id AND d.active) AS devices,
   (SELECT count(DISTINCT u.id)::int FROM "UserLocation" ul JOIN "User" u ON u.id=ul."userId"
     JOIN "UserRole" ur ON ur."userId"=u.id JOIN "Role" r ON r.id=ur."roleId"
     WHERE ul."locationId"=l.id AND u.status='ACTIVE' AND r.code='CASHIER') AS cashiers,
   (SELECT count(DISTINCT u.id)::int FROM "UserLocation" ul JOIN "User" u ON u.id=ul."userId"
     JOIN "UserRole" ur ON ur."userId"=u.id JOIN "Role" r ON r.id=ur."roleId"
     WHERE ul."locationId"=l.id AND u.status='ACTIVE' AND
      ((l.type='BRANCH' AND r.code='BRANCH_MANAGER') OR (l.type='WAREHOUSE' AND r.code='WAREHOUSE_MANAGER'))) AS managers,
   (SELECT count(*)::int FROM "StockBalance" s WHERE s."locationId"=l.id AND s."onHand">0) AS "stockRows",
   (SELECT COALESCE(sum(s."onHand"),0)::int FROM "StockBalance" s WHERE s."locationId"=l.id) AS units
  FROM "Location" l WHERE l.active ORDER BY l.code
 `;
 const financial=await releaseReadiness(tx,values);
 const payrollRows=await tx.$queryRaw<{operation:string;ready:boolean}[]>`
  SELECT "operation",("executionAuthorized" IS TRUE AND "releaseStatus"='ACTIVATION_READY') AS ready
  FROM "HrPayrollFinancialReleaseRegister" ORDER BY "operation"
 `;
 const payrollMissing=PAYROLL_OPERATIONS.filter(op=>!payrollRows.some(r=>r.operation===op&&r.ready));
 const policy=await tx.enterprisePolicy.findUnique({where:{code:'R22_ACCOUNTING_AUTOMATION'},select:{value:true,version:true}});
 const raw=(policy?.value??{}) as Record<string,unknown>;
 const automation={mode:typeof raw.mode==='string'?raw.mode:'OFF',
  policyVersion:policy?.version??0,runtimeVersionMatches:raw.runtimeVersion===version};
 const branches=sites.filter(l=>l.type==='BRANCH');
 const warehouses=sites.filter(l=>l.type==='WAREHOUSE');
 const checks:Check[]=[];
 const add=(key:string,scope:Scope,ready:boolean,detail:string,href:string)=>checks.push({key,scope,ready,detail,href});
 add('configuration','CORE',version>0&&!pending,version===0?'Import runtime settings into the database.':pending?'Resolve the pending configuration proposal.':'Database configuration imported; no pending proposal.','/admin/system-configuration');
 add('locations','CORE',branches.length>0&&warehouses.length>0,`${branches.length} active branches / ${warehouses.length} active warehouses.`,'/admin');
 const missingDevices=branches.filter(l=>l.devices===0||l.cashiers===0).map(l=>l.code);
 add('terminals','CORE',branches.length>0&&missingDevices.length===0,missingDevices.length?'Missing registered POS or assigned active cashier: '+missingDevices.join(', '):'Registered terminal and cashier coverage checked; installed version requires physical verification.','/admin/retail');
 const missingManagers=sites.filter(l=>(l.type==='BRANCH'||l.type==='WAREHOUSE')&&l.managers===0).map(l=>l.code);
 add('managers','CORE',missingManagers.length===0,missingManagers.length?'Missing assigned active manager: '+missingManagers.join(', '):'Assigned branch and warehouse manager coverage checked.','/admin');
 add('catalog','CORE',counts.variants>0&&counts.missingVariants===0&&counts.invalidVariants===0,
  `${counts.variants} active trade SKUs; ${counts.missingVariants} products without a SKU; ${counts.invalidVariants} SKUs with missing identifier or invalid retail price.`,'/admin');
 add('inventory','CORE',counts.badStock===0&&counts.inactiveStock===0,`${counts.badStock} stock balance exceptions; ${counts.inactiveStock} nonzero stock rows at inactive locations.`,'/admin/inventory-costing');
 add('costing','CORE',financial.costingActive&&counts.costMismatch===0,`Costing ${financial.costingActive?'active':'inactive'}; ${financial.costingActive?counts.costMismatch+' physical/cost balance exceptions':'balance comparison not applicable before activation'}.`,'/admin/inventory-costing');
 add('paused-stock','CORE',counts.transitLines===0&&counts.openCounts===0&&counts.reservations===0,
  `${counts.transitLines} outstanding dispatched lines; ${counts.openCounts} open stock counts; ${counts.reservations} active stock reservations.`,'/admin');
 add('paused-pos','CORE',counts.openShifts===0&&counts.offlineAuthorizations===0&&counts.offlineExceptions===0,
  `${counts.openShifts} open shifts; ${counts.offlineAuthorizations} unreconciled offline authorizations; ${counts.offlineExceptions} open offline exceptions.`,'/admin/retail');
 add('pos-integrity','CORE',counts.paymentReviews===0&&counts.correctionHolds===0&&counts.unresolvedExchanges===0,
  `${counts.paymentReviews} pending payment reviews; ${counts.correctionHolds} pending or unreleased approved corrections; ${counts.unresolvedExchanges} unresolved exchanges. Historical stock-conflict records: ${counts.stockConflicts} (review evidence separately).`,'/admin/payment-reconciliation');
 add('accounting','CORE',financial.accountingReady&&financial.financeReady,
  financial.financeReady?'Current financial readiness checks satisfied; business balance certification is separate.':'Resolve inventory/cutover mapping, opening, documentary, historical, prospective or journal integrity gaps in financial cutover.','/admin/financial-cutover');
 add('procurement','PROCUREMENT',counts.suppliers>0,`${counts.suppliers} active unblocked suppliers; ${counts.cartons} active carton templates (custom cartons remain supported).`,'/procurement');
 add('wholesale','WHOLESALE',values.R12_WHOLESALE_CHANNEL_EXECUTION_ENABLED==='true'&&counts.customers>0,
  `Execution ${values.R12_WHOLESALE_CHANNEL_EXECUTION_ENABLED==='true'?'enabled':'disabled'}; ${counts.customers} active customers.`,'/wholesale');
 add('payroll','PAYROLL',financial.payrollReady&&payrollMissing.length===0,
  `Payroll mapping/accounting ${financial.payrollReady?'ready':'not ready'}; ${payrollMissing.length} financial operations not released. Confirm actual funding and employee records separately.`,'/admin/payroll-financial-operations/release-controls');
 const summary={version,pending,counts,sites,checks,financialLocations:financial.financialLocations,
  payrollMissing,automation,offlineReleaseSupported:true,offlineIssuanceEnabled:values.POS_OFFLINE_AUTHORIZATION_ENABLED==='true',finalPosReleaseSupported:true,finalPosReleaseScope:'SETTLED_REFUND_AND_PAIRED_EXCHANGE'};
 // Fingerprint only the displayed summary, not every business record.
 const digest=createHash('sha256').update(JSON.stringify(summary)).digest('hex');
 const latestReview=await tx.auditLog.findFirst({where:{entityType:REVIEW_TYPE},
  orderBy:[{createdAt:'desc'},{id:'desc'}],select:{id:true,action:true,createdAt:true,after:true}});
 return {...summary,digest,checkedAt:new Date().toISOString(),latestReview,
  canOwnerReview:await soleOwner(tx,user)};
}

function reference(raw:unknown,label:string){
 const value=typeof raw==='string'?raw.trim():'';
 if(value.length<5||value.length>250)throw new BadRequestException(label+' requires a 5-250 character evidence reference.');
 return value;
}
type Snapshot=Awaited<ReturnType<typeof operationalReadiness>>;
export async function recordGoLiveReview(tx:Tx,body:any,user:Principal,snapshot:Snapshot){
 const mode=body?.mode;
 if(mode!=='TEST_RETAINED'&&mode!=='PRODUCTION_DATA_REVIEWED')throw new BadRequestException('Select a review mode.');
 if(!Array.isArray(body?.scope)||body.scope.some((s:unknown)=>!OPTIONAL.includes(s as typeof OPTIONAL[number])))throw new BadRequestException('Invalid optional module scope.');
 const scope:Scope[]=['CORE',...OPTIONAL.filter(s=>body.scope.includes(s))];
 if(body?.expectedDigest!==snapshot.digest)throw new ConflictException('Readiness summary changed. Refresh and review the current evidence.');
 const blockers=snapshot.checks.filter(c=>scope.includes(c.scope)&&!c.ready);
 const production=mode==='PRODUCTION_DATA_REVIEWED';
 const evidence:Record<string,string>={};
 for(const key of EVIDENCE_KEYS){
  if(production||key==='dataset'||key==='backup')evidence[key]=reference(body?.evidence?.[key],key);
 }
 if(production){
  if(blockers.length)throw new ConflictException('Resolve selected-scope blockers before recording production-data review.');
  if(body?.confirmLiveData!==true||body?.confirmPaused!==true||
     body?.confirmPhysicalVerification!==true||body?.confirmRestrictedFeatures!==true){
   throw new BadRequestException('Explicit production data, pause, physical verification and restricted-feature attestations required.');
  }
 }
 const ownerReason=await reauthenticateOwner(tx,user,body);
 const id=randomUUID();
 const record={mode,scope,evidence,ownerReason,digest:snapshot.digest,version:snapshot.version,
  blockers,checkedAt:snapshot.checkedAt,counts:snapshot.counts,sites:snapshot.sites,checks:snapshot.checks,
  attestations:{liveData:production,operationsPaused:production,physicalVerification:production,restrictedFeaturesAcknowledged:production},
  activationPerformed:false,databaseSwitched:false,automatedBalancesCertified:false};
 await tx.auditLog.create({data:{actorId:user.id,entityType:REVIEW_TYPE,entityId:id,
  action:production?'R23_PRODUCTION_DATA_REVIEW_RECORDED':'R23_TEST_DATA_RETAINED',
  after:JSON.parse(JSON.stringify(record)) as Prisma.InputJsonObject}});
 return {id,mode,recorded:true,activationPerformed:false,databaseSwitched:false};
}
