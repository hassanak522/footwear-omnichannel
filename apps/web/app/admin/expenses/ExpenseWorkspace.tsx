'use client';

import {RecordWorkspace,RegisterPages} from '../RecordWorkspace';
import FinanceSections from '../FinanceSections';
import {useEffect,useState} from 'react';

type Row=Record<string,any>;

const panel:React.CSSProperties={
 background:'#fff',
 border:'1px solid #e2e8f0',
 borderRadius:12,
 padding:20,
 marginBottom:18
};

const grid:React.CSSProperties={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,210px),1fr))",
 gap:14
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

function format(value:unknown){

 const number=Number(value??0);

 return 'PKR '+number.toLocaleString('en-PK',{
  minimumFractionDigits:2,
  maximumFractionDigits:2
 });

}

function label(value:unknown){
 return String(value??'').replace(/_/g,' ');
}

function Field({
 name,children
}:{
 name:string;
 children:React.ReactNode
}){

 return <label style={{
  display:'grid',
  gap:6,
  fontWeight:600,
  fontSize:13
 }}>
  {name}
  {children}
 </label>;

}

async function api(path:string,body?:Row){

 const response=await fetch('/api/v1/expenses/'+path,{
  credentials:'same-origin',
  cache:'no-store',
  ...(body===undefined?{}:{
   method:'POST',
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify(body)
  })
 });

 const data=await response.json().catch(()=>null);

 if(!response.ok){

  const error=new Error(
   Array.isArray(data?.message)
    ?data.message.join('; ')
    :data?.message??'Request failed ('+response.status+')'
  ) as Error&{status?:number};

  error.status=response.status;

  throw error;

 }

 return data;

}

function Table({
 rows,
 columns,
 onSelect
}:{
 rows:Row[];
 columns:{
  key:string;
  name:string;
  money?:boolean;
  date?:boolean;
 }[];
 onSelect?:(row:Row)=>void
}){
 const [index,setIndex]=useState(0);
 const page=Math.min(index,Math.max(0,Math.ceil(rows.length/15)-1));
 return <>
  <RegisterPages page={page} size={15} count={rows.length} onPage={setIndex}/>
 <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>

  {!rows.length&&<p>No records available.</p>}

  {!!rows.length&&<table data-wf-u2-table="true" style={{
   width:'100%',
   borderCollapse:'collapse',
   fontSize:13
  }}>

   <thead>
    <tr>
     {columns.map(column=>
      <th key={column.key} style={{
       padding:10,
       textAlign:'left',
       background:'#f1f5f9',
       whiteSpace:'nowrap'
      }}>
       {column.name}
      </th>
     )}
     {onSelect&&<th>Action</th>}
    </tr>
   </thead>

   <tbody>
    {rows.slice(page*15,page*15+15).map((row,index)=>
     <tr key={row.id??row.requestId??index}>

      {columns.map(column=>
       <td key={column.key} style={{
        padding:10,
        borderBottom:'1px solid #e2e8f0'
       }}>
        {
         column.money
          ?format(row[column.key])
          :column.date&&row[column.key]
           ?new Date(row[column.key]).toLocaleString()
           :label(row[column.key]??'-')
        }
       </td>
      )}

      {onSelect&&<td style={{padding:8}}>

       <button
        style={button}
        onClick={()=>onSelect(row)}
       >
        Open
       </button>

      </td>}

     </tr>
    )}
   </tbody>

  </table>}

 </div></>;

}

const initialForm={
 kind:'EXPENSE',
 category:'RENT',
 method:'PETTY_CASH',
 amount:'',
 beneficiary:'',
 description:'',
 documentReference:''
};


function RoutinePettyCashPolicy({locationId,categories}:{
 locationId:string;categories:string[]
}){
 const [editing,setEditing]=useState(false);
 const [state,setState]=useState<Row|null>(null);
 const [max,setMax]=useState('');
 const [daily,setDaily]=useState('');
 const [selected,setSelected]=useState<string[]>([]);
 const [password,setPassword]=useState('');
 const [reason,setReason]=useState('');
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [error,setError]=useState('');
 async function refresh(){
  setBusy(true);setError('');
  try{
   const next=await api('routine-approval/'+locationId);
   setState(next);
   setMax(next.policy?String(next.policy.maxPkr):'');
   setDaily(next.policy?String(next.policy.dailyPkr):'');
   setSelected(next.policy?.categories??[]);
  }catch(e){setEditing(false);setState(null);setError(e instanceof Error?e.message:String(e));}
  finally{setBusy(false);}
 }
 useEffect(()=>{void refresh();},[locationId]);
 async function save(enabled:boolean){
  if(!state)return;
  if(!window.confirm(enabled?'Authorize automatic approvals for the selected operator and limits? This does not post expenses or move money.':'Suspend future routine petty-cash approvals? Existing approved records remain unchanged.'))return;
  setBusy(true);setError('');setMessage('');
  try{
   await api('routine-approval/'+locationId,{
    enabled,expectedVersion:state.version,maxPkr:Number(max),dailyPkr:Number(daily),
    categories:selected,ownerConfirmation:'AUTHORIZE AS OWNER',ownerPassword:password,ownerReason:reason.trim()
   });
   setPassword('');setReason('');
   setMessage(enabled?'Routine petty-cash policy authorized.':'Future routine approvals suspended.');
   await refresh();
  }catch(e){setError(e instanceof Error?e.message:String(e));}
  finally{setPassword('');setBusy(false);}
 }
 const transaction=Number(max),day=Number(daily);
 const validLimits=max.trim()!==''&&daily.trim()!==''&&
  Number.isInteger(transaction)&&transaction>=1&&transaction<=1000000&&
  Number.isInteger(day)&&day>=transaction&&day<=10000000;
 const confirmed=!!state&&!busy&&password.length>0&&reason.trim().length>=10;
 return <section style={panel}>
  <div style={{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}}>
   <strong>Routine petty-cash approval policy</strong>
  {state&&<>
   <p><strong>{state.current?'Active':state.policy?.enabled?'Reauthorization required':'Off'}</strong>
    {' · '}{state.operator?state.operator.name:'No single eligible central operator assigned'}</p>
   <button type="button" style={button} disabled={busy} onClick={()=>{setMessage('');setEditing(true)}}>Review policy</button>
  </>}
  </div>
  {(!editing||!state)&&<>  {error&&<p role="alert" style={{color:'#991b1b'}}>{error}</p>}
  {message&&<p role="status" style={{color:'#166534'}}>{message}</p>}
  </>}
  {editing&&state&&<RecordWorkspace title="Routine petty-cash approval policy" busy={busy} subtitle={state.operator?.name||'No single eligible central operator assigned'}
   onBack={()=>{setPassword('');setEditing(false)}}
   feedback={<>  {error&&<p role="alert" style={{color:'#991b1b'}}>{error}</p>}
  {message&&<p role="status" style={{color:'#166534'}}>{message}</p>}
   </>}>
  <p>Optional owner authorization for the assigned Central Operations &amp; Accounts employee.
   Only requested petty-cash expenses in the selected categories can qualify. Actual expense posting still requires payment and supporting evidence.</p>
   <div style={grid}>
    <Field name="Maximum per expense (PKR)"><input style={input} type="number" min={1} max={1000000} step={1} value={max} onChange={e=>setMax(e.target.value)} disabled={busy}/></Field>
    <Field name="Maximum total approved per Pakistan business day (PKR)"><input style={input} type="number" min={1} max={10000000} step={1} value={daily} onChange={e=>setDaily(e.target.value)} disabled={busy}/></Field>
   </div>
   <p><strong>Eligible categories</strong></p>
   <div style={grid}>{categories.map(category=>
    <label key={category}><input type="checkbox" checked={selected.includes(category)} disabled={busy}
     onChange={e=>setSelected(old=>e.target.checked?[...old,category]:old.filter(c=>c!==category))}/> {label(category)}</label>
   )}</div>
   <div style={{...grid,marginTop:14}}>
    <Field name="Owner authorization reason"><input style={input} value={reason} maxLength={500} onChange={e=>setReason(e.target.value)} disabled={busy}/></Field>
    <Field name="Owner password"><input style={input} type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} disabled={busy}/></Field>
   </div>
   <p>Insufficient petty cash, amounts above policy or budget limits, non-cash payments, and other exceptions retain the normal manual approval workflow.</p>
   <button type="button" style={button} disabled={!confirmed||!validLimits||!selected.length||!state.operator} onClick={()=>void save(true)}>Authorize routine expenses</button>{' '}
   <button type="button" style={{...button,background:'#475569'}} disabled={!confirmed||!state.policy?.enabled} onClick={()=>void save(false)}>Suspend routine approvals</button>
  </RecordWorkspace>}
  {' '}<button type="button" style={{...button,background:'#475569'}} disabled={busy} onClick={()=>void refresh()}>Refresh policy</button>
 </section>;
}

