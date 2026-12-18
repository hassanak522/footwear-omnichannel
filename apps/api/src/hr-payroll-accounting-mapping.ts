import {runtimeSetting} from './runtime-configuration';
import {
 ConflictException
} from '@nestjs/common';

export const PAYROLL_ACCOUNT_CLASSES:
 Readonly<Record<string,string>> = Object.freeze({

 PAYROLL_SALARY_EXPENSE:'OPERATING_EXPENSE',

 PAYROLL_COMMISSION_EXPENSE:'OPERATING_EXPENSE',

 PAYROLL_EMPLOYER_CONTRIBUTION_EXPENSE:
  'OPERATING_EXPENSE',

 PAYROLL_SETTLEMENT_EXPENSE:'OPERATING_EXPENSE',

 PAYROLL_GRATUITY_EXPENSE:'OPERATING_EXPENSE',

 PAYROLL_LEAVE_ENCASHMENT_EXPENSE:
  'OPERATING_EXPENSE',

 PAYROLL_SALARY_PAYABLE:'LIABILITY',

 PAYROLL_DEDUCTION_CLEARING:'LIABILITY',

 PAYROLL_INCOME_TAX_PAYABLE:'LIABILITY',

 PAYROLL_EOBI_PAYABLE:'LIABILITY',

 PAYROLL_SESSI_PAYABLE:'LIABILITY',

 PAYROLL_PROVIDENT_FUND_PAYABLE:'LIABILITY',

 PAYROLL_OTHER_DEDUCTION_PAYABLE:'LIABILITY',

 PAYROLL_SETTLEMENT_PAYABLE:'LIABILITY',

 PAYROLL_LOAN_RECEIVABLE:'ASSET',

 PAYROLL_ADVANCE_RECEIVABLE:'ASSET',

 PAYROLL_SETTLEMENT_RECEIVABLE:'ASSET',

 PAYROLL_BANK:'ASSET',

 PAYROLL_CASH:'ASSET'

});

export const PAYROLL_EVENT_TYPES = Object.freeze([

 'PAYROLL_AUTHORIZATION',

 'PAYROLL_SALARY_PAYMENT',

 'PAYROLL_CREDIT_DISBURSEMENT',

 'PAYROLL_CREDIT_RECOVERY',

 'PAYROLL_STATUTORY_RECOGNITION',

 'PAYROLL_EMPLOYER_CONTRIBUTION',

 'PAYROLL_STATUTORY_REMITTANCE',

 'PAYROLL_SETTLEMENT_AUTHORIZATION',

 'PAYROLL_SETTLEMENT_PAYMENT',

 'PAYROLL_SETTLEMENT_COLLECTION'

]);

export function isPayrollAccountingEvent(
 eventType:unknown
):boolean {

 return typeof eventType==='string' &&
  eventType.startsWith('PAYROLL_');

}

export function assertPayrollPostingBlocked(
 eventType:unknown
):void {

 if(isPayrollAccountingEvent(eventType)){

  throw new ConflictException(
   'Payroll journal posting is not activated. '+
   'Authoritative recognition, funding allocation, '+
   'account mapping and reconciliation are required.'
  );

 }

}

function configuration(
 name:string
):Record<string,unknown>{

 const raw=runtimeSetting(name);

 if(!raw){

  throw new ConflictException(
   'Finance-approved configuration unavailable: '+name
  );

 }

 let value:unknown;

 try{

  value=JSON.parse(raw);

 }catch{

  throw new ConflictException(
   'Invalid accounting configuration: '+name
  );

 }

 if(
  !value||
  typeof value!=='object'||
  Array.isArray(value)
 ){

  throw new ConflictException(
   'Accounting configuration must be an object: '+name
  );

 }

 return value as Record<string,unknown>;

}

