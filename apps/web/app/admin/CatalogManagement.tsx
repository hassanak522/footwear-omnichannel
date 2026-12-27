'use client';


import {
 RecordFocusBanner
} from './EnterpriseRecordFocus';
import type {FocusProps} from './EnterpriseRecordFocus';


import {useEffect,useMemo,useState} from 'react';
import BarcodeLabelPrinter,{
 BarcodeLabel,
 generateInternalBarcode
} from './BarcodeLabelPrinter';

import BulkVariantCartons,{type BulkMode} from './BulkVariantCartons';

type Any = Record<string,any>;

type Variant = {
 id:string;sku:string;barcode:string;size:string;color:string;
 price:string|number;cost:string|number|null;active:boolean;
};

const itemClasses=['FOOTWEAR','ACCESSORY','PACKAGING','CONSUMABLE','FIXED_ASSET','SERVICE'];
const tradeItem=(itemClass:string)=>['FOOTWEAR','ACCESSORY'].includes(itemClass);
type Product = {
 enterpriseItemClass:string;
 id:string;title:string;slug:string;description:string|null;
 active:boolean;categoryId:string;brandId:string|null;
 category?:{name:string};brand?:{name:string}|null;
 variants:Variant[];
};

function WalkifyVariantMatrix({
 product
}:{
 product:Product
}){
 const [visible,setVisible]=useState(false);

 const matrix=useMemo(()=>{
  const sizes=Array.from(new Set(
   product.variants.map(v=>v.size||'Unspecified')
  )).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));

  const colors=Array.from(new Set(
   product.variants.map(v=>v.color||'Unspecified')
  )).sort((a,b)=>a.localeCompare(b));

  const values=new Map<string,Variant[]>();

  for(const variant of product.variants){
   const key=JSON.stringify([
    variant.color||'Unspecified',
    variant.size||'Unspecified'
   ]);
   values.set(key,[...(values.get(key)||[]),variant]);
  }

  return {sizes,colors,values};
 },[product.variants]);

 if(!product.variants.length)return null;

 return <div className="wf30b-matrix">
  <button
   type="button"
   className="secondary wf30b-matrix-toggle"
   aria-expanded={visible}
   onClick={()=>setVisible(v=>!v)}
  >
   {visible?'Hide size and color matrix':'View size and color matrix'}
   {' ('+matrix.sizes.length+' sizes, '+matrix.colors.length+' colors)'}
  </button>

  {visible&&<>
   <div className="wf30b-scroll" tabIndex={0}
    role="region" aria-label={product.title+' variant matrix'}>
    <table className="wf30b-matrix-table">
     <caption>Configured SKU combinations for {product.title}</caption>
     <thead>
      <tr>
       <th scope="col">Color / Size</th>
       {matrix.sizes.map(size=>
        <th scope="col" key={size}>{size}</th>
       )}
      </tr>
     </thead>
     <tbody>
      {matrix.colors.map(color=>
       <tr key={color}>
        <th scope="row">{color}</th>
        {matrix.sizes.map(size=>{
         const items=matrix.values.get(
          JSON.stringify([color,size])
         )||[];

         return <td key={size}>
          {items.length?items.map(v=>
           <div key={v.id}
            className={'wf30b-sku '+(
             v.active&&product.active?'is-active':'is-inactive'
            )}>
            <strong>{v.sku}</strong>
            <small>{v.active&&product.active?'Active':'Inactive'}</small>
           </div>
          ):<span className="wf30b-missing">No SKU</span>}
         </td>;
        })}
       </tr>
      )}
     </tbody>
    </table>
   </div>
   <p className="wf30b-caption">
    This matrix shows catalog combinations. Stock quantities are available in inventory.
   </p>
  </>}
 </div>;
}

type Option = {id:string;name:string};

