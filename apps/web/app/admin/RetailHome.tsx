'use client';

import Link from 'next/link';
import {Icon} from './EnterpriseNavigationModel';
import type {Group,Entry} from './EnterpriseNavigationModel';
import styles from './retail-home.module.css';

export const HOME='Daily tasks';

export function retailRole(roles:string[]){
 if(roles.includes('SUPER_ADMIN'))return 'owner';
 if(roles.includes('RETAIL_CENTRAL_OPERATOR')&&roles.includes('WAREHOUSE_MANAGER'))return 'central';
 if(roles.includes('BRANCH_MANAGER')&&!roles.includes('WAREHOUSE_MANAGER'))return 'branch';
 return null;
}

type Role=NonNullable<ReturnType<typeof retailRole>>;
type Task=[string,string,string];
const tasks:Record<Role,Task[]>={
 owner:[
  ['Owner approvals','Owner approvals','Review requests and decide exceptions'],
  ['Overview','Business overview','Review sales and performance'],
  ['Attention','Operational priorities','Check stock, shifts and transfers'],
  ['Stock','Stock by location','Compare inventory across locations'],
  ['/admin/finance-workspace','Finance','Review supplier balances and cash differences'],
  ['/admin/expenses','Expenses','Review requests and posted expenses'],
  ['Reports','Reports','Open executive reporting'],
  ['Staff Management','Staff access','Manage users and assignments'],
  ['Governance','Price approvals','Review prices and branch performance']
 ],
 central:[
  ['/procurement','Purchases','Buy stock, receive goods and match invoices'],
  ['Warehouse inventory','Warehouse stock','Find available stock at the warehouse'],
  ['Dispatch & receiving','Dispatch and receive','Move physical stock between locations'],
  ['Replenishment planner','Replenishment','Plan branch restocking'],
  ['/wholesale','Wholesale','Create sales and review invoices'],
  ['/admin/finance-workspace','Daily accounts','Review balances, collections and branch cash'],
  ['/admin/expenses','Expenses and petty cash','Record expenses and reconcile petty cash'],
  ['Transfer exceptions','Transfer issues','Review incomplete and damaged shipments']
 ],
 branch:[
  ['Branch stock','Branch stock','Check available products and sizes'],
  ['Stock requests','Request stock','Request replenishment from the warehouse'],
  ['Transfers','Receive stock','Review incoming transfers and record receipts'],
  ['Stock counts','Count stock','Record a physical inventory count'],
  ['Customers','Customers','Find customers and review loyalty details'],
  ['/admin/retail','Sales and returns','Open the retail register'],
  ['/admin/expenses','Branch expenses','Record expenses and review petty cash'],
  ['Count history','Previous counts','Review earlier stock counts']
 ]
};

export function dailyEntries(role:Role,groups:Group[]){
 const entries=groups.flatMap(group=>group.entries.map(entry=>({entry,icon:group.icon})));
 return tasks[role].flatMap(([key,label,description])=>{
  const match=entries.find(({entry})=>(entry.href||entry.tab)===key);
  return match?[{...match,label,description}]:[];
 });
}
type Items=ReturnType<typeof dailyEntries>;
type Go=(entry:Entry)=>void;

export function DailyMenu({items,go,tab,all,toggle,close,collapsed}:{
 items:Items;go:Go;tab:string;all:boolean;toggle:()=>void;close:()=>void;collapsed:boolean;
}){
 return <>
  <button type="button" className="wf-group-button" title={HOME} aria-label={HOME}
   aria-current={tab===HOME?'page':undefined} onClick={()=>go({tab:HOME,label:HOME})}>
   <Icon name="dashboard"/><span className="wf-group-label">{HOME}</span>
  </button>
  {!all&&!collapsed&&<div className="wf-submenu">
   {items.map(({entry,label})=>entry.href?
    <Link href={entry.href} key={entry.href} prefetch={false} className="wf-submenu-entry" onClick={close}>{label}</Link>:
    <button type="button" key={entry.tab} className={'wf-submenu-entry'+(entry.tab===tab?' wf-selected':'')}
     aria-current={entry.tab===tab?'page':undefined} onClick={()=>go(entry)}>{label}</button>)}
  </div>}
  <button type="button" className="wf-group-button" aria-expanded={all}
   title={all?'Show daily menu':'All workspaces'} aria-label={all?'Show daily menu':'All workspaces'} onClick={toggle}>
   <Icon name="menu"/><span className="wf-group-label">{all?'Show daily menu':'All workspaces'}</span>
  </button>
 </>;
}

export function RetailHome({items,role,go,attention,pending,showAll}:{
 items:Items;role:Role;go:Go;attention?:Record<string,unknown>;pending:boolean;showAll:()=>void;
}){
 const review=items.find(item=>item.entry.tab==='Attention');
 return <section className={styles.home} aria-label="Daily work">
  {role==='owner'&&review&&<div className={styles.summary}>
   <h2>Across locations</h2>
   <div className={styles.indicators}>
    {Object.entries({stockConflicts:'Stock conflicts',lowAvailability:'Low availability',openShifts:'Open shifts',inTransitTransfers:'Transfers in transit'}).map(([key,label])=>{
     const rows=attention?.[key];
     const count=Array.isArray(rows)?String(rows.length)+(key!=='lowAvailability'&&rows.length===100?'+':''):'Unavailable';
     return <button key={key} type="button" onClick={()=>go(review.entry)}>
      <strong>{pending?'Loading':count}</strong><span>{label}</span>
     </button>;
    })}
   </div>
  </div>}
  {role==='branch'&&<p className={styles.notice}>Use the desktop POS for checkout, returns, exchanges and shift closing.</p>}
  {role!=='owner'&&pending&&<p role="status">Checking access to additional tasks…</p>}
  <div className={styles.grid}>
   {items.map(({entry,label,description,icon})=>{
    const content=<><span className={styles.icon}><Icon name={icon}/></span>
     <span><strong>{label}</strong><small>{description}</small></span><span aria-hidden="true">→</span></>;
    return entry.href?<Link key={entry.href} href={entry.href} prefetch={false} className={styles.task}>{content}</Link>:
     <button key={entry.tab} type="button" className={styles.task} onClick={()=>go(entry)}>{content}</button>;
   })}
  </div>
  <button type="button" className={styles.more} onClick={showAll}>View all permitted workspaces</button>
 </section>;
}
