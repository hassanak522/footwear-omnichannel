import {
 BadRequestException,
 ConflictException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

type AuditReader=Pick<Tx,'auditLog'>;

export const CARTON_PLAN_ACTION=
 'PROCUREMENT_REQUISITION_CARTON_PLAN_CREATED';

type CustomLine={
 variantId:string;
 quantityPerCarton:number;
};

export type GroupInput=
 |{
  kind:'TEMPLATE';
  assortmentId:string;
  packQuantity:number;
 }
 |{
  kind:'CUSTOM';
  productId:string;
  name:string;
  packQuantity:number;
  lines:CustomLine[];
 };

type LooseInput={
 variantId:string;
 quantity:number;
};

type PlanInput={
 groups:GroupInput[];
 loose:LooseInput[];
};

type VariantEvidence={
 id:string;
 productId:string;
 sku:string;
 size:string;
 color:string;
 active:boolean;
 product:{
  title:string;
  active:boolean;
  enterpriseItemClass:string;
 };
};

type Identity={
 variantId:string;
 productId:string;
 sku:string;
 product:string;
 size:string;
 color:string;
};

type GroupLine=Identity&{
 quantityPerCarton:number;
 totalQuantity:number;
};

export type CartonGroup={
 groupId:string;
 kind:'TEMPLATE'|'CUSTOM';
 assortmentId:string|null;
 version:number|null;
 code:string|null;
 name:string;
 productId:string;
 product:string;
 policy:string;
 minimumPacks:number;
 packQuantity:number;
 pairsPerCarton:number;
 lines:GroupLine[];
};

export type LooseLine=Identity&{
 quantity:number;
};

export type CartonComposition={
 groups:CartonGroup[];
 loose:LooseLine[];
};

type CartonPlan=CartonComposition&{
 schemaVersion:1;
 input:PlanInput;
};

function uuid(value:unknown):string{
 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException('Valid carton variant identifier required');
 }

 return value.toLowerCase();
}

function integer(
 value:unknown,
 max=100000
):number{
 if(
  typeof value!=='number'||
  !Number.isSafeInteger(value)||
  value<1||value>max
 ){
  throw new BadRequestException('Invalid carton quantity');
 }

 return value;
}

function name(value:unknown){
 if(
  typeof value!=='string'||
  value.trim().length<2||
  value.trim().length>160
 ){
  throw new BadRequestException(
   'Carton name must contain 2 to 160 characters'
  );
 }

 return value.trim();
}

export function parseCartonPlan(
 raw:any
):PlanInput|null{

 if(raw===undefined||raw===null)return null;

 if(
  !Array.isArray(raw.groups)||
  raw.groups.length<1||
  raw.groups.length>100||
  !Array.isArray(raw.loose)||
  raw.loose.length>500
 ){
  throw new BadRequestException(
   'One to 100 carton groups and up to 500 loose lines required'
  );
 }

 const groups:GroupInput[]=raw.groups.map((group:any):GroupInput=>{

  const packQuantity=integer(group?.packQuantity);

  if(group?.kind==='TEMPLATE'){
   return {
    kind:'TEMPLATE',
    assortmentId:uuid(group.assortmentId),
    packQuantity
   };
  }

  if(
   group?.kind!=='CUSTOM'||
   !Array.isArray(group.lines)||
   group.lines.length<1||
   group.lines.length>100
  ){
   throw new BadRequestException('Invalid custom carton composition');
  }

  const lines:CustomLine[]=group.lines.map((line:any)=>({
   variantId:uuid(line.variantId),
   quantityPerCarton:integer(line.quantityPerCarton,10000)
  }));

  if(new Set(lines.map(l=>l.variantId)).size!==lines.length){
   throw new BadRequestException(
    'Duplicate variant inside a custom carton'
   );
  }

  lines.sort((a,b)=>a.variantId.localeCompare(b.variantId));

  return {
   kind:'CUSTOM',
   productId:uuid(group.productId),
   name:name(group.name),
   packQuantity,
   lines
  };
 });

 const templateIds=groups.flatMap(group=>
  group.kind==='TEMPLATE'?[group.assortmentId]:[]
 );

 if(new Set(templateIds).size!==templateIds.length){
  throw new BadRequestException(
   'Combine repeated carton template selections'
  );
 }

 const loose:LooseInput[]=raw.loose.map((line:any)=>({
  variantId:uuid(line.variantId),
  quantity:integer(line.quantity)
 }));

 if(new Set(loose.map(l=>l.variantId)).size!==loose.length){
  throw new BadRequestException(
   'Combine repeated loose variant selections'
  );
 }

 loose.sort((a,b)=>a.variantId.localeCompare(b.variantId));

 return {groups,loose};
}

