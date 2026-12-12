import {
 BadRequestException,
 ConflictException
} from '@nestjs/common';

type Row=Record<string,any>;

function money(v:unknown):boolean{
 return typeof v==='string'&&
  /^\d{1,15}$/.test(v);
}

function rate(v:unknown):boolean{
 return typeof v==='number'&&
  Number.isInteger(v)&&
  v>=0&&v<=10000;
}

function divide(n:bigint,d:bigint):bigint{

 if(n<0n||d<=0n)
  throw new ConflictException(
   'Invalid statutory monetary arithmetic'
  );

 return (n+d/2n)/d;
}

export function validateProgressiveTax(c:any){

 if(c.version!==1)
  throw new BadRequestException(
   'Unsupported progressive tax policy version'
  );

 if(c.method!=='ANNUAL_PROGRESSIVE')
  throw new BadRequestException(
   'Invalid progressive tax method'
  );

 if(!['BASIC','GROSS'].includes(c.base))
  throw new BadRequestException(
   'Invalid taxable earnings base'
  );

 if(!Array.isArray(c.brackets)||
    !c.brackets.length||
    c.brackets.length>50)
  throw new BadRequestException(
   'Between 1 and 50 tax brackets are required'
  );

 let previous=0n;
 let previousRate=-1;

 for(let i=0;i<c.brackets.length;i++){

  const b=c.brackets[i];

  if(!b||typeof b!=='object')
   throw new BadRequestException(
    'Invalid tax bracket'
   );

  if(!rate(b.rateBps))
   throw new BadRequestException(
    'Invalid marginal tax rate'
   );

  if(b.rateBps<previousRate)
   throw new BadRequestException(
    'Marginal rates must not decrease'
   );

  previousRate=b.rateBps;

  if(b.upToPaisa===null){

   if(i!==c.brackets.length-1)
    throw new BadRequestException(
     'Unlimited bracket must be last'
    );

  }else{

   if(!money(b.upToPaisa))
    throw new BadRequestException(
     'Invalid annual bracket threshold'
    );

   const upper=BigInt(b.upToPaisa);

   if(upper<=previous)
    throw new BadRequestException(
     'Tax thresholds must increase'
    );

   previous=upper;
  }
 }

 if(c.brackets[c.brackets.length-1].upToPaisa!==null)
  throw new BadRequestException(
   'Final tax bracket must be unlimited'
  );
}

export function validateEmployerContribution(
 category:string,
 c:any
){

 if(c.employerContribution===undefined)
  return;

 if(![
  'EOBI',
  'SESSI',
  'PROVIDENT_FUND'
 ].includes(category))
  throw new BadRequestException(
   'Employer contribution unsupported for this category'
  );

 const e=c.employerContribution;

 if(!e||typeof e!=='object'||Array.isArray(e))
  throw new BadRequestException(
   'Invalid employer contribution configuration'
  );

 if(!['FIXED_PAISA','BASIS_POINTS']
  .includes(e.method))
  throw new BadRequestException(
   'Invalid employer contribution method'
  );

 if(!['BASIC','GROSS'].includes(e.base))
  throw new BadRequestException(
   'Invalid employer contribution base'
  );

 if(e.method==='FIXED_PAISA'&&!money(e.amountPaisa))
  throw new BadRequestException(
   'Invalid employer contribution amount'
  );

 if(e.method==='BASIS_POINTS'&&!rate(e.rateBps))
  throw new BadRequestException(
   'Invalid employer contribution rate'
  );

 for(const key of [
  'maximumPaisa',
  'minimumBasePaisa'
 ]){

  if(e[key]!==undefined&&!money(e[key]))
   throw new BadRequestException(
    'Invalid employer contribution limit'
   );
 }
}

export function calculateAnnualizedTax(
 c:any,
 monthlyBase:bigint
){

 validateProgressiveTax(c);

 if(monthlyBase<0n)
  throw new ConflictException(
   'Negative taxable earnings'
  );

 const annualBase=monthlyBase*12n;

 let lower=0n;
 let numerator=0n;

 const evidence:Row[]=[];

 for(const bracket of c.brackets){

  if(annualBase<=lower)
   break;

  const upper=bracket.upToPaisa===null?
   annualBase:
   BigInt(bracket.upToPaisa);

  const applicableUpper=
   annualBase<upper?annualBase:upper;

  const taxable=applicableUpper-lower;

  if(taxable>0n){

   const bracketNumerator=
    taxable*BigInt(bracket.rateBps);

   numerator+=bracketNumerator;

   evidence.push({
    lowerPaisa:lower.toString(),
    upperPaisa:applicableUpper.toString(),
    taxablePaisa:taxable.toString(),
    rateBps:bracket.rateBps,
    taxNumerator:bracketNumerator.toString()
   });
  }

  lower=applicableUpper;
 }

 const annualTax=divide(numerator,10000n);
 const monthlyTax=divide(numerator,120000n);

 return {
  amountPaisa:monthlyTax,
  monthlyBasePaisa:monthlyBase.toString(),
  annualizedBasePaisa:annualBase.toString(),
  estimatedAnnualTaxPaisa:annualTax.toString(),
  bracketEvidence:evidence,
  calculationMethod:'ANNUALIZED_MONTHLY_ESTIMATE',
  yearToDateReconciled:false,
  statutoryComplianceCertified:false
 };
}

export function calculateEmployerContributions(
 policies:Row[],
 employeeId:string,
 basic:bigint,
 gross:bigint
){

 const results:Row[]=[];
 const seen=new Set<string>();

 for(const p of policies){

  const c=p.configuration;

  if(c.allEmployees!==true&&
   !c.employeeIds.includes(employeeId))
   continue;

  if(c.employerContribution===undefined)
   continue;

  validateEmployerContribution(p.category,c);

  if(seen.has(p.category))
   throw new ConflictException(
    'Overlapping employer contribution policies'
   );

  seen.add(p.category);

  const e=c.employerContribution;

  const base=e.base==='BASIC'?basic:gross;

  let amount=0n;

  if(base>=BigInt(e.minimumBasePaisa||'0')){

   amount=e.method==='FIXED_PAISA'?
    BigInt(e.amountPaisa):
    divide(base*BigInt(e.rateBps),10000n);

   if(e.maximumPaisa!==undefined){

    const maximum=BigInt(e.maximumPaisa);

    if(amount>maximum)
     amount=maximum;
   }
  }

  results.push({
   category:p.category,
   policyId:p.id,
   policyCode:p.code,
   basePaisa:base.toString(),
   amountPaisa:amount.toString(),
   configuration:e,
   employeeDeduction:false,
   accountingPostingAuthorized:false,
   paymentAuthorized:false
  });
 }

 const total=results.reduce(
  (n,r)=>n+BigInt(r.amountPaisa),0n
 );

 return {
  contributions:results,
  totalEmployerContributionPaisa:total.toString(),
  estimatedEmployerCostPaisa:(gross+total).toString(),
  statutoryComplianceCertified:false
 };
}