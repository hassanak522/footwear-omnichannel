
'use client';

import {useEffect,useState} from 'react';
import './workspace-menu.css';
import Link from 'next/link';
import type {Entry,Group} from './EnterpriseNavigationModel';
import {Icon,workspaceHref} from './EnterpriseNavigationModel';

type Cluster={label:string;keys:string[]};

const spec:Record<string,Cluster[]>={
 overview:[
  {label:'Business overview',keys:['Overview']},
  {label:'Operational priorities',keys:['Attention']}
 ],
 retail:[
  {label:'Retail operations',keys:[
   '/admin/retail','/retail-ops','/retail-ops/corrective-actions'
  ]},
  {label:'Customers & promotions',keys:[
   'Customers','Clearance sales','Clearance exceptions'
  ]},
  {label:'POS controls',keys:['/offline-pos']}
 ],
 products:[
  {label:'Product catalog',keys:[
   'Catalog','/admin/item-classifications'
  ]}
 ],
 inventory:[
  {label:'Stock management',keys:[
   'Stock','Warehouse inventory','Branch stock',
   'Stock movements','Aging inventory'
  ]},
  {label:'Stock requests',keys:['Stock requests']},
  {label:'Transfers & dispatch',keys:[
   'Transfers','Dispatch & receiving','Transfer exceptions'
  ]},
  {label:'Stock control',keys:[
   'Stock counts','Count history','Stock adjustment'
  ]},
  {label:'Replenishment',keys:[
   'Replenishment planner','Replenishment','Replenishment approvals'
  ]}
 ],
 procurement:[
  {label:'Purchasing & suppliers',keys:['/procurement','Purchasing']}
 ],
 wholesale:[
  {label:'Wholesale operations',keys:['/wholesale']}
 ],
 finance:[
  {label:'Finance overview',keys:[
   '/admin/finance-command-center','/admin/retail-finance',
   '/admin/retail-finance/historical'
  ]},
  {label:'Sales & receivables',keys:[
   '/admin/customer-finance','Clearance finance'
  ]},
  {label:'Purchases & payables',keys:[
   '/admin/finance-workspace','/admin/finance-operations',
   '/admin/commercial-settlements'
  ]},
  {label:'Expenses & cash',keys:['/admin/expenses']},
  {label:'Reconciliation & cases',keys:[
   '/admin/finance-reconciliation','/admin/financial-reconciliation',
   '/admin/payment-reconciliation','/admin/finance-casework',
   '/admin/retail-finance/cases','/admin/closing-oversight',
   'Branch reconciliation'
  ]},
  {label:'Accounting & statements',keys:[
   '/admin/financial-statements','/admin/accounting-integration',
   '/admin/inventory-costing'
  ]}
 ],
 hr:[
  {label:'Employees',keys:[
   '/admin/hr','/admin/hr/employee-accounts','/admin/hr/lifecycle'
  ]},
  {label:'Workforce',keys:[
   '/admin/hr/workforce','/branch/workforce',
   '/admin/hr/workforce/calendar','/admin/hr/workforce/amendments',
   '/admin/hr/workforce/leave-cancellation',
   '/admin/hr/workforce/reporting','/admin/hr/workforce/resolution'
  ]},
  {label:'Performance',keys:['/admin/hr/performance']},
  {label:'Payroll',keys:[
   '/admin/hr/payroll','/admin/hr/payroll/accounts',
   '/admin/hr/payroll/advanced','/admin/hr/payroll/reporting',
   '/admin/hr/payroll/settlements','/admin/payroll-financial-operations',
   '/admin/payroll-financial-operations/funding-operations',
   '/admin/payroll-financial-operations/release-controls'
  ]},
  {label:'HR administration',keys:['/admin/hr/administration']}
 ],
 analytics:[
  {label:'Reports & business intelligence',keys:[
   'Reports','/admin/business-intelligence','Fulfillment analytics'
  ]},
  {label:'Inventory & demand analytics',keys:[
   'Inventory intelligence','Replenishment intelligence',
   'Demand planning','POS demand forecast','Forecast accuracy',
   'Stock availability history','Stockout intelligence',
   'Availability-adjusted demand'
  ]}
 ],
 administration:[
  {label:'Users & staff access',keys:['Staff Management']},
  {label:'Governance',keys:['Governance']},
  {label:'Advanced controls',keys:[
   '/admin/advanced','/admin/finance-controls',
   '/admin/financial-cutover'
  ]}
 ]
};

