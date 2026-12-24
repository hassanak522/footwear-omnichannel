import {Body,Controller,Get,Post,Header,Param,ParseUUIDPipe,Req,UseGuards,NotFoundException,Query} from '@nestjs/common';
import {IsString,isUUID,IsUUID,Matches,IsArray,ArrayMaxSize,ArrayMinSize,MaxLength,IsObject,ValidateNested,IsIn} from 'class-validator';
import {Type} from 'class-transformer';
import {Prisma} from '@prisma/client';
import {EcomSessionGuard,EcomPrincipal} from './ecom-foundation';
import {EcomOrders,member,ensure,digest} from './ecom-orders';
import {write} from './ecom-cod';
import {reconcile} from './ecom-reconciliation';

type Member={ecom:EcomPrincipal};
const money=/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/;
const ref=/^[A-Za-z0-9][A-Za-z0-9._/-]{5,99}$/;
class Line {
  @IsUUID() orderId!:string;
  @IsString() @MaxLength(120) @Matches(/\S/) tracking!:string;
  @Matches(money) collected!:string;
  @Matches(money) freight!:string;
  @Matches(money) rto!:string;
  @Matches(money) other!:string;
  @IsString() @MaxLength(240) note!:string;
}
class Submit {
  @IsUUID('4') requestId!:string;
  @IsUUID() carrierId!:string;
  @Matches(ref) statement!:string;
  @IsString() @MaxLength(100) bankReference!:string;
  @Matches(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,2})?$/) received!:string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsObject({each:true}) @ValidateNested({each:true}) @Type(()=>Line)
  lines!:Line[];
}
class Review {
  @IsUUID('4') requestId!:string;
  @IsUUID() batchId!:string;
  @IsIn(['VERIFY','REJECT']) action!:'VERIFY'|'REJECT';
  @IsString() @MaxLength(100) bankReference!:string;
  @IsString() @MaxLength(300) @Matches(/\S/) reason!:string;
}
function enabled(){
  if(process.env.ECOM_REMITTANCE_ENABLED!=='true')throw new NotFoundException();
}
const D=Prisma.Decimal;
const shipmentSelect={orderId:true,tracking:true,status:true,due:true,dispatchedAt:true,deliveredAt:true,
  order:{select:{number:true}}} as const;

