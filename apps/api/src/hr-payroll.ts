import { calculateFundedCreditRecoveries } from './hr-payroll-credit-execution';
import {calculateEmployerContributions} from './hr-payroll-statutory';
import {loadCommissionInputs,calculateEmployeeCommission} from './hr-payroll-commission';
import {loadPayrollPolicies,calculatePolicyDeductions} from './hr-payroll-rules';
import {
 Controller,Get,Post,Body,Query,UseGuards,
 BadRequestException,ForbiddenException,ConflictException,
 Header
} from '@nestjs/common';

import {
 CurrentUser,JwtAuthGuard,RolesGuard,Roles,Principal
} from './auth';

import {Db} from './db';

type Row=Record<string,any>;

function id(v:unknown):string{
 if(typeof v!=='string'||
 !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
  throw new BadRequestException('Invalid identifier');
 return v;
}

function text(v:unknown,min=1,max=1000):string{
 if(typeof v!=='string'||
 v.trim().length<min||v.trim().length>max)
  throw new BadRequestException('Invalid text value');
 return v.trim();
}

function code(v:unknown):string{
 const c=text(v,2,40).toUpperCase();
 if(!/^[A-Z][A-Z0-9_]{1,39}$/.test(c))
  throw new BadRequestException('Invalid compensation code');
 return c;
}

function date(v:unknown):Date{
 const s=text(v,10,10);
 const d=new Date(s+'T00:00:00.000Z');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||
 !Number.isFinite(d.getTime())||
 d.toISOString().slice(0,10)!==s)
  throw new BadRequestException('Invalid date');
 return d;
}

function today(){
 return new Date(Date.now()+5*3600000)
  .toISOString().slice(0,10);
}

function money(v:unknown,positive=false):bigint{
 if(typeof v!=='string'||
 !/^\d{1,9}(\.\d{1,2})?$/.test(v))
  throw new BadRequestException(
   'Enter a PKR amount with up to two decimal places'
  );

 const [whole,fraction='']=v.split('.');
 const n=BigInt(whole)*100n+
  BigInt(fraction.padEnd(2,'0'));

 if(positive&&n<=0n)
  throw new BadRequestException('Amount must be positive');

 return n;
}

function roundDivide(n:bigint,d:bigint):bigint{
 if(n<0n||d<=0n)
  throw new BadRequestException('Invalid payroll arithmetic');
 return (n+d/2n)/d;
}

function serial<T>(value:T):any{
 return JSON.parse(JSON.stringify(value,(_key,v)=>
  typeof v==='bigint'?v.toString():v
 ));
}

@Controller('hr/payroll')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN')
export class HrPayrollController{

 constructor(private db:Db){}

