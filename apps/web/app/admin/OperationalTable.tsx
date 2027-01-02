
'use client';

// R15U3_OPERATIONAL_REGISTER

import {RecordWorkspace} from './RecordWorkspace';
import ui from './record-workspace.module.css';
import React,{
 useState,useMemo,useEffect,useRef,
 isValidElement,type ReactNode
} from 'react';

type Props={
 headers:string[];
 rows:ReactNode[][];
 scope:string;
 mode?:'full'|'presentation';
 dateColumn?:number;
 sourceDates?:string[];
};

type Filters={
 query:string;
 status:string;
 location:string;
 from:string;
 to:string;
 size:number;
};

type Sort={
 index:number;
 direction:'asc'|'desc';
};

type Period={from:string;to:string};

const defaults:Filters={
 query:'',status:'',location:'',
 from:'',to:'',size:25
};

const periodKey='walkify:reporting-period:v1';
const periodEvent='walkify:reporting-period-changed';

const collator=new Intl.Collator(
 'en-PK',{numeric:true,sensitivity:'base'}
);

// Never persisted. Only compatible, loaded location IDs apply.
let sharedLocationId='';

export function clearSharedOperationalLocation(){
 sharedLocationId='';
}

function dateKey(value:unknown):string{

 if(typeof value!=='string')return '';

 const match=value.trim().match(
  /^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/
 );

 if(!match)return '';

 const key=match[1]+'-'+match[2]+'-'+match[3];
 const date=new Date(key+'T00:00:00Z');

 return Number.isFinite(date.getTime())&&
  date.toISOString().slice(0,10)===key
   ?key:'';

}

function normalizePeriod(value:unknown):Period{

 if(!value||typeof value!=='object'){
  return {from:'',to:''};
 }

 const input=value as Partial<Period>;

 const from=dateKey(input.from);
 const to=dateKey(input.to);

 return from&&to&&from>to
  ?{from:'',to:''}
  :{from,to};

}

function readPeriod():Period{

 try{
  return normalizePeriod(JSON.parse(
   sessionStorage.getItem(periodKey)||'{}'
  ));
 }catch{
  return {from:'',to:''};
 }

}

function publishPeriod(period:Period){

 const safe=normalizePeriod(period);

 try{
  sessionStorage.setItem(periodKey,JSON.stringify(safe));
 }catch{}

 window.dispatchEvent(
  new CustomEvent(periodEvent,{detail:safe})
 );

}

function actionHeader(header:string){

 return /^(actions?|operations?|controls?|manage|select|decision|approval|evidence)$/i
  .test(header.trim());

}

function interactiveCell(value:ReactNode):boolean{

 if(Array.isArray(value)){
  return value.some(interactiveCell);
 }

 if(!isValidElement(value))return false;

 const children=(value.props as {
  children?:ReactNode
 }).children;

 if(value.type===React.Fragment){
  return interactiveCell(children);
 }

 if(typeof value.type!=='string')return true;

 if([
  'button','input','select','textarea','form','a'
 ].includes(value.type))return true;

 return interactiveCell(children);

}

function cellText(value:ReactNode):string{

 if(value===null||value===undefined)return '';

 if([
  'string','number','bigint','boolean'
 ].includes(typeof value)){
  return String(value);
 }

 if(Array.isArray(value)){
  return value.map(cellText).join(' ');
 }

 if(isValidElement(value)){

  if(interactiveCell(value))return '';

  const props=value.props as {
   children?:ReactNode
  };

  return cellText(props.children);

 }

 return '';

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
  'REJECTED','CANCELLED','FAILED','BLOCKED',
  'VOIDED','OVERDUE','INACTIVE'
 ].includes(status))return 'danger';

 if([
  'ISSUED','DISPATCHED','PROCESSING','QC_COMPLETE'
 ].includes(status))return 'info';

 return 'neutral';

}

function numericValue(value:string):number|null{

 const clean=value.trim()
  .replace(/^PKR\s*/i,'')
  .replace(/,/g,'');

 if(!/^[+-]?\d+(?:\.\d+)?$/.test(clean)){
  return null;
 }

 const number=Number(clean);

 return Number.isFinite(number)?number:null;

}

