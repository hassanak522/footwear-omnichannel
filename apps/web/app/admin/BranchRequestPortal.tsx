'use client';

import {useEffect,useState} from 'react';
import BranchRequestWorkspace from './BranchRequestWorkspace';

async function request(path:string,method='GET',body?:unknown){
 const r=await fetch('/api/v1'+path,{method,credentials:'same-origin',cache:'no-store',
  headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const data=await r.json().catch(()=>null);
 if(!r.ok)throw new Error(Array.isArray(data?.message)?data.message.join('; '):data?.message||'HTTP '+r.status);
 return data;
}
export default function BranchRequestPortal(){
 const [branches,setBranches]=useState<{id:string;name:string}[]>([]);
 const [location,setLocation]=useState(''),[error,setError]=useState('');
 const [loading,setLoading]=useState(true);
 useEffect(()=>{
  let active=true;
  request('/inventory/locations').then(rows=>{
   if(!active)return;
   const list=(Array.isArray(rows)?rows:[]).filter(l=>l.type==='BRANCH'&&l.active!==false);
   setBranches(list);if(list.length===1)setLocation(list[0].id);
  }).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});
  return()=>{active=false;};
 },[]);
 return <div className="stack">
  <section className="card stack"><label>Assigned branch<select value={location} onChange={e=>{if(location&&!window.confirm('Switch branch and clear the current unsent draft?'))return;setLocation(e.target.value);}}><option value="">Select branch</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
   {loading&&<p>Loading assigned branches…</p>}{error&&<p role="alert">{error}</p>}{!loading&&!branches.length&&!error&&<p>No active branch is assigned.</p>}
   <a href="/admin?workspaceTab=Transfers">Stock transfers: source approval, dispatch and receiving</a>
  </section>
  {location&&<BranchRequestWorkspace key={location} locationId={location} request={request}/>}
 </div>;
}
