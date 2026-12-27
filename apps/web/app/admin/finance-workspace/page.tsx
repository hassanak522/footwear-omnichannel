'use client';

import {WorkflowTabs,RetailWorkflowTabs} from '../WorkflowNavigation';

import { useEffect, useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import styles from './workspace.module.css';
import OperationalTable from '../OperationalTable';

type PaymentRequest = {
 id:string;
 amount:string;
 reference:string;
 note:string;
 status:string;
 canDecide:boolean;
 canRecordSettlement:boolean;
 settlementRecorded:boolean;
};

type Invoice = {
 invoiceId:string;
 invoiceNumber:string;
 invoiceDate:string;
 supplierName:string;
 invoiced:string;
 recordedSettlements:string;
 outstanding:string;
 pendingRequests:string;
 approvedUnsettled:string;
 uncommitted:string;
 integrityValid:boolean;
 issues:string[];
 requests:PaymentRequest[];
};

type Supplier = {
 supplierId:string;
 supplierName:string;
 invoices:number;
 invoiced:string;
 recordedSettlements:string;
 outstanding:string;
 pendingRequests:string;
 approvedUnsettled:string;
 uncommitted:string;
};

type SupplierReport = {
 integrityValid:boolean;
 summary:Record<string,string|number>;
 suppliers:Supplier[];
 rows:Invoice[];
 warnings:string[];
};

type Variance = {
 id:string;
 shiftId:string;
 locationId:string;
 location?:{name:string;code:string};
 expectedCash:string;
 countedCash:string;
 difference:string;
 status:string;
 reviewedAt?:string;
 reviewNote?:string;
 canResolve:boolean;
};

type VarianceReport = {
 summary:Record<string,string|number>;
 rows:Variance[];
 warning:string;
};

type PurchaseReport = {
 summary:Record<string,string|number>;
 suppliers:Record<string,unknown>[];
 rows:Record<string,unknown>[];
 notes?:string[];
};

type Dialog = {
 kind:'prepare'|'approve'|'reject'|'settle'|'resolve';
 invoice?:Invoice;
 request?:PaymentRequest;
 variance?:Variance;
};

const money=(value:unknown)=>{
 if(value===null||value===undefined||value==='')return 'Unavailable';
 const n=Number(value);
 return Number.isFinite(n)
  ?new Intl.NumberFormat('en-PK',{
   style:'currency',
   currency:'PKR',
   maximumFractionDigits:2
  }).format(n)
  :'Unavailable';
};

const localDate=()=>{
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Karachi',
  year:'numeric',
  month:'2-digit',
  day:'2-digit'
 }).formatToParts(new Date());

 const part=(key:string)=>
  parts.find(p=>p.type===key)?.value??'';

 return `${part('year')}-${part('month')}-${part('day')}`;
};

async function api(path:string,method='GET',body?:unknown,signal?:AbortSignal){

 const response=await fetch('/api/v1'+path,{
  method,
  credentials:'same-origin',
  cache:'no-store',signal,
  headers:body===undefined?undefined:{
   'Content-Type':'application/json'
  },
  body:body===undefined?undefined:JSON.stringify(body)
 });

 const data=await response.json().catch(()=>null);

 if(!response.ok){
  const message=data?.message;

  throw new Error(
   Array.isArray(message)
    ?message.join('; ')
    :typeof message==='string'
     ?message
     :`Request failed (${response.status})`
  );
 }

 if(data===null){
  throw new Error('Invalid server response');
 }

 return data;
}

function Metric({label,value}:{
 label:string;
 value:string|number;
}){
 return <div className={styles.metric} data-wf30c-metric="true">
  <span>{label}</span>
  <strong>{value}</strong>
 </div>;
}

function DataTable({rows}:{
 rows:Record<string,unknown>[];
}){

 if(!rows.length){
  return <p className={styles.muted}>No records found.</p>;
 }

 const keys=Object.keys(rows[0]).filter(key=>
  rows.every(row=>
   row[key]===null||
   ['string','number','boolean','undefined']
    .includes(typeof row[key])
  )
 );

 return (
  <div className={styles.tableWrap}>
   <OperationalTable
    scope="finance-register"
    headers={keys.map(key=>
     key.replace(/([A-Z])/g,' $1')
    )}
    rows={rows.map(row=>
     keys.map(key=>String(row[key]??'-'))
    )}
   />
  </div>
 );

}

