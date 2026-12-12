import {
 Controller,
 Get,
 Query,
 Header,
 UseGuards,
 BadRequestException,
 ConflictException,
 NotFoundException
} from '@nestjs/common';

import {Db} from './db';
import {
 CurrentUser,JwtAuthGuard,RolesGuard,Roles,Principal
} from './auth';

type Row=Record<string,any>;

function identifier(v:any):string{

 if(typeof v!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
  throw new BadRequestException(
   'Invalid payroll identifier'
  );

 return v;
}

function serial(v:any){

 return JSON.parse(
  JSON.stringify(v,(_,value)=>
   typeof value==='bigint'?
    value.toString():value
  )
 );
}

function amount(v:any):bigint{

 if(typeof v==='bigint'){
  if(v<0n)
   throw new ConflictException(
    'Negative payroll evidence'
   );

  return v;
 }

 if(typeof v!=='string'||!/^\d+$/.test(v))
  throw new ConflictException(
   'Invalid payroll monetary evidence'
  );

 return BigInt(v);
}

function totals(){

 return {
  employees:0,
  basicPaisa:0n,
  grossPaisa:0n,
  deductionPaisa:0n,
  netPaisa:0n,
  commissionPaisa:0n,
  incomeTaxPaisa:0n,
  employeeEobiPaisa:0n,
  employeeSessiPaisa:0n,
  employeeProvidentFundPaisa:0n,
  employerEobiPaisa:0n,
  employerSessiPaisa:0n,
  employerProvidentFundPaisa:0n,
  employerContributionPaisa:0n,
  employerCostPaisa:0n,
  contributionEvidenceMissing:0
 };
}

function summarizeEmployee(e:Row){

 const basic=amount(e.basicPaisa);
 const gross=amount(e.grossPaisa);
 const deduction=amount(e.deductionPaisa);
 const net=amount(e.netPaisa);

 if(gross-deduction!==net)
  throw new ConflictException(
   'Payroll employee totals do not reconcile'
  );

 const lines:Row[]=e.lines||[];

 const earnings=lines
  .filter(l=>l.kind==='EARNING')
  .reduce((n,l)=>n+amount(l.amountPaisa),0n);

 const deductions=lines
  .filter(l=>l.kind==='DEDUCTION')
  .reduce((n,l)=>n+amount(l.amountPaisa),0n);

 if(earnings!==gross||deductions!==deduction)
  throw new ConflictException(
   'Payroll line totals do not reconcile'
  );

 function lineTotal(kind:string,code:string){

  return lines
   .filter(l=>l.kind===kind&&l.code===code)
   .reduce((n,l)=>n+amount(l.amountPaisa),0n);
 }

 const snapshot=e.calculationSnapshot||{};

 const contributionEvidence=
  snapshot.employerContributionEvidence;

 const missing=!contributionEvidence;

 const employer:Record<string,bigint>={
  EOBI:0n,
  SESSI:0n,
  PROVIDENT_FUND:0n
 };

 if(contributionEvidence){

  if(!Array.isArray(
   contributionEvidence.contributions
  ))
   throw new ConflictException(
    'Invalid employer contribution snapshot'
   );

  const seen=new Set<string>();

  for(const c of contributionEvidence.contributions){

   if(!Object.prototype.hasOwnProperty.call(
    employer,c.category
   ))
    throw new ConflictException(
     'Unsupported employer contribution category'
    );

   if(seen.has(c.category))
    throw new ConflictException(
     'Duplicate employer contribution evidence'
    );

   seen.add(c.category);

   employer[c.category]=amount(c.amountPaisa);
  }
 }

 const employerTotal=
  employer.EOBI+
  employer.SESSI+
  employer.PROVIDENT_FUND;

 if(contributionEvidence){

  if(amount(
   contributionEvidence.totalEmployerContributionPaisa
  )!==employerTotal)
   throw new ConflictException(
    'Employer contribution totals do not reconcile'
   );

  if(amount(
   contributionEvidence.estimatedEmployerCostPaisa
  )!==gross+employerTotal)
   throw new ConflictException(
    'Employer cost totals do not reconcile'
   );
 }

 return {
  employeeId:e.employeeId,
  employeeNumber:e.employeeNumber,
  employeeName:e.employeeName,
  locationId:e.locationId,
  basicPaisa:basic,
  grossPaisa:gross,
  deductionPaisa:deduction,
  netPaisa:net,
  commissionPaisa:lineTotal(
   'EARNING','COMMISSION'
  ),
  incomeTaxPaisa:lineTotal(
   'DEDUCTION','INCOME_TAX'
  ),
  employeeEobiPaisa:lineTotal(
   'DEDUCTION','EOBI'
  ),
  employeeSessiPaisa:lineTotal(
   'DEDUCTION','SESSI'
  ),
  employeeProvidentFundPaisa:lineTotal(
   'DEDUCTION','PROVIDENT_FUND'
  ),
  employerEobiPaisa:employer.EOBI,
  employerSessiPaisa:employer.SESSI,
  employerProvidentFundPaisa:
   employer.PROVIDENT_FUND,
  employerContributionPaisa:employerTotal,
  employerCostPaisa:gross+employerTotal,
  contributionEvidenceMissing:missing,
  statutoryPolicyEvidence:
   snapshot.statutoryPolicyEvidence||[],
  commissionEvidence:
   snapshot.commissionEvidence||null,
  employerContributionEvidence:
   contributionEvidence||null
 };
}

function accumulate(target:Row,e:Row){

 target.employees++;

 for(const key of Object.keys(target)){

  if(typeof target[key]==='bigint')
   target[key]+=e[key];
 }

 if(e.contributionEvidenceMissing)
  target.contributionEvidenceMissing++;
}

@Controller('hr/payroll/reporting')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN')
export class HrPayrollReportingController{

 constructor(private readonly db:Db){}

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Get('workspace')
 @Header('Cache-Control','no-store')
 async workspace(){

  const runs=await this.db.hrPayrollRun.findMany({
   where:{seal:{isNot:null}},
   include:{
    period:true,
    seal:true
   },
   orderBy:{createdAt:'desc'},
   take:501
  });

  return serial({
   runs:runs.slice(0,500),
   truncated:runs.length>500,
   draftReporting:true,
   paymentAuthorized:false,
   statutoryComplianceCertified:false
  });
 }

 private async readRun(runId:string){

  const run=await this.db.hrPayrollRun.findUnique({
   where:{id:identifier(runId)},
   include:{
    period:true,
    seal:true,
    employees:{
     include:{lines:true},
     orderBy:{employeeNumber:'asc'},
     take:5001
    }
   }
  });

  if(!run)
   throw new NotFoundException(
    'Payroll run not found'
   );

  if(!run.seal)
   throw new ConflictException(
    'Unsealed payroll cannot be reported'
   );

  if(run.employees.length>5000)
   throw new ConflictException(
    'Payroll report capacity exceeded'
   );

  const employees=run.employees.map(
   summarizeEmployee
  );

  const total=totals();

  const byLocation=new Map<string,Row>();

  for(const employee of employees){

   accumulate(total,employee);

   if(!byLocation.has(employee.locationId))
    byLocation.set(employee.locationId,{
     locationId:employee.locationId,
     ...totals()
    });

   accumulate(
    byLocation.get(employee.locationId)!,
    employee
   );
  }

  const locations=await this.db.location.findMany({
   where:{
    id:{in:[...byLocation.keys()]}
   },
   select:{
    id:true,
    code:true,
    name:true
   }
  });

  const locationNames=new Map(
   locations.map(l=>[l.id,l])
  );

  const locationTotals=[...byLocation.values()]
   .map(l=>({
    ...l,
    locationCode:
     locationNames.get(l.locationId)?.code||
     l.locationId,
    locationName:
     locationNames.get(l.locationId)?.name||
     l.locationId
   }));

  return {
   run:{
    id:run.id,
    periodId:run.periodId,
    period:run.period,
    version:run.version,
    status:run.status,
    createdAt:run.createdAt
   },
   total,
   employees,
   locationTotals,
   contributionEvidenceComplete:
    total.contributionEvidenceMissing===0,
   draftReporting:true,
   paymentAuthorized:false,
   accountingPostingAuthorized:false,
   statutoryComplianceCertified:false
  };
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Get('register')
 @Header('Cache-Control','no-store')
 async register(@Query('runId') runId:string){

  return serial(await this.readRun(runId));
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Get('compare')
 @Header('Cache-Control','no-store')
 async compare(
  @Query('previousRunId') previousRunId:string,
  @Query('currentRunId') currentRunId:string
 ){

  if(previousRunId===currentRunId)
   throw new BadRequestException(
    'Select two different payroll versions'
   );

  const previous=await this.readRun(previousRunId);
  const current=await this.readRun(currentRunId);

  if(previous.run.periodId!==current.run.periodId)
   throw new BadRequestException(
    'Comparison requires the same payroll period'
   );

  if(previous.run.version>=current.run.version)
   throw new BadRequestException(
    'Current version must be newer'
   );

  const oldEmployees=new Map(
   previous.employees.map(e=>[e.employeeId,e])
  );

  const newEmployees=new Map(
   current.employees.map(e=>[e.employeeId,e])
  );

  const ids=new Set([
   ...oldEmployees.keys(),
   ...newEmployees.keys()
  ]);

  const changes:Row[]=[];

  for(const id of ids){

   const before=oldEmployees.get(id);
   const after=newEmployees.get(id);

   const delta={
    grossPaisa:
     (after?.grossPaisa||0n)-
     (before?.grossPaisa||0n),
    deductionPaisa:
     (after?.deductionPaisa||0n)-
     (before?.deductionPaisa||0n),
    netPaisa:
     (after?.netPaisa||0n)-
     (before?.netPaisa||0n),
    employerContributionPaisa:
     (after?.employerContributionPaisa||0n)-
     (before?.employerContributionPaisa||0n),
    employerCostPaisa:
     (after?.employerCostPaisa||0n)-
     (before?.employerCostPaisa||0n)
   };

   const evidenceComplete=
    !before?.contributionEvidenceMissing&&
    !after?.contributionEvidenceMissing;

   if(!before||!after||
    Object.values(delta).some(v=>v!==0n)||
    !evidenceComplete){

    changes.push({
     employeeId:id,
     employeeNumber:
      after?.employeeNumber||before?.employeeNumber,
     employeeName:
      after?.employeeName||before?.employeeName,
     changeType:!before?'ADDED':
      !after?'REMOVED':'REVIEW',
     contributionEvidenceComplete:evidenceComplete,
     ...delta
    });
   }
  }

  return serial({
   previous:previous.run,
   current:current.run,
   previousTotal:previous.total,
   currentTotal:current.total,
   changes,
   comparisonOnly:true,
   reconciliationAuthorized:false,
   paymentAuthorized:false
  });
 }
}