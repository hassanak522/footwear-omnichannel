'use client';

import {useEffect,useMemo,useState} from 'react';

type Row=Record<string,any>;
type PairLine={variantId:string;quantity:number};
type CompositionLine={variantId:string;quantityPerCarton:number};
type Template={id:string;productId:string;name:string;code:string;version:number;lines:Array<{variantId:string;quantity:number}>};
export type CartonDraft={
 id:string;kind:'TEMPLATE'|'CUSTOM';productId:string;name:string;
 packQuantity:number;assortmentId?:string;expectedVersion?:number;
 lines:CompositionLine[];
};

const panel:React.CSSProperties={border:'1px solid #cbd5e1',borderRadius:10,padding:14,margin:'12px 0',display:'grid',gap:10};
const grid:React.CSSProperties={display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,180px),1fr))',gap:10,alignItems:'end'};
const field:React.CSSProperties={width:'100%',padding:8,border:'1px solid #94a3b8',borderRadius:6,background:'transparent',color:'inherit'};
const label=(v?:Row)=>v?[v.productTitle,v.sku,v.size,v.color].filter(Boolean).join(' / '):'Unknown variant';
function valid(n:number,max=100000){return Number.isSafeInteger(n)&&n>0&&n<=max;}

// Canonical transfer quantities remain individual SKU pairs. Cartons are reusable packing instructions.
export function buildTransferDraft(groups:CartonDraft[],rawLoose:PairLine[]){
 const loose=rawLoose.filter(l=>l.variantId!==''||l.quantity!==1);
 if(groups.length>100||loose.length>500)throw new Error('Maximum 100 carton groups and 500 loose lines.');
 if(loose.some(l=>!l.variantId||!valid(l.quantity,groups.length?100000:2147483647)))throw new Error('Select a SKU and a positive whole-pair quantity for every loose line.');
 if(new Set(loose.map(l=>l.variantId)).size!==loose.length)throw new Error('Combine duplicate loose SKU lines.');
 if(new Set(groups.filter(g=>g.kind==='TEMPLATE').map(g=>g.assortmentId)).size!==groups.filter(g=>g.kind==='TEMPLATE').length)throw new Error('Combine repeated carton templates.');
 const totals=new Map<string,number>();
 function add(id:string,n:number){
  const next=(totals.get(id)??0)+n;
  if(!id||!valid(n,groups.length?100000:2147483647)||!valid(next,groups.length?100000:2147483647))throw new Error('Invalid or excessive combined SKU quantity.');
  totals.set(id,next);
 }
 for(const g of groups){
  if(!valid(g.packQuantity)||!g.productId||!g.lines.length||g.lines.length>100||g.name.trim().length<2||g.name.length>160)throw new Error('Complete each carton composition and carton count.');
  if(new Set(g.lines.map(l=>l.variantId)).size!==g.lines.length)throw new Error('A carton contains duplicate SKU lines.');
  let perCarton=0;
  for(const l of g.lines){
   if(!valid(l.quantityPerCarton,10000))throw new Error('Carton contents must be positive whole pairs.');
   perCarton+=l.quantityPerCarton;
   add(l.variantId,l.quantityPerCarton*g.packQuantity);
  }
  if(!valid(perCarton))throw new Error('Carton capacity exceeds the supported limit.');
  if(g.kind==='TEMPLATE'&&(!g.assortmentId||!Number.isSafeInteger(g.expectedVersion)))throw new Error('Select a versioned carton template.');
 }
 for(const l of loose)add(l.variantId,l.quantity);
 const items=Array.from(totals,([variantId,quantity])=>({variantId,quantity})).sort((a,b)=>a.variantId.localeCompare(b.variantId));
 if(!items.length)throw new Error('Add at least one carton or loose SKU.');
 const cartonPlan=groups.length?{
  groups:groups.map(g=>g.kind==='TEMPLATE'?{
   kind:g.kind,assortmentId:g.assortmentId,expectedVersion:g.expectedVersion,packQuantity:g.packQuantity
  }:{kind:g.kind,productId:g.productId,name:g.name.trim(),packQuantity:g.packQuantity,lines:g.lines}),
  loose:loose.slice().sort((a,b)=>a.variantId.localeCompare(b.variantId))
 }:undefined;
 return {items,cartonPlan};
}

