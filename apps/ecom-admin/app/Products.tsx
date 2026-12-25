import {useEffect,useRef,useState} from 'react';

type Photo={url:string,alt:string};
type Listing={
  id:string,sku:string,title:string,description:string,price?:string,media:Photo[],
  size:string,color:string,version:number,onlineUnitCost:string|null,
  published:boolean,inStock:boolean,allocated:number,held:number,available:number,
  lowAt:number,target:number,lowStock:boolean,pending:null|{quantity:number,automatic:boolean}
};
type Page={items:Listing[],next:string|null};
type Props={call:(action:string,payload:object)=>Promise<any>,refresh:()=>void};
const money=(v:number)=>'PKR '+v.toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
function photo(raw:string){
  try{
    const u=new URL(raw);
    if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&
       ['res.cloudinary.com','royal-step-n.vercel.app'].includes(u.hostname)&&
       /\.(?:webp|png|jpe?g|avif)$/i.test(u.pathname)&&u.href.length<=1024)return u.href;
  }catch{}
  return '';
}
function message(e:unknown){
  if(e===401)return 'Session expired. Sign in again.';
  if(e===404)return 'Catalog access is switched off. Contact the deployment administrator.';
  if(e===403)return 'Catalog access denied.';
  if(e===409)return 'Check the latest stock, cost and listing version. Reload before retrying.';
  if(e===400||e===413)return 'Check the field values and photo links.';
  if(e===429)return 'Too many requests. Wait before retrying.';
  return 'Connection interrupted. Reload to confirm whether the change was saved.';
}
export default function Products({call,refresh}:Props){
  const [rows,setRows]=useState<Listing[]>([]),[next,cursor]=useState<string|null>(null);
  const [q,search]=useState(''),[filter,select]=useState('All'),[loading,load]=useState(true);
  const [issue,error]=useState(''),[notice,say]=useState(''),[revision,reload]=useState(0);
  const [item,open]=useState<Listing|null>(null),seq=useRef(0);
  async function read(after:string){
    const id=++seq.current;
    load(true);error('');
    try{
      const result:Page=await call('products',{after,q:q.trim()});
      if(id!==seq.current)return;
      setRows(old=>after?[...old,...result.items]:result.items);
      cursor(result.next);
    }catch(e){if(id===seq.current)error(message(e))}
    finally{if(id===seq.current)load(false)}
  }
  useEffect(()=>{
    setRows([]);cursor(null);load(true);error('');
    const t=setTimeout(()=>void read(''),250);
    return ()=>{clearTimeout(t);++seq.current};
  },[q,revision]);
  const shown=rows.filter(r=>filter==='All'||(filter==='Low stock'?r.lowStock:
    filter==='Requested'?!!r.pending:filter==='Published'?r.published:!r.published));
  if(item)return <Editor row={item} call={call} done={text=>{
    open(null);say(text);
    if(text){reload(x=>x+1);refresh()}
  }}/>;
  return <section className="cat">
    <div className="catTools">
      <input type="search" aria-label="Find products" placeholder="Search title or SKU" maxLength={64}
        value={q} onChange={e=>{say('');search(e.target.value)}}/>
      <select aria-label="Filter loaded listings" value={filter} onChange={e=>select(e.target.value)}>
        {['All','Published','Drafts','Low stock','Requested'].map(x=><option key={x}>{x}</option>)}
      </select>
      <button onClick={()=>{say('');reload(x=>x+1)}}>Refresh</button>
    </div>
    {notice&&<p role="status">{notice}</p>}
    {issue&&<p role="alert">{issue}</p>}
    <small>{shown.length} shown · {rows.length} loaded · Filters apply to loaded listings</small>
    {shown.map(r=><button className="productLine" key={r.id} onClick={()=>{open(r);say('')}}>
      {photo(r.media[0]?.url??'')?<img alt="" src={r.media[0].url} referrerPolicy="no-referrer"/>:<b>W</b>}
      <span><strong>{r.title}</strong><small>{r.sku} · {r.color} · Size {r.size}</small></span>
      <span>{r.price?money(+r.price):'Set price'}<small>{r.published?(r.inStock?'Published':'Published · unavailable'):'Draft'}</small></span>
      <span>{r.available} free<small>{r.pending?r.pending.quantity+' requested':r.lowStock?'Low stock':'Stock OK'}</small></span>
    </button>)}
    {loading?<p role="status">Loading products…</p>:!issue&&!shown.length&&<p>{q||rows.length?
      'No matches in the loaded listings.':'No products offered yet. The warehouse must offer a footwear SKU first.'}</p>}
    {next&&<button disabled={loading} onClick={()=>void read(next)}>Load more</button>}
  </section>
}

