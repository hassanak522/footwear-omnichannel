'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import styles from './bi.module.css';

type Cell=string|number|boolean|null;

type Report={
 summary:Record<string,Cell>;
 tables:Record<string,Record<string,Cell>[]>;
 notes:string[];
 generatedAt:string;
};

type Location={
 id:string;
 name:string;
 code:string;
 type:string;
};

// R11_F2_INVENTORY_INTELLIGENCE
const areas=[
 {key:'refund-exposure',label:'Refund Exposure',
  roles:[
   'SUPER_ADMIN',
   'BRANCH_MANAGER',
   'FINANCE_OFFICER',
   'FINANCE_MANAGER'
  ]},
 {key:'aging',label:'Inventory Aging',
  roles:['SUPER_ADMIN']},
 {key:'demand',label:'Demand & Replenishment',
  roles:['SUPER_ADMIN']},
 {key:'inventory',label:'Inventory Intelligence',
  roles:['SUPER_ADMIN','BRANCH_MANAGER','WAREHOUSE_MANAGER']},
 {key:'retail',label:'Retail Performance',
  roles:['SUPER_ADMIN','BRANCH_MANAGER','FINANCE_OFFICER','FINANCE_MANAGER']},
 {key:'purchasing',label:'Purchasing Intelligence',
  roles:['SUPER_ADMIN','WAREHOUSE_MANAGER','FINANCE_OFFICER','FINANCE_MANAGER']},
 {key:'controls',label:'Chain-wide Controls',
  roles:['SUPER_ADMIN','BRANCH_MANAGER']},
 {key:'returns',label:'Returns & Staff',
  roles:['SUPER_ADMIN','BRANCH_MANAGER','FINANCE_OFFICER','FINANCE_MANAGER']}
];

const human=(key:string)=>key
 .replace(/([a-z0-9])([A-Z])/g,'$1 $2')
 .replace(/^./,letter=>letter.toUpperCase());

const localDate=()=>new Date(
 Date.now()+5*3600000
).toISOString().slice(0,10);

function format(key:string,value:Cell|undefined){

 if(value===null||value===undefined){
  return 'Unavailable';
 }

 if(typeof value==='boolean'){
  return value?'Yes':'No';
 }

 if(
  /percent/i.test(key)&&
  Number.isFinite(Number(value))
 ){
  return Number(value).toFixed(2)+'%';
 }

 if(
  /value|amount|cost|profit|discount|cash|shortage|overage|settlement|grossSales|netSales/i.test(key)&&
  !/units|salesId|coveredSales|count|reconciliation|register|status|approved|cashier/i.test(key)&&
  Number.isFinite(Number(value))
 ){
  return new Intl.NumberFormat('en-PK',{
   style:'currency',
   currency:'PKR',
   maximumFractionDigits:2
  }).format(Number(value));
 }

 if(
  typeof value==='string'&&
  /^-?\d+\.\d{2}$/.test(value)&&
  /refund|credit|revenue|cogs|contribution|payment/i.test(key)&&
  !/percent|rate|ratio|count|position|status|margin/i.test(key)
 ){
  return new Intl.NumberFormat('en-PK',{
   style:'currency',
   currency:'PKR',
   maximumFractionDigits:2
  }).format(Number(value));
 }

 if(typeof value==='number'){
  return value.toLocaleString('en-PK');
 }

 return String(value);
}

async function api(path:string,signal?:AbortSignal){

 const response=await fetch('/api/v1'+path,{
  cache:'no-store',
  credentials:'same-origin',
  signal
 });

 const data=await response.json().catch(()=>null);

 if(!response.ok){
  throw new Error(
   Array.isArray(data?.message)
    ?data.message.join('; ')
    :data?.message??`Request failed (${response.status})`
  );
 }

 if(data===null){
  throw new Error('Invalid server response');
 }

 return data;
}