async function api(path:string,method='GET',body?:unknown){
 const response=await fetch('/api/v1'+path,{
  method,credentials:'same-origin',cache:'no-store',
  headers:{'Content-Type':'application/json'},
  ...(body!==undefined?{body:JSON.stringify(body)}:{})
 });
 const data=await response.json().catch(()=>({}));
 if(!response.ok){
  throw new Error(Array.isArray(data.message)
   ?data.message.join('; ')
   :data.message||`HTTP ${response.status}`);
 }
 return data;
}

export default function CatalogManagement({
  recordFocus,onClearFocus,entryOnly=false
 }:FocusProps&{entryOnly?:boolean}){
 const [newCategory,setNewCategory]=useState({name:'',slug:''});
 const [newProduct,setNewProduct]=useState({
  title:'',slug:'',categoryId:'',description:'',enterpriseItemClass:'FOOTWEAR'
 });
 const [newVariant,setNewVariant]=useState({
  productId:'',sku:'',barcode:'',size:'',color:'',price:'',cost:''
 });
 const [showCreate,setShowCreate]=useState(false);
 const [bulkPanel,setBulkPanel]=useState<{
  productId:string;
  mode:BulkMode;
 }|null>(null);
 const [products,setProducts]=useState<Product[]>([]);
 const variantProduct=products.find(p=>p.id===newVariant.productId);
 const isTradeVariant=!variantProduct||tradeItem(variantProduct.enterpriseItemClass);
 const [classFilter,setClassFilter]=useState('');
 const [categories,setCategories]=useState<Option[]>([]);
 const [search,setSearch]=useState('');
 const [productPage,setProductPage]=useState(0);
 const [categoryFilter,setCategoryFilter]=useState('');
 const [statusFilter,setStatusFilter]=useState('');
 const [editingProduct,setEditingProduct]=useState<Product|null>(null);
 const [editingVariant,setEditingVariant]=useState<Variant|null>(null);
 const [productForm,setProductForm]=useState<Any>({});
 const [variantForm,setVariantForm]=useState<Any>({});
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [success,setSuccess]=useState('');

 const [selectedLabels,setSelectedLabels]=
  useState<string[]>([]);

 useEffect(()=>{
  setSelectedLabels([]);
 },[recordFocus]);

 const [printLabels,setPrintLabels]=
  useState<BarcodeLabel[]|null>(null);

 function labelFor(
  p:Product,v:Variant
 ):BarcodeLabel{

  return {
   id:v.id,
   title:p.title,
   sku:v.sku,
   barcode:v.barcode,
   size:v.size,
   color:v.color,
   price:v.price,
   quantity:1
  };

 }

 function generateBarcode(){

  try{

   const existing=products.flatMap(
    p=>p.variants.map(v=>v.barcode)
   );

   const barcode=generateInternalBarcode(
    existing
   );

   setNewVariant(current=>({
    ...current,
    barcode
   }));

   setError('');

  }catch(e:any){
   setError(e.message);
  }

 }

 function printSelected(){

  const rows=products
   .filter(p=>p.active)
   .flatMap(p=>p.variants
    .filter(v=>
     v.active&&selectedLabels.includes(v.id)
    )
    .map(v=>labelFor(p,v))
   );

  if(!rows.length){
   setError('Select active product variants');
   return;
  }

  setPrintLabels(rows);

 }

 function validateBarcode(
  value:string,
  excludeId?:string
 ){

  if(
   !value||
   value!==value.trim()||
   !/^[\x20-\x7E]+$/.test(value)
  ){
   throw new Error(
    'Enter a valid barcode without outer whitespace'
   );
  }

  const normalized=value.toLowerCase();

  if(products.some(p=>p.variants.some(v=>
   v.id!==excludeId&&
   v.barcode.trim().toLowerCase()===normalized
  ))){
   throw new Error(
    'Barcode already belongs to another variant'
   );
  }

 }

 async function load(){
  const [p,c]=await Promise.all([
   api('/catalog/products'),
   api('/catalog/categories')
  ]);
  if(!Array.isArray(p)||!Array.isArray(c)){
   throw new Error('Invalid catalog response');
  }
  setProducts(p);
  setCategories(c);
 }

 useEffect(()=>{load().catch(e=>setError(e.message));},[]);

 const filtered=useMemo(()=>products.filter(p=>{

  if(recordFocus?.kind==='product'){
   return p.id===recordFocus.id;
  }

  if(recordFocus?.kind==='variant'){
   return p.variants.some(v=>v.id===recordFocus.id);
  }
  const q=search.trim().toLowerCase();
  const matchesSearch=!q||
   p.title.toLowerCase().includes(q)||
   p.slug.toLowerCase().includes(q)||
   p.variants.some(v=>
    v.sku.toLowerCase().includes(q)||
    v.barcode.toLowerCase().includes(q)
   );
  return matchesSearch&&(!classFilter||p.enterpriseItemClass===classFilter)&&
   (!categoryFilter||p.categoryId===categoryFilter)&&
   (!statusFilter||
    (statusFilter==='active'?p.active:!p.active));
 }),[products,search,categoryFilter,statusFilter,recordFocus,classFilter]);
 const pageSize=20;
 const pageCount=Math.max(1,Math.ceil(filtered.length/pageSize));
 const page=Math.min(productPage,pageCount-1);
 const pageProducts=filtered.slice(page*pageSize,(page+1)*pageSize);
 useEffect(()=>{setProductPage(0);},[search,categoryFilter,statusFilter,recordFocus,classFilter]);

 async function createCategory(e:React.FormEvent){
  e.preventDefault();
  setBusy(true);setError('');setSuccess('');
  try{
   await api('/catalog/categories','POST',newCategory);
   await load();
   setNewCategory({name:'',slug:''});
   setSuccess('Category created');
  }catch(e:any){setError(e.message);}
  finally{setBusy(false);}
 }

 async function createProduct(e:React.FormEvent){
  e.preventDefault();
  setBusy(true);setError('');setSuccess('');
  try{
   await api('/catalog/products','POST',newProduct);
   await load();
   setNewProduct({
    title:'',slug:'',categoryId:'',description:'',enterpriseItemClass:'FOOTWEAR'
   });
   setSuccess('Product created');
  }catch(e:any){setError(e.message);}
  finally{setBusy(false);}
 }

 async function createVariant(e:React.FormEvent){
  e.preventDefault();
  setBusy(true);setError('');setSuccess('');
  try{
       const price=isTradeVariant?Number(newVariant.price):0;
   const cost=newVariant.cost===''?undefined:Number(newVariant.cost);

       if((isTradeVariant&&newVariant.price.trim()==='')||
      !Number.isFinite(price)||price<0||
      (cost!==undefined&&(!Number.isFinite(cost)||cost<0))){
    throw new Error('Enter valid non-negative prices');
   }

   validateBarcode(newVariant.barcode);

   await api('/catalog/variants','POST',{
    productId:newVariant.productId,
    sku:newVariant.sku,
    barcode:newVariant.barcode,
         size:newVariant.size.trim()||(isTradeVariant?'':'N/A'),
     color:newVariant.color.trim()||(isTradeVariant?'':'N/A'),
    price,
    ...(cost===undefined?{}:{cost})
   });

   await load();
   setNewVariant({
    productId:'',sku:'',barcode:'',size:'',color:'',price:'',cost:''
   });
   setSuccess('Variant created');
  }catch(e:any){setError(e.message);}
  finally{setBusy(false);}
 }
 function startProduct(p:Product){
  setEditingVariant(null);
  setEditingProduct(p);
  setProductForm({
   title:p.title,slug:p.slug,
   description:p.description||'',
   categoryId:p.categoryId,
   active:p.active
  });
  setError('');setSuccess('');
 }

 function startVariant(v:Variant){
  setEditingProduct(null);
  setEditingVariant(v);
  setVariantForm({
   sku:v.sku,barcode:v.barcode,
   size:v.size,color:v.color,
   price:String(v.price),
   cost:v.cost==null?'':String(v.cost),
   active:v.active
  });
  setError('');setSuccess('');
 }

 async function saveProduct(){
  if(!editingProduct)return;
  setBusy(true);setError('');setSuccess('');
  try{
   await api('/catalog/products/'+editingProduct.id,'PATCH',productForm);
   await load();
   setEditingProduct(null);
   setSuccess('Product updated successfully');
  }catch(e:any){setError(e.message);}
  finally{setBusy(false);}
 }

 async function saveVariant(){
  if(!editingVariant)return;
  setBusy(true);setError('');setSuccess('');
  try{
   const price=Number(variantForm.price);
   const cost=variantForm.cost===''?null:Number(variantForm.cost);
   if(!Number.isFinite(price)||price<0||
      (cost!==null&&(!Number.isFinite(cost)||cost<0))){
    throw new Error('Enter valid non-negative prices');
   }
   validateBarcode(
    variantForm.barcode,
    editingVariant.id
   );

   if(
    variantForm.barcode!==editingVariant.barcode&&
    !window.confirm(
     'Changing an existing barcode can invalidate printed labels and cached POS catalogs. Continue?'
    )
   )return;

   await api('/catalog/variants/'+editingVariant.id,'PATCH',{
    sku:variantForm.sku,
    barcode:variantForm.barcode,
    size:variantForm.size,
    color:variantForm.color,
    price,
    ...(cost!==null?{cost}:{})
    ,active:variantForm.active
   });
   await load();
   setEditingVariant(null);
   setSuccess('Variant updated successfully');
  }catch(e:any){setError(e.message);}
  finally{setBusy(false);}
 }

 async function toggleProduct(p:Product){
  if(!window.confirm(
   `${p.active?'Deactivate':'Activate'} ${p.title}?`
  ))return;
  setBusy(true);setError('');setSuccess('');
  try{
   await api('/catalog/products/'+p.id,'PATCH',{active:!p.active});
   await load();
   setSuccess('Product status updated');
  }catch(e:any){setError(e.message);}
  finally{setBusy(false);}
 }

 return <section className="card stack">
  <h2>Product Catalog Management</h2>

  <RecordFocusBanner
   active={Boolean(recordFocus&&[
    'product','variant'
   ].includes(recordFocus.kind))}
   matched={filtered.length>0}
   description={
    recordFocus?.kind==='variant'
     ?'The matched variant is highlighted within its product. Other product variants remain visible.'
     :undefined
   }
   onClear={onClearFocus}
  />
  <p className="muted">
   Manage products, sizes, colors, prices and availability.
  </p>

  {error&&<p role="alert" className="error">{error}</p>}
  {success&&<p role="status">{success}</p>}


  <div className="row">
   <button type="button" disabled={busy}
    onClick={()=>setBulkPanel({
     productId:'',
     mode:'variants'
    })}>
    Create multiple variants
   </button>

   {!entryOnly&&<><button type="button" className="secondary"
    disabled={busy}
    onClick={()=>setBulkPanel({
     productId:'',
     mode:'pricing'
    })}>
    Bulk price and cost editing
   </button>

   <button type="button" className="secondary"
    disabled={busy}
    onClick={()=>setBulkPanel({
     productId:'',
     mode:'cartons'
    })}>
    Carton configurations
   </button></>}
  </div>

     <label>Item classification filter <select value={classFilter} onChange={e=>setClassFilter(e.target.value)}><option value="">All classifications</option>{itemClasses.map(c=><option key={c} value={c}>{c.replaceAll('_',' ')}</option>)}</select></label>
{bulkPanel&&<BulkVariantCartons
   key={bulkPanel.productId+'-'+bulkPanel.mode}
       products={bulkPanel.mode==='pricing'?products:products.filter(p=>tradeItem(p.enterpriseItemClass))}
   initialProductId={bulkPanel.productId}
   initialMode={bulkPanel.mode}
   entryOnly={entryOnly}
   busy={busy}
   onBusy={setBusy}
   onClose={()=>setBulkPanel(null)}
   onChanged={async ids=>{
    await load();

    if(ids.length){
     setSelectedLabels(ids);
    }
   }}
  />}

  {/* R2-C2 CREATE FORMS */}
  <div className="row">
   <h3>Catalog setup</h3>
   <button type="button" className="secondary"
    onClick={()=>setShowCreate(v=>!v)}>
    {showCreate?'Hide creation forms':'+ Add Category / Product / Variant'}
   </button>
  </div>

  {showCreate&&<div className="stack">
   <form className="card stack" onSubmit={createCategory}>
    <h3>1. Add category</h3>
    <label>Category name<input required minLength={2}
     value={newCategory.name}
     onChange={e=>setNewCategory({...newCategory,name:e.target.value})}/></label>
    <label>Category slug<input required minLength={2}
     placeholder="mens-footwear"
     value={newCategory.slug}
     onChange={e=>setNewCategory({...newCategory,slug:e.target.value})}/></label>
    <button disabled={busy}>Create category</button>
   </form>

   <form className="card stack" onSubmit={createProduct}>
    <h3>2. Add product</h3>
     <label>Item classification<select value={newProduct.enterpriseItemClass}
      onChange={e=>setNewProduct({...newProduct,enterpriseItemClass:e.target.value})}>
      {itemClasses.filter(c=>!entryOnly||tradeItem(c)).map(c=><option key={c} value={c}>{c.replaceAll('_',' ')}</option>)}
     </select></label>
    <label>Product title<input required minLength={2}
     value={newProduct.title}
     onChange={e=>setNewProduct({...newProduct,title:e.target.value})}/></label>
    <label>Product slug<input required minLength={2}
     value={newProduct.slug}
     onChange={e=>setNewProduct({...newProduct,slug:e.target.value})}/></label>
    <label>Category<select required value={newProduct.categoryId}
     onChange={e=>setNewProduct({...newProduct,categoryId:e.target.value})}>
     <option value="">Select category</option>
     {categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
    </select></label>
    <label>Description<textarea
     value={newProduct.description}
     onChange={e=>setNewProduct({...newProduct,description:e.target.value})}/></label>
    <button disabled={busy}>Create product</button>
   </form>

   <form className="card stack" onSubmit={createVariant}>
    <h3>3. Add variant / SKU</h3>
    <label>Product<select required value={newVariant.productId}
     onChange={e=>setNewVariant({...newVariant,productId:e.target.value,size:'',color:'',price:''})}>
     <option value="">Select product</option>
     {products.filter(p=>!entryOnly||(p.active&&tradeItem(p.enterpriseItemClass))).map(p=><option key={p.id} value={p.id}>{p.title}</option>)}
    </select></label>
    {(['sku','barcode','size','color','price','cost'] as const).filter(k=>isTradeVariant||k!=='price').map(k=>
      <label key={k}>{!isTradeVariant&&k==='size'?'Specification (optional)':!isTradeVariant&&k==='color'?'Finish / type (optional)':k.toUpperCase()}
      <input
       required={k!=='cost'&&(isTradeVariant||!['size','color'].includes(k))}
       type={k==='price'||k==='cost'?'number':'text'}
       min={k==='price'||k==='cost'?0:undefined}
       step={k==='price'||k==='cost'?'0.01':undefined}
       value={newVariant[k]}
       onChange={e=>setNewVariant({...newVariant,[k]:e.target.value})}/>
     </label>
    )}
    <button type="button"
     className="secondary"
     disabled={busy}
     onClick={generateBarcode}>
     Generate internal barcode
    </button>
    <p className="muted">
     Generate a new Code 128 compatible barcode
     or enter an existing supplier barcode.
    </p>
    <button disabled={busy}>Create variant</button>
   </form>
  </div>}
  <div className="row">
   <input aria-label="Search products"
    placeholder="Search product, SKU or barcode"
    value={search} onChange={e=>setSearch(e.target.value)}/>
   <select aria-label="Filter category"
    value={categoryFilter}
    onChange={e=>setCategoryFilter(e.target.value)}>
    <option value="">All categories</option>
    {categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
   </select>
   <select aria-label="Filter status"
    value={statusFilter}
    onChange={e=>setStatusFilter(e.target.value)}>
    <option value="">All statuses</option>
    <option value="active">Active</option>
    <option value="inactive">Inactive</option>
   </select>
   <button className="secondary" disabled={busy}
    onClick={()=>load().catch(e=>setError(e.message))}>
    Refresh
   </button>
  </div>

  <div className="row">
   <p>{filtered.length} matching products</p>
   <div className="row">
    <button type="button" className="secondary" disabled={page===0} onClick={()=>setProductPage(page-1)}>Previous</button>
    <span>Page {page+1} of {pageCount}</span>
    <button type="button" className="secondary" disabled={page>=pageCount-1} onClick={()=>setProductPage(page+1)}>Next</button>
   </div>

   <button type="button"
    className="secondary"
    disabled={busy}
    onClick={()=>setSelectedLabels(
     filtered.filter(p=>p.active)
      .flatMap(p=>p.variants
       .filter(v=>v.active)
       .map(v=>v.id)
      )
    )}>
    Select all matching active variants
   </button>

   <button type="button"
    className="secondary"
    onClick={()=>setSelectedLabels([])}>
    Clear selection
   </button>

   <button type="button"
    disabled={busy||!selectedLabels.length}
    onClick={printSelected}>
    Print selected labels ({selectedLabels.length})
   </button>
  </div>

  {printLabels&&<BarcodeLabelPrinter
   key={JSON.stringify(printLabels)} labels={printLabels}
   onClose={()=>setPrintLabels(null)}
  />}

  {pageProducts.map(p=><article className="card wf30b-product" key={p.id}>
   <div className="row">
    <strong>{p.title}</strong>
    <span>{p.category?.name||'Uncategorized'}</span>
     <span>{p.enterpriseItemClass.replaceAll('_',' ')}</span>
    <span>{p.active?'Active':'Inactive'}</span>

    <button type="button" className="secondary"
           disabled={busy||!p.active||!tradeItem(p.enterpriseItemClass)}
      onClick={()=>setBulkPanel({
       productId:p.id,
       mode:'variants'
     })}>
     Add variants
    </button>

    {!entryOnly&&<><button type="button" className="secondary"
     disabled={busy||!p.active}
     onClick={()=>setBulkPanel({
      productId:p.id,
      mode:'pricing'
     })}>
     Bulk pricing
    </button>

    <button type="button" className="secondary"
           disabled={busy||!p.active||!tradeItem(p.enterpriseItemClass)}
      onClick={()=>setBulkPanel({
       productId:p.id,
       mode:'cartons'
     })}>
     Cartons
    </button>
    <button className="secondary" disabled={busy}
     onClick={()=>startProduct(p)}>Edit product</button>
    <button className="secondary" disabled={busy}
     onClick={()=>toggleProduct(p)}>
     {p.active?'Deactivate':'Activate'}
    </button></>}
   </div>
   <div className="wf30b-product-meta">
     <span>{p.slug}</span>
     <span className="wf30b-badge">
      {p.variants.length} SKUs
     </span>
     <span className="wf30b-badge wf30b-positive">
      {p.variants.filter(v=>v.active).length} active variants
     </span>
    </div>

    {tradeItem(p.enterpriseItemClass)&&
     <WalkifyVariantMatrix product={p}/>}


   <details
    className="wf-r21b-variants"
    open={recordFocus?.kind==='variant'&&
     p.variants.some(v=>v.id===recordFocus.id)?true:undefined}
   >
    <summary>
     Manage SKUs, prices and barcodes ({p.variants.length})
    </summary>

   <div style={{overflowX:'auto'}}>
    <table>
     <thead><tr>
      <th>SKU</th><th>Barcode</th><th>Size</th>
      <th>Color</th><th>Price</th><th>Status</th><th>Action</th>
     </tr></thead>
     <tbody>
      {p.variants.map(v=><tr key={v.id}
  className={
   recordFocus?.kind==='variant'&&
   recordFocus.id===v.id
    ?'wf-focused-record':undefined
  }>
       <td>{v.sku}</td><td>{v.barcode}</td>
       <td>{v.size}</td><td>{v.color}</td>
       <td>PKR {Number(v.price).toLocaleString()}</td>
       <td>{v.active?'Active':'Inactive'}</td>
       <td>
        <div className="row"
         style={{flexWrap:'wrap'}}>

         <input type="checkbox"
          aria-label={`Select ${v.sku} for printing`}
          disabled={!p.active||!v.active}
          checked={selectedLabels.includes(v.id)}
          onChange={e=>{
           const checked=e.target.checked;

           setSelectedLabels(current=>
            checked
             ?Array.from(new Set([...current,v.id]))
             :current.filter(id=>id!==v.id)
           );
          }}/>

         {!entryOnly&&<button type="button"
          className="secondary"
          disabled={busy}
          onClick={()=>startVariant(v)}>
          Edit
         </button>}

         <button type="button"
          className="secondary"
          disabled={busy||!p.active||!v.active}
          onClick={()=>setPrintLabels([
           labelFor(p,v)
          ])}>
          Print barcode
         </button>

        </div>
       </td>
      </tr>)}
     </tbody>
    </table>
   </div>
   </details>
  </article>)}

  {!entryOnly&&editingProduct&&<form className="card stack"
   onSubmit={e=>{e.preventDefault();void saveProduct();}}>
   <h3>Edit product</h3>
   <label>Title<input required minLength={2}
    value={productForm.title}
    onChange={e=>setProductForm({...productForm,title:e.target.value})}/></label>
   <label>Slug<input required minLength={2}
    value={productForm.slug}
    onChange={e=>setProductForm({...productForm,slug:e.target.value})}/></label>
   <label>Description<textarea
    value={productForm.description}
    onChange={e=>setProductForm({...productForm,description:e.target.value})}/></label>
   <label>Category<select required
    value={productForm.categoryId}
    onChange={e=>setProductForm({...productForm,categoryId:e.target.value})}>
    {categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
   </select></label>
   <label><input type="checkbox" checked={productForm.active}
    onChange={e=>setProductForm({...productForm,active:e.target.checked})}/>
    Active</label>
   <div className="row">
    <button disabled={busy}>Save product</button>
    <button type="button" className="secondary"
     onClick={()=>setEditingProduct(null)}>Cancel</button>
   </div>
  </form>}

  {!entryOnly&&editingVariant&&<form className="card stack"
   onSubmit={e=>{e.preventDefault();void saveVariant();}}>
   <h3>Edit variant</h3>
   {(['sku','barcode','size','color','price','cost'] as const)
    .map(k=><label key={k}>{k}
     <input
      required={k!=='cost'}
      type={k==='price'||k==='cost'?'number':'text'}
      min={k==='price'||k==='cost'?0:undefined}
      step={k==='price'||k==='cost'?'0.01':undefined}
      value={variantForm[k]||''}
      onChange={e=>setVariantForm({...variantForm,[k]:e.target.value})}/>
    </label>)}
   <label><input type="checkbox" checked={variantForm.active}
    onChange={e=>setVariantForm({...variantForm,active:e.target.checked})}/>
    Active</label>
   <div className="row">
    <button disabled={busy}>Save variant</button>
    <button type="button" className="secondary"
     onClick={()=>setEditingVariant(null)}>Cancel</button>
   </div>
  </form>}
 </section>;
}
