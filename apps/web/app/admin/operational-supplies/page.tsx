'use client';

import {useEffect,useRef,useState} from 'react';
type Row=Record<string,any>;
const API='/api/v1';
async function api(path:string,body?:unknown,signal?:AbortSignal){
 const r=await fetch(API+path,{credentials:'same-origin',cache:'no-store',signal,
  ...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
 const data=await r.json().catch(()=>null);
 if(!r.ok)throw Error(Array.isArray(data?.message)?data.message.join('; '):data?.message||'HTTP '+r.status);
 return data;
}
function label(v:Row){return [v.productTitle,v.sku,v.size!=='N/A'?v.size:'',v.color!=='N/A'?v.color:''].filter(Boolean).join(' / ');}
export default function OperationalSupplies(){
 const [locations,setLocations]=useState<Row[]>([]);
 const [catalog,setCatalog]=useState<Row[]>([]);
 const [location,setLocation]=useState('');
 const [data,setData]=useState<Row|null>(null);
 const [tab,setTab]=useState('stock');
 const [query,setQuery]=useState('');
 const [page,setPage]=useState(0);
 const [variantId,setVariantId]=useState('');
 const [quantity,setQuantity]=useState('1');
 const [kind,setKind]=useState('CONSUMPTION');
 const [reason,setReason]=useState('');
 const [decisionReason,setDecisionReason]=useState('');
 const [minimum,setMinimum]=useState('0');
 const [busy,setBusy]=useState(false);
 const [loading,setLoading]=useState(false);
 const [message,setMessage]=useState('');
 const [error,setError]=useState('');
 const [units,setUnits]=useState<Row[]|null>(null);
 const [conversions,setConversions]=useState<Row[]>([]);
 const [unitId,setUnitId]=useState('');
 const [unitCode,setUnitCode]=useState('');
 const [unitName,setUnitName]=useState('');
 const [packSize,setPackSize]=useState('1');
 const lock=useRef(false);
 const cursor=useRef('');
 const read=useRef<AbortController|null>(null);
 const retry=useRef(new Map<string,string>());
 cursor.current=location;

 useEffect(()=>{
  const controller=new AbortController();
  Promise.all([api('/inventory/locations',undefined,controller.signal),api('/operational-supplies/catalog',undefined,controller.signal)])
   .then(([l,c])=>{
    if(controller.signal.aborted)return;
    const eligible=l.filter((v:Row)=>v.active!==false&&['WAREHOUSE','BRANCH'].includes(v.type));
    setLocations(eligible);setCatalog(c);
    if(eligible.length===1)setLocation(eligible[0].id);
   }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return ()=>controller.abort();
 },[]);
 async function refresh(usageOffset=0){
  if(!location)return;
  read.current?.abort();
  const controller=new AbortController();read.current=controller;
  setLoading(true);setError('');
  try{
   const result=await api('/operational-supplies/workspace?locationId='+encodeURIComponent(location)+'&usageOffset='+usageOffset,undefined,controller.signal);
   if(!controller.signal.aborted&&cursor.current===location)setData(result);
  }catch(e:any){
   if(!controller.signal.aborted&&cursor.current===location){setData(null);setError(e.message);}
  }finally{if(read.current===controller){read.current=null;setLoading(false);}}
 }
 useEffect(()=>{
  setData(null);setPage(0);setVariantId('');setUnits(null);setTab('stock');setMessage('');
  void refresh();
  return ()=>read.current?.abort();
 },[location]);
 useEffect(()=>setPage(0),[query]);
 async function run(operation:()=>Promise<unknown>,success:string,reload=true){
  if(lock.current)return;
  lock.current=true;setBusy(true);setError('');setMessage('');
  try{await operation();setMessage(success);if(reload)await refresh();}
  catch(e:any){setError(e.message);}
  finally{lock.current=false;setBusy(false);}
 }
 const byId=new Map(catalog.map(v=>[v.id,v]));
 const balances=new Map<string,Row>((data?.balances||[]).map((b:Row)=>[b.variantId,b]));
 const minimums=new Map<string,number>((data?.minimums||[]).map((m:Row)=>[m.variantId,Number(m.quantity)]));
 const registerIds=Array.from(new Set([...catalog.map(v=>String(v.id)),...balances.keys()]));
 const register=registerIds.map(id=>{
  const v=byId.get(id)||{id,sku:id,productTitle:'Inactive / unavailable SKU'};
  const b=balances.get(id)||{onHand:0,quarantined:0,owned:0,reserved:0,available:0,integrityValid:true};
  return {id,v,b,minimum:minimums.get(id)??0};
 });
 const filtered=register.filter(x=>[label(x.v),x.v.itemClass].join(' ').toLowerCase().includes(query.toLowerCase()));
 const pages=Math.max(1,Math.ceil(filtered.length/25)),currentPage=Math.min(page,pages-1);
 const eligible=catalog.filter(v=>['PACKAGING','CONSUMABLE'].includes(v.itemClass));
 const variantOptions=(options:Row[])=>options.map(v=><option key={v.id} value={v.id}>{label(v)}</option>);
 function usage(){
  const q=Number(quantity);
  if(!data||!variantId||!Number.isSafeInteger(q)||q<1||reason.trim().length<5){setError('Select a SKU, positive units and a detailed reason');return;}
  const payload={locationId:location,variantId,quantity:q,kind,reason:reason.trim()};
  const signature=JSON.stringify(payload);
  const requestId=retry.current.get(signature)||crypto.randomUUID();
  retry.current.set(signature,requestId);
  void run(async()=>{
   await api('/operational-supplies/usage',{...payload,requestId});
   retry.current.delete(signature);setReason('');setQuantity('1');
  },'Usage recorded for independent HQ approval; stock has not yet changed.');
 }
 async function loadUnits(){
  const [config,rows]=await Promise.all([api('/enterprise-configuration'),api('/enterprise-configuration/unit-conversions')]);
  setUnits(config.units||[]);setConversions(rows||[]);
 }
 function selectTab(next:string){
  setTab(next);setError('');setMessage('');setVariantId('');setQuantity('1');
  if(next==='packs'&&units===null)void run(loadUnits,'Packaging configuration loaded',false);
 }
 return <main className="stack" data-wf-u2-page="admin/operational-supplies" style={{padding:24,minHeight:'100vh'}}>
  <section className="card stack" data-wf-u2-heading="true">
   <a href="/admin">Back to workspace</a>
   <h1 data-wf-u2-title="true">Operational supplies & equipment</h1>
   <p>Branch and warehouse stock kept separately from retail and wholesale merchandise.</p>
   <div className="row">
    <label>Location <select value={location} disabled={busy} onChange={e=>setLocation(e.target.value)}>
     <option value="">Select authorized location</option>{locations.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}
    </select></label>
    <button disabled={!location||busy||loading} onClick={()=>void refresh()}>Refresh stock</button>
    <a className="secondary" href="/admin?workspaceTab=Transfers">Request / transfer operational stock</a>
    <a className="secondary" href="/procurement">Purchase requisitions</a>
   </div>
  </section>
  {error&&<p role="alert" className="error">{error}</p>}{message&&<p role="status">{message}</p>}
  {loading&&<p role="status">Loading operational stock...</p>}
  {data&&data.locationId===location&&<>
   <div className="row" role="group" aria-label="Operational tasks">
    {[['stock','Stock register'],['usage','Record usage'],['history','Usage history'],...(data.canConfigure?[['minimum','Stock minimums'],['packs','Purchase packs']]:[])].map(([k,t])=><button key={k} type="button" className={tab===k?'':'secondary'} disabled={busy} onClick={()=>selectTab(k)}>{t}</button>)}
   </div>
   {tab==='stock'&&<section className="card stack">
    <div className="row"><strong>{register.filter(x=>x.minimum>0&&x.b.available<=x.minimum).length} items at or below configured minimum</strong><span>{register.filter(x=>!x.b.integrityValid).length} stock integrity exceptions</span></div>
    <input placeholder="Search operational item or SKU" value={query} onChange={e=>setQuery(e.target.value)}/>
    <div className="tablewrap"><table><thead><tr>{['Item','Classification','Physical','Quarantined','Owned','Reserved','Available','Minimum','Status'].map(t=><th key={t}>{t}</th>)}</tr></thead>
    <tbody>{filtered.slice(currentPage*25,(currentPage+1)*25).map(x=><tr key={x.id}>
     <td>{label(x.v)}</td><td>{x.v.itemClass||'Unavailable'}</td><td>{x.b.onHand}</td><td>{x.b.quarantined}</td><td>{x.b.owned}</td><td>{x.b.reserved}</td><td>{x.b.available}</td><td>{x.minimum||'Not set'}</td>
     <td>{!x.b.integrityValid?'Reconcile':x.minimum>0&&x.b.available<=x.minimum?'Reorder':'Recorded'}</td></tr>)}</tbody></table></div>
    <div className="row"><button className="secondary" disabled={currentPage===0} onClick={()=>setPage(currentPage-1)}>Previous</button><span>Page {currentPage+1} of {pages}</span><button className="secondary" disabled={currentPage>=pages-1} onClick={()=>setPage(currentPage+1)}>Next</button></div>
   </section>}
   {tab==='usage'&&<section className="card stack">
    <h2>Record consumption or wastage</h2><p>Only packaging and consumables are eligible. Independent HQ approval posts the inventory issue.</p>
    <label>Item<select value={variantId} disabled={busy} onChange={e=>setVariantId(e.target.value)}><option value="">Choose SKU</option>{variantOptions(eligible)}</select></label>
    <p>Available: {balances.get(variantId)?.available??0} base units</p>
    <label>Quantity (base units)<input type="number" min="1" step="1" value={quantity} disabled={busy} onChange={e=>setQuantity(e.target.value)}/></label>
    <label>Usage type<select value={kind} disabled={busy} onChange={e=>setKind(e.target.value)}><option value="CONSUMPTION">Consumption</option><option value="WASTAGE">Wastage</option></select></label>
    <label>Reason<textarea value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
    <button disabled={busy||loading||!variantId} onClick={usage}>Submit usage for approval</button>
   </section>}
   {tab==='history'&&<section className="card stack">
    <h2>Usage requests and decisions</h2>
    {data.canApprove&&<label>Decision reason<textarea value={decisionReason} disabled={busy} onChange={e=>setDecisionReason(e.target.value)}/></label>}
    <p>Pending requests first, then history. Page {Math.floor(Number(data.usageOffset??0)/200)+1}.</p>
    <div style={{display:'flex',gap:8}}>
     <button type="button" className="secondary" disabled={loading||busy||!data.usageOffset} onClick={()=>void refresh(Math.max(0,Number(data.usageOffset??0)-200))}>Previous</button>
     <button type="button" className="secondary" disabled={loading||busy||!data.usageTruncated} onClick={()=>void refresh(Number(data.usageOffset??0)+200)}>Next</button>
    </div>
    <div className="tablewrap"><table><thead><tr>{['Date','SKU','Type','Quantity','Reason','Status','Decision'].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>
     {(data.usage||[]).map((r:Row)=><tr key={r.request.requestId}><td>{new Date(r.createdAt).toLocaleString('en-PK')}</td><td>{byId.get(r.request.variantId)?.sku||r.request.variantId}</td><td>{r.request.kind}</td><td>{r.request.quantity}</td><td>{r.request.reason}</td><td>{r.decision?.status||'REQUESTED'}</td><td>
      {data.canApprove&&!r.decision&&['APPROVED','REJECTED'].map(status=><button key={status} className="secondary" disabled={busy||decisionReason.trim().length<5} onClick={()=>{if(window.confirm('Confirm '+status.toLowerCase()+' usage decision?'))void run(()=>api('/operational-supplies/usage/decision',{requestId:r.request.requestId,decision:status,reason:decisionReason.trim()}),'Usage decision recorded');}}>{status==='APPROVED'?'Approve and post':'Reject'}</button>)}
      {r.decision?.reason||''}</td></tr>)}
    </tbody></table></div>
   </section>}
   {tab==='minimum'&&data.canConfigure&&<section className="card stack"><h2>Configure minimum quantity</h2>
    <label>Item<select value={variantId} disabled={busy} onChange={e=>{setVariantId(e.target.value);setMinimum(String(minimums.get(e.target.value)??0));}}><option value="">Choose SKU</option>{variantOptions(eligible)}</select></label>
    <label>Minimum quantity (0 disables)<input type="number" min="0" step="1" value={minimum} disabled={busy} onChange={e=>setMinimum(e.target.value)}/></label>
    <button disabled={busy||!variantId||!minimum.trim()} onClick={()=>void run(()=>api('/operational-supplies/minimum',{locationId:location,variantId,quantity:Number(minimum)}),'Minimum stock saved')}>Save minimum</button>
   </section>}
   {tab==='packs'&&data.canConfigure&&<section className="card stack"><h2>Purchase units and pack conversions</h2>
    <p>Reuse the existing unit conversion register. Inventory remains in base SKU units; conversions are selected during controlled PO preparation.</p>
    {units===null?<button disabled={busy} onClick={()=>void run(loadUnits,'Packaging configuration loaded',false)}>Load configuration</button>:<>
     <div className="row"><label>Unit code<input value={unitCode} onChange={e=>setUnitCode(e.target.value)}/></label><label>Unit name<input value={unitName} onChange={e=>setUnitName(e.target.value)}/></label>
     <button disabled={busy||!unitCode.trim()||unitName.trim().length<2} onClick={()=>void run(async()=>{await api('/enterprise-configuration/units',{code:unitCode,name:unitName});setUnitCode('');setUnitName('');await loadUnits();},'Unit created',false)}>Create unit</button></div>
     <label>Item<select value={variantId} onChange={e=>setVariantId(e.target.value)}><option value="">Choose SKU</option>{variantOptions(catalog)}</select></label>
     <label>Purchase unit<select value={unitId} onChange={e=>setUnitId(e.target.value)}><option value="">Choose unit</option>{units.map(u=><option key={u.id} value={u.id}>{u.name} ({u.code})</option>)}</select></label>
     <label>Base units per pack<input type="number" min="1" step="1" value={packSize} onChange={e=>setPackSize(e.target.value)}/></label>
     <button disabled={busy||!variantId||!unitId} onClick={()=>{if(window.confirm('Save this conversion for future purchasing?'))void run(async()=>{await api('/enterprise-configuration/unit-conversions',{variantId,unitId,baseQuantity:Number(packSize)});await loadUnits();},'Purchase pack conversion saved',false);}}>Save conversion</button>
     <div className="tablewrap"><table><thead><tr><th>SKU</th><th>Purchase unit</th><th>Base units</th></tr></thead><tbody>{conversions.filter(c=>byId.has(c.variantId)).map(c=><tr key={c.id}><td>{byId.get(c.variantId)?.sku}</td><td>{c.unit?.name}</td><td>{c.baseQuantity}</td></tr>)}</tbody></table></div>
    </>}
   </section>}
  </>}
 </main>;
}
