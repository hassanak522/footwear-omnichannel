import {ConflictException} from '@nestjs/common';
import {Prisma,StockBalance,EnterpriseChannelMovementType} from '@prisma/client';
import {Principal} from './auth';
import {inventoryPosition} from './retail-availability';

export const OPERATIONAL_CLASSES=['PACKAGING','CONSUMABLE','FIXED_ASSET'] as const;

export function operationalClass(value:string){
 return OPERATIONAL_CLASSES.some(c=>c===value);
}

export async function transferIsOperational(tx:Prisma.TransactionClient,id:string){
 return Boolean(await tx.auditLog.findFirst({
  where:{entityType:'StockTransfer',entityId:id,action:'TRANSFER_NON_TRADE_CREATED'},
  select:{id:true}
 }));
}

// The caller holds the existing location/variant advisory lock and transaction.
// Physical stock and channel ownership are changed within the same transaction.
export async function changeOperationalChannel(
 tx:Prisma.TransactionClient,u:Principal,balance:StockBalance,
 variantId:string,allocatedDelta:number,reservedDelta:number,
 type:EnterpriseChannelMovementType,referenceId:string,operation:string,
 referenceType='STOCK_TRANSFER',reason='Controlled operational stock movement'
){
 const variant=await tx.productVariant.findUnique({
  where:{id:variantId},select:{id:true,product:{select:{enterpriseItemClass:true}}}
 });
 if(!variant||balance.variantId!==variantId||!operationalClass(variant.product.enterpriseItemClass))
  throw new ConflictException('Operational item classification changed');
 const position=await inventoryPosition(tx,balance);
 if(!position.integrityValid||position.wholesaleOwned!==0)
  throw new ConflictException('Operational stock ownership requires reconciliation');
 const allocated=position.nonTradeOwned+allocatedDelta;
 const reserved=position.nonTradeReserved+reservedDelta;
 if(!Number.isSafeInteger(allocated)||!Number.isSafeInteger(reserved)||
    allocated<0||reserved<0||reserved>allocated||allocated>2147483647)
  throw new ConflictException('Insufficient unreserved operational stock');
 if(allocatedDelta<0&&balance.onHand<-allocatedDelta)
  throw new ConflictException('Insufficient physical stock');
 await tx.enterpriseChannelStock.upsert({
  where:{locationId_variantId_channel:{locationId:balance.locationId,variantId,channel:'NON_TRADE'}},
  create:{locationId:balance.locationId,variantId,channel:'NON_TRADE',allocated,reserved},
  update:{allocated:{increment:allocatedDelta},reserved:{increment:reservedDelta},version:{increment:1}}
 });
 await tx.enterpriseChannelMovement.create({data:{
  locationId:balance.locationId,variantId,channel:'NON_TRADE',type,
  allocatedDelta,reservedDelta,referenceType,referenceId,
  idempotencyKey:'r22:'+referenceId+':'+operation+':'+variantId,
  reason,actorId:u.id
 }});
}
