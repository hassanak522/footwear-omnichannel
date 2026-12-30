'use client';

import {
 useEffect,
 useState
} from 'react';

import {
 generateInternalBarcode
} from './BarcodeLabelPrinter';

export type BulkMode='variants'|'pricing'|'cartons';

type Variant={
 id:string;
 sku:string;
 barcode:string;
 size:string;
 color:string;
 price:string|number;
 cost:string|number|null;
 active:boolean;
};

type Product={
 article?:{articleNumber:string|null}|null;
 brand?:{name:string}|null;
 id:string;
 title:string;
 slug:string;
 active:boolean;
 variants:Variant[];
};

type Props={
 savedSizes?:string[];
 savedColors?:string[];
 products:Product[];
 initialProductId:string;
 initialMode:BulkMode;
 entryOnly?:boolean;
 busy:boolean;
 onBusy:(value:boolean)=>void;
 onClose:()=>void;
 onChanged:(createdIds:string[])=>Promise<void>;
};

type EditorProps={
 savedSizes?:string[];
 savedColors?:string[];
 product:Product;
 products:Product[];
 busy:boolean;
 onBusy:(value:boolean)=>void;
 onChanged:(createdIds:string[])=>Promise<void>;
};

type Row={
 selected:boolean;
 size:string;
 color:string;
 sku:string;
 barcode:string;
 price:string;
 cost:string;
};

type Profile={
 name:string;
 sizes:string;
 colors:string;
};

type Pack={
 id:string;
 productId:string;
 code:string;
 name:string;
 version:number;
 policy:string;
 minimumPacks:number;
 unitsPerPack?:number;
 lines:Array<{
  variantId:string;
  quantity:number;
 }>;
};

const grid={
 display:'grid',
 gridTemplateColumns:'repeat(auto-fit,minmax(210px,1fr))',
 gap:12
};

const tableWrap={
 overflowX:'auto' as const,
 maxWidth:'100%'
};

const compact={
 minWidth:76,
 width:'100%',
 boxSizing:'border-box' as const
};

const policies=[
 'FULL_CARTON',
 'FULL_ASSORTMENT',
 'MINIMUM_BULK',
 'INDIVIDUAL_UNIT',
 'CUSTOM_APPROVAL'
];

const sizeProfiles=[
 {
  name:'EU 35-41',
  sizes:'35, 36, 37, 38, 39, 40, 41'
 },
 {
  name:'EU 39-45',
  sizes:'39, 40, 41, 42, 43, 44, 45'
 },
 {
  name:'EU 25-35',
  sizes:'25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35'
 }
];

const profileStorage='walkify.r16.variant.profiles';

function message(error:unknown){
 return error instanceof Error
  ?error.message:String(error);
}

function canonical(value:string){
 return value.trim().toLowerCase();
}

function pair(size:string,color:string){
 return JSON.stringify([
  canonical(size),canonical(color)
 ]);
}

function exactPair(size:string,color:string){
 return JSON.stringify([size,color]);
}

function token(value:string){
 return value
  .trim()
  .toUpperCase()
  .replace(/[^A-Z0-9]+/g,'-')
  .replace(/^-+|-+$/g,'');
}

function values(raw:string){
 const result:string[]=[];
 const used=new Set<string>();

 for(const item of raw.split(/[\n,;]+/)){
  const value=item.trim();

  if(value&&!used.has(canonical(value))){
   if(value.length>64){
    throw new Error('Size or color exceeds 64 characters.');
   }

   used.add(canonical(value));
   result.push(value);
  }
 }

 return result;
}

function money(value:string,label:string){
 const trimmed=value.trim();

 if(!/^\d+(?:\.\d{1,2})?$/.test(trimmed)){
  throw new Error(
   label+' must be a non-negative amount with at most two decimals.'
  );
 }

 const result=Number(trimmed);

 if(
  !Number.isFinite(result)||
  result<0||
  result>9999999999.99
 ){
  throw new Error(label+' is outside the supported range.');
 }

 return result;
}

async function api(
 path:string,
 method='GET',
 body?:unknown
){
 const response=await fetch('/api/v1'+path,{
  method,
  credentials:'same-origin',
  cache:'no-store',
  headers:{'Content-Type':'application/json'},
  ...(body===undefined?{}:{
   body:JSON.stringify(body)
  })
 });

 const data=await response.json().catch(()=>({}));

 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||('HTTP '+response.status)
  );
 }

 return data;
}

