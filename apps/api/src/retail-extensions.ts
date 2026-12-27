import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { BadRequestException, Body, Controller, Get, Param, Post, Patch, Query, UseGuards, ForbiddenException, ConflictException } from '@nestjs/common';
import { IsEmail, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Min, MinLength } from 'class-validator';
import * as bcrypt from 'bcryptjs';
import { Db } from './db';
import { CurrentUser, JwtAuthGuard, Principal, Roles, RolesGuard, assertLocation } from './auth';
import { RETAIL_CENTRAL_PROFILE, RETAIL_CENTRAL_COMPONENTS, isRetailCentralRoleSet } from './retail-staff-profile';
// R10_3D35_MANAGED_PASSWORD_POLICY
function validateManagedPassword(password:string){
 if(typeof password!=='string' ||
    password.length<10 ||
    !password.trim()){
  throw new BadRequestException(
   'Password must contain at least 10 characters'
  );
 }

 if(Buffer.byteLength(password,'utf8')>72){
  throw new BadRequestException(
   'Password must not exceed 72 UTF-8 bytes'
  );
 }
}

class StaffDto { @IsEmail() email!:string; @IsString() @MinLength(2) name!:string; @IsString() @MinLength(10) password!:string; @IsUUID() locationId!:string; }
@Controller('staff') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('SUPER_ADMIN')
export class StaffController {
 constructor(private db:Db){}
 @Get('branch-users') list(){return this.db.user.findMany({where:{roles:{some:{role:{code:'BRANCH_MANAGER'}}}},select:{id:true,email:true,name:true,status:true,locations:{select:{location:{select:{id:true,name:true}}}}}});}
 // R10_3D35_LEGACY_STAFF_GOVERNANCE
 @Post('branch-users')
 async create(
  @Body() d:StaffDto,
  @CurrentUser() actor:Principal
 ){
  const email=d.email.trim().toLowerCase();
  const name=d.name.trim();

  if(name.length<2){
   throw new BadRequestException('Invalid staff name');
  }

  validateManagedPassword(d.password);

  const passwordHash=await bcrypt.hash(d.password,12);

  try{
   return await this.db.$transaction(async tx=>{

    const loc=await tx.location.findUnique({
     where:{id:d.locationId}
    });

    if(!loc || !loc.active || loc.type!=='BRANCH'){
     throw new BadRequestException(
      'Active branch required'
     );
    }

    const role=await tx.role.findUniqueOrThrow({
     where:{code:'BRANCH_MANAGER'}
    });

    const user=await tx.user.create({
     data:{
      email,
      name,
      passwordHash,
      roles:{create:{roleId:role.id}},
      locations:{create:{locationId:d.locationId}}
     },
     select:{id:true,email:true,name:true}
    });

    await tx.auditLog.create({
     data:{
      actorId:actor.id,
      action:'STAFF_CREATED',
      entityType:'User',
      entityId:user.id,
      after:{
       email,
       name,
       role:'BRANCH_MANAGER',
       locationId:d.locationId,
       source:'LEGACY_BRANCH_USERS'
      }
     }
    });

    return user;

   },{
    isolationLevel:
     Prisma.TransactionIsolationLevel.Serializable
   });
  }catch(error){
   if(error instanceof
      Prisma.PrismaClientKnownRequestError &&
      error.code==='P2002'){
    throw new ConflictException(
     'Email already registered'
    );
   }

   throw error;
  }
 }
}
class CreateManagedStaffDto {
 @IsEmail() email!:string;
 @IsString() @MinLength(2) name!:string;
 @IsString() @MinLength(10) password!:string;
 @IsIn([
  'WAREHOUSE_MANAGER',
  'BRANCH_MANAGER',
  'CASHIER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER',
  'WHOLESALE_MANAGER',
  'WHOLESALE_OFFICER',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER',
  'EXPENSE_OFFICER',
   'HR_MANAGER',
   'HR_OFFICER',
   'PAYROLL_MANAGER',
   'PAYROLL_OFFICER',
   RETAIL_CENTRAL_PROFILE
 ]) role!:string;
 @IsUUID() locationId!:string;
}
class UpdateManagedStaffDto {
 @IsOptional() @IsEmail() email?:string;
 @IsOptional() @IsString() @MinLength(2) name?:string;
 @IsOptional() @IsIn([
  'WAREHOUSE_MANAGER',
  'BRANCH_MANAGER',
  'CASHIER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER',
  'WHOLESALE_MANAGER',
  'WHOLESALE_OFFICER',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER',
  'EXPENSE_OFFICER',
   'HR_MANAGER',
   'HR_OFFICER',
   'PAYROLL_MANAGER',
   'PAYROLL_OFFICER',
   RETAIL_CENTRAL_PROFILE
 ]) role?:string;
 @IsOptional() @IsUUID() locationId?:string;
 @IsOptional() @IsIn(['ACTIVE','DISABLED']) status?:'ACTIVE'|'DISABLED';
}
class ResetManagedPasswordDto {
 @IsString() @MinLength(10) password!:string;
}
@Controller('staff-management')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN')
export class StaffManagementController {
 constructor(private db:Db){}

