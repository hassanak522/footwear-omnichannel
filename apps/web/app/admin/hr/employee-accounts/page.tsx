'use client';
import {RecordWorkspace} from '../../RecordWorkspace';

import OperationalTable from '../../OperationalTable';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel={
 background:'#fff',
 border:'1px solid #dbe3ed',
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
 padding:'10px 16px',
 background:'#0f766e',
 color:'#fff',
 border:0,
 borderRadius:6,
 cursor:'pointer'
};

async function api(path:string,body?:Row){

 const response=await fetch(
  '/api/v1/hr/employee-accounts/'+path,
  {
   method:body===undefined?'GET':'POST',
   credentials:'same-origin',
   cache:'no-store',
   headers:{'Content-Type':'application/json'},
   ...(body===undefined
    ?{}
    :{body:JSON.stringify(body)})
  }
 );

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

export default function EmployeeAccounts(){

 const [employees,setEmployees]=useState<Row[]>([]);
 const [selectedId,setSelectedId]=useState('');
 const [accountView,setAccountView]=useState('Account');
 const [loadingAudit,setLoadingAudit]=useState(false);
 const [search,setSearch]=useState('');
 const [email,setEmail]=useState('');
 const [password,setPassword]=useState('');
 const [operation,setOperation]=useState('provision');
 const [history,setHistory]=useState<Row[]>([]);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 const selected=employees.find(
  item=>item.id===selectedId
 );

 const dedicated=selected?.user?.roles?.length===1&&
  selected.user.roles[0]?.role?.code==='EMPLOYEE';

 async function load(value=search){

  const result=await api(
   'register?search='+encodeURIComponent(value)
  );

  setEmployees(result.employees??[]);

 }

 useEffect(()=>{

  load('').catch(error=>setError(error.message));

 },[]);

 async function selectEmployee(item:Row){

  setAccountView('Account');setLoadingAudit(true);
  setSelectedId(item.id);
  setEmail(item.user?.email||item.email||'');
  setPassword('');
  setHistory([]);
  setError('');
  setNotice('');

  setOperation(
   !item.user?'provision':
   item.user.status==='DISABLED'?'enable':
   'reset-password'
  );

  try{

   const result=await api(
    'history?employeeId='+encodeURIComponent(item.id)
   );

   setHistory(result.events??[]);

  }catch(error:any){

   setError(error.message);
  }finally{setLoadingAudit(false)}

 }

 async function execute(){

  if(busy||loadingAudit||!selected)return;

  if(operation==='disable'&&
   !window.confirm(
    'Disable this employee account and invalidate existing sessions?'
   )
  )return;

  setBusy(true);
  setError('');
  setNotice('');

  try{

   await api(operation,{
    employeeId:selected.id,
    ...(operation==='provision'?{email}:{}),
    ...(operation==='disable'?{}:{password})
   });

   setPassword('');

   await load();

   const result=await api(
    'history?employeeId='+encodeURIComponent(selected.id)
   );

   setHistory(result.events??[]);

   setNotice('Account operation completed successfully.');

  }catch(error:any){

   setError(error.message);

  }finally{

   setPassword('');
   setBusy(false);

  }

 }

 return (
  <main data-wf-u2-page="admin/hr/employee-accounts" style={{
   maxWidth:1400,
   margin:'0 auto',
   padding:24,
   color:'#172033'
  }}>

   <a href="/admin/hr/administration">
    Back to HR administration
   </a>

   <h1 data-wf-u2-title="true">Employee account administration</h1>

   <p>
    Provision and manage dedicated employee self-service
    accounts. Existing operational accounts are protected.
   </p>

   {error&&<p role="alert" style={{color:'#b91c1c'}}>
    {error}
   </p>}

   {notice&&<p role="status" style={{color:'#166534'}}>
    {notice}
   </p>}

   <section data-wf-u2-panel="true" style={panel}>
    <h2>Employee register</h2>

    <form onSubmit={event=>{
     event.preventDefault();
     load().catch(error=>setError(error.message));
    }}>
     <div style={{
      display:'flex',
      gap:10,
      flexWrap:'wrap'
     }}>
      <input
       style={{...field,flex:1}}
       placeholder="Search employee name or number"
       value={search}
       onChange={event=>setSearch(event.target.value)}
      />
      <button style={button}>Search</button>
     </div>
    </form>

    <div data-wf-u2-tablewrap="true" style={{overflowX:'auto',marginTop:16}}>

 <OperationalTable
  scope="hr-employee-accounts"
  mode="presentation"
  headers={[
   'Employee','Employment','Account email',
   'Account status','Actions'
  ]}
  rows={employees.map(item=>[
   <span>
    {item.fullName}
    <small style={{display:'block'}}>
     {item.employeeNumber}
    </small>
   </span>,
   item.status,
   item.user?.email||'Not provisioned',
   item.user?.status||'UNLINKED',
   <>
          <button
           style={button}
           disabled={busy}
           onClick={()=>selectEmployee(item)}
          >
           Manage
          </button>
         </>
  ])}
 />


     {!employees.length&&<p>No matching employees.</p>}
    </div>

    <small>Up to 200 matching employees are displayed.</small>
   </section>

   {selected&&<RecordWorkspace title={selected.fullName} subtitle={selected.employeeNumber}
    sections={['Account','Audit history']} current={accountView} onSelect={setAccountView}
    busy={busy||loadingAudit} onBack={()=>{setPassword('');setSelectedId('');setHistory([])}}
    feedback={<>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</>}>
    <div hidden={accountView!=='Account'}>
    {selected.user&&!dedicated?(
     <p>
      This employee has an operational account.
      Manage it through the existing Staff Management module.
     </p>
    ):(
     <form onSubmit={event=>{
      event.preventDefault();
      execute();
     }}>

      <div style={{
       display:'grid',
       gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",
       gap:16
      }}>

       <label>
        Operation
        <select
         style={field}
         value={operation}
         onChange={event=>{
          setOperation(event.target.value);
          setPassword('');
         }}
        >
         {!selected.user&&
          <option value="provision">Provision account</option>}

         {dedicated&&
          <option value="reset-password">Reset password</option>}

         {dedicated&&selected.user.status==='ACTIVE'&&
          <option value="disable">Disable account</option>}

         {dedicated&&selected.user.status==='DISABLED'&&
          <option value="enable">Reactivate account</option>}
        </select>
       </label>

       {operation==='provision'&&<label>
        Employee account email
        <input
         style={field}
         type="email"
         required
         value={email}
         onChange={event=>setEmail(event.target.value)}
        />
       </label>}

       {operation!=='disable'&&<label>
        New password
        <input
         style={field}
         type="password"
         autoComplete="new-password"
         required
         minLength={12}
         value={password}
         onChange={event=>setPassword(event.target.value)}
        />
       </label>}

      </div>

      <p>
       Passwords require at least 12 characters, uppercase,
       lowercase, number and symbol.
      </p>

      <button style={button} disabled={busy||loadingAudit}>
       {busy?'Processing...':'Apply account operation'}
      </button>

     </form>
    )}

    </div>
    {accountView==='Audit history'&&<>

    {!history.length&&<p>No account audit records.</p>}

    {history.map(event=>(
     <div key={event.id} style={{
      padding:12,
      borderBottom:'1px solid #e2e8f0'
     }}>
      <strong>{event.action.replace(/_/g,' ')}</strong>
      <div>
       {new Date(event.createdAt).toLocaleString('en-PK',{
        timeZone:'Asia/Karachi'
       })}
      </div>
      <small>Administrator: {event.actorId}</small>
     </div>
    ))}

    </>}</RecordWorkspace>}

  </main>
 );

}
