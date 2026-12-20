import {
 BadRequestException,
 ConflictException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';
import {isDeepStrictEqual} from 'node:util';

import {
 buildCartonPlan,
 parseCartonPlan,
 priceCartonComposition,
 reconcileCartonPlan,
 verifyFrozenCartonPlan
} from './procurement-cartons';

type Tx=Prisma.TransactionClient;
type AuditReader=Pick<Tx,'auditLog'>;

type SkuLine={
 variantId:string;
 quantity:number;
};

type Plan=Awaited<ReturnType<typeof buildCartonPlan>>;

type Request={
 input:Plan['input'];
 versions:Record<string,number>;
};

type Packing={
 schemaVersion:1;
 request:Request;
 plan:Plan;
 pricing:ReturnType<typeof priceCartonComposition>;
};

type Selection={
 groups:Array<{groupId:string;packQuantity:number}>;
 loose:SkuLine[];
};

type Evidence={
 invoiceId:string;
 selection:Selection;
 composition:ReturnType<typeof priceCartonComposition>;
};

const DRAFT_ACTION='WHOLESALE_PACKING_PLAN_CREATED';
const DISPATCH_ACTION='WHOLESALE_PACKING_DISPATCHED';

function invalid(message:string):never{
 throw new BadRequestException(message);
}

function conflict(message:string):never{
 throw new ConflictException(message);
}

function integer(value:unknown,max=100000){
 if(typeof value!=='number'||
    !Number.isSafeInteger(value)||
    value<1||value>max){
  invalid('Invalid wholesale packing quantity');
 }
 return value as number;
}

function uuid(value:unknown){
 if(typeof value!=='string'||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)){
  invalid('Invalid packing variant identifier');
 }
 return (value as string).toLowerCase();
}

function normalizeLoose(value:any):SkuLine[]{
 if(!Array.isArray(value)||value.length>500){
  invalid('Invalid loose-pair selection');
 }

 const rows:SkuLine[]=value.map((row:any)=>({
  variantId:uuid(row?.variantId),
  quantity:integer(row?.quantity)
 }));

 if(new Set(rows.map(row=>row.variantId)).size!==rows.length){
  invalid('Combine repeated loose-pair quantities');
 }

 return rows.sort((a,b)=>a.variantId.localeCompare(b.variantId));
}

export function parseWholesalePacking(
 raw:any,
 lines:SkuLine[]
):Request|null{

 if(raw===undefined)return null;

 if(!raw||!Array.isArray(raw.groups)||
    raw.groups.length>100){
  invalid('Invalid wholesale packing plan');
 }

 const loose=normalizeLoose(raw.loose);
 const versions:Record<string,number>={};

 if(!raw.groups.length){

  const expected=normalizeLoose(lines);

  if(JSON.stringify(expected)!==JSON.stringify(loose)){
   invalid('Individual-pair selection does not match order lines');
  }

  return {
   input:{groups:[],loose},
   versions
  };
 }

 const input=parseCartonPlan({
  groups:raw.groups,
  loose
 });

 if(!input)invalid('Invalid carton plan');

 for(const group of raw.groups){
  if(group.kind==='TEMPLATE'){
   versions[uuid(group.assortmentId)]=
    integer(group.expectedVersion,2147483647);
  }
 }

 return {
  input:input!,
  versions:Object.fromEntries(
   Object.entries(versions).sort(([a],[b])=>a.localeCompare(b))
  )
 };
}

function assertVersions(plan:Plan,request:Request){
 for(const group of plan.groups){
  if(group.assortmentId&&
     request.versions[group.assortmentId]!==group.version){
   conflict('A selected carton version changed. Reload the carton configuration.');
  }
 }
}

export async function readWholesalePacking(
 db:AuditReader,
 orderId:string
):Promise<Packing|null>{

 const records=await db.auditLog.findMany({
  where:{
   entityType:'WholesaleOrder',
   entityId:orderId,
   action:DRAFT_ACTION
  },
  select:{after:true}
 });

 if(records.length>1)conflict('Duplicate wholesale packing evidence');

 if(!records.length)return null;

 const value=records[0].after as unknown as Packing;

 if(!value||value.schemaVersion!==1||
    !value.request||!value.plan||!value.pricing||
    !Array.isArray(value.plan.groups)||
    !Array.isArray(value.plan.loose)){
  conflict('Invalid stored wholesale packing evidence');
 }

 return value;
}

export async function sameWholesalePacking(
 db:AuditReader,
 orderId:string,
 request:Request|null
){
 const prior=await readWholesalePacking(db,orderId);

 return isDeepStrictEqual(prior?.request??null,request);
}

export async function prepareWholesalePacking(
 tx:Tx,
 request:Request|null,
 lines:SkuLine[]
):Promise<Plan|null>{

 if(!request)return null;

 const plan=await buildCartonPlan(
  tx,request.input,lines,true
 );

 assertVersions(plan,request);

 return plan;
}

