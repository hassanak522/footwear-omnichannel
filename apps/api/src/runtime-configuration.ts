import {clientOpening} from './client-opening';
import {openingLedger} from './test-opening-ledger';
import {testOpening} from './test-opening';
import {OFFLINE_FLAG,offlineReleaseReadiness,setOfflineDevicePolicy,validateOfflineFlagEnable} from './offline-release';
import {operationalReadiness,recordGoLiveReview} from './operational-readiness';
import {releaseReadiness,validateReleaseChange,validatePayrollMappingExtension} from './financial-release-readiness';
import {reauthenticateOwner,soleOwner} from './owner-authorization';
import {
 BadRequestException,
 ConflictException,
 ServiceUnavailableException,
 Controller,
 Get,
 Post,
 Body,
 UseGuards,
 CallHandler,
 ExecutionContext,
 NestInterceptor
} from '@nestjs/common';
import {AsyncLocalStorage} from 'node:async_hooks';
import {Observable,from,mergeMap} from 'rxjs';
import {Prisma} from '@prisma/client';
import {Db} from './db';
import {
 CurrentUser,Principal,JwtAuthGuard,RolesGuard,Roles
} from './auth';

export const RUNTIME_POLICY_CODE='R22_RUNTIME_CONFIGURATION';

const OPERATIONAL=[
 'POS_CLEARANCE_CHECKOUT_ENABLED',
 'POS_EXCHANGE_ENABLED',
 'POS_MANUAL_DISCOUNT_APPROVAL_ENABLED',
 'POS_MANUAL_DISCOUNT_CHECKOUT_ENABLED',
 'R12_EXPENSE_EXECUTION_ENABLED',
 'R12_WHOLESALE_CHANNEL_EXECUTION_ENABLED'
];

const FINANCIAL=[
 'R12_INVENTORY_COSTING_ACTIVATION_ENABLED',
 'R12_ACCOUNTING_POSTING_ENABLED',
 'R12_FINANCE_COMPLETION_ENABLED',
 'POS_OFFLINE_AUTHORIZATION_ENABLED',
 'POS_FINANCIAL_CORRECTION_RECORDING_ENABLED',
 'POS_FINANCIAL_CORRECTION_ECONOMIC_EVENT_ENABLED',
 'POS_FINANCIAL_CORRECTION_POSTING_ENABLED',
 'POS_FINANCIAL_CORRECTION_CLOSURE_ENABLED',
 'POS_FINANCIAL_CORRECTION_RELEASE_ENABLED'
];

const CONFIGURATION=[
 'R12_ACCOUNTING_ACCOUNT_MAP',
 'R12_STATEMENT_ACCOUNT_CLASS_MAP',
 'R12_ACCOUNTING_CUTOVER_AT',
 'POS_FINANCIAL_CORRECTION_ACCOUNT_MAP',
 'POS_FINANCIAL_CORRECTION_PERIOD_POLICY'
];

const FLAGS=[...OPERATIONAL,...FINANCIAL];
const KEYS=[...FLAGS,...CONFIGURATION];

const LOCKED:string[]=[];

const CLASSES=[
 'ASSET','LIABILITY','EQUITY','REVENUE','CONTRA_REVENUE',
 'COGS','OPERATING_EXPENSE','OTHER_INCOME','OTHER_EXPENSE',
 'INCOME_TAX_EXPENSE'
];

const CORE:Record<string,string>={
 RETAIL_CASH:'ASSET',
 RETAIL_CARD_CLEARING:'ASSET',
 RETAIL_OTHER_CLEARING:'ASSET',
 RETAIL_SETTLEMENT_BANK:'ASSET',
 ACCOUNTS_RECEIVABLE:'ASSET',
 PETTY_CASH:'ASSET',
 ACCOUNTS_PAYABLE:'LIABILITY',
 GOODS_RECEIVED_NOT_INVOICED:'LIABILITY',
 CUSTOMER_CREDIT_LIABILITY:'LIABILITY',
 RETAIL_REFUND_LIABILITY:'LIABILITY',
 LANDED_COST_PAYABLE:'LIABILITY',
 INVENTORY:'ASSET',
 INVENTORY_OPENING_OFFSET:'EQUITY'
};

