'use client';

import {useEffect,useState} from 'react';

type Row=Record<string,any>;

async function api(path:string,body?:Row){

 const response=await fetch(
  '/api/v1/expenses/'+path,
  {
   credentials:'same-origin',
   cache:'no-store',
   method:body?'POST':'GET',
   headers:body?{
    'Content-Type':'application/json'
   }:undefined,
   body:body?JSON.stringify(body):undefined
  }
 );

 const result=await response.json().catch(()=>null);

 if(!response.ok){
  throw new Error(
   Array.isArray(result?.message)
    ?result.message.join('; ')
    :result?.message??'Request failed'
  );
 }

 return result;

}

const box:React.CSSProperties={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:10,
 padding:20,
 marginBottom:18
};

export default function FinancialCutover(){

 const [locations,setLocations]=useState<Row[]>([]);
 const [locationId,setLocationId]=useState('');
 const [data,setData]=useState<Row|null>(null);
 const [reference,setReference]=useState('');
 const [note,setNote]=useState('');
 const [reviewed,setReviewed]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 useEffect(()=>{

  api('session').then(session=>{
   setLocations(session.locations??[]);
   setLocationId(session.locations?.[0]?.id??'');
  }).catch(e=>setError(e.message));

 },[]);

 useEffect(()=>{

  let active=true;

  setData(null);
  setReviewed(false);

  if(locationId){

   api('accounting/cutover/'+locationId)
    .then(result=>{
     if(active)setData(result);
    })
    .catch(e=>{
     if(active)setError(e.message);
    });

  }

  return()=>{active=false};

 },[locationId]);

 async function run(path:string,payload:Row){

  setBusy(true);
  setError('');
  setNotice('');

  try{

   await api(path,{
    ...payload,
    documentReference:reference,
    note
   });

   setData(
    await api('accounting/cutover/'+locationId)
   );

   setNotice('Declaration action recorded.');
   setReviewed(false);

  }catch(e){

   setError(
    e instanceof Error?e.message:String(e)
   );

  }finally{

   setBusy(false);

  }

 }

 function prepare(kind:string,row:Row){

  return run('accounting/cutover/prepare',{
   requestId:crypto.randomUUID(),
   locationId,
   kind,
   accountRole:row.accountRole,
   eventType:row.eventType,
   sourceId:row.sourceId
  });

 }

 function decide(
  kind:string,row:Row,decision:string
 ){

  return run(
   'accounting/cutover/'+row.id+'/decision',
   {
    kind,decision,
    operationalEvidenceReviewed:reviewed
   }
  );

 }

 const ready=
  !busy&&reference.trim().length>=3&&
  note.trim().length>=20;

 return <main data-wf-u2-page="admin/financial-cutover" style={{
  padding:24,
  color:'#0f172a',
  background:'#f8fafc',
  minHeight:'100vh'
 }}>

  <h1 data-wf-u2-title="true">Financial Cutover Governance</h1>
        <a
          href="/admin/financial-reconciliation"
          className="block text-sm text-blue-600 underline"
        >
          Operational Financial Reconciliation
        </a>


  <p>
   Opening balance declarations and historical
   dummy-data classification.
  </p>

  <a href="/admin/financial-statements">
   Financial statements
  </a>

  <section data-wf-u2-panel="true" style={box}>

   <h2>Location and evidence</h2>

   <select
    value={locationId}
    disabled={busy}
    onChange={e=>setLocationId(e.target.value)}
   >
    {locations.map(l=>
     <option key={l.id} value={l.id}>
      {l.code} - {l.name}
     </option>
    )}
   </select>

   <p>Cutover: {data?.cutover??'Loading'}</p>

   <p>
    <input
     value={reference}
     onChange={e=>setReference(e.target.value)}
     placeholder="Evidence document reference"
     style={{width:'100%',padding:10}}
    />
   </p>

   <textarea
    value={note}
    onChange={e=>setNote(e.target.value)}
    placeholder="Reconciliation findings and decision rationale"
    rows={4}
    style={{width:'100%',padding:10}}
   />

   <p>
    <label>
     <input
      type="checkbox"
      checked={reviewed}
      onChange={e=>setReviewed(e.target.checked)}
     />
     I independently reviewed the supporting
     operational reconciliation evidence.
    </label>
   </p>

   {error&&<p role="alert" style={{
    color:'#b91c1c'
   }}>{error}</p>}

   {notice&&<p role="status">{notice}</p>}

  </section>

  <section data-wf-u2-panel="true" style={box}>

   <h2>Opening balance declarations</h2>

   <p>
    Zero ledger balances alone do not establish
    that operational obligations are zero.
   </p>

   {(data?.accounts??[]).map((row:Row)=>
    <p key={row.accountRole}>
     {row.accountRole} | {row.accountCode}
     {' | PKR 0.00 '}
     <button
      disabled={!ready}
      onClick={()=>prepare('OPENING',row)}
     >
      Prepare declaration
     </button>
    </p>
   )}

  </section>

  <section data-wf-u2-panel="true" style={box}>

   <h2>Historical economic events</h2>

   {(data?.candidates??[]).map((row:Row)=>
    <p key={row.eventType+row.sourceId}>
     {row.eventType} | {row.reference}
     {' | '+row.amount+' | '}
     {row.evidenceState}
     {' '}
     <button
      disabled={!ready}
      onClick={()=>prepare('HISTORICAL',row)}
     >
      Prepare classification
     </button>
    </p>
   )}

  </section>

  {['OPENING','HISTORICAL'].map(kind=>

   <section data-wf-u2-panel="true" style={box} key={kind}>

    <h2>{kind} decision register</h2>

    {(kind==='OPENING'
      ?data?.opening??[]
      :data?.historical??[]
     ).map((row:Row)=>

     <div key={row.id} style={{
      padding:12,
      borderBottom:'1px solid #e2e8f0'
     }}>

      <strong>
       {row.accountRole??row.eventType}
      </strong>

      <p>Status: {row.status}</p>
      <p>Evidence: {row.documentReference}</p>
      <p>{row.note}</p>

      {row.status==='PENDING'&&
       row.preparedById!==data?.actorId&&
       <>

        <button
         disabled={!ready||!reviewed}
         onClick={()=>decide(
          kind,row,'APPROVED'
         )}
        >
         Approve
        </button>

        {' '}

        <button
         disabled={!ready}
         onClick={()=>decide(
          kind,row,'REJECTED'
         )}
        >
         Reject
        </button>

       </>
      }

     </div>

    )}

   </section>

  )}

  <section data-wf-u2-panel="true" style={box}>

   <h2>Financial activation restrictions</h2>

   <p>
    This workspace records declarations and
    independent decisions. It does not post
    journals, certify financial statements,
    or authorize automatic period closing.
   </p>

  </section>

 </main>;

}
