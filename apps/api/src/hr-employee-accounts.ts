import {
 Controller,Get,Post,Body,Query,UseGuards,
 BadRequestException,ForbiddenException,
 ConflictException
} from '@nestjs/common';

import {
 CurrentUser,JwtAuthGuard,RolesGuard,
 Roles,Principal
} from './auth';

import {Db} from './db';
import * as bcrypt from 'bcryptjs';
import {randomBytes} from 'crypto';

type Row=Record<string,any>;

function identifier(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException('Invalid employee identifier');
 }

 return value;
}

function email(value:unknown):string{

 if(typeof value!=='string')
  throw new BadRequestException('Email required');

 const result=value.trim().toLowerCase();

 if(
  result.length>254||
  !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)
 ){
  throw new BadRequestException('Invalid email');
 }

 return result;
}

function password(value:unknown):string{

 if(
  typeof value!=='string'||
  value.length<12||
  Buffer.byteLength(value,'utf8')>72||
  !/[a-z]/.test(value)||
  !/[A-Z]/.test(value)||
  !/[0-9]/.test(value)||
  !/[^a-zA-Z0-9]/.test(value)
 ){
  throw new BadRequestException(
   'Password requires 12 or more characters, uppercase, lowercase, number and symbol'
  );
 }

 return value;
}

@Controller('hr/employee-accounts')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN')
export class HrEmployeeAccountsController{

 constructor(private db:Db){}

 private authorize(actor:Principal){

  if(
   !actor.roles.includes('SUPER_ADMIN')||
   actor.roles.includes('EMPLOYEE')
  ){
   throw new ForbiddenException(
    'Administrator authorization required'
   );
  }

 }

 private async execute<T>(
  operation:(tx:any)=>Promise<T>
 ):Promise<T>{

  try{

   return await this.db.$transaction(operation,{
    isolationLevel:'Serializable'
   });

  }catch(error:any){

   if(['P2002','P2034','P2004'].includes(error?.code)){
    throw new ConflictException(
     'Duplicate or concurrent employee account operation'
    );
   }

   throw error;
  }

 }

 private async audit(
  tx:any,
  actor:Principal,
  employeeId:string,
  action:string,
  before:Row,
  after:Row
 ){

  await tx.auditLog.create({
   data:{
    actorId:actor.id,
    action,
    entityType:'HrEmployeeAccount',
    entityId:employeeId,
    before,
    after
   }
  });

 }

 private async dedicatedAccount(
  tx:any,
  employeeId:string
 ){

  const employee=await tx.hrEmployee.findUnique({
   where:{id:employeeId},
   include:{
    user:{
     include:{roles:{include:{role:true}}}
    }
   }
  });

  if(!employee?.user)
   throw new ConflictException(
    'Employee account unavailable'
   );

  const roles=employee.user.roles.map(
   (item:any)=>item.role.code
  );

  if(roles.length!==1||roles[0]!=='EMPLOYEE'){
   throw new ForbiddenException(
    'Existing operational accounts cannot be modified here'
   );
  }

  return employee;
 }

 @Get('register')
 async register(
  @CurrentUser() actor:Principal,
  @Query('search') search?:string
 ){

  this.authorize(actor);

  const value=typeof search==='string'
   ?search.trim().slice(0,100)
   :'';

  const employees=await this.db.hrEmployee.findMany({
   where:{
    ...(value?{
     OR:[
      {employeeNumber:{contains:value,mode:'insensitive'}},
      {fullName:{contains:value,mode:'insensitive'}}
     ]
    }:{})
   },
   orderBy:{employeeNumber:'asc'},
   take:200,
   select:{
    id:true,
    employeeNumber:true,
    fullName:true,
    email:true,
    status:true,
    locationId:true,
    user:{
     select:{
      id:true,
      email:true,
      status:true,
      roles:{
       select:{role:{select:{code:true}}}
      }
     }
    }
   }
  });

  return {employees,limit:200};

 }

 @Post('provision')
 async provision(
  @CurrentUser() actor:Principal,
  @Body() body:Row
 ){

  this.authorize(actor);

  const employeeId=identifier(body?.employeeId);
  const accountEmail=email(body?.email);
  const passwordHash=await bcrypt.hash(
   password(body?.password),12
  );

  return this.execute(async tx=>{

   const employee=await tx.hrEmployee.findUnique({
    where:{id:employeeId}
   });

   if(
    !employee||
    !['ACTIVE','PROBATION'].includes(employee.status)
   ){
    throw new ConflictException(
     'Employee is not eligible for account provisioning'
    );
   }

   if(employee.userId){
    throw new ConflictException(
     'Employee already has a linked account'
    );
   }

   const role=await tx.role.upsert({
    where:{code:'EMPLOYEE'},
    create:{
     code:'EMPLOYEE',
     name:'Employee Self-Service'
    },
    update:{}
   });

   const user=await tx.user.create({
    data:{
     email:accountEmail,
     name:employee.fullName,
     passwordHash,
     status:'ACTIVE',
     roles:{
      create:{roleId:role.id}
     },
     locations:{
      create:{locationId:employee.locationId}
     }
    },
    select:{
     id:true,email:true,status:true
    }
   });

   await tx.hrEmployee.update({
    where:{id:employee.id},
    data:{userId:user.id}
   });

   await this.audit(
    tx,actor,employee.id,
    'HR_EMPLOYEE_ACCOUNT_PROVISIONED',
    {userId:null},
    {
     userId:user.id,
     email:user.email,
     status:user.status,
     role:'EMPLOYEE'
    }
   );

   return {
    employeeId:employee.id,
    account:user,
    provisioned:true
   };

  });

 }

