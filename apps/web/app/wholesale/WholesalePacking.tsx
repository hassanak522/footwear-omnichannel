'use client';

import {useState} from 'react';
import type {Dispatch,SetStateAction} from 'react';

type Row=Record<string,any>;

type Variant={
 id:string;
 sku:string;
 productId:string;
 product:string;
 size:string;
 color:string;
 available:number;
 wholesaleTiers?:{minimumQty:number;unitPrice:string}[];
};

type Member={
 variant:Variant;
 quantityPerCarton:number;
};

type Group={
 key:string;
 kind:'TEMPLATE'|'CUSTOM';
 productId:string;
 name:string;
 assortmentId?:string;
 expectedVersion?:number;
 packQuantity:number;
 members:Member[];
};

type Loose={
 variant:Variant;
 quantity:number;
};

export type WholesaleDraft={
 groups:Group[];
 loose:Loose[];
};

export const emptyWholesaleDraft=():WholesaleDraft=>({
 groups:[],
 loose:[]
});

const box={
 border:'1px solid #dbe3ea',
 borderRadius:8,
 padding:14,
 marginTop:12
};

const grid={
 display:'grid',
 gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,190px),1fr))',
 gap:12
};

const input={
 width:'100%',
 boxSizing:'border-box' as const,
 padding:9,
 border:'1px solid #cbd5e1',
 borderRadius:6
};

const button={
 background:'#0f766e',
 color:'#fff',
 border:0,
 borderRadius:6,
 padding:'9px 14px',
 cursor:'pointer'
};

function qty(value:unknown,max=100000){
 const number=Number(value);
 if(!Number.isSafeInteger(number)||
    number<1||number>max){
  throw new Error('Enter a valid positive whole quantity');
 }
 return number;
}

function aggregate(
 draft:WholesaleDraft
){

 const rows=new Map<string,{
  variant:Variant;
  quantity:number;
 }>();

 const add=(variant:Variant,quantity:number)=>{
  const prior=rows.get(variant.id);

  rows.set(variant.id,{
   variant,
   quantity:(prior?.quantity??0)+quantity
  });
 };

 for(const group of draft.groups){
  for(const member of group.members){
   add(
    member.variant,
    member.quantityPerCarton*group.packQuantity
   );
  }
 }

 for(const line of draft.loose){
  add(line.variant,line.quantity);
 }

 return [...rows.values()].sort(
  (a,b)=>a.variant.sku.localeCompare(b.variant.sku)
 );
}

export function buildWholesalePayload(draft:WholesaleDraft){

 const rows=aggregate(draft);

 if(!rows.length)throw new Error('Add cartons or individual pairs');

 if(rows.length>500||draft.groups.length>100||
    draft.loose.length>500){
  throw new Error('Order exceeds supported line capacity');
 }

 const lines=rows.map(row=>({
  variantId:row.variant.id,
  quantity:qty(row.quantity)
 }));

 return {
  lines,
  packing:{
   groups:draft.groups.map(group=>
    group.kind==='TEMPLATE'?{
     kind:'TEMPLATE',
     assortmentId:group.assortmentId,
     expectedVersion:group.expectedVersion,
     packQuantity:qty(group.packQuantity)
    }:{
     kind:'CUSTOM',
     productId:group.productId,
     name:group.name,
     packQuantity:qty(group.packQuantity),
     lines:group.members.map(member=>({
      variantId:member.variant.id,
      quantityPerCarton:qty(member.quantityPerCarton,10000)
     }))
    }),
   loose:draft.loose.map(line=>({
    variantId:line.variant.id,
    quantity:qty(line.quantity)
   }))
  }
 };
}

