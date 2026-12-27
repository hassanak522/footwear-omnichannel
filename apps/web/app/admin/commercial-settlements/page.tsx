'use client';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel:React.CSSProperties={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:12,
 padding:20,
 marginBottom:18
};

const input:React.CSSProperties={
 display:'block',
 width:'100%',
 padding:10,
 marginTop:6,
 border:'1px solid #cbd5e1',
 borderRadius:7,
 boxSizing:'border-box',
 color:'#0f172a',
 background:'#fff'
};

const button:React.CSSProperties={
 padding:'10px 15px',
 background:'#0f766e',
 color:'#fff',
 border:0,
 borderRadius:7,
 cursor:'pointer',
 fontWeight:600
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:
  "repeat(auto-fit,minmax(min(100%,220px),1fr))",
 gap:15
};

function label(value:unknown){
 return String(value??'').replace(/_/g,' ');
}

function money(value:unknown){
 const parts=String(value??'0').split('.');
 return 'PKR '+parts[0].replace(
  /\B(?=(\d{3})+(?!\d))/g,','
 )+'.'+(parts[1]??'').padEnd(2,'0').slice(0,2);
}

function localTime(){
 const date=new Date();
 const offset=date.getTimezoneOffset()*60000;
 return new Date(
  date.getTime()-offset
 ).toISOString().slice(0,16);
}

async function api(path:string,body?:Row){

 const response=await fetch(
  '/api/v1/expenses/'+path,

  {
   credentials:'same-origin',
   cache:'no-store',
   ...(body?{
    method:'POST',
    headers:{
     'Content-Type':'application/json'
    },
    body:JSON.stringify(body)
   }:{})
  }
 );

 const result=await response.json().catch(()=>null);

 if(!response.ok){
  throw new Error(
   Array.isArray(result?.message)
    ?result.message.join('; ')
    :result?.message??
     ('Request failed: '+response.status)
  );
 }

 return result;
}

