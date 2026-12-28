'use client';
import {RecordWorkspace} from './RecordWorkspace';

import {useEffect,useMemo,useRef,useState} from 'react';
import {buildTransferDraft} from './TransferCartons';
import ProcurementGapPlanner from './ProcurementGapPlanner';
import {
 buildPlan,packPlan,validPolicy
} from './ReplenishmentPlanModel';

import type {
 Snapshot,Policy,PlanRow,Template
} from './ReplenishmentPlanModel';

type Location={id:string;name:string;code:string;type:string;active:boolean};
type Pair={variantId:string;quantity:number};

type GuardLine={
 variantId:string;
 sourceVersion:number;
 destinationVersion:number;
 incomingQty:number;
};

type TransferBody={
 sourceId:string;
 destinationId:string;
 items:Pair[];
 cartonPlan?:unknown;
 planningGuard:{lines:GuardLine[]};
 idempotencyKey:string;
};

type Attempt={
 branchName:string;
 body:TransferBody;
};

const rowKey=(r:PlanRow)=>r.branchId+':'+r.id;

const pairs=(items:Pair[])=>
 items.reduce((sum,x)=>sum+x.quantity,0);

async function api<T>(url:string,signal?:AbortSignal):Promise<T>{
 const res=await fetch('/api/v1'+url,{
  credentials:'same-origin',
  cache:'no-store',
  signal
 });

 const body=await res.json().catch(()=>({}));

 if(!res.ok)
  throw Error(Array.isArray(body.message)?
   body.message.join('; '):body.message||'HTTP '+res.status);

 return body as T;
}

