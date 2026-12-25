import {useState,useEffect,useRef} from 'react';

type Call=(a:string,p:object)=>Promise<any>;
type Save=(op:string,data:object,summary:string)=>void;
type Carrier={version:number,code:string,name:string,active:boolean,preferred:boolean,mode:string};
type EventRow={createdAt:string,action:string};
type Order={id:string,number:string,status:string,method:string,paymentStatus:string,version:number,createdAt:string,total:string,
  customerName:string,phone:string,city:string,address:string,shipping:string,codDue:string,
  cod?:{state:string,requested:string,credited:string},history:EventRow[],
  shipment?:{version:number,status:string,tracking:string,packedAt:string,carrier:{name:string,code:string}},
  lines:{sku:string,title:string,size:string,color:string,hold:{quantity:number,unitPrice:string,status:string,transfer?:{status:string}}}[]};
type Case={id:string,reference:string,version:number,status:string,kind:string,reason:string,quantity:number,received:number,
  line:{title:string,sku:string,order:{number:string}},replacementSku:string,route:string,branchCode:string,tracking:string,deadline:string,
  sellable:number,damaged:number,quarantine:number,authorized:number,refundLimit:string};
type Zone={region:string,cities:string,fee:string};
type Policy={version:number,branch:boolean,courier:boolean,refundDays:number,exchangeDays:number,sendDays:number};
type Delivery={version:number,rules?:{base:string,freeFrom:string,zones:{region:string,fee:string,cities:string[]}[]}};
type Profile={recentOutcomes:{sample:number,delivered:number,refused:number,returnedToOrigin:number},history:{number:string,total:string,status:string,shipment?:{status:string}}[]};
const tabs=['orders','returns','delivery','carriers','policy'];
const names=['Orders','Returns','Delivery fees','Couriers','Return policy'];
const cash=(n:string)=>'PKR '+Number(n).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2});
const date=(v:string)=>new Date(v).toLocaleString('en-PK',{timeZone:'Asia/Karachi'});
const words=(s:string)=>s.replace(/_/g,' ').toLowerCase();
const explain=(e:unknown)=>e===404?'This service is disabled or the record is unavailable.':e===401?'Session expired. Sign in again.':
  e===403?'Access denied.':e===409?'The record changed or the action is unavailable. Check its status and reload.':
  e===400||e===413?'Check the required values and field lengths.':e===429?'Too many attempts. Try again later.':'Connection interrupted. Reload to check the result before retrying.';
