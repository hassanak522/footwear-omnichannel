import {useState,useEffect} from 'react';

type Call=(action:string,payload?:object)=>Promise<any>;
type Period={days:number,finance:boolean,trend:{date:string,orders:number,sales:string,profit:string}[],products:{title:string,sku:string,pairs:number}[]};
type Count={label:string,n:number};
type Stats={orders:Count[],parcels:Count[],cases:Count[],destinations:{city:string,n:number}[],days:number};
const words=(s:string)=>s.replace(/^ECOM_/,'').replace(/_/g,' ').toLowerCase();
function Bars({title,items}:{title:string,items:Count[]}){
 const max=Math.max(1,...items.map(i=>i.n));
 return <div className="admPanel"><h3>{title}</h3>
  {!items.length&&<small>No activity in this period.</small>}
  {items.map((x,i)=><div className="admBar" key={i}>
   <span>{x.label}</span><progress aria-label={x.label} value={x.n} max={max}/><b>{x.n}</b></div>)}
 </div>
}
function download(d:Period){
 const rows=d.trend.slice(-d.days);
 const header=d.finance?'Karachi date,Orders,Approved net revenue PKR,Approved profit PKR':'Karachi date,Orders';
 const body=rows.map(x=>[x.date,x.orders,...(d.finance?[x.sales,x.profit]:[])].join(','));
 const url=URL.createObjectURL(new Blob([[header,...body].join('\r\n')],{type:'text/csv;charset=utf-8'}));
 const a=document.createElement('a');a.href=url;a.download='Walkify-online-'+rows[0].date+'-to-'+rows[rows.length-1].date+'.csv';
 a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
}
export function Insights({d,call,refresh,busy}:{d:Period,call:Call,refresh:(days:number)=>void,busy:boolean}){
 const [stats,set]=useState<Stats|null>(null),[failed,fail]=useState(false),[retry,reload]=useState(0);
 useEffect(()=>{
   let valid=true;set(null);fail(false);
   call('insights',{days:d.days}).then(v=>{if(valid)set(v)}).catch(()=>{if(valid)fail(true)});
   return ()=>{valid=false};
 },[d,call,retry]);
 const current=d.trend.slice(-d.days),prior=d.trend.slice(0,d.days);
 const keys:('orders'|'sales'|'profit')[]=d.finance?['orders','sales','profit']:['orders'];
 const fmt=(v:number,k:string)=>(k==='orders'?'':'PKR ')+v.toLocaleString('en-PK',{maximumFractionDigits:2});
 const parcels=stats?.parcels??[],total=parcels.reduce((s,x)=>s+x.n,0);
 const delivered=parcels.find(x=>x.label==='DELIVERED')?.n??0;
 return <section className="ops">
  <div className="opTabs">{[7,30,90].map(n=><button disabled={busy} key={n} aria-pressed={d.days===n} onClick={()=>refresh(n)}>{n} days</button>)}
   <button onClick={()=>download(d)}>Export daily CSV</button></div>
  <small>Karachi dates · Includes today so far. Previous period covers the preceding {d.days} full days.</small>
  <div className="finGrid">{keys.map(k=>{
   const sum=(v:Period['trend'])=>v.reduce((a,x)=>a+Number(x[k]),0),now=sum(current),before=sum(prior);
   return <div key={k}><small>{{orders:'Orders placed',sales:'Approved net revenue',profit:'Approved profit'}[k]}</small>
    <strong>{fmt(now,k)}</strong><small>Previous {fmt(before,k)} · Change {fmt(now-before,k)}</small></div>
  })}</div>
  {failed?<button onClick={()=>reload(x=>x+1)}>Details unavailable · Retry</button>:!stats?<p>Loading operations…</p>:<>
   <div className="opHero">Delivered so far · {total?delivered+' of '+total+' dispatched ('+(100*delivered/total).toFixed(1)+'%)':'No dispatches in this period'}</div>
   <div className="admGrid">
    <Bars title="Orders placed · current status" items={stats.orders.map(x=>({...x,label:words(x.label)}))}/>
    <Bars title="Parcels dispatched · current status" items={parcels.map(x=>({...x,label:words(x.label)}))}/>
    <Bars title="Top cities · orders excluding cancellations" items={stats.destinations.map(x=>({label:x.city,n:x.n}))}/>
    <Bars title="Return and exchange requests opened" items={stats.cases.map(x=>({...x,label:words(x.label)}))}/>
   </div></>}
  <Bars title="Top delivered pairs by SKU and title" items={d.products.map(x=>({label:x.sku+' · '+x.title,n:x.pairs}))}/>
 </section>
}
export function Alerts({queue,stock,go,storage}:{queue:number[],stock?:number[],go:(n:string)=>void,storage:string}){
 const labels=['Orders awaiting confirmation','Packed and booked parcels awaiting warehouse dispatch','New return requests · Orders → Returns','Partner reviews · Finance','Published listings with no free stock','Published listings low on stock','Restock requests awaiting warehouse review'];
 const counts=[...queue,...(stock??[])],key=storage+':alertFilter';
 const [active,set]=useState(()=>{try{return localStorage.getItem(key)!=='all'}catch{return true}});
 const total=counts.filter(n=>n>0).length;
 return <section className="ops"><div className="opHero" role="status">{total?total+' areas need attention':'No open alerts'}</div>
  <div className="opTabs">{[true,false].map(x=><button key={String(x)} aria-pressed={active===x} onClick={()=>{set(x);try{localStorage.setItem(key,x?'open':'all')}catch{}}}>{x?'Open only':'All categories'}</button>)}</div>
  {counts.map((n,i)=>active&&!n?null:<button key={i} className="notice admAlert" onClick={()=>go(i>=4?'Products':i===3?'Finance':'Orders')}>
   {labels[i]}<b className="push">{n} →</b></button>)}
  <small>These counts refresh while the portal is open. A listing can have a stock alert and a pending request. Filter preference is saved on this device.</small>
 </section>
}
export function Access({call}:{call:Call}){
 const [grants,set]=useState<string[]|null>(null),[error,fail]=useState(''),[busy,lock]=useState(false),[dirty,edit]=useState(false);
 useEffect(()=>{let live=true;call('access').then(x=>{if(live)set(x.permissions)}).catch(()=>{if(live)set([])});return ()=>{live=false}},[call]);
 return <section className="ops" data-writing={busy?'yes':undefined} data-dirty={dirty?'yes':undefined}>
  <details><summary>My online permissions</summary>
   {grants===null?'Loading…':grants.length?grants.map(x=><p key={x}>{words(x)}</p>):'Permission list unavailable.'}
   <small>Session permissions apply to Walkify E-Commerce. Feature switches and independent approval rules still apply. ERP and POS access are managed separately.</small>
  </details>
  <details><summary>Change online password</summary>
   <form onChange={()=>edit(true)} onSubmit={async e=>{
    e.preventDefault();const f=new FormData(e.currentTarget);
    const currentPassword=String(f.get('current')),newPassword=String(f.get('next'));
    if(newPassword!==f.get('repeat'))return fail('The new passwords do not match.');
    if(currentPassword===newPassword||[currentPassword,newPassword].some(x=>new TextEncoder().encode(x).length>72))return fail('Use a different password within the 72-byte limit.');
    if(!confirm('Change your password and sign out all your online sessions?'))return;
    lock(true);fail('');
    try{await call('passwordChange',{currentPassword,newPassword});window.location.replace('/')}
    catch(e){lock(false);if(e===401){window.location.replace('/');return}
      fail(e===429?'Too many attempts. Try again later.':e===400?'Check your current password, session and new password requirements.':'Change could not be confirmed. Check your session before retrying.')}
   }}>
    <small>Use at least 12 characters and at most 72 UTF-8 bytes. You will need to sign in again on all devices.</small>
    {['current','next','repeat'].map((name,i)=><label key={name}>{['Current password','New password','Repeat new password'][i]}
      <input type="password" name={name} autoComplete={i?'new-password':'current-password'} required minLength={12} maxLength={72} disabled={busy}/></label>)}
    {error&&<p role="alert">{error}</p>}<button className="cta" disabled={busy}>Change password</button>
   </form>
  </details>
 </section>
}
