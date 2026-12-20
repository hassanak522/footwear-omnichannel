'use client';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel:React.CSSProperties={

 background:'#ffffff',

 border:'1px solid #e2e8f0',

 borderRadius:12,

 padding:20,

 marginBottom:18

};

const grid:React.CSSProperties={

 display:'grid',

 gridTemplateColumns:

  "repeat(auto-fit,minmax(min(100%,215px),1fr))",

 gap:14

};

const input:React.CSSProperties={

 width:'100%',

 padding:10,

 boxSizing:'border-box',

 border:'1px solid #cbd5e1',

 borderRadius:7,

 background:'#ffffff',

 color:'#0f172a'

};

const button:React.CSSProperties={

 background:'#0f766e',

 color:'#ffffff',

 border:0,

 borderRadius:7,

 padding:'11px 16px',

 fontWeight:600,

 cursor:'pointer'

};

function money(value:any){

 if(value===null||value===undefined){

  return 'Unavailable';

 }

 const raw=String(value);

 const parts=raw.split('.');

 const whole=parts[0].replace(

  /\B(?=(\d{3})+(?!\d))/g,','

 );

 return 'PKR '+whole+'.'+

  (parts[1]??'').padEnd(2,'0').slice(0,2);

}

function label(value:any){

 return String(value??'').replace(/_/g,' ');

}

function currentMonth(){

 const now=new Date();

 return now.toISOString().slice(0,7)+'-01';

}

function nextMonth(){

 const now=new Date();

 return new Date(

  Date.UTC(

   now.getUTCFullYear(),

   now.getUTCMonth()+1,

   1

  )

 ).toISOString().slice(0,10);

}

async function api(path:string){

 const response=await fetch(

  '/api/v1/expenses/'+path,

  {

   credentials:'same-origin',

   cache:'no-store'

  }

 );

 const data=await response.json().catch(()=>null);

 if(!response.ok){

  throw new Error(

   Array.isArray(data?.message)

    ?data.message.join('; ')

    :data?.message??

     'Request failed: '+response.status

  );

 }

 return data;

}

function Table({

 rows,

 columns

}:{

 rows:Row[];

 columns:{

  key:string;

  title:string;

  money?:boolean;

 }[];

}){

 if(!rows.length){

  return <p>No matching records.</p>;

 }

 return <div data-wf-u2-tablewrap="true" className="wf-financial-statement" style={{overflowX:"auto"}}>

  <table data-wf-u2-table="true" style={{

   width:'100%',

   borderCollapse:'collapse',

   fontSize:13

  }}>

   <thead>

    <tr>

     {columns.map(column=>

      <th key={column.key} style={{

       textAlign:'left',

       background:'#f1f5f9',

       padding:10

      }}>

       {column.title}

      </th>

     )}

    </tr>

   </thead>

   <tbody>

    {rows.map((row,index)=>

     <tr key={index}>

      {columns.map(column=>

       <td key={column.key} style={{

        padding:10,

        borderBottom:'1px solid #e2e8f0'

       }}>

        {

         column.money

          ?money(row[column.key])

          :label(row[column.key])

        }

       </td>

      )}

     </tr>

    )}

   </tbody>

  </table>

 </div>;

}

const profitFields=[

 ['Revenue','revenue'],

 ['Less: sales returns','salesReturns'],

 ['Net revenue','netRevenue'],

 ['Less: cost of goods sold','cogs'],

 ['Gross profit','grossProfit'],

 ['Operating expenses','operatingExpenses'],

 ['Operating profit','operatingProfit'],

 ['Other income','otherIncome'],

 ['Other expenses','otherExpenses'],

 ['Profit before income tax','profitBeforeTax'],

 ['Income tax expense','incomeTax'],

 ['Net profit or loss','netProfit']

];

const balanceFields=[

 ['Total assets','assets'],

 ['Total liabilities','liabilities'],

 ['Recorded equity','recordedEquity'],

 ['Accumulated income and expense balance','accumulatedProfit'],

 ['Total equity','totalEquity'],

 ['Total liabilities and equity','totalLiabilitiesAndEquity'],

 ['Balance sheet difference','equationDifference']

];

function Statement({

 data,

 fields

}:{

 data:Row|null;

 fields:string[][];

}){

 if(!data){

  return <p style={{color:'#92400e'}}>

   Statement unavailable. Classify the ledger accounts

   and resolve journal integrity problems first.

  </p>;

 }

 return <Table

  rows={fields.map(([name,key])=>({

   name,

   amount:data[key]

  }))}

  columns={[

   {key:'name',title:'Financial classification'},

   {key:'amount',title:'Amount',money:true}

  ]}

 />;

}


