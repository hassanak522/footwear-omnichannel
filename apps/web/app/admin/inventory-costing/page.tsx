'use client';

import React,{useEffect,useState} from 'react';

const navy='#172b3a';
const teal='#0f766e';

const panel:React.CSSProperties={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:10,
 padding:20,
 marginBottom:16
};

const input:React.CSSProperties={
 width:'100%',
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:6,
 boxSizing:'border-box',
 background:'#fff',
 color:'#1e293b'
};

const button:React.CSSProperties={
 background:teal,
 color:'#fff',
 border:0,
 padding:'10px 16px',
 borderRadius:6,
 fontWeight:600,
 cursor:'pointer'
};

const secondary:React.CSSProperties={
 ...button,
 background:'#e2e8f0',
 color:navy
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",
 gap:14
};

async function api(path:string,body?:unknown){

 const response=await fetch(
  '/api/v1/inventory-costing/'+path,
  {
   credentials:'same-origin',
   cache:'no-store',
   ...(body!==undefined?{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)
   }:{})
  }
 );

 const data=await response.json();

 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||'Costing request failed'
  );
 }

 return data;
}

function money(value:unknown){

 if(value===null||value===undefined){
  return 'Unavailable';
 }

 const amount=Number(value);

 if(!Number.isFinite(amount)){
  return 'Unavailable';
 }

 return new Intl.NumberFormat('en-PK',{
  style:'currency',
  currency:'PKR',
  minimumFractionDigits:2,
  maximumFractionDigits:2
 }).format(amount);
}

function Field({
 label,children
}:{
 label:string;
 children:React.ReactNode;
}){
 return <label style={{
  display:'grid',gap:6,fontSize:13,fontWeight:600
 }}>
  <span>{label}</span>
  {children}
 </label>;
}

function Metric({
 label,value,detail
}:{
 label:string;
 value:React.ReactNode;
 detail?:string;
}){
 return <div style={{
  border:'1px solid #e2e8f0',
  padding:16,borderRadius:8,
  background:'#fff'
 }}>
  <div style={{fontSize:13,color:'#64748b'}}>
   {label}
  </div>
  <div style={{
   fontSize:23,fontWeight:700,
   color:navy,marginTop:8
  }}>
   {value}
  </div>
  {detail&&<div style={{
   fontSize:12,color:'#64748b',marginTop:6
  }}>
   {detail}
  </div>}
 </div>;
}

function Table({
 rows,columns
}:{
 rows:any[];
 columns:{key:string;label:string}[];
}){
 return <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>
  <table data-wf-u2-table="true" style={{
   width:'100%',
   borderCollapse:'collapse',
   fontSize:13
  }}>
   <thead>
    <tr style={{background:'#f1f5f9'}}>
     {columns.map(column=>
      <th key={column.key} style={{
       padding:12,textAlign:'left'
      }}>
       {column.label}
      </th>
     )}
    </tr>
   </thead>
   <tbody>
    {rows.map((row,index)=>
     <tr key={row.id??row.costEventId??index}>
      {columns.map(column=>
       <td key={column.key} style={{
        padding:12,
        borderBottom:'1px solid #e2e8f0',
        verticalAlign:'top',
        maxWidth:320,
        overflowWrap:'anywhere'
       }}>
        {row[column.key]===null||
         row[column.key]===undefined
          ?'—'
          :typeof row[column.key]==='object'
           ?JSON.stringify(row[column.key])
           :String(row[column.key])}
       </td>
      )}
     </tr>
    )}
   </tbody>
  </table>
  {!rows.length&&<p style={{color:'#64748b'}}>
   No records available for this location.
  </p>}
 </div>;
}

const reports=[
 {
  id:'reconciliation',
  label:'Stock reconciliation'
 },
 {
  id:'ledger',
  label:'Cost ledger'
 },
 {
  id:'procurement-capitalization',
  label:'Procurement capitalization'
 },
 {
  id:'retail-cost-evidence',
  label:'Retail cost evidence'
 },
 {
  id:'wholesale-profitability',
  label:'Wholesale profitability'
 },
 {
  id:'customer-return-costs',
  label:'Customer return costs'
 },
 {
  id:'location-supplier-return-variance',
  label:'Supplier return variance'
 },
 {
  id:'transit-settlements',
  label:'Transit settlements'
 },
 {
  id:'transit-losses',
  label:'Transit losses'
 }
];

