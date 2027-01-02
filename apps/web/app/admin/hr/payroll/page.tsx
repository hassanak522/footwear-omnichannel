'use client';
import TaskViews from '../TaskViews';
import {RegisterPages} from '../../RecordWorkspace';

import {WorkflowTabs} from '../../WorkflowNavigation';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel={
 background:'#fff',
 color:'#172b3a',
 padding:20,
 border:'1px solid #dbe4ea',
 borderRadius:12,
 marginBottom:16
};

const field={
 width:'100%',
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:7,
 background:'#fff',
 color:'#172b3a',
 marginBottom:10
};

const button={
 background:'#0f766e',
 color:'#fff',
 padding:'10px 16px',
 border:0,
 borderRadius:7,
 cursor:'pointer'
};

const grid={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",
 gap:14
};

function amount(value:any){
 const n=BigInt(value||'0');
 const whole=n/BigInt(100);
 const fraction=(n%BigInt(100)).toString().padStart(2,'0');
 return 'PKR '+whole.toLocaleString('en-PK')+'.'+fraction;
}

function monthStart(){
 const d=new Date(Date.now()+5*3600000);
 return new Date(Date.UTC(
  d.getUTCFullYear(),d.getUTCMonth()+1,1
 )).toISOString().slice(0,10);
}

