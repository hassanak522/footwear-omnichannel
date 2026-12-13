'use client';

import {useState,useRef} from 'react';

const BASE='/api/v1/hr/payroll/execution';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DIGEST=/^[0-9a-f]{64}$/i;

const categories=[
 'employment',
 'compensation',
 'attendance',
 'leave',
 'gratuity',
 'notice',
 'credit',
 'commission',
 'bonus',
 'tax'
];

type RecordData=Record<string,unknown>;

const fieldStyle={
 width:'100%',
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:7,
 boxSizing:'border-box' as const
};

const buttonStyle={
 padding:'10px 14px',
 border:'1px solid #cbd5e1',
 borderRadius:7,
 background:'#f8fafc',
 color:'#0f172a',
 cursor:'pointer'
};

function asRecord(value:unknown):RecordData{

 if(value&&typeof value==='object'&&
    !Array.isArray(value)){

  return value as RecordData;

 }

 return {};

}

function formatMoney(value:unknown){

 const raw=String(value??'');

 if(!/^-?\d+$/.test(raw))return raw;

 const negative=raw.startsWith('-');

 const digits=(negative?raw.slice(1):raw)
  .replace(/^0+(?=\d)/,'')
  .padStart(3,'0');

 return 'PKR '+(negative?'-':'')+
  digits.slice(0,-2).replace(
   /\B(?=(\d{3})+(?!\d))/g,','
  )+'.'+digits.slice(-2);

}

function Evidence({
 value
}:{
 value:unknown;
}){

 const record=asRecord(value);

 return <div>

  <div style={{
   display:'flex',
   flexWrap:'wrap',
   gap:12
  }}>

   {['grossPaisa','deductionPaisa','netPaisa']
    .filter(key=>record[key]!==undefined)
    .map(key=>

     <div key={key} style={{
      padding:14,
      border:'1px solid #e2e8f0',
      borderRadius:8,
      flex:'1 1 180px'
     }}>

      <div style={{color:'#64748b'}}>
       {key==='grossPaisa'
        ?'Gross entitlement'
        :key==='deductionPaisa'
         ?'Deductions'
         :'Net settlement'}
      </div>

      <strong style={{fontSize:20}}>
       {formatMoney(record[key])}
      </strong>

     </div>

   )}

  </div>

  <details style={{marginTop:12}}>

   <summary>Complete backend evidence</summary>

   <pre style={{
    whiteSpace:'pre-wrap',
    overflowWrap:'anywhere',
    maxHeight:500,
    overflow:'auto'
   }}>

    {JSON.stringify(value,null,2)}

   </pre>

  </details>

 </div>;

}

