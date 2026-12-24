import {BadRequestException,ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;
export type ShippingRules={base:string,freeFrom:string,zones:{region:string,cities:string[],fee:string}[]};
const amount=/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/;
export function cityKey(v:string){return v.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();}
export function rulesFor(raw:ShippingRules):ShippingRules{
  const money=(s:string)=>{
    if(typeof s!=='string'||!amount.test(s))throw new BadRequestException('Invalid PKR fee');
    return new Prisma.Decimal(s).toFixed(2);
  };
  const seen=new Set<string>();
  const zones=raw.zones.map(z=>{
    const cities=z.cities.map(cityKey);
    for(const city of cities){
      if(!city||seen.has(city))throw new BadRequestException('City must appear in one zone only');
      seen.add(city);
    }
    return {region:z.region.trim(),cities,fee:money(z.fee)};
  });
  return {base:money(raw.base),freeFrom:money(raw.freeFrom),zones};
}
export function quote(r:ShippingRules,city:string,subtotal:Prisma.Decimal){
  const match=r.zones.find(z=>z.cities.includes(cityKey(city)));
  const threshold=new Prisma.Decimal(r.freeFrom);
  const free=threshold.gt(0)&&subtotal.gte(threshold);
  return {fee:new Prisma.Decimal(free?'0':match?.fee??r.base),rule:free?'FREE':match?'ZONE:'+match.region:'NATIONAL'};
}
export async function delivery(tx:Tx,businessId:string,city:string,subtotal:Prisma.Decimal){
  const p=await tx.ecomDeliveryPolicy.findUnique({where:{businessId}});
  if(p)return {...quote(rulesFor(p.rules as unknown as ShippingRules),city,subtotal),version:p.version};
  const old=process.env.ECOM_SHIPPING_PKR;
  if(!old||!amount.test(old))throw new ConflictException('Shipping policy required');
  return {fee:new Prisma.Decimal(old),rule:'LEGACY',version:0};
}
export function outstanding(total:Prisma.Decimal,credit:Prisma.Decimal,status:string){
  if(credit.gt(total)||credit.lt(0))throw new ConflictException('Check advance balance');
  return status==='CANCELLED'?'0.00':total.minus(credit).toFixed(2);
}
