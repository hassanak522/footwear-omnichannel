'use client';

import {readRegisterPages} from '../register-pages';

import {RetailWorkflowTabs,WorkflowTabs} from '../admin/WorkflowNavigation';

import {useEffect,useRef,useState} from 'react';
import PortalSignIn from '../PortalSignIn';
import OperationalTable from '../admin/OperationalTable';

import WholesalePacking,{
 emptyWholesaleDraft,
 buildWholesalePayload,
 WholesalePackingSummary,
 WholesalePackingDispatch,
 buildPackingDispatch
} from './WholesalePacking';


type Row=Record<string,any>;

const panel:React.CSSProperties={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:10,
 padding:20,
 marginBottom:16
};

const input:React.CSSProperties={
 width:'100%',
 boxSizing:'border-box',
 border:'1px solid #cbd5e1',
 borderRadius:7,
 padding:10,
 background:'#fff',
 color:'#1e293b'
};

const button:React.CSSProperties={
 border:0,
 borderRadius:7,
 padding:'10px 16px',
 background:'#0f766e',
 color:'#fff',
 cursor:'pointer',
 fontWeight:600
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",
 gap:12
};

async function api(path:string,body?:unknown){

 const response=await fetch(
  '/api/v1/wholesale/'+path,{
   credentials:'same-origin',
   cache:'no-store',
   ...(body===undefined?{}:{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)
   })
  }
 );

 const result=await response.json().catch(()=>null);

 if(!response.ok){
  throw Object.assign(new Error(
   Array.isArray(result?.message)
    ?result.message.join('; ')
    :result?.message??`Request failed (${response.status})`
  ),{status:response.status});
 }

 return result;

}

function Field({
 label,children
}:{
 label:string;
 children:React.ReactNode
}){

 return <label style={{
  display:'grid',
  gap:6,
  fontSize:13,
  fontWeight:600
 }}>
  {label}
  {children}
 </label>;

}

function Table({
 rows,columns
}:{
 rows:Row[];
 columns:{key:string;label:string}[]
}){

 const cells=rows.map(row=>columns.map(column=>{

  const value=row[column.key];

  if(value===null||value===undefined){
   return 'Unavailable';
  }

  if(typeof value==='object'){
   try{return JSON.stringify(value);}
   catch{return 'Unavailable';}
  }

  return String(value);

 }));

 return <OperationalTable
  headers={columns.map(column=>column.label)}
  rows={cells}
  scope="wholesale"
 />;

}


function PaymentVerificationWorkspace({
 warehouseId,
 userId,
 canApprove
}:{
 warehouseId:string;
 userId:string;
 canApprove:boolean;
}){

 const [rows,setRows]=useState<Row[]>([]);
 const [summary,setSummary]=useState<Row[]>([]);
 const [selected,setSelected]=useState<Row|null>(null);
 const [decision,setDecision]=useState('VERIFIED');
 const [settlementReference,setSettlementReference]=useState('');
 const [documentReference,setDocumentReference]=useState('');
 const [reason,setReason]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');

 async function refresh(){

  const q='?warehouseId='+encodeURIComponent(warehouseId);

  const [r,s]=await Promise.all([
   api('execution/payment-verifications'+q),
   api('execution/settlement-summary'+q)
  ]);

  setRows(r);
  setSummary(s);

 }

 async function run(work:()=>Promise<void>){

  setBusy(true);
  setError('');

  try{
   await work();
  }catch(e){
   setError(e instanceof Error?e.message:String(e));
  }finally{
   setBusy(false);
  }

 }

 async function submit(){

  if(!selected)return;

  if(
   settlementReference.trim().length<3||
   documentReference.trim().length<3||
   reason.trim().length<10
  ){
   throw new Error(
    'Settlement reference, supporting document and reason are required'
   );
  }

  if(!window.confirm(
   'Record this independent payment decision? It cannot be edited afterward.'
  ))return;

  const payload={
   decision,
   settlementReference,
   documentReference,
   reason
  };

  const key='walkify-wholesale-verification:'+selected.paymentId;

  const saved=sessionStorage.getItem(key);

  let requestId:string;

  if(saved){

   const prior=JSON.parse(saved);

   if(prior.payload!==JSON.stringify(payload)){
    throw new Error(
     'Restore the original decision values before retrying'
    );
   }

   requestId=prior.requestId;

  }else{

   requestId=crypto.randomUUID();

   sessionStorage.setItem(key,JSON.stringify({
    requestId,
    payload:JSON.stringify(payload)
   }));

  }

  await api(
   'execution/payments/'+selected.paymentId+'/verification',
   {...payload,requestId}
  );

  sessionStorage.removeItem(key);

  setSelected(null);
  setSettlementReference('');
  setDocumentReference('');
  setReason('');

  await refresh();

 }

 return <section data-wf-u2-panel="true" style={panel}>

  <h2>Independent payment verification</h2>

  <p>
   Recorded payments are not equivalent to verified
   settlements. Review supporting bank, cash or
   other settlement evidence before making a decision.
  </p>

  {error&&<p role="alert" style={{color:'#b91c1c'}}>
   {error}
  </p>}

  <button style={button}
   disabled={busy||!warehouseId}
   onClick={()=>run(refresh)}>
   Load payment verification register
  </button>

  {rows.map(r=>
   <article key={r.paymentId} style={{
    borderBottom:'1px solid #e2e8f0',
    padding:16
   }}>

    <strong>{r.receiptNumber}</strong>

    <p>
     {r.invoiceNumber} — PKR {r.amount}
    </p>

    <p>
     {r.method} — {r.reference}
    </p>

    <p>Status: {r.verificationStatus}</p>

    {canApprove&&
     r.recordedById!==userId&&
     r.verificationStatus==='PENDING'&&

     <button style={button}
      disabled={busy}
      onClick={()=>setSelected(r)}>
      Review payment
     </button>

    }

   </article>
  )}

  {selected&&<section style={{
   ...panel,marginTop:16
  }}>

   <h3>Review {selected.receiptNumber}</h3>

   <p>Recorded amount: PKR {selected.amount}</p>

   <div style={grid}>

    <Field label="Decision">
     <select style={input} value={decision}
      onChange={e=>setDecision(e.target.value)}>
      <option>VERIFIED</option>
      <option>REJECTED</option>
     </select>
    </Field>

    <Field label="Settlement or review reference">
     <input style={input}
      maxLength={200}
      value={settlementReference}
      onChange={e=>setSettlementReference(e.target.value)}/>
    </Field>

    <Field label="Supporting document reference">
     <input style={input}
      maxLength={200}
      value={documentReference}
      onChange={e=>setDocumentReference(e.target.value)}/>
    </Field>

    <Field label="Decision reason">
     <textarea style={input}
      maxLength={500}
      value={reason}
      onChange={e=>setReason(e.target.value)}/>
    </Field>

   </div>

   <button style={{...button,marginTop:16}}
    disabled={busy}
    onClick={()=>run(submit)}>
    Record independent decision
   </button>

   <button style={{
    ...button,
    background:'#475569',
    marginLeft:8
   }} disabled={busy}
    onClick={()=>setSelected(null)}>
    Cancel
   </button>

  </section>}

  <h3>Verified settlement summary</h3>

  <Table rows={summary} columns={[
   {key:'invoiceId',label:'Invoice ID'},
   {key:'invoiceTotal',label:'Invoice total'},
   {key:'recordedPayments',label:'Recorded'},
   {key:'verifiedPayments',label:'Verified'},
   {key:'pendingPayments',label:'Pending'},
   {key:'rejectedPayments',label:'Rejected'},
   {key:'outstanding',label:'Verified outstanding'}
  ]}/>

 </section>;

}


function CustomerExposureWorkspace({
 customers
}:{
 customers:Row[];
}){

 const [customerId,setCustomerId]=useState('');
 const [exposure,setExposure]=useState<Row|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');

 async function load(){

  if(!customerId)return;

  setBusy(true);
  setError('');
  setExposure(null);

  try{

   const result=await api(
    'execution/customers/'+
    encodeURIComponent(customerId)+
    '/exposure'
   );

   setExposure(result);

  }catch(e){

   setError(
    e instanceof Error?e.message:String(e)
   );

  }finally{

   setBusy(false);

  }

 }

 return <section data-wf-u2-panel="true" style={panel}>

  <h2>Customer credit exposure</h2>

  <p>
   Outstanding invoices and committed wholesale
   reservations contribute to customer credit exposure.
   Unverified payments do not release credit.
  </p>

  <Field label="Business customer">
   <select
    style={input}
    value={customerId}
    disabled={busy}
    onChange={e=>{
     setCustomerId(e.target.value);
     setExposure(null);
     setError('');
    }}
   >
    <option value="">Select customer</option>
    {customers.map(c=>
     <option key={c.id} value={c.id}>
      {c.businessName}
     </option>
    )}
   </select>
  </Field>

  <button
   style={{...button,marginTop:12}}
   disabled={busy||!customerId}
   onClick={load}
  >
   {busy?'Loading...':'Load credit exposure'}
  </button>

  {error&&<p role="alert" style={{
   color:'#b91c1c'
  }}>{error}</p>}

  {exposure&&<>

   <div style={{...grid,marginTop:16}}>

    {[
     ['Credit limit',exposure.creditLimit],
     ['Verified outstanding',exposure.outstanding],
     ['Available customer credit',exposure.availableCustomerCredit],
     ['Committed reservations',exposure.committed],
     ['Overdue invoices',exposure.overdue],
     ['Total exposure',exposure.totalExposure],
     ['Available credit',exposure.remainingCredit]
    ].map(([label,value])=>
     <article key={label} style={{
      background:'#f1f5f9',
      padding:16,
      borderRadius:8
     }}>
      <small>{label}</small>
      <h3>{value==null
       ?'Unavailable'
       :'PKR '+String(value)}</h3>
     </article>
    )}

   </div>

   <p>
    Credit exposure includes all relevant customer
    obligations, not just invoices at the currently
    selected warehouse.
   </p>

  </>}

 </section>;

}


