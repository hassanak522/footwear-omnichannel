import CashOperations from './cash-operations';
import BranchRequestWorkspace from './BranchRequestWorkspace';
import ReturnsPanel from './returns-panel';
import {synchronizeFinancialJournal} from './financial-journal-sync';
import React,{useEffect,useMemo,useRef,useState} from 'react';import{createRoot}from'react-dom/client';import{ShoppingCart,Search,RefreshCw,Wifi,WifiOff,Package,Receipt,Settings,LogOut,Plus,Minus,Trash2}from'lucide-react';import type{Variant,SalePayload,OfflineAuthorityState}from'./global';import './style.css';
import { recoverPendingSale } from './sale-recovery';
type Line={item:Variant;qty:number};const money=(n:number)=>'Rs. '+n.toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
declare const __WALKIFY_DEPLOYMENT__:{
 channel:'STAGING'|'LIVE';datasetId:string;apiUrl:string;version:string;
};
const QA_MODE=import.meta.env.DEV&&import.meta.env.VITE_POS_QA_MODE==='true';
const DEFAULT_API_URL=QA_MODE?'http://127.0.0.1:3002/api/v1':__WALKIFY_DEPLOYMENT__.apiUrl;
const POS_DEPLOYMENT_LABEL=QA_MODE?'QA':__WALKIFY_DEPLOYMENT__.channel;

// R11_D3B_MANAGER_OPERATIONS

function ManagerReturnWorkspace({
 request,
 api,
 location,
 token,
 shiftId,
 deviceId
}:{
 request:(
  path:string,
  method?:string,
  body?:unknown
 )=>Promise<any>;
 api:string;
 location:string;
 token:string;
 shiftId:string;
 deviceId:string;
}){

 const[email,setEmail]=useState('');
 const[password,setPassword]=useState('');
 const[busy,setBusy]=useState(false);
 const[message,setMessage]=useState('');

 const[authorization,setAuthorization]=useState<{
  accessToken:string;
  managerId:string;
  expiresAt:number;
  context:string;
 }|null>(null);

 const context=JSON.stringify([
  api,location,token,shiftId,deviceId
 ]);

 const active=authorization!==null&&
  authorization.context===context&&
  authorization.expiresAt>Date.now();

 useEffect(()=>{
  setAuthorization(null);
  setPassword('');
  setMessage('');
 },[api,location,token,shiftId,deviceId]);

 useEffect(()=>{

  if(!authorization)return;

  const timer=window.setTimeout(()=>{

   setAuthorization(null);
   setPassword('');
   setMessage(
    'Manager authorization expired. Reauthorize to continue or recover the existing transaction.'
   );

  },Math.max(
   0,authorization.expiresAt-Date.now()
  ));

  return ()=>window.clearTimeout(timer);

 },[authorization]);

 async function managerRequest(
  accessToken:string,
  path:string,
  method='GET',
  body?:unknown
 ){

  if(!navigator.onLine){
   throw Error(
    'Returns and exchanges require an online connection'
   );
  }

  const response=await fetch(
   api.replace(/\/$/,'')+path,
   {
    method,
    headers:{
     'Content-Type':'application/json',
     Authorization:'Bearer '+accessToken
    },
    ...(body!==undefined?{
     body:JSON.stringify(body)
    }:{})
   }
  );

  const data=await response.json().catch(()=>({}));

  if(!response.ok){

   if(response.status===401||response.status===403){
    setMessage(
     'Manager access rejected. Verify branch assignment and permissions.'
    );
   }

   throw Error(
    'HTTP '+response.status+': '+
    (
     Array.isArray(data.message)
      ?data.message.join(', ')
      :data.message||'Request failed'
    )
   );
  }

  return data;
 }

 async function useBranchSession(){
  if(busy||!shiftId||!token||!deviceId||!location)return;
  setBusy(true);setMessage('');setPassword('');
  try{
   const [me,current]=await Promise.all([request('/auth/session'),request('/pos/shifts/active')]);
   if(me.authenticated!==true||!me.userId||!Array.isArray(me.roles)||!me.roles.includes('BRANCH_MANAGER')||
      !Array.isArray(me.locations)||!me.locations.includes(location)||
      current.status!=='OPEN'||current.cashierId!==me.userId||current.shiftId!==shiftId||
      current.locationId!==location||current.deviceId!==deviceId){
    throw Error('Use an assigned manager account below for this shift.');
   }
   setAuthorization({accessToken:token,managerId:me.userId,expiresAt:Date.now()+300000,context});
   setMessage('Branch manager session verified for five minutes. Payment controls still apply.');
  }catch(e){setMessage(String(e));}finally{setBusy(false);}
 }

 async function authorize(){

  if(busy)return;

  if(
   !token||
   !location||
   !shiftId||
   !deviceId||
   !navigator.onLine
  ){
   setMessage(
    'An online terminal with an active cashier shift is required.'
   );
   return;
  }

  if(!email.trim()||!password){
   setMessage('Enter manager credentials.');
   return;
  }

  setBusy(true);
  setAuthorization(null);
  setMessage('');

  const credentials={
   email:email.trim(),
   password
  };

  setPassword('');

  try{

   const cashierSession=await request(
    '/auth/session'
   );

   const login=await request(
    '/auth/login',
    'POST',
    credentials
   );

   if(
    !login||
    typeof login.accessToken!=='string'||
    !login.accessToken
   ){
    throw Error('Manager authentication failed');
   }

   const managerSession=await managerRequest(
    login.accessToken,
    '/auth/session'
   );

   const roles=Array.isArray(managerSession.roles)
    ?managerSession.roles:[];

   const locations=Array.isArray(
    managerSession.locations
   )?managerSession.locations:[];

   const hq=roles.includes('SUPER_ADMIN');

   const branchManager=
    roles.includes('BRANCH_MANAGER')&&
    locations.includes(location);

   if(
    managerSession.authenticated!==true||
    !managerSession.userId||
    (!hq&&!branchManager)
   ){
    throw Error(
     'An authorized manager for this branch is required'
    );
   }

   if(
    !cashierSession.userId||
    cashierSession.authenticated!==true
   ){
    throw Error(
     'Unable to verify the active cashier identity'
    );
   }

   const cashierIsManager=
    Array.isArray(cashierSession.roles)&&
    (
     cashierSession.roles.includes('SUPER_ADMIN')||
     cashierSession.roles.includes('BRANCH_MANAGER')
    );

   if(
    !cashierIsManager&&
    cashierSession.userId===managerSession.userId
   ){
    throw Error(
     'Independent manager authorization required'
    );
   }

   setAuthorization({
    accessToken:login.accessToken,
    managerId:managerSession.userId,
    expiresAt:Date.now()+5*60*1000,
    context
   });

   setEmail('');

   setMessage(
    'Manager operations unlocked for five minutes. Cashier shift unchanged.'
   );

  }catch(error:any){

   setAuthorization(null);

   setMessage(
    error?.message||'Manager authorization failed'
   );

  }finally{

   setBusy(false);
   setPassword('');

  }
 }

 async function authorizedRequest(
  path:string,
  method='GET',
  body?:unknown
 ){

  if(
   !authorization||
   authorization.context!==context||
   authorization.expiresAt<=Date.now()
  ){
   throw Error(
    'Manager authorization expired. Reauthorize and recover the existing transaction before retrying payment.'
   );
  }

  return managerRequest(
   authorization.accessToken,
   path,
   method,
   body
  );
 }

 return <>

  <section className="panel rs-manager-workspace">

   <div className="rs-manager-heading">

    <div>
     <h2>Returns & exchanges</h2>
     <p className="hint">
      Manager-authorized operations without changing the active cashier shift.
     </p>
    </div>

    <span className={
     active
      ?'rs-manager-state unlocked'
      :'rs-manager-state'
    }>
     {active?'Authorized':'Locked'}
    </span>

   </div>

   {!active&&(

    <div>
     <button disabled={busy||!token||!shiftId||!navigator.onLine} onClick={()=>void useBranchSession()}>
      Continue as signed-in branch manager
     </button>
     <p className="hint">For a separate cashier, an authorized manager can sign in below.</p>
    <div className="rs-manager-fields">

     <label>
      Manager email
      <input
       type="email"
       value={email}
       autoComplete="off"
       disabled={busy}
       onChange={e=>setEmail(e.target.value)}
      />
     </label>

     <label>
      Manager password
      <input
       type="password"
       value={password}
       autoComplete="off"
       disabled={busy}
       onChange={e=>setPassword(e.target.value)}
       onKeyDown={e=>{
        if(e.key==='Enter')void authorize();
       }}
      />
     </label>

     <button
      disabled={
       busy||
       !token||
       !shiftId||
       !deviceId||
       !location||
       !email.trim()||
       !password
      }
      onClick={()=>void authorize()}
     >
      {busy?'Authorizing...':'Authorize operations'}
     </button>

    </div></div>

   )}

   {active&&(

    <div className="rs-manager-active">

     <p>
      Manager access is temporary. Complete or reconcile
      outstanding transactions before locking this workspace.
     </p>

     <button
      className="secondary"
      onClick={()=>{

       if(!window.confirm(
        'Lock manager operations? Any unresolved payment must be recovered before retrying.'
       ))return;

       setAuthorization(null);
       setPassword('');
       setMessage('Manager operations locked.');

      }}
     >
      Lock manager operations
     </button>

    </div>

   )}

   {message&&<p role="status">{message}</p>}

  </section>

  {active&&authorization&&(

   <ReturnsPanel
    request={authorizedRequest}
    location={location}
    token={authorization.accessToken}
    shiftId={shiftId}
    deviceId={deviceId}
   />

  )}

 </>;
}

function App(){const[api,setApi]=useState(DEFAULT_API_URL);const[email,setEmail]=useState('');const[password,setPassword]=useState('');const[token,setToken]=useState('');const[device,setDevice]=useState('');const[deviceCode,setDeviceCode]=useState('POS-01');const[branches,setBranches]=useState<{id:string;name:string;type:string;active:boolean}[]>([]);const[location,setLocation]=useState('');const[shift,setShift]=useState('');const[opening,setOpening]=useState('0');const[items,setItems]=useState<Variant[]>([]);const[cart,setCart]=useState<Line[]>([]);const[query,setQuery]=useState('');const[tender,setTender]=useState<'CASH'|'CARD'|'SPLIT'>('CASH');const[cashAmount,setCashAmount]=useState('0');
// R10_3D22_CASH_TENDER
const[cashReceived,setCashReceived]=useState('');const[closingCash,setClosingCash]=useState('');
const units=[5000,1000,500,100,50,20,10,5,2,1];
const [bills,setBills]=useState<Record<string,string>>({});
const [closeNote,setCloseNote]=useState('');
const [day,setDay]=useState<any>(null);
const [lastClosed,setLastClosed]=useState('');
const [countedMode,setCountedMode]=useState(true);
const quantities=units.map(d=>Number(bills[d]||0));
const physical=units.reduce((a,d,i)=>a+d*quantities[i],0);
const countsValid=quantities.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1000000);
const countInput=countedMode?String(physical):closingCash;
const[reference,setReference]=useState('');const[status,setStatus]=useState('');const[busy,setBusy]=useState(false);const[online,setOnline]=useState(navigator.onLine);const[tab,setTab]=useState<'sale'|'history'|'settings'|'requests'>('sale');const[history,setHistory]=useState<any[]>([]);const[historyFilter,setHistoryFilter]=useState<'ALL'|'PENDING'|'STOCK_CONFLICT'|'ACCEPTED'>('ALL');const[pending,setPending]=useState(0);const syncingRef=useRef(false);const checkoutLockRef=useRef(false);const authBlockedRef=useRef(false);const[autoSync,setAutoSync]=useState(true);const[serverShiftSummary,setServerShiftSummary]=useState<any>(null);const[serverSummaryFetchedAt,setServerSummaryFetchedAt]=useState("");const[reviewAcknowledged,setReviewAcknowledged]=useState(false);const[customerQuery,setCustomerQuery]=useState('');const[customerMatches,setCustomerMatches]=useState<{id:string;name:string;phone:string}[]>([]);const[selectedCustomer,setSelectedCustomer]=useState<{id:string;name:string;phone:string}|null>(null);const[promoCode,setPromoCode]=useState('');const[promoQuote,setPromoQuote]=useState<any>(null);const[discountAttempts,setDiscountAttempts]=useState<any[]>([]);
const[offlineState,setOfflineState]=
 useState<OfflineAuthorityState|null>(null);

const[offlineCheckoutMode,setOfflineCheckoutMode]=
 useState(false);

const[offlineAllocationText,setOfflineAllocationText]=
 useState('');

const[offlineManagerEmail,setOfflineManagerEmail]=
 useState('');

const[offlineManagerPassword,setOfflineManagerPassword]=
 useState('');

const[offlineNote,setOfflineNote]=
 useState('');

useEffect(()=>{
 if(
  offlineState?.status!=='ACTIVE'||
  offlineState.expired
 ){
  setOfflineCheckoutMode(false);
 }
},[offlineState]);

// R10_3D25_FINAL_LIFECYCLE

useEffect(()=>{

 if(!token){
  setOfflineCheckoutMode(false);

  void window.pos.offlineClearCashier()
   .catch(()=>{});
 }

},[token]);

useEffect(()=>{

 if(!token||!online||!offlineState)return;

 if(offlineState.status==='REQUESTED')return;

 let cancelled=false;

 const recover=async()=>{

  try{

   const result=await window.pos.offlineRecover(token);

   if(!cancelled){
    setOfflineState(result);
   }

  }catch(error){

   if(!cancelled&&/HTTP 401/.test(String(error))){
    setOfflineCheckoutMode(false);

    await window.pos.offlineClearCashier()
     .catch(()=>{});
   }

  }
 };

 void recover();

 return()=>{
  cancelled=true;
 };

},[token,online,offlineState?.authorizationId]);

async function refreshOfflineState(){
 setOfflineState(await window.pos.offlineSnapshot());
}

useEffect(()=>{
 void refreshOfflineState().catch(e=>
  setStatus('Offline journal: '+String(e))
 );

 const timer=window.setInterval(()=>{
  void refreshOfflineState().catch(e=>
   setStatus('Offline journal: '+String(e))
  );
 },5000);

 return()=>window.clearInterval(timer);
},[]);

