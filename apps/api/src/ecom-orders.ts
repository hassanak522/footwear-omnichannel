import {syncShipping} from './ecom-shipping-flow';
import {delivery,outstanding} from './ecom-delivery';
import {Body,Controller,Get,Post,Header,Headers,Req,Param,Query,ParseUUIDPipe,
  Injectable,UseGuards,ConflictException,ForbiddenException,NotFoundException,BadRequestException} from '@nestjs/common';
import {IsUUID,IsString,IsInt,Min,Max,Matches,IsIn,MaxLength,IsArray,ArrayMinSize,
  ArrayMaxSize,ValidateNested,IsDefined,IsObject} from 'class-validator';
import {Type} from 'class-transformer';
import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {Prisma,EcomOrder} from '@prisma/client';
import {Db} from './db';
import {EcomSessionGuard,EcomPrincipal} from './ecom-foundation';
import {gate,holdLine,releaseLine} from './ecom-stock';

type Tx=Prisma.TransactionClient;
type Member={ecom:EcomPrincipal};
const money=/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/;
class Item {
  @IsUUID() listingId!:string;
  @IsInt() @Min(1) @Max(100) quantity!:number;
  @IsString() @Matches(money) price!:string;
}
class Checkout {
  @IsUUID('4') requestId!:string;
  @IsString() @MaxLength(100) @Matches(/\S/) customerName!:string;
  @IsString() @Matches(/^(?:\+92|0)3\d{9}$/) phone!:string;
  @IsString() @MaxLength(500) @Matches(/\S/) address!:string;
  @IsString() @MaxLength(100) @Matches(/\S/) city!:string;
  @IsString() @Matches(money) shipping!:string;
  @IsIn(['COD','CARD','EASYPAISA','JAZZCASH']) method!:string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(25)
  @IsDefined({each:true}) @IsObject({each:true}) @ValidateNested({each:true}) @Type(()=>Item)
  items!:Item[];
}
class Quote {
  @IsString() @MaxLength(100) @Matches(/\S/) city!:string;
  @IsString() @Matches(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/) subtotal!:string;
}
class Decision {
  @IsUUID('4') requestId!:string;
  @IsUUID() orderId!:string;
  @IsInt() @Min(0) @Max(2147483646) version!:number;
  @IsIn(['CONFIRM','CANCEL','READY']) action!:'CONFIRM'|'CANCEL'|'READY';
  @IsString() @MaxLength(300) @Matches(/\S/) reason!:string;
}
export function digest(v:unknown){return createHash('sha256').update(JSON.stringify(v)).digest('hex');}
export function ensure(ok:unknown,message:string):asserts ok {
  if(!ok) throw new ConflictException(message);
}
function receipt(o:EcomOrder){
  return {number:o.number,status:o.status,paymentStatus:o.paymentStatus,currency:o.currency,
    subtotal:o.subtotal.toFixed(2),shipping:o.shipping.toFixed(2),total:o.total.toFixed(2)};
}
async function audit(tx:Tx,o:EcomOrder,actorId?:string,reason?:string){
  await tx.ecomAuditEvent.create({data:{businessId:o.businessId,actorId,
    entityType:'EcomOrder',entityId:o.id,action:'ECOM_ORDER_'+o.status,
    details:{status:o.status,version:o.version,reason:reason??'Checkout'}}});
}
export async function member(tx:Tx,p:EcomPrincipal){
  const s=await tx.ecomSession.findFirst({where:{id:p.sessionId,memberId:p.memberId,revokedAt:null,
    expiresAt:{gt:new Date()},member:{active:true,businessId:p.businessId,role:p.role,
      business:{active:true,code:'WALKIFY-ECOM'}}},select:{authVersion:true,member:{select:{authVersion:true}}}});
  if(!s||s.authVersion!==s.member.authVersion||
    !['FOOTWEAR_PARTNER','OPERATING_PARTNER'].includes(p.role))throw new ForbiddenException();
}
@Injectable()
export class EcomOrders {
  constructor(private readonly db:Db){}
  async run<T>(fn:(tx:Tx)=>Promise<T>):Promise<T>{
    gate();
    if(process.env.ECOM_ORDERS_ENABLED!=='true')throw new NotFoundException();
    for(let n=0;;n++){
      try{return await this.db.$transaction(fn,{isolationLevel:'Serializable',timeout:30000,maxWait:5000});}
      catch(e){
        if(!(e instanceof Prisma.PrismaClientKnownRequestError)||!['P2034','P2002'].includes(e.code))throw e;
        if(n>=2)throw new ConflictException('Retry using the same request ID');
      }
    }
  }
  authorize(key?:string){
    const secret=process.env.ECOM_CHECKOUT_SECRET;
    if(process.env.ECOM_CHECKOUT_ENABLED!=='true'||process.env.ECOM_PUBLIC_CATALOG_ENABLED!=='true'||
      !secret||secret.trim().length<32)throw new NotFoundException();
    if(!key||!timingSafeEqual(Buffer.from(digest(key)),Buffer.from(digest(secret))))throw new ForbiddenException();
  }
  quote(d:Quote,key?:string){
    this.authorize(key);
    return this.run(async tx=>{
      const biz=await tx.ecomBusiness.findFirst({where:{code:'WALKIFY-ECOM',active:true,currency:'PKR'}});
      if(!biz)throw new NotFoundException();
      const q=await delivery(tx,biz.id,d.city,new Prisma.Decimal(d.subtotal));
      return {shipping:q.fee.toFixed(2),currency:'PKR',policyVersion:q.version};
    });
  }
  checkout(d:Checkout,key?:string){
    this.authorize(key);
    if(d.method!=='COD')throw new BadRequestException('Digital payment processing is unavailable');
    const items=d.items.map(i=>({listingId:i.listingId.toLowerCase(),quantity:i.quantity,
      price:new Prisma.Decimal(i.price).toFixed(2)})).sort((a,b)=>a.listingId.localeCompare(b.listingId));
    if(new Set(items.map(i=>i.listingId)).size!==items.length)throw new BadRequestException('Duplicate listing');
    const contact={customerName:d.customerName.trim(),phone:d.phone,address:d.address.trim(),city:d.city.trim()};
    const requestHash=digest([contact,d.method,new Prisma.Decimal(d.shipping).toFixed(2),items]);
    return this.run(async tx=>{
      const biz=await tx.ecomBusiness.findFirst({where:{code:'WALKIFY-ECOM',active:true,currency:'PKR'}});
      if(!biz)throw new NotFoundException();
      const businessId=biz.id,requestId=d.requestId;
      const prior=await tx.ecomOrder.findUnique({where:{businessId_requestId:{businessId,requestId}}});
      if(prior){ensure(prior.requestHash===requestHash,'Request ID reused');return receipt(prior);}
      const id=randomUUID();
      let subtotal=new Prisma.Decimal(0);
      const lines:Array<{id:string,holdId:string,title:string,sku:string,size:string,color:string}>=[];
      for(const item of items){
        const listing=await tx.ecomListing.findFirst({where:{id:item.listingId,businessId,published:true},
          include:{variant:{select:{sku:true,size:true,color:true}}}});
        ensure(listing,'Listing unavailable');
        const h=await holdLine(tx,businessId,id,item.listingId,item.quantity,item.price);
        subtotal=subtotal.plus(h.unitPrice.mul(h.quantity));
        lines.push({id:randomUUID(),holdId:h.id,title:listing.title,...listing.variant});
      }
      const rate=await delivery(tx,businessId,contact.city,subtotal);
      const shipping=rate.fee;
      ensure(shipping.eq(d.shipping),'Refresh shipping quote');
      const order=await tx.ecomOrder.create({data:{id,businessId,requestId,requestHash,...contact,
        number:'WF-'+id.replace(/-/g,'').slice(0,16).toUpperCase(),method:d.method,subtotal,shipping,
        total:subtotal.plus(shipping),cod:{create:{policyVersion:rate.version,rule:rate.rule}},lines:{createMany:{data:lines}}}});
      await audit(tx,order);
      return receipt(order);
    });
  }
  decide(p:EcomPrincipal,d:Decision){
    return this.run(async tx=>{
      await member(tx,p);
      const businessId=p.businessId;
      const fingerprint=digest(['ECOM_ORDER',businessId,p.memberId,d.orderId,d.action,d.version,d.reason]);
      const prior=await tx.ecomCommand.findUnique({where:{id:d.requestId}});
      if(prior){ensure(prior.businessId===businessId && prior.fingerprint===fingerprint,'Request ID reused');return prior.result;}
      const o=await tx.ecomOrder.findFirst({where:{businessId,id:d.orderId},include:{cod:true,
        lines:{include:{hold:{include:{transfer:{include:{items:true}},listing:true}}}}}});
      if(!o)throw new NotFoundException();
      ensure(o.version===d.version && o.lines.length>0,'Refresh order');
      const holds=o.lines.map(x=>x.hold).sort((a,b)=>a.listingId.localeCompare(b.listingId));
      ensure(holds.every(h=>h.orderId===o.id&&h.listing.businessId===businessId),'Hold mismatch');
      if(d.action==='CANCEL'){
        ensure(!o.cod||o.cod.credited.eq(0),'Verified advance must be refunded before cancellation');
        if(o.cod?.state==='REQUESTED')await tx.ecomCod.update({where:{orderId:o.id},data:{state:'STANDARD',requested:0}});
        ensure(['PLACED','CONFIRMED'].includes(o.status)&&o.paymentStatus==='PENDING','Cancellation unavailable');
        ensure(holds.every(h=>h.status==='HELD'),'Cancel outstanding ERP transfers first. Dispatched items require returns.');
        for(const h of holds)await releaseLine(tx,businessId,o.id,h.listingId);
      }else if(d.action==='CONFIRM'){
        ensure(!o.cod||['STANDARD','VERIFIED'].includes(o.cod.state),'Resolve or waive the advance request before confirmation');
        ensure(o.status==='PLACED'&&holds.every(h=>h.status==='HELD'),'Order cannot be confirmed');
      }else{
        ensure(o.status==='CONFIRMED','Confirm first');
        for(const h of holds){
          const t=h.transfer,i=t?.items[0];
          ensure(h.status==='TRANSFERRED'&&t?.status==='RECEIVED'&&t.items.length===1&&i&&
            i.variantId===h.listing.variantId&&i.receivedQty===h.quantity&&!i.damagedQty&&!i.shortageQty,
            'Complete undamaged receipt required');
          const b=await tx.stockBalance.findUnique({where:{locationId_variantId:{locationId:t.destinationId,variantId:i.variantId}}});
          ensure(b&&b.reservedOnline>=h.quantity&&b.onHand-b.quarantined>=b.reservedOnline,'Receipt reservation mismatch');
        }
      }
      const status=d.action==='CONFIRM'?'CONFIRMED':d.action==='CANCEL'?'CANCELLED':'READY';
      const updated=await tx.ecomOrder.update({where:{id:o.id,version:d.version},data:{status,version:{increment:1}}});
      await syncShipping(tx,updated,p.memberId);
      await audit(tx,updated,p.memberId,d.reason.trim());
      const result={id:o.id,status,version:updated.version};
      await tx.ecomCommand.create({data:{id:d.requestId,businessId,fingerprint,result}});
      return result;
    });
  }
}
@Controller('ecom/checkout')
export class EcomCheckoutController {
  constructor(private readonly orders:EcomOrders){}
  @Post('quote') @Header('Cache-Control','no-store')
  quote(@Body() d:Quote,@Headers('x-walkify-store-key') key?:string){return this.orders.quote(d,key);}
  @Post() @Header('Cache-Control','no-store')
  checkout(@Body() d:Checkout,@Headers('x-walkify-store-key') key?:string){return this.orders.checkout(d,key);}
}
@Controller('ecom/orders')
@UseGuards(EcomSessionGuard)
export class EcomOrderController {
  constructor(private readonly orders:EcomOrders){}
  @Post('decision') @Header('Cache-Control','no-store')
  decide(@Req() r:Member,@Body() d:Decision){return this.orders.decide(r.ecom,d);}
  @Get() @Header('Cache-Control','no-store')
  list(@Req() r:Member,@Query('after') after?:string){
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const businessId=r.ecom.businessId;
      if(after && (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(after)||
        !await tx.ecomOrder.count({where:{id:after,businessId}})))throw new BadRequestException('Invalid cursor');
      return tx.ecomOrder.findMany({where:{businessId},orderBy:[{createdAt:'desc'},{id:'desc'}],take:50,
        ...(after?{cursor:{id:after},skip:1}:{}),select:{id:true,number:true,status:true,version:true,
          shipment:{select:{status:true,packedAt:true,tracking:true,version:true}},method:true,paymentStatus:true,total:true,currency:true,createdAt:true}});
    });
  }
  @Get(':id') @Header('Cache-Control','no-store')
  detail(@Req() r:Member,@Param('id',ParseUUIDPipe) id:string){
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const businessId=r.ecom.businessId;
      const o=await tx.ecomOrder.findFirst({where:{businessId,id},select:{id:true,number:true,status:true,
        customerName:true,phone:true,address:true,city:true,currency:true,subtotal:true,shipping:true,
        total:true,method:true,paymentStatus:true,version:true,createdAt:true,shipment:{select:{status:true,tracking:true,packedAt:true,version:true,due:true,dispatchedAt:true,deliveredAt:true,carrier:{select:{code:true,name:true}}}},cod:{select:{state:true,requested:true,credited:true,rule:true,policyVersion:true}},lines:{select:{
          title:true,sku:true,size:true,color:true,returnCases:{select:{id:true,reference:true,kind:true,status:true,quantity:true,received:true,authorized:true,refundLimit:true,postedAt:true}},hold:{select:{quantity:true,unitCost:true,unitPrice:true,
            status:true,transfer:{select:{status:true}}}}}}}});
      if(!o)throw new NotFoundException();
      const history=await tx.ecomAuditEvent.findMany({where:{businessId,entityType:'EcomOrder',entityId:id},
        orderBy:{createdAt:'asc'},select:{action:true,createdAt:true,details:true}});
      return {...o,history,codDue:outstanding(o.total,o.cod?.credited??new Prisma.Decimal(0),o.status)};
    });
  }
}
