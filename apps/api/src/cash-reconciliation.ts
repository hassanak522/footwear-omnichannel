import {
 hasCentralFinanceReadAccess,
 assertFinanceReadLocation
} from './finance-read-access';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { IsEnum, IsNumber, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { CashReconciliationStatus, Prisma } from '@prisma/client';
import { Db } from './db';
import {isSingleBranchOperator} from './retail-branch-approval';

const MATCHED_CASH_NOTE='System matched closing snapshot and verified cash denominations; no variance. Physical handover remains separate.';
import { assertLocation, CurrentUser, JwtAuthGuard, Principal, Roles, RolesGuard } from './auth';

class SubmitCashDto {
 @IsUUID() shiftId!:string;
 @IsNumber({maxDecimalPlaces:2}) @Min(0) countedCash!:number;
 @IsString() @MaxLength(1000) note!:string;
}
class ReviewCashDto {
 @IsEnum(CashReconciliationStatus) status!:CashReconciliationStatus;
 @IsString() @MaxLength(2000) note!:string;
}
@Controller('cash-reconciliation')
@UseGuards(JwtAuthGuard,RolesGuard)
export class CashReconciliationController {
 constructor(private readonly db:Db){}
 private isManager(u:Principal){return u.roles.includes('SUPER_ADMIN')||u.roles.includes('BRANCH_MANAGER');}
 private async getAccessible(id:string,u:Principal){
  const rec=await this.db.cashReconciliation.findUniqueOrThrow({where:{id}});
  assertFinanceReadLocation(u,rec.locationId);
  if(
   !hasCentralFinanceReadAccess(u)&&
   !this.isManager(u)&&
   rec.submittedById!==u.id
  ){
   throw new ForbiddenException(
    'Only your own reconciliation is accessible'
   );
  }
  return rec;
 }
  @Post('submit') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
  async submit(@Body() d:SubmitCashDto,@CurrentUser() u:Principal){
    try{
      return await this.db.$transaction(async tx=>{
        const {shift,snapshot}=await this.cashOperationsContext(tx,d.shiftId,u);
        const countedCents=Math.round(d.countedCash*100);
        const snapshotCountedCents=Math.round(snapshot.countedCash.toNumber()*100);
        if(countedCents!==snapshotCountedCents)throw new ConflictException('Reconciliation counted cash must equal the shift closing snapshot; record a separate recount discrepancy');
        const matched=await this.routineCashMatch(tx,shift,snapshot,u);
        const record=await tx.cashReconciliation.create({data:{
          shiftId:shift.id,locationId:shift.locationId,
          openingCash:snapshot.openingCash,recordedCashSales:snapshot.cashSales,
          expectedCash:snapshot.expectedCash,countedCash:snapshot.countedCash,variance:snapshot.variance,
          cashierNote:d.note.trim(),submittedById:u.id,
          status:matched?'APPROVED':'SUBMITTED',
          ...(matched?{reviewedById:u.id,reviewedAt:new Date(),reviewNote:MATCHED_CASH_NOTE}:{})
        }});
        if(matched)await tx.auditLog.create({data:{
          actorId:u.id,action:'CASH_RECONCILIATION_REVIEWED',entityType:'CashReconciliation',
          entityId:record.id,before:{status:'SUBMITTED'},after:{
           status:'APPROVED',shiftId:shift.id,locationId:shift.locationId,
           submittedById:u.id,reviewedById:u.id,variance:record.variance.toString(),
           reviewNote:MATCHED_CASH_NOTE,authorization:'SYSTEM_MATCHED_SINGLE_BRANCH_OPERATOR',
           independentPhysicalReceipt:false
          }
        }});
        return record;
      },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    }catch(e){if(e instanceof Prisma.PrismaClientKnownRequestError&&e.code==='P2002')throw new ConflictException('Reconciliation already submitted for this shift');throw e;}
  }
 @Get()
 @Roles(
  'SUPER_ADMIN',
  'BRANCH_MANAGER',
  'CASHIER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 )
 async list(
  @Query('locationId') locationId:string,
  @CurrentUser() u:Principal
 ){
  if(!locationId){
   throw new BadRequestException('locationId required');
  }

  assertFinanceReadLocation(u,locationId);

  const unrestricted=
   hasCentralFinanceReadAccess(u)||this.isManager(u);

  return this.db.cashReconciliation.findMany({
   where:{
    locationId,
    ...(!unrestricted?{submittedById:u.id}:{})
   },
   orderBy:{submittedAt:'desc'},
   take:100
  });
 }

 // D24_FINAL_CASH_OPERATIONS

 private async cashOperationsContext(
   tx:Prisma.TransactionClient,
   shiftId:string,
   u:Principal
 ){
   await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
       hashtext(${`pos-shift-id:${shiftId}`})
     )
   `;

   const shift=await tx.posShift.findUniqueOrThrow({
     where:{id:shiftId}
   });

   assertLocation(u,shift.locationId);

   if(!this.isManager(u)&&shift.cashierId!==u.id){
     throw new ForbiddenException('Not your shift');
   }

   if(shift.status!=='CLOSED'){
     throw new ConflictException('Closed shift required');
   }

   const snapshot=await tx.posShiftClosingSnapshot.findUnique({
     where:{shiftId}
   });

   if(!snapshot||
      snapshot.locationId!==shift.locationId||
      snapshot.cashierId!==shift.cashierId||
      snapshot.deviceId!==shift.deviceId){
     throw new ConflictException(
       'Verified closing snapshot required'
     );
   }

   return {shift,snapshot};
 }

 private async routineCashMatch(
   tx:Prisma.TransactionClient,
   shift:{id:string;locationId:string;deviceId:string;cashierId:string;status:string},
   snapshot:{locationId:string;deviceId:string;cashierId:string;variance:Prisma.Decimal;countedCash:Prisma.Decimal;expectedCash:Prisma.Decimal;conflictedSales:number},
   u:Principal
 ){
   if(shift.status!=='CLOSED'||shift.cashierId!==u.id||
      snapshot.locationId!==shift.locationId||snapshot.deviceId!==shift.deviceId||
      snapshot.cashierId!==shift.cashierId||!snapshot.variance.eq(0)||
      !snapshot.countedCash.eq(snapshot.expectedCash)||snapshot.conflictedSales!==0||
      !await isSingleBranchOperator(tx,u,shift.locationId))return false;
   const count=await tx.posCashDenominationCount.findUnique({where:{shiftId:shift.id}});
   return !!count&&count.recordedById===u.id&&count.locationId===shift.locationId&&
    count.total.eq(snapshot.countedCash);
 }

 @Get('operations/:shiftId')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 async cashOperations(
   @Param('shiftId') shiftId:string,
   @CurrentUser() u:Principal
 ){
   return this.db.$transaction(async tx=>{
     const {shift,snapshot}=
       await this.cashOperationsContext(tx,shiftId,u);

     const denominationCount=
       await tx.posCashDenominationCount.findUnique({
         where:{shiftId}
       });

     const reconciliation=
       await tx.cashReconciliation.findUnique({
         where:{shiftId}
       });

     const handover=
       await tx.posCashHandover.findUnique({
         where:{shiftId}
       });

     return {
       shiftId,
       locationId:shift.locationId,
       currency:'PKR',
       snapshot,
       denominationCount,
       reconciliation,
       handover,
       denominationRecorded:!!denominationCount,
       reconciliationApproved:
         reconciliation?.status==='APPROVED',
       handoverAcknowledged:
         handover?.status==='ACKNOWLEDGED',
       cashOperationsComplete:
         !!denominationCount&&
         reconciliation?.status==='APPROVED'&&
         handover?.status==='ACKNOWLEDGED'
     };
   });
 }

 @Post('operations/:shiftId/denominations')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 async recordDenominations(
   @Param('shiftId') shiftId:string,
   @Body() body:{denominations:Record<string,number>},
   @CurrentUser() u:Principal
 ){
   const allowed=[
     '1','2','5','10','20','50',
     '100','500','1000','5000'
   ];

   const input=body?.denominations;

   if(!input||typeof input!=='object'||Array.isArray(input)){
     throw new BadRequestException(
       'Denomination quantities required'
     );
   }

   const entries=Object.entries(input);

   if(entries.length>allowed.length||
      entries.some(([key,value])=>
        !allowed.includes(key)||
        !Number.isSafeInteger(value)||
        value<0||
        value>1000000
      )){
     throw new BadRequestException(
       'Invalid denomination quantities'
     );
   }

   const total=entries.reduce(
     (sum,[key,value])=>
       sum.plus(new Prisma.Decimal(key).mul(value)),
     new Prisma.Decimal(0)
   );

   return this.db.$transaction(async tx=>{
     const {shift,snapshot}=
       await this.cashOperationsContext(tx,shiftId,u);

     if(!total.eq(snapshot.countedCash)){
       throw new ConflictException(
         'Denomination total must equal closing counted cash'
       );
     }

     const existing=
       await tx.posCashDenominationCount.findUnique({
         where:{shiftId}
       });

     if(existing){
       const previous=existing.denominations as
         Record<string,number>;

       if(existing.recordedById===u.id&&
          allowed.every(key=>
            (previous[key]??0)===(input[key]??0)
          )){
         return existing;
       }

       throw new ConflictException(
         'Denomination count already recorded'
       );
     }

     const record=await tx.posCashDenominationCount.create({
       data:{
         shiftId,
         locationId:shift.locationId,
         denominations:input,
         total,
         recordedById:u.id
       }
     });

     await tx.auditLog.create({
       data:{
         actorId:u.id,
         action:'POS_CASH_DENOMINATIONS_RECORDED',
         entityType:'PosCashDenominationCount',
         entityId:record.id,
         after:{
           shiftId,
           locationId:shift.locationId,
           total:total.toString(),
           denominations:input
         }
       }
     });

     return record;
   });
 }

 @Post('operations/:shiftId/handover')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 async submitHandover(
   @Param('shiftId') shiftId:string,
   @Body() body:{note:string},
   @CurrentUser() u:Principal
 ){
   const note=typeof body?.note==='string'
     ?body.note.trim():'';

   if(note.length<3||note.length>1000){
     throw new BadRequestException(
       'Handover note required, maximum 1000 characters'
     );
   }

   return this.db.$transaction(async tx=>{
     const {shift,snapshot}=
       await this.cashOperationsContext(tx,shiftId,u);

     const existing=await tx.posCashHandover.findUnique({
       where:{shiftId}
     });

     if(existing){
       if(existing.submittedById===u.id&&
          existing.submissionNote===note){
         return existing;
       }

       throw new ConflictException(
         'Handover already submitted'
       );
     }

     const count=
       await tx.posCashDenominationCount.findUnique({
         where:{shiftId}
       });

     if(!count||!count.total.eq(snapshot.countedCash)){
       throw new ConflictException(
         'Verified denomination count required'
       );
     }

     const reconciliation=
       await tx.cashReconciliation.findUnique({
         where:{shiftId}
       });

     if(!reconciliation||
        reconciliation.status!=='APPROVED'||
        !reconciliation.countedCash.eq(count.total)){
       throw new ConflictException(
         'Approved cash reconciliation required'
       );
     }

     const record=await tx.posCashHandover.create({
       data:{
         shiftId,
         locationId:shift.locationId,
         amount:count.total,
         submittedById:u.id,
         submissionNote:note
       }
     });

     await tx.auditLog.create({
       data:{
         actorId:u.id,
         action:'POS_CASH_HANDOVER_SUBMITTED',
         entityType:'PosCashHandover',
         entityId:record.id,
         after:{
           shiftId,
           locationId:shift.locationId,
           amount:record.amount.toString(),
           note
         }
       }
     });

     return record;
   });
 }

 @Post('operations/:shiftId/handover/acknowledge')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 async acknowledgeHandover(
   @Param('shiftId') shiftId:string,
   @Body() body:{note:string},
   @CurrentUser() u:Principal
 ){
   const note=typeof body?.note==='string'
     ?body.note.trim():'';

   if(note.length<3||note.length>1000){
     throw new BadRequestException(
       'Acknowledgement note required'
     );
   }

   return this.db.$transaction(async tx=>{
     const {shift,snapshot}=
       await this.cashOperationsContext(tx,shiftId,u);

     const record=await tx.posCashHandover.findUniqueOrThrow({
       where:{shiftId}
     });

     if(record.submittedById===u.id||
        shift.cashierId===u.id){
       throw new ForbiddenException(
         'Independent cash recipient required'
       );
     }

     if(record.status==='ACKNOWLEDGED'&&
        record.acknowledgedById===u.id&&
        record.acknowledgementNote===note){
       return record;
     }

     if(record.status!=='SUBMITTED'||
        record.locationId!==shift.locationId||
        !record.amount.eq(snapshot.countedCash)){
       throw new ConflictException(
         'Invalid cash handover state'
       );
     }

     const changed=await tx.posCashHandover.updateMany({
       where:{
         id:record.id,
         status:'SUBMITTED'
       },
       data:{
         status:'ACKNOWLEDGED',
         acknowledgedById:u.id,
         acknowledgedAt:new Date(),
         acknowledgementNote:note
       }
     });

     if(changed.count!==1){
       throw new ConflictException(
         'Handover changed; reload'
       );
     }

     await tx.auditLog.create({
       data:{
         actorId:u.id,
         action:'POS_CASH_HANDOVER_ACKNOWLEDGED',
         entityType:'PosCashHandover',
         entityId:record.id,
         after:{
           shiftId,
           locationId:shift.locationId,
           amount:record.amount.toString(),
           note
         }
       }
     });

     return tx.posCashHandover.findUniqueOrThrow({
       where:{id:record.id}
     });
   });
 }


 // R11_E4C_CASH_VARIANCE

 @Get('finance/variances')
 @Roles(
  'SUPER_ADMIN',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 )
 async varianceRegister(
  @Query('locationId') locationId:string,
  @Query('status') status:string,
  @CurrentUser() u:Principal
 ){

  if(
   locationId&&
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId)
  ){
   throw new BadRequestException('Invalid location ID');
  }

  if(
   status&&
   !['SUBMITTED','DISPUTED','APPROVED'].includes(status)
  ){
   throw new BadRequestException('Invalid status filter');
  }

  const where:Prisma.CashReconciliationWhereInput={
   variance:{not:0},
   ...(locationId?{locationId}:{}),
   ...(status
    ?{status:status as CashReconciliationStatus}
    :{})
  };

  return this.db.$transaction(async tx=>{

   const rows=await tx.cashReconciliation.findMany({
    where,
    orderBy:{submittedAt:'desc'},
    take:501
   });

   if(rows.length>500){
    throw new BadRequestException(
     'More than 500 variance records. Filter by location or status.'
    );
   }

   const locationIds=Array.from(
    new Set(rows.map(row=>row.locationId))
   );

   const locations=await tx.location.findMany({
    where:{id:{in:locationIds}},
    select:{id:true,code:true,name:true}
   });

   const locationMap=new Map(
    locations.map(row=>[row.id,row])
   );

   let shortages=new Prisma.Decimal(0);
   let overages=new Prisma.Decimal(0);
   let unresolvedShortages=new Prisma.Decimal(0);
   let unresolvedOverages=new Prisma.Decimal(0);

   for(const row of rows){

    const difference=row.countedCash.minus(row.expectedCash);

    if(difference.lt(0)){
     shortages=shortages.plus(difference.abs());

     if(row.status!=='APPROVED'){
      unresolvedShortages=
       unresolvedShortages.plus(difference.abs());
     }
    }

    if(difference.gt(0)){
     overages=overages.plus(difference);

     if(row.status!=='APPROVED'){
      unresolvedOverages=
       unresolvedOverages.plus(difference);
     }
    }
   }

   return {
    currency:'PKR',
    generatedAt:new Date().toISOString(),
    summary:{
     records:rows.length,
     submitted:rows.filter(
      row=>row.status==='SUBMITTED'
     ).length,
     disputed:rows.filter(
      row=>row.status==='DISPUTED'
     ).length,
     approved:rows.filter(
      row=>row.status==='APPROVED'
     ).length,
     shortages:shortages.toFixed(2),
     overages:overages.toFixed(2),
     unresolvedShortages:unresolvedShortages.toFixed(2),
     unresolvedOverages:unresolvedOverages.toFixed(2)
    },
    rows:rows.map(row=>({
     ...row,
     location:locationMap.get(row.locationId)??null,
     difference:row.countedCash
      .minus(row.expectedCash).toFixed(2),
     canResolve:
      row.status==='DISPUTED'&&
      (
       u.roles.includes('SUPER_ADMIN')||
       u.roles.includes('FINANCE_MANAGER')
      )&&
      row.submittedById!==u.id&&
      row.reviewedById!==u.id
    })),
    warning:
     'Approved reconciliation does not prove cash recovery or accounting settlement.'
   };

  },{
   isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead
  });
 }

 @Get('finance/:id/history')
 @Roles(
  'SUPER_ADMIN',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 )
 async varianceHistory(
  @Param('id') id:string,
  @CurrentUser() u:Principal
 ){

  await this.getAccessible(id,u);

  return this.db.auditLog.findMany({
   where:{
    entityType:'CashReconciliation',
    entityId:id
   },
   orderBy:{createdAt:'asc'},
   take:200
  });
 }

 @Post('finance/:id/resolve')
 @Roles('SUPER_ADMIN','FINANCE_MANAGER')
 async resolveVariance(
  @Param('id') id:string,
  @Body() body:{
   disposition:string;
   evidence:string;
   expectedReviewedAt:string
  },
  @CurrentUser() u:Principal
 ){

  if(
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  ){
   throw new BadRequestException('Invalid reconciliation ID');
  }

  const disposition=body?.disposition;

  const evidence=typeof body?.evidence==='string'
   ?body.evidence.trim():'';

  if(![
   'VARIANCE_ACCEPTED',
   'EXTERNAL_RECOVERY_EVIDENCE_REVIEWED',
   'RECOUNT_EVIDENCE_REVIEWED'
  ].includes(disposition)){
   throw new BadRequestException(
    'Select a valid resolution disposition'
   );
  }

  if(evidence.length<30||evidence.length>1800){
   throw new BadRequestException(
    'Resolution evidence must contain 30 to 1800 characters'
   );
  }

  const expected=new Date(body?.expectedReviewedAt);

  if(!Number.isFinite(expected.getTime())){
   throw new BadRequestException(
    'Current review timestamp required'
   );
  }

  return this.db.$transaction(async tx=>{

   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext(${`cash-reconciliation-resolution:${id}`})
    )
   `;

   const rec=await tx.cashReconciliation.findUnique({
    where:{id}
   });

   if(!rec){
    throw new BadRequestException(
     'Reconciliation not found'
    );
   }

   if(rec.status!=='DISPUTED'){
    throw new ConflictException(
     'Only disputed reconciliations can be resolved'
    );
   }

   if(
    !rec.reviewedAt||
    rec.reviewedAt.getTime()!==expected.getTime()
   ){
    throw new ConflictException(
     'Reconciliation changed; reload before resolving'
    );
   }

   const shift=await tx.posShift.findUniqueOrThrow({
    where:{id:rec.shiftId}
   });

   if(
    shift.cashierId===u.id||
    rec.submittedById===u.id||
    rec.reviewedById===u.id
   ){
    throw new ForbiddenException(
     'Independent resolution authority required'
    );
   }

   const snapshot=await tx.posShiftClosingSnapshot.findUnique({
    where:{shiftId:rec.shiftId}
   });

   if(
    !snapshot||
    shift.status!=='CLOSED'||
    !snapshot.expectedCash.eq(rec.expectedCash)||
    !snapshot.countedCash.eq(rec.countedCash)||
    !snapshot.variance.eq(rec.variance)
   ){
    throw new ConflictException(
     'Verified original cash reconciliation required'
    );
   }

   const resolvedAt=new Date();

   const changed=await tx.cashReconciliation.updateMany({
    where:{
     id,
     status:'DISPUTED',
     reviewedAt:expected
    },
    data:{
     status:'APPROVED',
     reviewedById:u.id,
     reviewedAt:resolvedAt,
     reviewNote:disposition+': '+evidence
    }
   });

   if(changed.count!==1){
    throw new ConflictException(
     'Reconciliation changed; reload'
    );
   }

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'CASH_VARIANCE_RESOLUTION_AUTHORIZED',
     entityType:'CashReconciliation',
     entityId:id,
     before:{
      status:rec.status,
      reviewedById:rec.reviewedById,
      reviewedAt:rec.reviewedAt.toISOString(),
      reviewNote:rec.reviewNote
     },
     after:{
      status:'APPROVED',
      shiftId:rec.shiftId,
      locationId:rec.locationId,
      expectedCash:rec.expectedCash.toString(),
      countedCash:rec.countedCash.toString(),
      variance:rec.variance.toString(),
      disposition,
      evidence,
      resolvedAt:resolvedAt.toISOString(),
      cashMovementCreated:false,
      accountingPostingCreated:false
     }
    }
   });

   return {
    reconciliation:
     await tx.cashReconciliation.findUniqueOrThrow({
      where:{id}
     }),
    disposition,
    cashMovementCreated:false,
    accountingPostingCreated:false
   };

  },{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable
  });
 }

 @Get(':id')
 @Roles(
  'SUPER_ADMIN',
  'BRANCH_MANAGER',
  'CASHIER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER'
 )
 async detail(@Param('id') id:string,@CurrentUser() u:Principal){return this.getAccessible(id,u);}
 @Patch(':id/review')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER','FINANCE_MANAGER')
 async review(@Param('id') id:string,@Body() d:ReviewCashDto,@CurrentUser() u:Principal){
  if(
   !this.isManager(u)&&
   !u.roles.includes('FINANCE_MANAGER')
  ){
   throw new ForbiddenException('Manager required');
  }

  const rec=await this.getAccessible(id,u);
  if(rec.status!=='SUBMITTED')throw new ConflictException('Already reviewed');
  if(d.status!=='APPROVED'&&d.status!=='DISPUTED')throw new BadRequestException('Review must APPROVE or DISPUTE');
  if(!d.note.trim())throw new BadRequestException('Review note required');
  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtext(${'pos-shift-id:'+rec.shiftId}))
   `;
   const current=await tx.cashReconciliation.findUniqueOrThrow({where:{id}});
   const reviewedShift=await tx.posShift.findUniqueOrThrow({where:{id:current.shiftId}});
   const own=reviewedShift.cashierId===u.id||current.submittedById===u.id;
   let matched=false;
   if(own&&d.status==='APPROVED'&&current.submittedById===u.id){
    const snapshot=await tx.posShiftClosingSnapshot.findUnique({where:{shiftId:current.shiftId}});
    matched=!!snapshot&&current.locationId===snapshot.locationId&&
     current.variance.eq(0)&&current.expectedCash.eq(snapshot.expectedCash)&&
     current.countedCash.eq(snapshot.countedCash)&&
     await this.routineCashMatch(tx,reviewedShift,snapshot,u);
   }
   if(own&&!matched)throw new ForbiddenException(
    'Independent owner or finance review required for discrepancies or unverified counts'
   );

   const result=await tx.cashReconciliation.updateMany({
    where:{
     id,
     status:'SUBMITTED'
    },
    data:{
     status:d.status,
     reviewedById:u.id,
     reviewedAt:new Date(),
     reviewNote:matched?MATCHED_CASH_NOTE:d.note.trim()
    }
   });

   if(result.count!==1){
    throw new ConflictException(
     'Reconciliation changed; reload'
    );
   }

   const reviewed=await tx.cashReconciliation.findUniqueOrThrow({
    where:{id}
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'CASH_RECONCILIATION_REVIEWED',
     entityType:'CashReconciliation',
     entityId:id,
     before:{
      status:rec.status
     },
     after:{
      status:reviewed.status,
      shiftId:reviewed.shiftId,
      locationId:reviewed.locationId,
      submittedById:reviewed.submittedById,
      reviewedById:u.id,
      variance:reviewed.variance.toString(),
      reviewNote:reviewed.reviewNote,
      ...(matched?{authorization:'SYSTEM_MATCHED_SINGLE_BRANCH_OPERATOR',independentPhysicalReceipt:false}:{})
     }
    }
   });

   return reviewed;

  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
 }
}
