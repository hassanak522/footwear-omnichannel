'use client';
import Operations from './Operations';
import Finance from './Finance';
import Studio from './Studio';
import {Access,Alerts,Insights} from './AdminTools';
import Products from './Products';
import {useEffect,useState,useRef} from 'react';

const paths:Record<string,string>={Home:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
Orders:'M4 7h16l1 14H3z M9 10V6a3 3 0 0 1 6 0v4',
Content:'M3 4h18v16H3z M3 9h18 M10 9v11',
Products:'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5M12 12v10M7 5l9 5',
Inventory:'M3 4h18v5H3z M5 9v12h14V9M10 13h4',
Customers:'M15 21v-2a6 5 0 0 0-12 0v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M17 4q6 3 0 7M18 15q4 1 3 6',
Shipping:'M2 17V5h12v12H8m6-9h4l4 5v4h-2M8 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0M20 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
Returns:'M9 5l-6 6 6 6M3 11h12a6 6 0 0 1 6 6v2',
Finance:'M20 8V5H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h17V8H3m18 4h-6v4h6',
Analytics:'M4 20v-8M11 20V4M18 20V8',
Storefront:'M3 10l2-7h14l2 7q-2 5-6 0-3 5-6 0-4 5-6 0M5 13v8h14v-8M10 21v-6h4v6',
Marketing:'M3 9h5l12-6v16L8 13H3zM6 14l2 6h3l-2-6',
Search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
Menu:'M3 4h18v16H3z M9 4v16',Theme:'M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10',
Alerts:'M4 17h16l-2-4V9a6 6 0 1 0-12 0v4z M10 21h4',
Settings:'M3 7h8m5 0h5M3 17h3m5 0h10M11 5h5v4h-5zM6 15h5v4H6z',
Partnership:'M10 8l3-3a5 5 0 0 1 7 7l-3 3M14 16l-3 3a5 5 0 0 1-7-7l3-3M8 16l8-8',
Star:'M12 2l3 7 7 1-5 5 1 7-6-4-6 4 1-7-5-5 7-1z',More:'M3 6h18M3 12h18M3 18h18'};
function Icon({n}:{n:string}){return <svg aria-hidden className="i" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none"><path d={paths[n]}/></svg>}
function Brand({phone=false}){return <div className={phone?'logo phone':'logo'}><svg viewBox="0 0 42 30"><path d="M0 4h9l4 14L20 4h7l3 14 5-14h7L32 27h-8l-3-12-6 12H7z"/></svg><span>walkify</span></div>}
type Point={date:string,orders:number,sales:string,profit:string};
type Metric='orders'|'sales'|'profit';
type Data={name:string,member:string,role:string,now:string,days:number,finance:boolean,trend:Point[],due:string,queue:number[],stock?:number[],
  orders:{number:string,customerName:string,status:string,createdAt:string,total:string,shipment:{status:string}|null}[],
  products:{title:string,sku:string,pairs:number}[]};
const fmt=(v:number)=>v.toLocaleString('en-US',{maximumFractionDigits:2});
const rs=(x:string|number)=>'Rs '+fmt(Number(x));
const stamp=(s:string)=>new Date(s).toLocaleString('en-GB',{timeZone:'Asia/Karachi',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' PKT';
const labels={orders:'Orders',sales:'Net revenue',profit:'Net profit'};
const widgets=['Metrics','Trend','Needs attention','Recent orders','Top products'];
const pages=['Home','Orders','Products','Alerts','Content','Finance','Analytics','Settings'];
const tasks=['Orders to confirm','Parcels ready for dispatch','Return requests','Reviews awaiting you'];
async function call(action:string,payload:object={}){
  const r=await fetch('/api/partner',{method:'POST',headers:{'Content-Type':'application/json','X-Walkify':'partner'},
    cache:'no-store',body:JSON.stringify({action,...payload})});
  if(!r.ok)throw r.status;
  return r.json();
}
function Trend({data:d}:{data:Data}){
  const [view,set]=useState<Metric>('sales');
  const key=d.finance?view:'orders',a=d.trend.slice(d.days),b=d.trend.slice(0,d.days);
  const all=d.trend.map(v=>Number(v[key])),hi=Math.max(1,...all),lo=Math.min(0,...all);
  const x=(i:number)=>56+516*i/(a.length-1),y=(v:number)=>165-(v-lo)*148/(hi-lo);
  const line=(p:Point[])=>p.map((v,i)=>(i?'L':'M')+x(i)+' '+y(Number(v[key]))).join(' ');
  return <article className="hero"><div className="bar"><h2>Performance</h2><select aria-label="Chart metric" value={key} onChange={e=>set(e.target.value as Metric)}>
    {Object.entries(labels).filter(([k])=>d.finance||k==='orders').map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></div>
    <div className="row"><small><i className="dot"/>Current period</small><small><i className="dot" style={{background:'#b9a4bb'}}/>Previous period</small></div>
    {all.some(v=>v!==0)?<svg className="graph" viewBox="0 0 600 200" role="img" aria-label={labels[key]+' by day'}>
      <defs><linearGradient id="wash" x2="0" y2="1"><stop stopColor="#ff844b" stopOpacity=".5"/><stop offset="1" stopColor="#ff844b" stopOpacity="0"/></linearGradient></defs>
      {[0,1,2,3,4].map(i=>{const v=lo+(hi-lo)*i/4;return <g key={i}><path d={'M56 '+y(v)+'H572'} stroke="#ffffff30" strokeDasharray="3 4"/>
        <text y={y(v)+4} fontSize="14">{v.toLocaleString('en',{notation:'compact',maximumFractionDigits:1})}</text>
        <text y="193" x={56+i*129} textAnchor="middle" fontSize="14">{a[Math.round(i*(a.length-1)/4)].date.slice(5)}</text></g>})}
      <path d={line(a)+' V'+y(0)+' H56 Z'} fill="url(#wash)"/><path d={line(b)} fill="none" stroke="#bca9c6" strokeWidth="2" strokeDasharray="5 5"/>
      <path d={line(a)} stroke="#ff9055" strokeWidth="3" fill="none" strokeLinejoin="round"/>
      {a.map((v,i)=><circle key={v.date} cx={x(i)} cy={y(Number(v[key]))} r={i===a.length-1?5:3} fill="#ff9055"><title>{v.date+' · '+v[key]}</title></circle>)}
    </svg>:<div className="empty">No activity for this metric yet.</div>}</article>
}
function Dashboard({d,refresh,exit,busy}:{d:Data,refresh:(n:number)=>void,exit:(all:boolean)=>void,busy:boolean}){
  const z=d.role==='FOOTWEAR_PARTNER',store='walkify-online:'+d.member;
  const [page,setPage]=useState(''),[query,setQuery]=useState(''),[hidden,hide]=useState<string[]>([]),[fav,star]=useState(['Orders','Finance']);
  const [hits,found]=useState<{orders:Data['orders'],listings:{title:string,price:string|null,published:boolean}[]}|null>(null);
  const [failed,fail]=useState(false);
  useEffect(()=>{
    let live=true;
    found(null);fail(false);
    if(page!=='Search'||query.trim().length<2)return;
    const t=setTimeout(()=>{call('search',{q:query.trim()}).then(v=>{if(live)found(v)}).catch(()=>{if(live)fail(true)})},350);
    return ()=>{live=false;clearTimeout(t)};
  },[query,page]);
  const modal=useRef<HTMLDialogElement>(null);
  function go(n:string){
    if(modal.current?.querySelector('[data-writing]'))return;
    if(modal.current?.querySelector('[data-dirty]')&&!window.confirm('Discard unsaved changes?'))return;
    document.body.classList.remove('menu');setQuery('');setPage(n==='Home'?'':n);if(n==='Home')window.scrollTo(0,0)}
  useEffect(()=>{
    try{const saved=JSON.parse(localStorage.getItem(store)||'{}');
      if(Array.isArray(saved.hidden))hide(widgets.filter(n=>saved.hidden.includes(n)));
      if(Array.isArray(saved.fav))star(pages.filter(n=>saved.fav.includes(n)))}catch{}
    function key(e:KeyboardEvent){if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();go('Search')}
      if(e.key==='Escape')document.body.classList.remove('menu')}
    document.addEventListener('keydown',key);document.body.classList.toggle('z',z);
    return ()=>{document.removeEventListener('keydown',key);document.body.classList.remove('z','menu','mini')}
  },[store,z]);
  useEffect(()=>{if(page)modal.current?.showModal();else modal.current?.close()},[page]);
  function preference(n:string,isFav=false){
    const before=isFav?fav:hidden,after=before.includes(n)?before.filter(k=>k!==n):before.concat(n);
    if(isFav)star(after);else hide(after);
    try{localStorage.setItem(store,JSON.stringify({hidden:isFav?hidden:after,fav:isFav?after:fav}))}catch{}
  }
  const sum=(k:Metric,prior=false)=>d.trend.slice(prior?0:d.days,prior?d.days:undefined).reduce((a,b)=>a+Number(b[k]),0);
  const metric=(k:Metric|'due')=>{
    const v=k==='due'?Number(d.due):sum(k),old=k==='due'?0:sum(k,true),delta=v-old;
    const disabled=!d.finance&&(k==='profit'||k==='sales');
    const values=k==='due'||disabled?[]:d.trend.slice(d.days).map(t=>Number(t[k]));
    const low=Math.min(...values),high=Math.max(...values);
    return <article key={k}><div className="sub">{k==='due'?'COD outstanding':labels[k]}</div>
      <div className="metric">{disabled?'—':k==='orders'?fmt(v):rs(v)}</div>
      {disabled?<small>Finance unavailable</small>:k==='due'?<small>All delivered · unverified</small>:<div className="row">
        <span className={'tag '+(delta>=0?'up':'down')}>{delta>0?'+':''}{old>0?fmt(delta*100/old)+'%':fmt(delta)}</span><small>vs prior {d.days} days</small></div>}
      {high>low&&<svg aria-hidden className="spark" viewBox="0 0 90 34"><polyline points={values.map((x,i)=>[i*89/(values.length-1),31-28*(x-low)/(high-low)].join(',')).join(' ')}
        fill="none" stroke={k==='sales'?'#f8783e':k==='orders'?'#9966cd':'#679259'} strokeWidth="2" strokeLinejoin="round"/></svg>}
    </article>
  }
  function nav(n:string){return <button title={n} key={n} className={n==='Home'?'active':''} onClick={()=>n==='More'?document.body.classList.add('menu'):go(n)}>
    <Icon n={n}/><span>{n==='Home'?'Overview':n}</span>{n==='Orders'&&d.queue[0]>0&&<span className="tag push down">{d.queue[0]}</span>}</button>}
  const filter=(v:string)=>v.toLowerCase().includes(query.trim().toLowerCase());
  const orders=(page==='Search'?hits?.orders:null)??d.orders.filter(o=>filter(o.number+' '+o.customerName)),items=d.products.filter(o=>filter(o.title+' '+o.sku));
  function orderList(limit:number){return orders.length?<div className="table"><div className="tr">{['Order','Customer','Status','Total'].map(t=><small key={t}>{t}</small>)}</div>
    {orders.slice(0,limit).map(o=><div className="tr" key={o.number}><b>{o.number}</b><span>{o.customerName}</span><span className="tag shade0">{(o.shipment?.status||o.status).replaceAll('_',' ').toLowerCase()}</span><b>{rs(o.total)}</b></div>)}</div>:<p className="empty">No matching orders.</p>}
  function productList(limit:number){return items.length?items.slice(0,limit).map((v,i)=><div className="notice row" key={i}><span className={'tile shade'+i%4}><Icon n="Products"/></span>
    <div>{v.title}<small>{v.sku}</small></div><b className="push">{v.pairs}</b></div>):<p className="empty">No delivered products in this period.</p>}
  const queue=<>{(z?[3,2,1,0]:[0,1,2,3]).map(i=><div key={i} className="notice row"><span className={'tile shade'+i}><Icon n={['Orders','Shipping','Returns','Finance'][i]}/></span>
    <span>{tasks[i]}</span><b className="push">{d.queue[i]}</b></div>)}</>;
  const finance=<><h2>Approved financial activity</h2>{d.finance?<>{(['sales','profit'] as Metric[]).map(k=><div key={k} className="notice row">{labels[k]}<b className="push">{rs(sum(k))}</b></div>)}<small>Net revenue includes delivery income and deducts authorized returns posted to the ledger. Profit also deducts footwear cost and operating expenses.</small></>:<p className="empty">Financial reporting is unavailable.</p>}</>;
  const attention=[...d.queue,...(d.stock??[])].filter(n=>n>0).length;
  const shortcut=(n:string)=><button className="notice" key={n} onClick={()=>go(n)}>{n} <span className="push">→</span></button>;
  const show=(i:number)=>!hidden.includes(widgets[i]);
  return <>
    <div className="mask" onClick={()=>bodyMenu(false)}/><aside><Brand/>{pages.slice(0,4).map(nav)}<div className="cap">Business</div>{pages.slice(4).map(nav)}
      <footer><button title="Favourites" onClick={()=>go('Favourites')}><Icon n="Star"/><span>Favourites</span></button><span className="cap">Online store</span></footer></aside>
    <main><header><button className="plain" aria-label="Navigation" onClick={()=>bodyMenu(true)}><Icon n="Menu"/></button><Brand phone/>
      <button className="search" aria-label="Search" onClick={()=>go('Search')}><Icon n="Search"/><span>Search dashboard</span><kbd className="push">Ctrl K</kbd></button>
      {['Favourites','Appearance','Alerts','Account'].map((n,i)=><button key={n} title={n} className={'plain '+(i===0?'desktop':'')} onClick={()=>go(n)}>
        {i===3?<><span className="avatar">{d.name[0]}</span><span className="name">{d.name.split(' ')[0]}<small>{z?'Footwear':'Operating'} partner</small></span></>:<Icon n={['Star','Theme','Alerts'][i]}/>}{i===2&&attention>0&&<b className="admBadge" aria-label={attention+' alert categories'}>{attention}</b>}</button>)}</header>
    <div className="content"><div className="bar"><div><h1>Welcome back, {d.name.trim().split(' ')[0]}</h1><small>Online store · {z?'Financial':'Operations'} overview · {stamp(d.now)}</small></div>
    <div className="row actions"><select aria-label="Period" disabled={busy} value={d.days} onChange={e=>refresh(+e.target.value)}>{[7,30,90].map(x=><option key={x} value={x}>Last {x} days</option>)}</select>
    <button onClick={()=>go('Customize')}><Icon n="Settings"/>Customize</button><button className="cta" onClick={()=>go('Quick actions')}>＋ Quick actions</button></div></div>
    {busy&&<small role="status">Refreshing…</small>}
    {show(0)&&<div className="stats">{((z?['profit','due','sales','orders']:['sales','orders','profit','due']) as (Metric|'due')[]).map(metric)}</div>}
    <div className="wrap"><div className="grid primary">{show(1)&&<Trend data={d}/>}{show(2)&&<article><div className="bar"><h2>Needs attention</h2><span className="tag down">{d.queue.reduce((x,y)=>x+y,0)} items</span></div>{queue}</article>}</div>
    <div className="grid secondary">{show(3)&&<article><div className="bar"><h2>Recent orders</h2><button className="plain link" onClick={()=>go('Orders')}>View list →</button></div>{orderList(4)}</article>}
    {show(4)&&<article><div className="bar"><h2>Top products</h2><small>Delivered pairs</small></div>{productList(4)}</article>}</div></div>
    </div></main><nav>{['Home','Orders','Products','More'].map(nav)}</nav>
    <dialog ref={modal} className={['Products','Orders','Finance','Content','Analytics','Alerts'].includes(page)?'products':''} onCancel={e=>{e.preventDefault();go('Home')}}><div className="bar"><h2>{page}</h2><button aria-label="Close" onClick={()=>go('Home')}>✕</button></div>
    {page==='Search'&&<><input type="search" maxLength={64} autoFocus placeholder="Pages, orders, customers or listings" value={query} onChange={e=>setQuery(e.target.value)}/>{pages.filter(filter).map(shortcut)}
      {failed&&<p>Search unavailable. Try a different name or order number.</p>}
      {hits&&<><small>Matching online listings</small>{hits.listings.map((x,i)=><div className="notice row" key={i}>{x.title}<small>{x.published?'Published':'Draft'}</small><b className="push">{x.price?rs(x.price):'Unpriced'}</b></div>)}</>}</>}
    {page==='Content'&&<Studio call={call}/>}
    {page==='Orders'&&<Operations call={call} refresh={()=>refresh(d.days)}/>}
    {page==='Search'&&<><small>Online orders · Up to 12 results</small>{orderList(12)}</>}
    {page==='Products'&&<Products call={call} refresh={()=>refresh(d.days)}/>}
    {page==='Search'&&<><small>Top 10 delivered SKUs · {d.days} days</small>{productList(10)}</>}
    {page==='Alerts'&&<Alerts queue={d.queue} stock={d.stock} go={go} storage={store}/>}
    {page==='Analytics'&&<><Trend data={d}/><Insights d={d} call={call} refresh={refresh} busy={busy}/></>}{page==='Finance'&&<>{finance}{d.finance&&<Finance member={d.member} call={call} refresh={()=>refresh(d.days)}/>}</>}
    {page==='Favourites'&&(fav.length?fav.map(shortcut):<p>Mark a page as a favourite to see it here.</p>)}
    {page==='Customize'&&widgets.map((n,i)=><label key={n}><input type="checkbox" checked={show(i)} disabled={hidden.length===4&&show(i)} onChange={()=>preference(n)}/>{n}</label>)}
    {page==='Settings'&&['Customize','Appearance','Account','Favourites'].map(shortcut)}
    {page==='Quick actions'&&<><button className="notice" onClick={()=>{go('Home');refresh(d.days)}}>Refresh dashboard</button>{['Orders','Products','Content','Finance','Alerts'].map(shortcut)}</>}
    {page==='Appearance'&&<div className="choice">{['System','Light','Dark'].map(n=><button key={n} onClick={()=>{appearance(n);go('Home')}}>{n}</button>)}</div>}
    {page==='Account'&&<><Access call={call}/><p>{d.name} · {z?'Footwear':'Operating'} partner</p><div className="choice"><button onClick={()=>exit(false)}>Sign out</button><button onClick={()=>{if(confirm('Sign out of all your online store sessions?'))exit(true)}}>Sign out everywhere</button></div></>}
    {pages.includes(page)&&<button className="plain link" onClick={()=>preference(page,true)}>{fav.includes(page)?'★ Remove from':'☆ Add to'} favourites</button>}
    </dialog>
  </>
}
function bodyMenu(toggle:boolean){
  const body=document.body;
  if(!toggle)body.classList.remove('menu');
  else body.classList.toggle(innerWidth>990?'mini':'menu');
}
function appearance(choice?:string){
  try{if(choice)localStorage.setItem('walkify-theme',choice);else choice=localStorage.getItem('walkify-theme')||'System'}catch{}
  document.body.classList.toggle('dark',choice==='Dark'||choice!=='Light'&&matchMedia('(prefers-color-scheme: dark)').matches);
}
export default function Portal(){
  const [data,set]=useState<Data|null>(null),[busy,working]=useState(true),[message,tell]=useState('');
  const seq=useRef(0),period=useRef(30);
  async function refresh(days:number,credentials?:object){
    const id=++seq.current;working(true);tell('');
    try{
      if(credentials)await call('login',credentials);
      const value:Data=await call('dashboard',{days});
      if(id===seq.current){period.current=days;set(value)}
    }catch(status){
      if(id!==seq.current)return;
      if(!credentials&&document.querySelector('dialog.products[open]')&&
        (status===502||status===429||status instanceof TypeError))return;
      set(null);
      tell(status===401?(credentials?'Check your email and password.':''):status===429?'Too many attempts. Try again later.':
        status===403||status===404||status===503?'Partner access is unavailable. Check the portal configuration and activation status.':
        'Connection unavailable. Reconnect and retry.');
    }finally{if(id===seq.current)working(false)}
  }
  async function exit(all:boolean){
    ++seq.current;set(null);working(true);tell('');
    try{await call(all?'all':'logout');tell('Signed out.')}
    catch{tell('Session revocation could not be confirmed. Reconnect and retry sign-out.')}
    finally{working(false)}
  }
  useEffect(()=>{
    const media=matchMedia('(prefers-color-scheme: dark)'),apply=()=>appearance();
    apply();media.addEventListener('change',apply);
    if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
    const check=()=>{if(document.visibilityState==='visible')void refresh(period.current)};
    const hide=()=>{if(document.hidden){document.body.classList.add('away')}else{document.body.classList.remove('away');if(document.querySelector('main')){check()}}};
    const restore=(e:PageTransitionEvent)=>{if(e.persisted)check()};
    document.addEventListener('visibilitychange',hide);window.addEventListener('pageshow',restore);
    void refresh(30);
    return ()=>{++seq.current;media.removeEventListener('change',apply);document.removeEventListener('visibilitychange',hide);window.removeEventListener('pageshow',restore)}
  },[]);
  useEffect(()=>{if(data){const t=setInterval(()=>{if(!document.hidden)void refresh(period.current)},60000);return ()=>clearInterval(t)}},[data]);
  if(data)return <Dashboard key={data.member} d={data} refresh={refresh} exit={exit} busy={busy}/>;
  return <div className="login"><div className="intro"><Brand/><div><h1>Walkify<br/><em>Online.</em></h1>
    <svg viewBox="0 0 520 148" aria-hidden>{Array.from({length:10},(_,i)=><path key={i} d={'M-10 '+(116-i*5)+' Q105 '+(109+i*8)+' 216 '+(53+i*7)+' T535 '+(23+i*9)} fill="none" stroke="#ff9456" opacity={1-i*.08} strokeWidth="2"/>)}</svg>
    </div><small>Partner workspace · Pakistan</small></div>
    <div className="sign"><form method="post" action="/api/partner" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void refresh(30,{email:String(f.get('email')).trim(),password:f.get('password')});e.currentTarget.reset()}}>
      <Brand/><div className="cap" style={{marginLeft:0}}>Online store</div><h1>Partner sign-in</h1><p className="sub">Use your Walkify e-commerce account.</p>
      <label>Email address<input required autoComplete="username" type="email" name="email" maxLength={254}/></label>
      <label>Password<input required type="password" minLength={12} maxLength={72} autoComplete="current-password" name="password"/></label>
      <button disabled={busy} className="cta">{busy?'Connecting…':'Sign in →'}</button>
      {message&&<p role="status" className="err">{message}</p>}
      {message&&message!=='Signed out.'&&<div className="choice"><button type="button" disabled={busy} onClick={()=>refresh(30)}>Retry connection</button>
      <button type="button" disabled={busy} onClick={()=>exit(false)}>Sign out</button></div>}
    </form></div></div>
}