 // R11_E3B_FINANCE_STAFF

 private readonly allowedRoles=[
  'WAREHOUSE_MANAGER',
  'BRANCH_MANAGER',
  'CASHIER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER',
  'WHOLESALE_MANAGER',
  'WHOLESALE_OFFICER',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER',
  'EXPENSE_OFFICER',
   'HR_MANAGER',
   'HR_OFFICER',
   'PAYROLL_MANAGER',
   'PAYROLL_OFFICER'
 ];

 private isFinanceRole(role:string){
  return [
   'FINANCE_OFFICER',
   'FINANCE_MANAGER'
  ].includes(role);
 }

  private isEnterpriseRole(role:string){
  return [
   'WHOLESALE_MANAGER',
   'WHOLESALE_OFFICER',
   'PROCUREMENT_MANAGER',
   'PROCUREMENT_OFFICER',
   'EXPENSE_OFFICER',
   'HR_MANAGER',
   'HR_OFFICER',
   'PAYROLL_MANAGER',
   'PAYROLL_OFFICER'
  ].includes(role);
 }

 // Component role validation is unchanged. The composite uses
 // one physical warehouse, never a branch/online location.
 private async validateAssignments(role:string,locationId:string){
  if(role!==RETAIL_CENTRAL_PROFILE){
   return [await this.validateSingleAssignment(role,locationId)];
  }
  const location=await this.db.location.findUnique({where:{id:locationId}});
  if(!location||!location.active||location.type!=='WAREHOUSE'){
   throw new BadRequestException('Central operations & accounts requires an active warehouse');
  }
  const components=await Promise.all(
   RETAIL_CENTRAL_COMPONENTS.map(code=>this.validateSingleAssignment(code,locationId))
  );
  const marker=await this.db.role.upsert({
   where:{code:RETAIL_CENTRAL_PROFILE},update:{},
   create:{code:RETAIL_CENTRAL_PROFILE,name:'Central Operations & Accounts'}
  });
  return [...components,marker];
 }

 private async validateSingleAssignment(
  role:string,
  locationId:string
 ){

  if(!this.allowedRoles.includes(role)){
   throw new BadRequestException(
    'Unsupported staff role'
   );
  }

  const location=await this.db.location.findUnique({
   where:{id:locationId}
  });

  if(!location||!location.active){
   throw new BadRequestException(
    'Invalid or inactive location'
   );
  }

  const allowedTypes=
   ['EXPENSE_OFFICER','HR_MANAGER','HR_OFFICER'].includes(role)
    ?['BRANCH','WAREHOUSE']
    :(
     role==='WAREHOUSE_MANAGER'||
     this.isFinanceRole(role)||
     this.isEnterpriseRole(role)
    )
     ?['WAREHOUSE']
     :['BRANCH'];

  if(!allowedTypes.includes(location.type)){
   throw new BadRequestException(
    `${role} requires ${allowedTypes.join(' or ')} location`
   );
  }

  const provisionedNames:Record<string,string>={
   FINANCE_MANAGER:'Finance Manager',
   FINANCE_OFFICER:'Finance Officer',
   WHOLESALE_MANAGER:'Wholesale Manager',
   WHOLESALE_OFFICER:'Wholesale Officer',
   PROCUREMENT_MANAGER:'Procurement Manager',
   PROCUREMENT_OFFICER:'Procurement Officer',
   EXPENSE_OFFICER:'Expense Officer',
   HR_MANAGER:'HR Manager',
   HR_OFFICER:'HR Officer',
   PAYROLL_MANAGER:'Payroll Manager',
   PAYROLL_OFFICER:'Payroll Officer'
  };

  const dbRole=
   this.isFinanceRole(role)||
   this.isEnterpriseRole(role)
    ?await this.db.role.upsert({
      where:{code:role},
      update:{},
      create:{
       code:role,
       name:provisionedNames[role]
      }
     })
    :await this.db.role.findUnique({
      where:{code:role}
     });

  if(!dbRole){
   throw new BadRequestException(
    'Role not configured'
   );
  }

  return dbRole;
 }
private readonly select={
  id:true,
  email:true,
  name:true,
  status:true,
  roles:{select:{role:{select:{id:true,code:true,name:true}}}},
  locations:{select:{location:{select:{id:true,code:true,name:true,type:true}}}}
 } as const;

