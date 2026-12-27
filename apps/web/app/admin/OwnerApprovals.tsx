'use client';

import {useEffect,useRef,useState} from 'react';
import styles from './owner-approvals.module.css';

type Item={
 id:string;ref:string;location?:string;stamp?:string;requester?:string;amount?:string;
 details:Record<string,unknown>;state?:string;version?:number;refund?:string;exchange?:string;
 blocked?:boolean;own:boolean;
};
type Batch={key:string;rows:Item[];more:boolean;failed?:boolean};
type Work={key:string;row:Item};
type Info=[string,string,string];
const categories:Record<string,Info>={
 purchase:['Direct purchases','/procurement#purchase-register','Approval issues the purchase order. Cancellation stops the order. Neither action pays the supplier.'],
 supplier:['Supplier payment requests','/admin/finance-workspace','Approve or reject the payment request. Record settlement separately.'],
 expense:['Expenses and petty cash','/admin/expenses','Approval leaves posting and additional sign-off requirements in place.'],
 receipt:['Wholesale collections','/wholesale#owner-payments','Check settlement evidence before verifying a receipt. Verification changes the outstanding balance.'],
 wholesaleReturn:['Wholesale returns','/wholesale#owner-returns','Authorize the return request. Receiving goods and issuing a credit note remain separate.'],
 refund:['Legacy refunds','/admin/customer-finance','Approval authorizes the legacy refund. It does not mark the refund paid.'],
 investigation:['POS refund and exchange reviews','/admin/payment-reconciliation','Review the proposed outcome against payment evidence. Approval applies the outcome to the investigation.'],
 valuation:['Stock adjustment values','/admin/inventory-costing','Decide the valuation authorization. The physical inventory adjustment is a separate operation.'],
 price:['Product price requests','/admin?workspaceTab=Governance','Approval applies the proposed price immediately.'],
 governance:['Expense controls','/admin/expenses','Review the proposed change and provide supporting evidence. Posting is separate.'],
 accounting:['Accounting reviews','/admin/accounting-integration','Review the accounts and journal lines in accounting integration before posting.'],
 cash:['Cash submissions','/admin/finance-workspace','Compare expected and counted cash. A difference must first be disputed. Handover remains separate.'],
 commercial:['Supplier accounting documents','/admin/accounting-integration','Use accounting integration to review the evidence, accounts and economic date before posting.'],
 credit:['Wholesale credit holds','/wholesale#owner-credit','Review customer credit terms and hold reasons in Wholesale.'],
 transfer:['Outstanding transfers','/admin?workspaceTab=Transfer%20exceptions','Outstanding stock may still be in transit. Verify receipts before considering permanent shortage closure.'],
 finance:['Financial exceptions','/admin/finance-casework','Review the case history and supporting evidence before resolution.']
};