function WholesaleDispatchDocuments({
 invoices,
 canManage
}:{
 invoices:Row[];
 canManage:boolean;
}){

 const [invoiceId,setInvoiceId]=useState('');
 const [document,setDocument]=useState<Row|null>(null);
 const [transportMode,setTransportMode]=useState(
  'SELF_COLLECTION'
 );
 const [carrierName,setCarrierName]=useState('');
 const [vehicleNumber,setVehicleNumber]=useState('');
 const [biltyReference,setBiltyReference]=useState('');
 const [recipientName,setRecipientName]=useState('');
 const [deliveryAddress,setDeliveryAddress]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');

 async function run(work:()=>Promise<void>){

  setBusy(true);
  setError('');

  try{
   await work();
  }catch(e){
   setError(
    e instanceof Error?e.message:String(e)
   );
  }finally{
   setBusy(false);
  }

 }

 async function load(){

  setDocument(await api(
   'execution/invoices/'+invoiceId+
   '/dispatch-document'
  ));

 }

 async function issue(){

  if(!window.confirm(
   'Issue immutable dispatch documentation?'
  ))return;

  setDocument(await api(
   'execution/invoices/'+invoiceId+
   '/dispatch-document',
   {
    transportMode,
    carrierName,
    vehicleNumber,
    biltyReference,
    recipientName,
    deliveryAddress
   }
  ));

 }

 function printDocument(
  kind:'INVOICE'|'CHALLAN'|'GATE_PASS'
 ){

  if(!document)return;

  const snapshot=document.documentSnapshot;

  const escape=(value:unknown)=>
   String(value??'').replace(
    /[&<>"']/g,
    c=>({
     '&':'&amp;',
     '<':'&lt;',
     '>':'&gt;',
     '"':'&quot;',
     "'":'&#39;'
    }[c]??c)
   );

  const title=kind==='INVOICE'
   ?'Wholesale commercial invoice'
   :kind==='CHALLAN'
    ?'Delivery challan'
    :'Gate pass record';

  const number=kind==='INVOICE'
   ?snapshot.invoiceNumber
   :kind==='CHALLAN'
    ?document.deliveryChallanNumber
    :document.gatePassNumber;

  const financial=kind==='INVOICE';

  const rows=snapshot.lines.map((l:Row)=>
   '<tr>'+
   '<td>'+escape(l.sku)+'</td>'+
   '<td>'+escape(l.productName)+'</td>'+
   '<td>'+escape(l.color)+'</td>'+
   '<td>'+escape(l.size)+'</td>'+
   '<td>'+escape(l.quantity)+'</td>'+
   (financial
    ?'<td>'+escape(l.unitPrice)+'</td>'+
     '<td>'+escape(l.lineTotal)+'</td>'
    :'')+
   '</tr>'
  ).join('');

  const packing=snapshot.packing;

  const packingHtml=packing
   ?'<h2>Packing breakdown</h2>'+
    '<p>'+escape(packing.cartonCount)+' cartons; '+
    escape(packing.cartonPairs)+' carton pairs; '+
    escape(packing.loosePairs)+' individual pairs.</p>'+
    packing.groups.map((group:Row)=>
     '<p><strong>'+escape(group.name)+'</strong>: '+
     escape(group.packQuantity)+' cartons x '+
     escape(group.pairsPerCarton)+' pairs. '+
     group.lines.map((line:Row)=>
      escape(line.sku)+' x '+escape(line.quantityPerCarton)
     ).join(', ')+
     (financial?' | PKR '+escape(group.total):'')+
     '</p>'
    ).join('')+
    packing.loose.map((line:Row)=>
     '<p>'+escape(line.sku)+' - '+
     escape(line.quantity)+' individual pairs.</p>'
    ).join('')
   :'';

  const win=window.open(
   '',
   '_blank',
   'width=1000,height=800'
  );

  if(!win){
   setError('Allow pop-ups to print the document');
   return;
  }

  win.opener=null;

  win.document.write(
   '<!DOCTYPE html><html><head>'+
   '<title>'+escape(title)+'</title>'+
   '<style>'+
   'body{font:13px Arial;color:#172b3a;padding:32px}'+
   'h1{font-size:26px;margin-bottom:8px}'+
   'h2{font-size:18px}'+
   'table{border-collapse:collapse;width:100%;margin-top:24px}'+
   'td,th{border:1px solid #cbd5e1;padding:9px;text-align:left}'+
   'th{background:#f1f5f9}'+
   '.signatures{display:flex;justify-content:space-between;margin-top:70px}'+
   '</style></head><body>'+
   '<h1>WALKIFY</h1>'+
   '<h2>'+escape(title)+'</h2>'+
   '<p>Document: '+escape(number)+'</p>'+
   '<p>Invoice: '+escape(snapshot.invoiceNumber)+'</p>'+
   '<p>Order: '+escape(snapshot.orderNumber)+'</p>'+
   '<p>Invoice date: '+escape(snapshot.invoiceDate)+'</p>'+
   '<p>Customer: '+escape(snapshot.customerName)+'</p>'+
   '<p>Recipient: '+escape(document.recipientName)+'</p>'+
   '<p>Delivery address: '+escape(document.deliveryAddress)+'</p>'+
   '<p>Transport: '+escape(document.transportMode)+'</p>'+
   '<p>Carrier: '+escape(document.carrierName)+'</p>'+
   '<p>Vehicle: '+escape(document.vehicleNumber)+'</p>'+
   '<p>Bilty: '+escape(document.biltyReference)+'</p>'+
   '<table><thead><tr>'+
   '<th>SKU</th><th>Product</th><th>Color</th>'+
   '<th>Size</th><th>Quantity</th>'+
   (financial
    ?'<th>Unit price</th><th>Amount</th>'
    :'')+
   '</tr></thead><tbody>'+rows+'</tbody></table>'+
   packingHtml+
   (financial
    ?'<h2>Total PKR '+escape(snapshot.total)+'</h2>'
    :'')+
   '<p>Generated from posted dispatch evidence. '+
   'Not proof of payment verification.</p>'+
   '<div class="signatures">'+
   '<span>Warehouse: __________________</span>'+
   '<span>Recipient: __________________</span>'+
   '</div></body></html>'
  );

  win.document.close();
  win.focus();
  win.print();

 }

 return <section data-wf-u2-panel="true" style={panel}>

  <h2>Dispatch documentation</h2>

  <p>
   Issue invoice-linked delivery challans,
   gate pass records and transport documentation.
   These records document posted dispatches;
   they do not independently authorize stock release.
  </p>

  <Field label="Posted wholesale invoice">
   <select style={input}
    value={invoiceId}
    disabled={busy}
    onChange={e=>{
     setInvoiceId(e.target.value);
     setDocument(null);
     setError('');
    }}>
    <option value="">Select invoice</option>
    {invoices.map(i=>
     <option key={i.id} value={i.id}>
      {i.invoiceNumber}
     </option>
    )}
   </select>
  </Field>

  <button style={{...button,marginTop:12}}
   disabled={busy||!invoiceId}
   onClick={()=>run(load)}>
   Load existing document
  </button>

  {error&&<p role="alert" style={{
   color:'#b91c1c'
  }}>{error}</p>}

  {!document&&invoiceId&&canManage&&<>

   <div style={{...grid,marginTop:16}}>

    <Field label="Transport mode">
     <select style={input}
      value={transportMode}
      onChange={e=>setTransportMode(e.target.value)}>
      <option>SELF_COLLECTION</option>
      <option>OWN_VEHICLE</option>
      <option>THIRD_PARTY</option>
     </select>
    </Field>

    <Field label="Carrier">
     <input style={input}
      value={carrierName}
      onChange={e=>setCarrierName(e.target.value)}/>
    </Field>

    <Field label="Vehicle registration">
     <input style={input}
      value={vehicleNumber}
      onChange={e=>setVehicleNumber(e.target.value)}/>
    </Field>

    <Field label="Bilty reference">
     <input style={input}
      value={biltyReference}
      onChange={e=>setBiltyReference(e.target.value)}/>
    </Field>

    <Field label="Recipient">
     <input style={input}
      value={recipientName}
      onChange={e=>setRecipientName(e.target.value)}/>
    </Field>

    <Field label="Delivery address">
     <textarea style={input}
      value={deliveryAddress}
      onChange={e=>setDeliveryAddress(e.target.value)}/>
    </Field>

   </div>

   <button style={{...button,marginTop:16}}
    disabled={busy}
    onClick={()=>run(issue)}>
    Issue dispatch documents
   </button>

  </>}

  {document&&<>

   <h3>Issued dispatch evidence</h3>

   <p>Delivery challan: {document.deliveryChallanNumber}</p>
   <p>Gate pass: {document.gatePassNumber}</p>
   <p>Recipient: {document.recipientName}</p>
   <p>Transport: {document.transportMode}</p>

   <div style={{
    display:'flex',
    flexWrap:'wrap',
    gap:8
   }}>

    <button style={button}
     onClick={()=>printDocument('INVOICE')}>
     Print invoice
    </button>

    <button style={button}
     onClick={()=>printDocument('CHALLAN')}>
     Print delivery challan
    </button>

    <button style={button}
     onClick={()=>printDocument('GATE_PASS')}>
     Print gate pass record
    </button>

   </div>

  </>}

 </section>;

}


function WholesaleReturnsWorkspace({
 invoices,
 canManage,
 canFinance,
 enabled,
 onRegisterChange
}:{
 invoices:Row[];
 canManage:boolean;
 canFinance:boolean;
 enabled:boolean;
 onRegisterChange:()=>Promise<void>;
}){

 const [invoiceId,setInvoiceId]=useState('');
 const [entitlements,setEntitlements]=useState<Row[]>([]);
 const [returns,setReturns]=useState<Row[]>([]);
 const [credits,setCredits]=useState<Row[]>([]);
 const [quantities,setQuantities]=useState<Record<string,string>>({});
 const [reason,setReason]=useState('');
 const [reference,setReference]=useState('');
 const [returnId,setReturnId]=useState('');
 const [detail,setDetail]=useState<Row|null>(null);
 const [financial,setFinancial]=useState<Row|null>(null);

 const [customerCredit,setCustomerCredit]=useState<Row|null>(null);
 const [creditSource,setCreditSource]=useState('');
 const [applicationAmount,setApplicationAmount]=useState('');
 const [applicationReason,setApplicationReason]=useState('');
 const [applicationReference,setApplicationReference]=useState('');
 const [replacement,setReplacement]=useState<Row|null>(null);
 const [replacementOrderId,setReplacementOrderId]=useState('');
 const [replacementReason,setReplacementReason]=useState('');
 const [decisionReason,setDecisionReason]=useState('');
 const [inspectionReference,setInspectionReference]=useState('');
 const [quality,setQuality]=useState<Record<string,string>>({});
 const [creditReason,setCreditReason]=useState('');
 const [creditReference,setCreditReference]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 async function run(work:()=>Promise<void>){

  setBusy(true);
  setError('');
  setNotice('');

  try{
   await work();
  }catch(e){
   setError(
    e instanceof Error?e.message:String(e)
   );
  }finally{
   setBusy(false);
  }

 }

 async function post(
  path:string,
  operation:string,
  payload:Row
 ){

  const key='walkify-wholesale-return:'+operation;

  const serialized=JSON.stringify(payload);

  const stored=sessionStorage.getItem(key);

  let requestId:string;

  if(stored){

   const previous=JSON.parse(stored);

   if(previous.payload!==serialized){
    throw new Error(
     'An unresolved request exists. Retry its original values.'
    );
   }

   requestId=previous.requestId;

  }else{

   requestId=crypto.randomUUID();

   sessionStorage.setItem(
    key,
    JSON.stringify({
     requestId,
     payload:serialized
    })
   );

  }

  const result=await api(
   path,
   {...payload,requestId}
  );

  sessionStorage.removeItem(key);

  return result;

 }

 async function loadInvoice(){

  if(!invoiceId)return;

  const prefix='execution/invoices/'+
   encodeURIComponent(invoiceId);

  const [e,r,c,x]=await Promise.all([
   api(prefix+'/return-entitlement'),
   api(prefix+'/returns'),
   api(prefix+'/credit-notes'),
   api(prefix+'/customer-credit')
  ]);

  setEntitlements(e);
  setReturns(r);
  setCredits(c);
  setCustomerCredit(x);

 }

 async function loadReturn(selectedId:string){

  if(!selectedId)return;

  const prefix='execution/returns/'+
   encodeURIComponent(selectedId);

  setReplacement(null);
  setReplacementOrderId('');
  setReplacementReason('');

  const [d,f,x]=await Promise.all([
   api(prefix+'/receipt'),
   api(prefix+'/financial-evidence'),
   api(prefix+'/replacement')
  ]);

  setDetail(d);
  setFinancial(f);
  setReplacement(x);

 }

 async function createReturn(){

  const lines=entitlements
   .map(l=>({
    invoiceLineId:l.invoiceLineId,
    quantity:Number(
     quantities[l.invoiceLineId]||0
    )
   }))
   .filter(l=>l.quantity!==0);

  if(!lines.length){
   throw new Error(
    'Select at least one return quantity'
   );
  }

  for(const line of lines){

   const original=entitlements.find(
    e=>e.invoiceLineId===line.invoiceLineId
   );

   if(
    !Number.isSafeInteger(line.quantity)||
    line.quantity<1||
    !original||
    line.quantity>Number(original.remainingQuantity)
   ){
    throw new Error(
     'Return quantity exceeds available entitlement'
    );
   }

  }

  if(
   reason.trim().length<5||
   reference.trim().length<3
  ){
   throw new Error(
    'Enter a valid return reason and evidence reference'
   );
  }

  if(!window.confirm(
   'Submit return request for independent approval?'
  ))return;

  const result=await post(
   'execution/invoices/'+invoiceId+'/returns',
   'request:'+invoiceId,
   {
    reason:reason.trim(),
    documentReference:reference.trim(),
    lines
   }
  );

  setQuantities({});
  setReason('');
  setReference('');
  setReturnId(result.id);

  await loadInvoice();
  await loadReturn(result.id);

  setNotice(
   'Return request submitted: '+result.returnNumber
  );

 }

 async function decide(
  decision:'APPROVED'|'REJECTED'
 ){

  if(decisionReason.trim().length<5){
   throw new Error(
    'Enter an independent decision reason'
   );
  }

  if(!window.confirm(
   'Record immutable return decision: '+decision+'?'
  ))return;

  await post(
   'execution/returns/'+returnId+'/decision',
   'decision:'+returnId,
   {
    decision,
    reason:decisionReason.trim()
   }
  );

  setDecisionReason('');

  await loadInvoice();
  await loadReturn(returnId);

  setNotice('Return decision recorded');

 }

 async function receive(){

  if(!detail)return;

  if(inspectionReference.trim().length<3){
   throw new Error(
    'Enter the inspection evidence reference'
   );
  }

  const lines=(detail.lines as Row[]).map(l=>({

   requestLineId:l.id,

   quality:quality[l.id]||''

  }));

  if(lines.some(l=>
   !['RESALABLE','QUARANTINED'].includes(l.quality)
  )){
   throw new Error(
    'Classify the quality of every approved line'
   );
  }

  if(!window.confirm(
   'Post physical receipt and restore original inventory cost?'
  ))return;

  await post(
   'execution/returns/'+returnId+'/receipt',
   'receipt:'+returnId,
   {
    inspectionReference:inspectionReference.trim(),
    lines
   }
  );

  setInspectionReference('');
  setQuality({});

  await loadInvoice();
  await loadReturn(returnId);

  setNotice('Physical return receipt posted');

 }

 async function linkReplacement(){

  if(!returnId||!canManage||!enabled){
   throw new Error('Replacement operation unavailable');
  }

  const orderId=replacementOrderId.trim();
  const reason=replacementReason.trim();

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)){
   throw new Error('Enter a valid replacement order identifier');
  }

  if(reason.length<5||reason.length>500){
   throw new Error('Enter a valid replacement reason');
  }

  if(!window.confirm(
   'Link this return to an existing unconfirmed replacement order? This linkage is permanent.'
  ))return;

  const result=await post(
   'execution/returns/'+returnId+'/replacement',
   'replacement:'+returnId,
   {
    replacementOrderId:orderId,
    reason
   }
  );

  await loadReturn(returnId);

  setNotice(
   'Replacement linked: '+result.replacementNumber
  );

 }


 async function applyCustomerCredit(){

  if(!invoiceId||!customerCredit||!canFinance||!enabled){
   throw new Error('Customer credit application unavailable');
  }

  if(!creditSource){
   throw new Error('Select an available customer credit');
  }

  const value=applicationAmount.trim();

  if(
   !/^\d{1,10}(\.\d{1,2})?$/.test(value)||
   Number(value)<=0
  ){
   throw new Error('Enter a valid credit amount');
  }

  if(
   applicationReason.trim().length<5||
   applicationReference.trim().length<3
  ){
   throw new Error('Credit application reason and evidence required');
  }

  const source=(customerCredit.sources as Row[]).find(
   x=>x.creditNoteId===creditSource
  );

  if(
   !source||
   Number(value)>Number(source.availableCredit)||
   Number(value)>Number(customerCredit.availableInvoiceBalance)
  ){
   throw new Error('Application exceeds available credit or invoice balance');
  }

  if(!window.confirm(
   'Apply customer credit permanently to this invoice? No cash payment will be recorded.'
  ))return;

  const result=await post(
   'execution/invoices/'+invoiceId+'/customer-credit',
   'customer-credit:'+invoiceId+':'+creditSource,
   {
    creditNoteId:creditSource,
    amount:value,
    reason:applicationReason.trim(),
    documentReference:applicationReference.trim()
   }
  );

  setCreditSource('');
  setApplicationAmount('');
  setApplicationReason('');
  setApplicationReference('');

  setNotice('Customer credit applied: '+result.applicationNumber);
  try{await Promise.all([loadInvoice(),onRegisterChange()]);}
  catch{setNotice('Credit applied: '+result.applicationNumber+'. Refresh the invoice register and detail without resubmitting.');}

 }

 async function issueCredit(){

  if(
   creditReason.trim().length<5||
   creditReference.trim().length<3
  ){
   throw new Error(
    'Enter credit note reason and supporting reference'
   );
  }

  if(!window.confirm(
   'Post an immutable credit note against this received return?'
  ))return;

  const result=await post(
   'execution/returns/'+returnId+'/credit-note',
   'credit:'+returnId,
   {
    reason:creditReason.trim(),
    documentReference:creditReference.trim()
   }
  );

  setCreditReason('');
  setCreditReference('');

  setNotice('Credit note posted: '+result.creditNoteNumber);
  try{await Promise.all([loadInvoice(),loadReturn(returnId),onRegisterChange()]);}
  catch{setNotice('Credit note posted: '+result.creditNoteNumber+'. Refresh the invoice register and detail without resubmitting.');}

 }

 const cell:React.CSSProperties={
  padding:10,
  borderBottom:'1px solid #e2e8f0',
  textAlign:'left'
 };

 const requestedValue=entitlements.reduce(
  (sum,l)=>sum+
   Number(l.originalUnitPrice||0)*
   Number(quantities[l.invoiceLineId]||0),
  0
 );

 const money=(value:unknown)=>
  'PKR '+Number(value??0).toLocaleString(
   'en-PK',
   {
    minimumFractionDigits:2,
    maximumFractionDigits:2
   }
  );

 return <section data-wf-u2-panel="true" style={panel}>

  <h2>Wholesale returns and credit notes</h2>

  <p style={{color:'#64748b'}}>
   {canFinance?'Review return requests independently. Post eligible credit notes after physical receipt.':'Request a return against its original invoice. After independent approval, record actual quantities and condition. The owner or finance manager posts the credit note.'}
  </p>

  {!enabled&&<p style={{
   color:'#b45309',
   background:'#fffbeb',
   padding:12,
   borderRadius:8
  }}>
   Wholesale execution is disabled.
   Existing return evidence remains available for review.
  </p>}

  {error&&<p role="alert" style={{
   color:'#b91c1c',
   background:'#fef2f2',
   padding:12,
   borderRadius:8
  }}>{error}</p>}

  {notice&&<p role="status" style={{
   color:'#15803d',
   background:'#f0fdf4',
   padding:12,
   borderRadius:8
  }}>{notice}</p>}

  <Field label="Original wholesale invoice">
   <select style={input}
    value={invoiceId}
    disabled={busy}
    onChange={e=>{
     setInvoiceId(e.target.value);
     setEntitlements([]);
     setReturns([]);
     setCredits([]);
     setCustomerCredit(null);
     setCreditSource('');
     setApplicationAmount('');
     setApplicationReason('');
     setApplicationReference('');
     setQuantities({});
     setReturnId('');
     setDetail(null);
     setFinancial(null);
     setReason('');
     setReference('');
     setDecisionReason('');
     setInspectionReference('');
     setQuality({});
     setCreditReason('');
     setCreditReference('');
     setError('');
     setNotice('');
    }}>
    <option value="">Select invoice</option>
    {invoices.map(i=>
     <option key={i.id} value={i.id}>
      {i.invoiceNumber}
     </option>
    )}
   </select>
  </Field>

  <button style={{...button,marginTop:12}}
   disabled={busy||!invoiceId}
   onClick={()=>run(loadInvoice)}>
   Load return and customer credit evidence
  </button>

  {entitlements.length>0&&<>

   <h3>Original invoice entitlement</h3>

   <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

    <table data-wf-u2-table="true" style={{
     width:'100%',
     borderCollapse:'collapse'
    }}>

     <thead>
      <tr>
       {[
        'SKU','Product','Size','Sold',
        'Reserved returns','Available',
        'Original price','Return quantity'
       ].map(h=>
        <th key={h} style={cell}>{h}</th>
       )}
      </tr>
     </thead>

     <tbody>

      {entitlements.map(l=>

       <tr key={l.invoiceLineId}>

        <td style={cell}>{l.sku}</td>
        <td style={cell}>{l.productName}</td>
        <td style={cell}>{l.size}</td>
        <td style={cell}>{l.soldQuantity}</td>
        <td style={cell}>{l.reservedReturnQuantity}</td>
        <td style={cell}>{l.remainingQuantity}</td>
        <td style={cell}>{money(l.originalUnitPrice)}</td>

        <td style={cell}>

         <input
          style={{...input,width:90}}
          type="number"
          min={0}
          max={Number(l.remainingQuantity)}
          step={1}
          disabled={
           busy||!enabled||!canManage||
           Number(l.remainingQuantity)<=0
          }
          value={quantities[l.invoiceLineId]||''}
          onChange={e=>setQuantities(
           old=>({
            ...old,
            [l.invoiceLineId]:e.target.value
           })
          )}
         />

        </td>

       </tr>

      )}

     </tbody>

    </table>

   </div>

   {enabled&&canManage&&<>

    <h3>Create return request</h3>

    <p>
     Requested commercial value:
     {' '}<strong>{money(requestedValue)}</strong>
    </p>

    <div style={grid}>

     <Field label="Return reason">
      <textarea style={input}
       value={reason}
       maxLength={500}
       onChange={e=>setReason(e.target.value)}/>
     </Field>

     <Field label="Supporting evidence reference">
      <input style={input}
       value={reference}
       maxLength={200}
       onChange={e=>setReference(e.target.value)}/>
     </Field>

    </div>

    <button style={{...button,marginTop:12}}
     disabled={busy||requestedValue<=0}
     onClick={()=>run(createReturn)}>
     Submit return request
    </button>

   </>}

  </>}

  <h3>Return register</h3>

  {returns.length===0&&<p>
   No return requests loaded.
  </p>}

  {returns.length>0&&

   <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

    <table data-wf-u2-table="true" style={{
     width:'100%',
     borderCollapse:'collapse'
    }}>

     <thead>
      <tr>
       {[
        'Return number','Approval',
        'Quantity','Requested credit','Action'
       ].map(h=>
        <th key={h} style={cell}>{h}</th>
       )}
      </tr>
     </thead>

     <tbody>

      {returns.map(r=>

       <tr key={r.id}>

        <td style={cell}>{r.returnNumber}</td>
        <td style={cell}>{r.status}</td>
        <td style={cell}>{r.requestedQuantity}</td>
        <td style={cell}>{money(r.requestedCredit)}</td>

        <td style={cell}>

         <button style={button}
          disabled={busy}
          onClick={()=>run(async()=>{

           setReturnId(r.id);
           setDetail(null);
           setFinancial(null);
           setDecisionReason('');
           setInspectionReference('');
           setQuality({});
           setCreditReason('');
           setCreditReference('');

           await loadReturn(r.id);

          })}>
          Open
         </button>

        </td>

       </tr>

      )}

     </tbody>

    </table>

   </div>

  }

  {detail&&<div style={{
   marginTop:20,
   border:'1px solid #e2e8f0',
   borderRadius:10,
   padding:16
  }}>

   <h3>{detail.request.returnNumber}</h3>

   <div style={grid}>

    <div>
     <strong>Approval status</strong>
     <p>{detail.request.status}</p>
    </div>

    <div>
     <strong>Physical receipt</strong>
     <p>{detail.receipt?'RECEIVED':'NOT RECEIVED'}</p>
    </div>

    <div>
     <strong>Financial status</strong>
     <p>{financial?.financialStatus??'NOT AVAILABLE'}</p>
    </div>

    <div>
     <strong>Requested credit</strong>
     <p>{money(detail.request.requestedCredit)}</p>
    </div>

   </div>

   <p>Reason: {detail.request.reason}</p>

   <p>
    Evidence: {detail.request.documentReference}
   </p>

   {detail.request.status==='PENDING'&&
    canFinance&&enabled&&<>

     <h3>Independent approval</h3>

     <Field label="Decision reason">
      <textarea style={input}
       value={decisionReason}
       maxLength={500}
       onChange={e=>setDecisionReason(e.target.value)}/>
     </Field>

     <div style={{
      display:'flex',
      flexWrap:'wrap',
      gap:10,
      marginTop:12
     }}>

      <button style={button}
       disabled={busy}
       onClick={()=>run(()=>decide('APPROVED'))}>
       Approve return
      </button>

      <button style={{
       ...button,
       background:'#b91c1c'
      }}
       disabled={busy}
       onClick={()=>run(()=>decide('REJECTED'))}>
       Reject return
      </button>

     </div>

   </>}

   {detail.request.status==='APPROVED'&&
    !detail.receipt&&canManage&&enabled&&<>

     <h3>Physical receipt and quality inspection</h3>

     <p>
      Receive every approved line.
      Quarantined goods will not become saleable stock.
     </p>

     <Field label="Inspection evidence reference">
      <input style={input}
       value={inspectionReference}
       maxLength={200}
       onChange={e=>setInspectionReference(e.target.value)}/>
     </Field>

     <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

      <table data-wf-u2-table="true" style={{
       width:'100%',
       borderCollapse:'collapse'
      }}>

       <thead>
        <tr>
         {[
          'SKU','Product','Size',
          'Approved quantity','Quality'
         ].map(h=>
          <th key={h} style={cell}>{h}</th>
         )}
        </tr>
       </thead>

       <tbody>

        {(detail.lines as Row[]).map(l=>

         <tr key={l.id}>

          <td style={cell}>{l.sku}</td>
          <td style={cell}>{l.productName}</td>
          <td style={cell}>{l.size}</td>
          <td style={cell}>{l.quantity}</td>

          <td style={cell}>

           <select style={input}
            value={quality[l.id]||''}
            disabled={busy}
            onChange={e=>setQuality(
             old=>({
              ...old,
              [l.id]:e.target.value
             })
            )}>

            <option value="">Inspect quality</option>
            <option value="RESALABLE">Resalable</option>
            <option value="QUARANTINED">Quarantined</option>

           </select>

          </td>

         </tr>

        )}

       </tbody>

      </table>

     </div>

     <button style={{...button,marginTop:12}}
      disabled={busy}
      onClick={()=>run(receive)}>
      Post physical receipt
     </button>

   </>}

   {detail.receipt&&<>

    <h3>Posted receipt evidence</h3>

    <div style={grid}>

     <div>
      <strong>Received quantity</strong>
      <p>{detail.receipt.receivedQuantity}</p>
     </div>

     <div>
      <strong>Resalable quantity</strong>
      <p>{detail.receipt.resalableQuantity}</p>
     </div>

     <div>
      <strong>Quarantined quantity</strong>
      <p>{detail.receipt.quarantinedQuantity}</p>
     </div>

     <div>
      <strong>Original cost restoration</strong>
      <p>{money(detail.receipt.restoredCost)}</p>
     </div>

    </div>

    <p>
     Inspection reference:
     {' '}{detail.receipt.inspectionReference}
    </p>

   </>}

   {detail.receipt&&
    financial?.financialStatus==='RECEIVED_AWAITING_SETTLEMENT'&&
    canFinance&&enabled&&<>

     <h3>Commercial credit note</h3>

     <p style={{color:'#64748b'}}>
      Credit notes first reduce unpaid invoice balances.
      Excess settlement creates an immutable customer
      credit liability available for eligible future invoices.
      Conflicting pending payments must be resolved first.
     </p>

     <div style={grid}>

      <Field label="Credit note reason">
       <textarea style={input}
        value={creditReason}
        maxLength={500}
        onChange={e=>setCreditReason(e.target.value)}/>
      </Field>

      <Field label="Credit note evidence reference">
       <input style={input}
        value={creditReference}
        maxLength={200}
        onChange={e=>setCreditReference(e.target.value)}/>
      </Field>

     </div>

     <button style={{...button,marginTop:12}}
      disabled={busy}
      onClick={()=>run(issueCredit)}>
      Post credit note
     </button>

   </>}

   {financial?.financialStatus==='CREDIT_NOTE_POSTED'&&

    <p style={{
     color:'#15803d',
     background:'#f0fdf4',
     padding:12,
     borderRadius:8
    }}>
     Posted commercial credit:
     {' '}{money(financial.postedCredit)}
    </p>

   }

  </div>}

  {returnId&&detail&&financial?.financialStatus==='CREDIT_NOTE_POSTED'&&

   <div style={{
    border:'1px solid #cbd5e1',
    borderRadius:10,
    padding:16,
    marginTop:16,
    marginBottom:16
   }}>

    <h3>Replacement order management</h3>

    <p style={{color:'#64748b'}}>
     Link a settled return to an existing draft or
     quotation order for the same customer and warehouse.
     Replacement fulfillment follows the normal wholesale
     pricing, confirmation and dispatch workflow.
    </p>

    {replacement&&<>

     <div style={grid}>

      <div>
       <strong>Replacement reference</strong>
       <p>{replacement.replacementNumber}</p>
      </div>

      <div>
       <strong>Replacement order ID</strong>
       <p style={{overflowWrap:'anywhere'}}>
        {replacement.replacementOrderId}
       </p>
      </div>

      <div>
       <strong>Order status</strong>
       <p>{replacement.replacementOrderStatus}</p>
      </div>

      <div>
       <strong>Original credit note</strong>
       <p>{replacement.creditNoteNumber}</p>
      </div>

      <div>
       <strong>Original credit amount</strong>
       <p>{money(replacement.originalCreditAmount)}</p>
      </div>

      <div>
       <strong>Original invoice</strong>
       <p>{replacement.originalInvoiceNumber}</p>
      </div>

     </div>

     <p>Reason: {replacement.reason}</p>

     <p style={{color:'#15803d'}}>
      Replacement linkage recorded permanently.
      No additional credit or free stock is authorized.
     </p>

    </>}

    {!replacement&&canManage&&enabled&&<>

     <div style={grid}>

      <Field label="Existing replacement order ID">
       <input
        style={input}
        value={replacementOrderId}
        onChange={e=>setReplacementOrderId(e.target.value)}
        placeholder="Draft or quotation order UUID"
       />
      </Field>

      <Field label="Replacement reason">
       <textarea
        style={input}
        maxLength={500}
        value={replacementReason}
        onChange={e=>setReplacementReason(e.target.value)}
       />
      </Field>

     </div>

     <button
      style={{...button,marginTop:12}}
      disabled={
       busy||
       !replacementOrderId.trim()||
       replacementReason.trim().length<5
      }
      onClick={()=>run(linkReplacement)}
     >
      Link replacement order
     </button>

    </>}

   </div>

  }


  {customerCredit&&customerCredit.invoiceId===invoiceId&&

   <div style={{
    border:'1px solid #cbd5e1',
    borderRadius:10,
    padding:16,
    marginTop:16,
    marginBottom:16
   }}>

    <h3>Customer credit and settlement</h3>

    <div style={grid}>

     <div>
      <strong>Outstanding balance</strong>
      <p>{money(customerCredit.outstanding)}</p>
     </div>

     <div>
      <strong>Pending payments</strong>
      <p>{money(customerCredit.pendingPayments)}</p>
     </div>

     <div>
      <strong>Available invoice balance</strong>
      <p>{money(customerCredit.availableInvoiceBalance)}</p>
     </div>

     <div>
      <strong>Applied customer credit</strong>
      <p>{money(customerCredit.appliedCustomerCredit)}</p>
     </div>

     <div>
      <strong>Customer credit generated by returns</strong>
      <p>{money(customerCredit.customerCreditIssued)}</p>
     </div>

    </div>

    <p style={{color:'#64748b'}}>
     Customer credit is a non-cash settlement.
     It does not increase sales revenue or cash collections.
     Applications are restricted to the same customer
     and warehouse.
    </p>

    <h4>Credit generated by this invoice</h4>

    {!(customerCredit.issued as Row[]).length&&
     <p>No customer credit liability generated.</p>
    }

    {(customerCredit.issued as Row[]).map(x=>
     <div key={x.creditNoteId} style={{
      borderBottom:'1px solid #e2e8f0',
      padding:10
     }}>
      <strong>{x.creditNoteNumber}</strong>
      <p>
       Issued: {money(x.issuedCredit)}
       {' | '}
       Applied: {money(x.appliedCredit)}
       {' | '}
       Available: {money(x.availableCredit)}
      </p>
     </div>
    )}

    <h4>Available credit from other invoices</h4>

    {!(customerCredit.sources as Row[]).length&&
     <p>No eligible customer credit available.</p>
    }

    {(customerCredit.sources as Row[]).map(x=>
     <div key={x.creditNoteId} style={{
      borderBottom:'1px solid #e2e8f0',
      padding:10
     }}>
      <strong>{x.creditNoteNumber}</strong>
      <p>
       Original invoice: {x.sourceInvoiceNumber}
       {' | '}
       Available: {money(x.availableCredit)}
      </p>
     </div>
    )}

    {canFinance&&enabled&&
     Number(customerCredit.availableInvoiceBalance)>0&&
     (customerCredit.sources as Row[]).length>0&&<>

     <h4>Apply customer credit</h4>

     <div style={grid}>

      <Field label="Credit source">
       <select
        style={input}
        value={creditSource}
        disabled={busy}
        onChange={e=>setCreditSource(e.target.value)}
       >

        <option value="">Select customer credit</option>

        {(customerCredit.sources as Row[]).map(x=>
         <option
          key={x.creditNoteId}
          value={x.creditNoteId}
         >
          {x.creditNoteNumber}
          {' - '}
          {money(x.availableCredit)}
         </option>
        )}

       </select>
      </Field>

      <Field label="Application amount (PKR)">
       <input
        style={input}
        inputMode="decimal"
        value={applicationAmount}
        onChange={e=>setApplicationAmount(e.target.value)}
       />
      </Field>

      <Field label="Application reason">
       <textarea
        style={input}
        maxLength={500}
        value={applicationReason}
        onChange={e=>setApplicationReason(e.target.value)}
       />
      </Field>

      <Field label="Supporting evidence reference">
       <input
        style={input}
        maxLength={200}
        value={applicationReference}
        onChange={e=>setApplicationReference(e.target.value)}
       />
      </Field>

     </div>

     <button
      style={{...button,marginTop:12}}
      disabled={
       busy||
       !creditSource||
       !applicationAmount||
       applicationReason.trim().length<5||
       applicationReference.trim().length<3
      }
      onClick={()=>run(applyCustomerCredit)}
     >
      Apply customer credit
     </button>

     <p style={{color:'#64748b'}}>
      Posting requires finance manager or super admin authorization.
     </p>

    </>}

    <h4>Posted credit applications</h4>

    {!(customerCredit.applications as Row[]).length&&
     <p>No customer credit applications posted.</p>
    }

    {(customerCredit.applications as Row[]).map(x=>
     <div key={x.id} style={{
      borderBottom:'1px solid #e2e8f0',
      padding:10
     }}>
      <strong>{x.applicationNumber}</strong>
      <p>
       {x.creditNoteNumber}
       {' | '}
       Applied: {money(x.amount)}
      </p>
      <p>
       Evidence: {x.documentReference}
       {' | '}
       {new Date(x.createdAt).toLocaleString()}
      </p>
     </div>
    )}

   </div>

  }

  <h3>Posted credit notes</h3>

  {credits.length===0&&<p>
   No credit notes loaded.
  </p>}

  {credits.length>0&&

   <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

    <table data-wf-u2-table="true" style={{
     width:'100%',
     borderCollapse:'collapse'
    }}>

     <thead>
      <tr>
       {[
        'Credit note','Return',
        'Amount','Evidence','Posted'
       ].map(h=>
        <th key={h} style={cell}>{h}</th>
       )}
      </tr>
     </thead>

     <tbody>

      {credits.map(c=>

       <tr key={c.id}>

        <td style={cell}>{c.creditNoteNumber}</td>
        <td style={cell}>{c.returnNumber}</td>
        <td style={cell}>{money(c.amount)}</td>
        <td style={cell}>{c.documentReference}</td>
        <td style={cell}>
         {new Date(c.createdAt).toLocaleString()}
        </td>

       </tr>

      )}

     </tbody>

    </table>

   </div>

  }

 </section>;

}


