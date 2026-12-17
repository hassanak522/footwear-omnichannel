'use client';

import {
 useState,
 type FormEvent,
 type CSSProperties
} from 'react';

type Fields=Record<string,string>;

type Field={
 name:string;
 label:string;
 type?:string;
 options?:string[];
 optional?:boolean;
};

type Workflow={
 title:string;
 endpoint:string;
 description:string;
 fields:Field[];
};

const ZERO=BigInt(0);
const HUNDRED=BigInt(100);
const MAX_PAISA=BigInt('9223372036854775807');

const events=[
 'PAYROLL_SALARY_PAYMENT',
 'PAYROLL_CREDIT_DISBURSEMENT',
 'PAYROLL_STATUTORY_REMITTANCE',
 'PAYROLL_SETTLEMENT_PAYMENT'
];

const workflows:Record<string,Workflow>={

 instruction:{
  title:'Request funding instruction',
  endpoint:'funding-instructions',
  description:
   'Reserve an outstanding liability and designate an independent executor.',
  fields:[
   {
    name:'eventType',
    label:'Financial event',
    options:events
   },
   {
    name:'targetId',
    label:'Liability or credit agreement ID'
   },
   {
    name:'locationId',
    label:'Funding location ID'
   },
   {
    name:'executorId',
    label:'Designated executor user ID'
   },
   {
    name:'amountPaisa',
    label:'Amount in paisa'
   },
   {
    name:'fundingMethod',
    label:'Funding method',
    options:['BANK','CASH']
   },
   {
    name:'fundingReference',
    label:'Unique funding reference'
   },
   {
    name:'expiresAt',
    label:'Authorization expiry',
    type:'datetime-local'
   },
   {
    name:'reason',
    label:'Funding justification',
    type:'textarea'
   }
  ]
 },

 decision:{
  title:'Decide funding instruction',
  endpoint:'funding-instruction-decisions',
  description:
   'Approve or reject an instruction independently.',
  fields:[
   {
    name:'instructionId',
    label:'Funding instruction ID'
   },
   {
    name:'decision',
    label:'Decision',
    options:['APPROVED','REJECTED']
   },
   {
    name:'reason',
    label:'Decision justification',
    type:'textarea'
   }
  ]
 },

 salary:{
  title:'Record salary payment',
  endpoint:'salary-payments',
  description:
   'Record an actual salary payment against an approved funding instruction.',
  fields:[
   {
    name:'fundingInstructionId',
    label:'Approved funding instruction ID'
   },
   {
    name:'authorizationId',
    label:'Payroll authorization ID'
   },
   {
    name:'payrollEmployeeId',
    label:'Payroll employee record ID'
   },
   {
    name:'amountPaisa',
    label:'Amount in paisa'
   },
   {
    name:'method',
    label:'Payment method',
    options:['BANK_TRANSFER','CASH']
   },
   {
    name:'paymentReference',
    label:'Authorized payment reference'
   },
   {
    name:'paidAt',
    label:'Actual payment date and time',
    type:'datetime-local'
   },
   {
    name:'evidence',
    label:'Actual payment evidence',
    type:'textarea'
   }
  ]
 },

 credit:{
  title:'Record credit disbursement',
  endpoint:'credit-disbursements',
  description:
   'Record the full approved loan or salary advance disbursement.',
  fields:[
   {
    name:'fundingInstructionId',
    label:'Approved funding instruction ID'
   },
   {
    name:'agreementId',
    label:'Approved credit agreement ID'
   },
   {
    name:'amountPaisa',
    label:'Approved principal in paisa'
   },
   {
    name:'method',
    label:'Disbursement method',
    options:['BANK_TRANSFER','CASH']
   },
   {
    name:'paymentReference',
    label:'Authorized payment reference'
   },
   {
    name:'disbursedAt',
    label:'Actual disbursement date and time',
    type:'datetime-local'
   },
   {
    name:'evidence',
    label:'Actual disbursement evidence',
    type:'textarea'
   }
  ]
 },

 statutory:{
  title:'Record statutory remittance',
  endpoint:'statutory-remittances',
  description:
   'Record payment against an existing statutory liability.',
  fields:[
   {
    name:'fundingInstructionId',
    label:'Approved funding instruction ID'
   },
   {
    name:'liabilityId',
    label:'Statutory liability ID'
   },
   {
    name:'amountPaisa',
    label:'Remittance amount in paisa'
   },
   {
    name:'paymentReference',
    label:'Authorized payment reference'
   },
   {
    name:'remittedAt',
    label:'Actual remittance date and time',
    type:'datetime-local'
   },
   {
    name:'evidence',
    label:'Actual remittance evidence',
    type:'textarea'
   }
  ]
 },

 settlement:{
  title:'Record settlement payment',
  endpoint:'settlement-payments',
  description:
   'Record payment against an approved employee final settlement.',
  fields:[
   {
    name:'fundingInstructionId',
    label:'Approved funding instruction ID'
   },
   {
    name:'approvalId',
    label:'Settlement approval ID'
   },
   {
    name:'amountPaisa',
    label:'Payment amount in paisa'
   },
   {
    name:'paymentReference',
    label:'Authorized payment reference'
   },
   {
    name:'paidAt',
    label:'Actual payment date and time',
    type:'datetime-local'
   },
   {
    name:'evidence',
    label:'Actual settlement payment evidence',
    type:'textarea'
   }
  ]
 },

 review:{
  title:'Review actual payment evidence',
  endpoint:'payment-evidence-reviews',
  description:
   'Independently inspect actual bank or cash evidence after execution.',
  fields:[
   {
    name:'fundingAllocationId',
    label:'Funding allocation ID'
   },
   {
    name:'decision',
    label:'Evidence decision',
    options:['VERIFIED','REJECTED']
   },
   {
    name:'confirmedAmountPaisa',
    label:'Independently confirmed amount in paisa'
   },
   {
    name:'confirmedFundingReference',
    label:'Independently confirmed funding reference'
   },
   {
    name:'externalEvidenceReference',
    label:'Bank statement or cash evidence reference'
   },
   {
    name:'assessment',
    label:'Independent evidence assessment',
    type:'textarea'
   }
  ]
 }

};

