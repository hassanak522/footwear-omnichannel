import {runtimeSetting} from './runtime-configuration';
import {
 BadRequestException,
 Body,
 ConflictException,
 Controller,
 ForbiddenException,
 Get,
 Param,
 Post,
 Query,
 UseGuards
} from '@nestjs/common';

import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Type } from 'class-transformer';

import {
 ArrayMaxSize,
 ArrayMinSize,
 IsArray,
 IsIn,
 IsInt,
 IsOptional,
 IsObject,
 IsString,
 IsUUID,
 Max,
 MaxLength,
 Min,
 MinLength,
 ValidateNested
} from 'class-validator';

import { Db } from './db';

import {
 validateWholesalePacking,
 wholesalePackingState,
 sameWholesalePackingDispatch,
 prepareWholesalePackingDispatch,
 recordWholesalePackingDispatch,
 readInvoicePacking
} from './wholesale-packing';


import {
 CurrentUser,
 JwtAuthGuard,
 Principal,
 Roles,
 RolesGuard,
 assertLocation
} from './auth';

const MANAGERS=[
 'SUPER_ADMIN',
 'WHOLESALE_MANAGER'
];

const FINANCE=[
 'SUPER_ADMIN',
 'FINANCE_OFFICER',
 'FINANCE_MANAGER'
];

const READ_ROLES=[
 'SUPER_ADMIN',
 'WHOLESALE_MANAGER',
 'WHOLESALE_OFFICER',
 'FINANCE_OFFICER',
 'FINANCE_MANAGER'
];

function id(value:string){
 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException('Invalid identifier');
 }
 return value;
}

function amount(value:string){
 if(
  typeof value!=='string'||
  !/^\d{1,10}(\.\d{1,2})?$/.test(value)
 ){
  throw new BadRequestException('Invalid amount');
 }

 const result=new Prisma.Decimal(value);

 if(result.lte(0)){
  throw new BadRequestException(
   'Amount must be positive'
  );
 }

 return result;
}

function financeRead(user:Principal){
 if(user.roles.includes('RETAIL_CENTRAL_OPERATOR'))return false;
 return user.roles.some(role=>
  FINANCE.includes(role)
 );
}

function readScope(user:Principal,warehouseId:string){
 if(!financeRead(user)){
  assertLocation(user,warehouseId);
 }
}

async function lock(
 tx:Prisma.TransactionClient,
 key:string
){
 await tx.$executeRaw`
  SELECT pg_advisory_xact_lock(hashtext(${key}))
 `;
}

async function audit(
 tx:Prisma.TransactionClient,
 actor:Principal,
 action:string,
 entityType:string,
 entityId:string,
 after:Prisma.InputJsonObject
){
 await tx.auditLog.create({
  data:{
   actorId:actor.id,
   action,
   entityType,
   entityId,
   after
  }
 });
}

function available(b:{
 onHand:number;
 reservedOnline:number;
 reservedReplenish:number;
 reservedOffline:number;
 quarantined:number;
 safetyBuffer:number;
}){
 return b.onHand-
  b.reservedOnline-
  b.reservedReplenish-
  b.reservedOffline-
  b.quarantined-
  b.safetyBuffer;
}



async function verifiedWholesalePayments(
 tx:Prisma.TransactionClient,
 invoiceId:string
){

 const rows=await tx.$queryRaw<
  Array<{amount:Prisma.Decimal}>
 >`
  SELECT COALESCE(
   SUM(v."amount"),0
  ) AS "amount"
  FROM "WholesalePaymentVerification" v
  JOIN "WholesalePayment" p
   ON p."id"=v."paymentId"
  WHERE p."invoiceId"=${invoiceId}::uuid
   AND v."decision"='VERIFIED'
 `;

 return new Prisma.Decimal(rows[0].amount);

}


type WholesaleSettlementEvidence={
 invoiceId:string;
 invoiceTotal:Prisma.Decimal;
 recordedPayments:Prisma.Decimal;
 creditNotes:Prisma.Decimal;
 netInvoiceTotal:Prisma.Decimal;
 verifiedPayments:Prisma.Decimal;
 pendingPayments:Prisma.Decimal;
 rejectedPayments:Prisma.Decimal;
 outstanding:Prisma.Decimal;
 appliedCustomerCredit:Prisma.Decimal;
 customerCreditIssued:Prisma.Decimal;
};

async function loadWholesaleSettlements(
 tx:Prisma.TransactionClient,
 invoiceIds:string[]
){

 const result=new Map<
  string,WholesaleSettlementEvidence
 >();

 if(!invoiceIds.length)return result;

 const uniqueIds=[...new Set(invoiceIds)];

 for(let offset=0;offset<uniqueIds.length;offset+=1000){

  const batch=uniqueIds.slice(offset,offset+1000);

  const rows=await tx.$queryRaw<
   WholesaleSettlementEvidence[]
  >`
   SELECT
    "invoiceId",
    "invoiceTotal",
    "recordedPayments",
    "creditNotes",
    "netInvoiceTotal",
    "verifiedPayments",
    "pendingPayments",
    "rejectedPayments",
    "outstanding",
    "appliedCustomerCredit",
    "customerCreditIssued"
   FROM "WholesaleInvoiceSettlementSummary"
   WHERE "invoiceId"::text IN (
    ${Prisma.join(batch)}
   )
  `;

  for(const row of rows){

   if(result.has(row.invoiceId)){
    throw new ConflictException(
     'Duplicate invoice settlement evidence'
    );
   }

   if(
    row.verifiedPayments.lt(0)||
    row.pendingPayments.lt(0)||
    row.rejectedPayments.lt(0)||
    row.outstanding.lt(0)||
    row.creditNotes.lt(0)||
    row.netInvoiceTotal.lt(0)||
    !row.netInvoiceTotal.eq(
     row.invoiceTotal.minus(row.creditNotes)
    )||
    !row.recordedPayments.eq(
     row.verifiedPayments
      .plus(row.pendingPayments)
      .plus(row.rejectedPayments)
    )||
    row.appliedCustomerCredit.lt(0)||
    row.customerCreditIssued.lt(0)||
    row.customerCreditIssued.gt(row.creditNotes)||
    row.pendingPayments.gt(row.outstanding)||
    !row.outstanding.eq(
     row.netInvoiceTotal
      .minus(row.verifiedPayments)
      .minus(row.appliedCustomerCredit)
      .plus(row.customerCreditIssued)
    )
   ){
    throw new ConflictException(
     'Wholesale settlement evidence is inconsistent'
    );
   }

   result.set(row.invoiceId,row);

  }

 }

 if(result.size!==uniqueIds.length){
  throw new ConflictException(
   'Missing wholesale invoice settlement evidence'
  );
 }

 return result;

}

function requireWholesaleSettlement(
 settlements:Map<string,WholesaleSettlementEvidence>,
 invoice:{
  id:string;
  total:Prisma.Decimal;
 }
){

 const evidence=settlements.get(invoice.id);

 if(
  !evidence||
  !evidence.invoiceTotal.eq(invoice.total)
 ){
  throw new ConflictException(
   'Invoice and settlement evidence do not reconcile'
  );
 }

 return evidence;

}

async function assertWholesalePeriodOpen(
 tx:Prisma.TransactionClient,
 locationId:string,
 effectiveAt:Date
){

 await tx.$executeRaw`
  LOCK TABLE "FinancePeriodLock" IN SHARE MODE
 `;

 const locked=await tx.$queryRaw<Array<{id:string}>>`
  SELECT "id"
  FROM "FinancePeriodLock"
  WHERE "locationId"=${locationId}::uuid
    AND "periodStart"<=${effectiveAt}
    AND "periodEnd">${effectiveAt}
  LIMIT 1
 `;

 if(locked.length){
  throw new ConflictException(
   'Wholesale transaction falls within a locked financial period'
  );
 }

}


type WholesalePackPolicy={
 productId:string;
 assortmentId:string;
 code:string;
 version:number;
 policy:string;
 minimumPacks:number;
 variants:string[];
 lines:Array<{
  variantId:string;
  quantity:number;
 }>;
};

function validateWholesalePacks(
 policies:WholesalePackPolicy[],
 quantities:Map<string,number>,
 confirmation:boolean
){

 for(const p of policies){

  const selected=p.variants.filter(
   variantId=>(quantities.get(variantId)??0)>0
  );

  if(!selected.length)continue;

  if(p.policy==='INDIVIDUAL_UNIT')continue;

  if(p.policy==='CUSTOM_APPROVAL'){
   throw new ConflictException(
    'Custom assortment approval is required: '+p.code
   );
  }

  if(
   ![
    'FULL_ASSORTMENT',
    'FULL_CARTON',
    'MINIMUM_BULK'
   ].includes(p.policy)
  ){
   throw new ConflictException(
    'Unsupported assortment policy: '+p.code
   );
  }

  if(
   !p.lines.length||
   !Number.isSafeInteger(p.minimumPacks)||
   p.minimumPacks<1||
   p.lines.some(l=>
    !Number.isSafeInteger(l.quantity)||
    l.quantity<1
   )
  ){
   throw new ConflictException(
    'Invalid assortment configuration: '+p.code
   );
  }

  const allowed=new Set(
   p.lines.map(l=>l.variantId)
  );

  if(selected.some(v=>!allowed.has(v))){
   throw new ConflictException(
    'Variant is outside configured assortment: '+p.code
   );
  }

  if(p.policy==='MINIMUM_BULK'){

   const minimum=p.lines.reduce(
    (sum,l)=>sum+l.quantity,0
   )*p.minimumPacks;

   const selectedTotal=selected.reduce(
    (sum,v)=>sum+(quantities.get(v)??0),0
   );

   if(confirmation&&selectedTotal<minimum){
    throw new ConflictException(
     'Minimum bulk quantity is '+minimum+
     ' for '+p.code
    );
   }

   continue;

  }

  const packs=p.lines.map(l=>
   (quantities.get(l.variantId)??0)/l.quantity
  );

  if(
   packs.some(n=>
    !Number.isSafeInteger(n)||
    n!==packs[0]
   )||
   packs[0]<(confirmation?p.minimumPacks:1)
  ){
   throw new ConflictException(
    'Complete assortment or carton required: '+p.code
   );
  }

 }

}

async function snapshotWholesalePacks(
 tx:Prisma.TransactionClient,
 orderId:string,
 actorId:string,
 lines:Array<{
  variantId:string;
  quantity:number;
 }>
){

 const variants=await tx.productVariant.findMany({
  where:{
   id:{in:lines.map(l=>l.variantId)}
  },
  select:{
   id:true,
   productId:true
  }
 });

 if(variants.length!==lines.length){
  throw new ConflictException(
   'Order variant evidence is incomplete'
  );
 }

 const productIds=[
  ...new Set(variants.map(v=>v.productId))
 ];

 const assortments=await tx.enterpriseAssortment.findMany({
  where:{
   productId:{in:productIds},
   active:true
  },
  include:{lines:true}
 });

 const explicitPacking=await validateWholesalePacking(
  tx,orderId,lines
 );

 const policies:WholesalePackPolicy[]=[];

 for(const productId of productIds){

  const active=assortments.filter(a=>
   a.productId===productId&&
   (
    !explicitPacking||
    !['FULL_CARTON','FULL_ASSORTMENT','INDIVIDUAL_UNIT']
     .includes(a.policy)
   )
  );

  if(active.length>1){
   throw new ConflictException(
    'Multiple active assortments require configuration resolution'
   );
  }

  if(!active.length)continue;

  const a=active[0];

  const productVariants=variants.filter(
   v=>v.productId===productId
  ).map(v=>v.id);

  const validMembers=await tx.productVariant.count({
   where:{
    id:{in:a.lines.map(l=>l.variantId)},
    productId
   }
  });

  if(validMembers!==a.lines.length){
   throw new ConflictException(
    'Assortment contains invalid product variants'
   );
  }

  policies.push({
   productId,
   assortmentId:a.id,
   code:a.code,
   version:a.version,
   policy:a.policy,
   minimumPacks:a.minimumPacks,
   variants:productVariants,
   lines:a.lines.map(l=>({
    variantId:l.variantId,
    quantity:l.quantity
   }))
  });

 }

 validateWholesalePacks(
  policies,
  new Map(lines.map(l=>[
   l.variantId,l.quantity
  ])),
  true
 );

 await tx.$executeRaw`
  INSERT INTO "WholesaleAssortmentSnapshot"(
   "orderId",
   "policies",
   "createdById"
  )
  VALUES(
   ${orderId}::uuid,
   ${JSON.stringify(policies)}::jsonb,
   ${actorId}::uuid
  )
 `;

}

