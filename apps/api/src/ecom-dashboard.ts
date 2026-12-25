import {Controller,Get,Header,Query,Req,UseGuards,BadRequestException} from '@nestjs/common';
import {Db} from './db';
import {EcomSessionGuard,EcomPrincipal} from './ecom-foundation';
import {member} from './ecom-orders';

@Controller('ecom/dashboard')
@UseGuards(EcomSessionGuard)
export class EcomDashboardController {
  constructor(private readonly db:Db){}
  @Get() @Header('Cache-Control','private, no-store')
  async read(@Req() r:{ecom:EcomPrincipal},@Query('days') raw='30'){
    if(!['7','30','90'].includes(raw))throw new BadRequestException();
    const days=Number(raw),p=r.ecom,b=p.businessId,now=new Date();
    const day=86400000,offset=18000000,today=Math.floor((now.getTime()+offset)/day)*day-offset;
    const since=new Date(today-(days*2-1)*day),from=new Date(today-(days-1)*day);
    return this.db.$transaction(async tx=>{
      await member(tx,p);
      const person=await tx.ecomMember.findFirstOrThrow({where:{businessId:b,id:p.memberId},select:{displayName:true}});
      const stats=await tx.$queryRaw<{d:number,n:number}[]>`
        SELECT floor(extract(epoch from ("createdAt"-${since}::timestamp))/86400)::int AS d,count(*)::int AS n
        FROM "EcomOrder" WHERE "businessId"=${b}::uuid AND "createdAt">=${since} AND "createdAt"<=${now} GROUP BY 1`;
      const finance=process.env.ECOM_FINANCE_ENABLED==='true';
      const ledger=finance?await tx.$queryRaw<{d:number,sales:string,profit:string}[]>`
        WITH lines AS (SELECT floor(extract(epoch from (v."effectiveAt"-${since}::timestamp))/86400)::int AS d,
          CASE WHEN j.credit IN ('PRODUCT_SALES','DELIVERY_INCOME') THEN j.amount
               WHEN j.debit='SALES_RETURNS' THEN -j.amount ELSE 0 END AS revenue,
          CASE WHEN j.debit='FOOTWEAR_COST' OR left(j.debit,8)='EXPENSE_' THEN j.amount
               WHEN j.credit='FOOTWEAR_COST' THEN -j.amount ELSE 0 END AS expense
          FROM "EcomVoucher" v JOIN "EcomJournalPair" j ON j."voucherId"=v.id
          WHERE v."businessId"=${b}::uuid AND v.state='APPROVED' AND v."effectiveAt">=${since} AND v."effectiveAt"<=${now})
        SELECT d,sum(revenue)::text AS sales,sum(revenue-expense)::text AS profit FROM lines GROUP BY d`:[];
      const trend=Array.from({length:days*2},(_,i)=>{
        const l=ledger.find(x=>x.d===i);
        return {date:new Date(since.getTime()+offset+i*day).toISOString().slice(0,10),
          orders:stats.find(x=>x.d===i)?.n??0,sales:l?.sales??'0',profit:l?.profit??'0'};
      });
      const orders=await tx.ecomOrder.findMany({where:{businessId:b},take:12,orderBy:[{createdAt:'desc'},{id:'desc'}],
        select:{number:true,customerName:true,total:true,status:true,createdAt:true,shipment:{select:{status:true}}}});
      const products=await tx.$queryRaw<{title:string,sku:string,pairs:number}[]>`
        SELECT l.title,l.sku,sum(h.quantity)::int AS pairs FROM "EcomOrderLine" l
        JOIN "EcomOrder" o ON o.id=l."orderId" JOIN "EcomHold" h ON h.id=l."holdId" AND h."orderId"=o.id
        JOIN "EcomShipment" s ON s."orderId"=o.id WHERE o."businessId"=${b}::uuid AND s.status='DELIVERED'
        AND s."deliveredAt">=${from} AND s."deliveredAt"<=${now}
        GROUP BY l.title,l.sku ORDER BY pairs DESC,l.sku LIMIT 10`;
      const scope={businessId:b,method:'COD'};
      const due=await tx.ecomShipment.aggregate({where:{order:scope,status:'DELIVERED',remittances:{none:{batch:{state:'VERIFIED'}}}},_sum:{due:true}});
      const confirmations=await tx.ecomOrder.count({where:{businessId:b,status:'PLACED'}});
      const parcels=await tx.ecomShipment.count({where:{order:{businessId:b},status:'BOOKED',packedAt:{not:null},dispatchedAt:null}});
      const returns=await tx.ecomReturnCase.count({where:{line:{order:{businessId:b}},status:'REQUESTED'}});
      const review={businessId:b,state:'PENDING',makerId:{not:p.memberId}};
      const approvals=finance?await tx.ecomVoucher.count({where:review})+await tx.ecomClose.count({where:review}):0;
      const statements=await tx.ecomRemittance.count({where:{carrier:{businessId:b},state:{in:['PENDING','DISPUTED']},submittedBy:{not:p.memberId}}});
      const [stock]=await tx.$queryRaw<{low:number,empty:number}[]>`
        SELECT count(*) FILTER (WHERE allocated-held>0 AND allocated-held<="lowAt")::int AS low,
          count(*) FILTER (WHERE allocated-held<=0)::int AS empty
        FROM "EcomListing" WHERE "businessId"=${b}::uuid AND published`;
      const restocks=await tx.ecomRestock.count({where:{listing:{businessId:b},status:'PENDING'}});
      return {stock:[stock.empty,stock.low,restocks],name:person.displayName,member:p.memberId,role:p.role,now,days,finance,trend,orders,products,
        due:due._sum.due?.toFixed(2)??'0.00',queue:[confirmations,parcels,returns,approvals+statements]};
    },{isolationLevel:'RepeatableRead',timeout:20000});
  }
  @Get('insights') @Header('Cache-Control','private, no-store')
  async insights(@Req() r:{ecom:EcomPrincipal},@Query('days') raw='30'){
    if(!['7','30','90'].includes(raw))throw new BadRequestException();
    const days=Number(raw),p=r.ecom,b=p.businessId,now=new Date(),day=86400000,offset=18000000;
    const from=new Date(Math.floor((now.getTime()+offset)/day)*day-offset-(days-1)*day);
    return this.db.$transaction(async tx=>{
      await member(tx,p);
      const where={businessId:b,createdAt:{gte:from,lte:now}};
      const orders=await tx.ecomOrder.groupBy({by:['status'],where,_count:{_all:true},orderBy:{status:'asc'}});
      const destinations=await tx.$queryRaw<{city:string,n:number}[]>`
        SELECT lower(trim(city)) AS city,count(*)::int AS n FROM "EcomOrder"
        WHERE "businessId"=${b}::uuid AND "createdAt">=${from} AND "createdAt"<=${now}
        AND status<>'CANCELLED' GROUP BY 1 ORDER BY 2 DESC,1 LIMIT 8`;
      const parcels=await tx.ecomShipment.groupBy({by:['status'],where:{order:{businessId:b},dispatchedAt:{gte:from,lte:now}},
        _count:{_all:true},orderBy:{status:'asc'}});
      const cases=await tx.ecomReturnCase.groupBy({by:['kind'],where:{line:{order:{businessId:b}},createdAt:{gte:from,lte:now}},
        _count:{_all:true},orderBy:{kind:'asc'}});
      return {days,from,now,destinations,orders:orders.map(x=>({label:x.status,n:x._count._all})),
        parcels:parcels.map(x=>({label:x.status,n:x._count._all})),cases:cases.map(x=>({label:x.kind,n:x._count._all}))};
    },{isolationLevel:'RepeatableRead',timeout:20000});
  }
  @Get('search') @Header('Cache-Control','private, no-store')
  async search(@Req() r:{ecom:EcomPrincipal},@Query('q') q:string){
    if(typeof q!=='string'||q.trim().length<2||q.length>64||/[\\%_]/.test(q))throw new BadRequestException();
    const businessId=r.ecom.businessId;
    const match={contains:q.trim(),mode:'insensitive' as const};
    return this.db.$transaction(async tx=>{
      await member(tx,r.ecom);
      const orders=await tx.ecomOrder.findMany({where:{businessId,OR:[{number:match},{customerName:match}]},
        select:{number:true,customerName:true,status:true,total:true,shipment:{select:{status:true}},createdAt:true},
        orderBy:{createdAt:'desc'},take:12});
      const listings=await tx.ecomListing.findMany({where:{businessId,title:match},select:{title:true,published:true,price:true},
        orderBy:{title:'asc'},take:12});
      return {orders,listings};
    });
  }
}