export function cartonIdentity(
 variant:VariantEvidence
):Identity{
 return {
  variantId:variant.id,
  productId:variant.productId,
  sku:variant.sku,
  product:variant.product.title,
  size:variant.size,
  color:variant.color
 };
}

function available(
 map:Map<string,VariantEvidence>,
 id:string,
 productId?:string
){
 const variant=map.get(id);

 if(
  !variant?.active||
  !variant.product.active||
  !['FOOTWEAR','ACCESSORY'].includes(
   variant.product.enterpriseItemClass
  )||
  (productId&&variant.productId!==productId)
 ){
  throw new ConflictException(
   'Unavailable or incompatible carton variant: '+id
  );
 }

 return variant;
}

export async function resolveCartonGroups(
 tx:Tx,
 inputs:GroupInput[],
 variants:VariantEvidence[],
 enforceMinimumPacks=true
):Promise<CartonGroup[]>{

 const byId=new Map(variants.map(v=>[v.id,v]));

 const ids=inputs.flatMap(group=>
  group.kind==='TEMPLATE'?[group.assortmentId]:[]
 );

 const templates=ids.length
  ?await tx.enterpriseAssortment.findMany({
   where:{id:{in:ids}},
   include:{lines:true,product:true}
  })
  :[];

 return inputs.map((group,index)=>{

  const template=group.kind==='TEMPLATE'
   ?templates.find(row=>row.id===group.assortmentId)
   :undefined;

  if(group.kind==='TEMPLATE'){
   if(
    !template?.active||
    !template.product.active||
    !['FULL_CARTON','FULL_ASSORTMENT'].includes(
     template.policy
    )||
    !template.lines.length||
    template.lines.length>100||
    (enforceMinimumPacks&&group.packQuantity<template.minimumPacks)
   ){
    throw new ConflictException(
     'Active eligible carton template required'
    );
   }
  }

  const productId=group.kind==='CUSTOM'
   ?group.productId
   :template!.productId;

  const source=group.kind==='CUSTOM'
   ?group.lines
   :template!.lines.map(line=>({
    variantId:line.variantId,
    quantityPerCarton:line.quantity
   }));

  const lines=source.map(line=>{

   const variant=available(
    byId,line.variantId,productId
   );

   const perCarton=integer(
    line.quantityPerCarton,10000
   );

   return {
    ...cartonIdentity(variant),
    quantityPerCarton:perCarton,
    totalQuantity:integer(
     perCarton*group.packQuantity
    )
   };
  });

  const pairsPerCarton=integer(
   lines.reduce(
    (sum,line)=>sum+line.quantityPerCarton,0
   )
  );

  return {
   groupId:'C'+(index+1),
   kind:group.kind,
   assortmentId:template?.id??null,
   version:template?.version??null,
   code:template?.code??null,
   name:group.kind==='CUSTOM'
    ?group.name:template!.name,
   productId,
   product:lines[0].product,
   policy:template?.policy??'FULL_CARTON',
   minimumPacks:template?.minimumPacks??1,
   packQuantity:group.packQuantity,
   pairsPerCarton,
   lines
  };
 });
}

