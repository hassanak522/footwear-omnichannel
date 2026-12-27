
'use client';

import {useEffect,useState} from 'react';
import CompactWorkspaceNavigation from './admin/CompactWorkspaceNavigation';
import {PortalWorkspaceContext} from './admin/WorkflowNavigation';

import {
 HQ_GROUPS as groups,
 Icon,
 routeGroup
} from './admin/EnterpriseNavigationModel';

import './admin/enterprise-workspace.css';
import {dailyEntries,DailyMenu,advancedGroups} from './admin/RetailHome';
import {ScopedPortalSidebar} from './admin/ScopedWorkspaceNavigation';

export default function EnterprisePortalNavigation({
 pathname
}:{
 pathname:string;
}){

 const [roles,setRoles]=useState<string[]>([]);
 const [open,setOpen]=useState(false);
 const [all,setAll]=useState(false);
 const [verifiedPath,setVerifiedPath]=useState('');
 const [expanded,setExpanded]=useState<string[]>([]);
 const [signingOut,setSigningOut]=useState(false);
 const [signOutError,setSignOutError]=useState('');

 useEffect(()=>{
  setOpen(false);setAll(false);

  const group=routeGroup(pathname);

  if(group){
   setExpanded(previous=>
    [group.id]
   );
  }
 },[pathname]);

 useEffect(()=>{

  let active=true;
  let request:AbortController|null=null;

  async function verify(){

   request?.abort();

   const controller=new AbortController();
   request=controller;

   try{

    const response=await fetch(
     '/api/admin-session/status',
     {
      credentials:'same-origin',
      cache:'no-store',
      signal:controller.signal
     }
    );

    if(!active||controller.signal.aborted)return;

    if(!response.ok){
     setVerifiedPath('');
     setRoles([]);
     return;
    }

    const session=await response.json();

    if(!active||controller.signal.aborted)return;

    setVerifiedPath(pathname);

    setRoles(
     session.sessionPresent===true&&
     Array.isArray(session.roles)&&
     session.roles.every(
      (role:unknown)=>typeof role==='string'
     )
      ?session.roles:[]
    );

   }catch{

    if(active&&!controller.signal.aborted){
     setVerifiedPath('');
     setRoles([]);
    }

   }

  }

  const invalidate=()=>{
   request?.abort();
   setVerifiedPath('');
   setRoles([]);
   setOpen(false);
  };

  const refresh=()=>{
   if(document.visibilityState==='visible'){
    void verify();
   }
  };

  void verify();

  const timer=window.setInterval(refresh,60000);

  window.addEventListener('focus',refresh);
  window.addEventListener('pageshow',refresh);
  window.addEventListener('pagehide',invalidate);
  document.addEventListener('visibilitychange',refresh);

  return ()=>{
   active=false;
   request?.abort();
   window.clearInterval(timer);
   window.removeEventListener('focus',refresh);
   window.removeEventListener('pageshow',refresh);
   window.removeEventListener('pagehide',invalidate);
   document.removeEventListener('visibilitychange',refresh);
  };

 },[pathname]);


 const isHQRole=
  roles.includes('SUPER_ADMIN')&&
  !roles.some(role=>[
   'EMPLOYEE',
   'FINANCE_MANAGER',
   'FINANCE_OFFICER'
  ].includes(role));

 const isHQ=verifiedPath===pathname&&isHQRole;

 if(!isHQRole){

  if(!roles.length||roles.includes('EMPLOYEE'))return null;

  if(verifiedPath!==pathname){

   return <aside
    className="wf-portal-navigation wf-u4-sidebar"
    aria-busy="true"
    aria-label="Verifying workspace session"
   >
    <div className="wf-u-verifying">
     Verifying workspace...
    </div>
   </aside>;

  }

  return <ScopedPortalSidebar
   roles={roles}
   pathname={pathname}
  />;

 }

 /*
  Keep the previously verified layout stable during route
  verification, without exposing navigation destinations.
 */

 if(!isHQ){
  return <aside
   className="wf-portal-navigation wf-u-sidebar wf-shell"
   aria-busy="true"
   aria-label="Verifying workspace session"
  >
   <div className="wf-u-verifying">
    Verifying workspace...
   </div>
  </aside>;
 }

 async function signOut(){

  if(signingOut)return;

  setSigningOut(true);
  setSignOutError('');

  try{

   const response=await fetch(
    '/api/admin-session/logout',
    {
     method:'POST',
     credentials:'same-origin',
     cache:'no-store'
    }
   );

   if(!response.ok){
    throw new Error('Unable to sign out.');
   }

   window.location.replace('/admin');

  }catch(error){

   setSignOutError(error instanceof Error
    ?error.message:'Sign-out failed.');

  }finally{

   setSigningOut(false);

  }

 }

 const currentGroup=routeGroup(pathname);
 const items=dailyEntries('owner',groups);
 const advanced=advancedGroups(groups,items);
 const activeDaily=items.some(item=>item.entry.href===pathname);

 return (
  <aside
   className="wf-portal-navigation wf-u-sidebar wf-shell"
   aria-label="Primary navigation"
  >
   {all&&!activeDaily&&<PortalWorkspaceContext groups={groups} activeKey={pathname}/>}

   <div className="wf-brand">
    <div className="wf-brand-mark">W</div>
    <div className="wf-brand-copy">
     <strong>walkify<span>.</span></strong>
     <small>Retail Management</small>
    </div>
   </div>

   <button
    type="button"
    className="wf-portal-nav-toggle"
    aria-expanded={open}
    aria-controls="wf-u-navigation"
    onClick={()=>setOpen(value=>!value)}
   >
    {open?'Close menu':'Daily work'}
   </button>

   <div className="wf-sidebar-caption">
    DAILY WORK
   </div>

   <nav
    id="wf-u-navigation"
    className={
     'wf-navigation wf-u-links wf-retail-menu'+
     (open?' wf-u-mobile-open':'')
    }
    aria-label="Retail workspace navigation"
   >

    <DailyMenu items={items} tab={pathname} all={all} toggle={()=>setAll(value=>!value)} close={()=>setOpen(false)}/>
    {all&&advanced.map(group=>{

     const expandedGroup=expanded.includes(group.id);
     const active=currentGroup?.id===group.id;

     return <div
      className="wf-nav-group"
      key={group.id}
     >

      <button
       type="button"
       className={
        'wf-group-button'+(active?' wf-active':'')
       }
       aria-expanded={expandedGroup}
       onClick={()=>setExpanded(previous=>
        previous.includes(group.id)
         ?previous.filter(id=>id!==group.id)
         :[group.id]
       )}
      >

       <Icon name={group.icon}/>

       <span className="wf-group-label">
        {group.title}
       </span>

       <span className={
        'wf-group-arrow'+
        (expandedGroup?' wf-open':'')
       }>
        <Icon name="chevron"/>
       </span>

      </button>

      {expandedGroup&&
       <div className="wf-submenu">

        <CompactWorkspaceNavigation group={group} activeKey={pathname}
         onHref={()=>setOpen(false)}/>

       </div>
      }

     </div>;

    })}

    <button
     type="button"
     className="wf-u5-hq-signout"
     disabled={signingOut}
     onClick={()=>void signOut()}
    >
     <Icon name="logout"/>
     {signingOut?'Signing out...':'Sign out'}
    </button>

    {signOutError&&
     <p role="alert" className="wf-u5-access-note">
      {signOutError}
     </p>
    }

   </nav>

   <div className="wf-sidebar-footer">
    <span className="wf-online-dot"/>
    <span className="wf-footer-copy">
     Walkify workspace
    </span>
   </div>

  </aside>
 );

}
