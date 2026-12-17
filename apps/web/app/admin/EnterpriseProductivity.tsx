'use client';

import OperationalTable from './OperationalTable';

import {useEffect,useMemo,useState,useId,useRef} from 'react';
import {StatusBadge,EmptyState} from './EnterpriseDesign';

type Row=Record<string,any>;

export type SearchRecord={
 id:string;
 category:string;
 title:string;
 subtitle:string;
 tab:string;
 details:Row;
};

const text=(value:unknown)=>
 typeof value==='string'||typeof value==='number'
  ?String(value):'';

const allowedFields=[
 'id','name','title','sku','barcode','code','reference',
 'number','orderNumber','transferNumber','status',
 'createdAt','updatedAt','locationId','sourceLocationId',
 'destinationLocationId','quantity','requestedQty',
 'size','color','type','supplierName'
];

function safeDetails(row:Row):Row{
 return Object.fromEntries(
  allowedFields.filter(key=>
   row[key]!==undefined&&
   row[key]!==null&&
   typeof row[key]!=='object'
  ).map(key=>[key,row[key]])
 );
}

function label(key:string){
 return key.replace(/([a-z])([A-Z])/g,'$1 $2')
  .replace(/_/g,' ')
  .replace(/^./,c=>c.toUpperCase());
}

export function buildRecordIndex(
 data:Record<string,any>,
 tabs:string[]
):SearchRecord[]{

 const result:SearchRecord[]=[];
 const permitted=new Set(tabs);

 function add(
  category:string,
  tab:string,
  row:Row,
  title:string,
  subtitle:string
 ){

  if(!permitted.has(tab)||!row.id)return;

  result.push({
   id:category+':'+row.id,
   category,
   title:title||String(row.id),
   subtitle,
   tab,
   details:safeDetails(row)
  });

 }

 const list=(path:string):Row[]=>
  Array.isArray(data[path])?data[path]:[];

 for(const product of list('/catalog/products')){

  add('Product','Catalog',product,
   text(product.title)||text(product.name),
   text(product.code));

  for(const variant of
   Array.isArray(product.variants)?product.variants:[]){

   add('Variant','Catalog',variant,
    [product.title,variant.sku].filter(Boolean).join(' - '),
    [variant.barcode,variant.size,variant.color]
     .filter(Boolean).join(' / '));

  }

 }

 for(const supplier of list('/purchasing/suppliers')){
  add('Supplier','Purchasing',supplier,
   text(supplier.name),text(supplier.code));
 }

 for(const order of list('/purchasing/orders')){
  add('Purchase order','Purchasing',order,
   text(order.orderNumber)||text(order.reference),
   text(order.status));
 }

 for(const transfer of list('/transfers')){
  add('Transfer','Transfers',transfer,
   text(transfer.transferNumber)||text(transfer.reference),
   text(transfer.status));
 }

 for(const count of list('/stock-counts')){
  add('Stock count','Stock counts',count,
   text(count.reference),text(count.status));
 }

 return result;

}

export function RecordDrawer({
 title,subtitle,row,onClose,onNavigate,navigateLabel='Open workspace'
}:{
 title:string;
 subtitle?:string;
 row:Row;
 onClose:()=>void;
 onNavigate?:()=>void;
 navigateLabel?:string;
}){

 const dialog=useRef<HTMLDialogElement>(null);
 const heading=useId();

 useEffect(()=>{

  const element=dialog.current;
  if(!element)return;

  element.showModal();

  return ()=>{
   if(element.open)element.close();
  };

 },[]);

 return <dialog
  ref={dialog}
  className="wf-record-drawer"
  aria-labelledby={heading}
  onCancel={event=>{
   event.preventDefault();
   onClose();
  }}
  onClick={event=>{
   if(event.target===event.currentTarget)onClose();
  }}
 >

  <section className="wf-drawer-panel">

   <div className="wf-drawer-heading">

    <div>
     <h2 id={heading}>{title}</h2>
     {subtitle&&<p>{subtitle}</p>}
    </div>

    <button
     type="button"
     className="wf-tool-button"
     onClick={onClose}
     autoFocus
     aria-label="Close record details"
    >Close</button>

   </div>

   <dl className="wf-record-fields">

    {Object.entries(row)
     .filter(([,value])=>
      value===null||
      typeof value==='string'||
      typeof value==='number'||
      typeof value==='boolean'
     )
     .map(([key,value])=>

      <div key={key}>

       <dt>{label(key)}</dt>

       <dd>
        {/status$/i.test(key)
         ?<StatusBadge status={value}/>
         :String(value??'â€”')}
       </dd>

      </div>

     )}

   </dl>

   {onNavigate&&
    <button
     type="button"
     className="wf-tool-primary"
     onClick={onNavigate}
    >{navigateLabel}</button>
   }

  </section>

 </dialog>;

}

