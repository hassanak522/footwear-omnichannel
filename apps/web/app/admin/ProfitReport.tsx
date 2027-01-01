'use client';
import {useState} from 'react';
import s from './simple-finance.module.css';

type Row=Record<string,any>;
type Period={from:string;through:string};
type Props={period:Period;today:string;apply:(p:Period)=>void;loading:boolean;error:string;
 finance:Row|null;preset:(days:number)=>void;month:()=>void};
const lines=[
 ['revenue','Revenue'],['salesReturns','Less returns'],['netRevenue','Net revenue'],
 ['cogs','Less cost of goods sold'],['grossProfit','Gross profit'],
 ['operatingExpenses','Less operating expenses'],['operatingProfit','Operating profit'],
 ['otherIncome','Plus other income'],['otherExpenses','Less other expenses'],
 ['profitBeforeTax','Profit before tax'],['incomeTax','Less income tax'],['netProfit','Net profit']
];
const balances=[['assets','Assets'],['liabilities','Liabilities'],['recordedEquity','Recorded equity'],
 ['accumulatedProfit','Accumulated result'],['totalEquity','Total equity']];
const valid=(v:unknown)=>typeof v==='string'&&/^-?\d+(\.\d+)?$/.test(v)&&Number.isFinite(Number(v))||typeof v==='number'&&Number.isFinite(v);
const fmt=(v:unknown)=>valid(v)?Number(v).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2}):'Unavailable';
function margin(p:Row,k:string){
 return Number(p.netRevenue)>0&&valid(p[k])?(Number(p[k])/Number(p.netRevenue)*100).toFixed(2)+'%':'—';
}
const complete=(p:Row)=>lines.every(([k])=>valid(p?.[k]));
const next=(date:string)=>new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
function download(rows:string[][],name:string){
 const encode=(v:string)=>'"'+(/^[\s]*[=+@-]/.test(v)&&!valid(v)?"'":'')+v.replace(/"/g,'""')+'"';
 const csv=rows.map(row=>row.map(encode).join(',')).join('\r\n');
 const url=URL.createObjectURL(new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'}));
 const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),30000);
}

