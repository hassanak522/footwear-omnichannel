'use client';

import SimpleFinance from './SimpleFinance';
import SectionButtons from './FinanceSections';
import {useEffect,useMemo,useState} from 'react';
import type {ReactNode} from 'react';

type Row=Record<string,any>;

type Range={
 from:string;
 through:string;
};

type Result={
 loading:boolean;
 value:Row|null;
 error:string;
};

const day=86400000;

function businessToday(){
 return new Date(Date.now()+300*60000).toISOString().slice(0,10);
}

function moveDate(date:string,amount:number){
 return new Date(
  new Date(date+'T00:00:00Z').getTime()+amount*day
 ).toISOString().slice(0,10);
}

function initialRange():Range{
 const today=businessToday();
 return {from:moveDate(today,-29),through:today};
}

function pending():Result{
 return {loading:true,value:null,error:''};
}

function available(value:unknown){

 if(value===null||value===undefined||value==='')return false;

 return Number.isFinite(Number(value));
}

function number(value:unknown){

 if(!available(value))return 'Unavailable';

 return Number(value).toLocaleString('en-PK',{
  maximumFractionDigits:2
 });
}

function money(value:unknown){

 if(!available(value))return 'Unavailable';

 return 'PKR '+Number(value).toLocaleString('en-PK',{
  minimumFractionDigits:2,
  maximumFractionDigits:2
 });
}

function delta(current:unknown,previous:unknown){

 if(!available(current)||!available(previous))return 'No comparison';

 const a=Number(current);
 const b=Number(previous);

 if(b===0)return a===0?'No change':'No prior-period activity';

 const result=(a-b)/Math.abs(b)*100;

 return (result>0?'+':'')+result.toFixed(1)+'% vs prior period';
}

async function get(path:string,signal:AbortSignal){

 const response=await fetch('/api/v1'+path,{
  credentials:'same-origin',
  cache:'no-store',
  signal
 });

 if(!response.ok){
  throw new Error('Source returned HTTP '+response.status);
 }

 return response.json();
}

const styles={
 panel:{
  background:'var(--wf-surface,#fff)',
  border:'1px solid #dce5ec',
  borderRadius:12,
  padding:18,
  marginBottom:16,
  minWidth:0
 },
 grid:{
  display:'grid',
  gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,190px),1fr))',
  gap:12
 },
 columns:{
  display:'grid',
  gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,360px),1fr))',
  gap:16
 },
 muted:{
  color:'#64748b',
  fontSize:13
 },
 action:{
  padding:'8px 12px',
  borderRadius:7,
  border:'1px solid #cbd5e1',
  background:'#fff',
  color:'#104c72',
  cursor:'pointer'
 },
 warning:{
  background:'#fff7ed',
  color:'#92400e',
  border:'1px solid #fed7aa',
  borderRadius:8,
  padding:12,
  margin:'12px 0'
 }
};

function Tile({
 label,value,note
}:{
 label:string;
 value:ReactNode;
 note?:ReactNode;
}){

 return <div style={{
  border:'1px solid #e2e8f0',
  borderRadius:9,
  padding:13,
  minWidth:0,
  background:'#fff'
 }}>
  <div style={styles.muted}>{label}</div>
  <div style={{
   color:'#104c72',
   fontSize:22,
   fontWeight:700,
   margin:'7px 0',
   overflowWrap:'anywhere'
  }}>{value}</div>
  {note&&<div style={styles.muted}>{note}</div>}
 </div>;
}

function Section({
 title,description,children,actions
}:{
 title:string;
 description?:string;
 children:ReactNode;
 actions?:ReactNode;
}){
 return <section style={styles.panel}>
  <div style={{
   display:'flex',
   justifyContent:'space-between',
   alignItems:'flex-start',
   flexWrap:'wrap',
   gap:10,
   marginBottom:12
  }}>
   <div>
    <h2 style={{fontSize:19,margin:'0 0 5px',color:'#104c72'}}>
     {title}
    </h2>
    {description&&<div style={styles.muted}>{description}</div>}
   </div>
   {actions}
  </div>
  {children}
 </section>;
}

function LinkTo({
 label,href
}:{
 label:string;
 href:string;
}){

 return <a href={href} style={{
  color:'#0f766e',
  fontWeight:600,
  fontSize:13
 }}>{label}</a>;
}

function Status({
 children
}:{
 children:ReactNode;
}){
 return <div role="status" style={styles.warning}>{children}</div>;
}

function Table({
 headers,rows
}:{
 headers:string[];
 rows:ReactNode[][];
}){

 if(!rows.length)return <p style={styles.muted}>No records for this view.</p>;

 return <div style={{overflowX:'auto'}}>
  <table style={{
   width:'100%',
   borderCollapse:'collapse',
   textAlign:'left',
   fontSize:13
  }}>
   <thead><tr>
    {headers.map((head,index)=>
     <th key={index} style={{
      padding:'10px 8px',
      background:'#f1f5f9',
      borderBottom:'1px solid #dbe3ed',
      whiteSpace:'nowrap'
     }}>{head}</th>
    )}
   </tr></thead>
   <tbody>
    {rows.map((row,index)=>
     <tr key={index}>
      {row.map((cell,i)=>
       <td key={i} style={{
        padding:'10px 8px',
        borderBottom:'1px solid #e2e8f0',
        whiteSpace:'nowrap'
       }}>{cell}</td>
      )}
     </tr>
    )}
   </tbody>
  </table>
 </div>;
}