const blank={
 variantId:'',
 purpose:'OPENING',
 quantity:'',
 totalValue:'',
 reason:'',
 documentReference:''
};


function OwnerCredentials({password,reason,setPassword,setReason}:{
 password:string;reason:string;setPassword:(v:string)=>void;setReason:(v:string)=>void
}){
 return <div style={{display:'grid',gap:8,margin:'12px 0'}}>
  <strong>Sole-owner authorization</strong>
  <label>Decision reason (10-500 characters)
   <input style={input} value={reason} maxLength={500} onChange={e=>setReason(e.target.value)}/>
  </label>
  <label>Re-enter your administrator password
   <input style={input} type="password" autoComplete="current-password"
    value={password} onChange={e=>setPassword(e.target.value)}/>
  </label>
 </div>;
}

function OpeningBatch({after}:{after:()=>Promise<void>}){
 const [preview,setPreview]=useState<any>(null);
 const [working,setWorking]=useState(false);
 const [notice,setNotice]=useState('');
 const [reason,setReason]=useState('');
 const [password,setPassword]=useState('');
 const [reviewed,setReviewed]=useState(false);
 async function run(save:boolean){
  if(working)return;
  const renew=Boolean(preview?.collisions);
  if(save&&(!reviewed||!preview||!window.confirm(renew?'Reject and replace '+preview.collisions+' timestamp-conflicted requests at the same quantities and values? New requests will remain pending.':'Approve '+preview.rows.length+' opening valuations for PKR '+preview.total+' across all listed locations?')))return;
  setWorking(true);setNotice('');setPreview(null);setReviewed(false);setPassword('');setReason('');
  try{
   const result=await api('opening-batch',save?{action:renew?'REPLACE':'APPROVE',digest:preview.digest,reviewed,
    ownerReason:reason,ownerPassword:password,ownerConfirmation:'AUTHORIZE AS OWNER'}:{action:'PREVIEW'});
   if(save){
    if(renew){setNotice(result.replaced+' requests replaced. Preview again to review the new pending requests.');return}
    setNotice(result.approved+' opening valuations approved. Costing remains inactive.');
    try{await after()}catch{setNotice('Approval saved. Reload global cutover readiness.')}
   }else setPreview(result);
  }catch(e){setNotice((e instanceof Error?e.message:'Request failed.')+(save?' Reload readiness before retrying.':''))}
  finally{setWorking(false)}
 }
 return <details style={{...panel,marginTop:16}}>
  <summary style={{cursor:'pointer',fontWeight:600}}>Bulk opening approval · all locations</summary>
  <p>Review all outstanding opening valuations requested by the sole owner. Approval does not activate costing or post journals.</p>
  <button type="button" style={secondary} disabled={working} onClick={()=>run(false)}>{working?'Working…':'Preview pending valuations'}</button>
  {notice&&<p role="status">{notice}</p>}
  {preview&&<>
   <p><strong>{preview.rows.length} requests · {preview.units} units · PKR {preview.total}</strong></p>
   {preview.collisions>0&&<p role="alert">{preview.collisions} requests were recorded at or before their matching stock movements in the same verified opening import transaction. Replacement rejects the marked requests and creates new pending requests with identical quantities and values. Stock is unchanged. Approval is a separate step.</p>}
   <div style={{maxHeight:340,overflow:'auto'}}><table style={{width:'100%',textAlign:'left'}}>
    <thead><tr><th>Location</th><th>SKU</th><th>Qty</th><th>Total PKR</th><th>Evidence</th></tr></thead>
    <tbody>{preview.rows.map((r:any)=><tr key={r.id}><td>{r.location}{r.collision?' · Replace':''}</td><td>{r.sku}</td><td>{r.quantity}</td><td>{r.value}</td>
     <td><details><summary>Reference</summary>{r.documentReference} · {r.reason}</details></td></tr>)}</tbody>
   </table></div>
   <label><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/> I verified every location, quantity, value and reference.</label>
   <OwnerCredentials password={password} reason={reason} setPassword={setPassword} setReason={setReason}/>
   <button type="button" style={button} disabled={working||!reviewed||!password||reason.trim().length<10}
    onClick={()=>run(true)}>{preview.collisions?'Reject and replace '+preview.collisions+' requests':'Approve '+preview.rows.length+' opening valuations as owner'}</button>
  </>}
 </details>
}

