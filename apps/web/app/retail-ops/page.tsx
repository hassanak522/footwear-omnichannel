'use client';

import {useEffect,useState} from 'react';
import Link from 'next/link';

import {readCapability} from
 '../admin/ScopedWorkspaceNavigation';

const workspaces=[
 {
  title:'Sales and merchandise returns',
  description:'Review authorized sales, returns and branch reconciliation.',
  href:'/admin/retail'
 },
 {
  title:'Corrective actions',
  description:'Manage authorized corrective actions and completion evidence.',
  href:'/retail-ops/corrective-actions'
 },
 {
  title:'Retail finance',
  description:'Review authorized branch financial registers.',
  href:'/admin/retail-finance'
 },
 {
  title:'Historical performance',
  description:'Access permitted historical retail finance reports.',
  href:'/admin/retail-finance/historical'
 },
 {
  title:'Finance investigations',
  description:'Review permitted retail financial exceptions and cases.',
  href:'/admin/retail-finance/cases'
 },
 {
  title:'Branch workforce',
  description:'Open the independently verified workforce directory.',
  href:'/branch/workforce'
 },
 {
  title:'Offline POS control center',
  description:'Review authorized offline POS management operations.',
  href:'/offline-pos'
 }
];

type DirectoryResult={
 allowed:string[];
 error:string;
 unavailable:boolean;
};

const empty:DirectoryResult={
 allowed:[],
 error:'',
 unavailable:false
};

