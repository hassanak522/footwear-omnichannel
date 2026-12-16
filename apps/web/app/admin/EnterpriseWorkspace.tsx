'use client';

import {useEffect,useMemo,useState,useRef} from 'react';
import type {ReactNode} from 'react';
import './enterprise-workspace.css';
import {LoadingState} from './EnterpriseDesign';
import {RecordDrawer} from './EnterpriseProductivity';
import type {SearchRecord} from './EnterpriseProductivity';

// R15B_UNIFIED_DESIGN

type Entry={
 label:string;
 tab?:string;
 href?:string;
 access?:'HQ'|'STAFF';
 keywords?:string;
};

type Group={
 id:string;
 title:string;
 icon:string;
 entries:Entry[];
};

type Props={
 tabs:string[];
 records:SearchRecord[];
 tab:string;
 roles:string[];
 ready:boolean;
 busy:boolean;
 workspace:string;
 onNavigate:(tab:string)=>void;
 onRefresh:()=>void|Promise<void>;
 onLogout:()=>void|Promise<void>;
 children:ReactNode;
};

const tabEntry=(tab:string,label=tab,keywords=''):Entry=>({
 tab,label,keywords
});

const linkEntry=(
 label:string,
 href:string,
 access:'HQ'|'STAFF'='HQ',
 keywords=''
):Entry=>({label,href,access,keywords});

