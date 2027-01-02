'use client';
import {useState,useEffect} from 'react';
import Money from './Money';
import s from './simple-finance.module.css';

export type Item={client?:boolean;paid?:string;parentId?:string;parentJournalId?:string;locationId?:string;available?:string;key?:string;id:string;party:string;reference:string;site:string;original:string;open:string;pending:string|null;due:string|null;kind:string};
type Check={opening?:string;ledger:string;sample:string;gap:string|null;register:string|null};
type Data={checks:Check[];detail?:{items?:Item[];error?:string};generatedAt:string};
const money=(x:string|null)=>x==null?'Unavailable':Number(x).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
const link=(buyer:boolean)=>buyer?'/wholesale':'/admin/commercial-settlements';

export default function Khata({buyer,revision,reload}:{reload:()=>void;buyer:boolean;revision:number}){
 const [state,set]=useState<{data:Data;rows:Item[];warning:string}|null>(null);
 const [error,fail]=useState('');
 const [selected,pick]=useState<Item|null>(null);
 const [search,find]=useState('');
 const [page,go]=useState(0);
 const [kind,filter]=useState('All');
 const side=buyer?'customers':'suppliers';
 const index=buyer?0:1;
 useEffect(()=>{
  set(null);fail('');
  const req=new AbortController();
  async function load(){
   const options={signal:req.signal,cache:'no-store' as const,credentials:'same-origin' as const};
   const response=await fetch('/api/v1/expenses/simple-finance?items='+side,options);
   if(!response.ok)throw Error();
   const data:Data=await response.json();
   const check=data.checks[index];
   if(!check||!Array.isArray(data.detail?.items))throw Error();
   const rows=[...data.detail.items];
   let warning='';
   if(Number(check.sample)!==0){
    try{
     const r=await fetch('/api/v1/enterprise-configuration/runtime-settings/test-opening-ledger',{
      ...options,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'LOAD'})});
     if(!r.ok)throw Error();
     const result=await r.json();
     const role=buyer?'ACCOUNTS_RECEIVABLE':'ACCOUNTS_PAYABLE';
     const matching=result.register?.filter((v:{role:string})=>v.role===role);
     const item=matching?.[0];
     if(!result.posted||matching?.length!==1||!item||Number(item.outstanding)<=0||
      item.outstanding!==check.sample||!item.party||!item.reference)throw Error();
     const site=result.entries.find((e:{locationId:string})=>e.locationId===item.locationId)?.location;
     if(!site||rows.some(v=>v.reference===item.reference))throw Error();
     rows.unshift({id:'opening',key:result.key,party:item.party,reference:item.reference,site,original:String(item.amount),
      open:item.outstanding,pending:null,due:null,kind:'Test opening'});
    }catch{warning='Test opening excluded from this list. Verify it in Financial Cutover before recording a payment.';}
   }
   if(!req.signal.aborted)set({data,rows,warning});
  }
  load().catch(()=>{if(!req.signal.aborted)fail('The complete register could not be verified. Use the original workspace.');});
  return ()=>req.abort();
 },[buyer,index,revision,side]);
 const rows=state?.rows??[];
 const term=search.trim().toLowerCase();
 const filtered=rows.filter(r=>(kind==='All'||(kind==='Openings')===(r.id==='opening'||!!r.client))&&
  [r.party,r.site,r.reference,r.kind].join(' ').toLowerCase().includes(term));
 const last=Math.max(0,Math.ceil(filtered.length/20)-1);
 const current=Math.min(last,page);
 const check=state?.data.checks[index];
 if(selected)return <Money row={selected} buyer={buyer} close={()=>{pick(null);set(null);reload()}}/>;
 return <>
  <div className={s.head}><h3>{buyer?'Money customers owe':'Money owed to suppliers'}</h3>
   <div className={s.tools}>
    <a href={link(buyer)}>{buyer?'Wholesale collections':'Supplier payments'} ↗</a>
    {Number(check?.sample)>0&&<a href="/admin/financial-cutover">Test opening settlements ↗</a>}
   </div>
  </div>
  {error?<p className={s.warn} role="alert">{error}</p>:!state?<p role="status">Checking outstanding invoices…</p>:check&&<>
   <div className={s.grid}>
    <div className={s.tile}><span>Ledger · PKR</span><strong>{money(check.ledger)}</strong></div>
    <div className={s.tile}><span>Trading register</span><strong>{money(check.register)}</strong></div>
    <div className={s.tile}><span>Client openings outstanding</span><strong>{money(check.opening??'0')}</strong></div>
    {Number(check.sample)>0&&<div className={s.tile}><span>Test portion of ledger</span><strong>{money(check.sample)}</strong></div>}
   </div>
   {state.warning&&<p className={s.warn} role="alert">{state.warning}</p>}
   {check.gap!==check.sample&&<p className={s.warn}>A difference remains after opening invoices. Review Balance checks before posting.</p>}
   <small>All locations · Totals stay fixed when filtering. Client openings are separate from trading invoices. Record each payment only once. {buyer?'Pending receipts are still included in the amount owed.':'Includes landed costs. Check reserved payments before paying.'}</small>
   <div className={s.tools}>
    <input className={s.find} aria-label="Search open items" placeholder="Name, invoice or location" value={search} onChange={e=>{find(e.target.value);go(0)}}/>
    {['All','Trading','Openings'].map(k=><button type="button" key={k} aria-pressed={kind===k} onClick={()=>{filter(k);go(0)}}>{k}</button>)}
    <span>{filtered.length} open items</span>
   </div>
   {!filtered.length?<p>No matching items in the loaded records.</p>:<div className={s.scroll}>
    <table><thead><tr><th>Party / location</th><th>Invoice</th><th>Original</th>{buyer&&<th>Pending</th>}<th>Outstanding</th><th>Action</th></tr></thead>
    <tbody>{filtered.slice(current*20,current*20+20).map(r=><tr key={r.id}>
     <th>{r.party}<br/><small>{r.site} · {r.kind}</small></th>
     <td>{r.reference}{r.due&&<><br/><small>Due {r.due}{!r.client&&' UTC'}</small></>}</td>
     <td>{money(r.original)}{r.client&&<small> · Paid {money(r.paid??'0')}</small>}</td>{buyer&&<td>{r.pending===null?'—':money(r.pending)}</td>}<td><b>{money(r.open)}</b></td>
     <td><button type="button" onClick={()=>pick(r)}>{r.client?'Record bank settlement':r.id==='opening'?'Test settlement':buyer?'Record receipt':'Record payment'}</button></td>
    </tr>)}</tbody></table>
   </div>}
   {last>0&&<div className={s.tools}><button type="button" disabled={!current} onClick={()=>go(current-1)}>Previous</button>
    {current+1} / {last+1}<button type="button" disabled={current===last} onClick={()=>go(current+1)}>Next</button></div>}
  </>}
 </>;
}
