import {
 Controller,Get,Query,UseGuards,
 BadRequestException,ForbiddenException
} from '@nestjs/common';

import {
 CurrentUser,JwtAuthGuard,RolesGuard,Roles,Principal
} from './auth';

import {Db} from './db';

function date(v:unknown):Date{
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))
  throw new BadRequestException('Expected YYYY-MM-DD');

 const d=new Date(v+'T00:00:00.000Z');

 if(!Number.isFinite(d.getTime())||
    d.toISOString().slice(0,10)!==v)
  throw new BadRequestException('Invalid date');

 return d;
}

@Controller('hr/workforce/reporting')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','HR_MANAGER','HR_OFFICER','BRANCH_MANAGER','WAREHOUSE_MANAGER')
export class HrWorkforceReportingController{

 constructor(private db:Db){}

 @Get('attendance')
 async attendance(
  @CurrentUser() a:Principal,
  @Query('from') fromValue:string,
  @Query('to') toValue:string,
  @Query('locationId') locationId?:string
 ){
  const from=date(fromValue);
  const to=date(toValue);

  if(to<from||
     to.getTime()-from.getTime()>30*86400000)
   throw new BadRequestException(
    'Select a reporting period of up to 31 days'
   );

  const admin=a.roles.includes('SUPER_ADMIN');

  if(locationId&&
     !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId))
   throw new BadRequestException('Invalid workplace');

  if(locationId&&!admin&&!a.locations.includes(locationId))
   throw new ForbiddenException('Workplace access denied');

  const locations=await this.db.location.findMany({
   where:{
    ...(admin?{}:{id:{in:a.locations}}),
    ...(locationId?{id:locationId}:{})
   },
   select:{id:true,name:true,code:true},
   orderBy:{code:'asc'}
  });

  const allowed=locations.filter(
   l=>admin||a.locations.includes(l.id)
  );

  const rows=await this.db.$queryRaw<any[]>`
   SELECT
    a.*,
    e."employeeNumber",
    e."fullName",
    l."name" AS "locationName"
   FROM "HrEffectiveAttendance" a
   JOIN "HrEmployee" e ON e.id=a."employeeId"
   JOIN "Location" l ON l.id=a."locationId"
   WHERE a."workDate">=${from}::date
    AND a."workDate"<=${to}::date
    AND a."locationId"::text=ANY(${allowed.map(l=>l.id)}::text[])
   ORDER BY a."workDate",e."employeeNumber"
   LIMIT 10001
  `;

  if(rows.length>10000)
   throw new BadRequestException(
    'Report exceeds 10000 records; reduce date range'
   );

  const ready=rows.filter(r=>r.payrollReady);

  const summaries=new Map<string,any>();

  for(const row of rows){
   const key=row.employeeId+':'+row.locationId;

   if(!summaries.has(key)){
    summaries.set(key,{
     employeeId:row.employeeId,
     employeeNumber:row.employeeNumber,
     fullName:row.fullName,
     locationId:row.locationId,
     locationName:row.locationName,
     scheduledDays:0,
     readyDays:0,
     presentDays:0,
     absentDays:0,
     paidLeaveDays:0,
     unpaidLeaveDays:0,
     cancelledDays:0,
     unresolvedDays:0,
     workedMinutes:0,
     approvedOvertimeMinutes:0
    });
   }

   const s=summaries.get(key);

   s.scheduledDays++;

   if(!row.payrollReady){
    s.unresolvedDays++;
    continue;
   }

   s.readyDays++;

   if(['PRESENT','CORRECTED'].includes(row.outcome))
    s.presentDays++;

   if(row.outcome==='ABSENT')s.absentDays++;

   if(row.outcome==='CANCELLED')s.cancelledDays++;

   if(row.outcome==='LEAVE'){
    if(row.paidLeave===true)s.paidLeaveDays++;
    if(row.paidLeave===false)s.unpaidLeaveDays++;
   }

   s.workedMinutes+=row.workedMinutes;
   s.approvedOvertimeMinutes+=row.approvedOvertimeMinutes;
  }

  return {
   from:fromValue,
   to:toValue,
   timezone:'Asia/Karachi',
   locations:allowed,
   rows,
   summaries:Array.from(summaries.values()),
   totals:{
    scheduled:rows.length,
    payrollReady:ready.length,
    outstanding:rows.length-ready.length,
    workedMinutes:ready.reduce(
     (n,r)=>n+r.workedMinutes,0
    ),
    approvedOvertimeMinutes:ready.reduce(
     (n,r)=>n+r.approvedOvertimeMinutes,0
    )
   },
   coverageCertified:false,
   payrollExecutionAuthorized:false
  };
 }
}