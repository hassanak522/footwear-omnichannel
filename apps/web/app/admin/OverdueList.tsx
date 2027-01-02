'use client';
import {useEffect,useState} from 'react';
import s from './simple-finance.module.css';
type Kind='invoices'|'orders';
type Due={reference:string;party:string;site:string;due:string;amount:string;detail:string};
type Result={rows:Due[];count:number;total:string|null};
const pkr=(x:string)=>Number(x).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
export default function OverdueList({kind,close,customers}:{kind:Kind;close:()=>void;customers:()=>void}){
 const [page,setPage]=useState(1),[data,set]=useState<Result|null>(null),[error,fail]=useState('');
 const orders=kind==='orders';
 useEffect(()=>{
  const c=new AbortController();
  set(null);fail('');
  fetch('/api/v1/expenses/overdue-register?kind='+kind+'&page='+page,{cache:'no-store',credentials:'same-origin',signal:c.signal})
   .then(async r=>{
    if(!r.ok)throw Error();
    const x=await r.json();
    if(c.signal.aborted)return;
    if(x.error){fail(x.error);return}
    if(!Array.isArray(x.rows)||!Number.isInteger(x.count))throw Error();
    if(page>1&&!x.rows.length){setPage(1);return}
    set(x);
   }).catch(()=>{if(!c.signal.aborted)fail('Could not load overdue records. Close this list and try again.')});
  return ()=>c.abort();
 },[kind,page]);
 return <section className={s.followup} aria-label="Overdue records">
  <div className={s.head}><h3>{orders?'Late purchase deliveries':'Overdue wholesale invoices'}</h3><button type="button" onClick={close}>Close list</button></div>
  <small>All locations · Current records · Due dates in Pakistan time. {orders?'Order values include any quantities already received.':'Outstanding includes pending receipts. Separate opening invoices are excluded.'}</small>
  {error?<p role="alert">{error}</p>:!data?<p role="status">Loading records…</p>:!data.count?<p>No overdue records.</p>:<>
   <strong>{data.count} {orders?'orders':'invoices'}{data.total!=null?' · PKR '+pkr(data.total)+' outstanding':''}</strong>
   <div className={s.scroll}><table><thead><tr><th>Reference</th><th>{orders?'Supplier':'Customer'}</th><th>Site</th><th>Due</th><th>{orders?'Order PKR':'Outstanding PKR'}</th><th>{orders?'Status':'Pending PKR'}</th></tr></thead>
    <tbody>{data.rows.map((r,i)=><tr key={i}><th>{r.reference}</th><td>{r.party}</td><td>{r.site}</td>
     <td>{new Date(r.due).toLocaleString('en-GB',{timeZone:'Asia/Karachi',dateStyle:'medium',timeStyle:'short'})}</td>
     <td>{pkr(r.amount)}</td><td>{orders?(r.detail==='ISSUED'?'Issued':'Partially received'):pkr(r.detail)}</td></tr>)}</tbody></table></div>
   <div className={s.tools}>
    {data.count>25&&<><button type="button" disabled={page<=1} onClick={()=>setPage(page-1)}>Previous</button>
     Page {page} of {Math.ceil(data.count/25)}<button type="button" disabled={page*25>=data.count} onClick={()=>setPage(page+1)}>Next</button></>}
    {orders?<a href="/procurement">Open purchasing</a>:<button type="button" onClick={customers}>Open Customer Khata</button>}
   </div>
  </>}
 </section>;
}
