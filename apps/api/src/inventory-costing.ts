import {createHash} from 'node:crypto';
import {reauthenticateOwner,recordOwnerDecision,soleOwner} from './owner-authorization';
import {runtimeSetting} from './runtime-configuration';
import {
 HttpException,
 BadRequestException,
 ConflictException,
 Controller,
 Get,
 Post,
 Body,
 Param,
 Query,
 UseGuards
} from '@nestjs/common';

import {Prisma} from '@prisma/client';
import {Db} from './db';

import {
 CurrentUser,
 Principal,
 JwtAuthGuard,
 RolesGuard,
 Roles,
 assertLocation
} from './auth';

const READ=[
 'SUPER_ADMIN',
 'FINANCE_MANAGER',
 'FINANCE_OFFICER'
];

function uuid(value:unknown):string{
 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException('Valid UUID required');
 }
 return value.toLowerCase();
}

function text(
 value:unknown,
 min:number,
 max:number
):string{
 if(
  typeof value!=='string'||
  value.trim().length<min||
  value.trim().length>max
 ){
  throw new BadRequestException('Invalid evidence text');
 }
 return value.trim();
}

type Authorization={
 id:string;
 requestId:string;
 locationId:string;
 variantId:string;
 purpose:string;
 quantity:number;
 totalValue:Prisma.Decimal;
 reason:string;
 documentReference:string;
 requestedBy:string;
 approvedBy:string|null;
 status:string;
 costEventId:string|null;
};

@Controller('inventory-costing')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles(...READ)
export class InventoryCostingController{

 constructor(private readonly db:Db){}

 private transact<T>(
  work:(tx:Prisma.TransactionClient)=>Promise<T>
 ){
  return this.db.$transaction(work,{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
   timeout:60000
  });
 }

 @Get('status')
 async status(){
  const rows=await this.db.$queryRaw<any[]>`
   SELECT
    "enabled",
    "method",
    "activatedAt"
   FROM "InventoryCostControl"
   WHERE "id"='GLOBAL'
  `;

  return {
   control:rows[0]??null,
   activationAvailable:false,
   currency:'PKR'
  };
 }

 @Get('reconciliation')
 async reconciliation(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventoryCostReconciliation"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "variantId"
   LIMIT 5000
  `;
 }

 @Get('location-summary')
 async locationSummary(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT
    "locationId",
    "physicalQuantity"::text AS "physicalQuantity",
    "valuedQuantity"::text AS "valuedQuantity",
    "unreconciledRows"::text AS "unreconciledRows",
    "recordedInventoryValue",
    "reconciledInventoryValue"
   FROM "InventoryLocationValuationSummary"
   WHERE "locationId"=${locationId}::uuid
  `;
 }

