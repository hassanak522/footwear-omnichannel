import {
 BadRequestException,
 ForbiddenException,
 Body,
 ConflictException,
 Controller,
 Get,
 Param,
 Patch,
 Post,
 UseGuards
} from '@nestjs/common';

import {
 CurrentUser,
 JwtAuthGuard,
 Principal,
 Roles,
 RolesGuard
} from './auth';

import {Db} from './db';

type Row=Record<string,any>;

const TYPES=[
 'PERMANENT','CONTRACTUAL','TEMPORARY',
 'PART_TIME','INTERN'
];

const STATUSES=[
 'PROBATION','ACTIVE','SUSPENDED',
 'RESIGNED','TERMINATED'
];

function text(value:unknown,min:number,max:number):string{
 if(typeof value!=='string'){
  throw new BadRequestException('Text value required');
 }
 const result=value.trim();
 if(result.length<min||result.length>max){
  throw new BadRequestException('Invalid text length');
 }
 return result;
}

function optional(value:unknown,max:number):string|null{
 if(value===null||value===undefined||value==='')return null;
 return text(value,1,max);
}

function uuid(value:unknown):string{
 const result=text(value,36,36);
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result)){
  throw new BadRequestException('Invalid record identifier');
 }
 return result;
}

function optionalUuid(value:unknown):string|null{
 return value===null||value===undefined||value===''
  ?null:uuid(value);
}

function date(value:unknown):Date{
 const result=text(value,10,10);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(result)){
  throw new BadRequestException('Invalid joining date');
 }
 const parsed=new Date(result+'T00:00:00.000Z');
 if(!Number.isFinite(parsed.getTime())||
    parsed.toISOString().slice(0,10)!==result){
  throw new BadRequestException('Invalid joining date');
 }
 return parsed;
}

function email(value:unknown):string|null{
 const result=optional(value,320);
 if(result&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)){
  throw new BadRequestException('Invalid employee email');
 }
 return result?.toLowerCase()??null;
}

function snapshot(value:unknown){
 return JSON.parse(JSON.stringify(value));
}

const include={
 department:true,
 designation:true,
 location:{
  select:{id:true,code:true,name:true}
 },
 user:{
  select:{id:true,name:true,email:true,status:true}
 },
 manager:{
  select:{id:true,employeeNumber:true,fullName:true}
 }
} as const;

@Controller('hr')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','HR_MANAGER','HR_OFFICER')
export class HrManagementController{

 constructor(private db:Db){}

 private isAdmin(actor:Principal){
  return actor.roles.includes('SUPER_ADMIN');
 }

 private employeeScope(actor:Principal){
  return this.isAdmin(actor)
   ?{}
   :{locationId:{in:actor.locations}};
 }

 private assertWorkplace(
  actor:Principal,
  locationId:string
 ){
  if(!this.isAdmin(actor)&&
     !actor.locations.includes(locationId)){
   throw new ForbiddenException(
    'Employee workplace is not assigned'
   );
  }
 }

 private async assertManagerWorkplace(
  tx:any,
  actor:Principal,
  managerId:string|null
 ){
  if(!managerId||this.isAdmin(actor))return;

  const manager=await tx.hrEmployee.findUnique({
   where:{id:managerId},
   select:{locationId:true}
  });

  if(!manager){
   throw new BadRequestException('Invalid manager');
  }

  this.assertWorkplace(actor,manager.locationId);
 }

 private async execute<T>(operation:()=>Promise<T>):Promise<T>{
  try{
   return await operation();
  }catch(error:any){
   if(error?.code==='P2002'){
    throw new ConflictException(
     'Employee number, account link or organization record already exists'
    );
   }
   if(error?.code==='P2034'){
    throw new ConflictException(
     'Concurrent HR modification detected. Refresh and retry.'
    );
   }
   throw error;
  }
 }

