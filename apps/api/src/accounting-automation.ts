import {BadRequestException,ConflictException,ForbiddenException,HttpException,Logger} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {Db} from './db';
import {randomBytes} from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import {Principal,assertLocation} from './auth';
import {reauthenticateOwner,soleOwner} from './owner-authorization';
import {RUNTIME_POLICY_CODE,withAccountingRuntime,runtimeSetting} from './runtime-configuration';

export const ACCOUNTING_AUTOMATION_CODE='R22_ACCOUNTING_AUTOMATION';
export const AUTOMATION_PREPARER_ID='8292586b-22c0-43eb-a001-000000000001';
const PREPARER_EMAIL='accounting-automation@walkify.invalid';
const ATTEMPT='AccountingAutomationAttempt';
const logger=new Logger('AccountingAutomation');
type Row=Record<string,any>;
type Mode='OFF'|'DRAFTS'|'ROUTINE_POSTING';
type Policy={mode:Mode;ownerId:string;ownerUpdatedAt:string;runtimeVersion:number;authorizedAt:string;reason:string;maxPkr:number;expandedInventory?:boolean};
export type AutomationContext={policy:Policy;version:number;runtimeVersion:number;recovery:boolean;requestedBy?:string};
type Callback=(body:Row,actor:Principal,context:AutomationContext)=>Promise<Row>;
type Decision=(id:string,body:Row,actor:Principal,context:AutomationContext)=>Promise<Row>;

const SIMPLE:Record<string,Record<string,string>>={
 RETAIL_REVENUE:{RETAIL_CASH:'ASSET',RETAIL_CARD_CLEARING:'ASSET',RETAIL_OTHER_CLEARING:'ASSET',RETAIL_SALES:'REVENUE'},
 WHOLESALE_INVOICE:{ACCOUNTS_RECEIVABLE:'ASSET',WHOLESALE_SALES:'REVENUE'},
 RETAIL_COGS:{COST_OF_GOODS_SOLD:'COGS',INVENTORY:'ASSET'},
 WHOLESALE_COGS:{COST_OF_GOODS_SOLD:'COGS',INVENTORY:'ASSET'}
};

const INVENTORY_ROUTINE:Record<string,Record<string,string>>={
 PROCUREMENT_RECEIPT:{INVENTORY:'ASSET',GOODS_RECEIVED_NOT_INVOICED:'LIABILITY'},
 PROCUREMENT_INVOICE:{GOODS_RECEIVED_NOT_INVOICED:'LIABILITY',ACCOUNTS_PAYABLE:'LIABILITY'},
 TRANSFER_DISPATCH:{INVENTORY_IN_TRANSIT:'ASSET',INVENTORY:'ASSET'},
 TRANSFER_RECEIPT:{INVENTORY:'ASSET',INVENTORY_IN_TRANSIT:'ASSET'}
};
const INVENTORY_DEBITS:Record<string,string>={
 PROCUREMENT_RECEIPT:'INVENTORY',PROCUREMENT_INVOICE:'GOODS_RECEIVED_NOT_INVOICED',
 TRANSFER_DISPATCH:'INVENTORY_IN_TRANSIT',TRANSFER_RECEIPT:'INVENTORY'
};

function policyOf(value:unknown):Policy{
 const p=value as Policy;
 if(!p||!['OFF','DRAFTS','ROUTINE_POSTING'].includes(p.mode)||
    typeof p.ownerId!=='string'||typeof p.ownerUpdatedAt!=='string'||
    !Number.isInteger(p.runtimeVersion)||!Number.isFinite(Date.parse(p.authorizedAt))||
    typeof p.reason!=='string'||(p.expandedInventory!==undefined&&typeof p.expandedInventory!=='boolean')||!Number.isInteger(p.maxPkr)||p.maxPkr<1||p.maxPkr>1000000){
  throw new ConflictException('Accounting automation policy is invalid');
 }
 return p;
}

function attemptKey(e:Row){return e.locationId+':'+e.eventType+':'+e.sourceId;}

