import {dailyFinance} from './FinanceNavigation';
import type {ReactNode} from 'react';

// R15U1_SHARED_NAVIGATION_MODEL

export type Entry={
 label:string;
 tab?:string;
 href?:string;
 access?:'HQ'|'STAFF';
 keywords?:string;
};

export type Group={
 id:string;
 title:string;
 icon:string;
 entries:Entry[];
};

export const HQ_TABS=[
   'Overview',...dailyFinance.map(r=>r[0]),'Stock','Stock movements','Warehouse inventory',
   'Catalog','Purchasing','Transfers','Stock requests','Replenishment planner',
   'Replenishment approvals','Dispatch & receiving',
   'Transfer exceptions','Stock adjustment','Stock counts',
   'Count history','Customers','Clearance sales',
   'Clearance exceptions','Clearance finance',
   'Branch reconciliation','Governance','Staff Management',
   'Reports','Inventory intelligence','Replenishment intelligence',
   'Aging inventory','Attention','Fulfillment analytics',
   'Demand planning','POS demand forecast','Forecast accuracy',
   'Stock availability history','Stockout intelligence',
   'Availability-adjusted demand','Replenishment'
 ];

export const tabEntry=(tab:string,label=tab,keywords=''):Entry=>({
 tab,label,keywords
});

const taskNames:Record<string,string>={
 '/admin/finance-reconciliation':'Review payments',
 '/admin/financial-reconciliation':'Check ledger coverage',
 '/admin/payment-reconciliation':'Resolve payment issues',
 '/admin/finance-workspace':'Payables & period controls',
 '/admin/accounting-integration':'Review accounting entries',
 '/admin/finance-command-center':'Finance approvals & alerts',
 '/admin/expenses':'Full expense controls',
 '/admin/commercial-settlements':'Supplier settlements',
 '/admin/financial-cutover':'Opening evidence & cutover',
 '/admin/hr/lifecycle':'Staff changes',
 '/admin/hr/workforce/resolution':'Resolve attendance & leave',
 '/admin/hr/payroll/reporting':'Payroll reports',
 '/admin/hr/workforce/reporting':'Workforce reports',
 '/admin/retail':'Sales & returns',
 '/retail-ops':'Retail operations',
 '/admin/locations':'Warehouses & branches'
};
export const taskLink=(label:string,href:string):Entry=>({
 label:taskNames[href]||label,href,keywords:label
});

const linkEntry=(
 label:string,
 href:string,
 access:'HQ'|'STAFF'='HQ',
 keywords=''
):Entry=>({...taskLink(label,href),access,keywords:label+' '+keywords});

