'use client';

import {useState} from 'react';
import type {FormEvent} from 'react';
import PayrollOperationalForms from './PayrollOperationalForms';
import SettlementVerificationWorkspace from './SettlementVerificationWorkspace';

type Field={
 name:string;
 label:string;
};

type Operation={
 title:string;
 endpoint:string;
 fields:Field[];
};

const GROUPS:Record<string,Operation[]>={

 'Payroll workflow':[

  {
   title:'Execution status',
   endpoint:'status',
   fields:[]
  },

  {
   title:'Payroll run workflow',
   endpoint:'workflow',
   fields:[
    {name:'runId',label:'Payroll run ID'}
   ]
  },

  {
   title:'Salary liabilities',
   endpoint:'salary-liabilities',
   fields:[
    {name:'periodId',label:'Payroll period ID'}
   ]
  }

 ],

 'Employee credit':[

  {
   title:'Employee credit balances',
   endpoint:'credit-balances',
   fields:[
    {name:'employeeId',label:'Employee ID'}
   ]
  },

  {
   title:'Unified credit reconciliation',
   endpoint:'unified-credit-reconciliation',
   fields:[
    {name:'employeeId',label:'Employee ID'}
   ]
  },

  {
   title:'Credit recovery history',
   endpoint:'unified-credit-recoveries',
   fields:[
    {name:'disbursementId',label:'Disbursement ID'}
   ]
  }

 ],

 'Statutory and commission':[

  {
   title:'Statutory balances',
   endpoint:'statutory-balances',
   fields:[
    {name:'periodId',label:'Payroll period ID'}
   ]
  },

  {
   title:'Commission recognition',
   endpoint:'commission-recognition',
   fields:[
    {name:'periodId',label:'Payroll period ID'}
   ]
  },

  {
   title:'Statutory recognition evidence',
   endpoint:'statutory-recognition',
   fields:[
    {name:'authorizationId',label:'Authorization ID'}
   ]
  }

 ],

 'Final settlements':[

  {
   title:'Settlement financial evidence',
   endpoint:'settlement-financial-evidence',
   fields:[
    {name:'settlementCaseId',label:'Settlement case ID'}
   ]
  },

  {
   title:'Settlement verification history',
   endpoint:'settlement-verifications',
   fields:[
    {name:'settlementCaseId',label:'Settlement case ID'}
   ]
  },

  {
   title:'Verification detail',
   endpoint:'settlement-verification-detail',
   fields:[
    {name:'verificationId',label:'Verification ID'}
   ]
  },

  {
   title:'Credit allocations',
   endpoint:'settlement-credit-allocations',
   fields:[
    {name:'verificationId',label:'Verification ID'}
   ]
  },

  {
   title:'Entitlement certifications',
   endpoint:'settlement-certifications',
   fields:[
    {name:'verificationId',label:'Verification ID'}
   ]
  },

  {
   title:'Settlement financial readiness',
   endpoint:'settlement-financial-readiness',
   fields:[
    {name:'verificationId',label:'Verification ID'},
    {name:'locationId',label:'Accounting location ID'}
   ]
  },

  {
   title:'Verified settlement proposals',
   endpoint:'verified-settlement-proposals',
   fields:[
    {name:'settlementCaseId',label:'Settlement case ID'}
   ]
  },

  {
   title:'Final approval preparation',
   endpoint:'settlement-final-approval-plan',
   fields:[
    {name:'proposalId',label:'Proposal ID'}
   ]
  },

  {
   title:'Settlement payable balances',
   endpoint:'settlement-balances',
   fields:[
    {name:'employeeId',label:'Employee ID'}
   ]
  },

  {
   title:'Settlement receivables',
   endpoint:'settlement-receivables',
   fields:[
    {name:'employeeId',label:'Employee ID'}
   ]
  },

  {
   title:'Settlement policies',
   endpoint:'settlement-policies',
   fields:[]
  }

 ],

 'Accounting and reconciliation':[

  {
   title:'Payroll account mapping',
   endpoint:'accounting-mapping',
   fields:[
    {name:'locationId',label:'Accounting location ID'}
   ]
  },

  {
   title:'Authorization reconciliation',
   endpoint:'authorization-reconciliation',
   fields:[
    {name:'periodId',label:'Payroll period ID'}
   ]
  },

  {
   title:'Accounting candidates',
   endpoint:'accounting-candidates',
   fields:[
    {name:'locationId',label:'Accounting location ID'}
   ]
  },

  {
   title:'Posting integrity',
   endpoint:'posting-integrity',
   fields:[
    {name:'locationId',label:'Accounting location ID'}
   ]
  },

  {
   title:'Posted payroll journals',
   endpoint:'posted-journals',
   fields:[
    {name:'locationId',label:'Accounting location ID'}
   ]
  }

 ]

};

