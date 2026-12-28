'use client';
import TaskViews from '../TaskViews';
import {RecordWorkspace} from '../../RecordWorkspace';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:12,
 padding:20,
 marginBottom:16
};

const input={
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:6,
 width:'100%',
 boxSizing:'border-box' as const
};

const button={
 padding:'10px 16px',
 border:0,
 borderRadius:6,
 background:'#0f766e',
 color:'#fff',
 cursor:'pointer'
};

const grid={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,200px),1fr))",
 gap:12
};

const emptyProfile={
 cnic:'',
 address:'',
 emergencyName:'',
 emergencyPhone:'',
 bankName:'',
 bankAccount:''
};

async function api(
 path:string,
 body?:Row,
 method='POST'
){
 const response=await fetch('/api/v1/hr/lifecycle/'+path,{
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

export default function LifecycleWorkspace(){

 const [session,setSession]=useState<Row|null>(null);
 const [data,setData]=useState<Row>({
  employees:[],locations:[],vacancies:[],
  candidates:[],tasks:[]
 });

 const [tab,setTab]=useState('Overview');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');

 const [vacancy,setVacancy]=useState({
  title:'',locationId:'',openings:1
 });

 const [candidate,setCandidate]=useState({
  vacancyId:'',fullName:'',email:'',phone:''
 });

 const [decision,setDecision]=useState({
  candidateId:'',status:'',
  interviewAt:'',employeeId:''
 });

 const [task,setTask]=useState({
  employeeId:'',phase:'ONBOARDING',
  title:'',dueDate:''
 });

 const [employeeId,setEmployeeId]=useState('');
 const [loadedProfileId,setLoadedProfileId]=useState('');
 const [profile,setProfile]=useState({...emptyProfile});
 const [documents,setDocuments]=useState<Row[]>([]);
 const [documentType,setDocumentType]=useState('CONTRACT');
 const [reference,setReference]=useState('');
 const [clearance,setClearance]=useState<Row|null>(null);
 const [events,setEvents]=useState<Row[]>([]);

 async function load(){
  const s=await api('session');
  const rows=await api('workspace');
  setSession(s);
  setData(rows);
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

 function employeeName(id:string){
  const employee=data.employees.find((e:Row)=>e.id===id);
  return employee
   ?employee.employeeNumber+' - '+employee.fullName
   :id;
 }

 function employeeOptions(){
  return data.employees.map((e:Row)=>(
   <option key={e.id} value={e.id}>
    {e.employeeNumber} - {e.fullName}
   </option>
  ));
 }

 function changeEmployee(value:string){
  setEmployeeId(value);
  setLoadedProfileId('');
  setProfile({...emptyProfile});
  setDocuments([]);
  setReference('');
  setClearance(null);
 }

 if(!session){
  return <main data-wf-u2-page="admin/hr/lifecycle" style={{padding:30}}>
   <h1 data-wf-u2-title="true">HR lifecycle management</h1>
   <p>{error||'Loading workspace...'}</p>
   <a href="/admin/hr/login">HR sign-in</a>
  </main>;
 }

 const canManage=session.canManage===true;

 const tabs=[
  'Overview','Recruitment','Onboarding','Offboarding',
  ...(canManage?['Confidential records']:[]),
  ...(session.roles.includes('SUPER_ADMIN')?['Activity']:[])
 ];

 return (
  <main data-wf-u2-page="admin/hr/lifecycle" style={{
   padding:24,
   background:'#f1f5f9',
   minHeight:'100vh',
   color:'#0f172a'
  }}>

   <header data-wf-u2-heading="true" style={panel}>
    <nav data-wf-u2-redundant-nav="true" style={{display:'flex',gap:18,flexWrap:'wrap'}}>
     <a href="/admin/hr">Employee management</a>
     <a href="/admin/hr/administration">Workforce administration</a>
    </nav>
    <h1 data-wf-u2-title="true">Employee lifecycle management</h1>
    <p>
     Recruitment, onboarding, employee records and
     employment clearance.
    </p>
    <div style={{
     display:'flex',gap:8,flexWrap:'wrap'
    }}>
     {tabs.map(name=>(
      <button data-wf-u2-tab="true" data-wf-u2-active={tab===name} aria-pressed={tab===name}
       key={name}
       style={{
        ...button,
        background:tab===name?'#0f766e':'#475569'
       }}
       onClick={()=>{
        setTab(name);
        changeEmployee('');
       }}
      >
       {name}
      </button>
     ))}
    </div>
   </header>

   {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}
   {message&&<p style={{color:'#047857'}}>{message}</p>}

   {tab==='Overview'&&(
    <section style={grid}>
     {[
      ['Employees',data.employees.length],
      ['Open vacancies',data.vacancies.filter(
       (r:Row)=>r.status==='OPEN'
      ).length],
      ['Candidates',data.candidates.length],
      ['Pending onboarding',data.tasks.filter(
       (r:Row)=>r.phase==='ONBOARDING'&&r.status==='PENDING'
      ).length],
      ['Pending offboarding',data.tasks.filter(
       (r:Row)=>r.phase==='OFFBOARDING'&&r.status==='PENDING'
      ).length]
     ].map(([name,value])=>(
      <div data-wf-u2-panel="true" key={name} style={panel}>
       <p>{name}</p>
       <h2>{value}</h2>
      </div>
     ))}
    </section>
   )}

   {tab==='Recruitment'&&<>
   <TaskViews label="Recruitment" busy={busy} views={{
    'Vacancies':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Vacancy register</h2>
     {data.vacancies.map((r:Row)=>(
      <div key={r.id} style={{padding:12,borderBottom:'1px solid #ddd'}}>
       <strong>{r.title}</strong>
       <p>{r.openings} openings - {r.status}</p>
       {canManage&&r.status==='OPEN'&&(
        <button style={button} disabled={busy}
         onClick={()=>run(async()=>{
          await api('vacancies/'+r.id,{status:'CLOSED'},'PATCH');
          await load();
         })}>
         Close vacancy
        </button>
       )}
      </div>
     ))}
    </section>
    </>,
    'New vacancy':(canManage)&&<>
    {canManage&&<section data-wf-u2-panel="true" style={panel}>
     <h2>Create vacancy</h2>
     <div style={grid}>
      <input style={input} placeholder="Job title"
       value={vacancy.title}
       onChange={e=>setVacancy({...vacancy,title:e.target.value})}/>
      <select style={input} value={vacancy.locationId}
       onChange={e=>setVacancy({...vacancy,locationId:e.target.value})}>
       <option value="">Select workplace</option>
       {data.locations.map((r:Row)=>(
        <option key={r.id} value={r.id}>{r.name}</option>
       ))}
      </select>
      <input style={input} type="number" min={1}
       value={vacancy.openings}
       onChange={e=>setVacancy({
        ...vacancy,openings:Number(e.target.value)
       })}/>
     </div>
     <button style={button} disabled={busy}
      onClick={()=>run(async()=>{
       await api('vacancies',vacancy);
       setVacancy({title:'',locationId:'',openings:1});
       await load();
      })}>
      Create vacancy
     </button>
    </section>}
    </>,
    'Register candidate':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Register candidate</h2>
     <div style={grid}>
      <select style={input} value={candidate.vacancyId}
       onChange={e=>setCandidate({
        ...candidate,vacancyId:e.target.value
       })}>
       <option value="">Select vacancy</option>
       {data.vacancies.filter(
        (r:Row)=>r.status==='OPEN'
       ).map((r:Row)=>(
        <option key={r.id} value={r.id}>{r.title}</option>
       ))}
      </select>
      {['fullName','email','phone'].map(key=>(
       <input key={key} style={input} placeholder={key}
        value={candidate[key as keyof typeof candidate]}
        onChange={e=>setCandidate({
         ...candidate,[key]:e.target.value
        })}/>
      ))}
     </div>
     <button style={button} disabled={busy}
      onClick={()=>run(async()=>{
       await api('candidates',candidate);
       setCandidate({
        vacancyId:'',fullName:'',email:'',phone:''
       });
       await load();
      })}>
      Register candidate
     </button>
    </section>
    </>,
    'Candidates':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Candidate pipeline</h2>
     {data.candidates.map((r:Row)=>(
      <div key={r.id} style={{padding:12,borderBottom:'1px solid #ddd'}}>
       <strong>{r.fullName}</strong>
       <p>{r.status} - {r.email||'No email'}</p>
       {r.interviewAt&&(
        <p>Interview: {new Date(r.interviewAt).toLocaleString()}</p>
       )}
       {canManage&&(
        <button style={button}
         onClick={()=>setDecision({
          candidateId:r.id,status:'',
          interviewAt:'',employeeId:''
         })}>
         Update recruitment stage
        </button>
       )}
      </div>
     ))}

     {canManage&&decision.candidateId&&(
      <RecordWorkspace title="Recruitment decision" busy={busy}
       subtitle={data.candidates.find((r:Row)=>r.id===decision.candidateId)?.fullName}
       feedback={error?<p role="alert">{error}</p>:null}
       onBack={()=>setDecision({candidateId:'',status:'',interviewAt:'',employeeId:''})}>
       <select style={input} value={decision.status}
        onChange={e=>setDecision({
         ...decision,status:e.target.value
        })}>
        <option value="">Select decision</option>
        {[
         'SHORTLISTED','INTERVIEW','SELECTED',
         'HIRED','REJECTED','WITHDRAWN'
        ].map(s=><option key={s}>{s}</option>)}
       </select>

       {decision.status==='INTERVIEW'&&(
        <input style={input} type="datetime-local"
         value={decision.interviewAt}
         onChange={e=>setDecision({
          ...decision,interviewAt:e.target.value
         })}/>
       )}

       {decision.status==='HIRED'&&(
        <select style={input} value={decision.employeeId}
         onChange={e=>setDecision({
          ...decision,employeeId:e.target.value
         })}>
         <option value="">Select registered employee</option>
         {employeeOptions()}
        </select>
       )}

       <button style={button} disabled={busy}
        onClick={()=>run(async()=>{
         await api(
          'candidates/'+decision.candidateId,
          {
           ...decision,
           interviewAt:decision.interviewAt
            ?new Date(decision.interviewAt).toISOString()
            :null
          },
          'PATCH'
         );
         setDecision({
          candidateId:'',status:'',
          interviewAt:'',employeeId:''
         });
         await load();
        })}>
        Save decision
       </button>
      </RecordWorkspace>
     )}
    </section>
    </>,
   }}/>
   </>}

   {(tab==='Onboarding'||tab==='Offboarding')&&<>
   <TaskViews label="Employment tasks" busy={busy} views={{
    'Checklist register':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Checklist register</h2>
     {data.tasks.filter(
      (r:Row)=>r.phase===tab.toUpperCase()
     ).map((r:Row)=>(
      <div key={r.id} style={{padding:12,borderBottom:'1px solid #ddd'}}>
       <strong>{r.title}</strong>
       <p>{employeeName(r.employeeId)} - {r.status}</p>
       {r.dueDate&&<p>Due: {r.dueDate.slice(0,10)}</p>}
       {canManage&&r.status==='PENDING'&&(
        <button style={button} disabled={busy}
         onClick={()=>run(async()=>{
          await api('tasks/'+r.id+'/complete',{},'PATCH');
          await load();
         })}>
         Mark completed
        </button>
       )}
      </div>
     ))}
    </section>
    </>,
    'New task':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>{tab} checklist</h2>
     <div style={grid}>
      <select style={input} value={task.employeeId}
       onChange={e=>setTask({
        ...task,employeeId:e.target.value
       })}>
       <option value="">Select employee</option>
       {employeeOptions()}
      </select>
      <input style={input} placeholder="Checklist task"
       value={task.title}
       onChange={e=>setTask({...task,title:e.target.value})}/>
      <input style={input} type="date" value={task.dueDate}
       onChange={e=>setTask({...task,dueDate:e.target.value})}/>
     </div>

     <button style={button} disabled={busy}
      onClick={()=>run(async()=>{
       await api('tasks',{
        ...task,phase:tab.toUpperCase()
       });
       setTask({...task,title:'',dueDate:''});
       await load();
      })}>
      Add checklist task
     </button>
    </section>
    </>,
    'Clearance':(tab==='Offboarding'&&canManage)&&<>
     <section data-wf-u2-panel="true" style={panel}>
      <h2>Employment clearance review</h2>
      <select style={input} value={employeeId}
       onChange={e=>changeEmployee(e.target.value)}>
       <option value="">Select employee</option>
       {employeeOptions()}
      </select>
      <button style={button} disabled={busy||!employeeId}
       onClick={()=>run(async()=>{
        setClearance(await api('clearance/'+employeeId));
       })}>
       Review clearance
      </button>

      {clearance&&<>
       <p>Checklist tasks: {clearance.taskCount}</p>
       <p>Pending tasks: {clearance.pendingTasks}</p>
       <p>Active direct reports: {clearance.activeDirectReports}</p>
       <p>Account disabled: {clearance.accountDisabled?'Yes':'No'}</p>
       <p>Payroll settlement cases: {clearance.settlementCaseCount??'Unavailable'}</p>
       <p>Employee credit agreements (historical and current): {clearance.creditAgreementCount??'Unavailable'}</p>
       <p>Financial clearance: Not verified automatically. <a href="/admin/hr/payroll/settlements">Review settlements and financial evidence</a>.</p>
       <p>
        Account disabling and final employment closure
        require existing Super Admin controls.
       </p>
      </>}
     </section>
    </>,
   }}/>
   </>}

   {tab==='Confidential records'&&canManage&&(
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Confidential employee records</h2>

     {!session.confidentialEnabled&&(
      <p>Encrypted storage requires server configuration.</p>
     )}

     <select style={input} value={employeeId}
      onChange={e=>changeEmployee(e.target.value)}>
      <option value="">Select employee</option>
      {employeeOptions()}
     </select>

     <button style={button}
      disabled={busy||!employeeId||!session.confidentialEnabled}
      onClick={()=>run(async()=>{
       const result=await api('profiles/'+employeeId);
       setProfile({...emptyProfile,...result.profile});
       setDocuments(result.documents);
       setLoadedProfileId(employeeId);
      })}>
      Open confidential profile
     </button>

     {loadedProfileId===employeeId&&employeeId&&<>
      <div style={{...grid,marginTop:16}}>
       {Object.keys(emptyProfile).map(key=>(
        <label key={key}>
         {key}
         <input style={input}
          autoComplete="off"
          value={profile[key as keyof typeof profile]||''}
          onChange={e=>setProfile({
           ...profile,[key]:e.target.value
          })}/>
        </label>
       ))}
      </div>

      <button style={button} disabled={busy}
       onClick={()=>run(async()=>{
        await api('profiles/'+employeeId,profile);
       })}>
       Save encrypted profile
      </button>

      <h3>Document register</h3>

      <select style={input} value={documentType}
       onChange={e=>setDocumentType(e.target.value)}>
       {[
        'CNIC','CONTRACT','EDUCATION','EXPERIENCE',
        'BANK_VERIFICATION','OTHER'
       ].map(s=><option key={s}>{s}</option>)}
      </select>

      <input style={input}
       placeholder="Protected document register reference"
       value={reference}
       onChange={e=>setReference(e.target.value)}/>

      <button style={button} disabled={busy}
       onClick={()=>run(async()=>{
        await api('documents/'+employeeId,{
         documentType,reference
        });
        setReference('');
        const result=await api('profiles/'+employeeId);
        setDocuments(result.documents);
       })}>
       Register document reference
      </button>

      {documents.map(r=>(
       <p key={r.id}>{r.documentType}: {r.reference}</p>
      ))}

      <p>
       Document references only. File uploads are not enabled.
      </p>
     </>}
    </section>
   )}

   {tab==='Activity'&&session.roles.includes('SUPER_ADMIN')&&(
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Lifecycle activity register</h2>
     <button style={button} disabled={busy}
      onClick={()=>run(async()=>{
       setEvents(await api('events'));
      })}>
      Load activity
     </button>

     {events.map(r=>(
      <p key={r.id}>
       {new Date(r.createdAt).toLocaleString()} -
       {r.actor?.name} - {r.entityType} - {r.action}
      </p>
     ))}
    </section>
   )}

  </main>
 );
}
