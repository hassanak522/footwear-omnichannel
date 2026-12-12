import {
 Controller,Get,Post,Body,Query,Header,UseGuards,
 BadRequestException,ConflictException,NotFoundException
} from '@nestjs/common';

import {
 JwtAuthGuard,RolesGuard,Roles,CurrentUser,Principal
} from './auth';

import {Db} from './db';

type Row=Record<string,any>;

function identifier(v:unknown):string{

 if(typeof v!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
  throw new BadRequestException(
   'Invalid identifier'
  );

 return v;
}

function requiredText(
 v:unknown,
 min=5,
 max=1000
):string{

 if(typeof v!=='string'||
  v.trim().length<min||
  v.trim().length>max)
  throw new BadRequestException(
   'A valid supporting explanation is required'
  );

 return v.trim();
}

function paisa(v:unknown):bigint{

 if(typeof v!=='string'||
  !/^\d{1,12}(\.\d{1,2})?$/.test(v))
  throw new BadRequestException(
   'Enter a nonnegative PKR amount with at most two decimal places'
  );

 const [whole,fraction='']=v.split('.');

 return BigInt(whole)*100n+
  BigInt(fraction.padEnd(2,'0'));
}

function integer(
 v:unknown,
 min:number,
 max:number
):number{

 if(typeof v!=='number'||
  !Number.isInteger(v)||
  v<min||v>max)
  throw new BadRequestException(
   'Invalid calculation quantity'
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

function localDate(value:Date){

 return new Date(
  value.getTime()+18000000
 ).toISOString().slice(0,10);
}

function divide(n:bigint,d:bigint){

 if(n<0n||d<=0n)
  throw new ConflictException(
   'Invalid settlement arithmetic'
  );

 return (n+d/2n)/d;
}

function closureEvent(event:Row){

 const before=event.before as Row;
 const after=event.after as Row;

 return event.eventType===
  'EMPLOYMENT_STATUS_CHANGED'&&
  !!before&&!!after&&
  !['RESIGNED','TERMINATED'].includes(
   before.status
  )&&
  ['RESIGNED','TERMINATED'].includes(
   after.status
  );
}

@Controller('hr/payroll/settlements')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN')
export class HrPayrollSettlementController{

 constructor(private readonly db:Db){}

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Get('workspace')
 @Header('Cache-Control','no-store')
 async workspace(){

  const employees=await this.db.hrEmployee.findMany({
   where:{
    status:{in:['RESIGNED','TERMINATED']}
   },
   select:{
    id:true,
    employeeNumber:true,
    fullName:true,
    joiningDate:true,
    status:true,
    locationId:true
   },
   orderBy:{employeeNumber:'asc'},
   take:1001
  });

  if(employees.length>1000)
   throw new ConflictException(
    'Settlement workspace capacity exceeded'
   );

  return serial({
   employees,
   draftOnly:true,
   paymentAuthorized:false,
   accountingPostingAuthorized:false
  });
 }

 private async evidence(
  tx:any,
  employeeId:string
 ){

  const employee=await tx.hrEmployee.findUnique({
   where:{id:employeeId},
   select:{
    id:true,
    employeeNumber:true,
    fullName:true,
    joiningDate:true,
    status:true,
    locationId:true
   }
  });

  if(!employee)
   throw new NotFoundException(
    'Employee not found'
   );

  if(!['RESIGNED','TERMINATED'].includes(
   employee.status
  ))
   throw new ConflictException(
    'Employment must be closed before settlement calculation'
   );

  const events:Row[]=
   await tx.hrEmployeeEvent.findMany({
    where:{
     employeeId,
     eventType:'EMPLOYMENT_STATUS_CHANGED'
    },
    orderBy:{createdAt:'desc'},
    take:1001
   });

  if(events.length>1000)
   throw new ConflictException(
    'Employment history capacity exceeded'
   );

  const closures=events.filter(closureEvent);

  if(closures.length!==1)
   throw new ConflictException(
    'A unique employment closure event is required'
   );

  const closure=closures[0];

  if(closure.after.status!==employee.status)
   throw new ConflictException(
    'Employment closure evidence mismatch'
   );

  const closureDate=localDate(
   new Date(closure.createdAt)
  );

  const date=new Date(
   closureDate+'T00:00:00.000Z'
  );

  const structure=
   await tx.hrSalaryStructure.findFirst({
    where:{
     employeeId,
     effectiveFrom:{lte:date},
     seal:{isNot:null}
    },
    include:{
     components:true,
     seal:true
    },
    orderBy:{effectiveFrom:'desc'}
   });

  if(!structure)
   throw new ConflictException(
    'No sealed salary structure available at employment closure'
   );

  const payrollRecords:Row[]=
   await tx.hrPayrollEmployee.findMany({
    where:{
     employeeId,
     run:{seal:{isNot:null}}
    },
    select:{
     id:true,
     basicPaisa:true,
     grossPaisa:true,
     deductionPaisa:true,
     netPaisa:true,
     run:{
      select:{
       id:true,
       version:true,
       status:true,
       period:true
      }
     }
    },
    orderBy:{createdAt:'desc'},
    take:501
   });

  if(payrollRecords.length>500)
   throw new ConflictException(
    'Payroll history capacity exceeded'
   );

  const credits:Row[]=
   await tx.hrPayrollCreditAgreement.findMany({
    where:{
     employeeId,
     decision:{
      is:{decision:'APPROVED'}
     }
    },
    include:{
     decision:true,
     schedule:{
      include:{period:true},
      orderBy:{sequence:'asc'}
     }
    },
    orderBy:{createdAt:'desc'},
    take:501
   });

  if(credits.length>500)
   throw new ConflictException(
    'Credit history capacity exceeded'
   );

  const approvedPrincipal=credits.reduce(
   (n,c)=>n+BigInt(c.principalPaisa),0n
  );

  const recurring=
   BigInt(structure.basicPaisa)+
   structure.components.reduce(
    (n:bigint,c:Row)=>
     n+BigInt(c.amountPaisa),0n
   );

  return {
   employee,
   closure:{
    eventId:closure.id,
    recordedAt:closure.createdAt,
    recordedLocalDate:closureDate,
    status:closure.after.status,
    reason:closure.reason
   },
   structure:{
    id:structure.id,
    effectiveFrom:structure.effectiveFrom,
    basicPaisa:structure.basicPaisa,
    recurringPaisa:recurring,
    components:structure.components
   },
   payrollRecords,
   credits,
   approvedCreditPrincipalPaisa:
    approvedPrincipal,
   creditDisbursementVerified:false,
   outstandingCreditBalanceVerified:false,
   paidPayrollVerified:false,
   statutoryComplianceCertified:false
  };
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Get('evidence')
 @Header('Cache-Control','no-store')
 async getEvidence(
  @Query('employeeId') rawId:string
 ){

  const employeeId=identifier(rawId);

  return serial(
   await this.db.$transaction(
    tx=>this.evidence(tx,employeeId),
    {
     isolationLevel:'RepeatableRead',
     timeout:30000
    }
   )
  );
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Post('calculate')
 @Header('Cache-Control','no-store')
 async calculate(
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){

  const employeeId=identifier(body.employeeId);

  const reason=requiredText(body.reason);

  const reference=requiredText(
   body.supportingReference,3,200
  );

  const days=integer(
   body.unpaidSalaryDays,0,31
  );

  const divisor=integer(
   body.salaryDivisorDays,1,31
  );

  if(days>divisor)
   throw new BadRequestException(
    'Salary days exceed calculation divisor'
   );

  const leaveDays=integer(
   body.leaveEncashmentDays,0,366
  );

  const leaveRate=paisa(
   body.leaveDailyRate
  );

  const gratuity=paisa(body.gratuity);
  const noticePay=paisa(body.noticePay);
  const bonus=paisa(body.bonus);
  const otherEarnings=paisa(body.otherEarnings);

  const tax=paisa(body.taxDeduction);
  const creditRecovery=paisa(body.creditRecovery);
  const noticeRecovery=paisa(body.noticeRecovery);
  const otherDeductions=paisa(body.otherDeductions);

  if(body.salaryBasis!=='BASIC'&&
     body.salaryBasis!=='RECURRING')
   throw new BadRequestException(
    'Invalid salary calculation basis'
   );

  return serial(
   await this.db.$transaction(async tx=>{

    const evidence=await this.evidence(
     tx,employeeId
    );

    if(body.closureEventId!==
       evidence.closure.eventId||
       body.structureId!==
       evidence.structure.id)
     throw new ConflictException(
      'Settlement evidence changed. Reload before calculating.'
     );

    if(creditRecovery>
       evidence.approvedCreditPrincipalPaisa)
     throw new ConflictException(
      'Proposed credit recovery exceeds approved principal'
     );

    const salaryBase=
     body.salaryBasis==='BASIC'?
      BigInt(evidence.structure.basicPaisa):
      BigInt(evidence.structure.recurringPaisa);

    const salary=divide(
     salaryBase*BigInt(days),
     BigInt(divisor)
    );

    const leave=BigInt(leaveDays)*leaveRate;

    const lines=[
     {
      kind:'EARNING',
      code:'OUTSTANDING_SALARY',
      description:'Proposed unpaid salary',
      amountPaisa:salary
     },
     {
      kind:'EARNING',
      code:'LEAVE_ENCASHMENT',
      description:'Proposed leave encashment',
      amountPaisa:leave
     },
     {
      kind:'EARNING',
      code:'GRATUITY',
      description:'Proposed gratuity',
      amountPaisa:gratuity
     },
     {
      kind:'EARNING',
      code:'NOTICE_PAY',
      description:'Proposed notice compensation',
      amountPaisa:noticePay
     },
     {
      kind:'EARNING',
      code:'BONUS',
      description:'Proposed outstanding bonus',
      amountPaisa:bonus
     },
     {
      kind:'EARNING',
      code:'OTHER_EARNINGS',
      description:'Other proposed earnings',
      amountPaisa:otherEarnings
     },
     {
      kind:'DEDUCTION',
      code:'INCOME_TAX',
      description:'Proposed tax deduction',
      amountPaisa:tax
     },
     {
      kind:'DEDUCTION',
      code:'CREDIT_RECOVERY',
      description:'Proposed credit recovery',
      amountPaisa:creditRecovery
     },
     {
      kind:'DEDUCTION',
      code:'NOTICE_RECOVERY',
      description:'Proposed notice recovery',
      amountPaisa:noticeRecovery
     },
     {
      kind:'DEDUCTION',
      code:'OTHER_DEDUCTIONS',
      description:'Other proposed deductions',
      amountPaisa:otherDeductions
     }
    ];

    const gross=lines
     .filter(l=>l.kind==='EARNING')
     .reduce((n,l)=>n+l.amountPaisa,0n);

    const deductions=lines
     .filter(l=>l.kind==='DEDUCTION')
     .reduce((n,l)=>n+l.amountPaisa,0n);

    const net=gross-deductions;

    return {
     employee:evidence.employee,
     closure:evidence.closure,
     structure:evidence.structure,
     calculatedById:actor.id,
     calculatedAt:new Date(),
     currency:'PKR',
     reason,
     supportingReference:reference,
     salaryBasis:body.salaryBasis,
     salaryBasePaisa:salaryBase,
     unpaidSalaryDays:days,
     salaryDivisorDays:divisor,
     leaveEncashmentDays:leaveDays,
     leaveDailyRatePaisa:leaveRate,
     lines,
     grossPaisa:gross,
     deductionPaisa:deductions,
     netPaisa:net,
     proposedEmployeePayablePaisa:
      net>0n?net:0n,
     proposedEmployeeReceivablePaisa:
      net<0n?-net:0n,
     approvedCreditPrincipalPaisa:
      evidence.approvedCreditPrincipalPaisa,
     warnings:[
      'Unpaid salary days are manually supplied and unverified.',
      'Leave entitlement and gratuity eligibility are unverified.',
      'Closure date is the recorded event date, not a certified last working day.',
      'Draft payroll history does not establish amounts paid.',
      'Approved credit principal does not establish disbursed or outstanding credit.',
      'Statutory deductions and recoveries require independent review.'
     ],
     status:'UNVERIFIED_PREVIEW',
     persisted:false,
     independentApproval:false,
     paymentAuthorized:false,
     creditRecoveryAuthorized:false,
     accountingPostingAuthorized:false,
     statutoryComplianceCertified:false
    };

   },{
    isolationLevel:'RepeatableRead',
    timeout:30000
   })
  );
 }
}