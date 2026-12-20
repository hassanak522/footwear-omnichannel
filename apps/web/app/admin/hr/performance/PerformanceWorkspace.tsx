'use client';

import {
 useCallback,useEffect,useState
} from 'react';

import type {FormEvent} from 'react';
import styles from './performance.module.css';

type Row=Record<string,any>;

type Field={
 name:string;
 label:string;
 type?:string;
 min?:number;
 max?:number;
 options?:{value:string;label:string}[];
};

type Operation={
 endpoint:string;
 title:string;
 fields:Field[];
};

const base='/api/v1/hr/performance';

function date(value:any){
 if(!value)return '-';
 return String(value).slice(0,10);
}

function label(value:any){
 return String(value??'-').replace(/_/g,' ');
}

function percentage(value:any){
 if(value===null||value===undefined)return '-';
 return (Number(value)/100).toFixed(2)+'%';
}

function Metric({
 title,value
}:{title:string;value:any}){
 return (
  <div className={styles.metric}>
   <small>{title}</small>
   <strong>{value??'-'}</strong>
  </div>
 );
}

function Empty({message}:{message:string}){
 return <p className={styles.empty}>{message}</p>;
}

export default function PerformanceWorkspace({
 token,
 employeeMode=false
}:{
 token?:string;
 employeeMode?:boolean;
}){

 const [data,setData]=useState<Row|null>(null);
 const [analytics,setAnalytics]=useState<Row|null>(null);
 const [cycleId,setCycleId]=useState('');
 const [employeeId,setEmployeeId]=useState('');
 const [operation,setOperation]=useState<Operation|null>(null);
 const [values,setValues]=useState<Row>({});
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [tab,setTab]=useState('overview');
 const [revision,setRevision]=useState(0);

 const request=useCallback(async(
  path:string,body?:Row,signal?:AbortSignal
 )=>{

  const headers:Record<string,string>={
   Accept:'application/json'
  };

  if(employeeMode)headers['X-Walkify-Employee']='1';
  else if(token)headers.Authorization='Bearer '+token;

  if(body!==undefined){
   headers['Content-Type']='application/json';
  }

  const response=await fetch(base+'/'+path,{
   method:body===undefined?'GET':'POST',
   credentials:'same-origin',
   cache:'no-store',
   headers,
   signal,
   ...(body===undefined?{}:{
    body:JSON.stringify(body)
   })
  });

  const payload=await response.json().catch(()=>null);

  if(!response.ok){
   throw new Error(
    Array.isArray(payload?.message)
     ?payload.message.join('; ')
     :payload?.message||
      'Request failed ('+response.status+')'
   );
  }

  return payload;

 },[token,employeeMode]);

 useEffect(()=>{

  const controller=new AbortController();

  setLoading(true);
  setError('');
  setData(null);
  setAnalytics(null);

  const path='workspace'+(
   cycleId?'?cycleId='+encodeURIComponent(cycleId):''
  );

  async function load(){

   try{

    const result=await request(
     path,undefined,controller.signal
    );

    if(controller.signal.aborted)return;

    if(Boolean(result.employeeWorkspace)!==employeeMode){
     throw new Error(
      'This workspace requires the appropriate account.'
     );
    }

    setData(result);

    if(!employeeMode){

     try{

      const summary=await request(
       'analytics',undefined,controller.signal
      );

      if(!controller.signal.aborted){
       setAnalytics(summary);
      }

     }catch(error){

      if(!controller.signal.aborted){
       setError(
        error instanceof Error
         ?error.message
         :'Analytics unavailable'
       );
      }

     }

    }

   }catch(error){

    if(!controller.signal.aborted){
     setError(
      error instanceof Error
       ?error.message
       :'Performance workspace unavailable'
     );
    }

   }finally{

    if(!controller.signal.aborted){
     setLoading(false);
    }

   }

  }

  void load();

  return ()=>controller.abort();

 },[request,cycleId,employeeMode,revision]);

 const employees:Row[]=data?.employees??[];
 const cycles:Row[]=data?.cycles??[];

 const filter=(items:Row[])=>items.filter(item=>
  !employeeId||item.employeeId===employeeId
 );

 const objectives=filter(data?.objectives??[]);
 const appraisals=filter(data?.appraisals??[]);
 const actions=filter(data?.actions??[]);
 const notifications=filter(data?.notifications??[]);
 const corrections=filter(data?.corrections??[]);

 const employeeName=(id:string)=>{
  const e=employees.find(item=>item.id===id);
  return e?e.employeeNumber+' - '+e.fullName:'Employee';
 };

 const cycleName=(id:string)=>{
  const c=cycles.find(item=>item.id===id);
  return c?c.code+' - '+c.title:'Review cycle';
 };

 const selectedCycle=cycles.find(item=>item.id===cycleId);

 const cycleOpen=(id:string)=>
  cycles.some(c=>c.id===id&&c.status==='OPEN');

 const employeeOptions=employees
  .filter(e=>['ACTIVE','PROBATION'].includes(e.status))
  .map(e=>({
   value:e.id,
   label:employeeName(e.id)
  }));

 const cycleOptions=cycles
  .filter(c=>c.status==='OPEN')
  .map(c=>({
   value:c.id,
   label:c.code+' - '+c.title
  }));

 const cycleField:Field={
  name:'cycleId',
  label:'Review cycle',
  options:cycleOptions
 };

 const employeeField:Field={
  name:'employeeId',
  label:'Employee',
  options:employeeOptions
 };

 function open(
  endpoint:string,
  title:string,
  fields:Field[],
  initial:Row={}
 ){

  setError('');
  setNotice('');
  setOperation({endpoint,title,fields});

  setValues(initial);

 }

 function createCycle(){

  open('cycles','Create review cycle',[
   {name:'code',label:'Cycle code'},
   {name:'title',label:'Cycle title'},
   {name:'startsOn',label:'Start date',type:'date'},
   {name:'endsOn',label:'End date',type:'date'}
  ]);

 }

 function assignObjective(){

  open('objectives','Assign employee objective',[
   cycleField,
   employeeField,
   {name:'title',label:'Objective title'},
   {name:'description',label:'Description',type:'textarea'},
   {name:'targetMeasure',label:'Measurable target',type:'textarea'},
   {
    name:'weightBasisPoints',
    label:'Weight (%)',
    type:'percentage',
    min:0.01,max:100
   }
  ],{
   cycleId:cycleId||'',
   employeeId:employeeId||''
  });

 }

 function assess(o:Row){

  open('assessments','Assess: '+o.title,[
   {
    name:'rating',label:'Rating (1-5)',
    type:'number',min:1,max:5
   },
   {name:'evidence',label:'Assessment evidence',type:'textarea'},
   {name:'remarks',label:'Manager remarks',type:'textarea'}
  ],{objectiveId:o.id});

 }

 function finalize(){

  open('appraisals','Finalize employee appraisal',[
   cycleField,
   employeeField,
   {name:'strengths',label:'Strengths',type:'textarea'},
   {
    name:'improvementAreas',
    label:'Improvement areas',type:'textarea'
   },
   {
    name:'developmentPlan',
    label:'Development plan',type:'textarea'
   }
  ],{
   cycleId:cycleId||'',
   employeeId:employeeId||''
  });

 }

 function acknowledge(p:Row){

  open('acknowledgements','Acknowledge appraisal',[
   {
    name:'feedback',
    label:'Your feedback',
    type:'textarea'
   }
  ],{appraisalId:p.id});

 }

 function assignDevelopment(p:Row){

  open('development-actions','Assign development action',[
   {name:'title',label:'Development action'},
   {
    name:'successMeasure',
    label:'Success criteria',type:'textarea'
   },
   {name:'dueOn',label:'Due date',type:'date'}
  ],{appraisalId:p.id});

 }

 function complete(d:Row){

  open('development-completions','Complete: '+d.title,[
   {
    name:'evidence',
    label:'Completion evidence',type:'textarea'
   }
  ],{actionId:d.id});

 }

 function closeCycle(){

  open('cycle-closures','Close performance cycle',[
   cycleField,
   {name:'reason',label:'Closure reason',type:'textarea'}
  ],{cycleId:cycleId||''});

 }

 function requestCorrection(p:Row){

  const available=objectives.filter(o=>
   o.employeeId===p.employeeId&&
   o.cycleId===p.cycleId&&
   o.rating!==null&&
   o.rating!==undefined
  );

  open('correction-requests','Request appraisal correction',[
   {
    name:'objectiveId',
    label:'Objective requiring correction',
    options:available.map(o=>({
     value:o.id,
     label:o.title+' - current rating '+o.rating+'/5'
    }))
   },
   {
    name:'proposedRating',
    label:'Proposed rating (1-5)',
    type:'number',min:1,max:5
   },
   {
    name:'reason',
    label:'Correction reason',
    type:'textarea'
   },
   {
    name:'evidence',
    label:'Supporting evidence',
    type:'textarea'
   }
  ],{appraisalId:p.id});

 }

 function decideCorrection(c:Row,decision:string){

  open(
   'correction-decisions',
   decision==='APPROVED'
    ?'Approve correction'
    :'Reject correction',
   [
    {
     name:'reason',
     label:'Independent decision rationale',
     type:'textarea'
    }
   ],
   {requestId:c.id,decision}
  );

 }

 function acknowledgeCorrection(c:Row){

  open(
   'correction-acknowledgements',
   'Acknowledge revised appraisal',
   [
    {
     name:'feedback',
     label:'Feedback on revised result',
     type:'textarea'
    }
   ],
   {decisionId:c.decisionId}
  );

 }

 async function submit(event:FormEvent){

  event.preventDefault();

  if(!operation||busy)return;

  if(!window.confirm(
   'Submit this performance record? Recorded entries cannot be edited directly.'
  ))return;

  setBusy(true);
  setError('');
  setNotice('');

  try{

   const payload={...values};

   for(const field of operation.fields){

    if(
     field.type==='number'||
     field.type==='percentage'
    ){

     const n=Number(payload[field.name]);

     if(!Number.isFinite(n)||
        n<(field.min??0)||
        n>(field.max??10000)){
      throw new Error('Invalid '+field.label);
     }

     payload[field.name]=
      field.type==='percentage'
       ?Math.round(n*100)
       :n;

    }else if(
     typeof payload[field.name]!=='string'||
     !payload[field.name].trim()
    ){
     throw new Error('Complete '+field.label);
    }

   }

   await request(operation.endpoint,payload);

   setOperation(null);
   setValues({});
   setNotice('Performance record successfully recorded.');
   setRevision(v=>v+1);

  }catch(error){

   setError(
    error instanceof Error
     ?error.message
     :'Operation failed'
   );

  }finally{

   setBusy(false);

  }

 }

 const tabs=[
  ['overview','Overview'],
  ['objectives','Objectives'],
  ['appraisals','Appraisals'],
  ['development','Development'],
  ['corrections','Corrections'],
  ['notifications','Notifications'],
  ...(!employeeMode?[['analytics','HR analytics']]:[])
 ];

 return (

  <div className={styles.workspace}>

   <header className={styles.header}>

    <div>

     <small>WALKIFY HUMAN RESOURCES</small>

     <h1>
      {employeeMode
       ?'My performance'
       :'Performance management'}
     </h1>

     <p>
      Objectives, appraisals, development and
      outstanding performance actions.
     </p>

    </div>

    <button
     disabled={loading||busy}
     onClick={()=>setRevision(v=>v+1)}
    >
     Refresh
    </button>

   </header>

   {error&&(
    <div role="alert" className={styles.error}>
     {error}
    </div>
   )}

   {notice&&(
    <div role="status" className={styles.notice}>
     {notice}
    </div>
   )}

   {loading&&<p>Loading performance records...</p>}

   {!loading&&!data&&(
    <Empty message="No authorized performance workspace available."/>
   )}

   {data&&(
    <>

     <div className={styles.filters}>

      <label>
       Review cycle

       <select
        value={cycleId}
        disabled={busy}
        onChange={e=>{
         setCycleId(e.target.value);
         setOperation(null);
        }}
       >
        <option value="">All review cycles</option>

        {cycles.map(c=>(
         <option key={c.id} value={c.id}>
          {c.code} - {c.title} ({c.status})
         </option>
        ))}

       </select>

      </label>

      {!employeeMode&&(
       <label>
        Employee

        <select
         value={employeeId}
         disabled={busy}
         onChange={e=>{
          setEmployeeId(e.target.value);
          setOperation(null);
         }}
        >
         <option value="">All authorized employees</option>

         {employees.map(e=>(
          <option key={e.id} value={e.id}>
           {employeeName(e.id)}
          </option>
         ))}

        </select>

       </label>
      )}

     </div>

     <nav className={styles.tabs}>

      {tabs.map(([key,title])=>(
       <button
        key={key}
        className={
         tab===key?styles.active:styles.tab
        }
        onClick={()=>setTab(key)}
       >
        {title}

        {key==='notifications'&&
         ' ('+notifications.length+')'}
       </button>
      ))}

     </nav>

     {!employeeMode&&data.canManage&&(
      <div className={styles.toolbar}>

       {data.canConfigure&&(
        <button onClick={createCycle} disabled={busy}>
         Create cycle
        </button>
       )}

       <button
        onClick={assignObjective}
        disabled={busy||!cycleOptions.length}
       >
        Assign objective
       </button>

       {data.canFinalize&&(
        <button
         onClick={finalize}
         disabled={busy||!cycleOptions.length}
        >
         Finalize appraisal
        </button>
       )}

       {data.canConfigure&&(
        <button
         className={styles.secondary}
         onClick={closeCycle}
         disabled={busy||!cycleOptions.length}
        >
         Close cycle
        </button>
       )}

      </div>
     )}

     {operation&&(

      <form
       className={styles.form}
       onSubmit={submit}
      >

       <h2>{operation.title}</h2>

       {operation.endpoint==='acknowledgements'&&(
        <p>
         Acknowledgement confirms receipt of your
         appraisal, not necessarily agreement.
        </p>
       )}

       {operation.endpoint==='appraisals'&&(
        <p>
         All objectives must be assessed and
         their combined weights must equal 100%.
        </p>
       )}

       {operation.fields.map(field=>(
        <label key={field.name}>

         {field.label}

         {field.options?(
          <select
           required
           disabled={busy}
           value={values[field.name]??''}
           onChange={e=>setValues(v=>({
            ...v,[field.name]:e.target.value
           }))}
          >

           <option value="">Select...</option>

           {field.options.map(option=>(
            <option
             key={option.value}
             value={option.value}
            >
             {option.label}
            </option>
           ))}

          </select>
         ):field.type==='textarea'?(
          <textarea
           required
           rows={4}
           maxLength={4000}
           disabled={busy}
           value={values[field.name]??''}
           onChange={e=>setValues(v=>({
            ...v,[field.name]:e.target.value
           }))}
          />
         ):(
          <input
           required
           disabled={busy}
           type={
            field.type==='percentage'
             ?'number'
             :field.type||'text'
           }
           min={field.min}
           max={field.max}
           step={
            field.type==='percentage'
             ?'0.01'
             :field.type==='number'?'1':undefined
           }
           value={values[field.name]??''}
           onChange={e=>setValues(v=>({
            ...v,[field.name]:e.target.value
           }))}
          />
         )}

        </label>
       ))}

       <div className={styles.toolbar}>

        <button type="submit" disabled={busy}>
         {busy?'Recording...':'Submit record'}
        </button>

        <button
         type="button"
         className={styles.secondary}
         disabled={busy}
         onClick={()=>setOperation(null)}
        >
         Cancel
        </button>

       </div>

      </form>

     )}

     {tab==='overview'&&(
      <>

       <div className={styles.metrics}>

        <Metric
         title="Assigned objectives"
         value={objectives.length}
        />

        <Metric
         title="Finalized appraisals"
         value={appraisals.length}
        />

        <Metric
         title="Awaiting acknowledgement"
         value={appraisals.filter(
          p=>!p.acknowledgementId
         ).length}
        />

        <Metric
         title="Open development actions"
         value={actions.filter(
          d=>d.status!=='COMPLETED'
         ).length}
        />

        <Metric
         title="Overdue actions"
         value={actions.filter(
          d=>d.status==='OVERDUE'
         ).length}
        />

        <Metric
         title="Outstanding notifications"
         value={notifications.length}
        />

       </div>

       <h2>Review cycles</h2>

       {!cycles.length&&(
        <Empty message="No review cycles available."/>
       )}

       <div className={styles.cards}>

        {cycles.filter(c=>
         !cycleId||c.id===cycleId
        ).map(c=>(
         <article key={c.id} className={styles.card}>

          <span className={styles.status}>
           {c.status}
          </span>

          <h3>{c.title}</h3>

          <p>{c.code}</p>

          <p>
           {date(c.startsOn)} to {date(c.endsOn)}
          </p>

          <button onClick={()=>{
           setCycleId(c.id);
           setTab('objectives');
          }}>
           View objectives
          </button>

         </article>
        ))}

       </div>

      </>
     )}

     {tab==='objectives'&&(
      <>

       <h2>Performance objectives</h2>

       {selectedCycle&&(
        <p>
         {selectedCycle.title} - {selectedCycle.status}
        </p>
       )}

       {!objectives.length&&(
        <Empty message="No objectives match your selection."/>
       )}

       <div className={styles.cards}>

        {objectives.map(o=>(
         <article key={o.id} className={styles.card}>

          <span className={styles.status}>
           {label(o.assessmentStatus)}
          </span>

          <h3>{o.title}</h3>

          {!employeeMode&&(
           <p>{employeeName(o.employeeId)}</p>
          )}

          <small>{cycleName(o.cycleId)}</small>

          <p>{o.description}</p>

          <dl>
           <dt>Measurable target</dt>
           <dd>{o.targetMeasure}</dd>

           <dt>Objective weight</dt>
           <dd>{percentage(o.weightBasisPoints)}</dd>

           <dt>Assessment rating</dt>
           <dd>
            {o.rating===null||o.rating===undefined
             ?'Not available'
             :o.rating+' / 5'}
           </dd>

           {o.originalRating!==null&&
            o.originalRating!==undefined&&
            o.originalRating!==o.rating&&(
             <>
              <dt>Original assessment rating</dt>
              <dd>{o.originalRating} / 5</dd>
             </>
           )}
          </dl>

          {!employeeMode&&
           data.canManage&&
           o.assessmentStatus==='PENDING'&&
           cycleOpen(o.cycleId)&&(
            <button onClick={()=>assess(o)} disabled={busy}>
             Record assessment
            </button>
           )}

         </article>
        ))}

       </div>

      </>
     )}

     {tab==='appraisals'&&(
      <>

       <h2>Finalized appraisals</h2>

       {!appraisals.length&&(
        <Empty message="No finalized appraisals available."/>
       )}

       <div className={styles.cards}>

        {appraisals.map(p=>(
         <article key={p.id} className={styles.card}>

          <span className={styles.status}>
           {label(p.acknowledgementStatus)}
          </span>

          <h3>{cycleName(p.cycleId)}</h3>

          {!employeeMode&&(
           <p>{employeeName(p.employeeId)}</p>
          )}

          <div className={styles.score}>
           {percentage(
            p.effectiveScoreBasisPoints??
            p.weightedScoreBasisPoints
           )}
          </div>

          {Number(p.approvedCorrections)>0&&(
           <p>
            Original score: {
             percentage(p.weightedScoreBasisPoints)
            }
            {' - '}
            Approved corrections: {p.approvedCorrections}
           </p>
          )}

          {Number(p.pendingCorrectionAcknowledgements)>0&&(
           <p>
            Revised results awaiting acknowledgement:
            {' '}{p.pendingCorrectionAcknowledgements}
           </p>
          )}

          <small>Finalized {date(p.createdAt)}</small>

          <dl>

           <dt>Strengths</dt>
           <dd>{p.strengths}</dd>

           <dt>Improvement areas</dt>
           <dd>{p.improvementAreas}</dd>

           <dt>Development plan</dt>
           <dd>{p.developmentPlan}</dd>

           <dt>Employee feedback</dt>
           <dd>
            {p.employeeFeedback||'Awaiting acknowledgement'}
           </dd>

          </dl>

          {data.canRequestCorrection&&(
           <button
            disabled={
             busy||
             corrections.some(c=>
              c.appraisalId===p.id&&
              c.status==='PENDING'
             )||
             !objectives.some(o=>
              o.employeeId===p.employeeId&&
              o.cycleId===p.cycleId&&
              o.rating!==null&&
              o.rating!==undefined
             )
            }
            onClick={()=>requestCorrection(p)}
           >
            Request correction
           </button>
          )}

          {employeeMode&&!p.acknowledgementId&&(
           <button
            onClick={()=>acknowledge(p)}
            disabled={busy}
           >
            Acknowledge appraisal
           </button>
          )}

          {!employeeMode&&data.canFinalize&&(
           <button
            onClick={()=>assignDevelopment(p)}
            disabled={busy}
           >
            Assign development action
           </button>
          )}

         </article>
        ))}

       </div>

      </>
     )}

     {tab==='development'&&(
      <>

       <h2>Development action register</h2>

       {!actions.length&&(
        <Empty message="No development actions available."/>
       )}

       <div className={styles.cards}>

        {actions.map(d=>(
         <article key={d.id} className={styles.card}>

          <span className={
           d.status==='OVERDUE'
            ?styles.overdue
            :styles.status
          }>
           {label(d.status)}
          </span>

          <h3>{d.title}</h3>

          {!employeeMode&&(
           <p>{employeeName(d.employeeId)}</p>
          )}

          <dl>

           <dt>Success criteria</dt>
           <dd>{d.successMeasure}</dd>

           <dt>Due date</dt>
           <dd>{date(d.dueOn)}</dd>

           {d.completionId&&(
            <>
             <dt>Completed</dt>
             <dd>{date(d.completedAt)}</dd>

             <dt>Completion evidence</dt>
             <dd>{d.completionEvidence}</dd>
            </>
           )}

          </dl>

          {!employeeMode&&
           data.canFinalize&&
           !d.completionId&&(
            <button
             onClick={()=>complete(d)}
             disabled={busy}
            >
             Record completion
            </button>
           )}

         </article>
        ))}

       </div>

      </>
     )}

     {tab==='corrections'&&(
      <>

       <h2>Performance correction register</h2>

       <p>
        Original records remain unchanged.
        Approved rating corrections determine the
        effective appraisal score. Acknowledgement
        confirms receipt, not agreement.
       </p>

       {!corrections.length&&(
        <Empty message="No performance corrections available."/>
       )}

       <div className={styles.cards}>

        {corrections.map(c=>(
         <article key={c.id} className={styles.card}>

          <span className={styles.status}>
           {label(c.status)}
          </span>

          <h3>{c.objectiveTitle}</h3>

          {!employeeMode&&(
           <p>{employeeName(c.employeeId)}</p>
          )}

          <small>{cycleName(c.cycleId)}</small>

          <dl>

           <dt>Previous rating</dt>
           <dd>{c.previousRating} / 5</dd>

           <dt>Proposed rating</dt>
           <dd>{c.proposedRating} / 5</dd>

           <dt>Correction reason</dt>
           <dd>{c.reason}</dd>

           <dt>Supporting evidence</dt>
           <dd>{c.evidence}</dd>

           <dt>Requested</dt>
           <dd>{date(c.createdAt)}</dd>

           {c.decision&&(
            <>
             <dt>Decision</dt>
             <dd>{label(c.decision)}</dd>

             <dt>Decision rationale</dt>
             <dd>{c.decisionReason}</dd>

             <dt>Decision date</dt>
             <dd>{date(c.decidedAt)}</dd>
            </>
           )}

           {c.acknowledgementId&&(
            <>
             <dt>Employee acknowledgement</dt>
             <dd>{c.acknowledgementFeedback}</dd>

             <dt>Acknowledged</dt>
             <dd>{date(c.acknowledgedAt)}</dd>
            </>
           )}

          </dl>

          {data.canDecideCorrection&&
           c.status==='PENDING'&&
           c.requestedById!==data.actorId&&(
            <div className={styles.toolbar}>

             <button
              disabled={busy}
              onClick={()=>decideCorrection(c,'APPROVED')}
             >
              Approve correction
             </button>

             <button
              disabled={busy}
              className={styles.secondary}
              onClick={()=>decideCorrection(c,'REJECTED')}
             >
              Reject correction
             </button>

            </div>
           )}

          {data.canDecideCorrection&&
           c.status==='PENDING'&&
           c.requestedById===data.actorId&&(
            <p>
             An independent administrator must
             decide this request.
            </p>
           )}

          {employeeMode&&
           c.status==='AWAITING_ACKNOWLEDGEMENT'&&(
            <button
             disabled={busy}
             onClick={()=>acknowledgeCorrection(c)}
            >
             Acknowledge revised appraisal
            </button>
           )}

         </article>
        ))}

       </div>

      </>
     )}

     {tab==='notifications'&&(
      <>

       <h2>Outstanding actions</h2>

       <p>
        Notifications reflect current performance
        records and clear when the relevant action
        is completed.
       </p>

       {!notifications.length&&(
        <Empty message="No outstanding performance notifications."/>
       )}

       {notifications.map(n=>(
        <article
         className={styles.notification}
         key={n.type+'-'+n.id}
        >

         <strong>{label(n.type)}</strong>

         <p>{n.message}</p>

         {!employeeMode&&(
          <small>{employeeName(n.employeeId)}</small>
         )}

         <div>
          <button onClick={()=>setTab(
           String(n.type).startsWith('CORRECTION_')
            ?'corrections'
            :n.type==='ASSESSMENT_PENDING'
            ?'objectives'
            :n.type==='DEVELOPMENT_OVERDUE'
             ?'development'
             :'appraisals'
          )}>
           Open relevant records
          </button>
         </div>

        </article>
       ))}

      </>
     )}

     {tab==='analytics'&&!employeeMode&&(
      <>

       <h2>HR management analytics</h2>

       <p>
        All authorized employees and recorded
        review cycles. These totals are independent
        of the workspace filters above.
       </p>

       {!analytics?(
        <Empty message="HR analytics unavailable."/>
       ):(
        <>

         <div className={styles.metrics}>

          <Metric
           title="Total employee records"
           value={analytics.totalEmployees}
          />

          <Metric
           title="Active and probationary"
           value={analytics.activeEmployees}
          />

          <Metric
           title="Linked user accounts"
           value={analytics.linkedAccounts}
          />

          <Metric
           title="Pending leave applications"
           value={analytics.pendingLeave}
          />

          <Metric
           title="Pending assessments"
           value={analytics.performance?.pendingAssessments}
          />

          <Metric
           title="Finalized appraisals"
           value={analytics.appraisals?.finalized}
          />

          <Metric
           title="Average effective appraisal score"
           value={percentage(
            analytics.appraisals?.averageScoreBasisPoints
           )}
          />

          <Metric
           title="Average original appraisal score"
           value={percentage(
            analytics.appraisals?.averageOriginalScoreBasisPoints
           )}
          />

          <Metric
           title="Approved performance corrections"
           value={analytics.appraisals?.approvedCorrections}
          />

          <Metric
           title="Pending revised acknowledgements"
           value={
            analytics.appraisals?.pendingCorrectionAcknowledgements
           }
          />

          <Metric
           title="Pending acknowledgements"
           value={analytics.appraisals?.pendingAcknowledgements}
          />

          <Metric
           title="Development actions assigned"
           value={analytics.development?.assigned}
          />

          <Metric
           title="Development actions completed"
           value={analytics.development?.completed}
          />

          <Metric
           title="Overdue development actions"
           value={analytics.development?.overdue}
          />

         </div>

         {[
          ['Employment status',analytics.byStatus],
          ['Workplace distribution',analytics.byLocation],
          ['Department distribution',analytics.byDepartment]
         ].map(([title,distribution])=>(
          <section
           className={styles.form}
           key={String(title)}
          >

           <h3>{String(title)}</h3>

           {Object.entries(
            distribution??{}
           ).map(([key,value])=>(
            <div className={styles.barRow} key={key}>

             <span>{label(key)}</span>

             <div className={styles.barTrack}>
              <div
               className={styles.barFill}
               style={{
                width:Math.min(
                 100,
                 Number(value)/
                  Math.max(
                   1,
                   Number(analytics.totalEmployees)
                  )*100
                )+'%'
               }}
              />
             </div>

             <strong>{String(value)}</strong>

            </div>
           ))}

          </section>
         ))}

         <small>
          Generated: {String(analytics.generatedAt??'-')}
         </small>

        </>
       )}

      </>
     )}

    </>
   )}

  </div>

 );

}
