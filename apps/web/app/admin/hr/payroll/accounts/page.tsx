'use client';

import {useState} from 'react';

const initial={
 email:'',
 name:'',
 password:'',
 role:'PAYROLL_OFFICER',
 locationId:''
};

export default function PayrollAccounts(){

 const [form,setForm]=useState({...initial});
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');

 function update(
  key:keyof typeof initial,
  value:string
 ){

  setForm(old=>({...old,[key]:value}));
 }

 async function submit(e:React.FormEvent){

  e.preventDefault();

  if(busy)return;

  setBusy(true);
  setError('');
  setMessage('');

  try{

   const response=await fetch(
    '/api/v1/staff-management/users',
    {
     method:'POST',
     credentials:'same-origin',
     headers:{
      'Content-Type':'application/json'
     },
     body:JSON.stringify({
      ...form,
      email:form.email.trim(),
      name:form.name.trim(),
      locationId:form.locationId.trim()
     })
    }
   );

   const result=await response.json().catch(()=>({}));

   if(!response.ok)
    throw new Error(
     Array.isArray(result.message)?
      result.message.join(', '):
      result.message||'Account creation failed'
    );

   setMessage(
    'Payroll account created successfully.'
   );

   setForm({...initial});

  }catch(e){

   setError(
    e instanceof Error?e.message:
    'Account creation failed'
   );

  }finally{

   setForm(old=>({...old,password:''}));
   setBusy(false);
  }
 }

 const input={
  display:'block',
  width:'100%',
  padding:12,
  boxSizing:'border-box' as const,
  border:'1px solid #cbd5e1',
  borderRadius:8,
  marginTop:6
 };

 return <main data-wf-u2-page="admin/hr/payroll/accounts" style={{
  maxWidth:760,
  margin:'0 auto',
  padding:24
 }}>

  <h1 data-wf-u2-title="true">Payroll Account Provisioning</h1>

  <p>
   Super Admin-only creation of dedicated
   payroll accounts.
  </p>

  <section style={{
   background:'#fffbeb',
   border:'1px solid #fcd34d',
   borderRadius:10,
   padding:16
  }}>

   Payroll accounts have organization-wide
   access to confidential compensation data.
   Assign only authorized personnel.

   <p>
    The warehouse assignment is administrative.
    It does not grant warehouse operational
    permissions.
   </p>

  </section>

  {error&&<p role="alert"
   style={{color:'#b91c1c'}}>
   {error}
  </p>}

  {message&&<p role="status"
   style={{color:'#166534'}}>
   {message}
  </p>}

  <form onSubmit={submit} style={{
   display:'grid',
   gap:18,
   marginTop:24
  }}>

   <label>
    Full name
    <input style={input}
     required
     minLength={2}
     value={form.name}
     onChange={e=>update('name',e.target.value)}
    />
   </label>

   <label>
    Email address
    <input style={input}
     required
     type="email"
     autoComplete="off"
     value={form.email}
     onChange={e=>update('email',e.target.value)}
    />
   </label>

   <label>
    Initial password
    <input style={input}
     required
     type="password"
     autoComplete="new-password"
     minLength={12}
     value={form.password}
     onChange={e=>update('password',e.target.value)}
    />
   </label>

   <label>
    Payroll role

    <select style={input}
     value={form.role}
     onChange={e=>update('role',e.target.value)}
    >
     <option value="PAYROLL_OFFICER">
      Payroll Officer
     </option>

     <option value="PAYROLL_MANAGER">
      Payroll Manager
     </option>
    </select>

   </label>

   <label>
    Active warehouse location UUID

    <input style={input}
     required
     pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
     value={form.locationId}
     onChange={e=>update(
      'locationId',e.target.value
     )}
    />

   </label>

   <p>
    Use the UUID of an existing active warehouse.
    The server validates the assignment.
   </p>

   <button
    disabled={busy}
    type="submit"
    style={{
     background:'#0f766e',
     color:'white',
     border:0,
     borderRadius:8,
     padding:13
    }}
   >
    {busy?'Creating account...':'Create payroll account'}
   </button>

  </form>

  <p>
   <a href="/admin/hr/payroll/login">
    Dedicated payroll sign-in page
   </a>
  </p>

 </main>;
}