const value=(f:FormData,k:string)=>String(f.get(k)??'').trim();
function Timeline({events}:{events:EventRow[]}){
  return <details><summary>Activity · {events.length}</summary>{events.map((x,i)=><p key={i}>{date(x.createdAt)} · {words(x.action)}</p>)}</details>
}
function Field({name,title,initial='',min,max}:{name:string,title:string,initial?:string|number,min?:number,max?:number}){
  return <label>{title}<input required name={name} defaultValue={initial} type={min===undefined?'text':'number'} min={min} max={max} maxLength={300}/></label>
}
export default function Operations({call,refresh}:{call:Call,refresh:()=>void}){
  const [tab,choose]=useState('orders'),[rows,list]=useState<any[]>([]),[detail,open]=useState<any>(null);
  const [extra,more]=useState<any>(null),[couriers,setCarriers]=useState<Carrier[]|null>(null);
  const [q,search]=useState(''),[cursor,next]=useState<string>(),[busy,lock]=useState(true),[dirty,edit]=useState(false);
  const [issue,fail]=useState(''),[notice,say]=useState(''),[writing,write]=useState(false);
  const serial=useRef(0),attempt=useRef({key:'',requestId:''});
  const api=(op:string,p:object={})=>call('operations',{op,...p});
  const safe=()=>!dirty||confirm('Discard unsaved entries?');
  async function read(t:string,after?:string,selected?:any,success=''){
    const n=++serial.current;
    lock(true);fail('');say(success);edit(false);choose(t);open(null);more(null);setCarriers(null);
    if(!after&&!selected){list([]);next(undefined);search('')}
    try{
      if(selected){
        if(t==='orders'){
          const id=selected.id;
          const [o,p,c]=await Promise.all([api('order',{id}),api('profile',{id}).catch(()=>null),api('carriers').catch(()=>null)]);
          if(n===serial.current){open(o);more(p);setCarriers(c)}
        }else{
          const history=await api('history',{id:selected.id});
          if(n===serial.current){open(selected);more(history)}
        }
      }else{
        const data=await api(t,{after});
        if(n!==serial.current)return;
        if(t==='orders'||t==='returns'){
          list(old=>after?old.concat(data):data);
          const last=data[data.length-1];
          next(data.length===50?(t==='orders'?last.id:last.reference):undefined);
        }else open(data);
      }
    }catch(e){if(n===serial.current)fail(explain(e))}
    finally{if(n===serial.current)lock(false)}
  }
  useEffect(()=>{void read('orders');return ()=>{++serial.current}},[]);
  async function save(op:string,data:object,summary:string){
    if(busy||!confirm(summary+'?'))return;
    const key=JSON.stringify([op,data]);
    if(attempt.current.key!==key)attempt.current={key,requestId:crypto.randomUUID()};
    lock(true);write(true);fail('');say('');
    try{
      await api(op,{data:{...data,requestId:attempt.current.requestId}});
      attempt.current={key:'',requestId:''};
      write(false);refresh();
      await read(tab,undefined,undefined,'Saved · '+summary);
    }catch(e){fail(explain(e));lock(false);write(false)}
  }
  const queue=tab==='orders'||tab==='returns',orders=tab==='orders';
  const matches=rows.filter(x=>[x.number,x.reference,x.line?.order.number,x.line?.sku,x.kind,x.status,x.shipment?.tracking,x.shipment?.status].join(' ').toLowerCase().includes(q.trim().toLowerCase()));
  return <section className="ops" data-dirty={dirty?'yes':undefined} data-writing={writing?'yes':undefined}>
    <div className="opTabs">{tabs.map((t,i)=><button key={t} aria-pressed={t===tab} disabled={busy} onClick={()=>safe()&&void read(t)}>{names[i]}</button>)}</div>
    {notice&&<p className="opSuccess" role="status">{notice}</p>}
    {busy&&<p role="status">{writing?'Saving…':'Loading…'}</p>}
    {queue&&!detail&&<>
      <div className="opRow"><input type="search" aria-label="Filter loaded records" placeholder="Filter loaded records by number, status or tracking" value={q} onChange={e=>search(e.target.value)}/>
        <button disabled={busy} onClick={()=>void read(tab)}>Refresh</button></div>
      <small>{matches.length} matches · {rows.length} loaded</small>
      {matches.map(x=><button disabled={busy} className="opItem" key={x.id} onClick={()=>void read(tab,undefined,x)}>
        <span><strong>{orders?x.number:x.reference}</strong><small>{date(x.createdAt)}</small></span>
        <span>{orders?cash(x.total):x.line.order.number}<small>{orders?x.method:x.kind+' · '+x.line.sku}</small></span>
        <span>{words(x.status)}<small>{orders?x.shipment?.tracking||x.shipment?.status:x.route}</small></span></button>)}
      {!busy&&!issue&&!matches.length&&<p>{rows.length?'No matches in loaded records.':'No '+tab+' yet.'}</p>}
      {cursor&&<button disabled={busy} onClick={()=>void read(tab,cursor)}>Load more</button>}
    </>}
    {detail&&<fieldset disabled={busy} onChange={()=>edit(true)}>
      {queue&&<button onClick={()=>{if(safe()){open(null);edit(false);fail('')}}}>← Back to list</button>}
      {tab==='orders'&&<OrderCard o={detail} profile={extra} carriers={couriers} save={save}/>}
      {tab==='returns'&&<ReturnCard c={detail} history={extra} save={save}/>}
      {tab==='delivery'&&<Fees data={detail} save={save} mark={()=>edit(true)}/>}
      {tab==='carriers'&&<Couriers rows={detail} save={save}/>}
      {tab==='policy'&&<Rules p={detail} save={save}/>}
    </fieldset>}
    {issue&&<div role="alert">{issue}<button disabled={busy} onClick={()=>safe()&&void read(tab)}>Reload</button></div>}
  </section>
}
const transit:Record<string,string[]>={
 DISPATCHED:['IN_TRANSIT','ATTEMPTED','DELIVERED','REFUSED','RETURNING'],
 IN_TRANSIT:['ATTEMPTED','DELIVERED','REFUSED','RETURNING'],ATTEMPTED:['ATTEMPTED','IN_TRANSIT','DELIVERED','REFUSED','RETURNING'],
 REFUSED:['RETURNING'],RETURNING:['RTO_ARRIVED']
};
function OrderCard({o,profile,carriers,save}:{o:Order,profile:Profile|null,carriers:Carrier[]|null,save:Save}){
  const [action,pick]=useState('');
  const s=o.shipment,p=profile?.recentOutcomes,placed=o.status==='PLACED',confirmed=o.status==='CONFIRMED',ready=o.status==='READY';
  const state=o.cod?.state??'STANDARD',options:string[]=[];
  if(placed&&['STANDARD','VERIFIED'].includes(state))options.push('CONFIRM');
  if((placed||confirmed)&&o.paymentStatus==='PENDING'&&!s?.tracking&&!Number(o.cod?.credited)&&o.lines.every(x=>x.hold.status==='HELD'))options.push('CANCEL');
  if(placed&&o.method==='COD'&&profile&&['STANDARD','REQUESTED'].includes(state))options.push(state==='STANDARD'?'REQUEST':'WAIVE');
  if(confirmed&&o.lines.every(x=>x.hold.transfer?.status==='RECEIVED'))options.push('READY');
  if((confirmed||ready)&&carriers&&o.method==='COD'){
    if(!s?.tracking&&carriers.some(x=>x.active))options.push('SELECT');
    if(s&&ready&&!s.packedAt)options.push('PACK');
    if(s&&!s.tracking&&(s.packedAt||carriers.some(x=>x.code===s.carrier.code&&x.mode==='CONFIRM')))options.push('BOOK');
    if(s?.status==='BOOKED')options.push('VOID');
    options.push(...(transit[s?.status??'']??[]));
  }
  const labels:Record<string,string>={REQUEST:'Request advance',WAIVE:'Waive unpaid advance',SELECT:'Select courier',BOOK:'Record manual booking',VOID:'Record courier cancellation',READY:'Mark ready',PACK:'Verify packed pairs'};
  return <>
    <div className="opHero"><strong>{o.number} · {words(o.status)}</strong><span>{cash(o.total)} · {o.paymentStatus}</span></div>
    <div className="opCols"><div><h3>{o.customerName}</h3><p>{o.phone} · {o.city}</p><p>{o.address}</p>
      <p>Delivery {cash(o.shipping)} · COD due {cash(o.codDue)}</p>
      <small>Advance {state} · Requested {cash(o.cod?.requested??'0')} · Credited {cash(o.cod?.credited??'0')}</small></div>
      <div><h3>Customer history</h3>{p&&profile?<><p>{p.sample} recent orders · {p.delivered} delivered · {p.refused} refused · {p.returnedToOrigin} returned to origin</p>
      <details><summary>Previous COD orders</summary>{profile.history.map(x=><p key={x.number}>{x.number} · {x.shipment?.status??x.status} · {cash(x.total)}</p>)}</details></>:<p>Profile unavailable</p>}</div></div>
    {o.lines.map(x=><div className="opItem" key={x.sku}><strong>{x.title} · {x.sku}</strong><span>{x.color} · {x.size} · {x.hold.quantity} × {cash(x.hold.unitPrice)}</span><small>{x.hold.transfer?.status??x.hold.status}</small></div>)}
    <p>{s?s.carrier.name+' · '+s.status+' · '+(s.tracking||'No tracking number')+(s.packedAt?' · Packed':''):carriers?'No courier assigned':'Courier service unavailable'}</p>
    {confirmed&&!options.includes('READY')&&<small>Complete warehouse transfer receipts before marking ready.</small>}
    {s?.status==='BOOKED'&&s.packedAt&&<small>Dispatch requires warehouse authorization.</small>}
    <Timeline events={o.history}/>
    {!!options.length&&<form onSubmit={e=>{
      e.preventDefault();const f=new FormData(e.currentTarget),note=value(f,'reason'),summary=(labels[action]||words(action))+' · '+o.number;
      if(!note)return;
      if(action==='REQUEST'&&!(Number(f.get('amount'))>0&&Number(f.get('amount'))<Number(o.total)))return alert('Enter a positive advance below the order total.');
      const common={orderId:o.id,action,version:o.version,reason:note};
      if(['CANCEL','CONFIRM','READY'].includes(action))return save('decide',common,summary);
      if(['REQUEST','WAIVE'].includes(action))return save('advance',{...common,reference:'',amount:value(f,'amount')||'0'},summary+' · PKR '+(value(f,'amount')||'0'));
      const items=action==='PACK'?o.lines.map((l,i)=>({sku:l.sku,quantity:Number(f.get('pair'+i))})):undefined;
      if(items?.some((x,i)=>x.quantity!==o.lines[i].hold.quantity))return alert('Packed quantities must match the order.');
      save('ship',{orderId:o.id,action,version:s?.version??0,note,items,code:value(f,'code')||undefined,tracking:value(f,'tracking')||undefined},summary);
    }}>
      <label>Next action<select required value={action} onChange={e=>pick(e.target.value)}><option value="">Choose action</option>{options.map(a=><option key={a} value={a}>{labels[a]||words(a)}</option>)}</select></label>
      {action&&<div key={action}>
        {action==='REQUEST'&&<Field title="Partial advance · PKR" name="amount"/>}
        {action==='SELECT'&&<label>Active courier<select name="code" required>{carriers?.filter(c=>c.active).map(c=><option key={c.code} value={c.code}>{c.name}</option>)}</select></label>}
        {['BOOK','VOID'].includes(action)&&<Field name="tracking" title={action==='VOID'?'Re-enter tracking after cancellation with courier':'Courier tracking number'}/>}
        {action==='PACK'&&o.lines.map((x,i)=><Field key={i} name={'pair'+i} title={x.sku+' · physically counted pairs'} min={1} max={100}/>)}
        <Field name="reason" title="Reason or supporting reference"/>
        <button className="cta">{labels[action]||words(action)}</button>
      </div>}
    </form>}
  </>
}
function ReturnCard({c,history,save}:{c:Case,history:EventRow[],save:Save}){
  const [action,pick]=useState('');
  const allowed:Record<string,string[]>={REQUESTED:['APPROVE','REJECT'],APPROVED:['EXPIRE'],ROUTED:['RECEIVE','EXPIRE'],
    DECLARED:['RECEIVE'],RECEIVED:['RECEIVE','INSPECT'],INSPECTED:['AUTHORIZE','DECLINE']};
  const options=(allowed[c.status]??[]).filter(a=>a==='EXPIRE'?c.deadline&&Date.parse(c.deadline)<Date.now():a!=='RECEIVE'||c.received<c.quantity);
  return <>
    <div className="opHero"><strong>{c.reference} · {c.kind}</strong><span>{c.status}</span></div>
    <h3>{c.line.order.number} · {c.line.title} · {c.line.sku}</h3>
    <p>{c.reason}</p>
    {c.replacementSku&&<p>Replacement · {c.replacementSku}</p>}
    <p>{c.route??'Awaiting route'} {c.branchCode} {c.tracking} {c.deadline&&' · Deadline '+date(c.deadline)}</p>
    <p>{c.quantity} requested · {c.received} received · {c.authorized} authorized</p>
    <small>{c.sellable} sellable · {c.damaged} damaged · {c.quarantine} quarantined · Refund limit {cash(c.refundLimit)}</small>
    <Timeline events={history}/>
    <p>After approval the customer chooses a route. Branches forward parcels without POS entry. Record receipt only after arrival at the central warehouse.</p>
    {!!options.length&&<form onSubmit={e=>{
      e.preventDefault();const f=new FormData(e.currentTarget);
      const counts=action==='INSPECT'?{sellable:Number(f.get('sellable')),damaged:Number(f.get('damaged')),quarantine:Number(f.get('quarantine'))}:undefined;
      if(counts&&counts.sellable+counts.damaged+counts.quarantine!==c.received)return alert('Classify exactly the received quantity.');
      save('return',{caseId:c.id,version:c.version,action,note:value(f,'note'),...counts,
        quantity:f.has('quantity')?Number(f.get('quantity')):undefined},words(action)+' · '+c.reference);
    }}>
      <label>Review action<select required value={action} onChange={e=>pick(e.target.value)}><option value="">Choose action</option>{options.map(x=><option key={x} value={x}>{words(x)}</option>)}</select></label>
      {action&&<div key={action}>
        {action==='RECEIVE'&&<Field title="Pairs received now at central warehouse" name="quantity" min={1} max={c.quantity-c.received}/>}
        {action==='AUTHORIZE'&&<Field name="quantity" title="Pairs to authorize · no payment or stock posting" min={1} max={c.received}/>}
        {action==='INSPECT'&&<>
          {c.received<c.quantity&&<p>Partial receipt. Inspection ends further receipts for this case.</p>}
          {['sellable','damaged','quarantine'].map(k=><Field key={k} title={k} name={k} min={0} max={c.received}/>)}</>}
        <Field name="note" title="Review note"/><button className="cta">{words(action)}</button>
      </div>}
    </form>}
  </>
}
function Fees({data,save,mark}:{data:Delivery,save:Save,mark:()=>void}){
  const [zones,set]=useState<Zone[]>(()=>data.rules?.zones.map(z=>({...z,cities:z.cities.join(', ')}))??[]);
  return <form onSubmit={e=>{
    e.preventDefault();const f=new FormData(e.currentTarget);
    const rules=zones.map(z=>({...z,cities:z.cities.split(',').map(x=>x.trim()).filter(Boolean)}));
    const cities=rules.flatMap(z=>z.cities.map(x=>x.toLowerCase()));
    if(rules.some(z=>!z.cities.length)||new Set(cities).size!==cities.length)return alert('List each city once and include at least one city per zone.');
    save('saveDelivery',{version:data.version,base:value(f,'base'),freeFrom:value(f,'freeFrom'),zones:rules},'Save delivery fees for future orders');
  }}>
    <h3>National delivery · PKR</h3>
    <div className="opCols"><Field title="Standard fee" name="base" initial={data.rules?.base}/>
      <Field title="Free delivery from · 0 disables" name="freeFrom" initial={data.rules?.freeFrom}/></div>
    {zones.map((z,i)=><div className="opItem" key={i}>
      {(['region','cities','fee'] as const).map(k=><label key={k}>{k==='cities'?'Cities, comma separated':k}
        <input required value={z[k]} onChange={e=>set(zones.map((r,j)=>j===i?{...r,[k]:e.target.value}:r))}/></label>)}
      <button type="button" onClick={()=>{mark();set(zones.filter((_,j)=>j!==i))}}>Remove zone</button></div>)}
    <div className="opRow"><button type="button" disabled={zones.length>=50} onClick={()=>{mark();set([...zones,{region:'',cities:'',fee:''}])}}>＋ Add zone</button>
      <button className="cta">Save fees</button></div>
  </form>
}
function Couriers({rows,save}:{rows:Carrier[],save:Save}){
  return <><p>Queue mode sets when a parcel enters the booking queue. Record the tracking number after booking with the courier.</p>
    {[...rows,{code:'',name:'',mode:'MANUAL',version:0,active:false,preferred:false}].map(x=>
    <details key={x.code} open={!x.code}><summary>{x.code?x.name+' · '+(x.active?'Active':'Inactive')+(x.preferred?' · Preferred':''):'Add courier'}</summary>
      <form onSubmit={e=>{
        e.preventDefault();const f=new FormData(e.currentTarget);
        if(f.has('preferred')&&!f.has('active'))return alert('Preferred courier must be active.');
        save('carrier',{version:x.version,code:value(f,'code').toUpperCase(),name:value(f,'name'),mode:value(f,'mode'),
          active:f.has('active'),preferred:f.has('preferred')},'Save courier '+value(f,'name')+(f.has('preferred')?' as preferred':''));
      }}>
        <div className="opCols"><label>Code<input required name="code" readOnly={!!x.code} defaultValue={x.code} minLength={2} maxLength={32}/></label>
          <Field name="name" title="Courier name" initial={x.name}/></div>
        <label>Queue mode<select name="mode" defaultValue={x.mode}><option value="MANUAL">Manual</option><option value="CONFIRM">On confirmation</option><option value="PACK">On packing</option></select></label>
        <div className="opRow"><label><input type="checkbox" name="active" defaultChecked={x.active}/> Active</label>
        <label><input type="checkbox" name="preferred" defaultChecked={x.preferred}/> Preferred</label>
        <button className="cta">Save courier</button></div>
      </form></details>)}</>
}
function Rules({p,save}:{p:Policy,save:Save}){
  return <form onSubmit={e=>{
    e.preventDefault();const f=new FormData(e.currentTarget);
    if(!f.has('branch')&&!f.has('courier'))return alert('Choose at least one return method.');
    save('savePolicy',{version:p.version,refundDays:Number(f.get('refundDays')),exchangeDays:Number(f.get('exchangeDays')),
      sendDays:Number(f.get('sendDays')),branch:f.has('branch'),courier:f.has('courier')},'Update return policy');
  }}>
    <h3>Return windows</h3><small>Use zero days to disable refunds or exchanges.</small>
    <div className="opCols"><Field title="Refund days from delivery" name="refundDays" initial={p.refundDays} min={0} max={365}/>
      <Field title="Exchange days from delivery" name="exchangeDays" initial={p.exchangeDays} min={0} max={365}/></div>
    <Field title="Days to send after approval" name="sendDays" initial={p.sendDays} min={1} max={90}/>
    <div className="opRow"><label><input type="checkbox" name="branch" defaultChecked={p.branch}/> Branch drop-off</label>
      <label><input type="checkbox" name="courier" defaultChecked={p.courier}/> Courier</label>
      <button className="cta">Save policy</button></div>
  </form>
}
