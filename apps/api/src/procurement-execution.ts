import { registerCursor } from './register-cursor';
import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException,
 Controller,
 Get,
 Post,
 Body,
 Param,
 Query,
 UseGuards
} from '@nestjs/common';

import {Prisma} from '@prisma/client';
import {randomUUID} from 'node:crypto';
import {Db} from './db';
import {isRetailCentralRoleSet} from './retail-staff-profile';
import {
 readCartonPlan,
 verifyFrozenCartonPlan,
 resolveCartonGroups,
 cartonQuantities,
 cartonIdentity,
 priceCartonComposition
} from './procurement-cartons';

import {
 CurrentUser,
 Principal,
 JwtAuthGuard,
 RolesGuard,
 Roles,
 assertLocation
} from './auth';

type Tx=Prisma.TransactionClient;

const READ=[
 'SUPER_ADMIN',
 'PROCUREMENT_MANAGER',
 'PROCUREMENT_OFFICER',
 'WAREHOUSE_MANAGER'
];

const WRITE=[
 'SUPER_ADMIN',
 'PROCUREMENT_MANAGER',
 'PROCUREMENT_OFFICER'
];

const APPROVE=[
 'SUPER_ADMIN',
 'PROCUREMENT_MANAGER'
];

function uuid(value:unknown):string{
 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException('Valid UUID required');
 }
 return value.toLowerCase();
}

function reason(value:unknown):string{
 if(
  typeof value!=='string'||
  value.trim().length<5||
  value.trim().length>500
 ){
  throw new BadRequestException(
   'Reason must contain 5 to 500 characters'
  );
 }
 return value.trim();
}

function version(value:unknown):number{
 if(
  typeof value!=='number'||
  !Number.isSafeInteger(value)||
  value<0
 ){
  throw new BadRequestException('Valid version required');
 }
 return value;
}

function json(value:unknown):Prisma.InputJsonValue{
 return JSON.parse(JSON.stringify(value));
}

async function lock(tx:Tx,key:string){
 await tx.$executeRaw`
  SELECT pg_advisory_xact_lock(hashtext(${key}))
 `;
}

async function audit(
 tx:Tx,
 user:Principal,
 action:string,
 entityId:string,
 after:unknown
){
 await tx.auditLog.create({
  data:{
   actorId:user.id,
   action,
   entityType:'PROCUREMENT_EXECUTION',
   entityId,
   after:json(after)
  }
 });
}

@Controller('procurement/execution')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles(...READ)
export class ProcurementExecutionController{

 constructor(private readonly db:Db){}

 private transact<T>(work:(tx:Tx)=>Promise<T>){
  return this.db.$transaction(work,{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
   timeout:60000
  });
 }

 private async load(tx:Tx,id:string,user:Principal){
  const order=await tx.purchaseOrder.findUnique({
   where:{id:uuid(id)},
   include:{
    supplier:true,
    lines:{include:{procurementTerms:true}},
    procurementExecution:true,
    procurementRequisition:{
     include:{destinationLocation:{
      select:{code:true,name:true}
     }}
    },
    procurementPacks:true
   }
  });

  if(!order||!order.procurementExecution){
   throw new NotFoundException(
    'Controlled purchase order not found'
   );
  }

  assertLocation(user,order.warehouseId);

  return {
   ...order,
   execution:order.procurementExecution
  };
 }

 @Get('orders')
 @Roles(...READ,'FINANCE_MANAGER','FINANCE_OFFICER')
 async orders(@CurrentUser() user:Principal,@Query('after') after?:string){

  return this.db.purchaseOrder.findMany({
   where:{
    procurementExecution:{isNot:null},
    ...(user.roles.includes('SUPER_ADMIN')
     ?{}
     :{warehouseId:{in:user.locations}})
   },
   include:{
    supplier:true,
    lines:{include:{procurementTerms:true}},
    procurementExecution:true,
    procurementRequisition:{
     include:{destinationLocation:{
      select:{code:true,name:true}
     }}
    },
    procurementPacks:true
   },
   orderBy:[{createdAt:'desc'},{id:'desc'}],
   ...registerCursor(after),
   take:500
  });
 }

 @Get('orders/:id')
 @Roles(...READ,'FINANCE_MANAGER','FINANCE_OFFICER')
 async order(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){
  return this.transact(tx=>this.load(tx,id,user));
 }

 // ERP-SIM-02: direct purchases are a separate, explicit workflow.
 // Existing requisition/contract orders retain their original approvals.
 private retailActor(user:Principal){
  return user.roles.includes('SUPER_ADMIN')||
   (isRetailCentralRoleSet(user.roles)&&user.locations.length===1);
 }

 private requireRetailActor(user:Principal){
  if(!this.retailActor(user)){
   throw new ForbiddenException('Retail direct purchase requires the owner or central operations account');
  }
 }

 private isRetailDirect(order:{execution:{contractId:string|null;commercialSnapshot:unknown};procurementRequisition:unknown}){
  const snapshot=order.execution.commercialSnapshot as Record<string,unknown>|null;
  return order.execution.contractId===null&&!order.procurementRequisition&&
   snapshot?.workflow==='RETAIL_DIRECT_V1';
 }

 private async retailPolicy(tx:Pick<Tx,'enterprisePolicy'>){
  const record=await tx.enterprisePolicy.findUnique({where:{code:'PROCUREMENT_MANAGER_APPROVAL_LIMIT'}});
  const valid=!!record&&typeof record.value==='number'&&Number.isSafeInteger(record.value)&&
   record.value>=0&&record.value<=10000000;
  return {limit:valid?record!.value as number:null,version:valid?record!.version:null};
 }

 @Get('retail-purchase-policy')
 @Roles('SUPER_ADMIN','PROCUREMENT_MANAGER')
 async retailPurchasePolicy(@CurrentUser() user:Principal){
  this.requireRetailActor(user);
  const policy=await this.retailPolicy(this.db);
  return {...policy,actorId:user.id,owner:user.roles.includes('SUPER_ADMIN')};
 }

 @Post('retail-purchases')
 @Roles('SUPER_ADMIN','PROCUREMENT_MANAGER')
 async directPurchase(@Body() body:any,@CurrentUser() user:Principal){
  this.requireRetailActor(user);
  const requestId=uuid(body?.requestId);
  const warehouseId=uuid(body?.warehouseId);
  const supplierId=uuid(body?.supplierId);
  const documentRef=this.document(body?.documentReference);
  if(documentRef.length<3)throw new BadRequestException('Supplier purchase reference must contain at least three characters');
  const purpose=body?.purpose as 'RETAIL_MERCHANDISE'|'WHOLESALE_MERCHANDISE'|'OPERATIONAL_SUPPLIES'|'CAPITAL_EQUIPMENT';
  if(!['RETAIL_MERCHANDISE','WHOLESALE_MERCHANDISE','OPERATIONAL_SUPPLIES','CAPITAL_EQUIPMENT'].includes(purpose)){
   throw new BadRequestException('Choose a physical-stock purchase purpose');
  }
  const explanation=typeof body?.notes==='string'&&body.notes.trim()
   ?reason(body.notes):'Direct purchase - '+documentRef;
  if(!Array.isArray(body?.lines)||body.lines.length<1||body.lines.length>500){
   throw new BadRequestException('One to 500 purchase SKU lines required');
  }
  const requested=(body.lines.map((line:any)=>({
   variantId:uuid(line?.variantId),
   quantity:this.quantity(line?.quantity),
   unitCost:this.amount(line?.unitCost)
  })) as {variantId:string;quantity:number;unitCost:Prisma.Decimal}[])
   .sort((a,b)=>a.variantId.localeCompare(b.variantId));
  if(new Set(requested.map(l=>l.variantId)).size!==requested.length){
   throw new BadRequestException('Duplicate purchase SKU');
  }
  assertLocation(user,warehouseId);
  const fingerprint=JSON.stringify({
   warehouseId,supplierId,purpose,documentRef,explanation,
   lines:requested.map(l=>({...l,unitCost:l.unitCost.toFixed(2)}))
  });
  return this.transact(async tx=>{
   await lock(tx,'procurement-execution-request:'+requestId);
   const prior=await tx.procurementOrderExecution.findUnique({
    where:{requestId},include:{order:{include:{procurementRequisition:true}}}
   });
   if(prior){
    assertLocation(user,prior.order.warehouseId);
    const snapshot=prior.commercialSnapshot as Record<string,unknown>;
    if(prior.contractId!==null||prior.order.procurementRequisition||
       snapshot.workflow!=='RETAIL_DIRECT_V1'||snapshot.createdById!==user.id||
       snapshot.requestFingerprint!==fingerprint){
     throw new ConflictException('Purchase request identifier already used');
    }
    return prior;
   }
   await lock(tx,'procurement-supplier:'+supplierId);
   const warehouse=await tx.location.findUnique({where:{id:warehouseId}});
   const supplier=await tx.supplier.findUnique({where:{id:supplierId}});
   if(!warehouse?.active||warehouse.type!=='WAREHOUSE')throw new ConflictException('Active receiving warehouse required');
   if(!supplier?.active||supplier.procurementBlocked)throw new ConflictException('Supplier blocked or inactive');
   const variants=await tx.productVariant.findMany({
    where:{id:{in:requested.map(l=>l.variantId)}},include:{product:true}
   });
   let total=new Prisma.Decimal(0);
   const prepared=requested.map(line=>{
    const variant=variants.find(v=>v.id===line.variantId);
    if(!variant?.active||!variant.product.active)throw new ConflictException('Inactive or missing purchase SKU');
    const itemClass=variant.product.enterpriseItemClass;
    const eligible=purpose==='RETAIL_MERCHANDISE'||purpose==='WHOLESALE_MERCHANDISE'
     ?['FOOTWEAR','ACCESSORY'].includes(itemClass)
     :purpose==='CAPITAL_EQUIPMENT'?itemClass==='FIXED_ASSET':['PACKAGING','CONSUMABLE'].includes(itemClass);
    if(!eligible)throw new ConflictException('Item classification conflicts with purchase purpose: '+variant.sku);
    total=total.plus(this.boundedAmount(line.unitCost.mul(line.quantity)));
    return {line,variant};
   });
   this.boundedAmount(total);
   if(total.lte(0)||total.lt(supplier.minimumOrderValue))throw new ConflictException('Purchase value is below eligible supplier minimum');
   const policy=await this.retailPolicy(tx);
   const owner=user.roles.includes('SUPER_ADMIN');
   const authorized=owner||(policy.limit!==null&&total.lte(policy.limit));
   const now=new Date();
   const orderId=randomUUID();
   const channel=purpose==='RETAIL_MERCHANDISE'?'RETAIL':purpose==='WHOLESALE_MERCHANDISE'?'WHOLESALE':'NON_TRADE';
   await tx.purchaseOrder.create({data:{
    id:orderId,supplierId,warehouseId,reference:'PO-'+randomUUID(),
    status:authorized?'SUBMITTED':'DRAFT',notes:explanation
   }});
   for(const {line,variant} of prepared){
    const orderLine=await tx.purchaseOrderLine.create({data:{
     orderId,variantId:variant.id,orderedQty:line.quantity,unitCost:line.unitCost
    }});
    await tx.procurementOrderLineTerms.create({data:{
     orderLineId:orderLine.id,orderedPacks:line.quantity,baseUnitsPerPack:1,
     orderedBaseUnits:line.quantity,unitCostSnapshot:line.unitCost,skuSnapshot:variant.sku,
     productSnapshot:variant.product.title,sizeSnapshot:variant.size,colorSnapshot:variant.color,
     commercialSnapshot:json({quantityBasis:'BASE_UNIT',pricingBasis:'BASE_UNIT',minimumQuantity:1,
      orderMultiple:1,leadTimeDays:supplier.leadTimeDays,orderedPacks:line.quantity,baseUnitsPerPack:1,
      looseBaseUnits:line.quantity,cartonAllocations:[],workflow:'RETAIL_DIRECT_V1'})
    }});
   }
   const authorization=owner?'OWNER_DIRECT':authorized?'POLICY_LIMIT':'OWNER_REQUIRED';
   const execution=await tx.procurementOrderExecution.create({data:{
    orderId,requestId,purpose,destinationChannel:channel,
    merchandiseTotal:total,approvedTotal:total,
    paymentDays:supplier.paymentDays,advancePercentage:supplier.advancePercentage,
    rebatePercentage:new Prisma.Decimal(0),
    promisedDeliveryAt:new Date(now.getTime()+supplier.leadTimeDays*86400000),
    status:authorized?'ISSUED':'PREPARED',
    ...(authorized?{approvedById:user.id,approvedAt:now,issuedById:user.id,issuedAt:now}:{}),
    commercialSnapshot:json({
     workflow:'RETAIL_DIRECT_V1',createdById:user.id,supplierId,supplierName:supplier.name,
     reason:explanation,documentReference:documentRef,requestFingerprint:fingerprint,
     quantityBasis:'BASE_UNIT',authorization,policyLimit:policy.limit,policyVersion:policy.version,
     paymentAuthorized:false,advancePaid:false,rebateRecognized:false,packCount:0,conversionCount:0
    })
   }});
   await audit(tx,user,'PROCUREMENT_RETAIL_PURCHASE_CREATED',orderId,{
    executionId:execution.id,authorization,policyLimit:policy.limit,policyVersion:policy.version,
    amount:total.toFixed(2),supplierId,warehouseId,documentReference:documentRef,reason:explanation,
    status:execution.status,paymentAuthorized:false
   });
   return execution;
  });
 }

