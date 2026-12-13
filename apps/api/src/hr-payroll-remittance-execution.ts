import {
 BadRequestException,
 ConflictException,
 ForbiddenException,
 NotFoundException
} from '@nestjs/common';

import {Prisma} from '@prisma/client';

type Tx=Prisma.TransactionClient;

function identifier(value:unknown):string{

 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
   .test(value)
 ){
  throw new BadRequestException('Invalid identifier');
 }

 return value.toLowerCase();

}

function text(
 value:unknown,
 minimum:number,
 maximum:number
):string{

 if(
  typeof value!=='string'||
  value.trim().length<minimum||
  value.trim().length>maximum
 ){
  throw new BadRequestException(
   'Invalid documentary evidence'
  );
 }

 return value.trim();

}

function money(value:unknown):bigint{

 if(
  typeof value!=='string'||
  !/^\d{1,19}$/.test(value)
 ){
  throw new BadRequestException(
   'Positive integer paisa string required'
  );
 }

 const result=BigInt(value);

 if(
  result<=0n||
  result>9223372036854775807n
 ){
  throw new BadRequestException(
   'Invalid monetary amount'
  );
 }

 return result;

}

function date(value:unknown):Date{

 if(
  typeof value!=='string'||
  !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
   .test(value)
 ){
  throw new BadRequestException(
   'UTC ISO timestamp required'
  );
 }

 const result=new Date(value);

 if(
  !Number.isFinite(result.getTime())||
  result.toISOString()!==value||
  result.getTime()>Date.now()
 ){
  throw new BadRequestException(
   'Invalid remittance timestamp'
  );
 }

 return result;

}

export async function recordStatutoryRemittance(
 tx:Tx,
 actorId:string,
 body:any
){

 const liabilityId=identifier(
  body?.liabilityId
 );

 const amountPaisa=money(
  body?.amountPaisa
 );

 const paymentReference=text(
  body?.paymentReference,3,200
 );

 const evidence=text(
  body?.evidence,10,2000
 );

 const remittedAt=date(
  body?.remittedAt
 );

 const liability=
  await tx.hrPayrollStatutoryLiability.findUnique({
   where:{id:liabilityId},
   include:{
    authorization:{
     include:{
      review:{
       include:{
        submission:{
         include:{run:true}
        }
       }
      }
     }
    }
   }
  });

 if(!liability){
  throw new NotFoundException(
   'Statutory liability not found'
  );
 }

 const authorization=liability.authorization;
 const review=authorization.review;
 const submission=review.submission;
 const run=submission.run;

 if([
  authorization.authorizedById,
  review.reviewedById,
  submission.submittedById,
  run.calculatedById
 ].includes(actorId)){
  throw new ForbiddenException(
   'Independent statutory remittance executor required'
  );
 }

 if(liability.currency!=='PKR'){
  throw new ConflictException(
   'Unsupported statutory liability currency'
  );
 }

 if(remittedAt<liability.createdAt){
  throw new ConflictException(
   'Remittance precedes liability recognition'
  );
 }

 const referenceFilter={
  equals:paymentReference,
  mode:'insensitive' as const
 };

 const existing=
  await tx.hrPayrollStatutoryRemittance.findFirst({
   where:{paymentReference:referenceFilter}
  });

 if(existing){

  if(
   existing.liabilityId===liabilityId&&
   existing.amountPaisa===amountPaisa&&
   existing.remittedById===actorId&&
   existing.evidence===evidence&&
   existing.remittedAt.getTime()===
    remittedAt.getTime()
  ){
   return {
    ...existing,
    replayed:true
   };
  }

  throw new ConflictException(
   'Payment reference already recorded'
  );

 }

 const duplicate=await Promise.all([

  tx.hrPayrollSalaryPayment.findFirst({
   where:{paymentReference:referenceFilter},
   select:{id:true}
  }),

  tx.hrPayrollCreditDisbursement.findFirst({
   where:{paymentReference:referenceFilter},
   select:{id:true}
  }),

  tx.hrPayrollSettlementPayment.findFirst({
   where:{paymentReference:referenceFilter},
   select:{id:true}
  })

 ]);

 if(duplicate.some(Boolean)){
  throw new ConflictException(
   'Payment reference used by another financial operation'
  );
 }

 const aggregate=
  await tx.hrPayrollStatutoryRemittance.aggregate({
   where:{liabilityId},
   _sum:{amountPaisa:true}
  });

 const previouslyRemitted=
  aggregate._sum.amountPaisa??0n;

 const outstanding=
  liability.amountPaisa-previouslyRemitted;

 if(
  outstanding<0n||
  amountPaisa>outstanding
 ){
  throw new ConflictException(
   'Remittance exceeds outstanding statutory liability'
  );
 }

 const record=
  await tx.hrPayrollStatutoryRemittance.create({
   data:{
    liabilityId,
    amountPaisa,
    currency:'PKR',
    paymentReference,
    evidence,
    remittedById:actorId,
    remittedAt
   }
  });

 await tx.auditLog.create({
  data:{
   actorId,
   action:'HR_PAYROLL_STATUTORY_REMITTANCE_RECORDED',
   entityType:'HrPayrollStatutoryRemittance',
   entityId:record.id,
   after:{
    liabilityId,
    category:liability.category,
    contributionKind:liability.contributionKind,
    amountPaisa:amountPaisa.toString(),
    outstandingPaisa:
     (outstanding-amountPaisa).toString(),
    paymentReference
   }
  }
 });

 return record;

}
