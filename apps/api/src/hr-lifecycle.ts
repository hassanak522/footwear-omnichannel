import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 ServiceUnavailableException,
 Controller,
 Get,
 Post,
 Patch,
 Param,
 Body,
 UseGuards
} from '@nestjs/common';

import {
 createCipheriv,
 createDecipheriv,
 randomBytes
} from 'node:crypto';

import {
 CurrentUser,
 JwtAuthGuard,
 Principal,
 Roles,
 RolesGuard
} from './auth';

import {Db} from './db';

type Row=Record<string,any>;

function text(v:unknown,max=200):string{
 if(typeof v!=='string'||!v.trim()||v.trim().length>max){
  throw new BadRequestException('Invalid text value');
 }
 return v.trim();
}

function optional(v:unknown,max=200):string|null{
 return v===undefined||v===null||v===''
  ?null:text(v,max);
}

function id(v:unknown):string{
 const value=text(v,36);
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)){
  throw new BadRequestException('Invalid identifier');
 }
 return value;
}

function dateOnly(v:unknown):Date|null{
 if(!v)return null;
 const value=text(v,10);
 const result=new Date(value+'T00:00:00.000Z');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||
    !Number.isFinite(result.getTime())||
    result.toISOString().slice(0,10)!==value){
  throw new BadRequestException('Invalid date');
 }
 return result;
}

function encryptionKey():Buffer{
 const value=process.env.HR_DATA_ENCRYPTION_KEY||'';
 if(!/^[a-f0-9]{64}$/i.test(value)){
  throw new ServiceUnavailableException(
   'Confidential HR storage is not configured'
  );
 }
 return Buffer.from(value,'hex');
}

function encrypt(value:unknown,context:string):string{
 const iv=randomBytes(12);
 const cipher=createCipheriv(
  'aes-256-gcm',encryptionKey(),iv
 );
 cipher.setAAD(Buffer.from(context,'utf8'));
 const data=Buffer.concat([
  cipher.update(JSON.stringify(value),'utf8'),
  cipher.final()
 ]);
 return [
  'v1',
  iv.toString('base64'),
  cipher.getAuthTag().toString('base64'),
  data.toString('base64')
 ].join('.');
}

function decrypt(value:string,context:string):any{
 const [version,iv,tag,data]=value.split('.');
 if(version!=='v1'||!iv||!tag||!data){
  throw new ServiceUnavailableException(
   'Confidential record cannot be opened'
  );
 }
 const decipher=createDecipheriv(
  'aes-256-gcm',
  encryptionKey(),
  Buffer.from(iv,'base64')
 );
 decipher.setAAD(Buffer.from(context,'utf8'));
 decipher.setAuthTag(Buffer.from(tag,'base64'));
 return JSON.parse(Buffer.concat([
  decipher.update(Buffer.from(data,'base64')),
  decipher.final()
 ]).toString('utf8'));
}

@Controller('hr/lifecycle')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','HR_MANAGER','HR_OFFICER')
export class HrLifecycleController{

 constructor(private db:Db){}

 private admin(actor:Principal){
  return actor.roles.includes('SUPER_ADMIN');
 }

 private scope(actor:Principal){
  return this.admin(actor)
   ?{}
   :{locationId:{in:actor.locations}};
 }

 private workplace(actor:Principal,locationId:string){
  if(!this.admin(actor)&&!actor.locations.includes(locationId)){
   throw new ForbiddenException('Workplace not assigned');
  }
 }

 private async employee(
  tx:any,
  actor:Principal,
  employeeId:string,
  writable=false
 ){
  const row=await tx.hrEmployee.findUnique({
   where:{id:employeeId}
  });

  if(!row){
   throw new BadRequestException('Employee not found');
  }

  this.workplace(actor,row.locationId);

  if(writable&&['RESIGNED','TERMINATED'].includes(row.status)){
   throw new ConflictException('Employment is closed');
  }

  return row;
 }

 private async event(
  tx:any,
  actor:Principal,
  entityType:string,
  entityId:string,
  action:string
 ){
  await tx.hrLifecycleEvent.create({
   data:{actorId:actor.id,entityType,entityId,action}
  });
 }

 private async execute<T>(fn:()=>Promise<T>):Promise<T>{
  try{
   return await fn();
  }catch(error:any){
   if(error?.code==='P2034'||error?.code==='P2002'){
    throw new ConflictException(
     'Concurrent or duplicate HR operation. Refresh and retry.'
    );
   }
   throw error;
  }
 }

