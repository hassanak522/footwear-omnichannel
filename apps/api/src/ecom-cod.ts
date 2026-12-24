import {Body,Controller,Get,Post,Header,Param,ParseUUIDPipe,Req,UseGuards,NotFoundException} from '@nestjs/common';
import {IsString,IsUUID,Matches,IsInt,Min,Max,IsArray,ArrayMaxSize,ArrayMinSize,
  MaxLength,IsObject,ValidateNested,IsIn} from 'class-validator';
import {Type} from 'class-transformer';
import {Prisma} from '@prisma/client';
import {EcomSessionGuard,EcomPrincipal} from './ecom-foundation';
import {EcomOrders,member,ensure,digest} from './ecom-orders';
import {rulesFor,outstanding} from './ecom-delivery';

type Member={ecom:EcomPrincipal};
type Tx=Prisma.TransactionClient;
const money=/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/;
class Zone {
  @IsString() @Matches(/\S/) @MaxLength(60) region!:string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsString({each:true}) @MaxLength(100,{each:true}) cities!:string[];
  @IsString() @Matches(money) fee!:string;
}
class Command {
  @IsUUID('4') requestId!:string;
  @IsInt() @Min(0) @Max(2147483646) version!:number;
}
class Policy extends Command {
  @IsString() @Matches(money) base!:string;
  @IsString() @Matches(money) freeFrom!:string;
  @IsArray() @ArrayMaxSize(50) @IsObject({each:true}) @ValidateNested({each:true}) @Type(()=>Zone) zones!:Zone[];
}
class Advance extends Command {
  @IsUUID() orderId!:string;
  @IsIn(['REQUEST','WAIVE','VERIFY','REFUND']) action!:'REQUEST'|'WAIVE'|'VERIFY'|'REFUND';
  @IsString() @Matches(money) amount!:string;
  @IsString() @MaxLength(100) reference!:string;
  @IsString() @Matches(/\S/) @MaxLength(300) reason!:string;
}
export async function write(tx:Tx,p:EcomPrincipal,d:{requestId:string},kind:string,fn:()=>Promise<Prisma.InputJsonObject>){
  await member(tx,p);
  const businessId=p.businessId;
  const fingerprint=digest([kind,businessId,p.memberId,d]);
  const old=await tx.ecomCommand.findUnique({where:{id:d.requestId}});
  if(old){ensure(old.businessId===businessId&&old.fingerprint===fingerprint,'Request ID reused');return old.result;}
  const result=await fn();
  await tx.ecomCommand.create({data:{id:d.requestId,businessId,fingerprint,result}});
  return result;
}
@Controller('ecom/cod')
@UseGuards(EcomSessionGuard)
export class EcomCodController {
  constructor(private readonly orders:EcomOrders){}
  @Get('delivery') @Header('Cache-Control','no-store')
  get(@Req() r:Member){
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      return await tx.ecomDeliveryPolicy.findUnique({where:{businessId:r.ecom.businessId}})??{version:0,rules:null};
    });
  }
  @Post('delivery') @Header('Cache-Control','no-store')
  save(@Req() r:Member,@Body() d:Policy){
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(tx=>write(tx,p,d,'DELIVERY',async()=>{
      const rules=rulesFor(d),version=d.version+1;
      if(d.version===0)await tx.ecomDeliveryPolicy.create({data:{businessId,version,rules}});
      else ensure((await tx.ecomDeliveryPolicy.updateMany({where:{businessId,version:d.version},
        data:{version,rules}})).count===1,'Refresh delivery rules');
      await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,entityType:'EcomDeliveryPolicy',
        entityId:businessId,action:'ECOM_DELIVERY_UPDATED',details:{version,rules}}});
      return {version};
    }));
  }
  @Get('profile/:id') @Header('Cache-Control','no-store')
  profile(@Req() r:Member,@Param('id',ParseUUIDPipe) id:string){
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const businessId=r.ecom.businessId;
      const o=await tx.ecomOrder.findFirst({where:{id,businessId,method:'COD'},include:{cod:true}});
      if(!o)throw new NotFoundException();
      const suffix=o.phone.slice(-10);
      const history=await tx.ecomOrder.findMany({where:{businessId,method:'COD',id:{not:o.id},
        phone:{in:['0'+suffix,'+92'+suffix]}},orderBy:{createdAt:'desc'},take:20,
        select:{id:true,number:true,createdAt:true,status:true,total:true,paymentStatus:true,
          shipment:{select:{status:true,deliveredAt:true}}}});
      const refused=new Set((await tx.ecomAuditEvent.findMany({where:{businessId,entityType:'EcomOrder',
        entityId:{in:history.map(x=>x.id)},action:'ECOM_SHIPMENT_REFUSED'},select:{entityId:true}})).map(x=>x.entityId));
      return {history:history.map(({id,...row})=>({...row,refused:refused.has(id)})),
        recentOutcomes:{sample:history.length,refused:refused.size,
          delivered:history.filter(x=>x.shipment?.status==='DELIVERED').length,
          returnedToOrigin:history.filter(x=>x.shipment?.status==='RTO_ARRIVED').length},orderId:o.id,version:o.version,total:o.total,shipping:o.shipping,
        state:o.cod?.state??'STANDARD',requested:o.cod?.requested??'0.00',credited:o.cod?.credited??'0.00',
        codDue:outstanding(o.total,o.cod?.credited??new Prisma.Decimal(0),o.status)};
    });
  }
  @Post('advance') @Header('Cache-Control','no-store')
  advance(@Req() r:Member,@Body() d:Advance){
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(tx=>write(tx,p,d,'ADVANCE',async()=>{
      const o=await tx.ecomOrder.findFirst({where:{id:d.orderId,businessId,method:'COD'},include:{cod:true}});
      ensure(o&&o.version===d.version&&o.status==='PLACED','Refresh order. Only unconfirmed COD orders are eligible');
      const zero=new Prisma.Decimal(0),a=new Prisma.Decimal(d.amount);
      const c=o.cod,state=c?.state??'STANDARD';
      let next:string,requested=c?.requested??zero,credited=c?.credited??zero;
      let receiptKey=c?.receiptKey??null,refundKey=c?.refundKey??null;
      if(d.action==='REQUEST'||d.action==='WAIVE'){
        ensure(!d.reference.trim(),'No bank reference needed');
        if(d.action==='REQUEST'){
          ensure(state==='STANDARD'&&a.gt(0)&&a.lt(o.total),'Enter a positive partial advance');
          next='REQUESTED'; requested=a;
        }else{
          ensure(state==='REQUESTED'&&a.eq(0),'Only unpaid requests can be waived');
          next='STANDARD';requested=zero;
        }
      }else{
        ensure(process.env.ECOM_MANUAL_BANK_ENABLED==='true','Partnership account verification disabled');
        const ref=d.reference.trim().toUpperCase();
        ensure(/^[A-Z0-9][A-Z0-9._/-]{5,99}$/.test(ref)&&a.eq(requested),'Exact amount and bank reference required');
        const key=digest([businessId,ref]);
        ensure(!await tx.ecomRemittance.count({where:{bankKey:key}}),'Reference already recorded');
        ensure(!await tx.ecomCod.count({where:{OR:[{receiptKey:key},{refundKey:key}]}}),'Reference already recorded');
        if(d.action==='VERIFY'){
          ensure(state==='REQUESTED','No outstanding advance request');
          next='VERIFIED';credited=a;receiptKey=key;
        }else{
          ensure(state==='VERIFIED','No verified advance');
          next='REFUNDED';credited=zero;refundKey=key;
        }
      }
      const data={state:next,requested,credited,receiptKey,refundKey};
      await tx.ecomCod.upsert({where:{orderId:o.id},create:{orderId:o.id,rule:'LEGACY',policyVersion:0,...data},update:data});
      const version=o.version+1;
      await tx.ecomOrder.update({where:{id:o.id,version:o.version},data:{version}});
      const result={orderId:o.id,version,state:next,requested:requested.toFixed(2),
        credited:credited.toFixed(2),codDue:outstanding(o.total,credited,o.status)};
      await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,entityType:'EcomOrder',
        entityId:o.id,action:'ECOM_ADVANCE_'+d.action,details:{...result,reason:d.reason.trim(),receiptKey,refundKey}}});
      return result;
    }));
  }
}
