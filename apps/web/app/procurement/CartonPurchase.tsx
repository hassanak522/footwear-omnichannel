'use client';

import React,{useEffect,useState} from 'react';

const panel:React.CSSProperties={
 border:'1px solid #cbd5e1',
 borderRadius:10,
 padding:16,
 margin:'14px 0',
 background:'#fff'
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))',
 gap:12
};

const field:React.CSSProperties={
 width:'100%',
 padding:9,
 border:'1px solid #cbd5e1',
 borderRadius:6,
 boxSizing:'border-box'
};

const button:React.CSSProperties={
 background:'#0f766e',
 color:'#fff',
 border:0,
 borderRadius:6,
 padding:'10px 14px',
 cursor:'pointer'
};

const muted={color:'#64748b',fontSize:13};

type Item={
 variantId:string;
 sku:string;
 size:string;
 color:string;
 product:string;
 quantityPerCarton:number;
};

type Group={
 key:string;
 kind:'TEMPLATE'|'CUSTOM';
 assortmentId?:string;
 productId:string;
 name:string;
 packQuantity:string;
 minimumPacks:number;
 lines:Item[];
};

type Loose={
 variantId:string;
 sku:string;
 size:string;
 color:string;
 product:string;
 quantity:number;
};

type Props={
 busy:boolean;
 supplierId:string;
 contracts:any[];
 onSave:(payload:any)=>Promise<void>;
};

async function api(path:string){
 const response=await fetch(
  '/api/v1/procurement/'+path,{
   credentials:'same-origin',
   cache:'no-store'
  }
 );

 const data=await response.json();

 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||'Procurement request failed'
  );
 }

 return data;
}

function quantity(value:string|number,max=100000){
 const n=Number(value);

 if(!Number.isSafeInteger(n)||n<1||n>max){
  throw new Error('Enter a valid positive whole quantity.');
 }

 return n;
}

function paisa(value:string){
 if(!/^\d{1,10}(\.\d{1,2})?$/.test(value.trim())){
  throw new Error('Enter a valid positive PKR amount.');
 }

 const parts=value.trim().split('.');

 const result=
  Number(parts[0])*100+
  Number((parts[1]??'').padEnd(2,'0'));

 if(!Number.isSafeInteger(result)||result<=0){
  throw new Error('Amount must be positive.');
 }

 return result;
}

function decimal(value:number){
 return (value/100).toFixed(2);
}

function money(value:unknown){
 return Number(value??0).toLocaleString('en-PK',{
  minimumFractionDigits:2,
  maximumFractionDigits:2
 });
}

function errorMessage(e:unknown){
 return e instanceof Error?e.message:String(e);
}

function composition(group:Group){
 return group.lines.reduce(
  (sum,line)=>sum+line.quantityPerCarton,0
 );
}

function Table({
 headers,children
}:{
 headers:string[];
 children:React.ReactNode;
}){
 return <div style={{overflowX:'auto'}}>
  <table style={{
   width:'100%',
   borderCollapse:'collapse',
   fontSize:13
  }}>
   <thead><tr>
    {headers.map(h=>
     <th key={h} style={{
      textAlign:'left',
      padding:9,
      background:'#f1f5f9'
     }}>{h}</th>
    )}
   </tr></thead>
   <tbody>{children}</tbody>
  </table>
 </div>;
}

