import CashOperations from './cash-operations';
import ReturnsPanel from './returns-panel';
import {synchronizeFinancialJournal} from './financial-journal-sync';
import React,{useEffect,useMemo,useRef,useState} from 'react';import{createRoot}from'react-dom/client';import{ShoppingCart,Search,RefreshCw,Wifi,WifiOff,Package,Receipt,Settings,LogOut,Plus,Minus,Trash2}from'lucide-react';import type{Variant,SalePayload,OfflineAuthorityState}from'./global';import './style.css';
import { recoverPendingSale } from './sale-recovery';
type Line={item:Variant;qty:number};const money=(n:number)=>'Rs. '+n.toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
const DEFAULT_API_URL =
  import.meta.env.VITE_POS_QA_MODE === 'true'
    ? 'http://127.0.0.1:3002/api/v1'
    : 'https://royal-step-api-production.up.railway.app/api/v1';
function App(){const[api,setApi]=useState(DEFAULT_API_URL);const[email,setEmail]=useState('');const[password,setPassword]=useState('');const[token,setToken]=useState('');const[device,setDevice]=useState('');const[deviceCode,setDeviceCode]=useState('POS-01');const[branches,setBranches]=useState<{id:string;name:string;type:string;active:boolean}[]>([]);const[location,setLocation]=useState('');const[shift,setShift]=useState('');const[opening,setOpening]=useState('0');const[items,setItems]=useState<Variant[]>([]);const[cart,setCart]=useState<Line[]>([]);const[query,setQuery]=useState('');const[tender,setTender]=useState<'CASH'|'CARD'|'SPLIT'>('CASH');const[cashAmount,setCashAmount]=useState('0');
// R10_3D22_CASH_TENDER
const[cashReceived,setCashReceived]=useState('');const[closingCash,setClosingCash]=useState('0');const[reference,setReference]=useState('');const[status,setStatus]=useState('');const[busy,setBusy]=useState(false);const[online,setOnline]=useState(navigator.onLine);const[tab,setTab]=useState<'sale'|'history'|'settings'>('sale');const[history,setHistory]=useState<any[]>([]);const[historyFilter,setHistoryFilter]=useState<'ALL'|'PENDING'|'STOCK_CONFLICT'|'ACCEPTED'>('ALL');const[pending,setPending]=useState(0);const syncingRef=useRef(false);const checkoutLockRef=useRef(false);const authBlockedRef=useRef(false);const[autoSync,setAutoSync]=useState(true);const[serverShiftSummary,setServerShiftSummary]=useState<any>(null);const[serverSummaryFetchedAt,setServerSummaryFetchedAt]=useState("");const[reviewAcknowledged,setReviewAcknowledged]=useState(false);const[customerQuery,setCustomerQuery]=useState('');const[customerMatches,setCustomerMatches]=useState<{id:string;name:string;phone:string}[]>([]);const[selectedCustomer,setSelectedCustomer]=useState<{id:string;name:string;phone:string}|null>(null);const[promoCode,setPromoCode]=useState('');const[promoQuote,setPromoQuote]=useState<any>(null);const[discountAttempts,setDiscountAttempts]=useState<any[]>([]);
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
authBlockedRef.current=false;setStatus('Logged in. Set branch and device, then open shift.');}catch(e){setStatus(String(e));}finally{setBusy(false);}}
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

 setShift(active.shiftId);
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

   setStatus('Shift opened successfully');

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

async function cacheCatalog(){setBusy(true);try{const products=await request('/catalog/products');const variants:Variant[]=products.flatMap((p:any)=>(p.variants||[]).filter((v:any)=>v.active).map((v:any)=>({id:v.id,barcode:v.barcode,sku:v.sku,title:p.title,size:v.size,color:v.color,price:Number(v.price)})));await window.pos.replaceCatalog(variants);setItems(variants);setStatus(`Cached ${variants.length} variants for offline lookup`);}catch(e){setStatus(String(e));}finally{setBusy(false);}}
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

