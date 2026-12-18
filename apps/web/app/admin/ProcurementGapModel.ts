export type Gap={
 variantId:string;
 sku:string;
 productTitle:string;
 size:string;
 color:string;
 grossGap:number;
 sourceVersion:number;
};

export type Coverage={
 variantId:string;
 sourceVersion:number;
 issued:number;
 prepared:number;
 requisitions:number;
 legacy:number;
};

export type Rate={
 variantId:string;
 unitCost:string;
 minimumQuantity:number;
 orderMultiple:number;
 leadTimeDays:number;
};

export type Contract={
 id:string;
 code:string;
 title:string;
 version:number;
 minimumOrderValue:string;
 paymentDays:number;
 supplier:{
  id:string;
  code:string;
  name:string;
  minimumOrderValue:string;
  leadTimeDays:number;
 };
 lines:Rate[];
};

export type Template={
 id:string;
 productId:string;
 code:string;
 name:string;
 version:number;
 minimumPacks:number;
 lines:{variantId:string;quantity:number}[];
};

export type Context={
 warehouseId:string;
 generatedAt:string;
 coverage:Coverage[];
 contracts:Contract[];
 templates:Template[];
 history:{
  supplierId:string;
  variantId:string;
  unitCost:string;
  reference:string;
  orderedAt:string;
 }[];
 historyTruncated:boolean;
};

export type ProposalLine=Gap & Coverage & {
 netGap:number;
 quantity:number;
 additionalPairs:number;
 unitCost:string;
 minimumQuantity:number;
 orderMultiple:number;
 leadTimeDays:number;
};

function cents(raw:string){
 if(!/^\d{1,10}(\.\d{1,2})?$/.test(raw))
  throw Error('Invalid contract monetary value');

 const n=Math.round(Number(raw)*100);

 if(!Number.isSafeInteger(n)||n<0)
  throw Error('Invalid contract monetary value');

 return n;
}

export function netRequirement(
 grossGap:number,
 c:Coverage
){
 return Math.max(
  0,grossGap-c.issued-c.prepared-c.requisitions
 );
}

// Mirrors the existing procurement conversion tier selection:
// the highest applicable minimum-quantity tier controls the rate.
export function quoteQuantity(gap:number,rates:Rate[]){
 if(!Number.isSafeInteger(gap)||gap<1)return null;

 const tiers=[...rates].sort(
  (a,b)=>b.minimumQuantity-a.minimumQuantity
 );

 if(tiers.some(r=>
  !Number.isSafeInteger(r.minimumQuantity)||
  r.minimumQuantity<1||
  !Number.isSafeInteger(r.orderMultiple)||
  r.orderMultiple<1
 ))return null;

 const candidates:{quantity:number;rate:Rate}[]=[];

 for(const rate of tiers){
  const quantity=Math.ceil(
   Math.max(gap,rate.minimumQuantity)/rate.orderMultiple
  )*rate.orderMultiple;

  const actual=tiers.find(
   t=>t.minimumQuantity<=quantity
  );

  if(actual===rate&&
     quantity<=100000&&
     cents(rate.unitCost)>0){
   candidates.push({quantity,rate});
  }
 }

 // Prefer the smallest compliant quantity, not speculative overbuy.
 candidates.sort((a,b)=>
  a.quantity-b.quantity||
  cents(a.rate.unitCost)-cents(b.rate.unitCost)
 );

 return candidates[0]??null;
}