export function CartonRequisitionBuilder({
 busy,supplierId,contracts,onSave
}:Props){

 const [templates,setTemplates]=useState<any[]>([]);
 const [products,setProducts]=useState<any[]>([]);
 const [search,setSearch]=useState('');
 const [loading,setLoading]=useState(false);

 const [templateId,setTemplateId]=useState('');
 const [templateCount,setTemplateCount]=useState('1');

 const [productId,setProductId]=useState('');
 const [customName,setCustomName]=useState('');
 const [customTarget,setCustomTarget]=useState('12');
 const [customCount,setCustomCount]=useState('1');
 const [customQty,setCustomQty]=
  useState<Record<string,string>>({});

 const [looseId,setLooseId]=useState('');
 const [looseCount,setLooseCount]=useState('1');

 const [groups,setGroups]=useState<Group[]>([]);
 const [loose,setLoose]=useState<Loose[]>([]);
 const [costs,setCosts]=useState<Record<string,string>>({});
 const [commonCost,setCommonCost]=useState('');
 const [cartonEstimates,setCartonEstimates]=
  useState<Record<string,string>>({});
 const [contractId,setContractId]=useState('');

 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 async function discover(query=''){
  setLoading(true);
  setError('');

  try{
   const result=await api(
    'carton-products?q='+encodeURIComponent(query)
   );

   setProducts(result.rows??[]);

   if(result.truncated){
    setNotice(
     'Showing the first 100 articles. Search to find additional products.'
    );
   }
  }catch(e){
   setError(errorMessage(e));
  }finally{
   setLoading(false);
  }
 }

 async function loadTemplates(){
  try{
   const result=await api(
    'execution/purchase-configuration'
   );

   setTemplates(
    (result.assortments??[]).filter((row:any)=>
     row.lines?.length&&
     row.lines.every((line:any)=>line.variant?.active)
    )
   );
  }catch(e){
   setError(errorMessage(e));
  }
 }

 useEffect(()=>{
  void discover();
  void loadTemplates();
 },[]);

 const chosen=products.find(p=>p.id===productId);

 const variants:any[]=chosen?.variants??[];

 const sizes=Array.from(
  new Set(variants.map(v=>String(v.size)))
 ).sort((a,b)=>a.localeCompare(
  b,undefined,{numeric:true}
 ));

 const colors=Array.from(
  new Set(variants.map(v=>String(v.color)))
 ).sort();

 const template=templates.find(p=>p.id===templateId);

 const customTotal=Object.values(customQty)
  .reduce((sum,value)=>sum+(Number(value)||0),0);

 const aggregate=new Map<
  string,
  {variantId:string;sku:string;product:string;
   size:string;color:string;quantity:number}
 >();

 function add(
  item:{
   variantId:string;
   sku:string;
   product:string;
   size:string;
   color:string;
  },
  count:number
 ){
  const previous=aggregate.get(item.variantId);

  aggregate.set(item.variantId,{
   variantId:item.variantId,
   sku:item.sku,
   product:item.product,
   size:item.size,
   color:item.color,
   quantity:(previous?.quantity??0)+count
  });
 }

 for(const group of groups){
  const count=Number(group.packQuantity)||0;

  for(const line of group.lines){
   add(line,line.quantityPerCarton*count);
  }
 }

 for(const line of loose){
  add(line,line.quantity);
 }

 const skuRows=Array.from(aggregate.values());

 function estimatedCarton(group:Group){
  return group.lines.reduce(
   (sum,line)=>sum+
    line.quantityPerCarton*
    Number(costs[line.variantId]??0),0
  );
 }

 const total=skuRows.reduce(
  (sum,line)=>sum+
   line.quantity*Number(costs[line.variantId]??0),0
 );

 function addTemplate(){
  setError('');

  try{
   if(!template){
    throw new Error('Select a saved carton template.');
   }

   const count=quantity(templateCount);

   if(groups.some(g=>
    g.assortmentId===template.id
   )){
    throw new Error(
     'This carton already exists in the plan. Adjust its carton count.'
    );
   }

   if(count<Number(template.minimumPacks)){
    throw new Error('Minimum carton quantity not satisfied.');
   }

   setGroups(current=>[
    ...current,{
     key:crypto.randomUUID(),
     kind:'TEMPLATE',
     assortmentId:template.id,
     productId:template.productId,
     name:template.code+' - '+template.name+
      ' (v'+template.version+')',
     minimumPacks:Number(template.minimumPacks),
     packQuantity:String(count),
     lines:template.lines.map((line:any)=>({
      variantId:line.variantId,
      sku:line.variant.sku,
      size:line.variant.size,
      color:line.variant.color,
      product:template.product.title,
      quantityPerCarton:Number(line.quantity)
     }))
    }
   ]);

   setTemplateId('');
   setTemplateCount('1');
  }catch(e){
   setError(errorMessage(e));
  }
 }

 function addCustom(){
  setError('');

  try{
   if(!chosen||customName.trim().length<2){
    throw new Error('Select an article and name the carton.');
   }

   const target=quantity(customTarget);
   const count=quantity(customCount);

   const lines:Item[]=Object.entries(customQty)
    .filter(([,value])=>value.trim()!==''&&Number(value)!==0)
    .map(([id,value])=>{

     const variant=variants.find(v=>v.id===id);

     if(!variant){
      throw new Error('Custom carton contains an unavailable variant.');
     }

     return {
      variantId:id,
      sku:variant.sku,
      size:variant.size,
      color:variant.color,
      product:chosen.title,
      quantityPerCarton:quantity(value,10000)
     };
    });

   if(
    !lines.length||
    lines.length>100||
    lines.reduce(
     (sum,line)=>sum+line.quantityPerCarton,0
    )!==target
   ){
    throw new Error(
     'Custom composition must match the selected carton capacity.'
    );
   }

   setGroups(current=>[
    ...current,{
     key:crypto.randomUUID(),
     kind:'CUSTOM',
     productId:chosen.id,
     name:customName.trim(),
     minimumPacks:1,
     packQuantity:String(count),
     lines
    }
   ]);

   setCustomName('');
   setCustomQty({});
   setCustomCount('1');

  }catch(e){
   setError(errorMessage(e));
  }
 }

 function addLoose(){
  setError('');

  try{
   const variant=variants.find(v=>v.id===looseId);

   if(!variant||!chosen){
    throw new Error('Select a loose-pair variant.');
   }

   const count=quantity(looseCount);

   setLoose(current=>{
    const old=current.find(
     row=>row.variantId===variant.id
    );

    if(old){
     return current.map(row=>
      row.variantId===variant.id
       ?{...row,quantity:row.quantity+count}
       :row
     );
    }

    return [...current,{
     variantId:variant.id,
     sku:variant.sku,
     product:chosen.title,
     size:variant.size,
     color:variant.color,
     quantity:count
    }];
   });

   setLooseId('');
   setLooseCount('1');

  }catch(e){
   setError(errorMessage(e));
  }
 }

 function applyCommon(){
  setError('');

  try{
   const rate=decimal(paisa(commonCost));

   setCosts(current=>({
    ...current,
    ...Object.fromEntries(
     skuRows.map(line=>[line.variantId,rate])
    )
   }));
  }catch(e){
   setError(errorMessage(e));
  }
 }

 function applyCartonEstimate(group:Group){
  setError('');

  try{
   const amount=paisa(cartonEstimates[group.key]??'');
   const pairs=composition(group);

   if(amount%pairs!==0){
    throw new Error(
     'This carton estimate cannot be divided into a uniform two-decimal pair price. Enter individual SKU estimates instead.'
    );
   }

   const rate=decimal(amount/pairs);

   setCosts(current=>({
    ...current,
    ...Object.fromEntries(
     group.lines.map(line=>[line.variantId,rate])
    )
   }));

   setNotice(
    'Carton estimate applied to matching SKUs throughout the requisition.'
   );

  }catch(e){
   setError(errorMessage(e));
  }
 }

 const eligibleContracts=contracts.filter(c=>
  c.status==='ACTIVE'&&
  (!supplierId||c.supplierId===supplierId)&&
  new Date(c.startsAt).getTime()<=Date.now()&&
  new Date(c.endsAt).getTime()>Date.now()
 );

 function applyContract(){
  setError('');

  try{
   const contract=eligibleContracts.find(
    c=>c.id===contractId
   );

   if(!contract){
    throw new Error('Select an active supplier rate contract.');
   }

   const rates:Record<string,string>={};

   for(const line of skuRows){

    const rate=(contract.lines??[])
     .filter((r:any)=>
      r.variantId===line.variantId&&
      Number(r.minimumQuantity)<=line.quantity
     )
     .sort((a:any,b:any)=>
      Number(b.minimumQuantity)-Number(a.minimumQuantity)
     )[0];

    if(
     !rate||
     Number(rate.orderMultiple)<1||
     line.quantity%Number(rate.orderMultiple)!==0
    ){
     throw new Error(
      'Contract quantity or rate does not cover '+line.sku
     );
    }

    rates[line.variantId]=decimal(
     paisa(String(rate.unitCost))
    );
   }

   setCosts(current=>({...current,...rates}));
   setNotice('Supplier contract rates applied as requisition estimates.');

  }catch(e){
   setError(errorMessage(e));
  }
 }

 async function save(){
  setError('');

  try{
   if(!groups.length||groups.length>100){
    throw new Error('Include between 1 and 100 carton groups.');
   }

   if(!skuRows.length||skuRows.length>500){
    throw new Error('The requisition exceeds 500 distinct SKUs.');
   }

   for(const group of groups){
    const count=quantity(group.packQuantity);

    if(count<group.minimumPacks){
     throw new Error(
      'Minimum cartons not satisfied: '+group.name
     );
    }
   }

   let cents=0;

   const lines=skuRows.map(line=>{

    const count=quantity(line.quantity);
    const rate=paisa(costs[line.variantId]??'');

    cents+=rate*count;

    return {
     variantId:line.variantId,
     quantity:count,
     estimatedUnitCost:decimal(rate)
    };
   });

   if(
    !Number.isSafeInteger(cents)||
    cents>999999999999
   ){
    throw new Error('Estimated requisition total exceeds supported limits.');
   }

   const cartonPlan={
    groups:groups.map(group=>
     group.kind==='TEMPLATE'
      ?{
       kind:'TEMPLATE',
       assortmentId:group.assortmentId,
       packQuantity:quantity(group.packQuantity)
      }
      :{
       kind:'CUSTOM',
       productId:group.productId,
       name:group.name,
       packQuantity:quantity(group.packQuantity),
       lines:group.lines.map(line=>({
        variantId:line.variantId,
        quantityPerCarton:line.quantityPerCarton
       }))
      }
    ),
    loose:loose.map(line=>({
     variantId:line.variantId,
     quantity:quantity(line.quantity)
    }))
   };

   if(!window.confirm(
    'Save the carton requisition for PKR '+decimal(cents)+'?'
   ))return;

   await onSave({lines,cartonPlan});

  }catch(e){
   setError(errorMessage(e));
  }
 }

 return <fieldset className="wf30b-packing"
  disabled={busy||loading}
  style={{border:0,padding:0,margin:0}}>

  {error&&<p role="alert" style={{color:'#b91c1c'}}>
   {error}
  </p>}

  {notice&&<p role="status">{notice}</p>}

  <div className="wf30b-order-summary">
   <div className="wf30b-order-title">
    <span className="wf30b-eyebrow">Procurement</span>
    <strong>Purchase draft</strong>
   </div>

   <div>
    <span>Cartons</span>
    <strong>{groups.reduce(
     (sum,g)=>sum+(Number(g.packQuantity)||0),0
    )}</strong>
   </div>

   <div>
    <span>Loose pairs</span>
    <strong>{loose.reduce(
     (sum,line)=>sum+line.quantity,0
    )}</strong>
   </div>

   <div>
    <span>Unique SKUs</span>
    <strong>{skuRows.length}</strong>
   </div>

   <div>
    <span>Total pairs</span>
    <strong>{skuRows.reduce(
     (sum,row)=>sum+row.quantity,0
    )}</strong>
   </div>

   <div className="wf30b-order-total">
    <span>Estimated value</span>
    <strong>{skuRows.length?'PKR '+money(total):'--'}</strong>
   </div>
  </div>

  <section style={panel}>
   <h3>Predefined cartons</h3>

   <div style={grid}>
    <label>Carton template
     <select style={field} value={templateId}
      onChange={e=>setTemplateId(e.target.value)}>
      <option value="">Select carton</option>

      {templates.map(row=>
       <option key={row.id} value={row.id}>
        {row.code} - {row.product?.title}
        {' / '}
        {row.lines.reduce(
         (sum:number,line:any)=>sum+Number(line.quantity),0
        )} pairs
       </option>
      )}
     </select>
    </label>

    <label>Number of cartons
     <input style={field} type="number" min={1}
      value={templateCount}
      onChange={e=>setTemplateCount(e.target.value)}/>
    </label>
   </div>

   {template&&<p>
    {template.lines.map((line:any)=>
     line.variant.color+' '+line.variant.size+
     ' x '+line.quantity
    ).join(' | ')}
   </p>}

   <button type="button" style={button}
    onClick={addTemplate}>Add carton template</button>

   <button type="button" style={{
    ...button,background:'#475569',marginLeft:8
   }} onClick={()=>void loadTemplates()}>
    Refresh templates
   </button>
  </section>

  <section style={panel}>
   <h3>Custom cartons and individual pairs</h3>

   <div style={grid}>
    <label>Search article
     <input style={field} value={search}
      placeholder="Product, article or SKU"
      onChange={e=>setSearch(e.target.value)}/>
    </label>

    <button type="button" style={button}
     onClick={()=>void discover(search)}>
     Search products
    </button>

    <label>Product / Article
     <select style={field} value={productId}
      onChange={e=>{
       setProductId(e.target.value);
       setCustomQty({});
       setLooseId('');
      }}>
      <option value="">Select product</option>

      {products.map(p=>
       <option key={p.id} value={p.id}>{p.title}</option>
      )}
     </select>
    </label>
   </div>

   {chosen&&<>
    <div style={{...grid,marginTop:12}}>
     <label>Custom carton name
      <input style={field} value={customName}
       onChange={e=>setCustomName(e.target.value)}/>
     </label>

     <label>Pairs per carton
      <input style={field} type="number" min={1}
       value={customTarget}
       onChange={e=>setCustomTarget(e.target.value)}/>
     </label>

     <label>Number of cartons
      <input style={field} type="number" min={1}
       value={customCount}
       onChange={e=>setCustomCount(e.target.value)}/>
     </label>
    </div>

    <div style={{
     display:'flex',gap:8,flexWrap:'wrap',margin:'12px 0'
    }}>
     {[6,12,18,24].map(n=>
      <button type="button" style={button} key={n}
       onClick={()=>setCustomTarget(String(n))}>
       {n} pairs
      </button>
     )}
    </div>

    <Table headers={['Color / Size',...sizes]}>
     {colors.map(color=>
      <tr key={color}>
       <td>{color}</td>
       {sizes.map(size=>{

        const v=variants.find(row=>
         row.size===size&&row.color===color
        );

        return <td key={size}>
         {v?<input type="number"
          aria-label={color+' '+size+' pairs'}
          style={{...field,minWidth:65}}
          min={0} max={10000} step={1}
          value={customQty[v.id]??'0'}
          onChange={e=>setCustomQty(old=>({
           ...old,[v.id]:e.target.value
          }))}/>:<span>-</span>}
        </td>;
       })}
      </tr>
     )}
    </Table>

    <p>
     Composition: <strong>{customTotal} / {customTarget} pairs</strong>
    </p>

    <button type="button" style={button}
     disabled={customTotal!==Number(customTarget)}
     onClick={addCustom}>
     Add custom carton
    </button>

    <h4>Add additional loose pairs</h4>

    <div style={grid}>
     <label>Variant
      <select style={field} value={looseId}
       onChange={e=>setLooseId(e.target.value)}>
       <option value="">Select SKU</option>

       {variants.map(v=>
        <option key={v.id} value={v.id}>
         {v.sku} / {v.color} / {v.size}
        </option>
       )}
      </select>
     </label>

     <label>Loose pairs
      <input style={field} type="number" min={1}
       value={looseCount}
       onChange={e=>setLooseCount(e.target.value)}/>
     </label>
    </div>

    <button type="button" style={button}
     onClick={addLoose}>Add loose pairs</button>
   </>}
  </section>

  <section style={panel}>
   <h3>Purchase composition</h3>

   {groups.map(group=>
    <div style={panel} key={group.key}>

     <strong>{group.name}</strong>

     <p>
      {group.lines.map(line=>
       line.color+' '+line.size+
       ' x '+line.quantityPerCarton
      ).join(' | ')}
     </p>

     <div style={grid}>
      <label>Cartons
       <input style={field} type="number"
        min={group.minimumPacks}
        value={group.packQuantity}
        onChange={e=>setGroups(current=>
         current.map(row=>
          row.key===group.key
           ?{...row,packQuantity:e.target.value}
           :row
         )
        )}/>
      </label>

      <div>
       Pairs per carton
       <h3>{composition(group)}</h3>
      </div>

      <div>
       Estimated carton cost
       <h3>PKR {money(estimatedCarton(group))}</h3>
      </div>
     </div>

     <p>
      Total pairs: {
       composition(group)*Number(group.packQuantity||0)
      }
      {' | Estimated total: PKR '}
      {money(
       estimatedCarton(group)*Number(group.packQuantity||0)
      )}
     </p>

     <div style={grid}>
      <label>Uniform estimate per carton (optional)
       <input type="number" min={0} step="0.01"
        style={field}
        value={cartonEstimates[group.key]??''}
        onChange={e=>setCartonEstimates(old=>({
         ...old,[group.key]:e.target.value
        }))}/>
      </label>

      <button type="button" style={button}
       onClick={()=>applyCartonEstimate(group)}>
       Apply uniform carton estimate
      </button>

      <button type="button" style={{
       ...button,background:'#b91c1c'
      }}
       onClick={()=>setGroups(current=>
        current.filter(row=>row.key!==group.key)
       )}>
       Remove carton
      </button>
     </div>
    </div>
   )}

   {loose.length>0&&<Table headers={[
    'Loose SKU','Size / Color','Pairs','Action'
   ]}>
    {loose.map(line=>
     <tr key={line.variantId}>
      <td>{line.sku}</td>
      <td>{line.size} / {line.color}</td>
      <td>{line.quantity}</td>
      <td>
       <button type="button" style={button}
        onClick={()=>setLoose(current=>
         current.filter(row=>row.variantId!==line.variantId)
        )}>Remove</button>
      </td>
     </tr>
    )}
   </Table>}
  </section>

  {skuRows.length>0&&
   <section style={panel}>
    <div className="wf30b-section-heading">
     <div>
      <span className="wf30b-eyebrow">Review</span>
      <h3>SKU quantities and estimated costs</h3>
     </div>
     <span className="wf30b-badge">{skuRows.length} SKUs</span>
    </div>

    <p style={muted}>
     Overlapping carton contents and loose pairs are combined.
     Each SKU receives one estimated unit cost.
    </p>

    <div style={grid}>
     <label>Common estimate per pair
      <input type="number" min={0} step="0.01"
       style={field} value={commonCost}
       onChange={e=>setCommonCost(e.target.value)}/>
     </label>

     <button type="button" style={button}
      onClick={applyCommon}>
      Apply common rate
     </button>

     <label>Estimate from supplier contract
      <select style={field} value={contractId}
       onChange={e=>setContractId(e.target.value)}>
       <option value="">Select contract</option>
       {eligibleContracts.map(c=>
        <option key={c.id} value={c.id}>
         {c.code} - {c.supplier?.name}
        </option>
       )}
      </select>
     </label>

     <button type="button" style={button}
      onClick={applyContract}>
      Apply contract estimates
     </button>
    </div>

    <Table headers={[
     'SKU','Product','Size','Color','Total pairs',
     'Estimated cost/pair','Estimated amount'
    ]}>
     {skuRows.map(row=>
      <tr key={row.variantId}>
       <td>{row.sku}</td>
       <td>{row.product}</td>
       <td>{row.size}</td>
       <td>{row.color}</td>
       <td>{row.quantity}</td>
       <td>
        <input type="number" min={0} step="0.01"
         style={{...field,minWidth:120}}
         value={costs[row.variantId]??''}
         onChange={e=>setCosts(old=>({
          ...old,[row.variantId]:e.target.value
         }))}/>
       </td>
       <td>{money(
        row.quantity*Number(costs[row.variantId]??0)
       )}</td>
      </tr>
     )}
    </Table>

    <h3>Total pairs: {
     skuRows.reduce((sum,row)=>sum+row.quantity,0)
    }</h3>

    <h3>Estimated requisition: PKR {money(total)}</h3>

    <button type="button" style={button}
     disabled={busy||!groups.length}
     onClick={()=>void save()}>
     Save carton-based requisition
    </button>
   </section>
  }
 </fieldset>;
}

