import {validateProgressiveTax,validateEmployerContribution,calculateAnnualizedTax} from './hr-payroll-statutory';
import {validateCommissionPolicy} from './hr-payroll-commission';
import {
 BadRequestException,
 ConflictException
} from '@nestjs/common';

type Row=Record<string,any>;

const supportedCategories=[
 'INCOME_TAX',
 'EOBI',
 'SESSI',
 'PROVIDENT_FUND'
];

function validAmount(v:unknown):boolean{
 return typeof v==='string'&&
  /^\d{1,12}$/.test(v);
}

function validRate(v:unknown):boolean{
 return typeof v==='number'&&
  Number.isInteger(v)&&v>=0&&v<=10000;
}

export function validatePayrollPolicy(
 category:string,
 config:any
):void{

 if(!config||typeof config!=='object'||
  Array.isArray(config))
  throw new BadRequestException(
   'Policy configuration must be an object'
  );

 if(category==='COMMISSION'){
  validateCommissionPolicy(config);
  return;
 }

 if(!supportedCategories.includes(category))
  return;

 if(config.version!==1)
  throw new BadRequestException(
   'Supported calculation policy version is 1'
  );

 validateEmployerContribution(category,config);

 if(config.method==='ANNUAL_PROGRESSIVE'){

  if(category!=='INCOME_TAX')
   throw new BadRequestException(
    'Progressive tax requires INCOME_TAX category'
   );

  validateProgressiveTax(config);
 }

 if(![
  'FIXED_PAISA',
  'BASIS_POINTS',
  'ANNUAL_PROGRESSIVE'
 ].includes(config.method))
  throw new BadRequestException(
   'Invalid deduction calculation method'
  );

 if(!['BASIC','GROSS']
  .includes(config.base))
  throw new BadRequestException(
   'Calculation base must be BASIC or GROSS'
  );

 if(config.method==='FIXED_PAISA'&&
  !validAmount(config.amountPaisa))
  throw new BadRequestException(
   'Fixed amount must be an integer-paisa string'
  );

 if(config.method==='BASIS_POINTS'&&
  !validRate(config.rateBps))
  throw new BadRequestException(
   'Rate must be between 0 and 10000 basis points'
  );

 if(config.maximumPaisa!==undefined&&
  !validAmount(config.maximumPaisa))
  throw new BadRequestException(
   'Invalid maximum deduction amount'
  );

 if(config.minimumBasePaisa!==undefined&&
  !validAmount(config.minimumBasePaisa))
  throw new BadRequestException(
   'Invalid minimum calculation base'
  );

 if(config.employeeIds!==undefined){
  if(!Array.isArray(config.employeeIds)||
   !config.employeeIds.length||
   config.employeeIds.length>5000||
   config.employeeIds.some((x:unknown)=>
    typeof x!=='string'||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)
   ))
   throw new BadRequestException(
    'Invalid employee applicability list'
   );
 }

 if(config.employeeIds===undefined&&
  config.allEmployees!==true)
  throw new BadRequestException(
   'Explicit employee applicability is required'
  );

 if(config.employeeIds!==undefined&&
  config.allEmployees===true)
  throw new BadRequestException(
   'Choose one employee applicability mode'
  );
}

export async function loadPayrollPolicies(
 tx:any,
 startsOn:Date,
 endsOn:Date
):Promise<Row[]>{

 const records:Row[]=
  await tx.hrPayrollPolicy.findMany({
   where:{
    effectiveFrom:{lte:endsOn},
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
   'Payroll policy capacity exceeded'
  );

 const latest=new Map<string,Row>();

 for(const p of records){

  if(!supportedCategories.includes(p.category))
   continue;

  if(new Date(p.effectiveFrom)>startsOn)
   throw new ConflictException(
    'Mid-period statutory policy change requires reconciliation: '+
    p.code
   );

  if(!latest.has(p.code)){
   validatePayrollPolicy(
    p.category,p.configuration
   );

   latest.set(p.code,p);
  }
 }

 return [...latest.values()];
}

export function calculatePolicyDeductions(
 policies:Row[],
 employeeId:string,
 basic:bigint,
 gross:bigint
):Row[]{

 const lines:Row[]=[];
 const categories=new Set<string>();

 for(const p of policies){

  const c=p.configuration;

  if(c.allEmployees!==true&&
   !c.employeeIds.includes(employeeId))
   continue;

  if(categories.has(p.category))
   throw new ConflictException(
    'Overlapping statutory policies: '+p.category
   );

  categories.add(p.category);

  const base=c.base==='BASIC'?basic:gross;

  let amount=0n;
  let progressiveEvidence:any=null;

  if(base>=BigInt(c.minimumBasePaisa||'0')){

   if(c.method==='ANNUAL_PROGRESSIVE'){

    progressiveEvidence=
     calculateAnnualizedTax(c,base);

    amount=progressiveEvidence.amountPaisa;

   }else{

    amount=c.method==='FIXED_PAISA'?
     BigInt(c.amountPaisa):
     (base*BigInt(c.rateBps)+5000n)/10000n;
   }

   if(c.maximumPaisa!==undefined){
    const cap=BigInt(c.maximumPaisa);
    if(amount>cap)amount=cap;
   }
  }

  lines.push({
   kind:'DEDUCTION',
   code:p.category,
   description:p.name,
   amountPaisa:amount,
   sourceReference:'POLICY:'+p.id,
   policyId:p.id,
   policyCode:p.code,
   category:p.category,
   configuration:c,
   basePaisa:base.toString(),
   progressiveEvidence,
   authorityReference:p.authorityReference
  });
 }

 return lines;
}