const BASE='/api/v1/hr/payroll/execution';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const panel={
 background:'#ffffff',
 border:'1px solid #e2e8f0',
 borderRadius:12,
 padding:20
};

const inputStyle={
 width:'100%',
 padding:11,
 border:'1px solid #cbd5e1',
 borderRadius:7,
 boxSizing:'border-box' as const
};

/*
 * Exact integer-paisa formatting.
 *
 * Uses decimal string operations rather than BigInt
 * literals or floating-point arithmetic.
 *
 * Compatible with the existing TypeScript target.
 */

function formatPaisa(value:unknown):string{

 const raw=String(value);

 if(!/^-?\d+$/.test(raw)){
  return raw;
 }

 const negative=raw.startsWith('-');

 const digits=(negative?raw.slice(1):raw)
  .replace(/^0+(?=\d)/,'')
  .padStart(3,'0');

 const whole=digits.slice(0,-2);

 const fraction=digits.slice(-2);

 const grouped=whole.replace(
  /\B(?=(\d{3})+(?!\d))/g,
  ','
 );

 const sign=negative&&/[1-9]/.test(digits)
  ?'-'
  :'';

 return 'PKR '+sign+grouped+'.'+fraction;

}

function display(value:unknown,key=''):string{

 if(value===null||value===undefined){
  return 'Not available';
 }

 if(typeof value==='boolean'){
  return value?'Yes':'No';
 }

 if(/Paisa$/i.test(key)){
  return formatPaisa(value);
 }

 return String(value);

}

function humanize(key:string){

 return key
  .replace(/([a-z])([A-Z])/g,'$1 $2')
  .replace(/_/g,' ')
  .replace(/^./,c=>c.toUpperCase());

}

function Evidence({
 value,
 depth=0
}:{
 value:unknown;
 depth?:number;
}){

 if(depth>7){

  return <pre style={{
   whiteSpace:'pre-wrap',
   overflowWrap:'anywhere'
  }}>
   {JSON.stringify(value,null,2)}
  </pre>;

 }

 if(Array.isArray(value)){

  if(!value.length){
   return <p>No records found.</p>;
  }

  const tabular=value.every(
   item=>item&&typeof item==='object'&&
    !Array.isArray(item)
  );

  if(tabular){

   const rows=value as Record<string,unknown>[];

   const keys=Array.from(
    new Set(rows.flatMap(row=>Object.keys(row)))
   ).filter(
    key=>rows.every(
     row=>row[key]===null||
      row[key]===undefined||
      typeof row[key]!=='object'
    )
   );

   if(keys.length){

    return <div>

     <p>{rows.length} record(s)</p>

     <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

      <table data-wf-u2-table="true" style={{
       width:'100%',
       borderCollapse:'collapse',
       fontSize:13
      }}>

       <thead>
        <tr>
         {keys.map(key=><th key={key} style={{
          textAlign:'left',
          padding:10,
          background:'#f1f5f9',
          whiteSpace:'nowrap'
         }}>{humanize(key)}</th>)}
        </tr>
       </thead>

       <tbody>
        {rows.map((row,index)=><tr key={index}>
         {keys.map(key=><td key={key} style={{
          padding:10,
          borderBottom:'1px solid #e2e8f0',
          whiteSpace:'nowrap'
         }}>{display(row[key],key)}</td>)}
        </tr>)}
       </tbody>

      </table>

     </div>

     <details style={{marginTop:12}}>
      <summary>Complete record evidence</summary>
      <pre style={{
       whiteSpace:'pre-wrap',
       overflowWrap:'anywhere'
      }}>{JSON.stringify(rows,null,2)}</pre>
     </details>

    </div>;

   }

  }

  return <div style={{display:'grid',gap:10}}>

   {value.map((item,index)=><div key={index}
    style={{
     border:'1px solid #e2e8f0',
     padding:12
    }}>

    <Evidence value={item} depth={depth+1}/>

   </div>)}

  </div>;

 }

 if(value&&typeof value==='object'){

  return <div style={{display:'grid',gap:8}}>

   {Object.entries(value).map(([key,item])=>

    item!==null&&typeof item==='object'?

     <details key={key} style={{
      border:'1px solid #e2e8f0',
      borderRadius:6,
      padding:10
     }}>

      <summary style={{
       cursor:'pointer',
       fontWeight:600
      }}>
       {humanize(key)}
       {Array.isArray(item)?` (${item.length})`:''}
      </summary>

      <div style={{marginTop:10}}>
       <Evidence value={item} depth={depth+1}/>
      </div>

     </details>

    :

     <div key={key} style={{
      display:'flex',
      flexWrap:'wrap',
      justifyContent:'space-between',
      gap:12,
      padding:'8px 0',
      borderBottom:'1px solid #f1f5f9'
     }}>

      <span style={{color:'#475569'}}>
       {humanize(key)}
      </span>

      <strong style={{overflowWrap:'anywhere'}}>
       {display(item,key)}
      </strong>

     </div>

   )}

  </div>;

 }

 return <span>{display(value)}</span>;

}