export function automationError(error:unknown):string{
 if(error instanceof HttpException&&error.getStatus()<500){
  return String(error.message).slice(0,500);
 }
 if(error instanceof Prisma.PrismaClientKnownRequestError){
  const state=String(error.meta?.code??'');
  return 'Database accounting validation failed ('+error.code+(state?' / '+state:'')+'). See backend logs.';
 }
 return 'Accounting processing failed. See backend logs.';
}

export function routineEligible(event:Row,context:AutomationContext):boolean{
 const p=context.policy;
 const rules=SIMPLE[event.eventType]??(p.expandedInventory?INVENTORY_ROUTINE[event.eventType]:undefined);
 if(context.recovery||p.mode!=='ROUTINE_POSTING'||!rules||
    event.actorId===p.ownerId||!event.actorId||
    new Date(event.eventAt).getTime()<Date.parse(p.authorizedAt)||
    event.evidenceState!=='EVIDENCE_PRESENT'||event.periodLocked||
    event.readinessStatus!=='ACCOUNT_MAPPING_REQUIRED')return false;
 try{
  const amount=new Prisma.Decimal(String(event.amount));
  if(!amount.gt(0)||amount.gt(p.maxPkr))return false;
  const maps=JSON.parse(runtimeSetting('R12_ACCOUNTING_ACCOUNT_MAP')??'{}');
  const classes=JSON.parse(runtimeSetting('R12_STATEMENT_ACCOUNT_CLASS_MAP')??'{}');
  const lines:Row[]=event.proposedLines;
  if(!Array.isArray(lines)||lines.length<2)return false;
  const roles=new Set(lines.map(l=>String(l.accountRole)));
  if(roles.size!==lines.length)return false;
  if(event.eventType==='RETAIL_REVENUE'){
   if(!roles.has('RETAIL_SALES')||roles.size<2)return false;
  }else if(roles.size!==2||Object.keys(rules).some(r=>!roles.has(r)))return false;
  return lines.every(l=>{
   const role=String(l.accountRole);
   if(!Object.prototype.hasOwnProperty.call(rules,role))return false;
   const code=maps[event.locationId]?.[role];
   const debit=new Prisma.Decimal(String(l.debit));
   const credit=new Prisma.Decimal(String(l.credit));
   const isDebit=INVENTORY_DEBITS[event.eventType]?role===INVENTORY_DEBITS[event.eventType]:role!=='RETAIL_SALES'&&role!=='WHOLESALE_SALES'&&role!=='INVENTORY';
   return Boolean(code)&&classes[code]===rules[role]&&
    (isDebit?debit.gt(0)&&credit.eq(0):credit.gt(0)&&debit.eq(0));
  });
 }catch{return false;}
}

async function currentOwner(tx:Prisma.TransactionClient,p:Policy):Promise<Principal>{
 const owner=await tx.user.findUnique({where:{id:p.ownerId},include:{roles:{include:{role:true}},locations:true}});
 if(!owner||owner.status!=='ACTIVE'||owner.updatedAt.toISOString()!==p.ownerUpdatedAt){
  throw new ConflictException('Accounting automation owner changed; reauthorize policy');
 }
 const principal={id:owner.id,email:owner.email,roles:owner.roles.map(r=>r.role.code),locations:owner.locations.map(l=>l.locationId)};
 if(!(await soleOwner(tx,principal)))throw new ForbiddenException('Sole owner authorization is no longer valid');
 const preparer=await tx.user.findUnique({where:{id:AUTOMATION_PREPARER_ID},include:{roles:true,locations:true}});
 if(!preparer||preparer.email!==PREPARER_EMAIL||preparer.status!=='DISABLED'||preparer.roles.length||preparer.locations.length){
  throw new ConflictException('Non-login accounting preparation identity unavailable');
 }
 return principal;
}

