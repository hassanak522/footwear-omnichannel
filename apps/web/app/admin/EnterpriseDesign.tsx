'use client';

import type {ReactNode} from 'react';

export type StatusTone=
 'success'|'warning'|'danger'|'info'|'neutral';

const STATUS_TONES:Record<string,StatusTone>={

 ACTIVE:'success',
 APPROVED:'success',
 COMPLETED:'success',
 POSTED:'success',
 PAID:'success',
 RECEIVED:'success',
 VERIFIED:'success',
 PRINTED:'success',
 SETTLED:'success',
 CLOSED:'success',
 RESOLVED:'success',
 RECONCILED:'success',
 DELIVERED:'success',

 PENDING:'warning',
 REQUESTED:'warning',
 SUBMITTED:'warning',
 PARTIALLY_RECEIVED:'warning',
 PARTIALLY_PAID:'warning',
 UNDER_REVIEW:'warning',
 QC_PENDING:'warning',
 AWAITING_APPROVAL:'warning',
 OVERDUE:'warning',

 REJECTED:'danger',
 FAILED:'danger',
 BLOCKED:'danger',
 VOIDED:'danger',
 CANCELLED:'danger',
 CONFLICT:'danger',
 ERROR:'danger',

 DISPATCHED:'info',
 IN_TRANSIT:'info',
 PROCESSING:'info',
 ISSUED:'info',
 IN_PROGRESS:'info',
 AUTHORIZED:'info',

 DRAFT:'neutral',
 INACTIVE:'neutral',
 ARCHIVED:'neutral',
 OPEN:'neutral'

};

export function statusTone(status:unknown):StatusTone{

 const key=String(status??'')
  .trim()
  .toUpperCase()
  .replace(/[\s-]+/g,'_');

 return STATUS_TONES[key]||'neutral';

}

export function StatusBadge({
 status,
 label,
 tone
}:{
 status:unknown;
 label?:string;
 tone?:StatusTone;
}){

 const value=String(status??'').trim();

 const display=label||
  (value
   ?value.toLowerCase()
     .replace(/_/g,' ')
     .replace(/\b\w/g,c=>c.toUpperCase())
   :'Not specified');

 return <span
  className={'wf-status wf-status-'+(tone||statusTone(status))}
 >
  <span className="wf-status-dot" aria-hidden="true"/>
  {display}
 </span>;

}

export function MetricCard({
 label,value,detail,children
}:{
 label:string;
 value:ReactNode;
 detail?:ReactNode;
 children?:ReactNode;
}){

 return <section className="wf-metric-card">

  <div className="wf-metric-label">{label}</div>

  <div className="wf-metric-value">{value}</div>

  {detail&&
   <div className="wf-metric-detail">{detail}</div>
  }

  {children}

 </section>;

}

export function EmptyState({
 title='No records found',
 description='Records will appear here when available.',
 action
}:{
 title?:string;
 description?:string;
 action?:ReactNode;
}){

 return <div className="wf-empty-state">

  <svg
   width="36"
   height="36"
   viewBox="0 0 24 24"
   fill="none"
   stroke="currentColor"
   strokeWidth="1.4"
   aria-hidden="true"
  >
   <rect x="4" y="3" width="16" height="18" rx="2"/>
   <path d="M8 8h8M8 12h8M8 16h4"/>
  </svg>

  <strong>{title}</strong>

  <p>{description}</p>

  {action}

 </div>;

}

export function LoadingState({
 message='Loading workspace data...'
}:{
 message?:string;
}){

 return <div className="wf-loading-state" role="status">

  <span className="wf-spinner" aria-hidden="true"/>

  <span>{message}</span>

 </div>;

}

export function Feedback({
 tone='info',
 children
}:{
 tone?:StatusTone;
 children:ReactNode;
}){

 return <div
  className={'wf-feedback wf-feedback-'+tone}
  role={tone==='danger'?'alert':'status'}
 >
  {children}
 </div>;

}