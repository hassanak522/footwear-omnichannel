'use client';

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

const field:CSSProperties={
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:7,
 background:'#fff',
 color:'#172b3a',
 maxWidth:'100%'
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
 textAlign:'left',
 whiteSpace:'nowrap'
};

const columns=[
 ['basicPaisa','Basic salary'],
 ['grossPaisa','Gross earnings'],
 ['deductionPaisa','Employee deductions'],
 ['netPaisa','Net salary'],
 ['commissionPaisa','Commission'],
 ['incomeTaxPaisa','Income tax'],
 ['employeeEobiPaisa','Employee EOBI'],
 ['employeeSessiPaisa','Employee SESSI'],
 ['employeeProvidentFundPaisa','Employee PF'],
 ['employerEobiPaisa','Employer EOBI'],
 ['employerSessiPaisa','Employer SESSI'],
 ['employerProvidentFundPaisa','Employer PF'],
 ['employerContributionPaisa','Employer contributions'],
 ['employerCostPaisa','Employer cost']
];

function money(value:any){

 const n=BigInt(value||'0');
 const zero=BigInt(0);
 const hundred=BigInt(100);

 const absolute=n<zero?-n:n;

 return (n<zero?'-':'')+
  (absolute/hundred).toLocaleString('en-PK')+
  '.'+
  (absolute%hundred).toString().padStart(2,'0');
}

function decimal(value:any){

 const n=BigInt(value||'0');
 const zero=BigInt(0);
 const hundred=BigInt(100);
 const a=n<zero?-n:n;

 return (n<zero?'-':'')+
  (a/hundred).toString()+'.'+
  (a%hundred).toString().padStart(2,'0');
}

