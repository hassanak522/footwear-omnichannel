'use client';

import {useEffect,useRef,useState} from 'react';

type Count={
 id:string;
 reference:string;
 locationId:string;
 status:string;
 createdAt:string;
};

type Line={
 id:string;
 variantId:string;
 sku:string;
 productTitle:string;
 size:string;
 color:string;
 expectedQty:number;
 countedQty:number;
 currentQty:number;
 protectedQty:number;
 variance:number;
 issues:string[];
};

type Preview={
 id:string;
 reference:string;
 status:string;
 locationName:string;
 locationValid:boolean;
 snapshotVerified:boolean;
 checkedAt:string;
 canPost:boolean;
 lines:Line[];
};

type Props={
 locations:{id:string;name:string}[];
 busy:boolean;
 onPost:(id:string)=>Promise<void>;
 onCancel:(id:string)=>Promise<void>;
};

async function request<T>(url:string,signal:AbortSignal):Promise<T>{
 const res=await fetch('/api/v1/stock-counts'+url,{
  credentials:'same-origin',
  cache:'no-store',
  signal
 });

 const body=await res.json();

 if(!res.ok){
  throw Error(Array.isArray(body.message)?
   body.message.join('; '):body.message||'HTTP '+res.status);
 }

 return body as T;
}