function CutoverWorkspace(){

 const [ownerPassword,setOwnerPassword]=useState('');
 const [ownerReason,setOwnerReason]=useState('');
 const [readiness,setReadiness]=useState<any>(null);
 const [requests,setRequests]=useState<any[]>([]);
 const [reason,setReason]=useState('');
 const [documentReference,setDocumentReference]=useState('');
 const [requestId,setRequestId]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');

 async function refresh(){

  const [r,a]=await Promise.all([
   api('cutover-readiness'),
   api('activation-requests')
  ]);

  setReadiness(r);
  setRequests(a);

 }

 async function execute(work:()=>Promise<void>){

  setBusy(true);
  setError('');

  try{
   await work();
  }catch(e){
   setError(
    e instanceof Error?e.message:String(e)
   );
  }finally{
   setOwnerPassword('');
   setOwnerReason('');
   setBusy(false);
  }

 }

 async function submit(){

  if(
   reason.trim().length<10||
   documentReference.trim().length<3
  ){
   setError(
    'Activation reason and document reference are required.'
   );
   return;
  }

  const key=requestId||crypto.randomUUID();

  setRequestId(key);

  await execute(async()=>{

   await api('activation-requests',{
    requestId:key,
    reason,
    documentReference
   });

   setReason('');
   setDocumentReference('');
   setRequestId('');

   await refresh();

  });

 }


 async function activate(id:string){
  const direct=requests.some(r=>r.id===id&&r.ownerDirectAvailable);
  const owner=direct?{ownerPassword,ownerReason,ownerConfirmation:'AUTHORIZE AS OWNER'}:{};

  const confirmation=window.prompt(
   'This operation permanently enables authoritative inventory costing. Type ACTIVATE INVENTORY COSTING to continue.'
  );

  if(confirmation!=='ACTIVATE INVENTORY COSTING'){
   return;
  }

  if(!window.confirm(
   'Confirm that POS, warehouse, transfer and inventory operations are paused.'
  )){
   return;
  }

  if(!window.confirm(
   'Confirm that a current recoverable database backup has been verified.'
  )){
   return;
  }

  await execute(async()=>{

   await api(
    'activation-requests/'+id+'/activate',
    {
     confirmation,
     operationsPaused:true,
      backupVerified:true,...owner
    }
   );

   await refresh();

  });

 }

 async function reject(id:string){
  const direct=requests.some(r=>r.id===id&&r.ownerDirectAvailable);
  const owner=direct?{ownerPassword,ownerReason,ownerConfirmation:'AUTHORIZE AS OWNER'}:{};

  if(!window.confirm(
   'Reject this activation request?'
  )){
   return;
  }

  await execute(async()=>{

   await api(
    'activation-requests/'+id+'/reject',
    owner
   );

   await refresh();

  });

 }

 return <section data-wf-u2-panel="true" style={panel}>

  <h2>Controlled costing cutover</h2>

  <p>
   Global activation readiness and independent
   authorization. Restricted to headquarters administrators.
  </p>

  <button
   style={secondary}
   disabled={busy}
   onClick={()=>execute(refresh)}
  >
   Load global cutover readiness
  </button>
  <OpeningBatch after={refresh}/>

  {error&&<p role="alert" style={{color:'#b91c1c'}}>
   {error}
  </p>}

  {readiness&&<>

   <div style={{...grid,marginTop:16}}>

    <Metric
     label="Positive stock balances"
     value={readiness.opening?.positiveStockRows}
    />

    <Metric
     label="Ready opening valuations"
     value={readiness.opening?.readyRows}
    />

    <Metric
     label="Missing or stale valuations"
     value={readiness.opening?.missingOrStaleRows}
    />

    <Metric
     label="Ambiguous approvals"
     value={readiness.opening?.ambiguousRows}
    />

    <Metric
     label="Outstanding transfers"
     value={readiness.transit?.outstandingTransferLines}
    />

    <Metric
     label="Offline obligations"
     value={readiness.offline?.unreconciledAuthorizations}
    />

    <Metric
     label="Offline reserved balances"
     value={readiness.reservations?.offlineReservedRows}
    />

   </div>

   <p style={{
    fontWeight:700,
    color:readiness.evidenceReady?'#15803d':'#b45309'
   }}>
    {readiness.evidenceReady
     ?'Opening evidence ready'
     :'Opening evidence incomplete'}
   </p>

   <p style={{
    color:readiness.enabled?'#15803d':'#b45309'
   }}>
    {readiness.enabled
     ?'Authoritative inventory costing is active.'
     :readiness.productionActivationBlocked
      ?'Production activation is locked by deployment policy.'
      :readiness.activationAvailable
       ?'Opening evidence is ready for independent activation approval.'
       :'Activation prerequisites are incomplete.'}
   </p>

   {!readiness.enabled&&
    !requests.some(r=>r.status==='PENDING')&&<>

    <div style={{...grid,marginTop:16}}>

     <Field label="Activation reason">
      <textarea
       style={input}
       maxLength={500}
       value={reason}
       disabled={busy}
       onChange={e=>setReason(e.target.value)}
      />
     </Field>

     <Field label="Supporting document reference">
      <input
       style={input}
       maxLength={200}
       value={documentReference}
       disabled={busy}
       onChange={e=>setDocumentReference(e.target.value)}
      />
     </Field>

    </div>

    <button
     style={{...button,marginTop:16}}
     disabled={busy}
     onClick={submit}
    >
     Request controlled activation
    </button>

   </>}

    <h3>Activation authorization register</h3>
    {requests.some(r=>r.ownerDirectAvailable)&&<OwnerCredentials password={ownerPassword} reason={ownerReason}
     setPassword={setOwnerPassword} setReason={setOwnerReason}/>}

   {requests.map(r=>
    <article
     key={r.id}
     style={{
      border:'1px solid #e2e8f0',
      borderRadius:8,
      padding:16,
      marginBottom:12,
      overflowWrap:'anywhere'
     }}
    >

     <strong>{r.status}</strong>

     <p>{r.reason}</p>

     <p>Document: {r.documentReference}</p>

     <p>Requested by: {r.requestedBy}</p>

     <p>Decision by: {r.approvedBy??'Pending'}</p>

     {r.status==='PENDING'&&
      readiness.activationAvailable&&
      <button
       style={{...button,marginRight:8}}
       disabled={busy}
        onClick={()=>activate(r.id)}
      >
        {r.ownerDirectAvailable?'Authorize as owner and activate':'Independently approve and activate'}
      </button>
     }

     {r.status==='ACTIVATED'&&<>
      <p>Activated at: {String(r.activatedAt??'')}</p>
      <p>Opening balances: {r.openingRows}</p>
      <p>Opening quantity: {r.openingQuantity}</p>
      <p>Opening inventory value: PKR {r.openingValue}</p>
     </>}

     {r.status==='PENDING'&&
      <button
       style={{...button,background:'#b91c1c'}}
       disabled={busy}
       onClick={()=>reject(r.id)}
      >
       Reject activation request
      </button>
     }

    </article>
   )}

   {!requests.length&&
    <p>No activation requests recorded.</p>
   }

  </>}

 </section>;

}