 @Get('users')
 list(){
  return this.db.user.findMany({
   select:this.select,
   orderBy:{name:'asc'}
  });
 }

 @Post('users')
 async create(
  @Body() dto:CreateManagedStaffDto,
  @CurrentUser() actor:Principal
 ){
  const email=dto.email.trim().toLowerCase();
  const name=dto.name.trim();

  if(name.length<2){
   throw new BadRequestException('Invalid staff name');
  }

  const assignedRoles=await this.validateAssignments(dto.role,dto.locationId);

  const exists=await this.db.user.findUnique({
   where:{email}
  });

  if(exists){
   throw new ConflictException('Email already registered');
  }

  validateManagedPassword(dto.password);
  const passwordHash=await bcrypt.hash(dto.password,12);

  return this.db.$transaction(async tx=>{
   const user=await tx.user.create({
    data:{
     email,
     name,
     passwordHash,
     roles:{create:assignedRoles.map(role=>({roleId:role.id}))},
     locations:{create:{locationId:dto.locationId}}
    },
    select:this.select
   });

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'STAFF_CREATED',
     entityType:'User',
     entityId:user.id,
     after:{
      email,
      name,
      role:dto.role,
      roles:assignedRoles.map(role=>role.code),
      locationId:dto.locationId
     }
    }
   });

