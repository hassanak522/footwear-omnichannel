import {clientRegister,withOpenings} from './opening-khata';
import {financeItems} from './finance-items';
import {compareBooks} from './simple-finance';
import {simpleFinanceSnapshot,overdueRegister} from './business-overview';
import {Header} from '@nestjs/common';
import {runtimeSetting} from './runtime-configuration';
import {financialReadiness,financialCutover,recordFinancialOwnerDecision,requireReference,assertHistoricalCaseEligible} from './financial-completion-release';
import {reauthenticateOwner,soleOwner} from './owner-authorization';
import {
 RETAIL_EXPENSE_SYSTEM_ID,centralExpenseRole,centralExpenseAt,
 expenseDelegationStatus,configureExpenseDelegation,routineExpenseAuthorization
} from './retail-expense-approval';
import {
 AccountingAutomation,AUTOMATION_PREPARER_ID,AutomationContext,
 assertAutomationContext,routineEligible,automationError
} from './accounting-automation';
import {
 isPayrollAccountingEvent
} from './hr-payroll-accounting-mapping';

import {
 assertPayrollOperationEnabled
} from './hr-payroll-activation-controls';

import {
 BadRequestException,
 Body,
 ConflictException,
 Controller,
 ForbiddenException,
 Get,
 Param,
 Post,
 Query,
 UseGuards
} from '@nestjs/common';

import {Prisma} from '@prisma/client';
import {randomUUID} from 'node:crypto';
import {Db} from './db';

import {
 CurrentUser,
 JwtAuthGuard,
 Principal,
 Roles,
 RolesGuard,
 assertLocation
} from './auth';

const REQUEST_ROLES=[
 'SUPER_ADMIN',
 'FINANCE_MANAGER',
 'FINANCE_OFFICER',
 'BRANCH_MANAGER',
 'WAREHOUSE_MANAGER'
];

const APPROVAL_ROLES=[
 'SUPER_ADMIN',
 'FINANCE_MANAGER'
];

const POSTING_ROLES=[
 'SUPER_ADMIN',
 'FINANCE_MANAGER',
 'FINANCE_OFFICER'
];

// APR-05: ordinary warehouse evidence only. No payroll, historical opening,
// retail return, online or inventory-adjustment authorization is delegated.
const CENTRAL_ACCOUNTING_EVENTS=[
 'PROCUREMENT_RECEIPT','PROCUREMENT_INVOICE',
 'WHOLESALE_INVOICE','WHOLESALE_COGS','WHOLESALE_PAYMENT',
 'OPERATING_EXPENSE','DIRECT_SUPPLIER_SETTLEMENT','LANDED_COST_SETTLEMENT'
];
async function centralAccountingOwner(tx:Prisma.TransactionClient,user:Principal,locationId:string){
 if(!await centralExpenseAt(tx,user,locationId))throw new ForbiddenException('Assigned single central operations account required');
 const owners=await tx.user.findMany({
  where:{status:'ACTIVE',roles:{some:{role:{code:'SUPER_ADMIN'}}}},
  select:{id:true},take:2
 });
 if(owners.length!==1)throw new ForbiddenException('One active owner required for delegated accounting preparation');
 return owners[0].id;
}

const CATEGORIES=[
 'RENT',
 'UTILITIES',
 'TRANSPORT',
 'MAINTENANCE',
 'OFFICE_SUPPLIES',
 'MARKETING',
 'PACKAGING',
 'STAFF_WELFARE',
 'PROFESSIONAL_SERVICES',
 'COMMUNICATION',
 'OTHER'
];

type Row=Record<string,any>;

function uuid(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException('Invalid identifier');
 }

 return value.toLowerCase();

}

function field(
 value:unknown,
 min:number,
 max:number,
 label:string
):string{

 if(typeof value!=='string'){
  throw new BadRequestException(label+' is required');
 }

 const result=value.trim();

 if(result.length<min||result.length>max){
  throw new BadRequestException('Invalid '+label);
 }

 return result;

}

function money(
 value:unknown,
 allowZero=false
):Prisma.Decimal{

 if(
  typeof value!=='string'||
  !/^\d{1,10}(\.\d{1,2})?$/.test(value)
 ){
  throw new BadRequestException('Invalid amount');
 }

 const result=new Prisma.Decimal(value);

 if(result.lt(0)||(!allowZero&&result.eq(0))){
  throw new BadRequestException('Invalid amount');
 }

 return result;

}

function hasRole(user:Principal,roles:string[]){
 return user.roles.some(role=>roles.includes(role));
}

function requireRole(user:Principal,roles:string[]){

 if(!hasRole(user,roles)){
  throw new ForbiddenException('Insufficient expense permissions');
 }

}

function assertEnabled(){

 if(runtimeSetting('R12_EXPENSE_EXECUTION_ENABLED')!=='true'){
  throw new ConflictException('Expense execution is disabled');
 }

}

function jsonSafe(value:any):any{

 if(typeof value==='bigint')return value.toString();

 if(Prisma.Decimal.isDecimal(value))return value.toString();

 if(value instanceof Date)return value.toISOString();

 if(Array.isArray(value))return value.map(jsonSafe);

 if(value&&typeof value==='object'){

  return Object.fromEntries(
   Object.entries(value).map(
    ([key,item])=>[key,jsonSafe(item)]
   )
  );

 }

 return value;

}

async function lockOperation(
 tx:Prisma.TransactionClient,
 operationId:string,
 actorId:string,
 allowCancelled=false
){

 await tx.$executeRaw`
  SELECT pg_advisory_xact_lock(
   hashtext(${'r12-expense:'+operationId})
  )
 `;

 const rows=await tx.$queryRaw<Row[]>`

  INSERT INTO "R12ExpenseOperationGate"(
   "operationId","actorId","revision"
  )

  VALUES(
   ${operationId}::uuid,
   ${actorId}::uuid,
   0
  )

  ON CONFLICT ("operationId")

  DO UPDATE SET
   "revision"=
    "R12ExpenseOperationGate"."revision"+1

  RETURNING *

 `;

 if(rows[0].actorId!==actorId){
  throw new ForbiddenException(
   'Operation belongs to another financial actor'
  );
 }

 if(rows[0].cancelled&&!allowCancelled){
  throw new ConflictException(
   'Financial operation was permanently cancelled'
  );
 }

}

async function findExpenseOperation(
 tx:Prisma.TransactionClient,
 operationId:string
){

 return tx.$queryRaw<Row[]>`

  SELECT
   "requestedById" AS "actorId",
   'REQUEST' AS "kind"
  FROM "R12ExpenseRequest"
  WHERE "requestId"=${operationId}::uuid

  UNION ALL

  SELECT "decidedById",'DECISION'
  FROM "R12ExpenseDecision"
  WHERE "operationId"=${operationId}::uuid

  UNION ALL

  SELECT "postedById",'POSTING'
  FROM "R12ExpensePosting"
  WHERE "operationId"=${operationId}::uuid

  UNION ALL

  SELECT "countedById",'CASH_COUNT'
  FROM "R12PettyCashCount"
  WHERE "requestId"=${operationId}::uuid

  UNION ALL

  SELECT "requestedById",'GOVERNANCE_REQUEST'
  FROM "R12ExpenseGovernanceRequest"
  WHERE "operationId"=${operationId}::uuid

  UNION ALL

  SELECT "actorId",'GOVERNANCE_ACTION'
  FROM "R12ExpenseGovernanceAction"
  WHERE "operationId"=${operationId}::uuid

  UNION ALL

  SELECT "approvedById",'SECOND_APPROVAL'
  FROM "R12ExpenseSecondApproval"
  WHERE "operationId"=${operationId}::uuid

 `;

}

async function audit(
 tx:Prisma.TransactionClient,
 user:Principal,
 action:string,
 entityType:string,
 entityId:string,
 evidence:Prisma.InputJsonObject
){

 await tx.auditLog.create({
  data:{
   actorId:user.id,
   action,
   entityType,
   entityId,
   after:evidence
  }
 });

}

async function activeLocation(
 tx:Prisma.TransactionClient,
 user:Principal,
 locationId:string
){

 assertLocation(user,locationId);

 const location=await tx.location.findUnique({
  where:{id:locationId},
  select:{
   id:true,
   code:true,
   name:true,
   active:true
  }
 });

 if(!location||!location.active){
  throw new BadRequestException('Active location required');
 }

 return location;

}

async function expenseRequest(
 tx:Prisma.TransactionClient,
 user:Principal,
 requestId:string
){

 const rows=await tx.$queryRaw<Row[]>`
  SELECT *
  FROM "R12ExpenseRequest"
  WHERE "id"=${requestId}::uuid
  FOR UPDATE
 `;

 if(!rows.length){
  throw new BadRequestException('Expense request not found');
 }

 assertLocation(user,rows[0].locationId);

 return rows[0];

}


function r12AccountingEnabled(){

 return runtimeSetting('R12_ACCOUNTING_POSTING_ENABLED')==='true';

}

function r12AccountingCutover():Date{

 const raw=runtimeSetting('R12_ACCOUNTING_CUTOVER_AT')??'';

 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw)){

  throw new ConflictException(
   'Approved UTC accounting cutover is not configured'
  );

 }

 const result=new Date(raw);

 if(
  !Number.isFinite(result.getTime())||
  result.toISOString()!==raw||
  result.getTime()>Date.now()
 ){

  throw new ConflictException(
   'Invalid or future accounting cutover'
  );

 }

 return result;

}

function r12AccountMap(
 locationId:string,
 lines:Row[]
):Record<string,string>{

 const raw=runtimeSetting('R12_ACCOUNTING_ACCOUNT_MAP');

 if(!raw){

  throw new ConflictException(
   'Finance-approved account mapping is not configured'
  );

 }

 let configuration:any;

 try{

  configuration=JSON.parse(raw);

 }catch{

  throw new ConflictException(
   'Accounting account mapping configuration is invalid'
  );

 }

 const locationMap=configuration?.[locationId];

 if(
  !locationMap||
  typeof locationMap!=='object'||
  Array.isArray(locationMap)
 ){

  throw new ConflictException(
   'Finance-approved mapping missing for this location'
  );

 }

 if(!Array.isArray(lines)||lines.length<2){

  throw new ConflictException(
   'Balanced proposed accounting lines unavailable'
  );

 }

 const result:Record<string,string>={};

 for(const line of lines){

  const role=String(line.accountRole??'');

  if(!/^[A-Z0-9_]{2,100}$/.test(role)){

   throw new ConflictException(
    'Invalid accounting classification'
   );

  }

  const code=locationMap[role];

  if(
   typeof code!=='string'||
   !/^[A-Za-z0-9_-]{2,32}$/.test(code)
  ){

   throw new ConflictException(
    'Approved account code missing for '+role
   );

  }

  result[role]=code;

 }

 if(
  new Set(
   Object.values(result).map(x=>x.toLowerCase())
  ).size!==Object.keys(result).length
 ){

  throw new ConflictException(
   'Conflicting account codes within proposed journal'
  );

 }

 return result;

}

function sameAccountMap(
 left:Record<string,string>,
 right:Record<string,string>
){

 const a=Object.keys(left).sort();
 const b=Object.keys(right).sort();

 return a.length===b.length&&
  a.every((key,index)=>
   key===b[index]&&left[key]===right[key]
  );

}


const R12_STATEMENT_CLASSES=[
 'ASSET',
 'LIABILITY',
 'EQUITY',
 'REVENUE',
 'CONTRA_REVENUE',
 'COGS',
 'OPERATING_EXPENSE',
 'OTHER_INCOME',
 'OTHER_EXPENSE',
 'INCOME_TAX_EXPENSE'
];

function r12StatementClassMap():Record<string,string>{

 const raw=runtimeSetting('R12_STATEMENT_ACCOUNT_CLASS_MAP');

 if(!raw)return {};

 let value:any;

 try{

  value=JSON.parse(raw);

 }catch{

  throw new ConflictException(
   'Invalid financial statement account classification configuration'
  );

 }

 if(!value||
    typeof value!=='object'||
    Array.isArray(value)){

  throw new ConflictException(
   'Account classification must be a JSON object'
  );

 }

 const result:Record<string,string>={};

 for(const [code,classification] of Object.entries(value)){

  if(
   !/^[A-Za-z0-9_-]{2,32}$/.test(code)||
   ['constructor','prototype','__proto__'].includes(code)||
   typeof classification!=='string'||
   !R12_STATEMENT_CLASSES.includes(classification)
  ){

   throw new ConflictException(
    'Invalid finance account classification: '+code
   );

  }

  result[code]=classification;

 }

 return result;

}

function r12FinancialDate(value:unknown):value is string{

 if(
  typeof value!=='string'||
  !/^\d{4}-\d{2}-\d{2}$/.test(value)
 ){

  return false;

 }

 const parsed=new Date(value+'T00:00:00Z');

 return Number.isFinite(parsed.getTime())&&
  parsed.toISOString().slice(0,10)===value;

}

function r12Decimal(value:any){

 return new Prisma.Decimal(value??0);

}

function r12Sum(rows:Row[],key:string){

 return rows.reduce(

  (total,row)=>total.plus(r12Decimal(row[key])),

  new Prisma.Decimal(0)

 );

}

function r12StatementTotals(rows:Row[],key:string){

 function classified(name:string){

  return r12Sum(

   rows.filter(row=>row.accountClass===name),

   key

  );

 }

 const revenue=classified('REVENUE').negated();

 const salesReturns=
  classified('CONTRA_REVENUE');

 const netRevenue=revenue.minus(salesReturns);

 const cogs=classified('COGS');

 const grossProfit=netRevenue.minus(cogs);

 const operatingExpenses=
  classified('OPERATING_EXPENSE');

 const operatingProfit=
  grossProfit.minus(operatingExpenses);

 const otherIncome=
  classified('OTHER_INCOME').negated();

 const otherExpenses=
  classified('OTHER_EXPENSE');

 const profitBeforeTax=
  operatingProfit
   .plus(otherIncome)
   .minus(otherExpenses);

 const incomeTax=
  classified('INCOME_TAX_EXPENSE');

 const netProfit=
  profitBeforeTax.minus(incomeTax);

 return {

  revenue,

  salesReturns,

  netRevenue,

  cogs,

  grossProfit,

  operatingExpenses,

  operatingProfit,

  otherIncome,

  otherExpenses,

  profitBeforeTax,

  incomeTax,

  netProfit

 };

}

@Controller('expenses')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles(...REQUEST_ROLES)
export class ExpenseManagementController{

 private readonly automation:AccountingAutomation;

 constructor(private readonly db:Db){
  this.automation=new AccountingAutomation(db,
   (body,actor,context)=>this.prepareReviewInternal(body,actor,context),
   (id,body,actor,context)=>this.decideReviewInternal(id,body,actor,context));
 }
 onModuleInit(){this.automation.start();}
 async onModuleDestroy(){await this.automation.stop();}

 private async transact<T>(
  work:(tx:Prisma.TransactionClient)=>Promise<T>
 ):Promise<T>{

  for(let attempt=0;attempt<4;attempt++){

   try{

    return await this.db.$transaction(work,{
     isolationLevel:
      Prisma.TransactionIsolationLevel.Serializable,
     timeout:60000
    });

   }catch(error){

    if(
     error instanceof Prisma.PrismaClientKnownRequestError
    ){

     if(error.code==='P2034'){

      if(attempt===3){
       throw new ConflictException(
        'Financial transaction busy; retry the same request'
       );
      }

      continue;

     }

     if(error.code==='P2002'){
      throw new ConflictException(
       'Duplicate financial request or payment evidence'
      );
     }

     if(error.code==='P2010'){

      const code=String(error.meta?.code??'');

      if(code==='40001'||code==='40P01'){

       if(attempt===3){
        throw new ConflictException(
         'Financial transaction busy; retry the same request'
        );
       }

       continue;

      }

      if(['P0002','P0003','21000'].includes(code)){
       throw new ConflictException('Accounting or financial source evidence is missing or ambiguous; reconcile the source records before retrying');
      }

      if(
       ['23505','23514','23503','P0001'].includes(code)
      ){
       throw new ConflictException(
        'Expense transaction rejected by financial integrity controls'
       );
      }

     }

    }

    throw error;

   }

  }

  throw new ConflictException('Transaction unavailable');

 }

 @Get('client-opening-parties')
 @Header('Cache-Control','private, no-store')
 @Roles('SUPER_ADMIN')
 async clientOpeningParties(@CurrentUser() user:Principal){
  if(!user.roles.includes('SUPER_ADMIN'))throw new ForbiddenException('Owner access required');
  const [customers,suppliers]=await Promise.all([
   this.db.wholesaleCustomer.findMany({where:{active:true},select:{code:true,businessName:true},orderBy:{code:'asc'}}),
   this.db.supplier.findMany({where:{active:true,procurementBlocked:false},select:{code:true,name:true},orderBy:{code:'asc'}})
  ]);
  return {customers:customers.map(c=>({code:c.code,name:c.businessName})),suppliers};
 }