async function offlineManagerToken(){

 const credentials={
  email:offlineManagerEmail.trim(),
  password:offlineManagerPassword
 };

 setOfflineManagerPassword('');

 if(!credentials.email||!credentials.password){
  throw new Error('Manager credentials required');
 }

 const result=await request(
  '/auth/login','POST',credentials
 );

 if(!result?.accessToken){
  throw new Error('Manager authentication failed');
 }

 return String(result.accessToken);
}

async function issueOfflineAuthority(){
 if(busy)return;

 setBusy(true);

 try{

  if(!token||!device||!shift){
   throw new Error('Open an authenticated cashier shift first');
  }

  const allocations=offlineAllocationText
   .trim()
   .split(/\r?\n/)
   .filter(Boolean)
   .map(line=>{

    const [sku,rawQuantity]=line.trim().split(/\s+/);

    const variant=items.find(
     x=>x.sku===sku||x.id===sku
    );

    const quantity=Number(rawQuantity);

    if(
     !variant||
     !Number.isSafeInteger(quantity)||
     quantity<1
    ){
     throw new Error('Invalid allocation: '+line);
    }

    return {variantId:variant.id,quantity};
   });

  const managerToken=await offlineManagerToken();

  const result=await window.pos.offlineIssue(
   managerToken,allocations
  );

  await window.pos.offlineVerifyCashier(token);

  setOfflineState(result);
  setStatus('Offline authorization received.');

 }catch(e){
  setStatus(String(e));
 }finally{
  await refreshOfflineState().catch(()=>{});
  setBusy(false);
 }
}

async function recoverOfflineAuthority(){
 if(busy||!token)return;

 setBusy(true);

 try{
  setOfflineState(
   await window.pos.offlineRecover(token)
  );
  setStatus('Offline authorization status recovered.');
 }catch(e){
  setStatus(String(e));
 }finally{
  setBusy(false);
 }
}

async function sealOfflineAuthority(){
 if(busy)return;

 if(!window.confirm(
  'Seal the offline journal? No further offline sales will be allowed.'
 ))return;

 try{
  setOfflineState(await window.pos.offlineSeal());
  setStatus('Offline journal sealed.');
 }catch(e){
  setStatus(String(e));
 }
}

async function reconcileOfflineAuthority(){
 if(busy)return;

 setBusy(true);

 try{

  const managerToken=await offlineManagerToken();

  await window.pos.offlineReconcile(
   managerToken,
   offlineNote
  );

  await refreshOfflineState();
  setOfflineNote('');
  setStatus('Central offline reconciliation completed.');

 }catch(e){
  setStatus(String(e));
 }finally{
  setBusy(false);
 }
}

// R11_D2B_DESKTOP_DISCOUNT

// R11_D2B_DURABLE_PAYMENT

const manualCheckoutEnabled=
 import.meta.env.VITE_ENABLE_MANUAL_DISCOUNT_CHECKOUT==='true';

const[discountManagerEmail,setDiscountManagerEmail]=
 useState('');

const[discountManagerPassword,setDiscountManagerPassword]=
 useState('');

const[manualDiscountKind,setManualDiscountKind]=
 useState<'PERCENT'|'FIXED'>('PERCENT');

const[manualDiscountValue,setManualDiscountValue]=
 useState('');

const[manualDiscountReason,setManualDiscountReason]=
 useState('');

const[clearanceQuote,setClearanceQuote]=useState<any>(null);
const[clearanceSignature,setClearanceSignature]=useState('');
const[clearanceBusy,setClearanceBusy]=useState(false);
const[clearanceAttempts,setClearanceAttempts]=useState<any[]>([]);
// R8_01G_4B6_CLEARANCE_COUNT
const unresolvedClearanceCount=clearanceAttempts.filter(a=>{
 try{
  const payload=JSON.parse(a.payload);

  return payload.shiftId===shift &&
   a.status!=='ACCEPTED' &&
   a.status!=='REJECTED';
 }catch{
  return true;
 }
}).length;
const clearanceCheckoutEnabled=
 import.meta.env.VITE_ENABLE_CLEARANCE_CHECKOUT==='true';
useEffect(()=>{(async()=>{setApi(DEFAULT_API_URL);setDevice(await window.pos.getConfig('deviceId')||'');setLocation(await window.pos.getConfig('locationId')||'');setShift(await window.pos.getConfig('shiftId')||'');setItems(await window.pos.listCatalog());await refreshHistory();await refreshDiscountAttempts();await refreshClearanceAttempts();})();const yes=()=>setOnline(true),no=()=>setOnline(false);window.addEventListener('online',yes);window.addEventListener('offline',no);return()=>{window.removeEventListener('online',yes);window.removeEventListener('offline',no);};},[]);
async function refreshHistory(){const[h,p]=await Promise.all([window.pos.listSales(),window.pos.pendingSales()]);setHistory(h);setPending(p.length);}
async function request(path:string,method='GET',body?:unknown){
  const qaBridge = window.pos as typeof window.pos & {
    isQaOffline?: () => Promise<boolean>
  };

  if (qaBridge.isQaOffline && await qaBridge.isQaOffline()) {
    throw new Error('QA_SIMULATED_OFFLINE: Central API unavailable');
  }

  const res=await fetch(api.replace(/\/$/,'')+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});const data=await res.json().catch(()=>({}));if(!res.ok)throw Error('HTTP '+res.status+': '+(Array.isArray(data.message)?data.message.join(', '):data.message||'Request failed'));return data;}
async function login(){setBusy(true);try{const data=await request('/auth/login','POST',{email,password});await window.pos.offlineVerifyCashier(data.accessToken);
setToken(data.accessToken);
authBlockedRef.current=false;setPassword('');setStatus('Signed in. Open or resume your shift.');}catch(e){setStatus(String(e));}finally{setBusy(false);}}
async function loadBranches(){setBusy(true);try{const rows=await request('/inventory/locations');const list=Array.isArray(rows)?rows:(rows?.locations||[]);setBranches(list.filter((r:any)=>r.type==='BRANCH'&&r.active));setStatus('Branches loaded. Select the branch assigned to this terminal.');}catch(e){setStatus('Unable to load branches: '+String(e));}finally{setBusy(false);}}
async function registerDevice(){if(!token){setStatus('Sign in before registering a device');return;}if(!location){setStatus('Select a branch first');return;}if(!/^[A-Z0-9_-]{3,50}$/.test(deviceCode)){setStatus('Device code must be 3–50 uppercase letters, digits, underscores or hyphens');return;}if(device){setStatus('This terminal already has a registered device ID. Do not create another without administrator approval.');return;}setBusy(true);try{const created=await request('/pos/devices','POST',{code:deviceCode,locationId:location});if(!created?.id)throw new Error('Server did not return a device ID');setDevice(created.id);await window.pos.setConfig('deviceId',created.id);await window.pos.setConfig('locationId',location);await window.pos.setConfig('apiUrl',api);setStatus('POS device registered and saved. Open a cashier shift next.');}catch(e){setStatus('Device registration failed: '+String(e));}finally{setBusy(false);}}
// R10_3D24A_DESKTOP_SHIFT_RECOVERY
async function recoverActiveShift(){

 const active=await request('/pos/shifts/active');

 if(
  active?.found===false&&
  active.status==='NO_ACTIVE_SHIFT'
 ){
  return false;
 }

 if(
  active?.found!==true||
  active.status!=='OPEN'||
  !active.shiftId
 ){
  throw new Error('Invalid central shift recovery response');
 }

 if(
  active.deviceId!==device||
  active.locationId!==location
 ){
  throw new Error(
   'You have an active shift on another terminal or branch. '+
   'Contact your manager before continuing.'
  );
 }

 if(shift&&shift!==active.shiftId){
  throw new Error(
   'Local and central shift IDs differ. '+
   'Reconcile local transactions before changing shifts.'
  );
 }

 await window.pos.setConfig('shiftId',active.shiftId);

 setShift(active.shiftId);setOpening(String(active.openingCash));setTab('sale');
 setServerShiftSummary(null);
 setServerSummaryFetchedAt('');
 setReviewAcknowledged(false);

 setStatus(
  'Existing active shift recovered successfully. '+
  'Opening cash: PKR '+active.openingCash
 );

 return true;
}

async function openShift(){

 if(!token||!device||!location){
  setStatus('Sign in and configure the branch and device first.');
  return;
 }

 setBusy(true);

 try{

  if(await recoverActiveShift()){
   return;
  }

  if(shift){
   throw new Error(
    'A local shift ID remains configured but no active cashier shift was found. '+
    'Manager reconciliation is required before opening another shift.'
   );
  }

  const amount=Number(opening);
  const amountCents=Math.round(amount*100);

  if(
   !String(opening).trim()||
   !Number.isFinite(amount)||
   !Number.isSafeInteger(amountCents)||
   amountCents<0||
   amountCents>999999999999||
   Math.abs(amount*100-amountCents)>0.000001
  ){
   throw new Error('Enter a valid opening cash amount.');
  }

  if(!window.confirm(
   'Open shift with PKR '+amount.toFixed(2)+' opening cash?'
  )){
   return;
  }

  try{

   const r=await request(
    '/pos/shifts/open',
    'POST',
    {
     deviceId:device,
     openingCash:amount
    }
   );

   if(!r?.id){
    throw new Error('Invalid shift opening response');
   }

   await window.pos.setConfig('shiftId',r.id);

   setShift(r.id);
   setServerShiftSummary(null);
   setServerSummaryFetchedAt('');
   setReviewAcknowledged(false);

   setTab('sale');setStatus('Shift opened successfully');

  }catch(openError){

   if(await recoverActiveShift()){
    return;
   }

   throw openError;
  }

 }catch(e){

  setStatus('Shift opening or recovery: '+String(e));

 }finally{

  setBusy(false);
 }
}

/* R14C2_AUTOMATIC_CATALOG_SYNC */

const catalogSyncRef=useRef(false);

const catalogContextRef=useRef({
 token,
 api,
 device,
 location,
 busy,
 cartLength:cart.length
});

catalogContextRef.current={
 token,
 api,
 device,
 location,
 busy,
 cartLength:cart.length
};

const catalogFingerprintRef=useRef('');

function catalogFingerprint(variants:Variant[]){

 return JSON.stringify(
  [...variants]
   .sort((a,b)=>a.id.localeCompare(b.id))
   .map(v=>[
    v.id,
    v.barcode,
    v.sku,
    v.title,
    v.size,
    v.color,
    v.price
   ])
 );

}

async function cacheCatalog(silent=false){

 if(
  !token||
  authBlockedRef.current||
  catalogSyncRef.current||
  busy||
  checkoutLockRef.current
 ){
  return;
 }

 if(cart.length>0){

  if(!silent){
   setStatus(
    'Complete or clear the current cart before refreshing the product catalog.'
   );
  }

  return;
 }

 if(!navigator.onLine){

  if(!silent){
   setStatus(
    'Offline. Existing cached catalog retained.'
   );
  }

  return;
 }

 const started={
  token,
  api,
  device,
  location
 };

 const sameContext=()=>{

  const current=catalogContextRef.current;

  return (
   current.token===started.token&&
   current.api===started.api&&
   current.device===started.device&&
   current.location===started.location&&
   !authBlockedRef.current
  );

 };

 catalogSyncRef.current=true;

 if(!silent)setBusy(true);

 try{

  const products=await request('/catalog/products');

  if(!Array.isArray(products)){
   throw new Error('Invalid catalog response');
  }

  if(!sameContext())return;

  const variants:Variant[]=products
   .filter((p:any)=>
    p.active===true&&
    ['FOOTWEAR','ACCESSORY'].includes(
     p.enterpriseItemClass
    )
   )
   .flatMap((p:any)=>
    (p.variants||[])
     .filter((v:any)=>v.active===true)
     .map((v:any)=>({
      id:v.id,
      barcode:v.barcode,
      sku:v.sku,
      title:p.title,
      size:v.size,
      color:v.color,
      price:Number(v.price)
     }))
   );

  if(
   variants.some(v=>
    !v.id||
    typeof v.barcode!=='string'||
    !v.barcode.trim()||
    typeof v.sku!=='string'||
    !v.sku.trim()||
    !Number.isFinite(v.price)||
    v.price<0
   )
  ){
   throw new Error('Invalid catalog variant data');
  }

  if(
   new Set(variants.map(v=>v.id)).size
   !==variants.length
  ){
   throw new Error('Duplicate catalog variants');
  }

  const barcodeKeys=variants.map(
   v=>v.barcode.trim().toLowerCase()
  );

  if(
   new Set(barcodeKeys).size
   !==barcodeKeys.length
  ){
   throw new Error(
    'Duplicate normalized barcode identities. Contact HQ.'
   );
  }

  const current=catalogContextRef.current;

  if(
   !sameContext()||
   checkoutLockRef.current||
   current.cartLength>0||
   (silent&&current.busy)
  ){
   return;
  }

  const fingerprint=catalogFingerprint(variants);

  if(
   silent&&
   catalogFingerprintRef.current===fingerprint
  ){
   return;
  }

  await window.pos.replaceCatalog(variants);

  if(!sameContext())return;

  catalogFingerprintRef.current=fingerprint;

  setItems(variants);

  if(!silent){

   setStatus(
    `Cached ${variants.length} variants for offline lookup`
   );

  }

 }catch(e){

  if(!silent){

   setStatus(
    'Catalog refresh failed: '+String(e)
   );

  }else{

   console.warn(
    'Automatic catalog refresh deferred or failed',
    e
   );

  }

 }finally{

  catalogSyncRef.current=false;

  if(!silent&&sameContext()){
   setBusy(false);
  }

 }

}

/*
 Automatic catalog synchronization.

 Existing offline catalog remains usable when
 network access is unavailable.

 Full catalog requests are currently used.
 Unchanged responses are not rewritten locally.
*/

useEffect(()=>{

 catalogFingerprintRef.current='';

 if(!token)return;

 const refresh=()=>{

  const current=catalogContextRef.current;

  if(
   !navigator.onLine||
   authBlockedRef.current||
   current.busy||
   current.cartLength>0||
   checkoutLockRef.current||
   catalogSyncRef.current
  ){
   return;
  }

  void cacheCatalog(true);

 };

 const initial=window.setTimeout(
  refresh,
  1500
 );

 const timer=window.setInterval(
  refresh,
  120000
 );

 window.addEventListener(
  'online',
  refresh
 );

 return ()=>{

  window.clearTimeout(initial);
  window.clearInterval(timer);

  window.removeEventListener(
   'online',
   refresh
  );

 };

},[token,api,device,location,busy,cart.length]);
// R10_3D24C_FINANCIAL_SYNC_LIFECYCLE

