'use client';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel:React.CSSProperties={
 background:'#fff',color:'#172b3a',
 border:'1px solid #e2e8f0',
 padding:22,borderRadius:12,marginBottom:18
};

const field:React.CSSProperties={
 display:'block',padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:7,width:'100%',
 background:'#fff',color:'#172b3a',
 margin:'8px 0 16px'
};

const button:React.CSSProperties={
 background:'#0f766e',color:'#fff',
 padding:'11px 18px',border:0,
 borderRadius:7,cursor:'pointer'
};

export default function WorkforceAmendments(){

 const [data,setData]=useState<Row>({});
 const [locationId,setLocationId]=useState('');
 const [rosterId,setRosterId]=useState('');
 const [shiftId,setShiftId]=useState('');
 const [entitlementId,setEntitlementId]=useState('');
 const [replacementDays,setReplacementDays]=useState(0);
 const [reason,setReason]=useState('');
 const [tab,setTab]=useState('Roster rescheduling');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 async function api(path:string,body?:Row){
  const response=await fetch(
   '/api/v1/hr/workforce/amendments/'+path,
   {
    method:body?'POST':'GET',
    credentials:'same-origin',
    cache:'no-store',
    ...(body?{
     headers:{'Content-Type':'application/json'},
     body:JSON.stringify(body)
    }:{})
   }
  );

  const result=await response.json().catch(()=>null);

  if(!response.ok)
   throw new Error(result?.message||'Workforce request failed');

  return result;
 }

 async function load(){
  setBusy(true);
  setError('');

  try{
   const q=new URLSearchParams();

   if(locationId)q.set('locationId',locationId);

   setData(await api('workspace?'+q.toString()));
  }catch(e:any){
   setData({});
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 useEffect(()=>{
  setRosterId('');
  setShiftId('');
  setEntitlementId('');
  void load();
 },[locationId]);

 async function submit(path:string,body:Row){
  if(!window.confirm(
   'Record this permanent workforce amendment?'
  ))return;

  setBusy(true);
  setError('');
  setNotice('');

  try{
   await api(path,{...body,reason});
   setNotice('Workforce amendment recorded successfully.');
   setReason('');
   await load();
  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 const employees:Row[]=data.employees||[];
 const locations:Row[]=data.locations||[];
 const rosters:Row[]=data.rosters||[];
 const shifts:Row[]=data.shifts||[];
 const entitlements:Row[]=data.entitlements||[];
 const types:Row[]=data.types||[];

 const employeeName=(value:string)=>
  employees.find(e=>e.id===value)?.fullName||value;

 const typeName=(value:string)=>
  types.find(t=>t.id===value)?.name||value;

 const shiftName=(value:string)=>
  shifts.find(s=>s.id===value)?.name||value;

 const selectedRoster=rosters.find(r=>r.id===rosterId);
 const selectedEntitlement=entitlements.find(
  e=>e.id===entitlementId
 );

 return <main data-wf-u2-page="admin/hr/workforce/amendments" style={{
  padding:24,background:'#f1f5f9',
  color:'#172b3a',minHeight:'100vh'
 }}>
  <section data-wf-u2-heading="true" style={{
   ...panel,background:'#123344',color:'#fff'
  }}>
   <a data-wf-u2-light-text="true" href="/admin/hr/workforce" style={{color:'#99f6e4'}}>
    Workforce management
   </a>
   <h1 data-wf-u2-title="true">Workforce Amendments</h1>
   <p>Controlled changes with permanent revision history</p>
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <label>Workplace
    <select style={field}
     value={locationId||data.locationId||''}
     onChange={e=>setLocationId(e.target.value)}>
     {locations.map(l=>
      <option key={l.id} value={l.id}>{l.name}</option>
     )}
    </select>
   </label>

   <div style={{display:'flex',gap:10,flexWrap:'wrap'}}>
    {[
     'Roster rescheduling',
     'Leave entitlement amendments',
     'Revision history'
    ].map(t=>
     <button data-wf-u2-tab="true" data-wf-u2-active={tab===t} aria-pressed={tab===t} key={t}
      style={{
       ...button,
       background:tab===t?'#0f766e':'#475569'
      }}
      onClick={()=>{setTab(t);setReason('');}}>
      {t}
     </button>
    )}
   </div>

   {error&&<p role="alert" style={{color:'#b91c1c'}}>
    {error}
   </p>}

   {notice&&<p style={{color:'#047857'}}>{notice}</p>}

   {busy&&<p>Processing workforce request...</p>}
  </section>

  {tab==='Roster rescheduling'&&<section data-wf-u2-panel="true" style={panel}>
   <h2>Reschedule future roster</h2>

   <p>
    The employee, workplace and work date remain unchanged.
    Started shifts and attendance evidence cannot be amended.
   </p>

   <label>Existing roster
    <select style={field}
     value={rosterId}
     onChange={e=>setRosterId(e.target.value)}>
     <option value="">Select roster</option>
     {rosters.map(r=>
      <option key={r.id} value={r.id}>
       {employeeName(r.employeeId)} - {' '}
       {String(r.workDate).slice(0,10)} - {' '}
       {shiftName(r.shiftId)}
      </option>
     )}
    </select>
   </label>

   {selectedRoster&&<p>
    Current shift: {shiftName(selectedRoster.shiftId)}
   </p>}

   <label>Replacement shift
    <select style={field}
     value={shiftId}
     onChange={e=>setShiftId(e.target.value)}>
     <option value="">Select replacement</option>
     {shifts.filter(s=>s.id!==selectedRoster?.shiftId)
      .map(s=>
       <option key={s.id} value={s.id}>{s.name}</option>
      )}
    </select>
   </label>

   <label>Reason
    <textarea style={field}
     value={reason}
     onChange={e=>setReason(e.target.value)}/>
   </label>

   <button style={button}
    disabled={busy||!rosterId||!shiftId||reason.trim().length<5}
    onClick={()=>void submit('roster-revisions',{
     rosterId,shiftId
    })}>
    Record schedule amendment
   </button>
  </section>}

  {tab==='Leave entitlement amendments'&&<section data-wf-u2-panel="true" style={panel}>
   <h2>Amend annual leave allocation</h2>

   <label>Employee entitlement
    <select style={field}
     value={entitlementId}
     onChange={e=>{
      setEntitlementId(e.target.value);
      const row=entitlements.find(
       x=>x.id===e.target.value
      );
      setReplacementDays(row?.days||0);
     }}>
     <option value="">Select entitlement</option>
     {entitlements.map(e=>
      <option key={e.id} value={e.id}>
       {employeeName(e.employeeId)} - {' '}
       {typeName(e.leaveTypeId)} - {e.year}
      </option>
     )}
    </select>
   </label>

   {selectedEntitlement&&<p>
    Current allocation: {selectedEntitlement.days} days
   </p>}

   <label>Replacement annual allocation
    <input style={field} type="number"
     min={0} max={366} step={1}
     value={replacementDays}
     onChange={e=>setReplacementDays(Number(e.target.value))}/>
   </label>

   <label>Reason
    <textarea style={field}
     value={reason}
     onChange={e=>setReason(e.target.value)}/>
   </label>

   <button style={button}
    disabled={busy||!entitlementId||reason.trim().length<5}
    onClick={()=>void submit('entitlement-revisions',{
     entitlementId,replacementDays
    })}>
    Record entitlement amendment
   </button>
  </section>}

  {tab==='Revision history'&&<section data-wf-u2-panel="true" style={panel}>
   <h2>Roster revision history</h2>

   {(data.rosterRevisions||[]).map((r:Row)=>
    <details key={r.id} style={{
     padding:12,borderBottom:'1px solid #e2e8f0'
    }}>
     <summary>
      {String(r.createdAt).slice(0,19)} - {r.reason}
     </summary>

     <p>Previous schedule</p>
     <pre style={{overflowX:'auto'}}>
      {JSON.stringify(r.previousSchedule,null,2)}
     </pre>

     <p>Replacement schedule</p>
     <pre style={{overflowX:'auto'}}>
      {JSON.stringify(r.replacementSchedule,null,2)}
     </pre>
    </details>
   )}

   <h2>Entitlement revision history</h2>

   {(data.entitlementRevisions||[]).map((r:Row)=>
    <div key={r.id} style={{
     padding:12,borderBottom:'1px solid #e2e8f0'
    }}>
     <strong>
      {r.previousDays} days to {r.replacementDays} days
     </strong>
     <p>{r.reason}</p>
     <small>{String(r.createdAt).slice(0,19)}</small>
    </div>
   )}
  </section>}
 </main>;
}
