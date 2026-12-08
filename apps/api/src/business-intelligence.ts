import {enrichRetailBalances} from './retail-availability';
import { authoritativeRefundPosition } from './refund-entitlement';
import {
 BadRequestException,
 Controller,
 Get,
 Query,
 UseGuards
} from '@nestjs/common';

import { Prisma } from '@prisma/client';
import { Db } from './db';

import {
 CurrentUser,
 JwtAuthGuard,
 Principal,
 Roles,
 RolesGuard,
 assertLocation
} from './auth';

const zero=()=>new Prisma.Decimal(0);

const sum=(values:Prisma.Decimal[])=>
 values.reduce((total,value)=>total.plus(value),zero());

const money=(value:Prisma.Decimal)=>value.toFixed(2);

function bounded<T>(rows:T[],limit:number,label:string):T[]{
 if(rows.length>limit){
  throw new BadRequestException(
   `${label} exceeds report capacity. Narrow the filters.`
  );
 }
 return rows;
}

function dateRange(from:string,to:string){

 const valid=(value:string)=>
  typeof value==='string'&&
  /^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value+'T00:00:00Z'))&&
  new Date(value+'T00:00:00Z')
   .toISOString().slice(0,10)===value;

 if(!valid(from)||!valid(to)){
  throw new BadRequestException('Valid from and to dates required');
 }

 const start=new Date(from+'T00:00:00+05:00');

 const end=new Date(
  new Date(to+'T00:00:00+05:00').getTime()+86400000
 );

 const days=(end.getTime()-start.getTime())/86400000;

 if(days<1||days>366){
  throw new BadRequestException('Date range must be 1 to 366 days');
 }

 return {start,end,days};
}

@Controller('business-intelligence')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','BRANCH_MANAGER','WAREHOUSE_MANAGER')
export class BusinessIntelligenceController{

 constructor(private readonly db:Db){}

 private scope(user:Principal,locationId?:string){

  if(locationId){

   if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId)){
    throw new BadRequestException('Invalid location identifier');
   }

   assertLocation(user,locationId);

