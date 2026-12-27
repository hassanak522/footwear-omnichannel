import {bridge as ecomBridge} from './ecom-stock';
import {isRetailCentralRoleSet} from './retail-staff-profile';
import { registerCursor } from './register-cursor';
import {buildCartonPlan,parseCartonPlan} from './procurement-cartons';
import {BranchRequestDto,BranchReviewDto,DraftPayload,Origin,DRAFT,DECISION,draftKey,decisionKey,transferKey,json,manager,branch,lockRequest,readDraft,readDecision,saveDecision,transferPayload,cashierTerminal} from './branch-request-model';
import {inventoryPosition} from './retail-availability';
import {operationalClass,changeOperationalChannel,transferIsOperational} from './operational-stock';
import {replenishmentSnapshot,assertPlanningGuard} from './replenishment-planning';
import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMinSize, Equals, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, Min, MinLength, ValidateNested } from 'class-validator';
import { Prisma, TransferStatus } from '@prisma/client';
import { Db } from './db';
import { assertLocation, CurrentUser, JwtAuthGuard, Principal, Roles, RolesGuard } from './auth';

class TransferLine { @IsUUID() variantId!: string; @IsInt() @Min(1) @Max(2147483647) quantity!: number; }
class CreateTransferDto {
 @IsUUID() sourceId!: string; @IsUUID() destinationId!: string;
 @IsArray() @ArrayMinSize(1) @ValidateNested({each:true}) @Type(()=>TransferLine) items!: TransferLine[];
 @IsString() @MinLength(8) idempotencyKey!: string;
 @IsOptional() @IsIn(['NON_TRADE']) stockChannel?:'NON_TRADE';
 @IsOptional() @IsObject() cartonPlan?:Record<string,unknown>;
 @IsOptional() @IsObject() planningGuard?:Record<string,unknown>;
}
class ActionDto { @IsString() @MinLength(8) idempotencyKey!: string; }

// R14D5_DISPATCH_EVIDENCE
class DispatchEvidenceLine {
 @IsUUID()
 variantId!:string;

 @IsInt()
 @Min(1)
 scannedQty!:number;
}

class TransferDispatchDto extends ActionDto {
 @IsArray()
 @ArrayMinSize(1)
 @ValidateNested({each:true})
 @Type(()=>DispatchEvidenceLine)
 items!:DispatchEvidenceLine[];
}
class ReceiptLine { @IsUUID() variantId!: string; @IsInt() @Min(0) @Max(2147483647) receivedQty!: number; @IsInt() @Min(0) @Max(2147483647) damagedQty!: number; }
class ReceiveDto extends ActionDto { @IsArray() @ArrayMinSize(1) @ValidateNested({each:true}) @Type(()=>ReceiptLine) items!: ReceiptLine[]; }
class RetailReceiveDto extends ReceiveDto { @Equals(true) confirmedGoodStock!:boolean; }
class CancelTransferDto extends ActionDto {
 @IsString() @MinLength(10) reason!: string;
}
class CloseShortageDto extends ActionDto { @IsString() @MinLength(10) reason!: string; }

