import {Body,Controller,Get,Post,Header,Req,Query,UseGuards,ForbiddenException,
  ConflictException,ParseUUIDPipe,Injectable} from '@nestjs/common';
import {Allow,IsUUID,IsString,IsInt,IsBoolean,Min,Max,Matches,MaxLength,IsIn} from 'class-validator';
import {Prisma,EcomListing} from '@prisma/client';
import {createHash,randomUUID} from 'node:crypto';
import {Db} from './db';
import {JwtAuthGuard,RolesGuard,Roles,CurrentUser,Principal,assertLocation} from './auth';
import {EcomSessionGuard,EcomPrincipal} from './ecom-foundation';
import {TransfersService} from './transfers';
import {allocate,cost,event,free,gate,requireStock,syncLow} from './ecom-stock';
import {enrichRetailBalances} from './retail-availability';

function gallery(value:unknown){
  requireStock(Array.isArray(value)&&value.length<=8);
  const seen=new Set<string>();
  return value.map(entry=>{
    requireStock(entry&&typeof entry.url==='string'&&entry.url.length<=1024&&
      typeof entry.alt==='string'&&entry.alt.trim()&&entry.alt.length<=160);
    let u:URL;
    try{u=new URL(entry.url)}catch{throw new ConflictException('Invalid photo URL')}
    requireStock(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&
      ['res.cloudinary.com','royal-step-n.vercel.app'].includes(u.hostname)&&
      /\.(?:webp|png|jpe?g|avif)$/i.test(u.pathname)&&!seen.has(u.href)&&u.href.length<=1024);
    seen.add(u.href);
    return {url:u.href,alt:String(entry.alt).trim()};
  });
}

