'use client';
import TaskViews from '../TaskViews';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:12,
 padding:20,
 marginBottom:16
};

const field={
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:6,
 width:'100%',
 boxSizing:'border-box' as const
};

const button={
 background:'#0f766e',
 color:'#fff',
 padding:'10px 16px',
 border:0,
 borderRadius:6,
 cursor:'pointer'
};

const grid={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",
 gap:12
};

async function api(
 path:string,
 body?:Row,
 method='POST'
){
 const response=await fetch('/api/v1/hr/administration/'+path,{
  method:body===undefined?'GET':method,
  credentials:'same-origin',
  cache:'no-store',
  headers:{'Content-Type':'application/json'},
  ...(body===undefined?{}:{body:JSON.stringify(body)})
 });

 const result=await response.json().catch(()=>({}));

 if(!response.ok){
  throw new Error(
   Array.isArray(result.message)
    ?result.message.join('; ')
    :result.message||`HTTP ${response.status}`
  );
 }

 return result;
}

export default function WorkforceAdministration(){

 const [data,setData]=useState<Row|null>(null);
 const [tab,setTab]=useState('Probation');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');

 const [employeeId,setEmployeeId]=useState('');
 const [decision,setDecision]=useState('CONFIRMED');
 const [extensionUntil,setExtensionUntil]=useState('');
 const [reason,setReason]=useState('');

 const [changeType,setChangeType]=useState('PROMOTION');
 const [designationId,setDesignationId]=useState('');
 const [locationId,setLocationId]=useState('');

 const [organizationType,setOrganizationType]=useState('departments');
 const [organizationId,setOrganizationId]=useState('');
 const [organizationName,setOrganizationName]=useState('');
 const [organizationActive,setOrganizationActive]=useState(true);

 const [documents,setDocuments]=useState<Row[]>([]);
 const [documentType,setDocumentType]=useState('CONTRACT');
 const [file,setFile]=useState<File|null>(null);
 const [history,setHistory]=useState<Row|null>(null);

 async function load(){
  setData(await api('workspace'));
 }

 useEffect(()=>{
  load().catch(e=>setError(e.message));
 },[]);

 async function run(fn:()=>Promise<void>){
  if(busy)return;
  setBusy(true);
  setError('');
  setMessage('');

  try{
   await fn();
   setMessage('Operation completed.');
  }catch(e){
   setError(e instanceof Error?e.message:'Operation failed');
  }finally{
   setBusy(false);
  }
 }

 function resetEmployee(value:string){
  setEmployeeId(value);
  setDocuments([]);
  setHistory(null);
  setFile(null);
  setReason('');
 }

 if(!data){
  return <main data-wf-u2-page="admin/hr/administration" style={{padding:24}}>
   <h1 data-wf-u2-title="true">Workforce administration</h1>
<a
 href="/admin/hr/performance"
 style={{
  display:'inline-block',
  margin:'10px 12px 10px 0',
  padding:'10px 15px',
  background:'#0f766e',
  color:'#fff',
  borderRadius:7,
  textDecoration:'none'
 }}
>
 Performance management and HR analytics
</a>
   <p>
    <a href="/admin/hr/employee-accounts">
     Employee account administration
    </a>
   </p>

   <p>{error||'Loading workspace...'}</p>
   <a href="/admin/hr/login">HR sign-in</a>
  </main>;
 }

 const employee=data.employees.find(
  (e:Row)=>e.id===employeeId
 );

 const tabs=[
  'Probation',
  'Secure documents',
  ...(data.isAdmin
   ?['Organization','Employment changes','History']
   :[])
 ];

 function employeeSelector(){
  return (
   <select style={field}
    disabled={busy}
    value={employeeId}
    onChange={e=>resetEmployee(e.target.value)}>
    <option value="">Select employee</option>
    {data?.employees.map((e:Row)=>(
     <option key={e.id} value={e.id}>
      {e.employeeNumber} - {e.fullName} - {e.status}
     </option>
    ))}
   </select>
  );
 }

 return (
  <main data-wf-u2-page="admin/hr/administration" style={{
   minHeight:'100vh',
   padding:24,
   background:'#f1f5f9',
   color:'#0f172a'
  }}>

   <header data-wf-u2-heading="true" style={panel}>
    <nav data-wf-u2-redundant-nav="true" style={{display:'flex',gap:18,flexWrap:'wrap'}}>
     <a href="/admin/hr">Employee management</a>
     <a href="/admin/hr/lifecycle">Recruitment and lifecycle</a>
    </nav>

    <h1 data-wf-u2-title="true">Workforce administration</h1>
    <p>Organization, employment decisions and protected records.</p>

    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
     {tabs.map(name=>(
      <button data-wf-u2-tab="true" data-wf-u2-active={tab===name} aria-pressed={tab===name} key={name}
       disabled={busy}
       style={{
        ...button,
        background:tab===name?'#0f766e':'#475569'
       }}
       onClick={()=>{
        setTab(name);
        resetEmployee('');
       }}>
       {name}
      </button>
     ))}
    </div>
   </header>

   {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}
   {message&&<p role="status" style={{color:'#047857'}}>{message}</p>}

   {tab==='Probation'&&(
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Formal probation review</h2>
     <div style={grid}>
      <label>Employee{employeeSelector()}</label>
      <label>Decision
       <select style={field}
        value={decision}
        onChange={e=>setDecision(e.target.value)}>
        <option value="CONFIRMED">Confirm employment</option>
        <option value="EXTENDED">Extend probation</option>
       </select>
      </label>

      {decision==='EXTENDED'&&(
       <label>Extended until
        <input type="date" style={field}
         value={extensionUntil}
         onChange={e=>setExtensionUntil(e.target.value)}/>
       </label>
      )}
     </div>

     <label>Review reason
      <textarea style={field}
       value={reason}
       onChange={e=>setReason(e.target.value)}/>
     </label>

     <button style={button}
      disabled={busy||employee?.status!=='PROBATION'}
      onClick={()=>run(async()=>{
       await api('probation/'+employeeId,{
        decision,extensionUntil,reason,
        expectedUpdatedAt:employee.updatedAt
       });
       setReason('');
       await load();
      })}>
      Record probation decision
     </button>
    </section>
   )}

   {tab==='Organization'&&data.isAdmin&&(
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Organization administration</h2>

     <div style={grid}>
      <label>Record type
       <select style={field}
        value={organizationType}
        onChange={e=>{
         setOrganizationType(e.target.value);
         setOrganizationId('');
         setOrganizationName('');
        }}>
        <option value="departments">Department</option>
        <option value="designations">Designation</option>
       </select>
      </label>

      <label>Organization record
       <select style={field}
        value={organizationId}
        onChange={e=>{
         const row=data[organizationType].find(
          (r:Row)=>r.id===e.target.value
         );
         setOrganizationId(e.target.value);
         setOrganizationName(row?.name||'');
         setOrganizationActive(row?.active===true);
        }}>
        <option value="">Select record</option>
        {data[organizationType].map((r:Row)=>(
         <option key={r.id} value={r.id}>
          {r.name} - {r.active?'Active':'Inactive'}
         </option>
        ))}
       </select>
      </label>

      <label>Name
       <input style={field}
        value={organizationName}
        onChange={e=>setOrganizationName(e.target.value)}/>
      </label>

      <label>Status
       <select style={field}
        value={organizationActive?'ACTIVE':'INACTIVE'}
        onChange={e=>setOrganizationActive(
         e.target.value==='ACTIVE'
        )}>
        <option value="ACTIVE">Active</option>
        <option value="INACTIVE">Inactive</option>
       </select>
      </label>
     </div>

     <button style={button}
      disabled={busy||!organizationId}
      onClick={()=>run(async()=>{
       await api(
        organizationType+'/'+organizationId,
        {
         name:organizationName,
         active:organizationActive
        },
        'PATCH'
       );
       await load();
      })}>
      Save organization record
     </button>
    </section>
   )}

   {tab==='Employment changes'&&data.isAdmin&&(
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Employment change authorization</h2>

     <div style={grid}>
      <label>Employee{employeeSelector()}</label>
      <label>Change type
       <select style={field}
        value={changeType}
        onChange={e=>setChangeType(e.target.value)}>
        <option value="PROMOTION">Promotion / designation change</option>
        <option value="TRANSFER">Workplace transfer</option>
       </select>
      </label>

      {changeType==='PROMOTION'?(
       <label>New designation
        <select style={field}
         value={designationId}
         onChange={e=>setDesignationId(e.target.value)}>
         <option value="">Select designation</option>
         {data.designations.filter(
          (r:Row)=>r.active
         ).map((r:Row)=>(
          <option key={r.id} value={r.id}>{r.name}</option>
         ))}
        </select>
       </label>
      ):(
       <label>Destination workplace
        <select style={field}
         value={locationId}
         onChange={e=>setLocationId(e.target.value)}>
         <option value="">Select workplace</option>
         {data.locations.map((r:Row)=>(
          <option key={r.id} value={r.id}>{r.name}</option>
         ))}
        </select>
       </label>
      )}
     </div>

     <label>Reason
      <textarea style={field}
       value={reason}
       onChange={e=>setReason(e.target.value)}/>
     </label>

     <p>
      A workplace transfer changes the employee and the linked single-workplace account together. The existing role must be valid at the destination; resolve current or future rosters, leave, open POS shifts and offline authorizations first. Historical assignments remain unchanged.
     </p>

     <button style={button}
      disabled={busy||!employee}
      onClick={()=>run(async()=>{
       await api('employment-change/'+employeeId,{
        changeType,designationId,locationId,reason,
        expectedUpdatedAt:employee.updatedAt
       });
       setReason('');
       await load();
      })}>
      Authorize employment change
     </button>
    </section>
   )}

   {tab==='Secure documents'&&(
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Protected employee documents</h2>

     {!data.confidentialEnabled&&(
      <p>Server encryption configuration is required.</p>
     )}

     {employeeSelector()}

     <button style={button}
      disabled={busy||!employeeId}
      onClick={()=>run(async()=>{
       setDocuments(await api('documents/'+employeeId));
      })}>
      Load document register
     </button>

     <div style={{...grid,marginTop:20}}>
      <label>Document type
       <select style={field}
        value={documentType}
        onChange={e=>setDocumentType(e.target.value)}>
        {[
         'CNIC','CONTRACT','EDUCATION',
         'EXPERIENCE','BANK_VERIFICATION','OTHER'
        ].map(name=><option key={name}>{name}</option>)}
       </select>
      </label>

      <label>Document file
       <input key={employeeId}
        style={field}
        type="file"
        accept="image/jpeg,image/png"
        disabled={busy}
        onChange={e=>setFile(e.target.files?.[0]||null)}/>
      </label>
     </div>

     <p>
      Initial storage limit: 40,000 bytes per JPEG or PNG.
      Files are encrypted before database storage.
     </p>

     <button style={button}
      disabled={
       busy||!file||!employeeId||
       !data.confidentialEnabled
      }
      onClick={()=>run(async()=>{
       if(!file)return;

       if(file.size>40000){
        throw new Error('File exceeds 40,000 bytes');
       }

       const bytes=new Uint8Array(await file.arrayBuffer());
       let binary='';

       for(const byte of bytes){
        binary+=String.fromCharCode(byte);
       }

       await api('documents/'+employeeId,{
        documentType,
        content:btoa(binary)
       });

       setFile(null);
       setDocuments(await api('documents/'+employeeId));
      })}>
      Upload encrypted document
     </button>

     {documents.map(row=>(
      <div key={row.id} style={{
       padding:12,borderBottom:'1px solid #e2e8f0'
      }}>
       <strong>{row.documentType}</strong>
       <p>{row.byteLength} bytes</p>

       <button style={button}
        disabled={busy||!data.confidentialEnabled}
        onClick={()=>run(async()=>{
         const result=await api(
          'documents/download/'+row.id
         );

         const binary=atob(result.content);
         const bytes=Uint8Array.from(
          binary,c=>c.charCodeAt(0)
         );

         const url=URL.createObjectURL(
          new Blob([bytes],{
           type:'application/octet-stream'
          })
         );

         const a=document.createElement('a');
         a.href=url;
         a.download=result.filename;
         a.click();

         setTimeout(()=>URL.revokeObjectURL(url),1000);
        })}>
        Download protected document
       </button>
      </div>
     ))}
    </section>
   )}

   {tab==='History'&&data.isAdmin&&(
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Employment decision history</h2>

     {employeeSelector()}

     <button style={button}
      disabled={busy||!employeeId}
      onClick={()=>run(async()=>{
       setHistory(await api('history/'+employeeId));
      })}>
      Load decision history
     </button>

     {history&&<>
   <TaskViews label="Decision history" busy={busy} views={{
    'Probation reviews':<>
      <h3>Probation reviews</h3>
      {history.probation.map((r:Row)=>(
       <article key={r.id}>
        <strong>{r.decision}</strong>
        <p>{r.reason}</p>
        <p>{new Date(r.createdAt).toLocaleString()}</p>
       </article>
      ))}
    </>,
    'Employment changes':<>
      <h3>Employment changes</h3>
      {history.changes.map((r:Row)=>(
       <article key={r.id}>
        <strong>{r.changeType}</strong>
        <p>{r.reason}</p>
        <p>{new Date(r.createdAt).toLocaleString()}</p>
        <details>
         <summary>Previous and updated employment record</summary>
         <pre style={{overflowX:'auto'}}>
          {JSON.stringify({
           before:r.before,after:r.after
          },null,2)}
         </pre>
        </details>
       </article>
      ))}
    </>,
   }}/>
     </>}
    </section>
   )}

   <footer style={{color:'#64748b',padding:12}}>
    Walkify workforce administration.
    Attendance and payroll are separate modules.
   </footer>

  </main>
 );
}
