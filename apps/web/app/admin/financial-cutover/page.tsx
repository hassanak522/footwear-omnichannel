'use client';

import {evidenceFormat,schedule,type Schedule} from './testDocuments';
import OpeningLedger from './OpeningLedger';
import {useEffect,useState} from 'react';

type Row=Record<string,any>;
async function api(path:string,body?:Row){
 const r=await fetch('/api/v1/expenses/'+path,{credentials:'same-origin',cache:'no-store',method:body?'POST':'GET',
  headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
 const result=await r.json().catch(()=>null);
 if(!r.ok)throw new Error(Array.isArray(result?.message)?result.message.join('; '):result?.message??('Request failed: '+r.status));
 return result;
}
const box:React.CSSProperties={background:'#fff',border:'1px solid #e2e8f0',borderRadius:10,padding:20,marginBottom:18};
const grid:React.CSSProperties={display:'grid',gap:12,gridTemplateColumns:'repeat(auto-fit,minmax(215px,1fr))'};
const field:React.CSSProperties={display:'block',width:'100%',padding:8,border:'1px solid #cbd5e1',borderRadius:6,background:'#fff'};
const money=(n:unknown)=>n===null||n===undefined?'Unavailable':Number(n).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
const eligible=(r:Row)=>r.status==='PENDING'&&r.evidenceState==='EVIDENCE_PRESENT'&&typeof r.valuationReference==='string'&&r.valuationReference.trim().length>=3&&r.valuationReference.length<=200;
function amountString(n:unknown){return Number(n).toFixed(2);}
const formats=['CASH_COUNT','BANK_STATEMENT','SETTLEMENT_STATEMENT','RECEIVABLE_REGISTER','PAYABLE_REGISTER','LIABILITY_REGISTER','OTHER_DOCUMENT'];

export default function FinancialCutover(){
 const [locations,setLocations]=useState<Row[]>([]);
 const [actorId,setActorId]=useState('');
 const [locationId,setLocationId]=useState('');
 const [data,setData]=useState<Row|null>(null);
 const [refresh,setRefresh]=useState(0);
 const [selected,setSelected]=useState<string[]>([]);
 const [reference,setReference]=useState('');
 const [reason,setReason]=useState('');
 const [password,setPassword]=useState('');
 const [confirmed,setConfirmed]=useState(false);
 const [docRole,setDocRole]=useState('');
 const [docRef,setDocRef]=useState('');
 const [docType,setDocType]=useState(formats[0]);
 const [docAmount,setDocAmount]=useState('');
 const [docNote,setDocNote]=useState('');
 const [docPassword,setDocPassword]=useState('');
 const [docReason,setDocReason]=useState('');
 const [results,setResults]=useState<Row[]>([]);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [busy,setBusy]=useState(false);
 useEffect(()=>{
  let active=true;
  api('session').then(s=>{if(active){setLocations(s.locations??[]);setActorId(s.actorId??'');
   setLocationId(s.locations?.find((l:Row)=>l.type==='WAREHOUSE')?.id??s.locations?.[0]?.id??'');}})
   .catch(e=>{if(active)setError(e.message);});
  return()=>{active=false;};
 },[]);
 useEffect(()=>{
  let active=true;
  setData(null);setSelected([]);setConfirmed(false);setPassword('');setDocRole('');setDocPassword('');
  if(locationId)api('accounting/financial-readiness/'+locationId).then(r=>{if(active)setData(r);})
   .catch(e=>{if(active)setError(e.message);});
  return()=>{active=false;};
 },[locationId,refresh]);
 const opening:Row[]=data?.opening??[];
 const pending=opening.filter(r=>eligible(r)&&r.reviewCutoverAt&&new Date(r.reviewCutoverAt).toISOString()===data?.cutover);
 const chosen=pending.filter(r=>selected.includes(r.reviewId));
 const total=chosen.reduce((sum,r)=>sum+Math.round(Number(r.amount)*100),0)/100;
 const account:Row|undefined=(data?.accounts??[]).find((a:Row)=>a.role===docRole);
 const doc=account?.document;
 const sameActor=doc?.preparedById===actorId;
 async function run(fn:()=>Promise<void>){
  setBusy(true);setError('');setNotice('');
  try{await fn();setRefresh(n=>n+1);}
  catch(e){setError(e instanceof Error?e.message:String(e));}
  finally{setBusy(false);setPassword('');setDocPassword('');}
 }
 async function postOpening(){
  if(!data?.canOwnerAuthorize||!confirmed||!chosen.length||chosen.length>6)return;
  if(!window.confirm('Post '+chosen.length+' selected opening journals for PKR '+money(total)+'? Confirm the actual opening documents and reconciliation evidence have been checked by you.'))return;
  await run(async()=>{
   const r=await api('accounting/opening/owner-authorize',{locationId,cutover:data.cutover,
    ownerConfirmation:'AUTHORIZE AS OWNER',ownerPassword:password,ownerReason:reason.trim(),
    confirmation:'POST SELECTED OPENING JOURNALS',openingBalanceReconciled:true,reconciliationReference:reference.trim(),
    expectedTotal:total.toFixed(2),items:chosen.map(r=>({reviewId:r.reviewId,sourceId:r.sourceId,amount:amountString(r.amount),valuationReference:r.valuationReference}))});
   setResults(r.results??[]);setNotice(r.posted+' of '+r.selected+' opening journals posted. Any blocked rows require reconciliation; no duplicates were created.');
   setReference('');setReason('');
  });
 }
 async function prepareDocument(){
  if(!account?.code)return;
  await run(async()=>{
   await api('accounting/reconciliation/evidence',{requestId:crypto.randomUUID(),locationId,accountRole:docRole,
    evidenceType:docType,evidenceReference:docRef.trim(),operationalBalance:docAmount.trim(),note:docNote.trim()});
   setDocRef('');setDocAmount('');setDocNote('');setNotice('Document recorded for review. Operational balances are not automatically certified.');
  });
 }
 async function reviewDocument(){
  if(!doc||doc.documentReviewStatus!=='PENDING'||(sameActor&&!data?.canOwnerAuthorize))return;
  if(!window.confirm('Record a documentary review of the matched balance? This is not an automatic operational-source certification.'))return;
  await run(async()=>{
   await api('accounting/reconciliation/evidence/'+doc.id+'/review',{decision:'REVIEWED',documentReference:docRef.trim(),note:docNote.trim(),
    ...(sameActor?{ownerConfirmation:'AUTHORIZE AS OWNER',ownerPassword:docPassword,ownerReason:docReason.trim()}:{})});
   setDocRef('');setDocNote('');setDocReason('');setNotice('Document review recorded.');
  });
 }
 function selectLocation(id:string){setLocationId(id);setError('');setNotice('');setResults([]);setReference('');setReason('');setDocRef('');setDocAmount('');setDocNote('');setDocReason('');}
 return <main data-wf-u2-page="admin/financial-cutover" style={{padding:24,color:'#0f172a',background:'#f8fafc',minHeight:'100vh'}}>
  <h1 data-wf-u2-title="true">Financial completion and cutover</h1>
  <p><a href="/admin/accounting-integration">Accounting automation and missing drafts</a>{' · '}<a href="/admin/financial-statements">Statements and historical matching</a>{' · '}<a href="/admin/system-configuration">Configuration</a></p>
  {data?.canOwnerAuthorize&&<OpeningLedger onSaved={()=>setRefresh(x=>x+1)}/>}
  <section data-wf-u2-panel="true" style={box}>
   <label>Location <select disabled={busy} value={locationId} onChange={e=>selectLocation(e.target.value)}>{locations.map(l=><option key={l.id} value={l.id}>{l.code} — {l.name}</option>)}</select></label>{' '}
   <button disabled={busy||!locationId} onClick={()=>{setError('');setRefresh(n=>n+1);}}>Refresh</button>
   {error&&<p role="alert" style={{color:'#991b1b'}}>{error}</p>}
   {notice&&<p role="status" style={{color:'#166534'}}>{notice}</p>}
   {data?<><p>Approved cutover: {new Date(data.cutover).toLocaleString()} · Inventory costing: {data.inventory?.enabled?'Active':'Not active'} · Posting: Enabled</p>
   <div style={grid}>{[
    ['Posted opening value (PKR)',money(data.openingPostedTotal)+' / '+money(data.openingTotal)],
    ['Matched documentary roles',data.documentReviewedRoles+' / '+data.accounts.length],
    ['Unresolved historical events',data.summary?.unresolvedHistoricalEvents??'Unavailable'],
    ['Unposted prospective events',data.summary?.unpostedProspectiveEvents??'Unavailable'],
    ['Posted journal integrity exceptions',data.ledger?.integrityExceptions??'Unavailable']
   ].map(([label,value])=><div key={label} style={{background:'#f8fafc',padding:12,borderRadius:8}}><small>{label}</small><h3 style={{margin:'6px 0'}}>{value}</h3></div>)}</div></>:<p>{locationId?(error?'Readiness unavailable':'Loading readiness…'):'Select an active location.'}</p>}
  </section>
  {data&&<>
   <section data-wf-u2-panel="true" style={box}>
    <h2>Opening inventory journals</h2>
    {!opening.length?<p>No opening valuation events at this location.</p>:<>
     <p>{opening.filter(r=>r.status==='POSTED').length} posted · {pending.length} eligible pending · {opening.filter(r=>r.status==='NOT_PREPARED').length} not prepared.</p>
     {pending.length>0&&data.canOwnerAuthorize&&<button disabled={busy} onClick={()=>{setSelected(pending.slice(0,6).map(r=>r.reviewId));setConfirmed(false);}}>Select up to six pending reviews</button>}
     <div style={{overflowX:'auto'}}><table style={{width:'100%',textAlign:'left',fontSize:14}}>
      <thead><tr><th>Select</th><th>SKU</th><th>Units</th><th>Value PKR</th><th>Valuation evidence</th><th>Status</th></tr></thead>
      <tbody>{opening.map(r=><tr key={r.sourceId}><td>{pending.some(p=>p.reviewId===r.reviewId)&&data.canOwnerAuthorize&&<input type="checkbox" checked={selected.includes(r.reviewId)} disabled={busy||(!selected.includes(r.reviewId)&&selected.length>=6)} onChange={e=>{setSelected(old=>e.target.checked?[...old,r.reviewId]:old.filter(id=>id!==r.reviewId));setConfirmed(false);}}/>}</td><td>{r.sku}</td><td>{r.quantity}</td><td>{money(r.amount)}</td><td>{r.valuationReference??'Missing'}</td><td>{r.status}{r.directOwnerId?' · Owner authorized':''}{r.journalId&&<details><summary>Journal</summary>{r.journalId}</details>}</td></tr>)}</tbody>
     </table></div>
     {opening.some(r=>r.status==='NOT_PREPARED')&&<p><a href="/admin/accounting-integration">Prepare missing opening reviews through accounting automation</a>.</p>}
     {data.canOwnerAuthorize&&pending.length>0&&<div style={{marginTop:16}}>
      <strong>Selected: {chosen.length} · PKR {money(total)}</strong>
      <div style={grid}>
       <label>Opening reconciliation document reference<input style={field} maxLength={200} value={reference} disabled={busy} onChange={e=>setReference(e.target.value)}/></label>
       <label>Owner authorization reason<textarea style={field} maxLength={500} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
       <label>Owner password<input style={field} type="password" autoComplete="current-password" value={password} disabled={busy} onChange={e=>setPassword(e.target.value)}/></label>
      </div>
      <p><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I have verified the displayed opening quantities, valuation references, accounts and total against the actual opening reconciliation records.</label></p>
      <button disabled={busy||!chosen.length||!confirmed||reference.trim().length<3||reason.trim().length<10||!password} onClick={()=>void postOpening()}>Authorize and post selected opening journals</button>
     </div>}
    </>}
    {results.length>0&&<ul>{results.map(r=><li key={r.sourceId}>{r.status} — {r.journalId??r.sourceId}{r.message?' — '+r.message:''}</li>)}</ul>}
   </section>
   <section data-wf-u2-panel="true" style={box}>
    <h2>Opening balance documentation</h2>
    {data.canOwnerAuthorize&&actorId&&<TestReview actor={actorId} refresh={()=>setRefresh(n=>n+1)}/>}
    <p>Enter the actual documented operational balance for each mapped account as of the approved cutover. A reviewed match is documentary evidence, not automatic source certification.</p>
    <div style={{overflowX:'auto'}}><table style={{width:'100%',textAlign:'left',fontSize:14}}>
     <thead><tr><th>Account role</th><th>Account code</th><th>Ledger PKR</th><th>Document status</th><th>Action</th></tr></thead>
     <tbody>{(data.accounts??[]).map((a:Row)=><tr key={a.role}><td>{a.role.replaceAll('_',' ')}</td><td>{a.code??'Missing'}</td><td>{money(a.ledgerBalance)}</td><td>{a.status.replaceAll('_',' ')}</td><td><button disabled={busy||!a.code} onClick={()=>{setDocRole(a.role);setDocType(evidenceFormat(a.role));setDocRef('');setDocAmount('');setDocNote('');setDocReason('');setDocPassword('');}}>Open</button></td></tr>)}</tbody>
    </table></div>
    {account&&<div style={{marginTop:16}}>
     <h3>{account.role.replaceAll('_',' ')} — {account.code}</h3>
     {doc&&<p>Latest evidence: {doc.evidenceReference} · Reported PKR {money(doc.operationalBalance)} · Difference PKR {money(doc.difference)} · {doc.documentReviewStatus}</p>}
     <div style={grid}>
      <label>Evidence reference<input style={field} maxLength={200} value={docRef} disabled={busy} onChange={e=>setDocRef(e.target.value)}/></label>
      <label>Evidence type<select style={field} value={docType} disabled={busy} onChange={e=>setDocType(e.target.value)}>{formats.map(f=><option key={f}>{f}</option>)}</select></label>
      <label>Documented balance PKR<input style={field} inputMode="decimal" value={docAmount} disabled={busy} onChange={e=>setDocAmount(e.target.value)}/></label>
      <label>Evidence and review note<textarea style={field} maxLength={1000} value={docNote} disabled={busy} onChange={e=>setDocNote(e.target.value)}/></label>
     </div>
     <p><button disabled={busy||docRef.trim().length<3||docNote.trim().length<20||! /^-?\d{1,12}(\.\d{1,2})?$/.test(docAmount.trim())} onClick={()=>void prepareDocument()}>Record supporting document</button></p>
     {doc?.documentReviewStatus==='PENDING'&&Number(doc.difference)===0&&(!sameActor||data.canOwnerAuthorize)&&<>
      {sameActor&&<div style={grid}><label>Owner reason<input style={field} maxLength={500} value={docReason} disabled={busy} onChange={e=>setDocReason(e.target.value)}/></label>
       <label>Owner password<input style={field} type="password" autoComplete="current-password" value={docPassword} disabled={busy} onChange={e=>setDocPassword(e.target.value)}/></label></div>}
      <button disabled={busy||docRef.trim().length<3||docNote.trim().length<20||(sameActor&&(!docPassword||docReason.trim().length<10))} onClick={()=>void reviewDocument()}>Review matched document</button>
     </>}
    </div>}
   </section>
   <section data-wf-u2-panel="true" style={box}>
    <h2>Remaining controlled releases</h2>
    <p><a href="/admin/system-configuration?section=release">Open consolidated financial release readiness and authorization</a></p>
    <ul><li>Operational source certification and automatic closure: not enabled.</li>
     <li>General financial completion execution: {data.financialCompletionEnabled?'Enabled':'Disabled'}; exact historical matching is separately scoped.</li>
     <li>Payroll execution: {data.payroll?.financialExecutionAuthorized?'Some operations authorized':'Not authorized or unavailable'}. <a href="/admin/payroll-financial-operations/release-controls">Payroll release controls</a>.</li>
     <li>POS correction configuration: {(data.posCorrectionFlags??[]).filter((f:Row)=>f.enabled).length} of {(data.posCorrectionFlags??[]).length} flags enabled. Existing correction authorization remains in force.</li></ul>
    <a href="/admin/financial-reconciliation">Full documentary register</a>
   </section>
  </>}
 </main>;
}

async function loadSchedule(actor:string){
 const result=await fetch('/api/v1/enterprise-configuration/runtime-settings/test-opening-ledger',{
  method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({action:'LOAD'})});
 const snapshot=await result.json();
 if(!result.ok||!snapshot?.posted||snapshot.cutover!=='2026-12-31T14:31:46.253Z'||
    snapshot.entries?.map((e:Row)=>e.location).sort().join('|')!=='BR-01-BATA-MALIR|BR-01-SERVIS-MALIR|WH-GR-R50')
  throw Error('Only the posted December Walkify test opening is supported.');
 const rows:Schedule=[];
 for(const entry of snapshot.entries){
  const data=await api('accounting/financial-readiness/'+entry.locationId);
  rows.push(...await schedule(entry,data,actor,snapshot.cutover));
 }
 if(rows.length!==33||rows.filter(r=>r.amount!==0).length!==6)throw Error('Unexpected test register.');
 return rows.sort((a,b)=>a.ref.localeCompare(b.ref));
}

function TestReview({actor,refresh}:{actor:string;refresh:()=>void}){
 const [rows,show]=useState<Schedule>([]);
 const [busy,wait]=useState(false),[confirmed,check]=useState(false);
 const [reason,explain]=useState(''),[password,enter]=useState(''),[message,tell]=useState('');
 const blocked=rows.some(r=>!['New','Pending','Reviewed'].includes(r.state));
 const stage=rows.some(r=>r.state==='New')?'New':'Pending';
 const targets=rows.filter(r=>r.state===stage);
 const review=stage==='Pending';
 async function run(write:boolean){
  if(busy||write&&(!confirmed||blocked||!targets.length||review&&(!password||reason.trim().length<10)))return;
  if(write&&!window.confirm((review?'Authorize review of ':'Record ')+targets.length+' test documents across the three sites? Each successful action is saved separately.'))return;
  wait(true);tell('Checking the test register and all three locations…');check(false);enter('');
  let done=0;
  try{
   const current=await loadSchedule(actor);
   show(current);
   if(!write){tell('Preview loaded. No changes made.');return;}
   if(JSON.stringify(current)!==JSON.stringify(rows))throw Error('The preview changed.');
   for(const r of targets){
    tell((review?'Reviewing ':'Recording ')+r.site+' / '+r.role+' ('+(done+1)+' of '+targets.length+')');
    const path='accounting/reconciliation/evidence';
    const note='Walkify rehearsal only. '+r.source+' / '+r.site+' / '+r.role+'. Owner confirmed the test schedule. No operational source certification.';
    const response=review?await api(path+'/'+r.id+'/review',{decision:'REVIEWED',documentReference:r.ref,note,
     ownerConfirmation:'AUTHORIZE AS OWNER',ownerReason:reason.trim(),ownerPassword:password}):
     await api(path,{requestId:r.id,locationId:r.locationId,accountRole:r.role,evidenceType:'OTHER_DOCUMENT',
      evidenceReference:r.ref,operationalBalance:String(r.amount),note});
    if(review?response?.evidenceId!==r.id||response?.documentReviewStatus!=='REVIEWED':
       response?.id!==r.id||response?.documentReviewStatus!=='PENDING')throw Error('Unexpected response.');
    done++;
   }
   const saved=await loadSchedule(actor);
   show(saved);
   if(targets.some(t=>!saved.some(s=>s.id===t.id&&s.state===(review?'Reviewed':'Pending'))))throw Error('Check saved statuses.');
   tell(review?'Reviews saved. Close and refresh readiness.':'Documents saved. Check the pending rows before authorizing review.');
  }catch(e){
   show([]);tell((e instanceof Error?e.message:'Request failed.')+' Confirmed actions this run: '+done+'. Preview again to check saved progress.');
  }finally{wait(false);}
 }
 return <div style={{marginBottom:12}}>
  <button type="button" onClick={e=>{
   const dialog=e.currentTarget.nextElementSibling as HTMLDialogElement;
   show([]);tell('');check(false);explain('');enter('');dialog.showModal();
  }}>Review test documents · all locations</button>
  <dialog aria-label="Opening test documentation" style={{...box,width:'min(1100px,95vw)',maxHeight:'88vh',margin:'auto',overflow:'auto'}}
   onCancel={e=>{if(busy)e.preventDefault();}} onClose={()=>{enter('');refresh();}}>
   <button style={{float:'right'}} disabled={busy} onClick={e=>e.currentTarget.closest('dialog')?.close()}>Close</button>
   <h3>December test opening · 3 locations</h3>
   <p>Compare the posted test schedule with the cutover ledger. Missing worksheet roles are proposed zeros. This records test evidence only. No posting or financial release.</p>
   <button disabled={busy} onClick={()=>void run(false)}>Preview 33 roles</button>
   <p role="status">{message}</p>
   {!!rows.length&&<>
    <div style={{maxHeight:'38vh',overflow:'auto'}}><table style={{width:'100%',textAlign:'left',fontSize:13}}>
     <thead style={{position:'sticky',top:0,background:'#edf6f5'}}><tr>{['Site','Role','Account','Test reference','Test PKR','Ledger PKR','Status'].map(h=><th key={h}>{h}</th>)}</tr></thead>
     <tbody>{rows.map(r=><tr key={r.id}><td>{r.site}</td><td>{r.role.replaceAll('_',' ')}</td><td>{r.code}</td><td>{r.source}</td><td>{money(r.amount)}</td><td>{money(r.ledger)}</td><td>{r.state}</td></tr>)}</tbody>
    </table></div>
    {blocked?<p role="alert">Resolve mismatches or unrelated evidence in the individual register first.</p>:!targets.length?<p>33 of 33 reviewed.</p>:
     <fieldset disabled={busy} style={{border:0,padding:8}}>
      <label><input type="checkbox" checked={confirmed} onChange={e=>check(e.target.checked)}/> I checked all six test balances and confirm the 27 omitted roles had zero opening balances in this rehearsal.</label>
      {review&&<div style={grid}>
       <label>Owner reason (10–500 characters)<input style={field} maxLength={500} value={reason} onChange={e=>explain(e.target.value)}/></label>
       <label>Owner password<input type="password" style={field} autoComplete="off" value={password} onChange={e=>enter(e.target.value)}/></label>
      </div>}
      <button disabled={!confirmed||review&&(!password||reason.trim().length<10)} onClick={()=>void run(true)}>
       {review?'Authorize as owner and review':'Record test documents'} ({targets.length})
      </button>
     </fieldset>}
   </>}
  </dialog>
 </div>;
}
