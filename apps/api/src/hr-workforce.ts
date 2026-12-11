import {
 Controller, Get, Post, Body, Query, UseGuards,
 BadRequestException, ForbiddenException, ConflictException
} from '@nestjs/common';

import {
 CurrentUser, JwtAuthGuard, RolesGuard, Roles, Principal
} from './auth';

import {Db} from './db';

type Row=Record<string,any>;

function txt(v:unknown,min=1,max=200):string{
 if(typeof v!=='string'||v.trim().length<min||v.trim().length>max)
  throw new BadRequestException('Invalid text');
 return v.trim();
}

function uuid(v:unknown):string{
 const s=txt(v,36,36);
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s))
  throw new BadRequestException('Invalid identifier');
 return s;
}

function integer(v:unknown,min:number,max:number):number{
 if(typeof v!=='number'||!Number.isInteger(v)||v<min||v>max)
  throw new BadRequestException('Invalid numeric value');
 return v;
}

function day(v:unknown):Date{
 const s=txt(v,10,10);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(s))
  throw new BadRequestException('Expected YYYY-MM-DD');
 const d=new Date(s+'T00:00:00.000Z');
 if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==s)
  throw new BadRequestException('Invalid date');
 return d;
}

function localToday():string{
 return new Date(Date.now()+5*3600000).toISOString().slice(0,10);
}

function minutes(ms:number):number{
 return Math.max(0,Math.floor(ms/60000));
}

@Controller('hr/workforce')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','HR_MANAGER','HR_OFFICER','BRANCH_MANAGER','WAREHOUSE_MANAGER')
export class HrWorkforceController{

 constructor(private db:Db){}

 private admin(a:Principal){
  return a.roles.includes('SUPER_ADMIN');
 }

 private manager(a:Principal){
  if(!this.admin(a)&&!a.roles.includes('HR_MANAGER'))
   throw new ForbiddenException('HR management authorization required');
 }

 private scope(a:Principal,locationId:string){
  if(!this.admin(a)&&!a.locations.includes(locationId))
   throw new ForbiddenException('Workplace access denied');
 }

 private async location(tx:any,a:Principal,id:string){
  this.scope(a,id);
  const l=await tx.location.findUnique({where:{id}});
  if(!l?.active)throw new ConflictException('Workplace is inactive');
  return l;
 }

 private async roster(tx:any,a:Principal,id:string){
  const r=await tx.hrWorkRoster.findUnique({where:{id}});
  if(!r)throw new BadRequestException('Roster not found');
  this.scope(a,r.locationId);
  return r;
 }

 private async execute<T>(fn:(tx:any)=>Promise<T>):Promise<T>{
  try{
   return await this.db.$transaction(fn,{
    isolationLevel:'Serializable'
   });
  }catch(e:any){
   if(['P2002','P2034'].includes(e?.code))
    throw new ConflictException('Duplicate or concurrent workforce operation');
   throw e;
  }
 }

 @Get('workspace')
 async workspace(@CurrentUser() a:Principal,@Query('date') date?:string){

  const workDate=day(date||localToday());

  const scope=this.admin(a)?{}:{
   locationId:{in:a.locations}
  };

  const [locations,employees,shifts,rosters,holidays,locks]=
   await Promise.all([
    this.db.location.findMany({
     where:{active:true,...(this.admin(a)?{}:{id:{in:a.locations}})},
     select:{id:true,code:true,name:true},
     orderBy:{code:'asc'}
    }),
    this.db.hrEmployee.findMany({
     where:{...scope,status:{in:['ACTIVE','PROBATION']}},
     select:{id:true,fullName:true,employeeNumber:true,locationId:true},
     orderBy:{fullName:'asc'}
    }),
    this.db.hrWorkShift.findMany({
     where:scope,orderBy:{name:'asc'}
    }),
    this.db.hrWorkRoster.findMany({
     where:{...scope,workDate},
     orderBy:{scheduledStart:'asc'}
    }),
    this.db.hrWorkHoliday.findMany({
     where:{...scope,workDate}
    }),
    this.db.hrWorkPeriodLock.findMany({
     where:{...scope,workDate}
    })
   ]);

  const ids=rosters.map(r=>r.id);

  const [punches,reviews]=await Promise.all([
   this.db.hrAttendancePunch.findMany({
    where:{rosterId:{in:ids}}
   }),
   this.db.hrAttendanceReview.findMany({
    where:{rosterId:{in:ids}}
   })
  ]);

  return {
   date:workDate.toISOString().slice(0,10),
   timezone:'Asia/Karachi',
   canManage:this.admin(a)||a.roles.includes('HR_MANAGER'),
   locations,employees,shifts,rosters,punches,reviews,holidays,locks
  };
 }

