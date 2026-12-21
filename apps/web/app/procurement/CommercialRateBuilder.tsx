'use client';
import React,{useEffect,useState} from 'react';

export type ContractRateLine={
 variantId:string;unitCost:string;minimumQuantity:string;
 orderMultiple:string;leadTimeDays:string;label?:string;
};
export type CartonRateDraft={
 assortmentId:string;version:number;cartonRate:string;minimumCartons:number;
 orderMultipleCartons:number;leadTimeDays:number;label:string;pairs:number;unitCost:string;
};
type Variant={id:string;sku:string;size:string;color:string};
type Product={id:string;title:string;variants:Variant[]};
type Template={
 id:string;version:number;code:string;name:string;minimumPacks:number;
 product:{title:string;enterpriseItemClass:string};
 lines:{variantId:string;quantity:number;variant:Variant&{active:boolean}}[];
};
const grid={display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,180px),1fr))',gap:12};
const box:React.CSSProperties={border:'1px solid #cbd5e1',borderRadius:10,padding:16,margin:'16px 0'};
const field:React.CSSProperties={width:'100%',boxSizing:'border-box',padding:9,border:'1px solid #cbd5e1',borderRadius:6};
const button:React.CSSProperties={background:'#0f766e',color:'white',border:0,borderRadius:6,padding:'9px 14px',cursor:'pointer'};
async function get(path:string,signal:AbortSignal){
 const r=await fetch('/api/v1/procurement/'+path,{credentials:'same-origin',cache:'no-store',signal});
 const result=await r.json();
 if(!r.ok)throw new Error(Array.isArray(result.message)?result.message.join('; '):result.message||'Unable to load rates');
 return result;
}
function whole(input:string,label:string,min=1,max=100000){
 const n=Number(input);
 if(!/^\d+$/.test(input.trim())||!Number.isSafeInteger(n)||n<min||n>max)throw new Error(label+' must be a whole number from '+min+' to '+max+'.');
 return n;
}
function price(input:string){
 const v=input.trim();
 if(!/^\d{1,10}(\.\d{1,2})?$/.test(v)||Number(v)<=0)throw new Error('Enter a positive PKR rate with at most two decimals.');
 const [integer,fraction='']=v.split('.');
 return Number(integer)*100+Number(fraction.padEnd(2,'0'));
}
function decimal(cents:number){return (cents/100).toFixed(2);}
function NumberField({label,value,change}:{label:string;value:string;change:(v:string)=>void}){
 return <label style={{display:'grid',gap:5}}>{label}<input style={field} inputMode="decimal" value={value} onChange={e=>change(e.target.value)}/></label>;
}

