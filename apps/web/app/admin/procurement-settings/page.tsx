
'use client';

import {RegisterPages,RecordWorkspace} from '../RecordWorkspace';
import SectionButtons from '../FinanceSections';
import {useEffect,useState} from 'react';
import type {CSSProperties} from 'react';
import Link from 'next/link';

type History={
 id:string;
 action:string;
 createdAt:string;
 actorId:string|null;
 after:unknown;
};

type Settings={
 code:string;
 ready:boolean;
 initialized:boolean;
 value:number|null;
 version:number;
 defaultValue:number;
 minimum:number;
 maximum:number;
 currency:string;
 history:History[];
};

const panel:CSSProperties={
 background:'#fff',
 border:'1px solid #dce4eb',
 borderRadius:12,
 padding:22,
 marginBottom:18
};

const field:CSSProperties={
 width:'100%',
 boxSizing:'border-box',
 border:'1px solid #cbd5e1',
 borderRadius:7,
 padding:'10px 12px',
 background:'#fff',
 color:'#173047'
};

const button:CSSProperties={
 border:0,
 borderRadius:7,
 padding:'11px 16px',
 background:'#0f766e',
 color:'#fff',
 cursor:'pointer',
 fontWeight:600
};

const currency=(value:number)=>new Intl.NumberFormat(
 'en-PK',{style:'currency',currency:'PKR',maximumFractionDigits:0}
).format(value);

async function request(body?:unknown){
 const response=await fetch(
  '/api/v1/enterprise-configuration/procurement-settings',{
   method:body===undefined?'GET':'POST',
   credentials:'same-origin',
   cache:'no-store',
   headers:{'Content-Type':'application/json'},
   ...(body===undefined?{}:{body:JSON.stringify(body)})
  }
 );

 const data=await response.json().catch(()=>({}));

 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||'HTTP '+response.status
  );
 }

 return data;
}