export function RecordSearch({
 records,onNavigate
}:{
 records:SearchRecord[];
 onNavigate:(tab:string)=>void;
}){

 const [query,setQuery]=useState('');
 const [selected,setSelected]=useState<SearchRecord|null>(null);

 const results=useMemo(()=>{

  const term=query.trim().toLowerCase();

  if(term.length<2)return [];

  return records.filter(record=>
   [
    record.title,record.subtitle,record.category,
    ...Object.values(record.details)
   ].join(' ').toLowerCase().includes(term)
  ).slice(0,25);

 },[records,query]);

 const current=selected
  ?records.find(record=>record.id===selected.id)
  :undefined;

 return <div className="wf-record-search">

  <input
   value={query}
   onChange={event=>setQuery(event.target.value)}
   placeholder="Search SKU, barcode or business record..."
   aria-label="Search loaded business records"
   autoComplete="off"
   onKeyDown={event=>{
    if(event.key==='Escape')setQuery('');
   }}
  />

  {query.trim().length>=2&&
   <div className="wf-record-results">

    <div className="wf-record-results-heading">
     <span>Loaded record matches</span>
     <button
      type="button"
      className="wf-tool-button"
      onClick={()=>setQuery('')}
     >Close</button>
    </div>

    {!results.length&&
     <p>No matching loaded records.</p>
    }

    {results.map(record=>

     <button
      type="button"
      key={record.id}
      className="wf-record-result"
      onClick={()=>{
       setSelected(record);
       setQuery('');
      }}
     >

      <strong>{record.title}</strong>

      <small>
       {record.category}
       {record.subtitle?' / '+record.subtitle:''}
      </small>

     </button>

    )}

    <small className="wf-record-limit">
     Searches currently loaded, permitted records.
     Up to 25 matches.
    </small>

   </div>
  }

  {current&&
   <RecordDrawer
    title={current.title}
    subtitle={current.category}
    row={current.details}
    onClose={()=>setSelected(null)}
    onNavigate={()=>{
     onNavigate(current.tab);
     setSelected(null);
    }}
   />
  }

 </div>;

}

type Filters={
 query:string;
 status:string;
 location:string;
 from:string;
 to:string;
};

const blankFilters=():Filters=>({
 query:'',status:'',location:'',from:'',to:''
});

function csvCell(value:unknown){

 let result=String(value??'');

 // Prevent spreadsheet formula execution.
 if(/^[\s]*[=+\-@]|^[\t\r\n]/.test(result)){
  result="'"+result;
 }

 return '"'+result.replace(/"/g,'""')+'"';

}

export function EnterpriseTable({
 rows,scope='default'
}:{
 rows:Row[];
 scope?:string;
}){

   const keys=useMemo(()=>rows.length
    ?Object.keys(rows[0]).filter(key=>
     typeof rows[0][key]!=='object'
    )
    :[],[rows]);

   const headers=useMemo(
    ()=>keys.map(key=>label(key)),
    [keys]
   );

   const cells=useMemo(()=>rows.map(row=>
    keys.map(key=>String(row[key]??'Unavailable'))
   ),[rows,keys]);

   if(!rows.length)return <EmptyState/>;

   return <OperationalTable
    headers={headers}
    rows={cells}
    scope={'enterprise-register:'+scope}
   />;

  }
