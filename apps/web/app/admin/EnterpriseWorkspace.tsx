'use client';


import {
 recordFocusFor,
 employeeFocusHref
} from './EnterpriseRecordFocus';
import type {RecordFocus} from './EnterpriseRecordFocus';


import {useEffect,useMemo,useState,useRef} from 'react';
import type {ReactNode} from 'react';
import Link from 'next/link';
import {
 GROUPS,
 Icon,
 tabEntry
} from './EnterpriseNavigationModel';
import type {Entry} from './EnterpriseNavigationModel';
import {HOME,retailRole,dailyEntries,advancedGroups,DailyMenu,RetailHome} from './RetailHome';
import {useScopedNavigation} from './ScopedWorkspaceNavigation';
import CompactWorkspaceNavigation from './CompactWorkspaceNavigation';
import {WorkspaceContext} from './WorkflowNavigation';
import './enterprise-workspace.css';
import {LoadingState} from './EnterpriseDesign';
import {RecordDrawer} from './EnterpriseProductivity';
import type {SearchRecord} from './EnterpriseProductivity';

// R15B_UNIFIED_DESIGN

type Props={
 tabs:string[];
 attention?:Record<string,unknown>;
 records:SearchRecord[];
 tab:string;
 roles:string[];
 ready:boolean;
 busy:boolean;
 workspace:string;
 onNavigate:(tab:string)=>void;
 onRecordFocus?:(target:RecordFocus)=>void;
 onRefresh:()=>void|Promise<void>;
 canRefresh?:boolean;
 onLoadSearchRecords?:(force?:boolean)=>void|Promise<void>;
 searchRecordsBusy?:boolean;
 searchRecordsError?:string;
 onLogout:()=>void|Promise<void>;
 children:ReactNode;
};

