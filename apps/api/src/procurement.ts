import { registerCursor } from './register-cursor';
import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException,
 Controller,
 Get,
 Post,
 Body,
 Param,
 Query,
 UseGuards
} from '@nestjs/common';

import {Prisma} from '@prisma/client';
import {isDeepStrictEqual} from 'node:util';
import {randomUUID} from 'node:crypto';
import {Db} from './db';
import {
 RETAIL_APPROVAL_ACTION,RETAIL_APPROVAL_MODE,
 retailPurchaseActor,recordedRetailScope
} from './retail-procurement-approval';
import {procurementPlanningContext,validateProcurementProposal} from './procurement-planning';
import {
 CARTON_PLAN_ACTION,
 parseCartonPlan,
 buildCartonPlan,
 readCartonPlan,
 readCartonPlans,
 priceCartonComposition
} from './procurement-cartons';

import {
 CurrentUser,
 Principal,
 JwtAuthGuard,
 RolesGuard,
 Roles,
 assertLocation
} from './auth';

const READ_ROLES=[
 'SUPER_ADMIN',
 'PROCUREMENT_MANAGER',
 'PROCUREMENT_OFFICER',
 'WAREHOUSE_MANAGER',
 'BRANCH_MANAGER'
];

const COMMERCIAL_ROLES=[
 'SUPER_ADMIN',
 'PROCUREMENT_MANAGER'
];

const PROCUREMENT_ROLES=[
 'SUPER_ADMIN',
 'PROCUREMENT_MANAGER',
 'PROCUREMENT_OFFICER'
];

const CATEGORIES=[
 'UNCLASSIFIED',
 'FOOTWEAR_FACTORY',
 'FOOTWEAR_WHOLESALER',
 'ACCESSORY_SUPPLIER',
 'PACKAGING_SUPPLIER',
 'OPERATIONAL_SUPPLIER',
 'EQUIPMENT_SUPPLIER',
 'SERVICE_PROVIDER',
 'IMPORTER',
 'OTHER'
] as const;

const PURPOSES=[
 'RETAIL_MERCHANDISE',
 'WHOLESALE_MERCHANDISE',
 'OPERATIONAL_SUPPLIES',
 'CAPITAL_EQUIPMENT',
 'SERVICES'
] as const;

type Tx=Prisma.TransactionClient;

function has(user:Principal,roles:string[]){
 return user.roles.some(role=>roles.includes(role));
}

function requireRole(user:Principal,roles:string[]){
 if(!has(user,roles)){
  throw new ForbiddenException('Procurement permission denied');
 }
}

function uuid(value:unknown,label='Identifier'):string{
 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException(label+': select a valid record');
 }
 return value.toLowerCase();
}

function str(value:unknown,min=1,max=500):string{
 if(typeof value!=='string'){
  throw new BadRequestException('Text value required');
 }

 const result=value.trim();

 if(result.length<min||result.length>max){
  throw new BadRequestException('Invalid text length');
 }

 return result;
}

function optionalText(value:unknown,max=500):string|null{
 if(value===undefined||value===null||(typeof value==='string'&&!value.trim())){
  return null;
 }
 return str(value,1,max);
}

function integer(value:unknown,min:number,max:number):number{
 if(
  typeof value!=='number'||
  !Number.isSafeInteger(value)||
  value<min||
  value>max
 ){
  throw new BadRequestException('Invalid integer value');
 }
 return value;
}

function money(value:unknown,positive=false){
 if(
  typeof value!=='string'||
  !/^\d{1,10}(\.\d{1,2})?$/.test(value)
 ){
  throw new BadRequestException(
   'Monetary values must be decimal strings'
  );
 }

 const result=new Prisma.Decimal(value);

 if(positive&&result.lte(0)){
  throw new BadRequestException('Positive amount required');
 }

 return result;
}


function named<T>(label:string,parse:()=>T):T{
 try{return parse();}catch(e){
  if(e instanceof BadRequestException)throw new BadRequestException(label+': '+e.message);
  throw e;
 }
}

function supplierProfile(body:any,creating=false){
 const opt=(key:string,label:string,max:number)=>named(label,()=>optionalText(body[key],max));
 const defaultValue=(value:any,fallback:any)=>creating&&value===undefined?fallback:value;
 return {
  name:named('Supplier name',()=>str(body.name,2,160)),
  procurementCategory:choice(body.category,CATEGORIES),
  legalName:opt('legalName','Legal name',200),
  registrationNumber:opt('registrationNumber','Registration number',100),
  ntn:opt('ntn','NTN',100),strn:opt('strn','STRN',100),
  phone:opt('phone','Phone',80),email:opt('email','Email',160),
  address:opt('address','Address',500),city:opt('city','City',100),
  contactPerson:opt('contactPerson','Contact person',160),
  paymentDays:named('Payment days (0-365)',()=>integer(defaultValue(body.paymentDays,0),0,365)),
  leadTimeDays:named('Lead time days (0-365)',()=>integer(defaultValue(body.leadTimeDays,0),0,365)),
  minimumOrderValue:named('Minimum order value',()=>money(defaultValue(body.minimumOrderValue,'0'))),
  advancePercentage:named('Advance percentage (0-100)',()=>percentage(defaultValue(body.advancePercentage,'0')))
 };
}

function percentage(value:unknown){
 const result=money(value);
 if(result.gt(100)){
  throw new BadRequestException('Percentage exceeds 100');
 }
 return result;
}

function date(value:unknown){
 if(typeof value!=='string'){
  throw new BadRequestException('Date required');
 }
 const result=new Date(value);
 if(!Number.isFinite(result.getTime())){
  throw new BadRequestException('Invalid date');
 }
 return result;
}

function list(value:unknown,max=500):any[]{
 if(!Array.isArray(value)||!value.length||value.length>max){
  throw new BadRequestException('Invalid line inventory');
 }
 return value;
}