export default function RetailOperationsPage(){

 const [result,setResult]=useState<DirectoryResult>(empty);
 const [loading,setLoading]=useState(true);
 const [revision,setRevision]=useState(0);
 const [workspaceSearch,setWorkspaceSearch]=useState('');

 useEffect(()=>{

  const controller=new AbortController();

  setLoading(true);
  setResult(empty);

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
     !identity.data.roles.every(
      (role:unknown)=>typeof role==='string'
     )||
     identity.data.roles.includes('EMPLOYEE')
    ){
     throw new Error(
      'An authorized staff session is required.'
     );
    }

    const roles:string[]=identity.data.roles;

    const hq=
     roles.includes('SUPER_ADMIN')&&
     !roles.some(role=>[
      'FINANCE_MANAGER','FINANCE_OFFICER'
     ].includes(role));

    if(hq){

     if(!controller.signal.aborted){

      setResult({
       allowed:workspaces.map(item=>item.href),
       error:'',
       unavailable:false
      });

     }

     return;

    }

    const branch=roles.includes('BRANCH_MANAGER');

    const finance=roles.some(role=>[
     'FINANCE_MANAGER','FINANCE_OFFICER'
    ].includes(role));

    if(!branch&&!finance){

     if(!controller.signal.aborted){
      setResult(empty);
     }

     return;

    }

    const permitted=new Set<string>();
    let unavailable=false;

    async function probe(
     url:string,
     accept?:(data:any)=>boolean
    ){

     try{

      const response=await readCapability(
       url,controller.signal
      );

      const accepted=response.ok&&
       (!accept||accept(response.data));

      if(
       !accepted&&
       response.status!==400&&
       response.status!==401&&
       response.status!==403
      ){
       unavailable=true;
      }

      return accepted?response.data:null;

     }catch{

      if(!controller.signal.aborted){
       unavailable=true;
      }

      return null;

     }

    }

    /*
     Use only a location returned by the existing
     authorized inventory locations endpoint.
    */

    const locationData=await probe(
     '/api/v1/inventory/locations'
    );

    const locations=Array.isArray(locationData)
     ?locationData
     :Array.isArray(locationData?.locations)
      ?locationData.locations
      :Array.isArray(locationData?.data)
       ?locationData.data:[];

    const location=locations.find((item:any)=>
     item&&
     item.type==='BRANCH'&&
     item.active!==false&&
     typeof item.id==='string'
    );

    const locationQuery=location
     ?'?locationId='+encodeURIComponent(location.id)
     :'';

    const tasks:Promise<void>[]=[];

    function check(
     href:string,
     endpoint:string,
     accept?:(data:any)=>boolean
    ){

     tasks.push((async()=>{

      const data=await probe(endpoint,accept);

      if(data!==null){
       permitted.add(href);
      }

     })());

    }

    check(
     '/admin/retail',
     '/api/v1/retail-ops/locations',
     Array.isArray
    );

    tasks.push((async()=>{

     const [history,queue]=await Promise.all([
      probe(
       '/api/v1/pos/finance/hq-corrective-actions',
       Array.isArray
      ),
      probe(
       '/api/v1/pos/finance/hq-governance-queue',
       data=>Array.isArray(data.queue)
      )
     ]);

     if(history!==null&&queue!==null){
      permitted.add('/retail-ops/corrective-actions');
     }

    })());

    if(location){

     check(
      '/admin/retail-finance',
      '/api/v1/pos/finance/retail-summary'+locationQuery,
      data=>
       Array.isArray(data.shifts)&&
       Array.isArray(data.returns)&&
       Array.isArray(data.settlements)&&
       Array.isArray(data.reconciliations)
     );

    }

    if(location||finance){

     check(
      '/admin/retail-finance/historical',
      '/api/v1/pos/finance/historical-summary'+locationQuery,
      data=>Array.isArray(data.branches)
     );

     check(
      '/admin/retail-finance/cases',
      '/api/v1/pos/finance/cases'+locationQuery,
      data=>Array.isArray(data.rows)
     );

    }

    if(branch){

     /*
      The destination checks every workforce module
      independently before showing its links.
     */

     permitted.add('/branch/workforce');

     check(
      '/offline-pos',
      '/api/v1/pos/offline/authorizations?page=1',
      Array.isArray
     );

    }

    await Promise.all(tasks);

    if(!controller.signal.aborted){

     setResult({
      allowed:Array.from(permitted),
      error:'',
      unavailable
     });

    }

   }catch(error){

    if(!controller.signal.aborted){

     setResult({
      allowed:[],
      error:error instanceof Error
       ?error.message:'Unable to verify retail workspace access.',
      unavailable:true
     });

    }

   }finally{

    if(!controller.signal.aborted)setLoading(false);

   }

  }

  void verify();

  return ()=>controller.abort();

 },[revision]);

 const visible=workspaces.filter(
  item=>result.allowed.includes(item.href)
 );

 const wf30dPermitted=visible;

 const wf30dMatches=wf30dPermitted.filter(item=>
  [item.title,item.description]
   .join(' ')
   .toLowerCase()
   .includes(workspaceSearch.trim().toLowerCase())
 );

 return <main data-wf-u2-page="retail-ops" className="wf30d-directory">

  <div className="wf-u4-heading">

   <div>
    <h1>Retail Operations</h1>
    <p>Access authorized retail and operational workspaces.</p>
   </div>

   <button
    type="button"
    disabled={loading}
    onClick={()=>setRevision(value=>value+1)}
   >
    {loading?'Verifying access...':'Refresh access'}
   </button>

  </div>

  {loading&&
   <section className="wf-u4-role-home" role="status">
    Verifying available operational workspaces...
   </section>
  }

  {result.error&&
   <section className="wf-u4-role-home">
    <p role="alert">{result.error}</p>
    <Link href="/admin" prefetch={false}>
     Return to staff sign-in
    </Link>
   </section>
  }

  {!loading&&!result.error&&
   <>

    {result.unavailable&&
     <p role="status" className="wf-u5-main-access-notice">
      Some access checks could not be completed.
      Refresh access to retry.
     </p>
    }

    {visible.length?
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
      No permitted retail workspace is currently verified.
     </section>
    }

    <p className="wf-u4-note">
     Transaction, refund, settlement and approval permissions
     remain subject to existing server-side controls.
    </p>

   </>
  }

  <p>
   <Link
    href="/admin"
    prefetch={false}
    className="wf-ui-text-link"
   >
    Return to main workspace
   </Link>
  </p>

 </main>;

}
