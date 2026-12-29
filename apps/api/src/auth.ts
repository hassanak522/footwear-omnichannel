import { Header, BadRequestException, HttpException, Body, Controller, Get, Injectable, Post, UnauthorizedException, UseGuards, ExecutionContext, CanActivate, SetMetadata, ForbiddenException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AuthGuard } from '@nestjs/passport';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, ExtractJwt } from 'passport-jwt';
import { IsIn, IsOptional, MaxLength, IsEmail, IsString, MinLength } from 'class-validator';
import * as bcrypt from 'bcryptjs';
import { createHmac, timingSafeEqual } from 'crypto';
import { Db } from './db';
import { RETAIL_CENTRAL_PROFILE, isRetailCentralRoleSet, canRetailCentralAccess } from './retail-staff-profile';

// R10_3D37_CREDENTIAL_BOUND_SESSION

function credentialVersion(
 userId:string,
 passwordHash:string
):string{
 const secret=process.env.JWT_SECRET;

 if(!secret){
  throw new Error('JWT_SECRET is not configured');
 }

 return createHmac('sha256',secret)
  .update('royal-step:credential-version:v1:')
  .update(userId)
  .update(':')
  .update(passwordHash)
  .digest('hex');
}

function credentialVersionMatches(
 supplied:unknown,
 expected:string
):boolean{
 if(typeof supplied!=='string'){
  return false;
 }

 if(!/^[a-f0-9]{64}$/.test(supplied)){
  return false;
 }

 return timingSafeEqual(
  Buffer.from(supplied,'hex'),
  Buffer.from(expected,'hex')
 );
}
class PasswordAction {
 @IsEmail() @MaxLength(320) email!:string;
 @IsIn(['change','code','recover']) action!:'change'|'code'|'recover';
 @IsString() @MinLength(1) @MaxLength(1024) proof!:string;
 @IsOptional() @IsString() @MaxLength(72) replacement?:string;
}

// A private backup code is valid for exactly one credential version.
function backupCode(id:string,email:string,hash:string){
 const secret=process.env.JWT_SECRET;
 if(!secret)throw new Error('JWT_SECRET is not configured');
 return createHmac('sha256',secret).update(JSON.stringify(['walkify.erp.recovery.v1',id,email,hash])).digest('hex');
}

