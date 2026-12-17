'use client';

import {useEffect,useMemo,useState} from 'react';
import OperationalTable from './OperationalTable';
import {RecordFocusBanner} from './EnterpriseRecordFocus';
import type {FocusProps} from './EnterpriseRecordFocus';

type Count={
 id:string;
 reference:string;
 locationId:string;
 status:string;
 createdAt?:string;
 postedAt?:string|null;
 lines:{
  id:string;
  variantId:string;
  expectedQty:number;
  countedQty:number;
 }[];
};

type Location={id:string;name:string;code?:string};

function csvCell(value:unknown){
 const raw=String(value??'');
 const safe=/^[\s]*[=+\-@\t\r]/.test(raw)?"'"+raw:raw;
 return '"'+safe.replace(/"/g,'""')+'"';
}

function dateText(value?:string|null){
 if(!value)return '-';
 const d=new Date(value);
 return Number.isNaN(d.getTime())?'-':d.toLocaleString();
}

export default function StockCountHistory({
 recordFocus,onClearFocus
}:FocusProps){
 const [counts,setCounts]=useState<Count[]>([]);
 const [locations,setLocations]=useState<Location[]>([]);
 const [locationId,setLocationId]=useState('');
 const [status,setStatus]=useState('ALL');
 const [search,setSearch]=useState('');
 const [variance,setVariance]=useState('ALL');
 const [offset,setOffset]=useState(0);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 const [revision,setRevision]=useState(0);

 const focusId=recordFocus?.kind==='stock-count'?recordFocus.id:'';

 useEffect(()=>{
  const controller=new AbortController();
  const signal=controller.signal;

  setLoading(true);
  setCounts([]);
  setError('');

  const q=new URLSearchParams();

  if(focusId){
   q.set('id',focusId);
  }else{
   q.set('offset',String(offset));
   if(locationId)q.set('locationId',locationId);
   if(status!=='ALL')q.set('status',status);
  }

  Promise.all([
   fetch('/api/v1/stock-counts?'+q.toString(),{
    signal,cache:'no-store',credentials:'same-origin'
   }),
   fetch('/api/v1/inventory/locations',{
    signal,cache:'no-store',credentials:'same-origin'
   })
  ])
   .then(async responses=>{
    if(responses.some(r=>!r.ok)){
     throw Error('Unable to load authorized reconciliation history');
    }

    return Promise.all(responses.map(r=>r.json()));
   })
   .then(([c,l])=>{
    if(signal.aborted)return;
    if(!Array.isArray(c)||!Array.isArray(l)){
     throw Error('Unexpected reconciliation response');
    }

    setCounts(c);
    setLocations(l);
   })
   .catch(e=>{
    if(!signal.aborted)setError(e.message);
   })
   .finally(()=>{
    if(!signal.aborted)setLoading(false);
   });

  return ()=>controller.abort();
 },[locationId,status,offset,revision,focusId]);

 const rows=useMemo(()=>{
  const q=search.trim().toLowerCase();
  const names=new Map(locations.map(l=>[l.id,l.name||l.code||l.id]));

  return counts.flatMap(c=>(c.lines??[]).map(l=>({
   countId:c.id,
   reference:c.reference,
   location:names.get(c.locationId)??c.locationId,
   status:c.status,
   variantId:l.variantId,
   expectedQty:l.expectedQty,
   countedQty:l.countedQty,
   variance:l.countedQty-l.expectedQty,
   createdAt:c.createdAt,
   postedAt:c.postedAt
  }))).filter(r=>{
   if(focusId&&r.countId!==focusId)return false;
   if(focusId)return true;

   if(q&&![r.reference,r.variantId,r.countId,r.location]
    .some(x=>x.toLowerCase().includes(q)))return false;

   if(variance==='SHORTAGE')return r.variance<0;
   if(variance==='SURPLUS')return r.variance>0;
   if(variance==='MATCHED')return r.variance===0;
   if(variance==='VARIANCE')return r.variance!==0;

   return true;
  });
 },[counts,locations,search,variance,focusId]);

 const shortage=rows.reduce((n,r)=>n+Math.max(0,-r.variance),0);
 const surplus=rows.reduce((n,r)=>n+Math.max(0,r.variance),0);

 function exportCSV(){
  const headers=[
   'Count ID','Reference','Location','Status','Variant ID',
   'Expected','Counted','Variance','Created','Posted'
  ];

  const data=rows.map(r=>[
   r.countId,r.reference,r.location,r.status,r.variantId,
   r.expectedQty,r.countedQty,r.variance,r.createdAt,r.postedAt
  ]);

  const csv=[headers,...data]
   .map(r=>r.map(csvCell).join(',')).join('\r\n');

  const url=URL.createObjectURL(new Blob(
   ['\uFEFF'+csv],{type:'text/csv;charset=utf-8'}
  ));

  const link=document.createElement('a');
  link.href=url;
  link.download='stock-reconciliation-page.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
 }

 return <section className="card stack">
  <div className="row">
   <h2>Stock reconciliation history</h2>
   <button className="secondary" disabled={loading}
    onClick={()=>setRevision(x=>x+1)}>
    {loading?'Loading...':'Refresh'}
   </button>
  </div>

  {error&&<p className="error" role="alert">{error}</p>}

  <RecordFocusBanner active={!!focusId}
   matched={rows.length>0} onClear={onClearFocus}/>

  <div className="grid">
   <label>Location
    <select value={locationId} disabled={!!focusId}
     onChange={e=>{setLocationId(e.target.value);setOffset(0)}}>
     <option value="">All authorized locations</option>
     {locations.map(l=><option key={l.id} value={l.id}>
      {l.name||l.code||l.id}
     </option>)}
    </select>
   </label>

   <label>Status
    <select value={status} disabled={!!focusId}
     onChange={e=>{setStatus(e.target.value);setOffset(0)}}>
     <option value="ALL">All statuses</option>
     <option value="OPEN">Open</option>
     <option value="POSTED">Posted</option>
     <option value="CANCELLED">Cancelled</option>
    </select>
   </label>

   <label>Variance
    <select value={variance} disabled={!!focusId}
     onChange={e=>setVariance(e.target.value)}>
     <option value="ALL">All lines</option>
     <option value="VARIANCE">All variances</option>
     <option value="SHORTAGE">Shortages</option>
     <option value="SURPLUS">Surpluses</option>
     <option value="MATCHED">Matched</option>
    </select>
   </label>

   <label>Search current page
    <input value={search} disabled={!!focusId}
     onChange={e=>setSearch(e.target.value)}
     placeholder="Reference, location or variant ID"/>
   </label>
  </div>

  <div className="grid">
   {[
    ['Counts on this view',new Set(rows.map(r=>r.countId)).size],
    ['Count lines',rows.length],
    ['Shortage units',shortage],
    ['Surplus units',surplus],
    ['Net variance',surplus-shortage]
   ].map(([label,value])=><div className="card" key={String(label)}>
    <span className="muted">{label}</span>
    <div className="metric">{value}</div>
   </div>)}
  </div>

  <div className="row">
   {!focusId&&<>
    <button className="secondary"
     disabled={loading||offset===0}
     onClick={()=>setOffset(n=>Math.max(0,n-100))}>
     Previous
    </button>

    <span>Page {Math.floor(offset/100)+1}</span>

    <button className="secondary"
     disabled={loading||counts.length!==100}
     onClick={()=>setOffset(n=>n+100)}>
     Next
    </button>
   </>}

   <button className="secondary right" disabled={!rows.length||loading}
    onClick={exportCSV}>
    Export current view
   </button>
  </div>

  <div className="tablewrap">
   <OperationalTable scope="stock-count-history" mode="presentation"
    headers={[
     'Reference','Location','Status','Variant ID','Expected',
     'Counted','Variance','Created','Posted'
    ]}
    rows={rows.map(r=>[
     r.reference,r.location,r.status,r.variantId,
     r.expectedQty,r.countedQty,
     (r.variance>0?'+':'')+r.variance,
     dateText(r.createdAt),dateText(r.postedAt)
    ])}
   />
  </div>

  {!loading&&!rows.length&&
   <p className="muted">No matching reconciliation records.</p>}

  <p className="muted">
   Location and status filters apply on the server.
   Each page contains up to 100 counts.
   Variance metrics and CSV exports reflect the current displayed view.
  </p>
 </section>;
}
