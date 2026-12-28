import {BadRequestException,ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {randomBytes} from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import type {Principal} from './auth';
import {isRetailCentralRoleSet,RETAIL_CENTRAL_PROFILE} from './retail-staff-profile';
import {reauthenticateOwner,soleOwner} from './owner-authorization';

type Tx=Prisma.TransactionClient;
const PREFIX='RETAIL_ROUTINE_EXPENSE:';
export const RETAIL_EXPENSE_SYSTEM_ID='8292586b-22c0-43eb-a001-000000000002';
const SYSTEM_EMAIL='expense-approval-automation@walkify.invalid';
const SYSTEM_NAME='System - owner delegated routine expense approval';

type Policy={
 enabled:boolean;locationId:string;operatorId:string;ownerId:string;
 ownerUpdatedAt:string;authorizedAt:string;reason:string;
 maxPkr:number;dailyPkr:number;categories:string[];
};
type PolicyRow={id:string;version:number;value:Prisma.JsonValue};
function parse(row:PolicyRow|null,locationId:string,allowed:readonly string[]):Policy|null{
 const p=row?.value as unknown as Policy|undefined;
 if(!p||typeof p.enabled!=='boolean'||p.locationId!==locationId||
    typeof p.operatorId!=='string'||typeof p.ownerId!=='string'||
    typeof p.ownerUpdatedAt!=='string'||!Number.isFinite(Date.parse(p.authorizedAt))||
    typeof p.reason!=='string'||!Number.isInteger(p.maxPkr)||p.maxPkr<1||p.maxPkr>1000000||
    !Number.isInteger(p.dailyPkr)||p.dailyPkr<p.maxPkr||p.dailyPkr>10000000||
    !Array.isArray(p.categories)||!p.categories.length||
    new Set(p.categories).size!==p.categories.length||p.categories.some(c=>!allowed.includes(c)))return null;
 return p;
}

export function centralExpenseRole(user:Principal){
 return isRetailCentralRoleSet(user.roles)&&user.locations.length===1;
}

async function operatorAt(tx:Tx,locationId:string){
 const location=await tx.location.findUnique({where:{id:locationId},select:{active:true,type:true}});
 if(!location?.active||location.type!=='WAREHOUSE')return null;
 const users=await tx.user.findMany({
  where:{status:'ACTIVE',locations:{some:{locationId}},
   roles:{some:{role:{code:RETAIL_CENTRAL_PROFILE}}}},
  select:{id:true,name:true,roles:{select:{role:{select:{code:true}}}},locations:{select:{locationId:true}}},
  take:2
 });
 if(users.length!==1)return null;
 const u=users[0];
 return isRetailCentralRoleSet(u.roles.map(r=>r.role.code))&&
  u.locations.length===1&&u.locations[0].locationId===locationId?u:null;
}

export async function centralExpenseAt(tx:Tx,user:Principal,locationId:string){
 return centralExpenseRole(user)&&user.locations[0]===locationId&&
  (await operatorAt(tx,locationId))?.id===user.id;
}

async function systemValid(tx:Tx){
 const u=await tx.user.findUnique({where:{id:RETAIL_EXPENSE_SYSTEM_ID},
  select:{email:true,name:true,status:true,roles:{select:{roleId:true}},locations:{select:{locationId:true}}}});
 return !!u&&u.email===SYSTEM_EMAIL&&u.name===SYSTEM_NAME&&u.status==='DISABLED'&&
  !u.roles.length&&!u.locations.length;
}

async function ownerCurrent(tx:Tx,p:Policy){
 const owner=await tx.user.findUnique({where:{id:p.ownerId},
  select:{id:true,email:true,status:true,updatedAt:true,roles:{select:{role:{select:{code:true}}}}}});
 if(!owner||owner.status!=='ACTIVE'||owner.updatedAt.toISOString()!==p.ownerUpdatedAt)return false;
 return soleOwner(tx,{id:owner.id,email:owner.email,roles:owner.roles.map(r=>r.role.code),locations:[]});
}

export async function expenseDelegationStatus(tx:Tx,locationId:string,allowed:readonly string[]){
 const row=await tx.enterprisePolicy.findUnique({where:{code:PREFIX+locationId}});
 const policy=parse(row,locationId,allowed);
 const operator=await operatorAt(tx,locationId);
 const current=!!policy?.enabled&&operator?.id===policy.operatorId&&
  await ownerCurrent(tx,policy)&&await systemValid(tx);
 return {version:row?.version??0,policy,operator:operator?{id:operator.id,name:operator.name}:null,current};
}

export async function configureExpenseDelegation(tx:Tx,user:Principal,locationId:string,body:any,allowed:readonly string[]){
 if(typeof body?.enabled!=='boolean'||!Number.isInteger(body?.expectedVersion)||body.expectedVersion<0)
  throw new BadRequestException('Valid policy decision and version required');
 const location=await tx.location.findUnique({where:{id:locationId},select:{active:true,type:true}});
 if(!location?.active||location.type!=='WAREHOUSE')throw new ConflictException('Active central warehouse required');
 await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('RETAIL_ROUTINE_EXPENSE_CONFIG'))`;
 const reason=await reauthenticateOwner(tx,user,body);
 const row=await tx.enterprisePolicy.findUnique({where:{code:PREFIX+locationId}});
 if((row?.version??0)!==body.expectedVersion)throw new ConflictException('Approval policy changed; refresh');
 const old=parse(row,locationId,allowed);
 const operator=await operatorAt(tx,locationId);
 if(body.enabled&&!operator)throw new ConflictException('Assign one active Central Operations & Accounts user to this warehouse first');
 if(!body.enabled&&!old)throw new ConflictException('No existing routine expense policy to suspend');
 const maxPkr=body.enabled?body.maxPkr:old!.maxPkr;
 const dailyPkr=body.enabled?body.dailyPkr:old!.dailyPkr;
 const categories=body.enabled?body.categories:old!.categories;
 if(!Number.isInteger(maxPkr)||maxPkr<1||maxPkr>1000000||
    !Number.isInteger(dailyPkr)||dailyPkr<maxPkr||dailyPkr>10000000||
    !Array.isArray(categories)||!categories.length||new Set(categories).size!==categories.length||
    categories.some((c:unknown)=>typeof c!=='string'||!allowed.includes(c)))
  throw new BadRequestException('Choose categories and valid whole PKR transaction and daily approval limits');
 if(body.enabled){
  const existing=await tx.user.findUnique({where:{id:RETAIL_EXPENSE_SYSTEM_ID}});
  if(!existing)await tx.user.create({data:{
   id:RETAIL_EXPENSE_SYSTEM_ID,email:SYSTEM_EMAIL,name:SYSTEM_NAME,status:'DISABLED',
   passwordHash:await bcrypt.hash(randomBytes(48).toString('hex'),12)
  }});
  if(!await systemValid(tx))throw new ConflictException('Disabled system approval identity is not valid');
 }
 const owner=await tx.user.findUniqueOrThrow({where:{id:user.id},select:{updatedAt:true}});
 const policy:Policy={enabled:body.enabled,locationId,operatorId:body.enabled?operator!.id:old!.operatorId,
  ownerId:user.id,ownerUpdatedAt:owner.updatedAt.toISOString(),authorizedAt:new Date().toISOString(),
  reason,maxPkr,dailyPkr,categories};
 const value=policy as unknown as Prisma.InputJsonObject;
 const saved=await tx.enterprisePolicy.upsert({where:{code:PREFIX+locationId},
  create:{code:PREFIX+locationId,description:'Owner-delegated routine petty cash approval',value,updatedById:user.id},
  update:{value,version:{increment:1},updatedById:user.id}});
 await tx.auditLog.create({data:{actorId:user.id,action:'RETAIL_EXPENSE_POLICY_AUTHORIZED',
  entityType:'RetailExpenseApprovalPolicy',entityId:saved.id,
  after:{...policy,version:saved.version}}});
 return {version:saved.version,policy};
}

export async function routineExpenseAuthorization(
 tx:Tx,user:Principal,request:{locationId:string;kind:string;category:string;method:string;amount:Prisma.Decimal},
 allowed:readonly string[]
){
 if(request.kind!=='EXPENSE'||request.method!=='PETTY_CASH'||
    !centralExpenseRole(user)||user.locations[0]!==request.locationId)return null;
 const rows=await tx.$queryRaw<PolicyRow[]>`
  SELECT id,version,value FROM "EnterprisePolicy" WHERE code=${PREFIX+request.locationId} FOR SHARE
 `;
 const row=rows[0]??null;
 const p=parse(row,request.locationId,allowed);
 if(!row||!p?.enabled||p.operatorId!==user.id||!p.categories.includes(request.category)||
    request.amount.gt(p.maxPkr)||!await centralExpenseAt(tx,user,request.locationId)||
    !await ownerCurrent(tx,p)||!await systemValid(tx))return null;

 // Use the existing database's location serialization, so concurrent
 // approvals and postings cannot oversubscribe the delegated cash limits.
 await tx.$executeRaw`SELECT r12_expense_serialize_location(${request.locationId}::uuid)`;
 const [daily]=await tx.$queryRaw<{total:Prisma.Decimal}[]>`
  SELECT COALESCE(SUM(e.amount),0) AS total
  FROM "R12ExpenseDecision" d JOIN "R12ExpenseRequest" e ON e.id=d."requestId"
  WHERE e."locationId"=${request.locationId}::uuid AND d."decidedById"=${RETAIL_EXPENSE_SYSTEM_ID}::uuid
    AND d.decision='APPROVED'
    AND d."createdAt">=(date_trunc('day',CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')
      AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'UTC'
    AND d."createdAt"<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
 `;
 if(new Prisma.Decimal(daily.total).plus(request.amount).gt(p.dailyPkr))return null;
 const [cash]=await tx.$queryRaw<{balance:Prisma.Decimal;committed:Prisma.Decimal}[]>`
  SELECT r12_petty_cash_balance(${request.locationId}::uuid) AS balance,
   COALESCE((SELECT SUM(e.amount) FROM "R12ExpenseRequest" e
    JOIN "R12ExpenseDecision" d ON d."requestId"=e.id AND d.decision='APPROVED'
    LEFT JOIN "R12ExpensePosting" posting ON posting."requestId"=e.id
    WHERE e."locationId"=${request.locationId}::uuid AND posting."requestId" IS NULL
     AND (e.kind='PETTY_CASH_RETURN' OR (e.kind='EXPENSE' AND e.method='PETTY_CASH'))),0) AS committed
 `;
 if(new Prisma.Decimal(cash.balance).lt(new Prisma.Decimal(cash.committed).plus(request.amount)))return null;
 // Never use policy approval to evade an existing additional approval
 // threshold or monthly budget. The original posting SQL still rechecks.
 const budgets=await tx.$queryRaw<{budgetAmount:Prisma.Decimal;approvalThreshold:Prisma.Decimal;spent:Prisma.Decimal;committed:Prisma.Decimal}[]>`
  SELECT b."budgetAmount",b."approvalThreshold",
   COALESCE((SELECT SUM(m."netExpense") FROM "R12ExpenseMonthlyRegister" m
     WHERE m."locationId"=b."locationId" AND m.category=b.category AND m."monthStart"=b."monthStart"),0) AS spent,
   COALESCE((SELECT SUM(e.amount) FROM "R12ExpenseRequest" e
     JOIN "R12ExpenseDecision" d ON d."requestId"=e.id AND d.decision='APPROVED'
     LEFT JOIN "R12ExpensePosting" posting ON posting."requestId"=e.id
     WHERE e."locationId"=b."locationId" AND e.kind='EXPENSE' AND e.category=b.category
      AND posting."requestId" IS NULL),0) AS committed
  FROM "R12ExpenseBudgetRegister" b
  WHERE b."locationId"=${request.locationId}::uuid AND b.category=${request.category}
    AND b."monthStart"=date_trunc('month',CURRENT_TIMESTAMP)::date
 `;
 if(budgets.length>1)return null;
 const budget=budgets[0];
 if(budget&&(request.amount.gt(budget.approvalThreshold)||
    new Prisma.Decimal(budget.spent).plus(budget.committed).plus(request.amount).gt(budget.budgetAmount)))return null;
 return {policyId:row.id,policyVersion:row.version,ownerId:p.ownerId,
  maxPkr:p.maxPkr,dailyPkr:p.dailyPkr,previousDailyApproved:new Prisma.Decimal(daily.total).toFixed(2)};
}