export default function SettlementVerificationWorkspace({
 token
}:{
 token:string;
}){

 const [caseId,setCaseId]=useState('');

 const [verificationId,setVerificationId]=useState('');

 const [digest,setDigest]=useState('');

 const [calculation,setCalculation]=useState('{}');

 const [previewInput,setPreviewInput]=useState('');

 const [previewCaseId,setPreviewCaseId]=useState('');

 const [preview,setPreview]=useState<unknown>(null);

 const [register,setRegister]=useState<RecordData[]>([]);

 const [detail,setDetail]=useState<unknown>(null);

 const [policies,setPolicies]=useState<unknown>(null);

 const [financialEvidence,setFinancialEvidence]=
  useState<unknown>(null);

 const [decision,setDecision]=useState('REVIEWED');

 const [reason,setReason]=useState('');

 const [references,setReferences]=useState<
  Record<string,string>
 >({});

 const [confirmed,setConfirmed]=useState(false);

 const [prepared,setPrepared]=useState(false);

 const [decided,setDecided]=useState(false);

 const [busy,setBusy]=useState(false);

 const [error,setError]=useState('');

 const [message,setMessage]=useState('');

 const [receipt,setReceipt]=useState<unknown>(null);

 const lock=useRef(false);

 async function request(
  endpoint:string,
  method:'GET'|'POST'='GET',
  payload?:RecordData
 ):Promise<unknown>{

  const headers:Record<string,string>={
   Accept:'application/json'
  };

  if(token.trim()){

   headers.Authorization='Bearer '+token.trim();

  }

  if(method==='POST'){

   headers['Content-Type']='application/json';

  }

  const response=await fetch(
   BASE+'/'+endpoint,
   {
    method,
    headers,
    credentials:'same-origin',
    cache:'no-store',
    ...(method==='POST'
     ?{body:JSON.stringify(payload)}
     :{})
   }
  );

  const raw=await response.text();

  let data:unknown;

  try{

   data=JSON.parse(raw);

  }catch{

   throw new Error(
    'Unexpected API response. Verify the record before retrying.'
   );

  }

  if(!response.ok){

   const record=asRecord(data);

   const description=Array.isArray(record.message)
    ?record.message.join('; ')
    :String(record.message||'');

   throw new Error(
    description||'API request failed: '+response.status
   );

  }

  return data;

 }

 async function perform(
  action:()=>Promise<void>
 ){

  if(lock.current)return;

  lock.current=true;

  setBusy(true);

  setError('');

  setMessage('');

  try{

   await action();

  }catch(cause){

   setError(
    cause instanceof Error
     ?cause.message
     :'Operation could not be confirmed.'
   );

  }finally{

   setBusy(false);

   lock.current=false;

  }

 }

 function requireId(value:string,label:string){

  const id=value.trim();

  if(!UUID.test(id)){

   throw new Error(label+' must be a valid UUID.');

  }

  return id;

 }

 function parseCalculation():RecordData{

  const input:unknown=JSON.parse(calculation);

  if(!input||typeof input!=='object'||
     Array.isArray(input)){

   throw new Error(
    'Calculation input must be a JSON object.'
   );

  }

  return asRecord(input);

 }

 function clearPreview(){

  setPreview(null);

  setPreviewInput('');

  setPreviewCaseId('');

  setPrepared(false);

  setConfirmed(false);

 }

 function clearReview(){

  setDetail(null);

  setDigest('');

  setDecided(false);

  setConfirmed(false);

  setReferences({});

  setReason('');

  setReceipt(null);

 }

 async function loadRegister(){

  const id=requireId(caseId,'Settlement case ID');

  const data=await request(
   'settlement-verifications?settlementCaseId='+
    encodeURIComponent(id)
  );

  const rows=asRecord(data).rows;

  setRegister(
   Array.isArray(rows)
    ?rows.map(asRecord)
    :[]
  );

 }

 async function loadDetail(id:string){

  const validId=requireId(id,'Verification ID');

  clearReview();

  setVerificationId(validId);

  const data=await request(
   'settlement-verification-detail?verificationId='+
    encodeURIComponent(validId)
  );

  const record=asRecord(data);

  const verification=asRecord(record.verification);

  const storedDigest=String(
   verification.calculationDigest||
   record.calculationDigest||
   ''
  );

  setDetail(data);

  setDigest(
   DIGEST.test(storedDigest)
    ?storedDigest
    :''
  );

  setMessage('Verification evidence loaded.');

 }

 async function calculate(){

  const id=requireId(caseId,'Settlement case ID');

  const input=parseCalculation();

  clearPreview();

  const data=await request(
   'settlement-calculation',
   'POST',
   {
    ...input,
    settlementCaseId:id
   }
  );

  setPreview(data);

  setPreviewInput(calculation);

  setPreviewCaseId(id);

  setMessage(
   'Calculation completed. This is not financial authorization.'
  );

 }

 async function prepare(){

  const id=requireId(caseId,'Settlement case ID');

  if(!preview||
     previewInput!==calculation||
     previewCaseId!==id){

   throw new Error(
    'Calculate the current settlement before preparing verification.'
   );

  }

  if(prepared){

   throw new Error('Verification already prepared.');

  }

  if(!window.confirm(
   'Create a settlement verification record for independent review?'
  ))return;

  const data=await request(
   'settlement-verifications',
   'POST',
   {
    settlementCaseId:id,
    calculation:parseCalculation()
   }
  );

  setPrepared(true);

  setReceipt(data);

  const verification=asRecord(
   asRecord(data).verification
  );

  const createdId=String(verification.id||'');

  if(UUID.test(createdId)){

   setVerificationId(createdId);

  }

  setMessage(
   'Verification preparation recorded. Financial approval remains disabled.'
  );

 }

 async function review(){

  const id=requireId(
   verificationId,
   'Verification ID'
  );

  if(!detail){

   throw new Error(
    'Load the verification evidence before reviewing.'
   );

  }

  if(decided){

   throw new Error('Decision already recorded.');

  }

  if(!confirmed){

   throw new Error(
    'Confirm that the verification evidence has been reviewed.'
   );

  }

  if(reason.trim().length<5||
     reason.trim().length>2000){

   throw new Error(
    'Reason must contain 5 to 2000 characters.'
   );

  }

  const payload:RecordData={
   verificationId:id,
   decision,
   reason:reason.trim()
  };

  if(decision==='REVIEWED'){

   if(!DIGEST.test(digest)){

    throw new Error(
     'A valid calculation digest is required.'
    );

   }

   const documentaryReferences:
    Record<string,string>={};

   for(const category of categories){

    const reference=(
     references[category]||''
    ).trim();

    if(reference.length<5||
       reference.length>500){

     throw new Error(
      category+': reference must contain 5 to 500 characters.'
     );

    }

    documentaryReferences[category]=reference;

   }

   payload.calculationDigest=digest;

   payload.documentaryReferences=
    documentaryReferences;

  }

  const data=await request(
   'settlement-verification-decisions',
   'POST',
   payload
  );

  setDecided(true);

  setConfirmed(false);

  setReceipt(data);

  setMessage(
   'Independent verification decision recorded.'
  );

 }

 return <section style={{
  background:'#fff',
  border:'1px solid #e2e8f0',
  borderRadius:12,
  padding:20,
  display:'grid',
  gap:16
 }}>

  <h2 style={{fontSize:22}}>
   Settlement calculation and verification
  </h2>

  <p style={{color:'#64748b'}}>
   Calculate settlement entitlements, prepare
   verification records and independently review
   supporting evidence.
  </p>

  <p style={{
   background:'#fffbeb',
   color:'#92400e',
   padding:12,
   borderRadius:7
  }}>
   Verification is documentary review only.
   It does not authorize settlement payments,
   accounting posting or financial execution.
  </p>

  <label>

   Settlement case ID

   <input
    style={fieldStyle}
    value={caseId}
    disabled={busy}
    onChange={event=>{

     setCaseId(event.target.value);

     clearPreview();

     clearReview();

     setVerificationId('');

     setRegister([]);

     setFinancialEvidence(null);

    }}
   />

  </label>

  <div style={{
   display:'flex',
   flexWrap:'wrap',
   gap:8
  }}>

   <button
    type="button"
    style={buttonStyle}
    disabled={busy}
    onClick={()=>perform(async()=>{

     setPolicies(await request(
      'settlement-policies'
     ));

    })}
   >

    Load settlement policies

   </button>

   <button
    type="button"
    style={buttonStyle}
    disabled={busy}
    onClick={()=>perform(async()=>{

     const id=requireId(caseId,'Settlement case ID');

     setFinancialEvidence(await request(
      'settlement-financial-evidence?settlementCaseId='+
       encodeURIComponent(id)
     ));

    })}
   >

    Load financial evidence

   </button>

   <button
    type="button"
    style={buttonStyle}
    disabled={busy}
    onClick={()=>perform(loadRegister)}
   >

    Load verification records

   </button>

  </div>

  {policies!==null&&<details>

   <summary>Settlement policies</summary>

   <Evidence value={policies}/>

  </details>}

  {financialEvidence!==null&&<details>

   <summary>Settlement financial evidence</summary>

   <Evidence value={financialEvidence}/>

  </details>}

  <div style={{
   border:'1px solid #e2e8f0',
   borderRadius:8,
   padding:14,
   display:'grid',
   gap:12
  }}>

   <h3>1. Calculate and prepare verification</h3>

   <p style={{fontSize:13,color:'#64748b'}}>
    Enter the existing settlement calculation input
    as a JSON object. The backend validates the
    approved policy, dates, amounts and entitlement
    evidence.
   </p>

   <textarea
    rows={14}
    spellCheck={false}
    style={{
     ...fieldStyle,
     fontFamily:'monospace'
    }}
    disabled={busy}
    value={calculation}
    onChange={event=>{

     setCalculation(event.target.value);

     clearPreview();

    }}
   />

   <button
    type="button"
    style={buttonStyle}
    disabled={busy}
    onClick={()=>perform(calculate)}
   >

    Calculate settlement

   </button>

   {preview!==null&&<Evidence value={preview}/>}

   <button
    type="button"
    style={{
     ...buttonStyle,
     background:'#0f172a',
     color:'#fff'
    }}
    disabled={busy||!preview||prepared}
    onClick={()=>perform(prepare)}
   >

    {prepared
     ?'Verification prepared'
     :'Prepare verification record'}

   </button>

  </div>

  <div style={{
   border:'1px solid #e2e8f0',
   borderRadius:8,
   padding:14,
   display:'grid',
   gap:12
  }}>

   <h3>2. Select verification record</h3>

   {register.length>0&&<label>

    Available verification records

    <select
     style={fieldStyle}
     disabled={busy}
     value={verificationId}
     onChange={event=>{

      const id=event.target.value;

      clearReview();

      setVerificationId(id);

     }}
    >

     <option value="">Select verification</option>

     {register.map((record,index)=>{

      const id=String(
       record.id||record.verificationId||''
      );

      if(!UUID.test(id))return null;

      return <option key={id+'-'+index} value={id}>

       Version {String(record.version||'')}
       {' - '}
       {String(record.status||'Recorded')}
       {' - '}
       {id}

      </option>;

     })}

    </select>

   </label>}

   <label>

    Verification ID

    <input
     style={fieldStyle}
     value={verificationId}
     disabled={busy}
     onChange={event=>{

      clearReview();

      setVerificationId(event.target.value);

     }}
    />

   </label>

   <button
    type="button"
    style={buttonStyle}
    disabled={busy}
    onClick={()=>perform(
     ()=>loadDetail(verificationId)
    )}
   >

    Load selected verification

   </button>

   {detail!==null&&<Evidence value={detail}/>}

  </div>

  {detail!==null&&<div style={{
   border:'1px solid #e2e8f0',
   borderRadius:8,
   padding:14,
   display:'grid',
   gap:12
  }}>

   <h3>3. Independent verification review</h3>

   <label>

    Decision

    <select
     style={fieldStyle}
     value={decision}
     disabled={busy||decided}
     onChange={event=>{

      setDecision(event.target.value);

      setConfirmed(false);

     }}
    >

     <option value="REVIEWED">Reviewed</option>

     <option value="REJECTED">Rejected</option>

    </select>

   </label>

   {decision==='REVIEWED'&&<>

    <label>

     Calculation digest

     <input
      style={fieldStyle}
      value={digest}
      readOnly
     />

    </label>

    {!digest&&<p role="alert">
     The calculation digest was not found in
     the verification response. Review cannot proceed.
    </p>}

    {categories.map(category=>

     <label key={category}>

      {category.charAt(0).toUpperCase()+
       category.slice(1)} documentary reference

      <input
       style={fieldStyle}
       maxLength={500}
       disabled={busy||decided}
       value={references[category]||''}
       onChange={event=>{

        setReferences(previous=>({
         ...previous,
         [category]:event.target.value
        }));

        setConfirmed(false);

       }}
      />

     </label>

    )}

   </>}

   <label>

    Decision reason

    <textarea
     style={fieldStyle}
     rows={4}
     maxLength={2000}
     value={reason}
     disabled={busy||decided}
     onChange={event=>{

      setReason(event.target.value);

      setConfirmed(false);

     }}
    />

   </label>

   <label style={{
    display:'flex',
    gap:8,
    alignItems:'flex-start'
   }}>

    <input
     type="checkbox"
     checked={confirmed}
     disabled={busy||decided}
     onChange={event=>
      setConfirmed(event.target.checked)
     }
    />

    I have reviewed the verification evidence
    and confirm this independent decision.

   </label>

   <button
    type="button"
    style={{
     ...buttonStyle,
     background:'#0f172a',
     color:'#fff'
    }}
    disabled={
     busy||decided||!confirmed||
     (decision==='REVIEWED'&&!digest)
    }
    onClick={()=>perform(review)}
   >

    {decided
     ?'Decision recorded'
     :'Record verification decision'}

   </button>

  </div>}

  {busy&&<p role="status">Processing request...</p>}

  {error&&<p role="alert" style={{
   background:'#fef2f2',
   color:'#991b1b',
   padding:12
  }}>

   {error}

  </p>}

  {message&&<p role="status">

   {message}

  </p>}

  {receipt!==null&&<details>

   <summary>Operation receipt</summary>

   <Evidence value={receipt}/>

  </details>}

 </section>;

}
