'use client';

import {RecordWorkspace,RegisterPages} from '../../admin/RecordWorkspace';
import {useCallback,useEffect,useState} from 'react';

type Action={
 id:string;
 title:string;
 description:string;
 locationId:string;
 priority:string;
 status:string;
 dueAt:string;
 updatedAt:string;
 evidence:string|null;
};

const endpoint='/api/v1/pos/finance/hq-corrective-actions';

async function request<T>(path='',body?:unknown):Promise<T>{
 const response=await fetch(endpoint+path,{
  method:body===undefined?'GET':'POST',
  credentials:'same-origin',
  cache:'no-store',
  ...(body===undefined?{}:{
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify(body)
  })
 });

 const data=await response.json().catch(()=>({}));

 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||`HTTP ${response.status}`
  );
 }

 return data as T;
}

// R10_3D20_MANAGER_WORKSPACE
export default function CorrectiveActionsPage(){
 const [rows,setRows]=useState<Action[]>([]);
 const [evidence,setEvidence]=useState<Record<string,string>>({});
 const [busy,setBusy]=useState(false);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');
 const [filter,setFilter]=useState('ALL');
 const [active,setActive]=useState('');
 const [index,setIndex]=useState(0);

 const load=useCallback(async()=>{
  setLoading(true);
  setError('');

  try{
   // R10_3D21_MANAGER_QUEUE
   const [history,response]=await Promise.all([
    request<Action[]>(),
    fetch('/api/v1/pos/finance/hq-governance-queue',{
     credentials:'same-origin',
     cache:'no-store'
    })
   ]);

   const data=await response.json().catch(()=>({}));

   if(!response.ok){
    throw new Error(
     data.message||'Unable to load outstanding work'
    );
   }

   // R11_E2_CORRECTIVE_ACTION_CONTRACT

   if(!Array.isArray(data.queue)||!Array.isArray(history)){
    throw new Error(
     'Unexpected corrective action response. Reload the workspace.'
    );
   }

   const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

   const validAction=(row:Action)=>
    row!==null&&
    typeof row.id==='string'&&
    uuid.test(row.id)&&
    typeof row.updatedAt==='string'&&
    Number.isFinite(Date.parse(row.updatedAt))&&
    ['OPEN','IN_PROGRESS','COMPLETED'].includes(row.status);

   if(
    !data.queue.every(validAction)||
    !history.every(validAction)
   ){
    setRows([]);
    throw new Error(
     'The server returned an invalid corrective action record. No action can be updated until the record is corrected.'
    );
   }

   const outstanding=data.queue as Action[];

   const completed=history.filter(
    a=>a.status==='COMPLETED'
   );

   const merged=new Map<string,Action>();

   for(const action of [...outstanding,...completed]){
    merged.set(action.id,action);
   }

   setRows(Array.from(merged.values()));
  }catch(e){
   setError(e instanceof Error?e.message:'Unable to load actions');
  }finally{
   setLoading(false);
  }
 },[]);

 useEffect(()=>{void load();},[load]);

 async function advance(row:Action){

  if(busy||loading||error)return;

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(
   !uuid.test(row.id||'')||
   !Number.isFinite(Date.parse(row.updatedAt))
  ){
   setError(
    'Invalid action record. Reload the workspace before continuing.'
   );
   return;
  }

  if(!['OPEN','IN_PROGRESS'].includes(row.status)){
   setError('This action cannot be advanced.');
   return;
  }

  if(
   row.status==='IN_PROGRESS'&&
   (evidence[row.id]||'').trim().length<30
  ){
   setError(
    'Enter at least 30 characters of completion evidence.'
   );
   return;
  }

  setBusy(true);
  setError('');
  setMessage('');

  try{
   const status=row.status==='OPEN'
    ?'IN_PROGRESS':'COMPLETED';

   await request(`/${encodeURIComponent(row.id)}/status`,{
    status,
    expectedUpdatedAt:row.updatedAt,
    evidence:evidence[row.id]||''
   });

   await load();
   setActive('');setMessage('Action progress saved.');
  }catch(e){
   setError(e instanceof Error?e.message:'Update failed');
  }finally{
   setBusy(false);
  }
 }

 const outstanding=rows.filter(r=>r.status!=='COMPLETED');

 const overdue=outstanding.filter(
  r=>new Date(r.dueAt).getTime()<Date.now()
 );

 const visible=rows.filter(r=>
  filter==='ALL'||
  (filter==='OVERDUE'
   ?r.status!=='COMPLETED'&&
    new Date(r.dueAt).getTime()<Date.now()
   :r.status===filter)
 );

 const page=Math.min(index,Math.max(0,Math.ceil(visible.length/12)-1));

 return (
  <main data-wf-u2-page="retail-ops/corrective-actions" className="wf-ui-corrective-actions">
   <div data-wf-u2-heading="true" className="wf-ui-heading">
    <div className="wf-ui-eyebrow">Retail accountability</div>
    <h1 data-wf-u2-title="true">Corrective Actions</h1>
   </div>
   <p><a className="wf-ui-text-link" href="/retail-ops">Back to retail operations</a></p>
   <p>Review assigned corrective work and record completion evidence.</p>

   <div className="wf-ui-metric-grid">
    {[
     ['Loaded actions',rows.length],
     ['Outstanding',outstanding.length],
     ['Overdue',overdue.length],
     ['Loaded completed',rows.length-outstanding.length]
    ].map(([label,value])=>(
     <section className="card" key={label}>
      <div>{label}</div>
      <h2>{value}</h2>
     </section>
    ))}
   </div>

   {error&&<p role="alert" className="wf-ui-feedback">{error}</p>}
   {message&&<p role="status" className="wf-ui-feedback">{message}</p>}

   <div className="wf-ui-toolbar">
    <select aria-label="Action status" value={filter}
     onChange={e=>{setIndex(0);setFilter(e.target.value)}}>
     <option value="ALL">All actions</option>
     <option value="OPEN">Open</option>
     <option value="IN_PROGRESS">In progress</option>
     <option value="OVERDUE">Overdue</option>
     <option value="COMPLETED">Completed</option>
    </select>

    <button disabled={loading||busy}
     onClick={()=>void load()}>
     Refresh
    </button>
   </div>

   {loading&&<p>Loading corrective actions...</p>}

   {!loading&&!error&&visible.length===0&&(
    <p>No actions match the selected filter.</p>
   )}

   {!!visible.length&&<div className="card" style={{overflowX:'auto'}}>
    <table style={{width:'100%',textAlign:'left'}}>
     <thead><tr><th>Action</th><th>Priority</th><th>Status</th><th>Due</th><th>Details</th></tr></thead>
     <tbody>{visible.slice(page*12,page*12+12).map(row=>
      <tr key={row.id}>
       <td style={{paddingBlock:10}}>{row.title}</td>
       <td>{row.priority}</td>
       <td><span className="wf-ui-status" data-status={row.status}>{row.status.replace(/_/g,' ')}</span></td>
       <td>{new Date(row.dueAt).toLocaleString()}
        {row.status!=='COMPLETED'&&new Date(row.dueAt).getTime()<Date.now()&&<strong style={{color:'#b91c1c'}}> · Overdue</strong>}
       </td>
       <td><button type="button" disabled={loading||busy} onClick={()=>setActive(row.id)}>
        {row.status==='COMPLETED'?'View evidence':'Review'}
       </button></td>
      </tr>)}</tbody>
    </table>
    <RegisterPages page={page} count={visible.length} size={12} onPage={setIndex}/>
   </div>}
   {rows.filter(row=>row.id===active).map(row=>(
    <RecordWorkspace key={row.id} compact title={row.title} busy={busy||loading}
     onBack={()=>setActive('')} feedback={error?<p role="alert">{error}</p>:null}>
     <p>{row.description}</p>
     <p>Priority: <strong>{row.priority}</strong></p>
     <p>
      Status: <span
       className="wf-ui-status"
       data-status={row.status}
      >{row.status.replace(/_/g,' ')}</span>
     </p>
     <p>
      Deadline: {new Date(row.dueAt).toLocaleString()}
      {row.status!=='COMPLETED'&&
       new Date(row.dueAt).getTime()<Date.now()&&(
        <strong style={{color:'#b91c1c'}}> — OVERDUE</strong>
       )}
     </p>

     {row.status==='IN_PROGRESS'&&(
      <label>
       Completion evidence · {(evidence[row.id]||'').trim().length} characters (minimum 30)
       <textarea
        rows={4}
        maxLength={4000}
        style={{display:'block',width:'100%'}}
        value={evidence[row.id]||''}
        placeholder="Describe work performed and supporting references."
        onChange={e=>setEvidence(prev=>({
         ...prev,[row.id]:e.target.value
        }))}
       />
      </label>
     )}

     {row.status==='COMPLETED'
      ?<p>Evidence: {row.evidence}</p>
      :<button
        disabled={busy||loading||!!error||
         (row.status==='IN_PROGRESS'&&
          (evidence[row.id]||'').trim().length<30)}
        onClick={()=>void advance(row)}>
        {row.status==='OPEN'?'Start work':'Submit completion'}
       </button>
     }
    </RecordWorkspace>
   ))}
  </main>
 );
}
