'use client';

import {RecordWorkspace} from './RecordWorkspace';
import React,{useEffect,useMemo,useRef,useState} from 'react';

type RequestFn=(path:string,method?:string,body?:unknown)=>Promise<any>;
type Variant={id:string;sku:string;barcode:string;size:string;color:string;productId:string;productTitle:string;itemClass:string};
type Template={id:string;name:string;code:string;version:number;productId:string;lines:{variantId:string;quantity:number}[]};
type Context={actorId:string;destination:{name:string};sources:{id:string;name:string;type:string}[];variants:Variant[];templates:Template[];canReview:boolean};
type Loose={variantId:string;quantity:number};
type Group=
 |{kind:'TEMPLATE';assortmentId:string;expectedVersion:number;packQuantity:number;name:string;lines:{variantId:string;quantityPerCarton:number}[]}
 |{kind:'CUSTOM';productId:string;name:string;packQuantity:number;lines:{variantId:string;quantityPerCarton:number}[]};
type Attempt={
 requestId:string;
 body:Record<string,unknown>
};

function storedAttempt(
 key:string,destination:string
):Attempt|null{

 const raw=localStorage.getItem(key);
 if(!raw)return null;

 const value=JSON.parse(raw);

 if(
  !value||
  typeof value.requestId!=='string'||
  value.body?.requestId!==value.requestId||
  value.body?.destinationId!==destination||
  !Array.isArray(value.body.items)
 ){
  throw new Error(
   'Stored stock request is invalid; contact HQ before resubmitting.'
  );
 }

 return value;
}

