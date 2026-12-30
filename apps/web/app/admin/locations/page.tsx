'use client';

import {useEffect,useState,type FormEvent} from 'react';
import {RecordWorkspace} from '../RecordWorkspace';
import ui from './locations.module.css';

type Site={id:string;code:string;name:string;type:'BRANCH'|'WAREHOUSE';address:string|null;active:boolean;updatedAt:string};
const api='/api/v1/inventory/physical-sites';
const label=(kind:Site['type'])=>kind==='WAREHOUSE'?'Warehouse':'Branch';

export default function Locations(){
 const [sites,setSites]=useState<Site[]|null>(null);
 const [draft,setDraft]=useState<Site|'new'|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const edit=draft==='new'?null:draft;

 async function load(){
  setBusy(true);setError('');setSites(null);
  try{
   const response=await fetch(api,{cache:'no-store'});
   if(!response.ok)throw new Error(response.status===401?'Sign in to the ERP first.':response.status===403?'Owner access required.':'Cannot load locations. Check the API deployment and retry.');
   const rows=await response.json();
   if(!Array.isArray(rows))throw new Error('Location list unavailable.');
   setSites(rows);
  }catch(e){setError(e instanceof Error?e.message:'Unable to load locations.');}
  finally{setBusy(false);}
 }
 useEffect(()=>{void load();},[]);
 function open(item:Site|'new'|null){setDraft(item);setError('');setNotice('');}
 async function save(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(busy||!draft)return;
  const form=new FormData(event.currentTarget);
  const data={name:String(form.get('name')).trim(),address:String(form.get('address')).trim()};
  const body=edit?{...data,id:edit.id,version:edit.updatedAt}:
   {...data,type:form.get('type'),code:String(form.get('code')).trim().toUpperCase()};
  setBusy(true);setError('');
  try{
   const response=await fetch(api+(edit?'/edit':''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
   const result=await response.json();
   if(!response.ok||!result.id){
    setError(response.status<500&&typeof result.message==='string'?result.message:'Unable to confirm this save. Refresh the list before retrying.');
    return;
   }
   setDraft(null);setNotice(result.code+' saved.');await load();
  }catch{setError('Save result unknown. Close and refresh before retrying.');}
  finally{setBusy(false);}
 }
 return <section className={ui.page}>
  <div className={ui.header}><div><h1>Warehouses &amp; branches</h1>
   <p>Manage physical locations for stock, staff and POS assignments.</p></div>
   <div className={ui.actions}>
    <button type="button" onClick={()=>void load()} disabled={busy}>Refresh</button>
    <button type="button" className={ui.primary} disabled={busy||!sites} onClick={()=>open('new')}>Add location</button>
   </div>
  </div>
  {notice&&<p role="status">{notice}</p>}
  {!draft&&error&&<p role="alert">{error} <a href="/admin">Return to HQ</a></p>}
  {busy&&!sites&&<p>Loading locations…</p>}
  {sites&&<div className={ui.list}>
   {!sites.length&&<p>No physical locations yet. Add your central warehouse first.</p>}
   {sites.map(site=><article key={site.id}>
    <div><small>{label(site.type)} · {site.code}</small><h2>{site.name}</h2>
     {site.address&&<p>{site.address}</p>}</div>
    <div className={ui.actions}><span>{site.active?'Active':'Inactive'}</span>
     {site.active&&<button type="button" aria-label={'Edit '+site.name} onClick={()=>open(site)}>Edit</button>}</div>
   </article>)}
  </div>}
  {draft&&<RecordWorkspace compact title={edit?'Edit '+edit.code:'Add location'} busy={busy} onBack={()=>open(null)}
    feedback={error?<p role="alert">{error}</p>:undefined}>
   <form onSubmit={save} className={ui.form}>
    {edit?<strong>{label(edit.type)} · {edit.code}</strong>:<>
     <label>Location type<select name="type" required defaultValue="">
      <option value="" disabled>Select a type</option><option value="WAREHOUSE">Warehouse</option><option value="BRANCH">Branch</option>
     </select></label>
     <label>Location code<input name="code" required minLength={2} maxLength={32} placeholder="WH-KHI-01"/></label>
     <small>Choose a unique code. Type and code are permanent.</small>
    </>}
    <label>Location name<input name="name" defaultValue={edit?.name} required minLength={2} maxLength={120}/></label>
    <label>Address (optional)<input name="address" defaultValue={edit?.address||''} maxLength={300}/></label>
    {!edit&&<p>New locations become active immediately. Staff, stock and accounting mappings are set up separately.</p>}
    <button type="submit" disabled={busy} className={ui.primary}>{busy?'Saving…':edit?'Save changes':'Create location'}</button>
   </form>
  </RecordWorkspace>}
 </section>;
}
