'use client';

import {useEffect,useState} from 'react';

const modules=[
 {
  title:'Performance management',
  description:
   'Assign objectives, assess performance and review authorized workforce indicators.',
  href:'/admin/hr/performance'
 },
 {
  title:'Attendance and scheduling',
  description:
   'Manage shift assignments, attendance punches, reviews and day closure.',
  href:'/admin/hr/workforce'
 },
 {
  title:'Leave and attendance approvals',
  description:
   'Review leave applications and resolve attendance exceptions.',
  href:'/admin/hr/workforce/resolution'
 },
 {
  title:'Workforce calendar',
  description:
   'Review employee coverage, scheduled shifts and rest days.',
  href:'/admin/hr/workforce/calendar'
 },
 {
  title:'Workforce amendments',
  description:
   'Record controlled schedule and entitlement amendments.',
  href:'/admin/hr/workforce/amendments'
 },
 {
  title:'Attendance reporting',
  description:
   'Review effective attendance and payroll preparation records.',
  href:'/admin/hr/workforce/reporting'
 },
 {
  title:'Approved leave cancellations',
  description:
   'Manage authorized cancellation requests and decisions.',
  href:'/admin/hr/workforce/leave-cancellation'
 }
];

export default function BranchWorkforce(){

 const [authorized,setAuthorized]=useState(false);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');

 useEffect(()=>{

  let active=true;

  const today=new Date(
   Date.now()+5*3600000
  ).toISOString().slice(0,10);

  fetch(
   '/api/v1/hr/workforce/reporting/attendance?from='+
   encodeURIComponent(today)+'&to='+encodeURIComponent(today),
   {
    credentials:'same-origin',
    cache:'no-store'
   }
  )
   .then(response=>{

    if(!response.ok){
     throw new Error(
      'An authorized workforce management session is required.'
     );
    }

    if(active)setAuthorized(true);

   })
   .catch(error=>{
    if(active)setError(error.message);
   })
   .finally(()=>{
    if(active)setLoading(false);
   });

  return ()=>{active=false;};

 },[]);

 return (
  <main style={{
   background:'#f1f5f9',
   minHeight:'100vh',
   padding:24,
   color:'#172b3a'
  }}>

   <div style={{
    maxWidth:1200,
    margin:'0 auto'
   }}>

    <header style={{
     background:'#123344',
     color:'#fff',
     padding:26,
     borderRadius:12,
     marginBottom:24
    }}>

     <a href="/branch" style={{color:'#99f6e4'}}>
      Branch operations
     </a>

     <h1>Branch workforce management</h1>

     <p>
      Scheduling, attendance, employee coverage
      and authorized leave management.
     </p>

     <small>Business timezone: Asia/Karachi</small>

    </header>

    {loading&&<p>Checking workforce authorization...</p>}

    {error&&(
     <section style={{
      background:'#fff',
      padding:24,
      borderRadius:12
     }}>

      <p role="alert" style={{color:'#b91c1c'}}>
       {error}
      </p>

      <a href="/admin/hr/login">
       Sign in to workforce management
      </a>

     </section>
    )}

    {authorized&&(
     <>

      <p>
       Records and available operations are restricted
       by your existing workplace assignments and permissions.
      </p>

      <div style={{
       display:'grid',
       gridTemplateColumns:
        'repeat(auto-fit,minmax(260px,1fr))',
       gap:18
      }}>

       {modules.map(item=>(
        <a
         key={item.href}
         href={item.href}
         style={{
          display:'block',
          background:'#fff',
          border:'1px solid #dbe3ed',
          borderRadius:12,
          padding:24,
          color:'#172b3a',
          textDecoration:'none'
         }}
        >

         <h2 style={{fontSize:19}}>
          {item.title}
         </h2>

         <p style={{
          color:'#64748b',
          lineHeight:1.6
         }}>
          {item.description}
         </p>

         <strong style={{color:'#0f766e'}}>
          Open workspace
         </strong>

        </a>
       ))}

      </div>

     </>
    )}

   </div>

  </main>
 );

}