export async function saveWholesalePacking(
 tx:Tx,
 orderId:string,
 actorId:string,
 request:Request|null,
 plan:Plan|null,
 lines:Array<SkuLine&{unitPrice:Prisma.Decimal}>,
 total:Prisma.Decimal
){

 if(!request||!plan)return null;

 const pricing=priceCartonComposition(plan,
  lines.map(line=>({
   variantId:line.variantId,
   unitCost:line.unitPrice
  }))
 );

 if(!total.eq(pricing.total)){
  conflict('Wholesale carton pricing does not reconcile to the order');
 }

 const evidence={
  schemaVersion:1,
  request,
  plan,
  pricing
 };

 await tx.auditLog.create({
  data:{
   actorId,
   entityType:'WholesaleOrder',
   entityId:orderId,
   action:DRAFT_ACTION,
   after:evidence as unknown as Prisma.InputJsonValue
  }
 });

 return evidence;
}

export async function validateWholesalePacking(
 tx:Tx,
 orderId:string,
 lines:SkuLine[]
){

 const saved=await readWholesalePacking(tx,orderId);

 if(!saved)return null;

 const variants=await tx.productVariant.findMany({
  where:{id:{in:lines.map(line=>line.variantId)}},
  include:{product:true}
 });

 await verifyFrozenCartonPlan(
  tx,saved.plan,variants,lines
 );

 const current=await buildCartonPlan(
  tx,saved.request.input,lines,true
 );

 assertVersions(current,saved.request);

 return saved;
}

function parseSelection(raw:any):Selection{

 if(!raw||!Array.isArray(raw.groups)||
    raw.groups.length>100){
  invalid('Explicit carton and loose-pair dispatch selection required');
 }

 const groups:Selection['groups']=raw.groups.map((row:any)=>{

  if(typeof row?.groupId!=='string'||
     !/^C[1-9][0-9]{0,2}$/.test(row.groupId)){
   invalid('Invalid carton group');
  }

  return {
   groupId:row.groupId,
   packQuantity:integer(row.packQuantity)
  };
 });

 if(new Set(groups.map(row=>row.groupId)).size!==groups.length){
  invalid('Duplicate carton dispatch group');
 }

 const loose=normalizeLoose(raw.loose);

 if(!groups.length&&!loose.length){
  invalid('Select cartons or loose pairs for dispatch');
 }

 return {
  groups:groups.sort((a,b)=>a.groupId.localeCompare(b.groupId)),
  loose
 };
}

function composition(plan:Plan,selection:Selection){

 const groups=selection.groups.map(row=>{

  const group=plan.groups.find(g=>g.groupId===row.groupId);

  if(!group||row.packQuantity>group.packQuantity){
   conflict('Dispatch exceeds the ordered carton quantity');
  }

  return {
   ...group!,
   packQuantity:row.packQuantity,
   lines:group!.lines.map(line=>({
    ...line,
    totalQuantity:line.quantityPerCarton*row.packQuantity
   }))
  };
 });

 const loose=selection.loose.map(row=>{

  const line=plan.loose.find(l=>l.variantId===row.variantId);

  if(!line||row.quantity>line.quantity){
   conflict('Dispatch exceeds the ordered loose-pair quantity');
  }

  return {...line!,quantity:row.quantity};
 });

 return {groups,loose};
}

function aggregate(value:{
 groups:Array<{lines:Array<{variantId:string;totalQuantity:number}>}>;
 loose:Array<SkuLine>;
}){
 const result=new Map<string,number>();

 for(const row of value.groups.flatMap(group=>group.lines)){
  result.set(
   row.variantId,
   (result.get(row.variantId)??0)+row.totalQuantity
  );
 }

 for(const row of value.loose){
  result.set(
   row.variantId,
   (result.get(row.variantId)??0)+row.quantity
  );
 }

 return result;
}

async function dispatchHistory(
 db:AuditReader,
 orderId:string
):Promise<Evidence[]>{

 const rows=await db.auditLog.findMany({
  where:{
   entityType:'WholesaleOrder',
   entityId:orderId,
   action:DISPATCH_ACTION
  },
  select:{after:true}
 });

 const result=rows.map(row=>row.after as unknown as Evidence);

 if(result.some(row=>!row||!row.invoiceId||
    !row.selection||!row.composition)){
  conflict('Incomplete wholesale packing dispatch history');
 }

 if(new Set(result.map(row=>row.invoiceId)).size!==result.length){
  conflict('Duplicate invoice packing evidence');
 }

 return result;
}

