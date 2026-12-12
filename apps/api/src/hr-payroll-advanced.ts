import {validatePayrollPolicy} from './hr-payroll-rules';
import {
 Controller,Get,Post,Body,Query,UseGuards,
 BadRequestException,ConflictException,Header
} from '@nestjs/common';
import {
 CurrentUser,JwtAuthGuard,RolesGuard,Roles,Principal
} from './auth';
import {Db} from './db';

function uuid(v:unknown):string {
 if(typeof v!=='string'||
 !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
  throw new BadRequestException('Invalid identifier');
 return v;
}

function txt(v:unknown,min=1,max=1000):string {
 if(typeof v!=='string'||v.trim().length<min||
 v.trim().length>max)
  throw new BadRequestException('Invalid text');
 return v.trim();
}

function day(v:unknown):Date {
 const s=txt(v,10,10);
 const d=new Date(s+'T00:00:00.000Z');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||
 !Number.isFinite(d.getTime())||
 d.toISOString().slice(0,10)!==s)
  throw new BadRequestException('Invalid date');
 return d;
}

function month(v:unknown):Date {
 const d=day(v);
 if(d.getUTCDate()!==1)
  throw new BadRequestException('First day of month required');
 return d;
}

function localToday():string {
 return new Date(Date.now()+18000000)
  .toISOString().slice(0,10);
}

function paisa(v:unknown):bigint {
 if(typeof v!=='string'||
 !/^\d{1,9}(\.\d{1,2})?$/.test(v))
  throw new BadRequestException('Invalid PKR amount');
 const [w,f='']=v.split('.');
 const n=BigInt(w)*100n+BigInt(f.padEnd(2,'0'));
 if(n<=0n)
  throw new BadRequestException('Positive amount required');
 return n;
}

function choice(v:unknown,allowed:string[]):string {
 const s=txt(v);
 if(!allowed.includes(s))
  throw new BadRequestException('Invalid selection');
 return s;
}

function integer(v:unknown,min:number,max:number):number {
 if(typeof v!=='number'||!Number.isInteger(v)||
 v<min||v>max)
  throw new BadRequestException('Invalid integer');
 return v;
}

function serialize(v:any):any {
 return JSON.parse(JSON.stringify(v,(_k,x)=>
  typeof x==='bigint'?x.toString():x));
}

@Controller('hr/payroll/advanced')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN')
export class HrPayrollAdvancedController {
 constructor(private db:Db){}