function FinanceWorkflowControls({
 canManage,onUpdated
}:{
 canManage:boolean;
 onUpdated:()=>Promise<void>;
}){

 const [locations,setLocations]=useState<{
  id:string;name:string;code:string;type:string
 }[]>([]);

 const [location,setLocation]=useState('');
 const [warehouse,setWarehouse]=useState('');
 const [invoices,setInvoices]=useState<any[]>([]);
 const [locks,setLocks]=useState<any[]>([]);

 const [purchaseOrderId,setPurchaseOrderId]=useState('');
 const [invoiceNumber,setInvoiceNumber]=useState('');
 const [invoiceDate,setInvoiceDate]=useState(localDate);
 const [invoiceAmount,setInvoiceAmount]=useState('');
 const [invoiceNote,setInvoiceNote]=useState('');

 const [periodStart,setPeriodStart]=useState(
  ()=>localDate().slice(0,7)+'-01'
 );

 const [periodEnd,setPeriodEnd]=useState(localDate);
 const [periodReason,setPeriodReason]=useState('');

 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');

 async function run(
  action:()=>Promise<void>
 ){
  if(busy)return;

  setBusy(true);
  setError('');
  setMessage('');

  try{
   await action();
  }catch(e){
   setError(e instanceof Error?e.message:String(e));
  }finally{
   setBusy(false);
  }
 }

 async function loadInvoices(){
  const query=new URLSearchParams();

  if(warehouse)query.set('warehouseId',warehouse);

  const rows=await api(
   '/retail-finance/supplier-invoices?'+query
  );

  if(!Array.isArray(rows)){
   throw new Error('Invalid invoice register response');
  }

  setInvoices(rows);
 }

 async function loadLocks(){
  if(!location){
   throw new Error('Select a financial location');
  }

  const rows=await api(
   '/finance-guardrails/period-locks?'+
   new URLSearchParams({locationId:location})
  );

  if(!Array.isArray(rows)){
   throw new Error('Invalid financial period response');
  }

  setLocks(rows);
 }

 useEffect(()=>{

  let active=true;

  api('/business-intelligence/locations')
   .then(rows=>{
    if(!Array.isArray(rows)){
     throw new Error('Invalid location response');
    }

    if(active)setLocations(rows);
   })
   .catch(e=>{
    if(active)setError(String(e));
   });

  return()=>{active=false;};

 },[]);

 async function prepareInvoice(){

  if(
   !purchaseOrderId.trim()||
   !invoiceNumber.trim()||
   !invoiceDate||
   invoiceDate>localDate()||
   !/^\d+(\.\d{1,2})?$/.test(invoiceAmount)||
   Number(invoiceAmount)<=0||
   invoiceNote.trim().length<5
  ){
   throw new Error(
    'Complete all invoice fields and supporting details'
   );
  }

  await api('/retail-finance/supplier-invoices','POST',{
   purchaseOrderId:purchaseOrderId.trim(),
   invoiceNumber:invoiceNumber.trim(),
   invoiceDate:invoiceDate+'T00:00:00+05:00',
   totalAmount:Number(invoiceAmount),
   note:invoiceNote.trim()
  });

  setInvoiceNumber('');
  setInvoiceAmount('');
  setInvoiceNote('');
  setMessage('Supplier invoice recorded as draft.');

  await loadInvoices();
 }

 async function reviewInvoice(
  row:any,status:'REVIEWED'|'DISPUTED'
 ){

  if(!canManage||!row.canReview){
   throw new Error('Independent review authority required');
  }

  const note=window.prompt(
   'Document the reason for '+status.toLowerCase()
  );

  if(note===null)return;

  if(note.trim().length<5){
   throw new Error('A supporting review note is required');
  }

  if(!window.confirm(
   'Record this invoice review decision?'
  ))return;

  await api(
   '/retail-finance/supplier-invoices/'+
   encodeURIComponent(row.id)+'/review',
   'PATCH',{status,note:note.trim()}
  );

  setMessage('Invoice review decision recorded.');

  await loadInvoices();
  await onUpdated();
 }

 async function lockPeriod(){

  if(!canManage){
   throw new Error('Financial locking authority required');
  }

  if(
   !location||
   !periodStart||
   !periodEnd||
   periodStart>periodEnd||
   periodReason.trim().length<10
  ){
   throw new Error(
    'Select a valid period and document the reason'
   );
  }

  const start=new Date(periodStart+'T00:00:00+05:00');

  const end=new Date(
   new Date(periodEnd+'T00:00:00+05:00').getTime()+
   86400000
  );

  if(end>new Date()){
   throw new Error(
    'Only fully elapsed business dates may be locked'
   );
  }

  if(!window.confirm(
   'Lock this financial period? Existing period restrictions will apply. This does not constitute a full accounting close.'
  ))return;

  await api('/finance-guardrails/period-locks','POST',{
   locationId:location,
   periodStart:start.toISOString(),
   periodEnd:end.toISOString(),
   reason:periodReason.trim()
  });

  setPeriodReason('');
  setMessage('Financial period lock recorded.');

  await loadLocks();
 }

 return <>

  <details className="wf-r21b-action"><summary>Record supplier invoice</summary>
<section data-wf-u2-panel="true" className={styles.panel}>
   <h2>Supplier invoice preparation</h2>

   <p className={styles.muted}>
    Legacy purchase orders only. For controlled purchase orders, use the <a href="/procurement">Procurement invoice workflow</a> to avoid duplicate liabilities.
    Independent review is required before payment preparation.
   </p>

   <div className={styles.actions}>
    <label>Purchase order ID
     <input value={purchaseOrderId}
      onChange={e=>setPurchaseOrderId(e.target.value)}/>
    </label>

    <label>Invoice number
     <input maxLength={160} value={invoiceNumber}
      onChange={e=>setInvoiceNumber(e.target.value)}/>
    </label>

    <label>Invoice date
     <input type="date" max={localDate()}
      value={invoiceDate}
      onChange={e=>setInvoiceDate(e.target.value)}/>
    </label>

    <label>Invoice amount (PKR)
     <input inputMode="decimal" value={invoiceAmount}
      onChange={e=>setInvoiceAmount(e.target.value)}/>
    </label>
   </div>

   <label>Supporting details
    <textarea rows={3} maxLength={500}
     value={invoiceNote}
     onChange={e=>setInvoiceNote(e.target.value)}/>
   </label>

   <button className={styles.primary}
    disabled={busy}
    onClick={()=>void run(prepareInvoice)}>
    Record draft invoice
   </button>
  </section>
</details>

  <section data-wf-u2-panel="true" className={styles.panel}>
   <div className="wf30c-heading">
     <span className="wf30c-label">Invoice review</span>
     <h2>Supplier invoice register</h2>
    </div>

   <div className={styles.actions}>
    <select value={warehouse}
     onChange={e=>{
      setWarehouse(e.target.value);
      setInvoices([]);
     }}>
     <option value="">All warehouses</option>
     {locations.filter(row=>row.type==='WAREHOUSE')
      .map(row=>
       <option key={row.id} value={row.id}>
        {row.name}
       </option>
      )}
    </select>

    <button disabled={busy}
     onClick={()=>void run(loadInvoices)}>
     Load invoices
    </button>
   </div>

   <div data-wf-u2-tablewrap="true" className={styles.tableWrap}>
    <table data-wf-u2-table="true">
     <thead><tr>
      <th>Invoice</th>
      <th>Purchase order</th>
      <th>Amount</th>
      <th>Status</th>
      <th>Preparation note</th>
      <th>Actions</th>
     </tr></thead>

     <tbody>
      {invoices.map(row=><tr key={row.id}>
       <td>{row.invoiceNumber}</td>
       <td>{row.purchaseOrderId}</td>
       <td>{money(row.totalAmount)}</td>
       <td>{row.status}</td>
       <td>{row.note}</td>
       <td>
        {canManage&&row.canReview&&
         <div className={styles.actions}>
          <button disabled={busy}
           onClick={()=>void run(
            ()=>reviewInvoice(row,'REVIEWED')
           )}>Review</button>

          <button disabled={busy}
           onClick={()=>void run(
            ()=>reviewInvoice(row,'DISPUTED')
           )}>Dispute</button>
         </div>}
       </td>
      </tr>)}
     </tbody>
    </table>
   </div>
  </section>

  <details className="wf-r21b-action"><summary>Financial period controls</summary>
<section data-wf-u2-panel="true" className={styles.panel}>
   <div className="wf30c-heading wf30c-control">
     <span className="wf30c-label">Period governance</span>
     <h2>Financial period controls</h2>
    </div>

   <p className={styles.muted}>
    Period locks restrict covered financial operations.
    They are not audited financial statements or a complete accounting close.
   </p>

   <div className={styles.actions}>
    <label>Location
     <select value={location}
      onChange={e=>{
       setLocation(e.target.value);
       setLocks([]);
      }}>
      <option value="">Select location</option>
      {locations.map(row=>
       <option key={row.id} value={row.id}>
        {row.name} ({row.code})
       </option>
      )}
     </select>
    </label>

    <button disabled={busy||!location}
     onClick={()=>void run(loadLocks)}>
     Load period locks
    </button>
   </div>

   {canManage&&<>
    <div className={styles.actions}>
     <label>First business date
      <input type="date" value={periodStart}
       onChange={e=>setPeriodStart(e.target.value)}/>
     </label>

     <label>Last business date
      <input type="date" value={periodEnd}
       onChange={e=>setPeriodEnd(e.target.value)}/>
     </label>
    </div>

    <label>Locking reason
     <textarea rows={3} maxLength={500}
      value={periodReason}
      onChange={e=>setPeriodReason(e.target.value)}/>
    </label>

    <button disabled={busy||!location}
     className={styles.primary}
     onClick={()=>void run(lockPeriod)}>
     Record financial period lock
    </button>
   </>}

   <DataTable rows={locks}/>
  </section>
</details>

  {error&&<div role="alert"
   className={styles.error}>{error}</div>}

  {message&&<p role="status">{message}</p>}

 </>;
}

