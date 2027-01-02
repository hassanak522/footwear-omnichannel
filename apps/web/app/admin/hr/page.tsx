'use client';
import TaskViews from './TaskViews';

import {WorkflowTabs} from '../WorkflowNavigation';


import OperationalTable from '../OperationalTable';
import {
 RecordFocusBanner,consumeEmployeeFocus
} from '../EnterpriseRecordFocus';


import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel:React.CSSProperties={
 background:'#fff',
 color:'#172b3a',
 border:'1px solid #e2e8f0',
 borderRadius:12,
 padding:22,
 marginBottom:18
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,210px),1fr))",
 gap:14
};

const input:React.CSSProperties={
 width:'100%',
 padding:10,
 boxSizing:'border-box',
 border:'1px solid #cbd5e1',
 borderRadius:7,
 color:'#172b3a',
 background:'#fff'
};

const button:React.CSSProperties={
 background:'#0f766e',
 color:'#fff',
 border:0,
 borderRadius:7,
 padding:'11px 16px',
 cursor:'pointer',
 fontWeight:600
};

const empty={
 employeeNumber:'',
 fullName:'',
 email:'',
 phone:'',
 joiningDate:'',
 employmentType:'PERMANENT',
 status:'PROBATION',
 departmentId:'',
 designationId:'',
 locationId:'',
 userId:'',
 managerId:'',
 reason:'',
 expectedUpdatedAt:''
};

async function api(
 path:string,
 body?:unknown,
 method='POST'
){

 const response=await fetch('/api/v1/hr/'+path,{
  credentials:'same-origin',
  cache:'no-store',
  ...(body===undefined?{}:{
   method,
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify(body)
  })
 });

 const result=await response.json().catch(()=>null);

 if(!response.ok){
  throw new Error(
   Array.isArray(result?.message)
    ?result.message.join('; ')
    :result?.message??`Request failed (${response.status})`
  );
 }

 return result;

}

function Field({
 label,children
}:{
 label:string;
 children:React.ReactNode;
}){

 return <label style={{
  display:'grid',
  gap:6,
  fontSize:13,
  fontWeight:600
 }}>
  {label}
  {children}
 </label>;

}