export const GROUPS:Group[]=[

 {
  id:'overview',
  title:'Overview',
  icon:'dashboard',
  entries:[
   tabEntry('Overview','Dashboard','business overview daily tasks results'),
   tabEntry('Attention','Operational priorities')
  ]
 },

 {
  id:'retail',
  title:'Retail & POS',
  icon:'retail',
  entries:[
   tabEntry('Customers','Customers & loyalty'),
   tabEntry('Clearance sales','Clearance campaigns'),
   tabEntry('Clearance exceptions'),
   linkEntry('Retail management','/admin/retail'),
   linkEntry('Retail operations','/retail-ops'),
   linkEntry('Offline POS control center','/offline-pos'),
   linkEntry('Corrective actions','/retail-ops/corrective-actions')
  ]
 },

 {
  id:'products',
  title:'Products',
  icon:'products',
  entries:[
   tabEntry('Catalog','Product catalog','sku barcode variants pricing labels'),
   linkEntry('Product classifications','/admin/item-classifications','STAFF')
  ]
 },

 {
  id:'inventory',
  title:'Inventory',
  icon:'inventory',
  entries:[
   tabEntry('Stock','Stock by location'),
   tabEntry('Warehouse inventory'),
   linkEntry('Operational supplies','/admin/operational-supplies','STAFF'),
   tabEntry('Branch stock'),
   tabEntry('Stock requests','Stock requests','branch pos carton stock requests'),
   tabEntry('Stock movements'),
   tabEntry('Transfers','Stock transfers'),
   tabEntry('Dispatch & receiving'),
   tabEntry('Transfer exceptions'),
   tabEntry('Stock counts','Physical stock counts'),
   tabEntry('Count history','Stock count history'),
   tabEntry('Stock adjustment'),
   tabEntry('Aging inventory'),
   tabEntry('Replenishment','Review replenishment requests','branch stock requests'),
   tabEntry('Replenishment planner'),
   tabEntry('Replenishment approvals')
  ]
 },

 {
  id:'procurement',
  title:'Procurement',
  icon:'procurement',
  entries:[
   tabEntry('Purchasing','Purchasing management','supplier purchase order receipt'),
   linkEntry('Purchasing & procurement','/procurement','HQ',
    'purchasing management procurement execution requisition suppliers purchase orders receiving invoices quality control')
  ]
 },

 {
  id:'wholesale',
  title:'Wholesale',
  icon:'wholesale',
  entries:[
   linkEntry('Wholesale operations','/wholesale','HQ',
    'customers quotations orders delivery collections')
  ]
 },

 {
  id:'finance',
  title:'Finance',
  icon:'finance',
  entries:[
   ...dailyFinance.map(([tab,,label,keywords])=>tabEntry(tab,label,keywords)),
   linkEntry('Client setup','/admin/system-configuration?section=setup','HQ','onboarding opening balances'),
   linkEntry('Finance workspace','/admin/finance-workspace'),
   linkEntry('Enterprise accounting','/admin/accounting-integration'),
   linkEntry('Finance command center','/admin/finance-command-center'),
   linkEntry('Financial statements','/admin/financial-statements'),
   linkEntry('Expenses & petty cash','/admin/expenses','STAFF'),
   linkEntry('Finance reconciliation','/admin/finance-reconciliation'),
   linkEntry('Financial reconciliation','/admin/financial-reconciliation'),
   linkEntry('Payment reconciliation','/admin/payment-reconciliation'),
   linkEntry('Retail finance','/admin/retail-finance'),
   linkEntry('Retail finance cases','/admin/retail-finance/cases'),
   linkEntry('Historical retail finance','/admin/retail-finance/historical'),
   linkEntry('Finance operations','/admin/finance-operations'),
   linkEntry('Commercial settlements','/admin/commercial-settlements'),
   linkEntry('Finance casework','/admin/finance-casework'),
   linkEntry('Customer finance','/admin/customer-finance'),
   linkEntry('Inventory costing','/admin/inventory-costing'),
   linkEntry('Closing oversight','/admin/closing-oversight'),
   tabEntry('Branch reconciliation'),
   tabEntry('Clearance finance')
  ]
 },

 {
  id:'hr',
  title:'Human Resources',
  icon:'hr',
  entries:[
   linkEntry('HR workspace','/admin/hr'),
   linkEntry('HR administration','/admin/hr/administration'),
   linkEntry('Employee accounts','/admin/hr/employee-accounts'),
   linkEntry('Employee lifecycle','/admin/hr/lifecycle'),
   linkEntry('Workforce management','/admin/hr/workforce'),
   linkEntry('Branch workforce directory','/branch/workforce'),
   linkEntry('Workforce amendments','/admin/hr/workforce/amendments'),
   linkEntry('Workforce calendar','/admin/hr/workforce/calendar'),
   linkEntry('Leave cancellation','/admin/hr/workforce/leave-cancellation'),
   linkEntry('Workforce reporting','/admin/hr/workforce/reporting'),
   linkEntry('Workforce resolution','/admin/hr/workforce/resolution'),
   linkEntry('Performance management','/admin/hr/performance'),
   linkEntry('Payroll workspace','/admin/hr/payroll'),
   linkEntry('Payroll accounts','/admin/hr/payroll/accounts'),
   linkEntry('Advanced payroll','/admin/hr/payroll/advanced'),
   linkEntry('Payroll reporting','/admin/hr/payroll/reporting'),
   linkEntry('Payroll settlements','/admin/hr/payroll/settlements'),
   linkEntry('Payroll financial operations','/admin/payroll-financial-operations'),
   linkEntry('Payroll funding operations','/admin/payroll-financial-operations/funding-operations'),
   linkEntry('Payroll release controls','/admin/payroll-financial-operations/release-controls')
  ]
 },

 {
  id:'analytics',
  title:'Analytics',
  icon:'analytics',
  entries:[
   tabEntry('Reports','Executive reporting'),
   linkEntry('Business intelligence','/admin/business-intelligence','STAFF'),
   tabEntry('Inventory intelligence'),
   tabEntry('Replenishment intelligence'),
   tabEntry('Fulfillment analytics'),
   tabEntry('Demand planning'),
   tabEntry('POS demand forecast'),
   tabEntry('Forecast accuracy'),
   tabEntry('Stock availability history'),
   tabEntry('Stockout intelligence'),
   tabEntry('Availability-adjusted demand')
  ]
 },

 {
  id:'administration',
  title:'Administration',
  icon:'administration',
  entries:[
   tabEntry('Staff Management','Users & staff access'),
   tabEntry('Governance'),
   linkEntry('Finance controls','/admin/finance-controls'),
   linkEntry('Financial cutover controls','/admin/financial-cutover'),
   linkEntry('Warehouses & branches','/admin/locations','HQ','locations stores physical sites'),
   linkEntry('System configuration','/admin/system-configuration','HQ','feature controls account mappings financial activation'),
   linkEntry('Procurement settings','/admin/procurement-settings','HQ','procurement approval policy purchasing requisition readiness'),
   linkEntry('Advanced administration','/admin/advanced')
  ]
 }

];

