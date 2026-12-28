'use client';
import TaskViews from '../../TaskViews';
import {RecordWorkspace} from '../../../RecordWorkspace';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel:React.CSSProperties={
 background:'#fff',color:'#172b3a',padding:22,
 border:'1px solid #e2e8f0',borderRadius:12,marginBottom:18
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,180px),1fr))",
 gap:12,alignItems:'end'
};

const field:React.CSSProperties={
 width:'100%',padding:10,boxSizing:'border-box',
 border:'1px solid #cbd5e1',borderRadius:7,
 color:'#172b3a',background:'#fff'
};

const button:React.CSSProperties={
 padding:'10px 15px',background:'#0f766e',
 color:'#fff',border:0,borderRadius:7,cursor:'pointer'
};

function today(){
 return new Date(Date.now()+5*3600000).toISOString().slice(0,10);
}

function Field({label,children}:{
 label:string;children:React.ReactNode
}){
 return <label style={{display:'grid',gap:6,fontSize:13}}>
  {label}{children}
 </label>;
}

export default function ResolutionWorkspace(){
 const [cancelledIds,setCancelledIds]=useState<string[]>([]);
 const [cancelledStatusError,setCancelledStatusError]=useState('');


 const [date,setDate]=useState(today());
 const [data,setData]=useState<Row>({});
 const [tab,setTab]=useState('Leave applications');
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [busy,setBusy]=useState(false);
 const [employeeId,setEmployeeId]=useState('');
 const [leaveTypeId,setLeaveTypeId]=useState('');
 const [code,setCode]=useState('');
 const [name,setName]=useState('');
 const [paid,setPaid]=useState(true);
 const [days,setDays]=useState(0);
 const [startDate,setStartDate]=useState(today());
 const [endDate,setEndDate]=useState(today());
 const [reasons,setReasons]=useState<Record<string,string>>({});
 const reason=reasons[tab]??'';
 const setReason=(value:string)=>setReasons(old=>({...old,[tab]:value}));
 const [reviewReason,setReviewReason]=useState('');
 const [reviewId,setReviewId]=useState('');
 const [rosterId,setRosterId]=useState('');
 const [outcome,setOutcome]=useState('ABSENT');
 const [checkIn,setCheckIn]=useState('');
 const [checkOut,setCheckOut]=useState('');
 const [overtime,setOvertime]=useState(0);
 const [leaveApplicationId,setLeaveApplicationId]=useState('');

 async function api(path:string,body?:Row){
  const response=await fetch('/api/v1/hr/workforce/resolution/'+path,{
   credentials:'same-origin',cache:'no-store',
   ...(body===undefined?{}:{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)
   })
  });

  const result=await response.json().catch(()=>null);

  if(!response.ok)
   throw new Error(result?.message||'Request failed');

  return result;
 }

 async function load(){
  try{
   setData(await api('workspace?date='+encodeURIComponent(date)));
  }catch(e:any){
   setData({});
   setError(e.message);
  }
 }

 useEffect(()=>{void load();},[date]);

 async function submit(path:string,body:Row){
  if(busy)return;
  setBusy(true);
  setError('');
  setNotice('');

  try{
   await api(path,body);
   setNotice('Operation recorded successfully.');
   if(path==='leave-decisions'||path==='attendance-decisions'){setReviewId('');setReviewReason('')}
   await load();
  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 const employees:Row[]=data.employees||[];
 const types:Row[]=data.types||[];
 const applications:Row[]=data.applications||[];

 useEffect(()=>{
  let active=true;

  setCancelledStatusError('');

  fetch(
   '/api/v1/hr/workforce/resolution/cancelled-applications',
   {credentials:'same-origin',cache:'no-store'}
  )
   .then(async response=>{
    if(!response.ok)
     throw new Error('Effective leave status unavailable');

    return response.json();
   })
   .then(result=>{
    if(active)setCancelledIds(result.applicationIds||[]);
   })
   .catch(e=>{
    if(active)setCancelledStatusError(e.message);
   });

  return ()=>{active=false;};
 },[data]);

 const entitlements:Row[]=data.entitlements||[];
 const leaveDecisions:Row[]=(data.leaveDecisions||[]).map(
  (d:Row)=>cancelledIds.includes(d.applicationId)?
   {...d,originalDecision:d.decision,decision:'CANCELLED'}:d
 );
 const rosters:Row[]=data.rosters||[];
 const resolutions:Row[]=data.resolutions||[];
 const resolutionDecisions:Row[]=data.resolutionDecisions||[];

 const employeeName=(id:string)=>
  employees.find(e=>e.id===id)?.fullName||id;

 const typeName=(id:string)=>
  types.find(t=>t.id===id)?.name||id;

 const employeeSelect=<select style={field}
  value={employeeId} onChange={e=>setEmployeeId(e.target.value)}>
  <option value="">Select employee</option>
  {employees.map(e=><option key={e.id} value={e.id}>
   {e.employeeNumber} - {e.fullName}
  </option>)}
 </select>;

 const typeSelect=<select style={field}
  value={leaveTypeId} onChange={e=>setLeaveTypeId(e.target.value)}>
  <option value="">Select leave type</option>
  {types.map(t=><option key={t.id} value={t.id}>
   {t.name} ({t.paid?'Paid':'Unpaid'})
  </option>)}
 </select>;

 return <main data-wf-u2-page="admin/hr/workforce/resolution" style={{
  padding:24,background:'#f1f5f9',
  minHeight:'100vh',color:'#172b3a'
 }}>
  <section data-wf-u2-heading="true" style={{...panel,background:'#123344',color:'#fff'}}>
   <a data-wf-u2-light-text="true" href="/admin/hr/workforce" style={{color:'#99f6e4'}}>
    Workforce management
   </a>
   <h1 data-wf-u2-title="true">Leave and Attendance Resolution</h1>
{cancelledStatusError&&<p role="alert">{cancelledStatusError}</p>}
<div style={{marginBottom:14}}>
 <a data-wf-u2-light-text="true" href="/admin/hr/workforce/leave-cancellation"
  style={{color:'#99f6e4'}}>
  Approved Leave Cancellation
 </a>
</div>
   <p>Leave allocations, independent approvals and attendance exceptions</p>
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <Field label="Working date">
    <input type="date" style={field} value={date}
     onChange={e=>setDate(e.target.value)}/>
   </Field>

   <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:16}}>
    {['Leave policies','Entitlements','Leave applications',
      'Attendance exceptions','Approval history'].map(t=>
     <button data-wf-u2-tab="true" data-wf-u2-active={tab===t} aria-pressed={tab===t} key={t} style={{
      ...button,background:tab===t?'#0f766e':'#475569'
     }} onClick={()=>setTab(t)}>{t}</button>
    )}
   </div>

   {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}
   {notice&&<p role="status" style={{color:'#166534'}}>{notice}</p>}
  </section>

  {tab==='Leave policies'&&<section data-wf-u2-panel="true" style={panel}>
   <h2>Leave types</h2>

   {data.canConfigure&&<div style={grid}>
    <Field label="Code">
     <input style={field} value={code}
      onChange={e=>setCode(e.target.value)}/>
    </Field>
    <Field label="Leave name">
     <input style={field} value={name}
      onChange={e=>setName(e.target.value)}/>
    </Field>
    <Field label="Payment classification">
     <select style={field} value={paid?'PAID':'UNPAID'}
      onChange={e=>setPaid(e.target.value==='PAID')}>
      <option value="PAID">Paid</option>
      <option value="UNPAID">Unpaid</option>
     </select>
    </Field>
    <button style={button} disabled={busy}
     onClick={()=>submit('leave-types',{code,name,paid})}>
     Create leave type
    </button>
   </div>}

   {types.map(t=><p key={t.id}>
    {t.code} - {t.name} - {t.paid?'Paid':'Unpaid'}
   </p>)}
  </section>}

  {tab==='Entitlements'&&<section data-wf-u2-panel="true" style={panel}>
   <h2>Annual leave allocations - {data.year}</h2>

   {data.canManage&&<div style={grid}>
    <Field label="Employee">{employeeSelect}</Field>
    <Field label="Leave type">{typeSelect}</Field>
    <Field label="Allocated calendar days">
     <input type="number" min={0} max={366} style={field}
      value={days} onChange={e=>setDays(Number(e.target.value))}/>
    </Field>
    <button style={button} disabled={busy}
     onClick={()=>submit('entitlements',{
      employeeId,leaveTypeId,year:data.year,days
     })}>Allocate leave</button>
   </div>}

   {entitlements.map(e=>{
    const used=applications.filter(a=>
     a.employeeId===e.employeeId&&
     a.leaveTypeId===e.leaveTypeId&&
     leaveDecisions.some(d=>
      d.applicationId===a.id&&d.decision==='APPROVED'
     )
    ).reduce((n,a)=>n+a.days,0);

    return <article key={e.id} style={{...panel,marginTop:12}}>
     <strong>{employeeName(e.employeeId)}</strong>
     <p>{typeName(e.leaveTypeId)}</p>
     <p>Allocated: {e.days} | Used: {used} |
      Available: {e.days-used}</p>
    </article>;
   })}
  </section>}

  {tab==='Leave applications'&&<section data-wf-u2-panel="true" style={panel}>
   <TaskViews label="Leave applications" busy={busy} views={{
    'Applications':<>
<h2>Leave applications</h2>{!applications.length&&<p>No applications.</p>}
   {applications.map(a=>{
    const d=leaveDecisions.find(d=>d.applicationId===a.id);

    return <article key={a.id} style={{...panel,marginTop:12}}>
     <strong>{employeeName(a.employeeId)}</strong>
     <p>{typeName(a.leaveTypeId)} - {a.days} days</p>
     <p>{a.startDate.slice(0,10)} to {a.endDate.slice(0,10)}</p>
     <p>Status: {d?.decision||'PENDING'}</p>

     {data.canManage&&!d&&a.requestedById!==data.actorId&&
      <>
       <button type="button" style={button} disabled={busy} onClick={()=>{
        setReviewReason('');setReviewId(a.id);setError('');setNotice('');
       }}>Review</button>
       {reviewId===a.id&&<RecordWorkspace title="Leave decision" busy={busy}
        onBack={()=>{setReviewId('');setReviewReason('')}}
        feedback={<>{error&&<p role="alert">{error}</p>}{cancelledStatusError&&<p role="alert">{cancelledStatusError}</p>}</>}>
     <strong>{employeeName(a.employeeId)}</strong>
     <p>{typeName(a.leaveTypeId)} - {a.days} days</p>
     <p>{a.startDate.slice(0,10)} to {a.endDate.slice(0,10)}</p>
     <p>Status: PENDING</p>
   {data.canManage&&<Field label="Decision reason">
    <input style={field} value={reviewReason}
     onChange={e=>setReviewReason(e.target.value)}/>
   </Field>}
      <div style={{display:'flex',gap:8}}>
       {['APPROVED','REJECTED'].map(result=>
        <button key={result} style={button} disabled={busy}
         onClick={()=>submit('leave-decisions',{
          applicationId:a.id,decision:result,reason:reviewReason
         })}>{result==='APPROVED'?'Approve':'Reject'}</button>
       )}
      </div>
       </RecordWorkspace>}
      </>}
    </article>;
   })}
    </>,
    'New application':<>
   <h2>Submit leave application</h2>
   <p>Leave is currently counted in calendar days.</p>

   <div style={grid}>
    <Field label="Employee">{employeeSelect}</Field>
    <Field label="Leave type">{typeSelect}</Field>
    <Field label="Start date">
     <input type="date" style={field} value={startDate}
      onChange={e=>setStartDate(e.target.value)}/>
    </Field>
    <Field label="End date">
     <input type="date" style={field} value={endDate}
      onChange={e=>setEndDate(e.target.value)}/>
    </Field>
    <Field label="Reason">
     <input style={field} value={reason}
      onChange={e=>setReason(e.target.value)}/>
    </Field>
    <button style={button} disabled={busy}
     onClick={()=>submit('applications',{
      employeeId,leaveTypeId,startDate,endDate,reason
     })}>Submit application</button>
   </div>
    </>,
   }}/>
  </section>}

  {tab==='Attendance exceptions'&&<section data-wf-u2-panel="true" style={panel}>
   <TaskViews label="Attendance exceptions" busy={busy} views={{
    'Requests':<>
   <h2>Attendance resolution requests</h2>
{!resolutions.length&&<p>No resolution requests.</p>}
   {resolutions.map(r=>{
    const d=resolutionDecisions.find(d=>d.resolutionId===r.id);
    const roster=rosters.find(a=>a.id===r.rosterId);

    return <article key={r.id} style={{...panel,marginTop:12}}>
     <strong>{employeeName(roster?.employeeId||'')}</strong>
     <p>{r.outcome} - {d?.decision||'PENDING'}</p>
     <p>{r.reason}</p>
     {r.outcome==='CORRECTED'&&<p>
      Worked minutes: {r.workedMinutes} |
      Requested overtime: {r.approvedOvertimeMinutes}
     </p>}

     {data.canManage&&!d&&r.requestedById!==data.actorId&&
      <>
       <button type="button" style={button} disabled={busy} onClick={()=>{
        setReviewReason('');setReviewId(r.id);setError('');setNotice('');
       }}>Review</button>
       {reviewId===r.id&&<RecordWorkspace title="Attendance decision" busy={busy}
        onBack={()=>{setReviewId('');setReviewReason('')}}
        feedback={<>{error&&<p role="alert">{error}</p>}{cancelledStatusError&&<p role="alert">{cancelledStatusError}</p>}</>}>
     <strong>{employeeName(roster?.employeeId||'')}</strong>
     <p>{r.outcome} - PENDING</p>
     <p>{r.reason}</p>
     {r.outcome==='CORRECTED'&&<p>
      Worked minutes: {r.workedMinutes} |
      Requested overtime: {r.approvedOvertimeMinutes}
     </p>}
   {data.canManage&&<Field label="Independent decision reason">
    <input style={field} value={reviewReason}
     onChange={e=>setReviewReason(e.target.value)}/>
   </Field>}
      <div style={{display:'flex',gap:8}}>
       {['APPROVED','REJECTED'].map(result=>
        <button key={result} style={button} disabled={busy}
         onClick={()=>submit('attendance-decisions',{
          resolutionId:r.id,decision:result,reason:reviewReason
         })}>{result==='APPROVED'?'Approve':'Reject'}</button>
       )}
      </div>
       </RecordWorkspace>}
      </>}
    </article>;
   })}
    </>,
    'New resolution':<>
   <div style={grid}>
    <Field label="Scheduled employee">
     <select style={field} value={rosterId}
      onChange={e=>setRosterId(e.target.value)}>
      <option value="">Select roster</option>
      {rosters.map(r=><option key={r.id} value={r.id}>
       {employeeName(r.employeeId)}
      </option>)}
     </select>
    </Field>

    <Field label="Outcome">
     <select style={field} value={outcome}
      onChange={e=>setOutcome(e.target.value)}>
      {['ABSENT','CORRECTED','LEAVE','CANCELLED'].map(o=>
       <option key={o} value={o}>{o}</option>
      )}
     </select>
    </Field>

    {outcome==='CORRECTED'&&<>
     <Field label="Corrected check-in (Pakistan time)">
      <input type="datetime-local" style={field} value={checkIn}
       onChange={e=>setCheckIn(e.target.value)}/>
     </Field>
     <Field label="Corrected check-out (Pakistan time)">
      <input type="datetime-local" style={field} value={checkOut}
       onChange={e=>setCheckOut(e.target.value)}/>
     </Field>
     <Field label="Requested overtime minutes">
      <input type="number" min={0} style={field} value={overtime}
       onChange={e=>setOvertime(Number(e.target.value))}/>
     </Field>
    </>}

    {outcome==='LEAVE'&&<Field label="Approved leave application">
     <select style={field} value={leaveApplicationId}
      onChange={e=>setLeaveApplicationId(e.target.value)}>
      <option value="">Select approved leave</option>
      {applications.filter(a=>leaveDecisions.some(d=>
       d.applicationId===a.id&&d.decision==='APPROVED'
      )).map(a=><option key={a.id} value={a.id}>
       {employeeName(a.employeeId)} - {a.startDate.slice(0,10)}
      </option>)}
     </select>
    </Field>}

    <Field label="Resolution reason">
     <input style={field} value={reason}
      onChange={e=>setReason(e.target.value)}/>
    </Field>

    <button style={button} disabled={busy}
     onClick={()=>submit('attendance-requests',{
      rosterId,outcome,reason,
      ...(outcome==='CORRECTED'?{
       checkIn:checkIn+':00+05:00',
       checkOut:checkOut+':00+05:00',
       approvedOvertimeMinutes:overtime
      }:{}),
      ...(outcome==='LEAVE'?{leaveApplicationId}:{})
     })}>Submit resolution</button>
   </div>
    </>,
   }}/>
  </section>}

  {tab==='Approval history'&&<section data-wf-u2-panel="true" style={panel}>
   <TaskViews label="Decision history" busy={busy} views={{
    'Leave':<>
   <h2>Leave decision history</h2>
   {leaveDecisions.map(d=><article key={d.id}>
    <p>{d.decision} - {d.reason}</p>
    <small>{d.createdAt}</small>
   </article>)}
    </>,
    'Attendance':<>
   <h2>Attendance decision history</h2>
   {resolutionDecisions.map(d=><article key={d.id}>
    <p>{d.decision} - {d.reason}</p>
    <small>{d.createdAt}</small>
   </article>)}
    </>,
   }}/>
  </section>}
 </main>;
}
