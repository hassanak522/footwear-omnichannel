import {ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {createHash} from 'node:crypto';
import type {Principal} from './auth';
import {reauthenticateOwner} from './owner-authorization';

const batch='WF_CLIENT_OPEN_06',source='WF_CLIENT_SETTLEMENT_10';
const digest=(parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const dec=(amount:string)=>new Prisma.Decimal(amount);
function check(ok:unknown,msg='Opening evidence is inconsistent. Review the saved journals.'):asserts ok{
 if(!ok)throw new ConflictException(msg);
}
type Tx=Prisma.TransactionClient;
type Invoice={role:string;location:string;party:string;partyId:string;name:string;ref:string;amount:string;due:string};
type Plan={site:{id:string;code:string};lines:{role:string;debit:string;credit:string;accountCode:string}[]};
type RecordData={stage:string;cutover:string;fingerprint:string;records:{site:string;id:string}[];plan:Plan[];invoices:Invoice[]};
type Entry={id:string;buyer:boolean;party:string;partyId:string;site:string;locationId:string;account:string;reference:string;
 original:string;paid:string;open:string;key:string;due:string;pending:null;kind:string;client:true};

export async function clientRegister(tx:Tx,scope?:string){
 const saved=await tx.auditLog.findMany({where:{entityType:batch,action:batch+'_POSTED'},take:2,select:{id:true,after:true}});
 const entries:Entry[]=[];
 if(!saved.length)return {entries,cutover:''};
 check(saved.length===1);
 const data=saved[0].after as unknown as RecordData;
 check(data?.stage==='POST'&&Array.isArray(data.plan)&&Array.isArray(data.invoices)&&data.plan.length===data.records.length);
 const journals=await tx.financeJournal.findMany({where:{sourceType:{in:[batch,source]},...(scope?{locationId:scope}:{})},include:{lines:true}});
 const byId=new Map(journals.map(j=>[j.id,j] as const));
 const indexed=new Map<string,Entry>();
 const sums=new Map<string,Prisma.Decimal>();
 const plans=new Map(data.plan.map(p=>[p.site.code,p]));
 for(const i of data.invoices){
  const p=plans.get(i.location);check(p);
  if(scope&&scope!==p.site.id)continue;
  const buyer=i.role==='ACCOUNTS_RECEIVABLE',line=p.lines.find(l=>l.role===i.role);
  check(line&&(buyer||i.role==='ACCOUNTS_PAYABLE')&&dec(i.amount).gt(0));
  const id=digest([saved[0].id,p.site.id,i.role,i.partyId,i.ref]);
  check(!indexed.has(id));
  const group=p.site.id+i.role;
  sums.set(group,(sums.get(group)??dec('0')).plus(i.amount));
  const row:Entry={id,buyer,party:i.party+' · '+i.name,partyId:i.partyId,site:i.location,locationId:p.site.id,account:line.accountCode,
   reference:i.ref,original:i.amount,paid:'0.00',open:i.amount,key:'',due:i.due,pending:null,kind:'Client opening',client:true};
  indexed.set(id,row);entries.push(row);
 }
 for(const p of data.plan){
  if(scope&&scope!==p.site.id)continue;
  const j=byId.get(data.records.find(r=>r.site===p.site.code)?.id??'');
  check(j&&j.locationId===p.site.id&&j.sourceType===batch&&j.sourceId===data.fingerprint&&j.status==='POSTED'&&j.lines.length===p.lines.length);
  for(const l of p.lines){
   check(j.lines.some(v=>v.accountCode===l.accountCode&&v.debit.eq(l.debit)&&v.credit.eq(l.credit)));
   if(['ACCOUNTS_RECEIVABLE','ACCOUNTS_PAYABLE'].includes(l.role))
    check(sums.get(p.site.id+l.role)?.eq(l.role==='ACCOUNTS_RECEIVABLE'?l.debit:l.credit));
  }
  byId.delete(j.id);
 }
 for(const j of byId.values()){
  const row=indexed.get(j.sourceId??'');
  check(row&&row.locationId===j.locationId&&j.status==='POSTED'&&j.sourceType===source&&j.lines.length===2);
  const line=j.lines.find(l=>l.accountCode===row.account),other=j.lines.find(l=>l.accountCode!==row.account);
  check(line&&other);
  const amount=row.buyer?line.credit:line.debit;
  check(amount.gt(0)&&(row.buyer?line.debit:line.credit).eq(0)&&(row.buyer?other.debit:other.credit).eq(amount)&&(row.buyer?other.credit:other.debit).eq(0));
  row.paid=dec(row.paid).plus(amount).toFixed(2);
  row.open=dec(row.original).minus(row.paid).toFixed(2);check(dec(row.open).gte(0));
 }
 for(const r of entries)r.key=digest([r.id,r.open,r.original,r.account]);
 return {entries,cutover:data.cutover};
}

export function withOpenings(entries:Entry[],buyer:boolean,trading:string|null){
 const rows=entries.filter(r=>r.buyer===buyer&&dec(r.open).gt(0));
 const total=rows.reduce((sum,r)=>sum.plus(r.open),dec('0'));
 return {rows,opening:total.toFixed(2),combined:trading==null?null:total.plus(trading).toFixed(2)};
}

export async function settleClient(tx:Tx,user:Principal,values:Record<string,string|null>,body:any){
 check(body.confirmation==='RECORD CLIENT SETTLEMENT'&&body.reviewed===true,'Confirm the invoice and bank evidence.');
 check(typeof body.amount==='string'&&/^\d{1,10}(\.\d{1,2})?$/.test(body.amount),'Check the PKR amount.');
 const amount=dec(body.amount),ref=typeof body.bankReference==='string'?body.bankReference.trim().toUpperCase():'';
 check(/^[A-Z0-9][A-Z0-9._/-]{4,79}$/.test(ref),'Supply a unique bank reference.');
 const reason=await reauthenticateOwner(tx,user,body);
 await tx.$executeRaw`SET LOCAL lock_timeout='5s'`;
 await tx.$executeRaw`LOCK TABLE "FinanceJournal","FinanceJournalLine","FinancePeriodLock" IN SHARE ROW EXCLUSIVE MODE`;
 const {entries,cutover}=await clientRegister(tx);
 const r=entries.find(v=>v.id===body.invoiceId);
 check(r&&r.key===body.key&&body.reference===r.reference,'Refresh Khata and check the invoice balance.');
 check(amount.gt(0)&&amount.lte(r.open),'Amount must be positive and within the outstanding balance.');
 const [clock]=await tx.$queryRaw<{at:Date;start:Date|null}[]>`SELECT now() AS "at",r22e_accounting_cutover() AS "start"`;
 check(clock.start&&clock.start.toISOString()===cutover&&clock.at>=clock.start&&values.R12_ACCOUNTING_POSTING_ENABLED==='true'&&values.R12_ACCOUNTING_CUTOVER_AT===cutover,'Review posting and cutover settings.');
 check(!await tx.financePeriodLock.count({where:{locationId:r.locationId,periodStart:{lte:clock.at},periodEnd:{gte:clock.at}}}),'This accounting period is locked.');
 const maps=JSON.parse(values.R12_ACCOUNTING_ACCOUNT_MAP||'{}')[r.locationId]||{};
 const classes=JSON.parse(values.R12_STATEMENT_ACCOUNT_CLASS_MAP||'{}');
 const bank=maps.RETAIL_SETTLEMENT_BANK;
 check(bank&&bank!==r.account&&classes[bank]==='ASSET'&&maps[r.buyer?'ACCOUNTS_RECEIVABLE':'ACCOUNTS_PAYABLE']===r.account&&
  classes[r.account]===(r.buyer?'ASSET':'LIABILITY')&&[bank,r.account].every(c=>Object.values(maps).filter(x=>x===c).length===1),'Check bank and invoice account mappings.');
 check(await tx.location.count({where:{id:r.locationId,active:true,code:r.site}})&&
  (r.buyer?await tx.wholesaleCustomer.count({where:{id:r.partyId,active:true}}):await tx.supplier.count({where:{id:r.partyId,active:true,procurementBlocked:false}})),'Check the location and party status.');
 const externalKey=source+':BANK:'+ref;
 check(!await tx.financeJournal.findUnique({where:{externalKey}}),'Opening settlement bank reference already recorded.');
 const description=('Opening '+r.reference+' / '+ref).slice(0,290);
 const journal=await tx.financeJournal.create({data:{locationId:r.locationId,createdById:user.id,externalKey,description,sourceId:r.id,sourceType:source,
  lines:{create:[{accountCode:r.buyer?bank:r.account,debit:amount,credit:0,description},
   {accountCode:r.buyer?r.account:bank,debit:0,credit:amount,description}]}},include:{lines:true}});
 check(journal.status==='POSTED'&&journal.lines.length===2&&journal.lines.some(l=>l.accountCode===(r.buyer?bank:r.account)&&l.debit.eq(amount)&&l.credit.eq(0))&&
  journal.lines.some(l=>l.accountCode===(r.buyer?r.account:bank)&&l.credit.eq(amount)&&l.debit.eq(0)));
 const remaining=dec(r.open).minus(amount).toFixed(2);
 await tx.auditLog.create({data:{actorId:user.id,entityType:source,entityId:journal.id,action:'CLIENT_OPENING_SETTLED',
  after:{reason,invoiceId:r.id,partyId:r.partyId,reference:r.reference,bankReference:ref,amount:amount.toFixed(2),remaining,bank}}});
 return {settled:true,remaining,journalId:journal.id};
}
