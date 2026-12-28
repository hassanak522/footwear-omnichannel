'use client';
import TaskViews from '../../TaskViews';

import {useEffect,useState} from 'react';
import type {CSSProperties} from 'react';

type Row=Record<string,any>;

const panel:CSSProperties={
 background:'#fff',
 border:'1px solid #dbe4ea',
 borderRadius:12,
 padding:20,
 marginBottom:18
};

const input:CSSProperties={
 display:'block',
 width:'100%',
 boxSizing:'border-box',
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:7,
 background:'#fff',
 color:'#172b3a',
 marginTop:6
};

const button:CSSProperties={
 padding:'11px 16px',
 background:'#0f766e',
 color:'#fff',
 border:0,
 borderRadius:7,
 cursor:'pointer'
};

const cell:CSSProperties={
 padding:11,
 borderBottom:'1px solid #e2e8f0',
 textAlign:'left'
};

const initial={
 salaryBasis:'RECURRING',
 unpaidSalaryDays:'0',
 salaryDivisorDays:'30',
 leaveEncashmentDays:'0',
 leaveDailyRate:'0',
 gratuity:'0',
 noticePay:'0',
 bonus:'0',
 otherEarnings:'0',
 taxDeduction:'0',
 creditRecovery:'0',
 noticeRecovery:'0',
 otherDeductions:'0',
 supportingReference:'',
 reason:''
};

const earningFields=[
 ['leaveDailyRate','Leave daily rate (PKR)'],
 ['gratuity','Proposed gratuity (PKR)'],
 ['noticePay','Notice compensation (PKR)'],
 ['bonus','Outstanding bonus (PKR)'],
 ['otherEarnings','Other earnings (PKR)']
];

const deductionFields=[
 ['taxDeduction','Proposed income tax (PKR)'],
 ['creditRecovery','Proposed credit recovery (PKR)'],
 ['noticeRecovery','Proposed notice recovery (PKR)'],
 ['otherDeductions','Other deductions (PKR)']
];

function money(value:any){

 const n=BigInt(value||'0');
 const zero=BigInt(0);
 const hundred=BigInt(100);
 const a=n<zero?-n:n;

 return (n<zero?'-':'')+
  (a/hundred).toLocaleString('en-PK')+
  '.'+
  (a%hundred).toString().padStart(2,'0');
}

