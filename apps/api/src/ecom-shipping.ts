import {financeEnabled,propose,sourceDraft} from './ecom-journal';
import {Body,Controller,Get,Post,Header,Req,UseGuards,NotFoundException,ForbiddenException} from '@nestjs/common';
import {IsArray,ArrayMinSize,ArrayMaxSize,ValidateNested,IsObject,IsUUID,IsInt,Min,Max,IsBoolean,
  IsIn,IsString,Matches,MaxLength,IsOptional} from 'class-validator';
import {Type} from 'class-transformer';
import {randomUUID} from 'node:crypto';
import {Prisma} from '@prisma/client';
import {CurrentUser,JwtAuthGuard,RolesGuard,Roles,Principal,assertLocation} from './auth';
import {EcomSessionGuard,EcomPrincipal} from './ecom-foundation';
import {EcomOrders,member,digest} from './ecom-orders';
import {outstanding} from './ecom-delivery';
import {createDraft,checkPack,checkTracking,requireFlow as ok} from './ecom-shipping-flow';
import {inventoryPosition} from './retail-availability';

type Tx=Prisma.TransactionClient;
type Member={ecom:EcomPrincipal};
class Command {
  @IsUUID('4') requestId!:string;
  @IsInt() @Min(0) @Max(2147483646) version!:number;
}
class Carrier extends Command {
  @Matches(/^[A-Z0-9_-]{2,32}$/) code!:string;
  @Matches(/\S/) @MaxLength(80) name!:string;
  @IsBoolean() active!:boolean;
  @IsBoolean() preferred!:boolean;
  @IsIn(['MANUAL','CONFIRM','PACK']) mode!:'MANUAL'|'CONFIRM'|'PACK';
}
class Packed {
  @IsString() @MaxLength(150) sku!:string;
  @IsInt() @Min(1) @Max(100) quantity!:number;
}
class ShipmentCommand extends Command {
  @IsUUID() orderId!:string;
  @Matches(/\S/) @MaxLength(300) note!:string;
}
class Action extends ShipmentCommand {
  @IsIn(['SELECT','PACK','BOOK','VOID','IN_TRANSIT','ATTEMPTED','DELIVERED','REFUSED','RETURNING','RTO_ARRIVED']) action!:string;
  @IsOptional() @Matches(/^[A-Z0-9_-]{2,32}$/) code?:string;
  @IsOptional() @Matches(/^[A-Za-z0-9_-]{3,80}$/) tracking?:string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(25) @IsObject({each:true})
  @ValidateNested({each:true}) @Type(()=>Packed) items?:Packed[];
}
class Batch {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @IsObject({each:true})
  @ValidateNested({each:true}) @Type(()=>Action) actions!:Action[];
}
class Labels {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @IsUUID('all',{each:true}) ids!:string[];
}
class Dispatch extends ShipmentCommand {
  @IsUUID() warehouseId!:string;
  @Matches(/^[A-Za-z0-9_-]{3,80}$/) tracking!:string;
}
function enabled(){if(process.env.ECOM_SHIPPING_ENABLED!=='true')throw new NotFoundException();}
async function once(tx:Tx,businessId:string,actor:string,kind:string,d:Command,
  fn:()=>Promise<Prisma.InputJsonObject>){
  const fingerprint=digest(['shipping',kind,businessId,actor,d]);
  const existing=await tx.ecomCommand.findUnique({where:{id:d.requestId}});
  if(existing){
    ok(existing.businessId===businessId&&existing.fingerprint===fingerprint,'Request ID already used');
    return existing.result;
  }
  const result=await fn();
  await tx.ecomCommand.create({data:{id:d.requestId,businessId,fingerprint,result}});
  return result;
}
function order(tx:Tx,id:string,businessId?:string){
  return tx.ecomOrder.findFirst({where:{id,businessId,method:'COD',business:{code:'WALKIFY-ECOM',active:true}},
    include:{cod:true,shipment:{include:{carrier:true}},lines:{include:{hold:{include:{
      listing:true,transfer:{include:{items:true}}}}}}}});
}
type Full=NonNullable<Awaited<ReturnType<typeof order>>>;
function verify(o:Full){
  ok(o.status==='READY'&&o.lines.length>0,'Warehouse receipt and order readiness required');
  const warehouse=o.lines[0].hold.listing.warehouseId;
  for(const line of o.lines){
    const h=line.hold,t=h.transfer,i=t?.items[0];
    ok(h.orderId===o.id&&h.listing.businessId===o.businessId&&h.status==='TRANSFERRED'&&
      t?.status==='RECEIVED'&&t.sourceId===warehouse&&h.listing.warehouseId===warehouse&&
      t.items.length===1&&i?.variantId===h.listing.variantId&&i.receivedQty===h.quantity&&
      !i.damagedQty&&!i.shortageQty,'Verify warehouse transfer');
  }
  return warehouse;
}
async function change(tx:Tx,p:EcomPrincipal,d:Action){
  return once(tx,p.businessId,p.memberId,'ACTION',d,async()=>{
    const o=await order(tx,d.orderId,p.businessId);
    if(!o)throw new NotFoundException();
    ok(['CONFIRMED','READY'].includes(o.status),'Confirm order first');
    let s=o.shipment;
    const before=s?.status??'NONE',priorTracking=s?.tracking??null;
    ok((s?.version??0)===d.version,'Refresh shipment');
    if(!s){
      ok(d.action==='SELECT'&&d.code,'Select a courier first');
      const created=await createDraft(tx,o,d.code);
      ok(created,'Active courier required');
      s=await tx.ecomShipment.findUniqueOrThrow({where:{orderId:o.id},include:{carrier:true}});
    }else{
      const patch:Prisma.EcomShipmentUncheckedUpdateInput={version:{increment:1}};
      if(d.action==='SELECT'){
        ok(!s.tracking&&d.code,'Void current booking before changing courier');
        const c=await tx.ecomCarrier.findFirst({where:{businessId:p.businessId,code:d.code,active:true}});
        ok(c,'Courier unavailable');
        patch.carrierId=c.id;
        patch.status=c.mode==='CONFIRM'||(c.mode==='PACK'&&s.packedAt)?'QUEUED':'DRAFT';
      }else if(d.action==='PACK'){
        const warehouse=verify(o);
        ok(!s.packedAt&&!s.dispatchedAt&&d.items,'Packing details required');
        ok(await tx.location.count({where:{id:warehouse,type:'WAREHOUSE',active:true}}),'Inactive warehouse');
        checkPack(o.lines.map(x=>({sku:x.sku,quantity:x.hold.quantity})),d.items);
        patch.packedAt=new Date();
        if(!s.tracking&&s.carrier.mode==='PACK')patch.status='QUEUED';
      }else if(d.action==='BOOK'){
        ok(!s.tracking&&d.tracking&&s.carrier.active&&(s.packedAt||s.carrier.mode==='CONFIRM'),'Pack first or check booking');
        patch.tracking=d.tracking.toUpperCase();patch.status='BOOKED';
      }else if(d.action==='VOID'){
        ok(s.status==='BOOKED'&&!s.dispatchedAt&&s.tracking===d.tracking?.toUpperCase(),'Verify carrier cancellation and tracking');
        patch.tracking=null;patch.status='DRAFT';
      }else{
        checkTracking(s.status,d.action);
        patch.status=d.action;
        if(d.action==='DELIVERED')patch.deliveredAt=new Date();
      }
      s=await tx.ecomShipment.update({where:{orderId:o.id,version:d.version},data:patch,include:{carrier:true}});
    }
    if(d.action==='DELIVERED'&&financeEnabled()){
      await propose(tx,p,randomUUID(),await sourceDraft(tx,p.businessId,'DELIVERY',o.id));
    }
    const result={orderId:o.id,version:s.version,status:s.status,carrier:s.carrier.code,
      tracking:s.tracking,packed:!!s.packedAt,codDue:s.due.toFixed(2)};
    await tx.ecomAuditEvent.create({data:{businessId:p.businessId,actorId:p.memberId,entityType:'EcomOrder',
      entityId:o.id,action:'ECOM_SHIPMENT_'+d.action,details:{...result,priorTracking,before,note:d.note.trim()}}});
    return result;
  });
}
function escapeText(v:string){
  return v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
@Controller('ecom/shipping')
@UseGuards(EcomSessionGuard)
export class EcomShippingController {
  constructor(private readonly orders:EcomOrders){}
  @Get('carriers') @Header('Cache-Control','no-store')
  carriers(@Req() r:Member){
    enabled();
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      return tx.ecomCarrier.findMany({where:{businessId:r.ecom.businessId},orderBy:{code:'asc'}});
    });
  }
  @Post('carriers')
  save(@Req() r:Member,@Body() d:Carrier){
    enabled();
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(async tx=>{
      await member(tx,p);
      return once(tx,businessId,p.memberId,'CARRIER',d,async()=>{
        ok(!d.preferred||d.active,'Preferred courier must be active');
        const data={name:d.name.trim(),mode:d.mode,preferred:d.preferred,active:d.active,version:d.version+1};
        if(d.preferred)await tx.ecomCarrier.updateMany({where:{businessId,preferred:true,code:{not:d.code}},
          data:{preferred:false,version:{increment:1}}});
        if(d.version===0)await tx.ecomCarrier.create({data:{id:randomUUID(),businessId,code:d.code,...data}});
        else ok((await tx.ecomCarrier.updateMany({where:{businessId,code:d.code,version:d.version},data})).count===1,'Refresh courier');
        const result={code:d.code,...data};
        await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,entityType:'EcomCarrier',
          entityId:d.code,action:'ECOM_CARRIER_UPDATED',details:result}});
        return result;
      });
    });
  }
  @Post('batch') @Header('Cache-Control','no-store')
  batch(@Req() r:Member,@Body() d:Batch){
    enabled();
    ok(new Set(d.actions.map(x=>x.orderId.toLowerCase())).size===d.actions.length,'One action per order');
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const result=[];
      for(const a of d.actions)result.push(await change(tx,r.ecom,a));
      return result;
    });
  }
  @Post('labels') @Header('Cache-Control','no-store') @Header('Content-Type','text/html; charset=utf-8')
  @Header('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'")
  labels(@Req() r:Member,@Body() d:Labels){
    enabled();
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const list=await tx.ecomOrder.findMany({where:{id:{in:d.ids},businessId:r.ecom.businessId,
        status:'READY',shipment:{is:{status:'BOOKED',packedAt:{not:null}}}},include:{shipment:{include:{carrier:true}}}});
      ok(list.length===d.ids.length,'Only packed, booked orders can be printed');
      return '<!doctype html><meta charset="utf-8"><style>@page{size:100mm 150mm;margin:6mm}section{font:15px sans-serif;overflow-wrap:anywhere}section+section{break-before:page}</style>'+
        list.map(o=>{
          const s=o.shipment!;
          return '<section><h2>Walkify | Parcel label</h2><p>'+[o.number,s.carrier.name,s.tracking!,o.customerName,o.phone,
            o.address,o.city].map(escapeText).join('<br>')+'</p><h2>Collect PKR '+s.due.toFixed(2)+'</h2></section>';
        }).join('');
    });
  }
}

