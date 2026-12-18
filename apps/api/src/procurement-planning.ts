import {
 BadRequestException,
 ConflictException,
 ForbiddenException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';
import {Db} from './db';
import {Principal} from './auth';

type Tx=Prisma.TransactionClient;

type Coverage={
 variantId:string;
 sourceVersion:number;
 issued:number;
 prepared:number;
 requisitions:number;
 legacy:number;
};

function id(value:unknown):string{
 if(typeof value!=='string'||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
  throw new BadRequestException('Valid planning identifier required');

 return value.toLowerCase();
}

function count(value:unknown,min=0):number{
 if(typeof value!=='number'||
    !Number.isSafeInteger(value)||value<min)
  throw new BadRequestException('Invalid planning quantity');

 return value;
}

function requireHQ(user:Principal){
 if(!user.roles.includes('SUPER_ADMIN'))
  throw new ForbiddenException('HQ procurement planning access required');
}

async function coverage(
 tx:Tx,
 warehouseId:string,
 variantIds:string[]
){
 const map=new Map<string,Coverage>(
  variantIds.map(variantId=>[
   variantId,{
    variantId,
    sourceVersion:-1,
    issued:0,
    prepared:0,
    requisitions:0,
    legacy:0
   }
  ])
 );

 const [balances,orderLines,requestLines]=await Promise.all([
  tx.stockBalance.findMany({
   where:{locationId:warehouseId,variantId:{in:variantIds}},
   select:{variantId:true,version:true}
  }),

  tx.purchaseOrderLine.findMany({
   where:{
    variantId:{in:variantIds},
    order:{
     warehouseId,
     status:{in:['DRAFT','SUBMITTED']}
    }
   },
   select:{
    variantId:true,
    orderedQty:true,
    receivedQty:true,
    order:{
     select:{
      status:true,
      procurementExecution:{
       select:{
        status:true,
        purpose:true,
        destinationChannel:true
       }
      }
     }
    }
   },
   take:50001
  }),

  tx.procurementRequisitionLine.findMany({
   where:{
    variantId:{in:variantIds},
    requisition:{
     destinationLocationId:warehouseId,
     purpose:'RETAIL_MERCHANDISE',
     purchaseOrderId:null,
     status:{in:[
      'DRAFT','SUBMITTED',
      'MANAGER_APPROVED','APPROVED'
     ]}
    }
   },
   select:{variantId:true,quantity:true},
   take:50001
  })
 ]);

 if(orderLines.length>50000||requestLines.length>50000)
  throw new ConflictException('Open purchasing register exceeds planning limit');

 for(const b of balances){
  const row=map.get(b.variantId);
  if(row)row.sourceVersion=b.version;
 }

 for(const l of orderLines){
  const row=map.get(l.variantId);
  if(!row)continue;

  if(!Number.isSafeInteger(l.orderedQty)||
     !Number.isSafeInteger(l.receivedQty)||
     l.orderedQty<0||
     l.receivedQty<0||
     l.receivedQty>l.orderedQty)
   throw new ConflictException('Invalid outstanding purchase quantity');

  const remaining=l.orderedQty-l.receivedQty;
  const e=l.order.procurementExecution;

  if(!e){
   if(l.order.status==='SUBMITTED')
    row.legacy+=remaining;
   continue;
  }

  if(e.purpose!=='RETAIL_MERCHANDISE'||
     e.destinationChannel!=='RETAIL')
   continue;

  if(l.order.status==='SUBMITTED'&&
     ['ISSUED','PARTIALLY_RECEIVED'].includes(e.status)){
   row.issued+=remaining;
  }else if(l.order.status==='DRAFT'&&
           ['PREPARED','APPROVED'].includes(e.status)){
   row.prepared+=remaining;
  }
 }

 for(const l of requestLines){
  const row=map.get(l.variantId);

  if(!Number.isSafeInteger(l.quantity)||l.quantity<1)
   throw new ConflictException('Invalid open requisition quantity');

  if(row)row.requisitions+=l.quantity;
 }

 return map;
}

export async function procurementPlanningContext(
 db:Db,
 user:Principal,
 body:any
){
 requireHQ(user);

 const warehouseId=id(body?.warehouseId);

 if(!Array.isArray(body?.variantIds)||
    body.variantIds.length<1||body.variantIds.length>250)
  throw new BadRequestException('Select one to 250 purchasing SKUs');

 const variantIds=body.variantIds.map(id) as string[];

 if(new Set(variantIds).size!==variantIds.length)
  throw new BadRequestException('Duplicate planning variants');

 return db.$transaction(async tx=>{
  const now=new Date();

  const warehouse=await tx.location.findFirst({
   where:{id:warehouseId,active:true,type:'WAREHOUSE'},
   select:{id:true,name:true}
  });

  if(!warehouse)
   throw new BadRequestException('Active warehouse required');

  const eligible=await tx.productVariant.count({
   where:{
    id:{in:variantIds},
    active:true,
    product:{
     active:true,
     enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY']}
    }
   }
  });

  if(eligible!==variantIds.length)
   throw new ConflictException('Planning includes unavailable merchandise');

  const [covered,contracts,templates,history]=await Promise.all([
   coverage(tx,warehouseId,variantIds),

   tx.procurementRateContract.findMany({
    where:{
     status:'ACTIVE',
     currency:'PKR',
     startsAt:{lte:now},
     endsAt:{gt:now},
     supplier:{active:true,procurementBlocked:false},
     lines:{some:{variantId:{in:variantIds}}}
    },
    select:{
     id:true,code:true,title:true,version:true,
     minimumOrderValue:true,
     paymentDays:true,
     startsAt:true,endsAt:true,
     supplier:{
      select:{
       id:true,code:true,name:true,
       minimumOrderValue:true,leadTimeDays:true
      }
     },
     lines:{
      where:{variantId:{in:variantIds}},
      select:{
       variantId:true,
       unitCost:true,
       minimumQuantity:true,
       orderMultiple:true,
       leadTimeDays:true
      }
     }
    },
    orderBy:{code:'asc'},
    take:1001
   }),

   tx.enterpriseAssortment.findMany({
    where:{
     active:true,
     policy:{in:['FULL_CARTON','FULL_ASSORTMENT']},
     product:{
      active:true,
      enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY']}
     },
     lines:{
      some:{variantId:{in:variantIds}},
      every:{variantId:{in:variantIds}}
     }
    },
    select:{
     id:true,productId:true,code:true,name:true,
     version:true,minimumPacks:true,
     lines:{
      select:{variantId:true,quantity:true}
     }
    },
    orderBy:{code:'asc'},
    take:1001
   }),

   tx.purchaseOrderLine.findMany({
    where:{
     variantId:{in:variantIds},
     receivedQty:{gt:0},
     order:{
      warehouseId,
      status:'RECEIVED',
      procurementExecution:{
       is:{
        purpose:'RETAIL_MERCHANDISE',
        destinationChannel:'RETAIL',
        status:{in:['RECEIVED','CLOSED']}
       }
      }
     }
    },
    select:{
     variantId:true,
     unitCost:true,
     order:{
      select:{
       reference:true,
       supplierId:true,
       createdAt:true
      }
     }
    },
    orderBy:[
     {order:{createdAt:'desc'}},
     {id:'desc'}
    ],
    take:5001
   })
  ]);

  if(contracts.length>1000||templates.length>1000)
   throw new ConflictException('Narrow the selected purchasing SKU range');

  const latest=new Map<string,{
   supplierId:string;
   variantId:string;
   unitCost:string;
   reference:string;
   orderedAt:string;
  }>();

  for(const row of history.slice(0,5000)){
   const k=row.order.supplierId+':'+row.variantId;

   if(!latest.has(k)){
    latest.set(k,{
     supplierId:row.order.supplierId,
     variantId:row.variantId,
     unitCost:row.unitCost.toFixed(2),
     reference:row.order.reference,
     orderedAt:row.order.createdAt.toISOString()
    });
   }
  }

  const result={
   warehouseId,
   generatedAt:now.toISOString(),
   coverage:[...covered.values()],
   contracts:contracts.map(c=>({
    ...c,
    minimumOrderValue:c.minimumOrderValue.toFixed(2),
    supplier:{
     ...c.supplier,
     minimumOrderValue:c.supplier.minimumOrderValue.toFixed(2)
    },
    lines:c.lines.map(l=>({
     ...l,unitCost:l.unitCost.toFixed(2)
    }))
   })),
   templates:templates.filter(t=>
    t.minimumPacks>0&&
    t.lines.length>0&&t.lines.length<=100&&
    t.lines.every(l=>
     Number.isSafeInteger(l.quantity)&&
     l.quantity>0&&l.quantity<=10000
    )
   ),
   history:[...latest.values()],
   historyTruncated:history.length>5000
  };

  if(Buffer.byteLength(JSON.stringify(result),'utf8')>4*1024*1024)
   throw new ConflictException('Supplier comparison exceeds snapshot limit; select fewer SKUs');

  return result;
 },{
  isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
  timeout:60000
 });
}

type PlanningLine={
 variantId:string;
 quantity:number;
 estimatedUnitCost:Prisma.Decimal;
};

type PackingVersion={
 kind:string;
 assortmentId:string|null;
 version:number|null;
};

export async function validateProcurementProposal(
 tx:Tx,
 user:Principal,
 requestingLocationId:string,
 destinationLocationId:string,
 supplierId:string|null,
 purpose:string,
 lines:PlanningLine[],
 groups:PackingVersion[],
 raw:any
){
 requireHQ(user);

 if(requestingLocationId!==destinationLocationId||
    purpose!=='RETAIL_MERCHANDISE'||!supplierId)
  throw new BadRequestException(
   'Planning proposals require a retail warehouse and selected supplier'
  );

 if(!raw||!Array.isArray(raw.lines)||
    raw.lines.length!==lines.length||
    lines.length<1||lines.length>250||
    !Array.isArray(raw.templateVersions))
  throw new BadRequestException('Complete procurement proposal evidence required');

 const contractId=id(raw.contractId);
 const contractVersion=count(raw.contractVersion,1);

 const contract=await tx.procurementRateContract.findUnique({
  where:{id:contractId},
  include:{supplier:true,lines:true}
 });

 const now=new Date();

 if(!contract||
    contract.version!==contractVersion||
    contract.supplierId!==supplierId||
    contract.status!=='ACTIVE'||
    contract.currency!=='PKR'||
    contract.startsAt>now||contract.endsAt<=now||
    !contract.supplier.active||
    contract.supplier.procurementBlocked)
  throw new ConflictException('Supplier contract changed; refresh procurement proposal');

 const evidence=new Map<string,any>();

 for(const r of raw.lines){
  const variantId=id(r?.variantId);

  if(evidence.has(variantId))
   throw new BadRequestException('Duplicate procurement proposal evidence');

  evidence.set(variantId,{
   variantId,
   sourceVersion:count(r.sourceVersion,-1),
   issued:count(r.issued),
   prepared:count(r.prepared),
   requisitions:count(r.requisitions),
   legacy:count(r.legacy),
   grossGap:count(r.grossGap,1)
  });
 }

 const current=await coverage(
  tx,destinationLocationId,lines.map(l=>l.variantId)
 );

 let total=new Prisma.Decimal(0);
 const validated=[];

 for(const line of lines){
  const old=evidence.get(line.variantId);
  const fresh=current.get(line.variantId);

  if(!old||!fresh||
     old.sourceVersion!==fresh.sourceVersion||
     old.issued!==fresh.issued||
     old.prepared!==fresh.prepared||
     old.requisitions!==fresh.requisitions||
     old.legacy!==fresh.legacy)
   throw new ConflictException(
    'Stock or open purchasing coverage changed. Refresh the proposal.'
   );

  if(fresh.legacy>0)
   throw new ConflictException(
    'Unclassified legacy purchase commitments require manual review'
   );

  const netGap=Math.max(
   0,
   old.grossGap-fresh.issued-fresh.prepared-fresh.requisitions
  );

  if(netGap<1||line.quantity<netGap||line.quantity>100000)
   throw new ConflictException('Proposal quantity no longer covers the net gap');

  const rate=contract.lines
   .filter(r=>
    r.variantId===line.variantId&&
    r.minimumQuantity<=line.quantity
   )
   .sort((a,b)=>b.minimumQuantity-a.minimumQuantity)[0];

  if(!rate||
     rate.orderMultiple<1||
     line.quantity%rate.orderMultiple!==0||
     rate.unitCost.lte(0)||
     !rate.unitCost.eq(line.estimatedUnitCost))
   throw new ConflictException(
    'Contract rate, minimum quantity or order multiple changed'
   );

  total=total.plus(rate.unitCost.mul(line.quantity));

  validated.push({
   ...fresh,
   grossGap:old.grossGap,
   netGap,
   quantity:line.quantity,
   additionalPairs:line.quantity-netGap,
   contractRateLineId:rate.id,
   unitCost:rate.unitCost.toFixed(2)
  });
 }

 if(total.lt(contract.minimumOrderValue)||
    total.lt(contract.supplier.minimumOrderValue))
  throw new ConflictException('Supplier or contract minimum order value not met');

 const templateVersions=new Map<string,number>();

 for(const item of raw.templateVersions){
  const templateId=id(item?.id);

  if(templateVersions.has(templateId))
   throw new BadRequestException('Duplicate carton version evidence');

  templateVersions.set(templateId,count(item.version,1));
 }

 if(groups.length!==templateVersions.size)
  throw new ConflictException('Incomplete carton version evidence');

 for(const group of groups){
  if(group.kind!=='TEMPLATE'||
     !group.assortmentId||
     templateVersions.get(group.assortmentId)!==group.version)
   throw new ConflictException('Carton template changed; refresh procurement proposal');
 }

 return {
  schemaVersion:1,
  basis:'R18_REPLENISHMENT_GAP',
  contractId,
  contractCode:contract.code,
  contractVersion,
  supplierId,
  warehouseId:destinationLocationId,
  validatedAt:now.toISOString(),
  estimatedTotal:total.toFixed(2),
  lines:validated,
  templateVersions:[...templateVersions].map(([id,version])=>({
   id,version
  }))
 };
}