// Fence every financial write against policy changes, owner changes and runtime configuration.
export async function assertAutomationContext(tx:Prisma.TransactionClient,context:AutomationContext,user:Principal){
 await tx.$executeRaw`LOCK TABLE "User","UserRole","Role" IN SHARE MODE`;
 const runtime=await tx.$queryRaw<Row[]>`
  SELECT "version" FROM "EnterprisePolicy" WHERE "code"=${RUNTIME_POLICY_CODE} FOR SHARE
 `;
 const policy=await tx.$queryRaw<Row[]>`
  SELECT "version","value" FROM "EnterprisePolicy" WHERE "code"=${ACCOUNTING_AUTOMATION_CODE} FOR SHARE
 `;
 if(runtime.length!==1||Number(runtime[0].version)!==context.runtimeVersion||
    policy.length!==1||Number(policy[0].version)!==context.version){
  throw new ConflictException('Accounting policy changed; refresh and retry');
 }
 const p=policyOf(policy[0].value);
 if(p.mode==='OFF'||p.ownerId!==user.id||p.runtimeVersion!==context.runtimeVersion||
    (Object.keys(context.policy) as (keyof Policy)[]).some(k=>p[k]!==context.policy[k])||runtimeSetting('R12_ACCOUNTING_POSTING_ENABLED')!=='true'){
  throw new ConflictException('Accounting automation policy is paused or no longer current');
 }
 await currentOwner(tx,p);
}

export class AccountingAutomation{
 private timer:ReturnType<typeof setInterval>|undefined;
 private running:Promise<unknown>|null=null;
 constructor(private readonly db:Db,private readonly prepare:Callback,private readonly decide:Decision){}

 start(){
  if(this.timer)return;
  this.timer=setInterval(()=>{
   if(this.running)return;
   this.running=this.process().catch(e=>logger.warn('Accounting worker: '+automationError(e))).finally(()=>{this.running=null;});
  },30000);
  this.timer.unref?.();
 }
 async stop(){
  if(this.timer)clearInterval(this.timer);
  this.timer=undefined;
  if(this.running)await this.running;
 }