function Feedback({
 error,notice
}:{error:string;notice:string}){
 return <>
  {error&&<p role="alert" className="error">{error}</p>}
  {notice&&<p role="status">{notice}</p>}
 </>;
}

function VariantCreator({
 product,products,busy,onBusy,onChanged,savedSizes=[],savedColors=[]
}:EditorProps){

 const [sizes,setSizes]=useState('');
 const [colors,setColors]=useState('');
 const [prefix,setPrefix]=useState(
  token(product.slug).slice(0,35)
 );
 const [price,setPrice]=useState('');
 const [cost,setCost]=useState('');
 const [rows,setRows]=useState<Row[]>([]);
 const [profiles,setProfiles]=useState<Profile[]>([]);
 const [profileName,setProfileName]=useState('');
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 useEffect(()=>{
  try{
   const stored=JSON.parse(
    localStorage.getItem(profileStorage)||'[]'
   );

   if(Array.isArray(stored)){
    setProfiles(stored.filter(item=>
     item&&
     typeof item.name==='string'&&
     typeof item.sizes==='string'&&
     typeof item.colors==='string'
    ).slice(0,20));
   }
  }catch{
   setProfiles([]);
  }
 },[]);

 function saveProfile(){
  try{
   const name=profileName.trim();

   if(!name||name.length>60){
    throw new Error('Enter a profile name of up to 60 characters.');
   }

   if(!values(sizes).length||!values(colors).length){
    throw new Error('Enter sizes and colors first.');
   }

   const next=[
    ...profiles.filter(item=>
     canonical(item.name)!==canonical(name)
    ),
    {name,sizes,colors}
   ].slice(-20);

   localStorage.setItem(
    profileStorage,JSON.stringify(next)
   );

   setProfiles(next);
   setProfileName('');
   setError('');
   setNotice('Size and color profile saved in this browser.');
  }catch(e){
   setError(message(e));
  }
 }

 function generate(){
  setError('');
  setNotice('');

  try{
   const allSizes=values(sizes);
   const allColors=values(colors);

   if(!allSizes.length||!allColors.length){
    throw new Error('Enter at least one size and one color.');
   }

   if(allSizes.length*allColors.length>100){
    throw new Error(
     'Create a maximum of 100 combinations per batch.'
    );
   }

   const base=token(prefix);

   if(!base||base.length>40){
    throw new Error(
     'Enter an SKU prefix of 1-40 letters, numbers or hyphens.'
    );
   }

   money(price,'Selling price');

   if(cost.trim()!==''){
    money(cost,'Purchase cost');
   }

   const usedSkus=new Set(
    products.flatMap(item=>item.variants)
     .map(v=>canonical(v.sku))
   );

   const barcodes=products
    .flatMap(item=>item.variants)
    .map(v=>v.barcode);

   const existing=new Set(
    product.variants.map(v=>pair(v.size,v.color))
   );

   const next:Row[]=[];
   let skipped=0;

   for(const color of allColors){
    for(const size of allSizes){

     if(existing.has(pair(size,color))){
      skipped++;
      continue;
     }

     const colorCode=token(color).slice(0,22)||'COLOR';
     const sizeCode=token(size).slice(0,18)||'SIZE';

     const original=[
      base,colorCode,sizeCode
     ].join('-');

     let sku=original;
     let suffix=2;

     while(usedSkus.has(canonical(sku))){
      sku=original+'-'+suffix++;
     }

     usedSkus.add(canonical(sku));

     const barcode=generateInternalBarcode(barcodes);
     barcodes.push(barcode);

     next.push({
      selected:true,
      size,color,sku,barcode,price,cost
     });
    }
   }

   setRows(next);

   setNotice(
    next.length+' new combinations prepared. '+
    skipped+' existing combinations skipped.'
   );

  }catch(e){
   setError(message(e));
  }
 }

 function update(
  index:number,
  patch:Partial<Row>
 ){
  setRows(current=>current.map((row,i)=>
   i===index?{...row,...patch}:row
  ));
 }

 function applyPrices(){
  try{
   money(price,'Selling price');

   if(cost.trim()!==''){
    money(cost,'Purchase cost');
   }

   setRows(current=>current.map(row=>({
    ...row,price,cost
   })));

   setError('');
   setNotice('Common prices applied to preview rows.');
  }catch(e){
   setError(message(e));
  }
 }

 const selected=rows.filter(row=>row.selected);

 async function create(){
  if(busy)return;

  setError('');
  setNotice('');

  try{
   if(!selected.length){
    throw new Error('Select variants to create.');
   }

   const payload=selected.map(row=>{
    if(!row.sku.trim()||!row.barcode.trim()){
     throw new Error('Every selected row needs an SKU and barcode.');
    }

    return {
     sku:row.sku.trim(),
     barcode:row.barcode,
     size:row.size,
     color:row.color,
     price:money(row.price,'Price for '+row.sku),
     ...(row.cost.trim()===''?{}:{
      cost:money(row.cost,'Cost for '+row.sku)
     })
    };
   });

   if(
    new Set(payload.map(row=>canonical(row.sku))).size
       !==payload.length||
    new Set(payload.map(row=>canonical(row.barcode))).size
       !==payload.length
   ){
    throw new Error('Preview contains duplicate identifiers.');
   }

   if(!window.confirm(
    'Create '+payload.length+
    ' variants for '+product.title+' in one transaction?'
   ))return;

   onBusy(true);

   const result=await api(
    '/catalog/variants/bulk','POST',{
     productId:product.id,
     variants:payload
    }
   );

   if(
    !Array.isArray(result.variants)||
    result.count!==payload.length||
    result.variants.length!==payload.length
   ){
    throw new Error(
     'Unexpected response. Refresh the catalog before retrying.'
    );
   }

   setRows([]);

   setNotice(
    result.count+
    ' variants created. New variants are selected for barcode printing.'
   );

   try{
    await onChanged(
     result.variants.map((row:Variant)=>row.id)
    );
   }catch{
    setError(
     'Variants were saved. Refresh the catalog before printing labels.'
    );
   }

  }catch(e){
   setError(message(e));
  }finally{
   onBusy(false);
  }
 }

 return <div className="stack">
  <Feedback error={error} notice={notice}/>

  <fieldset disabled={busy}
   style={{border:0,padding:0,margin:0}}>
   <div className="stack">

    <div style={grid}>
     <label>Size range
      <select defaultValue=""
       onChange={e=>{
        const profile=sizeProfiles.find(
         item=>item.name===e.target.value
        );
        if(profile)setSizes(profile.sizes);
       }}>
       <option value="">Custom size range</option>
       {sizeProfiles.map(profile=>
        <option key={profile.name} value={profile.name}>
         {profile.name}
        </option>
       )}
      </select>
     </label>

     {profiles.length>0&&<label>Saved profiles
      <select defaultValue=""
       onChange={e=>{
        const profile=profiles.find(
         item=>item.name===e.target.value
        );
        if(profile){
         setSizes(profile.sizes);
         setColors(profile.colors);
        }
       }}>
       <option value="">Select saved profile</option>
       {profiles.map(profile=>
        <option key={profile.name} value={profile.name}>
         {profile.name}
        </option>
       )}
      </select>
     </label>}

     <label>SKU prefix
      <input value={prefix} maxLength={40}
       onChange={e=>setPrefix(e.target.value)}/>
     </label>
    </div>

    <div style={grid}>
     <label>Sizes
      {savedSizes.length>0&&<select aria-label="Append a shared size" value="" onChange={e=>setSizes(sizes+(sizes.trim()?', ':'')+e.target.value)}>
       <option value="" disabled>Add a saved size</option>
       {savedSizes.map(x=><option key={x}>{x}</option>)}
      </select>}
      <textarea
       placeholder="40, 41, 42, 43, 44"
       rows={3}
       value={sizes}
       onChange={e=>setSizes(e.target.value)}/>
     </label>

     <label>Colors
      {savedColors.length>0&&<select aria-label="Append a shared color" value="" onChange={e=>setColors(colors+(colors.trim()?', ':'')+e.target.value)}>
       <option value="" disabled>Add a saved color</option>
       {savedColors.map(x=><option key={x}>{x}</option>)}
      </select>}
      <textarea
       placeholder="Black, Brown, Tan"
       rows={3}
       value={colors}
       onChange={e=>setColors(e.target.value)}/>
     </label>
    </div>

    <div className="row">
     <input
      aria-label="Size and color profile name"
      placeholder="Save selections as a profile"
      value={profileName}
      onChange={e=>setProfileName(e.target.value)}/>
     <button type="button" className="secondary"
      onClick={saveProfile}>
      Save profile locally
     </button>
    </div>

    <div style={grid}>
     <label>Common selling price (PKR)
      <input type="number" min={0} step="0.01"
       value={price}
       onChange={e=>setPrice(e.target.value)}/>
     </label>

     <label>Common catalog cost (PKR, optional)
      <input type="number" min={0} step="0.01"
       value={cost}
       onChange={e=>setCost(e.target.value)}/>
     </label>
    </div>

    <div className="row">
     <button type="button" onClick={generate}>
      Generate variant combinations
     </button>

     {rows.length>0&&
      <button type="button" className="secondary"
       onClick={applyPrices}>
       Apply common prices to preview
      </button>
     }
    </div>

    {rows.length>0&&<>
     <div className="row">
      <strong>
       {selected.length} of {rows.length} variants selected
      </strong>

      <button type="button" className="secondary"
       onClick={()=>setRows(current=>current.map(row=>({
        ...row,selected:true
       })))}>
       Select all
      </button>

      <button type="button" className="secondary"
       onClick={()=>setRows(current=>current.map(row=>({
        ...row,selected:false
       })))}>
       Clear selection
      </button>
     </div>

     <div style={tableWrap}>
      <table>
       <thead><tr>
        <th>Include</th>
        <th>Size</th>
        <th>Color</th>
        <th>SKU</th>
        <th>Barcode</th>
        <th>Price</th>
        <th>Cost</th>
       </tr></thead>

       <tbody>
        {rows.map((row,index)=>
         <tr key={index}>
          <td>
           <input type="checkbox"
            aria-label={'Include '+row.size+' '+row.color}
            checked={row.selected}
            onChange={e=>update(index,{
             selected:e.target.checked
            })}/>
          </td>

          <td>{row.size}</td>
          <td>{row.color}</td>

          {(['sku','barcode','price','cost'] as const)
           .map(field=>
            <td key={field}>
             <input
              aria-label={field+' '+row.size+' '+row.color}
              style={{
               ...compact,
               minWidth:
                field==='sku'||field==='barcode'?160:95
              }}
              type={
               field==='price'||field==='cost'
                ?'number':'text'
              }
              min={
               field==='price'||field==='cost'
                ?0:undefined
              }
              step={
               field==='price'||field==='cost'
                ?'0.01':undefined
              }
              value={row[field]}
              onChange={e=>update(index,{
               [field]:e.target.value
              })}/>
            </td>
           )}
         </tr>
        )}
       </tbody>
      </table>
     </div>

     <button type="button"
      disabled={!selected.length||busy}
      onClick={()=>void create()}>
      Create {selected.length} selected variants
     </button>
    </>}
   </div>
  </fieldset>
 </div>;
}

