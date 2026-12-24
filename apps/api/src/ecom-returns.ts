import {Body,Controller,Get,Post,Headers,Header,NotFoundException,Param,ParseUUIDPipe,Query,Req,UseGuards} from '@nestjs/common';
import {IsBoolean,IsIn,IsInt,IsOptional,IsString,IsUUID,Matches,Max,MaxLength,Min} from 'class-validator';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {Prisma,EcomReturnCase} from '@prisma/client';
import {EcomSessionGuard,EcomPrincipal} from './ecom-foundation';
import {EcomOrders,member,digest} from './ecom-orders';
import {Roles,RolesGuard,JwtAuthGuard,Principal,CurrentUser,assertLocation} from './auth';
import {valid,within,budget,review,inspect,Rules} from './ecom-return-flow';

type Tx=Prisma.TransactionClient;
type Member={ecom:EcomPrincipal};
function enabled(){
  if(process.env.ECOM_RETURNS_ENABLED!=='true')throw new NotFoundException();
}
function storeAccess(key:string){
  const secret=process.env.ECOM_RETURN_STORE_SECRET;
  if(!secret||secret.trim().length<32||!key||
    !timingSafeEqual(Buffer.from(digest(secret)),Buffer.from(digest(key))))throw new NotFoundException();
}
class Revision {
  @IsUUID('4') requestId!:string;
  @IsInt() @Min(0) @Max(2147483646) version!:number;
}
class Policy extends Revision {
  @Min(0) @Max(365) @IsInt() refundDays!:number;
  @Min(0) @Max(365) @IsInt() exchangeDays!:number;
  @Min(1) @Max(90) @IsInt() sendDays!:number;
  @IsBoolean() branch!:boolean;
  @IsBoolean() courier!:boolean;
}
class Proof {
  @IsUUID('4') checkoutId!:string;
  @Matches(/^WF-[A-F0-9]{16}$/) number!:string;
}
class RequestCase extends Proof {
  @IsUUID('4') requestId!:string;
  @IsIn(['REFUND','EXCHANGE']) kind!:'REFUND'|'EXCHANGE';
  @IsString() @MaxLength(150) @Matches(/\S/) sku!:string;
  @IsInt() @Min(1) @Max(100) quantity!:number;
  @IsString() @MaxLength(600) @Matches(/\S/) reason!:string;
  @IsOptional() @IsString() @MaxLength(150) @Matches(/\S/) replacementSku?:string;
}
class Route extends Proof {
  @IsUUID('4') requestId!:string;
  @IsInt() @Min(1) @Max(2147483646) version!:number;
  @Matches(/^WR-[A-F0-9]{20}$/) reference!:string;
  @IsIn(['BRANCH','COURIER','DECLARE']) action!:'BRANCH'|'COURIER'|'DECLARE';
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(100) branchCode?:string;
  @IsOptional() @Matches(/^[a-zA-Z0-9_-]{3,80}$/) tracking?:string;
}
class CaseAction extends Revision {
  @IsUUID() caseId!:string;
  @IsString() @MaxLength(600) @Matches(/\S/) note!:string;
}
class Decision extends CaseAction {
  @IsIn(['APPROVE','REJECT','EXPIRE','RECEIVE','INSPECT','DECLINE','AUTHORIZE']) action!:string;
  @IsOptional() @IsInt() @Min(1) @Max(100) quantity?:number;
  @IsOptional() @Matches(/^[a-zA-Z0-9_-]{8,128}$/) evidenceId?:string;
  @IsOptional() @IsInt() @Min(0) @Max(100) sellable?:number;
  @IsOptional() @IsInt() @Min(0) @Max(100) damaged?:number;
  @IsOptional() @IsInt() @Min(0) @Max(100) quarantine?:number;
}
class PostStock extends CaseAction {
  @IsUUID() warehouseId!:string;
}
async function once(tx:Tx,businessId:string,actor:string,kind:string,d:{requestId:string},fn:()=>Promise<Prisma.InputJsonObject>){
  const fingerprint=digest(['RETURNS',businessId,actor,kind,d]);
  const old=await tx.ecomCommand.findUnique({where:{id:d.requestId}});
  if(old){valid(old.businessId===businessId&&old.fingerprint===fingerprint,'Request ID reused');return old.result;}
  const result=await fn();
  await tx.ecomCommand.create({data:{id:d.requestId,businessId,fingerprint,result}});
  return result;
}
async function customer(tx:Tx,d:Proof){
  const o=await tx.ecomOrder.findFirst({where:{number:d.number,requestId:d.checkoutId,
    business:{active:true,code:'WALKIFY-ECOM'},shipment:{is:{status:'DELIVERED'}}},
    include:{shipment:true,lines:{include:{hold:true}}}});
  if(!o||!o.shipment?.deliveredAt)throw new NotFoundException();
  return {...o,delivered:o.shipment.deliveredAt};
}
function visible(c:EcomReturnCase){
  const p=c.policy as unknown as Rules;
  return {reference:c.reference,kind:c.kind,quantity:c.quantity,status:c.status,version:c.version,
    branchAllowed:p.branch,courierAllowed:p.courier,deadline:c.deadline?.toISOString()??null,
    route:c.route,branchCode:c.branchCode,tracking:c.tracking,received:c.received,
    authorized:c.authorized,refundLimit:c.refundLimit.toFixed(2),replacementSku:c.replacementSku};
}
async function record(tx:Tx,businessId:string,c:EcomReturnCase,action:string,actorId?:string,note?:string,evidenceId?:string){
  const result=visible(c);
  await tx.ecomAuditEvent.create({data:{businessId,actorId,entityId:c.id,entityType:'EcomReturnCase',
    action:'ECOM_RETURN_'+action,details:{...result,evidenceId:evidenceId??null,note:note??null,sellable:c.sellable,
      damaged:c.damaged,quarantine:c.quarantine}}});
  return result;
}
// Server-to-server only. The storefront must establish customer ownership before calling.
@Controller('ecom/returns')
export class EcomReturnCustomer {
  constructor(private readonly orders:EcomOrders){}
  @Post('status') @Header('Cache-Control','no-store')
  status(@Headers('x-walkify-store-key') key:string,@Body() d:Proof){
    enabled();storeAccess(key);
    return this.orders.run(async tx=>{
      const o=await customer(tx,d);
      const cases=await tx.ecomReturnCase.findMany({where:{line:{orderId:o.id}},include:{line:{select:{sku:true}}}});
      const branches=cases.some(c=>c.status==='APPROVED'&&(c.policy as unknown as Rules).branch)
        ?await tx.location.findMany({where:{type:'BRANCH',active:true},select:{code:true,name:true,address:true}}):[];
      return {branches,cases:cases.map(c=>({...visible(c),sku:c.line.sku}))};
    });
  }
  @Post('request') @Header('Cache-Control','no-store')
  request(@Headers('x-walkify-store-key') key:string,@Body() d:RequestCase){
    enabled();storeAccess(key);
    return this.orders.run(async tx=>{
      const o=await customer(tx,d),businessId=o.businessId;
      return once(tx,businessId,o.id,'OPEN',d,async()=>{
        const policy=await tx.ecomReturnPolicy.findUnique({where:{businessId},
          select:{refundDays:true,exchangeDays:true,sendDays:true,branch:true,courier:true,version:true}});
        valid(policy&&within(o.delivered,d.kind==='REFUND'?policy.refundDays:policy.exchangeDays,new Date()),
          'Policy missing, method disabled or window closed');
        const l=o.lines.find(x=>x.sku===d.sku);
        valid(l&&l.hold.orderId===o.id,'Select a delivered SKU');
        if(d.kind==='EXCHANGE'){
          valid(d.replacementSku&&await tx.ecomListing.count({where:{businessId,published:true,
            variant:{active:true,sku:d.replacementSku,product:{active:true}}}}),'Select a published replacement');
        }else valid(!d.replacementSku,'Refund cannot include replacement');
        await tx.$queryRaw`SELECT id FROM "EcomOrderLine" WHERE id=${l.id}::uuid FOR UPDATE`;
        const previous=await tx.ecomReturnCase.findMany({where:{lineId:l.id},select:{status:true,quantity:true}});
        budget(l.hold.quantity,previous,d.quantity);
        const c=await tx.ecomReturnCase.create({data:{id:randomUUID(),lineId:l.id,version:1,status:'REQUESTED',
          reference:'WR-'+randomUUID().replace(/-/g,'').slice(0,20).toUpperCase(),policy,
          kind:d.kind,quantity:d.quantity,reason:d.reason.trim(),replacementSku:d.replacementSku??null}});
        return record(tx,businessId,c,'REQUEST');
      });
    });
  }
  @Post('route') @Header('Cache-Control','no-store')
  route(@Headers('x-walkify-store-key') key:string,@Body() d:Route){
    enabled();storeAccess(key);
    return this.orders.run(async tx=>{
      const o=await customer(tx,d);
      return once(tx,o.businessId,o.id,'ROUTE',d,async()=>{
        const c=await tx.ecomReturnCase.findFirst({where:{reference:d.reference,line:{orderId:o.id}}});
        const now=new Date();
        valid(c&&c.version===d.version&&c.deadline&&now<=c.deadline,'Refresh return or check deadline');
        const p=c.policy as unknown as Rules;
        const data:Prisma.EcomReturnCaseUpdateInput={version:{increment:1}};
        if(d.action==='DECLARE'){
          valid(c.status==='ROUTED','Select return method first');
          if(c.route==='COURIER'){valid(d.tracking,'Tracking required');data.tracking=d.tracking;}
          data.status='DECLARED';data.declaredAt=now;
        }else{
          valid(c.status==='APPROVED','Approval required');
          if(d.action==='BRANCH'){
            valid(p.branch&&d.branchCode&&await tx.location.count({where:{code:d.branchCode,type:'BRANCH',active:true}}),
              'Select an active return branch');
            data.branchCode=d.branchCode;
          }else valid(p.courier,'Courier unavailable');
          data.route=d.action;data.status='ROUTED';
        }
        return record(tx,o.businessId,await tx.ecomReturnCase.update({where:{id:c.id,version:d.version},data}),d.action);
      });
    });
  }
}
@Controller('ecom/return-admin')
@UseGuards(EcomSessionGuard)
export class EcomReturnAdmin {
  constructor(private readonly orders:EcomOrders){}
  @Get('policy') @Header('Cache-Control','no-store')
  policy(@Req() r:Member){
    enabled();
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      return await tx.ecomReturnPolicy.findUnique({where:{businessId:r.ecom.businessId}})??{version:0};
    });
  }
  @Post('policy')
  save(@Req() r:Member,@Body() d:Policy){
    enabled();
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(async tx=>{
      await member(tx,p);
      return once(tx,businessId,p.memberId,'POLICY',d,async()=>{
        valid(d.branch||d.courier,'Select a return method');
        const rules={version:d.version+1,refundDays:d.refundDays,exchangeDays:d.exchangeDays,
          sendDays:d.sendDays,branch:d.branch,courier:d.courier};
        if(!d.version)await tx.ecomReturnPolicy.create({data:{businessId,...rules}});
        else valid((await tx.ecomReturnPolicy.updateMany({where:{businessId,version:d.version},data:rules})).count===1,
          'Refresh policy');
        await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,action:'ECOM_RETURN_POLICY',
          entityType:'EcomReturnPolicy',entityId:businessId,details:rules}});
        return rules;
      });
    });
  }
  @Get() @Header('Cache-Control','no-store')
  list(@Req() r:Member,@Query('reference') reference?:string,@Query('after') after?:string){
    enabled();
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const where={line:{order:{businessId:r.ecom.businessId}},reference};
      if(after)valid(/^WR-[0-9A-F]{20}$/.test(after)&&!reference&&
        await tx.ecomReturnCase.count({where:{...where,reference:after}}),'Invalid cursor');
      return tx.ecomReturnCase.findMany({where,orderBy:[{createdAt:'desc'},{id:'desc'}],take:50,
        ...(after?{cursor:{reference:after},skip:1}:{}),include:{line:{select:{sku:true,title:true,color:true,size:true,
          order:{select:{number:true}},hold:{select:{unitPrice:true}}}}}});
    });
  }
  @Get(':id/history') @Header('Cache-Control','no-store')
  history(@Req() r:Member,@Param('id',ParseUUIDPipe) id:string){
    enabled();
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      return tx.ecomAuditEvent.findMany({where:{businessId:r.ecom.businessId,entityType:'EcomReturnCase',entityId:id},
        select:{actorId:true,action:true,createdAt:true,details:true},orderBy:{createdAt:'asc'}});
    });
  }
  @Post('decision') @Header('Cache-Control','no-store')
  decide(@Req() r:Member,@Body() d:Decision){
    enabled();
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(async tx=>{
      await member(tx,p);
      return once(tx,businessId,p.memberId,'DECIDE',d,async()=>{
        const c=await tx.ecomReturnCase.findFirst({where:{id:d.caseId,version:d.version,line:{order:{businessId}}},
          include:{line:{include:{hold:{include:{listing:true}}}}}});
        valid(c&&c.line.hold.listing.businessId===businessId,'Refresh case');
        const now=new Date();
        review(c.status,d.action,c.deadline,now);
        const data:Prisma.EcomReturnCaseUpdateInput={version:{increment:1}};
        switch(d.action){
          case 'APPROVE':
            data.status='APPROVED';data.deadline=new Date(now.getTime()+(c.policy as unknown as Rules).sendDays*86400000);break;
          case 'REJECT':data.status='REJECTED';break;
          case 'EXPIRE':data.status='EXPIRED';break;
          case 'RECEIVE':
            valid(d.quantity&&d.quantity+c.received<=c.quantity,'Enter actual received quantity');
            valid(await tx.location.count({where:{id:c.line.hold.listing.warehouseId,type:'WAREHOUSE',active:true}}),
              'Original central warehouse required');
            data.status='RECEIVED';data.receivedAt=now;data.received=c.received+d.quantity;break;
          case 'INSPECT':
            valid(d.sellable!=null&&d.damaged!=null&&d.quarantine!=null,'All counts required');
            inspect(c.received,d.sellable,d.damaged,d.quarantine);
            data.status='INSPECTED';data.sellable=d.sellable;data.damaged=d.damaged;data.quarantine=d.quarantine;break;
          case 'DECLINE':data.status='DECLINED';break;
          case 'AUTHORIZE':
            valid(d.quantity&&d.quantity<=c.received,'Authorization exceeds received quantity');
            data.authorized=d.quantity;data.status='AUTHORIZED';
            if(c.kind==='REFUND')data.refundLimit=c.line.hold.unitPrice.mul(d.quantity);
            else valid(c.replacementSku&&await tx.ecomListing.count({where:{businessId,published:true,
              variant:{active:true,sku:c.replacementSku,product:{active:true}}}}),'Replacement unavailable');
            break;
        }
        const updated=await tx.ecomReturnCase.update({where:{id:c.id,version:d.version},data});
        return record(tx,businessId,updated,d.action,p.memberId,d.note.trim(),d.evidenceId);
      });
    });
  }
}