export function cartonQuantities(
 groups:CartonGroup[]
){

 const result=new Map<string,number>();

 for(const group of groups){

  integer(group.packQuantity);
  integer(group.pairsPerCarton);

  if(
   !group.lines.length||
   group.lines.reduce(
    (sum,line)=>sum+line.quantityPerCarton,0
   )!==group.pairsPerCarton
  ){
   throw new ConflictException(
    'Carton composition integrity exception'
   );
  }

  for(const line of group.lines){

   const quantity=
    integer(line.quantityPerCarton,10000)*
    group.packQuantity;

   if(quantity!==line.totalQuantity){
    throw new ConflictException(
     'Carton quantity reconciliation failed'
    );
   }

   result.set(
    line.variantId,
    integer((result.get(line.variantId)??0)+quantity)
   );
  }
 }

 return result;
}

export function reconcileCartonPlan(
 plan:CartonComposition,
 lines:Array<{
  variantId:string;
  quantity:number;
 }>
){

 const totals=cartonQuantities(plan.groups);

 for(const line of plan.loose){

  totals.set(
   line.variantId,
   integer(
    (totals.get(line.variantId)??0)+
    integer(line.quantity)
   )
  );
 }

 if(
  totals.size!==lines.length||
  !lines.every(
   line=>totals.get(line.variantId)===line.quantity
  )
 ){
  throw new ConflictException(
   'Carton and loose pairs must exactly match the requisition SKU quantities'
  );
 }
}

export async function buildCartonPlan(
 tx:Tx,
 input:PlanInput,
 lines:Array<{variantId:string;quantity:number}>,
 enforceMinimumPacks=true
):Promise<CartonPlan>{

 const variants=await tx.productVariant.findMany({
  where:{id:{in:lines.map(l=>l.variantId)}},
  include:{product:true}
 });

 const byId=new Map(variants.map(v=>[v.id,v]));

 const groups=await resolveCartonGroups(
  tx,input.groups,variants,enforceMinimumPacks
 );

 const loose=input.loose.map(line=>({
  ...cartonIdentity(available(byId,line.variantId)),
  quantity:line.quantity
 }));

 const plan:CartonPlan={
  schemaVersion:1,input,groups,loose
 };

 reconcileCartonPlan(plan,lines);

 return plan;
}

export async function readCartonPlans(
 db:AuditReader,
 requisitionIds:string[]
){

 const result=new Map<string,CartonPlan>();

 if(!requisitionIds.length)return result;

 const rows=await db.auditLog.findMany({
  where:{
   action:CARTON_PLAN_ACTION,
   entityType:'ProcurementRequisition',
   entityId:{in:requisitionIds}
  },
  select:{entityId:true,after:true}
 });

 for(const row of rows){

  if(result.has(row.entityId)){
   throw new ConflictException(
    'Multiple carton plans found for one requisition'
   );
  }

  const plan=row.after as unknown as CartonPlan;

  if(
   !plan||
   plan.schemaVersion!==1||
   !plan.input||
   !Array.isArray(plan.groups)||
   !Array.isArray(plan.loose)||
   !plan.groups.length
  ){
   throw new ConflictException(
    'Invalid stored carton plan'
   );
  }

  result.set(row.entityId,plan);
 }

 return result;
}

export async function readCartonPlan(
 db:AuditReader,
 requisitionId:string
){
 return (
  await readCartonPlans(db,[requisitionId])
 ).get(requisitionId)??null;
}

