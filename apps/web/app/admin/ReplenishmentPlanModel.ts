export type Variant={
 id:string;
 productId:string;
 sku:string;
 size:string;
 color:string;
 productTitle:string;
};

export type Stock={
 locationId:string;
 variantId:string;
 version:number;
 available:number;
 valid:boolean;
};

export type Incoming={
 locationId:string;
 variantId:string;
 requested:number;
 approved:number;
 inTransit:number;
 branchRequests:number;
};

export type Snapshot={
 unreviewedBranchDemand?:{requests:number;pairs:string};
 warehouseId:string;
 asOf:string;
 days:number;
 search:string;
 branches:{id:string;name:string;code:string}[];
 variants:Variant[];
 balances:Stock[];
 incoming:Incoming[];
 sourcePending:{variantId:string;quantity:number}[];
 sales:{locationId:string;variantId:string;soldUnits:number}[];
};

export type Policy={
 mode:'THRESHOLD'|'SALES';
 minimum:number;
 target:number;
 lead:number;
 cover:number;
 safety:number;
 includeNew:boolean;
};

export type PlanRow=Variant & {
 branchId:string;
 branchName:string;
 available:number;
 requested:number;
 approved:number;
 inTransit:number;
 branchRequests:number;
 incomingQty:number;
 projected:number;
 soldUnits:number;
 daily:number;
 trigger:number;
 targetQty:number;
 required:number;
 suggested:number;
 unmet:number;
 warehouseFree:number;
 sourceVersion:number;
 destinationVersion:number;
 blocked:boolean;
 priority:number;
 basis:string;
};

const key=(l:string,v:string)=>l+':'+v;

export function validPolicy(p:Policy){
 return [
  p.minimum,p.target,p.lead,p.cover,p.safety
 ].every(n=>Number.isSafeInteger(n)&&n>=0)&&
 p.target>=Math.max(1,p.minimum)&&p.target<=100000&&
 p.lead<=365&&p.cover>=1&&p.cover<=365&&p.safety<=100000;
}

export function buildPlan(s:Snapshot,p:Policy):PlanRow[]{
 if(!validPolicy(p))return [];

 const stocks=new Map(
  s.balances.map(b=>[key(b.locationId,b.variantId),b])
 );

 const incoming=new Map(
  s.incoming.map(b=>[key(b.locationId,b.variantId),b])
 );

 const demand=new Map(
  s.sales.map(b=>[key(b.locationId,b.variantId),b.soldUnits])
 );

 const soft=new Map(
  s.sourcePending.map(b=>[b.variantId,b.quantity])
 );

 const remaining=new Map<string,number>();

 for(const v of s.variants){
  const b=stocks.get(key(s.warehouseId,v.id));

  remaining.set(
   v.id,
   b?.valid?Math.max(0,b.available-(soft.get(v.id)??0)):0
  );
 }

 const rows:PlanRow[]=[];

 for(const branch of s.branches){
  for(const v of s.variants){
   const k=key(branch.id,v.id);
   const b=stocks.get(k);
   const src=stocks.get(key(s.warehouseId,v.id));
   const i=incoming.get(k);

   const soldUnits=demand.get(k)??0;
   const requested=i?.requested??0;
   const approved=i?.approved??0;
   const inTransit=i?.inTransit??0;
   const branchRequests=i?.branchRequests??0;

   const incomingQty=
    requested+approved+inTransit+branchRequests;

   if(!b&&!soldUnits&&!incomingQty&&
      !(p.includeNew&&(remaining.get(v.id)??0)>0))
    continue;

   const blocked=!!(b&&!b.valid)||!!(src&&!src.valid);
   const available=b?.valid?b.available:0;
   const projected=available+incomingQty;
   const daily=soldUnits/s.days;

   const sales=p.mode==='SALES'&&daily>0;

   const trigger=sales?
    Math.ceil(daily*p.lead+p.safety):p.minimum;

   const targetQty=sales?
    Math.ceil(daily*(p.lead+p.cover)+p.safety):p.target;

   const required=projected<=trigger?
    Math.max(0,targetQty-projected):0;

   if(!required&&available>trigger&&!blocked)continue;
   if(!required&&!incomingQty&&!blocked)continue;

   rows.push({
    ...v,
    branchId:branch.id,
    branchName:branch.name,
    available,requested,approved,inTransit,branchRequests,
    incomingQty,projected,soldUnits,daily,trigger,targetQty,
    required,
    suggested:0,
    unmet:blocked?0:required,
    warehouseFree:remaining.get(v.id)??0,
    sourceVersion:src?.version??-1,
    destinationVersion:b?.version??-1,
    blocked,
    priority:projected/Math.max(1,trigger),
    basis:sales?'POS sales':
     p.mode==='SALES'?'Threshold fallback':'Threshold'
   });
  }
 }

 rows.sort((a,b)=>
  a.priority-b.priority||
  b.required-a.required||
  a.branchId.localeCompare(b.branchId)||
  a.id.localeCompare(b.id)
 );

 // All branches share a single remaining budget per warehouse SKU.
 for(const r of rows){
  if(r.blocked)continue;

  const free=remaining.get(r.id)??0;

  r.suggested=Math.min(r.required,free,100000);
  r.unmet=r.required-r.suggested;

  remaining.set(r.id,free-r.suggested);
 }

 return rows;
}