const GROUPS:Group[]=[

 {
  id:'overview',
  title:'Overview',
  icon:'dashboard',
  entries:[
   tabEntry('Overview','Business overview'),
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
   tabEntry('Branch stock'),
   tabEntry('Stock movements'),
   tabEntry('Transfers','Stock transfers'),
   tabEntry('Dispatch & receiving'),
   tabEntry('Transfer exceptions'),
   tabEntry('Stock counts','Physical stock counts'),
   tabEntry('Count history','Stock count history'),
   tabEntry('Stock adjustment'),
   tabEntry('Aging inventory'),
   tabEntry('Replenishment','Branch stock requests'),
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
   linkEntry('Procurement execution','/procurement','HQ',
    'requisition suppliers purchase orders receiving invoices quality control')
  ]
 },

 {
  id:'wholesale',
  title:'Wholesale',
  icon:'wholesale',
  entries:[
   linkEntry('Wholesale operations','/wholesale','HQ',
    'customers quotations orders delivery collections'),
   linkEntry('Commercial settlements','/admin/commercial-settlements')
  ]
 },

 {
  id:'finance',
  title:'Finance',
  icon:'finance',
  entries:[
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

function Icon({name}:{name:string}){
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

export default function EnterpriseWorkspace({
 tabs,tab,roles,ready,busy,workspace,records,
 onNavigate,onRefresh,onLogout,children
}:Props){

 const [collapsed,setCollapsed]=useState(false);
 const restoredWorkspace=useRef('');

 const preferenceKey=
  'walkify:workspace:v1:'+roles.slice().sort().join('|');

 useEffect(()=>{

  if(!ready||!tabs.length)return;

  if(restoredWorkspace.current===preferenceKey)return;

  restoredWorkspace.current=preferenceKey;

  try{

   const previous=sessionStorage.getItem(preferenceKey);

   if(previous&&tabs.includes(previous)){
    onNavigate(previous);
   }

  }catch{}

 },[ready,preferenceKey,tabs.join('|')]);
 const [mobileOpen,setMobileOpen]=useState(false);
 const [expanded,setExpanded]=useState<string[]>([]);
 const [query,setQuery]=useState('');
 const [searchOpen,setSearchOpen]=useState(false);
 const [selectedRecord,setSelectedRecord]=useState<string|null>(null);

 // R15D3A_DATABASE_SEARCH

 type RemoteRecord=SearchRecord&{href?:string};

 const [remoteSearch,setRemoteSearch]=useState<{
  query:string;
  records:RemoteRecord[];
  error:string;
 }>({query:'',records:[],error:''});

 const [remoteBusy,setRemoteBusy]=useState(false);

 const [remoteSelected,setRemoteSelected]=
  useState<RemoteRecord|null>(null);

 const remoteAllowed=ready&&
  roles.some(role=>[
   'SUPER_ADMIN',
   'WAREHOUSE_MANAGER',
   'BRANCH_MANAGER'
  ].includes(role))&&
  !roles.some(role=>[
   'EMPLOYEE',
   'FINANCE_MANAGER',
   'FINANCE_OFFICER'
  ].includes(role));

 useEffect(()=>{

  setRemoteSelected(null);

 },[ready,roles.join('|'),workspace]);

 useEffect(()=>{

  const term=query.trim();

  setRemoteSearch({
   query:'',
   records:[],
   error:''
  });

  setRemoteBusy(false);

  if(
   !remoteAllowed||
   !searchOpen||
   term.length<3||
   term.length>80
  )return;

  const controller=new AbortController();

  setRemoteBusy(true);

  const timer=window.setTimeout(async()=>{

   try{

    const response=await fetch(
     '/api/v1/enterprise-search?q='+
      encodeURIComponent(term),
     {
      credentials:'same-origin',
      cache:'no-store',
      signal:controller.signal
     }
    );

    if(response.status===429){

     if(!controller.signal.aborted){

      setRemoteSearch({
       query:term,
       records:[],
       error:'Search is temporarily busy. Please retry shortly.'
      });

     }

     return;

    }

    if(!response.ok){
     throw new Error('Database search unavailable');
    }

    const payload=await response.json();

    if(!Array.isArray(payload.results)){
     throw new Error('Invalid search response');
    }

    if(!controller.signal.aborted){

     setRemoteSearch({
      query:term,
      records:payload.results,
      error:''
     });

    }

   }catch{

    if(!controller.signal.aborted){

     setRemoteSearch({
      query:term,
      records:[],
      error:'Database search unavailable. Loaded records remain searchable.'
     });

    }

   }finally{

    if(!controller.signal.aborted){
     setRemoteBusy(false);
    }

   }

  },400);

  return ()=>{
   window.clearTimeout(timer);
   controller.abort();
  };

 },[query,searchOpen,remoteAllowed,roles.join('|'),workspace]);

 const remoteMatches=
  remoteAllowed&&
  remoteSearch.query===query.trim()
   ?remoteSearch.records
   :[];

 const currentRecord=ready
  ?records.find(record=>record.id===selectedRecord)
  :undefined;

 const recordMatches=useMemo(()=>{

  const term=query.trim().toLowerCase();

  if(!ready||term.length<2)return [];

  return records.filter(record=>
   [
    record.title,
    record.subtitle,
    record.category,
    ...Object.values(record.details)
   ].join(' ').toLowerCase().includes(term)
  ).slice(0,15);

 },[records,query,ready]);

 useEffect(()=>{
  setSelectedRecord(null);
  setQuery('');
  setSearchOpen(false);
 },[ready,roles.join('|'),workspace]);

 const isHQ=roles.includes('SUPER_ADMIN');

 const isStaff=isHQ||
  roles.includes('WAREHOUSE_MANAGER')||
  roles.includes('BRANCH_MANAGER');

 const groups=useMemo(()=>{

  if(!ready)return [];

  const permitted=new Set(tabs);

  const result=GROUPS.map(group=>({
   ...group,
   entries:group.entries.filter(entry=>
    entry.tab
     ?permitted.has(entry.tab)
     :entry.access==='HQ'
      ?isHQ
      :isStaff
   )
  })).filter(group=>group.entries.length>0);

  const assigned=new Set(
   result.flatMap(group=>
    group.entries.map(entry=>entry.tab).filter(Boolean)
   )
  );

  const remaining=tabs.filter(name=>!assigned.has(name));

  if(remaining.length){

   const extra=remaining.map(name=>tabEntry(name));

   const admin=result.find(group=>group.id==='administration');

   if(admin){
    admin.entries=[...admin.entries,...extra];
   }else{
    result.push({
     id:'administration',
     title:'Administration',
     icon:'administration',
     entries:extra
    });
   }

  }

  return result;

 },[ready,tabs.join('|'),isHQ,isStaff]);

 const activeGroup=groups.find(group=>
  group.entries.some(entry=>entry.tab===tab)
 );

 const activeEntry=activeGroup?.entries.find(
  entry=>entry.tab===tab
 );

 useEffect(()=>{

  if(activeGroup){
   setExpanded(current=>
    current.includes(activeGroup.id)
     ?current
     :[...current,activeGroup.id]
   );
  }

 },[activeGroup?.id,tab]);

 useEffect(()=>{

  function handleKey(event:KeyboardEvent){

   if(event.key==='Escape'){
    setSearchOpen(false);
    setMobileOpen(false);
   }

   if((event.ctrlKey||event.metaKey)&&
      event.key.toLowerCase()==='k'){

    event.preventDefault();

    setSearchOpen(true);

    requestAnimationFrame(()=>{
     document.getElementById('wf-navigation-search')?.focus();
    });

   }

  }

  window.addEventListener('keydown',handleKey);

  return ()=>window.removeEventListener('keydown',handleKey);

 },[]);

 const results=useMemo(()=>{

  const term=query.trim().toLowerCase();

  if(!term)return [];

  return groups.flatMap(group=>
   group.entries.map(entry=>({
    ...entry,
    group:group.title
   }))
  ).filter(entry=>
   [
    entry.label,
    entry.tab,
    entry.group,
    entry.keywords
   ].join(' ').toLowerCase().includes(term)
  ).slice(0,20);

 },[groups,query]);

 function navigate(entry:Entry){

  setMobileOpen(false);
  setSearchOpen(false);
  setQuery('');

  if(entry.tab&&tabs.includes(entry.tab)){

   try{
    sessionStorage.setItem(preferenceKey,entry.tab);
   }catch{}

   onNavigate(entry.tab);

  }

 }

 function toggleGroup(id:string){

  if(collapsed){

   setCollapsed(false);

   setExpanded(current=>
    current.includes(id)?current:[...current,id]
   );

   return;

  }

  setExpanded(current=>
   current.includes(id)
    ?current.filter(value=>value!==id)
    :[...current,id]
  );

 }

 return <div className={
  'wf-shell'+(collapsed?' wf-collapsed':'')
 }>

  {mobileOpen&&<button
   type="button"
   className="wf-mobile-overlay"
   aria-label="Close navigation"
   onClick={()=>setMobileOpen(false)}
  />}

  <aside
   className={'wf-sidebar'+(mobileOpen?' wf-mobile-open':'')}
   aria-label="Primary navigation"
  >

   <div className="wf-brand">

    <div className="wf-brand-mark">W</div>

    <div className="wf-brand-copy">
     <strong>walkify<span>.</span></strong>
     <small>Enterprise Management</small>
    </div>

   </div>

   <div className="wf-sidebar-caption">
    BUSINESS WORKSPACES
   </div>

   <nav className="wf-navigation">

    {groups.map(group=>{

     const open=expanded.includes(group.id);
     const active=activeGroup?.id===group.id;

     return <div className="wf-nav-group" key={group.id}>

      <button
       type="button"
       className={'wf-group-button'+(active?' wf-active':'')}
       aria-expanded={open&&!collapsed}
       title={group.title}
       onClick={()=>toggleGroup(group.id)}
      >

       <Icon name={group.icon}/>

       <span className="wf-group-label">
        {group.title}
       </span>

       <span className={'wf-group-arrow'+(open?' wf-open':'')}>
        <Icon name="chevron"/>
       </span>

      </button>

      {open&&!collapsed&&
       <div className="wf-submenu">

        {group.entries.map(entry=>

         entry.href?

          <a
           key={entry.href}
           href={entry.href}
           className="wf-submenu-entry"
          >
           {entry.label}
          </a>

         :

          <button
           type="button"
           key={entry.tab}
           aria-current={entry.tab===tab?'page':undefined}
           className={
            'wf-submenu-entry'+
            (entry.tab===tab?' wf-selected':'')
           }
           onClick={()=>navigate(entry)}
          >
           {entry.label}
          </button>

        )}

       </div>
      }

     </div>;

    })}

   </nav>

   <div className="wf-sidebar-footer">
    <span className="wf-online-dot"/>
    <span className="wf-footer-copy">Walkify workspace</span>
   </div>

  </aside>

  <div className="wf-main">

   <div className="wf-topbar">

    <div className="wf-topbar-left">

     <button
      type="button"
      className="wf-icon-button wf-desktop-toggle"
      aria-label={collapsed?'Expand navigation':'Collapse navigation'}
      onClick={()=>setCollapsed(value=>!value)}
     >
      <Icon name="menu"/>
     </button>

     <button
      type="button"
      className="wf-icon-button wf-mobile-toggle"
      aria-label="Open navigation"
      onClick={()=>{
       setCollapsed(false);
       setMobileOpen(true);
      }}
     >
      <Icon name="menu"/>
     </button>

     <div className="wf-workspace-name">
      {workspace}
     </div>

    </div>

    <div className="wf-search">

     <Icon name="search"/>

     <input
      id="wf-navigation-search"
      aria-label="Search permitted workspaces and business records"
      placeholder="Search SKU, PO, employees, receipts..."
      autoComplete="off"
      value={query}
      onFocus={()=>setSearchOpen(true)}
      onChange={event=>{
       setQuery(event.target.value);
       setSearchOpen(true);
      }}
      onKeyDown={event=>{

       if(
        event.key==='Enter'&&
        !results.length&&
        !recordMatches.length&&
        remoteMatches.length
       ){

        event.preventDefault();
        setSelectedRecord(null);
        setRemoteSelected(remoteMatches[0]);
        setSearchOpen(false);
        setQuery('');
        return;

       }

       if(event.key==='Enter'&&!results.length&&recordMatches.length){

        event.preventDefault();
        setSelectedRecord(recordMatches[0].id);
        setSearchOpen(false);
        setQuery('');
        return;

       }

       if(event.key==='Enter'&&results.length){

        const first=results[0];

        if(first.href){
         window.location.assign(first.href);
        }else{
         navigate(first);
        }

       }

      }}
     />

     <kbd>Ctrl K</kbd>

     {searchOpen&&query.trim()&&
      <div className="wf-search-results">

       <div className="wf-search-heading">

        <span>Walkify search results</span>

        <button
         type="button"
         className="wf-icon-button"
         aria-label="Close search"
         onClick={()=>setSearchOpen(false)}
        >
         <Icon name="close"/>
        </button>

       </div>

       {!results.length&&!recordMatches.length&&
        !remoteMatches.length&&!remoteBusy&&
        <p className="wf-no-results">
         No matching workspaces or loaded records.
        </p>
       }

       {results.length>0&&
        <div className="wf-search-section">WORKSPACES</div>
       }

       {results.map(entry=>

        entry.href?

         <a
          key={entry.href}
          href={entry.href}
          className="wf-search-result"
         >
          <strong>{entry.label}</strong>
          <small>{entry.group}</small>
         </a>

        :

         <button
          type="button"
          key={entry.tab}
          className="wf-search-result"
          onClick={()=>navigate(entry)}
         >
          <strong>{entry.label}</strong>
          <small>{entry.group}</small>
         </button>

       )}

       {recordMatches.length>0&&
        <div className="wf-search-section">BUSINESS RECORDS</div>
       }

       {recordMatches.map(record=>
        <button
         type="button"
         key={record.id}
         className="wf-search-result"
         onClick={()=>{
          setSelectedRecord(record.id);
          setSearchOpen(false);
          setQuery('');
         }}
        >
         <strong>{record.title}</strong>
         <small>
          {record.category}
          {record.subtitle?' / '+record.subtitle:''}
         </small>
        </button>
       )}

       {remoteAllowed&&query.trim().length>=3&&
        <>

         <div className="wf-search-section">
          DATABASE RECORDS
         </div>

         {remoteBusy&&
          <p className="wf-search-feedback" role="status">
           Searching enterprise database...
          </p>
         }

         {remoteSearch.query===query.trim()&&
          remoteSearch.error&&
          <p className="wf-search-feedback" role="alert">
           {remoteSearch.error}
          </p>
         }

         {remoteMatches.map(record=>
          <button
           type="button"
           key={record.id}
           className="wf-search-result"
           onClick={()=>{
            setSelectedRecord(null);
            setRemoteSelected(record);
            setSearchOpen(false);
            setQuery('');
           }}
          >
           <strong>{record.title}</strong>
           <small>
            {record.category} / {record.subtitle}
           </small>
          </button>
         )}

         {!remoteBusy&&
          remoteSearch.query===query.trim()&&
          !remoteSearch.error&&
          !remoteMatches.length&&
          <p className="wf-search-feedback">
           No matching database records.
          </p>
         }

        </>
       }

       <small className="wf-search-scope">
        {remoteAllowed
         ?'Database search starts at 3 characters. POS sale and journal references require exact matches. Results are limited.'
         :'Record search covers currently loaded, permitted records.'}
       </small>

      </div>
     }

    </div>

    <div className="wf-topbar-actions">

     <button
      type="button"
      className="wf-icon-button"
      aria-label="Refresh workspace data"
      title="Refresh data"
      disabled={busy}
      onClick={()=>void onRefresh()}
     >
      <Icon name="refresh"/>
     </button>

     <div className="wf-user">

      <div className="wf-user-avatar">
       <Icon name="user"/>
      </div>

      <div className="wf-user-copy">
       <strong>{isHQ?'Administrator':'Staff member'}</strong>
       <small>{workspace}</small>
      </div>

     </div>

     <button
      type="button"
      className="wf-icon-button"
      title="Sign out"
      aria-label="Sign out"
      onClick={()=>void onLogout()}
     >
      <Icon name="logout"/>
     </button>

    </div>

   </div>

   <div className="wf-content">

    {remoteAllowed&&remoteSelected&&
     <RecordDrawer
      title={remoteSelected.title}
      subtitle={remoteSelected.category}
      row={remoteSelected.details}
      onClose={()=>setRemoteSelected(null)}
      onNavigate={
       (
        tabs.includes(remoteSelected.tab)||
        (
         remoteSelected.href==='/retail-ops'&&
         roles.some(role=>[
          'SUPER_ADMIN',
          'BRANCH_MANAGER'
         ].includes(role))
        )||
        (
         roles.includes('SUPER_ADMIN')&&
         [
          '/admin/hr',
          '/admin/finance-workspace'
         ].includes(remoteSelected.href||'')
        )
       )?()=>{

       const href=remoteSelected.href;

       if(href&&[
        '/admin/hr',
        '/retail-ops',
        '/admin/finance-workspace'
       ].includes(href)){

        window.location.assign(href);

       }else if(tabs.includes(remoteSelected.tab)){

        navigate({
         label:remoteSelected.title,
         tab:remoteSelected.tab
        });

       }

       setRemoteSelected(null);

      }:undefined}
     />
    }

    {currentRecord&&!remoteSelected&&
     <RecordDrawer
      title={currentRecord.title}
      subtitle={currentRecord.category}
      row={currentRecord.details}
      onClose={()=>setSelectedRecord(null)}
      onNavigate={()=>{
       if(tabs.includes(currentRecord.tab)){
        navigate({
         label:currentRecord.title,
         tab:currentRecord.tab
        });
       }
       setSelectedRecord(null);
      }}
     />
    }

    <div className="wf-breadcrumbs" aria-label="Breadcrumb">

     <span>Workspace</span>

     <Icon name="chevron"/>

     <span>{activeGroup?.title||workspace}</span>

     {activeEntry&&
      <>
       <Icon name="chevron"/>
       <strong>{activeEntry.label}</strong>
      </>
     }

    </div>

    <div className="wf-page-heading">

     <div>

      <h1>{activeEntry?.label||workspace}</h1>

      <p>
       {activeGroup?.title||'Business operations'}
       {' / '}
       {workspace}
      </p>

     </div>

     <button
      type="button"
      className="wf-refresh-button"
      disabled={busy}
      onClick={()=>void onRefresh()}
     >
      <Icon name="refresh"/>
      {busy?'Refreshing...':'Refresh data'}
     </button>

    </div>

    {!ready?

     <LoadingState message="Loading your permitted workspaces..."/>

    :

     <div className="wf-module-content">

      {busy&&
       <div className="wf-refresh-progress" role="status">
        <span className="wf-spinner" aria-hidden="true"/>
        Updating workspace data...
       </div>
      }

      {children}

     </div>

    }

   </div>

  </div>

 </div>;

}