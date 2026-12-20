'use client';

import {useState} from 'react';
import type {FormEvent} from 'react';

type Portal = 'procurement' | 'wholesale';

export default function PortalSignIn({
 portal,
}:{
 portal:Portal;
}){

 const [email,setEmail]=useState('');
 const [password,setPassword]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');

 const title=portal==='procurement'
  ?'Procurement'
  :'Wholesale';

 async function signIn(event:FormEvent<HTMLFormElement>){

  event.preventDefault();

  if(busy)return;

  setBusy(true);
  setError('');

  try{

   const response=await fetch(
    '/api/admin-session/login',{
     method:'POST',
     credentials:'same-origin',
     cache:'no-store',
     headers:{
      'Content-Type':'application/json'
     },
     body:JSON.stringify({
      email:email.trim(),
      password
     })
    }
   );

   const result=await response.json().catch(()=>null);

   setPassword('');

   if(!response.ok){

    throw new Error(
     typeof result?.message==='string'
      ?result.message
      :'Unable to sign in'
    );

   }

   const session=await fetch(
    '/api/v1/'+portal+'/session',{
     credentials:'same-origin',
     cache:'no-store'
    }
   );

   if(session.status===403){

    throw new Error(
     'This account is not authorized for the '+
     title+
     ' workspace. Sign in using an authorized account.'
    );

   }

   if(session.status===401){

    throw new Error(
     'Your session could not be established. Please sign in again.'
    );

   }

   if(!session.ok){

    const detail=await session.json().catch(()=>null);

    throw new Error(
     typeof detail?.message==='string'
      ?detail.message
      :'Workspace unavailable ('+session.status+')'
    );

   }

   // Reload the current workspace using the newly established
   // HttpOnly session cookie. Do not redirect to /admin.
   window.location.reload();

  }catch(error){

   setPassword('');

   setError(
    error instanceof Error
     ?error.message
     :'Unable to sign in'
   );

  }finally{

   setBusy(false);

  }

 }

 const field={
  width:'100%',
  padding:11,
  border:'1px solid #cbd5e1',
  borderRadius:7,
  background:'#fff',
  color:'#172b3a',
  boxSizing:'border-box' as const,
  fontSize:14
 };

 return (

  <section className="wf-r30-portal-login" style={{
   maxWidth:460,
   margin:'24px auto',
   background:'#fff',
   color:'#172b3a',
   padding:26,
   border:'1px solid #e2e8f0',
   borderRadius:12,
   boxShadow:'0 4px 16px rgba(15,23,42,0.06)'
  }}>

   <div style={{
    color:'#0f766e',
    fontWeight:700,
    fontSize:13,
    marginBottom:8
   }}>
    WALKIFY
   </div>

   <h2 style={{
    fontSize:23,
    margin:'0 0 10px',
    fontWeight:700
   }}>
    {title} Sign In
   </h2>

   <p style={{
    color:'#64748b',
    fontSize:14,
    lineHeight:1.6,
    marginBottom:20
   }}>
    Sign in with an account authorized to access the
    {` ${title.toLowerCase()} workspace.`}
   </p>

   <form
    onSubmit={signIn}
    style={{
     display:'grid',
     gap:15
    }}
   >

    <label style={{
     display:'grid',
     gap:6,
     fontSize:13,
     fontWeight:600
    }}>

     Email address

     <input
      type="email"
      value={email}
      onChange={e=>setEmail(e.target.value)}
      autoComplete="username"
      maxLength={320}
      required
      disabled={busy}
      style={field}
      placeholder="Enter your email address"
     />

    </label>

    <label style={{
     display:'grid',
     gap:6,
     fontSize:13,
     fontWeight:600
    }}>

     Password

     <input
      type="password"
      value={password}
      onChange={e=>setPassword(e.target.value)}
      autoComplete="current-password"
      maxLength={1024}
      required
      disabled={busy}
      style={field}
      placeholder="Enter your password"
     />

    </label>

    {error&&(

     <div
      role="alert"
      style={{
       padding:11,
       background:'#fef2f2',
       color:'#b91c1c',
       border:'1px solid #fecaca',
       borderRadius:7,
       fontSize:13
      }}
     >
      {error}
     </div>

    )}

    <button
     type="submit"
     disabled={busy}
     style={{
      background:'#0f766e',
      color:'#fff',
      border:0,
      borderRadius:7,
      padding:'12px 16px',
      fontWeight:700,
      fontSize:14,
      cursor:busy?'wait':'pointer',
      opacity:busy?0.7:1
     }}
    >
     {busy?'Signing in...':`Sign in to ${title}`}
    </button>

   </form>

   <div style={{
    marginTop:20,
    paddingTop:15,
    borderTop:'1px solid #e2e8f0',
    fontSize:13
   }}>

    <a href="/admin" style={{color:'#0f766e'}}>
     Return to administration
    </a>

   </div>

  </section>

 );

}