export type Template={
 id:string;
 productId:string;
 name:string;
 code:string;
 version:number;
 lines:{variantId:string;quantity:number}[];
};

type Pair={variantId:string;quantity:number};

type Group={
 id:string;
 kind:'TEMPLATE';
 productId:string;
 name:string;
 packQuantity:number;
 assortmentId:string;
 expectedVersion:number;
 lines:{variantId:string;quantityPerCarton:number}[];
};

export function packPlan(
 items:Pair[],
 templates:Template[],
 useCartons:boolean
){
 const left=new Map(
  items.map(x=>[x.variantId,x.quantity])
 );

 if(left.size!==items.length||
    items.some(x=>
     !x.variantId||
     !Number.isSafeInteger(x.quantity)||
     x.quantity<1||x.quantity>100000
    ))
  throw Error('Invalid planned SKU quantities');

 const groups:Group[]=[];

 const size=(t:Template)=>
  t.lines.reduce((n,l)=>n+l.quantity,0);

 if(useCartons){
  const candidates=[...templates].sort((a,b)=>
   size(b)-size(a)||
   a.code.localeCompare(b.code)||
   a.id.localeCompare(b.id)
  );

  for(const t of candidates){
   if(groups.length>=100)break;

   if(!t.lines.length||t.lines.length>100||
      !Number.isSafeInteger(t.version)||t.version<1||
      t.name.trim().length<2||t.name.length>160||
      size(t)>100000||
      new Set(t.lines.map(x=>x.variantId)).size!==t.lines.length||
      t.lines.some(x=>
       !Number.isSafeInteger(x.quantity)||
       x.quantity<1||x.quantity>10000
      ))
    continue;

   // Fit only complete cartons that do not exceed any requested SKU.
   const n=Math.min(...t.lines.map(l=>
    Math.floor((left.get(l.variantId)??0)/l.quantity)
   ));

   if(n<=0)continue;

   groups.push({
    id:t.id,
    kind:'TEMPLATE',
    productId:t.productId,
    name:t.name,
    packQuantity:n,
    assortmentId:t.id,
    expectedVersion:t.version,
    lines:t.lines.map(l=>({
     variantId:l.variantId,
     quantityPerCarton:l.quantity
    }))
   });

   for(const l of t.lines){
    left.set(
     l.variantId,
     left.get(l.variantId)!-l.quantity*n
    );
   }
  }
 }

 return {
  groups,
  loose:[...left]
   .filter(([,n])=>n>0)
   .map(([variantId,quantity])=>({variantId,quantity}))
 };
}