 @Get('session')
 session(@CurrentUser() actor:Principal){
  return {
   roles:actor.roles,
   canManage:this.admin(actor)||
    actor.roles.includes('HR_MANAGER'),
   confidentialEnabled:/^[a-f0-9]{64}$/i.test(
    process.env.HR_DATA_ENCRYPTION_KEY||''
   )
  };
 }

 @Get('workspace')
 async workspace(@CurrentUser() actor:Principal){
  const scope=this.scope(actor);

  const [employees,locations,vacancies,candidates,tasks]=
   await Promise.all([
    this.db.hrEmployee.findMany({
     where:scope,
     select:{
      id:true,employeeNumber:true,fullName:true,
      status:true,locationId:true
     },
     orderBy:{employeeNumber:'asc'},
     take:1000
    }),
    this.db.location.findMany({
     where:{
      active:true,
      ...(this.admin(actor)?{}:{id:{in:actor.locations}})
     },
     select:{id:true,name:true,code:true}
    }),
    this.db.hrVacancy.findMany({
     where:scope,
     orderBy:{createdAt:'desc'},
     take:500
    }),
    this.db.hrCandidate.findMany({
     where:{vacancy:scope},
     orderBy:{createdAt:'desc'},
     take:1000
    }),
    this.db.hrLifecycleTask.findMany({
     where:{employee:scope},
     orderBy:{createdAt:'desc'},
     take:1000
    })
   ]);

  return {employees,locations,vacancies,candidates,tasks};
 }

 @Post('vacancies')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async vacancy(
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const locationId=id(body.locationId);
  this.workplace(actor,locationId);

  const title=text(body.title,160);
  const openings=Number(body.openings);

  if(!Number.isInteger(openings)||openings<1||openings>1000){
   throw new BadRequestException('Invalid vacancy openings');
  }

  return this.execute(()=>this.db.$transaction(async tx=>{
   const location=await tx.location.findUnique({
    where:{id:locationId}
   });

   if(!location?.active){
    throw new BadRequestException('Inactive workplace');
   }

   const row=await tx.hrVacancy.create({
    data:{locationId,title,openings}
   });

   await this.event(tx,actor,'VACANCY',row.id,'CREATED');

   return row;
  },{isolationLevel:'Serializable'}));
 }

 @Patch('vacancies/:id')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async closeVacancy(
  @Param('id') rawId:string,
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const vacancyId=id(rawId);
  const status=text(body.status,20);

  if(!['CLOSED','CANCELLED'].includes(status)){
   throw new BadRequestException('Invalid vacancy decision');
  }

  return this.execute(()=>this.db.$transaction(async tx=>{
   const row=await tx.hrVacancy.findUniqueOrThrow({
    where:{id:vacancyId}
   });

   this.workplace(actor,row.locationId);

   if(row.status!=='OPEN'){
    throw new ConflictException('Vacancy already closed');
   }

   const pending=await tx.hrCandidate.count({
    where:{
     vacancyId,
     status:{in:[
      'APPLIED','SHORTLISTED','INTERVIEW','SELECTED'
     ]}
    }
   });

   if(pending){
    throw new ConflictException(
     'Resolve outstanding candidates first'
    );
   }

   const result=await tx.hrVacancy.update({
    where:{id:vacancyId},
    data:{status}
   });

   await this.event(tx,actor,'VACANCY',vacancyId,status);

   return result;
  },{isolationLevel:'Serializable'}));
 }

 @Post('candidates')
 async candidate(
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const vacancyId=id(body.vacancyId);
  const fullName=text(body.fullName,160);
  const email=optional(body.email,320);
  const phone=optional(body.phone,40);

  if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){
   throw new BadRequestException('Invalid email');
  }