async function assertWholesaleDispatchPacks(
 tx:Prisma.TransactionClient,
 orderId:string,
 quantities:Map<string,number>
){

 const rows=await tx.$queryRaw<
  Array<{policies:WholesalePackPolicy[]}>
 >`
  SELECT "policies"
  FROM "WholesaleAssortmentSnapshot"
  WHERE "orderId"=${orderId}::uuid
 `;

 if(rows.length!==1){
  throw new ConflictException(
   'Order requires an assortment snapshot before dispatch'
  );
 }

 validateWholesalePacks(
  rows[0].policies,
  quantities,
  false
 );

}

class ConfirmDto {
 @IsIn(['IMMEDIATE','CREDIT'])
 paymentTerms!:'IMMEDIATE'|'CREDIT';
}

class DispatchLineDto {
 @IsUUID()
 orderLineId!:string;

 @IsInt() @Min(1) @Max(100000)
 quantity!:number;
}

class DispatchDto {
 @IsUUID()
 requestId!:string;

 @IsArray()
 @ArrayMinSize(1)
 @ArrayMaxSize(500)
 @ValidateNested({each:true})
 @Type(()=>DispatchLineDto)
 lines!:DispatchLineDto[];

 @IsOptional()
 @IsIn(['CASH','BANK_TRANSFER','CARD'])
 paymentMethod?:string;

 @IsOptional()
 @IsString() @MaxLength(160)
 paymentReference?:string;

 @IsOptional()
 @IsObject()
 packingSelection?:Record<string,unknown>;
}

class PaymentDto {
 @IsUUID()
 requestId!:string;

 @IsString()
 amount!:string;

 @IsIn(['CASH','BANK_TRANSFER','CARD','CHEQUE'])
 method!:string;

 @IsString() @MinLength(3) @MaxLength(160)
 reference!:string;
}

class CancelDto {
 @IsString() @MinLength(5) @MaxLength(500)
 reason!:string;
}

@Controller('wholesale/execution')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles(...MANAGERS)
export class WholesaleExecutionController {

 constructor(private readonly db:Db){}

 private assertExecutionEnabled():void{

  if(
   runtimeSetting('R12_WHOLESALE_CHANNEL_EXECUTION_ENABLED')
   !=='true'
  ){
   throw new ConflictException(
    'Wholesale channel execution is not enabled'
   );
  }
 }

 private async changeChannel(
  tx:Prisma.TransactionClient,
  user:Principal,
  locationId:string,
  variantId:string,
  allocatedDelta:number,
  reservedDelta:number,
  type:'RESERVATION'|'DISPATCH'|'RELEASE',
  referenceId:string,
  requestKey:string,
  reason:string
 ){

  const physical=
   await tx.$queryRaw<Array<{id:string}>>`
    SELECT "id"
    FROM "StockBalance"
    WHERE "locationId"=${locationId}::uuid
    AND "variantId"=${variantId}::uuid
    FOR UPDATE
   `;

  if(physical.length!==1){
   throw new ConflictException(
    'Physical stock balance missing'
   );
  }

  const balance=
   await tx.stockBalance.findUniqueOrThrow({
    where:{id:physical[0].id}
   });

  const channel=
   await tx.enterpriseChannelStock.findUnique({
    where:{
     locationId_variantId_channel:{
      locationId,
      variantId,
      channel:'WHOLESALE'
     }
    }
   });

  if(!channel){
   throw new ConflictException(
    'Wholesale inventory has not been allocated'
   );
  }

  const nonTrade=
   await tx.enterpriseChannelStock.findUnique({
    where:{
     locationId_variantId_channel:{
      locationId,
      variantId,
      channel:'NON_TRADE'
     }
    }
   });

  if(
   available(balance)<
   channel.allocated+(nonTrade?.allocated??0)
  ){
   throw new ConflictException(
    'Physical and channel inventory require reconciliation'
   );
  }

  const nextAllocated=
   channel.allocated+allocatedDelta;

  const nextReserved=
   channel.reserved+reservedDelta;

  if(
   !Number.isSafeInteger(nextAllocated)||
   !Number.isSafeInteger(nextReserved)||
   nextAllocated<0||
   nextReserved<0||
   nextReserved>nextAllocated
  ){
   throw new ConflictException(
    'Insufficient wholesale stock or reservation'
   );
  }

  const changed=
   await tx.enterpriseChannelStock.updateMany({
    where:{
     id:channel.id,
     version:channel.version
    },
    data:{
     allocated:nextAllocated,
     reserved:nextReserved,
     version:{increment:1}
    }
   });

  if(changed.count!==1){
   throw new ConflictException(
    'Wholesale stock changed; retry request'
   );
  }

  await tx.enterpriseChannelMovement.create({
   data:{
    locationId,
    variantId,
    channel:'WHOLESALE',
    type,
    allocatedDelta,
    reservedDelta,
    referenceType:'WHOLESALE_ORDER',
    referenceId,
    idempotencyKey:requestKey,
    reason,
    actorId:user.id
   }
  });
 }
 private async transact<T>(
  work:(tx:Prisma.TransactionClient)=>Promise<T>
 ):Promise<T>{

  for(let attempt=0;attempt<4;attempt++){

   try{
    return await this.db.$transaction(work,{
     isolationLevel:
      Prisma.TransactionIsolationLevel.Serializable,
     timeout:60000
    });
   }catch(error){

    if(
     error instanceof Prisma.PrismaClientKnownRequestError&&
     error.code==='P2034'
    ){
     if(attempt===3){
      throw new ConflictException(
       'Transaction busy; retry the same request'
      );
     }

     await new Promise<void>(resolve=>
      setTimeout(resolve,100*(attempt+1))
     );

     continue;
    }

    throw error;
   }
  }

  throw new ConflictException(
   'Transaction could not complete'
  );
 }

 private async exposure(
  tx:Prisma.TransactionClient,
  customerId:string
 ){

  const invoices=await tx.wholesaleInvoice.findMany({
   where:{customerId},
   select:{
    id:true,
    total:true,
    dueAt:true
   },
   take:10001
  });

  const orders=await tx.wholesaleOrder.findMany({
   where:{
    customerId,
    paymentTerms:'CREDIT',
    status:{
     in:['CONFIRMED','PARTIALLY_DISPATCHED']
    }
   },
   include:{
    lines:{
     include:{allocation:true}
    }
   },
   take:10001
  });

  if(invoices.length>10000||orders.length>10000){
   throw new ConflictException(
    'Customer exposure requires reconciliation'
   );
  }

  let outstanding=new Prisma.Decimal(0);
  let committed=new Prisma.Decimal(0);
  let overdue=new Prisma.Decimal(0);

  const now=Date.now();

  const settlements=await loadWholesaleSettlements(
   tx,invoices.map(invoice=>invoice.id)
  );

  for(const invoice of invoices){

   const settlement=requireWholesaleSettlement(
    settlements,invoice
   );

   const due=settlement.outstanding;

   if(due.lt(0)){
    throw new ConflictException(
     'Invoice payment integrity exception'
    );
   }

   outstanding=outstanding.plus(due);

   if(invoice.dueAt.getTime()<now){
    overdue=overdue.plus(due);
   }
  }

  for(const order of orders){

   for(const line of order.lines){

    const a=line.allocation;

    if(!a){
     throw new ConflictException(
      'Missing wholesale allocation'
     );
    }

    const remaining=
     a.reservedQty-
     a.dispatchedQty-
     a.releasedQty;

    if(remaining<0){
     throw new ConflictException(
      'Invalid wholesale allocation'
     );
    }

    committed=committed.plus(
     line.unitPrice.mul(remaining)
    );
   }
  }

  return {
   outstanding,
   committed,
   overdue,
   total:outstanding.plus(committed)
  };
 }

 @Post('orders/:id/confirm')
 async confirm(
  @Param('id') orderId:string,
  @Body() dto:ConfirmDto,
  @CurrentUser() user:Principal
 ){
   // R12_CHANNEL_EXECUTION_V2
  this.assertExecutionEnabled();


  id(orderId);

  return this.transact(async tx=>{

   await lock(tx,'wholesale-order:'+orderId);

   const order=await tx.wholesaleOrder.findUnique({
    where:{id:orderId},
    include:{
     customer:true,
     warehouse:true,
     lines:true
    }
   });

   if(!order){
    throw new BadRequestException('Order not found');
   }

   assertLocation(user,order.warehouseId);

   if(order.status==='CONFIRMED'){
    if(order.paymentTerms!==dto.paymentTerms){
     throw new ConflictException(
      'Order already confirmed with different terms'
     );
    }
    return order;
   }

   if(!['DRAFT','QUOTATION'].includes(order.status)){
    throw new ConflictException(
     'Order cannot be confirmed'
    );
   }

   if(
    order.validUntil&&
    order.validUntil.getTime()<=Date.now()
   ){
    throw new ConflictException(
     'Quotation has expired'
    );
   }

   if(
    !order.customer.active||
    !order.warehouse.active||
    order.warehouse.type!=='WAREHOUSE'
   ){
    throw new ConflictException(
     'Inactive customer or warehouse'
    );
   }

   await lock(
    tx,'wholesale-customer:'+order.customerId
   );

   const customer=
    await tx.wholesaleCustomer.findUniqueOrThrow({
     where:{id:order.customerId}
    });

   if(!customer.active||customer.creditHold){
    throw new ConflictException(
     'Customer is inactive or subject to credit hold'
    );
   }

   if(dto.paymentTerms==='CREDIT'){

    const exposure=await this.exposure(
     tx,customer.id
    );

    if(
     customer.creditDays<=0||
     exposure.overdue.gt(0)||
     exposure.total.plus(order.total)
      .gt(customer.creditLimit)
    ){
     throw new ConflictException(
      'Credit terms, overdue balance or credit limit prevents confirmation'
     );
    }
   }

   const lines=[...order.lines].sort(
    (a,b)=>a.variantId.localeCompare(b.variantId)
   );

   if(!lines.length){
    throw new ConflictException('Order has no lines');
   }

   await snapshotWholesalePacks(
    tx,orderId,user.id,lines
   );

   for(const line of lines){

    await lock(
     tx,order.warehouseId+':'+line.variantId
    );

    const variant=
     await tx.productVariant.findUniqueOrThrow({
      where:{id:line.variantId},
      include:{product:true}
     });

    if(!variant.active||!variant.product.active){
     throw new ConflictException(
      'Inactive footwear variant: '+line.sku
     );
    }

    if(
     !['FOOTWEAR','ACCESSORY'].includes(
      variant.product.enterpriseItemClass
     )
    ){
     throw new ConflictException(
      'Non-trade product cannot be sold'
     );
    }

    await this.changeChannel(
     tx,
     user,
     order.warehouseId,
     line.variantId,
     0,
     line.quantity,
     'RESERVATION',
     orderId,
     'wholesale-reserve:'+orderId+':'+line.id,
     'Wholesale order confirmation'
    );

    await tx.wholesaleAllocation.create({
     data:{
      orderId,
      orderLineId:line.id,
      reservedQty:line.quantity
     }
    });
   }

   const updated=await tx.wholesaleOrder.update({
    where:{id:orderId},
    data:{
     status:'CONFIRMED',
     confirmedAt:new Date(),
     confirmedById:user.id,
     paymentTerms:dto.paymentTerms,
     committedCreditDays:
      dto.paymentTerms==='CREDIT'
       ?customer.creditDays:0
    },
    include:{
     lines:true,
     allocations:true
    }
   });

   await audit(
    tx,user,'WHOLESALE_ORDER_CONFIRMED',
    'WholesaleOrder',orderId,{
     paymentTerms:dto.paymentTerms,
     total:order.total.toFixed(2),
     reserved:true
    }
   );

   return updated;
  });
 }

