'use client';

import {useEffect,useState} from 'react';

type Summary={
 open:number;
 posted:number;
 cancelled:number;
 postedLast30Days:number;
 oldestOpen:{reference:string;createdAt:string}|null;
 latestPosted:{reference:string;postedAt:string}|null;
 generatedAt:string;
};

export default function StockCountControlSummary({
 locationId
}:{locationId?:string}){
 const [data,setData]=useState<Summary|null>(null);
 const [error,setError]=useState('');
 const [revision,setRevision]=useState(0);

 useEffect(()=>{
  const controller=new AbortController();
  setData(null);
  setError('');

  const q=locationId?
   '?locationId='+encodeURIComponent(locationId):'';

  fetch('/api/v1/stock-counts/overview'+q,{
   credentials:'same-origin',
   cache:'no-store',
   signal:controller.signal
  })
   .then(async res=>{
    const result=await res.json();
    if(!res.ok)throw Error(result.message||'HTTP '+res.status);

    if(!Number.isSafeInteger(result.open)||
       !Number.isSafeInteger(result.posted)||
       !Number.isSafeInteger(result.cancelled)){
     throw Error('Invalid stock control summary');
    }

    return result as Summary;
   })
   .then(result=>{
    if(!controller.signal.aborted)setData(result);
   })
   .catch(e=>{
    if(!controller.signal.aborted)setError(e.message);
   });

  return ()=>controller.abort();
 },[locationId,revision]);

 return <section className="card stack">
  <div className="row">
   <h3>Stock control and reconciliation</h3>
   <button type="button" className="secondary"
    onClick={()=>setRevision(n=>n+1)}>Refresh</button>
  </div>

  {error&&<p className="error" role="alert">
   Stock control summary unavailable: {error}
  </p>}

  {!data&&!error&&<p className="muted">Loading stock control summary...</p>}

  {data&&<>
   <div className="grid">
    {[
     ['Open physical counts',data.open],
     ['Posted in last 30 days',data.postedLast30Days],
     ['Total posted counts',data.posted],
     ['Cancelled counts',data.cancelled]
    ].map(([label,value])=><div className="card" key={String(label)}>
     <span className="muted">{label}</span>
     <div className="metric">{value}</div>
    </div>)}
   </div>

   {data.oldestOpen&&<p>
    <strong>Oldest unresolved count:</strong> {data.oldestOpen.reference}
    {' - '}{new Date(data.oldestOpen.createdAt).toLocaleString()}
   </p>}

   {data.latestPosted&&<p>
    <strong>Latest posted count:</strong> {data.latestPosted.reference}
    {' - '}{new Date(data.latestPosted.postedAt).toLocaleString()}
   </p>}

   <p className="muted">
    Review open counts in Stock counts and finalized records in Count history.
    These are stock-count metrics, not inventory availability quantities.
   </p>

   <small className="muted">
    Updated {new Date(data.generatedAt).toLocaleString()}
   </small>
  </>}
 </section>;
}