export function compareContract(
 gaps:Gap[],
 context:Context,
 contract:Contract
){
 const map=new Map(
  context.coverage.map(c=>[c.variantId,c])
 );

 const lines:ProposalLine[]=[];
 const issues:string[]=[];

 let total=0;
 let leadTime=contract.supplier.leadTimeDays;

 for(const g of gaps){
  const c=map.get(g.variantId);

  if(!c||c.sourceVersion!==g.sourceVersion){
   issues.push(g.sku+': warehouse stock changed; refresh R18');
   continue;
  }

  const gap=netRequirement(g.grossGap,c);

  if(!gap)continue;

  if(c.legacy>0){
   issues.push(g.sku+': unclassified legacy PO requires review');
   continue;
  }

  const q=quoteQuantity(
   gap,
   contract.lines.filter(r=>r.variantId===g.variantId)
  );

  if(!q){
   issues.push(g.sku+': no compliant contract rate or quantity');
   continue;
  }

  const rate=q.rate;
  const amount=cents(rate.unitCost)*q.quantity;

  total+=amount;

  if(!Number.isSafeInteger(total)||
     total>999999999999)
   throw Error('Proposal amount exceeds supported limit');

  leadTime=Math.max(leadTime,rate.leadTimeDays);

  lines.push({
   ...g,...c,
   netGap:gap,
   quantity:q.quantity,
   additionalPairs:q.quantity-gap,
   unitCost:rate.unitCost,
   minimumQuantity:rate.minimumQuantity,
   orderMultiple:rate.orderMultiple,
   leadTimeDays:rate.leadTimeDays
  });
 }

 const minimum=Math.max(
  cents(contract.minimumOrderValue),
  cents(contract.supplier.minimumOrderValue)
 );

 if(lines.length&&total<minimum)
  issues.push('Supplier or contract minimum order value is not met');

 return {
  contract,
  lines,
  issues,
  total,
  minimum,
  leadTime,
  ready:lines.length>0&&issues.length===0
 };
}

export function packProposal(
 lines:{variantId:string;quantity:number}[],
 templates:Template[],
 useCartons:boolean
){
 const left=new Map(
  lines.map(l=>[l.variantId,l.quantity])
 );

 if(left.size!==lines.length||
    lines.some(l=>
     !Number.isSafeInteger(l.quantity)||
     l.quantity<1||l.quantity>100000
    ))
  throw Error('Invalid purchase packing quantities');

 const groups:{
  kind:'TEMPLATE';
  assortmentId:string;
  packQuantity:number;
  name:string;
  version:number;
  pairsPerCarton:number;
 }[]=[];

 const size=(t:Template)=>
  t.lines.reduce((n,l)=>n+l.quantity,0);

 if(useCartons){
  for(const t of [...templates].sort((a,b)=>
   size(b)-size(a)||a.code.localeCompare(b.code)
  )){
   if(groups.length>=100)break;

   if(!t.lines.length||t.lines.length>100||
      !Number.isSafeInteger(t.minimumPacks)||t.minimumPacks<1||
      !Number.isSafeInteger(t.version)||t.version<1||
      size(t)>100000||
      new Set(t.lines.map(l=>l.variantId)).size!==t.lines.length||
      t.lines.some(l=>
       !Number.isSafeInteger(l.quantity)||
       l.quantity<1||l.quantity>10000
      ))
    continue;

   const n=Math.min(...t.lines.map(l=>
    Math.floor((left.get(l.variantId)??0)/l.quantity)
   ));

   if(n<t.minimumPacks)continue;

   groups.push({
    kind:'TEMPLATE',
    assortmentId:t.id,
    packQuantity:n,
    name:t.name,
    version:t.version,
    pairsPerCarton:size(t)
   });

   for(const l of t.lines)
    left.set(l.variantId,left.get(l.variantId)!-l.quantity*n);
  }
 }

 const loose=[...left]
  .filter(([,n])=>n>0)
  .map(([variantId,quantity])=>({variantId,quantity}));

 const totalPairs=lines.reduce((n,l)=>n+l.quantity,0);

 const packedPairs=groups.reduce(
  (n,g)=>n+g.packQuantity*g.pairsPerCarton,0
 );

 const loosePairs=loose.reduce((n,l)=>n+l.quantity,0);

 if(packedPairs+loosePairs!==totalPairs)
  throw Error('Purchase carton quantity reconciliation failed');

 return {
  groups,
  loose,
  totalPairs,
  packedPairs,
  loosePairs,
  cartonCount:groups.reduce((n,g)=>n+g.packQuantity,0),
  cartonPlan:groups.length?{
   groups:groups.map(g=>({
    kind:g.kind,
    assortmentId:g.assortmentId,
    packQuantity:g.packQuantity
   })),
   loose
  }:undefined,
  templateVersions:groups.map(g=>({
   id:g.assortmentId,
   version:g.version
  }))
 };
}
