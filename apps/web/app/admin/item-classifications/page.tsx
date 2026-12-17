'use client';

import {useEffect,useState} from 'react';

const classes=[
 'FOOTWEAR','ACCESSORY','PACKAGING',
 'CONSUMABLE','FIXED_ASSET','SERVICE'
] as const;

type ItemClass=typeof classes[number];

type Product={
 id:string;
 title:string;
 active:boolean;
 itemClass:ItemClass;
 variants:number;
 tradeEligible:boolean;
};

async function request(path:string,body?:unknown){
 const response=await fetch('/api/v1'+path,{
  method:body===undefined?'GET':'POST',
  credentials:'same-origin',
  cache:'no-store',
  headers:{'Content-Type':'application/json'},
  ...(body===undefined?{}:{body:JSON.stringify(body)})
 });

 const data=await response.json().catch(()=>({}));

 if(!response.ok){
  throw new Error(
   Array.isArray(data.message)
    ?data.message.join('; ')
    :data.message||`HTTP ${response.status}`
  );
 }

 return data;
}

export default function ItemClassifications(){

 const [rows,setRows]=useState<Product[]>([]);
 const [search,setSearch]=useState('');
 const [filter,setFilter]=useState('');
 const [selected,setSelected]=useState<Product|null>(null);
 const [nextClass,setNextClass]=useState<ItemClass>('FOOTWEAR');
 const [reason,setReason]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [success,setSuccess]=useState('');

 async function load(){
  const data=await request(
   '/enterprise-configuration/item-classifications'
  );
  if(!Array.isArray(data)){
   throw new Error('Unexpected classification response');
  }
  setRows(data);
 }

 useEffect(()=>{
  load().catch(e=>setError(e.message));
 },[]);

 const filtered=rows.filter(row=>
  row.title.toLowerCase().includes(search.toLowerCase())&&
  (!filter||row.itemClass===filter)
 );

 async function save(){
  if(!selected||busy||reason.trim().length<5)return;

  setBusy(true);
  setError('');
  setSuccess('');

  try{
   await request(
    '/enterprise-configuration/item-classifications/'+selected.id,
    {
     itemClass:nextClass,
     expectedClass:selected.itemClass,
     reason:reason.trim()
    }
   );

   setSelected(null);
   setReason('');
   setSuccess('Product classification updated.');
   await load();

  }catch(e){
   setError(e instanceof Error?e.message:'Update failed');
  }finally{
   setBusy(false);
  }
 }

 const panel={
  background:'#fff',
  border:'1px solid #e2e8f0',
  borderRadius:10,
  padding:20
 };

 const field={
  padding:10,
  border:'1px solid #cbd5e1',
  borderRadius:6,
  color:'#172b3a',
  background:'#fff'
 };

 return <main data-wf-u2-page="admin/item-classifications" style={{
  minHeight:'100vh',
  background:'#f5f7fa',
  color:'#172b3a',
  padding:24,
  fontFamily:'Inter,Segoe UI,Arial,sans-serif'
 }}>

  <a href="/admin" style={{color:'#0f766e'}}>
   Back to HQ
  </a>

  <h1 data-wf-u2-title="true">Product Classification</h1>
  <p>Manage trade and operational item classifications.</p>

  <section style={{
   display:'grid',
   gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,150px),1fr))",
   gap:12,
   marginBottom:20
  }}>
   {[
    ['Total products',rows.length],
    ['Trade products',rows.filter(r=>r.tradeEligible).length],
    ['Non-trade products',rows.filter(r=>!r.tradeEligible).length],
    ['Inactive products',rows.filter(r=>!r.active).length]
   ].map(([label,value])=>
    <div data-wf-u2-panel="true" key={label} style={panel}>
     <small>{label}</small>
     <h2 style={{marginBottom:0}}>{value}</h2>
    </div>
   )}
  </section>

  {error&&<p role="alert" style={{color:'#b91c1c'}}>
   {error}
  </p>}

  {success&&<p role="status" style={{color:'#15803d'}}>
   {success}
  </p>}

  <section data-wf-u2-panel="true" style={panel}>
   <div style={{display:'flex',gap:12,flexWrap:'wrap'}}>
    <input
     style={field}
     placeholder="Search products"
     value={search}
     onChange={e=>setSearch(e.target.value)}
    />
    <select
     style={field}
     value={filter}
     onChange={e=>setFilter(e.target.value)}
    >
     <option value="">All classifications</option>
     {classes.map(c=>
      <option key={c}>{c}</option>
     )}
    </select>
    <button
     style={field}
     onClick={()=>load().catch(e=>setError(e.message))}
    >Refresh</button>
   </div>

   <p>{filtered.length} products</p>

   <div data-wf-u2-tablewrap="true" style={{overflowX:'auto'}}>
    <table data-wf-u2-table="true" style={{width:'100%',borderCollapse:'collapse'}}>
     <thead>
      <tr>
       {['Product','Classification','Variants','Status',
         'Sales eligibility','Action'].map(h=>
        <th key={h} style={{
         textAlign:'left',
         padding:12,
         background:'#f1f5f9'
        }}>{h}</th>
       )}
      </tr>
     </thead>
     <tbody>
      {filtered.map(row=>
       <tr key={row.id} style={{
        borderBottom:'1px solid #e2e8f0'
       }}>
        <td style={{padding:12}}>{row.title}</td>
        <td>{row.itemClass}</td>
        <td>{row.variants}</td>
        <td>{row.active?'Active':'Inactive'}</td>
        <td style={{
         color:row.tradeEligible?'#15803d':'#b45309'
        }}>
         {row.tradeEligible?'Trade item':'Non-trade item'}
        </td>
        <td>
         <button style={field} disabled={busy}
          onClick={()=>{
           setSelected(row);
           setNextClass(row.itemClass);
           setReason('');
           setError('');
           setSuccess('');
          }}
         >Classify</button>
        </td>
       </tr>
      )}
     </tbody>
    </table>
   </div>
  </section>

  {selected&&<section style={{...panel,marginTop:20}}>
   <h2>Classify {selected.title}</h2>
   <p>Current classification: {selected.itemClass}</p>

   <p style={{color:'#b45309'}}>
    Products with existing inventory or commercial history
    cannot be reclassified through this interface.
   </p>

   <div style={{display:'grid',gap:12,maxWidth:600}}>
    <label htmlFor="item-class">New classification</label>
    <select
     id="item-class"
     style={field}
     value={nextClass}
     disabled={busy}
     onChange={e=>setNextClass(e.target.value as ItemClass)}
    >
     {classes.map(c=><option key={c}>{c}</option>)}
    </select>

    <label htmlFor="reason">Reason for change</label>
    <textarea
     id="reason"
     style={field}
     value={reason}
     disabled={busy}
     maxLength={500}
     rows={4}
     onChange={e=>setReason(e.target.value)}
    />

    <button
     disabled={
      busy||
      reason.trim().length<5||
      nextClass===selected.itemClass
     }
     onClick={save}
     style={{
      ...field,
      background:'#0f766e',
      color:'#fff'
     }}
    >{busy?'Saving...':'Save classification'}</button>

    <button
     disabled={busy}
     style={field}
     onClick={()=>setSelected(null)}
    >Cancel</button>
   </div>
  </section>}
 </main>;
}
