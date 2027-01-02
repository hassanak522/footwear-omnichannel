'use client';

import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import styles from './employee.module.css';
import PerformanceWorkspace from '../admin/hr/performance/PerformanceWorkspace';

type Row = Record<string,any>;

type Section =
 'dashboard' |
 'profile' |
 'payslips' |
 'attendance' |
 'leave' |
 'documents' |
 'performance';

const sections: {key:Section;label:string}[]=[
 {key:'dashboard',label:'Overview'},
 {key:'profile',label:'My profile'},
 {key:'payslips',label:'Payslips'},
 {key:'attendance',label:'Attendance'},
 {key:'leave',label:'Leave management'},
 {key:'documents',label:'My documents'},
 {key:'performance',label:'My performance'}
];

const base='/api/v1/hr/self-service';

function money(value:unknown){
 try{
  const amount=BigInt(String(value??0));
  const negative=amount<BigInt(0);
  const absolute=negative?-amount:amount;
  const whole=(absolute/BigInt(100))
   .toLocaleString('en-PK');
  const fraction=(absolute%BigInt(100))
   .toString().padStart(2,'0');

  return `${negative?'-':''}PKR ${whole}.${fraction}`;
 }catch{
  return 'Unavailable';
 }
}

function date(value:unknown){
 if(!value)return '-';
 const result=new Date(String(value));
 if(Number.isNaN(result.getTime()))return '-';

 return result.toLocaleDateString('en-PK',{
  timeZone:'UTC',
  day:'2-digit',
  month:'short',
  year:'numeric'
 });
}

function time(value:unknown){
 if(!value)return '-';
 const result=new Date(String(value));
 if(Number.isNaN(result.getTime()))return '-';

 return result.toLocaleTimeString('en-PK',{
  timeZone:'Asia/Karachi',
  hour:'2-digit',
  minute:'2-digit'
 });
}

function label(value:unknown){
 return String(value??'-').replace(/_/g,' ');
}

function monthName(value:number){
 return new Date(2026,value-1,1)
  .toLocaleDateString('en',{month:'long'});
}

function Empty({message}:{message:string}){
 return <div className={styles.empty}>{message}</div>;
}

function Metric({
 title,value
}:{title:string;value:unknown}){
 return (
  <div className={styles.metric} data-wf30d-employee-metric="true">
   <span>{title}</span>
   <strong>{String(value??'-')}</strong>
  </div>
 );
}

