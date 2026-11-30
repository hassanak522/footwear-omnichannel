'use strict';

// R10_3D25_DESKTOP_OFFLINE_AUTHORITY

const crypto=require('node:crypto');
const {safeStorage}=require('electron');

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cents(value){
 const n=Number(value);
 const result=Math.round(n*100);

 if(
  !Number.isFinite(n)||
  !Number.isSafeInteger(result)||
  result<0||
  Math.abs(n*100-result)>0.000001
 ){
  throw Error('Invalid monetary value');
 }

 return result;
}

module.exports=function createOfflineAuthority({
 db,rows,persist,readConfig
}){

 db.run(`
  CREATE TABLE IF NOT EXISTS offline_authority (
   id TEXT PRIMARY KEY,
   device_id TEXT NOT NULL,
   location_id TEXT NOT NULL,
   shift_id TEXT NOT NULL,
   credential TEXT NOT NULL,
   request_json TEXT NOT NULL,
   response_json TEXT,
   status TEXT NOT NULL,
   created_at TEXT NOT NULL,
   sealed_at TEXT
  )
 `);

 db.run(`
  CREATE TABLE IF NOT EXISTS offline_sale_links (
   sale_id TEXT PRIMARY KEY,
   authorization_id TEXT NOT NULL,
   sequence INTEGER NOT NULL,
   cash_cents INTEGER NOT NULL,
   lines_json TEXT NOT NULL,
   UNIQUE(authorization_id,sequence)
  )
 `);

 persist();

 function active(){
  const records=rows(`
   SELECT * FROM offline_authority
   WHERE status NOT IN ('RECONCILED')
   ORDER BY created_at DESC
  `);

  if(records.length>1){
   throw Error('Multiple unresolved offline authorizations');
  }

  return records[0]||null;
 }

 function protect(token){
  if(!safeStorage.isEncryptionAvailable()){
   throw Error('Operating system credential protection unavailable');
  }

  return safeStorage.encryptString(token).toString('base64');
 }

 function reveal(record){
  if(!safeStorage.isEncryptionAvailable()){
   throw Error('Operating system credential protection unavailable');
  }

  return safeStorage.decryptString(
   Buffer.from(record.credential,'base64')
  );
 }

 function assertBinding(record){
  if(
   record.device_id!==readConfig('deviceId')||
   record.location_id!==readConfig('locationId')||
   record.shift_id!==readConfig('shiftId')
  ){
   throw Error('Offline authorization terminal binding mismatch');
  }
 }

 function prepare(allocations){

  if(!Array.isArray(allocations)||
     !allocations.length||
     allocations.length>500){
   throw Error('Invalid offline allocation request');
  }

  const seen=new Set();

  const requested=allocations.map(line=>{

   if(
    !line||
    !UUID.test(line.variantId)||
    !Number.isSafeInteger(line.quantity)||
    line.quantity<1||
    line.quantity>10000||
    seen.has(line.variantId)
   ){
    throw Error('Invalid or duplicate allocation');
   }

   seen.add(line.variantId);

   return {
    variantId:line.variantId,
    quantity:line.quantity
   };
  }).sort((a,b)=>a.variantId.localeCompare(b.variantId));

  const deviceId=readConfig('deviceId');
  const locationId=readConfig('locationId');
  const shiftId=readConfig('shiftId');

  if(
   !UUID.test(deviceId||'')||
   !UUID.test(locationId||'')||
   !UUID.test(shiftId||'')
  ){
   throw Error('Registered device and open shift required');
  }

  const previous=active();

  if(previous){
   assertBinding(previous);

   if(previous.status!=='REQUESTED'){
    throw Error('Existing authorization must be reconciled');
   }

   const original=JSON.parse(previous.request_json);

   if(
    JSON.stringify(original.allocations)!==
    JSON.stringify(requested)
   ){
    throw Error('Pending authorization request cannot be changed');
   }

   return {
    ...original,
    authorizationToken:reveal(previous)
   };
  }

  const authorizationId=crypto.randomUUID();
  const authorizationToken=crypto.randomBytes(32).toString('hex');

  const request={
   authorizationId,
   deviceId,
   shiftId,
   allocations:requested
  };

  db.run(`
   INSERT INTO offline_authority(
    id,device_id,location_id,shift_id,
    credential,request_json,status,created_at
   ) VALUES (?,?,?,?,?,?,?,?)
  `,[
   authorizationId,
   deviceId,
   locationId,
   shiftId,
   protect(authorizationToken),
   JSON.stringify(request),
   'REQUESTED',
   new Date().toISOString()
  ]);

  persist();

  return {
   ...request,
   authorizationToken
  };
 }

 function activate(response){

  const record=active();

  if(!record){
   throw Error('No prepared authorization request');
  }

  assertBinding(record);

  if(record.status!=='REQUESTED'){
   throw Error('Authorization is not awaiting activation');
  }

  if(
   !response||
   response.authorizationId!==record.id||
   response.deviceId!==record.device_id||
   response.locationId!==record.location_id||
   response.shiftId!==record.shift_id||
   response.allowedTender!=='CASH'||
   !UUID.test(response.cashierId||'')||
   !Array.isArray(response.allocations)
  ){
   throw Error('Invalid server authorization response');
  }

  if(
   response.authorizationToken&&
   response.authorizationToken!==reveal(record)
  ){
   throw Error('Authorization credential mismatch');
  }

  if(response.status&&response.status!=='ISSUED'){
   throw Error('Server authorization is not available for checkout');
  }

  const issued=Date.parse(response.issuedAt);
  const expires=Date.parse(response.expiresAt);

  if(
   !Number.isFinite(issued)||
   !Number.isFinite(expires)||
   expires<=issued||
   expires-issued>14400000||
   Date.now()>=expires
  ){
   throw Error('Invalid or expired authorization window');
  }

  const original=JSON.parse(record.request_json);

  const requested=new Map(
   original.allocations.map(x=>[x.variantId,x.quantity])
  );

  if(response.allocations.length!==requested.size){
   throw Error('Authorization allocation mismatch');
  }

  const seen=new Set();

  for(const line of response.allocations){

   if(
    seen.has(line.variantId)||
    requested.get(line.variantId)!==line.allocatedQty||
    Number(line.consumedQty||0)!==0||
    Number(line.releasedQty||0)!==0
   ){
    throw Error('Unexpected authorization allocation');
   }

   seen.add(line.variantId);
   cents(line.authorizedPrice);
  }

  const {
   authorizationToken,
   ...safeResponse
  }=response;

  db.run(`
   UPDATE offline_authority
   SET response_json=?,status='ACTIVE'
   WHERE id=?
  `,[
   JSON.stringify(safeResponse),
   record.id
  ]);

  persist();

  return snapshot();
 }

 function snapshot(){

  const record=active();

  if(!record)return null;

  const response=record.response_json
   ?JSON.parse(record.response_json)
   :null;

  const sales=rows(`
   SELECT l.*,s.status AS sale_status
   FROM offline_sale_links l
   LEFT JOIN sales s ON s.id=l.sale_id
   WHERE l.authorization_id=?
   ORDER BY l.sequence
  `,[record.id]);

  for(let i=0;i<sales.length;i++){
   if(
    sales[i].sequence!==i+1||
    !sales[i].sale_status
   ){
    throw Error('Offline journal sequence integrity failure');
   }
  }

  const used=new Map();

  for(const sale of sales){
   for(const line of JSON.parse(sale.lines_json)){
    used.set(
     line.variantId,
     (used.get(line.variantId)||0)+line.quantity
    );
   }
  }

  const allocations=(response?.allocations||[]).map(line=>({
   variantId:line.variantId,
   allocatedQty:line.allocatedQty,
   authorizedPrice:line.authorizedPrice,
   locallyConsumedQty:used.get(line.variantId)||0,
   remainingQty:
    line.allocatedQty-(used.get(line.variantId)||0)
  }));

  return {
   authorizationId:record.id,
   deviceId:record.device_id,
   locationId:record.location_id,
   shiftId:record.shift_id,
   cashierId:response?.cashierId||null,
   status:record.status,
   issuedAt:response?.issuedAt||null,
   expiresAt:response?.expiresAt||null,
   expired:response
    ?Date.now()>=Date.parse(response.expiresAt)
    :true,
   allocations,
   finalSequence:sales.length
    ?sales[sales.length-1].sequence
    :0,
   cashTotal:sales.reduce(
    (n,x)=>n+x.cash_cents,0
   )/100,
   pendingCount:sales.filter(
    x=>x.sale_status!=='ACCEPTED'
   ).length,
   sealedAt:record.sealed_at
  };
 }

 function prepareSale(payload){

  const record=active();

  if(!record||record.status!=='ACTIVE'){
   throw Error('Active offline authorization required');
  }

  assertBinding(record);

  const state=snapshot();

  const now=Date.now();

  if(
   state.expired||
   now<Date.parse(state.issuedAt)
  ){
   throw Error('Offline authorization is outside its valid window');
  }

  if(
   payload.deviceId!==record.device_id||
   payload.shiftId!==record.shift_id||
   payload.customerId||
   !Array.isArray(payload.lines)||
   !payload.lines.length||
   !Array.isArray(payload.tenders)||
   payload.tenders.length!==1||
   payload.tenders[0].type!=='CASH'||
   payload.tenders[0].reference
  ){
   throw Error('Offline checkout permits standard cash sales only');
  }

  const allocations=new Map(
   state.allocations.map(x=>[x.variantId,x])
  );

  const seen=new Set();

  let total=0;

  for(const line of payload.lines){

   const allocation=allocations.get(line.variantId);

   if(
    !allocation||
    seen.has(line.variantId)||
    !Number.isSafeInteger(line.quantity)||
    line.quantity<1||
    line.quantity>allocation.remainingQty||
    cents(line.unitPrice)!==cents(allocation.authorizedPrice)
   ){
    throw Error('Sale exceeds authorized inventory or pricing');
   }

   seen.add(line.variantId);

   total+=cents(line.unitPrice)*line.quantity;
  }

  if(
   !Number.isSafeInteger(total)||
   total<=0||
   total>999999999999||
   total!==cents(payload.tenders[0].amount)
  ){
   throw Error('Invalid offline cash total');
  }

  const sequence=state.finalSequence+1;

  if(sequence>2147483647){
   throw Error('Offline transaction sequence exhausted');
  }

  return {
   authorizationId:record.id,
   sequence,
   cashCents:total
  };
 }

 function linkSale(id,payload,authority){

  db.run(`
   INSERT INTO offline_sale_links(
    sale_id,authorization_id,sequence,
    cash_cents,lines_json
   ) VALUES (?,?,?,?,?)
  `,[
   id,
   authority.authorizationId,
   authority.sequence,
   authority.cashCents,
   JSON.stringify(payload.lines)
  ]);
 }

 function syncPayload(id){

  const link=rows(`
   SELECT * FROM offline_sale_links
   WHERE sale_id=?
  `,[id])[0];

  if(!link)return null;

  const record=rows(`
   SELECT * FROM offline_authority
   WHERE id=?
  `,[link.authorization_id])[0];

  const sale=rows(`
   SELECT * FROM sales WHERE id=?
  `,[id])[0];

  if(!record||!sale){
   throw Error('Offline journal integrity failure');
  }

  assertBinding(record);

  return {
   ...JSON.parse(sale.payload),
   offlineAuthorizationId:record.id,
   offlineAuthorizationToken:reveal(record),
   offlineSequence:link.sequence
  };
 }

 function recoveryRequest(){

  const record=active();

  if(!record){
   throw Error('No offline authorization');
  }

  assertBinding(record);

  return {
   authorizationId:record.id,
   authorizationToken:reveal(record)
  };
 }

 function seal(){

  const record=active();

  if(!record||
     !['ACTIVE','SEALED'].includes(record.status)){
   throw Error('No active authorization to seal');
  }

  assertBinding(record);

  if(record.status==='ACTIVE'){
   db.run(`
    UPDATE offline_authority
    SET status='SEALED',sealed_at=?
    WHERE id=?
   `,[
    new Date().toISOString(),
    record.id
   ]);

   persist();
  }

  return snapshot();
 }

 function reconciliationRequest(note){

  const record=active();
  const state=snapshot();

  if(
   !record||
   record.status!=='SEALED'||
   state.pendingCount!==0
  ){
   throw Error('Seal and synchronize all offline sales first');
  }

  assertBinding(record);

  if(
   typeof note!=='string'||
   note.trim().length<3||
   note.length>1000
  ){
   throw Error('Reconciliation note required');
  }

  return {
   authorizationId:record.id,
   authorizationToken:reveal(record),
   finalSequence:state.finalSequence,
   finalCashTotal:state.cashTotal,
   note:note.trim()
  };
 }

 function markReconciled(response){

  const record=active();
  const state=snapshot();

  if(
   !record||
   record.status!=='SEALED'||
   state.pendingCount!==0||
   response?.authorizationId!==record.id||
   response?.status!=='RECONCILED'||
   response?.finalSequence!==state.finalSequence||
   cents(response.cashTotal)!==cents(state.cashTotal)
  ){
   throw Error('Invalid central reconciliation confirmation');
  }

  db.run(`
   UPDATE offline_authority
   SET status='RECONCILED'
   WHERE id=?
  `,[record.id]);

  persist();

  return true;
 }

 return {
  prepare,
  activate,
  snapshot,
  prepareSale,
  linkSale,
  syncPayload,
  recoveryRequest,
  seal,
  reconciliationRequest,
  markReconciled
 };
};