const PATHS:Record<string,ReactNode>={

 dashboard:<>
  <rect x="3" y="3" width="7" height="7" rx="1"/>
  <rect x="14" y="3" width="7" height="7" rx="1"/>
  <rect x="3" y="14" width="7" height="7" rx="1"/>
  <rect x="14" y="14" width="7" height="7" rx="1"/>
 </>,

 retail:<>
  <path d="M4 8h16l-1 13H5L4 8Z"/>
  <path d="M8 9V6a4 4 0 0 1 8 0v3"/>
 </>,

 products:<>
  <path d="m12 3 9 5v9l-9 5-9-5V8l9-5Z"/>
  <path d="m3 8 9 5 9-5M12 13v9"/>
 </>,

 inventory:<>
  <path d="M3 21V8l9-5 9 5v13"/>
  <path d="M7 21V12h10v9M7 16h10"/>
 </>,

 procurement:<>
  <path d="M3 3h2l3 12h11l3-9H6"/>
  <circle cx="9" cy="20" r="1"/>
  <circle cx="18" cy="20" r="1"/>
 </>,

 wholesale:<>
  <path d="M3 5h12v12H3zM15 10h4l3 4v3h-7"/>
  <circle cx="7" cy="19" r="2"/>
  <circle cx="18" cy="19" r="2"/>
 </>,

 finance:<>
  <rect x="3" y="5" width="18" height="15" rx="2"/>
  <path d="M3 9h18M15 14h3"/>
 </>,

 hr:<>
  <circle cx="9" cy="7" r="3"/>
  <path d="M3 21v-3a6 6 0 0 1 12 0v3"/>
  <path d="M16 4a3 3 0 0 1 0 6M17 14a5 5 0 0 1 4 5v2"/>
 </>,

 analytics:<>
  <path d="M3 3v18h18M7 16v-5M12 16V7M17 16V4"/>
 </>,

 administration:<>
  <circle cx="12" cy="12" r="4"/>
  <path d="M12 2v3M12 19v3M2 12h3M19 12h3
   M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>
 </>,

 search:<>
  <circle cx="10" cy="10" r="6"/>
  <path d="m15 15 6 6"/>
 </>,

 menu:<path d="M3 6h18M3 12h18M3 18h18"/>,

 chevron:<path d="m9 5 7 7-7 7"/>,

 refresh:<>
  <path d="M20 7v5h-5M4 17v-5h5"/>
  <path d="M5 8a8 8 0 0 1 13-3l2 7M4 12l2 7a8 8 0 0 0 13-3"/>
 </>,

 logout:<>
  <path d="M10 4H4v16h6M10 12h11m-4-4 4 4-4 4"/>
 </>,

 user:<>
  <circle cx="12" cy="8" r="4"/>
  <path d="M4 21v-2a8 8 0 0 1 16 0v2"/>
 </>,

 close:<path d="m5 5 14 14M19 5 5 19"/>

};

export function Icon({name}:{name:string}){
 return <svg
  width="19"
  height="19"
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  strokeWidth="1.65"
  strokeLinecap="round"
  strokeLinejoin="round"
  aria-hidden="true"
 >
  {PATHS[name]||PATHS.dashboard}
 </svg>;
}


export function workspaceHref(tab:string):string {
 return '/admin?workspaceTab='+encodeURIComponent(tab);
}

export function routeGroup(pathname:string) {
 return GROUPS.find(group=>
  group.entries.some(entry=>entry.href===pathname)
 );
}

// Preserve the legacy tab when it is the only authorized purchasing entry.
export function purchasingLinks(group:Group){
 if(!group.entries.some(e=>e.href==='/procurement'))return group;
 return {...group,entries:group.entries.filter(e=>e.tab!=='Purchasing')};
}
export const HQ_GROUPS=GROUPS.map(group=>({
 ...group,
 entries:group.entries.filter(entry=>
  Boolean(entry.href)||
  Boolean(entry.tab&&HQ_TABS.includes(entry.tab))
 )
})).map(purchasingLinks).filter(group=>group.entries.length>0);
