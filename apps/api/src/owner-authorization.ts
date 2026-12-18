import {BadRequestException,ForbiddenException,UnauthorizedException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import type {Principal} from './auth';

type OwnerScope='OPENING_APPROVED'|'OPENING_REJECTED'|'ACTIVATION_ACTIVATED'|'ACTIVATION_REJECTED';

export async function soleOwner(
 db:Pick<Prisma.TransactionClient,'user'>,user:Principal
):Promise<boolean>{
 return user.roles.includes('SUPER_ADMIN')&&
  await db.user.count({where:{status:'ACTIVE',roles:{some:{role:{code:'SUPER_ADMIN'}}}}})===1;
}

export async function reauthenticateOwner(
 tx:Prisma.TransactionClient,user:Principal,body:any
):Promise<string>{
 const reason=typeof body?.ownerReason==='string'?body.ownerReason.trim():'';
 if(body?.ownerConfirmation!=='AUTHORIZE AS OWNER'||
    typeof body?.ownerPassword!=='string'||
    !body.ownerPassword||body.ownerPassword.length>1024||
    reason.length<10||reason.length>500){
  throw new BadRequestException('Owner authorization requires explicit confirmation, password and a 10-500 character reason');
 }
 // Hold shared locks against changes to active administrators during the decision.
 await tx.$executeRaw`LOCK TABLE "User", "UserRole", "Role" IN SHARE MODE`;
 const current=await tx.user.findUnique({
  where:{id:user.id},include:{roles:{include:{role:true}}}
 });
 if(!current||current.status!=='ACTIVE'||
    !current.roles.some(r=>r.role.code==='SUPER_ADMIN')||
    !(await soleOwner(tx,user))){
  throw new ForbiddenException('Direct owner authorization is restricted to the sole active Super Admin');
 }
 if(!(await bcrypt.compare(body.ownerPassword,current.passwordHash))){
  throw new UnauthorizedException('Owner password verification failed');
 }
 return reason;
}

export async function recordOwnerDecision(
 tx:Prisma.TransactionClient,user:Principal,body:any,scope:OwnerScope,id:string
){
 const reason=await reauthenticateOwner(tx,user,body);
 await tx.$executeRaw`
  INSERT INTO "R22OwnerAuthorization" ("scope","recordId","actorId","reason")
  VALUES (${scope},${id}::uuid,${user.id}::uuid,${reason})
 `;
 await tx.auditLog.create({data:{
  actorId:user.id,entityType:'OWNER_AUTHORIZATION',entityId:id,
  action:'OWNER_DIRECT_'+scope,
  after:{mode:'OWNER_DIRECT',scope,reason,recordId:id}
 }});
}