const inputStyle:CSSProperties={
 width:'100%',
 padding:'10px 12px',
 border:'1px solid #94a3b8',
 borderRadius:7,
 background:'transparent',
 color:'inherit',
 boxSizing:'border-box'
};

const panelStyle:CSSProperties={
 border:'1px solid #94a3b8',
 borderRadius:12,
 padding:20,
 marginBottom:20
};

const buttonStyle:CSSProperties={
 border:'1px solid #64748b',
 borderRadius:7,
 padding:'10px 14px',
 cursor:'pointer',
 background:'transparent',
 color:'inherit'
};

const cellStyle:CSSProperties={
 padding:10,
 textAlign:'left',
 borderBottom:'1px solid #94a3b8',
 overflowWrap:'anywhere'
};

function formatPaisa(value:unknown){

 try{

  const amount=BigInt(String(value));

  const negative=amount<ZERO;

  const absolute=negative?-amount:amount;

  const rupees=absolute/HUNDRED;

  const paisa=absolute%HUNDRED;

  return (
   (negative?'-':'')+
   'PKR '+
   rupees.toLocaleString('en-PK')+
   '.'+
   paisa.toString().padStart(2,'0')
  );

 }catch{

  return String(value??'-');

 }

}

function display(value:unknown){

 if(value===null||value===undefined){
  return '-';
 }

 if(typeof value==='object'){
  return JSON.stringify(value);
 }

 return String(value);

}