export default function StockCountVarianceReview({
 locations,busy,onPost,onCancel
}:Props){
 const [locationId,setLocationId]=useState('');
 const [offset,setOffset]=useState(0);
 const [queue,setQueue]=useState<Count[]|null>(null);
 const [selectedId,setSelectedId]=useState('');
 const [preview,setPreview]=useState<Preview|null>(null);
 const [confirmed,setConfirmed]=useState(false);
 const [varianceOnly,setVarianceOnly]=useState(false);
 const [revision,setRevision]=useState(0);
 const [working,setWorking]=useState(false);
 const [queueError,setQueueError]=useState('');
 const [previewError,setPreviewError]=useState('');
 const [actionError,setActionError]=useState('');
 const [notice,setNotice]=useState('');
 const lock=useRef(false);

 useEffect(()=>{
  const controller=new AbortController();
  setQueue(null);
  setQueueError('');

  if(!busy){
   const q=new URLSearchParams({
    status:'OPEN',
    offset:String(offset)
   });

   if(locationId)q.set('locationId',locationId);

   request<Count[]>('?'+q.toString(),controller.signal)
    .then(result=>{
     if(!Array.isArray(result))throw Error('Invalid count queue');
     if(controller.signal.aborted)return;
     setQueue(result);
     setSelectedId(old=>result.some(c=>c.id===old)?old:'');
    })
    .catch(err=>{
     if(!controller.signal.aborted)setQueueError(err.message);
    });
  }

  return ()=>controller.abort();
 },[locationId,offset,busy,revision]);

 useEffect(()=>{
  const controller=new AbortController();
  setPreview(null);
  setConfirmed(false);
  setPreviewError('');

  if(selectedId&&!busy){
   request<Preview>('/'+encodeURIComponent(selectedId)+'/reconciliation',
    controller.signal)
    .then(result=>{
     if(result.id!==selectedId||!Array.isArray(result.lines))
      throw Error('Invalid reconciliation response');

     if(!controller.signal.aborted)setPreview(result);
    })
    .catch(err=>{
     if(!controller.signal.aborted)setPreviewError(err.message);
    });
  }

  return ()=>controller.abort();
 },[selectedId,busy,revision]);

 const found=queue?.some(x=>x.id===selectedId)===true;
 const lines=preview?.lines??[];

 const shortage=lines.reduce((n,l)=>n+Math.max(0,-l.variance),0);
 const surplus=lines.reduce((n,l)=>n+Math.max(0,l.variance),0);
 const blocked=lines.filter(l=>l.issues.length>0).length;

 const postable=found&&preview?.id===selectedId&&
  preview.canPost&&confirmed&&!busy&&!working;

 async function execute(action:'POST'|'CANCEL'){
  if(lock.current||busy||working||!selectedId||!found)return;
  if(action==='POST'&&!postable)return;

  if(action==='CANCEL'&&
     !window.confirm('Cancel this open count? No stock will be adjusted.')){
   return;
  }

  lock.current=true;
  setWorking(true);
  setActionError('');
  setNotice('');

  try{
   if(action==='POST')await onPost(selectedId);
   else await onCancel(selectedId);

   setSelectedId('');
   setPreview(null);
   setConfirmed(false);
   setNotice(action==='POST'?
    'Physical count posted successfully.':
    'Physical count cancelled.');
  }catch(e){
   setActionError(e instanceof Error?e.message:'Action failed');
   setConfirmed(false);
  }finally{
   lock.current=false;
   setWorking(false);
   setRevision(n=>n+1);
  }
 }

 return <section className="card stack">
  <div className="row">
   <h3>Open counts and reconciliation</h3>
   <button type="button" className="secondary"
    disabled={busy||working}
    onClick={()=>setRevision(n=>n+1)}>
    Refresh stock checks
   </button>
  </div>

  <label>Location
   <select value={locationId} disabled={working||busy}
    onChange={e=>{
     setLocationId(e.target.value);
     setOffset(0);
     setSelectedId('');
     setPreview(null);
    }}>
    <option value="">All authorized locations</option>
    {locations.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}
   </select>
  </label>

  <label>Open stock count
   <select value={selectedId} disabled={!queue||working||busy}
    onChange={e=>{
     setSelectedId(e.target.value);
     setPreview(null);
     setConfirmed(false);
     setActionError('');
     setNotice('');
    }}>
    <option value="">Select a count</option>
    {(queue??[]).map(c=><option key={c.id} value={c.id}>
     {c.reference} - {
      locations.find(l=>l.id===c.locationId)?.name??c.locationId
     }
    </option>)}
   </select>
  </label>

  <div className="row">
   <button type="button" className="secondary"
    disabled={offset===0||busy||working}
    onClick={()=>{setOffset(n=>Math.max(0,n-100));setSelectedId('')}}>
    Previous
   </button>

   <span>Page {Math.floor(offset/100)+1}</span>

   <button type="button" className="secondary"
    disabled={queue?.length!==100||busy||working}
    onClick={()=>{setOffset(n=>n+100);setSelectedId('')}}>
    Next
   </button>
  </div>

  {queue===null&&!queueError&&<p className="muted">Loading open counts...</p>}
  {queue?.length===0&&<p className="muted">No open counts on this page.</p>}
  {queueError&&<p role="alert" className="error">{queueError}</p>}
  {previewError&&<p role="alert" className="error">{previewError}</p>}
  {actionError&&<p role="alert" className="error">{actionError}</p>}
  {notice&&<p role="status">{notice}</p>}

  {found&&!preview&&!previewError&&
   <p className="muted">Checking current inventory...</p>}

  {found&&preview&&preview.id===selectedId&&<>
   <p><strong>{preview.reference}</strong> - {preview.locationName}</p>

   <div className="grid">
    {[
     ['Shortage units',shortage],
     ['Surplus units',surplus],
     ['Net variance',surplus-shortage],
     ['Blocked lines',blocked]
    ].map(([label,value])=><div className="card" key={String(label)}>
     <span className="muted">{label}</span>
     <div className="metric">{value}</div>
    </div>)}
   </div>

   <p className={preview.canPost?'muted':'error'}>
    {preview.canPost?
     'Current reconciliation checks passed.':
     'Posting is blocked. Resolve exceptions or cancel and recount.'}
   </p>

   {!preview.locationValid&&
    <p className="error">Count location is no longer active or eligible.</p>}

   {!preview.snapshotVerified&&
    <p className="muted">
     Historical count: original movement and quantity checks still apply.
    </p>}

   <label>
    <input type="checkbox" checked={varianceOnly}
     onChange={e=>setVarianceOnly(e.target.checked)}/>
    Show variances and blocked lines only
   </label>

   <div className="tablewrap">
    <table>
     <thead><tr>
      <th>Product / SKU</th>
      <th>Expected</th>
      <th>Counted</th>
      <th>Current</th>
      <th>Protected</th>
      <th>Variance</th>
      <th>Reconciliation</th>
     </tr></thead>
     <tbody>
      {lines.filter(l=>!varianceOnly||l.variance!==0||l.issues.length>0)
       .map(l=><tr key={l.id}>
        <td>{[l.productTitle,l.sku,l.size,l.color].filter(Boolean).join(' / ')}</td>
        <td>{l.expectedQty}</td>
        <td>{l.countedQty}</td>
        <td>{l.currentQty}</td>
        <td>{l.protectedQty}</td>
        <td>{l.variance>0?'+':''}{l.variance}</td>
        <td>{l.issues.length?l.issues.join('; '):
         l.variance===0?'Matched':'Variance ready for review'}</td>
       </tr>)}
     </tbody>
    </table>
   </div>

   <p className="muted">
    Checked {new Date(preview.checkedAt).toLocaleString()}.
    The server repeats inventory checks when posting.
   </p>

   <label>
    <input type="checkbox" checked={confirmed}
     disabled={!preview.canPost||busy||working}
     onChange={e=>setConfirmed(e.target.checked)}/>
    I have reviewed this physical count and authorize the stock adjustment.
   </label>
  </>}

  {found&&<div className="row">
   <button type="button" className="secondary"
    disabled={busy||working}
    onClick={()=>void execute('CANCEL')}>
    Cancel open count
   </button>

   <button type="button" className="danger"
    disabled={!postable}
    onClick={()=>void execute('POST')}>
    {working?'Processing...':'Confirm and post physical count'}
   </button>
  </div>}
 </section>;
}