function sumStatus(rows:Row[]|undefined,statuses:string[]){

 if(!Array.isArray(rows))return null;

 return rows.filter(row=>statuses.includes(row.status))
  .reduce((total,row)=>total+Number(row.count),0);
}

function SalesTrend({
 range,retail,wholesale
}:{
 range:Range;
 retail:Row;
 wholesale:Row;
}){

 const series=useMemo(()=>{

  const retailMap=new Map<string,number>(
   (retail.trend??[]).map((row:Row)=>[
    String(row.day),Number(row.gross)
   ])
  );

  const wholesaleMap=new Map<string,number>(
   (wholesale.trend??[]).map((row:Row)=>[
    String(row.day),Number(row.gross)
   ])
  );

  const days=Math.round((
   new Date(range.through+'T00:00:00Z').getTime()-
   new Date(range.from+'T00:00:00Z').getTime()
  )/day)+1;

  const grouped=new Map<string,{
   label:string;
   retail:number;
   wholesale:number;
  }>();

  for(let i=0;i<days;i++){

   const date=moveDate(range.from,i);
   const key=days>31?date.slice(0,7):date;

   const row=grouped.get(key)??{
    label:key,retail:0,wholesale:0
   };

   row.retail+=retailMap.get(date)??0;
   row.wholesale+=wholesaleMap.get(date)??0;

   grouped.set(key,row);
  }

  return [...grouped.values()];

 },[range,retail,wholesale]);

 const max=Math.max(
  1,
  ...series.flatMap(row=>[row.retail,row.wholesale])
 );

 return <>

  <div style={{
   display:'flex',
   flexWrap:'wrap',
   gap:15,
   marginBottom:12,
   fontSize:12
  }}>
   <span style={{color:'#0f766e'}}>Retail accepted gross</span>
   <span style={{color:'#426ca9'}}>Wholesale invoiced gross</span>
  </div>

  <div style={{overflowX:'auto'}}>
   <div style={{
    display:'grid',
    gridTemplateColumns:'repeat('+series.length+',minmax(24px,1fr))',
    minWidth:Math.max(280,series.length*25),
    alignItems:'end',
    gap:5,
    height:180
   }}>

    {series.map((row,index)=>
     <div key={row.label} style={{minWidth:0}}>
      <div style={{
       height:145,
       display:'flex',
       alignItems:'end',
       justifyContent:'center',
       gap:3,
       borderBottom:'1px solid #cbd5e1'
      }}
       title={row.label+' | Retail '+money(row.retail)+
        ' | Wholesale '+money(row.wholesale)}
      >
       <div style={{
        width:'42%',
        height:Math.max(0,row.retail/max*100)+'%',
        background:'#0f766e',
        borderRadius:'3px 3px 0 0'
       }}/>
       <div style={{
        width:'42%',
        height:Math.max(0,row.wholesale/max*100)+'%',
        background:'#426ca9',
        borderRadius:'3px 3px 0 0'
       }}/>
      </div>
      <div style={{
       fontSize:10,
       textAlign:'center',
       color:'#64748b',
       paddingTop:5
      }}>
       {series.length<=15||index%5===0
        ?row.label.length===7
         ?row.label
         :row.label.slice(5)
        :''}
      </div>
     </div>
    )}
   </div>
  </div>

  <details style={{marginTop:10}}>
   <summary>View exact period values</summary>
   <Table
    headers={['Period','Retail gross','Wholesale invoiced']}
    rows={series.map(row=>[
     row.label,money(row.retail),money(row.wholesale)
    ])}
   />
  </details>

 </>;
}

