'use client';
import {lazy,Suspense,useEffect,useState} from 'react';
import {centralFinanceTabs} from './FinanceNavigation';
import {BankCheck} from './SimpleFinance';
import Money from './Money';
import type {Item} from './Khata';
import s from './simple-finance.module.css';

const Expenses=lazy(()=>import('./expenses/ExpenseWorkspace'));
type Data={
 site:string;customers:string;suppliers:string;errors:string[];
 locations:{site:string;bank:string;drawer:string;petty:string;funded:string}[];
 checks:{opening:string;name:string;ledger:string;register:string;gap:string}[];
 detail:null|{items?:Item[];error?:string};
};
const fmt=(v?:string|null)=>v!=null&&Number.isFinite(Number(v))?Number(v).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2}):'Unavailable';

export default function CentralFinance({tab,navigate}:{tab:string;navigate:(t:string)=>void}){
 const [data,set]=useState<Data|null>(null);
 const [problem,fail]=useState('');
 const [revision,refresh]=useState(0);
 const [selected,pick]=useState<Item|null>(null);
 const [term,search]=useState('');
 const [page,go]=useState(0);
 const buyer=tab==='Customer Khata';
 const side=buyer?'customers':tab==='Supplier Khata'?'suppliers':'';
 function reload(){pick(null);set(null);fail('');refresh(n=>n+1)}
 useEffect(()=>{
  const c=new AbortController();
  async function load(){
   const r=await fetch('/api/v1/expenses/central-finance'+(side?'?items='+side:''),{signal:c.signal,credentials:'same-origin',cache:'no-store'});
   if(!r.ok)throw Error(r.status===403?'Ask the owner to check your central role and warehouse assignment.':'Finance data unavailable. Refresh to retry.');
   const d:Data=await r.json();
   if(!d.site||!Array.isArray(d.locations)||!Array.isArray(d.checks)||!Array.isArray(d.errors))throw Error('Incomplete finance response.');
   if(!c.signal.aborted)set(d);
  }
  load().catch(e=>{if(!c.signal.aborted)fail(e.message||'Could not load finance.')});
  return ()=>c.abort();
 },[revision,side]);
 const cash=data?.locations[0];
 const rows=(data?.detail?.items??[]).filter(r=>[r.party,r.reference,r.kind].join(' ').toLowerCase().includes(term.trim().toLowerCase()));
 const last=Math.max(0,Math.ceil(rows.length/20)-1);
 const current=Math.min(page,last);
 const home=tab==='Finance home';
 return <section className={s.wrap}>
  <div className={s.head}><div><small>CENTRAL OPERATIONS · PKR · {data?.site}</small><h2>Simple Finance</h2></div>
   {!selected&&tab!=='Daily expenses'&&<button type="button" onClick={reload}>Refresh</button>}</div>
  {!selected&&!home&&<div className={s.tools}>
   <button type="button" onClick={()=>navigate('Finance home')}>← Summary</button>
   <label>Finance task <select value={tab} onChange={e=>navigate(e.target.value)}>
    {centralFinanceTabs.map(([key,,label])=><option key={key} value={key}>{label}</option>)}
   </select></label>
  </div>}
  {problem?<p role="alert" className={s.warn}>{problem}</p>:!data?<p role="status">Loading warehouse balances…</p>:
   selected?<Money row={selected} buyer={buyer} close={reload}/>:
   tab==='Daily expenses'?<Suspense fallback={<p>Loading expenses…</p>}><Expenses simple/></Suspense>:<>
    {home&&<nav className={s.shortcuts} aria-label="Warehouse finance">
     {centralFinanceTabs.filter(([key])=>key!=='Finance home').map(([key,,label])=>
      <button key={key} type="button" onClick={()=>navigate(key)}>{label}</button>)}
    </nav>}
    {(home||side)&&<>
     <h3>{side?tab:'Outstanding invoices'}</h3>
     <div className={s.grid}>
      {(!side||buyer)&&<button className={s.tile} type="button" onClick={()=>navigate('Customer Khata')}>Customers owe<strong>{fmt(data.customers)}</strong></button>}
      {(!side||!buyer)&&<button className={s.tile} type="button" onClick={()=>navigate('Supplier Khata')}>Supplier and landed costs due<strong>{fmt(data.suppliers)}</strong></button>}
     </div>
     <small>Assigned warehouse only. Includes client openings. The owner records opening payments. Check pending receipts and payments before recording another.</small>
    </>}
    {side&&(!data.detail?.items?<p role="alert">{data.detail?.error||'Register unavailable.'}</p>:<>
     <div className={s.tools}><input className={s.find} aria-label="Search invoices" placeholder="Name or invoice" value={term} onChange={e=>{search(e.target.value);go(0)}}/>{rows.length} matching items</div>
     <div className={s.scroll}><table><thead><tr><th>Party</th><th>Reference</th><th>Outstanding</th><th>{buyer?'Pending / paid':'Available / paid'}</th><th>Action</th></tr></thead>
     <tbody>{rows.slice(current*20,current*20+20).map(r=><tr key={r.id}><th>{r.party}</th><td>{r.reference}<br/>{r.kind}</td>
      <td>{fmt(r.open)}</td><td>{r.client?'Paid '+fmt(r.paid):fmt(buyer?r.pending:r.available)}</td>
      <td>{r.client?<span>Owner settlement</span>:<button type="button" onClick={()=>pick(r)}>{buyer?'Record receipt':'Record payment evidence'}</button>}</td></tr>)}</tbody></table></div>
     {last>0&&<div className={s.tools}><button type="button" disabled={!current} onClick={()=>go(current-1)}>Previous</button>{current+1} / {last+1}<button type="button" disabled={current===last} onClick={()=>go(current+1)}>Next</button></div>}
    </>)}
    {!side&&data.errors.map(error=><p className={s.warn} key={error}>{error}</p>)}
    {cash&&(home||tab==='Cash and bank')&&<>
     <h3>Warehouse cash and bank</h3>
     <div className={s.grid}>{[['Bank on the books',cash.bank],['Petty cash on the books',cash.petty],['Funded petty cash before commitments',cash.funded],['Retail cash on the books',cash.drawer]].map(([k,v])=><div className={s.tile} key={k}>{k}<strong>{fmt(v)}</strong></div>)}</div>
     {tab==='Cash and bank'&&<BankCheck sites={[cash]}/>}
    </>}
    {tab==='Check balances'&&!!data.checks.length&&<>
     <h3>Warehouse balance checks</h3><div className={s.scroll}><table><thead><tr><th>Balance</th><th>Ledger</th><th>Register</th><th>Client invoices</th><th>Difference</th></tr></thead>
     <tbody>{data.checks.map(r=><tr key={r.name}><th>{r.name}</th><td>{fmt(r.ledger)}</td><td>{fmt(r.register)}</td><td>{fmt(r.opening)}</td><td>{fmt(r.gap)}</td></tr>)}</tbody></table></div>
     <small>Difference equals ledger less register and open client invoices. Check with the owner before entering adjustments.</small>
    </>}
    {home&&<div className={s.tools}><a href="/admin/accounting-integration">Review accounting entries ↗</a><a href="/admin/finance-workspace">Payables & period controls ↗</a></div>}
   </>}
 </section>;
}