function PayrollWorkspaceContent(){

 const [data,setData]=useState<Row>({});
 const [register,setRegister]=useState<Row|null>(null);
 const [tab,setTab]=useState('Overview');
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [busy,setBusy]=useState(false);

 const [employeeId,setEmployeeId]=useState('');
 const [periodId,setPeriodId]=useState('');
 const [effectiveFrom,setEffectiveFrom]=useState(monthStart());
 const [basic,setBasic]=useState('');
 const [overtimeRate,setOvertimeRate]=useState('0');
 const [reasons,setReasons]=useState<Record<string,string>>({});
 const reason=reasons[tab]??'';
 const setReason=(value:string)=>setReasons(old=>({...old,[tab]:value}));

 const [components,setComponents]=useState<Row[]>([]);
 const [kind,setKind]=useState('EARNING');
 const [adjustmentCode,setAdjustmentCode]=useState('BONUS');
 const [adjustmentAmount,setAdjustmentAmount]=useState('');
 const [reference,setReference]=useState('');

 const [month,setMonth]=useState(
  new Date().toISOString().slice(0,7)
 );

 const [runId,setRunId]=useState('');
 const [selectedSlip,setSelectedSlip]=useState('');
 const [paySearch,setPaySearch]=useState('');
 const [employeeSearch,setEmployeeSearch]=useState('');
 const [payPage,setPayPage]=useState(0);

 async function api(path:string,body?:Row){

  const response=await fetch(
   '/api/v1/hr/payroll/'+path,
   {
    method:body?'POST':'GET',
    credentials:'same-origin',
    cache:'no-store',
    headers:{'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{})
   }
  );

  const result=await response.json();

  if(!response.ok)
   throw new Error(
    Array.isArray(result.message)?
     result.message.join(', '):
     result.message||'Payroll operation failed'
   );

  return result;
 }

 async function load(){
  setData(await api('workspace'));
 }

 useEffect(()=>{
  load().catch(e=>setError(e.message));
 },[]);

 async function submit(path:string,body:Row){
  setBusy(true);
  setError('');
  setNotice('');

  try{
   const result=await api(path,body);
   await load();

   if(result.runId){
    setPayPage(0);setSelectedSlip('');
    setPaySearch('');setRegister(null);setRunId(result.runId);
    setRegister(await api(
     'register?runId='+encodeURIComponent(result.runId)
    ));
    setTab('Payroll register');
   }

   setNotice('Operation completed successfully.');
  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 async function loadRegister(id=runId){
  if(!id||busy)return;
  setRunId(id);setRegister(null);setPaySearch('');
  setTab('Payroll register');
  setError('');
  setBusy(true);
  setPayPage(0);
  setSelectedSlip('');

  try{
   setRegister(await api(
    'register?runId='+encodeURIComponent(id)
   ));
  }catch(e:any){
   setRegister(null);
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 const employees:Row[]=data.employees||[];
 const structures:Row[]=data.structures||[];
 const periods:Row[]=data.periods||[];
 const requests:Row[]=data.requests||[];
 const decisions:Row[]=data.decisions||[];
 const runs:Row[]=data.runs||[];

 const employeeName=(id:string)=>
  employees.find(e=>e.id===id)?.fullName||id;

 const matchingEmployees=employees.filter(e=>[e.employeeNumber,e.fullName].join(' ').toLowerCase().includes(employeeSearch.trim().toLowerCase()));
 const versions=periodId?runs.filter(r=>r.periodId===periodId).sort((a,b)=>Number(b.version)-Number(a.version)):[];
 const period=periods.find(p=>p.id===periodId);
 const monthLabel=period?period.year+'-'+String(period.month).padStart(2,'0'):'selected month';
 const employeeSelect=<>
 <input type="search" style={field} aria-label="Find employee by number or name" placeholder="Find by number or name"
  value={employeeSearch} disabled={busy} onChange={e=>{setEmployeeSearch(e.target.value);setEmployeeId('')}}/>
 <select aria-label="Select payroll employee" disabled={busy}
  style={field}
  value={employeeId}
  onChange={e=>setEmployeeId(e.target.value)}
 >
  <option value="">Select employee</option>
  {matchingEmployees.map(e=><option key={e.id} value={e.id}>
   {e.employeeNumber} - {e.fullName}
  </option>)}
 </select><small>{matchingEmployees.length} matches</small></>;

 const periodSelect=<select disabled={busy}
  style={field}
  value={periodId}
  onChange={e=>setPeriodId(e.target.value)}
 >
  <option value="">Select payroll period</option>
  {periods.map(p=><option key={p.id} value={p.id}>
   {p.year}-{String(p.month).padStart(2,'0')}
  </option>)}
 </select>;

 const reasonField=<textarea
  style={field}
  placeholder="Reason or supporting description"
  value={reason}
  onChange={e=>setReason(e.target.value)}
 />;

 const rows:Row[]=register?.run?.employees||[];
 const slip=rows.find(r=>r.id===selectedSlip);
 const matchedRows=rows.filter(r=>[r.employeeNumber,r.employeeName].join(' ').toLowerCase().includes(paySearch.trim().toLowerCase()));
 const activePage=Math.min(payPage,Math.max(0,Math.ceil(matchedRows.length/20)-1));

 return <main data-wf-u2-page="admin/hr/payroll" style={{
  padding:24,
  maxWidth:1500,
  margin:'auto'
 }}>

  <style>{`
   @media print {
    body * { visibility:hidden; }
    #payroll-slip, #payroll-slip * {
     visibility:visible;
    }
    #payroll-slip {
     position:absolute;
     top:0;
     left:0;
     width:95%;
     color:#000;
     background:#fff;
    }
    .no-print { display:none!important; }
   }
  `}</style>

  <a href="/admin/hr" style={{color:'#0f766e'}}>
   HR administration
  </a>

  <h1 data-wf-u2-title="true">Salary and payroll</h1>

  <div style={{
   ...panel,
   background:'#fff7ed',
   borderColor:'#fdba74'
  }}>
   <strong className="wf30c-draft">
    Draft calculation only
   </strong>
   <p>
    Salary payments, statutory compliance certification
    and accounting posting are not authorized.
   </p>
  </div>

  {error&&<p role="alert" style={{
   ...panel,color:'#b91c1c'
  }}>{error}</p>}

  {notice&&<p style={{
   ...panel,color:'#166534'
  }}>{notice}</p>}

  <WorkflowTabs
   label="Payroll preparation workflow"
   value={tab}
   onChange={setTab}
   groups={[
    {label:'Overview',tabs:['Overview']},
    {label:'Compensation setup',tabs:['Salary structures','Adjustments']},
    {label:'Prepare payroll',tabs:['Payroll periods','Calculate payroll']},
    {label:'Payroll register',tabs:['Payroll register']}
   ]}
  />

  {tab==='Overview'&&<section style={grid}>
   {[
    ['Employee records',employees.length],
    ['Salary revisions',structures.length],
    ['Payroll periods',periods.length],
    ['Draft calculations',runs.length]
   ].map(([label,value])=><article data-wf-u2-panel="true"
    key={label}
    style={panel}
   >
    <div className="wf30c-payroll-metric">
     <p>{label}</p>
     <h2>{value}</h2>
    </div>
   </article>)}
  </section>}

  {tab==='Salary structures'&&<>

   <TaskViews label="Salary structures" busy={busy} views={{
    'Salary revision':<>
   <section data-wf-u2-panel="true" style={panel}>
    <div className="wf30c-heading"><span className="wf30c-label">Compensation</span><h2>Create compensation revision</h2></div>

    <div style={grid}>
     <label>Employee{employeeSelect}</label>

     <label>Effective month
      <input
       type="date"
       style={field}
       value={effectiveFrom}
       onChange={e=>setEffectiveFrom(e.target.value)}
      />
     </label>

     <label>Monthly basic salary (PKR)
      <input
       style={field}
       value={basic}
       onChange={e=>setBasic(e.target.value)}
      />
     </label>

     <label>Overtime hourly rate (PKR)
      <input
       style={field}
       value={overtimeRate}
       onChange={e=>setOvertimeRate(e.target.value)}
      />
     </label>
    </div>

    <h3>Recurring allowances</h3>

    {components.map((c,i)=><div
     key={i}
     style={grid}
    >
     {['code','name','amount'].map(k=><input
      key={k}
      style={field}
      placeholder={k}
      value={c[k]}
      onChange={e=>setComponents(previous=>
       previous.map((r,j)=>
        j===i?{...r,[k]:e.target.value}:r
       )
      )}
     />)}

     <button
      style={button}
      onClick={()=>setComponents(previous=>
       previous.filter((_,j)=>j!==i)
      )}
     >Remove</button>
    </div>)}

    <button
     style={button}
     onClick={()=>setComponents(previous=>[
      ...previous,{code:'',name:'',amount:''}
     ])}
    >Add allowance</button>

    <div style={{marginTop:14}}>{reasonField}</div>

    <button
     style={button}
     disabled={busy}
     onClick={()=>submit('salary-structures',{
      employeeId,effectiveFrom,basic,overtimeRate,
      components,reason
     })}
    >Save salary revision</button>
   </section>
    </>,
    'Employee records':<>
   <section data-wf-u2-panel="true" style={panel}>
    <div className="wf30c-heading"><span className="wf30c-label">Employee records</span><h2>Compensation history</h2></div>

    {structures.map(s=><article
     key={s.id}
     style={{borderBottom:'1px solid #ddd',padding:12}}
    >
     <strong>{employeeName(s.employeeId)}</strong>
     <p>
      Effective: {s.effectiveFrom.slice(0,10)}
      {' | '}Basic: {amount(s.basicPaisa)}
     </p>
     <p>Overtime/hour: {amount(s.overtimeRatePaisa)}</p>

     {(s.components||[]).map((c:Row)=><p key={c.id}>
      {c.name}: {amount(c.amountPaisa)}
     </p>)}

     <small>{s.reason}</small>
    </article>)}
   </section>
    </>,
   }}/>
  </>}

  {tab==='Payroll periods'&&<section data-wf-u2-panel="true" style={panel}>
   <div className="wf30c-heading"><span className="wf30c-label">Payroll calendar</span><h2>Monthly payroll periods</h2></div>

   <input
    type="month"
    style={field}
    value={month}
    onChange={e=>setMonth(e.target.value)}
   />

   <button
    style={button}
    disabled={busy}
    onClick={()=>submit('periods',{
     year:Number(month.slice(0,4)),
     month:Number(month.slice(5,7))
    })}
   >Create period</button>

   {periods.map(p=><p key={p.id}>
    {p.startsOn.slice(0,10)}
    {' to '}
    {p.endsOn.slice(0,10)}
   </p>)}
  </section>}

  {tab==='Adjustments'&&<>

   <TaskViews label="Adjustments" busy={busy} views={{
    'New adjustment':<>
   <section data-wf-u2-panel="true" style={panel}>
    <div className="wf30c-heading"><span className="wf30c-label">Adjustments</span><h2>Request additional earning or deduction</h2></div>

    <div style={grid}>
     <label>Employee{employeeSelect}</label>
     <label>Period{periodSelect}</label>

     <label>Adjustment type
      <select
       style={field}
       value={kind}
       onChange={e=>setKind(e.target.value)}
      >
       <option>EARNING</option>
       <option>DEDUCTION</option>
      </select>
     </label>

     <label>Code
      <input
       style={field}
       value={adjustmentCode}
       onChange={e=>setAdjustmentCode(e.target.value)}
      />
     </label>

     <label>Amount (PKR)
      <input
       style={field}
       value={adjustmentAmount}
       onChange={e=>setAdjustmentAmount(e.target.value)}
      />
     </label>

     <label>Supporting reference
      <input
       style={field}
       value={reference}
       onChange={e=>setReference(e.target.value)}
      />
     </label>
    </div>

    {reasonField}

    <button
     style={button}
     disabled={busy}
     onClick={()=>submit('adjustment-requests',{
      employeeId,periodId,kind,
      code:adjustmentCode,
      amount:adjustmentAmount,
      sourceReference:reference,
      description:reason
     })}
    >Submit adjustment request</button>
   </section>
    </>,
    'Independent review':<>
   <section data-wf-u2-panel="true" style={panel}>
    <div className="wf30c-heading"><span className="wf30c-label">Independent review</span><h2>Independent adjustment review</h2></div>

    {requests.map(r=>{

     const decision=decisions.find(
      d=>d.requestId===r.id
     );

     return <article
      key={r.id}
      style={{
       padding:12,
       borderBottom:'1px solid #ddd'
      }}
     >
      <strong>{employeeName(r.employeeId)}</strong>
      <p>{r.kind} | {r.code} | {amount(r.amountPaisa)}</p>
      <p>{r.description}</p>
      <p>Status: {decision?.decision||'PENDING'}</p>

      {!decision&&<div style={{
       display:'flex',gap:8
      }}>
       {['APPROVED','REJECTED'].map(d=><button
        key={d}
        style={button}
        disabled={busy}
        onClick={()=>{
         const reviewReason=window.prompt(
          'Enter independent review reason'
         );

         if(reviewReason)
          submit('adjustment-decisions',{
           requestId:r.id,
           decision:d,
           reason:reviewReason
          });
        }}
       >{d==='APPROVED'?'Approve':'Reject'}</button>)}
      </div>}
     </article>;
    })}
   </section>
    </>,
   }}/>
  </>}

  {tab==='Calculate payroll'&&<section data-wf-u2-panel="true" style={panel}>
   <div className="wf30c-heading"><span className="wf30c-label">Calculation</span><h2>Generate draft payroll</h2></div>

   {periodSelect}
   {versions.length>0&&<div role="status" style={{padding:12,background:'#fff7db',marginTop:10}}>
    <p>{monthLabel} already has {versions.length} loaded payroll version(s). Check the latest before recalculating.</p>
    <button type="button" style={button} disabled={busy} onClick={()=>void loadRegister(versions[0].id)}>
     Open version {versions[0].version}
    </button>
   </div>}

   <p>
    Requires a completed month, available assignment history,
    locked employee coverage, resolved attendance,
    sealed salary structures and resolved adjustments.
   </p>

   <p>
    Each successful calculation creates a new immutable version.
    No salary payment or journal is created.
   </p>

   <button
    style={button}
    disabled={busy||!periodId}
    onClick={()=>{
     if(window.confirm('Generate a new draft payroll version for '+monthLabel+'?'+(versions.length?' Existing versions will be retained.':'')))
      submit('calculate',{periodId});
    }}
   >Calculate draft payroll</button>
  </section>}

  {tab==='Payroll register'&&<>

   <div hidden={!!slip}>
   <section data-wf-u2-panel="true" style={panel}>
    <div className="wf30c-heading"><span className="wf30c-label">Payroll history</span><h2>Versioned payroll register</h2></div>

    <select
     style={field}
     value={runId}
     disabled={busy} onChange={e=>{setRunId(e.target.value);setRegister(null);setSelectedSlip('')}}
    >
     <option value="">Select payroll calculation</option>

     {runs.map(r=>{
      const p=periods.find(p=>p.id===r.periodId);

      return <option key={r.id} value={r.id}>
       {p?`${p.year}-${p.month}`:r.periodId}
       {' - Version '+r.version}
      </option>;
     })}
    </select>

    <button
     style={button}
     disabled={busy||!runId}
     onClick={()=>void loadRegister()}
    >Load register</button>
   </section>

   {register&&<>

    <section style={grid}>
     {[
      ['Gross earnings',register.totals.grossPaisa],
      ['Deductions',register.totals.deductionPaisa],
      ['Draft net salary',register.totals.netPaisa]
     ].map(([label,value])=><article data-wf-u2-panel="true"
      key={label}
      style={panel}
     >
      <p>{label}</p>
      <h2>{amount(value)}</h2>
     </article>)}
    </section>

    <div style={panel}>
     <strong>{register.run.period.year}-{String(register.run.period.month).padStart(2,'0')} · Version {register.run.version}</strong>
     <input aria-label="Search payroll register" type="search" style={field} placeholder="Employee number or name"
      value={paySearch} onChange={e=>{setPaySearch(e.target.value);setPayPage(0)}}/>
     <span role="status">{matchedRows.length} of {rows.length} employees. Totals cover the full version.</span>
    </div>
    <RegisterPages page={activePage} count={matchedRows.length} size={20} onPage={setPayPage}/>
    <section data-wf-u2-tablewrap="true" style={{...panel,overflowX:'auto'}}>
     <table data-wf-u2-table="true" style={{
      width:'100%',
      borderCollapse:'collapse'
     }}>
      <thead>
       <tr>
        {[
         'Employee','Basic','Gross',
         'Deductions','Net','Payslip'
        ].map(h=><th
         key={h}
         style={{textAlign:'left',padding:10}}
        >{h}</th>)}
       </tr>
      </thead>

      <tbody>
       {matchedRows.slice(activePage*20,activePage*20+20).map(r=><tr key={r.id}>
        <td style={{padding:10}}>
         {r.employeeNumber} - {r.employeeName}
        </td>
        <td>{amount(r.basicPaisa)}</td>
        <td>{amount(r.grossPaisa)}</td>
        <td>{amount(r.deductionPaisa)}</td>
        <td>{amount(r.netPaisa)}</td>
        <td><button
         style={button}
         onClick={()=>setSelectedSlip(r.id)}
        >View draft</button></td>
       </tr>)}
      </tbody>
     </table>
    </section>
   </>}
   </div>
   {slip&&<section data-wf-u2-panel="true" id="payroll-slip" style={panel}>
    <button type="button" className="no-print" style={button} onClick={()=>setSelectedSlip('')}>Back to payroll register</button>
    <h2>Walkify - Draft Payslip</h2>
    <p>Not approved for payment</p>

    <h3>{slip.employeeName}</h3>
    <p>Employee: {slip.employeeNumber}</p>

    <p>
     Period: {register?.run.period.year}
     {'-'}{register?.run.period.month}
     {' | Version: '}{register?.run.version}
    </p>

    {(slip.lines||[]).map((l:Row)=><div
     key={l.id}
     style={{
      display:'flex',
      justifyContent:'space-between',
      borderBottom:'1px solid #ddd',
      padding:8
     }}
    >
     <span>{l.description} ({l.kind})</span>
     <strong>{amount(l.amountPaisa)}</strong>
    </div>)}

    <p>Gross: {amount(slip.grossPaisa)}</p>
    <p>Deductions: {amount(slip.deductionPaisa)}</p>
    <h3>Draft net: {amount(slip.netPaisa)}</h3>

    <p>Statutory compliance not certified.</p>

    <button
     className="no-print"
     style={button}
     onClick={()=>window.print()}
    >Print draft payslip</button>
   </section>}
  </>}
 </main>;
}

export default function PayrollWorkspace(){
 return <>
  <div style={{
   padding:'16px 24px',
   background:'#f0fdfa',
   borderBottom:'1px solid #99f6e4'
  }}>
   <a href="/admin/hr/payroll/advanced" style={{
    color:'#115e59',
    fontWeight:700,
    textDecoration:'none'
   }}>
    Advanced Compensation - Policies, Loans, Advances and Commissions
   </a>
  </div>
  <div style={{
   padding:'12px 24px',
   background:'#f1f5f9',
   borderBottom:'1px solid #cbd5e1'
  }}>
   <a href="/admin/hr/payroll/reporting" style={{
    color:'#115e59',
    fontWeight:700,
    textDecoration:'none'
   }}>
    Payroll Cost, Employer Contributions & Historical Reporting
   </a>
  </div>
  <div style={{
   padding:'12px 24px',
   background:'#f1f5f9',
   borderBottom:'1px solid #cbd5e1'
  }}>
   <a href="/admin/hr/payroll/settlements" style={{
    color:'#115e59',
    fontWeight:700,
    textDecoration:'none'
   }}>
    Final Settlement Calculations
   </a>
  </div>
  <PayrollWorkspaceContent/>
 </>;
}