const CORRECTIONS=[
 'CONTRADICTORY_REFUND_PAYMENT',
 'CONTRADICTORY_EXCHANGE_COLLECTION',
 'UNRESOLVED_EXCHANGE_REVERSAL'
];

type Values=Record<string,string|null>;

type Proposal={
 id:string;
 by:string;
 createdAt:string;
 reason:string;
 values:Values;
 changed:string[];
};

type State={
 values:Values;
 pending:Proposal|null;
};

const scope=new AsyncLocalStorage<Readonly<Values>>();

function object(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value)){
  throw new BadRequestException('Configuration object required');
 }
 return value as Record<string,unknown>;
}

function accountCode(value:unknown):string{
 if(typeof value!=='string'||
    !/^[A-Za-z0-9_-]{2,32}$/.test(value)||
    ['constructor','prototype','__proto__'].includes(value)){
  throw new BadRequestException('Invalid account code');
 }
 return value;
}

function stable(value:unknown):unknown{
 if(Array.isArray(value))return value.map(stable);
 if(value&&typeof value==='object'){
  const source=value as Record<string,unknown>;
  return Object.fromEntries(
   Object.keys(source).sort().map(k=>[k,stable(source[k])])
  );
 }
 return value;
}

function parseJson(raw:string,key:string){
 try{
  return object(JSON.parse(raw));
 }catch{
  throw new BadRequestException(key+' must contain a valid JSON object');
 }
}

function validateValues(input:unknown):Values{
 const source=object(input);

 if(Object.keys(source).length!==KEYS.length||
    KEYS.some(k=>!Object.prototype.hasOwnProperty.call(source,k))){
  throw new BadRequestException('Complete supported settings inventory required');
 }

 const result:Values={};

 for(const key of KEYS){
  const value=source[key];

  if(FLAGS.includes(key)){
   if(value!=='true'&&value!=='false'){
    throw new BadRequestException('Invalid feature value: '+key);
   }
   result[key]=value;
   continue;
  }

  if(value===null||value===''){
   result[key]=null;
   continue;
  }

  if(typeof value!=='string'||value.length>45000){
   throw new BadRequestException('Invalid configuration: '+key);
  }

  if(key==='R12_ACCOUNTING_CUTOVER_AT'){
   const date=new Date(value);
   if(!Number.isFinite(date.getTime())||
      date.toISOString()!==value||
      date.getTime()>Date.now()){
    throw new BadRequestException('Canonical non-future UTC cutover required');
   }
   result[key]=value;
   continue;
  }

  if(key==='POS_FINANCIAL_CORRECTION_PERIOD_POLICY'){
   if(value!=='CURRENT_PERIOD_ADJUSTMENT'){
    throw new BadRequestException('Unsupported correction period policy');
   }
   result[key]=value;
   continue;
  }

  const data=parseJson(value,key);

  if(key==='R12_STATEMENT_ACCOUNT_CLASS_MAP'){
   for(const [code,classification] of Object.entries(data)){
    accountCode(code);
    if(typeof classification!=='string'||!CLASSES.includes(classification)){
     throw new BadRequestException('Invalid statement class: '+code);
    }
   }
  }

  if(key==='R12_ACCOUNTING_ACCOUNT_MAP'){
   for(const [locationId,rawMapping] of Object.entries(data)){
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId)){
     throw new BadRequestException('Invalid mapping location');
    }

    for(const [role,code] of Object.entries(object(rawMapping))){
     if(!/^[A-Z][A-Z0-9_]{1,99}$/.test(role)){
      throw new BadRequestException('Invalid accounting role: '+role);
     }
     accountCode(code);
    }
   }
  }

  if(key==='POS_FINANCIAL_CORRECTION_ACCOUNT_MAP'){
   for(const [type,rawMapping] of Object.entries(data)){
    if(!CORRECTIONS.includes(type)){
     throw new BadRequestException('Unsupported correction type');
    }
    const mapping=object(rawMapping);
    const debit=accountCode(mapping.debitAccountCode);
    const credit=accountCode(mapping.creditAccountCode);

    if(debit.toLowerCase()===credit.toLowerCase()){
     throw new BadRequestException('Correction accounts must be distinct');
    }
   }
  }

  result[key]=JSON.stringify(stable(data));
 }

 return result;
}