 @Post('retail-purchases/:id/approve-issue')
 @Roles('SUPER_ADMIN')
 async approveRetailPurchase(@Param('id') rawId:string,@Body() body:any,@CurrentUser() user:Principal){
  if(!user.roles.includes('SUPER_ADMIN'))throw new ForbiddenException('Owner authorization required');
  const id=uuid(rawId);
  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);
  return this.transact(async tx=>{
   await lock(tx,'procurement-order:'+id);
   const order=await this.load(tx,id,user);
   const execution=order.execution;
   if(!this.isRetailDirect(order))throw new ConflictException('Not a retail direct purchase');
   const snapshot=execution.commercialSnapshot as Record<string,unknown>;
   if(execution.status==='ISSUED'&&execution.approvedById===user.id&&execution.version===expected+1&&
      snapshot.authorization==='OWNER_APPROVED'&&snapshot.ownerReason===explanation)return execution;
   if(execution.status!=='PREPARED'||execution.version!==expected||order.status!=='DRAFT'||
      snapshot.authorization!=='OWNER_REQUIRED')throw new ConflictException('Retail purchase state changed');
   await lock(tx,'procurement-supplier:'+order.supplierId);
   const supplier=await tx.supplier.findUnique({where:{id:order.supplierId}});
   const warehouse=await tx.location.findUnique({where:{id:order.warehouseId}});
   if(!supplier?.active||supplier.procurementBlocked||!warehouse?.active||warehouse.type!=='WAREHOUSE'){
    throw new ConflictException('Supplier or receiving warehouse is unavailable');
   }
   const total=order.lines.reduce((sum,line)=>sum.plus(line.unitCost.mul(line.orderedQty)),new Prisma.Decimal(0));
   if(!order.lines.length||order.lines.some(l=>!l.procurementTerms||!l.procurementTerms.unitCostSnapshot.eq(l.unitCost))||
      !total.eq(execution.merchandiseTotal)||!total.eq(execution.approvedTotal)||total.lt(supplier.minimumOrderValue)){
    throw new ConflictException('Retail purchase commercial integrity exception');
   }
   const now=new Date();
   await tx.purchaseOrder.update({where:{id},data:{status:'SUBMITTED'}});
   const updated=await tx.procurementOrderExecution.update({where:{id:execution.id},data:{
    status:'ISSUED',approvedById:user.id,approvedAt:now,issuedById:user.id,issuedAt:now,version:{increment:1},
    commercialSnapshot:json({...snapshot,authorization:'OWNER_APPROVED',ownerReason:explanation,ownerApprovedById:user.id})
   }});
   await audit(tx,user,'PROCUREMENT_RETAIL_PURCHASE_APPROVED_AND_ISSUED',id,{
    reason:explanation,amount:total.toFixed(2),version:updated.version,paymentAuthorized:false
   });
   return updated;
  });
 }

 @Post('convert/:id')
 @Roles(...WRITE)
 async convert(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  const requestId=uuid(body?.requestId);
  const contractId=uuid(body?.contractId);
  const explanation=reason(body?.reason);

  // R12_PROCUREMENT_PACK_EXECUTION

  const rawPacks=body?.packs??[];
  const rawConversions=body?.unitConversions??[];

  if(
   !Array.isArray(rawPacks)||
   rawPacks.length>100||
   !Array.isArray(rawConversions)||
   rawConversions.length>500
  ){
   throw new BadRequestException(
    'Invalid purchase pack or unit conversion selection'
   );
  }

  const requestedPacks=rawPacks.map((p:any)=>({
   assortmentId:uuid(p?.assortmentId),
   packQuantity:this.quantity(p?.packQuantity)
  })) as {
   assortmentId:string;
   packQuantity:number;
  }[];

  const requestedConversions=rawConversions.map((p:any)=>({
   variantId:uuid(p?.variantId),
   conversionId:uuid(p?.conversionId),
   packQuantity:this.quantity(p?.packQuantity)
  })) as {
   variantId:string;
   conversionId:string;
   packQuantity:number;
  }[];

  if(
   new Set(requestedPacks.map(p=>p.assortmentId)).size
    !==requestedPacks.length||
   new Set(requestedConversions.map(p=>p.variantId)).size
    !==requestedConversions.length
  ){
   throw new BadRequestException(
    'Duplicate pack or conversion selection'
   );
  }

  requestedPacks.sort(
   (a,b)=>a.assortmentId.localeCompare(b.assortmentId)
  );

  requestedConversions.sort(
   (a,b)=>a.variantId.localeCompare(b.variantId)
  );

  const purchaseConfiguration=JSON.stringify({
   packs:requestedPacks,
   conversions:requestedConversions
  });

  return this.transact(async tx=>{

   await lock(tx,'procurement-convert:'+id);
   await lock(tx,'procurement-execution-request:'+requestId);

   const req=await tx.procurementRequisition.findUnique({
    where:{id},
    include:{lines:true,approvals:true}
   });

   if(!req){
    throw new NotFoundException('Requisition not found');
   }

   assertLocation(user,req.destinationLocationId);

   const frozenPlan=await readCartonPlan(tx,id);

   if(
    frozenPlan&&
    (requestedPacks.length||requestedConversions.length)
   ){
    throw new ConflictException(
     'An approved carton composition cannot be replaced during conversion'
    );
   }

   const prior=await tx.procurementOrderExecution.findUnique({
    where:{requestId},
    include:{order:{include:{procurementRequisition:true}}}
   });

   if(prior){

    const snapshot=prior.commercialSnapshot as
     Record<string,unknown>;

    if(
     prior.order.procurementRequisition?.id!==id||
     prior.contractId!==contractId||
     snapshot.createdById!==user.id||
     snapshot.reason!==explanation||
     (
      snapshot.purchaseConfiguration??
      JSON.stringify({packs:[],conversions:[]})
     )!==purchaseConfiguration
    ){
     throw new ConflictException(
      'Request identifier already used'
     );
    }

    return prior;
   }

   if(req.status!=='APPROVED'||req.purchaseOrderId){
    throw new ConflictException(
     'Only an unconverted approved requisition may proceed'
    );
   }

   if(!req.lines.length){
    throw new ConflictException('Requisition has no lines');
   }

   if(
    !req.approvals.some(a=>a.decision==='APPROVE')||
    req.approvals.some(a=>a.decision==='REJECT')
   ){
    throw new ConflictException(
     'Requisition approval history requires review'
    );
   }

   if(req.purpose==='SERVICES'){
    throw new ConflictException(
     'Service acceptance requires a non-stock execution workflow'
    );
   }

   const location=await tx.location.findUnique({
    where:{id:req.destinationLocationId}
   });

   if(!location?.active||location.type!=='WAREHOUSE'){
    throw new ConflictException(
     'An active receiving warehouse is required'
    );
   }

   const contract=await tx.procurementRateContract.findUnique({
    where:{id:contractId},
    include:{supplier:true,lines:true}
   });

   const now=new Date();

   if(
    !contract||
    contract.status!=='ACTIVE'||
    contract.startsAt>now||
    contract.endsAt<=now||
    !contract.supplier.active||
    contract.supplier.procurementBlocked
   ){
    throw new ConflictException(
     'Active eligible supplier contract required'
    );
   }

   if(req.supplierId&&req.supplierId!==contract.supplierId){
    throw new ConflictException(
     'Contract supplier differs from approved requisition'
    );
   }

   if(contract.currency!=='PKR'){
    throw new ConflictException(
     'Unsupported procurement currency'
    );
   }

   const variants=await tx.productVariant.findMany({
    where:{id:{in:req.lines.map(l=>l.variantId)}},
    include:{product:true}
   });

   const byVariant=new Map(
    variants.map(v=>[v.id,v])
   );

   const destinationChannel=
    req.purpose==='RETAIL_MERCHANDISE'?'RETAIL':
    req.purpose==='WHOLESALE_MERCHANDISE'?'WHOLESALE':
    'NON_TRADE';

   if(frozenPlan){
    await verifyFrozenCartonPlan(
     tx,frozenPlan,variants,req.lines
    );
   }

   const cartonGroups=frozenPlan?.groups??
    await resolveCartonGroups(
     tx,
     requestedPacks.map(pack=>({
      kind:'TEMPLATE' as const,
      assortmentId:pack.assortmentId,
      packQuantity:pack.packQuantity
     })),
     variants
    );

   const assortmentQuantities=cartonQuantities(
    cartonGroups
   );

   for(const [variantId,quantity] of assortmentQuantities){

    const line=req.lines.find(
     row=>row.variantId===variantId
    );

    if(!line||quantity>line.quantity){
     throw new ConflictException(
      'Carton allocation exceeds approved SKU quantity'
     );
    }
   }

   const conversionDefinitions=await tx.enterpriseUnitConversion.findMany({
    where:{
     id:{in:requestedConversions.map(p=>p.conversionId)}
    },
    include:{unit:true}
   });

   const conversionsByVariant=new Map<
    string,
    {
     conversionId:string;
     packQuantity:number;
     baseQuantity:number;
     unitCode:string;
    }
   >();

   for(const selected of requestedConversions){

    const definition=conversionDefinitions.find(
     c=>c.id===selected.conversionId
    );

    const line=req.lines.find(
     l=>l.variantId===selected.variantId
    );

    if(
     !definition?.active||
     !definition.unit.active||
     definition.variantId!==selected.variantId||
     !line||
     definition.baseQuantity<1
    ){
     throw new ConflictException(
      'Active variant-specific unit conversion required'
     );
    }

    if(assortmentQuantities.has(selected.variantId)){
     throw new ConflictException(
      'Do not combine assortment and unit conversion on the same line'
     );
    }

    const baseUnits=
     definition.baseQuantity*selected.packQuantity;

    if(
     !Number.isSafeInteger(baseUnits)||
     baseUnits!==line.quantity
    ){
     throw new ConflictException(
      'Converted base units must equal approved requisition quantity'
     );
    }

    conversionsByVariant.set(selected.variantId,{
     conversionId:definition.id,
     packQuantity:selected.packQuantity,
     baseQuantity:definition.baseQuantity,
     unitCode:definition.unit.code
    });
   }

   let total=new Prisma.Decimal(0);
   let maximumLeadTime=0;

   const prepared=req.lines.map(line=>{

    const variant=byVariant.get(line.variantId);

    if(!variant?.active||!variant.product.active){
     throw new ConflictException(
      'Inactive requisition variant: '+line.skuSnapshot
     );
    }

    const itemClass=variant.product.enterpriseItemClass;

    const eligible=
     destinationChannel!=='NON_TRADE'
      ?['FOOTWEAR','ACCESSORY'].includes(itemClass)
      :req.purpose==='CAPITAL_EQUIPMENT'
       ?itemClass==='FIXED_ASSET'
       :['PACKAGING','CONSUMABLE'].includes(itemClass);

    if(!eligible){
     throw new ConflictException(
      'Item classification conflicts with purchase purpose'
     );
    }

    const rate=contract.lines
     .filter(r=>
      r.variantId===line.variantId&&
      r.minimumQuantity<=line.quantity
     )
     .sort((a,b)=>b.minimumQuantity-a.minimumQuantity)[0];

    if(!rate){
     throw new ConflictException(
      'Contract MOQ or pricing unavailable: '+variant.sku
     );
    }

    if(
     rate.orderMultiple<1||
     line.quantity%rate.orderMultiple!==0
    ){
     throw new ConflictException(
      'Contract order multiple not satisfied: '+variant.sku
     );
    }

    if(rate.unitCost.lte(0)){
     throw new ConflictException(
      'Invalid contract unit cost'
     );
    }

    total=total.plus(rate.unitCost.mul(line.quantity));

    maximumLeadTime=Math.max(
     maximumLeadTime,
     rate.leadTimeDays,
     contract.supplier.leadTimeDays
    );

    return {line,variant,rate};
   });

   if(
    total.lt(contract.minimumOrderValue)||
    total.lt(contract.supplier.minimumOrderValue)
   ){
    throw new ConflictException(
     'Minimum commercial order value not satisfied'
    );
   }

   if(total.gt(req.estimatedTotal)){
    throw new ConflictException(
     'Contract value exceeds approved requisition amount'
    );
   }

   if(total.lte(0)||total.gt('9999999999.99')){
    throw new ConflictException(
     'Purchase order value outside supported limits'
    );
   }

   const loose=frozenPlan?.loose??req.lines.flatMap(line=>{

    if(conversionsByVariant.has(line.variantId)){
     return [];
    }

    const quantity=line.quantity-
     (assortmentQuantities.get(line.variantId)??0);

    const variant=byVariant.get(line.variantId);

    if(!variant||quantity<1)return [];

    return [{
     ...cartonIdentity(variant),
     quantity
    }];
   });

   const cartonComposition=cartonGroups.length
    ?priceCartonComposition(
      {groups:cartonGroups,loose},
      prepared.map(entry=>({
       variantId:entry.variant.id,
       unitCost:entry.rate.unitCost
      }))
     )
    :null;

   if(
    frozenPlan&&
    (
     !cartonComposition||
     !new Prisma.Decimal(cartonComposition.total).eq(total)
    )
   ){
    throw new ConflictException(
     'Approved carton commercial value reconciliation failed'
    );
   }

   const preparedPacks=
    cartonComposition?.groups.flatMap(group=>
     group.assortmentId?[{
      assortmentId:group.assortmentId,
      packQuantity:group.packQuantity,
      packSnapshot:json({
       code:group.code,
       name:group.name,
       version:group.version,
       productId:group.productId,
       policy:group.policy,
       minimumPacks:group.minimumPacks,
       pairsPerCarton:group.pairsPerCarton,
       unitCostPerCarton:group.unitCostPerCarton,
       total:group.total,
       lines:group.lines.map(line=>({
        ...line,
        quantityPerPack:line.quantityPerCarton
       }))
      })
     }]:[]
    )??[];

   const orderId=randomUUID();

   await tx.purchaseOrder.create({
    data:{
     id:orderId,
     supplierId:contract.supplierId,
     warehouseId:req.destinationLocationId,
     reference:'PO-'+randomUUID(),
     status:'DRAFT',
     notes:explanation
    }
   });

   for(const pack of preparedPacks){

    await tx.procurementOrderPack.create({
     data:{
      orderId,
      ...pack
     }
    });
   }

   for(const entry of prepared){

    const {line,variant,rate}=entry;

    const conversion=conversionsByVariant.get(variant.id);

    const allocations=cartonGroups.flatMap(group=>
     group.lines
      .filter(item=>item.variantId===variant.id)
      .map(item=>({
       groupId:group.groupId,
       assortmentId:group.assortmentId,
       kind:group.kind,
       packQuantity:group.packQuantity,
       quantityPerCarton:item.quantityPerCarton,
       totalQuantity:item.totalQuantity
      }))
    );

    const allocated=assortmentQuantities.get(variant.id)??0;

    const single=allocations.length===1&&
     allocated===line.quantity
      ?allocations[0]:undefined;

    const orderedPacks=conversion?.packQuantity
     ??single?.packQuantity
     ??line.quantity;

    const baseUnitsPerPack=conversion?.baseQuantity
     ??single?.quantityPerCarton
     ??1;

    if(
     orderedPacks*baseUnitsPerPack!==line.quantity
    ){
     throw new ConflictException(
      'Purchase pack quantity reconciliation failed'
     );
    }

    const orderLine=await tx.purchaseOrderLine.create({
     data:{
      orderId,
      variantId:variant.id,
      orderedQty:line.quantity,
      unitCost:rate.unitCost
     }
    });

    await tx.procurementOrderLineTerms.create({
     data:{
      orderLineId:orderLine.id,
      contractLineId:rate.id,
      unitConversionId:conversion?.conversionId,
      orderedPacks,
      baseUnitsPerPack,
      orderedBaseUnits:line.quantity,
      unitCostSnapshot:rate.unitCost,
      skuSnapshot:variant.sku,
      productSnapshot:variant.product.title,
      sizeSnapshot:variant.size,
      colorSnapshot:variant.color,
      commercialSnapshot:json({
       minimumQuantity:rate.minimumQuantity,
       orderMultiple:rate.orderMultiple,
       leadTimeDays:rate.leadTimeDays,
       quantityBasis:conversion
        ?'UNIT_CONVERSION'
        :single
         ?single.kind==='CUSTOM'
          ?'CUSTOM_CARTON'
          :'ASSORTMENT'
         :allocated>0
          ?'MIXED_CARTON_BASE_UNIT'
          :'BASE_UNIT',
       unitCode:conversion?.unitCode??null,
       assortmentId:single?.assortmentId??null,
       cartonAllocations:allocations,
       looseBaseUnits:conversion
        ?0:line.quantity-allocated,
       orderedPacks,
       baseUnitsPerPack,
       pricingBasis:'BASE_UNIT'
      })
     }
    });
   }

   const execution=await tx.procurementOrderExecution.create({
    data:{
     orderId,
     requestId,
     contractId,
     purpose:req.purpose,
     destinationChannel,
     merchandiseTotal:total,
     approvedTotal:req.estimatedTotal,
     paymentDays:contract.paymentDays,
     advancePercentage:contract.advancePercentage,
     rebatePercentage:contract.rebatePercentage,
     promisedDeliveryAt:new Date(
      now.getTime()+maximumLeadTime*86400000
     ),
     commercialSnapshot:json({
      requisitionId:req.id,
      requisitionVersion:req.version,
      contractCode:contract.code,
      contractVersion:contract.version,
      supplierId:contract.supplierId,
      supplierName:contract.supplier.name,
      createdById:user.id,
      reason:explanation,
      quantityBasis:'BASE_UNIT',
      purchaseConfiguration,
      packCount:preparedPacks.length,
      ...(cartonComposition?{cartonComposition}:{}),
      conversionCount:requestedConversions.length,
      advancePaid:false,
      rebateRecognized:false
     })
    }
   });

   const updated=await tx.procurementRequisition.updateMany({
    where:{
     id,
     status:'APPROVED',
     purchaseOrderId:null,
     version:req.version
    },
    data:{
     purchaseOrderId:orderId,
     status:'CONVERTED',
     version:{increment:1}
    }
   });

   if(updated.count!==1){
    throw new ConflictException(
     'Requisition changed during conversion'
    );
   }

   await audit(
    tx,user,'PROCUREMENT_ORDER_PREPARED',
    orderId,execution
   );

   return execution;
  });
 }

 @Post('orders/:id/approve')
 @Roles(...APPROVE)
 async approve(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);

  return this.transact(async tx=>{

   await lock(tx,'procurement-order:'+uuid(id));

   const order=await this.load(tx,id,user);
   const execution=order.execution;

   if(this.isRetailDirect(order)){
    throw new ConflictException('Use the owner Approve & issue action for a retail direct purchase');
   }

   const snapshot=execution.commercialSnapshot as
    Record<string,unknown>;

   if(
    snapshot.createdById===user.id||
    order.procurementRequisition?.requestedById===user.id
   ){
    throw new ForbiddenException(
     'Independent purchase order approval required'
    );
   }

   if(
    execution.status!=='PREPARED'||
    order.status!=='DRAFT'||
    execution.version!==expected
   ){
    throw new ConflictException(
     'Purchase order state or version changed'
    );
   }

   if(
    !order.supplier.active||
    order.supplier.procurementBlocked
   ){
    throw new ConflictException(
     'Supplier is not eligible'
    );
   }

   const total=order.lines.reduce(
    (sum,line)=>sum.plus(
     line.unitCost.mul(line.orderedQty)
    ),
    new Prisma.Decimal(0)
   );

   if(
    !total.eq(execution.merchandiseTotal)||
    total.gt(execution.approvedTotal)||
    !order.lines.length||
    order.lines.some(l=>!l.procurementTerms)
   ){
    throw new ConflictException(
     'Commercial snapshot integrity exception'
    );
   }

   const updated=await tx.procurementOrderExecution.update({
    where:{id:execution.id},
    data:{
     status:'APPROVED',
     approvedById:user.id,
     approvedAt:new Date(),
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_ORDER_APPROVED',
    order.id,{reason:explanation,version:updated.version}
   );

   return updated;
  });
 }

 @Post('orders/:id/issue')
 @Roles(...APPROVE)
 async issue(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);

  return this.transact(async tx=>{

   await lock(tx,'procurement-order:'+uuid(id));

   const order=await this.load(tx,id,user);
   const execution=order.execution;
   if(this.isRetailDirect(order)){
    throw new ConflictException('Retail purchase issuance is controlled by its direct-purchase authorization');
   }

   if(
    execution.status!=='APPROVED'||
    execution.version!==expected||
    order.status!=='DRAFT'||
    !execution.approvedById
   ){
    throw new ConflictException(
     'Approved purchase order required'
    );
   }

   if(
    !order.supplier.active||
    order.supplier.procurementBlocked
   ){
    throw new ConflictException(
     'Supplier blocked or inactive'
    );
   }

   const contract=execution.contractId
    ?await tx.procurementRateContract.findUnique({
      where:{id:execution.contractId}
     })
    :null;

   const now=new Date();

   if(
    !contract||
    contract.status!=='ACTIVE'||
    contract.startsAt>now||
    contract.endsAt<=now
   ){
    throw new ConflictException(
     'Commercial contract is no longer active'
    );
   }

   await tx.purchaseOrder.update({
    where:{id:order.id},
    data:{status:'SUBMITTED'}
   });

   const updated=await tx.procurementOrderExecution.update({
    where:{id:execution.id},
    data:{
     status:'ISSUED',
     issuedById:user.id,
     issuedAt:now,
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_ORDER_ISSUED',
    order.id,{reason:explanation,version:updated.version}
   );

   return updated;
  });
 }

 @Post('orders/:id/cancel')
 @Roles(...APPROVE)
 async cancel(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);

  return this.transact(async tx=>{

   await lock(tx,'procurement-order:'+uuid(id));

   const order=await this.load(tx,id,user);
   const execution=order.execution;
   const retail=this.isRetailDirect(order);
   if(retail){
    this.requireRetailActor(user);
    const snapshot=execution.commercialSnapshot as Record<string,unknown>;
    if(!user.roles.includes('SUPER_ADMIN')&&snapshot.createdById!==user.id){
     throw new ForbiddenException('Purchase creator or owner required');
    }
    const [receipts,invoices,claims]=await Promise.all([
     tx.procurementGoodsReceipt.count({where:{orderId:order.id}}),
     tx.procurementSupplierInvoice.count({where:{orderId:order.id}}),
     tx.procurementSupplierClaim.count({where:{orderId:order.id}})
    ]);
    if(receipts||invoices||claims)throw new ConflictException('Purchase has receiving or supplier evidence; use controlled resolution');
   }
   if(
    !(retail?['PREPARED','ISSUED']:['PREPARED','APPROVED']).includes(execution.status)||
    execution.version!==expected||
    order.status!==(retail&&execution.status==='ISSUED'?'SUBMITTED':'DRAFT')||
    order.lines.some(l=>l.receivedQty!==0)
   ){
    throw new ConflictException('Purchase order cannot be cancelled in its current state');
   }

   await tx.purchaseOrder.update({
    where:{id:order.id},
    data:{status:'CANCELLED'}
   });

   const updated=await tx.procurementOrderExecution.update({
    where:{id:execution.id},
    data:{
     status:'CANCELLED',
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_ORDER_CANCELLED',
    order.id,{reason:explanation,version:updated.version}
   );

   return updated;
  });
 }


 // R12_CONTROLLED_GOODS_RECEIPT

 private quantity(value:unknown,allowZero=false):number{
  if(
   typeof value!=='number'||
   !Number.isSafeInteger(value)||
   value<(allowZero?0:1)||
   value>1000000
  ){
   throw new BadRequestException('Invalid quantity');
  }
  return value;
 }

 private document(value:unknown):string{
  if(
   typeof value!=='string'||
   !value.trim()||
   value.trim().length>160
  ){
   throw new BadRequestException(
    'Document reference required, maximum 160 characters'
   );
  }
  return value.trim();
 }

 private amount(value:unknown):Prisma.Decimal{
  if(
   typeof value!=='string'||
   !/^\d{1,10}(\.\d{1,2})?$/.test(value)
  ){
   throw new BadRequestException('Invalid monetary amount');
  }

  const amount=new Prisma.Decimal(value);

  if(amount.lte(0)){
   throw new BadRequestException('Positive amount required');
  }

  return amount;
 }

 private async receipt(
  tx:Tx,
  id:string,
  user:Principal
 ){
  const receipt=await tx.procurementGoodsReceipt.findUnique({
   where:{id:uuid(id)},
   include:{
    lines:{include:{orderLine:true}},
    qualityReviews:true,
    landedCosts:true,
    barcodeJobs:true
   }
  });

  if(!receipt){
   throw new NotFoundException('Goods receipt not found');
  }

  const order=await this.load(tx,receipt.orderId,user);

  return {receipt,order};
 }

 @Get('orders/:id/receipts')
 @Roles(...READ,'FINANCE_MANAGER','FINANCE_OFFICER')
 async receipts(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){
  return this.transact(async tx=>{

   const order=await this.load(tx,id,user);

   return tx.procurementGoodsReceipt.findMany({
    where:{orderId:order.id},
    include:{
     lines:true,
     qualityReviews:true,
     landedCosts:true,
     barcodeJobs:true
    },
    orderBy:{createdAt:'desc'},
    take:500
   });
  });
 }

 @Post('orders/:id/receipts')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
 async createReceipt(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  const requestId=uuid(body?.requestId);
  const supplierDocument=this.document(body?.supplierDocument);
  const notes=reason(body?.notes);

  if(
   !Array.isArray(body?.lines)||
   body.lines.length<1||
   body.lines.length>500
  ){
   throw new BadRequestException(
    'One to 500 receipt lines required'
   );
  }

  const requested=body.lines.map((line:any)=>({
   orderLineId:uuid(line?.orderLineId),
   deliveredQty:this.quantity(line?.deliveredQty)
  })) as {orderLineId:string;deliveredQty:number}[];

  if(
   new Set(requested.map(l=>l.orderLineId)).size
    !==requested.length
  ){
   throw new BadRequestException('Duplicate receipt lines');
  }

  return this.transact(tx=>this.createReceiptTx(tx,id,requestId,supplierDocument,notes,requested,user));
 }

 private async createReceiptTx(
  tx:Tx,id:string,requestId:string,supplierDocument:string,notes:string,
  requested:{orderLineId:string;deliveredQty:number}[],user:Principal
 ){

   await lock(tx,'procurement-order:'+id);
   await lock(tx,'procurement-receipt-request:'+requestId);

   const order=await this.load(tx,id,user);

   const prior=await tx.procurementGoodsReceipt.findUnique({
    where:{requestId},
    include:{lines:true}
   });

   if(prior){

    if(
     prior.orderId!==id||
     prior.createdById!==user.id||
     prior.supplierDocument!==supplierDocument||
     prior.notes!==notes||
     prior.lines.length!==requested.length||
     !requested.every(line=>prior.lines.some(p=>
      p.orderLineId===line.orderLineId&&
      p.deliveredQty===line.deliveredQty
     ))
    ){
     throw new ConflictException(
      'Receipt request identifier already used'
     );
    }

    return prior;
   }

   if(
    !['ISSUED','PARTIALLY_RECEIVED'].includes(
     order.execution.status
    )||
    order.status!=='SUBMITTED'
   ){
    throw new ConflictException(
     'Purchase order is not open for receiving'
    );
   }

   const warehouse=await tx.location.findUnique({
    where:{id:order.warehouseId}
   });

   if(!warehouse?.active||warehouse.type!=='WAREHOUSE'){
    throw new ConflictException(
     'Receiving warehouse is inactive'
    );
   }

   const existing=await tx.procurementGoodsReceiptLine.findMany({
    where:{
     receipt:{
      orderId:id,
      status:{in:['DRAFT','QC_PENDING','QC_COMPLETE']}
     }
    }
   });

   const lines=requested.map(line=>{

    const original=order.lines.find(
     l=>l.id===line.orderLineId
    );

    if(!original||!original.procurementTerms){
     throw new BadRequestException(
      'Receipt line does not belong to controlled order'
     );
    }

    const pending=existing
     .filter(l=>l.orderLineId===original.id)
     .reduce((sum,l)=>sum+l.deliveredQty,0);

    if(
     line.deliveredQty>
      original.orderedQty-original.receivedQty-pending
    ){
     throw new ConflictException(
      'Delivery exceeds unreceived purchase quantity'
     );
    }

    return {
     orderLineId:original.id,
     deliveredQty:line.deliveredQty,
     unitCostSnapshot:
      original.procurementTerms.unitCostSnapshot
    };
   });

   const receipt=await tx.procurementGoodsReceipt.create({
    data:{
     requestId,
     receiptNumber:'GRN-'+randomUUID(),
     orderId:id,
     supplierDocument,
     status:'QC_PENDING',
     arrivedAt:new Date(),
     createdById:user.id,
     notes,
     lines:{create:lines}
    },
    include:{lines:true}
   });

   await audit(
    tx,user,'PROCUREMENT_RECEIPT_REGISTERED',
    receipt.id,receipt
   );

   return receipt;
 }

 @Post('orders/:id/retail-receive')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
 async receiveRetail(@Param('id') rawId:string,@Body() body:any,@CurrentUser() user:Principal){
  this.requireRetailActor(user);
  if(body?.confirmGoodCondition!==true)throw new BadRequestException('Physically count and confirm good-condition stock');
  const id=uuid(rawId);
  const requestId=uuid(body?.requestId);
  const supplierDocument=this.document(body?.supplierDocument);
  const notes=reason(body?.notes);
  if(!Array.isArray(body?.lines)||body.lines.length<1||body.lines.length>500){
   throw new BadRequestException('One to 500 receipt lines required');
  }
  const requested=body.lines.map((l:any)=>({
   orderLineId:uuid(l?.orderLineId),deliveredQty:this.quantity(l?.deliveredQty)
  })) as {orderLineId:string;deliveredQty:number}[];
  if(new Set(requested.map(l=>l.orderLineId)).size!==requested.length){
   throw new BadRequestException('Duplicate receipt lines');
  }
  return this.transact(async tx=>{
   await lock(tx,'procurement-order:'+id);
   await lock(tx,'procurement-receipt-request:'+requestId);
   const order=await this.load(tx,id,user);
   if(!this.isRetailDirect(order))throw new ConflictException('Routine receipt is available for direct purchases only');
   const prior=await tx.procurementGoodsReceipt.findUnique({where:{requestId}});
   const receipt=await this.createReceiptTx(tx,id,requestId,supplierDocument,notes,requested,user);
   if(prior){
    const evidence=await tx.auditLog.findFirst({where:{
     action:'PROCUREMENT_RETAIL_RECEIPT_POSTED',entityId:receipt.id,actorId:user.id
    }});
    if(receipt.status==='POSTED'&&receipt.postedById===user.id&&evidence)return receipt;
    throw new ConflictException('Existing receipt requires controlled review');
   }
   for(const line of receipt.lines){
    const review=await tx.procurementQualityReview.create({data:{
     requestId:randomUUID(),receiptId:receipt.id,receiptLineId:line.id,
     inspectedQty:line.deliveredQty,acceptedQty:line.deliveredQty,rejectedQty:0,quarantinedQty:0,
     reason:notes,inspectedById:user.id
    }});
    await tx.procurementGoodsReceiptLine.update({where:{id:line.id},data:{acceptedQty:line.deliveredQty}});
    await audit(tx,user,'PROCUREMENT_QUALITY_REVIEW',receipt.id,review);
   }
   const confirmed=await tx.procurementGoodsReceipt.update({where:{id:receipt.id},data:{
    status:'QC_COMPLETE',version:{increment:1}
   }});
   const posted=await this.postReceiptTx(tx,receipt.id,confirmed.version,notes,user,true);
   await audit(tx,user,'PROCUREMENT_RETAIL_RECEIPT_POSTED',receipt.id,{
    orderId:id,requestId,authorization:'RETAIL_PHYSICAL_CONFIRMATION',supplierDocument,notes,
    quantities:requested,paymentAuthorized:false
   });
   return posted;
  });
 }

 @Post('receipts/:id/quality')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
 async inspectReceipt(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  const requestId=uuid(body?.requestId);
  const receiptLineId=uuid(body?.receiptLineId);
  const acceptedQty=this.quantity(body?.acceptedQty,true);
  const rejectedQty=this.quantity(body?.rejectedQty,true);
  const quarantinedQty=this.quantity(body?.quarantinedQty,true);
  const explanation=reason(body?.reason);

  return this.transact(async tx=>{

   await lock(tx,'procurement-receipt:'+uuid(id));

   const {receipt}=await this.receipt(tx,id,user);

   await lock(tx,'procurement-quality-request:'+requestId);

   const prior=await tx.procurementQualityReview.findUnique({
    where:{requestId}
   });

   if(prior){

    if(
     prior.receiptId!==receipt.id||
     prior.receiptLineId!==receiptLineId||
     prior.inspectedById!==user.id||
     prior.acceptedQty!==acceptedQty||
     prior.rejectedQty!==rejectedQty||
     prior.quarantinedQty!==quarantinedQty||
     prior.reason!==explanation
    ){
     throw new ConflictException(
      'Quality request identifier already used'
     );
    }

    return prior;
   }

   if(receipt.status!=='QC_PENDING'){
    throw new ConflictException(
     'Receipt is not awaiting quality inspection'
    );
   }

   if(receipt.createdById===user.id){
    throw new ForbiddenException(
     'Independent quality inspection required'
    );
   }

   const line=receipt.lines.find(
    l=>l.id===receiptLineId
   );

   if(!line){
    throw new BadRequestException('Invalid receipt line');
   }

   if(receipt.qualityReviews.some(
    r=>r.receiptLineId===receiptLineId
   )){
    throw new ConflictException(
     'Receipt line already inspected'
    );
   }

   if(
    acceptedQty+rejectedQty+quarantinedQty
     !==line.deliveredQty
   ){
    throw new BadRequestException(
     'Quality quantities must equal delivered quantity'
    );
   }

   const review=await tx.procurementQualityReview.create({
    data:{
     requestId,
     receiptId:receipt.id,
     receiptLineId,
     inspectedQty:line.deliveredQty,
     acceptedQty,
     rejectedQty,
     quarantinedQty,
     reason:explanation,
     inspectedById:user.id
    }
   });

   await tx.procurementGoodsReceiptLine.update({
    where:{id:receiptLineId},
    data:{
     acceptedQty,
     rejectedQty,
     quarantinedQty
    }
   });

   const complete=receipt.lines.every(l=>
    l.id===receiptLineId||
    receipt.qualityReviews.some(
     r=>r.receiptLineId===l.id
    )
   );

   await tx.procurementGoodsReceipt.update({
    where:{id:receipt.id},
    data:{
     status:complete?'QC_COMPLETE':'QC_PENDING',
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_QUALITY_REVIEW',
    receipt.id,review
   );

   return review;
  });
 }

 @Post('receipts/:id/landed-costs')
 @Roles('SUPER_ADMIN','PROCUREMENT_MANAGER')
 async addLandedCost(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  const requestId=uuid(body?.requestId);
  const amount=this.amount(body?.amount);
  const documentRef=this.document(body?.documentRef);
  const description=reason(body?.description);

  const types=[
   'FREIGHT','CUSTOMS','LOADING','INSURANCE',
   'PACKAGING','HANDLING','OTHER'
  ] as const;

  type CostType=typeof types[number];

  if(!types.includes(body?.type)){
   throw new BadRequestException('Invalid landed cost type');
  }

  const type=body.type as CostType;

  return this.transact(async tx=>{

   await lock(tx,'procurement-receipt:'+uuid(id));

   const {receipt}=await this.receipt(tx,id,user);

   await lock(tx,'procurement-cost-request:'+requestId);

   const prior=await tx.procurementLandedCost.findUnique({
    where:{requestId}
   });

   if(prior){

    if(
     prior.receiptId!==receipt.id||
     prior.createdById!==user.id||
     prior.type!==type||
     !prior.amount.eq(amount)||
     prior.documentRef!==documentRef||
     prior.description!==description
    ){
     throw new ConflictException(
      'Landed cost request identifier already used'
     );
    }

    return prior;
   }

   if(
    !['QC_PENDING','QC_COMPLETE'].includes(receipt.status)
   ){
    throw new ConflictException(
     'Posted or cancelled receipt cannot receive new costs'
    );
   }

   if(receipt.landedCosts.some(c=>
    c.type===type&&c.documentRef===documentRef
   )){
    throw new ConflictException(
     'Duplicate landed cost document'
    );
   }

   const cost=await tx.procurementLandedCost.create({
    data:{
     requestId,
     receiptId:receipt.id,
     type,
     amount,
     documentRef,
     description,
     createdById:user.id
    }
   });

   await tx.procurementGoodsReceipt.update({
    where:{id:receipt.id},
    data:{version:{increment:1}}
   });

   await audit(
    tx,user,'PROCUREMENT_LANDED_COST_REGISTERED',
    receipt.id,cost
   );

   return cost;
  });
 }

 @Post('receipts/:id/post')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
 async postReceipt(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);

  return this.transact(tx=>this.postReceiptTx(tx,id,expected,explanation,user));
 }

 private async postReceiptTx(
  tx:Tx,id:string,expected:number,explanation:string,user:Principal,routineRetail=false
 ){

   const initial=await tx.procurementGoodsReceipt.findUnique({
    where:{id:uuid(id)},
    select:{orderId:true}
   });

   if(!initial){
    throw new NotFoundException('Goods receipt not found');
   }

   await lock(tx,'procurement-order:'+initial.orderId);
   await lock(tx,'procurement-receipt:'+uuid(id));

   const {receipt,order}=await this.receipt(tx,id,user);

   if(receipt.status==='POSTED'){
    if(receipt.postedById!==user.id){
     throw new ConflictException('Receipt already posted');
    }
    return receipt;
   }

   if(
    receipt.status!=='QC_COMPLETE'||
    receipt.version!==expected||
    !['ISSUED','PARTIALLY_RECEIVED'].includes(
     order.execution.status
    )||
    order.status!=='SUBMITTED'
   ){
    throw new ConflictException(
     'Receipt or purchase order state changed'
    );
   }

   if(routineRetail){
    this.requireRetailActor(user);
    if(!this.isRetailDirect(order)||receipt.createdById!==user.id||receipt.landedCosts.length||
       !receipt.lines.length||receipt.lines.some(l=>l.acceptedQty!==l.deliveredQty||l.rejectedQty!==0||l.quarantinedQty!==0)||
       receipt.qualityReviews.some(r=>r.inspectedById!==user.id)){
     throw new ConflictException('Routine retail receipt requires verified good stock without discrepancies or landed costs');
    }
   }else if(receipt.createdById===user.id){
    throw new ForbiddenException('Independent receipt posting required');
   }

   const warehouse=await tx.location.findUnique({
    where:{id:order.warehouseId}
   });

   if(!warehouse?.active||warehouse.type!=='WAREHOUSE'){
    throw new ConflictException(
     'Receiving warehouse is inactive'
    );
   }

   await this.assertProcurementPeriodOpen(
    tx,order.warehouseId,new Date()
   );

   const sorted=[...receipt.lines].sort(
    (a,b)=>a.orderLine.variantId.localeCompare(
     b.orderLine.variantId
    )
   );

   if(!sorted.length){
    throw new ConflictException('Receipt contains no lines');
   }

   for(const line of sorted){

    const reviews=receipt.qualityReviews.filter(
     r=>r.receiptLineId===line.id
    );

    if(
     reviews.length!==1||
     reviews[0].inspectedQty!==line.deliveredQty||
     reviews[0].acceptedQty!==line.acceptedQty||
     reviews[0].rejectedQty!==line.rejectedQty||
     reviews[0].quarantinedQty!==line.quarantinedQty||
     line.acceptedQty+
      line.rejectedQty+
      line.quarantinedQty!==line.deliveredQty||
     line.orderLine.orderId!==order.id||
     !line.unitCostSnapshot.eq(line.orderLine.unitCost)
    ){
     throw new ConflictException(
      'Receipt quality or commercial integrity exception'
     );
    }

    if(
     line.deliveredQty>
      line.orderLine.orderedQty-line.orderLine.receivedQty
    ){
     throw new ConflictException(
      'Receipt exceeds outstanding order quantity'
     );
    }
   }

   const landedTotal=receipt.landedCosts.reduce(
    (sum,c)=>sum.plus(c.amount),
    new Prisma.Decimal(0)
   );

   const inventoryValue=sorted.reduce(
    (sum,l)=>sum.plus(
     l.unitCostSnapshot.mul(
      l.acceptedQty+l.quarantinedQty
     )
    ),
    new Prisma.Decimal(0)
   );

   if(landedTotal.gt(0)&&inventoryValue.lte(0)){
    throw new ConflictException(
     'Landed costs require retained inventory'
    );
   }

   const retained=sorted.filter(
    l=>l.acceptedQty+l.quarantinedQty>0
   );

   const allocations=new Map<string,Prisma.Decimal>();

   let allocated=new Prisma.Decimal(0);

   for(let i=0;i<retained.length;i++){

    const line=retained[i];

    const value=line.unitCostSnapshot.mul(
     line.acceptedQty+line.quarantinedQty
    );

    const share=i===retained.length-1
     ?landedTotal.minus(allocated)
     :landedTotal.mul(value)
       .div(inventoryValue)
       .toDecimalPlaces(2,Prisma.Decimal.ROUND_DOWN);

    allocations.set(line.id,share);
    allocated=allocated.plus(share);
   }

   for(const line of sorted){

    const variantId=line.orderLine.variantId;

    await lock(tx,order.warehouseId+':'+variantId);

    const variant=await tx.productVariant.findUnique({
     where:{id:variantId},
     include:{product:true}
    });

    if(!variant?.active||!variant.product.active){
     throw new ConflictException(
      'Inactive receipt variant'
     );
    }

    const channel=order.execution.destinationChannel;

    const tradeEligible=[
     'FOOTWEAR','ACCESSORY'
    ].includes(variant.product.enterpriseItemClass);

    if(
     channel==='NON_TRADE'
      ?tradeEligible
      :!tradeEligible
    ){
     throw new ConflictException(
      'Receipt classification conflicts with stock channel'
     );
    }

    const quantity=line.acceptedQty+line.quarantinedQty;

    const landed=allocations.get(line.id)
     ??new Prisma.Decimal(0);

    await tx.procurementGoodsReceiptLine.update({
     where:{id:line.id},
     data:{landedCostAllocated:landed}
    });

    if(quantity>0){

     await tx.stockBalance.upsert({
      where:{
       locationId_variantId:{
        locationId:order.warehouseId,
        variantId
       }
      },
      create:{
       locationId:order.warehouseId,
       variantId,
       onHand:quantity,
       quarantined:line.quarantinedQty
      },
      update:{
       onHand:{increment:quantity},
       quarantined:{increment:line.quarantinedQty},
       version:{increment:1}
      }
     });

     await tx.stockMovement.create({
      data:{
       locationId:order.warehouseId,
       variantId,
       type:'SUPPLIER_RECEIPT',
       quantityDelta:quantity,
       referenceType:'PURCHASE_ORDER',
       referenceId:order.id,
       idempotencyKey:
        'procurement-grn:'+receipt.id+':'+line.id,
       actorId:user.id,
       metadata:json({
        receiptId:receipt.id,
        receiptLineId:line.id,
        goodQty:line.acceptedQty,
        damagedQty:line.quarantinedQty,
        rejectedQty:line.rejectedQty,
        channel,
        acquisitionUnitCost:
         line.unitCostSnapshot.toFixed(2),
        landedCostAllocated:landed.toFixed(2),
        retainedAcquisitionValue:
         line.unitCostSnapshot.mul(quantity).toFixed(2),
        retainedLandedValue:
         line.unitCostSnapshot.mul(quantity)
          .plus(landed).toFixed(2)
       })
      }
     });

     if(channel!=='RETAIL'&&line.acceptedQty>0){

      await tx.enterpriseChannelStock.upsert({
       where:{
        locationId_variantId_channel:{
         locationId:order.warehouseId,
         variantId,
         channel
        }
       },
       create:{
        locationId:order.warehouseId,
        variantId,
        channel,
        allocated:line.acceptedQty
       },
       update:{
        allocated:{increment:line.acceptedQty},
        version:{increment:1}
       }
      });

      await tx.enterpriseChannelMovement.create({
       data:{
        locationId:order.warehouseId,
        variantId,
        channel,
        type:'RECEIPT_ALLOCATION',
        allocatedDelta:line.acceptedQty,
        reservedDelta:0,
        referenceType:'PROCUREMENT_RECEIPT',
        referenceId:receipt.id,
        idempotencyKey:
         'procurement-allocation:'+receipt.id+':'+line.id,
        actorId:user.id,
        reason:explanation
       }
      });
     }

     if(line.acceptedQty>0&&variant.barcode){

      await tx.procurementBarcodeJob.create({
       data:{
        requestId:randomUUID(),
        receiptId:receipt.id,
        receiptLineId:line.id,
        skuSnapshot:variant.sku,
        barcodeSnapshot:variant.barcode,
        labelQuantity:line.acceptedQty,
        createdById:user.id
       }
      });
     }
    }

    // Rejected goods do not satisfy the purchase commitment.
    // They remain eligible for replacement delivery.

    await tx.purchaseOrderLine.update({
     where:{id:line.orderLineId},
     data:{receivedQty:{increment:quantity}}
    });
   }

   const updatedLines=await tx.purchaseOrderLine.findMany({
    where:{orderId:order.id}
   });

   const complete=updatedLines.every(
    l=>l.receivedQty===l.orderedQty
   );

   await tx.purchaseOrder.update({
    where:{id:order.id},
    data:{
     status:complete?'RECEIVED':'SUBMITTED',
     ...(complete?{receivedAt:new Date()}:{})
    }
   });

   await tx.procurementOrderExecution.update({
    where:{id:order.execution.id},
    data:{
     status:complete?'RECEIVED':'PARTIALLY_RECEIVED',
     version:{increment:1}
    }
   });

   const posted=await tx.procurementGoodsReceipt.update({
    where:{id:receipt.id},
    data:{
     status:'POSTED',
     postedById:user.id,
     postedAt:new Date(),
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_RECEIPT_POSTED',
    receipt.id,{
     reason:explanation,
     orderId:order.id,
     landedTotal:landedTotal.toFixed(2),
     inventoryValue:inventoryValue.toFixed(2),
     destinationChannel:order.execution.destinationChannel,
     orderComplete:complete,
     ...(routineRetail?{authorization:'RETAIL_PHYSICAL_CONFIRMATION'}:{}),
     accountingPosted:false
    }
   );

   return posted;
 }

 @Get('barcode-jobs')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
 async barcodeJobs(@CurrentUser() user:Principal){

  return this.db.procurementBarcodeJob.findMany({
   where:{
    receipt:{
     status:'POSTED',
     ...(user.roles.includes('SUPER_ADMIN')
      ?{}
      :{order:{warehouseId:{in:user.locations}}})
    }
   },
   orderBy:{createdAt:'desc'},
   take:500
  });
 }

 // R14D3_OPERATIONAL_CONTROLS

 private async confirmedBarcodeQuantity(
  tx:Tx,
  jobId:string,
  requiredQuantity:number
 ):Promise<number>{

  const records=await tx.auditLog.findMany({
   where:{
    entityType:'PROCUREMENT_EXECUTION',
    entityId:jobId,
    action:'PROCUREMENT_BARCODE_BATCH_CONFIRMED'
   },
   select:{after:true}
  });

  let total=0;
  const versions=new Set<number>();

  for(const record of records){

   const evidence=record.after as Record<string,unknown>|null;

   const quantity=evidence?.quantity;
   const previousVersion=evidence?.previousVersion;

   if(
    typeof quantity!=='number'||
    !Number.isSafeInteger(quantity)||
    quantity<1||
    quantity>500||
    evidence?.operatorConfirmed!==true||
    evidence?.recordedJobQuantity!==requiredQuantity||
    typeof previousVersion!=='number'||
    !Number.isSafeInteger(previousVersion)||
    previousVersion<0||
    versions.has(previousVersion)
   ){
    throw new ConflictException(
     'Invalid barcode print evidence. Administrative reconciliation required.'
    );
   }

   versions.add(previousVersion);
   total+=quantity;

   if(!Number.isSafeInteger(total)||total>requiredQuantity){
    throw new ConflictException(
     'Historical print quantity exceeds job quantity. Reconciliation required.'
    );
   }

  }

  return total;

 }

 // R14B4_PRINT_BATCH_AUDIT
 @Post('barcode-jobs/:id/print-batches')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
 async recordBarcodePrintBatch(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  const expected=version(body?.expectedVersion);
  const quantity=body?.quantity;
  const reason=typeof body?.reason==='string'
   ?body.reason.trim():'';

  if(
   !Number.isSafeInteger(quantity)||
   quantity<1||quantity>500
  ){
   throw new BadRequestException(
    'Print batch quantity must be between 1 and 500'
   );
  }

  return this.transact(async tx=>{

   await lock(tx,'procurement-barcode:'+uuid(id));

   const job=await tx.procurementBarcodeJob.findUnique({
    where:{id:uuid(id)},
    include:{receipt:{include:{order:true}}}
   });

   if(!job){
    throw new NotFoundException('Barcode job not found');
   }

   assertLocation(user,job.receipt.order.warehouseId);

   if(
    !['PENDING','PRINTED'].includes(job.status)||
    job.receipt.status!=='POSTED'||
    job.version!==expected
   ){
    throw new ConflictException('Barcode job state changed');
   }

   if(quantity>job.labelQuantity){
    throw new BadRequestException(
     'Batch exceeds recorded job quantity'
    );
   }

   const reprint=job.status==='PRINTED';

   if(!reprint){

    const confirmed=await this.confirmedBarcodeQuantity(
     tx,job.id,job.labelQuantity
    );

    if(confirmed+quantity>job.labelQuantity){
     throw new ConflictException(
      'Batch exceeds remaining unconfirmed quantity: '+
      (job.labelQuantity-confirmed)
     );
    }

   }

   if(reprint&&(reason.length<5||reason.length>500)){
    throw new BadRequestException(
     'A reprint reason of 5-500 characters is required'
    );
   }

   const updated=await tx.procurementBarcodeJob.update({
    where:{id:job.id},
    data:{version:{increment:1}}
   });

   await audit(
    tx,user,
    reprint
     ?'PROCUREMENT_BARCODE_REPRINT_CONFIRMED'
     :'PROCUREMENT_BARCODE_BATCH_CONFIRMED',
    job.id,{
     quantity,
     reason:reason.slice(0,500),
     operatorConfirmed:true,
     recordedJobQuantity:job.labelQuantity,
     barcode:job.barcodeSnapshot,
     sku:job.skuSnapshot,
     previousVersion:expected
    }
   );

   return updated;

  });

 }

 @Post('barcode-jobs/:id/printed')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
 async markBarcodePrinted(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  const expected=version(body?.expectedVersion);

  return this.transact(async tx=>{

   await lock(tx,'procurement-barcode:'+uuid(id));

   const job=await tx.procurementBarcodeJob.findUnique({
    where:{id:uuid(id)},
    include:{receipt:{include:{order:true}}}
   });

   if(!job){
    throw new NotFoundException('Barcode job not found');
   }

   assertLocation(user,job.receipt.order.warehouseId);

   if(job.status==='PRINTED')return job;

   if(
    job.status!=='PENDING'||
    job.version!==expected||
    job.receipt.status!=='POSTED'
   ){
    throw new ConflictException('Barcode job state changed');
   }

   const confirmed=await this.confirmedBarcodeQuantity(
    tx,job.id,job.labelQuantity
   );

   if(confirmed!==job.labelQuantity){
    throw new ConflictException(
     'Record all physical print batches before completing this job. Remaining: '+
     (job.labelQuantity-confirmed)
    );
   }

   const updated=await tx.procurementBarcodeJob.update({
    where:{id:job.id},
    data:{
     status:'PRINTED',
     printedAt:new Date(),
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_BARCODE_PRINT_CONFIRMED',
    job.id,{
     labelQuantity:job.labelQuantity,
     operatorConfirmed:true
    }
   );

   return updated;
  });
 }



 // R12_PROCUREMENT_COMMERCIAL_MATCHING

 private nonNegativeAmount(value:unknown):Prisma.Decimal{

  if(
   typeof value!=='string'||
   !/^\d{1,10}(\.\d{1,2})?$/.test(value)
  ){
   throw new BadRequestException(
    'Valid non-negative monetary amount required'
   );
  }

  return new Prisma.Decimal(value);
 }

 private commercialDate(value:unknown):Date{

  if(typeof value!=='string'){
   throw new BadRequestException('Valid document date required');
  }

  const date=new Date(value);

  if(
   !Number.isFinite(date.getTime())||
   date.getTime()>Date.now()
  ){
   throw new BadRequestException(
    'Invalid or future document date'
   );
  }

  return date;
 }

 private boundedAmount(value:Prisma.Decimal){

  if(value.lt(0)||value.gt('9999999999.99')){
   throw new BadRequestException(
    'Amount exceeds supported financial limits'
   );
  }

  return value;
 }

 private async loadInvoice(
  tx:Tx,
  id:string,
  user:Principal
 ){

  const invoice=await tx.procurementSupplierInvoice.findUnique({
   where:{id:uuid(id)},
   include:{
    lines:{include:{orderLine:true}},
    matches:true,
    supplier:true
   }
  });

  if(!invoice){
   throw new NotFoundException(
    'Supplier invoice not found'
   );
  }

  const order=await this.load(
   tx,invoice.orderId,user
  );

  if(invoice.supplierId!==order.supplierId){
   throw new ConflictException(
    'Invoice supplier integrity exception'
   );
  }

  return {invoice,order};
 }

 @Get('orders/:id/invoices')
 @Roles(
  'SUPER_ADMIN',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 async supplierInvoices(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){

  return this.transact(async tx=>{

   const order=await this.load(tx,id,user);

   return tx.procurementSupplierInvoice.findMany({
    where:{orderId:order.id},
    include:{
     lines:true,
     matches:true
    },
    orderBy:{createdAt:'desc'},
    take:500
   });
  });
 }

 @Post('orders/:id/invoices')
 @Roles(
  'SUPER_ADMIN',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 async registerSupplierInvoice(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  const requestId=uuid(body?.requestId);

  const invoiceNumber=this.document(
   body?.invoiceNumber
  ).toUpperCase();

  const invoiceDate=this.commercialDate(
   body?.invoiceDate
  );

  const documentReference=this.document(
   body?.documentReference
  );

  const taxTotal=this.nonNegativeAmount(
   body?.taxTotal??'0'
  );

  const discountTotal=this.nonNegativeAmount(
   body?.discountTotal??'0'
  );

  if(
   !Array.isArray(body?.lines)||
   body.lines.length<1||
   body.lines.length>500
  ){
   throw new BadRequestException(
    'One to 500 invoice lines required'
   );
  }

  const requested=body.lines.map((line:any)=>({

   orderLineId:uuid(line?.orderLineId),

   quantity:this.quantity(line?.quantity),

   unitCost:this.amount(line?.unitCost)

  })) as {
   orderLineId:string;
   quantity:number;
   unitCost:Prisma.Decimal;
  }[];

  if(
   new Set(requested.map(l=>l.orderLineId)).size
    !==requested.length
  ){
   throw new BadRequestException(
    'Duplicate invoice order lines'
   );
  }

  return this.transact(async tx=>{

   await lock(tx,'procurement-order:'+id);

   await lock(
    tx,'procurement-invoice-request:'+requestId
   );

   const order=await this.load(tx,id,user);

   const prior=await tx.procurementSupplierInvoice.findUnique({
    where:{requestId},
    include:{lines:true}
   });

   if(prior){

    if(
     prior.orderId!==id||
     prior.createdById!==user.id||
     prior.invoiceNumber!==invoiceNumber||
     prior.invoiceDate.getTime()!==invoiceDate.getTime()||
     prior.documentReference!==documentReference||
     !prior.taxTotal.eq(taxTotal)||
     !prior.discountTotal.eq(discountTotal)||
     prior.lines.length!==requested.length||
     !requested.every(l=>prior.lines.some(p=>
      p.orderLineId===l.orderLineId&&
      p.quantity===l.quantity&&
      p.unitCost.eq(l.unitCost)
     ))
    ){
     throw new ConflictException(
      'Invoice request identifier already used'
     );
    }

    return prior;
   }

   if(
    ![
     'ISSUED',
     'PARTIALLY_RECEIVED',
     'RECEIVED'
    ].includes(order.execution.status)
   ){
    throw new ConflictException(
     'Purchase order is not eligible for invoicing'
    );
   }

   await lock(
    tx,
    'procurement-supplier-invoice:'+
    order.supplierId+':'+invoiceNumber
   );

   const duplicate=await tx.procurementSupplierInvoice.findFirst({
    where:{
     supplierId:order.supplierId,
     invoiceNumber:{
      equals:invoiceNumber,
      mode:'insensitive'
     }
    }
   });

   if(duplicate){
    throw new ConflictException(
     'Supplier invoice number already registered'
    );
   }

   let merchandiseTotal=new Prisma.Decimal(0);

   const lines=requested.map(line=>{

    const original=order.lines.find(
     l=>l.id===line.orderLineId
    );

    if(!original||!original.procurementTerms){
     throw new BadRequestException(
      'Invoice line does not belong to purchase order'
     );
    }

    const lineTotal=this.boundedAmount(
     line.unitCost.mul(line.quantity)
    );

    merchandiseTotal=merchandiseTotal.plus(lineTotal);

    return {
     orderLineId:line.orderLineId,
     quantity:line.quantity,
     unitCost:line.unitCost,
     lineTotal
    };
   });

   this.boundedAmount(merchandiseTotal);

   if(discountTotal.gt(merchandiseTotal)){
    throw new BadRequestException(
     'Discount exceeds merchandise value'
    );
   }

   const invoiceTotal=this.boundedAmount(
    merchandiseTotal.plus(taxTotal).minus(discountTotal)
   );

   if(invoiceTotal.lte(0)){
    throw new BadRequestException(
     'Invoice total must be positive'
    );
   }

   const invoice=await tx.procurementSupplierInvoice.create({
    data:{
     requestId,
     supplierId:order.supplierId,
     orderId:id,
     invoiceNumber,
     invoiceDate,
     merchandiseTotal,
     taxTotal,
     discountTotal,
     invoiceTotal,
     documentReference,
     status:'MATCH_PENDING',
     createdById:user.id,
     lines:{create:lines}
    },
    include:{lines:true}
   });

   await audit(
    tx,user,'PROCUREMENT_SUPPLIER_INVOICE_REGISTERED',
    invoice.id,invoice
   );

   return invoice;
  });
 }

 @Post('invoices/:id/match')
 @Roles(
  'SUPER_ADMIN',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 async matchSupplierInvoice(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  const requestId=uuid(body?.requestId);
  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);

  return this.transact(async tx=>{

   const initial=await tx.procurementSupplierInvoice.findUnique({
    where:{id},
    select:{orderId:true}
   });

   if(!initial){
    throw new NotFoundException(
     'Supplier invoice not found'
    );
   }

   await lock(
    tx,'procurement-order:'+initial.orderId
   );

   await lock(tx,'procurement-invoice:'+id);

   await lock(
    tx,'procurement-match-request:'+requestId
   );

   const {invoice,order}=await this.loadInvoice(
    tx,id,user
   );

   const prior=await tx.procurementInvoiceMatch.findUnique({
    where:{requestId}
   });

   if(prior){

    const evidence=prior.evidence as
     Record<string,unknown>;

    if(
     prior.invoiceId!==id||
     prior.reviewedById!==user.id||
     evidence.reason!==explanation||
     evidence.invoiceVersion!==expected
    ){
     throw new ConflictException(
      'Match request identifier already used'
     );
    }

    return prior;
   }

   const retailInvoice=this.isRetailDirect(order);
   const retailSelfMatch=invoice.createdById===user.id&&retailInvoice&&this.retailActor(user);
   if(invoice.createdById===user.id&&!retailSelfMatch){
    throw new ForbiddenException('Independent invoice matching required');
   }

   if(
    !['MATCH_PENDING','EXCEPTION'].includes(invoice.status)||
    invoice.version!==expected
   ){
    throw new ConflictException(
     'Invoice state or version changed'
    );
   }

   if(
    ![
     'ISSUED',
     'PARTIALLY_RECEIVED',
     'RECEIVED'
    ].includes(order.execution.status)
   ){
    throw new ConflictException(
     'Purchase order is not eligible for matching'
    );
   }

   await this.assertProcurementPeriodOpen(
    tx,order.warehouseId,invoice.invoiceDate
   );

   if(!invoice.lines.length){
    throw new ConflictException(
     'Invoice has no commercial lines'
    );
   }

   const receipts=await tx.procurementGoodsReceiptLine.findMany({
    where:{
     receipt:{
      orderId:order.id,
      status:'POSTED'
     }
    },
    select:{
     orderLineId:true,
     acceptedQty:true,
      dispositions:{
       where:{type:'ACCEPT_QUARANTINE'},
       select:{quantity:true}
      },
     rejectedQty:true,
     quarantinedQty:true
    }
   });

   const matchedLines=await tx.procurementSupplierInvoiceLine.findMany({
    where:{
     invoice:{
      orderId:order.id,
      status:'MATCHED',
      id:{not:id}
     }
    },
    select:{
     orderLineId:true,
     quantity:true
    }
   });

   let expectedAmount=new Prisma.Decimal(0);
   let actualMerchandise=new Prisma.Decimal(0);
   let quantityVariance=0;

   let quantityMismatch=false;
   let priceMismatch=false;
   let receiptIncomplete=false;

   const evidenceLines=[];

   for(const line of invoice.lines){

    const original=order.lines.find(
     l=>l.id===line.orderLineId
    );

    if(!original||!original.procurementTerms){
     throw new ConflictException(
      'Invoice commercial snapshot missing'
     );
    }

    const rate=original.procurementTerms.unitCostSnapshot;

    if(!rate.eq(original.unitCost)){
     throw new ConflictException(
      'Purchase order rate snapshot mismatch'
     );
    }

    const accepted=receipts
     .filter(r=>r.orderLineId===original.id)
     .reduce(
       (sum,r)=>sum+r.acceptedQty+
        r.dispositions.reduce(
         (released,d)=>released+d.quantity,0
        ),
       0
      );

    const alreadyMatched=matchedLines
     .filter(r=>r.orderLineId===original.id)
     .reduce((sum,r)=>sum+r.quantity,0);

    if(
     accepted>original.orderedQty||
     alreadyMatched>accepted
    ){
     throw new ConflictException(
      'Cumulative invoice entitlement integrity exception'
     );
    }

    const available=accepted-alreadyMatched;

    const remainingOrder=
     original.orderedQty-alreadyMatched;

    const excess=Math.max(
     0,line.quantity-available
    );

    if(line.quantity>remainingOrder){
     quantityMismatch=true;
    }

    if(line.quantity>available){
     receiptIncomplete=true;
    }

    if(!line.unitCost.eq(rate)){
     priceMismatch=true;
    }

    quantityVariance+=excess;

    expectedAmount=expectedAmount.plus(
     rate.mul(line.quantity)
    );

    actualMerchandise=actualMerchandise.plus(
     line.unitCost.mul(line.quantity)
    );

    evidenceLines.push({
     orderLineId:line.orderLineId,
     sku:original.procurementTerms.skuSnapshot,
     orderedQty:original.orderedQty,
     acceptedQty:accepted,
     previouslyMatchedQty:alreadyMatched,
     matchableQty:available,
     invoicedQty:line.quantity,
     excessQty:excess,
     expectedUnitCost:rate.toFixed(2),
     invoicedUnitCost:line.unitCost.toFixed(2),
     priceVariance:line.unitCost.minus(rate).toFixed(2)
    });
   }

   this.boundedAmount(expectedAmount);

   // Tax and discount approval is intentionally deferred
   // to the authoritative financial accounting workflow.

   const requiresTaxReview=invoice.taxTotal.gt(0);

   const requiresDiscountReview=invoice.discountTotal.gt(0);

   // R12_F5C_COMMERCIAL_AMOUNT_MATCH
   // Operational matching does not authorize tax recovery,
   // purchase discount accounting or supplier payment.

   const amountMismatch=
    !actualMerchandise.eq(invoice.merchandiseTotal)||
    !expectedAmount.eq(invoice.merchandiseTotal)||
    !invoice.invoiceTotal.eq(
     expectedAmount.plus(invoice.taxTotal)
      .minus(invoice.discountTotal)
    );

   const exceptions=[
    quantityMismatch,
    priceMismatch,
    receiptIncomplete,
    amountMismatch
   ].filter(Boolean).length;

   const result:
    |'MATCHED'
    |'QUANTITY_MISMATCH'
    |'PRICE_MISMATCH'
    |'AMOUNT_MISMATCH'
    |'RECEIPT_INCOMPLETE'
    |'MULTIPLE_EXCEPTIONS'
    =exceptions===0
     ?'MATCHED'
     :exceptions>1
      ?'MULTIPLE_EXCEPTIONS'
      :quantityMismatch
       ?'QUANTITY_MISMATCH'
       :priceMismatch
        ?'PRICE_MISMATCH'
        :receiptIncomplete
         ?'RECEIPT_INCOMPLETE'
         :'AMOUNT_MISMATCH';

   const retailException=retailInvoice&&(result!=='MATCHED'||requiresTaxReview||requiresDiscountReview);
   if(retailException&&!user.roles.includes('SUPER_ADMIN')){
    throw new ConflictException('Owner review required: receipt, price, tax or discount exception on this supplier invoice');
   }

   const match=await tx.procurementInvoiceMatch.create({
    data:{
     requestId,
     invoiceId:id,
     result,
     expectedAmount,
     invoicedAmount:invoice.invoiceTotal,
     quantityVariance,
     amountVariance:
      invoice.invoiceTotal.minus(expectedAmount),
     reviewedById:user.id,
     evidence:json({
      reason:explanation,
      invoiceVersion:expected,
      orderId:order.id,
      lines:evidenceLines,
      requiresTaxReview,
      requiresDiscountReview,
      quantityMismatch,
      priceMismatch,
      receiptIncomplete,
      amountMismatch,
      ...(retailSelfMatch?{reviewMode:retailException?'RETAIL_OWNER_EXCEPTION_REVIEW':'RETAIL_EXACT_MATCH_BY_OPERATOR'}:{}),
      financialAuthorization:false,
      paymentAuthorized:false
     })
    }
   });

   await tx.procurementSupplierInvoice.update({
    where:{id},
    data:{
     status:result==='MATCHED'
      ?'MATCHED'
      :'EXCEPTION',
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_INVOICE_MATCH_RECORDED',
    id,match
   );

   return match;
  });
 }

 @Post('invoices/:id/cancel')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async cancelSupplierInvoice(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);

  return this.transact(async tx=>{

   const initial=await tx.procurementSupplierInvoice.findUnique({
    where:{id:uuid(id)},
    select:{orderId:true}
   });

   if(!initial){
    throw new NotFoundException('Invoice not found');
   }

   await lock(tx,'procurement-order:'+initial.orderId);

   await lock(tx,'procurement-invoice:'+uuid(id));

   const {invoice}=await this.loadInvoice(tx,id,user);

   if(
    ![
     'REGISTERED',
     'MATCH_PENDING',
     'EXCEPTION'
    ].includes(invoice.status)||
    invoice.version!==expected
   ){
    throw new ConflictException(
     'Matched invoices require financial correction'
    );
   }

   const updated=await tx.procurementSupplierInvoice.update({
    where:{id:invoice.id},
    data:{
     status:'CANCELLED',
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_INVOICE_CANCELLED',
    invoice.id,{reason:explanation}
   );

   return updated;
  });
 }

 // ==========================================================
 // SUPPLIER CLAIMS
 // ==========================================================

 @Get('orders/:id/claims')
 async supplierClaims(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){

  return this.transact(async tx=>{

   const order=await this.load(tx,id,user);

   return tx.procurementSupplierClaim.findMany({
    where:{orderId:order.id},
    include:{lines:true},
    orderBy:{createdAt:'desc'},
    take:500
   });
  });
 }

 @Post('orders/:id/claims')
 @Roles(
  'SUPER_ADMIN',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER',
  'WAREHOUSE_MANAGER'
 )
 async createSupplierClaim(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  const requestId=uuid(body?.requestId);
  const explanation=reason(body?.reason);

  const type=body?.type;

  if(
   type!=='DEFECT'&&
   type!=='WRONG_ITEM'&&
   type!=='PURCHASE_RETURN'
  ){
   throw new BadRequestException(
    'Unsupported supplier claim type'
   );
  }

  if(
   !Array.isArray(body?.lines)||
   body.lines.length<1||
   body.lines.length>500
  ){
   throw new BadRequestException(
    'One to 500 claim lines required'
   );
  }

  const requested=body.lines.map((line:any)=>({

   receiptLineId:uuid(line?.receiptLineId),

   quantity:this.quantity(line?.quantity)

  })) as {
   receiptLineId:string;
   quantity:number;
  }[];

  if(
   new Set(requested.map(l=>l.receiptLineId)).size
    !==requested.length
  ){
   throw new BadRequestException(
    'Duplicate claim receipt lines'
   );
  }

  return this.transact(async tx=>{

   await lock(tx,'procurement-order:'+id);

   await lock(
    tx,'procurement-claim-request:'+requestId
   );

   const order=await this.load(tx,id,user);

   const prior=await tx.procurementSupplierClaim.findUnique({
    where:{requestId},
    include:{lines:true}
   });

   if(prior){

    if(
     prior.orderId!==id||
     prior.createdById!==user.id||
     prior.type!==type||
     prior.reason!==explanation||
     prior.lines.length!==requested.length||
     !requested.every(l=>prior.lines.some(p=>
      p.receiptLineId===l.receiptLineId&&
      p.quantity===l.quantity
     ))
    ){
     throw new ConflictException(
      'Claim request identifier already used'
     );
    }

    return prior;
   }

   const lines=[];

   let claimedAmount=new Prisma.Decimal(0);

   for(const item of requested){

    const receiptLine=await tx.procurementGoodsReceiptLine.findUnique({
     where:{id:item.receiptLineId},
     include:{
      receipt:true,
      orderLine:true
     }
    });

    if(
     !receiptLine||
     receiptLine.receipt.orderId!==id||
     receiptLine.orderLine.orderId!==id||
     receiptLine.receipt.status!=='POSTED'
    ){
     throw new ConflictException(
      'Claim requires a posted receipt from this order'
     );
    }

    await lock(
     tx,'procurement-disposition-line:'+item.receiptLineId
    );

    const returnClaim=type==='PURCHASE_RETURN';

    if(returnClaim){

     if(!['ISSUED','PARTIALLY_RECEIVED','RECEIVED']
       .includes(order.execution.status)){
      throw new ConflictException(
       'Purchase order is not eligible for physical return'
      );
     }

     const matched=await tx.procurementSupplierInvoice.count({
      where:{
       orderId:id,
       status:'MATCHED'
      }
     });

     if(matched>0){
      throw new ConflictException(
       'Matched invoices require financial correction before return'
      );
     }
    }

    const existing=await tx.procurementSupplierClaimLine.aggregate({
     where:{
      receiptLineId:item.receiptLineId,
      claim:{
       type:returnClaim
        ?'PURCHASE_RETURN'
        :{in:['DEFECT','WRONG_ITEM']},
       status:returnClaim
        ?{in:['OPEN','APPROVED','RETURN_PENDING']}
        :{notIn:['CANCELLED','REJECTED']}
      }
     },
     _sum:{quantity:true}
    });

    const disposed=returnClaim
     ?await tx.procurementDisposition.aggregate({
       where:{receiptLineId:item.receiptLineId},
       _sum:{quantity:true}
      })
     :null;

    const previouslyClaimed=existing._sum.quantity??0;

    const remaining=returnClaim
     ?receiptLine.quarantinedQty-
       (disposed?._sum.quantity??0)-
       previouslyClaimed
     :receiptLine.rejectedQty-previouslyClaimed;

    if(item.quantity>remaining){
     throw new ConflictException(
      'Claim exceeds remaining receipt entitlement'
     );
    }

    const unitCost=receiptLine.unitCostSnapshot;

    const amount=this.boundedAmount(
     unitCost.mul(item.quantity)
    );

    claimedAmount=claimedAmount.plus(amount);

    lines.push({
     receiptLineId:item.receiptLineId,
     quantity:item.quantity,
     unitCost,
     claimedAmount:amount
    });
   }

   this.boundedAmount(claimedAmount);

   const claim=await tx.procurementSupplierClaim.create({
    data:{
     requestId,
     claimNumber:'CLM-'+randomUUID(),
     supplierId:order.supplierId,
     orderId:id,
     type,
     claimedAmount,
     reason:explanation,
     createdById:user.id,
     lines:{create:lines}
    },
    include:{lines:true}
   });

   await audit(
    tx,user,'PROCUREMENT_SUPPLIER_CLAIM_CREATED',
    claim.id,claim
   );

   return claim;
  });
 }

 @Post('claims/:id/decision')
 @Roles('SUPER_ADMIN','PROCUREMENT_MANAGER')
 async decideSupplierClaim(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);
  const decision=body?.decision;

  if(decision!=='APPROVE'&&decision!=='REJECT'){
   throw new BadRequestException(
    'Valid claim decision required'
   );
  }

  return this.transact(async tx=>{

   const initial=await tx.procurementSupplierClaim.findUnique({
    where:{id}
   });

   if(!initial){
    throw new NotFoundException('Supplier claim not found');
   }

   await lock(
    tx,'procurement-order:'+initial.orderId
   );

   await lock(tx,'procurement-claim:'+id);

   const claim=await tx.procurementSupplierClaim.findUnique({
    where:{id}
   });

   if(!claim){
    throw new NotFoundException('Supplier claim not found');
   }

   await this.load(tx,claim.orderId,user);

   if(claim.createdById===user.id){
    throw new ForbiddenException(
     'Independent claim decision required'
    );
   }

   if(
    claim.status!=='OPEN'||
    claim.version!==expected
   ){
    throw new ConflictException(
     'Claim state or version changed'
    );
   }

   const updated=await tx.procurementSupplierClaim.update({
    where:{id},
    data:{
     status:decision==='APPROVE'
      ?'APPROVED'
      :'REJECTED',
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_CLAIM_DECISION',
    id,{
     decision,
     reason:explanation,
     previousVersion:expected
    }
   );

   return updated;
  });
 }

 @Post('claims/:id/acknowledge')
 @Roles('SUPER_ADMIN','PROCUREMENT_MANAGER')
 async acknowledgeSupplierClaim(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);

  const supplierReference=this.document(
   body?.supplierReference
  );

  return this.transact(async tx=>{

   const initial=await tx.procurementSupplierClaim.findUnique({
    where:{id}
   });

   if(!initial){
    throw new NotFoundException('Supplier claim not found');
   }

   await lock(
    tx,'procurement-order:'+initial.orderId
   );

   await lock(tx,'procurement-claim:'+id);

   const claim=await tx.procurementSupplierClaim.findUnique({
    where:{id}
   });

   if(!claim){
    throw new NotFoundException('Supplier claim not found');
   }

   await this.load(tx,claim.orderId,user);

   if(
    (claim.type==='PURCHASE_RETURN'?claim.status!=='RETURNED':claim.status!=='APPROVED')||
    claim.version!==expected
   ){
    throw new ConflictException(
     'Approved claim required'
    );
   }

   const updated=await tx.procurementSupplierClaim.update({
    where:{id},
    data:{
     status:'SUPPLIER_ACCEPTED',
     supplierReference,
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_CLAIM_SUPPLIER_ACKNOWLEDGED',
    id,{
     supplierReference,
     reason:explanation,
     operatorRecorded:true,
     financialSettlement:false,
     inventoryMovement:false
    }
   );

   return updated;
  });
 }

 // ==========================================================
 // UNPOSTED RECEIPT CANCELLATION
 // ==========================================================

 @Post('receipts/:id/cancel')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
 async cancelReceipt(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);

  return this.transact(async tx=>{

   const initial=await tx.procurementGoodsReceipt.findUnique({
    where:{id},
    select:{orderId:true}
   });

   if(!initial){
    throw new NotFoundException(
     'Goods receipt not found'
    );
   }

   await lock(
    tx,'procurement-order:'+initial.orderId
   );

   await lock(tx,'procurement-receipt:'+id);

   const {receipt}=await this.receipt(tx,id,user);

   if(
    ![
     'DRAFT',
     'QC_PENDING',
     'QC_COMPLETE'
    ].includes(receipt.status)||
    receipt.version!==expected
   ){
    throw new ConflictException(
     'Posted receipts require corrective transactions'
    );
   }

   if(receipt.createdById===user.id){
    throw new ForbiddenException(
     'Independent receipt cancellation required'
    );
   }

   const cancelled=await tx.procurementGoodsReceipt.update({
    where:{id},
    data:{
     status:'CANCELLED',
     version:{increment:1}
    }
   });

   await audit(
    tx,user,'PROCUREMENT_RECEIPT_CANCELLED',
    id,{
     reason:explanation,
     retainedQualityReviews:
      receipt.qualityReviews.length,
     retainedLandedCosts:
      receipt.landedCosts.length,
     inventoryMovement:false
    }
   );

   return cancelled;
  });
 }



 // R12_PROCUREMENT_EXECUTION_DISCOVERY

 private async assertProcurementPeriodOpen(
  tx:Tx,
  locationId:string,
  effectiveAt:Date
 ){

  await tx.$executeRaw`
   LOCK TABLE "FinancePeriodLock" IN SHARE MODE
  `;

  const closed=await tx.financePeriodLock.findFirst({
   where:{
    locationId,
    periodStart:{lte:effectiveAt},
    periodEnd:{gt:effectiveAt}
   },
   select:{id:true}
  });

  if(closed){
   throw new ConflictException(
    'Procurement transaction belongs to a locked financial period'
   );
  }
 }

 @Get('session')
 @Roles(...READ,'FINANCE_MANAGER','FINANCE_OFFICER')
 async executionSession(@CurrentUser() user:Principal){

  return {
   roles:user.roles,
   locations:user.locations,
   currency:'PKR',
   canConvert:WRITE.some(r=>user.roles.includes(r)),
   canApprove:APPROVE.some(r=>user.roles.includes(r)),
   canReceive:user.roles.some(r=>
    ['SUPER_ADMIN','WAREHOUSE_MANAGER'].includes(r)
   ),
   canMatch:user.roles.some(r=>
    ['SUPER_ADMIN','FINANCE_MANAGER','FINANCE_OFFICER'].includes(r)
   ),
   paymentEnabled:false,
   cartonPurchasingEnabled:true,
   unitConversionsEnabled:true,
   quarantineDispositionEnabled:true,
   supplierReturnEnabled:true
  };
 }

 @Get('purchase-configuration')
 @Roles(...WRITE)
 async purchaseConfiguration(@CurrentUser() user:Principal){

  const [assortments,conversions]=await Promise.all([

   this.db.enterpriseAssortment.findMany({
    where:{
     active:true,
     product:{active:true},
     policy:{in:['FULL_ASSORTMENT','FULL_CARTON']}
    },
    include:{
     product:{
      select:{id:true,title:true,enterpriseItemClass:true}
     },
     lines:{
      include:{
       variant:{
        select:{
         id:true,sku:true,size:true,color:true,active:true
        }
       }
      }
     }
    },
    orderBy:{code:'asc'},
    take:1001
   }),

   this.db.enterpriseUnitConversion.findMany({
    where:{
     active:true,
     unit:{active:true},
     variant:{
      active:true,
      product:{active:true}
     }
    },
    include:{
     unit:true,
     variant:{
      select:{id:true,sku:true,size:true,color:true}
     }
    },
    take:5001
   })
  ]);

  if(assortments.length>1000||conversions.length>5000){
   throw new ConflictException(
    'Purchase configuration exceeds supported discovery limit'
   );
  }

  return {
   assortments,
   conversions,
   quantityBasis:'BASE_UNIT',
   pricingBasis:'BASE_UNIT'
  };
 }

 @Get('supplier-performance')
 @Roles(...WRITE,'FINANCE_MANAGER','FINANCE_OFFICER')
 async supplierPerformance(@CurrentUser() user:Principal){

  return this.transact(async tx=>{

   const orders=await tx.purchaseOrder.findMany({
    where:{
     procurementExecution:{
      is:{
       status:{
        in:[
         'ISSUED',
         'PARTIALLY_RECEIVED',
         'RECEIVED',
         'CLOSED'
        ]
       }
      }
     },
     ...(user.roles.includes('SUPER_ADMIN')
      ?{}
      :{warehouseId:{in:user.locations}})
    },
    include:{
     supplier:{
      select:{id:true,code:true,name:true}
     },
     procurementExecution:true,
     lines:true,
     procurementReceipts:{
      where:{status:'POSTED'},
      include:{lines:true}
     },
     procurementInvoices:{
      select:{status:true}
     },
     procurementClaims:{
      select:{status:true,claimedAmount:true}
     }
    },
    take:5001
   });

   if(orders.length>5000){
    throw new ConflictException(
     'Supplier performance requires a narrower reporting period'
    );
   }

   const groups=new Map<string,{
    supplierId:string;
    supplierCode:string;
    supplierName:string;
    orders:number;
    orderedQty:number;
    acceptedQty:number;
    deliveredQty:number;
    rejectedQty:number;
    quarantinedQty:number;
    completedOrders:number;
    deliveryEvaluated:number;
    onTimeOrders:number;
    registeredInvoices:number;
    matchedInvoices:number;
    exceptionInvoices:number;
    claims:number;
    claimedAmount:Prisma.Decimal;
   }>();

   for(const order of orders){

    const group=groups.get(order.supplierId)??{
     supplierId:order.supplierId,
     supplierCode:order.supplier.code,
     supplierName:order.supplier.name,
     orders:0,
     orderedQty:0,
     acceptedQty:0,
     deliveredQty:0,
     rejectedQty:0,
     quarantinedQty:0,
     completedOrders:0,
     deliveryEvaluated:0,
     onTimeOrders:0,
     registeredInvoices:0,
     matchedInvoices:0,
     exceptionInvoices:0,
     claims:0,
     claimedAmount:new Prisma.Decimal(0)
    };

    group.orders++;

    group.orderedQty+=order.lines.reduce(
     (sum,l)=>sum+l.orderedQty,0
    );

    for(const receipt of order.procurementReceipts){

     for(const line of receipt.lines){

      group.acceptedQty+=line.acceptedQty;
      group.deliveredQty+=line.deliveredQty;
      group.rejectedQty+=line.rejectedQty;
      group.quarantinedQty+=line.quarantinedQty;
     }
    }

    if(order.receivedAt){

     group.completedOrders++;

     if(order.procurementExecution?.promisedDeliveryAt){

      group.deliveryEvaluated++;

      if(
       order.receivedAt<=
        order.procurementExecution.promisedDeliveryAt
      ){
       group.onTimeOrders++;
      }
     }
    }

    for(const invoice of order.procurementInvoices){

     if(invoice.status==='CANCELLED')continue;

     group.registeredInvoices++;

     if(invoice.status==='MATCHED'){
      group.matchedInvoices++;
     }

     if(invoice.status==='EXCEPTION'){
      group.exceptionInvoices++;
     }
    }

    for(const claim of order.procurementClaims){

     if(
      claim.status==='CANCELLED'||
      claim.status==='REJECTED'
     )continue;

     group.claims++;

     group.claimedAmount=group.claimedAmount.plus(
      claim.claimedAmount
     );
    }

    groups.set(order.supplierId,group);
   }

   const percentage=(numerator:number,denominator:number)=>
    denominator>0
     ?Math.round(numerator/denominator*10000)/100
     :null;

   return {
    basis:'CONTROLLED_PROCUREMENT_POSTED_RECEIPTS',
    historicalLegacyOrdersIncluded:false,
    rows:[...groups.values()].map(g=>({
     ...g,
     claimedAmount:g.claimedAmount.toFixed(2),
     acceptedFulfillmentPercentage:
      percentage(g.acceptedQty,g.orderedQty),
     acceptancePercentage:
      percentage(g.acceptedQty,g.deliveredQty),
     rejectionPercentage:
      percentage(g.rejectedQty,g.deliveredQty),
     quarantinePercentage:
      percentage(g.quarantinedQty,g.deliveredQty),
     onTimeCompletionPercentage:
      percentage(g.onTimeOrders,g.deliveryEvaluated),
     invoiceMatchPercentage:
      percentage(g.matchedInvoices,g.registeredInvoices),
     invoiceExceptionPercentage:
      percentage(g.exceptionInvoices,g.registeredInvoices)
    }))
   };
  });
 }



 // R12_PROCUREMENT_QUARANTINE_DISPOSITION

 @Get('receipts/:id/dispositions')
 @Roles(...READ,'FINANCE_MANAGER','FINANCE_OFFICER')
 async receiptDispositions(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){

  return this.transact(async tx=>{

   const receipt=await tx.procurementGoodsReceipt.findUnique({
    where:{id:uuid(id)},
    include:{
     lines:{
      include:{
       dispositions:{
        orderBy:{createdAt:'asc'}
       }
      }
     }
    }
   });

   if(!receipt){
    throw new NotFoundException('Receipt not found');
   }

   await this.load(tx,receipt.orderId,user);

   return {
    receiptId:receipt.id,
    status:receipt.status,
    lines:receipt.lines.map(line=>({

     receiptLineId:line.id,
     originalQuarantine:line.quarantinedQty,

     acceptedAfterInspection:line.dispositions
      .filter(d=>d.type==='ACCEPT_QUARANTINE')
      .reduce((sum,d)=>sum+d.quantity,0),

     returnedToSupplier:line.dispositions
      .filter(d=>d.type==='RETURN_QUARANTINE')
      .reduce((sum,d)=>sum+d.quantity,0),

     remainingQuarantine:line.quarantinedQty-
      line.dispositions.reduce(
       (sum,d)=>sum+d.quantity,0
      ),

     dispositions:line.dispositions
    }))
   };
  });
 }

 @Post('receipt-lines/:id/disposition')
 @Roles('SUPER_ADMIN','PROCUREMENT_MANAGER')
 async disposeQuarantine(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  const requestId=uuid(body?.requestId);
  const quantity=this.quantity(body?.quantity);
  const explanation=reason(body?.reason);

  const type=body?.type;

  if(
   type!=='ACCEPT_QUARANTINE'&&
   type!=='RETURN_QUARANTINE'
  ){
   throw new BadRequestException(
    'Unsupported quarantine disposition'
   );
  }

  const documentReference=
   typeof body?.documentReference==='string'
    ?body.documentReference.trim()
    :'';

  if(
   documentReference.length<3||
   documentReference.length>200
  ){
   throw new BadRequestException(
    'Inspection or supplier return document reference required'
   );
  }

  return this.transact(async tx=>{

   await lock(tx,'procurement-disposition:'+requestId);
   await lock(tx,'procurement-disposition-line:'+id);

   const line=await tx.procurementGoodsReceiptLine.findUnique({
    where:{id},
    include:{
     receipt:true,
     orderLine:true,
     dispositions:true
    }
   });

   if(!line){
    throw new NotFoundException('Receipt line not found');
   }

   const order=await this.load(
    tx,line.receipt.orderId,user
   );

   const prior=await tx.procurementDisposition.findUnique({
    where:{requestId}
   });

   if(prior){

    if(
     prior.receiptLineId!==id||
     prior.actorId!==user.id||
     prior.quantity!==quantity||
     prior.type!==type||
     prior.reason!==explanation||
     prior.documentReference!==documentReference
    ){
     throw new ConflictException(
      'Disposition request identifier already used'
     );
    }

    return prior;
   }

   if(line.receipt.status!=='POSTED'){
    throw new ConflictException(
     'Only posted receipt stock may be disposed'
    );
   }

   if(
    line.receipt.createdById===user.id||
    line.receipt.postedById===user.id
   ){
    throw new ForbiddenException(
     'Independent disposition authorization required'
    );
   }

   const consumed=line.dispositions.reduce(
    (sum,d)=>sum+d.quantity,0
   );

   const reservedForReturn=
    await tx.procurementSupplierClaimLine.aggregate({
     where:{
      receiptLineId:id,
      claim:{
       type:'PURCHASE_RETURN',
       status:{in:['OPEN','APPROVED','RETURN_PENDING']}
      }
     },
     _sum:{quantity:true}
    });

   const remaining=
    line.quarantinedQty-consumed-
    (reservedForReturn._sum.quantity??0);

   if(quantity>remaining){
    throw new ConflictException(
     'Receipt quarantine entitlement exceeded'
    );
   }

   // A physical supplier return must have an
   // approved claim before stock is removed.
   // Claim-linked settlement is intentionally
   // deferred until its entitlement model is added.

   if(type==='RETURN_QUARANTINE'){
    throw new ConflictException(
     'Physical return requires claim-linked authorization; not enabled'
    );
   }

   const effectiveAt=new Date();

   await this.assertProcurementPeriodOpen(
    tx,order.warehouseId,effectiveAt
   );

   const variantId=line.orderLine.variantId;
   const locationId=order.warehouseId;
   const channel=order.execution.destinationChannel;

   await lock(tx,locationId+':'+variantId);

   await tx.$queryRaw`
    SELECT "id"
    FROM "StockBalance"
    WHERE "locationId"=${locationId}::uuid
      AND "variantId"=${variantId}::uuid
    FOR UPDATE
   `;

   const balance=await tx.stockBalance.findUnique({
    where:{
     locationId_variantId:{
      locationId,variantId
     }
    }
   });

   if(
    !balance||
    balance.quarantined<quantity||
    balance.onHand<balance.quarantined
   ){
    throw new ConflictException(
     'Physical quarantine balance is insufficient'
    );
   }

   const variant=await tx.productVariant.findUnique({
    where:{id:variantId},
    include:{product:true}
   });

   if(!variant?.active||!variant.product.active){
    throw new ConflictException(
     'Inactive inventory variant'
    );
   }

   const tradeEligible=[
    'FOOTWEAR','ACCESSORY'
   ].includes(variant.product.enterpriseItemClass);

   if(
    channel==='NON_TRADE'
     ?tradeEligible
     :!tradeEligible
   ){
    throw new ConflictException(
     'Inventory classification conflicts with receipt channel'
    );
   }

   const ownership=await tx.enterpriseChannelStock.findMany({
    where:{
     locationId,
     variantId,
     channel:{in:['WHOLESALE','NON_TRADE']}
    }
   });

   const owned=ownership.reduce(
    (sum,row)=>sum+row.allocated,0
   );

   const physicalAvailable=
    balance.onHand-
    balance.quarantined-
    balance.reservedOnline-
    balance.reservedReplenish-
    balance.reservedOffline-
    balance.safetyBuffer;

   if(
    physicalAvailable<owned||
    ownership.some(row=>
     row.reserved<0||
     row.reserved>row.allocated
    )
   ){
    throw new ConflictException(
     'Inventory ownership integrity violation'
    );
   }

   const retainedQty=
    line.acceptedQty+line.quarantinedQty;

   if(retainedQty<1){
    throw new ConflictException(
     'Invalid retained receipt quantity'
    );
   }

   const landedBefore=line.landedCostAllocated
    .mul(consumed)
    .div(retainedQty)
    .toDecimalPlaces(2);

   const landedAfter=line.landedCostAllocated
    .mul(consumed+quantity)
    .div(retainedQty)
    .toDecimalPlaces(2);

   const disposition=await tx.procurementDisposition.create({
    data:{
     requestId,
     receiptLineId:id,
     type,
     quantity,
     acquisitionValue:
      line.unitCostSnapshot.mul(quantity),
     landedValue:
      landedAfter.minus(landedBefore),
     reason:explanation,
     documentReference,
     actorId:user.id,
     createdAt:effectiveAt
    }
   });

   const changed=await tx.stockBalance.updateMany({
    where:{
     id:balance.id,
     version:balance.version,
     quarantined:{gte:quantity}
    },
    data:{
     quarantined:{decrement:quantity},
     version:{increment:1}
    }
   });

   if(changed.count!==1){
    throw new ConflictException(
     'Inventory changed during disposition'
    );
   }

   await tx.stockMovement.create({
    data:{
     locationId,
     variantId,
     type:'QUARANTINE_RELEASE',
     quantityDelta:0,
     referenceType:'PROCUREMENT_DISPOSITION',
     referenceId:disposition.id,
     idempotencyKey:
      'procurement-disposition:'+requestId,
     actorId:user.id,
     notes:explanation,
     metadata:json({
      receiptId:line.receiptId,
      receiptLineId:id,
      releasedQuantity:quantity,
      quarantinedDelta:-quantity,
      physicalQuantityDelta:0,
      destinationChannel:channel,
      documentReference
     })
    }
   });

   if(channel!=='RETAIL'){

    await tx.enterpriseChannelStock.upsert({
     where:{
      locationId_variantId_channel:{
       locationId,variantId,channel
      }
     },
     create:{
      locationId,
      variantId,
      channel,
      allocated:quantity
     },
     update:{
      allocated:{increment:quantity},
      version:{increment:1}
     }
    });

    await tx.enterpriseChannelMovement.create({
     data:{
      locationId,
      variantId,
      channel,
      type:'RECEIPT_ALLOCATION',
      allocatedDelta:quantity,
      reservedDelta:0,
      referenceType:'PROCUREMENT_DISPOSITION',
      referenceId:disposition.id,
      idempotencyKey:
       'procurement-disposition-channel:'+requestId,
      actorId:user.id,
      reason:explanation
     }
    });
   }

   if(variant.barcode){

    await tx.procurementBarcodeJob.create({
     data:{
      requestId:randomUUID(),
      receiptId:line.receiptId,
      receiptLineId:id,
      skuSnapshot:variant.sku,
      barcodeSnapshot:variant.barcode,
      labelQuantity:quantity,
      createdById:user.id
     }
    });
   }

   await audit(
    tx,user,
    'PROCUREMENT_QUARANTINE_ACCEPTED',
    disposition.id,
    disposition
   );

   return disposition;
  });
 }



 // R12_PROCUREMENT_RETURN_ELIGIBILITY

 @Get('receipt-lines/:id/return-eligibility')
 @Roles(...READ,'FINANCE_MANAGER','FINANCE_OFFICER')
 async receiptReturnEligibility(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){

  return this.transact(async tx=>{

   const line=await tx.procurementGoodsReceiptLine.findUnique({
    where:{id:uuid(id)},
    include:{
     receipt:true,
     orderLine:true,
     dispositions:true,
     claimLines:{
      include:{claim:true}
     }
    }
   });

   if(!line){
    throw new NotFoundException('Receipt line not found');
   }

   const order=await this.load(
    tx,line.receipt.orderId,user
   );

   const disposed=line.dispositions.reduce(
    (sum,d)=>sum+d.quantity,0
   );

   const remaining=Math.max(
    0,line.quarantinedQty-disposed
   );

   const balance=await tx.stockBalance.findUnique({
    where:{
     locationId_variantId:{
      locationId:order.warehouseId,
      variantId:line.orderLine.variantId
     }
    }
   });

   const matchedInvoices=
    await tx.procurementSupplierInvoice.count({
     where:{
      orderId:order.id,
      status:'MATCHED'
     }
    });

   return {
    receiptLineId:line.id,
    orderId:order.id,
    supplierId:order.supplierId,
    receiptStatus:line.receipt.status,
    orderStatus:order.execution.status,
    originalQuarantine:line.quarantinedQty,
    disposedQuantity:disposed,
    remainingQuarantine:remaining,
    physicalQuarantine:balance?.quarantined??0,
    matchedInvoices,
    eligibleQuantity:
     line.receipt.status==='POSTED'&&
     ['ISSUED','PARTIALLY_RECEIVED','RECEIVED']
      .includes(order.execution.status)&&
     matchedInvoices===0
      ?Math.min(
       remaining,
       balance?.quarantined??0
      ):0,
    existingClaims:line.claimLines.map(row=>({
     claimId:row.claimId,
     claimNumber:row.claim.claimNumber,
     type:row.claim.type,
     status:row.claim.status,
     quantity:row.quantity
    })),
    physicalReturnEnabled:true,
    reason:
     'Physical execution requires an independently approved PURCHASE_RETURN claim and current inventory entitlement.'
   };
  });
 }


 // R12_PHYSICAL_SUPPLIER_RETURN_EXECUTION

 @Post('claims/:id/execute-return')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
 async executePhysicalSupplierReturn(
  @Param('id') id:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  id=uuid(id);

  const requestId=uuid(body?.requestId);
  const expected=version(body?.expectedVersion);
  const explanation=reason(body?.reason);

  const documentReference=
   typeof body?.documentReference==='string'
    ?body.documentReference.trim()
    :'';

  if(
   documentReference.length<3||
   documentReference.length>200
  ){
   throw new BadRequestException(
    'Supplier dispatch or return document required'
   );
  }

  return this.transact(async tx=>{

   const initial=await tx.procurementSupplierClaim.findUnique({
    where:{id}
   });

   if(!initial){
    throw new NotFoundException(
     'Supplier return claim not found'
    );
   }

   await lock(tx,'procurement-order:'+initial.orderId);
   await lock(tx,'procurement-claim:'+id);
   await lock(tx,'procurement-return-request:'+requestId);

   const claim=await tx.procurementSupplierClaim.findUnique({
    where:{id},
    include:{
     lines:{
      include:{
       receiptLine:{
        include:{
         receipt:true,
         orderLine:true,
         dispositions:true
        }
       },
       physicalReturn:true
      }
     }
    }
   });

   if(!claim){
    throw new NotFoundException(
     'Supplier return claim not found'
    );
   }

   const order=await this.load(
    tx,claim.orderId,user
   );

   if(claim.type!=='PURCHASE_RETURN'){
    throw new ConflictException(
     'Physical return requires a quarantine return claim'
    );
   }

   if(claim.status==='RETURNED'){

    const prior=claim.lines.map(
     line=>line.physicalReturn
    );

    const replay=prior.some(
     row=>row?.requestId===requestId
    );

    if(
     replay&&
     prior.every(row=>
      row&&
      row.actorId===user.id&&
      row.reason===explanation&&
      row.documentReference===documentReference
     )
    ){
     return claim;
    }

    throw new ConflictException(
     'Supplier return already executed'
    );
   }

   if(
    claim.status!=='APPROVED'||
    claim.version!==expected
   ){
    throw new ConflictException(
     'Approved claim and current version required'
    );
   }

   if(claim.createdById===user.id){
    throw new ForbiddenException(
     'Independent physical return execution required'
    );
   }

   if(!['ISSUED','PARTIALLY_RECEIVED','RECEIVED']
     .includes(order.execution.status)){
    throw new ConflictException(
     'Purchase order is not eligible for return'
    );
   }

   if(
    claim.supplierId!==order.supplierId||
    claim.lines.length<1
   ){
    throw new ConflictException(
     'Invalid supplier return evidence'
    );
   }

   const matched=await tx.procurementSupplierInvoice.count({
    where:{
     orderId:order.id,
     status:'MATCHED'
    }
   });

   if(matched>0){
    throw new ConflictException(
     'Matched invoice correction required before physical return'
    );
   }

   const pendingReceipts=
    await tx.procurementGoodsReceipt.count({
     where:{
      orderId:order.id,
      status:{
       in:['DRAFT','QC_PENDING','QC_COMPLETE']
      }
     }
    });

   if(pendingReceipts>0){
    throw new ConflictException(
     'Resolve pending goods receipts before supplier return'
    );
   }

   const effectiveAt=new Date();

   await this.assertProcurementPeriodOpen(
    tx,order.warehouseId,effectiveAt
   );

   const sorted=[...claim.lines].sort(
    (a,b)=>
     a.receiptLine.orderLine.variantId.localeCompare(
      b.receiptLine.orderLine.variantId
     )||a.receiptLineId.localeCompare(b.receiptLineId)
   );

   for(const item of [...sorted].sort(
    (a,b)=>a.receiptLineId.localeCompare(b.receiptLineId)
   )){
    await lock(
     tx,'procurement-disposition-line:'+item.receiptLineId
    );
   }

   let totalAcquisition=new Prisma.Decimal(0);
   let totalLanded=new Prisma.Decimal(0);

   const evidence=[];

   for(const [index,item] of sorted.entries()){

    const line=item.receiptLine;

    if(
     line.receipt.status!=='POSTED'||
     line.receipt.orderId!==order.id||
     line.orderLine.orderId!==order.id||
     item.physicalReturn
    ){
     throw new ConflictException(
      'Invalid posted receipt return evidence'
     );
    }

    const dispositions=
     await tx.procurementDisposition.findMany({
      where:{receiptLineId:line.id}
     });

    const consumed=dispositions.reduce(
     (sum,row)=>sum+row.quantity,0
    );

    if(
     item.quantity<1||
     item.quantity>line.quarantinedQty-consumed
    ){
     throw new ConflictException(
      'Return exceeds remaining quarantine entitlement'
     );
    }

    const locationId=order.warehouseId;
    const variantId=line.orderLine.variantId;

    await lock(tx,locationId+':'+variantId);

    await tx.$queryRaw`
     SELECT "id"
     FROM "StockBalance"
     WHERE "locationId"=${locationId}::uuid
       AND "variantId"=${variantId}::uuid
     FOR UPDATE
    `;

    const balance=await tx.stockBalance.findUnique({
     where:{
      locationId_variantId:{
       locationId,variantId
      }
     }
    });

    if(
     !balance||
     balance.quarantined<item.quantity||
     balance.onHand<balance.quarantined
    ){
     throw new ConflictException(
      'Insufficient physical quarantine inventory'
     );
    }

    const retainedQty=
     line.acceptedQty+line.quarantinedQty;

    if(retainedQty<1){
     throw new ConflictException(
      'Invalid retained receipt quantity'
     );
    }

    const acquisition=this.boundedAmount(
     line.unitCostSnapshot.mul(item.quantity)
    );

    if(!acquisition.equals(item.claimedAmount)){
     throw new ConflictException(
      'Return acquisition value differs from approved claim'
     );
    }

    const landedBefore=line.landedCostAllocated
     .mul(consumed)
     .div(retainedQty)
     .toDecimalPlaces(2);

    const landedAfter=line.landedCostAllocated
     .mul(consumed+item.quantity)
     .div(retainedQty)
     .toDecimalPlaces(2);

    const landed=landedAfter.minus(landedBefore);

    const disposition=await tx.procurementDisposition.create({
     data:{
      requestId:index===0?requestId:randomUUID(),
      receiptLineId:line.id,
      claimLineId:item.id,
      type:'RETURN_QUARANTINE',
      quantity:item.quantity,
      acquisitionValue:acquisition,
      landedValue:landed,
      reason:explanation,
      documentReference,
      actorId:user.id,
      createdAt:effectiveAt
     }
    });

    const stockChanged=await tx.stockBalance.updateMany({
     where:{
      id:balance.id,
      version:balance.version,
      quarantined:{gte:item.quantity},
      onHand:{gte:item.quantity}
     },
     data:{
      onHand:{decrement:item.quantity},
      quarantined:{decrement:item.quantity},
      version:{increment:1}
     }
    });

    if(stockChanged.count!==1){
     throw new ConflictException(
      'Inventory changed during supplier return'
     );
    }

    const orderChanged=await tx.purchaseOrderLine.updateMany({
     where:{
      id:line.orderLineId,
      receivedQty:{gte:item.quantity}
     },
     data:{
      receivedQty:{decrement:item.quantity}
     }
    });

    if(orderChanged.count!==1){
     throw new ConflictException(
      'Purchase order received quantity is inconsistent'
     );
    }

    await tx.stockMovement.create({
     data:{
      locationId,
      variantId,
      type:'ADJUSTMENT',
      quantityDelta:-item.quantity,
      referenceType:'PROCUREMENT_SUPPLIER_RETURN',
      referenceId:disposition.id,
      idempotencyKey:
       'procurement-return:'+item.id,
      actorId:user.id,
      notes:explanation,
      metadata:json({
       claimId:claim.id,
       claimLineId:item.id,
       receiptId:line.receiptId,
       receiptLineId:line.id,
       quantity:item.quantity,
       quarantinedDelta:-item.quantity,
       acquisitionValue:acquisition.toFixed(2),
       landedValue:landed.toFixed(2),
       documentReference,
       financialSettlement:false
      })
     }
    });

    totalAcquisition=totalAcquisition.plus(acquisition);
    totalLanded=totalLanded.plus(landed);

    evidence.push({
     dispositionId:disposition.id,
     receiptLineId:line.id,
     quantity:item.quantity
    });
   }

   const remainingLines=await tx.purchaseOrderLine.findMany({
    where:{orderId:order.id}
   });

   const allReceived=remainingLines.every(
    line=>line.receivedQty>=line.orderedQty
   );

   const anyReceived=remainingLines.some(
    line=>line.receivedQty>0
   );

   await tx.purchaseOrder.update({
    where:{id:order.id},
    data:{
     status:allReceived?'RECEIVED':'SUBMITTED',
     receivedAt:allReceived?effectiveAt:null
    }
   });

   await tx.procurementOrderExecution.update({
    where:{orderId:order.id},
    data:{
     status:allReceived
      ?'RECEIVED'
      :anyReceived
       ?'PARTIALLY_RECEIVED'
       :'ISSUED',
     version:{increment:1}
    }
   });

   const updated=await tx.procurementSupplierClaim.update({
    where:{id:claim.id},
    data:{
     status:'RETURNED',
     version:{increment:1}
    },
    include:{lines:true}
   });

   await audit(
    tx,user,
    'PROCUREMENT_PHYSICAL_SUPPLIER_RETURN',
    claim.id,{
     requestId,
     previousVersion:expected,
     documentReference,
     reason:explanation,
     acquisitionValue:totalAcquisition.toFixed(2),
     landedValue:totalLanded.toFixed(2),
     financialSettlement:false,
     evidence
    }
   );

   return updated;
  });
 }


 // R12_PROCUREMENT_COST_EVIDENCE

 @Get('orders/:id/cost-evidence')
 @Roles(
  ...READ,
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 )
 async procurementCostEvidence(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){

  return this.transact(async tx=>{

   const order=await this.load(tx,uuid(id),user);

   const receipts=await tx.procurementGoodsReceipt.findMany({
    where:{
     orderId:order.id,
     status:'POSTED'
    },
    include:{
     lines:{
      include:{
       orderLine:true,
       dispositions:true
      }
     }
    },
    orderBy:{createdAt:'asc'}
   });

   let acquisitionTotal=new Prisma.Decimal(0);
   let landedTotal=new Prisma.Decimal(0);
   let returnedAcquisition=new Prisma.Decimal(0);
   let returnedLanded=new Prisma.Decimal(0);

   const rows=receipts.flatMap(receipt=>
    receipt.lines.map(line=>{

     const retained=
      line.acceptedQty+line.quarantinedQty;

     const released=line.dispositions
      .filter(d=>d.type==='ACCEPT_QUARANTINE')
      .reduce((sum,d)=>sum+d.quantity,0);

     const returns=line.dispositions.filter(
      d=>d.type==='RETURN_QUARANTINE'
     );

     const returned=returns.reduce(
      (sum,d)=>sum+d.quantity,0
     );

     const acquisition=
      line.unitCostSnapshot.mul(retained);

     const landed=line.landedCostAllocated;

     const returnAcquisition=returns.reduce(
      (sum,d)=>sum.plus(d.acquisitionValue),
      new Prisma.Decimal(0)
     );

     const returnLanded=returns.reduce(
      (sum,d)=>sum.plus(d.landedValue),
      new Prisma.Decimal(0)
     );

     const netQuantity=retained-returned;

     const netValue=acquisition
      .plus(landed)
      .minus(returnAcquisition)
      .minus(returnLanded);

     if(
      netQuantity<0||
      released+returned>line.quarantinedQty||
      netValue.lessThan(0)
     ){
      throw new ConflictException(
       'Procurement cost evidence is inconsistent'
      );
     }

     acquisitionTotal=acquisitionTotal.plus(acquisition);
     landedTotal=landedTotal.plus(landed);

     returnedAcquisition=
      returnedAcquisition.plus(returnAcquisition);

     returnedLanded=
      returnedLanded.plus(returnLanded);

     return {
      receiptId:receipt.id,
      receiptNumber:receipt.receiptNumber,
      receiptLineId:line.id,
      variantId:line.orderLine.variantId,
      deliveredQuantity:line.deliveredQty,
      rejectedQuantity:line.rejectedQty,
      acceptedQuantity:line.acceptedQty+released,
      remainingQuarantine:
       line.quarantinedQty-released-returned,
      returnedQuantity:returned,
      netReceivedQuantity:netQuantity,
      acquisitionUnitCost:
       line.unitCostSnapshot.toFixed(2),
      acquisitionValue:acquisition.toFixed(2),
      allocatedLandedCost:landed.toFixed(2),
      returnedAcquisition:
       returnAcquisition.toFixed(2),
      returnedLandedCost:
       returnLanded.toFixed(2),
      netProcurementValue:netValue.toFixed(2),
      effectiveReceiptUnitCost:netQuantity>0
       ?netValue.div(netQuantity).toFixed(4)
       :null
     };
    })
   );

   return {
    orderId:order.id,
    currency:'PKR',
    acquisitionTotal:acquisitionTotal.toFixed(2),
    landedTotal:landedTotal.toFixed(2),
    returnedAcquisition:returnedAcquisition.toFixed(2),
    returnedLanded:returnedLanded.toFixed(2),
    netProcurementValue:acquisitionTotal
     .plus(landedTotal)
     .minus(returnedAcquisition)
     .minus(returnedLanded)
     .toFixed(2),
    rows,
    accountingPosted:false,
    currentStockValuation:false,
    note:
     'Posted receipt acquisition and landed-cost evidence, net of physical supplier returns. This is not current stock valuation or posted COGS.'
   };
  });
 }
}