const financialContextRef=useRef({
 token,api,device,location,tab,busy
});

financialContextRef.current={
 token,api,device,location,tab,busy
};

const [financialSyncMessage,setFinancialSyncMessage]=useState('');

async function syncFinancialJournal(){

 const snapshot=financialContextRef.current;

 const isCurrent=()=>{
  const current=financialContextRef.current;

  return (
   !!snapshot.token&&
   current.token===snapshot.token&&
   current.api===snapshot.api&&
   current.device===snapshot.device&&
   current.location===snapshot.location&&
   snapshot.tab==='settings'&&current.tab==='settings'&&
   !current.busy&&
   !checkoutLockRef.current&&
   !authBlockedRef.current&&
   navigator.onLine
  );
 };

 if(!isCurrent())return;

 try{

  const result=await synchronizeFinancialJournal({
   request:(path,method='GET')=>{
    if(!isCurrent()){
     throw Error('Financial synchronization context changed');
    }

    if(method!=='GET'){
     throw Error('Automatic financial recovery is read-only');
    }

    return request(path,'GET');
   },
   locationId:snapshot.location,
   deviceId:snapshot.device,
   isCurrent
  });

  if(!isCurrent())return;

  setFinancialSyncMessage(
   'Financial journal: '+
   result.refundsFinalized+' refunds finalized, '+
   result.exchangesFinalized+' exchanges finalized, '+
   result.unresolved+' unresolved.'+
   (
    result.discrepancies.length
     ?' Manager attention required: '+
       result.discrepancies.join(' | ')
     :''
   )
  );

 }catch(error){

  // R10_3D24C_FINANCIAL_SYNC_SESSION_GUARD

  if(
   financialContextRef.current.token!==snapshot.token||
   financialContextRef.current.api!==snapshot.api
  ){
   return;
  }

  if(/Unauthorized|HTTP 401/i.test(String(error))){

   authBlockedRef.current=true;

   setFinancialSyncMessage(
    'Financial synchronization suspended. Sign in again. '+
    'Local records are preserved.'
   );

  }else if(isCurrent()){

   setFinancialSyncMessage(
    'Financial synchronization unavailable. '+
    'Local records preserved. '+String(error)
   );
  }
 }
}

async function sync(silent=false){if(!token||syncingRef.current||authBlockedRef.current){if(authBlockedRef.current&&!silent)setStatus('Session expired or unauthorized. Sign in again under Setup & shift before retrying.');return;}syncingRef.current=true;

try{

 await syncFinancialJournal();

 if(
  authBlockedRef.current||
  financialContextRef.current.token!==token||
  financialContextRef.current.api!==api||
  financialContextRef.current.device!==device||
  financialContextRef.current.location!==location
 ){
  syncingRef.current=false;
  return;
 }

}catch(error){

 syncingRef.current=false;

 if(!silent)setStatus('Synchronization paused: '+String(error));

 return;
}

if(!silent)setBusy(true);let ok=0,conflicts=0;try{for(const row of await window.pos.pendingSales()){try{const result=await recoverPendingSale(row,device,request,token);if(result.status==='ACCEPTED'){await window.pos.setSaleResult(row.id,'ACCEPTED');ok++;}else if(result.status==='STOCK_CONFLICT'){await window.pos.setSaleResult(row.id,'STOCK_CONFLICT',result.conflictReason ?? undefined);conflicts++;}else await window.pos.setSaleResult(row.id,'PENDING','Unexpected server status');}catch(e){await window.pos.setSaleResult(row.id,'PENDING',String(e));if(/Unauthorized|HTTP 401/i.test(String(e))){authBlockedRef.current=true;setStatus('POS sync paused: session unauthorized. Sign in again under Setup & shift. Local sales are preserved.');}else if(!silent)setStatus('Sync paused: '+String(e));break;}}await refreshHistory();if(!silent||ok||conflicts)if(!authBlockedRef.current)setStatus(`Sync complete: ${ok} accepted, ${conflicts} stock conflicts. Pending items remain queued.`);}catch(e){if(!silent)setStatus('Sync failed: '+String(e));}finally{syncingRef.current=false;if(!silent)setBusy(false);}}
useEffect(()=>{if(!token||!autoSync)return;const timer=window.setInterval(()=>{if(navigator.onLine&&!authBlockedRef.current)void sync(true);},30000);const onReconnect=()=>{void sync(true);};window.addEventListener('online',onReconnect);return()=>{window.clearInterval(timer);window.removeEventListener('online',onReconnect);};},[token,api,autoSync,device,location,tab]);
// R10_3D22_BARCODE_SEARCH
const searchRef=useRef<HTMLInputElement>(null);

function invalidateSaleQuote(){
 setPromoQuote(null);
 setClearanceQuote(null);
 setClearanceSignature('');
 setCashReceived('');
}

function add(v:Variant){
 if(busy||checkoutLockRef.current)return;

 if(!Number.isFinite(v.price)||v.price<=0){
  setStatus('Product has an invalid selling price.');
  return;
 }

 invalidateSaleQuote();

 setCart(old=>{
  const existing=old.find(l=>l.item.id===v.id);

  return existing
   ?old.map(l=>l.item.id===v.id
     ?{...l,qty:l.qty+1}:l)
   :[...old,{item:v,qty:1}];
 });

 setQuery('');
 searchRef.current?.focus();
}

function change(id:string,delta:number){
 if(busy||checkoutLockRef.current)return;

 invalidateSaleQuote();

 setCart(old=>old.map(l=>
  l.item.id===id
   ?{...l,qty:l.qty+delta}
   :l
 ).filter(l=>l.qty>0));
}

function removeLine(id:string){
 if(busy||checkoutLockRef.current)return;

 invalidateSaleQuote();

 setCart(old=>old.filter(l=>l.item.id!==id));
}

function clearCart(){
 if(busy||checkoutLockRef.current||!cart.length)return;

 if(!window.confirm('Remove all items from the current cart?')){
  return;
 }

 setCart([]);
 setQuery('');
 setReference('');
 setCashAmount('0');
 invalidateSaleQuote();
 searchRef.current?.focus();
}

const normalizeSearch=(value:unknown)=>
 String(value??'').trim().toLowerCase();

const results=useMemo(()=>{
 const q=normalizeSearch(query);

 if(!q)return [];

 const ranked=items.map(item=>{
  const barcode=normalizeSearch(item.barcode);
  const sku=normalizeSearch(item.sku);

  const combined=[
   item.barcode,item.sku,item.title,item.size,item.color
  ].map(normalizeSearch).join(' ');

  const rank=
   barcode===q?0:
   sku===q?1:
   barcode.startsWith(q)?2:
   sku.startsWith(q)?3:
   combined.includes(q)?4:99;

  return {item,rank};
 });

 return ranked
  .filter(r=>r.rank<99)
  .sort((a,b)=>a.rank-b.rank)
  .slice(0,30)
  .map(r=>r.item);
},[query,items]);

const stockCartSignature=JSON.stringify(
 cart.map(line=>({
  id:line.item.id,
  quantity:line.qty
 }))
);

useEffect(()=>{

 let disposed=false;
 let inFlight=false;

 setLiveStock({});

 if(!token||!location||!online||!results.length){
  setLiveStockStatus(
   results.length?'UNAVAILABLE':'IDLE'
  );
  return;
 }

 setLiveStockStatus('LOADING');

 const refreshStock=async()=>{

  if(disposed||inFlight)return;

  inFlight=true;

  try{

   const response=await request(
    '/pos/checkout/preflight',
    'POST',
    {
     locationId:location,
     lines:results.map(v=>({
      variantId:v.id,
      quantity:1,
      unitPrice:v.price
     }))
    }
   );

   if(!Array.isArray(response?.lines)){
    throw new Error('Invalid availability response');
   }

   const checkedAt=new Date().toLocaleTimeString();

   const next:Record<string,LiveStockEntry>={};

   for(const line of response.lines){

    if(
     typeof line.variantId!=='string'||
     !Number.isFinite(Number(line.available))||
     !Array.isArray(line.issues)
    ){
     continue;
    }

    next[line.variantId]={
     available:Math.max(
      0,Math.floor(Number(line.available))
     ),
     issues:line.issues,
     checkedAt
    };
   }

   if(!disposed){
    setLiveStock(next);
    setLiveStockStatus('READY');
   }

  }catch{

   if(!disposed){
    setLiveStock({});
    setLiveStockStatus('UNAVAILABLE');
   }

  }finally{

   inFlight=false;

  }
 };

 const initial=window.setTimeout(
  ()=>void refreshStock(),
  350
 );

 const interval=window.setInterval(
  ()=>void refreshStock(),
  15000
 );

 return ()=>{
  disposed=true;
  window.clearTimeout(initial);
  window.clearInterval(interval);
 };

},[
 token,
 location,
 online,
 api,
 results,
 stockCartSignature,
 history
]);

/* R14C1_STRICT_BARCODE_SCANNING */
function scanProduct(){

 if(busy||checkoutLockRef.current)return;

 const q=normalizeSearch(query);

 if(!q)return;

 const exactBarcode=items.filter(
  item=>normalizeSearch(item.barcode)===q
 );

 const exactSku=items.filter(
  item=>normalizeSearch(item.sku)===q
 );

 if(exactBarcode.length>1){

  setStatus(
   'Duplicate barcode detected. Contact HQ to resolve the barcode identity.'
  );

  return;
 }

 if(exactSku.length>1){

  setStatus(
   'Duplicate SKU detected. Select the correct product manually.'
  );

  return;
 }

 if(
  exactBarcode.length===1&&
  exactSku.length===1&&
  exactBarcode[0].id!==exactSku[0].id
 ){

  setStatus(
   'Ambiguous barcode and SKU identity. Select the correct product manually.'
  );

  return;
 }

 if(exactBarcode.length===1){

  add(exactBarcode[0]);

  return;
 }

 if(exactSku.length===1){

  add(exactSku[0]);

  return;
 }

 setStatus(
  results.length
   ?'No exact barcode or SKU match. Select a product from the search results.'
   :'No exact product match. Refresh the product catalog if necessary.'
 );

}
const total=cart.reduce((s,l)=>s+Math.round(l.item.price*100)*l.qty,0)/100;
async function findCustomers(){if(!token){setStatus('Sign in to search customers');return;}if(customerQuery.trim().length<5){setStatus('Enter at least five phone characters');return;}try{const found=await request('/checkout-foundation/customers?phone='+encodeURIComponent(customerQuery.trim()));setCustomerMatches(found);setStatus(`Found ${found.length} customer(s).`);}catch(e){setStatus('Customer search failed: '+String(e));}}
async function checkCheckout(){
 if(!token||!location||!cart.length){setStatus('Sign in, select a branch and add products to check');return;}
 setBusy(true);try{
  const r=await request('/pos/checkout/preflight','POST',{locationId:location,lines:cart.map(l=>({variantId:l.item.id,quantity:l.qty,unitPrice:l.item.price}))});
  const problems=r.lines.filter((l:any)=>l.issues.length);
  if(problems.length)setStatus('HQ preflight warnings: '+problems.map((l:any)=>l.variantId.slice(0,8)+': '+l.issues.join(',')).join('; ')+'. Resolve before collecting payment.');
  else setStatus('HQ preflight passed at '+new Date(r.checkedAt).toLocaleTimeString()+'. Advisory only: price and stock may change before sync.');
 }catch(e){setStatus('Preflight unavailable: '+String(e)+'. Offline sale is still possible under existing policy.');}
 finally{setBusy(false)}
}
// R8_01G_4B5_CLEARANCE_QUOTE
const manualDiscountEntered=
 manualDiscountValue.trim()!=='';

const manualDiscountNumber=
 Number(manualDiscountValue);

const manualDiscountValid=
 manualDiscountEntered&&
 Number.isFinite(manualDiscountNumber)&&
 manualDiscountNumber>0&&
 Math.abs(
  manualDiscountNumber*100-
  Math.round(manualDiscountNumber*100)
 )<0.000001&&
 (
  manualDiscountKind!=='PERCENT'||
  manualDiscountNumber<=100
 )&&
 manualDiscountReason.trim().length>=3&&
 manualDiscountReason.trim().length<=500;

const manualDiscountRequest=
 manualDiscountValid?{
  kind:manualDiscountKind,
  value:manualDiscountNumber,
  reason:manualDiscountReason.trim()
 }:undefined;

const clearanceCartSignature=JSON.stringify({
 location,
 device,
 shift,
 customerId:selectedCustomer?.id??null,
 manualDiscountKind,
 manualDiscountValue,
 manualDiscountReason,
 lines:cart.map(l=>({
  variantId:l.item.id,
  quantity:l.qty,
  unitPrice:l.item.price
 })).sort((a,b)=>a.variantId.localeCompare(b.variantId))
});

const currentClearanceQuote=
 clearanceSignature===clearanceCartSignature
  ?clearanceQuote
  :null;

async function quoteClearance(){
 if(!token||!online||!location||!cart.length){
  setStatus(
   'Clearance quotation requires online login, branch and cart'
  );
  return;
 }

 setClearanceBusy(true);
 setClearanceQuote(null);
 setClearanceSignature('');

 try{
  if(manualDiscountEntered&&!manualDiscountValid){
   throw new Error(
    'Enter a valid discount and a reason of at least 3 characters.'
   );
  }

  const signature=clearanceCartSignature;

  const result=await request(
   '/pos/checkout/clearance-quote',
   'POST',
   {
    locationId:location,
    ...(manualDiscountRequest?{
     manualDiscount:manualDiscountRequest
    }:{}),
    lines:cart.map(l=>({
     variantId:l.item.id,
     quantity:l.qty
    }))
   }
  );

  if(
   !Array.isArray(result.lines)||
   result.locationId!==location||
   result.advisoryOnly!==true
  ){
   throw new Error('Unexpected clearance quote response');
  }

  if(
   manualDiscountEntered&&
   !result.combinedDiscount
  ){
   throw new Error(
    'Server does not support combined discount quotation.'
   );
  }

  setClearanceQuote(result);
  setClearanceSignature(signature);

  setStatus(
   result.stockReady
    ?'HQ clearance quote received. Preview only; no sale created.'
    :'Clearance quote received but stock is insufficient.'
  );
 }catch(e){
  setStatus('Clearance quote unavailable: '+String(e));
 }finally{
  setClearanceBusy(false);
 }
}
// R11_D2B_AUTOMATIC_QUOTATION

