'use client';

import {useCallback,useEffect,useState} from 'react';

type Allocation={
 variantId:string;
 allocatedQty:number;
 consumedQty:number;
 releasedQty:number;
 authorizedPrice:string;
};

type Transaction={
 id:string;
 localSaleId:string;
 saleId:string|null;
 sequence:number;
 soldAt:string;
 receivedAt:string;
 cashTotal:string;
 status:string;
 exceptionReason:string|null;
};

type Authorization={
 id:string;
 deviceId:string;
 locationId:string;
 shiftId:string;
 cashierId:string;
 issuedById:string;
 status:string;
 issuedAt:string;
 expiresAt:string;
 expired:boolean;
 remainingQty:number;
 acceptedTransactions:number;
 unresolvedTransactions:number;
 allocations:Allocation[];
 transactions:Transaction[];
 reconciliationNote:string|null;
};

type OfflineException={
 id:string;
 authorizationId:string;
 locationId:string;
 deviceId:string;
 localSaleId:string;
 sequence:number;
 reason:string;
 status:string;
 attempts:number;
 firstReceivedAt:string;
 lastReceivedAt:string;
 resolutionNote:string|null;
 acceptedSaleId:string|null;
};

type ExceptionPage={
 page:number;
 pageSize:number;
 total:number;
 items:OfflineException[];
};

const currency=(value:number|string)=>
 new Intl.NumberFormat('en-PK',{
  style:'currency',
  currency:'PKR'
 }).format(Number(value));

const date=(value:string)=>
 new Date(value).toLocaleString();

