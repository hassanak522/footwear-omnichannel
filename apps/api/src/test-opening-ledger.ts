import {ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {createHash} from 'node:crypto';
import type {Principal} from './auth';
import {reauthenticateOwner,soleOwner} from './owner-authorization';
import {readSample} from './test-opening';

const batch='WF_TEST_GL_04';
const hash=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
function check(ok:unknown,message:string):asserts ok{if(!ok)throw new ConflictException(message)}
const kinds:Record<string,string>={INVENTORY:'ASSET',INVENTORY_OPENING_OFFSET:'EQUITY',OPENING_EQUITY:'EQUITY',
 RETAIL_CASH:'ASSET',PETTY_CASH:'ASSET',RETAIL_SETTLEMENT_BANK:'ASSET',ACCOUNTS_RECEIVABLE:'ASSET',
 ACCOUNTS_PAYABLE:'LIABILITY',OTHER_LIABILITY:'LIABILITY'};
export type OpeningItem={role:string;partyId:string;party:string;reference:string;amount:number;account:string;bank:string;locationId:string};
export async function openingLedger(tx:Prisma.TransactionClient,user:Principal,values:Record<string,string|null>,version:number,body:any){
 check(await soleOwner(tx,user),'Only the sole active owner may use this test register.');
 const action=body?.action;
 check(['LOAD','PREVIEW','POST','SETTLE'].includes(action),'Unknown action.');
 const write=action==='POST'||action==='SETTLE';
 if(write){
  await tx.$executeRaw`SET LOCAL lock_timeout='5s'`;
  await tx.$executeRaw`LOCK TABLE "FinanceJournal","FinanceJournalLine","FinancePeriodLock" IN SHARE ROW EXCLUSIVE MODE`;
 }
 const saved=await tx.auditLog.findFirst({where:{action:batch+'_POSTED',entityType:batch}});
 const existing=await tx.financeJournal.findMany({where:{externalKey:{startsWith:batch+':'}},include:{lines:true}});
 const cutover=values.R12_ACCOUNTING_CUTOVER_AT;
 const maps=JSON.parse(values.R12_ACCOUNTING_ACCOUNT_MAP||'{}');
 const classes=JSON.parse(values.R12_STATEMENT_ACCOUNT_CLASS_MAP||'{}');
 if(saved){
  check(action==='LOAD'||action==='SETTLE','Opening already recorded. Reload the register.');
  const snapshot=saved.after as any;
  const items:OpeningItem[]=snapshot.items;
  check(items?.length===2&&snapshot.entries.length===3,'Opening evidence incomplete.');
  for(const entry of snapshot.entries){
   const j=existing.find(x=>x.id===entry.id&&x.locationId===entry.locationId);
   check(j&&j.status==='POSTED'&&j.lines.length===entry.lines.length&&entry.lines.every((l:any)=>j.lines.some(x=>
    x.accountCode===l.account&&x.debit.eq(l.debit)&&x.credit.eq(l.credit))),'Opening journal changed. Reconcile before settlement.');
  }
  const register=items.map(item=>{
   const payments=existing.filter(j=>j.sourceId===item.partyId&&j.sourceType===batch+'_'+item.role);
   const paid=payments.reduce((sum,j)=>{
    const line=j.lines.find(l=>l.accountCode===item.account);
    const bank=j.lines.find(l=>l.accountCode===item.bank);
    const ar=item.role==='ACCOUNTS_RECEIVABLE';
    check(j.status==='POSTED'&&j.lines.length===2&&line&&bank&&j.locationId===item.locationId&&
      (ar?line.credit:line.debit).gt(0)&&(ar?line.credit:line.debit).eq(ar?bank.debit:bank.credit)&&
      (ar?line.debit:line.credit).eq(0)&&(ar?bank.credit:bank.debit).eq(0),'Review settlement history before proceeding.');
    return sum.add(ar?line.credit:line.debit);
   },new Prisma.Decimal(0));
   const outstanding=new Prisma.Decimal(item.amount).sub(paid);
   check(outstanding.gte(0),'Opening item overpaid.');
   return {...item,outstanding:outstanding.toFixed(2),paid:paid.toFixed(2),history:payments.map(j=>j.description)};
  });
  const decisions=await tx.auditLog.findMany({where:{entityType:batch,action:batch+'_SETTLED'},select:{entityId:true}});
  const settlements=existing.filter(j=>!snapshot.entries.some((e:any)=>e.id===j.id));
  check(decisions.length===settlements.length&&settlements.every(j=>decisions.some(d=>d.entityId===j.id))&&
   settlements.length===register.reduce((n,i)=>n+i.history.length,0),'Review opening settlement audit history.');
  const key=hash([saved.id,version,register]);
  if(action==='LOAD')return {posted:true,register,key,entries:snapshot.entries,cutover:snapshot.cutover};
  const item=register.find(i=>i.reference===body.reference);
  check(item&&body.key===key&&body.confirmation==='RECORD TEST SETTLEMENT'&&body.reviewed===true,'Refresh and check the selected item.');
  check(values.R12_ACCOUNTING_POSTING_ENABLED==='true'&&cutover===snapshot.cutover&&maps[item.locationId]?.[item.role]===item.account&&
   maps[item.locationId]?.RETAIL_SETTLEMENT_BANK===item.bank,'Accounting settings changed.');
  check(typeof body.amount==='string'&&/^\d{1,8}(\.\d{1,2})?$/.test(body.amount),'Use a positive PKR amount with at most two decimals.');
  const amount=new Prisma.Decimal(body.amount);
  check(amount.gt(0)&&amount.lte(item.outstanding),'Payment exceeds the outstanding balance or is zero.');
  const ref=String(body.bankReference||'').trim().toUpperCase();
  check(/^[A-Z0-9][A-Z0-9._/-]{4,79}$/.test(ref),'Use a unique bank reference (5–80 characters).');
  const externalKey=batch+':BANK:'+ref;
  check(!existing.some(j=>j.externalKey===externalKey),'Bank reference already recorded.');
  const reason=await reauthenticateOwner(tx,user,body);
  const ar=item.role==='ACCOUNTS_RECEIVABLE';
  const description=item.reference+' / '+ref+' / PKR '+amount.toFixed(2);
  const journal=await tx.financeJournal.create({data:{locationId:item.locationId,createdById:user.id,externalKey,description,
   sourceId:item.partyId,sourceType:batch+'_'+item.role,lines:{create:[
    {accountCode:ar?item.bank:item.account,debit:amount,credit:0,description},
    {accountCode:ar?item.account:item.bank,credit:amount,debit:0,description}
   ]}}});
  await tx.auditLog.create({data:{actorId:user.id,entityType:batch,entityId:journal.id,action:batch+'_SETTLED',
   after:{reference:item.reference,partyId:item.partyId,bankReference:ref,amount:amount.toFixed(2),reason,opening:saved.id}}});
  return {settled:true};
 }
 check(!existing.length&&action!=='SETTLE','Opening evidence missing or already in use.');
 const imported=await tx.auditLog.findFirst({where:{entityType:'WF_TEST_OPEN_02',action:'WF_TEST_OPEN_02_STOCK'}});
 check(imported,'Requires the verified Walkify test stock import.');
 const buyers=await tx.wholesaleCustomer.findMany({where:{active:true},select:{id:true,code:true,businessName:true},orderBy:{code:'asc'}});
 const suppliers=await tx.supplier.findMany({where:{active:true,procurementBlocked:false},select:{id:true,code:true,name:true},orderBy:{code:'asc'}});
 if(action==='LOAD')return {posted:false,buyers,suppliers};
 const buyer=buyers.find(b=>b.id===body.customerId),vendor=suppliers.find(s=>s.id===body.supplierId);
 check(buyer&&vendor,'Select the actual test customer and supplier.');
 check(typeof body.csv==='string'&&body.csv.length<10000,'Select the original test worksheet.');
 const sites=await tx.location.findMany({where:{active:true},select:{id:true,code:true,type:true},orderBy:{code:'asc'}});
 const plan=readSample(body.csv,sites);
 const [db]=await tx.$queryRaw<{at:Date|null}[]>`SELECT r22e_accounting_cutover() AS "at"`;
 check(cutover&&values.R12_ACCOUNTING_POSTING_ENABLED==='true'&&db?.at?.toISOString()===cutover&&
  (await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'}}))?.enabled,'Check accounting posting, cutover and costing.');
 check(await tx.financeJournal.count()===30&&await tx.stockMovement.count()===30&&await tx.inventoryCostEvent.count()===30&&
  !(await tx.wholesaleInvoice.count())&&!(await tx.supplierInvoice.count())&&!(await tx.procurementSupplierInvoice.count()),
  'This worksheet requires only the original 30 inventory journals, no subsequent stock movements or invoices.');
 const [docs]=await tx.$queryRaw<{n:number}[]>`SELECT count(*)::int AS n FROM "R12ReconciliationDocumentRegister"
  WHERE "cutoverAt"=r22e_accounting_cutover()`;
 check(!docs.n,'Existing reconciliation documents require separate review.');
 const opening=await tx.$queryRaw<{locationId:string;sku:string;qty:number;amount:string;journalId:string}[]>`
  SELECT e."locationId",v.sku,e."quantityAfter" AS qty,e."valueAfter"::text AS amount,p."journalId"
  FROM "InventoryCostEvent" e JOIN "ProductVariant" v ON v.id=e."variantId"
  JOIN "R12AccountingPostedEvent" p ON p."locationId"=e."locationId" AND p."sourceId"=e.id AND p."eventType"='INVENTORY_OPENING'
  JOIN "InventoryCostBalance" c ON c."locationId"=e."locationId" AND c."variantId"=e."variantId"
  JOIN "StockBalance" b ON b."locationId"=e."locationId" AND b."variantId"=e."variantId"
  WHERE e.type::text='OPENING' AND b."onHand"=e."quantityAfter" AND c.quantity=b."onHand" AND c."totalValue"=e."valueAfter"
  ORDER BY e."locationId",v.sku`;
 check(opening.length===30&&new Set(opening.map(x=>x.journalId)).size===30,'Expected 30 distinct posted opening journals matching current inventory.');
 const journals=await tx.financeJournal.findMany({where:{status:'POSTED'},include:{lines:true}});
 const items:OpeningItem[]=[];
 const entries=plan.map(({site,lines,stock})=>{
  const map=maps[site.id]||{};
  check(Object.entries(kinds).every(([role,kind])=>map[role]&&classes[map[role]]===kind)&&
   new Set(Object.keys(kinds).map(r=>map[r].toUpperCase())).size===Object.keys(kinds).length,'Review opening mappings for '+site.code);
  for(const s of stock){
   const e=opening.find(o=>o.locationId===site.id&&o.sku===s.sku);
   const j=journals.find(x=>x.locationId===site.id&&x.id===e?.journalId);
   check(e&&e.qty===s.qty&&new Prisma.Decimal(e.amount).eq(s.total)&&j&&j.lines.length===2&&
    j.lines.some(l=>l.accountCode===map.INVENTORY&&l.debit.eq(s.total)&&l.credit.eq(0))&&
    j.lines.some(l=>l.accountCode===map.INVENTORY_OPENING_OFFSET&&l.credit.eq(s.total)&&l.debit.eq(0)),
    'Opening evidence mismatch for '+site.code+' / '+s.sku);
  }
  check(lines.reduce((n,l)=>n+l.debit-l.credit,0)===0,'Unbalanced location.');
  return {locationId:site.id,location:site.code,lines:lines.map(l=>{
   const ar=l.role==='ACCOUNTS_RECEIVABLE';
   if(ar||l.role==='ACCOUNTS_PAYABLE')items.push({role:l.role,reference:l.reference,amount:l.credit+l.debit,
    partyId:ar?buyer.id:vendor.id,party:ar?buyer.code+' · '+buyer.businessName:vendor.code+' · '+vendor.name,
    account:map[l.role],bank:map.RETAIL_SETTLEMENT_BANK,locationId:site.id});
   return {...l,account:String(map[l.role])};
  })};
 });
 check(items.length===2,'Check opening invoice references.');
 const key=hash([batch,version,cutover,entries,items,opening]);
 if(action==='PREVIEW')return {key,entries,items,cutover};
 check(body.key===key&&body.reviewed===true&&body.confirmation==='POST TEST OPENING'&&body.backup===true,'Confirm backup and review a fresh preview.');
 const reason=await reauthenticateOwner(tx,user,body);
 const records:Array<(typeof entries)[number]&{id:string}>=[];
 for(const entry of entries){
  const journal=await tx.financeJournal.create({data:{locationId:entry.locationId,createdById:user.id,sourceType:batch,
   sourceId:imported.id,externalKey:batch+':'+entry.locationId,createdAt:new Date(cutover),
   description:'TEST opening balances / '+entry.location,lines:{create:entry.lines.map(l=>({
    accountCode:l.account,description:l.reference,debit:l.debit,credit:l.credit}))}}});
  records.push({...entry,id:journal.id});
 }
 const finalLines=await tx.financeJournalLine.findMany({where:{journal:{status:'POSTED'}},include:{journal:{select:{locationId:true}}}});
 for(const entry of entries){
  const map=maps[entry.locationId];
  const amounts=new Map<string,number>();
  for(const l of finalLines.filter(x=>x.journal.locationId===entry.locationId)){
   amounts.set(l.accountCode,(amounts.get(l.accountCode)||0)+Number(l.debit)-Number(l.credit));
  }
  for(const l of entry.lines){
   const target=l.role==='INVENTORY_OPENING_OFFSET'?0:l.debit-l.credit;
   check(amounts.get(l.account)===target,'Ledger reconciliation failed at '+entry.location);
  }
  check(amounts.get(map.INVENTORY)===plan.find(x=>x.site.id===entry.locationId)?.value,'Inventory changed during posting.');
 }
 await tx.auditLog.create({data:{actorId:user.id,entityType:batch,entityId:key,action:batch+'_POSTED',
  after:JSON.parse(JSON.stringify({version,cutover,entries:records,items,reason,source:imported.id,backup:true}))}});
 return {posted:true};
}
