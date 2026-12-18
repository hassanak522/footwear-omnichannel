'use client';

import {useEffect,useMemo,useRef,useState} from 'react';

import type {PlanRow} from './ReplenishmentPlanModel';

import {
 compareContract,netRequirement,packProposal
} from './ProcurementGapModel';

import type {
 Context,Gap
} from './ProcurementGapModel';

type Performance={
 supplierId:string;
 orders:number;
 acceptedFulfillmentPercentage:number|null;
 onTimeCompletionPercentage:number|null;
 rejectionPercentage:number|null;
};

const money=(cents:number)=>
 (cents/100).toLocaleString('en-PK',{
  minimumFractionDigits:2,
  maximumFractionDigits:2
 });

async function api<T>(url:string,body?:unknown):Promise<T>{
 const res=await fetch('/api/v1/procurement/'+url,{
  credentials:'same-origin',
  cache:'no-store',
  ...(body===undefined?{}:{
   method:'POST',
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify(body)
  })
 });

 const value=await res.json().catch(()=>({}));

 if(!res.ok)
  throw Error(Array.isArray(value.message)?
   value.message.join('; '):
   value.message||'HTTP '+res.status);

 return value as T;
}

export default function ProcurementGapPlanner({
 warehouseId,snapshotAt,rows,disabled,onLockChange
}:{
 warehouseId:string;
 snapshotAt:string;
 rows:PlanRow[];
 disabled:boolean;
 onLockChange:(locked:boolean)=>void;
}){
 const [search,setSearch]=useState('');
 const [selected,setSelected]=useState<string[]>([]);
 const [context,setContext]=useState<Context|null>(null);
 const [performance,setPerformance]=useState<Performance[]>([]);
 const [performanceError,setPerformanceError]=useState('');
 const [contractId,setContractId]=useState('');
 const [preferCartons,setPreferCartons]=useState(true);
 const [note,setNote]=useState('');
 const [loading,setLoading]=useState(false);
 const [sending,setSending]=useState(false);
 const [pending,setPending]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 const retry=useRef<Record<string,unknown>|null>(null);
 const lock=useRef(false);

 const locked=disabled||loading||sending||pending;

 useEffect(()=>()=>onLockChange(false),[onLockChange]);

 const gaps=useMemo(()=>{
  const map=new Map<string,Gap>();

  for(const r of rows){
   if(r.blocked||r.unmet<=0)continue;

   const old=map.get(r.id);

   if(old){
    old.grossGap+=r.unmet;
   }else{
    map.set(r.id,{
     variantId:r.id,
     sku:r.sku,
     productTitle:r.productTitle,
     size:r.size,
     color:r.color,
     sourceVersion:r.sourceVersion,
     grossGap:r.unmet
    });
   }
  }

  return [...map.values()].sort((a,b)=>
   b.grossGap-a.grossGap||a.sku.localeCompare(b.sku)
  );
 },[rows]);

 const matching=gaps.filter(g=>
  [g.sku,g.productTitle,g.size,g.color]
   .join(' ').toLowerCase()
   .includes(search.trim().toLowerCase())
 );

 const displayed=matching.slice(0,200);

 const chosen=gaps.filter(g=>selected.includes(g.variantId));

 function updateSelection(next:string[]){
  if(next.length>250){
   setError('Select no more than 250 SKUs for one comparison.');
   return;
  }

  setSelected(next);
  setContext(null);
  setContractId('');
  setNotice('');
  setError('');
 }

 async function loadContext(){
  if(locked||!chosen.length)return;

  if(Date.now()-new Date(snapshotAt).getTime()>30*60000){
   setError('The R18 demand snapshot is older than 30 minutes. Refresh the replenishment planner.');
   return;
  }

  setLoading(true);
  setError('');
  setContext(null);
  setContractId('');
  setPerformanceError('');

  try{
   const [result,supplierPerformance]=await Promise.all([
    api<Context>('replenishment-plan-context',{
     warehouseId,
     variantIds:chosen.map(g=>g.variantId)
    }),
    api<{rows:Performance[]}>('execution/supplier-performance')
     .catch(e=>{
      setPerformanceError(
       e instanceof Error?e.message:'Performance register unavailable'
      );
      return {rows:[] as Performance[]};
     })
   ]);

   if(result.warehouseId!==warehouseId||
      !Array.isArray(result.coverage)||
      !Array.isArray(result.contracts)||
      !Array.isArray(result.templates)||
      !Array.isArray(result.history))
    throw Error('Invalid purchasing planning response');

   setContext(result);
   setPerformance(
    Array.isArray(supplierPerformance.rows)?
     supplierPerformance.rows:[]
   );
  }catch(e){
   setError(e instanceof Error?e.message:'Unable to load supplier comparison');
  }finally{
   setLoading(false);
  }
 }

 const comparisons=useMemo(()=>{
  if(!context)return {rows:[],error:''};

  try{
   return {
    rows:context.contracts.map(c=>
     compareContract(chosen,context,c)
    ).sort((a,b)=>
     Number(b.ready)-Number(a.ready)||
     a.total-b.total||
     a.contract.code.localeCompare(b.contract.code)
    ),
    error:''
   };
  }catch(e){
   return {
    rows:[],
    error:e instanceof Error?e.message:'Invalid supplier proposal'
   };
  }
 },[chosen,context]);

 const proposal=comparisons.rows.find(
  p=>p.contract.id===contractId
 );

 const packing=useMemo(()=>{
  if(!proposal?.ready||!context)return null;

  try{
   return packProposal(
    proposal.lines,context.templates,preferCartons
   );
  }catch{
   return null;
  }
 },[proposal,context,preferCartons]);

 const coverageMap=new Map(
  (context?.coverage??[]).map(c=>[c.variantId,c])
 );

 const historyMap=new Map(
  (context?.history??[]).map(h=>[
   h.supplierId+':'+h.variantId,h
  ])
 );

 const supplierPerformance=new Map(
  performance.map(p=>[p.supplierId,p])
 );

 async function createDraft(){
  if(lock.current||disabled||loading)return;

  if(!retry.current){
   if(!proposal?.ready||!packing||!context)return;

   if(Date.now()-new Date(snapshotAt).getTime()>30*60000){
    setError('Refresh the R18 demand snapshot before creating the draft.');
    return;
   }

   if(!window.confirm(
    'Create a DRAFT purchase requisition for '+
    packing.totalPairs+' pairs from '+
    proposal.contract.supplier.name+
    '? Estimated merchandise value: PKR '+money(proposal.total)+
    '. No purchase order will be approved or issued.'
   ))return;

   const request={
    requestId:crypto.randomUUID(),
    requestingLocationId:warehouseId,
    destinationLocationId:warehouseId,
    supplierId:proposal.contract.supplier.id,
    purpose:'RETAIL_MERCHANDISE',
    reason:(
     'R19 replenishment gap proposal. Contract '+
     proposal.contract.code+
     ' version '+proposal.contract.version+
     '. '+note.trim()
    ).slice(0,950),
    lines:proposal.lines.map(l=>({
     variantId:l.variantId,
     quantity:l.quantity,
     estimatedUnitCost:l.unitCost
    })),
    cartonPlan:packing.cartonPlan,
    planningEvidence:{
     contractId:proposal.contract.id,
     contractVersion:proposal.contract.version,
     templateVersions:packing.templateVersions,
     lines:proposal.lines.map(l=>({
      variantId:l.variantId,
      grossGap:l.grossGap,
      sourceVersion:l.sourceVersion,
      issued:l.issued,
      prepared:l.prepared,
      requisitions:l.requisitions,
      legacy:l.legacy
     }))
    }
   };

   if(new TextEncoder().encode(JSON.stringify(request)).length>60000){
    setError('Proposal exceeds API payload limit. Select fewer SKUs.');
    return;
   }

   retry.current=request;
   setPending(true);
  }

  lock.current=true;
  setSending(true);
  onLockChange(true);
  setError('');

  try{
   const res=await fetch('/api/v1/procurement/requisitions',{
    method:'POST',
    credentials:'same-origin',
    cache:'no-store',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(retry.current)
   });

   const result=await res.json().catch(()=>({}));

   if(!res.ok){
    const message=Array.isArray(result.message)?
     result.message.join('; '):
     result.message||'HTTP '+res.status;

    if([400,401,403,404,409,413,415,422].includes(res.status)){
     retry.current=null;
     setPending(false);
     setContext(null);
     setContractId('');
     onLockChange(false);

     throw Error(message+'. Refresh the purchasing comparison.');
    }

    throw Error(message+'. Outcome uncertain; retry the same saved request.');
   }

   if(typeof result.id!=='string'||
      typeof result.reference!=='string')
    throw Error('Outcome uncertain. Retry the original requisition request.');

   retry.current=null;
   setPending(false);
   setSelected([]);
   setContext(null);
   setContractId('');
   setNote('');
   onLockChange(false);

   setNotice(
    'Draft requisition created: '+result.reference+
    '. Open Procurement to review, submit and approve this requisition.'
   );
  }catch(e){
   setError(
    (e instanceof Error?e.message:'Request failed')+
    (retry.current?
     ' Do not leave this workspace until the saved request is resolved.':'')
   );
  }finally{
   lock.current=false;
   setSending(false);

   if(!retry.current)onLockChange(false);
  }
 }

 function discard(){
  if(sending)return;

  if(!window.confirm(
   'Check the Procurement requisition register first. '+
   'After verifying the uncertain request, discard this saved retry?'
  ))return;

  retry.current=null;
  setPending(false);
  onLockChange(false);
  setContext(null);
  setContractId('');
  setError('');
 }

 return <section className="card stack">
  <h2>Intelligent procurement planning</h2>

  <p className="muted">
   Convert uncovered R18 warehouse demand into supplier-specific
   draft purchase requisitions. Existing procurement approvals
   and purchase-order execution remain unchanged.
  </p>

  {notice&&<p role="status">{notice}</p>}
  {error&&<p className="error" role="alert">{error}</p>}

  {!pending&&<p><a href="/procurement">Open Procurement register</a></p>}

  {!gaps.length&&<p className="muted">
   No purchasing gaps remain in the selected replenishment plan.
  </p>}

  {gaps.length>0&&<>
   <div className="grid">
    <div className="card">
     <span className="muted">SKUs with uncovered demand</span>
     <div className="metric">{gaps.length}</div>
    </div>

    <div className="card">
     <span className="muted">Gross purchasing-gap pairs</span>
     <div className="metric">
      {gaps.reduce((n,g)=>n+g.grossGap,0)}
     </div>
    </div>

    <div className="card">
     <span className="muted">Selected SKU lines</span>
     <div className="metric">{chosen.length}</div>
    </div>
   </div>

   <label>Find purchasing-gap SKUs
    <input
     value={search}
     disabled={locked}
     placeholder="Product, SKU, size, color"
     onChange={e=>setSearch(e.target.value)}
    />
   </label>

   <div className="row">
    <button type="button" className="secondary"
     disabled={locked||!displayed.length}
     onClick={()=>updateSelection([
      ...new Set([...selected,...displayed.map(g=>g.variantId)])
     ])}>
     Select displayed SKUs
    </button>

    <button type="button" className="secondary"
     disabled={locked||!selected.length}
     onClick={()=>updateSelection([])}>
     Clear selection
    </button>
   </div>

   <div className="tablewrap">
    <table>
     <thead><tr>
      <th>Select</th>
      <th>Product / SKU</th>
      <th>Gross gap</th>
      <th>Issued PO</th>
      <th>Unissued PO</th>
      <th>Open requisitions</th>
      <th>Legacy PO</th>
      <th>Net purchasing gap</th>
     </tr></thead>

     <tbody>
      {displayed.map(g=>{
       const c=coverageMap.get(g.variantId);

       return <tr key={g.variantId}>
        <td><input
         type="checkbox"
         checked={selected.includes(g.variantId)}
         disabled={locked}
         aria-label={'Select purchasing SKU '+g.sku}
         onChange={e=>updateSelection(
          e.target.checked?
           [...selected,g.variantId]:
           selected.filter(id=>id!==g.variantId)
         )}
        /></td>

        <td>
         <strong>{g.sku}</strong>
         <div>{g.productTitle}</div>
         <small>{g.size} / {g.color}</small>
        </td>

        <td>{g.grossGap}</td>
        <td>{c?.issued??'-'}</td>
        <td>{c?.prepared??'-'}</td>
        <td>{c?.requisitions??'-'}</td>
        <td>{c?.legacy??'-'}</td>
        <td>{c?netRequirement(g.grossGap,c):'-'}</td>
       </tr>;
      })}
     </tbody>
    </table>
   </div>

   <p className="muted">
    Showing {displayed.length} of {matching.length} matching SKUs.
    Narrow the search to work through larger purchasing lists.
    Select up to 250 SKUs per supplier comparison.
   </p>

   <button type="button" disabled={locked||!chosen.length}
    onClick={()=>void loadContext()}>
    {loading?'Loading purchasing coverage...':'Compare suppliers and live purchasing coverage'}
   </button>
  </>}

  {context&&<>
   <p className="muted">
    Issued retail POs are deducted as outstanding supply.
    Unissued controlled POs and open requisitions are provisional
    purchasing coverage, not guaranteed incoming inventory.
    Legacy unclassified POs require manual review.
   </p>

   <p className="muted">
    Coverage checked {new Date(context.generatedAt).toLocaleString()}.
   </p>

   {performanceError&&<p className="muted">
    Supplier performance evidence unavailable: {performanceError}
   </p>}

   {context.historyTruncated&&<p className="muted">
    Historical price comparison uses the most recent 5,000
    eligible purchase order lines.
   </p>}

   {comparisons.error&&<p className="error">
    {comparisons.error}
   </p>}

   {!comparisons.rows.length&&<p className="muted">
    No active eligible supplier contracts match this selection.
    Review rates and contracts in Procurement.
   </p>}

   <div className="tablewrap">
    <table>
     <thead><tr>
      <th>Supplier</th>
      <th>Contract</th>
      <th>Covered SKUs</th>
      <th>Estimated merchandise value</th>
      <th>Extra MOQ pairs</th>
      <th>Lead days</th>
      <th>Minimum value</th>
      <th>Accepted fulfillment</th>
      <th>On-time completion</th>
      <th>Result</th>
     </tr></thead>

     <tbody>
      {comparisons.rows.map(p=>{
       const perf=supplierPerformance.get(p.contract.supplier.id);

       return <tr key={p.contract.id}>
        <td>{p.contract.supplier.name}</td>
        <td>{p.contract.code} v{p.contract.version}</td>
        <td>{p.lines.length}</td>
        <td>PKR {money(p.total)}</td>
        <td>{p.lines.reduce((n,l)=>n+l.additionalPairs,0)}</td>
        <td>{p.leadTime}</td>
        <td>PKR {money(p.minimum)}</td>
        <td>{
         perf?.acceptedFulfillmentPercentage==null?
          '-':perf.acceptedFulfillmentPercentage+'%'
        }</td>

        <td>{
         perf?.onTimeCompletionPercentage==null?
          '-':perf.onTimeCompletionPercentage+'%'
        }</td>

        <td>
         {p.ready?
          <button type="button"
           disabled={locked}
           onClick={()=>setContractId(p.contract.id)}>
           {contractId===p.contract.id?'Selected':'Select contract'}
          </button>:
          <details>
           <summary>Review {p.issues.length} issue(s)</summary>
           <ul>{p.issues.map((x,i)=><li key={i}>{x}</li>)}</ul>
          </details>
         }
        </td>
       </tr>;
      })}
     </tbody>
    </table>
   </div>

   <p className="muted">
    A proposal uses one active supplier contract. If a supplier
    cannot cover all selected net requirements, select a smaller
    compatible SKU group and compare again.
   </p>
  </>}

  {proposal?.ready&&<>
   <h3>
    Draft proposal: {proposal.contract.supplier.name}
   </h3>

   <p className="muted">
    {proposal.contract.code} v{proposal.contract.version}
    {' | '}Estimated payment terms: {proposal.contract.paymentDays} days
   </p>

   <div className="tablewrap">
    <table>
     <thead><tr>
      <th>SKU</th>
      <th>Net gap</th>
      <th>Proposed quantity</th>
      <th>MOQ excess</th>
      <th>MOQ / Multiple</th>
      <th>Current rate</th>
      <th>Previous purchase rate</th>
     </tr></thead>

     <tbody>
      {proposal.lines.map(l=>{
       const historic=historyMap.get(
        proposal.contract.supplier.id+':'+l.variantId
       );

       return <tr key={l.variantId}>
        <td>{l.sku} / {l.size} / {l.color}</td>
        <td>{l.netGap}</td>
        <td>{l.quantity}</td>
        <td>{l.additionalPairs}</td>
        <td>{l.minimumQuantity} / {l.orderMultiple}</td>
        <td>PKR {l.unitCost}</td>
        <td>
         {historic?'PKR '+historic.unitCost:'No completed PO rate'}
         {historic&&<small> / {historic.reference}</small>}
        </td>
       </tr>;
      })}
     </tbody>
    </table>
   </div>

   <label>
    <input
     type="checkbox"
     checked={preferCartons}
     disabled={locked}
     onChange={e=>setPreferCartons(e.target.checked)}
    />
    Prefer eligible saved purchase cartons and loose-pair remainder
   </label>

   {packing&&<>
    <div className="grid">
     <div className="card">
      <span className="muted">Cartons</span>
      <div className="metric">{packing.cartonCount}</div>
     </div>

     <div className="card">
      <span className="muted">Carton pairs</span>
      <div className="metric">{packing.packedPairs}</div>
     </div>

     <div className="card">
      <span className="muted">Loose pairs</span>
      <div className="metric">{packing.loosePairs}</div>
     </div>

     <div className="card">
      <span className="muted">Estimated PKR</span>
      <div className="metric">{money(proposal.total)}</div>
     </div>
    </div>

    {packing.groups.map(g=>
     <p key={g.assortmentId}>
      {g.name} - {g.packQuantity} cartons
      {' x '}{g.pairsPerCarton} pairs
     </p>
    )}
   </>}

   <label>Additional purchasing justification
    <textarea value={note}
     maxLength={500}
     disabled={locked}
     onChange={e=>setNote(e.target.value)}/>
   </label>

   <p className="muted">
    Cartons are fitted within the proposed SKU quantities.
    Additional purchase pairs arise only from supplier quantity-tier
    constraints. Minimum order value shortfalls require manual review;
    unrelated products are not added automatically.
   </p>
  </>}

  {pending&&<p className="muted">
   The original draft request and request identifier are retained
   for an exact same-session retry.
  </p>}

  <div className="row">
   <button type="button"
    disabled={
     disabled||loading||sending||
     (!pending&&(!proposal?.ready||!packing))
    }
    onClick={()=>void createDraft()}>
    {sending?'Creating draft...':
     pending?'Retry saved draft request':
     'Create supplier purchase requisition draft'}
   </button>

   {pending&&!sending&&
    <button type="button" className="secondary"
     onClick={discard}>
     Discard retry after checking Procurement
    </button>}
  </div>

  <p className="muted">
   Contract rates are estimated merchandise values, not final landed costs.
   Confirm supplier, pricing, delivery and demand before submitting the
   requisition for independent approval.
  </p>
 </section>;
}