function environmentValues():Values{
 const result:Values={};

 for(const key of KEYS){
  const raw=process.env[key];

  result[key]=FLAGS.includes(key)
   ?(raw==='true'?'true':'false')
   :(raw||null);
 }

 return result;
}

function stateOf(value:unknown):State{
 const raw=object(value);
 const values=validateValues(raw.values);
 let pending:Proposal|null=null;

 if(raw.pending!==null&&raw.pending!==undefined){
  const p=object(raw.pending);

  if(typeof p.id!=='string'||
     typeof p.by!=='string'||
     typeof p.createdAt!=='string'||
     typeof p.reason!=='string'||
     !Array.isArray(p.changed)||
     p.changed.some(k=>typeof k!=='string'||!KEYS.includes(k))){
   throw new ServiceUnavailableException('Invalid configuration proposal');
  }

  pending={
   id:p.id,
   by:p.by,
   createdAt:p.createdAt,
   reason:p.reason,
   changed:p.changed as string[],
   values:validateValues(p.values)
  };
 }

 return {values,pending};
}

function json(value:unknown):Prisma.InputJsonObject{
 return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;
}

export function runtimeSetting(name:string):string|undefined{
 if(!KEYS.includes(name)){
  throw new ServiceUnavailableException(
   'Unsupported business configuration key: '+name
  );
 }

 const values=scope.getStore();

 if(values){
  return values[name]??undefined;
 }

 // Direct unit-test invocation only.
 if(process.env.NODE_ENV==='test'){
  return process.env[name];
 }

 throw new ServiceUnavailableException(
  'Business configuration context unavailable'
 );
}

// Background work must use the same database-managed settings as HTTP requests.
export async function withAccountingRuntime<T>(db:Db,work:(version:number)=>Promise<T>):Promise<T>{
 const row=await db.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
 const values=Object.freeze(row?stateOf(row.value).values:environmentValues());
 return scope.run(values,()=>work(row?.version??0));
}

export class RuntimeConfigurationInterceptor implements NestInterceptor{
 constructor(private readonly db:Db){}

 intercept(context:ExecutionContext,next:CallHandler):Observable<unknown>{
  if(context.getType()!=='http'||
     context.getClass().name==='HealthController'){
   return next.handle();
  }

  const read=this.db.enterprisePolicy.findUnique({
   where:{code:RUNTIME_POLICY_CODE},
   select:{value:true}
  }).then(row=>
   Object.freeze(
    row?stateOf(row.value).values:environmentValues()
   )
  );

  return from(read).pipe(
   mergeMap(values=>new Observable<unknown>(subscriber=>
    scope.run(values,()=>next.handle().subscribe(subscriber))
   ))
  );
 }
}

async function candidate(tx:Prisma.TransactionClient){
 const control=await tx.inventoryCostControl.findUnique({
  where:{id:'GLOBAL'}
 });

 const opening=await tx.inventoryCostEvent.findFirst({
  where:{type:'OPENING'},
  orderBy:{createdAt:'asc'},
  select:{createdAt:true}
 });

 return {
  costingActive:control?.enabled===true,
  costingActivatedAt:control?.activatedAt?.toISOString()??null,
  cutoverCandidate:
   opening?.createdAt.toISOString()??
   control?.activatedAt?.toISOString()??null
 };
}