function choice<T extends readonly string[]>(
 value:unknown,
 options:T
):T[number]{
 if(
  typeof value!=='string'||
  !options.includes(value)
 ){
  throw new BadRequestException('Unsupported classification');
 }
 return value as T[number];
}

function purposeAllows(purpose:string,itemClass:string){
 if(
  purpose==='RETAIL_MERCHANDISE'||
  purpose==='WHOLESALE_MERCHANDISE'
 ){
  return ['FOOTWEAR','ACCESSORY'].includes(itemClass);
 }

 if(purpose==='OPERATIONAL_SUPPLIES'){
  return ['PACKAGING','CONSUMABLE'].includes(itemClass);
 }

 if(purpose==='CAPITAL_EQUIPMENT'){
  return itemClass==='FIXED_ASSET';
 }

 return purpose==='SERVICES'&&itemClass==='SERVICE';
}

async function lock(tx:Tx,key:string){
 await tx.$executeRaw`
  SELECT pg_advisory_xact_lock(hashtext(${key}))
 `;
}

async function audit(
 tx:Tx,
 user:Principal,
 action:string,
 entityType:string,
 entityId:string,
 after:unknown
){
 await tx.auditLog.create({
  data:{
   actorId:user.id,
   action,
   entityType,
   entityId,
   after:JSON.parse(JSON.stringify(after))
  }
 });
}

@Controller('procurement')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles(...READ_ROLES)
export class ProcurementController {

 constructor(private readonly db:Db){}

 private transact<T>(work:(tx:Tx)=>Promise<T>){
  return this.db.$transaction(work,{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
   timeout:60000
  });
 }

 private scope(user:Principal){
  return user.roles.includes('SUPER_ADMIN')
   ?{}
   :{
    requestingLocationId:{
     in:user.locations
    }
   };
 }

 private access(user:Principal,locationId:string){
  assertLocation(user,locationId);
 }

 private async policy(tx:Tx){
  const policy=await tx.enterprisePolicy.findUnique({
   where:{code:'PROCUREMENT_MANAGER_APPROVAL_LIMIT'}
  });

  if(
   !policy||
   typeof policy.value!=='number'||
   !Number.isSafeInteger(policy.value)||
   policy.value<0||
   policy.value>10000000
  ){
   throw new ConflictException(
    'Initialize a valid procurement approval policy in HQ first'
   );
  }

  return {
   limit:new Prisma.Decimal(policy.value),
   version:policy.version
  };
 }

 // ==========================================================
 // SESSION AND MASTER DATA
 // ==========================================================

 @Get('session')
 session(@CurrentUser() user:Principal){
  return {
   actorId:user.id,
   roles:user.roles,
   locations:user.locations,
   canManageCommercial:has(user,COMMERCIAL_ROLES),
   canApprove:has(user,[
    'SUPER_ADMIN',
    'PROCUREMENT_MANAGER',
    'WAREHOUSE_MANAGER'
   ]),
   currency:'PKR',
   categories:CATEGORIES,
   purposes:PURPOSES,
   purchaseExecutionEnabled:false
  };
 }

 @Get('locations')
 locations(@CurrentUser() user:Principal){
  return this.db.location.findMany({
   where:{
    active:true,
    type:{in:['WAREHOUSE','BRANCH']},
    ...(!user.roles.includes('SUPER_ADMIN')
     ?{id:{in:user.locations}}:{})
   },
   select:{id:true,code:true,name:true,type:true},
   orderBy:{name:'asc'}
  });
 }

 @Get('receiving-warehouses')
 async receivingWarehouses(){return this.db.location.findMany({where:{active:true,type:'WAREHOUSE'},select:{id:true,code:true,name:true,type:true},orderBy:{name:'asc'}});}

 @Get('catalog')
 async catalog(
  @Query('q') q:string|undefined,
  @Query('purpose') rawPurpose:string|undefined,
  @CurrentUser() user:Principal
 ){
  const search=q?.trim().slice(0,100);
  const purpose=rawPurpose?choice(rawPurpose,PURPOSES):null;
  const classes=['FOOTWEAR','ACCESSORY','PACKAGING','CONSUMABLE','FIXED_ASSET','SERVICE'] as const;

  const rows=await this.db.productVariant.findMany({
   where:{
    active:true,
    product:{active:true,...(purpose?{enterpriseItemClass:{in:classes.filter(itemClass=>purposeAllows(purpose,itemClass))}}:{})},
    ...(search?{
     OR:[
      {sku:{contains:search,mode:'insensitive'}},
      {product:{title:{contains:search,mode:'insensitive'}}}
     ]
    }:{})
   },
   select:{
    id:true,
    sku:true,
    size:true,
    color:true,
    product:{
     select:{
      title:true,
      enterpriseItemClass:true
     }
    }
   },
   orderBy:{sku:'asc'},
   take:500
  });

  return rows;
 }

 // ==========================================================
 // SUPPLIER COMMERCIAL REGISTER
 // ==========================================================


 @Get('carton-products')
 @Roles(...PROCUREMENT_ROLES)
 async cartonProducts(@Query('q') q?:string){
  return this.discoverContractProducts(q,true);
 }

 @Get('contract-products')
 @Roles(...PROCUREMENT_ROLES)
 async contractProducts(@Query('q') q?:string){
  return this.discoverContractProducts(q,false);
 }