   return user;
  });
 }

 @Patch('users/:id')
 async update(
  @Param('id') id:string,
  @Body() dto:UpdateManagedStaffDto,
  @CurrentUser() actor:Principal
 ){
  const existing=await this.db.user.findUnique({
   where:{id},
   include:{
    roles:{include:{role:true}},
    locations:true
   }
  });

  if(!existing){
   throw new BadRequestException('Staff account not found');
  }

  if(existing.roles.some(r=>r.role.code==='SUPER_ADMIN')){
   throw new ForbiddenException(
    'Super Administrator accounts require separate privileged management'
   );
  }

  const existingCodes=existing.roles.map(r=>r.role.code);
  const existingCentral=isRetailCentralRoleSet(existingCodes);
  if(existingCodes.includes(RETAIL_CENTRAL_PROFILE)&&
     (!existingCentral||existing.locations.length!==1)){
   throw new ConflictException('Invalid central account assignment requires privileged repair');
  }
  if(
   (dto.role!==undefined || dto.locationId!==undefined) &&
   ((!existingCentral&&existing.roles.length!==1) || existing.locations.length!==1)
  ){
   throw new ConflictException(
    'Multi-assignment accounts require dedicated access management'
   );
  }
  if(dto.role===RETAIL_CENTRAL_PROFILE&&!existingCentral&&
     (existingCodes.length!==1||!this.allowedRoles.includes(existingCodes[0])||
      ['HR_MANAGER','HR_OFFICER','PAYROLL_MANAGER','PAYROLL_OFFICER'].includes(existingCodes[0]))){
   throw new ConflictException('Create a separate central operations account instead of converting specialist/employee access');
  }

  const currentRole=existingCentral?RETAIL_CENTRAL_PROFILE:existing.roles[0]?.role.code;
  const currentLocation=existing.locations[0]?.locationId;

  const role=dto.role||currentRole;
  const locationId=dto.locationId||currentLocation;

  if(!role || !locationId){
   throw new BadRequestException('Role and location required');
  }

  const assignedRoles=await this.validateAssignments(role,locationId);

  const email=dto.email===undefined
   ? existing.email
   : dto.email.trim().toLowerCase();

  const name=dto.name===undefined
   ? existing.name
   : dto.name.trim();

  if(name.length<2){
   throw new BadRequestException('Invalid staff name');
  }

  if(email!==existing.email){
   const duplicate=await this.db.user.findUnique({
    where:{email}
   });

   if(duplicate){
    throw new ConflictException('Email already registered');
   }
  }

  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'r27:staff-assignment:'+id}))`;
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'pos-cashier-shift:'+id}))`;
   const live=await tx.user.findUnique({where:{id},include:{roles:{include:{role:true}},locations:true}});
   if(!live||live.updatedAt.getTime()!==existing.updatedAt.getTime()||
     JSON.stringify(live.roles.map(r=>r.role.code).sort())!==JSON.stringify(existing.roles.map(r=>r.role.code).sort())||
     JSON.stringify(live.locations.map(l=>l.locationId).sort())!==JSON.stringify(existing.locations.map(l=>l.locationId).sort()))
    throw new ConflictException('Staff assignments changed. Refresh before editing');
   const employee=await tx.hrEmployee.findUnique({where:{userId:id}});
   if(employee&&dto.locationId&&dto.locationId!==employee.locationId)
    throw new ConflictException('Use HR Administration workplace transfer to change a linked employee assignment');
   if(employee&&dto.status==='ACTIVE'&&['RESIGNED','TERMINATED','SUSPENDED'].includes(employee.status))
    throw new ConflictException('Resolve the employee employment status before enabling application access');
   if((dto.locationId&&dto.locationId!==currentLocation)||(dto.role&&dto.role!==currentRole)){
    const [shifts,offline]=await Promise.all([
     tx.posShift.count({where:{cashierId:id,status:'OPEN'}}),
     tx.posOfflineAuthorization.count({where:{status:{not:'RECONCILED'},OR:[{cashierId:id},{issuedById:id}]}})
    ]);
    if(shifts||offline)throw new ConflictException('Close open POS shifts and reconcile offline authorizations before changing assignments');
   }
   await tx.user.update({
    where:{id},
    data:{
     email,
     name,
     ...(dto.status?{status:dto.status}:{})
    }
   });

   if(dto.role || dto.locationId){
    await tx.userRole.deleteMany({where:{userId:id}});
    await tx.userLocation.deleteMany({where:{userId:id}});

    await tx.userRole.createMany({
     data:assignedRoles.map(dbRole=>({userId:id,roleId:dbRole.id}))
    });

    await tx.userLocation.create({
     data:{userId:id,locationId}
    });
   }

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'STAFF_UPDATED',
     entityType:'User',
     entityId:id,
     before:{
      email:existing.email,
      name:existing.name,
      status:existing.status,
      roles:existing.roles.map(r=>r.role.code),
      locations:existing.locations.map(l=>l.locationId)
     },
     after:{
      email,
      name,
      status:dto.status||existing.status,
      role,
      roles:assignedRoles.map(dbRole=>dbRole.code),
      locationId
     }
    }
   });

   return tx.user.findUnique({
    where:{id},
    select:this.select
   });
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
 }

 @Post('users/:id/reset-password')
 async resetPassword(
  @Param('id') id:string,
  @Body() dto:ResetManagedPasswordDto,
  @CurrentUser() actor:Principal
 ){
  const user=await this.db.user.findUnique({
   where:{id},
   include:{roles:{include:{role:true}}}
  });

  if(!user){
   throw new BadRequestException('Staff account not found');
  }

  if(user.roles.some(r=>r.role.code==='SUPER_ADMIN')){
   throw new ForbiddenException(
    'Super Administrator password reset requires separate authorization'
   );
  }

  validateManagedPassword(dto.password);
  const passwordHash=await bcrypt.hash(dto.password,12);

  await this.db.$transaction(async tx=>{
   await tx.user.update({
    where:{id},
    data:{passwordHash}
   });

   await tx.auditLog.create({
    data:{
     actorId:actor.id,
     action:'STAFF_PASSWORD_RESET',
     entityType:'User',
     entityId:id
    }
   });
  });

  return {success:true};
 }
}
class RequestDto { @IsUUID() sourceId!:string; @IsUUID() destinationId!:string; @IsUUID() variantId!:string; @IsInt() @Min(1) quantity!:number; @IsOptional() @IsString() note?:string; }
@Controller('replenishment') @UseGuards(JwtAuthGuard,RolesGuard)
export class ReplenishmentController {
 constructor(private db:Db){}
 @Get('sources') @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER') async sources(@CurrentUser() u:Principal){return this.db.location.findMany({where:{active:true,type:{in:['WAREHOUSE','BRANCH']},...(u.roles.includes('SUPER_ADMIN')?{}:{id:{notIn:u.locations}})},select:{id:true,name:true,type:true}});}
 @Get('requests') @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER') list(@CurrentUser() u:Principal){return this.db.replenishmentRequest.findMany({where:u.roles.includes('SUPER_ADMIN')?{}:{OR:[{destinationId:{in:u.locations}},{sourceId:{in:u.locations}}]},orderBy:{createdAt:'desc'},take:200});}
 // R9_4_OPERATIONS_SUMMARY
 @Get('operations-summary')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER')
 async operationsSummary(@CurrentUser() u:Principal){
  const requests=await this.db.replenishmentRequest.findMany({
   where:u.roles.includes('SUPER_ADMIN')
    ?{}
    :{
      OR:[
       {sourceId:{in:u.locations}},
       {destinationId:{in:u.locations}}
      ]
     },
   orderBy:{createdAt:'desc'},
   take:500
  });

  const transferIds=requests
   .map(r=>r.transferId)
   .filter((id):id is string=>Boolean(id));

  const transfers=await this.db.stockTransfer.findMany({
   where:{id:{in:transferIds}},
   include:{items:true}
  });

  const byId=new Map(transfers.map(t=>[t.id,t]));

  const rows=requests.map(r=>{
   const transfer=r.transferId
    ?byId.get(r.transferId)
    :undefined;

   const item=transfer?.items.find(
    line=>line.variantId===r.variantId
   );

   const receivedQty=item?.receivedQty??0;
   const damagedQty=item?.damagedQty??0;
   const shortageQty=item?.shortageQty??0;

   const outstandingQty=Math.max(
    0,(item?.dispatchedQty??0)-
    receivedQty-damagedQty-shortageQty
   );

   const fulfilled=
    r.status==='FULFILLED'||
    (transfer?.status==='RECEIVED'&&
     receivedQty>=r.quantity&&
     damagedQty===0&&
     shortageQty===0);

   const requiresAction=Boolean(
    transfer&&
    ['RECEIVED','SHORTAGE_CLOSED','CANCELLED']
     .includes(transfer.status)&&
    !fulfilled
   );

   return {
    requestId:r.id,
    sourceId:r.sourceId,
    destinationId:r.destinationId,
    variantId:r.variantId,
    requestedQty:r.quantity,
    unmetDemandQty:r.status==='REJECTED'
     ?0
     :Math.max(0,r.quantity-receivedQty),
    status:r.status,
    transferId:r.transferId,
    transferStatus:transfer?.status??null,
    receivedQty,
    damagedQty,
    shortageQty,
    outstandingQty,
    fulfilled,
    requiresAction,
    createdAt:r.createdAt
   };
  });

  return {
   generatedAt:new Date().toISOString(),
   scope:'AUTHORIZED_LOCATIONS',
   truncated:requests.length===500,
   totals:{
    requests:rows.length,
    fulfilled:rows.filter(r=>r.fulfilled).length,
    requiringAction:rows.filter(r=>r.requiresAction).length,
    awaitingFulfillment:rows.filter(
     r=>r.status!=='REJECTED' &&
        !r.fulfilled &&
        !r.requiresAction
    ).length,
    rejected:rows.filter(
     r=>r.status==='REJECTED'
    ).length,
    unmetDemandUnits:rows.reduce(
     (sum,r)=>sum+r.unmetDemandQty,0
    )
   },
   rows,
   note:'Operational status only. Results are limited to 500 recent requests.'
  };
 }
 @Post('requests') @Roles('SUPER_ADMIN','BRANCH_MANAGER') async create(@Body() d:RequestDto,@CurrentUser() u:Principal){
  assertLocation(u,d.destinationId);if(d.sourceId===d.destinationId)throw new BadRequestException('Choose another source');
  const [src,dst]=await Promise.all([this.db.location.findUniqueOrThrow({where:{id:d.sourceId}}),this.db.location.findUniqueOrThrow({where:{id:d.destinationId}})]);
  if(!src.active||!dst.active||dst.type!=='BRANCH'||!['BRANCH','WAREHOUSE'].includes(src.type))throw new BadRequestException('Invalid locations');
  // R10_3D30_ACTIVE_VARIANT_GATE
  const variant=await this.db.productVariant.findUnique({
   where:{id:d.variantId},
   select:{active:true,product:{select:{active:true,enterpriseItemClass:true}}}
  });

  if(!variant?.active||!variant.product.active||!['FOOTWEAR','ACCESSORY'].includes(variant.product.enterpriseItemClass)){
   throw new BadRequestException(
    'Unknown or inactive replenishment variant'
   );
  }

  return this.db.replenishmentRequest.create({data:{...d,requestedById:u.id}});
 }
 // Atomic conversion: exactly one linked transfer for each approved request.
 @Post('requests/:id/create-transfer') @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER')
 async createLinkedTransfer(@Param('id') id:string,@CurrentUser() u:Principal){
  return this.db.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM "ReplenishmentRequest" WHERE id = ${id}::uuid FOR UPDATE`;
   const r=await tx.replenishmentRequest.findUniqueOrThrow({where:{id}});
   assertLocation(u,r.sourceId);
   if(r.status==='FULFILLED' || r.transferId)throw new ConflictException('Transfer already linked to request');
   if(r.status!=='APPROVED')throw new ConflictException('Request must be approved');

   const variant=await tx.productVariant.findUnique({
    where:{id:r.variantId},
    select:{active:true,product:{select:{active:true,enterpriseItemClass:true}}}
   });

   if(!variant?.active||!variant.product.active||!['FOOTWEAR','ACCESSORY'].includes(variant.product.enterpriseItemClass)){
    throw new ConflictException(
     'Replenishment variant is no longer active'
    );
   }
   const locations=await tx.location.findMany({
    where:{
     id:{in:[r.sourceId,r.destinationId]},
     active:true
    }
   });

   if(locations.length!==2)
    throw new ConflictException(
     'Source or destination location is inactive'
    );

   if(!locations.some(l=>
     l.id===r.sourceId&&
     (l.type==='WAREHOUSE'||l.type==='BRANCH')
   ))
    throw new ConflictException('Invalid replenishment source');

   if(!locations.some(l=>
     l.id===r.destinationId&&l.type==='BRANCH'
   ))
    throw new ConflictException('Invalid replenishment destination');
   const transfer=await tx.stockTransfer.create({data:{transferNumber:`TR-${randomUUID()}`,sourceId:r.sourceId,destinationId:r.destinationId,items:{create:[{variantId:r.variantId,requestedQty:r.quantity}]}},include:{items:true}});
   await tx.replenishmentRequest.update({where:{id},data:{transferId:transfer.id}});
   await tx.auditLog.create({data:{actorId:u.id,action:'REPLENISHMENT_TRANSFER_CREATED',entityType:'ReplenishmentRequest',entityId:id,after:{transferId:transfer.id}}});
   return {requestId:id,transfer};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
 }
 // R9_3_TRANSFER_REPLENISHMENT_SYNC
 @Post('requests/:id/refresh-status')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER')
 async refreshStatus(
  @Param('id') id:string,
  @CurrentUser() u:Principal
 ){
  return this.db.$transaction(async tx=>{
   await tx.$queryRaw`
    SELECT id FROM "ReplenishmentRequest"
    WHERE id = ${id}::uuid FOR UPDATE
   `;

   const r=await tx.replenishmentRequest.findUniqueOrThrow({
    where:{id}
   });

   if(!u.roles.includes('SUPER_ADMIN')&&
      !u.locations.includes(r.sourceId)&&
      !u.locations.includes(r.destinationId))
    throw new ForbiddenException('Not assigned to either location');

   if(!r.transferId)
    throw new ConflictException('No linked transfer');

   const t=await tx.stockTransfer.findUniqueOrThrow({
    where:{id:r.transferId},
    include:{items:true}
   });

   if(t.sourceId!==r.sourceId||
      t.destinationId!==r.destinationId)
    throw new ConflictException(
     'Linked transfer location mismatch'
    );

   const line=t.items.find(i=>i.variantId===r.variantId);

   if(!line)
    throw new ConflictException(
     'Linked transfer does not contain requested variant'
    );

   const received=line.receivedQty;
   const damaged=line.damagedQty;
   const shortage=line.shortageQty;
   const outstanding=Math.max(
    0,line.dispatchedQty-received-damaged-shortage
   );

   const fulfilled=
    t.status==='RECEIVED'&&
    received>=r.quantity&&
    damaged===0&&
    shortage===0;

   const terminal=[
    'RECEIVED',
    'SHORTAGE_CLOSED',
    'CANCELLED'
   ].includes(t.status);

   const outcome=fulfilled
    ?'FULFILLED'
    :t.status==='CANCELLED'
     ?'TRANSFER_CANCELLED'
     :t.status==='SHORTAGE_CLOSED'
      ?'SHORTAGE_REQUIRES_ACTION'
      :terminal
       ?'RECEIPT_VARIANCE_REQUIRES_ACTION'
       :received>0||damaged>0
        ?'PARTIALLY_RECEIVED'
        :'AWAITING_RECEIPT';

   if(fulfilled&&r.status!=='FULFILLED'){
    const result=await tx.replenishmentRequest.updateMany({
     where:{
      id,
      status:'APPROVED',
      transferId:r.transferId
     },
     data:{status:'FULFILLED'}
    });

    if(result.count!==1)
     throw new ConflictException(
      'Replenishment status changed concurrently'
     );

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'REPLENISHMENT_FULFILLED',
      entityType:'ReplenishmentRequest',
      entityId:id,
      before:{status:r.status},
      after:{
       status:'FULFILLED',
       transferId:t.id,
       receivedQty:received
      }
     }
    });
   }

   return {
    requestId:id,
    status:fulfilled?'FULFILLED':r.status,
    transferId:t.id,
    transferStatus:t.status,
    outcome,
    requestedQty:r.quantity,
    unmetDemandQty:Math.max(0,r.quantity-received),
    dispatchedQty:line.dispatchedQty,
    receivedQty:received,
    damagedQty:damaged,
    shortageQty:shortage,
    outstandingQty:outstanding,
    requiresAction:terminal&&!fulfilled,
    note:'Only good received stock satisfies replenishment.'
   };
  });
 }
 // R9_REPLENISHMENT_GOVERNANCE
 @Post('requests/:id/reject')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER')
 async reject(@Param('id') id:string,@CurrentUser() u:Principal){
  return this.db.$transaction(async tx=>{
   const r=await tx.replenishmentRequest.findUniqueOrThrow({
    where:{id}
   });

   assertLocation(u,r.sourceId);

   const result=await tx.replenishmentRequest.updateMany({
    where:{id,status:'REQUESTED'},
    data:{status:'REJECTED',reviewedAt:new Date()}
   });

   if(result.count!==1)
    throw new ConflictException('Request already reviewed');

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'REPLENISHMENT_REJECTED',
     entityType:'ReplenishmentRequest',
     entityId:id,
     before:{status:r.status},
     after:{status:'REJECTED'}
    }
   });

   return tx.replenishmentRequest.findUniqueOrThrow({
    where:{id}
   });
  });
 }

 @Post('requests/:id/approve')
 @Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER')
 async approve(@Param('id') id:string,@CurrentUser() u:Principal){
  return this.db.$transaction(async tx=>{
   const r=await tx.replenishmentRequest.findUniqueOrThrow({
    where:{id}
   });

   assertLocation(u,r.sourceId);

   const source=await tx.location.findUnique({
    where:{id:r.sourceId}
   });

   const destination=await tx.location.findUnique({
    where:{id:r.destinationId}
   });

   if(
    !source?.active ||
    !destination?.active ||
    !['WAREHOUSE','BRANCH'].includes(source.type) ||
    destination.type!=='BRANCH' ||
    source.id===destination.id
   ){
    throw new ConflictException(
     'Replenishment locations are inactive or invalid'
    );
   }

   const variant=await tx.productVariant.findUnique({
    where:{id:r.variantId},
    select:{active:true,product:{select:{active:true,enterpriseItemClass:true}}}
   });

   if(!variant?.active||!variant.product.active||!['FOOTWEAR','ACCESSORY'].includes(variant.product.enterpriseItemClass)){
    throw new ConflictException(
     'Replenishment variant is no longer active'
    );
   }

   const result=await tx.replenishmentRequest.updateMany({
    where:{id,status:'REQUESTED'},
    data:{status:'APPROVED',reviewedAt:new Date()}
   });

   if(result.count!==1)
    throw new ConflictException('Request already reviewed');

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'REPLENISHMENT_APPROVED',
     entityType:'ReplenishmentRequest',
     entityId:id,
     before:{status:r.status},
     after:{
      status:'APPROVED',
      sourceId:r.sourceId,
      destinationId:r.destinationId,
      variantId:r.variantId,
      quantity:r.quantity
     }
    }
   });

   return tx.replenishmentRequest.findUniqueOrThrow({
    where:{id}
   });
  });
 }
}
