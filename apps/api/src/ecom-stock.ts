import {ConflictException, NotFoundException} from '@nestjs/common';
import {Prisma, EcomListing, StockTransfer, StockTransferItem} from '@prisma/client';
import {randomUUID} from 'node:crypto';
import {inventoryPosition} from './retail-availability';

type Tx = Prisma.TransactionClient;
type Transfer = StockTransfer & {items: StockTransferItem[]};

export function gate() {
  if (process.env.ECOM_CATALOG_ENABLED !== 'true') throw new NotFoundException();
}
export function requireStock(ok: unknown): asserts ok {
  if (!ok) throw new ConflictException('Listing or availability changed. Refresh and retry.');
}
export function free(l: Pick<EcomListing,'allocated'|'held'>) {
  requireStock(l.held >= 0 && l.allocated >= l.held);
  return l.allocated - l.held;
}
export function replenish(l: EcomListing) {
  const available = free(l);
  return l.published && available <= l.lowAt ? l.target - available : 0;
}
export async function event(tx:Tx,l:EcomListing,action:string,details:Prisma.InputJsonObject,actorId?:string) {
  await tx.ecomAuditEvent.create({data:{businessId:l.businessId,actorId,action,
    entityType:'EcomListing',entityId:l.id,details}});
}
export async function syncLow(tx:Tx,l:EcomListing) {
  const q=replenish(l);
  const pending=await tx.ecomRestock.findFirst({where:{listingId:l.id,status:'PENDING'}});
  if (pending && !pending.automatic) return;
  if (!pending && q>0) {
    const id=randomUUID();
    await tx.ecomRestock.create({data:{id,listingId:l.id,status:'PENDING',automatic:true,quantity:q}});
    await event(tx,l,'ECOM_LOW_STOCK_REQUEST',{id,quantity:q});
  } else if (pending && pending.quantity!==q) {
    await tx.ecomRestock.update({where:{id:pending.id},data:q>0?{quantity:q}:{status:'CANCELLED'}});
    await event(tx,l,'ECOM_LOW_STOCK_REVISED',{id:pending.id,quantity:q});
  }
}
export async function balance(tx:Tx,l:EcomListing) {
  const b=await tx.stockBalance.findUnique({where:{locationId_variantId:{
    locationId:l.warehouseId,variantId:l.variantId}}});
  requireStock(b && b.reservedOnline>=l.allocated);
  return b;
}
export async function cost(tx:Tx,l:EcomListing) {
  const b=await balance(tx,l);
  const control=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'}});
  if (!control?.enabled || control.method!=='WEIGHTED_AVERAGE') return null;
  const c=await tx.inventoryCostBalance.findUnique({where:{locationId_variantId:{
    locationId:l.warehouseId,variantId:l.variantId}}});
  if (!c || c.quantity<=0 || c.quantity!==b.onHand || !c.totalValue.gt(0)) return null;
  const value=c.totalValue.div(c.quantity).toDecimalPlaces(6);
  return value.gt(0)?value:null;
}
export async function allocate(tx:Tx,l:EcomListing,delta:number) {
  const b=await balance(tx,l);
  const pos=await inventoryPosition(tx,b);
  requireStock(Number.isSafeInteger(delta) && delta!==0 && pos.integrityValid);
  if (delta>0) requireStock(pos.tradeEligible && delta<=pos.uncommittedAvailable);
  else requireStock(-delta<=free(l));
  requireStock((await tx.stockBalance.updateMany({where:{id:b.id,version:b.version},
    data:{reservedOnline:{increment:delta},version:{increment:1}}})).count===1);
  return tx.ecomListing.update({where:{id:l.id},data:{allocated:{increment:delta},version:{increment:1}}});
}