 @Post('orders/:id/dispatch')
 async dispatch(
  @Param('id') orderId:string,
  @Body() dto:DispatchDto,
  @CurrentUser() user:Principal
 ){
   // R12_CHANNEL_EXECUTION_V2
  this.assertExecutionEnabled();


  id(orderId);

  if(
   new Set(dto.lines.map(l=>l.orderLineId)).size
    !==dto.lines.length
  ){
   throw new BadRequestException(
    'Duplicate dispatch lines'
   );
  }

  return this.transact(async tx=>{

   await lock(tx,'wholesale-order:'+orderId);

   const order=await tx.wholesaleOrder.findUnique({
    where:{id:orderId},
    include:{
     warehouse:true,
     customer:true,
     lines:{
      include:{allocation:true}
     }
    }
   });

   if(!order){
    throw new BadRequestException('Order not found');
   }

   assertLocation(user,order.warehouseId);

   const existing=
    await tx.wholesaleInvoice.findUnique({
     where:{requestId:dto.requestId},
     include:{lines:true,payments:true}
    });

   if(existing){

    const sameLines=
     existing.orderId===orderId&&
     existing.createdById===user.id&&
     existing.lines.length===dto.lines.length&&
     dto.lines.every(input=>
      existing.lines.some(line=>
       line.orderLineId===input.orderLineId&&
       line.quantity===input.quantity
      )
     );

    const immediatePayment=
     existing.payments.find(
      payment=>payment.requestId===dto.requestId
     );

    const samePayment=
     order.paymentTerms==='IMMEDIATE'
      ?!!immediatePayment&&
       immediatePayment.method===dto.paymentMethod&&
       immediatePayment.reference===
        dto.paymentReference?.trim()
      :!dto.paymentMethod&&!dto.paymentReference;

    if(!sameLines||!samePayment||
       !(await sameWholesalePackingDispatch(
        tx,orderId,existing.id,dto.packingSelection
       ))){
     throw new ConflictException(
      'Dispatch request ID already used'
     );
    }

    return existing;
   }

   if(
    !['CONFIRMED','PARTIALLY_DISPATCHED']
     .includes(order.status)
   ){
    throw new ConflictException(
     'Order is not dispatchable'
    );
   }

   if(
    !order.warehouse.active||
    order.warehouse.type!=='WAREHOUSE'||
    !order.customer.active
   ){
    throw new ConflictException(
     'Inactive customer or warehouse'
    );
   }

   await lock(
    tx,'wholesale-customer:'+order.customerId
   );

   // R12: revalidate customer eligibility at dispatch.

   const currentCustomer=
    await tx.wholesaleCustomer.findUniqueOrThrow({
     where:{id:order.customerId}
    });

   if(
    !currentCustomer.active||
    currentCustomer.creditHold
   ){
    throw new ConflictException(
     'Customer is inactive or subject to credit hold'
    );
   }

   if(order.paymentTerms==='CREDIT'){

    const currentExposure=
     await this.exposure(
      tx,currentCustomer.id
     );

    if(
     currentCustomer.creditDays<=0||
     currentExposure.overdue.gt(0)||
     currentExposure.total.gt(
      currentCustomer.creditLimit
     )
    ){
     throw new ConflictException(
      'Customer credit exposure prevents dispatch'
     );
    }
   }


   if(order.paymentTerms==='IMMEDIATE'){

    if(
     !dto.paymentMethod||
     !dto.paymentReference||
     dto.paymentReference.trim().length<3
    ){
     throw new BadRequestException(
      'Immediate dispatch requires payment evidence'
     );
    }

   }else if(dto.paymentMethod||dto.paymentReference){

    throw new BadRequestException(
     'Record credit invoice payments separately'
    );
   }

   const selected=dto.lines.map(input=>{

    const line=order.lines.find(
     row=>row.id===input.orderLineId
    );

    if(!line?.allocation){
     throw new ConflictException(
      'Dispatch line is not allocated'
     );
    }

    return {
     line,
     allocation:line.allocation,
     quantity:input.quantity
    };

   }).sort(
    (a,b)=>a.line.variantId.localeCompare(
     b.line.variantId
    )
   );

   await assertWholesaleDispatchPacks(
    tx,
    orderId,
    new Map(selected.map(row=>[
     row.line.variantId,row.quantity
    ]))
   );

   const dispatchPacking=await prepareWholesalePackingDispatch(
    tx,orderId,dto.packingSelection,
    order.lines,
    new Map(selected.map(row=>[
     row.line.variantId,row.quantity
    ]))
   );

   const invoiceId=randomUUID();

   let total=new Prisma.Decimal(0);

   const invoiceLines:
    Prisma.WholesaleInvoiceLineCreateWithoutInvoiceInput[]=[];

   for(const row of selected){

    const {line,allocation,quantity}=row;

    const remaining=
     allocation.reservedQty-
     allocation.dispatchedQty-
     allocation.releasedQty;

    if(quantity>remaining){
     throw new ConflictException(
      'Dispatch exceeds reserved quantity: '+line.sku
     );
    }

    await lock(
     tx,order.warehouseId+':'+line.variantId
    );

    const balance=
     await tx.stockBalance.findUniqueOrThrow({
      where:{
       locationId_variantId:{
        locationId:order.warehouseId,
        variantId:line.variantId
       }
      }
     });

    if(
     balance.onHand<quantity||
     available(balance)<0
    ){
     throw new ConflictException(
      'Physical stock integrity exception'
     );
    }

    const variant=
     await tx.productVariant.findUniqueOrThrow({
      where:{id:line.variantId},
      include:{product:true}
     });

    if(
     !variant.active||
     !variant.product.active||
     !['FOOTWEAR','ACCESSORY'].includes(
      variant.product.enterpriseItemClass
     )
    ){
     throw new ConflictException(
      'Active trade product required for dispatch'
     );
    }

    await this.changeChannel(
     tx,
     user,
     order.warehouseId,
     line.variantId,
     -quantity,
     -quantity,
     'DISPATCH',
     orderId,
     'wholesale-channel-dispatch:'+
      dto.requestId+':'+line.id,
     'Wholesale invoice dispatch'
    );

    await tx.stockBalance.update({
     where:{id:balance.id},
     data:{
      onHand:{decrement:quantity},
      version:{increment:1}
     }
    });

    await tx.wholesaleAllocation.update({
     where:{id:allocation.id},
     data:{
      dispatchedQty:{increment:quantity}
     }
    });

    await tx.stockMovement.create({
     data:{
      locationId:order.warehouseId,
      variantId:line.variantId,
      type:'SALE',
      quantityDelta:-quantity,
      referenceType:'WHOLESALE_INVOICE',
      referenceId:invoiceId,
      idempotencyKey:
       'wholesale-dispatch:'+dto.requestId+':'+line.id,
      actorId:user.id,
      metadata:{
       channel:'WHOLESALE',
       orderId,
       orderLineId:line.id
      }
     }
    });

    const lineTotal=line.unitPrice.mul(quantity);

    total=total.plus(lineTotal);

    invoiceLines.push({
     orderLine:{connect:{id:line.id}},
     quantity,
     unitPrice:line.unitPrice,
     unitCost:variant.cost,
     lineTotal
    });
   }

   const now=new Date();

   await assertWholesalePeriodOpen(
    tx,order.warehouseId,now
   );

   const invoice=await tx.wholesaleInvoice.create({
    data:{
     id:invoiceId,
     requestId:dto.requestId,
     invoiceNumber:'WI-'+randomUUID().toUpperCase(),
     orderId,
     customerId:order.customerId,
     total,
     dueAt:new Date(
      now.getTime()+
      order.committedCreditDays*86400000
     ),
     createdById:user.id,
     lines:{create:invoiceLines}
    }
   });

   if(order.paymentTerms==='IMMEDIATE'){

    await tx.wholesalePayment.create({
     data:{
      requestId:dto.requestId,
      receiptNumber:'WR-'+randomUUID().toUpperCase(),
      invoiceId,
      amount:total,
      method:dto.paymentMethod!,
      reference:dto.paymentReference!.trim(),
      recordedById:user.id
     }
    });
   }

   const allocations=
    await tx.wholesaleAllocation.findMany({
     where:{orderId}
    });

   const remaining=allocations.reduce(
    (sum,a)=>sum+
     a.reservedQty-
     a.dispatchedQty-
     a.releasedQty,
    0
   );

   await tx.wholesaleOrder.update({
    where:{id:orderId},
    data:{
     status:remaining===0
      ?'DISPATCHED':'PARTIALLY_DISPATCHED'
    }
   });

   await recordWholesalePackingDispatch(
    tx,orderId,invoice.id,user.id,
    dispatchPacking,total
   );

   await audit(
    tx,user,'WHOLESALE_DISPATCH_POSTED',
    'WholesaleInvoice',invoice.id,{
     orderId,
     total:total.toFixed(2),
     paymentTerms:order.paymentTerms,
     remainingQuantity:remaining
    }
   );

   return tx.wholesaleInvoice.findUniqueOrThrow({
    where:{id:invoice.id},
    include:{lines:true,payments:true}
   });
  });
 }

 @Post('orders/:id/release')
 async release(
  @Param('id') orderId:string,
  @Body() dto:CancelDto,
  @CurrentUser() user:Principal
 ){
   // R12_CHANNEL_EXECUTION_V2
  this.assertExecutionEnabled();


  id(orderId);

  if(dto.reason.trim().length<5){
   throw new BadRequestException(
    'Cancellation reason required'
   );
  }

  return this.transact(async tx=>{

   await lock(tx,'wholesale-order:'+orderId);

   const order=await tx.wholesaleOrder.findUnique({
    where:{id:orderId},
    include:{
     lines:{
      include:{allocation:true}
     }
    }
   });

   if(!order){
    throw new BadRequestException('Order not found');
   }

   assertLocation(user,order.warehouseId);

   if(
    !['CONFIRMED','PARTIALLY_DISPATCHED']
     .includes(order.status)
   ){
    throw new ConflictException(
     'No releasable order reservation'
    );
   }

   await lock(
    tx,'wholesale-customer:'+order.customerId
   );

   let dispatched=0;
   let released=0;

   const lines=[...order.lines].sort(
    (a,b)=>a.variantId.localeCompare(b.variantId)
   );

   for(const line of lines){

    const a=line.allocation;

    if(!a){
     throw new ConflictException(
      'Missing allocation'
     );
    }

    dispatched+=a.dispatchedQty;

    const remaining=
     a.reservedQty-
     a.dispatchedQty-
     a.releasedQty;

    if(remaining<0){
     throw new ConflictException(
      'Allocation integrity exception'
     );
    }

    if(!remaining)continue;

    await lock(
     tx,order.warehouseId+':'+line.variantId
    );

    await this.changeChannel(
     tx,
     user,
     order.warehouseId,
     line.variantId,
     0,
     -remaining,
     'RELEASE',
     orderId,
     'wholesale-channel-release:'+
      orderId+':'+line.id,
     dto.reason.trim()
    );

    await tx.wholesaleAllocation.update({
     where:{id:a.id},
     data:{
      releasedQty:{increment:remaining}
     }
    });

    released+=remaining;
   }

   const status=dispatched>0
    ?'DISPATCHED':'CANCELLED';

   await tx.wholesaleOrder.update({
    where:{id:orderId},
    data:{status}
   });

   await audit(
    tx,user,'WHOLESALE_RESERVATION_RELEASED',
    'WholesaleOrder',orderId,{
     reason:dto.reason.trim(),
     released,
     dispatched,
     status
    }
   );

   return {orderId,status,released,dispatched};
  });
 }

 @Post('invoices/:id/payments')
 @Roles(...FINANCE)
 async payment(
  @Param('id') invoiceId:string,
  @Body() dto:PaymentDto,
  @CurrentUser() user:Principal
 ){

  id(invoiceId);

  const value=amount(dto.amount);
  const reference=dto.reference.trim();

  if(reference.length<3){
   throw new BadRequestException(
    'Payment reference required'
   );
  }

  return this.transact(async tx=>{

   const invoice=
    await tx.wholesaleInvoice.findUnique({
     where:{id:invoiceId},
     include:{order:true}
    });

   if(!invoice){
    throw new BadRequestException(
     'Invoice not found'
    );
   }

   assertLocation(user,invoice.order.warehouseId);

   await lock(
    tx,'wholesale-customer:'+invoice.customerId
   );

   const prior=
    await tx.wholesalePayment.findUnique({
     where:{requestId:dto.requestId}
    });

   if(prior){

    if(
     prior.invoiceId!==invoiceId||
     !prior.amount.eq(value)||
     prior.method!==dto.method||
     prior.reference!==reference||
     prior.recordedById!==user.id
    ){
     throw new ConflictException(
      'Payment request ID already used'
     );
    }

    return prior;
   }

   const paid=await tx.$queryRaw<
    Array<{amount:Prisma.Decimal}>
   >`
    SELECT COALESCE(SUM(p."amount"),0) AS "amount"
    FROM "WholesalePayment" p
    LEFT JOIN "WholesalePaymentVerification" v
     ON v."paymentId"=p."id"
    WHERE p."invoiceId"=${invoiceId}::uuid
     AND (
      v."id" IS NULL
      OR v."decision"='VERIFIED'
     )
   `;

   const settlements=await loadWholesaleSettlements(
    tx,[invoiceId]
   );

   const settlement=requireWholesaleSettlement(
    settlements,invoice
   );

   const outstanding=settlement.outstanding.minus(
    settlement.pendingPayments
   );

   if(
    outstanding.lt(0)||
    !paid[0].amount.eq(
     settlement.verifiedPayments.plus(
      settlement.pendingPayments
     )
    )
   ){
    throw new ConflictException(
     'Credit-adjusted payment evidence mismatch'
    );
   }

   await assertWholesalePeriodOpen(
    tx,invoice.order.warehouseId,new Date()
   );

   if(value.gt(outstanding)){
    throw new ConflictException(
     'Payment exceeds invoice outstanding balance'
    );
   }

   const payment=await tx.wholesalePayment.create({
    data:{
     requestId:dto.requestId,
     receiptNumber:'WR-'+randomUUID().toUpperCase(),
     invoiceId,
     amount:value,
     method:dto.method,
     reference,
     recordedById:user.id
    }
   });

   await audit(
    tx,user,'WHOLESALE_PAYMENT_RECORDED',
    'WholesalePayment',payment.id,{
     invoiceId,
     amount:value.toFixed(2),
     method:dto.method,
     reference,
     externallyVerified:false
    }
   );

   return payment;
  });
 }