export default function ProcurementSettings(){
 const [model,setModel]=useState<Settings|null>(null);
 const [limit,setLimit]=useState('');
 const [reason,setReason]=useState('');
 const [confirmed,setConfirmed]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [view,setView]=useState('Policy');
 const [auditId,setAuditId]=useState('');
 const [auditPage,setAuditPage]=useState(0);
 const evidenceRow=model?.history.find(item=>item.id===auditId);

 async function load(){
  const data:Settings=await request();
  setModel(data);
  setAuditId('');setAuditPage(0);
  setLimit(String(data.value??data.defaultValue));
  setConfirmed(false);
 }

 useEffect(()=>{
  setBusy(true);
  load().catch(e=>setError(String(e.message??e)))
   .finally(()=>setBusy(false));
 },[]);

 async function refresh(){
  setBusy(true);
  setError('');
  setNotice('');
  try{await load();}
  catch(e){setError(e instanceof Error?e.message:String(e));}
  finally{setBusy(false);}
 }

 async function save(){
  if(!model||busy)return;

  setError('');
  setNotice('');

  const amount=Number(limit);

  if(!/^\d+$/.test(limit.trim())||
     !Number.isSafeInteger(amount)||
     amount<model.minimum||amount>model.maximum){
   setError('Enter a whole PKR amount from 0 to 10,000,000.');
   return;
  }

  if(reason.trim().length<5||reason.trim().length>500){
   setError('Enter a reason of 5-500 characters.');
   return;
  }

  if(!confirmed){
   setError('Confirm the proposed approval limit.');
   return;
  }

  setBusy(true);

  try{
   await request({
    value:amount,
    expectedVersion:model.version,
    reason:reason.trim()
   });

   setNotice('Procurement policy saved. Reloading configuration...');
   await load();
   setReason('');
   setNotice('Procurement approval policy saved successfully.');
  }catch(e){
   setError(e instanceof Error?e.message:String(e));
  }finally{
   setBusy(false);
  }
 }

 const proposed=Number(limit);
 const validProposed=!!model&&/^\d+$/.test(limit.trim())&&
  Number.isSafeInteger(proposed)&&
  proposed>=model.minimum&&proposed<=model.maximum;

 return <main style={{
  maxWidth:1100,
  margin:'0 auto',
  padding:24,
  color:'#173047'
 }}>
  <header style={{marginBottom:22}}>
   <Link href="/admin">HQ Administration</Link>
   <h1>Procurement Settings</h1>
   <p>Configure purchase requisition approval authority and review policy readiness.</p>
  </header>

  {error&&<div role="alert" style={{...panel,color:'#b91c1c'}}>{error}</div>}
  {notice&&<div role="status" style={{...panel,color:'#15803d'}}>{notice}</div>}

  {!model?<section style={panel}>
   <p>{busy?'Loading procurement settings...':'Procurement settings unavailable.'}</p>
   <button style={button} disabled={busy} onClick={refresh}>Reload settings</button>
  </section>:<>

   <section style={panel}>
    <h2>Procurement readiness</h2>
    <p role="status" style={{
     color:model.ready?'#15803d':'#b45309',
     fontWeight:700
    }}>
     {model.ready?'Approval policy configured':
      model.initialized?'Approval policy requires correction':
      'Approval policy not initialized'}
    </p>

    <div style={{
     display:'grid',
     gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))',
     gap:16
    }}>
     <div>
      <small>Current approval limit</small>
      <h2>{model.value===null?'Not configured':currency(model.value)}</h2>
     </div>
     <div>
      <small>Policy version</small>
      <h2>{model.version||'Not initialized'}</h2>
     </div>
     <div>
      <small>Requisition policy check</small>
      <h2>{model.ready?'Ready':'Blocked'}</h2>
     </div>
    </div>

    <p>Readiness here covers the approval policy only. Supplier, inventory, location and other purchasing requirements remain subject to their existing checks.</p>
   </section>

   <SectionButtons label="Procurement settings" value={view} onChange={setView}
    disabled={busy} options={['Policy','Approval authority','Audit history']}/>
   {view==='Policy'&&<>
   <section style={panel}>
    <h2>{model.initialized?'Edit approval policy':'Initialize approval policy'}</h2>

    <fieldset disabled={busy} style={{border:0,padding:0,margin:0}}>
     <label style={{display:'grid',gap:8,marginBottom:16}}>
      Procurement Manager approval limit (PKR)
      <input
       style={field}
       inputMode="numeric"
       value={limit}
       onChange={e=>{
        setLimit(e.target.value);
        setConfirmed(false);
       }}
      />
     </label>

     <button type="button" style={button} onClick={()=>{
      setLimit(String(model.defaultValue));
      setConfirmed(false);
     }}>Use software default: PKR 50,000</button>

     <p>Permitted range: PKR 0 to PKR 10,000,000.</p>

     <label style={{display:'grid',gap:8,margin:'16px 0'}}>
      Configuration reason (required)
      <textarea
       style={field}
       rows={3}
       maxLength={500}
       value={reason}
       onChange={e=>setReason(e.target.value)}
       placeholder="Explain the approved purchasing authority."
      />
     </label>

     {validProposed&&<div style={{
      padding:14,
      background:'#f1f5f9',
      borderRadius:8,
      marginBottom:16
     }}>
      <strong>Proposed limit: {currency(proposed)}</strong>
      <p>Requisitions above this amount require the existing HQ escalation workflow.</p>
      <p>Existing role checks, independent approval requirements and previously submitted requisition policy snapshots are not changed.</p>
     </div>}

     <label style={{display:'flex',gap:10,alignItems:'center',marginBottom:18}}>
      <input type="checkbox" checked={confirmed}
       onChange={e=>setConfirmed(e.target.checked)}/>
      I authorize this procurement approval limit.
     </label>

     <div style={{display:'flex',gap:12,flexWrap:'wrap'}}>
      <button style={button} disabled={
       busy||!confirmed||!validProposed||reason.trim().length<5
      } onClick={save}>
       {busy?'Saving...':model.initialized?'Save approval policy':'Initialize approval policy'}
      </button>
      <button style={button} disabled={busy} onClick={refresh}>
       Reload
      </button>
     </div>
    </fieldset>
   </section>
   </>}
   {view==='Approval authority'&&<>
   <section style={panel}>
    <h2>Approval authority</h2>
    <p><strong>Procurement requester:</strong> Creates and submits requisitions.</p>
    <p><strong>Authorized manager:</strong> Reviews requisitions within the existing role and location permissions.</p>
    <p><strong>HQ / Super Admin:</strong> Handles escalated approval requirements and controls the approval policy.</p>
    <p>Changing the limit does not grant additional user permissions or bypass maker-checker restrictions.</p>
   </section>
   </>}
   {view==='Audit history'&&<>
   <section style={panel}>
    <h2>Policy audit history</h2>
    {!model.history.length&&<p>No recorded policy changes.</p>}
    <RegisterPages page={auditPage} size={10} count={model.history.length} onPage={setAuditPage}/>
    {model.history.slice(auditPage*10,auditPage*10+10).map(item=>{
     const evidence=item.after&&typeof item.after==='object'
      ?item.after as Record<string,unknown>:{};

     return <article key={item.id} style={{
      borderBottom:'1px solid #e2e8f0',
      padding:'14px 0'
     }}>
      <strong>{item.action.replace(/_/g,' ')}</strong>
      <p>{new Date(item.createdAt).toLocaleString()}</p>
      {typeof evidence.value==='number'&&
       <p>Approval limit: {currency(evidence.value)}</p>}
      {typeof evidence.reason==='string'&&
       <p>Reason: {evidence.reason}</p>}
      <small>Actor: {item.actorId??'Unavailable'}</small>
      <button type="button" style={button} onClick={()=>setAuditId(item.id)}>View evidence</button>
     </article>;
    })}
   </section>
    {evidenceRow&&<RecordWorkspace title="Recorded audit evidence" busy={false}
     subtitle={evidenceRow.action.replace(/_/g,' ')+' · '+new Date(evidenceRow.createdAt).toLocaleString()}
     onBack={()=>setAuditId('')}>
       <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>
        {JSON.stringify(evidenceRow.after,null,2)}
       </pre>
    </RecordWorkspace>}
   </>}

   <Link href="/procurement">Return to Procurement Portal</Link>
  </>}
 </main>;
}