@Controller('ecom-administration/shipping')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
export class EcomDispatchController {
  constructor(private readonly orders:EcomOrders){}
  @Post('dispatch') @Header('Cache-Control','no-store')
  dispatch(@CurrentUser() u:Principal,@Body() d:Dispatch){
    enabled();
    if(process.env.ECOM_DISPATCH_ENABLED!=='true')throw new NotFoundException();
    assertLocation(u,d.warehouseId);
    return this.orders.run(async tx=>{
      const o=await order(tx,d.orderId);
      if(!o||o.lines.some(x=>x.hold.listing.warehouseId!==d.warehouseId))throw new ForbiddenException();
      return once(tx,o.businessId,u.id,'DISPATCH',d,async()=>{
        const source=verify(o),s=o.shipment;
        assertLocation(u,source);
        ok(await tx.location.count({where:{id:source,type:'WAREHOUSE',active:true}}),'Warehouse inactive');
        ok(s&&s.status==='BOOKED'&&s.packedAt&&!s.dispatchedAt&&s.tracking===d.tracking.toUpperCase()
          &&s.version===d.version&&s.carrier.businessId===o.businessId,'Verify packing, tracking and version');
        ok(s.due.eq(outstanding(o.total,o.cod?.credited??new Prisma.Decimal(0),o.status)),'Collection amount changed');
        const costing=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'}});
        ok(costing?.enabled&&costing.method==='WEIGHTED_AVERAGE','Inventory costing required');
        for(const {hold:h} of [...o.lines].sort((a,b)=>a.hold.listingId.localeCompare(b.hold.listingId))){
          const locationId=h.transfer!.destinationId,variantId=h.listing.variantId;
          assertLocation(u,locationId);
          ok(await tx.location.count({where:{id:locationId,type:'ONLINE',active:true}}),'Online location inactive');
          const where={locationId_variantId:{locationId,variantId}};
          const b=await tx.stockBalance.findUnique({where});
          const c=await tx.inventoryCostBalance.findUnique({where});
          ok(b&&b.reservedOnline>=h.quantity&&c&&c.quantity===b.onHand&&c.totalValue.gt(0),'Reconcile stock and cost first');
          ok((await inventoryPosition(tx,b)).integrityValid,'Invalid inventory position');
          ok((await tx.stockBalance.updateMany({where:{id:b.id,version:b.version,reservedOnline:{gte:h.quantity}},
            data:{reservedOnline:{decrement:h.quantity},onHand:{decrement:h.quantity},version:{increment:1}}})).count===1,'Stock changed');
          await tx.stockMovement.create({data:{locationId,variantId,type:'SALE',quantityDelta:-h.quantity,
            referenceType:'ECOM_ORDER',referenceId:o.id,actorId:u.id,idempotencyKey:'ec5:'+h.id,
            metadata:{transferId:h.transfer!.id,tracking:d.tracking.toUpperCase()}}});
          const after=await tx.inventoryCostBalance.findUnique({where});
          ok(after&&after.quantity===b.onHand-h.quantity&&after.totalValue.lt(c.totalValue)&&after.totalValue.gte(0),
            'ERP cost posting not confirmed. Dispatch rolled back.');
        }
        const sent=await tx.ecomShipment.update({where:{orderId:o.id,version:d.version},
          data:{status:'DISPATCHED',dispatchedAt:new Date(),version:{increment:1}}});
        const result={orderId:o.id,version:sent.version,status:sent.status,tracking:sent.tracking,codDue:sent.due.toFixed(2)};
        await tx.auditLog.create({data:{actorId:u.id,entityType:'EcomOrder',entityId:o.id,action:'ECOM_DISPATCH',after:result}});
        await tx.ecomAuditEvent.create({data:{businessId:o.businessId,entityType:'EcomOrder',entityId:o.id,
          action:'ECOM_DISPATCH',details:{...result,erpActor:u.id,note:d.note.trim()}}});
        return result;
      });
    });
  }
}