export default function WholesalePacking({
 catalog,warehouseId,draft,setDraft,api
}:{
 catalog:Row[];
 warehouseId:string;
 draft:WholesaleDraft;
 setDraft:Dispatch<SetStateAction<WholesaleDraft>>;
 api:(path:string,body?:unknown)=>Promise<any>;
}){

 const [productId,setProductId]=useState('');
 const [variants,setVariants]=useState<Variant[]>([]);
 const [templates,setTemplates]=useState<Row[]>([]);
 const [mode,setMode]=useState('TEMPLATE');
 const [templateId,setTemplateId]=useState('');
 const [packQuantity,setPackQuantity]=useState('1');
 const [capacity,setCapacity]=useState('12');
 const [customName,setCustomName]=useState('Custom carton');
 const [matrix,setMatrix]=useState<Record<string,string>>({});
 const [looseId,setLooseId]=useState('');
 const [looseQty,setLooseQty]=useState('1');
 const [loaded,setLoaded]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');

 const products=[...new Map(
  catalog.map(row=>[String(row.productId),String(row.product)])
 ).entries()].sort((a,b)=>a[1].localeCompare(b[1]));

 const rows=aggregate(draft);
 const reviewed=rows.map(row=>{
  const variant=catalog.find(v=>v.id===row.variant.id)??row.variant;
  const tiers:NonNullable<Variant['wholesaleTiers']>|undefined=variant.wholesaleTiers;
  const sorted=tiers?.slice().sort((a,b)=>b.minimumQty-a.minimumQty);
  const tier=sorted?.find(t=>t.minimumQty<=row.quantity);
  const minimum=sorted?.[sorted.length-1]?.minimumQty;
  return {...row,available:Number(variant.available),tier,minimum,known:Array.isArray(tiers)};
 });
 const shortages=reviewed.filter(r=>r.quantity>r.available).length;
 const gaps=reviewed.filter(r=>r.known&&!r.tier).length;

 const cartonCount=draft.groups.reduce(
  (sum,group)=>sum+group.packQuantity,0
 );

 const cartonPairs=draft.groups.reduce(
  (sum,group)=>sum+
   group.members.reduce(
    (n,member)=>n+member.quantityPerCarton,0
   )*group.packQuantity,0
 );

 const loosePairs=draft.loose.reduce(
  (sum,line)=>sum+line.quantity,0
 );

 const customPairs=variants.reduce(
  (sum,variant)=>sum+(Number(matrix[variant.id])||0),0
 );

 function attempt(work:()=>void){
  setError('');
  try{work();}
  catch(e){
   setError(e instanceof Error?e.message:String(e));
  }
 }

 async function loadProduct(){

  if(!productId||!warehouseId)return;

  setBusy(true);
  setError('');
  setLoaded(false);

  try{

   const result=await api('cartons?'+new URLSearchParams({
    warehouseId,productId
   }));

   setVariants(result.variants);
   setTemplates(result.templates);
   setTemplateId(result.templates[0]?.id??'');
   setMatrix({});
   setLooseId(result.variants[0]?.id??'');
   setMode(result.templates.length?'TEMPLATE':'CUSTOM');
   setLoaded(true);

  }catch(e){
   setError(e instanceof Error?e.message:String(e));
  }finally{
   setBusy(false);
  }
 }

 function addCarton(){

  const packs=qty(packQuantity);

  let group:Group;

  if(mode==='TEMPLATE'){

   const template=templates.find(row=>row.id===templateId);

   if(!template){
    throw new Error('Select a saved carton configuration');
   }

   if(packs<Number(template.minimumPacks)){
    throw new Error('Minimum cartons required: '+template.minimumPacks);
   }

   const members:Member[]=template.lines.map((line:Row)=>{

    const variant=variants.find(v=>v.id===line.variantId);

    if(!variant)throw new Error('Missing carton SKU');

    return {
     variant,
     quantityPerCarton:qty(line.quantityPerCarton,10000)
    };
   });

   group={
    key:'template:'+template.id,
    kind:'TEMPLATE',
    productId,
    name:template.name,
    assortmentId:template.id,
    expectedVersion:Number(template.version),
    packQuantity:packs,
    members
   };

  }else{

   const intended=qty(capacity);

   if(customName.trim().length<2||
      customName.trim().length>160){
    throw new Error('Enter a valid carton name');
   }

   const members=variants.flatMap(variant=>{

    const value=Number(matrix[variant.id]??0);

    if(value===0)return [];

    return [{
     variant,
     quantityPerCarton:qty(value,10000)
    }];
   });

   if(!members.length||members.length>100||
      members.reduce(
       (sum,row)=>sum+row.quantityPerCarton,0
      )!==intended){
    throw new Error(
     'Size/color quantities must equal the selected carton capacity'
    );
   }

   group={
    key:crypto.randomUUID(),
    kind:'CUSTOM',
    productId,
    name:customName.trim(),
    packQuantity:packs,
    members
   };
  }

  const next={
   ...draft,
   groups:[
    ...draft.groups.filter(row=>row.key!==group.key),
    group
   ]
  };

  buildWholesalePayload(next);
  setDraft(next);
 }

 function addLoose(){

  const variant=variants.find(row=>row.id===looseId);

  if(!variant)throw new Error('Select an individual SKU');

  const next={
   ...draft,
   loose:[
    ...draft.loose.filter(row=>row.variant.id!==variant.id),
    {variant,quantity:qty(looseQty)}
   ]
  };

  buildWholesalePayload(next);
  setDraft(next);
 }

 return <div style={box} className="wf30b-packing">

  <div className="wf30b-section-heading">
   <div>
    <span className="wf30b-eyebrow">Wholesale</span>
    <h3>Build your order</h3>
   </div>
  </div>

  <div className="wf30b-order-summary">
   <div className="wf30b-order-title">
    <span className="wf30b-eyebrow">Packing</span>
    <strong>Order draft</strong>
   </div>
   <div>
    <span>Cartons</span>
    <strong>{cartonCount}</strong>
   </div>
   <div>
    <span>Pairs in cartons</span>
    <strong>{cartonPairs}</strong>
   </div>
   <div>
    <span>Loose pairs</span>
    <strong>{loosePairs}</strong>
   </div>
   <div>
    <span>Unique SKUs</span>
    <strong>{rows.length}</strong>
   </div>
   <div className="wf30b-order-total">
    <span>Total pairs</span>
    <strong>{cartonPairs+loosePairs}</strong>
   </div>
  </div>

  <p>
   Choose a product from the warehouse catalog.
   Combine cartons and individual pairs in a single order.
  </p>

  <fieldset disabled={busy}
   style={{border:0,padding:0,margin:0,minWidth:0}}>

   <div style={grid}>
    <label>
     Product
     <select style={input} value={productId}
      onChange={e=>{
       setProductId(e.target.value);
       setLoaded(false);
       setVariants([]);
       setTemplates([]);
       setTemplateId('');
      }}>
      <option value="">Select a product</option>
      {products.map(([id,name])=>
       <option key={id} value={id}>{name}</option>
      )}
     </select>
    </label>

    <button type="button" style={button}
     disabled={!productId}
     onClick={loadProduct}>
     {busy?'Loading...':'Load sizes, colors and cartons'}
    </button>
   </div>

   {!products.length&&
    <p>Search or load the warehouse catalog above first.</p>}

   {loaded&&<>

    <div style={box}>

     <h4>Add carton</h4>

     <div style={grid}>
      <label>
       Carton type
       <select style={input} value={mode}
        onChange={e=>setMode(e.target.value)}>
        <option value="TEMPLATE">Saved carton</option>
        <option value="CUSTOM">Custom carton</option>
       </select>
      </label>

      <label>
       Number of cartons
       <input style={input} type="number" min="1"
        value={packQuantity}
        onChange={e=>setPackQuantity(e.target.value)}/>
      </label>
     </div>

     {mode==='TEMPLATE'?<>

      <label>
       Saved carton definition
       <select style={input} value={templateId}
        onChange={e=>setTemplateId(e.target.value)}>
        <option value="">Select saved carton</option>
        {templates.map(row=>
         <option key={row.id} value={row.id}>
          {row.name} - {row.lines.reduce(
           (n:number,line:Row)=>n+Number(line.quantityPerCarton),0
          )} pairs - version {row.version}
         </option>
        )}
       </select>
      </label>

      {templates.filter(row=>row.id===templateId).map(row=>
       <div key={row.id}>
        <p>Minimum cartons: {row.minimumPacks}</p>
        {row.lines.map((line:Row)=>{
         const variant=variants.find(v=>v.id===line.variantId);
         return <div key={line.variantId}>
          {variant?.sku} - {variant?.color} / {variant?.size}
          {' x '+line.quantityPerCarton+' per carton'}
         </div>;
        })}
       </div>
      )}

     </>:<>

      <div style={grid}>
       <label>
        Custom carton name
        <input style={input} value={customName}
         onChange={e=>setCustomName(e.target.value)}/>
       </label>
       <label>
        Pairs per carton
        <input style={input} type="number" min="1"
         value={capacity}
         onChange={e=>setCapacity(e.target.value)}/>
       </label>
      </div>

      <div style={{display:'flex',gap:8,margin:'10px 0',flexWrap:'wrap'}}>
       {[6,12,18].map(n=>
        <button type="button" key={n}
         onClick={()=>setCapacity(String(n))}>
         {n} pairs
        </button>
       )}
      </div>

      <p>
       Allocated: <strong>{customPairs}</strong> / {capacity} pairs
      </p>

      <div style={{overflowX:'auto'}}>
       <table style={{width:'100%',textAlign:'left'}}>
        <thead><tr>
         <th>SKU</th>
         <th>Color</th>
         <th>Size</th>
         <th>Available</th>
         <th>Pairs per carton</th>
        </tr></thead>
        <tbody>
         {variants.map(variant=>
          <tr key={variant.id}>
           <td>{variant.sku}</td>
           <td>{variant.color}</td>
           <td>{variant.size}</td>
           <td>{variant.available}</td>
           <td>
            <input style={{...input,minWidth:75}}
             aria-label={'Pairs per carton '+variant.sku}
             type="number" min="0"
             value={matrix[variant.id]??'0'}
             onChange={e=>setMatrix(old=>({
              ...old,[variant.id]:e.target.value
             }))}/>
           </td>
          </tr>
         )}
        </tbody>
       </table>
      </div>

     </>}

     <button type="button" style={{...button,marginTop:12}}
      onClick={()=>attempt(addCarton)}>
      {mode==='TEMPLATE'?'Add or update saved carton':'Add custom carton'}
     </button>

    </div>

    <div style={box}>
     <h4>Individual pairs</h4>
     <div style={grid}>
      <label>
       Size and color
       <select style={input} value={looseId}
        onChange={e=>setLooseId(e.target.value)}>
        <option value="">Select SKU</option>
        {variants.map(variant=>
         <option key={variant.id} value={variant.id}>
          {variant.sku} - {variant.color} / {variant.size}
         </option>
        )}
       </select>
      </label>
      <label>
       Loose pairs
       <input style={input} type="number" min="1"
        value={looseQty}
        onChange={e=>setLooseQty(e.target.value)}/>
      </label>
      <button type="button" style={button}
       onClick={()=>attempt(addLoose)}>
       Add or update individual pairs
      </button>
     </div>
    </div>

   </>}

  </fieldset>

  {error&&<p role="alert" style={{color:'#b91c1c'}}>
   {error}
  </p>}

  {!!rows.length&&<div style={box}>

   <h4>Order packing summary</h4>

   <p>
    {cartonCount} cartons,
    {' '+cartonPairs+' carton pairs, '}
    {loosePairs} loose pairs.
    {' Total: '+(cartonPairs+loosePairs)+' pairs.'}
   </p>

   {draft.groups.map(group=>
    <div key={group.key} style={box}>
     <strong>{group.name} - {group.packQuantity} cartons</strong>
     <p>{group.members.map(member=>
      member.variant.color+'/'+member.variant.size+
      ' x '+member.quantityPerCarton
     ).join(', ')}</p>
     <button type="button"
      onClick={()=>setDraft(old=>({
       ...old,groups:old.groups.filter(row=>row.key!==group.key)
      }))}>
      Remove cartons
     </button>
    </div>
   )}

   {draft.loose.map(line=>
    <div key={line.variant.id} style={{marginTop:8}}>
     {line.variant.sku} - {line.quantity} individual pairs
     {' '}
     <button type="button"
      onClick={()=>setDraft(old=>({
       ...old,loose:old.loose.filter(
        row=>row.variant.id!==line.variant.id
       )
      }))}>
      Remove
     </button>
    </div>
   )}

   <div className="wf30b-section-heading">
     <div>
      <span className="wf30b-eyebrow">Review</span>
      <h4>Consolidated SKU quantities</h4>
     </div>
     <span className="wf30b-badge">{rows.length} SKUs</span>
    </div>

   <p role="status">{shortages} SKUs short · {gaps} without a matching standard tier · {reviewed.filter(r=>!r.known).length} prices unchecked.
    {' '}Customer prices may override or replace standard tiers.</p>
   <div style={{overflowX:'auto'}}>
    <table style={{width:'100%',textAlign:'left'}}>
     <thead><tr>
      <th>SKU</th><th>Size / color</th>
      <th>Ordered</th><th>Available</th><th>Stock check</th><th>Standard unit price (PKR)</th>
     </tr></thead>
     <tbody>
      {reviewed.map(row=>{
       const {available}=row;
       return <tr key={row.variant.id}>
        <td>{row.variant.sku}</td>
        <td>{row.variant.size} / {row.variant.color}</td>
        <td>{row.quantity}</td>
        <td>{available}</td>
        <td style={{color:row.quantity>available?'#b91c1c':'#15803d'}}>
         {row.quantity>available
          ?'Short '+(row.quantity-available)
          :'Available'}
        </td>
        <td style={{color:row.tier?'inherit':'#92400e'}}>
         {row.tier?row.tier.unitPrice+' at '+row.tier.minimumQty+'+':
          !row.known?'Unchecked':row.minimum?'Minimum '+row.minimum+' units':'No standard tier'}
        </td>
       </tr>;
      })}
     </tbody>
    </table>
   </div>

   <p>
    Availability is indicative until confirmation.
    Customer-specific and quantity-tier prices are calculated by the
    server for the combined SKU order.
   </p>

  </div>}

 </div>;
}

