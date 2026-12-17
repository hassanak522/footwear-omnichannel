'use client';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel:React.CSSProperties={
 background:'#fff',color:'#172b3a',
 padding:22,borderRadius:12,
 border:'1px solid #e2e8f0',
 marginBottom:18
};

const field:React.CSSProperties={
 display:'block',padding:10,
 width:'100%',borderRadius:7,
 border:'1px solid #cbd5e1',
 background:'#fff',color:'#172b3a',
 margin:'8px 0 16px'
};

const button:React.CSSProperties={
 background:'#0f766e',color:'#fff',
 padding:'10px 16px',border:0,
 borderRadius:7,cursor:'pointer',
 marginRight:8
};

export default function LeaveCancellation(){

 const [data,setData]=useState<Row>({});
 const [locationId,setLocationId]=useState('');
 const [applicationId,setApplicationId]=useState('');
 const [reason,setReason]=useState('');
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [busy,setBusy]=useState(false);

 async function api(path:string,body?:Row){
  const response=await fetch(
   '/api/v1/hr/workforce/leave-cancellation/'+path,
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
   throw new Error(result?.message||'Leave cancellation failed');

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
  setApplicationId('');
  setReason('');
  void load();
 },[locationId]);

 async function submit(path:string,body:Row){
  if(!window.confirm('Record this leave cancellation action?'))
   return;

  setBusy(true);
  setError('');
  setNotice('');

  try{
   await api(path,{...body,reason});
   setNotice('Leave cancellation action recorded.');
   setReason('');
   setApplicationId('');
   await load();
  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 const applications:Row[]=data.applications||[];
 const requests:Row[]=data.requests||[];
 const employees:Row[]=data.employees||[];
 const types:Row[]=data.types||[];

 function description(p:Row){
  const employee=employees.find(e=>e.id===p.employeeId);
  const type=types.find(t=>t.id===p.leaveTypeId);

  return [
   employee?.fullName||p.employeeId,
   type?.name||'Leave',
   String(p.startDate).slice(0,10)+' to '+
    String(p.endDate).slice(0,10),
   p.days+' days'
  ].join(' - ');
 }

 return <main data-wf-u2-page="admin/hr/workforce/leave-cancellation" style={{
  padding:24,background:'#f1f5f9',
  color:'#172b3a',minHeight:'100vh'
 }}>
  <section data-wf-u2-heading="true" style={{
   ...panel,background:'#123344',color:'#fff'
  }}>
   <a data-wf-u2-light-text="true" href="/admin/hr/workforce/resolution"
    style={{color:'#99f6e4'}}>
    Leave and attendance resolution
   </a>
   <h1 data-wf-u2-title="true">Approved Leave Cancellation</h1>
   <p>Independent approval and permanent cancellation history</p>
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <label>Workplace
    <select style={field}
     value={locationId||data.locationId||''}
     onChange={e=>setLocationId(e.target.value)}>
     {(data.locations||[]).map((l:Row)=>
      <option key={l.id} value={l.id}>{l.name}</option>
     )}
    </select>
   </label>

   {error&&<p role="alert" style={{color:'#b91c1c'}}>
    {error}
   </p>}

   {notice&&<p style={{color:'#047857'}}>{notice}</p>}

   {busy&&<p>Processing leave records...</p>}

   <label>Request or decision reason
    <textarea style={field}
     value={reason}
     onChange={e=>setReason(e.target.value)}/>
   </label>
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <h2>Request cancellation</h2>

   <p>
    Only future approved leave is eligible.
    Entitlement is restored after independent approval,
    not when cancellation is requested.
   </p>

   <label>Approved leave
    <select style={field}
     value={applicationId}
     onChange={e=>setApplicationId(e.target.value)}>
     <option value="">Select approved leave</option>
     {applications.filter(p=>p.canRequest).map(p=>
      <option key={p.id} value={p.id}>
       {description(p)}
      </option>
     )}
    </select>
   </label>

   <button style={button}
    disabled={busy||!applicationId||reason.trim().length<5}
    onClick={()=>void submit('requests',{applicationId})}>
    Request leave cancellation
   </button>
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <h2>Pending cancellation requests</h2>

   {!requests.some(c=>!c.decision)&&
    <p>No pending cancellation requests.</p>}

   {requests.filter(c=>!c.decision).map(c=>{
    const p=applications.find(
     a=>a.id===c.applicationId
    );

    return <div key={c.id} style={{
     padding:14,borderBottom:'1px solid #e2e8f0'
    }}>
     <strong>{p?description(p):c.applicationId}</strong>
     <p>{c.reason}</p>

     {data.canManage&&
      c.requestedById!==data.actorId&&<>
       <button style={button}
        disabled={busy||reason.trim().length<5}
        onClick={()=>void submit('decisions',{
         cancellationId:c.id,decision:'APPROVED'
        })}>
        Approve cancellation
       </button>

       <button style={{
        ...button,background:'#b91c1c'
       }}
        disabled={busy||reason.trim().length<5}
        onClick={()=>void submit('decisions',{
         cancellationId:c.id,decision:'REJECTED'
        })}>
        Reject cancellation
       </button>
      </>}
    </div>;
   })}
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <h2>Effective leave status</h2>

   {applications.map(p=>
    <div key={p.id} style={{
     padding:12,borderBottom:'1px solid #e2e8f0'
    }}>
     <strong>{description(p)}</strong>
     <p>{p.status.replace(/_/g,' ')}</p>

     {p.status==='CANCELLED'&&
      <small>Allocation consumption reversed: {p.days} days</small>}
    </div>
   )}
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <h2>Cancellation decision history</h2>

   {requests.filter(c=>c.decision).map(c=>{
    const p=applications.find(
     a=>a.id===c.applicationId
    );

    return <div key={c.id} style={{
     padding:12,borderBottom:'1px solid #e2e8f0'
    }}>
     <strong>{p?description(p):c.applicationId}</strong>
     <p>Decision: {c.decision.decision}</p>
     <p>Request reason: {c.reason}</p>
     <p>Decision reason: {c.decision.reason}</p>
     <small>
      {String(c.decision.createdAt).slice(0,19)}
     </small>
    </div>;
   })}
  </section>
 </main>;
}
