'use client';

// R15D2_CORRECTED_OPERATIONAL_TABLE

import React,{
 useState,useMemo,useEffect,useRef,
 isValidElement,type ReactNode
} from 'react';

type Props={
 headers:string[];
 rows:ReactNode[][];
 scope:string;
};

type Filters={
 query:string;
 status:string;
 location:string;
 from:string;
 to:string;
 size:number;
};

const defaults:Filters={
 query:'',
 status:'',
 location:'',
 from:'',
 to:'',
 size:25
};

// R15D4_SHARED_REPORTING_PERIOD

type ReportingPeriod={
 from:string;
 to:string;
};

const periodKey='walkify:reporting-period:v1';
const periodEvent='walkify:reporting-period-changed';

function normalizePeriod(value:unknown):ReportingPeriod{

 if(!value||typeof value!=='object'){
  return {from:'',to:''};
 }

 const input=value as Partial<ReportingPeriod>;

 const from=typeof input.from==='string'
  ?dateKey(input.from):'';

 const to=typeof input.to==='string'
  ?dateKey(input.to):'';

 if(from&&to&&from>to){
  return {from:'',to:''};
 }

 return {from,to};

}

function readPeriod():ReportingPeriod{

 try{

  return normalizePeriod(JSON.parse(
   sessionStorage.getItem(periodKey)||'{}'
  ));

 }catch{

  return {from:'',to:''};

 }

}

function publishPeriod(period:ReportingPeriod){

 const safe=normalizePeriod(period);

 try{

  sessionStorage.setItem(
   periodKey,JSON.stringify(safe)
  );

 }catch{}

 window.dispatchEvent(
  new CustomEvent(periodEvent,{detail:safe})
 );

}

function cellText(value:ReactNode):string{

 if(value===null||value===undefined)return '';

 if(typeof value==='string'||
    typeof value==='number'||
    typeof value==='bigint'){
  return String(value);
 }

 if(Array.isArray(value)){
  return value.map(cellText).join(' ');
 }

 if(isValidElement(value)){

  const props=value.props as {
   children?:ReactNode;
   type?:string;
  };

  if(typeof value.type!=='string')return '';

  if([
   'button','input','select','textarea','form'
  ].includes(value.type))return '';

  return cellText(props.children);

 }

 return '';

}

function actionCell(header:string){

 return /^(actions?|operations?|controls?|manage|select|decision|approval)$/i
  .test(header.trim());

}

function dateKey(value:string){

 const match=value.trim().match(
  /^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/
 );

 if(!match)return '';

 const key=match[1]+'-'+match[2]+'-'+match[3];
 const date=new Date(key+'T00:00:00Z');

 if(!Number.isFinite(date.getTime()))return '';

 return date.toISOString().slice(0,10)===key?key:'';

}

