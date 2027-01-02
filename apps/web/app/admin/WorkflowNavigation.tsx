
'use client';

import {useState} from 'react';
import type {ReactNode} from 'react';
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
   assigned.add(tab);
   visible.push({label:labels[tab]||tab,tabs:[tab]});
  }
 }

 const current=visible.find(group=>group.tabs.includes(value));

 if(!visible.length)return null;
 if(visible.length===1&&current?.tabs.length===1){
  return <div className="wf-r21b-workflow" role="group" aria-label={label}>
   <strong>{labels[value]||value}</strong>
  </div>;
 }
 return <div className="wf-r21b-workflow"
  role="group" aria-label={label}>

  <select className="wf-task-picker" aria-label={label} value={current?value:''}
   disabled={disabled} onChange={e=>onChange(e.target.value)}>
   {!current&&<option value="" disabled>Choose a task</option>}
   {visible.map(group=>group.tabs.length===1?
    <option key={group.tabs[0]} value={group.tabs[0]}>{labels[group.tabs[0]]||group.tabs[0]}</option>:
    <optgroup key={group.label} label={group.label}>{group.tabs.map(tab=>
     <option key={tab} value={tab}>{labels[tab]||tab}</option>)}</optgroup>)}
  </select>
  {(visible.length>1||!current)&&<div className="wf-r21b-primary-tabs">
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
  </div>}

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

// Defer configuration reads until opening the action; keep drafts mounted afterwards.
export function DeferredAction({label,children}:{label:string;children:ReactNode}){
 const [visited,setVisited]=useState(false);
 return <details className="wf-r21b-action" onToggle={e=>{if(e.currentTarget.open)setVisited(true);}}>
  <summary>{label}</summary>
  {visited&&children}
 </details>;
}
