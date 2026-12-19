import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 ServiceUnavailableException,
 Controller,
 Get,
 Post,
 Patch,
 Body,
 Param,
 UseGuards
} from '@nestjs/common';

import {
 createCipheriv,
 createDecipheriv,
 randomBytes,
 randomUUID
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

function text(value:unknown,min=1,max=200):string{
 if(typeof value!=='string'){
  throw new BadRequestException('Text required');
 }
 const result=value.trim();
 if(result.length<min||result.length>max){
  throw new BadRequestException('Invalid text length');
 }
 return result;
}

function uuid(value:unknown):string{
 const result=text(value,36,36);
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result)){
  throw new BadRequestException('Invalid identifier');
 }
 return result;
}

function snapshot(value:unknown){
 return JSON.parse(JSON.stringify(value));
}

function key():Buffer{
 const value=process.env.HR_DATA_ENCRYPTION_KEY||'';
 if(!/^[a-f0-9]{64}$/i.test(value)){
  throw new ServiceUnavailableException(
   'Confidential storage is not configured'
  );
 }
 return Buffer.from(value,'hex');
}

function encrypt(value:Buffer,context:string):string{
 const iv=randomBytes(12);
 const cipher=createCipheriv('aes-256-gcm',key(),iv);
 cipher.setAAD(Buffer.from(context));
 const data=Buffer.concat([
  cipher.update(value),cipher.final()
 ]);
 return [
  'v1',
  iv.toString('base64'),
  cipher.getAuthTag().toString('base64'),
  data.toString('base64')
 ].join('.');
}

export function decrypt(value:string,context:string):Buffer{
 const [version,iv,tag,data]=value.split('.');
 if(version!=='v1'||!iv||!tag||!data){
  throw new ConflictException('Invalid encrypted document');
 }
 const cipher=createDecipheriv(
  'aes-256-gcm',key(),Buffer.from(iv,'base64')
 );
 cipher.setAAD(Buffer.from(context));
 cipher.setAuthTag(Buffer.from(tag,'base64'));
 return Buffer.concat([
  cipher.update(Buffer.from(data,'base64')),
  cipher.final()
 ]);
}

@Controller('hr/administration')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','HR_MANAGER')
export class HrAdministrationController{

 constructor(private db:Db){}

 private admin(actor:Principal){
  return actor.roles.includes('SUPER_ADMIN');
 }

 private async employee(
  tx:any,
  actor:Principal,
  employeeId:string,
  writable=false
 ){
  const employee=await tx.hrEmployee.findUnique({
   where:{id:employeeId}
  });

  if(!employee){
   throw new BadRequestException('Employee not found');
  }

  if(!this.admin(actor)&&
     !actor.locations.includes(employee.locationId)){
   throw new ForbiddenException('Workplace not assigned');
  }

  if(writable&&
     ['RESIGNED','TERMINATED'].includes(employee.status)){
   throw new ConflictException('Employment is closed');
  }

  return employee;
 }