export default function HrWorkspace(){

 const [session,setSession]=useState<Row|null>(null);

 const canEdit=session?.capabilities?.canEdit===true;
 const canManageOrganization=
  session?.capabilities?.canManageOrganization===true;
 const canLinkAccounts=
  session?.capabilities?.canLinkAccounts===true;
 const canTransfer=
  session?.capabilities?.canTransfer===true;
 const canCloseEmployment=
  session?.capabilities?.canCloseEmployment===true;
 const canViewHistory=
  session?.capabilities?.canViewHistory===true;
 const [organization,setOrganization]=useState<Row>({});
 const [employees,setEmployees]=useState<Row[]>([]);
 const [total,setTotal]=useState(0);
 const [tab,setTab]=useState('Employees');
 const [form,setForm]=useState({...empty});
 const [editing,setEditing]=useState('');
 const [history,setHistory]=useState<Row[]>([]);
 const [historyName,setHistoryName]=useState('');
 const [department,setDepartment]=useState({code:'',name:''});
 const [designation,setDesignation]=useState({
  departmentId:'',name:''
 });
 const [search,setSearch]=useState('');

 const [employeeFocus,setEmployeeFocus]=useState('');

 useEffect(()=>{
  setEmployeeFocus(consumeEmployeeFocus());
 },[]);
 const [locationFilter,setLocationFilter]=useState('');
 const [unlinked,setUnlinked]=useState(false);
 const [statusFilter,setStatusFilter]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');

 async function load(){

  const s=await api('session');
  setSession(s);

  const [org,register]=await Promise.all([
   api('organization'),
   api('employees')
  ]);

  setOrganization(org);
  setEmployees(register.rows);
  setTotal(register.total);

 }

 useEffect(()=>{
  load().catch(e=>setError(e.message));
 },[]);

 async function execute(operation:()=>Promise<void>){

  if(busy)return;

  setBusy(true);
  setError('');
  setMessage('');

  try{
   await operation();
  }catch(e){
   setError(e instanceof Error?e.message:'Request failed');
  }finally{
   setBusy(false);
  }

 }

 function field(key:keyof typeof empty,value:string){
  setForm(previous=>({...previous,[key]:value}));
 }

 function edit(employee:Row){

  setEditing(employee.id);

  setForm({
   employeeNumber:employee.employeeNumber,
   fullName:employee.fullName,
   email:employee.email??'',
   phone:employee.phone??'',
   joiningDate:employee.joiningDate.slice(0,10),
   employmentType:employee.employmentType,
   status:employee.status,
   departmentId:employee.departmentId,
   designationId:employee.designationId,
   locationId:employee.locationId,
   userId:employee.userId??'',
   managerId:employee.managerId??'',
   reason:'',
   expectedUpdatedAt:employee.updatedAt
  });

  setTab('Employee form');

 }

 const filtered=employees.filter(employee=>{

  if(employeeFocus){
   return employee.id===employeeFocus;
  }

  const matches=[
   employee.employeeNumber,
   employee.fullName,
   employee.department?.name,
   employee.location?.name,employee.location?.code,employee.user?.email,
   employee.designation?.name
  ].join(' ').toLowerCase().includes(search.trim().toLowerCase());

  return matches&&(!unlinked||!employee.user)&&
   (!locationFilter||employee.locationId===locationFilter)&&
   (!statusFilter||employee.status===statusFilter);

 });

 function exportEmployees(){

  const escape=(value:unknown)=>{

   let result=String(value??'');

   if(/^[=+\-@\t\r\n]/.test(result)){
    result="'"+result;
   }

   return '"'+result.replace(/"/g,'""')+'"';

  };

  const rows=[
   [
    'Employee number','Name','Department','Designation',
    'Location','Employment type','Status','Joining date'
   ],
   ...filtered.map(e=>[
    e.employeeNumber,e.fullName,e.department?.name,
    e.designation?.name,e.location?.code,
    e.employmentType,e.status,e.joiningDate.slice(0,10)
   ])
  ];

  const csv=rows.map(r=>r.map(escape).join(',')).join('\r\n');

  const url=URL.createObjectURL(
   new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'})
  );

  const a=document.createElement('a');
  a.href=url;
  a.download='Walkify-Employee-Register.csv';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);

 }

 return <main data-wf-u2-page="admin/hr" style={{
  maxWidth:1500,
  margin:'0 auto',
  padding:24,
  color:'#172b3a'
 }}>

  <header data-wf-u2-heading="true" style={{
   ...panel,
   background:'#172b3a',
   color:'#fff'
  }}>

   <a data-wf-u2-light-text="true" href="/admin" style={{color:'#99f6e4'}}>
    Return to administration
   </a>

   <h1 data-wf-u2-title="true" style={{marginBottom:6}}>
    Human Resources
   </h1>

   <p data-wf-u2-light-text="true" style={{color:'#cbd5e1'}}>
    Walkify workforce management and employee administration
   </p>

   <p style={{display:'flex',gap:18,flexWrap:'wrap'}}>
    <a data-wf-u2-light-text="true" style={{color:'#99f6e4'}} href="/admin/hr/lifecycle">
     Recruitment and lifecycle
    </a>
    <a data-wf-u2-light-text="true" style={{color:'#99f6e4',marginRight:16}} href="/admin/hr/workforce">
 Workforce Management
</a>
<a data-wf-u2-light-text="true" href="/admin/hr/payroll" style={{color:'#99f6e4',marginRight:16}}>
 Salary &amp; Payroll
</a>
<a data-wf-u2-light-text="true" style={{color:'#99f6e4'}} href="/admin/hr/administration">
     Workforce administration
    </a>
    <a data-wf-u2-light-text="true" style={{color:'#99f6e4'}} href="/admin/hr/login">
     HR sign-in
    </a>
   </p>

  </header>

  {error&&<section role="alert" style={{
   ...panel,
   color:'#b91c1c',
   background:'#fef2f2'
  }}>
   {error}
  </section>}

  {message&&<section role="status" style={{
   ...panel,
   color:'#166534',
   background:'#f0fdf4'
  }}>
   {message}
  </section>}

  {!session?<section data-wf-u2-panel="true" style={panel}>

   <h2>HR authorization required</h2>

   <p>Sign in using an authorized HR or Super Administrator account.</p>

   <a href="/admin/hr/login">Open HR sign-in</a>

   <button style={{...button,marginLeft:12}}
    disabled={busy}
    onClick={()=>execute(load)}>
    Retry session
   </button>

  </section>:<>

   {tab==='Employees'&&<>
   <div style={grid}>

    {[
     ['Registered employees',total],
     ['Active in loaded register',employees.filter(
      e=>e.status==='ACTIVE'
     ).length],
     ['On probation in loaded register',employees.filter(
      e=>e.status==='PROBATION'
     ).length],
     ['Departments',organization.departments?.length??0]
    ].map(([label,value])=>
     <section data-wf-u2-panel="true" key={String(label)} style={panel}>
      <div style={{color:'#64748b',fontSize:13}}>
       {label}
      </div>
      <strong style={{fontSize:30}}>{value}</strong>
     </section>
    )}

   </div>
   </>}

   <nav style={{
    display:'flex',
    flexWrap:'wrap',
    gap:8,
    marginBottom:20
   }}>

    <WorkflowTabs
     label="HR workflow"
     value={tab}
     onChange={setTab}
     groups={[
      {label:'Employees',tabs:['Employees','Employee form']},
      {label:'Organization',tabs:canViewHistory?['Organization','Employment history']:['Organization']}
     ]}
    />

    <button style={button}
     disabled={busy}
     onClick={()=>execute(load)}>
     Refresh
    </button>

   </nav>

   {tab==='Employees'&&<section data-wf-u2-panel="true" style={panel}>

    <div className="wf30c-directory-heading">
     <div className="wf30c-heading">
      <span className="wf30c-label">People</span>
      <h2>Employee directory</h2>
     </div>
     <div className="wf30c-count">
      <strong>{employees.length}</strong>
      <span>Records loaded</span>
     </div>
    </div>

    <div style={grid}>

     <input style={input} disabled={!!employeeFocus}
      aria-label="Search employees"
      placeholder="ID, name, email, location or job"
      value={search}
      onChange={e=>setSearch(e.target.value)}/>

     <select style={input}
      aria-label="Filter employees by location" disabled={!!employeeFocus}
      value={locationFilter}
      onChange={e=>setLocationFilter(e.target.value)}>
      <option value="">All locations</option>
      {(organization.locations??[]).map((l:Row)=>
       <option key={l.id} value={l.id}>{l.name}</option>
      )}
     </select>

     <select style={input}
      aria-label="Filter employees by status" disabled={!!employeeFocus}
      value={statusFilter}
      onChange={e=>setStatusFilter(e.target.value)}>
      <option value="">All statuses</option>
      {(session.employmentStatuses??[]).map((s:string)=>
       <option key={s}>{s}</option>
      )}
     </select>

    </div>

    <div style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:12,marginTop:12}}>
     <strong role="status">{filtered.length} of {employees.length} loaded</strong>
     {!employeeFocus&&<label><input type="checkbox" checked={unlinked} onChange={e=>setUnlinked(e.target.checked)}/> Without a linked login</label>}
     <button type="button" disabled={busy} onClick={()=>{
      setSearch('');setStatusFilter('');setLocationFilter('');setUnlinked(false);setEmployeeFocus('');
     }}>Clear filters and focus</button>
    </div>
    <div style={{
     display:'flex',gap:10,margin:'18px 0'
    }}>

     <button style={button}
      onClick={()=>{
       setEditing('');
       setForm({...empty});
       setTab('Employee form');
      }}>
      + Add employee
     </button>

     <button style={button}
      onClick={exportEmployees}>
      Export CSV
     </button>

    </div>

    {total>employees.length&&<p>
     Showing the first {employees.length} employees of {total}.
     Filters and export apply to the loaded register.
    </p>}

    <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>


 <>
  <RecordFocusBanner
   active={Boolean(employeeFocus)}
   matched={filtered.length>0}
   onClear={()=>setEmployeeFocus('')}
  />

  <OperationalTable
   scope="hr-employee-register"
   mode="presentation"
   headers={[
    'Employee ID','Name','Department','Designation',
    'Location','Status','Account','Actions'
   ]}
   rows={filtered.map(employee=>[
    employee.employeeNumber,
    employee.fullName,
    employee.department?.name,
    employee.designation?.name,
    employee.location?.code,
    employee.status,
    employee.user?.email??'No login account',
    <>

          <button
           disabled={!canEdit||['RESIGNED','TERMINATED'].includes(employee.status)}
           onClick={()=>edit(employee)}>
           Edit
          </button>

          <button
           disabled={busy||!canViewHistory}
           onClick={()=>execute(async()=>{

            setHistory(await api(
             'employees/'+employee.id+'/history'
            ));

            setHistoryName(employee.fullName);
            setTab('Employment history');

           })}>
           History
          </button>

         </>
   ])}
  />
 </>


    </div>

    {!filtered.length&&<p>No matching employees.</p>}

   </section>}

   {tab==='Employee form'&&<section data-wf-u2-panel="true" style={panel}>

    <h2>{editing?'Edit employee':'Register employee'}</h2>

    <form onSubmit={e=>{
     e.preventDefault();

     execute(async()=>{

      await api(
       editing?'employees/'+editing:'employees',
       form,
       editing?'PATCH':'POST'
      );

      setEditing('');
      setForm({...empty});
      setMessage('Employee record saved successfully');
      setTab('Employees');

      await load();

     });

    }}>

     <div style={grid}>

      {[
       ['employeeNumber','Employee number'],
       ['fullName','Full name'],
       ['email','Email address'],
       ['phone','Phone number'],
       ['joiningDate','Joining date']
      ].map(([key,label])=>
       <Field key={key} label={label}>
        <input style={input}
         type={key==='joiningDate'?'date':key==='email'?'email':'text'}
         required={['employeeNumber','fullName','joiningDate'].includes(key)}
         disabled={key==='employeeNumber'&&!!editing}
         value={form[key as keyof typeof empty]}
         onChange={e=>field(
          key as keyof typeof empty,e.target.value
         )}/>
       </Field>
      )}

      <Field label="Employment type">
       <select style={input}
        value={form.employmentType}
        onChange={e=>field('employmentType',e.target.value)}>
        {session.employmentTypes.map((type:string)=>
         <option key={type}>{type}</option>
        )}
       </select>
      </Field>

      <Field label="Employment status">
       <select style={input}
        disabled={!editing}
        value={form.status}
        onChange={e=>field('status',e.target.value)}>
        {session.employmentStatuses.filter((status:string)=>
         canCloseEmployment||
         !['RESIGNED','TERMINATED'].includes(status)
        ).map((status:string)=>
         <option key={status}>{status}</option>
        )}
       </select>
      </Field>

      <Field label="Department">
       <select required style={input}
        value={form.departmentId}
        onChange={e=>setForm(previous=>({
         ...previous,
         departmentId:e.target.value,
         designationId:''
        }))}>
        <option value="">Select department</option>
        {(organization.departments??[]).map((d:Row)=>
         <option key={d.id} value={d.id}>{d.name}</option>
        )}
       </select>
      </Field>

      <Field label="Designation">
       <select required style={input}
        value={form.designationId}
        onChange={e=>field('designationId',e.target.value)}>
        <option value="">Select designation</option>
        {(organization.designations??[])
         .filter((d:Row)=>d.departmentId===form.departmentId)
         .map((d:Row)=>
          <option key={d.id} value={d.id}>{d.name}</option>
         )}
       </select>
      </Field>

      <Field label="Workplace">
       <select required style={input}
        disabled={!!editing&&!canTransfer}
        value={form.locationId}
        onChange={e=>field('locationId',e.target.value)}>
        <option value="">Select workplace</option>
        {(organization.locations??[]).map((l:Row)=>
         <option key={l.id} value={l.id}>
          {l.code} - {l.name}
         </option>
        )}
       </select>
      </Field>

      <Field label="Reporting manager">
       <select style={input}
        disabled={!!editing&&!canLinkAccounts}
        value={form.managerId}
        onChange={e=>field('managerId',e.target.value)}>
        <option value="">No reporting manager</option>
        {(organization.managers??[])
         .filter((m:Row)=>m.id!==editing)
         .map((m:Row)=>
          <option key={m.id} value={m.id}>
           {m.employeeNumber} - {m.fullName}
          </option>
         )}
       </select>
      </Field>

      <Field label="Linked Walkify account">
       <select style={input}
        disabled={!canLinkAccounts}
        value={form.userId}
        onChange={e=>field('userId',e.target.value)}>
        <option value="">No login account</option>

        {form.userId&&!(organization.users??[]).some(
         (u:Row)=>u.id===form.userId
        )&&<option value={form.userId}>
         Existing inactive account
        </option>}

        {(organization.users??[])
         .filter((u:Row)=>
          !u.hrEmployee||u.hrEmployee.id===editing
         )
         .map((u:Row)=>
          <option key={u.id} value={u.id}>
           {u.name} - {u.email}
          </option>
         )}
       </select>
      </Field>

     </div>

     <div style={{marginTop:18}}>
      <Field label="Reason / administrative reference">
       <textarea required
        minLength={5}
        maxLength={1000}
        style={input}
        value={form.reason}
        onChange={e=>field('reason',e.target.value)}/>
      </Field>
     </div>

     <p style={{color:'#64748b',fontSize:13}}>
      Employee records do not grant or change application permissions.
      Manage system access through the existing Staff Management module.
     </p>

     <button style={button}
      disabled={busy||(!!editing&&!canEdit)}>
      {busy?'Saving...':'Save employee'}
     </button>

    </form>

   </section>}

   {tab==='Organization'&&<>

   <TaskViews label="Organization setup" busy={busy} views={{
    'Departments':<>
    <section data-wf-u2-panel="true" style={panel}>

     <div className="wf30c-heading">
     <span className="wf30c-label">Organization</span>
     <h2>Departments</h2>
    </div>

     <form onSubmit={e=>{
      e.preventDefault();

      execute(async()=>{
       await api('departments',department);
       setDepartment({code:'',name:''});
       setMessage('Department created');
       await load();
      });

     }}>

      <div style={grid}>

       <Field label="Department code">
        <input required style={input}
         value={department.code}
         onChange={e=>setDepartment(previous=>({
          ...previous,code:e.target.value
         }))}/>
       </Field>

       <Field label="Department name">
        <input required style={input}
         value={department.name}
         onChange={e=>setDepartment(previous=>({
          ...previous,name:e.target.value
         }))}/>
       </Field>

      </div>

      <button style={{...button,marginTop:15}}
       disabled={busy||!canManageOrganization}>
       Create department
      </button>

     </form>

     {(organization.departments??[]).map((d:Row)=>
      <p key={d.id}>{d.code} - {d.name}</p>
     )}

    </section>
    </>,
    'Designations':<>
    <section data-wf-u2-panel="true" style={panel}>

     <div className="wf30c-heading">
     <span className="wf30c-label">Organization</span>
     <h2>Designations</h2>
    </div>

     <form onSubmit={e=>{
      e.preventDefault();

      execute(async()=>{
       await api('designations',designation);
       setDesignation({departmentId:'',name:''});
       setMessage('Designation created');
       await load();
      });

     }}>

      <div style={grid}>

       <Field label="Department">
        <select required style={input}
         value={designation.departmentId}
         onChange={e=>setDesignation(previous=>({
          ...previous,departmentId:e.target.value
         }))}>
         <option value="">Select department</option>
         {(organization.departments??[]).map((d:Row)=>
          <option key={d.id} value={d.id}>{d.name}</option>
         )}
        </select>
       </Field>

       <Field label="Designation name">
        <input required style={input}
         value={designation.name}
         onChange={e=>setDesignation(previous=>({
          ...previous,name:e.target.value
         }))}/>
       </Field>

      </div>

      <button style={{...button,marginTop:15}}
       disabled={busy||!canManageOrganization}>
       Create designation
      </button>

     </form>

     {(organization.designations??[]).map((d:Row)=>
      <p key={d.id}>
       {organization.departments?.find(
        (p:Row)=>p.id===d.departmentId
       )?.name} - {d.name}
      </p>
     )}

    </section>
    </>,
   }}/>

   </>}

   {tab==='Employment history'&&canViewHistory&&<section data-wf-u2-panel="true" style={panel}>

    <button type="button" style={button} disabled={busy} onClick={()=>setTab('Employees')}>Back to employee directory</button>
    <h2>Employment history {historyName&&'- '+historyName}</h2>

    {!history.length&&<p>
     {historyName?'No history returned for this employee.':'Choose History beside an employee in the directory.'}
    </p>}

    {history.map(event=>
     <article key={event.id} style={{
      borderBottom:'1px solid #e2e8f0',
      padding:'14px 0'
     }}>

      <strong>{event.eventType}</strong>

      <p>{event.reason}</p>

      <small>
       {new Date(event.createdAt).toLocaleString('en-PK',{
        timeZone:'Asia/Karachi'
       })} - {event.actor?.name}
      </small>

      <details style={{marginTop:10}}>
       <summary>Record changes</summary>
       <pre style={{overflowX:'auto'}}>
        {JSON.stringify({
         before:event.before,
         after:event.after
        },null,2)}
       </pre>
      </details>

     </article>
    )}

   </section>}

  </>}

  <p style={{padding:12}}><a href="/admin/hr/login">HR account sign-in</a></p>
  <footer style={{
   color:'#64748b',
   fontSize:13,
   padding:12
  }}>
   R13-A employee foundation.
   Attendance and payroll are not yet activated.
  </footer>

 </main>;

}
