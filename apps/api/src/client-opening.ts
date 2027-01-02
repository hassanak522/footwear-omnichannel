import {settleClient} from './opening-khata';
import {ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {createHash,randomUUID} from 'node:crypto';
import type {Principal} from './auth';
import {reauthenticateOwner,soleOwner} from './owner-authorization';
import {operationalReadiness} from './operational-readiness';

const batch='WF_CLIENT_OPEN_06';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
function requireCheck(pass:unknown,why:string):asserts pass{if(!pass)throw new ConflictException(why)}
type Site={id:string;code:string};
const header='location,role,reference,quantity,unit_cost_pkr,debit_pkr,credit_pkr';
const clientHeader=header+',party_code,invoice_date,due_date';
const isInvoice=(role:string)=>role==='ACCOUNTS_RECEIVABLE'||role==='ACCOUNTS_PAYABLE';
function validDay(v:string){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
 const d=new Date(v+'T00:00:00Z');
 return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;
}
const roles=['STOCK','RETAIL_CASH','PETTY_CASH','RETAIL_SETTLEMENT_BANK','ACCOUNTS_RECEIVABLE','ACCOUNTS_PAYABLE','OTHER_LIABILITY','OPENING_EQUITY','FIXED_ASSET','EMPLOYEE_ADVANCE','LOAN_PAYABLE','ACCUMULATED_DEPRECIATION','RETAIL_CARD_CLEARING','RETAIL_OTHER_CLEARING','GOODS_RECEIVED_NOT_INVOICED','CUSTOMER_CREDIT_LIABILITY','RETAIL_REFUND_LIABILITY','LANDED_COST_PAYABLE'];
const credits=new Set(['ACCOUNTS_PAYABLE','OTHER_LIABILITY','OPENING_EQUITY','LOAN_PAYABLE','ACCUMULATED_DEPRECIATION','GOODS_RECEIVED_NOT_INVOICED','CUSTOMER_CREDIT_LIABILITY','RETAIL_REFUND_LIABILITY','LANDED_COST_PAYABLE']);
function parseLine(text:string){
 const cells:string[]=[];
 let field='',quoted=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(c==='"'){
   if(quoted&&text[i+1]==='"'){field+='"';i++;}
   else quoted=!quoted;
  }else if(!quoted&&c===','){cells.push(field.trim());field='';}
  else field+=c;
 }
 if(quoted)throw Error('Unclosed quotation mark');
 return [...cells,field.trim()];
}
function verify(csv:string,sites:Site[],skus:string[],client=false){
 const lines=csv.replace(/^\uFEFF/,'').split(/\r?\n/);
 const fields=parseLine(lines[0]);
 const extended=client&&fields.length===10&&fields.join(',')===clientHeader;
 if(!extended&&(fields.length!==7||fields.join(',')!==header))throw Error('Use the template for the selected worksheet purpose.');
 const invoices:{location:string;role:string;ref:string;party:string;issued:string;due:string;amount:number}[]=[];
 if(lines.length>5002||csv.length>1000000)throw Error('Use up to 5,000 lines and 1 MB.');
 const seen=new Set<string>(),allowed=new Set(skus);
 const errors:string[]=[];
 let debit=0,credit=0,stock=0,units=0,count=0;
 const details:{location:string;role:string;ref:string;qty:number;amount:number}[]=[];
 const totals=new Map<string,number>();
 function cents(v:string){
  if(!/^\d{1,10}(\.\d{1,2})?$/.test(v))throw Error('Use positive PKR amounts without separators, up to two decimals.');
  const [a,b='']=v.split('.');
  return Number(a)*100+Number(b.padEnd(2,'0'));
 }
 lines.forEach((line,index)=>{
  if(!index||!line.trim())return;
  try{
   if(!/^(?:"(?:[^"]|"")*"|[^",]*)(?:,(?:"(?:[^"]|"")*"|[^",]*))*$/.test(line))throw Error('Invalid CSV quoting.');
   const cells=parseLine(line);
   const [location,role,ref,q,cost,d,c,party='',issued='',due='']=cells;
   if(cells.length!==fields.length||!sites.some(s=>s.code===location)||!roles.includes(role))throw Error('Check columns, location and role.');
   if(!ref||ref.length>160||/^[=+@-]/.test(ref))throw Error('Enter a safe SKU or reference.');
   if(client&&isInvoice(role)){
    if(!extended)throw Error('Use the client template with party_code, invoice_date and due_date for open invoices.');
    if(!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(party))throw Error('Enter a customer or supplier code.');
    if(!validDay(issued)||!validDay(due)||issued>due)throw Error('Check invoice and due dates (YYYY-MM-DD).');
   }else if(party||issued||due)throw Error('Only customer and supplier invoices use party and date fields.');
   const key=JSON.stringify([location,role,party.toUpperCase(),ref.toUpperCase()]);
   if(seen.has(key))throw Error('Duplicate location, role and reference.');
   let amount=0;
   if(role==='STOCK'){
    if(!allowed.has(ref))throw Error('Unknown or inactive SKU '+ref);
    if(!/^[1-9]\d{0,5}$/.test(q)||d||c)throw Error('Stock needs quantity and unit cost only.');
    amount=Number(q)*cents(cost);
   }else{
    if(q||cost||(credits.has(role)?d:c))throw Error('Use only the '+(credits.has(role)?'credit':'debit')+' column for '+role);
    amount=cents(credits.has(role)?c:d);
   }
   if(amount<=0||!Number.isSafeInteger(debit+credit+amount)||debit+credit+amount>999999999999999)throw Error('Amount is zero or exceeds the worksheet limit.');
   if(client&&isInvoice(role))invoices.push({location,role,ref,party,issued,due,amount});
   details.push({location,role,ref,qty:Number(q),amount});seen.add(key);count++;
   if(role==='STOCK'){stock+=amount;units+=Number(q);}
   if(credits.has(role))credit+=amount;else debit+=amount;
   const summary=location+' / '+role;
   totals.set(summary,(totals.get(summary)??0)+amount);
  }catch(e){errors.push('Row '+(index+1)+' · '+(e instanceof Error?e.message:'Invalid row'))}
 });
 return {details,errors,debit,credit,stock,units,count,totals,invoices,balanced:count>0&&!errors.length&&debit===credit};
}
const types:Record<string,string>={
 INVENTORY:'ASSET',INVENTORY_OPENING_OFFSET:'EQUITY',OPENING_EQUITY:'EQUITY',
 RETAIL_CASH:'ASSET',PETTY_CASH:'ASSET',RETAIL_SETTLEMENT_BANK:'ASSET',ACCOUNTS_RECEIVABLE:'ASSET',
 RETAIL_CARD_CLEARING:'ASSET',RETAIL_OTHER_CLEARING:'ASSET',ACCOUNTS_PAYABLE:'LIABILITY',
 OTHER_LIABILITY:'LIABILITY',GOODS_RECEIVED_NOT_INVOICED:'LIABILITY',CUSTOMER_CREDIT_LIABILITY:'LIABILITY',
 RETAIL_REFUND_LIABILITY:'LIABILITY',LANDED_COST_PAYABLE:'LIABILITY',FIXED_ASSET:'ASSET',
 EMPLOYEE_ADVANCE:'ASSET',LOAN_PAYABLE:'LIABILITY'
};
const decimal=(v:number)=>(v/100).toFixed(2);
export async function clientOpening(tx:Prisma.TransactionClient,user:Principal,values:Record<string,string|null>,version:number,body:any){
 requireCheck(await soleOwner(tx,user),'The sole active owner must review client openings.');
 const action=body?.action;
 if(action==='SETTLE_CLIENT')return settleClient(tx,user,values,body);
 requireCheck(['LOAD','PREVIEW','STOCK','POST'].includes(action),'Unknown opening action.');
 const prior=await tx.auditLog.findFirst({where:{entityType:batch,action:batch+'_STOCK'}});
 const saved=await tx.auditLog.findFirst({where:{entityType:batch,action:batch+'_POSTED'}});
 if(action==='LOAD')return {stage:saved?'POSTED':prior?'VALUATION':'EMPTY',record:saved?.after??prior?.after??null};
 requireCheck(!saved,'Client opening already posted. Load the saved record.');
 const {day,csv}=body;
 requireCheck(body.version===version&&typeof day==='string'&&validDay(day)&&day<=new Date(Date.now()+18000000).toISOString().slice(0,10)&&
  typeof csv==='string'&&csv.trim().split(/\r?\n/)[0]===clientHeader&&csv.length<=1000000,'Refresh settings and use a dated client worksheet with ten columns.');
 const fingerprint=hash(JSON.stringify([day,csv.trim().replace(/\r/g,'')]));
 requireCheck(!prior||(prior.after as any)?.fingerprint===fingerprint,'Resume with the exact worksheet used for the stock import.');
 if(action!=='PREVIEW'){
  await tx.$executeRaw`SET LOCAL lock_timeout='5s'`;
  await tx.$executeRaw`LOCK TABLE "StockBalance","StockMovement","InventoryCostControl","FinanceJournal","FinanceJournalLine","FinancePeriodLock" IN SHARE ROW EXCLUSIVE MODE`;
 }
 const {sites,counts}=await operationalReadiness(tx,values,version,false,user);
 requireCheck(![counts.paymentReviews,counts.unresolvedExchanges,counts.sales,counts.purchaseOrders,counts.receipts,counts.supplierInvoices,counts.wholesaleInvoices,counts.wholesaleOrders,counts.wholesalePayments,counts.payrollRuns,
  counts.badStock,counts.inactiveStock,counts.openCounts,counts.transitLines,counts.openShifts,counts.reservations,counts.offlineAuthorizations,counts.offlineExceptions,counts.stockConflicts].some(Boolean)&&
  !await tx.auditLog.findFirst({where:{entityType:{in:['WF_TEST_OPEN_02','WF_TEST_GL_04']}}})&&
  !await tx.supplierInvoice.count()&&!await tx.r12ExpenseRequest.count()&&
  !await tx.enterpriseChannelStock.count({where:{OR:[{allocated:{not:0}},{reserved:{not:0}}]}}),
  'Trading, test data or reservations exist. Use a clean client database.');
 const variants=await tx.productVariant.findMany({where:{active:true,product:{active:true,enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY']}}},select:{sku:true,id:true}});
 const ids=new Map(variants.map(v=>[v.sku,v.id]));
 let sheet:ReturnType<typeof verify>;
 try{sheet=verify(csv,sites,variants.map(v=>v.sku),true)}catch{throw new ConflictException('Check the CSV format and size.')}
 requireCheck(sheet.balanced&&sheet.count<=5000,sheet.errors[0]||'Use a balanced worksheet with up to 5,000 rows.');
 const buyers=await tx.wholesaleCustomer.findMany({where:{active:true},select:{id:true,code:true,businessName:true}});
 const vendors=await tx.supplier.findMany({where:{active:true,procurementBlocked:false},select:{id:true,code:true,name:true}});
 const seen=new Set<string>();
 const invoices=sheet.invoices.map(i=>{
  const k=JSON.stringify([i.role,i.party.toUpperCase(),i.ref.toUpperCase()]);
  const party=i.role==='ACCOUNTS_RECEIVABLE'?buyers.find(p=>p.code===i.party):vendors.find(p=>p.code===i.party);
  requireCheck(party&&i.issued<=day&&!seen.has(k),'Check invoice date, unique reference and active party for '+i.ref);
  seen.add(k);
  return {...i,amount:decimal(i.amount),partyId:party.id,name:'businessName' in party?party.businessName:party.name};
 });
 const maps=JSON.parse(values.R12_ACCOUNTING_ACCOUNT_MAP||'{}'),classes=JSON.parse(values.R12_STATEMENT_ACCOUNT_CLASS_MAP||'{}');
 const plan=sites.map(site=>{
  const rows=sheet.details.filter(r=>r.location===site.code);
  const stock=rows.filter(r=>r.role==='STOCK').map(r=>({sku:r.ref,qty:r.qty,total:decimal(r.amount),variantId:ids.get(r.ref)!}));
  const grouped=new Map<string,number>();
  for(const r of rows){
   requireCheck(!/^TEST[-_]/i.test(r.ref),'Test references are excluded from live openings.');
   const role=r.role==='STOCK'?'INVENTORY_OPENING_OFFSET':r.role;
   grouped.set(role,(grouped.get(role)||0)+r.amount);
  }
  const used=new Set<string>();
  function account(role:string){
   const code=maps[site.id]?.[role];
   requireCheck(types[role]&&typeof code==='string'&&code&&classes[code]===types[role]&&!used.has(code.toUpperCase()),'Check distinct classified accounts for '+role+' at '+site.code);
   used.add(code.toUpperCase());return code;
  }
  const inventory=stock.length?account('INVENTORY'):'';
  let net=0;
  const lines=Array.from(grouped,([role,n])=>{
   requireCheck(n<100000000000000,'Account exceeds the journal amount limit.');
   const credit=credits.has(role);net+=credit?-n:n;
   return {role,accountCode:account(role),debit:decimal(credit?0:n),credit:decimal(credit?n:0)};
  });
  requireCheck(net===0,'Balance '+site.code+' separately. Debit less credit PKR '+decimal(net)+'. Verify the equity allocated to this location.');
  return {site:{id:site.id,code:site.code},stock,inventory,lines};
 }).filter(p=>p.lines.length);
 const n=plan.reduce((t,p)=>t+p.stock.length,0);
 const stage=n&&!prior?'STOCK':'POST';
 requireCheck(await tx.stockBalance.count({where:{onHand:{not:0}}})===(prior?n:0),'Existing stock must match the saved opening.');
 if(prior){
  const original=prior.after as any;
  requireCheck(JSON.stringify(original?.invoices?.map((i:any)=>i.partyId))===JSON.stringify(invoices.map(i=>i.partyId)),
   'Party identities changed after stock import.');
 }
 const control=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'}});
 const cutover=values.R12_ACCOUNTING_CUTOVER_AT;
 requireCheck(!await tx.financePeriodLock.count(),'Review existing period locks before opening.');
 if(stage==='STOCK'){
  requireCheck(control&&!control.enabled&&!cutover&&values.R12_ACCOUNTING_POSTING_ENABLED!=='true'&&!counts.journals&&!counts.movements&&!counts.costEvents&&sites.every(s=>s.units===0)&&
   !await tx.inventoryValuationAuthorization.count()&&!await tx.inventoryCostBalance.count(),'Stock requires an unused register with inactive costing and posting. Check the global costing control.');
 }else{
  const [db]=await tx.$queryRaw<{at:Date|null}[]>`SELECT r22e_accounting_cutover() AS "at"`;
  requireCheck(cutover&&values.R12_ACCOUNTING_POSTING_ENABLED==='true'&&db?.at&&db.at.toISOString()===cutover&&db.at.getTime()<=Date.now()&&
   new Date(db.at.getTime()+18000000).toISOString().slice(0,10)===day&&(!n||control?.enabled),
   'Finish costing and set the accounting cutover to the worksheet date in Pakistan time.');
  requireCheck(await tx.financeJournal.count()===n&&await tx.stockMovement.count()===n&&await tx.inventoryCostEvent.count()===n&&
   await tx.inventoryCostBalance.count()===n&&!await tx.supplierInvoice.count()&&!await tx.procurementSupplierInvoice.count(),
   'Only posted opening inventory may exist. Review costing and the journal register.');
 const [docs]=await tx.$queryRaw<{n:number}[]>`SELECT count(*)::int AS n FROM "R12ReconciliationDocumentRegister"
  WHERE "cutoverAt"=r22e_accounting_cutover()`;
 requireCheck(!docs.n,'Existing reconciliation documents require separate review.');
 const opening=await tx.$queryRaw<{locationId:string;sku:string;qty:number;amount:string;journalId:string}[]>`
  SELECT e."locationId",v.sku,e."quantityAfter" AS qty,e."valueAfter"::text AS amount,p."journalId"
  FROM "InventoryCostEvent" e JOIN "ProductVariant" v ON v.id=e."variantId"
  JOIN "R12AccountingPostedEvent" p ON p."locationId"=e."locationId" AND p."sourceId"=e.id AND p."eventType"='INVENTORY_OPENING'
  JOIN "InventoryCostBalance" c ON c."locationId"=e."locationId" AND c."variantId"=e."variantId"
  JOIN "StockBalance" b ON b."locationId"=e."locationId" AND b."variantId"=e."variantId"
  WHERE e.type::text='OPENING' AND b."onHand"=e."quantityAfter" AND c.quantity=b."onHand" AND c."totalValue"=e."valueAfter"
  ORDER BY e."locationId",v.sku`;
  requireCheck(opening.length===n&&new Set(opening.map(x=>x.journalId)).size===n,'Review inventory opening journal links.');
  const journals=await tx.financeJournal.findMany({where:{status:'POSTED'},include:{lines:true}});
  for(const p of plan){
   for(const s of p.stock){
    const event=opening.find(o=>o.locationId===p.site.id&&o.sku===s.sku);
    const j=journals.find(o=>o.id===event?.journalId&&o.locationId===p.site.id);
    requireCheck(event&&event.qty===s.qty&&new Prisma.Decimal(event.amount).eq(s.total)&&j&&j.lines.length===2&&
     j.lines.some(l=>l.accountCode===p.inventory&&l.debit.eq(s.total)&&l.credit.eq(0))&&
     j.lines.some(l=>l.accountCode===maps[p.site.id].INVENTORY_OPENING_OFFSET&&l.credit.eq(s.total)&&l.debit.eq(0)),
     'Review posted inventory for '+p.site.code+' / '+s.sku);
   }
  }
 }
 const key=hash(JSON.stringify([batch,stage,version,fingerprint,plan,invoices,cutover,user.id]));
 const summary={day,stage,plan,invoices,fingerprint,total:decimal(sheet.debit),units:sheet.units,stockValue:decimal(sheet.stock),n};
 if(action==='PREVIEW')return {...summary,key};
 requireCheck(action===stage&&body.key===key&&body.backupVerified===true&&body.reviewed===true&&body.operationsPaused===true&&
  body.confirmation===(stage==='STOCK'?'IMPORT CLIENT STOCK':'POST CLIENT OPENING'),'Review a fresh preview and confirm backup, records and pause.');
 const reason=await reauthenticateOwner(tx,user,body);
 requireCheck(reason.length<=200,'Use a reason of 10–200 characters.');
 const records:{id:string;site:string}[]=[];
 if(stage==='STOCK'){
  await tx.$executeRaw`LOCK TABLE "InventoryValuationAuthorization" IN SHARE ROW EXCLUSIVE MODE`;
  for(const {site,stock} of plan){
   for(const s of stock){
    const locationId=site.id,variantId=s.variantId;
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
 if(stage==='POST'){
  for(const p of plan){
   const journal=await tx.financeJournal.create({data:{locationId:p.site.id,createdById:user.id,sourceType:batch,
    sourceId:fingerprint,externalKey:batch+':'+p.site.id,createdAt:new Date(cutover!),
    description:'Client opening / '+p.site.code+' / '+day,lines:{create:p.lines.map(l=>({
     accountCode:l.accountCode,description:'Opening '+l.role,debit:l.debit,credit:l.credit}))}},include:{lines:true}});
   requireCheck(journal.status==='POSTED'&&journal.lines.length===p.lines.length&&p.lines.every(line=>journal.lines.some(
    l=>l.accountCode===line.accountCode&&l.debit.eq(line.debit)&&l.credit.eq(line.credit))),'Posted opening could not be verified.');
   const petty=p.lines.find(l=>l.role==='PETTY_CASH');
   if(petty){
    const evidence=body.cashCounts?.[p.site.id];
    const ref=typeof evidence?.reference==='string'?evidence.reference.trim():'';
    requireCheck(typeof evidence?.amount==='string'&&/^\d{1,12}(\.\d{1,2})?$/.test(evidence.amount)&&
     new Prisma.Decimal(evidence.amount).eq(petty.debit)&&ref.length>=3&&ref.length<=160,
     'Confirm the physical petty cash count and evidence for '+p.site.code);
    await tx.$executeRaw`INSERT INTO "WFOpeningCash" ("journalId","locationId","accountCode",amount,evidence,"verifiedBy")
     VALUES (${journal.id}::uuid,${p.site.id}::uuid,${petty.accountCode},${petty.debit}::numeric,${ref},${user.id}::uuid)`;
    const [balance]=await tx.$queryRaw<{v:string}[]>`SELECT r12_petty_cash_balance(${p.site.id}::uuid)::text AS v`;
    requireCheck(new Prisma.Decimal(balance.v).eq(petty.debit),'Opening cash could not be reconciled.');
   }
   records.push({id:journal.id,site:p.site.code});
  }
 }
 const record={...summary,records,version,cutover:cutover??null,reason,csv,backupVerified:true,operationsPaused:true,reviewed:true};
 await tx.auditLog.create({data:{actorId:user.id,entityType:batch,entityId:key,action:batch+(stage==='STOCK'?'_STOCK':'_POSTED'),
  after:JSON.parse(JSON.stringify(record))}});
 return {saved:true,stage,records};
}