// Warehouse posting is separate from online receipt. Roll back unless ERP costing confirms the reversal.
@Controller('ecom-administration/returns')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
export class EcomReturnStock {
  constructor(private readonly orders:EcomOrders){}
  @Post('reconcile')
  post(@CurrentUser() u:Principal,@Body() d:PostStock){
    enabled();
    if(process.env.ECOM_RETURN_STOCK_ENABLED!=='true')throw new NotFoundException();
    assertLocation(u,d.warehouseId);
    return this.orders.run(async tx=>{
      const c=await tx.ecomReturnCase.findFirst({where:{id:d.caseId,line:{order:{business:{active:true,code:'WALKIFY-ECOM'}},
        hold:{listing:{warehouseId:d.warehouseId,warehouse:{active:true,type:'WAREHOUSE'}}}}},
        include:{line:{include:{order:true,hold:{include:{listing:true,transfer:true}}}}}});
      if(!c)throw new NotFoundException();
      const h=c.line.hold,businessId=c.line.order.businessId,variantId=h.listing.variantId,locationId=h.listing.warehouseId;
      return once(tx,businessId,u.id,'STOCK',d,async()=>{
        valid(c.status==='AUTHORIZED'&&!c.postedAt&&c.version===d.version&&c.authorized===c.received,
          'Only fully authorized receipts are eligible for posting');
        valid(h.orderId===c.line.orderId&&h.listing.businessId===businessId&&h.transfer?.sourceId===locationId,
          'Order provenance mismatch');
        inspect(c.received,c.sellable,c.damaged,c.quarantine);
        const sale=await tx.stockMovement.findUnique({where:{idempotencyKey:'ec5:'+h.id}});
        valid(sale&&sale.referenceId===h.orderId&&sale.referenceType==='ECOM_ORDER'&&sale.type==='SALE'&&
          sale.variantId===variantId&&sale.quantityDelta===-h.quantity&&sale.locationId===h.transfer.destinationId,
          'Dispatch evidence missing');
        const original=await tx.inventoryCostEvent.findUnique({where:{movementId:sale.id}});
        valid(original&&original.quantityDelta===-h.quantity&&original.valueDelta.lt(0),'Original cost missing');
        const where={locationId_variantId:{locationId,variantId}};
        const b=await tx.stockBalance.findUnique({where});
        const cost=await tx.inventoryCostBalance.findUnique({where});
        valid(b&&cost&&cost.quantity===b.onHand,'Reconcile warehouse cost first');
        valid((await tx.stockBalance.updateMany({where:{id:b.id,version:b.version},data:{
          onHand:{increment:c.received},quarantined:{increment:c.damaged+c.quarantine},version:{increment:1}}})).count===1,
          'Inventory changed');
        const movement=await tx.stockMovement.create({data:{locationId,variantId,type:'SALE_RETURN',
          quantityDelta:c.received,referenceType:'ECOM_RETURN',referenceId:c.id,actorId:u.id,
          idempotencyKey:'ec5b:'+c.id,metadata:{orderId:h.orderId,originalMovementId:sale.id,damaged:c.damaged,held:c.quarantine}}});
        const after=await tx.inventoryCostBalance.findUnique({where});
        const event=await tx.inventoryCostEvent.findUnique({where:{movementId:movement.id}});
        const expected=original.valueDelta.abs().mul(c.received).div(h.quantity).toDecimalPlaces(6);
        valid(expected.gt(0)&&after&&after.quantity===b.onHand+c.received&&after.totalValue.minus(cost.totalValue).eq(expected)
          &&event&&event.valueDelta.eq(expected)&&event.quantityDelta===c.received,'ERP return costing mismatch. Posting rolled back.');
        const updated=await tx.ecomReturnCase.update({where:{id:c.id,version:d.version},data:{postedAt:new Date(),version:{increment:1}}});
        const result={reference:c.reference,version:updated.version,movementId:movement.id,erpActor:u.id,note:d.note.trim()};
        await tx.auditLog.create({data:{actorId:u.id,entityType:'EcomReturnCase',entityId:c.id,action:'ECOM_RETURN_POSTED',after:result}});
        await tx.ecomAuditEvent.create({data:{businessId,entityType:'EcomReturnCase',entityId:c.id,action:'ECOM_RETURN_POSTED',details:result}});
        return result;
      });
    });
  }
}