function BulkPricing({
 product,busy,onBusy,onChanged
}:EditorProps){

 const [selected,setSelected]=useState<string[]>([]);
 const [price,setPrice]=useState('');
 const [cost,setCost]=useState('');
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 async function save(){
  if(busy)return;

  setError('');
  setNotice('');

  try{
   if(!selected.length||selected.length>100){
    throw new Error('Select between 1 and 100 variants.');
   }

   if(price.trim()===''&&cost.trim()===''){
    throw new Error('Enter a new price or catalog cost.');
   }

   const payload={
    productId:product.id,
    variantIds:selected,
    ...(price.trim()===''?{}:{
     price:money(price,'Selling price')
    }),
    ...(cost.trim()===''?{}:{
     cost:money(cost,'Catalog cost')
    })
   };

   if(!window.confirm(
    'Update catalog pricing for '+selected.length+' variants?'
   ))return;

   onBusy(true);

   const result=await api(
    '/catalog/variants/bulk-pricing',
    'PATCH',
    payload
   );

   setNotice(result.count+' catalog variants updated.');
   setSelected([]);
   setPrice('');
   setCost('');

   try{
    await onChanged([]);
   }catch{
    setError('Pricing saved. Refresh the catalog.');
   }

  }catch(e){
   setError(message(e));
  }finally{
   onBusy(false);
  }
 }

 return <div className="stack">

  <Feedback error={error} notice={notice}/>

  <p className="muted">
   Blank amounts remain unchanged. Catalog cost updates do not
   revise historical purchase or inventory valuation records.
  </p>

  <div style={grid}>
   <label>New selling price
    <input type="number" min={0} step="0.01"
     disabled={busy}
     value={price}
     onChange={e=>setPrice(e.target.value)}/>
   </label>

   <label>New catalog cost
    <input type="number" min={0} step="0.01"
     disabled={busy}
     value={cost}
     onChange={e=>setCost(e.target.value)}/>
   </label>
  </div>

  <div className="row">
   <button type="button" className="secondary"
    disabled={busy||product.variants.length>100}
    onClick={()=>setSelected(
     product.variants.map(v=>v.id)
    )}>
    Select all variants
   </button>

   <button type="button" className="secondary"
    disabled={busy}
    onClick={()=>setSelected([])}>
    Clear selection
   </button>

   <span>{selected.length} selected</span>
  </div>

  <div style={tableWrap}>
   <table>
    <thead><tr>
     <th>Select</th>
     <th>SKU</th>
     <th>Size</th>
     <th>Color</th>
     <th>Price</th>
     <th>Cost</th>
    </tr></thead>

    <tbody>
     {product.variants.map(v=>
      <tr key={v.id}>
       <td><input type="checkbox"
        aria-label={'Select '+v.sku}
        disabled={busy}
        checked={selected.includes(v.id)}
        onChange={e=>{
         const checked=e.target.checked;

         setSelected(current=>
          checked
           ?Array.from(new Set([...current,v.id]))
           :current.filter(id=>id!==v.id)
         );
        }}/></td>

       <td>{v.sku}</td>
       <td>{v.size}</td>
       <td>{v.color}</td>
       <td>{String(v.price)}</td>
       <td>{v.cost==null?'-':String(v.cost)}</td>
      </tr>
     )}
    </tbody>
   </table>
  </div>

  <button type="button"
   disabled={busy||!selected.length||selected.length>100}
   onClick={()=>void save()}>
   Update selected variant pricing
  </button>

 </div>;
}

