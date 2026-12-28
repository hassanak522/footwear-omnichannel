'use client';
import {RegisterPages,RecordWorkspace} from '../../RecordWorkspace';

import {WorkflowTabs} from '../../WorkflowNavigation';

import {useEffect,useState,useRef} from 'react';

type Row=Record<string,any>;

const panel:React.CSSProperties={
 background:'#fff',color:'#172b3a',padding:22,
 border:'1px solid #e2e8f0',borderRadius:12,marginBottom:18
};

const grid:React.CSSProperties={
 display:'grid',gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,180px),1fr))",
 gap:12,alignItems:'end'
};

const input:React.CSSProperties={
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

function time(v:string){
 return new Date(v).toLocaleString('en-PK',{
  timeZone:'Asia/Karachi'
 });
}

function Field({label,children}:{
 label:string;children:React.ReactNode
}){
 return <label style={{display:'grid',gap:6,fontSize:13}}>
  {label}{children}
 </label>;
}

export default function Workforce(){
 const [effectiveRows,setEffectiveRows]=useState<Row[]>([]);
 const [effectiveError,setEffectiveError]=useState('');


 const [date,setDate]=useState(today());
 const [data,setData]=useState<Row>({});
 const [tab,setTab]=useState('Attendance');
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [writing,setBusy]=useState(false);
 const [loading,setLoading]=useState(false);
 const [loadedDate,setLoadedDate]=useState('');
 const readSequence=useRef(0);
 const currentDate=useRef(date);
 currentDate.current=date;
 const busy=writing||loading||loadedDate!==date;

 const [locationId,setLocationId]=useState('');
 const [employeeId,setEmployeeId]=useState('');
 const [shiftId,setShiftId]=useState('');
 const [name,setName]=useState('');
 const [start,setStart]=useState('09:00');
 const [duration,setDuration]=useState(540);
 const [breakMinutes,setBreakMinutes]=useState(60);
 const [grace,setGrace]=useState(0);
 const [reason,setReason]=useState('');
 const [overtime,setOvertime]=useState(0);
 const [rosterId,setRosterId]=useState('');
 const [reviewNote,setReviewNote]=useState('');
 const [index,setIndex]=useState(0);
 const [query,setQuery]=useState('');

 async function api(path:string,body?:Row,signal?:AbortSignal){
  const response=await fetch('/api/v1/hr/workforce/'+path,{
   credentials:'same-origin',cache:'no-store',signal,
   ...(body===undefined?{}:{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)
   })
  });

  const result=await response.json().catch(()=>null);

  if(!response.ok)
   throw new Error(result?.message||'Workforce request failed');

  return result;
 }


 async function load(signal?:AbortSignal){
  const sequence=++readSequence.current;
  const requestedDate=date;
  setError('');setLoading(true);
  try{
   const result=await api('workspace?date='+encodeURIComponent(requestedDate),undefined,signal);
   if(signal?.aborted||sequence!==readSequence.current||currentDate.current!==requestedDate)return;
   setData(result);setLoadedDate(requestedDate);
  }catch(e:any){
   if(!signal?.aborted&&sequence===readSequence.current&&currentDate.current===requestedDate){
    setData({});setLoadedDate(requestedDate);setError(e.message);
   }
  }finally{
   if(sequence===readSequence.current)setLoading(false);
  }
 }

 useEffect(()=>{
  const controller=new AbortController();
  setData({});setLoadedDate('');
  void load(controller.signal);
  return ()=>controller.abort();
 },[date]);

 async function submit(path:string,body:Row){
  if(busy)return;
  setBusy(true);
  setError('');
  setNotice('');
  try{
   await api(path,body);
   setNotice('Operation recorded successfully.');
   if(path==='reviews'){setRosterId('');setReviewNote('');setOvertime(0);}
   await load();
  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 const locations:Row[]=data.locations||[];
 const employees:Row[]=data.employees||[];
 const shifts:Row[]=data.shifts||[];
 const rosters:Row[]=data.rosters||[];

 useEffect(()=>{
  let active=true;
  const controller=new AbortController();
  setEffectiveRows([]);
  setEffectiveError('');
  if(tab!=='Attendance'||loadedDate!==date||!Object.keys(data).length)return;

  fetch(
   '/api/v1/hr/workforce/effective-attendance?date='+
   encodeURIComponent(date),
   {credentials:'same-origin',cache:'no-store',signal:controller.signal}
  )
   .then(async response=>{
    if(!response.ok)
     throw new Error('Effective attendance unavailable');

    return response.json();
   })
   .then(result=>{
    if(active)setEffectiveRows(result.rows||[]);
   })
   .catch(e=>{
    if(active)setEffectiveError(e.message);
   });

  return ()=>{active=false;controller.abort();};
 },[tab,date,loadedDate,data]);

 const punches:Row[]=data.punches||[];
 const reviews:Row[]=data.reviews||[];
 const holidays:Row[]=data.holidays||[];
 const locks:Row[]=data.locks||[];

 const locationName=(id:string)=>
  locations.find(l=>l.id===id)?.name||id;

 const employeeName=(id:string)=>
  employees.find(e=>e.id===id)?.fullName||id;
 const matches=rosters.filter(r=>[employeeName(r.employeeId),locationName(r.locationId)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
 const page=Math.min(index,Math.max(0,Math.ceil(matches.length/12)-1));

 const locationSelect=<select style={input}
  value={locationId} onChange={e=>{
   setLocationId(e.target.value);
   setEmployeeId('');
   setShiftId('');
  }}>
  <option value="">Select workplace</option>
  {locations.map(l=><option key={l.id} value={l.id}>
   {l.name}
  </option>)}
 </select>;

 return <main data-wf-u2-page="admin/hr/workforce" style={{
  padding:24,background:'#f1f5f9',
  minHeight:'100vh',color:'#172b3a'
 }}>
  <section data-wf-u2-heading="true" style={{...panel,background:'#123344',color:'#fff'}}>
   <a data-wf-u2-light-text="true" href="/admin/hr" style={{color:'#99f6e4'}}>
    HR management
   </a>
   <h1 data-wf-u2-title="true">Workforce management</h1>
<div style={{marginBottom:12}}>
 <a data-wf-u2-light-text="true" href="/admin/hr/workforce/amendments"
  style={{color:'#99f6e4'}}>
  Workforce Amendments
 </a>
</div>
<div style={{marginBottom:12}}>
 <a data-wf-u2-light-text="true" href="/admin/hr/workforce/calendar"
  style={{color:'#99f6e4'}}>
  Workforce Calendar and Employee Coverage
 </a>
</div>
<div style={{marginBottom:12}}>
 <a data-wf-u2-light-text="true" href="/admin/hr/workforce/reporting"
  style={{color:'#99f6e4'}}>
  Attendance Reports and Payroll Preparation
 </a>
</div>
<a data-wf-u2-light-text="true" href="/admin/hr/workforce/resolution"
 style={{color:'#99f6e4'}}>
 Leave Management and Attendance Resolution
</a>
   <p>Attendance, scheduling and authorized overtime</p>
   <p>Business timezone: Asia/Karachi</p>
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <div style={grid}>
    {[
     ['Scheduled',rosters.length],
     ['Checked in',punches.filter(p=>p.kind==='IN').length],
     ['Reviewed',reviews.length],
     ['Approved overtime (min)',reviews.reduce(
      (n,r)=>n+r.approvedOvertimeMinutes,0
     )]
    ].map(([label,value])=>
     <div key={String(label)}>
      <div className="wf30c-workforce-metric">
       <small>{label}</small>
       <h2>{value}</h2>
      </div>
     </div>
    )}
   </div>
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <Field label="Working date">
    <input type="date" style={input}
     value={date} disabled={writing} onChange={e=>{setIndex(0);setQuery('');setDate(e.target.value)}}/>
   </Field>
   <WorkflowTabs
    label="Workforce workflow"
    value={tab}
    onChange={setTab}
    groups={[
     {label:'Attendance',tabs:['Attendance']},
     {label:'Roster & calendar',tabs:['Scheduling','Shifts','Holidays']},
     {label:'Day closure',tabs:['Day closure']}
    ]}
   />
   {loading&&<p role="status">Loading workforce records...</p>}
   {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}
   {notice&&<p role="status" style={{color:'#166534'}}>{notice}</p>}
  </section>

  {tab==='Shifts'&&<section data-wf-u2-panel="true" style={panel}>
   <div className="wf30c-heading"><span className="wf30c-label">Scheduling</span><h2>Shift templates</h2></div>
   {data.canManage&&<div style={grid}>
    <Field label="Workplace">{locationSelect}</Field>
    <Field label="Shift name">
     <input style={input} value={name}
      onChange={e=>setName(e.target.value)}/>
    </Field>
    <Field label="Start time">
     <input type="time" style={input} value={start}
      onChange={e=>setStart(e.target.value)}/>
    </Field>
    <Field label="Duration (minutes)">
     <input type="number" style={input} value={duration}
      onChange={e=>setDuration(Number(e.target.value))}/>
    </Field>
    <Field label="Break (minutes)">
     <input type="number" style={input} value={breakMinutes}
      onChange={e=>setBreakMinutes(Number(e.target.value))}/>
    </Field>
    <Field label="Grace (minutes)">
     <input type="number" style={input} value={grace}
      onChange={e=>setGrace(Number(e.target.value))}/>
    </Field>
    <button style={button} disabled={busy}
     onClick={()=>submit('shifts',{
      locationId,name,
      startMinute:Number(start.split(':')[0])*60+
       Number(start.split(':')[1]),
      durationMinutes:duration,breakMinutes,graceMinutes:grace
     })}>Create shift</button>
   </div>}
   {shifts.map(s=><p key={s.id}>
    {s.name} - {locationName(s.locationId)} -
    {s.durationMinutes} minutes
   </p>)}
  </section>}

  {tab==='Scheduling'&&<section data-wf-u2-panel="true" style={panel}>
   <div className="wf30c-heading"><span className="wf30c-label">Roster planning</span><h2>Assign employee roster</h2></div>
   <div style={grid}>
    <Field label="Workplace">{locationSelect}</Field>
    <Field label="Employee">
     <select style={input} value={employeeId}
      onChange={e=>setEmployeeId(e.target.value)}>
      <option value="">Select employee</option>
      {employees.filter(e=>e.locationId===locationId).map(e=>
       <option key={e.id} value={e.id}>{e.fullName}</option>
      )}
     </select>
    </Field>
    <Field label="Shift">
     <select style={input} value={shiftId}
      onChange={e=>setShiftId(e.target.value)}>
      <option value="">Select shift</option>
      {shifts.filter(s=>s.locationId===locationId).map(s=>
       <option key={s.id} value={s.id}>{s.name}</option>
      )}
     </select>
    </Field>
    <button style={button} disabled={busy}
     onClick={()=>submit('rosters',{
      employeeId,shiftId,workDate:date
     })}>Assign roster</button>
   </div>
  </section>}

  {tab==='Attendance'&&<section data-wf-u2-panel="true" style={panel}>
   <div className="wf30c-heading"><span className="wf30c-label">Attendance</span><h2>Daily attendance</h2></div>

   <label>Find employee or workplace
    <input style={input} type="search" value={query} onChange={e=>{setQuery(e.target.value);setIndex(0)}}/>
   </label>
   <RegisterPages page={page} count={matches.length} size={12} onPage={setIndex}/>
   {effectiveError&&<p role="alert" style={{color:'#b91c1c'}}>{effectiveError}</p>}
   {rosters.length===0&&<p>No scheduled employees for this date.</p>}
   {!!rosters.length&&!matches.length&&<p>No matching shifts.</p>}
   {matches.slice(page*12,page*12+12).map(r=>{
    const reason=reviewNote;
    const first=punches.find(p=>p.rosterId===r.id&&p.kind==='IN');
    const last=punches.find(p=>p.rosterId===r.id&&p.kind==='OUT');
    const review=reviews.find(p=>p.rosterId===r.id);
    const effective=(effectiveRows||[]).find(
     p=>p.rosterId===r.id
    );
    const locked=locks.some(l=>l.locationId===r.locationId);

    return <article key={r.id} style={{display:'flex',gap:12,alignItems:'center',flexWrap:'wrap',padding:'14px 0',borderBottom:'1px solid #dbe3ed'}}>
     <div style={{flex:'1 1 220px'}}>
      <strong>{employeeName(r.employeeId)}</strong>
      <div>{locationName(r.locationId)} · {time(r.scheduledStart)} – {time(r.scheduledEnd)}</div>
     </div>
     <span>{locked?'Day locked':review?'Reviewed':!first?'Scheduled':!last?'Checked in':'Checked out'}</span>
     <span>{effective?.outcome||'Effective status unavailable'}</span>
      {!first&&!locked&&<button style={button} disabled={busy}
       onClick={()=>submit('punches',{rosterId:r.id,kind:'IN'})}>
       Check in
      </button>}
      {first&&!last&&!locked&&<button style={button} disabled={busy}
       onClick={()=>submit('punches',{rosterId:r.id,kind:'OUT'})}>
       Check out
      </button>}
     <button type="button" style={button} disabled={busy} onClick={()=>{
      setRosterId(r.id);setReviewNote('');setOvertime(0);setError('');setNotice('');
     }}>{data.canManage&&first&&last&&!review&&!locked?'Review attendance':'Details'}</button>
     {rosterId===r.id&&<RecordWorkspace title={employeeName(r.employeeId)} subtitle={locationName(r.locationId)+' · '+date}
      busy={writing} onBack={()=>setRosterId('')} feedback={<>{error&&<p role="alert">{error}</p>}{effectiveError&&<p role="alert">{effectiveError}</p>}</>}>
     <p>{time(r.scheduledStart)} - {time(r.scheduledEnd)}</p>
     <p><strong>Effective attendance:</strong> {effective?.outcome||'Unavailable'}</p>
     {effective&&<p>
      Effective worked minutes: {effective.workedMinutes} |
      Approved overtime: {effective.approvedOvertimeMinutes} |
      Locked and resolved: {effective.payrollReady?'Yes':'No'}
     </p>}
     <p><small>Original attendance evidence:</small></p>
     <p>Check-in: {first?time(first.occurredAt):'Pending'}</p>
     <p>Check-out: {last?time(last.occurredAt):'Pending'}</p>
     {review&&<p>
      Worked: {review.workedMinutes} min |
      Late: {review.lateMinutes} min |
      Early: {review.earlyMinutes} min |
      Approved overtime: {review.approvedOvertimeMinutes} min
     </p>}
      {data.canManage&&first&&last&&!review&&!locked&&<>
       <div style={grid}>
    <Field label="Approval reason">
     <input style={input} value={reason}
      onChange={e=>setReviewNote(e.target.value)}/>
    </Field>
    <Field label="Approve overtime minutes">
     <input type="number" min={0} style={input}
      value={overtime}
      onChange={e=>setOvertime(Number(e.target.value))}/>
    </Field>
   </div>
       <button style={button} disabled={busy}
        onClick={()=>submit('reviews',{
         rosterId:r.id,reason,approvedOvertimeMinutes:overtime
        })}>Approve attendance</button>
      </>}
     {locked&&<strong>Day locked</strong>}
     </RecordWorkspace>}
    </article>;
   })}
  </section>}

  {tab==='Holidays'&&<section data-wf-u2-panel="true" style={panel}>
   <div className="wf30c-heading"><span className="wf30c-label">Calendar</span><h2>Workplace holidays</h2></div>
   {data.canManage&&<div style={grid}>
    <Field label="Workplace">{locationSelect}</Field>
    <Field label="Holiday name">
     <input style={input} value={name}
      onChange={e=>setName(e.target.value)}/>
    </Field>
    <button style={button} disabled={busy}
     onClick={()=>submit('holidays',{
      locationId,workDate:date,name
     })}>Register holiday</button>
   </div>}
   {holidays.map(h=><p key={h.id}>
    {h.name} - {locationName(h.locationId)}
   </p>)}
  </section>}

  {tab==='Day closure'&&<section data-wf-u2-panel="true" style={panel}>
   <div className="wf30c-heading"><span className="wf30c-label">Daily controls</span><h2>Attendance day closure</h2></div>
   <p>Closure is permanent and requires all scheduled attendance to be reviewed.</p>
   {data.canManage&&<div style={grid}>
    <Field label="Workplace">{locationSelect}</Field>
    <Field label="Closure reason">
     <input style={input} value={reason}
      onChange={e=>setReason(e.target.value)}/>
    </Field>
    <button style={button} disabled={busy}
     onClick={()=>{
      if(window.confirm('Permanently lock this attendance day?'))
       void submit('locks',{locationId,workDate:date,reason});
     }}>Lock attendance day</button>
   </div>}
   {locks.map(l=><p key={l.id}>
    {locationName(l.locationId)} - Locked
   </p>)}
  </section>}
 </main>;
}
