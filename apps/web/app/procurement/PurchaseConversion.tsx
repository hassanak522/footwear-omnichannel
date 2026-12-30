'use client';

import {RecordWorkspace} from '../admin/RecordWorkspace';
import React,{useEffect,useState} from 'react';
import {CartonPlanSummary} from './CartonPurchase';

const panel:React.CSSProperties={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:10,
 padding:20,
 marginBottom:18
};

const field:React.CSSProperties={
 width:'100%',
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:6,
 boxSizing:'border-box'
};

const button:React.CSSProperties={
 background:'#0f766e',
 color:'#fff',
 border:0,
 borderRadius:6,
 padding:'10px 16px',
 fontWeight:600,
 cursor:'pointer'
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',
 gap:12,
 marginBottom:16
};

async function api(path:string,body?:unknown){

 const response=await fetch(
  '/api/v1/procurement/execution/'+path,{
   credentials:'same-origin',
   cache:'no-store',
   ...(body===undefined?{}:{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)
   })
  }
 );

 const data=await response.json();

 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||'Purchase operation failed'
  );
 }

 return data;
}

type Props={
 history:any[];refresh:()=>void;
 requests:any[];
 contracts:any[];
 roles:string[];
};

export default function PurchaseConversion({
 requests,contracts,roles,history,refresh
}:Props){

 const allowed=roles.some(role=>[
  'SUPER_ADMIN',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER'
 ].includes(role));

 const [requestId,setRequestId]=useState('');
 const [contractId,setContractId]=useState('');
 const [method,setMethod]=useState('CONTRACT');
 const [articles,setArticles]=useState<Record<string,string>>({});
 const [delivery,setDelivery]=useState('PREPARE');
 const [documentNo,setDocumentNo]=useState('');
 const direct=method==='NEGOTIATED';
 const [termsMode,setTermsMode]=useState('IMMEDIATE');
 const [days,setDays]=useState('0');
 const [advance,setAdvance]=useState('0');
 const owner=roles.includes('SUPER_ADMIN');
 const needsOwner=direct&&termsMode==='ADVANCE'&&!owner;
 function changeMethod(value:string){
  const supplier=requisition?.supplier;
  const pct=Number(supplier?.advancePercentage??0);
  const period=Number(supplier?.paymentDays??0);
  setTermsMode(pct>0?'ADVANCE':period>0?'CREDIT':'IMMEDIATE');
  setAdvance(String(pct));setDays(String(pct===100?0:period));
  setMethod(value);setContractId('');setArticles({});setDelivery('PREPARE');
 }
 const [reason,setReason]=useState('');

 const [assortments,setAssortments]=useState<any[]>([]);
 const [conversions,setConversions]=useState<any[]>([]);

 const [packs,setPacks]=
  useState<Record<string,string>>({});

 const [unitSelections,setUnitSelections]=
  useState<Record<string,string>>({});

 const [unitQuantities,setUnitQuantities]=
  useState<Record<string,string>>({});

 const [converted,setConverted]=useState<string[]>([]);
 const [open,setOpen]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 const approved=requests.filter(row=>
  row.status==='APPROVED'&&
  !row.purchaseOrderId&&
  !converted.includes(row.id)
 );

 const requisition=approved.find(
  row=>row.id===requestId
 );

 const routine=!!requisition?.retailApprovalDelegated&&
  (roles.includes('SUPER_ADMIN')||roles.includes('RETAIL_CENTRAL_OPERATOR'));
 const lines:any[]=requisition?.lines??[];

 const quantities=new Map<string,number>(
  lines.map(line=>[
   line.variantId,Number(line.quantity)
  ])
 );

 const eligibleContracts=contracts.filter(row=>
  row.status==='ACTIVE'&&
  (!requisition?.supplierId||
   row.supplierId===requisition.supplierId)
 );

 const eligibleAssortments=assortments.filter(row=>
  row.lines?.length>0&&
  row.lines.every((line:any)=>
   quantities.has(line.variantId)&&
   line.variant?.active!==false
  )
 );

 async function loadConfiguration(){

  setBusy(true);
  setError('');

  try{

   const data=await api('purchase-configuration');

   setAssortments(data.assortments??[]);
   setConversions(data.conversions??[]);

  }catch(e){

   setError(
    e instanceof Error?e.message:String(e)
   );

  }finally{
   setBusy(false);
  }
 }

 useEffect(()=>{
  if(allowed&&open)void loadConfiguration();
 },[allowed,open]);

 function positive(value:string){

  const n=Number(value);

  if(!Number.isSafeInteger(n)||n<1||n>1000000){
   throw new Error(
    'Pack quantities must be positive whole numbers.'
   );
  }

  return n;
 }

 function selectRequisition(id:string){

  setMethod('CONTRACT');setDelivery('PREPARE');setArticles({});setDocumentNo('');
  setRequestId(id);
  setContractId('');
  setPacks({});
  setUnitSelections({});
  setUnitQuantities({});
  setNotice('');
  setError('');
 }

 async function convert(){

  if(busy)return;

  setBusy(true);
  setError('');
  setNotice('');

  try{

   if(!requisition||(direct?(!routine||!requisition.supplierId):!contractId)){
    throw new Error(
     'Select a supplier-linked merchandise requisition for negotiated pricing or choose an active contract.'
    );
   }

   if(reason.trim().length<5){
    throw new Error(
     'Enter a conversion reason of at least five characters.'
    );
   }

   if(!direct&&!eligibleContracts.some(row=>row.id===contractId)){
    throw new Error('Selected contract is not eligible.');
   }

   const covered=new Map<string,number>();

   const selectedPacks=requisition.cartonPlan
    ?[]:eligibleAssortments
    .filter(row=>Number(packs[row.id]??0)!==0)
    .map(row=>{

     const packQuantity=positive(packs[row.id]);

     if(packQuantity<Number(row.minimumPacks??1)){
      throw new Error(
       'Minimum pack quantity not satisfied: '+row.code
      );
     }

     for(const line of row.lines){

      const allocated=
       (covered.get(line.variantId)??0)+
       Number(line.quantity)*packQuantity;

      const approvedQuantity=quantities.get(line.variantId);

      if(
       !Number.isSafeInteger(allocated)||
       approvedQuantity===undefined||
       allocated>approvedQuantity
      ){
       throw new Error(
        'Combined carton allocation exceeds approved quantity.'
       );
      }

      covered.set(line.variantId,allocated);
     }

     return {
      assortmentId:row.id,
      packQuantity
     };
    });

   const selectedConversions=requisition.cartonPlan
    ?[]:lines
    .filter(line=>!!unitSelections[line.variantId])
    .map(line=>{

     if(covered.has(line.variantId)){
      throw new Error(
       'A variant cannot use both assortment and unit conversion.'
      );
     }

     const conversion=conversions.find(row=>
      row.id===unitSelections[line.variantId]&&
      row.variantId===line.variantId
     );

     if(!conversion){
      throw new Error('Invalid unit conversion.');
     }

     const packQuantity=positive(
      unitQuantities[line.variantId]??''
     );

     if(
      Number(conversion.baseQuantity)*packQuantity
       !==Number(line.quantity)
     ){
      throw new Error(
       'Converted units must equal approved requisition quantity.'
      );
     }

     return {
      variantId:line.variantId,
      conversionId:conversion.id,
      packQuantity
     };
    });

   const paymentTerms=direct?{
    mode:termsMode,
    paymentDays:termsMode==='IMMEDIATE'||(termsMode==='ADVANCE'&&Number(advance)===100)?0:Number(days),
    advancePercentage:termsMode==='ADVANCE'?advance.trim():'0'
   }:null;
   if(paymentTerms){
    if(termsMode==='ADVANCE'&&(!/^\d{1,3}(?:\.\d{1,2})?$/.test(advance.trim())||Number(advance)<=0||Number(advance)>100))
     throw new Error('Enter an advance above 0 and up to 100%, with at most two decimal places.');
    if(termsMode!=='IMMEDIATE'&&!(termsMode==='ADVANCE'&&Number(advance)===100)&&
       (!days.trim()||!Number.isInteger(Number(days))||Number(days)<(termsMode==='CREDIT'?1:0)||Number(days)>365))
     throw new Error('Enter whole payment days up to 365. Credit requires at least one day.');
    paymentTerms.advancePercentage=Number(paymentTerms.advancePercentage).toFixed(2);
   }
   if(!needsOwner&&delivery==='NOW'&&!documentNo.trim())throw new Error('Enter the supplier delivery document.');
   const payload={
    ...(paymentTerms?{paymentTerms}:{}),
    method,contractId:direct?null:contractId,
    supplierArticles:Object.fromEntries(Object.entries(articles).filter(([,v])=>v.trim())),
    reason:reason.trim(),
    packs:selectedPacks.sort(
     (a,b)=>a.assortmentId.localeCompare(b.assortmentId)
    ),
    unitConversions:selectedConversions.sort(
     (a,b)=>a.variantId.localeCompare(b.variantId)
    )
   };

   const key=
    'walkify.procurement.convert.'+requisition.id;

   const signature=JSON.stringify(payload);

   const previous=sessionStorage.getItem(key);

   let operationId:string;

   if(previous){

    const pending=JSON.parse(previous);

    if(pending.signature!==signature){
     throw new Error(
      'An earlier conversion request is pending. Restore its original configuration before retrying.'
     );
    }

    operationId=pending.requestId;

   }else{

    if(!window.confirm(
     'Convert this approved requisition into a controlled purchase order?'
    ))return;

    operationId=crypto.randomUUID();

    sessionStorage.setItem(key,JSON.stringify({
     requestId:operationId,
     signature
    }));
   }

   const created=await api('convert/'+requisition.id,{
    ...payload,
    requestId:operationId
   });

   sessionStorage.removeItem(key);

   setConverted(old=>[...old,requisition.id]);
   setRequestId('');
   setContractId('');
   setPacks({});
   setUnitSelections({});
   setUnitQuantities({});

   setMethod('CONTRACT');setDelivery('PREPARE');setArticles({});setDocumentNo('');
   let step='review';
   const path='orders/'+created.orderId;
   try{
    const po=await api(path);
    setNotice('Order '+po.reference+' saved. Open Purchase orders to continue.');
    if(!owner&&Number(po.execution.advancePercentage)>0&&po.execution.status==='PREPARED'){
     setNotice(po.reference+' saved for owner review. No payment has been recorded.');return;
    }
    if(delivery==='PREPARE'||po.execution.status!=='PREPARED')return;
    const now=delivery==='NOW';
    const summary=po.lines.map((l:any)=>l.procurementTerms.skuSnapshot+' x '+l.orderedQty+' @ PKR '+l.unitCost).join('\n');
    if(!window.confirm([po.reference+' / '+po.supplier.name,summary,
      'Total PKR '+po.execution.merchandiseTotal+' / payment days '+po.execution.paymentDays+
      ' / advance '+po.execution.advancePercentage+'% / rebate '+po.execution.rebatePercentage+'%',
      now?'I physically checked every unit. All are present and undamaged, with no extra landed costs. Issue and post stock against '+documentNo.trim()+'?':'Approve and issue for later or partial delivery?',
      'Cancel keeps the prepared order.'].join('\n')))return;
    step='approval';
    const approvedOrder=await api(path+'/approve',{expectedVersion:po.execution.version,reason:reason.trim()});
    step='issue';
    await api(path+'/issue',{expectedVersion:approvedOrder.version,reason:reason.trim()});
    if(!now){setNotice(po.reference+' issued. Receive each delivery in Purchase execution.');return;}
    step='receipt';
    const receipt=await api(path+'/receipts',{requestId:crypto.randomUUID(),supplierDocument:documentNo.trim(),
     notes:'Complete physical delivery confirmed by operator',lines:po.lines.map((l:any)=>({orderLineId:l.id,deliveredQty:l.orderedQty}))});
    step='quality inspection';
    for(const l of receipt.lines){
     await api('receipts/'+receipt.id+'/quality',{requestId:crypto.randomUUID(),receiptLineId:l.id,
      acceptedQty:l.deliveredQty,rejectedQty:0,quarantinedQty:0,reason:'Full quantity physically inspected and accepted'});
    }
    step='stock posting';
    await api('receipts/'+receipt.id+'/post',{expectedVersion:receipt.version+receipt.lines.length,
     reason:'Post complete inspected delivery without extra charges'});
    setNotice(po.reference+' / '+receipt.receiptNumber+' posted. Register the supplier invoice separately.');
   }catch(err){
    setNotice('');
    throw new Error('Order saved. Check '+step+' in Purchase orders before retrying. Earlier steps may have completed. '+(err instanceof Error?err.message:String(err)));
   }finally{refresh();}

  }catch(e){

   setError(
    e instanceof Error?e.message:String(e)
   );

  }finally{
   setBusy(false);
  }
 }


 if(!allowed)return null;

 return <>
  <button type="button" style={button} disabled={busy} onClick={()=>setOpen(true)}>+ Convert approved requisition</button>
  <RecordWorkspace visible={open} title="Convert requisition to purchase order" busy={busy} onBack={()=>setOpen(false)}>
  <section style={panel}>



  <p style={{color:'#64748b'}}>
   Use approved requisition prices for a negotiated order, or apply an active rate contract.
   For negotiated orders, select the supplier when creating the warehouse merchandise requisition.
  </p>

  {error&&<p role="alert" style={{
   color:'#b91c1c'
  }}>{error}</p>}

  {notice&&<p role="status" style={{
   color:'#15803d'
  }}>{notice}</p>}

  <fieldset disabled={busy} style={{
   border:0,padding:0,margin:0
  }}>

   <div style={grid}>

    <label>
     Approved requisition
     <select style={field}
      value={requestId}
      onChange={e=>selectRequisition(e.target.value)}
     >
      <option value="">Select requisition</option>
      {approved.map(row=>
       <option key={row.id} value={row.id}>
        {row.reference??row.id}
        {' / PKR '}{row.estimatedTotal}
       </option>
      )}
     </select>
    </label>

    {routine&&<label>Pricing method
     <select style={field} value={method} onChange={e=>changeMethod(e.target.value)}>
      <option value="CONTRACT">Rate contract</option>
      <option value="NEGOTIATED" disabled={!requisition?.supplierId}>Negotiated · approved unit costs</option>
     </select>
    </label>}
    {!direct&&<label>
     Active supplier contract
     <select style={field}
      value={contractId}
      onChange={e=>{setContractId(e.target.value);setArticles({});}}
     >
      <option value="">Select contract</option>
      {eligibleContracts.map(row=>
       <option key={row.id} value={row.id}>
        {row.code} - {row.title}
        {' / '}{row.supplier?.name}
       </option>
      )}
     </select>
    </label>}
    {direct&&<>
     <label>Payment terms for this order
      <select style={field} value={termsMode} onChange={e=>{setTermsMode(e.target.value);setDelivery('PREPARE');}}>
       <option value="IMMEDIATE">Immediate payment</option>
       <option value="CREDIT">Credit</option>
       <option value="ADVANCE">Advance and balance</option>
      </select>
     </label>
     {termsMode==='ADVANCE'&&<label>Advance (% of order)
      <input type="number" style={field} min="0.01" max="100" step="0.01" value={advance} onChange={e=>setAdvance(e.target.value)}/>
     </label>}
     {(termsMode==='CREDIT'||(termsMode==='ADVANCE'&&Number(advance)!==100))&&
      <label>{termsMode==='CREDIT'?'Credit days':'Balance days (0 for delivery)'}
       <input type="number" style={field} min={termsMode==='CREDIT'?1:0} max={365} step={1} value={days} onChange={e=>setDays(e.target.value)}/>
      </label>}
     <div style={{gridColumn:'1 / -1'}} role="status">
      Supplier defaults · {requisition?.supplier?.paymentDays??0} days · {requisition?.supplier?.advancePercentage??0}% advance.
      {' '}Changes apply only to this order. Record payments separately.
      {needsOwner&&<strong> An advance requires owner approval before issue.</strong>}
     </div>
    </>}
    {routine&&!needsOwner&&<label>Delivery
     <select style={field} value={delivery} onChange={e=>setDelivery(e.target.value)}>
      <option value="PREPARE">Prepare order for review</option>
      <option value="LATER">Issue · later, partial or extra charges</option>
      <option value="NOW">Issue and receive · all good, no extra charges</option>
     </select>
    </label>}
    {routine&&!needsOwner&&delivery==='NOW'&&<label>Supplier delivery document
     <input style={field} maxLength={160} value={documentNo} onChange={e=>setDocumentNo(e.target.value)}/>
    </label>}
    <label>
     Business reason
     <input style={field}
      value={reason}
      onChange={e=>setReason(e.target.value)}
     />
    </label>

   </div>

   {requisition&&<>

    <h4>{requisition.supplier?.name??'Supplier from contract'} · PKR {requisition.estimatedTotal} approved</h4>
    <details open={direct}><summary>Supplier articles and previous order prices</summary>
     <div style={{overflowX:'auto'}}><table style={{width:'100%',textAlign:'left'}}>
      <thead><tr><th>SKU</th><th>Units</th><th>Requisition PKR/unit</th><th>Last received PO price</th><th>Supplier article (optional)</th></tr></thead>
      <tbody>{lines.map(l=>{
       const sid=requisition.supplierId??eligibleContracts.find(c=>c.id===contractId)?.supplierId;
       const prior=history.find(o=>o.supplierId===sid&&o.warehouseId===requisition.destinationLocationId&&
        o.procurementExecution?.status!=='CANCELLED'&&o.lines.some((v:any)=>v.variantId===l.variantId&&v.receivedQty>0));
       const price=prior?.lines.find((v:any)=>v.variantId===l.variantId)?.unitCost;
       return <tr key={l.id}><td>{l.skuSnapshot}</td><td>{l.quantity}</td><td>{l.estimatedUnitCost}</td>
        <td>{price!=null?'PKR '+price+' ('+(Number(l.estimatedUnitCost)-Number(price)).toFixed(2)+' difference)':'—'}</td>
        <td><input style={field} aria-label={'Supplier article for '+l.skuSnapshot} maxLength={80}
         placeholder={prior?.procurementExecution?.commercialSnapshot?.supplierArticles?.[l.variantId]??''}
         value={articles[l.variantId]??''} onChange={e=>setArticles({...articles,[l.variantId]:e.target.value})}/></td></tr>;
      })}</tbody>
     </table></div>
    </details>
    <h4>Approved quantities and purchase units</h4>

    {requisition.cartonPlan
     ?<>
      <CartonPlanSummary plan={requisition.cartonPlan}/>
      <p style={{color:'#64748b'}}>
       The approved carton composition and quantities
       are fixed. Pricing follows the selected method.
      </p>
     </>
     :<>


    <div style={{overflowX:'auto'}}>
     <table style={{
      width:'100%',
      borderCollapse:'collapse',
      fontSize:13
     }}>
      <thead>
       <tr>
        {[
         'SKU','Product','Size',
         'Approved base units',
         'Purchase unit','Number of packs'
        ].map(label=>
         <th key={label} style={{
          textAlign:'left',padding:10
         }}>{label}</th>
        )}
       </tr>
      </thead>

      <tbody>
       {lines.map(line=>
        <tr key={line.id}>

         <td style={{padding:10}}>
          {line.skuSnapshot??line.variantId}
         </td>

         <td>{line.productSnapshot}</td>
         <td>{line.sizeSnapshot}</td>
         <td>{line.quantity}</td>

         <td style={{padding:10}}>
          <select style={field}
           value={unitSelections[line.variantId]??''}
           onChange={e=>setUnitSelections(old=>({
            ...old,[line.variantId]:e.target.value
           }))}
          >
           <option value="">Base unit / assortment</option>
           {conversions.filter(row=>
            row.variantId===line.variantId
           ).map(row=>
            <option key={row.id} value={row.id}>
             {row.unit?.name??row.unit?.code}
             {' ('}{row.baseQuantity}{' base units)'}
            </option>
           )}
          </select>
         </td>

         <td style={{padding:10}}>
          <input style={field}
           type="number"
           min={1}
           disabled={!unitSelections[line.variantId]}
           value={unitQuantities[line.variantId]??''}
           onChange={e=>setUnitQuantities(old=>({
            ...old,[line.variantId]:e.target.value
           }))}
          />
         </td>

        </tr>
       )}
      </tbody>
     </table>
    </div>

    <h4>Full cartons and assortments</h4>

    <button type="button"
     style={{...button,marginBottom:12}}
     disabled={busy}
     onClick={()=>{
      setPacks({});
      setUnitSelections({});
      setUnitQuantities({});
      setNotice(
       'Carton and purchase unit selections cleared. Configuration refreshed on successful reload.'
      );
      void loadConfiguration();
     }}>
     Refresh carton configurations
    </button>


    {!eligibleAssortments.length&&<p>
     No active assortment matches these requisition variants.
    </p>}

    {eligibleAssortments.map(row=>
     <div key={row.id} style={{
      ...panel,
      background:'#f8fafc',
      padding:14
     }}>

      <strong>
       {row.code} - {row.name}
      </strong>

      <p>
       {row.product?.title}
       {' / Minimum packs: '}{row.minimumPacks}
      </p>

      <p>
       {row.lines.map((line:any)=>
        (line.variant?.sku??line.variantId)+
        ' x '+line.quantity
       ).join(' | ')}
      </p>

      <label>
       Number of complete packs
       <input style={field}
        type="number"
        min={0}
        value={packs[row.id]??'0'}
        onChange={e=>setPacks(old=>({
         ...old,[row.id]:e.target.value
        }))}
       />
      </label>

     </div>
    )}

    <p style={{color:'#64748b'}}>
     Combined carton quantities cannot exceed approved
     SKU quantities. Remaining quantities use base units.
     Pricing follows the selected method.
    </p>

    </>}

    <button style={button}
     disabled={busy||(direct?!routine||!requisition.supplierId:!contractId)}
     onClick={()=>void convert()}
    >{busy?'Processing...':needsOwner?'Prepare for owner review':delivery==='PREPARE'?'Create purchase order':'Create and review before issue'}</button>

   </>}

  </fieldset>

  <button style={{
   ...button,
   background:'#475569',
   marginTop:12
  }}
   disabled={busy}
   onClick={()=>void loadConfiguration()}
  >Refresh purchase configuration</button>

 </section></RecordWorkspace></>;
}