 @Get('daily-receivables')
 @Roles('FINANCE_OFFICER')
 async dailyReceivables(@CurrentUser() user:Principal){
  if(!user.roles.includes('RETAIL_CENTRAL_OPERATOR')||user.locations.length!==1){
   throw new ForbiddenException('Assigned central operator required');
  }
  const warehouseId=user.locations[0];
  return this.transact(async tx=>{
   const warehouse=await tx.location.findFirst({
    where:{id:warehouseId,active:true,type:'WAREHOUSE'},select:{id:true}
   });
   if(!warehouse)throw new ForbiddenException('Active warehouse required');
   const rows=await tx.wholesaleInvoice.findMany({
    where:{order:{warehouseId}},select:{id:true,total:true,dueAt:true}
   });
   const settlements=await loadWholesaleSettlements(tx,rows.map(row=>row.id));
   let outstanding=new Prisma.Decimal(0);
   let pendingPayments=new Prisma.Decimal(0);
   let overdue=0;
   const now=Date.now();
   for(const invoice of rows){
    const entry=requireWholesaleSettlement(settlements,invoice);
    outstanding=outstanding.plus(entry.outstanding);
    pendingPayments=pendingPayments.plus(entry.pendingPayments);
    if(entry.outstanding.gt(0)&&invoice.dueAt.getTime()<now)overdue++;
   }
   return {outstanding:outstanding.toFixed(2),pendingPayments:pendingPayments.toFixed(2),overdue};
  });
 }

 @Get('invoices')
 @Roles(...READ_ROLES)
 async invoices(
  @CurrentUser() user:Principal,
  @Query('customerId') customerId?:string
 ){

  if(customerId)id(customerId);

  return this.transact(async tx=>{

   const rows=await tx.wholesaleInvoice.findMany({
    where:{
     ...(customerId?{customerId}:{}),
     order:{
      warehouseId:financeRead(user)
       ?undefined:{in:user.locations}
     }
    },
    include:{
     order:{
      select:{
       orderNumber:true,
       warehouseId:true,
       customerName:true,
       customerAddress:true,
       customerTaxNo:true
      }
     },
     lines:{include:{orderLine:true}},
     payments:true
    },
    orderBy:{createdAt:'desc'},
    take:501
   });

   if(rows.length>500){
    throw new BadRequestException(
     'Select a customer to narrow the invoice register'
    );
   }

   const settlements=await loadWholesaleSettlements(
    tx,rows.map(invoice=>invoice.id)
   );

   return rows.map(invoice=>{

    const settlement=requireWholesaleSettlement(
     settlements,invoice
    );

    const paid=settlement.verifiedPayments;
    const outstanding=settlement.outstanding;

    return {
     ...invoice,
     paid:paid.toFixed(2),
     recordedPayments:
      settlement.recordedPayments.toFixed(2),
     creditNotes:
      settlement.creditNotes.toFixed(2),
     netInvoiceTotal:
      settlement.netInvoiceTotal.toFixed(2),
     verifiedPayments:
      settlement.verifiedPayments.toFixed(2),
     appliedCustomerCredit:
      settlement.appliedCustomerCredit.toFixed(2),
     customerCreditIssued:
      settlement.customerCreditIssued.toFixed(2),
     pendingPayments:
      settlement.pendingPayments.toFixed(2),
     rejectedPayments:
      settlement.rejectedPayments.toFixed(2),
     outstanding:outstanding.toFixed(2),
     settlementBasis:'INDEPENDENTLY_VERIFIED',
     paymentStatus:outstanding.lt(0)
      ?'INTEGRITY_EXCEPTION'
      :outstanding.eq(0)
       ?'PAID'
       :invoice.dueAt.getTime()<Date.now()
        ?'OVERDUE'
        :paid.plus(settlement.appliedCustomerCredit).gt(0)
         ?'PARTIALLY_PAID'
         :'UNPAID'
    };

   });

  });

 }

 @Get('orders/:id')
 @Roles(...READ_ROLES)
 async executionOrder(
  @Param('id') orderId:string,
  @CurrentUser() user:Principal
 ){

  id(orderId);

  const order=await this.db.wholesaleOrder.findUnique({
   where:{id:orderId},
   include:{
    lines:{include:{allocation:true}},
    invoices:{
     include:{lines:true,payments:true}
    }
   }
  });

  if(!order){
   throw new BadRequestException('Order not found');
  }

  readScope(user,order.warehouseId);

  return {
   ...order,
   salePacking:await wholesalePackingState(this.db,orderId)
  };
 }

 @Get('customers/:id/exposure')
 @Roles(...FINANCE)
 async customerExposure(
  @Param('id') customerId:string
 ){

  id(customerId);

  return this.db.$transaction(async tx=>{

   const customer=
    await tx.wholesaleCustomer.findUniqueOrThrow({
     where:{id:customerId}
    });

   const exposure=await this.exposure(
    tx,customerId
   );

   const liabilities=await tx.$queryRaw<Array<{
    amount:Prisma.Decimal
   }>>`
    SELECT COALESCE(SUM("availableCredit"),0)
     AS "amount"

    FROM "WholesaleCustomerCreditRegister"

    WHERE "customerId"=${customerId}::uuid
   `;

   return {
    customerId,
    availableCustomerCredit:
     liabilities[0].amount.toFixed(2),
    businessName:customer.businessName,
    creditLimit:customer.creditLimit.toFixed(2),
    creditDays:customer.creditDays,
    outstanding:exposure.outstanding.toFixed(2),
    committed:exposure.committed.toFixed(2),
    overdue:exposure.overdue.toFixed(2),
    totalExposure:exposure.total.toFixed(2),
    remainingCredit:Prisma.Decimal.max(
     0,customer.creditLimit.minus(exposure.total)
    ).toFixed(2)
   };
  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.RepeatableRead
  });
 }