function CartonBuilder({
 product,busy,onBusy
}:EditorProps){

 const [packs,setPacks]=useState<Pack[]>([]);
 const [canWrite,setCanWrite]=useState(false);
 const [loading,setLoading]=useState(true);

 const [code,setCode]=useState('');
 const [name,setName]=useState('');
 const [version,setVersion]=useState(0);
 const [target,setTarget]=useState('12');
 const [minimum,setMinimum]=useState('1');
 const [policy,setPolicy]=useState('FULL_CARTON');

 const [qty,setQty]=useState<Record<string,string>>({});
 const [fillQuantity,setFillQuantity]=useState('1');

 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 const active=product.variants.filter(v=>v.active);

 const sizes=Array.from(
  new Set(active.map(v=>v.size))
 ).sort((a,b)=>a.localeCompare(
  b,undefined,{numeric:true}
 ));

 const colors=Array.from(
  new Set(active.map(v=>v.color))
 ).sort((a,b)=>a.localeCompare(b));

 const matrix=new Map(
  active.map(v=>[exactPair(v.size,v.color),v])
 );

 const activeIds=new Set(
  active.map(v=>v.id)
 );

 const missingIds=Object.keys(qty).filter(id=>
  !activeIds.has(id)&&Number(qty[id])>0
 );

 function validQuantity(value:string){
  if(value.trim()==='')return 0;

  const result=Number(value);

  if(
   !Number.isSafeInteger(result)||
   result<0||
   result>10000
  ){
   throw new Error(
    'Carton quantities must be whole numbers from 0 to 10,000.'
   );
  }

  return result;
 }

 const totals=Object.entries(qty).reduce(
  (sum,[,value])=>{
   const n=Number(value);

   return sum+(
    Number.isSafeInteger(n)&&n>=0?n:0
   );
  },0
 );

 async function load(){
  setLoading(true);
  setCanWrite(false);
  setError('');

  try{
   const sessionResponse=await fetch(
    '/api/admin-session/status',{
     credentials:'same-origin',
     cache:'no-store'
    }
   );

   const session=await sessionResponse.json();

   if(
    !sessionResponse.ok||
    !session.sessionPresent||
    !Array.isArray(session.roles)
   ){
    throw new Error('Active session verification required.');
   }

   const result=await api(
    '/enterprise-configuration/assortments?productId='+
    encodeURIComponent(product.id)
   );

   if(!Array.isArray(result)){
    throw new Error('Invalid carton register response.');
   }

   setPacks(result);

   setCanWrite(
    session.roles.includes('SUPER_ADMIN')
   );

  }catch(e){
   setError(message(e));
  }finally{
   setLoading(false);
  }
 }

 useEffect(()=>{
  void load();
 },[product.id]);

 function reset(){
  setCode('');
  setName('');
  setVersion(0);
  setTarget('12');
  setMinimum('1');
  setPolicy('FULL_CARTON');
  setQty({});
  setError('');
  setNotice('');
 }

 function applyPack(
  pack:Pack,
  copy=false
 ){
  setCode(copy?'':pack.code);
  setName(copy?pack.name+' copy':pack.name);
  setVersion(copy?0:pack.version);

  setTarget(String(
   pack.lines.reduce(
    (sum,line)=>sum+line.quantity,0
   )
  ));

  setMinimum(String(pack.minimumPacks));
  setPolicy(pack.policy);

  setQty(Object.fromEntries(
   pack.lines.map(line=>[
    line.variantId,String(line.quantity)
   ])
  ));

  setError('');
  setNotice(
   copy
    ?'Composition copied. Enter a new carton code.'
    :'Loaded carton version '+pack.version+'.'
  );
 }

 function fillColor(color:string){
  setError('');

  try{
   const amount=validQuantity(fillQuantity);

   setQty(current=>{
    const next={...current};

    for(const v of active){
     if(v.color===color){
      next[v.id]=String(amount);
     }
    }

    return next;
   });

  }catch(e){
   setError(message(e));
  }
 }

 async function save(){
  if(busy||!canWrite)return;

  setError('');
  setNotice('');

  try{
   const cleanCode=code.trim().toUpperCase();
   const cleanName=name.trim();

   if(!/^[A-Z0-9][A-Z0-9_-]{0,79}$/.test(cleanCode)){
    throw new Error('Enter a valid carton code.');
   }

   if(cleanName.length<2||cleanName.length>160){
    throw new Error('Enter a carton name of 2-160 characters.');
   }

   const expected=Number(target);
   const minimumPacks=Number(minimum);

   if(
    !Number.isSafeInteger(expected)||
    expected<1||expected>100000
   ){
    throw new Error('Enter a valid carton pair count.');
   }

   if(
    !Number.isSafeInteger(minimumPacks)||
    minimumPacks<1||minimumPacks>10000
   ){
    throw new Error('Enter a valid minimum number of cartons.');
   }

   if(missingIds.length){
    throw new Error(
     'Remove inactive or unavailable variant quantities first.'
    );
   }

   const lines=Object.entries(qty)
    .map(([variantId,value])=>({
     variantId,
     quantity:validQuantity(value)
    }))
    .filter(line=>line.quantity>0);

   const total=lines.reduce(
    (sum,line)=>sum+line.quantity,0
   );

   if(!lines.length||lines.length>100){
    throw new Error(
     'Include between 1 and 100 active variants.'
    );
   }

   if(total!==expected){
    throw new Error(
     'Carton contains '+total+
     ' pairs. Expected '+expected+'.'
    );
   }

   if(!lines.every(line=>activeIds.has(line.variantId))){
    throw new Error(
     'Every carton variant must belong to the active product.'
    );
   }

   if(!window.confirm(
    version>0
     ?'Create a new version of '+cleanCode+
      '? Historical versions will be preserved.'
     :'Create carton '+cleanCode+
      ' containing '+total+' pairs?'
   ))return;

   onBusy(true);

   const result=await api(
    '/enterprise-configuration/assortments',
    'POST',{
     productId:product.id,
     code:cleanCode,
     name:cleanName,
     policy,
     minimumPacks,
     expectedVersion:version,
     lines
    }
   );

   applyPack(result);

   await load();

   setNotice(
    'Carton '+result.code+
    ' version '+result.version+
    ' saved with '+total+' pairs.'
   );

  }catch(e){
   setError(message(e));
  }finally{
   onBusy(false);
  }
 }

 return <div className="stack">

  <Feedback error={error} notice={notice}/>

  <div className="row">
   <h3>Saved carton templates</h3>

   <button type="button" className="secondary"
    disabled={busy||loading}
    onClick={()=>void load()}>
    Refresh carton register
   </button>

   {canWrite&&<button type="button"
    className="secondary"
    disabled={busy}
    onClick={reset}>
    New carton
   </button>}
  </div>

  {loading&&<p>Loading carton configuration...</p>}

  {!loading&&!packs.length&&
   <p className="muted">
    No available carton configuration is registered
    for this product.
   </p>
  }

  {packs.length>0&&<div style={tableWrap}>
   <table>
    <thead><tr>
     <th>Code</th>
     <th>Name</th>
     <th>Version</th>
     <th>Pairs per carton</th>
     <th>Minimum cartons</th>
     <th>Action</th>
    </tr></thead>

    <tbody>
     {packs.map(pack=>
      <tr key={pack.id}>
       <td>{pack.code}</td>
       <td>{pack.name}</td>
       <td>{pack.version}</td>
       <td>{pack.lines.reduce(
        (sum,line)=>sum+line.quantity,0
       )}</td>
       <td>{pack.minimumPacks}</td>
       <td>
        <div className="row">
         <button type="button" className="secondary"
          disabled={busy}
          onClick={()=>applyPack(pack)}>
          {canWrite?'Edit version':'View'}
         </button>

         {canWrite&&
          <button type="button" className="secondary"
           disabled={busy}
           onClick={()=>applyPack(pack,true)}>
           Duplicate
          </button>
         }
        </div>
       </td>
      </tr>
     )}
    </tbody>
   </table>
  </div>}

  {!canWrite&&!loading&&
   <p className="muted">
    Carton creation and version changes require existing HQ
    administrator authorization.
   </p>
  }

  <fieldset disabled={busy||!canWrite||loading}
   style={{border:0,padding:0,margin:0}}>

   <div className="stack">

    <h3>
     {version>0
      ?'Carton version '+version
      :'New carton composition'}
    </h3>

    <div style={grid}>
     <label>Carton code
      <input
       readOnly={version>0}
       maxLength={80}
       value={code}
       placeholder="ARTICLE-12-MIX"
       onChange={e=>setCode(e.target.value)}/>
     </label>

     <label>Carton name
      <input
       value={name}
       maxLength={160}
       placeholder="Mixed color carton"
       onChange={e=>setName(e.target.value)}/>
     </label>

     <label>Pairs per carton
      <input type="number" min={1}
       max={100000} step={1}
       value={target}
       onChange={e=>setTarget(e.target.value)}/>
     </label>

     <label>Minimum purchase cartons
      <input type="number" min={1}
       max={10000} step={1}
       value={minimum}
       onChange={e=>setMinimum(e.target.value)}/>
     </label>

     <label>Pack policy
      <select
       value={policy}
       onChange={e=>setPolicy(e.target.value)}>
       {policies.map(item=>
        <option key={item} value={item}>
         {item.replace(/_/g,' ')}
        </option>
       )}
      </select>
     </label>
    </div>

    <div className="row">
     {[6,12,18,24].map(amount=>
      <button type="button"
       className="secondary"
       key={amount}
       onClick={()=>setTarget(String(amount))}>
       {amount} pairs
      </button>
     )}
    </div>

    <p className="muted">
     Enter the number of pairs for each available size
     and color combination. Zero means that variant is
     not included in the carton.
    </p>

    <div className="row">
     <label>Quick-fill pairs per size
      <input
       type="number"
       min={0}
       max={10000}
       step={1}
       value={fillQuantity}
       onChange={e=>setFillQuantity(e.target.value)}/>
     </label>

     <button type="button" className="secondary"
      onClick={()=>setQty({})}>
      Clear composition
     </button>
    </div>

    {!active.length&&
     <p>Create active product variants first.</p>
    }

    {active.length>0&&
     <div style={tableWrap}>
      <table>
       <thead><tr>
        <th>Color / Size</th>

        {sizes.map(size=>
         <th key={size}>{size}</th>
        )}

        <th>Total pairs</th>
        <th>Quick fill</th>
       </tr></thead>

       <tbody>
        {colors.map(color=>
         <tr key={color}>
          <th>{color}</th>

          {sizes.map(size=>{
           const v=matrix.get(exactPair(size,color));

           return <td key={size}>
            {v?
             <input
              aria-label={color+' size '+size+' pairs'}
              style={compact}
              type="number"
              min={0}
              max={10000}
              step={1}
              value={qty[v.id]??'0'}
              onChange={e=>setQty(current=>({
               ...current,
               [v.id]:e.target.value
              }))}/>
             :<span className="muted">-</span>
            }
           </td>;
          })}

          <td>
           {active.filter(v=>v.color===color)
            .reduce((sum,v)=>{
             const n=Number(qty[v.id]??0);

             return sum+(
              Number.isFinite(n)&&n>=0?n:0
             );
            },0)}
          </td>

          <td>
           <button type="button"
            className="secondary"
            onClick={()=>fillColor(color)}>
            Fill row
           </button>
          </td>
         </tr>
        )}
       </tbody>

       <tfoot><tr>
        <th>Total</th>
        <td colSpan={sizes.length+2}>
         {totals} / {target||'0'} pairs
        </td>
       </tr></tfoot>
      </table>
     </div>
    }

    {missingIds.length>0&&
     <div className="stack">
      <p className="error">
       This version includes unavailable or inactive variants.
      </p>

      <button type="button" className="secondary"
       onClick={()=>setQty(current=>
        Object.fromEntries(
         Object.entries(current)
          .filter(([id])=>activeIds.has(id))
        )
       )}>
       Remove unavailable variant quantities
      </button>
     </div>
    }

    <div className="row">
     <strong>
      Carton composition: {totals} pairs
     </strong>

     <span className={
      totals===Number(target)&&totals>0
       ?undefined:'error'
     }>
      {totals===Number(target)&&totals>0
       ?'Pair count matched'
       :'Pair count must match the carton target'}
     </span>
    </div>

    <button type="button"
     disabled={
      busy||loading||!canWrite||
      !active.length||
      totals!==Number(target)||
      totals<1||
      missingIds.length>0
     }
     onClick={()=>void save()}>
     {version>0
      ?'Save new carton version'
      :'Create carton template'}
    </button>

   </div>
  </fieldset>
 </div>;
}