useEffect(()=>{

 if(
  !token||
  !online||
  !location||
  !shift||
  !cart.length||
  busy||
  clearanceBusy||
  (manualDiscountEntered&&!manualDiscountValid)
 ){
  return;
 }

 if(
  currentClearanceQuote&&
  Date.now()<Date.parse(currentClearanceQuote.expiresAt)
 ){
  return;
 }

 const timer=window.setTimeout(()=>{
  void quoteClearance();
 },650);

 return ()=>window.clearTimeout(timer);

},[
 clearanceCartSignature,
 token,
 online,
 api,
 busy
]);

useEffect(()=>{

 if(
  !currentClearanceQuote||
  !online||
  !token||
  busy||
  clearanceBusy||
  !cart.length
 ){
  return;
 }

 const expires=Date.parse(
  currentClearanceQuote.expiresAt
 );

 if(!Number.isFinite(expires))return;

 const timer=window.setTimeout(()=>{
  if(!checkoutLockRef.current){
   void quoteClearance();
  }
 },Math.max(1000,expires-Date.now()+100));

 return ()=>window.clearTimeout(timer);

},[
 currentClearanceQuote,
 online,
 token,
 busy,
 clearanceBusy,
 clearanceCartSignature
]);

const combinedDiscountQuote=
 currentClearanceQuote?.combinedDiscount;

const quotedManualDiscount=
 Number(combinedDiscountQuote?.manualDiscount??0);

const quotedClearanceDiscount=
 Number(
  combinedDiscountQuote?.clearanceDiscount??
  currentClearanceQuote?.discount??
  0
 );

const quotedDiscountTotal=
 Number(
  combinedDiscountQuote?.totalDiscount??
  currentClearanceQuote?.discount??
  0
 );

const quotedFinalPayable=
 Number(
  combinedDiscountQuote?.total??
  currentClearanceQuote?.total??
  total
 );

const discountManagerRequired=
 combinedDiscountQuote?.managerRequired===true;

function clearManualDiscount(){
 setManualDiscountValue('');
 setManualDiscountReason('');
 setClearanceQuote(null);
 setClearanceSignature('');
}

async function quotePromotion(){
 if(!token||!location||!cart.length){setStatus('Sign in, select branch and add products first');return;}
 setBusy(true);try{
  const r=await request('/pos/checkout/quote','POST',{locationId:location,promotionCode:promoCode.trim(),lines:cart.map(l=>({variantId:l.item.id,quantity:l.qty,unitPrice:l.item.price}))});
  setPromoQuote(r);
  setStatus(r.promotion.eligible?'Promotion preview calculated; checkout remains at full price.':'Promotion unavailable: '+r.promotion.reason);
 }catch(e){setPromoQuote(null);setStatus('Promotion quote failed: '+String(e));}finally{setBusy(false)}
}
// R8_01G_4B5B2_CLEARANCE_CHECKOUT

async function refreshClearanceAttempts(){
 setClearanceAttempts(await window.pos.listClearance());
}

async function reconcileClearanceAttempt(a:any){
 if(!token){
  setStatus('Sign in before clearance reconciliation.');
  return;
 }

 setBusy(true);

 try{
  const payload=JSON.parse(a.payload);

  // R8_01G_4B8B_CENTRAL_RECONCILIATION
  const central=await request(
   '/pos/checkout/clearance-attempt/'+
   encodeURIComponent(payload.deviceId)+'/'+
   encodeURIComponent(payload.localSaleId)
  );

  // R8_01G_4B8C_DESKTOP_RESOLUTION
  if(
   central.found===true&&
   central.status==='RESOLVED_NO_SALE'
  ){
   await window.pos.updateClearance(
    a.id,
    'REJECTED',
    undefined,
    'Resolved centrally as no sale. Original ID cannot be reused.'
   );

   await refreshClearanceAttempts();

   setStatus(
    'Manager resolution confirmed. '+
    'No sale recorded. Original transaction ID retired.'
   );
   return;
  }

  // R8_01G_4B11_REVIEW_STOP
  if(
   central.found===true&&
   central.status==='REVIEW_REQUIRED'
  ){
   await window.pos.updateClearance(
    a.id,
    'UNKNOWN',
    undefined,
    'Central manager review required. Do not charge or resubmit.'
   );

   await refreshClearanceAttempts();

   setStatus(
    'Central clearance attempt requires manager review. '+
    'Do not charge or resubmit.'
   );

   return;
  }
  const result=await request(
   '/pos/checkout/clearance-status/'+
   encodeURIComponent(payload.deviceId)+'/'+
   encodeURIComponent(payload.localSaleId)
  );

  if(
   result.found===true&&
   result.clearanceSale===true&&
   result.status==='ACCEPTED'&&
   result.paymentState==='SALE_RECORDED'&&
   result.integrity?.allocationValid===true
  ){
   await window.pos.updateClearance(
    a.id,'ACCEPTED',result
   );

   setStatus(
    'Clearance sale confirmed. Receipt available: '+
    a.id.slice(0,8)
   );
  }else{
   await window.pos.updateClearance(
    a.id,
    'UNKNOWN',
    undefined,
    'Manager reconciliation required. Do not collect payment again.'
   );

   setStatus(
    'Clearance sale not confirmed. Do not charge or resubmit. '+
    'Manager reconciliation required.'
   );
  }

  await refreshClearanceAttempts();
 }catch(e){
  setStatus(
   'Clearance recovery unavailable: '+String(e)+
   '. Do not collect payment again.'
  );
 }finally{
  setBusy(false);
 }
}

async function completeClearanceCheckout(){

 if(manualDiscountEntered&&(
  !manualCheckoutEnabled||
  !manualDiscountRequest
 )){
  setStatus(
   'Manual discount checkout is disabled or incomplete. '+
   'Do not collect payment.'
  );
  return;
 }

 if(!clearanceCheckoutEnabled){
  setStatus('Clearance checkout is disabled in this desktop build.');
  return;
 }

 if(checkoutLockRef.current||busy)return;

 if(!token||!online||!device||!shift||!location||!cart.length){
  setStatus('Online login, branch, device, shift and cart required.');
  return;
 }

 const quote=currentClearanceQuote;

 if(!quote||!quote.stockReady){
  setStatus('Obtain a stock-ready clearance quote first.');
  return;
 }

 if(
  !Number.isFinite(Date.parse(quote.expiresAt))||
  Date.now()>=Date.parse(quote.expiresAt)
 ){
  setStatus('Clearance quote expired. Request a new quote.');
  return;
 }

 if(manualDiscountEntered&&!quote.combinedDiscount){
  setStatus('Obtain a valid combined discount quote first.');
  return;
 }

 const due=Math.round(
  Number(quote.combinedDiscount?.total??quote.total)*100
 );

 const discount=Math.round(
  Number(
   quote.combinedDiscount?.totalDiscount??quote.discount
  )*100
 );

 if(manualDiscountEntered&&due<=0){
  setStatus('Manual discount must leave a positive payable amount.');
  return;
 }

 if(
  !Number.isSafeInteger(due)||
  due<0||
  !Number.isSafeInteger(discount)||
  discount<=0
 ){
  setStatus('A valid positive clearance discount is required.');
  return;
 }

 const cash=tender==='CASH'
  ?due
  :tender==='CARD'
   ?0
   :Math.round(Number(cashAmount)*100);

 if(
  !Number.isSafeInteger(cash)||
  cash<0||
  cash>due||
  (tender==='SPLIT'&&(cash===0||cash===due))
 ){
  setStatus('Invalid clearance tender split.');
  return;
 }

 if(
  (tender==='CARD'||tender==='SPLIT')&&
  !reference.trim()
 ){
  setStatus('Card terminal reference required.');
  return;
 }

 const existing=await window.pos.listClearance();

 if(existing.some(a=>
  a.status==='PREPARED'||a.status==='UNKNOWN'
 )){
  setStatus(
   'An unresolved clearance attempt exists. '+
   'Reconcile it before another clearance checkout.'
  );
  return;
 }

 if(!window.confirm(
  'Prepare discounted checkout for '+money(due/100)+
  '? Do not collect payment until authorization and '+
  'transaction preparation are confirmed.'
 ))return;

 checkoutLockRef.current=true;
 setBusy(true);

 try{
  const snapshot={
   deviceId:device,
   shiftId:shift,
   locationId:location,
   ...(selectedCustomer?{customerId:selectedCustomer.id}:{}),
   lines:cart.map(l=>({
    variantId:l.item.id,
    quantity:l.qty,
    unitPrice:l.item.price
   })),
   tenders:[
    ...(cash>0?[{
     type:'CASH',
     amount:cash/100
    }]:[]),
    ...(due-cash>0?[{
     type:'CARD',
     amount:(due-cash)/100,
     reference:reference.trim()
    }]:[])
   ]
  };

  const manualRequest=manualDiscountRequest;

  let checkoutPayload={
   ...snapshot,
   ...(manualRequest?{
    manualDiscount:manualRequest,
    localSaleId:crypto.randomUUID()
   }:{})
  };

  if(manualRequest&&quote.combinedDiscount.managerRequired){

   if(
    !discountManagerEmail.trim()||
    !discountManagerPassword
   ){
    throw Error('Independent manager credentials required');
   }

   let approval:any;

   try{

    approval=await request(
     '/pos/checkout/clearance-quote/approve',
     'POST',
     {
      locationId:snapshot.locationId,
      deviceId:snapshot.deviceId,
      shiftId:snapshot.shiftId,
      localSaleId:checkoutPayload.localSaleId,
      ...(snapshot.customerId?{
       customerId:snapshot.customerId
      }:{}),
      lines:snapshot.lines.map(line=>({
       variantId:line.variantId,
       quantity:line.quantity
      })),
      manualDiscount:manualRequest,
      managerEmail:discountManagerEmail.trim(),
      managerPassword:discountManagerPassword
     }
    );

   }catch{
    throw Error(
     'Manager authorization failed. No payment should be collected.'
    );
   }finally{
    setDiscountManagerPassword('');
   }

   if(
    !approval.approvalId||
    !Number.isFinite(Date.parse(approval.expiresAt))||
    Date.parse(approval.expiresAt)<=Date.now()||
    Math.round(Number(approval.quote?.total)*100)!==due||
    Math.round(
     Number(approval.quote?.manualDiscount)*100
    )!==Math.round(
     Number(quote.combinedDiscount.manualDiscount)*100
    )||
    JSON.stringify(approval.quote?.lines)!==
     JSON.stringify(quote.combinedDiscount.lines)
   ){
    throw Error(
     'Approval quotation changed. Refresh before collecting payment.'
    );
   }

   checkoutPayload={
    ...checkoutPayload,
    ...{manualDiscountApprovalId:approval.approvalId}
   };
  }

  // Persist exact transaction identity and authorized payload.
  // Manager credentials are never included in this payload.
  const attempt=await window.pos.prepareClearance(
   checkoutPayload
  );

  await refreshClearanceAttempts();

  try{
   // R8_01G_4B8B_DESKTOP_REGISTRATION
   // Register the already-persisted transaction before checkout.
   const registration=await request(
    '/pos/checkout/clearance-attempt/register',
    'POST',
    {
     deviceId:attempt.payload.deviceId,
     localSaleId:attempt.payload.localSaleId,
     shiftId:attempt.payload.shiftId,
     locationId:attempt.payload.locationId
    }
   );

   if(
    registration.localSaleId!==attempt.payload.localSaleId||
    !['REGISTERED','ACCEPTED'].includes(registration.status)
   ){
    throw Error(
     'Central clearance registration was not confirmed'
    );
   }

   if(registration.status==='ACCEPTED'){
    throw Error(
     'Central attempt already accepted. Reconcile original sale.'
    );
   }
   if(!window.confirm(
    'Transaction prepared and registered. Collect or verify '+
    'payment of '+money(due/100)+
    ' using the selected tender. Press OK only after payment '+
    'is confirmed. Cancel requires reconciliation of this attempt.'
   )){
    throw Error(
     'Payment not confirmed. Reconcile the registered attempt.'
    );
   }

   const response=await request(
    '/pos/checkout/clearance-sale',
    'POST',
    attempt.payload
   );

   // A response alone is not enough to finalize a receipt.
   // Retrieve the authoritative server-side allocation.
   const confirmed=await request(
    '/pos/checkout/clearance-status/'+
    encodeURIComponent(attempt.payload.deviceId)+'/'+
    encodeURIComponent(attempt.payload.localSaleId)
   );

   if(
    response.status!=='ACCEPTED'||
    confirmed.found!==true||
    confirmed.clearanceSale!==true||
    confirmed.status!=='ACCEPTED'||
    confirmed.paymentState!=='SALE_RECORDED'||
    confirmed.integrity?.allocationValid!==true
   ){
    throw Error('Sale requires server reconciliation.');
   }

   await window.pos.updateClearance(
    attempt.id,'ACCEPTED',confirmed
   );

   setCart([]);
   setManualDiscountValue('');
   setManualDiscountReason('');
   setDiscountManagerEmail('');
   setDiscountManagerPassword('');
   setClearanceQuote(null);
   setClearanceSignature('');
   setSelectedCustomer(null);
   setReference('');
   setCashAmount('0');

   setStatus(
    'Clearance sale accepted: '+
    attempt.id.slice(0,8)+
    '. Receipt available in Sales & sync.'
   );
  }catch(e){
   await window.pos.updateClearance(
    attempt.id,
    'UNKNOWN',
    undefined,
    String(e)
   );

   setStatus(
    'Clearance transaction uncertain: '+String(e)+
    '. Do not charge again. Reconcile using Sales & sync.'
   );
  }

  await refreshClearanceAttempts();
 }catch(e){
  setStatus(
   'Clearance preparation failed: '+String(e)+
   '. Check the clearance ledger before attempting again.'
  );
 }finally{
  checkoutLockRef.current=false;
  setBusy(false);
 }
}
async function refreshDiscountAttempts(){setDiscountAttempts(await window.pos.listDiscounted());}
async function reconcileDiscountAttempt(a:any){
 if(!token){setStatus('Sign in to check discounted checkout status');return;}
 const payload=JSON.parse(a.payload);
 setBusy(true);
 try{
  const r=await request(`/pos/checkout/discounted-status/${encodeURIComponent(payload.deviceId)}/${encodeURIComponent(payload.localSaleId)}`);
  if(r.found&&r.status==='ACCEPTED'){
   await window.pos.updateDiscounted(a.id,'ACCEPTED',r);
   setStatus('Server confirmed discounted sale '+a.id.slice(0,8)+'. Receipt is available.');
  }else if(r.found){
   await window.pos.updateDiscounted(a.id,'UNKNOWN',r,'Server returned '+r.status+'; manager review required');
   setStatus('Sale found but not accepted. Manager review required. Do not collect payment again.');
  }else{
   await window.pos.updateDiscounted(a.id,'UNKNOWN',undefined,'Not found on server. Do not charge again until reconciled.');
   setStatus('Not found on server. Payment state is unknown. Do not charge again; manager must reconcile.');
  }
  await refreshDiscountAttempts();
 }catch(e){setStatus('Recovery lookup failed: '+String(e)+'. Do not collect payment again.');}
 finally{setBusy(false);}
}
// R10_3D22_CHECKOUT_PREFLIGHT
// R10_3D22_STOCK_LOOKUP
type LiveStockEntry={
 available:number;
 issues:string[];
 checkedAt:string;
};

