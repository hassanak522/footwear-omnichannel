'use client';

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
  const [sources,setSources]=useState<Row[]>([]);
  const [catalog,setCatalog]=useState<Row[]>([]);
  const [requests,setRequests]=useState<Row[]>([]);
  const [source,setSource]=useState('');
  const [variant,setVariant]=useState('');
  const [quantity,setQuantity]=useState('1');
  const [search,setSearch]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');

  async function initialize(){
    setBusy(true);
    setError('');

    try{
      const [l,s,p]=await Promise.all([
        request('/inventory/locations'),
        request('/replenishment/sources'),
        request('/catalog/products')
      ]);

      const branches=rows(l).filter(x=>x.type==='BRANCH');

      setLocations(branches);
      setSources(rows(s));

      setCatalog(rows(p).flatMap(product=>
        rows(product.variants).map(v=>({
          ...v,
          productTitle:product.title
        }))
      ));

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
    setSource('');
    if(location)void load(location);
  },[location]);

  async function submit(){
    const qty=Number(quantity);

    if(!location||!source||!variant||
       source===location||
       !Number.isInteger(qty)||qty<1){
      setError('Select a valid source, product and quantity.');
      return;
    }

    setBusy(true);
    setError('');
    setNotice('');

    try{
      await request('/replenishment/requests','POST',{
        sourceId:source,
        destinationId:location,
        variantId:variant,
        quantity:qty
      });

      setNotice('Stock request submitted for approval.');
      setQuantity('1');
      setVariant('');

      await load(location);
    }catch(e:any){
      setError(e.message);
    }finally{
      setBusy(false);
    }
  }

  const visible=stock.filter(item=>
    [item.sku,item.productTitle,item.size,item.color]
      .join(' ').toLowerCase().includes(search.toLowerCase())
  );

  const total=(key:string)=>stock.reduce(
    (sum,item)=>sum+Number(item[key]||0),0
  );

  return <div className="stack">
    <section className="card stack">
      <h2>My branch merchandise inventory</h2>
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
      <div className="grid">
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

      <section className="card stack">
        <h2>Stock availability</h2>

        <input placeholder="Search SKU, product, size or color"
          value={search}
          onChange={e=>setSearch(e.target.value)}/>

        <div className="tablewrap">
          <table>
            <thead><tr>
              <th>SKU</th>
              <th>On hand</th>
              <th>Quarantined</th>
              <th>Sellable</th>
            </tr></thead>

            <tbody>
              {visible.map(item=>
                <tr key={item.variantId}>
                  <td>{item.sku}</td>
                  <td>{item.onHand}</td>
                  <td>{item.quarantined}</td>
                  <td><strong>{item.sellable}</strong></td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {!visible.length&&
          <p className="muted">No matching stock records.</p>
        }
      </section>

      <section className="card stack">
        <h2>Request stock</h2>
        <p className="muted">
          Request inventory from a warehouse or another eligible branch.
        </p>

        <label>Supply location
          <select value={source} disabled={busy}
            onChange={e=>setSource(e.target.value)}>
            <option value="">Choose supply location</option>
            {sources.filter(s=>s.id!==location).map(s=>
              <option key={s.id} value={s.id}>
                {s.name} ({s.type})
              </option>
            )}
          </select>
        </label>

        <label>Product and size
          <select value={variant} disabled={busy}
            onChange={e=>setVariant(e.target.value)}>
            <option value="">Choose product variant</option>
            {catalog.map(v=>
              <option key={v.id} value={v.id}>
                {[v.productTitle,v.sku,v.size,v.color]
                  .filter(Boolean).join(' / ')}
              </option>
            )}
          </select>
        </label>

        <label>Quantity
          <input type="number" min="1" step="1"
            value={quantity} disabled={busy}
            onChange={e=>setQuantity(e.target.value)}/>
        </label>

        <button disabled={busy||!source||!variant}
          onClick={submit}>Submit stock request</button>
      </section>

      <section className="card">
        <h2>Stock request history</h2>

        <div className="tablewrap">
          <table>
            <thead><tr>
              <th>Request reference</th>
              <th>Quantity</th>
              <th>Status</th>
            </tr></thead>

            <tbody>
              {requests.filter(r=>r.destinationId===location)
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
    </>}

    {busy&&<p className="muted">Loading...</p>}
    {error&&<p role="alert" className="error">{error}</p>}
    {notice&&<p role="status" className="success">{notice}</p>}
  </div>;
}
