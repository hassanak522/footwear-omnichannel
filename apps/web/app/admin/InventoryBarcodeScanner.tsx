'use client';
/* R14D2_SCAN_INTEGRATION */

import {useRef,useState} from 'react';

type BarcodeVariant={
 id:string;
 barcode?:string|null;
 sku?:string|null;
 title?:string;
 active?:boolean;
};

export default function InventoryBarcodeScanner({
 variants,
 onMatch,
 disabled=false,
 label='Scan product barcode'
}:{
 variants:BarcodeVariant[];
 onMatch:(variant:BarcodeVariant)=>void|string;
 disabled?:boolean;
 label?:string;
}){

 const [value,setValue]=useState('');
 const [message,setMessage]=useState('');
 const [failed,setFailed]=useState(false);
 const input=useRef<HTMLInputElement>(null);

 function scan(){

  if(disabled)return;

  const code=value.trim().toLowerCase();

  if(!code)return;

  const matches=variants.filter(v=>
   typeof v.barcode==='string'&&
   v.barcode.trim().toLowerCase()===code
  );

  if(matches.length!==1){

   setFailed(true);

   setMessage(
    matches.length>1
     ?'Ambiguous barcode. Contact HQ.'
     :'Barcode not found in the available products.'
   );

   input.current?.select();

   return;
  }

  const variant=matches[0];

  if(variant.active===false){

   setFailed(true);
   setMessage('This product variant is inactive.');
   return;

  }

  const result=onMatch(variant);

  if(typeof result==='string'){

   setFailed(true);
   setMessage(result);
   input.current?.select();

   return;
  }

  setFailed(false);

  setMessage(
   'Selected: '+(variant.sku||variant.title||variant.id)
  );

  setValue('');
  input.current?.focus();

 }

 return <div style={{
  border:'1px solid #cbd5e1',
  borderRadius:8,
  padding:12,
  margin:'8px 0'
 }}>

  <label>
   {label}

   <div style={{
    display:'flex',
    gap:8,
    marginTop:6
   }}>

    <input
     ref={input}
     value={value}
     disabled={disabled}
     autoComplete="off"
     spellCheck={false}
     placeholder="Scan barcode or enter manually"
     onChange={e=>setValue(e.target.value)}
     onKeyDown={e=>{
      if(e.key==='Enter'){
       e.preventDefault();
       e.stopPropagation();
       scan();
      }
     }}
    />

    <button
     type="button"
     disabled={disabled||!value.trim()}
     onClick={scan}
    >
     Scan
    </button>

   </div>

  </label>

  {message&&<p
   role="status"
   style={{
    fontSize:13,
    color:failed?'#b91c1c':'#15803d'
   }}
  >
   {message}
  </p>}

 </div>;

}

export function ReceiptBarcodeScanner({
 variants,
 onScan,
 disabled=false
}:{
 variants:BarcodeVariant[];
 onScan:(
  variant:BarcodeVariant,
  damaged:boolean
 )=>void|string;
 disabled?:boolean;
}){

 const [damaged,setDamaged]=useState(false);

 return <div>

  <label style={{
   display:'flex',
   alignItems:'center',
   gap:8
  }}>
   <input
    type="checkbox"
    checked={damaged}
    disabled={disabled}
    onChange={e=>setDamaged(e.target.checked)}
   />
   Scan as damaged stock
  </label>

  <InventoryBarcodeScanner
   variants={variants}
   disabled={disabled}
   label={damaged
    ?'Scan damaged product (+1)'
    :'Scan good product (+1)'}
   onMatch={variant=>onScan(variant,damaged)}
  />

 </div>;

}