function WholesaleNetCommercialSummary({
 profit
}:{
 profit:Row
}){

 const money=(value:unknown)=>
  value===null||value===undefined
   ?'Unavailable'
   :'PKR '+Number(value).toLocaleString(
    'en-PK',{
     minimumFractionDigits:2,
     maximumFractionDigits:2
    }
   );

 const metrics=[
  ['Original invoice revenue',profit.grossRevenue],
  ['Posted credit notes',profit.creditNotes],
  ['Net commercial revenue',profit.revenue],
  ['Customer credit applied',profit.appliedCustomerCredit],
  ['Customer credit issued',profit.customerCreditIssued],
  ['Outstanding receivables',profit.outstanding],
  ['Original COGS',profit.grossCOGS],
  ['Restored inventory cost',profit.restoredInventoryCost],
  ['Resalable return cost',profit.resalableInventoryCost],
  ['Quarantined return cost',profit.quarantinedInventoryCost],
  ['Adjusted known COGS',profit.knownCOGS],
  ['Gross profit',profit.grossProfit]
 ];

 return <section style={{
  ...panel,
  marginBottom:16
 }}>

  <h2>Net wholesale commercial performance</h2>

  <div style={grid}>

   {metrics.map(([label,value])=>

    <div key={String(label)} style={{
     border:'1px solid #e2e8f0',
     borderRadius:10,
     padding:14
    }}>

     <p style={{
      margin:0,
      color:'#64748b',
      fontSize:13
     }}>
      {String(label)}
     </p>

     <h3 style={{
      margin:'8px 0 0',
      color:'#172b3a'
     }}>
      {money(value)}
     </h3>

    </div>

   )}

   <div style={{
    border:'1px solid #e2e8f0',
    borderRadius:10,
    padding:14
   }}>

    <p style={{
     margin:0,
     color:'#64748b',
     fontSize:13
    }}>
     Gross margin
    </p>

    <h3>
     {profit.grossMarginPercentage==null
      ?'Unavailable'
      :String(profit.grossMarginPercentage)+'%'}
    </h3>

   </div>

  </div>

  {Number(profit.unsettledReturnCount||0)>0&&

   <p style={{
    color:'#b45309',
    background:'#fffbeb',
    padding:12,
    borderRadius:8
   }}>

    {profit.unsettledReturnCount}
    {' '}received return(s) await financial settlement.
    Gross profit is withheld until settlement is complete.

   </p>

  }

  {Number(profit.quarantinedInventoryCost||0)>0&&

   <p style={{
    color:'#b45309',
    background:'#fffbeb',
    padding:12,
    borderRadius:8
   }}>

    Quarantined inventory cost is restored at its original
    cost basis. Subsequent impairment or write-off is not
    included in this commercial report.

   </p>

  }

  <p style={{
   color:'#64748b',
   fontSize:13
  }}>

   Commercial profitability is not a posted general
   ledger result. Missing cost evidence and unresolved
   return settlements prevent final gross profit reporting.

  </p>

 </section>;

}