const[liveStock,setLiveStock]=useState<
 Record<string,LiveStockEntry>
>({});

const[liveStockStatus,setLiveStockStatus]=useState<
 'IDLE'|'LOADING'|'READY'|'UNAVAILABLE'
>('IDLE');

async function validateRetailCheckout(){
 if(!navigator.onLine){
  throw new Error(
   'Offline checkout requires a valid server-issued offline authorization. Reconnect before collecting payment.'
  );
 }

 const result=await request(
  '/pos/checkout/preflight',
  'POST',
  {
   locationId:location,
   lines:cart.map(l=>({
    variantId:l.item.id,
    quantity:l.qty,
    unitPrice:l.item.price
   }))
  }
 );

 if(!Array.isArray(result?.lines)||
    result.lines.length!==cart.length){
  throw new Error('Incomplete checkout validation response');
 }

 const problems=result.lines.filter(
  (line:any)=>
   !Array.isArray(line.issues)||line.issues.length>0
 );

 if(problems.length){
  const details=problems.map((line:any)=>{
   const product=cart.find(
    l=>l.item.id===line.variantId
   );

   return (product?.item.title||line.variantId)+': '+
    (Array.isArray(line.issues)
     ?line.issues.join(', ')
     :'Invalid validation response');
  });

  throw new Error(
   'Checkout blocked: '+details.join('; ')
  );
 }

 return true;
}

async function complete(){
 if(manualDiscountEntered){
  setStatus(
   'Remove the manual discount before standard checkout. '+
   'Manual discount payment is not yet enabled.'
  );
  return;
 }

 if(checkoutLockRef.current||busy)return;

 // R10_3D25_AUTHORIZED_OFFLINE_CHECKOUT

 const offlineCheckout=offlineCheckoutMode;

 if(!navigator.onLine&&!offlineCheckout){
  setStatus(
   'Connection unavailable. Enable authorized offline checkout before collecting cash.'
  );
  return;
 }

 if(offlineCheckout){

  const authority=await window.pos.offlineSnapshot();

  if(
   !authority||
   authority.status!=='ACTIVE'||
   authority.expired||
   authority.deviceId!==device||
   authority.locationId!==location||
   authority.shiftId!==shift
  ){
   setStatus('Valid terminal-bound offline authorization required.');
   return;
  }

  if(
   tender!=='CASH'||
   selectedCustomer||
   promoCode.trim()||
   promoQuote||
   clearanceQuote
  ){
   setStatus(
    'Offline checkout permits standard cash sales only. Remove customer, promotion and clearance selections.'
   );
   return;
  }

  for(const line of cart){

   const allocation=authority.allocations.find(
    x=>x.variantId===line.item.id
   );

   if(
    !allocation||
    line.qty>allocation.remainingQty||
    Math.round(line.item.price*100)!==
     Math.round(Number(allocation.authorizedPrice)*100)
   ){
    setStatus(
     'Offline allocation or authorized price mismatch: '+line.item.sku
    );
    return;
   }
  }
 }

 if(!token||(!offlineCheckout&&authBlockedRef.current)){
  setStatus('Sign in again before recording a sale.');
  return;
 }

 if(!location){
  setStatus('Select an authorized branch first.');
  return;
 }

 if(tender==='CASH'){
  const received=Number(cashReceived);
  const receivedCents=Math.round(received*100);
  const dueCents=Math.round(total*100);

  if(
   !cashReceived.trim()||
   !Number.isFinite(received)||
   !Number.isSafeInteger(receivedCents)||
   Math.abs(received*100-receivedCents)>0.000001||
   receivedCents<dueCents
  ){
   setStatus('Enter sufficient cash received, with up to two decimals.');
   return;
  }
 }
if(!shift||!device||!cart.length){setStatus('Open a shift and add products first');return;}if((tender==='CARD'||tender==='SPLIT')&&!reference.trim()){setStatus('Card payment requires a terminal reference');return;}
 const cashCents=tender==='CASH'?Math.round(total*100):tender==='CARD'?0:Math.round(Number(cashAmount)*100);
 const totalCents=Math.round(total*100);
 if(!Number.isFinite(cashCents)||cashCents<0||cashCents>totalCents||(tender==='SPLIT'&&(cashCents===0||cashCents===totalCents))){setStatus('Split payment requires both a positive cash and positive card amount');return;}
  if(!Number.isSafeInteger(totalCents)||totalCents<=0){
  setStatus('Invalid sale total');
  return;
 }

 const cardCents=totalCents-cashCents;

 if(!Number.isSafeInteger(cashCents)){
  setStatus('Invalid cash tender');
  return;
 }

 const changeDue=tender==='CASH'
  ?(Math.round(Number(cashReceived)*100)-totalCents)/100
  :0;

 const offlinePayload:SalePayload={
  offline:true,
  deviceId:device,
  shiftId:shift,
  lines:cart.map(line=>({
   variantId:line.item.id,
   quantity:line.qty,
   unitPrice:line.item.price
  })),
  tenders:[{
   type:'CASH',
   amount:totalCents/100
  }]
 };

 if(offlineCheckout){
  try{
   await window.pos.offlinePreflight(offlinePayload);
  }catch(error){
   setStatus(String(error));
   return;
  }
 }

 const confirmed=window.confirm(
   (offlineCheckout
  ?'CONFIRM AUTHORIZED OFFLINE CASH SALE\nProvisional receipt; central acceptance pending.\n\n'
  :'CONFIRM RETAIL SALE\n\n')+
  'Total: '+money(totalCents/100)+'\n'+
  'Cash payment: '+money(cashCents/100)+'\n'+
  'Card payment: '+money(cardCents/100)+'\n'+
  (tender==='CASH'
   ?'Cash received: '+money(Number(cashReceived))+'\n'+
    'Change to return: '+money(changeDue)+'\n'
   :'')+
  (cardCents>0
   ?'\nConfirm the external card terminal approved payment.\n'
   :'')+
  '\nRecord this sale?'
 );

 if(!confirmed)return;

 checkoutLockRef.current=true;
setBusy(true);

try{
 if(!offlineCheckout&&!await validateRetailCheckout()){
  setStatus('Checkout cancelled. Cart preserved.');
  return;
 }

 const payload:SalePayload={...(selectedCustomer?{customerId:selectedCustomer.id}:{}),deviceId:device,shiftId:shift,lines:cart.map(l=>({variantId:l.item.id,quantity:l.qty,unitPrice:l.item.price})),tenders:[...(cashCents>0?[{type:'CASH' as const,amount:cashCents/100}]:[]),...(cardCents>0?[{type:'CARD' as const,amount:cardCents/100,reference:reference.trim()}]:[])]};const id=await window.pos.saveSale(
 offlineCheckout?offlinePayload:payload
);

if(offlineCheckout){
 await refreshOfflineState().catch(()=>{});
}setCart([]);setPromoQuote(null);setPromoCode('');setSelectedCustomer(null);setCustomerMatches([]);setCustomerQuery('');setReference('');setCashAmount('0');setCashReceived('');await refreshHistory();setStatus(
 offlineCheckout
  ?'Offline cash sale '+id.slice(0,8)+' recorded. Central acceptance pending.'
  :'Sale '+id.slice(0,8)+' saved locally. HQ acceptance is separate.'
);if(token&&!authBlockedRef.current)window.setTimeout(()=>void sync(true),250);}catch(e){setStatus(String(e));}finally{checkoutLockRef.current=false;setBusy(false);}}
const shiftSales=useMemo(()=>history.filter(s=>{try{return JSON.parse(s.payload).shiftId===shift;}catch{return false;}}),[history,shift]);
const accepted=shiftSales.filter(s=>s.status==='ACCEPTED');
const shiftCash=accepted.reduce((sum,s)=>sum+JSON.parse(s.payload).tenders.filter((t:any)=>t.type==='CASH').reduce((n:number,t:any)=>n+Math.round(Number(t.amount)*100),0),0)/100;
const shiftCard=accepted.reduce((sum,s)=>sum+JSON.parse(s.payload).tenders.filter((t:any)=>t.type==='CARD').reduce((n:number,t:any)=>n+Math.round(Number(t.amount)*100),0),0)/100;
const unsettled=shiftSales.filter(s=>s.status!=='ACCEPTED');
const localCashEstimate=Number(opening)+shiftCash;
const centralSummary=
 serverShiftSummary?.shiftId===shift
  ? serverShiftSummary
  : null;
const centralExpected=
 centralSummary?.expectedCash==null
  ? null
  : Number(centralSummary.expectedCash);
const centralVariance=
 centralExpected===null||!countInput.trim()||!Number.isFinite(Number(countInput))
  ? null
  : Math.round(
     (Number(countInput)-centralExpected)*100
    )/100;
const conflicted=shiftSales.filter(s=>s.status==='STOCK_CONFLICT');
const queued=shiftSales.filter(s=>s.status==='PENDING');