type History={drafts:any[];transfers:any[];hasMore:boolean};
const box:React.CSSProperties={border:'1px solid var(--border,#d1d5db)',borderRadius:10,padding:14,marginBottom:12};
const flex:React.CSSProperties={display:'flex',gap:10,flexWrap:'wrap',alignItems:'end'};
const scroll:React.CSSProperties={overflowX:'auto'};
const positive=(value:number,max=1000000)=>Number.isSafeInteger(value)&&value>0&&value<=max;
const caption=(v?:Variant)=>v?[v.productTitle,v.sku,v.color,v.size].filter(Boolean).join(' / '):'Unavailable SKU';
function itemCaption(v:any,id:string){return v?[v.product?.title,v.sku,v.color,v.size].filter(Boolean).join(' / '):id;}
function qtyText(items:any[],key:string){return items.reduce((n,i)=>n+Number(i[key]||0),0);}
export default function BranchRequestWorkspace({request,locationId,deviceId,shiftId,online=true}:{
 request:RequestFn;locationId:string;deviceId?:string;shiftId?:string;online?:boolean;
}){
 const api=useRef(request);api.current=request;
 const alive=useRef(true),lock=useRef(false);
 const [context,setContext]=useState<Context|null>(null);
 const [history,setHistory]=useState<History|null>(null);
 const [offset,setOffset]=useState(0);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [channel,setChannel]=useState<'RETAIL'|'NON_TRADE'>('RETAIL');
 const [source,setSource]=useState(''),[search,setSearch]=useState(''),[variant,setVariant]=useState(''),[qty,setQty]=useState(1);
 const [loose,setLoose]=useState<Loose[]>([]),[groups,setGroups]=useState<Group[]>([]);
 const [templateId,setTemplateId]=useState(''),[packs,setPacks]=useState(1);
 const [customName,setCustomName]=useState(''),[customProduct,setCustomProduct]=useState(''),[customVariant,setCustomVariant]=useState(''),[customQty,setCustomQty]=useState(1),[customPacks,setCustomPacks]=useState(1),[customLines,setCustomLines]=useState<{variantId:string;quantityPerCarton:number}[]>([]);
 const [note,setNote]=useState(''),[reason,setReason]=useState(''),[reviewId,setReviewId]=useState('');
 const [attempt,setAttempt]=useState<Attempt|null>(null);
 const [storageKey,setStorageKey]=useState('');
 const [task,setTask]=useState<'CREATE'|'REVIEW'|'HISTORY'>('CREATE');
 const [packing,setPacking]=useState('Individual units');
 const [incoming,setIncoming]=useState(false);
 const [detail,setDetail]=useState('');
 const map=useMemo(()=>new Map((context?.variants||[]).map(v=>[v.id,v])),[context]);
 const visible=useMemo(()=>{
  const q=search.trim().toLowerCase();
  return (context?.variants||[]).filter(v=>(channel==='RETAIL'?['FOOTWEAR','ACCESSORY']:['PACKAGING','CONSUMABLE','FIXED_ASSET']).includes(v.itemClass))
   .filter(v=>[v.productTitle,v.sku,v.barcode,v.color,v.size].some(x=>String(x||'').toLowerCase().includes(q)));
 },[context,channel,search]);
 const products=useMemo(()=>[...new Map((context?.variants||[]).filter(v=>['FOOTWEAR','ACCESSORY'].includes(v.itemClass)).map(v=>[v.productId,v.productTitle])).entries()].sort((a,b)=>a[1].localeCompare(b[1])),[context]);
 const expanded=useMemo(()=>{
  const counts=new Map<string,number>();
  const add=(id:string,n:number)=>counts.set(id,(counts.get(id)||0)+n);
  for(const l of loose)add(l.variantId,l.quantity);
  for(const g of groups)for(const l of g.lines)add(l.variantId,l.quantityPerCarton*g.packQuantity);
  return [...counts].map(([variantId,quantity])=>({variantId,quantity}));
 },[loose,groups]);
 const valid=expanded.length>0&&expanded.length<=500&&expanded.every(l=>positive(l.quantity))&&(!groups.length||loose.every(l=>positive(l.quantity,100000)));
 const total=qtyText(expanded,'quantity');
 const frozen=busy||!!attempt;
 async function loadHistory(page=0){
  const result=await api.current('/transfers/branch-request-history?locationId='+encodeURIComponent(locationId)+'&offset='+page);
  if(alive.current){setHistory(result);setOffset(page);}
 }
 async function refresh(page=offset,loadCatalog=true){
  if(!online||lock.current)return;
  lock.current=true;setBusy(true);setError('');
  try{
   if(loadCatalog){
    const result=await api.current('/transfers/branch-request-context?locationId='+encodeURIComponent(locationId));
    if(alive.current){

     if(typeof result.actorId!=='string'||!result.actorId){
      throw new Error(
       'Request recovery requires authenticated actor context.'
      );
     }

     const key=
      'walkify:branch-request:r29:'+
      result.actorId+':'+
      locationId+':'+
      (deviceId||'portal');

     const pending=storedAttempt(key,locationId);

     setStorageKey(key);
     setAttempt(pending);
     setContext(result);

     if(pending)setTask('CREATE');
    }
   }
   await loadHistory(page);
  }catch(e:any){if(alive.current)setError(e.message||String(e));}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 useEffect(()=>{alive.current=true;if(locationId&&online)void refresh(0);return()=>{alive.current=false;};},[locationId,online]);
 useEffect(()=>{
  if(!locationId||!online||task==='CREATE')return;
  let last=0;
  const update=()=>{
   if(document.visibilityState!=='visible'||lock.current||Date.now()-last<15000)return;
   last=Date.now();void refresh(offset,false);
  };
  const timer=window.setInterval(update,60000);
  window.addEventListener('focus',update);
  return()=>{window.clearInterval(timer);window.removeEventListener('focus',update);};
 },[locationId,online,task,offset]);
 function clearDraft(){setPacking('Individual units');setLoose([]);setGroups([]);setVariant('');setQty(1);setSearch('');setCustomLines([]);setCustomProduct('');setCustomVariant('');setCustomQty(1);setCustomPacks(1);setCustomName('');setTemplateId('');setPacks(1);}
 function addLoose(){
  if(!map.has(variant)||!visible.some(v=>v.id===variant)||!positive(qty)){setError('Select a valid SKU and whole-unit quantity.');return;}
  const old=loose.find(l=>l.variantId===variant);
  if(old&&!positive(old.quantity+qty)){setError('Quantity exceeds supported limit.');return;}
  setLoose(old?loose.map(l=>l.variantId===variant?{...l,quantity:l.quantity+qty}:l):[...loose,{variantId:variant,quantity:qty}]);
  setVariant('');setQty(1);setError('');
 }
 function addTemplate(){
  const t=context?.templates.find(t=>t.id===templateId);
  if(!t||!positive(packs,100000)||groups.some(g=>g.kind==='TEMPLATE'&&g.assortmentId===t.id)||groups.length>=100){setError('Select a template, enter valid carton count and avoid duplicates.');return;}
  setGroups([...groups,{kind:'TEMPLATE',assortmentId:t.id,expectedVersion:t.version,name:t.name,packQuantity:packs,lines:t.lines.map(l=>({variantId:l.variantId,quantityPerCarton:l.quantity}))}]);
  setTemplateId('');setPacks(1);setError('');
 }
 function addCustomLine(){
  if(!customVariant||map.get(customVariant)?.productId!==customProduct||!positive(customQty,10000)){setError('Choose a SKU of the custom carton product and quantity per carton.');return;}
  if(customLines.some(l=>l.variantId===customVariant)||customLines.length>=100){setError('Use one composition line per SKU, up to 100.');return;}
  setCustomLines([...customLines,{variantId:customVariant,quantityPerCarton:customQty}]);setCustomVariant('');setCustomQty(1);setError('');
 }
 function addCustom(){
  if(!customProduct||customName.trim().length<2||customName.length>160||!customLines.length||!positive(customPacks,100000)||groups.length>=100){setError('Complete the custom carton composition, name and carton count.');return;}
  setGroups([...groups,{kind:'CUSTOM',productId:customProduct,name:customName.trim(),packQuantity:customPacks,lines:customLines}]);
  setCustomName('');setCustomLines([]);setCustomProduct('');setCustomPacks(1);setCustomVariant('');setCustomQty(1);setError('');
 }
 async function submit(){
  if(lock.current||!online||!context||!storageKey)return;

  try{
   const pending=storedAttempt(storageKey,locationId);

   if(pending&&pending.requestId!==attempt?.requestId){
    setAttempt(pending);
    setError(
     'Recovered previous request. Retry that request before creating another.'
    );
    return;
   }

  }catch(e:any){
   setError(e.message||String(e));
   return;
  }
  if(!attempt&&(!valid||customLines.length>0||!source||source===locationId||(!context.canReview&&(!deviceId||!shiftId)))){setError('Choose a supply location, valid quantities, finish or clear any custom carton and ensure your cashier shift is active if applicable.');return;}
  if(!attempt&&!window.confirm(context.canReview?'Submit this stock request for source-location approval?':'Submit this request to your branch manager for review?'))return;
  const draft=attempt||(()=>{
   const requestId=crypto.randomUUID();
   return {requestId,body:{requestId,sourceId:source,destinationId:locationId,items:expanded,note,
    ...(deviceId?{deviceId}:{}),...(shiftId?{shiftId}:{}),...(channel==='NON_TRADE'?{stockChannel:'NON_TRADE'}:{}),
    ...(groups.length?{cartonPlan:{groups:groups.map(g=>g.kind==='TEMPLATE'?{kind:g.kind,assortmentId:g.assortmentId,expectedVersion:g.expectedVersion,packQuantity:g.packQuantity}:{kind:g.kind,productId:g.productId,name:g.name,packQuantity:g.packQuantity,lines:g.lines}),loose}}:{})}};
  })();
  try{
   localStorage.setItem(storageKey,JSON.stringify(draft));
  }catch(e){
   setError(
    'Cannot safely save request retry evidence. No request submitted.'
   );
   return;
  }

  setAttempt(draft);
  lock.current=true;
  setBusy(true);
  setError('');
  setNotice('');
  try{
   const result=await api.current('/transfers/branch-request-submit','POST',draft.body);
   const saved=storedAttempt(storageKey,locationId);

   if(saved?.requestId===draft.requestId){
    localStorage.removeItem(storageKey);
   }

   if(!alive.current)return;

   setAttempt(null);
   clearDraft();
   setNote('');
   setNotice(result.transferNumber?'Stock request submitted: '+result.transferNumber:'Request recorded for branch-manager review.');
   setTask('HISTORY');
   try{await loadHistory(0);}catch(e:any){setError('Request recorded. History refresh failed: '+e.message);}
  }catch(e:any){if(alive.current)setError((e.message||String(e))+' — retry the same request or check history before abandoning it.');}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 async function decide(decision:'APPROVED'|'REJECTED'){
  if(lock.current||!online||!reviewId||reason.trim().length<5)return;
  if(!window.confirm(decision==='APPROVED'?'Authorize this draft as a transfer request? Source approval is still required.':'Reject this draft?'))return;
  lock.current=true;setBusy(true);setError('');setNotice('');
  try{
   await api.current('/transfers/branch-request-review','POST',{requestId:reviewId,decision,reason});
   if(!alive.current)return;
   setReviewId('');setReason('');setNotice(decision==='APPROVED'?'Approved; sent to supply-location approval.':'Request rejected.');
   try{await loadHistory(offset);}catch(e:any){setError('Decision recorded. History refresh failed: '+e.message);}
  }catch(e:any){if(alive.current)setError(e.message||String(e));}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 const pending=(history?.drafts||[]).filter(d=>!d.decision);
 const sourceLabel=(id:string)=>context?.sources.find(s=>s.id===id)?.name||id;
 return <section className="panel card stack wf30d-requests" style={{minWidth:0}}>
  <div style={flex}><div style={{flex:1}}><div className="wf30d-heading">
     <span>Branch replenishment</span>
     <h2>Stock requests</h2>
    </div><p>{context?.destination?.name||'Assigned branch'} · {context?.canReview?'Branch manager':'POS cashier'}</p></div>
   <button className="secondary" disabled={busy||!online} onClick={()=>void refresh(offset)}>Refresh</button></div>
  {!online&&<p role="alert">Internet connection required. No offline stock request is queued.</p>}
  {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}
  {notice&&<p role="status">{notice}</p>}
  {busy&&!context&&<p>Loading stock request workspace…</p>}
  {context&&<>
   <div style={flex}>
    <button className={task==='CREATE'?'':'secondary'} onClick={()=>setTask('CREATE')}>New request</button>
    {context.canReview&&<button className={task==='REVIEW'?'':'secondary'} onClick={()=>setTask('REVIEW')}>Review POS requests</button>}
    <button className={task==='HISTORY'?'':'secondary'} onClick={()=>setTask('HISTORY')}>Request history</button>
   </div>
   {task==='CREATE'&&<>
    <div style={box}>
     <p>{context.canReview?'Requests go directly to the supply location for approval.':'Your manager must approve POS requests before a transfer is created.'} Stock is not reserved when a request is submitted.</p>
     <fieldset disabled={frozen||!online} style={{border:0,padding:0,margin:0,minWidth:0}}>
      <div style={flex}>
       <label>Supply location<select value={source} onChange={e=>setSource(e.target.value)}><option value="">Select warehouse or branch</option>{context.sources.map(s=><option key={s.id} value={s.id}>{s.name} ({s.type})</option>)}</select></label>
       <label>Stock category<select value={channel} onChange={e=>{if((groups.length||loose.length||customLines.length)&&!window.confirm('Clear the current composition?'))return;setChannel(e.target.value as typeof channel);clearDraft();}}><option value="RETAIL">Retail merchandise</option><option value="NON_TRADE">Operational supplies / equipment</option></select></label>
      </div>
      {channel==='RETAIL'&&<div style={flex} role="group" aria-label="Add stock by">
       {['Individual units','Predefined carton','Custom carton'].map(name=>
        <button type="button" key={name} aria-pressed={packing===name}
         className={packing===name?'':'secondary'} onClick={()=>setPacking(name)}>{name}</button>)}
      </div>}
      {customLines.length>0&&packing!=='Custom carton'&&<p role="alert">Finish or clear the custom carton before submitting.</p>}
      {(channel!=='RETAIL'||packing==='Individual units')&&<>
      <label>Find SKU or scan barcode<input value={search} placeholder="SKU, barcode, product, size or color" onChange={e=>{setSearch(e.target.value);const m=context.variants.find(v=>(channel==='RETAIL'?['FOOTWEAR','ACCESSORY']:['PACKAGING','CONSUMABLE','FIXED_ASSET']).includes(v.itemClass)&&(v.barcode===e.target.value||v.sku===e.target.value));setVariant(m?.id||'');}}/></label>
      <div style={flex}><label style={{flex:1,minWidth:180}}>SKU<select value={variant} onChange={e=>setVariant(e.target.value)}><option value="">Choose SKU ({visible.length} matches)</option>{(variant&&!visible.slice(0,150).some(v=>v.id===variant)&&map.get(variant)?[map.get(variant)!,...visible.slice(0,150)]:visible.slice(0,150)).map(v=><option value={v.id} key={v.id}>{caption(v)}</option>)}</select></label>
       <label>Units<input type="number" min={1} max={1000000} step={1} value={qty||''} onChange={e=>setQty(Number(e.target.value))}/></label><button type="button" onClick={addLoose}>Add individual units</button></div>
      {visible.length>150&&<small>Showing first 150 matches; narrow the search.</small>}
      </>}
      {channel==='RETAIL'&&packing==='Predefined carton'&&<>
       <div style={flex}><label>Template<select value={templateId} onChange={e=>setTemplateId(e.target.value)}><option value="">Choose carton template</option>{context.templates.map(t=><option key={t.id} value={t.id}>{t.code} · {t.name} · {t.lines.reduce((n,l)=>n+l.quantity,0)} units · v{t.version}</option>)}</select></label>
        <label>Carton count<input type="number" min={1} max={100000} value={packs||''} onChange={e=>setPacks(Number(e.target.value))}/></label><button type="button" onClick={addTemplate}>Add predefined cartons</button></div>
      </>}
      {channel==='RETAIL'&&packing==='Custom carton'&&<>
       <p>Choose a product and define its size and color composition.</p>
       <div style={flex}><label>Product<select value={customProduct} onChange={e=>{if(customLines.length&&!window.confirm('Clear the unfinished carton composition?'))return;setCustomProduct(e.target.value);setCustomLines([]);setCustomVariant('');}}><option value="">Choose product</option>{products.map(([id,title])=><option key={id} value={id}>{title}</option>)}</select></label><label>Carton name<input maxLength={160} value={customName} onChange={e=>setCustomName(e.target.value)}/></label>
        <label>Size / color<select value={customVariant} onChange={e=>setCustomVariant(e.target.value)}><option value="">Choose size / color</option>{context.variants.filter(v=>v.productId===customProduct).map(v=><option key={v.id} value={v.id}>{v.sku} · {v.size} / {v.color}</option>)}</select></label><label>Units per carton<input type="number" min={1} max={10000} value={customQty||''} onChange={e=>setCustomQty(Number(e.target.value))}/></label><button type="button" onClick={addCustomLine}>Add composition line</button></div>
       {customLines.map(l=><div key={l.variantId} style={flex}><span>{caption(map.get(l.variantId))} × {l.quantityPerCarton}</span><button type="button" className="secondary" onClick={()=>setCustomLines(customLines.filter(x=>x.variantId!==l.variantId))}>Remove</button></div>)}
       <p>{qtyText(customLines,'quantityPerCarton')} units per custom carton</p>
       <div style={flex}><label>Carton count<input type="number" min={1} max={100000} value={customPacks||''} onChange={e=>setCustomPacks(Number(e.target.value))}/></label><button type="button" onClick={addCustom}>Add custom cartons</button></div>
      </>}
      {!!groups.length&&<div><h3>Cartons</h3>{groups.map((g,i)=><div key={i} style={box}><strong>{g.name} · {g.packQuantity} cartons</strong><p>{qtyText(g.lines,'quantityPerCarton')} units per carton</p>{g.lines.map(l=><div key={l.variantId}>{caption(map.get(l.variantId))} × {l.quantityPerCarton}</div>)}<button className="secondary" onClick={()=>setGroups(groups.filter((_,j)=>j!==i))}>Remove carton group</button></div>)}</div>}
      {!!loose.length&&<div><h3>Individual units</h3>{loose.map(l=><div key={l.variantId} style={flex}><span>{caption(map.get(l.variantId))} × {l.quantity}</span><button className="secondary" onClick={()=>setLoose(loose.filter(x=>x.variantId!==l.variantId))}>Remove</button></div>)}</div>}
      <label>Request note (optional)<textarea value={note} maxLength={500} onChange={e=>setNote(e.target.value)}/></label>
     </fieldset>
     <div className="wf30d-heading">
      <span>Review quantities</span>
      <h3>Request summary</h3>
     </div>{expanded.length>0&&!valid&&<p role="alert">Reduce quantities: up to 500 SKUs, 1,000,000 total units per SKU, and 100,000 loose units per SKU in carton plans.</p>}<div className="wf30d-request-summary">
      <div>
       <span>Cartons</span>
       <strong>{
        groups.reduce((n,g)=>n+g.packQuantity,0)
       }</strong>
      </div>
      <div>
       <span>Individual units</span>
       <strong>{qtyText(loose,'quantity')}</strong>
      </div>
      <div>
       <span>Unique SKUs</span>
       <strong>{expanded.length}</strong>
      </div>
      <div className="wf30d-total">
       <span>Total units</span>
       <strong>{total}</strong>
      </div>
     </div>
     <div style={{...scroll,maxHeight:280,overflowY:'auto'}}><table><thead><tr><th>SKU</th><th>Requested units</th></tr></thead><tbody>{expanded.map(l=><tr key={l.variantId}><td>{caption(map.get(l.variantId))}</td><td>{l.quantity}</td></tr>)}</tbody></table></div>
     {attempt&&<p>Attempt reference: {attempt.requestId}. Original request payload saved on this device. Retry uses the original reference and quantities.</p>}
     <div style={flex}><button disabled={busy||!online||(!attempt&&(!valid||customLines.length>0||!source||(!context.canReview&&(!deviceId||!shiftId))))} onClick={()=>void submit()}>{attempt?'Retry same request':context.canReview?'Submit stock request':'Send to branch manager'}</button>
      {attempt&&<button className="secondary" disabled={busy} onClick={()=>{if(window.confirm('Only abandon this attempt after confirming it was not recorded in history. Abandon?')){
       try{
        const saved=storedAttempt(storageKey,locationId);

        if(saved&&saved.requestId!==attempt.requestId){
         throw new Error('Another attempt is present. Refresh.');
        }

        localStorage.removeItem(storageKey);
        setAttempt(null);

       }catch(e:any){
        setError(e.message||String(e));
       }
      }}}>Abandon attempt</button>}</div>
    </div>
   </>}
   {task==='REVIEW'&&context.canReview&&<div style={box}>
    <div className="wf30d-heading">
     <span>Approval queue</span>
     <h3>Pending branch-manager review</h3>
    </div>
    {!pending.length&&<p>No pending drafts on this page.</p>}
    {pending.map(d=><article key={d.request.requestId} style={box}><strong>{sourceLabel(d.request.transfer.sourceId)} · {d.request.transfer.stockChannel==='NON_TRADE'?'Operational':'Merchandise'}</strong>
     <p>{d.request.requestedBy} · {new Date(d.createdAt).toLocaleString()} · {d.request.note||'No note'}</p>
     <button type="button" disabled={busy} onClick={()=>{setReviewId(d.request.requestId);setReason('');setError('')}}>Review {qtyText(d.items,'quantity')} units</button>
     {reviewId===d.request.requestId&&<RecordWorkspace title="Review stock request"
      subtitle={sourceLabel(d.request.transfer.sourceId)+' · '+d.request.requestedBy}
      busy={busy} onBack={()=>{
       if(reason&&!window.confirm('Discard the decision reason?'))return;
       setReviewId('');setReason('');
      }} feedback={<>{!online&&<p role="alert">Reconnect before deciding.</p>}{error&&<p role="alert">{error}</p>}</>}>
     <p>{d.request.requestedBy} · {new Date(d.createdAt).toLocaleString()} · {d.request.note||'No note'}</p>
     {d.items.map((i:any)=><div key={i.variantId}>{itemCaption(i.variant,i.variantId)} × {i.quantity}</div>)}
     {d.request.transfer.cartonPlan?.groups?.map((g:any,i:number)=>{
      const t=context.templates.find(t=>t.id===g.assortmentId&&t.version===g.expectedVersion);
      const lines=g.kind==='CUSTOM'?g.lines:t?.lines?.map(l=>({variantId:l.variantId,quantityPerCarton:l.quantity}));
      return <div key={i} style={box}><strong>{g.name||t?.name||g.assortmentId} · {g.packQuantity} cartons {g.expectedVersion?'(v'+g.expectedVersion+')':''}</strong>
       {lines?.map((l:any)=><div key={l.variantId}>{itemCaption(d.items.find((x:any)=>x.variantId===l.variantId)?.variant,l.variantId)} × {l.quantityPerCarton} per carton</div>)}
       {!lines&&<p>Original template version unavailable. Approval will be blocked; reject and request a refreshed draft.</p>}</div>;
     })}
     {d.request.transfer.cartonPlan?.loose?.map((l:any)=><div key={l.variantId}>Individual units: {itemCaption(d.items.find((x:any)=>x.variantId===l.variantId)?.variant,l.variantId)} × {l.quantity}</div>)}
     <div><label>Decision reason (at least 5 characters)<textarea maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label><div style={flex}><button disabled={busy||!online||reason.trim().length<5} onClick={()=>void decide('APPROVED')}>Approve draft and create transfer request</button><button className="secondary" disabled={busy||!online||reason.trim().length<5} onClick={()=>void decide('REJECTED')}>Reject</button></div></div>
     </RecordWorkspace>}
    </article>)}
   </div>}
   {task==='HISTORY'&&<div style={box}>
    {context.canReview&&<div style={flex}>
     <button type="button" aria-pressed={!incoming} className={incoming?'secondary':''} onClick={()=>setIncoming(false)}>POS requests</button>
     <button type="button" aria-pressed={incoming} className={incoming?'':'secondary'} onClick={()=>setIncoming(true)}>Incoming transfers</button>
    </div>}
    {(!context.canReview||!incoming)&&<>
    {!context.canReview&&<h3>My POS requests</h3>}
    {!history?.drafts.length&&<p>No POS requests on this page.</p>}
    {history?.drafts.map(d=><div key={d.request.requestId} style={box}>
     <button type="button" className="secondary" onClick={()=>setDetail('request:'+d.request.requestId)}>{new Date(d.createdAt).toLocaleDateString()} · {sourceLabel(d.request.transfer.sourceId)} · {qtyText(d.items,'quantity')} units · {d.transfer?.status||d.decision?.decision||'PENDING_REVIEW'}</button>
     {detail==='request:'+d.request.requestId&&<RecordWorkspace title="Stock request" busy={false} onBack={()=>setDetail('')}>
     <p>{d.request.requestId} · {d.request.note||'No note'}</p>{d.items.map((i:any)=><div key={i.variantId}>{itemCaption(i.variant,i.variantId)} × {i.quantity}</div>)}{d.decision&&<p>Decision: {d.decision.decision} · {d.decision.reason}</p>}{d.transfer&&<p>Transfer: {d.transfer.transferNumber}</p>}</RecordWorkspace>}</div>)}
    </>}
    {context.canReview&&incoming&&<>
     <p>Source approval, dispatch and receipt are managed in Stock transfers.</p>
     {!history?.transfers.length&&<p>No incoming transfers on this page.</p>}
     {history?.transfers.map(t=><div key={t.id} style={box}>
      <button type="button" className="secondary" onClick={()=>setDetail('transfer:'+t.id)}>{t.transferNumber} · {t.source.name} · {t.status} · {t.stockChannel==='NON_TRADE'?'Operational':'Merchandise'}</button>
      {detail==='transfer:'+t.id&&<RecordWorkspace title={String(t.transferNumber)} busy={false} onBack={()=>setDetail('')}><p>Requested {qtyText(t.items,'requestedQty')} / received {qtyText(t.items,'receivedQty')} / damaged {qtyText(t.items,'damagedQty')} / shortage {qtyText(t.items,'shortageQty')}</p>
      {t.items.map((i:any,j:number)=><div key={j}>{itemCaption(i.variant,'')} · {i.requestedQty} requested / {i.receivedQty} received</div>)}</RecordWorkspace>}</div>)}</>}
   </div>}
   {task!=='CREATE'&&<div style={flex}><button className="secondary" disabled={busy||!online||offset===0} onClick={()=>void refresh(Math.max(0,offset-50),false)}>Previous</button><span>Page {offset/50+1}</span><button className="secondary" disabled={busy||!online||!history?.hasMore} onClick={()=>void refresh(offset+50,false)}>Next</button></div>}
  </>}
 </section>;
}