 @Get('central-finance')
 @Header('Cache-Control','private, no-store')
 @Roles('RETAIL_CENTRAL_OPERATOR')
 async centralFinance(@CurrentUser() user:Principal,@Query('items') items?:string){
  if(items!==undefined&&items!=='customers'&&items!=='suppliers')throw new BadRequestException('Unknown register');
  if(!centralExpenseRole(user))throw new ForbiddenException('Central operations account required');
  const id=user.locations[0];
  if(!id)throw new ForbiddenException('Warehouse assignment required');
  return this.transact(async tx=>{
   if(!await centralExpenseAt(tx,user,id))throw new ForbiddenException('Check the active central warehouse assignment');
   const site=await tx.location.findUniqueOrThrow({where:{id},select:{id:true,code:true,active:true}});
   const [ar]=await tx.$queryRaw<{v:string}[]>`
    SELECT COALESCE(SUM(s.outstanding),0)::text AS v FROM "WholesaleInvoice" i
    JOIN "WholesaleOrder" o ON o.id=i."orderId"
    JOIN "WholesaleInvoiceSettlementSummary" s ON s."invoiceId"=i.id
    WHERE o."warehouseId"=${id}::uuid AND s.outstanding>0`;
   const [ap]=await tx.$queryRaw<{v:string}[]>`
    SELECT COALESCE(SUM("outstandingPayable"),0)::text AS v FROM "R12F5DPayableRegister"
    WHERE "locationId"=${id}::uuid AND "outstandingPayable">0`;
   const detail=items?await financeItems(tx,items,items==='customers'?ar.v:ap.v,id):null;
   const rows=await tx.$queryRaw<{site:string;code:string;balance:string;sample:string}[]>`
    SELECT j."locationId"::text AS site,l."accountCode" AS code,SUM(l.debit-l.credit)::text AS balance,'0'::text AS sample
    FROM "FinanceJournal" j JOIN "FinanceJournalLine" l ON l."journalId"=j.id
    WHERE j.status='POSTED' AND j."locationId"=${id}::uuid GROUP BY j."locationId",l."accountCode"`;
   const funds=await tx.$queryRaw<{site:string;amount:string}[]>`
    SELECT id::text AS site,r12_petty_cash_balance(id)::text AS amount FROM "Location" WHERE id=${id}::uuid`;
   const [integrity]=await tx.$queryRaw<{bad:number}[]>`
    SELECT COUNT(*)::int AS bad FROM "FinanceJournal" j WHERE j."locationId"=${id}::uuid AND j.status='POSTED'
    AND (SELECT SUM(l.debit-l.credit) FROM "FinanceJournalLine" l WHERE l."journalId"=j.id) IS DISTINCT FROM 0`;
   const result=compareBooks([site],rows,funds,JSON.parse(runtimeSetting('R12_ACCOUNTING_ACCOUNT_MAP')||'{}'),
    JSON.parse(runtimeSetting('R12_STATEMENT_ACCOUNT_CLASS_MAP')||'{}'),ar.v,ap.v,integrity.bad);
   const {entries}=await clientRegister(tx,id);
   const customers=withOpenings(entries,true,ar.v),suppliers=withOpenings(entries,false,ap.v);
   const extra=items==='customers'?customers:suppliers;
   const combined=detail?.items?{items:[...extra.rows.map(({key,partyId,account,...r})=>r),...detail.items]}:detail;
   return {site:site.code,customers:customers.combined,suppliers:suppliers.combined,detail:combined,locations:result.locations,errors:result.errors,
    checks:result.checks.map(({name,ledger,register,gap},i)=>{
     const opening=i===0?customers.opening:i===1?suppliers.opening:'0.00';
     return {name,ledger,register,opening,gap:gap===null?null:new Prisma.Decimal(gap).minus(opening).toFixed(2)};
    })};
  });
 }

 @Get('overdue-register')
 @Header('Cache-Control','private, no-store')
 @Roles('SUPER_ADMIN')
 async overdue(@CurrentUser() user:Principal,@Query('kind') kind:string,@Query('page') page='1'):Promise<unknown>{
  if(!user.roles.includes('SUPER_ADMIN'))throw new ForbiddenException('Owner access required');
  if((kind!=='orders'&&kind!=='invoices')||typeof page!=='string'||!(/^[1-9]\d{0,5}$/).test(page))
   throw new BadRequestException('Check the overdue list and page number.');
  return overdueRegister(this.db,kind,Number(page));
 }

 @Get('simple-finance')
 @Header('Cache-Control','private, no-store')
 @Roles('SUPER_ADMIN')
 async simpleFinance(@CurrentUser() user:Principal,@Query('items') items?:string){
  if(!user.roles.includes('SUPER_ADMIN'))throw new ForbiddenException('Owner access required');
  if(items!==undefined&&items!=='customers'&&items!=='suppliers')throw new BadRequestException('Unknown register');
  return simpleFinanceSnapshot(this.db,items);
 }

 @Get('session')
 async session(
  @CurrentUser() user:Principal
 ){

  const rows=await this.db.location.findMany({
   where:{active:true},
   select:{
    id:true,
    code:true,
    name:true,
    type:true
   },
   orderBy:{code:'asc'}
  });

  const locations=rows.filter(location=>{

   try{
    assertLocation(user,location.id);
    return true;
   }catch(error){

    if(error instanceof ForbiddenException){
     return false;
    }

    throw error;

   }

  });

  return {
   actorId:user.id,
   canConsolidate:user.roles.includes('SUPER_ADMIN'),
   enabled:
    runtimeSetting('R12_EXPENSE_EXECUTION_ENABLED')==='true',
   canRequest:hasRole(user,REQUEST_ROLES),
   canApprove:hasRole(user,APPROVAL_ROLES),
   canPrepareBudget:hasRole(user,APPROVAL_ROLES)||centralExpenseRole(user),
   canPrepareAccounting:hasRole(user,APPROVAL_ROLES)||centralExpenseRole(user),
   canPost:hasRole(user,POSTING_ROLES),
   canCount:hasRole(user,REQUEST_ROLES),
   categories:CATEGORIES,
   locations
  };

 }

 @Get('routine-approval/:id')
 @Roles('SUPER_ADMIN')
 async routinePolicy(@Param('id') rawId:string,@CurrentUser() user:Principal){
  const locationId=uuid(rawId);
  return this.transact(async tx=>{
   await activeLocation(tx,user,locationId);
   return expenseDelegationStatus(tx,locationId,CATEGORIES);
  });
 }

 @Post('routine-approval/:id')
 @Roles('SUPER_ADMIN')
 async saveRoutinePolicy(@Param('id') rawId:string,@Body() body:any,@CurrentUser() user:Principal){
  const locationId=uuid(rawId);
  return this.transact(async tx=>{
   await activeLocation(tx,user,locationId);
   return configureExpenseDelegation(tx,user,locationId,body,CATEGORIES);
  });
 }