export default function EmployeePortal(){

 const [token,setToken]=useState('');
 const [email,setEmail]=useState('');
 const [password,setPassword]=useState('');
 const [authenticating,setAuthenticating]=useState(false);
 const [sessionExpiresAt,setSessionExpiresAt]=useState(0);
 const [section,setSection]=useState<Section>('dashboard');

 const now=new Date(Date.now()+5*3600000);

 const [year,setYear]=useState(now.getUTCFullYear());
 const [month,setMonth]=useState(now.getUTCMonth()+1);

 const [data,setData]=useState<Row|null>(null);
 const [dashboard,setDashboard]=useState<Row|null>(null);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [revision,setRevision]=useState(0);

 const [pendingOnly,setPendingOnly]=useState(false);
 const [leaveStatus,setLeaveStatus]=useState('');
 const [selectedSlip,setSelectedSlip]=useState<string|null>(null);

 const [leaveTypeId,setLeaveTypeId]=useState('');
 const [startDate,setStartDate]=useState('');
 const [endDate,setEndDate]=useState('');
 const [reason,setReason]=useState('');
 const [submitting,setSubmitting]=useState(false);

 const request=useCallback(async(
  path:string,
  options:RequestInit={}
 )=>{

  const response=await fetch(`${base}/${path}`,{
   ...options,
   cache:'no-store',
   headers:{
    'Content-Type':'application/json',
    'X-Walkify-Employee':'1',
    ...options.headers
   }
  });

  const payload=await response.json().catch(()=>null);

  if(response.status===401){

   setToken('');
   setPassword('');
   setDashboard(null);
   setData(null);
   setSelectedSlip(null);
   setLeaveTypeId('');
   setStartDate('');
   setEndDate('');
   setReason('');
   setNotice('');
   setSection('dashboard');
   setSessionExpiresAt(0);
   setError('Your session expired. Please sign in again.');

   throw new Error('Session expired');

  }

  if(!response.ok){

   const message=Array.isArray(payload?.message)
    ?payload.message.join('; ')
    :payload?.message;

   throw new Error(
    message||
    `Request failed (${response.status})`
   );

  }

  return payload;

 },[token]);

 useEffect(()=>{

  if(!token)return;

  let active=true;

  request('dashboard')
   .then(result=>{
    if(active)setDashboard(result);
   })
   .catch(()=>{});

  return ()=>{active=false;};

 },[token,request,revision]);

 useEffect(()=>{

  if(!token)return;

  let active=true;

  setLoading(true);
  setError('');
  setData(null);

  if(section==='performance'){
   setLoading(false);
   return;
  }

  const path=
   section==='payslips'||section==='leave'
    ?`${section}?year=${year}`
    :section==='attendance'
     ?`attendance?year=${year}&month=${month}`
     :section;

  request(path)
   .then(result=>{
    if(active)setData(result);
   })
   .catch(error=>{
    if(active)setError(error.message);
   })
   .finally(()=>{
    if(active)setLoading(false);
   });

  return ()=>{active=false;};

 },[token,section,year,month,revision,request]);

 async function downloadDocument(documentId:string){

  setError('');

  try{

   const result=await request(
    'documents/download/'+encodeURIComponent(documentId)
   );

   const bytes=Uint8Array.from(
    atob(result.content),
    character=>character.charCodeAt(0)
   );

   const blob=new Blob([bytes],{
    type:result.contentType
   });

   const url=URL.createObjectURL(blob);

   const anchor=document.createElement('a');
   anchor.href=url;
   anchor.download=result.filename;

   document.body.appendChild(anchor);
   anchor.click();
   anchor.remove();

   window.setTimeout(
    ()=>URL.revokeObjectURL(url),1000
   );

  }catch(error){

   setError(
    error instanceof Error
     ?error.message
     :'Document download failed'
   );

  }

 }

 async function connect(event:FormEvent){

  event.preventDefault();

  if(authenticating)return;

  setAuthenticating(true);
  setError('');

  try{

   const response=await fetch('/api/employee-session',{
    method:'POST',
    cache:'no-store',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
     email:email.trim().toLowerCase(),
     password
    })
   });

   const result=await response.json().catch(()=>null);

   if(
    !response.ok||
    !result?.authenticated||
    !result.dashboard?.employee?.id
   ){
    throw new Error(
     result?.message||'Employee sign-in unavailable'
    );
   }

   setDashboard(result.dashboard);
   setSessionExpiresAt(Date.now()+55*60*1000);
   setToken('employee-session');
   setPassword('');

  }catch(error){

   setPassword('');

   setError(
    error instanceof Error
     ?error.message
     :'Employee sign-in failed.'
   );

  }finally{

   setAuthenticating(false);

  }

 }

 async function logout(){

  try{
   const response=await fetch('/api/employee-session',{
    method:'DELETE',
    cache:'no-store'
   });

   if(!response.ok){
    throw new Error('Sign-out failed. Retry.');
   }

  }catch(e){
   setError(e instanceof Error?e.message:String(e));
   return;
  }

  setToken('');

  setPassword('');
  setEmail('');
  setSessionExpiresAt(0);
  setDashboard(null);
  setData(null);
  setError('');
  setNotice('');
  setSelectedSlip(null);
  setLeaveTypeId('');
  setStartDate('');
  setEndDate('');
  setReason('');
  setSection('dashboard');

 }

 useEffect(()=>{

  if(!token||!sessionExpiresAt)return;

  const remaining=Math.max(
   0,sessionExpiresAt-Date.now()
  );

  const timer=window.setTimeout(()=>{

   setToken('');
   setPassword('');
   setDashboard(null);
   setData(null);
   setSelectedSlip(null);
   setLeaveTypeId('');
   setStartDate('');
   setEndDate('');
   setReason('');
   setNotice('');
   setSection('dashboard');
   setSessionExpiresAt(0);
   setError('Your session expired. Please sign in again.');

  },remaining);

  return ()=>window.clearTimeout(timer);

 },[token,sessionExpiresAt]);

 function navigate(value:Section){

  setPendingOnly(false);setLeaveStatus('');setSection(value);
  setSelectedSlip(null);
  setNotice('');
  setError('');

 }

 async function submitLeave(event:FormEvent){

  event.preventDefault();

  if(submitting)return;

  setError('');
  setNotice('');

  if(!leaveTypeId||!startDate||!endDate||!reason.trim()){
   setError('Complete all required leave fields.');
   return;
  }

  if(endDate<startDate){
   setError('End date cannot precede start date.');
   return;
  }

  if(
   Number(startDate.slice(0,4))!==year||
   Number(endDate.slice(0,4))!==year
  ){
   setError(
    'Leave dates must belong to the selected allocation year.'
   );
   return;
  }

  setSubmitting(true);

  try{

   await request('leave-applications',{
    method:'POST',
    body:JSON.stringify({
     leaveTypeId,
     startDate,
     endDate,
     reason:reason.trim()
    })
   });

   setNotice('Leave application submitted successfully.');
   setLeaveTypeId('');
   setStartDate('');
   setEndDate('');
   setReason('');
   setRevision(value=>value+1);

  }catch(error){

   setError(
    error instanceof Error
     ?error.message
     :'Leave application failed'
   );

  }finally{

   setSubmitting(false);

  }

 }

 if(!token){

  return (
   <main className={styles.loginPage}>
    <form className={styles.loginCard} onSubmit={connect}>
     <div className={styles.brand}>WALKIFY</div>
     <h1>Employee workspace</h1>
     <p>
      Access your employment information, payslips,
      attendance and leave requests.
     </p>

     {error&&(
      <div role="alert" className={styles.error}>
       {error}
      </div>
     )}

     <label>
      Email address
      <input
       type="email"
       value={email}
       onChange={event=>setEmail(event.target.value)}
       autoComplete="username"
       required
       disabled={authenticating}
      />
     </label>

     <label>
      Password
      <input
       type="password"
       value={password}
       onChange={event=>setPassword(event.target.value)}
       autoComplete="current-password"
       required
       disabled={authenticating}
      />
     </label>

     <button type="submit" disabled={authenticating}>
      {authenticating?'Signing in...':'Sign in'}
     </button>

     <a href="/password?mode=recover">Forgot password?</a>
     <small>
      Sign in using your assigned employee account.
      Contact HR if you need account assistance.
     </small>
    </form>
   </main>
  );

 }

 const slips:Row[]=data?.payslips??[];
 const slip=slips.find(item=>item.id===selectedSlip);

 const allocations:Row[]=data?.allocations??[];
 const applications:Row[]=data?.applications??[];
 const rosters:Row[]=data?.effectiveAttendance??[];
 const pending=rosters.filter(r=>!r.payrollReady);
 const statuses=Array.from(new Set<string>(applications.map(a=>String(a.status||'')).filter(Boolean)));
 const shown=applications.filter(a=>!leaveStatus||a.status===leaveStatus);
 const newest=slips.slice().sort((a,b)=>Number(b.run.period.month)-Number(a.run.period.month))[0];
 const documents:Row[]=data?.documents??[];

 return (

  <main className={styles.layout} data-wf30d-employee="true">

   <aside className={styles.sidebar} data-wf30d-sidebar="true">
    <div className={styles.brand}>WALKIFY</div>
    <div className={styles.subtitle}>Employee workspace</div>

    <nav aria-label="Employee self-service navigation">
     {sections.map(item=>(
      <button
       key={item.key}
       className={
        section===item.key
         ?styles.activeNav
         :styles.nav
       }
       aria-current={section===item.key?'page':undefined}
       onClick={()=>navigate(item.key)}
      >
       {item.label}
      </button>
     ))}
    </nav>

    <a href="/password" target="_blank" rel="noopener noreferrer">Password</a>
    <button className={styles.logout} onClick={logout}>
     Sign out of workspace
    </button>
   </aside>

   <section className={styles.content}>

    <header className={styles.header} data-wf30d-header="true">
     <div>
      <div className={styles.eyebrow}>
       EMPLOYEE SELF-SERVICE
      </div>
      <h1>
       {sections.find(item=>item.key===section)?.label}
      </h1>
      <p>
       {dashboard?.employee?.fullName||
        'Employee workspace'}
      </p>
     </div>

     <button
      className={styles.secondary}
      onClick={()=>setRevision(value=>value+1)}
     >
      Refresh
     </button>
    </header>

    {['payslips','attendance','leave'].includes(section)&&(
     <div className={styles.filters} data-wf30d-period="true">
      <label>
       Year
       <select
        value={year}
        onChange={event=>{setYear(Number(event.target.value));setSelectedSlip(null);setPendingOnly(false);setLeaveStatus('')}}
       >
        {Array.from({length:7},(_,index)=>
         now.getUTCFullYear()+1-index
        ).map(value=>(
         <option key={value} value={value}>{value}</option>
        ))}
       </select>
      </label>

      {section==='attendance'&&(
       <label>
        Month
        <select
         value={month}
         onChange={event=>{setMonth(Number(event.target.value));setPendingOnly(false)}}
        >
         {Array.from({length:12},(_,index)=>index+1)
          .map(value=>(
           <option key={value} value={value}>
            {monthName(value)}
           </option>
          ))}
        </select>
       </label>
      )}
     </div>
    )}

    {error&&<div role="alert" className={styles.error}>
     {error}
    </div>}

    {notice&&<div role="status" className={styles.notice}>
     {notice}
    </div>}

    {loading&&<div role="status" className={styles.empty}>
     Loading employee records...
    </div>}

    {!loading&&data&&section==='dashboard'&&(
     <>
      <div className={styles.metrics}>
       <Metric title="Employee number"
        value={data.employee?.employeeNumber}/>
       <Metric title="Employment status"
        value={label(data.employee?.status)}/>
       <Metric title="Pending leave requests"
        value={data.pendingLeaveRequests}/>
      </div>

      <div className={styles.panel}>
       <div className="wf30d-heading"><span>Schedule</span><h2>Next scheduled shift</h2></div>

       {data.nextShift?(
        <div className={styles.metrics}>
         <Metric title="Work date"
          value={date(data.nextShift.workDate)}/>
         <Metric title="Start"
          value={time(data.nextShift.scheduledStart)}/>
         <Metric title="End"
          value={time(data.nextShift.scheduledEnd)}/>
        </div>
       ):<Empty message="No upcoming shift available."/>}
      </div>

      <div className={styles.quickLinks}>
       {sections.filter(item=>item.key!=='dashboard')
        .map(item=>(
         <button
          key={item.key}
          aria-current={section===item.key?'page':undefined}
        onClick={()=>navigate(item.key)}
         >
          {item.label}
         </button>
        ))}
      </div>
     </>
    )}

    {!loading&&data&&section==='profile'&&(
     <div className={styles.panel}>
      <div className="wf30d-heading"><span>My profile</span><h2>Personal and employment information</h2></div>

      <dl className={styles.details}>
       {[
        ['Employee number',data.employeeNumber],
        ['Full name',data.fullName],
        ['Email',data.email],
        ['Phone',data.phone],
        ['Joining date',date(data.joiningDate)],
        ['Employment type',label(data.employmentType)],
        ['Status',label(data.status)],
        ['Department',data.department?.name],
        ['Designation',data.designation?.name],
        ['Location',data.location?.name],
        ['Reporting manager',data.manager?.fullName]
       ].map(([key,value])=>(
        <div key={String(key)}>
         <dt>{key}</dt>
         <dd>{value??'-'}</dd>
        </div>
       ))}
      </dl>

      <p className={styles.muted}>
       Contact HR to request changes to your employee record.
      </p>
     </div>
    )}

    {!loading&&data&&section==='payslips'&&(
     <>
      <div className={styles.panel}>
       <div className="wf30d-heading"><span>Payroll</span><h2>Authorized payslips</h2></div>

       {newest&&!slip&&<button className={styles.secondary} onClick={()=>setSelectedSlip(newest.id)}>
        Open latest payslip · {monthName(newest.run.period.month)} {newest.run.period.year}
       </button>}
       {!slips.length?
        <Empty message="No authorized payslips for this year."/>
        :!slip&&<div className={styles.tableWrap}>
         <table>
          <thead>
           <tr>
            <th>Period</th>
            <th>Gross</th>
            <th>Deductions</th>
            <th>Net salary</th>
            <th>Paid</th>
            <th>Status</th>
            <th>Details</th>
           </tr>
          </thead>
          <tbody>
           {slips.map(item=>(
            <tr key={item.id}>
             <td>{monthName(item.run.period.month)}
              {' '}{item.run.period.year}</td>
             <td>{money(item.grossPaisa)}</td>
             <td>{money(item.deductionPaisa)}</td>
             <td>{money(item.netPaisa)}</td>
             <td>{money(item.paidPaisa)}</td>
             <td>{label(item.paymentStatus)}</td>
             <td>
              <button
               className={styles.secondary}
               onClick={()=>setSelectedSlip(item.id)}
              >
               View
              </button>
             </td>
            </tr>
           ))}
          </tbody>
         </table>
        </div>}
      </div>

      {slip&&(
       <article className={`${styles.panel} ${styles.printSlip}`}>
        <div className={styles.panelHeader}>
         <div>
          <h2>Salary statement</h2>
          <p>{monthName(slip.run.period.month)}
           {' '}{slip.run.period.year}</p>
         </div>

         <div className={styles.actions}>
          <button onClick={()=>window.print()}>
           Print payslip
          </button>
          <button className={styles.secondary}
           onClick={()=>setSelectedSlip(null)}>
           Close
          </button>
         </div>
        </div>

        <p>{slip.employeeName} - {slip.employeeNumber}</p>

        <div className={styles.metrics}>
         <Metric title="Basic salary"
          value={money(slip.basicPaisa)}/>
         <Metric title="Net salary"
          value={money(slip.netPaisa)}/>
         <Metric title="Outstanding"
          value={money(slip.outstandingPaisa)}/>
        </div>

        <div className={styles.tableWrap}>
         <table>
          <thead>
           <tr>
            <th>Type</th>
            <th>Description</th>
            <th>Amount</th>
           </tr>
          </thead>
          <tbody>
           {(slip.lines??[]).map((line:Row,index:number)=>(
            <tr key={index}>
             <td>{label(line.kind)}</td>
             <td>{line.description||label(line.code)}</td>
             <td>{money(line.amountPaisa)}</td>
            </tr>
           ))}
          </tbody>
         </table>
        </div>

        <h3>Recorded salary payments</h3>

        {(slip.salaryPayments??[]).length===0?
         <Empty message="No salary payments recorded."/>
         :<div className={styles.tableWrap}>
          <table>
           <thead>
            <tr>
             <th>Payment date</th>
             <th>Method</th>
             <th>Amount</th>
            </tr>
           </thead>
           <tbody>
            {slip.salaryPayments.map((payment:Row,index:number)=>(
             <tr key={index}>
              <td>{date(payment.paidAt)}</td>
              <td>{label(payment.method)}</td>
              <td>{money(payment.amountPaisa)}</td>
             </tr>
            ))}
           </tbody>
          </table>
         </div>}
       </article>
      )}
     </>
    )}

    {!loading&&data&&section==='attendance'&&(
     <div className={styles.panel}>
      <h2>{monthName(month)} {year} attendance</h2>

      {!!rosters.length&&<label><input type="checkbox" checked={pendingOnly} onChange={e=>setPendingOnly(e.target.checked)}/>
       Pending resolution only ({pending.length} of {rosters.length})</label>}
      {pendingOnly&&!!rosters.length&&!pending.length&&<p>No attendance records pending resolution.</p>}
      {!rosters.length?
       <Empty message="No roster records for this month."/>
       :<div className={styles.tableWrap}>
        <table>
         <thead>
          <tr>
           <th>Date</th>
           <th>Scheduled shift</th>
           <th>Check-in</th>
           <th>Check-out</th>
           <th>Worked minutes</th>
           <th>Late minutes</th>
           <th>Approved overtime</th>
           <th>Outcome</th>
           <th>Review status</th>
          </tr>
         </thead>
         <tbody>
          {(pendingOnly?pending:rosters).map(roster=>{

           const review=roster;

           return (
            <tr key={roster.id}>
             <td>{date(roster.workDate)}</td>
             <td>
              {time(roster.scheduledStart)}
              {' - '}
              {time(roster.scheduledEnd)}
             </td>
             <td>{time(review?.checkIn)}</td>
             <td>{time(review?.checkOut)}</td>
             <td>{review?.workedMinutes??'-'}</td>
             <td>{review?.lateMinutes??'-'}</td>
             <td>{review?.approvedOvertimeMinutes??'-'}</td>
             <td>{label(roster.outcome)}</td>
             <td>
              {roster.payrollReady?'Resolved':'Pending resolution'}
             </td>
            </tr>
           );

          })}
         </tbody>
        </table>
       </div>}

      <p className={styles.muted}>
       Attendance reflects the effective workforce register,
       including recorded resolutions and approved amendments.
      </p>
     </div>
    )}

    {!loading&&data&&section==='leave'&&(
     <>
      <div className={styles.panel}>
       <div className="wf30d-heading"><span>Entitlement</span><h2>Leave allocations</h2></div>

       {!allocations.length?
        <Empty message="No leave allocations available."/>
        :<div className={styles.metrics}>
         {allocations.map(item=>(
          <div className={styles.metric} key={item.id}>
           <span>{item.rel_leaveTypeId?.name}</span>
           <strong>{item.currentAllocationDays} days</strong>
           <span>Approved: {item.approvedDays}</span>
           <span>Pending: {item.pendingDays}</span>
           <span>
            Available balance: {item.remainingDays} days
           </span>
           <span>
            If pending requests are approved:
            {' '}{item.projectedRemainingDays} days
           </span>
           {!item.balanceReconciled&&(
            <span role="alert">
             Leave balance requires HR reconciliation.
            </span>
           )}
          </div>
         ))}
        </div>}

       <p className={styles.muted}>
        Current allocations include recorded entitlement
        amendments. Approved cancellations restore available
        leave. Pending requests are shown separately.
       </p>
      </div>

      {dashboard?.canRequestLeave&&(
       <form className={styles.panel} onSubmit={submitLeave}>
        <div className="wf30d-heading"><span>Leave application</span><h2>Request leave</h2></div>

        <div className={styles.formGrid}>
         <label>
          Leave type
          <select
           required
           value={leaveTypeId}
           onChange={event=>setLeaveTypeId(event.target.value)}
          >
           <option value="">Select leave type</option>
           {allocations.map(item=>(
            <option key={item.id} value={item.leaveTypeId}>
             {item.rel_leaveTypeId?.name}
            </option>
           ))}
          </select>
         </label>

         <label>
          Start date
          <input
           required
           type="date"
           value={startDate}
           onChange={event=>setStartDate(event.target.value)}
          />
         </label>

         <label>
          End date
          <input
           required
           type="date"
           min={startDate||undefined}
           value={endDate}
           onChange={event=>setEndDate(event.target.value)}
          />
         </label>
        </div>

        <label>
         Reason
         <textarea
          required
          value={reason}
          onChange={event=>setReason(event.target.value)}
          rows={4}
         />
        </label>

        <button
         type="submit"
         disabled={submitting||!allocations.length}
        >
         {submitting?'Submitting...':'Submit leave request'}
        </button>
       </form>
      )}

      <div className={styles.panel}>
       <div className="wf30d-heading"><span>Previous applications</span><h2>Leave application history</h2></div>

       <label>Application status <select value={leaveStatus} onChange={e=>setLeaveStatus(e.target.value)}>
        <option value="">All ({applications.length})</option>
        {statuses.map(k=><option key={k} value={k}>{label(k)} ({applications.filter(a=>a.status===k).length})</option>)}
       </select></label>
       {!!applications.length&&!shown.length&&<p>No matching applications. Choose All to see the year.</p>}
       {!applications.length?
        <Empty message="No leave applications for this year."/>
        :<div className={styles.tableWrap}>
         <table>
          <thead>
           <tr>
            <th>Leave type</th>
            <th>Start</th>
            <th>End</th>
            <th>Days</th>
            <th>Status</th>
           </tr>
          </thead>
          <tbody>
           {shown.map(item=>(
            <tr key={item.id}>
             <td>{item.rel_leaveTypeId?.name}</td>
             <td>{date(item.startDate)}</td>
             <td>{date(item.endDate)}</td>
             <td>{item.days}</td>
             <td>{label(item.status)}</td>
            </tr>
           ))}
          </tbody>
         </table>
        </div>}
      </div>
     </>
    )}

    {section==='performance'&&(
     <PerformanceWorkspace
      key={token}
      token={token}
      employeeMode
     />
    )}

    {!loading&&data&&section==='documents'&&(
     <div className={styles.panel}>
      <div className="wf30d-heading"><span>Documents</span><h2>Employment documents</h2></div>
       {data.contentDownloadEnabled?(
        <div className={styles.metrics}>
         {(data.documents??[]).map((item:Row)=>(
          <div className={styles.metric} key={item.id}>
           <strong>{label(item.documentType)}</strong>
           <span>{date(item.createdAt)}</span>
           <button
            type="button"
            onClick={()=>downloadDocument(item.id)}
           >
            Download document
           </button>
          </div>
         ))}
        </div>
       ):(
        <p className={styles.muted}>
         Secure document storage is unavailable.
         Contact HR for assistance.
        </p>
       )}


      {!documents.length?
       <Empty message="No employment documents available."/>
       :<div className={styles.tableWrap}>
        <table>
         <thead>
          <tr>
           <th>Document type</th>
           <th>Size</th>
           <th>Recorded date</th>
          </tr>
         </thead>
         <tbody>
          {documents.map(item=>(
           <tr key={item.id}>
            <td>{label(item.documentType)}</td>
            <td>{item.byteLength} bytes</td>
            <td>{date(item.createdAt)}</td>
           </tr>
          ))}
         </tbody>
        </table>
       </div>}

      <p className={styles.muted}>
       Documents are restricted to your employee account.
       Contact HR if a required document is unavailable.
      </p>
     </div>
    )}

   </section>

  </main>
 );

}
