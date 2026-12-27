'use client';

import {useCallback,useEffect,useMemo,useState} from 'react';
import Link from 'next/link';
import {retailRole,dailyEntries,DailyMenu,advancedGroups} from './RetailHome';
import {PortalWorkspaceContext} from './WorkflowNavigation';

import {
 GROUPS,
 Icon,
 workspaceHref
} from './EnterpriseNavigationModel';

import type {
 Group,
 Entry
} from './EnterpriseNavigationModel';

// R15_U4_CAPABILITY_AWARE_NAVIGATION

export const WAREHOUSE_TABS=[
 'Warehouse inventory',
 'Stock movements',
 'Purchasing',
 'Transfers',
 'Dispatch & receiving',
 'Transfer exceptions',
 'Stock counts',
 'Count history'
];

export const BRANCH_TABS=[
 'Branch stock',
 'Stock requests',
 'Transfers',
 'Stock counts',
 'Count history',
 'Customers',
 'Governance'
];

type Capability =
 'hr' |
 'payroll' |
 'payrollProvision' |
 'procurement' |
 'wholesale' |
 'expenses' |
 'classification' |
 'retail' |
 'offline';

type Capabilities=Partial<Record<Capability,boolean>>;

type Result={
 key:string;
 capabilities:Capabilities;
 unavailable:boolean;
 checkedAt:number;
};

type Probe={
 key:Capability;
 url:string;
 accept?:(data:any)=>boolean;
};

const roleLabel=(role:string)=>
 role.toLowerCase().split('_')
  .map(word=>word.charAt(0).toUpperCase()+word.slice(1))
  .join(' ');

export function scopedTabsFor(roles:string[]){

 if(roles.includes('WAREHOUSE_MANAGER')){
  return roles.includes('RETAIL_CENTRAL_OPERATOR')?[...WAREHOUSE_TABS,'Replenishment planner']:WAREHOUSE_TABS;
 }

 if(roles.includes('BRANCH_MANAGER')){
  return BRANCH_TABS;
 }

 return [];

}

function hasAny(roles:string[],codes:string[]){
 return codes.some(code=>roles.includes(code));
}

function link(label:string,href:string):Entry{
 return {label,href};
}

export async function readCapability(
 url:string,
 signal:AbortSignal
){

 const response=await fetch(url,{
  credentials:'same-origin',
  cache:'no-store',
  signal
 });

 const data=await response.json().catch(()=>null);

 return {
  ok:response.ok&&data!==null,
  status:response.status,
  data
 };

}

