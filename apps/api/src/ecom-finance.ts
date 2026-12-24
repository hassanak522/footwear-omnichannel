import {checkPayment} from './ecom-closing-flow';
import {Body,Controller,Get,Post,Header,Req,UseGuards,NotFoundException,Query} from '@nestjs/common';
import {IsString,IsUUID,Matches,MaxLength,IsIn,isUUID} from 'class-validator';
import {EcomSessionGuard,EcomPrincipal} from './ecom-foundation';
import {EcomOrders,member,ensure} from './ecom-orders';
import {write} from './ecom-cod';
import {manualDraft,sourceDraft,financeEnabled,propose,sources,manualKinds,categories} from './ecom-journal';

type Member={ecom:EcomPrincipal};
class RequestId {
  @IsUUID('4') requestId!:string;
}
class Manual extends RequestId {
  @IsIn(manualKinds) kind!:string;
  @IsIn([...categories,'CAPITAL']) category!:string;
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._/-]{4,99}$/) reference!:string;
  @Matches(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/) amount!:string;
  @Matches(/^20\d\d-\d\d-\d\d$/) date!:string;
  @IsString() @Matches(/\S/) @MaxLength(300) memo!:string;
}
class Source extends RequestId {
  @IsIn(sources) kind!:string;
  @IsUUID() sourceId!:string;
}
class Review extends RequestId {
  @IsUUID() voucherId!:string;
  @IsIn(['APPROVE','REJECT']) action!:'APPROVE'|'REJECT';
  @Matches(/\S/) @MaxLength(300) reason!:string;
}
function enabled(){
  if(!financeEnabled())throw new NotFoundException();
}
@Controller('ecom/finance')
@UseGuards(EcomSessionGuard)
export class EcomFinanceController {
  constructor(private readonly orders:EcomOrders){}
  @Post('manual') @Header('Cache-Control','no-store')
  manual(@Req() r:Member,@Body() d:Manual){
    enabled();
    return this.orders.run(tx=>write(tx,r.ecom,d,'FINANCE_MANUAL',async()=>
      propose(tx,r.ecom,d.requestId,manualDraft(r.ecom,d))));
  }
  @Post('source') @Header('Cache-Control','no-store')
  source(@Req() r:Member,@Body() d:Source){
    enabled();
    return this.orders.run(tx=>write(tx,r.ecom,d,'FINANCE_SOURCE',async()=>
      propose(tx,r.ecom,d.requestId,await sourceDraft(tx,r.ecom.businessId,d.kind,d.sourceId))));
  }
  @Post('review') @Header('Cache-Control','no-store')
  review(@Req() r:Member,@Body() d:Review){
    enabled();
    const p=r.ecom,businessId=p.businessId;
    return this.orders.run(tx=>write(tx,p,d,'FINANCE_REVIEW',async()=>{
      const v=await tx.ecomVoucher.findFirst({where:{businessId,id:d.voucherId,state:'PENDING'},
        include:{entries:{orderBy:{position:'asc'}},maker:{select:{role:true}}}});
      ensure(v&&v.makerId!==p.memberId&&v.maker.role!==p.role&&v.entries.length,'Other partner must review an open voucher');
      const approve=d.action==='APPROVE';
      if(approve&&v.kind==='PARTNER_SETTLEMENT'){
        ensure(v.entries.length===1&&v.entries[0].credit==='BANK','Invalid settlement voucher');
        await checkPayment(tx,businessId,v.entries[0].debit,v.entries[0].amount,v.source);
      }
      if(approve&&sources.includes(v.kind)){
        const expected=await sourceDraft(tx,businessId,v.kind,v.source.split(':')[1]);
        const pairs=expected.pairs.filter(x=>x.amount.gt(0));
        const signature=(x:{debit:string,credit:string,amount:{toFixed:(places:number)=>string}})=>
          [x.debit,x.credit,x.amount.toFixed(6)].join(':');
        ensure(v.source===expected.source&&v.effectiveAt.getTime()===expected.effectiveAt.getTime()&&
          pairs.map(signature).sort().join('|')===v.entries.map(signature).sort().join('|'),'Source changed. Reject and resubmit');
      }
      const state=approve?'APPROVED':'REJECTED';
      ensure((await tx.ecomVoucher.updateMany({where:{businessId,id:v.id,state:'PENDING'},data:{
        state,claim:approve?v.source:null,reviewerId:p.memberId,decision:d.reason.trim(),reviewedAt:new Date()}})).count===1,
        'Refresh the review queue');
      const result={id:v.id,state};
      await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,entityType:'EcomVoucher',entityId:v.id,
        action:'ECOM_FINANCE_'+d.action,details:{...result,reason:d.reason.trim()}}});
      return result;
    }));
  }
  @Get('register') @Header('Cache-Control','no-store')
  register(@Req() r:Member,@Query('state') state='PENDING',@Query('after') after?:string){
    enabled();
    ensure(['PENDING','APPROVED','REJECTED'].includes(state)&&(!after||isUUID(after)),'Invalid register filter');
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const rows=await tx.ecomVoucher.findMany({where:{businessId:r.ecom.businessId,state,...(after?{id:{gt:after}}:{})},
        orderBy:{id:'asc'},take:51,include:{entries:{orderBy:{position:'asc'}}}});
      return {currency:'PKR',items:rows.slice(0,50),next:rows.length>50?rows[49].id:null};
    });
  }
  @Get('balances') @Header('Cache-Control','no-store')
  balances(@Req() r:Member){
    enabled();
    return this.orders.run(async tx=>{
      await member(tx,r.ecom);
      const where={voucher:{businessId:r.ecom.businessId,state:'APPROVED'}};
      const debits=await tx.ecomJournalPair.groupBy({by:['debit'],where,_sum:{amount:true}});
      const credits=await tx.ecomJournalPair.groupBy({by:['credit'],where,_sum:{amount:true}});
      const accounts=[...new Set([...debits.map(x=>x.debit),...credits.map(x=>x.credit)])].sort();
      return {currency:'PKR',accounts:accounts.map(account=>({account,
        debits:debits.find(x=>x.debit===account)?._sum.amount?.toFixed(6)??'0.000000',
        credits:credits.find(x=>x.credit===account)?._sum.amount?.toFixed(6)??'0.000000'}))};
    });
  }
}