 @Get('authorizations')
 async authorizations(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventoryValuationAuthorization"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "createdAt" DESC
   LIMIT 500
  `;
 }

 @Post('authorizations')
 async request(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const requestId=uuid(body?.requestId);
  const locationId=uuid(body?.locationId);
  const variantId=uuid(body?.variantId);

  assertLocation(user,locationId);

  const purpose=body?.purpose;
  const quantity=body?.quantity;

  if(
   !['OPENING','POSITIVE_ADJUSTMENT'].includes(purpose)
  ){
   throw new BadRequestException('Invalid valuation purpose');
  }

  if(
   !Number.isSafeInteger(quantity)||
   quantity<=0||
   quantity>2147483647
  ){
   throw new BadRequestException('Invalid quantity');
  }

  if(
   typeof body?.totalValue!=='string'||
   !/^\d{1,18}(\.\d{1,6})?$/.test(body.totalValue)
  ){
   throw new BadRequestException(
    'Total value must be a non-negative decimal string'
   );
  }

  const totalValue=new Prisma.Decimal(body.totalValue);

  const reason=text(body?.reason,10,500);
  const documentReference=text(
   body?.documentReference,3,200
  );

  return this.transact(async tx=>{

   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext(${'valuation-request:'+requestId})
    )
   `;

   const previous=await tx.$queryRaw<Authorization[]>`
    SELECT *
    FROM "InventoryValuationAuthorization"
    WHERE "requestId"=${requestId}::uuid
   `;

   if(previous.length){
    const a=previous[0];

    if(
     a.requestedBy!==user.id||
     a.locationId!==locationId||
     a.variantId!==variantId||
     a.purpose!==purpose||
     a.quantity!==quantity||
     !a.totalValue.equals(totalValue)||
     a.reason!==reason||
     a.documentReference!==documentReference
    ){
     throw new ConflictException(
      'Request identifier reused with different evidence'
     );
    }

    return a;
   }

   const location=await tx.location.findUnique({
    where:{id:locationId}
   });

   if(!location?.active){
    throw new BadRequestException(
     'Active inventory location required'
    );
   }

   const variant=await tx.productVariant.findUnique({
    where:{id:variantId}
   });

   if(!variant){
    throw new BadRequestException('Unknown variant');
   }

   if(purpose==='OPENING'){
    const balance=await tx.stockBalance.findUnique({
     where:{
      locationId_variantId:{locationId,variantId}
     }
    });

    if(!balance||balance.onHand!==quantity){
     throw new ConflictException(
      'Opening quantity must match current physical stock'
     );
    }

    const control=await tx.inventoryCostControl.findUnique({
     where:{id:'GLOBAL'}
    });

    if(!control||control.enabled){
     throw new ConflictException(
      'Opening valuation is unavailable'
     );
    }
   }

   const rows=await tx.$queryRaw<Authorization[]>`
    INSERT INTO "InventoryValuationAuthorization" (
     "requestId",
     "locationId",
     "variantId",
     "purpose",
     "quantity",
     "totalValue",
     "reason",
     "documentReference",
     "requestedBy"
    )
    VALUES (
     ${requestId}::uuid,
     ${locationId}::uuid,
     ${variantId}::uuid,
     ${purpose},
     ${quantity},
     ${totalValue.toFixed(6)}::numeric,
     ${reason},
     ${documentReference},
     ${user.id}::uuid
    )
    RETURNING *
   `;

   await tx.auditLog.create({
    data:{
     actorId:user.id,
     action:'INVENTORY_VALUATION_REQUESTED',
     entityType:'INVENTORY_VALUATION',
     entityId:rows[0].id,
     after:JSON.parse(JSON.stringify(rows[0]))
    }
   });

   return rows[0];
  });
 }

 @Post('authorizations/:id/decision')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async decision(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  id=uuid(id);

  const decision=body?.decision;

  if(!['APPROVED','REJECTED'].includes(decision)){
   throw new BadRequestException('Invalid decision');
  }

  return this.transact(async tx=>{

   const rows=await tx.$queryRaw<Authorization[]>`
    SELECT *
    FROM "InventoryValuationAuthorization"
    WHERE "id"=${id}::uuid
    FOR UPDATE
   `;

   const a=rows[0];

   if(!a){
    throw new BadRequestException(
     'Unknown valuation authorization'
    );
   }

   assertLocation(user,a.locationId);


   if(
    a.status===decision&&
    a.approvedBy===user.id
   ){
    return a;
   }

   if(a.status!=='PENDING'){
    throw new ConflictException(
     'Authorization has already been decided'
    );
   }

   if(a.requestedBy===user.id){
    if(a.purpose!=='OPENING')throw new ConflictException('Independent approval required for stock adjustments');
    await recordOwnerDecision(tx,user,body,decision==='APPROVED'?'OPENING_APPROVED':'OPENING_REJECTED',id);
   }

   const result=await tx.$queryRaw<Authorization[]>`
    UPDATE "InventoryValuationAuthorization"
    SET
     "status"=${decision},
     "approvedBy"=${user.id}::uuid,
     "approvedAt"=CURRENT_TIMESTAMP
    WHERE "id"=${id}::uuid
    RETURNING *
   `;

   await tx.auditLog.create({
    data:{
     actorId:user.id,
     action:'INVENTORY_VALUATION_'+decision,
     entityType:'INVENTORY_VALUATION',
     entityId:id,
     after:JSON.parse(JSON.stringify(result[0]))
    }
   });

   return result[0];
  });
 }

 @Post('authorizations/:id/post-opening')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async postOpening(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){
  id=uuid(id);

  return this.transact(async tx=>{

   const rows=await tx.$queryRaw<Authorization[]>`
    SELECT *
    FROM "InventoryValuationAuthorization"
    WHERE "id"=${id}::uuid
    FOR UPDATE
   `;

   const a=rows[0];

   if(!a){
    throw new BadRequestException(
     'Unknown valuation authorization'
    );
   }

   assertLocation(user,a.locationId);

   if(
    a.purpose!=='OPENING'||
    a.approvedBy!==user.id
   ){
    throw new ConflictException(
     'Opening posting requires its authorized approver'
    );
   }

   if(a.status==='CONSUMED'){
    return {
     authorizationId:id,
     costEventId:a.costEventId
    };
   }

   // Opening posting remains blocked until the
   // controlled inventory cutover is implemented.
   throw new ConflictException(
    'Opening valuation posting is awaiting controlled inventory cutover'
   );
  });
 }

 @Get('recognized-cogs')
 async recognizedCogs(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventoryRecognizedCOGS"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "createdAt" DESC
   LIMIT 1000
  `;
 }

 @Get('supplier-return-variance')
 async supplierReturnVariance(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventorySupplierReturnCostVariance"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "createdAt" DESC
   LIMIT 1000
  `;
 }

 @Get('locations')
 async locations(@CurrentUser() user:Principal){

  const locations=await this.db.location.findMany({
   where:{active:true},
   select:{
    id:true,
    code:true,
    name:true,
    type:true
   },
   orderBy:{code:'asc'}
  });

  return locations.filter(location=>{
   try{
    assertLocation(user,location.id);
    return true;
   }catch{
    return false;
   }
  });
 }

 @Get('variants')
 async variants(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT
    v."id",
    v."sku",
    v."size",
    v."color",
    p."title",
    COALESCE(b."onHand",0) AS "onHand"
   FROM "ProductVariant" v
   JOIN "Product" p
     ON p."id"=v."productId"
   LEFT JOIN "StockBalance" b
     ON b."variantId"=v."id"
    AND b."locationId"=${locationId}::uuid
   WHERE v."active"=true
      OR COALESCE(b."onHand",0)>0
   ORDER BY v."sku"
   LIMIT 5000
  `;
 }

 @Get('ledger')
 async ledger(
  @Query('locationId') locationId:string,
  @Query('variantId') variantId:string|undefined,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  const variant=variantId?uuid(variantId):null;

  return this.db.$queryRaw`
   SELECT *
   FROM "InventoryCostLedgerHistory"
   WHERE "locationId"=${locationId}::uuid
     AND (
      ${variant}::uuid IS NULL
      OR "variantId"=${variant}::uuid
     )
   ORDER BY "createdAt" DESC,"sequence" DESC
   LIMIT 1000
  `;
 }

 @Get('procurement-capitalization')
 async procurementCapitalization(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventoryProcurementCapitalizationEvidence"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "createdAt" DESC
   LIMIT 1000
  `;
 }

 @Get('wholesale-profitability')
 async wholesaleProfitability(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventoryWholesaleInvoiceCostEvidence"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "createdAt" DESC
   LIMIT 1000
  `;
 }

 @Get('retail-cost-evidence')
 async retailCostEvidence(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventoryRetailSaleCostEvidence"
   WHERE "locationId"=${locationId}::uuid
   LIMIT 1000
  `;
 }

 @Get('customer-return-costs')
 async customerReturnCosts(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventoryCustomerReturnCostEvidence"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "createdAt" DESC
   LIMIT 1000
  `;
 }

 @Get('transit-settlements')
 async transitSettlements(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventoryTransitSettlementSummary"
   WHERE "sourceId"=${locationId}::uuid
      OR "destinationId"=${locationId}::uuid
   ORDER BY "transferId","variantId"
   LIMIT 1000
  `;
 }

 @Get('transit-losses')
 async transitLosses(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventoryRecognizedTransitLoss"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "createdAt" DESC
   LIMIT 1000
  `;
 }

 @Get('valuation-dashboard')
 async valuationDashboard(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){
  locationId=uuid(locationId);
  assertLocation(user,locationId);

  return this.transact(async tx=>{

   const control=await tx.inventoryCostControl.findUnique({
    where:{id:'GLOBAL'}
   });

   const inventory=await tx.$queryRaw<any[]>`
    SELECT
     COUNT(*)::text AS "skuCount",

     COALESCE(
      SUM("physicalQuantity"),0
     )::text AS "physicalQuantity",

     COALESCE(
      SUM("valuedQuantity"),0
     )::text AS "valuedQuantity",

     COALESCE(
      SUM("inventoryValue"),0
     )::text AS "recordedInventoryValue",

     COUNT(*) FILTER (
      WHERE "status" IN (
       'UNVALUED','QUANTITY_MISMATCH'
      )
     )::text AS "unreconciledRows"

    FROM "InventoryCostReconciliation"
    WHERE "locationId"=${locationId}::uuid
   `;

   const costs=await tx.$queryRaw<any[]>`
    SELECT

     COALESCE(SUM(
      CASE WHEN "type"='RETAIL_SALE'
       THEN -"valueDelta" ELSE 0 END
     ),0)::text AS "retailSaleCOGS",

     COALESCE(SUM(
      CASE WHEN "type"='WHOLESALE_SALE'
       THEN -"valueDelta" ELSE 0 END
     ),0)::text AS "wholesaleSaleCOGS",

     COALESCE(SUM(
      CASE WHEN "type"='CUSTOMER_RETURN'
       THEN "valueDelta" ELSE 0 END
     ),0)::text AS "customerReturnRestoration",

     COALESCE(SUM(
      CASE WHEN "type"='PURCHASE_RECEIPT'
       THEN "valueDelta" ELSE 0 END
     ),0)::text AS "procurementCapitalization",

     COALESCE(SUM(
      CASE WHEN "type"='NEGATIVE_ADJUSTMENT'
       THEN -"valueDelta" ELSE 0 END
     ),0)::text AS "negativeAdjustmentCost"

    FROM "InventoryCostEvent"
    WHERE "locationId"=${locationId}::uuid
   `;

   const transit=await tx.$queryRaw<any[]>`
    SELECT
     COALESCE(
      SUM("outstandingValue"),0
     )::text AS "outgoingTransitValue",

     COALESCE(
      SUM("outstandingQuantity"),0
     )::text AS "outgoingTransitQuantity",

     COALESCE(
      SUM("lostValue"),0
     )::text AS "recognizedTransitLoss"

    FROM "InventoryTransitSettlementSummary"
    WHERE "sourceId"=${locationId}::uuid
   `;

   const wholesale=await tx.$queryRaw<any[]>`
    SELECT

     COALESCE(
      SUM("recognizedRevenue"),0
     )::text AS "recognizedRevenue",

     COALESCE(
      SUM("recognizedCOGS"),0
     )::text AS "recognizedCOGS",

     COALESCE(
      SUM("grossProfit"),0
     )::text AS "grossProfit"

    FROM "InventoryWholesaleInvoiceCostEvidence"
    WHERE "locationId"=${locationId}::uuid
   `;

   const authorizations=await tx.$queryRaw<any[]>`
    SELECT
     "status",
     COUNT(*)::text AS "count"
    FROM "InventoryValuationAuthorization"
    WHERE "locationId"=${locationId}::uuid
    GROUP BY "status"
   `;

   return {
    locationId,
    currency:'PKR',
    enabled:control?.enabled===true,
    method:control?.method??'WEIGHTED_AVERAGE',
    activatedAt:control?.activatedAt??null,
    inventory:inventory[0],
    costs:costs[0],
    transit:transit[0],
    wholesale:wholesale[0],
    authorizations,
    reportBasis:'CUMULATIVE_COST_LEDGER',
    historicalCoverageComplete:false,
    activationAvailable:false,
    financialJournalPosted:false
   };
  });
 }

 @Get('location-authorizations')
 async locationAuthorizations(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){

  locationId=uuid(locationId);

  assertLocation(user,locationId);

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "InventoryValuationAuthorization"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "createdAt" DESC
   LIMIT 500
  `;
  const eligible=await soleOwner(this.db,user);
  return rows.map(r=>({...r,ownerDirectAvailable:eligible&&r.status==='PENDING'&&r.purpose==='OPENING'&&r.requestedBy===user.id}));

 }

 @Get('location-supplier-return-variance')
 async locationSupplierReturnVariance(
  @Query('locationId') locationId:string,
  @CurrentUser() user:Principal
 ){

  locationId=uuid(locationId);

  assertLocation(user,locationId);

  return this.db.$queryRaw`
   SELECT *
   FROM "InventorySupplierReturnCostVariance"
   WHERE "locationId"=${locationId}::uuid
   ORDER BY "createdAt" DESC
   LIMIT 1000
  `;

 }

 @Post('opening-batch')
 @Roles('SUPER_ADMIN')
 async openingBatch(@Body() body:any,@CurrentUser() user:Principal){
  const approve=body?.action==='APPROVE';
  const renew=body?.action==='REPLACE';
  if(!approve&&!renew&&body?.action!=='PREVIEW')throw new BadRequestException('Choose preview or approval.');
  let phase='initial checks';
  try{return await this.transact(async tx=>{
   if(approve||renew){
    await tx.$executeRaw`SET LOCAL lock_timeout = '4s'`;
    await tx.$executeRaw`LOCK TABLE "InventoryCostControl","StockBalance","StockMovement","InventoryValuationAuthorization" IN SHARE ROW EXCLUSIVE MODE`;
   }
   if(!await soleOwner(tx,user))throw new ConflictException('Only the sole active owner can use this batch.');
   const control=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'}});
   if(!control||control.enabled||await tx.inventoryCostEvent.count())throw new ConflictException('Requires inactive costing and no cost events.');
   const rows=await tx.$queryRaw<{
    id:string;locationId:string;variantId:string;location:string;sku:string;quantity:number;
    value:string;documentReference:string;reason:string;version:number;balanceId:string;valid:boolean;collision:boolean;unsafe:boolean
   }[]>`
    SELECT a.id,a."locationId",a."variantId",l.code AS location,v.sku,a.quantity,
     a."totalValue"::text AS value,a."documentReference",a.reason,b.version,b.id AS "balanceId",
     EXISTS(SELECT 1 FROM "StockMovement" m WHERE m."locationId"=a."locationId" AND m."variantId"=a."variantId"
       AND m."quantityDelta"<>0 AND m."createdAt">=a."createdAt") AS collision,
     EXISTS(SELECT 1 FROM "StockMovement" m WHERE m."locationId"=a."locationId" AND m."variantId"=a."variantId"
       AND m."quantityDelta"<>0 AND m."createdAt">=a."createdAt"
       AND (m.xmin=a.xmin AND a.xmin::text NOT IN ('0','1','2')
        AND m.type::text='OPENING_BALANCE' AND m."referenceType"='WF_TEST_OPEN_02'
        AND m."actorId"=a."requestedBy" AND m."quantityDelta"=a.quantity
        AND m."idempotencyKey"=a."documentReference"
        AND a."documentReference"='WF_TEST_OPEN_02:'||a."locationId"::text||':'||a."variantId"::text
        AND EXISTS(SELECT 1 FROM "AuditLog" log WHERE log."entityId"=a.id::text
         AND log."entityType"='INVENTORY_VALUATION'
         AND log.action='INVENTORY_VALUATION_REQUESTED' AND log."actorId"=a."requestedBy"
         AND log."after"->>'movementId'=m.id::text AND log."after"->>'batch'='WF_TEST_OPEN_02'
         AND log."after"->>'locationId'=a."locationId"::text AND log."after"->>'variantId'=a."variantId"::text
         AND log."after"->>'quantity'=a.quantity::text
         AND (log."after"->>'totalValue')::numeric=a."totalValue")) IS NOT TRUE) AS unsafe,
     (a."requestedBy"=${user.id}::uuid AND a."approvedBy" IS NULL AND a."consumedAt" IS NULL
      AND a."costEventId" IS NULL AND l.active AND v.active AND b."onHand"=a.quantity
      AND a.quantity>0 AND a."totalValue">0 AND b."reservedOffline"=0
      AND (a."openingStockBalanceId"=b.id)
      AND (a."openingStockVersion"=b.version)
      AND (a."openingStockUpdatedAt"=b."updatedAt")) AS valid
    FROM "InventoryValuationAuthorization" a
    LEFT JOIN "StockBalance" b ON b."locationId"=a."locationId" AND b."variantId"=a."variantId"
    LEFT JOIN "Location" l ON l.id=a."locationId"
    LEFT JOIN "ProductVariant" v ON v.id=a."variantId"
    WHERE a.purpose='OPENING' AND a.status='PENDING'
    ORDER BY l.code,v.sku,a.id LIMIT 501`;
   if(!rows.length||rows.length>500)throw new ConflictException('Batch review needs 1–500 pending opening requests. See Approvals.');
   for(const row of rows)assertLocation(user,row.locationId);
   if(rows.some(r=>!r.valid)||new Set(rows.map(r=>r.balanceId)).size!==rows.length)
    throw new ConflictException('Duplicate, changed, inactive or other-user requests found. Review Approvals by location.');
   const readiness=async()=> (await tx.$queryRaw<{n:number;ready:number;ambiguous:number}[]>`
    SELECT count(*)::int AS n,count(*) FILTER(WHERE "currentAuthorizations"=1)::int AS ready,
     count(*) FILTER(WHERE "currentAuthorizations">1)::int AS ambiguous FROM "InventoryOpeningValuationReadiness"`)[0];
   const start=await readiness();
   if(start.ambiguous||start.n!==start.ready+rows.length)throw new ConflictException('Pending requests do not cover all outstanding balances. Check Cutover.');
   const digest=createHash('sha256').update(JSON.stringify(['03C',user.id,start,rows])).digest('hex');
   const total=rows.reduce((sum,r)=>sum.plus(r.value),new Prisma.Decimal(0)).toFixed();
   const units=rows.reduce((sum,r)=>sum+r.quantity,0);
   const unsafe=rows.filter(r=>r.unsafe);
   if(unsafe.length)throw new ConflictException('Could not verify the original import transaction or evidence for '+unsafe.length+' entries, including '+unsafe[0].location+' / '+unsafe[0].sku+'. No changes made.');
   const collisions=rows.filter(r=>r.collision).length;
   if(!approve&&!renew)return {rows,digest,total,units,collisions};
   if(renew!==(collisions>0))throw new ConflictException('Reload preview to check which action is available.');
   if(body.digest!==digest||body.reviewed!==true)throw new ConflictException('Preview changed. Review again.');
   phase='owner verification';
   const reason=await reauthenticateOwner(tx,user,body);
   phase=renew?'request replacement':'owner evidence';
   if(renew){
    const stale=rows.filter(r=>r.collision);
    const oldIds=Prisma.join(stale.map(r=>Prisma.sql`${r.id}::uuid`));
    const evidence=await tx.$executeRaw`INSERT INTO "R22OwnerAuthorization" ("scope","recordId","actorId","reason")
     SELECT 'OPENING_REJECTED',id,${user.id}::uuid,${reason} FROM "InventoryValuationAuthorization"
     WHERE id IN (${oldIds}) AND status='PENDING' AND purpose='OPENING' AND "requestedBy"=${user.id}::uuid`;
    if(evidence!==stale.length)throw new ConflictException('Incomplete replacement evidence.');
    const rejected=await tx.$executeRaw`UPDATE "InventoryValuationAuthorization"
     SET status='REJECTED',"approvedBy"=${user.id}::uuid,"approvedAt"=CURRENT_TIMESTAMP
     WHERE id IN (${oldIds}) AND status='PENDING' AND purpose='OPENING' AND "requestedBy"=${user.id}::uuid`;
    if(rejected!==stale.length)throw new ConflictException('Requests changed. Refresh the preview.');
    const fresh=await tx.$queryRaw<{id:string;locationId:string;variantId:string}[]>`
     INSERT INTO "InventoryValuationAuthorization"
      ("requestId","locationId","variantId",purpose,quantity,"totalValue",reason,"documentReference","requestedBy")
     SELECT gen_random_uuid(),"locationId","variantId",purpose,quantity,"totalValue",reason,"documentReference","requestedBy"
     FROM "InventoryValuationAuthorization" old_request WHERE id IN (${oldIds}) AND status='REJECTED'
      AND NOT EXISTS (SELECT 1 FROM "StockMovement" m WHERE m."locationId"=old_request."locationId"
       AND m."variantId"=old_request."variantId" AND m."quantityDelta"<>0 AND m."createdAt">=CURRENT_TIMESTAMP::timestamp(3))
      AND "createdAt"<CURRENT_TIMESTAMP::timestamp(3)
     RETURNING id,"locationId","variantId"`;
    if(fresh.length!==stale.length)throw new ConflictException('Could not replace every request. Nothing saved.');
    await tx.auditLog.createMany({data:stale.flatMap(r=>{
     const replacement=fresh.find(f=>f.locationId===r.locationId&&f.variantId===r.variantId);
     if(!replacement)throw new ConflictException('Replacement mismatch.');
     const link={reason,digest,previous:r.id,replacement:replacement.id,quantity:r.quantity,value:r.value,reference:r.documentReference};
     return [
      {actorId:user.id,entityType:'OWNER_AUTHORIZATION',entityId:r.id,action:'OWNER_DIRECT_OPENING_REJECTED',
       after:{...link,mode:'OWNER_DIRECT',scope:'OPENING_REJECTED',recordId:r.id}},
      {actorId:user.id,entityType:'INVENTORY_VALUATION',entityId:r.id,action:'INVENTORY_VALUATION_REJECTED',after:link},
      {actorId:user.id,entityType:'INVENTORY_VALUATION',entityId:replacement.id,action:'INVENTORY_VALUATION_REQUESTED',after:link}
     ];
    })});
    return {replaced:fresh.length};
   }
   const ids=Prisma.join(rows.map(r=>Prisma.sql`${r.id}::uuid`));
   const written=await tx.$executeRaw`INSERT INTO "R22OwnerAuthorization" ("scope","recordId","actorId","reason")
    SELECT 'OPENING_APPROVED',id,${user.id}::uuid,${reason} FROM "InventoryValuationAuthorization"
    WHERE id IN (${ids}) AND status='PENDING' AND purpose='OPENING' AND "requestedBy"=${user.id}::uuid`;
   if(written!==rows.length)throw new ConflictException('Owner evidence incomplete.');
   phase='valuation approval';
   const approved=await tx.$queryRaw<Authorization[]>`UPDATE "InventoryValuationAuthorization"
    SET status='APPROVED',"approvedBy"=${user.id}::uuid,"approvedAt"=CURRENT_TIMESTAMP
    WHERE id IN (${ids}) AND status='PENDING' AND purpose='OPENING' AND "requestedBy"=${user.id}::uuid RETURNING *`;
   phase='readiness reconciliation';
   const end=await readiness();
   if(approved.length!==rows.length||end.n!==start.n||end.ready!==end.n||end.ambiguous)
    throw new ConflictException('Readiness did not reconcile. Batch rolled back.');
   phase='approval audit';
   await tx.auditLog.createMany({data:approved.flatMap(r=>[
    {actorId:user.id,entityType:'OWNER_AUTHORIZATION',entityId:r.id,action:'OWNER_DIRECT_OPENING_APPROVED',
     after:{mode:'OWNER_DIRECT',scope:'OPENING_APPROVED',reason,recordId:r.id,digest}},
    {actorId:user.id,entityType:'INVENTORY_VALUATION',entityId:r.id,action:'INVENTORY_VALUATION_APPROVED',
     after:JSON.parse(JSON.stringify({...r,digest}))}
   ])});
   return {approved:approved.length,total,units};
  });}catch(e){
   if(e instanceof HttpException)throw e;
   const code=String((e as any)?.code??'');
   throw new ConflictException('Batch stopped during '+phase+(/^P[0-9]{4}$/.test(code)?' ('+code+')':'')+'. Reload readiness and preview before retrying.');
  }
 }

 @Get('cutover-readiness')
 @Roles('SUPER_ADMIN')
 async cutoverReadiness(){

  return this.transact(async tx=>{

   const control=await tx.inventoryCostControl.findUnique({
    where:{id:'GLOBAL'}
   });

   const opening=await tx.$queryRaw<any[]>`
    SELECT
     COUNT(*)::text AS "positiveStockRows",

     COUNT(*) FILTER (
      WHERE "currentAuthorizations"=1
     )::text AS "readyRows",

     COUNT(*) FILTER (
      WHERE "currentAuthorizations"=0
     )::text AS "missingOrStaleRows",

     COUNT(*) FILTER (
      WHERE "currentAuthorizations">1
     )::text AS "ambiguousRows"

    FROM "InventoryOpeningValuationReadiness"
   `;

   const transit=await tx.$queryRaw<any[]>`
    SELECT
     COUNT(*)::text AS "outstandingTransferLines"
    FROM "StockTransferItem"
    WHERE "dispatchedQty">
     "receivedQty"+"damagedQty"+"shortageQty"
   `;

   const offline=await tx.$queryRaw<any[]>`
    SELECT
     COUNT(*)::text AS "unreconciledAuthorizations"
    FROM "PosOfflineAuthorization"
    WHERE "status"::text<>'RECONCILED'
   `;

   const reserved=await tx.$queryRaw<any[]>`
    SELECT
     COUNT(*)::text AS "offlineReservedRows"
    FROM "StockBalance"
    WHERE "reservedOffline"<>0
   `;

   const ledger=await tx.$queryRaw<any[]>`
    SELECT
     COUNT(*)::text AS "existingCostEvents"
    FROM "InventoryCostEvent"
   `;

   const evidenceReady=
    opening[0].missingOrStaleRows==='0'&&
    opening[0].ambiguousRows==='0'&&
    transit[0].outstandingTransferLines==='0'&&
    offline[0].unreconciledAuthorizations==='0'&&
    reserved[0].offlineReservedRows==='0'&&
    ledger[0].existingCostEvents==='0';

   return {
    enabled:control?.enabled===true,
    activatedAt:control?.activatedAt??null,
    opening:opening[0],
    transit:transit[0],
    offline:offline[0],
    reservations:reserved[0],
    ledger:ledger[0],
    evidenceReady,
    activationAvailable:
     !control?.enabled&&
     evidenceReady&&
     runtimeSetting('R12_INVENTORY_COSTING_ACTIVATION_ENABLED')==='true',
    productionActivationBlocked:
     runtimeSetting('R12_INVENTORY_COSTING_ACTIVATION_ENABLED')!=='true'
   };

  });

 }

 @Get('activation-requests')
 @Roles('SUPER_ADMIN')
 async activationRequests(@CurrentUser() user:Principal){

  const rows=await this.db.$queryRaw<any[]>`
   SELECT
    "id",
    "requestId",
    "requestedBy",
    "approvedBy",
    "reason",
    "documentReference",
    "status",
    "createdAt",
    "approvedAt",
    "activatedAt",
    "openingRows",
    "openingQuantity"::text AS "openingQuantity",
    "openingValue"::text AS "openingValue"
   FROM "InventoryCostActivation"
   ORDER BY "createdAt" DESC
   LIMIT 100
  `;
  const eligible=await soleOwner(this.db,user);
  return rows.map(r=>({...r,ownerDirectAvailable:eligible&&r.status==='PENDING'&&r.requestedBy===user.id}));
 }

 @Post('activation-requests')
 @Roles('SUPER_ADMIN')
 async createActivationRequest(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  const requestId=uuid(body?.requestId);

  const reason=String(body?.reason??'').trim();

  const documentReference=
   String(body?.documentReference??'').trim();

  if(
   reason.length<10||
   reason.length>500||
   documentReference.length<3||
   documentReference.length>200
  ){
   throw new BadRequestException(
    'Activation reason and supporting evidence are required'
   );
  }

  return this.transact(async tx=>{

   await tx.$queryRaw`
    SELECT pg_advisory_xact_lock(
     hashtext('inventory-costing-activation')
    )::text
   `;

   const existing=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "InventoryCostActivation"
    WHERE "requestId"=${requestId}::uuid
   `;

   if(existing.length){

    const record=existing[0];

    if(
     record.requestedBy!==user.id||
     record.reason!==reason||
     record.documentReference!==documentReference
    ){
     throw new ConflictException(
      'Activation request identifier has already been used'
     );
    }

    return {
     id:record.id,
     status:record.status,
     activationAvailable:false
    };

   }

   const control=await tx.inventoryCostControl.findUnique({
    where:{id:'GLOBAL'}
   });

   if(!control||control.enabled){
    throw new ConflictException(
     'Costing control is not available for activation'
    );
   }

   const pending=await tx.$queryRaw<any[]>`
    SELECT "id"
    FROM "InventoryCostActivation"
    WHERE "status"='PENDING'
   `;

   if(pending.length){
    throw new ConflictException(
     'An activation request is already pending'
    );
   }

   const rows=await tx.$queryRaw<any[]>`
    INSERT INTO "InventoryCostActivation"(
     "requestId",
     "requestedBy",
     "reason",
     "documentReference"
    )
    VALUES(
     ${requestId}::uuid,
     ${user.id}::uuid,
     ${reason},
     ${documentReference}
    )
    RETURNING "id","status"
   `;

   return {
    ...rows[0],
    activationAvailable:false
   };

  });

 }

 @Post('activation-requests/:id/reject')
 @Roles('SUPER_ADMIN')
 async rejectActivationRequest(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  return this.transact(async tx=>{

   const rows=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "InventoryCostActivation"
    WHERE "id"=${id}::uuid
    FOR UPDATE
   `;

   const record=rows[0];

   if(!record){
    throw new BadRequestException(
     'Unknown activation request'
    );
   }


   if(
    record.status==='REJECTED'&&
    record.approvedBy===user.id
   ){
    return {id,status:'REJECTED'};
   }

   if(record.status!=='PENDING'){
    throw new ConflictException(
     'Activation request is no longer pending'
    );
   }

   if(record.requestedBy===user.id){
    await recordOwnerDecision(tx,user,body,'ACTIVATION_REJECTED',id);
   }
   await tx.$executeRaw`
    UPDATE "InventoryCostActivation"
    SET
     "status"='REJECTED',
     "approvedBy"=${user.id}::uuid,
     "approvedAt"=CURRENT_TIMESTAMP
    WHERE "id"=${id}::uuid
   `;

   return {id,status:'REJECTED'};

  });

 }

 @Post('activation-requests/:id/activate')
 @Roles('SUPER_ADMIN')
 async executeActivation(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  if(
   runtimeSetting('R12_INVENTORY_COSTING_ACTIVATION_ENABLED')
    !=='true'
  ){
   throw new ConflictException(
    'Inventory costing activation is locked by deployment policy'
   );
  }

  if(
   body?.confirmation!=='ACTIVATE INVENTORY COSTING'||
   body?.operationsPaused!==true||
   body?.backupVerified!==true
  ){
   throw new BadRequestException(
    'Explicit activation confirmation, operational pause and verified backup are required'
   );
  }

  return this.transact(async tx=>{

   const records=await tx.$queryRaw<any[]>`
    SELECT "requestedBy","status" FROM "InventoryCostActivation" WHERE "id"=${id}::uuid
   `;
   if(records[0]?.requestedBy===user.id&&records[0]?.status==='PENDING'){
    await recordOwnerDecision(tx,user,body,'ACTIVATION_ACTIVATED',id);
   }
   const rows=await tx.$queryRaw<
    Array<{result:Prisma.JsonValue}>
   >`
    SELECT r12_execute_costing_activation(
     ${id}::uuid,
     ${user.id}::uuid
    ) AS "result"
   `;

   return rows[0].result;

  });

 }
}
