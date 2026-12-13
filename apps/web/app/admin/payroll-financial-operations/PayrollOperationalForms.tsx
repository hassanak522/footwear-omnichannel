'use client';

import {useState} from 'react';
import type {FormEvent} from 'react';

type Field={
 name:string;
 label:string;
 kind:'uuid'|'text'|'textarea'|'digest'|'select';
 options?:string[];
};

type Operation={
 title:string;
 endpoint:string;
 description:string;
 fields:Field[];
};

const reasonField:Field={
 name:'reason',
 label:'Reason and supporting explanation',
 kind:'textarea'
};

const digestField:Field={
 name:'calculationDigest',
 label:'Calculation digest',
 kind:'digest'
};

const categories=[
 'EMPLOYMENT',
 'COMPENSATION',
 'OUTSTANDING_SALARY',
 'LEAVE_ENCASHMENT',
 'GRATUITY',
 'NOTICE',
 'COMMISSION',
 'BONUS',
 'CREDIT_RECOVERY',
 'INCOME_TAX'
];

const operations:Operation[]=[

 {
  title:'Submit payroll run',
  endpoint:'submissions',
  description:'Submit an existing sealed payroll run for independent review.',
  fields:[
   {name:'runId',label:'Payroll run ID',kind:'uuid'},
   reasonField
  ]
 },

 {
  title:'Review payroll submission',
  endpoint:'reviews',
  description:'Approve or reject a submitted payroll run. This does not authorize salary payments.',
  fields:[
   {
    name:'submissionId',
    label:'Submission ID',
    kind:'uuid'
   },
   {
    name:'decision',
    label:'Review decision',
    kind:'select',
    options:['APPROVED','REJECTED']
   },
   reasonField
  ]
 },

 {
  title:'Prepare settlement certification',
  endpoint:'settlement-certifications',
  description:'Record documentary evidence for all settlement entitlement categories.',
  fields:[
   {
    name:'verificationId',
    label:'Settlement verification ID',
    kind:'uuid'
   },
   {
    name:'locationId',
    label:'Accounting location ID',
    kind:'uuid'
   },
   digestField,
   reasonField
  ]
 },

 {
  title:'Review settlement certification',
  endpoint:'settlement-certification-decisions',
  description:'Independently review documentary certification. Financial approval remains disabled.',
  fields:[
   {
    name:'certificationId',
    label:'Certification ID',
    kind:'uuid'
   },
   {
    name:'evidenceDigest',
    label:'Evidence digest',
    kind:'digest'
   },
   {
    name:'decision',
    label:'Certification decision',
    kind:'select',
    options:['REVIEWED','REJECTED']
   },
   reasonField
  ]
 },

 {
  title:'Prepare settlement credit allocation',
  endpoint:'settlement-credit-allocations',
  description:'Allocate the calculated credit deduction against funded employee credit agreements.',
  fields:[
   {
    name:'verificationId',
    label:'Settlement verification ID',
    kind:'uuid'
   },
   digestField,
   reasonField
  ]
 },

 {
  title:'Review settlement credit allocation',
  endpoint:'settlement-credit-allocation-decisions',
  description:'Independently approve or reject the proposed credit allocation.',
  fields:[
   {
    name:'allocationId',
    label:'Allocation ID',
    kind:'uuid'
   },
   {
    name:'decision',
    label:'Allocation decision',
    kind:'select',
    options:['APPROVED','REJECTED']
   },
   reasonField
  ]
 }

];

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DIGEST=/^[0-9a-f]{64}$/i;

const inputStyle={
 width:'100%',
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:7,
 boxSizing:'border-box' as const
};

const buttonStyle={
 border:'1px solid #cbd5e1',
 borderRadius:7,
 padding:'10px 14px',
 cursor:'pointer'
};

type CategoryEvidence={
 reference:string;
 assessment:string;
 determination:string;
};

type Allocation={
 agreementId:string;
 disbursementId:string;
 amountPaisa:string;
};

function emptyAllocation():Allocation{
 return {
  agreementId:'',
  disbursementId:'',
  amountPaisa:''
 };
}