export function CartonPlanSummary({
 plan
}:{plan:any}){

 if(!plan?.groups?.length)return null;

 return <section style={panel}>
  <h3>Carton and loose-pair composition</h3>

  <p>
   {plan.cartonCount??plan.groups.reduce(
    (sum:number,group:any)=>sum+group.packQuantity,0
   )} cartons
   {' / '}
   {plan.cartonPairs??0} carton pairs
   {' / '}
   {plan.loosePairs??0} loose pairs
  </p>

  <Table headers={[
   'Carton','Composition','Cartons','Pairs/carton',
   'Cost/carton','Amount'
  ]}>
   {plan.groups.map((group:any,index:number)=>
    <tr key={group.groupId??index}>
     <td>
      {group.code?group.code+' - ':''}{group.name}
      <div style={muted}>
       {group.product}
       {' / '}{group.kind}
       {group.version?' / v'+group.version:''}
      </div>
     </td>

     <td>
      {group.lines.map((line:any)=>
       <div key={line.variantId}>
        {line.sku} / {line.color} / {line.size}
        {' x '}{line.quantityPerCarton}
       </div>
      )}
     </td>

     <td>{group.packQuantity}</td>
     <td>{group.pairsPerCarton}</td>
     <td>{money(group.unitCostPerCarton)}</td>
     <td>{money(group.total)}</td>
    </tr>
   )}
  </Table>

  {!!plan.loose?.length&&<>
   <h4>Additional loose pairs</h4>

   <Table headers={[
    'SKU','Color','Size','Pairs','Unit cost','Amount'
   ]}>
    {plan.loose.map((line:any)=>
     <tr key={line.variantId}>
      <td>{line.sku}</td>
      <td>{line.color}</td>
      <td>{line.size}</td>
      <td>{line.quantity}</td>
      <td>{money(line.unitCost)}</td>
      <td>{money(line.total)}</td>
     </tr>
    )}
   </Table>
  </>}

  <p><strong>
   Carton and loose merchandise subtotal:
   {' PKR '}{money(plan.total)}
  </strong></p>
 </section>;
}