function canonicalJson(value: unknown): string {
 const normalize = (input: any): any => {
  if (Array.isArray(input)) return input.map(normalize);
  if (input !== null && typeof input === 'object') {
   const result: Record<string, any> = {};
   for (const key of Object.keys(input).sort()) result[key] = normalize(input[key]);
   return result;
  }
  return input;
 };
 return JSON.stringify(normalize(value));
}
@Injectable()
export class TransfersService {
 constructor(private db: Db) {}
 // R9_4_AUTO_FULFILLMENT
 private async reconcileReplenishment(
  tx:Prisma.TransactionClient,
  transferId:string,
  u:Principal
 ){
  const transfer=await tx.stockTransfer.findUniqueOrThrow({
   where:{id:transferId},
   include:{items:true}
  });

  const requests=await tx.replenishmentRequest.findMany({
   where:{
    transferId,
    status:'APPROVED'
   }
  });

  for(const request of requests){
   if(request.sourceId!==transfer.sourceId||
      request.destinationId!==transfer.destinationId)
    throw new ConflictException(
     'Replenishment and transfer locations do not match'
    );

   const line=transfer.items.find(
    item=>item.variantId===request.variantId
   );

   if(!line)
    throw new ConflictException(
     'Replenishment variant missing from transfer'
    );

   const fulfilled=
    transfer.status==='RECEIVED'&&
    line.receivedQty>=request.quantity&&
    line.damagedQty===0&&
    line.shortageQty===0;

   // R10_3D30_REPLENISHMENT_EXCEPTION_EVIDENCE
   if(!fulfilled){
    if(
     transfer.status==='CANCELLED' ||
     transfer.status==='SHORTAGE_CLOSED' ||
     transfer.status==='RECEIVED'
    ){
     await tx.auditLog.create({
      data:{
       actorId:u.id,
       action:'REPLENISHMENT_TRANSFER_EXCEPTION',
       entityType:'ReplenishmentRequest',
       entityId:request.id,
       before:{status:request.status},
       after:{
        status:request.status,
        transferId,
        transferStatus:transfer.status,
        requestedQty:request.quantity,
        receivedQty:line.receivedQty,
        damagedQty:line.damagedQty,
        shortageQty:line.shortageQty,
        outstandingQty:Math.max(
         0,request.quantity-line.receivedQty
        )
       }
      }
     });
    }

    continue;
   }

   const changed=await tx.replenishmentRequest.updateMany({
    where:{
     id:request.id,
     status:'APPROVED',
     transferId
    },
    data:{status:'FULFILLED'}
   });

   if(changed.count!==1)
    throw new ConflictException(
     'Replenishment changed concurrently'
    );

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'REPLENISHMENT_AUTO_FULFILLED',
     entityType:'ReplenishmentRequest',
     entityId:request.id,
     before:{status:'APPROVED'},
     after:{
      status:'FULFILLED',
      transferId,
      receivedQty:line.receivedQty
     }
    }
   });
  }
 }
 private async retrySerializable<T>(operation:()=>Promise<T>):Promise<T>{
  for(let attempt=0;attempt<3;attempt++){
   try{return await operation();}
   catch(error){
    const e=error as {code?:string;meta?:{code?:string}};
    const retryable=e?.code==='P2034'||(e?.code==='P2010'&&e?.meta?.code==='40001');
    if(!retryable)throw error;
    if(attempt===2)throw new ConflictException('Concurrent transfer update; retry request');
    await new Promise(resolve=>setTimeout(resolve,75*(attempt+1)));
   }
  }
  throw new ConflictException('Concurrent transfer update; retry request');
 }
 private requireRole(u:Principal,...roles:string[]){if(!u.roles.includes('SUPER_ADMIN')&&!roles.some(r=>u.roles.includes(r)))throw new ForbiddenException('Insufficient role');}
 private access(u:Principal,locationId:string){assertLocation(u,locationId);}
 private async lockedTransfer(tx:Prisma.TransactionClient,id:string){
  await tx.$queryRaw`SELECT id FROM "StockTransfer" WHERE id = ${id}::uuid FOR UPDATE`;
  const transfer=await tx.stockTransfer.findUnique({where:{id},include:{items:true}});
  if(!transfer)throw new BadRequestException('Transfer not found');
  return transfer;
 }
 // R10_3D29_TRANSFER_LOCATION_GATE
 private async validateTransferLocations(
  tx:Prisma.TransactionClient,
  sourceId:string,
  destinationId:string,
  receivingOnly=false
 ){
  const locations=await tx.location.findMany({
   where:{
    id:{in:[sourceId,destinationId]}
   }
  });

  const source=locations.find(l=>l.id===sourceId);
  const destination=locations.find(
   l=>l.id===destinationId
  );

  if(!receivingOnly && (
   !source?.active ||
   !['WAREHOUSE','BRANCH'].includes(source.type)
  )){
   throw new ConflictException(
    'Transfer source is no longer active or eligible'
   );
  }

  if(
   !destination?.active ||
   !['BRANCH','ONLINE'].includes(destination.type)
  ){
   throw new ConflictException(
    'Transfer destination is no longer active or eligible'
   );
  }
 }

 private async lockBalance(tx:Prisma.TransactionClient,locationId:string,variantId:string){
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${locationId+':'+variantId}))`;
  return tx.stockBalance.upsert({where:{locationId_variantId:{locationId,variantId}},create:{locationId,variantId},update:{}});
 }
 private async once(tx:Prisma.TransactionClient,key:string,action:string,transferId:string,payload:unknown){
  const prior=await tx.integrationEvent.findUnique({where:{idempotencyKey:key}});
  if(prior){if(prior.source!==`TRANSFER_${action}` || canonicalJson(prior.payload)!==canonicalJson({transferId,payload}))throw new ConflictException('Idempotency key reused');return true;}
  return false;
 }
 private async event(tx:Prisma.TransactionClient,key:string,action:string,transferId:string,payload:unknown){
  await tx.integrationEvent.create({data:{source:`TRANSFER_${action}`,eventType:action,idempotencyKey:key,payload:JSON.parse(JSON.stringify({transferId,payload})),processedAt:new Date()}});
 }
 private async audit(tx:Prisma.TransactionClient,u:Principal,action:string,id:string,before:unknown,after:unknown){
  await tx.auditLog.create({data:{actorId:u.id,action,entityType:'StockTransfer',entityId:id,before:before as Prisma.InputJsonValue,after:after as Prisma.InputJsonValue}});
 }
 private validateRequestLines(dto:CreateTransferDto){
  if(dto.sourceId===dto.destinationId)throw new BadRequestException('Source and destination must differ');
  if(new Set(dto.items.map(i=>i.variantId.toLowerCase())).size!==dto.items.length)throw new BadRequestException('Duplicate variants');
  if(dto.items.some(i=>!Number.isSafeInteger(i.quantity)||i.quantity<1||i.quantity>2147483647))throw new BadRequestException('Invalid transfer quantity');
 }
 private async validateNewTransfer(tx:Prisma.TransactionClient,dto:CreateTransferDto,u:Principal,isHQ:boolean,incomingBranchRequest:boolean){
   const locations=await tx.location.findMany({where:{id:{in:[dto.sourceId,dto.destinationId]},active:true}});
   if(locations.length!==2 || !locations.some(l=>l.id===dto.sourceId&&['WAREHOUSE','BRANCH'].includes(l.type)) || !locations.some(l=>l.id===dto.destinationId&&['BRANCH','ONLINE'].includes(l.type)))throw new BadRequestException('Only active warehouse/branch to branch/online transfers are supported');
   if(!isHQ && incomingBranchRequest &&
      !locations.some(l=>l.id===dto.destinationId && l.type==='BRANCH')){
     throw new ForbiddenException(
       'Incoming stock requests require an assigned branch destination'
     );
   }

   const operational=dto.stockChannel==='NON_TRADE';
   if(operational&&(dto.cartonPlan!==undefined||dto.planningGuard!==undefined||
      !locations.some(l=>l.id===dto.destinationId&&l.type==='BRANCH')))
    throw new BadRequestException('Operational stock requires a branch destination and individual unit quantities');
   const variants=await tx.productVariant.findMany({
    where:{id:{in:dto.items.map(i=>i.variantId)},active:true,product:{active:true}},
    select:{id:true,product:{select:{enterpriseItemClass:true}}}
   });
   if(variants.length!==dto.items.length||variants.some(v=>operational
    ?!operationalClass(v.product.enterpriseItemClass)
    :!['FOOTWEAR','ACCESSORY'].includes(v.product.enterpriseItemClass)))
    throw new BadRequestException('Select active variants belonging to the selected stock channel');
   // R18: Only planner-generated requests use this additional stale-plan fence.
   // Existing transfer approval, reservations and dispatch remain authoritative.
   if(dto.planningGuard!==undefined){
    if(!isHQ&&!(this.retailCentral(u)&&u.locations.includes(dto.sourceId)))
     throw new ForbiddenException('Owner or assigned central warehouse planning access required');

    if(!locations.some(l=>l.id===dto.sourceId&&l.type==='WAREHOUSE')||
       !locations.some(l=>l.id===dto.destinationId&&l.type==='BRANCH'))
     throw new BadRequestException('Planning requires warehouse-to-branch transfers');

    await assertPlanningGuard(
     tx,dto.sourceId,dto.destinationId,dto.items,dto.planningGuard
    );
   }
   // R17 carton planning is documentary; the existing SKU ledger is authoritative.
   const input=parseCartonPlan(dto.cartonPlan);
   const cartonPlan=input?await buildCartonPlan(tx,input,dto.items,false):null;
   if(cartonPlan){
    const requestedGroups=(dto.cartonPlan as {groups?:unknown[]}).groups??[];
    for(let index=0;index<cartonPlan.groups.length;index++){
     const group=cartonPlan.groups[index];
     if(group.kind==='TEMPLATE'){
      const raw=requestedGroups[index] as {expectedVersion?:unknown};
      if(typeof raw?.expectedVersion!=='number'||!Number.isSafeInteger(raw.expectedVersion)||raw.expectedVersion!==group.version){
       throw new ConflictException('Carton template version changed; refresh and select it again');
      }
     }
    }
   }
   return {operational,cartonPlan};
 }
 async create(dto:CreateTransferDto,u:Principal,origin?:Origin,ecomHoldId?:string){
  if(dto.idempotencyKey.startsWith('ec2:')!==!!ecomHoldId) throw new BadRequestException('Reserved ECOM reference');
  this.requireRole(u,'BRANCH_MANAGER','WAREHOUSE_MANAGER');
  if(!origin&&dto.idempotencyKey.startsWith('r22b:'))throw new BadRequestException('Reserved branch request key');
  if(origin&&(!manager(u)||dto.idempotencyKey!==transferKey(origin.requestId)))throw new ForbiddenException('Branch request authorization required');

  const isHQ=u.roles.includes('SUPER_ADMIN');

  const ownsSource=u.locations.includes(dto.sourceId);

  const ownsDestination=u.locations.includes(dto.destinationId);

  const incomingBranchRequest=
    !ownsSource &&
    ownsDestination &&
    u.roles.includes('BRANCH_MANAGER');

  if(!isHQ && !ownsSource && !incomingBranchRequest){
    throw new ForbiddenException(
      'Transfer must involve an authorized source or assigned destination branch'
    );
  }
  this.validateRequestLines(dto);
  return this.retrySerializable(()=>this.db.$transaction(async tx=>{
   let reviewed:DraftPayload|null=null;
   if(origin){
    await branch(tx,dto.destinationId,u);
    await lockRequest(tx,origin.requestId);
    if(origin.mode==='REVIEW'){
     reviewed=await readDraft(tx,origin.requestId);
     if(reviewed.requestedById===u.id||canonicalJson(reviewed.transfer)!==canonicalJson(dto))throw new ForbiddenException('Independent review and matching draft required');
     const decision=await readDecision(tx,origin.requestId);
     if(decision){
      if(decision.decision!=='APPROVED'||!decision.transferId)throw new ConflictException('Request was rejected');
      return tx.stockTransfer.findUniqueOrThrow({where:{id:decision.transferId},include:{items:true}});
     }
    }else if(await tx.integrationEvent.findUnique({where:{idempotencyKey:draftKey(origin.requestId)}})){
     throw new ConflictException('Draft must be independently reviewed');
    }
   }
   const prior=await tx.integrationEvent.findUnique({where:{idempotencyKey:dto.idempotencyKey}});
   if(prior){
    if(prior.source!=='TRANSFER_CREATE'||canonicalJson(prior.payload)!==canonicalJson(dto))throw new ConflictException('Idempotency key reused');
    if(origin){
     const evidence=await tx.auditLog.findFirst({where:{entityType:'StockTransfer',entityId:prior.eventType,action:'BRANCH_STOCK_REQUEST_DIRECT',actorId:u.id}});
     if(origin.mode!=='DIRECT'||!evidence||canonicalJson(evidence.after)!==canonicalJson({requestId:origin.requestId,note:origin.note,requestedById:u.id}))throw new ConflictException('Branch request evidence does not match');
    }
    return tx.stockTransfer.findUniqueOrThrow({where:{id:prior.eventType},include:{items:true}});
   }
   const {operational,cartonPlan}=await this.validateNewTransfer(tx,dto,u,isHQ,incomingBranchRequest);
   const transfer=await tx.stockTransfer.create({data:{transferNumber:ecomHoldId?`EC2-${randomUUID()}`:`TR-${randomUUID()}`,sourceId:dto.sourceId,destinationId:dto.destinationId,items:{create:dto.items.map(i=>({variantId:i.variantId,requestedQty:i.quantity}))}},include:{items:true}});
   if(ecomHoldId) await ecomBridge(tx,transfer,'REQUEST',u.id,ecomHoldId);
   await tx.integrationEvent.create({data:{source:'TRANSFER_CREATE',eventType:transfer.id,idempotencyKey:dto.idempotencyKey,payload:JSON.parse(JSON.stringify(dto)),processedAt:new Date()}});
   await this.audit(tx,u,'TRANSFER_REQUEST',transfer.id,{}, {status:'REQUESTED'});
   if(operational)await this.audit(tx,u,'TRANSFER_NON_TRADE_CREATED',transfer.id,{}, {stockChannel:'NON_TRADE'});
   if(cartonPlan)await this.audit(tx,u,'TRANSFER_CARTON_PLAN_CREATED',transfer.id,{},cartonPlan);
   if(origin?.mode==='DIRECT')await this.audit(tx,u,'BRANCH_STOCK_REQUEST_DIRECT',transfer.id,{}, {requestId:origin.requestId,note:origin.note,requestedById:u.id});
   if(origin?.mode==='REVIEW'&&reviewed){
    await saveDecision(tx,reviewed,u,'APPROVED',origin.note,transfer.id);
    await this.audit(tx,u,'BRANCH_STOCK_REQUEST_LINKED',transfer.id,{}, {requestId:reviewed.requestId,note:reviewed.note,requestedById:reviewed.requestedById,reviewedById:u.id});
   }
   return transfer;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable, maxWait:10000, timeout:30000}));
 }
 async approve(id:string,dto:ActionDto,u:Principal){
  this.requireRole(u,'WAREHOUSE_MANAGER','BRANCH_MANAGER');
  return this.retrySerializable(()=>this.db.$transaction(tx=>this.approveTx(tx,id,dto,u),{isolationLevel:Prisma.TransactionIsolationLevel.Serializable, maxWait:10000, timeout:30000}));
 }
 private async approveTx(tx:Prisma.TransactionClient,id:string,dto:ActionDto,u:Principal){
   const t=await this.lockedTransfer(tx,id);this.access(u,t.sourceId);
   if(await this.once(tx,dto.idempotencyKey,'APPROVE',id,{}))return t;
   if(t.status!=='REQUESTED')throw new ConflictException('Transfer must be requested');
   if(t.transferNumber.startsWith('EC2-')) await ecomBridge(tx,t,'APPROVE',u.id);

   await this.validateTransferLocations(
    tx,t.sourceId,t.destinationId
   );

   const operational=await transferIsOperational(tx,id);
   const activeVariants=await tx.productVariant.count({
    where:{
     id:{in:t.items.map(item=>item.variantId)},
     active:true,product:{active:true,enterpriseItemClass:{in:operational?['PACKAGING','CONSUMABLE','FIXED_ASSET']:['FOOTWEAR','ACCESSORY']}}
    }
   });

   if(activeVariants!==t.items.length){
    throw new ConflictException(
     'Transfer contains an inactive product variant'
    );
   }
   for(const item of [...t.items].sort((a,b)=>a.variantId.localeCompare(b.variantId))){
     const b=await this.lockBalance(tx,t.sourceId,item.variantId);
     if(operational){
      await changeOperationalChannel(tx,u,b,item.variantId,0,item.requestedQty,'RESERVATION',id,'reserve');
      await tx.stockBalance.update({where:{id:b.id},data:{version:{increment:1}}});
      continue;
     }
     const position=await inventoryPosition(tx,b);

    if(
     !position.integrityValid||
     position.uncommittedAvailable<item.requestedQty
    ){
     throw new ConflictException(
      `Insufficient uncommitted stock for ${item.variantId}`
     );
    }
    await tx.stockBalance.update({where:{id:b.id},data:{reservedReplenish:{increment:item.requestedQty},version:{increment:1}}});
   }
   const result=await tx.stockTransfer.update({where:{id},data:{status:'APPROVED'},include:{items:true}});
   await this.event(tx,dto.idempotencyKey,'APPROVE',id,{});await this.audit(tx,u,'TRANSFER_APPROVE',id,{status:t.status},{status:result.status});return result;
 }
 async dispatch(id:string,dto:TransferDispatchDto,u:Principal){
  this.requireRole(u,'WAREHOUSE_MANAGER','BRANCH_MANAGER');
  return this.retrySerializable(()=>this.db.$transaction(tx=>this.dispatchTx(tx,id,dto,u),{isolationLevel:Prisma.TransactionIsolationLevel.Serializable, maxWait:10000, timeout:30000}));
 }
 private async dispatchTx(tx:Prisma.TransactionClient,id:string,dto:TransferDispatchDto,u:Principal){
   const t=await this.lockedTransfer(tx,id);this.access(u,t.sourceId);
   if(!Array.isArray(dto.items)||dto.items.length===0){
    throw new BadRequestException(
     'Physical dispatch quantity evidence is required'
    );
   }

   const evidence=dto.items.map(line=>({
    variantId:line.variantId,
    scannedQty:line.scannedQty
   })).sort((a,b)=>a.variantId.localeCompare(b.variantId));

   if(
    new Set(evidence.map(line=>line.variantId)).size!==
      evidence.length ||
    evidence.some(line=>
     !Number.isSafeInteger(line.scannedQty)||
     line.scannedQty<1||
     line.scannedQty>2147483647
    )
   ){
    throw new BadRequestException(
     'Duplicate or invalid dispatch evidence'
    );
   }

   const payload={items:evidence};

   if(await this.once(
    tx,dto.idempotencyKey,'DISPATCH',id,payload
   ))return t;

   if(t.status!=='APPROVED'){
    throw new ConflictException('Transfer must be approved');
   }

   if(
    t.items.length===0||
    evidence.length!==t.items.length||
    new Set(t.items.map(item=>item.variantId)).size!==
      t.items.length
   ){
    throw new BadRequestException(
     'Provide exactly one evidence line for every approved transfer variant'
    );
   }

   const approved=new Map(
    t.items.map(item=>[item.variantId,item.requestedQty])
   );

   for(const line of evidence){

    const required=approved.get(line.variantId);

    if(required===undefined){
     throw new BadRequestException(
      'Dispatch evidence contains an unrelated product'
     );
    }

    if(
     !Number.isSafeInteger(required)||
     required<1||
     line.scannedQty!==required
    ){
     throw new ConflictException(
      'Scanned quantity must equal the approved dispatch quantity'
     );
    }

   }

   await this.validateTransferLocations(
    tx,t.sourceId,t.destinationId
   );
   const operational=await transferIsOperational(tx,id);
   for(const item of [...t.items].sort((a,b)=>a.variantId.localeCompare(b.variantId))){
    const b=await this.lockBalance(tx,t.sourceId,item.variantId);
    if(operational){
     await changeOperationalChannel(tx,u,b,item.variantId,-item.requestedQty,-item.requestedQty,'DISPATCH',id,'dispatch');
     await tx.stockBalance.update({where:{id:b.id},data:{onHand:{decrement:item.requestedQty},version:{increment:1}}});
     await tx.stockTransferItem.update({where:{id:item.id},data:{dispatchedQty:item.requestedQty}});
     await tx.stockMovement.create({data:{locationId:t.sourceId,variantId:item.variantId,type:'TRANSFER_DISPATCH',quantityDelta:-item.requestedQty,referenceType:'STOCK_TRANSFER',referenceId:id,idempotencyKey:'transfer:'+id+':dispatch:'+item.variantId,actorId:u.id}});
     continue;
    }
    // R10_3D29_PROTECTED_DISPATCH
    const dispatchPosition=await inventoryPosition(
     tx,b
    );

    if(
     !dispatchPosition.integrityValid||
     b.onHand<item.requestedQty||
     b.reservedReplenish<item.requestedQty
    ){
     throw new ConflictException(
      'Reserved or protected stock mismatch; dispatch stopped'
     );
    }
    await tx.stockBalance.update({where:{id:b.id},data:{onHand:{decrement:item.requestedQty},reservedReplenish:{decrement:item.requestedQty},version:{increment:1}}});
    await tx.stockTransferItem.update({where:{id:item.id},data:{dispatchedQty:item.requestedQty}});
    await tx.stockMovement.create({data:{locationId:t.sourceId,variantId:item.variantId,type:'TRANSFER_DISPATCH',quantityDelta:-item.requestedQty,referenceType:'STOCK_TRANSFER',referenceId:id,idempotencyKey:`transfer:${id}:dispatch:${item.variantId}`,actorId:u.id}});
   }
   const result=await tx.stockTransfer.update({where:{id},data:{status:'DISPATCHED',dispatchedAt:new Date()},include:{items:true}});
   await this.event(
    tx,dto.idempotencyKey,'DISPATCH',id,payload
   );

   await this.audit(
    tx,u,'TRANSFER_DISPATCH',id,
    {status:t.status},
    {
     status:result.status,
     dispatchEvidence:{
      method:'OPERATOR_REPORTED_BARCODE_QUANTITIES',
      items:evidence,
      totalUnits:evidence.reduce(
       (sum,line)=>sum+line.scannedQty,0
      ),
      reconciled:true
     }
    }
   );

   return result;
 }
 async receive(id:string,dto:ReceiveDto,u:Principal){
  this.requireRole(u,'BRANCH_MANAGER','WAREHOUSE_MANAGER');
  return this.retrySerializable(()=>this.db.$transaction(tx=>this.receiveTx(tx,id,dto,u),{isolationLevel:Prisma.TransactionIsolationLevel.Serializable, maxWait:10000, timeout:30000}));
 }
 private async receiveTx(tx:Prisma.TransactionClient,id:string,dto:ReceiveDto,u:Principal){
   const t=await this.lockedTransfer(tx,id);this.access(u,t.destinationId);
   if(await this.once(tx,dto.idempotencyKey,'RECEIVE',id,dto.items))return t;
   if(t.status!=='DISPATCHED'&&t.status!=='PARTIALLY_RECEIVED')throw new ConflictException('Transfer is not open for receipt');

   await this.validateTransferLocations(
    tx,t.sourceId,t.destinationId,true
   );
   if(dto.items.length!==t.items.length||new Set(dto.items.map(i=>i.variantId)).size!==dto.items.length)throw new BadRequestException('Provide one receipt line for each dispatched variant');
   const expected=new Map(t.items.map(i=>[i.variantId,i]));
   let receivedThisTime=0;
   for(const line of dto.items){
    const item=expected.get(line.variantId);
    if(!item)throw new BadRequestException('Unknown receipt variant');
    const remaining=item.dispatchedQty-item.receivedQty-item.damagedQty-item.shortageQty;
    if(!Number.isSafeInteger(remaining)||remaining<0||
       !Number.isSafeInteger(line.receivedQty)||!Number.isSafeInteger(line.damagedQty)||
       line.receivedQty<0||line.damagedQty<0){
     throw new ConflictException('Invalid or inconsistent receipt quantities');
    }
    if(line.receivedQty+line.damagedQty>remaining)throw new ConflictException('Receipt exceeds outstanding quantity');
    receivedThisTime+=line.receivedQty+line.damagedQty;
   }
   if(receivedThisTime===0)throw new BadRequestException('Receipt must contain at least one unit');
   const operational=await transferIsOperational(tx,id);
   for(const line of [...dto.items].sort((a,b)=>a.variantId.localeCompare(b.variantId))){
    const item=expected.get(line.variantId)!;
    const quantity=line.receivedQty+line.damagedQty;
    if(quantity===0)continue;
    const balance=await this.lockBalance(tx,t.destinationId,line.variantId);
    if(operational&&line.receivedQty>0)await changeOperationalChannel(tx,u,balance,line.variantId,line.receivedQty,0,'RECEIPT_ALLOCATION',id,'receipt:'+dto.idempotencyKey);
    await tx.stockBalance.update({where:{id:balance.id},data:{onHand:{increment:quantity},
      ...(t.transferNumber.startsWith('EC2-')?{reservedOnline:{increment:line.receivedQty}}:{}),
      quarantined:{increment:line.damagedQty},version:{increment:1}}});
    await tx.stockTransferItem.update({where:{id:item.id},data:{receivedQty:{increment:line.receivedQty},damagedQty:{increment:line.damagedQty}}});
    await tx.stockTransferReceipt.create({data:{transferId:id,variantId:line.variantId,receivedQty:line.receivedQty,damagedQty:line.damagedQty,idempotencyKey:dto.idempotencyKey,actorId:u.id}});
    await tx.stockMovement.create({data:{locationId:t.destinationId,variantId:line.variantId,type:'TRANSFER_RECEIPT',quantityDelta:quantity,referenceType:'STOCK_TRANSFER',referenceId:id,idempotencyKey:`transfer:${id}:receive:${dto.idempotencyKey}:${line.variantId}`,actorId:u.id,metadata:{damagedQty:line.damagedQty,receiptKey:dto.idempotencyKey}}});
   }
   const updatedItems=await tx.stockTransferItem.findMany({where:{transferId:id}});
   const complete=updatedItems.every(i=>i.receivedQty+i.damagedQty+i.shortageQty===i.dispatchedQty);
   const status:TransferStatus=complete?'RECEIVED':'PARTIALLY_RECEIVED';
   const result=await tx.stockTransfer.update({where:{id},data:{status,receivedAt:complete?new Date():null},include:{items:true}});
   await this.reconcileReplenishment(tx,id,u);
   await this.event(tx,dto.idempotencyKey,'RECEIVE',id,dto.items);
   await this.audit(tx,u,'TRANSFER_RECEIVE',id,{status:t.status},{status,receivedThisTime});
   return result;
 }
 // ERP-SIM-03: the physical retail workflow is separate from EC2 and online transfers.
 private retailCentral(u:Principal){
  return isRetailCentralRoleSet(u.roles)&&u.locations.length===1;
 }
 private async physicalWarehouseBranch(tx:Prisma.TransactionClient,t:{sourceId:string;destinationId:string;transferNumber:string}){
  if(t.transferNumber.startsWith('EC2-'))return false;
  const locations=await tx.location.findMany({where:{id:{in:[t.sourceId,t.destinationId]}},select:{id:true,type:true}});
  return locations.some(l=>l.id===t.sourceId&&l.type==='WAREHOUSE')&&
   locations.some(l=>l.id===t.destinationId&&l.type==='BRANCH');
 }
 private retailOperationKey(key:string){
  if(typeof key!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)){
   throw new BadRequestException('Routine stock operations require a UUID retry key');
  }
  return key.toLowerCase();
 }
 async retailDispatch(id:string,dto:TransferDispatchDto,u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')&&!this.retailCentral(u))throw new ForbiddenException('Owner or Central Operations & Accounts profile required');
  const key=this.retailOperationKey(dto.idempotencyKey);
  if(!Array.isArray(dto.items)||!dto.items.length)throw new BadRequestException('Physical dispatch evidence required');
  const items=dto.items.map(l=>({variantId:l.variantId,scannedQty:l.scannedQty})).sort((a,b)=>a.variantId.localeCompare(b.variantId));
  const payload={items,actorId:u.id};
  return this.retrySerializable(()=>this.db.$transaction(async tx=>{
   const t=await this.lockedTransfer(tx,id);this.access(u,t.sourceId);
   if(!await this.physicalWarehouseBranch(tx,t))throw new ForbiddenException('Routine dispatch is only for physical warehouse-to-branch transfers');
   if(await this.once(tx,key,'RETAIL_DISPATCH',id,payload))return t;
   if(t.status!=='REQUESTED')throw new ConflictException('Routine combined dispatch requires a requested transfer; use the normal dispatch for previously approved stock');
   // No approval is committed if evidence or protected stock fails any dispatch check.
   await this.approveTx(tx,id,{idempotencyKey:'sim03:'+id+':'+key+':approve'},u);
   const result=await this.dispatchTx(tx,id,{idempotencyKey:'sim03:'+id+':'+key+':dispatch',items},u);
   if(result.status!=='DISPATCHED')throw new ConflictException('Routine physical dispatch did not reach dispatched status');
   await this.event(tx,key,'RETAIL_DISPATCH',id,payload);
   await this.audit(tx,u,'TRANSFER_RETAIL_APPROVE_AND_DISPATCH',id,{status:t.status},{
    status:result.status,sourceId:t.sourceId,destinationId:t.destinationId,
    authorization:'PHYSICAL_SOURCE_VERIFICATION',items
   });
   return result;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:10000,timeout:60000}));
 }
 async retailReceive(id:string,dto:RetailReceiveDto,u:Principal){
  this.requireRole(u,'BRANCH_MANAGER');
  const key=this.retailOperationKey(dto.idempotencyKey);
  if(dto.confirmedGoodStock!==true)throw new BadRequestException('Physically verify all delivered units are present and in good condition');
  if(!Array.isArray(dto.items)||!dto.items.length)throw new BadRequestException('Physical receipt quantities required');
  const items=dto.items.map(l=>({variantId:l.variantId,receivedQty:l.receivedQty,damagedQty:l.damagedQty})).sort((a,b)=>a.variantId.localeCompare(b.variantId));
  const payload={items,actorId:u.id,confirmedGoodStock:true};
  return this.retrySerializable(()=>this.db.$transaction(async tx=>{
   const t=await this.lockedTransfer(tx,id);this.access(u,t.destinationId);
   if(!await this.physicalWarehouseBranch(tx,t))throw new ForbiddenException('Routine receipt is only for physical warehouse-to-branch transfers');
   if(await this.once(tx,key,'RETAIL_RECEIVE',id,payload))return t;
   // The shortcut is limited to a complete first receipt with no discrepancy.
   // Partial deliveries and damage must use the original item-level receipt workflow.
   if(t.status!=='DISPATCHED'||!t.items.length||t.items.length!==items.length||
      t.items.some(l=>l.dispatchedQty!==l.requestedQty||l.dispatchedQty<1||l.receivedQty!==0||l.damagedQty!==0||l.shortageQty!==0)||
      !t.items.every(l=>items.filter(i=>i.variantId===l.variantId&&i.receivedQty===l.dispatchedQty&&i.damagedQty===0).length===1)){
    throw new ConflictException('Stock has changed or a discrepancy exists; use item-level receipt');
   }
   const result=await this.receiveTx(tx,id,{idempotencyKey:'sim03:'+id+':'+key+':receive',items},u);
   if(result.status!=='RECEIVED')throw new ConflictException('Complete routine receipt required');
   await this.event(tx,key,'RETAIL_RECEIVE',id,payload);
   await this.audit(tx,u,'TRANSFER_RETAIL_COMPLETE_RECEIPT',id,{status:t.status},{
    status:result.status,sourceId:t.sourceId,destinationId:t.destinationId,
    authorization:'PHYSICAL_DESTINATION_GOOD_STOCK_CONFIRMATION',items
   });
   return result;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:10000,timeout:30000}));
 }
 async cancel(id:string,dto:CancelTransferDto,u:Principal){
  this.requireRole(u,'WAREHOUSE_MANAGER','BRANCH_MANAGER');

  return this.retrySerializable(()=>this.db.$transaction(async tx=>{
   const t=await this.lockedTransfer(tx,id);
   this.access(u,t.sourceId);

   const reason=dto.reason.trim();

   if(reason.length<10)
    throw new BadRequestException('Cancellation reason must contain at least 10 characters');

   const payload={reason};

   if(await this.once(tx,dto.idempotencyKey,'CANCEL',id,payload))
    return t;

   if(t.status!=='REQUESTED'&&t.status!=='APPROVED')
    throw new ConflictException('Only requested or approved transfers can be cancelled');

   if(t.status==='APPROVED'){
    const operational=await transferIsOperational(tx,id);
    for(const item of [...t.items].sort((a,b)=>a.variantId.localeCompare(b.variantId))){
     const balance=await this.lockBalance(tx,t.sourceId,item.variantId);

     if(operational){
      await changeOperationalChannel(tx,u,balance,item.variantId,0,-item.requestedQty,'RELEASE',id,'cancel');
      await tx.stockBalance.update({where:{id:balance.id},data:{version:{increment:1}}});
      continue;
     }
     if(balance.reservedReplenish<item.requestedQty)
      throw new ConflictException('Reserved stock mismatch; cancellation stopped');

     await tx.stockBalance.update({
      where:{id:balance.id},
      data:{
       reservedReplenish:{decrement:item.requestedQty},
       version:{increment:1}
      }
     });
    }
   }

   if(t.transferNumber.startsWith('EC2-')) await ecomBridge(tx,t,'CANCEL',u.id);
   const result=await tx.stockTransfer.update({
    where:{id},
    data:{status:'CANCELLED'},
    include:{items:true}
   });

   await this.reconcileReplenishment(tx,id,u);
   await this.event(tx,dto.idempotencyKey,'CANCEL',id,payload);

   await this.audit(
    tx,u,'TRANSFER_CANCEL',id,
    {status:t.status},
    {status:'CANCELLED',reason}
   );

   return result;
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
   maxWait:10000,
   timeout:30000
  }));
 }
 async closeShortage(id:string,dto:CloseShortageDto,u:Principal){
  this.requireRole(u,'WAREHOUSE_MANAGER');
   const reason=dto.reason?.trim();
   if(!reason || reason.length<10)
    throw new BadRequestException('Shortage reason must contain at least 10 characters');
  return this.retrySerializable(()=>this.db.$transaction(async tx=>{
   const t=await this.lockedTransfer(tx,id);this.access(u,t.sourceId);
   if(await this.once(tx,dto.idempotencyKey,'SHORTAGE_CLOSE',id,{reason}))return t;
   if(this.retailCentral(u)&&await this.physicalWarehouseBranch(tx,t)){
    throw new ForbiddenException('Owner must close missing-stock exceptions for physical warehouse-to-branch transfers');
   }
   if(
    t.status!=='PARTIALLY_RECEIVED' &&
    t.status!=='DISPATCHED'
   ){
    throw new ConflictException(
     'Only dispatched or partially received transfers can be shortage-closed'
    );
   }
   let outstanding=0;
   for(const item of t.items){
    const missing=item.dispatchedQty-item.receivedQty-item.damagedQty-item.shortageQty;
    if(missing<0)throw new ConflictException('Transfer quantities inconsistent');
    if(missing>0){
     outstanding+=missing;
     await tx.$queryRaw`
      SELECT r12_settle_transit_shortage(
       ${id}::uuid,
       ${item.variantId}::uuid,
       ${missing}::integer,
       ${u.id}::uuid,
       ${reason}::text,
       ${dto.idempotencyKey}::text
      )
     `;

     await tx.stockTransferItem.update({where:{id:item.id},data:{shortageQty:{increment:missing}}});
    }
   }
   if(outstanding===0)throw new ConflictException('No outstanding quantity');
   const result=await tx.stockTransfer.update({where:{id},data:{status:'SHORTAGE_CLOSED'},include:{items:true}});
   await this.reconcileReplenishment(tx,id,u);
   await this.event(tx,dto.idempotencyKey,'SHORTAGE_CLOSE',id,{reason});
   await this.audit(tx,u,'TRANSFER_SHORTAGE_CLOSE',id,{status:t.status},{status:'SHORTAGE_CLOSED',outstanding,reason});
   return result;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable, maxWait:10000, timeout:30000}));
 }
 async replenishmentPlanning(
  u:Principal,
  warehouseId:string,
  days?:string,
  search?:string
 ){
  return replenishmentSnapshot(this.db,u,warehouseId,days,search);
 }
 async branchRequestContext(locationId:string,u:Principal){
  const destination=await branch(this.db,locationId,u);
  const [sources,variants,templates]=await Promise.all([
   this.db.location.findMany({where:{active:true,id:{not:locationId},type:{in:['WAREHOUSE','BRANCH']}},select:{id:true,name:true,type:true},orderBy:{name:'asc'}}),
   this.db.productVariant.findMany({where:{active:true,product:{active:true,enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY','PACKAGING','CONSUMABLE','FIXED_ASSET']}}},
    select:{id:true,sku:true,barcode:true,size:true,color:true,productId:true,product:{select:{title:true,enterpriseItemClass:true}}},
    orderBy:{sku:'asc'},take:10001}),
   this.cartonTemplates()
  ]);
  if(variants.length>10000)throw new ConflictException('Branch request catalog exceeds supported size; contact HQ');
  return {actorId:u.id,destination,sources,variants:variants.map(v=>({id:v.id,sku:v.sku,barcode:v.barcode,size:v.size,color:v.color,
   productId:v.productId,productTitle:v.product.title,itemClass:v.product.enterpriseItemClass})),templates,canReview:manager(u)};
 }
 async submitBranchRequest(d:BranchRequestDto,u:Principal){
  d.requestId=d.requestId.toLowerCase();
  const dto=transferPayload(d);
  this.validateRequestLines(dto);
  const note=(d.note||'').trim();
  if(manager(u)){
   return this.create(dto,u,{mode:'DIRECT',requestId:d.requestId,note});
  }
  if(!u.roles.includes('CASHIER'))throw new ForbiddenException('Cashier or branch manager required');
  return this.retrySerializable(()=>this.db.$transaction(async tx=>{
   await branch(tx,d.destinationId,u);
   await lockRequest(tx,d.requestId);
   const p:DraftPayload={requestId:d.requestId,requestedById:u.id,requestedBy:u.email,
    deviceId:d.deviceId||null,shiftId:d.shiftId||null,note,destinationId:d.destinationId,transfer:dto};
   const prior=await tx.integrationEvent.findUnique({where:{idempotencyKey:draftKey(d.requestId)}});
   if(prior){
    if(prior.source!==DRAFT||canonicalJson(prior.payload)!==canonicalJson(p))throw new ConflictException('Stock request identifier already used');
    const decision=await readDecision(tx,d.requestId);
    return {requestId:d.requestId,status:decision?.decision??'PENDING_REVIEW',decision};
   }
   if(await tx.integrationEvent.findUnique({where:{idempotencyKey:transferKey(d.requestId)}}))throw new ConflictException('Stock request identifier already used');
   await cashierTerminal(tx,d,u);
   await this.validateNewTransfer(tx,dto,u,false,true);
   await tx.integrationEvent.create({data:{source:DRAFT,eventType:d.requestId,idempotencyKey:draftKey(d.requestId),payload:json(p),processedAt:new Date()}});
   await tx.auditLog.create({data:{actorId:u.id,action:'BRANCH_STOCK_REQUEST_SUBMITTED',entityType:'BranchStockRequest',entityId:d.requestId,before:json({}),after:json(p)}});
   return {requestId:d.requestId,status:'PENDING_REVIEW'};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:10000,timeout:30000}));
 }
 async reviewBranchRequest(d:BranchReviewDto,u:Principal){
  d.requestId=d.requestId.toLowerCase();
  if(!manager(u))throw new ForbiddenException('Branch manager required');
  const reason=d.reason.trim();
  if(reason.length<5)throw new BadRequestException('Enter a specific decision reason');
  const draft=await readDraft(this.db,d.requestId);
  await branch(this.db,draft.destinationId,u);
  if(draft.requestedById===u.id)throw new ForbiddenException('A different manager must review this request');
  if(d.decision==='APPROVED'){
   return this.create(draft.transfer,u,{mode:'REVIEW',requestId:d.requestId,note:reason});
  }
  return this.retrySerializable(()=>this.db.$transaction(async tx=>{
   await lockRequest(tx,d.requestId);
   const current=await readDraft(tx,d.requestId);
   await branch(tx,current.destinationId,u);
   if(current.requestedById===u.id)throw new ForbiddenException('A different manager must review this request');
   const prior=await readDecision(tx,d.requestId);
   if(prior){
    if(prior.decision==='REJECTED')return prior;
    throw new ConflictException('Request has already been converted to a transfer');
   }
   return saveDecision(tx,current,u,'REJECTED',reason,null);
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:10000,timeout:30000}));
 }
 async branchRequestHistory(locationId:string,u:Principal,offsetRaw?:string){
  const offset=Number(offsetRaw||0);
  if(!Number.isSafeInteger(offset)||offset<0||offset>100000)throw new BadRequestException('Invalid history offset');
  return this.db.$transaction(async tx=>{
   await branch(tx,locationId,u);
   const canReview=manager(u);
   const records=await tx.integrationEvent.findMany({where:{source:DRAFT,AND:[
    {payload:{path:['destinationId'],equals:locationId}},
    ...(canReview?[]:[{payload:{path:['requestedById'],equals:u.id}}])
   ]},orderBy:[{createdAt:'desc'},{id:'desc'}],skip:offset,take:51});
   const drafts=records.slice(0,50).map(r=>({createdAt:r.createdAt,request:r.payload as unknown as DraftPayload}));
   const decisions=await tx.integrationEvent.findMany({where:{source:DECISION,idempotencyKey:{in:drafts.map(r=>decisionKey(r.request.requestId))}}});
   const byRequest=new Map(decisions.map(r=>[r.eventType,r.payload as unknown as {decision:string;transferId:string|null;reason:string}]));
   const linkedIds=decisions.map(r=>(r.payload as unknown as {transferId:string|null}).transferId).filter((id):id is string=>Boolean(id));
   const linked=await tx.stockTransfer.findMany({where:{id:{in:linkedIds},destinationId:locationId},select:{id:true,transferNumber:true,status:true}});
   const byTransfer=new Map(linked.map(t=>[t.id,t]));
   const draftVariants=await tx.productVariant.findMany({where:{id:{in:[...new Set(drafts.flatMap(r=>r.request.transfer.items.map(i=>i.variantId)))]}},select:{id:true,sku:true,size:true,color:true,product:{select:{title:true}}}});
   const variantMap=new Map(draftVariants.map(v=>[v.id,v]));
   const transferRows=canReview?await tx.stockTransfer.findMany({where:{destinationId:locationId},orderBy:[{createdAt:'desc'},{id:'desc'}],skip:offset,take:51,
    select:{id:true,transferNumber:true,status:true,createdAt:true,source:{select:{name:true}},items:{select:{requestedQty:true,receivedQty:true,damagedQty:true,shortageQty:true,variant:{select:{sku:true,size:true,color:true,product:{select:{title:true}}}}}}}}):[];
   const evidence=await tx.auditLog.findMany({where:{entityType:'StockTransfer',entityId:{in:transferRows.slice(0,50).map(t=>t.id)},action:{in:['TRANSFER_NON_TRADE_CREATED','BRANCH_STOCK_REQUEST_DIRECT','BRANCH_STOCK_REQUEST_LINKED']}},select:{entityId:true,action:true,after:true}});
   return {drafts:drafts.map(r=>{
    const decision=byRequest.get(r.request.requestId)||null;
    const transfer=decision?.transferId?byTransfer.get(decision.transferId)||null:null;
    return {...r,decision,transfer,items:r.request.transfer.items.map(i=>({...i,variant:variantMap.get(i.variantId)||null}))};
   }),transfers:transferRows.slice(0,50).map(t=>({...t,stockChannel:evidence.some(e=>e.entityId===t.id&&e.action==='TRANSFER_NON_TRADE_CREATED')?'NON_TRADE':'RETAIL',
    origin:evidence.find(e=>e.entityId===t.id&&['BRANCH_STOCK_REQUEST_DIRECT','BRANCH_STOCK_REQUEST_LINKED'].includes(e.action))?.after||null})),
    hasMore:records.length>50||transferRows.length>50};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:30000});
 }
 async cartonTemplates(){
  // Packing definitions only: no supplier rates, commercial contracts or stock balances.
  const rows=await this.db.enterpriseAssortment.findMany({
   where:{active:true,policy:{in:['FULL_CARTON','FULL_ASSORTMENT']},product:{active:true,enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY']}}},
   select:{id:true,productId:true,name:true,code:true,version:true,lines:{select:{variantId:true,quantity:true,variant:{select:{active:true}}}}},
   orderBy:{code:'asc'},take:1001
  });
  if(rows.length>1000)throw new ConflictException('Carton template register exceeds supported size');
  return rows.filter(row=>row.lines.length>0&&row.lines.length<=100&&row.lines.every(line=>line.variant.active&&Number.isSafeInteger(line.quantity)&&line.quantity>0))
   .map(row=>({id:row.id,productId:row.productId,name:row.name,code:row.code,version:row.version,lines:row.lines.map(line=>({variantId:line.variantId,quantity:line.quantity}))}));
 }
 async list(u:Principal,view?:string,after?:string){
  const where:Prisma.StockTransferWhereInput=u.roles.includes('SUPER_ADMIN')?{}:{OR:[{sourceId:{in:u.locations}},{destinationId:{in:u.locations}}]};
  if(view==='OPEN')where.status={in:['REQUESTED','APPROVED','PICKING','DISPATCHED','PARTIALLY_RECEIVED']};
  const rows=await this.db.stockTransfer.findMany({where,include:{items:true},orderBy:[{createdAt:'desc'},{id:'desc'}],...registerCursor(after),take:200});
  const evidence=await this.db.auditLog.findMany({where:{entityType:'StockTransfer',entityId:{in:rows.map(t=>t.id)},action:'TRANSFER_NON_TRADE_CREATED'},select:{entityId:true}});
  const operational=new Set(evidence.map(e=>e.entityId));
  return rows.map(t=>({...t,stockChannel:operational.has(t.id)?'NON_TRADE':'RETAIL'}));
 }
 async get(id:string,u:Principal){const t=await this.db.stockTransfer.findUnique({where:{id},include:{items:true,source:true,destination:true,receipts:{orderBy:[{createdAt:'asc'},{id:'asc'}]}}});if(!t)throw new BadRequestException('Transfer not found');if(!u.roles.includes('SUPER_ADMIN')&&!u.locations.some(l=>l===t.sourceId||l===t.destinationId))throw new ForbiddenException();const audit = await this.db.auditLog.findMany({
  where: {
    entityType: 'StockTransfer',
    entityId: id,
  },
  orderBy: [
    { createdAt: 'asc' },
    { id: 'asc' },
  ],
  take: 200,
});
const cartonPlan=audit.find(row=>row.action==='TRANSFER_CARTON_PLAN_CREATED')?.after??null;
return { ...t, audit, cartonPlan,stockChannel:audit.some(row=>row.action==='TRANSFER_NON_TRADE_CREATED')?'NON_TRADE':'RETAIL' };
}
}
@Controller('transfers') @UseGuards(JwtAuthGuard,RolesGuard)
export class TransfersController {
 constructor(private svc:TransfersService){}
 @Post() @Roles('SUPER_ADMIN','BRANCH_MANAGER','WAREHOUSE_MANAGER') create(@Body() dto:CreateTransferDto,@CurrentUser() u:Principal){return this.svc.create(dto,u);}
 @Get() @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER') list(@CurrentUser() u:Principal,@Query('view') view?:string,@Query('after') after?:string){return this.svc.list(u,view,after);}
 @Get('replenishment-planning')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER')
 replenishmentPlanning(
  @CurrentUser() u:Principal,
  @Query('warehouseId') warehouseId:string,
  @Query('days') days?:string,
  @Query('search') search?:string
 ){
  return this.svc.replenishmentPlanning(u,warehouseId,days,search);
 }
 @Get('carton-templates') @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER') cartonTemplates(){return this.svc.cartonTemplates();}
 @Get('branch-request-context') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 branchRequestContext(@Query('locationId') locationId:string,@CurrentUser() u:Principal){return this.svc.branchRequestContext(locationId,u);}
 @Get('branch-request-history') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 branchRequestHistory(@Query('locationId') locationId:string,@Query('offset') offset:string,@CurrentUser() u:Principal){return this.svc.branchRequestHistory(locationId,u,offset);}
 @Post('branch-request-submit') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 submitBranchRequest(@Body() d:BranchRequestDto,@CurrentUser() u:Principal){return this.svc.submitBranchRequest(d,u);}
 @Post('branch-request-review') @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 reviewBranchRequest(@Body() d:BranchReviewDto,@CurrentUser() u:Principal){return this.svc.reviewBranchRequest(d,u);}
 @Get(':id') @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER') get(@Param('id') id:string,@CurrentUser() u:Principal){return this.svc.get(id,u);}
 @Post(':id/approve') @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER') approve(@Param('id') id:string,@Body() dto:ActionDto,@CurrentUser() u:Principal){return this.svc.approve(id,dto,u);}
 @Post(':id/retail-dispatch') @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER') retailDispatch(@Param('id') id:string,@Body() dto:TransferDispatchDto,@CurrentUser() u:Principal){return this.svc.retailDispatch(id,dto,u);}
 @Post(':id/retail-receive') @Roles('SUPER_ADMIN','BRANCH_MANAGER') retailReceive(@Param('id') id:string,@Body() dto:RetailReceiveDto,@CurrentUser() u:Principal){return this.svc.retailReceive(id,dto,u);}
 @Post(':id/dispatch') @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER') dispatch(@Param('id') id:string,@Body() dto:TransferDispatchDto,@CurrentUser() u:Principal){return this.svc.dispatch(id,dto,u);}
 @Post(':id/receive') @Roles('SUPER_ADMIN','BRANCH_MANAGER','WAREHOUSE_MANAGER') receive(@Param('id') id:string,@Body() dto:ReceiveDto,@CurrentUser() u:Principal){return this.svc.receive(id,dto,u);}
 @Post(':id/cancel') @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER')
 cancel(@Param('id') id:string,@Body() dto:CancelTransferDto,@CurrentUser() u:Principal){
  return this.svc.cancel(id,dto,u);
 }
 @Post(':id/close-shortage') @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER') closeShortage(@Param('id') id:string,@Body() dto:CloseShortageDto,@CurrentUser() u:Principal){return this.svc.closeShortage(id,dto,u);}
}
