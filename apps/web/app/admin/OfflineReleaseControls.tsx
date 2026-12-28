'use client';

import {useEffect,useState} from 'react';
import type {CSSProperties} from 'react';

type Values=Record<string,string|null>;
type Device={
 id:string;code:string;location:{code:string;name:string};cashiers:number;managers:number;
 eligibleRows:number;outstanding:number;blockers:string[];ready:boolean;policyVersion:number;singleOperatorId:string|null;authorizationCurrent:boolean;
 policy:{enabled:boolean;maxUnits:number;maxPkr:number;reviewReference:string;authorizedAt:string}|null;
};
type Model={version:number;pending:boolean;enabled:boolean;canOwnerAuthorize:boolean;devices:Device[];eligibleDevices:number};
const flag='POS_OFFLINE_AUTHORIZATION_ENABLED';
const path='/api/v1/enterprise-configuration/runtime-settings';
const card:CSSProperties={background:'#fff',border:'1px solid #dce4eb',borderRadius:12,padding:18,marginBottom:14};
const field:CSSProperties={display:'block',width:'100%',padding:8,border:'1px solid #cbd5e1',borderRadius:6,boxSizing:'border-box'};
async function request(suffix:string,body?:unknown){
 const response=await fetch(path+suffix,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',
  headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(Array.isArray(data.message)?data.message.join('; '):data.message||'HTTP '+response.status);
 return data;
}
export default function OfflineReleaseControls({values,editable,dirty,version,setValues}:{values:Values;editable:boolean;dirty:boolean;version:number;setValues:(v:Values)=>void}){
 const [model,setModel]=useState<Model|null>(null);
 const [selected,setSelected]=useState('');
 const [maxUnits,setMaxUnits]=useState('24');
 const [maxPkr,setMaxPkr]=useState('100000');
 const [reference,setReference]=useState('');
 const [reason,setReason]=useState('');
 const [password,setPassword]=useState('');
 const [reviewed,setReviewed]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 async function load(){
  setBusy(true);setError('');setReviewed(false);
  try{setModel(await request('/offline-release-readiness') as Model);}
  catch(e){setModel(null);setError(e instanceof Error?e.message:String(e));}
  finally{setBusy(false);}
 }
 useEffect(()=>{void load();},[version]);
 const device=model?.devices.find(d=>d.id===selected);
 const canDecide=!!model?.canOwnerAuthorize&&model.version===version&&!dirty&&!busy&&!!device&&
  password.length>0&&reason.trim().length>=10&&reference.trim().length>=5;
 const units=Number(maxUnits),pkr=Number(maxPkr);
 const validLimits=Number.isInteger(units)&&units>=1&&units<=500&&Number.isInteger(pkr)&&pkr>=1&&pkr<=1000000;
 function select(d:Device){
  setSelected(d.id);setMaxUnits(String(d.policy?.maxUnits??24));setMaxPkr(String(d.policy?.maxPkr??100000));
  setReference('');setReason('');setPassword('');setReviewed(false);
 }
 async function decide(enabled:boolean){
  if(!device||!model||!canDecide||(enabled&&(!reviewed||!device.ready||!validLimits||model.pending)))return;
  if(!window.confirm(enabled?'Authorize offline issuance limits for this terminal only? No inventory is reserved by this decision.':'Suspend new issuance on this terminal? Existing offline journals must still be synchronized and reconciled.'))return;
  setBusy(true);setError('');setNotice('');
  try{
   await request('/offline-device-policy',{deviceId:device.id,enabled,maxUnits:units,maxPkr:pkr,
    expectedVersion:model.version,expectedPolicyVersion:device.policyVersion,
    reviewReference:reference.trim(),reviewed,ownerPassword:password,ownerReason:reason.trim(),ownerConfirmation:'AUTHORIZE AS OWNER'});
   setNotice(enabled?'Terminal policy authorized. Global offline issuance must also be explicitly authorized.':'New issuance suspended for this terminal. Existing reconciliation remains available.');
   setPassword('');setReason('');setReviewed(false);
   await load();
  }catch(e){setError(e instanceof Error?e.message:String(e));}
  finally{setPassword('');setBusy(false);}
 }
 return <section style={card}>
  <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}>
   <h2 style={{margin:0}}>Offline POS release</h2><button disabled={busy} onClick={()=>void load()}>Refresh terminals</button>
  </div>
  <p>Controlled cash-only issuance, up to four hours per authorization. Every request requires an active device, open cashier shift, authorized manager, available stock and matching costing. A single assigned Branch Manager / Cashier may authorize their own shift only under the owner's terminal policy. Existing authorizations can be synchronized and reconciled even after suspension.</p>
  {error&&<p role="alert" style={{color:'#991b1b'}}>{error}</p>}
  {notice&&<p role="status" style={{color:'#166534'}}>{notice}</p>}
  {model&&<>
   <p><strong>Global issuance: {model.enabled?'Enabled':'Disabled'}</strong> · {model.eligibleDevices} authorized and currently ready terminals.</p>
   {!model.devices.length&&<p>No active branch terminals registered. <a href="/admin/retail">Open retail administration</a> and register a terminal and assigned staff before authorization.</p>}
   {model.devices.length>0&&<div style={{overflowX:'auto'}}><table style={{width:'100%',textAlign:'left',fontSize:13,borderCollapse:'collapse'}}>
    <thead><tr><th>Terminal / branch</th><th>Policy</th><th>Cashiers / managers</th><th>Ready stock SKUs</th><th>Existing authorization</th><th>Readiness</th></tr></thead>
    <tbody>{model.devices.map(d=><tr key={d.id} style={{borderTop:'1px solid #e2e8f0'}}>
     <td style={{padding:'8px 4px'}}><button disabled={busy} onClick={()=>select(d)}>{d.code}</button><div>{d.location.code}</div></td>
     <td>{d.policy?.enabled?d.policy.maxUnits+' units / PKR '+d.policy.maxPkr.toLocaleString():'Not authorized'}</td>
     <td>{d.singleOperatorId?'Single manager / cashier':d.cashiers+' / '+d.managers}</td><td>{d.eligibleRows}</td><td>{d.outstanding}</td>
     <td style={{color:d.ready?'#166534':'#92400e'}}>{d.ready?(d.policy?.enabled&&!d.authorizationCurrent?'Owner reauthorization required':'Ready'):d.blockers.join('; ')}</td>
    </tr>)}</tbody>
   </table></div>}
   {device&&<div style={{marginTop:16,border:'1px solid #e2e8f0',borderRadius:8,padding:12}}>
    <h3 style={{marginTop:0}}>Terminal {device.code}</h3>
    <p>Review the intended physical terminal and installed POS build. This policy does not prove that the installer or recovery procedure works; verify those separately in staging.</p>
    <div style={{display:'grid',gap:12,gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))'}}>
     <label>Maximum allocated units (1–500)<input style={field} type="number" min={1} max={500} value={maxUnits} disabled={busy} onChange={e=>{setMaxUnits(e.target.value);setReviewed(false);}}/></label>
     <label>Maximum retail value PKR (1–1,000,000)<input style={field} type="number" min={1} max={1000000} value={maxPkr} disabled={busy} onChange={e=>{setMaxPkr(e.target.value);setReviewed(false);}}/></label>
     <label>Physical terminal / installed version review reference<input style={field} maxLength={250} value={reference} disabled={busy} onChange={e=>{setReference(e.target.value);setReviewed(false);}}/></label>
     <label>Decision reason (10–500 characters)<input style={field} maxLength={500} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
     <label>Owner password<input style={field} type="password" autoComplete="current-password" value={password} disabled={busy} onChange={e=>setPassword(e.target.value)}/></label>
    </div>
    <p><label><input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.target.checked)}/> I reviewed terminal identity, staff assignments, installed version and the selected offline limits. I authorize new offline issuance only, not any unreconciled transaction.</label></p>
    {!model.canOwnerAuthorize&&<p>Direct policy authorization requires the sole active Super Admin.</p>}
    <button disabled={!canDecide||model.pending||!device.ready||!reviewed||!validLimits} onClick={()=>void decide(true)}>Authorize selected terminal</button>{' '}
    <button disabled={!canDecide||!device.policy?.enabled} onClick={()=>void decide(false)}>Suspend selected terminal</button>
   </div>}
   <p>Global runtime permission remains a separate configuration proposal and approval. It cannot be enabled until at least one authorized terminal meets the live checks.</p>
   <button disabled={!editable||busy||model.eligibleDevices===0||values[flag]==='true'} onClick={()=>setValues({...values,[flag]:'true'})}>Prepare global offline issuance authorization</button>{' '}
   <button disabled={!editable||busy||values[flag]!=='true'} onClick={()=>setValues({...values,[flag]:'false'})}>Prepare global suspension</button>
  </>}
 </section>;
}