 @Get('session')
 session(@CurrentUser() actor:Principal){
  return {
   actorId:actor.id,
   roles:actor.roles,
   capabilities:{
    canCreate:true,
    canEdit:this.isAdmin(actor)||
     actor.roles.includes('HR_MANAGER'),
    canManageOrganization:this.isAdmin(actor)||
     actor.roles.includes('HR_MANAGER'),
    canLinkAccounts:this.isAdmin(actor),
    canTransfer:this.isAdmin(actor),
    canCloseEmployment:this.isAdmin(actor),
    canViewHistory:this.isAdmin(actor)
   },
   employmentTypes:TYPES,
   employmentStatuses:STATUSES,
   payrollEnabled:false,
   attendanceEnabled:false
  };
 }

 @Get('organization')
 async organization(@CurrentUser() actor:Principal){

  const [departments,designations,locations,users,managers]=
   await Promise.all([
    this.db.hrDepartment.findMany({
     where:{active:true},
     orderBy:{name:'asc'}
    }),
    this.db.hrDesignation.findMany({
     where:{active:true},
     orderBy:{name:'asc'}
    }),
    this.db.location.findMany({
     where:{
      active:true,
      ...(this.isAdmin(actor)
       ?{}
       :{id:{in:actor.locations}})
     },
     select:{id:true,code:true,name:true},
     orderBy:{code:'asc'}
    }),
    this.isAdmin(actor)?this.db.user.findMany({
     where:{status:'ACTIVE'},
     select:{
      id:true,name:true,email:true,
      hrEmployee:{
       select:{id:true,employeeNumber:true}
      }
     },
     orderBy:{name:'asc'}
    }):Promise.resolve([]),
    this.db.hrEmployee.findMany({
     where:{
      status:{in:['ACTIVE','PROBATION']},
      ...this.employeeScope(actor)
     },
     select:{
      id:true,employeeNumber:true,fullName:true
     },
     orderBy:{fullName:'asc'}
    })
   ]);

  return {
   departments,designations,locations,users,managers
  };

 }

