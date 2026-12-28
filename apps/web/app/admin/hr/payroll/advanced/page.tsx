'use client';
import TaskViews from '../../TaskViews';

import {useEffect,useState} from 'react';
import type {CSSProperties,FormEvent,ReactNode} from 'react';

type Row=Record<string,any>;

const panel:CSSProperties={
 background:'#fff',
 color:'#172b3a',
 padding:22,
 border:'1px solid #dbe4ea',
 borderRadius:12,
 marginBottom:18
};

const grid:CSSProperties={
 display:'grid',
 gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",
 gap:16
};

const field:CSSProperties={
 width:'100%',
 boxSizing:'border-box',
 padding:11,
 border:'1px solid #cbd5e1',
 borderRadius:7,
 background:'#fff',
 color:'#172b3a',
 marginTop:6
};

const primary:CSSProperties={
 background:'#0f766e',
 color:'#fff',
 border:0,
 borderRadius:7,
 padding:'11px 18px',
 cursor:'pointer'
};

const secondary:CSSProperties={
 ...primary,
 background:'#e2e8f0',
 color:'#172b3a'
};

const cell:CSSProperties={
 padding:12,
 borderBottom:'1px solid #e2e8f0',
 textAlign:'left',
 verticalAlign:'top'
};

function money(value:any){
 const n=BigInt(value||'0');
 const hundred=BigInt(100);
 return 'PKR '+(n/hundred).toLocaleString('en-PK')+
 '.'+(n%hundred).toString().padStart(2,'0');
}

function date(value:any){
 return value?String(value).slice(0,10):'-';
}

function nextMonth(){
 const d=new Date(Date.now()+18000000);
 return new Date(Date.UTC(
  d.getUTCFullYear(),d.getUTCMonth()+1,1
 )).toISOString().slice(0,10);
}

function Field({label,children}:{
 label:string,children:ReactNode
}){
 return <label style={{display:'block',marginBottom:12}}>
  <strong>{label}</strong>
  {children}
 </label>;
}

function Table({headers,children}:{
 headers:string[],children:ReactNode
}){
 return <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>
  <table data-wf-u2-table="true" style={{
   width:'100%',
   borderCollapse:'collapse',
   fontSize:14
  }}>
   <thead style={{background:'#f1f5f9'}}>
    <tr>{headers.map(h=>
     <th key={h} style={cell}>{h}</th>
    )}</tr>
   </thead>
   <tbody>{children}</tbody>
  </table>
 </div>;
}

function Status({value}:{value:string}){
 return <span style={{
  display:'inline-block',
  padding:'5px 10px',
  borderRadius:6,
  background:value==='APPROVED'?'#dcfce7':
   value==='REJECTED'?'#fee2e2':'#fef3c7',
  color:value==='APPROVED'?'#166534':
   value==='REJECTED'?'#991b1b':'#92400e',
  fontWeight:600
 }}>{value}</span>;
}

