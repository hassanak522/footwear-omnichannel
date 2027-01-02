'use client';

import {RegisterPages,RecordWorkspace} from '../RecordWorkspace';
import SectionButtons from '../FinanceSections';
import {useEffect,useState} from 'react';
import type {CSSProperties} from 'react';
import FinancialReleaseControls from '../FinancialReleaseControls';
import OfflineReleaseControls from '../OfflineReleaseControls';
import FinancialSetup from './FinancialSetup';
import OperationalReadiness from '../OperationalReadiness';

type Values=Record<string,string|null>;
type Location={id:string;code:string;name:string};

type Proposal={
 id:string;
 by:string;
 createdAt:string;
 reason:string;
 values:Values;
 changed:string[];
};

type Model={
 imported:boolean;
 version:number;
 values:Values;
 pending:Proposal|null;
 canApprove:boolean;
 canOwnerAuthorize:boolean;
 operational:string[];
 financial:string[];
 locked:string[];
 classes:string[];
 coreRoles:Record<string,string>;
 correctionTypes:string[];
 locations:Location[];
 costingActive:boolean;
 costingActivatedAt:string|null;
 cutoverCandidate:string|null;
 history:{
  id:string;
  action:string;
  createdAt:string;
  actor?:{email:string}|null;
 }[];
};

const ACCOUNT_MAP='R12_ACCOUNTING_ACCOUNT_MAP';
const CLASS_MAP='R12_STATEMENT_ACCOUNT_CLASS_MAP';
const CUTOVER='R12_ACCOUNTING_CUTOVER_AT';
const CORRECTION_MAP='POS_FINANCIAL_CORRECTION_ACCOUNT_MAP';
const CORRECTION_POLICY='POS_FINANCIAL_CORRECTION_PERIOD_POLICY';

const labels:Record<string,string>={
 POS_CLEARANCE_CHECKOUT_ENABLED:'Clearance checkout',
 POS_EXCHANGE_ENABLED:'Retail exchanges',
 POS_MANUAL_DISCOUNT_APPROVAL_ENABLED:'Manual discount approval',
 POS_MANUAL_DISCOUNT_CHECKOUT_ENABLED:'Manual discount checkout',
 R12_EXPENSE_EXECUTION_ENABLED:'Expense execution',
 R12_WHOLESALE_CHANNEL_EXECUTION_ENABLED:'Wholesale execution',
 R12_INVENTORY_COSTING_ACTIVATION_ENABLED:'Permit inventory costing activation',
 R12_ACCOUNTING_POSTING_ENABLED:'Controlled accounting posting',
 R12_FINANCE_COMPLETION_ENABLED:'Financial completion',
 POS_OFFLINE_AUTHORIZATION_ENABLED:'Offline POS authorization',
 POS_FINANCIAL_CORRECTION_RECORDING_ENABLED:'Correction execution recording',
 POS_FINANCIAL_CORRECTION_ECONOMIC_EVENT_ENABLED:'Correction economic events',
 POS_FINANCIAL_CORRECTION_POSTING_ENABLED:'Correction accounting posting',
 POS_FINANCIAL_CORRECTION_CLOSURE_ENABLED:'Correction closure',
 POS_FINANCIAL_CORRECTION_RELEASE_ENABLED:'Correction financial release',
 R12_ACCOUNTING_ACCOUNT_MAP:'Location account mappings',
 R12_STATEMENT_ACCOUNT_CLASS_MAP:'Statement account classifications',
 R12_ACCOUNTING_CUTOVER_AT:'Accounting cutover',
 POS_FINANCIAL_CORRECTION_ACCOUNT_MAP:'Correction account mappings',
 POS_FINANCIAL_CORRECTION_PERIOD_POLICY:'Correction period treatment'
};