function key(entry:Entry){
 return entry.href||entry.tab||entry.label;
}

export function compactClusters(group:Group){
 const entries=new Map(
  group.entries.map(entry=>[key(entry),entry])
 );
 const assigned=new Set<string>();
 const result:{label:string;entries:Entry[]}[]=[];

 for(const cluster of spec[group.id]||[]){
  const selected:Entry[]=[];

  for(const id of cluster.keys){
   const entry=entries.get(id);

   if(entry&&!assigned.has(id)){
    selected.push(entry);
    assigned.add(id);
   }
  }

  if(selected.length){
   result.push({label:cluster.label,entries:selected});
  }
 }

 // Preserve every permitted destination, including future additions.
 for(const entry of group.entries){
  if(!assigned.has(key(entry))){
   assigned.add(key(entry));
   result.push({label:entry.label,entries:[entry]});
  }
 }

 return result;
}

export default function CompactWorkspaceNavigation({
 group,activeKey,onTab,onHref,staff=false,flat=false
}:{
 group:Group;
 activeKey:string;
 onTab?:(entry:Entry)=>void;
 onHref?:()=>void;
 staff?:boolean;
 flat?:boolean;
}){
 const ownerFinance=group.id==='finance'&&group.entries.some(e=>e.tab==='Finance home');
 const quick=group.entries.filter(e=>['Finance home','Customer Khata','Supplier Khata','Daily expenses','Cash and bank','Profit report'].includes(e.tab||''));
 const setup=group.entries.filter(e=>['Finance stock','Check balances','Finance automation'].includes(e.tab||'')||e.href==='/admin/system-configuration?section=setup');
 const clusters=ownerFinance?[
  ...quick.map(e=>({label:e.label,entries:[e]})),
  {label:'Review & setup',entries:setup},
  {label:'Advanced accounting',entries:group.entries.filter(e=>!quick.includes(e)&&!setup.includes(e))}
 ].filter(c=>c.entries.length):compactClusters(group);
 const current=clusters.find(cluster=>
  cluster.entries.some(entry=>key(entry)===activeKey)
 );

 const activeCluster=current?key(current.entries[0]):'';
 const [expanded,setExpanded]=useState(activeCluster);
 useEffect(()=>setExpanded(activeCluster),[activeKey,activeCluster]);

 function render(entry:Entry,label:string,selected:boolean){
  const className=staff?'wf-u4-link'+(selected?' active':''):'wf-submenu-entry'+
   (selected?' wf-selected':'');

  if(entry.href||!onTab){
   return <Link
    key={key(entry)}
    href={entry.href||workspaceHref(entry.tab||'Overview')}
    prefetch={false}
    className={className}
    title={entry.label}
    aria-current={key(entry)===activeKey?'page':undefined}
    onClick={onHref}
   >{label}</Link>;
  }

  return <button
   key={key(entry)}
   type="button"
   className={className}
   title={entry.label}
   aria-current={key(entry)===activeKey?'page':undefined}
   onClick={()=>onTab(entry)}
  >{label}</button>;
 }

 const item=(entry:Entry)=>render(entry,entry.label,key(entry)===activeKey);
 return <div className="wf-r21-clusters">
  {clusters.map(cluster=>{
   const primary=cluster.entries[0];
   const id=key(primary);
   if(flat||group.entries.length<=6||cluster.entries.length===1){
    return cluster.entries.map(item);
   }
   const open=expanded===id;
   return <div className="wf-r21-cluster" key={id}>
    <button type="button" className="ux3-toggle"
     data-active={activeCluster===id}
     aria-expanded={open} onClick={()=>setExpanded(open?'':id)}>
     <span>{cluster.label}</span><Icon name="chevron"/>
    </button>
    {open&&<div className="wf-r21-related">{cluster.entries.map(item)}</div>}
   </div>;
  })}
 </div>;
}
