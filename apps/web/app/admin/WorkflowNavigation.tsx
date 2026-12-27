
'use client';

import {useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import type {ReactNode} from 'react';
import Link from 'next/link';
import type {Entry,Group} from './EnterpriseNavigationModel';
import {workspaceHref} from './EnterpriseNavigationModel';
import {compactClusters} from './CompactWorkspaceNavigation';
import './workflow-consolidation.css';

type WorkflowGroup={
 label:string;
 tabs:string[];
};

export function WorkflowTabs({
 label,groups,available,value,onChange,disabled=false,labels={}
}:{
 label:string;
 groups:WorkflowGroup[];
 available?:string[];
 value:string;
 onChange:(value:string)=>void;
 disabled?:boolean;
 labels?:Record<string,string>;
}){

 const permitted=available||groups.flatMap(group=>group.tabs);
 const allowed=new Set(permitted);
 const assigned=new Set<string>();

 const visible=groups.map(group=>({
  label:group.label,
  tabs:group.tabs.filter(tab=>{
   if(!allowed.has(tab)||assigned.has(tab))return false;
   assigned.add(tab);
   return true;
  })
 })).filter(group=>group.tabs.length);

 for(const tab of permitted){
  if(!assigned.has(tab)){
   visible.push({label:labels[tab]||tab,tabs:[tab]});
  }
 }

 const current=visible.find(group=>group.tabs.includes(value));

 return <div className="wf-r21b-workflow"
  role="group" aria-label={label}>

  <div className="wf-r21b-primary-tabs">
   {visible.map(group=><button
    type="button"
    key={group.label}
    disabled={disabled}
    aria-pressed={current===group}
    className={current===group?'active':''}
    onClick={()=>{
     if(!group.tabs.includes(value))onChange(group.tabs[0]);
    }}
   >{group.label}</button>)}
  </div>

  {current&&current.tabs.length>1&&
   <div className="wf-r21b-task-tabs"
    role="group" aria-label={current.label+' tasks'}>

    {current.tabs.map(tab=><button
     type="button"
     key={tab}
     disabled={disabled}
     aria-pressed={value===tab}
     className={value===tab?'active':''}
     onClick={()=>onChange(tab)}
    >{labels[tab]||tab}</button>)}

   </div>}

 </div>;
}

// Flat daily actions stay visible while specialist tasks remain discoverable.
export function RetailWorkflowTabs({label,daily,advanced,value,onChange,available,disabled=false,labels={}}:{
 label:string;daily:string[];advanced:string[];value:string;onChange:(next:string)=>void;
 available?:string[];disabled?:boolean;labels?:Record<string,string>;
}){
 const permitted=new Set(available??[...daily,...advanced]);
 const primary=daily.filter(tab=>permitted.has(tab));
 const extra=[...new Set([...advanced,...(available??[])])].filter(tab=>permitted.has(tab)&&!primary.includes(tab));
 const [expanded,setExpanded]=useState(false);
 const visible=expanded||extra.includes(value);
 const render=(tab:string)=><button key={tab} type="button" disabled={disabled}
  aria-pressed={value===tab} className={value===tab?'active':''} onClick={()=>onChange(tab)}>{labels[tab]||tab}</button>;
 return <div className="wf-r21b-workflow" role="group" aria-label={label}>
  <div className="wf-r21b-primary-tabs">
   {primary.map(render)}
   {!!extra.length&&<button type="button" aria-expanded={visible} disabled={disabled}
    onClick={()=>{if(extra.includes(value)){if(primary.length)onChange(primary[0]);setExpanded(false);}else setExpanded(old=>!old);}}>
    {visible?'Hide advanced tasks':'Advanced tasks'}
   </button>}
  </div>
  {visible&&!!extra.length&&<div className="wf-r21b-task-tabs" role="group" aria-label="Advanced tasks">{extra.map(render)}</div>}
 </div>;
}

function entryKey(entry:Entry){
 return entry.href||entry.tab||entry.label;
}

export function WorkspaceContext({
 group,activeKey,onTab
}:{
 group:Group;
 activeKey:string;
 onTab?:(entry:Entry)=>void;
}){

 const cluster=compactClusters(group).find(item=>
  item.entries.some(entry=>entryKey(entry)===activeKey)
 );

 if(!cluster||cluster.entries.length<2)return null;

 return <nav
  className="wf-r21b-context"
  aria-label={cluster.label+' workspace tasks'}
 >

  <div className="wf-r21b-context-label">
   {cluster.label}
  </div>

  <div className="wf-r21b-context-links">

   {cluster.entries.map(entry=>{

    const active=entryKey(entry)===activeKey;

    if(entry.href||!onTab){
     return <Link
      key={entryKey(entry)}
      href={entry.href||workspaceHref(entry.tab||'Overview')}
      prefetch={false}
      aria-current={active?'page':undefined}
      className={active?'active':''}
     >{entry.label}</Link>;
    }

    return <button
     key={entryKey(entry)}
     type="button"
     aria-current={active?'page':undefined}
     className={active?'active':''}
     onClick={()=>onTab(entry)}
    >{entry.label}</button>;

   })}

  </div>

 </nav>;
}

// Context comes exclusively from the already verified navigation
// groups. No separate authentication or capability request is made.

export function PortalWorkspaceContext({
 groups,activeKey
}:{
 groups:Group[];
 activeKey:string;
}){

 const [host,setHost]=useState<HTMLElement|null>(null);

 useEffect(()=>{
  setHost(document.getElementById('wf-r21b-context-slot'));
 },[activeKey]);

 const group=groups.find(item=>
  item.entries.some(entry=>entry.href===activeKey)
 );

 if(!host||!group)return null;

 return createPortal(
  <WorkspaceContext group={group} activeKey={activeKey}/>,
  host
 );
}

// Defer configuration reads until opening the action; keep drafts mounted afterwards.
export function DeferredAction({label,children}:{label:string;children:ReactNode}){
 const [visited,setVisited]=useState(false);
 return <details className="wf-r21b-action" onToggle={e=>{if(e.currentTarget.open)setVisited(true);}}>
  <summary>{label}</summary>
  {visited&&children}
 </details>;
}