 @Post('departments')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async department(
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){

  const code=text(body.code,2,40).toUpperCase();
  const name=text(body.name,2,100);

  if(!/^[A-Z0-9_-]+$/.test(code)){
   throw new BadRequestException('Invalid department code');
  }

  return this.execute(()=>this.db.$transaction(async tx=>{

   const record=await tx.hrDepartment.create({
    data:{code,name}
   });

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'HR_DEPARTMENT_CREATED',
     entityType:'HrDepartment',
     entityId:record.id,
     after:{code,name}
    }
   });

   return record;

  }));

 }

 @Post('designations')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async designation(
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){

  const departmentId=uuid(body.departmentId);
  const name=text(body.name,2,100);

  return this.execute(()=>this.db.$transaction(async tx=>{

   const department=await tx.hrDepartment.findUnique({
    where:{id:departmentId}
   });

   if(!department?.active){
    throw new BadRequestException('Invalid department');
   }

   const record=await tx.hrDesignation.create({
    data:{departmentId,name}
   });

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'HR_DESIGNATION_CREATED',
     entityType:'HrDesignation',
     entityId:record.id,
     after:{departmentId,name}
    }
   });

   return record;

  }));

 }

 @Get('employees')
 async employees(@CurrentUser() actor:Principal){

  const [rows,total]=await Promise.all([
   this.db.hrEmployee.findMany({
    where:this.employeeScope(actor),
    include,
    orderBy:{employeeNumber:'asc'},
    take:1000
   }),
   this.db.hrEmployee.count({where:this.employeeScope(actor)})
  ]);

  return {
   rows:this.isAdmin(actor)?rows:rows.map(row=>({
    ...row,
    user:null,
    userId:null,
    manager:null,
    managerId:null
   })),
   total,
   truncated:total>rows.length
  };

 }

 @Get('employees/:id/history')
 @Roles('SUPER_ADMIN')
 async history(@Param('id') id:string){

  return this.db.hrEmployeeEvent.findMany({
   where:{employeeId:uuid(id)},
   include:{
    actor:{select:{id:true,name:true}}
   },
   orderBy:{createdAt:'desc'},
   take:250
  });

 }

 private fields(body:Row){

  const employmentType=text(body.employmentType,2,30);

  if(!TYPES.includes(employmentType)){
   throw new BadRequestException('Invalid employment type');
  }

  return {
   fullName:text(body.fullName,2,160),
   email:email(body.email),
   phone:optional(body.phone,40),
   joiningDate:date(body.joiningDate),
   employmentType,
   departmentId:uuid(body.departmentId),
   designationId:uuid(body.designationId),
   locationId:uuid(body.locationId),
   userId:optionalUuid(body.userId),
   managerId:optionalUuid(body.managerId)
  };

 }

 private async validateAssignment(
  tx:any,
  data:ReturnType<HrManagementController['fields']>,
  employeeId?:string
 ){

  const [department,designation,location]=await Promise.all([
   tx.hrDepartment.findUnique({
    where:{id:data.departmentId}
   }),
   tx.hrDesignation.findUnique({
    where:{id:data.designationId}
   }),
   tx.location.findUnique({
    where:{id:data.locationId}
   })
  ]);

  if(!department?.active||
     !designation?.active||
     designation.departmentId!==data.departmentId||
     !location?.active){
   throw new BadRequestException(
    'Invalid employee organization assignment'
   );
  }

  if(data.userId){

   const user=await tx.user.findUnique({
    where:{id:data.userId},
    include:{
     roles:{include:{role:true}},
     locations:true
    }
   });

   if(!user||user.status!=='ACTIVE'){
    throw new BadRequestException(
     'Linked application account must be active'
    );
   }

   const global=user.roles.some(
    (r:any)=>r.role.code==='SUPER_ADMIN'
   );

   if(!global&&!user.locations.some(
    (l:any)=>l.locationId===data.locationId
   )){
    throw new BadRequestException(
     'Linked account is not assigned to this workplace'
    );
   }

  }

  if(data.managerId){

   const visited=new Set<string>();

   if(employeeId)visited.add(employeeId);

   let current:string|null=data.managerId;

   while(current){

    if(visited.has(current)){
     throw new BadRequestException(
      'Circular reporting hierarchy'
     );
    }

    visited.add(current);

    const manager:Row|null=await tx.hrEmployee.findUnique({
     where:{id:current}
    });

    if(!manager||
       !['ACTIVE','PROBATION'].includes(manager.status)){
     throw new BadRequestException(
      'Reporting manager must have active employment'
     );
    }

    current=manager.managerId;

   }

  }

 }

 @Post('employees')
 async create(
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){

  const employeeNumber=text(
   body.employeeNumber,2,40
  ).toUpperCase();

  if(!/^[A-Z0-9_-]+$/.test(employeeNumber)){
   throw new BadRequestException('Invalid employee number');
  }

  const data=this.fields(body);
  const reason=text(body.reason,5,1000);

  this.assertWorkplace(actor,data.locationId);

  if(!this.isAdmin(actor)&&data.userId){
   throw new ForbiddenException(
    'Application account linking requires Super Admin'
   );
  }

  return this.execute(()=>this.db.$transaction(async tx=>{

   await this.validateAssignment(tx,data);

   await this.assertManagerWorkplace(
    tx,actor,data.managerId
   );

   const employee=await tx.hrEmployee.create({
    data:{
     ...data,
     employeeNumber,
     status:'PROBATION',
     createdById:actor.id
    }
   });

   await tx.hrEmployeeEvent.create({
    data:{
     employeeId:employee.id,
     actorId:actor.id,
     eventType:'EMPLOYEE_CREATED',
     after:snapshot(employee),
     reason
    }
   });

   return employee;

  },{isolationLevel:'Serializable'}));

 }

 @Patch('employees/:id')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async update(
  @Param('id') rawId:string,
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){

  const id=uuid(rawId);
  const reason=text(body.reason,5,1000);
  const data=this.fields(body);
  const status=text(body.status,2,30);

  if(!STATUSES.includes(status)){
   throw new BadRequestException('Invalid employment status');
  }

  return this.execute(()=>this.db.$transaction(async tx=>{

   const previous=await tx.hrEmployee.findUnique({
    where:{id}
   });

   if(!previous){
    throw new BadRequestException('Employee not found');
   }

   this.assertWorkplace(actor,previous.locationId);
   this.assertWorkplace(actor,data.locationId);

   if(!this.isAdmin(actor)){

    if(data.userId!==null){
     throw new ForbiddenException(
      'Application account changes require Super Admin'
     );
    }

    if(data.locationId!==previous.locationId){
     throw new ForbiddenException(
      'Workplace transfers require Super Admin'
     );
    }

    if(['RESIGNED','TERMINATED'].includes(status)){
     throw new ForbiddenException(
      'Employment closure requires Super Admin'
     );
    }

    if(data.managerId!==null){
     throw new ForbiddenException(
      'Reporting hierarchy changes require Super Admin'
     );
    }

    data.userId=previous.userId;
    data.managerId=previous.managerId;
   }

   if(['RESIGNED','TERMINATED'].includes(previous.status)){
    throw new ConflictException(
     'Closed employment record cannot be edited'
    );
   }

   if(previous.status==='PROBATION'&&status==='ACTIVE'){
    throw new ConflictException(
     'Use the formal probation review workflow'
    );
   }

   if(previous.locationId!==data.locationId){
    throw new ConflictException(
     'Use the workforce administration transfer workflow'
    );
   }

   if(previous.designationId!==data.designationId||
      previous.departmentId!==data.departmentId){
    throw new ConflictException(
     'Use the workforce administration employment change workflow'
    );
   }

   if(previous.updatedAt.toISOString()!==body.expectedUpdatedAt){
    throw new ConflictException(
     'Employee record changed. Refresh before editing.'
    );
   }

   if(['RESIGNED','TERMINATED'].includes(status)){

    const pendingClearance=await tx.hrLifecycleTask.count({
     where:{
      employeeId:id,
      phase:'OFFBOARDING',
      status:'PENDING'
     }
    });

    if(pendingClearance>0){
     throw new ConflictException(
      'Complete outstanding offboarding tasks first'
     );
    }

    const reports=await tx.hrEmployee.count({
     where:{
      managerId:id,
      status:{in:['ACTIVE','PROBATION','SUSPENDED']}
     }
    });

    if(reports>0){
     throw new ConflictException(
      'Reassign direct reports before closing employment'
     );
    }

    if(previous.userId){
     const linked=await tx.user.findUnique({
      where:{id:previous.userId}
     });

     if(linked?.status==='ACTIVE'){
      throw new ConflictException(
       'Disable the linked application account through Staff Management before closing employment'
      );
     }
    }

    if(data.userId!==previous.userId){
     throw new ConflictException(
      'Account link cannot change during employment closure'
     );
    }

   }

   // Existing disabled account links may be retained on closure.
   await this.validateAssignment(
    tx,
    ['RESIGNED','TERMINATED'].includes(status)
     ?{...data,userId:null}
     :data,
    id
   );

   const updated=await tx.hrEmployee.update({
    where:{id},
    data:{...data,status}
   });

   await tx.hrEmployeeEvent.create({
    data:{
     employeeId:id,
     actorId:actor.id,
     eventType:previous.status!==status
      ?'EMPLOYMENT_STATUS_CHANGED'
      :'EMPLOYEE_UPDATED',
     before:snapshot(previous),
     after:snapshot(updated),
     reason
    }
   });

   return this.isAdmin(actor)?updated:{
    ...updated,
    userId:null,
    managerId:null
   };

  },{isolationLevel:'Serializable'}));

 }

}