 @Post('shifts')
 async createShift(@CurrentUser() a:Principal,@Body() b:Row){
  this.manager(a);

  return this.execute(async tx=>{
   const locationId=uuid(b.locationId);
   await this.location(tx,a,locationId);
   const durationMinutes=integer(b.durationMinutes,1,1440);

   return tx.hrWorkShift.create({data:{
    locationId,
    name:txt(b.name),
    startMinute:integer(b.startMinute,0,1439),
    durationMinutes,
    breakMinutes:integer(b.breakMinutes,0,durationMinutes-1),
    graceMinutes:integer(b.graceMinutes,0,120),
    createdById:a.id
   }});
  });
 }


 @Get('effective-attendance')
 async effectiveAttendance(
  @CurrentUser() a:Principal,
  @Query('date') value?:string
 ){
  const workDate=day(value||localToday());

  const locations=await this.db.location.findMany({
   where:{
    ...(this.admin(a)?{}:{id:{in:a.locations}})
   },
   select:{id:true}
  });

  const allowed=locations.map(l=>l.id);

  if(!allowed.length)return {rows:[]};

  const rows=await this.db.$queryRaw<any[]>`
   SELECT *
   FROM "HrEffectiveAttendance"
   WHERE "workDate"=${workDate}::date
    AND "locationId"::text=ANY(${allowed}::text[])
   ORDER BY "scheduledStart"
  `;

  return {rows,payrollExecutionAuthorized:false};
 }

 @Post('rosters')
 async createRoster(@CurrentUser() a:Principal,@Body() b:Row){

  if(a.roles.includes('HR_OFFICER')&&!this.admin(a))
   throw new ForbiddenException('Scheduling authorization required');

  return this.execute(async tx=>{
   const employee=await tx.hrEmployee.findUnique({
    where:{id:uuid(b.employeeId)}
   });

   if(!employee||!['ACTIVE','PROBATION'].includes(employee.status))
    throw new ConflictException('Employee is not eligible for scheduling');

   await this.location(tx,a,employee.locationId);

   const shift=await tx.hrWorkShift.findUnique({
    where:{id:uuid(b.shiftId)}
   });

   if(!shift||shift.locationId!==employee.locationId)
    throw new ConflictException('Shift workplace mismatch');

   const workDate=day(b.workDate);

   if(workDate<employee.joiningDate)
    throw new ConflictException('Roster precedes joining date');

   const scheduledStart=new Date(
    workDate.getTime()-5*3600000+shift.startMinute*60000
   );

   const scheduledEnd=new Date(
    scheduledStart.getTime()+shift.durationMinutes*60000
   );

   if(scheduledStart.getTime()<Date.now())
    throw new ConflictException('Historical roster creation is disabled');

   const overlap=await tx.hrWorkRoster.findFirst({
    where:{
     employeeId:employee.id,
     scheduledStart:{lt:scheduledEnd},
     scheduledEnd:{gt:scheduledStart}
    }
   });

   if(overlap)throw new ConflictException('Overlapping roster');

   const holiday=await tx.hrWorkHoliday.findFirst({
    where:{locationId:employee.locationId,workDate}
   });

   if(holiday)throw new ConflictException('Workplace holiday');

   return tx.hrWorkRoster.create({data:{
    employeeId:employee.id,
    locationId:employee.locationId,
    shiftId:shift.id,
    workDate,scheduledStart,scheduledEnd,
    breakMinutes:shift.breakMinutes,
    graceMinutes:shift.graceMinutes,
    createdById:a.id
   }});
  });
 }

 @Post('punches')
 async punch(@CurrentUser() a:Principal,@Body() b:Row){

  return this.execute(async tx=>{
   const r=await this.roster(tx,a,uuid(b.rosterId));
   const kind=txt(b.kind);

   if(!['IN','OUT'].includes(kind))
    throw new BadRequestException('Invalid punch type');

   const employee=await tx.hrEmployee.findUnique({
    where:{id:r.employeeId}
   });

   if(!employee||employee.locationId!==r.locationId||
      !['ACTIVE','PROBATION'].includes(employee.status))
    throw new ConflictException('Employee assignment is no longer eligible');

   if(await tx.hrAttendanceReview.findUnique({
    where:{rosterId:r.id}
   }))throw new ConflictException('Attendance already reviewed');

   const now=new Date();

   if(now.getTime()<r.scheduledStart.getTime()-4*3600000||
      now.getTime()>r.scheduledEnd.getTime()+12*3600000)
    throw new ConflictException('Outside attendance capture window');

   if(kind==='OUT'){
    const first=await tx.hrAttendancePunch.findFirst({
     where:{rosterId:r.id,kind:'IN'}
    });

    if(!first||first.occurredAt>=now)
     throw new ConflictException('Valid check-in required');
   }

   return tx.hrAttendancePunch.create({data:{
    rosterId:r.id,kind,occurredAt:now,recordedById:a.id
   }});
  });
 }

