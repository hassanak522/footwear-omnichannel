'use client';
import {RecordWorkspace} from '../admin/RecordWorkspace';
/* R14D3_OPERATIONAL_CONTROLS */
import InventoryBarcodeScanner from '../admin/InventoryBarcodeScanner';
import {CartonReceiptFill} from './CartonPurchase';

import React,{useState} from 'react';

const field:React.CSSProperties={
 width:'100%',
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:6,
 boxSizing:'border-box',
 marginTop:4
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:'repeat(auto-fit,minmax(190px,1fr))',
 gap:12,
 marginBottom:14
};

const panel:React.CSSProperties={
 background:'#f8fafc',
 border:'1px solid #e2e8f0',
 borderRadius:10,
 padding:18,
 marginBottom:18
};

const button:React.CSSProperties={
 background:'#0f766e',
 color:'white',
 border:0,
 borderRadius:6,
 padding:'10px 16px',
 cursor:'pointer',
 fontWeight:600
};

function Field({
 label,value,onChange,type='text'
}:{
 label:string;
 value:string;
 onChange:(v:string)=>void;
 type?:string
}){
 return <label>
  {label}
  <input
   style={field}
   type={type}
   value={value}
   onChange={e=>onChange(e.target.value)}
  />
 </label>;
}

function Select({
 label,value,onChange,options
}:{
 label:string;
 value:string;
 onChange:(v:string)=>void;
 options:{value:string;label:string}[]
}){
 return <label>
  {label}
  <select
   style={field}
   value={value}
   onChange={e=>onChange(e.target.value)}
  >
   <option value="">Select...</option>
   {options.map(option=>
    <option key={option.value} value={option.value}>
     {option.label}
    </option>
   )}
  </select>
 </label>;
}

function positiveInteger(value:string){
 const n=Number(value);

 if(!Number.isSafeInteger(n)||n<1||n>1000000){
  throw new Error('Enter a valid positive quantity.');
 }

 return n;
}

function nonNegativeInteger(value:string){
 const n=Number(value);

 if(!Number.isSafeInteger(n)||n<0||n>1000000){
  throw new Error('Enter a valid non-negative quantity.');
 }

 return n;
}

function amount(value:string,allowZero=false){
 if(!/^\d{1,10}(\.\d{1,2})?$/.test(value)){
  throw new Error('Enter a valid PKR amount.');
 }

 if(!allowZero&&Number(value)<=0){
  throw new Error('Amount must be positive.');
 }

 return value;
}

type Props={
 evidence:React.ReactNode;
 order:any;
 receipts:any[];
 catalog:any[];
 roles:string[];
 busy:boolean;
 reason:string;
 documentReference:string;
 tab:string;
 refresh:()=>Promise<void>;
};

