'use client';

import {useCallback,useEffect,useState} from 'react';
import type {CSSProperties} from 'react';

type Scope='CORE'|'PROCUREMENT'|'WHOLESALE'|'PAYROLL';
type Site={id:string;code:string;name:string;type:string;devices:number;cashiers:number;managers:number;stockRows:number;units:number};
type Check={key:string;scope:Scope;ready:boolean;detail:string;href:string};
type Model={
 version:number;pending:boolean;digest:string;checkedAt:string;canOwnerReview:boolean;
 counts:Record<string,number>;sites:Site[];checks:Check[];
 financialLocations:{id:string;code:string;name:string;required:number;reviewed:number;remainingOpening:number;historical:number;prospective:number;journalExceptions:number;ready:boolean}[];
 payrollMissing:string[];automation:{mode:string;policyVersion:number;runtimeVersionMatches:boolean};
 latestReview:{id:string;action:string;createdAt:string;after:{mode?:string;scope?:Scope[];digest?:string;version?:number}}|null;
};
const scopes:{key:Scope;label:string}[]=[
 {key:'CORE',label:'Core retail, warehouse and finance'},
 {key:'PROCUREMENT',label:'Procurement'},
 {key:'WHOLESALE',label:'Wholesale'},
 {key:'PAYROLL',label:'Payroll financial execution'}
];
const evidenceFields=[
 ['dataset','Authorized dataset / master records review'],
 ['backup','Recoverable backup and restore evidence'],
 ['physicalStock','Physical count and opening valuation evidence'],
 ['finance','Opening and financial reconciliation evidence'],
 ['devicesAndStaff','Actual POS installer, device and staff access verification'],
 ['openCommitments','Outstanding purchase, wholesale, transfer and payroll commitments review']
] as const;
const businessCounts=[
 ['sales','POS sale records'],['movements','Stock movements'],['costEvents','Cost events'],
 ['journals','Financial journals'],['requisitions','Purchase requisitions'],['purchaseOrders','Controlled purchase orders'],
 ['receipts','Goods receipts'],['supplierInvoices','Supplier invoices'],['wholesaleOrders','Wholesale orders'],
 ['wholesaleInvoices','Wholesale invoices'],['wholesalePayments','Wholesale payments'],['payrollRuns','Payroll runs']
];
const section:CSSProperties={background:'#fff',border:'1px solid #dce4eb',borderRadius:12,padding:18,marginBottom:16};
const field:CSSProperties={border:'1px solid #cbd5e1',borderRadius:7,padding:'9px 11px',background:'#fff',color:'#173047',width:'100%',boxSizing:'border-box'};
const button:CSSProperties={...field,width:'auto',background:'#0f766e',color:'#fff',borderColor:'#0f766e',cursor:'pointer'};
const cell:CSSProperties={padding:'10px 8px',borderBottom:'1px solid #e2e8f0',textAlign:'left'};
const table:CSSProperties={width:'100%',borderCollapse:'collapse',fontSize:13};
const warning:CSSProperties={background:'#fff8e5',border:'1px solid #edd6a2',padding:12,borderRadius:8,color:'#805500'};
const labels:Record<string,string>={
 configuration:'Runtime settings',locations:'Locations',terminals:'POS terminals and cashiers',managers:'Location management',
 catalog:'Trade catalog',inventory:'Stock balance integrity',costing:'Weighted-average costing', 'paused-stock':'Stock cutover commitments',
 'paused-pos':'POS cutover commitments','pos-integrity':'Payment and correction exceptions',accounting:'Financial reconciliation',
 procurement:'Supplier readiness',wholesale:'Wholesale readiness',payroll:'Payroll release readiness'
};

