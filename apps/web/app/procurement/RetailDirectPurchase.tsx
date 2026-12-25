'use client';

import React,{useEffect,useRef,useState} from 'react';

type Policy={limit:number|null;version:number|null;actorId:string;owner:boolean};
type Place={id:string;name:string;code:string;type:string};
type Supplier={id:string;name:string;code:string;active:boolean;procurementBlocked:boolean};
type Variant={id:string;sku:string;size:string;color:string;product:{title:string}};
type Line={variantId:string;label:string;quantity:string;unitCost:string};
type Draft={warehouseId:string;supplierId:string;purpose:string;documentReference:string;notes:string;lines:Line[]};
const blank:Draft={warehouseId:'',supplierId:'',purpose:'RETAIL_MERCHANDISE',documentReference:'',notes:'',lines:[]};

async function api(path:string,body?:unknown,signal?:AbortSignal){
 const response=await fetch('/api/v1/procurement/'+path,{
  credentials:'same-origin',cache:'no-store',signal,
  ...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
 });
 const data=await response.json().catch(()=>({}));
 if(!response.ok){
  const error=new Error(Array.isArray(data.message)?data.message.join('; '):data.message||'Purchase request failed');
  Object.assign(error,{status:response.status});
  throw error;
 }
 return data;
}
const money=(n:number)=>n.toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
const panel:React.CSSProperties={background:'#fff',border:'1px solid #e2e8f0',borderRadius:10,padding:20,marginBottom:16};
const grid:React.CSSProperties={display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))',gap:12};
const field:React.CSSProperties={display:'grid',gap:5,fontSize:13};
const control:React.CSSProperties={width:'100%',padding:9,boxSizing:'border-box',border:'1px solid #cbd5e1',borderRadius:6};
const primary:React.CSSProperties={padding:'10px 16px',background:'#0f766e',color:'#fff',border:0,borderRadius:6,cursor:'pointer',fontWeight:600};

