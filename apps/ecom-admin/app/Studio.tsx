import {useEffect,useRef,useState} from 'react';

type Block={kind:string,title:string,copy:string,link:string,label:string,image:string,alt:string,start:string,end:string,ids:string[]};
type Data={draft:Block[],released:Block[],version:number,releasedVersion:number};
type Call=(a:string,p?:object)=>Promise<any>;
type Item={id:string,title:string,sku:string,published:boolean,media:{url:string,alt:string}[]};
const kinds=['Banner','Announcement','Collection','Promotion','Media'];
const blank=(kind:string):Block=>({kind,title:'',copy:'',link:'',label:'',image:'',alt:'',start:'',end:'',ids:[]});
const imageOK=(s:string)=>/^https:\/\/(?:royal-step-n\.vercel\.app|res\.cloudinary\.com)\/[a-zA-Z0-9_.,%/-]+\.(?:jpg|jpeg|webp|png|avif)$/i.test(s);
function status(b:Block){
 if(b.kind==='Media')return 'Library only';
 if(b.start&&Date.parse(b.start+':00+05:00')>Date.now())return 'Scheduled';
 if(b.end&&Date.parse(b.end+':00+05:00')<=Date.now())return 'Expired';
 return 'In window';
}
function Picker({call,b,change}:{call:Call,b:Block,change:(p:Partial<Block>)=>void}){
 const [q,search]=useState(''),[items,list]=useState<Item[]>([]),[next,cursor]=useState(''),[error,fail]=useState('');
 const [busy,lock]=useState(false),seq=useRef(0);
 async function find(after=''){
  const n=++seq.current;lock(true);fail('');
  try{
   const r=await call('products',{q:q.trim(),after});
   if(n===seq.current){list(old=>after?old.concat(r.items):r.items);cursor(r.next||'')}
  }catch{if(n===seq.current)fail('Catalog unavailable. Check access and retry.')}
  finally{if(n===seq.current)lock(false)}
 }
 useEffect(()=>{list([]);cursor('');const t=setTimeout(()=>void find(),300);return ()=>{clearTimeout(t);++seq.current}},[q]);
 return <details><summary>Linked listings · {b.ids.length}/30</summary>
  <small>Publish selected listings in Products before releasing this draft.</small>
  {b.ids.map((id,i)=><button key={id} onClick={()=>change({ids:b.ids.filter(x=>x!==id)})}>Remove {i+1} · {items.find(x=>x.id===id)?.sku??id.slice(0,8)}</button>)}
  <input type="search" maxLength={64} aria-label="Find listing" placeholder="Search SKU or title" value={q} onChange={e=>search(e.target.value)}/>
  {error&&<p>{error}</p>}
  {items.map(x=><div className="opRow" key={x.id}><label><input type="checkbox" checked={b.ids.includes(x.id)}
    disabled={b.ids.length>=30&&!b.ids.includes(x.id)} onChange={e=>change({ids:e.target.checked?[...b.ids,x.id]:b.ids.filter(id=>id!==x.id)})}/>
    {x.sku} · {x.title} {x.published?'':'(draft)'}</label>
    {x.media[0]&&<button onClick={()=>change({image:x.media[0].url,alt:x.media[0].alt})}>Use cover</button>}</div>)}
  {!busy&&!items.length&&!error&&<small>No matching listings.</small>}
  {next&&<button disabled={busy} onClick={()=>void find(next)}>More listings</button>}
 </details>
}
export default function Studio({call}:{call:Call}){
 const [data,set]=useState<Data|null>(null),[draft,update]=useState<Block[]>([]),[index,select]=useState(0);
 const [busy,lock]=useState(true),[error,fail]=useState(''),[notice,say]=useState(''),[view,show]=useState('Edit');
 const attempt=useRef({key:'',requestId:''});
 const dirty=!!data&&JSON.stringify(draft)!==JSON.stringify(data.draft),b=draft[index];
 async function read(){
  lock(true);fail('');say('');
  try{const r:Data=await call('content');set(r);update(r.draft);select(0);show('Edit')}
  catch{fail('Unable to load content. Check the API deployment and partner session.')}finally{lock(false)}
 }
 useEffect(()=>{void read()},[]);
 function apply(blocks:Block[],i:number){update(blocks);select(Math.max(0,i));say('');fail('')}
 function change(p:Partial<Block>){apply(draft.map((x,i)=>i===index?{...x,...p}:x),index)}
 function move(to:number){const rows=draft.slice();rows.splice(index,1);rows.splice(to,0,b);apply(rows,to)}
 async function save(operation:string){
  if(!data||busy)return;
  if(operation==='SAVE'){
   const invalid=draft.findIndex(x=>!x.title.trim()||(x.kind==='Media'&&!x.image)||
    (x.image&&(!imageOK(x.image)||!x.alt.trim()))||!!x.link!==!!x.label.trim()||
    (x.link&&!/^\/(?!\/)[a-zA-Z0-9_/-]*(?:\?[a-zA-Z0-9_=&-]+)?$/.test(x.link))||
    (x.start&&x.end&&x.start>=x.end)||[x.title,x.alt,x.copy,x.label].some(v=>/[<>]/.test(v)));
   if(invalid>=0){select(invalid);show('Edit');fail('Check block '+(invalid+1)+' for a title, valid image and alt text, link and button pair, plain text and dates.');return}
  }else if(dirty||!confirm(operation==='RELEASE'?'Replace the release with the saved draft? Public access remains separately controlled.':'Withdraw all released blocks and retain the draft?'))return;
  const payload={operation,version:data.version,blocks:operation==='SAVE'?draft:[]};
  const key=JSON.stringify(payload);
  if(new TextEncoder().encode(key).length>52500)return fail('Draft is too large. Shorten copy or remove blocks.');
  if(key!==attempt.current.key)attempt.current={key,requestId:crypto.randomUUID()};
  lock(true);fail('');say('');
  try{
   const r=await call('saveContent',{...payload,requestId:attempt.current.requestId});
   const fresh:Data=await call('content');set(fresh);update(fresh.draft);select(0);
   say(fresh.version!==r.version?'Another edit followed yours. Latest version loaded.':
    operation==='SAVE'?'Draft saved. Release unchanged.':operation==='RELEASE'?'Release prepared. Storefront access is separately controlled.':'Release withdrawn.');
  }catch(e){fail(e===409?'Check listing eligibility and revision. Reload if another partner edited the draft.':
    e===400||e===413?'Check field lengths and draft size.':'Unable to confirm the result. Reload before making another change.')}
  finally{lock(false)}
 }
 function field(k:Exclude<keyof Block,'ids'|'kind'|'copy'>,title:string,max:number){
  return <label>{title}<input maxLength={max} type={k==='start'||k==='end'?'datetime-local':'text'} value={b[k]} onChange={e=>change({[k]:e.target.value})}/></label>
 }
 const preview=view==='Released'?data?.released??[]:draft;
 return <section className="ops studio" data-writing={busy?'yes':undefined} data-dirty={dirty?'yes':undefined}>
  <div className="opHero"><strong>Content studio</strong><span>Revision {data?.version??0} {dirty?'· Unsaved':''} · Release {data?.releasedVersion||'None'}</span></div>
  <small>Partner workspace · Schedules use Karachi time. Promotional copy does not change prices or checkout totals.</small>
  {busy&&<p role="status">Working…</p>}
  {notice&&<p role="status" className="opSuccess">{notice}</p>}
  {error&&<div role="alert">{error}</div>}
  <fieldset disabled={busy}>
   <div className="opTabs">{['Edit','Draft preview','Released'].map(x=><button key={x} aria-pressed={view===x} onClick={()=>show(x)}>{x}</button>)}
    <button onClick={()=>{if(!dirty||confirm('Discard edits and load the latest draft?'))void read()}}>Reload</button></div>
   {data&&view==='Edit'&&<>
    <div className="opRow">{kinds.map(k=><button key={k} disabled={draft.length>=60} onClick={()=>apply([...draft,blank(k)],draft.length)}>＋ {k}</button>)}</div>
    {!draft.length&&<p>Add a block above. Use Media for reusable hosted images.</p>}
    {!!draft.length&&<div className="studioCols"><div className="studioList">
     {draft.map((x,i)=><button key={i} aria-pressed={index===i} onClick={()=>select(i)}><small>{i+1} · {x.kind}</small>{x.title||'Untitled'}</button>)}
    </div><div>
    <div className="opRow"><button disabled={!index} onClick={()=>move(index-1)}>↑ Earlier</button><button disabled={index===draft.length-1} onClick={()=>move(index+1)}>↓ Later</button>
     <button disabled={draft.length>=60} onClick={()=>apply([...draft,{...b,title:b.title.slice(0,112)+' copy'}],draft.length)}>Duplicate</button>
     <button onClick={()=>{if(confirm('Remove this block from the draft?'))apply(draft.filter((_,i)=>i!==index),index-1)}}>Remove</button></div>
    {field('title',b.kind+' title',120)}
    {b.kind!=='Media'&&<><label>Plain text<textarea rows={3} maxLength={1200} value={b.copy} onChange={e=>change({copy:e.target.value})}/></label>
     <div className="opCols">{field('label','Button text',40)}{field('link','Store path · /category/men',240)}</div>
     <div className="opCols">{field('start','Start · optional',24)}{field('end','End · optional',24)}</div>
     <label>Copy image from library<select value="" onChange={e=>{const x=draft[Number(e.target.value)];if(e.target.value)change({image:x.image,alt:x.alt})}}>
      <option value="">Choose a saved image</option>{draft.map((x,i)=>x.kind==='Media'&&x.image?<option key={i} value={i}>{x.title}</option>:null)}</select></label></>}
    {field('image','HTTPS image URL',1024)}
    <small>res.cloudinary.com or royal-step-n.vercel.app · JPG, PNG, WebP or AVIF, without query parameters.</small>
    {imageOK(b.image)&&<img alt={b.alt} referrerPolicy="no-referrer" src={b.image}/>}
    {field('alt','Image description',160)}
    {b.kind!=='Media'&&<Picker key={index} call={call} b={b} change={change}/>}
    </div></div>}
   </>}
   {view!=='Edit'&&<><p>Content preview in display order · includes scheduled and expired items.</p>
    {!preview.length&&<p>No blocks in this version.</p>}
    {preview.map((x,i)=><div className="studioPreview" key={i}>
     <small>{x.kind} · {status(x)} · {x.ids.length} linked listings</small>
     {imageOK(x.image)&&<img src={x.image} referrerPolicy="no-referrer" alt={x.alt}/>}
     <h3>{x.title}</h3><p>{x.copy}</p>{x.link&&<strong>{x.label} → {x.link}</strong>}
    </div>)}</>}
   {data&&<div className="opRow">
    <button className="cta" disabled={!dirty} onClick={()=>void save('SAVE')}>Save draft</button>
    <button disabled={dirty||!draft.some(x=>x.kind!=='Media')} onClick={()=>void save('RELEASE')}>Release saved draft</button>
    <button disabled={dirty||!data.releasedVersion} onClick={()=>void save('WITHDRAW')}>Withdraw release</button>
    {data.releasedVersion>0&&<button onClick={()=>{if(confirm('Replace the working draft with the released copy?')){apply(data.released,0);show('Edit')}}}>Copy release to draft</button>}
   </div>}
  </fieldset>
 </section>
}
