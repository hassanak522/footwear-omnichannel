import {Body,Controller,Get,Post,Header,Req,UseGuards,Query} from '@nestjs/common';
import {IsUUID,Matches,MaxLength,IsIn,IsInt,Min,Max,isUUID} from 'class-validator';
import {Prisma} from '@prisma/client';
import {EcomSessionGuard,EcomPrincipal} from './ecom-foundation';
import {EcomOrders,member,ensure} from './ecom-orders';
import {write} from './ecom-cod';
import {propose} from './ecom-journal';
import {enabled,calculate,period,payouts,balances,checkPayment} from './ecom-closing-flow';

type Member={ecom:EcomPrincipal};
class Period {
  @Matches(/^20\d\d-\d\d-\d\d$/) start!:string;
  @IsIn(['WEEKLY','MONTHLY','QUARTERLY']) cadence:string='MONTHLY';
  @IsInt() @Min(0) @Max(10000) reserveBps:number=0;
}
class Submit extends Period {
  @IsUUID('4') requestId!:string;
}
class Decision {
  @IsUUID('4') requestId!:string;
  @IsUUID() closeId!:string;
  @IsIn(['APPROVE','REJECT']) action!:'APPROVE'|'REJECT';
  @Matches(/\S/) @MaxLength(300) reason!:string;
}
class Payment {
  @IsUUID('4') requestId!:string;
  @IsIn(payouts) account!:string;
  @Matches(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/) amount!:string;
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._/-]{5,99}$/) reference!:string;
  @Matches(/\S/) @MaxLength(300) memo!:string;
}
@Controller('ecom/closing')
@UseGuards(EcomSessionGuard)
export class EcomClosingController {
  constructor(private readonly orders:EcomOrders){}
  @Post('preview') @Header('Cache-Control','no-store')
  preview(@Req() r:Member,@Body() d:Period){
    enabled();
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const {startAt,endAt}=period(d.start,d.cadence);
      return {startAt,endAt,cadence:d.cadence,reserveBps:d.reserveBps,
        snapshot:await calculate(tx,r.ecom.businessId,startAt,endAt,d.reserveBps)};
    });
  }
  @Post('submit') @Header('Cache-Control','no-store')
  submit(@Req() r:Member,@Body() d:Submit){
    enabled();
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(tx=>write(tx,p,d,'CLOSE_SUBMIT',async()=>{
      const {startAt,endAt}=period(d.start,d.cadence),id=d.requestId;
      ensure(!await tx.ecomClose.count({where:{businessId,state:'PENDING'}}),'Review the open close first');
      const snapshot=await calculate(tx,businessId,startAt,endAt,d.reserveBps);
      await tx.ecomClose.create({data:{id,businessId,startAt,endAt,cadence:d.cadence,reserveBps:d.reserveBps,
        makerId:p.memberId,snapshot,state:'PENDING',slot:'OPEN'}});
      const result={id,state:'PENDING',snapshot};
      await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,entityType:'EcomClose',entityId:id,
        action:'ECOM_CLOSE_SUBMIT',details:result}});
      return result;
    }));
  }
  @Post('review') @Header('Cache-Control','no-store')
  review(@Req() r:Member,@Body() d:Decision){
    enabled();
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(tx=>write(tx,p,d,'CLOSE_REVIEW',async()=>{
      const c=await tx.ecomClose.findFirst({where:{id:d.closeId,businessId,state:'PENDING'},include:{maker:{select:{role:true}}}});
      ensure(c&&c.makerId!==p.memberId&&c.maker.role!==p.role,'Independent partner required');
      const approve=d.action==='APPROVE',state=approve?'APPROVED':'REJECTED',reviewedAt=new Date();
      if(approve){
        const s=await calculate(tx,businessId,c.startAt,c.endAt,c.reserveBps);
        const [match]=await tx.$queryRaw<{same:boolean}[]>`SELECT "snapshot"=${JSON.stringify(s)}::jsonb AS same
          FROM "EcomClose" WHERE id=${c.id}::uuid AND "businessId"=${businessId}::uuid`;
        ensure(match?.same,'Totals changed. Reject and submit again');
        const entries=[['BUSINESS_RESERVE',s.reserve],['PROFIT_FOOTWEAR_PARTNER',s.footwear],
          ['PROFIT_OPERATING_PARTNER',s.operating]].map(([credit,value],position)=>({
            position,debit:'PROFIT_ALLOCATION',credit,amount:new Prisma.Decimal(value)})).filter(x=>x.amount.gt(0));
        if(entries.length){
          const source='CLOSE:'+c.id;
          const v=await tx.ecomVoucher.create({data:{id:c.id,businessId,kind:'ALLOCATION',source,claim:source,
            effectiveAt:new Date(c.endAt.getTime()-1),memo:source,evidence:{closeId:c.id},state:'PENDING',
            makerId:c.makerId,entries:{create:entries}}});
          await tx.ecomVoucher.update({where:{id:v.id},data:{state:'APPROVED',reviewerId:p.memberId,
            decision:d.reason.trim(),reviewedAt}});
        }
      }
      ensure((await tx.ecomClose.updateMany({where:{id:c.id,state:'PENDING',businessId},data:{state,slot:approve?c.id:null,
        reviewerId:p.memberId,reason:d.reason.trim(),reviewedAt}})).count===1,'Refresh closing register');
      const result={id:c.id,state};
      await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,entityType:'EcomClose',entityId:c.id,
        action:'ECOM_CLOSE_'+d.action,details:{...result,reason:d.reason.trim()}}});
      return result;
    }));
  }
  @Post('settlement') @Header('Cache-Control','no-store')
  settlement(@Req() r:Member,@Body() d:Payment){
    enabled();
    const p=r.ecom;
    return this.orders.run(tx=>write(tx,p,d,'PARTNER_SETTLEMENT',async()=>{
      const amount=new Prisma.Decimal(d.amount),source='MANUAL:'+d.reference.toUpperCase();
      await checkPayment(tx,p.businessId,d.account,amount,source);
      return propose(tx,p,d.requestId,{kind:'PARTNER_SETTLEMENT',source,memo:d.memo.trim(),
        evidence:{account:d.account},effectiveAt:new Date(),pairs:[{debit:d.account,credit:'BANK',amount}]});
    }));
  }
  @Get('statement') @Header('Cache-Control','no-store')
  statement(@Req() r:Member,@Query('after') after?:string){
    enabled();
    ensure(!after||isUUID(after),'Invalid page cursor');
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const businessId=r.ecom.businessId;
      const {value,bank,reserve}=await balances(tx,businessId);
      const closes=await tx.ecomClose.findMany({where:{businessId,...(after?{id:{gt:after}}:{})},take:26,orderBy:{id:'asc'}});
      const paid=await tx.ecomJournalPair.groupBy({by:['debit'],where:{voucher:{businessId,state:'APPROVED',
        kind:'PARTNER_SETTLEMENT'}},_sum:{amount:true}});
      return {currency:'PKR',bank:bank.toFixed(6),reserve:reserve.toFixed(6),
        courierReceivable:value('COURIER_RECEIVABLE').negated().toFixed(6),refundPayable:value('REFUND_PAYABLE').toFixed(6),
        accounts:payouts.map(account=>({account,outstanding:value(account).toFixed(6),
          paid:paid.find(x=>x.debit===account)?._sum.amount?.toFixed(6)??'0.000000'})),
        closes:closes.slice(0,25),next:closes.length>25?closes[24].id:null};
    });
  }
}