useEffect(()=>{
 setDay(null);setLastClosed('');setBills({});setCloseNote('');setClosingCash('');
 setServerShiftSummary(null);
},[token,device,location]);
useEffect(()=>{
 if(tab!=='settings'||!location||!token)return;
 let active=true;
 setDay(null);
 void request('/pos/cashier-day/'+encodeURIComponent(location))
  .then(data=>{if(active)setDay(data);})
  .catch(()=>{if(active)setDay({failed:true});});
 return ()=>{active=false;};
},[location,token,tab,shift]);
async function loadShiftSummary(){
 if(!shift||!token){
  setStatus('Sign in and open a shift first');
  return;
 }
 setServerShiftSummary(null);
 setServerSummaryFetchedAt('');
 try{
  const data=await request(
   `/pos/shifts/${shift}/summary`
  );
  if(
   data?.shiftId!==shift ||
   !Number.isFinite(Number(data.expectedCash))
  ){
   throw new Error('Invalid central shift summary');
  }
  setServerShiftSummary(data);
  setServerSummaryFetchedAt(new Date().toLocaleString());
  setStatus('Central cash reconciliation refreshed.');
 }catch(e){
  setStatus('Central reconciliation unavailable: '+String(e));
 }
}
async function closeShift(){

 try{

  if(await window.pos.offlineSnapshot()){
   setStatus(
    'Seal and reconcile the offline authorization before closing this shift.'
   );
   return;
  }

 }catch(error){
  setStatus(String(error));
  return;
 }
 if(!shift||!token){
  setStatus('Sign in and open a shift first');
  return;
 }

 setBusy(true);
 try{
  await refreshHistory();

  // R8_01G_4B6_SHIFT_GUARD
  // Read the durable ledger, not the React history cache.
  // R10_3D23B_SHIFT_EXCHANGE_GUARD
  const exchangeRecords=await window.pos.listExchanges();

  // R10_3D24C_REFUND_SHIFT_GUARD
 const unresolvedRefunds=await window.pos.listRefunds();

 if(unresolvedRefunds.length){
  throw new Error(
   'Shift closing blocked: reconcile all unresolved refund payouts first.'
  );
 }

const unresolvedExchanges=exchangeRecords.filter(
   attempt=>!['ACCEPTED','RESOLVED_NO_EXCHANGE'].includes(attempt.status)
  );

  if(unresolvedExchanges.length){
   setStatus(
    'SHIFT CLOSING BLOCKED: '+
    unresolvedExchanges.length+
    ' unresolved exchange transaction(s). '+
    'Open Returns and reconcile exchange history first.'
   );

   return;
  }

  const clearanceRecords=await window.pos.listClearance();

  const unresolvedClearance=clearanceRecords.filter(a=>{
   try{
    const payload=JSON.parse(a.payload);

    return payload.shiftId===shift &&
     a.status!=='ACCEPTED' &&
     a.status!=='REJECTED';
   }catch{
    // Corrupt records must never be silently ignored.
    return true;
   }
  });

  if(unresolvedClearance.length){
   setStatus(
    'SHIFT CLOSING BLOCKED: '+
    unresolvedClearance.length+
    ' unresolved clearance transaction(s). '+
    'Open Sales & sync and reconcile them before closing.'
   );

   setClearanceAttempts(clearanceRecords);
   return;
  }

  const all=await window.pos.listSales();

  const unresolved=all.filter(s=>{
   try{
    return JSON.parse(s.payload).shiftId===shift &&
     s.status==='PENDING';
   }catch{
    return true;
   }
  });

  if(unresolved.length){
   setStatus(
    `Cannot close: ${unresolved.length} unsynchronized sales.`
   );
   return;
  }

  const conflicts=all.some(s=>{
   try{
    return JSON.parse(s.payload).shiftId===shift &&
     s.status==='STOCK_CONFLICT';
   }catch{
    return false;
   }
  });

  if(conflicts&&!reviewAcknowledged){
   setStatus(
    'Review and acknowledge stock-conflicted sales first.'
   );
   return;
  }

  if(cart.length||checkoutLockRef.current||syncingRef.current){
   throw Error('Finish checkout, empty the cart and wait for sync before closing.');
  }
  if(countedMode&&!Object.values(bills).some(value=>value.trim()))throw Error('Enter at least one quantity. Enter 0 to confirm an empty drawer.');
  if(countedMode&&!countsValid)throw Error('Enter whole quantities from 0 to 1,000,000.');
  if(!countInput.trim())throw Error('Enter the physical count first.');
  const counted=Number(countInput);

  if(
   !Number.isFinite(counted) ||
   counted<0 ||
   !Number.isSafeInteger(Math.round(counted*100)) ||
   Math.abs(counted*100-Math.round(counted*100))>0.000001
  ){
   setStatus('Enter a valid closing cash amount (2 decimals).');
   return;
  }

  // Always fetch a fresh authoritative summary.
  const latest=await request(
   `/pos/shifts/${shift}/summary`
  );

  if(latest?.shiftId!==shift||latest.status!=='OPEN'){
   throw new Error('Shift is not open on the server');
  }

  const openingCash=Number(latest.openingCash);
  const cashSales=Number(latest.cashSales);
  const drawerAdjustment=Number(latest.drawerAdjustment);
  const expected=Number(latest.expectedCash);

  if(
   ![
    openingCash,
    cashSales,
    drawerAdjustment,
    expected
   ].every(Number.isFinite)
  ){
   throw new Error('Invalid server cash reconciliation');
  }

  setServerShiftSummary(latest);
  setServerSummaryFetchedAt(new Date().toLocaleString());

  const variance=
   Math.round((counted-expected)*100)/100;

  if(countedMode&&variance!==0&&closeNote.trim().length<3){
   throw Error('Explain the cash difference in the closing note.');
  }
  const confirmed=window.confirm(
   'CENTRAL SHIFT CLOSING\n\n'+
   'Opening cash: '+money(openingCash)+'\n'+
   'Accepted cash sales: '+money(cashSales)+'\n'+
   'Approved drawer adjustment: '+
     money(drawerAdjustment)+'\n'+
   'Expected cash: '+money(expected)+'\n'+
   'Counted cash: '+money(counted)+'\n'+
   'Variance: '+money(variance)+'\n\n'+
   'Approved cash refunds are already included in '+
   'drawer adjustments. Do not deduct them again.\n\n'+
   (countedMode?'Close shift and submit the physical count for review? Handover remains separate.':'Close shift only? You must submit the count separately.')
  );

  if(!confirmed){
   setStatus('Shift closing cancelled.');
   return;
  }

  const result=await request(
   '/pos/shifts/'+shift+(countedMode?'/close-counted':'/close'),'POST',
   countedMode?{closingCash:counted,locationId:location,deviceId:device,
    quantities,note:closeNote.trim(),expectedCents:Math.round(expected*100),acceptedSales:latest.acceptedSales}
    :{closingCash:counted}
  );
  if(result?.id!==shift||result.status!=='CLOSED')throw Error('Confirm the shift status before retrying.');
  await clearClosedShift();
  setStatus(countedMode?'Shift closed and count submitted for review. Load the closed shift under Sales & sync for handover.':'Closed. Submit the count separately under Sales & sync.');
 }catch(e){
  setStatus('Closing check: '+String(e)+' If the response was interrupted, check the saved shift before retrying.');
 }finally{
  setBusy(false);
 }
}
async function clearClosedShift(){
 await window.pos.setConfig('shiftId','');
 setLastClosed(shift);setShift('');setClosingCash('');setBills({});setCloseNote('');
 setOpening('0');setCountedMode(true);
 setServerShiftSummary(null);setServerSummaryFetchedAt('');setReviewAcknowledged(false);
}
async function recoverClose(){
 setBusy(true);
 try{
  const state=await request('/cash-reconciliation/operations/'+shift);
  if(!shift||state.shiftId!==shift||state.locationId!==location||state.snapshot?.deviceId!==device){
   throw Error('Closed shift does not match this terminal');
  }
  await clearClosedShift();
  setStatus(state.reconciliation?'Closed shift verified. Count already submitted.':'Closed shift verified. Submit cash under Sales & sync.');
 }catch(e){setStatus('No matching closed shift verified. '+String(e));}
 finally{setBusy(false);}
}
async function saveSettings(){await Promise.all([window.pos.setConfig('apiUrl',api),window.pos.setConfig('deviceId',device),window.pos.setConfig('locationId',location)]);setStatus('Device settings saved locally');}
return <div className="app wf30e-app"><aside className="sidebar"><div className="brand"><div className="brandicon" aria-hidden="true">W</div><div><strong>WALKIFY</strong><small>{POS_DEPLOYMENT_LABEL} POS</small></div></div><div className="sidehead">WORKSPACE</div><button aria-current={tab==='sale'?'page':undefined} className={tab==='sale'?'nav active':'nav'} onClick={()=>setTab('sale')}><ShoppingCart size={19}/> New sale</button><button aria-current={tab==='history'?'page':undefined} className={tab==='history'?'nav active':'nav'} onClick={async()=>{await refreshHistory();setTab('history');}}><Receipt size={19}/> Sales & sync <span className="count">{pending}</span></button><button aria-current={tab==='requests'?'page':undefined} className={tab==='requests'?'nav active':'nav'} onClick={()=>setTab('requests')}><Package size={19}/> Stock requests</button><button aria-current={tab==='settings'?'page':undefined} className={tab==='settings'?'nav active':'nav'} onClick={()=>setTab('settings')}><Settings size={19}/> Shift & setup</button>
<button type="button" className="nav" disabled={busy} onClick={()=>{
 setTab('history');
 window.setTimeout(()=>document.querySelector('.rs-manager-workspace')?.scrollIntoView({block:'start'}),60);
}}>Returns &amp; exchanges</button>{tab==='sale'&&
   <nav className="wf30e-shortcuts"
    aria-label="Sale shortcuts">

    <div className="sidehead">SALE SHORTCUTS</div>

    <button type="button" className="nav"
     disabled={busy}
     onClick={()=>{
      searchRef.current?.scrollIntoView({
       block:'center'
      });
      searchRef.current?.focus();
     }}>
     <Search size={16}/> Scan product
    </button>

    {([
     ['wf30e-discounts','Discounts'],
     ['wf30e-customer','Customer'],
     ['wf30e-cart','Current cart'],
     ['wf30e-payment','Payment']
    ] as const).map(([id,label])=>
     <button key={id}
      type="button"
      className="nav"
      onClick={()=>{
       const target=document.getElementById(id);
       target?.scrollIntoView({block:'start'});
       target?.focus({preventScroll:true});
      }}>
      <span aria-hidden="true">&rarr;</span>
      {label}
     </button>
    )}
   </nav>
  }

  <div className="sidebarbottom"><label className="hint"><input type="checkbox" checked={autoSync} onChange={e=>setAutoSync(e.target.checked)}/> Auto-sync every 30s</label><div className={
   'connection '+(online?'wf30e-online':'wf30e-offline')
  } role="status">{online?<Wifi size={17}/>:<WifiOff size={17}/>} {online?'Network available':'Offline mode'}</div><div className="subtle">
   Walkify POS · v{__WALKIFY_DEPLOYMENT__.version}
  </div></div></aside><main className="main"><header><div><div className="eyebrow">BRANCH OPERATIONS</div><h1>{tab==='sale'?'New sale':tab==='history'?'Sales & synchronization':tab==='requests'?'Stock requests':'Device setup & cashier shift'}</h1><p>{tab==='requests'?'Branch stock requests · Manager review':'Barcode-first checkout · Locally saved transactions'}</p></div><button className="secondary" onClick={()=>void sync(false)} disabled={busy||!token}><RefreshCw size={16}/> Sync now {pending>0?`(${pending})`:''}</button></header>{tab==='requests'&&(!token||!location?<section className="panel"><h2>Sign in and configure your branch</h2><p>Stock requests require a central API session and configured branch.</p><button onClick={()=>setTab('settings')}>Setup & shift</button></section>:<BranchRequestWorkspace key={location+':'+token.slice(-12)} request={request} locationId={location} deviceId={device} shiftId={shift} online={online}/>)}{tab==='sale'&&(
 <section className="panel">
  <div className="wf30e-connectivity">
   <div>
    <span className="wf30e-kicker">Checkout mode</span>
    <h3>Checkout connectivity</h3>
   </div>

   <div className={
    'wf30e-mode '+(
     offlineCheckoutMode?'wf30e-mode-offline':
     online?'wf30e-mode-online':'wf30e-mode-warning'
    )
   }>
    {offlineCheckoutMode
     ?'Offline mode selected'
     :online?'Network available':'Network unavailable'}
   </div>
  </div>

  <label>
   <input
    type="checkbox"
    checked={offlineCheckoutMode}
    disabled={
     busy||
     (!offlineCheckoutMode&&(
      !token||
      offlineState?.status!=='ACTIVE'||
      offlineState.expired
     ))
    }
    onChange={e=>{
     setOfflineCheckoutMode(e.target.checked);

     if(e.target.checked){
      setTender('CASH');
      setSelectedCustomer(null);
      setPromoCode('');
      setPromoQuote(null);
      setClearanceQuote(null);
      setReference('');
     }
    }}
   />
   Authorized offline cash checkout
  </label>

  {offlineCheckoutMode&&(
   <>
    <p>
     Cash only. No promotions, clearance,
     customer loyalty or card payments.
    </p>

    <p>
     Authorization expires: {
      offlineState?.expiresAt
       ?new Date(offlineState.expiresAt).toLocaleString()
       :'Unavailable'
     }
    </p>

    <p>
     Remaining allocated units: {
      offlineState?.allocations.reduce(
       (n,line)=>n+line.remainingQty,0
      )||0
     }
    </p>

    <p>
     Pending offline transactions: {
      offlineState?.pendingCount||0
     }
    </p>
   </>
  )}
 </section>
)}
{tab==='settings'&&(
 <section className="panel">
  <h2>Offline POS authorization</h2>

  <p className="hint">
   Manager-controlled inventory allocation.
   Offline authorization issuance remains disabled
   until final release approval.
  </p>

  <p>
   Status: {offlineState?.status||'No authorization'}
  </p>

  {offlineState&&(
   <>
    <p>Expiry: {
     offlineState.expiresAt
      ?new Date(offlineState.expiresAt).toLocaleString()
      :'Pending'
    }</p>

    <p>Transactions: {offlineState.finalSequence}</p>

    <p>Pending synchronization: {
     offlineState.pendingCount
    }</p>

    <p>Declared cash: {
     money(offlineState.cashTotal)
    }</p>

    <table>
     <thead>
      <tr>
       <th>Variant</th>
       <th>Allocated</th>
       <th>Sold</th>
       <th>Remaining</th>
       <th>Price</th>
      </tr>
     </thead>
     <tbody>
      {offlineState.allocations.map(line=>(
       <tr key={line.variantId}>
        <td>{
         items.find(x=>x.id===line.variantId)?.sku||
         line.variantId
        }</td>
        <td>{line.allocatedQty}</td>
        <td>{line.locallyConsumedQty}</td>
        <td>{line.remainingQty}</td>
        <td>{money(Number(line.authorizedPrice))}</td>
       </tr>
      ))}
     </tbody>
    </table>
   </>
  )}

  <label>Manager email
   <input
    value={offlineManagerEmail}
    onChange={e=>setOfflineManagerEmail(e.target.value)}
   />
  </label>

  <label>Manager password
   <input
    type="password"
    autoComplete="off"
    value={offlineManagerPassword}
    onChange={e=>setOfflineManagerPassword(e.target.value)}
   />
  </label>

  <label>Requested allocations: SKU and quantity per line
   <textarea
    value={offlineAllocationText}
    onChange={e=>setOfflineAllocationText(e.target.value)}
    placeholder="SKU-001 2"
   />
  </label>

  <button
   disabled={
    busy||!online||!token||!shift||
    (!!offlineState&&offlineState.status!=='REQUESTED')
   }
   onClick={()=>void issueOfflineAuthority()}
  >
   Request offline authorization
  </button>

  <button
   disabled={busy||!online||!token||!offlineState}
   onClick={()=>void recoverOfflineAuthority()}
  >
   Recover central authorization
  </button>

  <button
   disabled={busy||offlineState?.status!=='ACTIVE'}
   onClick={()=>void sealOfflineAuthority()}
  >
   Seal offline journal
  </button>

  <label>Reconciliation note
   <input
    value={offlineNote}
    onChange={e=>setOfflineNote(e.target.value)}
   />
  </label>

  <button
   disabled={
    busy||!online||
    offlineState?.status!=='SEALED'||
    offlineState.pendingCount!==0
   }
   onClick={()=>void reconcileOfflineAuthority()}
  >
   Manager reconciliation
  </button>
 </section>
)}{financialSyncMessage&&(
 <div className="notice" role="status">
  {financialSyncMessage}
  <button onClick={()=>setFinancialSyncMessage('')}>Dismiss</button>
 </div>
)}{status&&<div className="notice" role="status">{status}<button
   type="button" aria-label="Dismiss notification"
   onClick={()=>setStatus('')}>×</button></div>}
{tab==='settings'&&<div className="settingsgrid"><section className="panel"><h2>1. API login</h2><p className="hint">{POS_DEPLOYMENT_LABEL} · v{__WALKIFY_DEPLOYMENT__.version} · {__WALKIFY_DEPLOYMENT__.datasetId}</p><label>Backend API URL<input value={api} readOnly title="API endpoint is locked to this installer deployment"/></label><label>Email<input value={email} onChange={e=>setEmail(e.target.value)}/></label><label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)}/></label><button onClick={login} disabled={busy||!email||!password}>Sign in to central API</button><div className="hint">{token?'Authenticated for this session':'Not signed in'}. Login again after restarting.</div></section><section className="panel"><h2>2. Register branch device</h2><button className="secondary" onClick={()=>void loadBranches()} disabled={!token||busy}>Load available branches</button><label>Assigned branch<select value={location} disabled={!!device||!!shift} onChange={e=>setLocation(e.target.value)}><option value="">Select a branch</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}{location&&!branches.some(b=>b.id===location)&&<option value={location}>Previously configured branch ({location})</option>}</select></label><label>Device registration code<input value={deviceCode} disabled={!!device} onChange={e=>setDeviceCode(e.target.value.toUpperCase())} placeholder="BRANCH1-POS01"/></label><button onClick={()=>void registerDevice()} disabled={!token||!location||!!device||busy}>Register this terminal</button><label>Registered POS device UUID<input value={device} readOnly/></label><button className="secondary" onClick={()=>void saveSettings()} disabled={!device||!location||!!shift}>Save connection settings</button><div className="hint">Register once per physical terminal. The registered device is bound to its branch; changing branch requires administrator-assisted reprovisioning. Do not delete local sales data.</div></section><section className="panel"><h2>3. Cashier shift</h2>
{day&&!day.failed&&<div className="hint">
 <strong>{day.branch} · My closed shifts · {day.day} (Karachi)</strong>
 <p>{day.shifts} closed · {day.accepted} accepted sales · {day.differences} shifts with differences</p>
 <p>Cash {money(Number(day.cash))} · Card {money(Number(day.card))} · Other {money(Number(day.other))} · Exchange credit {money(Number(day.credit))}</p>
 Closing snapshots only. Open shifts and later syncs are excluded.
</div>}
{day?.failed&&<p>Closed shift summary unavailable.</p>}
{(lastClosed||day?.latestShiftId)&&<button className="secondary" onClick={()=>{setTab('history');window.setTimeout(()=>document.getElementById('closed-shift-actions')?.scrollIntoView({block:'start'}),60);}}>Review last close and handover</button>}
<label>Opening cash (PKR)<input type="number" min="0" value={opening} onChange={e=>setOpening(e.target.value)}/></label><label>Current shift UUID<input value={shift} readOnly/></label><button onClick={openShift} disabled={busy||!token||!device||!!shift}>Open or resume shift</button><div className="hint">Sync pending sales and review conflicts before closing.</div><button className="secondary" onClick={refreshHistory}>Refresh reconciliation</button><button className="secondary" onClick={()=>void loadShiftSummary()} disabled={!shift||!token||busy}>Fetch central shift summary</button>{centralSummary&&(
 <div className="panel">
  <h3>Central cash reconciliation</h3>
  <p className="hint">
   Last refreshed: {serverSummaryFetchedAt}
  </p>
  <p>Shift status: {centralSummary.status}</p>
  <p>Accepted sales: {centralSummary.acceptedSales}</p>
  <p>
   Opening cash:
   {' '}{money(Number(centralSummary.openingCash))}
  </p>
  <p>
   Accepted cash sales:
   {' '}{money(Number(centralSummary.cashSales))}
  </p>
  <p>
   Approved drawer adjustment:
   {' '}{money(Number(centralSummary.drawerAdjustment))}
  </p>
  <p>
   <strong>
    Expected cash:
    {' '}{money(Number(centralSummary.expectedCash))}
   </strong>
  </p>
  <p>
   Card sales:
   {' '}{money(Number(centralSummary.cardSales))}
  </p>
  <p className="hint">
   Approved cash refunds and other cash movements
   are included in drawer adjustments.
   Refresh after any refund or drawer activity.
  </p>
 </div>
)}<div className="hint">Local shift transactions: {shiftSales.length} · Accepted: {accepted.length} · Pending: {queued.length} · Stock conflicts: {conflicted.length}</div>{conflicted.length>0&&<label className="hint"><input type="checkbox" checked={reviewAcknowledged} onChange={e=>setReviewAcknowledged(e.target.checked)}/> I reviewed {conflicted.length} stock-conflicted sale(s). These are NOT accepted sales and require manager follow-up.</label>}<div className="hint">Accepted cash sales: {money(shiftCash)} · Card sales: {money(shiftCard)} · Unresolved: {unsettled.length}</div><div className="hint">Local estimate only (excludes drawer movements): {money(localCashEstimate)}</div><label><input type="checkbox" checked={countedMode} disabled={busy} onChange={e=>setCountedMode(e.target.checked)}/> Count cash and submit with closing</label>
{countedMode?<div>
 <p>Enter quantities. Blank fields count as zero. Enter one zero for an empty drawer.</p>
 <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(95px,1fr))',gap:8}}>
 {units.map(d=><label key={d}>PKR {d}
  <input type="number" min="0" max="1000000" step="1" placeholder="0" disabled={busy}
   value={bills[d]??''} onChange={e=>{const value=e.target.value;setBills(prev=>({...prev,[d]:value}));}}/>
 </label>)}
 </div>
 <strong>Counted cash {countsValid?money(physical):'Check quantities'}</strong>
 <label>Closing note (required for differences)<input value={closeNote} maxLength={1000} disabled={busy} onChange={e=>setCloseNote(e.target.value)}/></label>
