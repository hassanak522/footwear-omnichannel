import {Prisma} from '@prisma/client';
import {EcomPrincipal} from './ecom-foundation';
import {ensure} from './ecom-orders';

type Tx=Prisma.TransactionClient;
const D=Prisma.Decimal;
export const financeEnabled=()=>process.env.ECOM_FINANCE_ENABLED==='true';
export const sources=['DELIVERY','REMITTANCE','REFUND','COST_RETURN'];
export const categories=['MARKETING','PACKAGING','PHOTOGRAPHY','HOSTING','ONLINE_STAFF','GATEWAY','OTHER_ONLINE'];
export const manualKinds=['INITIAL_CAPITAL','DOMAIN_FUNDING','BUSINESS_EXPENSE','PERSONAL_EXPENSE'];
type Pair={debit:string,credit:string,amount:Prisma.Decimal};
function entry(debit:string,credit:string,amount:Prisma.Decimal):Pair{
  ensure(amount.isFinite()&&amount.gte(0)&&amount.decimalPlaces()<=6,'Invalid entry amount');
  return {debit,credit,amount};
}
type Draft={kind:string,source:string,effectiveAt:Date,memo:string,evidence:Prisma.InputJsonObject,pairs:Pair[]};
export async function propose(tx:Tx,p:EcomPrincipal,id:string,d:Draft){
  const {pairs,...data}=d,businessId=p.businessId;
  const entries=pairs.filter(x=>x.amount.gt(0)).map((x,position)=>({...x,position}));
  ensure(entries.length>0,'Empty voucher');
  ensure(!await tx.ecomVoucher.count({where:{businessId,claim:d.source}}),'Source already submitted');
  await tx.ecomVoucher.create({data:{...data,id,businessId,claim:d.source,makerId:p.memberId,state:'PENDING',
    entries:{create:entries}}});
  const result={id,kind:d.kind,state:'PENDING'};
  await tx.ecomAuditEvent.create({data:{businessId,actorId:p.memberId,entityType:'EcomVoucher',entityId:id,
    action:'ECOM_FINANCE_SUBMIT',details:result}});
  return result;
}
export function manualDraft(p:EcomPrincipal,d:{kind:string,category:string,reference:string,amount:string,memo:string,date:string}):Draft{
  const amount=new D(d.amount),effectiveAt=new Date(d.date+'T00:00:00+05:00');
  ensure(amount.gt(0)&&amount.decimalPlaces()<=2&&Number.isFinite(effectiveAt.getTime())&&effectiveAt<=new Date()
    &&new Date(effectiveAt.getTime()+18000000).toISOString().slice(0,10)===d.date,'Invalid PKR amount or business date');
  const capital=['INITIAL_CAPITAL','DOMAIN_FUNDING'].includes(d.kind);
  ensure(manualKinds.includes(d.kind)&&(capital?d.category==='CAPITAL':categories.includes(d.category)),'Invalid category');
  const role=p.role;
  const pair=capital?entry('BANK','CAPITAL_'+role,amount):
    entry('EXPENSE_'+d.category,d.kind==='PERSONAL_EXPENSE'?'REIMBURSE_'+role:'BANK',amount);
  return {kind:d.kind,source:'MANUAL:'+d.reference.toUpperCase(),effectiveAt,memo:d.memo.trim(),
    evidence:{category:d.category,role,memberId:p.memberId},pairs:[pair]};
}
async function approved(tx:Tx,businessId:string,orderId:string){
  ensure(await tx.ecomVoucher.count({where:{businessId,claim:'DELIVERY:'+orderId,state:'APPROVED'}})===1,
    'Approve the delivery first');
}
export async function sourceDraft(tx:Tx,businessId:string,kind:string,key:string):Promise<Draft>{
  const id=key.toLowerCase(),source=kind+':'+id;
  if(kind==='DELIVERY'){
    const o=await tx.ecomOrder.findFirst({where:{id,businessId,currency:'PKR',method:'COD'},
      include:{shipment:{include:{carrier:true}},cod:true,lines:{include:{hold:{include:{listing:true,transfer:true}}}}}});
    ensure(o&&o.shipment?.status==='DELIVERED'&&o.shipment.deliveredAt&&o.shipment.dispatchedAt&&
      o.shipment.carrier.businessId===businessId&&o.lines.length,'Delivered COD order required');
    const advance=o.cod?.credited??new D(0);
    ensure(o.total.eq(o.subtotal.plus(o.shipping))&&o.shipment.due.plus(advance).eq(o.total)&&
      (advance.eq(0)||(o.cod?.state==='VERIFIED'&&o.cod.receiptKey)),'Reconcile COD advance and totals');
    let subtotal=new D(0);
    const pairs=[entry('COURIER_RECEIVABLE','PRODUCT_SALES',o.subtotal),entry('COURIER_RECEIVABLE','DELIVERY_INCOME',o.shipping),
      entry('BANK','COURIER_RECEIVABLE',advance)];
    const costs:{lineId:string,quantity:number,cost:string}[]=[];
    for(const l of o.lines){
      const h=l.hold;
      const sale=await tx.stockMovement.findUnique({where:{idempotencyKey:'ec5:'+h.id}});
      ensure(h.quantity>0&&h.orderId===id&&h.listing.businessId===businessId&&sale&&sale.referenceType==='ECOM_ORDER'
        &&sale.referenceId===id&&sale.type==='SALE'&&sale.variantId===h.listing.variantId&&sale.locationId===h.transfer?.destinationId
        &&sale.quantityDelta===-h.quantity,'Dispatch evidence missing');
      const cost=await tx.inventoryCostEvent.findUnique({where:{movementId:sale.id}});
      ensure(cost&&cost.quantityDelta===-h.quantity&&cost.valueDelta.lt(0)&&cost.variantId===sale.variantId
        &&cost.locationId===sale.locationId,'Reconcile original ERP cost');
      subtotal=subtotal.plus(h.unitPrice.mul(h.quantity));
      costs.push({lineId:l.id,quantity:h.quantity,cost:cost.valueDelta.abs().toFixed(6)});
      pairs.push(entry('FOOTWEAR_COST','FOOTWEAR_PAYABLE',cost.valueDelta.abs()));
    }
    ensure(subtotal.eq(o.subtotal),'Order line mismatch');
    return {kind,source,memo:o.number,effectiveAt:o.shipment.deliveredAt,evidence:{orderId:id,costs},pairs};
  }
  if(kind==='REMITTANCE'){
    const b=await tx.ecomRemittance.findFirst({where:{id,state:'VERIFIED',carrier:{businessId}},
      include:{lines:{include:{shipment:{include:{order:true}}}}}});
    ensure(b&&b.reviewedAt&&b.lines.length&&b.gross.minus(b.charges).eq(b.received),'Verified statement required');
    let gross=new D(0),freight=new D(0),rto=new D(0),other=new D(0);
    const delivered:string[]=[];
    for(const l of b.lines){
      const s=l.shipment;
      ensure(s.order.businessId===businessId&&l.claim===l.orderId&&s.carrierId===b.carrierId&&s.status===l.outcome
        &&l.collected.eq(l.due)&&(s.status==='DELIVERED'?s.due.eq(l.due):s.status==='RTO_ARRIVED'&&l.due.eq(0)),
        'Statement mismatch');
      if(s.status==='DELIVERED')delivered.push(l.orderId);
      gross=gross.plus(l.due);freight=freight.plus(l.freight);rto=rto.plus(l.rto);other=other.plus(l.other);
    }
    ensure(await tx.ecomVoucher.count({where:{businessId,state:'APPROVED',claim:{in:delivered.map(x=>'DELIVERY:'+x)}}})
      ===delivered.length,'Approve related deliveries first');
    ensure(gross.eq(b.gross)&&freight.plus(rto).plus(other).eq(b.charges),'Statement totals mismatch');
    return {kind,source,memo:b.statement,effectiveAt:b.reviewedAt,evidence:{batchId:id},pairs:[
      entry('BANK','COURIER_RECEIVABLE',b.received),entry('EXPENSE_FREIGHT','COURIER_RECEIVABLE',freight),
      entry('EXPENSE_RTO','COURIER_RECEIVABLE',rto),entry('EXPENSE_COURIER_OTHER','COURIER_RECEIVABLE',other)]};
  }
  const c=await tx.ecomReturnCase.findFirst({where:{id,status:'AUTHORIZED',kind:'REFUND',line:{order:{businessId}}},
    include:{line:{include:{hold:true}}}});
  ensure(c&&c.authorized>0&&c.refundLimit.eq(c.line.hold.unitPrice.mul(c.authorized)),'Authorized product refund required');
  await approved(tx,businessId,c.line.orderId);
  if(kind==='REFUND'){
    const auth=await tx.ecomAuditEvent.findFirst({where:{businessId,entityType:'EcomReturnCase',entityId:id,action:'ECOM_RETURN_AUTHORIZE'},orderBy:{createdAt:'desc'}});
    ensure(auth,'Refund authorization evidence missing');
    return {kind,source,memo:c.reference,effectiveAt:auth.createdAt,evidence:{caseId:id},
      pairs:[entry('SALES_RETURNS','REFUND_PAYABLE',c.refundLimit)]};
  }
  ensure(kind==='COST_RETURN'&&c.postedAt&&c.received===c.authorized,'Warehouse posting required');
  const m=await tx.stockMovement.findUnique({where:{idempotencyKey:'ec5b:'+id}});
  ensure(m&&m.referenceType==='ECOM_RETURN'&&m.referenceId===id&&m.type==='SALE_RETURN'&&m.quantityDelta===c.received,
    'Check return movement');
  const event=await tx.inventoryCostEvent.findUnique({where:{movementId:m.id}});
  ensure(event&&event.valueDelta.gt(0)&&event.quantityDelta===c.received&&event.variantId===m.variantId,'Missing cost reversal');
  return {kind,source,memo:c.reference,effectiveAt:c.postedAt,evidence:{caseId:id},
    pairs:[entry('FOOTWEAR_PAYABLE','FOOTWEAR_COST',event.valueDelta)]};
}
