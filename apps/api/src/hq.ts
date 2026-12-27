import {
 enrichRetailBalances
} from './retail-availability';
// R12_FINAL_HQ_AVAILABILITY

import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Controller, Get, Post, Query, UseGuards, BadRequestException } from '@nestjs/common';
import { IsDateString, IsIn, IsOptional, IsUUID } from 'class-validator';
import { Db } from './db';
import { businessOverview } from './business-overview';
import {ownerInbox} from './owner-inbox';
import { CurrentUser, Principal, JwtAuthGuard, Roles, RolesGuard } from './auth';

class PeriodQuery {
 @IsOptional() @IsDateString() from?: string;
 @IsOptional() @IsDateString() to?: string;
 @IsOptional() @IsUUID() locationId?: string;
}

class BusinessPeriodQuery extends PeriodQuery {
 @IsOptional() @IsIn(['UTC','Asia/Karachi']) calendar?:'UTC'|'Asia/Karachi';
}

@Controller('hq')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN')
export class HqController {
 constructor(private readonly db: Db) {}
 private period(q: PeriodQuery) {
  const to = q.to ? new Date(q.to) : new Date();
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 86400000);
  if (!(from < to) || to.getTime() - from.getTime() > 366 * 86400000) throw new BadRequestException('Invalid period (maximum 366 days; to is exclusive)');
  return { from, to };
 }
 @Get('business-overview')
 async businessOverview(@Query() q:BusinessPeriodQuery){

  if(q.locationId){
   throw new BadRequestException(
    'Business overview uses enterprise-wide scope'
   );
  }

  if(q.calendar==='Asia/Karachi'){
   const day=86400000,offset=300*60000;
   const today=new Date(Date.now()+offset).toISOString().slice(0,10);
   const next=new Date(Date.parse(today+'T00:00:00Z')+day).toISOString().slice(0,10);
   const start=new Date(Date.parse(next+'T00:00:00Z')-30*day).toISOString().slice(0,10);
   const boundary=(value:string)=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new BadRequestException('Use calendar dates YYYY-MM-DD');
    const ms=Date.parse(value+'T00:00:00Z');
    if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,10)!==value)throw new BadRequestException('Invalid calendar date');
    return new Date(ms-offset);
   };
   const from=boundary(q.from??start),to=boundary(q.to??next);
   if(to<=from||to.getTime()-from.getTime()>366*day||to>boundary(next))throw new BadRequestException('Invalid Pakistan reporting period');
   return businessOverview(this.db,from,to,'Asia/Karachi');
  }

  const now=new Date();

  const defaultTo=new Date(Date.UTC(
   now.getUTCFullYear(),
   now.getUTCMonth(),
   now.getUTCDate()+1
  ));

  const defaultFrom=new Date(
   defaultTo.getTime()-30*86400000
  );

  const {from,to}=this.period({
   from:q.from??defaultFrom.toISOString(),
   to:q.to??defaultTo.toISOString()
  });

  if(
   from.toISOString().slice(11)!=='00:00:00.000Z'||
   to.toISOString().slice(11)!=='00:00:00.000Z'||
   to.getTime()>defaultTo.getTime()
  ){

   throw new BadRequestException(
    'Business overview requires valid UTC calendar dates'
   );
  }

  return businessOverview(this.db,from,to);
 }

 @Get('overview')
 async overview(@Query() q: PeriodQuery) {
  const {from,to}=this.period(q);
  const locationFilter=q.locationId?{locationId:q.locationId}:{};
  const [locations,balances,accepted,conflicts,openShifts,transfers,returns] = await Promise.all([
   this.db.location.findMany({where:q.locationId?{id:q.locationId}:{},select:{id:true,code:true,name:true,type:true,active:true}}),
   this.db.stockBalance.findMany({where:locationFilter,select:{locationId:true,variantId:true,onHand:true,reservedOnline:true,reservedReplenish:true,reservedOffline:true,quarantined:true,safetyBuffer:true}}),
   this.db.posSale.aggregate({where:{...locationFilter,status:'ACCEPTED',soldAt:{gte:from,lt:to}},_count:{_all:true},_sum:{total:true}}),
   this.db.posSale.count({where:{...locationFilter,status:'STOCK_CONFLICT',soldAt:{gte:from,lt:to}}}),
   this.db.posShift.count({where:{...locationFilter,status:'OPEN'}}),
   this.db.stockTransfer.count({where:{status:{in:['DISPATCHED','PARTIALLY_RECEIVED']},...(q.locationId?{OR:[{sourceId:q.locationId},{destinationId:q.locationId}]}:{})}}),
   this.db.posReturn.aggregate({where:{...(q.locationId?{locationId:q.locationId}:{}),createdAt:{gte:from,lt:to}},_count:{_all:true}}),
  ]);
  const retailSummaryBalances=await enrichRetailBalances(
   this.db,balances
  );

  const stock=balances.reduce((a,b)=>{a.onHand+=b.onHand;a.reservedOnline+=b.reservedOnline;a.reservedReplenish+=b.reservedReplenish;a.reservedOffline+=b.reservedOffline;a.quarantined+=b.quarantined;a.safetyBuffer+=b.safetyBuffer;return a;},{onHand:0,reservedOnline:0,reservedReplenish:0,reservedOffline:0,quarantined:0,safetyBuffer:0});
  return {period:{from,to,timezone:'UTC',toExclusive:true},locations,stock:{...stock,available:retailSummaryBalances.reduce(
    (n,b)=>n+(b.integrityValid?b.retailAvailable:0),0
   ),
   wholesaleOwned:retailSummaryBalances.reduce(
    (n,b)=>n+b.wholesaleOwned,0
   ),
   wholesaleReserved:retailSummaryBalances.reduce(
    (n,b)=>n+b.wholesaleReserved,0
   ),
   nonTradeOwned:retailSummaryBalances.reduce(
    (n,b)=>n+b.nonTradeOwned,0
   )},pos:{acceptedSales:accepted._count._all,grossAcceptedSales:accepted._sum.total?.toString()??'0',stockConflicts:conflicts,openShifts,approvedReturnCount:returns._count._all},transfers:{inTransit:transfers},notes:['POS sales use soldAt, not sync time. Offline sales not yet synced are excluded.','Gross accepted sales are not net revenue: returns, refunds, taxes, and payment settlement are not deducted.','Stock is a current snapshot, not an as-of-period stock balance.']};
 }

 @Post('stock-availability-snapshots')
 async captureStockAvailability() {
  const batchId = randomUUID();
  const capturedAt = new Date();

  const balances = await this.db.stockBalance.findMany({
   where: {
    location: {
     type: 'BRANCH',
     active: true
    }
   },
   select: {
    locationId: true,
    variantId: true,
    onHand: true,
    quarantined: true,
    reservedOnline: true,
    reservedReplenish:true,reservedOffline:true,
    safetyBuffer: true
   }
  });

  if (balances.length === 0) {
   throw new BadRequestException(
    'No active branch stock balances available for capture'
   );
  }

  const records = balances.map(b => {
   const available = Math.max(
    0,
    b.onHand -
    b.quarantined -
    b.reservedOnline -
    b.reservedReplenish-b.reservedOffline -
    b.safetyBuffer
   );

   return {
    batchId,
    capturedAt,
    locationId: b.locationId,
    variantId: b.variantId,
    onHand: b.onHand,
    quarantined: b.quarantined,
    reservedOnline: b.reservedOnline,
    reservedReplenish: b.reservedReplenish,reservedOffline:b.reservedOffline,
    safetyBuffer: b.safetyBuffer,
    available
   };
  });

  const result =
   await this.db.stockAvailabilitySnapshot.createMany({
    data: records
   });

  if (result.count !== records.length) {
   throw new BadRequestException(
    'Snapshot capture count mismatch'
   );
  }

  return {
   success: true,
   batchId,
   capturedAt: capturedAt.toISOString(),
   capturedRows: result.count,
   note:
    'Snapshot recorded successfully. ' +
    'Inventory balances were not modified.'
  };
 }

 @Get('stock-availability-snapshots')
 async stockAvailabilityHistory() {
  const batches =
   await this.db.stockAvailabilitySnapshot.groupBy({
    by: ['batchId', 'capturedAt'],
    _count: {
     _all: true
    },
    orderBy: {
     capturedAt: 'desc'
    },
    take: 30
   });

  const batchIds = batches.map(b => b.batchId);

  const [snapshots, locations] = await Promise.all([
   batchIds.length > 0
    ? this.db.stockAvailabilitySnapshot.findMany({
       where: {
        batchId: {
         in: batchIds
        }
       },
       select: {
        batchId: true,
        locationId: true,
        variantId: true,
        capturedAt: true,
        available: true
       }
      })
    : Promise.resolve([]),

   this.db.location.findMany({
    where: {
     type: 'BRANCH'
    },
    select: {
     id: true,
     name: true
    }
   })
  ]);

  const locationNames = new Map(
   locations.map(l => [l.id, l.name])
  );

  return {
   batches: batches.map(b => ({
    batchId: b.batchId,
    capturedAt: b.capturedAt,
    rows: b._count._all
   })),

   rows: snapshots.map(s => ({
    batchId: s.batchId,
    locationId: s.locationId,
    variantId: s.variantId,
    branchName:
     locationNames.get(s.locationId) || s.locationId,
    capturedAt: s.capturedAt,
    available: s.available
   })),

   notes: [
    'Snapshots represent inventory at a recorded instant.',
    'Zero availability is confirmed only at capture time.',
    'Stockout duration cannot be inferred between captures.',
    'The most recent 30 snapshot batches are returned.',
    'Historical records do not change stock balances.'
   ]
  };
 }
 @Get('pos-forecast-accuracy')
 async posForecastAccuracy(@Query() q:PeriodQuery) {
  const {from,to}=this.period(q);
  const duration=(to.getTime()-from.getTime())/86400000;

  if(duration<14 || duration>90){
   throw new BadRequestException(
    'Forecast analysis requires 14 to 90 days'
   );
  }

  const sales=await this.db.posSale.findMany({
   where:{
    status:'ACCEPTED',
    soldAt:{gte:from,lt:to},
    location:{
     type:'BRANCH',
     active:true
    },
    ...(q.locationId?{locationId:q.locationId}:{})
   },
   select:{
    locationId:true,
    soldAt:true,
    lines:{
     select:{variantId:true,quantity:true}
    }
   },
   orderBy:{soldAt:'asc'},
   take:10001
  });

  if(sales.length>10000){
   throw new BadRequestException(
    'More than 10000 accepted sales in this period. '+
    'Use a shorter date range; partial results are not returned.'
   );
  }

  const balances=await this.db.stockBalance.findMany({
   where:{
    location:{
     type:'BRANCH',
     active:true,
     ...(q.locationId?{id:q.locationId}:{})
    }
   },
   select:{
    locationId:true,variantId:true,
    onHand:true,quarantined:true,
    reservedOnline:true,reservedReplenish:true,reservedOffline:true,
    safetyBuffer:true,
    location:{select:{name:true}},
    variant:{select:{sku:true}}
   }
  });

  const split=from.getTime()+
   (to.getTime()-from.getTime())*0.7;
  const trainDays=(split-from.getTime())/86400000;
  const testDays=(to.getTime()-split)/86400000;
  const recentStart=to.getTime()-7*86400000;
  const previousStart=to.getTime()-14*86400000;

  const demand=new Map<string,{
   train:number;test:number;
   recent:number;previous:number;
  }>();

  for(const sale of sales){
   const time=sale.soldAt.getTime();

   for(const line of sale.lines){
    const key=sale.locationId+':'+line.variantId;
    const current=demand.get(key)||{
     train:0,test:0,recent:0,previous:0
    };

    if(time<split)current.train+=line.quantity;
    else current.test+=line.quantity;

    if(time>=recentStart)current.recent+=line.quantity;
    else if(time>=previousStart)
     current.previous+=line.quantity;

    demand.set(key,current);
   }
  }

  const retailAvailability=new Map(
   (await enrichRetailBalances(this.db,balances))
    .map(b=>[
     b.locationId+':'+b.variantId,
     b.integrityValid?b.retailAvailable:0
    ])
  );

  const rows=balances.map(b=>{
   const key=b.locationId+':'+b.variantId;
   const d=demand.get(key)||{
    train:0,test:0,recent:0,previous:0
   };

   const available=retailAvailability.get(
     b.locationId+':'+b.variantId
    )??0;

   const historicalDaily=d.train/trainDays;
   const predictedTest=historicalDaily*testDays;
   const recentDaily=d.recent/7;
   const previousDaily=d.previous/7;
   const daysCover=recentDaily>0
    ?available/recentDaily:null;

   const risk=recentDaily===0?'INSUFFICIENT SIGNAL':
    available===0?'OUT OF STOCK NOW':
    daysCover!==null && daysCover<=3?'CRITICAL':
    daysCover!==null && daysCover<=7?'HIGH':'NORMAL';

   return {
    locationId:b.locationId,
    branchName:b.location.name,
    variantId:b.variantId,
    sku:b.variant.sku,
    available,
    trainingUnits:d.train,
    testUnits:d.test,
    predictedTestUnits:predictedTest,
    absoluteError:Math.abs(predictedTest-d.test),
    historicalDaily,
    recentDaily,
    previousDaily,
    velocityChangePct:previousDaily>0
     ?(recentDaily-previousDaily)*100/previousDaily
     :null,
    daysCover,
    risk,
    accuracyEligible:d.train>0 && d.test>0
   };
  });

  const eligible=rows.filter(r=>r.accuracyEligible);
  const actual=eligible.reduce((n,r)=>n+r.testUnits,0);
  const error=eligible.reduce((n,r)=>n+r.absoluteError,0);

  return {
   period:{from,to,trainDays,testDays},
   saleCount:sales.length,
   rows,
   accuracy:{
    eligibleSkuBranches:eligible.length,
    wapePct:actual>0?100*error/actual:null,
    definition:'Sum absolute errors / sum actual units'
   },
   notes:[
    'Only accepted, synchronized POS sales are included.',
    'Forecast uses the first 70% of the period to predict the final 30%.',
    'WAPE is calculated only for SKU/branch pairs with positive training and test sales.',
    'Velocity compares the latest 7 days against the preceding 7 days.',
    'Stockout risk uses current available stock and recent sales; it does not reconstruct historical stockouts.',
    'Sales are gross units and are not adjusted for returns.',
    'Zero sales may reflect stockouts, inactivity, or insufficient demand.',
    'Analysis is limited to 10000 accepted sales; larger requests fail rather than return incomplete metrics.'
   ]
  };
 }
 @Get('pos-demand-forecast')
 async posDemandForecast(@Query() q:PeriodQuery) {
  const {from,to} = this.period(q);
  const days = (to.getTime()-from.getTime())/86400000;

  const [locations,grouped,balances] = await Promise.all([
   this.db.location.findMany({
    where:{
     type:'BRANCH',
     active:true,
     ...(q.locationId?{id:q.locationId}:{})
    },
    select:{id:true,name:true,code:true}
   }),
   this.db.posSaleLine.groupBy({
    by:['variantId','saleId'],
    where:{
     sale:{
      status:'ACCEPTED',
      soldAt:{gte:from,lt:to},
      ...(q.locationId?{locationId:q.locationId}:{})
     }
    },
    _sum:{quantity:true}
   }),
   this.db.stockBalance.findMany({
    where:{
     location:{
      type:'BRANCH',
      active:true,
      ...(q.locationId?{id:q.locationId}:{})
     }
    },
    select:{
     locationId:true,variantId:true,onHand:true,
     quarantined:true,reservedOnline:true,
     reservedReplenish:true,reservedOffline:true,safetyBuffer:true,
     variant:{select:{sku:true}}
    }
   })
  ]);

  const saleIds = [...new Set(grouped.map(g=>g.saleId))];
  const sales = saleIds.length
   ? await this.db.posSale.findMany({
      where:{id:{in:saleIds}},
      select:{id:true,locationId:true}
     })
   : [];

  const saleLocations = new Map(
   sales.map(s=>[s.id,s.locationId])
  );

  const demand = new Map<string,number>();

  for(const g of grouped){
   const locationId=saleLocations.get(g.saleId);
   if(!locationId)continue;
   const key=locationId+':'+g.variantId;
   demand.set(key,(demand.get(key)||0)+(g._sum.quantity||0));
  }

  const retailAvailability=new Map(
   (await enrichRetailBalances(this.db,balances))
    .map(b=>[
     b.locationId+':'+b.variantId,
     b.integrityValid?b.retailAvailable:0
    ])
  );

  const stockKeys = new Set(
   balances.map(b=>b.locationId+':'+b.variantId)
  );

  return {
   period:{from,to,days,timezone:'UTC',toExclusive:true},
   locations,
   rows:balances.map(b=>{
    const units=demand.get(b.locationId+':'+b.variantId)||0;
    const available=retailAvailability.get(
     b.locationId+':'+b.variantId
    )??0;
    return {
     locationId:b.locationId,
     variantId:b.variantId,
     sku:b.variant.sku,
     soldUnits:units,
     averageDailySales:units/days,
     available,
     hasStockBalance:true
    };
   }),
   soldWithoutBalance:[...demand.entries()]
    .filter(([key])=>!stockKeys.has(key))
    .map(([key,units])=>({key,units})),
   notes:[
    'Accepted POS sales only; unsynced offline sales are excluded.',
    'Demand is gross sales, not adjusted for returns.',
    'Average daily sales includes zero-sale days in the period.',
    'Only branch/SKU combinations with stock balances appear in rows.',
    'Available inventory is a current snapshot, not historical stock.',
    'No-sales does not prove zero demand: stockouts may suppress sales.'
   ]
  };
 }
 // R10_3D34_COMPLETE_EXECUTIVE_SALES_AGGREGATION
 @Get('sales-analytics')
 async salesAnalytics(@Query() q:PeriodQuery){
  const {from,to}=this.period(q);

  const where={
   ...(q.locationId?{locationId:q.locationId}:{}),
   soldAt:{gte:from,lt:to}
  };

  const zero=()=>new Prisma.Decimal(0);

  return this.db.$transaction(async tx=>{

   const grouped=await tx.posSale.groupBy({
    by:['locationId','status'],
    where,
    _count:{_all:true},
    _sum:{total:true}
   });

   const locations=[...new Set(
    grouped.map(row=>row.locationId)
   )];

   const rows=await Promise.all(
    locations.map(async locationId=>{

     const accepted=grouped.find(row=>
      row.locationId===locationId&&
      row.status==='ACCEPTED'
     );

     const conflicted=grouped.find(row=>
      row.locationId===locationId&&
      row.status==='STOCK_CONFLICT'
     );

     const tenders=await tx.posSaleTender.groupBy({
      by:['type'],
      where:{
       sale:{
        locationId,
        status:'ACCEPTED',
        soldAt:{gte:from,lt:to}
       }
      },
      _sum:{amount:true}
     });

     const amount=(type:string)=>
      tenders.find(row=>row.type===type)?._sum.amount??zero();

     const gross=accepted?._sum.total??zero();

     const totalTender=tenders.reduce(
      (sum,row)=>sum.plus(row._sum.amount??zero()),
      zero()
     );

     return {
      locationId,
      acceptedSales:accepted?._count._all??0,
      stockConflicts:conflicted?._count._all??0,

      gross:gross.toFixed(2),

      cash:amount('CASH').toFixed(2),
      card:amount('CARD').toFixed(2),
      other:amount('OTHER').toFixed(2),

      exchangeCredit:
       amount('EXCHANGE_CREDIT').toFixed(2),

      recordedTenderTotal:
       totalTender.toFixed(2),

      tenderDifference:
       gross.minus(totalTender).toFixed(2)
     };

    })
   );

   return {
    period:{from,to,toExclusive:true},
    byLocation:rows,
    returned:grouped.reduce(
     (sum,row)=>sum+row._count._all,0
    ),
    truncated:false,
    aggregationMode:'DATABASE_AGGREGATION',
    note:
     'Complete accepted POS sale totals for the selected period. '+
     'Gross is the recorded sale total, not pre-discount list price. '+
     'Refunds, corrective events, tax and verified bank settlements '+
     'are not netted. Exchange credit is not external cash collection.'
   };

  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:30000
  });
 }

 // R10_3D34_HISTORICAL_COST_COVERAGE
 @Get('sales-cost-coverage')
 async salesCostCoverage(@Query() q:PeriodQuery){
  const {from,to}=this.period(q);

  return this.db.$transaction(async tx=>{

   const rows=await tx.$queryRaw<Array<{
    locationId:string;
    saleLines:bigint;
    soldUnits:bigint;
    knownCostUnits:bigint;
    unknownCostUnits:bigint;
    knownCatalogCost:Prisma.Decimal;
   }>>`
    SELECT
     s."locationId"::text AS "locationId",
     COUNT(*) AS "saleLines",
     SUM(l."quantity") AS "soldUnits",

     COALESCE(SUM(
      CASE WHEN l."unitCostAtSale" IS NOT NULL
       THEN l."quantity" ELSE 0 END
     ),0) AS "knownCostUnits",

     COALESCE(SUM(
      CASE WHEN l."unitCostAtSale" IS NULL
       THEN l."quantity" ELSE 0 END
     ),0) AS "unknownCostUnits",

     COALESCE(SUM(
      l."quantity"*l."unitCostAtSale"
     ),0) AS "knownCatalogCost"

    FROM "PosSaleLine" l
    JOIN "PosSale" s ON s."id"=l."saleId"

    WHERE s."status"='ACCEPTED'
     AND s."soldAt">=${from}
     AND s."soldAt"<${to}
     AND (
      ${q.locationId??null}::uuid IS NULL
      OR s."locationId"=${q.locationId??null}::uuid
     )

    GROUP BY s."locationId"
    ORDER BY s."locationId"
   `;

   const byLocation=rows.map(row=>({
    locationId:row.locationId,
    saleLines:Number(row.saleLines),
    soldUnits:Number(row.soldUnits),
    knownCostUnits:Number(row.knownCostUnits),
    unknownCostUnits:Number(row.unknownCostUnits),
    knownCatalogCost:
     row.knownCatalogCost.toFixed(2),
    completeCostCoverage:
     Number(row.unknownCostUnits)===0,
    coveragePct:Number(row.soldUnits)>0
     ?Math.round(
       Number(row.knownCostUnits)/
       Number(row.soldUnits)*10000
      )/100
     :null
   }));

   const soldUnits=byLocation.reduce(
    (sum,row)=>sum+row.soldUnits,0
   );

   const knownCostUnits=byLocation.reduce(
    (sum,row)=>sum+row.knownCostUnits,0
   );

   const unknownCostUnits=byLocation.reduce(
    (sum,row)=>sum+row.unknownCostUnits,0
   );

   const knownCatalogCost=rows.reduce(
    (sum,row)=>sum.plus(row.knownCatalogCost),
    new Prisma.Decimal(0)
   );

   return {
    period:{from,to,toExclusive:true},
    currency:'PKR',
    costingMethod:'TRANSACTION_TIME_CATALOG_COST',

    summary:{
     soldUnits,
     knownCostUnits,
     unknownCostUnits,
     knownCatalogCost:knownCatalogCost.toFixed(2),

     completeCostCoverage:
      soldUnits>0&&unknownCostUnits===0,

     coveragePct:soldUnits>0
      ?Math.round(
       knownCostUnits/soldUnits*10000
      )/100
      :null
    },

    byLocation,

    notes:[
     'Only accepted POS sale lines are included.',
     'Historical missing costs are not backfilled.',
     'Known catalog cost excludes lines with unknown cost.',
     'Exchange replacement sale lines are included.',
     'Return inventory cost and financial corrections are not netted.',
     'This is not FIFO or weighted-average inventory valuation.',
     'This report is not authoritative net COGS or gross profit.'
    ]
   };

  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:30000
  });
 }

 // R10_3D31_D34_FINANCIAL_EVENT_REPORTING
 @Get('financial-event-summary')
 async financialEventSummary(@Query() q:PeriodQuery){
  const {from,to}=this.period(q);

  const scope=q.locationId
   ?{locationId:q.locationId}
   :{};

  const zero=()=>new Prisma.Decimal(0);

  return this.db.$transaction(async tx=>{

   const [
    economicEvents,
    executions,
    postings,
    closures,
    releases,
    correctionStatuses,
    closedShifts,
    snapshots,
    reconciliations,
    handovers
   ]=await Promise.all([

    tx.posFinancialCorrectionEconomicEvent.groupBy({
     by:['locationId','direction'],
     where:{
      ...scope,
      economicEventAt:{gte:from,lt:to}
     },
     _count:{_all:true},
     _sum:{
      amount:true,
      cashAmount:true,
      cardAmount:true,
      otherAmount:true
     }
    }),

    tx.posFinancialCorrectionExecution.aggregate({
     where:{
      ...scope,
      recordedAt:{gte:from,lt:to}
     },
     _count:{_all:true},
     _sum:{amount:true}
    }),

    tx.posFinancialCorrectionPosting.aggregate({
     where:{
      ...scope,
      postedAt:{gte:from,lt:to}
     },
     _count:{_all:true},
     _sum:{amount:true}
    }),

    tx.posFinancialCorrectionClosure.aggregate({
     where:{
      ...scope,
      authorizedAt:{gte:from,lt:to}
     },
     _count:{_all:true},
     _sum:{amount:true}
    }),

    tx.posFinancialCorrectionRelease.aggregate({
     where:{
      ...scope,
      releasedAt:{gte:from,lt:to}
     },
     _count:{_all:true},
     _sum:{amount:true}
    }),

    tx.posFinancialCorrection.groupBy({
     by:['status'],
     where:{
      ...scope,
      submittedAt:{gte:from,lt:to}
     },
     _count:{_all:true},
     _sum:{amount:true}
    }),

    tx.posShift.count({
     where:{
      ...scope,
      status:'CLOSED',
      closedAt:{gte:from,lt:to}
     }
    }),

    tx.posShiftClosingSnapshot.aggregate({
     where:{
      ...scope,
      closedAt:{gte:from,lt:to}
     },
     _count:{_all:true},
     _sum:{
      expectedCash:true,
      countedCash:true,
      variance:true
     }
    }),

    tx.cashReconciliation.groupBy({
     by:['status'],
     where:{
      ...scope,
      submittedAt:{gte:from,lt:to}
     },
     _count:{_all:true},
     _sum:{variance:true}
    }),

    tx.posCashHandover.groupBy({
     by:['status'],
     where:{
      ...scope,
      shiftId:{
       in:(
        await tx.posShift.findMany({
         where:{
          ...scope,
          status:'CLOSED',
          closedAt:{gte:from,lt:to}
         },
         select:{id:true}
        })
       ).map(s=>s.id)
      }
     },
     _count:{_all:true},
     _sum:{amount:true}
    })

   ]);

   const events=economicEvents.map(row=>({
    locationId:row.locationId,
    direction:row.direction,
    count:row._count._all,
    amount:(row._sum.amount??zero()).toFixed(2),
    cash:(row._sum.cashAmount??zero()).toFixed(2),
    card:(row._sum.cardAmount??zero()).toFixed(2),
    other:(row._sum.otherAmount??zero()).toFixed(2)
   }));

   const stage=(row:{
    _count:{_all:number};
    _sum:{amount:Prisma.Decimal|null};
   })=>({
    count:row._count._all,
    amount:(row._sum.amount??zero()).toFixed(2)
   });

   return {
    period:{from,to,toExclusive:true},
    currency:'PKR',

    economicEvents:events,

    correctionLifecycle:{
     executions:stage(executions),
     postings:stage(postings),
     closures:stage(closures),
     releases:stage(releases)
    },

    correctionStatuses:correctionStatuses.map(row=>({
     status:row.status,
     count:row._count._all,
     amount:(row._sum.amount??zero()).toFixed(2)
    })),

    closing:{
     closedShifts,
     verifiedSnapshots:snapshots._count._all,
     closedWithoutSnapshot:Math.max(
      0,closedShifts-snapshots._count._all
     ),
     expectedCash:
      (snapshots._sum.expectedCash??zero()).toFixed(2),
     countedCash:
      (snapshots._sum.countedCash??zero()).toFixed(2),
     variance:
      (snapshots._sum.variance??zero()).toFixed(2),

     reconciliations:reconciliations.map(row=>({
      status:row.status,
      count:row._count._all,
      variance:(row._sum.variance??zero()).toFixed(2)
     })),

     handovers:handovers.map(row=>({
      status:row.status,
      count:row._count._all,
      amount:(row._sum.amount??zero()).toFixed(2)
     }))
    },

    notes:[
     'Economic events use economicEventAt.',
     'Lifecycle stages use their respective recorded dates.',
     'Lifecycle stage amounts must not be added together.',
     'Correction statuses reflect current status of submissions in the period.',
     'Reconciliations use submission date and current status.',
     'Handovers use the closing date of their associated shift and current status.',
     'Economic events are presented separately from sales and refund settlements.',
     'This is an operational financial report, not a statutory income statement.'
    ]
   };

  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:30000
  });
 }

 @Get('stock-by-location')
 async stockByLocation(@Query('locationId') locationId?:string){
  if(locationId && !/^[0-9a-f-]{36}$/i.test(locationId))throw new BadRequestException('Invalid locationId');
  const balances=await this.db.stockBalance.findMany({where:locationId?{locationId}:{},include:{location:{select:{code:true,name:true,type:true}},variant:{select:{sku:true}}},orderBy:[{locationId:'asc'},{variantId:'asc'}]});
  const retailBalances=await enrichRetailBalances(
   this.db,balances
  );

  return retailBalances.map(b=>({locationId:b.locationId,location:b.location.name,locationCode:b.location.code,locationType:b.location.type,variantId:b.variantId,sku:b.variant.sku,onHand:b.onHand,reservedOnline:b.reservedOnline,reservedReplenish:b.reservedReplenish,reservedOffline:b.reservedOffline,quarantined:b.quarantined,safetyBuffer:b.safetyBuffer,available:b.integrityValid?b.retailAvailable:0,
   wholesaleOwned:b.wholesaleOwned,
   wholesaleReserved:b.wholesaleReserved,
   wholesaleAvailable:b.wholesaleAvailable,
   nonTradeOwned:b.nonTradeOwned,
   tradeEligible:b.tradeEligible,
   integrityValid:b.integrityValid,version:b.version}));
 }
 // R10_3D36_OPERATIONAL_CONTROL_SUMMARY
 @Get('operational-control-summary')
 async operationalControlSummary(){

  return this.db.$transaction(async tx=>{

   const [
    activeLocations,
    inactiveLocations,
    activeStaff,
    inactiveStaff,
    rolelessStaff,
    activeDevices,
    inactiveDevices,
    activeDevicesAtInactiveLocations,
    openShifts,
    openShiftsWithInactiveDevices,
    openShiftsWithInactiveCashiers,
    openShiftsAtInactiveLocations,
    stockConflicts,
    dispatchedTransfers,
    partiallyReceivedTransfers,
    openPaymentExceptions,
    paymentExceptionsUnderReview,
    submittedReconciliations,
    disputedReconciliations,
    inventoryAttention
   ]=await Promise.all([

    tx.location.count({
     where:{active:true}
    }),

    tx.location.count({
     where:{active:false}
    }),

    tx.user.count({
     where:{status:'ACTIVE'}
    }),

    tx.user.count({
     where:{status:{not:'ACTIVE'}}
    }),

    tx.user.count({
     where:{
      status:'ACTIVE',
      roles:{none:{}}
     }
    }),

    tx.posDevice.count({
     where:{active:true}
    }),

    tx.posDevice.count({
     where:{active:false}
    }),

    tx.posDevice.count({
     where:{
      active:true,
      location:{active:false}
     }
    }),

    tx.posShift.count({
     where:{status:'OPEN'}
    }),

    tx.posShift.count({
     where:{
      status:'OPEN',
      device:{active:false}
     }
    }),

    tx.posShift.count({
     where:{
      status:'OPEN',
      cashier:{status:{not:'ACTIVE'}}
     }
    }),

    tx.posShift.count({
     where:{
      status:'OPEN',
      location:{active:false}
     }
    }),

    tx.posSale.count({
     where:{status:'STOCK_CONFLICT'}
    }),

    tx.stockTransfer.count({
     where:{status:'DISPATCHED'}
    }),

    tx.stockTransfer.count({
     where:{status:'PARTIALLY_RECEIVED'}
    }),

    tx.paymentException.count({
     where:{status:'OPEN'}
    }),

    tx.paymentException.count({
     where:{status:'UNDER_REVIEW'}
    }),

    tx.cashReconciliation.count({
     where:{status:'SUBMITTED'}
    }),

    tx.cashReconciliation.count({
     where:{status:'DISPUTED'}
    }),

    tx.$queryRaw<Array<{
     lowAvailability:bigint;
     negativeAvailability:bigint;
    }>>`
     SELECT
      COUNT(*) FILTER (
       WHERE b."onHand"
        - b."reservedOnline"
        - b."reservedReplenish"-b."reservedOffline"
        - b."quarantined"
        - b."safetyBuffer"
        <= b."safetyBuffer"
      ) AS "lowAvailability",

      COUNT(*) FILTER (
       WHERE b."onHand"
        - b."reservedOnline"
        - b."reservedReplenish"-b."reservedOffline"
        - b."quarantined"
        - b."safetyBuffer"
        < 0
      ) AS "negativeAvailability"

     FROM "StockBalance" b
     JOIN "Location" l
      ON l."id"=b."locationId"
     WHERE l."active"=true
    `

   ]);

   return {
    generatedAt:new Date().toISOString(),
    aggregationMode:'COMPLETE_DATABASE_COUNTS',

    locations:{
     active:activeLocations,
     inactive:inactiveLocations
    },

    staff:{
     active:activeStaff,
     inactive:inactiveStaff,
     activeWithoutRoles:rolelessStaff
    },

    devices:{
     active:activeDevices,
     inactive:inactiveDevices,
     activeAtInactiveLocations:
      activeDevicesAtInactiveLocations
    },

    shifts:{
     open:openShifts,
     openWithInactiveDevices:
      openShiftsWithInactiveDevices,
     openWithInactiveCashiers:
      openShiftsWithInactiveCashiers,
     openAtInactiveLocations:
      openShiftsAtInactiveLocations
    },

    inventory:{
     lowAvailability:Number(
      inventoryAttention[0]?.lowAvailability??0
     ),
     negativeAvailability:Number(
      inventoryAttention[0]?.negativeAvailability??0
     ),
     stockConflicts
    },

    transfers:{
     dispatched:dispatchedTransfers,
     partiallyReceived:partiallyReceivedTransfers,
     inTransit:
      dispatchedTransfers+partiallyReceivedTransfers
    },

    payments:{
     open:openPaymentExceptions,
     underReview:paymentExceptionsUnderReview,
     unresolved:
      openPaymentExceptions+paymentExceptionsUnderReview
    },

    reconciliation:{
     submitted:submittedReconciliations,
     disputed:disputedReconciliations,
     awaitingAttention:
      submittedReconciliations+disputedReconciliations
    },

    notes:[
     'Counts are current database observations.',
     'Device active status is not live network connectivity.',
     'Stock conflict counts include all recorded STOCK_CONFLICT sales.',
     'Low availability counts stock balance records, not distinct products.',
     'Exception categories may overlap and must not be summed.',
     'This report does not modify operational records.'
    ]
   };

  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:30000
  });
 }

 @Get('owner-inbox')
 @Roles('SUPER_ADMIN')
 approvals(@CurrentUser() user:Principal,@Query('category') category?:string,@Query('offset') offset?:string){
  return ownerInbox(this.db,user.id,category,offset);
 }

 @Get('attention')
 async attention(){
  const [balances,shifts,conflicts,transfers]=await Promise.all([
   this.db.stockBalance.findMany({include:{location:{select:{code:true}},variant:{select:{sku:true}}}}),
   this.db.posShift.findMany({where:{status:'OPEN'},select:{id:true,locationId:true,deviceId:true,openedAt:true},orderBy:{openedAt:'asc'},take:100}),
   this.db.posSale.findMany({where:{status:'STOCK_CONFLICT'},select:{id:true,locationId:true,deviceId:true,localSaleId:true,conflictReason:true,syncedAt:true},orderBy:{syncedAt:'desc'},take:100}),
   this.db.stockTransfer.findMany({where:{status:{in:['DISPATCHED','PARTIALLY_RECEIVED']}},select:{id:true,transferNumber:true,sourceId:true,destinationId:true,dispatchedAt:true,status:true},orderBy:{dispatchedAt:'asc'},take:100})
  ]);
  const retailBalances=await enrichRetailBalances(
   this.db,balances
  );

  return {lowAvailability:retailBalances.filter(
   b=>b.tradeEligible&&
    (!b.integrityValid||b.retailAvailable<=b.safetyBuffer)
  ).map(b=>({locationId:b.locationId,locationCode:b.location.code,variantId:b.variantId,sku:b.variant.sku,onHand:b.onHand,available:b.integrityValid?b.retailAvailable:0,safetyBuffer:b.safetyBuffer})),openShifts:shifts,stockConflicts:conflicts,inTransitTransfers:transfers,limits:{openShifts:100,stockConflicts:100,inTransitTransfers:100},notes:'Attention lists are operational indicators; no automated correction or financial reconciliation is performed.'};
 }
}