// Internal only. ECOM-03 supplies the authenticated order identity in its serializable transaction.
export async function holdLine(tx:Tx,businessId:string,orderId:string,listingId:string,quantity:number,price:string) {
  gate();
  const l=await tx.ecomListing.findFirstOrThrow({where:{id:listingId,businessId,
    business:{active:true},warehouse:{active:true,type:'WAREHOUSE'},
    variant:{active:true,product:{active:true,enterpriseItemClass:'FOOTWEAR'}}}});
  const old=await tx.ecomHold.findUnique({where:{listingId_orderId:{listingId,orderId}}});
  if (old) {
    requireStock(old.quantity===quantity && old.unitPrice.eq(price) && old.status!=='RELEASED');
    return old;
  }
  requireStock(l.published && l.price && l.price.eq(price) && Number.isSafeInteger(quantity)
    && quantity>0 && free(l)>=quantity);
  const unitCost=await cost(tx,l);
  requireStock(unitCost && (await inventoryPosition(tx,await balance(tx,l))).integrityValid);
  const h=await tx.ecomHold.create({data:{id:randomUUID(),listingId,orderId,quantity,
    unitPrice:l.price,unitCost,status:'HELD'}});
  const changed=await tx.ecomListing.update({where:{id:l.id},data:{
    held:{increment:quantity},version:{increment:1}}});
  await event(tx,l,'ECOM_LINE_HELD',{orderId,quantity,holdId:h.id});
  await syncLow(tx,changed);
  return h;
}
export async function releaseLine(tx:Tx,businessId:string,orderId:string,listingId:string) {
  const h=await tx.ecomHold.findFirstOrThrow({where:{listingId,orderId,listing:{businessId}}});
  if(h.status==='RELEASED') return;
  requireStock(h.status==='HELD');
  await tx.ecomHold.update({where:{id:h.id},data:{status:'RELEASED'}});
  const l=await tx.ecomListing.update({where:{id:listingId},data:{
    held:{decrement:h.quantity},version:{increment:1}}});
  await event(tx,l,'ECOM_LINE_RELEASED',{orderId,quantity:h.quantity});
  await syncLow(tx,l);
}

// Called within the original ERP transfer transaction. No separate inventory posting.
export async function bridge(tx:Tx,t:Transfer,step:'REQUEST'|'APPROVE'|'CANCEL',erpId:string,holdId?:string) {
  if(!t.transferNumber.startsWith('EC2-')) return;
  if(step!=='CANCEL') gate();
  const h=await tx.ecomHold.findFirstOrThrow({where:step==='REQUEST'
    ?{id:holdId!,status:'HELD',transferId:null}:{transferId:t.id},include:{listing:true}});
  const l=h.listing;
  requireStock(t.items.length===1 && l.warehouseId===t.sourceId &&
    t.items[0].variantId===l.variantId && t.items[0].requestedQty===h.quantity);
  if(step!=='CANCEL'){
    const linked=await tx.ecomOrderLine.findFirst({where:{holdId:h.id,orderId:h.orderId,
      order:{businessId:l.businessId,status:'CONFIRMED'}}});
    requireStock(linked);
    requireStock(await tx.location.count({where:{id:t.destinationId,type:'ONLINE',active:true}}));
    requireStock(await tx.ecomBusiness.count({where:{id:l.businessId,active:true}}));
  }
  if(step==='REQUEST') {
    requireStock(holdId && h.id===holdId);
    await tx.ecomHold.update({where:{id:h.id},data:{status:'REQUESTED',transferId:t.id}});
  } else {
    const restore=step==='CANCEL' && t.status==='APPROVED';
    requireStock(h.status===(restore?'TRANSFERRED':'REQUESTED'));
    if(step==='APPROVE'||restore) {
      const b=await balance(tx,l);
      const delta=restore?h.quantity:-h.quantity;
      requireStock(restore || l.held>=h.quantity);
      await tx.stockBalance.update({where:{id:b.id},data:{reservedOnline:{increment:delta},version:{increment:1}}});
      const changed=await tx.ecomListing.update({where:{id:l.id},data:{
        allocated:{increment:delta},held:{increment:delta},version:{increment:1}}});
      await syncLow(tx,changed);
    }
    await tx.ecomHold.update({where:{id:h.id},data:step==='APPROVE'
      ?{status:'TRANSFERRED'}:{status:'HELD',transferId:null}});
  }
  await event(tx,l,'ECOM_TRANSFER_'+step,{erpId,orderId:h.orderId,transferId:t.id,quantity:h.quantity});
}