type DailyBook={
 warehouse:{name:string;code:string};
 expenses:{pettyCashBalance:string;pendingRequests:string;approvedUnpostedRequests:string}|null;
 payables:{openCount:string;outstanding:string|null};
 expensesEnabled:boolean;
 settlementsEnabled:boolean;
 submissions:{branch:{id:string;code:string;name:string};rows:{
  id:string;shiftId:string;submittedAt:string;expectedCash:string;countedCash:string;variance:string;status:string
 }[]}[];
};
type Receivables={outstanding:string;pendingPayments:string;overdue:number};

function DailyAccounts({book,invoices,review}:{
 book:DailyBook|null;invoices:Receivables|null;review:()=>void
}){
 return <>
  <section className={styles.panel}>
   <h2>{book?book.warehouse.code+' · '+book.warehouse.name:'Assigned warehouse'}</h2>
   <div className={styles.metrics}>
    <Metric label="Petty cash balance" value={money(book?.expenses?.pettyCashBalance)}/>
    <Metric label="Awaiting approval" value={book?.expenses?.pendingRequests??'Unavailable'}/>
    <Metric label="Approved, awaiting posting" value={book?.expenses?.approvedUnpostedRequests??'Unavailable'}/>
   </div>
   {book&&!book.expensesEnabled&&<p role="status">Expense execution is disabled. You can still review records.</p>}
   <div className={styles.actions}>
    {book?.expensesEnabled&&<>
     <a href="/admin/expenses#expense">New expense</a>
     <a href="/admin/expenses#fund">Fund petty cash</a>
     <a href="/admin/expenses#return">Return unused cash</a>
     <a href="/admin/expenses#count">Count petty cash</a>
    </>}
    <a href="/admin/expenses#approved">Review requests and post approved items</a>
   </div>
   <p>For bank payments, choose bank transfer on the request. Keep the payment reference and evidence for posting.</p>
  </section>
  <section className={styles.panel}>
   <h2>Supplier payments</h2>
   <div className={styles.metrics}>
    <Metric label="Recognized supplier and landed costs due" value={money(book?.payables.outstanding)}/>
    <Metric label="Open documents" value={book?.payables.openCount??'Unavailable'}/>
   </div>
   {book&&book.payables.outstanding===null&&<p role="alert">Invalid balances require review.</p>}
   <p>Legacy invoices are separate. Check available amounts before recording payments.</p>
   <div className={styles.actions}>
    <a href="/admin/commercial-settlements">{book?.settlementsEnabled?'Record supplier payment':'View recognized payables'}</a>
   </div>
  </section>
  <section className={styles.panel}>
   <h2>Wholesale collections</h2>
   <div className={styles.metrics}>
    <Metric label="Outstanding after verified receipts" value={money(invoices?.outstanding)}/>
    <Metric label="Receipts pending verification" value={money(invoices?.pendingPayments)}/>
    <Metric label="Overdue invoices" value={invoices?.overdue??'Unavailable'}/>
   </div>
   <p>Pending receipts are still included in outstanding balances. Check them before collecting again.</p>
   <div className={styles.actions}><a href="/wholesale#collections">Review invoices and record a receipt</a></div>
  </section>
  <section className={styles.panel}>
   <div className={styles.toolbar}><h2>Branch cash submissions</h2>
    <button type="button" onClick={review}>Review cash variances</button>
   </div>
   <p>Latest five submitted counts per active branch, in Karachi time. A count does not confirm physical handover.</p>
   {book?.submissions.length===0&&<p>No active physical branches.</p>}
   {book?.submissions.map(({branch,rows})=><div key={branch.id}>
    <h3>{branch.code} · {branch.name}</h3>
    {rows.length===0?<p>No submitted counts.</p>:<div className={styles.tableWrap}>
     <table data-wf-u2-table="true">
      <thead><tr><th>Submitted</th><th>Shift</th><th>Expected</th><th>Counted</th><th>Difference</th><th>Status</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.id}>
       <td>{new Date(row.submittedAt).toLocaleString('en-GB',{timeZone:'Asia/Karachi'})}</td>
       <td title={row.shiftId}>{row.shiftId.slice(0,8)}</td>
       <td>{money(row.expectedCash)}</td><td>{money(row.countedCash)}</td>
       <td>{Number(row.variance)===0?'Matched':<strong>{money(row.variance)}</strong>}</td>
       <td>{row.status}</td>
      </tr>)}</tbody>
     </table>
    </div>}
   </div>)}
  </section>
 </>;
}