export default function PayrollOperationalForms({
 token
}:{
 token:string;
}){

 const [index,setIndex]=useState(0);

 const [values,setValues]=useState<
  Record<string,string>
 >({});

 const [categoryEvidence,setCategoryEvidence]=useState<
  Record<string,CategoryEvidence>
 >({});

 const [allocations,setAllocations]=useState<
  Allocation[]
 >([emptyAllocation()]);

 const [busy,setBusy]=useState(false);

 const [error,setError]=useState('');

 const [result,setResult]=useState<unknown>(null);

 const [confirmed,setConfirmed]=useState(false);

 const [success,setSuccess]=useState(false);

 const operation=operations[index];

 const certification=
  operation.endpoint==='settlement-certifications';

 const allocation=
  operation.endpoint==='settlement-credit-allocations';

 function reset(){

  setValues({});
  setCategoryEvidence({});
  setAllocations([emptyAllocation()]);
  setError('');
  setResult(null);
  setConfirmed(false);
  setSuccess(false);

 }

 function change(name:string,value:string){

  setValues(previous=>({
   ...previous,
   [name]:value
  }));

  setConfirmed(false);
  setSuccess(false);
  setResult(null);

 }

 function changeCategory(
  category:string,
  field:'reference'|'assessment'|'determination',
  value:string
 ){

  setCategoryEvidence(previous=>({

   ...previous,

   [category]:{
    reference:previous[category]?.reference||'',
    assessment:previous[category]?.assessment||'',
    determination:
     previous[category]?.determination||'',
    [field]:value
   }

  }));

  setConfirmed(false);
  setSuccess(false);
  setResult(null);

 }

 function changeAllocation(
  row:number,
  field:keyof Allocation,
  value:string
 ){

  setAllocations(previous=>previous.map(
   (item,i)=>i===row
    ?{...item,[field]:value}
    :item
  ));

  setConfirmed(false);
  setSuccess(false);
  setResult(null);

 }

 async function submit(event:FormEvent){

  event.preventDefault();

  if(busy||success)return;

  setError('');
  setResult(null);

  try{

   if(!confirmed){

    throw new Error(
     'Confirm the operation before submitting.'
    );

   }

   const payload:Record<string,unknown>={};

   for(const field of operation.fields){

    const value=(values[field.name]||'').trim();

    if(field.kind==='uuid'&&!UUID.test(value)){

     throw new Error(
      field.label+' must be a valid UUID.'
     );

    }

    if(field.kind==='digest'&&!DIGEST.test(value)){

     throw new Error(
      field.label+' must be a 64-character SHA-256 digest.'
     );

    }

    if(field.kind==='select'&&
       !field.options?.includes(value)){

     throw new Error(
      'Select a valid '+field.label+'.'
     );

    }

    if(field.name==='reason'&&
       (value.length<5||value.length>2000)){

     throw new Error(
      'Reason must contain 5 to 2000 characters.'
     );

    }

    payload[field.name]=value;

   }

   if(certification){

    const evidence:Record<string,CategoryEvidence>={};

    for(const category of categories){

     const reference=(
      categoryEvidence[category]?.reference||''
     ).trim();

     const assessment=(
      categoryEvidence[category]?.assessment||''
     ).trim();

     if(reference.length<5||reference.length>500){

      throw new Error(
       category+': reference must contain 5 to 500 characters.'
      );

     }

     if(assessment.length<10||assessment.length>2000){

      throw new Error(
       category+': assessment must contain 10 to 2000 characters.'
      );

     }

     const determination=
      categoryEvidence[category]?.determination||'';

     if(![
      'CONFIRMED',
      'NOT_APPLICABLE',
      'REJECTED'
     ].includes(determination)){

      throw new Error(
       category+': select an entitlement determination.'
      );

     }

     if(
      ['EMPLOYMENT','COMPENSATION'].includes(category)&&
      determination==='NOT_APPLICABLE'
     ){

      throw new Error(
       category+': cannot be marked not applicable.'
      );

     }

     evidence[category]={
      reference,
      assessment,
      determination
     };

    }

    payload.categoryEvidence=evidence;

   }

   if(allocation){

    const seen=new Set<string>();

    payload.allocations=allocations.map(item=>{

     const agreementId=item.agreementId.trim();

     const disbursementId=item.disbursementId.trim();

     const amountPaisa=item.amountPaisa.trim();

     if(!UUID.test(agreementId)){

      throw new Error('Invalid credit agreement ID.');

     }

     if(seen.has(agreementId.toLowerCase())){

      throw new Error(
       'Duplicate credit agreement allocation.'
      );

     }

     seen.add(agreementId.toLowerCase());

     if(disbursementId&&!UUID.test(disbursementId)){

      throw new Error('Invalid disbursement ID.');

     }

     if(!/^[1-9]\d{0,17}$/.test(amountPaisa)){

      throw new Error(
       'Allocation amount must be positive integer paisa.'
      );

     }

     return {

      agreementId,

      ...(disbursementId?{disbursementId}:{}),

      amountPaisa

     };

    });

   }

   setBusy(true);

   const headers:Record<string,string>={

    Accept:'application/json',

    'Content-Type':'application/json'

   };

   if(token.trim()){

    headers.Authorization='Bearer '+token.trim();

   }

   const response=await fetch(

    '/api/v1/hr/payroll/execution/'+operation.endpoint,

    {

     method:'POST',

     credentials:'same-origin',

     cache:'no-store',

     headers,

     body:JSON.stringify(payload)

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

    const detail=data as {
     message?:string|string[]
    };

    const message=Array.isArray(detail?.message)
     ?detail.message.join('; ')
     :detail?.message;

    throw new Error(

     response.status===401

      ?'Authentication required.'

      :response.status===403

       ?message||'Permission or independent actor requirement not satisfied.'

       :message||'Operation rejected: '+response.status

    );

   }

   setResult(data);

   setSuccess(true);

   setConfirmed(false);

  }catch(cause){

   setError(

    cause instanceof Error

     ?cause.message

     :'Operation could not be confirmed. Verify before retrying.'

   );

   setConfirmed(false);

  }finally{

   setBusy(false);

  }

 }

 return <section style={{

  background:'#fff',

  border:'1px solid #e2e8f0',

  borderRadius:12,

  padding:20

 }}>

  <h2 style={{fontSize:22}}>
   Payroll operational workflows
  </h2>

  <p style={{color:'#64748b'}}>
   Submit, review and document payroll and settlement
   records using authorized roles.
  </p>

  <p style={{
   background:'#fffbeb',
   color:'#92400e',
   padding:12,
   borderRadius:7
  }}>
   Salary authorization, disbursements, remittances,
   settlement payments and accounting posting remain disabled.
  </p>

  <label>

   <strong>Workflow operation</strong>

   <select
    value={index}
    disabled={busy}
    style={{...inputStyle,marginTop:8}}
    onChange={event=>{

     setIndex(Number(event.target.value));

     reset();

    }}
   >

    {operations.map((item,i)=>

     <option key={item.endpoint} value={i}>
      {item.title}
     </option>

    )}

   </select>

  </label>

  <p>{operation.description}</p>

  <form onSubmit={submit} style={{
   display:'grid',
   gap:14
  }}>

   {operation.fields.map(field=>

    <label key={field.name}>

     <strong style={{
      display:'block',
      marginBottom:6
     }}>
      {field.label}
     </strong>

     {field.kind==='select'?

      <select
       required
       disabled={busy||success}
       style={inputStyle}
       value={values[field.name]||''}
       onChange={event=>change(
        field.name,event.target.value
       )}
      >

       <option value="">Select decision</option>

       {field.options?.map(option=>

        <option key={option} value={option}>
         {option}
        </option>

       )}

      </select>

     :field.kind==='textarea'?

      <textarea
       required
       rows={4}
       maxLength={2000}
       disabled={busy||success}
       style={inputStyle}
       value={values[field.name]||''}
       onChange={event=>change(
        field.name,event.target.value
       )}
      />

     :

      <input
       required
       disabled={busy||success}
       autoComplete="off"
       style={inputStyle}
       value={values[field.name]||''}
       onChange={event=>change(
        field.name,event.target.value
       )}
      />

     }

    </label>

   )}

   {certification&&<div style={{
    display:'grid',
    gap:12
   }}>

    <h3>Documentary entitlement evidence</h3>

    {categories.map(category=>

     <fieldset key={category} style={{
      border:'1px solid #cbd5e1',
      borderRadius:8,
      padding:12
     }}>

      <legend>
       {category.replace(/_/g,' ')}
      </legend>

      <label>

       Entitlement determination

       <select
        required
        disabled={busy||success}
        style={inputStyle}
        value={
         categoryEvidence[category]?.determination||''
        }
        onChange={event=>changeCategory(
         category,
         'determination',
         event.target.value
        )}
       >

        <option value="">
         Select determination
        </option>

        <option value="CONFIRMED">
         Confirmed
        </option>

        {![
         'EMPLOYMENT',
         'COMPENSATION'
        ].includes(category)&&

         <option value="NOT_APPLICABLE">
          Not applicable
         </option>

        }

        <option value="REJECTED">
         Rejected / unsupported
        </option>

       </select>

      </label>

      <p style={{
       color:'#64748b',
       fontSize:13
      }}>

       Confirm only after checking the relevant
       employment, contractual, financial or
       statutory evidence. Rejected claims
       cannot qualify for financial approval.

      </p>

      <label>

       Supporting reference

       <input
        required
        disabled={busy||success}
        maxLength={500}
        style={inputStyle}
        value={
         categoryEvidence[category]?.reference||''
        }
        onChange={event=>changeCategory(
         category,'reference',event.target.value
        )}
       />

      </label>

      <label>

       Evidence assessment

       <textarea
        required
        rows={3}
        disabled={busy||success}
        maxLength={2000}
        style={inputStyle}
        value={
         categoryEvidence[category]?.assessment||''
        }
        onChange={event=>changeCategory(
         category,'assessment',event.target.value
        )}
       />

      </label>

     </fieldset>

    )}

   </div>}

   {allocation&&<div style={{
    display:'grid',
    gap:12
   }}>

    <h3>Credit allocation lines</h3>

    <p style={{color:'#64748b'}}>
     Enter amounts in paisa. PKR 1,000 equals
     100000 paisa.
    </p>

    {allocations.map((item,row)=>

     <fieldset key={row} style={{
      border:'1px solid #cbd5e1',
      borderRadius:8,
      padding:12
     }}>

      <legend>Allocation {row+1}</legend>

      <label>

       Credit agreement ID

       <input
        required
        disabled={busy||success}
        style={inputStyle}
        value={item.agreementId}
        onChange={event=>changeAllocation(
         row,'agreementId',event.target.value
        )}
       />

      </label>

      <label>

       Disbursement ID (optional)

       <input
        disabled={busy||success}
        style={inputStyle}
        value={item.disbursementId}
        onChange={event=>changeAllocation(
         row,'disbursementId',event.target.value
        )}
       />

      </label>

      <label>

       Amount in paisa

       <input
        required
        inputMode="numeric"
        disabled={busy||success}
        style={inputStyle}
        value={item.amountPaisa}
        onChange={event=>changeAllocation(
         row,'amountPaisa',event.target.value
        )}
       />

      </label>

      <button
       type="button"
       style={{...buttonStyle,marginTop:10}}
       disabled={
        busy||success||allocations.length===1
       }
       onClick={()=>{

        setAllocations(previous=>
         previous.filter((_,i)=>i!==row)
        );

        setConfirmed(false);

       }}
      >

       Remove allocation

      </button>

     </fieldset>

    )}

    <button
     type="button"
     style={buttonStyle}
     disabled={
      busy||success||allocations.length>=500
     }
     onClick={()=>{

      setAllocations(previous=>[
       ...previous,
       emptyAllocation()
      ]);

      setConfirmed(false);

     }}
    >

     Add allocation

    </button>

   </div>}

   <label style={{
    display:'flex',
    alignItems:'flex-start',
    gap:10
   }}>

    <input
     type="checkbox"
     checked={confirmed}
     disabled={busy||success}
     onChange={event=>
      setConfirmed(event.target.checked)
     }
    />

    <span>
     I have reviewed the record identifiers,
     evidence and decision. I confirm this
     operational submission.
    </span>

   </label>

   <button
    type="submit"
    disabled={busy||success||!confirmed}
    style={{
     ...buttonStyle,
     background:'#0f172a',
     color:'#fff',
     opacity:busy||success||!confirmed?0.5:1
    }}
   >

    {busy
     ?'Submitting...'
     :success
      ?'Operation recorded'
      :operation.title}

   </button>

   <button
    type="button"
    disabled={busy}
    style={buttonStyle}
    onClick={reset}
   >

    Clear form

   </button>

  </form>

  {error&&<p role="alert" style={{

   background:'#fef2f2',

   color:'#991b1b',

   padding:12,

   borderRadius:7

  }}>

   {error}

  </p>}

  {success&&<div role="status" style={{

   marginTop:16,

   border:'1px solid #cbd5e1',

   borderRadius:8,

   padding:14

  }}>

   <strong>
    API operation completed successfully.
   </strong>

   <p>
    Financial activation has not been enabled.
   </p>

   <details>

    <summary>Recorded operation details</summary>

    <pre style={{

     whiteSpace:'pre-wrap',

     overflowWrap:'anywhere'

    }}>

     {JSON.stringify(result,null,2)}

    </pre>

   </details>

  </div>}

 </section>;

}
