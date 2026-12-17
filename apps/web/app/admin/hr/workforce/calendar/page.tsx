'use client';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const weekdays=[
 'Sunday','Monday','Tuesday','Wednesday',
 'Thursday','Friday','Saturday'
];

const panel:React.CSSProperties={
 background:'#fff',color:'#172b3a',
 border:'1px solid #e2e8f0',
 borderRadius:12,padding:22,marginBottom:18
};

const input:React.CSSProperties={
 padding:10,border:'1px solid #cbd5e1',
 borderRadius:7,background:'#fff',color:'#172b3a'
};

const button:React.CSSProperties={
 background:'#0f766e',color:'#fff',
 padding:'10px 16px',border:0,borderRadius:7,
 cursor:'pointer'
};

const cell:React.CSSProperties={
 padding:10,borderBottom:'1px solid #e2e8f0',
 textAlign:'left',whiteSpace:'nowrap'
};

function today(){
 return new Date(Date.now()+5*3600000)
  .toISOString().slice(0,10);
}

export default function WorkforceCalendar(){

 const [workDate,setWorkDate]=useState(today());
 const [locationId,setLocationId]=useState('');
 const [effectiveFrom,setEffectiveFrom]=useState(
  new Date(Date.now()+29*3600000)
   .toISOString().slice(0,10)
 );

 const [restDays,setRestDays]=useState<number[]>([]);
 const [reason,setReason]=useState('');
 const [data,setData]=useState<Row>({});
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 async function request(path:string,body?:Row){
  const response=await fetch(
   '/api/v1/hr/workforce/calendar/'+path,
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
   throw new Error(result?.message||'Calendar request failed');

  return result;
 }

 async function load(){
  setBusy(true);
  setError('');

  try{
   const q=new URLSearchParams({date:workDate});

   if(locationId)q.set('locationId',locationId);

   setData(await request('workspace?'+q.toString()));
  }catch(e:any){
   setData({});
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 useEffect(()=>{void load();},[workDate,locationId]);

 async function save(){
  setBusy(true);
  setError('');
  setNotice('');

  try{
   await request('rest-policies',{
    locationId:data.locationId,
    effectiveFrom,restDays,reason
   });

   setNotice('Weekly rest policy recorded.');
   setReason('');
   await load();
  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 const locations:Row[]=data.locations||[];
 const policies:Row[]=data.policies||[];
 const coverage:Row[]=data.coverage||[];

 const missing=coverage.filter(
  c=>c.coverage==='MISSING_ROSTER'
 );

 return <main data-wf-u2-page="admin/hr/workforce/calendar" style={{
  padding:24,background:'#f1f5f9',
  color:'#172b3a',minHeight:'100vh'
 }}>
  <section data-wf-u2-heading="true" style={{
   ...panel,background:'#123344',color:'#fff'
  }}>
   <a data-wf-u2-light-text="true" href="/admin/hr/workforce" style={{color:'#99f6e4'}}>
    Workforce management
   </a>
   <h1 data-wf-u2-title="true">Workforce Calendar and Coverage</h1>
   <p>Weekly rest policies and employee scheduling coverage</p>
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <div style={{display:'flex',gap:12,flexWrap:'wrap'}}>
    <label>Workplace<br/>
     <select style={input}
      value={locationId||data.locationId||''}
      onChange={e=>setLocationId(e.target.value)}>
      {locations.map(l=>
       <option key={l.id} value={l.id}>{l.name}</option>
      )}
     </select>
    </label>

    <label>Attendance date<br/>
     <input type="date" style={input}
      value={workDate}
      onChange={e=>setWorkDate(e.target.value)}/>
    </label>
   </div>

   {error&&<p role="alert" style={{color:'#b91c1c'}}>
    {error}
   </p>}

   {notice&&<p style={{color:'#047857'}}>{notice}</p>}

   {busy&&<p>Loading workforce calendar...</p>}
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <h2>Employee coverage</h2>

   <div style={{
    display:'grid',
    gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,150px),1fr))",
    gap:12
   }}>
    {[
     ['Eligible employees',coverage.length],
     ['Rostered',coverage.filter(c=>c.coverage==='ROSTERED').length],
     ['Approved leave',coverage.filter(c=>c.coverage==='APPROVED_LEAVE').length],
     ['Holiday or rest',coverage.filter(c=>
      ['HOLIDAY','WEEKLY_REST'].includes(c.coverage)
     ).length],
     ['Missing rosters',missing.length]
    ].map(([label,value])=>
     <div key={String(label)}>
      <small>{label}</small>
      <h2>{value}</h2>
     </div>
    )}
   </div>

   <p>Day closure: {data.lock?'Locked':'Not locked'}</p>

   {data.holiday&&<p>Holiday: {data.holiday.name}</p>}

   <p>
    Coverage uses current employee assignments.
    Historical employment coverage is not certified.
   </p>

   <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>
    <table data-wf-u2-table="true" style={{width:'100%',borderCollapse:'collapse'}}>
     <thead>
      <tr>
       {[
        'Employee','Coverage','Effective attendance',
        'Worked hours','Approved OT hours','Locked and resolved'
       ].map(h=><th key={h} style={cell}>{h}</th>)}
      </tr>
     </thead>

     <tbody>
      {coverage.map(c=>
       <tr key={c.employeeId}>
        <td style={cell}>{c.employeeNumber} - {c.fullName}</td>
        <td style={{
         ...cell,
         color:c.coverage==='MISSING_ROSTER'?'#b91c1c':'#172b3a'
        }}>{c.coverage.replace(/_/g,' ')}</td>
        <td style={cell}>{c.outcome||'-'}</td>
        <td style={cell}>
         {((c.workedMinutes||0)/60).toFixed(2)}
        </td>
        <td style={cell}>
         {((c.approvedOvertimeMinutes||0)/60).toFixed(2)}
        </td>
        <td style={cell}>{c.payrollReady?'Yes':'No'}</td>
       </tr>
      )}
     </tbody>
    </table>
   </div>
  </section>

  {data.canManage&&<section data-wf-u2-panel="true" style={panel}>
   <h2>Configure weekly rest policy</h2>

   <p>
    Choose the future effective date and the weekdays
    on which ordinary roster assignment is prohibited.
   </p>

   <label>Effective from<br/>
    <input type="date" style={input}
     value={effectiveFrom}
     onChange={e=>setEffectiveFrom(e.target.value)}/>
   </label>

   <div style={{
    display:'flex',flexWrap:'wrap',
    gap:16,margin:'18px 0'
   }}>
    {weekdays.map((name,i)=>
     <label key={name}>
      <input type="checkbox"
       checked={restDays.includes(i)}
       onChange={e=>setRestDays(previous=>
        e.target.checked?
         [...previous,i].sort((a,b)=>a-b):
         previous.filter(d=>d!==i)
       )}/>
      {' '}{name}
     </label>
    )}
   </div>

   <label>Policy reason<br/>
    <textarea style={{...input,width:'100%'}}
     value={reason}
     onChange={e=>setReason(e.target.value)}/>
   </label>

   <button style={button}
    disabled={busy||!data.locationId||!restDays.length}
    onClick={()=>void save()}>
    Record weekly rest policy
   </button>
  </section>}

  <section data-wf-u2-panel="true" style={panel}>
   <h2>Weekly rest policy history</h2>

   {!policies.length&&<p>No weekly rest policy configured.</p>}

   {policies.map(p=>
    <div key={p.id} style={{
     padding:12,borderBottom:'1px solid #e2e8f0'
    }}>
     <strong>
      Effective {String(p.effectiveFrom).slice(0,10)}
     </strong>
     <p>{p.restDays.map((d:number)=>weekdays[d]).join(', ')}</p>
     <small>{p.reason}</small>
    </div>
   )}
  </section>
 </main>;
}
