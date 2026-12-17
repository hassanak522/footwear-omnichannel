'use client';

import {useEffect,useState} from 'react';
const API='/api/v1';
type Row=Record<string,any>;
const today=()=>new Date().toISOString().slice(0,10);
const cell=(v:unknown)=>'"'+String(v??'').replace(/^[\s]*[=+@\-]/,"'").replace(/"/g,'""')+'"';
export default function FinanceControls(){
 const[email,setEmail]=useState(''),[password,setPassword]=useState(''),[token,setToken]=useState('');
 const[locations,setLocations]=useState<Row[]>([]),[location,setLocation]=useState('');
 const[from,setFrom]=useState(today()),[to,setTo]=useState(today());
 const[dashboard,setDashboard]=useState<Row|null>(null),[movements,setMovements]=useState<Row[]>([]),[batches,setBatches]=useState<Row[]>([]),[journals,setJournals]=useState<Row[]>([]);
 const[shiftId,setShiftId]=useState(''),[movementType,setMovementType]=useState('CASH_OUT'),[amount,setAmount]=useState(''),[reason,setReason]=useState('');
 const[externalKey,setExternalKey]=useState(''),[description,setDescription]=useState(''),[sourceType,setSourceType]=useState('MANUAL'),[lines,setLines]=useState('[{"accountCode":"CASH","debit":100,"credit":0},{"accountCode":"OWNER_EQUITY","debit":0,"credit":100}]');
 const[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 async function req(path:string,method='GET',body?:unknown,t=token){const r=await fetch(API+path,{method,credentials:'same-origin',headers:{'Content-Type':'application/json',},body:body===undefined?undefined:JSON.stringify(body)});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(Array.isArray(d.message)?d.message.join('; '):d.message||'HTTP '+r.status);return d;}
 async function run(f:()=>Promise<void>){setBusy(true);setMessage('');try{await f()}catch(e){setMessage(String(e))}finally{setBusy(false)}}
 useEffect(()=>{let active=true;
  (async()=>{try{
   const r=await fetch('/api/admin-session/status',{credentials:'same-origin',cache:'no-store'});
   const session=await r.json();
   if(!session.sessionPresent){window.location.replace('/admin/finance-login?next='+encodeURIComponent(window.location.pathname));return;}
   const ls=await req('/retail-ops/locations','GET',undefined,'session');
   if(active){setToken('session');setLocations(ls);setLocation(ls[0]?.id||'');}
  }catch(e){if(active)setMessage('Unable to initialize session: '+String(e));}})();
  return ()=>{active=false};
 },[]);

 async function refresh(){if(!location)return;await run(async()=>{const q='locationId='+encodeURIComponent(location),period=q+'&from='+encodeURIComponent(from)+'&to='+encodeURIComponent(to);const [d,m,b,j]=await Promise.all([req('/finance-management/dashboard?'+period),req('/drawer-movements?'+q),req('/settlements?'+q),req('/finance-management/journals?'+q)]);setDashboard(d);setMovements(m);setBatches(b);setJournals(j);});}
 async function createMovement(){await run(async()=>{await req('/drawer-movements','POST',{shiftId,type:movementType,amount:Number(amount),reason});setMessage('Movement submitted. Refresh to view.');});}
 async function reviewMovement(id:string,status:'APPROVED'|'REJECTED'){const note=window.prompt('Manager review note');if(!note)return;await run(async()=>{await req('/drawer-movements/'+id+'/review','PATCH',{status,note});setMessage('Decision recorded; refresh.');});}
 async function createJournal(){await run(async()=>{await req('/finance-management/journals','POST',{locationId:location,externalKey,description,sourceType,lines:JSON.parse(lines)});setMessage('Balanced manual journal posted. Refresh to view.');});}
 async function reverseJournal(id:string){const reason=window.prompt('Reason for reversal (journal is excluded from posted balances)');if(!reason)return;await run(async()=>{await req('/finance-management/journals/'+id+'/reverse','POST',{reason});setMessage('Journal reversed; refresh.');});}
 function exportCsv(){if(!dashboard)return;const keys=['accountCode','debit','credit','netDebit'];const data=[keys.map(cell).join(','),...(dashboard.accountBalances||[]).map((r:Row)=>keys.map(k=>cell(r[k])).join(','))].join('\r\n');const blob=new Blob(['\ufeff'+data],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`walkify-manual-ledger-${from}-${to}.csv`;a.click();URL.revokeObjectURL(url);}
 const panel:React.CSSProperties={border:'1px solid #dbe3ed',padding:20,borderRadius:12,margin:'18px 0',background:'#fff'};
 const input:React.CSSProperties={padding:8,margin:4,maxWidth:'100%'};
 return <main data-wf-u2-page="admin/finance-controls" style={{maxWidth:1180,margin:'0 auto',padding:'28px 20px 48px',fontFamily:'system-ui'}}>

<header data-wf-u2-heading="true" style={{marginBottom:20}}>
  <div style={{
    color:"#ef3321",
    fontSize:12,
    fontWeight:700,
    letterSpacing:1
  }}>
    WALKIFY / FINANCE
  </div>
  <h1 data-wf-u2-title="true" style={{
    color:"#104c72",
    fontSize:28,
    margin:"8px 0"
  }}>
    Advanced Accounting
  </h1>
  <p style={{
    color:"#64748b",
    fontSize:14
  }}>
    Manage cash movements, settlement records
    and manual accounting entries.
  </p>
</header><p>Imported settlements are not bank confirmation. Manual journals are separate from operational POS records; never double-count them as automatically posted sales.</p>
 {!token?<p role="status">Loading your HQ session. If this persists, return to <a href="/admin/finance-login">finance sign in</a>.</p>:<>
 <section data-wf-u2-panel="true" style={panel}><h2 style={{color:"#104c72"}}>Branch and Reporting Period</h2><select style={input} value={location} onChange={e=>setLocation(e.target.value)}>{locations.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select><label>From UTC <input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>To UTC <input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label><button disabled={busy} onClick={()=>void refresh()}>View Accounting Records</button></section>
 {dashboard&&<section data-wf-u2-panel="true" style={panel}><h2 style={{color:"#104c72"}}>Financial Overview</h2>
<div style={{
  display:"grid",
  gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,190px),1fr))",
  gap:12,
  marginBottom:20
}}>
  {[
    ["Approved Cash Adjustments",dashboard.approvedCashAdjustment],
    ["Pending Cash Movements",dashboard.pendingMovementTotal],
    ["Settlement Gross",dashboard.statementGross],
    ["Settlement Net",dashboard.statementNet],
    ["Settlement Fees",dashboard.statementFees]
  ].map(([label,value])=>(
    <div key={String(label)} style={{
      border:"1px solid #e2e8f0",
      borderRadius:10,
      padding:15,
      background:"#f8fafc"
    }}>
      <div style={{
        fontSize:12,
        color:"#64748b",
        marginBottom:9
      }}>
        {label}
      </div>
      <div style={{
        fontSize:20,
        fontWeight:700,
        color:"#104c72",
        overflowWrap:"anywhere"
      }}>
        {value===null||value===undefined
          ?"—"
          :String(value)}
      </div>
    </div>
  ))}
</div>
<details style={{marginBottom:18}}>
  <summary style={{
    cursor:"pointer",
    fontWeight:600
  }}>
    Additional Accounting Metrics
  </summary>
  <div style={{
    display:"grid",
    gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",
    gap:12,
    marginTop:14
  }}>
    {[
      ["Cash Movement Counts",dashboard.movementCounts],
      ["Exception Counts",dashboard.exceptionCounts],
      ["Settlement Batches",dashboard.settlementBatches],
      ["Settlement Matches",dashboard.matchCounts],
      ["Journal Summary",dashboard.journals]
    ].map(([label,value])=>(
      <div key={String(label)} style={{
        padding:12,
        border:"1px solid #e2e8f0",
        borderRadius:8
      }}>
        <strong style={{fontSize:13}}>{label}</strong>
        <pre style={{
          whiteSpace:"pre-wrap",
          overflowWrap:"anywhere",
          fontSize:12
        }}>
          {JSON.stringify(value??"—",null,2)}
        </pre>
      </div>
    ))}
  </div>
</details>
<h3>Manual Ledger Balances</h3><button onClick={exportCsv}>Export balances CSV</button><div data-wf-u2-tablewrap="true"><table data-wf-u2-table="true" style={{width:'100%'}}><thead><tr><th>Account</th><th>Debit</th><th>Credit</th><th>Net debit</th></tr></thead><tbody>{(dashboard.accountBalances||[]).map((r:Row)=><tr key={r.accountCode}><td>{r.accountCode}</td><td>{r.debit}</td><td>{r.credit}</td><td>{r.netDebit}</td></tr>)}</tbody></table></div></section>}
 <section data-wf-u2-panel="true" style={panel}><h2 style={{color:"#104c72"}}>Cash Movements</h2><p>Register a movement for an open shift. Manager approval is required.</p><input style={input} placeholder="Shift UUID" value={shiftId} onChange={e=>setShiftId(e.target.value)}/><select style={input} value={movementType} onChange={e=>setMovementType(e.target.value)}>{['CASH_IN','CASH_OUT','PETTY_CASH','CASH_REFUND','BANK_DEPOSIT'].map(t=><option key={t}>{t}</option>)}</select><input style={input} type="number" min="0.01" step="0.01" placeholder="Amount" value={amount} onChange={e=>setAmount(e.target.value)}/><input style={input} placeholder="Reason" value={reason} onChange={e=>setReason(e.target.value)}/><button disabled={busy} onClick={()=>void createMovement()}>Submit movement</button><div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}><table data-wf-u2-table="true" style={{width:'100%'}}><thead><tr><th>Type</th><th>Amount</th><th>Status</th><th>Reason</th><th>Review</th></tr></thead><tbody>{movements.map(m=><tr key={m.id}><td>{m.type}</td><td>{m.amount}</td><td>{m.status}</td><td>{m.reason}</td><td>{m.status==='PENDING'&&<><button onClick={()=>void reviewMovement(m.id,'APPROVED')}>Approve</button><button onClick={()=>void reviewMovement(m.id,'REJECTED')}>Reject</button></>}</td></tr>)}</tbody></table></div></section>
 <section data-wf-u2-panel="true" style={panel}><h2 style={{color:"#104c72"}}>Settlement Records</h2><p>Import and match operations remain available through Milestone 38 APIs.</p><div data-wf-u2-tablewrap="true"><table data-wf-u2-table="true" style={{width:'100%'}}><thead><tr><th>Provider</th><th>Reference</th><th>Statement date</th><th>Entries</th></tr></thead><tbody>{batches.map(b=><tr key={b.id}><td>{b.provider}</td><td>{b.statementReference}</td><td>{String(b.statementDate).slice(0,10)}</td><td>{b._count?.entries}</td></tr>)}</tbody></table></div></section>
 <details style={panel}>
  <summary style={{
    color:"#104c72",
    fontSize:18,
    fontWeight:700,
    cursor:"pointer"
  }}>
    Manual Journal Posting and Reversals
  </summary>
  <div style={{marginTop:16}}><p>Manager-entered ledger only. Posting a journal does not move cash, stock, or bank funds.</p><input style={input} placeholder="Unique journal key" value={externalKey} onChange={e=>setExternalKey(e.target.value)}/><input style={input} placeholder="Description" value={description} onChange={e=>setDescription(e.target.value)}/><input style={input} placeholder="Source type" value={sourceType} onChange={e=>setSourceType(e.target.value)}/><p>Journal lines (JSON)</p><textarea rows={5} style={{width:'100%'}} value={lines} onChange={e=>setLines(e.target.value)}/><button disabled={busy} onClick={()=>void createJournal()}>Post balanced journal</button><h3>Journal history</h3><div data-wf-u2-tablewrap="true"><table data-wf-u2-table="true" style={{width:'100%'}}><thead><tr><th>Key</th><th>Description</th><th>Status</th><th>Action</th></tr></thead><tbody>{journals.map(j=><tr key={j.id}><td>{j.externalKey}</td><td>{j.description}</td><td>{j.status}</td><td>{j.status==='POSTED'&&<button onClick={()=>void reverseJournal(j.id)}>Reverse</button>}</td></tr>)}</tbody></table></div>
  </div>
</details>
 </>}{message&&<p role="status">{message}</p>}</main>;
}