@Controller('ecom/remittances')
@UseGuards(EcomSessionGuard)
export class EcomRemittanceController {
  constructor(private readonly orders:EcomOrders){}
  @Get('outstanding/:carrierId') @Header('Cache-Control','no-store')
  outstanding(@Req() r:Member,@Param('carrierId',ParseUUIDPipe) carrierId:string,@Query('after') after?:string){
    ensure(after===undefined||isUUID(after),"Invalid page cursor");
    enabled();
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const businessId=r.ecom.businessId;
      const scope={carrierId,carrier:{businessId},order:{businessId,method:'COD',currency:'PKR'},
        dispatchedAt:{not:null},remittances:{none:{batch:{state:'VERIFIED'}}}};
      const totals=await tx.ecomShipment.aggregate({where:{...scope,status:'DELIVERED'},_sum:{due:true},_count:true});
      const rows=await tx.ecomShipment.findMany({where:{...scope,status:{in:['DELIVERED','RTO_ARRIVED']},
        ...(after?{orderId:{gt:after}}:{})},orderBy:{orderId:'asc'},take:101,
        select:{...shipmentSelect,remittances:{where:{claim:{not:null}},select:{batchId:true,batch:{select:{state:true}}}}}});
      return {currency:'PKR',grossOutstanding:totals._sum.due?.toFixed(2)??'0.00',delivered:totals._count,
        next:rows.length>100?rows[99].orderId:null,items:rows.slice(0,100).map(s=>({...s,
          due:s.status==='DELIVERED'?s.due.toFixed(2):'0.00'}))};
    });
  }
  @Get('register/:carrierId') @Header('Cache-Control','no-store')
  register(@Req() r:Member,@Param('carrierId',ParseUUIDPipe) carrierId:string,@Query('after') after?:string){
    ensure(after===undefined||isUUID(after),"Invalid page cursor");
    enabled();
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const rows=await tx.ecomRemittance.findMany({where:{carrierId,carrier:{businessId:r.ecom.businessId},
        ...(after?{id:{gt:after}}:{})},orderBy:{id:'asc'},take:26,
        include:{lines:{include:{shipment:{select:shipmentSelect}}}}});
      return {next:rows.length>25?rows[24].id:null,items:rows.slice(0,25).map(b=>{
        const {difference,net,reported,exceptions}=reconcile(b.lines,b.received);
        const {bankKey,statementKey,...view}=b;
        return {...view,difference,net,reported,exceptions};
      })};
    });
  }
  @Post('submit') @Header('Cache-Control','no-store')
  submit(@Req() r:Member,@Body() d:Submit){
    enabled();
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(tx=>write(tx,p,d,'REMIT_SUBMIT',async()=>{
      const ids=d.lines.map(l=>l.orderId.toLowerCase()),carrierId=d.carrierId.toLowerCase();
      ensure(new Set(ids).size===ids.length,'Duplicate shipment');
      const shipments=await tx.ecomShipment.findMany({where:{orderId:{in:ids},carrierId,carrier:{businessId},
        order:{businessId,method:'COD',currency:'PKR'},status:{in:['DELIVERED','RTO_ARRIVED']},dispatchedAt:{not:null},
        remittances:{none:{claim:{not:null}}}},select:shipmentSelect});
      ensure(shipments.length===ids.length,'Check shipment eligibility and prior statements');
      const lines=d.lines.map((l,i)=>{
        const s=shipments.find(x=>x.orderId===ids[i]);
        ensure(s&&s.tracking===l.tracking.trim().toUpperCase(),'Tracking mismatch');
        const rto=new D(l.rto),other=new D(l.other),note=l.note.trim();
        ensure(s.status==='RTO_ARRIVED'||(s.deliveredAt&&rto.eq(0)),'Invalid delivery or RTO charge');
        ensure(other.eq(0)||note,'Explain other deductions');
        return {orderId:s.orderId,claim:s.orderId,outcome:s.status,due:s.status==='DELIVERED'?s.due:new D(0),
          collected:new D(l.collected),freight:new D(l.freight),rto,other,note};
      });
      const received=new D(d.received),reference=d.bankReference.trim().toUpperCase();
      ensure(received.gt(0)?ref.test(reference):!reference,'Bank reference required only for positive deposits');
      const statement=d.statement.toUpperCase(),statementKey=digest([carrierId,statement]);
      const bankKey=reference?digest([businessId,reference]):null;
      if(bankKey)ensure(!await tx.ecomCod.count({where:{OR:[{receiptKey:bankKey},{refundKey:bankKey}]}}),'Bank reference used');
      ensure(!await tx.ecomRemittance.count({where:{OR:[{statementKey},...(bankKey?[{bankKey}]:[])]}}),'Duplicate statement or deposit');
      const {gross,charges,state,difference,exceptions}=reconcile(lines,received);
      const evidence=bankKey??'NO_DEPOSIT';
      await tx.ecomRemittance.create({data:{id:d.requestId,carrierId,statement,statementKey,bankKey,evidence,
        gross,charges,received,state,submittedBy:p.memberId,lines:{create:lines}}});
      const result={batchId:d.requestId,state,exceptions,difference:difference.toFixed(2),gross:gross.toFixed(2),
        charges:charges.toFixed(2),received:received.toFixed(2)};
      await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,entityType:'EcomRemittance',
        entityId:d.requestId,action:'ECOM_REMIT_SUBMIT',details:result}});
      return result;
    }));
  }
  @Post('review') @Header('Cache-Control','no-store')
  review(@Req() r:Member,@Body() d:Review){
    enabled();
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(tx=>write(tx,p,d,'REMIT_REVIEW',async()=>{
      const b=await tx.ecomRemittance.findFirst({where:{id:d.batchId,carrier:{businessId},
        state:{in:['PENDING','DISPUTED']}},include:{lines:{include:{shipment:{include:{order:true}}}}}});
      ensure(b&&b.submittedBy!==p.memberId,'Open statement and independent partner required');
      const verify=d.action==='VERIFY',state=verify?'VERIFIED':'REJECTED';
      if(verify){
        const calc=reconcile(b.lines,b.received);
        ensure(b.state==='PENDING'&&calc.state==='PENDING'&&calc.gross.eq(b.gross)&&calc.charges.eq(b.charges)
          &&b.lines.length>0,'Reject discrepancies and submit a corrected statement');
        const reference=d.bankReference.trim().toUpperCase();
        ensure(b.received.gt(0)?ref.test(reference)&&digest([businessId,reference])===b.bankKey:!reference,'Check deposit evidence');
        ensure(b.lines.every(l=>l.claim===l.orderId&&l.shipment.carrierId===b.carrierId&&l.shipment.order.businessId===businessId
          &&l.outcome===l.shipment.status&&(l.outcome==='DELIVERED'?l.due.eq(l.shipment.due):l.due.eq(0))),'Shipment changed');
      }else{
        ensure(!d.bankReference.trim(),'No deposit confirmation on rejection');
        await tx.ecomRemittanceLine.updateMany({where:{batchId:b.id},data:{claim:null}});
      }
      await tx.ecomRemittance.update({where:{id:b.id,state:b.state},data:{state,reason:d.reason.trim(),
        reviewedAt:new Date(),reviewedBy:p.memberId,...(verify?{}:{bankKey:null,statementKey:null})}});
      const result={batchId:b.id,state};
      await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,entityType:'EcomRemittance',
        entityId:b.id,action:'ECOM_REMIT_'+d.action,details:{...result,reason:d.reason.trim()}}});
      return result;
    }));
  }
}