type Tx=Prisma.TransactionClient;
type Member={ecom:EcomPrincipal};
class Command {
  @IsUUID() requestId!:string;
}
class Warehouse extends Command {
  @IsUUID() warehouseId!:string;
  @IsUUID() businessId!:string;
}
class Offer extends Warehouse {
  @IsUUID() variantId!:string;
}
class Revision extends Command {
  @IsUUID() listingId!:string;
  @IsInt() @Min(0) @Max(2147483646) version!:number;
}
class Edit extends Revision {
  @Allow() media?:unknown;
  @IsString() @MaxLength(160) @Matches(/\S/) title!:string;
  @IsString() @MaxLength(4000) description!:string;
  @IsString() @Matches(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/) price!:string;
  @IsBoolean() published!:boolean;
  @IsInt() @Min(0) @Max(999999) lowAt!:number;
  @IsInt() @Min(1) @Max(1000000) target!:number;
}
class Ask extends Revision {
  @IsInt() @Min(1) @Max(1000000) quantity!:number;
}
class Decide extends Warehouse {
  @IsUUID() restockId!:string;
  @IsInt() @Min(1) @Max(1000000) quantity!:number;
  @IsIn(['APPROVE','REJECT']) decision!:'APPROVE'|'REJECT';
  @IsString() @MaxLength(300) @Matches(/\S/) reason!:string;
}
class Adjust extends Warehouse {
  @IsUUID() listingId!:string;
  @IsInt() @Min(0) @Max(2147483646) version!:number;
  @IsInt() @Min(-1000000) @Max(1000000) delta!:number;
  @IsString() @MaxLength(300) @Matches(/\S/) reason!:string;
}
class Move extends Warehouse {
  @IsUUID() holdId!:string;
  @IsUUID() destinationId!:string;
}
const activeVariant={active:true,product:{active:true,enterpriseItemClass:'FOOTWEAR' as const}};
const warehouse={type:'WAREHOUSE' as const,active:true};
const eligible={warehouse,variant:activeVariant};
function scope(u:Principal,id:string) {
  gate();
  assertLocation(u,id.toLowerCase());
}
async function verify(tx:Tx,p:EcomPrincipal) {
  const s=await tx.ecomSession.findFirst({where:{id:p.sessionId,memberId:p.memberId,
    revokedAt:null,expiresAt:{gt:new Date()},member:{active:true,businessId:p.businessId,
      role:p.role,business:{active:true}}},select:{authVersion:true,member:{select:{authVersion:true}}}});
  if(!s || s.authVersion!==s.member.authVersion ||
    !['FOOTWEAR_PARTNER','OPERATING_PARTNER'].includes(p.role)) throw new ForbiddenException();
}
@Injectable()
export class EcomCatalog {
  constructor(readonly db:Db){}
  async write(dto:Command,businessId:string,action:string,who:Principal|EcomPrincipal,
    fn:(tx:Tx)=>Promise<{listing:EcomListing,details:Prisma.InputJsonObject}>) {
    gate();
    const partner='memberId' in who;
    const id=partner?who.memberId:who.id;
    const fingerprint=createHash('sha256').update(JSON.stringify([
      partner,id,businessId,action,Object.entries(dto).sort(([a],[b])=>a.localeCompare(b))
    ])).digest('hex');
    try {
      return await this.db.$transaction(async tx=>{
        if('memberId' in who) await verify(tx,who);
        else {
          const w=(dto as Warehouse).warehouseId;
          scope(who,w);
          requireStock(await tx.location.count({where:{id:w,...warehouse}}));
        }
        requireStock(await tx.ecomBusiness.count({where:{id:businessId,code:'WALKIFY-ECOM',currency:'PKR',active:true}}));
        const old=await tx.ecomCommand.findUnique({where:{id:dto.requestId}});
        if(old){requireStock(old.fingerprint===fingerprint);return old.result;}
        const {listing:l,details}=await fn(tx);
        const result={listingId:l.id,version:l.version,action};
        const evidence={...details,...result,requestId:dto.requestId};
        await event(tx,l,action,partner?evidence:{...evidence,erpId:id},partner?id:undefined);
        if(!partner) await tx.auditLog.create({data:{actorId:id,action,entityType:'EcomListing',
          entityId:l.id,after:evidence}});
        await tx.ecomCommand.create({data:{id:dto.requestId,businessId,fingerprint,result}});
        return result;
      },{isolationLevel:'Serializable',timeout:30000});
    } catch(e) {
      if(e instanceof Prisma.PrismaClientKnownRequestError && ['P2002','P2034','P2025'].includes(e.code))
        throw new ConflictException('Refresh availability and retry with the same request ID.');
      throw e;
    }
  }
  async page(code:string,after:string|undefined,p?:EcomPrincipal,q?:string) {
    gate();
    if(!p && process.env.ECOM_PUBLIC_CATALOG_ENABLED!=='true') throw new ForbiddenException();
    if(q!==undefined && (typeof q!=='string'||q.length>64))throw new ConflictException();
    const term=p?q?.trim():undefined;
    const match={contains:term,mode:'insensitive' as const};
    if(after && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(after)) throw new ConflictException();
    return this.db.$transaction(async tx=>{
      if(p) await verify(tx,p);
      const rows=await tx.ecomListing.findMany({where:{business:{code,active:true,currency:'PKR'},
        businessId:p?.businessId,warehouse,
        ...(term?{OR:[{title:match},{variant:{sku:match}}]}:{}),...(p?{}:{published:true,variant:activeVariant}),
        ...(after?{id:{gt:after}}:{})},orderBy:{id:'asc'},take:21,
        include:{variant:{select:{sku:true,size:true,color:true}},
          ecomRestockRecords:{where:{status:'PENDING'},select:{id:true,quantity:true,automatic:true}}}});
      const page=rows.slice(0,20);
      if (!page.length) return {items:[],next:null};
      const where={OR:page.map(l=>({locationId:l.warehouseId,variantId:l.variantId}))};
      const balances=await enrichRetailBalances(tx,await tx.stockBalance.findMany({where}));
      const control=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'}});
      const values=control?.enabled && control.method==='WEIGHTED_AVERAGE'
        ? await tx.inventoryCostBalance.findMany({where}):[];
      const items=[];
      for(const l of page) {
        const b=balances.find(x=>x.locationId===l.warehouseId && x.variantId===l.variantId);
        const c=values.find(x=>x.locationId===l.warehouseId && x.variantId===l.variantId);
        const unit=c && c.quantity>0 && c.quantity===b?.onHand && c.totalValue.gt(0)
          ? c.totalValue.div(c.quantity).toDecimalPlaces(6):null;
        const available=free(l);
        const inStock=!!(l.published && l.price && unit?.gt(0) && b?.integrityValid && b.tradeEligible &&
          b.itemClass==='FOOTWEAR' && b.reservedOnline>=l.allocated && available>0);
        const item={id:l.id,media:l.media,title:l.title,description:l.description,size:l.variant.size,color:l.variant.color,
          price:l.price?.toFixed(2),currency:'PKR',inStock};
        if(p) items.push({...item,sku:l.variant.sku,allocated:l.allocated,held:l.held,available,
          published:l.published,version:l.version,lowAt:l.lowAt,target:l.target,lowStock:available<=l.lowAt,
          pending:l.ecomRestockRecords[0]??null,onlineUnitCost:unit?.toFixed(6)??null});
        else if(inStock) items.push(item);
      }
      return {items,next:rows.length>20?rows[19].id:null};
    },{isolationLevel:'RepeatableRead',timeout:30000});
  }
}
@Controller('ecom/catalog')
@UseGuards(EcomSessionGuard)
export class EcomPartnerCatalog {
  constructor(private readonly service:EcomCatalog){}
  @Get() @Header('Cache-Control','no-store')
  list(@Req() r:Member,@Query('after') after?:string,@Query('q') q?:string){
    return this.service.page('WALKIFY-ECOM',after,r.ecom,q);
  }
  @Post('edit')
  edit(@Req() r:Member,@Body() d:Edit) {
    const p=r.ecom;
    return this.service.write(d,p.businessId,'ECOM_LISTING_EDIT',p,async tx=>{
      const l=await tx.ecomListing.findFirst({where:{id:d.listingId,businessId:p.businessId,version:d.version}});
      const media=d.media===undefined?undefined:gallery(d.media);
      const price=new Prisma.Decimal(d.price);
      requireStock(l && price.gt(0) && d.target>d.lowAt);
      if(d.published) {
        requireStock(await tx.ecomListing.count({where:{id:l.id,...eligible}}));
        requireStock(await cost(tx,l));
      }
      const listing=await tx.ecomListing.update({where:{id:l.id},data:{...(media?{media}:{}),price,title:d.title.trim(),
        description:d.description.trim(),published:d.published,lowAt:d.lowAt,target:d.target,version:{increment:1}}});
      await syncLow(tx,listing);
      return {listing,details:{priorPrice:l.price?.toFixed(2)??null,price:price.toFixed(2),
        published:d.published,lowAt:d.lowAt,target:d.target,title:listing.title,...(media?{mediaCount:media.length}:{})}};
    });
  }
  @Post('request')
  request(@Req() r:Member,@Body() d:Ask){
    const p=r.ecom;
    return this.service.write(d,p.businessId,'ECOM_STOCK_REQUEST',p,async tx=>{
      const l=await tx.ecomListing.findFirst({where:{id:d.listingId,businessId:p.businessId,
        version:d.version,...eligible}});
      requireStock(l);
      const id=randomUUID();
      await tx.ecomRestock.create({data:{id,listingId:l.id,quantity:d.quantity,status:'PENDING',automatic:false}});
      const listing=await tx.ecomListing.update({where:{id:l.id},data:{version:{increment:1}}});
      return {listing,details:{restockId:id,quantity:d.quantity}};
    });
  }
}
@Controller('ecom/public/catalog')
export class EcomPublicCatalog {
  constructor(private readonly service:EcomCatalog){}
  @Get() @Header('Cache-Control','no-store')
  list(@Query('after') after?:string){return this.service.page('WALKIFY-ECOM',after);}
}
@Controller('ecom-administration/catalog')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
export class EcomWarehouseCatalog {
  constructor(private readonly service:EcomCatalog,private readonly transfers:TransfersService){}
  @Get() @Header('Cache-Control','no-store')
  async list(@CurrentUser() u:Principal,@Query('warehouseId',ParseUUIDPipe) warehouseId:string,
    @Query('businessId',ParseUUIDPipe) businessId:string,@Query('after') after?:string) {
    scope(u,warehouseId);
    if(after && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(after)) throw new ConflictException();
    return this.service.db.ecomListing.findMany({where:{businessId,warehouseId,warehouse,
      business:{code:'WALKIFY-ECOM',active:true},...(after?{id:{gt:after}}:{})},
      orderBy:{id:'asc'},take:100,select:{id:true,version:true,variantId:true,allocated:true,held:true,
        variant:{select:{sku:true,size:true,color:true}},ecomRestockRecords:{where:{status:'PENDING'}},
        ecomHoldRecords:{where:{status:'HELD'},take:100,orderBy:{createdAt:'asc'},
        select:{id:true,orderId:true,quantity:true}}}});
  }
  @Post('offer')
  offer(@CurrentUser() u:Principal,@Body() d:Offer) {
    return this.service.write(d,d.businessId,'ECOM_SKU_OFFERED',u,async tx=>{
      const v=await tx.productVariant.findFirst({where:{id:d.variantId,...activeVariant},
        select:{product:{select:{title:true}}}});
      requireStock(v && await tx.stockBalance.count({where:{locationId:d.warehouseId,variantId:d.variantId}}));
      const listing=await tx.ecomListing.create({data:{id:randomUUID(),businessId:d.businessId,
        warehouseId:d.warehouseId,variantId:d.variantId,title:v.product.title,description:'',
        published:false,allocated:0,held:0,lowAt:0,target:1,version:0}});
      return {listing,details:{warehouseId:d.warehouseId,variantId:d.variantId}};
    });
  }
  @Post('allocate')
  adjust(@CurrentUser() u:Principal,@Body() d:Adjust){
    return this.service.write(d,d.businessId,'ECOM_ALLOCATION_CHANGED',u,async tx=>{
      const l=await tx.ecomListing.findFirst({where:{id:d.listingId,businessId:d.businessId,
        warehouseId:d.warehouseId,version:d.version}});
      requireStock(l);
      const listing=await allocate(tx,l,d.delta);
      await syncLow(tx,listing);
      return {listing,details:{delta:d.delta,reason:d.reason,allocated:listing.allocated}};
    });
  }
  @Post('decide')
  decide(@CurrentUser() u:Principal,@Body() d:Decide){
    return this.service.write(d,d.businessId,'ECOM_RESTOCK_'+d.decision,u,async tx=>{
      const a=await tx.ecomRestock.findFirst({where:{id:d.restockId,status:'PENDING',quantity:d.quantity,
        listing:{businessId:d.businessId,warehouseId:d.warehouseId}},include:{listing:true}});
      requireStock(a);
      const approved=d.decision==='APPROVE';
      const listing=approved?await allocate(tx,a.listing,a.quantity):
        await tx.ecomListing.update({where:{id:a.listingId},data:{version:{increment:1}}});
      await tx.ecomRestock.update({where:{id:a.id},data:{status:approved?'APPROVED':'REJECTED'}});
      if(approved) await syncLow(tx,listing);
      return {listing,details:{restockId:a.id,reason:d.reason,quantity:a.quantity}};
    });
  }
  @Post('transfer')
  async transfer(@CurrentUser() u:Principal,@Body() d:Move){
    scope(u,d.warehouseId);
    const h=await this.service.db.ecomHold.findFirst({where:{id:d.holdId,listing:{
      warehouseId:d.warehouseId,businessId:d.businessId,business:{active:true,code:'WALKIFY-ECOM'}}},
      include:{listing:true}});
    requireStock(h);
    const transfer=await this.transfers.create({sourceId:h.listing.warehouseId,destinationId:d.destinationId,
      idempotencyKey:'ec2:'+h.id+':'+d.requestId,items:[{variantId:h.listing.variantId,quantity:h.quantity}]},
      u,undefined,h.id);
    return {transferId:transfer.id,status:transfer.status};
  }
}