 private async execute<T>(
  fn:(tx:any)=>Promise<T>
 ):Promise<T>{
  try{
   return await this.db.$transaction(
    async tx=>{
     const changed=await tx.$executeRaw`
      UPDATE "HrPayrollWriteGuard"
      SET version=version+1 WHERE id=1
     `;

     if(changed!==1)
      throw new ConflictException(
       'Payroll serialization guard unavailable'
      );

     return fn(tx);
    },
    {
     isolationLevel:'Serializable',
     timeout:120000,
     maxWait:10000
    }
   );
  }catch(e:any){
   if(['P2002','P2004','P2010','P2034'].includes(e?.code))
    throw new ConflictException(
     'Payroll record conflicts with existing data or integrity rules'
    );
   throw e;
  }
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Get('session')
 @Header('Cache-Control','no-store')
 payrollSession(@CurrentUser() actor:Principal){

  const canReview=
   actor.roles.includes('SUPER_ADMIN')||
   actor.roles.includes('PAYROLL_MANAGER');

  return {
   authenticated:true,
   userId:actor.id,
   roles:actor.roles,
   canPrepare:true,
   canReview,
   canProvision:actor.roles.includes('SUPER_ADMIN'),
   organizationWidePayroll:true,
   paymentAuthorized:false,
   accountingPostingAuthorized:false
  };
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Get('workspace')
 @Header('Cache-Control','no-store')
 async workspace(){
  const [
   employees,structures,periods,requests,decisions,runs
  ]=await Promise.all([
   this.db.hrEmployee.findMany({
    select:{
     id:true,employeeNumber:true,fullName:true,
     locationId:true,status:true
    },
    orderBy:{employeeNumber:'asc'}
   }),
   this.db.hrSalaryStructure.findMany({
    include:{components:true},
    orderBy:{effectiveFrom:'desc'},
    take:1000
   }),
   this.db.hrPayrollPeriod.findMany({
    orderBy:[{year:'desc'},{month:'desc'}],
    take:120
   }),
   this.db.hrPayrollAdjustmentRequest.findMany({
    orderBy:{createdAt:'desc'},
    take:1000
   }),
   this.db.hrPayrollAdjustmentDecision.findMany({
    orderBy:{createdAt:'desc'},
    take:1000
   }),
   this.db.hrPayrollRun.findMany({
    orderBy:{createdAt:'desc'},
    take:200
   })
  ]);

  return serial({
   employees,structures,periods,requests,decisions,runs,
   paymentAuthorized:false,
   statutoryComplianceCertified:false
  });
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Post('salary-structures')
 async salary(
  @CurrentUser() a:Principal,
  @Body() b:Row
 ){
  const employeeId=id(b.employeeId);
  const effectiveFrom=date(b.effectiveFrom);
  const basicPaisa=money(b.basic,true);
  const overtimeRatePaisa=money(b.overtimeRate||'0');
  const reason=text(b.reason,5);

  if(effectiveFrom<date(today()))
   throw new BadRequestException(
    'Backdated salary revisions are not permitted'
   );

  if(effectiveFrom.getUTCDate()!==1)
   throw new BadRequestException(
    'Use the first day of a calendar month'
   );

  if(!Array.isArray(b.components)||b.components.length>30)
   throw new BadRequestException('Invalid salary components');

  const components=b.components.map((c:Row)=>({
   code:code(c.code),
   name:text(c.name,2,100),
   amountPaisa:money(c.amount,true)
  }));

  if(components.some((c:Row)=>
   ['BASIC','OVERTIME'].includes(c.code)
  )||new Set(components.map((c:Row)=>c.code)).size
      !==components.length)
   throw new BadRequestException(
    'Duplicate or reserved component code'
   );

  return this.execute(async tx=>{
   const employee=await tx.hrEmployee.findUnique({
    where:{id:employeeId}
   });

   if(!employee||
    !['ACTIVE','PROBATION'].includes(employee.status))
    throw new ConflictException('Employee is not eligible');

   const structure=await tx.hrSalaryStructure.create({
    data:{
     employeeId,effectiveFrom,basicPaisa,
     overtimeRatePaisa,reason,createdById:a.id,
     components:{create:components}
    }
   });

   await tx.hrSalaryStructureSeal.create({
    data:{structureId:structure.id}
   });

   return serial(structure);
  });
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Post('periods')
 async period(
  @CurrentUser() a:Principal,
  @Body() b:Row
 ){
  const year=Number(b.year);
  const month=Number(b.month);

  if(!Number.isInteger(year)||year<2000||year>2100||
     !Number.isInteger(month)||month<1||month>12)
   throw new BadRequestException('Invalid payroll month');

  return this.execute(async tx=>
   tx.hrPayrollPeriod.create({
    data:{
     year,month,
     startsOn:new Date(Date.UTC(year,month-1,1)),
     endsOn:new Date(Date.UTC(year,month,0)),
     createdById:a.id
    }
   })
  );
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Post('adjustment-requests')
 async request(
  @CurrentUser() a:Principal,
  @Body() b:Row
 ){
  const employeeId=id(b.employeeId);
  const periodId=id(b.periodId);
  const kind=text(b.kind);

  if(!['EARNING','DEDUCTION'].includes(kind))
   throw new BadRequestException('Invalid adjustment kind');

  const adjustmentCode=code(b.code);

  if(['BASIC','OVERTIME','ABSENCE','UNPAID_LEAVE']
     .includes(adjustmentCode))
   throw new BadRequestException('Reserved payroll code');

  return this.execute(async tx=>{
   const employee=await tx.hrEmployee.findUnique({
    where:{id:employeeId}
   });

   const period=await tx.hrPayrollPeriod.findUnique({
    where:{id:periodId}
   });

   if(!employee||!period)
    throw new BadRequestException('Employee or period missing');

   return serial(
    await tx.hrPayrollAdjustmentRequest.create({
     data:{
      employeeId,periodId,kind,
      code:adjustmentCode,
      description:text(b.description,5),
      amountPaisa:money(b.amount,true),
      sourceReference:text(b.sourceReference,1,200),
      requestedById:a.id
     }
    })
   );
  });
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER')
 @Post('adjustment-decisions')
 async decide(
  @CurrentUser() a:Principal,
  @Body() b:Row
 ){
  const requestId=id(b.requestId);
  const decision=text(b.decision);
  const reason=text(b.reason,5);

  if(!['APPROVED','REJECTED'].includes(decision))
   throw new BadRequestException('Invalid decision');

  return this.execute(async tx=>{
   const r=await tx.hrPayrollAdjustmentRequest.findUnique({
    where:{id:requestId}
   });

   if(!r)throw new BadRequestException('Request missing');

   if(r.requestedById===a.id)
    throw new ForbiddenException(
     'Independent reviewer required'
    );

   const result=await tx.hrPayrollAdjustmentDecision.create({
    data:{
     requestId,decision,reason,decidedById:a.id
    }
   });

   if(decision==='APPROVED'){
    await tx.hrPayrollAdjustment.create({
     data:{
      employeeId:r.employeeId,
      periodId:r.periodId,
      kind:r.kind,
      code:r.code,
      description:r.description,
      amountPaisa:r.amountPaisa,
      sourceReference:r.sourceReference,
      requestedById:r.requestedById,
      approvedById:a.id
     }
    });
   }

   return result;
  });
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Post('calculate')
 async calculate(
  @CurrentUser() a:Principal,
  @Body() b:Row
 ){
  const periodId=id(b.periodId);

  return this.execute(async tx=>{

   const period=await tx.hrPayrollPeriod.findUnique({
    where:{id:periodId}
   });

   if(!period)
    throw new BadRequestException('Payroll period missing');

   if(period.endsOn>=date(today()))
    throw new ConflictException(
     'Payroll month must be completed'
    );

   const from=period.startsOn as Date;
   const to=period.endsOn as Date;
   const days=to.getUTCDate();

   // Serialize against the existing workforce write guard.
   await tx.$executeRaw`
    UPDATE "HrWorkforceWriteGuard"
    SET version=version+1
    WHERE id=1
   `;

   const history=await tx.$queryRaw`
    SELECT r13b_history_available(${from}::date)
     AS available
   ` as Row[];

   if(history[0]?.available!==true)
    throw new ConflictException(
     'Payroll period precedes verified assignment history'
    );

   // Determine eligible employees from daily historical
   // assignment records, not only current employee status.
   const assignments=await tx.$queryRaw`
    WITH dates AS (
     SELECT generate_series(
      ${from}::date,${to}::date,'1 day'
     )::date AS day
    )
    SELECT
     e.id AS "employeeId",
     e."employeeNumber",
     e."fullName",
     d.day AS "workDate",
     h."locationId"
    FROM dates d
    CROSS JOIN "HrEmployee" e
    JOIN LATERAL (
     SELECT
      a."locationId",
      a."employmentStatus",
      a."joiningDate"
     FROM "HrWorkforceAssignmentEvent" a
     WHERE a."employeeId"=e.id
      AND a."effectiveAt"<
       d.day::timestamp+INTERVAL '19 hours'
     ORDER BY
      a."effectiveAt" DESC,
      a."createdAt" DESC,
      a.id DESC
     LIMIT 1
    ) h ON TRUE
    WHERE h."employmentStatus" IN ('ACTIVE','PROBATION')
     AND h."joiningDate"<=d.day
    ORDER BY e.id,d.day
    LIMIT 30001
   ` as Row[];

   if(assignments.length>30000)
    throw new ConflictException(
     'Payroll period exceeds calculation capacity'
    );

   if(!assignments.length)
    throw new ConflictException(
     'No eligible employees for this period'
    );

   const coverage=await tx.$queryRaw`
    WITH dates AS (
     SELECT generate_series(
      ${from}::date,${to}::date,'1 day'
     )::date AS day
    )
    SELECT
     c.*,
     d.day AS "workDate",
     l.id AS "locationId",
     a.outcome,
     a."paidLeave",
     a."payrollReady",
     a."approvedOvertimeMinutes",
     EXISTS (
      SELECT 1 FROM "HrWorkPeriodLock" k
      WHERE k."locationId"=l.id
       AND k."workDate"=d.day
     ) AS locked,
     (
      SELECT t.paid
      FROM "HrLeaveApplication" la
      JOIN "HrLeaveDecision" ld
       ON ld."applicationId"=la.id
      JOIN "HrLeaveType" t
       ON t.id=la."leaveTypeId"
      WHERE la."employeeId"=c."employeeId"
       AND la."locationId"=l.id
       AND ld.decision='APPROVED'
       AND NOT r13b_leave_is_cancelled(la.id)
       AND d.day BETWEEN la."startDate" AND la."endDate"
      LIMIT 1
     ) AS "calendarPaidLeave"
    FROM dates d
    CROSS JOIN "Location" l
    CROSS JOIN LATERAL
     r13b_employee_day_coverage(l.id,d.day) c
    LEFT JOIN "HrEffectiveAttendance" a
     ON a."rosterId"=c."rosterId"
    LIMIT 30001
   ` as Row[];

   if(coverage.length>30000)
    throw new ConflictException('Coverage capacity exceeded');

   const key=(r:Row)=>
    r.employeeId+':'+
    new Date(r.workDate).toISOString().slice(0,10);

   const coverageMap=new Map<string,Row[]>();

   for(const row of coverage){
    const k=key(row);
    const existing=coverageMap.get(k)||[];
    existing.push(row);
    coverageMap.set(k,existing);
   }

   const groups=new Map<string,Row[]>();

   for(const assignment of assignments){
    const existing=groups.get(assignment.employeeId)||[];
    existing.push(assignment);
    groups.set(assignment.employeeId,existing);
   }

   // Pending adjustments must be resolved before calculation.
   const pending=await tx.$queryRaw`
    SELECT COUNT(*)::integer AS count
    FROM "HrPayrollAdjustmentRequest" r
    LEFT JOIN "HrPayrollAdjustmentDecision" d
     ON d."requestId"=r.id
    WHERE r."periodId"=${periodId}::uuid
     AND d.id IS NULL
   ` as Row[];

   if(pending[0].count)
    throw new ConflictException(
     'Resolve pending payroll adjustments first'
    );

   const adjustments=await tx.hrPayrollAdjustment.findMany({
    where:{periodId}
   });

   const statutoryPolicies=await loadPayrollPolicies(
    tx,period.startsOn,period.endsOn
   );

   const commissionInputs=await loadCommissionInputs(
    tx,period
   );

   if(adjustments.some((r:Row)=>!groups.has(r.employeeId)))
    throw new ConflictException(
     'Adjustments exist for employees outside eligible payroll'
    );

   const latest=await tx.hrPayrollRun.findFirst({
    where:{periodId},
    orderBy:{version:'desc'}
   });

   const run=await tx.hrPayrollRun.create({
    data:{
     periodId,
     version:(latest?.version||0)+1,
     calculatedById:a.id,
     calculationPolicy:{
      version:'R13C_DRAFT_V1',
      currency:'PKR',
      proration:'CALENDAR_DAYS',
      overtime:'EXPLICIT_HOURLY_RATE',
      absenceDeduction:'PRORATED_RECURRING_EARNINGS',
      statutoryComplianceCertified:false,
      paymentAuthorized:false
     }
    }
   });

   for(const assignment of commissionInputs.assignments){
    if(!groups.has(assignment.employeeId))
     throw new ConflictException(
      'Attributed sale belongs to an employee outside payroll coverage'
     );
   }


   for(const [employeeId,assignedDays] of groups){

    const locations=new Set(
     assignedDays.map(r=>r.locationId)
    );

    if(locations.size!==1)
     throw new ConflictException(
      'Mid-period workplace transfer requires reconciliation: '+
      assignedDays[0].employeeNumber
     );

    const structure=await tx.hrSalaryStructure.findFirst({
     where:{
      employeeId,
      effectiveFrom:{lte:from}
     },
     include:{components:true},
     orderBy:{effectiveFrom:'desc'}
    });

    if(!structure)
     throw new ConflictException(
      'Salary structure missing: '+
      assignedDays[0].employeeNumber
     );

    const sealed=await tx.hrSalaryStructureSeal.findUnique({
     where:{structureId:structure.id}
    });

    if(!sealed)
     throw new ConflictException('Salary structure not sealed');

    const midPeriodRevision=await tx.hrSalaryStructure.count({
     where:{
      employeeId,
      effectiveFrom:{gt:from,lte:to}
     }
    });

    if(midPeriodRevision)
     throw new ConflictException(
      'Mid-period salary revision requires reconciliation'
     );

    let absent=0;
    let unpaidLeave=0;
    let overtime=0;
    let present=0;
    let paidLeave=0;
    let rest=0;
    let holiday=0;

    const evidence:Row[]=[];

    for(const assignment of assignedDays){

     const matches=coverageMap.get(key(assignment))||[];

     if(matches.length!==1)
      throw new ConflictException(
       'Missing or ambiguous employee coverage: '+
       assignedDays[0].employeeNumber
      );

     const c=matches[0];

     if(c.locationId!==assignment.locationId||!c.locked)
      throw new ConflictException(
       'Employee coverage is not locked: '+
       assignedDays[0].employeeNumber
      );

     if(c.coverage==='ROSTERED'){

      if(!c.payrollReady)
       throw new ConflictException(
        'Unresolved attendance: '+
        assignedDays[0].employeeNumber
       );

      if(['PRESENT','CORRECTED'].includes(c.outcome)){
       present++;
       overtime+=Number(c.approvedOvertimeMinutes||0);
      }else if(c.outcome==='ABSENT'){
       absent++;
      }else if(c.outcome==='LEAVE'){
       if(c.paidLeave===true)paidLeave++;
       else if(c.paidLeave===false)unpaidLeave++;
       else throw new ConflictException(
        'Leave payment classification missing'
       );
      }else{
       throw new ConflictException(
        'Attendance cancellation requires payroll reconciliation'
       );
      }

     }else if(c.coverage==='APPROVED_LEAVE'){

      if(c.calendarPaidLeave===true)paidLeave++;
      else if(c.calendarPaidLeave===false)unpaidLeave++;
      else throw new ConflictException(
       'Calendar leave classification missing'
      );

     }else if(c.coverage==='HOLIDAY'){
      holiday++;
     }else if(c.coverage==='WEEKLY_REST'){
      rest++;
     }else{
      throw new ConflictException(
       'Incomplete employee coverage: '+
       assignedDays[0].employeeNumber
      );
     }

     evidence.push(serial(c));
    }

    if(!Number.isSafeInteger(overtime)||overtime<0)
     throw new ConflictException('Invalid approved overtime');

    const lines:Row[]=[];

    function line(
     kind:string,
     codeValue:string,
     description:string,
     amountPaisa:bigint,
     sourceReference:string
    ){
     lines.push({
      kind,code:codeValue,description,
      amountPaisa,sourceReference
     });
    }

    const eligible=BigInt(assignedDays.length);
    const divisor=BigInt(days);

    const basic=roundDivide(
     structure.basicPaisa*eligible,divisor
    );

    line(
     'EARNING','BASIC','Prorated basic salary',
     basic,'SALARY:BASIC'
    );

    let recurring=basic;

    for(const component of structure.components){

     const amount=roundDivide(
      component.amountPaisa*eligible,divisor
     );

     recurring+=amount;

     line(
      'EARNING',component.code,component.name,
      amount,'COMPONENT:'+component.id
     );
    }

    if(overtime>0){

     if(structure.overtimeRatePaisa<=0n)
      throw new ConflictException(
       'Approved overtime has no configured rate'
      );

     line(
      'EARNING','OVERTIME','Approved overtime',
      roundDivide(
       BigInt(overtime)*structure.overtimeRatePaisa,
       60n
      ),
      'ATTENDANCE:OVERTIME'
     );
    }

    const absentDeduction=roundDivide(
     recurring*BigInt(absent),eligible
    );

    const totalUnpaidDeduction=roundDivide(
     recurring*BigInt(absent+unpaidLeave),eligible
    );

    if(absent>0)
     line(
      'DEDUCTION','ABSENCE','Unpaid absence',
      absentDeduction,'ATTENDANCE:ABSENCE'
     );

    if(unpaidLeave>0)
     line(
      'DEDUCTION','UNPAID_LEAVE','Unpaid leave',
      totalUnpaidDeduction-absentDeduction,
      'ATTENDANCE:UNPAID_LEAVE'
     );

    for(const adjustment of adjustments.filter(
     (r:Row)=>r.employeeId===employeeId
    )){
     line(
      adjustment.kind,
      adjustment.code,
      adjustment.description,
      adjustment.amountPaisa,
      'ADJUSTMENT:'+adjustment.id
     );
    }

    const commissionEvidence=
     calculateEmployeeCommission(
      commissionInputs,employeeId,period
     );

    if(commissionEvidence){

     if(lines.some(l=>l.code==='COMMISSION'))
      throw new ConflictException(
       'Manual and automated commission overlap'
      );

     if(commissionEvidence.amountPaisa>0n)
      line(
       'EARNING',
       'COMMISSION',
       'Approved net sales commission',
       commissionEvidence.amountPaisa,
       'COMMISSION:'+commissionEvidence.policyId
      );
    }

    const gross=lines
     .filter(l=>l.kind==='EARNING')
     .reduce((n,l)=>n+l.amountPaisa,0n);

    const policyEvidence=calculatePolicyDeductions(
     statutoryPolicies,employeeId,basic,gross
    );

    const employerContributionEvidence=
     calculateEmployerContributions(
      statutoryPolicies,employeeId,basic,gross
     );

    for(const p of policyEvidence){

     if(lines.some(l=>l.code===p.code))
      throw new ConflictException(
       'Manual and policy compensation overlap: '+p.code
      );

     line(
      p.kind,p.code,p.description,
      p.amountPaisa,p.sourceReference
     );
    }

    // R13-D.3B: recover only actually funded credit.

    const reservedCreditCodes=new Set([
     'LOAN_RECOVERY',
     'SALARY_ADVANCE_RECOVERY',
     'CREDIT_RECOVERY'
    ]);

    if(lines.some(l=>
     reservedCreditCodes.has(
      String(l.code).trim().toUpperCase()
     )||
     String(l.sourceReference).startsWith(
      'CREDIT_INSTALLMENT:'
     )
    ))
     throw new ConflictException(
      'Manual credit recovery overlaps the authoritative recovery engine'
     );

    const preCreditDeductions=lines
     .filter(l=>l.kind==='DEDUCTION')
     .reduce((n,l)=>n+l.amountPaisa,0n);

    const fundedCreditEvidence=
     await calculateFundedCreditRecoveries(
      tx,
      employeeId,
      period.id,
      gross-preCreditDeductions
     );

    for(const recovery of fundedCreditEvidence){

     line(
      'DEDUCTION',
      recovery.code,
      recovery.description,
      recovery.amountPaisa,
      recovery.sourceReference
     );
    }

    const deduction=lines
     .filter(l=>l.kind==='DEDUCTION')
     .reduce((n,l)=>n+l.amountPaisa,0n);

    if(deduction>gross)
     throw new ConflictException(
      'Deductions exceed gross earnings: '+
      assignedDays[0].employeeNumber
     );

    await tx.hrPayrollEmployee.create({
     data:{
      runId:run.id,
      employeeId,
      structureId:structure.id,
      locationId:assignedDays[0].locationId,
      employeeNumber:assignedDays[0].employeeNumber,
      employeeName:assignedDays[0].fullName,
      basicPaisa:basic,
      grossPaisa:gross,
      deductionPaisa:deduction,
      netPaisa:gross-deduction,
      attendanceSnapshot:{
       eligibleDays:assignedDays.length,
       calendarDays:days,
       present,absent,paidLeave,unpaidLeave,
       rest,holiday,overtime,evidence
      },
      calculationSnapshot:serial({
       structure,
       statutoryRulesApplied:policyEvidence.length>0,
       statutoryComplianceCertified:false,
       statutoryPolicyEvidence:policyEvidence,
       commissionEvidence,
       employerContributionEvidence,
       fundedCreditEvidence,
       creditRecoveryFinanciallyExecuted:false,
       paymentAuthorized:false
      }),
      lines:{create:lines}
     }
    });
   }

   await tx.hrPayrollRunSeal.create({
    data:{runId:run.id}
   });

   return {
    runId:run.id,
    version:run.version,
    employees:groups.size,
    status:'DRAFT',
    paymentAuthorized:false
   };
  });
 }

 @Roles('SUPER_ADMIN','PAYROLL_MANAGER','PAYROLL_OFFICER')
 @Get('register')
 @Header('Cache-Control','no-store')
 async register(@Query('runId') value:string){

  const runId=id(value);

  const run=await this.db.hrPayrollRun.findUnique({
   where:{id:runId},
   include:{
    period:true,
    employees:{
     include:{lines:true},
     orderBy:{employeeNumber:'asc'}
    }
   }
  });

  if(!run)
   throw new BadRequestException('Payroll run missing');

  const seal=await this.db.hrPayrollRunSeal.findUnique({
   where:{runId}
  });

  if(!seal)
   throw new ConflictException('Payroll run not sealed');

  const totals={
   grossPaisa:run.employees.reduce(
    (n,r)=>n+r.grossPaisa,0n
   ),
   deductionPaisa:run.employees.reduce(
    (n,r)=>n+r.deductionPaisa,0n
   ),
   netPaisa:run.employees.reduce(
    (n,r)=>n+r.netPaisa,0n
   )
  };

  return serial({
   run,totals,
   paymentAuthorized:false,
   statutoryComplianceCertified:false
  });
 }
}