export default function CommercialRateBuilder({
 busy,leadTime,cartons,addLines,addCarton,removeCarton
}:{
 busy:boolean;leadTime:string;cartons:CartonRateDraft[];
 addLines:(rows:ContractRateLine[])=>void;
 addCarton:(row:CartonRateDraft)=>void;
 removeCarton:(index:number)=>void;
}){
 const [mode,setMode]=useState<'PRODUCT'|'CARTON'>('PRODUCT');
 const [products,setProducts]=useState<Product[]>([]);
 const [templates,setTemplates]=useState<Template[]>([]);
 const [search,setSearch]=useState('');
 const [query,setQuery]=useState('');
 const [productId,setProductId]=useState('');
 const [selected,setSelected]=useState<string[]>([]);
 const [rate,setRate]=useState('');
 const [minimum,setMinimum]=useState('1');
 const [multiple,setMultiple]=useState('1');
 const [lead,setLead]=useState(leadTime);
 const [templateId,setTemplateId]=useState('');
 const [cartonPrice,setCartonPrice]=useState('');
 const [minCartons,setMinCartons]=useState('1');
 const [multipleCartons,setMultipleCartons]=useState('1');
 const [cartonLead,setCartonLead]=useState(leadTime);
 const [loading,setLoading]=useState(false);
 const [truncated,setTruncated]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 useEffect(()=>{setLead(leadTime);setCartonLead(leadTime);},[leadTime]);
 useEffect(()=>{
  const controller=new AbortController();
  setLoading(true);
  get('contract-products?q='+encodeURIComponent(query),controller.signal)
   .then(data=>{if(!controller.signal.aborted){setProducts(data.rows??[]);setTruncated(!!data.truncated);}})
   .catch(e=>{if(!controller.signal.aborted)setError(String(e.message??e));})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return ()=>controller.abort();
 },[query]);
 useEffect(()=>{
  const controller=new AbortController();
  get('execution/purchase-configuration',controller.signal).then(data=>{
   if(!controller.signal.aborted)setTemplates((data.assortments??[]).filter((t:Template)=>
    ['FOOTWEAR','ACCESSORY'].includes(t.product.enterpriseItemClass)&&t.lines.length&&t.lines.every(l=>l.variant.active)));
  }).catch(e=>{if(!controller.signal.aborted)setError(String(e.message??e));});
  return ()=>controller.abort();
 },[]);
 const product=products.find(p=>p.id===productId);
 const template=templates.find(t=>t.id===templateId);
 const pairs=template?.lines.reduce((n,l)=>n+l.quantity,0)??0;
 function perform(action:()=>void){setError('');setNotice('');try{action();}catch(e){setError(e instanceof Error?e.message:String(e));}}
 function bulk(){
  if(!product||!selected.length)throw new Error('Select a product and at least one SKU.');
  const ids=new Set(selected);
  const rows=product.variants.filter(v=>ids.has(v.id));
  const unitCost=decimal(price(rate));
  const minimumQuantity=String(whole(minimum,'Minimum pairs per SKU'));
  const orderMultiple=String(whole(multiple,'Order multiple per SKU'));
  const leadTimeDays=String(whole(lead,'Lead time',0,365));
  addLines(rows.map(v=>({variantId:v.id,label:v.sku+' / '+v.size+' / '+v.color,unitCost,minimumQuantity,orderMultiple,leadTimeDays})));
  setNotice(rows.length+' SKU rates added. Individual rates remain editable below.');
 }
 function carton(){
  if(!template||pairs<1)throw new Error('Select an active carton template.');
  const total=price(cartonPrice);
  if(total%pairs!==0||total/pairs<1)
   throw new Error('The carton rate must divide exactly into a positive two-decimal pair price. For other rates, enter individual SKU prices.');
  const minimumCartons=whole(minCartons,'Minimum cartons',Math.max(1,template.minimumPacks));
  const orderMultipleCartons=whole(multipleCartons,'Carton order multiple');
  if(template.lines.some(l=>l.quantity*minimumCartons>100000||l.quantity*orderMultipleCartons>100000))throw new Error('Derived SKU quantity exceeds 100000.');
  addCarton({assortmentId:template.id,version:template.version,cartonRate:decimal(total),minimumCartons,orderMultipleCartons,
   leadTimeDays:whole(cartonLead,'Lead time',0,365),label:template.code+' / '+template.product.title+' (v'+template.version+')',pairs,unitCost:decimal(total/pairs)});
  setNotice('Carton tier added. The API will expand and validate its SKU composition on save.');
 }
 return <fieldset disabled={busy} style={box}>
  <legend><strong>Add contract rates in bulk</strong></legend>
  <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
   <button type="button" style={{...button,background:mode==='PRODUCT'?'#0f766e':'#64748b'}} onClick={()=>setMode('PRODUCT')}>Product / multiple SKUs</button>
   <button type="button" style={{...button,background:mode==='CARTON'?'#0f766e':'#64748b'}} onClick={()=>setMode('CARTON')}>Carton rate</button>
  </div>
  {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}
  {notice&&<p role="status" style={{color:'#15803d'}}>{notice}</p>}
  {mode==='PRODUCT'?<>
   <div style={{...grid,marginTop:12}}>
    <label>Search product or SKU<input style={field} value={search} onChange={e=>setSearch(e.target.value)}/></label>
    <button type="button" style={button} disabled={loading} onClick={()=>{setProductId('');setSelected([]);setQuery(search.trim());}}>Search</button>
    <label>Product / article<select style={field} value={productId} disabled={loading} onChange={e=>{
     const id=e.target.value;setProductId(id);setSelected(products.find(p=>p.id===id)?.variants.map(v=>v.id)??[]);
    }}><option value="">Select product</option>{products.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
   </div>
   {truncated&&<p>Showing up to 100 products. Search for additional articles.</p>}
   {loading&&<p role="status">Loading products...</p>}
   {product&&<>
    <p>{selected.length} / {product.variants.length} SKUs selected</p>
    <div style={{display:'flex',gap:8}}>
     <button type="button" onClick={()=>setSelected(product.variants.map(v=>v.id))}>Select all</button>
     <button type="button" onClick={()=>setSelected([])}>Clear selection</button>
    </div>
    <div style={{...grid,maxHeight:240,overflowY:'auto',margin:'12px 0'}}>
     {product.variants.map(v=><label key={v.id} style={{display:'flex',gap:6,alignItems:'center'}}>
      <input type="checkbox" checked={selected.includes(v.id)} onChange={e=>setSelected(previous=>e.target.checked?[...previous,v.id]:previous.filter(id=>id!==v.id))}/>
      <span>{v.sku} - {v.color} / {v.size}</span>
     </label>)}
    </div>
    <div style={grid}>
     <NumberField label="Rate per pair (PKR)" value={rate} change={setRate}/>
     <NumberField label="Minimum quantity per SKU" value={minimum} change={setMinimum}/>
     <NumberField label="Order multiple per SKU" value={multiple} change={setMultiple}/>
     <NumberField label="Lead time (days)" value={lead} change={setLead}/>
    </div>
    <button type="button" style={{...button,marginTop:12}} onClick={()=>perform(bulk)}>Add selected SKU rates</button>
   </>}
  </>:<>
   <div style={{...grid,marginTop:12}}>
    <label>Saved carton<select style={field} value={templateId} onChange={e=>{
     const id=e.target.value;setTemplateId(id);setMinCartons(String(templates.find(t=>t.id===id)?.minimumPacks??1));
    }}><option value="">Select carton template</option>{templates.map(t=><option key={t.id} value={t.id}>{t.code} - {t.product.title} (v{t.version})</option>)}</select></label>
    <NumberField label="Price per carton (PKR)" value={cartonPrice} change={setCartonPrice}/>
    <NumberField label="Minimum cartons" value={minCartons} change={setMinCartons}/>
    <NumberField label="Order multiple (cartons)" value={multipleCartons} change={setMultipleCartons}/>
    <NumberField label="Lead time (days)" value={cartonLead} change={setCartonLead}/>
   </div>
   {template&&<div style={{margin:'12px 0'}}><strong>{pairs} pairs/carton (minimum {template.minimumPacks})</strong>
    <p>{template.lines.map(l=>l.variant.color+' '+l.variant.size+' x '+l.quantity).join(' | ')}</p>
    <p>Equivalent rate per pair: {cartonPrice&&Number.isFinite(Number(cartonPrice))?'PKR '+(Number(cartonPrice)/pairs).toFixed(2):'--'}</p>
   </div>}
   <p>Carton rates expand to SKU tiers using the saved composition. Create custom reusable cartons in Product Catalog before selecting them here.</p>
   <button type="button" style={button} onClick={()=>perform(carton)}>Add carton rate</button>
  </>}
  {cartons.length>0&&<div style={{marginTop:16}}><h4>Prepared carton tiers</h4>
   {cartons.map((c,i)=><div key={c.assortmentId+':'+c.minimumCartons} style={{...box,margin:'8px 0'}}>
    <strong>{c.label}</strong><p>PKR {c.cartonRate} / {c.pairs} pairs; PKR {c.unitCost} per pair; minimum {c.minimumCartons}; multiple {c.orderMultipleCartons} cartons.</p>
    <button type="button" onClick={()=>removeCarton(i)}>Remove carton tier</button>
   </div>)}
  </div>}
 </fieldset>;
}
