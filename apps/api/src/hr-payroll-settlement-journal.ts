import {ConflictException} from '@nestjs/common';

import {
 validatePayrollAccountMapping
} from './hr-payroll-accounting-mapping';

type JournalLine={
 accountRole:string;
 debitPaisa:bigint;
 creditPaisa:bigint;
};

function money(value:unknown):bigint{

 const raw=String(value);

 if(!/^-?[0-9]+$/.test(raw)){
  throw new ConflictException(
   'Invalid settlement accounting amount'
  );
 }

 return BigInt(raw);

}

function positive(value:unknown):bigint{

 const amount=money(value);

 if(amount<=0n){
  throw new ConflictException(
   'Positive settlement accounting amount required'
  );
 }

 return amount;

}

export function constructSettlementJournal(
 locationId:string,
 proposal:{
  grossPaisa:bigint;
  deductionPaisa:bigint;
  netPaisa:bigint;
  calculationEvidence:unknown;
 },
 recoveryLines:readonly {
  kind:string;
  amountPaisa:unknown;
 }[]
){

 const evidence=proposal.calculationEvidence as any;

 if(
  !evidence||
  evidence.evidenceOrigin!=='REVIEWED_CALCULATION'||
  !Array.isArray(evidence.lines)||
  evidence.lines.length<1||
  evidence.lines.length>30
 ){

  throw new ConflictException(
   'Verified settlement calculation lines required'
  );

 }

 const entries=new Map<string,JournalLine>();

 function add(
  role:string,
  debit:bigint,
  credit:bigint
 ){

  if(
   debit<0n||
   credit<0n||
   (debit>0n&&credit>0n)
  ){

   throw new ConflictException(
    'Invalid settlement journal direction'
   );

  }

  if(debit===0n&&credit===0n){
   return;
  }

  const existing=entries.get(role)??{
   accountRole:role,
   debitPaisa:0n,
   creditPaisa:0n
  };

  existing.debitPaisa+=debit;
  existing.creditPaisa+=credit;

  entries.set(role,existing);

 }

 let gross=0n;
 let deductions=0n;
 let creditRecovery=0n;

 const references=new Set<string>();

 for(const line of evidence.lines){

  const amount=positive(line.amountPaisa);

  const reference=String(
   line.sourceReference??''
  ).trim();

  if(!reference||references.has(reference)){
   throw new ConflictException(
    'Duplicate or missing settlement source reference'
   );
  }

  references.add(reference);

  if(line.kind==='EARNING'){

   gross+=amount;

   switch(line.code){

    case 'OUTSTANDING_SALARY':
     add('PAYROLL_SALARY_EXPENSE',amount,0n);
     break;

    case 'GRATUITY':
     add('PAYROLL_GRATUITY_EXPENSE',amount,0n);
     break;

    case 'LEAVE_ENCASHMENT':
     add('PAYROLL_LEAVE_ENCASHMENT_EXPENSE',amount,0n);
     break;

    case 'COMMISSION':
     add('PAYROLL_COMMISSION_EXPENSE',amount,0n);
     break;

    case 'NOTICE_PAY':
    case 'BONUS':
    case 'OTHER_EARNINGS':
     add('PAYROLL_SETTLEMENT_EXPENSE',amount,0n);
     break;

    default:
     throw new ConflictException(
      'Unsupported settlement earning: '+line.code
     );

   }

  }else if(line.kind==='DEDUCTION'){

   deductions+=amount;

   switch(line.code){

    case 'INCOME_TAX':
     add('PAYROLL_INCOME_TAX_PAYABLE',0n,amount);
     break;

    case 'CREDIT_RECOVERY':
     creditRecovery+=amount;
     break;

    case 'NOTICE_RECOVERY':
    case 'OTHER_DEDUCTIONS':

     // These deductions require a finance-approved
     // classification before journal recognition.
     throw new ConflictException(
      'Unresolved settlement deduction classification: '+
      line.code
     );

    default:
     throw new ConflictException(
      'Unsupported settlement deduction: '+line.code
     );

   }

  }else{

   throw new ConflictException(
    'Unsupported settlement calculation line kind'
   );

  }

 }

 let allocatedRecovery=0n;

 for(const recovery of recoveryLines){

  const amount=positive(recovery.amountPaisa);

  allocatedRecovery+=amount;

  if(recovery.kind==='LOAN'){

   add('PAYROLL_LOAN_RECEIVABLE',0n,amount);

  }else if(recovery.kind==='SALARY_ADVANCE'){

   add('PAYROLL_ADVANCE_RECEIVABLE',0n,amount);

  }else{

   throw new ConflictException(
    'Unsupported settlement credit classification'
   );

  }

 }

 if(allocatedRecovery!==creditRecovery){

  throw new ConflictException(
   'Settlement credit allocation does not reconcile'
  );

 }

 const net=gross-deductions;

 if(
  gross!==proposal.grossPaisa||
  deductions!==proposal.deductionPaisa||
  net!==proposal.netPaisa
 ){

  throw new ConflictException(
   'Settlement journal totals do not match proposal'
  );

 }

 if(net>0n){

  add('PAYROLL_SETTLEMENT_PAYABLE',0n,net);

 }else if(net<0n){

  add('PAYROLL_SETTLEMENT_RECEIVABLE',-net,0n);

 }

 const lines=[...entries.values()].sort(
  (a,b)=>a.accountRole.localeCompare(b.accountRole)
 );

 if(lines.length<2||lines.length>50){

  throw new ConflictException(
   'Settlement journal line count is invalid'
  );

 }

 let totalDebit=0n;
 let totalCredit=0n;

 const maximum=99999999999999n;

 for(const line of lines){

  if(
   line.debitPaisa>maximum||
   line.creditPaisa>maximum||
   (line.debitPaisa>0n&&line.creditPaisa>0n)
  ){

   throw new ConflictException(
    'Settlement journal line exceeds accounting contract'
   );

  }

  totalDebit+=line.debitPaisa;
  totalCredit+=line.creditPaisa;

 }

 if(totalDebit<=0n||totalDebit!==totalCredit){

  throw new ConflictException(
   'Settlement journal is not balanced'
  );

 }

 const accountMap=validatePayrollAccountMapping(
  locationId,
  lines.map(line=>line.accountRole)
 );

 function decimal(amount:bigint):string{

  return (
   (amount/100n).toString()+'.'+
   (amount%100n).toString().padStart(2,'0')
  );

 }

 return {

  eventType:'PAYROLL_SETTLEMENT_AUTHORIZATION',

  locationId,

  currency:'PKR',

  grossPaisa:gross.toString(),

  deductionPaisa:deductions.toString(),

  netPaisa:net.toString(),

  totalDebitPaisa:totalDebit.toString(),

  totalCreditPaisa:totalCredit.toString(),

  accountMap,

  lines:lines.map((line,index)=>({

   lineNumber:index+1,

   accountRole:line.accountRole,

   accountCode:accountMap[line.accountRole],

   debitPaisa:line.debitPaisa.toString(),

   creditPaisa:line.creditPaisa.toString(),

   debit:decimal(line.debitPaisa),

   credit:decimal(line.creditPaisa)

  })),

  balanced:true,

  journalPersisted:false,

  postingAuthorized:false

 };

}
