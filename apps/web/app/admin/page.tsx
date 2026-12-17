'use client';


import type {RecordFocus} from './EnterpriseRecordFocus';
import {
 clearSharedOperationalLocation
} from './OperationalTable';

import BranchStockWorkspace from './BranchStockWorkspace';
import ClearanceCampaignManagement from './ClearanceCampaignManagement';
import ClearanceExceptionDashboard from './ClearanceExceptionDashboard';
import ClearanceFinanceDashboard from './ClearanceFinanceDashboard';
import BranchFinanceReconciliation from './BranchFinanceReconciliation';
import PurchasingManagement from './PurchasingManagement';
import ExecutiveDashboard from './ExecutiveDashboard';
import BranchInventoryIntelligence from './BranchInventoryIntelligence';
import ReplenishmentIntelligence from './ReplenishmentIntelligence';
import AgingInventory from './AgingInventory';
import ExecutiveReporting from './ExecutiveReporting';
import TransferManagement from './TransferManagement';
import StockMovementHistory from './StockMovementHistory';
import StockCountVarianceReview from './StockCountVarianceReview';
import StockCountHistory from './StockCountHistory';
import ReplenishmentPlanner from './ReplenishmentPlanner';
import ReplenishmentApprovals from './ReplenishmentApprovals';
import DispatchReceiving from './DispatchReceiving';
import TransferExceptions from './TransferExceptions';
import FulfillmentAnalytics from './FulfillmentAnalytics';
import DemandReplenishment from './DemandReplenishment';
import PosDemandForecast from './PosDemandForecast';
import ForecastAccuracy from './ForecastAccuracy';
import StockAvailabilityHistory from './StockAvailabilityHistory';
import StockoutIntelligence from './StockoutIntelligence';
import AvailabilityAdjustedDemand from './AvailabilityAdjustedDemand';
import WarehouseInventory from './WarehouseInventory';
import CatalogManagement from './CatalogManagement';
import InventoryBarcodeScanner from './InventoryBarcodeScanner';
import StaffManagement from './StaffManagement';
import EnterpriseWorkspace from './EnterpriseWorkspace';
import {HQ_TABS} from './EnterpriseNavigationModel';
import {WAREHOUSE_TABS,BRANCH_TABS} from './ScopedWorkspaceNavigation';
import {EnterpriseTable,buildRecordIndex} from './EnterpriseProductivity';
import {MetricCard,Feedback} from './EnterpriseDesign';

// R15C1_OPERATIONAL_PRODUCTIVITY

