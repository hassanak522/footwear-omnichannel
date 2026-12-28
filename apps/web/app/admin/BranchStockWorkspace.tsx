'use client';
import {RecordWorkspace,RegisterPages} from './RecordWorkspace';

import { useEffect, useState } from 'react';
import StockCountControlSummary from './StockCountControlSummary';

type Row = Record<string, any>;

async function request(path:string, method='GET', body?:unknown) {
  const response=await fetch('/api/v1'+path,{
    method,
    credentials:'same-origin',
    cache:'no-store',
    headers:{'Content-Type':'application/json'},
    ...(body===undefined?{}:{body:JSON.stringify(body)})
  });

  const result=await response.json();

  if(!response.ok){
    throw Error(Array.isArray(result.message)
      ?result.message.join('; ')
      :result.message||`HTTP ${response.status}`);
  }

  return result;
}

function rows(value:unknown):Row[]{
  return Array.isArray(value)?value:[];
}

export default function BranchStockWorkspace(){
  const [locations,setLocations]=useState<Row[]>([]);
  const [location,setLocation]=useState('');
  const [stock,setStock]=useState<Row[]>([]);
  const [requests,setRequests]=useState<Row[]>([]);
  const [search,setSearch]=useState('');
  const [stockView,setStockView]=useState<
   'all'|'available'|'unavailable'|'quarantine'
  >('all');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');

  async function initialize(){
    setBusy(true);
    setError('');

    try{
      const l=await request('/inventory/locations');
      const branches=rows(l).filter(x=>x.type==='BRANCH'&&x.active!==false);
      setLocations(branches);

      if(branches.length===1){
        setLocation(branches[0].id);
      }
    }catch(e:any){
      setError(e.message);
    }finally{
      setBusy(false);
    }
  }

  async function load(id:string){
    if(!id)return;

    setBusy(true);
    setError('');

    try{
      const [a,b]=await Promise.all([
        request('/inventory/branch-availability?locationId='+encodeURIComponent(id)),
        request('/replenishment/requests')
      ]);

      setStock(rows(a).filter(x=>['FOOTWEAR','ACCESSORY'].includes(x.itemClass)));
      setRequests(rows(b));
    }catch(e:any){
      setError(e.message);
    }finally{
      setBusy(false);
    }
  }

  useEffect(()=>{void initialize()},[]);

  useEffect(()=>{
    setStock([]);
    setRequests([]);
    if(location)void load(location);
  },[location]);

  const visible=stock.filter(item=>{
    const available=Number(item.sellable);
    const quarantined=Number(item.quarantined);

    if(stockView==='available'&&
       !(available>0))return false;

    if(stockView==='unavailable'&&
       !(available<=0))return false;

    if(stockView==='quarantine'&&
       !(quarantined>0))return false;

    return [item.sku,item.productTitle,item.size,item.color]
      .join(' ').toLowerCase().includes(
       search.trim().toLowerCase()
      );
  });

  const total=(key:string)=>stock.reduce(
    (sum,item)=>sum+Number(item[key]||0),0
  );


 const [listIndex,setListIndex]=useState(0);
 useEffect(()=>setListIndex(0),[location,search,stockView]);
 const listPage=Math.min(listIndex,Math.max(0,Math.ceil(visible.length/20)-1));
 const pager=<RegisterPages page={listPage} count={visible.length} size={20} onPage={setListIndex}/>;

  const [history,setHistory]=useState(false);
  const previous=requests.filter(r=>r.destinationId===location);
  return <div className="stack wf30d-branch">
    <section className="card stack">
      <div className="wf30d-heading">
       <span>Branch inventory</span>
       <h2>Merchandise stock</h2>
      </div>
      <a href="/admin/operational-supplies">View operational supplies and equipment</a>

      <div className="row">
        <label>Branch
          <select value={location}
            disabled={busy}
            onChange={e=>setLocation(e.target.value)}>
            <option value="">Select branch</option>
            {locations.map(l=>
              <option key={l.id} value={l.id}>{l.name}</option>
            )}
          </select>
        </label>

        <button disabled={busy||!location}
          onClick={()=>load(location)}>
          Refresh inventory
        </button>
      </div>

      {locations.length===0&&!busy&&
        <p className="muted">No branch is assigned to this account.</p>
      }
    </section>

    {location&&<>
      <StockCountControlSummary locationId={location}/>
      <div className="grid wf30d-stock-metrics">
        {[
          ['Physical stock',total('onHand')],
          ['Sellable stock',total('sellable')],
          ['Quarantined stock',total('quarantined')],
          ['Stock variants',stock.length]
        ].map(([label,value])=>
          <div className="card" key={String(label)}>
            <span className="muted">{label}</span>
            <div className="metric">{value}</div>
          </div>
        )}
      </div>


      <div className="row" style={{flexWrap:'wrap'}}>
       <a href="/admin?workspaceTab=Stock%20requests">Create or track stock requests</a>
       <button type="button" className="secondary" onClick={()=>setHistory(true)}>Single-SKU history ({previous.length})</button>
      </div>
      <section className="card stack">
        <div className="wf30d-toolbar">
         <div className="wf30d-heading">
          <span>Stock register</span>
          <h2>Stock availability</h2>
         </div>

         <div className="wf30d-count" role="status">
          {visible.length} of {stock.length} SKUs
         </div>
        </div>

        <div className="wf30d-filters"
         role="group" aria-label="Stock availability">

         {([
          ['all','All stock'],
          ['available','Available'],
          ['unavailable','No sellable stock'],
          ['quarantine','Quarantined']
         ] as const).map(([key,label])=>
          <button
           key={key}
           type="button"
           className="secondary"
           aria-pressed={stockView===key}
           onClick={()=>setStockView(key)}
          >
           {label}
          </button>
         )}

         {(search||stockView!=='all')&&
          <button
           type="button"
           className="secondary"
           onClick={()=>{
            setSearch('');
            setStockView('all');
           }}
          >
           Clear filters
          </button>}
        </div>

        <input aria-label="Search branch inventory"
          placeholder="Search SKU, product, size or color"
          value={search}
          onChange={e=>setSearch(e.target.value)}/>

        {pager}
        <div className="tablewrap">
          <table>
            <thead><tr>
              <th>SKU</th>
              <th>On hand</th>
              <th>Quarantined</th>
              <th>Sellable</th>
            </tr></thead>

            <tbody>
              {visible.slice(listPage*20,listPage*20+20).map(item=>
                <tr key={item.variantId}>
                  <td>{item.sku}</td>
                  <td>{item.onHand}</td>
                  <td>{item.quarantined}</td>
                  <td>
                   <strong className={
                    Number(item.sellable)>0
                     ?'wf30d-available'
                     :'wf30d-unavailable'
                   }>
                    {item.sellable}
                   </strong>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {!visible.length&&
          <p className="muted">No matching stock records.</p>
        }
      </section>


      {history&&<RecordWorkspace compact title="Single-SKU request history" busy={busy} onBack={()=>setHistory(false)}>
       <section className="card">
        <p className="muted">Previously submitted legacy requests remain under the existing approval and transfer workflow.</p>

        <div className="tablewrap">
          <table>
            <thead><tr>
              <th>Request reference</th>
              <th>Quantity</th>
              <th>Status</th>
            </tr></thead>

            <tbody>
              {previous
                .map(r=>
                  <tr key={r.id}>
                    <td>{String(r.id).slice(0,8)}</td>
                    <td>{r.quantity}</td>
                    <td>{r.status}</td>
                  </tr>
                )}
            </tbody>
          </table>
        </div>
      </section>
      </RecordWorkspace>}
    </>}

    {busy&&<p className="muted">Loading...</p>}
    {error&&<p role="alert" className="error">{error}</p>}
  </div>;
}
