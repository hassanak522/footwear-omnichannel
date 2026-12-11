import {
 Controller,Get,Post,Body,Query,UseGuards,
 BadRequestException,ForbiddenException,ConflictException
} from '@nestjs/common';

import {
 CurrentUser,JwtAuthGuard,RolesGuard,Roles,Principal
} from './auth';

import {Db} from './db';

function uuid(v:unknown):string{
 if(typeof v!=='string'||
 !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
  throw new BadRequestException('Invalid identifier');

 return v;
}

function date(v:unknown):Date{
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))
  throw new BadRequestException('Expected YYYY-MM-DD');

 const d=new Date(v+'T00:00:00.000Z');

 if(!Number.isFinite(d.getTime())||
 d.toISOString().slice(0,10)!==v)
  throw new BadRequestException('Invalid date');

 return d;
}

function today(){
 return new Date(Date.now()+5*3600000)
  .toISOString().slice(0,10);
}

@Controller('hr/workforce/calendar')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','HR_MANAGER','HR_OFFICER','BRANCH_MANAGER','WAREHOUSE_MANAGER')
export class HrWorkforceCalendarController{

 constructor(private db:Db){}

 private admin(a:Principal){
  return a.roles.includes('SUPER_ADMIN');
 }

 private manager(a:Principal){
  return this.admin(a)||a.roles.includes('HR_MANAGER');
 }

 private scope(a:Principal,locationId:string){
  if(!this.admin(a)&&!a.locations.includes(locationId))
   throw new ForbiddenException('Workplace access denied');
 }

 @Get('workspace')
 async workspace(
  @CurrentUser() a:Principal,
  @Query('date') value?:string,
  @Query('locationId') selected?:string
 ){
  const workDate=date(value||today());

  if(selected)this.scope(a,uuid(selected));

  const locations=await this.db.location.findMany({
   where:{
    active:true,
    ...(this.admin(a)?{}:{id:{in:a.locations}})
   },
   select:{id:true,code:true,name:true},
   orderBy:{code:'asc'}
  });

  const locationId=selected||locations[0]?.id;

  if(!locationId)
   return {
    locations,locationId:null,coverage:[],
    policies:[],canManage:this.manager(a)
   };

  if(!locations.some(l=>l.id===locationId))
   throw new BadRequestException('Workplace unavailable');

  const history=await this.db.$queryRaw<{available:boolean}[]>`
   SELECT r13b_history_available(${workDate}::date) AS available
  `;

  const [policies,coverage,holiday,lock]=await Promise.all([
   this.db.hrWeeklyRestPolicy.findMany({
    where:{locationId},
    orderBy:{effectiveFrom:'desc'}
   }),

   this.db.$queryRaw<any[]>`
    SELECT c.*,a."outcome",
     a."workedMinutes",
     a."approvedOvertimeMinutes",
     a."payrollReady"
    FROM r13b_employee_day_coverage(
     ${locationId}::uuid,${workDate}::date
    ) c
    LEFT JOIN "HrEffectiveAttendance" a
     ON a."rosterId"=c."rosterId"
    ORDER BY c."employeeNumber"
   `,

   this.db.hrWorkHoliday.findFirst({
    where:{locationId,workDate}
   }),

   this.db.hrWorkPeriodLock.findFirst({
    where:{locationId,workDate}
   })
  ]);

  return {
   locations,locationId,policies,coverage,
   holiday,lock,
   date:workDate.toISOString().slice(0,10),
   canManage:this.manager(a),
   coverageCertified:false,
   historicalAssignmentVerified:history[0]?.available===true
  };
 }

 @Post('rest-policies')
 async createPolicy(
  @CurrentUser() a:Principal,
  @Body() b:Record<string,any>
 ){
  if(!this.manager(a))
   throw new ForbiddenException('HR management authorization required');

  const locationId=uuid(b.locationId);
  this.scope(a,locationId);

  const effectiveFrom=date(b.effectiveFrom);

  if(effectiveFrom<=date(today()))
   throw new BadRequestException('Choose a future effective date');

  if(!Array.isArray(b.restDays)||
     b.restDays.length<1||
     b.restDays.length>6||
     b.restDays.some((d:any)=>
      !Number.isInteger(d)||d<0||d>6
     )||
     new Set(b.restDays).size!==b.restDays.length)
   throw new BadRequestException('Invalid weekly rest weekdays');

  const reason=typeof b.reason==='string'?b.reason.trim():'';

  if(reason.length<5||reason.length>1000)
   throw new BadRequestException('Provide a reason of 5 to 1000 characters');

  try{
   return await this.db.$transaction(async tx=>{
    const location=await tx.location.findUnique({
     where:{id:locationId}
    });

    if(!location?.active)
     throw new ConflictException('Workplace is not active');

    const existing=await tx.hrWorkRoster.count({
     where:{
      locationId,
      workDate:{gte:effectiveFrom}
     }
    });

    if(existing)
     throw new ConflictException(
      'Reconcile existing future rosters before changing the policy'
     );

    return tx.hrWeeklyRestPolicy.create({
     data:{
      locationId,effectiveFrom,
      restDays:b.restDays,
      reason,createdById:a.id
     }
    });
   },{isolationLevel:'Serializable'});
  }catch(e:any){
   if(['P2002','P2004','P2034'].includes(e?.code))
    throw new ConflictException(
     'Policy conflicts with existing workforce records'
    );

   throw e;
  }
 }
}