 private async discoverContractProducts(q:string|undefined,tradeOnly:boolean){
  const search=typeof q==='string'
   ?q.trim().slice(0,100):'';

  const rows=await this.db.product.findMany({
   where:{
    active:true,
    ...(tradeOnly?{enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY'] as ('FOOTWEAR'|'ACCESSORY')[]}}:{}),
    ...(search?{
     OR:[
      {title:{contains:search,mode:'insensitive'}},
      {slug:{contains:search,mode:'insensitive'}},
      {variants:{some:{
       sku:{contains:search,mode:'insensitive'}
      }}}
     ]
    }:{})
   },
   select:{
    id:true,
    title:true,
    slug:true,
    variants:{
     where:{active:true},
     select:{
      id:true,sku:true,size:true,color:true
     },
     orderBy:[
      {color:'asc'},
      {size:'asc'}
     ]
    }
   },
   orderBy:{title:'asc'},
   take:101
  });

  return {
   rows:rows.slice(0,100),
   truncated:rows.length>100
  };
 }

 @Get('suppliers')
 @Roles(...PROCUREMENT_ROLES)
 suppliers(@Query('q') q?:string){
  const search=q?.trim().slice(0,100);

  return this.db.supplier.findMany({
   where:search?{
    OR:[
     {name:{contains:search,mode:'insensitive'}},
     {code:{contains:search,mode:'insensitive'}}
    ]
   }:{},
   orderBy:{name:'asc'},
   take:500
  });
 }

 @Post('suppliers')
 @Roles(...COMMERCIAL_ROLES)
 async createSupplier(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const code=str(body.code,3,80).toUpperCase();

  if(!/^[A-Z0-9_-]+$/.test(code)){
   throw new BadRequestException('Invalid supplier code');
  }

  return this.transact(async tx=>{
   await lock(tx,'procurement-supplier-code:'+code);

   if(await tx.supplier.findUnique({where:{code}})){
    throw new ConflictException('Supplier code already exists');
   }

   const supplier=await tx.supplier.create({
    data:{
     code,
      ...supplierProfile(body,true),
      active:true
    }
   });

   await audit(
    tx,user,'PROCUREMENT_SUPPLIER_CREATED',
    'Supplier',supplier.id,supplier
   );

   return supplier;
  });
 }

 @Post('suppliers/:id/profile')
 @Roles(...COMMERCIAL_ROLES)
 async updateSupplier(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const id=uuid(rawId);
  const version=integer(body.expectedVersion,0,2147483646);
   const reason=named('Profile change reason (5-500 characters)',()=>str(body.reason,5,500));

   if(typeof body.procurementBlocked!=='boolean'){
   throw new BadRequestException('Blocking status required');
  }

  return this.transact(async tx=>{
   await lock(tx,'procurement-supplier:'+id);

   const previous=await tx.supplier.findUnique({where:{id}});

   if(!previous){
    throw new NotFoundException('Supplier not found');
   }

   const result=await tx.supplier.updateMany({
    where:{id,procurementVersion:version},
    data:{
      ...supplierProfile(body),
     procurementBlocked:body.procurementBlocked,
     procurementBlockReason:body.procurementBlocked
      ?named('Blocking reason (5-500 characters)',()=>str(body.blockReason,5,500)):null,
     procurementVersion:{increment:1}
    }
   });

   if(result.count!==1){
    throw new ConflictException(
     'Supplier changed; reload before saving'
    );
   }

   const updated=await tx.supplier.findUniqueOrThrow({
    where:{id}
   });

   await audit(
    tx,user,'PROCUREMENT_SUPPLIER_UPDATED',
    'Supplier',id,{reason,previous,updated}
   );

   return updated;
  });
 }

 // ==========================================================
 // VERSIONED RATE CONTRACTS
 // ==========================================================

 @Get('contracts')
 @Roles(...PROCUREMENT_ROLES)
 async contracts(@Query('supplierId') supplierId?:string){
  const contracts=await this.db.procurementRateContract.findMany({
   where:supplierId?{supplierId:uuid(supplierId)}:{},
   include:{
    supplier:{select:{id:true,name:true,code:true}},
    lines:{
     include:{
      variant:{
       select:{sku:true,size:true,color:true}
      }
     }
    }
   },
   orderBy:{createdAt:'desc'},
   take:100
  });
  const evidence=await this.db.auditLog.findMany({
   where:{action:'PROCUREMENT_CONTRACT_CREATED',entityType:'ProcurementRateContract',
    entityId:{in:contracts.map(c=>c.id)}},
   select:{entityId:true,after:true},orderBy:{createdAt:'desc'}
  });
  const byId=new Map<string,unknown[]>();
  for(const row of evidence){
   const snapshot=row.after as {cartonRates?:unknown[]}|null;
   if(row.entityId&&!byId.has(row.entityId)&&Array.isArray(snapshot?.cartonRates))
    byId.set(row.entityId,snapshot.cartonRates);
  }
  return contracts.map(c=>({...c,cartonRates:byId.get(c.id)??[]}));
 }

 @Post('contracts')
 @Roles(...COMMERCIAL_ROLES)
 async createContract(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const supplierId=uuid(body.supplierId,'Contract supplier');
  const code=str(body.code,2,80).toUpperCase();
  const startsAt=date(body.startsAt);
  const endsAt=date(body.endsAt);

  if(endsAt<=startsAt||endsAt<=new Date()){
   throw new BadRequestException('Invalid contract validity');
  }

  const rawLines=body.lines??[];
  const rawCartons=body.cartonRates??[];
  if(!Array.isArray(rawLines)||rawLines.length>500||!Array.isArray(rawCartons)||rawCartons.length>100||
     (!rawLines.length&&!rawCartons.length)){
   throw new BadRequestException('Add SKU rates or carton rates (maximum 500 SKU tiers and 100 carton tiers)');
  }

  const lines=rawLines.map((line:any)=>({
   variantId:uuid(line.variantId,'Contract SKU'),
   unitCost:named('Unit cost',()=>money(line.unitCost,true)),
   minimumQuantity:integer(line.minimumQuantity,1,100000),
   orderMultiple:integer(line.orderMultiple,1,100000),
   leadTimeDays:integer(line.leadTimeDays,0,365)
  }));

  const cartonRates=rawCartons.map((row:any)=>({
   assortmentId:uuid(row.assortmentId,'Carton template'),
   version:integer(row.version,1,2147483647),
   cartonRate:named('Carton rate',()=>money(row.cartonRate,true)),
   minimumCartons:integer(row.minimumCartons,1,100000),
   orderMultipleCartons:integer(row.orderMultipleCartons,1,100000),
   leadTimeDays:integer(row.leadTimeDays,0,365)
  }));

  return this.transact(async tx=>{
   await lock(tx,'procurement-supplier:'+supplierId);
   await lock(tx,'procurement-contract:'+supplierId+':'+code);

   const supplier=await tx.supplier.findUnique({
    where:{id:supplierId}
   });

   if(!supplier?.active||supplier.procurementBlocked){
    throw new ConflictException('Supplier unavailable');
   }

    const savedCartons:Record<string,unknown>[]=[];
    for(const row of cartonRates){
     const template=await tx.enterpriseAssortment.findUnique({
      where:{id:row.assortmentId},include:{product:true,lines:{include:{variant:true}}}
     });
     if(!template?.active||!template.product.active||template.version!==row.version||
        !['FULL_ASSORTMENT','FULL_CARTON'].includes(template.policy)||
        !['FOOTWEAR','ACCESSORY'].includes(template.product.enterpriseItemClass)||
        !template.lines.length||template.lines.length>100||template.lines.some(l=>!l.variant.active||l.variant.productId!==template.productId||l.quantity<1)){
      throw new ConflictException('Carton template is inactive or has changed; refresh contract selection');
     }
     if(row.minimumCartons<template.minimumPacks)
      throw new BadRequestException('Minimum cartons below template requirement: '+template.code);
     const pairs=template.lines.reduce((sum,l)=>sum+l.quantity,0);
     const unitCost=row.cartonRate.div(pairs).toDecimalPlaces(2);
     if(unitCost.lte(0)||!unitCost.mul(pairs).eq(row.cartonRate))
      throw new BadRequestException('Carton amount must equal a positive two-decimal pair rate times '+pairs+' pairs: '+template.code);
     for(const l of template.lines){
      const minimumQuantity=l.quantity*row.minimumCartons;
      const orderMultiple=l.quantity*row.orderMultipleCartons;
      if(minimumQuantity>100000||orderMultiple>100000)
       throw new BadRequestException('Derived SKU quantity exceeds contract limit: '+l.variant.sku);
      lines.push({variantId:l.variantId,unitCost,minimumQuantity,orderMultiple,leadTimeDays:row.leadTimeDays});
     }
     savedCartons.push({
      assortmentId:template.id,version:template.version,code:template.code,name:template.name,
      product:template.product.title,pairs,cartonRate:row.cartonRate.toFixed(2),
      unitCost:unitCost.toFixed(2),minimumCartons:row.minimumCartons,
      orderMultipleCartons:row.orderMultipleCartons,leadTimeDays:row.leadTimeDays,
      composition:template.lines.map(l=>({variantId:l.variantId,sku:l.variant.sku,quantity:l.quantity}))
     });
    }
    if(!lines.length||lines.length>500)throw new BadRequestException('Contract exceeds 500 expanded SKU tiers');
    const keys=lines.map(line=>line.variantId+':'+line.minimumQuantity);
    if(new Set(keys).size!==keys.length)
     throw new BadRequestException('Duplicate SKU and minimum quantity tier; remove overlapping bulk/carton rates');

   const ids=[...new Set(lines.map(line=>line.variantId))];

   const count=await tx.productVariant.count({
    where:{
     id:{in:ids},
     active:true,
     product:{active:true}
    }
   });

   if(count!==ids.length){
    throw new BadRequestException('Inactive contract variant');
   }

   const previous=await tx.procurementRateContract.findFirst({
    where:{supplierId,code},
    orderBy:{version:'desc'}
   });

   const contract=await tx.procurementRateContract.create({
    data:{
     supplierId,
     code,
     version:(previous?.version??0)+1,
     title:str(body.title,2,160),
     startsAt,
     endsAt,
     paymentDays:integer(body.paymentDays,0,365),
     advancePercentage:percentage(body.advancePercentage),
     rebatePercentage:percentage(body.rebatePercentage),
     minimumOrderValue:money(body.minimumOrderValue),
     notes:optionalText(body.notes,1000),
     createdById:user.id,
     lines:{create:lines}
    },
    include:{lines:true}
   });

   await audit(
    tx,user,'PROCUREMENT_CONTRACT_CREATED',
    'ProcurementRateContract',contract.id,{...contract,cartonRates:savedCartons}
   );

   return contract;
  });
 }

 @Post('contracts/:id/activate')
 @Roles(...COMMERCIAL_ROLES)
 async activateContract(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const id=uuid(rawId);
  const reason=str(body.reason,5,500);

  return this.transact(async tx=>{
   const contract=await tx.procurementRateContract.findUnique({
    where:{id},
    include:{supplier:true,lines:true}
   });

   if(!contract){
    throw new NotFoundException('Contract not found');
   }

   await lock(tx,'procurement-supplier:'+contract.supplierId);

   await lock(
    tx,
    'procurement-contract:'+contract.supplierId+':'+contract.code
   );

   if(
    !contract.supplier.active||
    contract.supplier.procurementBlocked||
    contract.status!=='DRAFT'||
    contract.endsAt<=new Date()||
    contract.startsAt>new Date()||
    !contract.lines.length
   ){
    throw new ConflictException('Contract cannot be activated');
   }

   const latest=await tx.procurementRateContract.findFirst({
    where:{
     supplierId:contract.supplierId,
     code:contract.code
    },
    orderBy:{version:'desc'}
   });

   if(latest?.id!==id){
    throw new ConflictException('Only latest contract can activate');
   }

   await tx.procurementRateContract.updateMany({
    where:{
     supplierId:contract.supplierId,
     code:contract.code,
     status:'ACTIVE'
    },
    data:{status:'CANCELLED'}
   });

   const result=await tx.procurementRateContract.update({
    where:{id},
    data:{status:'ACTIVE'}
   });

   await audit(
    tx,user,'PROCUREMENT_CONTRACT_ACTIVATED',
    'ProcurementRateContract',id,{reason,result}
   );

   return result;
  });
 }

 // ==========================================================
 // PURCHASE REQUISITIONS
 // ==========================================================

 @Get('requisitions')
 async requisitions(@CurrentUser() user:Principal,@Query('after') after?:string){
  const rows=await this.db.procurementRequisition.findMany({
   where:this.scope(user),
   include:{
    requestingLocation:{
     select:{code:true,name:true}
    },
    destinationLocation:{
     select:{code:true,name:true}
    },
    supplier:{select:{name:true,code:true,
     ...(has(user,PROCUREMENT_ROLES)?{paymentDays:true,advancePercentage:true}:{})
    }},
    lines:true,
    approvals:true
   },
   orderBy:[{createdAt:'desc'},{id:'desc'}],
   ...registerCursor(after),
   take:200
  });

  const plans=await readCartonPlans(
   this.db,rows.map(row=>row.id)
  );

  const delegated=await this.db.auditLog.findMany({
   where:{
    entityType:'ProcurementRequisition',
    entityId:{in:rows.map(row=>row.id)},
    action:RETAIL_APPROVAL_ACTION,
    after:{path:['mode'],equals:RETAIL_APPROVAL_MODE}
   },select:{entityId:true}
  });
  const delegatedIds=new Set(delegated.map(row=>row.entityId));

  return rows.map(row=>({
   ...row,
   retailApprovalDelegated:delegatedIds.has(row.id),
   cartonPlan:plans.get(row.id)??null
  }));
 }

 @Post('requisitions')
 async createRequisition(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const requestId=uuid(body.requestId,'Requisition request reference');
  const requestingLocationId=uuid(body.requestingLocationId,'Requesting location');
  const destinationLocationId=uuid(body.destinationLocationId,'Receiving location');

  this.access(user,requestingLocationId);

  const purpose=choice(body.purpose,PURPOSES);
  const reason=named('Business justification (5-1000 characters)',()=>str(body.reason,5,1000));

  if(
   user.roles.includes('BRANCH_MANAGER')&&
   !has(user,PROCUREMENT_ROLES)&&
   !['OPERATIONAL_SUPPLIES','CAPITAL_EQUIPMENT','SERVICES']
    .includes(purpose)
  ){
   throw new ForbiddenException(
    'Branch merchandise requests use the replenishment workflow'
   );
  }

  const supplierId=body.supplierId
   ?uuid(body.supplierId,'Supplier'):null;

  if(supplierId&&!has(user,PROCUREMENT_ROLES)){
   throw new ForbiddenException(
    'Supplier selection requires procurement access'
   );
  }

  const cartonInput=parseCartonPlan(body.cartonPlan);

  if(cartonInput){

   requireRole(user,PROCUREMENT_ROLES);

   if(![
    'RETAIL_MERCHANDISE',
    'WHOLESALE_MERCHANDISE'
   ].includes(purpose)){
    throw new BadRequestException(
     'Carton procurement requires a merchandise purpose'
    );
   }
  }

  const lines=list(body.lines).map(line=>({
    variantId:uuid(line.variantId,'Requisition SKU'),
    quantity:named('SKU quantity (1-100000)',()=>integer(line.quantity,1,100000)),
    estimatedUnitCost:named('Estimated SKU unit cost',()=>money(line.estimatedUnitCost,true))
  }));

  if(
   new Set(lines.map(line=>line.variantId)).size!==lines.length
  ){
   throw new BadRequestException('Duplicate requisition variants');
  }

  const requiredBy=body.requiredBy?date(body.requiredBy):null;

  return this.transact(async tx=>{
   await lock(tx,'procurement-requisition-request:'+requestId);

   const previous=await tx.procurementRequisition.findUnique({
    where:{requestId},
    include:{lines:true}
   });

   if(previous){
    this.access(user,previous.requestingLocationId);

    const previousPlan=await readCartonPlan(tx,previous.id);

    if(
     !isDeepStrictEqual(previousPlan?.input??null,cartonInput)
    ){
     throw new ConflictException(
      'Request identity reused with a different carton plan'
     );
    }

    const sameLines=
     previous.lines.length===lines.length&&
     lines.every(line=>previous.lines.some(old=>
      old.variantId===line.variantId&&
      old.quantity===line.quantity&&
      old.estimatedUnitCost.equals(line.estimatedUnitCost)
     ));

    if(
     previous.requestedById!==user.id||
     previous.requestingLocationId!==requestingLocationId||
     previous.destinationLocationId!==destinationLocationId||
     previous.supplierId!==supplierId||
     previous.purpose!==purpose||
     previous.reason!==reason||
     previous.requiredBy?.getTime()!==requiredBy?.getTime()||
     !sameLines
    ){
     throw new ConflictException('Request identity reused');
    }

    return {...previous,cartonPlan:previousPlan};
   }

   const requesting=await tx.location.findUnique({
    where:{id:requestingLocationId}
   });

   const destination=await tx.location.findUnique({
    where:{id:destinationLocationId}
   });

   if(
    !requesting?.active||
    !destination?.active||
    !['WAREHOUSE','BRANCH'].includes(requesting.type)||
    !['WAREHOUSE','BRANCH'].includes(destination.type)
   ){
    throw new BadRequestException('Active locations required');
   }

   if(
    destination.id!==requesting.id&&
    destination.type!=='WAREHOUSE'
   ){
    throw new BadRequestException(
     'Cross-location procurement must target a warehouse'
    );
   }

   if(
    purpose!=='SERVICES'&&
    destination.type!=='WAREHOUSE'
   ){
    throw new BadRequestException(
     'Stock procurement must target an active receiving warehouse'
    );
   }

   if(supplierId){
    await lock(tx,'procurement-supplier:'+supplierId);

    const supplier=await tx.supplier.findUnique({
     where:{id:supplierId}
    });

    if(!supplier?.active||supplier.procurementBlocked){
     throw new ConflictException('Supplier unavailable');
    }
   }

   let total=new Prisma.Decimal(0);

   const prepared=[];

   for(const line of lines){
    const variant=await tx.productVariant.findUnique({
     where:{id:line.variantId},
     include:{product:true}
    });

    if(
     !variant?.active||
     !variant.product.active||
     !purposeAllows(purpose,variant.product.enterpriseItemClass)
    ){
     throw new BadRequestException(
      'Variant incompatible with requisition purpose'
     );
    }

    const lineTotal=line.estimatedUnitCost.mul(line.quantity);

    total=total.plus(lineTotal);

    prepared.push({
     ...line,
     estimatedTotal:lineTotal,
     skuSnapshot:variant.sku,
     productSnapshot:variant.product.title,
     sizeSnapshot:variant.size,
     colorSnapshot:variant.color
    });
   }

   if(total.gt('9999999999.99')){
    throw new BadRequestException('Requisition total exceeds limit');
   }

   const cartonPlan=cartonInput
    ?priceCartonComposition(
      await buildCartonPlan(tx,cartonInput,lines),
      lines.map(line=>({
       variantId:line.variantId,
       unitCost:line.estimatedUnitCost
      }))
     )
    :null;

   if(
    cartonPlan&&
    !new Prisma.Decimal(cartonPlan.total).eq(total)
   ){
    throw new ConflictException(
     'Carton estimated value does not match requisition value'
    );
   }

   const planningEvidence=body.planningEvidence===undefined?
    null:
    await validateProcurementProposal(
     tx,
     user,
     requestingLocationId,
     destinationLocationId,
     supplierId,
     purpose,
     lines,
     cartonPlan?.groups??[],
     body.planningEvidence
    );

   const result=await tx.procurementRequisition.create({
    data:{
     requestId,
     reference:'PR-'+randomUUID().toUpperCase(),
     requestingLocationId,
     destinationLocationId,
     supplierId,
     requestedById:user.id,
     purpose,
     origin:requesting.type==='BRANCH'
      ?'BRANCH_REQUEST':'WAREHOUSE_REQUEST',
     estimatedTotal:total,
     reason,
     requiredBy,
     lines:{create:prepared}
    },
    include:{lines:true}
   });

   await audit(
    tx,user,'PROCUREMENT_REQUISITION_CREATED',
    'ProcurementRequisition',result.id,result
   );

   if(cartonPlan){
    await audit(
     tx,user,CARTON_PLAN_ACTION,
     'ProcurementRequisition',result.id,cartonPlan
    );
   }

   if(planningEvidence){
    await audit(
     tx,user,
     'PROCUREMENT_REPLENISHMENT_PROPOSAL_CREATED',
     'ProcurementRequisition',
     result.id,
     planningEvidence
    );
   }

   return {...result,cartonPlan};
  });
 }

 @Post('requisitions/:id/submit')
 async submit(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const id=uuid(rawId);
  const version=integer(body.expectedVersion,0,2147483646);

  return this.transact(async tx=>{
   await lock(tx,'procurement-requisition:'+id);

   const req=await tx.procurementRequisition.findUnique({
    where:{id},
    include:{lines:true,supplier:true}
   });

   if(!req){
    throw new NotFoundException('Requisition not found');
   }

   this.access(user,req.requestingLocationId);

   if(
    req.requestedById!==user.id&&
    !user.roles.includes('SUPER_ADMIN')
   ){
    throw new ForbiddenException('Requester access required');
   }

   if(req.status!=='DRAFT'||req.version!==version){
    throw new ConflictException('Requisition state changed');
   }

   if(
    req.supplier&&
    (!req.supplier.active||req.supplier.procurementBlocked)
   ){
    throw new ConflictException('Supplier unavailable');
   }

   const policy=await this.policy(tx);
   // Scope the exception to the existing, explicitly assigned combined
   // profile (or owner) and normal merchandise at a physical warehouse.
   // Existing specialist, branch, services and non-trade paths are unchanged.
   const delegated=req.requestedById===user.id&&
    req.requestingLocationId===req.destinationLocationId&&
    await retailPurchaseActor(tx,user,req.destinationLocationId,req.purpose);
   const autoApproved=delegated&&(
    user.roles.includes('SUPER_ADMIN')||req.estimatedTotal.lte(policy.limit)
   );
   const decisionReason=user.roles.includes('SUPER_ADMIN')
    ?'Owner authorized the requisition at submission.'
    :'System approval within the owner-configured procurement limit.';

   const result=await tx.procurementRequisition.update({
    where:{id},
    data:{
     status:autoApproved?'APPROVED':'SUBMITTED',
     submittedAt:new Date(),
     ...(autoApproved?{approvedAt:new Date()}:{}),
     approvalLimitSnapshot:policy.limit,
     approvalPolicyVersion:policy.version,
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_REQUISITION_SUBMITTED',
    'ProcurementRequisition',id,result
   );
   if(delegated){
    await audit(tx,user,RETAIL_APPROVAL_ACTION,'ProcurementRequisition',id,{
     mode:RETAIL_APPROVAL_MODE,policyVersion:policy.version,
     limit:policy.limit,amount:req.estimatedTotal,
     autoApproved,ownerRequired:!autoApproved
    });
   }
   if(autoApproved){
    const approval=await tx.procurementApproval.create({
     data:{
      requestId:randomUUID(),requisitionId:id,approverId:user.id,
      approvalLevel:1,decision:'APPROVE',reason:decisionReason,
      amountSnapshot:req.estimatedTotal,policyVersion:policy.version,
      requisitionVersion:req.version
     }
    });
    await audit(tx,user,'PROCUREMENT_REQUISITION_DECISION',
     'ProcurementRequisition',id,{
      approval,result,authorization:'OWNER_DELEGATED_SUBMISSION'
     });
   }

   return result;
  });
 }


 @Post('requisitions/:id/cancel')
 async cancelRequisition(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const id=uuid(rawId);
  const version=integer(body.expectedVersion,0,2147483646);
  const reason=str(body.reason,5,500);

  return this.transact(async tx=>{

   await lock(tx,'procurement-requisition:'+id);
   await lock(tx,'procurement-convert:'+id);

   const req=await tx.procurementRequisition.findUnique({
    where:{id}
   });

   if(!req){
    throw new NotFoundException('Requisition not found');
   }

   this.access(user,req.requestingLocationId);

   const hq=user.roles.includes('SUPER_ADMIN');

   if(!hq&&req.requestedById!==user.id){
    throw new ForbiddenException('Requester or HQ required');
   }

   const allowed=hq
    ?['DRAFT','SUBMITTED','MANAGER_APPROVED','APPROVED']
    :['DRAFT','SUBMITTED'];

   if(
    req.purchaseOrderId||
    req.version!==version||
    !allowed.includes(req.status)
   ){
    throw new ConflictException(
     'Requisition cannot be cancelled in its current state'
    );
   }

   const changed=await tx.procurementRequisition.updateMany({
    where:{id,version,status:req.status,purchaseOrderId:null},
    data:{
     status:'CANCELLED',
     version:{increment:1}
    }
   });

   if(changed.count!==1){
    throw new ConflictException('Requisition changed; refresh');
   }

   await audit(
    tx,user,
    'PROCUREMENT_REQUISITION_CANCELLED',
    'ProcurementRequisition',id,{
     reason,
     previousStatus:req.status,
     previousVersion:version,
     status:'CANCELLED'
    }
   );

   return tx.procurementRequisition.findUniqueOrThrow({
    where:{id}
   });
  });
 }

 @Post('requisitions/:id/decision')
 @Roles(
  'SUPER_ADMIN',
  'PROCUREMENT_MANAGER',
  'WAREHOUSE_MANAGER'
 )
 async decide(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const id=uuid(rawId);
  const requestId=uuid(body.requestId);
  const version=integer(body.expectedVersion,0,2147483646);
  const decision=choice(body.decision,['APPROVE','REJECT'] as const);
  const reason=str(body.reason,5,500);

  return this.transact(async tx=>{
   await lock(tx,'procurement-decision:'+requestId);
   await lock(tx,'procurement-requisition:'+id);

   const req=await tx.procurementRequisition.findUnique({
    where:{id},
    include:{approvals:true,supplier:true}
   });

   if(!req){
    throw new NotFoundException('Requisition not found');
   }

   this.access(user,req.requestingLocationId);

   if(req.requestedById===user.id){
    throw new ForbiddenException('Independent approval required');
   }

   const prior=await tx.procurementApproval.findUnique({
    where:{requestId}
   });

   if(prior){
    if(
     prior.requisitionId!==id||
     prior.approverId!==user.id||
     prior.decision!==decision||
     prior.reason!==reason||
     prior.requisitionVersion!==version
    ){
     throw new ConflictException('Decision identity reused');
    }

    return {requisition:req,approval:prior,duplicate:true};
   }

   if(
    req.version!==version||
    !['SUBMITTED','MANAGER_APPROVED'].includes(req.status)||
    req.approvalLimitSnapshot===null||
    req.approvalPolicyVersion===null
   ){
    throw new ConflictException('Requisition not awaiting approval');
   }

   const delegated=await recordedRetailScope(tx,id);
   if(delegated&&!user.roles.includes('SUPER_ADMIN')){
    throw new ForbiddenException('Owner review required: requisition exceeds the configured routine limit');
   }

   const level=req.status==='SUBMITTED'?1:2;

   if(level===2&&!user.roles.includes('SUPER_ADMIN')){
    throw new ForbiddenException('HQ escalation required');
   }

   if(req.approvals.some(a=>a.approverId===user.id)){
    throw new ForbiddenException(
     'Approval levels require different approvers'
    );
   }

   if(
    decision==='APPROVE'&&
    req.supplier&&
    (!req.supplier.active||req.supplier.procurementBlocked)
   ){
    throw new ConflictException('Supplier unavailable');
   }

   const needsHQ=req.estimatedTotal.gt(req.approvalLimitSnapshot);

   const status=decision==='REJECT'
    ?'REJECTED'
    :level===1&&needsHQ&&!delegated
     ?'MANAGER_APPROVED'
     :'APPROVED';

   const approval=await tx.procurementApproval.create({
    data:{
     requestId,
     requisitionId:id,
     approverId:user.id,
     approvalLevel:level,
     decision,
     reason,
     amountSnapshot:req.estimatedTotal,
     policyVersion:req.approvalPolicyVersion,
     requisitionVersion:req.version
    }
   });

   const result=await tx.procurementRequisition.update({
    where:{id},
    data:{
     status,
     approvedAt:status==='APPROVED'?new Date():null,
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_REQUISITION_DECISION',
    'ProcurementRequisition',id,{approval,result}
   );

   return {requisition:result,approval,duplicate:false};
  });
 }

 // ==========================================================
 // PROCUREMENT REORDER RECOMMENDATIONS
 // ==========================================================

 @Post('replenishment-plan-context')
 @Roles('SUPER_ADMIN')
 planningContext(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  return procurementPlanningContext(this.db,user,body);
 }

 @Get('reorder')
 @Roles(...PROCUREMENT_ROLES)
 async reorder(
  @Query('warehouseId') rawId:string,
  @Query('target') rawTarget:string,
  @CurrentUser() user:Principal
 ){
  const warehouseId=uuid(rawId);
  this.access(user,warehouseId);

  const target=integer(Number(rawTarget||'12'),1,10000);

  return this.db.$transaction(async tx=>{
   const warehouse=await tx.location.findUnique({
    where:{id:warehouseId}
   });

   if(!warehouse?.active||warehouse.type!=='WAREHOUSE'){
    throw new BadRequestException('Active warehouse required');
   }

   const variants=await tx.productVariant.findMany({
    where:{
     active:true,
     product:{
      active:true,
      enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY']}
     }
    },
    include:{
     product:{select:{title:true}},
     balances:{where:{locationId:warehouseId}},
     enterpriseChannelStocks:{
      where:{
       locationId:warehouseId,
       channel:{in:['WHOLESALE','NON_TRADE']}
      }
     }
    },
    orderBy:{sku:'asc'},
    take:5001
   });

   if(variants.length>5000){
    throw new ConflictException('Catalog exceeds recommendation limit');
   }

   const openOrders=await tx.purchaseOrder.findMany({
    where:{
     warehouseId,
     status:'SUBMITTED'
    },
    include:{
     lines:true,
     procurementExecution:{
      select:{
       status:true,
       destinationChannel:true,
       purpose:true
      }
     }
    },
    take:10001
   });

   if(openOrders.length>10000){
    throw new ConflictException('Purchase history exceeds limit');
   }

   const inbound=new Map<string,number>();

   // Draft and historical orders are not assumed to be
   // committed incoming stock. Report them separately.
   for(const order of openOrders){
    // R12_C2E_CHANNEL_AWARE_INBOUND
    if(order.status!=='SUBMITTED')continue;

    const execution=order.procurementExecution;

    // Legacy orders have no authoritative channel
    // ownership evidence.
    if(!execution)continue;

    if(
     execution.destinationChannel!=='RETAIL'||
     execution.purpose!=='RETAIL_MERCHANDISE'||
     !['ISSUED','PARTIALLY_RECEIVED'].includes(
      execution.status
     )
    )continue;

    for(const line of order.lines){
     inbound.set(
      line.variantId,
      (inbound.get(line.variantId)??0)+
      Math.max(0,line.orderedQty-line.receivedQty)
     );
    }
   }

   const rows=variants.map(variant=>{
    const b=variant.balances[0];

    const protectedUnits=variant.enterpriseChannelStocks
     .reduce((sum,row)=>sum+row.allocated,0);

    const residual=b
     ?b.onHand-b.reservedOnline-b.reservedReplenish-
      b.reservedOffline-b.quarantined-b.safetyBuffer-
      protectedUnits
     :0;

    const integrityValid=residual>=0&&
     variant.enterpriseChannelStocks.every(
      row=>row.reserved>=0&&row.reserved<=row.allocated
     );

    const available=integrityValid?residual:0;

    const incoming=inbound.get(variant.id)??0;

    return {
     variantId:variant.id,
     sku:variant.sku,
     product:variant.product.title,
     size:variant.size,
     color:variant.color,
     retailAvailable:available,
     protectedUnits,
     incoming,
     target,
     integrityValid,
     recommendedQuantity:integrityValid
      ?Math.max(0,target-available-incoming):0,
     estimatedUnitCost:variant.cost?.toString()??null
    };
   });

   return {
    warehouseId,
    target,
    rows:rows.filter(
     row=>row.recommendedQuantity>0||!row.integrityValid
    ),
    note:'Fixed-target recommendations deduct only issued controlled retail purchase commitments. Wholesale, non-trade and unclassified legacy purchase orders are excluded. Review legacy orders, open requisitions and seasonal demand before purchasing.'
   };
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:60000
  });
 }

 // ==========================================================
 // SUPPLIER PERFORMANCE EVIDENCE
 // ==========================================================

 @Get('scorecards')
 @Roles(...PROCUREMENT_ROLES)
 async scorecards(@CurrentUser() user:Principal){
  const orders=await this.db.purchaseOrder.findMany({
   where:user.roles.includes('SUPER_ADMIN')
    ?{}:{warehouseId:{in:user.locations}},
   include:{
    supplier:{select:{id:true,code:true,name:true}},
    lines:true
   },
   orderBy:{createdAt:'desc'},
   take:10001
  });

  if(orders.length>10000){
   throw new ConflictException('Purchase history exceeds scorecard limit');
  }

  const map=new Map<string,{
   supplierId:string;
   code:string;
   name:string;
   orders:number;
   receivedOrders:number;
   orderedUnits:number;
   receivedUnits:number;
   receiptLeadTimeDays:number;
  }>();

  for(const order of orders){
   if(!order.receivedAt)continue;

   const row=map.get(order.supplierId)??{
    supplierId:order.supplierId,
    code:order.supplier.code,
    name:order.supplier.name,
    orders:0,
    receivedOrders:0,
    orderedUnits:0,
    receivedUnits:0,
    receiptLeadTimeDays:0
   };

   row.orders++;
   row.receivedOrders++;

   row.receiptLeadTimeDays+=Math.max(
    0,
    (order.receivedAt.getTime()-order.createdAt.getTime())/86400000
   );

   for(const line of order.lines){
    row.orderedUnits+=line.orderedQty;
    row.receivedUnits+=line.receivedQty;
   }

   map.set(order.supplierId,row);
  }

  return {
   rows:[...map.values()].map(row=>({
    ...row,
    quantityFulfillmentPercentage:row.orderedUnits
     ?Math.round(row.receivedUnits/row.orderedUnits*10000)/100
     :null,
    averageReceiptLeadTimeDays:row.receivedOrders
     ?Math.round(row.receiptLeadTimeDays/row.receivedOrders*10)/10
     :null
   })),
   note:'Received-order evidence only. On-time delivery and defect rates require promised-delivery and QC records in R12-C.'
  };
 }
}
