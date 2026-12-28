import {BadRequestException,ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import type {Principal} from './auth';
import {reauthenticateOwner,soleOwner} from './owner-authorization';
import {singleBranchOperatorId} from './retail-branch-approval';

type Tx=Prisma.TransactionClient;
type Values=Record<string,string|null>;
type Row=Record<string,unknown>;
type Device={id:string;code:string;locationId:string;location:{id:string;code:string;name:string;type:string;active:boolean};active:boolean};
type Policy={enabled:boolean;deviceId:string;locationId:string;maxUnits:number;maxPkr:number;reviewReference:string;reason:string;authorizedById:string;authorizedAt:string;singleOperatorId?:string};
const PREFIX='R24_OFFLINE_DEVICE:';
export const OFFLINE_FLAG='POS_OFFLINE_AUTHORIZATION_ENABLED';
const RUNTIME='R22_RUNTIME_CONFIGURATION';
const ROLES:Record<string,string>={RETAIL_CASH:'ASSET',RETAIL_SALES:'REVENUE',COST_OF_GOODS_SOLD:'COGS',INVENTORY:'ASSET'};
function obj(value:unknown):Row{return value&&typeof value==='object'&&!Array.isArray(value)?value as Row:{};}
function parse(value:unknown):Row{try{return typeof value==='string'?obj(JSON.parse(value)):{};}catch{return {};}}
function policyOf(raw:unknown,device:Device):Policy|null{
 const p=obj(raw);
 if(typeof p.enabled!=='boolean'||p.deviceId!==device.id||p.locationId!==device.locationId||
  typeof p.maxUnits!=='number'||!Number.isInteger(p.maxUnits)||p.maxUnits<1||p.maxUnits>500||
  typeof p.maxPkr!=='number'||!Number.isInteger(p.maxPkr)||p.maxPkr<1||p.maxPkr>1000000||
  typeof p.reviewReference!=='string'||typeof p.reason!=='string'||typeof p.authorizedById!=='string'||
  typeof p.authorizedAt!=='string'||!Number.isFinite(Date.parse(p.authorizedAt)))return null;
 return p as unknown as Policy;
}

async function globalChecks(tx:Tx,values:Values){
 const costing=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'},select:{enabled:true}});
 const [cutover]=await tx.$queryRaw<{cutover:Date|null}[]>`SELECT r22e_accounting_cutover() AS cutover`;
 return Boolean(costing?.enabled&&values.R12_ACCOUNTING_POSTING_ENABLED==='true'&&cutover?.cutover&&
  new Date(cutover.cutover).toISOString()===values.R12_ACCOUNTING_CUTOVER_AT);
}

async function deviceFacts(tx:Tx,device:Device,values:Values,accountingReady:boolean){
 const [r]=await tx.$queryRaw<{cashiers:number;managers:number;independent:boolean;stockExceptions:number;openCounts:number;offlineExceptions:number;outstanding:number;eligibleRows:number;reservationExceptions:number}[]>`
  WITH staff AS (
   SELECT DISTINCT u.id,r.code FROM "UserLocation" ul JOIN "User" u ON u.id=ul."userId"
   JOIN "UserRole" ur ON ur."userId"=u.id JOIN "Role" r ON r.id=ur."roleId"
   WHERE ul."locationId"=${device.locationId}::uuid AND u.status='ACTIVE' AND r.code IN ('CASHIER','BRANCH_MANAGER')
  ), balances AS (
   SELECT COALESCE(s."variantId",c."variantId") AS variant,COALESCE(s."reservedOffline",0) AS reserved,
    COALESCE(s."onHand",0) AS physical,COALESCE(c.quantity,0) AS valued,COALESCE(c."totalValue",0) AS value,
    COALESCE(s."reservedOnline",0)+COALESCE(s."reservedReplenish",0)+COALESCE(s."reservedOffline",0)+COALESCE(s.quarantined,0) AS protected
   FROM (SELECT * FROM "StockBalance" WHERE "locationId"=${device.locationId}::uuid) s
   FULL JOIN (SELECT * FROM "InventoryCostBalance" WHERE "locationId"=${device.locationId}::uuid) c ON c."variantId"=s."variantId"
  ), allocations AS (
   SELECT a."variantId" AS variant,sum(a."allocatedQty"-a."consumedQty"-a."releasedQty") AS remaining
   FROM "PosOfflineAllocation" a JOIN "PosOfflineAuthorization" o ON o.id=a."authorizationId"
   WHERE o."locationId"=${device.locationId}::uuid AND o.status<>'RECONCILED' GROUP BY a."variantId"
  )
  SELECT
   (SELECT count(*)::int FROM staff WHERE code='CASHIER') AS cashiers,
   (SELECT count(*)::int FROM staff WHERE code='BRANCH_MANAGER') AS managers,
   EXISTS(SELECT 1 FROM staff c JOIN staff m ON c.id<>m.id WHERE c.code='CASHIER' AND m.code='BRANCH_MANAGER') AS independent,
   (SELECT count(*)::int FROM balances WHERE physical<>valued OR physical<0 OR value<0 OR (valued=0 AND value<>0) OR reserved<0 OR protected>physical) AS "stockExceptions",
   (SELECT count(*)::int FROM "StockCount" WHERE "locationId"=${device.locationId}::uuid AND status='OPEN') AS "openCounts",
   (SELECT count(*)::int FROM "PosOfflineException" WHERE "locationId"=${device.locationId}::uuid AND status='OPEN') AS "offlineExceptions",
   (SELECT count(*)::int FROM "PosOfflineAuthorization" WHERE "deviceId"=${device.id}::uuid AND status<>'RECONCILED') AS outstanding,
   (SELECT count(*)::int FROM balances b JOIN "ProductVariant" v ON v.id=b.variant JOIN "Product" p ON p.id=v."productId" WHERE p.active AND v.active AND v.price>0 AND p."enterpriseItemClass" IN ('FOOTWEAR','ACCESSORY') AND b.physical>b.protected AND b.value>0) AS "eligibleRows",
   (SELECT count(*)::int FROM balances b FULL JOIN allocations a ON a.variant=b.variant WHERE COALESCE(b.reserved,0)<>COALESCE(a.remaining,0) OR COALESCE(a.remaining,0)<0) AS "reservationExceptions"
 `;
 const locationMap=obj(parse(values.R12_ACCOUNTING_ACCOUNT_MAP)[device.locationId]);
 const classes=parse(values.R12_STATEMENT_ACCOUNT_CLASS_MAP);
 const mapped=Object.keys(ROLES).map(k=>locationMap[k]);
 const mappingReady=Object.entries(ROLES).every(([k,c])=>typeof locationMap[k]==='string'&&classes[String(locationMap[k])]===c)&&
  new Set(mapped.map(c=>String(c).toLowerCase())).size===mapped.length;
 const blockers:string[]=[];
 if(!device.active||!device.location.active||device.location.type!=='BRANCH')blockers.push('Active registered branch terminal required');
 if(!accountingReady||!mappingReady)blockers.push('Active costing, posted-accounting cutover and classified retail account mappings required');
 const singleOperatorId=r.independent?null:await singleBranchOperatorId(tx,device.locationId);
 if(!r.independent&&!singleOperatorId)blockers.push('Assign a single-location Branch Manager / Cashier or distinct active cashier and manager');
 if(r.stockExceptions||r.reservationExceptions)blockers.push('Reconcile stock, cost and offline allocation balances');
 if(r.openCounts)blockers.push('Close or cancel open physical stock counts');
 if(r.offlineExceptions)blockers.push('Resolve existing offline exceptions');
 if(r.outstanding)blockers.push('Reconcile existing terminal authorization before new issuance');
 if(!r.eligibleRows)blockers.push('No positively valued trade SKU with stock available');
 return {...r,singleOperatorId,mappingReady,blockers,ready:blockers.length===0};
}

async function registeredDevices(tx:Tx):Promise<Device[]>{
 return tx.posDevice.findMany({where:{active:true,location:{active:true,type:'BRANCH'}},
  include:{location:{select:{id:true,code:true,name:true,type:true,active:true}}},orderBy:{code:'asc'}});
}

export async function offlineReleaseReadiness(tx:Tx,values:Values,version:number,pending:boolean,user:Principal){
 const devices=await registeredDevices(tx);
 const policies=await tx.enterprisePolicy.findMany({where:{code:{startsWith:PREFIX}},select:{code:true,value:true,version:true}});
 const accountingReady=await globalChecks(tx,values);
 const rows=await Promise.all(devices.map(async device=>{
  const row=policies.find(p=>p.code===PREFIX+device.id);
  const facts=await deviceFacts(tx,device,values,accountingReady);
  const policy=policyOf(row?.value,device);
  const authorizationCurrent=!!policy?.enabled&&
   (facts.independent||!!facts.singleOperatorId&&policy.singleOperatorId===facts.singleOperatorId);
  return {...device,...facts,policy,authorizationCurrent,policyVersion:row?.version??0};
 }));
 return {version,pending,enabled:values[OFFLINE_FLAG]==='true',accountingReady,canOwnerAuthorize:await soleOwner(tx,user),devices:rows,
  eligibleDevices:rows.filter(d=>d.ready&&d.authorizationCurrent).length,issuanceScope:'CASH_ONLY_TERMINAL_POLICY',authorizationHours:4};
}

export async function setOfflineDevicePolicy(tx:Tx,values:Values,version:number,pending:boolean,body:any,user:Principal){
 if((pending&&body?.enabled!==false)||body?.expectedVersion!==version||version<1)throw new ConflictException('Resolve configuration proposals and refresh device readiness');
 if(typeof body?.deviceId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.deviceId))throw new BadRequestException('Registered terminal required');
 if(typeof body.enabled!=='boolean'||!Number.isInteger(body.expectedPolicyVersion))throw new BadRequestException('Device policy decision and version required');
 const device=await tx.posDevice.findUnique({where:{id:body.deviceId},include:{location:{select:{id:true,code:true,name:true,type:true,active:true}}}});
 if(!device)throw new ConflictException('Terminal no longer registered');
 const code=PREFIX+device.id;
 const old=await tx.enterprisePolicy.findUnique({where:{code}});
 if((old?.version??0)!==body.expectedPolicyVersion)throw new ConflictException('Device policy changed; refresh');
 const prior=policyOf(old?.value,device);
 if(!body.enabled&&!prior)throw new ConflictException('No existing device policy to suspend');
 const reason=await reauthenticateOwner(tx,user,body);
 const reviewReference=typeof body.reviewReference==='string'?body.reviewReference.trim():'';
 const maxUnits=body.enabled?body.maxUnits:prior!.maxUnits;
 const maxPkr=body.enabled?body.maxPkr:prior!.maxPkr;
 if(reviewReference.length<5||reviewReference.length>250||!Number.isInteger(maxUnits)||maxUnits<1||maxUnits>500||
  !Number.isInteger(maxPkr)||maxPkr<1||maxPkr>1000000)throw new BadRequestException('Evidence reference and valid offline quantity/value limits required');
 let singleOperatorId=prior?.singleOperatorId;
 if(body.enabled){
  if(body.reviewed!==true)throw new BadRequestException('Explicit terminal, staff and offline risk review required');
  const facts=await deviceFacts(tx,device,values,await globalChecks(tx,values));
  if(!facts.ready)throw new ConflictException(facts.blockers.join('; '));
  singleOperatorId=facts.singleOperatorId??undefined;
 }
 const policy:Policy={enabled:body.enabled,deviceId:device.id,locationId:device.locationId,maxUnits,maxPkr,reviewReference,reason,authorizedById:user.id,authorizedAt:new Date().toISOString(),
  ...(singleOperatorId?{singleOperatorId}:{})};
 const value=JSON.parse(JSON.stringify(policy)) as Prisma.InputJsonObject;
 const saved=await tx.enterprisePolicy.upsert({where:{code},create:{code,description:'Owner-authorized terminal offline issuance limits',value,updatedById:user.id},update:{value,version:{increment:1},updatedById:user.id}});
 await tx.auditLog.create({data:{actorId:user.id,entityType:'R24OfflineDevicePolicy',entityId:device.id,
  action:policy.enabled?'OFFLINE_TERMINAL_AUTHORIZED':'OFFLINE_TERMINAL_SUSPENDED',before:prior?JSON.parse(JSON.stringify(prior)) as Prisma.InputJsonObject:Prisma.JsonNull,after:value}});
 return {version:saved.version,policy};
}

