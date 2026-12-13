import {
 ConflictException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

const EMPLOYEE_CATEGORIES=new Set([
 'INCOME_TAX',
 'EOBI',
 'SESSI',
 'PROVIDENT_FUND'
]);

const EMPLOYER_CATEGORIES=new Set([
 'EOBI',
 'SESSI',
 'PROVIDENT_FUND'
]);

const MAX_BIGINT=9223372036854775807n;

interface RecognitionLine {
 authorizationId:string;
 payrollEmployeeId:string;
 employeeId:string;
 locationId:string;
 category:string;
 contributionKind:'EMPLOYEE'|'EMPLOYER';
 currency:string;
 sourceReference:string;
 amountPaisa:bigint;
 evidence:Prisma.InputJsonObject;
}

function fail(message:string):never{
 throw new ConflictException(message);
}

function amount(value:unknown):bigint{

 let result:bigint;

 if(typeof value==='bigint'){
  result=value;
 }else if(
  typeof value==='string'&&
  /^\d{1,19}$/.test(value)
 ){
  result=BigInt(value);
 }else{
  return fail('Invalid statutory monetary evidence');
 }

 if(result<0n||result>MAX_BIGINT){
  return fail('Statutory monetary amount out of range');
 }

 return result;
}

function object(
 value:unknown,
 label:string
):Record<string,unknown>{

 if(
  !value||
  typeof value!=='object'||
  Array.isArray(value)
 ){
  return fail('Invalid '+label);
 }

 return value as Record<string,unknown>;
}

function identifier(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
   .test(value)
 ){
  return fail('Invalid statutory policy identifier');
 }

 return value.toLowerCase();
}

function jsonEvidence(
 value:unknown
):Prisma.InputJsonObject{

 return JSON.parse(
  JSON.stringify(
   value,
   (_,item)=>
    typeof item==='bigint'
     ?item.toString()
     :item
  )
 ) as Prisma.InputJsonObject;
}