export default function ProfitReport({period,today,apply,loading,error,finance:f,preset,month}:Props){
 const [id,pick]=useState('');
 const range=period.from+' – '+period.through;
 const sheet=f?.balanceSheet;
 const matches=f?.scope==='ENTERPRISE'&&f.period?.from===period.from&&f.period?.untilExclusive===next(period.through);
 const usable=matches&&valid(sheet?.equationDifference)&&Number(sheet.equationDifference)===0&&complete(f?.profitAndLoss);
 const locations:Row[]=Array.isArray(f?.locationResults)?f.locationResults:[];
 const rows=locations.filter(r=>complete(r.profitAndLoss)).sort((a,b)=>Number(b.profitAndLoss.netProfit)-Number(a.profitAndLoss.netProfit));
 const chosen=rows.find(r=>r.locationId===id);
 const p=id?chosen?.profitAndLoss:f?.profitAndLoss;
 const checks:string[]=matches&&Array.isArray(f?.closingReadiness?.blockers)?f.closingReadiness.blockers:[];
 const scope=chosen?chosen.locationName+' · '+chosen.locationCode:'All locations';
 function exportReport(){
  if(!usable||!p||loading)return;
  const out=[['Provisional posted results','UTC start','UTC through','Currency'],[scope,period.from,period.through,'PKR'],
   ...lines.map(([k,title])=>[title,String(p[k])]),['Gross margin',margin(p,'grossProfit')],['Net margin',margin(p,'netProfit')]];
  if(!id){
   out.push([],['Closing position','PKR'],...balances.map(([k,t])=>[t,valid(sheet[k])?String(sheet[k]):'Unavailable']),
    [],['Location','Code','Net revenue','Gross profit','Net profit','Net margin'],
    ...rows.map(r=>[r.locationName,r.locationCode,...['netRevenue','grossProfit','netProfit'].map(k=>String(r.profitAndLoss[k])),margin(r.profitAndLoss,'netProfit')]));
   if(rows.length!==locations.length)out.push(['Some location breakdowns unavailable']);
  }
  out.push([],['Company review items'],...checks.map(c=>[c]));
  download(out,'Walkify-'+(id||'company')+'-'+period.from+'-'+period.through+'.csv');
 }
 return <>
  <div className={s.head}><h3>Profit & loss · PKR</h3><a href="/admin/financial-statements">Full statements ↗</a></div>
  <div className={s.tools}>
   <button type="button" onClick={()=>preset(1)}>Today</button>
   <button type="button" onClick={()=>preset(7)}>7 days</button>
   <button type="button" onClick={month}>This month</button>
   <button type="button" onClick={()=>preset(30)}>30 days</button>
   <button type="button" onClick={()=>preset(90)}>90 days</button>
  </div>
  <form key={range} className={s.tools} onSubmit={e=>{e.preventDefault();const d=new FormData(e.currentTarget);apply({from:String(d.get('from')),through:String(d.get('through'))})}}>
   <label>From <input required type="date" name="from" max={today} defaultValue={period.from}/></label>
   <label>Through <input required type="date" name="through" max={today} defaultValue={period.through}/></label>
   <button type="submit" disabled={loading}>Apply dates</button>
  </form>
  {error&&<p role="alert" className={s.warn}>{error}</p>}
  <small>Applied period · {range} UTC · Provisional results from posted journals. Sales screens use Pakistan time. Pending entries can change profit.</small>
  {checks.length>0&&<details className={s.warn}><summary>Company review items · {checks.length}</summary>
   <ul>{checks.map((c,i)=><li key={i}>{c.toLowerCase().replace(/_/g,' ')}</li>)}</ul></details>}
  {loading?<p role="status">Loading posted results…</p>:!usable?<p role="alert">Profit is unavailable for this period. Review the full statements and account classifications.</p>:<>
   <div className={s.head}>
    <label>Show results for <select value={id} onChange={e=>pick(e.target.value)}>
     <option value="">All locations</option>
     {id&&!chosen&&<option value={id} disabled>Unavailable for these dates</option>}
     {rows.map(r=><option key={r.locationId} value={r.locationId}>{r.locationName} · {r.locationCode}</option>)}
    </select></label>
    <button type="button" disabled={!p} onClick={exportReport}>Download CSV</button>
   </div>
   {!p?<p>Choose another location or all locations.</p>:<>
    <div className={s.grid}>{['netRevenue','grossProfit','netProfit'].map(k=>
     <div key={k} className={s.tile}><span>{k==='netRevenue'?'Net revenue':k==='grossProfit'?'Gross profit':Number(p[k])<0?'Net loss':'Net profit'}</span>
      <strong>{fmt(p[k])}</strong><small>{k==='netRevenue'?scope:'Margin '+margin(p,k)}</small></div>)}</div>
    <div className={s.scroll}><table><thead><tr><th>{scope}</th><th>PKR</th></tr></thead>
     <tbody>{lines.map(([k,t])=><tr key={k}><th>{t}</th><td>{['netRevenue','grossProfit','operatingProfit','profitBeforeTax','netProfit'].includes(k)?<b>{fmt(p[k])}</b>:fmt(p[k])}</td></tr>)}</tbody></table></div>
    <small>Margins use net revenue. A dash means net revenue was zero or negative. Costs stay at the location where they were posted.</small>
   </>}
   {!id&&<>
    <h3>Profit by location</h3>
    {rows.length!==locations.length&&<p className={s.warn}>Some location results are unavailable. The breakdown may be incomplete.</p>}
    {!rows.length?<p>No location breakdown available.</p>:<div className={s.scroll}><table><thead><tr>
     <th>Location</th><th>Net revenue</th><th>Gross profit</th><th>Net profit</th><th>Net margin</th></tr></thead>
     <tbody>{rows.map(r=><tr key={r.locationId}><th><button type="button" onClick={()=>pick(r.locationId)}>{r.locationName} · {r.locationCode}</button></th>
      <td>{fmt(r.profitAndLoss.netRevenue)}</td><td>{fmt(r.profitAndLoss.grossProfit)}</td><td>{fmt(r.profitAndLoss.netProfit)}</td><td>{margin(r.profitAndLoss,'netProfit')}</td></tr>)}</tbody></table></div>}
    <h3>Company position · {period.through} UTC</h3>
    <div className={s.grid}>{balances.map(([k,t])=><div className={s.tile} key={k}><span>{t}</span><strong>{fmt(sheet[k])}</strong></div>)}</div>
   </>}
  </>}
 </>;
}