function options({key,row}:Work):string[]{
 if(row.own||row.blocked)return [];
 switch(key){
  case 'purchase':return ['Approve and issue','Cancel order'];
  case 'cash':return row.state!=='SUBMITTED'?[]:Number(row.amount)===0?['Approve','Dispute']:['Dispute'];
  case 'refund':return ['Approve refund'];
  case 'receipt':return ['Verify receipt','Reject'];
  case 'investigation':if(Boolean(row.exchange)===Boolean(row.refund))return [];return ['Approve','Reject'];
  case 'governance':case 'expense':case 'supplier':case 'valuation':case 'wholesaleReturn':case 'price':return ['Approve','Reject'];
  default:return [];
 }
}
function command(work:Work,action:string,reason:string,settlementReference:string,documentReference:string){
 const {key,row}=work;
 if(!options(work).includes(action))throw Error('Review this item in its original workspace.');
 const id=encodeURIComponent(row.id);
 const reject=action==='Reject';
 const decision=reject?'REJECTED':'APPROVED';
 const post=(path:string,body:object,method='POST')=>({path,body,method});
 switch(key){
  case 'purchase':return post('procurement/execution/'+(action==='Cancel order'?'orders/'+id+'/cancel':'retail-purchases/'+id+'/approve-issue'),{expectedVersion:row.version,reason});
  case 'supplier':return post('finance-controls-v2/payment-requests/'+id+'/decision',{decision,note:reason});
  case 'governance':return post('expenses/governance/'+id+'/action',{stage:'DECISION',decision,reason,documentReference,requestId:crypto.randomUUID()});
  case 'expense':return post('expenses/requests/'+id+'/decision',{decision,reason,requestId:crypto.randomUUID()});
  case 'wholesaleReturn':return post('wholesale/execution/returns/'+id+'/decision',{decision,reason,requestId:crypto.randomUUID()});
  case 'receipt':return post('wholesale/execution/payments/'+id+'/verification',{decision:reject?'REJECTED':'VERIFIED',reason,settlementReference,documentReference,requestId:crypto.randomUUID()});
  case 'cash':return post('cash-reconciliation/'+id+'/review',{status:action==='Dispute'?'DISPUTED':'APPROVED',note:reason},'PATCH');
  case 'valuation':return post('inventory-costing/authorizations/'+id+'/decision',{decision});
  case 'price':return post('governance/price-requests/'+id+(reject?'/reject':'/approve'),reject?{reason}:{});
  case 'refund':return post('customer-finance/refunds/'+id+'/approve',{});
  case 'investigation':return post('pos/'+(row.exchange?'exchanges/':'returns/settlements/')+encodeURIComponent(row.exchange||row.refund!)+'/reconciliation/'+id+'/review',{decision,reviewNote:reason});
  default:throw Error('Unsupported decision');
 }
}

async function api(path:string,init:RequestInit={}){
 const response=await fetch('/api/v1/'+path,{...init,credentials:'same-origin',cache:'no-store'});
 const data=await response.json().catch(()=>null);
 if(!response.ok||!data)throw Error(String(data?.message||'No valid response ('+response.status+')'));
 return data;
}
const url=(key:string,offset:number)=>'hq/owner-inbox?category='+encodeURIComponent(key)+'&offset='+offset;
const money=(amount?:string)=>amount==null?'':'PKR '+amount;
const date=(stamp?:string)=>stamp?new Date(stamp).toLocaleString('en-GB',{timeZone:'Asia/Karachi'}):'';
const isReview=(w:Work)=>options(w).length===0;

