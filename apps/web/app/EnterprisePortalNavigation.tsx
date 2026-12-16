
'use client';

import {useEffect,useState} from 'react';
import Link from 'next/link';

const groups=[
 {
  title:'Overview',
  links:[
   ['Main workspace','/admin']
  ]
 },
 {
  title:'Retail & POS',
  links:[
   ['Sales and returns','/admin/retail'],
   ['Retail overview','/retail-ops'],
   ['Corrective actions','/retail-ops/corrective-actions']
  ]
 },
 {
  title:'Products',
  links:[
   ['Product classifications','/admin/item-classifications']
  ]
 },
 {
  title:'Procurement',
  links:[
   ['Procurement workspace','/procurement']
  ]
 },
 {
  title:'Wholesale',
  links:[
   ['Wholesale workspace','/wholesale'],
   ['Commercial settlements','/admin/commercial-settlements']
  ]
 },
 {
  title:'Finance',
  links:[
   ['Finance workspace','/admin/finance-workspace'],
   ['Enterprise accounting','/admin/accounting-integration'],
   ['Finance command center','/admin/finance-command-center'],
   ['Financial statements','/admin/financial-statements'],
   ['Expenses','/admin/expenses'],
   ['Finance reconciliation','/admin/finance-reconciliation'],
   ['Financial reconciliation','/admin/financial-reconciliation'],
   ['Payment reconciliation','/admin/payment-reconciliation'],
   ['Retail finance','/admin/retail-finance'],
   ['Retail finance cases','/admin/retail-finance/cases'],
   ['Historical retail finance','/admin/retail-finance/historical'],
   ['Finance operations','/admin/finance-operations'],
   ['Finance casework','/admin/finance-casework'],
   ['Customer finance','/admin/customer-finance'],
   ['Inventory costing','/admin/inventory-costing'],
   ['Closing oversight','/admin/closing-oversight']
  ]
 },
 {
  title:'Human Resources',
  links:[
   ['HR workspace','/admin/hr'],
   ['HR administration','/admin/hr/administration'],
   ['Employee accounts','/admin/hr/employee-accounts'],
   ['Employee lifecycle','/admin/hr/lifecycle'],
   ['Workforce management','/admin/hr/workforce'],
   ['Workforce amendments','/admin/hr/workforce/amendments'],
   ['Workforce calendar','/admin/hr/workforce/calendar'],
   ['Leave cancellation','/admin/hr/workforce/leave-cancellation'],
   ['Workforce reporting','/admin/hr/workforce/reporting'],
   ['Workforce resolution','/admin/hr/workforce/resolution'],
   ['Performance management','/admin/hr/performance'],
   ['Payroll workspace','/admin/hr/payroll'],
   ['Payroll accounts','/admin/hr/payroll/accounts'],
   ['Advanced payroll','/admin/hr/payroll/advanced'],
   ['Payroll reporting','/admin/hr/payroll/reporting'],
   ['Payroll settlements','/admin/hr/payroll/settlements'],
   ['Payroll financial operations','/admin/payroll-financial-operations'],
   ['Funding operations','/admin/payroll-financial-operations/funding-operations'],
   ['Release controls','/admin/payroll-financial-operations/release-controls']
  ]
 },
 {
  title:'Analytics',
  links:[
   ['Business intelligence','/admin/business-intelligence']
  ]
 },
 {
  title:'Administration',
  links:[
   ['Advanced administration','/admin/advanced'],
   ['Finance controls','/admin/finance-controls'],
   ['Financial cutover','/admin/financial-cutover']
  ]
 }
];

export default function EnterprisePortalNavigation({
 pathname
}:{
 pathname:string;
}){

 const [roles,setRoles]=useState<string[]>([]);
 const [open,setOpen]=useState(false);
 const [verifiedPath,setVerifiedPath]=useState('');
 const [expanded,setExpanded]=useState<string[]>([]);

 useEffect(()=>{
  setOpen(false);

  const group=groups.find(group=>
   group.links.some(link=>link[1]===pathname)
  );

  if(group){
   setExpanded(previous=>
    previous.includes(group.title)
     ?previous:[...previous,group.title]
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

 const isHQ=
  verifiedPath===pathname&&
  roles.includes('SUPER_ADMIN')&&
  !roles.some(role=>[
   'EMPLOYEE',
   'FINANCE_MANAGER',
   'FINANCE_OFFICER'
  ].includes(role));

 if(!isHQ)return null;

 return (
  <aside className="wf-portal-navigation">

   <button
    type="button"
    className="wf-portal-nav-toggle"
    aria-expanded={open}
    aria-controls="wf-portal-destinations"
    onClick={()=>setOpen(value=>!value)}
   >
    {open?'Close workspaces':'Business workspaces'}
   </button>

   <nav
    id="wf-portal-destinations"
    className={
     'wf-portal-destinations'+
     (open?' wf-portal-nav-open':'')
    }
    aria-label="Enterprise workspace navigation"
   >

    <p className="wf-portal-nav-caption">
     BUSINESS WORKSPACES
    </p>

    {groups.map(group=>(
     <details
      key={group.title}
      open={expanded.includes(group.title)}
     >

      <summary
       className={
        group.links.some(link=>link[1]===pathname)
         ?'wf-portal-group-active':''
       }
       onClick={event=>{
        event.preventDefault();
        setExpanded(previous=>
         previous.includes(group.title)
          ?previous.filter(value=>value!==group.title)
          :[...previous,group.title]
        );
       }}
      >
       {group.title}
      </summary>

      {group.links.map(([label,href])=>(
       <Link
        key={href}
        href={href}
        prefetch={false}
        onClick={()=>setOpen(false)}
        aria-current={
         href===pathname?'page':undefined
        }
        className={
         href===pathname?'wf-portal-nav-active':''
        }
       >
        {label}
       </Link>
      ))}

     </details>
    ))}

    <small className="wf-portal-nav-note">
     Destination-specific access checks remain active.
    </small>

   </nav>

  </aside>
 );

}
