import {ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {PAYROLL_ACCOUNT_CLASSES} from './hr-payroll-accounting-mapping';

type Tx=Prisma.TransactionClient;
type Values=Record<string,string|null>;
type Row=Record<string,any>;
export const POS_RELEASE_STAGES=[
 'POS_FINANCIAL_CORRECTION_RECORDING_ENABLED',
 'POS_FINANCIAL_CORRECTION_ECONOMIC_EVENT_ENABLED',
 'POS_FINANCIAL_CORRECTION_POSTING_ENABLED',
 'POS_FINANCIAL_CORRECTION_CLOSURE_ENABLED'
] as const;
const CORRECTION_TYPES=['CONTRADICTORY_REFUND_PAYMENT','CONTRADICTORY_EXCHANGE_COLLECTION','UNRESOLVED_EXCHANGE_REVERSAL'];

function record(raw:unknown):Record<string,any>{
 return raw&&typeof raw==='object'&&!Array.isArray(raw)?raw as Row:{};
}
function config(values:Values,key:string):Row{
 try{return record(JSON.parse(values[key]??'{}'));}catch{return {};}
}
function validCode(code:unknown):code is string{
 return typeof code==='string'&&/^[A-Za-z0-9_-]{2,32}$/.test(code);
}

// An existing ledger mapping can be extended for payroll, never reassigned.
export function validatePayrollMappingExtension(before:Values,after:Values){
 const oldMaps=config(before,'R12_ACCOUNTING_ACCOUNT_MAP');
 const newMaps=config(after,'R12_ACCOUNTING_ACCOUNT_MAP');
 const classes=config(after,'R12_STATEMENT_ACCOUNT_CLASS_MAP');
 for(const [location,oldMap] of Object.entries(oldMaps)){
  const next=record(newMaps[location]);
  for(const [role,code] of Object.entries(record(oldMap))){
   if(next[role]!==code)throw new ConflictException('Existing account mappings cannot be removed or reassigned: '+location+' / '+role);
  }
 }
 for(const [location,raw] of Object.entries(newMaps)){
  const previous=record(oldMaps[location]);
  const next=record(raw);
  for(const [role,code] of Object.entries(next)){
   if(Object.prototype.hasOwnProperty.call(previous,role))continue;
   if(!Object.prototype.hasOwnProperty.call(PAYROLL_ACCOUNT_CLASSES,role)||!validCode(code)||classes[code]!==PAYROLL_ACCOUNT_CLASSES[role]){
    throw new ConflictException('Only correctly classified new payroll account roles may be appended after posting: '+role);
   }
   if(Object.entries(next).some(([r,c])=>r!==role&&r.startsWith('PAYROLL_')&&typeof c==='string'&&c.toLowerCase()===code.toLowerCase())){
    throw new ConflictException('Distinct payroll account code required: '+role);
   }
  }
 }
}

export async function releaseReadiness(tx:Tx,values:Values){
 const activeSuperAdmins=await tx.user.count({where:{status:'ACTIVE',roles:{some:{role:{code:'SUPER_ADMIN'}}}}});
 const locations=await tx.location.findMany({where:{active:true},select:{id:true,code:true,name:true},orderBy:{code:'asc'}});
 const maps=config(values,'R12_ACCOUNTING_ACCOUNT_MAP');
 const classes=config(values,'R12_STATEMENT_ACCOUNT_CLASS_MAP');
 const corrections=config(values,'POS_FINANCIAL_CORRECTION_ACCOUNT_MAP');
 const costing=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'},select:{enabled:true}});
 const [db]=await tx.$queryRaw<Row[]>`SELECT r22e_accounting_cutover() AS cutover`;
 const cutover=values.R12_ACCOUNTING_CUTOVER_AT??'';
 const accountingReady=Boolean(costing?.enabled&&values.R12_ACCOUNTING_POSTING_ENABLED==='true'&&db?.cutover&&new Date(db.cutover).toISOString()===cutover);
 const payrollLocations=locations.map(l=>{
  const m=record(maps[l.id]);
  const missing=Object.entries(PAYROLL_ACCOUNT_CLASSES).filter(([r,c])=>!validCode(m[r])||classes[m[r]]!==c).map(([r])=>r);
  const codes=Object.keys(PAYROLL_ACCOUNT_CLASSES).map(r=>m[r]).filter(validCode).map(c=>c.toLowerCase());
  const duplicateCodes=[...new Set(codes.filter((c,i)=>codes.indexOf(c)!==i))];
  return {...l,missing,duplicateCodes,ready:missing.length===0&&duplicateCodes.length===0};
 });
 const payrollMappingReady=locations.length>0&&payrollLocations.every(l=>l.ready);
 const correctionMapping=CORRECTION_TYPES.map(type=>{
  const m=record(corrections[type]);
  const debit=m.debitAccountCode,credit=m.creditAccountCode;
  const ready=validCode(debit)&&validCode(credit)&&debit.toLowerCase()!==credit.toLowerCase()&&
   typeof classes[debit]==='string'&&typeof classes[credit]==='string';
  return {type,debit:validCode(debit)?debit:null,credit:validCode(credit)?credit:null,ready};
 });
 const posMappingReady=correctionMapping.every(m=>m.ready)&&values.POS_FINANCIAL_CORRECTION_PERIOD_POLICY==='CURRENT_PERIOD_ADJUSTMENT';
 const coverage=await tx.$queryRaw<Row[]>`SELECT * FROM "R12FinalReconciliationReadiness" ORDER BY "locationCode"`;
 const opening=await tx.$queryRaw<Row[]>`
  SELECT v."locationId",count(*)::integer AS total,
   count(*) FILTER(WHERE p."journalId" IS NOT NULL AND v."evidenceState"='EVIDENCE_PRESENT')::integer AS posted
  FROM "R12AccountingValuationEvidence" v
  LEFT JOIN "R12AccountingPostedEvent" p ON p."locationId"=v."locationId" AND p."sourceId"=v."costEventId" AND p."eventType"='INVENTORY_OPENING'
  WHERE v."eventType"='INVENTORY_OPENING' GROUP BY v."locationId"
 `;
 const integrity=await tx.$queryRaw<Row[]>`
  SELECT "locationId",count(*)::integer AS exceptions FROM "R12FinancialJournalIntegrity"
  WHERE status='POSTED' AND "integrityStatus"<>'BALANCED' GROUP BY "locationId"
 `;
 const financialLocations=locations.map(l=>{
  const c=coverage.find(r=>r.locationId===l.id);
  const o=opening.find(r=>r.locationId===l.id);
  const bad=integrity.find(r=>r.locationId===l.id);
  const required=Number(c?.requiredOpeningRoles??0);
  const reviewed=Number(c?.documentReviewedRoles??0);
  const remainingOpening=Number(o?.total??0)-Number(o?.posted??0);
  const historical=Number(c?.unresolvedHistoricalEvents??-1);
  const prospective=Number(c?.unpostedProspectiveEvents??-1);
  const journalExceptions=Number(bad?.exceptions??0);
  return {...l,required,reviewed,remainingOpening,historical,prospective,journalExceptions,
   ready:!!c&&required>0&&reviewed===required&&remainingOpening===0&&historical===0&&prospective===0&&journalExceptions===0};
 });
 // Include inactive-location exceptions rather than silently ignoring balances.
 const outsideActiveOpening=opening.filter(r=>!locations.some(l=>l.id===r.locationId)).reduce((sum,r)=>sum+Number(r.total)-Number(r.posted),0);
 const outsideActiveIntegrity=integrity.filter(r=>!locations.some(l=>l.id===r.locationId)).reduce((sum,r)=>sum+Number(r.exceptions),0);
 const financeReady=accountingReady&&locations.length>0&&financialLocations.every(l=>l.ready)&&outsideActiveOpening===0&&outsideActiveIntegrity===0;
 return {activeSuperAdmins,payrollRoles:PAYROLL_ACCOUNT_CLASSES,accountingReady,costingActive:Boolean(costing?.enabled),cutover:cutover||null,
  payrollMappingReady,payrollLocations,payrollReady:accountingReady&&payrollMappingReady,
  posMappingReady,correctionMapping,periodPolicy:values.POS_FINANCIAL_CORRECTION_PERIOD_POLICY,
  posReady:accountingReady&&posMappingReady,
  stages:POS_RELEASE_STAGES.map(key=>({key,enabled:values[key]==='true'})),
  finalPosReleaseSupported:true,finalPosReleaseScope:'SETTLED_REFUND_AND_PAIRED_EXCHANGE',offlineReleaseSupported:true,
  financeReady,financialLocations,outsideActiveOpening,outsideActiveIntegrity,
  financeEnabled:values.R12_FINANCE_COMPLETION_ENABLED==='true',
  operationalBalancesCertified:false,automaticClosure:false};
}

export async function validateReleaseChange(tx:Tx,before:Values,after:Values){
 const finance='R12_FINANCE_COMPLETION_ENABLED';
 const posting='R12_ACCOUNTING_POSTING_ENABLED';
 const changed=(key:string)=>before[key]!==after[key];
 const posChanged=POS_RELEASE_STAGES.some(k=>changed(k));
 const final='POS_FINANCIAL_CORRECTION_RELEASE_ENABLED';
 if(after[final]==='true'){
  if(after[posting]!=='true'||POS_RELEASE_STAGES.some(k=>after[k]!=='true')||
    after.POS_FINANCIAL_CORRECTION_PERIOD_POLICY!=='CURRENT_PERIOD_ADJUSTMENT')
   throw new ConflictException('Supported correction release requires all four correction stages and current-period accounting');
  if(changed(final)||changed('POS_FINANCIAL_CORRECTION_ACCOUNT_MAP')){
   if(!(await releaseReadiness(tx,after)).posReady)
    throw new ConflictException('Complete correction mappings and accounting prerequisites before final release');
  }
 }
 if(after[finance]==='true'&&after[posting]!=='true')throw new ConflictException('Financial completion requires authoritative accounting posting');
 if(POS_RELEASE_STAGES.some(k=>after[k]==='true')&&(posChanged||changed(posting)||changed('POS_FINANCIAL_CORRECTION_ACCOUNT_MAP')||changed('POS_FINANCIAL_CORRECTION_PERIOD_POLICY'))){
  if(after[posting]!=='true')throw new ConflictException('POS correction stages require authoritative accounting posting');
  for(let i=1;i<POS_RELEASE_STAGES.length;i++){
   if(after[POS_RELEASE_STAGES[i]]==='true'&&after[POS_RELEASE_STAGES[i-1]]!=='true')throw new ConflictException('Enable earlier correction stages first; suspend in reverse order');
  }
  if(POS_RELEASE_STAGES.some(k=>after[k]==='true'&&before[k]!=='true')){
   const readiness=await releaseReadiness(tx,after);
   if(!readiness.posReady)throw new ConflictException('POS correction release requires active accounting, approved distinct classified correction mappings and current-period adjustment treatment');
  }
 }
 if(after[finance]==='true'&&before[finance]!=='true'){
  const readiness=await releaseReadiness(tx,after);
  if(!readiness.financeReady)throw new ConflictException('Reconcile outstanding opening journals, current-cutover documents, historical and prospective events, and journal integrity for every location before enabling financial completion workflows');
 }
}
