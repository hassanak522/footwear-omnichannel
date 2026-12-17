'use client';

import {useEffect,useMemo,useState} from 'react';
import Link from 'next/link';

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
 'workforce' |
 'retail' |
 'offline';

type Capabilities=Partial<Record<Capability,boolean>>;

type Result={
 key:string;
 capabilities:Capabilities;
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
  return WAREHOUSE_TABS;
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

 const key=allowed?scope+'|'+roleKey:'';

 const [result,setResult]=useState<Result>({
  key:'',
  capabilities:{}
 });

 useEffect(()=>{

  if(!key){
   setResult({key:'',capabilities:{}});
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

  const procurement=warehouse||hasAny(assigned,[
   'PROCUREMENT_MANAGER','PROCUREMENT_OFFICER'
  ]);

  const wholesale=hasAny(assigned,[
   'WHOLESALE_MANAGER','WHOLESALE_OFFICER'
  ]);

  const expense=warehouse||branch||finance||
   assigned.includes('EXPENSE_OFFICER');

  const today=new Date(Date.now()+5*3600000)
   .toISOString().slice(0,10);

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

  if(branch||hr){
   probes.push({
    key:'workforce',
    url:'/api/v1/hr/workforce/reporting/attendance?from='+
     encodeURIComponent(today)+'&to='+encodeURIComponent(today)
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

   await Promise.all(probes.map(async probe=>{

    try{

     const answer=await readCapability(
      probe.url,controller.signal
     );

     caps[probe.key]=answer.ok&&
      (!probe.accept||probe.accept(answer.data));

     if(probe.key==='payroll'){
      caps.payrollProvision=
       caps.payroll===true&&answer.data.canProvision===true;
     }

    }catch{

     caps[probe.key]=false;

    }

   }));

   if(!controller.signal.aborted){
    setResult({key,capabilities:caps});
   }

  }

  void verify();

  return ()=>controller.abort();

 },[key,roleKey]);

 const pending=Boolean(key)&&result.key!==key;

 const caps=result.key===key&&Boolean(key)
  ?result.capabilities:{};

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

  const finance=hasAny(roles,[
   'FINANCE_MANAGER','FINANCE_OFFICER'
  ]);

  if(caps.classification){
   add('products','Products','products',[
    link('Product classifications','/admin/item-classifications')
   ]);
  }

  if(caps.retail||caps.offline){

   add('retail','Retail & POS','retail',[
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
    link('Procurement execution','/procurement')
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
     link('Finance workspace','/admin/finance-workspace')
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

  if(caps.hr||caps.workforce){

   add('hr','Human Resources','hr',[
    ...(caps.hr?[
     link('HR workspace','/admin/hr')
    ]:[]),
    ...(caps.workforce?[
     link('Workforce management','/branch/workforce')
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
  result
 ]);

 return {groups,pending};

}

export function ScopedPortalSidebar({
 roles,pathname
}:{
 roles:string[];
 pathname:string;
}){

 const [open,setOpen]=useState(false);
 const [signingOut,setSigningOut]=useState(false);
 const [error,setError]=useState('');

 const scoped=useScopedNavigation(
  roles,true,scopedTabsFor(roles),pathname
 );

 useEffect(()=>{
  setOpen(false);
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

 if(!scoped.groups.length&&!scoped.pending)return null;

 return <aside
  className="wf-portal-navigation wf-u4-sidebar"
  aria-label="Authorized workspaces"
 >

  <div className="wf-u4-sidebar-heading">
   <strong>My workspaces</strong>
   <small>{roles.map(roleLabel).join(' / ')}</small>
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
   className={'wf-u4-menu'+(open?' wf-u4-open':'')}
  >

   {scoped.pending&&
    <p role="status">Verifying available workspaces...</p>
   }

   {scoped.groups.map(group=>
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