 private async audit(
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
     'Concurrent or duplicate operation. Refresh and retry.'
    );
   }
   if(error?.code==='P2025'){
    throw new BadRequestException('Record not found');
   }
   throw error;
  }
 }

 @Get('workspace')
 async workspace(@CurrentUser() actor:Principal){

  const scope=this.admin(actor)
   ?{}
   :{locationId:{in:actor.locations}};

  const [
   employees,departments,designations,locations
  ]=await Promise.all([
   this.db.hrEmployee.findMany({
    where:scope,
    select:{
     id:true,
     employeeNumber:true,
     fullName:true,
     status:true,
     departmentId:true,
     designationId:true,
     locationId:true,
     updatedAt:true
    },
    orderBy:{employeeNumber:'asc'},
    take:1000
   }),
   this.db.hrDepartment.findMany({
    orderBy:{name:'asc'}
   }),
   this.db.hrDesignation.findMany({
    orderBy:{name:'asc'}
   }),
   this.db.location.findMany({
    where:{
     active:true,
     ...(this.admin(actor)
      ?{}
      :{id:{in:actor.locations}})
    },
    select:{id:true,name:true,code:true}
   })
  ]);

  return {
   employees,departments,designations,locations,
   isAdmin:this.admin(actor),
   confidentialEnabled:/^[a-f0-9]{64}$/i.test(
    process.env.HR_DATA_ENCRYPTION_KEY||''
   )
  };
 }

 @Patch('departments/:id')
 @Roles('SUPER_ADMIN')
 async department(
  @Param('id') rawId:string,
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const id=uuid(rawId);
  const name=text(body.name,2,100);

  if(typeof body.active!=='boolean'){
   throw new BadRequestException('Active status required');
  }

  return this.execute(()=>this.db.$transaction(async tx=>{

   const previous=await tx.hrDepartment.findUniqueOrThrow({
    where:{id}
   });

   if(!body.active){

    const [employees,designations]=await Promise.all([
     tx.hrEmployee.count({
      where:{
       departmentId:id,
       status:{in:['ACTIVE','PROBATION','SUSPENDED']}
      }
     }),
     tx.hrDesignation.count({
      where:{departmentId:id,active:true}
     })
    ]);

    if(employees||designations){
     throw new ConflictException(
      'Department has active employees or designations'
     );
    }
   }

   const result=await tx.hrDepartment.update({
    where:{id},
    data:{name,active:body.active}
   });

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'HR_DEPARTMENT_UPDATED',
     entityType:'HrDepartment',
     entityId:id,
     before:snapshot(previous),
     after:snapshot(result)
    }
   });

   return result;

  },{isolationLevel:'Serializable'}));
 }

 @Patch('designations/:id')
 @Roles('SUPER_ADMIN')
 async designation(
  @Param('id') rawId:string,
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const id=uuid(rawId);
  const name=text(body.name,2,100);

  if(typeof body.active!=='boolean'){
   throw new BadRequestException('Active status required');
  }

  return this.execute(()=>this.db.$transaction(async tx=>{

   const previous=await tx.hrDesignation.findUniqueOrThrow({
    where:{id},
    include:{department:true}
   });

   if(body.active&&!previous.department.active){
    throw new ConflictException('Department is inactive');
   }

   if(!body.active){
    const employees=await tx.hrEmployee.count({
     where:{
      designationId:id,
      status:{in:['ACTIVE','PROBATION','SUSPENDED']}
     }
    });

    if(employees){
     throw new ConflictException(
      'Designation has active employees'
     );
    }
   }

   const result=await tx.hrDesignation.update({
    where:{id},
    data:{name,active:body.active}
   });

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'HR_DESIGNATION_UPDATED',
     entityType:'HrDesignation',
     entityId:id,
     before:snapshot(previous),
     after:snapshot(result)
    }
   });

   return result;

  },{isolationLevel:'Serializable'}));
 }

 @Post('probation/:id')
 async probation(
  @Param('id') rawId:string,
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const employeeId=uuid(rawId);
  const decision=text(body.decision,2,30);
  const reason=text(body.reason,5,1000);

  if(!['CONFIRMED','EXTENDED'].includes(decision)){
   throw new BadRequestException('Invalid probation decision');
  }

  let extensionUntil:Date|null=null;

  if(decision==='EXTENDED'){
   const value=text(body.extensionUntil,10,10);
   const date=new Date(value+'T00:00:00.000Z');

   if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||
      !Number.isFinite(date.getTime())||
      date.toISOString().slice(0,10)!==value||
      value<=new Date().toISOString().slice(0,10)){
    throw new BadRequestException(
     'A valid future extension date is required'
    );
   }

   extensionUntil=date;
  }

  return this.execute(()=>this.db.$transaction(async tx=>{

   const previous=await this.employee(
    tx,actor,employeeId,true
   );

   if(previous.status!=='PROBATION'){
    throw new ConflictException('Employee is not on probation');
   }

   if(previous.updatedAt.toISOString()!==body.expectedUpdatedAt){
    throw new ConflictException('Employee changed. Refresh first.');
   }

   if(decision==='CONFIRMED'){

    const pending=await tx.hrLifecycleTask.count({
     where:{
      employeeId,
      phase:'ONBOARDING',
      status:'PENDING'
     }
    });

    if(pending){
     throw new ConflictException(
      'Complete outstanding onboarding tasks first'
     );
    }
   }

   const review=await tx.hrProbationReview.create({
    data:{
     employeeId,
     reviewedById:actor.id,
     decision,
     extensionUntil,
     reason
    }
   });

   if(decision==='CONFIRMED'){

    const updated=await tx.hrEmployee.update({
     where:{id:employeeId},
     data:{status:'ACTIVE'}
    });

    await tx.hrEmploymentChange.create({
     data:{
      employeeId,
      actorId:actor.id,
      changeType:'PROBATION_CONFIRMATION',
      before:snapshot(previous),
      after:snapshot(updated),
      reason
     }
    });

    await tx.hrEmployeeEvent.create({
     data:{
      employeeId,
      actorId:actor.id,
      eventType:'PROBATION_CONFIRMED',
      before:snapshot(previous),
      after:snapshot(updated),
      reason
     }
    });

   }else{

    await tx.hrEmployee.update({
     where:{id:employeeId},
     data:{updatedAt:new Date()}
    });

   }

   await this.audit(
    tx,actor,'EMPLOYEE',employeeId,'PROBATION_'+decision
   );

   return review;

  },{isolationLevel:'Serializable'}));
 }

 @Post('employment-change/:id')
 @Roles('SUPER_ADMIN')
 async employmentChange(
  @Param('id') rawId:string,
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const employeeId=uuid(rawId);
  const changeType=text(body.changeType,2,30);
  const reason=text(body.reason,5,1000);

  if(!['PROMOTION','TRANSFER'].includes(changeType)){
   throw new BadRequestException('Invalid employment change');
  }

  return this.execute(()=>this.db.$transaction(async tx=>{

   const previous=await this.employee(
    tx,actor,employeeId,true
   );

   if(previous.updatedAt.toISOString()!==body.expectedUpdatedAt){
    throw new ConflictException('Employee changed. Refresh first.');
   }

   const data:Row={};

   if(changeType==='PROMOTION'){

    const designationId=uuid(body.designationId);

    const designation=await tx.hrDesignation.findUnique({
     where:{id:designationId},
     include:{department:true}
    });

    if(!designation?.active||
       !designation.department.active){
     throw new BadRequestException('Invalid designation');
    }

    if(designationId===previous.designationId){
     throw new ConflictException('Designation is unchanged');
    }

    data.designationId=designationId;
    data.departmentId=designation.departmentId;

   }else{

    const locationId=uuid(body.locationId);

    const location=await tx.location.findUnique({
     where:{id:locationId}
    });

    if(!location?.active||
       locationId===previous.locationId){
     throw new BadRequestException('Invalid destination workplace');
    }

    // Current-effective employee transfer; never rewrite earlier workforce or payroll evidence.
    const [scheduled,openLeaves]=await Promise.all([
     tx.hrWorkRoster.count({where:{employeeId,scheduledEnd:{gte:new Date()}}}),
     tx.hrLeaveApplication.count({where:{employeeId,endDate:{gte:new Date(new Date(Date.now()+300*60000).toISOString().slice(0,10)+'T00:00:00Z')},
      OR:[{r13b_LeaveDecision_applicationId:{is:null}},{r13b_LeaveDecision_applicationId:{is:{decision:'APPROVED'}},cancellations:{none:{decision:{is:{decision:'APPROVED'}}}}}]}})
    ]);
    if(scheduled||openLeaves)throw new ConflictException('Resolve current/future roster assignments and pending or approved leave before workplace transfer');

    if(previous.userId){
     await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'r27:staff-assignment:'+previous.userId}))`;
     await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'pos-cashier-shift:'+previous.userId}))`;
     const account=await tx.user.findUnique({where:{id:previous.userId},include:{roles:{include:{role:true}},locations:true}});
     if(!account||account.roles.length!==1||account.locations.length!==1||account.locations[0].locationId!==previous.locationId)
      throw new ConflictException('The linked account must have one matching workplace and one staff role. Review existing assignments first');
     const role=account.roles[0].role.code;
     const types=['EXPENSE_OFFICER','HR_MANAGER','HR_OFFICER'].includes(role)?['WAREHOUSE','BRANCH']:
      ['BRANCH_MANAGER','CASHIER'].includes(role)?['BRANCH']:
      ['WAREHOUSE_MANAGER','FINANCE_OFFICER','FINANCE_MANAGER','WHOLESALE_MANAGER','WHOLESALE_OFFICER','PROCUREMENT_MANAGER','PROCUREMENT_OFFICER','PAYROLL_MANAGER','PAYROLL_OFFICER'].includes(role)?['WAREHOUSE']:[];
     if(!types.includes(location.type))throw new ConflictException('Existing staff role is not authorized for the new workplace');
     const [shifts,offline]=await Promise.all([
      tx.posShift.count({where:{cashierId:account.id,status:'OPEN'}}),
      tx.posOfflineAuthorization.count({where:{status:{not:'RECONCILED'},OR:[{cashierId:account.id},{issuedById:account.id}]}})
     ]);
     if(shifts||offline)throw new ConflictException('Close open POS shifts and reconcile offline authorizations before transfer');
     await tx.userLocation.deleteMany({where:{userId:account.id}});
     await tx.userLocation.create({data:{userId:account.id,locationId}});
     await tx.auditLog.create({data:{actorId:actor.id,entityType:'User',entityId:account.id,action:'STAFF_WORKPLACE_TRANSFER',
      before:{locationId:previous.locationId},after:{locationId,employeeId,reason,role}}});
    }

    data.locationId=locationId;

   }

   const updated=await tx.hrEmployee.update({
    where:{id:employeeId},
    data
   });

   const change=await tx.hrEmploymentChange.create({
    data:{
     employeeId,
     actorId:actor.id,
     changeType,
     before:snapshot(previous),
     after:snapshot(updated),
     reason
    }
   });

   await tx.hrEmployeeEvent.create({
    data:{
     employeeId,
     actorId:actor.id,
     eventType:'EMPLOYMENT_'+changeType,
     before:snapshot(previous),
     after:snapshot(updated),
     reason
    }
   });

   await this.audit(
    tx,actor,'EMPLOYEE',employeeId,changeType
   );

   return {id:change.id,changeType};

  },{isolationLevel:'Serializable'}));
 }

 @Get('history/:id')
 @Roles('SUPER_ADMIN')
 async history(@Param('id') rawId:string){
  const employeeId=uuid(rawId);

  const [probation,changes]=await Promise.all([
   this.db.hrProbationReview.findMany({
    where:{employeeId},
    orderBy:{createdAt:'desc'},
    take:250
   }),
   this.db.hrEmploymentChange.findMany({
    where:{employeeId},
    orderBy:{createdAt:'desc'},
    take:250
   })
  ]);

  return {probation,changes};
 }

 @Get('documents/:id')
 async documents(
  @Param('id') rawId:string,
  @CurrentUser() actor:Principal
 ){
  const employeeId=uuid(rawId);

  return this.db.$transaction(async tx=>{

   await this.employee(tx,actor,employeeId);

   const rows=await tx.hrSecureDocument.findMany({
    where:{employeeId},
    select:{
     id:true,
     documentType:true,
     byteLength:true,
     createdAt:true
    },
    orderBy:{createdAt:'desc'},
    take:250
   });

   await this.audit(
    tx,actor,'EMPLOYEE',employeeId,'DOCUMENT_LIST_VIEWED'
   );

   return rows;
  });
 }

 @Post('documents/:id')
 async upload(
  @Param('id') rawId:string,
  @Body() body:Row,
  @CurrentUser() actor:Principal
 ){
  const employeeId=uuid(rawId);
  const documentType=text(body.documentType,2,40);

  if(![
   'CNIC','CONTRACT','EDUCATION',
   'EXPERIENCE','BANK_VERIFICATION','OTHER'
  ].includes(documentType)){
   throw new BadRequestException('Invalid document type');
  }

  const encoded=text(body.content,4,53336);

  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)||
     encoded.length%4!==0){
   throw new BadRequestException('Invalid file encoding');
  }

  const file=Buffer.from(encoded,'base64');

  if(file.length<1||file.length>40000||
     file.toString('base64')!==encoded){
   throw new BadRequestException(
    'Maximum supported file size is 40000 bytes'
   );
  }

  // Only JPEG and PNG files are accepted by this
  // initial protected document storage implementation.

  const jpeg=file.length>=4&&
   file[0]===255&&file[1]===216&&file[2]===255;

  const png=file.length>=8&&
   file.subarray(0,8).equals(
    Buffer.from([137,80,78,71,13,10,26,10])
   );

  if(!jpeg&&!png){
   throw new BadRequestException(
    'Only JPEG and PNG documents are supported'
   );
  }

  const documentId=randomUUID();

  const encryptedContent=encrypt(
   file,
   employeeId+':secure-document:'+documentId
  );

  return this.execute(()=>this.db.$transaction(async tx=>{

   await this.employee(tx,actor,employeeId,true);

   const row=await tx.hrSecureDocument.create({
    data:{
     id:documentId,
     employeeId,
     uploadedById:actor.id,
     documentType,
     encryptedContent,
     byteLength:file.length
    }
   });

   await this.audit(
    tx,actor,'DOCUMENT',documentId,'SECURE_DOCUMENT_UPLOADED'
   );

   return {
    id:row.id,
    documentType,
    byteLength:row.byteLength
   };

  },{isolationLevel:'Serializable'}));
 }

 @Get('documents/download/:id')
 async download(
  @Param('id') rawId:string,
  @CurrentUser() actor:Principal
 ){
  const documentId=uuid(rawId);

  return this.db.$transaction(async tx=>{

   const row=await tx.hrSecureDocument.findUniqueOrThrow({
    where:{id:documentId}
   });

   await this.employee(tx,actor,row.employeeId);

   const file=decrypt(
    row.encryptedContent,
    row.employeeId+':secure-document:'+row.id
   );

   await this.audit(
    tx,actor,'DOCUMENT',documentId,'SECURE_DOCUMENT_DOWNLOADED'
   );

   return {
    content:file.toString('base64'),
    filename:'employee-document-'+row.id+
     (file[0]===255?'.jpg':'.png')
   };
  });
 }

}