export default function InventoryCostingPage(){

 const [ownerPassword,setOwnerPassword]=useState('');
 const [ownerReason,setOwnerReason]=useState('');
 const [locations,setLocations]=useState<any[]>([]);
 const [locationId,setLocationId]=useState('');

 const [variants,setVariants]=useState<any[]>([]);
 const [dashboard,setDashboard]=useState<any>(null);
 const [authorizations,setAuthorizations]=useState<any[]>([]);
 const [rows,setRows]=useState<any[]>([]);

 const [tab,setTab]=useState('Overview');
 const [report,setReport]=useState('reconciliation');

 const [form,setForm]=useState({...blank});
 const [requestId,setRequestId]=useState('');

 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 function field(key:keyof typeof blank,value:string){
  setForm(previous=>({...previous,[key]:value}));
 }

 async function run(
  work:()=>Promise<void>,
  success=''
 ){
  setBusy(true);
  setError('');
  setNotice('');

  try{
   await work();
   setNotice(success);
  }catch(e){
   setError(
    e instanceof Error?e.message:String(e)
   );
  }finally{
   setBusy(false);
  }
 }

 async function refresh(id:string){

  const query='?locationId='+encodeURIComponent(id);

  const [d,v,a]=await Promise.all([
   api('valuation-dashboard'+query),
   api('variants'+query),
   api('location-authorizations'+query)
  ]);

  setDashboard(d);
  setVariants(v);
  setAuthorizations(a);
 }

 useEffect(()=>{
  setRequestId(crypto.randomUUID());

  run(async()=>{
   setLocations(await api('locations'));
  });
 },[]);

 async function changeLocation(id:string){

  setLocationId(id);
  setDashboard(null);
  setRows([]);
  setVariants([]);
  setAuthorizations([]);
  setForm({...blank});
  setRequestId(crypto.randomUUID());

  if(id){
   await run(()=>refresh(id));
  }
 }

 async function submit(){

  if(!locationId||!form.variantId){
   setError('Select an inventory location and SKU.');
   return;
  }

  const quantity=Number(form.quantity);

  if(!Number.isSafeInteger(quantity)||quantity<=0){
   setError('Enter a positive whole-number quantity.');
   return;
  }

  if(!/^\d{1,18}(\.\d{1,6})?$/.test(form.totalValue)){
   setError('Enter a valid non-negative total value.');
   return;
  }

  if(form.reason.trim().length<10||
     form.documentReference.trim().length<3){
   setError('Reason and supporting document reference are required.');
   return;
  }

  await run(async()=>{

   await api('authorizations',{
    ...form,
    quantity,
    locationId,
    requestId
   });

   setForm({...blank});
   setRequestId(crypto.randomUUID());

   await refresh(locationId);

  },'Valuation authorization submitted.');
 }

 async function decide(
  id:string,
  decision:'APPROVED'|'REJECTED'
 ){

  if(!window.confirm(
   decision==='APPROVED'
    ?'Approve this valuation evidence?'
    :'Reject this valuation request?'
  )){
   return;
  }

  const direct=authorizations.some(a=>a.id===id&&a.ownerDirectAvailable);
  const owner=direct?{ownerPassword,ownerReason,ownerConfirmation:'AUTHORIZE AS OWNER'}:{};
  setOwnerPassword('');
  setOwnerReason('');
  await run(async()=>{

   await api(
    'authorizations/'+id+'/decision',
    {decision,...owner}
   );

   await refresh(locationId);

  },'Authorization decision recorded.');
 }

 async function loadReport(){

  if(!locationId)return;

  await run(async()=>{

   const data=await api(
    report+'?locationId='+
    encodeURIComponent(locationId)
   );

   if(!Array.isArray(data)){
    throw new Error('Unexpected report response.');
   }

   setRows(data);

  });
 }

 function exportReport(){

  if(!rows.length)return;

  const keys=Array.from(
   new Set(rows.flatMap(row=>Object.keys(row)))
  );

  const escape=(value:unknown)=>{

   let text=value===null||value===undefined
    ?''
    :typeof value==='object'
     ?JSON.stringify(value)
     :String(value);

   if(/^(?:[\t\r\n]|\s*[=+\-@])/.test(text)&&!/^-\d+(\.\d+)?$/.test(text)){
    text="'"+text;
   }

   return '"'+text.replace(/"/g,'""')+'"';
  };

  const csv=[
   keys.map(escape).join(','),
   ...rows.map(row=>
    keys.map(key=>escape(row[key])).join(',')
   )
  ].join('\r\n');

  const url=URL.createObjectURL(
   new Blob(['\uFEFF'+csv],{
    type:'text/csv;charset=utf-8'
   })
  );

  const a=document.createElement('a');
  a.href=url;
  a.download='walkify-'+report+'.csv';
  a.click();

  setTimeout(()=>URL.revokeObjectURL(url),1000);
 }

 const selectedVariant=variants.find(
  variant=>variant.id===form.variantId
 );

 const columns=rows.length
  ?Object.keys(rows[0]).map(key=>({
    key,
    label:key.replace(/([A-Z])/g,' $1')
   }))
  :[];

 const available=dashboard?.enabled===true;

 return <main data-wf-u2-page="admin/inventory-costing" style={{
  background:'#f5f7fa',
  minHeight:'100vh',
  padding:24,
  color:'#1e293b',
  fontFamily:'Inter,Segoe UI,Arial,sans-serif'
 }}>

  <div data-wf-u2-container="true" style={{maxWidth:1600,margin:'auto'}}>

   <header data-wf-u2-heading="true" style={{
    background:navy,
    color:'#fff',
    padding:24,
    borderRadius:10,
    marginBottom:16
   }}>

    <a data-wf-u2-light-text="true" href="/admin" style={{color:'#cbd5e1'}}>
     Administration
    </a>

    <h1 data-wf-u2-title="true" style={{margin:'12px 0 6px'}}>
     Inventory Valuation & Costing
    </h1>

    <p data-wf-u2-light-text="true" style={{color:'#cbd5e1',margin:0}}>
     Walkify enterprise inventory cost control
    </p>

   </header>

   <section data-wf-u2-panel="true" style={panel}>

    <div style={grid}>

     <Field label="Inventory location">
      <select style={input}
       disabled={busy}
       value={locationId}
       onChange={e=>changeLocation(e.target.value)}>
       <option value="">Select location</option>
       {locations.map(location=>
        <option key={location.id}
         value={location.id}>
         {location.code} — {location.name}
        </option>
       )}
      </select>
     </Field>

     <div>
      <div style={{fontSize:13,fontWeight:600}}>
       Valuation method
      </div>
      <p>Per-location weighted average</p>
     </div>

     <div>
      <div style={{fontSize:13,fontWeight:600}}>
       Costing status
      </div>
      <p style={{
       color:available?'#15803d':'#b45309',
       fontWeight:700
      }}>
       {!dashboard?'Select a location':
        available?'ACTIVE':'NOT ACTIVATED'}
      </p>
     </div>

    </div>

    <button style={secondary}
     disabled={busy||!locationId}
     onClick={()=>run(()=>refresh(locationId))}>
     Refresh workspace
    </button>

   </section>

   {error&&<div role="alert" style={{
    ...panel,
    color:'#b91c1c',
    borderColor:'#fecaca'
   }}>{error}</div>}

   {notice&&<div role="status" style={{
    ...panel,color:'#15803d'
   }}>{notice}</div>}

   {busy&&<p>Processing request...</p>}

   {dashboard&&<>

    {!available&&<section style={{
     ...panel,
     borderColor:'#fcd34d',
     background:'#fffbeb'
    }}>
     <strong>Costing is not activated.</strong>
     <p>
      Opening valuation evidence may be prepared and
      independently approved. Recorded ledger values
      are not complete financial inventory valuations.
     </p>
     <p>
      Activation and opening posting are intentionally
      unavailable in this workspace.
     </p>
    </section>}

    <nav style={{
     display:'flex',gap:8,
     flexWrap:'wrap',marginBottom:16
    }}>
     {['Cutover','Overview','Valuation requests',
       'Approvals','Reports'].map(name=>
      <button data-wf-u2-tab="true" data-wf-u2-active={tab===name} aria-pressed={tab===name} key={name}
       style={tab===name?button:secondary}
       disabled={busy}
       onClick={()=>setTab(name)}>
       {name}
      </button>
     )}
    </nav>

    {tab==='Cutover'&&<CutoverWorkspace/>}

    {tab==='Overview'&&<>

     <section data-wf-u2-panel="true" style={panel}>

      <h2>Inventory valuation</h2>

      <div style={grid}>

       <Metric label="Physical quantity"
        value={dashboard.inventory?.physicalQuantity}/>

       <Metric label="Valued quantity"
        value={dashboard.inventory?.valuedQuantity}/>

       <Metric label="Recorded ledger value"
        value={money(
         dashboard.inventory?.recordedInventoryValue
        )}
        detail="Not a complete valuation before cutover"/>

       <Metric label="Unreconciled SKU balances"
        value={dashboard.inventory?.unreconciledRows}/>

       <Metric label="Outgoing transit value"
        value={money(
         dashboard.transit?.outgoingTransitValue
        )}/>

       <Metric label="Recognized transit losses"
        value={money(
         dashboard.transit?.recognizedTransitLoss
        )}/>

      </div>

     </section>

     <section data-wf-u2-panel="true" style={panel}>

      <h2>Cumulative recognized cost activity</h2>

      <div style={grid}>

       <Metric label="Retail sale COGS"
        value={money(
         dashboard.costs?.retailSaleCOGS
        )}/>

       <Metric label="Wholesale sale COGS"
        value={money(
         dashboard.costs?.wholesaleSaleCOGS
        )}/>

       <Metric label="Customer return restoration"
        value={money(
         dashboard.costs?.customerReturnRestoration
        )}/>

       <Metric label="Procurement capitalization"
        value={money(
         dashboard.costs?.procurementCapitalization
        )}/>

       <Metric label="Negative adjustment cost"
        value={money(
         dashboard.costs?.negativeAdjustmentCost
        )}/>

      </div>

     </section>

     <section data-wf-u2-panel="true" style={panel}>

      <h2>Costed wholesale invoices</h2>

      <div style={grid}>

       <Metric label="Recognized revenue"
        value={money(
         dashboard.wholesale?.recognizedRevenue
        )}/>

       <Metric label="Recognized COGS"
        value={money(
         dashboard.wholesale?.recognizedCOGS
        )}/>

       <Metric label="Recorded gross profit"
        value={money(
         dashboard.wholesale?.grossProfit
        )}/>

      </div>

      <p style={{fontSize:13,color:'#64748b'}}>
       These figures include only invoices with
       authoritative costing evidence. They are not
       complete historical profit or net operating profit.
      </p>

     </section>

    </>}

    {tab==='Valuation requests'&&
     <section data-wf-u2-panel="true" style={panel}>

      <h2>New valuation authorization</h2>

      <div style={grid}>

       <Field label="Purpose">
        <select style={input}
         disabled={busy}
         value={form.purpose}
         onChange={e=>field('purpose',e.target.value)}>
         <option value="OPENING">
          Opening inventory valuation
         </option>
         <option value="POSITIVE_ADJUSTMENT">
          Positive inventory adjustment
         </option>
        </select>
       </Field>

       <Field label="Product SKU">
        <select style={input}
         disabled={busy}
         value={form.variantId}
         onChange={e=>{

          const id=e.target.value;
          const variant=variants.find(v=>v.id===id);

          setForm(previous=>({
           ...previous,
           variantId:id,
           quantity:previous.purpose==='OPENING'
            ?String(variant?.onHand??'')
            :previous.quantity
          }));

         }}>
         <option value="">Select SKU</option>
         {variants.map(variant=>
          <option key={variant.id}
           value={variant.id}>
           {variant.sku} — {variant.title}
           {' / '}{variant.size}
           {' / '}{variant.color}
          </option>
         )}
        </select>
       </Field>

       <Field label="Current physical quantity">
        <input style={input}
         readOnly
         value={selectedVariant?.onHand??''}/>
       </Field>

       <Field label="Quantity being valued">
        <input style={input}
         disabled={busy}
         type="number"
         min="1"
         step="1"
         value={form.quantity}
         onChange={e=>field('quantity',e.target.value)}/>
       </Field>

       <Field label="Total inventory value (PKR)">
        <input style={input}
         disabled={busy}
         inputMode="decimal"
         value={form.totalValue}
         onChange={e=>field('totalValue',e.target.value)}/>
       </Field>

       <Field label="Supporting document reference">
        <input style={input}
         disabled={busy}
         maxLength={200}
         value={form.documentReference}
         onChange={e=>field(
          'documentReference',e.target.value
         )}/>
       </Field>

      </div>

      <div style={{margin:'16px 0'}}>
       <Field label="Valuation reason and evidence">
        <textarea style={input}
         disabled={busy}
         rows={4}
         maxLength={500}
         value={form.reason}
         onChange={e=>field('reason',e.target.value)}/>
       </Field>
      </div>

      <p style={{fontSize:13,color:'#64748b'}}>
       Submit independently supported acquisition
       and attributable landed-cost evidence.
       Approval does not post inventory value.
      </p>

      <button style={button}
       disabled={busy}
       onClick={submit}>
       Submit valuation request
      </button>

     </section>}

    {tab==='Approvals'&&
     <section data-wf-u2-panel="true" style={panel}>

      <h2>Valuation authorization register</h2>

      {authorizations.some(a=>a.ownerDirectAvailable)&&<OwnerCredentials password={ownerPassword} reason={ownerReason}
       setPassword={setOwnerPassword} setReason={setOwnerReason}/>}
      {authorizations.map(a=>

       <article key={a.id} style={{
        border:'1px solid #e2e8f0',
        padding:16,borderRadius:8,
        marginBottom:12
       }}>

        <div style={{
         display:'flex',
         justifyContent:'space-between',
         flexWrap:'wrap',gap:8
        }}>
         <strong>{a.purpose}</strong>
         <strong>{a.status}</strong>
        </div>

        <div style={grid}>

         <p>SKU: {
          variants.find(v=>v.id===a.variantId)?.sku
          ??a.variantId
         }</p>

         <p>Quantity: {a.quantity}</p>

         <p>Value: {money(a.totalValue)}</p>

         <p>Document: {a.documentReference}</p>

        </div>

        <p>{a.reason}</p>

        <p style={{
         fontSize:12,
         color:'#64748b',
         overflowWrap:'anywhere'
        }}>
         Requester: {a.requestedBy}
         <br/>
         Approver: {a.approvedBy??'Pending'}
         <br/>
         Authorization: {a.id}
        </p>

         {a.status==='PENDING'&&
          <div style={{
          display:'flex',gap:8,flexWrap:'wrap'
         }}>

          <button style={button}
           disabled={busy}
           onClick={()=>decide(a.id,'APPROVED')}>
            {a.ownerDirectAvailable?'Authorize as owner':'Approve'}
           </button>

          <button style={{
           ...button,background:'#b91c1c'
          }}
           disabled={busy}
           onClick={()=>decide(a.id,'REJECTED')}>
            {a.ownerDirectAvailable?'Reject as owner':'Reject'}
           </button>

         </div>}

        {a.status==='APPROVED'&&
         <button style={secondary}
          disabled={busy}
          onClick={()=>run(async()=>{
           await navigator.clipboard.writeText(a.id);
          },'Authorization ID copied.')}>
          Copy authorization ID
         </button>}

       </article>

      )}

      {!authorizations.length&&
       <p>No valuation authorizations available.</p>}

      <p style={{fontSize:13,color:'#64748b'}}>
       Approval permissions and independent approver
       requirements are enforced by the API.
      </p>

     </section>}

    {tab==='Reports'&&
     <section data-wf-u2-panel="true" style={panel}>

      <h2>Authoritative costing reports</h2>

      <div style={grid}>

       <Field label="Report">
        <select style={input}
         disabled={busy}
         value={report}
         onChange={e=>{
          setReport(e.target.value);
          setRows([]);
         }}>
         {reports.map(item=>
          <option key={item.id} value={item.id}>
           {item.label}
          </option>
         )}
        </select>
       </Field>

      </div>

      <div style={{
       display:'flex',gap:8,
       margin:'16px 0',flexWrap:'wrap'
      }}>

       <button style={button}
        disabled={busy}
        onClick={loadReport}>
        Load report
       </button>

       <button style={secondary}
        disabled={busy||!rows.length}
        onClick={exportReport}>
        Export displayed rows
       </button>

      </div>

      <p style={{fontSize:13,color:'#64748b'}}>
       {rows.length} displayed records.
       Reports are bounded extracts, not complete
       accounting statements.
      </p>

      <Table rows={rows} columns={columns}/>

     </section>}

   </>}

  </div>

 </main>;
}
