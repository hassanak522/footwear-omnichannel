'use client';

import {RecordWorkspace} from '../RecordWorkspace';
import FinanceSections from '../FinanceSections';
import {useEffect,useState} from 'react';
import OperationalTable from '../OperationalTable';
import AccountingAutomation from './AccountingAutomation';

type Row=Record<string,any>;

const panel:React.CSSProperties={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:12,
 padding:20,
 marginBottom:18
};

const input:React.CSSProperties={
 width:'100%',
 padding:10,
 boxSizing:'border-box',
 border:'1px solid #cbd5e1',
 borderRadius:7,
 background:'#fff',
 color:'#0f172a'
};

const button:React.CSSProperties={
 background:'#0f766e',
 color:'#fff',
 border:0,
 borderRadius:7,
 padding:'10px 15px',
 cursor:'pointer',
 fontWeight:600
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,210px),1fr))",
 gap:14
};

function label(value:unknown){
 return String(value??'').replace(/_/g,' ');
}

function money(value:unknown){

 const raw=String(value??'0');

 const parts=raw.split('.');

 const whole=parts[0].replace(
  /\B(?=(\d{3})+(?!\d))/g,','
 );

 return 'PKR '+whole+'.'+
  (parts[1]??'').padEnd(2,'0').slice(0,2);

}

function monthStart(){

 const date=new Date();

 return date.getFullYear()+'-'+
  String(date.getMonth()+1).padStart(2,'0')+'-01';

}

function nextMonthStart(){

 const now=new Date();

 const date=new Date(
  now.getFullYear(),now.getMonth()+1,1
 );

 return date.getFullYear()+'-'+
  String(date.getMonth()+1).padStart(2,'0')+'-01';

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
    :data?.message??('Request failed: '+response.status)
  );

 }

 return data;

}

function Table({
 rows,
 columns,
 select
}:{
 rows:Row[];
 columns:{
  key:string;
  title:string;
  money?:boolean;
  date?:boolean;
 }[];
 select?:(row:Row)=>void;
}){

 if(!rows.length)return <p>No matching records.</p>;

 const headers=columns.map(column=>column.title);

 const sourceDateColumn=columns.findIndex(
  column=>column.date===true
 );

 const sourceDates=sourceDateColumn<0?undefined:
  rows.map(row=>
   String(row[columns[sourceDateColumn].key]??'')
  );

 if(select)headers.push('Actions');

 const cells=rows.map(row=>{

  const values:React.ReactNode[]=columns.map(column=>
   column.money
    ?money(row[column.key])
    :column.date&&row[column.key]
     ?new Date(row[column.key]).toLocaleString()
     :label(row[column.key])
  );

  if(select){

   values.push(
    <button
     type="button"
     style={button}
     onClick={()=>select(row)}
    >
     Inspect
    </button>
   );

  }

  return values;

 });

 return (
  <OperationalTable
   headers={headers}
   rows={cells}
   scope="accounting-register"
   dateColumn={sourceDateColumn}
   sourceDates={sourceDates}
  />
 );

}