function Editor({row:r,call,done}:{row:Listing,call:Props['call'],done:(text:string)=>void}){
  const [draft,set]=useState({...r,price:r.price??''}),[qty,amount]=useState(String(Math.max(1,r.target-r.available)));
  const [busy,lock]=useState(false),[issue,error]=useState(''),[url,link]=useState(''),[alt,label]=useState('');
  const previous=useRef({key:'',requestId:''});
  const {title,description,price,lowAt,target,published,media}=draft;
  const dirty=!!(url||alt)||JSON.stringify(draft)!==JSON.stringify({...r,price:r.price??''});
  const cost=Number(r.onlineUnitCost),spread=Number(price)-cost;
  function add(){
    const src=photo(url);
    if(!src||!alt.trim()||media.some(i=>i.url===src))return error('Add a unique supported image URL and a description.');
    set({...draft,media:[...media,{url:src,alt:alt.trim()}]});link('');label('');error('');
  }
  function move(i:number,to:number){
    const list=media.slice(),[v]=list.splice(i,1);
    if(to>=0)list.splice(to,0,v);
    set({...draft,media:list});
  }
  async function submit(stock:boolean){
    if(busy)return;
    if(stock&&dirty)return error('Save or discard edits before requesting stock.');
    if(!stock){
      if(url||alt)return error('Add the pending photo or clear both photo fields.');
      if(!title.trim()||!(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/).test(price)||Number(price)<=0||
        !Number.isInteger(lowAt)||!Number.isInteger(target)||target<=lowAt||media.some(p=>!p.alt.trim()))
        return error('Check title, price, photo descriptions and stock thresholds. Target must exceed the low level.');
      if(published&&(!cost||cost<=0))return error('Publishing requires a reconciled footwear cost.');
      if(published&&spread<=0&&!confirm('Price is at or below footwear cost. Save anyway?'))return;
    }
    const action=stock?'requestStock':'saveProduct';
    const payload=stock?{quantity:+qty}:{title,description,price,lowAt,target,published,media};
    const key=JSON.stringify(payload);
    if(previous.current.key!==key)previous.current={key,requestId:crypto.randomUUID()};
    lock(true);error('');
    try{
      await call(action,{...payload,listingId:r.id,version:r.version,requestId:previous.current.requestId});
      done(stock?'Restock request sent for warehouse review.':'Listing saved. Public visibility also depends on store activation and availability.');
    }catch(e){error(message(e));lock(false)}
  }
  return <section className="cat" data-dirty={dirty?'yes':undefined} data-writing={busy?'yes':undefined}>
    <div className="catTools"><button disabled={busy} onClick={()=>{if(!dirty||confirm('Discard unsaved changes?'))done('')}}>← Listings</button>
      <strong>{r.sku} · {r.color} · Size {r.size}</strong></div>
    <fieldset disabled={busy}>
    <form onSubmit={e=>{e.preventDefault();void submit(false)}}>
      <div className="catCols"><div>
        <label>Online title<input required maxLength={160} value={title} onChange={e=>set({...draft,title:e.target.value})}/></label>
        <label>Description<textarea rows={4} maxLength={4000} value={description} onChange={e=>set({...draft,description:e.target.value})}/></label>
        <label>Selling price · PKR<input required inputMode="decimal" value={price} onChange={e=>set({...draft,price:e.target.value})}/></label>
        <div className="catBox">Footwear cost · {cost?money(cost):'Unavailable'}
          <small>{cost&&+price>0?money(spread)+' gross margin · '+(spread/+price*100).toFixed(1)+'% before expenses':'Margin requires a price and cost'}</small></div>
        <div className="catCols">{(['lowAt','target'] as const).map(k=><label key={k}>{k==='lowAt'?'Low at':'Target'}
          <input type="number" required min={k==='lowAt'?0:1} max={k==='lowAt'?999999:1000000}
            value={Number.isNaN(draft[k])?'':draft[k]} onChange={e=>set({...draft,[k]:e.target.valueAsNumber})}/></label>)}</div>
        <small>Published listings at or below the low level can trigger automatic replenishment requests.</small>
      </div><div>
        <h3>Gallery · {media.length}/8</h3>
        {media.map((p,i)=><div key={p.url} className="photoLine">
          <img src={p.url} alt={p.alt} referrerPolicy="no-referrer"/>
          <div><small>{i?'Photo '+(i+1):'Cover photo'}</small>
          <input aria-label={'Photo description '+(i+1)} required maxLength={160} value={p.alt}
            onChange={e=>set({...draft,media:media.map((v,j)=>i===j?{...v,alt:e.target.value}:v)})}/>
          <div className="catTools"><button type="button" disabled={!i} aria-label="Move up" onClick={()=>move(i,i-1)}>↑</button>
          <button type="button" disabled={i===media.length-1} aria-label="Move down" onClick={()=>move(i,i+1)}>↓</button>
          <button type="button" onClick={()=>move(i,-1)}>Remove</button></div></div></div>)}
        {media.length<8&&<>
          <small>Public HTTPS images from res.cloudinary.com or royal-step-n.vercel.app · JPG, PNG, WebP or AVIF without query parameters.</small>
          <label>Photo URL<input type="url" maxLength={1024} value={url} onChange={e=>link(e.target.value)}/></label>
          <label>Photo description<input maxLength={160} value={alt} onChange={e=>label(e.target.value)}/></label>
          <button type="button" onClick={add}>＋ Add photo</button></>}
      </div></div>
      <div className="catTools"><label><input type="checkbox" checked={published} onChange={e=>set({...draft,published:e.target.checked})}/> Published</label>
        <button className="cta" disabled={!dirty}>Save listing</button></div>
    </form>
    <div className="catBox"><strong>Online inventory</strong>
      <p>{r.allocated} allocated · {r.held} held · {r.available} available</p>
      {r.pending?<p>{r.pending.automatic?'Automatic':'Manual'} request pending · {r.pending.quantity} pairs</p>:
        <form className="catTools" onSubmit={e=>{e.preventDefault();void submit(true)}}>
          <input aria-label="Request quantity" required type="number" min="1" max="1000000" value={qty} onChange={e=>amount(e.target.value)}/>
          <button disabled={dirty}>Request stock</button>{dirty&&<small>Save changes first.</small>}</form>}
    </div></fieldset>
    {busy&&<p role="status">Saving…</p>}
    {issue&&<div role="alert">{issue}<button disabled={busy} onClick={()=>{if(!dirty||confirm('Discard changes and reload?'))done('Refreshing listings…')}}>Reload listings</button></div>}
  </section>
}
