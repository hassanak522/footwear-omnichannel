import {ConflictException} from '@nestjs/common';

import {Prisma} from '@prisma/client';

export async function loadUnifiedCreditBalance(
 tx:Prisma.TransactionClient,
 disbursementId:string
){

 if(
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
   .test(disbursementId)
 ){
  throw new ConflictException(
   'Invalid funded credit identifier'
  );
 }

 const rows=await tx.$queryRaw<{
  disbursementId:string;
  agreementId:string;
  currency:string;
  principalPaisa:bigint;
  payrollRecoveredPaisa:bigint;
  settlementRecoveredPaisa:bigint;
 }[]>`
  SELECT
   d.id AS "disbursementId",
   d."agreementId",
   d.currency,
   d."amountPaisa" AS "principalPaisa",

   COALESCE((
    SELECT SUM(r."amountPaisa")
    FROM "HrPayrollCreditRecovery" r
    WHERE r."disbursementId"=d.id
   ),0)::bigint AS "payrollRecoveredPaisa",

   COALESCE((
    SELECT SUM(r."amountPaisa")
    FROM "HrPayrollSettlementCreditRecovery" r
    WHERE r."disbursementId"=d.id
   ),0)::bigint AS "settlementRecoveredPaisa"

  FROM "HrPayrollCreditDisbursement" d

  WHERE d.id=${disbursementId}::uuid

  FOR UPDATE OF d
 `;

 if(rows.length!==1){

  throw new ConflictException(
   'Funded credit balance unavailable'
  );

 }

 const row=rows[0];

 const recoveredPaisa=
  row.payrollRecoveredPaisa+
  row.settlementRecoveredPaisa;

 const outstandingPaisa=
  row.principalPaisa-recoveredPaisa;

 if(
  row.currency!=='PKR'||
  row.principalPaisa<=0n||
  row.payrollRecoveredPaisa<0n||
  row.settlementRecoveredPaisa<0n||
  outstandingPaisa<0n
 ){

  throw new ConflictException(
   'Unified employee credit balance is invalid'
  );

 }

 return {

  ...row,

  recoveredPaisa,

  outstandingPaisa

 };

}

export interface FundedCreditRecoveryEvidence {
 agreementId:string;
 disbursementId:string;
 installmentId:string;
 employeeId:string;
 periodId:string;
 creditKind:string;
 code:string;
 description:string;
 sourceReference:string;
 amountPaisa:bigint;
 principalPaisa:bigint;
 previouslyRecoveredPaisa:bigint;
 outstandingBeforePaisa:bigint;
 projectedOutstandingPaisa:bigint;
 disbursedAt:Date;
}

export async function calculateFundedCreditRecoveries(
 tx:any,
 employeeId:string,
 periodId:string,
 availablePaisa:bigint
):Promise<FundedCreditRecoveryEvidence[]>{

 if(availablePaisa<0n)
  throw new ConflictException(
   'Existing deductions exceed available earnings'
  );

 const installments=
  await tx.hrPayrollCreditInstallment.findMany({
   where:{
    periodId,
    agreement:{
     employeeId,
     decision:{
      is:{decision:'APPROVED'}
     },
     disbursement:{
      isNot:null
     }
    }
   },
   include:{
    financialRecovery:true,
    agreement:{
     include:{
      decision:true,
      disbursement:{
       include:{
        recoveries:true
       }
      }
     }
    }
   },
   orderBy:[
    {agreementId:'asc'},
    {sequence:'asc'}
   ]
  });

 const result:FundedCreditRecoveryEvidence[]=[];

 let available=availablePaisa;

 for(const installment of installments){

  const agreement=installment.agreement;
  const funded=agreement.disbursement;

  if(!funded)
   continue;

  if(agreement.decision?.decision!=='APPROVED')
   throw new ConflictException(
    'Funded credit lacks approved agreement evidence'
   );

  if(!['LOAN','SALARY_ADVANCE'].includes(
   agreement.kind
  ))
   throw new ConflictException(
    'Unsupported funded credit classification'
   );

  if(funded.currency!=='PKR')
   throw new ConflictException(
    'Funded credit currency mismatch'
   );

  if(funded.amountPaisa!==agreement.principalPaisa)
   throw new ConflictException(
    'Funded credit principal mismatch'
   );

  if(installment.financialRecovery)
   throw new ConflictException(
    'Scheduled installment already financially recovered'
   );

  const balance=await loadUnifiedCreditBalance(
   tx,funded.id
  );

  if(
   balance.agreementId!==agreement.id||
   balance.principalPaisa!==BigInt(funded.amountPaisa)
  ){
   throw new ConflictException(
    'Unified funded credit identity mismatch'
   );
  }

  const recovered=balance.recoveredPaisa;

  const principal=balance.principalPaisa;

  const outstanding=balance.outstandingPaisa;
  const amount=BigInt(installment.amountPaisa);

  if(outstanding<0n)
   throw new ConflictException(
    'Employee credit register is over-recovered'
   );

  if(amount<=0n||amount>outstanding)
   throw new ConflictException(
    'Scheduled installment exceeds funded outstanding credit'
   );

  if(amount>available)
   throw new ConflictException(
    'Insufficient net earnings for scheduled credit recovery. '+
    'An independently approved recovery adjustment is required.'
   );

  available-=amount;

  result.push({
   agreementId:agreement.id,
   disbursementId:funded.id,
   installmentId:installment.id,
   employeeId,
   periodId,
   creditKind:agreement.kind,
   code:agreement.kind==='LOAN'
    ?'LOAN_RECOVERY'
    :'SALARY_ADVANCE_RECOVERY',
   description:agreement.kind==='LOAN'
    ?'Scheduled funded employee loan recovery'
    :'Scheduled funded salary advance recovery',
   sourceReference:'CREDIT_INSTALLMENT:'+installment.id,
   amountPaisa:amount,
   principalPaisa:principal,
   previouslyRecoveredPaisa:recovered,
   outstandingBeforePaisa:outstanding,
   projectedOutstandingPaisa:outstanding-amount,
   disbursedAt:funded.disbursedAt
  });
 }

 return result;
}
