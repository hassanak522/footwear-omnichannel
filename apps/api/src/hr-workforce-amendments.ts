import {
 Controller,Get,Post,Body,Query,UseGuards,
 BadRequestException,ForbiddenException,ConflictException
} from '@nestjs/common';

import {
 CurrentUser,JwtAuthGuard,RolesGuard,Roles,Principal
} from './auth';

import {Db} from './db';
import {randomUUID} from 'crypto';

function id(v:unknown):string{
 if(typeof v!=='string'||
 !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
  throw new BadRequestException('Invalid identifier');
 return v;
}

function reason(v:unknown):string{
 const value=typeof v==='string'?v.trim():'';
 if(value.length<5||value.length>1000)
  throw new BadRequestException('Reason must contain 5 to 1000 characters');
 return value;
}

@Controller('hr/workforce/amendments')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','HR_MANAGER')
export class HrWorkforceAmendmentsController{

 constructor(private db:Db){}

 private scope(a:Principal,locationId:string){
  if(!a.roles.includes('SUPER_ADMIN')&&
     !a.locations.includes(locationId))
   throw new ForbiddenException('Workplace access denied');
 }

 private async execute<T>(
  fn:(tx:any)=>Promise<T>
 ):Promise<T>{
  try{
   return await this.db.$transaction(fn,{
    isolationLevel:'Serializable'
   });
  }catch(e:any){
   if(['P2002','P2004','P2010','P2034'].includes(e?.code))
    throw new ConflictException(
     'Amendment conflicts with workforce records or another transaction'
    );
   throw e;
  }
 }

 @Get('workspace')
 async workspace(
  @CurrentUser() a:Principal,
  @Query('locationId') selected?:string
 ){
  if(selected)this.scope(a,id(selected));

  const locations=await this.db.location.findMany({
   where:{
    active:true,
    ...(a.roles.includes('SUPER_ADMIN')?
     {}:{id:{in:a.locations}})
   },
   select:{id:true,name:true,code:true},
   orderBy:{code:'asc'}
  });

  const locationId=selected||locations[0]?.id;

  if(!locationId)
   return {locations,rosters:[],shifts:[],entitlements:[]};

  if(!locations.some(l=>l.id===locationId))
   throw new BadRequestException('Workplace unavailable');

  const year=new Date(Date.now()+5*3600000).getUTCFullYear();

  const [employees,rosters,shifts,types]=await Promise.all([
   this.db.hrEmployee.findMany({
    where:{
     locationId,
     status:{in:['ACTIVE','PROBATION']}
    },
    select:{id:true,fullName:true,employeeNumber:true}
   }),

   this.db.hrWorkRoster.findMany({
    where:{
     locationId,
     scheduledStart:{gt:new Date()}
    },
    orderBy:{scheduledStart:'asc'},
    take:1000
   }),

   this.db.hrWorkShift.findMany({
    where:{locationId},
    orderBy:{name:'asc'}
   }),

   this.db.hrLeaveType.findMany({
    orderBy:{name:'asc'}
   })
  ]);

  const entitlements=await this.db.hrLeaveEntitlement.findMany({
   where:{
    employeeId:{in:employees.map(e=>e.id)},
    year:{gte:year}
   },
   orderBy:{year:'asc'}
  });

  const [rosterRevisions,entitlementRevisions]=await Promise.all([
   this.db.hrRosterRevision.findMany({
    where:{roster:{locationId}},
    orderBy:{createdAt:'desc'},
    take:200
   }),

   this.db.hrLeaveEntitlementRevision.findMany({
    where:{
     entitlement:{
      employeeId:{in:employees.map(e=>e.id)}
     }
    },
    orderBy:{createdAt:'desc'},
    take:200
   })
  ]);

  return {
   locations,locationId,employees,rosters,
   shifts,types,entitlements,
   rosterRevisions,entitlementRevisions
  };
 }

 @Post('roster-revisions')
 async reschedule(
  @CurrentUser() a:Principal,
  @Body() b:Record<string,any>
 ){
  const rosterId=id(b.rosterId);
  const shiftId=id(b.shiftId);
  const note=reason(b.reason);

  return this.execute(async tx=>{
   const roster=await tx.hrWorkRoster.findUnique({
    where:{id:rosterId}
   });

   if(!roster)
    throw new BadRequestException('Roster not found');

   this.scope(a,roster.locationId);

   const shift=await tx.hrWorkShift.findUnique({
    where:{id:shiftId}
   });

   if(!shift||shift.locationId!==roster.locationId)
    throw new BadRequestException('Invalid replacement shift');

   if(roster.shiftId===shiftId)
    throw new ConflictException('Choose a different shift');

   if(roster.scheduledStart<=new Date())
    throw new ConflictException('Roster has already started');

   const revisionId=randomUUID();

   await tx.$executeRaw`
    INSERT INTO "HrRosterRevision"(
     id,"rosterId","previousSchedule",
     "replacementSchedule",reason,"actorId"
    )
    SELECT
     ${revisionId}::uuid,
     r.id,
     to_jsonb(r),
     to_jsonb(r)||jsonb_build_object(
      'shiftId',s.id,
      'scheduledStart',
       r."workDate"::timestamp
       - INTERVAL '5 hours'
       + make_interval(mins=>s."startMinute"),
      'scheduledEnd',
       r."workDate"::timestamp
       - INTERVAL '5 hours'
       + make_interval(
        mins=>s."startMinute"+s."durationMinutes"
       ),
      'breakMinutes',s."breakMinutes",
      'graceMinutes',s."graceMinutes"
     ),
     ${note},
     ${a.id}::uuid
    FROM "HrWorkRoster" r
    JOIN "HrWorkShift" s ON s.id=${shiftId}::uuid
    WHERE r.id=${rosterId}::uuid
   `;

   return tx.hrRosterRevision.findUnique({
    where:{id:revisionId}
   });
  });
 }

 @Post('entitlement-revisions')
 async amendEntitlement(
  @CurrentUser() a:Principal,
  @Body() b:Record<string,any>
 ){
  const entitlementId=id(b.entitlementId);
  const replacementDays=b.replacementDays;
  const note=reason(b.reason);

  if(!Number.isInteger(replacementDays)||
     replacementDays<0||replacementDays>366)
   throw new BadRequestException('Allocation must be 0 to 366 days');

  return this.execute(async tx=>{
   const entitlement=await tx.hrLeaveEntitlement.findUnique({
    where:{id:entitlementId}
   });

   if(!entitlement)
    throw new BadRequestException('Entitlement not found');

   const employee=await tx.hrEmployee.findUnique({
    where:{id:entitlement.employeeId}
   });

   if(!employee)
    throw new BadRequestException('Employee not found');

   this.scope(a,employee.locationId);

   if(!['ACTIVE','PROBATION'].includes(employee.status))
    throw new ConflictException('Employee is not eligible');

   if(entitlement.days===replacementDays)
    throw new ConflictException('Allocation has not changed');

   return tx.hrLeaveEntitlementRevision.create({
    data:{
     entitlementId,
     previousDays:entitlement.days,
     replacementDays,
     reason:note,
     actorId:a.id
    }
   });
  });
 }
}