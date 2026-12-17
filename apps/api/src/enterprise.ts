import {
 channelOwnership,
 enrichRetailBalances
} from './retail-availability';
// R12_FINAL_COUNT_PROTECTION

import { randomUUID } from 'node:crypto';
import { ForbiddenException, BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsISO8601, Max, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsInt, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { Db } from './db';
import { assertLocation, CurrentUser, JwtAuthGuard, Principal, Roles, RolesGuard } from './auth';
const guards=[JwtAuthGuard,RolesGuard];
class SupplierDto { @IsString() @MinLength(2) code!:string; @IsString() @MinLength(2) name!:string; @IsOptional() @IsString() phone?:string; @IsOptional() @IsEmail() email?:string; }
class UpdateSupplierDto {
 @IsOptional() @IsString() @MinLength(2) code?:string;
 @IsOptional() @IsString() @MinLength(2) name?:string;
 @IsOptional() @IsString() phone?:string;
 @IsOptional() @IsEmail() email?:string;
 @IsOptional() @IsBoolean() active?:boolean;
}
class PoLine { @IsUUID() variantId!:string; @IsInt() @Min(1) quantity!:number; @IsNumber({maxDecimalPlaces:2}) @Min(0) unitCost!:number; }
class PoDto { @IsUUID() supplierId!:string; @IsUUID() warehouseId!:string; @IsString() @MinLength(5) reference!:string; @IsArray() @ArrayMinSize(1) @ValidateNested({each:true}) @Type(()=>PoLine) lines!:PoLine[]; }
class ReceiveLine { @IsUUID() variantId!:string; @IsInt() @Min(0) quantity!:number; @IsInt() @Min(0) damaged!:number; }
class ReceiveDto { @IsOptional() @IsUUID() receiptId?:string; @IsArray() @ArrayMinSize(1) @ValidateNested({each:true}) @Type(()=>ReceiveLine) lines!:ReceiveLine[]; }
@Controller('purchasing') @UseGuards(...guards) @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
export class PurchasingController {
 constructor(private db:Db){}
 // R12_CONTROLLED_PURCHASE_ORDER_BOUNDARY
 private async assertLegacyPurchaseOrder(id:string){
  const controlled=await this.db.procurementOrderExecution.findUnique({
   where:{orderId:id},
   select:{id:true}
  });

  if(controlled){
   throw new ConflictException(
    'Controlled purchase order requires procurement execution workflow'
   );
  }
 }
 @Get('suppliers') suppliers(){return this.db.supplier.findMany({orderBy:{name:'asc'}});}
 /* R16C_RETIRED_ROUTE: @Post('suppliers') */ supplier(@Body() dto:SupplierDto){return this.db.supplier.create({data:dto});}
 // R3-B1 SUPPLIER MANAGEMENT
 /* R16C_RETIRED_ROUTE: @Patch('suppliers/:id') */
 async updateSupplier(
  @Param('id') id:string,
  @Body() dto:UpdateSupplierDto
 ){
  const existing=await this.db.supplier.findUnique({where:{id}});
  if(!existing)throw new NotFoundException('Supplier not found');

  const data:Prisma.SupplierUpdateInput={};

  if(dto.code!==undefined)data.code=dto.code.trim();
  if(dto.name!==undefined)data.name=dto.name.trim();
  if(dto.phone!==undefined)data.phone=dto.phone.trim();
  if(dto.email!==undefined)data.email=dto.email.trim();
  if(dto.active!==undefined)data.active=dto.active;

  if(dto.code!==undefined && dto.code.trim().length<2)
   throw new BadRequestException('Supplier code too short');

  if(dto.name!==undefined && dto.name.trim().length<2)
   throw new BadRequestException('Supplier name too short');

  try{
   return await this.db.supplier.update({where:{id},data});
  }catch(error){
   if(error instanceof Prisma.PrismaClientKnownRequestError){
    if(error.code==='P2002')
     throw new ConflictException('Supplier code already exists');
    if(error.code==='P2025')
     throw new NotFoundException('Supplier not found');
   }
   throw error;
  }
 }
 @Get('orders') orders(@CurrentUser() u:Principal){
  return this.db.purchaseOrder.findMany({
    where:u.roles.includes('SUPER_ADMIN')
      ? {}
      : {warehouseId:{in:u.locations}},
    include:{supplier:true,lines:true},
    orderBy:{createdAt:'desc'},
    take:200
  });
}

 // R11_E3_PURCHASING_FINANCE

 @Get('financial-summary')
 @Roles(
  'SUPER_ADMIN',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 )
 async financialSummary(
  @Query('from') from:string,
  @Query('to') to:string,
  @Query('warehouseId') warehouseId?:string
 ){

  const validDate=(value:string)=>{
   if(!/^\d{4}-\d{2}-\d{2}$/.test(value||'')){
    return false;
   }

   const date=new Date(value+'T00:00:00Z');

   return Number.isFinite(date.getTime())&&
    date.toISOString().slice(0,10)===value;
  };

  if(!validDate(from)||!validDate(to)||from>to){
   throw new BadRequestException(
    'Select a valid reporting period'
   );
  }

  const start=new Date(from+'T00:00:00+05:00');
  const end=new Date(to+'T00:00:00+05:00');

  end.setTime(end.getTime()+86400000);

  if(end.getTime()-start.getTime()>366*86400000){
   throw new BadRequestException(
    'Reporting period cannot exceed 366 days'
   );
  }

  if(warehouseId){

   if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(warehouseId)){
    throw new BadRequestException(
     'Invalid warehouse ID'
    );
   }

   const location=await this.db.location.findUnique({
    where:{id:warehouseId}
   });

   if(!location||location.type!=='WAREHOUSE'){
    throw new BadRequestException(
     'Invalid purchasing warehouse'
    );
   }
  }

  const orders=await this.db.purchaseOrder.findMany({
   where:{
    createdAt:{gte:start,lt:end},
    status:{notIn:['CANCELLED','DRAFT']},
    ...(warehouseId?{warehouseId}:{})
   },
   include:{
    supplier:{select:{
     id:true,
     code:true,
     name:true
    }},
    lines:true
   },
   orderBy:{createdAt:'desc'},
   take:5001
  });

  if(orders.length>5000){
   throw new BadRequestException(
    'More than 5000 purchase orders. Select a shorter reporting period.'
   );
  }

  const zero=()=>new Prisma.Decimal(0);

  const totals={
   orderedValue:zero(),
   receivedValue:zero(),
   outstandingValue:zero(),
   orderedUnits:0,
   receivedUnits:0,
   outstandingUnits:0
  };

  const suppliers=new Map<string,{
   supplierId:string;
   supplierCode:string;
   supplierName:string;
   orders:number;
   orderedValue:Prisma.Decimal;
   receivedValue:Prisma.Decimal;
   outstandingValue:Prisma.Decimal;
  }>();

  const rows=orders.map(order=>{

   let orderedValue=zero();
   let receivedValue=zero();
   let outstandingValue=zero();

   let orderedUnits=0;
   let receivedUnits=0;
   let outstandingUnits=0;

   for(const line of order.lines){

    if(
     line.orderedQty<1||
     line.receivedQty<0||
     line.receivedQty>line.orderedQty||
     line.unitCost.lt(0)
    ){
     throw new ConflictException(
      'Purchase order financial integrity requires review: '+
      order.reference
     );
    }

    const remaining=line.orderedQty-line.receivedQty;

    orderedUnits+=line.orderedQty;
    receivedUnits+=line.receivedQty;
    outstandingUnits+=remaining;

    orderedValue=orderedValue.plus(
     line.unitCost.mul(line.orderedQty)
    );

    receivedValue=receivedValue.plus(
     line.unitCost.mul(line.receivedQty)
    );

    outstandingValue=outstandingValue.plus(
     line.unitCost.mul(remaining)
    );
   }

   totals.orderedValue=
    totals.orderedValue.plus(orderedValue);

   totals.receivedValue=
    totals.receivedValue.plus(receivedValue);

   totals.outstandingValue=
    totals.outstandingValue.plus(outstandingValue);

   totals.orderedUnits+=orderedUnits;
   totals.receivedUnits+=receivedUnits;
   totals.outstandingUnits+=outstandingUnits;

   const supplier=suppliers.get(order.supplierId)||{
    supplierId:order.supplierId,
    supplierCode:order.supplier.code,
    supplierName:order.supplier.name,
    orders:0,
    orderedValue:zero(),
    receivedValue:zero(),
    outstandingValue:zero()
   };

   supplier.orders++;

   supplier.orderedValue=
    supplier.orderedValue.plus(orderedValue);

   supplier.receivedValue=
    supplier.receivedValue.plus(receivedValue);

   supplier.outstandingValue=
    supplier.outstandingValue.plus(outstandingValue);

   suppliers.set(order.supplierId,supplier);

   return {
    id:order.id,
    reference:order.reference,
    supplierId:order.supplierId,
    supplierName:order.supplier.name,
    warehouseId:order.warehouseId,
    status:order.status,
    createdAt:order.createdAt,
    receivedAt:order.receivedAt,
    orderedUnits,
    receivedUnits,
    outstandingUnits,
    orderedValue:orderedValue.toFixed(2),
    receivedValue:receivedValue.toFixed(2),
    outstandingValue:outstandingValue.toFixed(2)
   };

  });

  return {
   currency:'PKR',
   timezone:'Asia/Karachi',
   from,
   to,
   generatedAt:new Date().toISOString(),
   basis:'PURCHASE_ORDER_CREATION_DATE',
   summary:{
    orders:orders.length,
    suppliers:suppliers.size,
    orderedUnits:totals.orderedUnits,
    receivedUnits:totals.receivedUnits,
    outstandingUnits:totals.outstandingUnits,
    orderedValue:totals.orderedValue.toFixed(2),
    receivedValue:totals.receivedValue.toFixed(2),
    outstandingValue:totals.outstandingValue.toFixed(2)
   },
   suppliers:Array.from(suppliers.values()).map(s=>({
    ...s,
    orderedValue:s.orderedValue.toFixed(2),
    receivedValue:s.receivedValue.toFixed(2),
    outstandingValue:s.outstandingValue.toFixed(2)
   })),
   rows,
   notes:[
    'Values use original purchase order unit costs.',
    'Orders are selected by creation date; received quantities reflect their current state.',
    'Received value includes recorded received quantities, including damaged merchandise where recorded.',
    'Outstanding commitments are not confirmed supplier liabilities.',
    'Received inventory value is not an operating expense or proof of supplier payment.',
    'Draft and cancelled orders are excluded.'
   ]
  };
 }

 /* R16C_RETIRED_ROUTE: @Post('orders') */ async order(@Body() dto:PoDto,@CurrentUser() u:Principal){
  assertLocation(u,dto.warehouseId);
  if(new Set(dto.lines.map(l=>l.variantId)).size!==dto.lines.length)throw new BadRequestException('Duplicate variants');
  const loc=await this.db.location.findUniqueOrThrow({where:{id:dto.warehouseId}});
  if(loc.type!=='WAREHOUSE'||!loc.active)throw new BadRequestException('Purchase receiving location must be an active warehouse');
  const supplier=await this.db.supplier.findUnique({
   where:{id:dto.supplierId}
  });
  if(!supplier)throw new BadRequestException('Supplier not found');
  if(supplier.procurementBlocked)throw new ConflictException('Supplier blocked by procurement');
  if(!supplier.active)
   throw new BadRequestException('Cannot order from inactive supplier');
  // R9_2_RETAIL_INTEGRITY
  const activeVariants=await this.db.productVariant.count({
   where:{
    id:{in:dto.lines.map(l=>l.variantId)},
    active:true
   }
  });

  if(activeVariants!==dto.lines.length)
   throw new BadRequestException('Unknown or inactive product variant');

  return this.db.purchaseOrder.create({data:{supplierId:dto.supplierId,warehouseId:dto.warehouseId,reference:dto.reference,status:'SUBMITTED',lines:{create:dto.lines.map(l=>({variantId:l.variantId,orderedQty:l.quantity,unitCost:new Prisma.Decimal(l.unitCost.toFixed(2))}))}},include:{lines:true}});
 }
 // R3-B1 PURCHASE ORDER CANCELLATION
 /* R16C_RETIRED_ROUTE: @Post('orders/:id/cancel') */
 async cancelOrder(
  @Param('id') id:string,
  @CurrentUser() u:Principal
 ){
  await this.assertLegacyPurchaseOrder(id);

  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`purchase:${id}`}))`;

   const order=await tx.purchaseOrder.findUnique({
    where:{id},
    include:{lines:true}
   });

   if(!order)throw new NotFoundException('Purchase order not found');

   assertLocation(u,order.warehouseId);

   if(order.status!=='SUBMITTED' && order.status!=='DRAFT')
    throw new ConflictException('Purchase order cannot be cancelled');

   if(order.lines.some(line=>line.receivedQty>0))
    throw new ConflictException(
     'Cannot cancel an order with received quantities'
    );

   const updated=await tx.purchaseOrder.update({
    where:{id},
    data:{status:'CANCELLED'}
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'PURCHASE_ORDER_CANCELLED',
     entityType:'PurchaseOrder',
     entityId:id,
     after:{status:'CANCELLED'}
    }
   });

   return updated;
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
   timeout:15000
  });
 }
 // R3-D1 PURCHASE ORDER RECEIPT HISTORY
 @Get('orders/:id/receipts')
 async receiptHistory(
  @Param('id') id:string,
  @CurrentUser() u:Principal
 ){
  const order=await this.db.purchaseOrder.findUnique({
   where:{id},
   include:{supplier:true,lines:true}
  });

  if(!order)throw new NotFoundException('Purchase order not found');

  assertLocation(u,order.warehouseId);

  const movements=await this.db.stockMovement.findMany({
   where:{
    locationId:order.warehouseId,
    referenceType:'PURCHASE_ORDER',
    referenceId:id,
    type:'SUPPLIER_RECEIPT'
   },
   orderBy:{createdAt:'asc'}
  });

  const receipts=new Map<string,{
   receiptId:string;
   createdAt:Date;
   lines:Array<{
    variantId:string;
    goodQty:number;
    damagedQty:number;
    totalQty:number;
   }>;
  }>();

  for(const movement of movements){
   const metadata=movement.metadata as Record<string,unknown>|null;
   const receiptId=String(metadata?.receiptId || movement.id);

   if(!receipts.has(receiptId)){
    receipts.set(receiptId,{
     receiptId,
     createdAt:movement.createdAt,
     lines:[]
    });
   }

   const goodQty=Number(metadata?.goodQty ?? 0);
   const damagedQty=Number(metadata?.damagedQty ?? 0);

   receipts.get(receiptId)!.lines.push({
    variantId:movement.variantId,
    goodQty,
    damagedQty,
    totalQty:movement.quantityDelta
   });
  }

  return {
   orderId:order.id,
   reference:order.reference,
   status:order.status,
   supplier:order.supplier,
   warehouseId:order.warehouseId,
   receipts:Array.from(receipts.values()),
   totals:{
    ordered:order.lines.reduce((sum,line)=>sum+line.orderedQty,0),
    received:order.lines.reduce((sum,line)=>sum+line.receivedQty,0),
    remaining:order.lines.reduce(
     (sum,line)=>sum+line.orderedQty-line.receivedQty,0
    )
   }
  };
 }
 /* R16C_RETIRED_ROUTE: @Post('orders/:id/receive') */ async receive(@Param('id') id:string,@Body() dto:ReceiveDto,@CurrentUser() u:Principal){
  await this.assertLegacyPurchaseOrder(id);

  if(new Set(dto.lines.map(l=>l.variantId)).size!==dto.lines.length)throw new BadRequestException('Duplicate variants');
  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`purchase:${id}`}))`;
   const order=await tx.purchaseOrder.findUniqueOrThrow({where:{id},include:{lines:true}});
   assertLocation(u,order.warehouseId);

   const warehouse=await tx.location.findUnique({
    where:{id:order.warehouseId}
   });

   if(!warehouse?.active||warehouse.type!=='WAREHOUSE')
    throw new ConflictException('Receiving warehouse is inactive');

   // R10_3D27_PURCHASE_RECEIPT_IDEMPOTENCY
    const priorReceipt=dto.receiptId ? await tx.stockMovement.findMany({
     where:{
      locationId:order.warehouseId,
      referenceType:'PURCHASE_ORDER',
      referenceId:id,
      type:'SUPPLIER_RECEIPT',
      idempotencyKey:{
       startsWith:`purchase:${id}:${dto.receiptId}:`
      }
     }
    }):[];

    if(priorReceipt.length){
     const requested=dto.lines.filter(
      line=>line.quantity+line.damaged>0
     );

     const matches=
      priorReceipt.length===requested.length &&
      requested.every(line=>{
       const previous=priorReceipt.find(
        movement=>movement.variantId===line.variantId
       );

       if(!previous)return false;

       const metadata=previous.metadata as
        Record<string,unknown>|null;

       return previous.quantityDelta===
        line.quantity+line.damaged &&
        Number(metadata?.goodQty)===line.quantity &&
        Number(metadata?.damagedQty)===line.damaged;
      });

     if(!matches){
      throw new ConflictException(
       'Receipt identifier already used with different quantities'
      );
     }

     return {
      id,
      receiptId:dto.receiptId,
      status:order.status,
      replayed:true,
      remaining:order.lines.map(line=>({
       variantId:line.variantId,
       remainingQty:line.orderedQty-line.receivedQty
      }))
     };
    }

    if(order.status==='RECEIVED')throw new ConflictException('Already received');
   if(order.status!=='SUBMITTED')throw new ConflictException('Purchase order not submitted');
   if(dto.lines.length===0)throw new BadRequestException('No receipt lines');
   const byVariant=new Map(order.lines.map(l=>[l.variantId,l]));
   let receivedTotal=0;
   for(const r of dto.lines){
    const line=byVariant.get(r.variantId);
    if(!line)throw new BadRequestException('Variant not on purchase order');
    if(r.quantity+r.damaged>line.orderedQty-line.receivedQty)throw new BadRequestException('Receipt exceeds remaining quantity');
    receivedTotal+=r.quantity+r.damaged;
   }
   if(receivedTotal===0)throw new BadRequestException('Receipt must contain at least one unit');
   const receiptId=dto.receiptId??randomUUID();
   for(const r of [...dto.lines].sort((a,b)=>a.variantId.localeCompare(b.variantId))){
    const line=byVariant.get(r.variantId)!;
    const qty=r.quantity+r.damaged;
    if(!qty)continue;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${order.warehouseId+':'+line.variantId}))`;
    await tx.stockBalance.upsert({where:{locationId_variantId:{locationId:order.warehouseId,variantId:line.variantId}},create:{locationId:order.warehouseId,variantId:line.variantId,onHand:qty,quarantined:r.damaged},update:{onHand:{increment:qty},quarantined:{increment:r.damaged},version:{increment:1}}});
    await tx.purchaseOrderLine.update({where:{id:line.id},data:{receivedQty:{increment:qty}}});
    await tx.stockMovement.create({data:{locationId:order.warehouseId,variantId:line.variantId,type:'SUPPLIER_RECEIPT',quantityDelta:qty,referenceType:'PURCHASE_ORDER',referenceId:id,idempotencyKey:`purchase:${id}:${receiptId}:${line.variantId}`,actorId:u.id,metadata:{receiptId,goodQty:r.quantity,damagedQty:r.damaged,unitCost:line.unitCost.toString(),purchaseOrderLineId:line.id,supplierId:order.supplierId}}});
   }
   const complete=order.lines.every(l=>l.receivedQty+(dto.lines.find(r=>r.variantId===l.variantId)?.quantity??0)+(dto.lines.find(r=>r.variantId===l.variantId)?.damaged??0)===l.orderedQty);
   if(complete)await tx.purchaseOrder.update({where:{id},data:{status:'RECEIVED',receivedAt:new Date()}});
    await tx.auditLog.create({
        data: {
            actorId: u.id,
            action: 'PURCHASE_PARTIAL_RECEIPT',
            entityType: 'PurchaseOrder',
            entityId: id,
            after: JSON.parse(
                JSON.stringify({
                    receiptId,
                    complete,
                    lines: dto.lines,
                })
            ),
        },
    });
   return {id,receiptId,status:complete?'RECEIVED':'SUBMITTED',remaining:order.lines.map(l=>({variantId:l.variantId,remainingQty:l.orderedQty-l.receivedQty-(dto.lines.find(r=>r.variantId===l.variantId)?.quantity??0)-(dto.lines.find(r=>r.variantId===l.variantId)?.damaged??0)}))};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:15000});
 }
}
class CountLine {
 @IsUUID() variantId!:string;
 @IsInt() @Min(0) @Max(2147483647) countedQty!:number;
 @IsOptional() @IsInt() @Min(-1) @Max(2147483647)
 observedVersion?:number;
}

class CountDto {
 @IsUUID() locationId!:string;
 @IsString() @MinLength(5) @MaxLength(120) reference!:string;
 @IsOptional() @IsISO8601() snapshotAt?:string;
 @IsArray() @ArrayMinSize(1) @ArrayMaxSize(250)
 @ValidateNested({each:true}) @Type(()=>CountLine)
 lines!:CountLine[];
}

@Controller('stock-counts')
@UseGuards(...guards)
@Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER')
export class StockCountsController {
 constructor(private db:Db){}

 private scope(u:Principal,locationId?:string):Prisma.StockCountWhereInput{
  if(locationId){
   if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId))
    throw new BadRequestException('Invalid location ID');
   assertLocation(u,locationId);
   return {locationId};
  }
  return u.roles.includes('SUPER_ADMIN')
   ?{}:{locationId:{in:u.locations}};
 }

 private async versionEvidence(tx:Prisma.TransactionClient,id:string){
  const evidence=await tx.auditLog.findFirst({
   where:{
    entityType:'StockCount',
    entityId:id,
    action:'STOCK_COUNT_CAPTURED_R17'
   },
   select:{after:true},
   orderBy:{createdAt:'desc'}
  });

  if(!evidence)return null;

  const data=evidence.after as {versions?:Record<string,number>}|null;
  const versions=data?.versions;

  if(!versions||typeof versions!=='object'||Array.isArray(versions))
   throw new ConflictException('Stock count baseline evidence is invalid');

  return versions;
 }

 @Get()
 async list(
  @CurrentUser() u:Principal,
  @Query('locationId') locationId?:string,
  @Query('status') status?:string,
  @Query('offset') offset?:string,
  @Query('id') id?:string
 ){
  const where=this.scope(u,locationId);

  if(status==='OPEN'||status==='POSTED'||status==='CANCELLED'){
   where.status=status;
  }else if(status){
   throw new BadRequestException('Invalid count status');
  }

  if(id){
   if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    throw new BadRequestException('Invalid count ID');
   where.id=id;
  }

  const skip=offset===undefined?0:Number(offset);

  if(!Number.isSafeInteger(skip)||skip<0||skip>1000000)
   throw new BadRequestException('Invalid count offset');

  return this.db.stockCount.findMany({
   where,
   include:{lines:true},
   orderBy:[{createdAt:'desc'},{id:'desc'}],
   skip:id?0:skip,
   take:100
  });
 }

 @Get('snapshot')
 async snapshot(
  @CurrentUser() u:Principal,
  @Query('locationId') locationId:string
 ){
  if(!locationId)throw new BadRequestException('Select a location');
  this.scope(u,locationId);

  return this.db.$transaction(async tx=>{
   const location=await tx.location.findUnique({
    where:{id:locationId}
   });

   if(!location?.active||
      !['WAREHOUSE','BRANCH'].includes(location.type)){
    throw new BadRequestException('Invalid stock-count location');
   }

   const clock=await tx.$queryRaw<{snapshotAt:Date}[]>`
    SELECT transaction_timestamp() AS "snapshotAt"
   `;

   const balances=await tx.stockBalance.findMany({
    where:{locationId},
    select:{variantId:true,version:true}
   });

   return {
    locationId,
    snapshotAt:clock[0].snapshotAt.toISOString(),
    balances
   };
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:30000
  });
 }

 @Get('overview')
 async overview(
  @CurrentUser() u:Principal,
  @Query('locationId') locationId?:string
 ){
  const where=this.scope(u,locationId);

  return this.db.$transaction(async tx=>{
   const [groups,oldestOpen,latestPosted,postedLast30Days]=
    await Promise.all([
     tx.stockCount.groupBy({
      by:['status'],
      where,
      _count:{_all:true}
     }),
     tx.stockCount.findFirst({
      where:{...where,status:'OPEN'},
      orderBy:{createdAt:'asc'},
      select:{reference:true,createdAt:true}
     }),
     tx.stockCount.findFirst({
      where:{...where,status:'POSTED',postedAt:{not:null}},
      orderBy:{postedAt:'desc'},
      select:{reference:true,postedAt:true}
     }),
     tx.stockCount.count({
      where:{
       ...where,
       status:'POSTED',
       postedAt:{gte:new Date(Date.now()-30*86400000)}
      }
     })
    ]);

   const total=(status:string)=>
    groups.find(x=>x.status===status)?._count._all??0;

   return {
    open:total('OPEN'),
    posted:total('POSTED'),
    cancelled:total('CANCELLED'),
    postedLast30Days,
    oldestOpen,
    latestPosted,
    generatedAt:new Date().toISOString()
   };
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:30000
  });
 }

 @Get(':id/reconciliation')
 async reconciliation(
  @Param('id') id:string,
  @CurrentUser() u:Principal
 ){
  return this.db.$transaction(async tx=>{
   const count=await tx.stockCount.findUniqueOrThrow({
    where:{id},
    include:{lines:true}
   });

   assertLocation(u,count.locationId);

   const ids=count.lines.map(x=>x.variantId);
   const stockWhere={
    locationId:count.locationId,
    variantId:{in:ids}
   };

   const [location,balances,variants,ownership,movements,versions]=
    await Promise.all([
     tx.location.findUnique({where:{id:count.locationId}}),
     tx.stockBalance.findMany({where:stockWhere}),
     tx.productVariant.findMany({
      where:{id:{in:ids}},
      select:{
       id:true,sku:true,color:true,size:true,
       product:{select:{title:true}}
      }
     }),
     tx.enterpriseChannelStock.findMany({
      where:{
       ...stockWhere,
       channel:{in:['WHOLESALE','NON_TRADE']}
      },
      select:{variantId:true,allocated:true,channel:true}
     }),
     tx.stockMovement.groupBy({
      by:['variantId'],
      where:{
       ...stockWhere,
       createdAt:{gte:count.createdAt},
       quantityDelta:{not:0}
      }
     }),
     this.versionEvidence(tx,id)
    ]);

   const balanceMap=new Map(balances.map(x=>[x.variantId,x]));
   const variantMap=new Map(variants.map(x=>[x.id,x]));
   const moved=new Set(movements.map(x=>x.variantId));
   const ownershipMap=new Map<string,number>();

   for(const row of ownership){
    ownershipMap.set(row.variantId,
     (ownershipMap.get(row.variantId)??0)+row.allocated);
   }

   const lines=count.lines.map(line=>{
    const b=balanceMap.get(line.variantId);
    const v=variantMap.get(line.variantId);
    const currentQty=b?.onHand??0;

    const protectedQty=
     (b?.quarantined??0)+
     (b?.reservedOnline??0)+
     (b?.reservedReplenish??0)+
     (b?.reservedOffline??0)+
     (b?.safetyBuffer??0)+
     (ownershipMap.get(line.variantId)??0);

    const issues:string[]=[];

    if(!Number.isSafeInteger(line.expectedQty)||
       !Number.isSafeInteger(line.countedQty)||
       line.expectedQty<0||line.countedQty<0){
     issues.push('Invalid count quantity');
    }

    if(moved.has(line.variantId)){
     issues.push('Inventory moved after count creation');
    }

    if(currentQty!==line.expectedQty){
     issues.push('Current quantity differs from expected');
    }

    if(versions&&versions[line.variantId]!== (b?.version??-1)){
     issues.push('Inventory or reservation version changed');
    }

    if(line.countedQty<protectedQty){
     issues.push('Counted quantity is below protected inventory');
    }

    return {
     ...line,
     sku:v?.sku??line.variantId,
     productTitle:v?.product.title??'',
     size:v?.size??'',
     color:v?.color??'',
     currentQty,
     protectedQty,
     variance:line.countedQty-line.expectedQty,
     issues
    };
   });

   const locationValid=!!location?.active&&
    ['WAREHOUSE','BRANCH'].includes(location.type);

   return {
    id:count.id,
    status:count.status,
    reference:count.reference,
    locationId:count.locationId,
    locationName:location?.name??count.locationId,
    locationValid,
    snapshotVerified:!!versions,
    checkedAt:new Date().toISOString(),
    canPost:count.status==='OPEN'&&locationValid&&
     lines.length>0&&lines.every(x=>x.issues.length===0),
    lines
   };
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:30000
  });
 }

 @Post()
 async create(@Body() dto:CountDto,@CurrentUser() u:Principal){
  assertLocation(u,dto.locationId);

  const reference=dto.reference.trim();

  if(reference.length<5||reference.length>120)
   throw new BadRequestException('Reference must be 5-120 characters');

  if(new Set(dto.lines.map(x=>x.variantId)).size!==dto.lines.length)
   throw new BadRequestException('Duplicate variants');

  const hasSnapshot=typeof dto.snapshotAt==='string';

  if(hasSnapshot&&dto.lines.some(x=>
   typeof x.observedVersion!=='number'||
   !Number.isInteger(x.observedVersion))){
   throw new BadRequestException('Complete stock baseline required');
  }

  if(!hasSnapshot&&dto.lines.some(x=>x.observedVersion!==undefined)){
   throw new BadRequestException('Stock baseline timestamp required');
  }

  return this.db.$transaction(async tx=>{
   const location=await tx.location.findUnique({
    where:{id:dto.locationId}
   });

   if(!location?.active||
      !['WAREHOUSE','BRANCH'].includes(location.type))
    throw new BadRequestException('Invalid stock-count location');

   const ids=dto.lines.map(x=>x.variantId);

   const variants=await tx.productVariant.count({
    where:{id:{in:ids},active:true}
   });

   if(variants!==dto.lines.length)
    throw new BadRequestException('Unknown or inactive count variant');

   const balances=await tx.stockBalance.findMany({
    where:{locationId:dto.locationId,variantId:{in:ids}}
   });

   const byId=new Map(balances.map(x=>[x.variantId,x]));

   if(hasSnapshot){
    const clock=await tx.$queryRaw<{now:Date}[]>`
     SELECT transaction_timestamp() AS "now"
    `;

    const snapshotAt=new Date(dto.snapshotAt!);

    if(!Number.isFinite(snapshotAt.getTime())||
       snapshotAt.getTime()>clock[0].now.getTime()){
     throw new BadRequestException('Invalid stock baseline timestamp');
    }

    for(const line of dto.lines){
     const version=byId.get(line.variantId)?.version??-1;

     if(version!==line.observedVersion){
      throw new ConflictException(
       'Stock or reservations changed during counting. Restart the count.'
      );
     }
    }

    const movement=await tx.stockMovement.findFirst({
     where:{
      locationId:dto.locationId,
      variantId:{in:ids},
      createdAt:{gte:snapshotAt},
      quantityDelta:{not:0}
     },
     select:{id:true}
    });

    if(movement){
     throw new ConflictException(
      'Stock moved during counting. Restart the count.'
     );
    }
   }

   const existing=await tx.stockCount.findUnique({
    where:{reference},
    select:{id:true}
   });

   if(existing){
    throw new ConflictException(
     'This count reference already exists. Review the existing count.'
    );
   }

   const count=await tx.stockCount.create({
    data:{
     locationId:dto.locationId,
     reference,
     lines:{
      create:dto.lines.map(x=>({
       variantId:x.variantId,
       countedQty:x.countedQty,
       expectedQty:byId.get(x.variantId)?.onHand??0
      }))
     }
    },
    include:{lines:true}
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'STOCK_COUNT_CAPTURED_R17',
     entityType:'StockCount',
     entityId:count.id,
     after:{
      locationId:dto.locationId,
      reference,
      snapshotAt:dto.snapshotAt??null,
      lineCount:count.lines.length,
      versions:Object.fromEntries(ids.map(id=>[
       id,byId.get(id)?.version??-1
      ]))
     }
    }
   });

   return count;
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
   timeout:30000
  });
 }

 @Post(':id/cancel')
 async cancelCount(
  @Param('id') id:string,
  @CurrentUser() u:Principal
 ){
  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`count:${id}`}))`;
   const count=await tx.stockCount.findUniqueOrThrow({
    where:{id}
   });

   assertLocation(u,count.locationId);

   const result=await tx.stockCount.updateMany({
    where:{id,status:'OPEN'},
    data:{status:'CANCELLED'}
   });

   if(result.count!==1)
    throw new ConflictException('Only open counts can be cancelled');

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'STOCK_COUNT_CANCELLED',
     entityType:'StockCount',
     entityId:id,
     before:{status:'OPEN'},
     after:{status:'CANCELLED'}
    }
   });

   return {id,status:'CANCELLED'};
  });
 }
 @Post(':id/post') async post(@Param('id') id:string,@CurrentUser() u:Principal){
  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`count:${id}`}))`;
   const count=await tx.stockCount.findUniqueOrThrow({where:{id},include:{lines:true}});
   assertLocation(u,count.locationId);
   if(count.status!=='OPEN')throw new ConflictException('Count already finalized');
   const baselineVersions=await this.versionEvidence(tx,id);

    const countLocation=await tx.location.findUnique({
     where:{id:count.locationId}
    });

    if(!countLocation?.active ||
       !['WAREHOUSE','BRANCH'].includes(countLocation.type)){
     throw new ConflictException(
      'Stock count location is no longer active'
     );
    }
   for(const line of [...count.lines].sort((a,b)=>a.variantId.localeCompare(b.variantId))){
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${count.locationId+':'+line.variantId}))`;
    if(baselineVersions){
     const current=await tx.stockBalance.findUnique({
      where:{
       locationId_variantId:{
        locationId:count.locationId,
        variantId:line.variantId
       }
      },
      select:{version:true}
     });

     if(baselineVersions[line.variantId]!== (current?.version??-1)){
      throw new ConflictException(
       'Stock or reservations changed since count capture; cancel and recount'
      );
     }
    }
    const b=await tx.stockBalance.upsert({where:{locationId_variantId:{locationId:count.locationId,variantId:line.variantId}},create:{locationId:count.locationId,variantId:line.variantId},update:{}});
    // R10_3D28_STOCK_COUNT_MOVEMENT_FENCE
    const interveningMovement=await tx.stockMovement.findFirst({
     where:{
      locationId:count.locationId,
      variantId:line.variantId,
      createdAt:{gte:count.createdAt},
      quantityDelta:{not:0}
     },
     select:{id:true}
    });

    if(interveningMovement){
     throw new ConflictException(
      'Inventory moved since count creation; cancel and recount'
     );
    }

    if(b.onHand!==line.expectedQty)throw new ConflictException('Stock changed since count was created; recount required');
    const ownership=await channelOwnership(
     tx,count.locationId,line.variantId
    );

    if(
     line.countedQty<
      b.quarantined+
      b.reservedOnline+
      b.reservedReplenish+
      b.reservedOffline+
      b.safetyBuffer+
      ownership.wholesaleOwned+
      ownership.nonTradeOwned
    ){
     throw new ConflictException(
      'Count below protected inventory; reconcile channel ownership first'
     );
    }
    const delta=line.countedQty-b.onHand;
    if(delta){
     await tx.stockBalance.update({where:{id:b.id},data:{onHand:line.countedQty,version:{increment:1}}});
     await tx.stockMovement.create({data:{locationId:count.locationId,variantId:line.variantId,type:'ADJUSTMENT',quantityDelta:delta,referenceType:'STOCK_COUNT',referenceId:id,idempotencyKey:`stock-count:${id}:${line.variantId}`,actorId:u.id,notes:'Approved physical count variance'}});
    }
   }
   await tx.stockCount.update({where:{id},data:{status:'POSTED',postedAt:new Date()}});
   const varianceLines=count.lines
    .filter(line=>line.countedQty!==line.expectedQty)
    .map(line=>({
     variantId:line.variantId,
     expectedQty:line.expectedQty,
     countedQty:line.countedQty,
     delta:line.countedQty-line.expectedQty
    }));

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'STOCK_COUNT_POSTED',
     entityType:'StockCount',
     entityId:id,
     after:{
      status:'POSTED',
      locationId:count.locationId,
      varianceCount:varianceLines.length,
      varianceLines
     }
    }
   });
   return {id,status:'POSTED'};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:60000});
 }
}
class CustomerDto { @IsString() @MinLength(5) phone!:string; @IsString() @MinLength(2) name!:string; @IsOptional() @IsEmail() email?:string; @IsOptional() @IsBoolean() consentMarketing?:boolean; }
@Controller('retail') @UseGuards(...guards) @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
export class RetailController {
 constructor(private db:Db){}
 @Get('customers') customers(@Query('phone') phone?:string){if(!phone||phone.length<5)throw new BadRequestException('Phone search of 5+ characters required');return this.db.retailCustomer.findMany({where:{phone:{contains:phone}},take:25});}
 @Post('customers') customer(@Body() dto:CustomerDto){return this.db.retailCustomer.create({data:dto});}
}
class PriceDto { @IsUUID() variantId!:string; @IsNumber({maxDecimalPlaces:2}) @Min(0) proposedPrice!:number; @IsString() @MinLength(5) @MaxLength(500) reason!:string; }
@Controller('governance') @UseGuards(...guards)
export class GovernanceController {
 constructor(private db:Db){}
 @Get('price-requests')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 async requests(@CurrentUser() u:Principal){

  const isHQ=u.roles.includes('SUPER_ADMIN');

  const rows=await this.db.priceChangeRequest.findMany({
   where:isHQ?{}:{requestedById:u.id},
   orderBy:{createdAt:'desc'},
   take:200
  });

  return rows.map(row=>({
   ...row,
   canApprove:isHQ&&
    row.status==='PENDING'&&
    row.requestedById!==u.id,
   canReject:isHQ&&
    row.status==='PENDING'&&
    row.requestedById!==u.id,
   canWithdraw:row.status==='PENDING'&&
    row.requestedById===u.id
  }));
 }
 @Post('price-requests') @Roles('SUPER_ADMIN','BRANCH_MANAGER') request(@Body() dto:PriceDto,@CurrentUser() u:Principal){return this.db.priceChangeRequest.create({data:{variantId:dto.variantId,proposedPrice:new Prisma.Decimal(dto.proposedPrice.toFixed(2)),reason:dto.reason,requestedById:u.id}});}
 @Post('price-requests/:id/approve') @Roles('SUPER_ADMIN') approve(@Param('id') id:string,@CurrentUser() u:Principal){return this.db.$transaction(async tx=>{
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`price:${id}`}))`;
  const r=await tx.priceChangeRequest.findUniqueOrThrow({where:{id}});
  if(r.status!=='PENDING')throw new ConflictException('Already reviewed');

  // R10_3D37_INDEPENDENT_PRICE_APPROVAL
  if(r.requestedById===u.id){
   throw new ForbiddenException(
    'Price changes require an independent approver'
   );
  }
  const before=await tx.productVariant.findUniqueOrThrow({where:{id:r.variantId}});
  await tx.productVariant.update({where:{id:r.variantId},data:{price:r.proposedPrice}});
  await tx.priceChangeRequest.update({where:{id},data:{status:'APPROVED',reviewedById:u.id,reviewedAt:new Date()}});
  await tx.auditLog.create({data:{actorId:u.id,action:'PRICE_APPROVED',entityType:'ProductVariant',entityId:r.variantId,before:{price:before.price.toString()},after:{price:r.proposedPrice.toString(),requestId:id}}});
  return {id,status:'APPROVED'};
 });}

 // R11_E2_PRICE_DECISIONS

 private async decidePriceRequest(
  id:string,
  decision:'REJECTED'|'WITHDRAWN',
  body:{reason?:string},
  u:Principal
 ){

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(id||'')){
   throw new BadRequestException(
    'Invalid price request ID'
   );
  }

  const reason=typeof body?.reason==='string'
   ?body.reason.trim():'';

  if(reason.length<5||reason.length>500){
   throw new BadRequestException(
    'Decision reason must contain 5 to 500 characters'
   );
  }

  return this.db.$transaction(async tx=>{

   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext(${`price:${id}`})
    )
   `;