   return {in:[locationId]};
  }

  return user.roles.includes('SUPER_ADMIN')
   ?undefined
   :{in:user.locations};
 }

 @Get('locations')
 @Roles(
  'SUPER_ADMIN',
  'BRANCH_MANAGER',
  'WAREHOUSE_MANAGER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 )
 async locations(@CurrentUser() user:Principal){

  return this.db.location.findMany({
   where:{
    active:true,
    type:{in:['BRANCH','WAREHOUSE']},
    id:user.roles.some(role=>
     ['FINANCE_OFFICER','FINANCE_MANAGER'].includes(role)
    )?undefined:this.scope(user)
   },
   select:{
    id:true,
    code:true,
    name:true,
    type:true
   },
   orderBy:{name:'asc'}
  });
 }

 // ==========================================================
 // INVENTORY AND SIZE INTELLIGENCE
 // ==========================================================

 @Get('inventory')
 async inventory(
  @CurrentUser() user:Principal,
  @Query('locationId') locationId:string
 ){

  const scope=this.scope(user,locationId);

  return this.db.$transaction(async tx=>{

   const locations=await tx.location.findMany({
    where:{
     id:scope,
     active:true,
     type:{in:['BRANCH','WAREHOUSE']}
    },
    select:{id:true,name:true,code:true,type:true}
   });

   const variants=bounded(
    await tx.productVariant.findMany({
     where:{
      active:true,
      product:{active:true}
     },
     include:{
      product:{
       include:{category:true}
      }
     },
     orderBy:{sku:'asc'},
     take:10001
    }),
    10000,'Active variants'
   );

   if(locations.length*variants.length>50000){
    throw new BadRequestException(
     'Inventory matrix too large; select one location'
    );
   }

   const balances=bounded(
    await tx.stockBalance.findMany({
     where:{
      locationId:{in:locations.map(row=>row.id)},
      variantId:{in:variants.map(row=>row.id)}
     },
     take:50001
    }),
    50000,'Stock balances'
   );

   const enrichedBalances=await enrichRetailBalances(
    tx,balances
   );

   const balanceMap=new Map(
    enrichedBalances.map(row=>[
     `${row.locationId}:${row.variantId}`,row
    ])
   );

   let onHand=0;
   let available=0;
   let quarantined=0;
   let reserved=0;
   let stockouts=0;
   let lowStock=0;
   let uncostedUnits=0;

   let knownCostValue=zero();
   let retailValue=zero();

   const rows=locations.flatMap(location=>
    variants.map(variant=>{

     const balance=balanceMap.get(
      `${location.id}:${variant.id}`
     );

     const physical=balance?.onHand??0;

     const held=
      (balance?.reservedOnline??0)+
      (balance?.reservedReplenish??0)+
      (balance?.reservedOffline??0);

     const damaged=balance?.quarantined??0;
     const buffer=balance?.safetyBuffer??0;

     const wholesaleOwned=balance?.wholesaleOwned??0;
     const wholesaleReserved=balance?.wholesaleReserved??0;
     const nonTradeOwned=balance?.nonTradeOwned??0;

     const tradeEligible=[
      'FOOTWEAR','ACCESSORY'
     ].includes(variant.product.enterpriseItemClass);

     const rawAvailable=
      physical-held-damaged-buffer-
      wholesaleOwned-nonTradeOwned;

     const integrityValid=
      rawAvailable>=0&&
      (balance?.integrityValid??true);

     const sellable=
      tradeEligible&&integrityValid
       ?Math.max(0,rawAvailable):0;

     const costValue=variant.cost===null
      ?null
      :variant.cost.mul(physical);

     onHand+=physical;
     available+=sellable;
     quarantined+=damaged;
     reserved+=held;

     if(tradeEligible){
      if(sellable===0)stockouts++;
      else if(sellable<=3)lowStock++;
     }

     if(costValue===null){
      uncostedUnits+=physical;
     }else{
      knownCostValue=knownCostValue.plus(costValue);
     }

     retailValue=retailValue.plus(
      variant.price.mul(physical)
     );

     return {
      locationId:location.id,
      location:location.name,
      locationType:location.type,
      productId:variant.productId,
      product:variant.product.title,
      category:variant.product.category.name,
      variantId:variant.id,
      sku:variant.sku,
      color:variant.color,
      size:variant.size,
      onHand:physical,
      reserved:held,
      quarantined:damaged,
      safetyBuffer:buffer,
      available:sellable,
      retailAvailable:sellable,
      wholesaleOwned,
      wholesaleReserved,
      wholesaleAvailable:
       tradeEligible&&integrityValid
        ?Math.max(0,wholesaleOwned-wholesaleReserved)
        :0,
      nonTradeOwned,
      tradeEligible,
      itemClass:variant.product.enterpriseItemClass,
      balanceIntegrity:integrityValid,
      balanceRecorded:!!balance,
      currentUnitCost:variant.cost?.toFixed(2)??null,
      currentRetailPrice:variant.price.toFixed(2),
      estimatedCostValue:costValue?.toFixed(2)??null
     };
    })
   );

   const sizeGroups=new Map<string,typeof rows>();

   for(const row of rows){

     // R12_C2E_RETAIL_SIZE_RUN_BOUNDARY
     if(!row.tradeEligible){
      continue;
     }

     const key=[
      row.locationId,row.productId,row.color
    ].join(':');

    const group=sizeGroups.get(key)??[];
    group.push(row);
    sizeGroups.set(key,group);
   }

   const sizeRuns=Array.from(sizeGroups.values()).map(group=>{

    const first=group[0];

    const missing=group.filter(
     row=>row.available===0
    );

    const stocked=group.length-missing.length;

    return {
     location:first.location,
     product:first.product,
     color:first.color,
     configuredSizes:group.length,
     availableSizes:stocked,
     missingSizes:missing.map(row=>row.size).join(', '),
     totalAvailable:group.reduce(
      (total,row)=>total+row.available,0
     ),
     status:stocked===0?'OUT_OF_STOCK':
      missing.length?'BROKEN_SIZE_RUN':'COMPLETE',
     sizeAvailability:group.map(row=>
      `${row.size}: ${row.available}`
     ).join(' | ')
    };
   });

   // Stock balancing suggestions only.
   // No reservation or stock transfer is created.

   const recommendations:{
    sku:string;
    product:string;
    size:string;
    color:string;
    source:string;
    destination:string;
    suggestedQty:number;
    sourceAvailable:number;
    destinationAvailable:number;
   }[]=[];

   const variantGroups=new Map<string,typeof rows>();

   for(const row of rows){

    if(
     row.locationType!=='BRANCH'||
      !row.tradeEligible||
      !row.balanceIntegrity
    )continue;

    const group=variantGroups.get(row.variantId)??[];
    group.push(row);
    variantGroups.set(row.variantId,group);
   }

   for(const group of variantGroups.values()){

    const donors=group
     .filter(row=>row.available>=5)
     .sort((a,b)=>b.available-a.available);

    const receivers=group
     .filter(row=>row.available===0);

    const remaining=new Map(
     donors.map(row=>[
      row.locationId,row.available-3
     ])
    );

    for(const receiver of receivers){

     const donor=donors.find(row=>
      row.locationId!==receiver.locationId&&
      (remaining.get(row.locationId)??0)>0
     );

     if(!donor)continue;

     const quantity=Math.min(
      2,remaining.get(donor.locationId)??0
     );

     remaining.set(
      donor.locationId,
      (remaining.get(donor.locationId)??0)-quantity
     );

     recommendations.push({
      sku:receiver.sku,
      product:receiver.product,
      size:receiver.size,
      color:receiver.color,
      source:donor.location,
      destination:receiver.location,
      suggestedQty:quantity,
      sourceAvailable:donor.available,
      destinationAvailable:receiver.available
     });
    }
   }

   return {
    currency:'PKR',
    generatedAt:new Date().toISOString(),
    summary:{
     locations:locations.length,
     activeVariants:variants.length,
     onHand,
     available,
     reserved,
     quarantined,
     stockoutPositions:stockouts,
     lowStockPositions:lowStock,
     brokenSizeRuns:sizeRuns.filter(
      row=>row.status==='BROKEN_SIZE_RUN'
     ).length,
     estimatedKnownCostValue:money(knownCostValue),
     uncostedUnits,
     currentRetailValue:money(retailValue),
     transferSuggestions:recommendations.length
    },
    tables:{
     stockRegister:rows,
     sizeAvailability:sizeRuns,
     balancingRecommendations:recommendations
    },
    notes:[
     'Inventory is a current snapshot, not a historical date-range report.',
     'Availability excludes reservations, quarantine and safety buffers.',
     'Missing balance records are shown as zero stock.',
     'Cost valuation uses current catalog costs, not historical inventory layers.',
     'Stock balancing uses a minimum three-unit donor buffer and is advisory only.'
    ]
   };

  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:60000
  });
 }

 // ==========================================================
 // RETAIL, DISCOUNTS AND HISTORICAL COST INTELLIGENCE
 // ==========================================================

 @Get('retail')
 @Roles(
  'SUPER_ADMIN',
  'BRANCH_MANAGER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 )
 async retail(
  @CurrentUser() user:Principal,
  @Query('locationId') locationId:string,
  @Query('from') from:string,
  @Query('to') to:string
 ){

  const {start,end,days}=dateRange(from,to);

  const centralFinance=user.roles.some(role=>
   ['FINANCE_OFFICER','FINANCE_MANAGER'].includes(role)
  );

  if(
   locationId&&
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId)
  ){
   throw new BadRequestException('Invalid location identifier');
  }

  const scope=centralFinance
   ?(locationId?{in:[locationId]}:undefined)
   :this.scope(user,locationId);

  return this.db.$transaction(async tx=>{

   const sales=bounded(
    await tx.posSale.findMany({
     where:{
      status:'ACCEPTED',
      locationId:scope,
      soldAt:{gte:start,lt:end}
     },
     include:{
      location:{select:{name:true,code:true}},
      cashier:{select:{id:true,name:true}},
      tenders:true,
      lines:{
       include:{
        variant:{
         include:{
          product:{include:{category:true}}
         }
        },
        clearanceAllocation:true,
        manualDiscountAllocation:true
       }
      }
     },
     orderBy:{soldAt:'desc'},
     take:10001
    }),
    10000,'Accepted sales'
   );

   type Group={
    name:string;
    transactions:number;
    units:number;
    gross:Prisma.Decimal;
    net:Prisma.Decimal;
    discount:Prisma.Decimal;
   };

   const groups=()=>new Map<string,Group>();

   const branches=groups();
   const cashiers=groups();
   const daily=groups();
   const hourly=groups();

   const add=(
    map:Map<string,Group>,
    key:string,
    name:string,
    units:number,
    gross:Prisma.Decimal,
    net:Prisma.Decimal
   )=>{

    const group=map.get(key)??{
     name,
     transactions:0,
     units:0,
     gross:zero(),
     net:zero(),
     discount:zero()
    };

    group.transactions++;
    group.units+=units;
    group.gross=group.gross.plus(gross);
    group.net=group.net.plus(net);
    group.discount=group.discount.plus(gross.minus(net));

    map.set(key,group);
   };

   const serialize=(map:Map<string,Group>)=>
    Array.from(map.values()).map(row=>({
     name:row.name,
     transactions:row.transactions,
     units:row.units,
     grossSales:money(row.gross),
     discounts:money(row.discount),
     netSales:money(row.net),
     averageTransaction:money(
      row.net.div(row.transactions)
     ),
     unitsPerTransaction:
      (row.units/row.transactions).toFixed(2)
    }));

   type MerchandiseGroup={
    name:string;
    units:number;
    gross:Prisma.Decimal;
   };

   const products=new Map<string,MerchandiseGroup>();
   const categories=new Map<string,MerchandiseGroup>();
   const sizes=new Map<string,MerchandiseGroup>();

   const addMerchandise=(
    map:Map<string,MerchandiseGroup>,
    key:string,
    name:string,
    quantity:number,
    gross:Prisma.Decimal
   )=>{

    const group=map.get(key)??{
     name,units:0,gross:zero()
    };

    group.units+=quantity;
    group.gross=group.gross.plus(gross);

    map.set(key,group);
   };

   const merchandiseRows=(
    map:Map<string,MerchandiseGroup>
   )=>Array.from(map.values())
    .sort((a,b)=>b.units-a.units)
    .map(row=>({
     name:row.name,
     units:row.units,
     grossMerchandiseValue:money(row.gross)
    }));


   // R12_AUTHORITATIVE_RETAIL_COST_RESOLUTION

   const costingControl=
    await tx.inventoryCostControl.findUnique({
     where:{id:'GLOBAL'}
    });

   const costingActivatedAt=
    costingControl?.activatedAt??null;

   const saleIds=sales.map(sale=>sale.id);

   const ledgerCosts=saleIds.length
    ?await tx.$queryRaw<Array<{
      saleId:string;
      locationId:string;
      variantId:string;
      quantity:number;
      cost:Prisma.Decimal;
    }>>`
     SELECT
      "referenceId" AS "saleId",
      "locationId",
      "variantId",
      SUM(-"quantityDelta")::integer AS "quantity",
      SUM(-"valueDelta") AS "cost"
     FROM "InventoryCostEvent"
     WHERE "type"='RETAIL_SALE'
       AND "referenceType"='POS_SALE'
       AND "referenceId" IN (
        ${Prisma.join(saleIds)}
       )
     GROUP BY
      "referenceId",
      "locationId",
      "variantId"
    `
    :[];

   const ledgerCostMap=new Map(
    ledgerCosts.map(cost=>[
     cost.saleId+':'+
     cost.locationId+':'+
     cost.variantId,
     cost
    ])
   );

   function resolveSaleCost(
    sale:{
     id:string;
     locationId:string;
     syncedAt:Date;
    },
    line:{
     variantId:string;
     quantity:number;
     unitCostAtSale:Prisma.Decimal|null;
    }
   ):Prisma.Decimal|null{

    if(line.quantity<=0)return null;

    const evidence=ledgerCostMap.get(
     sale.id+':'+
     sale.locationId+':'+
     line.variantId
    );

    if(evidence){

     if(
      evidence.quantity!==line.quantity||
      evidence.cost.lt(0)
     ){
      return null;
     }

     return evidence.cost;

    }

    // Missing authoritative evidence must never
    // silently fall back to a catalog cost snapshot.

    if(
     costingControl?.enabled&&
     (
      !costingActivatedAt||
      sale.syncedAt>=costingActivatedAt
     )
    ){
     return null;
    }

    if(
     line.unitCostAtSale===null||
     line.unitCostAtSale.lt(0)
    ){
     return null;
    }

    return line.unitCostAtSale.mul(line.quantity);

   }

   let grossSales=zero();
   let netSales=zero();
   let clearanceDiscount=zero();
   let manualDiscount=zero();
   let otherDiscount=zero();

   let historicalCost=zero();
   let costCoveredNet=zero();

   let units=0;
   let uncostedUnits=0;
   let costCoveredSales=0;
   let integrityExceptions=0;

   const tenders=new Map<string,Prisma.Decimal>();

   const saleRows=sales.map(sale=>{

    const gross=sum(
     sale.lines.map(line=>
      line.unitPrice.mul(line.quantity)
     )
    );

    const clearance=sum(
     sale.lines.map(line=>
      line.clearanceAllocation?.discountAmount??zero()
     )
    );

    const manual=sum(
     sale.lines.map(line=>
      line.manualDiscountAllocation?.manualDiscountAmount??zero()
     )
    );

    const discount=gross.minus(sale.total);
    const other=discount.minus(clearance).minus(manual);

    const quantity=sale.lines.reduce(
     (total,line)=>total+line.quantity,0
    );

    const resolvedCosts=sale.lines.map(line=>({
     quantity:line.quantity,
     cost:resolveSaleCost(sale,line)
    }));

    const missingCost=resolvedCosts
     .filter(line=>line.cost===null)
     .reduce(
      (total,line)=>total+Math.max(0,line.quantity),
      0
     );

    const cost=sum(
     resolvedCosts.map(line=>line.cost??zero())
    );

    const tenderTotal=sum(
     sale.tenders.map(tender=>tender.amount)
    );

    const valid=
     !discount.lt(0)&&
     !other.lt(0)&&
     tenderTotal.eq(sale.total)&&
     sale.lines.length>0&&
     sale.lines.every(line=>line.quantity>0);

    if(!valid)integrityExceptions++;

    grossSales=grossSales.plus(gross);
    netSales=netSales.plus(sale.total);
    clearanceDiscount=clearanceDiscount.plus(clearance);
    manualDiscount=manualDiscount.plus(manual);
    otherDiscount=otherDiscount.plus(other);

    historicalCost=historicalCost.plus(cost);

    units+=quantity;
    uncostedUnits+=missingCost;

    if(missingCost===0&&valid){
     costCoveredSales++;
     costCoveredNet=costCoveredNet.plus(sale.total);
    }

    add(
     branches,sale.locationId,sale.location.name,
     quantity,gross,sale.total
    );

    add(
     cashiers,sale.cashierId,sale.cashier.name,
     quantity,gross,sale.total
    );

    const karachi=new Date(
     sale.soldAt.getTime()+5*3600000
    ).toISOString();

    const day=karachi.slice(0,10);
    const hour=karachi.slice(11,13)+':00';

    add(daily,day,day,quantity,gross,sale.total);
    add(hourly,hour,hour,quantity,gross,sale.total);

    for(const line of sale.lines){

     const value=line.unitPrice.mul(line.quantity);
     const product=line.variant.product;

     addMerchandise(
      products,product.id,product.title,
      line.quantity,value
     );

     addMerchandise(
      categories,product.categoryId,
      product.category.name,line.quantity,value
     );

     addMerchandise(
      sizes,line.variant.size,line.variant.size,
      line.quantity,value
     );
    }

    for(const tender of sale.tenders){
     tenders.set(
      tender.type,
      (tenders.get(tender.type)??zero()).plus(tender.amount)
     );
    }

    return {
     saleId:sale.id,
     soldAt:sale.soldAt.toISOString(),
     branch:sale.location.name,
     cashier:sale.cashier.name,
     units:quantity,
     grossSales:money(gross),
     clearanceDiscount:money(clearance),
     manualDiscount:money(manual),
     otherDiscount:money(other),
     netSales:money(sale.total),
     historicalCost:missingCost===0?money(cost):null,
     grossProfitBeforeReturns:
      missingCost===0&&valid
       ?money(sale.total.minus(cost))
       :null,
     managerApprovedManualDiscount:
      sale.lines.some(line=>
       !!line.manualDiscountAllocation?.approvalId
      ),
     integrityValid:valid
    };
   });

   const fullCostCoverage=
    uncostedUnits===0&&integrityExceptions===0;

   // R11_F2B_PERIOD_CONTRIBUTION
   // Sales and return events use their respective
   // business dates. This is not a sale-cohort report.

   const periodReturns=bounded(
    await tx.posReturn.findMany({
     where:{
      locationId:scope,
      status:'APPROVED',
      createdAt:{gte:start,lt:end}
     },
     include:{
      lines:true,
      location:{select:{name:true}},
      sale:{
       select:{
        locationId:true,
        status:true,
        lines:{
         select:{
          variantId:true,
          quantity:true,
          unitCostAtSale:true
         }
        }
       }
      }
     },
     take:5001
    }),
    5000,'Period returns'
   );


   const returnIds=periodReturns.map(ret=>ret.id);

   const returnCosts=returnIds.length
    ?await tx.$queryRaw<Array<{
      returnId:string;
      returnLineId:string;
      saleId:string;
      locationId:string;
      variantId:string;
      returnedQuantity:number;
      restoredCost:Prisma.Decimal;
      quarantined:boolean;
    }>>`
     SELECT
      "returnId",
      "returnLineId",
      "saleId",
      "locationId",
      "variantId",
      "returnedQuantity",
      "restoredCost",
      "quarantined"
     FROM "InventoryCustomerReturnCostEvidence"
     WHERE "returnId" IN (
      ${Prisma.join(returnIds)}
     )
    `
    :[];

   const returnCostMap=new Map(
    returnCosts.map(row=>[row.returnLineId,row])
   );

   type Contribution={
    locationId:string;
    branch:string;
    salesRevenue:Prisma.Decimal;
    returnValue:Prisma.Decimal;
    saleCost:Prisma.Decimal;
    recoveredCost:Prisma.Decimal;
    quarantineCost:Prisma.Decimal;
    soldUnits:number;
    returnedUnits:number;
    missingCostUnits:number;
    exceptions:number;
   };

   const contribution=new Map<string,Contribution>();

   const branchContribution=(
    locationId:string,
    branch:string
   )=>{

    let row=contribution.get(locationId);

    if(!row){
     row={
      locationId,branch,
      salesRevenue:zero(),
      returnValue:zero(),
      saleCost:zero(),
      recoveredCost:zero(),
      quarantineCost:zero(),
      soldUnits:0,
      returnedUnits:0,
      missingCostUnits:0,
      exceptions:0
     };

     contribution.set(locationId,row);
    }

    return row;
   };

   for(const sale of sales){

    const row=branchContribution(
     sale.locationId,sale.location.name
    );

    row.salesRevenue=row.salesRevenue.plus(sale.total);

    for(const line of sale.lines){

     row.soldUnits+=line.quantity;

     if(line.quantity<=0){
      row.exceptions++;
      continue;
     }

     const resolvedCost=resolveSaleCost(sale,line);

     if(resolvedCost===null){
      row.missingCostUnits+=line.quantity;
      continue;
     }

     row.saleCost=row.saleCost.plus(resolvedCost);
    }

    const tenderTotal=sum(
     sale.tenders.map(tender=>tender.amount)
    );

    const gross=sum(
     sale.lines.map(line=>
      line.unitPrice.mul(line.quantity)
     )
    );

    if(
     !tenderTotal.eq(sale.total)||
     sale.total.lt(0)||
     sale.total.gt(gross)||
     !sale.lines.length
    ){
     row.exceptions++;
    }
   }

   const returnContributionRows=periodReturns.flatMap(ret=>{

    const row=branchContribution(
     ret.locationId,ret.location.name
    );

    if(
     ret.sale.locationId!==ret.locationId||
     ret.sale.status!=='ACCEPTED'||
     !ret.lines.length
    ){
     row.exceptions++;
    }

    return ret.lines.map(line=>{

     const originals=ret.sale.lines.filter(
      original=>original.variantId===line.variantId
     );

     const original=originals.length===1
      ?originals[0]:undefined;

     const valid=
      !!original&&
      line.quantity>0&&
      line.quantity<=original.quantity&&
      !line.refundAmount.lt(0);

     const evidence=returnCostMap.get(line.id);

     let cost:Prisma.Decimal|null=null;

     if(valid){

      if(evidence){

       if(
        evidence.returnId===ret.id&&
        evidence.saleId===ret.saleId&&
        evidence.locationId===ret.locationId&&
        evidence.variantId===line.variantId&&
        evidence.returnedQuantity===line.quantity&&
        evidence.quarantined===line.quarantined&&
        !evidence.restoredCost.lt(0)
       ){
        cost=evidence.restoredCost;
       }else{
        row.exceptions++;
       }

      }else if(
       !costingControl?.enabled||
       (
        costingActivatedAt!==null&&
        ret.createdAt<costingActivatedAt
       )
      ){

       if(
        original?.unitCostAtSale!==null&&
        original?.unitCostAtSale!==undefined&&
        !original.unitCostAtSale.lt(0)
       ){
        cost=original.unitCostAtSale.mul(line.quantity);
       }

      }

     }

     row.returnValue=row.returnValue.plus(
      line.refundAmount
     );

     row.returnedUnits+=line.quantity;

     if(!valid)row.exceptions++;

     if(cost===null){
      row.missingCostUnits+=Math.max(0,line.quantity);
     }else if(line.quarantined){
      row.quarantineCost=row.quarantineCost.plus(cost);
     }else{
      row.recoveredCost=row.recoveredCost.plus(cost);
     }

     return {
      returnId:ret.id,
      originalSaleId:ret.saleId,
      branch:ret.location.name,
      returnedAt:ret.createdAt.toISOString(),
      variantId:line.variantId,
      units:line.quantity,
      merchandiseValue:money(line.refundAmount),
      historicalCost:cost===null?null:money(cost),
      quarantined:line.quarantined,
      recoveredHistoricalCost:
       cost===null?null:
        line.quarantined?'0.00':money(cost),
      integrityValid:valid
     };
    });
   });

   const contributionRows=Array.from(
    contribution.values()
   ).map(row=>{

    const revenue=row.salesRevenue.minus(
     row.returnValue
    );

    const netCost=row.saleCost.minus(
     row.recoveredCost
    );

    const valid=
     row.missingCostUnits===0&&
     row.exceptions===0;

    const profit=revenue.minus(netCost);

    return {
     locationId:row.locationId,
     branch:row.branch,
     soldUnits:row.soldUnits,
     returnedUnits:row.returnedUnits,
     salesRevenue:money(row.salesRevenue),
     returnedMerchandiseValue:money(row.returnValue),
     returnAdjustedRevenue:money(revenue),
     knownHistoricalSaleCost:money(row.saleCost),
     knownRecoveredHistoricalCost:money(row.recoveredCost),
     knownQuarantinedReturnCost:money(row.quarantineCost),
     returnAdjustedCOGS:valid?money(netCost):null,
     returnAdjustedGrossContribution:
      valid?money(profit):null,
     grossContributionMarginPercent:
      valid&&revenue.gt(0)
       ?profit.div(revenue).mul(100).toFixed(2)
       :null,
     missingCostUnits:row.missingCostUnits,
     integrityExceptions:row.exceptions
    };
   });

   const contributions=Array.from(
    contribution.values()
   );

   const periodReturnValue=sum(
    contributions.map(row=>row.returnValue)
   );

   const recoveredHistoricalCost=sum(
    contributions.map(row=>row.recoveredCost)
   );

   const quarantinedHistoricalCost=sum(
    contributions.map(row=>row.quarantineCost)
   );

   const periodNetRevenue=netSales.minus(
    periodReturnValue
   );

   const periodNetCost=historicalCost.minus(
    recoveredHistoricalCost
   );

   const contributionComplete=
    fullCostCoverage&&
    contributions.every(row=>
     row.missingCostUnits===0&&row.exceptions===0
    );

   const periodContribution=
    periodNetRevenue.minus(periodNetCost);

   const shifts=bounded(
    await tx.posShift.findMany({
     where:{
      locationId:scope,
      openedAt:{lt:end},
      OR:[
       {closedAt:null},
       {closedAt:{gte:start}}
      ]
     },
     include:{
      location:{select:{name:true}},
      cashier:{select:{id:true,name:true}}
     },
     take:5001
    }),
    5000,'POS shifts'
   );

   const reconciliations=bounded(
    await tx.cashReconciliation.findMany({
     where:{
      shiftId:{in:shifts.map(row=>row.id)}
     },
     take:5001
    }),
    5000,'Cash reconciliations'
   );

   const reconciliationMap=new Map(
    reconciliations.map(row=>[row.shiftId,row])
   );

   const shiftSales=new Map<string,{
    count:number;
    units:number;
    revenue:Prisma.Decimal;
   }>();

   for(const sale of sales){

    const row=shiftSales.get(sale.shiftId)??{
     count:0,units:0,revenue:zero()
    };

    row.count++;
    row.units+=sale.lines.reduce(
     (total,line)=>total+line.quantity,0
    );

    row.revenue=row.revenue.plus(sale.total);

    shiftSales.set(sale.shiftId,row);
   }

   const shiftRows=shifts.map(shift=>{

    const activity=shiftSales.get(shift.id);
    const reconciliation=reconciliationMap.get(shift.id);

    return {
     shiftId:shift.id,
     branch:shift.location.name,
     cashierId:shift.cashierId,
     cashier:shift.cashier.name,
     openedAt:shift.openedAt.toISOString(),
     closedAt:shift.closedAt?.toISOString()??null,
     status:shift.status,
     openingCash:money(shift.openingCash),
     closingCash:shift.closingCash?.toFixed(2)??null,
     acceptedTransactions:activity?.count??0,
     unitsSold:activity?.units??0,
     salesRevenueInPeriod:money(
      activity?.revenue??zero()
     ),
     reconciliationStatus:
      reconciliation?.status??'NOT_RECORDED'
    };
   });

   const approvals=bounded(
    await tx.posManualDiscountApproval.findMany({
     where:{
      locationId:scope,
      createdAt:{gte:start,lt:end}
     },
     take:5001
    }),
    5000,'Manual discount approvals'
   );

   const approvalRows=approvals.map(row=>({
    approvalId:row.id,
    locationId:row.locationId,
    cashierId:row.cashierId,
    createdAt:row.createdAt.toISOString(),
    expiresAt:row.expiresAt.toISOString(),
    consumedAt:row.consumedAt?.toISOString()??null,
    status:row.consumedAt
     ?'CONSUMED':
      row.expiresAt.getTime()<=Date.now()
       ?'EXPIRED':'AVAILABLE'
   }));

   return {
    currency:'PKR',
    timezone:'Asia/Karachi',
    from,to,days,
    generatedAt:new Date().toISOString(),
    summary:{
     acceptedTransactions:sales.length,
     unitsSold:units,
     grossSales:money(grossSales),
     clearanceDiscount:money(clearanceDiscount),
     manualDiscount:money(manualDiscount),
     otherDiscount:money(otherDiscount),
     totalDiscount:money(grossSales.minus(netSales)),
     netSalesBeforeReturns:money(netSales),
     averageTransactionValue:sales.length
      ?money(netSales.div(sales.length)):'0.00',
     unitsPerTransaction:sales.length
      ?(units/sales.length).toFixed(2):'0.00',
     knownHistoricalCost:money(historicalCost),
     costCoveredSales,
     costCoveredNet:money(costCoveredNet),
     uncostedUnits,
     grossProfitBeforeReturns:fullCostCoverage
      ?money(netSales.minus(historicalCost))
      :null,
     grossMarginPercent:
      fullCostCoverage&&netSales.gt(0)
       ?netSales.minus(historicalCost)
        .div(netSales).mul(100).toFixed(2)
       :null,
     integrityExceptions,
     approvedReturnEvents:periodReturns.length,
     returnedMerchandiseValue:money(periodReturnValue),
     returnAdjustedRevenue:money(periodNetRevenue),
     knownRecoveredHistoricalCost:
      money(recoveredHistoricalCost),
     knownQuarantinedReturnCost:
      money(quarantinedHistoricalCost),
     returnAdjustedCOGS:contributionComplete
      ?money(periodNetCost):null,
     returnAdjustedGrossContribution:contributionComplete
      ?money(periodContribution):null,
     returnAdjustedMarginPercent:
      contributionComplete&&periodNetRevenue.gt(0)
       ?periodContribution.div(periodNetRevenue)
        .mul(100).toFixed(2)
       :null,
     contributionComplete,
     overlappingShifts:shifts.length,
     openShifts:shifts.filter(
      row=>row.status==='OPEN'
     ).length,
     manualDiscountApprovals:approvals.length,
     consumedManualDiscountApprovals:
      approvals.filter(row=>!!row.consumedAt).length
    },
    tables:{
     branchProfitability:contributionRows,
     returnCostRegister:returnContributionRows,
     shiftPerformance:shiftRows,
     manualDiscountApprovalRegister:approvalRows,
     branchPerformance:serialize(branches),
     cashierPerformance:serialize(cashiers),
     dailySales:serialize(daily)
      .sort((a,b)=>a.name.localeCompare(b.name)),
     hourlySales:serialize(hourly)
      .sort((a,b)=>a.name.localeCompare(b.name)),
     productPerformance:merchandiseRows(products),
     categoryPerformance:merchandiseRows(categories),
     sizePerformance:merchandiseRows(sizes),
     paymentMethods:Array.from(tenders.entries()).map(
      ([method,amount])=>({
       method,amount:money(amount)
      })
     ),
     saleRegister:saleRows,
     discountRegister:saleRows.filter(row=>
      Number(row.clearanceDiscount)>0||
      Number(row.manualDiscount)>0||
      Number(row.otherDiscount)>0
     )
    },
    notes:[
     'Accepted POS sales only, using Karachi local business dates.',
     'Net sales are after discounts but before returns.',
     'Product, category and size merchandise values are gross before discounts.',
     'Other discount is the residual difference after recorded clearance and manual discounts.',
     'Costed transactions use exact authoritative ledger values. Pre-activation transactions retain historical sale snapshots. Missing post-activation evidence prevents complete profitability reporting.',
     'Gross profit is withheld if historical costs or basic sale integrity are incomplete.',
     'Gross profit before returns is not operating profit.',
     'Return-adjusted revenue deducts approved merchandise return values during the selected period.',
     'Sellable returned merchandise reverses historical sale cost; quarantined merchandise does not reverse cost.',
     'Quarantined return cost is informational and is not deducted a second time.',
     'Return-adjusted contribution excludes operating expenses, taxes and subsequent inventory write-offs.',
     'Returns can relate to sales made before the selected reporting period.',
     'Profitability is withheld when historical cost or checked financial integrity is incomplete.',
     'Shift sales metrics include accepted sales within the selected period, not necessarily the entire shift.',
     'Approval status is current status for approvals created within the selected period.'
    ]
   };

  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:60000
  });
 }

 // ==========================================================
 // PURCHASING INTELLIGENCE
 // ==========================================================

 @Get('purchasing')
 @Roles(
  'SUPER_ADMIN',
  'WAREHOUSE_MANAGER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 )
 async purchasing(
  @CurrentUser() user:Principal,
  @Query('locationId') locationId:string,
  @Query('from') from:string,
  @Query('to') to:string
 ){

  const {start,end}=dateRange(from,to);

  const centralFinance=user.roles.some(role=>
   ['FINANCE_OFFICER','FINANCE_MANAGER'].includes(role)
  );

  if(
   locationId&&
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId)
  ){
   throw new BadRequestException('Invalid location identifier');
  }

  const scope=centralFinance
   ?(locationId?{in:[locationId]}:undefined)
   :this.scope(user,locationId);

  return this.db.$transaction(async tx=>{

   const orders=bounded(
    await tx.purchaseOrder.findMany({
     where:{
      warehouseId:scope,
      createdAt:{gte:start,lt:end},
      status:{notIn:['DRAFT','CANCELLED']}
     },
     include:{
      supplier:{select:{id:true,name:true,code:true}},
      lines:true
     },
     orderBy:{createdAt:'desc'},
     take:5001
    }),
    5000,'Purchase orders'
   );

   let orderedUnits=0;
   let receivedUnits=0;
   let orderedValue=zero();
   let receivedValue=zero();
   let integrityExceptions=0;

   const supplierGroups=new Map<string,{
    supplier:string;
    orders:number;
    orderedUnits:number;
    receivedUnits:number;
    orderedValue:Prisma.Decimal;
    receivedValue:Prisma.Decimal;
   }>();

   const rows=orders.map(order=>{

    const ordered=order.lines.reduce(
     (total,line)=>total+line.orderedQty,0
    );

    const received=order.lines.reduce(
     (total,line)=>total+line.receivedQty,0
    );

    const orderedCost=sum(order.lines.map(line=>
     line.unitCost.mul(line.orderedQty)
    ));

    const receivedCost=sum(order.lines.map(line=>
     line.unitCost.mul(line.receivedQty)
    ));

    const valid=order.lines.every(line=>
     line.orderedQty>0&&
     line.receivedQty>=0&&
     line.receivedQty<=line.orderedQty&&
     line.unitCost.gte(0)
    );

    if(!valid)integrityExceptions++;

    orderedUnits+=ordered;
    receivedUnits+=received;
    orderedValue=orderedValue.plus(orderedCost);
    receivedValue=receivedValue.plus(receivedCost);

    const group=supplierGroups.get(order.supplierId)??{
     supplier:order.supplier.name,
     orders:0,
     orderedUnits:0,
     receivedUnits:0,
     orderedValue:zero(),
     receivedValue:zero()
    };

    group.orders++;
    group.orderedUnits+=ordered;
    group.receivedUnits+=received;
    group.orderedValue=group.orderedValue.plus(orderedCost);
    group.receivedValue=group.receivedValue.plus(receivedCost);

    supplierGroups.set(order.supplierId,group);

    return {
     reference:order.reference,
     supplier:order.supplier.name,
     warehouseId:order.warehouseId,
     status:order.status,
     createdAt:order.createdAt.toISOString(),
     receivedAt:order.receivedAt?.toISOString()??null,
     orderedUnits:ordered,
     receivedUnits:received,
     outstandingUnits:ordered-received,
     orderedValue:money(orderedCost),
     receivedValue:money(receivedCost),
     outstandingValue:money(orderedCost.minus(receivedCost)),
     receiptCompletionPercent:ordered
      ?(received/ordered*100).toFixed(2):'0.00',
     integrityValid:valid
    };
   });

   return {
    currency:'PKR',
    from,to,
    generatedAt:new Date().toISOString(),
    summary:{
     purchaseOrders:orders.length,
     suppliers:supplierGroups.size,
     orderedUnits,
     receivedUnits,
     outstandingUnits:orderedUnits-receivedUnits,
     orderedValue:money(orderedValue),
     receivedValue:money(receivedValue),
     outstandingValue:money(orderedValue.minus(receivedValue)),
     receiptCompletionPercent:orderedUnits
      ?(receivedUnits/orderedUnits*100).toFixed(2):'0.00',
     integrityExceptions
    },
    tables:{
     supplierPerformance:Array.from(
      supplierGroups.values()
     ).map(row=>({
      ...row,
      orderedValue:money(row.orderedValue),
      receivedValue:money(row.receivedValue),
      outstandingValue:money(
       row.orderedValue.minus(row.receivedValue)
      ),
      outstandingUnits:
       row.orderedUnits-row.receivedUnits
     })),
     purchaseRegister:rows
    },
    notes:[
     'Purchase order creation-date basis.',
     'Received quantities reflect the current state of selected orders.',
     'Received quantities may include damaged inventory.',
     'Purchase commitments are not reviewed invoice liabilities.',
     'Supplier balances and payment evidence remain in the finance workspace.'
    ]
   };

  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:60000
  });
 }

 // ==========================================================
 // CHAIN-WIDE OPERATIONAL CONTROLS
 // ==========================================================

 @Get('controls')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 async controls(
  @CurrentUser() user:Principal,
  @Query('locationId') locationId:string,
  @Query('from') from:string,
  @Query('to') to:string
 ){

  const {start,end}=dateRange(from,to);
  const scope=this.scope(user,locationId);

  return this.db.$transaction(async tx=>{

   const [transfers,cash,actions,locations]=await Promise.all([

    tx.stockTransfer.findMany({
     where:{
      OR:[
       {sourceId:scope},
       {destinationId:scope}
      ],
      createdAt:{gte:start,lt:end}
     },
     include:{
      source:{select:{name:true}},
      destination:{select:{name:true}}
     },
     orderBy:{createdAt:'desc'},
     take:5001
    }),

    tx.cashReconciliation.findMany({
     where:{
      locationId:scope,
      submittedAt:{gte:start,lt:end}
     },
     orderBy:{submittedAt:'desc'},
     take:5001
    }),

    tx.hqCorrectiveAction.findMany({
     where:{
      locationId:scope,
      status:{not:'COMPLETED'}
     },
     orderBy:{dueAt:'asc'},
     take:5001
    }),

    tx.location.findMany({
     select:{id:true,name:true}
    })

   ]);

   bounded(transfers,5000,'Transfers');
   bounded(cash,5000,'Cash reconciliations');
   bounded(actions,5000,'Corrective actions');

   const names=new Map(
    locations.map(row=>[row.id,row.name])
   );

   const shortages=sum(
    cash.filter(row=>row.variance.lt(0))
     .map(row=>row.variance.abs())
   );

   const overages=sum(
    cash.filter(row=>row.variance.gt(0))
     .map(row=>row.variance)
   );

   const unresolvedShortages=sum(
    cash.filter(row=>
     row.status!=='APPROVED'&&row.variance.lt(0)
    ).map(row=>row.variance.abs())
   );

   const unresolvedOverages=sum(
    cash.filter(row=>
     row.status!=='APPROVED'&&row.variance.gt(0)
    ).map(row=>row.variance)
   );

   const now=new Date();

   const transferStatuses=new Map<string,number>();

   for(const row of transfers){
    transferStatuses.set(
     row.status,
     (transferStatuses.get(row.status)??0)+1
    );
   }

   return {
    currency:'PKR',
    from,to,
    generatedAt:now.toISOString(),
    summary:{
     transfers:transfers.length,
     receivedTransfers:transfers.filter(
      row=>row.status==='RECEIVED'
     ).length,
     dispatchedTransfers:transfers.filter(
      row=>row.status==='DISPATCHED'
     ).length,
     cashReconciliations:cash.length,
     disputedCashReconciliations:cash.filter(
      row=>row.status==='DISPUTED'
     ).length,
     recordedShortages:money(shortages),
     recordedOverages:money(overages),
     unresolvedShortages:money(unresolvedShortages),
     unresolvedOverages:money(unresolvedOverages),
     openCorrectiveActions:actions.length,
     overdueCorrectiveActions:actions.filter(
      row=>row.dueAt<now
     ).length
    },
    tables:{
     transferStatuses:Array.from(
      transferStatuses.entries()
     ).map(([status,count])=>({status,count})),
     transferRegister:transfers.map(row=>({
      reference:row.transferNumber,
      source:row.source.name,
      destination:row.destination.name,
      status:row.status,
      createdAt:row.createdAt.toISOString(),
      dispatchedAt:row.dispatchedAt?.toISOString()??null,
      receivedAt:row.receivedAt?.toISOString()??null
     })),
     cashVarianceRegister:cash.map(row=>({
      reconciliationId:row.id,
      branch:names.get(row.locationId)??row.locationId,
      expectedCash:money(row.expectedCash),
      countedCash:money(row.countedCash),
      variance:money(row.variance),
      status:row.status,
      submittedAt:row.submittedAt.toISOString()
     })),
     correctiveActionRegister:actions.map(row=>({
      id:row.id,
      branch:names.get(row.locationId)??row.locationId,
      title:row.title,
      priority:row.priority,
      status:row.status,
      dueAt:row.dueAt.toISOString(),
      overdue:row.dueAt<now
     }))
    },
    notes:[
     'Transfers use creation-date basis.',
     'Cash reconciliations use submission-date basis.',
     'Corrective actions show current outstanding obligations regardless of selected dates.',
     'Approved cash reconciliation does not prove recovery of missing cash.'
    ]
   };

  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:60000
  });
 }

 // R11_F2C_REFUND_EXPOSURE

 @Get('refund-exposure')
 @Roles(
  'SUPER_ADMIN',
  'BRANCH_MANAGER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 )
 async refundExposure(
  @CurrentUser() user:Principal,
  @Query('locationId') locationId:string,
  @Query('from') from:string,
  @Query('to') to:string
 ){

  const {start,end}=dateRange(from,to);

  const centralFinance=user.roles.some(role=>
   ['FINANCE_OFFICER','FINANCE_MANAGER'].includes(role)
  );

  if(
   locationId&&
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId)
  ){
   throw new BadRequestException(
    'Invalid location identifier'
   );
  }

  const scope=centralFinance
   ?(locationId?{in:[locationId]}:undefined)
   :this.scope(user,locationId);

  return this.db.$transaction(async tx=>{

   const returns=bounded(
    await tx.posReturn.findMany({
     where:{
      locationId:scope,
      status:'APPROVED',
      createdAt:{gte:start,lt:end}
     },
     select:{
      id:true,
      saleId:true,
      locationId:true,
      createdAt:true,
      location:{
       select:{name:true,code:true}
      }
     },
     orderBy:{createdAt:'desc'},
     take:501
    }),
    500,'Refund exposure positions'
   );

   let returnValue=zero();
   let exchangeCredit=zero();
   let refundDue=zero();
   let ordinaryPaid=zero();
   let historicalPaid=zero();
   let legacyPaid=zero();
   let outstanding=zero();
   let overpayment=zero();
   let blockedOutstanding=zero();

   let reconciliationRequired=0;
   let settledPositions=0;
   let outstandingPositions=0;
   let unresolvedAttempts=0;
   let correctionHolds=0;

   const rows=[];

   const branchGroups=new Map<string,{
    branch:string;
    positions:number;
    due:Prisma.Decimal;
    outstanding:Prisma.Decimal;
    overpayment:Prisma.Decimal;
    blockedOutstanding:Prisma.Decimal;
    reconciliationRequired:number;
   }>();

   for(const ret of returns){

    // Existing authoritative calculation.
    // Financial inconsistencies fail the report rather
    // than silently producing understated liabilities.

    const position=await authoritativeRefundPosition(
     tx,ret.id
    );

    const due=new Prisma.Decimal(
     position.refundDue
    );

    const remaining=new Prisma.Decimal(
     position.refundOutstanding
    );

    const excess=new Prisma.Decimal(
     position.refundOverpayment
    );

    returnValue=returnValue.plus(
     position.originalReturnValue
    );

    exchangeCredit=exchangeCredit.plus(
     position.exchangeCredit
    );

    refundDue=refundDue.plus(due);

    ordinaryPaid=ordinaryPaid.plus(
     position.ordinaryRefundPaid
    );

    historicalPaid=historicalPaid.plus(
     position.historicalRefundPaid
    );

    legacyPaid=legacyPaid.plus(
     position.legacyRefundPaid
    );

    outstanding=outstanding.plus(remaining);
    overpayment=overpayment.plus(excess);

    if(remaining.gt(0)){
     outstandingPositions++;
    }

    if(position.settlementStatus==='SETTLED'){
     settledPositions++;
    }

    if(position.requiresReconciliation){
     reconciliationRequired++;
    }

    if(position.financialCorrectionHold){
     correctionHolds++;
    }

    unresolvedAttempts+=
     position.unresolvedAttemptCount;

    if(position.refundExecutionBlocked){
     blockedOutstanding=
      blockedOutstanding.plus(remaining);
    }

    const branch=branchGroups.get(
     ret.locationId
    )??{
     branch:ret.location.name,
     positions:0,
     due:zero(),
     outstanding:zero(),
     overpayment:zero(),
     blockedOutstanding:zero(),
     reconciliationRequired:0
    };

    branch.positions++;

    branch.due=branch.due.plus(due);

    branch.outstanding=
     branch.outstanding.plus(remaining);

    branch.overpayment=
     branch.overpayment.plus(excess);

    if(position.refundExecutionBlocked){
     branch.blockedOutstanding=
      branch.blockedOutstanding.plus(remaining);
    }

    if(position.requiresReconciliation){
     branch.reconciliationRequired++;
    }

    branchGroups.set(ret.locationId,branch);

    rows.push({
     returnId:ret.id,
     originalSaleId:ret.saleId,
     branch:ret.location.name,
     branchCode:ret.location.code,
     returnDate:ret.createdAt.toISOString(),
     originalReturnValue:
      position.originalReturnValue,
     exchangeCredit:
      position.exchangeCredit,
     refundDue:
      position.refundDue,
     ordinaryRefundPaid:
      position.ordinaryRefundPaid,
     historicalRefundPaid:
      position.historicalRefundPaid,
     legacyRefundPaid:
      position.legacyRefundPaid,
     refundSettled:
      position.refundSettled,
     refundOutstanding:
      position.refundOutstanding,
     refundOverpayment:
      position.refundOverpayment,
     settlementStatus:
      position.settlementStatus,
     unresolvedAttemptCount:
      position.unresolvedAttemptCount,
     activeCorrectionCount:
      position.activeCorrectionCount,
     financialCorrectionHold:
      position.financialCorrectionHold,
     legacyRefundStatus:
      position.legacyRefundStatus,
     requiresReconciliation:
      position.requiresReconciliation,
     refundExecutionBlocked:
      position.refundExecutionBlocked,
     blockers:position.blockers.join(' | '),
     paymentExecutionAuthorized:false
    });
   }

   return {
    currency:'PKR',
    from,to,
    generatedAt:new Date().toISOString(),
    summary:{
     approvedReturnPositions:returns.length,
     originalReturnValue:money(returnValue),
     exchangeCredit:money(exchangeCredit),
     refundDue:money(refundDue),
     ordinaryRefundPaid:money(ordinaryPaid),
     historicalRefundPaid:money(historicalPaid),
     legacyRefundPaid:money(legacyPaid),
     totalRecordedRefundPayments:money(
      ordinaryPaid.plus(historicalPaid).plus(legacyPaid)
     ),
     refundOutstanding:money(outstanding),
     blockedOutstandingRefunds:
      money(blockedOutstanding),
     refundOverpayment:money(overpayment),
     outstandingPositions,
     settledPositions,
     reconciliationRequired,
     unresolvedAttempts,
     correctionHolds
    },
    tables:{
     outstandingRefundRegister:rows.filter(row=>
      Number(row.refundOutstanding)>0
     ),
     branchRefundExposure:Array.from(
      branchGroups.values()
     ).map(row=>({
      branch:row.branch,
      positions:row.positions,
      refundDue:money(row.due),
      refundOutstanding:money(row.outstanding),
      refundOverpayment:money(row.overpayment),
      blockedOutstandingRefunds:
       money(row.blockedOutstanding),
      reconciliationRequired:
       row.reconciliationRequired
     })),
     reconciliationRequired:rows.filter(row=>
      row.requiresReconciliation
     ),
     blockedRefundRegister:rows.filter(row=>
      row.refundExecutionBlocked&&
      Number(row.refundOutstanding)>0
     ),
     overpaymentRegister:rows.filter(row=>
      Number(row.refundOverpayment)>0
     ),
     authoritativeRefundRegister:rows
    },
    notes:[
     'Uses the existing authoritative refund entitlement engine.',
     'Returns are selected by approval status and return creation date.',
     'Refund positions reflect current settlement evidence for the selected returns.',
     'Exchange credits reduce the cash or external refund entitlement.',
     'Ordinary, historical corrective and legacy refund payments are separately disclosed.',
     'Outstanding refunds and overpayments are not netted against each other.',
     'Blocked outstanding amounts require existing workflow controls before payment.',
     'This report does not authorize or execute any refund.',
     'Maximum 500 approved returns per request. Narrow the date or location filters when necessary.',
     'This is a selected return-cohort exposure report, not an historical period-end liability snapshot.'
    ]
   };

  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:60000
  });
 }

 // ==========================================================
 // RETURNS, EXCHANGES AND STAFF ACCOUNTABILITY
 // ==========================================================

 @Get('returns')
 @Roles(
  'SUPER_ADMIN',
  'BRANCH_MANAGER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 )
 async returns(
  @CurrentUser() user:Principal,
  @Query('locationId') locationId:string,
  @Query('from') from:string,
  @Query('to') to:string
 ){

  const {start,end}=dateRange(from,to);

  const centralFinance=user.roles.some(role=>
   ['FINANCE_OFFICER','FINANCE_MANAGER'].includes(role)
  );

  if(
   locationId&&
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId)
  ){
   throw new BadRequestException('Invalid location identifier');
  }

  const scope=centralFinance
   ?(locationId?{in:[locationId]}:undefined)
   :this.scope(user,locationId);

  return this.db.$transaction(async tx=>{

   const returns=bounded(
    await tx.posReturn.findMany({
     where:{
      locationId:scope,
      status:'APPROVED',
      createdAt:{gte:start,lt:end}
     },
     include:{
      lines:true,
      settlements:true,
      exchange:true,
      location:{select:{name:true}},
      sale:{
       select:{
        id:true,
        cashierId:true,
        soldAt:true,
        cashier:{select:{name:true}}
       }
      }
     },
     orderBy:{createdAt:'desc'},
     take:5001
    }),
    5000,'Approved returns'
   );

   const periodSettlements=bounded(
    await tx.posRefundSettlement.findMany({
     where:{
      return:{locationId:scope},
      settledAt:{gte:start,lt:end}
     },
     select:{
      id:true,
      returnId:true,
      method:true,
      amount:true,
      settledAt:true,
      settledById:true
     },
     take:10001
    }),
    10000,'Refund settlements'
   );

   const acceptedSales=await tx.posSale.count({
    where:{
     locationId:scope,
     status:'ACCEPTED',
     soldAt:{gte:start,lt:end}
    }
   });

   let merchandiseValue=zero();
   let unitsReturned=0;
   let quarantinedUnits=0;
   let recordedSettlements=zero();

   const reasons=new Map<string,{
    reason:string;
    returns:number;
    units:number;
    value:Prisma.Decimal;
   }>();

   const rows=returns.map(row=>{

    const value=sum(
     row.lines.map(line=>line.refundAmount)
    );

    const quantity=row.lines.reduce(
     (total,line)=>total+line.quantity,0
    );

    const damaged=row.lines.filter(
     line=>line.quarantined
    ).reduce(
     (total,line)=>total+line.quantity,0
    );

    const settled=sum(
     row.settlements.map(settlement=>settlement.amount)
    );

    merchandiseValue=merchandiseValue.plus(value);
    recordedSettlements=recordedSettlements.plus(settled);

    unitsReturned+=quantity;
    quarantinedUnits+=damaged;

    const reason=reasons.get(row.reason)??{
     reason:row.reason,
     returns:0,
     units:0,
     value:zero()
    };

    reason.returns++;
    reason.units+=quantity;
    reason.value=reason.value.plus(value);

    reasons.set(row.reason,reason);

    return {
     returnId:row.id,
     originalSaleId:row.saleId,
     branch:row.location.name,
     originalCashier:row.sale.cashier.name,
     approvedById:row.approvedById,
     createdAt:row.createdAt.toISOString(),
     originalSoldAt:row.sale.soldAt.toISOString(),
     reason:row.reason,
     units:quantity,
     quarantinedUnits:damaged,
     returnedMerchandiseValue:money(value),
     recordedRefundSettlements:money(settled),
     exchange:!!row.exchange,
     replacementSaleId:row.exchange?.replacementSaleId??null
    };
   });

   return {
    currency:'PKR',
    from,to,
    generatedAt:new Date().toISOString(),
    summary:{
     acceptedSalesInPeriod:acceptedSales,
     approvedReturnEvents:returns.length,
     exchanges:returns.filter(row=>!!row.exchange).length,
     unitsReturned,
     quarantinedUnits,
     returnedMerchandiseValue:money(merchandiseValue),
     settlementsAgainstSelectedReturns:money(recordedSettlements),
     refundSettlementsDuringPeriod:money(
      sum(periodSettlements.map(row=>row.amount))
     ),
     returnEventsPer100Sales:acceptedSales
      ?(returns.length/acceptedSales*100).toFixed(2)
      :null
    },
    tables:{
     returnRegister:rows,
     returnReasons:Array.from(reasons.values()).map(row=>({
      ...row,value:money(row.value)
     })),
     exchangeRegister:rows.filter(row=>row.exchange),
     refundSettlementRegister:periodSettlements.map(row=>({
      ...row,
      amount:money(row.amount),
      settledAt:row.settledAt.toISOString()
     }))
    },
    notes:[
     'Returns are selected by return creation date, not original sale date.',
     'Return events per 100 sales is a period activity ratio, not a sale-cohort return rate.',
     'Returned merchandise value is not necessarily cash refund liability because exchanges may apply credit.',
     'Recorded settlements against selected returns may occur outside the selected period.',
     'Authoritative outstanding refund exposure remains in the existing refund entitlement and finance reconciliation workflows.'
    ]
   };

  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:60000
  });
 }
}
