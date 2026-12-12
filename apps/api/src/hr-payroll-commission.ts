import {
 BadRequestException,
 ConflictException
} from '@nestjs/common';

type Row=Record<string,any>;

export function validateCommissionPolicy(c:any){

 if(!c||typeof c!=='object'||Array.isArray(c))
  throw new BadRequestException(
   'Commission configuration must be an object'
  );

 if(c.version!==1||
    c.method!=='NET_SALES_BASIS_POINTS')
  throw new BadRequestException(
   'Unsupported commission policy method'
  );

 if(!Number.isInteger(c.rateBps)||
    c.rateBps<0||c.rateBps>10000)
  throw new BadRequestException(
   'Commission rate must be 0 to 10000 basis points'
  );

 const specific=Array.isArray(c.employeeIds);

 if(specific){

  if(!c.employeeIds.length||
     c.employeeIds.length>5000||
     c.employeeIds.some((x:unknown)=>
      typeof x!=='string'||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)
     ))
   throw new BadRequestException(
    'Invalid commission employee list'
   );

  if(new Set(c.employeeIds).size!==c.employeeIds.length)
   throw new BadRequestException(
    'Duplicate employee applicability'
   );
 }

 if(specific===(c.allEmployees===true))
  throw new BadRequestException(
   'Choose exactly one employee applicability mode'
  );

 if(c.employeeIds!==undefined&&!specific)
  throw new BadRequestException(
   'Invalid employee applicability'
  );

 if(c.maximumPaisa!==undefined&&
    (typeof c.maximumPaisa!=='string'||
     !/^\d{1,12}$/.test(c.maximumPaisa)))
  throw new BadRequestException(
   'Invalid commission maximum'
  );
}

function paisa(value:any):bigint{

 const s=String(value);

 if(!/^\d+(\.\d{1,2})?$/.test(s))
  throw new ConflictException(
   'Invalid POS monetary precision'
  );

 const [whole,fraction='']=s.split('.');

 return BigInt(whole)*100n+
  BigInt(fraction.padEnd(2,'0'));
}

function applies(p:Row,employeeId:string){

 const c=p.configuration;

 return c.allEmployees===true||
  c.employeeIds.includes(employeeId);
}

function boundaries(period:Row){

 const start=new Date(
  new Date(period.startsOn).getTime()-18000000
 );

 const end=new Date(
  new Date(period.endsOn).getTime()+
  86400000-18000000
 );

 if(!Number.isFinite(start.getTime())||
    !Number.isFinite(end.getTime())||
    start>=end)
  throw new ConflictException(
   'Invalid payroll period boundaries'
  );

 return {start,end};
}

function returnValue(r:Row){

 if(!Array.isArray(r.lines)||!r.lines.length)
  throw new ConflictException(
   'Approved return has no return-line evidence'
  );

 let amount=0n;

 const lines:Row[]=[];
 const seen=new Set<string>();

 for(const l of r.lines){

  if(seen.has(l.id))
   throw new ConflictException(
    'Duplicate return-line evidence'
   );

  seen.add(l.id);

  if(l.returnId!==r.id)
   throw new ConflictException(
    'Return-line ownership mismatch'
   );

  if(!Number.isInteger(l.quantity)||l.quantity<=0)
   throw new ConflictException(
    'Invalid return-line quantity'
   );

  // refundAmount is the complete line value.
  // Do not multiply it by quantity again.

  const lineAmount=paisa(l.refundAmount);

  amount+=lineAmount;

  lines.push({
   returnLineId:l.id,
   variantId:l.variantId,
   quantity:l.quantity,
   refundAmountPaisa:lineAmount.toString()
  });
 }

 return {amount,lines};
}

