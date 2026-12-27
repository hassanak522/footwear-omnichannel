import {BadRequestException,ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {Db} from './db';
import {Principal} from './auth';
import {isRetailCentralRoleSet} from './retail-staff-profile';
import {enrichRetailBalances} from './retail-availability';

const key=(l:string,v:string)=>l+':'+v;

type Incoming={
 locationId:string;
 variantId:string;
 requested:number;
 approved:number;
 inTransit:number;
 branchRequests:number;
};

const incomingTotal=(i?:Incoming)=>
 i?i.requested+i.approved+i.inTransit+i.branchRequests:0;

async function pipeline(
 tx:Prisma.TransactionClient,
 warehouseId:string,
 branchIds:string[],
 variantIds:string[]
){
 const incoming=new Map<string,Incoming>();
 const sourcePending=new Map<string,number>();
 const branches=new Set(branchIds);

 if(!variantIds.length)return {incoming,sourcePending};

 const [transfers,requests]=await Promise.all([
  tx.stockTransferItem.findMany({
   where:{
    variantId:{in:variantIds},
    transfer:{
     status:{in:[
      'REQUESTED','APPROVED','PICKING',
      'DISPATCHED','PARTIALLY_RECEIVED'
     ]},
     OR:[
      {sourceId:warehouseId},
      {destinationId:{in:branchIds}}
     ]
    }
   },
   select:{
    variantId:true,
    requestedQty:true,
    dispatchedQty:true,
    receivedQty:true,
    damagedQty:true,
    shortageQty:true,
    transfer:{
     select:{sourceId:true,destinationId:true,status:true}
    }
   },
   take:100001
  }),
  tx.replenishmentRequest.findMany({
   where:{
    status:'REQUESTED',
    transferId:null,
    variantId:{in:variantIds},
    OR:[
     {sourceId:warehouseId},
     {destinationId:{in:branchIds}}
    ]
   },
   select:{
    sourceId:true,
    destinationId:true,
    variantId:true,
    quantity:true
   },
   take:100001
  })
 ]);

 if(transfers.length>100000||requests.length>100000)
  throw new ConflictException('Open replenishment register exceeds planning limit');

 function entry(locationId:string,variantId:string){
  const k=key(locationId,variantId);
  let value=incoming.get(k);

  if(!value){
   value={
    locationId,variantId,
    requested:0,approved:0,inTransit:0,branchRequests:0
   };
   incoming.set(k,value);
  }

  return value;
 }

 function addSoft(variantId:string,quantity:number){
  sourcePending.set(
   variantId,
   (sourcePending.get(variantId)??0)+quantity
  );
 }

 for(const r of transfers){
  const {sourceId,destinationId,status}=r.transfer;

  const quantities=[
   r.requestedQty,r.dispatchedQty,r.receivedQty,
   r.damagedQty,r.shortageQty
  ];

  if(quantities.some(n=>!Number.isSafeInteger(n)||n<0)||
     r.requestedQty===0)
   throw new ConflictException(
    'Invalid open transfer quantity; resolve the transfer first'
   );

  const dispatched=
   status==='DISPATCHED'||status==='PARTIALLY_RECEIVED';

  const qty=dispatched?
   r.dispatchedQty-r.receivedQty-r.damagedQty-r.shortageQty:
   r.requestedQty;

  if(qty<0)
   throw new ConflictException('An open transfer has inconsistent receipt quantities');

  // Approved transfers are already reserved in stock balances.
  // Deduct only unreserved requested transfers here.
  if(status==='REQUESTED'&&sourceId===warehouseId)
   addSoft(r.variantId,qty);

  if(!branches.has(destinationId)||!qty)continue;

  const i=entry(destinationId,r.variantId);

  if(status==='REQUESTED')i.requested+=qty;
  else if(dispatched)i.inTransit+=qty;
  else i.approved+=qty;
 }

 for(const r of requests){
  if(!Number.isSafeInteger(r.quantity)||r.quantity<1)
   throw new ConflictException('Invalid pending branch request quantity');

  if(r.sourceId===warehouseId)
   addSoft(r.variantId,r.quantity);

  if(branches.has(r.destinationId))
   entry(r.destinationId,r.variantId).branchRequests+=r.quantity;
 }

 return {incoming,sourcePending};
}

function validStock(b:{
 onHand:number;
 reservedOnline:number;
 reservedReplenish:number;
 reservedOffline:number;
 quarantined:number;
 safetyBuffer:number;
 integrityValid:boolean;
 tradeEligible:boolean;
 retailAvailable:number;
}){
 return b.integrityValid&&b.tradeEligible&&[
  b.onHand,b.reservedOnline,b.reservedReplenish,
  b.reservedOffline,b.quarantined,b.safetyBuffer,b.retailAvailable
 ].every(n=>Number.isSafeInteger(n)&&n>=0);
}

export async function replenishmentSnapshot(
 db:Db,
 u:Principal,
 warehouseId:string,
 rawDays?:string,
 rawSearch?:string
){
 // Central warehouse operators can plan physical branch replenishment from
 // their one assigned warehouse. The snapshot contains only operational unit
 // availability, incoming quantities and aggregate accepted POS units.
 if(!u.roles.includes('SUPER_ADMIN')&&
    !(isRetailCentralRoleSet(u.roles)&&u.locations.length===1&&u.locations.includes(warehouseId)))
  throw new ForbiddenException('Owner or assigned central warehouse planning access required');

 if(typeof warehouseId!=='string'||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(warehouseId))
  throw new BadRequestException('Select a warehouse');

 const days=rawDays===undefined?30:Number(rawDays);

 if(!Number.isSafeInteger(days)||days<7||days>90)
  throw new BadRequestException('Demand history must cover 7-90 days');

 if(rawSearch!==undefined&&typeof rawSearch!=='string')
  throw new BadRequestException('Invalid catalog search');

 const search=(rawSearch??'').trim();

 if(search.length>100)
  throw new BadRequestException('Catalog search must not exceed 100 characters');

 return db.$transaction(async tx=>{
  const asOf=new Date();
  const from=new Date(asOf.getTime()-days*86400000);

  const warehouse=await tx.location.findFirst({
   where:{id:warehouseId,type:'WAREHOUSE',active:true},
   select:{id:true}
  });

  if(!warehouse)throw new BadRequestException('Active warehouse required');

  const branches=await tx.location.findMany({
   where:{active:true,type:'BRANCH'},
   select:{id:true,name:true,code:true},
   orderBy:{code:'asc'}
  });

  if(branches.length>100)
   throw new ConflictException('Planning snapshot supports up to 100 active branches');

  const where:Prisma.ProductVariantWhereInput={
   active:true,
   product:{
    active:true,
    enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY']}
   }
  };

  if(search){
   where.OR=[
    {sku:{contains:search,mode:'insensitive'}},
    {size:{contains:search,mode:'insensitive'}},
    {color:{contains:search,mode:'insensitive'}},
    {product:{title:{contains:search,mode:'insensitive'}}}
   ];
  }

  const variants=await tx.productVariant.findMany({
   where,
   select:{
    id:true,productId:true,sku:true,size:true,color:true,
    product:{select:{title:true}}
   },
   orderBy:{sku:'asc'},
   take:10001
  });

  if(variants.length>10000)
   throw new ConflictException(
    'Catalog range exceeds 10,000 variants. Narrow the catalog search.'
   );

  const ids=variants.map(v=>v.id);
  const branchIds=branches.map(b=>b.id);
  const locations=[warehouseId,...branchIds];

  const [raw,flow,sales]=await Promise.all([
   tx.stockBalance.findMany({
    where:{
     locationId:{in:locations},
     variantId:{in:ids}
    },
    take:75001
   }),
   pipeline(tx,warehouseId,branchIds,ids),
   branchIds.length&&ids.length?
    tx.$queryRaw<{
     locationId:string;
     variantId:string;
     soldUnits:bigint;
    }[]>`
     SELECT
      s."locationId",
      l."variantId",
      SUM(l."quantity")::bigint AS "soldUnits"
     FROM "PosSaleLine" l
     JOIN "PosSale" s ON s."id"=l."saleId"
     WHERE s."status"='ACCEPTED'
      AND s."soldAt">=${from}
      AND s."soldAt"<${asOf}
      AND s."locationId" IN (
       ${Prisma.join(branchIds.map(id=>Prisma.sql`${id}::uuid`))}
      )
      AND l."variantId" IN (
       ${Prisma.join(ids.map(id=>Prisma.sql`${id}::uuid`))}
      )
     GROUP BY s."locationId",l."variantId"
     LIMIT 50001
    `:
    Promise.resolve([] as {
     locationId:string;
     variantId:string;
     soldUnits:bigint;
    }[])
  ]);

  if(raw.length>75000||sales.length>50000)
   throw new ConflictException(
    'Planning snapshot exceeds supported size. Narrow the catalog search.'
   );

  const positions=await enrichRetailBalances(tx,raw);

  const salesRows=sales.map(x=>{
   const soldUnits=Number(x.soldUnits);

   if(!Number.isSafeInteger(soldUnits)||soldUnits<0||
      soldUnits>2147483647)
    throw new ConflictException('Invalid POS sales quantity');

   return {
    locationId:x.locationId,
    variantId:x.variantId,
    soldUnits
   };
  });

  const unreviewedRows=await tx.$queryRaw<{requests:number;pairs:string}[]>`
   SELECT COUNT(*)::int AS requests,
    COALESCE(SUM((SELECT SUM((line->>'quantity')::bigint) FROM jsonb_array_elements(e.payload->'transfer'->'items') AS line)),0)::text AS pairs
   FROM "IntegrationEvent" e
   WHERE e.source='R22_BRANCH_REQUEST_DRAFT' AND e.payload->'transfer'->>'sourceId'=${warehouseId}
   AND COALESCE(e.payload->'transfer'->>'stockChannel','')<>'NON_TRADE'
   AND NOT EXISTS(SELECT 1 FROM "IntegrationEvent" d WHERE d."idempotencyKey"='r22b:decision:'||e."eventType")
  `;
  const result={
   unreviewedBranchDemand:unreviewedRows[0],
   warehouseId,
   asOf:asOf.toISOString(),
   days,
   search,
   branches,
   variants:variants.map(({product,...v})=>({
    ...v,productTitle:product.title
   })),
   balances:positions.map(b=>({
    locationId:b.locationId,
    variantId:b.variantId,
    version:b.version,
    available:validStock(b)?b.retailAvailable:0,
    valid:validStock(b)
   })),
   incoming:[...flow.incoming.values()],
   sourcePending:[...flow.sourcePending].map(
    ([variantId,quantity])=>({variantId,quantity})
   ),
   sales:salesRows
  };

  if(Buffer.byteLength(JSON.stringify(result),'utf8')>4*1024*1024)
   throw new ConflictException(
    'Planning snapshot is too large. Narrow the catalog search.'
   );

  return result;
 },{
  isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
  timeout:60000,
  maxWait:10000
 });
}

type GuardLine={
 variantId:string;
 sourceVersion:number;
 destinationVersion:number;
 incomingQty:number;
};

const version=(n:unknown):n is number=>
 typeof n==='number'&&Number.isSafeInteger(n)&&n>=-1;

export async function assertPlanningGuard(
 tx:Prisma.TransactionClient,
 sourceId:string,
 destinationId:string,
 items:{variantId:string;quantity:number}[],
 guard:Record<string,unknown>
){
 if(!guard||!Array.isArray(guard.lines)||
    guard.lines.length!==items.length||items.length>250)
  throw new BadRequestException(
   'Complete planner evidence required (maximum 250 SKUs)'
  );

 const evidence=new Map<string,GuardLine>();

 for(const raw of guard.lines){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))
   throw new BadRequestException('Invalid planner evidence');

  const r=raw as Record<string,unknown>;

  if(typeof r.variantId!=='string'||
     !version(r.sourceVersion)||
     !version(r.destinationVersion)||
     typeof r.incomingQty!=='number'||
     !Number.isSafeInteger(r.incomingQty)||
     r.incomingQty<0||
     evidence.has(r.variantId))
   throw new BadRequestException('Invalid planner evidence');

  evidence.set(r.variantId,{
   variantId:r.variantId,
   sourceVersion:r.sourceVersion,
   destinationVersion:r.destinationVersion,
   incomingQty:r.incomingQty
  });
 }

 const ids=items.map(i=>i.variantId);

 const [balances,flow]=await Promise.all([
  tx.stockBalance.findMany({
   where:{
    locationId:{in:[sourceId,destinationId]},
    variantId:{in:ids}
   }
  }),
  pipeline(tx,sourceId,[destinationId],ids)
 ]);

 const positions=await enrichRetailBalances(tx,balances);

 const lookup=new Map(
  positions.map(b=>[key(b.locationId,b.variantId),b])
 );

 for(const item of items){
  const e=evidence.get(item.variantId);
  const source=lookup.get(key(sourceId,item.variantId));
  const dest=lookup.get(key(destinationId,item.variantId));

  const incoming=incomingTotal(
   flow.incoming.get(key(destinationId,item.variantId))
  );

  if(!e||!source||!validStock(source)||
     (dest&&!validStock(dest))||
     source.version!==e.sourceVersion||
     (dest?.version??-1)!==e.destinationVersion||
     incoming!==e.incomingQty)
   throw new ConflictException(
    'Stock or incoming replenishment changed. Refresh the plan.'
   );

  const free=Math.max(
   0,
   source.retailAvailable-(flow.sourcePending.get(item.variantId)??0)
  );

  if(item.quantity>free)
   throw new ConflictException(
    'Pending requests exceed available warehouse allocation. Refresh the plan.'
   );
 }
}
