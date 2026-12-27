'use client';

import Link from 'next/link';
import {Icon,workspaceHref} from './EnterpriseNavigationModel';
import type {Group,Entry} from './EnterpriseNavigationModel';
import styles from './retail-home.module.css';

export const HOME='Daily tasks';

export function retailRole(roles:string[]){
 if(roles.includes('SUPER_ADMIN'))return 'owner';
 if(roles.includes('RETAIL_CENTRAL_OPERATOR')&&roles.includes('WAREHOUSE_MANAGER'))return 'central';
 if(roles.includes('BRANCH_MANAGER')&&!roles.includes('WAREHOUSE_MANAGER'))return 'branch';
 return null;
}

export type Role=NonNullable<ReturnType<typeof retailRole>>;
type Task=[string,string,string];
const tasks:Record<Role,Task[]>={
 owner:[
  ['Owner approvals','Approvals','Review requests and decide exceptions'],
  ['/admin/retail','Sales & returns','Review store sales and merchandise returns'],
  ['Stock','Inventory','Check stock across locations'],
  ['Catalog','Products','Manage products, sizes, barcodes and prices'],
  ['Dispatch & receiving','Stock transfers','Dispatch stock and review receipts'],
  ['/procurement','Purchasing','Buy stock, receive goods and match invoices'],
  ['/wholesale','Wholesale','Create business sales and review invoices'],
  ['/admin/finance-workspace','Accounts','Review supplier payments, collections and branch cash'],
  ['/admin/expenses','Expenses','Record and review expenses and petty cash'],
  ['Staff Management','Staff access','Manage the owner, central operator and branch accounts'],
  ['/admin/hr','Employees','Manage employees and workforce records'],
  ['Reports','Reports','Open business reports'],
  ['/admin/system-configuration','Settings','Review business settings']
 ],
 central:[
  ['/procurement','Purchasing','Buy stock, receive goods and match invoices'],
  ['Warehouse inventory','Warehouse stock','Find available stock at the warehouse'],
  ['Dispatch & receiving','Stock transfers','Dispatch physical stock and review receipts'],
  ['Replenishment planner','Branch replenishment','Plan branch restocking'],
  ['/wholesale','Wholesale','Create sales and review invoices'],
  ['/admin/finance-workspace','Accounts & collections','Review balances, collections and branch cash'],
  ['/admin/expenses','Expenses & petty cash','Record expenses and reconcile petty cash'],
  ['Transfer exceptions','Transfer issues','Review incomplete and damaged shipments'],
  ['/admin/business-intelligence','Reports','View permitted business reports']
 ],
 branch:[
  ['/admin/retail','Sales & daily review','Review sales, returns and the branch cash summary'],
  ['Branch stock','Branch stock','Check available products and sizes'],
  ['Stock requests','Request stock','Request replenishment from the warehouse'],
  ['Transfers','Receive stock','Review incoming transfers and record receipts'],
  ['Stock counts','Count stock','Record a physical inventory count'],
  ['Customers','Customers','Find customers and review loyalty details'],
  ['/admin/expenses','Branch expenses','Record expenses and review petty cash'],
  ['/admin/business-intelligence','Reports','View permitted branch reports']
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
export function advancedGroups(groups:Group[],items:Items){
 const keys=new Set(items.map(({entry})=>entry.href||entry.tab));
 return groups.map(group=>({...group,entries:group.entries.filter(entry=>!keys.has(entry.href||entry.tab))})).filter(group=>group.entries.length);
}
type Go=(entry:Entry)=>void;

export function DailyMenu({items,go,tab,all,toggle,close,collapsed=false}:{
 items:Items;go?:Go;tab:string;all:boolean;toggle:()=>void;close:()=>void;collapsed?:boolean;
}){
 const homeClass='wf-group-button'+(tab===HOME?' wf-active':'');
 const mark=<><Icon name="dashboard"/><span className="wf-group-label">Dashboard</span></>;
 return <>
  {go?<button type="button" className={homeClass} title="Dashboard" aria-current={tab===HOME?'page':undefined}
   onClick={()=>go({tab:HOME,label:'Dashboard'})}>{mark}</button>:
   <Link href={workspaceHref(HOME)} prefetch={false} className={homeClass} onClick={close}>{mark}</Link>}
  {!collapsed&&<div className="wf-submenu">
   {items.map(({entry,label,icon})=>{
    const key=entry.href||entry.tab||label;
    const active=key===tab;
    const className='wf-submenu-entry'+(active?' wf-selected':'');
    const content=<><Icon name={icon}/><span>{label}</span></>;
    return entry.href||!go?
     <Link href={entry.href||workspaceHref(entry.tab||HOME)} key={key} prefetch={false} className={className}
      aria-current={active?'page':undefined} onClick={close}>{content}</Link>:
     <button type="button" key={key} className={className}
      aria-current={active?'page':undefined} onClick={()=>go(entry)}>{content}</button>
   })}
  </div>}
  <button type="button" className="wf-group-button" aria-expanded={all}
   title={all?'Hide advanced workspaces':'Advanced workspaces'} onClick={toggle}>
   <Icon name="menu"/><span className="wf-group-label">{all?'Hide advanced workspaces':'Advanced workspaces'}</span>
  </button>
 </>;
}

export function RetailHome({items,role,go,attention,pending,showAll}:{
 items:Items;role:Role;go:Go;attention?:Record<string,unknown>;pending:boolean;showAll:()=>void;
}){
 const review=role==='owner'?{entry:{tab:'Attention',label:'Operational priorities'}}:null;
 return <section className={styles.home} aria-label="Daily work">
  <div className={styles.intro}><h2>Daily work</h2><p>{role==='owner'?'Run the business and review exceptions.':role==='central'?'Purchases, stock transfers, wholesale and accounts.':'Manage your assigned branch.'}</p></div>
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
  <button type="button" className={styles.more} onClick={showAll}>Advanced workspaces</button>
 </section>;
}
