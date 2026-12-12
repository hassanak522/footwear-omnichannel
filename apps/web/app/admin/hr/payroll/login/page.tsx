'use client';

import {useState} from 'react';

export default function PayrollLogin(){

 const [email,setEmail]=useState('');
 const [password,setPassword]=useState('');
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);

 async function login(e:React.FormEvent){

  e.preventDefault();

  if(busy)return;

  setBusy(true);
  setError('');

  try{

   const response=await fetch('/api/admin-session/login',{
    method:'POST',
    credentials:'same-origin',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
     email:email.trim(),
     password
    })
   });

   const result=await response.json().catch(()=>({}));

   if(!response.ok){
    throw new Error(
     typeof result.message==='string'
      ?result.message
      :'Unable to sign in'
    );
   }

   const session=await fetch('/api/v1/hr/payroll/session',{
    credentials:'same-origin',
    cache:'no-store'
   });

   if(!session.ok){
    throw new Error(
     session.status===403
      ?'This account is not authorized for Payroll Management.'
      :'Unable to establish the payroll session.'
    );
   }

   window.location.replace('/admin/hr/payroll');

  }catch(e){
   setError(
    e instanceof Error?e.message:'Sign-in failed'
   );
  }finally{
   setPassword('');
   setBusy(false);
  }
 }

 return (
  <main style={{
   minHeight:'100vh',
   background:'#f1f5f9',
   display:'grid',
   placeItems:'center',
   padding:24,
   color:'#0f172a'
  }}>
   <section style={{
    background:'white',
    padding:32,
    borderRadius:16,
    width:'100%',
    maxWidth:440,
    boxSizing:'border-box',
    border:'1px solid #e2e8f0'
   }}>

    <div style={{
     color:'#0f766e',
     fontWeight:700,
     letterSpacing:2
    }}>
     WALKIFY
    </div>

    <h1>Payroll Management</h1>

    <p>
     Sign in to your authorized payroll workspace.
    </p>

    <form onSubmit={login} style={{
     display:'grid',
     gap:14
    }}>

     <label htmlFor="payroll-email">
      Email address
     </label>

     <input
      id="payroll-email"
      type="email"
      autoComplete="username"
      required
      value={email}
      onChange={e=>setEmail(e.target.value)}
      style={{
       padding:12,
       border:'1px solid #cbd5e1',
       borderRadius:8
      }}
     />

     <label htmlFor="payroll-password">
      Password
     </label>

     <input
      id="payroll-password"
      type="password"
      autoComplete="current-password"
      required
      value={password}
      onChange={e=>setPassword(e.target.value)}
      style={{
       padding:12,
       border:'1px solid #cbd5e1',
       borderRadius:8
      }}
     />

     {error&&(
      <p role="alert" style={{color:'#b91c1c'}}>
       {error}
      </p>
     )}

     <button
      disabled={busy}
      type="submit"
      style={{
       padding:13,
       background:'#0f766e',
       color:'white',
       border:0,
       borderRadius:8,
       cursor:'pointer'
      }}
     >
      {busy?'Signing in...':'Sign in to Payroll'}
     </button>

    </form>

    <p>
     <a href="/admin">Administration portal</a>
    </p>

   </section>
  </main>
 );

}