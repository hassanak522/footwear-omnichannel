'use client';
import {useState} from 'react';
import {clientHeader,header,money,verify,type Snapshot} from './setupModel';
import s from './financial-setup.module.css';

type Party={code:string;name:string};
export type Parties={customers:Party[];suppliers:Party[]};
export const names:Record<string,string>={
 RETAIL_CASH:'Shop drawer cash',PETTY_CASH:'Petty cash',RETAIL_SETTLEMENT_BANK:'Bank balance',
 ACCOUNTS_RECEIVABLE:'Customers owe us',ACCOUNTS_PAYABLE:'We owe suppliers',STOCK:'Stock on hand',
 OPENING_EQUITY:'Opening equity from records',OTHER_LIABILITY:'Other amounts owed',
 FIXED_ASSET:'Equipment and other fixed assets',LOAN_PAYABLE:'Loans owed'
};
type Props={data:Snapshot;csv:string;setCsv:(v:string)=>void;skus:string[];
 summary?:ReturnType<typeof verify>;day:string;date:(d:string)=>void;parties:Parties|null;
 onDownload:()=>void;mode:string;setMode:(m:string)=>void;locked:boolean};
function validDate(day:string){
 const date=new Date(day+'T00:00:00Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day;
}
export default function ClientOpening({data,csv,setCsv,skus,summary,day,date,parties,mode,setMode,locked,onDownload}:Props){
 const [site,choose]=useState(''),[query,find]=useState(''),[qty,units]=useState(''),[cost,price]=useState('');
 const [error,fail]=useState(''),[filter,search]=useState('');
 const sites=data.sites,term=query.trim().toLowerCase();
 const matches=term?skus.filter(k=>k.toLowerCase().includes(term)):[];
 const raw=csv.split(/\r?\n/);
 const rows=raw.map((line,i)=>({line,i})).filter(r=>r.i&&r.line.trim()&&r.line.toLowerCase().includes(filter.toLowerCase().trim()));
 const problems:string[]=[];
 if(!validDate(day))problems.push('Choose the date represented by these opening balances.');
 if(locked)problems.push('Save or refresh the configuration before final review.');
 if(data.counts.journals||data.counts.receipts||data.counts.purchaseOrders||sites.some(l=>Number(l.units)!==0))
  problems.push('This ERP already has activity. Check for overlap before using opening figures. Never load the same balances twice.');
 const seen=new Set<string>();
 const buyers=new Map(parties?.customers.map(p=>[p.code,p.name]));
 const vendors=new Map(parties?.suppliers.map(p=>[p.code,p.name]));
 for(const i of summary?.invoices??[]){
  const key=JSON.stringify([i.role,i.party.toUpperCase(),i.ref.toUpperCase()]);
  if(seen.has(key))problems.push(i.ref+' appears at multiple locations for this party. Check for duplication.');
  seen.add(key);
  if(day&&i.issued>day)problems.push(i.ref+' was issued after the opening date.');
  if(!(i.role==='ACCOUNTS_RECEIVABLE'?buyers:vendors).has(i.party))problems.push(i.ref+' · '+i.party+' could not be matched to an eligible party.');
 }
 if(summary?.count&&!summary.balanced)problems.push('Resolve worksheet errors and check the difference against your original records.');
 function save(){
  const file=new Blob([JSON.stringify({format:'walkify-client-1',day,mode,csv})],{type:'application/json'});
  const url=URL.createObjectURL(file),a=document.createElement('a');
  a.href=url;a.download='Walkify-client-'+day+'-draft.json';a.click();onDownload();setTimeout(()=>URL.revokeObjectURL(url),30000);
 }
 async function restore(file:File){
  try{
   fail('');
   if(file.size>5000000)throw Error('Draft too large.');
   const draft=JSON.parse(await file.text());
   if(draft?.format!=='walkify-client-1'||typeof draft.csv!=='string'||typeof draft.day!=='string'||!validDate(draft.day)||
     !['Existing business','New business'].includes(draft.mode))throw Error('Select a Walkify client draft.');
   verify(draft.csv,sites,skus,true);
   if(window.confirm('Open the '+draft.day+' draft and replace the current worksheet? Save any unsaved work first.')){
    setCsv(draft.csv);date(draft.day);setMode(draft.mode);search('');
   }
  }catch(e){fail(e instanceof Error?e.message:'Cannot open file.')}
 }
 function bulk(){
  try{
   fail('');
   const base=csv.trim()||clientHeader;
   if(!sites.some(l=>l.code===site)||!matches.length||matches.length>5000)throw Error('Choose one location and narrow the SKU search to 1–5,000 matches.');
   if(!/^\d{1,10}(\.\d{1,2})?$/.test(cost)||!/^[1-9]\d{0,5}$/.test(qty)||!Number(cost))throw Error('Enter whole units and a positive cost per unit.');
   if([site,...matches].some(v=>/[,"\r\n]/.test(v)))throw Error('Use quoted CSV for special codes.');
   const suffix=base.split(/\r?\n/)[0]===header?',,':',,,,,';
   const next=[base,...matches.map(k=>[site,'STOCK',k,qty,cost].join(',')+suffix)].join('\r\n');
   const checked=verify(next,sites,skus,true);
   if(checked.errors.length)throw Error(checked.errors[0]);
   if(checked.count>5000)throw Error('Use at most 5,000 lines.');
   if(!window.confirm('Add all '+matches.length+' matching SKUs to '+site+' at '+qty+' units each and PKR '+cost+' per unit?'))return;
   setCsv(next);find('');units('');price('');search('');
  }catch(e){fail(e instanceof Error?e.message:'Check the values.')}
 }
 return <>
  <h3>Prepare client balances</h3>
  <p>Use records from one date. Save your private draft to resume later. This step makes no stock, invoice or journal entries.</p>
  <div className={s.group}>
   <label>Opening date<input type="date" value={day} onChange={e=>date(e.target.value)}/></label>
   <label>Resume saved draft<input type="file" accept=".json" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void restore(file)}}/></label>
   <button type="button" disabled={!csv||!validDate(day)||!summary} onClick={save}>Save dated draft</button>
  </div>
  <p>{parties?buyers.size+' active customers · '+vendors.size+' eligible suppliers':'Party lists unavailable or loading. Refresh checks with owner access before entering invoices.'} Use the unpaid portion of each invoice.</p>
  <details><summary>Add several stock sizes or colours together</summary>
   <p>Use this only when every match has the same quantity and purchase cost. For varied counts use the CSV import below.</p>
   <div className={s.group}>
    <label>Location<select value={site} onChange={e=>choose(e.target.value)}><option value="">Choose location</option>{sites.map(l=><option value={l.code} key={l.id}>{l.name} · {l.code}</option>)}</select></label>
    <label>Part of SKU<input value={query} onChange={e=>find(e.target.value)}/></label>
    <label>Units per SKU<input inputMode="numeric" value={qty} onChange={e=>units(e.target.value)}/></label>
    <label>Cost per unit (PKR)<input inputMode="decimal" value={cost} onChange={e=>price(e.target.value)}/></label>
   </div>
   <div className={s.scroll}>{matches.slice(0,5000).map(k=><div key={k}>{k}</div>)}</div>
   <button type="button" disabled={!matches.length||matches.length>5000||!site} onClick={bulk}>Add all {matches.length} matches to worksheet</button>
  </details>
  {error&&<p role="alert">{error}</p>}
  {summary&&<>
   <h3>Balance each location · PKR</h3>
   <div className={s.scroll}><table><thead><tr><th>Location</th><th>Debit</th><th>Credit</th><th>Check</th></tr></thead>
    <tbody>{summary.locations.map(({code,dr,cr,difference})=><tr key={code}>
     <td>{code}</td><td>{money(dr)}</td><td>{money(cr)}</td>
     <td>{!dr&&!cr?'No valid rows':difference===0?'Equal totals':
      <strong style={{color:'#982828'}}>{difference>0?'Debits':'Credits'} higher by {money(Math.abs(difference))}</strong>}</td>
    </tr>)}</tbody></table></div>
   <p>Only valid rows are counted. Verify each location’s equity against the records before preview.</p>
   <details><summary>See cash, invoices and stock by location</summary>
   <div className={s.scroll}><table><thead><tr><th>Location</th>{Object.entries(names).slice(0,6).map(([r,t])=><th key={r}>{t}</th>)}</tr></thead>
    <tbody>{sites.map(l=><tr key={l.id}><th>{l.code}</th>{Object.keys(names).slice(0,6).map(r=>{
     const v=summary.totals.get(l.code+' / '+r);return <td key={r}>{v===undefined?'—':money(v)}</td>
    })}</tr>)}</tbody></table></div>
   <p>Only valid lines appear here. A dash means no valid entry. Check missing items and confirm opening equity independently.</p>
   </details>
   <details><summary>Find or remove a row</summary>
    <div className={s.group}><label>Search by invoice, SKU or location<input value={filter} onChange={e=>search(e.target.value)}/></label></div>
    <div className={s.scroll}>{rows.slice(0,100).map(r=><div key={r.i}><button type="button" onClick={()=>{
     if(window.confirm('Remove worksheet row '+(r.i+1)+'?'))setCsv(raw.filter((_,i)=>i!==r.i).join('\r\n'));
    }}>Remove row {r.i+1}</button>{r.line}</div>)}</div>
    {rows.length>100&&<p>Showing the first 100 of {rows.length}. Narrow your search.</p>}
   </details>
  </>}
  {problems.length>0&&<div role="alert">{problems.slice(0,6).map((x,i)=><p key={i}>{x}</p>)}
   {problems.length>6&&<details><summary>Show {problems.length-6} more checks</summary>
    <div className={s.scroll}>{problems.slice(6).map((x,i)=><p key={i}>{x}</p>)}</div></details>}</div>}
 </>;
}
