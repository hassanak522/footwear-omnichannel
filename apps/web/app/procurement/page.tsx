'use client';
import {OpeningPartyBalance} from '../admin/financial-cutover/OpeningLedger';

import {readRegisterPages} from '../register-pages';
import {WorkflowTabs} from '../admin/WorkflowNavigation';
import {RecordWorkspace} from '../admin/RecordWorkspace';
/* R14D3_OPERATIONAL_CONTROLS */

import React,{useEffect,useState,useRef} from 'react';
import PortalSignIn from '../PortalSignIn';
import OperationalTable from '../admin/OperationalTable';
import ExecutionWorkspace from './ExecutionWorkspace';
import PurchaseConversion from './PurchaseConversion';
import {CartonRequisitionBuilder,CartonPlanSummary} from './CartonPurchase';
import CommercialRateBuilder,{CartonRateDraft,ContractRateLine} from './CommercialRateBuilder';

const navy='#172b3a';
const teal='#0f766e';

const panel:React.CSSProperties={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:10,
 padding:20,
 marginBottom:16
};

const input:React.CSSProperties={
 padding:10,
 border:'1px solid #cbd5e1',
 borderRadius:6,
 minWidth:0,
 width:'100%',
 boxSizing:'border-box'
};

const button:React.CSSProperties={
 background:teal,
 color:'#fff',
 padding:'10px 16px',
 border:0,
 borderRadius:6,
 cursor:'pointer',
 fontWeight:600
};

const fieldGrid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,200px),1fr))",
 gap:12
};

async function api(path:string,body?:unknown,signal?:AbortSignal){
 const response=await fetch('/api/v1/procurement/'+path,{
  credentials:'same-origin',
  cache:'no-store',signal,
  ...(body!==undefined?{
   method:'POST',
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify(body)
  }:{})
 });

 const data=await response.json();

 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||'Procurement request failed'
  );
 }

 return data;
}

function Field({
 label,value,onChange,type='text'
}:{
 label:string;
 value:any;
 onChange:(value:string)=>void;
 type?:string;
}){
 return <label style={{display:'grid',gap:5,fontSize:13}}>
  <span>{label}</span>
  <input style={input} type={type} step={type==='number'?'any':undefined}
   value={value??''}
   onChange={e=>onChange(e.target.value)}/>
 </label>;
}

function Select({
 label,value,onChange,options
}:{
 label:string;
 value:string;
 onChange:(value:string)=>void;
 options:{value:string;label:string}[];
}){
 return <label style={{display:'grid',gap:5,fontSize:13}}>
  <span>{label}</span>
  <select style={input} value={value}
   onChange={e=>onChange(e.target.value)}>
   <option value="">Select</option>
   {options.map(option=>
    <option key={option.value} value={option.value}>
     {option.label}
    </option>
   )}
  </select>
 </label>;
}

function DataTable({
 headers,rows
}:{
 headers:string[];
 rows:React.ReactNode[][];
}){
 return <OperationalTable
  headers={headers}
  rows={rows}
  scope="procurement"
 />;
}



const supplierFields=[
 ['name','Supplier name'],['legalName','Legal name'],['registrationNumber','Registration number'],
 ['ntn','NTN'],['strn','STRN'],['phone','Phone'],['email','Email'],
 ['address','Address'],['city','City'],['contactPerson','Contact person'],
 ['paymentDays','Payment days'],['leadTimeDays','Lead time (days)'],
 ['minimumOrderValue','Minimum order value (PKR)'],['advancePercentage','Advance payment (%)']
];
const blankSupplier={
 code:'',name:'',category:'UNCLASSIFIED',phone:'',email:'',
 legalName:'',registrationNumber:'',ntn:'',strn:'',address:'',city:'',contactPerson:'',
 paymentDays:'0',leadTimeDays:'0',minimumOrderValue:'0',advancePercentage:'0'
};
function supplierPayload(value:any,editing=false){
 const text=(key:string)=>String(value[key]??'').trim();
 if(text('name').length<2)throw new Error('Enter a supplier name (at least 2 characters).');
 const days=(key:string,label:string)=>{
  const raw=text(key),n=Number(raw);
  if(!/^\d+$/.test(raw)||!Number.isInteger(n)||n<0||n>365)throw new Error(label+' must be a whole number from 0 to 365.');
  return n;
 };
 const amount=(key:string,label:string,max?:number)=>{
  const raw=text(key)||'0';
  if(!/^\d{1,10}(\.\d{1,2})?$/.test(raw)||(max!==undefined&&Number(raw)>max))throw new Error('Enter a valid '+label+'.');
  return raw;
 };
 const payload={
  ...Object.fromEntries(supplierFields.map(([key])=>[key,text(key)])),
  category:value.category,paymentDays:days('paymentDays','Payment days'),
  leadTimeDays:days('leadTimeDays','Lead time'),
  minimumOrderValue:amount('minimumOrderValue','minimum order value'),
  advancePercentage:amount('advancePercentage','advance percentage (0-100)',100)
 };
 if(!editing){
  if(!/^[A-Z0-9_-]{3,80}$/.test(text('code').toUpperCase()))throw new Error('Supplier code must contain 3-80 letters, numbers, hyphens or underscores.');
  return {...payload,code:text('code')};
 }
 if(text('reason').length<5||text('reason').length>500)throw new Error('Enter a profile change reason (5-500 characters).');
 if(value.procurementBlocked&&(text('blockReason').length<5||text('blockReason').length>500))throw new Error('Enter a blocking reason (5-500 characters).');
 return {...payload,expectedVersion:value.expectedVersion,reason:text('reason'),
  procurementBlocked:!!value.procurementBlocked,blockReason:text('blockReason')};
}
const validId=(id:unknown)=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

