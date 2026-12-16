'use client';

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
 title,subtitle,row,onClose,onNavigate
}:{
 title:string;
 subtitle?:string;
 row:Row;
 onClose:()=>void;
 onNavigate?:()=>void;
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
    >Open workspace</button>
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

 // R15D5_CORRECTED_RELEASE

 const [filters,setFilters]=useState<Filters>(blankFilters);

 useEffect(()=>{

  try{

   const obsolete:string[]=[];

   for(let index=0;index<localStorage.length;index++){

    const key=localStorage.key(index);

    if(key&&(
     key.startsWith('walkify:table-filter:v1:')||
     key.startsWith('walkify:table-filter:v2:')||
     key.startsWith('walkify:operational-table:v1:')
    )){

     obsolete.push(key);

    }

   }

   for(const key of obsolete){
    localStorage.removeItem(key);
   }

  }catch{}

 },[]);

 const [page,setPage]=useState(0);
 const [pageSize,setPageSize]=useState(25);
 const [selected,setSelected]=useState<Set<Row>>(new Set());
 const [detail,setDetail]=useState<Row|null>(null);
 const [notice,setNotice]=useState('');

 const keys=useMemo(()=>rows.length
  ?Object.keys(rows[0]).filter(key=>
   typeof rows[0][key]!=='object'
  ):[],[rows]);

 const statusKey=keys.find(key=>/^status$/i.test(key));

 const locationKey=keys.find(key=>
  /^(location|branch|warehouse)(Id|Name)?$/i.test(key)
 );

 const dateKey=keys.find(key=>
  /^(createdAt|date|transactionDate|postedAt|occurredAt)$/i.test(key)
 );

 const storageKey='walkify:table-filter:v3:'+
  scope+':'+keys.join('|');

 const options=(key:string|undefined)=>
  key?Array.from(new Set(
   rows.map(row=>text(row[key])).filter(Boolean)
  )).sort():[];

 const statuses=options(statusKey);
 const locations=options(locationKey);

 const filtered=useMemo(()=>{

  const query=filters.query.trim().toLowerCase();

  return rows.filter(row=>{

   if(query&&!keys.some(key=>
    text(row[key]).toLowerCase().includes(query)
   ))return false;

   if(statusKey&&filters.status&&
      text(row[statusKey])!==filters.status)return false;

   if(locationKey&&filters.location&&
      text(row[locationKey])!==filters.location)return false;

   if(dateKey&&(filters.from||filters.to)){

    const value=text(row[dateKey]).slice(0,10);

    if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;

    if(filters.from&&value<filters.from)return false;
    if(filters.to&&value>filters.to)return false;

   }

   return true;

  });

 },[rows,keys,filters,statusKey,locationKey,dateKey]);

 const pageCount=Math.max(1,Math.ceil(filtered.length/pageSize));
 const activePage=Math.min(page,pageCount-1);

 const visible=filtered.slice(
  activePage*pageSize,(activePage+1)*pageSize
 );

 const selectedRows=filtered.filter(row=>selected.has(row));

 useEffect(()=>{
  setSelected(new Set());
  setDetail(null);
 },[rows]);

 function change(key:keyof Filters,value:string){

  setFilters(previous=>({...previous,[key]:value}));
  setPage(0);
  setSelected(new Set());
  setDetail(null);
  setNotice('');

 }


 function validPeriodDate(value:unknown):string{

  if(typeof value!=='string'||
     !/^\d{4}-\d{2}-\d{2}$/.test(value)){
   return '';
  }

  const date=new Date(value+'T00:00:00Z');

  if(!Number.isFinite(date.getTime()))return '';

  return date.toISOString().slice(0,10)===value
   ?value:'';

 }

 function applySharedPeriod(){

  try{

   const period=JSON.parse(
    sessionStorage.getItem(
     'walkify:reporting-period:v1'
    )||'{}'
   );

   const from=validPeriodDate(period.from);
   const to=validPeriodDate(period.to);

   if(from&&to&&from>to){

    setNotice('Invalid shared reporting period.');
    return;

   }

   setFilters(previous=>({
    ...previous,from,to
   }));

   setPage(0);
   setSelected(new Set());
   setDetail(null);

   setNotice('Shared reporting period applied.');

  }catch{

   setNotice('Shared reporting period unavailable.');

  }

 }

 function publishSharedPeriod(clear=false){

  const period=clear
   ?{from:'',to:''}
   :{
    from:validPeriodDate(filters.from),
    to:validPeriodDate(filters.to)
   };

  if(period.from&&period.to&&
     period.from>period.to){

   setNotice('Start date must precede end date.');
   return;

  }

  try{

   sessionStorage.setItem(
    'walkify:reporting-period:v1',
    JSON.stringify(period)
   );

   window.dispatchEvent(
    new CustomEvent(
     'walkify:reporting-period-changed',
     {detail:period}
    )
   );

   if(clear){

    setFilters(previous=>({
     ...previous,from:'',to:''
    }));

    setPage(0);
    setSelected(new Set());
    setDetail(null);

   }

   setNotice(clear
    ?'Shared reporting period cleared.'
    :'Current dates shared with compatible tables.'
   );

  }catch{

   setNotice('Session storage unavailable.');

  }

 }

 function save(){

  if(filters.from&&filters.to&&
     filters.from>filters.to){

   setNotice('Start date must precede end date.');
   return;

  }

  try{
   // Persist only non-free-text filter preferences.
   localStorage.setItem(storageKey,JSON.stringify({
    from:validPeriodDate(filters.from),
    to:validPeriodDate(filters.to)
   }));
   setNotice('Date preferences saved on this browser.');
  }catch{
   setNotice('Browser storage is unavailable.');
  }

 }

 function restore(){

  try{

   const raw=localStorage.getItem(storageKey);

   if(!raw){
    setNotice('No saved preferences for this table.');
    return;
   }

   const value=JSON.parse(raw);

   const from=validPeriodDate(value.from);
   const to=validPeriodDate(value.to);

   if(from&&to&&from>to){

    setNotice('Saved date range is invalid.');
    return;

   }

   setFilters({
    ...blankFilters(),
    from:validPeriodDate(value.from),
    to:validPeriodDate(value.to)
   });

   setPage(0);
   setSelected(new Set());
   setDetail(null);
   setNotice('Saved date preferences restored.');

  }catch{
   setNotice('Saved preferences could not be restored.');
  }

 }

 function exportSelected(){

  setNotice('Explicit export permission is required.');

 }

 if(!rows.length)return <EmptyState/>;

 return <div className="wf-enterprise-table">

  {dateKey&&
   <div className="wf-enterprise-period">

    <div>

     <strong>Shared reporting period</strong>

     <small>
      Synchronize dates with compatible operational tables.
     </small>

    </div>

    <button
     type="button"
     className="secondary"
     onClick={applySharedPeriod}
    >
     Apply shared dates
    </button>

    <button
     type="button"
     className="secondary"
     onClick={()=>publishSharedPeriod()}
    >
     Share current dates
    </button>

    <button
     type="button"
     className="secondary"
     onClick={()=>publishSharedPeriod(true)}
    >
     Clear shared dates
    </button>

   </div>
  }

  <div className="wf-table-toolbar">

   <input
    aria-label="Search table"
    placeholder="Search records..."
    value={filters.query}
    onChange={event=>change('query',event.target.value)}
   />

   {statusKey&&
    <select
     aria-label="Filter status"
     value={filters.status}
     onChange={event=>change('status',event.target.value)}
    >
     <option value="">All statuses</option>
     {statuses.map(value=>
      <option key={value}>{value}</option>
     )}
    </select>
   }

   {locationKey&&
    <select
     aria-label="Filter location"
     value={filters.location}
     onChange={event=>change('location',event.target.value)}
    >
     <option value="">All locations</option>
     {locations.map(value=>
      <option key={value}>{value}</option>
     )}
    </select>
   }

   {dateKey&&
    <>
     <label>From
      <input
       type="date"
       value={filters.from}
       onChange={event=>change('from',event.target.value)}
      />
     </label>
     <label>To
      <input
       type="date"
       value={filters.to}
       onChange={event=>change('to',event.target.value)}
      />
     </label>
    </>
   }

   <button
    type="button"
    className="secondary"
    onClick={()=>{
     setFilters(blankFilters());
     setPage(0);
     setSelected(new Set());
     setDetail(null);
     setNotice('');
    }}
   >Clear filters</button>

   <button
    type="button"
    className="secondary"
    onClick={save}
   >Save preferences</button>

   <button
    type="button"
    className="secondary"
    onClick={restore}
   >Restore preferences</button>

  </div>

  {notice&&<p role="status" className="muted">{notice}</p>}

  <div className="wf-table-summary">

   <span>
    {filtered.length} of {rows.length} loaded records
   </span>

   <span className="wf-export-restricted">
 CSV export requires explicit export permission.
</span>

  </div>

  {!filtered.length?

   <EmptyState
    title="No matching records"
    description="Change or clear the current filters."
   />

  :

   <div className="tablewrap">

    <table>

     <thead>

      <tr>

       <th>
        <input
         type="checkbox"
         aria-label="Select all records on this page"
         checked={visible.length>0&&
          visible.every(row=>selected.has(row))}
         onChange={event=>{

          const checked=event.target.checked;

          setSelected(previous=>{

           const next=new Set(previous);

           visible.forEach(row=>
            checked?next.add(row):next.delete(row)
           );

           return next;

          });

         }}
        />
       </th>

       {keys.map(key=>
        <th key={key}>{label(key)}</th>
       )}

       <th>Details</th>

      </tr>

     </thead>

     <tbody>

      {visible.map((row,index)=>

       <tr key={activePage*pageSize+index}>

        <td>
         <input
          type="checkbox"
          aria-label={'Select record '+(activePage*pageSize+index+1)}
          checked={selected.has(row)}
          onChange={event=>{

           const checked=event.target.checked;

           setSelected(previous=>{

            const next=new Set(previous);

            if(checked)next.add(row);
            else next.delete(row);

            return next;

           });

          }}
         />
        </td>

        {keys.map(key=>

         <td key={key}>
          {/status$/i.test(key)
           ?<StatusBadge status={row[key]}/>
           :String(row[key]??'â€”')}
         </td>

        )}

        <td>
         <button
          type="button"
          className="secondary"
          onClick={()=>setDetail(row)}
         >View</button>
        </td>

       </tr>

      )}

     </tbody>

    </table>

   </div>

  }

  <div className="wf-table-pagination">

   <label>Rows per page
    <select
     value={pageSize}
     onChange={event=>{
      setPageSize(Number(event.target.value));
      setPage(0);
     }}
    >
     {[25,50,100].map(value=>
      <option key={value}>{value}</option>
     )}
    </select>
   </label>

   <span>Page {activePage+1} of {pageCount}</span>

   <button
    type="button"
    className="secondary"
    disabled={activePage===0}
    onClick={()=>setPage(activePage-1)}
   >Previous</button>

   <button
    type="button"
    className="secondary"
    disabled={activePage+1>=pageCount}
    onClick={()=>setPage(activePage+1)}
   >Next</button>

  </div>

  {detail&&rows.includes(detail)&&
   <RecordDrawer
    title="Record details"
    row={Object.fromEntries(
     keys.map(key=>[key,detail[key]])
    )}
    onClose={()=>setDetail(null)}
   />
  }

 </div>;

}