export function validatePayrollAccountMapping(

 locationId:string,

 requiredRoles:readonly string[]

):Record<string,string>{

 if(
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
   .test(locationId)
 ){

  throw new ConflictException(
   'Valid payroll accounting location required'
  );

 }

 if(
  !Array.isArray(requiredRoles)||
  requiredRoles.length<2
 ){

  throw new ConflictException(
   'At least two payroll account roles required'
  );

 }

 const maps=configuration(
  'R12_ACCOUNTING_ACCOUNT_MAP'
 );

 const classes=configuration(
  'R12_STATEMENT_ACCOUNT_CLASS_MAP'
 );

 const rawMap=maps[locationId];

 if(
  !rawMap||
  typeof rawMap!=='object'||
  Array.isArray(rawMap)
 ){

  throw new ConflictException(
   'Approved payroll location account map unavailable'
  );

 }

 const locationMap=rawMap as Record<string,unknown>;

 const result:Record<string,string>={};

 for(const role of new Set(requiredRoles)){

  if(
   !Object.prototype.hasOwnProperty.call(
    PAYROLL_ACCOUNT_CLASSES,role
   )
  ){

   throw new ConflictException(
    'Unsupported payroll account role: '+role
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

  const expectedClass=PAYROLL_ACCOUNT_CLASSES[role];

  if(classes[code]!==expectedClass){

   throw new ConflictException(
    'Incorrect statement classification for '+role+
    '. Expected '+expectedClass
   );

  }

  result[role]=code;

 }

 const codes=Object.values(result).map(
  code=>code.toLowerCase()
 );

 if(
  codes.length<2||
  new Set(codes).size!==codes.length
 ){

  throw new ConflictException(
   'Conflicting payroll account mappings'
  );

 }

 return result;

}

export function payrollAccountMappingReadiness(
 locationId:string
){

 const roles=Object.keys(PAYROLL_ACCOUNT_CLASSES);

 const entries=roles.map(role=>{

  try{

   const maps=configuration(
    'R12_ACCOUNTING_ACCOUNT_MAP'
   );

   const classes=configuration(
    'R12_STATEMENT_ACCOUNT_CLASS_MAP'
   );

   const rawMap=maps[locationId];

   if(
    !rawMap||
    typeof rawMap!=='object'||
    Array.isArray(rawMap)
   ){

    throw new ConflictException(
     'Location mapping unavailable'
    );

   }

   const code=(
    rawMap as Record<string,unknown>
   )[role];

   if(
    typeof code!=='string'||
    !/^[A-Za-z0-9_-]{2,32}$/.test(code)
   ){

    throw new ConflictException(
     'Account code unavailable'
    );

   }

   if(classes[code]!==PAYROLL_ACCOUNT_CLASSES[role]){

    throw new ConflictException(
     'Statement classification mismatch'
    );

   }

   return {
    accountRole:role,
    accountCode:code,
    expectedClass:PAYROLL_ACCOUNT_CLASSES[role],
    status:'CONFIGURED'
   };

  }catch{

   return {
    accountRole:role,
    accountCode:null,
    expectedClass:PAYROLL_ACCOUNT_CLASSES[role],
    status:'REVIEW_REQUIRED'
   };

  }

 });

 const configured=entries.filter(
  row=>row.status==='CONFIGURED'
 );

 const duplicateCodes=configured
  .map(row=>String(row.accountCode).toLowerCase())
  .filter((code,index,all)=>all.indexOf(code)!==index);

 return {

  locationId,

  requiredRoles:roles.length,

  configuredRoles:configured.length,

  unresolvedRoles:roles.length-configured.length,

  duplicateAccountCodes:[
   ...new Set(duplicateCodes)
  ],

  mappingConfigurationComplete:
   configured.length===roles.length&&
   duplicateCodes.length===0,

  entries,

  journalPostingAuthorized:false,

  monetaryExecutionAuthorized:false

 };

}


export function validatePayrollFundingAccount(

 locationId:string,

 accountRole:'PAYROLL_BANK'|'PAYROLL_CASH',

 expectedAccountCode?:string

):string {

 if(
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
   .test(locationId)
 ){

  throw new ConflictException(
   'Valid payroll funding location required'
  );

 }

 if(
  accountRole!=='PAYROLL_BANK'&&
  accountRole!=='PAYROLL_CASH'
 ){

  throw new ConflictException(
   'Unsupported payroll funding account role'
  );

 }

 const maps=configuration(
  'R12_ACCOUNTING_ACCOUNT_MAP'
 );

 const classes=configuration(
  'R12_STATEMENT_ACCOUNT_CLASS_MAP'
 );

 const rawMap=maps[locationId];

 if(
  !rawMap||
  typeof rawMap!=='object'||
  Array.isArray(rawMap)
 ){

  throw new ConflictException(
   'Approved payroll funding account map unavailable'
  );

 }

 const locationMap=
  rawMap as Record<string,unknown>;

 const code=locationMap[accountRole];

 if(
  typeof code!=='string'||
  !/^[A-Za-z0-9_-]{2,32}$/.test(code)
 ){

  throw new ConflictException(
   'Approved payroll funding account unavailable'
  );

 }

 if(classes[code]!=='ASSET'){

  throw new ConflictException(
   'Payroll funding account must be classified as ASSET'
  );

 }

 const otherRole=
  accountRole==='PAYROLL_BANK'
   ?'PAYROLL_CASH'
   :'PAYROLL_BANK';

 const otherCode=locationMap[otherRole];

 if(
  typeof otherCode==='string'&&
  otherCode.toLowerCase()===code.toLowerCase()
 ){

  throw new ConflictException(
   'Bank and cash funding accounts must be distinct'
  );

 }

 if(
  expectedAccountCode!==undefined&&
  expectedAccountCode!==code
 ){

  throw new ConflictException(
   'Funding account differs from approved accounting configuration'
  );

 }

 return code;

}