   const row=await tx.priceChangeRequest.findUnique({
    where:{id}
   });

   if(!row){
    throw new BadRequestException(
     'Price request not found'
    );
   }

   if(decision==='REJECTED'){

    if(!u.roles.includes('SUPER_ADMIN')){
     throw new ForbiddenException(
      'HQ authorization required'
     );
    }

    if(row.requestedById===u.id){
     throw new ForbiddenException(
      'Withdraw your own request instead'
     );
    }

   }else{

    if(row.requestedById!==u.id){
     throw new ForbiddenException(
      'Only the original requester may withdraw this request'
     );
    }

   }

   if(row.status!=='PENDING'){
    throw new ConflictException(
     'This price request has already been reviewed'
    );
   }

   const updated=await tx.priceChangeRequest.update({
    where:{id},
    data:{
     status:decision,
     reviewedById:u.id,
     reviewedAt:new Date()
    }
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'PRICE_'+decision,
     entityType:'PriceChangeRequest',
     entityId:id,
     before:{
      status:row.status,
      proposedPrice:row.proposedPrice.toString()
     },
     after:{
      status:decision,
      reason,
      variantId:row.variantId,
      requestedById:row.requestedById
     }
    }
   });

   return updated;

  });

 }

 @Post('price-requests/:id/reject')
 @Roles('SUPER_ADMIN')
 rejectPriceRequest(
  @Param('id') id:string,
  @Body() body:{reason?:string},
  @CurrentUser() u:Principal
 ){
  return this.decidePriceRequest(
   id,'REJECTED',body,u
  );
 }

 @Post('price-requests/:id/withdraw')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 withdrawPriceRequest(
  @Param('id') id:string,
  @Body() body:{reason?:string},
  @CurrentUser() u:Principal
 ){
  return this.decidePriceRequest(
   id,'WITHDRAWN',body,u
  );
 }

 @Get('branch-performance') @Roles('SUPER_ADMIN') async performance(){
  const [locations,sales,balances]=await Promise.all([this.db.location.findMany({where:{type:'BRANCH'},select:{id:true,code:true,name:true}}),this.db.posSale.findMany({where:{status:'ACCEPTED'},select:{locationId:true,total:true,tenders:{select:{type:true,amount:true}}}}),this.db.stockBalance.findMany({select:{locationId:true,variantId:true,onHand:true,quarantined:true,reservedOnline:true,reservedReplenish:true,reservedOffline:true,safetyBuffer:true}})]);
  const retailBalances=await enrichRetailBalances(
   this.db,balances
  );

  return locations.map(l=>{
   const s=sales.filter(x=>x.locationId===l.id),
    b=retailBalances.filter(x=>x.locationId===l.id);return {branch:l.code,name:l.name,acceptedSales:s.length,grossSales:s.reduce((n,x)=>n+x.total.toNumber(),0).toFixed(2),cash:s.flatMap(x=>x.tenders).filter(t=>t.type==='CASH').reduce((n,t)=>n+t.amount.toNumber(),0).toFixed(2),card:s.flatMap(x=>x.tenders).filter(t=>t.type==='CARD').reduce((n,t)=>n+t.amount.toNumber(),0).toFixed(2),sellableUnits:b.reduce(
    (n,x)=>n+(x.integrityValid?x.retailAvailable:0),0
   ),
   physicalUnits:b.reduce((n,x)=>n+x.onHand,0),
   wholesaleOwnedUnits:b.reduce(
    (n,x)=>n+x.wholesaleOwned,0
   ),
   nonTradeOwnedUnits:b.reduce(
    (n,x)=>n+x.nonTradeOwned,0
   )};});
 }
}
