'use client';

import {usePathname} from 'next/navigation';
import Link from 'next/link';
import {routeGroup} from './admin/EnterpriseNavigationModel';
import EnterprisePortalNavigation from './EnterprisePortalNavigation';
import type {ReactNode} from 'react';
import './enterprise-portals.css';
import './enterprise-workspace-refinement.css';
import './enterprise-role-workspaces.css';

const TITLES:Record<string,string>={

 'hr':'Human Resources',
 'retail':'Retail Management',
 'retail-ops':'Retail Operations',
 'retail-finance':'Retail Finance',
 'finance-workspace':'Finance Workspace',
 'finance-command-center':'Finance Command Center',
 'finance-reconciliation':'Finance Reconciliation',
 'financial-reconciliation':'Financial Reconciliation',
 'accounting-integration':'Enterprise Accounting',
 'financial-statements':'Financial Statements',
 'payroll-financial-operations':'Payroll Financial Operations',
 'item-classifications':'Product Classifications',
 'business-intelligence':'Business Intelligence',
 'procurement':'Procurement',
 'wholesale':'Wholesale',
 'branch':'Branch Operations',
 'employee':'Employee Workspace',
 'offline-pos':'Offline POS',
 'advanced':'Advanced Administration',
 'corrective-actions':'Corrective Actions',
 'cases':'Finance Casework',
 'historical':'Historical Retail Finance',
 'employee-accounts':'Employee Accounts',
 'lifecycle':'Employee Lifecycle',
 'workforce':'Workforce Management',
 'amendments':'Workforce Amendments',
 'calendar':'Workforce Calendar',
 'leave-cancellation':'Leave Cancellation',
 'resolution':'Workforce Resolution',
 'performance':'Performance Management',
 'funding-operations':'Payroll Funding Operations',
 'release-controls':'Payroll Release Controls'

};

function title(value:string){

 return TITLES[value]||
  value.split('-')
   .filter(Boolean)
   .map(word=>
    word.charAt(0).toUpperCase()+word.slice(1)
   ).join(' ');

}

function area(path:string){

 const matched=routeGroup(path);

 if(matched)return matched.title;

 if(path.startsWith('/admin/hr')||
    path.startsWith('/admin/payroll')){
  return 'Human Resources';
 }

 if(path.startsWith('/procurement')){
  return 'Procurement';
 }

 if(path.startsWith('/wholesale')||
    path.startsWith('/admin/commercial-settlements')){
  return 'Wholesale';
 }

 if(path.startsWith('/admin/retail-finance')){
  return 'Finance';
 }

 if(path.startsWith('/retail-ops')||
    path.startsWith('/admin/retail')||
    path.startsWith('/offline-pos')){
  return 'Retail & POS';
 }

 if(path.startsWith('/branch')){
  return 'Branch Operations';
 }

 if(path.startsWith('/employee')){
  return 'Employee Workspace';
 }

 if(path.startsWith('/admin/item-classifications')){
  return 'Products';
 }

 if(path.startsWith('/admin/business-intelligence')){
  return 'Analytics';
 }

 if(/finance|financial|accounting|expenses|costing|closing|reconciliation/.test(path)){
  return 'Finance';
 }

 return 'Administration';

}

export default function EnterprisePortalFrame({
 children
}:{
 children:ReactNode;
}){

 const pathname=usePathname()||'/';
 // R15D6_FINAL_INTEGRATION

 const segments=pathname.split('/').filter(Boolean);

 const isStandalone=
  pathname.startsWith('/admin/')||
  [
   '/procurement',
   '/wholesale',
   '/retail-ops',
   '/branch',

   '/offline-pos'
  ].some(prefix=>
   pathname===prefix||
   pathname.startsWith(prefix+'/')
  );

 // Leave storefront and main enterprise shell untouched.
 if(!isStandalone)return <>{children}</>;

 const isLogin=segments.some(segment=>
  segment==='login'||segment.endsWith('-login')
 );

 const businessArea=area(pathname);

 const routeTitles:Record<string,string>={
  '/admin/hr/payroll/advanced':'Advanced Payroll',
  '/admin/hr/payroll/accounts':'Payroll Accounts',
  '/admin/hr/payroll/reporting':'Payroll Reporting',
  '/admin/hr/payroll/settlements':'Payroll Settlements',
  '/admin/hr/workforce/reporting':'Workforce Reporting',
  '/admin/retail':'Sales and Merchandise Returns',
  '/branch/workforce':'Workforce Management',
  '/offline-pos':'Offline POS Control Center'
 };

 const pageTitle=routeTitles[pathname]||
  title(segments[segments.length-1]||'Workspace');

 return <div className={
  'wf-portal-frame wf-portal-refined'+(isLogin?' wf-portal-login':'')
 }>

  {!isLogin&&<button
   type="button"
   className="wf30f-skip"
   onClick={()=>{
    const content=document.getElementById(
     'wf30f-portal-content'
    );
    content?.focus();
    content?.scrollIntoView({block:'start'});
   }}>
   Skip to workspace content
  </button>}

  <div className="wf-portal-topbar">

   <div className="wf-portal-brand">

    <span className="wf-portal-brand-mark">W</span>

    <div>
     <strong>walkify<span>.</span></strong>
     <small>Enterprise Management</small>
    </div>

   </div>

   <div className="wf-portal-area">
    {businessArea}
   </div>


   <div className="wf-portal-actions">
    <span className="wf-portal-current">
     {pageTitle}
    </span>
   </div>

  </div>

  {!isLogin&&
   <nav
    className="wf-portal-breadcrumbs"
    aria-label="Workspace breadcrumb"
   >

    <Link
     href="/admin"
     prefetch={false}
    >
     Workspace
    </Link>

    <span aria-hidden="true">/</span>

    <span>{businessArea}</span>

    {pageTitle!==businessArea&&
     <>
      <span aria-hidden="true">/</span>
      <strong aria-current="page">{pageTitle}</strong>
     </>
    }

   </nav>
  }

  <div className="wf-portal-layout">

   {!isLogin&&(
    <EnterprisePortalNavigation

     pathname={pathname}
    />
   )}

   <div className="wf-portal-content"
    id="wf30f-portal-content"
    tabIndex={-1}>
    {!isLogin&&<div id="wf-r21b-context-slot"/>}
    {children}
   </div>

  </div>

  <footer className="wf-portal-footer">
   <span>Walkify Enterprise</span>
   <span>{businessArea}</span>
  </footer>

 </div>;

}