export default function ExecutiveDashboard({
 owner=false,onNavigate,financeView
}:{
 owner?:boolean;financeView?:string;
 onNavigate?:(tab:string)=>void;
}){

 const [view,setView]=useState(owner?'Simple Finance':'Overview');
 useEffect(()=>{if(owner)setView('Simple Finance')},[financeView,owner]);
 const reportNames=['Commercial performance', 'Financial performance', 'Collections, obligations and liquidity', 'Inventory and stock health', 'Stock aging and replenishment', 'Procurement performance', 'Wholesale performance', 'Human resources and payroll', 'Operational control detail', 'Governance and access integrity'];
 const [reportIndex,setReportIndex]=useState(0);
 const [range,setRange]=useState(()=>owner?{from:businessToday(),through:businessToday()}:initialRange());
 const [draft,setDraft]=useState(range);
 const [revision,setRevision]=useState(0);
 const [main,setMain]=useState<Result>(pending);
 const [finance,setFinance]=useState<Result>(pending);
 const [governance,setGovernance]=useState<Result>(pending);
 const [error,setError]=useState('');
 const [branchSearch,setBranchSearch]=useState('');

 useEffect(()=>{

  const controller=new AbortController();

  let active=true;

  setMain(pending());
  setFinance(pending());
  setGovernance(pending());

  const until=moveDate(range.through,1);

  const params=new URLSearchParams({
   from:range.from,
   to:until,
   calendar:'Asia/Karachi'
  });

  const financeParams=new URLSearchParams({
   from:range.from,
   until
  });

  const request=(
   url:string,
   setter:(result:Result)=>void
  )=>{

   get(url,controller.signal).then(value=>{

    if(active)setter({
     loading:false,value,error:''
    });

   }).catch(e=>{

    if(active&&!controller.signal.aborted){
     setter({
      loading:false,
      value:null,
      error:e instanceof Error?e.message:'Unable to load source'
     });
    }
   });
  };

  request('/hq/business-overview?'+params,setMain);

  request(
   '/expenses/accounting/statements/enterprise?'+financeParams,
   setFinance
  );

  request('/hq/operational-control-summary',setGovernance);

  return()=>{
   active=false;
   controller.abort();
  };

 },[range,revision]);

 function apply(next:Range){

  setError('');

  if(!/^\d{4}-\d{2}-\d{2}$/.test(next.from)||
     !/^\d{4}-\d{2}-\d{2}$/.test(next.through)){
   setError('Select valid reporting dates');
   return;
  }

  const from=new Date(next.from+'T00:00:00Z').getTime();
  const through=new Date(next.through+'T00:00:00Z').getTime();

  if(!Number.isFinite(from)||
     !Number.isFinite(through)||
     from>through||
     (through-from)/day>=366||
     next.through>businessToday()){

   setError('Choose a reporting period of 1 to 366 days ending today or earlier');
   return;
  }

  setMain(pending());setFinance(pending());
  setDraft(next);
  setRange(next);
 }

 function preset(days:number){

  const today=businessToday();

  apply({
   from:moveDate(today,1-days),
   through:today
  });
 }

 const sections=main.value?.sections??{};

 function data(name:string):Row|null{
  const value=sections[name];

  return value?.status==='AVAILABLE'?value.data:null;
 }

 const retail=data('retail');
 const wholesale=data('wholesale');
 const inventory=data('inventory');
 const procurement=data('procurement');
 const receivables=data('receivables');
 const payables=data('payables');
 const valuation=data('valuation');
 const aging=data('aging');
 const cash=data('cash');
 const workforce=data('workforce');
 const operations=data('operations');

 const pnl=finance.value?.profitAndLoss??null;
 const readiness=finance.value?.closingReadiness;
 const controls=governance.value;

 const unavailable=Object.entries(sections)
  .filter(([,value])=>(value as Row).status!=='AVAILABLE')
  .map(([name])=>name);

 const branches:Row[]=(retail?.branches??[]).filter((row:Row)=>
  [row.name,row.code].join(' ')
   .toLowerCase().includes(branchSearch.toLowerCase())
 );

 const rankedBranches=[...branches].sort((a,b)=>Number(b.gross||0)-Number(a.gross||0));
 const branchMax=Math.max(1,...rankedBranches.map(row=>available(row.gross)?Number(row.gross):0));
 const busy=main.loading||finance.loading||governance.loading;
 useEffect(()=>{
  if(busy)return;
  let lastRefresh=Date.now();
  const refresh=()=>{
   if(document.visibilityState!=='visible'||Date.now()-lastRefresh<30000)return;
   lastRefresh=Date.now();
   setRevision(value=>value+1);
  };
  const timer=window.setInterval(refresh,120000);
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',refresh);
  return()=>{window.clearInterval(timer);window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);};
 },[busy]);

 const jump=(tab:string,label:string)=>
  onNavigate?<button type="button"
   className="secondary"
   style={styles.action}
   onClick={()=>onNavigate(tab)}>
   {label}
  </button>:null;

 return <div style={{minWidth:0}}>

  {!financeView&&<SectionButtons label="Dashboard view" options={[...(owner?['Daily tasks']:[]),'Business results','Sales and branches','Detailed reports']}
   value={view==='Simple Finance'?'Daily tasks':view==='Overview'?'Business results':view}
   onChange={name=>setView(name==='Daily tasks'?'Simple Finance':name==='Business results'?'Overview':name)}/>}
  {financeView&&view!=='Simple Finance'&&<button type="button" onClick={()=>setView('Simple Finance')}>← Back to Simple Finance</button>}
  {view!=='Simple Finance'&&<Section
   title="Reporting period"
   actions={<button type="button" className="secondary"
    disabled={busy}
    onClick={()=>setRevision(value=>value+1)}>
    {busy?'Refreshing...':'Refresh overview'}
   </button>}
  >

   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>

    {[
     ['Today',1],['Last 7 days',7],
     ['Last 30 days',30],['Last 90 days',90]
    ].map(([label,days])=>
     <button type="button" key={String(label)}
      style={styles.action}
      onClick={()=>preset(Number(days))}>
      {label}
     </button>
    )}

    <button type="button" style={styles.action}
     onClick={()=>apply({
      from:businessToday().slice(0,7)+'-01',
      through:businessToday()
     })}>
     This month
    </button>

   </div>

   <details className="wf-r21-date-range"><summary>Custom date range</summary>
   <div style={{
    ...styles.grid,
    alignItems:'end',
    marginTop:12
   }}>
    <label>
     From (Pakistan time)
     <input type="date"
      value={draft.from}
      max={businessToday()}
      onChange={e=>setDraft(old=>({
       ...old,from:e.target.value
      }))}/>
    </label>

    <label>
     Through (Pakistan time, inclusive)
     <input type="date"
      max={businessToday()}
      value={draft.through}
      onChange={e=>setDraft(old=>({
       ...old,through:e.target.value
      }))}/>
    </label>

    <button type="button"
     onClick={()=>apply(draft)}>
     Apply period
    </button>
   </div>
   </details>

   {error&&<p role="alert" style={{color:'#b91c1c'}}>{error}</p>}

   <p style={styles.muted}>
    Selected business dates: {range.from} to {range.through} (Pakistan time). Posted statement figures use the existing UTC accounting period; operational totals may differ around midnight.
    Stock, open commitments, receivables and workforce are current
    snapshots, not historical balances.
   </p>

   {main.value?.generatedAt&&<p style={styles.muted}>
    Operational data refreshed:
    {' '+new Date(main.value.generatedAt).toLocaleString('en-PK',{timeZone:'Asia/Karachi'})}
   </p>}

   {main.loading&&<p role="status">
    Loading operational business summaries...
   </p>}

   {!!main.error&&<Status>
    Operational summaries unavailable: {main.error}
   </Status>}

   {!!unavailable.length&&<Status>
    Unavailable source sections: {unavailable.join(', ')}.
    Unavailable values are not treated as zero.
   </Status>}

  </Section>}


  {owner&&view==='Simple Finance'&&!!main.error&&<Status>{main.error}</Status>}
  {owner&&view==='Simple Finance'&&<SimpleFinance financeView={financeView} navigate={onNavigate} revision={revision}
   period={range} applyPeriod={apply} periodError={error} today={businessToday()} loading={busy} finance={finance.value} error={finance.error}
   sources={{retail,wholesale,cash,aging,valuation,operations,receivables,procurement}}
   reload={()=>setRevision(v=>v+1)} preset={preset}
   month={()=>apply({from:businessToday().slice(0,7)+'-01',through:businessToday()})}
   branches={()=>setView('Sales and branches')} reports={()=>setView('Detailed reports')}/>}
  {view==='Overview'&&<>
  <Section title="Business at a glance">
   <div className="wf30b-section-heading">
     <div>
      <span className="wf30b-eyebrow">Performance</span>
      <h3>Sales and profitability</h3>
     </div>
     <span className="wf30b-caption">Selected reporting period</span>
    </div>

    <div className="wf-r21-kpi-grid wf30b-kpis wf30b-performance">

    <Tile label="Retail POS gross sales"
     value={money(retail?.gross)}
     note={delta(retail?.gross,retail?.previousGross)}/>

    <Tile label="Wholesale invoiced gross"
     value={money(wholesale?.gross)}
     note={delta(wholesale?.gross,wholesale?.previousGross)}/>

    <Tile label="Posted net revenue"
     value={money(pnl?.netRevenue)}
     note="Selected UTC journal period"/>

    <Tile label="Posted net profit"
     value={money(pnl?.netProfit)}
     note="Selected UTC journal period"/>

    </div>

    <div className="wf30b-section-heading">
     <div>
      <span className="wf30b-eyebrow">Financial position</span>
      <h3>Current balances</h3>
     </div>
     <span className="wf30b-caption">Latest available records</span>
    </div>

    <div className="wf-r21-kpi-grid wf30b-kpis wf30b-balances">

    <Tile label="Recorded inventory value"
     value={money(valuation?.recordedValue)}
     note="Current recorded valuation"/>

    <Tile label="Mapped cash and bank"
     value={
      cash?.available&&available(cash.cash)&&available(cash.bank)
       ?money(Number(cash.cash)+Number(cash.bank))
       :'Unavailable'
     }
     note="Current posted balances"/>

    <Tile label="Wholesale receivables"
     value={
      receivables?.reconciled
       ?money(receivables.outstanding)
       :'Unavailable'
     }
     note="Current outstanding"/>

    <Tile label="Recognized supplier payables"
     value={money(payables?.outstanding)}
     note="Current recognized liabilities"/>

   </div>

   <p style={styles.muted}>
    Sales sources use gross transaction totals; posted financial figures
    use accounting journals. They are not interchangeable.
   </p>

   {finance.error&&<Status>
    Posted financial statements unavailable: {finance.error}
   </Status>}

   {!finance.loading&&finance.value&&<Status>
    {pnl
     ?'Posted financial figures are provisional, not certified financial statements.'
     :'Profit and loss is withheld because accounting requirements are not satisfied.'}

    {readiness?.blockers?.length>0&&<>
     {' '+readiness.blockers.length} accounting readiness conditions.
     {' '}
     <LinkTo label="Financial statements" href="/admin/financial-statements"/>.
    </>}
   </Status>}

   {receivables&&!receivables.reconciled&&<Status>
    Wholesale receivable totals withheld: settlement evidence does not reconcile.
   </Status>}

   {cash&&!cash.available&&<Status>
    {cash.reason}. Cash and bank balances are withheld.
   </Status>}

   {Number(valuation?.unreconciledRows)>0&&<Status>
    Recorded inventory value is not fully reconciled.
   </Status>}

   {workforce?.payroll&&!workforce.payroll.reconciled&&<Status>
    Payroll evidence requires reconciliation.
   </Status>}

  </Section>

  <Section
   title="Needs attention"
   actions={jump('Attention','All operational priorities')}
  >

   {governance.loading&&<p role="status">
    Loading governance controls...
   </p>}

   {governance.error&&<Status>
    Governance source unavailable: {governance.error}
   </Status>}

   <div className="wf-r21-priorities">
    {[
     {
      label:'Unresolved payment exceptions',
      value:controls?.payments?.unresolved,
      href:'/admin/payment-reconciliation'
     },
     {
      label:'POS stock conflicts',
      value:controls?.inventory?.stockConflicts,
      tab:'Stock'
     },
     {
      label:'Overdue issued purchase orders',
      value:procurement?.overdueOrders,
      href:'/procurement'
     },
     {
      label:'Pending merchandise stock requests',
      value:operations?.pendingBranchRequests,
      tab:'Stock requests'
     },
     {
      label:'Open physical stock counts',
      value:operations?.openPhysicalCounts,
      tab:'Count history'
     }
    ].map(item=><div className="wf-r21-priority" key={item.label}>

      <span>{item.label}</span>

      <strong className={
       available(item.value)&&Number(item.value)>0
        ?'wf-r21-alert-count':''
      }>{number(item.value)}</strong>

      {item.href
       ?<LinkTo label="Open" href={item.href}/>
       :item.tab?jump(item.tab,'Open'):null}

     </div>)}
   </div>

  </Section>
  </>}
  {view==='Sales and branches'&&<>
  <div style={styles.columns}>

   <Section title="Sales trend"
    description="Daily results, grouped by month for periods longer than 31 days">

    {retail&&wholesale
     ?<SalesTrend range={range}
       retail={retail}
       wholesale={wholesale}/>
     :<p style={styles.muted}>
       Both sales sources must be available to compare channels.
      </p>}

   </Section>

   <Section
    title="Branch sales performance"
    description="Gross accepted POS sales by location"
   >

    <input
     aria-label="Filter branches"
     placeholder="Find branch"
     value={branchSearch}
     onChange={e=>setBranchSearch(e.target.value)}
    />

    <div className="wf-r21-branches">

     {!retail&&<p style={styles.muted}>
      Branch sales source unavailable.
     </p>}

     {retail&&!rankedBranches.length&&<p style={styles.muted}>
      No matching branch records.
     </p>}

     {rankedBranches.slice(0,6).map((row,index)=><div
      key={String(row.code||row.name)+'-'+index}
     >
      <div className="wf-r21-branch-label">
       <span>{row.name}{row.active?'':' (inactive)'}</span>
       <strong>{money(row.gross)}</strong>
      </div>

      <div className="wf-r21-bar-track">
       <div style={{
        width:(available(row.gross)
         ?Math.max(0,Number(row.gross)/branchMax*100)
         :0)+'%'
       }}/>
      </div>

     </div>)}
    </div>

    <details className="wf-r21-date-range">
     <summary>All matching branches ({branches.length})</summary>
     <Table
      headers={['Location','Transactions','Gross sales']}
      rows={branches.map(row=>[
       row.name+(row.active?'':' (inactive)'),
       number(row.transactions),
       money(row.gross)
      ])}
     />
    </details>

   </Section>

  </div>
  </>}
  {view==='Detailed reports'&&<>
   <label style={{display:'grid',gap:6,marginBottom:16}}>Business report
    <select style={{maxWidth:'100%',width:440,padding:10,border:'1px solid #cbd5e1',borderRadius:8}}
     value={reportIndex} onChange={e=>setReportIndex(Number(e.target.value))}>
     {reportNames.map((name,index)=><option key={name} value={index}>{name}</option>)}
    </select>
   </label>
   {reportIndex===0&&<Section
   title="Commercial performance"
   description="Recorded sales activity for the selected period"
  >

   <div style={styles.grid}>

    <Tile label="Retail POS gross sales"
     value={money(retail?.gross)}
     note={delta(retail?.gross,retail?.previousGross)}/>

    <Tile label="Wholesale invoiced gross"
     value={money(wholesale?.gross)}
     note={delta(wholesale?.gross,wholesale?.previousGross)}/>

    <Tile label="Retail transactions"
     value={number(retail?.transactions)}
     note={delta(retail?.transactions,retail?.previousTransactions)}/>

    <Tile label="Retail pairs / units sold"
     value={number(retail?.units)}/>

    <Tile label="Wholesale invoices"
     value={number(wholesale?.invoices)}/>

    <Tile label="Wholesale pairs / units invoiced"
     value={number(wholesale?.units)}/>

    <Tile label="Approved retail returns"
     value={money(retail?.approvedReturnAmount)}
     note={retail
      ?number(retail.approvedReturns)+' return records; '+
       number(retail.approvedReturnUnits)+' units'
      :'Approval evidence unavailable'}/>

   </div>

   <p style={styles.muted}>
    Gross figures are recorded transaction totals before return
    and accounting adjustments. Unsynchronized POS sales are excluded.
    Approved return amounts are not proof of completed refunds.
   </p>

  </Section>}
   {reportIndex===1&&<Section
   title="Financial performance"
   description="Actual posted journals, using the existing enterprise financial statement engine"
   actions={<LinkTo
    label="Financial statements"
    href="/admin/financial-statements"
   />}
  >

   {finance.loading&&<p>Loading financial statements...</p>}

   {finance.error&&<Status>
    Posted financial statements unavailable: {finance.error}
   </Status>}

   {!finance.loading&&finance.value&&<Status>

    {pnl
     ?'Posted-ledger figures are provisional and not certified financial statements.'
     :'Profit and loss is withheld because the accounting requirements are not satisfied.'}

    {readiness?.blockers?.length>0&&
     <details>
      <summary>
       {readiness.blockers.length} accounting readiness conditions
      </summary>
      <ul>
       {readiness.blockers.map((item:string)=>
        <li key={item}>{item.replace(/_/g,' ')}</li>
       )}
      </ul>
     </details>
    }

   </Status>}

   <div style={styles.grid}>

    <Tile label="Posted net revenue"
     value={money(pnl?.netRevenue)}/>

    <Tile label="Posted sales returns"
     value={money(pnl?.salesReturns)}/>

    <Tile label="Posted cost of goods sold"
     value={money(pnl?.cogs)}/>

    <Tile label="Posted gross profit"
     value={money(pnl?.grossProfit)}/>

    <Tile label="Gross margin"
     value={available(pnl?.grossProfit)&&
      Number(pnl?.netRevenue)>0
      ?(Number(pnl.grossProfit)/
        Number(pnl.netRevenue)*100).toFixed(1)+'%'
      :'Unavailable'}/>

    <Tile label="Posted operating expenses"
     value={money(pnl?.operatingExpenses)}/>

    <Tile label="Posted net profit"
     value={money(pnl?.netProfit)}/>

    <Tile label="Posted balance sheet assets"
     value={money(finance.value?.balanceSheet?.assets)}/>

   </div>

  </Section>}
   {reportIndex===2&&<Section
   title="Collections, obligations and liquidity"
   description="Current balances; not restricted to the sales reporting period"
   actions={<LinkTo
    label="Finance command center"
    href="/admin/finance-command-center"
   />}
  >

   {receivables&&!receivables.reconciled&&<Status>
    Wholesale settlement evidence does not reconcile.
    Receivable totals have been withheld.
   </Status>}

   {cash&&!cash.available&&<Status>
    {cash.reason}. Cash and bank balances are withheld.
   </Status>}

   <div style={styles.grid}>

    <Tile label="Wholesale receivables"
     value={money(receivables?.outstanding)}/>

    <Tile label="Overdue wholesale receivables"
     value={money(receivables?.overdue)}/>

    <Tile label="Wholesale payments awaiting verification"
     value={money(receivables?.pendingPayments)}/>

    <Tile label="Verified wholesale payments"
     value={money(receivables?.verifiedPayments)}
     note="Cumulative evidence against wholesale invoices"/>

    <Tile label="Recognized supplier and landed-cost payables"
     value={money(payables?.outstanding)}
     note="Recognized payable register only"/>

    <Tile label="Mapped cash balances"
     value={money(cash?.cash)}
     note="Posted retail cash and petty cash accounts"/>

    <Tile label="Mapped settlement bank balances"
     value={money(cash?.bank)}
     note="Posted settlement bank accounting balances"/>

   </div>

   <p style={styles.muted}>
    Mapped accounting balances are not independently confirmed
    physical cash counts or live bank balances.
   </p>

  </Section>}
   {reportIndex===3&&<Section
   title="Inventory and stock health"
   description="Physical balances and channel-specific sellable stock"
   actions={<div style={{display:'flex',gap:10,flexWrap:'wrap'}}>
    {jump('Stock','Stock by location')}
    <LinkTo label="Inventory costing" href="/admin/inventory-costing"/>
   </div>}
  >

   <div style={styles.grid}>

    <Tile label="Physical stock"
     value={number(inventory?.physical)}
     note="All configured location balances"/>

    <Tile label="Retail sellable stock"
     value={number(inventory?.retailAvailable)}/>

    <Tile label="Wholesale sellable stock"
     value={number(inventory?.wholesaleAvailable)}/>

    <Tile label="Wholesale-owned stock"
     value={number(inventory?.wholesaleOwned)}/>

    <Tile label="Quarantined stock"
     value={number(inventory?.quarantined)}/>

    <Tile label="Recorded inventory valuation"
     value={money(valuation?.recordedValue)}
     note={valuation?.enabled
      ?'Weighted-average cost ledger; historical coverage may be incomplete'
      :'Valuation engine inactive or unavailable'}/>

    <Tile label="Unreconciled valuation records"
     value={number(valuation?.unreconciledRows)}/>

    <Tile label="Stock integrity exceptions"
     value={number(inventory?.integrityExceptions)}/>

    <Tile label="Active merchandise products"
     value={number(inventory?.products)}/>

    <Tile label="Active merchandise SKUs"
     value={number(inventory?.skus)}/>

    <Tile label="Active saved carton definitions"
     value={number(inventory?.cartons)}/>

    <Tile label="Active locations"
     value={number(inventory?.activeLocations)}/>

   </div>

   {Number(valuation?.unreconciledRows)>0&&<Status>
    Recorded inventory value is not a fully reconciled valuation.
   </Status>}

   <h3 style={{color:'#104c72'}}>Stock by location</h3>

   <Table
    headers={[
     'Location','Type','Physical','Retail available',
     'Wholesale available','Quarantined'
    ]}
    rows={(inventory?.locations??[]).map((row:Row)=>[
     row.name+(row.active?'':' (inactive)'),
     row.type,
     number(row.physical),
     number(row.retailAvailable),
     number(row.wholesaleAvailable),
     number(row.quarantined)
    ])}
   />

  </Section>}
   {reportIndex===4&&<Section
    title="Stock aging and replenishment"
    description="Current branch inventory indicators"
    actions={jump('Replenishment planner','Open planner')}
   >
    <div style={styles.grid}>

     <Tile label="Potential aging branch stock (90 days)"
      value={number(aging?.units)}/>

     <Tile label="Estimated aging stock cost"
      value={money(aging?.estimatedCost)}
      note="Current SKU cost, not historical valuation"/>

     <Tile label="Aging SKU-location records"
      value={number(aging?.candidateRows)}/>

     <Tile label="Aging records with unknown cost"
      value={number(aging?.unknownCostRows)}/>

     <Tile label="Low retail availability records"
      value={number(inventory?.lowRetailRows)}/>

     <Tile label="Pending branch requests"
      value={number(operations?.pendingBranchRequests)}/>

     <Tile label="Pending requested merchandise pairs"
      value={number(operations?.requestedPairs)}/>
     <Tile label="Merchandise requests awaiting branch review" value={number(operations?.pendingManagerReviews)}/>
     <Tile label="Merchandise requests awaiting source approval" value={number(operations?.pendingWarehouseApprovals)}/>
     <Tile label="Operational requests awaiting branch review" value={number(operations?.pendingOperationalManagerReviews)}/>
     <Tile label="Operational requests awaiting source approval" value={number(operations?.pendingOperationalWarehouseApprovals)}/>
     <Tile label="Unconverted legacy requests" value={number(operations?.legacyPendingRequests)}/>
     <Tile label="Approved branch transfers awaiting dispatch" value={number(operations?.approvedBranchTransfers)}/>
     <Tile label="Operational usage requests awaiting approval" value={number(operations?.pendingOperationalUsage)}/>

     <Tile label="Transfers in transit"
      value={number(operations?.inTransitTransfers)}/>

    </div>

    <p style={styles.muted}>
     Aging uses old positive receipt evidence and absence of recent
     accepted POS sales. Demand-led purchasing proposals still
     require running the existing replenishment planner.
    </p>

    {jump('Aging inventory','Detailed aging analysis')}

   </Section>}
   {reportIndex===5&&<Section
    title="Procurement performance"
    description="Controlled purchasing and supplier commitments"
    actions={<LinkTo
     label="Procurement workspace"
     href="/procurement"
    />}
   >

    <div style={styles.grid}>

     <Tile label="Open unconverted requisitions"
      value={number(procurement?.requisitions)}/>

     <Tile label="Estimated requisition value"
      value={money(procurement?.estimatedRequisitionValue)}/>

     <Tile label="Issued PO value in period"
      value={money(procurement?.issuedValue)}
      note="Current non-cancelled controlled orders"/>

     <Tile label="Issued purchase orders in period"
      value={number(procurement?.issuedOrders)}/>

     <Tile label="Outstanding issued PO pairs"
      value={Number(procurement?.commitments?.invalidRows)===0
       ?number(procurement?.commitments?.outstandingPairs)
       :'Unavailable'}/>

     <Tile label="Outstanding PO line value"
      value={Number(procurement?.commitments?.invalidRows)===0
       ?money(procurement?.commitments?.remainingLineValue)
       :'Unavailable'}/>

     <Tile label="Accepted receipt units in period"
      value={number(procurement?.acceptedReceiptPairs)}/>

     <Tile label="Overdue issued orders"
      value={number(procurement?.overdueOrders)}/>

     <Tile label="Unresolved supplier claims"
      value={number(procurement?.unresolvedClaims)}/>

     <Tile label="Unclassified legacy open POs"
      value={number(procurement?.legacyOpenOrders)}/>

    </div>

    <p style={styles.muted}>
     Outstanding PO line value is a purchasing commitment,
     not an accounts-payable balance.
    </p>

   </Section>}
   {reportIndex===6&&<Section
   title="Wholesale performance"
   description="Wholesale invoicing and recorded packing evidence"
   actions={<LinkTo label="Wholesale workspace" href="/wholesale"/>}
  >

   <div style={styles.grid}>

    <Tile label="Active wholesale customers"
     value={number(wholesale?.customers)}/>

    <Tile label="Draft and quotation orders"
     value={number(sumStatus(
      wholesale?.statuses,['DRAFT','QUOTATION']
     ))}/>

    <Tile label="Confirmed and partially dispatched orders"
     value={number(sumStatus(
      wholesale?.statuses,['CONFIRMED','PARTIALLY_DISPATCHED']
     ))}/>

    <Tile label="Cartons dispatched in period"
     value={number(wholesale?.packing?.cartons)}/>

    <Tile label="Carton pairs dispatched in period"
     value={number(wholesale?.packing?.cartonPairs)}/>

    <Tile label="Loose pairs dispatched in period"
     value={number(wholesale?.packing?.loosePairs)}/>

    <Tile label="Invoices with recorded packing evidence"
     value={number(wholesale?.packing?.packedInvoices)}/>

   </div>

   <p style={styles.muted}>
    Carton and loose-pair totals cover recorded R19-W packing evidence.
    Earlier invoices are not automatically classified as cartons.
   </p>

  </Section>}
   {reportIndex===7&&<Section
    title="Human resources and payroll"
    description="Current employment status and latest authorized payroll"
    actions={<LinkTo label="HR workspace" href="/admin/hr"/>}
   >

    <div style={styles.grid}>

     <Tile label="Active employees"
      value={number(sumStatus(workforce?.statuses,['ACTIVE']))}/>

     <Tile label="Employees on probation"
      value={number(sumStatus(workforce?.statuses,['PROBATION']))}/>

     <Tile label="Suspended employees"
      value={number(sumStatus(workforce?.statuses,['SUSPENDED']))}/>

     <Tile label="Leave applications awaiting decision"
      value={number(workforce?.pendingLeaveApplications)}/>

     <Tile label="Latest authorized gross payroll"
      value={money(workforce?.payroll?.authorizedGross)}/>

     <Tile label="Latest authorized net payroll"
      value={money(workforce?.payroll?.authorizedNet)}/>

     <Tile label="Recorded payroll salary payments"
      value={money(workforce?.payroll?.recordedPayments)}/>

     <Tile label="Remaining authorized payroll"
      value={money(workforce?.payroll?.outstanding)}/>

    </div>

    <p style={styles.muted}>
     {workforce?.payroll
      ?'Latest authorized payroll period: '+
       workforce.payroll.month+'/'+workforce.payroll.year
      :'No authorized payroll period available.'}
    </p>

    {workforce?.payroll&&
     !workforce.payroll.reconciled&&<Status>
      Payroll evidence requires reconciliation.
     </Status>}

    <LinkTo label="Payroll workspace" href="/admin/hr/payroll"/>

   </Section>}
   {reportIndex===8&&<Section
    title="Operational control detail"
    description="Open exceptions and administrative workload"
    actions={jump('Attention','Operational priorities')}
   >

    {governance.loading&&<p>Loading governance controls...</p>}

    {governance.error&&<Status>
     Governance source unavailable: {governance.error}
    </Status>}

    <div style={styles.grid}>

     <Tile label="Open POS shifts"
      value={number(controls?.shifts?.open)}/>

     <Tile label="POS stock conflicts"
      value={number(controls?.inventory?.stockConflicts)}/>

     <Tile label="Unresolved payment exceptions"
      value={number(controls?.payments?.unresolved)}/>

     <Tile label="Reconciliations awaiting attention"
      value={number(controls?.reconciliation?.awaitingAttention)}/>

     <Tile label="Partially received transfers"
      value={number(controls?.transfers?.partiallyReceived)}/>

     <Tile label="Open physical stock counts"
      value={number(operations?.openPhysicalCounts)}/>

     <Tile label="Unresolved expense requests"
      value={number(operations?.pendingExpenses)}/>

     <Tile label="Active POS devices"
      value={number(controls?.devices?.active)}/>

    </div>

   </Section>}
   {reportIndex===9&&<Section title="Governance and access integrity">

   <Table
    headers={['Control','Current records']}
    rows={[
     ['Active system users',number(controls?.staff?.active)],
     ['Inactive system users',number(controls?.staff?.inactive)],
     ['Active users without roles',number(controls?.staff?.activeWithoutRoles)],
     ['Inactive POS devices',number(controls?.devices?.inactive)],
     ['Active devices at inactive locations',number(
      controls?.devices?.activeAtInactiveLocations
     )],
     ['Open shifts with inactive devices',number(
      controls?.shifts?.openWithInactiveDevices
     )],
     ['Open shifts with inactive cashiers',number(
      controls?.shifts?.openWithInactiveCashiers
     )],
     ['Open shifts at inactive locations',number(
      controls?.shifts?.openAtInactiveLocations
     )],
     ['Negative physical availability records',number(
      controls?.inventory?.negativeAvailability
     )]
    ]}
   />

   <div style={{
    display:'flex',
    flexWrap:'wrap',
    gap:18,
    marginTop:16
   }}>
    <LinkTo label="Payment reconciliation"
     href="/admin/payment-reconciliation"/>
    <LinkTo label="Closing oversight"
     href="/admin/closing-oversight"/>
    <LinkTo label="Corrective actions"
     href="/retail-ops/corrective-actions"/>
   </div>

   <p style={styles.muted}>
    Device activation is not a live connectivity check.
    Related exception counts can overlap.
   </p>

  </Section>}
  </>}
  <p style={{...styles.muted,textAlign:'center'}}>
   Dashboard totals refresh independently. Source sections are reconciled
   independently and may have different observation times.
  </p>

 </div>;
}
