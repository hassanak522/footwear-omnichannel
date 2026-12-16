'use client';

import {useState} from 'react';

import BarcodeLabelPrinter,{
 BarcodeLabel
} from '../admin/BarcodeLabelPrinter';

/*
 R14B2_PROCUREMENT_SHARED_PRINTER

 Existing procurement job records remain authoritative.
 Printing does not automatically confirm physical completion.
 The existing Confirm printed action remains responsible
 for the audited procurement job transition.
*/

export default function BarcodePrinting({
 job,
 disabled=false
}:{
 job:any;
 disabled?:boolean;
}){

 const [open,setOpen]=useState(false);
 const [error,setError]=useState('');

 const quantity=Number(job.labelQuantity);

 const validQuantity=
  Number.isSafeInteger(quantity)&&quantity>0;

 const barcode=String(job.barcodeSnapshot??'');
 const sku=String(job.skuSnapshot??'');

 const cancelled=job.status==='CANCELLED';

 function prepare(){

  setError('');

  if(cancelled){
   setError('Cancelled barcode jobs cannot be printed');
   return;
  }

  if(!validQuantity){
   setError('Invalid recorded barcode job quantity');
   return;
  }

  if(!barcode||barcode!==barcode.trim()){
   setError('Invalid recorded barcode snapshot');
   return;
  }

  setOpen(true);

 }

 const labels:BarcodeLabel[]=[{
  id:String(job.id),
  title:sku,
  sku,
  barcode,
  size:'',
  color:'',
  quantity:validQuantity?Math.min(quantity,500):1
 }];

 return <div style={{
  display:'flex',
  flexDirection:'column',
  gap:8,
  width:open?'100%':undefined
 }}>

  <button
   disabled={disabled||cancelled}
   onClick={prepare}
   style={{
    padding:'9px 13px',
    background:'#172b3a',
    color:'#fff',
    border:0,
    borderRadius:6,
    cursor:'pointer',
    fontWeight:600
   }}
  >
   {job.status==='PRINTED'
    ?'Reprint labels'
    :'Print labels'}
  </button>

  {error&&<div role="alert" style={{
   color:'#b91c1c',
   fontSize:13
  }}>
   {error}
  </div>}

  {open&&!cancelled&&validQuantity&&
   <div style={{
    width:'100%',
    minWidth:280
   }}>

    <p style={{fontSize:13}}>
     Recorded job quantity: {quantity}.
     Print up to {Math.min(quantity,500)} labels
     per batch.
    </p>

    {job.status==='PRINTED'&&
     <p style={{fontSize:13}}>
      This job is already confirmed as printed.
      Reprint only the required replacement labels.
     </p>
    }

    <BarcodeLabelPrinter
     key={String(job.id)+':'+String(job.version)}
     labels={labels}
     maxQuantity={Math.min(quantity,500)}
     initialShowPrice={false}
     onClose={()=>setOpen(false)}
    />

    {job.status==='PENDING'&&
     <p style={{fontSize:13}}>
      After physically printing all required labels,
      use the existing Confirm printed action.
     </p>
    }

   </div>
  }

 </div>;

}