 async configure(body:Row,user:Principal){
  const mode=body?.mode as Mode;
  const maxPkr=Number(body?.maxPkr);
  if(!['OFF','DRAFTS','ROUTINE_POSTING'].includes(mode)||!Number.isInteger(maxPkr)||maxPkr<1||maxPkr>1000000||
     !Number.isInteger(body?.expectedVersion))throw new BadRequestException('Invalid accounting automation configuration');
  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('R22_ACCOUNTING_AUTOMATION_CONFIG'))`;
   const reason=await reauthenticateOwner(tx,user,body);
   const runtime=await tx.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
   const old=await tx.enterprisePolicy.findUnique({where:{code:ACCOUNTING_AUTOMATION_CODE}});
   if((old?.version??0)!==body.expectedVersion)throw new ConflictException('Automation policy changed; refresh');
   if(!runtime)throw new ConflictException('Import business configuration first');
   if(mode!=='OFF'){
    const values=(runtime.value as Row)?.values;
    if(values?.R12_ACCOUNTING_POSTING_ENABLED!=='true'||!values.R12_ACCOUNTING_CUTOVER_AT||
       !values.R12_ACCOUNTING_ACCOUNT_MAP||!values.R12_STATEMENT_ACCOUNT_CLASS_MAP){
     throw new ConflictException('Complete and authorize accounting setup before automation');
    }
    const inventory=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'}});
    if(!inventory?.enabled)throw new ConflictException('Inventory costing must be active');
    const existing=await tx.user.findUnique({where:{id:AUTOMATION_PREPARER_ID}});
    if(!existing){
     await tx.user.create({data:{id:AUTOMATION_PREPARER_ID,email:PREPARER_EMAIL,name:'System - accounting draft preparation',passwordHash:await bcrypt.hash(randomBytes(48).toString('hex'),12),status:'DISABLED'}});
    }
   }
   const owner=await tx.user.findUniqueOrThrow({where:{id:user.id}});
   const policy:Policy={mode,ownerId:owner.id,ownerUpdatedAt:owner.updatedAt.toISOString(),runtimeVersion:runtime.version,
    authorizedAt:new Date().toISOString(),reason,maxPkr,expandedInventory:mode==='ROUTINE_POSTING'&&body.expandedInventory===true};
   if(mode!=='OFF')await currentOwner(tx,policy);
   const value=policy as unknown as Prisma.InputJsonObject;
   const saved=old?await tx.enterprisePolicy.update({where:{id:old.id},data:{value,updatedById:user.id,version:{increment:1}}}):
    await tx.enterprisePolicy.create({data:{code:ACCOUNTING_AUTOMATION_CODE,description:'Owner-authorized accounting automation',value,updatedById:user.id}});
   await tx.auditLog.create({data:{actorId:user.id,action:'ACCOUNTING_AUTOMATION_POLICY_AUTHORIZED',entityType:'AccountingAutomationPolicy',entityId:saved.id,after:{...policy,version:saved.version}}});
   return {version:saved.version,policy};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:60000});
 }

 async status(user:Principal){
  const row=await this.db.enterprisePolicy.findUnique({where:{code:ACCOUNTING_AUTOMATION_CODE}});
  const runtime=await this.db.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
  const policy=row?policyOf(row.value):null;
  // Only the owner sees global job evidence and configuration.
  const history=await this.db.auditLog.findMany({where:{entityType:ATTEMPT},orderBy:{createdAt:'desc'},take:100,select:{createdAt:true,action:true,after:true}});
  const visible=history.filter(h=>{
   const locationId=(h.after as Row)?.locationId;
   try{assertLocation(user,locationId);return Boolean(locationId);}catch{return false;}
  }).slice(0,30);
  let pauseReason:string|null=null;
  if(policy&&policy.mode!=='OFF'){
   if(runtime?.version!==policy.runtimeVersion||runtimeSetting('R12_ACCOUNTING_POSTING_ENABLED')!=='true')pauseReason='Runtime configuration changed or posting disabled. Reauthorize the policy.';
   else{
    try{await this.db.$transaction(tx=>currentOwner(tx,policy));}
    catch(e){pauseReason=automationError(e);}
   }
  }
  let backlog:Row|null=null;
  const cutover=new Date(runtimeSetting('R12_ACCOUNTING_CUTOVER_AT')??'');
  if(Number.isFinite(cutover.getTime())){
   try{
    const records=await this.db.$queryRaw<Row[]>`
     WITH pending AS (
      SELECT DISTINCT e."locationId",e."eventType",e."sourceId",e."eventAt",e."evidenceState",e."readinessStatus"
      FROM "R12AccountingReadiness" e JOIN "Location" l ON l.id=e."locationId" AND l.active
      WHERE e."eventAt">=${cutover} AND e."eventAt"<=CURRENT_TIMESTAMP
       AND (${user.roles.includes('SUPER_ADMIN')} OR e."locationId"::text=ANY(${user.locations}::text[]))
       AND left(e."eventType",8)<>'PAYROLL_'
       AND NOT EXISTS(SELECT 1 FROM "R12AccountingReviewRegister" r WHERE r."locationId"=e."locationId" AND r."eventType"=e."eventType"
        AND r."sourceId"=e."sourceId" AND r.status='POSTED')
     )
     SELECT COUNT(*)::text AS "unposted",
      COUNT(*) FILTER(WHERE NOT EXISTS(SELECT 1 FROM "R12AccountingReviewRegister" r WHERE r."locationId"=p."locationId" AND r."eventType"=p."eventType" AND r."sourceId"=p."sourceId"))::text AS "noReview",
      COUNT(*) FILTER(WHERE p."evidenceState"<>'EVIDENCE_PRESENT' OR p."readinessStatus"<>'ACCOUNT_MAPPING_REQUIRED')::text AS "otherReadiness",
      MIN(p."eventAt") AS "oldest" FROM pending p
    `;
    backlog=records[0]??null;
   }catch(e){logger.warn('Accounting continuity summary unavailable: '+automationError(e));}
  }
  return {backlog,version:row?.version??0,mode:policy?.mode??'OFF',maxPkr:policy?.maxPkr??100000,
   authorizedAt:policy?.authorizedAt??null,pauseReason,canConfigure:await soleOwner(this.db,user),
   expandedInventory:policy?.expandedInventory===true,routineTypes:[...Object.keys(SIMPLE),...(policy?.expandedInventory?Object.keys(INVENTORY_ROUTINE):[])],history:visible};
 }

 async recover(body:Row,user:Principal){
  const locationId=String(body?.locationId??'');
  const from=String(body?.from??'');
  const until=String(body?.until??'');
  const valid=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
  if(!/^[0-9a-f-]{36}$/i.test(locationId)||!valid(from)||!valid(until)||Date.parse(until)<=Date.parse(from)||Date.parse(until)-Date.parse(from)>366*86400000){
   throw new BadRequestException('Valid location and reporting dates required');
  }
  assertLocation(user,locationId);
  return this.process({locationId,from,until,requestedBy:user.id});
 }

 private async record(e:Row,actor:Principal,action:string,message:string,reviewId?:string,requestedBy?:string){
  await this.db.auditLog.create({data:{actorId:actor.id,entityType:ATTEMPT,entityId:attemptKey(e),action,
   after:{locationId:String(e.locationId),eventType:String(e.eventType),sourceId:String(e.sourceId),reference:String(e.reference??''),message,reviewId:reviewId??null,requestedBy:requestedBy??null}}});
 }

 private async process(recovery?:{locationId:string;from:string;until:string;requestedBy:string}){
  return withAccountingRuntime(this.db,async runtimeVersion=>{
   const row=await this.db.enterprisePolicy.findUnique({where:{code:ACCOUNTING_AUTOMATION_CODE}});
   if(!row||policyOf(row.value).mode==='OFF'){
    if(recovery)throw new ConflictException('Enable automatic draft preparation first');
    return {processed:0,results:[]};
   }
   const policy=policyOf(row.value);
   if(policy.runtimeVersion!==runtimeVersion||runtimeSetting('R12_ACCOUNTING_POSTING_ENABLED')!=='true'){
    if(recovery)throw new ConflictException('Accounting configuration changed; reauthorize automation');
    return {processed:0,results:[]};
   }
   const actor=await this.db.$transaction(tx=>currentOwner(tx,policy));
   const context:AutomationContext={policy,version:row.version,runtimeVersion,recovery:Boolean(recovery),requestedBy:recovery?.requestedBy};
   const date=new Date();
   const currentMonth=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1));
   const until=recovery?.until??new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,1)).toISOString().slice(0,10);
   const cutover=new Date(runtimeSetting('R12_ACCOUNTING_CUTOVER_AT')??'');
   if(!Number.isFinite(cutover.getTime()))throw new ConflictException('Accounting cutover unavailable');
   const from=recovery?.from??cutover.toISOString().slice(0,10);
   const candidates=await this.db.$queryRaw<Row[]>`
    SELECT DISTINCT e."locationId",e."eventType",e."sourceId",e."eventAt",e."reference"
    FROM "R12AccountingReadiness" e
    JOIN "Location" l ON l.id=e."locationId" AND l.active
    WHERE e."eventAt">=${from}::date AND e."eventAt"<${until}::date
      AND e."eventAt">=${cutover} AND e."eventAt"<=CURRENT_TIMESTAMP
      AND (${recovery?.locationId??null}::uuid IS NULL OR e."locationId"=${recovery?.locationId??null}::uuid)
      AND e."evidenceState"='EVIDENCE_PRESENT' AND e."readinessStatus"='ACCOUNT_MAPPING_REQUIRED'
      AND left(e."eventType",8)<>'PAYROLL_'
      AND (
       NOT EXISTS (SELECT 1 FROM "R12AccountingReviewRegister" r WHERE r."locationId"=e."locationId" AND r."eventType"=e."eventType" AND r."sourceId"=e."sourceId")
       OR (${!recovery&&policy.mode==='ROUTINE_POSTING'} AND e."eventAt">=${currentMonth} AND e."eventAt">=${new Date(policy.authorizedAt)}
        AND (e."eventType" IN ('RETAIL_REVENUE','RETAIL_COGS','WHOLESALE_INVOICE','WHOLESALE_COGS') OR (${policy.expandedInventory===true} AND e."eventType" IN ('PROCUREMENT_RECEIPT','PROCUREMENT_INVOICE','TRANSFER_DISPATCH','TRANSFER_RECEIPT')))
        AND e."actorId"<>${policy.ownerId}::uuid AND e."amount"<=${policy.maxPkr}
        AND EXISTS (SELECT 1 FROM "R12AccountingReviewRegister" r WHERE r."locationId"=e."locationId" AND r."eventType"=e."eventType" AND r."sourceId"=e."sourceId" AND r."status"='PENDING' AND r."preparedById"=${AUTOMATION_PREPARER_ID}::uuid))
      )
      AND (${Boolean(recovery)} OR NOT EXISTS (
       SELECT 1 FROM "AuditLog" a WHERE a."entityType"=${ATTEMPT}
       AND a."entityId"=e."locationId"::text||':'||e."eventType"||':'||e."sourceId"::text
       AND (a."createdAt">CURRENT_TIMESTAMP-interval '10 minutes' OR a."action"='ACCOUNTING_AUTOMATION_REVIEW_REQUIRED')
      ))
    ORDER BY e."eventAt",e."locationId",e."eventType",e."sourceId" LIMIT 6
   `;
   const results:Row[]=[];
   for(const event of candidates){
    let reviewId:string|undefined;
    // Prior-month events are recoverable drafts, never newly auto-posted.
    const eventContext={...context,recovery:context.recovery||new Date(event.eventAt)<currentMonth};
    try{
     const review=await this.prepare({...event,note:'System-generated accounting draft under authorized automation policy v'+context.version},actor,eventContext);
     reviewId=String(review.id);
     let result:Row={...event,reviewId,status:review.status==='POSTED'?'ALREADY_POSTED':'PREPARED'};
     if(!eventContext.recovery&&policy.mode==='ROUTINE_POSTING'&&review.preparedById===AUTOMATION_PREPARER_ID&&review.status!=='POSTED'){
      const live=await this.db.$queryRaw<Row[]>`SELECT * FROM "R12AccountingReadiness" WHERE "locationId"=${event.locationId}::uuid AND "eventType"=${event.eventType} AND "sourceId"=${event.sourceId}::uuid`;
      if(live.length===1&&routineEligible(live[0],context)){
       const decision=await this.decide(reviewId,{decision:'POSTED',note:'AUTOMATED ROUTINE POSTING under owner-authorized policy v'+context.version+'; '+policy.reason},actor,context);
       result={...result,status:'POSTED',journalId:decision.journalId};
      }else{result={...result,status:'REVIEW_REQUIRED'};}
     }
     await this.record(event,actor,'ACCOUNTING_AUTOMATION_'+result.status,result.status==='POSTED'?'Journal posted under approved routine policy':'Review prepared or already exists; independent approval retained',reviewId,context.requestedBy);
     results.push(result);
    }catch(e){
     let message=automationError(e);
     try{
      const existing=await this.db.$queryRaw<Row[]>`
       SELECT "id","status","journalId" FROM "R12AccountingReviewRegister"
       WHERE "locationId"=${event.locationId}::uuid AND "eventType"=${event.eventType} AND "sourceId"=${event.sourceId}::uuid
       AND "status" IN ('PENDING','POSTED') ORDER BY "createdAt" DESC LIMIT 1
      `;
      if(existing[0]?.status==='POSTED'){
       results.push({...event,status:'ALREADY_POSTED',reviewId:existing[0].id,journalId:existing[0].journalId});
       continue;
      }
      if(existing[0]){
       reviewId=String(existing[0].id);
       message='A review already exists; no duplicate created. '+message;
      }
     }catch{/* Preserve original processing error if status lookup fails. */}
     logger.warn('Accounting event '+attemptKey(event)+': '+message);
     if(e instanceof Prisma.PrismaClientKnownRequestError)logger.error('Prisma '+e.code+' database detail: '+String(e.meta?.message??'').slice(0,800));
     try{await this.record(event,actor,'ACCOUNTING_AUTOMATION_FAILED',message,reviewId,context.requestedBy);}catch(logError){logger.error('Could not record automation attempt: '+automationError(logError));}
     results.push({...event,status:'FAILED',reviewId,message});
    }
   }
   return {processed:results.length,results};
  });
 }
}
