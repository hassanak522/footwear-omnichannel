import {ConflictException} from '@nestjs/common';

import {Prisma} from '@prisma/client';

import {
 loadUnifiedCreditBalance
} from './hr-payroll-credit-execution';

import {
 assertPayrollOperationEnabled
} from './hr-payroll-activation-controls';

type Tx=Prisma.TransactionClient;

export async function persistAtomicPayrollRecoveries(
 tx:Tx,
 actorId:string,
 authorizationId:string
){

 const authorization=
  await tx.hrPayrollAuthorization.findUnique({

   where:{id:authorizationId},

   include:{
    review:{
     include:{
      submission:{
       include:{run:true}
      }
     }
    }
   }

  });

 if(
  !authorization||
  authorization.authorizedById!==actorId
 ){
  throw new ConflictException(
   'Matching payroll authorizer required'
  );
 }

 const review=authorization.review;

 const submission=review.submission;

 const run=submission.run;

 if([
  review.reviewedById,
  submission.submittedById,
  run.calculatedById
 ].includes(actorId)){

  throw new ConflictException(
   'Independent payroll authorization required'
  );

 }

 const lines=await tx.$queryRaw<{

  payrollLineId:string;

  employeeId:string;

  currency:string;

  code:string;

  kind:string;

  amountPaisa:bigint;

  sourceReference:string;

 }[]>`

  SELECT

   l.id AS "payrollLineId",

   e."employeeId",

   e.currency,

   l.code,

   l.kind,

   l."amountPaisa",

   l."sourceReference"

  FROM "HrPayrollEmployee" e

  JOIN "HrPayrollLine" l
    ON l."payrollEmployeeId"=e.id

  WHERE e."runId"=${run.id}::uuid

   AND (

    l.code IN (
     'LOAN_RECOVERY',
     'SALARY_ADVANCE_RECOVERY',
     'CREDIT_RECOVERY'
    )

    OR l."sourceReference"
       LIKE 'CREDIT_INSTALLMENT:%'

   )

  ORDER BY e.id,l.id

 `;

 if(!lines.length){

  return {
   created:0,
   recoveredPaisa:'0'
  };

 }

 await assertPayrollOperationEnabled(
  tx,'CREDIT_RECOVERY'
 );

 let recoveredPaisa=0n;

 const evidence=
  'ATOMIC_PAYROLL_AUTHORIZATION:'+authorizationId;

 for(const line of lines){

  const installmentId=
   line.sourceReference.slice(
    'CREDIT_INSTALLMENT:'.length
   );

  if(
   line.kind!=='DEDUCTION'||
   line.currency!=='PKR'||
   line.amountPaisa<=0n||
   !line.sourceReference.startsWith(
    'CREDIT_INSTALLMENT:'
   )||
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    .test(installmentId)
  ){

   throw new ConflictException(
    'Invalid atomic recovery deduction'
   );

  }

  const installment=
   await tx.hrPayrollCreditInstallment.findUnique({

    where:{id:installmentId},

    include:{
     financialRecovery:true,
     agreement:{
      include:{
       decision:true,
       disbursement:true
      }
     }
    }

   });

  if(
   !installment||
   installment.financialRecovery||
   installment.periodId!==authorization.periodId||
   installment.amountPaisa!==line.amountPaisa
  ){

   throw new ConflictException(
    'Atomic recovery installment unavailable'
   );

  }

  const agreement=installment.agreement;

  const funded=agreement.disbursement;

  if(
   !funded||
   agreement.employeeId!==line.employeeId||
   agreement.decision?.decision!=='APPROVED'||
   !['LOAN','SALARY_ADVANCE'].includes(agreement.kind)||
   funded.currency!=='PKR'||
   funded.amountPaisa!==agreement.principalPaisa||
   funded.disbursedAt>authorization.createdAt||
   line.code!==(
    agreement.kind==='LOAN'
     ?'LOAN_RECOVERY'
     :'SALARY_ADVANCE_RECOVERY'
   )
  ){

   throw new ConflictException(
    'Atomic recovery funding evidence mismatch'
   );

  }

  const balance=await loadUnifiedCreditBalance(
   tx,funded.id
  );

  if(
   balance.agreementId!==agreement.id||
   balance.outstandingPaisa<line.amountPaisa
  ){

   throw new ConflictException(
    'Atomic recovery exceeds funded credit balance'
   );

  }

  const recovery=
   await tx.hrPayrollCreditRecovery.create({

    data:{

     authorizationId,

     installmentId,

     payrollLineId:line.payrollLineId,

     disbursementId:funded.id,

     amountPaisa:line.amountPaisa,

     currency:'PKR',

     evidence,

     recordedById:actorId

    }

   });

  await tx.auditLog.create({

   data:{

    actorId,

    action:'HR_PAYROLL_ATOMIC_CREDIT_RECOVERY',

    entityType:'HrPayrollCreditRecovery',

    entityId:recovery.id,

    after:{

     authorizationId,

     installmentId,

     payrollLineId:line.payrollLineId,

     disbursementId:funded.id,

     amountPaisa:line.amountPaisa.toString(),

     outstandingBeforePaisa:
      balance.outstandingPaisa.toString(),

     outstandingAfterPaisa:(
      balance.outstandingPaisa-line.amountPaisa
     ).toString(),

     recognitionMode:'ATOMIC_PAYROLL_AUTHORIZATION'

    }

   }

  });

  recoveredPaisa+=line.amountPaisa;

 }

 return {

  created:lines.length,

  recoveredPaisa:recoveredPaisa.toString()

 };

}