const availableRoles=[
 'RESALABLE_INVENTORY','QUARANTINED_INVENTORY',
 'INVENTORY_IN_TRANSIT','RECOVERABLE_INPUT_TAX',
 'SUPPLIER_BANK_PAYMENT','LANDED_COST_BANK_PAYMENT',
 'COLLECTION_CASH','COLLECTION_BANK_TRANSFER',
 'COLLECTION_CARD','COLLECTION_CHEQUE',
 'CASH_FUNDING_SOURCE_BANK_TRANSFER',
 'CASH_RETURN_DESTINATION_BANK_TRANSFER',
 'EXPENSE_PAYMENT_BANK_TRANSFER',
 'RETAIL_SALES','WHOLESALE_SALES','SALES_RETURNS',
 'COST_OF_GOODS_SOLD','PAYMENT_PROCESSING_EXPENSE',
 'CASH_SHORTAGE_EXPENSE','INVENTORY_LOSS_EXPENSE',
 'EXPENSE_RENT','EXPENSE_UTILITIES','EXPENSE_TRANSPORT',
 'EXPENSE_MAINTENANCE','EXPENSE_OFFICE_SUPPLIES',
 'EXPENSE_MARKETING','EXPENSE_PACKAGING','EXPENSE_STAFF_WELFARE',
 'EXPENSE_PROFESSIONAL_SERVICES','EXPENSE_COMMUNICATION','EXPENSE_OTHER',
 'INVENTORY_GAIN','INVENTORY_REVALUATION_GAIN',
 'INVENTORY_REVALUATION_LOSS','LANDED_COST_CLEARING',
 'PURCHASE_DISCOUNT_CLEARING','SUPPLIER_DISCOUNT_CLEARING',
 'SUPPLIER_CREDIT_CLEARING','CASH_OVERAGE_CLEARING',
 'EXPENSE_PAYMENT_CARD','CASH_FUNDING_SOURCE_EXTERNAL_CASH',
 'CASH_RETURN_DESTINATION_EXTERNAL_CASH',
 'PAYROLL_SALARY_EXPENSE','PAYROLL_COMMISSION_EXPENSE',
 'PAYROLL_EMPLOYER_CONTRIBUTION_EXPENSE',
 'PAYROLL_SETTLEMENT_EXPENSE','PAYROLL_GRATUITY_EXPENSE',
 'PAYROLL_LEAVE_ENCASHMENT_EXPENSE','PAYROLL_SALARY_PAYABLE',
 'PAYROLL_DEDUCTION_CLEARING','PAYROLL_INCOME_TAX_PAYABLE',
 'PAYROLL_EOBI_PAYABLE','PAYROLL_SESSI_PAYABLE',
 'PAYROLL_PROVIDENT_FUND_PAYABLE','PAYROLL_OTHER_DEDUCTION_PAYABLE',
 'PAYROLL_SETTLEMENT_PAYABLE','PAYROLL_LOAN_RECEIVABLE',
 'PAYROLL_ADVANCE_RECEIVABLE','PAYROLL_SETTLEMENT_RECEIVABLE',
 'PAYROLL_BANK','PAYROLL_CASH'
];

const panel:CSSProperties={
 background:'#fff',
 border:'1px solid #dce4eb',
 borderRadius:12,
 padding:20,
 marginBottom:16
};

const field:CSSProperties={
 border:'1px solid #cbd5e1',
 borderRadius:7,
 padding:'9px 11px',
 background:'#fff',
 color:'#173047'
};

const button:CSSProperties={
 ...field,
 background:'#0f766e',
 color:'#fff',
 borderColor:'#0f766e',
 cursor:'pointer'
};

const rowStyle:CSSProperties={
 display:'flex',
 gap:12,
 flexWrap:'wrap',
 alignItems:'center',
 padding:'12px 0',
 borderBottom:'1px solid #eef2f6'
};

function parse<T>(raw:string|null|undefined,fallback:T):T{
 try{return raw?JSON.parse(raw) as T:fallback;}
 catch{return fallback;}
}

async function request(path='',body?:unknown){
 const response=await fetch(
  '/api/v1/enterprise-configuration/runtime-settings'+path,{
   method:body===undefined?'GET':'POST',
   credentials:'same-origin',
   cache:'no-store',
   headers:{'Content-Type':'application/json'},
   ...(body===undefined?{}:{body:JSON.stringify(body)})
  }
 );
 const data=await response.json().catch(()=>({}));
 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||`HTTP ${response.status}`
  );
 }
 return data;
}