function csvCell(value:any){

 let s=String(value??'');

 // Prevent spreadsheet formula injection.
 if(/^[\s]*[=+\-@]/.test(s))
  s="'"+s;

 return '"'+s.replace(/"/g,'""')+'"';
}

function downloadCsv(
 filename:string,
 headers:string[],
 rows:any[][]
){

 const csv=[
  headers.map(csvCell).join(','),
  ...rows.map(r=>r.map(csvCell).join(','))
 ].join('\r\n');

 const blob=new Blob(
  ['\uFEFF',csv],
  {type:'text/csv;charset=utf-8;'}
 );

 const url=URL.createObjectURL(blob);

 const a=document.createElement('a');

 a.href=url;
 a.download=filename;

 document.body.appendChild(a);
 a.click();
 a.remove();

 setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export default function PayrollReporting(){

 const [runs,setRuns]=useState<Row[]>([]);
 const [runId,setRunId]=useState('');
 const [previousId,setPreviousId]=useState('');
 const [report,setReport]=useState<Row|null>(null);
 const [comparison,setComparison]=useState<Row|null>(null);
 const [tab,setTab]=useState('Summary');
 const [search,setSearch]=useState('');
 const [location,setLocation]=useState('');
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const [truncated,setTruncated]=useState(false);
 const [selected,setSelected]=useState<Row|null>(null);

 async function api(path:string){

  const response=await fetch(
   '/api/v1/hr/payroll/reporting/'+path,
   {
    credentials:'same-origin',
    cache:'no-store'
   }
  );

  const result=await response.json().catch(()=>({}));

  if(!response.ok)
   throw new Error(
    Array.isArray(result.message)?
     result.message.join(', '):
     result.message||'Request failed'
   );

  return result;
 }

 useEffect(()=>{

  api('workspace').then(result=>{

   setRuns(result.runs||[]);
   setTruncated(result.truncated===true);

   if(result.runs?.length)
    setRunId(result.runs[0].id);

  }).catch(e=>setError(e.message));

 },[]);

 async function load(){

  if(!runId||busy)return;

  setBusy(true);
  setError('');
  setReport(null);
  setComparison(null);
  setSelected(null);
  setLocation('');

  try{

   setReport(await api(
    'register?runId='+encodeURIComponent(runId)
   ));

  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 async function compare(){

  if(!runId||!previousId||busy)return;

  setBusy(true);
  setError('');
  setComparison(null);

  try{

   setComparison(await api(
    'compare?previousRunId='+
    encodeURIComponent(previousId)+
    '&currentRunId='+encodeURIComponent(runId)
   ));

  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 function runLabel(r:Row){

  return r.period.year+'-'+
   String(r.period.month).padStart(2,'0')+
   ' | Version '+r.version+
   ' | '+r.status;
 }

 const employees:Row[]=
  (report?.employees||[]).filter((e:Row)=>
   (!location||e.locationId===location)&&
   (
    e.employeeNumber+' '+e.employeeName
   ).toLowerCase().includes(
    search.toLowerCase().trim()
   )
  );

 const locations:Row[]=report?.locationTotals||[];

 function locationName(id:string){

  return locations.find(l=>l.locationId===id)
   ?.locationName||id;
 }

 function exportEmployees(){

  if(!report)return;

  downloadCsv(
   'draft-payroll-'+report.run.id+'.csv',
   [
    'Employee number',
    'Employee name',
    'Location',
    'Contribution evidence complete',
    ...columns.map(c=>c[1])
   ],
   employees.map(e=>[
    e.employeeNumber,
    e.employeeName,
    locationName(e.locationId),
    e.contributionEvidenceMissing?'NO':'YES',
    ...columns.map(c=>decimal(e[c[0]]))
   ])
  );
 }

 function exportLocations(){

  if(!report)return;

  downloadCsv(
   'draft-payroll-locations-'+report.run.id+'.csv',
   [
    'Location',
    'Employees',
    'Missing contribution evidence',
    ...columns.map(c=>c[1])
   ],
   locations.map(l=>[
    l.locationName,
    l.employees,
    l.contributionEvidenceMissing,
    ...columns.map(c=>decimal(l[c[0]]))
   ])
  );
 }

 return <main data-wf-u2-page="admin/hr/payroll/reporting" style={{
  maxWidth:1600,
  margin:'0 auto',
  padding:24,
  background:'#f8fafc',
  color:'#172b3a',
  minHeight:'100vh'
 }}>

  <a href="/admin/hr/payroll">
   Back to payroll
  </a>

  <h1 data-wf-u2-title="true">Payroll Cost & Contribution Reporting</h1>

  <p>
   Confidential reporting from sealed draft
   payroll snapshots. All amounts are in PKR.
  </p>

  <section style={{
   ...panel,
   background:'#fffbeb',
   borderColor:'#fcd34d'
  }}>
   <strong>Draft reporting only</strong>
   <p>
    Reports do not authorize salary payments,
    statutory remittances or accounting postings.
    Missing contribution evidence is not proof
    of zero employer liability.
   </p>
  </section>

  {error&&<section role="alert" style={{
   ...panel,
   background:'#fef2f2',
   color:'#991b1b'
  }}>{error}</section>}

  <section data-wf-u2-panel="true" style={panel}>

   <label>
    <strong>Payroll run</strong>
    {' '}
    <select style={field}
     value={runId}
     onChange={e=>{
      setRunId(e.target.value);
      setPreviousId('');
      setReport(null);
      setComparison(null);
      setSelected(null);
     }}
    >
     <option value="">Select payroll run</option>

     {runs.map(r=>
      <option key={r.id} value={r.id}>
       {runLabel(r)}
      </option>
     )}
    </select>
   </label>

   {' '}

   <button style={button}
    disabled={!runId||busy}
    onClick={load}
   >
    {busy?'Processing...':'Load report'}
   </button>

   {truncated&&<p>
    Showing the latest 500 sealed runs.
   </p>}

   {!runs.length&&<p>
    No sealed payroll runs available.
   </p>}
  </section>

  <nav style={{
   display:'flex',
   flexWrap:'wrap',
   gap:8,
   marginBottom:18
  }}>
   {[
    'Summary',
    'Employee Register',
    'Location Costs',
    'Version Comparison'
   ].map(t=>
    <button data-wf-u2-tab="true" data-wf-u2-active={tab===t} aria-pressed={tab===t} key={t}
     onClick={()=>setTab(t)}
     style={{
      ...button,
      background:tab===t?'#0f766e':'#475569'
     }}
    >{t}</button>
   )}
  </nav>

  {report&&!report.contributionEvidenceComplete&&
   <section style={{
    ...panel,
    background:'#fff7ed'
   }}>
    <strong>Incomplete contribution evidence</strong>
    <p>
     {report.total.contributionEvidenceMissing}
     {' employee records lack employer contribution '}
     snapshots. Reported employer costs are incomplete.
    </p>
   </section>
  }

  {report&&tab==='Summary'&&<>

   <div style={{
    display:'grid',
    gridTemplateColumns:
     "repeat(auto-fit,minmax(min(100%,220px),1fr))",
    gap:16
   }}>

    {[
     ['Gross earnings','grossPaisa'],
     ['Employee deductions','deductionPaisa'],
     ['Net salaries','netPaisa'],
     ['Sales commissions','commissionPaisa'],
     ['Income tax','incomeTaxPaisa'],
     ['Employer contributions','employerContributionPaisa'],
     ['Employer payroll cost','employerCostPaisa']
    ].map(([label,key])=>
     <section data-wf-u2-panel="true" key={key} style={panel}>
      <div>{label}</div>
      <h2>PKR {money(report.total[key])}</h2>
     </section>
    )}
   </div>

   <section data-wf-u2-panel="true" style={panel}>
    <h2>Statutory contribution breakdown</h2>

    <div data-wf-u2-tablewrap="true"><table data-wf-u2-table="true" style={{
     width:'100%',
     borderCollapse:'collapse'
    }}>
     <thead>
      <tr>
       <th style={cell}>Category</th>
       <th style={cell}>Employee</th>
       <th style={cell}>Employer</th>
      </tr>
     </thead>

     <tbody>
      {[
       ['EOBI','employeeEobiPaisa','employerEobiPaisa'],
       ['SESSI','employeeSessiPaisa','employerSessiPaisa'],
       ['Provident fund',
        'employeeProvidentFundPaisa',
        'employerProvidentFundPaisa']
      ].map(([label,employee,employer])=>
       <tr key={label}>
        <td style={cell}>{label}</td>
        <td style={cell}>
         {money(report.total[employee])}
        </td>
        <td style={cell}>
         {money(report.total[employer])}
        </td>
       </tr>
      )}
     </tbody>
    </table></div>
   </section>

  </>}

  {report&&tab==='Employee Register'&&
   <section data-wf-u2-panel="true" style={panel}>

    <h2>Employee compensation register</h2>

    <div style={{
     display:'flex',
     flexWrap:'wrap',
     gap:10,
     marginBottom:16
    }}>

     <input style={field}
      placeholder="Search employee"
      value={search}
      onChange={e=>setSearch(e.target.value)}
     />

     <select style={field}
      value={location}
      onChange={e=>setLocation(e.target.value)}
     >
      <option value="">All locations</option>
      {locations.map(l=>
       <option key={l.locationId}
        value={l.locationId}
       >{l.locationName}</option>
      )}
     </select>

     <button style={button}
      onClick={exportEmployees}
     >Export confidential CSV</button>

    </div>

    <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

     <table data-wf-u2-table="true" style={{
      width:'100%',
      borderCollapse:'collapse'
     }}>

      <thead>
       <tr>
        <th style={cell}>Employee</th>
        <th style={cell}>Location</th>
        {columns.map(c=>
         <th key={c[0]} style={cell}>{c[1]}</th>
        )}
        <th style={cell}>Evidence</th>
       </tr>
      </thead>

      <tbody>
       {employees.map(e=>
        <tr key={e.employeeId}>
         <td style={cell}>
          {e.employeeNumber} - {e.employeeName}
         </td>
         <td style={cell}>
          {locationName(e.locationId)}
         </td>

         {columns.map(c=>
          <td key={c[0]} style={cell}>
           {money(e[c[0]])}
          </td>
         )}

         <td style={cell}>
          <button style={button}
           onClick={()=>setSelected(e)}
          >View evidence</button>

          {e.contributionEvidenceMissing&&
           <p>Contribution evidence missing</p>
          }
         </td>
        </tr>
       )}
      </tbody>
     </table>
    </div>

    <p>{employees.length} employee records</p>

   </section>
  }

  {report&&tab==='Location Costs'&&
   <section data-wf-u2-panel="true" style={panel}>

    <h2>Payroll costs by location</h2>

    <button style={button}
     onClick={exportLocations}
    >Export location cost CSV</button>

    <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>
     <table data-wf-u2-table="true" style={{
      width:'100%',
      borderCollapse:'collapse'
     }}>
      <thead>
       <tr>
        {[
         'Location',
         'Employees',
         'Gross earnings',
         'Net salaries',
         'Employer contributions',
         'Employer cost',
         'Missing evidence'
        ].map(h=>
         <th key={h} style={cell}>{h}</th>
        )}
       </tr>
      </thead>

      <tbody>
       {locations.map(l=>
        <tr key={l.locationId}>
         <td style={cell}>{l.locationName}</td>
         <td style={cell}>{l.employees}</td>
         <td style={cell}>{money(l.grossPaisa)}</td>
         <td style={cell}>{money(l.netPaisa)}</td>
         <td style={cell}>
          {money(l.employerContributionPaisa)}
         </td>
         <td style={cell}>
          {money(l.employerCostPaisa)}
         </td>
         <td style={cell}>
          {l.contributionEvidenceMissing}
         </td>
        </tr>
       )}
      </tbody>
     </table>
    </div>
   </section>
  }

  {tab==='Version Comparison'&&
   <section data-wf-u2-panel="true" style={panel}>

    <h2>Historical payroll version comparison</h2>

    <p>
     Compare two sealed draft versions of the
     same payroll period. Differences are
     evidence only, not authorized corrections.
    </p>

    <select style={field}
     value={previousId}
     onChange={e=>{
      setPreviousId(e.target.value);
      setComparison(null);
     }}
    >
     <option value="">Select earlier version</option>

     {runs.filter(r=>{

      const current=runs.find(x=>x.id===runId);

      return current&&
       r.periodId===current.periodId&&
       r.version<current.version;

     }).map(r=>
      <option key={r.id} value={r.id}>
       {runLabel(r)}
      </option>
     )}
    </select>

    {' '}

    <button style={button}
     disabled={!previousId||busy}
     onClick={compare}
    >Compare versions</button>

    {comparison&&<>

     <p>
      Version {comparison.previous.version}
      {' to version '}
      {comparison.current.version}
     </p>

     <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>
      <table data-wf-u2-table="true" style={{
       width:'100%',
       borderCollapse:'collapse'
      }}>

       <thead>
        <tr>
         {[
          'Employee',
          'Change',
          'Gross difference',
          'Deduction difference',
          'Net difference',
          'Employer contribution difference',
          'Employer cost difference',
          'Evidence complete'
         ].map(h=>
          <th key={h} style={cell}>{h}</th>
         )}
        </tr>
       </thead>

       <tbody>
        {comparison.changes.map((e:Row)=>
         <tr key={e.employeeId}>
          <td style={cell}>
           {e.employeeNumber} - {e.employeeName}
          </td>
          <td style={cell}>{e.changeType}</td>
          <td style={cell}>{money(e.grossPaisa)}</td>
          <td style={cell}>
           {money(e.deductionPaisa)}
          </td>
          <td style={cell}>{money(e.netPaisa)}</td>
          <td style={cell}>
           {money(e.employerContributionPaisa)}
          </td>
          <td style={cell}>
           {money(e.employerCostPaisa)}
          </td>
          <td style={cell}>
           {e.contributionEvidenceComplete?'YES':'NO'}
          </td>
         </tr>
        )}
       </tbody>

      </table>
     </div>

     {!comparison.changes.length&&
      <p>No monetary differences detected.</p>
     }

    </>}
   </section>
  }

  {selected&&
   <section data-wf-u2-panel="true" style={panel}>

    <button style={button}
     onClick={()=>setSelected(null)}
    >Close evidence</button>

    <h2>{selected.employeeName}</h2>

    <h3>Statutory calculation evidence</h3>
    <pre style={{
     whiteSpace:'pre-wrap',
     overflowWrap:'anywhere'
    }}>
     {JSON.stringify(
      selected.statutoryPolicyEvidence,null,2
     )}
    </pre>

    <h3>Commission calculation evidence</h3>
    <pre style={{
     whiteSpace:'pre-wrap',
     overflowWrap:'anywhere'
    }}>
     {JSON.stringify(
      selected.commissionEvidence,null,2
     )}
    </pre>

    <h3>Employer contribution evidence</h3>
    <pre style={{
     whiteSpace:'pre-wrap',
     overflowWrap:'anywhere'
    }}>
     {JSON.stringify(
      selected.employerContributionEvidence,null,2
     )}
    </pre>

   </section>
  }

 </main>;
}