export default function AdvancedCompensation(){

 const [data,setData]=useState<Row>({});
 const [tab,setTab]=useState('Overview');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [loaded,setLoaded]=useState(false);

 const [policy,setPolicy]=useState<Row>({
  code:'',
  name:'',
  category:'COMMISSION',
  effectiveFrom:nextMonth(),
  configuration:'{}',
  authorityReference:'',
  reason:''
 });

 const [credit,setCredit]=useState<Row>({
  employeeId:'',
  kind:'LOAN',
  principal:'',
  installments:1,
  firstRecoveryMonth:nextMonth(),
  reason:''
 });

 const [assignment,setAssignment]=useState<Row>({
  employeeId:'',
  saleId:'',
  reason:''
 });

 const [review,setReview]=useState<Row|null>(null);
 const [search,setSearch]=useState('');

 async function api(path:string,body?:Row){
  const response=await fetch(
   '/api/v1/hr/payroll/advanced/'+path,
   {
    method:body?'POST':'GET',
    credentials:'same-origin',
    cache:'no-store',
    headers:{'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{})
   }
  );

  const result=await response.json().catch(()=>({}));

  if(!response.ok)
   throw new Error(
    Array.isArray(result.message)?
     result.message.join(', '):
     result.message||'Request failed: '+response.status
   );

  return result;
 }

 async function refresh(){
  setData(await api('workspace'));
  setLoaded(true);
 }

 useEffect(()=>{
  refresh().catch(e=>setError(e.message));
 },[]);

 async function submit(
  path:string,
  body:Row,
  success:string,
  after?:()=>void
 ){
  if(busy)return;
  setBusy(true);
  setError('');
  setNotice('');

  try{
   await api(path,body);
   setNotice(success);
   after?.();

   try{
    await refresh();
   }catch(e:any){
    setError(
     'Record saved, but refresh failed: '+e.message
    );
   }
  }catch(e:any){
   setError(e.message);
  }finally{
   setBusy(false);
  }
 }

 const policies:Row[]=data.policies||[];
 const credits:Row[]=data.credits||[];
 const assignments:Row[]=data.assignments||[];
 const settlements:Row[]=data.settlements||[];
 const employees:Row[]=data.employees||[];
 const periods:Row[]=data.periods||[];

 const activeEmployees=employees.filter(e=>
  ['ACTIVE','PROBATION'].includes(e.status)
 );

 function employeeName(id:string){
  const e=employees.find(x=>x.id===id);
  return e?e.employeeNumber+' - '+e.fullName:id;
 }

 function matches(value:string){
  return value.toLowerCase().includes(
   search.trim().toLowerCase()
  );
 }

 const pendingPolicies=policies.filter(p=>!p.decision);
 const pendingCredits=credits.filter(c=>!c.decision);

 function employeeSelect(
  value:string,
  onChange:(v:string)=>void,
  activeOnly=true
 ){
  return <select
   required
   style={field}
   value={value}
   onChange={e=>onChange(e.target.value)}
  >
   <option value="">Select employee</option>
   {(activeOnly?activeEmployees:employees).map(e=>
    <option key={e.id} value={e.id}>
     {e.employeeNumber} - {e.fullName}
    </option>
   )}
  </select>;
 }

 function savePolicy(e:FormEvent){
  e.preventDefault();

  let configuration:any;

  try{
   configuration=JSON.parse(policy.configuration);
   if(!configuration||
    typeof configuration!=='object'||
    Array.isArray(configuration))
    throw new Error('Object required');
  }catch{
   setError('Configuration must be a valid JSON object.');
   return;
  }

  void submit(
   'policies',
   {...policy,configuration},
   'Policy submitted for independent review.',
   ()=>setPolicy(p=>({...p,code:'',name:'',reason:''}))
  );
 }

 function openReview(
  type:string,
  id:string,
  name:string,
  decision:string
 ){
  setReview({type,id,name,decision,reason:''});
 }

 const tabs=[
  'Overview',
  'Policies',
  'Loans & Advances',
  'Sales Attribution',
  'Approval Queue',
  'Final Settlements'
 ];

 return <main data-wf-u2-page="admin/hr/payroll/advanced" style={{
  maxWidth:1500,
  margin:'0 auto',
  padding:24,
  background:'#f8fafc',
  color:'#172b3a',
  minHeight:'100vh'
 }}>

  <div data-wf-u2-heading="true" style={{
   display:'flex',
   justifyContent:'space-between',
   alignItems:'center',
   flexWrap:'wrap',
   gap:12
  }}>
   <div>
    <a href="/admin/hr/payroll">
     Back to payroll
    </a>
    <h1 data-wf-u2-title="true">Advanced Compensation</h1>
    <p>
     Compensation policies, employee credit and
     salesperson attribution.
    </p>
   </div>

   <button
    style={secondary}
    disabled={busy}
    onClick={()=>refresh().catch(e=>setError(e.message))}
   >Refresh workspace</button>
  </div>

  <section style={{
   ...panel,
   background:'#fffbeb',
   borderColor:'#fcd34d'
  }}>
   <strong>Draft administration only</strong>
   <p style={{marginBottom:0}}>
    Policy approval does not certify statutory compliance.
    Credit approval does not authorize disbursement or
    payroll recovery. No financial posting is performed.
   </p>
  </section>

  {error&&<div role="alert" style={{
   ...panel,background:'#fef2f2',color:'#991b1b'
  }}>{error}</div>}

  {notice&&<div role="status" style={{
   ...panel,background:'#f0fdf4',color:'#166534'
  }}>{notice}</div>}

  {!loaded&&<p>Loading confidential workspace...</p>}

  {loaded&&<>

   <nav style={{
    display:'flex',flexWrap:'wrap',gap:8,marginBottom:20
   }}>
    {tabs.map(t=>
     <button data-wf-u2-tab="true" data-wf-u2-active={tab===t} aria-pressed={tab===t} key={t}
      style={tab===t?primary:secondary}
      onClick={()=>{setTab(t);setSearch('');}}
     >{t}</button>
    )}
   </nav>

   {tab==='Overview'&&<>
    <div style={grid}>
     {[
      ['Policy records',policies.length],
      ['Credit requests',credits.length],
      ['Sales assignments',assignments.length],
      ['Pending decisions',
       pendingPolicies.length+pendingCredits.length]
     ].map(([label,value])=>
      <section data-wf-u2-panel="true" key={String(label)} style={panel}>
       <div>{label}</div>
       <h2>{value}</h2>
      </section>
     )}
    </div>

    <section data-wf-u2-panel="true" style={panel}>
     <h2>Compensation controls</h2>
     <Table headers={['Control','Current status']}>
      {[
       ['Salary calculation','Draft payroll engine'],
       ['Policy review','Independent decision required'],
       ['Credit scheduling','Planned installments only'],
       ['Sales commission','Approved-policy draft commission calculation'],
       ['Statutory compliance','Not certified'],
       ['Final settlements','Evidence register only'],
       ['Financial execution','Not authorized']
      ].map(([name,status])=>
       <tr key={name}>
        <td style={cell}>{name}</td>
        <td style={cell}>{status}</td>
       </tr>
      )}
     </Table>
    </section>
   </>}

   {tab==='Policies'&&<>
   <TaskViews label="Compensation policies" busy={busy} views={{
    'New policy':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Create compensation policy</h2>

     <form onSubmit={savePolicy}>
      <div style={grid}>

       <Field label="Policy code">
        <input required style={field}
         value={policy.code}
         onChange={e=>setPolicy({
          ...policy,code:e.target.value.toUpperCase()
         })}
         pattern="[A-Z][A-Z0-9_]{1,39}"
        />
       </Field>

       <Field label="Policy name">
        <input required style={field}
         value={policy.name}
         onChange={e=>setPolicy({
          ...policy,name:e.target.value
         })}
        />
       </Field>

       <Field label="Category">
        <select style={field}
         value={policy.category}
         onChange={e=>setPolicy({
          ...policy,category:e.target.value
         })}
        >
         <option value="COMMISSION">Commission</option>
         <option value="INCOME_TAX">Income tax</option>
         <option value="EOBI">EOBI</option>
         <option value="SESSI">SESSI</option>
         <option value="PROVIDENT_FUND">Provident fund</option>
         <option value="GRATUITY">Gratuity</option>
         <option value="MINIMUM_WAGE">Minimum wage</option>
         <option value="OVERTIME">Overtime</option>
         <option value="PRORATION">Salary proration</option>
         <option value="LEAVE_ENCASHMENT">Leave encashment</option>
        </select>
       </Field>

       <Field label="Effective date">
        <input required type="date" style={field}
         value={policy.effectiveFrom}
         onChange={e=>setPolicy({
          ...policy,effectiveFrom:e.target.value
         })}
        />
       </Field>
      </div>

      <details style={{marginBottom:16}}>
       <summary>Calculation configuration guide</summary>
       <p>
        Income tax, EOBI, SESSI and provident fund
        support explicitly configured draft deductions.
        Rates must be independently verified.
       </p>
       <pre style={{whiteSpace:'pre-wrap'}}>
        {JSON.stringify({
         version:1,
         method:'BASIS_POINTS',
         base:'GROSS',
         rateBps:0,
         allEmployees:true
        },null,2)}
       </pre>
       <p>
        100 basis points equal 1 percent.
        For fixed deductions use FIXED_PAISA
        with amountPaisa as an integer string.
        Optional fields are maximumPaisa,
        minimumBasePaisa and employeeIds.
        Use employeeIds instead of allEmployees
        for employee-specific applicability.
       </p>
       <p>
        Other policy categories are recorded for
        review but are not automatically calculated.
       </p>
      </details>
      {policy.category==='COMMISSION'&&
       <div style={{
        padding:16,
        background:'#f0fdfa',
        borderRadius:8,
        marginBottom:16
       }}>
        <h3>Net sales commission configuration</h3>

        <p>
         Commission is calculated from explicitly
         attributed accepted sales, less approved
         return-line values.
        </p>

        <pre style={{whiteSpace:'pre-wrap'}}>
         {JSON.stringify({
          version:1,
          method:'NET_SALES_BASIS_POINTS',
          rateBps:0,
          allEmployees:true
         },null,2)}
        </pre>

        <button
         type="button"
         style={secondary}
         onClick={()=>setPolicy(p=>({
          ...p,
          configuration:JSON.stringify({
           version:1,
           method:'NET_SALES_BASIS_POINTS',
           rateBps:0,
           allEmployees:true
          },null,2)
         }))}
        >
         Load commission configuration template
        </button>

        <p>
         Set the approved rate before submission.
         100 basis points equal 1 percent.
         Optional maximumPaisa limits the commission.
        </p>

        <p>
         Use employeeIds instead of allEmployees
         for employee-specific applicability.
         Historical returns require reconciliation.
        </p>
       </div>
      }
      <details style={{marginBottom:16}}>
       <summary>
        Progressive tax and employer contributions
       </summary>

       <h3>Progressive annual income tax</h3>

       <p>
        Use ANNUAL_PROGRESSIVE for an annualized
        monthly tax estimate. Bracket thresholds
        are annual integer-paisa strings.
        The final threshold must be null.
       </p>

       <pre style={{whiteSpace:'pre-wrap'}}>
        {JSON.stringify({
         version:1,
         method:'ANNUAL_PROGRESSIVE',
         base:'GROSS',
         allEmployees:true,
         brackets:[
          {
           upToPaisa:null,
           rateBps:0
          }
         ]
        },null,2)}
       </pre>

       <p>
        This is a configuration example only.
        Replace the brackets with verified and
        independently approved statutory thresholds
        and rates before use.
       </p>

       <p>
        Annualized estimates do not represent
        completed year-to-date tax reconciliation.
       </p>

       <h3>Employer contribution configuration</h3>

       <pre style={{whiteSpace:'pre-wrap'}}>
        {JSON.stringify({
         version:1,
         method:'BASIS_POINTS',
         base:'BASIC',
         rateBps:0,
         allEmployees:true,
         employerContribution:{
          method:'BASIS_POINTS',
          base:'BASIC',
          rateBps:0
         }
        },null,2)}
       </pre>

       <p>
        Employer contributions are calculated
        separately from employee deductions.
        They do not reduce employee net salary.
       </p>

       <p>
        Employer contribution evidence is stored
        in the payroll calculation snapshot.
        Accounting postings and payments remain
        unauthorized.
       </p>
      </details>
      <Field label="Policy configuration (JSON)">
       <textarea required rows={6} style={{
        ...field,fontFamily:'monospace'
       }}
        value={policy.configuration}
        onChange={e=>setPolicy({
         ...policy,configuration:e.target.value
        })}
       />
      </Field>

      <Field label="Authority or policy reference">
       <input required minLength={5} style={field}
        value={policy.authorityReference}
        onChange={e=>setPolicy({
         ...policy,authorityReference:e.target.value
        })}
       />
      </Field>

      <Field label="Reason">
       <textarea required minLength={5} style={field}
        value={policy.reason}
        onChange={e=>setPolicy({
         ...policy,reason:e.target.value
        })}
       />
      </Field>

      <button disabled={busy} style={primary}>
       Submit policy
      </button>
     </form>
    </section>
    </>,
    'Policy register':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Policy register</h2>

     <input style={field}
      placeholder="Search policies"
      value={search}
      onChange={e=>setSearch(e.target.value)}
     />

     <Table headers={[
      'Policy','Category','Effective from',
      'Configuration','Status'
     ]}>
      {policies.filter(p=>matches(
       p.code+' '+p.name+' '+p.category
      )).map(p=>
       <tr key={p.id}>
        <td style={cell}>
         <strong>{p.code}</strong>
         <div>{p.name}</div>
         <small>{p.authorityReference}</small>
        </td>
        <td style={cell}>{p.category}</td>
        <td style={cell}>{date(p.effectiveFrom)}</td>
        <td style={cell}>
         <details>
          <summary>View configuration</summary>
          <pre style={{whiteSpace:'pre-wrap'}}>
           {JSON.stringify(p.configuration,null,2)}
          </pre>
         </details>
        </td>
        <td style={cell}>
         <Status value={p.decision?.decision||'PENDING'}/>
        </td>
       </tr>
      )}
     </Table>

     {!policies.length&&<p>No policies recorded.</p>}
    </section>
    </>,
   }}/>
   </>}

   {tab==='Loans & Advances'&&<>
   <TaskViews label="Employee credit" busy={busy} views={{
    'New request':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Employee credit request</h2>

     <form onSubmit={e=>{
      e.preventDefault();
      void submit(
       'credits',
       {...credit,installments:Number(credit.installments)},
       'Credit request submitted for independent review.',
       ()=>setCredit(c=>({...c,principal:'',reason:''}))
      );
     }}>

      <div style={grid}>
       <Field label="Employee">
        {employeeSelect(
         credit.employeeId,
         v=>setCredit({...credit,employeeId:v})
        )}
       </Field>

       <Field label="Credit type">
        <select style={field}
         value={credit.kind}
         onChange={e=>setCredit({
          ...credit,kind:e.target.value
         })}
        >
         <option value="LOAN">Employee loan</option>
         <option value="SALARY_ADVANCE">Salary advance</option>
        </select>
       </Field>

       <Field label="Principal amount (PKR)">
        <input required style={field}
         inputMode="decimal"
         pattern="[0-9]{1,9}(\.[0-9]{1,2})?"
         value={credit.principal}
         onChange={e=>setCredit({
          ...credit,principal:e.target.value
         })}
        />
       </Field>

       <Field label="Monthly installments">
        <input required type="number"
         min={1} max={60} step={1} style={field}
         value={credit.installments}
         onChange={e=>setCredit({
          ...credit,installments:Number(e.target.value)
         })}
        />
       </Field>

       <Field label="First recovery month">
        <input required type="month" style={field}
         value={credit.firstRecoveryMonth.slice(0,7)}
         onChange={e=>setCredit({
          ...credit,firstRecoveryMonth:e.target.value+'-01'
         })}
        />
       </Field>
      </div>

      <Field label="Business justification">
       <textarea required minLength={5} style={field}
        value={credit.reason}
        onChange={e=>setCredit({
         ...credit,reason:e.target.value
        })}
       />
      </Field>

      <button disabled={busy} style={primary}>
       Submit credit request
      </button>
     </form>

     <p>
      All required monthly payroll periods must exist
      before approval can generate the repayment schedule.
     </p>
    </section>
    </>,
    'Credit and repayments':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Credit and repayment register</h2>

     <input style={field}
      placeholder="Search employee or credit type"
      value={search}
      onChange={e=>setSearch(e.target.value)}
     />

     <Table headers={[
      'Employee','Type','Principal',
      'Installments','Status','Schedule'
     ]}>
      {credits.filter(c=>matches(
       employeeName(c.employeeId)+' '+c.kind
      )).map(c=>
       <tr key={c.id}>
        <td style={cell}>{employeeName(c.employeeId)}</td>
        <td style={cell}>{c.kind}</td>
        <td style={cell}>{money(c.principalPaisa)}</td>
        <td style={cell}>{c.installments}</td>
        <td style={cell}>
         <Status value={c.decision?.decision||'PENDING'}/>
        </td>
        <td style={cell}>
         <details>
          <summary>Planned repayments</summary>
          {(c.schedule||[]).map((s:Row)=>
           <div key={s.id} style={{padding:6}}>
            #{s.sequence} |
            {' '+date(periods.find(
             p=>p.id===s.periodId
            )?.startsOn)}
            {' | '+money(s.amountPaisa)}
           </div>
          )}
          {!c.schedule?.length&&<p>No schedule.</p>}
         </details>
        </td>
       </tr>
      )}
     </Table>

     {!credits.length&&<p>No credit requests recorded.</p>}
    </section>
    </>,
   }}/>
   </>}

   {tab==='Sales Attribution'&&<>
   <TaskViews label="Sales attribution" busy={busy} views={{
    'Attribute sale':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Attribute accepted POS sale</h2>

     <form onSubmit={e=>{
      e.preventDefault();
      void submit(
       'commission-assignments',
       assignment,
       'Sales attribution recorded.',
       ()=>setAssignment(a=>({...a,saleId:'',reason:''}))
      );
     }}>

      <div style={grid}>
       <Field label="Accepted POS sale ID">
        <input required style={field}
         value={assignment.saleId}
         onChange={e=>setAssignment({
          ...assignment,saleId:e.target.value
         })}
        />
       </Field>

       <Field label="Sales employee">
        {employeeSelect(
         assignment.employeeId,
         v=>setAssignment({...assignment,employeeId:v}),
         false
        )}
       </Field>
      </div>

      <Field label="Attribution evidence and reason">
       <textarea required minLength={5} style={field}
        value={assignment.reason}
        onChange={e=>setAssignment({
         ...assignment,reason:e.target.value
        })}
       />
      </Field>

      <button disabled={busy} style={primary}>
       Record attribution
      </button>
     </form>

     <p>
      Attribution does not itself create a commission
      earning or payment entitlement.
     </p>
    </section>
    </>,
    'Attribution register':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Sales attribution register</h2>

     <input style={field}
      placeholder="Search employee or sale ID"
      value={search}
      onChange={e=>setSearch(e.target.value)}
     />

     <Table headers={[
      'Sale ID','Employee','Reason','Recorded'
     ]}>
      {assignments.filter(a=>matches(
       a.saleId+' '+employeeName(a.employeeId)
      )).map(a=>
       <tr key={a.id}>
        <td style={cell}>{a.saleId}</td>
        <td style={cell}>{employeeName(a.employeeId)}</td>
        <td style={cell}>{a.reason}</td>
        <td style={cell}>{date(a.createdAt)}</td>
       </tr>
      )}
     </Table>

     {!assignments.length&&<p>No sales attributed.</p>}
    </section>
    </>,
   }}/>
   </>}

   {tab==='Approval Queue'&&<>
   <p role="status">Pending policies · {pendingPolicies.length}　 Pending credit requests · {pendingCredits.length}</p>
   <TaskViews label="Independent approvals" busy={busy} views={{
    'Policies':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Pending policy decisions</h2>

     <Table headers={['Policy','Effective date','Decision']}>
      {pendingPolicies.map(p=>
       <tr key={p.id}>
        <td style={cell}>
         <strong>{p.name}</strong>
         <p>{p.reason}</p>
         <details>
          <summary>Configuration</summary>
          <pre style={{whiteSpace:'pre-wrap'}}>
           {JSON.stringify(p.configuration,null,2)}
          </pre>
         </details>
         <p>{p.authorityReference}</p>
        </td>
        <td style={cell}>{date(p.effectiveFrom)}</td>
        <td style={cell}>
         <button disabled={busy} style={primary}
          onClick={()=>openReview(
           'policy',p.id,p.name,'APPROVED'
          )}
         >Approve</button>
         {' '}
         <button disabled={busy} style={secondary}
          onClick={()=>openReview(
           'policy',p.id,p.name,'REJECTED'
          )}
         >Reject</button>
        </td>
       </tr>
      )}
     </Table>

     {!pendingPolicies.length&&<p>No pending policies.</p>}
    </section>
    </>,
    'Credit requests':<>
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Pending credit decisions</h2>

     <Table headers={[
      'Employee','Principal','Installments','Decision'
     ]}>
      {pendingCredits.map(c=>
       <tr key={c.id}>
        <td style={cell}>
         {employeeName(c.employeeId)}
         <p>{c.reason}</p>
        </td>
        <td style={cell}>{money(c.principalPaisa)}</td>
        <td style={cell}>{c.installments}</td>
        <td style={cell}>
         <button disabled={busy} style={primary}
          onClick={()=>openReview(
           'credit',c.id,
           employeeName(c.employeeId),'APPROVED'
          )}
         >Approve</button>
         {' '}
         <button disabled={busy} style={secondary}
          onClick={()=>openReview(
           'credit',c.id,
           employeeName(c.employeeId),'REJECTED'
          )}
         >Reject</button>
        </td>
       </tr>
      )}
     </Table>

     {!pendingCredits.length&&<p>No pending credit requests.</p>}
    </section>
    </>,
   }}/>
   </>}

   {tab==='Final Settlements'&&
    <section data-wf-u2-panel="true" style={panel}>
     <h2>Final settlement evidence register</h2>

     <p>
      This register is read-only until the settlement
      calculation and approval workflow is implemented.
     </p>

     <Table headers={[
      'Employee','Effective date','Employment change','Reason'
     ]}>
      {settlements.map(s=>
       <tr key={s.id}>
        <td style={cell}>{employeeName(s.employeeId)}</td>
        <td style={cell}>{date(s.effectiveDate)}</td>
        <td style={cell}>{s.employmentChangeId}</td>
        <td style={cell}>{s.reason}</td>
       </tr>
      )}
     </Table>

     {!settlements.length&&<p>No settlement cases recorded.</p>}
    </section>
   }

  </>}

  {review&&<div style={{
   position:'fixed',
   inset:0,
   background:'rgba(15,23,42,.55)',
   display:'flex',
   alignItems:'center',
   justifyContent:'center',
   padding:20,
   zIndex:1000
  }}>
   <section role="dialog" aria-modal="true"
    aria-label="Independent compensation decision"
    style={{...panel,width:'100%',maxWidth:540}}
   >
    <h2>Independent decision</h2>
    <p>{review.name}</p>
    <Status value={review.decision}/>

    <form onSubmit={e=>{
     e.preventDefault();

     const isPolicy=review.type==='policy';

     void submit(
      isPolicy?'policy-decisions':'credit-decisions',
      {
       ...(isPolicy?
        {policyId:review.id}:
        {agreementId:review.id}),
       decision:review.decision,
       reason:review.reason
      },
      'Independent decision recorded.',
      ()=>setReview(null)
     );
    }}>

     <Field label="Decision justification">
      <textarea required minLength={5} style={field}
       rows={4}
       value={review.reason}
       onChange={e=>setReview({
        ...review,reason:e.target.value
       })}
      />
     </Field>

     <button disabled={busy} style={primary}>
      Confirm decision
     </button>
     {' '}
     <button type="button" disabled={busy}
      style={secondary}
      onClick={()=>setReview(null)}
     >Cancel</button>
    </form>
   </section>
  </div>}

 </main>;
}