function csvCell(value:unknown){
 const raw=String(value??'');
 const safe=/^[\s]*[=+\-@\t\r]/.test(raw)?"'"+raw:raw;
 return '"'+safe.replace(/"/g,'""')+'"';
}

function download(name:string,rows:unknown[][]){
 const csv=rows.map(row=>
  row.map(csvCell).join(',')
 ).join('\r\n');

 const url=URL.createObjectURL(
  new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'})
 );

 const link=document.createElement('a');
 link.href=url;
 link.download=name;
 document.body.appendChild(link);
 link.click();
 link.remove();
 URL.revokeObjectURL(url);
}

export default function ReplenishmentPlanner(){
 const [warehouses,setWarehouses]=useState<Location[]>([]);
 const [warehouseId,setWarehouseId]=useState('');
 const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
 const [templates,setTemplates]=useState<Template[]>([]);
 const [days,setDays]=useState(30);
 const [rangeInput,setRangeInput]=useState('');
 const [range,setRange]=useState('');

 const [policy,setPolicy]=useState<Policy>({
  mode:'THRESHOLD',
  minimum:5,
  target:15,
  lead:3,
  cover:7,
  safety:2,
  includeNew:false
 });

 const [preferCartons,setPreferCartons]=useState(true);
 const [branch,setBranch]=useState('ALL');
 const [search,setSearch]=useState('');
 const [filter,setFilter]=useState('ALL');
 const [page,setPage]=useState(0);

 const [selected,setSelected]=useState<string[]>([]);
 const [quantities,setQuantities]=useState<Record<string,string>>({});
 const [revision,setRevision]=useState(0);

 const [loading,setLoading]=useState(false);
 const [loadError,setLoadError]=useState('');
 const [templateError,setTemplateError]=useState('');
 const [actionError,setActionError]=useState('');

 const [working,setWorking]=useState(false);
 const [pending,setPending]=useState<Attempt[]>([]);
 const [created,setCreated]=useState<string[]>([]);

 const pendingRef=useRef<Attempt[]>([]);
 const lock=useRef(false);

 const [purchaseLock,setPurchaseLock]=useState(false);
 const locked=working||pending.length>0||purchaseLock;

 function resetSelection(){
  setSelected([]);
  setQuantities({});
  setPage(0);
 }

 function refresh(){
  setSnapshot(null);
  resetSelection();
  setRevision(x=>x+1);
 }

 function changePolicy(p:Policy){
  resetSelection();
  setPolicy(p);
 }

 useEffect(()=>{
  const controller=new AbortController();

  api<Location[]>('/inventory/locations',controller.signal)
   .then(data=>{
    if(!Array.isArray(data))
     throw Error('Invalid location register');

    const active=data.filter(
     l=>l.type==='WAREHOUSE'&&l.active===true
    );

    if(controller.signal.aborted)return;

    setWarehouses(active);
    setWarehouseId(old=>
     active.some(l=>l.id===old)?old:active[0]?.id||''
    );

    if(!active.length)
     setLoadError('No active warehouse is available.');
   })
   .catch(e=>{
    if(!controller.signal.aborted)setLoadError(e.message);
   });

  return ()=>controller.abort();
 },[]);

 useEffect(()=>{
  const controller=new AbortController();

  if(!warehouseId)return ()=>controller.abort();

  setSnapshot(null);
  setLoadError('');
  setTemplateError('');
  resetSelection();

  if(!Number.isSafeInteger(days)||days<7||days>90){
   setLoadError('Demand history must cover 7-90 days.');
   setLoading(false);
   return ()=>controller.abort();
  }

  setLoading(true);

  const q=new URLSearchParams({
   warehouseId,
   days:String(days),
   search:range
  });

  Promise.all([
   api<Snapshot>(
    '/transfers/replenishment-planning?'+q.toString(),
    controller.signal
   ),
   api<Template[]>(
    '/transfers/carton-templates',
    controller.signal
   ).then(data=>{
    if(!Array.isArray(data))throw Error('Invalid carton template register');
    return {data,error:''};
   }).catch(e=>({
    data:[] as Template[],
    error:e instanceof Error?e.message:'Carton templates unavailable'
   }))
  ])
   .then(([data,cartons])=>{
    if(controller.signal.aborted)return;

    if(data.warehouseId!==warehouseId||
       data.days!==days||data.search!==range||
       !Array.isArray(data.branches)||
       !Array.isArray(data.variants)||
       !Array.isArray(data.balances)||
       !Array.isArray(data.incoming)||
       !Array.isArray(data.sourcePending)||
       !Array.isArray(data.sales))
     throw Error('Invalid replenishment snapshot');

    setSnapshot(data);
    setTemplates(cartons.data);
    setTemplateError(cartons.error);
   })
   .catch(e=>{
    if(!controller.signal.aborted){
     setSnapshot(null);
     setLoadError(e.message);
    }
   })
   .finally(()=>{
    if(!controller.signal.aborted)setLoading(false);
   });

  return ()=>controller.abort();
 },[warehouseId,days,range,revision]);

 const valid=validPolicy(policy);

 const plan=useMemo(
  ()=>snapshot&&valid?buildPlan(snapshot,policy):[],
  [snapshot,policy,valid]
 );

 const visible=useMemo(()=>{
  const q=search.trim().toLowerCase();

  return plan.filter(r=>
   (branch==='ALL'||r.branchId===branch)&&
   (!q||[
    r.sku,r.productTitle,r.color,r.size,r.branchName
   ].some(x=>x.toLowerCase().includes(q)))&&
   (filter==='ALL'||
    (filter==='READY'&&r.suggested>0)||
    (filter==='SHORTAGE'&&r.unmet>0&&!r.blocked)||
    (filter==='BLOCKED'&&r.blocked)||
    (filter==='PIPELINE'&&r.incomingQty>0))
  );
 },[plan,branch,search,filter]);

 const pageCount=Math.max(1,Math.ceil(visible.length/200));
 const currentPage=Math.min(page,pageCount-1);

 const displayed=visible.slice(
  currentPage*200,
  (currentPage+1)*200
 );

 const chosen=useMemo(()=>{
  const selectedKeys=new Set(selected);
  return plan.filter(
   r=>r.suggested>0&&!r.blocked&&selectedKeys.has(rowKey(r))
  );
 },[plan,selected]);

 const preview=useMemo(()=>{
  try{
   const grouped=new Map<string,{row:PlanRow;quantity:number}[]>();

   for(const r of chosen){
    const raw=quantities[rowKey(r)]??String(r.suggested);
    const quantity=Number(raw);

    if(!raw.trim()||
       !Number.isSafeInteger(quantity)||
       quantity<1||quantity>r.suggested)
     throw Error(
      'Selected quantity must be a whole pair within the recommendation: '+r.sku
     );

    const group=grouped.get(r.branchId)??[];
    group.push({row:r,quantity});
    grouped.set(r.branchId,group);
   }

   const drafts=[...grouped.entries()].map(([branchId,rows])=>{
    if(rows.length>250)
     throw Error('Maximum 250 selected SKUs per destination transfer request.');

    const items=rows.map(x=>({
     variantId:x.row.id,
     quantity:x.quantity
    }));

    const packing=packPlan(
     items,templates,preferCartons&&!templateError
    );

    const draft=buildTransferDraft(packing.groups,packing.loose);

    const expected=new Map(items.map(x=>[x.variantId,x.quantity]));

    if(draft.items.length!==items.length||
       draft.items.some(x=>expected.get(x.variantId)!==x.quantity))
     throw Error('Carton expansion differs from selected quantities');

    return {
     branchName:rows[0].row.branchName,
     packing,
     body:{
      sourceId:warehouseId,
      destinationId:branchId,
      items:draft.items,
      cartonPlan:draft.cartonPlan,
      planningGuard:{
       lines:rows.map(({row:r})=>({
        variantId:r.id,
        sourceVersion:r.sourceVersion,
        destinationVersion:r.destinationVersion,
        incomingQty:r.incomingQty
       })).sort((a,b)=>a.variantId.localeCompare(b.variantId))
      }
     }
    };
   });

   return {drafts,error:''};
  }catch(e){
   return {
    drafts:[],
    error:e instanceof Error?e.message:'Invalid transfer plan'
   };
  }
 },[chosen,quantities,templates,preferCartons,templateError,warehouseId]);

 const summary={
  required:plan.filter(r=>!r.blocked).reduce((n,r)=>n+r.required,0),
  suggested:plan.reduce((n,r)=>n+r.suggested,0),
  unmet:plan.reduce((n,r)=>n+r.unmet,0),
  pending:plan.reduce((n,r)=>n+r.incomingQty,0),
  blocked:plan.filter(r=>r.blocked).length
 };

 function toggle(r:PlanRow,checked:boolean){
  const k=rowKey(r);

  setSelected(old=>checked?
   [...new Set([...old,k])]:
   old.filter(x=>x!==k)
  );
 }

 function selectPage(){
  setSelected(old=>[
   ...new Set([
    ...old,
    ...displayed.filter(r=>r.suggested>0&&!r.blocked).map(rowKey)
   ])
  ]);
 }

 function exportDetailed(){
  download('replenishment-plan.csv',[
   [
    'Branch','Product','SKU','Color','Size','POS units',
    'Available','Unlinked branch requests','Requested transfers',
    'Approved inbound','In transit','Projected coverage',
    'Reorder threshold','Target','Required','Allocated','Unfulfilled',
    'Source free after pending demand','Planning basis','Integrity'
   ],
   ...visible.map(r=>[
    r.branchName,r.productTitle,r.sku,r.color,r.size,r.soldUnits,
    r.available,r.branchRequests,r.requested,r.approved,r.inTransit,
    r.projected,r.trigger,r.targetQty,r.required,r.suggested,
    r.unmet,r.warehouseFree,r.basis,r.blocked?'BLOCKED':'VALID'
   ])
  ]);
 }

 function exportShortfalls(){
  const grouped=new Map<string,{
   row:PlanRow;
   branches:Set<string>;
   required:number;
   suggested:number;
   unmet:number;
  }>();

  for(const r of plan){
   if(r.blocked||r.required<=0)continue;

   const item=grouped.get(r.id)??{
    row:r,branches:new Set<string>(),
    required:0,suggested:0,unmet:0
   };

   item.branches.add(r.branchId);
   item.required+=r.required;
   item.suggested+=r.suggested;
   item.unmet+=r.unmet;

   grouped.set(r.id,item);
  }

  download('warehouse-purchasing-gap.csv',[
   [
    'Product','SKU','Color','Size','Branches requiring stock',
    'Required pairs','Allocated pairs','Uncovered pairs'
   ],
   ...[...grouped.values()]
    .filter(x=>x.unmet>0)
    .sort((a,b)=>b.unmet-a.unmet)
    .map(x=>[
     x.row.productTitle,x.row.sku,x.row.color,x.row.size,
     x.branches.size,x.required,x.suggested,x.unmet
    ])
  ]);
 }

 async function submit(){
  if(lock.current||loading||purchaseLock)return;

  if(!pendingRef.current.length){
   if(!snapshot||!valid||preview.error||!preview.drafts.length)return;

   const total=preview.drafts.reduce(
    (n,d)=>n+pairs(d.body.items),0
   );

   if(!window.confirm(
    'Create '+preview.drafts.length+
    ' transfer request(s) for '+total+
    ' pairs? Requests remain subject to approval and do not reserve inventory.'
   ))return;

   const attempts:Attempt[]=preview.drafts.map(d=>({
    branchName:d.branchName,
    body:{
     ...d.body,
     idempotencyKey:crypto.randomUUID()
    }
   }));

   if(attempts.some(a=>
    new TextEncoder().encode(JSON.stringify(a.body)).length>60000
   )){
    setActionError(
     'A transfer request exceeds the API payload limit. Select fewer SKUs.'
    );
    return;
   }

   pendingRef.current=attempts;
   setPending([...attempts]);
   setCreated([]);
  }

  lock.current=true;
  setWorking(true);
  setActionError('');

  try{
   while(pendingRef.current.length){
    const attempt=pendingRef.current[0];

    let res:Response;

    try{
     res=await fetch('/api/v1/transfers',{
      method:'POST',
      credentials:'same-origin',
      cache:'no-store',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify(attempt.body)
     });
    }catch(e){
     throw Error(
      'Request outcome is uncertain for '+attempt.branchName+
      '. Retry the exact saved submission without changing its idempotency key.'
     );
    }

    const result=await res.json().catch(()=>({}));

    if(!res.ok){
     const message=Array.isArray(result.message)?
      result.message.join('; '):
      result.message||'HTTP '+res.status;

     if([400,401,403,404,409,413,415,422].includes(res.status)){
      pendingRef.current=[];
      setPending([]);
      refresh();

      setActionError(
       attempt.branchName+': '+message+
       '. Remaining requests were not submitted. Review the refreshed plan.'
      );

      return;
     }

     throw Error(
      attempt.branchName+': '+message+
      '. Retry the same submission to verify its outcome.'
     );
    }

    if(typeof result.id!=='string')
     throw Error(
      'Transfer response could not be verified. Retry the exact submission.'
     );

    setCreated(old=>[
     ...old,
     attempt.branchName+' - '+(result.transferNumber||result.id)
    ]);

    pendingRef.current=pendingRef.current.slice(1);
    setPending([...pendingRef.current]);
   }

   refresh();
  }catch(e){
   setActionError(e instanceof Error?e.message:'Submission failed');
  }finally{
   lock.current=false;
   setWorking(false);
  }
 }

 function discardPending(){
  if(working)return;

  if(!window.confirm(
   'Have you checked the Transfers register for the uncertain request? '+
   'Discard the saved retry and reload the current stock and incoming requests?'
  ))return;

  pendingRef.current=[];
  setPending([]);
  setActionError('');
  refresh();
 }

 function numberField(
  title:string,
  field:'minimum'|'target'|'lead'|'cover'|'safety',
  min:number,
  max:number
 ){
  return <label>
   {title}
   <input
    type="number"
    min={min}
    max={max}
    step={1}
    disabled={locked}
    value={policy[field]}
    onChange={e=>changePolicy({
     ...policy,[field]:Number(e.target.value)
    })}
   />
  </label>;
 }

 const [planView,setPlanView]=useState('');
 return <section className="card stack">

  <div className="row" style={{flexWrap:'wrap'}}>
   <button type="button" disabled={loading||purchaseLock} onClick={()=>setPlanView('packing')}>
    {pending.length?'Resume transfer requests':'Review packing plans'} ({preview.drafts.length})
   </button>
   {snapshot&&valid&&<button type="button" className="secondary" disabled={working||!!pending.length||loading}
    onClick={()=>setPlanView('purchase')}>{purchaseLock?'Resume purchasing':'Plan purchases'}</button>}
  </div>
  {pending.length>0&&<p role="alert">Unresolved requests remain. Resume transfer requests before leaving this page.</p>}
  <div className="row">
   <div>
    <h2>Demand and carton replenishment planner</h2>
    <p className="muted">
     Plan branch stock from retail availability, accepted POS sales
     and outstanding replenishment requests.
    </p>
   </div>
   <button
    type="button"
    className="secondary"
    disabled={locked||loading||!warehouseId}
    onClick={refresh}>
    {loading?'Loading...':'Refresh planning snapshot'}
   </button>
  </div>

  {loadError&&<p className="error" role="alert">{loadError}</p>}

  {templateError&&<p className="error" role="alert">
   Saved carton templates unavailable. Loose-pair planning remains available.
   {' '}{templateError}
  </p>}

  <div className="grid">
   <label>Source warehouse
    <select value={warehouseId} disabled={locked}
     onChange={e=>{
      setWarehouseId(e.target.value);
      setSnapshot(null);
      resetSelection();
     }}>
     <option value="">Select warehouse</option>
     {warehouses.map(w=>
      <option key={w.id} value={w.id}>{w.name}</option>
     )}
    </select>
   </label>

   <label>POS demand history (days)
    <input type="number" min={7} max={90} step={1}
     disabled={locked} value={days}
     onChange={e=>{
      setSnapshot(null);
      setDays(Number(e.target.value));
     }}/>
   </label>

   <label>Planning method
    <select value={policy.mode} disabled={locked}
     onChange={e=>changePolicy({
      ...policy,
      mode:e.target.value==='SALES'?'SALES':'THRESHOLD'
     })}>
     <option value="THRESHOLD">Minimum and target stock</option>
     <option value="SALES">Historical POS sales and coverage</option>
    </select>
   </label>

   <label>Catalog range for server snapshot
    <input
     value={rangeInput}
     maxLength={100}
     disabled={locked}
     placeholder="Product, SKU, size or color"
     onChange={e=>setRangeInput(e.target.value)}
    />
   </label>

   <button type="button" className="secondary" disabled={locked||!warehouseId}
    onClick={()=>{
     setRange(rangeInput.trim());
     refresh();
    }}>
    Apply catalog range
   </button>
  </div>

  <div className="grid">
   {numberField('Reorder threshold / fallback','minimum',0,100000)}
   {numberField('Target stock / fallback','target',1,100000)}

   {policy.mode==='SALES'&&<>
    {numberField('Replenishment lead days','lead',0,365)}
    {numberField('Additional coverage days','cover',1,365)}
    {numberField('Safety quantity','safety',0,100000)}
   </>}
  </div>

  {!valid&&<p className="error">
   Enter valid whole-number planning settings with a target
   greater than or equal to the reorder threshold.
  </p>}

  <label>
   <input type="checkbox" checked={policy.includeNew}
    disabled={locked}
    onChange={e=>changePolicy({
     ...policy,includeNew:e.target.checked
    })}/>
   Include warehouse SKUs not yet ranged at the branch
  </label>

  <label>
   <input type="checkbox" checked={preferCartons}
    disabled={locked}
    onChange={e=>setPreferCartons(e.target.checked)}/>
   Prefer complete saved cartons and use loose pairs for remaining quantities
  </label>

  <p className="muted">
   Requested stock and pending branch requests count as provisional coverage,
   not physically received stock. Sales-based planning uses gross accepted
   POS sales; returns and unsynchronized offline sales are not included.
   SKUs without sales use the threshold fallback.
  </p>

  {snapshot&&<>
   <p className="muted">
    Snapshot: {new Date(snapshot.asOf).toLocaleString()}
    {' | '}Catalog: {snapshot.variants.length} active variants
    {' | '}Branches: {snapshot.branches.length}
    {' | '}Range: {snapshot.search||'All eligible products'}
   </p>
   {snapshot.unreviewedBranchDemand&&snapshot.unreviewedBranchDemand.requests>0&&<p role="status">
    {snapshot.unreviewedBranchDemand.requests} merchandise drafts ({snapshot.unreviewedBranchDemand.pairs} pairs) await branch review across this warehouse.
    They are not approved incoming coverage or stock reservations. <a href="/admin?workspaceTab=Stock%20requests">Review branch requests</a> before allocating overlapping demand.
   </p>}

   <div className="grid">
    {[
     ['Required pairs',summary.required],
     ['Suggested allocation',summary.suggested],
     ['Warehouse purchasing gap',summary.unmet],
     ['Incoming and pending pairs',summary.pending],
     ['Integrity-blocked rows',summary.blocked]
    ].map(([label,value])=>
     <div className="card" key={String(label)}>
      <span className="muted">{label}</span>
      <div className="metric">{value}</div>
     </div>
    )}
   </div>

   <div className="grid">
    <label>Branch
     <select value={branch}
      onChange={e=>{setBranch(e.target.value);setPage(0)}}>
      <option value="ALL">All branches</option>
      {snapshot.branches.map(b=>
       <option key={b.id} value={b.id}>{b.name}</option>
      )}
     </select>
    </label>

    <label>Search displayed recommendations
     <input
      value={search}
      onChange={e=>{setSearch(e.target.value);setPage(0)}}
      placeholder="Product, SKU, size or color"
     />
    </label>

    <label>Status
     <select value={filter}
      onChange={e=>{setFilter(e.target.value);setPage(0)}}>
      <option value="ALL">All recommendations</option>
      <option value="READY">Available allocations</option>
      <option value="SHORTAGE">Warehouse shortages</option>
      <option value="PIPELINE">Incoming and pending stock</option>
      <option value="BLOCKED">Integrity exceptions</option>
     </select>
    </label>
   </div>

   <div className="row">
    <button type="button" className="secondary"
     disabled={!visible.length}
     onClick={exportDetailed}>
     Export detailed plan
    </button>

    <button type="button" className="secondary"
     disabled={!summary.unmet}
     onClick={exportShortfalls}>
     Export purchasing gaps
    </button>
   </div>

   <p className="muted">
    Purchasing gaps measure unmet demand at the selected warehouse.
    Other warehouses, supplier purchase orders and buying contracts
    must be reviewed separately before placing a purchase order.
   </p>

   <div className="row">
    <button type="button" className="secondary"
     disabled={locked||!displayed.some(r=>r.suggested>0&&!r.blocked)}
     onClick={selectPage}>
     Select available allocations on page
    </button>

    <button type="button" className="secondary"
     disabled={locked||!selected.length}
     onClick={resetSelection}>
     Clear selections
    </button>

    <strong>{chosen.length} selected SKU allocations</strong>
   </div>

   <div className="tablewrap">
    <table>
     <thead><tr>
      <th>Select</th>
      <th>Branch</th>
      <th>Product / SKU</th>
      <th>POS units</th>
      <th>Available</th>
      <th>Branch requests</th>
      <th>Transfer requests</th>
      <th>Approved</th>
      <th>In transit</th>
      <th>Projected</th>
      <th>Target</th>
      <th>Required</th>
      <th>Suggested</th>
      <th>Shortfall</th>
      <th>Request pairs</th>
      <th>Status</th>
     </tr></thead>
     <tbody>
      {displayed.map(r=>{
       const k=rowKey(r);
       const checked=selected.includes(k);

       return <tr key={k}>
        <td>
         <input type="checkbox" checked={checked}
          aria-label={'Select '+r.sku+' for '+r.branchName}
          disabled={locked||r.blocked||r.suggested<=0}
          onChange={e=>toggle(r,e.target.checked)}/>
        </td>

        <td>{r.branchName}</td>

        <td>
         <strong>{r.sku}</strong>
         <div>{r.productTitle}</div>
         <small>{r.color} / {r.size}</small>
         {r.destinationVersion===-1&&
          <div className="muted">No branch balance record</div>}
        </td>

        <td>{r.soldUnits}</td>
        <td>{r.blocked?'-':r.available}</td>
        <td>{r.branchRequests}</td>
        <td>{r.requested}</td>
        <td>{r.approved}</td>
        <td>{r.inTransit}</td>
        <td>{r.projected}</td>
        <td>{r.targetQty}</td>
        <td>{r.required}</td>
        <td>{r.suggested}</td>
        <td>{r.unmet}</td>

        <td>
         <input type="number"
          aria-label={'Request quantity '+r.sku}
          min={1}
          max={r.suggested}
          step={1}
          style={{width:85}}
          value={quantities[k]??String(r.suggested)}
          disabled={locked||!checked||r.suggested<=0}
          onChange={e=>setQuantities(old=>({
           ...old,[k]:e.target.value
          }))}/>
        </td>

        <td>
         {r.blocked?'Integrity blocked':
          r.unmet>0?'Partial / unavailable':
          r.suggested>0?'Ready':'Pipeline coverage'}
         <div className="muted">{r.basis}</div>
        </td>
       </tr>;
      })}
     </tbody>
    </table>
   </div>
   {!visible.length&&<p className="muted">
    No recommendations match this planning view.
   </p>}

   <div className="row">
    <button type="button" className="secondary"
     disabled={currentPage===0}
     onClick={()=>setPage(currentPage-1)}>
     Previous
    </button>

    <span>
     Page {currentPage+1} of {pageCount} - {visible.length} rows
    </span>

    <button type="button" className="secondary"
     disabled={currentPage+1>=pageCount}
     onClick={()=>setPage(currentPage+1)}>
     Next
    </button>
   </div>
  </>}


  <RecordWorkspace title="Transfer packing plans" visible={planView==='packing'} busy={working}
   onBack={()=>setPlanView('')}>
  <section className="card stack">

   {preview.error&&<p className="error" role="alert">{preview.error}</p>}

   {!preview.drafts.length&&!preview.error&&
    <p className="muted">Select recommended allocations to prepare requests.</p>}

   {preview.drafts.map(d=>
    <details key={d.body.destinationId}>
     <summary>
      <strong>{d.branchName}</strong>
      {' - '}{pairs(d.body.items)} pairs
      {' | '}{d.packing.groups.reduce((n,g)=>n+g.packQuantity,0)} cartons
      {' | '}{pairs(d.packing.loose)} loose pairs
     </summary>

     {d.packing.groups.map(g=>
      <div key={g.id} className="card">
       <strong>{g.name}</strong>
       {' - '}{g.packQuantity} cartons
       {' x '}{g.lines.reduce((n,l)=>n+l.quantityPerCarton,0)}
       {' pairs'}
      </div>
     )}

     <p className="muted">
      {d.body.items.length} SKU lines.
      Carton quantities exactly reconcile to the selected pair quantities.
     </p>
    </details>
   )}

   {created.length>0&&<div role="status">
    <strong>Confirmed transfer requests</strong>
    <ul>
     {created.map((c,i)=><li key={i}>{c}</li>)}
    </ul>
   </div>}

   {actionError&&<p className="error" role="alert">{actionError}</p>}

   {pending.length>0&&<p className="muted">
    {pending.length} saved request(s) remain in this submission.
    Retry uses the original request and idempotency keys.
    Do not leave the page while an outcome is uncertain.
   </p>}

   <button type="button"
    disabled={
     working||loading||purchaseLock||
     (!pending.length&&(
      !snapshot||!valid||!!preview.error||!preview.drafts.length
     ))
    }
    onClick={()=>void submit()}>
    {working?'Creating transfer requests...':
     pending.length?'Retry saved requests':
     'Create controlled transfer requests'}
   </button>

   {pending.length>0&&!working&&
    <button type="button" className="secondary"
     onClick={discardPending}>
     Discard saved retry after checking Transfers
    </button>}

   <p className="muted">
    Each destination receives a separate transfer request.
    The server rechecks stock versions, incoming requests,
    available source allocation and carton template versions.
    Existing transfer approval and dispatch procedures are unchanged.
   </p>
  </section>
  </RecordWorkspace>
  <RecordWorkspace title="Purchase planning" visible={planView==='purchase'} busy={purchaseLock}
   onBack={()=>setPlanView('')}>

  {snapshot&&valid&&
   <ProcurementGapPlanner
    key={snapshot.asOf+JSON.stringify(policy)}
    warehouseId={snapshot.warehouseId}
    snapshotAt={snapshot.asOf}
    rows={plan}
    disabled={working||pending.length>0||loading}
    onLockChange={setPurchaseLock}
   />
  }
  </RecordWorkspace>
 </section>;
}
