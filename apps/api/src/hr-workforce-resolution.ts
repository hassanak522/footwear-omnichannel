import {
 Controller,Get,Post,Body,Query,UseGuards,
 BadRequestException,ForbiddenException,ConflictException
} from '@nestjs/common';

import {
 CurrentUser,JwtAuthGuard,RolesGuard,Roles,Principal
} from './auth';

import {Db} from './db';

type Row=Record<string,any>;

function text(v:unknown,min=1,max=200):string{
 if(typeof v!=='string'||v.trim().length<min||v.trim().length>max)
  throw new BadRequestException('Invalid text');
 return v.trim();
}

function id(v:unknown):string{
 const s=text(v,36,36);
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s))
  throw new BadRequestException('Invalid identifier');
 return s;
}

function number(v:unknown,min:number,max:number):number{
 if(typeof v!=='number'||!Number.isInteger(v)||v<min||v>max)
  throw new BadRequestException('Invalid numeric value');
 return v;
}

function date(v:unknown):Date{
 const s=text(v,10,10);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(s))
  throw new BadRequestException('Expected YYYY-MM-DD');
 const d=new Date(s+'T00:00:00.000Z');
 if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==s)
  throw new BadRequestException('Invalid date');
 return d;
}

function instant(v:unknown):Date{
 const s=text(v,20,35);
 if(!/T.*(Z|[+-]\d{2}:\d{2})$/.test(s))
  throw new BadRequestException('Timezone required');
 const d=new Date(s);
 if(!Number.isFinite(d.getTime()))
  throw new BadRequestException('Invalid timestamp');
 return d;
}

function today(){
 return new Date(Date.now()+5*3600000).toISOString().slice(0,10);
}

function decision(v:unknown){
 const s=text(v);
 if(!['APPROVED','REJECTED'].includes(s))
  throw new BadRequestException('Invalid decision');
 return s;
}

@Controller('hr/workforce/resolution')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','HR_MANAGER','HR_OFFICER','BRANCH_MANAGER','WAREHOUSE_MANAGER')
export class HrWorkforceResolutionController{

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

 private async employee(tx:any,a:Principal,value:unknown){
  const e=await tx.hrEmployee.findUnique({where:{id:id(value)}});
  if(!e||!['ACTIVE','PROBATION'].includes(e.status))
   throw new ConflictException('Employee is not eligible');
  this.scope(a,e.locationId);
  return e;
 }