export default function OfflinePosPage(){

 const[token,setToken]=useState('');
 const[email,setEmail]=useState('');
 const[password,setPassword]=useState('');

 const[authorizations,setAuthorizations]=
  useState<Authorization[]>([]);

 const[exceptions,setExceptions]=
  useState<OfflineException[]>([]);

 const[exceptionTotal,setExceptionTotal]=useState(0);

 const[page,setPage]=useState(1);
 const[locationId,setLocationId]=useState('');
 const[filter,setFilter]=useState('ALL');
 const[selected,setSelected]=useState('');
 const[reason,setReason]=useState('');
 const[busy,setBusy]=useState(false);
 const[message,setMessage]=useState('');

 const api=useCallback(async(
  path:string,
  method='GET',
  body?:unknown
 )=>{

  const response=await fetch('/api/v1'+path,{
   method,
   credentials:'same-origin',
   cache:'no-store',
   headers:{
    'Content-Type':'application/json'
   },
   ...(body===undefined
    ?{}
    :{body:JSON.stringify(body)})
  });

  const result=await response.json().catch(()=>null);

  if(response.status===401){
   setToken('');
   setAuthorizations([]);
   setExceptions([]);
   setExceptionTotal(0);
   setSelected('');
  }

  if(!response.ok){
   throw Error(
    'HTTP '+response.status+': '+
    (typeof result?.message==='string'
     ?result.message
     :'Central operation rejected')
   );
  }

  return result;
 },[]);

 const load=useCallback(async()=>{

  if(!token)return;

  setBusy(true);

  try{

   const query=new URLSearchParams({
    page:String(page)
   });

   if(locationId.trim()){
    query.set('locationId',locationId.trim());
   }

   const [register,exceptionPage]=await Promise.all([
    api('/pos/offline/authorizations?'+query),
    api('/pos/offline/exceptions?'+query)
   ]);

   if(!Array.isArray(register)||
      !Array.isArray(exceptionPage?.items)){
    throw Error('Invalid central register response');
   }

   setAuthorizations(register);
   setExceptions(exceptionPage.items);
   setExceptionTotal(exceptionPage.total);

  }catch(error){

   setAuthorizations([]);
   setExceptions([]);
   setMessage(String(error));

  }finally{
   setBusy(false);
  }

 },[api,token,page,locationId]);

 useEffect(()=>{
  void load();
 },[load]);

 async function login(){

  setBusy(true);
  setMessage('');

  try{

   const response=await fetch(
    '/api/admin-session/login',
    {
     method:'POST',
     credentials:'same-origin',
     cache:'no-store',
     headers:{
      'Content-Type':'application/json'
     },
     body:JSON.stringify({email,password})
    }
   );

   const result=await response.json().catch(()=>null);

   if(!response.ok||result?.authenticated!==true){
    throw Error(result?.message||'Authentication failed');
   }

   const access=await fetch(
    '/api/v1/pos/offline/authorizations?page=1',
    {
     credentials:'same-origin',
     cache:'no-store'
    }
   );

   if(!access.ok){

    await fetch('/api/admin-session/logout',{
     method:'POST',
     credentials:'same-origin'
    });

    throw Error(
     access.status===403
      ?'Manager access required'
      :'Unable to verify manager access'
    );
   }

   setToken('SESSION');
   setMessage('Manager session authenticated.');

  }catch(error){
   setMessage(String(error));
  }finally{
   setPassword('');
   setBusy(false);
  }
 }

 async function logout(){

  setBusy(true);

  try{

   const response=await fetch(
    '/api/admin-session/logout',
    {
     method:'POST',
     credentials:'same-origin',
     cache:'no-store'
    }
   );

   if(!response.ok){
    throw Error('Unable to close admin session');
   }

   setToken('');
   setAuthorizations([]);
   setExceptions([]);
   setExceptionTotal(0);
   setSelected('');
   setReason('');
   setMessage('');

  }catch(error){
   setMessage(String(error));
  }finally{
   setBusy(false);
  }
 }

 useEffect(()=>{

  let cancelled=false;

  async function restoreSession(){

   try{

    const response=await fetch(
     '/api/v1/pos/offline/authorizations?page=1',
     {
      credentials:'same-origin',
      cache:'no-store'
     }
    );

    if(!cancelled&&response.ok){
     setToken('SESSION');
    }

   }catch{
    // Remain unauthenticated.
   }
  }

  void restoreSession();

  return()=>{cancelled=true;};

 },[]);

 async function lifecycle(
  authorizationId:string,
  action:'suspend'|'resume'
 ){

  if(reason.trim().length<3){
   setMessage('A management reason is required.');
   return;
  }

  if(!window.confirm(
   action==='suspend'
    ?'Suspend this authorization? Reserved inventory will remain protected.'
    :'Resume reconciliation? This does not authorize new offline sales.'
  ))return;

  setBusy(true);

  try{

   await api(
    '/pos/offline/authorizations/'+action,
    'POST',
    {
     authorizationId,
     reason:reason.trim()
    }
   );

   setReason('');
   setMessage('Authorization lifecycle updated.');
   await load();

  }catch(error){
   setMessage(String(error));
  }finally{
   setBusy(false);
  }
 }

 const visible=authorizations.filter(
  row=>filter==='ALL'||
   (filter==='EXPIRED'
    ?row.expired&&row.status!=='RECONCILED'
    :row.status===filter)
 );

 const outstanding=authorizations.filter(
  row=>row.status!=='RECONCILED'
 );

 const active=authorizations.find(
  row=>row.id===selected
 );

 const metrics=[
  {
   label:'Outstanding authorizations',
   value:outstanding.length
  },
  {
   label:'Expired and unresolved',
   value:outstanding.filter(x=>x.expired).length
  },
  {
   label:'Protected inventory units',
   value:outstanding.reduce(
    (n,x)=>n+x.remainingQty,0
   )
  },
  {
   label:'Open exceptions on this page',
   value:exceptions.filter(x=>x.status==='OPEN').length
  }
 ];

 const cell={
  padding:'10px',
  borderBottom:'1px solid #d1d5db',
  textAlign:'left' as const,
  verticalAlign:'top' as const
 };

 return(
  <main className="wf-u4-offline-pos" style={{
   maxWidth:1500,
   margin:'0 auto',
   padding:24,
   display:'grid',
   gap:20
  }}>

   <header>
    <h1>Offline POS Control Center</h1>
    <p>
     Terminal authorization, protected inventory,
     transaction recovery and manager reconciliation.
    </p>
   </header>

   {message&&(
    <p role="status">{message}</p>
   )}

   {!token?(
    <section style={{maxWidth:420,display:'grid',gap:12}}>
     <h2>Manager authentication</h2>

     <input
      type="email"
      placeholder="Manager email"
      aria-label="Manager email"
      autoComplete="username"
      value={email}
      onChange={e=>setEmail(e.target.value)}
     />

     <input
      type="password"
      placeholder="Password"
      aria-label="Manager password"
      autoComplete="current-password"
      value={password}
      onChange={e=>setPassword(e.target.value)}
     />

     <button disabled={busy} onClick={()=>void login()}>
      Sign in
     </button>
    </section>
   ):(
    <>

     <section style={{
      display:'flex',
      flexWrap:'wrap',
      gap:12
     }}>

      <input
       placeholder="Branch location UUID (optional)"
       aria-label="Filter by branch location identifier"
       value={locationId}
       onChange={e=>{
        setPage(1);
        setLocationId(e.target.value);
       }}
      />

      <select
       aria-label="Authorization status filter"
       value={filter}
       onChange={e=>setFilter(e.target.value)}
      >
       {[
        'ALL','ISSUED','RECONCILING',
        'SUSPENDED','RECONCILED','EXPIRED'
       ].map(value=>(
        <option key={value}>{value}</option>
       ))}
      </select>

      <button disabled={busy} onClick={()=>void load()}>
       Refresh
      </button>

      <button disabled={busy} onClick={()=>void logout()}>Sign out</button>

     </section>

     <p>
      Authorization metrics below describe the current
      page, not organization-wide totals.
     </p>

     <section style={{
      display:'grid',
      gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))',
      gap:12
     }}>

      {metrics.map(metric=>(
       <article key={metric.label} style={{
        border:'1px solid #d1d5db',
        borderRadius:10,
        padding:16
       }}>
        <p>{metric.label}</p>
        <strong style={{fontSize:28}}>
         {metric.value}
        </strong>
       </article>
      ))}

     </section>

     <section style={{overflowX:'auto'}}>

      <h2>Authorization register</h2>

      <table style={{width:'100%',borderCollapse:'collapse'}}>
       <thead>
        <tr>
         {[
          'Authorization','Branch / terminal',
          'Status','Expiry','Protected units',
          'Accepted sales','Action'
         ].map(label=>(
          <th key={label} style={cell}>{label}</th>
         ))}
        </tr>
       </thead>

       <tbody>
        {visible.map(row=>(
         <tr key={row.id}>
          <td style={cell}>{row.id}</td>
          <td style={cell}>
           {row.locationId}<br/>
           {row.deviceId}
          </td>
          <td style={cell}>
           {row.status}
           {row.expired&&row.status!=='RECONCILED'
            ?' / EXPIRED':''
           }
          </td>
          <td style={cell}>{date(row.expiresAt)}</td>
          <td style={cell}>{row.remainingQty}</td>
          <td style={cell}>{row.acceptedTransactions}</td>
          <td style={cell}>
           <button onClick={()=>setSelected(row.id)}>
            Details
           </button>
          </td>
         </tr>
        ))}
       </tbody>
      </table>

      {!visible.length&&<p>No matching authorizations.</p>}

     </section>

     <section style={{display:'flex',gap:12}}>
      <button
       disabled={busy||page===1}
       onClick={()=>setPage(p=>p-1)}
      >
       Previous
      </button>

      <span>Page {page}</span>

      <button
       disabled={
        busy||
        (
         authorizations.length<100&&
         page*100>=exceptionTotal
        )
       }
       onClick={()=>setPage(p=>p+1)}
      >
       Next
      </button>
     </section>

     {active&&(
      <section style={{
       border:'1px solid #d1d5db',
       padding:16,
       borderRadius:10,
       overflowX:'auto'
      }}>

       <h2>Authorization details</h2>

       <p>Authorization: {active.id}</p>
       <p>Cashier: {active.cashierId}</p>
       <p>Shift: {active.shiftId}</p>
       <p>Approved by: {active.issuedById}</p>
       <p>Issued: {date(active.issuedAt)}</p>

       <h3>Allocated inventory</h3>

       <table style={{width:'100%',borderCollapse:'collapse'}}>
        <thead>
         <tr>
          {[
           'Variant','Allocated','Consumed',
           'Released','Remaining','Authorized price'
          ].map(label=>(
           <th key={label} style={cell}>{label}</th>
          ))}
         </tr>
        </thead>
        <tbody>
         {active.allocations.map(line=>(
          <tr key={line.variantId}>
           <td style={cell}>{line.variantId}</td>
           <td style={cell}>{line.allocatedQty}</td>
           <td style={cell}>{line.consumedQty}</td>
           <td style={cell}>{line.releasedQty}</td>
           <td style={cell}>
            {line.allocatedQty-line.consumedQty-line.releasedQty}
           </td>
           <td style={cell}>{currency(line.authorizedPrice)}</td>
          </tr>
         ))}
        </tbody>
       </table>

       <h3>Central transaction register</h3>

       <table style={{width:'100%',borderCollapse:'collapse'}}>
        <thead>
         <tr>
          {[
           'Sequence','Local sale','Central sale',
           'Cash','Sold at','Status'
          ].map(label=>(
           <th key={label} style={cell}>{label}</th>
          ))}
         </tr>
        </thead>

        <tbody>
         {active.transactions.map(transaction=>(
          <tr key={transaction.id}>
           <td style={cell}>{transaction.sequence}</td>
           <td style={cell}>{transaction.localSaleId}</td>
           <td style={cell}>{transaction.saleId||'Pending'}</td>
           <td style={cell}>{currency(transaction.cashTotal)}</td>
           <td style={cell}>{date(transaction.soldAt)}</td>
           <td style={cell}>{transaction.status}</td>
          </tr>
         ))}
        </tbody>
       </table>

       <p>
        Accepted cash: {
         currency(
          active.transactions
           .filter(x=>x.status==='ACCEPTED')
           .reduce((n,x)=>n+Number(x.cashTotal),0)
         )
        }
       </p>

       <p>
        Reconciliation note: {
         active.reconciliationNote||'Not recorded'
        }
       </p>

       <textarea
        placeholder="Management action reason"
        maxLength={1000}
        value={reason}
        onChange={e=>setReason(e.target.value)}
       />

       <div style={{display:'flex',gap:12,marginTop:12}}>

        <button
         disabled={busy||active.status!=='ISSUED'}
         onClick={()=>void lifecycle(active.id,'suspend')}
        >
         Suspend authorization
        </button>

        <button
         disabled={busy||active.status!=='SUSPENDED'}
         onClick={()=>void lifecycle(active.id,'resume')}
        >
         Resume reconciliation
        </button>

        <button onClick={()=>setSelected('')}>
         Close details
        </button>

       </div>

       <p>
        Final reconciliation requires the terminal's
        sealed journal and independent manager approval.
        Suspension does not release inventory or
        immediately disable a disconnected terminal.
       </p>

      </section>
     )}

     <section style={{overflowX:'auto'}}>

      <h2>Offline transaction exceptions</h2>

      <p>
       Total exception records matching branch scope:
       {' '}{exceptionTotal}
      </p>

      <table style={{width:'100%',borderCollapse:'collapse'}}>
       <thead>
        <tr>
         {[
          'Authorization','Local sale','Sequence',
          'Reason','Attempts','Last received',
          'Status','Accepted sale'
         ].map(label=>(
          <th key={label} style={cell}>{label}</th>
         ))}
        </tr>
       </thead>

       <tbody>
        {exceptions.map(row=>(
         <tr key={row.id}>
          <td style={cell}>{row.authorizationId}</td>
          <td style={cell}>{row.localSaleId}</td>
          <td style={cell}>{row.sequence}</td>
          <td style={cell}>{row.reason}</td>
          <td style={cell}>{row.attempts}</td>
          <td style={cell}>{date(row.lastReceivedAt)}</td>
          <td style={cell}>{row.status}</td>
          <td style={cell}>{row.acceptedSaleId||'Unresolved'}</td>
         </tr>
        ))}
       </tbody>
      </table>

      {!exceptions.length&&<p>No exception records.</p>}

     </section>

    </>
   )}

  </main>
 );
}