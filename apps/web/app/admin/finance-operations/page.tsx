"use client";

import {RegisterPages} from '../RecordWorkspace';
import FinanceSections from '../FinanceSections';
import { useEffect, useState } from "react";

type Location = {
  id: string;
  code: string;
  name: string;
  type?: string;
};

type Compare = {
  from: string;
  to: string;
  truncated: boolean;
  rows: Array<{
    locationId: string;
    snapshotDate: string | null;
    pendingCount: number;
    pendingAmount: string;
    approvedCount: number;
    approvedAmount: string;
    recordedSettlementAmount: string;
  }>;
  warning: string;
};

type Exception = {
  type: string;
  id: string;
  invoiceId: string;
  amount: string;
  note: string;
};

type Statement = {
  invoice: {
    invoiceNumber: string;
    totalAmount: string;
  };
  verifiedEvidenceAmount: string;
  remainingAgainstVerifiedEvidence: string;
  truncated: boolean;
  warning: string;
  requests: unknown[];
  settlements: unknown[];
};

const panel: React.CSSProperties = {
  background: "#fff",
  border: "1px solid #dbe3ed",
  borderRadius: 12,
  padding: 20,
  marginBottom: 20
};

const input: React.CSSProperties = {
  padding: 10,
  border: "1px solid #cbd5e1",
  borderRadius: 7,
  background: "#fff",
  maxWidth: "100%"
};

const money = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n)
    ? "PKR " + n.toLocaleString("en-PK", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })
    : String(value ?? "—");
};