export default function WholesalePage(){

 const [session,setSession]=useState<Row|null>(null);
 const [warehouses,setWarehouses]=useState<Row[]>([]);
 const [warehouseId,setWarehouseId]=useState('');
 const [customers,setCustomers]=useState<Row[]>([]);
 const [catalog,setCatalog]=useState<Row[]>([]);
 const [orders,setOrders]=useState<Row[]>([]);
 const [orderQuery,setOrderQuery]=useState('');
 const [orderPage,setOrderPage]=useState(0);
 const [invoices,setInvoices]=useState<Row[]>([]);
 const [profit,setProfit]=useState<Row|null>(null);
 const [tab,setTab]=useState('Overview');
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const [search,setSearch]=useState('');

 const [customerId,setCustomerId]=useState('');
 const [businessName,setBusinessName]=useState('');
 const [customerType,setCustomerType]=useState('RETAILER');
 const [phone,setPhone]=useState('');
 const [city,setCity]=useState('');

 const [creditLimit,setCreditLimit]=useState('0');
 const [creditDays,setCreditDays]=useState('0');
 const [creditReason,setCreditReason]=useState('');

 const [variantId,setVariantId]=useState('');
 const [minimumQty,setMinimumQty]=useState('1');
 const [unitPrice,setUnitPrice]=useState('');

 const [draft,setDraft]=useState(emptyWholesaleDraft);

 const [orderStatus,setOrderStatus]=useState('QUOTATION');
 const [orderNotes,setOrderNotes]=useState('');
 const [validityDays,setValidityDays]=useState('14');

 const [selectedOrder,setSelectedOrder]=useState<Row|null>(null);
 const [terms,setTerms]=useState('IMMEDIATE');
 const [direct,setDirect]=useState(false);
 const [customerSearch,setCustomerSearch]=useState('');
 const [creating,setCreating]=useState(false);
 const saleLock=useRef(false);
 const orderPanel=useRef<HTMLElement|null>(null);
 const [dispatchQty,setDispatchQty]=useState<Record<string,string>>({});
 const [paymentMethod,setPaymentMethod]=useState('BANK_TRANSFER');
 const [paymentReference,setPaymentReference]=useState('');
 const [paymentAmount,setPaymentAmount]=useState('');
 const [invoiceId,setInvoiceId]=useState('');
 const [releaseReason,setReleaseReason]=useState('');

 const [message,setMessage]=useState('');

 async function run(work:()=>Promise<void>){

  setBusy(true);
  setError('');
  setMessage('');

  try{
   await work();
  }catch(e){
   setError(e instanceof Error?e.message:String(e));
  }finally{
   setBusy(false);
  }

 }

 async function durablePost(
  key:string,
  path:string,
  body:Row
 ){

  const storageKey='walkify-wholesale:'+key;

  const saved=sessionStorage.getItem(storageKey);

  let requestId:string;

  if(saved){

   const prior=JSON.parse(saved);

   if(
    prior.path!==path||
    prior.payload!==JSON.stringify(body)
   ){
    throw new Error(
     'An unresolved request exists. Restore its original values before retrying.'
    );
   }

   requestId=prior.requestId;

  }else{

   requestId=crypto.randomUUID();

   sessionStorage.setItem(storageKey,JSON.stringify({
    requestId,
    path,
    payload:JSON.stringify(body)
   }));

  }

  let result;
  try{
   result=await api(path,{...body,requestId});
   if(!result)throw Error('Response unavailable. Check the register before retrying.');
  }catch(e){
   if(!saved&&[400,403,422].includes((e as any)?.status))sessionStorage.removeItem(storageKey);
   throw e;
  }

  sessionStorage.removeItem(storageKey);

  return result;

 }

 useEffect(()=>{

  let active=true;

  Promise.all([
   api('session'),
   api('warehouses'),
   api('customers')
  ]).then(([s,w,c])=>{

   if(!active)return;

   setSession(s);
   if(s.roles?.some((role:string)=>['SUPER_ADMIN','RETAIL_CENTRAL_OPERATOR'].includes(role))){
    const collect=window.location.hash==='#collections';
    const ownerTabs:Record<string,string>={'#owner-credit':'Customers','#owner-pricing':'Pricing',
     '#owner-payments':'Payment verification','#owner-returns':'Returns'};
    const destination=s.roles.includes('SUPER_ADMIN')?ownerTabs[window.location.hash]:undefined;
    setTab(destination||(collect?'Invoices':'Orders'));
    if(collect)void run(loadInvoices);
    setDirect(s.fulfillmentEnabled===true);
   }
   setWarehouses(w);
   setCustomers(c);
   setWarehouseId(w[0]?.id??'');

  }).catch(e=>{
   if(active)setError(e.message);
  });

  return()=>{active=false};

 },[]);

 const canManage=session?.canManage===true;
 const owner=!!session?.roles?.includes('SUPER_ADMIN');
 const routine=owner||!!session?.roles?.includes('RETAIL_CENTRAL_OPERATOR');
 const decisionAccess=owner||!!session?.roles?.includes('FINANCE_MANAGER');

 const canFinance=session?.roles?.some(
  (r:string)=>[
   'SUPER_ADMIN',
   'FINANCE_MANAGER',
   'FINANCE_OFFICER'
  ].includes(r)
 );

 async function loadCatalog(){

  if(!warehouseId)throw new Error('Select a warehouse');

  const query=new URLSearchParams({
   warehouseId,
   q:search
  });

  setCatalog(await api('catalog?'+query));

 }

 async function loadOrders(){

  if(!warehouseId){
   throw new Error('Select a warehouse');
  }

  setOrders(await readRegisterPages(
   api,
   'orders?'+new URLSearchParams({warehouseId}),
   200
  ));

 }

 async function loadInvoices(){

  setInvoices(await api(
   'execution/invoices'+
   (customerId?'?customerId='+encodeURIComponent(customerId):'')
  ));

 }

 async function loadOrder(id:string){

  const order=await api('execution/orders/'+id);

  setSelectedOrder(order);
  setPaymentReference('');setPaymentMethod('CASH');
  setDispatchQty({});

 }

 async function createCustomer(){

  const created=await api('customers',{
   businessName,
   type:customerType,
   phone,
   city
  });

  setCustomers(old=>[created,...old.filter(c=>c.id!==created.id)]);
  setCustomerId(created.id);
  setCreating(false);
  setInvoices([]);setInvoiceId('');
  setBusinessName('');
  setPhone('');
  setCity('');
  setMessage('Customer created');

 }

 async function saveCredit(){

  await api('customers/'+customerId+'/credit',{
   creditLimit,
   creditDays:Number(creditDays),
   reason:creditReason
  });

  setCustomers(await api('customers'));
  setMessage('Credit terms updated');

 }

 async function savePrice(){

  await api('prices',{
   variantId,
   ...(customerId?{customerId}:{}),
   minimumQty:Number(minimumQty),
   unitPrice
  });

  setMessage('Wholesale price saved');

 }

 async function directSale(){
  if(saleLock.current||!routine||!session?.fulfillmentEnabled)return;
  if(!customerId||!warehouseId)throw Error('Select a customer and warehouse.');
  const payload=buildWholesalePayload(draft);
  const count=payload.lines.reduce((n,l)=>n+l.quantity,0);
  const customer=customers.find(c=>c.id===customerId);
  if(!customer?.active)throw Error('Select an active customer.');
  if(!window.confirm('Reserve '+count+' units for '+customer.businessName+' at the applicable wholesale prices with '+terms+' terms? Review the final amount before physical dispatch.'))return;
  saleLock.current=true;
  try{
   const order=await durablePost('direct:'+session.userId+':'+warehouseId,'orders',{
    customerId,warehouseId,status:'DRAFT',notes:orderNotes,...payload
   });
   setDraft(emptyWholesaleDraft());setOrderNotes('');
   setSelectedOrder(null);setDispatchQty({});setPaymentReference('');setOrderQuery('');setOrderPage(0);
   setOrders(old=>[order,...old.filter(o=>o.id!==order.id)]);
   let confirmed=false;
   try{
    await api('execution/orders/'+order.id+'/confirm',{paymentTerms:terms});
    confirmed=true;
   }catch(e){
    setError('Order '+order.orderNumber+' saved. Check its status before retrying confirmation. '+(e instanceof Error?e.message:String(e)));
   }
   try{
    await loadOrder(order.id);
    window.setTimeout(()=>orderPanel.current?.scrollIntoView({block:'start'}),50);
    await loadOrders();
   }catch{
    setError('Order '+order.orderNumber+' saved. Reload the order register before continuing. Do not create it again.');
   }
   if(confirmed)setMessage('Stock reserved for '+order.orderNumber+'. Review quantities and total before dispatch.');
  }finally{saleLock.current=false;}
 }

 async function createOrder(){

  const payload=buildWholesalePayload(draft);

  const order=await durablePost(
   'order',
   'orders',
   {
    customerId,
    warehouseId,
    status:orderStatus,
    validityDays:Number(validityDays),
    notes:orderNotes,
    ...payload
   }
  );

  setDraft(emptyWholesaleDraft());
  setOrderNotes('');
  setMessage('Order created: '+order.orderNumber);

  await loadOrders();

 }

 async function confirmOrder(){

  if(!selectedOrder)return;

  if(!window.confirm('Confirm and reserve this wholesale order?')){
   return;
  }

  await api(
   'execution/orders/'+selectedOrder.id+'/confirm',
   {paymentTerms:terms}
  );

  await loadOrder(selectedOrder.id);
  await loadOrders();

 }

 async function dispatch(){

  if(!selectedOrder)return;

  const packed=selectedOrder.salePacking
   ?buildPackingDispatch(selectedOrder,dispatchQty)
   :null;

  const lines=packed?packed.lines:Object.entries(dispatchQty)
   .filter(([,q])=>Number(q)>0)
   .map(([orderLineId,q])=>({
    orderLineId,
    quantity:Number(q)
   }));

  if(
   !lines.length||
   lines.some(l=>!Number.isSafeInteger(l.quantity))
  ){
   throw new Error('Enter valid dispatch quantities');
  }

  if(selectedOrder.paymentTerms==='IMMEDIATE'&&!['CASH','CARD','BANK_TRANSFER'].includes(paymentMethod))throw Error('Select a supported payment method.');
  if(selectedOrder.paymentTerms==='IMMEDIATE'&&paymentReference.trim().length<3)throw Error('Enter a payment reference of at least three characters.');
  const amount=lines.reduce((sum:number,l:{orderLineId:string;quantity:number})=>{
   const original=selectedOrder.lines.find((x:Row)=>x.id===l.orderLineId);
   if(!original)throw Error('Reload this order before dispatch.');
   return sum+Math.round(Number(original.unitPrice)*100)*l.quantity;
  },0);
  if(!Number.isSafeInteger(amount)||amount<=0)throw Error('Check dispatch value.');
  if(!window.confirm(
   'Confirm physical dispatch and invoice for PKR '+(amount/100).toFixed(2)+'? '+(selectedOrder.paymentTerms==='IMMEDIATE'?'Confirm payment received by '+paymentMethod+'.':'This sale will be on credit.')
  ))return;

  await durablePost(
   'dispatch:'+selectedOrder.id,
   'execution/orders/'+selectedOrder.id+'/dispatch',
   {
    lines,
    ...(packed?{packingSelection:packed.packingSelection}:{}),
    ...(selectedOrder.paymentTerms==='IMMEDIATE'?{
     paymentMethod,
     paymentReference
    }:{})
   }
  );

  await loadOrder(selectedOrder.id);
  await loadOrders();

  setPaymentReference('');setMessage('Dispatch and invoice recorded');

 }

 async function release(){

  if(!selectedOrder)return;

  if(!window.confirm('Release remaining reserved quantities?')){
   return;
  }

  await api(
   'execution/orders/'+selectedOrder.id+'/release',
   {reason:releaseReason}
  );

  await loadOrder(selectedOrder.id);
  await loadOrders();

 }

 async function recordPayment(){

  if(!invoiceId)throw new Error('Select an invoice');

  await durablePost(
   'payment:'+invoiceId,
   'execution/invoices/'+invoiceId+'/payments',
   {
    amount:paymentAmount,
    method:paymentMethod,
    reference:paymentReference
   }
  );

  setPaymentAmount('');
  setPaymentReference('');

  await loadInvoices();

  setMessage(
   'Payment recorded. External settlement is not independently verified.'
  );

 }

 const customerSelect=<select
  style={input}
  value={customerId}
  onChange={e=>{setCustomerId(e.target.value);setInvoices([]);setInvoiceId('');setPaymentAmount('');setPaymentReference('');}}
 >
  <option value="">Select customer</option>
  {customers.map(c=>
   <option key={c.id} value={c.id}>
    {c.businessName}
   </option>
  )}
 </select>;

 const variantSelect=<select
  style={input}
  value={variantId}
  onChange={e=>setVariantId(e.target.value)}
 >
  <option value="">Select SKU</option>
  {catalog.map(v=>
   <option key={v.id} value={v.id}>
    {v.sku} - {v.product} - {v.size}
   </option>
  )}
 </select>;

 const matchingOrders=orders.filter(order=>[order.orderNumber,order.customerName,order.status].join(' ').toLowerCase().includes(orderQuery.trim().toLowerCase()));
 const orderPageSize=25;
 const orderPages=Math.max(1,Math.ceil(matchingOrders.length/orderPageSize));
 const currentOrderPage=Math.min(orderPage,orderPages-1);
 const visibleOrders=matchingOrders.slice(currentOrderPage*orderPageSize,(currentOrderPage+1)*orderPageSize);
 useEffect(()=>{setOrderPage(0);},[warehouseId,orderQuery]);

 return <main data-wf-u2-page="wholesale" style={{
  minHeight:'100vh',
  background:'#f5f7fa',
  color:'#1e293b',
  fontFamily:'Inter,Segoe UI,Arial,sans-serif',
  padding:24
 }}>

  <header data-wf-u2-heading="true" style={{
   ...panel,
   background:'#172b3a',
   color:'#fff'
  }}>
   <h1 data-wf-u2-title="true" style={{marginTop:0}}>Wholesale</h1>
   <p>Business sales, inventory and customer accounts</p>
   <a data-wf-u2-light-text="true" href="/admin" style={{color:'#99f6e4'}}>
    Administration
   </a>
  </header>

  {error&&<p role="alert" style={{
   ...panel,color:'#b91c1c'
  }}>{error}</p>}

  {message&&<p role="status" style={{
   ...panel,color:'#15803d'
  }}>{message}</p>}

  {!session?<PortalSignIn portal="wholesale"/>:<>

   <section data-wf-u2-panel="true" style={panel}>

    <Field label="Operating warehouse">
     <select
      style={input}
      value={warehouseId}
      disabled={busy}
      onChange={e=>{
       setWarehouseId(e.target.value);setInvoices([]);setInvoiceId('');setPaymentReference('');
       setOrderPage(0);
       setCatalog([]);
       setOrders([]);
       setDraft(emptyWholesaleDraft());
       setSelectedOrder(null);
       setProfit(null);
       setVariantId('');
      }}
     >
      {warehouses.map(w=>
       <option key={w.id} value={w.id}>
        {w.code} - {w.name}
       </option>
      )}
     </select>
    </Field>

    <p style={{
     color:session.fulfillmentEnabled?'#15803d':'#b45309'
    }}>
     {session.fulfillmentEnabled
      ?'Wholesale fulfillment enabled'
      :'Dispatch is disabled in settings. You can still prepare quotations.'}
    </p>

    {routine?<RetailWorkflowTabs label="Wholesale tasks"
     daily={['Orders','Customers','Invoices','Dispatch documents','Returns']}
     advanced={['Overview','Catalog','Pricing','Payment verification','Profitability']}
     labels={{Orders:'Sales & orders',Invoices:'Invoices & collections','Dispatch documents':'Dispatch',Pricing:'Price tiers','Payment verification':'Verify payments'}}
     value={tab} disabled={busy} onChange={next=>{if(!busy){setTab(next);setPaymentReference('');setPaymentMethod('CASH');setInvoiceId('');setPaymentAmount('');}}}/>:<WorkflowTabs
     label="Wholesale workflow"
     value={tab}
     onChange={next=>{if(!busy){setTab(next);setPaymentReference('');setPaymentMethod('CASH');setInvoiceId('');setPaymentAmount('');}}}
     groups={[
      {label:'Overview',tabs:['Overview']},
      {label:'Customers',tabs:['Customers']},
      {label:'Catalog & pricing',tabs:['Catalog','Pricing']},
      {label:'Orders',tabs:['Orders']},
      {label:'Fulfillment & billing',tabs:[
       'Invoices','Dispatch documents','Returns','Payment verification'
      ]},
      {label:'Reports',tabs:['Profitability']}
     ]}
    />}

   </section>

   <fieldset disabled={busy} style={{
    border:0,padding:0,margin:0,minWidth:0
   }}>

   {tab==='Overview'&&<section data-wf-u2-panel="true" style={panel}>
    <h2>Wholesale operations</h2>
    <div style={grid}>
     <article>
      <strong>Business customers</strong>
      <h2>{customers.length}</h2>
     </article>
     <article>
      <strong>Authorized warehouses</strong>
      <h2>{warehouses.length}</h2>
     </article>
     <article>
      <strong>Currency</strong>
      <h2>PKR</h2>
     </article>
    </div>
    <p>
     Wholesale inventory is separately protected from
     retail stock. Order fulfillment remains subject to
     warehouse availability and customer credit controls.
    </p>
   </section>}

   {tab==='Customers'&&<>

    {canFinance&&<details className="wf-r21b-action">
     <summary>Customer credit exposure</summary>
     <CustomerExposureWorkspace customers={customers}/>
    </details>}

    <details className="wf-r21b-action"><summary>New business customer</summary>
<section data-wf-u2-panel="true" style={panel}>
     <h2>Register business customer</h2>
     <div style={grid}>
      <Field label="Business name">
       <input style={input} value={businessName}
        onChange={e=>setBusinessName(e.target.value)}/>
      </Field>
      <Field label="Customer type">
       <select style={input} value={customerType}
        onChange={e=>setCustomerType(e.target.value)}>
        {[
         'WHOLESALER','RETAILER','DISTRIBUTOR',
         'DEALER','CORPORATE','OTHER'
        ].map(t=><option key={t}>{t}</option>)}
       </select>
      </Field>
      <Field label="Phone">
       <input style={input} value={phone}
        onChange={e=>setPhone(e.target.value)}/>
      </Field>
      <Field label="City">
       <input style={input} value={city}
        onChange={e=>setCity(e.target.value)}/>
      </Field>
     </div>
     <button style={{...button,marginTop:16}}
      onClick={()=>run(createCustomer)}>
      Create customer
     </button>
    </section>
</details>

    {owner&&<details className="wf-r21b-action"><summary>Authorize customer credit terms</summary>
<section data-wf-u2-panel="true" style={panel}>
     <h2>Credit authorization</h2>
     <div style={grid}>
      <Field label="Customer">{customerSelect}</Field>
      <Field label="Credit limit (PKR)">
       <input style={input} value={creditLimit}
        onChange={e=>setCreditLimit(e.target.value)}/>
      </Field>
      <Field label="Credit days">
       <input style={input} type="number"
        min="0" max="365" value={creditDays}
        onChange={e=>setCreditDays(e.target.value)}/>
      </Field>
      <Field label="Authorization reason">
       <input style={input} value={creditReason}
        onChange={e=>setCreditReason(e.target.value)}/>
      </Field>
     </div>
     <button style={{...button,marginTop:16}}
      onClick={()=>run(saveCredit)}>
      Update credit terms
     </button>
    </section>
</details>}

    <section data-wf-u2-panel="true" style={panel}>
     <h2>Customer register</h2>
     <Table rows={customers} columns={[
      {key:'code',label:'Code'},
      {key:'businessName',label:'Business'},
      {key:'type',label:'Type'},
      {key:'city',label:'City'},
      {key:'creditLimit',label:'Credit limit'},
      {key:'creditDays',label:'Credit days'}
     ]}/>
    </section>

   </>}

   {['Catalog','Pricing','Orders'].includes(tab)&&
    <section data-wf-u2-panel="true" style={panel}>
     <h2>{tab==='Orders'?'Find products for the sale':'Warehouse catalog'}</h2>
     <div style={grid}>
      <Field label="Search product or SKU">
       <input style={input} value={search}
        onChange={e=>setSearch(e.target.value)}/>
      </Field>
      <button style={button}
       onClick={()=>run(loadCatalog)}>
       Load catalog
      </button>
     </div>
     {tab==='Catalog'&&<Table rows={catalog} columns={[
      {key:'sku',label:'SKU'},
      {key:'product',label:'Product'},
      {key:'size',label:'Size'},
      {key:'color',label:'Color'},
      {key:'retailPrice',label:'Retail price'},
      {key:'available',label:'Wholesale available'}
     ]}/>}
    </section>
   }

   {tab==='Pricing'&&<section data-wf-u2-panel="true" style={panel}>
    <h2>Wholesale pricing tiers</h2>
    {owner?<>

     <div style={grid}>
      <Field label="SKU">{variantSelect}</Field>
      <Field label="Customer (optional)">
       {customerSelect}
      </Field>
      <Field label="Minimum quantity">
       <input style={input} type="number"
        min="1" value={minimumQty}
        onChange={e=>setMinimumQty(e.target.value)}/>
      </Field>
      <Field label="Wholesale unit price">
       <input style={input} value={unitPrice}
        onChange={e=>setUnitPrice(e.target.value)}/>
      </Field>
     </div>
     <button style={{...button,marginTop:16}}
      onClick={()=>run(savePrice)}>
      Save price tier
     </button>

    </>:<p>Ask the owner to set standard or customer-specific price tiers.</p>}
   </section>}

   {tab==='Orders'&&<>

    <details className="wf-r21b-action" open={routine}><summary>{routine?'New wholesale sale':'New quotation or order'}</summary>
<section data-wf-u2-panel="true" style={panel}>
     <h2>{direct?'Direct wholesale sale':'Prepare quotation or order'}</h2>
     {routine&&session.fulfillmentEnabled&&<div style={{marginBottom:14}}>
      <button type="button" style={button} onClick={()=>setDirect(!direct)}>{direct?'Quotation / draft instead':'Use direct sale'}</button>
     </div>}
     <div style={grid}>
      <Field label="Find customer by name or phone"><input style={input} value={customerSearch} onChange={e=>setCustomerSearch(e.target.value)}/></Field>
      <button type="button" style={button} onClick={()=>run(async()=>{
       const rows:Row[]=await api('customers?q='+encodeURIComponent(customerSearch.trim()));
       setCustomers(rows);setCustomerId(rows.length===1?rows[0].id:'');setInvoiceId('');setInvoices([]);
       setMessage(rows.length+' customers found');
      })}>Find customer</button>
      <button type="button" style={button} onClick={()=>setCreating(!creating)}>{creating?'Close registration':'Add customer'}</button>
     </div>
     {creating&&<div style={grid}>
      <Field label="Business name"><input style={input} value={businessName} onChange={e=>setBusinessName(e.target.value)}/></Field>
      <Field label="Type"><select style={input} value={customerType} onChange={e=>setCustomerType(e.target.value)}>{['WHOLESALER','RETAILER','DISTRIBUTOR','DEALER','CORPORATE','OTHER'].map(t=><option key={t}>{t}</option>)}</select></Field>
      <Field label="Phone"><input style={input} value={phone} onChange={e=>setPhone(e.target.value)}/></Field>
      <Field label="City"><input style={input} value={city} onChange={e=>setCity(e.target.value)}/></Field>
      <button type="button" style={button} onClick={()=>run(createCustomer)}>Register and select</button>
     </div>}
     <div style={grid}>
      <Field label="Customer">{customerSelect}</Field>
      {direct?<Field label="Payment terms"><select style={input} value={terms} onChange={e=>setTerms(e.target.value)}>
       <option value="IMMEDIATE">Payment at dispatch</option><option value="CREDIT">Approved customer credit</option>
      </select></Field>:<>
      <Field label="Document type">
       <select style={input} value={orderStatus}
        onChange={e=>setOrderStatus(e.target.value)}>
        <option>DRAFT</option>
        <option>QUOTATION</option>
       </select>
      </Field>
      <Field label="Validity days">
       <input style={input} type="number"
        min="1" max="90" value={validityDays}
        onChange={e=>setValidityDays(e.target.value)}/>
      </Field></>}
      <details><summary>Notes (optional)</summary>
       <Field label="Sale notes"><input style={input} value={orderNotes}
        onChange={e=>setOrderNotes(e.target.value)}/></Field>
      </details>
     </div>

     <WholesalePacking
      key={warehouseId}
      catalog={catalog}
      warehouseId={warehouseId}
      draft={draft}
      setDraft={setDraft}
      api={api}
     />
     <button style={{...button,marginTop:16}}
      onClick={()=>run(direct?directSale:createOrder)}>
      {direct?'Create sale and reserve stock':'Create '+orderStatus.toLowerCase()}
     </button>

    </section>
</details>

    <section data-wf-u2-panel="true" style={panel}>
     <h2>Order register</h2>
     <button style={button}
      onClick={()=>run(loadOrders)}>
      Load orders
     </button>

     <div style={{...grid,marginTop:12}}>
      <Field label="Search loaded orders"><input style={input} value={orderQuery} onChange={e=>setOrderQuery(e.target.value)} placeholder="Order, customer or status"/></Field>
      <div><p>{matchingOrders.length} matching loaded orders</p><button type="button" style={button} disabled={currentOrderPage===0} onClick={()=>setOrderPage(currentOrderPage-1)}>Previous</button>{' '}<span>Page {currentOrderPage+1} of {orderPages}</span>{' '}<button type="button" style={button} disabled={currentOrderPage>=orderPages-1} onClick={()=>setOrderPage(currentOrderPage+1)}>Next</button></div>
     </div>
     {visibleOrders.map(o=>
      <article key={o.id} style={{
       borderBottom:'1px solid #e2e8f0',
       padding:'14px 0'
      }}>
       <strong>{o.orderNumber}</strong>
       <p>{o.customerName} - {o.status}</p>
       <button style={button}
        onClick={()=>run(()=>loadOrder(o.id))}>
        Open order
       </button>
      </article>
     )}

    </section>

    {selectedOrder&&<section ref={orderPanel} data-wf-u2-panel="true" style={panel}>

     <h2>{selectedOrder.orderNumber}</h2>
     <p>{selectedOrder.customerName} · {selectedOrder.status} · {selectedOrder.paymentTerms} · Order total PKR {String(selectedOrder.total)}</p>

     {selectedOrder.salePacking&&
      <WholesalePackingSummary packing={selectedOrder.salePacking}/>
     }

     <Table rows={selectedOrder.lines??[]} columns={[
      {key:'sku',label:'SKU'},
      {key:'quantity',label:'Quantity'},
      {key:'unitPrice',label:'Unit price'}
     ]}/>

     {canManage&&session.fulfillmentEnabled&&<>

      {['DRAFT','QUOTATION'].includes(
       selectedOrder.status
      )&&<>

       <Field label="Payment terms">
        <select style={input} value={terms}
         onChange={e=>setTerms(e.target.value)}>
         <option>CREDIT</option>
         <option>IMMEDIATE</option>
        </select>
       </Field>

       <button style={{...button,marginTop:12}}
        onClick={()=>run(confirmOrder)}>
        Confirm and reserve stock
       </button>
       <button style={button} type="button" onClick={()=>run(async()=>{
        if(!window.confirm('Cancel this unconfirmed order?'))return;
        await api('orders/'+selectedOrder.id+'/cancel',{});
        setSelectedOrder(null);setMessage('Unconfirmed order cancelled.');await loadOrders();
       })}>Cancel unconfirmed order</button>

      </>}

      {['CONFIRMED','PARTIALLY_DISPATCHED'].includes(
       selectedOrder.status
      )&&<>

       <h3>Dispatch quantities</h3>

       {selectedOrder.salePacking?<WholesalePackingDispatch
        packing={selectedOrder.salePacking}
        values={dispatchQty}
        onChange={setDispatchQty}
       />:<>
       <button style={button} type="button" onClick={()=>{
        const amounts:Record<string,string>={};
        for(const line of selectedOrder.lines??[]){
         const a=line.allocation;
         if(a)amounts[line.id]=String(Math.max(0,a.reservedQty-a.dispatchedQty-a.releasedQty));
        }
        setDispatchQty(amounts);
       }}>Select all remaining units</button>
       {(selectedOrder.lines??[]).map((line:Row)=>{

        const a=line.allocation;

        const remaining=a
         ?a.reservedQty-a.dispatchedQty-a.releasedQty
         :0;

        return <Field key={line.id}
         label={
          (line.sku??line.variantId)+
          ' — remaining '+remaining
         }>
         <input style={input}
          type="number" min="0" max={remaining}
          value={dispatchQty[line.id]??'0'}
          onChange={e=>setDispatchQty(old=>({
           ...old,[line.id]:e.target.value
          }))}/>
        </Field>;

       })}

       </>}

       {selectedOrder.paymentTerms==='IMMEDIATE'&&
        <div style={grid}>
         <Field label="Payment method">
          <select style={input} value={paymentMethod}
           onChange={e=>setPaymentMethod(e.target.value)}>
           <option>CASH</option>
           <option>BANK_TRANSFER</option>
           <option>CARD</option>
          </select>
         </Field>
         <Field label="Payment reference">
          <input style={input} value={paymentReference}
           onChange={e=>setPaymentReference(e.target.value)}/>
         </Field>
        </div>
       }

       <button style={{...button,marginTop:12}}
        onClick={()=>run(dispatch)}>
        Post dispatch and invoice
       </button>

       <h3>Release remaining reservation</h3>

       <Field label="Release reason">
        <input style={input} value={releaseReason}
         onChange={e=>setReleaseReason(e.target.value)}/>
       </Field>

       <button style={{
        ...button,
        background:'#b45309',
        marginTop:12
       }} onClick={()=>run(release)}>
        Release remaining stock
       </button>

      </>}

     </>}

    </section>}

   </>}

   {['Invoices','Dispatch documents','Returns'].includes(tab)&&<>

    <section data-wf-u2-panel="true" style={panel}>
     {tab==='Invoices'&&session?.roles?.includes('RETAIL_CENTRAL_OPERATOR')&&
      <a href="/admin/finance-workspace">Back to daily accounts</a>}
     <h2>{tab==='Invoices'?'Invoice register':'Invoice selection'}</h2>
     <Field label="Filter by customer">
      {customerSelect}
     </Field>
     <button style={{...button,marginTop:12}}
      onClick={()=>run(loadInvoices)}>
      Load invoices
     </button>
     {tab==='Invoices'&&invoices.length>0&&<p>Loaded invoices · Verified outstanding PKR {invoices.reduce((n,i)=>n+Number(i.outstanding),0).toFixed(2)} · Pending verification PKR {invoices.reduce((n,i)=>n+Number(i.pendingPayments),0).toFixed(2)}</p>}
     {tab==='Invoices'&&<Table rows={invoices.map(row=>({...row,customerName:row.order?.customerName}))} columns={[
      {key:'customerName',label:'Customer'},
      {key:'invoiceNumber',label:'Invoice'},
      {key:'total',label:'Total PKR'},
      {key:'creditNotes',label:'Posted credits'},
      {key:'netInvoiceTotal',label:'Net invoice value'},
      {key:'appliedCustomerCredit',label:'Applied credit'},
      {key:'customerCreditIssued',label:'Credit liability issued'},
      {key:'recordedPayments',label:'Recorded payments'},
      {key:'verifiedPayments',label:'Verified payments'},
      {key:'pendingPayments',label:'Pending verification'},
      {key:'rejectedPayments',label:'Rejected payments'},
      {key:'outstanding',label:'Verified outstanding'},
      {key:'paymentStatus',label:'Status'},
      {key:'dueAt',label:'Due date'}
     ]}/>}
    </section>

    {tab==='Returns'&&<WholesaleReturnsWorkspace
     key={'returns:'+warehouseId}
     invoices={invoices}
     canManage={canManage}
     canFinance={decisionAccess}
     enabled={session?.fulfillmentEnabled===true}
     onRegisterChange={async()=>{await Promise.all([loadInvoices(),api('customers').then(setCustomers)]);}}
    />}

    {tab==='Dispatch documents'&&<WholesaleDispatchDocuments
     key={warehouseId}
     invoices={invoices}
     canManage={canManage&&session.fulfillmentEnabled}
    />}

    {tab==='Invoices'&&canFinance&&<details className="wf-r21b-action"><summary>Record customer payment</summary>
<section data-wf-u2-panel="true" style={panel}>
     <h2>Record customer payment</h2>
     {invoiceId&&<button type="button" style={button} onClick={()=>{
      const i=invoices.find(row=>row.id===invoiceId);
      if(i)setPaymentAmount((Math.max(0,Math.round(Number(i.outstanding)*100)-Math.round(Number(i.pendingPayments)*100))/100).toFixed(2));
     }}>Use unpaid balance excluding pending payments</button>}
     <div style={grid}>
      <Field label="Invoice">
       <select style={input} value={invoiceId}
        onChange={e=>{setInvoiceId(e.target.value);setPaymentAmount('');setPaymentReference('');}}>
        <option value="">Select invoice</option>
        {invoices.map(i=>
         <option key={i.id} value={i.id}>
          {i.invoiceNumber} - {i.order?.customerName} - {i.outstanding}
         </option>
        )}
       </select>
      </Field>
      <Field label="Amount PKR">
       <input style={input} value={paymentAmount}
        onChange={e=>setPaymentAmount(e.target.value)}/>
      </Field>
      <Field label="Method">
       <select style={input} value={paymentMethod}
        onChange={e=>setPaymentMethod(e.target.value)}>
        {['CASH','BANK_TRANSFER','CARD','CHEQUE']
         .map(m=><option key={m}>{m}</option>)}
       </select>
      </Field>
      <Field label="Payment reference">
       <input style={input} value={paymentReference}
        onChange={e=>setPaymentReference(e.target.value)}/>
      </Field>
     </div>
     <p>
      Recording a payment does not release customer credit
      exposure. Only independently verified settlements
      reduce the authoritative outstanding balance.
      Pending payments reserve payment recording capacity
      until they are verified or rejected.
     </p>
     <button style={button}
      onClick={()=>run(recordPayment)}>
      Record payment
     </button>
    </section>
</details>}

   </>}

   {tab==='Payment verification'&&
    (canFinance?
     <PaymentVerificationWorkspace
      key={warehouseId}
      warehouseId={warehouseId}
      userId={session.userId}
      canApprove={session.roles?.some(
       (r:string)=>[
        'SUPER_ADMIN','FINANCE_MANAGER'
       ].includes(r)
      )===true}
     />:
     <section data-wf-u2-panel="true" style={panel}>
      Finance authorization required.
     </section>
    )
   }


    {tab==='Profitability'&&profit&&
     <WholesaleNetCommercialSummary profit={profit}/>
    }

{tab==='Profitability'&&<section data-wf-u2-panel="true" style={panel}>
    <h2>Wholesale profitability</h2>

    {canFinance?<>

     <button style={button}
      onClick={()=>run(async()=>{
       setProfit(await api(
        'execution/profitability?warehouseId='+
        encodeURIComponent(warehouseId)
       ));
      })}>
      Load profitability
     </button>

     {profit&&<>

      <div style={{...grid,marginTop:16}}>
       {[
        ['Invoiced revenue',profit.revenue],
        ['Known COGS',profit.knownCOGS],
        ['Gross profit before returns',profit.grossProfit],
        ['Recorded payments',profit.recordedPayments],
        ['Verified payments',profit.verifiedPayments],
        ['Pending verification',profit.pendingPayments],
        ['Rejected payments',profit.rejectedPayments],
        ['Verified outstanding',profit.outstanding],
        ['Overdue',profit.overdue],
        ['Missing cost units',profit.missingCostUnits],
        ['Integrity exceptions',profit.integrityExceptions]
       ].map(([label,value])=>
        <article key={label} style={{
         background:'#f1f5f9',
         padding:16,
         borderRadius:8
        }}>
         <small>{label}</small>
         <h3>{value??'Incomplete evidence'}</h3>
        </article>
       )}
      </div>

      <p>
       Gross profitability excludes wholesale returns,
       credit notes, expenses and financial journal adjustments.
      </p>

      <Table rows={profit.rows??[]} columns={[
       {key:'invoiceNumber',label:'Invoice'},
       {key:'revenue',label:'Revenue'},
       {key:'knownCOGS',label:'Known COGS'},
       {key:'grossProfit',label:'Gross profit'},
       {key:'verifiedPayments',label:'Verified payments'},
       {key:'pendingPayments',label:'Pending verification'},
       {key:'outstanding',label:'Verified outstanding'},
       {key:'missingCostUnits',label:'Missing cost units'}
      ]}/>

     </>}

    </>:<p>Finance authorization required.</p>}

   </section>}

   </fieldset>

  </>}

 </main>;

}
