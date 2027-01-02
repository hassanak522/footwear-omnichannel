'use client';
import {useRef,useState} from 'react';
import type {Item} from './Khata';
import s from './simple-finance.module.css';

function paisa(raw?:string|null){
 if(!raw||!/^\d+(\.\d{1,2}0*)?$/.test(raw))return NaN;
 const [whole,part='']=raw.split('.');
 const value=Number(whole+part.padEnd(2,'0').slice(0,2));
 return Number.isSafeInteger(value)?value:NaN;
}
const format=(v:number)=>(v/100).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
const nowPK=()=>new Date(Date.now()+18000000).toISOString().slice(0,16);

export function paymentLimit(r:Item,buyer:boolean){
 const opening=!!r.client||r.id==='opening';
 const supplier=!buyer&&!opening;
 const max=opening?paisa(r.open):buyer?paisa(r.open)-paisa(r.pending):Math.min(paisa(r.open),paisa(r.available));
 const ready=max>0&&(opening?!!r.key:supplier?!!(r.parentId&&r.parentJournalId&&r.locationId):r.kind==='Wholesale');
 return {max,ready,opening};
}

export default function Money({row:r,buyer,close}:{row:Item;buyer:boolean;close:()=>void}){
 const client=!!r.client;
 const opening=client||r.id==='opening';
 const phrase=client?'RECORD CLIENT SETTLEMENT':'RECORD TEST SETTLEMENT';
 const supplier=!buyer&&!opening;
 const {max,ready}=paymentLimit(r,buyer);
 const [amount,change]=useState('');
 const [busy,wait]=useState(false);
 const [error,fail]=useState('');
 const [result,finish]=useState('');
 const guard=useRef(false);
 const action=client?(buyer?'Record opening receipt':'Record opening payment'):opening?'Post test bank settlement':buyer?'Record receipt':'Record supplier payment';
 const href=opening?'/admin/financial-cutover':buyer?'/wholesale':'/admin/commercial-settlements';
 async function save(form:HTMLFormElement){
  if(guard.current||!ready)return;
  fail('');
  const data=new FormData(form);
  const read=(k:string)=>String(data.get(k)??'').trim();
  const ref=read('reference');
  if(!/^\d{1,10}(\.\d{1,2})?$/.test(amount)||!(paisa(amount)>0&&paisa(amount)<=max)||ref.length<3)
   return fail('Check the amount and reference.');
  if(opening&&(!/^[A-Za-z0-9][A-Za-z0-9._/-]{4,79}$/.test(ref)||read('note').length<10||read('confirm')!==phrase))
   return fail('Check the bank reference, reason and confirmation phrase.');
  const date=new Date(read('date')+':00+05:00');
  if(supplier&&(!(date.getTime()<=Date.now())||read('proof').length<3||read('note').length<20))
   return fail('Check the payment time, evidence and note.');
  if(!window.confirm(action+' for PKR '+format(paisa(amount))+' · '+r.party+' · '+r.reference+'? No funds will be transferred.'))return;
  guard.current=true;wait(true);
  try{
   const path=client?'enterprise-configuration/runtime-settings/client-opening':opening?'enterprise-configuration/runtime-settings/test-opening-ledger':supplier?'expenses/commercial-settlements':'wholesale/execution/invoices/'+encodeURIComponent(r.id)+'/payments';
   const common={amount,reference:ref,requestId:crypto.randomUUID()};
   const body=opening?{action:client?'SETTLE_CLIENT':'SETTLE',invoiceId:client?r.id:undefined,key:r.key,reference:r.reference,amount,bankReference:ref,reviewed:data.has('reviewed'),
    confirmation:read('confirm'),ownerPassword:data.get('password'),ownerReason:read('note'),ownerConfirmation:'AUTHORIZE AS OWNER'}:
    supplier?{...common,parentId:r.parentId,parentJournalId:r.parentJournalId,locationId:r.locationId,
     kind:r.kind==='Landed cost'?'LANDED_COST_SETTLEMENT':'DIRECT_SUPPLIER_SETTLEMENT',
     economicAt:date.toISOString(),evidenceReference:read('proof'),note:read('note')}:{...common,method:read('method')};
   const response=await fetch('/api/v1/'+path,{method:'POST',credentials:'same-origin',cache:'no-store',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
   const saved=await response.json().catch(()=>null);
   if(!response.ok||!(opening?saved?.settled===true:saved?.id)){
    if([400,401,403,409,422].includes(response.status)&&typeof saved?.message==='string'){
     fail(saved.message);guard.current=false;return;
    }
    throw Error();
   }
   finish((client?'Bank journal posted. Remaining PKR '+saved.remaining+'. Recorded':opening?'Test bank journal posted.':supplier?'Payment evidence recorded. Journal posting is separate.':'Receipt '+saved.receiptNumber+' recorded for verification.')+' PKR '+format(paisa(amount))+' · '+ref);
  }catch{finish('Result unknown for '+ref+'. Check the register before entering anything again.')}
  finally{const password=form.querySelector<HTMLInputElement>('input[type=password]');if(password)password.value='';wait(false)}
 }
 return <div className={s.money}>
  <div className={s.head}><h3>{action}</h3><button disabled={busy} type="button" onClick={close}>Back to Khata</button></div>
  <div><b>{r.party}</b> · {r.reference} · {r.site} · {r.kind}</div>
  {result?<p className={s.warn} role="status">{result}</p>:!ready?<p role="alert">No available amount verified. Check pending entries in the register.</p>:<>
   <div>Outstanding PKR {format(paisa(r.open))} · Available to record <b>PKR {format(max)}</b></div>
   <small>{client?'Record a completed bank transaction only. This posts one journal and does not transfer funds or create a trading invoice.':opening?'Test opening only. This posts a bank journal in the connected database.':buyer?'Pending receipts are excluded from the limit. Verification follows in Wholesale.':'Record a payment already made. This saves evidence for review and does not send money or post a journal.'}</small>
   <form onSubmit={e=>{e.preventDefault();void save(e.currentTarget)}}>
    <fieldset disabled={busy}>
     <label>Amount received or paid (PKR)<input required inputMode="decimal" value={amount} onChange={e=>change(e.target.value)} placeholder="0.00"/></label>
     <div className={s.tools}>
      {max<=999999999999&&<button type="button" onClick={()=>change((max/100).toFixed(2))}>Use available amount</button>}
      {amount&&<span role="status">{paisa(amount)>0&&paisa(amount)<=max?
       'Unused limit after entry · PKR '+format(max-paisa(amount)):'Enter a positive amount within the available limit.'}</span>}
     </div>
     <label>{opening?'Unique bank reference':'Payment reference'}<input name="reference" required minLength={opening?5:3} maxLength={opening?80:160}/></label>
     {!opening&&buyer&&<label>Received by<select name="method" required defaultValue=""><option value="">Choose method</option>
      <option value="CASH">Cash</option><option value="BANK_TRANSFER">Bank transfer</option><option value="CARD">Card</option><option value="CHEQUE">Cheque</option></select></label>}
     {supplier&&<>
      <label>Paid at (Pakistan time)<input required name="date" type="datetime-local" defaultValue={nowPK()}/></label>
      <label>Evidence reference<input name="proof" required minLength={3} maxLength={200}/></label>
      <label>Payment note (20+ characters)<textarea name="note" required minLength={20} maxLength={1000}/></label>
     </>}
     {opening&&<>
      <label>Reason (10+ characters)<textarea required name="note" minLength={10} maxLength={500}/></label>
      <label>Type {phrase}<input name="confirm" required autoComplete="off"/></label>
      <label>Owner password<input name="password" type="password" required autoComplete="current-password"/></label>
     </>}
    </fieldset>
    <label><input required type="checkbox" name="reviewed" disabled={busy}/> I checked the party, amount and payment evidence for this invoice and verified it has not already been recorded.</label>
    {error&&<p role="alert" className={s.warn}>{error}</p>}
    <div className={s.tools}><button type="submit" disabled={busy}>{busy?'Saving…':action}</button></div>
   </form>
  </>}
  {!client&&!busy&&<a href={href}>Open {opening?'test register':buyer?'Wholesale':'supplier settlements'} ↗</a>}
 </div>;
}