function csvCell(value:Cell|undefined){

 let text=String(value??'');

 // Prevent spreadsheet formula injection in textual cells.
 if(typeof value==='string'&&
    /^[\s]*[=+\-@\t\r\n]/.test(text)&&
    !/^-?\d+(\.\d+)?$/.test(text)){
  text="'"+text;
 }

 return '"'+text.replace(/"/g,'""')+'"';
}

function exportCsv(
 name:string,
 rows:Record<string,Cell>[]
){

 if(!rows.length)return;

 const columns=Array.from(
  new Set(rows.flatMap(row=>Object.keys(row)))
 );

 const content=[
  columns.map(csvCell).join(','),
  ...rows.map(row=>
   columns.map(column=>csvCell(row[column])).join(',')
  )
 ].join('\r\n');

 const blob=new Blob(
  ['\uFEFF',content],
  {type:'text/csv;charset=utf-8'}
 );

 const url=URL.createObjectURL(blob);

 const anchor=document.createElement('a');
 anchor.href=url;
 anchor.download=name+'.csv';
 document.body.appendChild(anchor);
 anchor.click();
 anchor.remove();

 setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export default function BusinessIntelligence(){

 const router=useRouter();

 const [roles,setRoles]=useState<string[]>([]);
 const [ready,setReady]=useState(false);
 const [area,setArea]=useState('inventory');
 const [locations,setLocations]=useState<Location[]>([]);
 const [locationId,setLocationId]=useState('');
 const [thresholdDays,setThresholdDays]=useState(90);
 const [demandDays,setDemandDays]=useState(30);
 const [targetCoverage,setTargetCoverage]=useState(30);

 const [from,setFrom]=useState(
  ()=>localDate().slice(0,7)+'-01'
 );

 const [to,setTo]=useState(localDate);

 const [report,setReport]=useState<Report|null>(null);
 const [loadedLabel,setLoadedLabel]=useState('');
 const [table,setTable]=useState('');
 const [search,setSearch]=useState('');
 const [page,setPage]=useState(0);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');

 const requestRef=useRef<AbortController|null>(null);

 const finance=roles.some(role=>
  ['FINANCE_OFFICER','FINANCE_MANAGER'].includes(role)
 );

 const allowed=areas.filter(item=>
  item.roles.some(role=>
   roles.includes(role)&&
   (!finance||
    ['FINANCE_OFFICER','FINANCE_MANAGER'].includes(role))
  )
 );

 useEffect(()=>{

  let active=true;

  async function authenticate(){

   try{

    const response=await fetch(
     '/api/admin-session/status',{
      cache:'no-store',
      credentials:'same-origin'
     }
    );

    if(!response.ok){
     throw new Error('Session verification unavailable');
    }

    const session=await response.json();

    if(!active)return;

    if(!session.sessionPresent||
       !Array.isArray(session.roles)){
     router.replace('/admin/finance-login');
     return;
    }

    const financeAccount=session.roles.some(
     (role:string)=>
      ['FINANCE_OFFICER','FINANCE_MANAGER'].includes(role)
    );

    const permitted=areas.filter(item=>
     item.roles.some(role=>
      session.roles.includes(role)&&
      (!financeAccount||
       ['FINANCE_OFFICER','FINANCE_MANAGER'].includes(role))
     )
    );

    if(!permitted.length){
     router.replace('/admin');
     return;
    }

    setRoles(session.roles);
    setArea(
     permitted.some(item=>item.key==='inventory')
      ?'inventory'
      :permitted[0].key
    );

    const rows=await api(
     '/business-intelligence/locations'
    );

    if(!active)return;

    if(!Array.isArray(rows)){
     throw new Error('Invalid location response');
    }

    setLocations(rows);

    setReady(true);

   }catch(error){

    if(active)setError(
     error instanceof Error?error.message:String(error)
    );
   }
  }

  void authenticate();

  return()=>{
   active=false;
   requestRef.current?.abort();
  };

 },[router]);

 function invalidate(){

  requestRef.current?.abort();
  requestRef.current=null;
  setBusy(false);
  setReport(null);
  setLoadedLabel('');
  setTable('');
  setPage(0);
  setSearch('');
  setError('');
 }

 async function load(){

  requestRef.current?.abort();

  const controller=new AbortController();
  requestRef.current=controller;

  setBusy(true);
  setReport(null);
  setError('');
  setSearch('');
  setPage(0);

  try{

   const params=new URLSearchParams({from,to});

   if(locationId)params.set('locationId',locationId);

   let result:Report;

   if(area==='aging'){

    const query=new URLSearchParams({
     thresholdDays:String(thresholdDays)
    });

    if(locationId)query.set('locationId',locationId);

    const data=await api(
     '/hq/aging-inventory?'+query,
     controller.signal
    );

    if(!Array.isArray(data.rows)||!data.summary){
     throw new Error('Invalid aging report response');
    }

    result={
     generatedAt:data.generatedAt,
     summary:{
      ...data.summary,
      thresholdDays:data.thresholdDays,
      stockPositions:data.rows.length,
      missingReceiptHistory:data.rows.filter(
       (row:any)=>!row.firstRecordedReceipt
      ).length
     },
     tables:{
      agingCandidates:data.rows.filter(
       (row:any)=>row.candidate===true
      ),
      inventoryAgeRegister:data.rows,
      missingReceiptHistory:data.rows.filter(
       (row:any)=>!row.firstRecordedReceipt
      )
     },
     notes:data.notes
    };

   }else if(area==='demand'){

    const data=await api(
     '/hq/availability-adjusted-demand?days='+
      encodeURIComponent(String(demandDays)),
     controller.signal
    );

    if(!Array.isArray(data.rows)||!data.summary){
     throw new Error('Invalid demand report response');
    }

    const rows=data.rows
     .filter((row:any)=>
      !locationId||row.locationId===locationId
     )
     .map((row:any)=>{

      const adjusted=row.adjustedDailyDemand;

      const dailyDemand=
       typeof adjusted==='number'&&
       Number.isFinite(adjusted)&&adjusted>0
        ?adjusted
        :Number(row.observedDailySales);

      const validDemand=
       Number.isFinite(dailyDemand)&&dailyDemand>0;

      const available=Number(row.currentAvailable);

      const validStock=
       Number.isFinite(available)&&available>=0;

      const coverage=validDemand&&validStock
       ?Number((available/dailyDemand).toFixed(2))
       :null;

      const suggested=validDemand&&validStock
       ?Math.max(
         0,
         Math.ceil(
          dailyDemand*targetCoverage-available
         )
        )
       :null;

      return {
       ...row,
       planningDailyDemand:validDemand
        ?Number(dailyDemand.toFixed(4)):null,
       planningBasis:
        !validDemand?'INSUFFICIENT_DEMAND':
        typeof adjusted==='number'&&adjusted>0
         ?'AVAILABILITY_ADJUSTED':
          'OBSERVED_SALES',
       estimatedStockCoverageDays:coverage,
       targetCoverageDays:targetCoverage,
       suggestedReplenishmentUnits:suggested,
       planningStatus:
        !validDemand||!validStock
         ?'INSUFFICIENT_DATA':
        available===0?'STOCKOUT':
        coverage!==null&&coverage<targetCoverage
         ?'BELOW_TARGET':'COVERED'
      };
     });

    const recommendations=rows.filter(
     (row:any)=>
      Number(row.suggestedReplenishmentUnits)>0
    );

    result={
     generatedAt:data.period.to,
     summary:{
      observationDays:demandDays,
      targetCoverageDays:targetCoverage,
      skuBranchPairs:rows.length,
      stockoutPositions:rows.filter(
       (row:any)=>row.currentAvailable===0
      ).length,
      replenishmentCandidates:recommendations.length,
      suggestedReplenishmentUnits:
       recommendations.reduce(
        (total:number,row:any)=>
         total+row.suggestedReplenishmentUnits,0
       ),
      insufficientDemandPositions:rows.filter(
       (row:any)=>row.planningStatus==='INSUFFICIENT_DATA'
      ).length
     },
     tables:{
      replenishmentRecommendations:recommendations,
      stockCoverage:rows,
      stockoutRegister:rows.filter(
       (row:any)=>row.currentAvailable===0
      ),
      insufficientDemandHistory:rows.filter(
       (row:any)=>row.planningStatus==='INSUFFICIENT_DATA'
      )
     },
     notes:[
      ...data.notes,
      'Coverage is current sellable stock divided by estimated daily demand.',
      'Suggested replenishment targets the selected coverage period.',
      'Observed sales are used when adjusted demand is unavailable.',
      'Zero-sales positions require manual demand assessment.',
      'Recommendations do not account for inbound purchase orders or transfers.',
      'Recommendations are advisory and create no orders or reservations.'
     ]
    };

   }else{

    result=await api(
     '/business-intelligence/'+area+'?'+params,
     controller.signal
    );

   }

   if(
    !result.summary||
    !result.tables||
    !Array.isArray(result.notes)||
    !Object.values(result.tables).every(Array.isArray)
   ){
    throw new Error('Invalid report response');
   }

   if(controller.signal.aborted)return;

   setReport(result);

   setTable(Object.keys(result.tables)[0]??'');

   setLoadedLabel(
    area==='inventory'
     ?'Current inventory snapshot'
     :area==='aging'
      ?`Inventory aging: ${thresholdDays} days`
      :area==='demand'
       ?`Demand: last ${demandDays} days`
       :`${from} to ${to}`
   );

  }catch(error){

   if(!controller.signal.aborted){
    setError(
     error instanceof Error?error.message:String(error)
    );
   }

  }finally{

   if(requestRef.current===controller){
    setBusy(false);
   }
  }
 }

 const rows=report?.tables[table]??[];

 const filtered=rows.filter(row=>
  Object.values(row).some(value=>
   String(value??'').toLowerCase()
    .includes(search.toLowerCase())
  )
 );

 const columns=Array.from(
  new Set(rows.flatMap(row=>Object.keys(row)))
 );

 const pageSize=50;
 const totalPages=Math.max(
  1,Math.ceil(filtered.length/pageSize)
 );

 const currentPage=Math.min(page,totalPages-1);

 const visible=filtered.slice(
  currentPage*pageSize,
  (currentPage+1)*pageSize
 );

 if(!ready){

  return <main data-wf-u2-page="admin/business-intelligence" className={styles.shell}>
   <section data-wf-u2-panel="true" data-wf-u2-heading="true" className={styles.panel}>
    <h1 data-wf-u2-title="true">Business Intelligence</h1>
    <p>{error||'Verifying reporting permissions...'}</p>
    <a href="/admin/finance-login">Sign in</a>
   </section>
  </main>;
 }

 return <main data-wf-u2-page="admin/business-intelligence" className={styles.shell}>

  <header data-wf-u2-heading="true" className={styles.header}>
   <div>
    <small>WALKIFY</small>
    <h1 data-wf-u2-title="true">Business Intelligence</h1>
    <p>Enterprise reporting and operational analytics</p>
   </div>

   <div className={styles.actions}>
    <a href={finance
     ?'/admin/finance-workspace'
     :'/admin'}>
     Return to workspace
    </a>
   </div>
  </header>

  <nav className={styles.nav}>
   {allowed.map(item=>
    <button key={item.key}
     className={area===item.key?styles.active:''}
     onClick={()=>{
      invalidate();
      setArea(item.key);
      setLocationId('');
     }}>
     {item.label}
    </button>
   )}
  </nav>

  <section data-wf-u2-panel="true" className={styles.panel}>
   <h2>Report filters</h2>

   <div className={styles.filters}>

    <label>
     Location
     <select value={locationId}
      onChange={e=>{
       invalidate();
       setLocationId(e.target.value);
      }}>
      <option value="">All authorized locations</option>
      {locations.filter(location=>
       area==='purchasing'
        ?location.type==='WAREHOUSE'
        :['retail','returns','refund-exposure','demand']
          .includes(area)
         ?location.type==='BRANCH'
         :true
      ).map(location=>
       <option key={location.id} value={location.id}>
        {location.name} ({location.code})
       </option>
      )}
     </select>
    </label>

    {area==='aging'&&<label>
     Aging threshold
     <select value={thresholdDays}
      onChange={e=>{
       invalidate();
       setThresholdDays(Number(e.target.value));
      }}>
      {[30,60,90,120,180,365].map(days=>
       <option key={days} value={days}>
        {days} days
       </option>
      )}
     </select>
    </label>}

    {area==='demand'&&<>
     <label>Demand observation period
      <select value={demandDays}
       onChange={e=>{
        invalidate();
        setDemandDays(Number(e.target.value));
       }}>
       {[7,14,21,30].map(days=>
        <option key={days} value={days}>
         {days} days
        </option>
       )}
      </select>
     </label>

     <label>Target stock coverage
      <select value={targetCoverage}
       onChange={e=>{
        invalidate();
        setTargetCoverage(Number(e.target.value));
       }}>
       {[7,14,21,30,45,60].map(days=>
        <option key={days} value={days}>
         {days} days
        </option>
       )}
      </select>
     </label>
    </>}

    {!['inventory','aging','demand'].includes(area)&&<>

     <label>From
      <input type="date" value={from}
       onChange={e=>{
        invalidate();
        setFrom(e.target.value);
       }}/>
     </label>

     <label>To
      <input type="date" value={to}
       onChange={e=>{
        invalidate();
        setTo(e.target.value);
       }}/>
     </label>

    </>}

    <button className={styles.active}
     disabled={busy||
      (!['inventory','aging','demand'].includes(area)&&(!from||!to||from>to))}
     onClick={()=>void load()}>
     {busy?'Generating report...':'Generate report'}
    </button>

   </div>

   <p className={styles.muted}>
    {area==='inventory'
     ?'Current stock snapshot across authorized locations.'
     :area==='aging'
      ?'Estimated stock age and accepted sales inactivity.'
      :area==='demand'
       ?'Observed demand and advisory replenishment planning.'
       :'Business date basis: Asia/Karachi.'}
   </p>
  </section>

  {error&&<div role="alert" className={styles.error}>
   {error}
  </div>}

  {!report&&!busy&&!error&&
   <section data-wf-u2-panel="true" className={styles.panel}>
    Select report filters and generate the report.
   </section>}

  {report&&<>

   <div className={styles.toolbar}>
    <div>
     <h2>Key performance indicators</h2>
     <p className={styles.muted}>
      {loadedLabel} · Generated {
       new Date(report.generatedAt).toLocaleString('en-PK',{
        timeZone:'Asia/Karachi'
       })
      }
     </p>
    </div>

    <button onClick={()=>exportCsv(
     `walkify-${area}-summary`,
     [report.summary]
    )}>Export summary</button>
   </div>

   <div className={styles.metrics}>
    {Object.entries(report.summary).map(([key,value])=>
     <article key={key} className={styles.metric}>
      <span>{human(key)}</span>
      <strong>{format(key,value)}</strong>
     </article>
    )}
   </div>

   {area==='retail'&&
    report.tables.branchPerformance?.length>0&&
    <section data-wf-u2-panel="true" className={styles.panel}>
     <h2>Branch net sales before returns</h2>

     {report.tables.branchPerformance.map((row,index)=>{

      const maximum=Math.max(
       1,
       ...report.tables.branchPerformance.map(
        item=>Number(item.netSales)||0
       )
      );

      return <div key={index} className={styles.barRow}>
       <span>{row.name}</span>
       <div className={styles.barTrack}>
        <div className={styles.bar}
         style={{
          width:`${Math.max(
           0,Number(row.netSales)/maximum*100
          )}%`
         }}/>
       </div>
       <strong>{format('netSales',row.netSales)}</strong>
      </div>;
     })}

    </section>}

   <section data-wf-u2-panel="true" className={styles.panel}>

    <div className={styles.toolbar}>
     <h2>Detailed reporting registers</h2>
     <button disabled={!filtered.length}
      onClick={()=>exportCsv(
       `walkify-${area}-${table}`,
       filtered
      )}>
      Export filtered CSV
     </button>
    </div>

    <div className={styles.nav}>
     {Object.keys(report.tables).map(key=>
      <button key={key}
       className={table===key?styles.active:''}
       onClick={()=>{
        setTable(key);
        setSearch('');
        setPage(0);
       }}>
       {human(key)}
      </button>
     )}
    </div>

    <div className={styles.toolbar}>
     <input
      aria-label="Search report records"
      placeholder="Search report records..."
      value={search}
      onChange={e=>{
       setSearch(e.target.value);
       setPage(0);
      }}/>
     <span className={styles.muted}>
      {filtered.length.toLocaleString('en-PK')} records
     </span>
    </div>

    <div data-wf-u2-tablewrap="true" className={styles.tableWrap}>
     <table data-wf-u2-table="true">
      <thead><tr>
       {columns.map(key=>
        <th key={key}>{human(key)}</th>
       )}
      </tr></thead>

      <tbody>
       {visible.map((row,index)=>
        <tr key={index}>
         {columns.map(key=>
          <td key={key}
           className={
            key==='integrityValid'&&row[key]===false
             ?styles.danger
             :key==='available'&&row[key]===0
              ?styles.danger
              :key==='available'&&Number(row[key])<=3
               ?styles.warning:''
           }>
           {format(key,row[key])}
          </td>
         )}
        </tr>
       )}
      </tbody>
     </table>
    </div>

    {!visible.length&&<p>No matching records.</p>}

    <div className={styles.toolbar}>
     <button disabled={currentPage===0}
      onClick={()=>setPage(currentPage-1)}>
      Previous
     </button>

     <span>
      Page {currentPage+1} of {totalPages}
     </span>

     <button disabled={currentPage>=totalPages-1}
      onClick={()=>setPage(currentPage+1)}>
      Next
     </button>
    </div>

   </section>

   <section data-wf-u2-panel="true" className={styles.panel}>
    <h2>Reporting basis and limitations</h2>
    <ul>
     {report.notes.map((note,index)=>
      <li key={index}>{note}</li>
     )}
    </ul>
   </section>

  </>}

 </main>;
}