export default function OwnerApprovals(){
 const [batches,setBatches]=useState<Batch[]>([]);
 const [filter,setFilter]=useState('');
 const [query,setQuery]=useState('');
 const [mode,setMode]=useState('all');
 const [selected,select]=useState<Work|null>(null);
 const [reason,setReason]=useState('');
 const [bank,setBank]=useState('');
 const [documentRef,setDocumentRef]=useState('');
 const [busy,setBusy]=useState(true);
 const [notice,setNotice]=useState('');
 const [error,setError]=useState('');
 const [checked,setChecked]=useState('');
 const lock=useRef(false);
 const detail=useRef<HTMLElement>(null);
 const sequence=useRef(0);

 async function refresh(){
  const epoch=++sequence.current;
  setBusy(true);setError('');select(null);setBatches([]);setChecked('');
  try{
   const data=await api('hq/owner-inbox');
   if(epoch!==sequence.current)return;
   if(!Array.isArray(data.batches)||Object.keys(categories).some(key=>!data.batches.some((b:Batch)=>b.key===key&&Array.isArray(b.rows)))){
    throw Error('Incomplete approval response. Check the API deployment.');
   }
   setBatches(data.batches);setChecked(data.checked);
  }catch(e){if(epoch===sequence.current)setError(String(e));}
  finally{if(epoch===sequence.current)setBusy(false);}
 }
 useEffect(()=>{void refresh();return ()=>{sequence.current++;};},[]);
 async function more(batch:Batch){
  if(lock.current)return;
  lock.current=true;setBusy(true);setError('');
  try{
   const next:Batch=(await api(url(batch.key,batch.rows.length))).batches[0];
   if(next?.key!==batch.key||next.failed)throw Error('Could not load more. Refresh to retry.');
   const rows=[...batch.rows,...next.rows];
   if(new Set(rows.map(r=>r.id)).size!==rows.length)throw Error('Queue changed. Refresh to continue.');
   setBatches(old=>old.map(b=>b.key===batch.key?{...next,rows}:b));
  }catch(e){setError(String(e));}finally{lock.current=false;setBusy(false);}
 }
 function review(w:Work){
  select(w);setReason('');setBank('');setDocumentRef('');setError('');setNotice('');
  requestAnimationFrame(()=>{detail.current?.focus();detail.current?.scrollIntoView({block:'start'});});
 }
 async function decide(w:Work,action:string){
  if(lock.current||busy)return;
  const note=reason.trim();
  const required=!['valuation','refund'].includes(w.key)&&!(w.key==='price'&&action==='Approve');
  const min=['receipt','investigation'].includes(w.key)?10:5;
  if(required&&note.length<min){setError('Enter a reason of at least '+min+' characters.');return;}
  if(w.key==='governance'&&documentRef.trim().length<3){setError('Enter a supporting document reference.');return;}
  if(w.key==='receipt'&&(bank.trim().length<3||documentRef.trim().length<3)){
   setError('Enter settlement and evidence references of at least three characters each.');return;
  }
  if(!window.confirm([action+' • '+categories[w.key][0],w.row.ref,money(w.row.amount),categories[w.key][2]].join('\n')))return;
  lock.current=true;setBusy(true);setError('');setNotice('');
  let sent=false;
  try{
   const index=batches.find(b=>b.key===w.key)!.rows.findIndex(r=>r.id===w.row.id);
   const current:Batch=(await api(url(w.key,Math.floor(index/50)*50))).batches[0];
   const fresh=current?.rows.find(r=>r.id===w.row.id);
   if(!fresh||JSON.stringify(fresh)!==JSON.stringify(w.row))throw Error('Record changed or could not be verified. Refresh and review again.');
   const cmd=command(w,action,note,bank.trim(),documentRef.trim());
   sent=true;
   await api(cmd.path,{method:cmd.method,headers:{'Content-Type':'application/json'},body:JSON.stringify(cmd.body)});
   setNotice('Decision recorded for '+w.row.ref+' • '+action);
   await refresh();
  }catch(e){
   setError(String(e)+(sent?' Refresh and check the record before retrying.':''));
   if(sent){select(null);setBatches([]);setChecked('');}
  }finally{lock.current=false;setBusy(false);}
 }
 const all=batches.flatMap(b=>b.rows.map(row=>({key:b.key,row})));
 const visible=all.filter(w=>(!filter||filter===w.key)&&
  (mode==='all'||isReview(w)===(mode==='review'))&&
  JSON.stringify([categories[w.key][0],w.row]).toLowerCase().includes(query.trim().toLowerCase()));
 const failed=batches.filter(b=>b.failed);
 const decisions=all.filter(w=>!isReview(w)).length;
 const actions=selected?options(selected):[];
 return <div className={styles.center}>
  <div className={styles.bar}>
   <div><strong>{checked?decisions+' decisions · '+(all.length-decisions)+' for review':'Owner approvals'}</strong>
    <p>{busy?'Checking records…':checked?'Loaded records · '+date(checked)+' PKT':'Refresh to load records.'}</p></div>
   <button type="button" disabled={busy} onClick={()=>{setNotice('');void refresh();}}>Refresh queue</button>
  </div>
  <div className={styles.links}>
   <a href="/wholesale#owner-credit">Wholesale credit terms</a>
   <a href="/wholesale#owner-pricing">Wholesale pricing</a>
   <a href="/admin/commercial-settlements">Supplier documents</a>
   <a href="/admin/expenses">Expense controls</a>
  </div>
  {failed.length>0&&<p role="alert" className={styles.warn}>Unavailable categories excluded from totals — {failed.map(b=>categories[b.key][0]).join(', ')}. Refresh to retry.</p>}
  {notice&&<p role="status">{notice}</p>}
  {error&&!selected&&<p className={styles.warn} role="alert">{error}</p>}
  {selected&&<section className={styles.panel} ref={detail} tabIndex={-1}>
   <div className={styles.bar}><h2>{categories[selected.key][0]} · {selected.row.ref}</h2>
    <button disabled={busy} onClick={()=>select(null)} type="button">Close</button></div>
   <dl>{Object.entries({'Record ID':selected.row.id,'Location':selected.row.location,'Submitted by':selected.row.requester,
    'Recorded (PKT)':date(selected.row.stamp),'Status':selected.row.state,
    [selected.key==='cash'?'Cash difference':'Amount']:money(selected.row.amount),...selected.row.details})
    .filter(([,v])=>v!=null&&v!=='').map(([k,v])=><div key={k}><dt>{k}</dt><dd>{String(v)}</dd></div>)}</dl>
   <p>{categories[selected.key][2]}</p>
   {(selected.row.own||selected.row.blocked)&&<p>Direct decisions are unavailable on records you submitted or operated. Review the original workflow for next steps.</p>}
   {selected.key==='cash'&&selected.row.state==='DISPUTED'&&<p>Resolve the dispute in Finance under Cash variances with supporting evidence.</p>}
   <a href={categories[selected.key][1]}>Open original workspace</a>
   {actions.length>0&&<fieldset disabled={busy}>
    {selected.key==='governance'&&<label>Supporting document<input maxLength={200} value={documentRef} onChange={e=>setDocumentRef(e.target.value)}/></label>}
    {selected.key==='receipt'&&<>
     <label>Settlement reference<input maxLength={200} value={bank} onChange={e=>setBank(e.target.value)}/></label>
     <label>Evidence reference<input maxLength={200} value={documentRef} onChange={e=>setDocumentRef(e.target.value)}/></label>
    </>}
    {!['valuation','refund'].includes(selected.key)&&<label>{selected.key==='price'?'Reason for rejection only':'Decision reason'}
     <textarea maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>}
    <div className={styles.links}>{actions.map(a=><button key={a} type="button" onClick={()=>void decide(selected,a)}>{a}</button>)}</div>
   </fieldset>}
   {error&&<p role="alert" className={styles.warn}>{error}</p>}
  </section>}
  <div className={styles.filters}>
   <input disabled={busy} aria-label="Search loaded records" placeholder="Search loaded records" value={query} onChange={e=>{setQuery(e.target.value);select(null);}}/>
   <select disabled={busy} aria-label="Category" value={filter} onChange={e=>{setFilter(e.target.value);select(null);}}>
    <option value="">All categories</option>
    {Object.entries(categories).map(([key,info])=><option key={key} value={key}>{info[0]}</option>)}
   </select>
   <select disabled={busy} aria-label="Action" value={mode} onChange={e=>{setMode(e.target.value);select(null);}}>
    <option value="all">All records</option><option value="decide">Decisions</option><option value="review">Review only</option>
   </select>
  </div>
  {checked&&!busy&&!visible.length&&<p>No matches among loaded records.</p>}
  {visible.map(w=><button type="button" key={w.key+w.row.id} className={styles.item} disabled={busy} onClick={()=>review(w)}>
   <span><strong>{categories[w.key][0]}</strong><small>{w.row.ref} · {date(w.row.stamp)}</small></span>
   <span>{w.row.location||'HQ'}<small>{w.row.requester}</small></span>
   <span>{w.key==='cash'?'Difference ':''}{money(w.row.amount)}<small>{w.row.state}</small></span>
   <b>{isReview(w)?'Review':'Decide'} →</b>
  </button>)}
  {batches.filter(b=>b.more&&(!filter||filter===b.key)).map(b=>
   <button type="button" key={b.key} disabled={busy} onClick={()=>void more(b)}>Load more · {categories[b.key][0]}</button>)}
 </div>;
}