export function useScopedNavigation(
 roles:string[],
 ready:boolean,
 tabs:string[],
 scope:string
){

 const roleKey=roles.slice().sort().join('|');
 const allowed=ready&&Boolean(roleKey)&&
  !roles.includes('EMPLOYEE');

 const [revision,setRevision]=useState(0);

 const refresh=useCallback(()=>{
  setRevision(value=>value+1);
 },[]);

 const key=allowed
  ?scope+'|'+roleKey+'|'+revision
  :'';

 const [result,setResult]=useState<Result>({
  key:'',
  capabilities:{},
  unavailable:false,
  checkedAt:0
 });

 useEffect(()=>{

  if(!key){
   setResult({key:'',capabilities:{},unavailable:false,checkedAt:0});
   return;
  }

  const controller=new AbortController();

  const assigned=roleKey.split('|');

  const warehouse=assigned.includes('WAREHOUSE_MANAGER');
  const branch=assigned.includes('BRANCH_MANAGER');

  const hr=hasAny(assigned,['HR_MANAGER','HR_OFFICER']);

  const payroll=hasAny(assigned,[
   'PAYROLL_MANAGER','PAYROLL_OFFICER'
  ]);

  const finance=hasAny(assigned,[
   'FINANCE_MANAGER','FINANCE_OFFICER'
  ]);

  const procurement=warehouse||branch||hasAny(assigned,[
   'PROCUREMENT_MANAGER','PROCUREMENT_OFFICER'
  ]);

  const wholesale=hasAny(assigned,[
   'WHOLESALE_MANAGER','WHOLESALE_OFFICER'
  ]);

  const expense=warehouse||branch||finance||
   assigned.includes('EXPENSE_OFFICER');

  const probes:Probe[]=[];

  if(hr){
   probes.push({
    key:'hr',
    url:'/api/v1/hr/session',
    accept:data=>Boolean(data.capabilities)
   });
  }

  if(payroll||hr){
   probes.push({
    key:'payroll',
    url:'/api/v1/hr/payroll/session',
    accept:data=>data.authenticated===true&&
     data.canPrepare===true&&Array.isArray(data.roles)
   });
  }

  if(procurement){
   probes.push({
    key:'procurement',
    url:'/api/v1/procurement/session',
    accept:data=>Array.isArray(data.roles)
   });
  }

  if(wholesale){
   probes.push({
    key:'wholesale',
    url:'/api/v1/wholesale/session',
    accept:data=>Array.isArray(data.roles)
   });
  }

  if(expense){
   probes.push({
    key:'expenses',
    url:'/api/v1/expenses/session',
    accept:data=>typeof data.actorId==='string'
   });
  }

  if(warehouse||branch){
   probes.push({
    key:'classification',
    url:'/api/v1/enterprise-configuration/item-classifications',
    accept:Array.isArray
   });
  }

  if(branch){
   probes.push({
    key:'retail',
    url:'/api/v1/retail-ops/locations',
    accept:Array.isArray
   });

   probes.push({
    key:'offline',
    url:'/api/v1/pos/offline/authorizations?page=1',
    accept:Array.isArray
   });
  }

  async function verify(){

   const caps:Capabilities={};
   let unavailable=false;

   await Promise.all(probes.map(async probe=>{

    try{

     const answer=await readCapability(
      probe.url,controller.signal
     );

     caps[probe.key]=answer.ok&&
      (!probe.accept||probe.accept(answer.data));

     if(
      !caps[probe.key]&&
      answer.status!==401&&
      answer.status!==403
     ){
      unavailable=true;
     }

     if(probe.key==='payroll'){
      caps.payrollProvision=
       caps.payroll===true&&answer.data.canProvision===true;
     }

    }catch{

     caps[probe.key]=false;

     if(!controller.signal.aborted){
      unavailable=true;
     }

    }

   }));

   if(!controller.signal.aborted){
    setResult({
     key,
     capabilities:caps,
     unavailable,
     checkedAt:Date.now()
    });
   }

  }

  void verify();

  return ()=>controller.abort();

 },[key,roleKey]);

 const pending=Boolean(key)&&result.key!==key;

 const caps=result.key===key&&Boolean(key)
  ?result.capabilities:{};

 const unavailable=result.key===key&&
  result.unavailable;

 /*
  Do not reuse a capability result from another scope.
  Revalidate periodically or after returning to the
  application, without storing capability data locally.
 */

 useEffect(()=>{

  if(!allowed||pending)return;

  function refreshIfDue(){

   if(
    document.visibilityState==='visible'&&
    Date.now()-result.checkedAt>=45000
   ){
    refresh();
   }

  }

  const timer=window.setInterval(refreshIfDue,60000);

  window.addEventListener('focus',refreshIfDue);
  document.addEventListener(
   'visibilitychange',refreshIfDue
  );

  return ()=>{

   window.clearInterval(timer);

   window.removeEventListener(
    'focus',refreshIfDue
   );

   document.removeEventListener(
    'visibilitychange',refreshIfDue
   );

  };

 },[
  allowed,
  pending,
  result.checkedAt,
  refresh
 ]);

 const groups=useMemo(()=>{

  if(!allowed)return [];

  const permitted=new Set(tabs);

  const list:Group[]=GROUPS.map(group=>({
   ...group,
   entries:group.entries.filter(entry=>
    Boolean(entry.tab&&permitted.has(entry.tab))
   )
  })).filter(group=>group.entries.length>0);

  function add(
   id:string,
   title:string,
   icon:string,
   entries:Entry[]
  ){

   if(!entries.length)return;

   const existing=list.find(group=>group.id===id);

   if(existing){
    existing.entries=[...existing.entries,...entries];
   }else{
    list.push({id,title,icon,entries});
   }

  }

  const warehouse=roles.includes('WAREHOUSE_MANAGER');
  const branch=roles.includes('BRANCH_MANAGER');

  const hr=hasAny(roles,[
   'HR_MANAGER','HR_OFFICER'
  ]);

  const finance=hasAny(roles,[
   'FINANCE_MANAGER','FINANCE_OFFICER'
  ]);

  if(branch||warehouse){add('inventory','Inventory','inventory',[link('Operational supplies','/admin/operational-supplies')]);}

  if(caps.classification){
   add('products','Products','products',[
    link('Product classifications','/admin/item-classifications')
   ]);
  }

  if(branch||finance||caps.retail||caps.offline){

   add('retail','Retail & POS','retail',[
    ...(branch||finance?[
     link('Retail operations directory','/retail-ops')
    ]:[]),
    ...(caps.retail?[
     link('Sales and returns','/admin/retail')
    ]:[]),
    ...(caps.offline?[
     link('Offline POS control center','/offline-pos')
    ]:[])
   ]);

  }

  if(caps.procurement){
   add('procurement','Procurement','procurement',[
    link(branch&&!warehouse?'Purchase requisitions':'Procurement execution','/procurement')
   ]);
  }

  if(caps.wholesale){
   add('wholesale','Wholesale','wholesale',[
    link('Wholesale operations','/wholesale')
   ]);
  }

  if(finance||caps.expenses){

   add('finance','Finance','finance',[
    ...(finance?[
     link(roles.includes('RETAIL_CENTRAL_OPERATOR')?'Daily accounts':'Finance workspace','/admin/finance-workspace')
    ]:[]),
    ...(caps.expenses?[
     link('Expenses & petty cash','/admin/expenses')
    ]:[])
   ]);

  }

  if(warehouse||branch||finance){

   add('analytics','Analytics','analytics',[
    link('Authorized business reporting','/admin/business-intelligence')
   ]);

  }

  if(caps.hr||branch||hr){

   add('hr','Human Resources','hr',[
    ...(caps.hr?[
     link('HR workspace','/admin/hr')
    ]:[]),
    ...(branch||hr?[
     link('Workforce directory','/branch/workforce')
    ]:[])
   ]);

  }

  if(caps.payroll){

   add('payroll','Payroll','hr',[
    link('Payroll workspace','/admin/hr/payroll'),
    link('Advanced payroll','/admin/hr/payroll/advanced'),
    link('Payroll reporting','/admin/hr/payroll/reporting'),
    link('Payroll settlements','/admin/hr/payroll/settlements'),
    ...(caps.payrollProvision?[
     link('Payroll accounts','/admin/hr/payroll/accounts')
    ]:[])
   ]);

  }

  return list;

 },[
  allowed,
  roleKey,
  tabs.join('|'),
  key,
  result
 ]);

 return {groups,pending,unavailable,refresh};

}