const csv = (value: unknown) => {
  let s = String(value ?? "");
  if (/^[\s]*[=+@\-\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
};

function download(
  filename: string,
  headers: string[],
  rows: unknown[][]
) {
  const content = [
    headers.map(csv).join(","),
    ...rows.map(row => row.map(csv).join(","))
  ].join("\r\n");

  const url = URL.createObjectURL(
    new Blob(["\uFEFF", content], {
      type: "text/csv;charset=utf-8"
    })
  );

  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}


// R11_E3_PURCHASING_FINANCE_WORKSPACE

type PurchaseFinanceRow={
 id:string;
 reference:string;
 supplierName:string;
 status:string;
 orderedUnits:number;
 receivedUnits:number;
 outstandingUnits:number;
 orderedValue:string;
 receivedValue:string;
 outstandingValue:string;
};

type PurchaseFinanceSupplier={
 supplierId:string;
 supplierCode:string;
 supplierName:string;
 orders:number;
 orderedValue:string;
 receivedValue:string;
 outstandingValue:string;
};

type PurchaseFinanceReport={
 currency:string;
 from:string;
 to:string;
 generatedAt:string;
 summary:{
  orders:number;
  suppliers:number;
  orderedUnits:number;
  receivedUnits:number;
  outstandingUnits:number;
  orderedValue:string;
  receivedValue:string;
  outstandingValue:string;
 };
 suppliers:PurchaseFinanceSupplier[];
 rows:PurchaseFinanceRow[];
 notes:string[];
};

function PurchaseFinanceWorkspace({onAccess}:{onAccess:(ok:boolean)=>void}){
 const [breakdown,setBreakdown]=useState('Suppliers');
 const [supplierPage,setSupplierPage]=useState(0);
 const [orderPage,setOrderPage]=useState(0);

 const today=()=>new Intl.DateTimeFormat(
  'en-CA',
  {
   timeZone:'Asia/Karachi',
   year:'numeric',
   month:'2-digit',
   day:'2-digit'
  }
 ).format(new Date());

 const[from,setFrom]=useState(
  ()=>today().slice(0,7)+'-01'
 );

 const[to,setTo]=useState(today);
 const[warehouse,setWarehouse]=useState('');
 const[warehouses,setWarehouses]=useState<Location[]>([]);
 const[report,setReport]=useState<PurchaseFinanceReport|null>(null);
 const[busy,setBusy]=useState(false);
 const[error,setError]=useState('');
 const[allowed,setAllowed]=useState(false);

 useEffect(()=>{

  let active=true;

  async function initialize(){

   try{

    const sessionResponse=await fetch(
     '/api/admin-session/status',
     {credentials:'same-origin',cache:'no-store'}
    );

    if(!sessionResponse.ok)return;

    const session=await sessionResponse.json();

    if(
     !Array.isArray(session.roles)||
     !session.roles.some(
      (role:string)=>[
       'SUPER_ADMIN',
       'FINANCE_OFFICER',
       'FINANCE_MANAGER'
      ].includes(role)
     )
    )return;

    if(active){setAllowed(true);onAccess(true);}

    if(!session.roles.includes('SUPER_ADMIN')){
     return;
    }

    const response=await fetch(
     '/api/v1/inventory/locations',
     {credentials:'same-origin',cache:'no-store'}
    );

    if(!response.ok){
     throw Error('Unable to load warehouses');
    }

    const rows=await response.json();

    if(!Array.isArray(rows)){
     throw Error('Unexpected location response');
    }

    if(active)setWarehouses(
     rows.filter(
      (row:Location)=>row.type==='WAREHOUSE'
     )
    );

   }catch(e){

    if(active)setError(
     e instanceof Error?e.message:String(e)
    );

   }
  }

  void initialize();

  return ()=>{active=false;};

 },[]);

 async function load(){

  if(busy)return;

  setReport(null);
  setError('');

  if(!from||!to||from>to){
   setError('Select a valid reporting period.');
   return;
  }

  setBusy(true);

  try{

   const query=new URLSearchParams({from,to});

   if(warehouse){
    query.set('warehouseId',warehouse);
   }

   const response=await fetch(
    '/api/v1/purchasing/financial-summary?'+query,
    {credentials:'same-origin',cache:'no-store'}
   );

   const data=await response.json().catch(()=>null);

   if(!response.ok){

    throw Error(
     Array.isArray(data?.message)
      ?data.message.join(', ')
      :data?.message||'Unable to load purchase finance'
    );
   }

   if(
    data?.currency!=='PKR'||
    !data.summary||
    !Array.isArray(data.rows)||
    !Array.isArray(data.suppliers)||
    !Array.isArray(data.notes)
   ){
    throw Error('Unexpected financial report response');
   }

   setOrderPage(0);setSupplierPage(0);setReport(data as PurchaseFinanceReport);

  }catch(e){

   setError(e instanceof Error?e.message:String(e));

  }finally{

   setBusy(false);

  }
 }

 if(!allowed)return null;

 const cardStyle:React.CSSProperties={
  padding:18,
  border:'1px solid #e2e8f0',
  borderRadius:10,
  background:'#f8fafc'
 };

 const cell:React.CSSProperties={
  padding:'10px 8px',
  borderBottom:'1px solid #e2e8f0',
  textAlign:'left',
  whiteSpace:'nowrap'
 };

 return <section data-wf-u2-panel="true" style={panel}>

  <h2 style={{color:'#172b3a'}}>
   Purchasing & acquisition finance
  </h2>

  <p style={{color:'#64748b'}}>
   Original acquisition costs, received merchandise
   and outstanding purchasing commitments.
  </p>

  <div style={{
   display:'grid',
   gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,170px),1fr))",
   gap:12,
   alignItems:'end',
   marginBottom:18
  }}>

   <label>Order date from
    <input
     type="date"
     style={{...input,display:'block',width:'100%'}}
     value={from}
     disabled={busy}
     onChange={e=>{
      setFrom(e.target.value);
      setReport(null);
     }}
    />
   </label>

   <label>Order date to
    <input
     type="date"
     style={{...input,display:'block',width:'100%'}}
     value={to}
     disabled={busy}
     onChange={e=>{
      setTo(e.target.value);
      setReport(null);
     }}
    />
   </label>

   <label>Warehouse
    <select
     style={{...input,display:'block',width:'100%'}}
     value={warehouse}
     disabled={busy}
     onChange={e=>{
      setWarehouse(e.target.value);
      setReport(null);
     }}
    >
     <option value="">All warehouses</option>
     {warehouses.map(w=>
      <option key={w.id} value={w.id}>
       {w.name}
      </option>
     )}
    </select>
   </label>

   <button disabled={busy} onClick={()=>void load()}>
    {busy?'Loading...':'Load purchase finance'}
   </button>

  </div>

  {error&&<p role="alert" style={{color:'#b91c1c'}}>
   {error}
  </p>}

  {report&&<>

   <div style={{
    display:'grid',
    gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,210px),1fr))",
    gap:12
   }}>

    {[
     {
      label:'Purchase order value',
      value:money(report.summary.orderedValue),
      detail:report.summary.orderedUnits+' units ordered'
     },
     {
      label:'Received acquisition value',
      value:money(report.summary.receivedValue),
      detail:report.summary.receivedUnits+' units received'
     },
     {
      label:'Outstanding commitments',
      value:money(report.summary.outstandingValue),
      detail:report.summary.outstandingUnits+' units outstanding'
     },
     {
      label:'Purchase orders',
      value:String(report.summary.orders),
      detail:report.summary.suppliers+' suppliers'
     }
    ].map(metric=>

     <div key={metric.label} style={cardStyle}>

      <div style={{
       color:'#64748b',
       fontSize:13
      }}>
       {metric.label}
      </div>

      <strong style={{
       display:'block',
       fontSize:23,
       color:'#172b3a',
       margin:'10px 0'
      }}>
       {metric.value}
      </strong>

      <small style={{color:'#64748b'}}>
       {metric.detail}
      </small>

     </div>

    )}

   </div>

   <FinanceSections label="Acquisition details" value={breakdown}
    options={['Suppliers','Purchase orders']} onChange={setBreakdown}/>
   {breakdown==='Suppliers'&&<>
   <RegisterPages page={supplierPage} count={report.suppliers.length} size={15} onPage={setSupplierPage}/>
   <h3>Supplier acquisition summary</h3>

   <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

    <table data-wf-u2-table="true" style={{
     width:'100%',
     borderCollapse:'collapse'
    }}>

     <thead>
      <tr>
       {[
        'Supplier',
        'Orders',
        'Ordered value',
        'Received value',
        'Outstanding'
       ].map(h=><th key={h} style={cell}>{h}</th>)}
      </tr>
     </thead>

     <tbody>

      {report.suppliers.slice(supplierPage*15,supplierPage*15+15).map(s=>

       <tr key={s.supplierId}>
        <td style={cell}>{s.supplierName}</td>
        <td style={cell}>{s.orders}</td>
        <td style={cell}>{money(s.orderedValue)}</td>
        <td style={cell}>{money(s.receivedValue)}</td>
        <td style={cell}>{money(s.outstandingValue)}</td>
       </tr>

      )}

     </tbody>

    </table>

   </div>
   </>}
   {breakdown==='Purchase orders'&&<>
   <RegisterPages page={orderPage} count={report.rows.length} size={15} onPage={setOrderPage}/>
   <h3>Purchase order financial breakdown</h3>

   <button
    onClick={()=>download(
     'purchase-finance-'+report.from+'-'+report.to+'.csv',
     [
      'Reference','Supplier','Status',
      'Ordered units','Received units','Outstanding units',
      'Ordered value PKR','Received value PKR',
      'Outstanding value PKR'
     ],
     report.rows.map(r=>[
      r.reference,r.supplierName,r.status,
      r.orderedUnits,r.receivedUnits,r.outstandingUnits,
      r.orderedValue,r.receivedValue,r.outstandingValue
     ])
    )}
   >
    Export purchase finance CSV
   </button>

   <div data-wf-u2-tablewrap="true" style={{
    overflowX:'auto',
    marginTop:12
   }}>

    <table data-wf-u2-table="true" style={{
     width:'100%',
     borderCollapse:'collapse'
    }}>

     <thead>
      <tr>
       {[
        'Reference','Supplier','Status',
        'Ordered','Received','Outstanding'
       ].map(h=><th key={h} style={cell}>{h}</th>)}
      </tr>
     </thead>

     <tbody>

      {report.rows.slice(orderPage*15,orderPage*15+15).map(r=>

       <tr key={r.id}>
        <td style={cell}>{r.reference}</td>
        <td style={cell}>{r.supplierName}</td>
        <td style={cell}>{r.status}</td>
        <td style={cell}>{money(r.orderedValue)}</td>
        <td style={cell}>{money(r.receivedValue)}</td>
        <td style={cell}>{money(r.outstandingValue)}</td>
       </tr>

      )}

     </tbody>

    </table>

   </div>

   {!report.rows.length&&<p>
    No purchase orders found for this period.
   </p>}
   </>}
   <div style={{
    marginTop:18,
    color:'#64748b',
    fontSize:12
   }}>

    {report.notes.map(note=>
     <p key={note}>{note}</p>
    )}

   </div>

  </>}

 </section>;
}