export async function wholesalePackingState(
 db:AuditReader,
 orderId:string
){

 const saved=await readWholesalePacking(db,orderId);

 if(!saved)return null;

 const remainingPacks:Record<string,number>={};
 const remainingLoose:Record<string,number>={};

 for(const group of saved.plan.groups){
  remainingPacks[group.groupId]=group.packQuantity;
 }

 for(const line of saved.plan.loose){
  remainingLoose[line.variantId]=line.quantity;
 }

 for(const event of await dispatchHistory(db,orderId)){

  const selection=parseSelection(event.selection);

  composition(saved.plan,selection);

  for(const group of selection.groups){

   if(remainingPacks[group.groupId]===undefined||
      remainingPacks[group.groupId]<group.packQuantity){
    conflict('Historical carton dispatch exceeds order evidence');
   }

   remainingPacks[group.groupId]-=group.packQuantity;
  }

  for(const line of selection.loose){

   if(remainingLoose[line.variantId]===undefined||
      remainingLoose[line.variantId]<line.quantity){
    conflict('Historical loose dispatch exceeds order evidence');
   }

   remainingLoose[line.variantId]-=line.quantity;
  }
 }

 return {
  ...saved,
  remainingPacks,
  remainingLoose
 };
}

export async function sameWholesalePackingDispatch(
 db:AuditReader,
 orderId:string,
 invoiceId:string,
 raw:unknown
){

 const saved=await readWholesalePacking(db,orderId);

 if(!saved)return raw===undefined;

 if(raw===undefined)return false;

 const history=await dispatchHistory(db,orderId);

 const event=history.find(row=>row.invoiceId===invoiceId);

 return !!event&&
  JSON.stringify(parseSelection(raw))===
  JSON.stringify(parseSelection(event.selection));
}

export async function prepareWholesalePackingDispatch(
 tx:Tx,
 orderId:string,
 raw:unknown,
 lines:Array<SkuLine&{
  unitPrice:Prisma.Decimal;
  allocation:{
   reservedQty:number;
   dispatchedQty:number;
   releasedQty:number;
  }|null;
 }>,
 requested:Map<string,number>
){

 const state=await wholesalePackingState(tx,orderId);

 if(!state){
  if(raw!==undefined){
   invalid('Historical orders use their original dispatch rules');
  }
  return null;
 }

 reconcileCartonPlan(state.plan,lines);

 const selection=parseSelection(raw);
 const selected=composition(state.plan,selection);

 for(const group of selection.groups){
  if(group.packQuantity>state.remainingPacks[group.groupId]){
   conflict('Carton quantity exceeds remaining carton reservation');
  }
 }

 for(const loose of selection.loose){
  if(loose.quantity>state.remainingLoose[loose.variantId]){
   conflict('Loose-pair quantity exceeds remaining reservation');
  }
 }

 const actual=aggregate(selected);

 if(actual.size!==requested.size||
    [...actual].some(([id,qty])=>requested.get(id)!==qty)){
  conflict('Dispatch SKU quantities do not match selected cartons and loose pairs');
 }

 const outstanding=aggregate({
  groups:state.plan.groups.map(group=>({
   lines:group.lines.map(line=>({
    variantId:line.variantId,
    totalQuantity:
     line.quantityPerCarton*state.remainingPacks[group.groupId]
   }))
  })),
  loose:state.plan.loose.map(line=>({
   variantId:line.variantId,
   quantity:state.remainingLoose[line.variantId]
  }))
 });

 for(const line of lines){
  const allocation=line.allocation;

  if(!allocation||
     allocation.reservedQty!==line.quantity||
     allocation.releasedQty!==0||
     allocation.dispatchedQty!==
      line.quantity-(outstanding.get(line.variantId)??0)){
   conflict('Packing history does not reconcile to the SKU reservation');
  }
 }

 const priced=priceCartonComposition(
  selected,
  lines.map(line=>({
   variantId:line.variantId,
   unitCost:line.unitPrice
  }))
 );

 return {
  selection,
  composition:priced
 };
}

export async function recordWholesalePackingDispatch(
 tx:Tx,
 orderId:string,
 invoiceId:string,
 actorId:string,
 packing:Awaited<ReturnType<typeof prepareWholesalePackingDispatch>>,
 total:Prisma.Decimal
){

 if(!packing)return;

 if(!total.eq(packing.composition.total)){
  conflict('Wholesale dispatch packing total does not reconcile to invoice');
 }

 await tx.auditLog.create({
  data:{
   actorId,
   action:DISPATCH_ACTION,
   entityType:'WholesaleOrder',
   entityId:orderId,
   after:{
    invoiceId,
    ...packing
   } as unknown as Prisma.InputJsonValue
  }
 });
}

export async function readInvoicePacking(
 db:AuditReader,
 orderId:string,
 invoiceId:string
){

 const saved=await readWholesalePacking(db,orderId);

 if(!saved)return null;

 const evidence=(await dispatchHistory(db,orderId))
  .find(row=>row.invoiceId===invoiceId);

 if(!evidence){
  conflict('Missing posted invoice packing evidence');
 }

 return evidence!.composition;
}