export async function validateOfflineFlagEnable(tx:Tx,values:Values){
 if(!await globalChecks(tx,values))throw new ConflictException('Offline issuance requires active costing and authoritative accounting cutover');
 const devices=await registeredDevices(tx);
 const policies=await tx.enterprisePolicy.findMany({where:{code:{startsWith:PREFIX}},select:{code:true,value:true}});
 for(const device of devices){
  const row=policies.find(p=>p.code===PREFIX+device.id);
  const policy=policyOf(row?.value,device);
  if(!policy?.enabled)continue;
  const facts=await deviceFacts(tx,device,values,true);
  if(facts.ready&&(facts.independent||!!facts.singleOperatorId&&policy.singleOperatorId===facts.singleOperatorId))return;
 }
 throw new ConflictException('Authorize at least one ready terminal and complete its offline issuance prerequisites first');
}

// Lock the authoritative policies inside issuance, not just the request snapshot.
// A policy suspension prevents new issuance, never sync/recovery of already authorized sales.
export async function assertOfflineIssuance(tx:Tx,device:Device,actor:Principal,cashierId:string){
 const rows=await tx.$queryRaw<{code:string;value:Prisma.JsonValue}[]>`
  SELECT code,value FROM "EnterprisePolicy" WHERE code IN (${RUNTIME},${PREFIX+device.id}) ORDER BY code FOR SHARE
 `;
 const settings=obj(obj(rows.find(r=>r.code===RUNTIME)?.value).values) as Values;
 const policy=policyOf(rows.find(r=>r.code===PREFIX+device.id)?.value,device);
 if(settings[OFFLINE_FLAG]!=='true'||!policy?.enabled)throw new ConflictException('Terminal offline issuance has not been authorized or is suspended');
 const facts=await deviceFacts(tx,device,settings,await globalChecks(tx,settings));
 if(!facts.ready)throw new ConflictException(facts.blockers.join('; '));
 const singleOperator=!!facts.singleOperatorId&&
  policy.singleOperatorId===facts.singleOperatorId&&cashierId===facts.singleOperatorId;
 if(!facts.independent&&!singleOperator)throw new ConflictException('Owner must authorize the current single-operator terminal assignment');
 if(actor.id===cashierId&&!singleOperator)throw new ConflictException('Independent manager and cashier required');
 const [actorValid]=await tx.$queryRaw<{manager:boolean;cashier:boolean}[]>`
  SELECT EXISTS(SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId"=u.id JOIN "Role" r ON r.id=ur."roleId"
    WHERE u.id=${actor.id}::uuid AND u.status='ACTIVE' AND (r.code='SUPER_ADMIN' OR (r.code='BRANCH_MANAGER' AND EXISTS(SELECT 1 FROM "UserLocation" ul WHERE ul."userId"=u.id AND ul."locationId"=${device.locationId}::uuid)))) AS manager,
   EXISTS(SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId"=u.id JOIN "Role" r ON r.id=ur."roleId"
    JOIN "UserLocation" ul ON ul."userId"=u.id WHERE u.id=${cashierId}::uuid AND u.status='ACTIVE' AND (r.code='CASHIER' OR (${singleOperator} AND r.code='BRANCH_MANAGER')) AND ul."locationId"=${device.locationId}::uuid) AS cashier
 `;
 if(!actorValid?.manager||!actorValid?.cashier)throw new ConflictException('Current database manager and cashier assignments required');
 return policy;
}