export async function verifyFrozenCartonPlan(
 tx:Tx,
 plan:CartonPlan,
 variants:VariantEvidence[],
 approved:Array<{
  variantId:string;
  quantity:number;
 }>
){

 reconcileCartonPlan(plan,approved);

 const byId=new Map(variants.map(v=>[v.id,v]));

 for(const line of [
  ...plan.groups.flatMap(group=>group.lines),
  ...plan.loose
 ]){

  const variant=available(
   byId,line.variantId,line.productId
  );

  if(
   variant.sku!==line.sku||
   variant.size!==line.size||
   variant.color!==line.color
  ){
   throw new ConflictException(
    'Approved carton SKU identity changed. A new requisition is required.'
   );
  }
 }

 const savedGroups=plan.groups.filter(
  group=>group.assortmentId!==null
 );

 const ids=savedGroups.map(group=>group.assortmentId!);

 const definitions=ids.length
  ?await tx.enterpriseAssortment.findMany({
   where:{id:{in:ids}},
   include:{lines:true}
  })
  :[];

 for(const group of savedGroups){

  const definition=definitions.find(
   row=>row.id===group.assortmentId
  );

  if(
   !definition||
   definition.version!==group.version||
   definition.productId!==group.productId||
   definition.lines.length!==group.lines.length||
   !group.lines.every(line=>
    definition.lines.some(saved=>
     saved.variantId===line.variantId&&
     saved.quantity===line.quantityPerCarton
    )
   )
  ){
   throw new ConflictException(
    'Approved historical carton definition cannot be reconciled'
   );
  }
 }
}

type PricedCartonGroupLine=GroupLine&{
 unitCost:string;
 lineTotal:string;
};

export type PricedCartonGroup=
 Omit<CartonGroup,'lines'>&{
  lines:PricedCartonGroupLine[];
  unitCostPerCarton:string;
  total:string;
 };

export type PricedLooseLine=LooseLine&{
 unitCost:string;
 total:string;
};

export type PricedCartonComposition={
 groups:PricedCartonGroup[];
 loose:PricedLooseLine[];
 cartonCount:number;
 cartonPairs:number;
 loosePairs:number;
 cartonTotal:string;
 looseTotal:string;
 total:string;
};

export function priceCartonComposition<
 T extends CartonComposition
>(
 plan:T,
 rates:Array<{
  variantId:string;
  unitCost:Prisma.Decimal;
 }>
):Omit<T,'groups'|'loose'>&PricedCartonComposition{

 const {
  groups:unpricedGroups,
  loose:unpricedLoose,
  ...metadata
 }=plan;

 const map=new Map(
  rates.map(rate=>[rate.variantId,rate.unitCost])
 );

 function price(id:string){
  const rate=map.get(id);

  if(!rate||rate.lte(0)){
   throw new ConflictException(
    'Missing positive SKU price for carton composition'
   );
  }

  return rate;
 }

 let cartonTotal=new Prisma.Decimal(0);
 let looseTotal=new Prisma.Decimal(0);

 const groups:PricedCartonGroup[]=unpricedGroups.map(group=>{

  let perCarton=new Prisma.Decimal(0);

  const lines=group.lines.map(line=>{

   const rate=price(line.variantId);

   perCarton=perCarton.plus(
    rate.mul(line.quantityPerCarton)
   );

   return {
    ...line,
    unitCost:rate.toFixed(2),
    lineTotal:rate.mul(
     line.totalQuantity
    ).toFixed(2)
   };
  });

  const total=perCarton.mul(group.packQuantity);

  cartonTotal=cartonTotal.plus(total);

  return {
   ...group,
   lines,
   unitCostPerCarton:perCarton.toFixed(2),
   total:total.toFixed(2)
  };
 });

 const loose:PricedLooseLine[]=unpricedLoose.map(line=>{

  const rate=price(line.variantId);
  const total=rate.mul(line.quantity);

  looseTotal=looseTotal.plus(total);

  return {
   ...line,
   unitCost:rate.toFixed(2),
   total:total.toFixed(2)
  };
 });

 return {
  ...metadata,
  groups,
  loose,
  cartonCount:groups.reduce(
   (sum,group)=>sum+group.packQuantity,0
  ),
  cartonPairs:groups.reduce(
   (sum,group)=>sum+
    group.packQuantity*group.pairsPerCarton,0
  ),
  loosePairs:loose.reduce(
   (sum,line)=>sum+line.quantity,0
  ),
  cartonTotal:cartonTotal.toFixed(2),
  looseTotal:looseTotal.toFixed(2),
  total:cartonTotal.plus(looseTotal).toFixed(2)
 };
}
