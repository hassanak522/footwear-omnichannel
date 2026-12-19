'use client';

import {useState} from 'react';

const operations=[
 'PAYROLL_AUTHORIZATION',
 'SALARY_PAYMENT',
 'CREDIT_DISBURSEMENT',
 'CREDIT_RECOVERY',
 'STATUTORY_RECOGNITION',
 'STATUTORY_REMITTANCE',
 'SETTLEMENT_APPROVAL',
 'SETTLEMENT_PAYMENT',
 'SETTLEMENT_RECEIVABLE_COLLECTION',
 'FUNDING_VERIFICATION',
 'ACCOUNTING_POSTING'
];

const base='/api/v1/hr/payroll/execution';

type Field={
 name:string;
 label:string;
 options?:string[];
 type?:string;
};

type Workflow={
 title:string;
 route:string;
 fields:Field[];
};

const operationField:Field={
 name:'operation',
 label:'Financial operation',
 options:operations
};

const workflows:Workflow[]=[

 {
  title:'Request financial activation or suspension',
  route:'activation-requests',
  fields:[
   operationField,
   {
    name:'action',
    label:'Requested action',
    options:['ENABLE','SUSPEND']
   },
   {name:'evidenceReference',label:'Release evidence reference'},
   {name:'reason',label:'Reason'}
  ]
 },

 {
  title:'Independent activation decision',
  route:'activation-decisions',
  fields:[
   {name:'requestId',label:'Activation request ID'},
   {
    name:'decision',
    label:'Decision',
    options:['REJECTED','APPROVED']
   },
   {name:'reason',label:'Decision reason'},
   {
    name:'confirmedEvidenceReference',
    label:'Exact release evidence reference (ENABLE approval)'
   },
   {
    name:'releaseAssessment',
    label:'Independent release assessment (20-2000 characters for ENABLE approval)'
   },
   {
    name:'releaseEvidenceReviewed',
    label:'Independent documentary evidence reviewed (ENABLE approval)',
    options:['false','true']
   }
  ]
 },

 {
  title:'Emergency financial suspension',
  route:'emergency-suspensions',
  fields:[
   {
    name:'operation',
    label:'Operation to suspend',
    options:['ALL',...operations]
   },
   {name:'reason',label:'Emergency suspension reason'}
  ]
 },

 {
  title:'Submit authenticated settlement collection',
  route:'settlement-collection-submissions',
  fields:[
   {name:'approvalId',label:'Settlement approval ID'},
   {name:'locationId',label:'Accounting location ID'},
   {name:'amountPaisa',label:'Amount in paisa'},
   {
    name:'method',
    label:'Collection method',
    options:['BANK_TRANSFER','CASH']
   },
   {name:'receiptReference',label:'Receipt reference'},
   {name:'evidence',label:'Collection evidence'},
   {
    name:'collectedAt',
    label:'Collection timestamp (ISO 8601 with timezone)'
   }
  ]
 },

 {
  title:'Independent settlement collection decision',
  route:'settlement-receivable-collections',
  fields:[
   {name:'submissionId',label:'Collection submission ID'},
   {
    name:'decision',
    label:'Decision',
    options:['REJECTED','APPROVED']
   },
   {name:'reason',label:'Verification reason'}
  ]
 }

];