 private async execute<T>(
  fn:(tx:any)=>Promise<T>
 ):Promise<T> {
  try {
   return await this.db.$transaction(async tx=>{
    await tx.$executeRaw`
     UPDATE "HrPayrollWriteGuard"
     SET version=version+1 WHERE id=1
    `;
    return fn(tx);
   },{isolationLevel:'Serializable'});
  } catch(e:any) {
   if(['P2002','P2004','P2010','P2034'].includes(e?.code))
    throw new ConflictException(
     'Payroll integrity conflict. Refresh before retrying.'
    );
   throw e;
  }
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Get('workspace')
 @Header('Cache-Control','private, no-store')
 async workspace(){
  const [policies,credits,assignments,settlements,employees,periods]=
   await Promise.all([
    this.db.hrPayrollPolicy.findMany({
     include:{decision:true},
     orderBy:{createdAt:'desc'},take:500
    }),
    this.db.hrPayrollCreditAgreement.findMany({
     include:{
      decision:true,
      schedule:{orderBy:{sequence:'asc'}}
     },
     orderBy:{createdAt:'desc'},take:500
    }),
    this.db.hrPayrollCommissionAssignment.findMany({
     orderBy:{createdAt:'desc'},take:500
    }),
    this.db.hrPayrollSettlementCase.findMany({
     orderBy:{createdAt:'desc'},take:500
    }),
    this.db.hrEmployee.findMany({
     select:{
      id:true,employeeNumber:true,fullName:true,
      locationId:true,status:true
     },
     orderBy:{fullName:'asc'},take:5000
    }),
    this.db.hrPayrollPeriod.findMany({
     orderBy:{startsOn:'asc'},take:500
    })
   ]);

  return serialize({
   policies,credits,assignments,settlements,
   employees,periods,
   creditDisbursementAuthorized:false,
   creditRecoveryAuthorized:false,
   statutoryComplianceCertified:false,
   financialExecutionAuthorized:false
  });
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Post('policies')
 async policy(
  @CurrentUser() a:Principal,@Body() b:any
 ){
  const code=txt(b.code,2,40).toUpperCase();
  if(!/^[A-Z][A-Z0-9_]{1,39}$/.test(code))
   throw new BadRequestException('Invalid policy code');

  const category=choice(b.category,[
   'COMMISSION','INCOME_TAX','EOBI','SESSI','PROVIDENT_FUND','GRATUITY','MINIMUM_WAGE','OVERTIME','PRORATION','LEAVE_ENCASHMENT'
  ]);

  const effectiveFrom=day(b.effectiveFrom);
  if(effectiveFrom.toISOString().slice(0,10)<localToday())
   throw new BadRequestException(
    'Retrospective policy creation is prohibited'
   );

  const configuration=b.configuration;
  validatePayrollPolicy(category,configuration);
  if(!configuration||typeof configuration!=='object'||
   Array.isArray(configuration)||
   JSON.stringify(configuration).length>16000)
   throw new BadRequestException(
    'Valid policy configuration required'
   );

  return serialize(await this.execute(tx=>
   tx.hrPayrollPolicy.create({
    data:{
     code,name:txt(b.name,2,150),category,
     effectiveFrom,configuration,
     authorityReference:txt(b.authorityReference,5,500),
     reason:txt(b.reason,5),
     createdById:a.id
    }
   })
  ));
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER')
 @Post('policy-decisions')
 async policyDecision(
  @CurrentUser() a:Principal,@Body() b:any
 ){
  return serialize(await this.execute(async tx=>{
   const p=await tx.hrPayrollPolicy.findUnique({
    where:{id:uuid(b.policyId)},
    include:{decision:true}
   });

   if(!p||p.decision)
    throw new ConflictException('Policy unavailable for review');

   validatePayrollPolicy(p.category,p.configuration);

   if(p.createdById===a.id)
    throw new ConflictException('Independent reviewer required');

   return tx.hrPayrollPolicyDecision.create({
    data:{
     policyId:p.id,
     decision:choice(b.decision,['APPROVED','REJECTED']),
     reason:txt(b.reason,5),
     decidedById:a.id
    }
   });
  }));
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Post('credits')
 async credit(
  @CurrentUser() a:Principal,@Body() b:any
 ){
  const employeeId=uuid(b.employeeId);
  const principalPaisa=paisa(b.principal);
  const installments=integer(b.installments,1,60);
  const firstRecoveryMonth=month(b.firstRecoveryMonth);

  if(firstRecoveryMonth.toISOString().slice(0,10)<localToday())
   throw new BadRequestException(
    'Recovery must start in a future month'
   );

  if(principalPaisa<BigInt(installments))
   throw new BadRequestException('Installment amount too small');

  return serialize(await this.execute(async tx=>{
   const e=await tx.hrEmployee.findUnique({
    where:{id:employeeId}
   });

   if(!e||!['ACTIVE','PROBATION'].includes(e.status))
    throw new ConflictException('Employee is not eligible');

   return tx.hrPayrollCreditAgreement.create({
    data:{
     employeeId,
     kind:choice(b.kind,['LOAN','SALARY_ADVANCE']),
     principalPaisa,installments,firstRecoveryMonth,
     reason:txt(b.reason,5),
     createdById:a.id
    }
   });
  }));
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER')
 @Post('credit-decisions')
 async creditDecision(
  @CurrentUser() a:Principal,@Body() b:any
 ){
  return serialize(await this.execute(async tx=>{
   const c=await tx.hrPayrollCreditAgreement.findUnique({
    where:{id:uuid(b.agreementId)},
    include:{decision:true}
   });

   if(!c||c.decision)
    throw new ConflictException('Credit unavailable for review');

   if(c.createdById===a.id)
    throw new ConflictException('Independent reviewer required');

   const decision=choice(
    b.decision,['APPROVED','REJECTED']
   );

   const schedule:any[]=[];

   if(decision==='APPROVED'){
    const employee=await tx.hrEmployee.findUnique({
     where:{id:c.employeeId}
    });

    if(!employee||
     !['ACTIVE','PROBATION'].includes(employee.status))
     throw new ConflictException('Employee no longer eligible');

    const principal=BigInt(c.principalPaisa);
    const count=BigInt(c.installments);
    const base=principal/count;

    for(let i=0;i<c.installments;i++){
     const startsOn=new Date(c.firstRecoveryMonth);
     startsOn.setUTCMonth(startsOn.getUTCMonth()+i);

     const periods=await tx.hrPayrollPeriod.findMany({
      where:{startsOn}
     });

     if(periods.length!==1)
      throw new ConflictException(
       'Create the required monthly payroll period: '+
       startsOn.toISOString().slice(0,10)
      );

     schedule.push({
      agreementId:c.id,
      periodId:periods[0].id,
      sequence:i+1,
      amountPaisa:base+
       (i===c.installments-1?principal%count:0n)
     });
    }
   }

   const result=await tx.hrPayrollCreditDecision.create({
    data:{
     agreementId:c.id,decision,
     reason:txt(b.reason,5),decidedById:a.id
    }
   });

   if(schedule.length)
    await tx.hrPayrollCreditInstallment.createMany({
     data:schedule
    });

   return {
    decision:result,
    schedule,
    disbursementAuthorized:false,
    recoveryAuthorized:false
   };
  }));
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Post('commission-assignments')
 async commissionAssignment(
  @CurrentUser() a:Principal,@Body() b:any
 ){
  return serialize(await this.execute(async tx=>{
   const sale=await tx.posSale.findUnique({
    where:{id:uuid(b.saleId)}
   });

   if(!sale||sale.status!=='ACCEPTED')
    throw new ConflictException('Accepted POS sale required');

   const employeeId=uuid(b.employeeId);

   return tx.hrPayrollCommissionAssignment.create({
    data:{
     saleId:sale.id,
     employeeId,
     locationId:sale.locationId,
     reason:txt(b.reason,5),
     recordedById:a.id
    }
   });
  }));
 }
}