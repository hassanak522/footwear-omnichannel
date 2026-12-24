import {ConflictException} from '@nestjs/common';
import {Prisma,EcomOrder} from '@prisma/client';
import {outstanding} from './ecom-delivery';

type Tx=Prisma.TransactionClient;
export function requireFlow(ok:unknown,message:string):asserts ok{
  if(!ok)throw new ConflictException(message);
}
const next:Record<string,string[]>={
  DISPATCHED:['IN_TRANSIT','ATTEMPTED','DELIVERED','REFUSED','RETURNING'],
  IN_TRANSIT:['ATTEMPTED','DELIVERED','REFUSED','RETURNING'],
  ATTEMPTED:['ATTEMPTED','IN_TRANSIT','DELIVERED','REFUSED','RETURNING'],
  REFUSED:['RETURNING'],RETURNING:['RTO_ARRIVED'],
};
export function checkTracking(from:string,to:string){
  requireFlow(next[from]?.includes(to),'Invalid shipment transition');
}
export function checkPack(expected:{sku:string,quantity:number}[],actual:{sku:string,quantity:number}[]){
  const map=new Map(actual.map(x=>[x.sku,x.quantity]));
  requireFlow(expected.length>0&&expected.length===actual.length&&map.size===actual.length&&
    expected.every(x=>map.get(x.sku)===x.quantity),'Pack the exact order SKUs and quantities');
}
export async function createDraft(tx:Tx,o:EcomOrder,code?:string){
  const c=await tx.ecomCarrier.findFirst({where:{businessId:o.businessId,active:true,...(code?{code}:{preferred:true})}});
  if(!c)return null;
  const cod=await tx.ecomCod.findUnique({where:{orderId:o.id}});
  const due=outstanding(o.total,cod?.credited??new Prisma.Decimal(0),o.status);
  return tx.ecomShipment.create({data:{orderId:o.id,carrierId:c.id,due,version:1,
    status:c.mode==='CONFIRM'?'QUEUED':'DRAFT'}});
}
export async function syncShipping(tx:Tx,o:EcomOrder,actorId:string){
  if(o.status==='CONFIRMED'&&process.env.ECOM_SHIPPING_ENABLED==='true'&&o.method==='COD'){
    const s=await createDraft(tx,o);
    if(s)await tx.ecomAuditEvent.create({data:{businessId:o.businessId,actorId,entityType:'EcomOrder',
      entityId:o.id,action:'ECOM_SHIPMENT_CREATED',details:{status:s.status,carrierId:s.carrierId}}});
  }
  if(o.status==='CANCELLED'){
    const s=await tx.ecomShipment.findUnique({where:{orderId:o.id}});
    if(s){
      requireFlow(!s.tracking&&!s.dispatchedAt,'Void the carrier booking before cancellation');
      await tx.ecomShipment.delete({where:{orderId:o.id}});
    }
  }
}
