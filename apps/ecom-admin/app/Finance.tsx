import {useState,useEffect,useRef} from 'react';
type Row=Record<string,any>;
type Call=(action:string,payload:object)=>Promise<any>;
type Save=(op:string,data:Row,label:string)=>void;
const tabs=['Ledger','Expenses & capital','COD','Source vouchers','Balances','Profit & closing','Settlements'];
const human=(s:string)=>s.toLowerCase().replace(/_/g,' ');
const pk=(x:string)=>'PKR '+String(x).replace(/(\.\d{2}.*?)0+$/,'$1').replace(/^(\d+)$/,'$1.00');
const date=(x:string)=>new Date(x).toLocaleDateString('en-GB',{timeZone:'Asia/Karachi'});
const val=(f:FormData,k:string)=>String(f.get(k)??'').trim();
const error=(e:unknown)=>e===404?'Service disabled or record unavailable.':e===401?'Session expired. Sign in again.':
 e===403?'Permission denied.':e===409?'The server declined this operation. Check prior submissions, independent approval, period dates and available balances.':
 e===400||e===413?'Check amounts, field lengths and references. Reduce the batch size if necessary.':
 'Could not confirm the result. Check the register before submitting again.';
function Amount({name,title,zero=false}:{name:string,title:string,zero?:boolean}){
 return <label>{title}<input required name={name} inputMode="decimal" pattern="(0|[1-9][0-9]{0,13})([.][0-9]{1,2})?" defaultValue={zero?'0.00':undefined}/></label>
}
function Note({name='memo',title='Description'}:{name?:string,title?:string}){
 return <label>{title}<input name={name} required maxLength={300}/></label>
}
function RefField({name='reference',title='Unique reference',optional=false}:{name?:string,title?:string,optional?:boolean}){
 return <label>{title}<input name={name} required={!optional} minLength={6} maxLength={100} placeholder="6–100 characters" pattern="[A-Za-z0-9][A-Za-z0-9._\\/\\-]{5,99}"/></label>
}
function Review({row:r,op,save,member}:{row:Row,op:string,save:Save,member:string}){
 const [choice,pick]=useState('');
 if(!['PENDING','DISPUTED'].includes(r.state))return <p>{r.decision||r.reason}</p>;
 if((r.makerId??r.submittedBy)===member)return <p>Waiting for the other partner’s review.</p>;
 const key=op==='verify'?'batchId':op==='decide'?'closeId':'voucherId';
 return <form onSubmit={e=>{
  e.preventDefault();const f=new FormData(e.currentTarget);
  save(op,{[key]:r.id,action:choice,reason:val(f,'reason'),...(op==='verify'?{bankReference:val(f,'bankReference')}:{})},
   choice+' · '+(r.statement||r.memo||date(r.startAt)));
 }}>
  <label>Independent decision<select required value={choice} onChange={e=>pick(e.target.value)}>
   <option value="">Choose decision</option>{r.state==='PENDING'&&<option>{op==='verify'?'VERIFY':'APPROVE'}</option>}<option>REJECT</option>
  </select></label>
  {choice==='VERIFY'&&Number(r.received)>0&&<RefField name="bankReference" title="Confirm deposit reference independently"/>}
  <Note name="reason" title="Review reason"/><button className="cta">Record decision</button>
 </form>
}
function Entry({save,accounts}:{save:Save,accounts?:Row[]}){
 const [kind,set]=useState('BUSINESS_EXPENSE');
 const capital=['INITIAL_CAPITAL','DOMAIN_FUNDING'].includes(kind);
 return <form onSubmit={e=>{
  e.preventDefault();const f=new FormData(e.currentTarget);
  const amount=val(f,'amount'),reference=val(f,'reference'),memo=val(f,'memo');
  if(!(Number(amount)>0))return alert('Enter a positive amount.');
  const data=accounts?{account:val(f,'account')}:{kind,date:val(f,'date'),category:capital?'CAPITAL':val(f,'category')};
  save(accounts?'payment':'manual',{...data,amount,reference,memo},'Submit '+human(accounts?val(f,'account'):kind)+' · '+pk(amount)+' · '+reference+' for independent approval');
 }}>
  {accounts?<><p>Record a settlement against a partner balance. Approval changes the ledger. No bank transfer is sent.</p>
   <label>Account<select name="account" required><option value="">Choose balance</option>{accounts.map(a=><option key={a.account} value={a.account} disabled={Number(a.outstanding)<=0}>{human(a.account)} · {pk(a.outstanding)}</option>)}</select></label></>:
   <><label>Entry type<select value={kind} onChange={e=>set(e.target.value)}>
    <option value="BUSINESS_EXPENSE">Paid by the online business</option>
    <option value="PERSONAL_EXPENSE">Business expense paid personally · reimburse me</option>
    <option value="INITIAL_CAPITAL">My initial capital</option><option value="DOMAIN_FUNDING">My additional funding</option>
   </select></label>
   {!capital&&<label>Expense category<select name="category">{['MARKETING','PACKAGING','PHOTOGRAPHY','HOSTING','ONLINE_STAFF','GATEWAY','OTHER_ONLINE'].map(c=><option key={c} value={c}>{human(c)}</option>)}</select></label>}
   <label>Business date · Karachi<input type="date" required name="date"/></label></>}
  <div className="opCols"><Amount name="amount" title="Amount · PKR"/><RefField/></div><Note/>
  <button className="cta">Submit for review</button>
 </form>
}
function Snapshot({s}:{s:Row}){
 const names:Record<string,string>={sales:'Product sales',delivery:'Delivery income',returns:'Returns',cost:'ERP footwear cost',expenses:'Operating expenses',net:'Net profit',opening:'Opening carry',reserve:'Reserve',carry:'Closing carry',distributable:'Distributable profit',footwear:'Footwear partner · 60%',operating:'Operating partner · 40%'};
 return <><p>{s.count} vouchers · {s.unsettled} unsettled deliveries</p><div className="finGrid">
 {Object.entries(names).map(([key,label])=><div key={key}><small>{label}</small><strong>{pk(s[key])}</strong></div>)}</div>
 {Object.keys(s.breakdown??{}).map(k=><p key={k}>{human(k)} · {pk(s.breakdown[k])}</p>)}</>
}
function Closing({call,save}:{call:Call,save:Save}){
 const [preview,set]=useState<Row|null>(null),[issue,fail]=useState(''),[pending,wait]=useState(false);
 return <><form onChange={()=>{set(null);fail('')}} onSubmit={async e=>{
  e.preventDefault();const f=new FormData(e.currentTarget);
  const data={start:val(f,'start'),cadence:val(f,'cadence'),reserveBps:Math.round(Number(f.get('reserve'))*100)};
  wait(true);fail('');set(null);
  try{const result=await call('money',{op:'preview',data});set({...result,data})}catch(e){fail(error(e))}finally{wait(false)}
 }}>
  <p>Choose a completed period. Continue from the previous end date and clear pending or missing vouchers first.</p>
  <fieldset disabled={pending}><div className="opCols">
   <label>Start · Karachi<input required type="date" name="start"/></label>
   <label>Period<select name="cadence" defaultValue="MONTHLY"><option>WEEKLY</option><option>MONTHLY</option><option>QUARTERLY</option></select></label>
   <label>Reserve %<input name="reserve" type="number" required step="0.01" min="0" max="100"/></label>
   <button className="cta">{pending?'Calculating…':'Preview close'}</button>
  </div></fieldset>
 </form>
 {issue&&<p role="alert">{issue}</p>}
 {preview&&<><h3>{date(preview.startAt)} to {date(preview.endAt)} exclusive · {preview.reserveBps/100}% reserve</h3>
  <Snapshot s={preview.snapshot}/><button className="cta" onClick={()=>save('close',preview.data,'Submit period starting '+preview.data.start+' for independent review')}>Propose closing</button></>}
 </>
}
function Deposit({rows,carrier,save}:{rows:Row[],carrier:string,save:Save}){
 const [ids,set]=useState<string[]>([]);
 const selected=rows.filter(x=>ids.includes(x.orderId));
 return <form onSubmit={e=>{
  e.preventDefault();const f=new FormData(e.currentTarget);
  const lines=selected.map(x=>{
   const get=(key:string)=>val(f,key+x.orderId);
   return {orderId:x.orderId,tracking:x.tracking,collected:get('collected'),freight:get('freight'),rto:get('rto'),other:get('other'),note:get('note')};
  });
  const received=val(f,'received'),statement=val(f,'statement'),bankReference=val(f,'bankReference');
  if(Boolean(bankReference)!==(Number(received)>0))return alert('Provide a deposit reference only for a positive deposit.');
  if(lines.some(l=>Number(l.other)>0&&!l.note))return alert('Explain each other deduction.');
  save('deposit',{carrierId:carrier,statement,bankReference,received,lines},'Submit '+statement+' · '+lines.length+' shipments · '+pk(received));
 }}>
 {rows.map(x=><div className="finLine" key={x.orderId}>
  <label><input type="checkbox" disabled={!!x.remittances.length||(!ids.includes(x.orderId)&&ids.length>=100)} checked={ids.includes(x.orderId)}
   onChange={e=>set(e.target.checked?[...ids,x.orderId]:ids.filter(i=>i!==x.orderId))}/>
   {x.order.number} · {x.tracking} · {x.status} · {pk(x.due)} {x.remittances[0]?.batch.state}</label>
  {ids.includes(x.orderId)&&<><div className="opCols">
   <Amount name={'collected'+x.orderId} title="Actual collected"/>
   <Amount name={'freight'+x.orderId} title="Freight" zero/>
   {x.status==='RTO_ARRIVED'?<Amount name={'rto'+x.orderId} title="Return fee" zero/>:<input type="hidden" name={'rto'+x.orderId} value="0"/>}
   <Amount name={'other'+x.orderId} title="Other deductions" zero/>
  </div><label>Deduction note<input name={'note'+x.orderId} maxLength={240}/></label></>}
 </div>)}
 {!!selected.length&&<><RefField name="statement" title="Courier statement number"/><Amount name="received" title="Bank deposit · PKR"/>
 <RefField name="bankReference" title="Bank reference for positive deposits" optional/><button className="cta">Submit {selected.length} shipments</button></>}
 </form>
}
export default function Finance({call,member,refresh}:{call:Call,member:string,refresh:()=>void}){
 const [tab,set]=useState(0),[state,filter]=useState('PENDING'),[carrier,courier]=useState(''),[carriers,options]=useState<Row[]>([]);
 const [rows,list]=useState<Row[]>([]),[info,meta]=useState<Row>({}),[after,next]=useState<string>();
 const [issue,fail]=useState(''),[notice,say]=useState(''),[busy,lock]=useState(true),[writing,write]=useState(false),[dirty,edit]=useState(false);
 const seq=useRef(0),attempt=useRef({key:'',requestId:''});
 const safe=()=>!dirty||confirm('Discard unsaved entries?');
 async function load(t:number,s=state,c=carrier,cursor?:string,msg=''){
  const n=++seq.current;lock(true);fail('');say(msg);set(t);filter(s);courier(c);
  if(!cursor){edit(false);list([]);meta({});next(undefined)}
  try{
   let r:Row={};
   if(t===2){
    const all:Row[]=await call('operations',{op:'carriers'});
    if(n!==seq.current)return;
    options(all);c=c||all[0]?.id||'';courier(c);
    if(!c)return;
   }
   if(t===3){
    const source:Row[]=await call('operations',{op:s,after:cursor});
    r={items:source,next:source.length===50?(s==='orders'?source[49].id:source[49].reference):undefined};
   }else if(t!==1){
    r=await call('money',{op:t===0?'ledger':t===2?s:t===4?'balances':'statement',after:cursor,state:s,carrier:c});
   }
   if(n!==seq.current)return;
   meta(r);next(r.next??undefined);
   const items=r.items??r.closes??[];
   list(old=>cursor?old.concat(items):items);
  }catch(e){if(n===seq.current)fail(error(e))}
  finally{if(n===seq.current)lock(false)}
 }
 useEffect(()=>{void load(0);return ()=>{++seq.current}},[]);
 async function save(op:string,data:Row,label:string){
  if(busy||!confirm(label+'?'))return;
  const key=JSON.stringify([op,data]);
  if(attempt.current.key!==key)attempt.current={key,requestId:crypto.randomUUID()};
  lock(true);write(true);fail('');say('');
  try{
   const result=await call('money',{op,data:{...data,requestId:attempt.current.requestId}});
   attempt.current={key:'',requestId:''};write(false);refresh();
   const msg='Recorded · '+(result.state??'Submitted')+' · '+label;
   if(['manual','source','payment','review'].includes(op))await load(0,'PENDING',carrier,undefined,msg);
   else await load(tab,tab===2?'batches':state,carrier,undefined,msg);
  }catch(e){lock(false);write(false);fail(error(e))}
 }
 const review={member,save};
 const go=(t:number,s=t===2?'due':t===3?'orders':'PENDING',c=carrier)=>{if(safe())void load(t,s,c)};
 const propose=(kind:string,x:Row)=>save('source',{kind,sourceId:x.id},'Propose '+human(kind)+' voucher · '+(x.reference||x.statement||x.number));
 return <section className="ops fin" data-writing={writing?'yes':undefined} data-dirty={dirty?'yes':undefined}>
  <div className="opTabs">{tabs.map((x,i)=><button key={x} disabled={busy} aria-pressed={i===tab} onClick={()=>go(i)}>{x}</button>)}</div>
  {notice&&<p role="status" className="opSuccess">{notice}</p>}
  {busy&&<p role="status">{writing?'Submitting…':'Loading…'}</p>}
  <fieldset disabled={busy}>
   {tab===0&&<div className="opTabs">{['PENDING','APPROVED','REJECTED'].map(x=><button key={x} aria-pressed={state===x} onClick={()=>go(0,x)}>{human(x)}</button>)}</div>}
   {tab===2&&<div className="opTabs"><select aria-label="Courier" value={carrier} onChange={e=>go(2,state,e.target.value)}>
    {carriers.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>
    <button aria-pressed={state==='due'} onClick={()=>go(2,'due')}>Outstanding</button><button aria-pressed={state==='batches'} onClick={()=>go(2,'batches')}>Statements</button>
   </div>}
   {tab===3&&<div className="opTabs">{['orders','returns'].map(x=><button key={x} aria-pressed={state===x} onClick={()=>go(3,x)}>{x}</button>)}</div>}
   <div onChange={()=>edit(true)}>
    {tab===0&&rows.map(x=><details key={x.id}><summary>{human(x.kind)} · {x.memo} · {date(x.effectiveAt)}</summary>
     <small>{x.source} · {x.makerId===member?'Submitted by you':'Other partner'} · {x.state}</small>
     {x.entries.map((a:Row,i:number)=><div className="opItem" key={i}><span>Debit · {human(a.debit)}</span><span>Credit · {human(a.credit)}</span><strong>{pk(a.amount)}</strong></div>)}
     <Review {...review} row={x} op="review"/></details>)}
    {tab===1&&<Entry save={save}/>}
    {tab===2&&!carrier&&!busy&&!issue&&<p>Add a courier in Orders first.</p>}
    {tab===2&&state==='due'&&info.items&&<>
      <div className="opHero">{info.delivered} delivered · Gross outstanding {pk(info.grossOutstanding)}</div>
      <Deposit rows={rows} carrier={carrier} save={save}/></>}
    {tab===2&&state==='batches'&&rows.map(x=><details key={x.id}><summary>{x.statement} · {x.state} · {pk(x.received)}</summary>
     <p>Gross {pk(x.gross)} · Charges {pk(x.charges)} · Net {pk(x.net)} · Difference {pk(x.difference)}</p>
     {x.lines.map((l:Row)=><div key={l.orderId} className="finLine"><strong>{l.shipment.order.number} · {l.shipment.tracking} · {l.outcome}</strong>
       <p>Due {pk(l.due)} · Collected {pk(l.collected)} · Freight {pk(l.freight)} · Return {pk(l.rto)} · Other {pk(l.other)}</p><small>{l.note}</small></div>)}
     <Review {...review} row={x} op="verify"/>
     {x.state==='VERIFIED'&&<button onClick={()=>propose('REMITTANCE',x)}>Propose remittance voucher</button>}</details>)}
    {tab===3&&<><small>Use for missing vouchers only. The server checks each source and prevents duplicate claims.</small>
     {rows.map(x=><div className="opRow" key={x.id}><strong>{x.number||x.reference}</strong>{x.shipment?.status||x.status}
      {x.shipment?.status==='DELIVERED'&&<button onClick={()=>propose('DELIVERY',x)}>Propose delivery</button>}
      {x.status==='AUTHORIZED'&&x.kind==='REFUND'&&<><button onClick={()=>propose('REFUND',x)}>Propose refund liability</button>
       {x.postedAt&&<button onClick={()=>propose('COST_RETURN',x)}>Propose cost reversal</button>}</>}</div>)}</>}
    {tab===4&&info.accounts&&<><h3>Approved entries · all time</h3>
     {info.accounts.map((a:Row)=><div key={a.account} className="opItem"><strong>{human(a.account)}</strong><span>Debit {pk(a.debits)}</span><span>Credit {pk(a.credits)}</span></div>)}
     {!info.accounts.length&&<p>No approved entries.</p>}</>}
    {(tab===5||tab===6)&&info.accounts&&<>
     <div className="finGrid">{[['bank','Bank'],['reserve','Reserve'],['courierReceivable','Courier receivable'],['refundPayable','Refund payable']].map(([k,n])=><div key={k}><small>{n}</small><strong>{pk(info[k])}</strong></div>)}</div>
     {tab===5?<><Closing call={call} save={save}/><h3>Closing register</h3>
       {rows.map(x=><details key={x.id}><summary>{date(x.startAt)} · {x.cadence} · {x.state} · {x.reserveBps/100}% reserve</summary>
        <Snapshot s={x.snapshot}/><Review {...review} row={x} op="decide"/></details>)}</>:
       <>{info.accounts.map((a:Row)=><div className="opItem" key={a.account}><strong>{human(a.account)}</strong><span>Paid {pk(a.paid)}</span><span>Due {pk(a.outstanding)}</span></div>)}
       <Entry save={save} accounts={info.accounts}/></>}
    </>}
   </div>
   {!busy&&!issue&&!rows.length&&[0,2,3,5].includes(tab)&&<p>No records in this view.</p>}
   {after&&tab!==6&&<button onClick={()=>void load(tab,state,carrier,after)}>Load more</button>}
  </fieldset>
  {issue&&<div role="alert">{issue}<button disabled={busy} onClick={()=>go(tab,state)}>Reload</button></div>}
 </section>
}
