'use client';

import {RegisterPages,RecordWorkspace} from './RecordWorkspace';
import {useEffect,useMemo,useState} from 'react';

type Staff = {
 id:string;
 name:string;
 email:string;
 status:string;
 roles:{role:{code:string;name:string}}[];
 locations:{location:{id:string;name:string;code:string;type:string}}[];
};

type Location = {
 id:string;
 name:string;
 code:string;
 type:string;
 active?:boolean;
};

const CENTRAL_PROFILE='RETAIL_CENTRAL_OPERATOR';
const roleOptions = [
 {code:CENTRAL_PROFILE,name:'Central Operations & Accounts'},
 {code:'WAREHOUSE_MANAGER',name:'Warehouse Manager'},
 {code:'BRANCH_MANAGER',name:'Branch Manager / Cashier'},
 {code:'CASHIER',name:'Cashier'},
 {code:'FINANCE_OFFICER',name:'Finance Officer'},
 {code:'FINANCE_MANAGER',name:'Finance Manager'},
 {code:'WHOLESALE_MANAGER',name:'Wholesale Manager'},
 {code:'WHOLESALE_OFFICER',name:'Wholesale Officer'},
 {code:'PROCUREMENT_MANAGER',name:'Procurement Manager'},
 {code:'PROCUREMENT_OFFICER',name:'Procurement Officer'},
 {code:'EXPENSE_OFFICER',name:'Expense Officer'},
 {code:'HR_MANAGER',name:'HR Manager'},
 {code:'HR_OFFICER',name:'HR Officer'}
];

const emptyForm = {
 name:'',
 email:'',
 password:'',
 role:'BRANCH_MANAGER',
 locationId:'',
 status:'ACTIVE'
};

async function request(path:string,method='GET',body?:unknown){
 const response=await fetch('/api/v1'+path,{
  method,
  credentials:'same-origin',
  headers:{'Content-Type':'application/json'},
  cache:'no-store',
  ...(body!==undefined?{body:JSON.stringify(body)}:{})
 });

 const data=await response.json().catch(()=>({}));

 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||`HTTP ${response.status}`
  );
 }

 return data;
}

