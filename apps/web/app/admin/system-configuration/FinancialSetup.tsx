'use client';
import {useEffect,useState,useRef} from 'react';
import {propose,header,clientHeader,isInvoice,example,verify,money,credits,roles,chart,pos} from './setupModel';
import type {Snapshot,Values} from './setupModel';
import ClientOpening,{names,type Parties} from './ClientOpening';
import ClientPosting from './ClientPosting';
import TestOpening from './TestOpening';
import styles from './financial-setup.module.css';

type Props={
 values:Values;version:number;core:Record<string,string>;editable:boolean;dirty:boolean;
 corrections:string[];stage:(patch:Values)=>void;go:(key:string)=>void;
};
function download(name:string,data:string){
 const url=URL.createObjectURL(new Blob([data],{type:'text/csv;charset=utf-8'}));
 const link=document.createElement('a');link.href=url;link.download=name;link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function message(e:unknown){return e instanceof Error?e.message:'Check the selected file or reload the page.'}
async function read(url:string){
 const r=await fetch('/api/v1/'+url,{cache:'no-store',credentials:'same-origin'});
 if(!r.ok)throw Error('Could not read '+url+'. Refresh the session and retry.');
 return r.json();
}
export default function FinancialSetup({values,version,core,editable,dirty,corrections,stage,go}:Props){
 const [data,setData]=useState<Snapshot|null>(null);
 const [skus,setSkus]=useState<string[]>([]);
 const [step,next]=useState(0);
 const [mode,setMode]=useState('Existing business');
 const [test,setTest]=useState(false);
 const [party,setParty]=useState(''),[issued,setIssued]=useState(''),[due,setDue]=useState('');
 const [payroll,setPayroll]=useState(true);
 const [location,locate]=useState('');
 const [role,setRole]=useState('RETAIL_CASH');
 const invoice=!test&&isInvoice(role);
 const [ref,setRef]=useState('');
 const [qty,setQty]=useState('');
 const [value,setValue]=useState('');
 const [day,date]=useState('');
 const [parties,setParties]=useState<Parties|null>(null);
 const [csv,setCsv]=useState('');
 const [downloaded,mark]=useState('');
 const draft=csv?JSON.stringify([csv,day,mode,test]):'';
 const changed=!!draft&&draft!==downloaded;
 useEffect(()=>{
  if(!changed)return;
  const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=''};
  window.addEventListener('beforeunload',warn);
  return ()=>window.removeEventListener('beforeunload',warn);
 },[changed]);
 const editor=useRef<HTMLTextAreaElement>(null);
 function focusRow(row:number){
  const field=editor.current;
  if(!field)return;
  const section=field.closest('details');
  if(section)section.open=true;
  const lines=field.value.split('\n');
  const start=lines.slice(0,row-1).reduce((n,line)=>n+line.length+1,0);
  field.focus();field.setSelectionRange(start,start+(lines[row-1]?.length??0));
  field.scrollIntoView({block:'center'});
 }
 const [error,fail]=useState('');
 const [loading,wait]=useState(false);
 const [revision,reload]=useState(0);
 const [choice,pick]=useState('');
 const [pairs,assign]=useState<Record<string,Record<string,string>>>({});
 useEffect(()=>{
  let live=true;wait(true);fail('');setData(null);
  Promise.all([read('enterprise-configuration/runtime-settings/operational-readiness'),read('catalog/products')])
   .then(([snapshot,products])=>{
    if(!live)return;
    const ids:string[]=products.filter((p:any)=>p.active&&['FOOTWEAR','ACCESSORY'].includes(p.enterpriseItemClass))
     .flatMap((p:any)=>p.variants.filter((v:any)=>v.active).map((v:any)=>v.sku));
    setSkus(ids.sort());setData(snapshot);
   }).catch(e=>{if(live)fail(message(e))}).finally(()=>{if(live)wait(false)});
  return ()=>{live=false};
 },[revision,version]);
 useEffect(()=>{
  let active=true;setParties(null);
  if(!test&&step===3&&data&&editable){
   read('expenses/client-opening-parties').then(p=>{
    if(active&&Array.isArray(p.customers)&&Array.isArray(p.suppliers))setParties(p);
   }).catch(()=>{if(active)setParties(null)});
  }
  return ()=>{active=false};
 },[test,step,data,editable]);
 const sites=data?.sites??[];
 const target=sites.find(s=>s.id===choice)??sites[0];
 let plan:ReturnType<typeof propose>|undefined;
 let summary:ReturnType<typeof verify>|undefined;
 let planning='',validation='';
 try{if(data)plan=propose(values,sites,core,payroll)}catch(e){planning=message(e)}
 try{if(csv&&data)summary=verify(csv,sites,skus,!test)}catch(e){validation=message(e)}
 const imbalanced=summary?.locations.filter(l=>l.difference!==0)??[];
 const remaining=data?.checks.filter(c=>!c.ready)??[];
 const locked=!editable||dirty||!data||version!==data.version||data.pending||loading;
 const previewReason=
  loading||!data?'Waiting for the saved configuration and catalog.':
  version!==data.version?'Settings changed. Save the CSV, use Refresh at the top of System configuration, then reopen the file.':
  data.pending?'A proposal is pending. Open Review proposal at the top of System configuration. After a decision, refresh the checks.':
  dirty?'Open Review unsaved changes at the top of System configuration. Resolve the edits before previewing.':
  !editable?(version===0?'Import the current configuration first.':'Settings are temporarily locked. Check for a pending proposal at the top of the page or wait for saving to finish.'):
  csv.length>=10000?'Use the original Walkify test CSV under 10,000 characters.':
  !summary?.balanced?'Correct the worksheet errors and balance the totals first.':'';
 const template=()=>download(test?'Walkify-opening.csv':'Walkify-client-opening.csv',(test?header:clientHeader)+'\r\n');
 function append(){
  try{
   const account=location||sites[0]?.code;
   if(!account||!ref.trim()||!value.trim()||/[,"\r\n]/.test(ref+account+value+qty))throw Error('Fill in the location, reference and amount. Use plain text without commas or quotes.');
   const row=[account,role,ref.trim(),role==='STOCK'?qty:'',role==='STOCK'?value:'',
    role!=='STOCK'&&!credits.has(role)?value:'',credits.has(role)?value:''].join(',');
   const legacy=!test&&csv.trim().split(/\r?\n/)[0]===header;
   if(legacy&&invoice)throw Error('Use the client template to add invoice details.');
   if(invoice&&/[,\r\n"]/.test(party))throw Error('Use a plain party code.');
   if(invoice&&(!day||issued>day||!(role==='ACCOUNTS_RECEIVABLE'?parties?.customers:parties?.suppliers)?.some(p=>p.code===party)))
    throw Error('Select an active party and check the invoice against the opening date.');
   const extra=test||legacy?'':invoice?','+[party.trim(),issued,due].join(','):',,,';
   if(!test&&csv.trim().split(/\r?\n/).length>5000)throw Error('Use up to 5,000 lines.');
   const updated=(csv.trim()||(test?header:clientHeader))+'\r\n'+row+extra;
   const checked=verify(updated,sites,skus,!test);
   if(checked.errors.length)throw Error(checked.errors[0]);
   setParty('');setIssued('');setDue('');setCsv(updated);setRef('');setValue('');setQty('');fail('');
  }catch(e){fail(message(e))}
 }
 const add=()=>{
  if(!plan||locked)return;
  stage(plan.result);
 };
 const saved=JSON.parse(values[pos]||'{}')??{};
 const codes=Object.keys(JSON.parse(values[chart]||'{}')).sort();
 const missing=corrections.filter(k=>!saved[k]);
 const complete=missing.every(k=>pairs[k]?.debitAccountCode&&pairs[k]?.creditAccountCode&&pairs[k].debitAccountCode!==pairs[k].creditAccountCode);
 const sections=['Business','Accounts','POS corrections','Opening balances','Readiness'];
 return <section className={styles.wizard}>
  <header><div><small>FINANCE · STEP {step+1} OF 5</small><h2>{sections[step]}</h2></div>
   <button disabled={loading} onClick={()=>reload(r=>r+1)}>Refresh checks</button></header>
  <nav>{sections.map((s,i)=><button key={s} aria-pressed={step===i} onClick={()=>next(i)}>{i+1}. {s}</button>)}</nav>
  {csv&&<p role="status">{changed?'Worksheet changes in this tab. '+(test?'Download the CSV':'Download the dated draft')+' before leaving.':'Download requested. Check the saved file before leaving.'}
   {step!==3&&<button type="button" onClick={()=>next(3)}>Return to worksheet</button>}</p>}
  {error&&<p role="alert">{error}</p>}
  {loading&&<p>Reading the current catalog and readiness checks…</p>}
  {data&&<>
   {data.version!==version&&<p role="alert">Configuration changed. Save your worksheet locally and refresh System configuration.</p>}
   {step===0&&<>
    <div className={styles.group}>
     <label>Business type<select value={mode} onChange={e=>setMode(e.target.value)} disabled={!!csv}>
      <option>Existing business</option><option>New business</option></select></label>
     <label>Worksheet purpose<select disabled={!!csv} value={test?'test':'live'} onChange={e=>(setTest(e.target.value==='test'),setRole(e.target.value==='test'?'STOCK':'RETAIL_CASH'),setParty(''),setRef(''),setQty(''),setValue(''),setIssued(''),setDue(''))}>
      <option value="test">Testing with sample figures</option><option value="live">Client preparation</option></select></label>
    </div>
    <h3>Where to start</h3>
    {dirty||data.pending||version!==data.version?<p role="alert">Resolve unsaved or pending configuration changes and refresh before previewing an opening.</p>:
     !sites.length?<p>Add active locations before assigning accounts.</p>:
     planning||plan?.additions.length?<p>Review account assignments for {sites.length} locations first.</p>:
     <p>Review opening figures or resume your saved record. Check for existing activity before adding balances.</p>}
    <div className={styles.group}>
     <a href="/admin/locations" target="_blank" rel="noreferrer">Manage locations ↗</a>
     <button type="button" onClick={()=>next(1)}>Accounts · {plan?plan.additions.length+' proposed additions':'review'}</button>
     <button type="button" onClick={()=>next(3)}>{csv?'Resume worksheet':'Opening balances'}</button>
     <button type="button" onClick={()=>next(4)}>Readiness · {remaining.length} flagged</button>
    </div>
    <p>{mode==='Existing business'?'Reconcile existing stock, cash, bank and open invoices at one agreed date.':'Start with verified funding and any opening obligations. Record subsequent purchases through Procurement.'}</p>
    <p>{test?'Testing uses the connected ERP. Only use sample balances on a test database.':'Drafts stay in this browser tab until downloaded. Preview sends the worksheet to this ERP. Saving records requires separate owner authorization.'}</p>
    <table><thead><tr><th>Active location</th><th>Units</th><th>Cashiers</th><th>Devices</th></tr></thead>
     <tbody>{sites.map(s=><tr key={s.id}><td>{s.name} · {s.code}</td><td>{s.units}</td><td>{s.type==='BRANCH'?s.cashiers:'—'}</td><td>{s.type==='BRANCH'?s.devices:'—'}</td></tr>)}</tbody></table>
    <p>{skus.length} active merchandise SKUs · {data.counts.purchaseOrders} purchase orders · {data.counts.receipts} receipts · {data.counts.journals} journals</p>
   </>}
   {step===1&&<>
    <p>Propose shared account codes with a separate mapping for every active location. Existing assignments stay in place. Review classifications before authorization.</p>
    <label><input type="checkbox" checked={payroll} onChange={e=>setPayroll(e.target.checked)}/> Include payroll mappings without enabling payroll</label>
    {planning&&<p role="alert">{planning}</p>}
    {plan&&<>
     <h3>{Object.keys(plan.classes).length} account codes after review · {plan.additions.length} new mappings</h3>
     <select aria-label="Preview location" value={target?.id??''} onChange={e=>pick(e.target.value)}>
      {sites.map(s=><option value={s.id} key={s.id}>{s.code} · {plan?.additions.filter(r=>r.site===s.code).length} additions</option>)}
     </select>
     <div className={styles.scroll}><table><thead><tr><th>New role</th><th>Code</th><th>Classification</th></tr></thead><tbody>
      {plan.additions.filter(r=>r.site===target?.code).map(r=><tr key={r.role}><td>{r.role.replaceAll('_',' ')}</td><td>{r.code}</td><td>{r.kind}</td></tr>)}
     </tbody></table></div>
     <p>Special clearing accounts, discounts, external cash and expense cards require separate review. No posting or release switch will change.</p>
     <button onClick={()=>download('Walkify-proposed-accounts.csv',['location,role,code,classification',...(plan?.additions??[]).map(r=>[r.site,r.role,r.code,r.kind].map(cell=>'"'+cell.replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"').join(','))].join('\r\n'))}>Export proposed mappings</button>
     {(data.counts.journals>0||values.R12_ACCOUNTING_POSTING_ENABLED==='true')&&<p role="alert">Posting or journals already exist. Use the controlled account extension process.</p>}
     {locked&&<p>Resolve pending or unsaved changes before preparing another proposal.</p>}
     <button disabled={locked||!plan.additions.length||values.R12_ACCOUNTING_POSTING_ENABLED==='true'||data.counts.journals>0}
      onClick={add}>Review proposed accounts for all locations</button>
     <button onClick={()=>go('locations')}>Inspect location mappings</button>
    </>}
   </>}
   {step===2&&<>
    <p>Use confirmed debit and credit accounts for each correction. No correction or payment is executed here. Existing pairs are preserved. Skip this step if your accountant has not reviewed them.</p>
    {corrections.map(k=><div key={k}><h3>{k.replaceAll('_',' ')}</h3>
     <div className={styles.group}>{['debitAccountCode','creditAccountCode'].map(side=><label key={side}>{side==='debitAccountCode'?'Debit':'Credit'}
      <select disabled={!!saved[k]||locked} value={saved[k]?.[side]??pairs[k]?.[side]??''}
       onChange={e=>assign({...pairs,[k]:{...pairs[k],[side]:e.target.value}})}>
       <option value="">Choose a classified account</option>
       {codes.map(code=><option key={code}>{code}</option>)}
      </select></label>)}</div></div>)}
    <button disabled={!missing.length||locked||!complete} onClick={()=>stage({[pos]:JSON.stringify({...pairs,...saved})})}>Review correction assignments</button>
   </>}
   {step===3&&<>
    {test?<p>{mode} · Testing · The test stock load requires separate authorization. Save a CSV before leaving this page.</p>:<small>{mode} · Client preparation</small>}
    {!test&&<ClientOpening data={data} csv={csv} setCsv={setCsv} skus={skus} summary={summary} onDownload={()=>mark(draft)}
     day={day} date={date} parties={parties} mode={mode} setMode={setMode} locked={locked}/>}
    <details><summary>{test?'Enter a balance or stock line':'Add cash, a bank balance, an invoice or another item'}</summary>
     <div className={styles.group}>
      <label>Location<select value={location||sites[0]?.code||''} onChange={e=>locate(e.target.value)}>{sites.map(l=><option key={l.id}>{l.code}</option>)}</select></label>
      <label>Balance type<select value={role} onChange={e=>{setParty('');setIssued('');setDue('');setRole(e.target.value);setRef('');setQty('');setValue('')}}>{roles.map(r=><option value={r} key={r}>{test?r.replaceAll('_',' '):names[r]??r.replaceAll('_',' ').toLowerCase()}</option>)}</select></label>
      {role==='STOCK'?<>
       <label>SKU<select value={ref} onChange={e=>setRef(e.target.value)}><option value="">Choose SKU</option>{skus.map(k=><option key={k}>{k}</option>)}</select></label>
       <label>Units<input type="number" min="1" value={qty} onChange={e=>setQty(e.target.value)}/></label>
      </>:<label>{invoice?'Invoice reference':'Account or document reference'}<input value={ref} maxLength={160} onChange={e=>setRef(e.target.value)}/></label>}
      {invoice&&<>
       <label>{role==='ACCOUNTS_RECEIVABLE'?'Customer':'Supplier'} <select value={party} onChange={e=>setParty(e.target.value)}>
        <option value="">Select party</option>
        {(role==='ACCOUNTS_RECEIVABLE'?parties?.customers:parties?.suppliers)?.map(p=><option key={p.code} value={p.code}>{p.name} · {p.code}</option>)}
       </select></label>
       <label>Invoice date<input type="date" max={day} value={issued} onChange={e=>setIssued(e.target.value)}/></label>
       <label>Due date<input type="date" min={issued} value={due} onChange={e=>setDue(e.target.value)}/></label>
      </>}
      <label>{invoice?'Outstanding':role==='STOCK'?'Unit cost':!test?'Amount':credits.has(role)?'Credit':'Debit'} (PKR)<input type="number" min="0.01" step="0.01" value={value} onChange={e=>setValue(e.target.value)}/></label>
     </div>
     <button onClick={append}>Add to worksheet</button>
    </details>
    <button onClick={template}>Download blank CSV</button>
    {test&&mode==='Existing business'&&<button disabled={!!csv} onClick={()=>{try{fail('');setCsv(example(sites,skus))}catch(e){fail(message(e))}}}>Build test example</button>}
    <label>Import worksheet <input type="file" accept=".csv" disabled={!!csv} onChange={async e=>{
     const file=e.target.files?.[0];e.target.value='';if(!file)return;
     try{fail('');if(file.size>1000000)throw Error('File exceeds 1 MB');setCsv(await file.text())}catch(err){fail(message(err))}
    }}/></label>
    <details><summary>CSV fields and supported roles</summary>
     <p>Use active location codes. STOCK uses the exact SKU as reference, quantity and unit cost only. Other rows use an account or invoice reference and one positive amount. Leave unused cells blank. Keep customer and supplier invoices separate.</p>
     <p>Debit · {roles.filter(k=>k!=='STOCK'&&!credits.has(k)).join(', ')}</p>
     <p>Credit · {Array.from(credits).join(', ')}</p>
    </details>
    {csv&&<>
     <button onClick={()=>{if(window.confirm('Clear this worksheet from the browser?')){setCsv('');date('');fail('')}}}>Clear worksheet</button>
     <details><summary>Review or edit CSV rows</summary>
      <textarea ref={editor} wrap="off" aria-label="Opening worksheet" rows={10} style={{width:'100%',fontFamily:'monospace'}} maxLength={1000000} value={csv} onChange={e=>setCsv(e.target.value)}/>
     </details>
     {validation&&<p role="alert">{validation} <button type="button" onClick={()=>focusRow(1)}>Review file</button></p>}
     {summary&&<>
      <h3>{summary.balanced?'Debits equal credits · review checks separately':'Review required'} · {summary.count} valid rows</h3>
      <p>{summary.units} pairs or units · PKR {money(summary.stock)} stock</p>
      <p>Debits {money(summary.debit)} · Credits {money(summary.credit)} · Difference {money(summary.debit-summary.credit)}</p>
      {summary.errors.length>0&&<div role="alert">{summary.errors.length} invalid rows. Select an error to edit its line.
       <div className={styles.scroll}>{summary.errors.map((problem,i)=>
        <div key={i}><button type="button" onClick={()=>focusRow(Number(/^Row (\d+)/.exec(problem)?.[1]??1))}>{problem}</button></div>)}</div></div>}
      {test&&mode==='Existing business'&&(
       previewReason||locked?<div>
        <button type="button" disabled aria-describedby="stock-preview-reason">Preview test stock</button>
        <p id="stock-preview-reason" role="alert">{previewReason||'Refresh checks to update the configuration status.'}</p>
       </div>:<TestOpening key={version+':'+csv} csv={csv} version={version}/>
      )}
      <div className={styles.scroll}><table><tbody>{Array.from(summary.totals).map(([role,total])=><tr key={role}><td>{role}</td><td>PKR {money(total)}</td></tr>)}</tbody></table></div>
      {!test&&summary.invoices.length>0&&<details><summary>Open invoices · {summary.invoices.length} valid rows</summary>
       <div className={styles.scroll}><table><thead><tr>{['Location','Type','Party code','Invoice','Issued','Due','Outstanding PKR'].map(x=><th key={x}>{x}</th>)}</tr></thead>
       <tbody>{summary.invoices.map((r,i)=><tr key={i}><td>{r.location}</td><td>{r.role==='ACCOUNTS_RECEIVABLE'?'Customer':'Supplier'}</td><td>{r.party}</td><td>{r.ref}</td><td>{r.issued}</td><td>{r.due}</td><td>{money(r.amount)}</td></tr>)}</tbody></table></div>
      </details>}
      <p>Check references and amounts against source documents. A balanced worksheet does not establish customer or supplier balances in Walkify.</p>
      <button disabled={!!summary.errors.length} onClick={()=>{download((test?'TEST-':'CLIENT-')+'Walkify-opening-unposted.csv',csv);if(test)mark(draft)}}>Save worksheet CSV</button>
     </>}
    </>}
    {!test&&!!summary?.balanced&&imbalanced.length>0&&<p role="alert">Overall totals match, but {imbalanced.length} locations differ. Check the location table above before previewing.</p>}
    {!test&&<ClientPosting key={JSON.stringify([csv,day,version])} csv={csv} day={day} version={version} locked={locked}
     balanced={!!summary?.balanced&&!imbalanced.length} restore={(contents,d)=>{setCsv(contents);date(d);fail('')}}/>}
   </>}
   {step===4&&<>
    <p>Last checked {new Date(data.checkedAt).toLocaleString()} · Saved database state only. The worksheet is excluded.</p>
    <h3>{remaining.length} of {data.checks.length} checks need attention</h3>
    {remaining.map(c=><div key={c.key}><p><b>{c.key}</b> · {c.detail}</p>
     {c.key==='accounting'&&<button type="button" onClick={()=>next(1)}>Review account setup</button>}
     {c.key==='costing'&&<a target="_blank" rel="noreferrer" href="/admin/inventory-costing">Review inventory costing ↗</a>}
     {c.key==='terminals'&&<button type="button" onClick={()=>next(0)}>Check branch devices and cashiers</button>}
    </div>)}
    <button type="button" onClick={()=>go('go-live')}>Open full readiness checks</button>
    {data.financialLocations.map(l=><p key={l.code}>{l.code} · {l.reviewed}/{l.required} documentary roles reviewed</p>)}
    <p>Verify physical counts, opening liabilities, backup and independent evidence before authorizing cutover. These links open the existing controlled workflows.</p>
    <button onClick={()=>go('financial')}>Financial controls</button><button onClick={()=>go('release')}>Financial release</button>
    <p><a href="/admin/inventory-costing" target="_blank" rel="noreferrer">Costing readiness</a> · <a href="/admin/financial-cutover" target="_blank" rel="noreferrer">Opening documentation</a></p>
   </>}
   <footer><button disabled={!step} onClick={()=>next(step-1)}>Back</button>
    {step<4&&<button onClick={()=>next(step+1)}>Next · {sections[step+1]}</button>}</footer>
  </>}
 </section>
}