// R15A_ENTERPRISE_WORKSPACE
import {useEffect,useRef,useState,useId} from 'react';
const API='/api/v1';
type Any=Record<string,any>;
export default function Admin(){
 const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[token,setToken]=useState(''),[tab,setTab]=useState('Overview'),[data,setData]=useState<Any>({}),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [category,setCategory]=useState({name:'',slug:''}),[product,setProduct]=useState({title:'',slug:'',categoryId:'',description:''}),[variant,setVariant]=useState({productId:'',sku:'',barcode:'',size:'',color:'',price:'',cost:''});
 const [adjust,setAdjust]=useState({locationId:'',variantId:'',delta:'',reason:'',valuationAuthorizationId:''}),[action,setAction]=useState({courierName:'Leopards',trackingNumber:''});
  const [roles,setRoles]=useState<string[]>([]);
 const [identityReady,setIdentityReady]=useState(false);

 const [recordFocus,setRecordFocus]=
  useState<RecordFocus|null>(null);

 useEffect(()=>{
  setRecordFocus(null);
  clearSharedOperationalLocation();
 },[token,identityReady,roles.join('|')]);

 const isHQ=roles.includes('SUPER_ADMIN');
 const isWarehouse=roles.includes('WAREHOUSE_MANAGER');
 const isBranch=roles.includes('BRANCH_MANAGER');

 const workspace=isHQ?'HQ Management':
   isWarehouse?'Warehouse Operations':
   isBranch?'Branch Operations':'Staff Workspace';

 const hqTabs=HQ_TABS;

 const warehouseTabs=WAREHOUSE_TABS;
 const branchTabs=BRANCH_TABS;

 const tabs=isHQ?hqTabs:
   isWarehouse?warehouseTabs:
   isBranch?branchTabs:[];

 useEffect(()=>{
   if(identityReady && tabs.length && !tabs.includes(tab)){
     setTab(tabs[0]);
   }
 },[identityReady,roles,tab]);
 async function req(path:string,method='GET',body?:unknown){const r=await fetch(`${API}${path}`,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const x=await r.json();if(r.status===401){setToken('');throw Error('Session expired. Sign in again')}if(!r.ok)throw Error(Array.isArray(x.message)?x.message.join('; '):x.message||`HTTP ${r.status}`);return x}
 async function refresh(){if(!token)return;setBusy(true);setError('');try{const common=[
 '/catalog/products','/inventory/locations','/stock-counts'
];

const paths=isHQ?[
 ...common,
 '/hq/overview','/hq/stock-by-location','/hq/attention',
 '/transfers','/catalog/categories',
 '/purchasing/suppliers','/purchasing/orders',
 '/governance/price-requests','/governance/branch-performance',
 '/staff/branch-users','/replenishment/requests'
]:isWarehouse?[
 ...common,
 '/transfers','/purchasing/suppliers','/purchasing/orders'
]:isBranch?[
 ...common,
 '/transfers','/governance/price-requests',
 '/replenishment/requests'
]:[];const values=await Promise.all(paths.map(p=>req(p).catch(e=>({error:e.message}))));setData(Object.fromEntries(paths.map((p,i)=>[p,values[i]])))}catch(e:any){setError(e.message)}finally{setBusy(false)}}
  async function restoreIdentity(){
   const r=await fetch('/api/admin-session/status',{
     cache:'no-store'
   });

   const x=await r.json();

   if(!r.ok){
     throw Error(x.message||'Unable to verify staff identity');
   }

   if(x.sessionPresent && Array.isArray(x.roles)){
     setRoles(x.roles);
     setIdentityReady(true);
     setToken('session');
     return;
   }

   setRoles([]);
   setIdentityReady(false);
   setToken('');
 }

 useEffect(()=>{
   restoreIdentity().catch(e=>setError(e.message));
 },[]);
 useEffect(()=>{if(token&&identityReady)refresh()},[token,identityReady,roles]);
 async function login(e:React.FormEvent){e.preventDefault();setError('');try{const r=await fetch('/api/admin-session/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});const x=await r.json();if(!r.ok)throw Error(x.message||'Login failed');await restoreIdentity();setPassword('')}catch(e:any){setError(e.message)}}
 async function mutate(path:string,body:unknown){setBusy(true);setError('');try{await req(path,'POST',body);await refresh()}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 /* R14D4_WAREHOUSE_BARCODE */

 const [form,setForm]=useState<Record<string,string>>({});

 const [countLines,setCountLines]=
   useState<Record<string,string>>({});

 const countLinesRef=useRef<Record<string,string>>({});
 const countSubmitLock=useRef(false);
 const adjustmentLock=useRef(false);
 const adjustmentKeys=useRef(new Map<string,string>());

 const [countCapture,setCountCapture]=useState<{
  locationId:string;
  snapshotAt:string;
  versions:Record<string,number>;
 }|null>(null);

 const [captureEpoch,setCaptureEpoch]=useState(0);
 const [captureError,setCaptureError]=useState('');

 const captureReady=!!countCapture&&
  countCapture.locationId===form.countLocation;

 useEffect(()=>{
  let active=true;
  setCountCapture(null);
  setCaptureError('');

  if(token&&identityReady&&form.countLocation){
   const locationId=form.countLocation;

   req('/stock-counts/snapshot?locationId='+encodeURIComponent(locationId))
    .then(x=>{
     if(!active)return;

     if(x.locationId!==locationId||
        typeof x.snapshotAt!=='string'||
        !Array.isArray(x.balances)){
      throw Error('Invalid stock baseline response');
     }

     const versions:Record<string,number>={};

     for(const b of x.balances){
      if(typeof b.variantId!=='string'||
         !Number.isSafeInteger(b.version)){
       throw Error('Invalid inventory version');
      }
      versions[b.variantId]=b.version;
     }

     setCountCapture({
      locationId,
      snapshotAt:x.snapshotAt,
      versions
     });
    })
    .catch(e=>{
     if(active)setCaptureError(e instanceof Error?e.message:String(e));
    });
  }

  return ()=>{active=false};
 },[token,identityReady,form.countLocation,captureEpoch]);

 useEffect(()=>{
  adjustmentKeys.current.clear();
 },[token,identityReady]);

 function updateCountLines(next:Record<string,string>){
   countLinesRef.current=next;
   setCountLines(next);
 }

 function clearCountLines(){
   updateCountLines({});
   setCountCapture(null);
   setCaptureEpoch(x=>x+1);
 }

 useEffect(()=>{
   clearCountLines();
 },[token,identityReady]);

 function changeCountLocation(locationId:string){

   if(busy||countSubmitLock.current)return;

   if(Object.keys(countLinesRef.current).length&&
      !window.confirm('Changing location clears the current count. Continue?')){
     return;
   }

   clearCountLines();

   setForm(old=>({
     ...old,
     countLocation:locationId,
     countVariant:''
   }));

 }

 function scanCountVariant(variantId:string):void|string{

   if(busy||countSubmitLock.current||!form.countLocation||!captureReady){
     return 'Select a stock count location first.';
   }

   if(!Object.prototype.hasOwnProperty.call(countLinesRef.current,variantId)&&
      Object.keys(countLinesRef.current).length>=250){
    return 'Maximum 250 variants per count. Save this count first.';
   }
   const raw=countLinesRef.current[variantId]??'0';
   const current=Number(raw);

   if(raw.trim()===''||
      !Number.isSafeInteger(current)||
      current<0||current>=2147483647){
     return 'Correct the existing count quantity first.';
   }

   updateCountLines({
     ...countLinesRef.current,
     [variantId]:String(current+1)
   });

 }

 function addManualCountVariant(){

   if(busy||countSubmitLock.current||!form.countLocation||!captureReady){
     setError('Select a count location first.');
     return;
   }

   const variant=variants().find(
     v=>v.id===form.countVariant&&v.active!==false
   );

   if(!variant){
     setError('Select an active product variant.');
     return;
   }

   if(Object.prototype.hasOwnProperty.call(
      countLinesRef.current,variant.id
   )){
     setError('This product is already in the count register.');
     return;
   }

   if(Object.keys(countLinesRef.current).length>=250){
    setError('Maximum 250 variants per count.');
    return;
   }

   updateCountLines({
     ...countLinesRef.current,
     [variant.id]:''
   });

   setError('');

 }

 async function submitMultiProductCount(){

   if(busy||countSubmitLock.current)return;

   const locationId=form.countLocation;
   const reference=(form.countReference||'').trim();

   const entries=Object.entries(countLinesRef.current);

   if(!locationId||reference.length<5||reference.length>120||!entries.length||entries.length>250){
     setError('Select location, enter reference and add count products.');
     return;
   }

   const activeIds=new Set(
     variants().filter(v=>v.active!==false).map(v=>v.id)
   );

   if(entries.some(([id,value])=>
     !activeIds.has(id)||
     value.trim()===''||
     !Number.isSafeInteger(Number(value))||
     Number(value)<0||
     Number(value)>2147483647
   )){
     setError('Every product requires an explicit nonnegative integer count.');
     return;
   }

   if(!countCapture||!captureReady){
    setError('A current stock baseline is required. Restart the count.');
    return;
   }

   const lines=entries.map(([variantId,value])=>({
    variantId,
    countedQty:Number(value),
    observedVersion:countCapture.versions[variantId]??-1
   }));

   if(!window.confirm(
     'Create physical count for '+lines.length+' products?'
   ))return;

   countSubmitLock.current=true;
   setBusy(true);
   setError('');

   try{

     await req('/stock-counts','POST',{
       locationId,
       reference,
       snapshotAt:countCapture.snapshotAt,
       lines
     });

     clearCountLines();

     setForm(old=>({
       ...old,
       countReference:'',
       countVariant:'',
       countQty:''
     }));

     await refresh();

   }catch(e:any){
     setError(e.message);
   }finally{
     countSubmitLock.current=false;
     setBusy(false);
   }

 }
 async function submitAdjustment(){
  if(busy||adjustmentLock.current)return;

  const delta=Number(adjust.delta);
  const reason=adjust.reason.trim();
  const authorization=delta>0?adjust.valuationAuthorizationId.trim():'';

  if(!adjust.locationId||!adjust.variantId||
     !Number.isSafeInteger(delta)||delta===0||
     delta < -2147483647||delta>2147483647||
     reason.length<3){
   setError('Select location and SKU, signed integer quantity and a valid reason.');
   return;
  }

  if(authorization&&(delta<=0||
     !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(authorization))){
   setError('Provide a valid valuation authorization ID for a positive adjustment.');
   return;
  }

  const body={
   locationId:adjust.locationId,
   variantId:adjust.variantId,
   delta,
   reason,
   ...(authorization?{valuationAuthorizationId:authorization}:{})
  };

  if(!window.confirm('Record an audited inventory adjustment of '+delta+' units?'))
   return;

  const fingerprint=JSON.stringify(body);
  let key=adjustmentKeys.current.get(fingerprint);

  if(!key){
   key=crypto.randomUUID();
   adjustmentKeys.current.set(fingerprint,key);
  }

  adjustmentLock.current=true;
  setBusy(true);
  setError('');

  try{
   await req('/inventory/adjust','POST',{
    ...body,
    idempotencyKey:key
   });

   adjustmentKeys.current.delete(fingerprint);

   setAdjust(old=>({
    ...old,
    delta:'',
    reason:'',
    valuationAuthorizationId:''
   }));

   await refresh();
  }catch(e:any){
   setError(e.message);
  }finally{
   adjustmentLock.current=false;
   setBusy(false);
  }
 }

 const put=(key:string,value:string)=>setForm(old=>({...old,[key]:value}));
 const field=(name:string,label=name,type='text')=><label key={name}>{label}<input type={type} value={form[name]||''} onChange={e=>put(name,e.target.value)}/></label>;
 const pick=(name:string,rows:Any[],label:string)=><label>{label}<select value={form[name]||''} onChange={e=>put(name,e.target.value)}><option value="">Select</option>{rows.map(x=><option key={x.id} value={x.id}>{x.name||x.sku||x.title||x.code}</option>)}</select></label>;
 const variants=()=>list('/catalog/products').flatMap(x=>x.variants||[]);
 const list=(path:string):Any[]=>Array.isArray(data[path])?data[path]:[];
 const overview=data['/hq/overview']||{},attention=data['/hq/attention']||{};
 return <>
 {!token&&
  <header className="wf-login-header">
   <strong>WALKIFY</strong>
   <span>Enterprise Management</span>
  </header>
 }
 <main className={token?'wf-host-main':undefined}>{!token?<div className="card" style={{maxWidth:460,margin:'50px auto'}}><h1>Staff login</h1><form onSubmit={login} className="stack"><label>Email<input type="email" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)}/></label><label>Password<input type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)}/></label><button>Sign in</button></form><p className="muted">Sign in with your assigned Walkify staff account.</p></div>:
<EnterpriseWorkspace
 tabs={tabs}
 tab={tab}
 roles={roles}
 ready={identityReady}
 records={identityReady?buildRecordIndex(data,tabs):[]}
 busy={busy}
 workspace={workspace}
 onNavigate={next=>{
  setRecordFocus(null);
  setTab(next);
 }}
 onRecordFocus={target=>{
  if(identityReady&&tabs.includes(target.tab)){
   setRecordFocus(target);
   setTab(target.tab);
  }
 }}
 onRefresh={refresh}
 onLogout={async()=>{

  const r=await fetch('/api/admin-session/logout',{
   method:'POST'
  });

  if(r.ok){

   setToken('');
   setData({});
   setRoles([]);
   setIdentityReady(false);
   setTab('Overview');

  }else{
   setError('Sign out failed');
  }

 }}
>{identityReady&&tabs.includes(tab)&&tab==='Overview'&&<ExecutiveDashboard />}{identityReady&&tabs.includes(tab)&&tab==='Inventory intelligence'&&<BranchInventoryIntelligence />}{identityReady&&tabs.includes(tab)&&tab==='Replenishment intelligence'&&<ReplenishmentIntelligence />}{identityReady&&tabs.includes(tab)&&tab==='Aging inventory'&&<AgingInventory />}{identityReady&&tabs.includes(tab)&&tab==='Reports'&&<ExecutiveReporting />}{identityReady&&tabs.includes(tab)&&tab==='Overview'&&<><div className="grid">{[['Accepted POS sales',overview.pos?.acceptedSales],['Gross POS sales (PKR)',overview.pos?.grossAcceptedSales],['Available stock units',overview.stock?.available],['In-transit transfers',overview.transfers?.inTransit],['Open shifts',overview.pos?.openShifts],['POS stock conflicts',overview.pos?.stockConflicts]].map(([k,v])=><MetricCard key={String(k)} label={String(k)} value={v??'—'}/>)}</div><section className="card"><h2>Locations</h2><Table rows={overview.locations||[]}/><p className="muted">{overview.notes?.join(' ')}</p></section></>}{identityReady&&tabs.includes(tab)&&tab==='Stock'&&<section className="card"><h2>Warehouse and branch inventory</h2><Table rows={list('/hq/stock-by-location')}/></section>}{identityReady&&tabs.includes(tab)&&tab==='Attention'&&<div className="stack">{['lowAvailability','stockConflicts','openShifts','inTransitTransfers'].map(k=><section className="card" key={k}><h2>{k}</h2><Table rows={attention[k]||[]}/></section>)}</div>}{identityReady&&tabs.includes(tab)&&tab==='Orders'&&<section className="card"><h2>Online orders</h2>{list('/orders').map(o=><article className="card" key={o.id} style={{marginBottom:12}}><div className="row"><strong>{o.orderNumber}</strong><span>{o.status}</span><span className="right">PKR {o.total}</span></div><p>{o.customerName} · {o.phone} · {o.city}</p><small>{o.address}</small><p>{o.lines?.map((l:Any)=>`${l.variant?.sku} × ${l.quantity}`).join(', ')}</p><div className="row">{o.status==='PLACED'&&<><button onClick={()=>mutate(`/orders/${o.id}/confirm`,{idempotencyKey:crypto.randomUUID()})}>Confirm</button><button className="danger" onClick={()=>mutate(`/orders/${o.id}/cancel`,{idempotencyKey:crypto.randomUUID()})}>Cancel</button></>}{o.status==='CONFIRMED'&&<><input aria-label="Courier" placeholder="Courier" style={{maxWidth:170}} value={action.courierName} onChange={e=>setAction(x=>({...x,courierName:e.target.value}))}/><input aria-label="Tracking number" placeholder="Tracking number" style={{maxWidth:210}} value={action.trackingNumber} onChange={e=>setAction(x=>({...x,trackingNumber:e.target.value}))}/><button disabled={!action.trackingNumber} onClick={()=>mutate(`/orders/${o.id}/dispatch`,{...action,idempotencyKey:crypto.randomUUID()})}>Dispatch</button></>}{o.status==='DISPATCHED'&&<button onClick={()=>mutate(`/orders/${o.id}/deliver`,{idempotencyKey:crypto.randomUUID()})}>Mark delivered</button>}</div></article>)}</section>}{identityReady&&tabs.includes(tab)&&tab==='Branch stock'&&<BranchStockWorkspace/>}{identityReady&&tabs.includes(tab)&&tab==='Transfers'&&<TransferManagement recordFocus={recordFocus} onClearFocus={()=>setRecordFocus(null)}/>}{identityReady&&tabs.includes(tab)&&tab==='Stock movements'&&<StockMovementHistory/>}{identityReady&&tabs.includes(tab)&&tab==='Warehouse inventory'&&<WarehouseInventory/>}{identityReady&&tabs.includes(tab)&&tab==='Catalog'&&<CatalogManagement recordFocus={recordFocus} onClearFocus={()=>setRecordFocus(null)}/>}{identityReady&&tabs.includes(tab)&&tab==='Purchasing'&&<PurchasingManagement recordFocus={recordFocus} onClearFocus={()=>setRecordFocus(null)}/>}{identityReady&&tabs.includes(tab)&&tab==='Stock counts'&&<section className="card stack"><h2>Physical stock counts</h2><label>
 Location
 <select
  value={form.countLocation||''}
  disabled={busy}
  onChange={e=>changeCountLocation(e.target.value)}
 >
  <option value="">Select location</option>
  {list('/inventory/locations')
   .filter(l=>l.active!==false&&
    ['WAREHOUSE','BRANCH'].includes(l.type))
   .map(l=><option key={l.id} value={l.id}>
    {l.name||l.code}
   </option>)}
 </select>
</label>

{field('countReference','Count reference')}

{form.countLocation&&
 <div className="card stack">
  <strong>Stock count baseline</strong>

  {captureReady?
   <p className="muted">
    Captured {new Date(countCapture!.snapshotAt).toLocaleString()}.
    Enter physically counted quantities without relying on system quantities.
   </p>:
   <p className="muted">
    {captureError?'Stock baseline unavailable.':'Preparing stock baseline...'}
   </p>}

  {captureError&&<p role="alert" className="error">{captureError}</p>}

  <button type="button" className="secondary"
   disabled={busy}
   onClick={()=>{
    if(!Object.keys(countLinesRef.current).length||
       window.confirm('Restart the physical count and discard entered quantities?')){
      clearCountLines();
    }
   }}>
   Restart stock count
  </button>
 </div>}

<InventoryBarcodeScanner
 key={form.countLocation||'none'}
 variants={list('/catalog/products').flatMap((p:Any)=>
  (p.variants||[])
   .filter((v:Any)=>typeof v.id==='string')
   .map((v:Any)=>({
    id:String(v.id),
    barcode:typeof v.barcode==='string'?v.barcode:undefined,
    sku:typeof v.sku==='string'?v.sku:undefined,
    title:p.title,
    active:v.active!==false
   }))
 )}
 disabled={busy||!form.countLocation||!captureReady}
 label="Scan physical stock unit (+1)"
 onMatch={variant=>scanCountVariant(variant.id)}
/>

<div className="row">
 {pick(
   'countVariant',
   variants().filter(v=>v.active!==false),
   'Add product manually'
 )}
 <button
  type="button"
  disabled={busy||!form.countLocation||!form.countVariant||!captureReady}
  onClick={addManualCountVariant}
 >
  Add count line
 </button>
</div>

<p className="muted">
 Scan each unit or enter a manually verified quantity.
 Enter zero explicitly when no physical units exist.
 Uncounted products are not treated as zero.
</p>

<div style={{overflowX:'auto'}}>
 <table style={{width:'100%',textAlign:'left'}}>
  <thead>
   <tr>
    <th>Product / SKU</th>
    <th>Counted quantity</th>
    <th>Action</th>
   </tr>
  </thead>
  <tbody>
   {Object.entries(countLines).map(([id,quantity])=>{

    const variant=variants().find(v=>v.id===id);

    return <tr key={id}>
     <td>
      {[variant?.sku,variant?.size,variant?.color]
       .filter(Boolean).join(' / ')||id}
     </td>
     <td>
      <input
       aria-label={'Count quantity '+(variant?.sku||id)}
       type="number"
       min={0}
       max={2147483647}
       step={1}
       disabled={busy}
       value={quantity}
       onChange={e=>updateCountLines({
        ...countLinesRef.current,
        [id]:e.target.value
       })}
      />
     </td>
     <td>
      <button
       type="button"
       className="secondary"
       disabled={busy}
       onClick={()=>{
        const next={...countLinesRef.current};
        delete next[id];
        updateCountLines(next);
       }}
      >
       Remove
      </button>
     </td>
    </tr>;

   })}
  </tbody>
 </table>
</div>

<p>
 <strong>Products counted: </strong>
 {Object.keys(countLines).length}
 {' | '}
 <strong>Units entered: </strong>
 {Object.values(countLines).reduce(
   (sum,value)=>sum+(
    value.trim()!==''&&
    Number.isSafeInteger(Number(value))&&
    Number(value)>=0
     ?Number(value):0
   ),0
 )}
</p>

<div className="row">
 <button
  type="button"
  className="secondary"
  disabled={busy||!Object.keys(countLines).length}
  onClick={()=>{
   if(window.confirm('Clear the current physical count?')){
    clearCountLines();
   }
  }}
 >
  Clear count
 </button>

 <button
  type="button"
  disabled={busy||!form.countLocation||!captureReady||
   !Object.keys(countLines).length}
  onClick={()=>void submitMultiProductCount()}
 >
  Create multi-product count
 </button>
</div>
<StockCountVarianceReview
  locations={list('/inventory/locations').map(l=>({id:String(l.id),name:String(l.name||l.code||l.id)}))}
  busy={busy}
  onCancel={async id=>{
    await req('/stock-counts/'+id+'/cancel','POST',{});
    await refresh();
  }}
  onPost={async id => {
    await req(`/stock-counts/${id}/post`, 'POST', {});
    await refresh();
  }}
/></section>}
{identityReady&&tabs.includes(tab)&&tab==='Count history'&&<StockCountHistory recordFocus={recordFocus} onClearFocus={()=>setRecordFocus(null)}/>}{identityReady&&tabs.includes(tab)&&tab==='Replenishment planner'&&<ReplenishmentPlanner/>}{identityReady&&tabs.includes(tab)&&tab==='Replenishment approvals'&&<ReplenishmentApprovals/>}{identityReady&&tabs.includes(tab)&&tab==='Dispatch & receiving'&&<DispatchReceiving/>}{identityReady&&tabs.includes(tab)&&tab==='Transfer exceptions'&&<TransferExceptions/>}{identityReady&&tabs.includes(tab)&&tab==='Fulfillment analytics'&&<FulfillmentAnalytics/>}{identityReady&&tabs.includes(tab)&&tab==='Demand planning'&&<DemandReplenishment/>}{identityReady&&tabs.includes(tab)&&tab==='POS demand forecast'&&<PosDemandForecast/>}{identityReady&&tabs.includes(tab)&&tab==='Forecast accuracy'&&<ForecastAccuracy/>}{identityReady&&tabs.includes(tab)&&tab==='Stock availability history'&&<StockAvailabilityHistory/>}{identityReady&&tabs.includes(tab)&&tab==='Stockout intelligence'&&<StockoutIntelligence/>}{identityReady&&tabs.includes(tab)&&tab==='Availability-adjusted demand'&&<AvailabilityAdjustedDemand/>}{identityReady&&tabs.includes(tab)&&tab==='Customers'&&<section className="card stack"><h2>Customer directory</h2>{field('customerPhone','Search phone')}<button onClick={async()=>{try{const x=await req('/retail/customers?phone='+encodeURIComponent(form.customerPhone||''));setData(d=>({...d,customersSearch:x}))}catch(e:any){setError(e.message)}}}>Search</button><Table rows={data.customersSearch||[]}/>{field('customerName','Customer name')}{field('customerEmail','Email')}<button onClick={()=>mutate('/retail/customers',{name:form.customerName,phone:form.customerPhone,email:form.customerEmail||undefined,consentMarketing:false})}>Add customer (no marketing consent)</button></section>}
{identityReady&&tabs.includes(tab)&&tab==='Governance'&&<section className="card stack"><h2>Price approvals & branch performance</h2>{pick('priceVariant',variants(),'Variant')}{field('proposedPrice','Proposed price','number')}{field('priceReason','Reason')}<button onClick={()=>mutate('/governance/price-requests',{variantId:form.priceVariant,proposedPrice:Number(form.proposedPrice),reason:form.priceReason})}>Request price change</button><Table rows={list('/governance/price-requests').map(x=>({id:x.id,status:x.status,proposedPrice:x.proposedPrice,reason:x.reason}))}/><div className="stack">
 {list('/governance/price-requests')
  .filter(x=>x.status==='PENDING')
  .map(x=>(

   <div
    key={x.id}
    style={{
     border:'1px solid #e2e8f0',
     borderRadius:10,
     padding:14,
     background:'#fff'
    }}
   >

    <div style={{
     display:'flex',
     justifyContent:'space-between',
     gap:12,
     flexWrap:'wrap'
    }}>

     <div>
      <strong>
       Price request {x.id.slice(0,8)}
      </strong>

      <p>
       Proposed price: PKR {Number(
        x.proposedPrice
       ).toLocaleString('en-PK',{
        minimumFractionDigits:2,
        maximumFractionDigits:2
       })}
      </p>

      <p>{x.reason}</p>
     </div>

     <span style={{color:'#b45309'}}>
      Pending review
     </span>

    </div>

    <div style={{
     display:'flex',
     gap:8,
     flexWrap:'wrap'
    }}>

     {isHQ&&x.canApprove===true&&(

      <button
       disabled={busy}
       onClick={()=>{

        if(window.confirm(
         'Approve this price change? The catalog price will be updated.'
        )){
         void mutate(
          `/governance/price-requests/${x.id}/approve`,
          {}
         );
        }

       }}
      >
       Approve price
      </button>

     )}

     {isHQ&&x.canReject===true&&(

      <button
       disabled={busy}
       style={{
        background:'#fff',
        color:'#b91c1c',
        border:'1px solid #fecaca'
       }}
       onClick={()=>{

        const reason=window.prompt(
         'Enter the reason for rejecting this request'
        );

        if(reason===null)return;

        if(
         reason.trim().length<5||
         reason.trim().length>500
        ){
         window.alert(
          'Enter a reason of 5 to 500 characters.'
         );
         return;
        }

        void mutate(
         `/governance/price-requests/${x.id}/reject`,
         {reason:reason.trim()}
        );

       }}
      >
       Reject request
      </button>

     )}

     {x.canWithdraw===true&&(

      <button
       disabled={busy}
       style={{
        background:'#fff',
        color:'#475569',
        border:'1px solid #cbd5e1'
       }}
       onClick={()=>{

        const reason=window.prompt(
         'Enter the reason for withdrawing your request'
        );

        if(reason===null)return;

        if(
         reason.trim().length<5||
         reason.trim().length>500
        ){
         window.alert(
          'Enter a reason of 5 to 500 characters.'
         );
         return;
        }

        void mutate(
         `/governance/price-requests/${x.id}/withdraw`,
         {reason:reason.trim()}
        );

       }}
      >
       Withdraw request
      </button>

     )}

    </div>

   </div>

  ))}
</div>{isHQ&&<><h3>Branch performance</h3><Table rows={list('/governance/branch-performance')}/></>}</section>}
{identityReady&&tabs.includes(tab)&&tab==='Clearance sales'&&<ClearanceCampaignManagement/>}
{identityReady&&tabs.includes(tab)&&tab==='Clearance exceptions'&&<ClearanceExceptionDashboard/>}
{identityReady&&tabs.includes(tab)&&tab==='Clearance finance'&&<ClearanceFinanceDashboard/>}
{identityReady&&tabs.includes(tab)&&tab==='Branch reconciliation'&&<BranchFinanceReconciliation/>}{identityReady&&tabs.includes(tab)&&tab==='Staff Management'&&<>
<section className="card">
<h2>Human Resources and Workforce Management</h2>
<p>Manage employment records, departments, designations and employment history independently of system login accounts.</p>
<a href="/admin/hr">Open Human Resources</a>
</section>
<StaffManagement/>
</>}
{identityReady&&tabs.includes(tab)&&tab==='Replenishment'&&<section className="card stack"><h2>Branch stock requests</h2><Table rows={list('/replenishment/requests')}/>{list('/replenishment/requests').filter(x=>x.status==='REQUESTED').map(x=><div className="row" key={x.id}><span>{x.quantity} × {variants().find(v=>v.id===x.variantId)?.sku||x.variantId}</span><button onClick={()=>mutate(`/replenishment/requests/${x.id}/approve`,{})}>Approve request</button><button className="secondary" onClick={()=>mutate(`/replenishment/requests/${x.id}/reject`,{})}>Reject</button></div>)}<p>Approval does not transfer inventory. Create and receive an audited transfer separately.</p></section>}
{identityReady&&tabs.includes(tab)&&tab==='Online inventory'&&<section className="card stack"><h2>Dedicated online-store inventory</h2><p>The online storefront now reads only the ONLINE stock location, never the warehouse. Create the ONLINE location once in your database using the setup instructions, then transfer inventory from the warehouse to ONLINE using the transfer workflow.</p><Table rows={list('/inventory/locations').filter(x=>x.type==='ONLINE')}/></section>}
{identityReady&&tabs.includes(tab)&&tab==='Stock adjustment'&&<section className="card"><h2>Audited stock adjustment</h2><form className="stack" style={{maxWidth:520}} onSubmit={e=>{e.preventDefault();void submitAdjustment()}}><label>Location<select required value={adjust.locationId} onChange={e=>setAdjust(x=>({...x,locationId:e.target.value}))}><option value="">Choose location</option>{list('/inventory/locations').map(l=><option value={l.id} key={l.id}>{l.name}</option>)}</select></label><label>Variant<select required value={adjust.variantId} onChange={e=>setAdjust(x=>({...x,variantId:e.target.value}))}><option value="">Choose SKU</option>{list('/catalog/products').flatMap(p=>p.variants||[]).map(v=><option key={v.id} value={v.id}>{v.sku}</option>)}</select></label><label>Quantity change (signed)<input required type="number" value={adjust.delta} onChange={e=>setAdjust(x=>({...x,delta:e.target.value}))}/></label><label>Reason<input required minLength={3} value={adjust.reason} onChange={e=>setAdjust(x=>({...x,reason:e.target.value}))}/></label>{Number(adjust.delta)>0&&
 <label>
  Approved valuation authorization ID (when costing controls require it)
  <input
   value={adjust.valuationAuthorizationId}
   onChange={e=>setAdjust(x=>({...x,valuationAuthorizationId:e.target.value}))}
  />
 </label>
}
<p className="muted">
 Existing inventory protections and valuation authorization requirements
 are enforced by the server. Use physical stock counts for reconciliation.
</p>
<button disabled={busy}>Review and record adjustment</button></form></section>}</EnterpriseWorkspace>}{error&&<Feedback tone="danger">{error}</Feedback>}{token&&Object.entries(data).filter(([,v])=>v?.error).map(([k,v])=><p className="error" key={k}>{k}: {(v as Any).error}</p>)}</main></>
}
function Table({rows}:{rows:Any[]}){
 const scope=useId();
 return <EnterpriseTable rows={rows} scope={scope}/>;
}
