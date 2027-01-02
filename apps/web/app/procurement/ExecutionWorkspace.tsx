'use client';

import {readRegisterPages} from '../register-pages';
import {RecordWorkspace,RegisterPages} from '../admin/RecordWorkspace';
import {WorkflowTabs} from '../admin/WorkflowNavigation';
/* R14D3_OPERATIONAL_CONTROLS */

import React,{useEffect,useRef,useState} from 'react';
import ExecutionForms from './ExecutionForms';
import {CartonOrderDocument} from './CartonPurchase';
import BarcodePrinting from './BarcodePrinting';

const panel:React.CSSProperties={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:10,
 padding:20,
 marginBottom:16
};

const control:React.CSSProperties={
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:6,
 width:'100%',
 boxSizing:'border-box'
};

const button:React.CSSProperties={
 padding:'10px 16px',
 border:0,
 borderRadius:6,
 background:'#0f766e',
 color:'#fff',
 cursor:'pointer',
 fontWeight:600
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',
 gap:12
};

async function request(path:string,body?:unknown){
 const response=await fetch(
  '/api/v1/procurement/execution/'+path,{
   credentials:'same-origin',
   cache:'no-store',
   ...(body===undefined?{}:{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)
   })
  }
 );

 const data=await response.json();

 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||'Procurement operation failed'
  );
 }

 return data;
}

function money(value:any){
 return Number(value??0).toLocaleString('en-PK',{
  minimumFractionDigits:2,
  maximumFractionDigits:2
 });
}

function Table({
 headers,rows
}:{
 headers:string[];
 rows:React.ReactNode[][];
}){
 return <div style={{overflowX:'auto'}}>
  <table style={{
   width:'100%',
   borderCollapse:'collapse',
   fontSize:13
  }}>
   <thead>
    <tr style={{background:'#f1f5f9'}}>
     {headers.map(h=>
      <th key={h} style={{
       padding:12,textAlign:'left'
      }}>{h}</th>
     )}
    </tr>
   </thead>
   <tbody>
    {rows.map((row,i)=>
     <tr key={i}>
      {row.map((cell,j)=>
       <td key={j} style={{
        padding:12,
        borderBottom:'1px solid #e2e8f0'
       }}>{cell}</td>
      )}
     </tr>
    )}
   </tbody>
  </table>
  {!rows.length&&<p>No records available.</p>}
 </div>;
}