export default function StaffManagement(){
 const [users,setUsers]=useState<Staff[]>([]);
 const [locations,setLocations]=useState<Location[]>([]);
 const [form,setForm]=useState({...emptyForm});
 const [editing,setEditing]=useState<string|null>(null);
 const [resetId,setResetId]=useState<string|null>(null);
 const [resetPassword,setResetPassword]=useState('');
 const [search,setSearch]=useState('');
 const [roleFilter,setRoleFilter]=useState('');
 const [statusFilter,setStatusFilter]=useState('');
 const [locationFilter,setLocationFilter]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [success,setSuccess]=useState('');
 const [task,setTask]=useState('');
 const [pageIndex,setPageIndex]=useState(0);
 const [original,setOriginal]=useState(emptyForm);
 const resetUser=users.find(u=>u.id===resetId);

 async function load(){
  const [staff,places]=await Promise.all([
   request('/staff-management/users'),
   request('/inventory/locations')
  ]);

  if(!Array.isArray(staff)||!Array.isArray(places)){
   throw new Error('Unexpected API response');
  }

  setUsers(staff);
  setLocations(places);
 }

 useEffect(()=>{
  load().catch(e=>setError(e.message));
 },[]);

 const centralRole=form.role===CENTRAL_PROFILE;
 const financeRole=[
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 ].includes(form.role);

  const enterpriseRole=[
  'WHOLESALE_MANAGER',
  'WHOLESALE_OFFICER',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER',
  'EXPENSE_OFFICER',
  'HR_MANAGER',
  'HR_OFFICER'
 ].includes(form.role);

 const availableLocations=locations.filter(l=>
  l.active!==false &&
  (
   ['EXPENSE_OFFICER','HR_MANAGER','HR_OFFICER'].includes(form.role)
    ?['BRANCH','WAREHOUSE'].includes(l.type)
    :l.type===(
     centralRole||form.role==='WAREHOUSE_MANAGER'||
     financeRole||
     enterpriseRole
      ?'WAREHOUSE'
      :'BRANCH'
    )
  )
 );

 const filtered=useMemo(()=>users.filter(u=>{
  const q=search.toLowerCase();
  return (
   (u.name.toLowerCase().includes(q)||u.email.toLowerCase().includes(q)) &&
   (!roleFilter||u.roles.some(r=>r.role.code===roleFilter)) &&
   (!statusFilter||u.status===statusFilter) &&
   (!locationFilter||u.locations.some(l=>l.location.id===locationFilter))
  );
 }),[users,search,roleFilter,statusFilter,locationFilter]);

 const page=Math.min(pageIndex,Math.max(0,Math.ceil(filtered.length/15)-1));
 function closeEditor(){
  if(JSON.stringify(original)!==JSON.stringify(form)&&!window.confirm('Discard unsaved staff changes?'))return;
  setError('');cancel();
 }
 function update(key:string,value:string){
  setForm(previous=>({...previous,[key]:value}));
 }

 function edit(user:Staff){
  setEditing(user.id);
  const initial={
   name:user.name,
   email:user.email,
   password:'',
   role:user.roles.some(r=>r.role.code===CENTRAL_PROFILE)?CENTRAL_PROFILE:(user.roles[0]?.role.code||'BRANCH_MANAGER'),
   locationId:user.locations[0]?.location.id||'',
   status:user.status
  };
  setOriginal(initial);setForm(initial);setTask('editor');
  setError('');
  setSuccess('');
 }

 function cancel(){
  setTask('');
  setEditing(null);
  setForm({...emptyForm});
 }

 async function save(e:React.FormEvent){
  e.preventDefault();
  setBusy(true);
  setError('');
  setSuccess('');

  try{
   if(editing){
    await request(`/staff-management/users/${editing}`,'PATCH',{
     name:form.name,
     email:form.email,
     role:form.role,
     locationId:form.locationId,
     status:form.status
    });
   }else{
    await request('/staff-management/users','POST',{
     name:form.name,
     email:form.email,
     password:form.password,
     role:form.role,
     locationId:form.locationId
    });
   }

   cancel();
   setSuccess(editing?'Staff updated':'Staff created');
   try{await load()}catch{setError('Saved. Refresh the staff list to see your changes.')}
  }catch(e){
   setError(e instanceof Error?e.message:'Save failed');
  }finally{
   setBusy(false);
  }
 }

 async function changeStatus(user:Staff){
  const status=user.status==='ACTIVE'?'DISABLED':'ACTIVE';
  if(!window.confirm(`${status==='DISABLED'?'Disable':'Activate'} ${user.name}?`))return;

  setBusy(true);
  setError('');
  setSuccess('');

  try{
   await request(`/staff-management/users/${user.id}`,'PATCH',{status});
   await load();
   setSuccess('Account status updated');
  }catch(e){
   setError(e instanceof Error?e.message:'Status update failed');
  }finally{
   setBusy(false);
  }
 }

 async function reset(e:React.FormEvent){
  e.preventDefault();
  if(!resetId)return;

  setBusy(true);
  setError('');
  setSuccess('');

  try{
   await request(`/staff-management/users/${resetId}/reset-password`,
    'POST',{password:resetPassword});
   setResetId(null);
   setResetPassword('');
   setSuccess('Password reset successfully');
  }catch(e){
   setError(e instanceof Error?e.message:'Password reset failed');
  }finally{
   setBusy(false);
  }
 }

 return <div className="stack">
  <section className="card stack">
   <div className="row">
    <h2>Staff Management</h2>
    <button type="button" disabled={busy} onClick={()=>{
     setEditing(null);setForm({...emptyForm});setOriginal(emptyForm);setError('');setSuccess('');setTask('editor');
    }}>Create staff</button>
    <button type="button" className="secondary" onClick={()=>setTask('roles')}>Role guide</button>
    <button className="secondary" disabled={busy}
     onClick={()=>load().catch(e=>setError(e.message))}>Refresh</button>
   </div>

   {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}
   {success&&<p role="status" style={{color:'#15803d'}}>{success}</p>}

   <div className="grid">
    <label>Search
     <input value={search} placeholder="Name or email"
      onChange={e=>{setPageIndex(0);setSearch(e.target.value)}}/>
    </label>

    <label>Role
     <select value={roleFilter} onChange={e=>{setPageIndex(0);setRoleFilter(e.target.value)}}>
      <option value="">All roles</option>
      <option value="SUPER_ADMIN">Super Admin</option>
      {roleOptions.map(r=><option key={r.code} value={r.code}>{r.name}</option>)}
     </select>
    </label>

    <label>Status
     <select value={statusFilter} onChange={e=>{setPageIndex(0);setStatusFilter(e.target.value)}}>
      <option value="">All statuses</option>
      <option value="ACTIVE">Active</option>
      <option value="DISABLED">Disabled</option>
     </select>
    </label>

    <label>Location
     <select value={locationFilter} onChange={e=>{setPageIndex(0);setLocationFilter(e.target.value)}}>
      <option value="">All locations</option>
      {locations.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}
     </select>
    </label>
   </div>

   <p>{filtered.length} staff account(s)</p>
   <RegisterPages page={page} count={filtered.length} size={15} onPage={setPageIndex}/>

   <div style={{overflowX:'auto'}}>
    <table style={{width:'100%'}}>
     <thead><tr>
      <th>Name</th><th>Email</th><th>Role</th>
      <th>Location</th><th>Status</th><th>Actions</th>
     </tr></thead>
     <tbody>
      {filtered.slice(page*15,page*15+15).map(user=>{
       const privileged=user.roles.some(r=>r.role.code==='SUPER_ADMIN');
       return <tr key={user.id}>
        <td>{user.name}</td>
        <td>{user.email}</td>
        <td>{user.roles.some(r=>r.role.code===CENTRAL_PROFILE)?'Central Operations & Accounts':user.roles.map(r=>r.role.code==='BRANCH_MANAGER'?'Branch Manager / Cashier':r.role.name).join(', ')}</td>
        <td>{user.locations.map(l=>l.location.name).join(', ')}</td>
        <td>{user.status}</td>
        <td>
         {privileged?'Protected':<>
          <button className="secondary" disabled={busy}
           onClick={()=>edit(user)}>Edit</button>{' '}
          <button className="secondary" disabled={busy}
           onClick={()=>changeStatus(user)}>
           {user.status==='ACTIVE'?'Disable':'Activate'}
          </button>{' '}
          <button className="secondary" disabled={busy}
           onClick={()=>{
            setSuccess('');setError('');setResetId(user.id);
            setResetPassword('');
           }}>Reset password</button>
         </>}
        </td>
       </tr>;
      })}
     </tbody>
    </table>
   </div>
  </section>

  {task==='roles'&&<RecordWorkspace title="Staff roles" compact busy={false} onBack={()=>setTask('')}>
   <p>
    Assign one central operations and accounts employee per authorized warehouse,
    or a branch manager who also operates the POS. Existing specialist roles remain available.
   </p>

   <div style={{
    padding:14,
    border:'1px solid #e2e8f0',
    borderRadius:10,
    background:'#f8fafc',
    color:'#475569'
   }}>
    <strong style={{color:'#172b3a'}}>
     Finance account responsibilities
    </strong>

    <p>
     Finance Officer: financial preparation,
     reporting and investigation.
    </p>

    <p>
     Finance Manager: financial review,
     independent approval and oversight.
    </p>

    <small>
     Finance roles do not grant catalog,
     inventory or system administration permissions.
     Individual financial operations require
     explicit server-side authorization.
    </small>

    <p>
     <a href="/admin/finance-login">
      Open finance sign-in
     </a>
    </p>
   </div>
  </RecordWorkspace>}
  {task==='editor'&&<RecordWorkspace title={editing?'Edit staff':'Create staff'}
   subtitle={editing?original.email:undefined} busy={busy} onBack={closeEditor}
   feedback={error?<p role="alert">{error}</p>:null}>
   <form className="stack" onSubmit={save}>
    <div className="grid">
     <label>Name
      <input required minLength={2} value={form.name}
       onChange={e=>update('name',e.target.value)}/>
     </label>

     <label>Email
      <input type="email" required value={form.email}
       onChange={e=>update('email',e.target.value)}/>
     </label>

     {!editing&&<label>Temporary password
      <input type="password" required minLength={10}
       autoComplete="new-password" value={form.password}
       onChange={e=>update('password',e.target.value)}/>
     </label>}

     <label>Role
      <select value={form.role} onChange={e=>
       setForm(previous=>({...previous,role:e.target.value,locationId:''}))
      }>
       {roleOptions.map(r=><option key={r.code} value={r.code}>{r.name}</option>)}
      </select>
     </label>

     <label>
      {centralRole?'Central warehouse':financeRole?'Administrative warehouse':'Location'}
      <select required value={form.locationId}
       onChange={e=>update('locationId',e.target.value)}>
       <option value="">Select location</option>
       {availableLocations.map(l=><option key={l.id} value={l.id}>
        {l.name} ({l.code})
       </option>)}
      </select>
     </label>

     {centralRole&&<div style={{padding:12,borderRadius:8,background:'#f0fdfa',color:'#0f766e',fontSize:13}}>
      <strong>Combined central responsibilities</strong>
      <p>Warehouse, product entry, procurement, wholesale, expenses and finance preparation/reporting from one login. Warehouse operations remain location-scoped. Existing independent approvals and HQ-only powers are not transferred.</p>
     </div>}
     {form.role==='BRANCH_MANAGER'&&<div style={{padding:12,borderRadius:8,background:'#f8fafc',color:'#475569',fontSize:13}}>
      A branch manager can also sell, open and close shifts using the desktop POS for the assigned branch. Existing independent approval requirements continue to apply.
     </div>}
     {financeRole&&<div style={{
      padding:12,
      borderRadius:8,
      background:'#f0fdfa',
      color:'#0f766e',
      fontSize:13
     }}>
      The warehouse assignment identifies the
      administrative location of this finance account.
      It does not grant warehouse management authority.
     </div>}

          {enterpriseRole&&<div style={{
      padding:12,
      borderRadius:8,
      background:'#f0fdfa',
      color:'#0f766e',
      fontSize:13
     }}>
      <strong>Dedicated enterprise account</strong>
      <p>
       {['EXPENSE_OFFICER','HR_MANAGER','HR_OFFICER'].includes(form.role)
        ?'Expense accounts are assigned to a branch or warehouse.'
        :'Wholesale and procurement accounts require a warehouse assignment.'}
      </p>
      <small>
       This role does not grant POS, general
       administration or unrelated operational
       permissions. Dedicated portal access depends
       on the corresponding module being released.
      </small>
     </div>}
{editing&&<label>Status
      <select value={form.status} onChange={e=>update('status',e.target.value)}>
       <option value="ACTIVE">Active</option>
       <option value="DISABLED">Disabled</option>
      </select>
     </label>}
    </div>

    <div className="row">
     <button disabled={busy} type="submit">
      {busy?'Saving...':editing?'Save changes':'Create staff'}
     </button>
    </div>
   </form>
  </RecordWorkspace>}
  {resetUser&&<RecordWorkspace title="Reset password" compact busy={busy}
   subtitle={resetUser.name+' · '+resetUser.email}
   feedback={error?<p role="alert">{error}</p>:null}
   onBack={()=>{setResetId(null);setResetPassword('');setError('')}}>
   <form className="stack" onSubmit={reset}>
    <label>New password
     <input type="password" minLength={10} required
      autoComplete="new-password" value={resetPassword}
      onChange={e=>setResetPassword(e.target.value)}/>
    </label>
    <div className="row">
     <button disabled={busy}>Reset password</button>
    </div>
   </form>
  </RecordWorkspace>}
 </div>;
}