export default function RetailDirectPurchase({onCreated}:{onCreated:(orderId:string)=>Promise<void>}){
 const [policy,setPolicy]=useState<Policy|null>(null);
 const [places,setPlaces]=useState<Place[]>([]);
 const [suppliers,setSuppliers]=useState<Supplier[]>([]);
 const [draft,setDraft]=useState<Draft>(blank);
 const [search,setSearch]=useState('');
 const [results,setResults]=useState<Variant[]>([]);
 const [searching,setSearching]=useState(false);
 const [searchError,setSearchError]=useState('');
 const [supplierName,setSupplierName]=useState('');
 const [supplierPhone,setSupplierPhone]=useState('');
 const supplierCode=useRef('');
 const busyRef=useRef(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [hasPending,setHasPending]=useState(false);

 function fieldChange<K extends keyof Draft>(key:K,value:Draft[K]){
  setDraft(old=>({...old,[key]:value}));
 }
 function updateLine(variantId:string,key:'quantity'|'unitCost',value:string){
  setDraft(old=>({...old,lines:old.lines.map(l=>l.variantId===variantId?{...l,[key]:value}:l)}));
 }
 const supplierChoices=suppliers.filter(s=>s.active&&!s.procurementBlocked);

 useEffect(()=>{
  const ctl=new AbortController();
  Promise.all([api('execution/retail-purchase-policy',undefined,ctl.signal),
   api('locations',undefined,ctl.signal),api('suppliers',undefined,ctl.signal)])
  .then(([p,l,s]:[Policy,Place[],Supplier[]])=>{
   if(ctl.signal.aborted)return;
   const warehouses=l.filter(x=>x.type==='WAREHOUSE');
   setPolicy(p);setPlaces(warehouses);setSuppliers(s);
   let previous:Draft|null=null;
   try{
    const pending=sessionStorage.getItem('walkify.retail.purchase.pending.'+p.actorId);
    if(pending){setHasPending(true);previous=JSON.parse(pending).draft;}
   }catch{ /* invalid local draft will be handled on submission */ }
   setDraft(previous??{...blank,warehouseId:warehouses.length===1?warehouses[0].id:''});
  })
  .catch(e=>{if(!ctl.signal.aborted)setError(String(e.message??e));});
  return ()=>ctl.abort();
 },[]);

 useEffect(()=>{
  const ctl=new AbortController();
  setResults([]);setSearchError('');
  if(search.trim().length<2){setSearching(false);return ()=>ctl.abort();}
  setSearching(true);
  const timer=window.setTimeout(()=>{
   api('catalog?q='+encodeURIComponent(search.trim())+'&purpose='+encodeURIComponent(draft.purpose),undefined,ctl.signal)
    .then(data=>{if(!ctl.signal.aborted)setResults(data);})
    .catch(e=>{if(!ctl.signal.aborted)setSearchError(e.message??String(e));})
    .finally(()=>{if(!ctl.signal.aborted)setSearching(false);});
  },250);
  return ()=>{window.clearTimeout(timer);ctl.abort();};
 },[search,draft.purpose]);

 const total=draft.lines.reduce((n,l)=>n+(Number(l.quantity)||0)*(Number(l.unitCost)||0),0);
 const routine=!!policy&&(policy.owner||(policy.limit!==null&&total>0&&total<=policy.limit));

 async function addSupplier(){
  if(busyRef.current)return;
  busyRef.current=true;setBusy(true);setError('');setNotice('');
  try{
   const name=supplierName.trim();
   if(name.length<2||name.length>160)throw new Error('Enter a supplier name (2–160 characters).');
   const code=supplierCode.current||(supplierCode.current='SUP-'+crypto.randomUUID().toUpperCase());
   let supplier:Supplier;
   try{
    supplier=await api('suppliers',{code,name,phone:supplierPhone.trim(),category:'UNCLASSIFIED'});
   }catch(e){
    // A retry after a lost response must not register a second supplier.
    const rows:Supplier[]=await api('suppliers?q='+encodeURIComponent(code));
    const prior=rows.find(s=>s.code===code&&s.name===name&&s.active&&!s.procurementBlocked);
    if(!prior)throw e;
    supplier=prior;
   }
   setSuppliers(old=>[...old.filter(s=>s.id!==supplier.id),supplier]);
   fieldChange('supplierId',supplier.id);
   supplierCode.current='';setSupplierName('');setSupplierPhone('');
   setNotice('Supplier registered.');
  }catch(e){setError(e instanceof Error?e.message:String(e));}
  finally{busyRef.current=false;setBusy(false);}
 }

 async function create(){
  if(busyRef.current||!policy)return;
  busyRef.current=true;setBusy(true);setError('');setNotice('');
  let key='';
  try{
   if(!places.some(p=>p.id===draft.warehouseId)||!supplierChoices.some(s=>s.id===draft.supplierId)){
    throw new Error('Select an active warehouse and supplier.');
   }
   if(draft.documentReference.trim().length<3||draft.documentReference.trim().length>160)throw new Error('Enter the supplier document or purchase reference (3–160 characters).');
   if(draft.notes.trim()&&(draft.notes.trim().length<5||draft.notes.trim().length>500))throw new Error('Notes must be 5–500 characters, or leave them blank.');
   if(!draft.lines.length||draft.lines.length>500)throw new Error('Add at least one SKU and no more than 500.');
   const payload={
    warehouseId:draft.warehouseId,supplierId:draft.supplierId,purpose:draft.purpose,
    documentReference:draft.documentReference.trim(),notes:draft.notes.trim(),
    lines:draft.lines.map(l=>{
     if(!/^\d+$/.test(l.quantity)||Number(l.quantity)<1||Number(l.quantity)>1000000||
        !/^\d{1,10}(\.\d{1,2})?$/.test(l.unitCost)||Number(l.unitCost)<=0){
      throw new Error('Enter a positive whole quantity and a valid unit cost for '+l.label+'.');
     }
     return {variantId:l.variantId,quantity:Number(l.quantity),unitCost:l.unitCost};
    })
   };
   if(!window.confirm('Confirm purchase of PKR '+money(total)+'? Stock will be added only when physically received.'))return;
   key='walkify.retail.purchase.pending.'+policy.actorId;
   const signature=JSON.stringify(payload);
   const old=sessionStorage.getItem(key);
   const pending=old?JSON.parse(old):null;
   if(pending&&pending.signature!==signature){
    throw new Error('A previous purchase request is pending. Restore its original details or verify the purchase register before starting a different request.');
   }
   const requestId=pending?.requestId??crypto.randomUUID();
   sessionStorage.setItem(key,JSON.stringify({requestId,signature,draft}));
   setHasPending(true);
   const execution=await api('execution/retail-purchases',{...payload,requestId});
   sessionStorage.removeItem(key);setHasPending(false);
   setDraft(old=>({...blank,warehouseId:old.warehouseId,purpose:old.purpose}));
   setSearch('');
   setNotice(execution.status==='PREPARED'?'Purchase saved. Owner approval is required.':'Purchase issued. You can receive stock when it arrives.');
   try{await onCreated(execution.orderId);}
   catch{setNotice('Purchase recorded. Refresh the purchase register to view the record; do not resubmit.');}
  }catch(e){
   const status=(e as {status?:number})?.status;
   if(key&&status!==undefined&&[400,401,403,404,422].includes(status)){sessionStorage.removeItem(key);setHasPending(false);}
   setError(e instanceof Error?e.message:String(e));
  }finally{busyRef.current=false;setBusy(false);}
 }

 return <section style={panel}>
  <h2>New purchase</h2>
  <p>Buy stock directly from a supplier. No requisition or rate contract is needed for this workflow.</p>
  {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}
  {notice&&<p role="status" style={{color:'#15803d'}}>{notice}</p>}
  {hasPending&&policy&&<div style={{marginBottom:12}}>
   <p>A purchase attempt is pending. Retry the original details or check the purchase register before clearing it.</p>
   <button type="button" disabled={busy} onClick={()=>{
    try{const saved=sessionStorage.getItem('walkify.retail.purchase.pending.'+policy.actorId);
     if(saved)setDraft(JSON.parse(saved).draft);
    }catch{setError('The local pending record could not be restored. Check the purchase register.');}
   }}>Restore pending details</button>{' '}
   <button type="button" disabled={busy} onClick={()=>{
    if(!window.confirm('Only clear this attempt after checking the purchase register. Have you verified that no duplicate purchase will be created?'))return;
    sessionStorage.removeItem('walkify.retail.purchase.pending.'+policy.actorId);setHasPending(false);setError('');
   }}>Clear verified attempt</button>
  </div>}
  {!policy?<p>Loading purchasing settings…</p>:<>
   <div style={grid}>
    <label style={field}>Receiving warehouse<select style={control} value={draft.warehouseId} disabled={busy}
     onChange={e=>fieldChange('warehouseId',e.target.value)}>
     <option value="">Select warehouse</option>{places.map(p=><option value={p.id} key={p.id}>{p.name} ({p.code})</option>)}
    </select></label>
    <label style={field}>Supplier<select style={control} value={draft.supplierId} disabled={busy}
     onChange={e=>fieldChange('supplierId',e.target.value)}>
     <option value="">Select supplier</option>{supplierChoices.map(s=><option value={s.id} key={s.id}>{s.name} ({s.code})</option>)}
    </select></label>
    <label style={field}>Purchase for<select style={control} value={draft.purpose} disabled={busy}
     onChange={e=>{
      if(draft.lines.length&&!window.confirm('Changing purchase purpose clears the selected SKU lines. Continue?'))return;
      setDraft(old=>({...old,purpose:e.target.value,lines:[]}));setSearch('');
     }}>
     <option value="RETAIL_MERCHANDISE">Retail merchandise</option>
     <option value="WHOLESALE_MERCHANDISE">Wholesale merchandise</option>
     <option value="OPERATIONAL_SUPPLIES">Operational supplies</option>
     <option value="CAPITAL_EQUIPMENT">Equipment</option>
    </select></label>
    <label style={field}>Supplier document / purchase reference<input style={control} maxLength={160}
     disabled={busy} value={draft.documentReference} onChange={e=>fieldChange('documentReference',e.target.value)}/></label>
   </div>
   <details style={{margin:'12px 0'}}>
    <summary>Add a new supplier</summary>
    <div style={grid}>
     <label style={field}>Supplier name<input style={control} disabled={busy} value={supplierName}
      onChange={e=>{setSupplierName(e.target.value);supplierCode.current='';}}/></label>
     <label style={field}>Phone (optional)<input style={control} disabled={busy} value={supplierPhone}
      onChange={e=>setSupplierPhone(e.target.value)}/></label>
    </div>
    <button type="button" style={primary} disabled={busy} onClick={()=>void addSupplier()}>Add supplier</button>
   </details>
   <label style={field}>Find product by SKU or name<input style={control} disabled={busy} value={search}
    placeholder="Type at least two characters" onChange={e=>setSearch(e.target.value)}/></label>
   {searching&&<p>Searching products…</p>}
   {searchError&&<p role="alert">{searchError}</p>}
   {!searching&&search.trim().length>=2&&!searchError&&!results.length&&<p>No eligible SKU found.</p>}
   {!!results.length&&<div style={{maxHeight:180,overflowY:'auto',border:'1px solid #e2e8f0'}}>
    {results.map(v=><div key={v.id} style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:8,borderBottom:'1px solid #e2e8f0'}}>
     <span>{v.product.title} · {v.sku} · {v.size} / {v.color}</span>
     <button type="button" disabled={busy||draft.lines.some(l=>l.variantId===v.id)||draft.lines.length>=500}
      onClick={()=>setDraft(old=>({...old,lines:[...old.lines,{variantId:v.id,label:v.sku+' · '+v.product.title+' / '+v.size+' / '+v.color,quantity:'1',unitCost:''}]}))}>Add</button>
    </div>)}
   </div>}
   <div style={{overflowX:'auto',marginTop:12}}>
    <table style={{width:'100%',borderCollapse:'collapse',fontSize:13}}>
     <thead><tr style={{textAlign:'left'}}><th>Product / SKU</th><th>Quantity</th><th>Unit cost (PKR)</th><th>Total (PKR)</th><th/></tr></thead>
     <tbody>{draft.lines.map(l=><tr key={l.variantId}>
      <td>{l.label}</td>
      <td><input aria-label={'Quantity '+l.label} style={control} type="number" min="1" step="1" disabled={busy}
       value={l.quantity} onChange={e=>updateLine(l.variantId,'quantity',e.target.value)}/></td>
      <td><input aria-label={'Unit cost '+l.label} style={control} inputMode="decimal" disabled={busy}
       value={l.unitCost} onChange={e=>updateLine(l.variantId,'unitCost',e.target.value)}/></td>
      <td>{money((Number(l.quantity)||0)*(Number(l.unitCost)||0))}</td>
      <td><button type="button" disabled={busy} onClick={()=>setDraft(old=>({...old,lines:old.lines.filter(x=>x.variantId!==l.variantId)}))}>Remove</button></td>
     </tr>)}</tbody>
    </table>
   </div>
   <label style={{...field,marginTop:12}}>Notes (optional)<input style={control} maxLength={500}
    disabled={busy} value={draft.notes} onChange={e=>fieldChange('notes',e.target.value)}/></label>
   <div style={{marginTop:14,display:'flex',gap:12,alignItems:'center',flexWrap:'wrap'}}>
    <strong>Purchase total: PKR {money(total)}</strong>
    <span>{policy.owner?'Owner authorization':policy.limit===null?'No valid routine limit configured. Owner approval required.':
     routine?'Within current purchase limit (PKR '+money(policy.limit)+')':'Purchases above PKR '+money(policy.limit)+' require owner approval.'}</span>
    <button type="button" style={primary} disabled={busy||!draft.lines.length}
     onClick={()=>void create()}>{busy?'Processing…':'Confirm purchase'}</button>
   </div>
   {policy.owner&&<p><a href="/admin/procurement-settings">Configure routine staff purchase limit</a></p>}
   <p style={{fontSize:12,color:'#64748b'}}>A purchase order is not a payment. Physical receiving, invoice reconciliation and supplier settlement remain recorded separately.</p>
  </>}
 </section>;
}