function escapeHtml(value:unknown){
 return String(value??'')
  .replace(/&/g,'&amp;')
  .replace(/</g,'&lt;')
  .replace(/>/g,'&gt;')
  .replace(/"/g,'&quot;')
  .replace(/'/g,'&#39;');
}

export function CartonOrderDocument({
 order
}:{order:any}){

 const execution=order?.procurementExecution;

 const plan=execution?.commercialSnapshot?.cartonComposition;

 if(!plan?.groups?.length)return null;

 function print(){
  if(!['ISSUED','PARTIALLY_RECEIVED','RECEIVED','CLOSED']
     .includes(execution.status)){
   return;
  }

  const popup=window.open(
   '','_blank','width=1050,height=800'
  );

  if(!popup){
   window.alert('Allow popups to print the purchase order.');
   return;
  }

  const row=(values:unknown[])=>
   '<tr>'+values.map(value=>
    '<td>'+escapeHtml(value)+'</td>'
   ).join('')+'</tr>';

  const cartonRows=plan.groups.map((group:any)=>
   row([
    (group.code??'CUSTOM')+' - '+group.name,
    group.product,
    group.version??'-',
    group.lines.map((line:any)=>
     line.sku+' / '+line.color+' / '+line.size+
     ' x '+line.quantityPerCarton
    ).join('; '),
    group.packQuantity,
    group.pairsPerCarton,
    money(group.unitCostPerCarton),
    money(group.total)
   ])
  ).join('');

  const looseRows=(plan.loose??[]).map((line:any)=>
   row([
    line.sku,line.color,line.size,line.quantity,
    money(line.unitCost),money(line.total)
   ])
  ).join('');

  const skuRows=(order.lines??[]).map((line:any)=>
   row([
    line.procurementTerms?.skuSnapshot??line.variantId,
    line.procurementTerms?.productSnapshot,
    line.procurementTerms?.sizeSnapshot,
    line.procurementTerms?.colorSnapshot,
    line.orderedQty,
    money(line.unitCost),
    money(Number(line.unitCost)*Number(line.orderedQty))
   ])
  ).join('');

  const destination=
   order.procurementRequisition?.destinationLocation;

  const html=
   '<!doctype html><html><head><title>Purchase Order '+
   escapeHtml(order.reference)+'</title>'+
   '<style>body{font:13px Arial;color:#172b3a;margin:28px}'+
   'h1{font-size:25px}h2{font-size:17px;margin-top:24px}'+
   'table{width:100%;border-collapse:collapse;margin-top:12px}'+
   'th,td{border:1px solid #aaa;padding:7px;text-align:left}'+
   'th{background:#eee}tr{break-inside:avoid}'+
   '@media print{body{margin:12mm}}</style></head><body>'+
   '<h1>Walkify - Purchase Order</h1>'+
   '<p>Reference: '+escapeHtml(order.reference)+'</p>'+
   '<p>Supplier: '+escapeHtml(order.supplier?.name)+'</p>'+
   '<p>Destination: '+escapeHtml(
    destination
     ?destination.code+' - '+destination.name
     :order.warehouseId
   )+'</p>'+
   '<p>Issued: '+escapeHtml(execution.issuedAt)+'</p>'+
   '<p>Contract: '+escapeHtml(
    execution.commercialSnapshot?.contractCode
   )+'</p>'+
   '<h2>Carton packing instructions</h2>'+
   '<table><tr><th>Carton</th><th>Product</th>'+
   '<th>Version</th><th>Composition</th><th>Cartons</th>'+
   '<th>Pairs/carton</th><th>PKR/carton</th><th>Amount</th></tr>'+
   cartonRows+'</table>'+
   (looseRows
    ?'<h2>Additional loose pairs</h2><table><tr>'+
     '<th>SKU</th><th>Color</th><th>Size</th>'+
     '<th>Pairs</th><th>Rate</th><th>Amount</th></tr>'+
     looseRows+'</table>'
    :'')+
   '<h2>Consolidated purchase quantities</h2>'+
   '<table><tr><th>SKU</th><th>Product</th><th>Size</th>'+
   '<th>Color</th><th>Quantity</th><th>Rate</th>'+
   '<th>Amount</th></tr>'+skuRows+'</table>'+
   '<h2>Merchandise total: PKR '+
   escapeHtml(money(execution.merchandiseTotal))+'</h2>'+
   '<p>Payment days: '+escapeHtml(execution.paymentDays)+'</p>'+
   '<p>Promised delivery: '+
   escapeHtml(execution.promisedDeliveryAt)+'</p>'+
   '</body></html>';

  popup.document.open();
  popup.document.write(html);
  popup.document.close();
  popup.focus();
  popup.print();
 }

 return <>
  <CartonPlanSummary plan={plan}/>

  {['ISSUED','PARTIALLY_RECEIVED','RECEIVED','CLOSED']
   .includes(execution.status)&&
   <button type="button" style={button} onClick={print}>
    Print issued carton purchase order
   </button>
  }
 </>;
}

export function CartonReceiptFill({
 order,receipts,disabled,onFill
}:{
 order:any;
 receipts:any[];
 disabled:boolean;
 onFill:(quantities:Record<string,string>)=>void;
}){

 const plan=
  order?.procurementExecution?.commercialSnapshot?.cartonComposition;

 const [counts,setCounts]=useState<Record<string,string>>({});
 const [error,setError]=useState('');

 if(!plan?.groups?.length)return null;

 function fill(){

  setError('');

  try{
   const totals=new Map<string,number>();

   for(const group of plan.groups){

    const n=Number(counts[group.groupId]??'0');

    if(
     !Number.isSafeInteger(n)||
     n<0||
     n>group.packQuantity
    ){
     throw new Error('Invalid physically received carton count.');
    }

    if(!n)continue;

    for(const line of group.lines){

     totals.set(
      line.variantId,
      (totals.get(line.variantId)??0)+
       n*line.quantityPerCarton
     );
    }
   }

   if(!totals.size){
    throw new Error('Enter at least one physically received carton.');
   }

   const output:Record<string,string>={};

   for(const [variantId,count] of totals){

    const line=order.lines.find(
     (row:any)=>row.variantId===variantId
    );

    if(!line){
     throw new Error('Carton variant is missing from the purchase order.');
    }

    const pending=receipts
     .filter(r=>[
      'DRAFT','QC_PENDING','QC_COMPLETE'
     ].includes(r.status))
     .flatMap(r=>r.lines??[])
     .filter(r=>r.orderLineId===line.id)
     .reduce((sum,r)=>sum+Number(r.deliveredQty),0);

    const remaining=
     Number(line.orderedQty)-
     Number(line.receivedQty)-pending;

    if(
     !Number.isSafeInteger(count)||
     count>remaining
    ){
     throw new Error(
      'Carton quantity exceeds remaining units for '+
      (line.procurementTerms?.skuSnapshot??variantId)
     );
    }

    output[line.id]=String(count);
   }

   if(window.confirm(
    'Replace the current receipt quantity draft with the selected carton contents?'
   )){
    onFill(output);
    setCounts({});
   }

  }catch(e){
   setError(errorMessage(e));
  }
 }

 return <section style={panel}>
  <h4>Fill receipt from physically received cartons</h4>

  <p style={muted}>
   Count only cartons physically unpacked and checked against the recorded composition. This fills delivered SKU quantities, not accepted stock. Enter loose pairs and incomplete cartons separately; quality inspection and posting remain required.
  </p>

  {error&&<p role="alert" style={{color:'#b91c1c'}}>
   {error}
  </p>}

  <div style={grid}>
   {plan.groups.map((group:any)=>
    <label key={group.groupId}>
     {group.name} - {group.pairsPerCarton} pairs/carton
     <span style={{display:'block',fontSize:12,color:'#64748b'}}>{group.lines.map((line:any)=>[line.sku,line.size,line.color].filter(Boolean).join(' / ')+' × '+line.quantityPerCarton).join(' · ')}</span>
     <input type="number" min={0}
      max={group.packQuantity}
      style={field}
      disabled={disabled}
      value={counts[group.groupId]??'0'}
      onChange={e=>setCounts(old=>({
       ...old,[group.groupId]:e.target.value
      }))}/>
    </label>
   )}
  </div>

  <button type="button" style={button}
   disabled={disabled}
   onClick={fill}>
   Fill receiving SKU quantities
  </button>
 </section>;
}