export default function FinanceOperations() {
  const [canPurchase,setCanPurchase]=useState(false);
  const [reportView,setReportView]=useState('Branch comparison');
  const [exceptionPage,setExceptionPage]=useState(0);
  const [locations, setLocations] = useState<Location[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [locationsLoading, setLocationsLoading] = useState(true);
  const [locationsError, setLocationsError] = useState("");

  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [invoiceId, setInvoiceId] = useState("");
  const [showInvoice, setShowInvoice] = useState(false);

  const [compare, setCompare] = useState<Compare | null>(null);
  const [exceptions, setExceptions] = useState<Exception[]>([]);
  const [exceptionWarning, setExceptionWarning] = useState("");
  const [statement, setStatement] = useState<Statement | null>(null);

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function get(url: string) {
    const response = await fetch(url, {
      credentials: "include",
      cache: "no-store"
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      const message = Array.isArray(data?.message)
        ? data.message.join(", ")
        : data?.message;

      throw new Error(
        message || `Request failed (${response.status}).`
      );
    }

    return data;
  }

  useEffect(() => {
    let active = true;

    async function loadLocations() {
      try {
        const raw = await get("/api/v1/inventory/locations");

        const items = Array.isArray(raw)
          ? raw
          : Array.isArray(raw?.locations)
            ? raw.locations
            : Array.isArray(raw?.data)
              ? raw.data
              : [];

        const authorized = items
          .filter((item: any) =>
            item &&
            typeof item.id === "string" &&
            item.active !== false &&
            (item.type === "BRANCH" || item.type === "WAREHOUSE")
          )
          .map((item: any) => ({
            id: item.id,
            code: String(item.code || ""),
            name: String(item.name || item.code || "Location"),
            type: item.type
          })) as Location[];

        if (active) {
          setLocations(authorized);
        }
      } catch (e) {
        if (active) {
          setLocationsError(
            e instanceof Error ? e.message : String(e)
          );
        }
      } finally {
        if (active) setLocationsLoading(false);
      }
    }

    void loadLocations();

    return () => {
      active = false;
    };
  }, []);

  function toggleLocation(id: string) {
    setSelected(previous =>
      previous.includes(id)
        ? previous.filter(x => x !== id)
        : previous.length < 10
          ? [...previous, id]
          : previous
    );
  }

  function locationName(id: string) {
    const location = locations.find(x => x.id === id);
    return location
      ? `${location.code} — ${location.name}`
      : id;
  }

  async function run() {
    setError("");
    setCompare(null);
    setExceptionPage(0);setExceptions([]);
    setExceptionWarning("");
    setStatement(null);

    if (locationsLoading || locationsError) {
      setError(locationsError || "Locations are still loading.");
      return;
    }

    if (!selected.length || selected.length > 10) {
      setError("Select between 1 and 10 locations.");
      return;
    }

    if (selected.some(id => !locations.some(x => x.id === id))) {
      setError("An unauthorized location was selected.");
      return;
    }

    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(from) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(to)
    ) {
      setError("Select both reporting dates.");
      return;
    }

    if (from > to) {
      setError("Start date cannot exceed end date.");
      return;
    }

    setLoading(true);

    try {
      const query = new URLSearchParams({
        locationIds: selected.join(","),
        from,
        to
      });

      const result = await get(
        `/api/v1/finance-operations/compare?${query.toString()}`
      );

      setCompare(result as Compare);

      if (selected.length === 1) {
        const id = selected[0];

        const exceptionResult = await get(
          `/api/v1/finance-operations/exceptions?locationId=${encodeURIComponent(id)}`
        );

        setExceptions(exceptionResult.items ?? []);
        setExceptionWarning(
          exceptionResult.truncated
            ? "Exception results truncated."
            : exceptionResult.warning ?? ""
        );
      }

      if (invoiceId.trim()) {
        const result = await get(
          `/api/v1/finance-operations/invoice-statement?invoiceId=${encodeURIComponent(invoiceId.trim())}`
        );

        setStatement(result as Statement);
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Unable to load reports."
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main data-wf-u2-page="admin/finance-operations" style={{
      maxWidth: 1200,
      margin: "0 auto",
      padding: "28px 20px 48px",
      fontFamily: "system-ui",
      color: "#172b4d"
    }}>
      <header data-wf-u2-heading="true" style={{ marginBottom: 24 }}>
        <div style={{
          color: "#ef3321",
          fontSize: 12,
          fontWeight: 700,
          letterSpacing: 1
        }}>
          WALKIFY / FINANCE
        </div>

        <h1 data-wf-u2-title="true" style={{
          color: "#104c72",
          margin: "8px 0"
        }}>
          Finance Operations
        </h1>

        <p style={{ color: "#64748b" }}>
          Compare branches, review financial exceptions
          and retrieve invoice statements.
          Recorded settlement evidence is not bank confirmation.
        </p>
      </header>

      {canPurchase&&<FinanceSections label="Finance reports" options={['Branch comparison','Purchasing']}
       value={reportView} onChange={setReportView} disabled={loading}/>}
      <div hidden={reportView!=='Purchasing'}>
       <PurchaseFinanceWorkspace onAccess={setCanPurchase}/>
      </div>
      <div hidden={reportView!=='Branch comparison'}>

      <section data-wf-u2-panel="true" style={panel}>
        <h2 style={{ color: "#104c72" }}>
          Reporting Filters
        </h2>

        <div style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,220px),1fr))",
          gap: 18
        }}>
          <div>
            <strong>Select Locations</strong>

            <p style={{
              color: "#64748b",
              fontSize: 12
            }}>
              Choose up to 10 locations.
              Select one to include financial exceptions.
            </p>

            <div style={{
              maxHeight: 220,
              overflowY: "auto",
              border: "1px solid #dbe3ed",
              borderRadius: 8,
              padding: 10
            }}>
              {locationsLoading && <p>Loading locations…</p>}

              {locations.map(location => (
                <label key={location.id} style={{
                  display: "flex",
                  gap: 8,
                  padding: "7px 4px",
                  cursor: "pointer"
                }}>
                  <input
                    type="checkbox"
                    checked={selected.includes(location.id)}
                    disabled={
                      loading ||
                      (!selected.includes(location.id) &&
                       selected.length >= 10)
                    }
                    onChange={() => toggleLocation(location.id)}
                  />
                  <span>
                    {location.code} — {location.name}
                  </span>
                </label>
              ))}
            </div>

            <p style={{ fontSize: 12 }}>
              {selected.length} selected
            </p>

            {locationsError && (
              <p role="alert" style={{ color: "#b91c1c" }}>
                {locationsError}
              </p>
            )}
          </div>

          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 6 }}>
              <strong>From Date</strong>
              <input
                type="date"
                style={input}
                value={from}
                onChange={e => setFrom(e.target.value)}
              />
            </label>

            <label style={{ display: "grid", gap: 6 }}>
              <strong>To Date</strong>
              <input
                type="date"
                style={input}
                value={to}
                onChange={e => setTo(e.target.value)}
              />
            </label>
          </div>
        </div>

        <details
          style={{ marginTop: 18 }}
          open={showInvoice}
          onToggle={e => setShowInvoice(e.currentTarget.open)}
        >
          <summary style={{
            cursor: "pointer",
            fontWeight: 600
          }}>
            Invoice Statement Lookup (Optional)
          </summary>

          <div style={{ marginTop: 12 }}>
            <label style={{ display: "grid", gap: 6 }}>
              Invoice ID
              <input
                style={input}
                placeholder="Enter invoice ID"
                value={invoiceId}
                onChange={e => setInvoiceId(e.target.value)}
              />
            </label>
          </div>
        </details>

        <button
          type="button"
          disabled={loading || locationsLoading || !!locationsError}
          onClick={() => void run()}
          style={{
            marginTop: 18,
            background: "#104c72",
            color: "#fff",
            border: 0,
            borderRadius: 8,
            padding: "12px 20px",
            cursor: "pointer"
          }}
        >
          {loading ? "Loading…" : "Generate Finance Report"}
        </button>
      </section>

      {error && (
        <p role="alert" style={{ color: "#b91c1c" }}>
          {error}
        </p>
      )}

      {compare && (
        <section data-wf-u2-panel="true" style={panel}>
          <h2 style={{ color: "#104c72" }}>
            Branch Financial Comparison
          </h2>

          <div data-wf-u2-tablewrap="true" style={{ overflowX: "auto" }}>
            <table data-wf-u2-table="true" style={{
              width: "100%",
              borderCollapse: "collapse"
            }}>
              <thead>
                <tr>
                  {[
                    "Location",
                    "Snapshot",
                    "Pending",
                    "Approved",
                    "Recorded Evidence"
                  ].map(heading => (
                    <th key={heading} style={{
                      padding: 12,
                      textAlign: "left",
                      borderBottom: "1px solid #dbe3ed"
                    }}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody>
                {compare.rows.map(row => (
                  <tr key={row.locationId}>
                    <td style={{ padding: 12 }}>
                      {locationName(row.locationId)}
                    </td>
                    <td style={{ padding: 12 }}>
                      {row.snapshotDate ?? "No snapshot"}
                    </td>
                    <td style={{ padding: 12 }}>
                      {row.pendingCount}
                      <div>{money(row.pendingAmount)}</div>
                    </td>
                    <td style={{ padding: 12 }}>
                      {row.approvedCount}
                      <div>{money(row.approvedAmount)}</div>
                    </td>
                    <td style={{ padding: 12 }}>
                      {money(row.recordedSettlementAmount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {(compare.warning || compare.truncated) && (
            <p role="alert" style={{ color: "#b45309" }}>
              {compare.warning}
              {compare.truncated && " Results truncated."}
            </p>
          )}

          <button
            disabled={compare.truncated}
            onClick={() => download(
              "walkify-branch-comparison.csv",
              [
                "Location",
                "Snapshot date",
                "Pending count",
                "Pending amount",
                "Approved count",
                "Approved amount",
                "Recorded evidence"
              ],
              compare.rows.map(row => [
                locationName(row.locationId),
                row.snapshotDate,
                row.pendingCount,
                row.pendingAmount,
                row.approvedCount,
                row.approvedAmount,
                row.recordedSettlementAmount
              ])
            )}
          >
            Export Comparison CSV
          </button>
        </section>
      )}

      {statement && (
        <section data-wf-u2-panel="true" style={panel}>
          <h2 style={{ color: "#104c72" }}>
            Invoice Statement: {statement.invoice.invoiceNumber}
          </h2>

          <div style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,180px),1fr))",
            gap: 12
          }}>
            {[
              ["Invoice Total", statement.invoice.totalAmount],
              ["Verified Staff Evidence", statement.verifiedEvidenceAmount],
              ["Remaining Against Evidence", statement.remainingAgainstVerifiedEvidence]
            ].map(([label, value]) => (
              <div key={label} style={{
                padding: 16,
                background: "#f8fafc",
                borderRadius: 8
              }}>
                <div style={{
                  fontSize: 12,
                  color: "#64748b"
                }}>
                  {label}
                </div>
                <strong>{money(value)}</strong>
              </div>
            ))}
          </div>

          {(statement.warning || statement.truncated) && (
            <p role="alert" style={{ color: "#b45309" }}>
              {statement.warning}
              {statement.truncated && " Statement truncated."}
            </p>
          )}
        </section>
      )}

      {(exceptions.length > 0 || exceptionWarning) && (
        <section data-wf-u2-panel="true" style={panel}>
          <h2 style={{ color: "#104c72" }}>
            Financial Exceptions ({exceptions.length})
          </h2>

          <RegisterPages page={exceptionPage} size={10} count={exceptions.length} onPage={setExceptionPage}/>
          {exceptions.slice(exceptionPage*10,exceptionPage*10+10).map(item => (
            <div key={item.type + item.id} style={{
              padding: 12,
              borderBottom: "1px solid #e2e8f0"
            }}>
              <strong>{item.type}</strong>
              <div>Invoice: {item.invoiceId}</div>
              <div>Amount: {money(item.amount)}</div>
              <div style={{ color: "#64748b" }}>
                {item.note}
              </div>
            </div>
          ))}

          {exceptionWarning && (
            <p role="alert" style={{ color: "#b45309" }}>
              {exceptionWarning}
            </p>
          )}

          <button
            disabled={
              exceptionWarning.toLowerCase().includes("truncated")
            }
            onClick={() => download(
              "walkify-finance-exceptions.csv",
              ["Type", "Record ID", "Invoice ID", "Amount", "Note"],
              exceptions.map(item => [
                item.type,
                item.id,
                item.invoiceId,
                item.amount,
                item.note
              ])
            )}
          >
            Export Exceptions CSV
          </button>
        </section>
      )}
      </div>
    </main>
  );
}
