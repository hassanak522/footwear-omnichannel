'use client';
import {useEffect,useState} from 'react';
import {financeTab,dailyFinance} from './FinanceNavigation';
import AccountingAutomation from './accounting-integration/AccountingAutomation';
import {lazy,Suspense} from 'react';
import ProfitReport from './ProfitReport';
import OverdueList from './OverdueList';
import Khata from './Khata';
import s from './simple-finance.module.css';

const Expenses=lazy(()=>import('./expenses/ExpenseWorkspace'));

type Row=Record<string,any>;
type Props={
 financeView?:string;navigate?:(tab:string)=>void;
 today:string;periodError:string;applyPeriod:(period:{from:string;through:string})=>void;
 revision:number;period:{from:string;through:string};loading:boolean;finance:Row|null;error:string;
 sources:Record<string,Row|null>;reload:()=>void;preset:(days:number)=>void;
 month:()=>void;branches:()=>void;reports:()=>void;
};
type Check={opening?:string;name:string;ledger:string;register:string|null;sample:string;gap:string|null};
type Site={site:string;drawer:string;bank:string;petty:string;funded:string};
type Snapshot={checks:Check[];locations:Site[];errors:string[];generatedAt:string};
const ok=(n:unknown)=>n!=null&&String(n).trim()!==''&&Number.isFinite(Number(n));
const amount=(v:unknown)=>ok(v)?Number(v).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2}):'Unavailable';
const time=(v:string)=>new Date(v).toLocaleString('en-PK',{timeZone:'Asia/Karachi'});
function Metric({label,value,detail,href}:{label:string;value:unknown;detail:string;href:string}){
 return <a href={href} className={s.tile}><span>{label}</span><strong>{amount(value)}</strong><small>{detail}</small></a>;
}
export default function SimpleFinance({financeView,navigate,today,applyPeriod,periodError,revision,period,loading,finance,error,sources,reload,preset,month,branches,reports}:Props){
 const [snapshot,set]=useState<Snapshot|null>(null);
 const [problem,fail]=useState('');
 const [local,setLocal]=useState('Summary');
 const panel=financeView||local;
 const [due,chooseDue]=useState<'invoices'|'orders'|null>(null);
 useEffect(()=>chooseDue(null),[panel]);
 function select(name:string){
  const tab=financeTab(name);
  if(navigate&&tab)navigate(tab);else setLocal(name);
 }
 useEffect(()=>{
  fail('');set(null);
  const control=new AbortController();
  fetch('/api/v1/expenses/simple-finance',{credentials:'same-origin',cache:'no-store',signal:control.signal})
   .then(async r=>{
    if(!r.ok)throw Error();
    const x=await r.json();
    if(!Array.isArray(x?.checks)||!Array.isArray(x.locations)||!Array.isArray(x.errors))throw Error();
    if(!control.signal.aborted)set(x);
   }).catch(()=>{if(!control.signal.aborted)fail('Balance comparison unavailable. Refresh or open Advanced Accounting.');});
  return ()=>control.abort();
 },[revision]);
 const {retail,wholesale,cash,aging,valuation,operations,receivables,procurement}=sources;
 const sheet=finance?.balanceSheet;
 const valid=ok(sheet?.equationDifference)&&Number(sheet.equationDifference)===0;
 const pnl=valid?finance?.profitAndLoss:null;
 const checks=snapshot?.checks??[];
 const differences=checks.filter(c=>c.gap===null||Number(c.gap)!==0);
 const blockers:string[]=finance?.closingReadiness?.blockers??[];
 const sales:Row[]=retail?.branches??[];
 const largest=Math.max(1,...sales.map(r=>Number(r.gross)||0));
 const statements='/admin/financial-statements';
 const stock='/admin/inventory-costing';
 const explained=differences.filter(c=>ok(c.gap)&&ok(c.sample)&&Number(c.gap)===Number(c.sample));
 const sample=checks.some(r=>Number(r.sample)!==0);
 return <div className={s.wrap}>
  <div className={s.head}><div><small>OWNER · PKR</small><h2>Simple Finance</h2></div>
   <div className={s.tools}><a href="/admin/system-configuration?section=setup">Client setup</a><details className={s.more}><summary>More controls</summary><div>
    <a href="/admin/system-configuration?section=go-live">Readiness checks</a>
    <a href="/admin/accounting-integration">Review accounting entries</a>
    <a href="/admin/financial-statements">Full statements</a>
    <button type="button" onClick={()=>select('Automation')}>Automation</button>
    <a href="/admin/system-configuration?section=release">Release controls</a>
   </div></details>
   <button type="button" disabled={loading} onClick={reload}>{loading?'Refreshing…':'Refresh'}</button></div>
  </div>
  {panel!=='Summary'&&<div className={s.tools}>
   <button type="button" onClick={()=>navigate?navigate('Overview'):select('Summary')}>← Dashboard</button>
   <label>Finance task <select value={panel} onChange={e=>select(e.target.value)}>
    {dailyFinance.map(([,value,label])=><option value={value} key={value}>{label}</option>)}
   </select></label>
  </div>}
  {problem&&<p role="alert" className={s.warn}>{problem}</p>}
  {snapshot?.errors.map(msg=><p className={s.warn} key={msg}>{msg}</p>)}
  {error&&<p role="alert" className={s.warn}>Statements unavailable. {error}</p>}
  {!!differences.length&&panel!=='Balance checks'&&<div className={s.warn}>
   {explained.length===differences.length?'All '+differences.length+' differences equal separate test openings.':differences.length+' balances need review.'} <button type="button" onClick={()=>select('Balance checks')}>Review differences →</button>
  </div>}
  {(panel==='Customer Khata'||panel==='Supplier Khata')&&<Khata reload={reload} key={panel} buyer={panel==='Customer Khata'} revision={revision}/>}
  {panel==='Reports'&&<ProfitReport period={period} today={today} apply={applyPeriod} loading={loading} error={periodError} finance={finance} preset={preset} month={month}/>}
  {panel==='Expenses'&&<Suspense fallback={<p>Loading expenses…</p>}><Expenses simple onChange={reload}/></Suspense>}
  {panel==='Automation'&&<>
   <h3>How should Walkify handle routine accounting?</h3>
   <div className={s.grid}>
    <div className={s.tile}><b>Off</b><small>Review and prepare journals manually.</small></div>
    <div className={s.tile}><b>Drafts</b><small>Prepare eligible entries for review. You decide what gets posted.</small></div>
    <div className={s.tile}><b>Routine posting</b><small>Automatically post eligible entries within your limit. Payments and owner transactions still need review.</small></div>
   </div>
   <AccountingAutomation locationId="" from="" until="" loaded={null} onRefresh={async()=>{reload()}}/>
   <a href="/admin/accounting-integration">Review journals and historical entries ↗</a>
  </>}
  {panel==='Summary'&&<>
   <nav className={s.shortcuts} aria-label="Daily tasks">
    <button type="button" onClick={()=>select('Customer Khata')}>Receive money</button>
    <button type="button" onClick={()=>select('Supplier Khata')}>Pay supplier</button>
    <button type="button" onClick={()=>select('Expenses')}>Expenses & petty cash · {operations?.pendingExpenses??'—'} pending</button>
    <a href="/admin/finance-command-center">Finance approvals & alerts ↗</a>
   </nav>
   <h3>Business performance</h3>
   <div className={s.tools}>
    <b>{period.from}{period.through!==period.from?' – '+period.through:''}</b>
    <button type="button" onClick={()=>preset(1)}>Today</button>
    <button type="button" onClick={()=>preset(7)}>7 days</button>
    <button type="button" onClick={month}>This month</button>
    <button type="button" onClick={()=>preset(30)}>30 days</button>
    {financeView&&<button type="button" onClick={reports}>Detailed reports ↗</button>}
   </div>
   <div className={s.grid}>
    <Metric label="Retail sales" value={retail?.gross} detail="Gross · Pakistan time" href="/admin/business-intelligence"/>
    <Metric label="Wholesale invoices" value={wholesale?.gross} detail="Gross · Pakistan time" href="/wholesale"/>
    <Metric label="Operating expenses" value={pnl?.operatingExpenses} detail="Posted · UTC" href={statements}/>
    <button className={s.tile} type="button" onClick={()=>select('Reports')}><span>Net profit</span><strong>{amount(pnl?.netProfit)}</strong><small>Provisional · UTC · View report →</small></button>
   </div>
   <small>Sales use Pakistan dates. Posted expenses and profit use UTC days, from 5 am to 5 am Pakistan time. {blockers.length>0&&<a href={statements}>{blockers.length} period {blockers.length===1?'check':'checks'} outstanding.</a>}</small>
   <h3>Current position</h3>
   <div className={s.grid}>
    <button type="button" className={s.tile} onClick={()=>select('Cash & bank')}><span>Retail & petty cash</span><strong>{amount(cash?.available?cash.cash:null)}</strong><small>Book balance · Cash & bank →</small></button>
    <button type="button" className={s.tile} onClick={()=>select('Cash & bank')}><span>Settlement bank</span><strong>{amount(cash?.available?cash.bank:null)}</strong><small>Book balance · Cash & bank →</small></button>
    <button type="button" className={s.tile} onClick={()=>select('Customer Khata')}><span>Customer balances</span><strong>{amount(checks[0]?.ledger)}</strong><small>Book balance · Customer Khata →</small></button>
    <button type="button" className={s.tile} onClick={()=>select('Supplier Khata')}><span>Supplier balances</span><strong>{amount(checks[1]?.ledger)}</strong><small>Book balance · Supplier Khata →</small></button>
   </div>
   <h3>Follow up</h3>
   <div className={s.tools}>
    <button type="button" aria-expanded={due==='invoices'} onClick={()=>chooseDue(due==='invoices'?null:'invoices')}>Overdue wholesale · PKR {amount(receivables?.reconciled?receivables.overdue:null)}</button>
    <button type="button" aria-expanded={due==='orders'} onClick={()=>chooseDue(due==='orders'?null:'orders')}>Late purchase orders · {procurement?.overdueOrders??'Unavailable'}</button>
    <button type="button" onClick={()=>select('Balance checks')}>Balance checks</button>
    <button type="button" onClick={()=>select('Branches & stock')}>Branches & stock</button>
   </div>
   {due&&<OverdueList key={due+revision} kind={due} close={()=>chooseDue(null)} customers={()=>select('Customer Khata')}/>}
   <small>Book net assets at period end (UTC) · {amount(valid?sheet.totalEquity:null)} PKR. Figures are provisional.</small>
  </>}
  {panel==='Balance checks'&&<>
   <h3>Ledger and operating records</h3>
   <small>Difference = ledger less register and outstanding client invoices. Pending activity or separate opening items can explain differences. Check source records before entering any payment.</small>
   {!!checks.length&&<div className={s.scroll}><table><thead><tr><th>Balance</th><th>Ledger</th><th>Register</th><th>Client invoices</th>{sample&&<th>Test portion of ledger</th>}<th>Difference</th><th>Comparison</th></tr></thead>
    <tbody>{checks.map(c=><tr key={c.name}><th>{c.name}</th><td>{amount(c.ledger)}</td><td>{amount(c.register)}</td><td>{amount(c.opening??'0')}</td>{sample&&<td>{amount(c.sample)}</td>}
     <td className={c.gap===null||Number(c.gap)!==0?s.flag:undefined}>{amount(c.gap)}</td><td>{c.gap==null?'Register unavailable':Number(c.gap)===0?'Equal totals':explained.includes(c)?'Equals test opening':'Review difference'}</td></tr>)}</tbody></table></div>}
   {sample&&<OpeningDetails key={snapshot?.generatedAt} checks={checks}/>}
   <div className={s.tools}><button type="button" onClick={()=>select('Cash & bank')}>Cash by location →</button></div>
  </>}
  {panel==='Cash & bank'&&<>
   <div className={s.head}><h3>Cash by location</h3><div className={s.tools}>
    <button type="button" onClick={()=>select('Expenses')}>Expenses & cash counts</button>
    <a href="/admin/payment-reconciliation">Payment reconciliation ↗</a>
   </div></div>
   {snapshot&&snapshot.locations.length>0&&<BankCheck key={snapshot.generatedAt} sites={snapshot.locations}/>}
   <div className={s.grid}>
    <Metric label="Cash on the books" value={cash?.available?cash.cash:null} detail="Retail and petty cash" href={statements}/>
    <Metric label="Bank on the books" value={cash?.available?cash.bank:null} detail="Settlement accounts" href="/admin/accounting-integration"/>
    <Metric label="Funded petty cash" value={checks[2]?.register} detail="Before commitments" href="/admin/expenses"/>
   </div>
   {!!checks[2]&&Number(checks[2].gap)!==0&&<p className={s.warn}>Petty cash difference · PKR {amount(checks[2].gap)}. Verify the cash count and source before funding.</p>}
   <small>Retail cash is the posted amount. Funded petty cash is the operating register before pending commitments. Verify actual counts separately.</small>
   {!!snapshot?.locations.length&&<div className={s.scroll}><table><thead><tr><th>Location</th><th>Retail cash</th><th>Bank</th><th>Petty cash</th><th>Funded petty cash</th></tr></thead>
    <tbody>{snapshot.locations.map(l=><tr key={l.site}><th>{l.site}</th><td>{amount(l.drawer)}</td><td>{amount(l.bank)}</td><td>{amount(l.petty)}</td><td>{amount(l.funded)}</td></tr>)}</tbody></table></div>}
   <div className={s.tools}><a href={statements}>Trial balance</a><a href="/admin/retail-finance">Branch registers</a><button type="button" onClick={()=>select('Expenses')}>Manage petty cash</button></div>
  </>}
  {panel==='Branches & stock'&&<>
   <h3>Branch gross sales · {period.from} – {period.through} PKT</h3>
   {!sales.length&&<p>{retail?'No branch rows.':'Branch figures unavailable.'}</p>}
   {sales.map(r=><div key={r.locationId} className={s.bar}><span>{r.name} · {r.transactions} sales</span>
    <meter aria-label={r.code} min={0} max={largest} value={Number(r.gross)}/><strong>{amount(r.gross)}</strong></div>)}
   <div className={s.tools}><button type="button" onClick={branches}>Sales trends →</button><a href="/admin/business-intelligence">Branch profitability ↗</a></div>
   <h3>Current inventory</h3>
   <div className={s.grid}>
    <Metric label="Stock value" value={valuation?.enabled&&Number(valuation.unreconciledRows)===0?valuation.recordedValue:null} detail="Reconciled weighted average" href={stock}/>
    <Metric label="Slow stock estimate" value={aging&&Number(aging.unknownCostRows)===0?aging.estimatedCost:null} detail="Branch candidates · 90 days" href="/admin/business-intelligence"/>
   </div>
  </>}
  <small role="status">{snapshot?'Balance comparison · '+time(snapshot.generatedAt)+' PKT':problem?'Comparison offline':'Loading balance comparison…'}</small>
 </div>;
}