export default function PayrollReleaseControls(){

 const [token,setToken]=useState('');
 const [selected,setSelected]=useState(0);
 const [values,setValues]=useState<Record<string,string>>({});
 const [approvalId,setApprovalId]=useState('');
 const [result,setResult]=useState<unknown>(null);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);

 const workflow=workflows[selected];

 async function request(route:string,body?:Record<string,string>){

  if(busy)return;

  setBusy(true);
  setError('');
  setResult(null);

  try{

   const headers:Record<string,string>={
    Accept:'application/json'
   };

   if(token.trim()){
    headers.Authorization='Bearer '+token.trim();
   }

   if(body){
    headers['Content-Type']='application/json';
   }

   const response=await fetch(base+'/'+route,{
    method:body?'POST':'GET',
    headers,
    credentials:'same-origin',
    cache:'no-store',
    ...(body?{body:JSON.stringify(body)}:{})
   });

   const raw=await response.text();

   let data:unknown;

   try{
    data=JSON.parse(raw);
   }catch{
    data=raw;
   }

   if(!response.ok){

    throw new Error(
     'HTTP '+response.status+': '+
     (typeof data==='string'?data:JSON.stringify(data))
    );

   }

   setResult(data);

  }catch(e){

   setError(e instanceof Error?e.message:String(e));

  }finally{

   setBusy(false);

  }

 }

 function submit(){

  const body:Record<string,string>={};

  for(const field of workflow.fields){

   const value=(
    values[field.name]??
    field.options?.[0]??
    ''
   ).trim();

   if(!value){

    setError(field.label+' is required');
    return;

   }

   body[field.name]=value;

  }

  if(body.amountPaisa&&!/^[1-9][0-9]*$/.test(body.amountPaisa)){

   setError('Amount must be a positive integer in paisa');
   return;

  }

  if(body.collectedAt){

   if(
    !/(Z|[+-]\d{2}:\d{2})$/.test(body.collectedAt)||
    !Number.isFinite(Date.parse(body.collectedAt))
   ){

    setError('A valid timestamp with timezone is required');
    return;

   }

   body.collectedAt=new Date(body.collectedAt).toISOString();

  }

  if(!window.confirm(
   'Submit '+workflow.title+'? The server will enforce all authorization and financial controls.'
  ))return;

  void request(workflow.route,body);

 }

 const inputStyle={
  display:'block',
  width:'100%',
  padding:10,
  border:'1px solid #a1a1aa',
  borderRadius:6,
  background:'transparent',
  color:'inherit',
  marginTop:5
 };

 const buttonStyle={
  padding:'10px 16px',
  border:'1px solid #71717a',
  borderRadius:6,
  cursor:busy?'wait':'pointer'
 };

 return (

  <main data-wf-u2-page="admin/payroll-financial-operations/release-controls" style={{
   maxWidth:1100,
   margin:'0 auto',
   padding:24
  }}>

   <a href="/admin/payroll-financial-operations">
    Back to payroll financial operations
   </a>
   <p><a href="/admin/system-configuration?section=release">Consolidated owner payroll release and readiness</a></p>

   <h1 data-wf-u2-title="true" style={{fontSize:28,marginTop:20}}>
    Financial release and collection controls
   </h1>

   <p style={{marginTop:10,marginBottom:20}}>
    Manage financial release requests, independent decisions,
    emergency suspensions and authenticated collections.
    Server-side controls determine whether execution is permitted.
   </p>

   <section style={{
    border:'1px solid #a1a1aa',
    borderRadius:8,
    padding:20,
    marginBottom:20
   }}>

    <h2>Authentication and release status</h2>

    <label>
     Optional session bearer token
     <input
      type="password"
      autoComplete="off"
      value={token}
      onChange={e=>setToken(e.target.value)}
      style={inputStyle}
     />
    </label>

    <div style={{
     display:'flex',
     gap:10,
     flexWrap:'wrap',
     marginTop:16
    }}>

     <button
      style={buttonStyle}
      disabled={busy}
      onClick={()=>void request('activation-controls')}
     >
      Refresh activation status
     </button>

     <button
      style={buttonStyle}
      disabled={busy}
      onClick={()=>setToken('')}
     >
      Clear token
     </button>

    </div>

   </section>

   <section style={{
    border:'1px solid #a1a1aa',
    borderRadius:8,
    padding:20,
    marginBottom:20
   }}>

    <h2>Financial workflow</h2>

    <select
     style={inputStyle}
     value={selected}
     disabled={busy}
     onChange={e=>{
      setSelected(Number(e.target.value));
      setValues({});
      setError('');
     }}
    >

     {workflows.map((item,index)=>(

      <option key={item.route} value={index}>
       {item.title}
      </option>

     ))}

    </select>

    <form onSubmit={e=>{
     e.preventDefault();
     submit();
    }}>

     {workflow.fields.map(field=>(

      <label
       key={field.name}
       style={{
        display:'block',
        marginTop:16
       }}
      >

       {field.label}

       {field.options?(

        <select
         style={inputStyle}
         value={
          values[field.name]??field.options[0]
         }
         disabled={busy}
         onChange={e=>setValues(previous=>({
          ...previous,
          [field.name]:e.target.value
         }))}
        >

         {field.options.map(option=>(

          <option key={option} value={option}>
           {option.replace(/_/g,' ')}
          </option>

         ))}

        </select>

       ):(

        <input
         required
         type={field.type??'text'}
         style={inputStyle}
         disabled={busy}
         value={values[field.name]??''}
         onChange={e=>setValues(previous=>({
          ...previous,
          [field.name]:e.target.value
         }))}
        />

       )}

      </label>

     ))}

     <button
      type="submit"
      disabled={busy}
      style={{
       ...buttonStyle,
       marginTop:20
      }}
     >

      {busy?'Processing...':'Submit workflow'}

     </button>

    </form>

   </section>

   <section style={{
    border:'1px solid #a1a1aa',
    borderRadius:8,
    padding:20,
    marginBottom:20
   }}>

    <h2>Collection evidence register</h2>

    <label>
     Settlement approval ID
     <input
      style={inputStyle}
      value={approvalId}
      onChange={e=>setApprovalId(e.target.value)}
     />
    </label>

    <button
     style={{
      ...buttonStyle,
      marginTop:16
     }}
     disabled={busy||!approvalId.trim()}
     onClick={()=>void request(
      'settlement-collection-submissions?approvalId='+
      encodeURIComponent(approvalId.trim())
     )}
    >
     Load collection submissions
    </button>

   </section>

   <section aria-live="polite">

    {error&&(

     <div role="alert" style={{
      padding:16,
      border:'1px solid #dc2626',
      borderRadius:6,
      overflowWrap:'anywhere'
     }}>
      {error}
     </div>

    )}

    {result!==null&&(

     <>

      <h2>Server response</h2>

      <pre style={{
       whiteSpace:'pre-wrap',
       overflowWrap:'anywhere',
       padding:16,
       border:'1px solid #a1a1aa',
       borderRadius:6,
       maxHeight:600,
       overflow:'auto'
      }}>
       {JSON.stringify(result,null,2)}
      </pre>

     </>

    )}

   </section>

  </main>

 );

}