 @Get('profitability')
 @Roles(...FINANCE)
 async profitability(
  @CurrentUser() user:Principal,
  @Query('warehouseId') warehouseId:string
 ){

  id(warehouseId);
  assertLocation(user,warehouseId);

  return this.transact(async tx=>{

   const control=await tx.inventoryCostControl.findUnique({
    where:{id:'GLOBAL'}
   });

   const invoices=await tx.wholesaleInvoice.findMany({
    where:{order:{warehouseId}},
    include:{
     lines:true,
     payments:true
    },
    orderBy:{createdAt:'desc'},
    take:501
   });

   if(invoices.length>500){
    throw new BadRequestException(
     'Wholesale profitability register exceeds its current reporting limit'
    );
   }

   const invoiceIds=invoices.map(i=>i.id);

   const settlements=await loadWholesaleSettlements(
    tx,invoiceIds
   );

   const evidence=invoiceIds.length
    ?await tx.$queryRaw<Array<{
     invoiceId:string;
     invoiceLineId:string;
     quantity:number;
     recognizedRevenue:Prisma.Decimal;
     recognizedCOGS:Prisma.Decimal;
    }>>`
     SELECT
      "invoiceId",
      "invoiceLineId",
      "quantity",
      "recognizedRevenue",
      "recognizedCOGS"
     FROM "InventoryWholesaleInvoiceCostEvidence"
     WHERE "invoiceId"::text IN (
      ${Prisma.join(invoiceIds)}
     )
    `
    :[];

   const costMap=new Map(
    evidence.map(e=>[e.invoiceLineId,e])
   );

   const returnEvidence=invoiceIds.length
    ?await tx.$queryRaw<Array<{
     invoiceId:string;
     receivedReturnCount:string;
     postedCredits:Prisma.Decimal;
     restoredInventoryCost:Prisma.Decimal;
     resalableInventoryCost:Prisma.Decimal;
     quarantinedInventoryCost:Prisma.Decimal;
     unsettledReturnCount:string;
    }>>`
     SELECT
      "invoiceId",
      "receivedReturnCount"::text,
      "postedCredits",
      "restoredInventoryCost",
      "resalableInventoryCost",
      "quarantinedInventoryCost",
      "unsettledReturnCount"::text
     FROM "WholesaleInvoiceReturnSummary"
     WHERE "invoiceId"::text IN (
      ${Prisma.join(invoiceIds)}
     )
    `
    :[];

   const returnMap=new Map(
    returnEvidence.map(e=>[e.invoiceId,e])
   );

   let grossRevenue=new Prisma.Decimal(0);
   let grossCOGS=new Prisma.Decimal(0);
   let postedCredits=new Prisma.Decimal(0);
   let restoredInventoryCost=new Prisma.Decimal(0);
   let resalableInventoryCost=new Prisma.Decimal(0);
   let quarantinedInventoryCost=new Prisma.Decimal(0);
   let unsettledReturnCount=0;

   let revenue=new Prisma.Decimal(0);
   let knownCOGS=new Prisma.Decimal(0);
   let received=new Prisma.Decimal(0);
   let verifiedReceived=new Prisma.Decimal(0);
   let appliedCustomerCredit=new Prisma.Decimal(0);
   let customerCreditIssued=new Prisma.Decimal(0);
   let authoritativeOutstanding=new Prisma.Decimal(0);
   let pendingReceived=new Prisma.Decimal(0);
   let rejectedReceived=new Prisma.Decimal(0);
   let overdue=new Prisma.Decimal(0);
   let missingCostUnits=0;
   let exceptions=0;

   const rows=invoices.map(invoice=>{

    let invoiceCost=new Prisma.Decimal(0);
    let missing=0;

    for(const line of invoice.lines){

     const e=costMap.get(line.id);

     if(e){

      if(
       e.invoiceId!==invoice.id||
       e.quantity!==line.quantity||
       !e.recognizedRevenue.eq(line.lineTotal)||
       e.recognizedCOGS.lt(0)
      ){
       missing+=line.quantity;
       exceptions++;
       continue;
      }

      invoiceCost=invoiceCost.plus(e.recognizedCOGS);

     }else if(
      control?.enabled&&
      (
       !control.activatedAt||
       invoice.createdAt>=control.activatedAt
      )
     ){

      missing+=line.quantity;

     }else if(
      line.unitCost===null||
      line.unitCost.lt(0)
     ){

      missing+=line.quantity;

     }else{

      invoiceCost=invoiceCost.plus(
       line.unitCost.mul(line.quantity)
      );

     }

    }

    const settlement=requireWholesaleSettlement(
     settlements,invoice
    );

    const paid=settlement.recordedPayments;
    const outstanding=settlement.outstanding;

    verifiedReceived=verifiedReceived.plus(
     settlement.verifiedPayments
    );

    appliedCustomerCredit=appliedCustomerCredit.plus(
     settlement.appliedCustomerCredit
    );

    customerCreditIssued=customerCreditIssued.plus(
     settlement.customerCreditIssued
    );

    authoritativeOutstanding=authoritativeOutstanding.plus(
     settlement.outstanding
    );

    pendingReceived=pendingReceived.plus(
     settlement.pendingPayments
    );

    rejectedReceived=rejectedReceived.plus(
     settlement.rejectedPayments
    );

    if(outstanding.lt(0)){
     exceptions++;
    }

    const returned=returnMap.get(invoice.id);

    const restored=returned?.restoredInventoryCost
     ??new Prisma.Decimal(0);

    const resalable=returned?.resalableInventoryCost
     ??new Prisma.Decimal(0);

    const quarantined=returned?.quarantinedInventoryCost
     ??new Prisma.Decimal(0);

    const credits=settlement.creditNotes;

    const unresolved=Number(
     returned?.unsettledReturnCount??0
    );

    let returnIntegrity=true;

    if(
     restored.lt(0)||
     resalable.lt(0)||
     quarantined.lt(0)||
     !restored.eq(resalable.plus(quarantined))||
     !credits.eq(
      returned?.postedCredits??new Prisma.Decimal(0)
     )||
     !Number.isSafeInteger(unresolved)||
     unresolved<0||
     (missing===0&&restored.gt(invoiceCost))
    ){
     exceptions++;
     returnIntegrity=false;
    }

    const netRevenue=settlement.netInvoiceTotal;

    const netCost=invoiceCost.minus(restored);

    grossRevenue=grossRevenue.plus(invoice.total);
    grossCOGS=grossCOGS.plus(invoiceCost);

    postedCredits=postedCredits.plus(credits);

    restoredInventoryCost=
     restoredInventoryCost.plus(restored);

    resalableInventoryCost=
     resalableInventoryCost.plus(resalable);

    quarantinedInventoryCost=
     quarantinedInventoryCost.plus(quarantined);

    unsettledReturnCount+=unresolved;

    revenue=revenue.plus(netRevenue);
    knownCOGS=knownCOGS.plus(netCost);
    received=received.plus(paid);
    missingCostUnits+=missing;

    if(
     outstanding.gt(0)&&
     invoice.dueAt.getTime()<Date.now()
    ){
     overdue=overdue.plus(outstanding);
    }

    return {
     invoiceId:invoice.id,
     invoiceNumber:invoice.invoiceNumber,
     customerId:invoice.customerId,
     grossRevenue:invoice.total.toFixed(2),
     creditNotes:credits.toFixed(2),
     revenue:netRevenue.toFixed(2),
     grossCOGS:invoiceCost.toFixed(6),
     restoredInventoryCost:restored.toFixed(6),
     resalableInventoryCost:resalable.toFixed(6),
     quarantinedInventoryCost:quarantined.toFixed(6),
     unsettledReturnCount:unresolved,
     recordedPayments:paid.toFixed(2),
     verifiedPayments:
      settlement.verifiedPayments.toFixed(2),
     appliedCustomerCredit:
      settlement.appliedCustomerCredit.toFixed(2),
     customerCreditIssued:
      settlement.customerCreditIssued.toFixed(2),
     pendingPayments:
      settlement.pendingPayments.toFixed(2),
     rejectedPayments:
      settlement.rejectedPayments.toFixed(2),
     outstanding:outstanding.toFixed(2),
     knownCOGS:netCost.toFixed(6),
     missingCostUnits:missing,
     grossProfit:
      missing===0&&returnIntegrity&&unresolved===0
       ?netRevenue.minus(netCost).toFixed(6)
       :null,
     grossMarginPercentage:
      missing===0&&returnIntegrity&&unresolved===0&&
      netRevenue.gt(0)
       ?netRevenue.minus(netCost)
        .div(netRevenue).mul(100).toFixed(2)
       :null,
     createdAt:invoice.createdAt,
     dueAt:invoice.dueAt
    };

   });

   return {
    currency:'PKR',
    warehouseId,
    invoiceCount:rows.length,
    grossRevenue:grossRevenue.toFixed(2),
    creditNotes:postedCredits.toFixed(2),
    revenue:revenue.toFixed(2),
    grossCOGS:grossCOGS.toFixed(6),
    restoredInventoryCost:
     restoredInventoryCost.toFixed(6),
    resalableInventoryCost:
     resalableInventoryCost.toFixed(6),
    quarantinedInventoryCost:
     quarantinedInventoryCost.toFixed(6),
    unsettledReturnCount,
    knownCOGS:knownCOGS.toFixed(6),
    recordedPayments:received.toFixed(2),
    verifiedPayments:verifiedReceived.toFixed(2),
    pendingPayments:pendingReceived.toFixed(2),
    rejectedPayments:rejectedReceived.toFixed(2),
    appliedCustomerCredit:
     appliedCustomerCredit.toFixed(2),
    customerCreditIssued:
     customerCreditIssued.toFixed(2),
    outstanding:
     authoritativeOutstanding.toFixed(2),
    overdue:overdue.toFixed(2),
    grossProfit:
     missingCostUnits===0&&exceptions===0&&
     unsettledReturnCount===0
      ?revenue.minus(knownCOGS).toFixed(6)
      :null,
    grossMarginPercentage:
     missingCostUnits===0&&exceptions===0&&
     unsettledReturnCount===0&&revenue.gt(0)
      ?revenue.minus(knownCOGS)
       .div(revenue).mul(100).toFixed(2)
      :null,
    missingCostUnits,
    integrityExceptions:exceptions,
    authoritativeCostingEnabled:control?.enabled===true,
    paymentSettlementVerified:
     pendingReceived.eq(0)&&rejectedReceived.eq(0),
    settlementBasis:'INDEPENDENTLY_VERIFIED',
    financialJournalPosted:false,
    returnsAndCreditNotesIncluded:true,
    quarantineImpairmentIncluded:false,
    unresolvedReturnsBlockGrossProfit:true,
    allRecordedPaymentsVerified:
     pendingReceived.eq(0)&&rejectedReceived.eq(0),
    rows
   };

  });

 }

 @Get('payment-verifications')
 @Roles(...FINANCE)
 async paymentVerifications(
  @CurrentUser() user:Principal,
  @Query('warehouseId') warehouseId:string
 ){

  id(warehouseId);
  assertLocation(user,warehouseId);

  return this.db.$queryRaw`
   SELECT *
   FROM "WholesalePaymentSettlementRegister"
   WHERE "warehouseId"=${warehouseId}::uuid
   ORDER BY
    CASE WHEN "verificationStatus"='PENDING'
     THEN 0 ELSE 1 END,
    "createdAt" DESC
   LIMIT 1000
  `;

 }