export default function SystemConfiguration(){
 const [model,setModel]=useState<Model|null>(null);
 const [values,setValues]=useState<Values>({});
 const [section,setSection]=useState('features');
 const [openedSetup,rememberSetup]=useState(false);
 const [advanced,expand]=useState(false);
 const primary=[['features','Business features'],['setup','Client setup'],['go-live','Readiness'],['history','Change history']];
 const controls=[['financial','Financial controls'],['release','Financial release'],['accounts','Chart of accounts'],['locations','Location mappings'],['corrections','POS corrections']];
 function chooseSection(key:string){
  if(key==='setup')rememberSetup(true);
  if(controls.some(([k])=>k===key))expand(true);
  setSection(key);
 }
 useEffect(()=>{
  const target=new URLSearchParams(window.location.search).get('section');
  if(target&&[...primary,...controls].some(([k])=>k===target))chooseSection(target);
 },[]);
 const [locationId,setLocationId]=useState('');
 const [copyFrom,setCopyFrom]=useState('');
 const [newRole,setNewRole]=useState('');
 const [newCode,setNewCode]=useState('');
 const [newClass,setNewClass]=useState('ASSET');
 const [reason,setReason]=useState('');
 const [ownerPassword,setOwnerPassword]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [review,setReview]=useState('');
 const [historyIndex,setHistoryIndex]=useState(0);
 const [accountIndex,setAccountIndex]=useState(0);
 const [query,setQuery]=useState('');
 const [releaseView,setReleaseView]=useState('Financial release');

 async function load(){
  const result=await request() as Model;
  setModel(result);
  setReview('');setHistoryIndex(0);
  setValues(result.values);
  setReason('');
  setOwnerPassword('');
  setLocationId(id=>result.locations.some(l=>l.id===id)
   ?id:result.locations[0]?.id||'');
 }

 useEffect(()=>{
  load().catch(e=>setError(e.message));
 },[]);

 function update(key:string,value:string|null){
  setValues(current=>({...current,[key]:value}));
 }

 async function action(path:string,body:unknown){
  setBusy(true);
  setError('');
  setNotice('');
  try{
   const result=await request(path,body);
   await load();
   setNotice(result.status==='PENDING_APPROVAL'
    ?'Proposal saved. Review and authorize it using the available approval method.'
    :result.status==='APPLIED'
     ?'Configuration applied to new API requests.'
     :'Configuration updated.');
  }catch(e){
   setError(e instanceof Error?e.message:'Configuration request failed');
  }finally{
   setOwnerPassword('');
   setBusy(false);
  }
 }

 if(!model){
  return <main style={{padding:24}}>
   <a href="/admin">Back to HQ</a>
   <h1>System configuration</h1>
   <p>{error||'Loading configuration...'}</p>
  </main>;
 }

 const classes=parse<Record<string,string>>(values[CLASS_MAP],{});
 const maps=parse<Record<string,Record<string,string>>>(values[ACCOUNT_MAP],{});
 const corrections=parse<Record<string,{
  debitAccountCode:string;
  creditAccountCode:string;
 }>>(values[CORRECTION_MAP],{});

 const selectedMap=maps[locationId]||{};
 const mappedRoles=Object.keys(selectedMap);

 const roles=[...new Set([
  ...Object.keys(model.coreRoles),
  ...mappedRoles
 ])].sort();

 const accountCodes=Object.keys(classes).sort();
 const matchingCodes=accountCodes.filter(code=>(code+' '+classes[code]).toLowerCase().includes(query.trim().toLowerCase()));
 const accountPage=Math.min(accountIndex,Math.max(0,Math.ceil(matchingCodes.length/15)-1));

 const editable=model.imported&&!model.pending&&!busy;

 const changed=Object.keys(model.values).filter(
  key=>model.values[key]!==values[key]
 );

 function setMapping(role:string,code:string){
  const next={...selectedMap};
  if(!code)delete next[role];
  else next[role]=code;
  update(ACCOUNT_MAP,JSON.stringify({...maps,[locationId]:next}));
 }

 function accountSelect(value:string,onChange:(v:string)=>void){
  return <select
   style={field}
   value={value}
   disabled={!editable}
   onChange={e=>onChange(e.target.value)}
  >
   <option value="">Unmapped</option>
   {!!value&&!accountCodes.includes(value)&&
    <option value={value}>{value} (unclassified)</option>}
   {accountCodes.map(code=>
    <option key={code} value={code}>
     {code} - {classes[code]}
    </option>
   )}
  </select>;
 }

 function flag(key:string){
  const enabled=values[key]==='true';
  const locked=model?.locked.includes(key)??true;

  return <div key={key} style={rowStyle}>
   <div style={{flex:1,minWidth:210}}>
    <strong>{labels[key]||key}</strong>
    {locked&&<div style={{color:'#97641a',fontSize:12,marginTop:4}}>
     New activation requires its dedicated readiness release.
    </div>}
   </div>
   <label style={{display:'flex',gap:9,alignItems:'center'}}>
    <input
     type="checkbox"
     checked={enabled}
     disabled={!editable||(locked&&!enabled)}
     onChange={e=>update(key,e.target.checked?'true':'false')}
    />
    <span style={{color:enabled?'#08775e':'#64748b'}}>
     {enabled?'Enabled':'Disabled'}
    </span>
   </label>
  </div>;
 }

 return <main data-wf-u2-page="admin/system-configuration" style={{
  minHeight:'100vh',
  background:'#f4f7fa',
  color:'#173047',
  padding:'24px clamp(16px,3vw,36px)',
  fontFamily:'Inter,Segoe UI,Arial,sans-serif'
 }}>
  <a href="/admin" style={{color:'#0f766e'}}>Back to HQ</a>
  {' · '}<a href="/admin?workspaceTab=Finance%20home" style={{color:'#0f766e'}}>Simple Finance</a>

  <h1 style={{marginBottom:8}}>System configuration</h1>

  <div style={{display:'flex',gap:12,flexWrap:'wrap',marginBottom:20}}>
   <span style={{...field,background:'#edf7f4'}}>
    {model.imported?'Database managed':'Render compatibility mode'}
   </span>
   <span style={field}>Version {model.version}</span>
   <span style={field}>
    Inventory costing: {model.costingActive?'Active':'Inactive'}
   </span>
   <button
    style={field}
    disabled={busy}
    onClick={()=>{
     if(changed.length&&!window.confirm('Discard unsaved changes?'))return;
     load().catch(e=>setError(e.message));
    }}
   >Refresh</button>
  </div>

  {error&&<p role="alert" style={{...panel,color:'#b91c1c'}}>{error}</p>}
  {notice&&<p role="status" style={{...panel,color:'#15803d'}}>{notice}</p>}

  {!model.imported&&<section style={panel}>
   <h2>Import current configuration</h2>
   <p>
    Preserve the current deployed business settings in the database.
    This does not activate additional financial capabilities.
   </p>
   <button
    style={button}
    disabled={busy}
    onClick={()=>action('/import',{
     confirmation:'IMPORT CURRENT SETTINGS'
    })}
   >Import existing Render settings</button>
  </section>}

  {model.pending&&<section style={panel}>
   <strong>Pending configuration approval · {model.pending.changed.length} changes</strong>
   <p>{model.pending.reason}</p>
   <button type="button" disabled={busy} style={button} onClick={()=>{setReview('pending');setError('')}}>Review proposal</button>
   {review==='pending'&&<RecordWorkspace title="Pending configuration approval"
    subtitle={model.pending.reason} busy={busy} onBack={()=>{setOwnerPassword('');setReview('')}}
    feedback={error?<p role="alert">{error}</p>:null}>
   <ul>
    {model.pending.changed.map(key=>
     <li key={key}>
      {labels[key]||key}
      <details>
       <summary>Review previous and proposed values</summary>
       <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>
        {JSON.stringify({
         previous:parse(model.values[key],model.values[key]),
         proposed:parse(model.pending?.values[key],model.pending?.values[key])
        },null,2)}
       </pre>
      </details>
     </li>
    )}
   </ul>
   <input
    style={{...field,width:'min(100%,600px)'}}
    placeholder="Approval or cancellation reason"
    value={reason}
    onChange={e=>setReason(e.target.value)}
   />
    {model.canOwnerAuthorize&&<label style={{display:'grid',gap:6,marginTop:10}}>
     Sole-owner authorization password (reason must be at least 10 characters)
     <input type="password" autoComplete="current-password" style={field}
      value={ownerPassword} onChange={e=>setOwnerPassword(e.target.value)}/>
    </label>}
    <div style={{display:'flex',gap:10,marginTop:12,flexWrap:'wrap'}}>
     {(model.canApprove?['APPROVE','REJECT']:model.canOwnerAuthorize?['APPROVE','CANCEL']:['CANCEL']).map(decision=>
     <button
      key={decision}
      style={decision==='APPROVE'?button:field}
      disabled={busy||reason.trim().length<5||(model.canOwnerAuthorize&&decision==='APPROVE'&&(!ownerPassword||reason.trim().length<10))}
       onClick={()=>action('/decision',{
       decision,
       reason:reason.trim(),
        proposalId:model.pending?.id,
        expectedVersion:model.version,
        ...(model.canOwnerAuthorize&&decision==='APPROVE'?{
         ownerPassword,ownerReason:reason.trim(),ownerConfirmation:'AUTHORIZE AS OWNER'
        }:{})
       })}
     >{decision==='APPROVE'?(model.canOwnerAuthorize?'Authorize as sole owner':'Approve proposal'):
        decision==='REJECT'?'Reject proposal':'Cancel my proposal'}</button>
    )}
   </div>
   </RecordWorkspace>}
  </section>}
  {changed.length>0&&model.imported&&!model.pending&&<div style={{position:'sticky',top:8,zIndex:5,marginBottom:12}}>
   <button type="button" style={button} disabled={busy} onClick={()=>{setReview('changes');setError('')}}>
    Review unsaved changes ({changed.length})
   </button>
  </div>}
  <nav aria-label="Configuration tasks" style={{...panel,padding:16}}>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
    {primary.map(([key,label])=><button type="button" key={key} aria-pressed={section===key}
     style={section===key?button:field} onClick={()=>chooseSection(key)}>{label}</button>)}
    <button type="button" style={field} aria-expanded={advanced} aria-controls="finance-controls-menu"
     onClick={()=>expand(!advanced)}>{advanced?'Hide':'Show'} advanced controls</button>
   </div>
   <div id="finance-controls-menu" hidden={!advanced}>
    <p>Manage account assignments, posting rules and release permissions. Changes still require review.</p>
    {controls.map(([key,label])=><button type="button" key={key} aria-pressed={section===key}
     style={{...(section===key?button:field),margin:4}} onClick={()=>chooseSection(key)}>{label}</button>)}
   </div>
   {section==='features'&&<p>Setting up a client? <button type="button" style={field} onClick={()=>chooseSection('setup')}>{openedSetup?'Resume client setup':'Start guided setup'}</button></p>}
   {section==='go-live'&&<p>These checks use saved records. A local draft does not count toward readiness.</p>}
   {openedSetup&&section!=='setup'&&<p>Client setup stays open while you switch sections here. Save your draft before leaving this page.</p>}
  </nav>

  {openedSetup&&<div hidden={section!=='setup'}><FinancialSetup values={values} version={model.version}
   editable={editable} dirty={changed.length>0} core={model.coreRoles} corrections={model.correctionTypes}
   go={key=>{if(key==='release')setReleaseView('Financial release');chooseSection(key)}} stage={patch=>{
    if(!editable||changed.length)return;
    setValues(current=>({...current,...patch}));setError('');setReason('');setReview('changes');
   }}/></div>}

  {section==='go-live'&&<OperationalReadiness dirty={changed.length>0}/>}

  {section==='release'&&<>
   <SectionButtons label="Release controls" value={releaseView} onChange={setReleaseView}
    options={['Financial release','Offline POS']} disabled={busy}/>
   <div hidden={releaseView!=='Financial release'}>
   <FinancialReleaseControls values={values} editable={editable} dirty={changed.length>0} version={model.version} setValues={setValues}/>
   </div>
   <div hidden={releaseView!=='Offline POS'}>
   <OfflineReleaseControls values={values} editable={editable} dirty={changed.length>0} version={model.version} setValues={setValues}/>
   </div>
  </>}

  {section==='features'&&<section style={panel}>
   <h2>Operational capabilities</h2>
   {model.operational.map(flag)}
  </section>}

  {section==='financial'&&<>
   <section style={panel}>
    <h2>Financial activation</h2>
    {model.financial.filter(k=>
     !k.startsWith('POS_FINANCIAL_CORRECTION_')
    ).map(flag)}
    <p>
     Review live prerequisites in the Financial release tab. Activation permission does not itself post journals,
     activate inventory costing or certify financial completion.
    </p>
    <a href="/admin/inventory-costing">Inventory costing workspace</a>
    {' | '}
    <a href="/admin/accounting-integration">Accounting workspace</a>
   </section>
   <section style={panel}>
    <h2>Accounting cutover</h2>
    <p>Configured: {values[CUTOVER]||'Not configured'}</p>
    <p>Verified costing cutover candidate: {model.cutoverCandidate||'Unavailable'}</p>
    <button
     style={button}
     disabled={!editable||!model.costingActive||!model.cutoverCandidate}
     onClick={()=>update(CUTOVER,model.cutoverCandidate)}
    >Use verified opening costing timestamp</button>
   </section>
  </>}

  {section==='accounts'&&<section style={panel}>
   <h2>Statement account classifications</h2>
   <div style={rowStyle}>
    <input
     style={field}
     placeholder="Account code"
     value={newCode}
     maxLength={32}
     disabled={!editable}
     onChange={e=>setNewCode(e.target.value)}
    />
    <select style={field} value={newClass}
     disabled={!editable}
     onChange={e=>setNewClass(e.target.value)}>
     {model.classes.map(c=><option key={c}>{c}</option>)}
    </select>
    <button
     style={button}
     disabled={!editable||!/^[A-Za-z0-9_-]{2,32}$/.test(newCode)}
     onClick={()=>{
      update(CLASS_MAP,JSON.stringify({...classes,[newCode]:newClass}));
      setNewCode('');setQuery('');setAccountIndex(0);
     }}
    >Add account</button>
   </div>

   <label>Search accounts
    <input type="search" style={field} placeholder="Code or classification" value={query}
     onChange={e=>{setQuery(e.target.value);setAccountIndex(0)}}/>
   </label>
   <RegisterPages page={accountPage} size={15} count={matchingCodes.length} onPage={setAccountIndex}/>
   {!matchingCodes.length&&<p>No matching accounts.</p>}
   {matchingCodes.slice(accountPage*15,accountPage*15+15).map(code=><div key={code} style={rowStyle}>
    <strong style={{minWidth:120}}>{code}</strong>
    <select
     style={field}
     value={classes[code]}
     disabled={!editable}
     onChange={e=>update(CLASS_MAP,JSON.stringify({
      ...classes,[code]:e.target.value
     }))}
    >
     {model.classes.map(c=><option key={c}>{c}</option>)}
    </select>
    <button
     style={field}
     disabled={!editable}
     onClick={()=>{
      const next={...classes};
      delete next[code];
      update(CLASS_MAP,JSON.stringify(next));
     }}
    >Remove</button>
   </div>)}

   <p>{accountCodes.length} classified accounts</p>
  </section>}

  {section==='locations'&&<section style={panel}>
   <h2>Location account mappings</h2>
   <div style={rowStyle}>
    <select style={field}
     value={locationId}
     onChange={e=>setLocationId(e.target.value)}>
     {model.locations.map(l=>
      <option key={l.id} value={l.id}>{l.code} - {l.name}</option>
     )}
    </select>

    <select style={field} value={copyFrom}
     disabled={!editable}
     onChange={e=>setCopyFrom(e.target.value)}>
     <option value="">Copy approved mapping from...</option>
     {model.locations.filter(l=>l.id!==locationId).map(l=>
      <option key={l.id} value={l.id}>{l.code}</option>
     )}
    </select>

    <button style={field}
     disabled={!editable||!maps[copyFrom]||!locationId}
     onClick={()=>{
      if(window.confirm('Replace the selected location mapping?')){
       update(ACCOUNT_MAP,JSON.stringify({
        ...maps,[locationId]:{...maps[copyFrom]}
       }));
      }
     }}>Copy mapping</button>
   </div>

   <p>
    Required core roles mapped: {
     Object.keys(model.coreRoles).filter(r=>selectedMap[r]).length
    } / {Object.keys(model.coreRoles).length}
   </p>

   {roles.map(role=><div key={role} style={rowStyle}>
    <div style={{flex:1,minWidth:220}}>
     <strong>{role.replaceAll('_',' ')}</strong>
     {model.coreRoles[role]&&<div style={{fontSize:12,color:'#64748b'}}>
      Required class: {model.coreRoles[role]}
     </div>}
    </div>
    {accountSelect(selectedMap[role]||'',v=>setMapping(role,v))}
   </div>)}

   <div style={rowStyle}>
    <select
     style={field}
     value={newRole}
     disabled={!editable}
     onChange={e=>setNewRole(e.target.value)}
    >
     <option value="">Add another accounting role</option>
     {availableRoles.filter(r=>!roles.includes(r)).map(r=>
      <option key={r} value={r}>{r}</option>
     )}
    </select>
    {newRole&&accountSelect('',v=>{
     if(v){
      setMapping(newRole,v);
      setNewRole('');
     }
    })}
   </div>
  </section>}

  {section==='corrections'&&<>
   <section style={panel}>
    <h2>POS financial correction lifecycle</h2>
    {model.financial.filter(k=>
     k.startsWith('POS_FINANCIAL_CORRECTION_')
    ).map(flag)}
   </section>
   <section style={panel}>
    <h2>Correction accounts</h2>
    {model.correctionTypes.map(type=><div key={type} style={rowStyle}>
     <strong style={{flex:1,minWidth:220}}>{type.replaceAll('_',' ')}</strong>
     <label>
      Debit{' '}
      {accountSelect(corrections[type]?.debitAccountCode||'',v=>
       update(CORRECTION_MAP,JSON.stringify({
        ...corrections,
        [type]:{
         debitAccountCode:v,
         creditAccountCode:corrections[type]?.creditAccountCode||''
        }
       }))
      )}
     </label>
     <label>
      Credit{' '}
      {accountSelect(corrections[type]?.creditAccountCode||'',v=>
       update(CORRECTION_MAP,JSON.stringify({
        ...corrections,
        [type]:{
         debitAccountCode:corrections[type]?.debitAccountCode||'',
         creditAccountCode:v
        }
       }))
      )}
     </label>
     <button style={field} disabled={!editable} onClick={()=>{
      const next={...corrections};
      delete next[type];
      update(CORRECTION_MAP,JSON.stringify(next));
     }}>Clear</button>
    </div>)}
    <label>Period treatment{' '}
     <select
      style={field}
      disabled={!editable}
      value={values[CORRECTION_POLICY]||''}
      onChange={e=>update(CORRECTION_POLICY,e.target.value||null)}
     >
      <option value="">Not configured</option>
      <option value="CURRENT_PERIOD_ADJUSTMENT">Current-period adjustment</option>
     </select>
    </label>
   </section>
  </>}

  {section==='history'&&<section style={panel}>
   <h2>Configuration history</h2>
   {!model.history.length&&<p>No configuration changes recorded.</p>}
   <RegisterPages page={historyIndex} size={15} count={model.history.length} onPage={setHistoryIndex}/>
   {model.history.slice(historyIndex*15,historyIndex*15+15).map(item=><div key={item.id} style={rowStyle}>
    <strong style={{flex:1}}>{item.action.replaceAll('_',' ')}</strong>
    <span>{item.actor?.email||'Authorized user'}</span>
    <small>{new Date(item.createdAt).toLocaleString()}</small>
   </div>)}
  </section>}

  {review==='changes'&&model.imported&&!model.pending&&changed.length>0&&
   <RecordWorkspace title="Review configuration changes" busy={busy}
    onBack={()=>setReview('')} feedback={error?<p role="alert">{error}</p>:null}>
   <ul>{changed.map(k=><li key={k}>{labels[k]||k}</li>)}</ul>
   <textarea
    style={{...field,width:'min(100%,650px)'}}
    rows={3}
    maxLength={500}
    placeholder="Reason for configuration change"
    value={reason}
    onChange={e=>setReason(e.target.value)}
   />
   <div style={{display:'flex',gap:10,marginTop:12}}>
    <button
     style={button}
     disabled={busy||reason.trim().length<5}
     onClick={()=>action('/save',{
      values,
      reason:reason.trim(),
      expectedVersion:model.version
     })}
    >{changed.some(k=>!model.operational.includes(k))
       ?'Submit for authorization':'Apply changes'}</button>
    <button style={field} disabled={busy} onClick={()=>{
     if(!window.confirm('Discard all unsaved configuration changes?'))return;
     setReview('');setValues(model.values);
     setReason('');
    }}>Discard changes</button>
   </div>
   </RecordWorkspace>}
 </main>;
}
