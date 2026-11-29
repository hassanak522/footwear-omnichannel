import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Db } from './db';
import { Prisma } from '@prisma/client';
import { assertLocation, CurrentUser, JwtAuthGuard, Principal, Roles, RolesGuard } from './auth';

@Controller('payment-reports')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN','BRANCH_MANAGER')
export class PaymentReportsController {
 constructor(private readonly db:Db){}
 private range(u:Principal,locationId:string,from:string,to:string){
  if(!locationId)throw new BadRequestException('locationId required');
  assertLocation(u,locationId);
  const valid=(d:string)=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&!Number.isNaN(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
  if(!valid(from)||!valid(to))throw new BadRequestException('from and to must be valid YYYY-MM-DD');
  const start=new Date(from+'T00:00:00.000Z');
  const end=new Date(new Date(to+'T00:00:00.000Z').getTime()+86400000);
  if(end<=start||end.getTime()-start.getTime()>31*86400000)throw new BadRequestException('Date range must be 1â€“31 days');
  return {start,end};
 }
  // R10_3D31_D34_AUTHORITATIVE_PAYMENT_SUMMARY
 @Get('summary')
 async summary(
  @CurrentUser() u:Principal,
  @Query('locationId') locationId:string,
  @Query('from') from:string,
  @Query('to') to:string
 ){
  const {start,end}=this.range(u,locationId,from,to);

  const zero=()=>new Prisma.Decimal(0);

  return this.db.$transaction(async tx=>{

   const [
    sales,
    tenders,
    returns,
    refunds,
    cases,
    shiftsOpened,
    openedAndClosed,
    shiftsClosed,
    closingSnapshots
   ]=await Promise.all([

    tx.posSale.aggregate({
     where:{
      locationId,
      status:'ACCEPTED',
      soldAt:{gte:start,lt:end}
     },
     _sum:{total:true},
     _count:{_all:true}
    }),

    tx.posSaleTender.groupBy({
     by:['type'],
     where:{
      sale:{
       locationId,
       status:'ACCEPTED',
       soldAt:{gte:start,lt:end}
      }
     },
     _sum:{amount:true}
    }),

    tx.posReturn.findMany({
     where:{
      locationId,
      status:'APPROVED',
      createdAt:{gte:start,lt:end}
     },
     select:{
      lines:{
       select:{refundAmount:true}
      }
     }
    }),

    tx.posRefundSettlement.groupBy({
     by:['method'],
     where:{
      return:{locationId},
      settledAt:{gte:start,lt:end}
     },
     _sum:{amount:true},
     _count:{_all:true}
    }),

    tx.paymentException.groupBy({
     by:['status'],
     where:{
      locationId,
      createdAt:{gte:start,lt:end}
     },
     _count:{_all:true}
    }),

    tx.posShift.count({
     where:{
      locationId,
      openedAt:{gte:start,lt:end}
     }
    }),

    tx.posShift.count({
     where:{
      locationId,
      openedAt:{gte:start,lt:end},
      status:'CLOSED'
     }
    }),

    tx.posShift.count({
     where:{
      locationId,
      status:'CLOSED',
      closedAt:{gte:start,lt:end}
     }
    }),

    tx.posShiftClosingSnapshot.aggregate({
     where:{
      locationId,
      closedAt:{gte:start,lt:end}
     },
     _sum:{
      expectedCash:true,
      countedCash:true,
      variance:true
     },
     _count:{_all:true}
    })

   ]);

   const tender=(type:string)=>
    tenders.find(t=>t.type===type)?._sum.amount??zero();

   const refund=(method:string)=>
    refunds.find(r=>r.method===method)?._sum.amount??zero();

   const total=sales._sum.total??zero();

   const cash=tender('CASH');
   const card=tender('CARD');
   const other=tender('OTHER');
   const exchangeCredit=tender('EXCHANGE_CREDIT');

   const tenderTotal=tenders.reduce(
    (sum,row)=>sum.plus(row._sum.amount??zero()),
    zero()
   );

   const externalTender=tenderTotal.minus(exchangeCredit);

   const returned=returns.reduce(
    (sum,r)=>r.lines.reduce(
     (subtotal,line)=>subtotal.plus(line.refundAmount),
     sum
    ),
    zero()
   );

   const refundTotal=refunds.reduce(
    (sum,row)=>sum.plus(row._sum.amount??zero()),
    zero()
   );

   const counts={
    OPEN:0,
    UNDER_REVIEW:0,
    RESOLVED:0,
    VOIDED:0
   };

   for(const row of cases){
    counts[row.status]=row._count._all;
   }

   return {
    locationId,
    from,
    to,
    timezone:'UTC',
    toExclusive:false,
    currency:'PKR',

    acceptedSales:sales._count._all,

    saleTotal:total.toFixed(2),
    recordedTenderTotal:tenderTotal.toFixed(2),

    cashTender:cash.toFixed(2),
    cardTender:card.toFixed(2),
    otherTender:other.toFixed(2),
    exchangeCreditTender:exchangeCredit.toFixed(2),

    recordedExternalTender:externalTender.toFixed(2),

    saleTenderDifference:
     total.minus(tenderTotal).toFixed(2),

    approvedReturnValue:returned.toFixed(2),

    merchandiseNetAfterReturns:
     total.minus(returned).toFixed(2),

    recordedRefundSettlementTotal:
     refundTotal.toFixed(2),

    recordedRefundSettlementCount:
     refunds.reduce(
      (sum,row)=>sum+row._count._all,0
     ),

    recordedCashRefunds:refund('CASH').toFixed(2),
    recordedCardRefunds:refund('CARD').toFixed(2),
    recordedOtherRefunds:refund('OTHER').toFixed(2),

    refundSettlementByMethod:refunds.map(row=>({
     method:row.method,
     amount:(row._sum.amount??zero()).toFixed(2),
     count:row._count._all
    })),

    exceptions:counts,

    exceptionCount:cases.reduce(
     (sum,row)=>sum+row._count._all,0
    ),

    shiftsOpened,
    shiftsClosed:openedAndClosed,
    shiftsActuallyClosedInPeriod:shiftsClosed,

    verifiedClosingSnapshots:
     closingSnapshots._count._all,

    closedWithoutSnapshot:Math.max(
     0,shiftsClosed-closingSnapshots._count._all
    ),

    closingExpectedCash:
     (closingSnapshots._sum.expectedCash??zero()).toFixed(2),

    closingCountedCash:
     (closingSnapshots._sum.countedCash??zero()).toFixed(2),

    closingCashVariance:
     (closingSnapshots._sum.variance??zero()).toFixed(2),

    note:
     'Accepted POS tender allocations are not independently '+
     'verified bank deposits or cash deposits. Exchange credit '+
     'is internal merchandise consideration, not external '+
     'payment collection. Approved return values and recorded '+
     'refund settlements use their respective event dates. '+
     'Refund settlements do not represent every corrective '+
     'financial event. Merchandise net is not statutory revenue '+
     'or verified cash flow. shiftsClosed retains the legacy '+
     'opened-in-period definition; use shiftsActuallyClosedInPeriod '+
     'for closing-period reporting.'
   };

  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:30000
  });
 }

 // R8_01G_4B12_CLEARANCE_FINANCE
 @Get('clearance')
 async clearance(
  @CurrentUser() u:Principal,
  @Query('locationId') locationId:string,
  @Query('from') from:string,
  @Query('to') to:string
 ){
  const {start,end}=this.range(u,locationId,from,to);

  const [sales,attempts]=await Promise.all([
   this.db.posSale.findMany({
    where:{
     locationId,
     status:'ACCEPTED',
     soldAt:{gte:start,lt:end},
     clearanceAllocations:{some:{}}
    },
    select:{
     id:true,
     deviceId:true,
     localSaleId:true,
     shiftId:true,
     soldAt:true,
     total:true,
     tenders:{
      select:{type:true,amount:true}
     },
     clearanceAllocations:{
      select:{
       grossAmount:true,
       discountAmount:true,
       netAmount:true
      }
     }
    },
    orderBy:{soldAt:'desc'},
    take:1000
   }),
   this.db.posClearanceAttempt.findMany({
    where:{
     locationId,
     createdAt:{gte:start,lt:end}
    },
    select:{
     id:true,
     deviceId:true,
     localSaleId:true,
     shiftId:true,
     status:true,
     createdAt:true,
     updatedAt:true
    },
    orderBy:{createdAt:'desc'},
    take:1000
   })
  ]);

  const cents=(value:{toNumber:()=>number})=>
   Math.round(value.toNumber()*100);

  const money=(value:number)=>
   (value/100).toFixed(2);

  let gross=0;
  let discount=0;
  let allocationNet=0;
  let saleTotal=0;
  let cash=0;
  let card=0;
  let otherTender=0;

  const rows=sales.map(sale=>{
   const allocatedGross=sale.clearanceAllocations.reduce(
    (sum,a)=>sum+cents(a.grossAmount),0
   );

   const allocatedDiscount=sale.clearanceAllocations.reduce(
    (sum,a)=>sum+cents(a.discountAmount),0
   );

   const allocatedNet=sale.clearanceAllocations.reduce(
    (sum,a)=>sum+cents(a.netAmount),0
   );

   const recordedCash=sale.tenders
    .filter(t=>t.type==='CASH')
    .reduce((sum,t)=>sum+cents(t.amount),0);

   const recordedCard=sale.tenders
    .filter(t=>t.type==='CARD')
    .reduce((sum,t)=>sum+cents(t.amount),0);

   const recordedOther=sale.tenders
    .filter(t=>t.type!=='CASH'&&t.type!=='CARD')
    .reduce((sum,t)=>sum+cents(t.amount),0);

   const total=cents(sale.total);

   gross+=allocatedGross;
   discount+=allocatedDiscount;
   allocationNet+=allocatedNet;
   saleTotal+=total;
   cash+=recordedCash;
   card+=recordedCard;
   otherTender+=recordedOther;

   return {
    saleId:sale.id,
    deviceId:sale.deviceId,
    localSaleId:sale.localSaleId,
    shiftId:sale.shiftId,
    soldAt:sale.soldAt,
    saleTotal:money(total),
    allocatedGross:money(allocatedGross),
    allocatedDiscount:money(allocatedDiscount),
    allocatedNet:money(allocatedNet),
    cashTender:money(recordedCash),
    cardTender:money(recordedCard),
    otherTender:money(recordedOther),
    allocationMatchesSale:allocatedNet===total,
    tenderMatchesSale:
     recordedCash+recordedCard+recordedOther===total
   };
  });

  const statusCounts={
   REGISTERED:0,
   REVIEW_REQUIRED:0,
   ACCEPTED:0,
   RESOLVED_NO_SALE:0,
   OTHER:0
  };

  for(const attempt of attempts){
   const status=attempt.status as keyof typeof statusCounts;
   if(status in statusCounts)statusCounts[status]++;
   else statusCounts.OTHER++;
  }

  const unresolved=attempts.filter(a=>
   a.status==='REGISTERED'||
   a.status==='REVIEW_REQUIRED'
  );

  const noSale=attempts.filter(a=>
   a.status==='RESOLVED_NO_SALE'
  );

  return {
   locationId,
   from,
   to,
   timezone:'UTC',
   readOnly:true,
   truncated:sales.length===1000||attempts.length===1000,
   summary:{
    acceptedClearanceSales:sales.length,
    grossAllocationValue:money(gross),
    clearanceDiscount:money(discount),
    allocationNet:money(allocationNet),
    acceptedSaleTotal:money(saleTotal),
    recordedCashTender:money(cash),
    recordedCardTender:money(card),
    recordedOtherTender:money(otherTender),
    recordedTenderTotal:money(cash+card+otherTender),
    allocationDifference:money(saleTotal-allocationNet),
    tenderDifference:money(saleTotal-cash-card-otherTender),
    allocationMismatchCount:
     rows.filter(r=>!r.allocationMatchesSale).length,
    tenderMismatchCount:
     rows.filter(r=>!r.tenderMatchesSale).length,
    unresolvedAttemptCount:unresolved.length,
    resolvedNoSaleCount:noSale.length,
    attemptStatusCounts:statusCounts
   },
   sales:rows,
   unresolvedAttempts:unresolved,
   resolvedNoSaleAttempts:noSale,
   note:
    'Recorded POS tenders are not verified bank settlements '+
    'or cash deposits. No-sale resolution is an administrative '+
    'attestation, not independent proof of payment settlement. '+
    'Reports are limited to 1000 sales and 1000 attempts; '+
    'truncated results must not be treated as complete totals.'
  };
 }
 @Get('audit')
 async audit(@CurrentUser() u:Principal,@Query('locationId') locationId:string,@Query('from') from:string,@Query('to') to:string){
  const {start,end}=this.range(u,locationId,from,to);
  const cases=await this.db.paymentException.findMany({where:{locationId,createdAt:{gte:start,lt:end}},
   orderBy:[{createdAt:'asc'},{id:'asc'}],take:1000,
   select:{id:true,deviceId:true,localSaleId:true,saleId:true,status:true,reason:true,expectedAmount:true,observedAmount:true,reportedById:true,reviewedById:true,reviewNote:true,createdAt:true,updatedAt:true,resolvedAt:true,
    evidences: {
      orderBy: { createdAt: 'asc' },
      select: {
        kind: true,
        reference: true,
        note: true,
        createdById: true,
        createdAt: true
      }
}}});
  return {locationId,from,to,timezone:'UTC',truncated:cases.length===1000,rows:cases.map(c=>({...c,
   expectedAmount:c.expectedAmount?.toString()??null,observedAmount:c.observedAmount?.toString()??null,
   evidenceCount:c.evidences.length}))};
 }
}