function OpeningDetails({checks}:{checks:Check[]}){
 const [items,show]=useState<Row[]>([]);
 const [loading,wait]=useState(false);
 const [error,fail]=useState('');
 async function inspect(){
  wait(true);fail('');show([]);
  try{
   const r=await fetch('/api/v1/enterprise-configuration/runtime-settings/test-opening-ledger',{
    method:'POST',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'LOAD'})});
   if(!r.ok)throw Error();
   const x=await r.json();
   if(!x?.posted||!Array.isArray(x.register)||x.register.length!==2)throw Error();
   const entries=['ACCOUNTS_RECEIVABLE','ACCOUNTS_PAYABLE'].map((role,i)=>{
    const item=x.register.find((v:Row)=>v.role===role);
    if(!item||!ok(item.outstanding)||!ok(item.amount)||!ok(item.paid)||!ok(checks[i]?.sample)||
       Number(item.outstanding)!==Number(checks[i].sample))throw Error();
    return item;
   });
   show(entries);
  }catch{fail('The test register could not be matched to this snapshot. Refresh or review Financial Cutover.');}
  finally{wait(false);}
 }
 return <div className={s.explain}>
  <b>Opening items already in the ledger</b>
  <span>Customer and supplier test invoices are tracked separately. Avoid entering them again as sales or purchases.</span>
  {Number(checks[2]?.sample)>0&&<span>Opening petty cash is a book entry. Confirm the physical cash and funding history before spending or adding funds.</span>}
  <div className={s.tools}><button type="button" disabled={loading} onClick={()=>void inspect()}>{loading?'Checking…':'View test invoices'}</button>
   <a href="/admin/financial-cutover">Financial Cutover ↗</a></div>
  {error&&<p role="alert">{error}</p>}
  {items.length>0&&<div className={s.scroll}><table><thead><tr><th>Party</th><th>Invoice</th><th>Original</th><th>Paid</th><th>Open PKR</th></tr></thead>
   <tbody>{items.map(r=><tr key={r.role}><th>{r.party}</th><td>{r.reference}</td><td>{amount(r.amount)}</td><td>{amount(r.paid)}</td><td>{amount(r.outstanding)}</td></tr>)}</tbody>
  </table></div>}
 </div>;
}