export default function FinalSettlementWorkspace(){

 const [employees,setEmployees]=useState<Row[]>([]);
 const [employeeId,setEmployeeId]=useState('');
 const [evidence,setEvidence]=useState<Row|null>(null);
 const [result,setResult]=useState<Row|null>(null);
 const [form,setForm]=useState<Record<string,string>>(
  {...initial}
 );
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);

 async function api(path:string,body?:Row){

  const response=await fetch(
   '/api/v1/hr/payroll/settlements/'+path,
   {
    credentials:'same-origin',
    cache:'no-store',
    method:body?'POST':'GET',
    headers:{
     'Content-Type':'application/json'
    },
    ...(body?{
     body:JSON.stringify(body)
    }:{})
   }
  );

  const data=await response.json().catch(()=>({}));

  if(!response.ok)
   throw new Error(
    Array.isArray(data.message)?
     data.message.join(', '):
     data.message||'Request failed'
   );

  return data;
 }

 useEffect(()=>{

  api('workspace').then(data=>{
   setEmployees(data.employees||[]);
  }).catch(e=>setError(e.message));

 },[]);

 function update(key:string,value:string){

  setForm(previous=>({
   ...previous,
   [key]:value
  }));

  setResult(null);
 }

 async function loadEvidence(){

  if(!employeeId||busy)return;

  setBusy(true);
  setError('');
  setEvidence(null);
  setResult(null);
  setForm({...initial});

  try{

   setEvidence(await api(
    'evidence?employeeId='+
    encodeURIComponent(employeeId)
   ));

  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 async function calculate(){

  if(!evidence||busy)return;

  setBusy(true);
  setError('');
  setResult(null);

  try{

   setResult(await api('calculate',{
    ...form,
    employeeId:evidence.employee.id,
    closureEventId:evidence.closure.eventId,
    structureId:evidence.structure.id,
    unpaidSalaryDays:Number(
     form.unpaidSalaryDays
    ),
    salaryDivisorDays:Number(
     form.salaryDivisorDays
    ),
    leaveEncashmentDays:Number(
     form.leaveEncashmentDays
    )
   }));

  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 function field(
  key:string,
  label:string,
  type='text'
 ){

  return <label key={key}>
   {label}
   <input
    style={input}
    type={type}
    value={form[key]}
    disabled={busy}
    onChange={e=>update(key,e.target.value)}
   />
  </label>;
 }

 const grid:CSSProperties={
  display:'grid',
  gridTemplateColumns:
   "repeat(auto-fit,minmax(min(100%,230px),1fr))",
  gap:16
 };

 return <main data-wf-u2-page="admin/hr/payroll/settlements" style={{
  maxWidth:1400,
  margin:'0 auto',
  padding:24,
  background:'#f8fafc',
  color:'#172b3a',
  minHeight:'100vh'
 }}>

  <style>{`
   @media print {
    .settlement-no-print {display:none!important;}
    body {background:white!important;}
   }
  `}</style>

  <div className="settlement-no-print">
   <a href="/admin/hr/payroll">
    Back to payroll
   </a>
  </div>

  <h1 data-wf-u2-title="true">Final Settlement Calculations</h1>

  <section style={{
   ...panel,
   background:'#fffbeb',
   borderColor:'#fcd34d'
  }}>
   <strong>Unverified calculation preview</strong>
   <p>
    This workspace prepares settlement estimates.
    It does not approve or save a financial
    settlement, authorize payment or recover
    employee credit.
   </p>
  </section>

  {error&&<section role="alert" style={{
   ...panel,
   background:'#fef2f2',
   color:'#991b1b'
  }}>{error}</section>}

  <section data-wf-u2-panel="true" style={panel}
   className="settlement-no-print">

   <h2>Employment closure</h2>

   <select
    style={input}
    value={employeeId}
    disabled={busy}
    onChange={e=>{
     setEmployeeId(e.target.value);
     setEvidence(null);
     setResult(null);
     setForm({...initial});
    }}
   >
    <option value="">
     Select resigned or terminated employee
    </option>

    {employees.map(e=>
     <option key={e.id} value={e.id}>
      {e.employeeNumber} - {e.fullName}
      {' | '}{e.status}
     </option>
    )}
   </select>

   <button
    style={{...button,marginTop:12}}
    disabled={!employeeId||busy}
    onClick={loadEvidence}
   >
    {busy?'Processing...':'Load closure evidence'}
   </button>

   {!employees.length&&<p>
    No closed employment records available.
   </p>}

  </section>

  {evidence&&<>

   <section data-wf-u2-panel="true" style={panel}>

    <h2>{evidence.employee.fullName}</h2>

    <div style={grid}>

     <div>
      <strong>Employee number</strong>
      <p>{evidence.employee.employeeNumber}</p>
     </div>

     <div>
      <strong>Employment status</strong>
      <p>{evidence.closure.status}</p>
     </div>

     <div>
      <strong>Recorded closure date</strong>
      <p>{evidence.closure.recordedLocalDate}</p>
     </div>

     <div>
      <strong>Monthly basic salary</strong>
      <p>
       PKR {money(evidence.structure.basicPaisa)}
      </p>
     </div>

     <div>
      <strong>Monthly recurring earnings</strong>
      <p>
       PKR {money(evidence.structure.recurringPaisa)}
      </p>
     </div>

     <div>
      <strong>Approved credit principal</strong>
      <p>
       PKR {money(
        evidence.approvedCreditPrincipalPaisa
       )}
      </p>
      <small>
       Not a verified outstanding balance.
      </small>
     </div>

    </div>

    <p>
     Closure reason: {evidence.closure.reason}
    </p>

   </section>

   <div className="settlement-no-print">
   <TaskViews label="Settlement evidence" busy={busy} views={{
    'Payroll history':<>
   <section data-wf-u2-panel="true" style={panel}
    className="settlement-no-print">

    <h2>Historical payroll evidence</h2>

    <p>
     These are sealed draft calculations,
     not proof of salary payment.
    </p>

    <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

     <table data-wf-u2-table="true" style={{
      width:'100%',
      borderCollapse:'collapse'
     }}>

      <thead>
       <tr>
        {[
         'Period','Version','Gross',
         'Deductions','Net','Status'
        ].map(h=>
         <th key={h} style={cell}>{h}</th>
        )}
       </tr>
      </thead>

      <tbody>
       {evidence.payrollRecords.map((r:Row)=>
        <tr key={r.id}>
         <td style={cell}>
          {r.run.period.year}-
          {String(r.run.period.month).padStart(2,'0')}
         </td>
         <td style={cell}>{r.run.version}</td>
         <td style={cell}>{money(r.grossPaisa)}</td>
         <td style={cell}>{money(r.deductionPaisa)}</td>
         <td style={cell}>{money(r.netPaisa)}</td>
         <td style={cell}>{r.run.status}</td>
        </tr>
       )}
      </tbody>

     </table>

    </div>

   </section>
    </>,
    'Credit agreements':<>
   <section data-wf-u2-panel="true" style={panel}
    className="settlement-no-print">

    <h2>Credit agreement evidence</h2>

    {evidence.credits.map((c:Row)=>
     <details key={c.id} style={{marginBottom:12}}>

      <summary>
       {c.kind}
       {' | PKR '}{money(c.principalPaisa)}
       {' | '}{c.installments} installments
      </summary>

      <div data-wf-u2-tablewrap="true"><table data-wf-u2-table="true" style={{
       width:'100%',
       borderCollapse:'collapse'
      }}>
       <thead>
        <tr>
         <th style={cell}>Sequence</th>
         <th style={cell}>Scheduled period</th>
         <th style={cell}>Scheduled amount</th>
        </tr>
       </thead>
       <tbody>
        {c.schedule.map((s:Row)=>
         <tr key={s.id}>
          <td style={cell}>{s.sequence}</td>
          <td style={cell}>
           {s.period.year}-{s.period.month}
          </td>
          <td style={cell}>
           {money(s.amountPaisa)}
          </td>
         </tr>
        )}
       </tbody>
      </table></div>

     </details>
    )}

    {!evidence.credits.length&&
     <p>No approved credit agreements.</p>
    }

    <p>
     Scheduled installments are not evidence
     of actual credit disbursement or recovery.
    </p>

   </section>
    </>,
   }}/>
   </div>

   <section data-wf-u2-panel="true" style={panel}
    className="settlement-no-print">

    <h2>Settlement earnings</h2>

    <div style={grid}>

     <label>
      Salary calculation basis

      <select
       style={input}
       value={form.salaryBasis}
       disabled={busy}
       onChange={e=>update(
        'salaryBasis',e.target.value
       )}
      >
       <option value="RECURRING">
        Recurring earnings
       </option>
       <option value="BASIC">
        Basic salary
       </option>
      </select>

     </label>

     {field(
      'unpaidSalaryDays',
      'Proposed unpaid salary days',
      'number'
     )}

     {field(
      'salaryDivisorDays',
      'Salary divisor days',
      'number'
     )}

     {field(
      'leaveEncashmentDays',
      'Proposed leave encashment days',
      'number'
     )}

     {earningFields.map(([key,label])=>
      field(key,label)
     )}

    </div>

    <h2>Settlement deductions</h2>

    <div style={grid}>
     {deductionFields.map(([key,label])=>
      field(key,label)
     )}
    </div>

    <h2>Supporting evidence</h2>

    <div style={grid}>
     {field(
      'supportingReference',
      'Supporting document reference'
     )}

     <label>
      Calculation justification

      <textarea
       style={{...input,minHeight:100}}
       value={form.reason}
       disabled={busy}
       onChange={e=>update(
        'reason',e.target.value
       )}
      />
     </label>
    </div>

    <p>
     The default salary divisor is 30 days.
     Change it to the applicable verified
     employment policy before calculation.
    </p>

    <button
     style={button}
     disabled={busy}
     onClick={calculate}
    >
     Calculate draft settlement
    </button>

   </section>

  </>}

  {result&&<section data-wf-u2-panel="true" style={panel}>

   <h2>Draft final settlement statement</h2>

   <p>
    {result.employee.employeeNumber}
    {' - '}
    {result.employee.fullName}
   </p>

   <p>
    Status: UNVERIFIED PREVIEW — NOT PAYABLE
   </p>

   <p>
    Supporting reference:
    {' '}{result.supportingReference}
   </p>

   <p>{result.reason}</p>

   <div data-wf-u2-tablewrap="true"><table data-wf-u2-table="true" style={{
    width:'100%',
    borderCollapse:'collapse'
   }}>

    <thead>
     <tr>
      <th style={cell}>Description</th>
      <th style={cell}>Type</th>
      <th style={cell}>Amount (PKR)</th>
     </tr>
    </thead>

    <tbody>
     {result.lines.map((l:Row)=>
      <tr key={l.code}>
       <td style={cell}>{l.description}</td>
       <td style={cell}>{l.kind}</td>
       <td style={cell}>{money(l.amountPaisa)}</td>
      </tr>
     )}
    </tbody>

   </table></div>

   <div style={grid}>

    <div>
     <h3>Gross settlement</h3>
     <h2>PKR {money(result.grossPaisa)}</h2>
    </div>

    <div>
     <h3>Total deductions</h3>
     <h2>PKR {money(result.deductionPaisa)}</h2>
    </div>

    <div>
     <h3>Proposed net settlement</h3>
     <h2>PKR {money(result.netPaisa)}</h2>
    </div>

   </div>

   {BigInt(result.proposedEmployeeReceivablePaisa)>
    BigInt(0)&&
    <p>
     Proposed employee receivable:
     {' PKR '}
     {money(result.proposedEmployeeReceivablePaisa)}.
     This is not an authorized recovery.
    </p>
   }

   <h3>Outstanding verification requirements</h3>

   <ul>
    {result.warnings.map((w:string)=>
     <li key={w}>{w}</li>
    )}
   </ul>

   <button
    className="settlement-no-print"
    style={button}
    onClick={()=>window.print()}
   >
    Print confidential draft
   </button>

  </section>}

 </main>;
}