export default function CommercialSettlementsPage(){

 const [session,setSession]=useState<Row|null>(null);
 const [data,setData]=useState<Row|null>(null);

 const [locationId,setLocationId]=useState('');
 const [parentJournalId,setParentJournalId]=useState('');

 const [kind,setKind]=useState(
  'DIRECT_SUPPLIER_SETTLEMENT'
 );

 const [amount,setAmount]=useState('');
 const [reference,setReference]=useState('');
 const [evidenceReference,setEvidenceReference]=useState('');
 const [note,setNote]=useState('');
 const [economicAt,setEconomicAt]=useState(localTime);

 const [requestId,setRequestId]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [voidReason,setVoidReason]=useState('');

 useEffect(()=>{

  api('session').then(result=>{
   setSession(result);
   if(result.locations?.length===1){
    setLocationId(result.locations[0].id);
    if(result.retailCentral){
     setBusy(true);
     return api('commercial-settlements/'+result.locations[0].id)
      .then(setData).finally(()=>setBusy(false));
    }
   }
  }).catch(e=>setError(e.message));

 },[]);

 async function load(){

  if(!locationId)return;

  const result=await api(
   'commercial-settlements/'+locationId
  );

  setData(result);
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

 const payables:Row[]=data?.payables??[];
 const documents:Row[]=data?.documents??[];

 const selected=payables.find(
  p=>p.parentJournalId===parentJournalId
 );

 function choose(p:Row){

  if(requestId){
   setError(
    'Resolve the outstanding registration before changing the payable'
   );
   return;
  }

  if(parentJournalId!==p.parentJournalId){
   setReference('');setEvidenceReference('');setNote('');setEconomicAt(localTime());
  }
  setParentJournalId(p.parentJournalId);

  setKind(
   p.parentType==='LANDED_COST'
    ?'LANDED_COST_SETTLEMENT'
    :'DIRECT_SUPPLIER_SETTLEMENT'
  );

  setAmount('');
 }

 async function register(){

  if(!selected){
   throw new Error('Select a recognized payable');
  }

  const id=requestId||crypto.randomUUID();

  setRequestId(id);

  await api('commercial-settlements',{

   requestId:id,
   locationId,
   parentId:selected.parentId,
   parentJournalId:selected.parentJournalId,
   kind,
   amount,
   reference:reference.trim(),
   evidenceReference:evidenceReference.trim(),
   note:note.trim(),
   economicAt:new Date(economicAt).toISOString()

  });

  setRequestId('');
  setAmount('');
  setReference('');
  setEvidenceReference('');
  setNote('');

  setNotice(
   'Document registered. Independent accounting review is required.'
  );

  await load();

 }

 async function cancel(document:Row){

  if(!window.confirm(
   'Cancel this incorrect unposted commercial document? No actual bank payment will be reversed.'
  ))return;

  await api(
   'commercial-settlements/'+document.id+'/cancel',
   {reason:voidReason.trim()}
  );

  setVoidReason('');

  setNotice(
   'Unposted document cancelled. History retained.'
  );

  await load();

 }

 function recoverRequest(){

  if(!requestId)return;

  const found=documents.find(d=>d.id===requestId);

  if(found){

   setRequestId('');
   setAmount('');
   setReference('');
   setEvidenceReference('');
   setNote('');

   setNotice(
    'Previously registered request recovered: '+found.id
   );

  }else{

   setError(
    'Request not found in the loaded register. Retry registration using the same request identifier and unchanged details.'
   );

  }

 }

 return <main data-wf-u2-page="admin/commercial-settlements" style={{
  minHeight:'100vh',
  background:'#f8fafc',
  padding:24,
  color:'#0f172a',
  fontFamily:'Arial,sans-serif'
 }}>

  <div data-wf-u2-container="true" style={{maxWidth:1500,margin:'auto'}}>

   <section data-wf-u2-panel="true" data-wf-u2-heading="true" style={panel}>

    <div data-wf-u2-redundant-nav="true" style={{
     display:'flex',
     gap:20,
     flexWrap:'wrap'
    }}>

     <a href="/admin">Administration</a>

     <a href="/admin/accounting-integration">
      Accounting integration
     </a>

     <a href="/admin/financial-statements">
      Financial statements
     </a>

     <a href="/procurement">
      Procurement
     </a>

    </div>

    {session?.retailCentral&&<a href="/admin/finance-workspace">Back to daily accounts</a>}
    <h1 data-wf-u2-title="true">Commercial Settlements and Supplier Credits</h1>

    <p>
     Record supported supplier credit notes and completed
     external bank payments against recognized liabilities.
    </p>

    <p style={{color:'#92400e'}}>
     This workspace does not initiate bank transfers,
     automatically resolve supplier claims or capitalize
     non-recoverable taxes. Independent journal approval
     remains mandatory.
    </p>

    {error&&<p style={{color:'#991b1b'}}>{error}</p>}

    {notice&&<p style={{color:'#166534'}}>{notice}</p>}

    <div style={grid}>

     <label>
      Financial location

      <select
       style={input}
       value={locationId}
       disabled={busy||Boolean(requestId)}
       onChange={e=>{
        setLocationId(e.target.value);
        setData(null);
        setParentJournalId('');
       }}
      >

       <option value="">Select location</option>

       {(session?.locations??[]).map((l:Row)=>
        <option key={l.id} value={l.id}>
         {l.code} — {l.name}
        </option>
       )}

      </select>

     </label>

     <div style={{alignSelf:'end'}}>

      <button
       style={button}
       disabled={busy||!locationId}
       onClick={()=>run(load)}
      >
       {busy?'Processing...':'Load recognized payables'}
      </button>

     </div>

    </div>

   </section>

   {data&&<>

    <section data-wf-u2-panel="true" style={panel}>

     <h2>Recognized payables</h2>

     <p>
      Accounting execution: {data.enabled?'Enabled':'Disabled'}
     </p>

     <p>
      Only eligible authoritative supplier invoices and
      posted landed-cost liabilities are listed. Legacy
      supplier liabilities remain in their existing workflow.
     </p>

     <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

      <table data-wf-u2-table="true" style={{
       borderCollapse:'collapse',
       width:'100%',
       minWidth:900
      }}>

       <thead>

        <tr style={{background:'#f1f5f9'}}>

         {[
          'Type','Reference','Beneficiary',
          'Recognized','Payments','Credits',
          'Outstanding','Available','Action'
         ].map(h=>
          <th key={h} style={{
           textAlign:'left',padding:10
          }}>{h}</th>
         )}

        </tr>

       </thead>

       <tbody>

        {payables.map(p=>

         <tr key={p.parentJournalId}
          style={{borderBottom:'1px solid #e2e8f0'}}
         >

          {[
           label(p.parentType),
           p.reference,
           p.beneficiary,
           money(p.recognizedAmount),
           money(p.postedPayments),
           money(p.postedCredits),
           money(p.outstandingPayable),
           money(p.availablePayable)
          ].map((value,i)=>
           <td key={i} style={{padding:10}}>
            {value}
           </td>
          )}

          <td style={{padding:10}}>

           <button
            style={button}
            disabled={
             busy||
             Boolean(requestId)||
             Number(p.availablePayable)<=0
            }
            onClick={()=>choose(p)}
           >
            Select
           </button>

          </td>

         </tr>

        )}

       </tbody>

      </table>

     </div>

     {!payables.length&&
      <p>No eligible recognized payables found.</p>
     }

     <p style={{color:'#64748b'}}>
      Available payable includes reservations from
      registered but not yet posted documents.
      Register limit: {data.payablesRegisterLimit}.
     </p>

    </section>

    {selected&&<section data-wf-u2-panel="true" style={panel}>

     <h2>Register commercial document</h2>

     <p>
      {selected.beneficiary} — {selected.reference}
     </p>

     <p>
      Available: {money(selected.availablePayable)}
     </p>

     <fieldset
      disabled={busy||!data.enabled||Boolean(requestId)}
      style={{border:0,padding:0,margin:0}}
     >

      {session?.retailCentral&&kind!=='SUPPLIER_CREDIT_NOTE'&&<>
       <p>Record a payment already made. This entry requires independent review and does not transfer funds.</p>
       <button type="button" style={button} disabled={!(Number(selected.availablePayable)>0)}
        onClick={()=>setAmount(String(selected.availablePayable))}>Use available amount</button>
      </>}
      <div style={grid}>

       <label>

        Document type

        <select
         style={input}
         value={kind}
         onChange={e=>setKind(e.target.value)}
        >

         {selected.parentType==='LANDED_COST'
          ?<option value="LANDED_COST_SETTLEMENT">
            Landed cost settlement
           </option>
          :<>
            <option value="DIRECT_SUPPLIER_SETTLEMENT">
             Supplier payment
            </option>
            <option value="SUPPLIER_CREDIT_NOTE">
             Supplier credit note
            </option>
           </>
         }

        </select>

       </label>

       <label>

        Amount (PKR)

        <input
         style={input}
         type="text"
         inputMode="decimal"
         value={amount}
         onChange={e=>setAmount(e.target.value)}
        />

       </label>

       <label>

        Actual document / payment date

        <input
         style={input}
         type="datetime-local"
         value={economicAt}
         onChange={e=>setEconomicAt(e.target.value)}
        />

       </label>

       <label>

        Credit note / bank reference

        <input
         style={input}
         maxLength={160}
         value={reference}
         onChange={e=>setReference(e.target.value)}
        />

       </label>

       <label>

        Supporting evidence reference

        <input
         style={input}
         maxLength={200}
         value={evidenceReference}
         onChange={e=>setEvidenceReference(e.target.value)}
        />

       </label>

      </div>

      <label>

       <p>Financial explanation and evidence</p>

       <textarea
        style={input}
        rows={4}
        maxLength={1000}
        value={note}
        onChange={e=>setNote(e.target.value)}
       />

      </label>

     </fieldset>

     {kind==='SUPPLIER_CREDIT_NOTE'&&

      <p style={{color:'#92400e'}}>
       Credit note posting reduces the recognized supplier
       payable and credits SUPPLIER_CREDIT_CLEARING.
       Final cost allocation remains a closing exception.
      </p>

     }

     <button
      style={{...button,marginTop:15}}
      disabled={
       busy||
       !data.enabled||
       !/^\d{1,10}(\.\d{1,2})?$/.test(amount)||
       Number(amount)<=0||
       reference.trim().length<3||
       evidenceReference.trim().length<3||
       note.trim().length<20||
       !economicAt
      }
      onClick={()=>run(register)}
     >
      {requestId?'Retry same registration':'Register document'}
     </button>

     {requestId&&<>

      <p>Outstanding request: {requestId}</p>

      <button
       style={button}
       disabled={busy}
       onClick={()=>run(async()=>{
        const result=await api(
         'commercial-settlements/'+locationId
        );
        setData(result);
       })}
      >
       Refresh register
      </button>

      {' '}

      <button
       style={button}
       disabled={busy}
       onClick={recoverRequest}
      >
       Recover registered request
      </button>

      <p>
       If registration definitively failed without saving a
       document, reload the page before preparing a new
       corrected request.
      </p>

     </>}

    </section>}

    <section data-wf-u2-panel="true" style={panel}>

     <h2>Commercial document register</h2>

     <p>
      Prepare and approve registered documents in the
      existing accounting integration workspace, using
      their actual economic event dates.
     </p>

     <p>
      Both accounting notes must contain the document and
      supporting evidence references. Supplier credit
      approval must also include
      [SUPPLIER_CREDIT_CLEARING].
     </p>

     <label>

      Independent cancellation reason

      <textarea
       style={input}
       rows={2}
       maxLength={1000}
       value={voidReason}
       onChange={e=>setVoidReason(e.target.value)}
      />

     </label>

     <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

      <table data-wf-u2-table="true" style={{
       borderCollapse:'collapse',
       width:'100%',
       minWidth:1000
      }}>

       <thead>

        <tr style={{background:'#f1f5f9'}}>

         {[
          'Document','Type','Beneficiary',
          'Amount','Evidence','Date','Status',
          'Journal','Action'
         ].map(h=>
          <th key={h} style={{
           textAlign:'left',padding:10
          }}>{h}</th>
         )}

        </tr>

       </thead>

       <tbody>

        {documents.map(d=>

         <tr key={d.id}
          style={{borderBottom:'1px solid #e2e8f0'}}
         >

          {[
           d.reference,
           label(d.kind),
           d.beneficiary,
           money(d.amount),
           d.evidenceReference,
           new Date(d.economicAt).toLocaleString(),
           label(d.status),
           d.journalId??'Not posted'
          ].map((value,i)=>

           <td key={i} style={{
            padding:10,
            overflowWrap:'anywhere'
           }}>
            {value}
           </td>

          )}

          <td style={{padding:10}}>

           {d.status==='REGISTERED'&&
            data.canCancel&&
            d.recordedById!==data.actorId&&

            <button
             style={button}
             disabled={
              busy||voidReason.trim().length<20
             }
             onClick={()=>run(()=>cancel(d))}
            >
             Cancel unposted
            </button>
           }

          </td>

         </tr>

        )}

       </tbody>

      </table>

     </div>

     {!documents.length&&
      <p>No commercial documents recorded.</p>
     }

     <p style={{color:'#64748b'}}>
      Register limit: {data.documentsRegisterLimit}.
      Posted documents cannot be cancelled through this portal.
     </p>

    </section>

   </>}

  </div>

 </main>;
}