 @Get('locations/:id')
 async workspace(
  @Param('id') rawId:string,
  @CurrentUser() user:Principal
 ){

  const locationId=uuid(rawId);

  return this.transact(async tx=>{

   const location=await activeLocation(tx,user,locationId);

   const summaries=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12ExpenseLocationSummary"
    WHERE "locationId"=${locationId}::uuid
   `;

   const requests=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12ExpenseRegister"
    WHERE "locationId"=${locationId}::uuid
    ORDER BY "createdAt" DESC,"id" DESC
    LIMIT 250
   `;

   const counts=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12PettyCashCount"
    WHERE "locationId"=${locationId}::uuid
    ORDER BY "createdAt" DESC,"id" DESC
    LIMIT 100
   `;

   const categories=await tx.$queryRaw<Row[]>`
    SELECT
     "category",
     SUM("netExpense") AS "amount"
    FROM "R12ExpenseMonthlyRegister"
    WHERE "locationId"=${locationId}::uuid
    GROUP BY "category"
    ORDER BY SUM("netExpense") DESC
   `;


   const governance=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12ExpenseGovernanceRegister"

    WHERE "locationId"=${locationId}::uuid

    ORDER BY "createdAt" DESC

    LIMIT 250

   `;

   const monthly=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12ExpenseMonthlyRegister"

    WHERE "locationId"=${locationId}::uuid

    ORDER BY "monthStart" DESC,"category"

   `;

   const budgets=await tx.$queryRaw<Row[]>`

    SELECT

     b.*,

     COALESCE(m."netExpense",0)
      AS "netExpense",

     b."budgetAmount"-
      COALESCE(m."netExpense",0)
      AS "remainingBudget"

    FROM "R12ExpenseBudgetRegister" b

    LEFT JOIN "R12ExpenseMonthlyRegister" m

      ON m."locationId"=b."locationId"

      AND m."monthStart"=b."monthStart"

      AND m."category"=b."category"

    WHERE b."locationId"=${locationId}::uuid

    ORDER BY b."monthStart" DESC,b."category"

   `;

   const reversals=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12ExpenseReversalRegister"

    WHERE "locationId"=${locationId}::uuid

    ORDER BY "postedAt" DESC

   `;

   const secondApprovals=await tx.$queryRaw<Row[]>`

    SELECT a.*

    FROM "R12ExpenseSecondApproval" a

    JOIN "R12ExpenseRequest" e
      ON e."id"=a."expenseId"

    WHERE e."locationId"=${locationId}::uuid

   `;


   const cashAdjustments=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12PettyCashAdjustment"

    WHERE "locationId"=${locationId}::uuid

    ORDER BY "createdAt" DESC

    LIMIT 250

   `;

   const cashAdjustmentSummary=await tx.$queryRaw<Row[]>`

    SELECT

     COALESCE(SUM("amount"),0) AS "netAdjustment",

     COALESCE(SUM("amount") FILTER (

      WHERE "amount">0

     ),0) AS "overages",

     COALESCE(SUM(-"amount") FILTER (

      WHERE "amount"<0

     ),0) AS "shortages"

    FROM "R12PettyCashAdjustment"

    WHERE "locationId"=${locationId}::uuid

   `;

   return jsonSafe({
    cashAdjustments,
    cashAdjustmentSummary:cashAdjustmentSummary[0],
    governance,
    monthly,
    budgets,
    reversals,
    secondApprovals,
    location,
    summary:summaries[0]??{},
    requests,
    counts,
    categories,
    requestRegisterLimit:250,
    countRegisterLimit:100
   });

  });

 }

 @Post('requests')
 async createRequest(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,REQUEST_ROLES);
  assertEnabled();

  const operationId=uuid(body?.requestId);
  const locationId=uuid(body?.locationId);

  const kind=field(body?.kind,3,40,'request type');

  let category:string;

  const method=field(body?.method,3,40,'payment method');

  if(kind==='EXPENSE'){

   category=field(body?.category,3,80,'expense category');

   if(!CATEGORIES.includes(category)){
    throw new BadRequestException('Invalid expense category');
   }

   if(!['PETTY_CASH','BANK_TRANSFER','CARD'].includes(method)){
    throw new BadRequestException('Invalid expense payment method');
   }

  }else if(kind==='PETTY_CASH_FUNDING'){

   category='CASH_FUNDING';

  }else if(kind==='PETTY_CASH_RETURN'){

   category='CASH_RETURN';

  }else{

   throw new BadRequestException('Invalid expense request type');

  }

  if(
   kind!=='EXPENSE'&&
   !['BANK_TRANSFER','EXTERNAL_CASH'].includes(method)
  ){
   throw new BadRequestException('Invalid cash movement method');
  }

  const value=money(body?.amount);

  const beneficiary=field(
   body?.beneficiary,3,200,'beneficiary or cash source'
  );

  const description=field(
   body?.description,5,1000,'description'
  );

  const documentReference=field(
   body?.documentReference,3,200,'document reference'
  );

  return this.transact(async tx=>{

   await activeLocation(tx,user,locationId);

   await lockOperation(tx,operationId,user.id);

   const prior=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12ExpenseRequest"
    WHERE "requestId"=${operationId}::uuid
   `;

   if(prior.length){

    const p=prior[0];

    if(
     p.requestedById!==user.id||
     p.locationId!==locationId||
     p.kind!==kind||
     p.category!==category||
     p.method!==method||
     !new Prisma.Decimal(p.amount).eq(value)||
     p.beneficiary!==beneficiary||
     p.description!==description||
     p.documentReference!==documentReference
    ){
     throw new ConflictException(
      'Request identifier already used for another transaction'
     );
    }

    return jsonSafe({...p,replayed:true});

   }

   const id=randomUUID();

   const requestNumber='EXP-'+id.toUpperCase();

   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12ExpenseRequest"(

     "id",
     "requestId",
     "requestNumber",
     "locationId",
     "kind",
     "category",
     "method",
     "amount",
     "beneficiary",
     "description",
     "documentReference",
     "requestedById"

    )

    VALUES(

     ${id}::uuid,
     ${operationId}::uuid,
     ${requestNumber},
     ${locationId}::uuid,
     ${kind},
     ${category},
     ${method},
     ${value},
     ${beneficiary},
     ${description},
     ${documentReference},
     ${user.id}::uuid

    )

    RETURNING *

   `;

   await audit(
    tx,user,
    'EXPENSE_REQUEST_CREATED',
    'R12ExpenseRequest',
    id,
    {
     locationId,
     requestNumber,
     kind,
     category,
     method,
     amount:value.toFixed(2),
     beneficiary,
     documentReference,
     financialEffect:false
    }
   );

   const delegated=await routineExpenseAuthorization(
    tx,user,{locationId,kind,category,method,amount:value},CATEGORIES
   );
   if(delegated){
    const decisionOperationId=randomUUID();
    await lockOperation(tx,decisionOperationId,RETAIL_EXPENSE_SYSTEM_ID);
    await tx.r12ExpenseDecision.create({data:{
     requestId:id,operationId:decisionOperationId,decision:'APPROVED',
     reason:'System approval under owner-authorized petty cash policy version '+delegated.policyVersion+'.',
     decidedById:RETAIL_EXPENSE_SYSTEM_ID
    }});
    await audit(tx,{id:RETAIL_EXPENSE_SYSTEM_ID,email:'expense-approval-automation@walkify.invalid',roles:[],locations:[]},
     'EXPENSE_REQUEST_APPROVED','R12ExpenseRequest',id,{
      locationId,decision:'APPROVED',authorization:'OWNER_DELEGATED_ROUTINE_PETTY_CASH',
      requestedById:user.id,...delegated,amount:value.toFixed(2),financialEffect:false
     });
   }

   return jsonSafe({...rows[0],delegatedApproval:!!delegated});

  });

 }

 @Post('requests/:id/decision')
 @Roles(...APPROVAL_ROLES)
 async decide(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,APPROVAL_ROLES);
  assertEnabled();

  const requestId=uuid(rawId);
  const operationId=uuid(body?.requestId);

  const decision=field(body?.decision,3,20,'decision');

  if(!['APPROVED','REJECTED'].includes(decision)){
   throw new BadRequestException('Invalid expense decision');
  }

  const reason=field(body?.reason,5,500,'decision reason');

  return this.transact(async tx=>{

   const request=await expenseRequest(tx,user,requestId);

   await lockOperation(tx,operationId,user.id);

   const prior=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12ExpenseDecision"
    WHERE "requestId"=${requestId}::uuid
       OR "operationId"=${operationId}::uuid
   `;

   if(prior.length){

    const p=prior[0];

    if(
     prior.length!==1||
     p.operationId!==operationId||
     p.requestId!==requestId||
     p.decidedById!==user.id||
     p.decision!==decision||
     p.reason!==reason
    ){
     throw new ConflictException('Expense decision already recorded');
    }

    return jsonSafe({...p,replayed:true});

   }

   if(request.requestedById===user.id){
    throw new ForbiddenException(
     'You cannot approve or reject your own expense request'
    );
   }

   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12ExpenseDecision"(

     "requestId",
     "operationId",
     "decision",
     "reason",
     "decidedById"

    )

    VALUES(

     ${requestId}::uuid,
     ${operationId}::uuid,
     ${decision},
     ${reason},
     ${user.id}::uuid

    )

    RETURNING *

   `;

   await audit(
    tx,user,
    'EXPENSE_REQUEST_'+decision,
    'R12ExpenseRequest',
    requestId,
    {
     locationId:request.locationId,
     decision,
     reason,
     amount:new Prisma.Decimal(request.amount).toFixed(2),
     financialEffect:false
    }
   );

   return jsonSafe(rows[0]);

  });

 }

 @Post('requests/:id/post')
 @Roles(...POSTING_ROLES)
 async postExpense(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,POSTING_ROLES);
  assertEnabled();

  const requestId=uuid(rawId);
  const operationId=uuid(body?.requestId);

  const paymentReference=field(
   body?.paymentReference,3,200,'payment reference'
  );

  const evidenceReference=field(
   body?.evidenceReference,3,200,'payment evidence'
  );

  return this.transact(async tx=>{

   const request=await expenseRequest(tx,user,requestId);

   await lockOperation(tx,operationId,user.id);

   const prior=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12ExpensePosting"

    WHERE "requestId"=${requestId}::uuid
       OR "operationId"=${operationId}::uuid

   `;

   if(prior.length){

    const p=prior[0];

    if(
     prior.length!==1||
     p.requestId!==requestId||
     p.operationId!==operationId||
     p.postedById!==user.id||
     p.paymentReference!==paymentReference||
     p.evidenceReference!==evidenceReference
    ){
     throw new ConflictException(
      'Expense already posted or operation identifier already used'
     );
    }

    return jsonSafe({...p,replayed:true});

   }

   await activeLocation(tx,user,request.locationId);

   const decisions=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12ExpenseDecision"
    WHERE "requestId"=${requestId}::uuid
   `;

   const decision=decisions[0];

   if(!decision||decision.decision!=='APPROVED'){
    throw new ConflictException(
     'Expense request must be approved before posting'
    );
   }

   if(decision.decidedById===user.id){
    throw new ForbiddenException(
     'Expense approver cannot post the same transaction'
    );
   }

   const rowsBefore=await tx.$queryRaw<Row[]>`
    SELECT
     r12_petty_cash_balance(
      ${request.locationId}::uuid
     ) AS "balance"
   `;

   const before=new Prisma.Decimal(rowsBefore[0].balance);

   const value=new Prisma.Decimal(request.amount);

   const decreasesCash=
    request.kind==='PETTY_CASH_RETURN'||
    (
     request.kind==='EXPENSE'&&
     request.method==='PETTY_CASH'
    );

   if(decreasesCash&&value.gt(before)){
    throw new ConflictException('Insufficient available petty cash');
   }

   const postingNumber='EXPOST-'+randomUUID().toUpperCase();

   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12ExpensePosting"(

     "requestId",
     "operationId",
     "postingNumber",
     "paymentReference",
     "evidenceReference",
     "postedById"

    )

    VALUES(

     ${requestId}::uuid,
     ${operationId}::uuid,
     ${postingNumber},
     ${paymentReference},
     ${evidenceReference},
     ${user.id}::uuid

    )

    RETURNING *

   `;

   const summary=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12ExpenseRegister"
    WHERE "id"=${requestId}::uuid

   `;

   const balanceRows=await tx.$queryRaw<Row[]>`

    SELECT r12_petty_cash_balance(
     ${request.locationId}::uuid
    ) AS "balance"

   `;

   const after=new Prisma.Decimal(balanceRows[0].balance);

   if(after.lt(0)){
    throw new ConflictException('Negative petty cash balance prohibited');
   }

   const movement=new Prisma.Decimal(
    summary[0].pettyCashMovement
   );

   if(!after.eq(before.plus(movement))){
    throw new ConflictException(
     'Petty cash changed concurrently; retry the same request'
    );
   }

   await audit(
    tx,user,
    'EXPENSE_TRANSACTION_POSTED',
    'R12ExpenseRequest',
    requestId,
    {
     locationId:request.locationId,
     kind:request.kind,
     category:request.category,
     amount:value.toFixed(2),
     recognizedExpense:
      new Prisma.Decimal(summary[0].recognizedExpense).toFixed(2),
     pettyCashMovement:movement.toFixed(2),
     previousPettyCashBalance:before.toFixed(2),
     newPettyCashBalance:after.toFixed(2),
     postingNumber,
     paymentReference,
     evidenceReference,
     financialJournalPosted:false
    }
   );

   return jsonSafe({
    ...rows[0],
    pettyCashBalance:after
   });

  });

 }





 // R12_G_CUTOVER_WORKSPACE

 @Get('accounting/cutover/:id')
 @Roles(...APPROVAL_ROLES)
 async cutoverWorkspace(
  @Param('id') rawId:string,
  @CurrentUser() user:Principal
 ){

  requireRole(user,APPROVAL_ROLES);

  const locationId=uuid(rawId);
  const cutover=r12AccountingCutover();

  return this.transact(async tx=>{

   const location=await activeLocation(
    tx,user,locationId
   );

   const opening=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12OpeningBalanceGovernanceRegister"
    WHERE "locationId"=${locationId}::uuid
      AND "cutoverAt"=${cutover}
    ORDER BY "accountRole","createdAt" DESC
   `;

   const historical=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12HistoricalCutoverGovernanceRegister"
    WHERE "locationId"=${locationId}::uuid
      AND "cutoverAt"=${cutover}
    ORDER BY "eventAt","eventType"
   `;

   const candidates=await tx.$queryRaw<Row[]>`
    SELECT e.*
    FROM "R12AccountingEventRegister" e
    WHERE e."locationId"=${locationId}::uuid
      AND e."eventAt"<${cutover}
      AND e."eventType" IN (
       'RETAIL_REVENUE',
       'RETAIL_RETURN',
       'RETAIL_REFUND_PAYMENT',
       'RETAIL_COGS',
       'RETAIL_RETURN_COST'
      )
      AND NOT EXISTS (
       SELECT 1
       FROM "R12AccountingPostedEvent" p
       WHERE p."locationId"=e."locationId"
         AND p."eventType"=e."eventType"
         AND p."sourceId"=e."sourceId"
      )
      AND NOT EXISTS (
       SELECT 1
       FROM "R12VerifiedHistoricalMatch" h
       WHERE h."locationId"=e."locationId"
         AND h."eventType"=e."eventType"
         AND h."sourceId"=e."sourceId"
      )
    ORDER BY e."eventAt",e."eventType"
   `;

   const roles=[
    'RETAIL_CASH',
    'RETAIL_CARD_CLEARING',
    'RETAIL_OTHER_CLEARING',
    'RETAIL_SETTLEMENT_BANK',
    'ACCOUNTS_RECEIVABLE',
    'PETTY_CASH',
    'ACCOUNTS_PAYABLE',
    'GOODS_RECEIVED_NOT_INVOICED',
    'CUSTOMER_CREDIT_LIABILITY',
    'RETAIL_REFUND_LIABILITY',
    'LANDED_COST_PAYABLE'
   ];

   const mapping=r12AccountMap(
    locationId,
    roles.map(accountRole=>({accountRole}))
   );

   return jsonSafe({
    location,
    cutover,
    actorId:user.id,
    opening,
    historical,
    candidates,
    accounts:roles.map(accountRole=>({
     accountRole,
     accountCode:mapping[accountRole]
    })),
    operationalBalancesCertified:false,
    automaticClosure:false
   });

  });

 }

 @Post('accounting/cutover/prepare')
 @Roles(...APPROVAL_ROLES)
 async prepareCutover(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,APPROVAL_ROLES);
  throw new ConflictException(
   'Cutover declaration execution is pending operational reconciliation controls'
  );


  const id=uuid(body?.requestId);
  const locationId=uuid(body?.locationId);
  const kind=field(body?.kind,3,20,'declaration type');
  const reference=field(
   body?.documentReference,3,200,'evidence reference'
  );
  const note=field(
   body?.note,20,1000,'declaration note'
  );
  const cutover=r12AccountingCutover();

  return this.transact(async tx=>{

   await activeLocation(tx,user,locationId);

   let rows:Row[];

   if(kind==='OPENING'){

    const role=field(
     body?.accountRole,3,100,'account role'
    );

    const roles=[
     'RETAIL_CASH',
     'RETAIL_CARD_CLEARING',
     'RETAIL_OTHER_CLEARING',
     'RETAIL_SETTLEMENT_BANK',
     'ACCOUNTS_RECEIVABLE',
     'PETTY_CASH',
     'ACCOUNTS_PAYABLE',
     'GOODS_RECEIVED_NOT_INVOICED',
     'CUSTOMER_CREDIT_LIABILITY',
     'RETAIL_REFUND_LIABILITY',
     'LANDED_COST_PAYABLE'
    ];

    if(!roles.includes(role)){
     throw new BadRequestException(
      'Unsupported opening account'
     );
    }

    const mapping=r12AccountMap(
     locationId,
     roles.map(accountRole=>({accountRole}))
    );

    rows=await tx.$queryRaw<Row[]>`
     INSERT INTO "R12OpeningBalanceDeclaration"(
      id,"locationId","cutoverAt",
      "accountRole","accountCode",amount,
      "documentReference",note,"preparedById"
     )
     VALUES(
      ${id}::uuid,${locationId}::uuid,${cutover},
      ${role},${mapping[role]},0,
      ${reference},${note},${user.id}::uuid
     )
     RETURNING *
    `;

   }else if(kind==='HISTORICAL'){

    const eventType=field(
     body?.eventType,3,60,'economic event type'
    );

    const sourceId=uuid(body?.sourceId);

    rows=await tx.$queryRaw<Row[]>`
     INSERT INTO "R12HistoricalCutoverDeclaration"(
      id,"locationId","eventType","sourceId",
      "eventAt","cutoverAt",snapshot,
      "documentReference",note,"preparedById"
     )
     SELECT
      ${id}::uuid,e."locationId",e."eventType",
      e."sourceId",e."eventAt",${cutover},
      to_jsonb(e),${reference},${note},
      ${user.id}::uuid
     FROM "R12AccountingEventRegister" e
     WHERE e."locationId"=${locationId}::uuid
       AND e."eventType"=${eventType}
       AND e."sourceId"=${sourceId}::uuid
       AND e."eventAt"<${cutover}
     RETURNING *
    `;

   }else{

    throw new BadRequestException(
     'OPENING or HISTORICAL required'
    );

   }

   if(rows.length!==1){
    throw new ConflictException(
     'Unique declaration evidence required'
    );
   }

   await audit(
    tx,user,'R12_CUTOVER_DECLARATION_PREPARED',
    'R12CutoverDeclaration',id,
    {
     kind,locationId,
     documentReference:reference,
     journalPosted:false
    }
   );

   return jsonSafe(rows[0]);

  });

 }

 @Post('accounting/cutover/:id/decision')
 @Roles(...APPROVAL_ROLES)
 async decideCutover(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,APPROVAL_ROLES);
  throw new ConflictException(
   'Cutover declaration execution is pending operational reconciliation controls'
  );


  const id=uuid(rawId);
  const kind=field(body?.kind,3,20,'declaration type');
  const decision=field(body?.decision,3,20,'decision');
  const reference=field(
   body?.documentReference,3,200,'evidence reference'
  );
  const note=field(
   body?.note,20,1000,'decision note'
  );

  if(!['APPROVED','REJECTED'].includes(decision)){
   throw new BadRequestException('Invalid decision');
  }

  if(!['OPENING','HISTORICAL'].includes(kind)){
   throw new BadRequestException('Invalid declaration type');
  }

  return this.transact(async tx=>{

   const declarations=kind==='OPENING'
    ?await tx.$queryRaw<Row[]>`
      SELECT *
      FROM "R12OpeningBalanceDeclaration"
      WHERE id=${id}::uuid FOR UPDATE
     `
    :await tx.$queryRaw<Row[]>`
      SELECT *
      FROM "R12HistoricalCutoverDeclaration"
      WHERE id=${id}::uuid FOR UPDATE
     `;

   if(declarations.length!==1){
    throw new BadRequestException(
     'Declaration not found'
    );
   }

   const declaration=declarations[0];

   await activeLocation(
    tx,user,declaration.locationId
   );

   if(declaration.preparedById===user.id){
    throw new ForbiddenException(
     'Independent finance decision required'
    );
   }

   if(decision==='APPROVED'){

    if(
     body?.operationalEvidenceReviewed!==true
    ){
     throw new BadRequestException(
      'Operational reconciliation evidence must be reviewed'
     );
    }

    if(kind==='OPENING'){

     const roles=[
      'RETAIL_CASH',
      'RETAIL_CARD_CLEARING',
      'RETAIL_OTHER_CLEARING',
      'RETAIL_SETTLEMENT_BANK',
      'ACCOUNTS_RECEIVABLE',
      'PETTY_CASH',
      'ACCOUNTS_PAYABLE',
      'GOODS_RECEIVED_NOT_INVOICED',
      'CUSTOMER_CREDIT_LIABILITY',
      'RETAIL_REFUND_LIABILITY',
      'LANDED_COST_PAYABLE'
     ];

     const mapping=r12AccountMap(
      declaration.locationId,
      roles.map(accountRole=>({accountRole}))
     );

     if(
      mapping[declaration.accountRole]
       !==declaration.accountCode
     ){
      throw new ConflictException(
       'Approved account mapping changed'
      );
     }

    }

   }

   const rows=kind==='OPENING'
    ?await tx.$queryRaw<Row[]>`
      INSERT INTO "R12OpeningBalanceDecision"(
       "declarationId",decision,
       "documentReference",note,"decidedById"
      )
      VALUES(
       ${id}::uuid,${decision},${reference},
       ${note},${user.id}::uuid
      )
      RETURNING *
     `
    :await tx.$queryRaw<Row[]>`
      INSERT INTO "R12HistoricalCutoverDecision"(
       "declarationId",decision,
       "documentReference",note,"decidedById"
      )
      VALUES(
       ${id}::uuid,${decision},${reference},
       ${note},${user.id}::uuid
      )
      RETURNING *
     `;

   await audit(
    tx,user,'R12_CUTOVER_'+decision,
    'R12CutoverDeclaration',id,
    {
     kind,
     locationId:declaration.locationId,
     documentReference:reference,
     operationalEvidenceReviewed:
      body?.operationalEvidenceReviewed===true,
     journalPosted:false
    }
   );

   return jsonSafe(rows[0]);

  });

 }

 // R12_F5D_COMMERCIAL_SETTLEMENT_WORKSPACE

 @Get('commercial-settlements/:id')
 @Roles(...POSTING_ROLES)
 async commercialSettlementWorkspace(
  @Param('id') rawId:string,
  @CurrentUser() user:Principal
 ){

  requireRole(user,POSTING_ROLES);

  const locationId=uuid(rawId);

  return this.transact(async tx=>{

   const location=await activeLocation(
    tx,user,locationId
   );

   const payables=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12F5DPayableRegister"
    WHERE "locationId"=${locationId}::uuid
    ORDER BY "recognizedAt" DESC,"parentId"
    LIMIT 1000
   `;

   const documents=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12CommercialDocumentRegister"
    WHERE "locationId"=${locationId}::uuid
    ORDER BY "createdAt" DESC,id
    LIMIT 1000
   `;

   return jsonSafe({
    location,
    payables,
    documents,
    enabled:r12AccountingEnabled(),
    canCancel:hasRole(user,APPROVAL_ROLES),
    actorId:user.id,
    payablesRegisterLimit:1000,
    documentsRegisterLimit:1000
   });

  });

 }

 @Post('commercial-settlements')
 @Roles(...POSTING_ROLES)
 async registerCommercialSettlement(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,POSTING_ROLES);

  if(!r12AccountingEnabled()){
   throw new ConflictException(
    'Authoritative accounting execution is disabled'
   );
  }

  const id=uuid(body?.requestId);
  const locationId=uuid(body?.locationId);
  const parentId=uuid(body?.parentId);

  const parentJournalId=uuid(
   body?.parentJournalId
  );

  const kind=field(
   body?.kind,3,60,'commercial document type'
  );

  if(![
   'SUPPLIER_CREDIT_NOTE',
   'DIRECT_SUPPLIER_SETTLEMENT',
   'LANDED_COST_SETTLEMENT'
  ].includes(kind)){
   throw new BadRequestException(
    'Invalid commercial document type'
   );
  }

  const amount=money(body?.amount);

  const reference=field(
   body?.reference,3,160,'document reference'
  );

  const evidenceReference=field(
   body?.evidenceReference,3,200,'evidence reference'
  );

  const note=field(
   body?.note,20,1000,'commercial document note'
  );

  const rawDate=field(
   body?.economicAt,24,24,'UTC economic date'
  );

  const economicAt=new Date(rawDate);

  if(
   !Number.isFinite(economicAt.getTime())||
   economicAt.toISOString()!==rawDate||
   economicAt.getTime()>Date.now()
  ){
   throw new BadRequestException(
    'Valid non-future economic date required'
   );
  }

  if(economicAt<r12AccountingCutover()){
   throw new ConflictException(
    'Commercial document precedes accounting cutover'
   );
  }

  return this.transact(async tx=>{

   await activeLocation(tx,user,locationId);

   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext(${'r12-f5d-document:'+id})
    )
   `;

   const previous=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12CommercialDocument"
    WHERE id=${id}::uuid
   `;

   if(previous.length){

    const prior=previous[0];

    if(
     prior.recordedById!==user.id||
     prior.locationId!==locationId||
     prior.parentId!==parentId||
     prior.parentJournalId!==parentJournalId||
     prior.kind!==kind||
     !new Prisma.Decimal(prior.amount).eq(amount)||
     prior.reference!==reference||
     prior.evidenceReference!==evidenceReference||
     prior.note!==note||
     new Date(prior.economicAt).getTime()
       !==economicAt.getTime()
    ){

     throw new ConflictException(
      'Request identifier already used'
     );

    }

    return jsonSafe({...prior,replayed:true});

   }

   const parents=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12F5DPayableRegister"
    WHERE "parentId"=${parentId}::uuid
      AND "parentJournalId"=${parentJournalId}::uuid
      AND "locationId"=${locationId}::uuid
   `;

   if(parents.length!==1){
    throw new ConflictException(
     'Eligible recognized payable required'
    );
   }

   const parent=parents[0];

   if(amount.gt(
    new Prisma.Decimal(parent.availablePayable)
   )){
    throw new ConflictException(
     'Amount exceeds remaining available payable'
    );
   }

   const rows=await tx.$queryRaw<Row[]>`
    INSERT INTO "R12CommercialDocument"(

     id,kind,"parentId","parentJournalId",
     "locationId","orderId","partyKey",beneficiary,
     amount,reference,"evidenceReference",
     note,"economicAt","recordedById"

    )

    VALUES(

     ${id}::uuid,
     ${kind},
     ${parentId}::uuid,
     ${parentJournalId}::uuid,
     ${locationId}::uuid,
     ${parent.orderId}::uuid,
     ${parent.partyKey},
     ${parent.beneficiary},
     ${amount},
     ${reference},
     ${evidenceReference},
     ${note},
     ${economicAt},
     ${user.id}::uuid

    )

    RETURNING *
   `;

   await audit(

    tx,user,

    'R12_COMMERCIAL_DOCUMENT_REGISTERED',

    'R12CommercialDocument',

    id,

    {
     locationId,
     parentId,
     parentJournalId,
     kind,
     amount:amount.toFixed(2),
     reference,
     evidenceReference,
     journalPosted:false,
     externalPaymentExecuted:false
    }

   );

   return jsonSafe(rows[0]);

  });

 }

 @Post('commercial-settlements/:id/cancel')
 @Roles(...APPROVAL_ROLES)
 async cancelCommercialSettlement(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,APPROVAL_ROLES);

  const id=uuid(rawId);

  const explanation=field(
   body?.reason,20,1000,'cancellation reason'
  );

  return this.transact(async tx=>{

   const rows=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12CommercialDocument"
    WHERE id=${id}::uuid
    FOR UPDATE
   `;

   if(rows.length!==1){
    throw new BadRequestException(
     'Commercial document not found'
    );
   }

   const document=rows[0];

   await activeLocation(
    tx,user,document.locationId
   );

   if(document.voidedAt){

    if(
     document.voidedById===user.id&&
     document.voidReason===explanation
    ){
     return jsonSafe({
      ...document,replayed:true
     });
    }

    throw new ConflictException(
     'Commercial document already cancelled'
    );

   }

   if(document.recordedById===user.id){
    throw new ForbiddenException(
     'Independent cancellation required'
    );
   }

   const updated=await tx.$queryRaw<Row[]>`

    UPDATE "R12CommercialDocument"

    SET
     "voidedAt"=clock_timestamp()
       AT TIME ZONE 'UTC',

     "voidedById"=${user.id}::uuid,

     "voidReason"=${explanation}

    WHERE id=${id}::uuid

    RETURNING *

   `;

   await audit(
    tx,user,
    'R12_COMMERCIAL_DOCUMENT_CANCELLED',
    'R12CommercialDocument',
    id,
    {
     reason:explanation,
     locationId:document.locationId,
     financialHistoryRetained:true
    }
   );

   return jsonSafe(updated[0]);

  });

 }

 @Get('accounting/automation/status')
 @Roles(...APPROVAL_ROLES)
 async accountingAutomationStatus(@CurrentUser() user:Principal){
  requireRole(user,APPROVAL_ROLES);
  return this.automation.status(user);
 }

 @Post('accounting/automation/configure')
 @Roles('SUPER_ADMIN')
 async configureAccountingAutomation(@Body() body:any,@CurrentUser() user:Principal){
  return this.automation.configure(body,user);
 }

 @Post('accounting/automation/recover')
 @Roles(...APPROVAL_ROLES)
 async recoverAccountingAutomation(@Body() body:any,@CurrentUser() user:Principal){
  requireRole(user,APPROVAL_ROLES);
  return this.automation.recover(body,user);
 }

 @Post('accounting/reviews')
 @Roles(...APPROVAL_ROLES,'RETAIL_CENTRAL_OPERATOR')
 async prepareAccountingReview(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  return this.prepareReviewInternal(body,user);
 }

 private async prepareReviewInternal(body:any,user:Principal,automation?:AutomationContext){
  const central=!hasRole(user,APPROVAL_ROLES)&&centralExpenseRole(user);
  if(!central)requireRole(user,APPROVAL_ROLES);
  if(central&&automation)throw new ForbiddenException('Accounting automation is restricted to the existing owner policy');

  if(!r12AccountingEnabled()){

   throw new ConflictException(
    'Authoritative accounting execution is disabled'
   );

  }

  const locationId=uuid(body?.locationId);
  const sourceId=uuid(body?.sourceId);

  const eventType=field(
   body?.eventType,3,60,'economic event type'
  );

  if(central&&!CENTRAL_ACCOUNTING_EVENTS.includes(eventType))
   throw new ForbiddenException('This accounting event requires the original finance approval workflow');

  // Payroll authorization is checked inside the transaction.

  const note=field(
   body?.note,20,1000,'accounting review note'
  );

  const cutover=r12AccountingCutover();

  return this.transact(async tx=>{

   const centralOwnerId=central?await centralAccountingOwner(tx,user,locationId):null;
   if(automation){
    await assertAutomationContext(tx,automation,user);
    if(isPayrollAccountingEvent(eventType))throw new ConflictException('Payroll requires its dedicated controlled accounting workflow');
   }

   if(isPayrollAccountingEvent(eventType)){

    await assertPayrollOperationEnabled(
     tx,
     'ACCOUNTING_POSTING'
    );

   }


   await activeLocation(tx,user,locationId);

   await tx.$executeRaw`

    SELECT pg_advisory_xact_lock(

     hashtext(${'r12-accounting:'+sourceId})

    )

   `;

   const events=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12AccountingReadiness"

    WHERE "eventType"=${eventType}

      AND "sourceId"=${sourceId}::uuid

      AND "locationId"=${locationId}::uuid

   `;

   if(events.length!==1){

    throw new BadRequestException(
     'Unique accounting event not found'
    );

   }

   const event=events[0];
   // The sole owner cannot post a journal for their own source event.
   // Owner-verified wholesale payments must have an owner/system draft,
   // so the assigned central operator can post that exact approved evidence.
   if(centralOwnerId&&event.actorId===centralOwnerId)
    throw new ForbiddenException('Owner-originated evidence requires the original owner preparation workflow');

   if(event.evidenceState!=='EVIDENCE_PRESENT'){

    throw new ConflictException(
     'Authoritative economic evidence requires review'
    );

   }

   const mapping=r12AccountMap(
    locationId,event.proposedLines
   );

   // R12_F5E_COGS_PREPARATION_CLASSIFICATION

   if(
    eventType==='COMMERCIAL_COGS_ALLOCATION'&&
    r12StatementClassMap()[
     mapping.COST_OF_GOODS_SOLD
    ]!=='COGS'
   ){

    throw new ConflictException(
     'Approved COGS account classification required'
    );

   }

   const existing=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12AccountingReviewRegister"

    WHERE "eventType"=${eventType}

      AND "sourceId"=${sourceId}::uuid

      AND "locationId"=${locationId}::uuid

      AND "status" IN ('PENDING','POSTED')

    ORDER BY "createdAt" DESC

   `;

   if(existing.length){

    const prior=existing[0];

    if(automation)return jsonSafe({...prior,replayed:true});

    if(
     prior.preparedById===user.id&&
     prior.note===note&&
     sameAccountMap(prior.accountMap,mapping)
    ){

     return jsonSafe({...prior,replayed:true});

    }

    throw new ConflictException(
     'Accounting review already exists for this economic event'
    );

   }

   if(automation){
    const older=await tx.$queryRaw<Row[]>`
     SELECT "id" FROM "R12AccountingPostingReview"
     WHERE "eventType"=${eventType} AND "sourceId"=${sourceId}::uuid AND "locationId"=${locationId}::uuid LIMIT 1
    `;
    if(older.length)throw new ConflictException('A previously decided review requires manual resolution');
   }
   const preparedBy=automation?AUTOMATION_PREPARER_ID:user.id;
   const reviewId=randomUUID();

   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12AccountingPostingReview"(

     "id",

     "locationId",

     "eventType",

     "sourceId",

     "eventAt",

     "cutoverAt",

     "accountMap",

     "note",

     "preparedById"

    )

    VALUES(

     ${reviewId}::uuid,

     ${locationId}::uuid,

     ${eventType},

     ${sourceId}::uuid,

     ${new Date(event.eventAt)},

     ${cutover},

     ${JSON.stringify(mapping)}::jsonb,

     ${note},

     ${preparedBy}::uuid

    )

    RETURNING *

   `;

   await audit(
    tx,user,
    automation?'R22_ACCOUNTING_AUTOMATED_REVIEW_PREPARED':'R12_ACCOUNTING_REVIEW_PREPARED',
    'R12AccountingPostingReview',
    reviewId,
    {
     locationId,
     eventType,
     sourceId,
     accountMap:mapping,
     note,
     preparedById:preparedBy,
     preparationMode:automation?'AUTOMATIC_POLICY':central?'ASSIGNED_CENTRAL_PREPARATION':'MANUAL',
     recoveryRequestedBy:automation?.requestedBy??null,
     automationPolicyVersion:automation?.version??null,
     journalPosted:false
    }
   );

   return jsonSafe(rows[0]);

  });

 }

 @Get('accounting/financial-readiness/:id')
 @Roles(...APPROVAL_ROLES)
 async financialReadinessWorkspace(@Param('id') rawId:string,@CurrentUser() user:Principal){
  requireRole(user,APPROVAL_ROLES);
  const locationId=uuid(rawId);
  return this.transact(async tx=>jsonSafe(await financialReadiness(tx,user,locationId)));
 }

 @Post('accounting/opening/owner-authorize')
 @Roles('SUPER_ADMIN')
 async ownerAuthorizeOpeningJournals(@Body() body:any,@CurrentUser() user:Principal){
  requireRole(user,['SUPER_ADMIN']);
  const locationId=uuid(body?.locationId);
  const cutover=financialCutover();
  if(body?.cutover!==cutover.toISOString()||body?.openingBalanceReconciled!==true||
     body?.confirmation!=='POST SELECTED OPENING JOURNALS'){
   throw new BadRequestException('Explicit opening reconciliation confirmation and current cutover required');
  }
  const reference=requireReference(body?.reconciliationReference,'reconciliation document reference');
  const reason=field(body?.ownerReason,10,500,'owner authorization reason');
  if(!Array.isArray(body?.items)||body.items.length<1||body.items.length>6)throw new BadRequestException('Select one to six opening reviews');
  const items:{reviewId:string;sourceId:string;amount:string;valuationReference:string}[]=body.items.map((i:any)=>{
   const amount=field(i?.amount,1,20,'opening journal amount');
   if(!/^\d{1,12}(\.\d{1,2})?$/.test(amount)||!new Prisma.Decimal(amount).gt(0))throw new BadRequestException('Invalid opening amount');
   return {reviewId:uuid(i?.reviewId),sourceId:uuid(i?.sourceId),amount,valuationReference:requireReference(i?.valuationReference,'valuation reference')};
  });
  if(new Set(items.map(i=>i.reviewId)).size!==items.length||new Set(items.map(i=>i.sourceId)).size!==items.length){
   throw new BadRequestException('Duplicate selected opening review');
  }
  const total=items.reduce((n,i)=>n.add(i.amount),new Prisma.Decimal(0));
  if(typeof body?.expectedTotal!=='string'||!/^\d{1,14}(\.\d{1,2})?$/.test(body.expectedTotal)||!total.eq(body.expectedTotal)){
   throw new ConflictException('Selected opening total changed; refresh');
  }
  await this.transact(async tx=>{
   await activeLocation(tx,user,locationId);
   await reauthenticateOwner(tx,user,body);
  });
  const results:Row[]=[];
  for(const item of items){
   try{
    const note='[OPENING_BALANCE_RECONCILED] Valuation reference: '+item.valuationReference+
     '; Reconciliation evidence: '+reference+'; Owner authorization: '+reason;
    const result=await this.decideReviewInternal(item.reviewId,{decision:'POSTED',note},user,undefined,{
     ...body,locationId,sourceId:item.sourceId,amount:item.amount,valuationReference:item.valuationReference,reconciliationReference:reference
    });
    results.push({reviewId:item.reviewId,sourceId:item.sourceId,status:'POSTED',journalId:result.journalId,replayed:Boolean(result.replayed)});
   }catch(error){
    results.push({reviewId:item.reviewId,sourceId:item.sourceId,status:'BLOCKED',message:automationError(error)});
   }
  }
  return {selected:items.length,posted:results.filter(r=>r.status==='POSTED').length,results};
 }

 @Post('accounting/reviews/:id/decision')
 @Roles(...APPROVAL_ROLES,'RETAIL_CENTRAL_OPERATOR')
 async decideAccountingReview(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  return this.decideReviewInternal(rawId,body,user);
 }

 private async decideReviewInternal(rawId:string,body:any,user:Principal,automation?:AutomationContext,ownerOpening?:Row){
  const central=!hasRole(user,APPROVAL_ROLES)&&centralExpenseRole(user);
  if(!central)requireRole(user,APPROVAL_ROLES);
  if(central&&(automation||ownerOpening))throw new ForbiddenException('Owner-only accounting authorization');

  const reviewId=uuid(rawId);

  const decision=field(
   body?.decision,3,20,'accounting decision'
  );

  if(!['POSTED','REJECTED'].includes(decision)){

   throw new BadRequestException(
    'POSTED or REJECTED required'
   );

  }

  if(decision==='POSTED'&&!r12AccountingEnabled()){

   throw new ConflictException(
    'Authoritative accounting execution is disabled'
   );

  }

  const note=field(
   body?.note,20,1000,'accounting decision note'
  );

  return this.transact(async tx=>{

   if(automation)await assertAutomationContext(tx,automation,user);
   const reviews=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12AccountingPostingReview"

    WHERE "id"=${reviewId}::uuid

    FOR UPDATE

   `;

   if(reviews.length!==1){

    throw new BadRequestException(
     'Accounting review not found'
    );

   }

   const review=reviews[0];

   // A verified wholesale payment's source actor is the verifying owner.
   // The original ledger guard disallows that owner from posting it. The
   // central account may post only an exact owner- or system-prepared review
   // of that immutable verified payment, never a self-prepared or other journal.
   let verifiedPaymentOwnerId:string|null=null;
   if(central){
    if(decision!=='POSTED'||review.eventType!=='WHOLESALE_PAYMENT')
     throw new ForbiddenException('Independent owner accounting decision required');
    const ownerId=await centralAccountingOwner(tx,user,review.locationId);
    if(review.preparedById!==ownerId&&review.preparedById!==AUTOMATION_PREPARER_ID)
     throw new ForbiddenException('Owner or owner-authorized system review required');
    const live=await tx.$queryRaw<Row[]>`
     SELECT "actorId","evidenceState" FROM "R12AccountingReadiness"
     WHERE "eventType"='WHOLESALE_PAYMENT'
       AND "sourceId"=${review.sourceId}::uuid AND "locationId"=${review.locationId}::uuid
    `;
    // This register creates WHOLESALE_PAYMENT events only for VERIFIED
    // payment decisions. Recheck the original verification as well.
    const proof=await tx.$queryRaw<Row[]>`
     SELECT v.id FROM "WholesalePaymentVerification" v
     JOIN "WholesalePayment" p ON p.id=v."paymentId"
     JOIN "WholesaleInvoice" i ON i.id=p."invoiceId"
     JOIN "WholesaleOrder" o ON o.id=i."orderId"
     WHERE v.id=${review.sourceId}::uuid AND v."decision"='VERIFIED'
       AND v."decidedById"=${ownerId}::uuid AND o."warehouseId"=${review.locationId}::uuid
       AND v."amount"=p."amount" AND p."recordedById"<>v."decidedById"
    `;
    if(live.length!==1||live[0].actorId!==ownerId||
       live[0].evidenceState!=='EVIDENCE_PRESENT'||proof.length!==1)
     throw new ConflictException('Current independently verified owner payment evidence required');
    verifiedPaymentOwnerId=ownerId;
   }

   if(ownerOpening){
    if(automation||decision!=='POSTED'||review.eventType!=='INVENTORY_OPENING'||
      review.locationId!==ownerOpening.locationId||review.sourceId!==ownerOpening.sourceId)
     throw new ConflictException('Opening review scope changed');
    const rows=await tx.$queryRaw<Row[]>`
     SELECT amount::text AS amount,"documentReference","evidenceState" FROM "R12AccountingValuationEvidence"
     WHERE "costEventId"=${review.sourceId}::uuid AND "locationId"=${review.locationId}::uuid AND "eventType"='INVENTORY_OPENING'
    `;
    if(rows.length!==1||rows[0].evidenceState!=='EVIDENCE_PRESENT'||
       !new Prisma.Decimal(rows[0].amount).eq(ownerOpening.amount)||
       rows[0].documentReference!==ownerOpening.valuationReference)
     throw new ConflictException('Opening valuation evidence changed; refresh');
   }

   if(automation){
    if(decision!=='POSTED'||review.preparedById!==AUTOMATION_PREPARER_ID)
     throw new ConflictException('Only system-prepared routine reviews may be posted automatically');
    const live=await tx.$queryRaw<Row[]>`
     SELECT * FROM "R12AccountingReadiness"
     WHERE "locationId"=${review.locationId}::uuid AND "eventType"=${review.eventType} AND "sourceId"=${review.sourceId}::uuid
    `;
    if(live.length!==1||!routineEligible(live[0],automation))
     throw new ConflictException('Routine posting policy does not permit this event; manual review required');
   }

   if(decision==='POSTED'){
    if(isPayrollAccountingEvent(review.eventType)){

     await assertPayrollOperationEnabled(
      tx,
      'ACCOUNTING_POSTING'
     );

    }
   }


   await activeLocation(
    tx,user,review.locationId
   );

   const previous=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12AccountingPostingDecision"

    WHERE "reviewId"=${reviewId}::uuid

   `;

   if(previous.length){

    const prior=previous[0];

    if(
     prior.decidedById!==user.id||
     prior.decision!==decision||
     prior.note!==note
    ){

     throw new ConflictException(
      'Accounting decision already recorded'
     );

    }

    return jsonSafe({...prior,replayed:true});

   }

   if(review.preparedById===user.id&&!ownerOpening){

    throw new ForbiddenException(
     'You cannot approve your own accounting review'
    );

   }

   if(decision==='POSTED'){

    const approvedCutover=r12AccountingCutover();

    if(
     approvedCutover.getTime()!==
     new Date(review.cutoverAt).getTime()
    ){

     throw new ConflictException(
      'Accounting cutover changed; reject and prepare a new review'
     );

    }

    const mapping=r12AccountMap(

     review.locationId,

     review.lines

    );

    // R12_F5E_COGS_APPROVAL_CLASSIFICATION

    if(
     review.eventType==='COMMERCIAL_COGS_ALLOCATION'&&
     r12StatementClassMap()[
      mapping.COST_OF_GOODS_SOLD
     ]!=='COGS'
    ){

     throw new ConflictException(
      'Approved COGS account classification required'
     );

    }

    if(!sameAccountMap(mapping,review.accountMap)){

     throw new ConflictException(
      'Approved account mapping changed; prepare a new review'
     );

    }

   }

   if(ownerOpening){
    await recordFinancialOwnerDecision(tx,user,ownerOpening,'OPENING_JOURNAL_POST',reviewId,ownerOpening.reconciliationReference,note);
   }
   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12AccountingPostingDecision"(

     "reviewId",

     "decision",

     "note",

     "decidedById"

    )

    VALUES(

     ${reviewId}::uuid,

     ${decision},

     ${note},

     ${user.id}::uuid

    )

    RETURNING *

   `;

   const result=rows[0];

   await audit(
    tx,user,
    ownerOpening?'R22_OWNER_OPENING_JOURNAL_POSTED':automation?'R22_ACCOUNTING_POLICY_POSTED':'R12_ACCOUNTING_'+decision,
    'R12AccountingPostingReview',
    reviewId,
    {
     locationId:review.locationId,
     eventType:review.eventType,
     sourceId:review.sourceId,
     journalId:result.journalId??null,
     note,
     postingMode:ownerOpening?'OWNER_DIRECT_OPENING':automation?'OWNER_PREAUTHORIZED_ROUTINE':central?'OWNER_VERIFIED_PAYMENT_POSTING':'MANUAL_INDEPENDENT',
     verifiedPaymentOwnerId,
     automationPolicyVersion:automation?.version??null,
     journalPosted:decision==='POSTED'
    }
   );

   return jsonSafe(result);

  });

 }





 // R12_I_DOCUMENTARY_RECONCILIATION

 @Post('accounting/reconciliation/evidence')
 @Roles(...APPROVAL_ROLES)
 async prepareReconciliationEvidence(
  @Body() body:Record<string,unknown>,
  @CurrentUser() user:Principal
 ){

  requireRole(user,APPROVAL_ROLES);

  const locationId=uuid(String(body.locationId??''));
  const requestId=uuid(String(body.requestId??''));

  assertLocation(user,locationId);

  const role=String(body.accountRole??'').trim();

  const allowed=[
   'RETAIL_CASH',
   'RETAIL_CARD_CLEARING',
   'RETAIL_OTHER_CLEARING',
   'RETAIL_SETTLEMENT_BANK',
   'ACCOUNTS_RECEIVABLE',
   'PETTY_CASH',
   'ACCOUNTS_PAYABLE',
   'GOODS_RECEIVED_NOT_INVOICED',
   'CUSTOMER_CREDIT_LIABILITY',
   'RETAIL_REFUND_LIABILITY',
   'LANDED_COST_PAYABLE'
  ];

  if(!allowed.includes(role)){
   throw new ConflictException('Unsupported reconciliation role');
  }

  const reference=String(body.evidenceReference??'').trim();
  const note=String(body.note??'').trim();
  const amount=String(body.operationalBalance??'').trim();

  if(
   reference.length<3||
   reference.length>200||
   note.length<20||
   note.length>2000||
   !/^-?\d{1,12}(\.\d{1,2})?$/.test(amount)
  ){
   throw new ConflictException('Invalid reconciliation evidence');
  }

  const evidenceType=String(body.evidenceType??'');

  if(![
   'CASH_COUNT',
   'BANK_STATEMENT',
   'SETTLEMENT_STATEMENT',
   'RECEIVABLE_REGISTER',
   'PAYABLE_REGISTER',
   'LIABILITY_REGISTER',
   'DUMMY_RESET_DOCUMENT',
   'OTHER_DOCUMENT'
  ].includes(evidenceType)){
   throw new ConflictException('Unsupported evidence type');
  }

  const cutover=r12AccountingCutover();

  let configured:Record<string,Record<string,string>>;

  try{
   configured=JSON.parse(
    runtimeSetting('R12_ACCOUNTING_ACCOUNT_MAP')??'{}'
   );
  }catch{
   throw new ConflictException('Invalid account mapping');
  }

  const accountCode=configured?.[locationId]?.[role];

  if(
   typeof accountCode!=='string'||
   !/^[A-Za-z0-9_-]{2,32}$/.test(accountCode)
  ){
   throw new ConflictException('Account mapping unavailable');
  }

  return this.transact(async tx=>{

   await activeLocation(tx,user,locationId);

   const existing=await tx.$queryRaw<Row[]>`
    SELECT "id"
    FROM "R12OperationalReconciliationEvidence"
    WHERE "id"=${requestId}::uuid
   `;

   if(existing.length){
    throw new ConflictException('Evidence request already recorded');
   }

   const snapshot=JSON.stringify({
    evidenceType,
    documentReference:reference,
    reportedOperationalBalance:amount,
    evidenceOrigin:'USER_SUBMITTED_DOCUMENT',
    authoritativeOperationalSource:false
   });

   await tx.$executeRaw`
    INSERT INTO "R12OperationalReconciliationEvidence"(
     "id",
     "locationId",
     "cutoverAt",
     "accountRole",
     "accountCode",
     "ledgerBalance",
     "operationalBalance",
     "evidenceReference",
     "evidenceSnapshot",
     "note",
     "preparedById"
    )
    VALUES(
     ${requestId}::uuid,
     ${locationId}::uuid,
     ${cutover}::timestamp,
     ${role},
     ${accountCode},
     r12_h_ledger_balance(
      ${locationId}::uuid,
      ${accountCode},
      ${cutover}::timestamp
     ),
     ${amount}::numeric,
     ${reference},
     ${snapshot}::jsonb,
     ${note},
     ${user.id}::uuid
    )
   `;

   return {
    id:requestId,
    documentReviewStatus:'PENDING',
    operationalSourceCertified:false,
    financialCompletionAuthorized:false
   };

  });

 }

 @Post('accounting/reconciliation/evidence/:id/review')
 @Roles(...APPROVAL_ROLES)
 async reviewReconciliationDocument(
  @Param('id') rawId:string,
  @Body() body:Record<string,unknown>,
  @CurrentUser() user:Principal
 ){

  requireRole(user,APPROVAL_ROLES);

  const evidenceId=uuid(rawId);
  const decision=String(body.decision??'');
  const reference=String(body.documentReference??'').trim();
  const note=String(body.note??'').trim();

  if(
   !['REVIEWED','REJECTED'].includes(decision)||
   reference.length<3||
   reference.length>200||
   note.length<20||
   note.length>2000
  ){
   throw new ConflictException('Invalid documentary review');
  }

  return this.transact(async tx=>{

   const rows=await tx.$queryRaw<Row[]>`
    SELECT "locationId","preparedById"
    FROM "R12OperationalReconciliationEvidence"
    WHERE "id"=${evidenceId}::uuid
    FOR UPDATE
   `;

   if(rows.length!==1){
    throw new ConflictException('Evidence unavailable');
   }

   const locationId=String(rows[0].locationId);

   assertLocation(user,locationId);

   await activeLocation(tx,user,locationId);

   if(String(rows[0].preparedById)===user.id){
    if(decision!=='REVIEWED'||body.ownerConfirmation!=='AUTHORIZE AS OWNER'){
     throw new ConflictException('Independent review or scoped owner documentary authorization required');
    }
    await recordFinancialOwnerDecision(tx,user,body,'DOCUMENT_REVIEW',evidenceId,reference,note);
   }

   await tx.$executeRaw`
    INSERT INTO "R12ReconciliationDocumentReview"(
     "evidenceId",
     "decision",
     "documentReference",
     "note",
     "reviewedById"
    )
    VALUES(
     ${evidenceId}::uuid,
     ${decision},
     ${reference},
     ${note},
     ${user.id}::uuid
    )
   `;

   return {
    evidenceId,
    documentReviewStatus:decision,
    operationalSourceCertified:false,
    financialCompletionAuthorized:false
   };

  });

 }

 @Get('accounting/reconciliation/:id')
 @Roles(...APPROVAL_ROLES)
 async operationalReconciliationRegister(
  @Param('id') rawId:string,
  @CurrentUser() user:Principal
 ){

  requireRole(user,APPROVAL_ROLES);

  const locationId=uuid(rawId);

  assertLocation(user,locationId);

  return this.transact(async tx=>{

   const location=await activeLocation(
    tx,user,locationId
   );

   const coverage=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12OpeningReconciliationCoverage"
    WHERE "locationId"=${locationId}::uuid
    ORDER BY "accountRole"

   `;

   const evidence=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12ReconciliationDocumentRegister"
    WHERE "locationId"=${locationId}::uuid
    ORDER BY "createdAt" DESC
    LIMIT 500

   `;

   const events=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12CutoverEconomicEventRegister"
    WHERE "locationId"=${locationId}::uuid
    ORDER BY "eventAt" DESC,"eventType","sourceId"
    LIMIT 500

   `;

   const eventSummary=await tx.$queryRaw<Row[]>`

    SELECT
     "cutoverScope",
     "eventType",
     "authoritativelyPosted",
     "verifiedHistoricalMatch",
     COUNT(*)::integer AS "count",
     COALESCE(SUM("amount"),0)::text AS "amount"

    FROM "R12CutoverEconomicEventRegister"

    WHERE "locationId"=${locationId}::uuid

    GROUP BY
     "cutoverScope",
     "eventType",
     "authoritativelyPosted",
     "verifiedHistoricalMatch"

    ORDER BY "cutoverScope","eventType"

   `;

   const unresolved=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12AccountingUnresolvedEvidence"
    WHERE "locationId"=${locationId}::uuid
    ORDER BY "eventAt" DESC
    LIMIT 500

   `;

   const unresolvedCount=await tx.$queryRaw<Row[]>`

    SELECT COUNT(*)::integer AS "count"
    FROM "R12AccountingUnresolvedEvidence"
    WHERE "locationId"=${locationId}::uuid

   `;

   const journals=await tx.$queryRaw<Row[]>`

    SELECT
     COUNT(DISTINCT j."id")::integer AS "journalCount",
     COUNT(l."id")::integer AS "lineCount",
     COALESCE(SUM(l."debit"),0)::text AS "debit",
     COALESCE(SUM(l."credit"),0)::text AS "credit"

    FROM "FinanceJournal" j

    LEFT JOIN "FinanceJournalLine" l
     ON l."journalId"=j."id"

    WHERE j."locationId"=${locationId}::uuid
     AND j."status"::text='POSTED'

   `;

   const ledger=await tx.$queryRaw<Row[]>`

    SELECT
     l."accountCode",
     COALESCE(SUM(l."debit"),0)::text AS "debit",
     COALESCE(SUM(l."credit"),0)::text AS "credit",
     COALESCE(
      SUM(l."debit"-l."credit"),0
     )::text AS "balance"

    FROM "FinanceJournal" j

    JOIN "FinanceJournalLine" l
     ON l."journalId"=j."id"

    WHERE j."locationId"=${locationId}::uuid
     AND j."status"::text='POSTED'

    GROUP BY l."accountCode"

    ORDER BY l."accountCode"

   `;

   const historicalDeclarations=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12HistoricalCutoverGovernanceRegister"
    WHERE "locationId"=${locationId}::uuid
    ORDER BY "createdAt" DESC
    LIMIT 500

   `;

   const openingDeclarations=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12OpeningBalanceGovernanceRegister"
    WHERE "locationId"=${locationId}::uuid
    ORDER BY "createdAt" DESC
    LIMIT 500

   `;

   return {

    location,

    cutoverAt:r12AccountingCutover(),

    coverage,
    evidence,
    events,
    eventSummary,
    unresolved,
    unresolvedCount:unresolvedCount[0]?.count??0,
    journals:journals[0],
    ledger,
    historicalDeclarations,
    openingDeclarations,

    detailRowLimit:500,

    operationalSourceCertified:false,
    openingBalancesCertified:false,
    historicalReconciliationCertified:false,
    financialCompletionActivated:false,
    automaticClosure:false,

    limitations:[
     'Operational source certification remains restricted.',
     'Ledger balances do not establish operational balances.',
     'Historical classification does not constitute accounting recognition.',
     'No financial period closure is authorized by this register.'
    ]

   };

  });

 }

 @Get('accounting/completion/:id')
 @Roles('SUPER_ADMIN')
 async financeCompletionRegister(
  @Param('id') rawId:string,
  @CurrentUser() user:Principal
 ){

  requireRole(user,['SUPER_ADMIN']);

  const locationId=uuid(rawId);

  assertLocation(user,locationId);

  return this.transact(async tx=>{

   const cases=await tx.$queryRaw<Row[]>`

    SELECT c.*,

     EXISTS (

      SELECT 1
      FROM "R12VerifiedHistoricalMatch" h
      WHERE h."caseId"=c."id"

     ) AS "currentlyVerified"

    FROM "R12FinanceCompletionRegister" c

    WHERE c."locationId"=${locationId}::uuid

    ORDER BY c."createdAt" DESC

    LIMIT 500

   `;

   const historicalCandidates=await tx.$queryRaw<Row[]>`

    SELECT

     e."eventType",
     e."sourceId",
     e."reference",
     e."eventAt",
     e."amount",
     j."id" AS "journalId",
     j."externalKey"

    FROM "R12AccountingEventRegister" e

    JOIN "FinanceJournal" j
      ON j."locationId"=e."locationId"
      AND lower(trim(j."sourceId"))=e."sourceId"::text

    WHERE e."locationId"=${locationId}::uuid
      AND j."status"::text='POSTED'
      AND e."evidenceState"='EVIDENCE_PRESENT'
      AND e."eventAt"<r22e_accounting_cutover() AND j."createdAt"<r22e_accounting_cutover()

      AND NOT EXISTS (

       SELECT 1
       FROM "R12AccountingPostedEvent" p

       WHERE p."eventType"=e."eventType"
         AND p."sourceId"=e."sourceId"
         AND p."locationId"=e."locationId"

      )

      AND NOT EXISTS (

       SELECT 1
       FROM "R12VerifiedHistoricalMatch" h

       WHERE h."eventType"=e."eventType"
         AND h."sourceId"=e."sourceId"
         AND h."locationId"=e."locationId"

      )

    ORDER BY e."eventAt" DESC

    LIMIT 250

   `;

   const manualJournals=await tx.$queryRaw<Row[]>`

    SELECT j.*

    FROM "FinanceJournal" j

    JOIN "R12FinancialJournalIntegrity" v
      ON v."journalId"=j."id"

    WHERE j."locationId"=${locationId}::uuid
      AND upper(trim(j."sourceType"))='MANUAL'
      AND j."sourceId" IS NULL
      AND j."status"::text='POSTED'
      AND v."integrityStatus"='BALANCED'

      AND NOT EXISTS (

       SELECT 1
       FROM "R12FinanceCompletionRegister" c

       WHERE c."candidateJournalId"=j."id"
         AND c."kind"='MANUAL_COMPENSATION'
         AND c."status"='ACCEPTED'

      )

    ORDER BY j."createdAt" DESC

    LIMIT 250

   `;

   return jsonSafe({

    cases,
    historicalCandidates,
    manualJournals,

    exactHistoricalMatchEnabled:r12AccountingEnabled()&&Boolean(runtimeSetting('R12_ACCOUNTING_CUTOVER_AT')),
    canOwnerAuthorize:await soleOwner(tx,user),
    completionEnabled:
     runtimeSetting('R12_FINANCE_COMPLETION_ENABLED')==='true',

    compensationEnabled:
     runtimeSetting('R12_FINANCE_COMPLETION_ENABLED')==='true'&&
     r12AccountingEnabled(),

    automaticClosure:false

   });

  });

 }

 @Post('accounting/completion')
 @Roles('SUPER_ADMIN')
 async prepareFinanceCompletion(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,['SUPER_ADMIN']);

  const requestId=uuid(body?.requestId);
  const locationId=uuid(body?.locationId);

  assertLocation(user,locationId);

  const kind=field(body?.kind,3,40,'case type');
  const scopedMatch=kind==='HISTORICAL_MATCH';
  if(!scopedMatch){
   requireRole(user,['SUPER_ADMIN']);
   if(runtimeSetting('R12_FINANCE_COMPLETION_ENABLED')!=='true')throw new ConflictException('Financial completion execution is disabled');
  }else if(!r12AccountingEnabled())throw new ConflictException('Accounting posting and approved cutover required');

  if(![
   'HISTORICAL_MATCH',
   'ACCOUNTING_EXCEPTION',
   'MANUAL_COMPENSATION',
   'CLOSING_REVIEW'
  ].includes(kind)){
   throw new BadRequestException('Invalid case type');
  }

  const note=field(body?.note,20,1000,'finance note');

  const documentReference=field(
   body?.documentReference,3,200,'document reference'
  );

  const sourceType=body?.sourceType
   ?field(body.sourceType,3,80,'source type')
   :null;

  const sourceId=body?.sourceId
   ?uuid(body.sourceId)
   :null;

  const journalId=body?.candidateJournalId
   ?uuid(body.candidateJournalId)
   :null;

  let from:string|null=null;
  let until:string|null=null;

  if(kind==='CLOSING_REVIEW'){

   if(
    !r12FinancialDate(body?.from)||
    !r12FinancialDate(body?.until)
   ){
    throw new BadRequestException(
     'Valid financial period required'
    );
   }

   from=body.from;
   until=body.until;

  }

  return this.transact(async tx=>{

   await tx.$executeRaw`

    SELECT pg_advisory_xact_lock(
     hashtext(${'r12-f4-request:'+requestId})
    )

   `;

   const prior=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12FinanceCompletionCase"
    WHERE "id"=${requestId}::uuid

   `;

   if(prior.length){

    const p=prior[0];

    const dateOnly=(v:any)=>
     v?new Date(v).toISOString().slice(0,10):null;

    if(
     p.preparedById!==user.id||
     p.locationId!==locationId||
     p.kind!==kind||
     p.sourceType!==sourceType||
     p.sourceId!==sourceId||
     p.candidateJournalId!==journalId||
     p.note!==note||
     p.documentReference!==documentReference||
     dateOnly(p.periodStart)!==from||
     dateOnly(p.periodEnd)!==until
    ){
     throw new ConflictException(
      'Finance request identifier already used'
     );
    }

    return jsonSafe({...p,replayed:true});

   }

   let mapping:Record<string,string>={};

   if(kind==='HISTORICAL_MATCH'){

    if(!sourceType||!sourceId||!journalId){
     throw new BadRequestException(
      'Source event and candidate journal required'
     );
    }

    const events=await tx.$queryRaw<Row[]>`

     SELECT *
     FROM "R12AccountingReadiness"

     WHERE "eventType"=${sourceType}
       AND "sourceId"=${sourceId}::uuid
       AND "locationId"=${locationId}::uuid

    `;

    if(events.length!==1){
     throw new BadRequestException(
      'Unique accounting event required'
     );
    }

    await assertHistoricalCaseEligible(tx,locationId,sourceType,sourceId,journalId);
    mapping=r12AccountMap(
     locationId,
     events[0].proposedLines
    );

   }

   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12FinanceCompletionCase"(

     "id",
     "locationId",
     "kind",
     "sourceType",
     "sourceId",
     "candidateJournalId",
     "periodStart",
     "periodEnd",
     "documentReference",
     "note",
     "accountMap",
     "preparedById"

    )

    VALUES(

     ${requestId}::uuid,
     ${locationId}::uuid,
     ${kind},
     ${sourceType},
     ${sourceId}::uuid,
     ${journalId}::uuid,
     ${from}::date,
     ${until}::date,
     ${documentReference},
     ${note},
     ${JSON.stringify(mapping)}::jsonb,
     ${user.id}::uuid

    )

    RETURNING *

   `;

   await audit(
    tx,user,
    'R12_FINANCIAL_COMPLETION_PREPARED',
    'R12FinanceCompletionCase',
    requestId,
    {
     kind,
     locationId,
     sourceType,
     sourceId,
     journalId,
     documentReference,
     financialEffect:false
    }
   );

   return jsonSafe(rows[0]);

  });

 }

 @Post('accounting/completion/:id/decision')
 @Roles('SUPER_ADMIN')
 async decideFinanceCompletion(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,['SUPER_ADMIN']);

  const caseId=uuid(rawId);

  const decision=field(
   body?.decision,3,20,'decision'
  );

  if(!['ACCEPTED','REJECTED'].includes(decision)){
   throw new BadRequestException('Invalid decision');
  }

  const note=field(body?.note,20,1000,'decision note');

  const reference=field(
   body?.documentReference,3,200,'decision reference'
  );

  return this.transact(async tx=>{

   const cases=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12FinanceCompletionCase"

    WHERE "id"=${caseId}::uuid

    FOR UPDATE

   `;

   if(cases.length!==1){
    throw new BadRequestException('Finance case not found');
   }

   const c=cases[0];

   assertLocation(user,c.locationId);

   if(c.kind!=='HISTORICAL_MATCH'){
    requireRole(user,['SUPER_ADMIN']);
    if(runtimeSetting('R12_FINANCE_COMPLETION_ENABLED')!=='true')throw new ConflictException('Financial completion execution is disabled');
   }else if(!r12AccountingEnabled())throw new ConflictException('Accounting posting and approved cutover required');

   const sameActor=c.preparedById===user.id;
   if(sameActor&&!(c.kind==='HISTORICAL_MATCH'&&decision==='ACCEPTED'&&body?.ownerConfirmation==='AUTHORIZE AS OWNER')){
    throw new ForbiddenException('Independent finance review or scoped owner historical authorization required');
   }
   const prior=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12FinanceCompletionDecision"

    WHERE "caseId"=${caseId}::uuid

   `;

   if(prior.length){

    const p=prior[0];

    if(
     p.decision!==decision||
     p.note!==note||
     p.documentReference!==reference||
     p.decidedById!==user.id
    ){
     throw new ConflictException(
      'Finance decision already recorded'
     );
    }

    return jsonSafe({...p,replayed:true});

   }

   if(decision==='ACCEPTED'){

    if(c.kind==='MANUAL_COMPENSATION'){

     if(!r12AccountingEnabled()){
      throw new ConflictException(
       'General ledger posting is disabled'
      );
     }

     const classes=r12StatementClassMap();

     for(const line of c.snapshot as Row[]){

      if(!Object.prototype.hasOwnProperty.call(
       classes,line.accountCode
      )){
       throw new ConflictException(
        'Approved account classification required: '+
        line.accountCode
       );
      }

     }

    }

    if(c.kind==='HISTORICAL_MATCH'){
     await assertHistoricalCaseEligible(tx,c.locationId,c.sourceType,c.sourceId,c.candidateJournalId);
     const events=await tx.$queryRaw<Row[]>`

      SELECT *
      FROM "R12AccountingReadiness"

      WHERE "eventType"=${c.sourceType}
        AND "sourceId"=${c.sourceId}::uuid
        AND "locationId"=${c.locationId}::uuid

     `;

     if(events.length!==1){
      throw new ConflictException(
       'Historical accounting evidence unavailable'
      );
     }

     const currentMap=r12AccountMap(
      c.locationId,
      events[0].proposedLines
     );

     if(!sameAccountMap(currentMap,c.accountMap)){
      throw new ConflictException(
       'Account mapping changed; prepare a new case'
      );
     }

    }

   }

   if(sameActor){
    await recordFinancialOwnerDecision(tx,user,body,'HISTORICAL_MATCH',caseId,reference,note);
   }
   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12FinanceCompletionDecision"(

     "caseId",
     "decision",
     "note",
     "documentReference",
     "decidedById"

    )

    VALUES(

     ${caseId}::uuid,
     ${decision},
     ${note},
     ${reference},
     ${user.id}::uuid

    )

    RETURNING *

   `;

   await audit(
    tx,user,
    'R12_FINANCIAL_COMPLETION_'+decision,
    'R12FinanceCompletionCase',
    caseId,
    {
     locationId:c.locationId,
     kind:c.kind,
     documentReference:reference,
     journalId:rows[0].journalId??null,
     periodLocked:false,
     allocationAutomaticallyResolved:false
    }
   );

   return jsonSafe(rows[0]);

  });

 }

 @Get('accounting/statements/:id')
 @Roles(...APPROVAL_ROLES)
 async financialStatements(

  @Param('id') rawId:string,

  @Query('from') rawFrom:string,

  @Query('until') rawUntil:string,

  @CurrentUser() user:Principal

 ){

  requireRole(user,APPROVAL_ROLES);

  const enterprise=rawId==='enterprise';

  let locationId:string|null=null;

  if(enterprise){

   if(!user.roles.includes('SUPER_ADMIN')){

    throw new ForbiddenException(
     'Consolidated enterprise reporting requires super administrator authorization'
    );

   }

  }else{

   locationId=uuid(rawId);

   assertLocation(user,locationId);

  }

  if(
   !r12FinancialDate(rawFrom)||
   !r12FinancialDate(rawUntil)
  ){

   throw new BadRequestException(
    'Valid UTC financial reporting dates required'
   );

  }

  const days=(

   new Date(rawUntil).getTime()-

   new Date(rawFrom).getTime()

  )/86400000;

  if(days<=0||days>366){

   throw new BadRequestException(
    'Reporting period must contain 1 to 366 days'
   );

  }

  const classMap=r12StatementClassMap();

  return this.transact(async tx=>{

   let location:Row|null=null;

   if(locationId){

    location=await tx.location.findUnique({

     where:{id:locationId},

     select:{

      id:true,

      code:true,

      name:true,

      active:true

     }

    });

    if(!location){

     throw new BadRequestException(
      'Financial reporting location not found'
     );

    }

   }

   // All amounts are sourced from actual posted journals.
   // Proposed accounting lines and staged batches are excluded.

   const ledger=await tx.$queryRaw<Row[]>`

    SELECT

     j."locationId",

     l."accountCode",

     COALESCE(SUM(

      l."debit"-l."credit"

     ) FILTER (

      WHERE j."createdAt"<${rawFrom}::date

     ),0) AS "openingNetDebit",

     COALESCE(SUM(l."debit") FILTER (

      WHERE j."createdAt">=${rawFrom}::date

     ),0) AS "periodDebit",

     COALESCE(SUM(l."credit") FILTER (

      WHERE j."createdAt">=${rawFrom}::date

     ),0) AS "periodCredit",

     COALESCE(SUM(

      l."debit"-l."credit"

     ),0) AS "closingNetDebit"

    FROM "FinanceJournal" j

    JOIN "FinanceJournalLine" l

     ON l."journalId"=j."id"

    WHERE (

     ${locationId}::uuid IS NULL

     OR j."locationId"=${locationId}::uuid

    )

     AND j."status"::TEXT='POSTED'

     AND j."createdAt"<${rawUntil}::date

    GROUP BY

     j."locationId",

     l."accountCode"

    ORDER BY

     j."locationId",

     l."accountCode"

   `;

   const locationRows=await tx.location.findMany({

    select:{id:true,code:true,name:true,active:true},

    orderBy:{code:'asc'}

   });

   const locationMap=new Map(

    locationRows.map(item=>[item.id,item])

   );

   const classified:Row[]=ledger.map((row):Row=>{

    const accountClass=

     Object.prototype.hasOwnProperty.call(

      classMap,row.accountCode

     )

      ?classMap[row.accountCode]

      :'UNCLASSIFIED';

    return {

     ...row,

     locationCode:

      locationMap.get(row.locationId)?.code??

       'UNKNOWN_LOCATION',

     accountClass,

     periodNetDebit:r12Decimal(row.periodDebit)

      .minus(r12Decimal(row.periodCredit))

    };

   });

   // Combine identical account codes only after applying
   // the same approved enterprise account classification.

   const consolidatedMap=new Map<string,Row>();

   for(const row of classified){

    const current=consolidatedMap.get(row.accountCode)??{

     accountCode:row.accountCode,

     accountClass:row.accountClass,

     openingNetDebit:new Prisma.Decimal(0),

     periodDebit:new Prisma.Decimal(0),

     periodCredit:new Prisma.Decimal(0),

     periodNetDebit:new Prisma.Decimal(0),

     closingNetDebit:new Prisma.Decimal(0)

    };

    for(const key of [

     'openingNetDebit',

     'periodDebit',

     'periodCredit',

     'periodNetDebit',

     'closingNetDebit'

    ]){

     current[key]=r12Decimal(current[key])

      .plus(r12Decimal(row[key]));

    }

    consolidatedMap.set(row.accountCode,current);

   }

   const trialBalance=Array.from(

    consolidatedMap.values()

   ).sort((a,b)=>

    String(a.accountCode).localeCompare(

     String(b.accountCode)

    )

   );

   const periodDebit=r12Sum(

    trialBalance,'periodDebit'

   );

   const periodCredit=r12Sum(

    trialBalance,'periodCredit'

   );

   const openingDifference=r12Sum(

    trialBalance,'openingNetDebit'

   );

   const closingDifference=r12Sum(

    trialBalance,'closingNetDebit'

   );

   const unclassified=trialBalance.filter(

    row=>row.accountClass==='UNCLASSIFIED'

   );

   // Validate individual journals as well as aggregate totals.

   const integrity=await tx.$queryRaw<Row[]>`

    SELECT

     "integrityStatus",

     COUNT(*) AS "journalCount",

     COALESCE(SUM("difference"),0)

      AS "difference"

    FROM "R12FinancialJournalIntegrity"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

     AND "status"='POSTED'

     AND "createdAt"<${rawUntil}::date

    GROUP BY "integrityStatus"

    ORDER BY "integrityStatus"

   `;

   const invalidJournals=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12FinancialJournalIntegrity"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

     AND "status"='POSTED'

     AND "createdAt"<${rawUntil}::date

     AND "integrityStatus"<>'BALANCED'

    ORDER BY "createdAt" DESC

    LIMIT 250

   `;

   // Legacy reversal workflow changes journal status.
   // Do not invent compensating journal entries.

   const reversals=await tx.$queryRaw<Row[]>`

    SELECT

     COUNT(*) AS "journalCount",

     COALESCE(SUM("debit"),0) AS "debit",

     COALESCE(SUM("credit"),0) AS "credit"

    FROM "R12FinancialJournalIntegrity"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

     AND "status"='REVERSED'

     AND "createdAt"<${rawUntil}::date

   `;

   const reversedJournals=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12FinancialJournalIntegrity"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

     AND "status"='REVERSED'

     AND "createdAt"<${rawUntil}::date

    ORDER BY "createdAt" DESC

    LIMIT 250

   `;

   // Unrecognized economic events, including earlier periods.

   const outstandingEvents=await tx.$queryRaw<Row[]>`

    SELECT

     e."eventType",

     e."evidenceState",

     COALESCE(s."postingStatus",'UNKNOWN')

      AS "postingStatus",

     COUNT(*) AS "eventCount",

     COALESCE(SUM(e."amount"),0)

      AS "sourceAmount"

    FROM "R12AccountingEventRegister" e

    LEFT JOIN "R12AccountingExecutionStatus" s

      ON s."eventType"=e."eventType"

      AND s."sourceId"=e."sourceId"

      AND s."locationId"=e."locationId"

    WHERE (

     ${locationId}::uuid IS NULL

     OR e."locationId"=${locationId}::uuid

    )

     AND e."eventAt"<${rawUntil}::date

     AND COALESCE(s."postingStatus",'UNKNOWN')

         <>'POSTED'

     AND NOT EXISTS (

      SELECT 1
      FROM "R12VerifiedHistoricalMatch" h

      WHERE h."eventType"=e."eventType"
        AND h."sourceId"=e."sourceId"
        AND h."locationId"=e."locationId"
        AND h."journalAt"<${rawUntil}::date

     )

    GROUP BY

     e."eventType",

     e."evidenceState",

     s."postingStatus"

    ORDER BY

     e."eventType",

     e."evidenceState"

   `;

   const duplicateEvents=await tx.$queryRaw<Row[]>`

    SELECT

     "eventType",

     "sourceId",

     "locationId",

     COUNT(*) AS "eventCount"

    FROM "R12AccountingEventRegister"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

     AND "eventAt"<${rawUntil}::date

    GROUP BY

     "eventType",

     "sourceId",

     "locationId"

    HAVING COUNT(*)>1

   `;

   const exceptions=await tx.$queryRaw<Row[]>`

    SELECT

     "sourceType",

     "exception",

     COUNT(*) AS "eventCount",

     COALESCE(SUM("amount"),0)

      AS "sourceAmount"

    FROM "R12AccountingUnresolvedEvidence"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

     AND "eventAt"<${rawUntil}::date

    GROUP BY

     "sourceType",

     "exception"

    ORDER BY

     "sourceType",

     "exception"

   `;

   const staging=await tx.$queryRaw<Row[]>`

    SELECT

     "sourceType",

     "status",

     COUNT(*) AS "batchCount"

    FROM "FinancePostingBatch"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

     AND "createdAt"<${rawUntil}::date

    GROUP BY

     "sourceType",

     "status"

    ORDER BY

     "sourceType",

     "status"

   `;

   const locks=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "FinancePeriodLock"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

     AND "periodStart"<${rawUntil}::date

     AND "periodEnd">${rawFrom}::date

    ORDER BY

     "locationId",

     "periodStart"

   `;

   const pendingReviews=await tx.$queryRaw<Row[]>`

    SELECT COUNT(*) AS "reviewCount"

    FROM "R12AccountingReviewRegister"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

     AND "eventAt"<${rawUntil}::date

     AND "status"='PENDING'

   `;

   const pendingExpenses=await tx.$queryRaw<Row[]>`

    SELECT COUNT(*) AS "requestCount"

    FROM "R12ExpenseRegister"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

     AND "createdAt"<${rawUntil}::date

     AND "status" IN ('PENDING','APPROVED')

   `;

   const cashVarianceEvidence=await tx.$queryRaw<Row[]>`

    SELECT

     COUNT(*) AS "unadjustedCount",

     COALESCE(SUM(c."variance"),0)

      AS "netVariance"

    FROM "R12PettyCashCount" c

    LEFT JOIN "R12PettyCashAdjustment" a

      ON a."countId"=c."id"

    WHERE (

     ${locationId}::uuid IS NULL

     OR c."locationId"=${locationId}::uuid

    )

     AND c."createdAt"<${rawUntil}::date

     AND c."variance"<>0

     AND a."countId" IS NULL

   `;


   const historicalMatches=await tx.$queryRaw<Row[]>`

    SELECT COUNT(*) AS "matchCount"

    FROM "R12VerifiedHistoricalMatch"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

    AND "journalAt"<${rawUntil}::date

   `;

   const completionCases=await tx.$queryRaw<Row[]>`

    SELECT

     "kind",

     "status",

     COUNT(*) AS "caseCount"

    FROM "R12FinanceCompletionRegister"

    WHERE (

     ${locationId}::uuid IS NULL

     OR "locationId"=${locationId}::uuid

    )

    GROUP BY "kind","status"

    ORDER BY "kind","status"

   `;

   const validJournalCount=r12Sum(

    integrity.filter(

     row=>row.integrityStatus==='BALANCED'

    ),

    'journalCount'

   );

   const invalidJournalCount=r12Sum(

    integrity.filter(

     row=>row.integrityStatus!=='BALANCED'

    ),

    'journalCount'

   );

   const pendingEventCount=r12Sum(

    outstandingEvents,'eventCount'

   );

   const exceptionCount=r12Sum(

    exceptions,'eventCount'

   );

   const unresolvedStageCount=r12Sum(

    staging.filter(

     row=>!['POSTED','CANCELLED','REJECTED']

      .includes(String(row.status))

    ),

    'batchCount'

   );

   const blockers:string[]=[];

   if(trialBalance.length===0){

    blockers.push(
     'NO_POSTED_LEDGER_BALANCES'
    );

   }

   if(Object.keys(classMap).length===0){

    blockers.push(
     'FINANCE_ACCOUNT_CLASSIFICATION_NOT_CONFIGURED'
    );

   }

   if(unclassified.length){

    blockers.push(
     'UNCLASSIFIED_LEDGER_ACCOUNTS'
    );

   }

   if(
    !periodDebit.eq(periodCredit)||
    !openingDifference.eq(0)||
    !closingDifference.eq(0)
   ){

    blockers.push(
     'TRIAL_BALANCE_DOES_NOT_RECONCILE'
    );

   }

   if(invalidJournalCount.gt(0)){

    blockers.push(
     'INVALID_INDIVIDUAL_JOURNALS'
    );

   }

   if(r12Decimal(reversals[0].journalCount).gt(0)){

    blockers.push(
     'LEGACY_REVERSED_JOURNALS_REQUIRE_RECONCILIATION'
    );

   }

   if(duplicateEvents.length){

    blockers.push(
     'DUPLICATE_ACCOUNTING_EVENT_IDENTIFIERS'
    );

   }

   if(pendingEventCount.gt(0)){

    blockers.push(
     'UNRECOGNIZED_ECONOMIC_EVENTS'
    );

   }

   if(exceptionCount.gt(0)){

    blockers.push(
     'UNRESOLVED_ACCOUNTING_ALLOCATIONS'
    );

   }

   if(unresolvedStageCount.gt(0)){

    blockers.push(
     'UNRESOLVED_FINANCIAL_POSTING_BATCHES'
    );

   }

   if(r12Decimal(pendingReviews[0].reviewCount).gt(0)){

    blockers.push(
     'PENDING_ACCOUNTING_REVIEWS'
    );

   }

   if(r12Decimal(pendingExpenses[0].requestCount).gt(0)){

    blockers.push(
     'UNRESOLVED_EXPENSE_REQUESTS'
    );

   }

   if(r12Decimal(

    cashVarianceEvidence[0].unadjustedCount

   ).gt(0)){

    blockers.push(
     'UNADJUSTED_CASH_VARIANCE_EVIDENCE'
    );

   }

   if(classified.some(

    row=>row.locationCode==='UNKNOWN_LOCATION'

   )){

    blockers.push(
     'UNKNOWN_GENERAL_LEDGER_LOCATIONS'
    );

   }

   if(

    new Date(rawUntil).getTime()>Date.now()

   ){

    blockers.push(
     'REPORTING_PERIOD_HAS_NOT_ENDED'
    );

   }

   // Statements are withheld rather than presenting partial
   // classifications as complete accounting results.

   const classificationValid=

    trialBalance.length>0&&

    unclassified.length===0&&

    invalidJournalCount.eq(0)&&

    periodDebit.eq(periodCredit)&&

    openingDifference.eq(0)&&

    closingDifference.eq(0);

   let profitAndLoss:Row|null=null;

   let balanceSheet:Row|null=null;

   if(classificationValid){

    profitAndLoss=r12StatementTotals(

     trialBalance,

     'periodNetDebit'

    );

    const accumulatedResult=r12StatementTotals(

     trialBalance,

     'closingNetDebit'

    );

    const assets=r12Sum(

     trialBalance.filter(

      row=>row.accountClass==='ASSET'

     ),

     'closingNetDebit'

    );

    const liabilities=r12Sum(

     trialBalance.filter(

      row=>row.accountClass==='LIABILITY'

     ),

     'closingNetDebit'

    ).negated();

    const recordedEquity=r12Sum(

     trialBalance.filter(

      row=>row.accountClass==='EQUITY'

     ),

     'closingNetDebit'

    ).negated();

    const accumulatedProfit=

     accumulatedResult.netProfit;

    const totalEquity=

     recordedEquity.plus(accumulatedProfit);

    const totalLiabilitiesAndEquity=

     liabilities.plus(totalEquity);

    const equationDifference=

     assets.minus(totalLiabilitiesAndEquity);

    balanceSheet={

     assets,

     liabilities,

     recordedEquity,

     accumulatedProfit,

     totalEquity,

     totalLiabilitiesAndEquity,

     equationDifference

    };

    if(!equationDifference.eq(0)){

     blockers.push(
      'BALANCE_SHEET_EQUATION_MISMATCH'
     );

    }

   }

   const locationResults:Array<Row>=[];

   for(const id of new Set(

    classified.map((row):string=>String(row.locationId))

   )){

    const accounts=classified.filter(

     row=>row.locationId===id

    );

    const localUnclassified=accounts.filter(

     row=>row.accountClass==='UNCLASSIFIED'

    );

    locationResults.push({
     profitAndLoss:enterprise && classificationValid &&
      balanceSheet?.equationDifference?.eq(0) &&
      !localUnclassified.length && locationMap.has(id)
      ?r12StatementTotals(accounts,'periodNetDebit')
      :null,

     locationId:id,

     locationCode:

      locationMap.get(id)?.code??

       'UNKNOWN_LOCATION',

     locationName:

      locationMap.get(id)?.name??

       'Unknown location',

     accountCount:accounts.length,

     unclassifiedCount:localUnclassified.length,

     periodDebit:r12Sum(accounts,'periodDebit'),

     periodCredit:r12Sum(accounts,'periodCredit'),

     closingDifference:r12Sum(

      accounts,'closingNetDebit'

     )

    });

   }

   return jsonSafe({

    scope:enterprise?'ENTERPRISE':'LOCATION',

    location,

    period:{

     from:rawFrom,

     untilExclusive:rawUntil,

     dateBasis:'UTC_JOURNAL_CREATION_DATE'

    },

    classificationConfigured:

     Object.keys(classMap).length>0,

    provisional:true,

    historicalMatches:historicalMatches[0],

    completionCases,

    trialBalance,

    classifiedLocationAccounts:classified,

    locationResults,

    unclassified,

    profitAndLoss,

    balanceSheet,

    ledgerIntegrity:{

     validJournalCount,

     invalidJournalCount,

     periodDebit,

     periodCredit,

     openingDifference,

     closingDifference

    },

    integrity,

    invalidJournals,

    reversals:reversals[0],

    reversedJournals,

    outstandingEvents,

    duplicateEvents,

    exceptions,

    staging,

    locks,

    pendingReviews:pendingReviews[0],

    pendingExpenses:pendingExpenses[0],

    cashVarianceEvidence:cashVarianceEvidence[0],

    closingReadiness:{

     status:blockers.length

      ?'RECONCILIATION_REQUIRED'

      :'ELIGIBLE_FOR_MANUAL_FINANCE_REVIEW',

     blockers,

     canAutomaticallyClose:false,

     financialStatementsCertified:false,

     fullSourceCompletenessVerified:false

    },

    reportingBasis:

     'CURRENT_POSTED_JOURNAL_STATUS',

    historicalReversalTreatment:

     'RECONCILIATION_REQUIRED',

    diagnosticDetailLimit:250

   });

  });

 }

 @Get('accounting/:id')
 @Roles(...APPROVAL_ROLES,'RETAIL_CENTRAL_OPERATOR')
 async accountingIntegration(
  @Param('id') rawId:string,
  @Query('from') rawFrom:string,
  @Query('until') rawUntil:string,
  @CurrentUser() user:Principal
 ){

  const central=!hasRole(user,APPROVAL_ROLES)&&centralExpenseRole(user);
  if(!central)requireRole(user,APPROVAL_ROLES);

  const locationId=uuid(rawId);

  function validDate(value:unknown):value is string{

   if(
    typeof value!=='string'||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
   ){
    return false;
   }

   const parsed=new Date(value+'T00:00:00Z');

   return (
    Number.isFinite(parsed.getTime())&&
    parsed.toISOString().slice(0,10)===value
   );

  }

  if(!validDate(rawFrom)||!validDate(rawUntil)){
   throw new BadRequestException(
    'Valid accounting period dates required'
   );
  }

  const days=(
   new Date(rawUntil).getTime()-
   new Date(rawFrom).getTime()
  )/86400000;

  if(days<=0||days>366){
   throw new BadRequestException(
    'Accounting period must contain between 1 and 366 days'
   );
  }

  const automationStatus=central?null:await this.automation.status(user);
  return this.transact(async tx=>{

   const location=await activeLocation(
    tx,user,locationId
   );
   const centralOwnerId=central?await centralAccountingOwner(tx,user,locationId):null;

   const summary=await tx.$queryRaw<Row[]>`

    SELECT

     "eventType",

     "readinessStatus",

     COUNT(*) AS "eventCount",

     SUM("totalDebit") AS "proposedDebit",

     SUM("totalCredit") AS "proposedCredit"

    FROM "R12AccountingReadiness"

    WHERE "locationId"=${locationId}::uuid
      AND (${!central} OR "eventType"=ANY(${CENTRAL_ACCOUNTING_EVENTS}::text[]))

      AND "eventAt">=${rawFrom}::date

      AND "eventAt"<${rawUntil}::date

    GROUP BY

     "eventType",

     "readinessStatus"

    ORDER BY

     "eventType",

     "readinessStatus"

   `;

   const counts=await tx.$queryRaw<Row[]>`

    SELECT COUNT(*) AS "eventCount"

    FROM "R12AccountingEventRegister"

    WHERE "locationId"=${locationId}::uuid
      AND (${!central} OR "eventType"=ANY(${CENTRAL_ACCOUNTING_EVENTS}::text[]))

      AND "eventAt">=${rawFrom}::date

      AND "eventAt"<${rawUntil}::date

   `;

   const rows=await tx.$queryRaw<Row[]>`

    SELECT

     e.*,

     s."postingStatus",

     s."journalId" AS "authoritativeJournalId",

     s."postedAt" AS "authoritativePostedAt"

    FROM "R12AccountingReadiness" e

    JOIN "R12AccountingExecutionStatus" s

      ON s."eventType"=e."eventType"

      AND s."sourceId"=e."sourceId"

      AND s."locationId"=e."locationId"

    WHERE e."locationId"=${locationId}::uuid
      AND (${!central} OR e."eventType"=ANY(${CENTRAL_ACCOUNTING_EVENTS}::text[]))

      AND e."eventAt">=${rawFrom}::date

      AND e."eventAt"<${rawUntil}::date

    ORDER BY

     e."eventAt" DESC,

     e."eventType",

     e."sourceId"

    LIMIT 1000

   `;

   if(central){
    const accountingReviews=await tx.$queryRaw<Row[]>`
     SELECT * FROM "R12AccountingReviewRegister"
     WHERE "locationId"=${locationId}::uuid AND "eventType"=ANY(${CENTRAL_ACCOUNTING_EVENTS}::text[])
       AND "eventAt">=${rawFrom}::date AND "eventAt"<${rawUntil}::date
     ORDER BY "createdAt" DESC,"id" DESC LIMIT 1000
    `;
    const supplierAllocations=await tx.$queryRaw<Row[]>`
     SELECT * FROM "R12SupplierInvoiceAllocationRegister"
     WHERE "locationId"=${locationId}::uuid AND "eventAt">=${rawFrom}::date AND "eventAt"<${rawUntil}::date
     ORDER BY "eventAt" DESC,"reviewId","invoiceLineId" LIMIT 1000
    `;
    const scopedRows=rows.map(e=>{
     const review=accountingReviews.find(r=>r.eventType===e.eventType&&r.sourceId===e.sourceId);
     return {...e,centralCanPrepare:e.actorId!==centralOwnerId,
      centralCanPost:e.eventType==='WHOLESALE_PAYMENT'&&e.actorId===centralOwnerId&&
       e.evidenceState==='EVIDENCE_PRESENT'&&review?.status==='PENDING'&&
       [centralOwnerId,AUTOMATION_PREPARER_ID].includes(review.preparedById)};
    });
    return jsonSafe({
     centralPreparationOnly:true,location,period:{from:rawFrom,untilExclusive:rawUntil},
     eventCount:counts[0].eventCount,rowLimit:1000,summary,rows:scopedRows,
     accountingReviews,supplierAllocations,postingEnabled:r12AccountingEnabled()
    });
   }

   const journalSummary=await tx.$queryRaw<Row[]>`

    SELECT

     j."status"::TEXT AS "status",

     COUNT(DISTINCT j."id") AS "journalCount",

     COALESCE(SUM(l."debit"),0) AS "debit",

     COALESCE(SUM(l."credit"),0) AS "credit"

    FROM "FinanceJournal" j

    LEFT JOIN "FinanceJournalLine" l

      ON l."journalId"=j."id"

    WHERE j."locationId"=${locationId}::uuid

      AND j."createdAt">=${rawFrom}::date

      AND j."createdAt"<${rawUntil}::date

    GROUP BY j."status"

   `;


   const accountingReviews=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12AccountingReviewRegister"

    WHERE "locationId"=${locationId}::uuid

      AND "eventAt">=${rawFrom}::date

      AND "eventAt"<${rawUntil}::date

    ORDER BY "createdAt" DESC,"id" DESC

   `;

   const trialBalance=await tx.$queryRaw<Row[]>`

    SELECT

     l."accountCode",

     COALESCE(SUM(

      l."debit"-l."credit"

     ) FILTER (

      WHERE j."createdAt"<${rawFrom}::date

     ),0) AS "openingNetDebit",

     COALESCE(SUM(l."debit") FILTER (

      WHERE j."createdAt">=${rawFrom}::date

     ),0) AS "periodDebit",

     COALESCE(SUM(l."credit") FILTER (

      WHERE j."createdAt">=${rawFrom}::date

     ),0) AS "periodCredit",

     COALESCE(SUM(

      l."debit"-l."credit"

     ),0) AS "closingNetDebit"

    FROM "FinanceJournal" j

    JOIN "FinanceJournalLine" l

      ON l."journalId"=j."id"

    WHERE j."locationId"=${locationId}::uuid

      AND j."status"::TEXT='POSTED'

      AND j."createdAt"<${rawUntil}::date

    GROUP BY l."accountCode"

    ORDER BY l."accountCode"

   `;

   const inventoryEvidence=await tx.$queryRaw<Row[]>`

    SELECT

     "type"::TEXT AS "eventType",

     "referenceType",

     COUNT(*) AS "eventCount",

     SUM("quantityDelta") AS "quantityDelta",

     SUM("valueDelta") AS "valueDelta"

    FROM "InventoryCostEvent"

    WHERE "locationId"=${locationId}::uuid

      AND "createdAt">=${rawFrom}::date

      AND "createdAt"<${rawUntil}::date

    GROUP BY "type","referenceType"

    ORDER BY "type","referenceType"

   `;

   const supplierEvidence=await tx.$queryRaw<Row[]>`

    SELECT

     "kind",

     COUNT(*) AS "eventCount",

     SUM("amount") AS "amount"

    FROM "SupplierPayableEvent"

    WHERE "warehouseId"=${locationId}::uuid

      AND "createdAt">=${rawFrom}::date

      AND "createdAt"<${rawUntil}::date

    GROUP BY "kind"

    ORDER BY "kind"

   `;

   const supplierSettlements=await tx.$queryRaw<Row[]>`

    SELECT

     COUNT(*) AS "settlementCount",

     COALESCE(SUM("amount"),0) AS "amount"

    FROM "SupplierPaymentSettlement"

    WHERE "warehouseId"=${locationId}::uuid

      AND "settledAt">=${rawFrom}::date

      AND "settledAt"<${rawUntil}::date

   `;


   const unresolvedAccounting=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12AccountingUnresolvedEvidence"

    WHERE "locationId"=${locationId}::uuid

      AND "eventAt">=${rawFrom}::date

      AND "eventAt"<${rawUntil}::date

    ORDER BY "eventAt" DESC,"sourceId"

    LIMIT 1000

   `;

   const retailLiabilities=await tx.$queryRaw<Row[]>`

    SELECT

     COUNT(*) AS "returnCount",

     COALESCE(SUM("refundTotal"),0)

      AS "approvedReturnValue",

     COALESCE(SUM("paidRefunds"),0)

      AS "recordedRefundPayments",

     COALESCE(SUM("appliedExchangeCredit"),0)

      AS "recordedExchangeCredit",

     COALESCE(SUM("remainingRefundLiability"),0)

      AS "operationalRefundLiability"

    FROM "R12RetailReturnAccountingEvidence"

    WHERE "locationId"=${locationId}::uuid

      AND "evidenceState"='EVIDENCE_PRESENT'

   `;

   const retailJournalSummary=await tx.$queryRaw<Row[]>`

    SELECT

     p."eventType",

     COUNT(DISTINCT p."journalId") AS "journalCount",

     SUM(l."debit") AS "debit",

     SUM(l."credit") AS "credit"

    FROM "R12AccountingPostedEvent" p

    JOIN "FinanceJournalLine" l

      ON l."journalId"=p."journalId"

    WHERE p."locationId"=${locationId}::uuid

      AND p."postedAt">=${rawFrom}::date

      AND p."postedAt"<${rawUntil}::date

      AND p."eventType" IN (

       'RETAIL_REVENUE',

       'RETAIL_COGS',

       'RETAIL_RETURN',

       'RETAIL_REFUND_PAYMENT',

       'RETAIL_RETURN_COST',

       'TRANSFER_DISPATCH',

       'TRANSFER_RECEIPT',

       'TRANSFER_LOSS'

      )

    GROUP BY p."eventType"

    ORDER BY p."eventType"

   `;

   // R12_F5C_SUPPLIER_ALLOCATION_REGISTER

   // R12_F5E_FINAL_COST_ALLOCATION_REGISTER

   const finalCostAllocations=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12F5ECostAllocationRegister"
    WHERE "locationId"=${locationId}::uuid
      AND "authorizedAt">=${rawFrom}::date
      AND "authorizedAt"<${rawUntil}::date
    ORDER BY "authorizedAt" DESC,"caseId"
    LIMIT 1000
   `;

   const supplierAllocations=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12SupplierInvoiceAllocationRegister"
    WHERE "locationId"=${locationId}::uuid
      AND "eventAt">=${rawFrom}::date
      AND "eventAt"<${rawUntil}::date
    ORDER BY "eventAt" DESC,"reviewId","invoiceLineId"
    LIMIT 1000
   `;

   const landedCostLiabilities=await tx.$queryRaw<Row[]>`
    SELECT *
    FROM "R12LandedCostLiabilityRegister"
    WHERE "locationId"=${locationId}::uuid
      AND "eventAt">=${rawFrom}::date
      AND "eventAt"<${rawUntil}::date
    ORDER BY "postedAt" DESC
    LIMIT 500
   `;

   return jsonSafe({

    supplierAllocations,

    landedCostLiabilities,

    finalCostAllocations,

    unresolvedAccounting,

    retailLiabilities:retailLiabilities[0],

    retailJournalSummary,

    accountingReviews,

    trialBalance,

    inventoryEvidence,

    supplierEvidence,

    supplierSettlements:supplierSettlements[0],

    postingEnabled:r12AccountingEnabled(),

    location,

    period:{
     from:rawFrom,
     untilExclusive:rawUntil
    },

    eventCount:counts[0].eventCount,

    rowLimit:1000,

    summary,

    rows,

    journalSummary,

    accountMappingConfigured:
     Boolean(runtimeSetting('R12_ACCOUNTING_ACCOUNT_MAP')),

    automaticJournalPosting:automationStatus?.mode==='ROUTINE_POSTING'&&!automationStatus.pauseReason,
    accountingAutomationPolicyEndpoint:'accounting/automation/status',

    proposedAccountingOnly:!r12AccountingEnabled()

   });

  });

 }

 @Post('operations/:id/resolve')
 async resolveOperation(
  @Param('id') rawId:string,
  @CurrentUser() user:Principal
 ){

  const operationId=uuid(rawId);

  return this.transact(async tx=>{

   await lockOperation(
    tx,operationId,user.id,true
   );

   const existing=await findExpenseOperation(
    tx,operationId
   );

   if(existing.some(x=>x.actorId!==user.id)){
    throw new ForbiddenException(
     'Financial operation belongs to another actor'
    );
   }

   if(existing.length){

    return {
     state:'COMMITTED',
     operationId,
     records:existing.map(x=>x.kind)
    };

   }

   await tx.$executeRaw`

    UPDATE "R12ExpenseOperationGate"

    SET "cancelled"=true

    WHERE "operationId"=${operationId}::uuid

   `;

   await audit(
    tx,user,
    'EXPENSE_OPERATION_CANCELLED',
    'R12ExpenseOperationGate',
    operationId,
    {
     operationId,
     committedFinancialRecords:false
    }
   );

   return {
    state:'CANCELLED',
    operationId
   };

  });

 }

 @Post('governance')
 async createGovernance(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,REQUEST_ROLES);
  assertEnabled();

  const operationId=uuid(body?.requestId);
  const locationId=uuid(body?.locationId);

  const kind=field(body?.kind,3,40,'governance type');

  if(![
   'BUDGET',
   'EXPENSE_REVERSAL',
   'VARIANCE_REVIEW'
  ].includes(kind)){
   throw new BadRequestException(
    'Invalid governance type'
   );
  }

  if(kind==='BUDGET'&&!centralExpenseRole(user)){
   requireRole(user,APPROVAL_ROLES);
  }

  const reason=field(body?.reason,5,1000,'reason');

  const documentReference=field(
   body?.documentReference,
   3,200,'supporting evidence'
  );

  let expenseId:string|null=null;
  let countId:string|null=null;
  let monthStart:string|null=null;
  let category:string|null=null;
  let value:Prisma.Decimal|null=null;
  let threshold:Prisma.Decimal|null=null;

  if(kind==='EXPENSE_REVERSAL'){

   expenseId=uuid(body?.expenseId);

  }else if(kind==='VARIANCE_REVIEW'){

   countId=uuid(body?.countId);

  }else{

   const month=field(body?.month,7,7,'budget month');

   if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)){
    throw new BadRequestException('Invalid budget month');
   }

   monthStart=month+'-01';

   category=field(body?.category,3,80,'category');

   if(!CATEGORIES.includes(category)){
    throw new BadRequestException('Invalid expense category');
   }

   value=money(body?.amount,true);

   threshold=money(body?.approvalThreshold,true);

   if(threshold.gt(value)){
    throw new BadRequestException(
     'Approval threshold cannot exceed budget'
    );
   }

  }

  return this.transact(async tx=>{

   await activeLocation(tx,user,locationId);
   if(kind==='BUDGET'&&!hasRole(user,APPROVAL_ROLES)&&!await centralExpenseAt(tx,user,locationId)){
    throw new ForbiddenException('Assigned central warehouse budget preparation required');
   }

   await lockOperation(
    tx,operationId,user.id
   );

   const prior=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12ExpenseGovernanceRequest"

    WHERE "operationId"=${operationId}::uuid

   `;

   if(prior.length){

    const p=prior[0];

    const priorMonth=p.monthStart
     ?new Date(p.monthStart).toISOString().slice(0,10)
     :null;

    if(
     p.requestedById!==user.id||
     p.locationId!==locationId||
     p.kind!==kind||
     p.expenseId!==expenseId||
     p.countId!==countId||
     priorMonth!==monthStart||
     p.category!==category||
     p.reason!==reason||
     p.documentReference!==documentReference||
     (
      value!==null
       ?!value.eq(p.amount)
       :p.amount!==null
     )||
     (
      threshold!==null
       ?!threshold.eq(p.approvalThreshold)
       :p.approvalThreshold!==null
     )
    ){

     throw new ConflictException(
      'Governance operation already used'
     );

    }

    return jsonSafe({...p,replayed:true});

   }

   const other=await findExpenseOperation(
    tx,operationId
   );

   if(other.length){
    throw new ConflictException(
     'Operation identifier already used'
    );
   }

   const proposalId=randomUUID();

   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12ExpenseGovernanceRequest"(

     "id",
     "operationId",
     "locationId",
     "kind",
     "expenseId",
     "countId",
     "monthStart",
     "category",
     "amount",
     "approvalThreshold",
     "reason",
     "documentReference",
     "requestedById"

    )

    VALUES(

     ${proposalId}::uuid,
     ${operationId}::uuid,
     ${locationId}::uuid,
     ${kind},
     ${expenseId}::uuid,
     ${countId}::uuid,
     ${monthStart}::date,
     ${category},
     ${value},
     ${threshold},
     ${reason},
     ${documentReference},
     ${user.id}::uuid

    )

    RETURNING *

   `;

   await audit(
    tx,user,
    'EXPENSE_GOVERNANCE_PROPOSED',
    'R12ExpenseGovernanceRequest',
    proposalId,
    {
     kind,
     locationId,
     expenseId,
     countId,
     monthStart,
     category,
     amount:value?.toFixed(2)??null,
     approvalThreshold:threshold?.toFixed(2)??null,
     reason,
     documentReference,
     financialEffect:false
    }
   );

   return jsonSafe(rows[0]);

  });

 }

 @Post('governance/:id/action')
 async governanceAction(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  assertEnabled();

  const proposalId=uuid(rawId);
  const operationId=uuid(body?.requestId);

  const stage=field(body?.stage,3,20,'stage');

  const decision=field(
   body?.decision,3,20,'decision'
  );

  if(stage==='DECISION'){

   requireRole(user,APPROVAL_ROLES);

   if(!['APPROVED','REJECTED'].includes(decision)){
    throw new BadRequestException('Invalid decision');
   }

  }else if(stage==='POST'){

   requireRole(user,POSTING_ROLES);

   if(decision!=='POSTED'){
    throw new BadRequestException('Invalid posting');
   }

  }else{

   throw new BadRequestException('Invalid governance stage');

  }

  const reason=field(body?.reason,5,1000,'reason');

  const documentReference=field(
   body?.documentReference,
   3,200,'supporting evidence'
  );

  return this.transact(async tx=>{

   const proposals=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12ExpenseGovernanceRequest"

    WHERE "id"=${proposalId}::uuid

    FOR UPDATE

   `;

   if(proposals.length!==1){
    throw new BadRequestException(
     'Governance proposal not found'
    );
   }

   const proposal=proposals[0];

   await activeLocation(
    tx,user,proposal.locationId
   );

   await lockOperation(
    tx,operationId,user.id
   );

   const prior=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12ExpenseGovernanceAction"

    WHERE "operationId"=${operationId}::uuid

       OR (
        "proposalId"=${proposalId}::uuid
        AND "stage"=${stage}
       )

   `;

   if(prior.length){

    const p=prior[0];

    if(
     prior.length!==1||
     p.operationId!==operationId||
     p.proposalId!==proposalId||
     p.stage!==stage||
     p.actorId!==user.id||
     p.decision!==decision||
     p.reason!==reason||
     p.documentReference!==documentReference
    ){
     throw new ConflictException(
      'Governance action already recorded'
     );
    }

    return jsonSafe({...p,replayed:true});

   }

   const other=await findExpenseOperation(
    tx,operationId
   );

   if(other.length){
    throw new ConflictException(
     'Operation identifier already used'
    );
   }

   const actionId=randomUUID();

   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12ExpenseGovernanceAction"(

     "id",
     "operationId",
     "proposalId",
     "stage",
     "decision",
     "reason",
     "documentReference",
     "actorId"

    )

    VALUES(

     ${actionId}::uuid,
     ${operationId}::uuid,
     ${proposalId}::uuid,
     ${stage},
     ${decision},
     ${reason},
     ${documentReference},
     ${user.id}::uuid

    )

    RETURNING *

   `;

   await audit(
    tx,user,
    'EXPENSE_GOVERNANCE_'+decision,
    'R12ExpenseGovernanceRequest',
    proposalId,
    {
     locationId:proposal.locationId,
     kind:proposal.kind,
     expenseId:proposal.expenseId,
     countId:proposal.countId,
     stage,
     decision,
     reason,
     documentReference,
     financialEffect:
      stage==='POST'&&
      proposal.kind==='EXPENSE_REVERSAL',
     financialJournalPosted:false
    }
   );

   return jsonSafe(rows[0]);

  });

 }

 @Post('requests/:id/second-approval')
 @Roles(...APPROVAL_ROLES)
 async secondApproval(
  @Param('id') rawId:string,
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,APPROVAL_ROLES);
  assertEnabled();

  const expenseId=uuid(rawId);
  const operationId=uuid(body?.requestId);

  const reason=field(
   body?.reason,5,1000,'approval reason'
  );

  const documentReference=field(
   body?.documentReference,
   3,200,'approval evidence'
  );

  return this.transact(async tx=>{

   const expense=await expenseRequest(
    tx,user,expenseId
   );

   await activeLocation(
    tx,user,expense.locationId
   );

   await lockOperation(
    tx,operationId,user.id
   );

   const prior=await tx.$queryRaw<Row[]>`

    SELECT *

    FROM "R12ExpenseSecondApproval"

    WHERE "expenseId"=${expenseId}::uuid

       OR "operationId"=${operationId}::uuid

   `;

   if(prior.length){

    const p=prior[0];

    if(
     prior.length!==1||
     p.expenseId!==expenseId||
     p.operationId!==operationId||
     p.approvedById!==user.id||
     p.reason!==reason||
     p.documentReference!==documentReference
    ){
     throw new ConflictException(
      'Additional approval already exists'
     );
    }

    return jsonSafe({...p,replayed:true});

   }

   const other=await findExpenseOperation(
    tx,operationId
   );

   if(other.length){
    throw new ConflictException(
     'Operation identifier already used'
    );
   }

   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12ExpenseSecondApproval"(

     "expenseId",
     "operationId",
     "reason",
     "documentReference",
     "approvedById"

    )

    VALUES(

     ${expenseId}::uuid,
     ${operationId}::uuid,
     ${reason},
     ${documentReference},
     ${user.id}::uuid

    )

    RETURNING *

   `;

   await audit(
    tx,user,
    'EXPENSE_SECOND_APPROVAL_RECORDED',
    'R12ExpenseRequest',
    expenseId,
    {
     locationId:expense.locationId,
     amount:new Prisma.Decimal(
      expense.amount
     ).toFixed(2),
     reason,
     documentReference,
     financialEffect:false
    }
   );

   return jsonSafe(rows[0]);

  });

 }

 @Post('cash-counts')
 async countCash(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){

  requireRole(user,REQUEST_ROLES);
  assertEnabled();

  const operationId=uuid(body?.requestId);
  const locationId=uuid(body?.locationId);

  const actual=money(body?.actualBalance,true);

  const reason=field(
   body?.reason,5,500,'cash count explanation'
  );

  const documentReference=field(
   body?.documentReference,3,200,'cash count evidence'
  );

  return this.transact(async tx=>{

   await activeLocation(tx,user,locationId);

   await lockOperation(tx,operationId,user.id);

   const prior=await tx.$queryRaw<Row[]>`

    SELECT *
    FROM "R12PettyCashCount"
    WHERE "requestId"=${operationId}::uuid

   `;

   if(prior.length){

    const p=prior[0];

    if(
     p.locationId!==locationId||
     p.countedById!==user.id||
     !new Prisma.Decimal(p.actualBalance).eq(actual)||
     p.reason!==reason||
     p.documentReference!==documentReference
    ){
     throw new ConflictException('Cash count request already used');
    }

    return jsonSafe({...p,replayed:true});

   }

   const id=randomUUID();

   const rows=await tx.$queryRaw<Row[]>`

    INSERT INTO "R12PettyCashCount"(

     "id",
     "requestId",
     "locationId",
     "actualBalance",
     "reason",
     "documentReference",
     "countedById"

    )

    VALUES(

     ${id}::uuid,
     ${operationId}::uuid,
     ${locationId}::uuid,
     ${actual},
     ${reason},
     ${documentReference},
     ${user.id}::uuid

    )

    RETURNING *

   `;

   const result=rows[0];

   await audit(
    tx,user,
    'PETTY_CASH_COUNT_RECORDED',
    'R12PettyCashCount',
    id,
    {
     locationId,
     expectedBalance:
      new Prisma.Decimal(result.expectedBalance).toFixed(2),
     actualBalance:actual.toFixed(2),
     variance:
      new Prisma.Decimal(result.variance).toFixed(2),
     reason,
     documentReference,
     cashBalanceAdjusted:false
    }
   );

   return jsonSafe(result);

  });

 }

}