export default function EnterpriseWorkspace({
 tabs,tab,roles,ready,busy,workspace,records,attention,
 onNavigate,onRecordFocus,onRefresh,onLogout,children,
 canRefresh=true,onLoadSearchRecords,searchRecordsBusy=false,searchRecordsError=''
}:Props){

 const role=ready&&tabs.includes(HOME)?retailRole(roles):null;
 const [all,setAll]=useState(false);
 const [collapsed,setCollapsed]=useState(false);
 const restoredWorkspace=useRef('');

 const preferenceKey=
  'walkify:workspace:v1:'+roles.slice().sort().join('|');

 useEffect(()=>{

  if(!ready||!tabs.length)return;

  if(restoredWorkspace.current===preferenceKey)return;

  restoredWorkspace.current=preferenceKey;

  try{

   const url=new URL(window.location.href);
   const requested=url.searchParams.get('workspaceTab');

   if(requested&&tabs.includes(requested)){
    onNavigate(requested);

    try{
     sessionStorage.setItem(preferenceKey,requested);
    }catch{}

    url.searchParams.delete('workspaceTab');

    window.history.replaceState(
     window.history.state,
     '',
     url.pathname+url.search+url.hash
    );

    return;
   }

   if(role)return;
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

 useEffect(()=>{
  if(!ready||!searchOpen||query.trim().length<2||!onLoadSearchRecords)return;
  const timer=window.setTimeout(()=>void onLoadSearchRecords(),450);
  return ()=>window.clearTimeout(timer);
 },[ready,searchOpen,query,onLoadSearchRecords]);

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

  const remoteIds=new Set(remoteMatches.map(record=>record.id));
  return records.filter(record=>!remoteIds.has(record.id)&&
   [
    record.title,
    record.subtitle,
    record.category,
    ...Object.values(record.details)
   ].join(' ').toLowerCase().includes(term)
  ).slice(0,15);

 },[records,query,ready,remoteMatches]);

 useEffect(()=>{
  setSelectedRecord(null);
  setQuery('');
  setSearchOpen(false);
 },[ready,roles.join('|'),workspace]);

 const isHQ=roles.includes('SUPER_ADMIN');

 const isStaff=isHQ||
  roles.includes('WAREHOUSE_MANAGER')||
  roles.includes('BRANCH_MANAGER');

 const scoped=useScopedNavigation(
  roles,ready&&!isHQ,tabs,workspace
 );

 const groups=useMemo(()=>{

  if(!ready)return [];

  if(!isHQ)return scoped.groups;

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

  const remaining=tabs.filter(name=>name!==HOME&&!assigned.has(name));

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

 },[ready,tabs.join('|'),isHQ,isStaff,scoped.groups]);


 const items=role?dailyEntries(role,groups):[];
 const showFull=!role||all;
 const otherGroups=role?advancedGroups(groups,items):groups;
 const activeDaily=items.find(item=>item.entry.tab===tab);
 function openAll(){
  setAll(true);setCollapsed(false);
  if(window.matchMedia('(max-width: 900px)').matches)setMobileOpen(true);
  requestAnimationFrame(()=>document.querySelector('.wf-navigation')?.scrollTo({top:0}));
 }
 useEffect(()=>{
  if(!role)return;
  if(tab===HOME)setAll(false);
  // Keep the daily menu stable. Advanced tools open only on request.
 },[tab,role]);
 const [r30Pinned,setR30Pinned]=useState<string[]>([]);
 const [r30Recent,setR30Recent]=useState<string[]>([]);
 const [r30Owner,setR30Owner]=useState('');

 const r30Key='walkify:r30:quick:'+preferenceKey;

 const r30Entries=groups.flatMap(group=>
  group.entries.filter(entry=>
   Boolean(entry.tab&&tabs.includes(entry.tab))
  )
 );

 useEffect(()=>{

  if(!ready)return;

  function stored(key:string):string[]{

   try{

    const found=JSON.parse(
     sessionStorage.getItem(key)||'[]'
    );

    if(!Array.isArray(found))return [];

    return found.filter(
     (value:unknown)=>typeof value==='string'
    );

   }catch{
    return [];
   }
  }

  setR30Pinned(stored(r30Key+':pins').slice(0,6));
  setR30Recent(stored(r30Key+':recent').slice(0,5));
  setR30Owner(r30Key);

 },[ready,r30Key]);

 useEffect(()=>{

  if(
   !ready||
   r30Owner!==r30Key||
   !tab||tab===HOME||
   !tabs.includes(tab)
  )return;

  setR30Recent(previous=>{

   const next=[
    tab,
    ...previous.filter(value=>value!==tab)
   ].slice(0,5);

   try{
    sessionStorage.setItem(
     r30Key+':recent',
     JSON.stringify(next)
    );
   }catch{}

   return next;

  });

 },[ready,r30Owner,r30Key,tab,tabs.join('|')]);

 function r30TogglePin(){

  if(!tab||!tabs.includes(tab)||r30Owner!==r30Key){
   return;
  }

  const next=r30Pinned.includes(tab)
   ?r30Pinned.filter(value=>value!==tab)
   :[tab,...r30Pinned].slice(0,6);

  setR30Pinned(next);

  try{
   sessionStorage.setItem(
    r30Key+':pins',
    JSON.stringify(next)
   );
  }catch{}
 }

 function r30Shortcut(key:string,pinned:boolean){

  const entry=r30Entries.find(item=>item.tab===key);

  if(!entry)return null;

  return <button
   key={key}
   type="button"
   className="wf-r30-shortcut"
   onClick={()=>navigate(entry)}
  >
   <span className="wf-r30-shortcut-mark"
    aria-hidden="true">
    {pinned?'★':'↗'}
   </span>

   {entry.label}
  </button>;
 }

 const r30VisiblePins=r30Pinned.filter(
  key=>r30Entries.some(item=>item.tab===key)
 );

 const r30VisibleRecent=r30Recent.filter(
  key=>key!==tab&&
   !r30Pinned.includes(key)&&
   r30Entries.some(item=>item.tab===key)
 ).slice(0,3);

 const activeGroup=groups.find(group=>
  group.entries.some(entry=>entry.tab===tab)
 );

 const activeEntry=activeGroup?.entries.find(
  entry=>entry.tab===tab
 );

 useEffect(()=>{

  if(activeGroup){
   setExpanded(current=>
    current.length===1&&current[0]===activeGroup.id
     ?current
     :[activeGroup.id]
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
   if(entry.tab===HOME)setAll(false);

   try{
    sessionStorage.setItem(preferenceKey,entry.tab);
   }catch{}

   onNavigate(entry.tab);

  }

 }


 function canLocate(record:SearchRecord){

  const focus=recordFocusFor(record.id);

  if(!ready||!focus)return false;

  if(focus.kind==='employee'){

   return remoteAllowed&&roles.includes('SUPER_ADMIN');

  }

  return Boolean(
   onRecordFocus&&tabs.includes(focus.tab)
  );

 }

 function locate(record:SearchRecord){

  const focus=recordFocusFor(record.id);

  if(!focus||!canLocate(record))return false;

  if(focus.kind==='employee'){

   window.location.assign(employeeFocusHref(focus.id));
   return true;

  }

  if(!onRecordFocus||!tabs.includes(focus.tab)){
   return false;
  }

  setMobileOpen(false);
  setSearchOpen(false);
  setQuery('');

  try{
   sessionStorage.setItem(preferenceKey,focus.tab);
  }catch{}

  onRecordFocus(focus);

  return true;

 }

 function allowedRemoteHref(record:RemoteRecord){

  if(!remoteAllowed)return false;

  if(record.href==='/retail-ops'){

   return roles.some(role=>[
    'SUPER_ADMIN','BRANCH_MANAGER'
   ].includes(role));

  }

  return roles.includes('SUPER_ADMIN')&&[
   '/admin/hr',
   '/admin/finance-workspace'
  ].includes(record.href||'');

 }

 function toggleGroup(id:string){

  if(collapsed){

   setCollapsed(false);

   setExpanded(current=>
    [id]
   );

   return;

  }

  setExpanded(current=>
   current.includes(id)
    ?current.filter(value=>value!==id)
    :[id]
  );

 }

 return <div className={
  'wf-shell'+(collapsed?' wf-collapsed':'')
 }>

  <button
   type="button"
   className="wf30f-skip"
   onClick={()=>{
    const content=document.getElementById(
     'wf30f-hq-content'
    );
    content?.focus();
    content?.scrollIntoView({block:'start'});
   }}>
   Skip to workspace content
  </button>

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
     <small>Retail Management</small>
    </div>

   </div>

   <div className="wf-sidebar-caption">
    {role?'DAILY WORK':'BUSINESS WORKSPACES'}
   </div>

   <nav className={'wf-navigation'+(role?' wf-retail-menu':'')}>

    {role&&<DailyMenu items={items} go={navigate} tab={tab} all={all} collapsed={collapsed}
      close={()=>setMobileOpen(false)} toggle={()=>{setCollapsed(false);setAll(value=>!value);}}/>}
    {showFull&&!collapsed&&ready&&r30Owner===r30Key&&
     (r30VisiblePins.length>0||
      r30VisibleRecent.length>0)&&

     <div className="wf-r30-quick">

      {r30VisiblePins.length>0&&<>

       <div className="wf-r30-quick-heading">
        Favourites
       </div>

       {r30VisiblePins.map(
        key=>r30Shortcut(key,true)
       )}

      </>}

      {r30VisibleRecent.length>0&&<>

       <div className="wf-r30-quick-heading">
        Recently opened
       </div>

       {r30VisibleRecent.map(
        key=>r30Shortcut(key,false)
       )}

      </>}

     </div>
    }

    {showFull&&otherGroups.map(group=>{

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

        {isHQ?<CompactWorkspaceNavigation
         group={group} activeKey={tab} onTab={navigate}
         onHref={()=>setMobileOpen(false)}
        />:group.entries.map(entry=>

         entry.href?

          <Link
           key={entry.href}
           href={entry.href}
           prefetch={false}
           className="wf-submenu-entry"
           onClick={()=>setMobileOpen(false)}
          >
           {entry.label}
          </Link>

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
      placeholder={remoteAllowed
  ?'Search permitted records and workspaces...'
  :'Search permitted workspaces...'}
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
        !remoteMatches.length&&!remoteBusy&&!searchRecordsBusy&&
        <p className="wf-no-results">
         No matching workspaces or loaded records.
        </p>
       }

       {results.length>0&&
        <div className="wf-search-section">WORKSPACES</div>
       }

       {results.map(entry=>

        entry.href?

         <Link
          key={entry.href}
          href={entry.href}
          prefetch={false}
          className="wf-search-result"
          onClick={()=>{
           setSearchOpen(false);
           setQuery('');
          }}
         >
          <strong>{entry.label}</strong>
          <small>{entry.group}</small>
         </Link>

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

       {onLoadSearchRecords&&query.trim().length>=2&&<div className="wf-search-feedback">
        {searchRecordsBusy?<span role="status">Loading permitted register matches...</span>:
         <button type="button" className="wf-tool-button" onClick={()=>void onLoadSearchRecords(true)}>Refresh register matches</button>}
        {searchRecordsError&&<p role="alert">{searchRecordsError}</p>}
       </div>}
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

     {canRefresh&&<button
      type="button"
      className="wf-icon-button"
      aria-label="Refresh workspace data"
      title="Refresh data"
      disabled={busy}
      onClick={()=>void onRefresh()}
     >
      <Icon name="refresh"/>
     </button>}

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
      onClick={()=>{

       try{
        sessionStorage.removeItem(r30Key+':pins');
        sessionStorage.removeItem(r30Key+':recent');
       }catch{}

       setR30Pinned([]);
       setR30Recent([]);
       void onLogout();

      }}
     >
      <Icon name="logout"/>
     </button>

    </div>

   </div>

   <div className="wf-content"
    id="wf30f-hq-content"
    tabIndex={-1}>


    {remoteAllowed&&remoteSelected&&
     <RecordDrawer
      title={remoteSelected.title}
      subtitle={remoteSelected.category}
      row={remoteSelected.details}
      onClose={()=>setRemoteSelected(null)}
      navigateLabel={
       canLocate(remoteSelected)
        ?'Locate exact record':'Open workspace'
      }
      onNavigate={
       (
        canLocate(remoteSelected)||
        allowedRemoteHref(remoteSelected)||
        tabs.includes(remoteSelected.tab)
       )?()=>{

        if(!locate(remoteSelected)){

         if(
          remoteSelected.href&&
          allowedRemoteHref(remoteSelected)
         ){

          window.location.assign(remoteSelected.href);

         }else if(tabs.includes(remoteSelected.tab)){

          navigate({
           label:remoteSelected.title,
           tab:remoteSelected.tab
          });

         }

        }

        setRemoteSelected(null);

       }:undefined
      }
     />
    }

    {currentRecord&&!remoteSelected&&
     <RecordDrawer
      title={currentRecord.title}
      subtitle={currentRecord.category}
      row={currentRecord.details}
      onClose={()=>setSelectedRecord(null)}
      navigateLabel={
       canLocate(currentRecord)
        ?'Locate exact record':'Open workspace'
      }
      onNavigate={()=>{
       if(locate(currentRecord)){
        setSelectedRecord(null);
        return;
       }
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

      <h1>{role&&tab===HOME?(role==='owner'?'Owner dashboard':HOME):activeDaily?.label||activeEntry?.label||workspace}</h1>

      {!isHQ&&<p>{workspace}</p>}

     </div>

     <div className="wf-r30-heading-actions">

      {role&&tab!==HOME&&<button type="button" className="wf-r30-pin" onClick={()=>navigate({tab:HOME,label:HOME})}>Daily tasks</button>}
      {showFull&&ready&&activeEntry?.tab&&
       tabs.includes(tab)&&
       r30Owner===r30Key&&
       <button
        type="button"
        className="wf-r30-pin"
        aria-pressed={r30Pinned.includes(tab)}
        title={r30Pinned.includes(tab)
         ?'Remove from favourites'
         :'Pin workspace (up to six)'}
        onClick={r30TogglePin}
       >
        <span aria-hidden="true">
         {r30Pinned.includes(tab)?'★':'☆'}
        </span>

        {r30Pinned.includes(tab)
         ?'Pinned'
         :'Pin workspace'}
       </button>
      }

     {!isHQ&&<button
      type="button"
      className="wf-refresh-button"
      disabled={busy||(!isHQ&&scoped.pending)}
      onClick={()=>{

       if(!isHQ)scoped.refresh();

       if(canRefresh&&tabs.length)void onRefresh();

      }}
     >
      <Icon name="refresh"/>
      {busy||(!isHQ&&scoped.pending)
       ?'Refreshing...'
       :canRefresh&&tabs.length
        ?'Refresh data'
        :'Refresh access'}
     </button>}

     </div>

    </div>

    {!ready?

     <LoadingState message="Loading your permitted workspaces..."/>

    :

     <div className="wf-module-content">
      {role&&tab===HOME&&<RetailHome items={items} role={role} go={navigate}
       attention={attention} pending={isHQ?busy:scoped.pending} showAll={openAll}/>}
      {showFull&&!activeDaily&&activeGroup&&(isHQ||!scoped.pending)&&<WorkspaceContext group={activeGroup} activeKey={tab} onTab={navigate}/>}

      {busy&&
       <div className="wf-refresh-progress" role="status">
        <span className="wf-spinner" aria-hidden="true"/>
        Updating workspace data...
       </div>
      }

      {!isHQ&&scoped.unavailable&&
       <div className="wf-u5-main-access-notice" role="status">
        Some workspace access checks are temporarily unavailable.
        Use Refresh access or Refresh data to try again.
       </div>
      }

      {!isHQ&&tabs.length===0&&
       <section className="wf-u4-role-home">

        <h2>Available workspaces</h2>

        {scoped.pending?
         <p role="status">Verifying account capabilities...</p>
        :scoped.groups.length?
         <div className="wf-u4-workspace-grid">
          {scoped.groups.flatMap(group=>
           group.entries.filter(entry=>entry.href).map(entry=>
            <Link
             key={entry.href}
             href={entry.href!}
             prefetch={false}
             className="wf-u4-workspace-card"
            >
             <Icon name={group.icon}/>
             <div>
              <strong>{entry.label}</strong>
              <small>{group.title}</small>
             </div>
            </Link>
           )
          )}
         </div>
        :
         <p>
          No operational web workspace has been verified
          for this account. Contact your administrator if
          your expected workspace is unavailable.
         </p>
        }

       </section>
      }

      {children}

     </div>

    }

   </div>

  </div>

 </div>;

}