export default function AccountingIntegrationPage(){
 const [data,setData]=useState<Row|null>(null);
 const [section,setSection]=useState('readiness');
 const [inspection,setInspection]=useState('Source');
 const destinations={'readiness': 'Readiness', 'evidence': 'Journal evidence', 'trial': 'Trial balance', 'inventory': 'Inventory', 'procurement': 'Procurement', 'refunds': 'Returns and refunds', 'posted': 'Posted journals', 'exceptions': 'Exceptions', 'reviews': 'Review register', 'events': 'Economic events'} as Record<string,string>;
 const available=Object.keys(destinations).filter(key=>!data?.centralPreparationOnly||['readiness','reviews','events'].includes(key));
 const current=available.includes(section)?section:'readiness';
 useEffect(()=>{
  const sync=()=>setSection(window.location.hash.slice(1).replace(/^wf30c-/,''));
  sync();
  window.addEventListener('hashchange',sync);
  return ()=>window.removeEventListener('hashchange',sync);
 },[]);

 const [session,setSession]=useState<Row|null>(null);



 const [locationId,setLocationId]=useState('');

 const [from,setFrom]=useState(monthStart);
 const [until,setUntil]=useState(nextMonthStart);

 const [filter,setFilter]=useState('ALL');

 const [selected,setSelected]=useState<Row|null>(null);

 const [busy,setBusy]=useState(false);

 const [error,setError]=useState('');

 const [postingNote,setPostingNote]=useState('');

 const [postingBusy,setPostingBusy]=useState(false);

 const [postingNotice,setPostingNotice]=useState('');

 const currentReview=(data?.accountingReviews??[]).find(

  (r:Row)=>

   selected&&

   r.eventType===selected.eventType&&

   r.sourceId===selected.sourceId

 );

 useEffect(()=>{

  let active=true;

  api('session').then(result=>{

   if(!active)return;

   if(!result.canApprove&&!result.canPrepareAccounting){

    setError('Accounting preparation or finance manager authorization required');

    return;

   }

   setSession(result);

   setLocationId(result.locations?.[0]?.id??'');

  }).catch(error=>{

   if(active)setError(error.message);

  });

  return()=>{active=false};

 },[]);

 async function load(){

  setBusy(true);
  setError('');
  setSelected(null);
  setData(null);

  try{

   if(!locationId||!from||!until){

    throw new Error(
     'Select location and accounting period'
    );

   }

   const query=new URLSearchParams({from,until});

   const result=await api(
    'accounting/'+locationId+'?'+query.toString()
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

 const rows:Row[]=data?.rows??[];

 const visibleRows=rows.filter(

  x=>filter==='ALL'||x.readinessStatus===filter

 );

 const statuses=Array.from(

  new Set(rows.map(x=>x.readinessStatus))

 );


 async function postAccounting(
  path:string,
  payload:Row
 ){

  const response=await fetch(

   '/api/v1/expenses/accounting/'+path,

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
      'Accounting request failed: '+response.status
     )

   );

  }

  return result;

 }

 async function accountingAction(
  action:'PREPARE'|'POSTED'|'REJECTED'
 ){

  if(!selected||!data||!session){

   setError('Select an accounting event');

   return;

  }

  if(!session.canApprove&&(
   action==='REJECTED'||(action==='PREPARE'&&!selected.centralCanPrepare)||
   (action==='POSTED'&&!selected.centralCanPost)
  )){
   setError('The owner must prepare or decide this accounting event.');
   return;
  }

  if(postingNote.trim().length<20){

   setError(
    'Provide an accounting justification of at least 20 characters'
   );

   return;

  }

  if(
   action!=='REJECTED'&&
   !data.postingEnabled
  ){

   setError('Accounting execution is disabled');

   return;

  }

  if(
   action==='PREPARE'&&
   selected.evidenceState!=='EVIDENCE_PRESENT'
  ){

   setError(
    'Resolve the authoritative accounting evidence exception before preparing a review'
   );

   return;

  }

  if(action==='POSTED'&&!window.confirm(

   'Confirm independent approval of the account codes, source evidence, accounting period and absence of duplicate recognition. Posting creates permanent general ledger entries.'

  ))return;

  if(action==='REJECTED'&&!window.confirm(

   'Reject this accounting review permanently?'

  ))return;

  setPostingBusy(true);

  setError('');

  setPostingNotice('');

  try{

   if(action==='PREPARE'){

    await postAccounting(
     'reviews',
     {
      locationId:data.location.id,
      eventType:selected.eventType,
      sourceId:selected.sourceId,
      note:postingNote.trim()
     }
    );

    setPostingNotice(
     'Accounting review prepared. Independent authorization is required.'
    );

   }else{

    if(!currentReview){

     throw new Error('Accounting review not found');

    }

    const result=await postAccounting(

     'reviews/'+currentReview.id+'/decision',

     {
      decision:action,
      note:postingNote.trim()
     }

    );

    setPostingNotice(

     action==='POSTED'

      ?'Authoritative journal posted: '+result.journalId

      :'Accounting review rejected.'

    );

   }

   setPostingNote('');

   await load();

  }catch(error){

   setError(

    error instanceof Error

     ?error.message

     :String(error)

   );

  }finally{

   setPostingBusy(false);

  }

 }

 function exportEvidence(){

  if(!data)return;

  const escape=(value:unknown)=>{

   let text=String(value??'');

   if(/^[=+\-@\t\r]/.test(text)){
    text="'"+text;
   }

   return '"'+text.replace(/"/g,'""')+'"';

  };

  const records=[

   [
    'Event',
    'Source ID',
    'Reference',
    'Event date',
    'Account classification',
    'Debit',
    'Credit',
    'Readiness',
    'Proposed only'
   ],

   ...visibleRows.flatMap(row=>{

    const lines:Row[]=
     row.proposedLines?.length
      ?row.proposedLines
      :[{}];

    return lines.map(line=>[

     row.eventType,
     row.sourceId,
     row.reference,
     row.eventAt,
     line.accountRole??'',
     line.debit??'',
     line.credit??'',
     row.readinessStatus,
     'YES'

    ]);

   })

  ];

  const csv=records.map(

   row=>row.map(escape).join(',')

  ).join('\r\n');

  const url=URL.createObjectURL(

   new Blob([csv],{
    type:'text/csv;charset=utf-8'
   })

  );

  const link=document.createElement('a');

  link.href=url;

  link.download=
   'accounting-evidence-'+from+'.csv';

  link.click();

  URL.revokeObjectURL(url);

 }

 return <main data-wf-u2-page="admin/accounting-integration" style={{
  background:'#f8fafc',
  color:'#0f172a',
  minHeight:'100vh',
  padding:24,
  fontFamily:'Arial,sans-serif'
 }}>

  <div data-wf-u2-container="true" style={{maxWidth:1550,margin:'0 auto'}}>

   <section data-wf-u2-panel="true" data-wf-u2-heading="true" style={panel}>

    <div data-wf-u2-redundant-nav="true" style={{
     display:'flex',
     gap:18,
     flexWrap:'wrap'
    }}>

     <a href="/admin">Administration</a>

     <a href="/admin/commercial-settlements">
      Supplier credits and commercial settlements
     </a>

     <a href="/admin/financial-statements">

      Financial statements and closing readiness

     </a>

     <a href="/admin/expenses">
      Expenses and petty cash
     </a>

     <a href="/admin/finance-workspace">
      Existing finance workspace
     </a>

    </div>

    <h1 data-wf-u2-title="true">Accounting integration</h1>

    <p>
     Consolidated operational evidence and proposed
     double-entry accounting classifications.
    </p>

    <p style={{color:'#92400e'}}>
     Proposed entries are not posted journals.
     Actual posting requires an approved account mapping,
     an eligible accounting period and independent review.
     Routine automation is governed by the separately authorized policy below.
    </p>

    <div style={grid}>

     <label>
      Financial location

      <select
       style={input}
       value={locationId}
       disabled={busy}
       onChange={e=>{
        setLocationId(e.target.value);
        setData(null);
        setSelected(null);
       }}
      >

       <option value="">Select location</option>

       {(session?.locations??[]).map((x:Row)=>

        <option key={x.id} value={x.id}>
         {x.code} - {x.name}
        </option>

       )}

      </select>

     </label>

     <label>
      From date, inclusive

      <input
       type="date"
       style={input}
       value={from}
       disabled={busy}
       onChange={e=>{
        setFrom(e.target.value);
        setData(null);
       }}
      />

     </label>

     <label>
      Until date, exclusive

      <input
       type="date"
       style={input}
       value={until}
       disabled={busy}
       onChange={e=>{
        setUntil(e.target.value);
        setData(null);
       }}
      />

     </label>

     <div style={{alignSelf:'end'}}>

      <button
       style={button}
       disabled={busy||!session||!locationId}
       onClick={load}
      >
       {busy?'Loading...':'Load accounting evidence'}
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

   {postingNotice&&<section style={{
    ...panel,
    color:'#166534',
    background:'#f0fdf4'
   }}>
    {postingNotice}
   </section>}

   {session?.canApprove&&<AccountingAutomation locationId={locationId} from={from} until={until} loaded={data} onRefresh={load}/>}

   {data&&<>

    <FinanceSections label="Accounting sections" value={destinations[current]}
     options={available.map(key=>destinations[key])} disabled={busy||postingBusy}
     onChange={name=>{
      const key=available.find(k=>destinations[k]===name);
      if(!key||key===current)return;
      window.history.pushState(window.history.state,'','#wf30c-'+key);
      setSection(key);
     }}/>
    {current==='readiness'&&    <section data-wf-u2-panel="true" style={panel}>
<div id="wf30c-readiness" className="wf30c-heading">
<span className="wf30c-label">Readiness</span>
<h2>Accounting readiness summary</h2>
</div>

     {data.centralPreparationOnly&&<p>Assigned warehouse routine accounting. Prepare reviews for the owner; only independently owner-verified wholesale payments with an owner or system review can be posted by the central account.</p>}
     <div style={grid}>

      <div>
       <strong>Economic events</strong>
       <h2>{data.eventCount}</h2>
      </div>

      <div>
       <strong>Loaded detailed records</strong>
       <h2>{rows.length}</h2>
      </div>

      <div>
       <strong>Actual journal posting</strong>
       <h2>{
        data.postingEnabled
         ?'Controlled review'
         :'Disabled'
       }</h2>
      </div>

     </div>

     {Number(data.eventCount)>rows.length&&

      <p style={{color:'#92400e'}}>
       Detailed records are limited to 1,000.
       Summary totals include the full selected period.
       Narrow the date range to review all evidence.
      </p>

     }

     <Table

      rows={data.summary??[]}

      columns={[
       {key:'eventType',title:'Economic event'},
       {key:'readinessStatus',title:'Readiness'},
       {key:'eventCount',title:'Events'},
       {key:'proposedDebit',title:'Proposed debit',money:true},
       {key:'proposedCredit',title:'Proposed credit',money:true}
      ]}

     />

    </section>}
    {!data.centralPreparationOnly&&<>
    {current==='evidence'&&    <section data-wf-u2-panel="true" style={panel}>

     <div id="wf30c-evidence" className="wf30c-heading">
<span className="wf30c-label">Journal evidence</span>
<h2>Existing financial journal evidence</h2>
</div>

     <p>
      These amounts come from the existing FinanceJournal
      and FinanceJournalLine records. They are separate
      from proposed entries in Economic events.
     </p>

     <Table
      rows={data.journalSummary??[]}
      columns={[
       {key:'status',title:'Journal status'},
       {key:'journalCount',title:'Journals'},
       {key:'debit',title:'Recorded debit',money:true},
       {key:'credit',title:'Recorded credit',money:true}
      ]}
     />

     <p style={{color:'#64748b'}}>
      This is a journal activity summary, not a complete
      trial balance or financial statement.
     </p>

    </section>}
    {current==='trial'&&    <section data-wf-u2-panel="true" style={panel}>

     <div id="wf30c-trial" className="wf30c-heading">
<span className="wf30c-label">Trial balance</span>
<h2>General ledger trial balance</h2>
</div>

     <p style={{color:'#64748b'}}>

      Includes actual journals currently marked POSTED.
      Opening balances include posted journal activity
      before the selected start date. This is not yet
      a complete enterprise financial statement.

     </p>

     <Table

      rows={data.trialBalance??[]}

      columns={[
       {
        key:'accountCode',
        title:'Account'
       },
       {
        key:'openingNetDebit',
        title:'Opening net debit',
        money:true
       },
       {
        key:'periodDebit',
        title:'Period debit',
        money:true
       },
       {
        key:'periodCredit',
        title:'Period credit',
        money:true
       },
       {
        key:'closingNetDebit',
        title:'Closing net debit',
        money:true
       }
      ]}

     />

    </section>}
    {current==='inventory'&&    <section data-wf-u2-panel="true" style={panel}>

     <div id="wf30c-inventory" className="wf30c-heading">
<span className="wf30c-label">Inventory</span>
<h2>Inventory costing reconciliation</h2>
</div>

     <p style={{color:'#64748b'}}>

      Authoritative inventory costing activity.
      These records are reconciliation evidence,
      not additional general ledger postings.

     </p>

     <Table

      rows={data.inventoryEvidence??[]}

      columns={[
       {key:'eventType',title:'Cost event'},
       {key:'referenceType',title:'Source'},
       {key:'eventCount',title:'Events'},
       {key:'quantityDelta',title:'Quantity movement'},
       {key:'valueDelta',title:'Inventory value movement',money:true}
      ]}

     />

    </section>}
    {current==='procurement'&&    <section data-wf-u2-panel="true" style={panel}>

     <div id="wf30c-procurement" className="wf30c-heading">
<span className="wf30c-label">Procurement</span>
<h2>Procurement financial reconciliation</h2>
</div>

     <Table

      rows={data.supplierEvidence??[]}

      columns={[
       {key:'kind',title:'Supplier payable event'},
       {key:'eventCount',title:'Events'},
       {key:'amount',title:'Amount',money:true}
      ]}

     />

     <h3>Verified supplier settlements</h3>

     <p>
      Settlement records:
      {' '}{data.supplierSettlements?.settlementCount??0}
     </p>

     <p>

      Settlement amount:

      {' '}

      <strong>{
       money(data.supplierSettlements?.amount)
      }</strong>

     </p>

     <p style={{color:'#92400e'}}>

      Supplier and purchasing records require reconciliation
      with inventory receipts, existing staged batches and
      existing journal entries before authoritative posting.

     </p>

    </section>}
    {current==='refunds'&&    <section data-wf-u2-panel="true" style={panel}>

     <div id="wf30c-refunds" className="wf30c-heading">
<span className="wf30c-label">Returns and refunds</span>
<h2>Retail returns and refund liabilities</h2>
</div>

     <p style={{color:'#64748b'}}>

      Operational return balances for the selected location.

      These balances are not an as-of-date general ledger

      balance and do not include accounting exceptions.

     </p>

     <div style={grid}>

      <div>

       <strong>Approved retail returns</strong>

       <h2>{
        money(data.retailLiabilities?.approvedReturnValue)
       }</h2>

      </div>

      <div>

       <strong>Recorded refund payments</strong>

       <h2>{
        money(data.retailLiabilities?.recordedRefundPayments)
       }</h2>

      </div>

      <div>

       <strong>Recorded exchange credits</strong>

       <h2>{
        money(data.retailLiabilities?.recordedExchangeCredit)
       }</h2>

      </div>

      <div>

       <strong>Outstanding operational refund liability</strong>

       <h2>{
        money(data.retailLiabilities?.operationalRefundLiability)
       }</h2>

      </div>

     </div>

    </section>}
    {current==='posted'&&    <section data-wf-u2-panel="true" style={panel}>

     <div id="wf30c-posted" className="wf30c-heading">
<span className="wf30c-label">Posted journals</span>
<h2>Posted retail and inventory transfer journals</h2>
</div>

     <Table

      rows={data.retailJournalSummary??[]}

      columns={[
       {key:'eventType',title:'Accounting event'},
       {key:'journalCount',title:'Posted journals'},
       {key:'debit',title:'Debit',money:true},
       {key:'credit',title:'Credit',money:true}
      ]}

     />

     <p style={{color:'#64748b'}}>

      Transfer journals use an approved shared enterprise

      inventory-in-transit account. Individual location

      activity does not represent consolidated transit balances.

     </p>

    </section>}
    {current==='exceptions'&&    <section data-wf-u2-panel="true" style={panel}>

     <div id="wf30c-exceptions" className="wf30c-heading wf30c-control">
<span className="wf30c-label">Exceptions</span>
<h2>Unresolved procurement and valuation accounting</h2>
</div>

     <p style={{color:'#92400e'}}>

      The following records require additional financial

      allocation or reconciliation before journal recognition.

      No accounts are automatically assigned to these exceptions.

     </p>

     <Table

      rows={data.unresolvedAccounting??[]}

      columns={[
       {key:'sourceType',title:'Source'},
       {key:'reference',title:'Reference'},
       {key:'amount',title:'Source amount',money:true},
       {key:'exception',title:'Accounting exception'},
       {key:'eventAt',title:'Date',date:true}
      ]}

     />

    </section>}
    </>}
    {current==='reviews'&&    <section data-wf-u2-panel="true" style={panel}>

     <div id="wf30c-reviews" className="wf30c-heading">
<span className="wf30c-label">Review register</span>
<h2>Accounting review and posting register</h2>
</div>

     <Table

      rows={data.accountingReviews??[]}

      columns={[
       {key:'eventType',title:'Economic event'},
       {key:'sourceId',title:'Source ID'},
       {key:'status',title:'Review status'},
       {key:'journalId',title:'Journal ID'},
       {key:'createdAt',title:'Prepared at',date:true},
       {key:'decidedAt',title:'Decision at',date:true}
      ]}

     />

    </section>}
    {current==='events'&&    <section data-wf-u2-panel="true" style={panel}>

     <div id="wf30c-events" className="wf30c-heading">
<span className="wf30c-label">Economic events</span>
<h2>Economic event register</h2>
</div>

     <div style={grid}>

      <label>
       Readiness filter

       <select
        style={input}
        value={filter}
        onChange={e=>setFilter(e.target.value)}
       >

        <option value="ALL">All statuses</option>

        {statuses.map(status=>

         <option key={status} value={status}>
          {label(status)}
         </option>

        )}

       </select>

      </label>

      <div style={{alignSelf:'end'}}>

       <button
        style={button}
        disabled={!visibleRows.length}
        onClick={exportEvidence}
       >
        Export proposed accounting evidence
       </button>

      </div>

     </div>

     <Table

      rows={visibleRows}

      select={row=>{

       setSelected(row);setInspection('Source');setError('');

       setPostingNote('');

      }}

      columns={[
       {key:'eventType',title:'Event'},
       {key:'reference',title:'Reference'},
       {key:'amount',title:'Source amount',money:true},
       {key:'channel',title:'Payment / channel'},
       {key:'readinessStatus',title:'Readiness'},
       {key:'postingStatus',title:'Posting status'},
       {key:'candidateJournalCount',title:'Possible journals'},
       {key:'candidateBatchCount',title:'Possible batches'},
       {key:'eventAt',title:'Event date',date:true}
      ]}

     />

    </section>}
    {selected&&<RecordWorkspace title={label(selected.eventType)}
     subtitle={String(selected.reference||selected.sourceId)+' · '+money(selected.amount)}
     sections={['Source','Entry','Review and post','Matches']} current={inspection}
     onSelect={setInspection} busy={busy||postingBusy}
     feedback={error?<p role="alert">{error}</p>:null}
     onBack={()=>{
      if(postingNote&&!window.confirm('Discard the unsaved posting note?'))return;
      setPostingNote('');setSelected(null);
     }}>
  {inspection==='Source'&&<>
     <p>Reference: {selected.reference}</p>

     <p>Source ID: {selected.sourceId}</p>

     <p>Source amount: {money(selected.amount)}</p>

     <p>Evidence: {label(selected.evidenceState)}</p>

     <p>
      Period locked: {selected.periodLocked?'Yes':'No'}
     </p>

     <p>
      Readiness: {label(selected.readinessStatus)}
     </p>

     {/* R12_F5C_ALLOCATION_WORKSPACE */}

     {selected.eventType==='PROCUREMENT_INVOICE'&&<>

      <h3>Receipt-level supplier allocations</h3>

      <p>
       Allocation snapshots are captured when accounting
       reviews are prepared. Only posted decisions consume
       receipt entitlement.
      </p>

      <Table
       rows={(data.supplierAllocations??[]).filter(
        (a:Row)=>a.invoiceId===selected.sourceId
       )}
       columns={[
        {key:'receiptNumber',title:'Goods receipt'},
        {key:'invoiceLineId',title:'Invoice line'},
        {key:'quantity',title:'Allocated quantity'},
        {key:'grossAmount',title:'Merchandise',money:true},
        {key:'taxAmount',title:'Tax',money:true},
        {key:'discountAmount',title:'Discount',money:true},
        {key:'netPayable',title:'Net payable',money:true},
        {key:'status',title:'Review status'}
       ]}
      />

     </>}

     {selected.eventType==='LANDED_COST_LIABILITY'&&<>

      <h3>Landed cost liability</h3>

      <p>
       Clears the original capitalized landed cost clearing
       account. This does not capitalize inventory again
       and does not execute a supplier payment.
      </p>

      <p>
       Include the actual document reference and the same
       beneficiary in both notes, using the format
       [PAYEE: Supplier or service provider name].
      </p>

      <Table
       rows={(data.landedCostLiabilities??[]).filter(
        (a:Row)=>a.costId===selected.sourceId
       )}
       columns={[
        {key:'documentRef',title:'Document'},
        {key:'payee',title:'Beneficiary'},
        {key:'amount',title:'Recognized liability',money:true},
        {key:'payableAccount',title:'Payable account'},
        {key:'journalId',title:'Journal'}
       ]}
      />

     </>}

     {/* R12_F5E_FINAL_COST_ALLOCATION_WORKSPACE */}

     {selected.eventType==='COMMERCIAL_COGS_ALLOCATION'&&<>

      <h3>Authorized commercial cost allocation</h3>

      <p>
       The allocation is supported by an isolated,
       fully-sold inventory cost sequence and an
       independently accepted finance case.
      </p>

      <p>
       Use the original clearing account and the
       historically recognized cost of goods sold account.
       Include the allocation evidence reference in
       preparation and approval notes.
      </p>

      <Table
       rows={(data.finalCostAllocations??[]).filter(
        (a:Row)=>a.caseId===selected.sourceId
       )}
       columns={[
        {key:'sourceType',title:'Allocation source'},
        {key:'sourceId',title:'Original document'},
        {key:'invoiceId',title:'Supplier invoice'},
        {key:'sourceJournalId',title:'Original journal'},
        {key:'amount',title:'Allocation amount',money:true},
        {key:'clearingCode',title:'Original clearing account'},
        {key:'cogsCode',title:'COGS account'},
        {key:'documentReference',title:'Evidence reference'},
        {key:'status',title:'Allocation status'},
        {key:'journalId',title:'Final allocation journal'}
       ]}
      />

      <p>
       Mixed-stock inventory, physical supplier returns
       and historical tax recovery require separate
       reconciliation and are not automatically resolved.
      </p>

     </>}
  </>}
  {inspection==='Entry'&&<>
     <h3>Proposed double-entry classification</h3>

     <Table
      rows={selected.proposedLines??[]}
      columns={[
       {key:'accountRole',title:'Account classification'},
       {key:'debit',title:'Debit',money:true},
       {key:'credit',title:'Credit',money:true}
      ]}
     />

     <p>
      Proposed debit: {money(selected.totalDebit)}
      {' | '}
      Proposed credit: {money(selected.totalCredit)}
     </p>

  </>}
  {inspection==='Review and post'&&<>
     <h3>Authoritative accounting review</h3>

     {selected.eventType==='RETAIL_REVENUE'&&

      <p style={{color:'#64748b'}}>

       Recognizes accepted retail revenue against recorded

       payment tenders. Independently verify card and other

       payment evidence before authorization. Exchange credit

       requires prior recognition of the original return liability.

      </p>

     }

     {selected.eventType==='RETAIL_RETURN'&&

      <p style={{color:'#64748b'}}>

       Recognizes the return liability without automatically

       assuming a refund has been paid.

      </p>

     }

     {selected.eventType==='RETAIL_REFUND_PAYMENT'&&

      <p style={{color:'#92400e'}}>

       Requires the original return liability journal.

       Independently verify payout evidence and include

       the payment reference for non-cash settlements.

      </p>

     }

     {selected.eventType==='RETAIL_RETURN_COST'&&

      <p style={{color:'#64748b'}}>

       Restores original authoritative inventory costs.

       Quarantined merchandise is classified separately.

      </p>

     }

     {String(selected.eventType).startsWith('TRANSFER_')&&

      <p style={{color:'#92400e'}}>

       Requires the approved shared inventory-in-transit

       account and reconciliation with the original dispatch.

       Internal transfers do not create sales revenue.

      </p>

     }

     {selected.eventType==='PROCUREMENT_RECEIPT'&&

      <p style={{color:'#64748b'}}>
       Capitalizes authoritative acquisition and landed costs.
       The supplier invoice must subsequently clear GRNI,
       not capitalize the same inventory again.
      </p>

     }

     {selected.eventType==='PROCUREMENT_INVOICE'&&

      <p style={{color:'#92400e'}}>
       Partial invoices require posted receipt journals and
       matching GRNI accounts. Receipt quantities are allocated
       and captured when a review is prepared.

       For recoverable tax, include [RECOVERABLE_INPUT_TAX]
       and the invoice document reference in both review notes.

       For discounts, include [PURCHASE_DISCOUNT_CLEARING]
       and the invoice document reference. Discount clearing
       remains unresolved until final cost allocation.
      </p>

     }

     {selected.eventType==='SUPPLIER_SETTLEMENT'&&

      <p style={{color:'#92400e'}}>
       Independently verify the bank settlement evidence.
       Include the actual bank reference in your approval
       note. This journal records an existing payment;
       it does not execute a bank transfer.
      </p>

     }

     {selected.eventType==='PETTY_CASH_VARIANCE'&&

      <p style={{color:'#92400e'}}>
       Posting permanently adjusts both the petty cash
       subledger and the existing general ledger.
       A fresh independently reviewed cash count is required.
       Previous cash movements and ledger discrepancies
       will block monetary adjustment.
      </p>

     }

     {selected.authoritativeJournalId&&

      <p>
       Confirmed journal:
       {' '}{selected.authoritativeJournalId}
      </p>

     }

     <p>

      Current review status:

      {' '}

      <strong>{
       currentReview?.status??'NOT PREPARED'
      }</strong>

     </p>

     {currentReview&&<>

      <p>Review ID: {currentReview.id}</p>

      <p>Preparation note: {currentReview.note}</p>

      <h4>Approved mapping snapshot for review</h4>

      <Table

       rows={currentReview.lines??[]}

       columns={[
        {key:'accountRole',title:'Classification'},
        {key:'accountCode',title:'Actual account code'},
        {key:'debit',title:'Debit',money:true},
        {key:'credit',title:'Credit',money:true}
       ]}

      />

      {currentReview.journalId&&

       <p>
        Authoritative journal:
        {' '}{currentReview.journalId}
       </p>

      }

      {currentReview.decisionNote&&

       <p>
        Decision evidence:
        {' '}{currentReview.decisionNote}
       </p>

      }

     </>}

     {(!currentReview||
       currentReview.status==='REJECTED'||
       currentReview.status==='PENDING')&&<>

      <label>

       Accounting review / decision justification

       <textarea

        style={input}

        rows={4}

        maxLength={1000}

        value={postingNote}

        disabled={postingBusy||busy}

        onChange={e=>setPostingNote(e.target.value)}

       />

      </label>

      {!session?.canApprove&&!selected.centralCanPrepare&&(!currentReview||currentReview.status==='REJECTED')&&<p>Owner-originated evidence: ask the owner to prepare the review or use existing accounting draft automation. Independent posting controls remain in effect.</p>}
      {(!currentReview||
        currentReview.status==='REJECTED')&&(session?.canApprove||selected.centralCanPrepare)&&

       <button

        style={{...button,marginTop:12}}

        disabled={

         postingBusy||

         busy||

         !data.postingEnabled||

         postingNote.trim().length<20

        }

        onClick={()=>accountingAction('PREPARE')}

       >

        Prepare authoritative accounting review

       </button>

      }

      {currentReview?.status==='PENDING'&&
       (session?.canApprove||selected.centralCanPost)&&
       currentReview.preparedById!==session?.actorId&&<>

        <button

         style={{...button,marginTop:12}}

         disabled={

          postingBusy||

          busy||

          !data.postingEnabled||

          selected.actorId===session?.actorId||

          postingNote.trim().length<20

         }

         onClick={()=>accountingAction('POSTED')}

        >

         {session?.canApprove?'Approve and post authoritative journal':'Post owner-verified payment journal'}

        </button>

        {' '}

        {session?.canApprove&&<button

         style={{
          ...button,
          background:'#991b1b'
         }}

         disabled={

          postingBusy||

          busy||

          postingNote.trim().length<20

         }

         onClick={()=>accountingAction('REJECTED')}

        >

         Reject accounting review

        </button>}

       </>

      }

      {currentReview?.status==='PENDING'&&

       (currentReview.preparedById===session?.actorId||(!session?.canApprove&&!selected.centralCanPost))&&

       <p>
        Awaiting an independent finance approver.
       </p>

      }

     </>}

     <p style={{color:'#92400e'}}>

      Existing journal candidates, historical-period events
      and incomplete authoritative evidence may prohibit
      posting. A rejected review does not change the ledger.

     </p>
  </>}
  {inspection==='Matches'&&<>
     <h3>Possible existing journals</h3>

     <Table
      rows={selected.candidateJournals??[]}
      columns={[
       {key:'externalKey',title:'Journal key'},
       {key:'sourceType',title:'Source type'},
       {key:'status',title:'Status'},
       {key:'createdAt',title:'Created',date:true}
      ]}
     />

     <h3>Possible existing posting batches</h3>

     <Table
      rows={selected.candidateBatches??[]}
      columns={[
       {key:'idempotencyKey',title:'Batch key'},
       {key:'sourceType',title:'Source type'},
       {key:'status',title:'Status'}
      ]}
     />

     <p style={{color:'#92400e'}}>
      A matching source identifier is a reconciliation
      candidate, not proof that this economic event
      has already been accounted for.
     </p>
  </>}
    </RecordWorkspace>}

   </>}

  </div>

 </main>;

}