  return this.execute(()=>this.db.$transaction(async tx=>{
   const vacancy=await tx.hrVacancy.findUniqueOrThrow({
    where:{id:vacancyId}
   });

   this.workplace(actor,vacancy.locationId);

   if(vacancy.status!=='OPEN'){
    throw new ConflictException('Vacancy is closed');
   }

   const row=await tx.hrCandidate.create({
    data:{vacancyId,fullName,email,phone}
   });

   await this.event(tx,actor,'CANDIDATE',row.id,'APPLIED');

   return row;
  },{isolationLevel:'Serializable'}));
 }

 @Patch('candidates/:id')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async candidateDecision(
  @Param('id') rawId:string,
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const candidateId=id(rawId);
  const status=text(body.status,30);

  const transitions:Record<string,string[]>={
   APPLIED:['SHORTLISTED','REJECTED','WITHDRAWN'],
   SHORTLISTED:['INTERVIEW','REJECTED','WITHDRAWN'],
   INTERVIEW:['SELECTED','REJECTED','WITHDRAWN'],
   SELECTED:['HIRED','REJECTED','WITHDRAWN']
  };

  return this.execute(()=>this.db.$transaction(async tx=>{
   const row=await tx.hrCandidate.findUniqueOrThrow({
    where:{id:candidateId},
    include:{vacancy:true}
   });

   this.workplace(actor,row.vacancy.locationId);

   if(row.vacancy.status!=='OPEN'||
      !transitions[row.status]?.includes(status)){
    throw new ConflictException('Invalid recruitment transition');
   }

   const data:Row={status};

   if(status==='INTERVIEW'){
    const value=text(body.interviewAt,40);
    const parsed=new Date(value);

    if(!Number.isFinite(parsed.getTime())||
       parsed.getTime()<=Date.now()){
     throw new BadRequestException(
      'A future interview date is required'
     );
    }

    data.interviewAt=parsed;
   }

   if(status==='HIRED'){
    const employeeId=id(body.employeeId);

    const employee=await this.employee(
     tx,actor,employeeId,true
    );

    if(employee.locationId!==row.vacancy.locationId){
     throw new ConflictException(
      'Employee workplace must match vacancy'
     );
    }

    const hired=await tx.hrCandidate.count({
     where:{
      vacancyId:row.vacancyId,
      status:'HIRED'
     }
    });

    if(hired>=row.vacancy.openings){
     throw new ConflictException('Vacancy capacity reached');
    }

    data.employeeId=employeeId;
   }

   const updated=await tx.hrCandidate.update({
    where:{id:candidateId},
    data
   });

   await this.event(
    tx,actor,'CANDIDATE',candidateId,status
   );

   return updated;
  },{isolationLevel:'Serializable'}));
 }

 @Post('tasks')
 async task(
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const employeeId=id(body.employeeId);
  const phase=text(body.phase,30);
  const title=text(body.title,200);
  const dueDate=dateOnly(body.dueDate);

  if(!['ONBOARDING','OFFBOARDING'].includes(phase)){
   throw new BadRequestException('Invalid lifecycle phase');
  }

  return this.execute(()=>this.db.$transaction(async tx=>{
   await this.employee(tx,actor,employeeId,true);

   const row=await tx.hrLifecycleTask.create({
    data:{employeeId,phase,title,dueDate}
   });

   await this.event(tx,actor,'TASK',row.id,'CREATED');

   return row;
  },{isolationLevel:'Serializable'}));
 }

 @Patch('tasks/:id/complete')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async completeTask(
  @Param('id') rawId:string,
  @CurrentUser() actor:Principal
 ){
  const taskId=id(rawId);

  return this.execute(()=>this.db.$transaction(async tx=>{
   const task=await tx.hrLifecycleTask.findUniqueOrThrow({
    where:{id:taskId}
   });

   await this.employee(tx,actor,task.employeeId);

   if(task.status!=='PENDING'){
    throw new ConflictException('Task already completed');
   }

   const row=await tx.hrLifecycleTask.update({
    where:{id:taskId},
    data:{
     status:'COMPLETED',
     completedAt:new Date()
    }
   });

   await this.event(tx,actor,'TASK',taskId,'COMPLETED');

   return row;
  },{isolationLevel:'Serializable'}));
 }

 @Get('profiles/:id')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async profile(
  @Param('id') rawId:string,
  @CurrentUser() actor:Principal
 ){
  const employeeId=id(rawId);

  return this.db.$transaction(async tx=>{
   await this.employee(tx,actor,employeeId);

   const row=await tx.hrConfidentialProfile.findUnique({
    where:{employeeId}
   });

   const documents=await tx.hrDocumentReference.findMany({
    where:{employeeId},
    orderBy:{createdAt:'desc'}
   });

   const profile=row
    ?decrypt(row.encryptedData,employeeId+':profile')
    :{};

   const references=documents.map(d=>({
    id:d.id,
    documentType:d.documentType,
    reference:decrypt(
     d.encryptedReference,
     employeeId+':document:'+d.documentType
    ),
    createdAt:d.createdAt
   }));

   await this.event(
    tx,actor,'EMPLOYEE',employeeId,'CONFIDENTIAL_VIEW'
   );

   return {profile,documents:references};
  });
 }

 @Post('profiles/:id')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async saveProfile(
  @Param('id') rawId:string,
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const employeeId=id(rawId);

  const profile={
   cnic:optional(body.cnic,20),
   address:optional(body.address,1000),
   emergencyName:optional(body.emergencyName,160),
   emergencyPhone:optional(body.emergencyPhone,40),
   bankName:optional(body.bankName,160),
   bankAccount:optional(body.bankAccount,100)
  };

  if(profile.cnic&&
     !/^\d{5}-?\d{7}-?\d$/.test(profile.cnic)){
   throw new BadRequestException('Invalid CNIC format');
  }

  const encryptedData=encrypt(
   profile,employeeId+':profile'
  );

  return this.execute(()=>this.db.$transaction(async tx=>{
   await this.employee(tx,actor,employeeId,true);

   await tx.hrConfidentialProfile.upsert({
    where:{employeeId},
    create:{employeeId,encryptedData},
    update:{encryptedData}
   });

   await this.event(
    tx,actor,'EMPLOYEE',employeeId,'CONFIDENTIAL_UPDATED'
   );

   return {saved:true};
  },{isolationLevel:'Serializable'}));
 }

 @Post('documents/:id')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async document(
  @Param('id') rawId:string,
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const employeeId=id(rawId);
  const documentType=text(body.documentType,40);
  const reference=text(body.reference,300);

  if(![
   'CNIC','CONTRACT','EDUCATION','EXPERIENCE',
   'BANK_VERIFICATION','OTHER'
  ].includes(documentType)){
   throw new BadRequestException('Invalid document type');
  }

  if(/https?:|file:|data:/i.test(reference)){
   throw new BadRequestException(
    'Use a protected document register reference, not a URL'
   );
  }

  const encryptedReference=encrypt(
   reference,
   employeeId+':document:'+documentType
  );

  return this.execute(()=>this.db.$transaction(async tx=>{
   await this.employee(tx,actor,employeeId,true);

   const row=await tx.hrDocumentReference.create({
    data:{employeeId,documentType,encryptedReference}
   });

   await this.event(
    tx,actor,'DOCUMENT',row.id,'REGISTERED'
   );

   return {
    id:row.id,
    documentType,
    createdAt:row.createdAt
   };
  },{isolationLevel:'Serializable'}));
 }

 @Get('clearance/:id')
 @Roles('SUPER_ADMIN','HR_MANAGER')
 async clearance(
  @Param('id') rawId:string,
  @CurrentUser() actor:Principal
 ){
  const employeeId=id(rawId);

  const employee=await this.employee(
   this.db,actor,employeeId
  );

  const [tasks,reports,account,settlements,creditAgreements]=await Promise.all([
   this.db.hrLifecycleTask.findMany({
    where:{employeeId,phase:'OFFBOARDING'}
   }),
   this.db.hrEmployee.count({
    where:{
     managerId:employeeId,
     status:{in:['ACTIVE','PROBATION','SUSPENDED']}
    }
   }),
   employee.userId
    ?this.db.user.findUnique({
      where:{id:employee.userId},
      select:{status:true}
     })
    :Promise.resolve(null),
   this.db.hrPayrollSettlementCase.count({where:{employeeId}}),
   this.db.hrPayrollCreditAgreement.count({where:{employeeId}})
  ]);

  return {
   employeeId,
   settlementCaseCount:settlements,creditAgreementCount:creditAgreements,
   taskCount:tasks.length,
   pendingTasks:tasks.filter(
    t=>t.status==='PENDING'
   ).length,
   activeDirectReports:reports,
   accountDisabled:!employee.userId||
    account?.status==='DISABLED',
   financialClearanceVerified:false,
   automaticRevocationEnabled:false,
   employmentClosureAuthorized:false
  };
 }

 @Get('events')
 @Roles('SUPER_ADMIN')
 async events(){
  return this.db.hrLifecycleEvent.findMany({
   include:{
    actor:{select:{id:true,name:true}}
   },
   orderBy:{createdAt:'desc'},
   take:500
  });
 }

}