async function validateChange(
 tx:Prisma.TransactionClient,
 before:Values,
 after:Values
){
 const changed=KEYS.filter(k=>before[k]!==after[k]);
 const enabled=(key:string)=>after[key]==='true';
 const newlyEnabled=(key:string)=>
  before[key]!=='true'&&enabled(key);

 for(const key of LOCKED){
  if(newlyEnabled(key)){
   throw new ConflictException(
    'This capability requires its dedicated readiness release: '+key
   );
  }
 }

 if(changed.some(k=>[
  'POS_CLEARANCE_CHECKOUT_ENABLED',
  'POS_MANUAL_DISCOUNT_CHECKOUT_ENABLED',
  'POS_MANUAL_DISCOUNT_APPROVAL_ENABLED'
 ].includes(k))){
  if(enabled('POS_MANUAL_DISCOUNT_CHECKOUT_ENABLED')&&
     !enabled('POS_MANUAL_DISCOUNT_APPROVAL_ENABLED')){
   throw new ConflictException('Manual discount approval must be enabled first');
  }

  if(enabled('POS_CLEARANCE_CHECKOUT_ENABLED')&&
     (!enabled('POS_MANUAL_DISCOUNT_CHECKOUT_ENABLED')||
      !enabled('POS_MANUAL_DISCOUNT_APPROVAL_ENABLED'))){
   throw new ConflictException('Clearance requires discount approval and checkout');
  }
 }

 const accountingKeys=[
  'R12_ACCOUNTING_ACCOUNT_MAP',
  'R12_ACCOUNTING_CUTOVER_AT'
 ];

 if(changed.some(k=>accountingKeys.includes(k))){
  if(before.R12_ACCOUNTING_POSTING_ENABLED==='true'||
     await tx.r12AccountingPostingReview.count()>0){
   if(changed.includes('R12_ACCOUNTING_CUTOVER_AT')){
    throw new ConflictException('Existing accounting review history requires controlled cutover revision');
   }
   validatePayrollMappingExtension(before,after);
  }
 }

 if(changed.includes('R12_STATEMENT_ACCOUNT_CLASS_MAP')){
  const oldClasses=before.R12_STATEMENT_ACCOUNT_CLASS_MAP
   ?parseJson(before.R12_STATEMENT_ACCOUNT_CLASS_MAP,
     'Statement classifications'):{};

  const newClasses=after.R12_STATEMENT_ACCOUNT_CLASS_MAP
   ?parseJson(after.R12_STATEMENT_ACCOUNT_CLASS_MAP,
     'Statement classifications'):{};

  if(before.R12_ACCOUNTING_POSTING_ENABLED==='true'||
     await tx.financeJournal.count()>0){
   for(const key of Object.keys(oldClasses)){
    if(oldClasses[key]!==newClasses[key]){
     throw new ConflictException(
      'Existing ledger classifications cannot be removed or changed'
     );
    }
   }
  }
 }

 if(changed.some(k=>[
  'POS_FINANCIAL_CORRECTION_ACCOUNT_MAP',
  'POS_FINANCIAL_CORRECTION_PERIOD_POLICY'
 ].includes(k))){
  if(await tx.posFinancialCorrectionExecution.count()>0||
     before.POS_FINANCIAL_CORRECTION_RECORDING_ENABLED==='true'){
   throw new ConflictException(
    'Existing correction history requires controlled mapping revision'
   );
  }
 }

 if(changed.includes('R12_ACCOUNTING_ACCOUNT_MAP')&&
    after.R12_ACCOUNTING_ACCOUNT_MAP){
  const mappings=parseJson(
   after.R12_ACCOUNTING_ACCOUNT_MAP,'Accounting mappings'
  );

  const locations=await tx.location.findMany({
   select:{id:true}
  });
  const ids=new Set(locations.map(l=>l.id));

  for(const id of Object.keys(mappings)){
   if(!ids.has(id)){
    throw new BadRequestException('Unknown accounting location: '+id);
   }
  }
 }

 if(newlyEnabled('R12_INVENTORY_COSTING_ACTIVATION_ENABLED')){
  const control=await tx.inventoryCostControl.findUnique({
   where:{id:'GLOBAL'}
  });

  if(!control?.enabled){
   const evidence=await tx.$queryRaw<{ready:boolean}[]>`
    SELECT
     NOT EXISTS(
      SELECT 1 FROM "InventoryOpeningValuationReadiness"
      WHERE "currentAuthorizations"<>1
     )
     AND NOT EXISTS(
      SELECT 1 FROM "StockTransferItem"
      WHERE "dispatchedQty">"receivedQty"+"damagedQty"+"shortageQty"
     )
     AND NOT EXISTS(
      SELECT 1 FROM "PosOfflineAuthorization"
      WHERE "status"::text<>'RECONCILED'
     )
     AND NOT EXISTS(
      SELECT 1 FROM "StockBalance" WHERE "reservedOffline"<>0
     )
     AND NOT EXISTS(
      SELECT 1 FROM "InventoryCostEvent"
     ) AS ready
   `;

   if(!control||evidence[0]?.ready!==true){
    throw new ConflictException(
     'Complete opening valuation and inventory cutover readiness first'
    );
   }
  }
 }

 if(newlyEnabled('R12_ACCOUNTING_POSTING_ENABLED')){
  const status=await candidate(tx);

  if(!status.costingActive){
   throw new ConflictException('Inventory costing must be active first');
  }

  if(!status.cutoverCandidate||
     after.R12_ACCOUNTING_CUTOVER_AT!==status.cutoverCandidate){
   throw new ConflictException(
    'Accounting cutover must match the verified opening costing event'
   );
  }

  const maps=after.R12_ACCOUNTING_ACCOUNT_MAP
   ?parseJson(after.R12_ACCOUNTING_ACCOUNT_MAP,'Account mapping'):{};

  const classes=after.R12_STATEMENT_ACCOUNT_CLASS_MAP
   ?parseJson(after.R12_STATEMENT_ACCOUNT_CLASS_MAP,'Account classifications'):{};

  const locations=await tx.location.findMany({
   where:{active:true},
   select:{id:true,code:true}
  });

  for(const location of locations){
   const mapping=object(maps[location.id]);
   const coreCodes:string[]=[];

   for(const [role,expectedClass] of Object.entries(CORE)){
    const code=accountCode(mapping[role]);

    if(classes[code]!==expectedClass){
     throw new ConflictException(
      location.code+': incorrect or missing classification for '+role
     );
    }

    coreCodes.push(code.toLowerCase());
   }

   if(new Set(coreCodes).size!==coreCodes.length){
    throw new ConflictException(
     location.code+': conflicting core ledger accounts'
    );
   }

   for(const code of Object.values(mapping)){
    if(!classes[accountCode(code)]){
     throw new ConflictException(
      location.code+': missing mapped account classification'
     );
    }
   }
  }
 }

 if(newlyEnabled(OFFLINE_FLAG))await validateOfflineFlagEnable(tx,after);
 if(enabled(OFFLINE_FLAG)&&!enabled('R12_ACCOUNTING_POSTING_ENABLED'))throw new ConflictException('Suspend new offline issuance before disabling accounting posting');
 await validateReleaseChange(tx,before,after);
 return changed;
}