async function request(path:string,data?:unknown){
 const r=await fetch('/api/v1/enterprise-configuration/runtime-settings'+path,{
  method:data===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',
  headers:{'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})
 });
 const value=await r.json().catch(()=>({}));
 if(!r.ok)throw new Error(Array.isArray(value.message)?value.message.join('; '):value.message||'HTTP '+r.status);
 return value;
}

export default function OperationalReadiness({dirty}:{dirty:boolean}){
 const [model,setModel]=useState<Model|null>(null);
 const [selected,setSelected]=useState<Scope[]>(['PROCUREMENT','WHOLESALE','PAYROLL']);
 const [mode,setMode]=useState<'TEST_RETAINED'|'PRODUCTION_DATA_REVIEWED'>('TEST_RETAINED');
 const [evidence,setEvidence]=useState<Record<string,string>>({});
 const [attest,setAttest]=useState<Record<string,boolean>>({});
 const [password,setPassword]=useState('');
 const [reason,setReason]=useState('');
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [busy,setBusy]=useState(false);

 const load=useCallback(async()=>{
  setBusy(true);setError('');setAttest({});
  try{setModel(await request('/operational-readiness') as Model);}
  catch(e){setError(e instanceof Error?e.message:'Readiness unavailable');setModel(null);}
  finally{setBusy(false);}
 },[]);
 useEffect(()=>{void load();},[load]);
 const required=model?.checks.filter(c=>c.scope==='CORE'||selected.includes(c.scope))??[];
 const blockers=required.filter(c=>!c.ready);
 const production=mode==='PRODUCTION_DATA_REVIEWED';
 const keys=production?evidenceFields:evidenceFields.slice(0,2);
 const valid=keys.every(([k])=>{const n=(evidence[k]??'').trim().length;return n>=5&&n<=250;});
 const allAttested=['confirmLiveData','confirmPaused','confirmPhysicalVerification','confirmRestrictedFeatures'].every(k=>attest[k]===true);
 const canSave=Boolean(model?.canOwnerReview&&!busy&&!dirty&&valid&&password&&reason.trim().length>=10&&
  (!production||(!blockers.length&&allAttested)));

 async function save(){
  if(!model||!canSave)return;
  setBusy(true);setError('');setNotice('');
  try{
   await request('/go-live-review',{mode,scope:selected,expectedDigest:model.digest,evidence,
    ...attest,ownerPassword:password,ownerReason:reason.trim(),ownerConfirmation:'AUTHORIZE AS OWNER'});
   setNotice(production?'Production-data review recorded. No database switch or feature activation was performed.':'Test-data retention review recorded. No data was deleted or changed.');
   setPassword('');setReason('');setAttest({});
   await load();
  }catch(e){setError(e instanceof Error?e.message:'Review failed');}
  finally{setPassword('');setBusy(false);}
 }

 function download(){
  if(!model)return;
  const blob=new Blob([JSON.stringify({scope:['CORE',...selected],...model},null,2)],{type:'application/json'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download='R23-operational-readiness.json';a.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
 }

 return <>
  <section style={section}>
   <h2 style={{marginTop:0}}>Operational readiness and go-live</h2>
   <p style={warning}>The connected database is not assumed to be production-ready. Test records remain intact. Use a separate clean production dataset or a separately planned and backed-up data cutover. This workspace does not switch databases, delete data or release restricted transactions.</p>
   <div style={{display:'flex',gap:10,flexWrap:'wrap',alignItems:'center'}}>
    <button style={button} onClick={()=>void load()} disabled={busy}>{busy?'Working…':'Refresh readiness'}</button>
    <button style={{...field,width:'auto'}} onClick={download} disabled={!model||busy}>Export readiness</button>
    {model&&<span>Snapshot: {new Date(model.checkedAt).toLocaleString()} · settings v{model.version}</span>}
   </div>
   {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}
   {notice&&<p role="status" style={{color:'#15803d'}}>{notice}</p>}
   {!model&&!error&&<p>Loading live readiness checks…</p>}
  </section>
  {model&&<>
   <section style={section}>
    <h3 style={{marginTop:0}}>Launch scope</h3>
    <div style={{display:'flex',flexWrap:'wrap',gap:14}}>
     {scopes.map(({key,label})=><label key={key} style={{display:'flex',alignItems:'center',gap:5}}>
      <input type="checkbox" checked={key==='CORE'||selected.includes(key)} disabled={busy||key==='CORE'}
       onChange={e=>{setSelected(old=>e.target.checked?[...old,key]:old.filter(s=>s!==key));setAttest({});}}/>{label}
     </label>)}
    </div>
    <h3 style={{marginBottom:6,color:blockers.length?'#b45309':'#15803d'}}>
     {blockers.length?blockers.length+' selected-scope blockers': 'Selected-scope measured checks passed'}
    </h3>
    <p>Automated checks do not verify actual business evidence, installed POS versions or a recoverable backup.</p>
    {scopes.map(({key,label})=>{
     const list=model.checks.filter(c=>c.scope===key);
     return <details key={key} open={key==='CORE'||list.some(c=>!c.ready)}>
      <summary style={{padding:'10px 0',cursor:'pointer',fontWeight:600}}>{label} · {list.filter(c=>c.ready).length}/{list.length} checks</summary>
      <div style={{overflowX:'auto'}}><table style={table}><tbody>
       {list.map(c=><tr key={c.key}><td style={cell}><strong>{labels[c.key]??c.key}</strong></td>
        <td style={{...cell,color:c.ready?'#15803d':'#b45309',fontWeight:600}}>{c.ready?'PASS':'ACTION REQUIRED'}</td>
        <td style={cell}>{c.detail}</td><td style={cell}><a href={c.href}>Open workspace</a></td>
       </tr>)}
      </tbody></table></div>
     </details>;
    })}
   </section>
   <section style={section}>
    <h3 style={{marginTop:0}}>Location coverage</h3>
    <div style={{overflowX:'auto'}}><table style={table}>
     <thead><tr>{['Location','Type','POS devices','Cashiers','Managers','Positive stock rows','Units'].map(x=><th key={x} style={cell}>{x}</th>)}</tr></thead>
     <tbody>{model.sites.map(l=><tr key={l.id}><td style={cell}>{l.code} — {l.name}</td><td style={cell}>{l.type}</td>
      <td style={cell}>{l.type==='BRANCH'?l.devices:'—'}</td><td style={cell}>{l.type==='BRANCH'?l.cashiers:'—'}</td>
      <td style={cell}>{l.type==='ONLINE'?'—':l.managers}</td><td style={cell}>{l.stockRows}</td><td style={cell}>{l.units}</td>
     </tr>)}</tbody>
    </table></div>
    <details style={{marginTop:14}}><summary>Financial location readiness</summary>
     <div style={{overflowX:'auto'}}><table style={table}>
      <thead><tr>{['Location','Opening reviews','Document roles','Historical','Prospective','Journal exceptions','Status'].map(x=><th key={x} style={cell}>{x}</th>)}</tr></thead>
      <tbody>{model.financialLocations.map(l=><tr key={l.id}>
       <td style={cell}>{l.code}</td><td style={cell}>{l.remainingOpening} remaining</td><td style={cell}>{l.reviewed}/{l.required}</td>
       <td style={cell}>{l.historical<0?'Unavailable':l.historical}</td><td style={cell}>{l.prospective<0?'Unavailable':l.prospective}</td>
       <td style={cell}>{l.journalExceptions}</td><td style={cell}>{l.ready?'READY':'REVIEW'}</td>
      </tr>)}</tbody>
     </table></div>
    </details>
    <p>Accounting automation: {model.automation.mode} {model.automation.mode!=='OFF'&&!model.automation.runtimeVersionMatches?'— reauthorization required after configuration change.':'— check policy and worker status in Accounting Integration.'} <a href="/admin/accounting-integration">Open accounting integration</a></p>
    <p>Offline POS issuance uses terminal-specific limits and explicit policy authorization. Final correction hold release supports fully settled refunds and matched same-shift single-tender exchanges with independent documentary evidence. Other exchanges remain restricted. <a href="/admin/system-configuration?section=release">Review release controls</a>. Payroll financial operations retain their existing authorization requirements.</p>
   </section>
   <section style={section}>
    <h3 style={{marginTop:0}}>Connected database transaction inventory</h3>
    <p>These counts include existing records regardless of purpose or status. They cannot identify dummy data, confirm a clean opening or establish business balances.</p>
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10}}>
     {businessCounts.map(([key,label])=><div key={key} style={{border:'1px solid #e2e8f0',borderRadius:8,padding:10}}>
      <strong style={{display:'block',fontSize:20}}>{model.counts[key]?.toLocaleString()??'Unavailable'}</strong>{label}
     </div>)}
    </div>
   </section>
   <section style={section}>
    <h3 style={{marginTop:0}}>Owner readiness review</h3>
    {model.latestReview?<p>Last review: {model.latestReview.after?.mode??model.latestReview.action} · {new Date(model.latestReview.createdAt).toLocaleString()} · {model.latestReview.after?.digest===model.digest?'Displayed summary matches last review (not a full data comparison).':'Displayed summary has changed.'}</p>:<p>No readiness review recorded.</p>}
    {!model.canOwnerReview?<p>Direct review recording requires the sole active Super Admin. Existing independent authorization rules are unchanged.</p>:<>
     <div style={{display:'flex',flexWrap:'wrap',gap:14}}>
      <label><input type="radio" name="reviewMode" checked={!production} disabled={busy} onChange={()=>{setMode('TEST_RETAINED');setAttest({});}}/> Retain test database / plan cutover</label>
      <label><input type="radio" name="reviewMode" checked={production} disabled={busy} onChange={()=>{setMode('PRODUCTION_DATA_REVIEWED');setAttest({});}}/> Record verified production-data review</label>
     </div>
     <p>{production?'Use this only against the intended live dataset, after independently verifying its evidence and resolving all selected-scope blockers.':'Use this mode while training or retaining dummy records. It does not require selected-scope checks to pass.'}</p>
     <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(230px,1fr))',gap:10}}>
      {keys.map(([key,label])=><label key={key} style={{display:'grid',gap:4,fontSize:14}}>{label}
       <input style={field} value={evidence[key]??''} maxLength={250} disabled={busy} placeholder="Reference only; no passwords or secrets" onChange={e=>setEvidence(old=>({...old,[key]:e.target.value}))}/>
      </label>)}
     </div>
     {production&&<div style={{display:'grid',gap:8,marginTop:14}}>
      {[
       ['confirmLiveData','I verified this is the intended live dataset and contains no unauthorized dummy transactions.'],
       ['confirmPaused','Operations are paused and the recovery backup has been verified.'],
       ['confirmPhysicalVerification','I independently verified the evidence above, including real stock, balances, commitments, roles and POS installation.'],
       ['confirmRestrictedFeatures','I understand recording this review does not activate functions, switch databases or certify balances automatically.']
      ].map(([key,label])=><label key={key}><input type="checkbox" checked={!!attest[key]} disabled={busy} onChange={e=>setAttest(old=>({...old,[key]:e.target.checked}))}/> {label}</label>)}
     </div>}
     <label style={{display:'grid',gap:4,marginTop:12}}>Review reason
      <textarea style={field} maxLength={500} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/>
     </label>
     <label style={{display:'grid',gap:4,marginTop:12,maxWidth:430}}>Super Admin password
      <input style={field} type="password" autoComplete="current-password" value={password} disabled={busy} onChange={e=>setPassword(e.target.value)}/>
     </label>
     {dirty&&<p style={warning}>Save or discard unsaved configuration changes before recording the review.</p>}
     {production&&blockers.length>0&&<p style={warning}>Resolve {blockers.length} measured blockers before recording a production-data review.</p>}
     <button style={{...button,marginTop:12,opacity:canSave?1:0.55}} disabled={!canSave} onClick={()=>void save()}>Record {production?'production-data':'test-data'} review</button>
    </>}
   </section>
  </>}
 </>;
}