</div>:<label>Counted closing cash (PKR)<input type="number" min="0" step="0.01" value={closingCash} onChange={e=>setClosingCash(e.target.value)}/></label>}<div className="hint">
 {centralVariance===null
  ? 'Central variance unavailable. Fetch central shift summary.'
  : 'Variance against last central snapshot: '+
    money(centralVariance)}
</div><div className="hint" role="status">
 Clearance transactions requiring reconciliation:
 <strong> {unresolvedClearanceCount}</strong>
</div>
<button
 className="secondary"
 disabled={busy}
 onClick={()=>void refreshClearanceAttempts()}
>
 Refresh clearance reconciliation status
</button>
<button onClick={closeShift} disabled={busy||!token||!shift||!!offlineState||queued.length>0||(conflicted.length>0&&!reviewAcknowledged)}>{countedMode?'Close and submit cash':'Close shift only'}</button>
{shift&&<button className="secondary" disabled={busy||!token} onClick={()=>void recoverClose()}>Check interrupted close</button>}</section><section className="panel"><h2>4. Offline product catalog</h2><p>Download the active product variants while connected. Barcodes and prices will remain available offline.</p><div className="bigstat">{items.length}</div><div className="hint">Cached product variants</div><button onClick={()=>void cacheCatalog()} disabled={busy||!token}><Package size={16}/> Refresh product catalog</button></section></div>}
{tab==='sale'&&<div className="salegrid"><section className="panel" style={{gridColumn:'1 / -1'}}>
<div className="wf30e-heading"
   id="wf30e-discounts" tabIndex={-1}>
   <span className="wf30e-kicker">Price and stock checks</span>
   <h2>Checkout preflight</h2>
   <p className="hint">Online advisory check</p>
  </div>
<button className="secondary" disabled={busy||!token||!cart.length} onClick={()=>void checkCheckout()}>Check HQ prices and branch stock</button>
<p className="hint">This check does not authorize discounts or reserve stock. Offline sales still require reconciliation.</p>
<section
 className="rs-discount-workspace"
 aria-label="Manual and clearance discounts"
>
 <div className="rs-discount-heading">
  <div>
   <h2>Checkout discounts</h2>
   <p className="hint">
    Branch clearance campaigns and manual customer discounts.
   </p>
  </div>
  <span className="rs-discount-limit">
   Cashier limit: 20%
  </span>
 </div>

 <div className="rs-discount-inputs">

  <label>
   Discount type
   <select
    value={manualDiscountKind}
    disabled={busy||clearanceBusy||!online}
    onChange={e=>{
     setManualDiscountKind(
      e.target.value as 'PERCENT'|'FIXED'
     );
    }}
   >
    <option value="PERCENT">Percentage (%)</option>
    <option value="FIXED">Fixed amount (PKR)</option>
   </select>
  </label>

  <label>
   Discount value
   <input
    type="number"
    min="0.01"
    max={manualDiscountKind==='PERCENT'?100:undefined}
    step="0.01"
    value={manualDiscountValue}
    disabled={busy||clearanceBusy||!online}
    placeholder={
     manualDiscountKind==='PERCENT'
      ?'e.g. 10'
      :'e.g. 500'
    }
    onChange={e=>setManualDiscountValue(e.target.value)}
   />
  </label>

  <label className="rs-discount-reason">
   Discount reason
   <input
    value={manualDiscountReason}
    maxLength={500}
    disabled={busy||clearanceBusy||!online}
    placeholder="Reason for customer discount"
    onChange={e=>setManualDiscountReason(e.target.value)}
   />
  </label>

 </div>

 <div className="rs-discount-actions">

  <button
   className="secondary"
   disabled={
    busy||
    clearanceBusy||
    !online||
    !token||
    !shift||
    !cart.length||
    !manualDiscountValid
   }
   onClick={()=>void quoteClearance()}
  >
   {clearanceBusy?'Calculating...':'Calculate discount'}
  </button>

  <button
   className="secondary"
   disabled={busy||clearanceBusy}
   onClick={clearManualDiscount}
  >
   Remove manual discount
  </button>

 </div>

 {manualDiscountEntered&&!manualDiscountValid&&(
  <p className="rs-discount-warning">
   Enter a positive discount and a reason of at least
   three characters.
  </p>
 )}

 {currentClearanceQuote&&(
  <div className="rs-discount-summary">

   <div>
    <span>Original subtotal</span>
    <strong>{money(total)}</strong>
   </div>

   <div>
    <span>Clearance discount</span>
    <strong>- {money(quotedClearanceDiscount)}</strong>
   </div>

   <div>
    <span>Manual discount</span>
    <strong>- {money(quotedManualDiscount)}</strong>
   </div>

   <div>
    <span>Total discount</span>
    <strong>{money(quotedDiscountTotal)}</strong>
   </div>

   <div className="rs-discount-grand">
    <span>Quoted final payable</span>
    <strong>{money(quotedFinalPayable)}</strong>
   </div>

  </div>
 )}

 {manualDiscountEntered&&combinedDiscountQuote&&(
  <div className={
   discountManagerRequired
    ?'rs-discount-warning'
    :'rs-discount-success'
  }>
   {discountManagerRequired
    ?'Independent manager approval required.'
    :'Within the cashier discount authorization limit.'}
  </div>
 )}

 {manualDiscountEntered&&
  discountManagerRequired&&
  manualCheckoutEnabled&&(
   <div className="rs-discount-inputs">
    <label>
     Manager email
     <input
      type="email"
      autoComplete="off"
      value={discountManagerEmail}
      disabled={busy||!online}
      onChange={e=>setDiscountManagerEmail(e.target.value)}
     />
    </label>
    <label>
     Manager password
     <input
      type="password"
      autoComplete="off"
      value={discountManagerPassword}
      disabled={busy||!online}
      onChange={e=>setDiscountManagerPassword(e.target.value)}
     />
    </label>
   </div>
 )}

 {manualDiscountEntered&&!manualCheckoutEnabled&&(
  <p className="hint">
   Quotation only. Manual discount payment is disabled
   in this desktop build.
  </p>
 )}

 {!online&&(
  <p className="rs-discount-warning">
   Discounts require an active online connection.
  </p>
 )}

</section>

<section aria-label="Clearance checkout control">
<h3>Clearance checkout</h3>
<p className="hint">
Online-only transaction. The original clearance attempt
is saved locally before submission.
</p>
<button
 className="secondary"
 disabled={
  !clearanceCheckoutEnabled||
  (manualDiscountEntered&&(!manualCheckoutEnabled||!manualDiscountValid))||
  busy||
  clearanceBusy||
  !online||
  !token||
  !shift||
  !currentClearanceQuote||
  !currentClearanceQuote.stockReady||
  Number(currentClearanceQuote.combinedDiscount?.totalDiscount??currentClearanceQuote.discount)<=0||
  Date.now()>=Date.parse(currentClearanceQuote.expiresAt)
 }
 onClick={()=>void completeClearanceCheckout()}
>
 {clearanceCheckoutEnabled
  ?'Complete discounted checkout'
  :'Clearance checkout disabled'}
</button>
<p className="hint">
Never retry an uncertain transaction automatically.
Use Sales &amp; sync to recover its original transaction ID.
</p>
</section>
<section aria-label="Clearance quotation">
<h2>Clearance campaign quote (online preview)</h2>
<p className="hint">
Clearance discounts are calculated by the central server.
This preview does not charge a customer, reserve stock,
or change the normal checkout total.
</p>
<button
 className="secondary"
 disabled={busy||clearanceBusy||!token||!online||!location||!cart.length}
 onClick={()=>void quoteClearance()}
>
 {clearanceBusy?'Calculating clearance...':'Get HQ clearance quote'}
</button>
{currentClearanceQuote&&(
 <div style={{marginTop:12}}>
  <p className="hint">
   Quote expires: {new Date(currentClearanceQuote.expiresAt).toLocaleString()}
  </p>
  <table>
   <thead>
    <tr>
     <th>Product</th>
     <th>Qty</th>
     <th>Original</th>
     <th>Discount</th>
     <th>Net</th>
     <th>Campaign</th>
    </tr>
   </thead>
   <tbody>
    {currentClearanceQuote.lines.map((line:any)=>(
     <tr key={line.variantId}>
      <td>{line.sku}</td>
      <td>{line.quantity}</td>
      <td>{money(Number(line.gross))}</td>
      <td>{money(Number(line.discount))}</td>
      <td>{money(Number(line.net))}</td>
      <td>{line.campaign?.code??'Standard price'}</td>
     </tr>
    ))}
   </tbody>
  </table>
  <p>
   <strong>Subtotal: {money(Number(currentClearanceQuote.subtotal))}</strong>
   {' | '}
   Discount: {money(Number(currentClearanceQuote.discount))}
   {' | '}
   <strong>Preview net: {money(Number(currentClearanceQuote.total))}</strong>
  </p>
  <p className="hint">
   Stock: {currentClearanceQuote.stockReady?'Available at quote time':'Insufficient'}
   {' | '}
   Clearance quote is subject to checkout availability and server authorization.
   Final discounts and stock must be recalculated by the server.
  </p>
 </div>
)}
</section>
<h2>Promotion quote (preview only)</h2>
<div style={{display:'flex',gap:8,flexWrap:'wrap'}}><input placeholder="Promotion code" value={promoCode} onChange={e=>{setPromoCode(e.target.value.toUpperCase());setPromoQuote(null)}}/><button className="secondary" disabled={busy||!token||!cart.length} onClick={()=>void quotePromotion()}>Get HQ promotion quote</button></div>
{promoQuote&&<p className="hint">Catalog subtotal: {money(Number(promoQuote.subtotal))} · Preview discount: {money(Number(promoQuote.discount))} · Preview total: {money(Number(promoQuote.total))} · {promoQuote.promotion.reason}. This is NOT the amount charged; checkout still uses the normal total.</p>}
<div className="wf30e-heading"
   id="wf30e-customer" tabIndex={-1}>
   <span className="wf30e-kicker">Customer details</span>
   <h2>Customer (optional)</h2>
  </div>
{selectedCustomer?<div><strong>{selectedCustomer.name}</strong> — {selectedCustomer.phone} <button className="secondary" onClick={()=>setSelectedCustomer(null)}>Remove customer</button></div>:<div>
<div style={{display:'flex',gap:8,flexWrap:'wrap'}}><input placeholder="Search customer by phone (online)" value={customerQuery} onChange={e=>setCustomerQuery(e.target.value)}/><button className="secondary" disabled={!token||busy||customerQuery.trim().length<5} onClick={()=>void findCustomers()}>Search</button></div>
{customerMatches.map(c=><div key={c.id} style={{marginTop:6}}><button className="secondary" onClick={()=>{setSelectedCustomer(c);setCustomerMatches([])}}>{c.name} — {c.phone}</button></div>)}
</div>}
<p className="hint">Customer search needs an internet connection. Once selected, the customer ID is saved with the offline sale and synchronized later. No loyalty points or discounts are applied yet.</p>
</section><section className="panel searchpanel"><div className="wf30e-searchhead">
   <div className="wf30e-heading">
    <span className="wf30e-kicker">Product catalog</span>
    <h2>Scan or find products</h2>
   </div>
   {query.trim()&&
    <span className="wf30e-count">
     {results.length} displayed
    </span>}
  </div><div className="search"><Search size={21}/><input autoFocus
   aria-label="Scan barcode or search products"
   placeholder="Barcode, product, SKU or size" ref={searchRef}
disabled={busy}
value={query}
onChange={e=>setQuery(e.target.value)}
onKeyDown={e=>{
 if(e.key==='Enter'){
  e.preventDefault();
  scanProduct();
 }
}}/></div><div className="hint">Barcode scanners that act as keyboards work in this field. Press Enter for an exact single match.</div>{query.trim()&&results.length>0&&(
 <div className="rs-live-stock-status">
  {liveStockStatus==='LOADING'
   ?'Checking current branch stock...'
   :liveStockStatus==='READY'
    ?'Branch stock snapshot - refreshed every 15 seconds'
    :'Live branch stock unavailable'}
 </div>
)}
<div className="results">{query&&results.length===0&&<div className="empty">No matching cached products</div>}{results.map(v=>{

 const snapshot=liveStock[v.id];

 const inCart=cart.find(
  line=>line.item.id===v.id
 )?.qty||0;

 const inactive=Boolean(
  snapshot?.issues.includes(
   'UNKNOWN_OR_INACTIVE_VARIANT'
  )
 );

 const priceChanged=Boolean(
  snapshot?.issues.includes('PRICE_CHANGED')
 );

 const remaining=snapshot
  ?Math.max(0,snapshot.available-inCart)
  :null;

 const blocked=Boolean(
  !offlineCheckoutMode&&
  snapshot&&(
   inactive||
   priceChanged||
   remaining===0
  )
 );

 return <button
  className="product"
  key={v.id}
  disabled={busy||blocked}
  onClick={()=>add(v)}
 >
  <div className="shoe">
   <Package size={22}/>
  </div>

  <div className="productinfo">

   <strong>{v.title}</strong>

   <small>
    {v.sku} / Size {v.size} / {v.color}
   </small>

   <small>Barcode: {v.barcode}</small>

   <small className={
    'rs-stock-label '+
    (
     inactive||priceChanged||remaining===0
      ?'rs-stock-unavailable'
      :remaining===null
       ?'rs-stock-unknown'
       :remaining<=3
        ?'rs-stock-low'
        :'rs-stock-available'
    )
   }>

    {offlineCheckoutMode
     ?'Offline authorization limits apply'
     :inactive
      ?'Product inactive'
      :priceChanged
       ?'Catalog price changed - refresh catalog'
       :remaining===null
        ?'Stock not verified'
        :remaining===0
         ?'No additional stock available'
         :`${remaining} additional pair(s) available`}

   </small>

   {snapshot&&!offlineCheckoutMode&&
    <small>
     Branch sellable: {snapshot.available}
     {' | In cart: '}{inCart}
     {' | Checked: '}{snapshot.checkedAt}
    </small>
   }

  </div>

  <strong>{money(v.price)}</strong>

  <Plus size={18}/>

 </button>;
})}{!query&&<div className="empty"><Search size={34}/><h3>Ready to scan</h3><p>Search a product or scan a barcode to add it to the sale.</p></div>}</div></section><section className="panel cartpanel"><div className="carthead"
    id="wf30e-cart" tabIndex={-1}>
    <div className="wf30e-heading">
     <span className="wf30e-kicker">Checkout</span>
     <h2>Current sale</h2>
    </div><span>{cart.reduce((s,l)=>s+l.qty,0)} pairs</span></div><div className="cartitems">{cart.length===0?<div className="empty wf30e-empty-cart">
   <ShoppingCart size={32} aria-hidden="true"/>
   <strong>Your cart is empty</strong>
   <span>Scan a barcode or select a product to begin.</span>
  </div>:cart.map(l=><div className="cartline" key={l.item.id}><div className="productinfo"><strong>{l.item.title}</strong><small>{l.item.sku} · {l.item.size} · {l.item.color}</small><small>{money(l.item.price)} each</small></div><div className="qty"><button type="button"
   aria-label={'Decrease quantity for '+l.item.sku}
   onClick={()=>change(l.item.id,-1)}><Minus size={14}/></button>{l.qty}<button type="button"
   aria-label={'Increase quantity for '+l.item.sku}
   onClick={()=>change(l.item.id,1)}><Plus size={14}/></button></div><strong>{money(l.item.price*l.qty)}</strong><button type="button" className="iconbutton"
   aria-label={'Remove '+l.item.sku+' from cart'}
   disabled={busy}
   onClick={()=>removeLine(l.item.id)}><Trash2 size={16}/></button></div>)}</div><div className="summary"><button className="secondary" disabled={busy||!cart.length} onClick={clearCart}>Clear cart</button><div><span>Subtotal</span><strong>{money(total)}</strong></div><div className="wf30e-standard-note">
   <span>Standard checkout</span>
   <span>Discount quotes are separate</span>
  </div><div className="grand">
   <span>Standard total</span>
   <strong>{money(total)}</strong>
  </div><div className="wf30e-payment-heading"
   id="wf30e-payment" tabIndex={-1}>
   <span className="wf30e-kicker">Payment method</span>
  </div>

  <div className="tenders"
   role="group" aria-label="Payment method"><button type="button" aria-pressed={tender==='CASH'} className={tender==='CASH'?'selected':''} onClick={()=>{setTender('CASH');setReference('');}}>Cash</button><button type="button" aria-pressed={tender==='CARD'} className={tender==='CARD'?'selected':''} onClick={()=>setTender('CARD')}>Card</button><button type="button" aria-pressed={tender==='SPLIT'} className={tender==='SPLIT'?'selected':''} onClick={()=>setTender('SPLIT')}>Split</button></div>{tender==='CASH'&&(
 <div style={{
  padding:12,
  margin:'12px 0',
  border:'1px solid #ddd',
  borderRadius:8
 }}>
  <label>
   Cash received (PKR)
   <input
    type="number"
    min="0"
    step="0.01"
    value={cashReceived}
    disabled={busy}
    onChange={e=>setCashReceived(e.target.value)}
    placeholder="Amount received"
   />
  </label>

  <div style={{
   display:'flex',
   flexWrap:'wrap',
   gap:6,
   margin:'10px 0'
  }}>
   {Array.from(new Set([100,500,1000,5000].map(step=>Math.ceil(total/step)*step)))
    .filter(amount=>amount>total).map(amount=>(
    <button
     type="button"
     key={amount}
     className="secondary"
     disabled={busy}
     onClick={()=>setCashReceived(String(amount))}
    >
     {amount.toLocaleString()}
    </button>
   ))}

   <button
    type="button"
    className="secondary"
    disabled={busy}
    onClick={()=>setCashReceived(total.toFixed(2))}
   >
    Exact cash
   </button>
  </div>

  <div>
   {Number(cashReceived)>=total
    ?<strong style={{color:'#15803d'}}>
      Change: {money(
       Math.round((Number(cashReceived)-total)*100)/100
      )}
     </strong>
    :<strong style={{color:'#b91c1c'}}>
      Remaining: {money(
       Math.max(0,total-(Number(cashReceived)||0))
      )}
     </strong>
   }
  </div>
 </div>
)}
{tender==='SPLIT'&&<label>Cash portion (PKR)<input type="number" min="0" max={total} step="0.01" value={cashAmount} onChange={e=>setCashAmount(e.target.value)}/><span className="hint">Card portion: {money(Math.max(0,total-(Number(cashAmount)||0)))}</span></label>}{(tender==='CARD'||tender==='SPLIT')&&<label>Card reference<input value={reference} onChange={e=>setReference(e.target.value)} placeholder="Approved terminal reference"/></label>}<button className="checkout" onClick={complete} disabled={busy||!cart.length||!shift}>Complete sale · Save locally</button><p className="hint">Offline sales are provisional until HQ accepts them. A stock conflict requires manager reconciliation; a card reference is not proof of payment authorization.</p></div></section></div>}
{tab==='history'&&<section className="panel"><h2>Discounted checkout recovery</h2><button className="secondary" onClick={()=>void refreshDiscountAttempts()}>Refresh attempts</button><div className="tablewrap"><table><thead><tr><th>Attempt</th><th>Status</th><th>Recorded</th><th>Action</th></tr></thead><tbody>{discountAttempts.map(a=><tr key={a.id}><td>{a.id.slice(0,8)}</td><td>{a.status}</td><td>{new Date(a.created_at).toLocaleString()}</td><td>{a.status==='ACCEPTED'?<button className="secondary" onClick={async()=>{try{const r=await window.pos.printDiscounted(a.id);if(!r.success)setStatus('Print failed: '+r.reason)}catch(e){setStatus(String(e))}}}>Print discounted receipt</button>:<button className="secondary" disabled={busy||!token} onClick={()=>void reconcileDiscountAttempt(a)}>Check server status</button>}</td></tr>)}</tbody></table></div></section>}
{tab==='history'&&
<section className="panel">
<h2>Clearance checkout recovery</h2>
<p className="hint">
These records are separate from ordinary offline sales.
UNKNOWN and PREPARED attempts must be reconciled.
</p>
<button
 className="secondary"
 onClick={()=>void refreshClearanceAttempts()}
 disabled={busy}
>
 Refresh clearance attempts
</button>
<div className="tablewrap">
<table>
<thead>
<tr>
<th>Transaction</th>
<th>Status</th>
<th>Created</th>
<th>Action</th>
</tr>
</thead>
<tbody>
{clearanceAttempts.map(a=>(
<tr key={a.id}>
<td>{a.id.slice(0,8)}</td>
<td>{a.status}</td>
<td>{new Date(a.created_at).toLocaleString()}</td>
<td>
{a.status==='ACCEPTED'
 ?<button
   className="secondary"
   onClick={async()=>{
    try{
     const result=await window.pos.printClearance(a.id);
     if(!result.success)setStatus('Receipt: '+result.reason);
    }catch(e){setStatus(String(e));}
   }}
  >
   Print clearance receipt
  </button>
 :<button
   className="secondary"
   disabled={busy||!token}
   onClick={()=>void reconcileClearanceAttempt(a)}
  >
   Check server status
  </button>}
</td>
</tr>
))}
</tbody>
</table>
</div>
</section>}
{/* D24_FINAL_CASH_INTERFACE */}
{tab==='history'&&token&&(
 <div id="closed-shift-actions"><CashOperations
  key={token+location+device+lastClosed}
  initialShift={lastClosed||day?.latestShiftId}
  request={request}
 /></div>
)}
{tab==='history'&&<ManagerReturnWorkspace request={request} api={api} location={location} token={token} shiftId={shift} deviceId={device}/>}{tab==='history'&&<section className="panel"><div className="carthead"><h2>Local sales history</h2><span>{pending} waiting for sync</span></div><div style={{display:'flex',gap:12,flexWrap:'wrap',marginBottom:12}}>
  <div className="hint">
    Total recorded: <strong>{history.length}</strong>
  </div>
  <div className="hint">
    Pending: <strong>{history.filter(s=>s.status==='PENDING').length}</strong>
  </div>
  <div className="hint">
    Stock conflicts: <strong>{history.filter(s=>s.status==='STOCK_CONFLICT').length}</strong>
  </div>
  <div className="hint">
    Accepted: <strong>{history.filter(s=>s.status==='ACCEPTED').length}</strong>
  </div>
</div>
<label>
  Filter transactions
  <select value={historyFilter} onChange={e=>setHistoryFilter(e.target.value as typeof historyFilter)}>
    <option value="ALL">All transactions</option>
    <option value="PENDING">Pending synchronization</option>
    <option value="STOCK_CONFLICT">Stock conflicts</option>
    <option value="ACCEPTED">Accepted by HQ</option>
  </select>
</label>
{history.some(s=>s.status==='STOCK_CONFLICT')&&
  <p className="hint" role="status">
    Stock-conflicted sales require manager review.
    Do not treat these transactions as accepted sales
    or collect customer payment again without reconciliation.
  </p>
}
<div className="tablewrap"><table><thead><tr><th>Local sale</th><th>Created</th><th>Total</th><th>Status</th><th>Details</th><th>Receipt</th></tr></thead><tbody>{history.filter(s=>historyFilter==='ALL'||s.status===historyFilter).map(s=><tr key={s.id}><td>{s.id.slice(0,8)}…</td><td>{new Date(s.created_at).toLocaleString()}</td><td>{money(JSON.parse(s.payload).tenders.reduce((n:number,t:any)=>n+t.amount,0))}</td><td><span className={'status '+s.status.toLowerCase()}>{s.status}</span></td><td>{s.error||'—'}</td><td><button className="secondary" onClick={async()=>{try{const result=await window.pos.printReceipt(s.id);if(!result.success)setStatus('Print cancelled or failed: '+(result.reason||''));}catch(e){setStatus(String(e));}}}>{s.status==="PENDING"?"Print provisional if authorized":"Print"}</button></td></tr>)}</tbody></table>{!history.filter(s=>historyFilter==='ALL'||s.status===historyFilter).length&&<div className="empty">No transactions match this filter</div>}</div></section>}
</main></div>}
createRoot(document.getElementById('root')!).render(<App/>);