 @Post('payments/:id/verification')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async verifyWholesalePayment(
  @Param('id') paymentId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id(paymentId);

  const requestId=String(body?.requestId??'');
  id(requestId);

  const decision=String(body?.decision??'');
  const settlementReference=
   String(body?.settlementReference??'').trim();

  const documentReference=
   String(body?.documentReference??'').trim();

  const reason=
   String(body?.reason??'').trim();

  if(
   !['VERIFIED','REJECTED'].includes(decision)||
   settlementReference.length<3||
   settlementReference.length>200||
   documentReference.length<3||
   documentReference.length>200||
   reason.length<10||
   reason.length>500
  ){
   throw new BadRequestException(
    'Valid verification decision and supporting evidence required'
   );
  }

  return this.transact(async tx=>{

   const payment=await tx.wholesalePayment.findUnique({
    where:{id:paymentId},
    include:{
     invoice:{include:{order:true}}
    }
   });

   if(!payment){
    throw new BadRequestException(
     'Wholesale payment not found'
    );
   }

   const warehouseId=payment.invoice.order.warehouseId;

   assertLocation(user,warehouseId);

   await lock(
    tx,
    'wholesale-customer:'+payment.invoice.customerId
   );

   if(payment.recordedById===user.id){
    throw new ConflictException(
     'Payment recorder cannot verify their own payment'
    );
   }

   const prior=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesalePaymentVerification"
    WHERE "requestId"=${requestId}::uuid
       OR "paymentId"=${paymentId}::uuid
   `;

   if(prior.length){

    const p=prior[0];

    if(
     prior.length!==1||
     p.requestId!==requestId||
     p.paymentId!==paymentId||
     p.decision!==decision||
     p.decidedById!==user.id||
     p.settlementReference!==settlementReference||
     p.documentReference!==documentReference||
     p.reason!==reason
    ){
     throw new ConflictException(
      'Payment already has an independent decision'
     );
    }

    return p;

   }

   await assertWholesalePeriodOpen(
    tx,warehouseId,new Date()
   );

   const rows=await tx.$queryRaw<any[]>`
    INSERT INTO "WholesalePaymentVerification"(
     "paymentId",
     "requestId",
     "decision",
     "amount",
     "settlementReference",
     "documentReference",
     "reason",
     "decidedById"
    )
    VALUES(
     ${paymentId}::uuid,
     ${requestId}::uuid,
     ${decision},
     ${payment.amount},
     ${settlementReference},
     ${documentReference},
     ${reason},
     ${user.id}::uuid
    )
    RETURNING *
   `;

   await audit(
    tx,user,'WHOLESALE_PAYMENT_'+decision,
    'WholesalePayment',paymentId,{
     verificationId:rows[0].id,
     amount:payment.amount.toFixed(2),
     settlementReference,
     documentReference,
     reason
    }
   );

   return rows[0];

  });

 }

 @Get('settlement-summary')
 @Roles(...FINANCE)
 async settlementSummary(
  @CurrentUser() user:Principal,
  @Query('warehouseId') warehouseId:string
 ){

  id(warehouseId);
  assertLocation(user,warehouseId);

  return this.db.$queryRaw`
   SELECT *
   FROM "WholesaleInvoiceSettlementSummary"
   WHERE "warehouseId"=${warehouseId}::uuid
   ORDER BY "dueAt" ASC
   LIMIT 1000
  `;

 }

 @Get('invoices/:id/dispatch-document')
 @Roles(...READ_ROLES)
 async dispatchDocument(
  @Param('id') invoiceId:string,
  @CurrentUser() user:Principal
 ){

  id(invoiceId);

  const invoice=await this.db.wholesaleInvoice.findUnique({
   where:{id:invoiceId},
   include:{order:true}
  });

  if(!invoice){
   throw new BadRequestException(
    'Invoice not found'
   );
  }

  readScope(user,invoice.order.warehouseId);

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "WholesaleDispatchDocument"
   WHERE "invoiceId"=${invoiceId}::uuid
  `;

  return rows[0]??null;

 }

 @Post('invoices/:id/dispatch-document')
 @Roles(...MANAGERS)
 async createDispatchDocument(
  @Param('id') invoiceId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  this.assertExecutionEnabled();

  id(invoiceId);

  const transportMode=String(
   body?.transportMode??''
  );

  const carrierName=String(
   body?.carrierName??''
  ).trim();

  const vehicleNumber=String(
   body?.vehicleNumber??''
  ).trim();

  const biltyReference=String(
   body?.biltyReference??''
  ).trim();

  const recipientName=String(
   body?.recipientName??''
  ).trim();

  const deliveryAddress=String(
   body?.deliveryAddress??''
  ).trim();

  if(
   ![
    'SELF_COLLECTION',
    'OWN_VEHICLE',
    'THIRD_PARTY'
   ].includes(transportMode)||
   recipientName.length<3||
   recipientName.length>200||
   deliveryAddress.length<5||
   deliveryAddress.length>500||
   carrierName.length>200||
   vehicleNumber.length>100||
   biltyReference.length>160||
   (
    transportMode==='THIRD_PARTY'&&
    (
     carrierName.length<3||
     biltyReference.length<3
    )
   )||
   (
    transportMode!=='SELF_COLLECTION'&&
    vehicleNumber.length<3
   )
  ){
   throw new BadRequestException(
    'Valid recipient and transport evidence required'
   );
  }

  return this.transact(async tx=>{

   await lock(
    tx,'wholesale-document:'+invoiceId
   );

   const invoice=await tx.wholesaleInvoice.findUnique({
    where:{id:invoiceId},
    include:{
     order:true,
     lines:{
      include:{orderLine:true}
     }
    }
   });

   if(!invoice){
    throw new BadRequestException(
     'Invoice not found'
    );
   }

   assertLocation(user,invoice.order.warehouseId);

   const prior=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleDispatchDocument"
    WHERE "invoiceId"=${invoiceId}::uuid
   `;

   if(prior.length){

    const p=prior[0];

    if(
     p.transportMode!==transportMode||
     p.carrierName!==carrierName||
     p.vehicleNumber!==vehicleNumber||
     p.biltyReference!==biltyReference||
     p.recipientName!==recipientName||
     p.deliveryAddress!==deliveryAddress
    ){
     throw new ConflictException(
      'Dispatch document already issued'
     );
    }

    return p;

   }

   const snapshot={
    invoiceId:invoice.id,
    invoiceNumber:invoice.invoiceNumber,
    invoiceDate:invoice.createdAt.toISOString(),
    orderNumber:invoice.order.orderNumber,
    customerName:invoice.order.customerName,
    customerAddress:invoice.order.customerAddress,
    customerTaxNo:invoice.order.customerTaxNo,
    warehouseId:invoice.order.warehouseId,
    total:invoice.total.toFixed(2),
    paymentTerms:invoice.order.paymentTerms,
    packing:await readInvoicePacking(tx,invoice.orderId,invoice.id),
    lines:invoice.lines.map(l=>({
     sku:l.orderLine.sku,
     productName:l.orderLine.productName,
     color:l.orderLine.color,
     size:l.orderLine.size,
     quantity:l.quantity,
     unitPrice:l.unitPrice.toFixed(2),
     lineTotal:l.lineTotal.toFixed(2)
    }))
   };

   const challan='DC-'+invoice.invoiceNumber;
   const gatePass='GP-'+invoice.invoiceNumber;

   const rows=await tx.$queryRaw<any[]>`
    INSERT INTO "WholesaleDispatchDocument"(
     "invoiceId",
     "deliveryChallanNumber",
     "gatePassNumber",
     "transportMode",
     "carrierName",
     "vehicleNumber",
     "biltyReference",
     "recipientName",
     "deliveryAddress",
     "documentSnapshot",
     "createdById"
    )
    VALUES(
     ${invoiceId}::uuid,
     ${challan},
     ${gatePass},
     ${transportMode},
     ${carrierName},
     ${vehicleNumber},
     ${biltyReference},
     ${recipientName},
     ${deliveryAddress},
     ${JSON.stringify(snapshot)}::jsonb,
     ${user.id}::uuid
    )
    RETURNING *
   `;

   await audit(
    tx,user,
    'WHOLESALE_DISPATCH_DOCUMENT_ISSUED',
    'WholesaleInvoice',
    invoiceId,
    {
     deliveryChallanNumber:challan,
     gatePassNumber:gatePass,
     transportMode,
     biltyReference
    }
   );

   return rows[0];

  });

 }

 @Get('invoices/:id/return-entitlement')
 @Roles(...READ_ROLES)
 async returnEntitlement(
  @Param('id') invoiceId:string,
  @CurrentUser() user:Principal
 ){

  id(invoiceId);

  const invoice=await this.db.wholesaleInvoice.findUnique({
   where:{id:invoiceId},
   include:{order:true}
  });

  if(!invoice){
   throw new BadRequestException('Invoice not found');
  }

  readScope(user,invoice.order.warehouseId);

  return this.db.$queryRaw<any[]>`
   SELECT
    e."invoiceLineId",
    e."invoiceId",
    e."soldQuantity",
    e."originalUnitPrice",
    e."reservedReturnQuantity"::integer,
    e."approvedReturnQuantity"::integer,
    e."remainingQuantity"::integer,
    ol."sku",
    ol."productName",
    ol."size",
    ol."color"
   FROM "WholesaleReturnEntitlement" e
   JOIN "WholesaleInvoiceLine" il
    ON il."id"=e."invoiceLineId"
   JOIN "WholesaleOrderLine" ol
    ON ol."id"=il."orderLineId"
   WHERE e."invoiceId"=${invoiceId}::uuid
   ORDER BY ol."sku"
  `;

 }

 @Get('invoices/:id/returns')
 @Roles(...READ_ROLES)
 async invoiceReturns(
  @Param('id') invoiceId:string,
  @CurrentUser() user:Principal
 ){

  id(invoiceId);

  const invoice=await this.db.wholesaleInvoice.findUnique({
   where:{id:invoiceId},
   include:{order:true}
  });

  if(!invoice){
   throw new BadRequestException('Invoice not found');
  }

  readScope(user,invoice.order.warehouseId);

  return this.db.$queryRaw<any[]>`
   SELECT
    r.*,
    r."requestedQuantity"::text AS "requestedQuantity"
   FROM "WholesaleReturnRegister" r
   WHERE r."invoiceId"=${invoiceId}::uuid
   ORDER BY r."createdAt" DESC
   LIMIT 500
  `;

 }

 @Post('invoices/:id/returns')
 @Roles(...MANAGERS)
 async requestWholesaleReturn(
  @Param('id') invoiceId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  this.assertExecutionEnabled();

  id(invoiceId);

  const requestId=id(String(body?.requestId??''));

  const reason=String(body?.reason??'').trim();

  const documentReference=String(
   body?.documentReference??''
  ).trim();

  if(
   reason.length<5||
   reason.length>500||
   documentReference.length<3||
   documentReference.length>200||
   !Array.isArray(body?.lines)||
   !body.lines.length||
   body.lines.length>500
  ){
   throw new BadRequestException(
    'Valid return reason, evidence and lines required'
   );
  }

  const lines:Array<{
   invoiceLineId:string;
   quantity:number;
  }>=body.lines.map((line:any)=>{

   const invoiceLineId=id(
    String(line?.invoiceLineId??'')
   );

   const quantity=line?.quantity;

   if(
    typeof quantity!=='number'||
    !Number.isSafeInteger(quantity)||
    quantity<1||
    quantity>100000
   ){
    throw new BadRequestException(
     'Invalid return quantity'
    );
   }

   return {invoiceLineId,quantity};

  });

  lines.sort((a,b)=>
   a.invoiceLineId.localeCompare(b.invoiceLineId)
  );

  if(
   new Set(lines.map(l=>l.invoiceLineId)).size
   !==lines.length
  ){
   throw new BadRequestException(
    'Duplicate return invoice line'
   );
  }

  return this.transact(async tx=>{

   const invoice=await tx.wholesaleInvoice.findUnique({
    where:{id:invoiceId},
    include:{order:true,lines:true}
   });

   if(!invoice){
    throw new BadRequestException('Invoice not found');
   }

   assertLocation(user,invoice.order.warehouseId);

   await lock(
    tx,'wholesale-customer:'+invoice.customerId
   );

   await lock(
    tx,'wholesale-return-request:'+requestId
   );

   const prior=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleReturnRequest"
    WHERE "requestId"=${requestId}::uuid
   `;

   if(prior.length){

    const p=prior[0];

    const existing=await tx.$queryRaw<
     Array<{invoiceLineId:string;quantity:number}>
    >`
     SELECT "invoiceLineId","quantity"
     FROM "WholesaleReturnRequestLine"
     WHERE "returnId"=${p.id}::uuid
     ORDER BY "invoiceLineId"
    `;

    if(
     p.invoiceId!==invoiceId||
     p.requestedById!==user.id||
     p.reason!==reason||
     p.documentReference!==documentReference||
     JSON.stringify(existing)!==JSON.stringify(lines)
    ){
     throw new ConflictException(
      'Return request identifier already used'
     );
    }

    return {
     id:p.id,
     returnNumber:p.returnNumber,
     replayed:true
    };

   }

   const returnId=randomUUID();

   const returnNumber='WRT-'+returnId.toUpperCase();

   for(const requested of lines){

    const original=invoice.lines.find(
     l=>l.id===requested.invoiceLineId
    );

    if(
     !original||
     requested.quantity>original.quantity
    ){
     throw new ConflictException(
      'Invalid original invoice entitlement'
     );
    }

    const evidence=await tx.$queryRaw<
     Array<{remainingQuantity:number}>
    >`
     SELECT "remainingQuantity"::integer
     FROM "WholesaleReturnEntitlement"
     WHERE "invoiceLineId"=${original.id}::uuid
    `;

    if(
     evidence.length!==1||
     requested.quantity>
      evidence[0].remainingQuantity
    ){
     throw new ConflictException(
      'Requested quantity exceeds remaining entitlement'
     );
    }

   }

   await tx.$executeRaw`
    INSERT INTO "WholesaleReturnRequest"(
     "id",
     "requestId",
     "returnNumber",
     "invoiceId",
     "requestedById",
     "reason",
     "documentReference"
    )
    VALUES(
     ${returnId}::uuid,
     ${requestId}::uuid,
     ${returnNumber},
     ${invoiceId}::uuid,
     ${user.id}::uuid,
     ${reason},
     ${documentReference}
    )
   `;

   let requestedCredit=new Prisma.Decimal(0);

   for(const requested of lines){

    const original=invoice.lines.find(
     l=>l.id===requested.invoiceLineId
    )!;

    const value=original.unitPrice.mul(
     requested.quantity
    );

    await tx.$executeRaw`
     INSERT INTO "WholesaleReturnRequestLine"(
      "returnId",
      "invoiceLineId",
      "quantity",
      "originalUnitPrice",
      "requestedCredit"
     )
     VALUES(
      ${returnId}::uuid,
      ${original.id}::uuid,
      ${requested.quantity},
      ${original.unitPrice},
      ${value}
     )
    `;

    requestedCredit=requestedCredit.plus(value);

   }

   await audit(
    tx,user,
    'WHOLESALE_RETURN_REQUESTED',
    'WholesaleReturnRequest',
    returnId,
    {
     invoiceId,
     returnNumber,
     lines,
     requestedCredit:requestedCredit.toFixed(2)
    }
   );

   return {
    id:returnId,
    returnNumber,
    status:'PENDING',
    requestedCredit:requestedCredit.toFixed(2),
    financialPosting:false,
    inventoryPosting:false
   };

  });

 }

 @Post('returns/:id/decision')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async decideWholesaleReturn(
  @Param('id') returnId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  this.assertExecutionEnabled();

  id(returnId);

  const requestId=id(String(body?.requestId??''));

  const decision=String(body?.decision??'');

  const reason=String(body?.reason??'').trim();

  if(
   !['APPROVED','REJECTED'].includes(decision)||
   reason.length<5||
   reason.length>500
  ){
   throw new BadRequestException(
    'Valid independent decision and reason required'
   );
  }

  return this.transact(async tx=>{

   const requests=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleReturnRegister"
    WHERE "id"=${returnId}::uuid
   `;

   if(requests.length!==1){
    throw new BadRequestException(
     'Return request not found'
    );
   }

   const request=requests[0];

   await lock(
    tx,'wholesale-customer:'+request.customerId
   );

   await lock(
    tx,'wholesale-return:'+returnId
   );

   await lock(
    tx,'wholesale-return-decision:'+requestId
   );

   if(request.requestedById===user.id){
    throw new ForbiddenException(
     'Independent return approval required'
    );
   }

   const prior=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleReturnDecision"
    WHERE "returnId"=${returnId}::uuid
       OR "requestId"=${requestId}::uuid
   `;

   if(prior.length){

    const p=prior[0];

    if(
     prior.length!==1||
     p.returnId!==returnId||
     p.requestId!==requestId||
     p.decidedById!==user.id||
     p.decision!==decision||
     p.reason!==reason
    ){
     throw new ConflictException(
      'Return decision already recorded'
     );
    }

    return {
     returnId,
     status:decision,
     replayed:true
    };

   }

   await tx.$executeRaw`
    INSERT INTO "WholesaleReturnDecision"(
     "returnId",
     "requestId",
     "decision",
     "decidedById",
     "reason"
    )
    VALUES(
     ${returnId}::uuid,
     ${requestId}::uuid,
     ${decision},
     ${user.id}::uuid,
     ${reason}
    )
   `;

   await audit(
    tx,user,
    'WHOLESALE_RETURN_'+decision,
    'WholesaleReturnRequest',
    returnId,
    {
     invoiceId:request.invoiceId,
     decision,
     reason
    }
   );

   return {
    returnId,
    status:decision,
    financialPosting:false,
    inventoryPosting:false
   };

  });

 }

 @Get('returns/:id/receipt')
 @Roles(...READ_ROLES)
 async wholesaleReturnReceipt(
  @Param('id') returnId:string,
  @CurrentUser() user:Principal
 ){

  id(returnId);

  const requests=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "WholesaleReturnRegister"
   WHERE "id"=${returnId}::uuid
  `;

  if(requests.length!==1){
   throw new BadRequestException('Return not found');
  }

  readScope(user,requests[0].warehouseId);

  const lines=await this.db.$queryRaw<any[]>`
   SELECT
    q.*,
    ol."sku",
    ol."productName",
    ol."variantId",
    ol."size",
    ol."color"
   FROM "WholesaleReturnRequestLine" q
   JOIN "WholesaleInvoiceLine" il
    ON il."id"=q."invoiceLineId"
   JOIN "WholesaleOrderLine" ol
    ON ol."id"=il."orderLineId"
   WHERE q."returnId"=${returnId}::uuid
   ORDER BY q."id"
  `;

  const receipts=await this.db.$queryRaw<any[]>`
   SELECT
    h.*,
    h."receivedQuantity"::text
     AS "receivedQuantity",
    h."resalableQuantity"::text
     AS "resalableQuantity",
    h."quarantinedQuantity"::text
     AS "quarantinedQuantity"
   FROM "WholesaleReturnReceiptRegister" h
   WHERE h."returnId"=${returnId}::uuid
  `;

  return {
   request:{
    ...requests[0],
    requestedQuantity:String(
     requests[0].requestedQuantity
    )
   },
   lines,
   receipt:receipts[0]??null
  };

 }

 @Post('returns/:id/receipt')
 @Roles(...MANAGERS)
 async receiveWholesaleReturn(
  @Param('id') returnId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  this.assertExecutionEnabled();

  id(returnId);

  const requestId=id(String(body?.requestId??''));

  const inspectionReference=String(
   body?.inspectionReference??''
  ).trim();

  if(
   inspectionReference.length<3||
   inspectionReference.length>200||
   !Array.isArray(body?.lines)||
   !body.lines.length||
   body.lines.length>500
  ){
   throw new BadRequestException(
    'Inspection evidence and quality results required'
   );
  }

  const lines:Array<{
   requestLineId:string;
   quality:string;
  }>=body.lines.map((l:any)=>{

   const requestLineId=id(
    String(l?.requestLineId??'')
   );

   const quality=String(l?.quality??'');

   if(
    !['RESALABLE','QUARANTINED'].includes(quality)
   ){
    throw new BadRequestException(
     'Invalid return quality classification'
    );
   }

   return {requestLineId,quality};

  });

  lines.sort((a,b)=>
   a.requestLineId.localeCompare(b.requestLineId)
  );

  if(
   new Set(lines.map(l=>l.requestLineId)).size
   !==lines.length
  ){
   throw new BadRequestException(
    'Duplicate return receipt line'
   );
  }

  return this.transact(async tx=>{

   const requests=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleReturnRegister"
    WHERE "id"=${returnId}::uuid
   `;

   if(requests.length!==1){
    throw new BadRequestException('Return not found');
   }

   const request=requests[0];

   assertLocation(user,request.warehouseId);

   await lock(
    tx,'wholesale-customer:'+request.customerId
   );

   await lock(
    tx,'wholesale-return:'+returnId
   );

   await lock(
    tx,'wholesale-receipt-request:'+requestId
   );

   const prior=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleReturnReceipt"
    WHERE "returnId"=${returnId}::uuid
       OR "requestId"=${requestId}::uuid
   `;

   if(prior.length){

    const p=prior[0];

    const existing=await tx.$queryRaw<
     Array<{
      requestLineId:string;
      quality:string;
     }>
    >`
     SELECT "requestLineId","quality"
     FROM "WholesaleReturnReceiptLine"
     WHERE "receiptId"=${p.id}::uuid
     ORDER BY "requestLineId"
    `;

    if(
     prior.length!==1||
     p.returnId!==returnId||
     p.requestId!==requestId||
     p.receivedById!==user.id||
     p.inspectionReference!==inspectionReference||
     JSON.stringify(existing)!==JSON.stringify(lines)
    ){
     throw new ConflictException(
      'Return receipt already posted'
     );
    }

    return {
     receiptId:p.id,
     returnId,
     replayed:true
    };

   }

   if(request.status!=='APPROVED'){
    throw new ConflictException(
     'Independent return approval required'
    );
   }

   if(request.decidedById===user.id){
    throw new ForbiddenException(
     'Return receiver must differ from approver'
    );
   }

   await assertWholesalePeriodOpen(
    tx,request.warehouseId,new Date()
   );

   const approved=await tx.$queryRaw<any[]>`
    SELECT
     q."id",
     q."invoiceLineId",
     q."quantity",
     ol."variantId"
    FROM "WholesaleReturnRequestLine" q
    JOIN "WholesaleInvoiceLine" il
     ON il."id"=q."invoiceLineId"
    JOIN "WholesaleOrderLine" ol
     ON ol."id"=il."orderLineId"
    WHERE q."returnId"=${returnId}::uuid
    ORDER BY ol."variantId",q."id"
   `;

   if(
    approved.length!==lines.length||
    approved.some(a=>
     !lines.some(l=>l.requestLineId===a.id)
    )
   ){
    throw new ConflictException(
     'Receive every approved return line'
    );
   }

   const receiptId=randomUUID();

   await tx.$executeRaw`
    INSERT INTO "WholesaleReturnReceipt"(
     "id",
     "returnId",
     "requestId",
     "receivedById",
     "inspectionReference"
    )
    VALUES(
     ${receiptId}::uuid,
     ${returnId}::uuid,
     ${requestId}::uuid,
     ${user.id}::uuid,
     ${inspectionReference}
    )
   `;

   let restoredCost=new Prisma.Decimal(0);

   for(const a of approved){

    const inspection=lines.find(
     l=>l.requestLineId===a.id
    )!;

    const quantity=Number(a.quantity);

    const movementId=randomUUID();

    const costs=await tx.$queryRaw<
     Array<{
      restoredCost:Prisma.Decimal;
      costBasis:string;
     }>
    >`
     SELECT *
     FROM r12_wholesale_return_cost(
      ${a.invoiceLineId}::uuid,
      ${quantity}::integer
     )
    `;

    if(costs.length!==1){
     throw new ConflictException(
      'Original return cost could not be resolved'
     );
    }

    const cost=costs[0];

    await tx.stockBalance.upsert({
     where:{
      locationId_variantId:{
       locationId:request.warehouseId,
       variantId:a.variantId
      }
     },
     create:{
      locationId:request.warehouseId,
      variantId:a.variantId,
      onHand:quantity,
      quarantined:
       inspection.quality==='QUARANTINED'
        ?quantity:0
     },
     update:{
      onHand:{increment:quantity},
      quarantined:{
       increment:
        inspection.quality==='QUARANTINED'
         ?quantity:0
      },
      version:{increment:1}
     }
    });

    await tx.$executeRaw`
     INSERT INTO "WholesaleReturnReceiptLine"(
      "receiptId",
      "requestLineId",
      "quantity",
      "quality",
      "restoredCost",
      "costBasis",
      "movementId"
     )
     VALUES(
      ${receiptId}::uuid,
      ${a.id}::uuid,
      ${quantity},
      ${inspection.quality},
      ${cost.restoredCost},
      ${cost.costBasis},
      ${movementId}::uuid
     )
    `;

    await tx.stockMovement.create({
     data:{
      id:movementId,
      locationId:request.warehouseId,
      variantId:a.variantId,
      type:'SALE_RETURN',
      quantityDelta:quantity,
      referenceType:'WHOLESALE_RETURN',
      referenceId:returnId,
      idempotencyKey:
       'WHOLESALE_RETURN:'+a.id,
      actorId:user.id,
      metadata:{
       receiptId,
       requestLineId:a.id,
       invoiceLineId:a.invoiceLineId,
       quality:inspection.quality,
       channel:'WHOLESALE',
       costBasis:cost.costBasis
      }
     }
    });

    restoredCost=restoredCost.plus(
     cost.restoredCost
    );

   }

   await audit(
    tx,user,
    'WHOLESALE_RETURN_RECEIVED',
    'WholesaleReturnRequest',
    returnId,
    {
     receiptId,
     invoiceId:request.invoiceId,
     inspectionReference,
     lines,
     restoredCost:restoredCost.toFixed(6),
     creditNotePosted:false
    }
   );

   return {
    receiptId,
    returnId,
    status:'RECEIVED',
    restoredCost:restoredCost.toFixed(6),
    creditNotePosted:false,
    replacementPosted:false
   };

  });

 }

 @Get('invoices/:id/credit-notes')
 @Roles(...READ_ROLES)
 async wholesaleInvoiceCreditNotes(
  @Param('id') invoiceId:string,
  @CurrentUser() user:Principal
 ){

  id(invoiceId);

  const invoice=await this.db.wholesaleInvoice.findUnique({
   where:{id:invoiceId},
   include:{order:true}
  });

  if(!invoice){
   throw new BadRequestException('Invoice not found');
  }

  readScope(user,invoice.order.warehouseId);

  return this.db.$queryRaw<any[]>`
   SELECT *
   FROM "WholesaleCreditNoteRegister"
   WHERE "invoiceId"=${invoiceId}::uuid
   ORDER BY "createdAt" DESC
  `;

 }

 @Get('returns/:id/financial-evidence')
 @Roles(...READ_ROLES)
 async wholesaleReturnFinancialEvidence(
  @Param('id') returnId:string,
  @CurrentUser() user:Principal
 ){

  id(returnId);

  const requests=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "WholesaleReturnRegister"
   WHERE "id"=${returnId}::uuid
  `;

  if(requests.length!==1){
   throw new BadRequestException('Return not found');
  }

  readScope(user,requests[0].warehouseId);

  const evidence=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "WholesaleReturnFinancialEvidence"
   WHERE "returnId"=${returnId}::uuid
  `;

  return evidence[0]??null;

 }

 @Post('returns/:id/credit-note')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async postWholesaleCreditNote(
  @Param('id') returnId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  this.assertExecutionEnabled();

  id(returnId);

  const requestId=id(String(body?.requestId??''));

  const reason=String(body?.reason??'').trim();

  const documentReference=String(
   body?.documentReference??''
  ).trim();

  if(
   reason.length<5||
   reason.length>500||
   documentReference.length<3||
   documentReference.length>200
  ){
   throw new BadRequestException(
    'Valid credit note reason and evidence required'
   );
  }

  return this.transact(async tx=>{

   const requests=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleReturnRegister"
    WHERE "id"=${returnId}::uuid
   `;

   if(requests.length!==1){
    throw new BadRequestException(
     'Return request not found'
    );
   }

   const request=requests[0];

   assertLocation(user,request.warehouseId);

   await lock(
    tx,'wholesale-customer:'+request.customerId
   );

   await lock(
    tx,'wholesale-return:'+returnId
   );

   await lock(
    tx,'wholesale-credit-request:'+requestId
   );

   const prior=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleCreditNote"
    WHERE "returnId"=${returnId}::uuid
       OR "requestId"=${requestId}::uuid
   `;

   if(prior.length){

    const p=prior[0];

    if(
     prior.length!==1||
     p.returnId!==returnId||
     p.requestId!==requestId||
     p.postedById!==user.id||
     p.reason!==reason||
     p.documentReference!==documentReference
    ){
     throw new ConflictException(
      'Credit note already posted'
     );
    }

    return {
     ...p,
     replayed:true
    };

   }

   if(request.status!=='APPROVED'){
    throw new ConflictException(
     'Approved return required'
    );
   }

   const receipts=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleReturnReceipt"
    WHERE "returnId"=${returnId}::uuid
   `;

   if(receipts.length!==1){
    throw new ConflictException(
     'Physical return receipt required'
    );
   }

   const receipt=receipts[0];

   if(
    request.requestedById===user.id||
    receipt.receivedById===user.id
   ){
    throw new ForbiddenException(
     'Independent credit note posting required'
    );
   }

   await assertWholesalePeriodOpen(
    tx,request.warehouseId,new Date()
   );

   const values=await tx.$queryRaw<
    Array<{amount:Prisma.Decimal}>
   >`
    SELECT COALESCE(
     SUM(l."quantity"*q."originalUnitPrice"),0
    ) AS "amount"

    FROM "WholesaleReturnReceiptLine" l

    JOIN "WholesaleReturnRequestLine" q
     ON q."id"=l."requestLineId"

    WHERE l."receiptId"=${receipt.id}::uuid
   `;

   const credit=values[0]?.amount;

   if(!credit||credit.lte(0)){
    throw new ConflictException(
     'Invalid received return commercial value'
    );
   }

   const settlements=await loadWholesaleSettlements(
    tx,[request.invoiceId]
   );

   const settlement=settlements.get(
    request.invoiceId
   );

   if(!settlement){
    throw new ConflictException(
     'Invoice settlement evidence unavailable'
    );
   }

   if(
    settlement.creditNotes.plus(credit)
     .gt(settlement.invoiceTotal)
   ){
    throw new ConflictException(
     'Return credit exceeds original invoice value'
    );
   }

   const remainingOutstanding=Prisma.Decimal.max(
    0,
    settlement.outstanding.minus(credit)
   );

   if(settlement.pendingPayments.gt(remainingOutstanding)){
    throw new ConflictException(
     'Resolve conflicting pending payments before posting return credit'
    );
   }

   const liabilityIssued=Prisma.Decimal.max(
    0,
    credit.minus(settlement.outstanding)
   );

   const creditId=randomUUID();

   const creditNoteNumber=
    'WCN-'+creditId.toUpperCase();

   const rows=await tx.$queryRaw<any[]>`
    INSERT INTO "WholesaleCreditNote"(
     "id",
     "requestId",
     "creditNoteNumber",
     "returnId",
     "receiptId",
     "invoiceId",
     "amount",
     "reason",
     "documentReference",
     "postedById"
    )
    VALUES(
     ${creditId}::uuid,
     ${requestId}::uuid,
     ${creditNoteNumber},
     ${returnId}::uuid,
     ${receipt.id}::uuid,
     ${request.invoiceId}::uuid,
     ${credit},
     ${reason},
     ${documentReference},
     ${user.id}::uuid
    )
    RETURNING *
   `;

   await audit(
    tx,user,
    'WHOLESALE_CREDIT_NOTE_POSTED',
    'WholesaleCreditNote',
    creditId,
    {
     returnId,
     receiptId:receipt.id,
     invoiceId:request.invoiceId,
     creditNoteNumber,
     amount:credit.toFixed(2),
     previousOutstanding:
      settlement.outstanding.toFixed(2),
     newOutstanding:
      remainingOutstanding.toFixed(2),
     receivableReduction:
      credit.minus(liabilityIssued).toFixed(2),
     customerCreditIssued:
      liabilityIssued.toFixed(2),
     financialJournalPosted:false
    }
   );

   return rows[0];

  });

 }