function cents(raw:string){
 if(!/^-?\d{1,12}(\.\d{1,2}0*)?$/.test(raw))return NaN;
 const [units,fraction='']=raw.replace('-','').split('.');
 return (raw.startsWith('-')?-1:1)*Number(units+fraction.padEnd(2,'0').slice(0,2));
}

export function BankCheck({sites}:{sites:Site[]}){
 const [site,choose]=useState('');
 const [actual,enter]=useState('');
 const row=sites.find(x=>x.site===site);
 const balance=cents(row?.bank??'');
 const delta=cents(actual.trim())-balance;
 return <section className={s.money}>
  <h3>Compare a bank balance</h3>
  <small>Use a statement for the same location and time as the posted balance. If several shops share a bank account, compare only the matching portion. This check is temporary and makes no entries.</small>
  <fieldset>
   <label>Location<select value={site} onChange={e=>{choose(e.target.value);enter('')}}>
    <option value="">Choose location</option>
    {sites.map(x=><option key={x.site} value={x.site}>{x.site}</option>)}
   </select></label>
   <label>Statement balance (PKR)<input disabled={!row} inputMode="decimal" placeholder="0.00" value={actual} onChange={e=>enter(e.target.value)}/></label>
  </fieldset>
  {row&&<div role="status">Posted PKR {amount(row.bank)} · {!Number.isFinite(balance)?'Balance unavailable':!actual?'Enter the statement balance':!Number.isFinite(delta)?'Use a plain number with up to two decimal places':delta===0?'Amounts match':'Statement is PKR '+amount(Math.abs(delta)/100)+(delta>0?' higher':' lower')+'. Review deposits, pending payments and timing before making changes.'}</div>}
 </section>;
}
