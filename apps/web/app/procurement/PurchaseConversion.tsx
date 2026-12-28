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
 requests:any[];
 contracts:any[];
 roles:string[];
};

export default function PurchaseConversion({
 requests,contracts,roles
}:Props){

 const allowed=roles.some(role=>[
  'SUPER_ADMIN',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER'
 ].includes(role));

 const [requestId,setRequestId]=useState('');
 const [contractId,setContractId]=useState('');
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

   if(!requisition||!contractId){
    throw new Error(
     'Select an approved requisition and active contract.'
    );
   }

   if(reason.trim().length<5){
    throw new Error(
     'Enter a conversion reason of at least five characters.'
    );
   }

   if(!eligibleContracts.some(row=>row.id===contractId)){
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

   const payload={
    contractId,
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

   await api('convert/'+requisition.id,{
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

   setNotice(
    'Purchase order created. Open Purchase execution and refresh to review and approve it.'
   );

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
   Create a controlled purchase order using approved
   quantities and an active supplier rate contract.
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

    <label>
     Active supplier contract
     <select style={field}
      value={contractId}
      onChange={e=>setContractId(e.target.value)}
     >
      <option value="">Select contract</option>
      {eligibleContracts.map(row=>
       <option key={row.id} value={row.id}>
        {row.code} - {row.title}
        {' / '}{row.supplier?.name}
       </option>
      )}
     </select>
    </label>

    <label>
     Business reason
     <input style={field}
      value={reason}
      onChange={e=>setReason(e.target.value)}
     />
    </label>

   </div>

   {requisition&&<>

    <h4>Approved quantities and purchase units</h4>

    {requisition.cartonPlan
     ?<>
      <CartonPlanSummary plan={requisition.cartonPlan}/>
      <p style={{color:'#64748b'}}>
       The approved carton composition and quantities
       are fixed. The supplier contract determines
       actual purchase prices.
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
     Contract pricing and eligibility remain authoritative.
    </p>

    </>}

    <button style={button}
     disabled={busy||!contractId}
     onClick={()=>void convert()}
    >{busy?'Processing...':'Create purchase order'}</button>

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