export function ScopedPortalSidebar({
 roles,pathname
}:{
 roles:string[];
 pathname:string;
}){

 const [open,setOpen]=useState(false);
 const [all,setAll]=useState(false);
 const [signingOut,setSigningOut]=useState(false);
 const [error,setError]=useState('');

 const scoped=useScopedNavigation(
  roles,true,scopedTabsFor(roles),pathname
 );

 const profile=retailRole(roles);
 const retail=profile==='central'||profile==='branch'?profile:null;
 const items=retail?dailyEntries(retail,scoped.groups):[];
 const advanced=retail?advancedGroups(scoped.groups,items):scoped.groups;
 useEffect(()=>{
  setOpen(false);setAll(false);
 },[pathname]);

 async function logout(){

  if(signingOut)return;

  setSigningOut(true);
  setError('');

  try{

   const response=await fetch('/api/admin-session/logout',{
    method:'POST',
    credentials:'same-origin',
    cache:'no-store'
   });

   if(!response.ok)throw new Error('Unable to sign out.');

   window.location.replace('/admin');

  }catch(error){

   setError(error instanceof Error
    ?error.message:'Sign-out failed.');

  }finally{
   setSigningOut(false);
  }

 }

 // Keep verified session navigation available for retry and sign-out.

 return <aside
  className="wf-portal-navigation wf-u4-sidebar"
  aria-label="Authorized workspaces"
  aria-busy={scoped.pending}
 >
  {!scoped.pending&&(!retail||(all&&!items.some(item=>item.entry.href===pathname)))&&<PortalWorkspaceContext groups={scoped.groups} activeKey={pathname}/>}

  <div className="wf-u5-brand">

   <span aria-hidden="true">W</span>

   <div>
    <strong>walkify.</strong>
    <small>Retail Management</small>
   </div>

  </div>

  <div className="wf-u4-sidebar-heading">
   <strong>{retail?'Daily work':'My workspaces'}</strong>
   <small>{retailRole(roles)==='central'?'Central Operations & Accounts':
    retailRole(roles)==='branch'?'Branch Manager / Cashier':roles.map(roleLabel).join(' / ')}</small>

  </div>

  <button type="button"
   className="wf-u4-menu-toggle"
   aria-expanded={open}
   aria-controls="wf-u4-menu"
   onClick={()=>setOpen(value=>!value)}
  >
   {open?'Close workspaces':'Open workspaces'}
  </button>

  <nav
   id="wf-u4-menu"
   className={'wf-u4-menu'+(retail?' wf-retail-menu':'')+(open?' wf-u4-open':'')}
  >

   {scoped.pending&&
    <p role="status">Verifying available workspaces...</p>
   }

   {scoped.unavailable&&
    <p role="status" className="wf-u5-access-note">
     Some access checks could not be completed.
     Refresh access to try again.
    </p>
   }

   {!scoped.pending&&!scoped.groups.length&&
    <p className="wf-u5-access-note">
     No permitted operational workspace is currently verified.
    </p>
   }

   <button
    type="button"
    className="wf-u5-access-refresh"
    disabled={scoped.pending}
    onClick={scoped.refresh}
   >
    <Icon name="refresh"/>
    Refresh access
   </button>

   {retail&&<DailyMenu items={items} tab={pathname} all={all} toggle={()=>setAll(value=>!value)} close={()=>setOpen(false)}/>}
   {(!retail||all)&&advanced.map(group=>
    <div
     key={group.id}
     data-wf-u4-group={group.id}
     className="wf-u4-group"
    >

     <div className="wf-u4-group-heading">
      <Icon name={group.icon}/>
      <strong>{group.title}</strong>
     </div>

     {group.entries.map(entry=>{

      const href=entry.href||
       workspaceHref(entry.tab||'');

      const active=entry.href===pathname;

      return <Link
       key={href}
       href={href}
       prefetch={false}
       className={'wf-u4-link'+(active?' active':'')}
       aria-current={active?'page':undefined}
      >
       {entry.label}
      </Link>;

     })}

    </div>
   )}

   <button
    type="button"
    className="wf-u4-logout"
    disabled={signingOut}
    onClick={()=>void logout()}
   >
    {signingOut?'Signing out...':'Sign out'}
   </button>

   {error&&<p role="alert">{error}</p>}

  </nav>

 </aside>;

}
