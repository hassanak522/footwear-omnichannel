import {BadRequestException,ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {Principal,assertLocation} from './auth';
import {reauthenticateOwner,soleOwner} from './owner-authorization';
import {RUNTIME_POLICY_CODE,runtimeSetting} from './runtime-configuration';
import {payrollActivationStatus} from './hr-payroll-activation-controls';

type Row=Record<string,any>;
type Tx=Prisma.TransactionClient;
export type FinancialOwnerScope='OPENING_JOURNAL_POST'|'DOCUMENT_REVIEW'|'HISTORICAL_MATCH';
const roles=['RETAIL_CASH','RETAIL_CARD_CLEARING','RETAIL_OTHER_CLEARING','RETAIL_SETTLEMENT_BANK','ACCOUNTS_RECEIVABLE','PETTY_CASH','ACCOUNTS_PAYABLE','GOODS_RECEIVED_NOT_INVOICED','CUSTOMER_CREDIT_LIABILITY','RETAIL_REFUND_LIABILITY','LANDED_COST_PAYABLE'];

export function financialCutover(){
 const raw=runtimeSetting('R12_ACCOUNTING_CUTOVER_AT')??'';
 const date=new Date(raw);
 if(runtimeSetting('R12_ACCOUNTING_POSTING_ENABLED')!=='true'||!Number.isFinite(date.getTime())||date.toISOString()!==raw||date.getTime()>Date.now()){
  throw new ConflictException('Approved accounting posting and cutover required');
 }
 return date;
}

export async function recordFinancialOwnerDecision(tx:Tx,user:Principal,body:Row,scope:FinancialOwnerScope,id:string,reference:string,note:string){
 const reason=await reauthenticateOwner(tx,user,body);
 const rows=await tx.$queryRaw<Row[]>`
  SELECT "version",r22e_accounting_cutover() AS "cutoverAt"
  FROM "EnterprisePolicy" WHERE code=${RUNTIME_POLICY_CODE} FOR SHARE
 `;
 const cutover=financialCutover();
 if(rows.length!==1||!rows[0].cutoverAt||new Date(rows[0].cutoverAt).getTime()!==cutover.getTime()){
  throw new ConflictException('Approved accounting cutover changed');
 }
 await tx.$executeRaw`
  INSERT INTO "R22FinancialOwnerDecision"("scope","recordId","ownerId","runtimeVersion","cutoverAt","documentReference","note","reason")
  VALUES (${scope},${id}::uuid,${user.id}::uuid,${Number(rows[0].version)},${cutover},${reference},${note},${reason})
 `;
 await tx.auditLog.create({data:{actorId:user.id,action:'OWNER_DIRECT_'+scope,
  entityType:'FinancialOwnerDecision',entityId:id,
  after:{scope,mode:'OWNER_DIRECT',reason,reference,cutover:cutover.toISOString(),runtimeVersion:Number(rows[0].version)}}});
}

export function requireReference(value:unknown,label:string,max=200):string{
 if(typeof value!=='string'||value.trim().length<3||value.trim().length>max)throw new BadRequestException('Valid '+label+' required');
 return value.trim();
}

export async function financialReadiness(tx:Tx,user:Principal,locationId:string){
 assertLocation(user,locationId);
 const location=await tx.location.findUnique({where:{id:locationId},select:{id:true,name:true,code:true,active:true,type:true}});
 if(!location?.active)throw new BadRequestException('Active financial location required');
 const cutover=financialCutover();
 const [dbCutover]=await tx.$queryRaw<Row[]>`SELECT r22e_accounting_cutover() AS "cutoverAt"`;
 if(!dbCutover?.cutoverAt||new Date(dbCutover.cutoverAt).getTime()!==cutover.getTime())throw new ConflictException('Runtime and database accounting cutover differ');
 const mapping=JSON.parse(runtimeSetting('R12_ACCOUNTING_ACCOUNT_MAP')??'{}')[locationId]??{};
 const classes=JSON.parse(runtimeSetting('R12_STATEMENT_ACCOUNT_CLASS_MAP')??'{}');
 const inventory=await tx.inventoryCostControl.findUnique({where:{id:'GLOBAL'},select:{enabled:true,activatedAt:true}});
 const opening=await tx.$queryRaw<Row[]>`
  SELECT v."costEventId" AS "sourceId",v."variantId",pv.sku,v.amount::text AS amount,v."quantityAfter"::text AS quantity,
   v."documentReference" AS "valuationReference",v."evidenceState",v."createdAt" AS "eventAt",
   r.id AS "reviewId",r.status AS "reviewStatus",r."preparedById",r."cutoverAt" AS "reviewCutoverAt",r.lines,
   p."journalId",d."ownerId" AS "directOwnerId",
   CASE WHEN p."journalId" IS NOT NULL THEN 'POSTED'
    WHEN r.status='PENDING' THEN 'PENDING' WHEN r.status='REJECTED' THEN 'REJECTED' ELSE 'NOT_PREPARED' END AS status
  FROM "R12AccountingValuationEvidence" v
  JOIN "ProductVariant" pv ON pv.id=v."variantId"
  LEFT JOIN LATERAL (
   SELECT q.* FROM "R12AccountingReviewRegister" q
   WHERE q."eventType"='INVENTORY_OPENING' AND q."locationId"=v."locationId" AND q."sourceId"=v."costEventId"
   ORDER BY CASE q.status WHEN 'POSTED' THEN 0 WHEN 'PENDING' THEN 1 ELSE 2 END,q."createdAt" DESC LIMIT 1
  ) r ON TRUE
  LEFT JOIN "R12AccountingPostedEvent" p ON p."eventType"='INVENTORY_OPENING' AND p."sourceId"=v."costEventId" AND p."locationId"=v."locationId"
  LEFT JOIN "R22FinancialOwnerDecision" d ON d.scope='OPENING_JOURNAL_POST' AND d."recordId"=r.id
  WHERE v."eventType"='INVENTORY_OPENING' AND v."locationId"=${locationId}::uuid
  ORDER BY v."createdAt",v."costEventId"
 `;
 const accounts:Row[]=[];
 const documents=await tx.$queryRaw<Row[]>`
  SELECT "accountRole","accountCode","ledgerBalance"::text,"operationalBalance"::text,"difference"::text,
   "currentCutoverLedgerBalance"::text,"documentReviewStatus",id,"evidenceReference","preparedById","createdAt"
  FROM "R12ReconciliationDocumentRegister" WHERE "locationId"=${locationId}::uuid AND "cutoverAt"=${cutover}
  ORDER BY "createdAt" DESC,id DESC
 `;
 // Derive all opening ledger balances from the posted ledger at the approved instant, not from operator-entered balances.
 for(const role of roles){
  const code=typeof mapping[role]==='string'?mapping[role]:null;
  const rows=code?await tx.$queryRaw<Row[]>`SELECT r12_h_ledger_balance(${locationId}::uuid,${code},${cutover}::timestamp)::text AS balance`:[];
  const latest=documents.find(d=>d.accountRole===role&&d.accountCode===code);
  const reviewed=documents.find(d=>d.accountRole===role&&d.accountCode===code&&d.documentReviewStatus==='REVIEWED'&&
   new Prisma.Decimal(d.difference).eq(0)&&new Prisma.Decimal(d.currentCutoverLedgerBalance).eq(d.ledgerBalance));
  accounts.push({role,code,class:code?classes[code]??null:null,ledgerBalance:rows[0]?.balance??null,
   document:reviewed??latest??null,status:!code?'MAPPING_REQUIRED':reviewed?'DOCUMENT_REVIEWED':latest?'DOCUMENT_PENDING_OR_DIFFERENCE':'EVIDENCE_REQUIRED'});
 }
 const [summary]=await tx.$queryRaw<Row[]>`SELECT * FROM "R12FinalReconciliationReadiness" WHERE "locationId"=${locationId}::uuid`;
 const [ledger]=await tx.$queryRaw<Row[]>`
  SELECT count(*)::integer AS "journalCount",count(*) FILTER(WHERE "integrityStatus"<>'BALANCED')::integer AS "integrityExceptions"
  FROM "R12FinancialJournalIntegrity" WHERE "locationId"=${locationId}::uuid AND "status"='POSTED'
 `;
 const [unresolved]=await tx.$queryRaw<Row[]>`SELECT count(*)::integer AS count FROM "R12AccountingUnresolvedEvidence" WHERE "locationId"=${locationId}::uuid`;
 const payroll=user.roles.includes('SUPER_ADMIN')?await payrollActivationStatus(tx):null;
 const openTotal=opening.reduce((n,r)=>n.add(r.amount),new Prisma.Decimal(0));
 const postedTotal=opening.filter(r=>r.status==='POSTED').reduce((n,r)=>n.add(r.amount),new Prisma.Decimal(0));
 return {
  location,cutover:cutover.toISOString(),inventory,opening,openingTotal:openTotal.toFixed(2),openingPostedTotal:postedTotal.toFixed(2),
  canOwnerAuthorize:await soleOwner(tx,user),accounts,summary,ledger,unresolved:unresolved?.count??0,
  payroll,accountingPostingEnabled:true,financialCompletionEnabled:runtimeSetting('R12_FINANCE_COMPLETION_ENABLED')==='true',
  documentReviewedRoles:accounts.filter(a=>a.status==='DOCUMENT_REVIEWED').length,
  operationalBalancesCertified:false,automaticClosure:false,
  posCorrectionFlags:[
   'POS_FINANCIAL_CORRECTION_RECORDING_ENABLED','POS_FINANCIAL_CORRECTION_ECONOMIC_EVENT_ENABLED',
   'POS_FINANCIAL_CORRECTION_POSTING_ENABLED','POS_FINANCIAL_CORRECTION_CLOSURE_ENABLED','POS_FINANCIAL_CORRECTION_RELEASE_ENABLED'
  ].map(key=>({key,enabled:runtimeSetting(key)==='true'}))
 };
}

export async function assertHistoricalCaseEligible(tx:Tx,locationId:string,eventType:string,sourceId:string,candidateJournalId:string){
 const cutover=financialCutover();
 const rows=await tx.$queryRaw<Row[]>`
  SELECT e."eventAt",j."createdAt" AS "journalAt"
  FROM "R12AccountingEventRegister" e JOIN "FinanceJournal" j ON j.id=${candidateJournalId}::uuid
  AND j."locationId"=e."locationId" AND j.status::text='POSTED'
  WHERE e."eventType"=${eventType} AND e."sourceId"=${sourceId}::uuid AND e."locationId"=${locationId}::uuid
  AND e."eventAt"<${cutover} AND j."createdAt"<${cutover}
 `;
 if(rows.length!==1)throw new ConflictException('Exact source event and posted journal before approved cutover required');
}