const blankLine={
 variantId:'',
 quantity:'1',
 estimatedUnitCost:'0'
};

export default function ProcurementPage(){

 const [session,setSession]=useState<any>(null);
 const [locations,setLocations]=useState<any[]>([]);
 const [receivingWarehouses,setReceivingWarehouses]=useState<any[]>([]);
 const [catalog,setCatalog]=useState<any[]>([]);
 const [suppliers,setSuppliers]=useState<any[]>([]);
 const [purchaseHistory,setPurchaseHistory]=useState<any[]>([]);
 const [purchaseRevision,setPurchaseRevision]=useState(0);
 const [contracts,setContracts]=useState<any[]>([]);
 const [requests,setRequests]=useState<any[]>([]);
 const [scorecards,setScorecards]=useState<any[]>([]);
 const [reorder,setReorder]=useState<any[]>([]);

 const [tab,setTab]=useState('Requisitions');
 const [loadedTab,setLoadedTab]=useState('');
 const readRequest=useRef<AbortController|null>(null);
 const runVersion=useRef(0);
 const activeTab=useRef(tab);
 activeTab.current=tab;
 const [createRequestOpen,setCreateRequestOpen]=useState(false);
 const [supplierOpen,setSupplierOpen]=useState(false);
 const [contractOpen,setContractOpen]=useState(false);
 const [tierId,setTierId]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 const [supplier,setSupplier]=useState<any>(blankSupplier);
 const [profile,setProfile]=useState<any>(null);

 const [warehouse,setWarehouse]=useState('');
 const [target,setTarget]=useState('12');

 const [requestId,setRequestId]=useState('');
 const [request,setRequest]=useState({
  requestingLocationId:'',
  destinationLocationId:'',
  supplierId:'',
  purpose:'OPERATIONAL_SUPPLIES',
  reason:'',
  requiredBy:''
 });

 const [lines,setLines]=useState<any[]>([{...blankLine}]);
 const [cartonMode,setCartonMode]=useState(true);
 const [cartonEditorKey,setCartonEditorKey]=useState(0);

 const [contract,setContract]=useState({
  supplierId:'',
  code:'',
  title:'',
  startsAt:'',
  endsAt:'',
  paymentDays:'30',
  advancePercentage:'0',
  rebatePercentage:'0',
  minimumOrderValue:'0',
  notes:''
 });

 const [contractLines,setContractLines]=useState<ContractRateLine[]>([]);
 const [cartonRates,setCartonRates]=useState<CartonRateDraft[]>([]);
 const [rateEditorKey,setRateEditorKey]=useState(0);

 const [decision,setDecision]=useState<any>(null);
 const [decisionReason,setDecisionReason]=useState('');
 const [activation,setActivation]=useState('');
 const [activationReason,setActivationReason]=useState('');

 const commercialAccess=!!session?.roles?.some(
  (r:string)=>[
   'SUPER_ADMIN','PROCUREMENT_MANAGER','PROCUREMENT_OFFICER'
  ].includes(r)
 );

 function setActionAfterCartonSave(){
  setCartonEditorKey(value=>value+1);
  setLines([{...blankLine}]);
  setRequest(previous=>({...previous,reason:''}));
 }

 const merchandiseCartons= commercialAccess&&[
  'RETAIL_MERCHANDISE',
  'WHOLESALE_MERCHANDISE'
 ].includes(request.purpose);


 async function refresh(){
  if(activeTab.current!==tab)return;
  readRequest.current?.abort();
  const controller=new AbortController();
  readRequest.current=controller;
  const read=(key:string)=>api(key,undefined,controller.signal);

  try{
   const s=await read('session');
   if(controller.signal.aborted||activeTab.current!==tab)return;
   setSession(s);

   const commercial=s.roles.some((role:string)=>[
    'SUPER_ADMIN','PROCUREMENT_MANAGER','PROCUREMENT_OFFICER'
   ].includes(role));

   if(!commercial){setSuppliers([]);setContracts([]);setScorecards([]);}

   const execution=s.roles.some((role:string)=>[
    'SUPER_ADMIN','PROCUREMENT_MANAGER','PROCUREMENT_OFFICER','WAREHOUSE_MANAGER'
   ].includes(role));

   if((['Suppliers','Rate contracts','Reorder','Scorecards'].includes(tab)&&!commercial)||
      (tab==='Purchase execution'&&!execution)){
    setLoadedTab('');
    setTab('Requisitions');
    return;
   }

   const sources:{key:string;apply:(value:any)=>void}[]=[];
   if(['Requisitions','Reorder'].includes(tab))
    sources.push({key:'locations',apply:setLocations});
   if(tab==='Requisitions'){sources.push({key:'receiving-warehouses',apply:setReceivingWarehouses});sources.push({key:'catalog?purpose='+encodeURIComponent(request.purpose),apply:setCatalog});}
   if(['Rate contracts','Purchase execution'].includes(tab))
    sources.push({key:'catalog',apply:setCatalog});
   if(['Requisitions','Purchase execution'].includes(tab))
    sources.push({key:'requisitions',apply:setRequests});
   if(commercial&&['Requisitions','Suppliers','Rate contracts'].includes(tab))
    sources.push({key:'suppliers',apply:setSuppliers});
   if(commercial&&['Requisitions','Rate contracts','Purchase execution'].includes(tab))
    sources.push({key:'contracts',apply:setContracts});
   if(commercial&&tab==='Scorecards')
    sources.push({key:'scorecards',apply:value=>setScorecards(value.rows)});

   const values=await Promise.all(sources.map(source=>source.key==='requisitions'?readRegisterPages(read,source.key,200):read(source.key)));
   if(controller.signal.aborted||activeTab.current!==tab)return;
    sources.forEach((source,i)=>source.apply(values[i]));
    if(tab==='Requisitions'){
     const places:any[]=values[sources.findIndex(source=>source.key==='locations')]??[];
     const warehouses:any[]=values[sources.findIndex(source=>source.key==='receiving-warehouses')]??[];
     setRequest(previous=>{
      const warehouseChoices=places.filter(l=>l.type==='WAREHOUSE');
      const requesting=places.some(l=>l.id===previous.requestingLocationId)?previous.requestingLocationId:
       places.length===1?places[0].id:commercial&&warehouseChoices.length===1?warehouseChoices[0].id:'';
      const destinations=previous.purpose==='SERVICES'?places.filter(l=>l.type==='WAREHOUSE'||l.id===requesting):warehouses;
      const destination=destinations.some(l=>l.id===previous.destinationLocationId)?previous.destinationLocationId:
       destinations.some(l=>l.id===requesting)?requesting:destinations.length===1?destinations[0].id:'';
      return {...previous,requestingLocationId:requesting,destinationLocationId:destination};
     });
    }
    setLoadedTab(tab);
  }catch(e){
   if(!controller.signal.aborted&&activeTab.current===tab){
    setLoadedTab('');
    throw e;
   }
  }finally{
   if(readRequest.current===controller)readRequest.current=null;
  }
 }

 async function run(operation:()=>Promise<any>,message:string,reload=true){
  const version=++runVersion.current;
  setBusy(true);setError('');setNotice('');
  try{
   await operation();
   if(reload&&version===runVersion.current)await refresh();
   if(version===runVersion.current)setNotice(message);
  }catch(e){
   if(version===runVersion.current)setError(e instanceof Error?e.message:String(e));
  }finally{
   if(version===runVersion.current)setBusy(false);
  }
 }

 useEffect(()=>{setRequestId(crypto.randomUUID());},[]);
 useEffect(()=>{
  void run(async()=>{},'Procurement workspace loaded');
  return ()=>{readRequest.current?.abort();runVersion.current++;};
 },[tab,tab==='Requisitions'?request.purpose:'']);

 const locationOptions=locations.map(l=>({
  value:l.id,label:l.code+' - '+l.name
 }));

 const supplierOptions=suppliers
  .filter(s=>s.active&&!s.procurementBlocked)
  .map(s=>({value:s.id,label:s.code+' - '+s.name}));

 const variantOptions=catalog.map(v=>({
  value:v.id,
  label:v.sku+' - '+v.product.title+' / '+v.size+' / '+v.color
 }));

 function requisitionHeader(){
  if(!validId(request.requestingLocationId)||!locations.some(l=>l.id===request.requestingLocationId))
   throw new Error('Select the requesting location.');
  const destinations=request.purpose==='SERVICES'?locations.filter(l=>l.type==='WAREHOUSE'||l.id===request.requestingLocationId):receivingWarehouses;
  if(!validId(request.destinationLocationId)||!destinations.some(l=>l.id===request.destinationLocationId))
   throw new Error(request.purpose==='SERVICES'?'Select the service destination.':'Select the receiving warehouse.');
  if(request.reason.trim().length<5||request.reason.trim().length>1000)
   throw new Error('Enter a business justification (5-1000 characters).');
  if(request.supplierId&&(!validId(request.supplierId)||!supplierOptions.some(s=>s.value===request.supplierId)))
   throw new Error('Select an eligible supplier or leave supplier blank.');
  const id=validId(requestId)?requestId:crypto.randomUUID();
  if(id!==requestId)setRequestId(id);
  return {...request,reason:request.reason.trim(),requestId:id};
 }

 const total=lines.reduce(
  (sum,line)=>sum+
   Number(line.quantity||0)*Number(line.estimatedUnitCost||0),0
 );

 function changeLine(index:number,key:string,value:string){
  setLines(previous=>previous.map(
   (line,i)=>i===index?{...line,[key]:value}:line
  ));
 }

 function changeContractLine(
  index:number,key:string,value:string
 ){
  setContractLines(previous=>previous.map(
   (line,i)=>i===index?{...line,[key]:value}:line
  ));
 }

 const executionAccess=!!session?.roles?.some(
  (role:string)=>[
   'SUPER_ADMIN',
   'PROCUREMENT_MANAGER',
   'PROCUREMENT_OFFICER',
   'WAREHOUSE_MANAGER'
  ].includes(role)
 );

 const tabs=[
  ...(commercialAccess
   ?['Requisitions','Suppliers','Rate contracts','Reorder','Scorecards']
   :['Requisitions']),
  ...(executionAccess?['Purchase execution']:[])
 ];

 const tiers=contracts.find(c=>c.id===tierId);
 const feedback=<>
   {error&&<div role="alert" style={{
    ...panel,color:'#b91c1c',borderColor:'#fecaca'
   }}>
    {error}
    {error.includes('Initialize a valid procurement approval policy')&&
     <div style={{marginTop:12}}>
      <strong>Procurement configuration required</strong>
      <p>Ask the Super Admin to initialize the procurement approval limit in HQ. Your current requisition remains on this page.</p>
      <a href="/admin/procurement-settings"
       target="_blank"
       rel="noopener noreferrer"
       style={{color:'#0f766e',fontWeight:700,textDecoration:'underline'}}>
       Open HQ Procurement Settings (Super Admin)
      </a>
      <p>After the policy is saved, return here and retry submission.</p>
     </div>
    }
   </div>}

   {notice&&<div role="status" style={{
    ...panel,color:'#15803d'
   }}>{notice}</div>}
 </>;
 function clearMessage(){setError('');setNotice('');}
 return <main data-wf-u2-page="procurement" style={{
  minHeight:'100vh',
  background:'#f5f7fa',
  color:'#1e293b',
  fontFamily:'Inter,Segoe UI,Arial,sans-serif'
 }}>
  <header data-wf-u2-heading="true" style={{
   background:navy,color:'#fff',padding:'22px 28px'
  }}>
   <div style={{
    display:'flex',justifyContent:'space-between',gap:12,
    alignItems:'center',flexWrap:'wrap'
   }}>
    <div>
     <div style={{fontSize:12,letterSpacing:2}}>WALKIFY</div>
     <h1 data-wf-u2-title="true" style={{margin:'6px 0'}}>Procurement workspace</h1>
     <div data-wf-u2-light-text="true" style={{fontSize:13,color:'#cbd5e1'}}>
      Suppliers, commercial contracts and purchase approvals
     </div>
    </div>
    <button style={button} disabled={busy}
     onClick={()=>run(async()=>{},'Workspace refreshed')}>
     Refresh
    </button>
   </div>
  </header>

  <div data-wf-u2-container="true" style={{maxWidth:1500,margin:'auto',padding:24}}>

   {feedback}

   {!session&&<PortalSignIn portal="procurement"/>}

   {session&&<>
    <WorkflowTabs
     label="Procurement workflow"
     disabled={busy}
     available={tabs}
     value={tab}
     onChange={setTab}
     groups={[
      {label:'Purchase planning',tabs:['Requisitions','Reorder']},
      {label:'Suppliers & contracts',tabs:['Suppliers','Rate contracts','Scorecards']},
      {label:'Purchase execution',tabs:['Purchase execution']}
     ]}
    />

    {loadedTab!==tab&&<p role="status">{busy?'Loading selected procurement records...':'Selected task data unavailable. Use Refresh to retry.'}</p>}
    {loadedTab===tab&&tab==='Requisitions'&&<div style={fieldGrid}>
     {[
      ['Requisitions',requests.length],
      ['Awaiting approval',requests.filter(
       r=>['SUBMITTED','MANAGER_APPROVED'].includes(r.status)
      ).length],
      ['Approved',requests.filter(r=>r.status==='APPROVED').length],
      ['Active contracts',commercialAccess?contracts.filter(
       c=>c.status==='ACTIVE'&&new Date(c.endsAt)>new Date()
      ).length:'Unavailable']
     ].map(([label,value])=>
      <div data-wf-u2-panel="true" key={label} style={panel}>
       <div style={{fontSize:13,color:'#64748b'}}>{label}</div>
       <strong style={{fontSize:28,color:navy}}>{value}</strong>
      </div>
     )}
    </div>}

    {loadedTab===tab&&tab==='Purchase execution'&&executionAccess&&
     <>
      <PurchaseConversion history={purchaseHistory} refresh={()=>setPurchaseRevision(n=>n+1)}
       requests={requests}
       contracts={contracts}
       roles={session.roles}
      />
      <ExecutionWorkspace onOrders={setPurchaseHistory} revision={purchaseRevision} roles={session.roles} catalog={catalog}/>
     </>
    }

    {loadedTab===tab&&tab==='Requisitions'&&<>

     <button type="button" style={button} disabled={busy}
      onClick={()=>{clearMessage();setCreateRequestOpen(true);}}>+ New requisition</button>
     <RecordWorkspace title="New purchase requisition" visible={createRequestOpen}
      busy={busy} feedback={createRequestOpen?feedback:null} onBack={()=>setCreateRequestOpen(false)}>
<section data-wf-u2-panel="true" style={panel}>

      <div style={fieldGrid}>
       <Select label="Requesting location"
        value={request.requestingLocationId}
        options={locationOptions}
        onChange={v=>setRequest({...request,requestingLocationId:v})}/>

       <Select label={request.purpose==='SERVICES'?'Service destination':'Receiving warehouse'}
        value={request.destinationLocationId}
        options={(request.purpose==='SERVICES'?locations.filter(l=>l.type==='WAREHOUSE'||l.id===request.requestingLocationId):receivingWarehouses).map(l=>({value:l.id,label:l.code+' - '+l.name}))}
        onChange={v=>setRequest({...request,destinationLocationId:v})}/>

       <Select label="Procurement purpose"
        value={request.purpose}
        options={session.purposes.filter((p:string)=>commercialAccess||['OPERATIONAL_SUPPLIES','CAPITAL_EQUIPMENT','SERVICES'].includes(p)).map((p:string)=>({
         value:p,label:p.replaceAll('_',' ')
        }))}
        onChange={v=>{if(busy)return;setLoadedTab('');setCatalog([]);setLines([{...blankLine}]);setCartonEditorKey(n=>n+1);setRequest(previous=>({...previous,purpose:v}));}}/>
       {request.purpose==='SERVICES'&&<p className="muted">Service requisitions require non-stock acceptance and cannot be converted into stock purchase orders. For ordinary authorized expenses use <a href="/admin/expenses">Expenses & petty cash</a>.</p>}

       {commercialAccess&&<Select label="Supplier (required for negotiated orders)"
        value={request.supplierId}
        options={supplierOptions}
        onChange={v=>setRequest({...request,supplierId:v})}/>}

       <Field label="Required by" type="date"
        value={request.requiredBy}
        onChange={v=>setRequest({...request,requiredBy:v})}/>

       <Field label="Business justification (required)"
        value={request.reason}
        onChange={v=>setRequest({...request,reason:v})}/>
      </div>

      {merchandiseCartons&&
       <div style={{
        display:'flex',gap:8,flexWrap:'wrap',margin:'14px 0'
       }}>
        <button type="button"
         disabled={busy}
         style={{
          ...button,
          background:cartonMode?teal:'#64748b'
         }}
         onClick={()=>setCartonMode(true)}>
         Purchase by cartons
        </button>

        <button type="button"
         disabled={busy}
         style={{
          ...button,
          background:!cartonMode?teal:'#64748b'
         }}
         onClick={()=>setCartonMode(false)}>
         Purchase by individual SKUs
        </button>
       </div>
      }

      {merchandiseCartons&&cartonMode
       ?<CartonRequisitionBuilder
         key={cartonEditorKey}
         busy={busy}
         supplierId={request.supplierId}
         contracts={contracts}
         onSave={async payload=>{
          await run(async()=>{

            await api('requisitions',{
             ...payload,
             ...requisitionHeader()
            });

           setRequestId(crypto.randomUUID());
           setActionAfterCartonSave();setCreateRequestOpen(false);

          },'Carton purchase requisition created');
         }}
        />
       :<>

      <h3>{merchandiseCartons?'SKU requirements':'Item requirements (base units)'}</h3>

      {lines.map((line,index)=>
       <div key={index} style={{
        ...fieldGrid,marginBottom:12,alignItems:'end'
       }}>
        <Select label="Variant"
         value={line.variantId}
         options={variantOptions}
         onChange={v=>changeLine(index,'variantId',v)}/>

        <Field label="Quantity" type="number"
         value={line.quantity}
         onChange={v=>changeLine(index,'quantity',v)}/>

        <Field label="Unit cost in PKR (exact for negotiated orders)" type="number"
         value={line.estimatedUnitCost}
         onChange={v=>changeLine(index,'estimatedUnitCost',v)}/>

        <button style={{...button,background:'#64748b'}}
         disabled={lines.length===1||busy}
         onClick={()=>setLines(
          lines.filter((_,i)=>i!==index)
         )}>Remove</button>
       </div>
      )}

      <button style={button} disabled={busy}
       onClick={()=>setLines([...lines,{...blankLine}])}>
       Add SKU
      </button>

      <h3>Estimated total: PKR {total.toLocaleString('en-PK',{
       minimumFractionDigits:2,maximumFractionDigits:2
      })}</h3>

       <button style={button} disabled={busy}
        onClick={()=>run(async()=>{
         const header=requisitionHeader();
         const prepared=lines.map((line,index)=>{
          if(!validId(line.variantId))throw new Error('Choose a SKU on line '+(index+1)+'.');
          const quantity=Number(line.quantity);
          if(!Number.isInteger(quantity)||quantity<1||quantity>100000)throw new Error('Enter a positive whole quantity on line '+(index+1)+'.');
          const rate=String(line.estimatedUnitCost).trim();
          if(!/^\d{1,10}(\.\d{1,2})?$/.test(rate)||Number(rate)<=0)throw new Error('Enter a positive unit cost on line '+(index+1)+'.');
          return {variantId:line.variantId,quantity,estimatedUnitCost:rate};
         });
         await api('requisitions',{...header,lines:prepared});

        setRequestId(crypto.randomUUID());
        setLines([{...blankLine}]);
        setRequest(previous=>({...previous,reason:''}));
       setCreateRequestOpen(false);
       },'Purchase requisition created')}>
       Save requisition
      </button>
      </>}
     </section>
     </RecordWorkspace>

     <section data-wf-u2-panel="true" style={panel}>
      <h2>Purchase requisition register</h2>

      <DataTable headers={[
       'Reference','Location','Purpose','Amount (PKR)',
       'Packing','Status','Actions'
      ]} rows={requests.map(r=>[
       r.reference,
       r.requestingLocation?.name,
       r.purpose,
       Number(r.estimatedTotal).toLocaleString('en-PK'),
       r.cartonPlan
        ?String(r.cartonPlan.cartonCount)+' cartons / '+
         String(r.cartonPlan.loosePairs)+' loose pairs'
        :'Individual SKUs',
       r.retailApprovalDelegated&&r.status==='SUBMITTED'
        ?'Awaiting owner approval':r.status,
       <div key={r.id} style={{display:'flex',gap:6}}>
        {r.status==='DRAFT'&&
         <button style={button} disabled={busy}
          onClick={()=>run(
           ()=>api('requisitions/'+r.id+'/submit',{
            expectedVersion:r.version
           }),
           'Requisition processed. Check its current approval status.'
          )}>Submit</button>}

        {!r.purchaseOrderId&&
         (
          session.roles.includes('SUPER_ADMIN')
           ?['DRAFT','SUBMITTED','MANAGER_APPROVED','APPROVED']
             .includes(r.status)
           :r.requestedById===session.actorId&&
            ['DRAFT','SUBMITTED'].includes(r.status)
         )&&
         <button style={button} disabled={busy}
          onClick={()=>{

           const reason=window.prompt(
            'Cancellation / withdrawal reason (5-500 characters)'
           );

           if(reason===null)return;

           if(
            reason.trim().length<5||
            reason.trim().length>500
           ){
            setError('Enter a reason of 5-500 characters');
            return;
           }

           if(!window.confirm(
            'Cancel this unconverted requisition?'
           ))return;

           void run(
            ()=>api('requisitions/'+r.id+'/cancel',{
             expectedVersion:r.version,
             reason:reason.trim()
            }),
            'Requisition cancelled'
           );
          }}>Cancel / withdraw</button>}

        {session.canApprove&&r.requestedById!==session.actorId&&
         (!r.retailApprovalDelegated||session.roles.includes('SUPER_ADMIN'))&&
         ['SUBMITTED','MANAGER_APPROVED'].includes(r.status)&&
         <button style={button} disabled={busy}
          onClick={()=>{
           clearMessage();setDecision({
            id:r.id,
            expectedVersion:r.version,
            requestId:crypto.randomUUID()
           });
           setDecisionReason('');
          }}>Review</button>}
       </div>
      ])}/>


      {decision&&session.canApprove&&<RecordWorkspace title="Approval decision" compact busy={busy}
       feedback={feedback} onBack={()=>setDecision(null)}>
       <div style={panel}>
        {requests.filter(row=>row.id===decision.id).map(row=>
         <p key={row.id}><strong>{row.reference}</strong> · {row.requestingLocation?.name} · PKR {Number(row.estimatedTotal).toLocaleString('en-PK')}</p>)}
       <CartonPlanSummary plan={requests.find(
        row=>row.id===decision.id
       )?.cartonPlan}/>

       <Field label="Decision justification"
        value={decisionReason}
        onChange={setDecisionReason}/>

       <div style={{display:'flex',gap:8,marginTop:12}}>
        {['APPROVE','REJECT'].map(value=>
         <button key={value}
          style={{
           ...button,
           background:value==='REJECT'?'#b91c1c':teal
          }}
          disabled={busy}
          onClick={()=>run(async()=>{
           await api('requisitions/'+decision.id+'/decision',{
            ...decision,
            decision:value,
            reason:decisionReason
           });
           setDecision(null);
          },'Approval decision recorded')}>
          {value}
         </button>
        )}
       </div>
       </div>
      </RecordWorkspace>}
     </section>
    </>}

    {loadedTab===tab&&tab==='Suppliers'&&<>
     {session.canManageCommercial&&<>
      <button style={button} type="button" disabled={busy}
       onClick={()=>{clearMessage();setSupplierOpen(true);}}>+ Register supplier</button>
      <RecordWorkspace title="Register supplier" visible={supplierOpen} busy={busy}
       feedback={supplierOpen?feedback:null} onBack={()=>setSupplierOpen(false)}>
<section data-wf-u2-panel="true" style={panel}>
      <div style={fieldGrid}>
        <Field label="Supplier code" value={supplier.code}
         onChange={v=>setSupplier({...supplier,code:v})}/>
        {supplierFields.map(([key,label])=>
         <Field key={key} label={label}
          type={['paymentDays','leadTimeDays','minimumOrderValue','advancePercentage'].includes(key)?'number':'text'}
          value={supplier[key]}
          onChange={v=>setSupplier({...supplier,[key]:v})}/>
        )}

       <Select label="Supplier category"
        value={supplier.category}
        options={session.categories.map((c:string)=>({
         value:c,label:c.replaceAll('_',' ')
        }))}
        onChange={v=>setSupplier({...supplier,category:v})}/>
      </div>
      <button style={{...button,marginTop:12}} disabled={busy}
       onClick={()=>run(async()=>{
        await api('suppliers',supplierPayload(supplier));
        setSupplier(blankSupplier);setSupplierOpen(false);
       },'Supplier registered')}>
       Create supplier
      </button>
     </section>
      </RecordWorkspace>
     </>}

     <section data-wf-u2-panel="true" style={panel}>
      <h2>Supplier commercial register</h2>
      {session?.roles?.includes('SUPER_ADMIN')&&<OpeningPartyBalance role="ACCOUNTS_PAYABLE"/>}
      <DataTable headers={[
       'Code','Supplier','Category','Payment days',
       'Lead time','Status','Action'
      ]} rows={suppliers.map(s=>[
       s.code,s.name,s.procurementCategory,s.paymentDays,
       s.leadTimeDays,
       s.procurementBlocked?'BLOCKED':s.active?'ACTIVE':'INACTIVE',
       session.canManageCommercial?
        <button key={s.id} style={button}
         disabled={busy} onClick={()=>{clearMessage();setProfile({
          ...s,
          category:s.procurementCategory,
          expectedVersion:s.procurementVersion,
          blockReason:s.procurementBlockReason||'',
          reason:''
         });}}>Edit profile</button>:null
      ])}/>
     </section>

     {profile&&session.canManageCommercial&&<RecordWorkspace title="Supplier profile"
      subtitle={profile.name} busy={busy} feedback={feedback} onBack={()=>setProfile(null)}>
      <section data-wf-u2-panel="true" style={panel}>

      <div style={fieldGrid}>
        {supplierFields.map(([key,label])=>
         <Field key={key} label={label}
          type={['paymentDays','leadTimeDays','minimumOrderValue','advancePercentage'].includes(key)?'number':'text'}
          value={profile[key]}
          onChange={v=>setProfile({...profile,[key]:v})}/>
        )}
        <Field label="Profile change reason (required, 5-500 characters)"
         value={profile.reason} onChange={v=>setProfile({...profile,reason:v})}/>
        {profile.procurementBlocked&&<Field label="Blocking reason (required)"
         value={profile.blockReason} onChange={v=>setProfile({...profile,blockReason:v})}/>}

       <Select label="Category"
        value={profile.category}
        options={session.categories.map((c:string)=>({
         value:c,label:c
        }))}
        onChange={v=>setProfile({...profile,category:v})}/>

       <label>
        <input type="checkbox"
         checked={profile.procurementBlocked}
         onChange={e=>setProfile({
          ...profile,procurementBlocked:e.target.checked
         })}/>
        Block procurement
       </label>
      </div>

      <div style={{display:'flex',gap:8,marginTop:16}}>
       <button style={button} disabled={busy}
        onClick={()=>run(async()=>{
          await api('suppliers/'+profile.id+'/profile',supplierPayload(profile,true));
         setProfile(null);
        },'Commercial profile updated')}>Save profile</button>

      </div>
      </section>
     </RecordWorkspace>}
    </>}

    {loadedTab===tab&&tab==='Rate contracts'&&<>
     {session.canManageCommercial&&<>
      <button style={button} type="button" disabled={busy}
       onClick={()=>{clearMessage();setContractOpen(true);}}>+ New rate contract</button>
      <RecordWorkspace title="New rate contract" visible={contractOpen} busy={busy}
       feedback={contractOpen?feedback:null} onBack={()=>setContractOpen(false)}>
<section data-wf-u2-panel="true" style={panel}>

      <div style={fieldGrid}>
       <Select label="Supplier"
        value={contract.supplierId}
        options={supplierOptions}
         onChange={v=>{
          const selected=suppliers.find(s=>s.id===v);
          setContract(previous=>({...previous,supplierId:v,
           ...(selected?{paymentDays:String(selected.paymentDays??0),minimumOrderValue:String(selected.minimumOrderValue??0),advancePercentage:String(selected.advancePercentage??0)}:{})
          }));
         }}/>

       {[
        'code','title','startsAt','endsAt','paymentDays',
        'advancePercentage','rebatePercentage',
        'minimumOrderValue','notes'
       ].map(key=>
        <Field key={key} label={key}
         type={['startsAt','endsAt'].includes(key)?'date':'text'}
         value={(contract as any)[key]}
         onChange={v=>setContract({...contract,[key]:v})}/>
       )}
      </div>

       <CommercialRateBuilder key={rateEditorKey}
        busy={busy} leadTime={String(suppliers.find(s=>s.id===contract.supplierId)?.leadTimeDays??0)}
        cartons={cartonRates}
        addLines={rows=>{
         const keys=new Set(contractLines.map(l=>l.variantId+':'+Number(l.minimumQuantity)));
         if(rows.some(l=>keys.has(l.variantId+':'+Number(l.minimumQuantity))))throw new Error('A selected SKU already has this minimum quantity tier.');
         if(contractLines.length+rows.length>500)throw new Error('Maximum 500 SKU tiers.');
         setContractLines(previous=>[...previous,...rows]);
        }}
        addCarton={row=>{
         if(cartonRates.some(c=>c.assortmentId===row.assortmentId&&c.minimumCartons===row.minimumCartons))throw new Error('This carton tier is already added.');
         setCartonRates(previous=>[...previous,row]);
        }}
        removeCarton={index=>setCartonRates(previous=>previous.filter((_,i)=>i!==index))}
       />
       <h3>Individual SKU rates and quantity tiers</h3>

      {contractLines.map((line,index)=>
       <div key={index} style={{
        ...fieldGrid,marginBottom:12
       }}>
         <Select label="Variant" value={line.variantId}
          options={line.variantId&&!variantOptions.some(v=>v.value===line.variantId)
           ?[{value:line.variantId,label:line.label||line.variantId},...variantOptions]:variantOptions}
         onChange={v=>changeContractLine(index,'variantId',v)}/>

        {([
         'unitCost','minimumQuantity','orderMultiple','leadTimeDays'
        ] as const).map(key=>
         <Field key={key} label={key}
          value={line[key]}
          onChange={v=>changeContractLine(index,key,v)}/>
        )}

        <button style={button}
         disabled={busy}
         onClick={()=>setContractLines(
          contractLines.filter((_,i)=>i!==index)
         )}>Remove</button>
       </div>
      )}

      <div style={{display:'flex',gap:8}}>
       <button style={button} disabled={busy}
        onClick={()=>setContractLines([
         ...contractLines,{
          variantId:'',unitCost:'0',
          minimumQuantity:'1',orderMultiple:'1',leadTimeDays:'0'
         }
        ])}>Add rate tier</button>

       <button style={button} disabled={busy}
        onClick={()=>run(async()=>{
          if(!validId(contract.supplierId))throw new Error('Select a supplier for the rate contract.');
          if(!contractLines.length&&!cartonRates.length)throw new Error('Add at least one SKU or carton rate.');
          const tiers=contractLines.map((line,index)=>{
           if(!validId(line.variantId))throw new Error('Select a SKU on rate tier '+(index+1)+'.');
           return {variantId:line.variantId,unitCost:line.unitCost.trim(),
            minimumQuantity:Number(line.minimumQuantity),orderMultiple:Number(line.orderMultiple),leadTimeDays:Number(line.leadTimeDays)};
          });
          await api('contracts',{
           ...contract,paymentDays:Number(contract.paymentDays),lines:tiers,
           cartonRates:cartonRates.map(({assortmentId,version,cartonRate,minimumCartons,orderMultipleCartons,leadTimeDays})=>({
            assortmentId,version,cartonRate,minimumCartons,orderMultipleCartons,leadTimeDays
           }))
          });
          setContractLines([]);
          setCartonRates([]);
          setRateEditorKey(n=>n+1);

         setContract(previous=>({
          ...previous,code:'',title:''
         }));
        setContractOpen(false);
        },'Draft rate contract created')}>
        Save contract
       </button>
      </div>
     </section>
      </RecordWorkspace>
     </>}

     <section data-wf-u2-panel="true" style={panel}>
      <h2>Rate contract register</h2>
      <DataTable headers={[
       'Code','Supplier','Version','Validity','Tiers','Status','Action'
      ]} rows={contracts.map(c=>[
       c.code,c.supplier?.name,c.version,
       c.startsAt.slice(0,10)+' to '+c.endsAt.slice(0,10),
        <div key={c.id}>{c.lines.length} SKU tiers{c.cartonRates?.length>0&&
         <button type="button" style={button} disabled={busy} onClick={()=>setTierId(c.id)}>{c.cartonRates.length} carton tiers</button>}</div>,
       c.status==='ACTIVE'&&new Date(c.endsAt)<=new Date()
        ?'EXPIRED':c.status,
       c.status==='DRAFT'&&session.canManageCommercial?
        <button key={c.id} style={button}
         disabled={busy} onClick={()=>{clearMessage();setActivation(c.id);}}>Activate</button>:null
      ])}/>

      {tiers&&<RecordWorkspace title="Carton tiers" subtitle={tiers.code}
       compact busy={busy} onBack={()=>setTierId('')}>
       <div style={panel}>
          {tiers.cartonRates.map((r:any,i:number)=><div key={i}>{r.code} v{r.version}: PKR {r.cartonRate} / {r.pairs} pairs; minimum {r.minimumCartons} cartons</div>)}
       </div>
      </RecordWorkspace>}
      {activation&&session.canManageCommercial&&<RecordWorkspace title="Activate rate contract"
       subtitle={contracts.find(c=>c.id===activation)?.code} compact busy={busy} feedback={feedback}
       onBack={()=>{setActivation('');setActivationReason('');}}>
       <div style={panel}>
       <Field label="Activation justification"
        value={activationReason}
        onChange={setActivationReason}/>

       <button style={{...button,marginTop:12}} disabled={busy}
        onClick={()=>run(async()=>{
         await api('contracts/'+activation+'/activate',{
          reason:activationReason
         });
         setActivation('');
         setActivationReason('');
        },'Rate contract activated')}>
        Confirm activation
       </button>
       </div>
      </RecordWorkspace>}
     </section>
    </>}

    {loadedTab===tab&&tab==='Reorder'&&<section data-wf-u2-panel="true" style={panel}>
     <h2>Size-level reorder recommendations</h2>
     <p>Review suggested quantities before creating a requisition.</p>

     <div style={fieldGrid}>
      <Select label="Warehouse"
       value={warehouse}
       options={locations.filter(l=>l.type==='WAREHOUSE').map(l=>({
        value:l.id,label:l.name
       }))}
       onChange={setWarehouse}/>

      <Field label="Target units per SKU" type="number"
       value={target} onChange={setTarget}/>
     </div>

     <button style={{...button,margin:'16px 0'}}
      disabled={busy||!warehouse}
      onClick={()=>run(async()=>{
       const result=await api(
        'reorder?warehouseId='+encodeURIComponent(warehouse)+
        '&target='+encodeURIComponent(target)
       );
       setReorder(result.rows);
      },'Recommendations calculated',false)}>
      Calculate recommendations
     </button>

     <DataTable headers={[
      'SKU','Product','Size','Color','Retail available',
      'Protected','Incoming','Suggested','Integrity'
     ]} rows={reorder.map(r=>[
      r.sku,r.product,r.size,r.color,
      r.retailAvailable,r.protectedUnits,r.incoming,
      r.recommendedQuantity,r.integrityValid?'VALID':'REVIEW'
     ])}/>

     <button style={{...button,marginTop:12}}
      disabled={busy||!reorder.some(r=>
       r.integrityValid&&r.recommendedQuantity>0&&r.estimatedUnitCost
      )}
      onClick={()=>{
       const selected=reorder.filter(r=>
        r.integrityValid&&r.recommendedQuantity>0&&
        Number(r.estimatedUnitCost)>0
       ).slice(0,500);

       setRequest(previous=>({
        ...previous,
        requestingLocationId:warehouse,
        destinationLocationId:warehouse,
        purpose:'RETAIL_MERCHANDISE',
        reason:'Review of warehouse reorder recommendations'
       }));

       setLines(selected.map(r=>({
        variantId:r.variantId,
        quantity:String(r.recommendedQuantity),
        estimatedUnitCost:String(r.estimatedUnitCost)
       })));

        setCartonMode(false);
        setCreateRequestOpen(true);
        setTab('Requisitions');
      }}>
      Prepare requisition from recommendations
     </button>
    </section>}

    {loadedTab===tab&&tab==='Scorecards'&&<section data-wf-u2-panel="true" style={panel}>
     <h2>Supplier performance evidence</h2>

     <DataTable headers={[
      'Supplier','Received orders','Ordered units','Received units',
      'Quantity fulfillment','Average receipt days'
     ]} rows={scorecards.map(s=>[
      s.name,s.receivedOrders,s.orderedUnits,s.receivedUnits,
      s.quantityFulfillmentPercentage===null
       ?'N/A':s.quantityFulfillmentPercentage+'%',
      s.averageReceiptLeadTimeDays??'N/A'
     ])}/>

     <p style={{color:'#64748b',fontSize:13}}>
      Based on recorded purchase receipts. Defect rates and promised
      delivery performance require the R12-C quality and receipt workflow.
     </p>
    </section>}

    <p style={{fontSize:12,color:'#64748b'}}>
     Procurement approval does not authorize supplier payment or
     automatically receive inventory.
    </p>
   </>}
  </div>
 </main>;
}