function GovernanceWorkspace({
 data,
 session,
 busy,
 unresolved,
 post,
 run,
 reload
}:{
 data:Row;
 session:Row;
 busy:boolean;
 unresolved:boolean;
 post:(path:string,payload:Row)=>Promise<any>;
 run:(work:()=>Promise<void>)=>Promise<void>;
 reload:()=>Promise<void>;
}){

 const [kind,setKind]=useState('BUDGET');

 const [expenseId,setExpenseId]=useState('');
 const [countId,setCountId]=useState('');

 const [month,setMonth]=useState(
  new Date().toISOString().slice(0,7)
 );

 const [category,setCategory]=useState('RENT');
 const [budget,setBudget]=useState('');
 const [threshold,setThreshold]=useState('');

 const [reason,setReason]=useState('');
 const [reference,setReference]=useState('');

 const [selectedId,setSelectedId]=useState('');
 const [govern,setGovern]=useState('Budgets');
 const [extraId,setExtraId]=useState('');
 function resetEvidence(){
  if((actionReason||actionReference)&&!window.confirm('Discard unsaved approval evidence?'))return false;
  setActionReason('');setActionReference('');setExtraId('');setSelectedId('');
  return true;
 }

 const [actionReason,setActionReason]=useState('');
 const [actionReference,setActionReference]=useState('');

 const [reportMonth,setReportMonth]=useState(
  new Date().toISOString().slice(0,7)
 );

 const proposals:Row[]=data.governance??[];
 const reversals:Row[]=data.reversals??[];
 const additional:Row[]=data.secondApprovals??[];

 const reversedIds=new Set(
  reversals.map(x=>x.expenseId)
 );

 const reviewedIds=new Set(
  proposals.filter(
   x=>x.kind==='VARIANCE_REVIEW'&&x.status==='POSTED'
  ).map(x=>x.countId)
 );

 const approvedIds=new Set(
  additional.map(x=>x.expenseId)
 );

 const selected=proposals.find(
  x=>x.id===selectedId
 );

 const disabled=
  busy||unresolved||!session.enabled;

 const postedExpenses=(data.requests??[]).filter(
  (x:Row)=>
   x.kind==='EXPENSE'&&
   x.status==='POSTED'&&
   !reversedIds.has(x.id)
 );

 const eligibleCounts=(data.counts??[]).filter(
  (x:Row)=>!reviewedIds.has(x.id)
 );

 const monthly=(data.monthly??[]).filter(
  (x:Row)=>
   String(x.monthStart).slice(0,7)===reportMonth
 );

 const budgets=(data.budgets??[]).filter(
  (x:Row)=>
   String(x.monthStart).slice(0,7)===reportMonth
 );

 async function submitProposal(){

  const payload:Row={
   locationId:data.location.id,
   kind,
   reason,
   documentReference:reference
  };

  if(kind==='BUDGET'){

   if(!(session.canPrepareBudget??session.canApprove)){
    throw new Error('Budget preparation authorization required');
   }

   payload.month=month;
   payload.category=category;
   payload.amount=budget;
   payload.approvalThreshold=threshold;

  }else if(kind==='EXPENSE_REVERSAL'){

   payload.expenseId=expenseId;

  }else{

   payload.countId=countId;

  }

  await post('governance',payload);

  setReason('');
  setReference('');
  setExpenseId('');
  setCountId('');

  await reload();

 }

 async function action(stage:string,decision:string){

  if(!selected){
   throw new Error('Select a governance proposal');
  }

  if(!window.confirm(
   decision==='POSTED'&&
   selected.kind==='EXPENSE_REVERSAL'

    ?'Confirm the full original expense amount has actually been recovered through the original payment channel. The reversal is permanent.'

    :'Confirm permanent governance action?'
  ))return;

  await post(
   'governance/'+selected.id+'/action',
   {
    stage,
    decision,
    reason:actionReason,
    documentReference:actionReference
   }
  );

  setActionReason('');
  setActionReference('');

  await reload();

 }

 async function approveAdditional(id:string){

  if(
   actionReason.trim().length<5||
   actionReference.trim().length<3
  ){
   throw new Error(
    'Enter the additional approval reason and reference'
   );
  }

  if(!window.confirm(
   'Record independent additional expense approval?'
  ))return;

  await post(
   'requests/'+id+'/second-approval',
   {
    reason:actionReason,
    documentReference:actionReference
   }
  );

  setActionReason('');
  setActionReference('');

  await reload();

 }

 function exportMonthly(){

  const escape=(value:unknown)=>
   '"'+String(value??'').replace(/"/g,'""')+'"';

  const records=[
   [
    'Location',
    'Month',
    'Category',
    'Gross expense',
    'Reversals',
    'Net expense'
   ],
   ...monthly.map((x:Row)=>[
    data.location.code,
    String(x.monthStart).slice(0,7),
    x.category,
    x.grossExpense,
    x.reversalAmount,
    x.netExpense
   ])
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
   'expense-report-'+reportMonth+'.csv';

  link.click();

  URL.revokeObjectURL(url);

 }

 return <>
  <FinanceSections label="Expense governance" value={govern} disabled={busy}
   options={['Budgets','New proposal','Proposals','Additional approvals','Reversals']}
   onChange={name=>{if(name!==govern&&resetEvidence())setGovern(name)}}/>
  {govern==='Budgets'&&<>
  <section data-wf-u2-panel="true" style={panel}>

   <h2>Expense governance and financial controls</h2>

   <div style={grid}>

    <div>
     <strong>Gross posted expenses</strong>
     <h2>{format(data.summary.grossExpenses)}</h2>
    </div>

    <div>
     <strong>Posted expense reversals</strong>
     <h2>{format(data.summary.expenseReversals)}</h2>
    </div>

    <div>
     <strong>Net recognized expenses</strong>
     <h2>{format(data.summary.totalExpenses)}</h2>
    </div>

   </div>

   <p style={{color:'#64748b'}}>
    Reversals are recognized in their own posting period.
    Original expense and approval history remains immutable.
   </p>

  </section>

  <section data-wf-u2-panel="true" style={panel}>

   <h2>Monthly expense reporting and budgets</h2>

   <div style={grid}>

    <Field name="Reporting month">

     <input
      style={input}
      type="month"
      value={reportMonth}
      onChange={e=>setReportMonth(e.target.value)}
     />

    </Field>

    <div style={{alignSelf:'end'}}>

     <button
      style={button}
      onClick={exportMonthly}
      disabled={!monthly.length}
     >
      Export monthly expense CSV
     </button>

    </div>

   </div>

   <h3>Monthly expense activity</h3>

   <Table
    rows={monthly}
    columns={[
     {key:'category',name:'Category'},
     {key:'grossExpense',name:'Gross expense',money:true},
     {key:'reversalAmount',name:'Reversals',money:true},
     {key:'netExpense',name:'Net expense',money:true}
    ]}
   />

   <h3>Activated category budgets</h3>

   <Table
    rows={budgets}
    columns={[
     {key:'category',name:'Category'},
     {key:'budgetAmount',name:'Budget',money:true},
     {key:'approvalThreshold',name:'Additional approval above',money:true},
     {key:'netExpense',name:'Net used',money:true},
     {key:'remainingBudget',name:'Remaining',money:true}
    ]}
   />

   <p style={{color:'#64748b'}}>
    A configured budget is enforced during financial posting.
    Categories without an activated budget continue under
    existing approval controls.
   </p>

  </section>
  </>}
  {govern==='New proposal'&&<>
  <section data-wf-u2-panel="true" style={panel}>

   <h2>Create governance proposal</h2>

   <div style={grid}>

    <Field name="Proposal type">

     <select
      style={input}
      value={kind}
      onChange={e=>setKind(e.target.value)}
     >

      <option value="BUDGET">
       Monthly expense budget
      </option>

      <option value="EXPENSE_REVERSAL">
       Reverse fully recovered expense
      </option>

      <option value="VARIANCE_REVIEW">
       Independent cash variance review
      </option>

     </select>

    </Field>

    {kind==='BUDGET'&&<>

     <Field name="Budget month">

      <input
       style={input}
       type="month"
       value={month}
       onChange={e=>setMonth(e.target.value)}
      />

     </Field>

     <Field name="Category">

      <select
       style={input}
       value={category}
       onChange={e=>setCategory(e.target.value)}
      >

       {(session.categories??[]).map(
        (item:string)=>

         <option key={item} value={item}>
          {label(item)}
         </option>

       )}

      </select>

     </Field>

     <Field name="Monthly budget (PKR)">

      <input
       style={input}
       inputMode="decimal"
       value={budget}
       onChange={e=>setBudget(e.target.value)}
      />

     </Field>

     <Field name="Additional approval threshold (PKR)">

      <input
       style={input}
       inputMode="decimal"
       value={threshold}
       onChange={e=>setThreshold(e.target.value)}
      />

     </Field>

    </>}

    {kind==='EXPENSE_REVERSAL'&&

     <Field name="Original posted expense">

      <select
       style={input}
       value={expenseId}
       onChange={e=>setExpenseId(e.target.value)}
      >

       <option value="">Select posted expense</option>

       {postedExpenses.map((x:Row)=>

        <option key={x.id} value={x.id}>

         {x.requestNumber}
         {' - '}
         {label(x.category)}
         {' - '}
         {format(x.amount)}

        </option>

       )}

      </select>

     </Field>

    }

    {kind==='VARIANCE_REVIEW'&&

     <Field name="Original physical cash count">

      <select
       style={input}
       value={countId}
       onChange={e=>setCountId(e.target.value)}
      >

       <option value="">Select cash count</option>

       {eligibleCounts.map((x:Row)=>

        <option key={x.id} value={x.id}>

         {new Date(x.createdAt).toLocaleString()}
         {' - Variance: '}
         {format(x.variance)}

        </option>

       )}

      </select>

     </Field>

    }

    <Field name="Supporting document reference">

     <input
      style={input}
      value={reference}
      maxLength={200}
      onChange={e=>setReference(e.target.value)}
     />

    </Field>

   </div>

   <div style={{marginTop:12}}>

    <Field name="Business reason / investigation findings">

     <textarea
      style={input}
      rows={4}
      value={reason}
      maxLength={1000}
      onChange={e=>setReason(e.target.value)}
     />

    </Field>

   </div>

   <p style={{color:'#64748b'}}>
    {
     kind==='EXPENSE_REVERSAL'

      ?'Full recovery only. Petty cash reversals require actual cash recovered into the same petty cash pool.'

      :kind==='VARIANCE_REVIEW'

       ?'Review records the investigation and disposition. It does not automatically resolve a monetary shortage or change cash balances.'

       :'Once activated, a category budget is immutable for the specified month.'
    }
   </p>

   <button
    style={button}
    disabled={
     disabled||
     !session.canRequest||
     reason.trim().length<5||
     reference.trim().length<3||
     (
      kind==='BUDGET'&&
      (
       !(session.canPrepareBudget??session.canApprove)||
       !month||
       budget===''||
       threshold===''
      )
     )||
     (
      kind==='EXPENSE_REVERSAL'&&!expenseId
     )||
     (
      kind==='VARIANCE_REVIEW'&&!countId
     )
    }
    onClick={()=>run(submitProposal)}
   >
    Submit governance proposal
   </button>

  </section>
  </>}
  {govern==='Proposals'&&<>
   <div hidden={!!selected}>
  <section data-wf-u2-panel="true" style={panel}>

   <h2>Governance proposal register</h2>

   <Table
    rows={proposals}
    onSelect={x=>{if(!busy&&resetEvidence())setSelectedId(x.id)}}
    columns={[
     {key:'kind',name:'Type'},
     {key:'category',name:'Category'},
     {key:'amount',name:'Budget amount',money:true},
     {key:'status',name:'Status'},
     {key:'documentReference',name:'Evidence'},
     {key:'createdAt',name:'Created',date:true}
    ]}
   />

  </section>
   </div>
   {selected&&<>
    <button type="button" disabled={busy} onClick={()=>resetEvidence()}>Back to proposals</button>
  <section data-wf-u2-panel="true" style={panel}>

   <h2>Independent approval and posting</h2>

    <p>{label(selected.kind)} · {label(selected.category)} · {format(selected.amount)} · {selected.documentReference}</p>
   <div style={grid}>

    <Field name="Action reason">

     <textarea
      style={input}
      maxLength={1000}
      value={actionReason}
      onChange={e=>setActionReason(e.target.value)}
     />

    </Field>

    <Field name="Approval / recovery / review evidence">

     <input
      style={input}
      maxLength={200}
      value={actionReference}
      onChange={e=>setActionReference(e.target.value)}
     />

    </Field>

   </div>

   {selected&&<div style={{marginTop:16}}>



    <p>{selected.reason}</p>

    <p>Status: {selected.status}</p>

    {selected.status==='PENDING'&&
     session.canApprove&&
     selected.requestedById!==session.actorId&&<>

     <button
      style={button}
      disabled={
       disabled||
       actionReason.trim().length<5||
       actionReference.trim().length<3
      }
      onClick={()=>run(
       ()=>action('DECISION','APPROVED')
      )}
     >
      Approve proposal
     </button>

     {' '}

     <button
      style={{...button,background:'#991b1b'}}
      disabled={
       disabled||
       actionReason.trim().length<5||
       actionReference.trim().length<3
      }
      onClick={()=>run(
       ()=>action('DECISION','REJECTED')
      )}
     >
      Reject proposal
     </button>

    </>}

    {selected.status==='APPROVED'&&
     session.canPost&&
     selected.approvedById!==session.actorId&&

     <button
      style={button}
      disabled={
       disabled||
       actionReason.trim().length<5||
       actionReference.trim().length<3
      }
      onClick={()=>run(
       ()=>action('POST','POSTED')
      )}
     >
      Post governance action
     </button>

    }

    {selected.status==='POSTED'&&

     <p>
      Posted evidence: {selected.postingReference}
     </p>

    }

   </div>}
   </section></>}
  </>}
  {govern==='Additional approvals'&&<section style={panel}>
   <h3>Additional expense approvals</h3>

   <p style={{color:'#64748b'}}>
    For a budget-controlled expense above its threshold,
    a second approver must be independent of both the
    requester and the original approver.
   </p>

   {(data.requests??[]).filter(

    (x:Row)=>

     x.kind==='EXPENSE'&&

     x.status==='APPROVED'&&

     !approvedIds.has(x.id)&&

     x.requestedById!==session.actorId&&

     x.decidedById!==session.actorId

   ).map((x:Row)=>

    <div key={x.id} style={{
     borderBottom:'1px solid #e2e8f0',
     padding:12
    }}>

     <strong>{x.requestNumber}</strong>

     <p>
      {label(x.category)}
      {' - '}
      {format(x.amount)}
     </p>

     {session.canApprove&&extraId!==x.id&&<button type="button" disabled={disabled} style={button}
      onClick={()=>{if(resetEvidence())setExtraId(x.id)}}>Review</button>}
     {session.canApprove&&extraId===x.id&&<>
   <div style={grid}>

    <Field name="Action reason">

     <textarea
      style={input}
      maxLength={1000}
      value={actionReason}
      onChange={e=>setActionReason(e.target.value)}
     />

    </Field>

    <Field name="Approval / recovery / review evidence">

     <input
      style={input}
      maxLength={200}
      value={actionReference}
      onChange={e=>setActionReference(e.target.value)}
     />

    </Field>

   </div>
      <button
       style={button}
       disabled={
        disabled||
        actionReason.trim().length<5||
        actionReference.trim().length<3
       }
       onClick={()=>run(
        ()=>approveAdditional(x.id)
       )}
      >
       Record additional approval
      </button>
      <button type="button" disabled={busy} onClick={()=>resetEvidence()}>Cancel</button>
     </>}

    </div>

   )}

   <h3>Recorded additional approvals</h3>

   <Table
    rows={additional}
    columns={[
     {key:'expenseId',name:'Expense ID'},
     {key:'documentReference',name:'Evidence'},
     {key:'reason',name:'Reason'},
     {key:'createdAt',name:'Approval date',date:true}
    ]}
   />

  </section>
}  {govern==='Reversals'&&<>
  <section data-wf-u2-panel="true" style={panel}>

   <h2>Posted expense reversals</h2>

   <Table
    rows={reversals}
    columns={[
     {key:'requestNumber',name:'Original expense'},
     {key:'category',name:'Category'},
     {key:'method',name:'Recovery channel'},
     {key:'amount',name:'Recovered amount',money:true},
     {key:'postingReference',name:'Recovery evidence'},
     {key:'postedAt',name:'Posting date',date:true}
    ]}
   />

  </section>
  </>}

 </>;

}

const tasks:Record<string,string>={EXPENSE:'Add expense',PETTY_CASH_FUNDING:'Add petty cash',PETTY_CASH_RETURN:'Return petty cash'};
export default function ExpenseWorkspace({simple=false,onChange}:{simple?:boolean;onChange?:()=>void}){
 const Root=simple?'section':'main';
 const [query,search]=useState('');
 const [status,filter]=useState('');
 const [refreshing,refresh]=useState(false);

 const [session,setSession]=useState<Row|null>(null);
 const [workspace,setWorkspace]=useState<Row|null>(null);

 const [locationId,setLocationId]=useState('');
 const [busy,setBusy]=useState(false);

 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');

 const [tab,setTab]=useState(simple?'Requests':'Overview');
 const [cashView,setCashView]=useState('Count cash');

 const [form,setForm]=useState(initialForm);

 const [selectedId,setSelectedId]=useState('');

 const [decision,setDecision]=useState('APPROVED');
 const [decisionReason,setDecisionReason]=useState('');

 const [paymentReference,setPaymentReference]=useState('');
 const [evidenceReference,setEvidenceReference]=useState('');

 const [actualBalance,setActualBalance]=useState('');
 const [countReason,setCountReason]=useState('');
 const [countReference,setCountReference]=useState('');

 const [unresolved,setUnresolved]=useState(false);

 const enabled=session?.enabled===true;

 const loaded=
  workspace?.location?.id===locationId
   ?workspace
   :null;

 const summary=loaded?.summary??{};

 const selected=(loaded?.requests??[]).find(
  (row:Row)=>row.id===selectedId
 );

 function updateForm(key:string,value:string){
  setForm(previous=>({...previous,[key]:value}));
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

 function storageKey(actorId:string){
  return 'royal-step-expenses-pending:'+actorId;
 }

 async function load(id:string){

  if(!id){
   throw new Error('Select a financial location');
  }

  const result=await api('locations/'+id);

  setWorkspace(result);

 }

 useEffect(()=>{

  let active=true;

  api('session').then(async result=>{

   if(!active)return;

   setSession(result);

   setUnresolved(
    Boolean(localStorage.getItem(storageKey(result.actorId)))
   );

   const first=simple&&result.locations.length!==1?'':result.locations?.[0]?.id??'';

   setLocationId(first);

   if(first&&!simple){

    const data=await api('locations/'+first);

    if(active)setWorkspace(data);

   }

  }).catch(error=>{

   if(active)setError(error.message);

  });

  return()=>{active=false};

 },[]);

 useEffect(()=>{
  if(!simple||!locationId)return;
  let active=true;
  refresh(true);
  api('locations/'+locationId).then(result=>{if(active)setWorkspace(result)})
   .catch(e=>{if(active)setError(e.message)}).finally(()=>{if(active)refresh(false)});
  return ()=>{active=false};
 },[simple,locationId]);
 async function durablePost(path:string,payload:Row){

  if(!session||!enabled){
   throw new Error('Expense execution unavailable');
  }

  const key=storageKey(session.actorId);

  const existing=localStorage.getItem(key);

  let request:Row;

  if(existing){

   request=JSON.parse(existing);

   if(
    request.path!==path||
    JSON.stringify(request.payload)!==JSON.stringify(payload)
   ){
    throw new Error(
     'Resolve the previously submitted financial operation before creating another.'
    );
   }

  }else{

   request={
    path,
    payload,
    requestId:crypto.randomUUID()
   };

   localStorage.setItem(key,JSON.stringify(request));

  }

  setUnresolved(true);

  try{

   const result=await api(request.path,{
    ...request.payload,
    requestId:request.requestId
   });

   localStorage.removeItem(key);
   setUnresolved(false);

   if(onChange)queueMicrotask(onChange);
   return result;

  }catch(error){

   // Keep ambiguous and rejected requests available for
   // explicit retry or reconciliation. Never silently
   // generate a replacement operation identifier.

   throw error;

  }

 }

 async function retryPending(){

  if(!session)return;

  const raw=localStorage.getItem(storageKey(session.actorId));

  if(!raw){

   setUnresolved(false);
   return;

  }

  const request=JSON.parse(raw);

  await durablePost(request.path,request.payload);

  setNotice('Previous operation resolved successfully.');

  if(locationId)await load(locationId);

 }


 async function resolvePending(){

  if(!session)return;

  const key=storageKey(session.actorId);

  const raw=localStorage.getItem(key);

  if(!raw){
   setUnresolved(false);
   return;
  }

  const pending=JSON.parse(raw);

  if(!window.confirm(
   'Check the server for the original operation. If it was committed, preserve it. Otherwise permanently cancel its request identifier so it cannot be posted later.'
  ))return;

  const result=await api(
   'operations/'+pending.requestId+'/resolve',
   {}
  );

  if(!['COMMITTED','CANCELLED'].includes(result.state)){
   throw new Error(
    'Server did not conclusively resolve this operation'
   );
  }

  localStorage.removeItem(key);

  setUnresolved(false);

  if(locationId){
   await load(locationId);
  }

  setNotice(

   result.state==='COMMITTED'

    ?'Original operation was already committed. No duplicate transaction was created.'

    :'Uncommitted operation permanently cancelled. New submissions are available.'

  );

 }

 async function createRequest(){

  if(!loaded||!session?.canRequest){
   throw new Error('Expense request unavailable');
  }

  if(simple){
   if(!/^\d{1,10}(\.\d{1,2})?$/.test(form.amount)||Number(form.amount)<=0||
      form.beneficiary.trim().length<3||form.documentReference.trim().length<3||form.description.trim().length<5)
    throw Error('Enter a positive PKR amount with up to two decimals, a name and reference of 3+ characters each and a purpose of 5+ characters.');
   if(!window.confirm(tasks[form.kind]+' · '+loaded.location.code+' · '+form.beneficiary+' · PKR '+form.amount+' · '+label(form.method)+'? Submit for review?'))return;
  }
  const result=await durablePost('requests',{
   locationId,
   ...form
  });

  setForm(initialForm);

  await load(locationId);

  search('');filter('');setSelectedId('');setTab('Requests');
  setNotice(result.delegatedApproval
   ?'Routine petty-cash request approved under the owner policy. Record payment evidence before posting.'
   :'Financial request recorded. See the register for approval status.');

 }

 async function decideRequest(){

  if(!selected||!session?.canApprove){
   throw new Error('Expense approval unavailable');
  }

  if(!window.confirm(
   'Record this permanent expense decision?'
  ))return;

  await durablePost(
   'requests/'+selected.id+'/decision',
   {
    decision,
    reason:decisionReason
   }
  );

  setDecisionReason('');

  await load(locationId);

  setSelectedId('');setNotice('Expense decision recorded.');

 }

 async function postRequest(){

  if(!selected||!session?.canPost){
   throw new Error('Expense posting unavailable');
  }

  if(!window.confirm(
   'Confirm that the payment or cash movement has already occurred and supporting evidence is available. Posting is permanent.'
  ))return;

  await durablePost(
   'requests/'+selected.id+'/post',
   {
    paymentReference,
    evidenceReference
   }
  );

  setPaymentReference('');
  setEvidenceReference('');

  await load(locationId);

  setSelectedId('');setNotice('Financial posting recorded successfully.');

 }

 async function countCash(){

  if(!loaded||!session?.canCount){
   throw new Error('Cash count unavailable');
  }

  if(simple&&(!/^\d{1,10}(\.\d{1,2})?$/.test(actualBalance)||countReason.trim().length<5||countReference.trim().length<3))
   throw Error('Enter zero or a positive count with up to two decimals, a reference of 3+ characters and a note of 5+ characters.');
  if(!window.confirm(
   'Confirm the actual physical petty cash counted? This does not adjust the ledger balance.'
  ))return;

  const count=await durablePost('cash-counts',{
   locationId,
   actualBalance,
   reason:countReason,
   documentReference:countReference
  });

  setActualBalance('');
  setCountReason('');
  setCountReference('');

  await load(locationId);

  setNotice('Count saved. Variance PKR '+format(count.variance)+'. No cash adjustment was posted.');

 }

 return <Root data-wf-u2-page={simple?undefined:'admin/expenses'} style={simple?{minWidth:0}:{
  background:'#f8fafc',
  color:'#0f172a',
  minHeight:'100vh',
  padding:24,
  fontFamily:'Arial,sans-serif'
 }}>

  <div data-wf-u2-container="true" style={{maxWidth:1500,margin:'0 auto'}}>

   <section data-wf-u2-panel="true" data-wf-u2-heading="true" style={panel}>

    {simple?<><h3>Expenses & petty cash</h3><p>Choose the shop or warehouse first. <a href="/admin/expenses">Full expense controls ↗</a></p></>:<>
    <a href="/admin" style={{color:'#0f766e'}}>
     Return to administration
    </a>

    {' | '}

    {session?.canApprove&&

     <a
      href="/admin/accounting-integration"
      style={{color:'#0f766e'}}
     >
      Enterprise accounting integration
     </a>

    }

    <h1 data-wf-u2-title="true">Expenses and Petty Cash</h1>

    <p style={{color:'#64748b'}}>
     Controlled operating expenses, cash funding,
     independent approval and location reconciliation.
    </p>

    </>}
    {session&&!enabled&&<p style={{color:'#92400e'}}>
     Financial execution is currently disabled.
     Read access remains subject to permissions.
    </p>}

    <div style={grid}>

     <Field name="Financial location">

      <select
       style={input}
       disabled={busy}
       value={locationId}
       onChange={event=>{

        setError('');setNotice('');search('');filter('');
        setLocationId(event.target.value);refresh(false);
        setWorkspace(null);setCashView('Count cash');
        setSelectedId('');
        setDecisionReason('');
        setPaymentReference('');
        setEvidenceReference('');
        setForm(initialForm);
        setActualBalance('');
        setCountReason('');
        setCountReference('');

       }}
      >

       <option value="">Select location</option>

       {(session?.locations??[]).map((location:Row)=>

        <option key={location.id} value={location.id}>
         {location.code} - {location.name}
        </option>

       )}

      </select>

     </Field>

     <div style={{alignSelf:'end'}}>

      <button
       style={button}
       disabled={busy||refreshing||!locationId}
       onClick={()=>run(()=>load(locationId))}
      >
       {refreshing?'Loading…':'Load / refresh location'}
      </button>

     </div>

    </div>

   </section>

   {error&&<section style={{
    ...panel,
    color:'#991b1b',
    background:'#fef2f2'
   }}>
    {error}
   </section>}

   {notice&&<section style={{
    ...panel,
    color:'#166534',
    background:'#f0fdf4'
   }}>
    {notice}
   </section>}

   {unresolved&&<section style={{
    ...panel,
    background:'#fffbeb'
   }}>

    <h3>Unresolved financial operation</h3>

    <p>
     A previous operation has retained its request identifier.
     Retry it without creating a duplicate financial transaction.
     You can also ask the server to resolve the operation.
     Committed financial history will be preserved.
     An uncommitted request identifier will be permanently cancelled.
    </p>

    <button
     style={button}
     disabled={busy||!enabled}
     onClick={()=>run(retryPending)}
    >
     Retry previous operation
    </button>

    {' '}

    <button
     style={{...button,background:'#475569'}}
     disabled={busy}
     onClick={()=>run(resolvePending)}
    >
     Resolve or cancel previous operation
    </button>

   </section>}

   {loaded&&<>

  {tab==='Overview'&&<>
    <section style={grid}>

     {[
      ['Petty cash balance',summary.pettyCashBalance],
      ['Net posted expenses',summary.totalExpenses],
      ['Recovered expenses',summary.expenseReversals],
      ['Posted cash variance adjustments',
       loaded.cashAdjustmentSummary?.netAdjustment],
      ['Total cash funding',summary.totalFunding],
      ['Petty cash expenses',summary.pettyCashExpenses],
      ['Unused cash returned',summary.totalCashReturned]

     ].map(([name,value])=>

      <div data-wf-u2-panel="true" key={String(name)} style={panel}>

       <div style={{color:'#64748b',fontSize:13}}>
        {name}
       </div>

       <h2 style={{marginBottom:0}}>
        {format(value)}
       </h2>

      </div>

     )}

    </section>
  </>}

    <section data-wf-u2-panel="true" style={panel}>

     <div style={{
      display:'flex',
      flexWrap:'wrap',
      gap:8
     }}>

      {simple?<div style={{display:'grid',gap:14,width:'100%'}}>
       <div style={grid}>
        <span>Petty cash · PKR <b>{format(summary.pettyCashBalance)}</b></span>
        <span>Pending <b>{summary.pendingRequests??0}</b></span>
        <span>Approved to post <b>{summary.approvedUnpostedRequests??0}</b></span>
       </div>
       <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        {Object.entries(tasks).map(([kind,name])=><button type="button" key={kind} disabled={busy}
         aria-pressed={tab==='New request'&&form.kind===kind} onClick={()=>{
          if(kind!==form.kind&&tab==='New request'&&(form.amount||form.description||form.documentReference||form.beneficiary)&&!window.confirm('Discard the current entry and change task?'))return;
          if(kind!==form.kind)setForm({...initialForm,kind,method:kind==='EXPENSE'?'PETTY_CASH':'BANK_TRANSFER'});
          setTab('New request');setError('');setNotice('');
         }}>{name}</button>)}
        {['Requests','Cash reconciliation','Overview'].map((name,i)=><button type="button" key={name} disabled={busy}
         aria-pressed={tab===name} onClick={()=>{setTab(name);setSelectedId('');setNotice('');setError('')}}>
         {['Requests & approvals','Count cash','Totals'][i]}</button>)}
       </div>
      </div>:[
       'Overview',
       'New request',
       'Requests',
       'Cash reconciliation',
       'Governance'
      ].map(name=>

       <button data-wf-u2-tab="true" data-wf-u2-active={tab===name} aria-pressed={tab===name}
        key={name}
        style={{
         ...button,
         background:tab===name?'#0f766e':'#475569'
        }}
        onClick={()=>setTab(name)}
       >
        {name}
       </button>

      )}

     </div>

    </section>

    {tab==='Overview'&&<section data-wf-u2-panel="true" style={panel}>

     <h2>Financial overview</h2>

     <p>
      Pending requests: {summary.pendingRequests??0}
      {' | '}
      Approved but not posted:
      {' '}{summary.approvedUnpostedRequests??0}
     </p>

     <p style={{color:'#64748b'}}>
      These are cumulative posted amounts for the selected
      location, not period-specific general ledger balances.
     </p>

     <h3>Net posted expenses by category</h3>

     <Table
      rows={loaded.categories??[]}
      columns={[
       {key:'category',name:'Category'},
       {key:'amount',name:'Posted expense',money:true}
      ]}
     />

    </section>}

    {tab==='New request'&&<section data-wf-u2-panel="true" style={panel}>

     <h2>{simple?tasks[form.kind]:'New financial request'}</h2>

     <div style={grid}>

      {!simple&&<Field name="Transaction type">

       <select
        style={input}
        value={form.kind}
        onChange={event=>{

         const kind=event.target.value;

         setForm(previous=>({
          ...previous,
          kind,
          method:
           kind==='EXPENSE'
            ?'PETTY_CASH'
            :'BANK_TRANSFER'
         }));

        }}
       >

        <option value="EXPENSE">Operating expense</option>

        <option value="PETTY_CASH_FUNDING">
         Petty cash funding
        </option>

        <option value="PETTY_CASH_RETURN">
         Return unused petty cash
        </option>

       </select>

      </Field>}

      {form.kind==='EXPENSE'&&

       <Field name="Expense category">

        <select
         style={input}
         value={form.category}
         onChange={event=>
          updateForm('category',event.target.value)
         }
        >

         {(session?.categories??[]).map((category:string)=>

          <option key={category} value={category}>
           {label(category)}
          </option>

         )}

        </select>

       </Field>

      }

      <Field name="Payment / movement method">

       <select
        style={input}
        value={form.method}
        onChange={event=>
         updateForm('method',event.target.value)
        }
       >

        {(form.kind==='EXPENSE'
         ?['PETTY_CASH','BANK_TRANSFER','CARD']
         :['BANK_TRANSFER','EXTERNAL_CASH']
        ).map(method=>

         <option key={method} value={method}>
          {label(method)}
         </option>

        )}

       </select>

      </Field>

      <Field name="Amount (PKR)">

       <input
        style={input}
        inputMode="decimal"
        value={form.amount}
        onChange={event=>
         updateForm('amount',event.target.value)
        }
       />

      </Field>

      <Field name={form.kind==='EXPENSE'?'Paid to':form.kind==='PETTY_CASH_FUNDING'?'Cash received from':'Cash returned to'}>

       <input
        style={input}
        maxLength={200}
        value={form.beneficiary}
        onChange={event=>
         updateForm('beneficiary',event.target.value)
        }
       />

      </Field>

      <Field name="Supporting document reference">

       <input
        style={input}
        maxLength={200}
        value={form.documentReference}
        onChange={event=>
         updateForm('documentReference',event.target.value)
        }
       />

      </Field>

     </div>

     <div style={{marginTop:14}}>

      <Field name="Description and business purpose">

       <textarea
        style={input}
        rows={4}
        maxLength={1000}
        value={form.description}
        onChange={event=>
         updateForm('description',event.target.value)
        }
       />

      </Field>

     </div>

     <p style={{color:'#64748b'}}>
      Creating a request does not record a payment,
      recognize an expense or change petty cash.
      Funding and cash returns must not originate from
      an unrecorded POS drawer withdrawal.
     </p>

     <button
      style={button}
      disabled={
       busy||
       unresolved||
       !enabled||
       !session?.canRequest
      }
      onClick={()=>run(createRequest)}
     >
      {simple?'Submit for review':'Submit financial request'}
     </button>

    </section>}

    {tab==='Requests'&&<>

     <section data-wf-u2-panel="true" style={panel}>

      <h2>Expense and cash movement register</h2>

      <p style={{color:'#64748b'}}>
       Latest 250 requests for this location.
      </p>
      {simple&&<div style={grid}>
       <input style={input} aria-label="Search requests" placeholder="Name, reference or category" value={query} onChange={e=>{search(e.target.value);setSelectedId('')}}/>
       <select style={input} aria-label="Request status" value={status} onChange={e=>{filter(e.target.value);setSelectedId('')}}>
        <option value="">All statuses</option>
        {Array.from(new Set<string>((loaded.requests??[]).map((r:Row)=>r.status))).map(x=><option key={x} value={x}>{label(x)}</option>)}
       </select>
      </div>}

      <Table
       rows={simple?(loaded.requests??[]).filter((r:Row)=>(!status||r.status===status)&&
        [r.requestNumber,r.documentReference,r.beneficiary,r.category,r.description,r.method,r.kind].join(' ').toLowerCase().includes(query.toLowerCase().trim())):loaded.requests??[]}
       onSelect={row=>{

        setSelectedId(row.id);setDecision('APPROVED');setError('');setNotice('');
        setDecisionReason('');
        setPaymentReference('');
        setEvidenceReference('');

       }}
       columns={simple?[
        {key:'createdAt',name:'Date',date:true},{key:'beneficiary',name:'Party'},
        {key:'category',name:'Purpose'},{key:'amount',name:'PKR',money:true},{key:'status',name:'Status'}
       ]:[
        {key:'requestNumber',name:'Request'},
        {key:'kind',name:'Type'},
        {key:'category',name:'Category'},
        {key:'beneficiary',name:'Beneficiary'},
        {key:'method',name:'Method'},
        {key:'amount',name:'Amount',money:true},
        {key:'status',name:'Status'},
        {key:'recognizedExpense',name:'Expense',money:true},
        {key:'pettyCashMovement',name:'Cash movement',money:true},
        {key:'createdAt',name:'Created',date:true}
       ]}
      />

     </section>

     {selected&&<RecordWorkspace title={'Financial request '+selected.requestNumber}
      subtitle={label(selected.kind)+' · '+(selected.beneficiary||label(selected.category))}
      busy={busy} onBack={()=>{
       if(!unresolved&&(decisionReason||paymentReference||evidenceReference)&&!window.confirm('Discard unsaved request details?'))return;
       setSelectedId('');
      }} feedback={<>
       {error&&<p role="alert">{error}</p>}
       {notice&&<p role="status">{notice}</p>}
       {unresolved&&<p role="alert">Go back to retry or resolve the pending operation.</p>}
      </>}>

      <div style={grid}>

       <div>
        <strong>Amount</strong>
        <p>{format(selected.amount)}</p>
       </div>

       <div>
        <strong>Status</strong>
        <p>{label(selected.status)}</p>
       </div>

       <div>
        <strong>Beneficiary</strong>
        <p>{selected.beneficiary}</p>
       </div>

       <div>
        <strong>Supporting document</strong>
        <p>{selected.documentReference}</p>
       </div>

      </div>

      <p>{selected.description}</p>

      {selected.decisionReason&&

       <p>
        Decision reason: {selected.decisionReason}
       </p>

      }

      {selected.status==='PENDING'&&
       session?.canApprove&&
       selected.requestedById!==session.actorId&&<>

       <h3>Independent approval</h3>

       <div style={grid}>

        <Field name="Decision">

         <select
          style={input}
          value={decision}
          onChange={event=>setDecision(event.target.value)}
         >
          <option value="APPROVED">Approve</option>
          <option value="REJECTED">Reject</option>
         </select>

        </Field>

        <Field name="Decision reason">

         <input
          style={input}
          value={decisionReason}
          maxLength={500}
          onChange={event=>
           setDecisionReason(event.target.value)
          }
         />

        </Field>

       </div>

       <button
        style={{...button,marginTop:14}}
        disabled={
         busy||
         unresolved||
         !enabled||
         decisionReason.trim().length<5
        }
        onClick={()=>run(decideRequest)}
       >
        Record decision
       </button>

      </>}

      {selected.status==='APPROVED'&&
       session?.canPost&&
       selected.decidedById!==session.actorId&&<>

       <h3>Post completed payment or cash movement</h3>

       <div style={grid}>

        <Field name="Unique payment / cash voucher reference">

         <input
          style={input}
          value={paymentReference}
          maxLength={200}
          onChange={event=>
           setPaymentReference(event.target.value)
          }
         />

        </Field>

        <Field name="Payment evidence reference">

         <input
          style={input}
          value={evidenceReference}
          maxLength={200}
          onChange={event=>
           setEvidenceReference(event.target.value)
          }
         />

        </Field>

       </div>

       <button
        style={{...button,marginTop:14}}
        disabled={
         busy||
         unresolved||
         !enabled||
         paymentReference.trim().length<3||
         evidenceReference.trim().length<3
        }
        onClick={()=>run(postRequest)}
       >
        Post financial transaction
       </button>

      </>}

      {selected.status==='POSTED'&&<>

       <h3>Immutable posting evidence</h3>

       <p>Posting: {selected.postingNumber}</p>

       <p>Payment reference: {selected.paymentReference}</p>

       <p>Evidence: {selected.evidenceReference}</p>

       <p>
        Posted expense:
        {' '}{format(selected.recognizedExpense)}
       </p>

       <p>
        Petty cash movement:
        {' '}{format(selected.pettyCashMovement)}
       </p>

      </>}

     </RecordWorkspace>}

    </>}

    {tab==='Governance'&&session?.canConsolidate&&
     session.locations?.some((location:Row)=>location.id===locationId&&location.type==='WAREHOUSE')&&
     <RoutinePettyCashPolicy key={locationId} locationId={locationId} categories={session.categories??[]}/>
    }

    {tab==='Governance'&&session&&

     <GovernanceWorkspace
      key={locationId}
      data={loaded}
      session={session}
      busy={busy}
      unresolved={unresolved}
      post={durablePost}
      run={run}
      reload={()=>load(locationId)}
     />

    }

    {tab==='Cash reconciliation'&&<>

     <FinanceSections label="Petty cash" options={['Count cash','Adjustments','Count history']}
      value={cashView} onChange={setCashView} disabled={busy}/>
  {cashView==='Count cash'&&<>
     <section data-wf-u2-panel="true" style={panel}>

      <h2>Physical petty cash count</h2>

      <p>
       Current recorded cash balance:
       {' '}
       <strong>{format(summary.pettyCashBalance)}</strong>
      </p>

      <div style={grid}>

       <Field name="Actual physical cash (PKR)">

        <input
         style={input}
         inputMode="decimal"
         value={actualBalance}
         onChange={event=>setActualBalance(event.target.value)}
        />

       </Field>

       <Field name="Count evidence reference">

        <input
         style={input}
         maxLength={200}
         value={countReference}
         onChange={event=>setCountReference(event.target.value)}
        />

       </Field>

       <Field name="Count explanation">

        <input
         style={input}
         maxLength={500}
         value={countReason}
         onChange={event=>setCountReason(event.target.value)}
        />

       </Field>

      </div>

      <p style={{color:'#64748b'}}>
       The system captures its authoritative balance
       when the count is recorded.
       Variances are evidence only and do not automatically
       create expenses or cash adjustments.
      </p>

      <button
       style={button}
       disabled={
        busy||
        unresolved||
        !enabled||
        !session?.canCount||
        actualBalance===''||
        countReason.trim().length<5||
        countReference.trim().length<3
       }
       onClick={()=>run(countCash)}
      >
       Record cash count
      </button>

     </section>
  </>}
  {cashView==='Adjustments'&&<>
     <section data-wf-u2-panel="true" style={panel}>

      <h2>Posted monetary cash adjustments</h2>

      <p style={{color:'#64748b'}}>
       A cash count alone does not change the balance.
       Monetary adjustments require an independently reviewed
       variance and a posted enterprise accounting journal.
      </p>

      <p>
       Total recorded shortages:
       {' '}
       {format(loaded.cashAdjustmentSummary?.shortages)}
      </p>

      <p>
       Total recorded overages:
       {' '}
       {format(loaded.cashAdjustmentSummary?.overages)}
      </p>

      <Table
       rows={loaded.cashAdjustments??[]}
       columns={[
        {key:'createdAt',name:'Posted',date:true},
        {key:'amount',name:'Adjustment',money:true},
        {key:'previousBalance',name:'Previous cash',money:true},
        {key:'newBalance',name:'Adjusted cash',money:true},
        {key:'journalId',name:'General ledger journal'}
       ]}
      />

      <p>
       <a href="/admin/accounting-integration">
        Open enterprise accounting integration
       </a>
      </p>
  </section></>}
     {cashView==='Count history'&&<section style={panel}>
      <h2>Petty cash reconciliation history</h2>

      <p style={{color:'#64748b'}}>
       Latest 100 recorded counts.
      </p>

      <Table
       rows={loaded.counts??[]}
       columns={[
        {key:'createdAt',name:'Count date',date:true},
        {key:'expectedBalance',name:'Expected',money:true},
        {key:'actualBalance',name:'Actual',money:true},
        {key:'variance',name:'Variance',money:true},
        {key:'documentReference',name:'Evidence'},
        {key:'reason',name:'Explanation'}
       ]}
      />

     </section>
     }

    </>}

   </>}

  </div>

 </Root>;

}