export function WholesalePackingSummary({packing}:{packing:Row}){

 const plan=packing.plan;
 const pricing=packing.pricing;

 if(!plan||!pricing)return null;

 return <div style={box}>
  <h3>Order packing evidence</h3>
  <p>
   {pricing.cartonCount} cartons;
   {' '+pricing.cartonPairs+' carton pairs; '}
   {pricing.loosePairs} individual pairs
  </p>

  {pricing.groups.map((group:Row)=>
   <div key={group.groupId} style={box}>
    <strong>{group.product} - {group.name}</strong>
    <p>
     {group.packQuantity} cartons x {group.pairsPerCarton} pairs
     {' | PKR '+group.unitCostPerCarton+' per carton'}
     {' | PKR '+group.total}
    </p>
    {group.lines.map((line:Row)=>
     <div key={line.variantId}>
      {line.sku} - {line.color} / {line.size}
      {' x '+line.quantityPerCarton+' per carton'}
     </div>
    )}
   </div>
  )}

  {!!pricing.loose.length&&<h4>Loose pairs</h4>}

  {pricing.loose.map((line:Row)=>
   <div key={line.variantId}>
    {line.sku} - {line.quantity} pairs
    {' | PKR '+line.total}
   </div>
  )}

  <p><strong>Total PKR {pricing.total}</strong></p>
 </div>;
}

