'use client';
import {useEffect,useState} from 'react';
type Obj=Record<string,any>;
const API='/api/v1';
export default function Advanced(){
 const [email,E]=useState(''),[password,P]=useState(''),[token,T]=useState(''),[tab,S]=useState('Manager review'),[rows,R]=useState<Record<string,any>>({}),[err,Err]=useState(''),[busy,B]=useState(false),[form,F]=useState<Record<string,string>>({});
 const put=(k:string,v:string)=>F(f=>({...f,[k]:v}));
 async function call(path:string,method='GET',body?:unknown){
  const r=await fetch(API+path,{method,credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const j=await r.json().catch(()=>null);
  if(!r.ok){if(r.status===401)T('');throw Error(Array.isArray(j?.message)?j.message.join(', '):j?.message||String(r.status));}
  if(j===null)throw Error('Invalid response');
  return j;
 }
 const paths=['/pos-review/shifts','/pos-review/conflicts','/pos-review/reviews','/replenishment/requests','/transfers','/purchasing/suppliers','/purchasing/orders','/stock-counts','/catalog/products','/inventory/locations'];
 async function load(){
  B(true);Err('');
  try{
   const values=await Promise.allSettled(paths.map(p=>call(p)));
   const failures:string[]=[];
   R(Object.fromEntries(paths.map((p,i)=>{
    const value=values[i];
    if(value.status==='fulfilled')return [p,value.value];
    failures.push(p+': '+String(value.reason));
    return [p,null];
   })));
   if(failures.length)Err('Unavailable registers (not empty records): '+failures.join(' | '));
  }finally{B(false);}
 }
 async function session(signal?:AbortSignal){
  const r=await fetch('/api/admin-session/status',{credentials:'same-origin',cache:'no-store',signal});
  const data=await r.json().catch(()=>null);
  if(!r.ok)throw Error(data?.message||'Session verification unavailable');
  if(!data?.sessionPresent)return false;
  if(!Array.isArray(data.roles)||!data.roles.some((role:string)=>['SUPER_ADMIN','BRANCH_MANAGER','WAREHOUSE_MANAGER'].includes(role)))throw Error('Account not authorized for Advanced Operations');
  return true;
 }
 useEffect(()=>{
  const controller=new AbortController();
  session(controller.signal).then(active=>{
   if(!controller.signal.aborted&&active){T('session');void load();}
  }).catch(e=>{if(!controller.signal.aborted)Err(String(e));});
  return ()=>controller.abort();
 },[]);
 async function login(e:React.FormEvent){
  e.preventDefault();B(true);Err('');
  try{
   const r=await fetch('/api/admin-session/login',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:email.trim(),password})});
   const data=await r.json().catch(()=>null);
   if(!r.ok||!data?.authenticated)throw Error(data?.message||'Sign in failed');
   if(!await session())throw Error('Session unavailable');
   T('session');await load();
  }catch(e){Err(String(e));}finally{P('');B(false);}
 }
 async function act(path:string,body:unknown){
  B(true);Err('');
  try{await call(path,'POST',body);await load();}
  catch(e){Err(String(e));}finally{B(false);}
 }
 const list=(p:string):Obj[]=>Array.isArray(rows[p])?rows[p]:[];
 const input=(k:string,label:string,type='text')=><label style={{display:'block',margin:'8px 0'}}>{label}<input type={type} value={form[k]||''} onChange={e=>put(k,e.target.value)}/></label>;
 const select=(k:string,label:string,items:Obj[],name='name')=><label style={{display:'block',margin:'8px 0'}}>{label}<select value={form[k]||''} onChange={e=>put(k,e.target.value)}><option value=''>Select</option>{items.map(x=><option key={x.id} value={x.id}>{x[name]||x.id}</option>)}</select></label>;
 const products=list('/catalog/products').flatMap(p=>p.variants||[]),locations=list('/inventory/locations');
 const table=(items:Obj[],cols:string[])=><div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}><table data-wf-u2-table="true"><thead><tr>{cols.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{items.map((r,i)=><tr key={r.id||i}>{cols.map(c=><td key={c}>{typeof r[c]==='object'?JSON.stringify(r[c]):String(r[c]??'')}</td>)}</tr>)}</tbody></table></div>;
 return <><header><strong>WALKIFY · Advanced Operations</strong><nav><a href='/admin'>HQ console</a> · <a href='/branch'>Branch</a></nav></header><main data-wf-u2-page="admin/advanced"><h1 data-wf-u2-title="true">Advanced Operations</h1>{err&&<p role='alert'>{err}</p>}{!token?<form className='card stack' onSubmit={login}><h2>Authorized staff login</h2><input type='email' required placeholder='Email' value={email} onChange={e=>E(e.target.value)}/><input type='password' required placeholder='Password' value={password} onChange={e=>P(e.target.value)}/><button disabled={busy}>Sign in</button></form>:<><button disabled={busy} onClick={()=>load()}>Refresh</button><div className='tabs'>{['Manager review','Replenishment','Purchasing','Stock counts','Customers'].map(x=><button data-wf-u2-tab="true" data-wf-u2-active={tab===x} aria-pressed={tab===x} key={x} className={tab===x?'active':'secondary'} onClick={()=>S(x)}>{x}</button>)}</div>
 {tab==='Manager review'&&<div className='stack'><section className='card'><h2>Shift variances</h2>{table(list('/pos-review/shifts'),['id','locationId','status','acceptedSales','conflicts','expectedCash','closingCash','variance'])}</section><section className='card'><h2>Stock-conflicted sales</h2>{table(list('/pos-review/conflicts'),['id','locationId','localSaleId','total','conflictReason'])}</section><section className='card stack'><h3>Record manager review</h3><p>This records acknowledgment or escalation only. It does not alter a sale, stock, or tender.</p><select value={form.kind||'conflicts'} onChange={e=>put('kind',e.target.value)}><option value='conflicts'>Sale conflict</option><option value='shifts'>Shift</option></select>{select('reviewId','Record',list(form.kind==='shifts'?'/pos-review/shifts':'/pos-review/conflicts'))}<select value={form.decision||'ESCALATED'} onChange={e=>put('decision',e.target.value)}><option>ESCALATED</option><option>ACKNOWLEDGED</option></select>{input('reason','Reason (10+ characters)')}<button disabled={busy||!form.reviewId||(form.reason||'').length<10} onClick={()=>act(`/pos-review/${form.kind==='shifts'?'shifts':'conflicts'}/${form.reviewId}/review`,{decision:form.decision||'ESCALATED',reason:form.reason})}>Record review</button><h3>Review audit history</h3>{table(list('/pos-review/reviews'),['createdAt','action','entityId','after'])}</section></div>}
 {tab==='Replenishment'&&<div className='stack'><section className='card'><h2>Requests</h2>{table(list('/replenishment/requests'),['id','sourceId','destinationId','variantId','quantity','status','transferId'])}</section><section className='card stack'><h3>Process a request</h3>{select('requestId','Request',list('/replenishment/requests'))}<div className='row'>{['approve','reject','create-transfer','refresh-status'].map(a=><button key={a} disabled={busy||!form.requestId} onClick={()=>act(`/replenishment/requests/${form.requestId}/${a}`,{})}>{a}</button>)}</div><p>Approvals are source-location restricted. Transfer approval, dispatch and receipt remain separate audited steps.</p></section><section className='card'><h2>Linked transfers</h2>{table(list('/transfers'),['id','transferNumber','sourceId','destinationId','status'])}</section></div>}
 {tab==='Purchasing'&&<>
<section className='card'><h2>Controlled carton purchasing</h2><p>Use the current controlled workspace for new operations.</p><a href="/procurement">Open current workspace</a></section>
<details className="wf-r21b-action"><summary>Historical purchasing registers (read only)</summary><div className='stack'><section className='card'><h2>Suppliers</h2>{table(list('/purchasing/suppliers'),['id','code','name','phone'])}</section><section className='card'><h2>Purchase orders</h2>{table(list('/purchasing/orders'),['id','reference','status','warehouseId','lines'])}</section></div></details></>}
 {tab==='Stock counts'&&<>
<section className='card'><h2>Controlled physical counts</h2><p>Use the current controlled workspace for new operations.</p><a href="/admin?workspaceTab=Stock%20counts">Open current workspace</a></section>
<details className="wf-r21b-action"><summary>Legacy compatibility tools</summary><div className='stack'><section className='card'><h2>Counts</h2>{table(list('/stock-counts'),['id','reference','locationId','status','lines'])}</section><section className='card stack'><h3>Create physical count (single SKU)</h3>{select('countLocation','Location',locations)}{select('countVariant','SKU',products,'sku')}{input('countReference','Count reference')}{input('countQty','Physical quantity','number')}<button disabled={busy||!form.countLocation||!form.countVariant||!form.countReference} onClick={()=>act('/stock-counts',{locationId:form.countLocation,reference:form.countReference,lines:[{variantId:form.countVariant,countedQty:Number(form.countQty)}]})}>Create count</button>{select('countId','Open count',list('/stock-counts').filter(x=>x.status==='OPEN'))}<button disabled={busy||!form.countId} onClick={()=>act(`/stock-counts/${form.countId}/post`,{})}>Post count (changes inventory)</button></section></div></details></>}
 {tab==='Customers'&&<div className='stack'><section className='card stack'><h2>Find customer by phone</h2>{input('searchPhone','Phone (5+ digits)')}<button disabled={busy||(form.searchPhone||'').length<5} onClick={async()=>{try{const c=await call('/retail/customers?phone='+encodeURIComponent(form.searchPhone));R(r=>({...r,customers:c}));Err('')}catch(e){Err(String(e))}}}>Search</button>{table(Array.isArray(rows.customers)?rows.customers:[],['id','phone','name','email','consentMarketing'])}</section><section className='card stack'><h2>Add customer</h2>{input('customerPhone','Phone')}{input('customerName','Name')}{input('customerEmail','Email')}<label><input type='checkbox' checked={form.consent==='true'} onChange={e=>put('consent',String(e.target.checked))}/> Marketing consent (opt-in)</label><button disabled={busy||(form.customerPhone||'').length<5||!form.customerName} onClick={()=>act('/retail/customers',{phone:form.customerPhone,name:form.customerName,email:form.customerEmail||undefined,consentMarketing:form.consent==='true'})}>Create customer</button><p>Use Customer Finance for customer-sale associations and refund registers.</p></section></div>}
 </>}</main></>;
}