export default function PayrollFinancialOperations(){

 const [group,setGroup]=useState('Payroll workflow');

 const [operation,setOperation]=useState<Operation>(
  GROUPS['Payroll workflow'][0]
 );

 const [values,setValues]=useState<Record<string,string>>({});

 const [token,setToken]=useState('');

 const [busy,setBusy]=useState(false);

 const [error,setError]=useState('');

 const [result,setResult]=useState<unknown>(null);

 const [completed,setCompleted]=useState(false);

 function choose(item:Operation){

  setOperation(item);

  setValues({});

  setResult(null);

  setCompleted(false);

  setError('');

 }

 async function load(event:FormEvent){

  event.preventDefault();

  if(busy)return;

  setError('');

  setResult(null);

  setCompleted(false);

  const query=new URLSearchParams();

  for(const field of operation.fields){

   const value=(values[field.name]||'').trim();

   if(!UUID.test(value)){

    setError(field.label+' must be a valid UUID.');

    return;

   }

   query.set(field.name,value);

  }

  setBusy(true);

  try{

   const headers:Record<string,string>={
    Accept:'application/json'
   };

   if(token.trim()){

    headers.Authorization='Bearer '+token.trim();

   }

   const queryString=query.toString();

   const response=await fetch(

    BASE+'/'+operation.endpoint+
     (queryString?'?'+queryString:''),

    {
     method:'GET',
     credentials:'same-origin',
     cache:'no-store',
     headers
    }

   );

   const raw=await response.text();

   let data:unknown;

   try{

    data=JSON.parse(raw);

   }catch{

    throw new Error(
     'The API returned a non-JSON response.'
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
      ?'Authentication required. Use an authorized payroll session.'

      :response.status===403
       ?'Your account does not have permission for this operation.'

       :message||'API request failed: '+response.status

    );

   }

   setResult(data);

   setCompleted(true);

  }catch(cause){

   setError(
    cause instanceof Error
     ?cause.message
     :'Unable to load financial evidence'
   );

  }finally{

   setBusy(false);

  }

 }

 return <main data-wf-u2-page="admin/payroll-financial-operations" style={{
  background:'#f8fafc',
  color:'#0f172a',
  minHeight:'100vh',
  padding:24,
  fontFamily:'Arial,sans-serif'
 }}>

  <div data-wf-u2-container="true" style={{
   maxWidth:1500,
   margin:'0 auto',
   display:'grid',
   gap:18
  }}>

   <header data-wf-u2-heading="true" style={panel}>

    <a href="/admin" style={{color:'#475569'}}>
     Back to administration
    </a>

    <h1 data-wf-u2-title="true" style={{fontSize:28,marginBottom:8}}>
     Payroll Financial Operations
    </h1>

    <p style={{color:'#64748b'}}>
     Payroll, employee credit, statutory liabilities,
     final settlements and accounting evidence.
    </p>

    <div style={{
     padding:12,
     border:'1px solid #f59e0b',
     background:'#fffbeb',
     borderRadius:8,
     color:'#92400e'
    }}>

     Financial execution is not activated.
     Financial evidence and non-monetary operational workflows are available.

    </div>

   </header>

   <details style={panel}>

    <summary style={{
     cursor:'pointer',
     fontWeight:600
    }}>
     Session authentication
    </summary>

    <p style={{fontSize:13,color:'#64748b'}}>
     If your existing session is not recognized,
     enter an authorized API access token.
     The token is held only in this page's memory.
    </p>

    <input
     type="password"
     autoComplete="off"
     value={token}
     disabled={busy}
     onChange={event=>setToken(event.target.value)}
     placeholder="Optional authorized access token"
     style={inputStyle}
    />

    <button
     type="button"
     disabled={busy}
     onClick={()=>{

      setToken('');

      setResult(null);

      setCompleted(false);

      setError('');

     }}
     style={{marginTop:10,padding:8}}
    >
     Clear token and evidence
    </button>

   </details>

   <nav style={{
    display:'flex',
    flexWrap:'wrap',
    gap:8
   }}>

    {Object.keys(GROUPS).map(name=>

     <button data-wf-u2-tab="true" data-wf-u2-active={group===name} aria-pressed={group===name}
      key={name}
      disabled={busy}
      onClick={()=>{

       setGroup(name);

       choose(GROUPS[name][0]);

      }}
      style={{
       padding:'12px 16px',
       borderRadius:8,
       cursor:'pointer',
       border:'1px solid #cbd5e1',
       background:group===name?'#0f172a':'#fff',
       color:group===name?'#fff':'#0f172a'
      }}
     >

      {name}

     </button>

    )}

   </nav>

   <section data-wf-u2-panel="true" style={panel}>

    <h2 style={{fontSize:20}}>{group}</h2>

    <div style={{
     display:'flex',
     flexWrap:'wrap',
     gap:8
    }}>

     {GROUPS[group].map(item=>

      <button
       key={item.endpoint}
       disabled={busy}
       onClick={()=>choose(item)}
       style={{
        padding:10,
        borderRadius:6,
        cursor:'pointer',
        border:'1px solid #cbd5e1',
        background:
         operation.endpoint===item.endpoint
          ?'#e2e8f0':'#fff',
        color:'#0f172a'
       }}
      >

       {item.title}

      </button>

     )}

    </div>

   </section>

   <section data-wf-u2-panel="true" style={panel}>

    <h2 style={{fontSize:20}}>
     {operation.title}
    </h2>

    <form onSubmit={load} style={{
     display:'grid',
     gap:12
    }}>

     {operation.fields.map(field=>

      <label key={field.name}>

       <span style={{
        display:'block',
        fontWeight:600,
        marginBottom:6
       }}>

        {field.label}

       </span>

       <input
        required
        disabled={busy}
        style={inputStyle}
        value={values[field.name]||''}
        onChange={event=>setValues(previous=>({
         ...previous,
         [field.name]:event.target.value
        }))}
        placeholder="Enter record UUID"
       />

      </label>

     )}

     <button
      type="submit"
      disabled={busy}
      style={{
       background:'#0f172a',
       color:'#fff',
       border:0,
       borderRadius:8,
       padding:13,
       cursor:busy?'wait':'pointer'
      }}
     >

      {busy?'Loading evidence...':'Load records'}

     </button>

    </form>

    {error&&<p role="alert" style={{
     background:'#fef2f2',
     color:'#991b1b',
     padding:12,
     borderRadius:6
    }}>{error}</p>}

   </section>

   <PayrollOperationalForms key={token} token={token}/>

   <SettlementVerificationWorkspace key={'settlement-'+token} token={token}/>

   {completed&&<section data-wf-u2-panel="true" style={panel}>

    <h2 style={{fontSize:20}}>
     Financial evidence
    </h2>

    <Evidence value={result}/>

   </section>}

  </div>

 </main>;

}