export default function BulkVariantCartons(props:Props){

 const [productId,setProductId]=useState(
  props.initialProductId
 );

 const [mode,setMode]=useState<BulkMode>(
  props.entryOnly?'variants':props.initialMode
 );

 const product=props.products.find(
  p=>p.id===productId&&p.active
 );

 useEffect(()=>{
  document.getElementById(
   'r16-bulk-catalog-editor'
  )?.scrollIntoView({
   behavior:'smooth',
   block:'start'
  });
 },[]);

 return <section
  id="r16-bulk-catalog-editor"
  className="card stack">

  <div className="row">
   <h2>Product variant and carton management</h2>

   <button type="button" className="secondary"
    disabled={props.busy}
    onClick={props.onClose}>
    Close
   </button>
  </div>

  <label>Product / Article
   <select
    disabled={props.busy}
    value={productId}
    onChange={e=>setProductId(e.target.value)}>
    <option value="">Select active product</option>

    {props.products.filter(p=>p.active).map(p=>
     <option key={p.id} value={p.id}>
      {[p.title,p.brand?.name,p.article?.articleNumber,p.slug].filter(Boolean).join(' · ')} ({p.variants.length} variants)
     </option>
    )}
   </select>
  </label>

  <div className="row">
   {([
    ['variants','Create multiple variants'],
    ['pricing','Bulk price and cost editing'],
    ['cartons','Carton configurations']
   ] as Array<[BulkMode,string]>).filter(([value])=>!props.entryOnly||value==='variants').map(([value,label])=>
    <button type="button" key={value}
     disabled={props.busy}
     className={mode===value?'':'secondary'}
     aria-pressed={mode===value}
     onClick={()=>setMode(value)}>
     {label}
    </button>
   )}
  </div>

  {!product&&
   <p className="muted">
    Select a product to continue.
   </p>
  }

  {product&&mode==='variants'&&
   <VariantCreator savedSizes={props.savedSizes} savedColors={props.savedColors}
    key={product.id}
    product={product}
    products={props.products}
    busy={props.busy}
    onBusy={props.onBusy}
    onChanged={props.onChanged}/>
  }

  {!props.entryOnly&&product&&mode==='pricing'&&
   <BulkPricing
    key={product.id}
    product={product}
    products={props.products}
    busy={props.busy}
    onBusy={props.onBusy}
    onChanged={props.onChanged}/>
  }

  {!props.entryOnly&&product&&mode==='cartons'&&
   <CartonBuilder
    key={product.id}
    product={product}
    products={props.products}
    busy={props.busy}
    onBusy={props.onBusy}
    onChanged={props.onChanged}/>
  }

 </section>;
}
