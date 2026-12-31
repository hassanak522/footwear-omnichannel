import {ConflictException} from '@nestjs/common';
import type {Prisma} from '@prisma/client';
import {createHash,randomUUID} from 'node:crypto';
import type {Principal} from './auth';
import {reauthenticateOwner} from './owner-authorization';
import {operationalReadiness} from './operational-readiness';

// The rehearsal accepts one reviewed worksheet and site set only. No arbitrary journal or stock input.
const batch='WF_TEST_OPEN_02';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
function requireCheck(pass:unknown,why:string):asserts pass{
 if(!pass)throw new ConflictException(why);
}
type Line={role:string;reference:string;debit:number;credit:number};
export function readSample(csv:string,sites:{code:string;type:string;id:string}[]){
 const source=csv.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
 requireCheck(hash(source)==='41de7235eb6dfc5b74533f198e97b019358019d571cffb15f68e814129cd3e3c','Use the original 38-row TEST worksheet without edits.');
 requireCheck(hash(sites.map(s=>[s.code,s.type,s.id].join('|')).sort().join('\n'))==='a3b8902386de39bd1fe32d04cdd4bfc6a95b6213f03a94ca23efb5f0169b4e8e',
  'These locations do not match the authorized rehearsal.');
 return sites.map(site=>{
  const rows=source.split('\n').slice(1).map(l=>l.split(',')).filter(r=>r[0]===site.code);
  const stock=rows.filter(r=>r[1]==='STOCK').map(r=>({sku:r[2],qty:Number(r[3]),total:Number(r[3])*Number(r[4])}));
  const value=stock.reduce((v,s)=>v+s.total,0);
  const lines:Line[]=rows.filter(r=>r[1]!=='STOCK'&&r[1]!=='OPENING_EQUITY')
   .map(r=>({role:r[1],reference:r[2],debit:Number(r[5]),credit:Number(r[6])}));
  // Illustrative future offset clearing only. The stock operation posts no journals.
  lines.push({role:'INVENTORY_OPENING_OFFSET',reference:'Clear posted opening offset',debit:value,credit:0});
  const equity=lines.reduce((n,l)=>n+l.debit-l.credit,0);
  requireCheck(stock.length===10&&equity===(site.type==='WAREHOUSE'?1650000:425000),'Unexpected location allocation.');
  lines.push({role:'OPENING_EQUITY',reference:'TEST-EQUITY allocated by net assets',debit:0,credit:equity});
  return {site,stock,value,lines,equity};
 });
}