export function WholesalePackingDispatch({
 packing,values,onChange
}:{
 packing:Row;
 values:Record<string,string>;
 onChange:Dispatch<SetStateAction<Record<string,string>>>;
}){

 return <div style={box}>

  <p>Select complete cartons and separately ordered loose pairs.</p>

  <button type="button" style={button}
   onClick={()=>{
    const next:Record<string,string>={};
    for(const group of packing.plan.groups){
     next['G:'+group.groupId]=String(
      packing.remainingPacks[group.groupId]??0
     );
    }
    for(const line of packing.plan.loose){
     next['L:'+line.variantId]=String(
      packing.remainingLoose[line.variantId]??0
     );
    }
    onChange(next);
   }}>
   Select all remaining
  </button>

  {packing.plan.groups.map((group:Row)=>{

   const field='G:'+group.groupId;
   const remaining=Number(packing.remainingPacks[group.groupId]??0);

   return <div key={field} style={box}>
    <label>
     {group.name} ({group.pairsPerCarton} pairs per carton)
     - remaining {remaining} cartons
     <input style={input} type="number" min="0" max={remaining}
      value={values[field]??'0'}
      onChange={e=>onChange(old=>({
       ...old,[field]:e.target.value
      }))}/>
    </label>
   </div>;
  })}

  {packing.plan.loose.map((line:Row)=>{

   const field='L:'+line.variantId;
   const remaining=Number(packing.remainingLoose[line.variantId]??0);

   return <div key={field} style={box}>
    <label>
     {line.sku} - remaining {remaining} loose pairs
     <input style={input} type="number" min="0" max={remaining}
      value={values[field]??'0'}
      onChange={e=>onChange(old=>({
       ...old,[field]:e.target.value
      }))}/>
    </label>
   </div>;
  })}

 </div>;
}