 @Post('reset-password')
 async resetPassword(
  @CurrentUser() actor:Principal,
  @Body() body:Row
 ){

  this.authorize(actor);

  const employeeId=identifier(body?.employeeId);

  const passwordHash=await bcrypt.hash(
   password(body?.password),12
  );

  return this.execute(async tx=>{

   const employee=await this.dedicatedAccount(
    tx,employeeId
   );

   if(employee.userId===actor.id)
    throw new ForbiddenException(
     'Self-administration is prohibited'
    );

   await tx.user.update({
    where:{id:employee.userId},
    data:{passwordHash}
   });

   await this.audit(
    tx,actor,employeeId,
    'HR_EMPLOYEE_PASSWORD_RESET',
    {status:employee.user.status},
    {
     status:employee.user.status,
     credentialRotated:true
    }
   );

   return {
    employeeId,
    passwordReset:true,
    previousSessionsInvalidated:true,
    accountStatus:employee.user.status
   };

  });

 }

 @Post('disable')
 async disable(
  @CurrentUser() actor:Principal,
  @Body() body:Row
 ){

  this.authorize(actor);

  const employeeId=identifier(body?.employeeId);

  const passwordHash=await bcrypt.hash(
   randomBytes(32).toString('hex'),12
  );

  return this.execute(async tx=>{

   const employee=await this.dedicatedAccount(
    tx,employeeId
   );

   if(employee.userId===actor.id)
    throw new ForbiddenException(
     'Self-administration is prohibited'
    );

   if(employee.user.status==='DISABLED'){
    throw new ConflictException(
     'Employee account is already disabled'
    );
   }

   await tx.user.update({
    where:{id:employee.userId},
    data:{
     passwordHash,
     status:'DISABLED'
    }
   });

   await this.audit(
    tx,actor,employeeId,
    'HR_EMPLOYEE_ACCOUNT_DISABLED',
    {status:employee.user.status},
    {
     status:'DISABLED',
     credentialRotated:true
    }
   );

   return {
    employeeId,
    credentialsDisabled:true,
    accountStatus:'DISABLED',
    previousSessionsInvalidated:true,
    accountRecordPreserved:true
   };

  });

 }


 @Post('enable')
 async enable(
  @CurrentUser() actor:Principal,
  @Body() body:Row
 ){

  this.authorize(actor);

  const employeeId=identifier(body?.employeeId);

  const passwordHash=await bcrypt.hash(
   password(body?.password),12
  );

  return this.execute(async tx=>{

   const employee=await this.dedicatedAccount(
    tx,employeeId
   );

   if(employee.userId===actor.id){
    throw new ForbiddenException(
     'Self-administration is prohibited'
    );
   }

   if(!['ACTIVE','PROBATION'].includes(employee.status)){
    throw new ConflictException(
     'Employee is not eligible for account activation'
    );
   }

   if(employee.user.status!=='DISABLED'){
    throw new ConflictException(
     'Only disabled accounts can be reactivated'
    );
   }

   const location=await tx.location.findUnique({
    where:{id:employee.locationId}
   });

   if(!location?.active){
    throw new ConflictException(
     'Employee workplace is inactive'
    );
   }

   await tx.user.update({
    where:{id:employee.userId},
    data:{
     passwordHash,
     status:'ACTIVE'
    }
   });

   await this.audit(
    tx,actor,employeeId,
    'HR_EMPLOYEE_ACCOUNT_ENABLED',
    {status:'DISABLED'},
    {
     status:'ACTIVE',
     credentialRotated:true
    }
   );

   return {
    employeeId,
    accountStatus:'ACTIVE',
    previousSessionsInvalidated:true
   };

  });

 }

 @Get('history')
 async history(
  @CurrentUser() actor:Principal,
  @Query('employeeId') rawId:string
 ){

  this.authorize(actor);

  const employeeId=identifier(rawId);

  const events=await this.db.auditLog.findMany({
   where:{
    entityType:'HrEmployeeAccount',
    entityId:employeeId
   },
   orderBy:{createdAt:'desc'},
   take:200,
   select:{
    id:true,
    actorId:true,
    action:true,
    before:true,
    after:true,
    createdAt:true
   }
  });

  return {employeeId,events};

 }
}