export default function ExecutionForms({
 order,receipts,catalog,roles,busy,reason,
 documentReference,tab,refresh,evidence
}:Props){

 const [working,setWorking]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 const [quantities,setQuantities]=
  useState<Record<string,string>>({});

 const [prices,setPrices]=
  useState<Record<string,string>>({});

 const [receiptId,setReceiptId]=useState('');
 const [receiptLineId,setReceiptLineId]=useState('');

 const [accepted,setAccepted]=useState('0');
 const [rejected,setRejected]=useState('0');
 const [quarantined,setQuarantined]=useState('0');

 const [costType,setCostType]=useState('FREIGHT');
 const [costAmount,setCostAmount]=useState('');

 const [invoiceNumber,setInvoiceNumber]=useState('');
 const [invoiceDate,setInvoiceDate]=useState(
  new Date().toISOString().slice(0,10)
 );

 const [tax,setTax]=useState('0');
 const [discount,setDiscount]=useState('0');

 const [claimType,setClaimType]=useState('DEFECT');
 const [claimQuantity,setClaimQuantity]=useState('1');

 const has=(...allowed:string[])=>
  roles.some(role=>allowed.includes(role));

 const warehouse=has(
  'SUPER_ADMIN','WAREHOUSE_MANAGER'
 );

 const manager=has(
  'SUPER_ADMIN','PROCUREMENT_MANAGER'
 );

 const invoiceAccess=has(
  'SUPER_ADMIN',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER'
 );

 const claimAccess=has(
  'SUPER_ADMIN',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER',
  'WAREHOUSE_MANAGER'
 );

 const disabled=busy||working;

 const lines:any[]=order?.lines??[];

 const selectedReceipt=receipts.find(
  row=>row.id===receiptId
 );

 const selectedLine=selectedReceipt?.lines?.find(
  (row:any)=>row.id===receiptLineId
 );

 const receiptOptions=(statuses:string[])=>
  receipts.filter(row=>statuses.includes(row.status))
   .map(row=>({
    value:row.id,
    label:row.receiptNumber+' - '+row.status
   }));

 const lineOptions=(selectedReceipt?.lines??[])
  .map((line:any)=>({
   value:line.id,
   label:
    (line.orderLine?.variantId??line.orderLineId)+
    ' / Delivered: '+line.deliveredQty
  }));

 function requireReason(){
  if(reason.trim().length<5){
   throw new Error(
    'Enter a business reason of at least five characters.'
   );
  }

  return reason.trim();
 }

 function requireDocument(){
  const doc=documentReference.trim();

  if(doc.length<3||doc.length>160){
   throw new Error(
    'Enter a supporting document reference (3-160 characters).'
   );
  }

  return doc;
 }

 async function submit(
  path:string,
  payload:Record<string,unknown>,
  label:string
 ){

  const key='walkify.procurement.pending.'+path;
  const signature=JSON.stringify(payload);

  const stored=sessionStorage.getItem(key);

  let requestId:string;

  if(stored){

   const pending=JSON.parse(stored);

   if(pending.signature!==signature){
    throw new Error(
     'A different request is pending for this operation. Restore the original values and retry before submitting another transaction.'
    );
   }

   requestId=pending.requestId;

  }else{

   requestId=crypto.randomUUID();

   sessionStorage.setItem(key,JSON.stringify({
    requestId,signature
   }));
  }

  const response=await fetch(
   '/api/v1/procurement/execution/'+path,{
    method:'POST',
    credentials:'same-origin',
    cache:'no-store',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...payload,requestId})
   }
  );

  const data=await response.json();

  if(!response.ok){

   // Only explicit input/authorization rejections
   // clear the pending identifier automatically.

   if([400,401,403,404,422].includes(response.status)){
    sessionStorage.removeItem(key);
   }

   throw new Error(
    Array.isArray(data.message)
     ?data.message.join('; ')
     :data.message||'Transaction failed'
   );
  }

  sessionStorage.removeItem(key);

  setNotice(label+' recorded successfully.');

  try{
   await refresh();
  }catch{
   setNotice(
    label+' recorded. Refresh the workspace to view updated records.'
   );
  }
 }

 async function run(action:()=>Promise<void>){

  setWorking(true);
  setError('');
  setNotice('');

  try{
   await action();
  }catch(e){
   setError(
    e instanceof Error?e.message:String(e)
   );
  }finally{
   setWorking(false);
  }
 }

 function quantityRows(withPrices:boolean){

  return <div style={{overflowX:'auto'}}>
   <table style={{
    width:'100%',
    borderCollapse:'collapse',
    fontSize:13
   }}>
    <thead>
     <tr>
      <th align="left">SKU</th>
      <th align="left">Ordered</th>
      <th align="left">Received</th>
      {tab==='Receiving'&&<><th align="left">Pending QC</th><th align="left">Outstanding</th></>}
      <th align="left">Quantity</th>
      {withPrices&&<th align="left">Unit cost (PKR)</th>}
     </tr>
    </thead>

    <tbody>
     {lines.map(line=>{
      const variant=catalog.find(v=>v.id===line.variantId);
      let outstanding:number|null=null;
      if(tab==='Receiving'){
       try{outstanding=outstandingReceiptQuantity(line);}catch{/* Display reconciliation warning. */}
      }
      const pending=tab==='Receiving'?pendingReceiptQuantity(line):0;
      return <tr key={line.id}>
       <td style={{padding:8}}>
        {line.procurementTerms?.skuSnapshot??variant?.sku??line.variantId}
        {variant&&<div style={{fontSize:12,color:'#64748b'}}>{[variant.size,variant.color,variant.barcode].filter(Boolean).join(' / ')}</div>}
       </td>
       <td>{line.orderedQty}</td>
       <td>{line.receivedQty}</td>
       {tab==='Receiving'&&<><td>{Number.isSafeInteger(pending)&&pending>=0?pending:'Review'}</td><td>{outstanding===null?'Review required':outstanding}</td></>}
       <td style={{padding:8}}>
        <input
         type="number"
         min={0}
         max={tab==='Receiving'?Math.min(1000000,outstanding??0):1000000}
         disabled={disabled||(tab==='Receiving'&&(outstanding===null||outstanding===0))}
         step={1}
         style={field}
         value={quantities[line.id]??''}
         onChange={e=>setQuantities(old=>({
          ...old,[line.id]:e.target.value
         }))}
        />
       </td>

       {withPrices&&<td style={{padding:8}}>
        <input
         style={field}
         value={
          prices[line.id]??
          String(line.procurementTerms?.unitCostSnapshot??'')
         }
         onChange={e=>setPrices(old=>({
          ...old,[line.id]:e.target.value
         }))}
        />
       </td>}
      </tr>;
     })}
    </tbody>
   </table>
  </div>;
 }

 function pendingReceiptQuantity(line:any){
  return receipts
   .filter(r=>[
    'DRAFT','QC_PENDING','QC_COMPLETE'
   ].includes(r.status))
   .flatMap(r=>r.lines??[])
   .filter(r=>r.orderLineId===line.id)
   .reduce(
    (sum,r)=>sum+Number(r.deliveredQty),
    0
   );
 }

 function outstandingReceiptQuantity(line:any){
  const pending=pendingReceiptQuantity(line);
  const remaining=Number(line.orderedQty)-Number(line.receivedQty)-pending;

  if(
   !Number.isSafeInteger(remaining)||
   remaining<0
  ){
   throw new Error(
    'Outstanding receipt quantities require reconciliation.'
   );
  }

  return remaining;
 }

 function selectedQuantities(){

  const selected=lines
   .filter(line=>Number(quantities[line.id]??0)!==0)
   .map(line=>({
    orderLineId:line.id,
    quantity:positiveInteger(quantities[line.id])
   }));

  if(!selected.length){
   throw new Error('Enter at least one line quantity.');
  }

  if(tab==='Receiving'){

   for(const entry of selected){

    const line=lines.find(
     row=>row.id===entry.orderLineId
    );

    if(
     !line||
     entry.quantity>
      outstandingReceiptQuantity(line)
    ){
     throw new Error(
      'Delivered quantity exceeds the outstanding purchase order quantity.'
     );
    }
   }
  }

  return selected;
 }


 const [task,setTask]=useState('');
 if(!order)return null;
 const feedback=<>
  {error&&<div role="alert" style={{
   ...panel,color:'#b91c1c'
  }}>{error}</div>}

  {notice&&<div role="status" style={{
   ...panel,color:'#15803d'
  }}>{notice}</div>}
 </>;
 function launch(title:string){
  setError('');setNotice('');setTask(title);
 }
 return <>
  {!task&&feedback}
  <div style={{display:'flex',gap:8,flexWrap:'wrap',marginBottom:12}}>
  {tab==='Receiving'&&warehouse&&
   ['ISSUED','PARTIALLY_RECEIVED'].includes(
    order.procurementExecution?.status
   )&&
   <>
    <button style={button} type="button" disabled={disabled} onClick={()=>launch('Goods receipt')}>Goods receipt</button>
    <RecordWorkspace title="Goods receipt" visible={task==='Goods receipt'} busy={disabled}
     feedback={task==='Goods receipt'?feedback:null} onBack={()=>setTask('')}
     subtitle={String(order.reference??order.code??order.id)}>
     <div style={panel}>
      {evidence}
    <p className="muted">Unpack cartons, identify the actual size and color of each pair, and count against the purchase order. Previously registered receipts awaiting quality control are excluded from the outstanding quantity. Inventory is accepted only through the existing controlled receipt and quality workflow.</p>

    <CartonReceiptFill
     order={order}
     receipts={receipts}
     disabled={disabled}
     onFill={setQuantities}
    />

    <p>
     Enter physically delivered quantities.
     Quality inspection is recorded separately.
    </p>

     <InventoryBarcodeScanner
      variants={catalog
       .filter(v=>typeof v.id==='string')
       .map(v=>({
        id:v.id,
        barcode:typeof v.barcode==='string'?v.barcode:undefined,
        sku:typeof v.sku==='string'?v.sku:undefined,
        active:v.active!==false
       }))}
      disabled={disabled}
      label="Scan physically delivered product (+1)"
      onMatch={variant=>{

       const matches=lines.filter(
        line=>line.variantId===variant.id
       );

       if(matches.length!==1){
        return matches.length
         ?'Multiple matching order lines. Select quantities manually.'
         :'Product does not belong to this purchase order.';
       }

       const line=matches[0];

       const pending=receipts
        .filter(r=>['DRAFT','QC_PENDING','QC_COMPLETE'].includes(r.status))
        .flatMap(r=>r.lines??[])
        .filter(r=>r.orderLineId===line.id)
        .reduce((sum,r)=>sum+Number(r.deliveredQty),0);

       const remaining=
        Number(line.orderedQty)-
        Number(line.receivedQty)-pending;

       const current=Number(quantities[line.id]??0);

       if(
        !Number.isSafeInteger(remaining)||
        !Number.isSafeInteger(current)||
        current<0||
        current>=remaining||
        current>=1000000
       ){
        return 'Outstanding receipt quantity reached or invalid.';
       }

       setQuantities(old=>{

        const latest=Number(old[line.id]??0);

        if(
         !Number.isSafeInteger(latest)||
         latest<0||
         latest>=remaining||
         latest>=1000000
        )return old;

        return {...old,[line.id]:String(latest+1)};

       });

      }}
     />

     <p style={{fontSize:12,color:'#64748b'}}>
      Scanning records delivered units only.
      Acceptance, rejection and quarantine remain subject
      to the existing quality inspection workflow.
     </p>

     {quantityRows(false)}

    <button
     style={button}
     disabled={disabled}
     onClick={()=>void run(async()=>{

      const payload={
       supplierDocument:requireDocument(),
       notes:requireReason(),
       lines:selectedQuantities().map(line=>({
        orderLineId:line.orderLineId,
        deliveredQty:line.quantity
       }))
      };

      if(!window.confirm('Register this goods receipt?')){
       return;
      }

      await submit(
       'orders/'+order.id+'/receipts',
       payload,
       'Goods receipt'
      );

      setQuantities({});
     })}
    >Create goods receipt</button>

   </div>
    </RecordWorkspace>
   </>}
  {tab==='Receiving'&&warehouse&&
   <>
    <button style={button} type="button" disabled={disabled} onClick={()=>launch('Quality inspection')}>Quality inspection</button>
    <RecordWorkspace title="Quality inspection" visible={task==='Quality inspection'} busy={disabled}
     feedback={task==='Quality inspection'?feedback:null} onBack={()=>setTask('')}
     subtitle={String(order.reference??order.code??order.id)}>
     <div style={panel}>
      {evidence}

    <div style={grid}>

     <Select
      label="Receipt awaiting inspection"
      value={receiptId}
      options={receiptOptions(['QC_PENDING'])}
      onChange={v=>{
       setReceiptId(v);
       setReceiptLineId('');
      }}
     />

     <Select
      label="Receipt line"
      value={receiptLineId}
      options={lineOptions}
      onChange={v=>{
       setReceiptLineId(v);
       setAccepted('0');
       setRejected('0');
       setQuarantined('0');
      }}
     />

     <Field
      label="Accepted quantity"
      type="number"
      value={accepted}
      onChange={setAccepted}
     />

     <Field
      label="Rejected quantity"
      type="number"
      value={rejected}
      onChange={setRejected}
     />

     <Field
      label="Quarantined quantity"
      type="number"
      value={quarantined}
      onChange={setQuarantined}
     />

    </div>

    {selectedLine&&<p>
     Delivered quantity: {selectedLine.deliveredQty}
    </p>}

    <button
     style={button}
     disabled={disabled||!selectedLine}
     onClick={()=>void run(async()=>{

      const acceptedQty=nonNegativeInteger(accepted);
      const rejectedQty=nonNegativeInteger(rejected);
      const quarantinedQty=nonNegativeInteger(quarantined);

      if(
       acceptedQty+rejectedQty+quarantinedQty
        !==selectedLine.deliveredQty
      ){
       throw new Error(
        'Quality quantities must equal delivered quantity.'
       );
      }

      await submit(
       'receipts/'+receiptId+'/quality',{
        receiptLineId,
        acceptedQty,
        rejectedQty,
        quarantinedQty,
        reason:requireReason()
       },
       'Quality inspection'
      );

      setReceiptLineId('');
     })}
    >Record inspection</button>

   </div>
    </RecordWorkspace>
   </>}
  {tab==='Receiving'&&manager&&
   <>
    <button style={button} type="button" disabled={disabled} onClick={()=>launch('Landed cost')}>Landed cost</button>
    <RecordWorkspace title="Landed cost" visible={task==='Landed cost'} busy={disabled}
     feedback={task==='Landed cost'?feedback:null} onBack={()=>setTask('')}
     subtitle={String(order.reference??order.code??order.id)}>
     <div style={panel}>
      {evidence}

    <div style={grid}>

     <Select
      label="Unposted goods receipt"
      value={receiptId}
      options={receiptOptions([
       'QC_PENDING','QC_COMPLETE'
      ])}
      onChange={v=>{
       setReceiptId(v);
       setReceiptLineId('');
      }}
     />

     <Select
      label="Cost category"
      value={costType}
      options={[
       'FREIGHT','CUSTOMS','LOADING',
       'INSURANCE','PACKAGING','HANDLING','OTHER'
      ].map(value=>({value,label:value}))}
      onChange={setCostType}
     />

     <Field
      label="Cost amount (PKR)"
      value={costAmount}
      onChange={setCostAmount}
     />

    </div>

    <button
     style={button}
     disabled={disabled||!receiptId}
     onClick={()=>void run(async()=>{

      await submit(
       'receipts/'+receiptId+'/landed-costs',{
        type:costType,
        amount:amount(costAmount),
        documentRef:requireDocument(),
        description:requireReason()
       },
       'Landed cost'
      );

      setCostAmount('');
     })}
    >Register landed cost</button>

   </div>
    </RecordWorkspace>
   </>}
  {tab==='Invoices'&&invoiceAccess&&
   ['ISSUED','PARTIALLY_RECEIVED','RECEIVED']
    .includes(order.procurementExecution?.status)&&
   <>
    <button style={button} type="button" disabled={disabled} onClick={()=>launch('Supplier invoice')}>Supplier invoice</button>
    <RecordWorkspace title="Supplier invoice" visible={task==='Supplier invoice'} busy={disabled}
     feedback={task==='Supplier invoice'?feedback:null} onBack={()=>setTask('')}
     subtitle={String(order.reference??order.code??order.id)}>
     <div style={panel}>
      {evidence}

    <div style={grid}>

     <Field
      label="Supplier invoice number"
      value={invoiceNumber}
      onChange={setInvoiceNumber}
     />

     <Field
      label="Invoice date"
      type="date"
      value={invoiceDate}
      onChange={setInvoiceDate}
     />

     <Field
      label="Tax amount (PKR)"
      value={tax}
      onChange={setTax}
     />

     <Field
      label="Discount amount (PKR)"
      value={discount}
      onChange={setDiscount}
     />

    </div>

    {quantityRows(true)}

    <p>
     Invoice registration does not authorize payment.
     Matching and financial approval remain separate.
    </p>

    <button
     style={button}
     disabled={disabled}
     onClick={()=>void run(async()=>{

      if(!invoiceNumber.trim()||!invoiceDate){
       throw new Error(
        'Invoice number and date are required.'
       );
      }

      const invoiceLines=selectedQuantities()
       .map(row=>{

        const line=lines.find(
         item=>item.id===row.orderLineId
        );

        return {
         ...row,
         unitCost:amount(
          prices[row.orderLineId]??
          String(line.procurementTerms?.unitCostSnapshot??'')
         )
        };
       });

      await submit(
       'orders/'+order.id+'/invoices',{
        invoiceNumber:invoiceNumber.trim(),
        invoiceDate,
        documentReference:requireDocument(),
        taxTotal:amount(tax,true),
        discountTotal:amount(discount,true),
        lines:invoiceLines
       },
       'Supplier invoice'
      );

      setInvoiceNumber('');
      setQuantities({});
      setPrices({});
      setTax('0');
      setDiscount('0');
     })}
    >Register invoice</button>

   </div>
    </RecordWorkspace>
   </>}
  {tab==='Claims and returns'&&claimAccess&&
   <>
    <button style={button} type="button" disabled={disabled} onClick={()=>launch('Rejected-goods claim')}>Rejected-goods claim</button>
    <RecordWorkspace title="Rejected-goods claim" visible={task==='Rejected-goods claim'} busy={disabled}
     feedback={task==='Rejected-goods claim'?feedback:null} onBack={()=>setTask('')}
     subtitle={String(order.reference??order.code??order.id)}>
     <div style={panel}>
      {evidence}

    <div style={grid}>

     <Select
      label="Posted goods receipt"
      value={receiptId}
      options={receiptOptions(['POSTED'])}
      onChange={v=>{
       setReceiptId(v);
       setReceiptLineId('');
      }}
     />

     <Select
      label="Receipt line"
      value={receiptLineId}
      options={lineOptions}
      onChange={setReceiptLineId}
     />

     <Select
      label="Claim type"
      value={claimType}
      options={[
       {value:'DEFECT',label:'Defective goods'},
       {value:'WRONG_ITEM',label:'Incorrect goods'}
      ]}
      onChange={setClaimType}
     />

     <Field
      label="Claim quantity"
      type="number"
      value={claimQuantity}
      onChange={setClaimQuantity}
     />

    </div>

    {selectedLine&&<p>
     Original rejected quantity: {selectedLine.rejectedQty}
    </p>}

    <button
     style={button}
     disabled={disabled||!selectedLine}
     onClick={()=>void run(async()=>{

      const quantity=positiveInteger(claimQuantity);

      if(quantity>selectedLine.rejectedQty){
       throw new Error(
        'Claim exceeds original rejected quantity.'
       );
      }

      await submit(
       'orders/'+order.id+'/claims',{
        type:claimType,
        reason:requireReason(),
        lines:[{receiptLineId,quantity}]
       },
       'Rejected-goods claim'
      );

      setReceiptLineId('');
     })}
    >Register supplier claim</button>

   </div>
    </RecordWorkspace>
   </>}
  </div>
 </>;
}