export function buildPackingDispatch(
 order:Row,
 values:Record<string,string>
){

 const packing=order.salePacking;

 const totals=new Map<string,number>();

 const add=(id:string,n:number)=>{
  totals.set(id,(totals.get(id)??0)+n);
 };

 function selection(key:string,remaining:number){

  const number=Number(values[key]??0);

  if(!Number.isSafeInteger(number)||
     number<0||number>remaining){
   throw new Error('Dispatch exceeds remaining packing quantity');
  }

  return number;
 }

 const groups=packing.plan.groups.flatMap((group:Row)=>{

  const number=selection(
   'G:'+group.groupId,
   packing.remainingPacks[group.groupId]
  );

  if(!number)return [];

  for(const line of group.lines){
   add(line.variantId,line.quantityPerCarton*number);
  }

  return [{
   groupId:group.groupId,
   packQuantity:number
  }];
 });

 const loose=packing.plan.loose.flatMap((line:Row)=>{

  const number=selection(
   'L:'+line.variantId,
   packing.remainingLoose[line.variantId]
  );

  if(!number)return [];

  add(line.variantId,number);

  return [{
   variantId:line.variantId,
   quantity:number
  }];
 });

 const lines=[...totals.entries()].map(([variantId,quantity])=>{

  const line=order.lines.find((row:Row)=>row.variantId===variantId);

  if(!line?.allocation){
   throw new Error('Missing allocated order line');
  }

  const remaining=line.allocation.reservedQty-
   line.allocation.dispatchedQty-line.allocation.releasedQty;

  if(quantity>remaining){
   throw new Error('Dispatch exceeds remaining SKU reservation');
  }

  return {
   orderLineId:line.id,
   quantity:qty(quantity)
  };
 });

 if(!lines.length)throw new Error('Select cartons or loose pairs');

 return {
  lines,
  packingSelection:{groups,loose}
 };
}