function statusStyle(status:unknown):CSSProperties{

 const value=String(status??'');

 const positive=[
  'APPROVED',
  'CONSUMED',
  'PAYMENT_EVIDENCE_VERIFIED',
  'ALLOCATION_RECONCILED'
 ].includes(value);

 const negative=[
  'REJECTED',
  'EXPIRED',
  'PAYMENT_EVIDENCE_REJECTED',
  'ALLOCATION_MISMATCH'
 ].includes(value);

 return {
  fontWeight:600,
  color:positive
   ?'#15803d'
   :negative
    ?'#dc2626'
    :'inherit'
 };

}

export default function FundingOperationsPage(){

 const [selected,setSelected]=useState('instruction');
 const [fields,setFields]=useState<Fields>({});
 const [token,setToken]=useState('');
 const [confirmed,setConfirmed]=useState(false);
 const [inspected,setInspected]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [result,setResult]=useState<unknown>(null);
 const [instructions,setInstructions]=useState<any[]>([]);
 const [reviews,setReviews]=useState<any[]>([]);
 const [filter,setFilter]=useState('');
 const [loaded,setLoaded]=useState(false);

 const workflow=workflows[selected];

 async function request(
  endpoint:string,
  method='GET',
  payload?:Record<string,unknown>
 ){

  const headers:Record<string,string>={
   'Content-Type':'application/json'
  };

  if(token.trim()){
   headers.Authorization='Bearer '+token.trim();
  }

  const response=await fetch(
   '/api/v1/hr/payroll/execution/'+endpoint,
   {
    method,
    headers,
    credentials:'same-origin',
    cache:'no-store',
    ...(payload
     ?{body:JSON.stringify(payload)}
     :{})
   }
  );

  const raw=await response.text();

  let data:any;

  try{
   data=JSON.parse(raw);
  }catch{
   data={message:raw};
  }

  if(!response.ok){

   throw new Error(
    Array.isArray(data?.message)
     ?data.message.join('; ')
     :String(
       data?.message||
       'Request failed: '+response.status
      )
   );

  }

  return data;

 }

 function choose(key:string){

  setSelected(key);
  setFields({});
  setConfirmed(false);
  setInspected(false);
  setError('');
  setResult(null);

 }

 function setField(name:string,value:string){

  setFields(previous=>({
   ...previous,
   [name]:value
  }));

  setConfirmed(false);
  setInspected(false);

 }

 async function loadRegisters(){

  const query=filter.trim()
   ?'?targetId='+encodeURIComponent(filter.trim())
   :'';

  const [funding,evidence]=await Promise.all([
   request('funding-instructions'+query),
   request('payment-evidence')
  ]);

  if(!Array.isArray(funding)||!Array.isArray(evidence)){
   throw new Error('Unexpected financial register response');
  }

  setInstructions(funding);
  setReviews(evidence);
  setLoaded(true);

 }

 async function refresh(){

  setBusy(true);
  setError('');

  try{

   await loadRegisters();

  }catch(e){

   setError(
    e instanceof Error?e.message:String(e)
   );

  }finally{

   setBusy(false);

  }

 }

 async function submit(event:FormEvent){

  event.preventDefault();

  if(!confirmed||busy){
   return;
  }

  setBusy(true);
  setError('');
  setResult(null);

  try{

   const payload:Record<string,unknown>={};

   for(const field of workflow.fields){

    const value=(
     fields[field.name]??
     field.options?.[0]??
     ''
    ).trim();

    if(!value&&!field.optional){
     throw new Error(field.label+' is required');
    }

    if(field.name.endsWith('Paisa')){

     if(!/^\d{1,19}$/.test(value)){
      throw new Error(
       'Enter a positive integer paisa amount'
      );
     }

     const amount=BigInt(value);

     if(amount<=ZERO||amount>MAX_PAISA){

      throw new Error(
       'Amount exceeds the supported monetary range'
      );

     }

     payload[field.name]=amount.toString();

    }else if(field.type==='datetime-local'){

     const date=new Date(value);

     if(!Number.isFinite(date.getTime())){
      throw new Error('Invalid date: '+field.label);
     }

     payload[field.name]=date.toISOString();

    }else{

     payload[field.name]=value;

    }

   }

   if(selected==='review'){

    if(payload.decision==='VERIFIED'&&!inspected){

     throw new Error(
      'External payment evidence must be inspected'
     );

    }

    payload.externalEvidenceInspected=inspected;

   }

   if([
    'salary','credit','statutory','settlement'
   ].includes(selected)){

    payload.currency='PKR';

   }

   const response=await request(
    workflow.endpoint,
    'POST',
    payload
   );

   setResult(response);
   setConfirmed(false);
   setInspected(false);

   // A register refresh failure must not be
   // presented as a failed monetary submission.

   try{

    await loadRegisters();

   }catch(e){

    setError(
     'Action accepted, but register refresh failed: '+
     (e instanceof Error?e.message:String(e))
    );

   }

  }catch(e){

   setError(
    e instanceof Error?e.message:String(e)
   );

  }finally{

   setBusy(false);

  }

 }

 function openInstruction(row:any){

  choose('decision');

  setFields({
   instructionId:String(row.id),
   decision:'APPROVED'
  });

 }

 function openExecution(row:any){

  const mapping:Record<string,{
   workflow:string;
   target:string;
  }>={

   PAYROLL_SALARY_PAYMENT:{
    workflow:'salary',
    target:'payrollEmployeeId'
   },

   PAYROLL_CREDIT_DISBURSEMENT:{
    workflow:'credit',
    target:'agreementId'
   },

   PAYROLL_STATUTORY_REMITTANCE:{
    workflow:'statutory',
    target:'liabilityId'
   },

   PAYROLL_SETTLEMENT_PAYMENT:{
    workflow:'settlement',
    target:'approvalId'
   }

  };

  const contract=mapping[row.eventType];

  if(!contract){
   return;
  }

  choose(contract.workflow);

  setFields({
   fundingInstructionId:String(row.id),
   [contract.target]:String(row.targetId),
   amountPaisa:String(row.amountPaisa),
   paymentReference:String(row.fundingReference),
   method:row.fundingMethod==='BANK'
    ?'BANK_TRANSFER'
    :'CASH'
  });

 }

 function openReview(row:any){

  choose('review');

  setFields({
   fundingAllocationId:
    String(row.fundingAllocationId),
   decision:'VERIFIED'
  });

 }

 return (

  <main data-wf-u2-page="admin/payroll-financial-operations/funding-operations" style={{
   maxWidth:1500,
   margin:'0 auto',
   padding:24
  }}>

   <h1 data-wf-u2-title="true">Payroll Funding Operations</h1>

   <p>
    Funding authorization, monetary recording,
    independent payment verification and
    financial evidence reconciliation.
   </p>

   <section data-wf-u2-panel="true" style={panelStyle}>

    <strong>Financial control notice</strong>

    <p>
     Recording a payment does not initiate a bank
     transfer. Only record actual completed payments.
     Server-side activation controls remain
     authoritative.
    </p>

    <p>
     Funding requester, authorizer, executor and
     post-payment reviewer must satisfy the
     required independence rules.
    </p>

   </section>

   <section data-wf-u2-panel="true" style={panelStyle}>

    <h2>Authentication</h2>

    <label>

     Optional session bearer token

     <input
      type="password"
      autoComplete="off"
      style={inputStyle}
      value={token}
      disabled={busy}
      onChange={e=>{
       setToken(e.target.value);
       setConfirmed(false);
       setInspected(false);
       setInstructions([]);
       setReviews([]);
       setResult(null);
       setLoaded(false);
      }}
      placeholder="Leave blank to use the current session"
     />

    </label>

    <p>
     The token is retained only in page memory.
    </p>

    <button
     style={buttonStyle}
     disabled={busy}
     onClick={()=>{
      setToken('');
      setConfirmed(false);
      setInspected(false);
      setInstructions([]);
      setReviews([]);
      setResult(null);
      setLoaded(false);
     }}
    >
     Clear token
    </button>

   </section>

   <section data-wf-u2-panel="true" style={panelStyle}>

    <h2>Financial workflows</h2>

    <div style={{
     display:'flex',
     flexWrap:'wrap',
     gap:8,
     marginBottom:20
    }}>

     {Object.entries(workflows).map(([key,item])=>(

      <button
       key={key}
       type="button"
       disabled={busy}
       style={{
        ...buttonStyle,
        fontWeight:selected===key?700:400,
        borderWidth:selected===key?2:1
       }}
       onClick={()=>choose(key)}
      >
       {item.title}
      </button>

     ))}

    </div>

    <h3>{workflow.title}</h3>

    <p>{workflow.description}</p>

    <form onSubmit={submit}>

     <div style={{
      display:'grid',
      gridTemplateColumns:
       "repeat(auto-fit,minmax(min(100%,260px),1fr))",
      gap:16
     }}>

      {workflow.fields.map(field=>(

       <label key={field.name}>

        <span style={{
         display:'block',
         marginBottom:6,
         fontWeight:600
        }}>
         {field.label}
        </span>

        {field.options?(

         <select
          style={inputStyle}
          disabled={busy}
          value={
           fields[field.name]??
           field.options[0]
          }
          onChange={e=>
           setField(field.name,e.target.value)
          }
         >

          {field.options.map(option=>(

           <option key={option} value={option}>
            {option}
           </option>

          ))}

         </select>

        ):field.type==='textarea'?(

         <textarea
          style={inputStyle}
          rows={4}
          required={!field.optional}
          disabled={busy}
          value={fields[field.name]??''}
          onChange={e=>
           setField(field.name,e.target.value)
          }
         />

        ):(

         <input
          style={inputStyle}
          type={field.type??'text'}
          inputMode={
           field.name.endsWith('Paisa')
            ?'numeric'
            :undefined
          }
          required={!field.optional}
          disabled={busy}
          value={fields[field.name]??''}
          onChange={e=>
           setField(field.name,e.target.value)
          }
         />

        )}

        {field.name.endsWith('Paisa')&&
         fields[field.name]&&(

         <small>
          {formatPaisa(fields[field.name])}
         </small>

        )}

       </label>

      ))}

     </div>

     {selected==='review'&&(

      <p>

       <label>

        <input
         type="checkbox"
         checked={inspected}
         disabled={busy}
         onChange={e=>{
          setInspected(e.target.checked);
          setConfirmed(false);
         }}
        />

        {' '}I have independently inspected
        the actual external payment evidence.

       </label>

      </p>

     )}

     <p>

      <label>

       <input
        type="checkbox"
        checked={confirmed}
        disabled={busy}
        onChange={e=>
         setConfirmed(e.target.checked)
        }
       />

       {' '}I confirm the submitted financial
       information and understand that accepted
       financial records are immutable.

      </label>

     </p>

     <button
      type="submit"
      disabled={busy||!confirmed}
      style={{
       ...buttonStyle,
       opacity:busy||!confirmed?0.5:1,
       fontWeight:700
      }}
     >
      {busy?'Processing...':'Submit financial action'}
     </button>

    </form>

    {error&&(

     <p role="alert" style={{color:'#dc2626'}}>
      {error}
     </p>

    )}

    {result!==null&&(

     <div>

      <h3>Server response</h3>

      <pre style={{
       whiteSpace:'pre-wrap',
       overflowWrap:'anywhere',
       fontSize:12
      }}>
       {JSON.stringify(result,null,2)}
      </pre>

     </div>

    )}

   </section>

   <section data-wf-u2-panel="true" style={panelStyle}>

    <h2>Financial registers</h2>

    <label>

     Optional funding target ID filter

     <input
      style={inputStyle}
      disabled={busy}
      value={filter}
      onChange={e=>setFilter(e.target.value)}
     />

    </label>

    <p>

     <button
      style={buttonStyle}
      disabled={busy}
      onClick={refresh}
     >
      Refresh financial registers
     </button>

    </p>

    {!loaded&&(

     <p>
      Refresh the registers to load financial records.
     </p>

    )}

    <h3>
     Funding instructions ({instructions.length})
    </h3>

    <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

     <table data-wf-u2-table="true" style={{
      width:'100%',
      borderCollapse:'collapse',
      fontSize:13
     }}>

      <thead>

       <tr>

        {[
         'Instruction',
         'Event',
         'Amount',
         'Funding reference',
         'Executor',
         'Status',
         'Action'
        ].map(label=>(

         <th key={label} style={cellStyle}>
          {label}
         </th>

        ))}

       </tr>

      </thead>

      <tbody>

       {instructions.map(row=>(

        <tr key={row.id}>

         <td style={cellStyle}>
          {display(row.id)}
         </td>

         <td style={cellStyle}>
          {display(row.eventType)}
         </td>

         <td style={cellStyle}>
          {formatPaisa(row.amountPaisa)}
         </td>

         <td style={cellStyle}>
          {display(row.fundingReference)}
         </td>

         <td style={cellStyle}>
          {display(row.executorId)}
         </td>

         <td style={{
          ...cellStyle,
          ...statusStyle(row.status)
         }}>
          {display(row.status)}
         </td>

         <td style={cellStyle}>

          {row.status==='PENDING'&&(

           <button
            style={buttonStyle}
            disabled={busy}
            onClick={()=>openInstruction(row)}
           >
            Decide
           </button>

          )}

          {row.status==='APPROVED'&&(

           <button
            style={buttonStyle}
            disabled={busy}
            onClick={()=>openExecution(row)}
           >
            Record payment
           </button>

          )}

         </td>

        </tr>

       ))}

       {loaded&&instructions.length===0&&(

        <tr>

         <td colSpan={7} style={cellStyle}>
          No funding instructions found.
         </td>

        </tr>

       )}

      </tbody>

     </table>

    </div>

    <h3>
     Payment evidence ({reviews.length})
    </h3>

    <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

     <table data-wf-u2-table="true" style={{
      width:'100%',
      borderCollapse:'collapse',
      fontSize:13
     }}>

      <thead>

       <tr>

        {[
         'Allocation',
         'Event',
         'Amount',
         'Reference',
         'Evidence status',
         'Reviewer',
         'Action'
        ].map(label=>(

         <th key={label} style={cellStyle}>
          {label}
         </th>

        ))}

       </tr>

      </thead>

      <tbody>

       {reviews.map(row=>(

        <tr key={row.consumptionId}>

         <td style={cellStyle}>
          {display(row.fundingAllocationId)}
         </td>

         <td style={cellStyle}>
          {display(row.eventType)}
         </td>

         <td style={cellStyle}>
          {formatPaisa(row.amountPaisa)}
         </td>

         <td style={cellStyle}>
          {display(row.fundingReference)}
         </td>

         <td style={{
          ...cellStyle,
          ...statusStyle(row.paymentEvidenceStatus)
         }}>
          {display(row.paymentEvidenceStatus)}
         </td>

         <td style={cellStyle}>
          {display(row.evidenceReviewedById)}
         </td>

         <td style={cellStyle}>

          {!row.paymentEvidenceVerified&&
           row.fundingAllocationId&&
           row.reconciliationStatus===
            'ALLOCATION_RECONCILED'&&(

           <button
            style={buttonStyle}
            disabled={busy}
            onClick={()=>openReview(row)}
           >
            Review evidence
           </button>

          )}

         </td>

        </tr>

       ))}

       {loaded&&reviews.length===0&&(

        <tr>

         <td colSpan={7} style={cellStyle}>
          No payment evidence records found.
         </td>

        </tr>

       )}

      </tbody>

     </table>

    </div>

   </section>

  </main>

 );

}