function compare(
 header:string,
 a:string,
 b:string,
 direction:'asc'|'desc'
){

 // Keep missing values at the end in either direction.
 const missing=(v:string)=>
  !v.trim()||v==='-'||v==='Unavailable';

 if(missing(a)||missing(b)){
  return missing(a)===missing(b)
   ?0:missing(a)?1:-1;
 }

 let result:number;

 if(/amount|total|price|cost|salary|earning|deduction|contribution|balance|quantity|qty|units|hours|days|variance|count|gross|net|paisa|debit|credit/i.test(header)){

  const x=numericValue(a);
  const y=numericValue(b);

  result=x!==null&&y!==null
   ?x-y:collator.compare(a,b);

 }else{

  result=collator.compare(a,b);

 }

 return direction==='asc'?result:-result;

}

export default function OperationalTable({
 headers,rows,scope,
 mode='full',
 dateColumn,
 sourceDates
}:Props){

 const full=mode==='full';

 const [r30Compact,setR30Compact]=useState(false);

 useEffect(()=>{

  function syncDensity(){
   try{
    setR30Compact(
     localStorage.getItem('walkify:r30:density')==='compact'
    );
   }catch{}
  }

  syncDensity();

  window.addEventListener(
   'walkify-r30-density',
   syncDensity
  );

  return ()=>window.removeEventListener(
   'walkify-r30-density',
   syncDensity
  );

 },[]);

 function r30ChangeDensity(){

  const next=!r30Compact;

  setR30Compact(next);

  try{
   localStorage.setItem(
    'walkify:r30:density',
    next?'compact':'comfortable'
   );

   window.dispatchEvent(
    new Event('walkify-r30-density')
   );
  }catch{}
 }

 const [filters,setFilters]=useState<Filters>(defaults);
 const [page,setPage]=useState(0);
 const [sort,setSort]=useState<Sort|null>(null);
 const [hidden,setHidden]=useState<number[]>([]);
 const [selected,setSelected]=useState<Set<number>>(
  ()=>new Set()
 );
 const [detail,setDetail]=useState<number|null>(null);
 const [notice,setNotice]=useState('');
 const [settingsOpen,setSettingsOpen]=useState(false);

 const [period,setPeriod]=useState<Period>({
  from:'',to:''
 });

 const [useSharedPeriod,setUseSharedPeriod]=useState(false);

 const previousRows=useRef(rows);
 const dialog=useRef<HTMLDialogElement>(null);

 const recordsCurrent=previousRows.current===rows;

 const storageKey=
  'walkify:operational-table:v2:'+
  scope+':'+headers.join('|');

 const locked=useMemo(()=>headers.map((header,index)=>

  actionHeader(header)||
  rows.some(row=>interactiveCell(row[index]))

 ),[headers,rows]);

 const data=useMemo(()=>rows.map((row,index)=>({
  index,
  cells:headers.map((header,column)=>
   actionHeader(header)?'':cellText(row[column])
  )
 })),[rows,headers]);

 const statusIndex=headers.findIndex(h=>
  /^(status|state)$/i.test(h.trim())
 );

 const locationIndex=headers.findIndex(h=>
  /^(location|branch|warehouse|destination|source)(\s*(name|code|id))?$/i
   .test(h.trim())
 );

 const dateIndex=
  typeof dateColumn==='number'
   ?dateColumn
   :headers.findIndex(h=>
    /^(date|created|created at|order date|invoice date|receipt date|payment date|business date|received at|transaction date|posted at|occurred at|work date|event date|joining date)$/i
     .test(h.trim())
   );

 const sourceDate=(row:typeof data[number])=>
  dateKey(
   sourceDates?.[row.index]||
   row.cells[dateIndex]||''
  );

 const supportsDate=
  full&&dateIndex>=0&&
  data.some(row=>Boolean(sourceDate(row)));

 const options=(index:number)=>index<0?[]:
  [...new Set(
   data.map(row=>row.cells[index]).filter(Boolean)
  )].sort(collator.compare);

 const statuses=options(statusIndex);
 const locations=options(locationIndex);

 const canonicalLocation=
  locationIndex>=0&&
  /^(location|branch|warehouse)\s*id$/i
   .test(headers[locationIndex].trim());

 const visibleColumns=headers.map((_,i)=>i)
  .filter(i=>locked[i]||!hidden.includes(i));

 const effectiveColumns=visibleColumns.length
  ?visibleColumns:headers.map((_,i)=>i);

 const safeSort=sort&&
  sort.index>=0&&
  sort.index<headers.length&&
  !locked[sort.index]
   ?sort:null;

 function invalidateSelection(){
  setSelected(new Set());
  setDetail(null);
 }

 useEffect(()=>{

  if(previousRows.current!==rows){

   previousRows.current=rows;
   invalidateSelection();

  }

 },[rows]);

 useEffect(()=>{

  setFilters({...defaults});
  setPage(0);
  setSort(null);
  setHidden([]);
  setUseSharedPeriod(false);
  invalidateSelection();
  setNotice('');

  try{

   localStorage.removeItem(
    storageKey.replace(
     'walkify:operational-table:v2:',
     'walkify:operational-table:v1:'
    )
   );

   const saved=JSON.parse(
    localStorage.getItem(storageKey)||'{}'
   );

   const range=normalizePeriod(saved);

   setFilters({
    ...defaults,
    from:full?range.from:'',
    to:full?range.to:'',
    size:[10,25,50,100].includes(saved.size)
     ?saved.size:25
   });

   if(
    Number.isInteger(saved.sort?.index)&&
    saved.sort.index>=0&&
    saved.sort.index<headers.length&&
    ['asc','desc'].includes(saved.sort.direction)
   ){
    setSort(saved.sort);
   }

   if(Array.isArray(saved.hidden)){

    const valid:number[]=[
     ...new Set<number>(
      saved.hidden.filter((i:unknown)=>
       typeof i==='number'&&
       Number.isInteger(i)&&
       i>=0&&i<headers.length
      )
     )
    ];

    if(valid.length<headers.length){
     setHidden(valid);
    }

   }

  }catch{}

 },[storageKey,full]);

 useEffect(()=>{

  setPeriod(readPeriod());

  const receive=(event:Event)=>{
   setPeriod(normalizePeriod(
    (event as CustomEvent<Period>).detail
   ));
  };

  window.addEventListener(periodEvent,receive);

  return ()=>window.removeEventListener(
   periodEvent,receive
  );

 },[]);

 useEffect(()=>{

  if(!useSharedPeriod||!supportsDate)return;

  setFilters(previous=>({
   ...previous,
   from:period.from,to:period.to
  }));

  setPage(0);
  invalidateSelection();

 },[
  useSharedPeriod,supportsDate,period.from,period.to
 ]);

 const filtered=useMemo(()=>{

  const query=filters.query.trim().toLowerCase();

  const result=data.filter(row=>{

   if(!full)return true;

   if(query&&!row.cells.some(cell=>
    cell.toLowerCase().includes(query)
   ))return false;

   if(filters.status&&statusIndex>=0&&
      row.cells[statusIndex]!==filters.status){
    return false;
   }

   if(filters.location&&locationIndex>=0&&
      row.cells[locationIndex]!==filters.location){
    return false;
   }

   if(supportsDate&&(filters.from||filters.to)){

    const date=sourceDate(row);

    if(!date||
       (filters.from&&date<filters.from)||
       (filters.to&&date>filters.to)){
     return false;
    }

   }

   return true;

  });

  if(safeSort){

   result.sort((a,b)=>{

    const index=safeSort.index;

    const first=index===dateIndex
     ?sourceDate(a)||a.cells[index]
     :a.cells[index];

    const second=index===dateIndex
     ?sourceDate(b)||b.cells[index]
     :b.cells[index];

    return compare(
     headers[index],
     first,
     second,
     safeSort.direction
    )||a.index-b.index;

   });

  }

  return result;

 },[
  data,filters,full,statusIndex,locationIndex,
  supportsDate,dateIndex,sourceDates,headers,
  safeSort?.index,safeSort?.direction
 ]);

 const pageCount=Math.max(
  1,Math.ceil(filtered.length/filters.size)
 );

 const activePage=Math.min(page,pageCount-1);

 const visible=filtered.slice(
  activePage*filters.size,
  (activePage+1)*filters.size
 );

 const activeSelection=recordsCurrent?selected:new Set<number>();

 const allVisible=visible.length>0&&
  visible.every(row=>activeSelection.has(row.index));

 function change<K extends keyof Filters>(
  key:K,value:Filters[K]
 ){

  if(key==='from'||key==='to'){
   setUseSharedPeriod(false);
  }

  setFilters(previous=>({...previous,[key]:value}));
  setPage(0);
  invalidateSelection();
  setNotice('');

 }

 function changeSort(index:number){

  if(locked[index])return;

  setSort(previous=>
   previous?.index===index
    ?previous.direction==='asc'
     ?{index,direction:'desc'}
     :null
    :{index,direction:'asc'}
  );

  setPage(0);
  invalidateSelection();

 }

 function toggleColumn(index:number){

  if(locked[index])return;

  if(!hidden.includes(index)&&
     effectiveColumns.length<=1)return;

  setHidden(previous=>
   previous.includes(index)
    ?previous.filter(value=>value!==index)
    :[...previous,index]
  );

  invalidateSelection();

 }

 function savePreferences(){

  if(filters.from&&filters.to&&
     filters.from>filters.to){

   setNotice('Invalid reporting period.');
   return;

  }

  try{

   // No search text, location IDs, record IDs, or row data.
   localStorage.setItem(storageKey,JSON.stringify({
    from:full?dateKey(filters.from):'',
    to:full?dateKey(filters.to):'',
    size:filters.size,
    sort:safeSort,
    hidden
   }));

   setNotice('Display preferences saved.');

  }catch{
   setNotice('Browser storage unavailable.');
  }

 }

 const hasFilters=full&&!!(filters.query||filters.status||filters.location||filters.from||filters.to||useSharedPeriod);
 function clearFilters(){
  setUseSharedPeriod(false);
  setFilters(old=>({...defaults,size:old.size}));
  setPage(0);
  invalidateSelection();
  setNotice('Filters and row selection cleared for this table. Saved preferences are unchanged.');
 }

 function reset(){

  setFilters({...defaults});
  setPage(0);
  setSort(null);
  setHidden([]);
  setUseSharedPeriod(false);
  invalidateSelection();

  try{localStorage.removeItem(storageKey);}
  catch{}

  setNotice('Table display reset.');

 }

 function shareLocation(){

  if(!canonicalLocation||
     !filters.location||
     !locations.includes(filters.location)){

   setNotice('Select a loaded location ID first.');
   return;

  }

  sharedLocationId=filters.location;

  setNotice('Location shared with compatible registers.');

 }

 function applyLocation(){

  if(!canonicalLocation||!sharedLocationId||
     !locations.includes(sharedLocationId)){

   setNotice(
    'Shared location unavailable in this loaded register.'
   );

   return;

  }

  change('location',sharedLocationId);
  setNotice('Shared location applied.');

 }

 const inspected=
  detail===null||!recordsCurrent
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

 return <section className={
  'wf-operational-table'+
  (r30Compact?' wf-r30-compact':'')
 }>

  <div className="wf-op-toolbar">

   {full&&<>

    <input type="search"
     aria-label="Search loaded records"
     placeholder="Search records..."
     value={filters.query}
     onChange={e=>change('query',e.target.value)}
    />

    {statusIndex>=0&&
     <select aria-label="Filter status"
      value={filters.status}
      onChange={e=>change('status',e.target.value)}>
      <option value="">All statuses</option>
      {statuses.map(value=>
       <option key={value}>{value}</option>
      )}
     </select>
    }

    {locationIndex>=0&&
     <select aria-label="Filter loaded locations"
      value={filters.location}
      onChange={e=>change('location',e.target.value)}>
      <option value="">All loaded locations</option>
      {locations.map(value=>
       <option key={value}>{value}</option>
      )}
     </select>
    }

    {supportsDate&&<>

     <label>From
      <input type="date"
       value={filters.from}
       max={filters.to||undefined}
       onChange={e=>change('from',e.target.value)}/>
     </label>

     <label>To
      <input type="date"
       value={filters.to}
       min={filters.from||undefined}
       onChange={e=>change('to',e.target.value)}/>
     </label>

    </>}

   </>}

   {hasFilters&&<button type="button" onClick={clearFilters}>Clear filters</button>}
   <button type="button" aria-haspopup="dialog"
    onClick={()=>{setNotice('');setSettingsOpen(true);}}>
    Table settings
   </button>
  </div>

  {settingsOpen&&<RecordWorkspace compact title="Table settings"
   backLabel="Back to table" busy={false} onBack={()=>setSettingsOpen(false)}
   feedback={notice?<p className="wf-op-notice" role="status">{notice}</p>:undefined}>
   <div className={ui.preferences}>
    <div className={ui.tools}>
     <strong>Row spacing</strong>
   <button
    type="button"
    className="wf-r30-density"
    aria-pressed={r30Compact}
    aria-label="Compact table rows"
    title="Change table row spacing"
    onClick={r30ChangeDensity}
   >
    {r30Compact?'Compact':'Comfortable'}
   </button>

    </div>
    {filtered.length<=10&&<>
   <label>
    Rows per page
    <select value={filters.size}
     onChange={e=>change('size',Number(e.target.value))}>
     {[10,25,50,100].map(size=>
      <option key={size} value={size}>{size}</option>
     )}
    </select>
   </label>
    </>}
    <fieldset>
     <legend>Visible columns</legend>
     <div className={ui.columns}>
     {headers.map((header,index)=>
      <label key={index}>
       <input type="checkbox"
        checked={effectiveColumns.includes(index)}
        disabled={locked[index]||
         (effectiveColumns.length<=1&&
          effectiveColumns.includes(index))}
        onChange={()=>toggleColumn(index)}
       />
       {header}
      </label>
     )}
     </div>
     <button type="button"
      onClick={()=>setHidden([])}>
      Show all columns
     </button>
    </fieldset>
  {supportsDate&&
   <div className="wf-shared-period">

    <div className="wf-shared-period-heading">
     <strong>Shared reporting period</strong>
     <small>
      {period.from||'Any date'} — {period.to||'Any date'}
     </small>
    </div>

    <label>
     <input type="checkbox"
      checked={useSharedPeriod}
      onChange={e=>{
       if(e.target.checked)setPeriod(readPeriod());
       setUseSharedPeriod(e.target.checked);
      }}/>
     Use shared period
    </label>

    <button type="button"
     onClick={()=>{

      if(filters.from&&filters.to&&
         filters.from>filters.to){

       setNotice('Invalid reporting period.');
       return;

      }

      publishPeriod({
       from:filters.from,to:filters.to
      });

      setUseSharedPeriod(true);
      setNotice('Shared reporting period updated.');

     }}>
     Share current dates
    </button>

    <button type="button"
     onClick={()=>publishPeriod({from:'',to:''})}>
     Clear shared dates
    </button>

   </div>
  }

  {full&&canonicalLocation&&
   <div className="wf-op-location-tools">

    <button type="button"
     onClick={shareLocation}>
     Share selected location
    </button>

    <button type="button"
     onClick={applyLocation}>
     Apply shared location
    </button>

    <button type="button"
     onClick={()=>{
      clearSharedOperationalLocation();
      setNotice('Shared location cleared.');
     }}>
     Forget shared location
    </button>

   </div>
  }
    <div className={ui.tools}>
   <button type="button" onClick={savePreferences}>
    Save preferences
   </button>

   <button type="button" onClick={reset}>
    Reset table and saved preferences
   </button>
    </div>
   </div>
  </RecordWorkspace>}

  <div className="wf-op-summary">

   {supportsDate&&useSharedPeriod&&<span>Shared period · {period.from||'Any date'} – {period.to||'Any date'}</span>}
   <span role="status" aria-atomic="true">
    {filtered.length} of {rows.length} loaded records
    {full&&activeSelection.size>0
     ?' / '+activeSelection.size+' selected':''}
   </span>

   <span className="wf-export-restricted">
    {full
     ?'CSV export requires explicit export permission.'
     :'Display controls do not change existing report export scope.'}
   </span>

  </div>

  {!settingsOpen&&notice&&
   <p className="wf-op-notice" role="status">
    {notice}
   </p>
  }

  <div className="wf-op-overflow"
   role="region"
   aria-label="Scrollable records"
   tabIndex={0}>

   <table>

    <thead>
     <tr>

      {full&&<th>

       <input type="checkbox"
        aria-label="Select visible records"
        checked={allVisible}
        disabled={!visible.length||!recordsCurrent}
        onChange={()=>setSelected(previous=>{

         const next=new Set(previous);

         visible.forEach(row=>
          allVisible
           ?next.delete(row.index)
           :next.add(row.index)
         );

         return next;

        })}
       />

      </th>}

      {effectiveColumns.map(index=>

       <th key={index}
        aria-sort={
         safeSort?.index===index
          ?safeSort.direction==='asc'
           ?'ascending':'descending'
          :undefined
        }>

        {locked[index]
         ?headers[index]
         :<button type="button"
            className="wf-op-sort"
            onClick={()=>changeSort(index)}>
            {headers[index]}
            <span aria-hidden="true">
             {safeSort?.index===index
              ?safeSort.direction==='asc'?' ↑':' ↓'
              :' ↕'}
            </span>
          </button>
        }

       </th>

      )}

      <th>Details</th>

     </tr>
    </thead>

    <tbody>

     {visible.map(record=>

      <tr key={record.index}
       data-wf30f-selected={
        full&&activeSelection.has(record.index)
         ?'true':undefined
       }>

       {full&&<td>

        <input type="checkbox"
         aria-label={'Select record '+(record.index+1)}
         checked={activeSelection.has(record.index)}
         disabled={!recordsCurrent}
         onChange={()=>setSelected(previous=>{

          const next=new Set(previous);

          if(next.has(record.index)){
           next.delete(record.index);
          }else{
           next.add(record.index);
          }

          return next;

         })}
        />

       </td>}

       {effectiveColumns.map(index=>{

        const cell=rows[record.index][index];

        return <td key={index}>

         {index===statusIndex&&typeof cell==='string'
          ?<span className={
            'wf-op-status wf-op-'+statusTone(cell)
           }>{cell}</span>
          :cell}

        </td>;

       })}

       <td>
        <button type="button"
         disabled={!recordsCurrent}
         aria-label={'View details for record '+(record.index+1)}
         onClick={()=>setDetail(record.index)}>
         View
        </button>
       </td>

      </tr>

     )}

    </tbody>

   </table>

   {!visible.length&&
    <div className="wf-op-empty" role="status">
     <strong>{rows.length?'No matching records':'No records loaded'}</strong>
     <span>
      {rows.length
       ?'Adjust the loaded-record filters.'
       :'No records are currently available.'}
     </span>
    </div>
   }

  </div>

  {filtered.length>10&&(
  <div className="wf-op-pagination"
   role="group"
   aria-label="Record pagination">

   {pageCount>1&&(
   <span className="wf30f-range"
    role="status" aria-live="polite">
    {filtered.length
     ?(activePage*filters.size+1)+' - '+
      Math.min(
       (activePage+1)*filters.size,
       filtered.length
      )+' of '+filtered.length
     :'0 records'}
   </span>
   )}

   <label>
    Rows per page
    <select value={filters.size}
     onChange={e=>change('size',Number(e.target.value))}>
     {[10,25,50,100].map(size=>
      <option key={size} value={size}>{size}</option>
     )}
    </select>
   </label>

   {pageCount>1&&<>
   <button type="button"
    disabled={activePage===0}
    onClick={()=>setPage(0)}>
    First
   </button>

   <button type="button"
    disabled={activePage===0}
    onClick={()=>setPage(activePage-1)}>
    Previous
   </button>

   <span className="wf30f-page">
    Page {activePage+1} of {pageCount}
   </span>

   <button type="button"
    disabled={activePage+1>=pageCount}
    onClick={()=>setPage(activePage+1)}>
    Next
   </button>

   <button type="button"
    disabled={activePage+1>=pageCount}
    onClick={()=>setPage(pageCount-1)}>
    Last
   </button>

   </>}
  </div>)}

  <dialog ref={dialog}
   className="wf-op-drawer"
   aria-label="Record details"
   onCancel={()=>setDetail(null)}
   onClose={()=>setDetail(null)}>

   {inspected&&
    <div className="wf-op-drawer-content">

     <div className="wf-op-drawer-header">

      <h2>Record details</h2>

      <button type="button"
       autoFocus
       onClick={()=>setDetail(null)}>
       Close
      </button>

     </div>

     <dl>

      {headers.map((header,index)=>
       !locked[index]&&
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