@Controller('enterprise-configuration/runtime-settings')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN')
export class RuntimeConfigurationController{
 constructor(private readonly db:Db){}

 private transaction<T>(
  operation:(tx:Prisma.TransactionClient)=>Promise<T>
 ){
  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext('R22_RUNTIME_CONFIGURATION')
    )
   `;
   return operation(tx);
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
   timeout:60000
  });
 }

 private async audit(
  tx:Prisma.TransactionClient,
  actor:Principal,
  id:string,
  action:string,
  before:unknown,
  after:unknown
 ){
  await tx.auditLog.create({
   data:{
    actorId:actor.id,
    entityType:'RuntimeConfiguration',
    entityId:id,
    action,
    before:json(before),
    after:json(after)
   }
  });
 }

 @Get()
 async read(@CurrentUser() user:Principal){
  const row=await this.db.enterprisePolicy.findUnique({
   where:{code:RUNTIME_POLICY_CODE}
  });

  const state=row
   ?stateOf(row.value)
   :{values:environmentValues(),pending:null};

  const [locations,status,history]=await Promise.all([
   this.db.location.findMany({
    where:{active:true},
    select:{id:true,code:true,name:true},
    orderBy:{code:'asc'}
   }),
   this.db.$transaction(tx=>candidate(tx)),
   this.db.auditLog.findMany({
    where:{
     entityType:'RuntimeConfiguration',
     ...(row?{entityId:row.id}:{})
    },
    select:{
     id:true,action:true,createdAt:true,actorId:true,
     actor:{select:{email:true}}
    },
    orderBy:{createdAt:'desc'},
    take:30
   })
  ]);

  return {
   imported:Boolean(row),
   version:row?.version??0,
   values:state.values,
   pending:state.pending,
   canApprove:Boolean(state.pending&&state.pending.by!==user.id),
   canOwnerAuthorize:Boolean(state.pending&&state.pending.by===user.id&&await soleOwner(this.db,user)),
   operational:OPERATIONAL,
   financial:FINANCIAL,
   locked:LOCKED,
   classes:CLASSES,
   coreRoles:CORE,
   correctionTypes:CORRECTIONS,
   locations,
   ...status,
   history
  };
 }

 @Get('operational-readiness')
 async readOperationalReadiness(@CurrentUser() user:Principal){
  return this.db.$transaction(async tx=>{
   const row=await tx.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
   const state=row?stateOf(row.value):{values:environmentValues(),pending:null};
   return operationalReadiness(tx,state.values,row?.version??0,Boolean(state.pending),user);
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:60000});
 }

 @Post('client-opening')
 async clientOpeningRequest(@Body() body:any,@CurrentUser() user:Principal):Promise<unknown>{
  return this.transaction(async tx=>{
   const row=await tx.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
   if(!row)throw new ConflictException('Missing runtime configuration.');
   const state=stateOf(row.value);
   if(state.pending)throw new ConflictException('Resolve the pending configuration first.');
   return clientOpening(tx,user,state.values,row.version,body);
  });
 }

 @Post('test-opening-ledger')
 async testOpeningLedger(@Body() body:any,@CurrentUser() user:Principal):Promise<unknown>{
  return this.transaction(async tx=>{
   const row=await tx.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
   if(!row)throw new ConflictException('Missing runtime configuration.');
   const state=stateOf(row.value);
   if(state.pending)throw new ConflictException('Resolve the pending configuration first.');
   return openingLedger(tx,user,state.values,row.version,body);
  });
 }

 @Post('test-opening')
 async openingRehearsal(@Body() body:any,@CurrentUser() user:Principal){
  return this.transaction(async tx=>{
   const row=await tx.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
   if(!row)throw new ConflictException('Import configuration first');
   const state=stateOf(row.value);
   if(state.pending)throw new ConflictException('Resolve the pending configuration first');
   return testOpening(tx,user,state.values,row.version,body);
  });
 }

 @Post('go-live-review')
 async reviewGoLive(@Body() body:any,@CurrentUser() user:Principal){
  return this.transaction(async tx=>{
   const row=await tx.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
   const state=row?stateOf(row.value):{values:environmentValues(),pending:null};
   const snapshot=await operationalReadiness(tx,state.values,row?.version??0,Boolean(state.pending),user);
   return recordGoLiveReview(tx,body,user,snapshot);
  });
 }

 @Get('offline-release-readiness')
 async offlineReadiness(@CurrentUser() user:Principal){
  return this.db.$transaction(async tx=>{
   const row=await tx.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
   const state=row?stateOf(row.value):{values:environmentValues(),pending:null};
   return offlineReleaseReadiness(tx,state.values,row?.version??0,Boolean(state.pending),user);
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:60000});
 }

 @Post('offline-device-policy')
 async offlineDevicePolicy(@Body() body:any,@CurrentUser() user:Principal){
  return this.transaction(async tx=>{
   const row=await tx.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
   if(!row)throw new ConflictException('Import runtime configuration first');
   const state=stateOf(row.value);
   return setOfflineDevicePolicy(tx,state.values,row.version,Boolean(state.pending),body,user);
  });
 }

 @Get('financial-release-readiness')
 async financialReleaseReadiness(@CurrentUser() user:Principal){
  return this.transaction(async tx=>{
   const row=await tx.enterprisePolicy.findUnique({where:{code:RUNTIME_POLICY_CODE}});
   if(!row)throw new ConflictException('Import database runtime configuration first');
   const state=stateOf(row.value);
   const data=await releaseReadiness(tx,state.values);
   return {...data,version:row.version,pendingConfiguration:Boolean(state.pending),canOwnerAuthorize:await soleOwner(tx,user)};
  });
 }

 @Post('import')
 async importSettings(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  if(body?.confirmation!=='IMPORT CURRENT SETTINGS'){
   throw new BadRequestException('Explicit import confirmation required');
  }

  return this.transaction(async tx=>{
   const old=await tx.enterprisePolicy.findUnique({
    where:{code:RUNTIME_POLICY_CODE}
   });

   if(old)return {imported:true,version:old.version,alreadyImported:true};

   const values=validateValues(environmentValues());

   const row=await tx.enterprisePolicy.create({
    data:{
     code:RUNTIME_POLICY_CODE,
     description:'Versioned enterprise runtime configuration',
     value:json({values,pending:null}),
     updatedById:user.id
    }
   });

   await this.audit(
    tx,user,row.id,'RUNTIME_CONFIGURATION_IMPORTED',
    {},
    {values,businessTransactionsCreated:false}
   );

   return {imported:true,version:row.version};
  });
 }

 @Post('save')
 async save(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const next=validateValues(body?.values);
  const reason=String(body?.reason??'').trim();

  if(reason.length<5||reason.length>500){
   throw new BadRequestException('Configuration change reason required');
  }

  if(!Number.isInteger(body?.expectedVersion)){
   throw new BadRequestException('Configuration version required');
  }

  return this.transaction(async tx=>{
   const row=await tx.enterprisePolicy.findUnique({
    where:{code:RUNTIME_POLICY_CODE}
   });

   if(!row||row.version!==body.expectedVersion){
    throw new ConflictException('Configuration changed; refresh workspace');
   }

   const state=stateOf(row.value);

   if(state.pending){
    throw new ConflictException('Resolve the existing proposal first');
   }

   const changed=await validateChange(tx,state.values,next);

   if(!changed.length)return {status:'UNCHANGED',version:row.version};

   const sensitive=changed.some(k=>!OPERATIONAL.includes(k));

   const pending:Proposal|null=sensitive?{
    id:crypto.randomUUID(),
    by:user.id,
    reason,
    createdAt:new Date().toISOString(),
    values:next,
    changed
   }:null;

   const updated=await tx.enterprisePolicy.update({
    where:{code:RUNTIME_POLICY_CODE},
    data:{
     value:json({
      values:sensitive?state.values:next,
      pending
     }),
     version:{increment:1},
     updatedById:user.id
    }
   });

   await this.audit(
    tx,user,row.id,
    sensitive?'RUNTIME_CONFIGURATION_PROPOSED':'RUNTIME_CONFIGURATION_UPDATED',
    {values:state.values},
    {values:next,changed,reason,proposalId:pending?.id??null}
   );

   return {
    status:sensitive?'PENDING_APPROVAL':'APPLIED',
    version:updated.version
   };
  });
 }

 @Post('decision')
 async decide(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  const decision=body?.decision;
  const reason=String(body?.reason??'').trim();

  if(!['APPROVE','REJECT','CANCEL'].includes(decision)||
     reason.length<5||reason.length>500){
   throw new BadRequestException('Decision and reason required');
  }

  return this.transaction(async tx=>{
   const row=await tx.enterprisePolicy.findUnique({
    where:{code:RUNTIME_POLICY_CODE}
   });

   if(!row||row.version!==body?.expectedVersion){
    throw new ConflictException('Configuration changed; refresh workspace');
   }

   const state=stateOf(row.value);
   const proposal=state.pending;

   if(!proposal||proposal.id!==body?.proposalId){
    throw new ConflictException('Configuration proposal unavailable');
   }

   let ownerReason:string|null=null;
   if(decision==='CANCEL'){
    if(proposal.by!==user.id){
     throw new ConflictException('Only the proposer can cancel');
    }
   }else if(proposal.by===user.id){
    if(decision!=='APPROVE')throw new ConflictException('Use cancellation for your own proposal');
    ownerReason=await reauthenticateOwner(tx,user,body);
   }

   if(decision==='APPROVE'){
    await validateChange(tx,state.values,proposal.values);
   }

   const values=decision==='APPROVE'?proposal.values:state.values;

   const updated=await tx.enterprisePolicy.update({
    where:{code:RUNTIME_POLICY_CODE},
    data:{
     value:json({values,pending:null}),
     version:{increment:1},
     updatedById:user.id
    }
   });

   await this.audit(
    tx,user,row.id,'RUNTIME_CONFIGURATION_'+decision,
    {values:state.values,proposal},
    {values,reason,proposalId:proposal.id,changed:proposal.changed,
      authorizationMode:ownerReason?'OWNER_DIRECT':decision==='CANCEL'?'PROPOSER_CANCEL':'INDEPENDENT',ownerReason}
   );

   return {status:decision,version:updated.version};
  });
 }
}