export class LoginDto { @IsEmail() email!:string; @IsString() @MinLength(1) password!:string; }
@Injectable()
export class AuthService {
 constructor(private db:Db,private jwt:JwtService){}
 private readonly passwordAttempts=new Map<string,{until:number;count:number}>();
 async passwordAction(dto:PasswordAction){
  const email=dto.email.trim().toLowerCase();
  const now=Date.now();
  for(const [key,item] of this.passwordAttempts)if(item.until<=now)this.passwordAttempts.delete(key);
  const entry=this.passwordAttempts.get(email)??{until:now+300000,count:0};
  if(entry.count>=8||this.passwordAttempts.size>=5000)throw new HttpException('Try again later',429);
  entry.count++;
  this.passwordAttempts.set(email,entry);
  const user=await this.db.user.findUnique({where:{email},include:{roles:{include:{role:true}}}});
  const valid=user&&user.status==='ACTIVE'&&user.roles.length>0&&user.id!=='8292586b-22c0-43eb-a001-000000000001';
  const denied=()=>new UnauthorizedException('Unable to verify account');
  const owner=email==='admin@walkify.pk'&&user?.roles.some(link=>link.role.code==='SUPER_ADMIN');
  if(dto.action!=='change'&&!owner)throw denied();
  if(dto.action==='recover'){
   if(!user||!valid||!credentialVersionMatches(dto.proof.trim().toLowerCase(),backupCode(user.id,email,user.passwordHash)))throw denied();
  }else{
   const hash=user&&valid?user.passwordHash:'$2a$12$GWKU8H77KuEX8kZwjAsUseXi0MKCm4Dfq1vtIJ19V6.bEyVYhZb2.';
   const verified=await bcrypt.compare(dto.proof,hash);
   if(!verified||!valid||!user||Buffer.byteLength(dto.proof,'utf8')>72)throw denied();
  }
  if(!user)throw denied();
  if(dto.action==='code'){
   await this.db.auditLog.create({data:{actorId:user.id,entityType:'User',entityId:user.id,action:'ERP_RECOVERY_CODE_VIEWED'}});
   this.passwordAttempts.delete(email);
   return {code:backupCode(user.id,email,user.passwordHash)};
  }
  const password=dto.replacement;
  if(!password||password.trim().length<12||Buffer.byteLength(password,'utf8')>72||
    await bcrypt.compare(password,user.passwordHash)){
   throw new BadRequestException('Choose a different password of at least 12 characters and at most 72 UTF-8 bytes.');
  }
  const passwordHash=await bcrypt.hash(password,12);
  await this.db.$transaction(async tx=>{
   const changed=await tx.user.updateMany({
    where:{id:user.id,email,status:'ACTIVE',passwordHash:user.passwordHash,roles:{some:dto.action==='recover'?{role:{code:'SUPER_ADMIN'}}:{}}},
    data:{passwordHash}
   });
   if(changed.count!==1)throw denied();
   await tx.auditLog.create({data:{actorId:user.id,entityType:'User',entityId:user.id,
    action:dto.action==='recover'?'ERP_PASSWORD_RECOVERED':'ERP_PASSWORD_CHANGED'}});
  });
  this.passwordAttempts.delete(email);
  return {changed:true};
 }
 async login(dto:LoginDto){
  const user=await this.db.user.findUnique({where:{email:dto.email.trim().toLowerCase()},include:{roles:{include:{role:true}},locations:true}});
  if(!user || user.id==='8292586b-22c0-43eb-a001-000000000001' || user.status!=='ACTIVE' ||
     !(await bcrypt.compare(dto.password,user.passwordHash))){
   throw new UnauthorizedException('Invalid credentials');
  }

  if(!user.roles.length){
   throw new UnauthorizedException('Invalid credentials');
  }
  return {
   accessToken:await this.jwt.signAsync({
    sub:user.id,
    cv:credentialVersion(user.id,user.passwordHash)
   }),
   tokenType:'Bearer',
   expiresIn:'1h'
  };
 }
}
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy){
 constructor(private db:Db){super({jwtFromRequest:ExtractJwt.fromAuthHeaderAsBearerToken(),ignoreExpiration:false,algorithms:['HS256'],secretOrKey:process.env.JWT_SECRET!});}
 async validate(payload:{sub:string;cv?:string}){
  if(!payload || typeof payload.sub!=='string' ||
     !payload.sub.trim()){
   throw new UnauthorizedException();
  }
  const user=await this.db.user.findUnique({where:{id:payload.sub},include:{roles:{include:{role:true}},locations:true}});
  if(!user || user.id==='8292586b-22c0-43eb-a001-000000000001' || user.status!=='ACTIVE'){
   throw new UnauthorizedException();
  }

  if(!user.roles.length){
   throw new UnauthorizedException();
  }

  if(!credentialVersionMatches(
   payload.cv,
   credentialVersion(user.id,user.passwordHash)
  )){
   throw new UnauthorizedException(
    'Session expired. Please sign in again.'
   );
  }
  const roles=user.roles.map(r=>r.role.code);
  const locations=user.locations.map(l=>l.locationId);
  // The combined profile cannot inherit a branch, inactive or multiple locations.
  if(roles.includes(RETAIL_CENTRAL_PROFILE)){
   if(!isRetailCentralRoleSet(roles)||locations.length!==1){
    throw new ForbiddenException('Invalid central operations account assignment');
   }
   const assigned=await this.db.location.findUnique({where:{id:locations[0]},select:{active:true,type:true}});
   if(!assigned?.active||assigned.type!=='WAREHOUSE'){
    throw new ForbiddenException('Central operations requires one active warehouse');
   }
  }
  return {id:user.id,email:user.email,roles,locations};
 }
}
export type Principal={id:string;email:string;roles:string[];locations:string[]};
export const CurrentUser=createParamDecorator((_data:unknown,ctx:ExecutionContext):Principal=>ctx.switchToHttp().getRequest().user);
export const Roles=(...roles:string[])=>SetMetadata('roles',roles);
const RETAIL_CENTRAL_READ='walkifyRetailCentralRead';
export const RetailCentralRead=()=>SetMetadata(RETAIL_CENTRAL_READ,true);
function canRetailCentralRead(ctx:ExecutionContext,reflector:Reflector,user:Principal,required:string[]|undefined){
 return isRetailCentralRoleSet(user.roles)&&user.locations.length===1&&
  !required?.length&&ctx.switchToHttp().getRequest().method==='GET'&&
  reflector.get<boolean>(RETAIL_CENTRAL_READ,ctx.getHandler())===true;
}
@Injectable()
export class RolesGuard implements CanActivate {
 constructor(private reflector:Reflector){}
 canActivate(ctx:ExecutionContext){
  const required=this.reflector.getAllAndOverride<string[]>('roles',[ctx.getHandler(),ctx.getClass()]);
  const user=ctx.switchToHttp().getRequest().user as Principal;

  // ERP-APR-01A: only the explicitly provisioned exact retail profile
  // receives the union of its named, server-authorized responsibilities.
  if(user?.roles.includes(RETAIL_CENTRAL_PROFILE)){
   if(!canRetailCentralAccess(user.roles,user.locations,required)&&!canRetailCentralRead(ctx,this.reflector,user,required)){
    throw new ForbiddenException('Endpoint is not authorized for the retail central account');
   }
   return true;
  }

  // R11_E6_FINANCE_AUTHORIZATION_BOUNDARY
  //
  // Finance accounts must receive explicit endpoint
  // authorization. Administrative location assignment
  // does not confer operational privileges.

  const financeAccount=user?.roles.some(role=>
   role==='FINANCE_OFFICER'||
   role==='FINANCE_MANAGER'
  )??false;

  if(financeAccount){

   const financeAuthorized=required?.some(role=>
    (
     role==='FINANCE_OFFICER'||
     role==='FINANCE_MANAGER'
    )&&user.roles.includes(role)
   )??false;

   if(!financeAuthorized){
    throw new ForbiddenException(
     'Endpoint is not authorized for dedicated finance accounts'
    );
   }
  }

  if(!required?.length)return true;

  if(
   !user||
   !required.some(role=>user.roles.includes(role))
  ){
   throw new ForbiddenException();
  }

  return true;
 }
}
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt'){

 async canActivate(ctx:ExecutionContext):Promise<boolean>{

  const authenticated=await super.canActivate(ctx);

  if(!authenticated){
   return false;
  }

  const request=ctx.switchToHttp().getRequest();
  const user=request.user as Principal;

  if(user?.roles.includes(RETAIL_CENTRAL_PROFILE)){
   if(!isRetailCentralRoleSet(user.roles)||user.locations.length!==1){
    throw new ForbiddenException('Invalid retail central account assignment');
   }
   if(ctx.getClass()===AuthController&&
      ctx.getHandler()===AuthController.prototype.session){
    return true;
   }
   const reflector=new Reflector();
   const required=reflector.getAllAndOverride<string[]>(
    'roles',[ctx.getHandler(),ctx.getClass()]
   );
   if(!canRetailCentralAccess(user.roles,user.locations,required)&&!canRetailCentralRead(ctx,reflector,user,required)){
    throw new ForbiddenException('Explicit retail central endpoint authorization required');
   }
   return true;
  }

  const financeAccount=user?.roles.some(role=>
   role==='FINANCE_OFFICER'||
   role==='FINANCE_MANAGER'
  )??false;

  // R13E_DEDICATED_EMPLOYEE_AUTHORIZATION
  const employeeAccount=user?.roles.includes('EMPLOYEE')??false;

  if(employeeAccount){

   if(user.roles.length!==1){
    throw new ForbiddenException(
     'Mixed employee account privileges are prohibited'
    );
   }

   if(
    ctx.getClass()===AuthController&&
    ctx.getHandler()===AuthController.prototype.session
   ){
    return true;
   }

   const employeeRequired=
    new Reflector().getAllAndOverride<string[]>(
     'roles',
     [ctx.getHandler(),ctx.getClass()]
    );

   if(
    (
 ctx.getClass().name !== 'HrEmployeeSelfServiceController' &&
 !(
  ctx.getClass().name === 'HrPerformanceController' &&
  ['workspace','acknowledge','requestCorrection','acknowledgeCorrection'].includes(ctx.getHandler().name)
 )
)||
    !employeeRequired?.includes('EMPLOYEE')
   ){
    throw new ForbiddenException(
     'Dedicated employee endpoint authorization required'
    );
   }

   return true;
  }

  // R12_DEDICATED_ENTERPRISE_AUTHORIZATION
  const enterpriseRoles=[
   'WHOLESALE_MANAGER',
   'WHOLESALE_OFFICER',
   'PROCUREMENT_MANAGER',
   'PROCUREMENT_OFFICER',
   'EXPENSE_OFFICER',
   'HR_MANAGER',
   'HR_OFFICER',
      'PAYROLL_MANAGER','PAYROLL_OFFICER'
];

  const enterpriseAccount=user?.roles.some(
   role=>enterpriseRoles.includes(role)
  )??false;

  if(enterpriseAccount){

   // R12: dedicated operational accounts must have
   // exactly one role and cannot inherit unrelated privileges.
   if(user.roles.length!==1){
    throw new ForbiddenException(
     'Mixed enterprise account privileges are prohibited'
    );
   }

   if(
    ctx.getClass()===AuthController&&
    ctx.getHandler()===AuthController.prototype.session
   ){
    return true;
   }

   const enterpriseRequired=
    new Reflector().getAllAndOverride<string[]>(
     'roles',
     [ctx.getHandler(),ctx.getClass()]
    );

   const enterpriseAuthorized=
    enterpriseRequired?.some(role=>
     enterpriseRoles.includes(role)&&
     user.roles.includes(role)
    )??false;

   if(!enterpriseAuthorized){
    throw new ForbiddenException(
     'Dedicated enterprise endpoint authorization required'
    );
   }
  }

  if(!financeAccount){
   return true;
  }

  // Permit the authenticated identity endpoint.
  // The route handler and controller must both match.

  if(
   ctx.getClass()===AuthController&&
   ctx.getHandler()===AuthController.prototype.session
  ){
   return true;
  }

  const required=
   new Reflector().getAllAndOverride<string[]>(
    'roles',
    [ctx.getHandler(),ctx.getClass()]
   );

  const explicitlyAuthorized=required?.some(role=>
   (
    role==='FINANCE_OFFICER'||
    role==='FINANCE_MANAGER'
   )&&user.roles.includes(role)
  )??false;

  if(!explicitlyAuthorized){
   throw new ForbiddenException(
    'Dedicated finance endpoint authorization required'
   );
  }

  return true;
 }
}
@Controller('auth') export class AuthController { constructor(private auth:AuthService){} @Post('password') @Header('Cache-Control','no-store') password(@Body() dto:PasswordAction){return this.auth.passwordAction(dto);}
 @Post('login') login(@Body() dto:LoginDto){return this.auth.login(dto);} @Get('session') @UseGuards(JwtAuthGuard) session(@CurrentUser() user:Principal){return {
 authenticated:true,
 userId:user.id,
 roles:user.roles,
 locations:user.locations
};} }
export function assertLocation(user:Principal, locationId:string){if(!user.roles.includes('SUPER_ADMIN') && !user.locations.includes(locationId))throw new ForbiddenException('Location not assigned');}
