'use client';
import {useRef,useState} from 'react';
import s from './financial-setup.module.css';

type Row=Record<string,any>;
type Props={csv:string;day:string;version:number;locked:boolean;balanced:boolean;restore:(csv:string,day:string)=>void};
export default function ClientPosting({csv,day,version,locked,balanced,restore}:Props){
 const [view,show]=useState<Row|null>(null),[message,tell]=useState(''),[error,fail]=useState('');
 const [busy,wait]=useState(false);
 const guard=useRef(false);
 const phrase=view?.stage==='STOCK'?'IMPORT CLIENT STOCK':'POST CLIENT OPENING';
 async function run(action:string,form?:HTMLFormElement){
  if(guard.current||locked&&action!=='LOAD')return;
  const entry=form?new FormData(form):null;
  if(entry&&(!view?.key||entry.get('confirmation')!==phrase||!window.confirm(phrase+' on the connected ERP for '+day+'? This writes permanent financial or stock records.')))return;
  guard.current=true;wait(true);fail('');tell('');
  try{
   const payload=action==='LOAD'?{action}:{action,day,version,csv,...(entry?{
    cashCounts:Object.fromEntries((view?.plan??[]).map((p:Row)=>[p.site.id,{
     amount:entry.get('count-'+p.site.id),reference:entry.get('proof-'+p.site.id)}])),
    key:view?.key,confirmation:entry.get('confirmation'),ownerPassword:entry.get('password'),
    ownerReason:entry.get('reason'),ownerConfirmation:'AUTHORIZE AS OWNER',
    operationsPaused:entry.has('pause'),backupVerified:entry.has('backup'),reviewed:entry.has('review')
   }:{})};
   const res=await fetch('/api/v1/enterprise-configuration/runtime-settings/client-opening',{
    method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',cache:'no-store',body:JSON.stringify(payload)});
   const data=await res.json().catch(()=>null);
   if(!res.ok||!data)throw Error(typeof data?.message==='string'?data.message:'Could not verify the server response.');
   if(action==='LOAD'){
    show(data.record?{...data.record,savedStage:data.stage,key:null}:null);
    tell(data.stage==='EMPTY'?'No saved client opening found.':data.stage==='POSTED'?'Client journals posted.':'Stock imported. Review valuations and accounting before posting.');
   }else if(entry){
    if(!data.saved)throw Error('Result unknown.');
    show(null);
    tell(action==='STOCK'?'Stock loaded. Keep operations paused. Approve valuations, activate costing and post inventory opening journals. Then restore the saved worksheet and preview again.':'Opening journals posted. Review the saved record and statements. Do not enter these amounts again.');
   }else show(data);
  }catch(e){show(null);fail((e instanceof Error?e.message:'Request failed.')+(entry?' Load the saved record before retrying.':''))}
  finally{form?.reset();guard.current=false;wait(false)}
 }
 return <section>
  <h3>Owner review · live client database</h3>
  <p>Use a clean ERP with no test data. Balance each location separately, including its own opening equity. The opening date must match the Pakistan date of the approved accounting cutover. Save a dated draft before leaving.</p>
  <p>Stock, when included, is loaded first, with valuation requests awaiting approval. Journal posting is separate. At posting, confirm the physical petty cash at each location. It becomes available once. Do not fund it again. Opening invoices appear separately in Khata.</p>
  <div className={s.group}>
   <button type="button" disabled={busy} onClick={()=>run('LOAD')}>Load saved client record</button>
   <button type="button" disabled={locked||busy||!balanced||!day} onClick={()=>run('PREVIEW')}>Preview client opening</button>
   <a href="/admin/inventory-costing" target="_blank" rel="noreferrer">Inventory costing ↗</a>
   <a href="/admin/accounting-integration" target="_blank" rel="noreferrer">Accounting ↗</a>
  </div>
  {busy&&<p role="status">Checking the connected database…</p>}
  {message&&<p role="status">{message}</p>}
  {error&&<p role="alert">{error}</p>}
  {view&&<>
   <h3>{view.savedStage?'Saved record':view.stage==='STOCK'?'Stock import only · journal lines are proposed':'Post opening journals'} · {view.day}</h3>
   <p>{view.units} units · PKR {view.stockValue} stock · PKR {view.total} on each side of the worksheet</p>
   {view.savedStage==='VALUATION'&&<button type="button" disabled={busy} onClick={()=>{
    if(!csv||window.confirm('Replace this worksheet with the saved stock import?')){restore(view.csv,view.day);show(null)}
   }}>Restore imported worksheet</button>}
   {view.plan.map((p:Row)=><details key={p.site.id} open>
    <summary>{p.site.code} · {p.stock.length} stock lines</summary>
    <div className={s.scroll}><table><thead><tr><th>Account</th><th>Purpose</th><th>Debit</th><th>Credit</th></tr></thead>
     <tbody>{p.lines.map((l:Row)=><tr key={l.role}><td>{l.accountCode}</td><td>{l.role}</td><td>{l.debit}</td><td>{l.credit}</td></tr>)}</tbody></table></div>
    {!!p.stock.length&&<details><summary>Stock quantities and total costs</summary><div className={s.scroll}>{p.stock.map((r:Row)=><p key={r.sku}>{r.sku} · {r.qty} units · PKR {r.total}</p>)}</div></details>}
   </details>)}
   {!!view.invoices.length&&<div className={s.scroll}>{view.invoices.map((i:Row,n:number)=><p key={n}>{i.location} · {i.role} · {i.name} ({i.party}) · {i.ref} · due {i.due} · PKR {i.amount}</p>)}</div>}
   {view.records?.map((r:Row)=><p key={r.id}>{r.site} · journal {r.id}</p>)}
   {view.key&&<form onSubmit={e=>{e.preventDefault();void run(view.stage,e.currentTarget)}}>
    <fieldset disabled={busy||locked}>
     <legend>Authorize {view.stage==='STOCK'?'stock import only':'journal posting only'}</legend>
     {view.stage==='POST'&&view.plan.map((p:Row)=>{
      const cash=p.lines.find((l:Row)=>l.role==='PETTY_CASH');
      return cash?<div key={p.site.id} className={s.group}>
       <label>{p.site.code} · Counted petty cash (PKR) <input required inputMode="decimal" name={'count-'+p.site.id}/></label>
       <label>Count sheet reference <input required minLength={3} maxLength={160} name={'proof-'+p.site.id}/></label>
       <small>Count must equal PKR {cash.debit}. Stop and reconcile any difference before posting.</small>
      </div>:null;
     })}
     <label><input required type="checkbox" name="backup"/> I verified a restorable backup of the correct client database.</label>
     <label><input required type="checkbox" name="pause"/> Trading and all other stock and finance operations are paused.</label>
     <label><input required type="checkbox" name="review"/> I checked every location, account, balance and invoice against the client records.</label>
     <div className={s.group}>
      <label>Reason<input required name="reason" minLength={10} maxLength={200}/></label>
      <label>Type {phrase}<input required name="confirmation" pattern={phrase} autoComplete="off"/></label>
      <label>Owner password<input required type="password" name="password" autoComplete="current-password"/></label>
     </div>
     <button type="submit">{view.stage==='STOCK'?'Authorize stock import':'Authorize journal posting'}</button>
    </fieldset>
   </form>}
  </>}
 </section>;
}