export async function testOpening(tx:Prisma.TransactionClient,user:Principal,values:Record<string,string|null>,version:number,body:any){
 requireCheck(typeof body?.csv==='string'&&body.csv.length<10000&&body.version===version,'Refresh and import the test worksheet again.');
 requireCheck(user.roles.includes('SUPER_ADMIN'),'Owner access required.');
 const {sites,counts}=await operationalReadiness(tx,values,version,false,user);
 const plan=readSample(body.csv,sites);
 const maps=JSON.parse(values.R12_ACCOUNTING_ACCOUNT_MAP||'{}');
 const classes=JSON.parse(values.R12_STATEMENT_ACCOUNT_CLASS_MAP||'{}');
 const required:Record<string,string>={INVENTORY:'ASSET',INVENTORY_OPENING_OFFSET:'EQUITY',
  OPENING_EQUITY:'EQUITY',OTHER_LIABILITY:'LIABILITY',ACCOUNTS_RECEIVABLE:'ASSET',
  RETAIL_SETTLEMENT_BANK:'ASSET',PETTY_CASH:'ASSET',RETAIL_CASH:'ASSET',ACCOUNTS_PAYABLE:'LIABILITY'};
 for(const {site} of plan){
  const codes=Object.entries(required).map(([role,kind])=>{
   const code=maps[site.id]?.[role];
   requireCheck(code&&classes[code]===kind,'Approve Accounts first. Check '+role+' at '+site.code);
   return String(code).toUpperCase();
  });
  requireCheck(new Set(codes).size===codes.length,'Opening accounts must be distinct.');
 }
 const status=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'}});
 requireCheck(status,'Missing global inventory costing control.');
 const prior=await tx.auditLog.findFirst({where:{entityType:batch,action:batch+'_STOCK'}});
 const stage=prior?'DONE':'STOCK';
 const summary=plan.map(({site,stock,lines,equity,value})=>({location:site.code,equity,value,
  units:stock.reduce((n,v)=>n+v.qty,0),lines:lines.map(l=>({...l,account:maps[site.id][l.role]}))}));
 if(stage==='DONE')return {stage,summary};
 const variants=await tx.productVariant.findMany({where:{active:true,product:{active:true,enterpriseItemClass:'FOOTWEAR'}},select:{sku:true,id:true}});
 const ids=new Map(variants.map(v=>[v.sku,v.id]));
 requireCheck(ids.size===10&&plan.every(p=>p.stock.every(l=>ids.has(l.sku))),'Active article SKUs changed.');
 requireCheck(![counts.sales,counts.receipts,counts.supplierInvoices,counts.wholesaleInvoices,counts.wholesaleOrders,counts.wholesalePayments,counts.payrollRuns,
  counts.badStock,counts.inactiveStock,counts.openCounts,counts.transitLines,counts.openShifts,counts.reservations,counts.offlineAuthorizations,counts.offlineExceptions,counts.stockConflicts].some(Boolean),
  'Operational activity or exceptions found. Stop and reconcile before importing.');
 const key=hash(JSON.stringify([batch,version,stage,summary,variants.map(v=>v.sku+":"+v.id).sort()]));
 if(stage==='STOCK'){
  requireCheck(!status.enabled&&counts.variants===10&&!counts.movements&&!counts.journals&&!counts.costEvents&&sites.every(s=>s.units===0)&&
   values.R12_ACCOUNTING_POSTING_ENABLED!=='true'&&!values.R12_ACCOUNTING_CUTOVER_AT&&
   !(await tx.inventoryValuationAuthorization.count())&&!(await tx.inventoryCostBalance.count())&&
   !(await tx.enterpriseChannelStock.count({where:{OR:[{allocated:{not:0}},{reserved:{not:0}}]}})),
   'This rehearsal requires unused inventory, valuation and journal registers.');
 }
 if(body.action==='PREVIEW')return {stage,summary,key};
 requireCheck(body.action===stage&&body.key===key&&body.confirmation==='IMPORT TEST '+stage&&
  body.operationsPaused===true&&body.backupVerified===true,'Review the current stage and confirm the backup and pause.');
 const reason=await reauthenticateOwner(tx,user,body);
 requireCheck(reason.length<=200,"Keep the stock reason within 200 characters.");
 if(body.action==='STOCK'){
  await tx.$executeRaw`SET LOCAL lock_timeout = '4s'`;
  await tx.$executeRaw`LOCK TABLE "StockBalance", "StockMovement", "InventoryValuationAuthorization", "InventoryCostControl" IN SHARE ROW EXCLUSIVE MODE`;
 }
 if(stage==='STOCK'){
  for(const {site,stock} of plan){
   for(const s of stock){
    const locationId=site.id,variantId=ids.get(s.sku)!;
    const idempotencyKey=batch+':'+locationId+':'+variantId;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${locationId+':'+variantId}))`;
    const balance=await tx.stockBalance.upsert({where:{locationId_variantId:{locationId,variantId}},
     create:{locationId,variantId},update:{}});
    requireCheck(!balance.onHand&&!balance.reservedOnline&&!balance.reservedOffline&&!balance.reservedReplenish&&!balance.safetyBuffer&&!balance.quarantined,'Stock is no longer empty.');
    await tx.stockBalance.update({where:{id:balance.id},data:{onHand:s.qty,version:{increment:1}}});
    const movement=await tx.stockMovement.create({data:{locationId,variantId,type:'OPENING_BALANCE',
     quantityDelta:s.qty,idempotencyKey,referenceType:batch,actorId:user.id,notes:reason}});
    // Use the database clock after the movement, not the transaction start timestamp.
    const requestId=randomUUID();
    const [request]=await tx.$queryRaw<{id:string}[]>`
     INSERT INTO "InventoryValuationAuthorization" ("requestId","locationId","variantId","purpose","quantity","totalValue","reason","documentReference","requestedBy","createdAt")
     SELECT ${requestId}::uuid,${locationId}::uuid,${variantId}::uuid,'OPENING',${s.qty}::int,${String(s.total)}::numeric,${reason},${idempotencyKey},${user.id}::uuid,clock_timestamp()::timestamp(3) FROM "StockMovement" m
     WHERE m.id=${movement.id}::uuid AND m."createdAt"<clock_timestamp()::timestamp(3)
     RETURNING id`;
    requireCheck(request,'Could not verify opening movement time. Stock import rolled back.');
    await tx.auditLog.create({data:{actorId:user.id,action:'INVENTORY_VALUATION_REQUESTED',entityType:'INVENTORY_VALUATION',
      entityId:request.id,after:{batch,locationId,variantId,quantity:s.qty,totalValue:s.total,movementId:movement.id}}});
   }
  }
 }
 await tx.auditLog.create({data:{actorId:user.id,entityType:batch,entityId:key,action:batch+'_'+stage,
  after:JSON.parse(JSON.stringify({reason,summary,version,stage,backupVerified:true,operationsPaused:true}))}});
 return {stage,summary,saved:true};
}
