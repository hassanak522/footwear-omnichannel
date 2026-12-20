'use client';

import {useEffect,useState} from 'react';
import Link from 'next/link';

import {readCapability} from
 '../../admin/ScopedWorkspaceNavigation';

const modules=[
 {
  title:'Performance management',
  description:'Review authorized objectives and performance records.',
  href:'/admin/hr/performance',
  endpoint:'/api/v1/hr/performance/workspace'
 },
 {
  title:'Attendance and scheduling',
  description:'Access permitted attendance and shift operations.',
  href:'/admin/hr/workforce',
  endpoint:'/api/v1/hr/workforce/workspace?date=TODAY'
 },
 {
  title:'Leave and attendance approvals',
  description:'Access authorized leave and attendance resolution.',
  href:'/admin/hr/workforce/resolution',
  endpoint:'/api/v1/hr/workforce/resolution/workspace?date=TODAY'
 },
 {
  title:'Workforce calendar',
  description:'Review permitted workforce coverage and schedules.',
  href:'/admin/hr/workforce/calendar',
  endpoint:'/api/v1/hr/workforce/calendar/workspace?date=TODAY'
 },
 {
  title:'Workforce amendments',
  description:'Access controlled schedule and entitlement amendments.',
  href:'/admin/hr/workforce/amendments',
  endpoint:'/api/v1/hr/workforce/amendments/workspace'
 },
 {
  title:'Attendance reporting',
  description:'Review effective attendance reporting.',
  href:'/admin/hr/workforce/reporting',
  endpoint:'/api/v1/hr/workforce/reporting/attendance?from=TODAY&to=TODAY'
 },
 {
  title:'Approved leave cancellations',
  description:'Access authorized cancellation operations.',
  href:'/admin/hr/workforce/leave-cancellation',
  endpoint:'/api/v1/hr/workforce/leave-cancellation/workspace'
 }
];

export default function BranchWorkforce(){

 const [allowed,setAllowed]=useState<string[]>([]);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 const [revision,setRevision]=useState(0);
 const [workspaceSearch,setWorkspaceSearch]=useState('');

 useEffect(()=>{

  const controller=new AbortController();

  setAllowed([]);
  setLoading(true);
  setError('');

  async function verify(){

   try{

    const identity=await readCapability(
     '/api/admin-session/status',
     controller.signal
    );

    if(
     !identity.ok||
     identity.data.sessionPresent!==true||
     !Array.isArray(identity.data.roles)||
     identity.data.roles.includes('EMPLOYEE')
    ){
     throw new Error(
      'An authorized workforce management session is required.'
     );
    }

    const today=new Date(Date.now()+5*3600000)
     .toISOString().slice(0,10);

    const permitted=await Promise.all(modules.map(async item=>{

     try{

      const answer=await readCapability(
       item.endpoint.replace(/TODAY/g,encodeURIComponent(today)),
       controller.signal
      );

      if(!answer.ok)return null;

      if(
       item.href==='/admin/hr/performance'&&
       Boolean(answer.data.employeeWorkspace)
      )return null;

      return item.href;

     }catch{
      return null;
     }

    }));

    if(!controller.signal.aborted){
     setAllowed(permitted.filter(
      (href):href is string=>href!==null
     ));
    }

   }catch(error){

    if(!controller.signal.aborted){
     setError(error instanceof Error?
      error.message:'Unable to verify authorization.');
    }

   }finally{

    if(!controller.signal.aborted)setLoading(false);

   }

  }

  void verify();

  return ()=>controller.abort();

 },[revision]);

 const wf30dPermitted=modules.filter(item=>allowed.includes(item.href));

 const wf30dMatches=wf30dPermitted.filter(item=>
  [item.title,item.description]
   .join(' ')
   .toLowerCase()
   .includes(workspaceSearch.trim().toLowerCase())
 );

 return <main className="wf-u4-workforce wf30d-directory">

  <div className="wf-u4-heading">
   <div>
    <h1>Workforce management</h1>
    <p>Access verified workforce workspaces for your account.</p>
   </div>

   <button type="button"
    disabled={loading}
    onClick={()=>setRevision(value=>value+1)}
   >
    {loading?'Verifying...':'Refresh access'}
   </button>
  </div>

  {error&&
   <section className="wf-u4-role-home">
    <p role="alert">{error}</p>
    <Link href="/admin/hr/login" prefetch={false}>
     Workforce sign in
    </Link>
   </section>
  }

  {loading&&<p role="status">
   Checking workforce permissions...
  </p>}

  {!loading&&!error&&
   <>

    {allowed.length?
     <div className="wf30d-directory-content">

      <div className="wf30d-directory-search">
       <label>
        <span>Find a workspace</span>
        <input
         type="search"
         value={workspaceSearch}
         placeholder="Search available workspaces"
         onChange={e=>setWorkspaceSearch(e.target.value)}
        />
       </label>

       <span className="wf30d-count" role="status">
        {wf30dMatches.length} of {wf30dPermitted.length}
       </span>

       {workspaceSearch&&
        <button type="button" className="secondary"
         onClick={()=>setWorkspaceSearch('')}>
         Clear
        </button>}
      </div>

      {!wf30dMatches.length&&
       <div className="wf30d-empty">
        <strong>No matching workspace</strong>
        <p>Try a different search term.</p>
       </div>}

      <div className="wf-u4-workspace-grid">

      {wf30dMatches.map(item=>

        <Link
         key={item.href}
         href={item.href}
         prefetch={false}
         className="wf-u4-workspace-card"
        >
         <div>
          <strong>{item.title}</strong>
          <p>{item.description}</p>
          <span className="wf30d-open">
           Open workspace <span aria-hidden="true">&rarr;</span>
          </span>
         </div>
        </Link>

      )}

     </div>
     </div>
    :
     <section className="wf-u4-role-home">
      <p>No workforce module could be verified for this account.</p>
      <p>Refresh access or contact your administrator.</p>
     </section>
    }

    <p className="wf-u4-note">
     Read access does not grant permission to perform
     workforce transactions. Existing server-side controls apply.
    </p>

   </>
  }

 </main>;

}
