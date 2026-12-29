'use client';

import {useState} from 'react';
import {Icon,type Group} from './EnterpriseNavigationModel';
import CompactWorkspaceNavigation from './CompactWorkspaceNavigation';

// Only search entries supplied by the verified session.
export function filterMenu(groups:Group[],query:string){
 const terms=query.toLowerCase().replace(/[-/&]/g,' ').trim().split(/\s+/);
 if(!terms[0])return groups;
 return groups.map(group=>({...group,entries:group.entries.filter(entry=>{
  const text=[group.title,entry.label,entry.keywords,entry.tab,entry.href]
   .join(' ').replace(/[-/&]/g,' ').toLowerCase();
  return terms.every(term=>text.includes(term));
 })})).filter(group=>group.entries.length>0);
}

export default function PortalMenu({groups,pathname,close,staff=false}:{
 groups:Group[];
 pathname:string;
 close:()=>void;
 staff?:boolean;
}){
 const active=groups.find(group=>group.entries.some(entry=>entry.href===pathname))?.id;
 const [expanded,setExpanded]=useState<string|null>(null);
 const [query,setQuery]=useState('');
 const searching=Boolean(query.trim());
 const visible=filterMenu(groups,query);
 if(!groups.length)return null;
 return <>
  <input className="ux3-find" type="search" value={query}
   placeholder="Find a workspace" aria-label="Find a workspace"
   onChange={e=>setQuery(e.target.value)}
   onKeyDown={e=>{if(e.key==='Escape'&&query){e.preventDefault();e.stopPropagation();setQuery('');}}}/>
  {!visible.length&&<p className="ux3-empty" role="status">No matching workspaces.</p>}
  {groups.map(group=>{
   const result=visible.find(item=>item.id===group.id);
   const open=searching||(expanded??active)===group.id;
   const heading=<><Icon name={group.icon}/><span>{group.title}</span></>;
   return <div key={group.id} className={staff?'wf-u4-group':'wf-nav-group'}
    data-wf-u4-group={staff?group.id:undefined} style={result?undefined:{display:'none'}}>
    {result&&<>
     {searching?<div className="ux3-match">{heading}</div>:
      <button type="button" aria-expanded={open} data-active={active===group.id}
       className="ux3-toggle ux3-group" onClick={()=>setExpanded(open?'':group.id)}>
       {heading}<Icon name="chevron"/>
      </button>}
     {open&&<div className={staff?'ux3-staff':'wf-submenu'}>
      <CompactWorkspaceNavigation group={result} activeKey={pathname} staff={staff}
       flat={searching} onHref={()=>{setQuery('');setExpanded(null);close();}}/>
     </div>}
    </>}
   </div>;
  })}
 </>;
}
