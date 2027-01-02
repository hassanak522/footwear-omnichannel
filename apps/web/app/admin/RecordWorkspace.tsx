'use client';

import {useLayoutEffect,useRef,type ReactNode} from 'react';
import ui from './record-workspace.module.css';

// Restore the original scroll setting only after the final record closes.
const openRecords=new Set<HTMLDialogElement>();
let previousOverflow='';

type WorkspaceProps = {
  backLabel?:string;
  visible?:boolean;
  title:string;
  subtitle?:string;
  sections?:string[];
  current?:string;
  onSelect?:(name:string)=>void;
  onBack:()=>void;
  busy:boolean;
  feedback?:ReactNode;
  compact?:boolean;
  children:ReactNode;
};

export function RecordWorkspace({backLabel='← Back to list',visible=true,title,subtitle,sections,current,onSelect,onBack,busy,feedback,compact,children}:WorkspaceProps){
  const dialog=useRef<HTMLDialogElement>(null);
  const body=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(!visible)return;
    const element=dialog.current!;
    const trigger=document.activeElement;
    element.showModal();
    const root=document.documentElement;
    if(!openRecords.size)previousOverflow=root.style.overflow;
    openRecords.add(element);
    root.style.overflow='hidden';
    return ()=>{
      openRecords.delete(element);
      if(!openRecords.size)root.style.overflow=previousOverflow;
      element.close();
      if(trigger instanceof HTMLElement && trigger.isConnected)trigger.focus({preventScroll:true});
    };
  },[visible]);
  useLayoutEffect(()=>{
    if(body.current)body.current.scrollTop=0;
    if(visible&&current){
      const active=dialog.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"][data-record-section]');
      if(active?.getClientRects().length)active.scrollIntoView({block:'nearest',inline:'nearest'});
    }
  },[current,title,visible]);
  return <dialog ref={dialog} aria-label={title} className={ui.workspace}
    data-compact={compact?'yes':'no'}
    onCancel={e=>{e.preventDefault();if(!busy)onBack();}}>
    <div className={ui.top}>
      <div className={ui.bar}>
        <div><strong className={ui.title}>{title}</strong>
          {subtitle&&<div className={ui.subtitle}>{subtitle}</div>}
        </div>
        <button type="button" disabled={busy} onClick={onBack}>{backLabel}</button>
      </div>
      {sections&&<div className={ui.sections} role="group" aria-label="Record sections">
        {sections.length>2&&onSelect&&<select className={ui.picker} aria-label="Record section"
          value={current&&sections.includes(current)?current:''} disabled={busy} onChange={e=>onSelect(e.target.value)}>
          {(!current||!sections.includes(current))&&<option value="" disabled>Choose a section</option>}
          {sections.map(name=><option key={name} value={name}>{name}</option>)}
        </select>}
        {sections.map(name=><button type="button" key={name} disabled={busy}
          data-record-section="yes" aria-pressed={current===name} onClick={()=>onSelect?.(name)}>{name}</button>)}
      </div>}
      {feedback}
    </div>
    <div className={ui.body} ref={body}>{children}</div>
  </dialog>;
}

export function RegisterPages({page,count,size,onPage}:{page:number;count:number;size:number;onPage:(index:number)=>void}){
  if(count<=size)return null;
  const last=Math.ceil(count/size)-1;
  return <div className={ui.pages} role="group" aria-label="Register pages">
    {last>1&&<button type="button" disabled={!page} onClick={()=>onPage(0)}>First</button>}

    <button type="button" disabled={!page} onClick={()=>onPage(page-1)}>Previous</button>
    <span aria-live="polite">Page {page+1} of {last+1} · {page*size+1}–{Math.min(count,(page+1)*size)} of {count}</span>
    <button type="button" disabled={(page+1)*size>=count} onClick={()=>onPage(page+1)}>Next</button>
    {last>1&&<button type="button" disabled={page>=last} onClick={()=>onPage(last)}>Last</button>}
  </div>;
}
