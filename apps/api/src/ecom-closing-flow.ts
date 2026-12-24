import {Prisma} from '@prisma/client';
import {ensure,digest} from './ecom-orders';
import {financeEnabled} from './ecom-journal';
import {NotFoundException} from '@nestjs/common';

type Tx=Prisma.TransactionClient;
const D=Prisma.Decimal;
export const roles=['FOOTWEAR_PARTNER','OPERATING_PARTNER'];
export const payouts=['FOOTWEAR_PAYABLE',...roles.flatMap(r=>['PROFIT_'+r,'CAPITAL_'+r,'REIMBURSE_'+r])];
export function enabled(){
  if(!financeEnabled()||process.env.ECOM_CLOSING_ENABLED!=='true')throw new NotFoundException();
}
export function period(start:string,cadence:string){
  const startAt=new Date(start+'T00:00:00+05:00'),local=new Date(start+'T00:00:00Z');
  ensure(Number.isFinite(local.getTime())&&local.toISOString().slice(0,10)===start,'Invalid Karachi date');
  if(cadence==='WEEKLY')local.setUTCDate(local.getUTCDate()+7-((local.getUTCDay()+6)%7));
  else local.setUTCMonth(cadence==='QUARTERLY'?3*(1+Math.floor(local.getUTCMonth()/3)):local.getUTCMonth()+1,1);
  const endAt=new Date(local.getTime()-18000000);
  ensure(endAt<=new Date(),'Only completed periods can close');
  return {startAt,endAt};
}
export function split(net:Prisma.Decimal,opening:Prisma.Decimal,bps:number){
  const available=net.plus(opening),positive=available.gt(0)?available.toDecimalPlaces(2,1):new D(0);
  const reserve=positive.mul(bps).div(10000).toDecimalPlaces(2,4);
  const pool=positive.minus(reserve),a=pool.mul(60).div(100).toDecimalPlaces(2,4);
  return {net:net.toFixed(6),opening:opening.toFixed(6),carry:available.minus(positive).toFixed(6),
    reserve:reserve.toFixed(2),distributable:pool.toFixed(2),footwear:a.toFixed(2),operating:pool.minus(a).toFixed(2)};
}
async function missing(tx:Tx,b:string,end:Date){
  const [r]=await tx.$queryRaw<{n:number}[]>`
   WITH required AS (
    SELECT 'DELIVERY:'||s."orderId"::text AS ref FROM "EcomShipment" s JOIN "EcomOrder" o ON o.id=s."orderId"
      WHERE o."businessId"=${b}::uuid AND s.status='DELIVERED' AND s."deliveredAt"<${end}
    UNION ALL SELECT 'REMITTANCE:'||m.id::text FROM "EcomRemittance" m JOIN "EcomCarrier" c ON c.id=m."carrierId"
      WHERE c."businessId"=${b}::uuid AND m.state='VERIFIED' AND m."reviewedAt"<${end} AND m.gross>0
    UNION ALL SELECT 'REFUND:'||c.id::text FROM "EcomReturnCase" c JOIN "EcomAuditEvent" a ON a."entityId"=c.id::text
      WHERE a."businessId"=${b}::uuid AND a.action='ECOM_RETURN_AUTHORIZE' AND a."createdAt"<${end}
       AND c.kind='REFUND' AND c.status='AUTHORIZED'
    UNION ALL SELECT 'COST_RETURN:'||c.id::text FROM "EcomReturnCase" c JOIN "EcomOrderLine" l ON l.id=c."lineId"
      JOIN "EcomOrder" o ON o.id=l."orderId" WHERE o."businessId"=${b}::uuid AND c.kind='REFUND' AND c."postedAt"<${end}
   ) SELECT count(*)::int AS n FROM required r WHERE NOT EXISTS
    (SELECT 1 FROM "EcomVoucher" v WHERE v."businessId"=${b}::uuid AND v.claim=r.ref AND v.state='APPROVED')`;
  return r.n;
}
export async function calculate(tx:Tx,businessId:string,startAt:Date,endAt:Date,bps:number){
  const last=await tx.ecomClose.findFirst({where:{businessId,state:'APPROVED'},orderBy:{endAt:'desc'}});
  if(last)ensure(last.endAt.getTime()===startAt.getTime(),'Continue from the previous closing date');
  else ensure(!await tx.ecomVoucher.count({where:{businessId,state:'APPROVED',effectiveAt:{lt:startAt}}}),'Include earlier vouchers');
  const policies=await tx.ecomProfitPolicy.findMany({where:{businessId,effectiveFrom:{lt:endAt},
    OR:[{effectiveTo:null},{effectiveTo:{gt:startAt}}]}});
  const policy=policies[0];
  ensure(policies.length===1&&policy.footwearPartnerBps===6000&&policy.operatingPartnerBps===4000&&
    (!policy.effectiveTo||policy.effectiveTo>=endAt)&&(!last||policy.effectiveFrom<=startAt),'Check effective 60/40 policy');
  ensure(!await tx.ecomVoucher.count({where:{businessId,state:'PENDING',effectiveAt:{lt:endAt}}}),'Review all pending vouchers first');
  ensure(await missing(tx,businessId,endAt)===0,'Post outstanding source vouchers before closing');
  const where={businessId,state:'APPROVED',effectiveAt:{gte:startAt,lt:endAt}};
  const rows=await tx.ecomJournalPair.groupBy({by:['debit','credit'],where:{voucher:where},_sum:{amount:true},_count:{_all:true}});
  const totals=new Map<string,Prisma.Decimal>();
  let count=0;
  for(const x of rows){
    const a=x._sum.amount!;
    count+=x._count._all;
    totals.set(x.debit,(totals.get(x.debit)??new D(0)).minus(a));
    totals.set(x.credit,(totals.get(x.credit)??new D(0)).plus(a));
  }
  const amount=(k:string)=>totals.get(k)??new D(0);
  const sales=amount('PRODUCT_SALES'),delivery=amount('DELIVERY_INCOME'),returns=amount('SALES_RETURNS').negated();
  const cost=amount('FOOTWEAR_COST').negated();
  const breakdown:Record<string,string>={};
  let expenses=new D(0);
  for(const k of [...totals.keys()].sort())if(k.startsWith('EXPENSE_')){
    expenses=expenses.minus(amount(k));breakdown[k]=amount(k).negated().toFixed(6);
  }
  const net=sales.plus(delivery).minus(returns).minus(cost).minus(expenses);
  const opening=last?new D(String((last.snapshot as Prisma.JsonObject).carry)):new D(0);
  if(policy.effectiveFrom>startAt)ensure(!await tx.ecomVoucher.count({where:{...where,
    effectiveAt:{gte:startAt,lt:policy.effectiveFrom},kind:{notIn:['INITIAL_CAPITAL','DOMAIN_FUNDING']}}}),
    'Policy must cover the first operating entry');
  const unsettled=await tx.ecomShipment.count({where:{order:{businessId},status:'DELIVERED',
    deliveredAt:{gte:startAt,lt:endAt},remittances:{none:{batch:{state:'VERIFIED'}}}}});
  return {currency:'PKR',policy:policy.version,count,unsettled,sales:sales.toFixed(6),delivery:delivery.toFixed(6),
    returns:returns.toFixed(6),cost:cost.toFixed(6),expenses:expenses.toFixed(6),breakdown,
    ...split(net,opening,bps)};
}
export async function balances(tx:Tx,businessId:string){
  const groups=await tx.ecomJournalPair.groupBy({by:['debit','credit'],where:{voucher:{businessId,state:'APPROVED'}},_sum:{amount:true}});
  const value=(account:string)=>groups.reduce((a,x)=>x.credit===account?a.plus(x._sum.amount!):
    x.debit===account?a.minus(x._sum.amount!):a,new D(0));
  return {value,bank:value('BANK').negated(),reserve:value('BUSINESS_RESERVE')};
}
export async function checkPayment(tx:Tx,businessId:string,account:string,amount:Prisma.Decimal,source:string){
  enabled();
  ensure(payouts.includes(account)&&amount.gt(0)&&amount.decimalPlaces()<=2&&/^MANUAL:[A-Z0-9][A-Z0-9._/-]{5,99}$/.test(source),
    'Invalid settlement');
  const key=digest([businessId,source.slice(7)]);
  ensure(!await tx.ecomCod.count({where:{OR:[{receiptKey:key},{refundKey:key}]}})&&
    !await tx.ecomRemittance.count({where:{bankKey:key}}),'Existing deposit reference');
  const {value,bank,reserve}=await balances(tx,businessId);
  ensure(value(account).gte(amount),'Exceeds partner balance');
  const protectedCash=reserve.plus(D.max(0,value('REFUND_PAYABLE')));
  const senior=['FOOTWEAR_PAYABLE','REIMBURSE_FOOTWEAR_PARTNER','REIMBURSE_OPERATING_PARTNER'];
  const priority=senior.includes(account)?new D(0):senior.reduce((a,k)=>a.plus(D.max(0,value(k))),new D(0));
  ensure(bank.minus(protectedCash).minus(priority).gte(amount),'Insufficient bank balance after protected amounts');
}