export default function ExecutionWorkspace({roles=[],catalog=[],onOrders,revision=0}:{roles?:string[];catalog?:any[];onOrders?:(rows:any[])=>void;revision?:number}){

 const [orders,setOrders]=useState<any[]>([]);
 const [selected,setSelected]=useState('');
 const [detailOrderId,setDetailOrderId]=useState('');
 const [detailErrors,setDetailErrors]=useState<Record<string,string>>({});
 const detailSequence=useRef(0);
 const retryIds=useRef(new Map<string,string>());
 const [receipts,setReceipts]=useState<any[]>([]);
 const [invoices,setInvoices]=useState<any[]>([]);
 const [claims,setClaims]=useState<any[]>([]);
 const [barcodes,setBarcodes]=useState<any[]>([]);
 const [costs,setCosts]=useState<any>(null);
 const [dispositions,setDispositions]=useState<any>(null);

 const [tab,setTab]=useState('Purchase orders');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 const [reason,setReason]=useState('');
 const [documentReference,setDocumentReference]=useState('');
 const [quantity,setQuantity]=useState('1');

 const [receiptLine,setReceiptLine]=useState('');
 const [receiptId,setReceiptId]=useState('');

 const has=(...allowed:string[])=>
  roles.some(role=>allowed.includes(role));

 const manager=has(
  'SUPER_ADMIN','PROCUREMENT_MANAGER'
 );

 const warehouse=has(
  'SUPER_ADMIN','WAREHOUSE_MANAGER'
 );

 const finance=has(
  'SUPER_ADMIN','FINANCE_MANAGER','FINANCE_OFFICER'
 );

 const commercial=has(
  'SUPER_ADMIN','PROCUREMENT_MANAGER','PROCUREMENT_OFFICER'
 );

 const order=orders.find(row=>row.id===selected);
 const execution=order?.procurementExecution;

 async function loadOrders(){
  const data=await readRegisterPages(request,'orders',500);
  setOrders(data);onOrders?.(data);
 }

 async function loadDetails(id:string){
  const sequence=++detailSequence.current;
  setDetailOrderId('');setDetailErrors({});
  setReceipts([]);setInvoices([]);setClaims([]);setCosts(null);
  setDispositions(null);setReceiptLine('');setReceiptId('');
  if(!id)return;
  const base='orders/'+id+'/';
  const tasks:{name:string;load:()=>Promise<any>;apply:(data:any)=>void}[]=[
   {name:'Receipts',load:()=>request(base+'receipts'),apply:setReceipts},
   {name:'Claims',load:()=>request(base+'claims'),apply:setClaims},
   {name:'Cost evidence',load:()=>request(base+'cost-evidence'),apply:setCosts}
  ];
  if(commercial||finance)tasks.push({name:'Invoices',load:()=>request(base+'invoices'),apply:setInvoices});
  const results=await Promise.allSettled(tasks.map(task=>task.load()));
  if(sequence!==detailSequence.current)return;
  const failures:Record<string,string>={};
  results.forEach((result,index)=>{
   const task=tasks[index];
   if(result.status==='fulfilled')task.apply(result.value);
   else failures[task.name]=String(result.reason);
  });
  setDetailErrors(failures);setDetailOrderId(id);
 }

 async function run(
  action:()=>Promise<unknown>,
  message:string,
  refresh=true
 ){

  setBusy(true);
  setError('');
  setNotice('');

  try{

   await action();
   if(message!=='Workspace refreshed')setNotice(message);

   if(refresh){
    try{
     await loadOrders();
     await loadDetails(selected);
     if(warehouse&&tab==='Barcodes'){
      setBarcodes(await request('barcode-jobs'));
     }
     setNotice(message);
    }catch(e){
     if(message==='Workspace refreshed')throw e;
     setNotice(message+'. The transaction returned success, but the register could not be refreshed. Use Refresh; do not resubmit.');
     setError('Refresh unavailable: '+String(e));
    }
   }

  }catch(e){

   setError(
    e instanceof Error?e.message:String(e)
   );

  }finally{
   setBusy(false);
  }
 }

 useEffect(()=>{
  void run(async()=>{
   await loadOrders();

  },'Execution workspace loaded',false);
 },[revision]);

 useEffect(()=>{
  if(tab==='Barcodes'&&warehouse){
   void run(async()=>{setBarcodes(await request('barcode-jobs'));},'Barcode jobs loaded',false);
  }
 },[tab,warehouse]);

 function action(
  path:string,
  body:Record<string,unknown>,
  label:string
 ){

  if(reason.trim().length<5){
   setError('Enter a business reason of at least five characters.');
   return;
  }

  if(!window.confirm(label+'?'))return;

  void run(
   async()=>{
    const payload={...body,reason:reason.trim()};
    const key=path+':'+JSON.stringify(payload);
    const requestId=retryIds.current.get(key)||crypto.randomUUID();
    retryIds.current.set(key,requestId);
    const result=await request(path,{...payload,requestId});
    retryIds.current.delete(key);
    return result;
   },
   label+' completed'
  );
 }

 const receiptLines=receipts.flatMap(
  receipt=>(receipt.lines??[]).map(
   (line:any)=>({
    ...line,
    receiptNumber:receipt.receiptNumber,
    parentReceiptId:receipt.id,
    parentStatus:receipt.status
   })
  )
 );

 const tabs=[
  'Purchase orders',
  'Receiving',
  'Quarantine',
  'Invoices',
  'Claims and returns',
  'Cost evidence',
  'Barcodes'
 ];


 const [orderOpen,setOrderOpen]=useState(false);
 useEffect(()=>{if(!order)setOrderOpen(false);},[order]);
 const [view,setView]=useState('Order');
 const [orderPage,setOrderPage]=useState(0);
 const [search,setSearch]=useState('');
 const taskTop=useRef<HTMLDivElement>(null);
 function openOrder(id:string,next:string){
  if(id!==selected){setReason('');setDocumentReference('');}
  setSelected(id);
  setView('Order');
  setOrderOpen(Boolean(id)&&next==='Purchase orders');
  setTab(next);
  void run(()=>loadDetails(id),id?'Purchase order loaded':'Selection cleared',false);
  if(next!=='Purchase orders')requestAnimationFrame(()=>taskTop.current?.focus());
 }
 const [pendingOnly,setPendingOnly]=useState(false);
 const outstanding=(o:any)=>['ISSUED','PARTIALLY_RECEIVED'].includes(o.procurementExecution?.status)
  ?o.lines.reduce((sum:number,l:any)=>sum+Math.max(0,l.orderedQty-l.receivedQty),0):0;
 const filtered=orders.filter(o=>(!pendingOnly||outstanding(o)>0)&&
  [o.reference,o.supplier?.name,o.supplier?.code,...Object.values(o.procurementExecution?.commercialSnapshot?.supplierArticles??{})]
   .join(' ').toLowerCase().includes(search.trim().toLowerCase()));
 const page=Math.min(orderPage,Math.max(0,Math.ceil(filtered.length/15)-1));
 function paymentLabel(x:any){
  const pct=Number(x.advancePercentage);
  if(pct===100)return 'Full advance';
  if(pct>0)return pct+'% advance · balance '+(x.paymentDays? 'in '+x.paymentDays+' days':'on delivery');
  return x.paymentDays?'Credit · '+x.paymentDays+' days':'Immediate payment';
 }
 function printPurchase(o:any){
  const x=o.procurementExecution;
  const win=window.open('','_blank');
  if(!win){setError('Allow pop-ups to print the purchase order.');return;}
  win.opener=null;
  const doc=win.document;
  doc.title=String(o.reference);
  doc.body.style.cssText='font:14px system-ui;color:#132b39;margin:32px';
  function add(tag:string,value:string){
   const el=doc.createElement(tag);el.textContent=value;doc.body.appendChild(el);
  }
  add('h1','Walkify · Purchase order');
  add('h2',o.reference+' / '+x.status);
  add('p',o.supplier.name+' · '+new Date(o.createdAt).toLocaleDateString('en-PK')+' · '+(o.procurementRequisition?.destinationLocation?.name??''));
  add('p',paymentLabel(x)+' · Rebate '+x.rebatePercentage+'%');
  const table=doc.createElement('table');table.style.width='100%';doc.body.appendChild(table);
  function row(cells:string[]){
   const tr=table.insertRow();
   cells.forEach(value=>{const td=tr.insertCell();td.textContent=value;td.style.cssText='border-bottom:1px solid #ccc;padding:8px';});
  }
  row(['SKU','Product / colour / size','Supplier article','Units','PKR/unit']);
  for(const l of o.lines){
   const r=l.procurementTerms;
   row([r?.skuSnapshot??l.variantId,[r?.productSnapshot,r?.colorSnapshot,r?.sizeSnapshot].join(' '),
    x.commercialSnapshot?.supplierArticles?.[l.variantId]??'',String(l.orderedQty),String(l.unitCost)]);
  }
  add('h3','Merchandise total · PKR '+x.merchandiseTotal);
  win.print();
 }
 const evidence=<div style={grid}>
    <label>
     Business reason
     <input style={control}
      value={reason}
      onChange={e=>setReason(e.target.value)}/>
    </label>

    <label>
     Supporting document reference
     <input style={control}
      value={documentReference}
      onChange={e=>setDocumentReference(e.target.value)}/>
    </label>
 </div>;
 const feedback=<>
  {error&&<div role="alert" style={{
   ...panel,color:'#b91c1c'
  }}>{error}</div>}

  {notice&&<div role="status" style={{
   ...panel,color:'#15803d'
  }}>{notice}</div>}

  {Object.keys(detailErrors).length>0&&<div role="alert" style={{...panel,color:'#b45309'}}>Unavailable connected records (not empty or zero): {Object.entries(detailErrors).map(([name,detail])=>name+': '+detail).join(' | ')}. Refresh to retry.</div>}
  {busy&&<p>Processing...</p>}
 </>;
 return <section style={{marginTop:20}}>

  <div style={panel}>
   <div style={grid}>
    <label>
     Purchase order
     <select
      style={control}
      value={selected}
      disabled={busy}
      onChange={e=>openOrder(e.target.value,tab)}
     >
      <option value="">Select purchase order</option>
      {orders.map(row=>
       <option key={row.id} value={row.id}>
        {row.reference??row.code??row.id}
        {' - '}{row.supplier?.name}
        {' - '}{row.procurementExecution?.status}
       </option>
      )}
     </select>
    </label>

   </div>
   {tab!=='Purchase orders'&&evidence}
   <div style={{
    display:'flex',
    gap:8,
    flexWrap:'wrap',
    marginTop:16
   }}>
    <WorkflowTabs
     label="Purchase execution stages"
     available={tabs}
     value={tab}
     onChange={next=>{setOrderOpen(false);setTab(next);}}
     disabled={busy}
     groups={[
      {label:'Orders',tabs:['Purchase orders']},
      {label:'Receiving & inspection',tabs:['Receiving','Quarantine','Barcodes']},
      {label:'Supplier invoices',tabs:['Invoices','Cost evidence']},
      {label:'Claims & returns',tabs:['Claims and returns']}
     ]}
    />

    <button style={button}
     disabled={busy}
     onClick={()=>void run(
      async()=>{},
      'Workspace refreshed'
     )}
    >Refresh</button>
   </div>
  </div>


  {(!orderOpen||!order)&&feedback}
  {tab!=='Purchase orders'&&tab!=='Barcodes'&&!selected&&<p>Select a purchase order above to see its records and available actions.</p>}
  <div tabIndex={-1} ref={taskTop} style={{scrollMarginTop:100}}>
   {order&&['Receiving','Invoices'].includes(tab)&&<div style={panel}>
    <strong>{tab} · {order.reference??order.code??order.id} · {order.supplier?.name}</strong>
    <p>{execution?.status} · {outstanding(order)} units awaiting posting. Check existing receipts and invoices before recording another.</p>
    <button type="button" style={button} disabled={busy} onClick={()=>setTab('Purchase orders')}>Back to order list</button>
   </div>}
  </div>
  <ExecutionForms
   evidence={evidence}
   key={selected+':'+tab}
   order={order}
   receipts={receipts}
   catalog={catalog}
   roles={roles}
   busy={busy}
   reason={reason}
   documentReference={documentReference}
   tab={tab}
   refresh={async()=>{
    await loadOrders();
    await loadDetails(selected);

    if(warehouse&&tab==='Barcodes'){
     setBarcodes(await request('barcode-jobs'));
    }
   }}
  />


  {tab==='Purchase orders'&&
   <div style={panel}>
    <h3>Controlled purchase orders</h3>
    <div style={{display:'flex',gap:16,flexWrap:'wrap',alignItems:'center'}}>
     <input aria-label="Search purchase orders" placeholder="Supplier, article or PO" style={{padding:10,minWidth:230}}
      value={search} onChange={e=>{setSearch(e.target.value);setOrderPage(0);}}/>
     <label><input type="checkbox" checked={pendingOnly} onChange={e=>{setPendingOnly(e.target.checked);setOrderPage(0);}}/> Awaiting posting ({orders.filter(o=>outstanding(o)>0).length})</label>
    </div>

    <Table
     headers={[
      'Reference','Supplier','Status',
      'Order value','Units awaiting posting','Action'
     ]}
     rows={filtered.slice(page*15,(page+1)*15).map(row=>[
      row.reference??row.code??row.id,
      row.supplier?.name,
      row.procurementExecution?.status,
      money(row.procurementExecution?.merchandiseTotal),String(outstanding(row)),
      <div key={row.id} style={{display:'flex',flexWrap:'wrap',gap:6}}>
       <button type="button" style={button} disabled={busy} onClick={()=>openOrder(row.id,'Purchase orders')}>Open</button>
       {warehouse&&outstanding(row)>0&&<button type="button" style={button} disabled={busy}
        onClick={()=>openOrder(row.id,'Receiving')}>Receiving</button>}
       {(commercial||finance)&&['ISSUED','PARTIALLY_RECEIVED','RECEIVED'].includes(row.procurementExecution?.status)&&
        <button type="button" style={button} disabled={busy} onClick={()=>openOrder(row.id,'Invoices')}>Invoices</button>}
      </div>
     ])}
    />


    {!busy&&!filtered.length&&<p role="status">No matching orders in this list.</p>}
    <RegisterPages page={page} count={filtered.length} size={15} onPage={setOrderPage}/>
    {orderOpen&&order&&<RecordWorkspace title={String(order.reference??order.code??order.id)}
     subtitle={[order.supplier?.name,execution?.status].filter(Boolean).join(' · ')}
     busy={busy} onBack={()=>setOrderOpen(false)} feedback={feedback}
     sections={['Order','Connected history']} current={view} onSelect={setView}>
     <div style={panel}>
      <p>{execution?.commercialSnapshot?.purchaseMethod==='NEGOTIATED_V1'?'Negotiated prices':execution?.contractId?'Rate contract':'Purchase order'} · PKR {execution?.merchandiseTotal}</p>
      {execution&&<p>Agreed terms · {paymentLabel(execution)}. See settlements for actual payments.</p>}
      {execution&&<button type="button" style={button} onClick={()=>printPurchase(order)}>Print purchase order</button>}
      {view==='Connected history'?<>
      <p>Requisition: {order.procurementRequisition?.reference??'Not linked'} · Order: {order.reference} · Status: {execution?.status??'Unavailable'}</p>
      <p>Ordered units: {(order.lines??[]).reduce((n:number,l:any)=>n+Number(l.orderedQty||0),0)} · Received units: {(order.lines??[]).reduce((n:number,l:any)=>n+Number(l.receivedQty||0),0)} · Not yet received: {(order.lines??[]).reduce((n:number,l:any)=>n+Math.max(0,Number(l.orderedQty||0)-Number(l.receivedQty||0)),0)}</p>
      {detailOrderId===order.id?<>
       <h4>Goods receipt evidence ({detailErrors['Receipts']?'Unavailable':receipts.length})</h4>
       <Table headers={['Reference','Status','Created']} rows={receipts.map(r=>[r.receiptNumber??r.id,r.status,new Date(r.createdAt).toLocaleDateString('en-PK')])}/>
       <h4>Supplier claims ({detailErrors['Claims']?'Unavailable':claims.length})</h4>
       <Table headers={['Reference','Status']} rows={claims.map(c=>[c.claimNumber??c.id,c.status])}/>
       {(commercial||finance)&&<>
        <h4>Supplier invoices ({detailErrors['Invoices']?'Unavailable':invoices.length})</h4>
        <Table headers={['Invoice','Status','Registered amount']} rows={invoices.map(i=>[i.invoiceNumber,i.status,money(i.invoiceTotal)])}/>
        <p>Invoice registration is not proof of approved payable or settlement.</p>
        <a href="/admin/commercial-settlements">Supplier settlement and accounting evidence</a>
       </>}
       <p>Cost evidence: {costs?'Loaded in Cost evidence task':'Unavailable'}. Individual receipt, claim and invoice registers are limited to the most recent 500 records.</p>
      </>:<p>Connected records are loading or unavailable. Refresh to retry.</p>}
      </>:<>
       {evidence}
     <div style={{
      display:'flex',gap:8,marginTop:16
     }}>

      {execution?.status==='PREPARED'&&execution?.commercialSnapshot?.purchaseMethod==='NEGOTIATED_V1'&&
       Number(execution.advancePercentage)>0&&!roles.includes('SUPER_ADMIN')
       ?<p>Waiting for owner approval of advance terms.</p>
       :manager&&execution?.status==='PREPARED'&&
       <button style={button} disabled={busy}
        onClick={()=>action(
         'orders/'+selected+'/approve',
         {expectedVersion:execution.version},
         'Approve purchase order'
        )}
       >Approve order</button>
      }

      {commercial&&execution?.status==='APPROVED'&&
       <button style={button} disabled={busy}
        onClick={()=>action(
         'orders/'+selected+'/issue',
         {expectedVersion:execution.version},
         'Issue purchase order'
        )}
       >Issue order</button>
      }

      {manager&&['PREPARED','APPROVED']
       .includes(execution?.status)&&
       <button style={{
        ...button,background:'#b91c1c'
       }} disabled={busy}
        onClick={()=>action(
         'orders/'+selected+'/cancel',
         {expectedVersion:execution.version},
         'Cancel purchase order'
        )}
       >Cancel order</button>
      }

     </div>
     <CartonOrderDocument order={order}/>
     <Table
      headers={['SKU','Ordered','Received','Unit cost']}
      rows={(order.lines??[]).map((line:any)=>[
       line.procurementTerms?.skuSnapshot??line.variantId,
       line.orderedQty,
       line.receivedQty,
       money(line.procurementTerms?.unitCostSnapshot)
      ])}
     />
      </>}
     </div>
    </RecordWorkspace>}
   </div>
  }

  {tab==='Receiving'&&
   <div style={panel}>
    <h3>Goods receipts and quality control</h3>

    <Table
     headers={[
      'Receipt','Status','Delivered',
      'Accepted','Rejected','Quarantined'
     ]}
     rows={receiptLines.map(line=>[
      line.receiptNumber,
      line.parentStatus,
      line.deliveredQty,
      line.acceptedQty,
      line.rejectedQty,
      line.quarantinedQty
     ])}
    />

    <Table
     headers={['Receipt','Status','Actions']}
     rows={receipts.map(row=>[
      row.receiptNumber,
      row.status,
      <div key={row.id} style={{
       display:'flex',gap:8
      }}>
       {warehouse&&row.status==='QC_COMPLETE'&&
        <button style={button} disabled={busy}
         onClick={()=>action(
          'receipts/'+row.id+'/post',
          {expectedVersion:row.version},
          'Post goods receipt'
         )}
        >Post receipt</button>
       }

       {warehouse&&[
        'DRAFT','QC_PENDING','QC_COMPLETE'
       ].includes(row.status)&&
        <button style={{
         ...button,background:'#b91c1c'
        }} disabled={busy}
         onClick={()=>action(
          'receipts/'+row.id+'/cancel',
          {expectedVersion:row.version},
          'Cancel goods receipt'
         )}
        >Cancel receipt</button>
       }
      </div>
     ])}
    />
   </div>
  }

  {tab==='Quarantine'&&
   <div style={panel}>
    <h3>Quarantine disposition</h3>

    <div style={grid}>
     <label>
      Posted receipt
      <select style={control}
       value={receiptId}
       disabled={busy}
       onChange={e=>{
        const id=e.target.value;
        setReceiptId(id);
        setReceiptLine('');
        setDispositions(null);

        if(id){
         void run(async()=>{
          setDispositions(await request(
           'receipts/'+id+'/dispositions'
          ));
         },'Disposition history loaded',false);
        }
       }}
      >
       <option value="">Select receipt</option>
       {receipts.filter(r=>r.status==='POSTED')
        .map(row=>
         <option key={row.id} value={row.id}>
          {row.receiptNumber}
         </option>
        )}
      </select>
     </label>

     <label>
      Receipt line
      <select style={control}
       value={receiptLine}
       onChange={e=>setReceiptLine(e.target.value)}
      >
       <option value="">Select receipt line</option>
       {receiptLines.filter(
        line=>line.parentReceiptId===receiptId
       ).map(line=>
        <option key={line.id} value={line.id}>
         {line.orderLine?.variantId??line.id}
         {' / Quarantined: '}{line.quarantinedQty}
        </option>
       )}
      </select>
     </label>

     <label>
      Quantity
      <input type="number" min={1}
       style={control}
       value={quantity}
       onChange={e=>setQuantity(e.target.value)}/>
     </label>
    </div>

    {dispositions&&<Table
     headers={[
      'Receipt line','Original quarantine',
      'Released','Returned','Remaining'
     ]}
     rows={dispositions.lines.map((line:any)=>[
      line.receiptLineId,
      line.originalQuarantine,
      line.acceptedAfterInspection,
      line.returnedToSupplier,
      line.remainingQuarantine
     ])}
    />}

    <div style={{
     display:'flex',gap:8,marginTop:16
    }}>
     {manager&&
      <button style={button}
       disabled={busy||!receiptLine}
       onClick={()=>action(
        'receipt-lines/'+receiptLine+'/disposition',
        {
         type:'ACCEPT_QUARANTINE',
         quantity:Number(quantity),
         documentReference
        },
        'Accept quarantined stock'
       )}
      >Accept quarantine</button>
     }

     {(commercial||warehouse)&&
      <button style={button}
       disabled={busy||!receiptLine}
       onClick={()=>action(
        'orders/'+selected+'/claims',
        {
         type:'PURCHASE_RETURN',
         lines:[{
          receiptLineId:receiptLine,
          quantity:Number(quantity)
         }]
        },
        'Create supplier return claim'
       )}
      >Request supplier return</button>
     }
    </div>
   </div>
  }

  {tab==='Invoices'&&
   <div style={panel}>
    <h3>Supplier invoice matching</h3>

    <Table
     headers={[
      'Invoice','Date','Total','Status','Actions'
     ]}
     rows={invoices.map(row=>[
      row.invoiceNumber,
      new Date(row.invoiceDate).toLocaleDateString(),
      money(row.invoiceTotal),
      row.status,
      finance&&['MATCH_PENDING','EXCEPTION']
       .includes(row.status)
       ?<button key={row.id}
         style={button} disabled={busy}
         onClick={()=>action(
          'invoices/'+row.id+'/match',
          {expectedVersion:row.version},
          'Match supplier invoice'
         )}
        >Match invoice</button>
       :'-'
     ])}
    />

    <p style={{color:'#64748b'}}>
     Invoice matching does not authorize payment.
    </p>
   </div>
  }

  {tab==='Claims and returns'&&
   <div style={panel}>
    <h3>Supplier claims and physical returns</h3>

    <Table
     headers={[
      'Claim','Type','Value','Status','Actions'
     ]}
     rows={claims.map(row=>[
      row.claimNumber,
      row.type,
      money(row.claimedAmount),
      row.status,
      <div key={row.id} style={{
       display:'flex',
       flexWrap:'wrap',
       gap:8
      }}>

       {manager&&row.status==='OPEN'&&<>
        <button style={button} disabled={busy}
         onClick={()=>action(
          'claims/'+row.id+'/decision',
          {
           expectedVersion:row.version,
           decision:'APPROVE'
          },
          'Approve supplier claim'
         )}
        >Approve</button>

        <button style={{
         ...button,background:'#b91c1c'
        }} disabled={busy}
         onClick={()=>action(
          'claims/'+row.id+'/decision',
          {
           expectedVersion:row.version,
           decision:'REJECT'
          },
          'Reject supplier claim'
         )}
        >Reject</button>
       </>}

       {warehouse&&
        row.type==='PURCHASE_RETURN'&&
        row.status==='APPROVED'&&
        <button style={button} disabled={busy}
         onClick={()=>action(
          'claims/'+row.id+'/execute-return',
          {
           expectedVersion:row.version,
           documentReference
          },
          'Confirm physical supplier return'
         )}
        >Execute physical return</button>
       }

       {manager&&(
        row.type==='PURCHASE_RETURN'
         ?row.status==='RETURNED'
         :row.status==='APPROVED'
       )&&
        <button style={button} disabled={busy}
         onClick={()=>action(
          'claims/'+row.id+'/acknowledge',
          {
           expectedVersion:row.version,
           supplierReference:documentReference
          },
          'Record supplier acknowledgement'
         )}
        >Acknowledge</button>
       }

      </div>
     ])}
    />
   </div>
  }

  {tab==='Cost evidence'&&
   <div style={panel}>
    <h3>Posted procurement cost evidence</h3>

    {costs?<>

     <div style={grid}>
      {[
       ['Acquisition',costs.acquisitionTotal],
       ['Landed costs',costs.landedTotal],
       ['Returned acquisition',costs.returnedAcquisition],
       ['Returned landed costs',costs.returnedLanded],
       ['Net procurement value',costs.netProcurementValue]
      ].map(([label,value])=>
       <div key={label} style={{
        ...panel,background:'#f8fafc'
       }}>
        <div>{label}</div>
        <strong style={{
         fontSize:22,color:'#172b3a'
        }}>PKR {money(value)}</strong>
       </div>
      )}
     </div>

     <Table
      headers={[
       'Receipt','Variant','Net units',
       'Acquisition cost','Landed allocation',
       'Net value','Effective unit cost'
      ]}
      rows={costs.rows.map((row:any)=>[
       row.receiptNumber,
       row.variantId,
       row.netReceivedQuantity,
       money(row.acquisitionUnitCost),
       money(row.allocatedLandedCost),
       money(row.netProcurementValue),
       row.effectiveReceiptUnitCost??'-'
      ])}
     />

     <p style={{color:'#64748b'}}>{costs.note}</p>

    </>:<p>Select a purchase order.</p>}
   </div>
  }

  {tab==='Barcodes'&&
   <div style={panel}>
    <h3>Barcode label jobs</h3>

    <Table
     headers={[
      'SKU','Barcode','Quantity','Status','Action'
     ]}
     rows={barcodes.map(row=>[
      row.skuSnapshot,
      row.barcodeSnapshot,
      row.labelQuantity,
      row.status,
      warehouse
       ?<div key={row.id} style={{
         display:'flex',
         flexWrap:'wrap',
         gap:8
        }}>
         {row.status!=='CANCELLED'&&
          <BarcodePrinting
           job={row}
           disabled={busy}
          />
         }
         {['PENDING','PRINTED'].includes(row.status)&&
          <button style={button} disabled={busy}
           onClick={()=>{
            const input=window.prompt(
             'Enter the number of labels physically printed',
             String(Math.min(Number(row.labelQuantity),500))
            );

            if(input===null)return;

            const quantity=Number(input);

            if(
             !Number.isSafeInteger(quantity)||
             quantity<1||
             quantity>Math.min(Number(row.labelQuantity),500)
            ){
             window.alert('Invalid printed quantity');
             return;
            }

            let reason='';

            if(row.status==='PRINTED'){
             const value=window.prompt(
              'Reason for replacement or reprinted labels'
             );

             if(value===null)return;

             reason=value.trim();

             if(reason.length<5||reason.length>500){
              window.alert('Enter a reason of 5-500 characters');
              return;
             }
            }

            void action(
             'barcode-jobs/'+row.id+'/print-batches',
             {
              expectedVersion:row.version,
              quantity,
              reason
             },
             'Confirm this quantity was physically printed'
            );
           }}
          >
           {row.status==='PRINTED'
            ?'Record reprint'
            :'Record printed batch'}
          </button>
         }
         {row.status==='PENDING'&&
          <button style={button} disabled={busy}
           onClick={()=>action(
            'barcode-jobs/'+row.id+'/printed',
            {expectedVersion:row.version},
            'Complete job using previously confirmed physical print batches'
           )}
          >Confirm printed</button>
         }
        </div>
       :'-'
     ])}
    />
   </div>
  }

 </section>;
}