export async function prepareStatutoryRecognition(
 tx:Tx,
 authorizationId:string
){

 const authorization=
  await tx.hrPayrollAuthorization.findUnique({
   where:{id:authorizationId},
   include:{
    review:{
     include:{
      submission:{
       include:{
        run:{
         include:{
          seal:true,
          employees:{
           include:{lines:true}
          }
         }
        }
       }
      }
     }
    }
   }
  });

 if(!authorization){
  throw new NotFoundException(
   'Payroll authorization not found'
  );
 }

 if(authorization.review.decision!=='APPROVED'){
  fail('Approved payroll review required');
 }

 const run=authorization.review.submission.run;

 if(!run.seal){
  fail('Sealed payroll run required');
 }

 if(run.periodId!==authorization.periodId){
  fail('Payroll authorization period mismatch');
 }

 if(!run.employees.length){
  fail('Authorized payroll contains no employees');
 }

 const recognition:RecognitionLine[]=[];

 let grossTotal=0n;
 let deductionTotal=0n;
 let netTotal=0n;

 for(const employee of run.employees){

  if(employee.currency!=='PKR'){
   fail('Unsupported payroll currency');
  }

  const gross=amount(employee.grossPaisa);
  const deduction=amount(employee.deductionPaisa);
  const net=amount(employee.netPaisa);

  if(gross-deduction!==net){
   fail('Employee payroll totals do not reconcile');
  }

  const earnings=employee.lines
   .filter(line=>line.kind==='EARNING')
   .reduce(
    (sum,line)=>sum+amount(line.amountPaisa),
    0n
   );

  const deductions=employee.lines
   .filter(line=>line.kind==='DEDUCTION')
   .reduce(
    (sum,line)=>sum+amount(line.amountPaisa),
    0n
   );

  if(earnings!==gross||deductions!==deduction){
   fail('Payroll line totals do not reconcile');
  }

  grossTotal+=gross;
  deductionTotal+=deduction;
  netTotal+=net;

  const common={
   authorizationId:authorization.id,
   payrollEmployeeId:employee.id,
   employeeId:employee.employeeId,
   locationId:employee.locationId,
   currency:employee.currency
  };

  const references=new Set<string>();

  for(const line of employee.lines){

   if(
    line.kind!=='DEDUCTION'||
    !EMPLOYEE_CATEGORIES.has(line.code)
   ){
    continue;
   }

   const value=amount(line.amountPaisa);

   if(value===0n)continue;

   if(
    !line.sourceReference||
    references.has(line.sourceReference)
   ){
    fail('Duplicate statutory deduction reference');
   }

   references.add(line.sourceReference);

   recognition.push({
    ...common,
    category:line.code,
    contributionKind:'EMPLOYEE',
    sourceReference:line.sourceReference,
    amountPaisa:value,
    evidence:jsonEvidence({
     payrollLineId:line.id,
     sourceReference:line.sourceReference,
     category:line.code,
     amountPaisa:value,
     evidenceOrigin:'SEALED_PAYROLL_LINE',
     statutoryComplianceCertified:false
    })
   });
  }

  const snapshot=object(
   employee.calculationSnapshot,
   'payroll calculation snapshot'
  );

  const employer=object(
   snapshot.employerContributionEvidence,
   'employer contribution snapshot'
  );

  if(!Array.isArray(employer.contributions)){
   fail('Employer contribution evidence unavailable');
  }

  let employerTotal=0n;

  const seen=new Set<string>();

  for(const item of employer.contributions){

   const contribution=object(
    item,
    'employer contribution evidence'
   );

   const category=String(
    contribution.category??''
   );

   if(!EMPLOYER_CATEGORIES.has(category)){
    fail('Unsupported employer contribution category');
   }

   if(seen.has(category)){
    fail('Duplicate employer contribution category');
   }

   seen.add(category);

   const policyId=identifier(
    contribution.policyId
   );

   const value=amount(
    contribution.amountPaisa
   );

   employerTotal+=value;

   if(contribution.employeeDeduction!==false){
    fail('Employer contribution classification mismatch');
   }

   if(value===0n)continue;

   const reference=
    'EMPLOYER_CONTRIBUTION:'+policyId;

   if(references.has(reference)){
    fail('Duplicate statutory source reference');
   }

   references.add(reference);

   recognition.push({
    ...common,
    category,
    contributionKind:'EMPLOYER',
    sourceReference:reference,
    amountPaisa:value,
    evidence:jsonEvidence({
     ...contribution,
     policyId,
     evidenceOrigin:'SEALED_EMPLOYER_CONTRIBUTION',
     statutoryComplianceCertified:false
    })
   });
  }

  if(
   amount(
    employer.totalEmployerContributionPaisa
   )!==employerTotal
  ){
   fail('Employer contribution total mismatch');
  }

  if(
   amount(
    employer.estimatedEmployerCostPaisa
   )!==gross+employerTotal
  ){
   fail('Employer payroll cost mismatch');
  }
 }

 if(
  grossTotal!==authorization.grossPaisa||
  deductionTotal!==authorization.deductionPaisa||
  netTotal!==authorization.netPaisa
 ){
  fail('Authorized payroll totals do not reconcile');
 }

 const employeeTotal=recognition
  .filter(row=>row.contributionKind==='EMPLOYEE')
  .reduce((sum,row)=>sum+row.amountPaisa,0n);

 const employerTotal=recognition
  .filter(row=>row.contributionKind==='EMPLOYER')
  .reduce((sum,row)=>sum+row.amountPaisa,0n);

 return {
  authorizationId,
  periodId:authorization.periodId,
  runId:run.id,
  currency:'PKR',
  employeeCount:run.employees.length,
  grossPaisa:grossTotal,
  deductionPaisa:deductionTotal,
  netPaisa:netTotal,
  employeeStatutoryPaisa:employeeTotal,
  employerStatutoryPaisa:employerTotal,
  totalStatutoryPaisa:employeeTotal+employerTotal,
  totalEmployerCostPaisa:grossTotal+employerTotal,
  recognition,
  statutoryComplianceCertified:false,
  accountingPostingAuthorized:false,
  financialActivation:false
 };
}

export async function prepareStatutoryRecognitionWrites(
 tx:Tx,
 authorizationId:string
){

 const prepared=await prepareStatutoryRecognition(
  tx,authorizationId
 );

 const existing=
  await tx.hrPayrollStatutoryLiability.findMany({
   where:{authorizationId}
  });

 const expected=new Map(
  prepared.recognition.map(row=>[
   row.payrollEmployeeId+':'+row.sourceReference,
   row
  ])
 );

 for(const liability of existing){

  const key=
   liability.payrollEmployeeId+':'+
   liability.sourceReference;

  const row=expected.get(key);

  if(
   !row||
   liability.amountPaisa!==row.amountPaisa||
   liability.category!==row.category||
   liability.contributionKind!==row.contributionKind||
   liability.currency!==row.currency
  ){
   fail('Existing statutory recognition conflict');
  }

  expected.delete(key);
 }

 const pending=[...expected.values()].map(row=>({
  authorizationId:row.authorizationId,
  payrollEmployeeId:row.payrollEmployeeId,
  category:row.category,
  contributionKind:row.contributionKind,
  amountPaisa:row.amountPaisa,
  currency:row.currency,
  sourceReference:row.sourceReference,
  evidence:row.evidence
 }));

 return {
  ...prepared,
  existingLiabilities:existing.length,
  pendingLiabilities:pending.length,
  pending,
  persisted:false,
  financialActivation:false
 };
}