 @Post('reviews')
 async review(@CurrentUser() a:Principal,@Body() b:Row){

  this.manager(a);

  return this.execute(async tx=>{
   const r=await this.roster(tx,a,uuid(b.rosterId));

   const punches=await tx.hrAttendancePunch.findMany({
    where:{rosterId:r.id}
   });

   const first=punches.find((p:any)=>p.kind==='IN');
   const last=punches.find((p:any)=>p.kind==='OUT');

   if(!first||!last||last.occurredAt<=first.occurredAt)
    throw new ConflictException('Complete attendance required');

   if(punches.some((p:any)=>p.recordedById===a.id))
    throw new ForbiddenException('Independent attendance reviewer required');

   const checkIn:Date=first.occurredAt;
   const checkOut:Date=last.occurredAt;

   const workedMinutes=Math.max(
    0,minutes(checkOut.getTime()-checkIn.getTime())-r.breakMinutes
   );

   const scheduledMinutes=minutes(
    r.scheduledEnd.getTime()-r.scheduledStart.getTime()
   )-r.breakMinutes;

   const overtimeMinutes=Math.max(0,workedMinutes-scheduledMinutes);

   return tx.hrAttendanceReview.create({data:{
    rosterId:r.id,
    checkIn,checkOut,workedMinutes,
    lateMinutes:Math.max(0,
     minutes(checkIn.getTime()-r.scheduledStart.getTime())-r.graceMinutes
    ),
    earlyMinutes:minutes(r.scheduledEnd.getTime()-checkOut.getTime()),
    overtimeMinutes,
    approvedOvertimeMinutes:integer(
     b.approvedOvertimeMinutes,0,overtimeMinutes
    ),
    reason:txt(b.reason,5,1000),
    reviewedById:a.id
   }});
  });
 }

 @Post('holidays')
 async holiday(@CurrentUser() a:Principal,@Body() b:Row){

  this.manager(a);

  return this.execute(async tx=>{
   const locationId=uuid(b.locationId);
   await this.location(tx,a,locationId);
   const workDate=day(b.workDate);

   if(await tx.hrWorkRoster.count({where:{locationId,workDate}}))
    throw new ConflictException('Existing rosters require resolution');

   return tx.hrWorkHoliday.create({data:{
    locationId,workDate,name:txt(b.name),createdById:a.id
   }});
  });
 }

 @Post('locks')
 async lock(@CurrentUser() a:Principal,@Body() b:Row){

  this.manager(a);

  return this.execute(async tx=>{
   const locationId=uuid(b.locationId);
   await this.location(tx,a,locationId);
   const workDate=day(b.workDate);

   if(workDate>=day(localToday()))
    throw new ConflictException('Only completed days may be locked');

   const rosters=await tx.hrWorkRoster.findMany({
    where:{locationId,workDate}
   });

   if(rosters.some((r:any)=>r.scheduledEnd.getTime()>Date.now()))
    throw new ConflictException('Scheduled shift has not ended');

   const reviewed=await tx.hrAttendanceReview.count({
    where:{rosterId:{in:rosters.map((r:any)=>r.id)}}
   });

   const rosterIds=rosters.map((r:any)=>r.id);

   const reviews=await tx.hrAttendanceReview.findMany({
    where:{rosterId:{in:rosterIds}}
   });

   const resolutions=await tx.hrAttendanceResolution.findMany({
    where:{rosterId:{in:rosterIds}}
   });

   const decisions=await tx.hrAttendanceResolutionDecision.findMany({
    where:{resolutionId:{in:resolutions.map((r:any)=>r.id)}}
   });

   const decidedIds=new Set(decisions.map((d:any)=>d.resolutionId));

   if(resolutions.some((r:any)=>!decidedIds.has(r.id)))
    throw new ConflictException('Pending attendance resolutions exist');

   const approvedIds=new Set(
    decisions.filter((d:any)=>d.decision==='APPROVED')
     .map((d:any)=>d.resolutionId)
   );

   const resolvedIds=new Set([
    ...reviews.map((r:any)=>r.rosterId),
    ...resolutions.filter((r:any)=>approvedIds.has(r.id))
     .map((r:any)=>r.rosterId)
   ]);

   if(rosterIds.some((id:string)=>!resolvedIds.has(id)))
    throw new ConflictException('Unresolved attendance exists');

   return tx.hrWorkPeriodLock.create({data:{
    locationId,workDate,
    reason:txt(b.reason,5,1000),
    lockedById:a.id
   }});
  });
 }
}