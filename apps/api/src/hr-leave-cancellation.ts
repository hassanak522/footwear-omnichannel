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

function note(v:unknown):string{
 const text=typeof v==='string'?v.trim():'';
 if(text.length<5||text.length>1000)
  throw new BadRequestException('Reason must contain 5 to 1000 characters');
 return text;
}

@Controller('hr/workforce/leave-cancellation')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','HR_MANAGER','HR_OFFICER','BRANCH_MANAGER','WAREHOUSE_MANAGER')
export class HrLeaveCancellationController{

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
     'Cancellation conflicts with leave, attendance or another transaction'
    );

   throw e;
  }
 }

 @Get('workspace')
 async workspace(
  @CurrentUser() a:Principal,
  @Query('locationId') selected?:string
 ){
  if(selected)this.scope(a,uuid(selected));

  const locations=await this.db.location.findMany({
   where:{
    active:true,
    ...(this.admin(a)?{}:{id:{in:a.locations}})
   },
   select:{id:true,name:true,code:true},
   orderBy:{code:'asc'}
  });

  const locationId=selected||locations[0]?.id;

  if(!locationId)
   return {
    locations,applications:[],requests:[],
    employees:[],types:[],actorId:a.id,
    canManage:this.manager(a)
   };

  if(!locations.some(l=>l.id===locationId))
   throw new BadRequestException('Workplace unavailable');

  const applications=await this.db.hrLeaveApplication.findMany({
   where:{locationId},
   orderBy:{createdAt:'desc'},
   take:1000
  });

  const applicationIds=applications.map(p=>p.id);

  const [decisions,requests,employees,types]=await Promise.all([
   this.db.hrLeaveDecision.findMany({
    where:{applicationId:{in:applicationIds}}
   }),

   this.db.hrLeaveCancellation.findMany({
    where:{applicationId:{in:applicationIds}},
    include:{decision:true},
    orderBy:{createdAt:'desc'}
   }),

   this.db.hrEmployee.findMany({
    where:{id:{in:applications.map(p=>p.employeeId)}},
    select:{id:true,fullName:true,employeeNumber:true}
   }),

   this.db.hrLeaveType.findMany({
    select:{id:true,name:true,paid:true}
   })
  ]);

  const today=new Date(Date.now()+5*3600000)
   .toISOString().slice(0,10);

  const rows=applications.map(p=>{
   const approval=decisions.find(
    d=>d.applicationId===p.id
   );

   const history=requests.filter(
    c=>c.applicationId===p.id
   );

   const cancelled=history.some(
    c=>c.decision?.decision==='APPROVED'
   );

   const pending=history.some(c=>!c.decision);

   const status=cancelled?'CANCELLED':
    pending?'CANCELLATION_PENDING':
    approval?.decision||'PENDING';

   return {
    ...p,status,
    canRequest:
     status==='APPROVED'&&
     p.startDate.toISOString().slice(0,10)>today
   };
  });

  return {
   locations,locationId,
   applications:rows,requests,
   employees,types,
   actorId:a.id,
   canManage:this.manager(a)
  };
 }

 @Post('requests')
 async requestCancellation(
  @CurrentUser() a:Principal,
  @Body() b:Record<string,any>
 ){
  const applicationId=uuid(b.applicationId);
  const reason=note(b.reason);

  return this.execute(async tx=>{
   const application=await tx.hrLeaveApplication.findUnique({
    where:{id:applicationId}
   });

   if(!application)
    throw new BadRequestException('Leave application not found');

   this.scope(a,application.locationId);

   return tx.hrLeaveCancellation.create({
    data:{
     applicationId,reason,requestedById:a.id
    }
   });
  });
 }

 @Post('decisions')
 async decideCancellation(
  @CurrentUser() a:Principal,
  @Body() b:Record<string,any>
 ){
  if(!this.manager(a))
   throw new ForbiddenException('HR management authorization required');

  const cancellationId=uuid(b.cancellationId);
  const reason=note(b.reason);

  if(!['APPROVED','REJECTED'].includes(b.decision))
   throw new BadRequestException('Invalid decision');

  return this.execute(async tx=>{
   const request=await tx.hrLeaveCancellation.findUnique({
    where:{id:cancellationId},
    include:{application:true,decision:true}
   });

   if(!request)
    throw new BadRequestException('Cancellation request not found');

   this.scope(a,request.application.locationId);

   if(request.requestedById===a.id)
    throw new ForbiddenException('Independent reviewer required');

   if(request.decision)
    throw new ConflictException('Cancellation already decided');

   return tx.hrLeaveCancellationDecision.create({
    data:{
     cancellationId,
     decision:b.decision,
     reason,decidedById:a.id
    }
   });
  });
 }
}