function csvCell(value:string){

 let safe=value;

 if(/^[\s\uFEFF]*[=+\-@]/.test(safe)||
    /^[\t\r\n]/.test(safe)){
  safe="'"+safe;
 }

 return '"'+safe.replace(/"/g,'""')+'"';

}

function statusTone(value:string){

 const status=value.trim().toUpperCase()
  .replace(/[\s-]+/g,'_');

 if([
  'APPROVED','POSTED','PAID','COMPLETED',
  'ACTIVE','RECEIVED','DELIVERED','SETTLED'
 ].includes(status))return 'success';

 if([
  'PENDING','SUBMITTED','DRAFT','REQUESTED',
  'PARTIALLY_RECEIVED','PARTIALLY_PAID',
  'QC_PENDING','UNDER_REVIEW'
 ].includes(status))return 'warning';

 if([
  'REJECTED','CANCELLED','FAILED',
  'BLOCKED','VOIDED','OVERDUE','INACTIVE'
 ].includes(status))return 'danger';

 if([
  'ISSUED','DISPATCHED','PROCESSING',
  'QC_COMPLETE'
 ].includes(status))return 'info';

 return 'neutral';

}

export default function OperationalTable({
 headers,rows,scope
}:Props){

 const [filters,setFilters]=useState<Filters>(defaults);
 const [page,setPage]=useState(0);

 const [sharedPeriod,setSharedPeriod]=
  useState<ReportingPeriod>({from:'',to:''});

 const [useSharedPeriod,setUseSharedPeriod]=
  useState(false);
 const [selected,setSelected]=useState<Set<number>>(
  ()=>new Set()
 );
 const [detail,setDetail]=useState<number|null>(null);
 const [notice,setNotice]=useState('');
 const dialog=useRef<HTMLDialogElement>(null);
 const previousRows=useRef(rows);

 const recordsCurrent=previousRows.current===rows;

 const storageKey=
  'walkify:operational-table:v2:'+
  scope+':'+headers.join('|');

 const statusIndex=headers.findIndex(
  h=>/^(status|state)$/i.test(h.trim())
 );

 const locationIndex=headers.findIndex(
  h=>/^(location|branch|warehouse|destination|source)( name| code)?$/i
   .test(h.trim())
 );

 const dateIndex=headers.findIndex(
  h=>/^(date|created|created at|order date|invoice date|receipt date|payment date|business date|received at)$/i
   .test(h.trim())
 );

 const data=useMemo(()=>rows.map((row,index)=>({

  index,
  cells:row.map((cell,i)=>
   actionCell(headers[i]||'')?'':cellText(cell)
  )

 })),[rows,headers]);

 const statuses=useMemo(()=>statusIndex<0?[]:
  Array.from(new Set(
   data.map(row=>row.cells[statusIndex])
    .filter(Boolean)
  )).sort(),[data,statusIndex]);

 const locations=useMemo(()=>locationIndex<0?[]:
  Array.from(new Set(
   data.map(row=>row.cells[locationIndex])
    .filter(Boolean)
  )).sort(),[data,locationIndex]);

 const supportsDate=dateIndex>=0&&data.some(
  row=>!!dateKey(row.cells[dateIndex]||'')
 );

 useEffect(()=>{

  setSharedPeriod(readPeriod());

  const receive=(event:Event)=>{

   const update=event as CustomEvent<ReportingPeriod>;

   setSharedPeriod(normalizePeriod(update.detail));

  };

  window.addEventListener(periodEvent,receive);

  return ()=>window.removeEventListener(
   periodEvent,receive
  );

 },[]);

 useEffect(()=>{

  if(!useSharedPeriod||!supportsDate)return;

  setFilters(current=>({

   ...current,
   from:sharedPeriod.from,
   to:sharedPeriod.to

  }));

  setPage(0);
  setSelected(new Set());
  setDetail(null);

 },[
  useSharedPeriod,
  supportsDate,
  sharedPeriod.from,
  sharedPeriod.to
 ]);

 function applySharedPeriod(){

  if(filters.from&&filters.to&&
     filters.from>filters.to){

   setNotice('Invalid reporting period.');
   return;

  }

  const period=normalizePeriod({
   from:filters.from,
   to:filters.to
  });

  setSharedPeriod(period);
  setUseSharedPeriod(true);
  publishPeriod(period);

  setNotice('Shared reporting period updated.');

 }

 function clearSharedPeriod(){

  const period={from:'',to:''};

  setSharedPeriod(period);
  publishPeriod(period);

  setNotice('Shared reporting period cleared.');

 }

 useEffect(()=>{

  setFilters({...defaults});
  setPage(0);
  setSelected(new Set());
  setDetail(null);
  setNotice('');

  try{

   localStorage.removeItem(
    storageKey.replace(
     'walkify:operational-table:v2:',
     'walkify:operational-table:v1:'
    )
   );

   const raw=localStorage.getItem(storageKey);
   if(!raw)return;

   const saved=JSON.parse(raw);

   setFilters({
    query:'',
    status:'',
    location:'',
    from:typeof saved.from==='string'?dateKey(saved.from):'',
    to:typeof saved.to==='string'?dateKey(saved.to):'',
    size:[10,25,50,100].includes(saved.size)?saved.size:25
   });

  }catch{}

 },[storageKey]);

 // Invalidate positional selections when records change.
 useEffect(()=>{

  if(previousRows.current!==rows){

   previousRows.current=rows;
   setSelected(new Set());
   setDetail(null);

  }

 },[rows]);

 const filtered=useMemo(()=>{

  const term=filters.query.trim().toLowerCase();

  return data.filter(row=>{

   if(term&&!row.cells.some(
    cell=>cell.toLowerCase().includes(term)
   ))return false;

   if(statusIndex>=0&&filters.status&&
      row.cells[statusIndex]!==filters.status){
    return false;
   }

   if(locationIndex>=0&&filters.location&&
      row.cells[locationIndex]!==filters.location){
    return false;
   }

   if(supportsDate&&(filters.from||filters.to)){

    const date=dateKey(row.cells[dateIndex]||'');

    if(!date)return false;
    if(filters.from&&date<filters.from)return false;
    if(filters.to&&date>filters.to)return false;

   }

   return true;

  });

 },[
  data,filters,statusIndex,
  locationIndex,dateIndex,supportsDate
 ]);

 const pageCount=Math.max(
  1,Math.ceil(filtered.length/filters.size)
 );

 const currentPage=Math.min(page,pageCount-1);

 const visible=filtered.slice(
  currentPage*filters.size,
  (currentPage+1)*filters.size
 );

 const allVisible=visible.length>0&&
  visible.every(row=>selected.has(row.index));

 function change<K extends keyof Filters>(
  key:K,value:Filters[K]
 ){

  if(key==='from'||key==='to'){
   setUseSharedPeriod(false);
  }

  setFilters(current=>({...current,[key]:value}));
  setPage(0);
  setSelected(new Set());
  setDetail(null);
  setNotice('');

 }

 function toggle(index:number){

  setSelected(current=>{

   const next=new Set(current);

   if(next.has(index))next.delete(index);
   else next.add(index);

   return next;

  });

 }

 function toggleVisible(){

  setSelected(current=>{

   const next=new Set(current);

   visible.forEach(row=>{

    if(allVisible)next.delete(row.index);
    else next.add(row.index);

   });

   return next;

  });

 }

 function saveFilters(){

  try{

   localStorage.setItem(
    storageKey,
    JSON.stringify({
     from:filters.from,
     to:filters.to,
     size:filters.size
    })
   );
   setNotice('Date and page-size preferences saved.');

  }catch{

   setNotice('Browser storage is unavailable.');

  }

 }

 function resetFilters(){

  setUseSharedPeriod(false);
  setFilters({...defaults});
  setPage(0);
  setSelected(new Set());
  setDetail(null);

  try{localStorage.removeItem(storageKey);}
  catch{}

  setNotice('Filters cleared.');

 }

 function exportSelected(){

  setNotice('Explicit export permission is required.');

 }

 const inspected=detail===null||!recordsCurrent
  ?undefined
  :data.find(row=>row.index===detail);

 useEffect(()=>{

  const element=dialog.current;

  if(inspected&&element&&!element.open){
   element.showModal();
  }else if(!inspected&&element?.open){
   element.close();
  }

 },[inspected]);

 return <section className="wf-operational-table">

  <div className="wf-op-toolbar">

   <input
    type="search"
    aria-label="Search table records"
    placeholder="Search records..."
    value={filters.query}
    onChange={event=>change('query',event.target.value)}
   />

   {statusIndex>=0&&
    <select
     aria-label="Filter by status"
     value={filters.status}
     onChange={event=>change('status',event.target.value)}
    >
     <option value="">All statuses</option>
     {statuses.map(status=>
      <option key={status}>{status}</option>
     )}
    </select>
   }

   {locationIndex>=0&&
    <select
     aria-label="Filter by location"
     value={filters.location}
     onChange={event=>change('location',event.target.value)}
    >
     <option value="">All locations</option>
     {locations.map(location=>
      <option key={location}>{location}</option>
     )}
    </select>
   }

   {supportsDate&&
    <>
     <label>
      From
      <input
       type="date"
       value={filters.from}
       max={filters.to||undefined}
       onChange={event=>change('from',event.target.value)}
      />
     </label>

     <label>
      To
      <input
       type="date"
       value={filters.to}
       min={filters.from||undefined}
       onChange={event=>change('to',event.target.value)}
      />
     </label>
    </>
   }

   <button type="button" onClick={saveFilters}>
    Save filters
   </button>

   <button type="button" onClick={resetFilters}>
    Reset
   </button>

  </div>

  {supportsDate&&
   <div className="wf-shared-period">

    <div className="wf-shared-period-heading">

     <strong>Shared reporting period</strong>

     <small>
      {sharedPeriod.from||'Any start date'}
      {' - '}
      {sharedPeriod.to||'Any end date'}
     </small>

    </div>

    <label>

     <input
      type="checkbox"
      checked={useSharedPeriod}
      onChange={event=>{

       if(event.target.checked){
        setSharedPeriod(readPeriod());
       }

       setUseSharedPeriod(event.target.checked);

      }}
     />

     Use shared period

    </label>

    <button
     type="button"
     onClick={applySharedPeriod}
    >
     Share current dates
    </button>

    <button
     type="button"
     onClick={clearSharedPeriod}
    >
     Clear shared dates
    </button>

   </div>
  }

  <div className="wf-op-summary">

   <span>
    {filtered.length} of {rows.length} records
    {selected.size>0?' / '+selected.size+' selected':''}
   </span>

   <span className="wf-export-restricted">
 CSV export requires explicit export permission.
</span>

  </div>

  {notice&&
   <p className="wf-op-notice" role="status">
    {notice}
   </p>
  }

  <div className="wf-op-overflow">

   <table>

    <thead>
     <tr>

      <th>
       <input
        type="checkbox"
        aria-label="Select visible records"
        checked={allVisible}
        disabled={!visible.length}
        onChange={toggleVisible}
       />
      </th>

      {headers.map((header,index)=>
       <th key={index}>{header}</th>
      )}

      <th>Details</th>

     </tr>
    </thead>

    <tbody>

     {visible.map(record=>

      <tr key={record.index}>

       <td>
        <input
         type="checkbox"
         aria-label={'Select record '+(record.index+1)}
         checked={selected.has(record.index)}
         onChange={()=>toggle(record.index)}
        />
       </td>

       {rows[record.index].map((cell,index)=>

        <td key={index}>

         {index===statusIndex&&
          typeof cell==='string'
          ?<span className={
            'wf-op-status wf-op-'+statusTone(cell)
           }>
            {cell}
           </span>
          :cell}

        </td>

       )}

       <td>
        <button
         type="button"
         onClick={()=>setDetail(record.index)}
        >
         View
        </button>
       </td>

      </tr>

     )}

    </tbody>

   </table>

   {!visible.length&&
    <div className="wf-op-empty">

     <strong>No matching records</strong>

     <span>
      {rows.length
       ?'Adjust the filters to see more records.'
       :'No records are currently available.'}
     </span>

    </div>
   }

  </div>

  <div className="wf-op-pagination">

   <label>

    Rows per page

    <select
     value={filters.size}
     onChange={event=>change(
      'size',Number(event.target.value)
     )}
    >
     {[10,25,50,100].map(size=>
      <option key={size} value={size}>{size}</option>
     )}
    </select>

   </label>

   <button
    type="button"
    disabled={currentPage===0}
    onClick={()=>setPage(currentPage-1)}
   >
    Previous
   </button>

   <span>Page {currentPage+1} of {pageCount}</span>

   <button
    type="button"
    disabled={currentPage+1>=pageCount}
    onClick={()=>setPage(currentPage+1)}
   >
    Next
   </button>

  </div>

  <dialog
   ref={dialog}
   className="wf-op-drawer"
   aria-label="Record details"
   onCancel={()=>setDetail(null)}
   onClose={()=>setDetail(null)}
  >

   {inspected&&
    <div className="wf-op-drawer-content">

     <div className="wf-op-drawer-header">

      <div>
       <small>WALKIFY RECORD</small>
       <h2>Record details</h2>
      </div>

      <button
       type="button"
       onClick={()=>setDetail(null)}
      >
       Close
      </button>

     </div>

     <dl>

      {headers.map((header,index)=>

       !actionCell(header)&&
       <div key={index}>

        <dt>{header}</dt>

        <dd>
         {inspected.cells[index]||'Unavailable'}
        </dd>

       </div>

      )}

     </dl>

    </div>
   }

  </dialog>

 </section>;

}