'use client';
import {useState} from 'react';

const money=(v:unknown)=>Number(v).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
const grid={display:'grid',gap:10,gridTemplateColumns:'repeat(auto-fit,minmax(210px,1fr))'};
const field={display:'block',width:'100%',padding:9,borderRadius:6,border:'1px solid #b0c3ce'};
const button={background:'#087665',color:'white',padding:'10px 14px',borderRadius:7,border:0};
type Row=Record<string,any>;
async function call(action:string,body:Row={}){
 const res=await fetch('/api/v1/enterprise-configuration/runtime-settings/test-opening-ledger',{
  method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',cache:'no-store',
  body:JSON.stringify({...body,action})});
 const data=await res.json().catch(()=>null);
 if(!res.ok||!data)throw Error(data?.message||'Could not verify the result. Reload the register.');
 return data;
}
export default function OpeningLedger({onSaved}:{onSaved:()=>void}){
 const [state,load]=useState<Row|null>(null),[preview,show]=useState<Row|null>(null);
 const [customerId,buyer]=useState(''),[supplierId,vendor]=useState(''),[csv,file]=useState('');
 const [reference,choose]=useState(''),[amount,change]=useState(''),[bankReference,bank]=useState('');
 const [busy,wait]=useState(false),[notice,tell]=useState(''),[error,fail]=useState('');
 const [password,enter]=useState(''),[reason,explain]=useState(''),[confirmation,type]=useState('');
 const [reviewed,review]=useState(false),[backup,verify]=useState(false);
 const posted=state?.posted,phrase=posted?'RECORD TEST SETTLEMENT':'POST TEST OPENING';
 const item=state?.register?.find((x:Row)=>x.reference===reference);
 function reset(){show(null);enter('');type('');review(false);verify(false);explain('');choose('');change('');bank('')}
 async function run(action:string){
  const write=action==='POST'||action==='SETTLE';
  if(busy||write&&!window.confirm(posted?'Record PKR '+amount+' against '+reference+'? No funds will be transferred.':'Post three opening journals across all locations in the connected database?'))return;
  wait(true);fail('');tell('');
  try{
   if(action==='PREVIEW'){
    reset();show(await call(action,{csv,customerId,supplierId}));return;
   }
   if(write){
    const body={key:posted?state?.key:preview?.key,reviewed,backup,confirmation,ownerPassword:password,ownerReason:reason,ownerConfirmation:'AUTHORIZE AS OWNER'};
    reset();
    await call(action,posted?{...body,reference,amount,bankReference}:{...body,csv,customerId,supplierId});
    tell(posted?'Bank settlement recorded.':'Three opening journals posted. Inventory quantities are unchanged.');
   }
   reset();load(await call('LOAD'));if(write)onSaved();
  }catch(e){fail((e instanceof Error?e.message:'Request failed.')+(write?' Reload the register before retrying.':''));if(write){load(null);onSaved()}}
  finally{wait(false)}
 }
 return <details style={{padding:16,background:'white',border:'1px solid #cfdee4',borderRadius:10,marginBottom:16}}>
  <summary style={{fontWeight:700,cursor:'pointer'}}>Test opening balances · all locations</summary>
  <p>This one-time worksheet affects the connected database. Cash and bank entries are ledger balances only. The opening items below are separate from trading invoices, POS floats and petty cash funding.</p>
  <button type="button" disabled={busy} onClick={()=>run('LOAD')}>Load opening register</button>
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert" style={{color:'#991b1b'}}>{error}</p>}
  <fieldset disabled={busy} style={{border:0,minWidth:0,padding:0}}>
  {state&&!posted&&<>
   <p>Select the original TEST-Walkify-opening-unposted.csv and the two parties represented by the test references.</p>
   <div style={grid}>
    <label>Test worksheet<input style={field} type="file" accept=".csv" onChange={async e=>{
     reset();file('');const f=e.target.files?.[0];if(!f)return;
     if(f.size>=10000){fail('Use the original test file.');return}
     try{file(await f.text())}catch{fail('File could not be read.')}
    }}/></label>
    <label>Customer · TEST-CUSTOMER-INV01<select style={field} value={customerId} onChange={e=>{reset();buyer(e.target.value)}}>
     <option value="">Choose customer</option>{state.buyers.map((b:Row)=><option key={b.id} value={b.id}>{b.code} · {b.businessName}</option>)}</select></label>
    <label>Supplier · TEST-SUPPLIER-INV01<select style={field} value={supplierId} onChange={e=>{reset();vendor(e.target.value)}}>
     <option value="">Choose supplier</option>{state.suppliers.map((b:Row)=><option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}</select></label>
   </div>
   <button type="button" disabled={!csv||!customerId||!supplierId} onClick={()=>run('PREVIEW')}>Preview opening journals</button>
  </>}
  {(preview||posted)&&<details open={!posted}>
   <summary>{posted?'Posted':'Proposed'} journals · {(preview||state)?.cutover} · PKR</summary>
   {(preview||state)?.entries.map((e:Row)=><div key={e.location} style={{overflowX:'auto'}}>
    <h4>{e.location}</h4><table style={{width:'100%',textAlign:'left'}}><thead><tr><th>Account</th><th>Role</th><th>Debit</th><th>Credit</th></tr></thead>
    <tbody>{e.lines.map((l:Row)=><tr key={l.role}><td>{l.account}</td><td>{l.role}</td><td>{money(l.debit)}</td><td>{money(l.credit)}</td></tr>)}</tbody></table>
   </div>)}
   <p>Debits and credits each total PKR 3,500,000. The PKR 2,000,000 offset clears against inventory already posted. Equity is split by location net assets.</p>
  </details>}
  {(preview?.items||state?.register||[]).map((x:Row)=><div key={x.reference}>
   <p><strong>{x.party}</strong> · {x.reference} · PKR {money(x.amount)} {posted&&<> · Remaining {money(x.outstanding)}</>}</p>
   {x.history?.map((line:string)=><p key={line}>{line}</p>)}
   {posted&&Number(x.outstanding)>0&&<button type="button" onClick={()=>{reset();choose(x.reference)}}>{x.role==='ACCOUNTS_RECEIVABLE'?'Record bank collection':'Record supplier bank payment'}</button>}
  </div>)}
  {item&&<><p>Record an already verified test bank transaction for {reference}. This does not transfer funds. Bank account {item.bank}.</p>
   <div style={grid}><label>PKR amount<input style={field} value={amount} onChange={e=>change(e.target.value)}/></label>
   <label>Unique bank reference<input style={field} value={bankReference} onChange={e=>bank(e.target.value)}/></label></div></>}
  {(preview||item)&&<>
   {!posted&&<p><label><input type="checkbox" checked={backup} onChange={e=>verify(e.target.checked)}/> I verified a recoverable backup and paused activity.</label></p>}
   <p><label><input type="checkbox" checked={reviewed} onChange={e=>review(e.target.checked)}/> I checked the parties, references, accounts and amounts against the test evidence.</label></p>
   <div style={grid}>
    <label>Reason (10–500 characters)<input style={field} maxLength={500} value={reason} onChange={e=>explain(e.target.value)}/></label>
    <label>Type {phrase}<input style={field} autoComplete="off" value={confirmation} onChange={e=>type(e.target.value)}/></label>
    <label>Owner password<input type="password" style={field} value={password} autoComplete="current-password" onChange={e=>enter(e.target.value)}/></label>
   </div>
   <button style={button} type="button" disabled={!reviewed||(!posted&&!backup)||reason.trim().length<10||confirmation!==phrase||!password||!!posted&&(!amount||!bankReference)}
    onClick={()=>run(posted?'SETTLE':'POST')}>{posted?'Record verified settlement':'Authorize and post three test journals'}</button>
  </>}
  </fieldset>
 </details>
}

export function OpeningPartyBalance({role}:{role:'ACCOUNTS_RECEIVABLE'|'ACCOUNTS_PAYABLE'}){
 const [summary,show]=useState('');
 const [busy,wait]=useState(false);
 async function lookup(){
  wait(true);
  try{
   const data=await call('LOAD');
   const row=data.register?.find((i:Row)=>i.role===role);
   show(row?row.party+' · '+row.reference+' · Outstanding PKR '+money(row.outstanding)+' (separate from trading invoices)':'No test opening item recorded.');
  }catch(e){show(e instanceof Error?e.message:'Could not read opening balances.')}
  finally{wait(false)}
 }
 return <div style={{marginBottom:12}}>
  <button type="button" disabled={busy} onClick={lookup}>{busy?'Loading…':'Check test opening balance'}</button>
  {summary&&<p role="status">{summary} · <a href="/admin/financial-cutover">Opening register</a></p>}
 </div>
}