export async function loadCommissionInputs(
 tx:any,
 period:Row
){

 const {start,end}=boundaries(period);

 const records:Row[]=
  await tx.hrPayrollPolicy.findMany({
   where:{
    category:'COMMISSION',
    effectiveFrom:{lte:period.endsOn},
    decision:{is:{decision:'APPROVED'}}
   },
   include:{decision:true},
   orderBy:[
    {effectiveFrom:'desc'},
    {createdAt:'desc'}
   ],
   take:5001
  });

 if(records.length>5000)
  throw new ConflictException(
   'Commission policy capacity exceeded'
  );

 const latest=new Map<string,Row>();

 for(const p of records){

  if(new Date(p.effectiveFrom)>
     new Date(period.startsOn))
   throw new ConflictException(
    'Mid-period commission policy change requires reconciliation'
   );

  if(!latest.has(p.code)){

   validateCommissionPolicy(p.configuration);

   latest.set(p.code,p);
  }
 }

 const policies=[...latest.values()];

 if(!policies.length)
  return {
   policies,
   assignments:[] as Row[]
  };

 // Detect returns in this payroll period against
 // sales originating in an earlier period.
 // Do not silently ignore possible commission reversals.

 const historicalReturns:Row[]=
  await tx.posReturn.findMany({
   where:{
    status:'APPROVED',
    createdAt:{gte:start,lt:end},
    sale:{
     status:'ACCEPTED',
     soldAt:{lt:start},
     payrollCommissionAssignment:{isNot:null}
    }
   },
   select:{
    id:true,
    saleId:true
   },
   take:1
  });

 if(historicalReturns.length)
  throw new ConflictException(
   'Historical return requires commission reconciliation: '+
   historicalReturns[0].id
  );

 const assignments:Row[]=
  await tx.hrPayrollCommissionAssignment.findMany({
   where:{
    sale:{
     status:'ACCEPTED',
     soldAt:{gte:start,lt:end}
    }
   },
   include:{
    sale:{
     include:{
      returns:{
       include:{
        lines:true
       }
      }
     }
    }
   },
   orderBy:{id:'asc'},
   take:20001
  });

 if(assignments.length>20000)
  throw new ConflictException(
   'Commission calculation capacity exceeded'
  );

 return {policies,assignments};
}

export function calculateEmployeeCommission(
 inputs:{policies:Row[],assignments:Row[]},
 employeeId:string,
 period:Row
){

 const policies=inputs.policies.filter(
  p=>applies(p,employeeId)
 );

 if(policies.length>1)
  throw new ConflictException(
   'Overlapping commission policies'
  );

 if(!policies.length)
  return null;

 const policy=policies[0];
 const config=policy.configuration;

 const {start,end}=boundaries(period);

 let sales=0n;
 let returns=0n;

 const evidence:Row[]=[];
 const seenSales=new Set<string>();

 for(const a of inputs.assignments.filter(
  x=>x.employeeId===employeeId
 )){

  const sale=a.sale;

  if(!sale||sale.status!=='ACCEPTED')
   throw new ConflictException(
    'Commission requires accepted sale evidence'
   );

  if(seenSales.has(sale.id))
   throw new ConflictException(
    'Duplicate commission sale attribution'
   );

  seenSales.add(sale.id);

  if(a.locationId!==sale.locationId)
   throw new ConflictException(
    'Commission location mismatch'
   );

  const total=paisa(sale.total);

  let returned=0n;

  const returnEvidence:Row[]=[];
  const seenReturns=new Set<string>();

  for(const r of sale.returns||[]){

   if(r.status!=='APPROVED')
    continue;

   if(seenReturns.has(r.id))
    throw new ConflictException(
     'Duplicate approved return'
    );

   seenReturns.add(r.id);

   if(r.saleId!==sale.id)
    throw new ConflictException(
     'Return-sale ownership mismatch'
    );

   const effective=new Date(r.createdAt);

   if(!Number.isFinite(effective.getTime()))
    throw new ConflictException(
     'Invalid return effective timestamp'
    );

   if(effective<start||effective>=end)
    throw new ConflictException(
     'Cross-period return requires commission reconciliation'
    );

   const result=returnValue(r);

   returned+=result.amount;

   returnEvidence.push({
    returnId:r.id,
    amountPaisa:result.amount.toString(),
    effectiveAt:effective.toISOString(),
    lines:result.lines
   });
  }

  if(returned>total)
   throw new ConflictException(
    'Return value exceeds accepted sale'
   );

  sales+=total;
  returns+=returned;

  evidence.push({
   assignmentId:a.id,
   saleId:sale.id,
   locationId:a.locationId,
   salesPaisa:total.toString(),
   returnedPaisa:returned.toString(),
   returns:returnEvidence
  });
 }

 const netSales=sales-returns;

 let amount=
  (netSales*BigInt(config.rateBps)+5000n)/10000n;

 if(config.maximumPaisa!==undefined){

  const maximum=BigInt(config.maximumPaisa);

  if(amount>maximum)
   amount=maximum;
 }

 return {
  amountPaisa:amount,
  policyId:policy.id,
  policyCode:policy.code,
  rateBps:config.rateBps,
  configuration:config,
  salesPaisa:sales.toString(),
  returnsPaisa:returns.toString(),
  netSalesPaisa:netSales.toString(),
  evidence,
  paymentAuthorized:false
 };
}