'use client';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;
type Mode='OFF'|'DRAFTS'|'ROUTINE_POSTING';
type Props={locationId:string;from:string;until:string;loaded:Row|null;onRefresh:()=>Promise<void>};

async function request(path:string,body?:Row){
 const r=await fetch('/api/v1/expenses/accounting/automation/'+path,{
  credentials:'same-origin',cache:'no-store',method:body?'POST':'GET',
  headers:body?{'Content-Type':'application/json'}:undefined,
  body:body?JSON.stringify(body):undefined
 });
 const data=await r.json().catch(()=>null);
 if(!r.ok)throw new Error(Array.isArray(data?.message)?data.message.join('; '):data?.message??('Request failed: '+r.status));
 return data;
}

export default function AccountingAutomation({locationId,from,until,loaded,onRefresh}:Props){
 const [status,setStatus]=useState<Row|null>(null);
 const [mode,setMode]=useState<Mode>('OFF');
 const [expanded,setExpanded]=useState(false);
 const [limit,setLimit]=useState('100000');
 const [password,setPassword]=useState('');
 const [reason,setReason]=useState('');
 const [editing,setEditing]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [results,setResults]=useState<Row[]>([]);

 async function refresh(initialize=false){
  try{
   const next=await request('status');
   setStatus(next);
   if(initialize){setMode(next.mode);setLimit(String(next.maxPkr));setExpanded(Boolean(next.expandedInventory));}
   setError('');
  }catch(e){setError(e instanceof Error?e.message:'Could not read automation status');}
 }
 useEffect(()=>{void refresh(true);},[]);

 async function save(){
  if(!status||!password||reason.trim().length<10)return;
  if(!window.confirm(mode==='ROUTINE_POSTING'?
   'Authorize future eligible routine journals selected in this policy automatically within this limit? Sensitive or historical events still require independent review.':
   'Confirm this accounting automation policy change?'))return;
  setBusy(true);setError('');setNotice('');
  try{
   await request('configure',{mode,expandedInventory:expanded,maxPkr:Number(limit),expectedVersion:status.version,
    ownerConfirmation:'AUTHORIZE AS OWNER',ownerPassword:password,ownerReason:reason.trim()});
   setNotice('Policy authorized. Background preparation follows the active accounting cutover.');
   setEditing(false);setReason('');await refresh(true);
  }catch(e){setError(e instanceof Error?e.message:'Configuration failed');}
  finally{setPassword('');setBusy(false);}
 }
 async function recover(){
  if(!locationId||!from||!until)return;
  setBusy(true);setError('');setNotice('');setResults([]);
  try{
   const result=await request('recover',{locationId,from,until});
   setResults(result.results??[]);
   setNotice(result.processed?'Processed '+result.processed+' eligible records. Existing reviews were preserved; inspect any exceptions.':'No additional eligible unprepared events in this period. Inspect the event register for blocked or rejected evidence.');
   await refresh();await onRefresh();
  }catch(e){setError(e instanceof Error?e.message:'Recovery failed');}
  finally{setBusy(false);}
 }
 const opening=(loaded?.rows??[]).filter((r:Row)=>r.eventType==='INVENTORY_OPENING');
 const prepared=opening.filter((r:Row)=>r.postingStatus==='PENDING_REVIEW').length;
 const posted=opening.filter((r:Row)=>r.postingStatus==='POSTED').length;

 return <section style={{background:'#fff',border:'1px solid #cbd5e1',borderRadius:12,padding:20,marginBottom:18}}>
  <div style={{display:'flex',justifyContent:'space-between',gap:12,flexWrap:'wrap',alignItems:'center'}}>
   <div><h2 style={{margin:'0 0 6px'}}>Accounting automation</h2>
    <strong>{status?status.pauseReason?'Paused — reauthorization required':status.mode==='OFF'?'Off':status.mode==='DRAFTS'?'Automatic drafts':'Automatic drafts and controlled routine posting':'Loading policy…'}</strong></div>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
    <button type="button" disabled={busy} onClick={()=>void refresh()}>Refresh status</button>
    {status?.canConfigure&&<button type="button" disabled={busy} onClick={()=>{setEditing(!editing);setPassword('');setReason('');setMode(status.mode);setLimit(String(status.maxPkr));setExpanded(Boolean(status.expandedInventory));}}>{editing?'Cancel':'Configure automation'}</button>}
   </div>
  </div>
  <p>Eligible economic events are checked every 30 seconds while the API is running. Drafts use the existing account mappings; sensitive transactions, historical evidence and blocked journals remain in review.</p>
  <p><a href="/admin/system-configuration">Account mappings and activation</a>{' · '}<a href="/admin/financial-cutover">Opening balances and cutover</a>{' · '}<a href="/admin/financial-statements">Posted financial statements</a></p>
  {status?.backlog?<div style={{display:'flex',gap:16,flexWrap:'wrap',fontSize:14}}>
   <span><strong>{status.backlog.unposted}</strong> unposted event records since cutover</span>
   <span><strong>{status.backlog.noReview}</strong> without a review record</span>
   <span><strong>{status.backlog.otherReadiness}</strong> other evidence/readiness states</span>
   <span>Oldest: {status.backlog.oldest?new Date(status.backlog.oldest).toLocaleString('en-PK',{timeZone:'Asia/Karachi'}):'None'}</span>
  </div>:<p>Accounting backlog summary unavailable until cutover evidence can be loaded.</p>}
  {status?.expandedInventory&&<p>Expanded routine inventory policy enabled.</p>}
  {status?.pauseReason&&<p role="alert" style={{color:'#92400e'}}>{status.pauseReason}</p>}
  {editing&&status?.canConfigure&&<div style={{padding:16,background:'#f8fafc',borderRadius:8,display:'grid',gap:10}}>
   <label>Execution policy <select value={mode} disabled={busy} onChange={e=>setMode(e.target.value as Mode)}>
    <option value="OFF">Off</option><option value="DRAFTS">Prepare drafts automatically</option><option value="ROUTINE_POSTING">Prepare drafts and auto-post approved routine events</option>
   </select></label>
   <label>Maximum automatic journal amount (PKR) <input type="number" min={1} max={1000000} step={1} value={limit} onChange={e=>setLimit(e.target.value)} disabled={busy}/></label>
   <small>Future simple retail/wholesale revenue and COGS are eligible for automatic posting. Optional inventory and supplier receipt/invoice journals must match exact two-line account patterns. Sales involving exchange credits, the authorizing owner’s own transactions, missing classifications, payments, returns, opening valuations, adjustments and payroll are excluded from auto-posting. Payroll stays in its dedicated controlled workflow.</small>
   {mode==='ROUTINE_POSTING'&&<label><input type="checkbox" checked={expanded} disabled={busy} onChange={e=>setExpanded(e.target.checked)}/> Also authorize eligible inventory dispatch/receipt and simple procurement receipt/invoice journals</label>}
   <label>Authorization reason <textarea value={reason} maxLength={500} onChange={e=>setReason(e.target.value)} disabled={busy}/></label>
   <label>Owner password <input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} disabled={busy}/></label>
   <button type="button" disabled={busy||!password||reason.trim().length<10||!Number.isInteger(Number(limit))||Number(limit)<1||Number(limit)>1000000} onClick={()=>void save()}>Authorize policy</button>
  </div>}
  {error&&<p role="alert" style={{color:'#991b1b'}}>{error}</p>}
  {notice&&<p role="status" style={{color:'#166534'}}>{notice}</p>}
  {loaded&&<div style={{borderTop:'1px solid #e2e8f0',paddingTop:12,marginTop:14}}>
   <h3>Opening accounting and recovery</h3>
   <p>Selected period: {opening.length} loaded opening events · {prepared} awaiting independent review · {posted} posted · {opening.length-prepared-posted} not prepared.</p>
   {opening.length>0&&<details><summary>Opening event breakdown</summary>
    <ul>{opening.map((r:Row,i:number)=><li key={i}>{r.reference||r.sourceId} · PKR {String(r.amount??'—')} · {r.postingStatus} · {r.readinessStatus}</li>)}</ul>
    <p>Open Financial Cutover to reconcile and explicitly authorize pending opening journals as the sole owner. Independent approval remains available where applicable.</p>
   </details>}
   <button type="button" disabled={busy||!status||status.mode==='OFF'||Boolean(status.pauseReason)||!locationId} onClick={()=>void recover()}>{busy?'Processing…':'Prepare missing reviews for selected period'}</button>
   <p style={{fontSize:13,color:'#475569'}}>Processes up to six eligible events per request. The background worker continues preparing eligible post-cutover drafts across month boundaries; prior-month events are never auto-posted. This action never posts opening balances or duplicates/reopens existing reviews.</p>
   {results.length>0&&<ul>{results.map((r,i)=><li key={i}>{r.eventType} · {r.reference||r.sourceId} · {r.status}{r.message?' — '+r.message:''}</li>)}</ul>}
  </div>}
  <details style={{marginTop:14}}><summary>Recent automation results and exceptions</summary>
   {status?.history?.length?<div style={{overflowX:'auto'}}><table style={{width:'100%',textAlign:'left',fontSize:13}}>
    <thead><tr><th>Date</th><th>Event</th><th>Reference</th><th>Outcome</th></tr></thead>
    <tbody>{status.history.map((h:Row,i:number)=><tr key={i}><td>{new Date(h.createdAt).toLocaleString()}</td><td>{h.after?.eventType}</td><td>{h.after?.reference||h.after?.sourceId}</td><td>{h.action.replace('ACCOUNTING_AUTOMATION_','')} — {h.after?.message}</td></tr>)}</tbody>
   </table></div>:<p>No recorded attempts yet.</p>}
  </details>
 </section>;
}