 @Get('invoices/:id/customer-credit')
 @Roles(...READ_ROLES)
 async wholesaleCustomerCredit(
  @Param('id') invoiceId:string,
  @CurrentUser() user:Principal
 ){

  id(invoiceId);

  return this.transact(async tx=>{

   const invoice=await tx.wholesaleInvoice.findUnique({
    where:{id:invoiceId},
    include:{order:true}
   });

   if(!invoice){
    throw new BadRequestException('Invoice not found');
   }

   readScope(user,invoice.order.warehouseId);

   const settlements=await loadWholesaleSettlements(
    tx,[invoiceId]
   );

   const settlement=requireWholesaleSettlement(
    settlements,invoice
   );

   const sources=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleCustomerCreditRegister"

    WHERE "customerId"=${invoice.customerId}::uuid

      AND "warehouseId"=${invoice.order.warehouseId}::uuid

      AND "sourceInvoiceId"<>${invoiceId}::uuid

      AND "availableCredit">0

    ORDER BY "createdAt","creditNoteId"

    LIMIT 1000
   `;

   const applications=await tx.$queryRaw<any[]>`
    SELECT *

    FROM "WholesaleCustomerCreditApplicationRegister"

    WHERE "invoiceId"=${invoiceId}::uuid

    ORDER BY "createdAt" DESC

    LIMIT 1000
   `;

   const issued=await tx.$queryRaw<any[]>`
    SELECT *

    FROM "WholesaleCustomerCreditRegister"

    WHERE "sourceInvoiceId"=${invoiceId}::uuid

    ORDER BY "createdAt" DESC
   `;

   return {

    invoiceId,

    outstanding:
     settlement.outstanding.toFixed(2),

    pendingPayments:
     settlement.pendingPayments.toFixed(2),

    availableInvoiceBalance:
     settlement.outstanding
      .minus(settlement.pendingPayments).toFixed(2),

    appliedCustomerCredit:
     settlement.appliedCustomerCredit.toFixed(2),

    customerCreditIssued:
     settlement.customerCreditIssued.toFixed(2),

    sources,

    applications,

    issued

   };

  });

 }

 @Post('invoices/:id/customer-credit')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async applyWholesaleCustomerCredit(
  @Param('id') invoiceId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  this.assertExecutionEnabled();

  id(invoiceId);

  const requestId=id(String(body?.requestId??''));

  const creditNoteId=id(
   String(body?.creditNoteId??'')
  );

  const value=amount(String(body?.amount??''));

  const reason=String(body?.reason??'').trim();

  const documentReference=String(
   body?.documentReference??''
  ).trim();

  if(
   reason.length<5||
   reason.length>500||
   documentReference.length<3||
   documentReference.length>200
  ){
   throw new BadRequestException(
    'Valid credit application reason and evidence required'
   );
  }

  return this.transact(async tx=>{

   const invoice=await tx.wholesaleInvoice.findUnique({
    where:{id:invoiceId},
    include:{order:true}
   });

   if(!invoice){
    throw new BadRequestException('Invoice not found');
   }

   const warehouseId=invoice.order.warehouseId;

   assertLocation(user,warehouseId);

   await lock(
    tx,'wholesale-customer:'+invoice.customerId
   );

   await lock(
    tx,'wholesale-credit-application:'+requestId
   );

   const prior=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleCustomerCreditApplication"
    WHERE "requestId"=${requestId}::uuid
   `;

   if(prior.length){

    const p=prior[0];

    if(
     p.invoiceId!==invoiceId||
     p.creditNoteId!==creditNoteId||
     p.appliedById!==user.id||
     !new Prisma.Decimal(p.amount).eq(value)||
     p.reason!==reason||
     p.documentReference!==documentReference
    ){
     throw new ConflictException(
      'Credit application request already used'
     );
    }

    return {...p,replayed:true};

   }

   const sources=await tx.$queryRaw<any[]>`
    SELECT *

    FROM "WholesaleCustomerCreditRegister"

    WHERE "creditNoteId"=${creditNoteId}::uuid
   `;

   if(sources.length!==1){
    throw new BadRequestException(
     'Customer credit source not found'
    );
   }

   const source=sources[0];

   if(
    source.customerId!==invoice.customerId||
    source.warehouseId!==warehouseId||
    source.sourceInvoiceId===invoiceId
   ){
    throw new ForbiddenException(
     'Customer credit is not eligible for this invoice'
    );
   }

   if(value.gt(new Prisma.Decimal(source.availableCredit))){
    throw new ConflictException(
     'Credit exceeds available customer liability'
    );
   }

   const settlements=await loadWholesaleSettlements(
    tx,[invoiceId]
   );

   const settlement=requireWholesaleSettlement(
    settlements,invoice
   );

   if(
    value.gt(
     settlement.outstanding.minus(
      settlement.pendingPayments
     )
    )
   ){
    throw new ConflictException(
     'Credit exceeds available invoice balance'
    );
   }

   await assertWholesalePeriodOpen(
    tx,warehouseId,new Date()
   );

   const applicationId=randomUUID();

   const applicationNumber=
    'WCA-'+applicationId.toUpperCase();

   const rows=await tx.$queryRaw<any[]>`
    INSERT INTO "WholesaleCustomerCreditApplication"(

     "id",
     "requestId",
     "applicationNumber",
     "creditNoteId",
     "invoiceId",
     "amount",
     "reason",
     "documentReference",
     "appliedById"

    )

    VALUES(

     ${applicationId}::uuid,
     ${requestId}::uuid,
     ${applicationNumber},
     ${creditNoteId}::uuid,
     ${invoiceId}::uuid,
     ${value},
     ${reason},
     ${documentReference},
     ${user.id}::uuid

    )

    RETURNING *
   `;

   const updated=await loadWholesaleSettlements(
    tx,[invoiceId]
   );

   const after=requireWholesaleSettlement(
    updated,invoice
   );

   if(
    !after.outstanding.eq(
     settlement.outstanding.minus(value)
    )
   ){
    throw new ConflictException(
     'Customer credit application failed to reconcile'
    );
   }

   await audit(
    tx,user,
    'WHOLESALE_CUSTOMER_CREDIT_APPLIED',
    'WholesaleCustomerCreditApplication',
    applicationId,
    {
     applicationNumber,
     creditNoteId,
     invoiceId,
     customerId:invoice.customerId,
     warehouseId,
     amount:value.toFixed(2),
     previousOutstanding:
      settlement.outstanding.toFixed(2),
     newOutstanding:
      after.outstanding.toFixed(2),
     reason,
     documentReference,
     cashReceived:false,
     financialJournalPosted:false
    }
   );

   return rows[0];

  });

 }