export default function FinanceWorkspace(){

 const router=useRouter();

 const [roles,setRoles]=useState<string[]>([]);
 const [ready,setReady]=useState(false);
 const [tab,setTab]=useState('overview');
 const [loadedTab,setLoadedTab]=useState('');
 const financeRead=useRef<AbortController|null>(null);
 const financeTab=useRef(tab);
 financeTab.current=tab;

 const [recognized,setRecognized]=useState<{
  documents:string;
  invalid:string;
  outstanding:string|null
 }|null>(null);

 const [suppliers,setSuppliers]=
  useState<SupplierReport|null>(null);

 const [variances,setVariances]=
  useState<VarianceReport|null>(null);

 const [purchases,setPurchases]=
  useState<PurchaseReport|null>(null);

 const [errors,setErrors]=
  useState<Record<string,string>>({});

 const [busy,setBusy]=useState(false);
 const [saving,setSaving]=useState(false);
 const [message,setMessage]=useState('');
 const [actionError,setActionError]=useState('');

 const [search,setSearch]=useState('');
 const [varianceStatus,setVarianceStatus]=useState('');

 const [from,setFrom]=useState(
  ()=>localDate().slice(0,7)+'-01'
 );

 const [to,setTo]=useState(localDate);

 const [dialog,setDialog]=useState<Dialog|null>(null);
 const [amount,setAmount]=useState('');
 const [reference,setReference]=useState('');
 const [note,setNote]=useState('');
 const [settledAt,setSettledAt]=useState(localDate);
 const [disposition,setDisposition]=useState(
  'VARIANCE_ACCEPTED'
 );
 const [requestKey,setRequestKey]=useState('');

 const [history,setHistory]=
  useState<Record<string,unknown>[]|null>(null);

 const [historyId,setHistoryId]=useState('');

 const central=roles.includes('RETAIL_CENTRAL_OPERATOR');
 const [book,setBook]=useState<DailyBook|null>(null);
 const [dailyInvoices,setDailyInvoices]=useState<Receivables|null>(null);
 const isHQ=roles.includes('SUPER_ADMIN');
 const canManage=isHQ||roles.includes('FINANCE_MANAGER');

 const canPrepare=canManage||
  roles.includes('FINANCE_OFFICER');

 useEffect(()=>{

  let active=true;

  async function authenticate(){

   try{
    const response=await fetch('/api/admin-session/status',{
     cache:'no-store',
     credentials:'same-origin'
    });

    if(!response.ok){
     throw new Error('Session verification unavailable');
    }

    const session=await response.json();

    if(!active)return;

    if(
     !session.sessionPresent||
     !Array.isArray(session.roles)||
     !session.roles.some((role:string)=>[
      'SUPER_ADMIN',
      'FINANCE_OFFICER',
      'FINANCE_MANAGER'
     ].includes(role))
    ){
     router.replace('/admin/finance-login');
     return;
    }

    if(session.roles.includes('SUPER_ADMIN')||session.roles.includes('RETAIL_CENTRAL_OPERATOR'))setTab('daily');
    setRoles(session.roles);
    setReady(true);

   }catch(error){
    if(active)setActionError(
     error instanceof Error?error.message:String(error)
    );
   }
  }

  void authenticate();

  return()=>{active=false;};

 },[router]);


 async function refresh(){
  if(!ready||financeTab.current!==tab)return;
  financeRead.current?.abort();
  const controller=new AbortController();
  financeRead.current=controller;
  setBusy(true);setErrors({});

  const sources:{key:string;url:string;apply:(value:any)=>void}[]=[];
  if(tab==='daily'&&central&&!isHQ){
   setBook(null);setDailyInvoices(null);setLoadedTab('');
   sources.push({key:'daily accounts',url:'/expenses/daily-accounts',apply:setBook},
    {key:'wholesale invoices',url:'/wholesale/execution/daily-receivables',apply:setDailyInvoices});
  }
  if(tab==='overview'||tab==='suppliers'||(isHQ&&tab==='daily')){
   sources.push({
    key:'recognized payables',
    url:'/finance-reconciliation/recognized-payables-summary',
    apply:setRecognized
   });
  }

  if(tab==='overview'||tab==='suppliers'||(isHQ&&tab==='daily'))sources.push({
   key:'suppliers',url:'/finance-reconciliation/supplier-balances',apply:setSuppliers
  });
  if(tab==='overview'||tab==='cash'||(isHQ&&tab==='daily'))sources.push({
   key:'variances',url:'/cash-reconciliation/finance/variances',apply:setVariances
  });
  if(tab==='purchases')sources.push({
   key:'purchases',url:'/purchasing/financial-summary?'+new URLSearchParams({from,to}).toString(),apply:setPurchases
  });

  if(tab==='purchases')setPurchases(null);
  try{
   const results=await Promise.allSettled(sources.map(source=>
    api(source.url,'GET',undefined,controller.signal)
   ));
   if(controller.signal.aborted||financeTab.current!==tab)return;
   const failures:Record<string,string>={};
   results.forEach((result,index)=>{
    const source=sources[index];
    if(result.status==='fulfilled')source.apply(result.value);
    else{source.apply(null);failures[source.key]=String(result.reason);}
   });
   setErrors(failures);
   setLoadedTab(tab);
  }finally{
   if(financeRead.current===controller){
    financeRead.current=null;
    setBusy(false);
   }
  }
 }

 useEffect(()=>{
  if(ready)void refresh();
  return ()=>financeRead.current?.abort();
 },[ready,tab]);

 function openDialog(next:Dialog){

  setMessage('');
  setActionError('');
  setNote('');
  setReference('');
  setAmount(next.invoice?.uncommitted??'');
  setSettledAt(localDate());
  setDisposition('VARIANCE_ACCEPTED');
  setRequestKey(crypto.randomUUID());
  setDialog(next);
 }

 async function submitAction(){

  if(!dialog||saving)return;

  const cleanNote=note.trim();

  if(cleanNote.length<
   (dialog.kind==='resolve'?30:5)
  ){
   setActionError('Provide sufficient supporting details.');
   return;
  }

  setSaving(true);
  setActionError('');

  try{

   if(dialog.kind==='prepare'){

    if(!dialog.invoice||!canPrepare){
     throw new Error('Payment preparation not authorized');
    }

    const value=Number(amount);

    if(
     !/^\d+(\.\d{1,2})?$/.test(amount)||
     !Number.isFinite(value)||
     value<=0||
     value>Number(dialog.invoice.uncommitted)||
     !reference.trim()
    ){
     throw new Error(
      'Enter a valid amount within the uncommitted balance and a reference'
     );
    }

    await api(
     '/finance-guardrails/controlled-payment-request',
     'POST',{
      invoiceId:dialog.invoice.invoiceId,
      amount:value,
      reference:reference.trim(),
      note:cleanNote,
      idempotencyKey:requestKey
     }
    );

   }else if(
    dialog.kind==='approve'||dialog.kind==='reject'
   ){

    if(!canManage||!dialog.request?.canDecide){
     throw new Error('Independent decision authority required');
    }

    await api(
     '/finance-controls-v2/payment-requests/'+
      encodeURIComponent(dialog.request.id)+'/decision',
     'POST',{
      decision:dialog.kind==='approve'
       ?'APPROVED':'REJECTED',
      note:cleanNote
     }
    );

   }else if(dialog.kind==='settle'){

    if(!canManage||!dialog.request?.canRecordSettlement){
     throw new Error('Settlement recording not authorized');
    }

    if(!reference.trim()||!settledAt||settledAt>localDate()){
     throw new Error(
      'Valid settlement date and bank reference required'
     );
    }

    await api(
     '/finance-reconciliation/settlements/'+
      encodeURIComponent(dialog.request.id),
     'POST',{
      settledAt:settledAt+'T00:00:00+05:00',
      bankReference:reference.trim(),
      evidenceNote:cleanNote
     }
    );

   }else if(dialog.kind==='resolve'){

    if(
     !canManage||
     !dialog.variance?.canResolve||
     !dialog.variance.reviewedAt
    ){
     throw new Error('Independent resolution authority required');
    }

    await api(
     '/cash-reconciliation/finance/'+
      encodeURIComponent(dialog.variance.id)+'/resolve',
     'POST',{
      disposition,
      evidence:cleanNote,
      expectedReviewedAt:dialog.variance.reviewedAt
     }
    );
   }

   setDialog(null);
   setMessage('Financial record updated successfully.');
   await refresh();

  }catch(error){
   setActionError(
    error instanceof Error?error.message:String(error)
   );
  }finally{
   setSaving(false);
  }
 }

 async function loadHistory(id:string){

  setHistory(null);
  setHistoryId(id);
  setActionError('');

  try{
   const rows=await api(
    '/cash-reconciliation/finance/'+
     encodeURIComponent(id)+'/history'
   );

   if(!Array.isArray(rows)){
    throw new Error('Invalid history response');
   }

   setHistory(rows);

  }catch(error){
   setActionError(
    error instanceof Error?error.message:String(error)
   );
  }
 }

 async function logout(){

  try{
   const response=await fetch('/api/admin-session/logout',{
    method:'POST',
    credentials:'same-origin'
   });

   if(!response.ok){
    throw new Error('Sign-out failed');
   }

   router.replace('/admin/finance-login');
   router.refresh();

  }catch(error){
   setActionError(String(error));
  }
 }

 const invoiceRows=(suppliers?.rows??[]).filter(row=>
  (row.supplierName+' '+row.invoiceNumber)
   .toLowerCase().includes(search.toLowerCase())
 );

 const varianceRows=(variances?.rows??[]).filter(row=>
  !varianceStatus||row.status===varianceStatus
 );

 if(!ready){
  return <main data-wf-u2-page="admin/finance-workspace" className={styles.shell}>
   <div data-wf-u2-panel="true" className={styles.panel}>
    <h2>Finance workspace</h2>
    <p>{actionError||'Verifying financial access...'}</p>
    <a href="/admin/finance-login">Return to sign in</a>
   </div>
  </main>;
 }

 return <main data-wf-u2-page="admin/finance-workspace" className={styles.shell}>

  <header data-wf-u2-heading="true" className={styles.header}>
   <div>
    <span className={styles.eyebrow}>WALKIFY</span>
    <h1 data-wf-u2-title="true">{central||isHQ?'Accounts':'Financial operations'}</h1>
    <p>Supplier liabilities, purchasing and cash reconciliation</p>
   </div>

   <div className={styles.actions}>
    <span className={styles.role}>
     {isHQ?'Owner':central?'Central Operations & Accounts':
      canManage?'Finance Manager':'Finance Officer'}
    </span>

    <a href="/admin/business-intelligence">
 Business Intelligence
</a>

{isHQ&&<a href="/admin">HQ workspace</a>}

    <button onClick={logout}>Sign out</button>
   </div>
  </header>

  {central||isHQ?<RetailWorkflowTabs label="Accounts tasks"
   daily={['daily','suppliers','cash']} advanced={['overview','purchases']}
   labels={{daily:'Daily accounts',suppliers:'Supplier payments',cash:'Branch cash',overview:'Full financial overview',purchases:'Purchasing finance'}}
   value={tab} onChange={setTab} disabled={busy||saving}/>:<WorkflowTabs
   label="Finance workflow"
   disabled={busy||saving}
   value={tab}
   onChange={setTab}
   labels={{
    daily:'Daily accounts',
    overview:'Overview',
    suppliers:'Suppliers & payments',
    cash:'Cash variances',
    purchases:'Purchasing finance'
   }}
   groups={[
    ...(central?[{label:'Daily work',tabs:['daily']}]:[]),
    {label:central?'Finance reports':'Overview',tabs:['overview']},
    {label:'Purchases & payables',tabs:['suppliers','purchases']},
    {label:'Cash reconciliation',tabs:['cash']}
   ]}
  />}

  <div className={styles.toolbar}>
   <span>Central financial workspace · PKR</span>
   <button disabled={busy||saving}
    onClick={()=>void refresh()}>
    {busy?'Refreshing...':'Refresh records'}
   </button>
  </div>

  {message&&<div role="status"
   className={styles.success}>{message}</div>}

  {actionError&&!dialog&&
   <div role="alert" className={styles.error}>
    {actionError}
   </div>}

  {Object.entries(errors).map(([key,error])=>
   <div key={key} role="alert" className={styles.error}>
    {key}: {error}
   </div>
  )}

  {central&&!isHQ&&tab==='daily'&&loadedTab===tab&&<DailyAccounts book={book} invoices={dailyInvoices} review={()=>setTab('cash')}/>}
  {isHQ&&tab==='daily'&&loadedTab===tab&&<>
   <section className={styles.panel}>
    <h2>Supplier payments</h2>
    <div className={styles.metrics}>
     <Metric label="Recognized outstanding" value={money(recognized?.outstanding)}/>
     <Metric label="Open recognized documents" value={recognized?.documents??'Unavailable'}/>
    </div>
    {recognized&&Number(recognized.invalid)>0&&<p role="alert">Invalid payable evidence requires reconciliation.</p>}
    <div className={styles.actions}>
     <a href="/admin/commercial-settlements">Review and record supplier payments</a>
     <button type="button" onClick={()=>setTab('suppliers')}>Review supplier balances</button>
    </div>
    <details><summary>Legacy reviewed invoices (separate register)</summary>
     <div className={styles.metrics}>
      <Metric label="Outstanding" value={money(suppliers?.summary.outstanding)}/>
      <Metric label="Pending payment requests" value={money(suppliers?.summary.pendingRequests)}/>
     </div>
     {suppliers&&!suppliers.integrityValid&&<p role="alert">Review supplier integrity exceptions before relying on balances.</p>}
     <p>Keep legacy invoices separate from recognized payables until reconciled.</p>
    </details>
   </section>
   <section className={styles.panel}>
    <h2>Customer collections</h2>
    <div className={styles.actions}>
     <a href="/wholesale#collections">Wholesale invoices and receipts</a>
     <a href="/wholesale#owner-payments">Verify wholesale payments</a>
    </div>
   </section>
   <section className={styles.panel}>
    <h2>Branch cash</h2>
    <div className={styles.metrics}>
     <Metric label="Unresolved shortages" value={money(variances?.summary.unresolvedShortages)}/>
     <Metric label="Unresolved overages" value={money(variances?.summary.unresolvedOverages)}/>
     <Metric label="Disputed counts" value={variances?.summary.disputed??'Unavailable'}/>
    </div>
    <div className={styles.actions}>
     <button type="button" onClick={()=>setTab('cash')}>Review branch cash differences</button>
     <a href="/admin?workspaceTab=Owner%20approvals">Owner approvals</a>
    </div>
   </section>
   <section className={styles.panel}>
    <h2>Expenses & petty cash</h2>
    <div className={styles.actions}>
     <a href="/admin/expenses#expense">Record expense</a>
     <a href="/admin/expenses#register">Review expense requests</a>
     <a href="/admin/expenses#count">Review petty cash counts</a>
    </div>
   </section>
  </>}
  {loadedTab!==tab&&<p role="status">Loading selected financial records...</p>}
  {loadedTab===tab&&['overview','suppliers'].includes(tab)&&
   <section className={styles.panel}>
    <div className="wf30c-heading">
     <span className="wf30c-label">Recognized liabilities</span>
     <h2>Supplier and landed-cost payables</h2>
    </div>

    <div className={styles.metrics}>
     <Metric label="Recognized outstanding"
      value={money(recognized?.outstanding)}/>
     <Metric label="Recognized documents"
      value={recognized?.documents??'Unavailable'}/>
    </div>

    {recognized&&Number(recognized.invalid)>0&&
     <p role="alert">
      Invalid payable evidence; outstanding suppressed.
     </p>}

    <p>
     Posted commercial register only. Legacy reviewed
     invoices below are a separate reporting basis;
     do not combine balances without reconciliation.
    </p>

    <a href="/admin/commercial-settlements">
     Open commercial settlements
    </a>
   </section>}

  {loadedTab===tab&&tab==='overview'&&<>

   <div className="wf30c-heading wf30c-legacy">
     <span className="wf30c-label">Historical records</span>
     <h2>Legacy reviewed supplier invoices</h2>
    </div>

   {suppliers&&!suppliers.integrityValid&&
    <div className={styles.error}>
     Supplier integrity exceptions exist.
     Investigate before relying on these balances.
    </div>}

   <div className={styles.metrics}>
    <Metric label="Reviewed invoices"
     value={money(suppliers?.summary.invoiced)}/>
    <Metric label="Recorded settlements"
     value={money(suppliers?.summary.recordedSettlements)}/>
    <Metric label="Legacy outstanding invoices"
     value={money(suppliers?.summary.outstanding)}/>
    <Metric label="Pending payment requests"
     value={money(suppliers?.summary.pendingRequests)}/>
    <Metric label="Approved, unsettled"
     value={money(suppliers?.summary.approvedUnsettled)}/>
    <Metric label="Legacy uncommitted balance"
     value={money(suppliers?.summary.uncommitted)}/>
   </div>

   <div className="wf30c-heading">
     <span className="wf30c-label">Cash controls</span>
     <h2>Cash reconciliation exposure</h2>
    </div>

   <div className={styles.metrics}>
    <Metric label="Unresolved shortages"
     value={money(variances?.summary.unresolvedShortages)}/>
    <Metric label="Unresolved overages"
     value={money(variances?.summary.unresolvedOverages)}/>
    <Metric label="Disputed reconciliations"
     value={variances?.summary.disputed??'Unavailable'}/>
    <Metric label="Submitted variances"
     value={variances?.summary.submitted??'Unavailable'}/>
   </div>

   <div data-wf-u2-panel="true" className={styles.panel}>
    <h3>Financial reporting basis</h3>
    <p>Supplier balances use reviewed invoices and
     recorded settlement evidence.</p>
    <p>Approval does not execute a bank payment.
     Cash variance resolution does not recover cash
     or create accounting postings.</p>
   </div>

  </>}

  {loadedTab===tab&&tab==='suppliers'&&<>

   <FinanceWorkflowControls
    canManage={canManage}
    onUpdated={refresh}
   />

   <div data-wf-u2-panel="true" className={styles.panel}>
    <h2>Legacy supplier balance summary</h2>

    <DataTable rows={
     (suppliers?.suppliers??[]).map(row=>({
      supplier:row.supplierName,
      invoices:row.invoices,
      invoiced:money(row.invoiced),
      recorded:money(row.recordedSettlements),
      outstanding:money(row.outstanding),
      pending:money(row.pendingRequests),
      approvedUnsettled:money(row.approvedUnsettled),
      uncommitted:money(row.uncommitted)
     }))
    }/>
   </div>

   <div className={styles.toolbar}>
    <h2>Legacy invoice and payment register</h2>
    <input aria-label="Search supplier invoices"
     placeholder="Search supplier or invoice"
     value={search}
     onChange={e=>setSearch(e.target.value)}/>
   </div>

   {!invoiceRows.length&&
    <p className={styles.muted}>
     No reviewed supplier invoices found.
    </p>}

   {invoiceRows.map(invoice=>
    <section data-wf-u2-panel="true" key={invoice.invoiceId}
     className={styles.panel}>

     <div className={styles.toolbar}>
      <div>
       <h3>{invoice.supplierName}</h3>
       <p>Invoice {invoice.invoiceNumber}</p>
      </div>

      {canPrepare&&invoice.integrityValid&&
       Number(invoice.uncommitted)>0&&
       <button className={styles.primary}
        disabled={saving||busy}
        onClick={()=>openDialog({
         kind:'prepare',invoice
        })}>
        Prepare payment
       </button>}
     </div>

     <div className={styles.metrics}>
      <Metric label="Invoice value"
       value={money(invoice.invoiced)}/>
      <Metric label="Outstanding"
       value={money(invoice.outstanding)}/>
      <Metric label="Uncommitted"
       value={money(invoice.uncommitted)}/>
     </div>

     {!invoice.integrityValid&&
      <div className={styles.error}>
       {invoice.issues.join('; ')}
      </div>}

     <div data-wf-u2-tablewrap="true" className={styles.tableWrap}>
      <table data-wf-u2-table="true">
       <thead><tr>
        <th>Reference</th>
        <th>Amount</th>
        <th>Status</th>
        <th>Preparation note</th>
        <th>Actions</th>
       </tr></thead>

       <tbody>
        {invoice.requests.map(request=>
         <tr key={request.id}>
          <td>{request.reference}</td>
          <td>{money(request.amount)}</td>
          <td>{request.settlementRecorded
           ?'SETTLEMENT RECORDED':request.status}</td>
          <td>{request.note}</td>
          <td>
           <div className={styles.actions}>

            {canManage&&request.canDecide&&<>
             <button disabled={busy||saving}
              onClick={()=>openDialog({
               kind:'approve',invoice,request
              })}>Approve</button>

             <button disabled={busy||saving}
              onClick={()=>openDialog({
               kind:'reject',invoice,request
              })}>Reject</button>
            </>}

            {canManage&&request.canRecordSettlement&&
             <button disabled={busy||saving}
              onClick={()=>openDialog({
               kind:'settle',invoice,request
              })}>
              Record settlement
             </button>}

           </div>
          </td>
         </tr>
        )}
       </tbody>
      </table>
     </div>

     {!invoice.requests.length&&
      <p className={styles.muted}>
       No payment requests recorded.
      </p>}

    </section>
   )}

  </>}

  {loadedTab===tab&&tab==='cash'&&<>

   <div className={styles.toolbar}>
    <h2>Cash variance register</h2>
    <select aria-label="Variance status"
     value={varianceStatus}
     onChange={e=>setVarianceStatus(e.target.value)}>
     <option value="">All statuses</option>
     <option value="SUBMITTED">Submitted</option>
     <option value="DISPUTED">Disputed</option>
     <option value="APPROVED">Approved</option>
    </select>
   </div>

   <div className={styles.metrics}>
    <Metric label="Recorded shortages"
     value={money(variances?.summary.shortages)}/>
    <Metric label="Recorded overages"
     value={money(variances?.summary.overages)}/>
    <Metric label="Unresolved shortages"
     value={money(variances?.summary.unresolvedShortages)}/>
    <Metric label="Unresolved overages"
     value={money(variances?.summary.unresolvedOverages)}/>
   </div>

   <section data-wf-u2-panel="true" className={styles.panel}>
    <div data-wf-u2-tablewrap="true" className={styles.tableWrap}>
     <table data-wf-u2-table="true">
      <thead><tr>
       <th>Branch</th>
       <th>Expected cash</th>
       <th>Counted cash</th>
       <th>Variance</th>
       <th>Status</th>
       <th>Actions</th>
      </tr></thead>

      <tbody>
       {varianceRows.map(row=>
        <tr key={row.id}>
         <td>{row.location?.name??row.locationId}</td>
         <td>{money(row.expectedCash)}</td>
         <td>{money(row.countedCash)}</td>
         <td>{money(row.difference)}</td>
         <td>{row.status}</td>
         <td>
          <div className={styles.actions}>
           <button onClick={()=>void loadHistory(row.id)}>
            History
           </button>

           {canManage&&row.status==='SUBMITTED'&&
            <button disabled={busy||saving}
             onClick={async()=>{

              const decision=window.confirm(
               'Approve the submitted reconciliation? Choose Cancel to consider disputing it.'
              )?'APPROVED':'DISPUTED';

              const note=window.prompt(
               'Document the '+decision.toLowerCase()+
               ' reconciliation decision'
              );

              if(note===null)return;

              if(note.trim().length<5){
               setActionError(
                'A supporting review note is required'
               );
               return;
              }

              if(!window.confirm(
               'Record reconciliation as '+decision+'?'
              ))return;

              setSaving(true);
              setActionError('');

              try{

               await api(
                '/cash-reconciliation/'+
                encodeURIComponent(row.id)+'/review',
                'PATCH',{
                 status:decision,
                 note:note.trim()
                }
               );

               setMessage(
                'Cash reconciliation review recorded.'
               );

               await refresh();

              }catch(e){
               setActionError(
                e instanceof Error?e.message:String(e)
               );
              }finally{
               setSaving(false);
              }
             }}>
             Review
            </button>}

           {canManage&&row.canResolve&&
            <button disabled={busy||saving}
             className={styles.primary}
             onClick={()=>openDialog({
              kind:'resolve',variance:row
             })}>
             Resolve
            </button>}
          </div>
         </td>
        </tr>
       )}
      </tbody>
     </table>
    </div>

    {!varianceRows.length&&
     <p className={styles.muted}>No matching variances.</p>}

    <p className={styles.muted}>{variances?.warning}</p>
   </section>

   {history&&<section data-wf-u2-panel="true" className={styles.panel}>
    <div className={styles.toolbar}>
     <h3>Reconciliation audit history</h3>
     <button onClick={()=>setHistory(null)}>Close</button>
    </div>

    <p>{historyId}</p>

    {history.map((row,index)=>
     <details key={index}>
      <summary>
       {String(row.action??'Audit event')} ·
       {String(row.createdAt??'')}
      </summary>
      <pre>{JSON.stringify(row,null,2)}</pre>
     </details>
    )}
   </section>}

  </>}

  {loadedTab===tab&&tab==='purchases'&&<>

   <section data-wf-u2-panel="true" className={styles.panel}>
    <h2>Purchasing financial summary</h2>

    <div className={styles.actions}>
     <label>From
      <input type="date" value={from}
       onChange={e=>setFrom(e.target.value)}/>
     </label>

     <label>To
      <input type="date" value={to}
       onChange={e=>setTo(e.target.value)}/>
     </label>

     <button className={styles.primary}
      disabled={busy||!from||!to||from>to}
      onClick={()=>void refresh()}>
      Apply dates
     </button>
    </div>

    <p className={styles.muted}>
     Purchase order creation-date basis.
     Acquisition values are not supplier liabilities.
    </p>

    <div className={styles.metrics}>
     {Object.entries(purchases?.summary??{}).map(
      ([key,value])=>
       <Metric key={key}
        label={key.replace(/([A-Z])/g,' $1')}
        value={/value|amount|cost/i.test(key)
         ?money(value):String(value)}/>
     )}
    </div>
   </section>

   <section data-wf-u2-panel="true" className={styles.panel}>
    <h3>Supplier acquisition summary</h3>
    <DataTable rows={purchases?.suppliers??[]}/>
   </section>

   <section data-wf-u2-panel="true" className={styles.panel}>
    <h3>Purchase order financial register</h3>
    <DataTable rows={purchases?.rows??[]}/>
   </section>

  </>}

  {dialog&&<div className={styles.overlay}>
   <section role="dialog" aria-modal="true"
    aria-labelledby="finance-action-title"
    className={styles.dialog}>

    <h2 id="finance-action-title">
     {{
      prepare:'Prepare supplier payment',
      approve:'Approve payment request',
      reject:'Reject payment request',
      settle:'Record settlement evidence',
      resolve:'Resolve disputed cash variance'
     }[dialog.kind]}
    </h2>

    {dialog.invoice&&
     <p>{dialog.invoice.supplierName} ·
      {dialog.invoice.invoiceNumber}</p>}

    {dialog.request&&
     <p>Request amount: {money(dialog.request.amount)}</p>}

    {dialog.variance&&
     <p>Original variance: {money(dialog.variance.difference)}</p>}

    {dialog.kind==='prepare'&&<label>
     Payment amount (PKR)
     <input inputMode="decimal" value={amount}
      onChange={e=>setAmount(e.target.value)}/>
    </label>}

    {(dialog.kind==='prepare'||dialog.kind==='settle')&&
     <label>
      {dialog.kind==='settle'
       ?'Bank settlement reference':'Payment request reference'}
      <input maxLength={160} value={reference}
       onChange={e=>setReference(e.target.value)}/>
     </label>}

    {dialog.kind==='settle'&&<label>
     Settlement date
     <input type="date" max={localDate()}
      value={settledAt}
      onChange={e=>setSettledAt(e.target.value)}/>
    </label>}

    {dialog.kind==='resolve'&&<label>
     Resolution disposition
     <select value={disposition}
      onChange={e=>setDisposition(e.target.value)}>
      <option value="VARIANCE_ACCEPTED">
       Accept documented variance
      </option>
      <option value="EXTERNAL_RECOVERY_EVIDENCE_REVIEWED">
       External recovery evidence reviewed
      </option>
      <option value="RECOUNT_EVIDENCE_REVIEWED">
       Recount evidence reviewed
      </option>
     </select>
    </label>}

    <label>Supporting note or evidence
     <textarea rows={5}
      maxLength={dialog.kind==='resolve'?1800:500}
      value={note}
      onChange={e=>setNote(e.target.value)}/>
    </label>

    <p className={styles.muted}>
     This action records a financial decision or evidence.
     It does not initiate a bank payment or recover cash.
    </p>

    {actionError&&
     <div role="alert" className={styles.error}>
      {actionError}
     </div>}

    <div className={styles.actions}>
     <button disabled={saving}
      onClick={()=>{
       setDialog(null);
       setActionError('');
      }}>Cancel</button>

     <button className={styles.primary}
      disabled={saving}
      onClick={()=>void submitAction()}>
      {saving?'Saving...':'Confirm action'}
     </button>
    </div>

   </section>
  </div>}

 </main>;
}
