'use client';
import {useState} from 'react';
import type {Item} from './Khata';
import {paymentLimit} from './Money';
import s from './simple-finance.module.css';

const fmt=(v?:number|string|null)=>v==null||!Number.isFinite(Number(v))?'Unavailable':
 Number(v).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
const initial={term:'',source:'All',queue:'All',site:'',sort:'Default',page:0};
export function useRegisterFilters(){return useState(initial)}
type Props={
 rows:Item[];buyer:boolean;central:boolean;pick:(item:Item)=>void;
 filters:ReturnType<typeof useRegisterFilters>;
};
export default function KhataRegister({rows,buyer,central,pick,filters}:Props){
 const [f,update]=filters;
 function change(patch:Partial<typeof initial>){update(old=>({...old,page:0,...patch}))}
 const term=f.term.trim().toLowerCase();
 const sites=Array.from(new Set(rows.map(r=>r.site).filter(Boolean))).sort();
 const matches=rows.filter(r=>(!f.site||r.site===f.site)&&
  [r.party,r.site,r.reference,r.kind].join(' ').toLowerCase().includes(term))
  .map(r=>{
   const {max,ready,opening}=paymentLimit(r,buyer);
   const queue=central&&opening?'Owner only':ready?'Ready':'Review';
   return {r,max,queue,opening};
  }).filter(x=>f.source==='All'||(f.source==='Openings')===x.opening);
 const filtered=matches.filter(x=>f.queue==='All'||x.queue===f.queue);
 if(f.sort==='Highest')filtered.sort((a,b)=>Number(b.r.open)-Number(a.r.open));
 if(f.sort==='Party')filtered.sort((a,b)=>a.r.party.localeCompare(b.r.party));
 if(f.sort==='Due')filtered.sort((a,b)=>(a.r.due||'9999').localeCompare(b.r.due||'9999'));
 const last=Math.max(0,Math.ceil(filtered.length/20)-1);
 const page=Math.min(f.page,last);
 return <>
  <div className={s.tools}>
   <input type="search" className={s.find} aria-label="Find outstanding invoices" placeholder="Name, invoice or location"
    value={f.term} onChange={e=>change({term:e.target.value})}/>
   {!central&&(sites.length>1||f.site)&&<label>Location <select value={f.site} onChange={e=>change({site:e.target.value})}>
    <option value="">All locations</option>
    {f.site&&!sites.includes(f.site)&&<option value={f.site}>{f.site}</option>}
    {sites.map(site=><option key={site}>{site}</option>)}</select></label>}
   <label>Source <select value={f.source} onChange={e=>change({source:e.target.value})}>
    <option>All</option><option>Trading</option><option>Openings</option></select></label>
   <label>Sort <select value={f.sort} onChange={e=>change({sort:e.target.value})}>
    <option value="Default">Register order</option><option value="Highest">Largest outstanding</option>
    <option value="Party">Party name</option>{buyer&&<option value="Due">Earliest due</option>}</select></label>
   <button type="button" onClick={()=>update(initial)}>Reset filters</button>
  </div>
  <div className={s.tools}>
   {['All','Ready','Review',...(central?['Owner only']:[])].map(k=>
    <button type="button" key={k} aria-pressed={f.queue===k} onClick={()=>change({queue:k})}>
     {k==='Ready'?'Ready to record':k} ({k==='All'?matches.length:matches.filter(x=>x.queue===k).length})
    </button>)}
   <span role="status">{filtered.length} matching items</span>
  </div>
  <small>Amounts in PKR. Available is the invoice limit after pending or reserved amounts. Verify payment evidence before recording.</small>
  {!filtered.length?<p>{rows.length?'No matches. Clear filters to see other invoices.':'No open items in this register.'}</p>:
   <div className={s.scroll}><table>
    <thead><tr><th>Party / invoice</th><th>Original</th><th>{buyer?'Pending / paid':'Paid on openings'}</th><th>Outstanding</th><th>Available</th><th>Action</th></tr></thead>
    <tbody>{filtered.slice(page*20,page*20+20).map(({r,max,queue,opening})=>
     <tr key={r.kind+'-'+r.id}><th>{r.party}<br/>{r.reference}<br/><small>{r.site} · {r.kind}
      {r.due&&<> · Due {r.due}{!r.client&&' UTC'}</>}</small></th>
      <td>{fmt(r.original)}</td><td>{r.client?'Paid '+fmt(r.paid):buyer&&r.pending!=null?fmt(r.pending):'—'}</td>
      <td><b>{fmt(r.open)}</b></td><td>{queue==='Ready'?fmt(max/100):max===0?'0.00':'—'}</td>
      <td>{queue==='Owner only'?'Owner settlement':queue==='Review'?
       (max===0?'Check pending entries':'Review in register'):
       <button type="button" onClick={()=>pick(r)}>{opening?(r.client?'Record bank settlement':'Test settlement'):
        buyer?'Record receipt':'Record payment evidence'}</button>}</td>
     </tr>)}</tbody>
   </table></div>}
  {last>0&&<div className={s.tools}>
   <button type="button" disabled={!page} onClick={()=>change({page:page-1})}>Previous</button>
   {page+1} / {last+1}
   <button type="button" disabled={page===last} onClick={()=>change({page:page+1})}>Next</button>
  </div>}
 </>;
}
