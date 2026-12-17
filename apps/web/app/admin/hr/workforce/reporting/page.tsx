'use client';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel:React.CSSProperties={
 background:'#fff',
 color:'#172b3a',
 padding:22,
 border:'1px solid #e2e8f0',
 borderRadius:12,
 marginBottom:18
};

const field:React.CSSProperties={
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:7,
 background:'#fff',
 color:'#172b3a'
};

const button:React.CSSProperties={
 padding:'10px 15px',
 background:'#0f766e',
 color:'#fff',
 border:0,
 borderRadius:7,
 cursor:'pointer'
};

const cell:React.CSSProperties={
 padding:10,
 borderBottom:'1px solid #e2e8f0',
 textAlign:'left',
 whiteSpace:'nowrap'
};

function today(){
 return new Date(
  Date.now()+5*3600000
 ).toISOString().slice(0,10);
}

function hours(v:number){
 return (v/60).toFixed(2);
}

function csvCell(value:unknown){
 let s=String(value??'');

 if(/^[\s]*[=+\-@]/.test(s))
  s="'"+s;

 return '"'+s.replace(/"/g,'""')+'"';
}

export default function WorkforceReporting(){

 const [from,setFrom]=useState(today().slice(0,7)+'-01');
 const [to,setTo]=useState(today());
 const [locationId,setLocationId]=useState('');
 const [data,setData]=useState<Row>({});
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [mode,setMode]=useState('Summary');

 async function load(){
  setBusy(true);
  setError('');
  setData({});

  try{
   const q=new URLSearchParams({from,to});

   if(locationId)q.set('locationId',locationId);

   const response=await fetch(
    '/api/v1/hr/workforce/reporting/attendance?'+q.toString(),
    {credentials:'same-origin',cache:'no-store'}
   );

   const result=await response.json().catch(()=>null);

   if(!response.ok)
    throw new Error(result?.message||'Unable to load report');

   setData(result);
  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 useEffect(()=>{void load();},[]);

 const rows:Row[]=data.rows||[];
 const summaries:Row[]=data.summaries||[];
 const locations:Row[]=data.locations||[];

 function exportReport(){
  const columns=[
   'employeeNumber','fullName','locationName',
   'scheduledDays','readyDays','presentDays',
   'absentDays','paidLeaveDays','unpaidLeaveDays',
   'cancelledDays','unresolvedDays',
   'workedMinutes','approvedOvertimeMinutes'
  ];

  const content=[
   columns.map(csvCell).join(','),
   ...summaries.map(r=>
    columns.map(c=>csvCell(r[c])).join(',')
   )
  ].join('\r\n');

  const url=URL.createObjectURL(
   new Blob(['\uFEFF'+content],{
    type:'text/csv;charset=utf-8'
   })
  );

  const link=document.createElement('a');

  link.href=url;
  link.download='workforce-preparation-'+data.from+
   '-'+data.to+'.csv';

  link.click();

  setTimeout(()=>URL.revokeObjectURL(url),1000);
 }

 return <main data-wf-u2-page="admin/hr/workforce/reporting" style={{
  padding:24,
  minHeight:'100vh',
  background:'#f1f5f9',
  color:'#172b3a'
 }}>
  <section data-wf-u2-heading="true" style={{
   ...panel,background:'#123344',color:'#fff'
  }}>
   <a data-wf-u2-light-text="true" href="/admin/hr/workforce" style={{color:'#99f6e4'}}>
    Workforce management
   </a>
   <h1 data-wf-u2-title="true">Attendance and Payroll Preparation</h1>
   <p>Authoritative roster-level attendance outcomes</p>
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <div style={{
    display:'flex',gap:12,flexWrap:'wrap',
    alignItems:'end'
   }}>
    <label>From<br/>
     <input type="date" style={field} value={from}
      onChange={e=>setFrom(e.target.value)}/>
    </label>
    <label>To<br/>
     <input type="date" style={field} value={to}
      onChange={e=>setTo(e.target.value)}/>
    </label>
    <label>Workplace<br/>
     <select style={field} value={locationId}
      onChange={e=>setLocationId(e.target.value)}>
      <option value="">All authorized workplaces</option>
      {locations.map(l=>
       <option key={l.id} value={l.id}>{l.name}</option>
      )}
     </select>
    </label>
    <button style={button} disabled={busy}
     onClick={()=>void load()}>
     {busy?'Loading...':'Generate report'}
    </button>
    <button style={button}
     disabled={busy||!summaries.length}
     onClick={exportReport}>
     Export CSV
    </button>
   </div>

   {error&&<p role="alert" style={{color:'#b91c1c'}}>
    {error}
   </p>}
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <div style={{
    display:'grid',
    gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,150px),1fr))",
    gap:15
   }}>
    {[
     ['Scheduled records',data.totals?.scheduled||0],
     ['Locked and resolved',data.totals?.payrollReady||0],
     ['Outstanding',data.totals?.outstanding||0],
     ['Worked hours',hours(data.totals?.workedMinutes||0)],
     ['Approved overtime hours',
      hours(data.totals?.approvedOvertimeMinutes||0)]
    ].map(([label,value])=>
     <div key={String(label)}>
      <small>{label}</small>
      <h2>{value}</h2>
     </div>
    )}
   </div>

   <p>
    Only locked and resolved attendance contributes to
    payroll preparation totals. This report does not certify
    complete employee coverage or authorize salary payments.
   </p>
  </section>

  <section data-wf-u2-panel="true" style={panel}>
   <div style={{display:'flex',gap:8,marginBottom:16}}>
    {['Summary','Daily records'].map(t=>
     <button key={t} style={{
      ...button,
      background:mode===t?'#0f766e':'#475569'
     }} onClick={()=>setMode(t)}>{t}</button>
    )}
   </div>

   <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>
    {mode==='Summary'?
     <table data-wf-u2-table="true" style={{width:'100%',borderCollapse:'collapse'}}>
      <thead>
       <tr>
        {[
         'Employee','Workplace','Scheduled','Ready',
         'Present','Absent','Paid leave','Unpaid leave',
         'Cancelled','Outstanding','Worked hours','OT hours'
        ].map(h=><th key={h} style={cell}>{h}</th>)}
       </tr>
      </thead>
      <tbody>
       {summaries.map(s=>
        <tr key={s.employeeId+':'+s.locationId}>
         {[
          s.fullName,s.locationName,s.scheduledDays,
          s.readyDays,s.presentDays,s.absentDays,
          s.paidLeaveDays,s.unpaidLeaveDays,
          s.cancelledDays,s.unresolvedDays,
          hours(s.workedMinutes),
          hours(s.approvedOvertimeMinutes)
         ].map((v,i)=><td key={i} style={cell}>{v}</td>)}
        </tr>
       )}
      </tbody>
     </table>
    :
     <table data-wf-u2-table="true" style={{width:'100%',borderCollapse:'collapse'}}>
      <thead>
       <tr>
        {[
         'Date','Employee','Workplace','Outcome',
         'Worked hours','OT hours','Day locked','Ready'
        ].map(h=><th key={h} style={cell}>{h}</th>)}
       </tr>
      </thead>
      <tbody>
       {rows.map(r=>
        <tr key={r.rosterId}>
         {[
          String(r.workDate).slice(0,10),
          r.fullName,r.locationName,r.outcome,
          hours(r.workedMinutes),
          hours(r.approvedOvertimeMinutes),
          r.dayLocked?'Yes':'No',
          r.payrollReady?'Yes':'No'
         ].map((v,i)=><td key={i} style={cell}>{v}</td>)}
        </tr>
       )}
      </tbody>
     </table>
    }
   </div>

   {!busy&&!rows.length&&<p>No attendance records found.</p>}
  </section>
 </main>;
}
