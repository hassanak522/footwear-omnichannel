'use client';

import {RecordWorkspace,RegisterPages} from '../RecordWorkspace';
import {useEffect,useState} from 'react';
type Row=Record<string,any>;
const API='/api/v1';
const panel:React.CSSProperties={
 background:"#fff",
 border:"1px solid #dbe3ed",
 borderRadius:12,
 padding:20,
 marginBottom:20
};
const control:React.CSSProperties={
 padding:10,
 border:"1px solid #cbd5e1",
 borderRadius:8,
 background:"#fff",
 maxWidth:"100%"
};
const primary:React.CSSProperties={
 padding:"11px 17px",
 background:"#104c72",
 color:"#fff",
 border:0,
 borderRadius:8,
 cursor:"pointer"
};
const money=(value:unknown)=>{
 const n=Number(value);
 return Number.isFinite(n)
  ?"PKR "+n.toLocaleString("en-PK",{
    minimumFractionDigits:2,
    maximumFractionDigits:2
   })
  :String(value??"—");
};
const shortId=(value:unknown)=>{
 const text=String(value??"");
 return text.length>16?text.slice(0,12)+"…":text;
};
const summaryLabels:Record<string,string>={
 acceptedSales:"Accepted Sales",
 grossSales:"Gross Sales",
 approvedReturnValue:"Approved Returns",
 netAfterApprovedReturns:"Net After Returns",
 cashTender:"Cash Tender",
 cardTender:"Card Tender"
};
export default function RetailOperations(){
 const [token,setToken]=useState('');
 const [returnableOnly,setReturnableOnly]=useState(false);
 const lineName=(l:Row)=>[l.sku||l.variantId,l.product,l.color,l.size].filter(Boolean).join(' · ');
 const canReturn=(sale:Row)=>sale.status==='ACCEPTED'&&(sale.lines||[]).some((l:Row)=>l.quantity>l.returnedQty);
 const [receiptSearch,setReceiptSearch]=useState('');
 const [locations,setLocations]=useState<Row[]>([]),[location,setLocation]=useState('');
 const [sales,setSales]=useState<Row[]>([]),[returns,setReturns]=useState<Row[]>([]);
 const [summary,setSummary]=useState<Row|null>(null),[date,setDate]=useState(new Date().toISOString().slice(0,10));
 const [saleId,setSaleId]=useState(''),[variantId,setVariantId]=useState(''),[quantity,setQuantity]=useState('1');
 const [reason,setReason]=useState(''),[quarantine,setQuarantine]=useState(false);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [view,setView]=useState('Sales');
 const [salesPage,setSalesPage]=useState(0);
 const [returnsPage,setReturnsPage]=useState(0);
 const [recorded,setRecorded]=useState('');
 function clearReturn(){
  setSaleId('');setVariantId('');setQuantity('1');setReason('');setQuarantine(false);
 }
 function closeReturn(){
  if((reason||variantId||quantity!=='1'||quarantine)&&!window.confirm('Discard this unfinished return?'))return;
  clearReturn();setMessage('');
 }
 async function req(path:string,method='GET',body?:unknown,t=token){
  const r=await fetch(API+path,{method,credentials:'same-origin',headers:{'Content-Type':'application/json',},body:body?JSON.stringify(body):undefined});
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(Array.isArray(data.message)?data.message.join(', '):data.message||'HTTP '+r.status);
  return data;
 }
 useEffect(()=>{let active=true;
  (async()=>{try{
   const r=await fetch('/api/admin-session/status',{credentials:'same-origin',cache:'no-store'});
   const session=await r.json();

   if(!r.ok){
    throw new Error(
     session.message||'Session verification unavailable'
    );
   }

   if(session.sessionPresent===false){window.location.replace('/admin/finance-login?next='+encodeURIComponent(window.location.pathname));return;}
   if(session.sessionPresent!==true){
    throw new Error('Invalid session verification response');
   }

   const ls=await req('/retail-ops/locations','GET',undefined,'session');
   if(active){setToken('session');setLocations(ls);setLocation(ls[0]?.id||'');}
  }catch(e){if(active)setMessage('Unable to initialize session: '+String(e));}})();
  return ()=>{active=false};
 },[]);

 async function load(loc=location){if(!loc)return;setBusy(true);try{
  const q='?locationId='+encodeURIComponent(loc);
  const [s,r,d]=await Promise.all([req('/retail-ops/sales'+q),req('/retail-ops/returns'+q),req('/retail-ops/daily-summary'+q+'&date='+date)]);
  setSalesPage(0);setReturnsPage(0);
  setSales(s);setReturns(r);setSummary(d);setMessage('Refreshed');
 }catch(e){setMessage(String(e))}finally{setBusy(false)}}
 const wf30dSales=sales.filter(s=>
  (!returnableOnly||canReturn(s))&&
  [s.localSaleId,s.id,shortId(s.id),s.status,...(s.lines||[]).map((l:Row)=>lineName(l)+' '+(l.barcode||''))]
   .filter(Boolean)
   .join(' ')
   .toLowerCase()
   .includes(receiptSearch.trim().toLowerCase())
 );

 const selected=sales.find(s=>s.id===saleId);
 const eligible=(selected?.lines||[]).filter((l:Row)=>l.quantity>l.returnedQty);
 async function processReturn(){
  const line=eligible.find((l:Row)=>l.variantId===variantId);
  const count=Number(quantity);
  const remaining=line
   ?Number(line.quantity)-Number(line.returnedQty)
   :0;

  if(
   !selected||
   selected.status!=="ACCEPTED"||
   !line||
   reason.trim().length<3||
   !Number.isInteger(count)||
   count<1||
   count>remaining
  ){
   setMessage("Select an eligible sale and SKU, enter a valid quantity and provide a return reason.");
   return;
  }
  if(!confirm(
  lineName(line)+"\n"+(quarantine?"Quarantine requested":"Standard return")+"\n"+
  "Approve merchandise return for "+
  count+" unit(s)?\n\n"+
  "Stock will increase immediately unless the backend applies quarantine handling.\n"+
  "This action does NOT issue a payment refund."
 ))return;
  setBusy(true);try{
   const key=crypto.randomUUID();
   await req('/pos/returns','POST',{saleId,reason,idempotencyKey:key,lines:[{variantId,quantity:Number(quantity),quarantined:quarantine}]});
   setRecorded('Return recorded for '+(selected.localSaleId||selected.id)+'. Process the monetary refund separately and retain proof.');
   setSales([]);setReturns([]);setSummary(null);setSalesPage(0);setReturnsPage(0);clearReturn();setView('Approved returns');setMessage('');
   await load();
  }catch(e){setMessage(String(e))}finally{setBusy(false)}
 }
 return (
  <main data-wf-u2-page="admin/retail" style={{
   maxWidth:1200,
   margin:"0 auto",
   padding:"28px 20px 48px",
   fontFamily:"system-ui",
   color:"#172b4d"
  }}>
   <p>
    <a href="/retail-ops" className="wf-ui-text-link">
     Retail operations overview
    </a>
   </p>


   <header data-wf-u2-heading="true" style={{marginBottom:24}}>
    <div style={{
     color:"#ef3321",
     fontSize:12,
     fontWeight:700,
     letterSpacing:1
    }}>
     WALKIFY / RETAIL
    </div>

    <h1 data-wf-u2-title="true" style={{color:"#172438",margin:"8px 0"}}>
     Sales and Merchandise Returns
    </h1>

   </header>

   {!token?(
    <section data-wf-u2-panel="true" style={panel}>
     <p role="status">
      {message||'Verifying your authorized session.'}
      {' '}
      If sign-in is required, open{" "}
      <a href="/admin/finance-login">
       Finance Sign In
      </a>.
     </p>
    </section>
   ):(
    <>
     <section data-wf-u2-panel="true" style={panel}>
      <div style={{
       display:"flex",
       flexWrap:"wrap",
       alignItems:"end",
       gap:14
      }}>
       <label style={{display:"grid",gap:6}}>
        <strong>Branch</strong>
        <select
         style={control}
         value={location} disabled={busy}
         onChange={e=>{
          setReturnableOnly(false);setReceiptSearch('');setRecorded('');setMessage('');
          setLocation(e.target.value);
          setSales([]);
          setReturns([]);
          setSummary(null);
          setSaleId("");
          setVariantId("");
         }}
        >
         {locations.map(l=>(
          <option key={l.id} value={l.id}>
           {l.name} ({l.code})
          </option>
         ))}
        </select>
       </label>

       <label style={{display:"grid",gap:6}}>
        <strong>Reporting Date (UTC)</strong>
        <input
         style={control}
         type="date"
         value={date} disabled={busy}
         onChange={e=>{setDate(e.target.value);setSummary(null);setMessage('')}}
        />
       </label>

       <button
        style={primary}
        disabled={busy||!location}
        onClick={()=>void load()}
       >
        {busy?"Loading…":"Load Branch Records"}
       </button>
      </div>
      <small>The reporting date applies only to daily reconciliation.</small>
     </section>
     {recorded&&<p role="status" style={{...panel,background:'#fffbeb'}}>{recorded}</p>}
     {!saleId&&message&&<p role="status">{message}</p>}
     <div role="group" aria-label="Branch records" style={{display:'flex',gap:8,flexWrap:'wrap',marginBottom:16}}>
      {['Sales','Approved returns','Daily reconciliation'].map(name=>
       <button type="button" key={name} aria-pressed={view===name}
        style={view===name?primary:control} onClick={()=>setView(name)}>{name}</button>)}
     </div>
     {view==='Daily reconciliation'&&!summary&&!busy&&<p>Load branch records for the selected date.</p>}
     {view==='Daily reconciliation'&&summary&&(
      <section data-wf-u2-panel="true" style={panel}>
       <div className="wf30d-heading"><span>Daily controls</span><h2>Daily Reconciliation</h2></div>

       <p style={{color:"#64748b"}}>
        Financial summary for the selected
        branch and UTC reporting date.
       </p>

       <div style={{
        display:"grid",
        gridTemplateColumns:
         "repeat(auto-fit,minmax(min(100%,160px),1fr))",
        gap:12
       }}>
        {[
         "acceptedSales",
         "grossSales",
         "approvedReturnValue",
         "netAfterApprovedReturns",
         "cashTender",
         "cardTender"
        ].map(key=>(
         <div key={key} style={{
          padding:16,
          border:"1px solid #e2e8f0",
          background:"#f8fafc",
          borderRadius:9
         }}>
          <div style={{
           color:"#64748b",
           fontSize:12,
           marginBottom:8
          }}>
           {summaryLabels[key]}
          </div>

          <strong style={{
           color:"#104c72",
           fontSize:18
          }}>
           {key==="acceptedSales"
            ?String(summary[key]??0)
            :money(summary[key])}
          </strong>
         </div>
        ))}
       </div>

       {summary.note&&(
        <p style={{
         color:"#92400e",
         marginTop:16
        }}>
         {summary.note}
        </p>
       )}
      </section>
     )}
     {view==='Sales'&&(
     <section data-wf-u2-panel="true" style={panel}>
      <div className="wf30d-toolbar">
        <div className="wf30d-heading">
         <span>Transaction register</span>
         <h2>Recent sales</h2>
        </div>
        <span className="wf30d-count" role="status">
         {wf30dSales.length} of {sales.length} sales
        </span>
       </div>

       <label><input type="checkbox" checked={returnableOnly}
        onChange={e=>{setReturnableOnly(e.target.checked);setSalesPage(0)}}/> Returnable receipts only ({sales.filter(canReturn).length})</label>
       <div className="wf30d-receipt-search">
        <input
         type="search"
         aria-label="Search recent receipts by ID, SKU, product, barcode or status"
         placeholder="Receipt, SKU, product, barcode or status"
         value={receiptSearch}
         onChange={e=>{setReceiptSearch(e.target.value);setSalesPage(0)}}
        />
        {receiptSearch&&
         <button type="button"
          className="secondary"
          onClick={()=>{setReceiptSearch('');setSalesPage(0)}}>
          Clear
         </button>}
       </div>

       {sales.length>0&&!wf30dSales.length&&
        <div className="wf30d-empty" role="status">
         No matching receipt in the loaded sales.
        </div>}

      <p className="muted">Up to 100 recent sales. Select Return on an eligible receipt to review merchandise.</p>

      <div data-wf-u2-tablewrap="true" style={{overflowX:"auto"}}>
       <table data-wf-u2-table="true" style={{
        width:"100%",
        borderCollapse:"collapse",
        textAlign:"left"
       }}>
        <thead>
         <tr>
          {[
           "Sale",
           "Date",
           "Status",
           "Total",
           "Remaining Units","Action"
          ].map(label=>(
           <th key={label} style={{
            padding:12,
            borderBottom:"1px solid #cbd5e1"
           }}>
            {label}
           </th>
          ))}
         </tr>
        </thead>

        <tbody>
         {wf30dSales.slice(salesPage*20,salesPage*20+20).map(s=>(
          <tr key={s.id}>
           <td style={{padding:12}}>
            {s.localSaleId||shortId(s.id)}
            <details><summary>Items ({s.lines?.length??0})</summary>
             {(s.lines||[]).map((l:Row,i:number)=><p key={i}>{lineName(l)}<br/>
              Sold {l.quantity} · Returned {l.returnedQty} · Unit price {money(l.unitPrice)}</p>)}
            </details>
           </td>

           <td style={{padding:12}}>
            {new Date(s.soldAt).toLocaleString()}
           </td>

           <td style={{padding:12}}>
            {s.status}
           </td>

           <td style={{padding:12}}>
            {money(s.total)}
           </td>

           <td style={{padding:12}}>
            {(s.lines||[]).reduce(
             (total:number,line:Row)=>
              total+Math.max(
               0,
               Number(line.quantity)-
               Number(line.returnedQty)
              ),
             0
            )}
           </td>
           <td style={{padding:12}}>
            {canReturn(s)
             ?<button type="button" style={primary} disabled={busy} onClick={()=>{
               const candidates=(s.lines||[]).filter((l:Row)=>l.quantity>l.returnedQty);
               clearReturn();setMessage('');setSaleId(s.id);
               if(candidates.length===1)setVariantId(candidates[0].variantId);
              }}>Return</button>:'—'}
           </td>
          </tr>
         ))}
        </tbody>
       </table>
      </div>

      {sales.length===0&&(
       <p style={{color:"#64748b"}}>
        No sales loaded for this branch.
       </p>
      )}
      <RegisterPages page={salesPage} count={wf30dSales.length} size={20} onPage={setSalesPage}/>
     </section>)}
     {selected&&<RecordWorkspace title="Approve merchandise return"
      subtitle={String(selected.localSaleId||selected.id)+' · '+money(selected.total)}
      busy={busy} onBack={closeReturn} feedback={message?<p role="alert">{message}</p>:null}>
      <p style={{
       background:"#fffbeb",
       color:"#92400e",
       padding:12,
       borderRadius:8
      }}>
       Manager authorization is required.
       An approved return changes inventory.
       It does not automatically refund the customer.
      </p>

      <div style={{
       display:"grid",
       gridTemplateColumns:
        "repeat(auto-fit,minmax(min(100%,240px),1fr))",
       gap:16,
       marginBottom:16
      }}>

       <label style={{display:"grid",gap:6}}>
        <strong>Product / SKU</strong>
        <select
         style={control}
         value={variantId}
         onChange={e=>{setVariantId(e.target.value);setQuantity("1")}}
        >
         <option value="">Select SKU</option>

         {eligible.map((l:Row)=>(
          <option
           key={l.variantId}
           value={l.variantId}
          >
           {lineName(l)}
           {" — "}
           {l.quantity-l.returnedQty}
           {" available to return"}
          </option>
         ))}
        </select>
       </label>

       <label style={{display:"grid",gap:6}}>
        <strong>Return Quantity</strong>
        <input
         style={control}
         type="number"
         min="1"
         max={
          eligible.find(
           (l:Row)=>l.variantId===variantId
          )?.quantity-
          eligible.find(
           (l:Row)=>l.variantId===variantId
          )?.returnedQty||1
         }
         value={quantity}
         onChange={e=>setQuantity(e.target.value)}
        />
       </label>

       <label style={{display:"grid",gap:6}}>
        <strong>Return Reason</strong>
        <input
         style={control}
         maxLength={500}
         placeholder="Minimum 3 characters"
         value={reason}
         onChange={e=>setReason(e.target.value)}
        />
       </label>
      </div>

      <label style={{
       display:"flex",
       alignItems:"center",
       gap:9,
       marginBottom:18
      }}>
       <input
        type="checkbox"
        checked={quarantine}
        onChange={e=>setQuarantine(e.target.checked)}
       />
       Mark returned units as damaged / quarantine
      </label>

      <button
       style={{
        ...primary,
        background:"#ef3321",
        opacity:busy?0.6:1
       }}
       disabled={
        busy||
        !selected||
        selected.status!=="ACCEPTED"||
        !variantId||
        reason.trim().length<3||
        !Number.isInteger(Number(quantity))||
        Number(quantity)<1||
        Number(quantity)>(
         eligible.find(
          (l:Row)=>l.variantId===variantId
         )?.quantity-
         eligible.find(
          (l:Row)=>l.variantId===variantId
         )?.returnedQty||0
        )
       }
       onClick={()=>void processReturn()}
      >
       Approve Return and Update Stock
      </button>
     </RecordWorkspace>}
     {view==='Approved returns'&&(
     <section data-wf-u2-panel="true" style={panel}>
      <div className="wf30d-heading"><span>Return register</span><h2>Recent Approved Returns</h2></div>

      <div data-wf-u2-tablewrap="true" style={{overflowX:"auto"}}>
       <table data-wf-u2-table="true" style={{
        width:"100%",
        borderCollapse:"collapse",
        textAlign:"left"
       }}>
        <thead>
         <tr>
          {[
           "Return",
           "Original Sale",
           "Date",
           "Reason",
           "Value"
          ].map(label=>(
           <th key={label} style={{
            padding:12,
            borderBottom:"1px solid #cbd5e1"
           }}>
            {label}
           </th>
          ))}
         </tr>
        </thead>

        <tbody>
         {returns.slice(returnsPage*20,returnsPage*20+20).map(r=>(
          <tr key={r.id}>
           <td style={{padding:12}}>
            <span title={r.id}>
             {shortId(r.id)}
            </span>
           </td>

           <td style={{padding:12}}>
            <span title={r.saleId}>
             {shortId(r.saleId)}
            </span>
           </td>

           <td style={{padding:12}}>
            {new Date(r.createdAt).toLocaleString()}
           </td>

           <td style={{padding:12}}>
            {r.reason}
           </td>

           <td style={{padding:12}}>
            {money(r.amount)}
           </td>
          </tr>
         ))}
        </tbody>
       </table>
      </div>

      {returns.length===0&&(
       <p style={{color:"#64748b"}}>
        No approved returns loaded.
       </p>
      )}
      <RegisterPages page={returnsPage} count={returns.length} size={20} onPage={setReturnsPage}/>
     </section>)}
    </>
   )}
  </main>
 );
}