 @Get('returns/:id/replacement')
 @Roles(...READ_ROLES)
 async wholesaleReturnReplacement(
  @Param('id') returnId:string,
  @CurrentUser() user:Principal
 ){

  id(returnId);

  const requests=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "WholesaleReturnRegister"
   WHERE "id"=${returnId}::uuid
  `;

  if(requests.length!==1){
   throw new BadRequestException(
    'Return not found'
   );
  }

  readScope(user,requests[0].warehouseId);

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "WholesaleReplacementRegister"
   WHERE "returnId"=${returnId}::uuid
  `;

  return rows[0]??null;

 }

 @Post('returns/:id/replacement')
 @Roles(...MANAGERS)
 async linkWholesaleReplacement(
  @Param('id') returnId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  this.assertExecutionEnabled();

  id(returnId);

  const requestId=id(
   String(body?.requestId??'')
  );

  const replacementOrderId=id(
   String(body?.replacementOrderId??'')
  );

  const reason=String(
   body?.reason??''
  ).trim();

  if(reason.length<5||reason.length>500){
   throw new BadRequestException(
    'Valid replacement reason required'
   );
  }

  return this.transact(async tx=>{

   const requests=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleReturnRegister"
    WHERE "id"=${returnId}::uuid
   `;

   if(requests.length!==1){
    throw new BadRequestException(
     'Return not found'
    );
   }

   const request=requests[0];

   assertLocation(user,request.warehouseId);

   await lock(
    tx,'wholesale-customer:'+request.customerId
   );

   await lock(
    tx,'wholesale-return:'+returnId
   );

   await lock(
    tx,'wholesale-replacement-request:'+requestId
   );

   const existing=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleReplacement"
    WHERE "returnId"=${returnId}::uuid
       OR "requestId"=${requestId}::uuid
       OR "replacementOrderId"=
          ${replacementOrderId}::uuid
   `;

   if(existing.length){

    const previous=existing[0];

    if(
     existing.length!==1||
     previous.returnId!==returnId||
     previous.requestId!==requestId||
     previous.replacementOrderId!==replacementOrderId||
     previous.createdById!==user.id||
     previous.reason!==reason
    ){
     throw new ConflictException(
      'Return or replacement order already linked'
     );
    }

    return {
     ...previous,
     replayed:true
    };

   }

   const credits=await tx.$queryRaw<any[]>`
    SELECT *
    FROM "WholesaleCreditNote"
    WHERE "returnId"=${returnId}::uuid
   `;

   if(credits.length!==1){
    throw new ConflictException(
     'Posted return credit note required'
    );
   }

   const order=await tx.wholesaleOrder.findUnique({
    where:{id:replacementOrderId}
   });

   if(!order){
    throw new BadRequestException(
     'Replacement order not found'
    );
   }

   assertLocation(user,order.warehouseId);

   if(
    order.customerId!==request.customerId||
    order.warehouseId!==request.warehouseId
   ){
    throw new ConflictException(
     'Replacement customer or warehouse mismatch'
    );
   }

   if(
    !['DRAFT','QUOTATION'].includes(order.status)
   ){
    throw new ConflictException(
     'Replacement must be an unconfirmed order'
    );
   }

   await assertWholesalePeriodOpen(
    tx,request.warehouseId,new Date()
   );

   const replacementId=randomUUID();

   const replacementNumber=
    'WRE-'+replacementId.toUpperCase();

   const rows=await tx.$queryRaw<any[]>`
    INSERT INTO "WholesaleReplacement"(

     "id",
     "requestId",
     "replacementNumber",
     "returnId",
     "creditNoteId",
     "replacementOrderId",
     "createdById",
     "reason"

    )
    VALUES(

     ${replacementId}::uuid,
     ${requestId}::uuid,
     ${replacementNumber},
     ${returnId}::uuid,
     ${credits[0].id}::uuid,
     ${replacementOrderId}::uuid,
     ${user.id}::uuid,
     ${reason}

    )
    RETURNING *
   `;

   await audit(
    tx,user,
    'WHOLESALE_REPLACEMENT_LINKED',
    'WholesaleReplacement',
    replacementId,
    {
     returnId,
     creditNoteId:credits[0].id,
     replacementOrderId,
     replacementNumber,
     reason,
     additionalCreditIssued:false,
     freeStockAuthorized:false,
     stockPosted:false
    }
   );

   return {
    ...rows[0],
    additionalCreditIssued:false,
    freeStockAuthorized:false,
    stockPosted:false
   };

  });

 }
}