function scanProduct(){
 if(busy||checkoutLockRef.current)return;

 const q=normalizeSearch(query);

 if(!q)return;

 const exactBarcode=items.filter(
  item=>normalizeSearch(item.barcode)===q
 );

 if(exactBarcode.length===1){
  add(exactBarcode[0]);
  return;
 }

 if(exactBarcode.length>1){
  setStatus('Duplicate barcode: select the correct variant manually.');
  return;
 }

 const exactSku=items.filter(
  item=>normalizeSearch(item.sku)===q
 );

 if(exactSku.length===1){
  add(exactSku[0]);
  return;
 }

 if(exactSku.length>1){
  setStatus('Multiple SKU matches: select the correct variant.');
  return;
 }

 if(results.length===1){
  add(results[0]);
  return;
 }

 setStatus(results.length
  ?'Multiple matches. Select the correct product.'
  :'No matching product. Refresh the catalog if necessary.');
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
const clearanceCartSignature=JSON.stringify({
 location,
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
  const signature=JSON.stringify({
   location,
   lines:cart.map(l=>({
    variantId:l.item.id,
    quantity:l.qty,
    unitPrice:l.item.price
   })).sort((a,b)=>a.variantId.localeCompare(b.variantId))
  });

  const result=await request(
   '/pos/checkout/clearance-quote',
   'POST',
   {
    locationId:location,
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

 const due=Math.round(Number(quote.total)*100);
 const discount=Math.round(Number(quote.discount)*100);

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
  'CLEARANCE CHECKOUT: This records a real sale and reduces '+
  'branch stock. Confirm payment has already been authorized '+
  'for the discounted amount. Continue?'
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

  // Persist before any network submission.
  const attempt=await window.pos.prepareClearance(snapshot);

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
async function completeDiscountedSandbox(){
 if(import.meta.env.VITE_ENABLE_DISCOUNT_SANDBOX!=='true'){setStatus('Discount sandbox disabled. Set VITE_ENABLE_DISCOUNT_SANDBOX=true in a test environment and rebuild.');return;}
 if(!token||!online||!device||!shift||!location||!cart.length||!promoCode.trim()){
  setStatus('Discounted checkout requires online login, open shift, cart and promotion code');return;
 }
 if(!promoQuote?.promotion?.eligible){setStatus('Get an eligible HQ promotion quote first');return;}
 // Sandbox-only by explicit cashier confirmation. No physical tender capture occurs in this UI.
 if(!window.confirm('SANDBOX TEST ONLY: This will post an ACCEPTED sale and deduct REAL database stock. Do not use for customer payments. Continue?'))return;
 const totalCents=Math.round(Number(promoQuote.total)*100);
 if(!Number.isInteger(totalCents)||totalCents<0){setStatus('Invalid quoted total');return;}
 const cashCents=tender==='CASH'?totalCents:tender==='CARD'?0:Math.round(Number(cashAmount)*100);
 if(!Number.isFinite(cashCents)||cashCents<0||cashCents>totalCents||(tender==='SPLIT'&&(cashCents===0||cashCents===totalCents))){setStatus('Invalid split tender');return;}
 if((tender==='CARD'||tender==='SPLIT')&&!reference.trim()){setStatus('Card terminal reference required');return;}
 const snapshot={deviceId:device,shiftId:shift,locationId:location,promotionCode:promoCode.trim().toUpperCase(),
  ...(selectedCustomer?{customerId:selectedCustomer.id}:{}),
  lines:cart.map(l=>({variantId:l.item.id,quantity:l.qty,unitPrice:l.item.price})),
  tenders:[...(cashCents>0?[{type:'CASH',amount:cashCents/100}]:[]),...(totalCents-cashCents>0?[{type:'CARD',amount:(totalCents-cashCents)/100,reference:reference.trim()}]:[])]};
 setBusy(true);
 try{
  const attempt=await window.pos.prepareDiscounted(snapshot);
  await refreshDiscountAttempts();
  try{
   const result=await request('/pos/checkout/online-discounted-sale','POST',attempt.payload);
   if(result.status!=='ACCEPTED')throw Error('Unexpected server response; reconcile attempt');
   await window.pos.updateDiscounted(attempt.id,'ACCEPTED',result);
   setCart([]);setPromoQuote(null);setPromoCode('');setSelectedCustomer(null);setReference('');setCashAmount('0');
   setStatus('Discounted sandbox sale accepted. Print receipt from discounted checkout history.');
  }catch(e){
   await window.pos.updateDiscounted(attempt.id,'UNKNOWN',undefined,String(e));
   setStatus('Uncertain checkout result: '+String(e)+'. Do not resubmit or charge again. Use recovery lookup.');
  }
  await refreshDiscountAttempts();
 }catch(e){setStatus('Cannot save durable checkout attempt: '+String(e));}
 finally{setBusy(false);}
}
// R10_3D22_CHECKOUT_PREFLIGHT
// R10_3D22_STOCK_LOOKUP
const[stockLookup,setStockLookup]=useState<
 Record<string,{message:string;checkedAt:string}>
>({});

async function checkProductAvailability(v:Variant){
 if(!token||!location||!navigator.onLine){
  setStatus('Online login and branch selection required for stock lookup.');
  return;
 }

 setBusy(true);

 try{
  const quantity=(cart.find(
   l=>l.item.id===v.id
  )?.qty||0)+1;

  const result=await request(
   '/pos/checkout/preflight',
   'POST',
   {
    locationId:location,
    lines:[{
     variantId:v.id,
     quantity,
     unitPrice:v.price
    }]
   }
  );

  const line=result?.lines?.find(
   (item:any)=>item.variantId===v.id
  );

  if(!line||!Array.isArray(line.issues)){
   throw new Error('Invalid stock response');
  }

  const message=line.issues.length
   ?line.issues.join(', ')
   :`${quantity} unit(s) passed current stock and price checks`;

  setStockLookup(previous=>({
   ...previous,
   [v.id]:{
    message,
    checkedAt:new Date().toLocaleTimeString()
   }
  }));

 }catch(e){
  setStatus('Stock lookup failed: '+String(e));
 }finally{
  setBusy(false);
 }
}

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
 centralExpected===null
  ? null
  : Math.round(
     (Number(closingCash)-centralExpected)*100
    )/100;
const conflicted=shiftSales.filter(s=>s.status==='STOCK_CONFLICT');
const queued=shiftSales.filter(s=>s.status==='PENDING');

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

  const counted=Number(closingCash);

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
   'Confirm the physical cash count and close shift?'
  );

  if(!confirmed){
   setStatus('Shift closing cancelled.');
   return;
  }

  await request(
   `/pos/shifts/${shift}/close`,
   'POST',
   {closingCash:counted}
  );

  setShift('');
  setServerShiftSummary(null);
  setServerSummaryFetchedAt('');
  setReviewAcknowledged(false);
  await window.pos.setConfig('shiftId','');

  setStatus(
   'Shift closed centrally. Review the immutable '+
   'closing snapshot in HQ.'
  );

 }catch(e){
  setStatus('Shift closing failed: '+String(e));
 }finally{
  setBusy(false);
 }
}
async function saveSettings(){await Promise.all([window.pos.setConfig('apiUrl',api),window.pos.setConfig('deviceId',device),window.pos.setConfig('locationId',location)]);setStatus('Device settings saved locally');}
return <div className="app"><aside className="sidebar"><div className="brand"><div className="brandicon">F</div><div><strong>FOOTWEAR</strong><small>RETAIL POS</small></div></div><div className="sidehead">WORKSPACE</div><button className={tab==='sale'?'nav active':'nav'} onClick={()=>setTab('sale')}><ShoppingCart size={19}/> New sale</button><button className={tab==='history'?'nav active':'nav'} onClick={async()=>{await refreshHistory();setTab('history');}}><Receipt size={19}/> Sales & sync <span className="count">{pending}</span></button><button className={tab==='settings'?'nav active':'nav'} onClick={()=>setTab('settings')}><Settings size={19}/> Setup & shift</button><div className="sidebarbottom"><label className="hint"><input type="checkbox" checked={autoSync} onChange={e=>setAutoSync(e.target.checked)}/> Auto-sync every 30s</label><div className="connection">{online?<Wifi size={17}/>:<WifiOff size={17}/>} {online?'Network available':'Offline mode'}</div><div className="subtle">Local-first desktop · v0.1</div></div></aside><main className="main"><header><div><div className="eyebrow">BRANCH OPERATIONS</div><h1>{tab==='sale'?'New sale':tab==='history'?'Sales & synchronization':'Device setup & cashier shift'}</h1><p>Barcode-first checkout · Locally saved transactions</p></div><button className="secondary" onClick={()=>void sync(false)} disabled={busy||!token}><RefreshCw size={16}/> Sync now {pending>0?`(${pending})`:''}</button></header>{tab==='sale'&&(
 <section className="panel">
  <h3>Checkout connectivity</h3>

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
)}{status&&<div className="notice" role="status">{status}<button onClick={()=>setStatus('')}>×</button></div>}
{tab==='settings'&&<div className="settingsgrid"><section className="panel"><h2>1. API login</h2><label>Backend API URL<input value={api} readOnly title="API endpoint is locked for this testing environment"/></label><label>Email<input value={email} onChange={e=>setEmail(e.target.value)}/></label><label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)}/></label><button onClick={login} disabled={busy||!email||!password}>Sign in to central API</button><div className="hint">{token?'Authenticated for this session':'Not signed in'}. Login again after restarting.</div></section><section className="panel"><h2>2. Register branch device</h2><button className="secondary" onClick={()=>void loadBranches()} disabled={!token||busy}>Load available branches</button><label>Assigned branch<select value={location} disabled={!!device||!!shift} onChange={e=>setLocation(e.target.value)}><option value="">Select a branch</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}{location&&!branches.some(b=>b.id===location)&&<option value={location}>Previously configured branch ({location})</option>}</select></label><label>Device registration code<input value={deviceCode} disabled={!!device} onChange={e=>setDeviceCode(e.target.value.toUpperCase())} placeholder="BRANCH1-POS01"/></label><button onClick={()=>void registerDevice()} disabled={!token||!location||!!device||busy}>Register this terminal</button><label>Registered POS device UUID<input value={device} readOnly/></label><button className="secondary" onClick={()=>void saveSettings()} disabled={!device||!location||!!shift}>Save connection settings</button><div className="hint">Register once per physical terminal. The registered device is bound to its branch; changing branch requires administrator-assisted reprovisioning. Do not delete local sales data.</div></section><section className="panel"><h2>3. Cashier shift</h2><label>Opening cash (PKR)<input type="number" min="0" value={opening} onChange={e=>setOpening(e.target.value)}/></label><label>Current shift UUID<input value={shift} readOnly/></label><button onClick={openShift} disabled={busy||!token||!device||!!shift}>Open shift</button><div className="hint">Close requires all local shift sales accepted centrally. Stock conflicts must be reconciled first.</div><button className="secondary" onClick={refreshHistory}>Refresh reconciliation</button><button className="secondary" onClick={()=>void loadShiftSummary()} disabled={!shift||!token||busy}>Fetch central shift summary</button>{centralSummary&&(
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
)}<div className="hint">Local shift transactions: {shiftSales.length} · Accepted: {accepted.length} · Pending: {queued.length} · Stock conflicts: {conflicted.length}</div>{conflicted.length>0&&<label className="hint"><input type="checkbox" checked={reviewAcknowledged} onChange={e=>setReviewAcknowledged(e.target.checked)}/> I reviewed {conflicted.length} stock-conflicted sale(s). These are NOT accepted sales and require manager follow-up.</label>}<div className="hint">Accepted cash sales: {money(shiftCash)} · Card sales: {money(shiftCard)} · Unresolved: {unsettled.length}</div><div className="hint">Local estimate only (excludes drawer movements): {money(localCashEstimate)}</div><label>Counted closing cash (PKR)<input type="number" min="0" step="0.01" value={closingCash} onChange={e=>setClosingCash(e.target.value)}/></label><div className="hint">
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
<button onClick={closeShift} disabled={busy||!token||!shift||!!offlineState||queued.length>0||(conflicted.length>0&&!reviewAcknowledged)}>Close shift on central server</button></section><section className="panel"><h2>4. Offline product catalog</h2><p>Download the active product variants while connected. Barcodes and prices will remain available offline.</p><div className="bigstat">{items.length}</div><div className="hint">Cached product variants</div><button onClick={cacheCatalog} disabled={busy||!token}><Package size={16}/> Refresh product catalog</button></section></div>}
{tab==='sale'&&<div className="salegrid"><section className="panel" style={{gridColumn:'1 / -1'}}>
<h2>Checkout preflight (online, advisory)</h2>
<button className="secondary" disabled={busy||!token||!cart.length} onClick={()=>void checkCheckout()}>Check HQ prices and branch stock</button>
<p className="hint">This check does not authorize discounts or reserve stock. Offline sales still require reconciliation.</p>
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
  busy||
  clearanceBusy||
  !online||
  !token||
  !shift||
  !currentClearanceQuote||
  !currentClearanceQuote.stockReady||
  Number(currentClearanceQuote.discount)<=0||
  Date.now()>=Date.parse(currentClearanceQuote.expiresAt)
 }
 onClick={()=>void completeClearanceCheckout()}