function FinanceCompletionWorkspace({
 session,
 locationId,
 from,
 until
}:{
 session:Row;
 locationId:string;
 from:string;
 until:string;
}){

 const [register,setRegister]=useState<Row|null>(null);

 const [kind,setKind]=useState('HISTORICAL_MATCH');

 const [sourceType,setSourceType]=useState('');
 const [sourceId,setSourceId]=useState('');
 const [journalId,setJournalId]=useState('');

 const [reference,setReference]=useState('');
 const [note,setNote]=useState('');

 const [decisionNote,setDecisionNote]=useState('');
 const [ownerPassword,setOwnerPassword]=useState('');
 const [ownerReason,setOwnerReason]=useState('');
 const [decisionReference,setDecisionReference]=useState('');

 const [requestId,setRequestId]=useState('');

 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 async function reload(){

  const result=await api(
   'accounting/completion/'+locationId
  );

  setRegister(result);

 }

 useEffect(()=>{

  let active=true;

  setRegister(null);
  setError('');
  setNotice('');

  api('accounting/completion/'+locationId)
   .then(result=>{
    if(active)setRegister(result);
   })
   .catch(error=>{
    if(active)setError(error.message);
   });

  return()=>{active=false};

 },[locationId]);

 async function post(path:string,payload:Row){

  const response=await fetch(

   '/api/v1/expenses/accounting/completion'+path,

   {
    method:'POST',
    credentials:'same-origin',
    headers:{
     'Content-Type':'application/json'
    },
    body:JSON.stringify(payload)
   }

  );

  const result=await response.json().catch(()=>null);

  if(!response.ok){

   throw new Error(
    Array.isArray(result?.message)
     ?result.message.join('; ')
     :result?.message??(
      'Request failed: '+response.status
     )
   );

  }

  return result;

 }

 async function run(work:()=>Promise<void>){

  setBusy(true);
  setError('');
  setNotice('');

  try{

   await work();

  }catch(error){

   setError(
    error instanceof Error
     ?error.message
     :String(error)
   );

  }finally{

   setBusy(false);

  }

 }

 function selectCandidate(
  caseKind:string,
  eventType:string,
  eventId:string,
  candidateId:string
 ){

  if(requestId){

   setError(
    'Resolve the outstanding request before selecting another case'
   );

   return;

  }

  setKind(caseKind);
  setSourceType(eventType);
  setSourceId(eventId);
  setJournalId(candidateId);

 }

 async function prepare(){

  const id=requestId||crypto.randomUUID();

  setRequestId(id);

  const payload:Row={
   requestId:id,
   locationId,
   kind,
   documentReference:reference.trim(),
   note:note.trim()
  };

  if(
   kind==='HISTORICAL_MATCH'||
   kind==='ACCOUNTING_EXCEPTION'
  ){

   payload.sourceType=sourceType.trim();
   payload.sourceId=sourceId.trim();

  }

  if(
   kind!=='CLOSING_REVIEW'&&
   journalId.trim()
  ){

   payload.candidateJournalId=journalId.trim();

  }

  if(kind==='CLOSING_REVIEW'){

   payload.from=from;
   payload.until=until;

  }

  await post('',payload);

  setRequestId('');
  setReference('');
  setNote('');
  setSourceId('');
  setJournalId('');

  setNotice(
   'Finance case prepared. Independent decision required.'
  );

  await reload();

 }

 async function decide(c:Row,decision:string){

  if(!window.confirm(

   decision==='ACCEPTED'&&
   c.kind==='MANUAL_COMPENSATION'

    ?'Approve permanent compensation of this standalone manual journal?'

    :'Confirm permanent finance case decision?'

  ))return;

  const result=await post(

   '/'+c.id+'/decision',

   {
    decision,
    note:decisionNote.trim(),
    documentReference:decisionReference.trim(),
    ...(c.preparedById===session.actorId&&c.kind==='HISTORICAL_MATCH'&&decision==='ACCEPTED'?{ownerConfirmation:'AUTHORIZE AS OWNER',ownerPassword,ownerReason:ownerReason.trim()}:{})
   }

  );

  setDecisionNote('');
  setDecisionReference('');
  setOwnerPassword('');
  setOwnerReason('');

  setNotice(

   result.journalId

    ?'Compensating journal posted: '+result.journalId

    :'Finance decision recorded.'

  );

  await reload();

 }

 const enabled=Boolean(register?.completionEnabled);
 const exactMatchEnabled=Boolean(register?.exactHistoricalMatchEnabled);
 const canExecute=(caseKind:string)=>enabled||(caseKind==='HISTORICAL_MATCH'&&exactMatchEnabled);
 const canOwnerDecide=(c:Row)=>c.kind==='HISTORICAL_MATCH'&&c.preparedById===session.actorId&&Boolean(register?.canOwnerAuthorize)&&exactMatchEnabled;

 const requiresSource=

  kind==='HISTORICAL_MATCH'||

  kind==='ACCOUNTING_EXCEPTION';

 const requiresJournal=

  kind==='HISTORICAL_MATCH'||

  kind==='MANUAL_COMPENSATION';

 const validPreparation=

  note.trim().length>=20&&

  reference.trim().length>=3&&

  (!requiresSource||
   (sourceType.trim()&&sourceId.trim()))&&

  (!requiresJournal||journalId.trim());

 return <section data-wf-u2-panel="true" style={panel}>

  <h2>Financial completion and reconciliation</h2>

  {/* R12_F5E_COMMERCIAL_COST_AUTHORIZATION */}

  <div style={{
   background:'#f8fafc',
   border:'1px solid #cbd5e1',
   padding:14,
   borderRadius:8,
   marginBottom:15
  }}>

   <h3>Commercial cost allocation</h3>

   <p>
    Prepare an ACCOUNTING_EXCEPTION case using
    the original commercial source identifier and
    original clearing journal identifier.
   </p>

   <p>
    Supported source types:
    SUPPLIER_DISCOUNT_CLEARING,
    SUPPLIER_CREDIT_CLEARING and
    PROCUREMENT_INVOICE for denied input tax.
   </p>

   <p>
    Include [COGS_ALLOCATION] and the original
    commercial document reference in both notes.
    Both reviewers must confirm the same evidence reference.
   </p>

   <p>
    Supplier credits also require [PRICE_ONLY_CREDIT].
    Denied input tax requires [INPUT_TAX_DENIED]
    and [NO_TAX_RECOVERY].
   </p>

   <p>
    Acceptance verifies the isolated, fully-sold inventory
    cost sequence. It creates a journal posting candidate,
    not an immediate general ledger entry.
   </p>

   <p>
    Complete the resulting COMMERCIAL_COGS_ALLOCATION
    event in Accounting Integration. The independent
    allocation authorizer must approve the final journal.
   </p>

   <a href="/admin/accounting-integration">
    Open Accounting Integration
   </a>

  </div>

  <p style={{color:'#64748b'}}>

   Historical matching verifies existing ledger entries.

   Exception acceptance records supporting evidence only.

   Closing review does not itself create a financial period lock. An independently accepted review is required before the approving finance user can request the exact period lock. Outstanding accounting exceptions may block locking.

  </p>

  <p>

   Financial completion execution:

   {' '}{enabled?'Enabled':'Disabled'} · Exact pre-cutover matching: {exactMatchEnabled?'Available':'Unavailable'}

  </p>

  <p>

   Manual compensation execution:

   {' '}{register?.compensationEnabled?'Enabled':'Disabled'}

  </p>

  {error&&<p style={{color:'#991b1b'}}>{error}</p>}

  {notice&&<p style={{color:'#166534'}}>{notice}</p>}

  <button

   style={button}

   disabled={busy}

   onClick={()=>run(reload)}

  >

   Refresh financial cases

  </button>

  <h3>Historical journal candidates</h3>

  <p style={{color:'#92400e'}}>

   A matching source identifier alone is insufficient.

   Account codes, accounting period and debit and credit

   amounts must reconcile exactly.

  </p>

  {!register?.historicalCandidates?.length&&

   <p>No historical candidates returned.</p>

  }

  {(register?.historicalCandidates??[]).map(

   (r:Row,index:number)=>

   <div key={index} style={{

    padding:12,

    borderBottom:'1px solid #e2e8f0'

   }}>

    <strong>{label(r.eventType)}</strong>

    {' '}{r.reference}

    {' | '}{money(r.amount)}

    <p>Existing journal: {r.externalKey}</p>

    <button

     style={button}

     disabled={busy||Boolean(requestId)}

     onClick={()=>selectCandidate(

      'HISTORICAL_MATCH',

      r.eventType,

      r.sourceId,

      r.journalId

     )}

    >

     Select reconciliation candidate

    </button>

   </div>

  )}

  <h3>Standalone manual journal candidates</h3>

  {!register?.manualJournals?.length&&

   <p>No eligible manual candidates returned.</p>

  }

  {(register?.manualJournals??[]).map((r:Row)=>

   <div key={r.id} style={{

    padding:12,

    borderBottom:'1px solid #e2e8f0'

   }}>

    <strong>{r.externalKey}</strong>

    <p>{r.description}</p>

    <button

     style={button}

     disabled={busy||Boolean(requestId)}

     onClick={()=>selectCandidate(

      'MANUAL_COMPENSATION',

      '',

      '',

      r.id

     )}

    >

     Select manual journal

    </button>

   </div>

  )}

  <h3>Prepare finance completion case</h3>

  <div style={grid}>

   <label>

    Case type

    <select

     style={input}

     value={kind}

     disabled={busy||Boolean(requestId)}

     onChange={e=>{

      setKind(e.target.value);

      setSourceType('');

      setSourceId('');

      setJournalId('');

     }}

    >

     <option value="HISTORICAL_MATCH">

      Exact historical journal reconciliation

     </option>

     <option value="ACCOUNTING_EXCEPTION">

      Accounting allocation exception

     </option>

     <option value="MANUAL_COMPENSATION">

      Standalone manual journal compensation

     </option>

     <option value="CLOSING_REVIEW">

      Financial period review

     </option>

    </select>

   </label>

   {requiresSource&&<>

    <label>

     Source event or exception type

     <input

      style={input}

      value={sourceType}

      disabled={busy||Boolean(requestId)}

      onChange={e=>setSourceType(e.target.value)}

     />

    </label>

    <label>

     Source identifier

     <input

      style={input}

      value={sourceId}

      disabled={busy||Boolean(requestId)}

      onChange={e=>setSourceId(e.target.value)}

     />

    </label>

   </>}

   {kind!=='CLOSING_REVIEW'&&

    <label>

     Candidate or supporting journal ID

     <input

      style={input}

      value={journalId}

      disabled={busy||Boolean(requestId)}

      onChange={e=>setJournalId(e.target.value)}

     />

    </label>

   }

   <label>

    Supporting document reference

    <input

     style={input}

     value={reference}

     maxLength={200}

     disabled={busy||Boolean(requestId)}

     onChange={e=>setReference(e.target.value)}

    />

   </label>

  </div>

  {kind==='CLOSING_REVIEW'&&

   <p>

    Selected reporting period: {from} until {until} (exclusive).

    Acceptance records independent review evidence only.

   </p>

  }

  <label>

   Finance justification

   <textarea

    style={input}

    rows={4}

    maxLength={1000}

    value={note}

    disabled={busy||Boolean(requestId)}

    onChange={e=>setNote(e.target.value)}

   />

  </label>

  {requestId&&<>

   <p style={{color:'#92400e'}}>

    Outstanding request identifier: {requestId}.

    Retry this unchanged request if its result is uncertain.

   </p>

   <button

    style={{...button,background:'#475569'}}

    disabled={busy}

    onClick={()=>{

     if(window.confirm(

      'Discard the local request identifier? First refresh and verify whether the original request was already recorded.'

     )){

      setRequestId('');

     }

    }}

   >

    Reset local request after verification

   </button>

  </>}

  {' '}

  <button

   style={button}

   disabled={

    busy||

    !canExecute(kind)||

    !validPreparation

   }

   onClick={()=>run(prepare)}

  >

   {requestId?'Retry same finance case':'Prepare finance case'}

  </button>

  <h3>Finance evidence review</h3>
  {register?.canOwnerAuthorize&&<div style={grid}><label>Owner reason for exact historical match<input style={input} maxLength={500} value={ownerReason} onChange={e=>setOwnerReason(e.target.value)} disabled={busy}/></label><label>Owner password<input style={input} type="password" autoComplete="current-password" value={ownerPassword} onChange={e=>setOwnerPassword(e.target.value)} disabled={busy}/></label></div>}

  <div style={grid}>

   <label>

    Decision justification

    <textarea

     style={input}

     rows={3}

     maxLength={1000}

     value={decisionNote}

     disabled={busy}

     onChange={e=>setDecisionNote(e.target.value)}

    />

   </label>

   <label>

    Independent evidence reference

    <input

     style={input}

     maxLength={200}

     value={decisionReference}

     disabled={busy}

     onChange={e=>setDecisionReference(e.target.value)}

    />

   </label>

  </div>

  {!register?.cases?.length&&

   <p>No finance cases returned.</p>

  }

  {(register?.cases??[]).map((c:Row)=>

   <div key={c.id} style={{

    marginTop:12,

    padding:14,

    border:'1px solid #e2e8f0',

    borderRadius:8

   }}>

    <strong>{label(c.kind)}</strong>

    {' | '}{c.status}

    <p>Case ID: {c.id}</p>

    <p>Evidence reference: {c.documentReference}</p>

    <p>{c.note}</p>

    {c.sourceType&&<p>

     Source: {c.sourceType} / {c.sourceId}

    </p>}

    {c.candidateJournalId&&<p>

     Candidate journal: {c.candidateJournalId}

    </p>}

    {c.periodStart&&<p>

     Period: {String(c.periodStart).slice(0,10)}

     {' to '}{String(c.periodEnd).slice(0,10)}

     {' (exclusive)'}

    </p>}

    {c.snapshot?.length>0&&

     <Table

      rows={c.snapshot}

      columns={[

       {key:'accountCode',title:'Account'},

       {key:'debit',title:'Original debit',money:true},

       {key:'credit',title:'Original credit',money:true}

      ]}

     />

    }

    {c.kind==='HISTORICAL_MATCH'&&

     c.status==='ACCEPTED'&&

     <p>

      Current verification:

      {' '}{c.currentlyVerified

       ?'Verified'

       :'Reconciliation required'}

     </p>

    }

    {c.compensationJournalId&&

     <p>

      Compensating journal: {c.compensationJournalId}

     </p>

    }

    {c.decisionNote&&<p>

     Decision evidence: {c.decisionNote}

    </p>}

    {c.decisionReference&&<p>

     Independent reference: {c.decisionReference}

    </p>}

    {c.status==='PENDING'&&

     c.preparedById===session.actorId&&!canOwnerDecide(c)&&

     <p>Awaiting independent finance approval.</p>

    }

    {c.status==='PENDING'&&

     (c.preparedById!==session.actorId||canOwnerDecide(c))&&<>

      <button

       style={button}

       disabled={

        busy||

        !canExecute(c.kind)||
        (canOwnerDecide(c)&&(!ownerPassword||ownerReason.trim().length<10))||

        (

         c.kind==='MANUAL_COMPENSATION'&&

         !register?.compensationEnabled

        )||

        decisionNote.trim().length<20||

        decisionReference.trim().length<3

       }

       onClick={()=>run(()=>decide(c,'ACCEPTED'))}

      >

       {c.kind==='MANUAL_COMPENSATION'

        ?'Approve and post compensation'

        :'Accept finance evidence'}

      </button>

      {' '}

      <button

       style={{...button,background:'#991b1b'}}

       disabled={

        busy||

        !canExecute(c.kind)||c.preparedById===session.actorId||

        decisionNote.trim().length<20||

        decisionReference.trim().length<3

       }

       onClick={()=>run(()=>decide(c,'REJECTED'))}

      >

       Reject case

      </button>

     </>

    }

   </div>

  )}

  <p style={{color:'#64748b'}}>

   Regenerate the main financial report after recording

   reconciliation or compensation decisions.

   Detailed case records are limited to 500.

   Candidate lists are limited to 250 records each.

  </p>

 </section>;

}

