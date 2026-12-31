'use client';
import {useState} from 'react';
import styles from './financial-setup.module.css';

type Preview={stage:'STOCK'|'DONE';key?:string;saved?:boolean;summary:{
 location:string;units:number;value:number;equity:number;
 lines:{role:string;account:string;debit:number;credit:number}[];
}[]};
const amount=(v:number)=>v.toLocaleString('en-PK');

export default function TestOpening({csv,version}:{csv:string;version:number}){
 const [preview,show]=useState<Preview|null>(null);
 const [busy,wait]=useState(false);
 const [error,fail]=useState('');
 const [backup,verify]=useState(false);
 const [paused,pause]=useState(false);
 const [reason,explain]=useState('');
 const [password,enter]=useState('');
 const [confirmation,confirmText]=useState('');
 const ready=backup&&paused&&reason.trim().length>=10&&password.length>0&&confirmation==='IMPORT TEST STOCK';
 async function run(save:boolean){
  if(busy)return;
  if(save&&(!ready||!preview?.key||!window.confirm('Add 800 pairs to the connected Walkify database and request 30 valuations? This changes available stock.')))return;
  wait(true);fail('');show(null);
  const body=save?{csv,version,action:'STOCK',key:preview?.key,backupVerified:backup,operationsPaused:paused,
   ownerPassword:password,ownerReason:reason,ownerConfirmation:'AUTHORIZE AS OWNER',confirmation}:{csv,version,action:'PREVIEW'};
  enter('');confirmText('');verify(false);pause(false);
  try{
   const r=await fetch('/api/v1/enterprise-configuration/runtime-settings/test-opening',{
    method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',cache:'no-store',body:JSON.stringify(body)
   });
   const data=await r.json();
   if(!r.ok||!Array.isArray(data?.summary)||!['STOCK','DONE'].includes(data.stage)||save&&!data.saved)
    throw Error(typeof data?.message==='string'?data.message:'Unexpected response.');
   show(data);
  }catch(e){fail((e instanceof Error?e.message:'Request failed.')+' Refresh and preview saved stock before trying again.')}
  finally{wait(false)}
 }
 return <section>
  <h3>Test opening stock · connected database</h3>
  <p>Only the original 38-row Walkify test file is accepted. Preview checks the saved accounts, locations and stock. No automatic import.</p>
  <button type="button" disabled={busy} onClick={()=>run(false)}>{busy?'Checking…':'Preview test stock'}</button>
  {error&&<p role="alert">{error}</p>}
  {preview&&<>
   <div className={styles.scroll}><table><thead><tr><th>Location</th><th>Pairs</th><th>Stock PKR</th><th>Proposed equity PKR</th></tr></thead>
    <tbody>{preview.summary.map(s=><tr key={s.location}><td>{s.location}</td><td>{s.units}</td><td>{amount(s.value)}</td><td>{amount(s.equity)}</td></tr>)}</tbody></table></div>
   <details><summary>Future ledger proposal only · equity split by location net assets</summary>
    <p>The worksheet assigns all equity to the warehouse. This illustration allocates the same total across locations and assumes a later inventory offset. No financial entries will be saved.</p>
    {preview.summary.map(s=><div key={s.location} className={styles.scroll}><h4>{s.location}</h4><table>
     <thead><tr><th>Account</th><th>Role</th><th>Debit</th><th>Credit</th></tr></thead>
     <tbody>{s.lines.map((l,i)=><tr key={i}><td>{l.account}</td><td>{l.role}</td><td>{amount(l.debit)}</td><td>{amount(l.credit)}</td></tr>)}</tbody>
    </table></div>)}
   </details>
   {preview.saved||preview.stage==='DONE'?<p role="status">Stock import recorded. Refresh Readiness and review Inventory costing before trading. Valuation approval is separate.</p>:
    <fieldset disabled={busy}>
     <legend>Owner authorization · stock only</legend>
     <p>800 pairs will become available immediately. This creates 30 pending valuation requests. No cash, invoices, journals or activation. Keep operations paused through valuation review.</p>
     <label><input type="checkbox" checked={backup} onChange={e=>verify(e.target.checked)}/> I verified a restorable backup.</label>
     <label><input type="checkbox" checked={paused} onChange={e=>pause(e.target.checked)}/> All stock operations are paused on this test database.</label>
     <label>Reason (10–200 characters)<input maxLength={200} value={reason} onChange={e=>explain(e.target.value)}/></label>
     <label>Type IMPORT TEST STOCK<input autoComplete="off" value={confirmation} onChange={e=>confirmText(e.target.value)}/></label>
     <label>Owner password<input type="password" autoComplete="current-password" value={password} onChange={e=>enter(e.target.value)}/></label>
     <button type="button" disabled={!ready||!preview.key} onClick={()=>run(true)}>Authorize as owner and import test stock</button>
    </fieldset>}
  </>}
 </section>
}
