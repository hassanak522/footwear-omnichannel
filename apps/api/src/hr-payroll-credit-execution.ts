import {ConflictException} from '@nestjs/common';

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

  const recovered:bigint=funded.recoveries.reduce(
   (sum:bigint,row:any)=>
    sum+BigInt(row.amountPaisa),
   0n
  );

  const principal=BigInt(funded.amountPaisa);
  const outstanding=principal-recovered;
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