export function TransferCartonBuilder({variants,groups,setGroups,loose,disabled}:{
 variants:Row[];groups:CartonDraft[];setGroups:(next:CartonDraft[])=>void;loose:PairLine[];disabled:boolean;
}){
 const [templates,setTemplates]=useState<Template[]>([]);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 const [reload,setReload]=useState(0);
 const [templateId,setTemplateId]=useState('');
 const [productId,setProductId]=useState('');
 const [customName,setCustomName]=useState('');
 const [customLines,setCustomLines]=useState<Record<string,string>>({});
 const map=useMemo(()=>new Map(variants.map(v=>[String(v.id),v])),[variants]);
 const eligible=useMemo(()=>variants.filter(v=>v.active!==false&&v.productActive!==false&&v.productId&&['FOOTWEAR','ACCESSORY'].includes(v.itemClass)),[variants]);
 const products=useMemo(()=>Array.from(new Map(eligible.map(v=>[String(v.productId),String(v.productTitle||v.productId)])).entries()).sort((a,b)=>a[1].localeCompare(b[1])),[eligible]);
 useEffect(()=>{
  let active=true;
  setLoading(true);setError('');
  fetch('/api/v1/transfers/carton-templates',{credentials:'include',cache:'no-store'})
   .then(async r=>{if(!r.ok)throw new Error('Carton templates unavailable (HTTP '+r.status+').');const data=await r.json();if(!Array.isArray(data))throw new Error('Invalid carton template response.');if(active)setTemplates(data);})
   .catch(e=>{if(active){setTemplates([]);setError(e.message);}})
   .finally(()=>{if(active)setLoading(false);});
  return()=>{active=false;};
 },[reload]);
 const selected=templates.find(t=>t.id===templateId);
 function addTemplate(){
  setError('');
  if(!selected||loading)return;
  if(groups.some(g=>g.assortmentId===selected.id)){setError('This template is already selected. Change its carton count below.');return;}
  if(selected.lines.some(l=>!map.has(l.variantId))){setError('Template contains a variant outside the available catalog. Refresh the page.');return;}
  if(groups.length>=100){setError('Maximum 100 carton groups.');return;}
  setGroups([...groups,{id:crypto.randomUUID(),kind:'TEMPLATE',productId:selected.productId,name:selected.name,assortmentId:selected.id,expectedVersion:selected.version,packQuantity:1,lines:selected.lines.map(l=>({variantId:l.variantId,quantityPerCarton:l.quantity}))}]);
 }
 function addCustom(){
  setError('');
  try{
   const lines=Object.entries(customLines).filter(([,value])=>value!==''&&Number(value)!==0).map(([variantId,value])=>({variantId,quantityPerCarton:Number(value)}));
   if(!lines.length||lines.some(l=>!valid(l.quantityPerCarton,10000)||!eligible.some(v=>v.id===l.variantId&&v.productId===productId)))throw new Error('Choose valid size/color quantities for this product.');
   const group:CartonDraft={id:crypto.randomUUID(),kind:'CUSTOM',productId,name:customName.trim()||'Custom carton',packQuantity:1,lines};
   buildTransferDraft([...groups,group],[]);
   setGroups([...groups,group]);setCustomLines({});setCustomName('');
  }catch(e){setError(e instanceof Error?e.message:'Invalid carton.');}
 }
 let preview:ReturnType<typeof buildTransferDraft>|null=null;
 let previewError='';
 if(groups.length){try{preview=buildTransferDraft(groups,loose);}catch(e){previewError=e instanceof Error?e.message:'Invalid composition.';}}
 return <section style={panel} aria-label="Carton transfer planning">
  <h4>Carton and mixed-pair transfer planning</h4>
  <p className="muted">Select a saved carton assortment or a custom mix of sizes and colors. Carton quantities expand into SKU pairs; loose pairs can be added separately. Supplier minimum-order quantities do not apply to internal transfers.</p>
  {error&&<p role="alert" className="error">{error}</p>}
  <div style={grid}>
   <label>Saved carton template<select style={field} value={templateId} disabled={disabled||loading} onChange={e=>setTemplateId(e.target.value)}><option value="">Select a template</option>{templates.map(t=><option key={t.id} value={t.id}>{t.code} — {t.name} ({t.lines.reduce((n,l)=>n+l.quantity,0)} pairs)</option>)}</select></label>
   <button type="button" disabled={disabled||loading||!selected} onClick={addTemplate}>Add saved carton</button>
   <button type="button" className="secondary" disabled={disabled||loading} onClick={()=>setReload(n=>n+1)}>Refresh templates</button>
  </div>
  {selected&&<p className="muted">{selected.lines.map(l=>`${label(map.get(l.variantId))} × ${l.quantity}`).join(' · ')}</p>}
  <details>
   <summary>Create a custom carton</summary>
   <div style={grid}>
    <label>Product<select style={field} value={productId} disabled={disabled} onChange={e=>{setProductId(e.target.value);setCustomLines({});}}><option value="">Select product</option>{products.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    <label>Carton name<input style={field} maxLength={160} value={customName} disabled={disabled} onChange={e=>setCustomName(e.target.value)} placeholder="e.g. Mixed sizes 12 pairs"/></label>
   </div>
   {productId&&<div style={{...grid,maxHeight:320,overflowY:'auto'}}>{eligible.filter(v=>v.productId===productId).map(v=><label key={v.id}>{[v.sku,v.size,v.color].filter(Boolean).join(' / ')}<input style={field} type="number" min={0} max={10000} step={1} disabled={disabled} value={customLines[v.id]??''} onChange={e=>setCustomLines(old=>({...old,[v.id]:e.target.value}))}/></label>)}</div>}
   <p>Pairs per custom carton: {Object.values(customLines).reduce((n,v)=>n+(Number(v)||0),0)}</p>
   <button type="button" disabled={disabled||!productId} onClick={addCustom}>Add custom carton</button>
  </details>
  {groups.map(g=><div key={g.id} style={panel}>
   <strong>{g.name}{g.kind==='TEMPLATE'?` (v${g.expectedVersion})`:''}</strong>
   <div>{g.lines.map(l=>`${label(map.get(l.variantId))} × ${l.quantityPerCarton}`).join(' · ')}</div>
   <div style={grid}>
    <label>Cartons<input style={field} type="number" min={1} max={100000} step={1} disabled={disabled} value={g.packQuantity||''} onChange={e=>setGroups(groups.map(x=>x.id===g.id?{...x,packQuantity:Number(e.target.value)}:x))}/></label>
    <p>{g.lines.reduce((n,l)=>n+l.quantityPerCarton,0)} pairs/carton · {g.packQuantity*g.lines.reduce((n,l)=>n+l.quantityPerCarton,0)} pairs total</p>
    <button type="button" className="secondary" disabled={disabled} onClick={()=>setGroups(groups.filter(x=>x.id!==g.id))}>Remove carton</button>
   </div>
  </div>)}
  {previewError&&<p role="alert">{previewError}</p>}
  {preview&&<div style={{overflowX:'auto'}}>
   <strong>Combined transfer: {preview.items.reduce((n,l)=>n+l.quantity,0)} pairs across {preview.items.length} SKUs</strong>
   <table><thead><tr><th>Variant</th><th>Pairs</th></tr></thead><tbody>{preview.items.map(l=><tr key={l.variantId}><td>{label(map.get(l.variantId))}</td><td>{l.quantity}</td></tr>)}</tbody></table>
  </div>}
 </section>;
}

export function TransferCartonSummary({plan}:{plan:Row}){
 if(!Array.isArray(plan?.groups)||!plan.groups.length)return null;
 return <section style={panel}>
  <h4>Recorded carton packing instructions</h4>
  <p className="muted">Frozen when the transfer was requested. These are packing instructions, not independently tracked sealed cartons. Dispatch and receipt remain SKU-level physical checks.</p>
  <div style={{overflowX:'auto'}}><table><thead><tr><th>Carton</th><th>Cartons</th><th>Pairs/carton</th><th>Composition</th></tr></thead><tbody>
   {plan.groups.map((g:Row)=><tr key={g.groupId}><td>{g.name}{g.version!==null?` (v${g.version})`:''}</td><td>{g.packQuantity}</td><td>{g.pairsPerCarton}</td><td>{(g.lines??[]).map((l:Row)=>`${l.sku} / ${l.size} / ${l.color} × ${l.quantityPerCarton}`).join(' · ')}</td></tr>)}
  </tbody></table></div>
  {Array.isArray(plan.loose)&&plan.loose.length>0&&<p><strong>Loose pairs:</strong> {plan.loose.map((l:Row)=>`${l.sku} × ${l.quantity}`).join(' · ')}</p>}
 </section>;
}

export function TransferCartonReceiptFill({plan,items,disabled,onFill}:{plan:Row;items:Row[];disabled:boolean;onFill:(values:Record<string,number>)=>void}){
 const [counts,setCounts]=useState<Record<string,string>>({});
 const [error,setError]=useState('');
 if(!Array.isArray(plan?.groups)||!plan.groups.length)return null;
 function fill(){
  setError('');
  try{
   const totals:Record<string,number>={};
   for(const g of plan.groups){
    const n=Number(counts[g.groupId]??'0');
    if(!Number.isSafeInteger(n)||n<0||n>g.packQuantity)throw new Error('Invalid carton count.');
    if(!n)continue;
    for(const l of g.lines)totals[l.variantId]=(totals[l.variantId]??0)+n*l.quantityPerCarton;
   }
   if(!Object.keys(totals).length)throw new Error('Enter the number of completely unpacked and verified good cartons.');
   for(const [id,n] of Object.entries(totals)){
    const item=items.find(l=>l.variantId===id);
    const remaining=item?item.dispatchedQty-item.receivedQty-item.damagedQty-item.shortageQty:-1;
    if(!Number.isSafeInteger(n)||!Number.isSafeInteger(remaining)||n<1||n>remaining)throw new Error('Carton contents exceed the outstanding SKU receipt. Use individual pair entry for partial or damaged cartons.');
   }
   if(window.confirm('Replace this receipt draft with the verified good pairs from these cartons? Re-enter damaged or loose pairs separately.')){onFill(totals);setCounts({});}
  }catch(e){setError(e instanceof Error?e.message:'Unable to fill receipt.');}
 }
 return <section style={panel}>
  <h4>Unpack and verify cartons at destination</h4>
  <p className="muted">Enter only complete cartons whose individual pairs have been physically checked as good. Incomplete or damaged cartons must be counted by SKU. This fills the receipt draft only; it does not post inventory.</p>
  {error&&<p role="alert">{error}</p>}
  <div style={grid}>{plan.groups.map((g:Row)=><label key={g.groupId}>{g.name} · {g.pairsPerCarton} pairs/carton<input style={field} type="number" min={0} max={g.packQuantity} step={1} value={counts[g.groupId]??''} disabled={disabled} onChange={e=>setCounts(old=>({...old,[g.groupId]:e.target.value}))}/></label>)}</div>
  <button type="button" disabled={disabled} onClick={fill}>Fill verified good pairs</button>
 </section>;
}
