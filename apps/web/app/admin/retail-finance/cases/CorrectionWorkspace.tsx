'use client';

import {useEffect,useRef,useState} from 'react';

type Row=Record<string,any>;
const endpoint='/api/v1/pos-financial-corrections';
const label=(v:unknown)=>String(v??'Not available').replaceAll('_',' ');
const field:React.CSSProperties={display:'block',padding:8,width:'100%',border:'1px solid #cbd5e1',borderRadius:6};
const grid:React.CSSProperties={display:'grid',gap:12,gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))'};
async function call(path:string,body?:Row){
 const response=await fetch(endpoint+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',
  headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
 const data=await response.json().catch(()=>null);
 if(!response.ok)throw new Error([Array.isArray(data?.message)?data.message.join('; '):data?.message??('HTTP '+response.status),
  ...(data?.blockers??[])].join(' · '));
 return data;
}

export default function CorrectionWorkspace(){
 const [open,setOpen]=useState(false);
 const [locations,setLocations]=useState<Row[]>([]);
 const [location,setLocation]=useState('');
 const [records,setRecords]=useState<Row[]>([]);
 const [eligible,setEligible]=useState<Row[]>([]);
 const [selected,setSelected]=useState('');
 const [investigation,setInvestigation]=useState('');
 const [detail,setDetail]=useState<Row|null>(null);
 const [completion,setCompletion]=useState<Row|null>(null);
 const [economic,setEconomic]=useState<Row|null>(null);
 const [action,setAction]=useState('');
 const [reference,setReference]=useState('');
 const [note,setNote]=useState('');
 const [debit,setDebit]=useState('');
 const [credit,setCredit]=useState('');
 const [time,setTime]=useState('');
 const [reviewed,setReviewed]=useState(false);
 const [counterReference,setCounterReference]=useState('');
 const [inventoryReference,setInventoryReference]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const pending=useRef<{key:string;id:string}|null>(null);
 const generation=useRef(0);
 const mutex=useRef(false);
 useEffect(()=>{
  if(!open)return;
  let alive=true;
  call('/locations').then(rows=>{if(alive)setLocations(rows);}).catch(e=>{if(alive)setError(String(e.message??e));});
  return()=>{alive=false;};
 },[open]);
 async function load(branch:string,id:string){
  const current=++generation.current;
  setBusy(true);setError('');setDetail(null);setCompletion(null);setEconomic(null);
  try{
   const query='?locationId='+encodeURIComponent(branch);
   const [r,e]=await Promise.all([call(query),call('/eligible'+query)]);
   if(current!==generation.current)return;
   setRecords(r.rows??[]);setEligible(e.rows??[]);
   if(r.truncated||e.truncated)setNotice('The register displays up to 200 recent records per category.');
   if(id){
    const [d,c,x]=await Promise.all([call('/'+id),call('/'+id+'/completion'),call('/'+id+'/economic-event')]);
    if(current!==generation.current)return;
    setDetail(d);setCompletion(c);setEconomic(x);
   }
  }catch(e){if(current===generation.current)setError(e instanceof Error?e.message:String(e));}
  finally{if(current===generation.current)setBusy(false);}
 }
 function resetForm(){setAction('');setReference('');setNote('');setReviewed(false);setDebit('');setCredit('');setTime('');setCounterReference('');setInventoryReference('');}
 function chooseBranch(next:string){
  generation.current++;setLocation(next);setRecords([]);setEligible([]);setSelected('');setInvestigation('');
  setDetail(null);setCompletion(null);setEconomic(null);resetForm();setNotice('');setError('');
  if(next)void load(next,'');else setBusy(false);
 }
 function chooseRecord(id:string){setSelected(id);resetForm();setNotice('');void load(location,id);}
 const actions:{id:string;name:string}[]=[];
 if(detail?.canReview)actions.push({id:'approve',name:'Approve correction'},{id:'reject',name:'Reject correction'});
 if(completion?.canRecordExecution)actions.push({id:'execution',name:'Record verified execution'});
 if(economic?.canRecordEconomicEvent)actions.push({id:'economic-event',name:'Record economic event'});
 if(completion?.canPostAccounting&&economic?.economicEventRecorded)actions.push({id:'post-accounting',name:'Post correction accounting'});
 if(completion?.canAuthorizeClosure)actions.push({id:'authorize-closure',name:'Authorize closure'});
 const exchange=!!completion?.exchangeAttemptId;
 if(completion?.canReleaseFinancialHold)actions.push({id:'release',name:exchange?'Reconcile paired exchange and release hold':'Release settled refund hold'});
 const validActions=[...(investigation?[{id:'register',name:'Register correction'}]:[]),...actions];
 const needsRef=['register','execution','economic-event','release'].includes(action);
 const minNote=['economic-event','authorize-closure','release'].includes(action)?20:10;
 const needsAccount=action==='execution';
 const valid=validActions.some(a=>a.id===action)&&note.trim().length>=minNote&&
  (!needsRef||reference.trim().length>=5)&&(!needsAccount||(debit.trim().length>=2&&credit.trim().length>=2&&debit!==credit))&&
  (action!=='economic-event'||!!time)&&(action!=='release'||(reviewed&&(!exchange||(!!time&&counterReference.trim().length>=5&&inventoryReference.trim().length>=5))));
 async function submit(){
  if(!valid||busy||mutex.current)return;
  if(!window.confirm('Submit this financial evidence or decision? No payment or refund will be executed.'))return;
  mutex.current=true;setBusy(true);setError('');setNotice('');
  try{
   const key=[location,selected,investigation,action,reference,note,debit,credit,time,reviewed,counterReference,inventoryReference].join('|');
   if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
   const id=pending.current.id;
   const base={id,note:note.trim()};
   let path='/'+selected+'/'+action;
   let body:Row=base;
   if(action==='register'){path='';body={id,investigationId:investigation,evidenceReference:reference.trim(),reason:note.trim()};}
   else if(action==='approve'||action==='reject'){path='/'+selected+'/review';body={decision:action==='approve'?'APPROVED':'REJECTED',note:note.trim()};}
   else if(action==='execution'){body={id,executionType:detail?.correctionType==='UNRESOLVED_EXCHANGE_REVERSAL'?'VERIFIED_CORRECTIVE_REVERSAL':'VERIFIED_HISTORICAL_PAYMENT',
    evidenceReference:reference.trim(),evidenceNote:note.trim(),debitAccountCode:debit.trim(),creditAccountCode:credit.trim()};}
   else if(action==='economic-event'){body={id,economicEventAt:new Date(time).toISOString(),evidenceReference:reference.trim(),evidenceNote:note.trim()};}
   else if(action==='release'){body={...base,evidenceReference:reference.trim(),reviewed:true,...(exchange?{counterEventAt:new Date(time).toISOString(),counterEvidenceReference:counterReference.trim(),inventoryEvidenceReference:inventoryReference.trim()}: {})};}
   await call(path,body);
   pending.current=null;setNotice('Decision recorded. Current evidence refreshed.');resetForm();
   const target=action==='register'?id:selected;
   if(action==='register'){setSelected(id);setInvestigation('');}
   await load(location,target);
  }catch(e){setError((e instanceof Error?e.message:String(e))+' — Refresh the record before changing a failed request.');}
  finally{mutex.current=false;setBusy(false);}
 }
 return <section style={{marginTop:20,padding:18,border:'1px solid #dce4eb',borderRadius:10,background:'#fff'}}>
  <details open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
   <summary style={{cursor:'pointer',fontWeight:700,fontSize:18}}>POS financial correction lifecycle</summary>
   {open&&<>
    <p>Review abandoned payment attempts, record historical evidence, post current-period corrections and authorize closure. Fully settled refunds and documented, fully offset same-shift single-tender exchanges may be released. No payment is executed.</p>
    <div style={grid}>
     <label>Location<select style={field} value={location} disabled={busy} onChange={e=>chooseBranch(e.target.value)}><option value="">Select branch</option>{locations.map(l=><option key={l.id} value={l.id}>{l.code} — {l.name}{l.active?'':' (inactive)'}</option>)}</select></label>
     <label>Correction<select style={field} value={selected} disabled={!location||busy} onChange={e=>chooseRecord(e.target.value)}><option value="">Select correction</option>{records.map(r=><option key={r.id} value={r.id}>{label(r.correctionType)} · PKR {r.amount} · {r.financialHoldReleased?'Released':r.status} · {r.id.slice(0,8)}</option>)}</select></label>
     <label>Eligible investigation<select style={field} value={investigation} disabled={!location||busy} onChange={e=>{setInvestigation(e.target.value);resetForm();}}><option value="">Select to register</option>{eligible.map(r=><option key={r.investigationId} value={r.investigationId}>{label(r.correctionType)} · PKR {r.amount} · {r.investigationId.slice(0,8)}</option>)}</select></label>
    </div>
    <p><button disabled={!location||busy} onClick={()=>void load(location,selected)}>Refresh evidence</button></p>
    {detail&&completion&&<>
     <h3>{label(completion.completionState)} — PKR {completion.amount}</h3>
     <p>Correction: {detail.id} · Investigation: {detail.investigationId}</p>
     <p>Original evidence: {detail.evidenceReference} · {detail.reason}</p>
     <div style={grid}><div>Execution: {completion.executionRecorded?'Recorded':'Pending'}</div><div>Economic event: {economic?.economicEventRecorded?'Recorded':'Pending'}</div><div>Journal: {completion.accountingPosted?'Posted':'Pending'}</div><div>Closure: {completion.financialClosureAuthorized?'Authorized':'Pending'}</div><div>Financial hold: {completion.financialHoldReleased?'Released':'Not released'}</div></div>
     {economic?.economicEventRecorded&&<p>Evidence {economic.evidenceReference} · {label(economic.direction)}: PKR {economic.amount}; cash {economic.cashAmount}, card {economic.cardAmount}, other {economic.otherAmount}. Occurred {economic.economicEventAt}.</p>}
     {completion.journalId&&<p>Journal {completion.journalId}</p>}
     {completion.releaseId&&<p>Release {completion.releaseId} · {completion.releasedAt} · {completion.releaseNote}</p>}
     {completion.exchangeDisposition&&<p>Paired journal {completion.exchangeDisposition.counterJournalId} · Tender evidence {completion.exchangeDisposition.counterEvidenceReference} · Inventory evidence {completion.exchangeDisposition.inventoryEvidenceReference} · Event {completion.exchangeDisposition.counterEventAt}</p>}
     {completion.blockers?.length>0&&<ul>{completion.blockers.map((b:string)=><li key={b}>{label(b)}</li>)}</ul>}
     {completion.financialClosureAuthorized&&!completion.financialHoldReleased&&!completion.releaseActorEligible&&<p>Independent final owner actor required.</p>}
    </>}
    {validActions.length>0&&<div style={{marginTop:14,borderTop:'1px solid #dce4eb',paddingTop:12}}>
     <label>Action<select style={field} disabled={busy} value={action} onChange={e=>{setAction(e.target.value);setReviewed(false);}}><option value="">Choose available action</option>{validActions.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
     {action&&<>
      {needsRef&&<label>Distinct documentary evidence reference<input style={field} value={reference} maxLength={200} disabled={busy} onChange={e=>setReference(e.target.value)}/></label>}
      {needsAccount&&<div style={grid}><label>Approved debit account<input style={field} value={debit} maxLength={32} disabled={busy} onChange={e=>setDebit(e.target.value)}/></label><label>Approved credit account<input style={field} value={credit} maxLength={32} disabled={busy} onChange={e=>setCredit(e.target.value)}/></label></div>}
      {action==='economic-event'&&<label>Actual payment date and time (local time converted to UTC)<input type="datetime-local" style={field} value={time} disabled={busy} onChange={e=>setTime(e.target.value)}/></label>}
      <label>Evidence / decision note<textarea style={field} disabled={busy} value={note} maxLength={1000} onChange={e=>setNote(e.target.value)} /></label>
      {action==='release'&&exchange&&<>
       <p>Only use this when collection and full reimbursement have both actually occurred in the original shift, on the same single tender, no merchandise was exchanged, and the matching counter-event has not been separately posted. The exact inverse accounting journal is created atomically on release.</p>
       <label>{detail?.correctionType==='CONTRADICTORY_EXCHANGE_COLLECTION'?'Actual full reimbursement':'Actual original full collection'} date and time<input type="datetime-local" style={field} value={time} disabled={busy} onChange={e=>setTime(e.target.value)}/></label>
       <label>Independent counter-event tender document reference<input style={field} value={counterReference} maxLength={200} disabled={busy} onChange={e=>setCounterReference(e.target.value)}/></label>
       <label>Merchandise / stock and drawer reconciliation evidence reference<input style={field} value={inventoryReference} maxLength={200} disabled={busy} onChange={e=>setInventoryReference(e.target.value)}/></label>
      </>}
      {action==='release'&&<label><input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.target.checked)}/> {exchange?'I independently verified the full same-tender collection and reimbursement, no merchandise exchange, no separate counter-event or drawer posting, and no remaining customer liability. I authorize only the matched journal, not a payment.':'I independently reviewed the cash or external tender settlement documents and confirmed that the original refund is fully settled. No further payment is authorized.'}</label>}
      <p><button disabled={!valid||busy} onClick={()=>void submit()}>{busy?'Processing…':'Submit decision'}</button></p>
     </>}
    </div>}
    {busy&&<p role="status">Checking current evidence…</p>}
    {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}
    {notice&&<p role="status">{notice}</p>}
   </>}
  </details>
 </section>;
}
