'use client';

import {useEffect,useState} from 'react';
type Row=Record<string,any>;
type Values=Record<string,string|null>;
type Props={values:Values;editable:boolean;dirty:boolean;version:number;setValues:(v:Values)=>void};
const runtime='/api/v1/enterprise-configuration/runtime-settings';
const payroll='/api/v1/hr/payroll/execution';
const name=(v:string)=>v.replace(/^POS_FINANCIAL_CORRECTION_/,'').replace(/_ENABLED$/,'').replaceAll('_',' ');
const field:React.CSSProperties={display:'block',width:'100%',padding:8,border:'1px solid #cbd5e1',borderRadius:6};
const card:React.CSSProperties={background:'#fff',border:'1px solid #dce4eb',borderRadius:12,padding:18,marginBottom:14};
const grid:React.CSSProperties={display:'grid',gap:12,gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))'};
async function request(url:string,body?:Row){
 const r=await fetch(url,{method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',
  headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
 const data=await r.json().catch(()=>null);
 if(!r.ok)throw new Error(Array.isArray(data?.message)?data.message.join('; '):data?.message??('HTTP '+r.status));
 return data;
}

export default function FinancialReleaseControls({values,editable,dirty,version,setValues}:Props){
 const [ready,setReady]=useState<Row|null>(null);
 const [pay,setPay]=useState<Row|null>(null);
 const [selected,setSelected]=useState<string[]>([]);
 const [cancel,setCancel]=useState<Row|null>(null);
 const [reference,setReference]=useState('');
 const [assessment,setAssessment]=useState('');
 const [reason,setReason]=useState('');
 const [password,setPassword]=useState('');
 const [confirmed,setConfirmed]=useState(false);
 const [mappingDraft,setMappingDraft]=useState<{values:Values;rows:Row[]}|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 async function load(){
  setBusy(true);setError('');
  try{
   const [r,p]=await Promise.all([request(runtime+'/financial-release-readiness'),request(payroll+'/activation-controls')]);
   setReady(r);setPay(p);setSelected([]);setCancel(null);setConfirmed(false);setMappingDraft(null);
  }catch(e){setReady(null);setPay(null);setError(e instanceof Error?e.message:String(e));}
  finally{setBusy(false);}
 }
 useEffect(()=>{void load();},[version]);
 const payrollRows:Row[]=pay?.operations??[];
 const deps:Row[]=pay?.dependencies??[];
 const operationOn=(op:string)=>payrollRows.some(r=>r.operation===op&&r.executionAuthorized===true);
 const missingDeps=(op:string)=>deps.filter(d=>d.operation===op&&!operationOn(d.requiredOperation)&&!selected.includes(d.requiredOperation)).map(d=>d.requiredOperation);
 const invalidSelection=selected.some(op=>missingDeps(op).length>0);
 const canAuthorize=Boolean(ready?.canOwnerAuthorize&&!ready.pendingConfiguration&&!dirty&&ready.version===version&&!busy);
 function changeStages(enable:boolean){
  if(!ready||!editable)return;
  const next={...values};
  for(const s of ready.stages??[])next[s.key]=enable?'true':'false';
  if(!enable)next.POS_FINANCIAL_CORRECTION_RELEASE_ENABLED='false';
  setValues(next);
  setNotice('Configuration draft updated. Submit and authorize it below. No setting has changed yet.');
 }
 function proposePayrollMappings(){
  if(!ready||!editable)return;
  try{
   const maps:Record<string,Record<string,string>>=JSON.parse(values.R12_ACCOUNTING_ACCOUNT_MAP??'{}');
   const classes:Record<string,string>=JSON.parse(values.R12_STATEMENT_ACCOUNT_CLASS_MAP??'{}');
   const rows:Row[]=[];
   const occupied=new Set([...Object.keys(classes),...Object.values(maps).flatMap(m=>Object.values(m))].map(c=>c.toLowerCase()));
   let index=0;
   for(const [role,expected] of Object.entries(ready.payrollRoles as Record<string,string>)){
    index++;
    const targets=(ready.payrollLocations as Row[]).filter(l=>!maps[l.id]?.[role]);
    if(!targets.length)continue;
    const existing=[...new Set(Object.values(maps).map(m=>m[role]).filter(c=>c&&classes[c]===expected))];
    let code=existing.length===1&&Object.values(maps).every(m=>Object.entries(m).every(([r,c])=>r===role||c.toLowerCase()!==existing[0].toLowerCase()))?existing[0]:'';
    const isNew=!code;
    if(!code){
     let n=0;
     do{code='PR-R22-'+String(index).padStart(3,'0')+(n?'-'+n:'');n++;}while(occupied.has(code.toLowerCase()));
     classes[code]=expected;
     occupied.add(code.toLowerCase());
    }
    for(const l of targets)maps[l.id]={...maps[l.id],[role]:code};
    rows.push({role,expected,code,isNew,locations:targets.map(l=>l.code)});
   }
   if(!rows.length){setNotice('No absent payroll mappings. Review existing conflicts without reassigning posted codes.');return;}
   setMappingDraft({values:{...values,R12_ACCOUNTING_ACCOUNT_MAP:JSON.stringify(maps),R12_STATEMENT_ACCOUNT_CLASS_MAP:JSON.stringify(classes)},rows});
  }catch(e){setError(e instanceof Error?e.message:'Unable to prepare payroll mapping draft');}
 }
 async function authorize(){
  if(!ready||!confirmed||!password||reason.trim().length<10||assessment.trim().length<20||reference.trim().length<5)return;
  if(!window.confirm(cancel?'Cancel only the selected pending owner policy request?':'Authorize the selected payroll operations? No salary, payment, funding or journal is created by this policy change.'))return;
  setBusy(true);setError('');setNotice('');
  try{
   const r=await request(payroll+'/owner-activation',{mode:cancel?'CANCEL_PENDING':'ENABLE',requestId:cancel?.latestRequestId,
    operations:selected,expectedVersion:ready.version,evidenceReference:reference.trim(),releaseAssessment:assessment.trim(),
    releaseEvidenceReviewed:true,ownerPassword:password,ownerReason:reason.trim(),ownerConfirmation:'AUTHORIZE AS OWNER'});
   setNotice((r.results??[]).map((x:Row)=>name(x.operation)+': '+x.status).join(' · '));
   setReason('');setReference('');setAssessment('');await load();
  }catch(e){setError(e instanceof Error?e.message:String(e));}
  finally{setPassword('');setConfirmed(false);setBusy(false);}
 }
 return <div>
  <section style={card}>
   <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}>
    <h2 style={{margin:0}}>Financial release readiness</h2><button disabled={busy} onClick={()=>void load()}>Refresh readiness</button>
   </div>
   {error&&<p role="alert" style={{color:'#991b1b'}}>{error}</p>}
   {notice&&<p role="status" style={{color:'#166534'}}>{notice}</p>}
   {!ready?<p>{busy?'Checking configuration, journals and dependencies…':'Readiness unavailable. Refresh to continue.'}</p>:<>
    <p>Accounting cutover: {ready.cutover?new Date(ready.cutover).toLocaleString():'Not configured'} · {ready.accountingReady?'Accounting ready':'Accounting not ready'}</p>
    <div style={grid}>{[
     ['Financial completion',ready.financeReady?'Ready for workflow authorization':'Reconciliation required'],
     ['Payroll mappings',ready.payrollReady?'Ready for policy authorization':'Mapping or accounting required'],
     ['POS correction stages',ready.posReady?'Ready for staged authorization':'Mapping or accounting required'],
     ['POS final hold release','Authoritative integration required']
    ].map(([label,value])=><div key={label} style={{background:'#f8fafc',padding:12,borderRadius:8}}><small>{label}</small><div style={{fontWeight:650,marginTop:4}}>{value}</div></div>)}</div>
    {dirty&&<p style={{color:'#92400e'}}>Unsaved configuration changes: submit and authorize before authorizing payroll.</p>}
    {ready.pendingConfiguration&&<p style={{color:'#92400e'}}>Resolve the existing configuration proposal before payroll release.</p>}
   </>}
  </section>
  {ready&&<>
   <section style={card}>
    <h2>Financial completion workflows</h2>
    <div style={{overflowX:'auto'}}><table style={{width:'100%',textAlign:'left',fontSize:13}}>
     <thead><tr><th>Location</th><th>Opening journals remaining</th><th>Documentary roles matched</th><th>Historical unresolved</th><th>Prospective unposted</th><th>Journal exceptions</th></tr></thead>
     <tbody>{ready.financialLocations.map((l:Row)=><tr key={l.id}><td>{l.code}</td><td>{l.remainingOpening}</td><td>{l.reviewed}/{l.required}</td><td>{l.historical<0?'Unavailable':l.historical}</td><td>{l.prospective<0?'Unavailable':l.prospective}</td><td>{l.journalExceptions}</td></tr>)}</tbody>
    </table></div>
    {(ready.outsideActiveOpening>0||ready.outsideActiveIntegrity>0)&&<p>Inactive-location exceptions: {ready.outsideActiveOpening} opening, {ready.outsideActiveIntegrity} journal integrity.</p>}
    <p><a href="/admin/financial-cutover">Opening and documentary reconciliation</a>{' · '}<a href="/admin/accounting-integration">Accounting integration</a>{' · '}<a href="/admin/financial-statements">Historical matching</a></p>
    <p>Workflow permission is not operational source certification, independent approval or automatic period closure.</p>
    <button disabled={!editable||!ready.financeReady||values.R12_FINANCE_COMPLETION_ENABLED==='true'} onClick={()=>{setValues({...values,R12_FINANCE_COMPLETION_ENABLED:'true'});setNotice('Financial completion draft prepared; submit and authorize below.');}}>Prepare financial completion authorization</button>{' '}
    {values.R12_FINANCE_COMPLETION_ENABLED==='true'&&<button disabled={!editable} onClick={()=>setValues({...values,R12_FINANCE_COMPLETION_ENABLED:'false'})}>Prepare suspension</button>}
   </section>
   <section style={card}>
    <h2>POS financial correction controls</h2>
    <p>Current period treatment: {ready.periodPolicy??'Not configured'}</p>
    <ul>{ready.correctionMapping.map((r:Row)=><li key={r.type}>{name(r.type)}: {r.ready?r.debit+' / '+r.credit:'Complete distinct classified accounts'}</li>)}</ul>
    <p>Recording, economic event, accounting posting and closure remain separately authorized per correction. Final release supports fully settled historical refunds and fully offset, documented same-shift single-tender exchanges. Mixed, partial, cross-shift or merchandise-executed exchanges remain restricted. Offline issuance has a separate terminal policy in System Configuration.</p>
    {ready.activeSuperAdmins<2&&<p style={{color:'#92400e'}}>One owner can authorize release policy. Assign independent finance officers and finance managers to the earlier transaction stages; the owner cannot release a correction they recorded, posted or authorized for closure.</p>}
    <ul>{ready.stages.map((s:Row)=><li key={s.key}>{name(s.key)}: {values[s.key]==='true'?'On':'Off'}{values[s.key]!==String(s.enabled)?' (configuration draft)':''}</li>)}</ul>
    <button disabled={!editable||!ready.posReady||ready.stages.every((s:Row)=>values[s.key]==='true')} onClick={()=>changeStages(true)}>Prepare authorization of four correction stages</button>{' '}
    <button disabled={!editable||!ready.stages.some((s:Row)=>values[s.key]==='true')} onClick={()=>changeStages(false)}>Prepare suspension of correction stages</button>
    <p>Settled refund final release: {values.POS_FINANCIAL_CORRECTION_RELEASE_ENABLED==='true'?'On':'Off'}</p>
    <button disabled={!editable||!ready.posReady||!ready.stages.every((s:Row)=>values[s.key]==='true')||values.POS_FINANCIAL_CORRECTION_RELEASE_ENABLED==='true'} onClick={()=>setValues({...values,POS_FINANCIAL_CORRECTION_RELEASE_ENABLED:'true'})}>Prepare supported correction release authorization</button>{' '}
    <button disabled={!editable||values.POS_FINANCIAL_CORRECTION_RELEASE_ENABLED!=='true'} onClick={()=>setValues({...values,POS_FINANCIAL_CORRECTION_RELEASE_ENABLED:'false'})}>Prepare final release suspension</button>
    <p><a href="/admin/retail-finance/cases">Open POS correction casework</a></p>
    <p>Use the POS corrections tab to review the approved account codes and current-period treatment. Existing transaction-level actor separation remains enforced.</p>
   </section>
   <section style={card}>
    <h2>Payroll financial operations</h2>
    <p>{payrollRows.filter(r=>r.releaseStatus==='ACTIVATION_READY').length} / {payrollRows.length} operations activation-ready. {ready.payrollReady?'Account mapping verification passed.':'Mapping or accounting setup requires attention.'}</p>
    {!ready.payrollMappingReady&&<details open><summary>Missing or conflicting payroll mappings</summary><ul>{ready.payrollLocations.filter((l:Row)=>!l.ready).map((l:Row)=><li key={l.id}>{l.code}: {[...l.missing,...l.duplicateCodes.map((c:string)=>'Duplicate code '+c)].join(', ')}</li>)}</ul><p>Use Chart of accounts and Location mappings to append missing payroll roles. Existing posted accounts cannot be reassigned.</p></details>}
    {!ready.payrollMappingReady&&<>
     <button disabled={!editable||dirty||busy} onClick={proposePayrollMappings}>Preview missing payroll account mapping draft</button>
     {mappingDraft&&<div style={{marginTop:12,padding:12,background:'#f8fafc',borderRadius:8}}>
      <h3>Review proposed new mappings</h3>
      <p>Only missing roles are proposed. Existing codes and classifications are preserved. Confirm these account codes fit your actual chart; new PR-R22 codes are proposals, not existing balances.</p>
      <div style={{overflowX:'auto'}}><table style={{width:'100%',textAlign:'left',fontSize:13}}><thead><tr><th>Payroll role</th><th>Code</th><th>Class</th><th>Locations</th></tr></thead><tbody>{mappingDraft.rows.map(r=><tr key={r.role}><td>{name(r.role)}</td><td>{r.code}{r.isNew?' (new)':''}</td><td>{r.expected}</td><td>{r.locations.join(', ')}</td></tr>)}</tbody></table></div>
      <button disabled={!editable||dirty} onClick={()=>{if(window.confirm('Use these exact proposed mappings for the missing payroll roles only? A separate configuration authorization is still required.')){setValues(mappingDraft.values);setMappingDraft(null);setNotice('Payroll mapping draft prepared. Review, submit and authorize the configuration below.');}}}>Use reviewed mapping draft</button>{' '}
      <button onClick={()=>setMappingDraft(null)}>Discard preview</button>
     </div>}
    </>}
    <p>Choose only operations supported by your reviewed evidence. Selecting a dependency is explicit; no operation is enabled automatically.</p>
    <button disabled={!canAuthorize||!ready.payrollReady} onClick={()=>{setSelected(payrollRows.filter(r=>r.executionAuthorized!==true).map(r=>r.operation));setCancel(null);setConfirmed(false);}}>Select all currently disabled operations</button>{' '}
    <button disabled={busy} onClick={()=>{setSelected([]);setCancel(null);setConfirmed(false);}}>Clear selection</button>
    <div style={{overflowX:'auto',marginTop:12}}><table style={{width:'100%',textAlign:'left',fontSize:13}}>
     <thead><tr><th>Authorize</th><th>Operation</th><th>Release status</th><th>Unselected dependencies / pending request</th></tr></thead>
     <tbody>{payrollRows.map(r=><tr key={r.operation}><td><input type="checkbox" checked={selected.includes(r.operation)} disabled={!canAuthorize||!ready.payrollReady||r.executionAuthorized===true} onChange={e=>{setSelected(old=>e.target.checked?[...old,r.operation]:old.filter(o=>o!==r.operation));setCancel(null);setConfirmed(false);}}/></td>
      <td>{name(r.operation)}</td><td>{r.releaseStatus}{r.directOwnerId?' · Owner scoped':''}</td><td>{missingDeps(r.operation).map(name).join(', ')||'—'}
      {r.latestRequestId&&!r.latestDecisionId&&<div>Pending: {r.evidenceReference}{r.requestedById===pay?.actorId&&<button disabled={!canAuthorize} onClick={()=>{setCancel(r);setSelected([]);setReference(r.evidenceReference??'');setConfirmed(false);}}>Cancel pending request</button>}</div>}</td></tr>)}</tbody>
    </table></div>
    {invalidSelection&&!cancel&&<p style={{color:'#92400e'}}>Select the missing dependencies before authorization.</p>}
    {!ready.canOwnerAuthorize&&<p>Direct authorization is limited to the sole active Super Admin. <a href="/admin/payroll-financial-operations/release-controls">Independent authorization workspace</a>.</p>}
    {canAuthorize&&(cancel||selected.length>0)&&<>
     <h3>{cancel?'Cancel pending '+name(cancel.operation):'Authorize '+selected.length+' selected payroll operations'}</h3>
     <div style={grid}>
      <label>Release evidence reference<input style={field} value={reference} maxLength={500} onChange={e=>setReference(e.target.value)}/></label>
      <label>Evidence assessment<textarea style={field} rows={3} maxLength={2000} value={assessment} onChange={e=>setAssessment(e.target.value)}/></label>
      <label>Owner authorization reason<input style={field} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <label>Owner password<input style={field} type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)}/></label>
     </div>
     <p><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I have reviewed the actual evidence and authorize only this policy decision, not any underlying payroll transaction.</label></p>
     <button disabled={busy||!confirmed||!password||reason.trim().length<10||assessment.trim().length<20||reference.trim().length<5||(!cancel&&(!ready.payrollReady||invalidSelection))} onClick={()=>void authorize()}>{cancel?'Authorize cancellation':'Authorize selected operations'}</button>
    </>}
    <p><a href="/admin/payroll-financial-operations/release-controls">Independent decisions and emergency suspension</a></p>
   </section>
  </>}
 </div>;
}