 private async roster(tx:any,a:Principal,value:unknown){
  const r=await tx.hrWorkRoster.findUnique({where:{id:id(value)}});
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
   if(['P2002','P2034','P2004'].includes(e?.code))
    throw new ConflictException('Duplicate, restricted or concurrent workforce operation');
   throw e;
  }
 }

 @Get('workspace')
 async workspace(
  @CurrentUser() a:Principal,
  @Query('date') value?:string
 ){
  const workDate=date(value||today());
  const year=workDate.getUTCFullYear();

  const scope=this.admin(a)?{}:{locationId:{in:a.locations}};

  const [employees,types,rosters,applications]=await Promise.all([
   this.db.hrEmployee.findMany({
    where:{...scope,status:{in:['ACTIVE','PROBATION']}},
    select:{id:true,employeeNumber:true,fullName:true,locationId:true}
   }),
   this.db.hrLeaveType.findMany({orderBy:{name:'asc'}}),
   this.db.hrWorkRoster.findMany({where:{...scope,workDate}}),
   this.db.hrLeaveApplication.findMany({
    where:{
     ...scope,
     startDate:{gte:new Date(Date.UTC(year,0,1))},
     endDate:{lt:new Date(Date.UTC(year+1,0,1))}
    },
    orderBy:{createdAt:'desc'}
   })
  ]);

  const [entitlements,leaveDecisions,resolutions]=await Promise.all([
   this.db.hrLeaveEntitlement.findMany({
    where:{employeeId:{in:employees.map(e=>e.id)},year}
   }),
   this.db.hrLeaveDecision.findMany({
    where:{applicationId:{in:applications.map(a=>a.id)}}
   }),
   this.db.hrAttendanceResolution.findMany({
    where:{rosterId:{in:rosters.map(r=>r.id)}}
   })
  ]);

  const resolutionDecisions=
   await this.db.hrAttendanceResolutionDecision.findMany({
    where:{resolutionId:{in:resolutions.map(r=>r.id)}}
   });

  return {
   actorId:a.id,
   canManage:this.admin(a)||a.roles.includes('HR_MANAGER'),
   canConfigure:this.admin(a),
   year,employees,types,rosters,applications,
   entitlements,leaveDecisions,resolutions,resolutionDecisions
  };
 }

 @Post('leave-types')
 async createType(@CurrentUser() a:Principal,@Body() b:Row){
  if(!this.admin(a))throw new ForbiddenException('Administrator required');

  const code=text(b.code,2,32).toUpperCase();
  if(!/^[A-Z0-9_-]+$/.test(code)||typeof b.paid!=='boolean')
   throw new BadRequestException('Invalid leave policy');

  return this.execute(tx=>tx.hrLeaveType.create({data:{
   code,name:text(b.name),paid:b.paid,createdById:a.id
  }}));
 }

 @Post('entitlements')
 async entitlement(@CurrentUser() a:Principal,@Body() b:Row){
  this.manager(a);

  return this.execute(async tx=>{
   const e=await this.employee(tx,a,b.employeeId);
   const leaveTypeId=id(b.leaveTypeId);

   if(!await tx.hrLeaveType.findUnique({where:{id:leaveTypeId}}))
    throw new BadRequestException('Leave type not found');

   return tx.hrLeaveEntitlement.create({data:{
    employeeId:e.id,leaveTypeId,
    year:number(b.year,2000,2100),
    days:number(b.days,0,366),
    createdById:a.id
   }});
  });
 }

 @Post('applications')
 async application(@CurrentUser() a:Principal,@Body() b:Row){

  return this.execute(async tx=>{
   const e=await this.employee(tx,a,b.employeeId);
   const leaveTypeId=id(b.leaveTypeId);
   const startDate=date(b.startDate);
   const endDate=date(b.endDate);

   if(endDate<startDate||
      startDate.getUTCFullYear()!==endDate.getUTCFullYear()||
      startDate<e.joiningDate)
    throw new BadRequestException('Invalid leave date range');

   const days=Math.round(
    (endDate.getTime()-startDate.getTime())/86400000
   )+1;

   const entitlement=await tx.hrLeaveEntitlement.findFirst({
    where:{
     employeeId:e.id,leaveTypeId,
     year:startDate.getUTCFullYear()
    }
   });

   if(!entitlement)
    throw new ConflictException('Leave allocation unavailable');

   const approvedLeave=await tx.hrLeaveApplication.findMany({
    where:{
     employeeId:e.id,
     r13b_LeaveDecision_applicationId:{
      is:{decision:'APPROVED'}
     },
     cancellations:{
      none:{decision:{is:{decision:'APPROVED'}}}
     }
    },
    select:{
     id:true,
     leaveTypeId:true,
     startDate:true,
     endDate:true,
     days:true
    }
   });

   const consumed=approvedLeave
    .filter((item:any)=>
     item.leaveTypeId===leaveTypeId&&
     item.startDate.getUTCFullYear()===
      startDate.getUTCFullYear()
    )
    .reduce(
     (sum:number,item:any)=>sum+item.days,0
    );

   if(consumed+days>entitlement.days){
    throw new ConflictException(
     'Insufficient available leave after approved consumption'
    );
   }

   if(approvedLeave.some((item:any)=>
    item.startDate<=endDate&&
    item.endDate>=startDate
   )){
    throw new ConflictException(
     'Request overlaps existing approved leave'
    );
   }

   const pendingOverlap=await tx.hrLeaveApplication.count({
    where:{
     employeeId:e.id,
     startDate:{lte:endDate},
     endDate:{gte:startDate},
     r13b_LeaveDecision_applicationId:{is:null}
    }
   });

   if(pendingOverlap){
    throw new ConflictException(
     'Request overlaps an existing pending leave application'
    );
   }

   const lockedDays=await tx.hrWorkPeriodLock.count({
    where:{
     locationId:e.locationId,
     workDate:{gte:startDate,lte:endDate}
    }
   });

   if(lockedDays){
    throw new ConflictException(
     'Leave overlaps locked attendance'
    );
   }

   return tx.hrLeaveApplication.create({data:{
    employeeId:e.id,locationId:e.locationId,
    leaveTypeId,startDate,endDate,days,
    reason:text(b.reason,5,1000),requestedById:a.id
   }});
  });
 }


 @Get('cancelled-applications')
 async cancelledApplications(
  @CurrentUser() a:Principal
 ){
  const rows=await this.db.hrLeaveCancellation.findMany({
   where:{
    decision:{is:{decision:'APPROVED'}},
    ...(a.roles.includes('SUPER_ADMIN')?{}:{
     application:{locationId:{in:a.locations}}
    })
   },
   select:{applicationId:true}
  });

  return {
   applicationIds:rows.map(r=>r.applicationId)
  };
 }

 @Post('leave-decisions')
 async leaveDecision(@CurrentUser() a:Principal,@Body() b:Row){
  this.manager(a);

  return this.execute(async tx=>{
   const application=await tx.hrLeaveApplication.findUnique({
    where:{id:id(b.applicationId)}
   });

   if(!application)throw new BadRequestException('Application not found');
   this.scope(a,application.locationId);

   if(application.requestedById===a.id)
    throw new ForbiddenException('Independent reviewer required');

   const result=decision(b.decision);

   if(result==='APPROVED'){
    const e=await this.employee(tx,a,application.employeeId);

    if(e.locationId!==application.locationId)
     throw new ConflictException('Employee workplace changed');

    const entitlement=await tx.hrLeaveEntitlement.findFirst({
     where:{
      employeeId:e.id,leaveTypeId:application.leaveTypeId,
      year:application.startDate.getUTCFullYear()
     }
    });

    const previous=await tx.hrLeaveApplication.findMany({
     where:{employeeId:e.id}
    });

    const approved=await tx.hrLeaveDecision.findMany({
     where:{
      applicationId:{in:previous.map((p:any)=>p.id)},
      decision:'APPROVED'
     }
    });

    const approvedIds=new Set(approved.map((p:any)=>p.applicationId));

    const cancelled=await tx.hrLeaveCancellation.findMany({
     where:{
      applicationId:{in:previous.map((p:any)=>p.id)},
      decision:{is:{decision:'APPROVED'}}
     },
     select:{applicationId:true}
    });

    const cancelledIds=new Set(
     cancelled.map((p:any)=>p.applicationId)
    );

    const used=previous.filter((p:any)=>
     approvedIds.has(p.id)&&!cancelledIds.has(p.id)
    );

    if(used.some((p:any)=>
     p.startDate<=application.endDate&&
     p.endDate>=application.startDate
    ))throw new ConflictException('Overlapping approved leave');

    const consumed=used.filter((p:any)=>
     p.leaveTypeId===application.leaveTypeId&&
     p.startDate.getUTCFullYear()===application.startDate.getUTCFullYear()
    ).reduce((sum:number,p:any)=>sum+p.days,0);

    if(!entitlement||consumed+application.days>entitlement.days)
     throw new ConflictException('Insufficient available leave');

    const locks=await tx.hrWorkPeriodLock.count({
     where:{
      locationId:application.locationId,
      workDate:{gte:application.startDate,lte:application.endDate}
     }
    });

    if(locks)throw new ConflictException('Leave overlaps locked attendance');
   }

   return tx.hrLeaveDecision.create({data:{
    applicationId:application.id,
    decision:result,
    reason:text(b.reason,5,1000),decidedById:a.id
   }});
  });
 }

 @Post('attendance-requests')
 async attendanceRequest(@CurrentUser() a:Principal,@Body() b:Row){

  return this.execute(async tx=>{
   const r=await this.roster(tx,a,b.rosterId);
   const outcome=text(b.outcome);

   if(!['CORRECTED','ABSENT','LEAVE','CANCELLED'].includes(outcome))
    throw new BadRequestException('Invalid attendance outcome');

   if(outcome!=='CANCELLED'&&r.scheduledEnd.getTime()>Date.now())
    throw new ConflictException('Scheduled shift has not ended');

   const punches=await tx.hrAttendancePunch.findMany({
    where:{rosterId:r.id}
   });

   if(outcome!=='CORRECTED'&&punches.length)
    throw new ConflictException('Recorded punches require correction');

   let checkIn:Date|null=null;
   let checkOut:Date|null=null;
   let workedMinutes=0;
   let approvedOvertimeMinutes=0;
   let leaveApplicationId:string|null=null;

   if(outcome==='CORRECTED'){
    checkIn=instant(b.checkIn);
    checkOut=instant(b.checkOut);

    if(checkOut<=checkIn||
       checkIn.getTime()<r.scheduledStart.getTime()-4*3600000||
       checkOut.getTime()>r.scheduledEnd.getTime()+12*3600000||
       checkOut.getTime()>Date.now())
     throw new BadRequestException('Invalid corrected attendance window');

    workedMinutes=Math.max(0,Math.floor(
     (checkOut.getTime()-checkIn.getTime())/60000
    )-r.breakMinutes);

    const scheduled=Math.floor(
     (r.scheduledEnd.getTime()-r.scheduledStart.getTime())/60000
    )-r.breakMinutes;

    approvedOvertimeMinutes=number(
     b.approvedOvertimeMinutes,0,
     Math.max(0,workedMinutes-scheduled)
    );
   }

   if(outcome==='LEAVE'){
    leaveApplicationId=id(b.leaveApplicationId);

    const leave=await tx.hrLeaveApplication.findUnique({
     where:{id:leaveApplicationId}
    });

    const approval=await tx.hrLeaveDecision.findUnique({
     where:{applicationId:leaveApplicationId}
    });

    const cancelledLeave=await tx.hrLeaveCancellation.count({
     where:{
      applicationId:leaveApplicationId,
      decision:{is:{decision:'APPROVED'}}
     }
    });

    if(cancelledLeave)
     throw new ConflictException('Leave has been cancelled');

    if(!leave||approval?.decision!=='APPROVED'||
       leave.employeeId!==r.employeeId||
       leave.locationId!==r.locationId||
       leave.startDate>r.workDate||leave.endDate<r.workDate)
     throw new ConflictException('Valid approved leave required');
   }

   const previous=await tx.hrAttendanceResolution.findMany({
    where:{rosterId:r.id}
   });

   const previousDecisions=
    await tx.hrAttendanceResolutionDecision.findMany({
     where:{resolutionId:{in:previous.map((p:any)=>p.id)}}
    });

   if(previous.some((p:any)=>{
    const d=previousDecisions.find(
     (d:any)=>d.resolutionId===p.id
    );
    return !d||d.decision==='APPROVED';
   }))throw new ConflictException(
    'Pending or approved attendance resolution already exists'
   );

   return tx.hrAttendanceResolution.create({data:{
    rosterId:r.id,outcome,checkIn,checkOut,
    workedMinutes,approvedOvertimeMinutes,leaveApplicationId,
    reason:text(b.reason,5,1000),requestedById:a.id
   }});
  });
 }

 @Post('attendance-decisions')
 async attendanceDecision(@CurrentUser() a:Principal,@Body() b:Row){
  this.manager(a);

  return this.execute(async tx=>{
   const request=await tx.hrAttendanceResolution.findUnique({
    where:{id:id(b.resolutionId)}
   });

   if(!request)throw new BadRequestException('Resolution not found');

   await this.roster(tx,a,request.rosterId);

   if(request.requestedById===a.id)
    throw new ForbiddenException('Independent reviewer required');

   const punches=await tx.hrAttendancePunch.findMany({
    where:{rosterId:request.rosterId}
   });

   if(punches.some((p:any)=>p.recordedById===a.id))
    throw new ForbiddenException('Independent attendance reviewer required');

   return tx.hrAttendanceResolutionDecision.create({data:{
    resolutionId:request.id,
    decision:decision(b.decision),
    reason:text(b.reason,5,1000),
    decidedById:a.id
   }});
  });
 }
}