export default function FinancialStatementsPage(){

 const [session,setSession]=useState<Row|null>(null);

 const [scope,setScope]=useState('');

 const [from,setFrom]=useState(currentMonth);

 const [until,setUntil]=useState(nextMonth);

 const [data,setData]=useState<Row|null>(null);

 const [busy,setBusy]=useState(false);

 const [error,setError]=useState('');

 const [tab,setTab]=useState('Overview');

 useEffect(()=>{

  let active=true;

  api('session').then(result=>{

   if(!active)return;

   if(!result.canApprove){

    setError('Finance authorization required');

    return;

   }

   setSession(result);

   setScope(

    result.canConsolidate

     ?'enterprise'

     :result.locations?.[0]?.id??''

   );

  }).catch(error=>{

   if(active)setError(error.message);

  });

  return()=>{active=false};

 },[]);

 async function load(){

  setBusy(true);

  setError('');

  setData(null);

  try{

   if(!scope||!from||!until){

    throw new Error(

     'Select reporting scope and period'

    );

   }

   const params=new URLSearchParams({

    from,

    until

   });

   const result=await api(

    'accounting/statements/'+scope+

    '?'+params.toString()

   );

   setData(result);

  }catch(error){

   setError(

    error instanceof Error

     ?error.message

     :String(error)

   );

  }finally{

   setBusy(false);

  }

 }

 function exportReport(

  name:string,

  rows:any[][]

 ){

  const escape=(value:any)=>{

   let text=String(value??'');

   if(

    /^[=+\-@\t\r]/.test(text)&&

    !/^-?\d+(\.\d+)?$/.test(text)

   ){

    text="'"+text;

   }

   return '"'+text.replace(/"/g,'""')+'"';

  };

  const csv=rows.map(

   row=>row.map(escape).join(',')

  ).join('\r\n');

  const url=URL.createObjectURL(

   new Blob(['\uFEFF',csv],{

    type:'text/csv;charset=utf-8'

   })

  );

  const anchor=document.createElement('a');

  anchor.href=url;

  anchor.download=name+'-'+from+'.csv';

  anchor.click();

  URL.revokeObjectURL(url);

 }

 function exportTrialBalance(){

  if(!data)return;

  exportReport('royal-step-trial-balance',[

   [

    'Account',

    'Classification',

    'Opening net debit',

    'Period debit',

    'Period credit',

    'Closing net debit'

   ],

   ...data.trialBalance.map((row:Row)=>[

    row.accountCode,

    row.accountClass,

    row.openingNetDebit,

    row.periodDebit,

    row.periodCredit,

    row.closingNetDebit

   ])

  ]);

 }

 function exportStatements(){

  if(!data?.profitAndLoss||!data?.balanceSheet)return;

  exportReport('royal-step-provisional-statements',[

   ['Status','PROVISIONAL - NOT CERTIFIED'],

   ['Scope',data.scope],

   ['Location',data.location?.code??'Enterprise'],

   ['From',data.period.from],

   ['Until exclusive',data.period.untilExclusive],

   ['Basis',data.reportingBasis],

   ['Profit and loss','Amount PKR'],

   ...profitFields.map(([name,key])=>[

    name,data.profitAndLoss[key]

   ]),

   [],

   ['Balance sheet','Amount PKR'],

   ...balanceFields.map(([name,key])=>[

    name,data.balanceSheet[key]

   ]),

   [],

   ['Closing readiness',data.closingReadiness.status],

   ...data.closingReadiness.blockers.map(

    (item:string)=>['Blocker',item]

   )

  ]);

 }

 function exportClosingReadiness(){

  if(!data)return;

  exportReport('royal-step-closing-readiness',[

   ['Scope',data.scope],

   ['Location',data.location?.code??'Enterprise'],

   ['From',data.period.from],

   ['Until exclusive',data.period.untilExclusive],

   ['Closing status',data.closingReadiness.status],

   ['Automatic period closing','NOT AUTHORIZED'],

   ['Full source completeness verified','NO'],

   ...data.closingReadiness.blockers.map(

    (item:string)=>['Blocker',item]

   ),

   [],

   ['Economic event','Evidence status','Posting status','Events','Source amount'],

   ...data.outstandingEvents.map((row:Row)=>[

    row.eventType,

    row.evidenceState,

    row.postingStatus,

    row.eventCount,

    row.sourceAmount

   ]),

   [],

   ['Exception source','Exception','Events','Source amount'],

   ...data.exceptions.map((row:Row)=>[

    row.sourceType,

    row.exception,

    row.eventCount,

    row.sourceAmount

   ])

  ]);

 }

 return <main data-wf-u2-page="admin/financial-statements" style={{

  background:'#f8fafc',

  color:'#0f172a',

  minHeight:'100vh',

  padding:24,

  fontFamily:'Arial,sans-serif'

 }}>

  <div data-wf-u2-container="true" style={{maxWidth:1500,margin:'0 auto'}}>

   <section data-wf-u2-panel="true" data-wf-u2-heading="true" style={panel}>

    <div data-wf-u2-redundant-nav="true" style={{

     display:'flex',

     gap:18,

     flexWrap:'wrap'

    }}>

     <a href="/admin">Administration</a>

     <a href="/admin/accounting-integration">

      Accounting integration

     </a>

     <a href="/admin/expenses">

      Expenses and petty cash

     </a>

    </div>

    <h1 data-wf-u2-title="true">Financial statements</h1>
<p style={{marginBottom:16}}>
 <a href="/admin/financial-cutover"
    style={{color:'#2563eb',fontWeight:600}}>
  Financial Cutover Governance
 </a>
</p>

    <p>

     General ledger reporting, location balances,

     profit and loss, financial position and

     period-closing readiness.

    </p>

    <p style={{color:'#92400e'}}>

     Provisional management accounts only.

     Existing posted journals are included;

     proposed accounting entries are excluded.

     No period is closed by this workspace.

    </p>

    <div style={grid}>

     <label>

      Reporting scope

      <select

       style={input}

       value={scope}

       disabled={busy}

       onChange={event=>{

        setScope(event.target.value);

        setData(null);

       }}

      >

       <option value="">Select scope</option>

       {session?.canConsolidate&&

        <option value="enterprise">

         Consolidated enterprise

        </option>

       }

       {(session?.locations??[]).map((location:Row)=>

        <option

         key={location.id}

         value={location.id}

        >

         {location.code} - {location.name}

        </option>

       )}

      </select>

     </label>

     <label>

      From date (UTC)

      <input

       type="date"

       style={input}

       value={from}

       disabled={busy}

       onChange={event=>{

        setFrom(event.target.value);

        setData(null);

       }}

      />

     </label>

     <label>

      Until date (exclusive, UTC)

      <input

       type="date"

       style={input}

       value={until}

       disabled={busy}

       onChange={event=>{

        setUntil(event.target.value);

        setData(null);

       }}

      />

     </label>

     <div style={{alignSelf:'end'}}>

      <button

       style={button}

       disabled={busy||!session||!scope}

       onClick={load}

      >

       {busy?'Loading...':'Generate financial reports'}

      </button>

     </div>

    </div>

   </section>

   {error&&<section style={{

    ...panel,

    background:'#fef2f2',

    color:'#991b1b'

   }}>

    {error}

   </section>}

   {data&&<>

    <section data-wf-u2-panel="true" style={panel}>

     <h2>{

      data.scope==='ENTERPRISE'

       ?'Consolidated enterprise'

       :data.location?.name

     }</h2>

     <div style={grid}>

      <div>

       <strong className="wf30c-financial-label">Net revenue</strong>

       <h2>{

        money(data.profitAndLoss?.netRevenue)

       }</h2>

      </div>

      <div>

       <strong className="wf30c-financial-label">Gross profit</strong>

       <h2>{

        money(data.profitAndLoss?.grossProfit)

       }</h2>

      </div>

      <div>

       <strong className="wf30c-financial-label">Net profit or loss</strong>

       <h2>{

        money(data.profitAndLoss?.netProfit)

       }</h2>

      </div>

      <div>

       <strong className="wf30c-financial-label">Financial position</strong>

       <h2>{

        money(data.balanceSheet?.assets)

       }</h2>

      </div>

     </div>

     <p>

      Closing readiness:

      {' '}

      <strong style={{

       color:data.closingReadiness.blockers.length

        ?'#991b1b'

        :'#166534'

      }}>

       {label(data.closingReadiness.status)}

      </strong>

     </p>

     <p style={{color:'#64748b'}}>

      Reports use current POSTED journal status and

      journal creation dates. Historical reversals,

      closing entries and opening balances require

      separate finance reconciliation.

     </p>

    </section>

    <section data-wf-u2-panel="true" style={panel}>

     <div style={{

      display:'flex',

      flexWrap:'wrap',

      gap:8

     }}>

      {[

       'Overview',

       'Trial balance',

       'Profit and loss',

       'Balance sheet',

       'Closing readiness'

      ].map(name=>

       <button data-wf-u2-tab="true" data-wf-u2-active={tab===name} aria-pressed={tab===name}

        key={name}

        style={{

         ...button,

         background:tab===name

          ?'#0f766e'

          :'#475569'

        }}

        onClick={()=>setTab(name)}

       >

        {name}

       </button>

      )}

     </div>

    </section>

    {tab==='Overview'&&<section data-wf-u2-panel="true" style={panel}>

     <div className="wf30c-heading"><span className="wf30c-label">Location reporting</span><h2>Location accounting reconciliation</h2></div>

     <Table

      rows={data.locationResults}

      columns={[

       {key:'locationCode',title:'Location'},

       {key:'locationName',title:'Name'},

       {key:'accountCount',title:'Accounts'},

       {key:'unclassifiedCount',title:'Unclassified'},

       {key:'periodDebit',title:'Debit',money:true},

       {key:'periodCredit',title:'Credit',money:true},

       {key:'closingDifference',title:'Difference',money:true}

      ]}

     />

     <h3>General ledger integrity</h3>

     <Table

      rows={data.integrity}

      columns={[

       {key:'integrityStatus',title:'Integrity'},

       {key:'journalCount',title:'Journals'},

       {key:'difference',title:'Difference',money:true}

      ]}

     />

    </section>}

    {tab==='Trial balance'&&<section data-wf-u2-panel="true" style={panel}>

     <div className="wf30c-heading"><span className="wf30c-label">General ledger</span><h2>General ledger trial balance</h2></div>

     <button

      style={button}

      onClick={exportTrialBalance}

     >

      Export trial balance CSV

     </button>

     <Table

      rows={data.trialBalance}

      columns={[

       {key:'accountCode',title:'Account code'},

       {key:'accountClass',title:'Classification'},

       {key:'openingNetDebit',title:'Opening net debit',money:true},

       {key:'periodDebit',title:'Period debit',money:true},

       {key:'periodCredit',title:'Period credit',money:true},

       {key:'closingNetDebit',title:'Closing net debit',money:true}

      ]}

     />

     <p>

      Total debit:

      {' '}{money(data.ledgerIntegrity.periodDebit)}

     </p>

     <p>

      Total credit:

      {' '}{money(data.ledgerIntegrity.periodCredit)}

     </p>

     <p>

      Closing balance difference:

      {' '}{money(data.ledgerIntegrity.closingDifference)}

     </p>

     <h3>Accounts requiring classification</h3>

     <Table

      rows={data.unclassified}

      columns={[

       {key:'accountCode',title:'Account code'},

       {key:'closingNetDebit',title:'Balance',money:true}

      ]}

     />

    </section>}

    {tab==='Profit and loss'&&<section data-wf-u2-panel="true" style={panel}>

     <div className="wf30c-heading"><span className="wf30c-label">Income statement</span><h2>Provisional profit and loss statement</h2></div>

     <Statement

      data={data.profitAndLoss}

      fields={profitFields}

     />

     <button

      style={button}

      disabled={

       !data.profitAndLoss||

       !data.balanceSheet

      }

      onClick={exportStatements}

     >

      Export provisional financial statements

     </button>

    </section>}

    {tab==='Balance sheet'&&<section data-wf-u2-panel="true" style={panel}>

     <div className="wf30c-heading"><span className="wf30c-label">Financial position</span><h2>Provisional balance sheet</h2></div>

     <Statement

      data={data.balanceSheet}

      fields={balanceFields}

     />

     <p style={{color:'#64748b'}}>

      Balance sheet amounts include recorded journal

      balances before the exclusive reporting end date.

      They do not independently establish the accuracy

      of historical opening balances.

     </p>

     <button

      style={button}

      disabled={

       !data.profitAndLoss||

       !data.balanceSheet

      }

      onClick={exportStatements}

     >

      Export provisional financial statements

     </button>

    </section>}

    {tab==='Closing readiness'&&<>

     {session?.canConsolidate&&

      scope!=='enterprise'&&

      <FinanceCompletionWorkspace

       key={scope+':'+from+':'+until}

       session={session}

       locationId={scope}

       from={from}

       until={until}

      />

     }

     {scope==='enterprise'&&

      <section data-wf-u2-panel="true" style={panel}>

       Select an individual financial location to

       prepare or decide reconciliation cases.

      </section>

     }

     <section data-wf-u2-panel="true" style={panel}>

      <div className="wf30c-heading"><span className="wf30c-label">Completion</span><h2>Financial completion summary</h2></div>

      <p>

       Currently verified historical matches:

       {' '}{data.historicalMatches?.matchCount??0}

      </p>

      <Table

       rows={data.completionCases??[]}

       columns={[

        {key:'kind',title:'Case type'},

        {key:'status',title:'Status'},

        {key:'caseCount',title:'Cases'}

       ]}

      />

     </section>

     <section data-wf-u2-panel="true" style={panel}>

      <div className="wf30c-heading"><span className="wf30c-label">Period close</span><h2>Financial period closing readiness</h2></div>

      <p>

       This workspace identifies outstanding evidence.

       It does not create, unlock or approve a

       financial period lock.

      </p>

      {data.closingReadiness.blockers.length===0

       ?<p style={{color:'#166534'}}>

         Configured checks passed.

         Independent finance review and full source

         reconciliation are still required.

        </p>

       :<ul style={{color:'#991b1b'}}>

         {data.closingReadiness.blockers.map(

          (item:string)=>

           <li key={item}>{label(item)}</li>

         )}

        </ul>

      }

      <button

       style={button}

       onClick={exportClosingReadiness}

      >

       Export closing readiness report

      </button>

     </section>

     <section data-wf-u2-panel="true" style={panel}>

      <div className="wf30c-heading wf30c-control"><span className="wf30c-label">Outstanding evidence</span><h2>Unposted economic events</h2></div>

      <p style={{color:'#64748b'}}>

       Includes earlier unresolved events before the

       selected reporting end date. These source

       amounts are not additional financial balances.

      </p>

      <Table

       rows={data.outstandingEvents}

       columns={[

        {key:'eventType',title:'Event'},

        {key:'evidenceState',title:'Evidence'},

        {key:'postingStatus',title:'Posting status'},

        {key:'eventCount',title:'Events'},

        {key:'sourceAmount',title:'Source amount',money:true}

       ]}

      />

     </section>

     <section data-wf-u2-panel="true" style={panel}>

      <div className="wf30c-heading wf30c-control"><span className="wf30c-label">Allocation review</span><h2>Unresolved accounting allocations</h2></div>

      <Table

       rows={data.exceptions}

       columns={[

        {key:'sourceType',title:'Source'},

        {key:'exception',title:'Exception'},

        {key:'eventCount',title:'Records'},

        {key:'sourceAmount',title:'Source amount',money:true}

       ]}

      />

     </section>

     <section data-wf-u2-panel="true" style={panel}>

      <div className="wf30c-heading wf30c-control"><span className="wf30c-label">Journal integrity</span><h2>Invalid journals</h2></div>

      <Table

       rows={data.invalidJournals}

       columns={[

        {key:'externalKey',title:'Journal reference'},

        {key:'integrityStatus',title:'Problem'},

        {key:'debit',title:'Debit',money:true},

        {key:'credit',title:'Credit',money:true},

        {key:'difference',title:'Difference',money:true}

       ]}

      />

      <h2>Legacy reversed journals</h2>

      <p>

       Reversed records:

       {' '}{data.reversals.journalCount}

      </p>

      <Table

       rows={data.reversedJournals}

       columns={[

        {key:'externalKey',title:'Journal reference'},

        {key:'sourceType',title:'Source'},

        {key:'createdAt',title:'Original date'},

        {key:'reversedAt',title:'Reversed date'},

        {key:'debit',title:'Original debit',money:true}

       ]}

      />

      <p style={{color:'#64748b'}}>

       Journal detail lists are limited to 250 records.

       Summary counts include the full reporting scope.

      </p>

     </section>

     <section data-wf-u2-panel="true" style={panel}>

      <div className="wf30c-heading wf30c-control"><span className="wf30c-label">Duplicate review</span><h2>Duplicate economic event identifiers</h2></div>

      <Table

       rows={data.duplicateEvents}

       columns={[

        {key:'eventType',title:'Event'},

        {key:'sourceId',title:'Source ID'},

        {key:'locationId',title:'Location'},

        {key:'eventCount',title:'Occurrences'}

       ]}

      />

     </section>

     <section data-wf-u2-panel="true" style={panel}>

      <div className="wf30c-heading"><span className="wf30c-label">Posting history</span><h2>Financial posting batches</h2></div>

      <Table

       rows={data.staging}

       columns={[

        {key:'sourceType',title:'Source'},

        {key:'status',title:'Status'},

        {key:'batchCount',title:'Batches'}

       ]}

      />

      <p>

       Pending accounting reviews:

       {' '}{data.pendingReviews.reviewCount}

      </p>

      <p>

       Pending or approved-unposted expenses:

       {' '}{data.pendingExpenses.requestCount}

      </p>

      <p>

       Cash counts with unadjusted variances:

       {' '}{data.cashVarianceEvidence.unadjustedCount}

      </p>

      <p>

       Net recorded variance evidence:

       {' '}{money(data.cashVarianceEvidence.netVariance)}

      </p>

     </section>

     <section data-wf-u2-panel="true" style={panel}>

      <div className="wf30c-heading"><span className="wf30c-label">Period governance</span><h2>Existing financial period locks</h2></div>

      <Table

       rows={data.locks}

       columns={[

        {key:'locationId',title:'Location'},

        {key:'periodStart',title:'Start'},

        {key:'periodEnd',title:'End'},

        {key:'reason',title:'Reason'},

        {key:'lockedAt',title:'Locked at'}

       ]}

      />

     </section>

    </>}

   </>}

  </div>

 </main>;

}
