import {BadRequestException,ConflictException,Controller,Body,ForbiddenException,Get,Post,Query,UseGuards} from '@nestjs/common';
import {IsIn,IsInt,IsString,IsUUID,Min,Max,MinLength,MaxLength} from 'class-validator';
import {Prisma} from '@prisma/client';
import {Db} from './db';
import {CurrentUser,Principal,JwtAuthGuard,RolesGuard,Roles,assertLocation} from './auth';
import {OPERATIONAL_CLASSES,changeOperationalChannel} from './operational-stock';
import {enrichRetailBalances,inventoryPosition} from './retail-availability';

const USAGE='R22_OPERATIONAL_USAGE_REQUEST';
const DECISION='R22_OPERATIONAL_USAGE_DECISION';
const MINIMUM='R22_SUPPLY_MIN:';
const key=(id:string)=>'r22:usage:'+id;
const decisionKey=(id:string)=>'r22:usage:decision:'+id;
const policyKey=(locationId:string,variantId:string)=>MINIMUM+locationId+':'+variantId;
type Usage={requestId:string;locationId:string;variantId:string;quantity:number;kind:'CONSUMPTION'|'WASTAGE';reason:string;requestedById:string};
class UsageDto{
 @IsUUID() requestId!:string;
 @IsUUID() locationId!:string;
 @IsUUID() variantId!:string;
 @IsInt() @Min(1) @Max(1000000) quantity!:number;
 @IsIn(['CONSUMPTION','WASTAGE']) kind!:'CONSUMPTION'|'WASTAGE';
 @IsString() @MinLength(5) @MaxLength(500) reason!:string;
}
class DecideDto{
 @IsUUID() requestId!:string;
 @IsIn(['APPROVED','REJECTED']) decision!:'APPROVED'|'REJECTED';
 @IsString() @MinLength(5) @MaxLength(500) reason!:string;
}
class MinimumDto{
 @IsUUID() locationId!:string;
 @IsUUID() variantId!:string;
 @IsInt() @Min(0) @Max(1000000) quantity!:number;
}
async function location(tx:Prisma.TransactionClient,id:string,u:Principal){
 assertLocation(u,id);
 const l=await tx.location.findUnique({where:{id}});
 if(!l?.active||!['WAREHOUSE','BRANCH'].includes(l.type))throw new BadRequestException('Select an active assigned location');
 return l;
}
async function consumable(tx:Prisma.TransactionClient,id:string){
 const v=await tx.productVariant.findUnique({where:{id},include:{product:true}});
 if(!v?.active||!v.product.active||!['PACKAGING','CONSUMABLE'].includes(v.product.enterpriseItemClass))
  throw new BadRequestException('Active packaging or consumable SKU required');
 return v;
}
async function lockedBalance(tx:Prisma.TransactionClient,locationId:string,variantId:string){
 await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${locationId+':'+variantId}))`;
 const b=await tx.stockBalance.findUnique({where:{locationId_variantId:{locationId,variantId}}});
 if(!b)throw new ConflictException('No recorded stock at this location');
 return b;
}
async function assertUsageAvailable(tx:Prisma.TransactionClient,b:Awaited<ReturnType<typeof lockedBalance>>,q:number){
 const p=await inventoryPosition(tx,b);
 if(!p.integrityValid||p.wholesaleOwned!==0||p.nonTradeAvailable<q)
  throw new ConflictException('Insufficient unreserved operational stock or inventory integrity exception');
}
function json(value:unknown):Prisma.InputJsonValue{return JSON.parse(JSON.stringify(value));}

@Controller('operational-supplies')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER')
export class OperationalSuppliesController{
 constructor(private readonly db:Db){}
 private transact<T>(work:(tx:Prisma.TransactionClient)=>Promise<T>){
  return this.db.$transaction(work,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:30000});
 }
 @Get('catalog') async catalog(){
  const rows=await this.db.productVariant.findMany({
   where:{active:true,product:{active:true,enterpriseItemClass:{in:[...OPERATIONAL_CLASSES]}}},
   select:{id:true,sku:true,barcode:true,size:true,color:true,active:true,productId:true,
    product:{select:{title:true,enterpriseItemClass:true,active:true}}},
   orderBy:{sku:'asc'},take:2001
  });
  if(rows.length>2000)throw new ConflictException('Operational catalog exceeds supported register size');
  return rows.map(v=>({id:v.id,sku:v.sku,barcode:v.barcode,size:v.size,color:v.color,active:v.active,
   productId:v.productId,productTitle:v.product.title,itemClass:v.product.enterpriseItemClass,productActive:v.product.active}));
 }
 @Get('workspace') async workspace(@Query('locationId') id:string,@CurrentUser() u:Principal,@Query('usageOffset') offsetRaw?:string){
  const offset=Number(offsetRaw??0);
  if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)throw new BadRequestException('Invalid usage history offset');
  if(!id||!/^[0-9a-f-]{36}$/i.test(id))throw new BadRequestException('Location required');
  return this.db.$transaction(async tx=>{
   await location(tx,id,u);
   const [balances,policies,requests]=await Promise.all([
    tx.stockBalance.findMany({where:{locationId:id,variant:{product:{enterpriseItemClass:{in:[...OPERATIONAL_CLASSES]}}}},take:2001}),
    tx.enterprisePolicy.findMany({where:{code:{startsWith:MINIMUM+id+':'}},select:{code:true,value:true},take:2001}),
    tx.$queryRaw<{eventType:string;payload:Prisma.JsonValue;createdAt:Date}[]>`
     SELECT e."eventType",e.payload,e."createdAt" FROM "IntegrationEvent" e
     WHERE e.source=${USAGE} AND e.payload->>'locationId'=${id}
     ORDER BY (NOT EXISTS(SELECT 1 FROM "IntegrationEvent" d WHERE d."idempotencyKey"='r22:usage:decision:'||e."eventType")) DESC,e."createdAt" DESC,e.id DESC
     LIMIT 201 OFFSET ${offset}
    `
   ]);
   if(balances.length>2000||policies.length>2000)throw new ConflictException('Operational register exceeds supported size');
   const items=await enrichRetailBalances(tx,balances);
   const records=requests.slice(0,200);
   const decisions=await tx.integrationEvent.findMany({where:{source:DECISION,idempotencyKey:{in:records.map(r=>decisionKey(r.eventType))}}});
   const byRequest=new Map(decisions.map(d=>[d.eventType,d.payload]));
   return {
    locationId:id,canApprove:u.roles.includes('SUPER_ADMIN'),
    canConfigure:u.roles.includes('SUPER_ADMIN'),
    balances:items.map(b=>({variantId:b.variantId,onHand:b.onHand,quarantined:b.quarantined,
     owned:b.nonTradeOwned,reserved:b.nonTradeReserved,available:b.integrityValid?b.nonTradeAvailable:0,
     integrityValid:b.integrityValid&&b.wholesaleOwned===0})),
    minimums:policies.map(p=>({variantId:p.code.slice((MINIMUM+id+':').length),quantity:p.value})),
    usage:records.map(r=>({request:r.payload,createdAt:r.createdAt,decision:byRequest.get(r.eventType)??null})),
    usageOffset:offset,usageTruncated:requests.length>200
   };
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:30000});
 }
 @Post('minimum') @Roles('SUPER_ADMIN')
 async minimum(@Body() d:MinimumDto,@CurrentUser() u:Principal){
  return this.transact(async tx=>{
   await location(tx,d.locationId,u);await consumable(tx,d.variantId);
   const code=policyKey(d.locationId,d.variantId);
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${code}))`;
   const before=await tx.enterprisePolicy.findUnique({where:{code}});
   const saved=await tx.enterprisePolicy.upsert({where:{code},
    create:{code,description:'Operational supply minimum stock',value:d.quantity,updatedById:u.id},
    update:{value:d.quantity,version:{increment:1},updatedById:u.id}});
   await tx.auditLog.create({data:{actorId:u.id,action:'OPERATIONAL_MINIMUM_UPDATED',entityType:'EnterprisePolicy',entityId:saved.id,
    before:json({quantity:before?.value??null}),after:json({locationId:d.locationId,variantId:d.variantId,quantity:d.quantity})}});
   return {quantity:d.quantity};
  });
 }
 @Post('usage')
 async requestUsage(@Body() d:UsageDto,@CurrentUser() u:Principal){
  const reason=d.reason.trim();
  if(reason.length<5)throw new BadRequestException('Enter a specific usage reason');
  return this.transact(async tx=>{
   await location(tx,d.locationId,u);
   const payload:Usage={requestId:d.requestId,locationId:d.locationId,variantId:d.variantId,quantity:d.quantity,kind:d.kind,reason,requestedById:u.id};
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key(d.requestId)}))`;
   const prior=await tx.integrationEvent.findUnique({where:{idempotencyKey:key(d.requestId)}});
   if(prior){
    const p=prior.payload as any;
    if(prior.source!==USAGE||Object.entries(payload).some(([k,v])=>p?.[k]!==v))throw new ConflictException('Usage request identifier already used');
    const decision=await tx.integrationEvent.findUnique({where:{idempotencyKey:decisionKey(d.requestId)}});
    if(decision&&decision.source!==DECISION)throw new ConflictException('Usage decision evidence conflict');
    return {requestId:d.requestId,status:(decision?.payload as {status?:string}|null)?.status??'REQUESTED'};
   }
   await consumable(tx,d.variantId);
   const b=await lockedBalance(tx,d.locationId,d.variantId);
   await assertUsageAvailable(tx,b,d.quantity);
   await tx.integrationEvent.create({data:{source:USAGE,eventType:d.requestId,idempotencyKey:key(d.requestId),payload:json(payload),processedAt:new Date()}});
   await tx.auditLog.create({data:{actorId:u.id,action:'OPERATIONAL_USAGE_REQUESTED',entityType:'OperationalUsage',entityId:d.requestId,after:json(payload)}});
   return {requestId:d.requestId,status:'REQUESTED'};
  });
 }
 @Post('usage/decision') @Roles('SUPER_ADMIN')
 async decide(@Body() d:DecideDto,@CurrentUser() u:Principal){
  const reason=d.reason.trim();
  if(reason.length<5)throw new BadRequestException('Decision reason required');
  return this.transact(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key(d.requestId)}))`;
   const entry=await tx.integrationEvent.findUnique({where:{idempotencyKey:key(d.requestId)}});
   if(!entry||entry.source!==USAGE)throw new BadRequestException('Usage request unavailable');
   const p=entry.payload as unknown as Usage;
   await location(tx,p.locationId,u);
   const prior=await tx.integrationEvent.findUnique({where:{idempotencyKey:decisionKey(d.requestId)}});
   if(prior){
    const previous=prior.payload as any;
    if(prior.source!==DECISION||previous?.status!==d.decision||previous?.reason!==reason||previous?.actorId!==u.id)
     throw new ConflictException('Usage request already decided');
    return previous;
   }
   if(p.requestedById===u.id)throw new ForbiddenException('Independent HQ reviewer required');
   let movementId:string|null=null;
   if(d.decision==='APPROVED'){
    await consumable(tx,p.variantId);
    const b=await lockedBalance(tx,p.locationId,p.variantId);
    await assertUsageAvailable(tx,b,p.quantity);
    const control=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'}});
    if(!control)throw new ConflictException('Inventory costing control unavailable');
    await changeOperationalChannel(tx,u,b,p.variantId,-p.quantity,0,'CONSUMPTION',d.requestId,'usage','OPERATIONAL_USAGE',p.kind+': '+p.reason);
    await tx.stockBalance.update({where:{id:b.id},data:{onHand:{decrement:p.quantity},version:{increment:1}}});
    const movement=await tx.stockMovement.create({data:{locationId:p.locationId,variantId:p.variantId,type:'ADJUSTMENT',
     quantityDelta:-p.quantity,referenceType:'OPERATIONAL_USAGE',referenceId:d.requestId,
     idempotencyKey:'r22:operational:physical:'+d.requestId,actorId:u.id,notes:p.reason,
     metadata:json({kind:p.kind,requestedById:p.requestedById,decisionReason:reason})}});
    movementId=movement.id;
    if(control.enabled){
     const cost=await tx.inventoryCostEvent.findUnique({where:{movementId:movement.id}});
     if(!cost||cost.type!=='NEGATIVE_ADJUSTMENT'||cost.quantityDelta!==-p.quantity)
      throw new ConflictException('Existing valuation engine did not recognize this issue; no stock has been posted');
    }
   }
   const result={requestId:d.requestId,status:d.decision,actorId:u.id,reason,movementId};
   await tx.integrationEvent.create({data:{source:DECISION,eventType:d.requestId,idempotencyKey:decisionKey(d.requestId),payload:json(result),processedAt:new Date()}});
   await tx.auditLog.create({data:{actorId:u.id,action:'OPERATIONAL_USAGE_'+d.decision,entityType:'OperationalUsage',entityId:d.requestId,after:json(result)}});
   return result;
  });
 }
}