>
 {clearanceCheckoutEnabled
  ?'Record clearance sale at HQ discounted total'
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
   Clearance checkout remains disabled in this desktop workflow.
   Final discounts and stock must be recalculated by the server.
  </p>
 </div>
)}
</section>
<h2>Promotion quote (preview only)</h2>
<div style={{display:'flex',gap:8,flexWrap:'wrap'}}><input placeholder="Promotion code" value={promoCode} onChange={e=>{setPromoCode(e.target.value.toUpperCase());setPromoQuote(null)}}/><button className="secondary" disabled={busy||!token||!cart.length} onClick={()=>void quotePromotion()}>Get HQ promotion quote</button></div>
{promoQuote&&<p className="hint">Catalog subtotal: {money(Number(promoQuote.subtotal))} · Preview discount: {money(Number(promoQuote.discount))} · Preview total: {money(Number(promoQuote.total))} · {promoQuote.promotion.reason}. This is NOT the amount charged; checkout still uses the normal total.</p>}
<h2>Customer (optional)</h2>
{selectedCustomer?<div><strong>{selectedCustomer.name}</strong> — {selectedCustomer.phone} <button className="secondary" onClick={()=>setSelectedCustomer(null)}>Remove customer</button></div>:<div>
<div style={{display:'flex',gap:8,flexWrap:'wrap'}}><input placeholder="Search customer by phone (online)" value={customerQuery} onChange={e=>setCustomerQuery(e.target.value)}/><button className="secondary" disabled={!token||busy||customerQuery.trim().length<5} onClick={()=>void findCustomers()}>Search</button></div>
{customerMatches.map(c=><div key={c.id} style={{marginTop:6}}><button className="secondary" onClick={()=>{setSelectedCustomer(c);setCustomerMatches([])}}>{c.name} — {c.phone}</button></div>)}
</div>}
<p className="hint">Customer search needs an internet connection. Once selected, the customer ID is saved with the offline sale and synchronized later. No loyalty points or discounts are applied yet.</p>
</section><section className="panel searchpanel"><h2>Find footwear</h2><div className="search"><Search size={21}/><input autoFocus placeholder="Scan barcode or search product, SKU, size..." ref={searchRef}
disabled={busy}
value={query}
onChange={e=>setQuery(e.target.value)}
onKeyDown={e=>{
 if(e.key==='Enter'){
  e.preventDefault();
  scanProduct();
 }
}}/></div><div className="hint">Barcode scanners that act as keyboards work in this field. Press Enter for an exact single match.</div>{query.trim()&&results.length>0&&(
 <div style={{margin:'10px 0'}}>
  <strong>Branch availability lookup</strong>

  {results.slice(0,8).map(v=>(
   <div key={v.id} style={{
    display:'flex',
    flexWrap:'wrap',
    alignItems:'center',
    gap:8,
    margin:'6px 0'
   }}>
    <span>{v.title} / {v.size} / {v.color}</span>

    <button
     className="secondary"
     disabled={busy||!token||!location||!online}
     onClick={()=>void checkProductAvailability(v)}
    >
     Check availability
    </button>

    {stockLookup[v.id]&&(
     <small>
      {stockLookup[v.id].message}
      {' '}({stockLookup[v.id].checkedAt})
     </small>
    )}
   </div>
  ))}

  <small>Availability is checked on request, not reserved.</small>
 </div>
)}
<div className="results">{query&&results.length===0&&<div className="empty">No matching cached products</div>}{results.map(v=><button className="product" key={v.id} onClick={()=>add(v)}><div className="shoe"><Package size={22}/></div><div className="productinfo"><strong>{v.title}</strong><small>{v.sku} · Size {v.size} · {v.color}</small><small>Barcode: {v.barcode}</small></div><strong>{money(v.price)}</strong><Plus size={18}/></button>)}{!query&&<div className="empty"><Search size={34}/><h3>Ready to scan</h3><p>Search a product or scan a barcode to add it to the sale.</p></div>}</div></section><section className="panel cartpanel"><div className="carthead"><h2>Current sale</h2><span>{cart.reduce((s,l)=>s+l.qty,0)} pairs</span></div><div className="cartitems">{cart.length===0?<div className="empty">Your cart is empty</div>:cart.map(l=><div className="cartline" key={l.item.id}><div className="productinfo"><strong>{l.item.title}</strong><small>{l.item.sku} · {l.item.size} · {l.item.color}</small><small>{money(l.item.price)} each</small></div><div className="qty"><button onClick={()=>change(l.item.id,-1)}><Minus size={14}/></button>{l.qty}<button onClick={()=>change(l.item.id,1)}><Plus size={14}/></button></div><strong>{money(l.item.price*l.qty)}</strong><button className="iconbutton" disabled={busy} onClick={()=>removeLine(l.item.id)}><Trash2 size={16}/></button></div>)}</div><div className="summary"><button className="secondary" disabled={busy||!cart.length} onClick={clearCart}>Clear cart</button><div><span>Subtotal</span><strong>{money(total)}</strong></div><div><span>Discount / Tax</span><span>Not configured</span></div><div className="grand"><span>Total due</span><strong>{money(total)}</strong></div><div className="tenders"><button className={tender==='CASH'?'selected':''} onClick={()=>setTender('CASH')}>Cash</button><button className={tender==='CARD'?'selected':''} onClick={()=>setTender('CARD')}>Card</button><button className={tender==='SPLIT'?'selected':''} onClick={()=>setTender('SPLIT')}>Split</button></div>{tender==='CASH'&&(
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
   {[500,1000,2000,5000,10000].map(amount=>(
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
{tender==='SPLIT'&&<label>Cash portion (PKR)<input type="number" min="0" max={total} step="0.01" value={cashAmount} onChange={e=>setCashAmount(e.target.value)}/><span className="hint">Card portion: {money(Math.max(0,total-(Number(cashAmount)||0)))}</span></label>}{(tender==='CARD'||tender==='SPLIT')&&<label>Card reference<input value={reference} onChange={e=>setReference(e.target.value)} placeholder="Approved terminal reference"/></label>}<button className="secondary" disabled={import.meta.env.VITE_ENABLE_DISCOUNT_SANDBOX!=='true'||busy||!online||!token||!promoQuote?.promotion?.eligible||!cart.length||!shift} onClick={()=>void completeDiscountedSandbox()}>SANDBOX ONLY · Record discounted test sale</button><p className="hint">Posts real database inventory movement; use test data only. Not approved for real payments.</p><button className="checkout" onClick={complete} disabled={busy||!cart.length||!shift}>Complete sale · Save locally</button><p className="hint">Offline sales are provisional until HQ accepts them. A stock conflict requires manager reconciliation; a card reference is not proof of payment authorization.</p></div></section></div>}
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
 <CashOperations
  key={token+location+device}
  request={request}
 />
)}
{tab==='history'&&<ReturnsPanel request={request} location={location} token={token} shiftId={shift} deviceId={device}/>}{tab==='history'&&<section className="panel"><div className="carthead"><h2>Local sales history</h2><span>{pending} waiting for sync</span></div><div style={{display:'flex',gap:12,flexWrap:'wrap',marginBottom:12}}>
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
