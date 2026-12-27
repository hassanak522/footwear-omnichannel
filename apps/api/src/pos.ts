import {assertOfflineIssuance} from './offline-release';
import {runtimeSetting} from './runtime-configuration';
import {
 inventoryPosition,
 enrichRetailBalances
} from './retail-availability';
// R12_FINAL_POS_AVAILABILITY

import {
 validateManualDiscountFinancials
} from './pos-discount-financial';

import {
 calculateManualDiscount,
 requireManualDiscountAuthority,
 assertManualDiscountCheckoutReady
} from './pos-discount-policy';

import {
 verifyManualDiscountApproval,
 consumeManualDiscountApproval
} from './pos-discount-authorization';

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, Query, ForbiddenException, NotFoundException, Get, Injectable, Param, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { PosTenderType, Prisma } from '@prisma/client';
import { Db } from './db';
import { refundCorrectionEntitlement, authoritativeRefundPosition } from './refund-entitlement';
import { assertLocation, CurrentUser, JwtAuthGuard, Principal, Roles, RolesGuard } from './auth';

export async function withPosTransactionRetry<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const maxAttempts = 6;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const retryable =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034';

      if (!retryable) {
        throw error;
      }

      if (attempt === maxAttempts) {
        throw new ConflictException(
          'POS transaction is busy. Check sale status using the original localSaleId before retrying.',
        );
      }

      const delayMs =
        Math.min(1600, 100 * Math.pow(2, attempt - 1)) +
        Math.floor(Math.random() * 100);

      await new Promise<void>((resolve) =>
        setTimeout(resolve, delayMs),
      );
    }
  }

  throw new ConflictException('POS transaction could not complete.');
}

// R10_3D25_OFFLINE_AUTHORIZATION_CONTRACT

class OfflineAllocationRequestDto {
 @IsUUID()
 variantId!:string;

 @IsInt()
 @Min(1)
 quantity!:number;
}

class IssueOfflineAuthorizationDto {
 @IsUUID()
 authorizationId!:string;

 @IsString()
 @Matches(/^[a-f0-9]{64}$/)
 authorizationToken!:string;

 @IsUUID()
 deviceId!:string;

 @IsUUID()
 shiftId!:string;

 @IsArray()
 @ArrayMinSize(1)
 @ValidateNested({each:true})
 @Type(()=>OfflineAllocationRequestDto)
 allocations!:OfflineAllocationRequestDto[];
}


class ReconcileOfflineAuthorizationDto {
 @IsUUID()
 authorizationId!:string;

 @IsString()
 @Matches(/^[a-f0-9]{64}$/)
 authorizationToken!:string;

 @IsInt()
 @Min(0)
 finalSequence!:number;

 @IsNumber({maxDecimalPlaces:2})
 @Min(0)
 finalCashTotal!:number;

 @IsString()
 @MinLength(3)
 @MaxLength(1000)
 note!:string;
}


// R10_3D25_OFFLINE_LIFECYCLE

class RecoverOfflineAuthorizationDto {
 @IsUUID()
 authorizationId!:string;

 @IsString()
 @Matches(/^[a-f0-9]{64}$/)
 authorizationToken!:string;
}

class SuspendOfflineAuthorizationDto {
 @IsUUID()
 authorizationId!:string;

 @IsString()
 @MinLength(3)
 @MaxLength(1000)
 reason!:string;
}


// R10_3D25_DURABLE_EXCEPTIONS

class ResumeOfflineAuthorizationDto {
 @IsUUID()
 authorizationId!:string;

 @IsString()
 @MinLength(3)
 @MaxLength(1000)
 reason!:string;
}

class RegisterDeviceDto {
 @IsString() @Matches(/^[A-Z0-9_-]{3,50}$/) code!: string;
 @IsUUID() locationId!: string;
}
class OpenShiftDto {
 @IsUUID() deviceId!: string;
 @IsNumber({maxDecimalPlaces:2}) @Min(0) openingCash!: number;
}
class CloseShiftDto {
 @IsNumber({maxDecimalPlaces:2}) @Min(0) closingCash!: number;
}
class CountedCloseDto extends CloseShiftDto {
 @IsUUID() deviceId!:string;
 @IsUUID() locationId!:string;
 @IsInt() expectedCents!:number;
 @IsInt() acceptedSales!:number;
 @IsString() @MaxLength(1000) note!:string;
 @IsArray() @IsInt({each:true}) @Min(0,{each:true}) quantities!:number[];
}
class SaleLineDto {
 @IsUUID() variantId!: string;
 @IsInt() @Min(1) quantity!: number;
 @IsNumber({maxDecimalPlaces:2}) @Min(0) unitPrice!: number;
}
class SaleTenderDto {
  // R10_3D23B_TENDER_SECURITY
 @IsIn(['CASH','CARD','OTHER'])
 type!: PosTenderType;
 @IsNumber({maxDecimalPlaces:2}) @Min(0) amount!: number;
 @IsOptional() @IsString() @MaxLength(100) reference?: string;
}
class ReturnLineDto {
 @IsUUID() variantId!: string;
 @IsInt() @Min(1) quantity!: number;
 @IsOptional() @IsBoolean() quarantined?: boolean;
}
class ReturnDto {
 @IsUUID() saleId!: string;
 @IsString() @MinLength(8) @MaxLength(100) idempotencyKey!: string;
 @IsString() @MinLength(3) @MaxLength(500) reason!: string;
 @IsArray() @ArrayMinSize(1) @ValidateNested({each:true}) @Type(()=>ReturnLineDto) lines!: ReturnLineDto[];
}
class RecordPosRefundSettlementDto {
 @IsUUID() returnId!:string;
 @IsString() @MinLength(8) @MaxLength(100)
 idempotencyKey!:string;
  @IsIn(['CASH','CARD','OTHER'])
 method!:PosTenderType;
 @IsNumber({maxDecimalPlaces:2}) @Min(0.01)
 amount!:number;
 @IsOptional() @IsUUID() payoutShiftId?:string;
 @IsOptional() @IsString() @MaxLength(200)
 reference?:string;
}
// R10_3D24C_REFUND_REGISTRATION_CONTRACT
class RegisterPosRefundDto extends RecordPosRefundSettlementDto {
 @IsUUID()
 deviceId!:string;

 @IsUUID()
 locationId!:string;

 @IsUUID()
 shiftId!:string;
}

class ResolvePosRefundDto {
 @IsString()
 @MinLength(10)
 @MaxLength(500)
 reason!:string;

 @IsString()
 @MinLength(5)
 @MaxLength(200)
 evidenceReference!:string;
}

// R10_3D23B_EXCHANGE_CONTRACT
class ExchangeReplacementLineDto {
 @IsUUID()
 variantId!:string;

 @IsInt()
 @Min(1)
 quantity!:number;
}

class ExchangeQuoteRollback extends Error {
 constructor(public readonly quote:{
  returnValue:string;
  replacementValue:string;
  exchangeCredit:string;
  additionalPayment:string;
  residualRefund:string;
  replacementLines:{
   variantId:string;
   quantity:number;
   unitPrice:string;
  }[];
 }){
  super('Exchange quotation rollback');
  this.name='ExchangeQuoteRollback';
 }
}

class ResolvePosExchangeDto {

 @IsIn(['NOT_COLLECTED','REVERSED','NO_PAYMENT_REQUIRED'])
 paymentState!:string;

 @IsString()
 @MinLength(10)
 @MaxLength(500)
 reason!:string;

 @IsOptional()
 @IsString()
 @MaxLength(200)
 evidenceReference?:string;
}

class CreatePosExchangeDto {
 @IsUUID()
 originalSaleId!:string;

 @IsUUID()
 locationId!:string;

 @IsUUID()
 deviceId!:string;

 @IsUUID()
 shiftId!:string;

 @IsUUID()
 idempotencyKey!:string;

 @IsString()
 @MinLength(3)
 @MaxLength(500)
 reason!:string;

 @IsArray()
 @ArrayMinSize(1)
 @ValidateNested({each:true})
 @Type(()=>ReturnLineDto)
 returnLines!:ReturnLineDto[];

 @IsArray()
 @ArrayMinSize(1)
 @ValidateNested({each:true})
 @Type(()=>ExchangeReplacementLineDto)
 replacementLines!:ExchangeReplacementLineDto[];

 @IsArray()
 @ValidateNested({each:true})
 @Type(()=>SaleTenderDto)
 additionalTenders!:SaleTenderDto[];

 @IsNumber({maxDecimalPlaces:2})
 @Min(0)
 expectedReturnValue!:number;

 @IsNumber({maxDecimalPlaces:2})
 @Min(0)
 expectedReplacementValue!:number;
}

class PreflightDto {
 @IsUUID() locationId!:string;
 @IsArray() @ArrayMinSize(1) @ValidateNested({each:true}) @Type(()=>SaleLineDto) lines!:SaleLineDto[];
}
class QuoteCartDto extends PreflightDto {
 @IsOptional() @IsString() @MaxLength(50) promotionCode?:string;
}
class OnlineDiscountSaleDto extends QuoteCartDto {
 @IsUUID() deviceId!:string;
 @IsUUID() shiftId!:string;
 @IsUUID() localSaleId!:string;
 @IsOptional() @IsUUID() customerId?:string;
 @IsArray() @ArrayMinSize(1) @ValidateNested({each:true}) @Type(()=>SaleTenderDto) tenders!:SaleTenderDto[];
}
class ResolveClearanceAttemptDto {
 @IsUUID() deviceId!:string;
 @IsUUID() localSaleId!:string;
 @IsString() @MinLength(20) @MaxLength(1000)
 reason!:string;
 @IsString() @MinLength(5) @MaxLength(200)
 paymentEvidenceReference!:string;
 @IsBoolean()
 externalPaymentReconciled!:boolean;
}
class RegisterClearanceAttemptDto {
 @IsUUID() deviceId!:string;
 @IsUUID() localSaleId!:string;
 @IsUUID() shiftId!:string;
 @IsUUID() locationId!:string;
}
class ManualCheckoutDiscountDto {
 @IsIn(['PERCENT','FIXED'])
 kind!:'PERCENT'|'FIXED';

 @IsNumber({maxDecimalPlaces:2})
 @Min(0.01)
 value!:number;

 @IsString()
 @MinLength(3)
 @MaxLength(500)
 reason!:string;
}

class ClearanceSaleDto {
 @IsOptional()
 @ValidateNested()
 @Type(()=>ManualCheckoutDiscountDto)
 manualDiscount?:ManualCheckoutDiscountDto;

 @IsOptional()
 @IsUUID()
 manualDiscountApprovalId?:string;

 @IsUUID() locationId!:string;
 @IsUUID() deviceId!:string;
 @IsUUID() shiftId!:string;
 @IsUUID() localSaleId!:string;
 @IsOptional() @IsUUID() customerId?:string;
 @IsArray() @ArrayMinSize(1)
 @ValidateNested({each:true}) @Type(()=>SaleLineDto)
 lines!:SaleLineDto[];
 @IsArray() @ArrayMinSize(1)
 @ValidateNested({each:true}) @Type(()=>SaleTenderDto)
 tenders!:SaleTenderDto[];
}
class SyncSaleDto {

 // R10_3D25_OFFLINE_SYNC_CONTRACT

 @IsOptional()
 @IsUUID()
 offlineAuthorizationId?:string;

 @IsOptional()
 @IsString()
 offlineAuthorizationToken?:string;

 @IsOptional()
 @IsInt()
 @Min(1)
 offlineSequence?:number;

 @IsOptional() @IsUUID() customerId?: string;
 @IsUUID() deviceId!: string;
 @IsUUID() localSaleId!: string;
 @IsUUID() shiftId!: string;
 @IsDateString() soldAt!: string;
 @IsArray() @ArrayMinSize(1) @ValidateNested({each:true}) @Type(()=>SaleLineDto) lines!: SaleLineDto[];
 @IsArray() @ArrayMinSize(1) @ValidateNested({each:true}) @Type(()=>SaleTenderDto) tenders!: SaleTenderDto[];
}
const money=(v:number)=>new Prisma.Decimal(v.toFixed(2));
// Deterministic proportional discount allocation in integer cents.
// A line's allocated net amount is divided across units cumulatively, ensuring
// partial returns sum to the exact original net line value without over-refunds.
function discountedLineNets(lines:{variantId:string;quantity:number;unitPrice:Prisma.Decimal}[],discountCents:number){
 const ordered=[...lines].sort((a,b)=>a.variantId.localeCompare(b.variantId));
 const gross=ordered.map(l=>Math.round(l.unitPrice.toNumber()*100)*l.quantity);
 const subtotal=gross.reduce((n,v)=>n+v,0);
 if(subtotal<=0||discountCents<0||discountCents>subtotal)throw new ConflictException('Invalid sale discount allocation');
 const floors=gross.map(g=>Math.floor(g*discountCents/subtotal));
 let remainder=discountCents-floors.reduce((n,v)=>n+v,0);
 const ranks=gross.map((g,i)=>({i,frac:(g*discountCents)%subtotal}))
   .sort((a,b)=>b.frac-a.frac||a.i-b.i);
 for(let j=0;j<remainder;j++)floors[ranks[j].i]++;
 return new Map(ordered.map((l,i)=>[l.variantId,gross[i]-floors[i]]));
}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
// Opt-in policy: set LOYALTY_POINTS_PER_100_PKR to a positive integer only after HQ approval.
const pointsPer100=()=>{const raw=process.env.LOYALTY_POINTS_PER_100_PKR??'0';return /^\d+$/.test(raw)?Math.min(100,Number(raw)):0;};


@Injectable()
export class PosService {
 constructor(private db:Db){}

 // R10_3D25_OFFLINE_AUTHORIZATION_SERVICE

 async issueOfflineAuthorization(
  dto:IssueOfflineAuthorizationDto,
  u:Principal
 ){
  // Activation remains disabled until synchronization
  // and reconciliation are fully integrated.

  // R10_3D25_CONTROLLED_ACTIVATION

  if(runtimeSetting('POS_OFFLINE_AUTHORIZATION_ENABLED')!=='true'){
   throw new ConflictException(
    'Offline authorization is disabled by deployment policy'
   );
  }

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Manager authorization required'
   );
  }

  return this.createOfflineAuthorization(dto,u);
 }


 // R10_3D25_OFFLINE_RECONCILIATION

 async reconcileOfflineAuthorization(
  dto:ReconcileOfflineAuthorizationDto,
  u:Principal
 ){
  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager required');
  }

  if(
   !Number.isSafeInteger(dto.finalSequence)||
   dto.finalSequence<0||
   dto.finalSequence>2147483647||
   !dto.note.trim()
  ){
   throw new BadRequestException(
    'Invalid final reconciliation declaration'
   );
  }

  const initial=
   await this.db.posOfflineAuthorization.findUniqueOrThrow({
    where:{id:dto.authorizationId}
   });

  this.branchAccess(u,initial.locationId);

  return withPosTransactionRetry(()=>
   this.db.$transaction(async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${initial.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-offline-device:${initial.deviceId}`})
     )
    `;

    const authorization=
     await tx.posOfflineAuthorization.findUniqueOrThrow({
      where:{id:dto.authorizationId},
      include:{allocations:true}
     });

    this.branchAccess(u,authorization.locationId);

    const suppliedHash=createHash('sha256')
     .update(dto.authorizationToken)
     .digest('hex');

    if(suppliedHash!==authorization.authorizationHash){
     throw new ForbiddenException(
      'Invalid offline reconciliation credential'
     );
    }

    if(authorization.cashierId===u.id){
     throw new ForbiddenException(
      'Independent manager reconciliation required'
     );
    }

    // R10_3D25_EXCEPTION_RECONCILIATION_GUARD

    const openOfflineExceptions=
     await tx.posOfflineException.count({
      where:{
       authorizationId:dto.authorizationId,
       status:'OPEN'
      }
     });

    if(openOfflineExceptions>0){
     throw new ConflictException(
      'Unresolved offline transaction exceptions prevent reconciliation'
     );
    }

    const records=
     await tx.posOfflineTransaction.aggregate({
      where:{authorizationId:authorization.id},
      _count:{_all:true},
      _min:{sequence:true},
      _max:{sequence:true},
      _sum:{cashTotal:true}
     });

    const unresolved=
     await tx.posOfflineTransaction.count({
      where:{
       authorizationId:authorization.id,
       status:{not:'ACCEPTED'}
      }
     });

    if(unresolved!==0){
     throw new ConflictException(
      'Unresolved offline transactions prevent reconciliation'
     );
    }

    const actualCount=records._count._all;
    const actualLast=records._max.sequence??0;
    const actualFirst=records._min.sequence??0;

    const actualCash=
     records._sum.cashTotal??new Prisma.Decimal(0);

    if(
     actualCount!==dto.finalSequence||
     actualLast!==dto.finalSequence||
     (actualCount>0&&actualFirst!==1)
    ){
     throw new ConflictException(
      'Offline transaction sequence is incomplete'
     );
    }

    if(!actualCash.equals(money(dto.finalCashTotal))){
     throw new ConflictException(
      'Offline cash declaration does not match accepted transactions'
     );
    }

    if(authorization.status==='RECONCILED'){
     return {
      authorizationId:authorization.id,
      status:authorization.status,
      finalSequence:actualLast,
      cashTotal:actualCash.toFixed(2),
      duplicate:true
     };
    }

    if(
     authorization.status!=='ISSUED'&&
     authorization.status!=='RECONCILING'
    ){
     throw new ConflictException(
      'Authorization requires exception review'
     );
    }

    const shift=
     await tx.posShift.findUniqueOrThrow({
      where:{id:authorization.shiftId}
     });

    if(
     shift.status!=='OPEN'||
     shift.deviceId!==authorization.deviceId||
     shift.locationId!==authorization.locationId||
     shift.cashierId!==authorization.cashierId
    ){
     throw new ConflictException(
      'Offline authorization shift binding changed'
     );
    }

    await tx.posOfflineAuthorization.update({
     where:{id:authorization.id},
     data:{status:'RECONCILING'}
    });

    const released:{
     variantId:string;
     quantity:number;
    }[]=[];

    for(const allocation of [...authorization.allocations]
     .sort((a,b)=>a.variantId.localeCompare(b.variantId))){

     const quantity=
      allocation.allocatedQty-
      allocation.consumedQty-
      allocation.releasedQty;

     if(quantity<0){
      throw new ConflictException(
       'Invalid offline allocation accounting'
      );
     }

     if(quantity===0)continue;

     await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
       hashtext(${authorization.locationId+':'+allocation.variantId})
      )
     `;

     const balance=
      await tx.stockBalance.findUnique({
       where:{
        locationId_variantId:{
         locationId:authorization.locationId,
         variantId:allocation.variantId
        }
       }
      });

     if(!balance||balance.reservedOffline<quantity){
      throw new ConflictException(
       'Offline reservation balance requires investigation'
      );
     }

     await tx.posOfflineAllocation.update({
      where:{id:allocation.id},
      data:{releasedQty:{increment:quantity}}
     });

     await tx.stockBalance.update({
      where:{id:balance.id},
      data:{
       reservedOffline:{decrement:quantity},
       version:{increment:1}
      }
     });

     released.push({
      variantId:allocation.variantId,
      quantity
     });
    }

    const reconciled=
     await tx.posOfflineAuthorization.update({
      where:{id:authorization.id},
      data:{
       status:'RECONCILED',
       reconciledAt:new Date(),
       reconciledById:u.id,
       reconciliationNote:dto.note.trim()
      }
     });

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_OFFLINE_AUTHORIZATION_RECONCILED',
      entityType:'PosOfflineAuthorization',
      entityId:authorization.id,
      after:{
       deviceId:authorization.deviceId,
       locationId:authorization.locationId,
       shiftId:authorization.shiftId,
       finalSequence:actualLast,
       acceptedCash:actualCash.toFixed(2),
       released,
       note:dto.note.trim()
      }
     }
    });

    return {
     authorizationId:reconciled.id,
     status:reconciled.status,
     finalSequence:actualLast,
     cashTotal:actualCash.toFixed(2),
     released,
     duplicate:false
    };

   },{
    isolationLevel:
     Prisma.TransactionIsolationLevel.Serializable,
    timeout:30000
   })
  );
 }


 async listOfflineAuthorizations(
  locationId:string|undefined,
  page:string|undefined,
  u:Principal
 ){
  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Manager authorization required'
   );
  }

  if(locationId){
   this.branchAccess(u,locationId);
  }

  const pageNumber=Number(page||1);

  if(
   !Number.isSafeInteger(pageNumber)||
   pageNumber<1||
   pageNumber>100000
  ){
   throw new BadRequestException('Invalid page');
  }

  const records=await this.db.posOfflineAuthorization.findMany({
   skip:(pageNumber-1)*100,
   take:100,
   where:{
    ...(locationId?{locationId}:{}),
    ...(!u.roles.includes('SUPER_ADMIN')
     ?{AND:[{locationId:{in:u.locations}}]}
     :{})
   },
   orderBy:{issuedAt:'desc'},
   select:{
    id:true,
    deviceId:true,
    locationId:true,
    shiftId:true,
    cashierId:true,
    issuedById:true,
    status:true,
    issuedAt:true,
    expiresAt:true,
    reconciledAt:true,
    reconciledById:true,
    reconciliationNote:true,
    allocations:{
     select:{
      variantId:true,
      allocatedQty:true,
      consumedQty:true,
      releasedQty:true,
      authorizedPrice:true
     }
    },
    transactions:{
     select:{
      id:true,
      localSaleId:true,
      saleId:true,
      sequence:true,
      soldAt:true,
      receivedAt:true,
      acceptedAt:true,
      cashTotal:true,
      status:true,
      exceptionReason:true
     },
     orderBy:{sequence:'asc'}
    }
   }
  });

  const permitted=records.filter(record=>{
   try{
    this.branchAccess(u,record.locationId);
    return true;
   }catch{
    return false;
   }
  });

  return permitted.map(record=>({
   ...record,
   expired:record.expiresAt.getTime()<=Date.now(),
   remainingQty:record.allocations.reduce(
    (total,line)=>total+
     line.allocatedQty-
     line.consumedQty-
     line.releasedQty,
    0
   ),
   acceptedTransactions:record.transactions.filter(
    x=>x.status==='ACCEPTED'
   ).length,
   unresolvedTransactions:record.transactions.filter(
    x=>x.status!=='ACCEPTED'
   ).length
  }));
 }

 async recoverOfflineAuthorization(
  dto:RecoverOfflineAuthorizationDto,
  u:Principal
 ){
  const record=await this.db.posOfflineAuthorization.findUnique({
   where:{id:dto.authorizationId},
   include:{
    allocations:true,
    transactions:{
     orderBy:{sequence:'asc'},
     select:{
      localSaleId:true,
      saleId:true,
      sequence:true,
      status:true,
      cashTotal:true,
      acceptedAt:true,
      exceptionReason:true
     }
    }
   }
  });

  if(!record){
   throw new NotFoundException(
    'Offline authorization not found'
   );
  }

  this.branchAccess(u,record.locationId);

  if(
   record.cashierId!==u.id&&
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Authorization recovery access denied'
   );
  }

  const suppliedHash=createHash('sha256')
   .update(dto.authorizationToken)
   .digest('hex');

  if(record.authorizationHash!==suppliedHash){
   throw new ForbiddenException(
    'Invalid offline authorization credential'
   );
  }

  return {
   authorizationId:record.id,
   deviceId:record.deviceId,
   locationId:record.locationId,
   shiftId:record.shiftId,
   cashierId:record.cashierId,
   issuedAt:record.issuedAt,
   expiresAt:record.expiresAt,
   status:record.status,
   expired:record.expiresAt.getTime()<=Date.now(),
   allowedTender:'CASH',
   allocations:record.allocations.map(x=>({
    variantId:x.variantId,
    allocatedQty:x.allocatedQty,
    consumedQty:x.consumedQty,
    releasedQty:x.releasedQty,
    authorizedPrice:x.authorizedPrice.toFixed(2)
   })),
   transactions:record.transactions
  };
 }

 async suspendOfflineAuthorization(
  dto:SuspendOfflineAuthorizationDto,
  u:Principal
 ){
  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Manager authorization required'
   );
  }

  const reason=dto.reason.trim();

  if(reason.length<3){
   throw new BadRequestException(
    'Suspension reason required'
   );
  }

  const initial=await this.db.posOfflineAuthorization.findUnique({
   where:{id:dto.authorizationId}
  });

  if(!initial){
   throw new NotFoundException(
    'Offline authorization not found'
   );
  }

  this.branchAccess(u,initial.locationId);

  return withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${'pos-shift-id:'+initial.shiftId})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${'pos-offline-device:'+initial.deviceId})
     )
    `;

    const record=await tx.posOfflineAuthorization.findUnique({
     where:{id:dto.authorizationId}
    });

    if(!record){
     throw new NotFoundException(
      'Offline authorization not found'
     );
    }

    this.branchAccess(u,record.locationId);

    if(record.cashierId===u.id){
     throw new ForbiddenException(
      'Independent manager required'
     );
    }

    if(record.status==='SUSPENDED'){
     return {
      authorizationId:record.id,
      status:record.status,
      stockReleased:false,
      duplicate:true
     };
    }

    if(record.status!=='ISSUED'){
     throw new ConflictException(
      'Only issued authorizations can be suspended'
     );
    }

    await tx.posOfflineAuthorization.update({
     where:{id:record.id},
     data:{
      status:'SUSPENDED',
      reconciliationNote:reason
     }
    });

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_OFFLINE_AUTHORIZATION_SUSPENDED',
      entityType:'PosOfflineAuthorization',
      entityId:record.id,
      after:{
       deviceId:record.deviceId,
       locationId:record.locationId,
       shiftId:record.shiftId,
       reason,
       stockReleased:false
      }
     }
    });

    return {
     authorizationId:record.id,
     status:'SUSPENDED',
     stockReleased:false,
     duplicate:false
    };

   },
   {
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:30000
   }
  ));
 }


 private async recordOfflineException(
  dto:SyncSaleDto,
  u:Principal,
  error:unknown
 ){
  if(
   !dto.offlineAuthorizationId||
   !dto.offlineAuthorizationToken||
   !dto.offlineSequence||
   !Number.isSafeInteger(dto.offlineSequence)||
   dto.offlineSequence<1||
   dto.offlineSequence>2147483647
  ){
   return;
  }

  const authorization=
   await this.db.posOfflineAuthorization.findUnique({
    where:{id:dto.offlineAuthorizationId}
   });

  if(!authorization){
   return;
  }

  this.branchAccess(u,authorization.locationId);

  if(
   authorization.cashierId!==u.id&&
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   return;
  }

  const suppliedHash=createHash('sha256')
   .update(dto.offlineAuthorizationToken)
   .digest('hex');

  if(
   suppliedHash!==authorization.authorizationHash||
   authorization.deviceId!==dto.deviceId||
   authorization.shiftId!==dto.shiftId
  ){
   return;
  }

  const {
   offlineAuthorizationToken,
   ...safePayload
  }=dto;

  const payloadHash=hash(safePayload);

  const payload=JSON.parse(
   JSON.stringify(safePayload)
  ) as Prisma.InputJsonValue;

  // Do not persist arbitrary database error messages.
  const reason=
   error instanceof BadRequestException
    ?'OFFLINE_VALIDATION_REJECTED'
    :error instanceof ForbiddenException
     ?'OFFLINE_ACCESS_REJECTED'
     :error instanceof ConflictException
      ?'OFFLINE_TRANSACTION_CONFLICT'
      :'OFFLINE_PROCESSING_FAILED';

  await withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${'pos-shift-id:'+authorization.shiftId})
     )
    `;

    const current=
     await tx.posOfflineAuthorization.findUnique({
      where:{id:authorization.id}
     });

    if(!current||current.status==='RECONCILED'){
     return;
    }

    const accepted=
     await tx.posOfflineTransaction.findFirst({
      where:{
       authorizationId:authorization.id,
       localSaleId:dto.localSaleId,
       payloadHash,
       status:'ACCEPTED'
      }
     });

    if(accepted){
     return;
    }

    const previous=
     await tx.posOfflineException.findUnique({
      where:{
       authorizationId_localSaleId_payloadHash:{
        authorizationId:authorization.id,
        localSaleId:dto.localSaleId,
        payloadHash
       }
      }
     });

    if(previous?.status==='RESOLVED'){
     return;
    }

    await tx.posOfflineException.upsert({
     where:{
      authorizationId_localSaleId_payloadHash:{
       authorizationId:authorization.id,
       localSaleId:dto.localSaleId,
       payloadHash
      }
     },
     create:{
      authorizationId:authorization.id,
      locationId:authorization.locationId,
      deviceId:authorization.deviceId,
      localSaleId:dto.localSaleId,
      sequence:dto.offlineSequence!,
      payloadHash,
      payload,
      reason
     },
     update:{
      reason,
      attempts:{increment:1},
      lastReceivedAt:new Date()
     }
    });

   },
   {
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:30000
   }
  ));
 }

 private async resolveAcceptedOfflineException(
  dto:SyncSaleDto,
  u:Principal
 ){
  if(!dto.offlineAuthorizationId){
   return;
  }

  const {
   offlineAuthorizationToken,
   ...safePayload
  }=dto;

  const payloadHash=hash(safePayload);

  const accepted=
   await this.db.posOfflineTransaction.findFirst({
    where:{
     authorizationId:dto.offlineAuthorizationId,
     deviceId:dto.deviceId,
     localSaleId:dto.localSaleId,
     payloadHash,
     status:'ACCEPTED'
    },
    include:{authorization:true}
   });

  if(!accepted?.saleId){
   return;
  }

  this.branchAccess(
   u,
   accepted.authorization.locationId
  );

  await this.db.posOfflineException.updateMany({
   where:{
    authorizationId:dto.offlineAuthorizationId,
    localSaleId:dto.localSaleId,
    payloadHash,
    status:'OPEN'
   },
   data:{
    status:'RESOLVED',
    resolvedAt:new Date(),
    resolvedById:u.id,
    acceptedSaleId:accepted.saleId,
    resolutionNote:'Authoritative sale synchronization accepted'
   }
  });
 }

 async listOfflineExceptions(
  locationId:string|undefined,
  page:string|undefined,
  u:Principal
 ){
  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Manager authorization required'
   );
  }

  if(locationId){
   this.branchAccess(u,locationId);
  }

  const pageNumber=Number(page||1);

  if(
   !Number.isSafeInteger(pageNumber)||
   pageNumber<1||
   pageNumber>100000
  ){
   throw new BadRequestException('Invalid page');
  }

  const where:Prisma.PosOfflineExceptionWhereInput={
   ...(locationId?{locationId}:{}),
   ...(!u.roles.includes('SUPER_ADMIN')
    ?{
      AND:[
       {locationId:{in:u.locations}}
      ]
     }
    :{})
  };

  const [total,items]=await Promise.all([
   this.db.posOfflineException.count({where}),
   this.db.posOfflineException.findMany({
    where,
    orderBy:[
     {lastReceivedAt:'desc'},
     {id:'desc'}
    ],
    skip:(pageNumber-1)*100,
    take:100,
    select:{
     id:true,
     authorizationId:true,
     locationId:true,
     deviceId:true,
     localSaleId:true,
     sequence:true,
     reason:true,
     status:true,
     attempts:true,
     firstReceivedAt:true,
     lastReceivedAt:true,
     resolvedAt:true,
     resolvedById:true,
     resolutionNote:true,
     acceptedSaleId:true
    }
   })
  ]);

  return {
   page:pageNumber,
   pageSize:100,
   total,
   items
  };
 }


 async resumeOfflineAuthorization(
  dto:ResumeOfflineAuthorizationDto,
  u:Principal
 ){
  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Manager authorization required'
   );
  }

  const reason=dto.reason.trim();

  if(reason.length<3){
   throw new BadRequestException(
    'Recovery reason required'
   );
  }

  const initial=
   await this.db.posOfflineAuthorization.findUnique({
    where:{id:dto.authorizationId}
   });

  if(!initial){
   throw new NotFoundException(
    'Offline authorization not found'
   );
  }

  this.branchAccess(u,initial.locationId);

  return withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${'pos-shift-id:'+initial.shiftId})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${'pos-offline-device:'+initial.deviceId})
     )
    `;

    const record=
     await tx.posOfflineAuthorization.findUnique({
      where:{id:initial.id}
     });

    if(!record){
     throw new NotFoundException(
      'Offline authorization not found'
     );
    }

    this.branchAccess(u,record.locationId);

    if(record.cashierId===u.id){
     throw new ForbiddenException(
      'Independent manager required'
     );
    }

    if(record.status==='RECONCILING'){
     return {
      authorizationId:record.id,
      status:record.status,
      newOfflineSalesAllowed:false,
      duplicate:true
     };
    }

    if(record.status!=='SUSPENDED'){
     throw new ConflictException(
      'Authorization is not suspended'
     );
    }

    await tx.posOfflineAuthorization.update({
     where:{id:record.id},
     data:{
      status:'RECONCILING',
      reconciliationNote:reason
     }
    });

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_OFFLINE_AUTHORIZATION_RECOVERY_STARTED',
      entityType:'PosOfflineAuthorization',
      entityId:record.id,
      after:{
       locationId:record.locationId,
       deviceId:record.deviceId,
       reason,
       newOfflineSalesAllowed:false,
       stockReleased:false
      }
     }
    });

    return {
     authorizationId:record.id,
     status:'RECONCILING',
     newOfflineSalesAllowed:false,
     duplicate:false
    };

   },
   {
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:30000
   }
  ));
 }

 private async createOfflineAuthorization(
  dto:IssueOfflineAuthorizationDto,
  u:Principal
 ){
  if(dto.allocations.length>500){
   throw new BadRequestException(
    'Maximum 500 allocated variants per authorization'
   );
  }

  const variantIds=dto.allocations.map(x=>x.variantId);

  if(new Set(variantIds).size!==variantIds.length){
   throw new BadRequestException(
    'Duplicate offline allocation variants'
   );
  }

  for(const line of dto.allocations){
   if(
    !Number.isSafeInteger(line.quantity)||
    line.quantity<1||
    line.quantity>10000
   ){
    throw new BadRequestException(
     'Invalid offline allocation quantity'
    );
   }
  }

  return withPosTransactionRetry(
   ()=>this.db.$transaction(async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${dto.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-offline-device:${dto.deviceId}`})
     )
    `;

    const device=await tx.posDevice.findUnique({
     where:{id:dto.deviceId}
    });

    if(!device||!device.active){
     throw new ForbiddenException(
      'Active POS device required'
     );
    }

    this.branchAccess(u,device.locationId);

    const location=await tx.location.findUnique({
     where:{id:device.locationId}
    });

    if(
     !location||
     !location.active||
     location.type!=='BRANCH'
    ){
     throw new ConflictException(
      'Active retail branch required'
     );
    }

    const shift=await tx.posShift.findUnique({
     where:{id:dto.shiftId}
    });

    if(
     !shift||
     shift.status!=='OPEN'||
     shift.deviceId!==device.id||
     shift.locationId!==device.locationId
    ){
     throw new ConflictException(
      'Matching open POS shift required'
     );
    }

    if(
     shift.cashierId!==u.id&&
     !u.roles.includes('SUPER_ADMIN')&&
     !u.roles.includes('BRANCH_MANAGER')
    ){
     throw new ForbiddenException(
      'Not authorized for this shift'
     );
    }

    if(shift.cashierId===u.id){
     throw new ForbiddenException(
      'Independent manager authorization required'
     );
    }

    const cashier=await tx.user.findUnique({
     where:{id:shift.cashierId}
    });

    if(!cashier||cashier.status!=='ACTIVE'){
     throw new ForbiddenException(
      'Active shift cashier required'
     );
    }

    const previousAuthorization=
     await tx.posOfflineAuthorization.findUnique({
      where:{id:dto.authorizationId},
      include:{allocations:true}
     });

    if(previousAuthorization){

     const requestedHash=createHash('sha256')
      .update(dto.authorizationToken)
      .digest('hex');

     if(
      previousAuthorization.authorizationHash!==requestedHash||
      previousAuthorization.deviceId!==device.id||
      previousAuthorization.locationId!==device.locationId||
      previousAuthorization.shiftId!==shift.id||
      previousAuthorization.cashierId!==shift.cashierId
     ){
      throw new ConflictException(
       'Authorization identity cannot be reused'
      );
     }

     const originalAllocations=
      previousAuthorization.allocations
       .map(x=>({
        variantId:x.variantId,
        quantity:x.allocatedQty
       }))
       .sort((a,b)=>a.variantId.localeCompare(b.variantId));

     const requestedAllocations=
      dto.allocations
       .map(x=>({
        variantId:x.variantId,
        quantity:x.quantity
       }))
       .sort((a,b)=>a.variantId.localeCompare(b.variantId));

     if(
      JSON.stringify(originalAllocations)!==
      JSON.stringify(requestedAllocations)
     ){
      throw new ConflictException(
       'Authorization allocation request has changed'
      );
     }

     return {
      authorizationId:previousAuthorization.id,
      authorizationToken:dto.authorizationToken,
      deviceId:previousAuthorization.deviceId,
      locationId:previousAuthorization.locationId,
      shiftId:previousAuthorization.shiftId,
      cashierId:previousAuthorization.cashierId,
      issuedAt:previousAuthorization.issuedAt,
      expiresAt:previousAuthorization.expiresAt,
      status:previousAuthorization.status,
      allowedTender:'CASH',
      duplicate:true,
      allocations:previousAuthorization.allocations.map(x=>({
       variantId:x.variantId,
       allocatedQty:x.allocatedQty,
       consumedQty:x.consumedQty,
       releasedQty:x.releasedQty,
       authorizedPrice:x.authorizedPrice.toFixed(2)
      }))
     };
    }

const outstanding=
     await tx.posOfflineAuthorization.findFirst({
      where:{
       deviceId:device.id,
       status:{
        in:['ISSUED','RECONCILING','SUSPENDED']
       }
      }
     });

    if(outstanding){
     throw new ConflictException(
      'Device has an unresolved offline authorization'
     );
    }

    const policy=await assertOfflineIssuance(tx,{...device,location},u,shift.cashierId);
    const totalUnits=dto.allocations.reduce((sum,line)=>sum+line.quantity,0);
    if(totalUnits>policy.maxUnits)throw new ConflictException('Requested offline allocation exceeds the authorized terminal quantity limit');
    let authorizedTotal=new Prisma.Decimal(0);

    const authorizationId=dto.authorizationId;

    const authorizationToken=dto.authorizationToken;

    const authorizationHash=createHash('sha256')
     .update(authorizationToken)
     .digest('hex');

    const issuedAt=new Date();

    const expiresAt=new Date(
     issuedAt.getTime()+4*60*60*1000
    );

    const authorization=
     await tx.posOfflineAuthorization.create({
      data:{
       id:authorizationId,
       deviceId:device.id,
       locationId:device.locationId,
       shiftId:shift.id,
       cashierId:shift.cashierId,
       issuedById:u.id,
       issuedAt,
       expiresAt,
       authorizationHash
      }
     });

    const allocations:Array<{
     variantId:string;
     allocatedQty:number;
     authorizedPrice:string;
    }>=[];

    for(const line of [...dto.allocations].sort(
     (a,b)=>a.variantId.localeCompare(b.variantId)
    )){
     await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
       hashtext(${device.locationId+':'+line.variantId})
      )
     `;

     const variant=await tx.productVariant.findUnique({
      where:{id:line.variantId},
      include:{product:true}
     });

     if(
      !variant||
      !variant.active||
      !variant.product.active||
      !['FOOTWEAR','ACCESSORY'].includes(
       variant.product.enterpriseItemClass
      )
     ){
      throw new BadRequestException(
       `Inactive or missing variant ${line.variantId}`
      );
     }

     const balance=await tx.stockBalance.findUnique({
      where:{
       locationId_variantId:{
        locationId:device.locationId,
        variantId:line.variantId
       }
      }
     });

     const offlinePosition=balance
      ?await inventoryPosition(tx,balance)
      :null;

     const available=
      offlinePosition?.integrityValid
       ?offlinePosition.retailAvailable
       :0;

     if(!balance||available<line.quantity){
      throw new ConflictException(
       `Insufficient allocatable stock: ${line.variantId}`
      );
     }

     if(!variant.price.gt(0))throw new ConflictException('Offline retail price must be positive');
     authorizedTotal=authorizedTotal.plus(variant.price.mul(line.quantity));
     if(authorizedTotal.gt(policy.maxPkr))throw new ConflictException('Requested offline allocation exceeds the authorized terminal value limit');

     // Reserve through the existing protected quantity.
     // Reconciliation must release only this authorization's
     // remaining allocation.

     await tx.stockBalance.update({
      where:{id:balance.id},
      data:{
       reservedOffline:{
        increment:line.quantity
       },
       version:{increment:1}
      }
     });

     await tx.posOfflineAllocation.create({
      data:{
       authorizationId,
       variantId:line.variantId,
       allocatedQty:line.quantity,
       authorizedPrice:variant.price,
       authorizedCost:variant.cost
      }
     });

     allocations.push({
      variantId:line.variantId,
      allocatedQty:line.quantity,
      authorizedPrice:variant.price.toFixed(2)
     });
    }

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_OFFLINE_AUTHORIZATION_ISSUED',
      entityType:'PosOfflineAuthorization',
      entityId:authorization.id,
      after:{
       deviceId:device.id,
       locationId:device.locationId,
       shiftId:shift.id,
       cashierId:shift.cashierId,
       expiresAt:expiresAt.toISOString(),
       terminalPolicy:{authorizedById:policy.authorizedById,reviewReference:policy.reviewReference,maxUnits:policy.maxUnits,maxPkr:policy.maxPkr,allocatedPkr:authorizedTotal.toFixed(2)},
       allocations
      }
     }
    });

    return {
     authorizationId,
     authorizationToken,
     deviceId:device.id,
     locationId:device.locationId,
     shiftId:shift.id,
     cashierId:shift.cashierId,
     issuedAt:issuedAt.toISOString(),
     expiresAt:expiresAt.toISOString(),
     allowedTender:'CASH',
     allocations
    };

   },{
    isolationLevel:
     Prisma.TransactionIsolationLevel.Serializable,
    timeout:30000
   })
  );
 }


 // R10_3D24_48D3G4D4I2_REFUND_POSITION_API

 async refundPosition(
  returnId:string,
  u:Principal
 ){
  if(
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    .test(returnId)
  ){
   throw new BadRequestException(
    'Valid return UUID required'
   );
  }

  return this.db.$transaction(async tx=>{
   const ret=await tx.posReturn.findUnique({
    where:{id:returnId.toLowerCase()},
    select:{
     id:true,
     locationId:true
    }
   });

   if(!ret){
    throw new NotFoundException(
     'Return not found'
    );
   }

   this.branchAccess(u,ret.locationId);

   return authoritativeRefundPosition(
    tx,
    ret.id
   );

  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.RepeatableRead,
   timeout:15000
  });
 }


 // R10_3D23B_SERVICE_TENDER_GUARD
 private assertPhysicalTender(type:PosTenderType){
  if(
   type!=='CASH'&&
   type!=='CARD'&&
   type!=='OTHER'
  ){
   throw new BadRequestException(
    'Exchange credit is restricted to authorized merchandise exchanges'
   );
  }
 }
 private branchAccess(u:Principal,id:string){assertLocation(u,id);}
 async registerDevice(dto:RegisterDeviceDto,u:Principal){
  this.branchAccess(u,dto.locationId);
  const location=await this.db.location.findUnique({where:{id:dto.locationId}});
  if(!location||location.type!=='BRANCH'||!location.active)throw new BadRequestException('Active branch required');
  return this.db.posDevice.create({data:{code:dto.code,locationId:dto.locationId}});
 }
 // R10_2_SHIFT_INTEGRITY
 // R10_3D24A_ACTIVE_SHIFT_RECOVERY
 async activeShift(u:Principal){

  const shifts=await this.db.posShift.findMany({
   where:{
    cashierId:u.id,
    status:'OPEN'
   },
   orderBy:{openedAt:'desc'},
   take:2
  });

  if(shifts.length>1){
   throw new ConflictException(
    'Multiple active cashier shifts require HQ reconciliation'
   );
  }

  if(!shifts.length){
   return {
    found:false,
    status:'NO_ACTIVE_SHIFT'
   };
  }

  const shift=shifts[0];

  this.branchAccess(u,shift.locationId);

  const device=await this.db.posDevice.findUnique({
   where:{id:shift.deviceId}
  });

  if(
   !device||
   !device.active||
   device.locationId!==shift.locationId
  ){
   throw new ConflictException(
    'Active shift device requires administrator review'
   );
  }

  return {
   found:true,
   status:'OPEN',
   shiftId:shift.id,
   cashierId:shift.cashierId,
   deviceId:shift.deviceId,
   locationId:shift.locationId,
   openingCash:shift.openingCash.toString(),
   openedAt:shift.openedAt
  };
 }

async openShift(dto:OpenShiftDto,u:Principal){
   // R10_3D24A_SHIFT_OPENING_GUARD
  const openingCents=Math.round(dto.openingCash*100);

  if(
   !Number.isFinite(dto.openingCash)||
   Math.abs(dto.openingCash*100-openingCents)>0.000001
  ){
   throw new BadRequestException(
    'Opening cash must have at most two decimal places'
   );
  }

  if(
   !Number.isSafeInteger(openingCents)||
   openingCents<0||
   openingCents>100000000000
  ){
   throw new BadRequestException('Invalid opening cash amount');
  }

  return withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{
    // Serialize shift opening for this device.
    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift:${dto.deviceId}`})
     )
    `;

     // R10_3D24A_CASHIER_SHIFT_LOCK
    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-cashier-shift:${u.id}`})
     )
    `;

    const cashierShift=await tx.posShift.findFirst({
     where:{
      cashierId:u.id,
      status:'OPEN'
     },
     select:{
      id:true,
      deviceId:true,
      locationId:true
     }
    });

    if(cashierShift){
     throw new ConflictException(
      'Cashier already has an open shift. Recover or close that shift first.'
     );
    }

const device=await tx.posDevice.findUnique({
     where:{id:dto.deviceId}
    });

    if(!device||!device.active){
     throw new ConflictException('Active POS device required');
    }

    const currentAccount=await tx.user.findUnique({where:{id:u.id},include:{roles:{include:{role:true}},locations:true}});
    if(!currentAccount||currentAccount.status!=='ACTIVE')throw new ForbiddenException('Cashier account is no longer active');
    const currentRoles=currentAccount.roles.map(r=>r.role.code);
    if(!currentRoles.some(r=>['SUPER_ADMIN','BRANCH_MANAGER','CASHIER'].includes(r))||
     (!currentRoles.includes('SUPER_ADMIN')&&!currentAccount.locations.some(l=>l.locationId===device.locationId)))
     throw new ForbiddenException('Current staff assignment does not authorize this branch');
    this.branchAccess(u,device.locationId);

    const location=await tx.location.findUnique({
     where:{id:device.locationId}
    });

    if(!location?.active||location.type!=='BRANCH'){
     throw new ConflictException('Active branch required');
    }

    const active=await tx.posShift.findFirst({
     where:{
      deviceId:dto.deviceId,
      status:'OPEN'
     }
    });

    if(active){
     throw new ConflictException(
      'Device already has an open shift'
     );
    }

    const shift=await tx.posShift.create({
     data:{
      deviceId:dto.deviceId,
      locationId:device.locationId,
      cashierId:u.id,
      openingCash:new Prisma.Decimal(
       (openingCents/100).toFixed(2)
      )
     }
    });

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_SHIFT_OPENED',
      entityType:'PosShift',
      entityId:shift.id,
      after:{
       deviceId:shift.deviceId,
       locationId:shift.locationId,
       openingCash:shift.openingCash.toString(),
       cashierId:u.id
      }
     }
    });

    return shift;
   },{
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   }
  ));
 }
async cashierDay(locationId:string,u:Principal){
  this.branchAccess(u,locationId);
  const branch=await this.db.location.findFirst({where:{id:locationId,type:'BRANCH',active:true}});
  if(!branch)throw new ForbiddenException('Active branch required');
  const day=new Date(Date.now()+5*3600000).toISOString().slice(0,10);
  const from=new Date(day+'T00:00:00+05:00');
  const rows=await this.db.posShiftClosingSnapshot.findMany({
   where:{locationId,cashierId:u.id,closedAt:{gte:from,lt:new Date(from.getTime()+86400000)}},
   orderBy:{closedAt:'desc'},
   select:{shiftId:true,deviceId:true,closedAt:true,acceptedSales:true,cashSales:true,
    cardSales:true,otherSales:true,exchangeCredit:true,variance:true}
  });
  const sum=(key:'cashSales'|'cardSales'|'otherSales'|'exchangeCredit')=>
   rows.reduce((a,row)=>a.plus(row[key]),new Prisma.Decimal(0)).toFixed(2);
  return {day,branch:branch.code,shifts:rows.length,latestShiftId:rows[0]?.shiftId,
   accepted:rows.reduce((a,row)=>a+row.acceptedSales,0),
   cash:sum('cashSales'),card:sum('cardSales'),other:sum('otherSales'),credit:sum('exchangeCredit'),
   differences:rows.filter(row=>!row.variance.eq(0)).length};
 }

async closeShift(id:string,dto:CloseShiftDto,u:Principal,count?:CountedCloseDto){
  // R10_3D24A_SHIFT_CLOSING_GUARD
 const closingCents=Math.round(dto.closingCash*100);

 if(
  !Number.isFinite(dto.closingCash)||
  !Number.isSafeInteger(closingCents)||
  closingCents<0||
  closingCents>999999999999||
  Math.abs(dto.closingCash*100-closingCents)>0.000001
 ){
  throw new BadRequestException(
   'Invalid closing cash amount'
  );
 }

 return withPosTransactionRetry(()=>this.db.$transaction(async tx=>{
  await tx.$executeRaw`
   SELECT pg_advisory_xact_lock(hashtext(${`pos-shift-id:${id}`}))
  `;

  const shift = await tx.posShift.findUnique({
    where: { id },
  });

  if (!shift) {
    throw new NotFoundException('POS shift not found');
  }
  this.branchAccess(u,shift.locationId);

  if(
   shift.cashierId!==u.id &&
   !u.roles.includes('SUPER_ADMIN') &&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Not shift owner');
  }

  if(shift.status!=='OPEN'){
   throw new ConflictException('Shift already closed');
  }


  // R10_3D25_OFFLINE_SHIFT_CLOSING_GUARD

  const unresolvedOfflineAuthorizations=
   await tx.posOfflineAuthorization.count({
    where:{
     shiftId:id,
     status:{
      in:['ISSUED','RECONCILING','SUSPENDED']
     }
    }
   });

  if(unresolvedOfflineAuthorizations>0){
   throw new ConflictException(
    'Resolve outstanding offline POS authorizations before closing the shift'
   );
  }

  const sales=await tx.posSale.findMany({
   where:{shiftId:id},
   include:{tenders:true}
  });

  // R10_3D24C_CENTRAL_REFUND_SHIFT_GUARD
   const unresolvedRefundAttempts=await tx.posRefundAttempt.count({
    where:{
     shiftId:id,
     status:{
      notIn:['ACCEPTED','RESOLVED_NO_PAYMENT']
     }
    }
   });

   if(unresolvedRefundAttempts>0){
    throw new ConflictException(
     'Shift closing blocked: unresolved central refund payouts'
    );
   }

// R10_3D23B_CENTRAL_SHIFT_GUARD
  const [{count:unresolvedExchangeAttempts}]=await tx.$queryRaw<{count:number}[]>`
    SELECT count(*)::int AS count FROM "PosExchangeAttempt"
    WHERE "shiftId"=${id}::uuid AND status NOT IN ('ACCEPTED','RESOLVED_NO_EXCHANGE')
      AND NOT r26_exchange_reconciled(id)
   `;

  if(unresolvedExchangeAttempts>0){
   throw new ConflictException(
    'Shift closing blocked: '+
    unresolvedExchangeAttempts+
    ' registered exchange attempt(s) require reconciliation'
   );
  }

// R8_01G_4B8_CENTRAL_SHIFT_BLOCK
  const unresolvedCentralAttempts=
   await tx.posClearanceAttempt.count({
    where:{
     shiftId:id,
     status:{notIn:['ACCEPTED','RESOLVED_NO_SALE']}
    }
   });

  if(unresolvedCentralAttempts>0){
   throw new ConflictException(
    'Shift closing blocked: '+
    unresolvedCentralAttempts+
    ' registered clearance attempt(s) require reconciliation'
   );
  }
  // R8_01G_4B7_SERVER_SHIFT_GUARD
  // Validate server-recorded clearance allocations before shift closure.
  const clearanceAllocations=await tx.posClearanceAllocation.findMany({
   where:{
    saleId:{in:sales.map(s=>s.id)}
   }
  });

  const allocationsBySale=new Map<string,typeof clearanceAllocations>();

  for(const allocation of clearanceAllocations){
   const group=allocationsBySale.get(allocation.saleId)||[];
   group.push(allocation);
   allocationsBySale.set(allocation.saleId,group);
  }

  const manualShiftAllocations=
   await tx.posManualDiscountAllocation.findMany({
    where:{
     saleId:{in:sales.map(s=>s.id)}
    },
    select:{saleId:true}
   });

  const manualSaleIds=new Set(
   manualShiftAllocations.map(a=>a.saleId)
  );

  for(const sale of sales){

   // R11_D2B_SHIFT_DISCOUNT_RECONCILIATION

   if(manualSaleIds.has(sale.id)){

    if(sale.status!=='ACCEPTED'){
     throw new ConflictException(
      'Unresolved manual discount sale blocks shift closing'
     );
    }

    const manualLines=await tx.posSaleLine.findMany({
     where:{saleId:sale.id}
    });

    const financials=
     await validateManualDiscountFinancials(
      tx,
      sale,
      manualLines
     );

    const tenderCents=sale.tenders.reduce(
     (sum,t)=>sum+t.amount.mul(100).toNumber(),
     0
    );

    if(
     !financials||
     !Number.isSafeInteger(tenderCents)||
     tenderCents!==financials.netCents
    ){
     throw new ConflictException(
      'Manual discount or tender mismatch blocks shift closing'
     );
    }

    continue;
   }

   const allocations=allocationsBySale.get(sale.id)||[];

   if(!allocations.length)continue;

   if(sale.status!=='ACCEPTED'){
    throw new ConflictException(
     'Unresolved server-recorded clearance sale blocks shift closing'
    );
   }

   const lines=await tx.posSaleLine.findMany({
    where:{saleId:sale.id}
   });

   const cents=(v:Prisma.Decimal)=>
    v.mul(100)
     .toDecimalPlaces(0,Prisma.Decimal.ROUND_HALF_UP)
     .toNumber();

   const total=cents(sale.total);

   const gross=lines.reduce(
    (sum,l)=>sum+cents(l.unitPrice)*l.quantity,
    0
   );

   const discount=allocations.reduce(
    (sum,a)=>sum+cents(a.discountAmount),
    0
   );

   const tenders=sale.tenders.reduce(
    (sum,t)=>sum+cents(t.amount),
    0
   );

   const lineIds=new Set(lines.map(l=>l.id));

   const uniqueAllocations=
    new Set(allocations.map(a=>a.saleLineId)).size===
    allocations.length;

   const validAllocations=
    uniqueAllocations&&
    allocations.every(a=>{
     const line=lines.find(l=>l.id===a.saleLineId);

     return (
      lineIds.has(a.saleLineId)&&
      !!line&&
      line.variantId===a.variantId&&
      line.quantity===a.quantity&&
      cents(a.grossAmount)===
       cents(line.unitPrice)*line.quantity&&
      cents(a.grossAmount)===
       cents(a.discountAmount)+cents(a.netAmount)
     );
    });

   if(
    !validAllocations||
    discount<=0||
    gross-discount!==total||
    tenders!==total
   ){
    throw new ConflictException(
     'Clearance allocation or tender mismatch. '+
     'Manager reconciliation required before shift closing.'
    );
   }
  }
  // R10_2_UNRESOLVED_SALES_GUARD
  const unresolvedSales=sales.filter(
   sale=>sale.status!=='ACCEPTED'&&
         sale.status!=='STOCK_CONFLICT'
  );

  if(unresolvedSales.length){
   throw new ConflictException(
    'Shift closing blocked: unresolved POS sales require review'
   );
  }

   // R10_3D24A_PENDING_DRAWER_GUARD
   const pendingMovements=await tx.drawerMovement.count({
    where:{
     shiftId:id,
     status:'PENDING'
    }
   });

   if(pendingMovements>0){
    throw new ConflictException(
     'Shift closing blocked: '+
     pendingMovements+
     ' cash drawer movement(s) require manager review'
    );
   }

const movements=await tx.drawerMovement.findMany({
   where:{shiftId:id,status:'APPROVED'}
  });

  const accepted=sales.filter(s=>s.status==='ACCEPTED');

  const cents=(value:Prisma.Decimal)=>
   Math.round(value.toNumber()*100);

  const decimal=(value:number)=>
   new Prisma.Decimal((value/100).toFixed(2));

  const tenderTotal=(type:PosTenderType)=>
   accepted
    .flatMap(s=>s.tenders)
    .filter(t=>t.type===type)
    .reduce((sum,t)=>sum+cents(t.amount),0);

   // R10_3D24A_TENDER_INTEGRITY
   for(const sale of accepted){

    const saleCents=cents(sale.total);

    const tenderCents=sale.tenders.reduce(
     (sum,t)=>sum+cents(t.amount),0
    );

    if(
     !Number.isSafeInteger(saleCents)||
     !Number.isSafeInteger(tenderCents)||
     saleCents<0||
     sale.tenders.some(t=>
      !Number.isSafeInteger(cents(t.amount))||
      cents(t.amount)<0
     )||
     saleCents!==tenderCents
    ){
     throw new ConflictException(
      'Accepted sale has inconsistent tender totals: '+sale.id
     );
    }
   }

const cash=tenderTotal('CASH');
  const card=tenderTotal('CARD');
  const other=tenderTotal('OTHER');

  // R10_3D23B_SHIFT_SNAPSHOT
  const exchangeCredit=tenderTotal('EXCHANGE_CREDIT');

  const drawerAdjustment=movements.reduce(
   (sum,m)=>sum+
    (m.type==='CASH_IN'?1:-1)*cents(m.amount),
   0
  );

  const opening=cents(shift.openingCash);
  const counted=cents(money(dto.closingCash));
  const expected=opening+cash+drawerAdjustment;
  const variance=counted-expected;
   // R10_3D24A_MONETARY_TOTAL_GUARD
   const financialValues=[
    opening,cash,card,other,exchangeCredit,
    drawerAdjustment,counted,expected,variance
   ];

   if(
    financialValues.some(value=>
     !Number.isSafeInteger(value)||
     Math.abs(value)>999999999999
    )
   ){
    throw new ConflictException(
     'Shift financial totals exceed supported precision'
    );
   }

   if(movements.some(m=>
    m.locationId!==shift.locationId||
    !Number.isSafeInteger(cents(m.amount))||
    cents(m.amount)<=0
   )){
    throw new ConflictException(
     'Invalid approved cash drawer movement'
    );
   }

  if(count){
   if(shift.cashierId!==u.id||shift.locationId!==count.locationId||shift.deviceId!==count.deviceId){
    throw new ForbiddenException('Only the assigned cashier on this terminal can submit this count');
   }
   if(expected!==count.expectedCents||accepted.length!==count.acceptedSales){
    throw new ConflictException('Shift totals changed. Refresh and review before closing.');
   }
   if(variance!==0&&count.note.trim().length<3){
    throw new BadRequestException('Explain the difference before submitting');
   }
  }
const closedAt=new Date();

  const result=await tx.posShift.update({
   where:{id},
   data:{
    status:'CLOSED',
    closedAt,
    closingCash:decimal(counted)
   }
  });

  await tx.posShiftClosingSnapshot.create({
   data:{
    shiftId:id,
    locationId:shift.locationId,
    deviceId:shift.deviceId,
    cashierId:shift.cashierId,
    openingCash:decimal(opening),
    cashSales:decimal(cash),
    cardSales:decimal(card),
    otherSales:decimal(other),
    exchangeCredit:decimal(exchangeCredit),
    drawerAdjustment:decimal(drawerAdjustment),
    approvedMovements:movements.length,
    expectedCash:decimal(expected),
    countedCash:decimal(counted),
    variance:decimal(variance),
    acceptedSales:accepted.length,
    conflictedSales:sales.length-accepted.length,
    closedAt
   }
  });

  if(count){
   const units=[5000,1000,500,100,50,20,10,5,2,1];
   if(count.quantities.length!==units.length||count.quantities.some(n=>!Number.isSafeInteger(n)||n<0||n>1000000)||
      units.reduce((a,d,i)=>a+d*count.quantities[i]*100,0)!==counted){
    throw new BadRequestException('Denominations must match counted cash');
   }
   const denominations:Record<string,number>={};
   units.forEach((d,i)=>{denominations[String(d)]=count.quantities[i];});
   const record=await tx.posCashDenominationCount.create({data:{
    shiftId:id,locationId:shift.locationId,denominations,total:decimal(counted),recordedById:u.id
   }});
   await tx.auditLog.create({data:{actorId:u.id,action:'POS_CASH_DENOMINATIONS_RECORDED',
    entityType:'PosCashDenominationCount',entityId:record.id,
    after:{shiftId:id,locationId:shift.locationId,total:decimal(counted).toString(),denominations}
   }});
   await tx.cashReconciliation.create({data:{
    shiftId:id,locationId:shift.locationId,openingCash:decimal(opening),recordedCashSales:decimal(cash),
    expectedCash:decimal(expected),countedCash:decimal(counted),variance:decimal(variance),
    cashierNote:count.note.trim()||'Physical cash counted at shift close',submittedById:u.id
   }});
  }

  await tx.auditLog.create({
   data:{
    actorId:u.id,
    action:'POS_SHIFT_CLOSED_SNAPSHOT',
    entityType:'PosShift',
    entityId:id,
    after:{
     expectedCash:decimal(expected).toString(),
     countedCash:decimal(counted).toString(),
     variance:decimal(variance).toString(),
     acceptedSales:accepted.length,
     approvedMovements:movements.length
    }
   }
  });

  return result;
 },{
  isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
  timeout:15000
 }));
}

 // R8_01G_4B8_CENTRAL_REGISTRATION
 async registerClearanceAttempt(
  dto:RegisterClearanceAttemptDto,
  u:Principal
 ){
  this.branchAccess(u,dto.locationId);

  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext(${`pos-shift-id:${dto.shiftId}`})
    )
   `;

   const shift=await tx.posShift.findUnique({
    where:{id:dto.shiftId}
   });

   if(
    !shift||
    shift.status!=='OPEN'||
    shift.deviceId!==dto.deviceId||
    shift.locationId!==dto.locationId
   ){
    throw new ConflictException(
     'Valid open shift required for clearance registration'
    );
   }

   if(
    shift.cashierId!==u.id&&
    !u.roles.includes('SUPER_ADMIN')&&
    !u.roles.includes('BRANCH_MANAGER')
   ){
    throw new ForbiddenException('Not shift owner');
   }

   const device=await tx.posDevice.findUnique({
    where:{id:dto.deviceId}
   });

   if(
    !device||
    !device.active||
    device.locationId!==dto.locationId
   ){
    throw new BadRequestException('Invalid POS device');
   }

   const existing=await tx.posClearanceAttempt.findUnique({
    where:{
     deviceId_localSaleId:{
      deviceId:dto.deviceId,
      localSaleId:dto.localSaleId
     }
    }
   });

   if(existing){
    if(
     existing.shiftId!==dto.shiftId||
     existing.locationId!==dto.locationId||
     existing.cashierId!==shift.cashierId
    ){
     throw new ConflictException(
      'Clearance transaction identity mismatch'
     );
    }

    return {
     id:existing.id,
     localSaleId:existing.localSaleId,
     status:existing.status,
     duplicate:true
    };
   }

   const attempt=await tx.posClearanceAttempt.create({
    data:{
     deviceId:dto.deviceId,
     localSaleId:dto.localSaleId,
     shiftId:dto.shiftId,
     locationId:dto.locationId,
     cashierId:shift.cashierId,
     status:'REGISTERED'
    }
   });

   return {
    id:attempt.id,
    localSaleId:attempt.localSaleId,
    status:attempt.status,
    duplicate:false
   };
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable
  });
 }

 // R8_01G_4B8C_MANAGER_RESOLUTION
 // R8_01G_4B8E_RESOLUTION_HISTORY
 async clearanceResolutionHistory(
  locationId:string,
  u:Principal
 ){
  const uuid=
   /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(locationId)){
   throw new BadRequestException('Valid branch UUID required');
  }

  this.branchAccess(u,locationId);

  const attempts=await this.db.posClearanceAttempt.findMany({
   where:{
    locationId,
    status:'RESOLVED_NO_SALE'
   },
   orderBy:{updatedAt:'desc'},
   take:100,
   select:{
    id:true,
    deviceId:true,
    localSaleId:true,
    shiftId:true,
    cashierId:true,
    locationId:true,
    status:true,
    createdAt:true,
    updatedAt:true
   }
  });

  if(!attempts.length){
   return {
    locationId,
    records:[],
    limit:100
   };
  }

  const audits=await this.db.auditLog.findMany({
   where:{
    entityType:'PosClearanceAttempt',
    action:'POS_CLEARANCE_NO_SALE_RESOLVED',
    entityId:{in:attempts.map(a=>a.id)}
   },
   orderBy:{createdAt:'desc'},
   select:{
    id:true,
    entityId:true,
    actorId:true,
    createdAt:true,
    after:true
   }
  });

  const auditByAttempt=new Map(
   audits.map(a=>[a.entityId,a])
  );

  return {
   locationId,
   limit:100,
   records:attempts.map(attempt=>{
    const audit=auditByAttempt.get(attempt.id);
    const detail=audit?.after;

    const data=detail&&
     typeof detail==='object'&&
     !Array.isArray(detail)
      ?detail as Record<string,unknown>
      :{};

    return {
     ...attempt,
     resolvedAt:audit?.createdAt??null,
     resolvedBy:audit?.actorId??null,
     reason:typeof data.reason==='string'
      ?data.reason:null,
     paymentEvidenceReference:
      typeof data.paymentEvidenceReference==='string'
       ?data.paymentEvidenceReference:null,
     externalPaymentReconciled:
      data.externalPaymentReconciled===true,
     auditId:audit?.id??null,
     auditAvailable:!!audit
    };
   })
  };
 }
 async listClearanceExceptions(
  locationId:string,
  u:Principal
 ){
  const uuid=
   /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(locationId)){
   throw new BadRequestException('Valid branch UUID required');
  }

  this.branchAccess(u,locationId);

  return this.db.posClearanceAttempt.findMany({
   where:{
    locationId,
    status:{in:['REGISTERED','REVIEW_REQUIRED']}
   },
   orderBy:{createdAt:'asc'},
   take:200,
   select:{
    id:true,
    deviceId:true,
    localSaleId:true,
    shiftId:true,
    locationId:true,
    cashierId:true,
    status:true,
    createdAt:true,
    updatedAt:true
   }
  });
 }

 async resolveClearanceAttempt(
  dto:ResolveClearanceAttemptDto,
  u:Principal
 ){
  if(dto.externalPaymentReconciled!==true){
   throw new BadRequestException(
    'External payment reconciliation confirmation required'
   );
  }

  const reason=dto.reason.trim();
  const evidence=dto.paymentEvidenceReference.trim();

  if(reason.length<20||evidence.length<5){
   throw new BadRequestException(
    'Detailed reason and payment evidence reference required'
   );
  }

  return this.db.$transaction(async tx=>{
   const attempt=await tx.posClearanceAttempt.findUnique({
    where:{
     deviceId_localSaleId:{
      deviceId:dto.deviceId,
      localSaleId:dto.localSaleId
     }
    }
   });

   if(!attempt){
    throw new NotFoundException('Clearance attempt not found');
   }

   this.branchAccess(u,attempt.locationId);

   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext(${`pos-shift-id:${attempt.shiftId}`})
    )
   `;

   const current=await tx.posClearanceAttempt.findUniqueOrThrow({
    where:{id:attempt.id}
   });

   const shift=await tx.posShift.findUnique({
    where:{id:current.shiftId}
   });

   if(!shift||shift.status!=='OPEN'){
    throw new ConflictException(
     'Resolution requires an open shift'
    );
   }

   if(
    current.status!=='REGISTERED'&&
    current.status!=='REVIEW_REQUIRED'
   ){
    throw new ConflictException(
     'Attempt is not eligible for no-sale resolution'
    );
   }

   const sale=await tx.posSale.findUnique({
    where:{
     deviceId_localSaleId:{
      deviceId:dto.deviceId,
      localSaleId:dto.localSaleId
     }
    }
   });

   if(sale){
    throw new ConflictException(
     'A recorded sale exists. Reconcile the sale; '+
     'no-sale resolution is prohibited.'
    );
   }

   const updated=await tx.posClearanceAttempt.update({
    where:{id:current.id},
    data:{status:'RESOLVED_NO_SALE'}
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'POS_CLEARANCE_NO_SALE_RESOLVED',
     entityType:'PosClearanceAttempt',
     entityId:current.id,
     after:{
      previousStatus:current.status,
      newStatus:'RESOLVED_NO_SALE',
      deviceId:current.deviceId,
      localSaleId:current.localSaleId,
      shiftId:current.shiftId,
      locationId:current.locationId,
      reason,
      paymentEvidenceReference:evidence,
      externalPaymentReconciled:true
     }
    }
   });

   return {
    id:updated.id,
    status:updated.status,
    localSaleId:updated.localSaleId,
    action:
     'No-sale exception resolved with manager attestation. '+
     'Original transaction ID must never be reused.'
   };
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
   timeout:15000
  });
 }
 async clearanceAttemptStatus(
  deviceId:string,
  localSaleId:string,
  u:Principal
 ){
  const uuid=
   /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(deviceId)||!uuid.test(localSaleId)){
   throw new BadRequestException('Valid UUIDs required');
  }

  const device=await this.db.posDevice.findUnique({
   where:{id:deviceId}
  });

  if(!device){
   throw new NotFoundException('Device not found');
  }

  this.branchAccess(u,device.locationId);

  const attempt=await this.db.posClearanceAttempt.findUnique({
   where:{
    deviceId_localSaleId:{deviceId,localSaleId}
   }
  });

  if(!attempt){
   return {
    found:false,
    paymentState:'UNKNOWN',
    action:'Do not collect payment again without reconciliation'
   };
  }

  if(
   attempt.cashierId!==u.id&&
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Not shift owner');
  }

  return {
   found:true,
   id:attempt.id,
   deviceId,
   localSaleId,
   shiftId:attempt.shiftId,
   locationId:attempt.locationId,
   status:attempt.status,
   createdAt:attempt.createdAt,
   updatedAt:attempt.updatedAt
  };
 }
 async preflight(dto:PreflightDto,u:Principal){
  this.branchAccess(u,dto.locationId);
  if(new Set(dto.lines.map(l=>l.variantId)).size!==dto.lines.length)throw new BadRequestException('Duplicate variants');
  const ids=dto.lines.map(l=>l.variantId);
  const [variants,balances]=await Promise.all([
   this.db.productVariant.findMany({where:{id:{in:ids}},select:{id:true,active:true,price:true,product:{select:{active:true,enterpriseItemClass:true}}}}),
   this.db.stockBalance.findMany({where:{locationId:dto.locationId,variantId:{in:ids}}})
  ]);
  const retailBalances=await enrichRetailBalances(
   this.db,balances
  );

  const lines=dto.lines.map(l=>{
   const v=variants.find(v=>v.id===l.variantId);
   const b=retailBalances.find(b=>b.variantId===l.variantId);

   const available=
    b&&b.integrityValid
     ?b.retailAvailable
     :0;
   const catalogCents=v?Math.round(v.price.toNumber()*100):null;
   const submittedCents=Math.round(l.unitPrice*100);
   const issues=[...(!v||!v.active||!v.product.active||!['FOOTWEAR','ACCESSORY'].includes(v.product.enterpriseItemClass)?['UNKNOWN_OR_INACTIVE_VARIANT']:[]),
    ...(catalogCents!==null&&catalogCents!==submittedCents?['PRICE_CHANGED']:[]),
    ...(available<l.quantity?['INSUFFICIENT_SELLABLE_STOCK']:[])];
   return {variantId:l.variantId,quantity:l.quantity,submittedUnitPrice:l.unitPrice,
    catalogUnitPrice:catalogCents===null?null:(catalogCents/100).toFixed(2),available,issues};
  });
  return {ok:lines.every(l=>l.issues.length===0),checkedAt:new Date().toISOString(),
   advisoryOnly:true,validForOfflineAcceptance:false,
   warning:'Snapshot only. Stock and catalog prices can change before synchronization. No discount authorized.',lines};
 }
 async quoteCart(dto:QuoteCartDto,u:Principal){
  // Server-owned catalog and stock only; client-provided prices are never trusted for the quote.
  const check=await this.preflight(dto,u);
  const subtotalCents=check.lines.reduce((sum,l)=>sum+(l.catalogUnitPrice===null?0:Math.round(Number(l.catalogUnitPrice)*100)*l.quantity),0);
  const result={...check,subtotal:(subtotalCents/100).toFixed(2),discount:'0.00',total:(subtotalCents/100).toFixed(2),
   promotion:{eligible:false,reason:'No promotion supplied'},
   checkoutEnabled:false,quoteOnly:true,expiresAt:new Date(Date.now()+60_000).toISOString(),
   warning:'Advisory quote only. Does not authorize discounted payment, reserve stock, or record coupon redemption.'};
  const code=dto.promotionCode?.trim().toUpperCase();
  if(!code)return result;
  if(!/^[A-Z0-9_-]{3,50}$/.test(code))throw new BadRequestException('Invalid promotion code format');
  const promo=await this.db.retailPromotion.findUnique({where:{code}});
  const now=new Date();
  if(!promo||promo.status!=='ACTIVE'||promo.startsAt>now||promo.endsAt<=now){
   return {...result,promotion:{eligible:false,reason:'Promotion not active'}};
  }
  if(!['PERCENT','FIXED'].includes(promo.type)||promo.value.lte(0)||promo.type==='PERCENT'&&promo.value.gt(100)){
   return {...result,promotion:{eligible:false,reason:'Promotion configuration invalid'}};
  }
  if(!check.ok)return {...result,promotion:{eligible:false,reason:'Resolve catalog price and stock issues before quoting a discount'}};
  const discountCents=promo.type==='PERCENT'
   ?Math.min(subtotalCents,Math.round(subtotalCents*promo.value.toNumber()/100))
   :Math.min(subtotalCents,Math.round(promo.value.toNumber()*100));
  return {...result,discount:(discountCents/100).toFixed(2),total:((subtotalCents-discountCents)/100).toFixed(2),
   promotion:{eligible:true,reason:'Preview eligible; not authorized for settlement',code:promo.code,title:promo.title}};
 }
 async clearanceSale(dto:ClearanceSaleDto,u:Principal){

  // R11_D2B_COMBINED_CHECKOUT

  // Explicit void-returning guard preserves runtime
  // protection without TypeScript never narrowing.

  if(dto.manualDiscount){
   assertManualDiscountCheckoutReady();
  }

  if(dto.manualDiscountApprovalId&&!dto.manualDiscount){
   throw new BadRequestException(
    'Manual discount approval requires a discount request'
   );
  }
  for(const tender of dto.tenders){
   this.assertPhysicalTender(tender.type);
  }
  // Disabled by default until clearance rollout is approved.
  if(runtimeSetting('POS_CLEARANCE_CHECKOUT_ENABLED')!=='true'){
   throw new ForbiddenException(
    'Clearance checkout is not enabled for this deployment'
   );
  }

  this.branchAccess(u,dto.locationId);

  if(dto.lines.length>1000)
   throw new BadRequestException('Too many sale lines');

  if(new Set(dto.lines.map(l=>l.variantId)).size!==dto.lines.length)
   throw new BadRequestException('Duplicate variants');

  const device=await this.db.posDevice.findUnique({
   where:{id:dto.deviceId}
  });

  if(!device||!device.active||device.locationId!==dto.locationId)
   throw new BadRequestException('Invalid POS device or location');

  const location=await this.db.location.findUnique({
   where:{id:dto.locationId}
  });

  if(!location||!location.active||location.type!=='BRANCH')
   throw new BadRequestException('Active retail branch required');

  const payloadHash=hash({
   checkoutType:'CLEARANCE',
   locationId:dto.locationId,
   deviceId:dto.deviceId,
   shiftId:dto.shiftId,
   localSaleId:dto.localSaleId,
   customerId:dto.customerId??null,
   lines:[...dto.lines].sort((a,b)=>
    a.variantId.localeCompare(b.variantId)),
   tenders:dto.tenders,
   ...(dto.manualDiscount?{
    manualDiscount:{
     kind:dto.manualDiscount.kind,
     value:dto.manualDiscount.value,
     reason:dto.manualDiscount.reason.trim()
    },
    manualDiscountApprovalId:
     dto.manualDiscountApprovalId??null
   }:{})
  });

  const toCents=(v:Prisma.Decimal)=>
   v.mul(100)
    .toDecimalPlaces(0,Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();

  const fmt=(n:number)=>(n/100).toFixed(2);
  const decimal=(n:number)=>new Prisma.Decimal(fmt(n));

  return withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{
    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${dto.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-sale:${dto.deviceId}:${dto.localSaleId}`})
     )
    `;

    // R8_01G_4B8B_REGISTERED_CHECKOUT
    const registered=await tx.posClearanceAttempt.findUnique({
     where:{
      deviceId_localSaleId:{
       deviceId:dto.deviceId,
       localSaleId:dto.localSaleId
      }
     }
    });

    if(!registered){
     throw new ConflictException(
      'Clearance attempt must be registered centrally before checkout'
     );
    }

    if(
     registered.shiftId!==dto.shiftId||
     registered.locationId!==dto.locationId
    ){
     throw new ConflictException(
      'Clearance attempt registration identity mismatch'
     );
    }
    // R8_01G_4B11_TERMINAL_CLEARANCE_GUARD
    if(registered.status==='RESOLVED_NO_SALE'){
     throw new ConflictException(
      'Clearance transaction was resolved as no sale. '+
      'Original transaction ID is permanently retired.'
     );
    }

    if(registered.status==='REVIEW_REQUIRED'){
     throw new ConflictException(
      'Clearance transaction requires manager review. '+
      'Checkout is prohibited until reconciliation.'
     );
    }

    const previous=await tx.posSale.findUnique({
     where:{
      deviceId_localSaleId:{
       deviceId:dto.deviceId,
       localSaleId:dto.localSaleId
      }
     }
    });

    if(previous){
     if(previous.cashierId!==u.id&&
        !u.roles.includes('SUPER_ADMIN')&&
        !u.roles.includes('BRANCH_MANAGER'))
      throw new ForbiddenException('Not shift owner');

     if(previous.payloadHash!==payloadHash)
      throw new ConflictException(
       'Sale ID reused with different payload'
      );

     const allocations=await tx.posClearanceAllocation.findMany({
      where:{saleId:previous.id}
     });

     const manualAllocations=
      await tx.posManualDiscountAllocation.findMany({
       where:{saleId:previous.id}
      });

     if(
      previous.status==='ACCEPTED'&&
      registered.status!=='ACCEPTED'
     ){
      await tx.posClearanceAttempt.update({
       where:{id:registered.id},
       data:{status:'ACCEPTED'}
      });
     }
     return {
      id:previous.id,
      localSaleId:previous.localSaleId,
      status:previous.status,
      duplicate:true,
      total:previous.total.toString(),
      discount:fmt(
       allocations.reduce(
        (sum,a)=>sum+toCents(a.discountAmount),0
       )+
       manualAllocations.reduce(
        (sum,a)=>sum+toCents(a.manualDiscountAmount),0
       )
      )
     };
    }

    const shift=await tx.posShift.findUnique({
     where:{id:dto.shiftId}
    });

    if(!shift||
       shift.deviceId!==device.id||
       shift.locationId!==device.locationId||
       shift.status!=='OPEN')
     throw new ConflictException('Open POS shift required');

    if(shift.cashierId!==u.id&&
       !u.roles.includes('SUPER_ADMIN')&&
       !u.roles.includes('BRANCH_MANAGER'))
     throw new ForbiddenException('Not shift owner');

    if(registered.cashierId!==shift.cashierId){
     throw new ConflictException(
      'Clearance registration cashier mismatch'
     );
    }

    if(registered.status!=='REGISTERED'){
     throw new ConflictException(
      'Clearance attempt is not available for checkout'
     );
    }
    const now=new Date();

    const ids=dto.lines.map(l=>l.variantId);

    const campaigns=await tx.clearanceCampaign.findMany({
     where:{
      status:'ACTIVE',
      startsAt:{lte:now},
      endsAt:{gt:now},
      branches:{some:{locationId:dto.locationId}},
      variants:{some:{variantId:{in:ids}}}
     },
     include:{
      variants:{select:{variantId:true}}
     },
     orderBy:[{createdAt:'asc'},{id:'asc'}]
    });

    const calculated=[] as {
     variantId:string;
     quantity:number;
     priceCents:number;
     unitCostAtSale:Prisma.Decimal|null;
     grossCents:number;
     discountCents:number;
     netCents:number;
     campaignId:string|null;
     balanceId:string;
    }[];

    for(const line of [...dto.lines].sort((a,b)=>
     a.variantId.localeCompare(b.variantId))){

     await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
       hashtext(${dto.locationId+':'+line.variantId})
      )
     `;

     const variant=await tx.productVariant.findUnique({
      where:{id:line.variantId},
      include:{product:{select:{active:true,enterpriseItemClass:true}}}
     });

     if(!variant||!variant.active||!variant.product.active||!['FOOTWEAR','ACCESSORY'].includes(variant.product.enterpriseItemClass))
      throw new ConflictException('Variant inactive');

     const priceCents=toCents(variant.price);
     const submittedCents=Math.round(line.unitPrice*100);

     if(!Number.isSafeInteger(priceCents)||priceCents<0)
      throw new ConflictException('Invalid catalog price');

     if(priceCents!==submittedCents)
      throw new ConflictException(
       'Price changed. Refresh cart before payment'
      );

     const grossCents=priceCents*line.quantity;

     if(!Number.isSafeInteger(grossCents))
      throw new BadRequestException('Sale amount exceeds safe range');

     const balance=await tx.stockBalance.upsert({
      where:{
       locationId_variantId:{
        locationId:dto.locationId,
        variantId:line.variantId
       }
      },
      create:{
       locationId:dto.locationId,
       variantId:line.variantId
      },
      update:{}
     });

     const retailPosition=await inventoryPosition(tx,balance);

     const available=retailPosition.integrityValid
      ?retailPosition.retailAvailable
      :0;

     if(available<line.quantity)
      throw new ConflictException('Insufficient branch stock');

     const eligible=campaigns
      .filter(c=>
       c.variants.some(v=>v.variantId===line.variantId)&&
       ['PERCENT','FIXED'].includes(c.type)&&
       c.value.gt(0)&&
       (c.type!=='PERCENT'||c.value.lte(100))
      )
      .map(c=>{
       const discount=c.type==='PERCENT'
        ?new Prisma.Decimal(grossCents)
          .mul(c.value)
          .div(100)
          .toDecimalPlaces(0,Prisma.Decimal.ROUND_HALF_UP)
          .toNumber()
        :toCents(c.value)*line.quantity;

       return {
        campaignId:c.id,
        code:c.code,
        discountCents:Math.min(grossCents,discount)
       };
      })
      .sort((a,b)=>
       b.discountCents-a.discountCents||
       a.code.localeCompare(b.code)
      );

     const best=eligible[0];
     const discountCents=best?.discountCents??0;

     if(!Number.isSafeInteger(discountCents))
      throw new BadRequestException('Invalid discount amount');

     calculated.push({
      unitCostAtSale:variant.cost,
      variantId:line.variantId,
      quantity:line.quantity,
      priceCents,
      grossCents,
      discountCents,
      netCents:grossCents-discountCents,
      campaignId:best?.campaignId??null,
      balanceId:balance.id
     });
    }

    // R11_D2B_AUTHORITATIVE_DISCOUNT_CALCULATION

    const discountCalculation=calculateManualDiscount(
     calculated.map(line=>({
      variantId:line.variantId,
      quantity:line.quantity,
      grossCents:line.grossCents,
      clearanceCents:line.discountCents
     })),
     dto.manualDiscount
    );

    const subtotal=discountCalculation.grossCents;

    const clearanceDiscount=
     discountCalculation.clearanceCents;

    const manualDiscount=
     discountCalculation.manualCents;

    const discount=
     discountCalculation.totalDiscountCents;

    const due=
     discountCalculation.netCents;

    if(dto.manualDiscount&&due<=0){
     throw new BadRequestException(
      'Manual discount must leave a positive payable amount'
     );
    }

    let verifiedApprovalId:string|null=null;

    if(dto.manualDiscount){

     verifiedApprovalId=
      await verifyManualDiscountApproval(
       tx,
       {
        locationId:dto.locationId,
        deviceId:dto.deviceId,
        shiftId:dto.shiftId,
        localSaleId:dto.localSaleId,
        cashierId:shift.cashierId,
        customerId:dto.customerId
       },
       dto.manualDiscount,
       discountCalculation,
       dto.manualDiscountApprovalId,
       u
      );

     requireManualDiscountAuthority(
      discountCalculation,
      verifiedApprovalId!==null
     );
    }

    if(!Number.isSafeInteger(subtotal)||
       !Number.isSafeInteger(discount)||
       !Number.isSafeInteger(due))
     throw new BadRequestException('Sale total exceeds safe range');

    if(discount<=0)
     throw new ConflictException(
      'No applicable checkout discount'
     );

    const tenderTotal=dto.tenders.reduce(
     (sum,t)=>sum+Math.round(t.amount*100),0
    );

    if(!Number.isSafeInteger(tenderTotal)||tenderTotal!==due)
     throw new BadRequestException(
      'Tender amounts must equal discounted total'
     );

    if(dto.customerId){
     const customer=await tx.retailCustomer.findUnique({
      where:{id:dto.customerId}
     });

     if(!customer)
      throw new BadRequestException('Unknown customer');
    }

    const sale=await tx.posSale.create({
     data:{
      deviceId:device.id,
      localSaleId:dto.localSaleId,
      payloadHash,
      locationId:dto.locationId,
      shiftId:shift.id,
      cashierId:shift.cashierId,
      status:'ACCEPTED',
      soldAt:now,
      total:decimal(due),
      lines:{
       create:calculated.map(l=>({
        unitCostAtSale:l.unitCostAtSale,
        variantId:l.variantId,
        quantity:l.quantity,
        unitPrice:decimal(l.priceCents)
       }))
      },
      tenders:{
       create:dto.tenders.map(t=>({
        type:t.type,
        amount:money(t.amount),
        reference:t.reference
       }))
      }
     },
     include:{lines:true}
    });

    // R11_D2B_MANUAL_ALLOCATION_PERSISTENCE

    if(dto.manualDiscount){

     const saleLines=
      await tx.posSaleLine.findMany({
       where:{saleId:sale.id}
      });

     if(
      saleLines.length!==
      discountCalculation.lines.length
     ){
      throw new ConflictException(
       'Manual discount sale line allocation mismatch'
      );
     }

     for(const line of discountCalculation.lines){

      const saleLine=saleLines.find(
       entry=>entry.variantId===line.variantId
      );

      if(
       !saleLine||
       saleLine.quantity!==line.quantity
      ){
       throw new ConflictException(
        'Manual discount line identity mismatch'
       );
      }

      await tx.posManualDiscountAllocation.create({
       data:{
        saleId:sale.id,
        saleLineId:saleLine.id,
        variantId:line.variantId,
        locationId:dto.locationId,
        cashierId:shift.cashierId,
        approvalId:verifiedApprovalId,
        quantity:line.quantity,
        discountKind:dto.manualDiscount.kind,

        discountValue:new Prisma.Decimal(
         dto.manualDiscount.value
        ),

        grossAmount:new Prisma.Decimal(
         line.grossCents
        ).div(100),

        clearanceAmount:new Prisma.Decimal(
         line.clearanceCents
        ).div(100),

        manualDiscountAmount:new Prisma.Decimal(
         line.manualCents
        ).div(100),

        netAmount:new Prisma.Decimal(
         line.netCents
        ).div(100),

        reason:dto.manualDiscount.reason.trim()
       }
      });
     }

     // Approval consumption is part of the existing
     // serializable sale transaction.

     if(verifiedApprovalId){

      await consumeManualDiscountApproval(
       tx,
       verifiedApprovalId,
       sale.id
      );
     }

     // Persist a separate manual discount audit event.

     await tx.auditLog.create({
      data:{
       actorId:u.id,
       action:'POS_MANUAL_DISCOUNT_ACCEPTED',
       entityType:'PosSale',
       entityId:sale.id,
       after:{
        approvalId:verifiedApprovalId,
        gross:fmt(subtotal),
        clearanceDiscount:fmt(clearanceDiscount),
        manualDiscount:fmt(manualDiscount),
        totalDiscount:fmt(discount),
        net:fmt(due),
        reason:dto.manualDiscount.reason.trim()
       }
      }
     });
    }


    for(const l of calculated){
     if(l.campaignId){
      const saleLine=sale.lines.find(
       sl=>sl.variantId===l.variantId
      );

      if(!saleLine)
       throw new ConflictException('Sale line allocation missing');

      await tx.posClearanceAllocation.create({
       data:{
        saleId:sale.id,
        saleLineId:saleLine.id,
        campaignId:l.campaignId,
        variantId:l.variantId,
        quantity:l.quantity,
        grossAmount:decimal(l.grossCents),
        discountAmount:decimal(l.discountCents),
        netAmount:decimal(l.netCents)
       }
      });
     }

     await tx.stockBalance.update({
      where:{id:l.balanceId},
      data:{
       onHand:{decrement:l.quantity},
       version:{increment:1}
      }
     });

     await tx.stockMovement.create({
      data:{
       locationId:dto.locationId,
       variantId:l.variantId,
       type:'SALE',
       quantityDelta:-l.quantity,
       referenceType:'POS_SALE',
       referenceId:sale.id,
       idempotencyKey:`pos:${sale.id}:${l.variantId}`,
       actorId:shift.cashierId
      }
     });
    }

    if(dto.customerId){
     await tx.saleCustomerLink.create({
      data:{
       saleId:sale.id,
       customerId:dto.customerId,
       linkedById:u.id
      }
     });

     const points=Math.floor(due/10000)*pointsPer100();

     if(points>0){
      await tx.loyaltyLedgerEntry.create({
       data:{
        customerId:dto.customerId,
        saleId:sale.id,
        points,
        reason:'SALE_EARN'
       }
      });
     }
    }

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_CLEARANCE_SALE',
      entityType:'PosSale',
      entityId:sale.id,
      after:{
       subtotal:fmt(subtotal),
       discount:fmt(discount),
       total:fmt(due),
       clearanceAllocations:calculated
        .filter(l=>l.campaignId!==null)
        .map(l=>({
         variantId:l.variantId,
         campaignId:l.campaignId,
         discount:fmt(l.discountCents)
        }))
      }
     }
    });

    // Commit sale and central acceptance atomically.
    await tx.posClearanceAttempt.update({
     where:{id:registered.id},
     data:{status:'ACCEPTED'}
    });
    return {
     id:sale.id,
     localSaleId:sale.localSaleId,
     status:'ACCEPTED',
     duplicate:false,
     subtotal:fmt(subtotal),
     discount:fmt(discount),
     total:fmt(due),
     lines:calculated.map(l=>({
      variantId:l.variantId,
      quantity:l.quantity,
      gross:fmt(l.grossCents),
      discount:fmt(l.discountCents),
      net:fmt(l.netCents),
      campaignId:l.campaignId
     }))
    };
   },
   {
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   }
  ));
 }
 async onlineDiscountSale(dto:OnlineDiscountSaleDto,u:Principal){
  for(const tender of dto.tenders){
   this.assertPhysicalTender(tender.type);
  }
  if(!dto.promotionCode?.trim())throw new BadRequestException('Promotion code required');
  if(new Set(dto.lines.map(l=>l.variantId)).size!==dto.lines.length)throw new BadRequestException('Duplicate variant lines');
  const device=await this.db.posDevice.findUniqueOrThrow({where:{id:dto.deviceId}});
  this.branchAccess(u,device.locationId);
  if(!device.active||device.locationId!==dto.locationId)throw new BadRequestException('Invalid device/location');
  const code=dto.promotionCode.trim().toUpperCase();
  if(!/^[A-Z0-9_-]{3,50}$/.test(code))throw new BadRequestException('Invalid promotion code');
  const payloadHash=hash({...dto,promotionCode:code});
  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(hashtext(${`pos-shift-id:${dto.shiftId}`}))
     `;

   await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(hashtext(${`pos-sale:${dto.deviceId}:${dto.localSaleId}`}))
     `;
   const previous=await tx.posSale.findUnique({where:{deviceId_localSaleId:{deviceId:dto.deviceId,localSaleId:dto.localSaleId}}});
   if(previous){if(previous.cashierId!==u.id&&!u.roles.includes('SUPER_ADMIN')&&!u.roles.includes('BRANCH_MANAGER'))throw new ForbiddenException('Not shift owner');
    if(previous.payloadHash!==payloadHash)throw new ConflictException('Sale ID reused with different payload');
    const redemption=await tx.promotionRedemption.findFirst({where:{saleId:previous.id}});
    return {id:previous.id,localSaleId:previous.localSaleId,status:previous.status,duplicate:true,total:previous.total.toString(),discount:redemption?.discountAmount.toString()??'0.00'};
   }
   const shift=await tx.posShift.findUniqueOrThrow({where:{id:dto.shiftId}});
   if(shift.deviceId!==device.id||shift.status!=='OPEN'||shift.locationId!==device.locationId)throw new ConflictException('Open shift required');
   if(shift.cashierId!==u.id&&!u.roles.includes('SUPER_ADMIN')&&!u.roles.includes('BRANCH_MANAGER'))throw new ForbiddenException('Not shift owner');
   const promo=await tx.retailPromotion.findUnique({where:{code}});
   const now=new Date();
   if(!promo||promo.status!=='ACTIVE'||promo.startsAt>now||promo.endsAt<=now||promo.value.lte(0)||!['PERCENT','FIXED'].includes(promo.type)||promo.type==='PERCENT'&&promo.value.gt(100))throw new ConflictException('Promotion no longer valid');
   const lines=[] as {variantId:string;quantity:number;grossCents:number;priceCents:number;balanceId:string;unitCostAtSale:Prisma.Decimal|null}[];
   for(const line of [...dto.lines].sort((a,b)=>a.variantId.localeCompare(b.variantId))){
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${device.locationId+':'+line.variantId}))`;
    const variant=await tx.productVariant.findUnique({
     where:{id:line.variantId},
     include:{product:true}
    });

    if(
     !variant?.active||
     !variant.product.active||
     !['FOOTWEAR','ACCESSORY'].includes(
      variant.product.enterpriseItemClass
     )
    ){
     throw new ConflictException(
      'Variant inactive or non-trade'
     );
    }
    const priceCents=Math.round(variant.price.toNumber()*100);
    if(priceCents!==Math.round(line.unitPrice*100))throw new ConflictException('Price changed. Refresh cart before payment');
    const balance=await tx.stockBalance.upsert({where:{locationId_variantId:{locationId:device.locationId,variantId:line.variantId}},create:{locationId:device.locationId,variantId:line.variantId},update:{}});
    const retailStock=await inventoryPosition(
     tx,balance
    );

    if(
     !retailStock.integrityValid||
     retailStock.retailAvailable<line.quantity
    ){
     throw new ConflictException(
      'Insufficient eligible branch stock'
     );
    }
    lines.push({variantId:line.variantId,quantity:line.quantity,grossCents:priceCents*line.quantity,priceCents,balanceId:balance.id,unitCostAtSale:variant.cost});
   }
   const subtotal=lines.reduce((n,l)=>n+l.grossCents,0);
   const discount=promo.type==='PERCENT'?Math.min(subtotal,Math.round(subtotal*promo.value.toNumber()/100)):Math.min(subtotal,Math.round(promo.value.toNumber()*100));
   if(discount<=0)throw new ConflictException('Promotion gives no discount');
   const due=subtotal-discount;
   if(dto.tenders.reduce((n,t)=>n+Math.round(t.amount*100),0)!==due)throw new BadRequestException('Tender amounts must equal discounted total');
   if(dto.customerId){const c=await tx.retailCustomer.findUnique({where:{id:dto.customerId}});if(!c)throw new BadRequestException('Unknown customer');}
   // Allocate discount in cents by largest remainder; keep per-unit prices at catalog values.
   // Discount is stored in PromotionRedemption; return refunds need a later discount-aware allocator.
   const sale=await tx.posSale.create({data:{deviceId:device.id,localSaleId:dto.localSaleId,payloadHash,locationId:device.locationId,shiftId:shift.id,cashierId:shift.cashierId,status:'ACCEPTED',soldAt:now,total:new Prisma.Decimal(due).div(100),lines:{create:lines.map(l=>({variantId:l.variantId,quantity:l.quantity,unitPrice:new Prisma.Decimal(l.priceCents).div(100),unitCostAtSale:l.unitCostAtSale}))},tenders:{create:dto.tenders.map(t=>({type:t.type,amount:money(t.amount),reference:t.reference}))}}});
   await tx.promotionRedemption.create({data:{promotionId:promo.id,saleId:sale.id,customerId:dto.customerId,discountAmount:new Prisma.Decimal(discount).div(100)}});
   if(dto.customerId){
    await tx.saleCustomerLink.create({data:{saleId:sale.id,customerId:dto.customerId,linkedById:u.id}});
    const rate=pointsPer100();const points=Math.floor(due/10000)*rate;
    if(points>0)await tx.loyaltyLedgerEntry.create({data:{customerId:dto.customerId,saleId:sale.id,points,reason:'SALE_EARN'}});
   }
   for(const l of lines){
    await tx.stockBalance.update({where:{id:l.balanceId},data:{onHand:{decrement:l.quantity},version:{increment:1}}});
    await tx.stockMovement.create({data:{locationId:device.locationId,variantId:l.variantId,type:'SALE',quantityDelta:-l.quantity,referenceType:'POS_SALE',referenceId:sale.id,idempotencyKey:`pos:${sale.id}:${l.variantId}`,actorId:shift.cashierId}});
   }
   await tx.auditLog.create({data:{actorId:u.id,action:'POS_DISCOUNTED_SALE',entityType:'PosSale',entityId:sale.id,after:{promotionCode:code,subtotal:(subtotal/100).toFixed(2),discount:(discount/100).toFixed(2),total:(due/100).toFixed(2)}}});
   return {id:sale.id,localSaleId:sale.localSaleId,status:'ACCEPTED',duplicate:false,subtotal:(subtotal/100).toFixed(2),discount:(discount/100).toFixed(2),total:(due/100).toFixed(2),promotionCode:code};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:15000});
 }
 async syncSale(dto:SyncSaleDto,u:Principal){

  try{

   const result=await this.syncSaleInternal(dto,u);

   if(dto.offlineAuthorizationId){
    await this.resolveAcceptedOfflineException(dto,u);
   }

   return result;

  }catch(error){

   if(dto.offlineAuthorizationId){
    try{
     await this.recordOfflineException(dto,u,error);
    }catch(recordingError){
     // Preserve the original failure and avoid reporting
     // an unaccepted transaction as successful.
     console.error(
      'Offline exception persistence failed'
     );
    }
   }

   throw error;
  }
 }

 private async syncSaleInternal(dto:SyncSaleDto,u:Principal){

  // R10_3D25_ATOMIC_OFFLINE_SYNC

  const offlineRequested=
   dto.offlineAuthorizationId!==undefined||
   dto.offlineAuthorizationToken!==undefined||
   dto.offlineSequence!==undefined;

  if(offlineRequested){
   if(
    !dto.offlineAuthorizationId||
    !dto.offlineAuthorizationToken||
    !/^[a-f0-9]{64}$/.test(dto.offlineAuthorizationToken)||
    !Number.isSafeInteger(dto.offlineSequence)||
    Number(dto.offlineSequence)<1||
    Number(dto.offlineSequence)>2147483647
   ){
    throw new BadRequestException(
     'Incomplete offline authorization contract'
    );
   }

   if(
    dto.customerId||
    dto.tenders.length!==1||
    dto.tenders[0].type!=='CASH'||
    dto.tenders[0].reference
   ){
    throw new BadRequestException(
     'Offline sales support standard anonymous cash transactions only'
    );
   }

   if(
    !dto.lines.length||
    dto.lines.some(line=>
     !Number.isSafeInteger(line.quantity)||
     line.quantity<=0||
     !Number.isFinite(line.unitPrice)||
     line.unitPrice<0
    )
   ){
    throw new BadRequestException(
     'Invalid offline sale lines'
    );
   }
  }

  for(const tender of dto.tenders){
   this.assertPhysicalTender(tender.type);
  }
  if(new Set(dto.lines.map(x=>x.variantId)).size!==dto.lines.length)throw new BadRequestException('Duplicate variant lines: aggregate quantities before sync');
  const device=await this.db.posDevice.findUniqueOrThrow({where:{id:dto.deviceId}});
  this.branchAccess(u,device.locationId);
  if(!device.active)throw new ForbiddenException('Device disabled');
  const {offlineAuthorizationToken,...salePayload}=dto;
  const payloadHash=offlineRequested?hash(salePayload):hash(dto);
  const expectedTotal=dto.lines.reduce((sum,l)=>sum+Math.round(l.unitPrice*100)*l.quantity,0);
  const paidTotal=dto.tenders.reduce((sum,t)=>sum+Math.round(t.amount*100),0);

  if(offlineRequested&&(
   !Number.isSafeInteger(expectedTotal)||
   !Number.isSafeInteger(paidTotal)||
   expectedTotal<0||
   expectedTotal>999999999999
  )){
   throw new BadRequestException(
    'Offline sale total exceeds supported monetary bounds'
   );
  }

  if(expectedTotal!==paidTotal)throw new BadRequestException('Tender amounts must equal sale total');
  if(new Date(dto.soldAt).getTime()>Date.now()+5*60_000)throw new BadRequestException('Sale timestamp is in the future');
  return withPosTransactionRetry(() => this.db.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pos-shift-id:${dto.shiftId}`}))`;
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pos-sale:${dto.deviceId}:${dto.localSaleId}`}))`;
   const existing=await tx.posSale.findUnique({
    where:{
      deviceId_localSaleId:{
        deviceId:dto.deviceId,
        localSaleId:dto.localSaleId
      }
    }
  });
   if(existing){if(existing.cashierId!==u.id&&!u.roles.includes('SUPER_ADMIN')&&!u.roles.includes('BRANCH_MANAGER'))throw new ForbiddenException('Not shift owner');
    if(existing.payloadHash!==payloadHash)throw new ConflictException('Local sale ID reused with different payload');

    // R10_3D25_AUTHENTICATED_DUPLICATE_RECOVERY

    const offlineRecord=
     await tx.posOfflineTransaction.findUnique({
      where:{saleId:existing.id},
      include:{authorization:true}
     });

    if(offlineRecord||offlineRequested){
     if(!offlineRecord||!offlineRequested){
      throw new ConflictException(
       'Offline transaction identity mismatch'
      );
     }

     const authorization=offlineRecord.authorization;

     const suppliedHash=createHash('sha256')
      .update(offlineAuthorizationToken!)
      .digest('hex');

     if(
      authorization.id!==dto.offlineAuthorizationId||
      authorization.authorizationHash!==suppliedHash||
      authorization.deviceId!==dto.deviceId||
      authorization.shiftId!==dto.shiftId||
      authorization.locationId!==device.locationId||
      authorization.cashierId!==existing.cashierId||
      offlineRecord.sequence!==dto.offlineSequence||
      offlineRecord.localSaleId!==dto.localSaleId||
      offlineRecord.payloadHash!==payloadHash||
      offlineRecord.status!=='ACCEPTED'
     ){
      throw new ForbiddenException(
       'Offline duplicate authorization mismatch'
      );
     }
    }

    return {id:existing.id,localSaleId:existing.localSaleId,status:existing.status,conflictReason:existing.conflictReason,duplicate:true};
   }
   // Existing local sales may sync after shift close. The shift must still belong to this device.
   const shift=await tx.posShift.findUniqueOrThrow({where:{id:dto.shiftId}});
   if(shift.deviceId!==dto.deviceId||shift.locationId!==device.locationId)throw new BadRequestException('Shift does not belong to this device');
   if(shift.cashierId!==u.id&&!u.roles.includes('SUPER_ADMIN')&&!u.roles.includes('BRANCH_MANAGER'))throw new ForbiddenException('Not shift owner');
   if(new Date(dto.soldAt)<shift.openedAt || (shift.closedAt && new Date(dto.soldAt)>shift.closedAt))throw new BadRequestException('Sale time outside shift');

   const offlineAuthorization=offlineRequested
    ?await tx.posOfflineAuthorization.findUnique({
      where:{id:dto.offlineAuthorizationId!},
      include:{allocations:true}
     })
    :null;

   if(offlineRequested){
    if(!offlineAuthorization){
     throw new ForbiddenException(
      'Offline authorization not found'
     );
    }

    const suppliedHash=createHash('sha256')
     .update(offlineAuthorizationToken!)
     .digest('hex');

    if(
     suppliedHash!==offlineAuthorization.authorizationHash||
     offlineAuthorization.deviceId!==dto.deviceId||
     offlineAuthorization.locationId!==device.locationId||
     offlineAuthorization.shiftId!==dto.shiftId||
     offlineAuthorization.cashierId!==shift.cashierId
    ){
     throw new ForbiddenException(
      'Offline authorization binding mismatch'
     );
    }

    if(
     offlineAuthorization.status!=='ISSUED'&&
     offlineAuthorization.status!=='RECONCILING'
    ){
     throw new ConflictException(
      'Offline authorization requires manager reconciliation'
     );
    }

    if(shift.status!=='OPEN'){
     throw new ConflictException(
      'Offline sale requires an unresolved open shift'
     );
    }

    const soldAt=new Date(dto.soldAt);

    if(
     !Number.isFinite(soldAt.getTime())||
     soldAt<offlineAuthorization.issuedAt||
     soldAt>offlineAuthorization.expiresAt
    ){
     throw new ConflictException(
      'Sale occurred outside the authorized offline period'
     );
    }

    const previous=
     await tx.posOfflineTransaction.findFirst({
      where:{
       OR:[
        {
         deviceId:dto.deviceId,
         localSaleId:dto.localSaleId
        },
        {
         authorizationId:offlineAuthorization.id,
         sequence:dto.offlineSequence!
        }
       ]
      }
     });

    if(previous){
     throw new ConflictException(
      'Offline transaction identity already registered'
     );
    }

    const last=
     await tx.posOfflineTransaction.aggregate({
      where:{
       authorizationId:offlineAuthorization.id
      },
      _max:{sequence:true}
     });

    if(dto.offlineSequence!==(last._max.sequence??0)+1){
     throw new ConflictException(
      'Synchronize offline transactions in sequence'
     );
    }
   }

   let conflictReason:string|undefined;
   const balances:{variantId:string;id:string;onHand:number;reservedOnline:number;reservedReplenish:number;reservedOffline:number;quarantined:number;safetyBuffer:number}[]=[];
   for(const line of [...dto.lines].sort((a,b)=>a.variantId.localeCompare(b.variantId))){
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${device.locationId+':'+line.variantId}))`;
    const variant=await tx.productVariant.findUnique({
     where:{id:line.variantId},
     include:{product:true}
    });

    // R12: classification protection.
    // Preserve existing offline authorization and
    // payment recovery handling below this guard.

    // R12_CHANNEL_SYNC_PROTECTION
    if(
     variant&&
     !['FOOTWEAR','ACCESSORY'].includes(
      variant.product.enterpriseItemClass
     )
    ){
     if(offlineAuthorization){
      throw new ConflictException(
       'Offline classification conflict requires reconciliation'
      );
     }

     conflictReason=
      `Non-trade variant is not eligible for POS sales: ${line.variantId}`;

     break;
    }

    const allocation=offlineAuthorization?.allocations.find(
     item=>item.variantId===line.variantId
    );

    if(offlineAuthorization){
     if(
      !allocation||
      allocation.allocatedQty-
       allocation.consumedQty-
       allocation.releasedQty<line.quantity
     ){
      throw new ConflictException(
       'Offline allocation exceeded'
      );
     }

     if(
      !allocation.authorizedPrice.equals(
       money(line.unitPrice)
      )
     ){
      throw new ConflictException(
       'Offline authorized price mismatch'
      );
     }
    }

    if(!variant||(!variant.active&&!offlineAuthorization)){
     throw new BadRequestException(
      `Unknown or inactive variant ${line.variantId}`
     );
    }

    // Mandatory server-authoritative price validation. No coupon/loyalty discount is accepted.
    // An offline catalog with stale prices must be refreshed or reviewed; never silently reprice a paid sale.
    if(!offlineAuthorization && Math.round(variant.price.toNumber()*100)!==Math.round(line.unitPrice*100)){
     throw new ConflictException(`Price mismatch for variant ${line.variantId}. Sale not accepted; reconcile payment and refresh catalog before retry.`);
    }
    const balance=await tx.stockBalance.upsert({where:{locationId_variantId:{locationId:device.locationId,variantId:line.variantId}},create:{locationId:device.locationId,variantId:line.variantId},update:{}});
    balances.push({...balance});

const syncPosition=await inventoryPosition(tx,balance);

    const authorizedOfflineCredit=
     offlineAuthorization?line.quantity:0;

    const syncAvailable=
     syncPosition.physicalAvailable-
     syncPosition.protectedUnits+
     authorizedOfflineCredit;

    if(
     !syncPosition.integrityValid||
     (!offlineAuthorization&&!syncPosition.tradeEligible)||
     (
      offlineAuthorization&&
      balance.reservedOffline<line.quantity
     )||
     syncAvailable<line.quantity
    ){
     if(offlineAuthorization){
      throw new ConflictException(
       'Reserved offline stock requires reconciliation'
      );
     }
     conflictReason=`Insufficient sellable branch stock for variant ${line.variantId}`;
     break;
    }
   }
   const sale=await tx.posSale.create({data:{deviceId:dto.deviceId,localSaleId:dto.localSaleId,payloadHash,locationId:device.locationId,shiftId:dto.shiftId,cashierId:shift.cashierId,status:conflictReason?'STOCK_CONFLICT':'ACCEPTED',conflictReason,soldAt:new Date(dto.soldAt),total:new Prisma.Decimal(expectedTotal).div(100),lines:{create:await Promise.all(dto.lines.map(async l=>{
    const costEvidence=await tx.productVariant.findUnique({
     where:{id:l.variantId},
     select:{cost:true}
    });

    return {
     variantId:l.variantId,
     quantity:l.quantity,
     unitPrice:money(l.unitPrice),
     unitCostAtSale:conflictReason
      ?null
      :offlineAuthorization
       ?offlineAuthorization.allocations.find(
         allocation=>allocation.variantId===l.variantId
        )?.authorizedCost??null
       :costEvidence?.cost??null
    };
   }))},tenders:{create:dto.tenders.map(t=>({type:t.type,amount:money(t.amount),reference:t.reference}))}}});
   if(!conflictReason && dto.customerId){
    const customer=await tx.retailCustomer.findUnique({where:{id:dto.customerId},select:{id:true}});
    if(!customer)throw new BadRequestException('Selected customer no longer exists');
    await tx.saleCustomerLink.create({data:{saleId:sale.id,customerId:dto.customerId,linkedById:u.id}});
    const rate=pointsPer100();
    if(rate>0){
     const points=Math.floor(expectedTotal/10000)*rate;
     if(points>0)await tx.loyaltyLedgerEntry.create({data:{customerId:dto.customerId,saleId:sale.id,points,reason:'SALE_EARN'}});
    }
   }
   if(!conflictReason){
    for(const line of dto.lines){
     const balance=balances.find(b=>b.variantId===line.variantId)!;

     if(offlineAuthorization){
      const allocation=
       offlineAuthorization.allocations.find(
        item=>item.variantId===line.variantId
       )!;

      if(balance.reservedOffline<line.quantity){
       throw new ConflictException(
        'Offline reserved quantity missing'
       );
      }

      await tx.posOfflineAllocation.update({
       where:{id:allocation.id},
       data:{
        consumedQty:{increment:line.quantity}
       }
      });
     }

     await tx.stockBalance.update({
      where:{id:balance.id},
      data:{
       onHand:{decrement:line.quantity},
       ...(offlineAuthorization?{
        reservedOffline:{
         decrement:line.quantity
        }
       }:{}),
       version:{increment:1}
      }
     });

     await tx.stockMovement.create({data:{locationId:device.locationId,variantId:line.variantId,type:'SALE',quantityDelta:-line.quantity,referenceType:'POS_SALE',referenceId:sale.id,idempotencyKey:`pos:${sale.id}:${line.variantId}`,actorId:shift.cashierId}});
    }
   }

   if(offlineAuthorization&&!conflictReason){
    await tx.posOfflineTransaction.create({
     data:{
      authorizationId:offlineAuthorization.id,
      deviceId:dto.deviceId,
      localSaleId:dto.localSaleId,
      saleId:sale.id,
      sequence:dto.offlineSequence!,
      soldAt:new Date(dto.soldAt),
      payloadHash,
      payload:JSON.parse(JSON.stringify(salePayload)),
      cashTotal:new Prisma.Decimal(expectedTotal).div(100),
      status:'ACCEPTED',
      acceptedAt:new Date()
     }
    });
    // R10_3D25_ATOMIC_EXCEPTION_RESOLUTION

    await tx.posOfflineException.updateMany({
     where:{
      authorizationId:dto.offlineAuthorizationId!,
      localSaleId:dto.localSaleId,
      payloadHash,
      status:'OPEN'
     },
     data:{
      status:'RESOLVED',
      resolvedAt:new Date(),
      resolvedById:u.id,
      acceptedSaleId:sale.id,
      resolutionNote:
       'Resolved within authoritative sale transaction'
     }
    });

    // R10_3D25_ATOMIC_EXCEPTION_RESOLUTION

    await tx.posOfflineException.updateMany({
     where:{
      authorizationId:dto.offlineAuthorizationId!,
      localSaleId:dto.localSaleId,
      payloadHash,
      status:'OPEN'
     },
     data:{
      status:'RESOLVED',
      resolvedAt:new Date(),
      resolvedById:u.id,
      acceptedSaleId:sale.id,
      resolutionNote:
       'Resolved within authoritative sale transaction'
     }
    });

   }

   await tx.auditLog.create({data:{actorId:u.id,action:conflictReason?'POS_STOCK_CONFLICT':'POS_SALE_SYNC',entityType:'PosSale',entityId:sale.id,after:{status:sale.status,deviceId:dto.deviceId,localSaleId:dto.localSaleId}}});
   return {id:sale.id,localSaleId:sale.localSaleId,status:sale.status,conflictReason:sale.conflictReason,duplicate:false};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:15000}));
 }
 // R10_3D23B_TRANSACTIONAL_RETURN
async returnSale(dto:ReturnDto,u:Principal){
  // R10_3D23B_RESERVED_IDENTITY
  if(dto.idempotencyKey.startsWith('exchange:')){
   throw new BadRequestException(
    'Reserved exchange transaction identity'
   );
  }

  return this.db.$transaction(
   tx=>this.returnSaleInTransaction(dto,u,tx),
   {
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   }
  );
 }

 private async returnSaleInTransaction(
  dto:ReturnDto,
  u:Principal,
  tx:Prisma.TransactionClient
 ){
  // R10_3D23B_CHAINED_EXCHANGE_GUARD
  const replacementExchange=await tx.posExchange.findUnique({
   where:{replacementSaleId:dto.saleId},
   select:{id:true}
  });

  // R10_3D23B_CHAINED_EXCHANGE_INTEGRITY
  if(replacementExchange){

   if(
    !u.roles.includes('SUPER_ADMIN')&&
    !u.roles.includes('BRANCH_MANAGER')
   ){
    throw new ForbiddenException('Manager access required');
   }

   const previous=await tx.posExchange.findUnique({
    where:{id:replacementExchange.id},
    include:{
     return:{
      include:{
       lines:true,
       settlements:true
      }
     },
     replacementSale:{
      include:{tenders:true}
     }
    }
   });

   if(!previous){
    throw new ConflictException('Exchange lineage missing');
   }

   this.branchAccess(u,previous.replacementSale.locationId);

   const replacement=previous.replacementSale;

   const cents=(value:Prisma.Decimal)=>
    Math.round(value.toNumber()*100);

   const grossReturn=previous.return.lines.reduce(
    (sum,line)=>sum+cents(line.refundAmount),0
   );

   const creditTenders=replacement.tenders.filter(
    tender=>tender.type==='EXCHANGE_CREDIT'
   );

   const credit=creditTenders.reduce(
    (sum,tender)=>sum+cents(tender.amount),0
   );

   const total=cents(replacement.total);

   const physical=replacement.tenders.filter(
    tender=>tender.type!=='EXCHANGE_CREDIT'
   ).reduce(
    (sum,tender)=>sum+cents(tender.amount),0
   );

   const settled=previous.return.settlements.reduce(
    (sum,settlement)=>sum+cents(settlement.amount),0
   );

   if(
    replacement.status!=='ACCEPTED'||
    previous.return.status!=='APPROVED'||
    previous.return.locationId!==replacement.locationId||
    previous.return.saleId===replacement.id||
    ![grossReturn,credit,total,physical,settled].every(
     value=>Number.isSafeInteger(value)&&value>=0
    )||
    credit!==Math.min(grossReturn,total)||
    physical+credit!==total||
    settled>grossReturn-credit||
    creditTenders.length!==(credit>0?1:0)||
    creditTenders.some(
     tender=>tender.reference!==previous.returnId
    )||
    replacement.tenders.some(
     tender=>cents(tender.amount)<=0
    )
   ){
    throw new ConflictException(
     'Previous exchange accounting requires HQ reconciliation'
    );
   }

   const centralAttempt=await tx.posExchangeAttempt.findUnique({
    where:{id:previous.idempotencyKey}
   });

   if(
    !centralAttempt||
    centralAttempt.status!=='ACCEPTED'||
    centralAttempt.locationId!==replacement.locationId||
    centralAttempt.originalSaleId!==previous.return.saleId||
    centralAttempt.shiftId!==replacement.shiftId||
    centralAttempt.deviceId!==replacement.deviceId
   ){
    throw new ConflictException(
     'Previous exchange acceptance cannot be verified'
    );
   }
  }

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager access required');
  }

  if(
   !Array.isArray(dto.lines)||
   !dto.lines.length||
   dto.lines.some(line=>
    !Number.isSafeInteger(line.quantity)||
    line.quantity<=0
   )
  ){
   throw new BadRequestException('Invalid return quantities');
  }

  if(new Set(dto.lines.map(x=>x.variantId)).size!==dto.lines.length){
   throw new BadRequestException('Duplicate return variants');
  }
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pos-return:${dto.saleId}`}))`;
   const existing = await tx.posReturn.findUnique({
    where: { idempotencyKey: dto.idempotencyKey },
    include: { lines: true }
   });

   if (existing) {
    this.branchAccess(u, existing.locationId);

    if (existing.saleId !== dto.saleId) {
     throw new ConflictException('Return key already used');
    }

    const requestedLines = [...dto.lines]
      .map(line => ({
       variantId: line.variantId,
       quantity: line.quantity,
       quarantined: line.quarantined === true
      }))
      .sort((a, b) => a.variantId.localeCompare(b.variantId));

     const storedLines = existing.lines
      .map(line => ({
       variantId: line.variantId,
       quantity: line.quantity,
       quarantined: line.quarantined
      }))
      .sort((a, b) => a.variantId.localeCompare(b.variantId));

     const sameLines =
      requestedLines.length === storedLines.length &&
      requestedLines.every((line, index) =>
       line.variantId === storedLines[index].variantId &&
       line.quantity === storedLines[index].quantity &&
       line.quarantined === storedLines[index].quarantined
      );

     if (existing.reason !== dto.reason || !sameLines) {
      throw new ConflictException(
       'Idempotency key already used with a different return payload'
      );
     }

     return existing;
   }

   const sale = await tx.posSale.findUnique({
    where: { id: dto.saleId },
    include: {
     lines: true,
     returns: { include: { lines: true } }
    }
   });

   if (!sale || sale.status !== 'ACCEPTED') {
    throw new BadRequestException('Accepted original sale required');
   }

   this.branchAccess(u, sale.locationId);
   // CLEARANCE_RETURN_ALLOCATION_V1
   // Use immutable original clearance allocations, never current campaigns.
   const clearance=await tx.posClearanceAllocation.findMany({
    where:{saleId:sale.id}
   });

   const redemption=await tx.promotionRedemption.findFirst({
    where:{saleId:sale.id}
   });

   if(clearance.length>0&&redemption){
    throw new ConflictException(
     'Mixed promotion and clearance discounts require manual review'
    );
   }

   const cents=(value:Prisma.Decimal)=>
    value.mul(100)
     .toDecimalPlaces(0,Prisma.Decimal.ROUND_HALF_UP)
     .toNumber();

   const lineNet=new Map<string,number>();

   // R11_D2B_NET_REFUND_ENTITLEMENT
   // Use immutable accepted financial allocations.
   // Never recalculate using current campaign prices.

   const manualFinancials=
    await validateManualDiscountFinancials(
     tx,
     sale,
     sale.lines
    );

   if(manualFinancials){

    for(const [variantId,net] of manualFinancials.nets){
     lineNet.set(variantId,net);
    }

   }
   else if(clearance.length>0){
    const allocations=new Map(
     clearance.map(a=>[a.saleLineId,a])
    );

    if(allocations.size!==clearance.length){
     throw new ConflictException(
      'Duplicate clearance allocations require review'
     );
    }

    for(const sold of sale.lines){
     const allocation=allocations.get(sold.id);

     const gross=cents(sold.unitPrice)*sold.quantity;

     if(!Number.isSafeInteger(gross)||gross<0){
      throw new ConflictException('Invalid original sale amount');
     }

     if(!allocation){
      // Non-clearance lines retain their original catalog value.
      lineNet.set(sold.variantId,gross);
      continue;
     }

     const allocatedGross=cents(allocation.grossAmount);
     const allocatedDiscount=cents(allocation.discountAmount);
     const allocatedNet=cents(allocation.netAmount);

     if(
      allocation.saleId!==sale.id||
      allocation.variantId!==sold.variantId||
      allocation.quantity!==sold.quantity||
      allocatedGross!==gross||
      allocatedDiscount<0||
      allocatedNet<0||
      allocatedGross!==allocatedDiscount+allocatedNet
     ){
      throw new ConflictException(
       'Original clearance allocation inconsistent; manual review required'
      );
     }

     lineNet.set(sold.variantId,allocatedNet);
    }

    if(clearance.some(a=>
      !sale.lines.some(l=>l.id===a.saleLineId)
    )){
     throw new ConflictException(
      'Orphan clearance allocation requires review'
     );
    }

    const calculatedTotal=[...lineNet.values()]
     .reduce((sum,value)=>sum+value,0);

    if(
     !Number.isSafeInteger(calculatedTotal)||
     calculatedTotal!==cents(sale.total)
    ){
     throw new ConflictException(
      'Clearance allocation total does not match original payment'
     );
    }
   }
   else{
    // Preserve existing promotion and standard-sale refund behavior.
    const discountCents=redemption
     ?cents(redemption.discountAmount)
     :0;

    const originalNets=discountedLineNets(
     sale.lines,discountCents
    );

    for(const [variantId,net] of originalNets){
     lineNet.set(variantId,net);
    }
   }
   const records=[];
   for(const line of [...dto.lines].sort((a,b)=>a.variantId.localeCompare(b.variantId))){
    const sold=sale.lines.find(l=>l.variantId===line.variantId);
    if(!sold)throw new BadRequestException('Variant not in original sale');
    const previouslyReturned=sale.returns.flatMap(r=>r.lines).filter(l=>l.variantId===line.variantId).reduce((n,l)=>n+l.quantity,0);
    if(line.quantity>sold.quantity-previouslyReturned)throw new ConflictException('Return exceeds unreturned quantity');
    const net=lineNet.get(line.variantId);
    if(net===undefined)throw new ConflictException('Missing line discount allocation');
    if(
     !Number.isSafeInteger(net)||
     net<0||
     sold.quantity<=0
    ){
     throw new ConflictException('Invalid refundable line amount');
    }

    // Cumulative rounding prevents over-refunds and ensures that
    // multiple partial returns equal the exact original net line value.
    const cumulative=(qty:number)=>
     Number(
      BigInt(net)*BigInt(qty)/BigInt(sold.quantity)
     );

    const refundCents=
     cumulative(previouslyReturned+line.quantity)-
     cumulative(previouslyReturned);

    if(
     !Number.isSafeInteger(refundCents)||
     refundCents<0
    ){
     throw new ConflictException('Invalid calculated refund');
    }

    records.push({
     variantId:line.variantId,
     quantity:line.quantity,
     quarantined:line.quarantined===true,
     refundAmount:new Prisma.Decimal(refundCents).div(100)
    });
   }
   const ret=await tx.posReturn.create({data:{saleId:sale.id,locationId:sale.locationId,idempotencyKey:dto.idempotencyKey,reason:dto.reason,approvedById:u.id,lines:{create:records}},include:{lines:true}});
   for(const line of records){
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${sale.locationId+':'+line.variantId}))`;
    await tx.stockBalance.upsert({where:{locationId_variantId:{locationId:sale.locationId,variantId:line.variantId}},create:{locationId:sale.locationId,variantId:line.variantId,onHand:line.quantity,quarantined:line.quarantined?line.quantity:0},update:{onHand:{increment:line.quantity},...(line.quarantined?{quarantined:{increment:line.quantity}}:{}),version:{increment:1}}});
    await tx.stockMovement.create({data:{locationId:sale.locationId,variantId:line.variantId,type:'SALE_RETURN',quantityDelta:line.quantity,referenceType:'POS_RETURN',referenceId:ret.id,idempotencyKey:`pos-return:${ret.id}:${line.variantId}`,actorId:u.id}});
   }
   // R10_3D23B_PRECISE_LOYALTY_REVERSAL
   const linked=await tx.saleCustomerLink.findUnique({
    where:{saleId:sale.id}
   });

   if(linked){

    const awards=await tx.loyaltyLedgerEntry.findMany({
     where:{
      saleId:sale.id,
      reason:'SALE_EARN'
     }
    });

    if(awards.length>1){
     throw new ConflictException(
      'Duplicate loyalty awards require reconciliation'
     );
    }

    const earned=awards[0];

    if(earned){

     if(
      earned.customerId!==linked.customerId||
      !Number.isSafeInteger(earned.points)||
      earned.points<=0
     ){
      throw new ConflictException(
       'Original loyalty award integrity failure'
      );
     }

     const cents=(value:Prisma.Decimal)=>
      Math.round(value.toNumber()*100);

     const returnedBefore=sale.returns
      .flatMap(r=>r.lines)
      .reduce(
       (sum,line)=>sum+cents(line.refundAmount),0
      );

     const returnedNow=records.reduce(
      (sum,line)=>sum+cents(line.refundAmount),0
     );

     const total=cents(sale.total);

     if(
      ![returnedBefore,returnedNow,total].every(
       value=>Number.isSafeInteger(value)&&value>=0
      )||
      total<=0||
      returnedBefore+returnedNow>total
     ){
      throw new ConflictException(
       'Invalid cumulative loyalty return value'
      );
     }

     const proportional=(amount:number)=>
      new Prisma.Decimal(earned.points)
       .mul(amount)
       .div(total)
       .floor()
       .toNumber();

     const before=proportional(returnedBefore);

     const after=proportional(
      returnedBefore+returnedNow
     );

     const reverse=after-before;

     if(
      !Number.isSafeInteger(reverse)||
      reverse<0||
      after>earned.points
     ){
      throw new ConflictException(
       'Invalid loyalty reversal allocation'
      );
     }

     if(reverse>0){

      await tx.loyaltyLedgerEntry.create({
       data:{
        customerId:linked.customerId,
        returnId:ret.id,
        points:-reverse,
        reason:'RETURN_REVERSAL'
       }
      });
     }
    }
   }

await tx.auditLog.create({data:{actorId:u.id,action:'POS_RETURN_APPROVED',entityType:'PosReturn',entityId:ret.id,after:{saleId:sale.id,reason:dto.reason,lines:records.map(x=>({variantId:x.variantId,quantity:x.quantity,quarantined:x.quarantined,refundAmount:x.refundAmount.toString()}))}}});
   return ret;
 }
 async clearanceSaleStatus(
  deviceId:string,
  localSaleId:string,
  u:Principal
 ){
  const uuid=
   /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(deviceId)||!uuid.test(localSaleId)){
   throw new BadRequestException('Valid UUIDs required');
  }

  const device=await this.db.posDevice.findUnique({
   where:{id:deviceId}
  });

  if(!device){
   throw new NotFoundException('POS device not found');
  }

  this.branchAccess(u,device.locationId);

  const sale=await this.db.posSale.findUnique({
   where:{
    deviceId_localSaleId:{
     deviceId,
     localSaleId
    }
   },
   include:{
    lines:true,
    tenders:true
   }
  });

  if(!sale){
   return {
    found:false,
    deviceId,
    localSaleId,
    paymentState:'UNKNOWN',
    action:
     'Sale not found. Do not collect payment again '+
     'until the original attempt is reconciled.'
   };
  }

  if(sale.locationId!==device.locationId){
   throw new ConflictException(
    'Sale location and device location mismatch'
   );
  }

  if(
   sale.cashierId!==u.id&&
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Not shift owner');
  }

  const allocations=await this.db.posClearanceAllocation.findMany({
   where:{saleId:sale.id},
   include:{
    campaign:{
     select:{
      id:true,
      code:true,
      title:true
     }
    }
   }
  });

  const cents=(value:Prisma.Decimal)=>
   value.mul(100)
    .toDecimalPlaces(0,Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();

  const fmt=(value:number)=>(value/100).toFixed(2);

  const allocationMap=new Map(
   allocations.map(a=>[a.saleLineId,a])
  );

  // R11_D2B_AUTHORITATIVE_DISCOUNT_RECOVERY

  const manualFinancials=
   await validateManualDiscountFinancials(
    this.db,
    sale,
    sale.lines
   );

  const lines=sale.lines.map(line=>{
   const allocation=allocationMap.get(line.id);
   const gross=cents(line.unitPrice)*line.quantity;

   const clearanceDiscount=allocation
    ?cents(allocation.discountAmount)
    :0;

   const manualDiscount=
    manualFinancials?.details.get(line.id)?.manualCents??0;

   const discount=clearanceDiscount+manualDiscount;

   const net=gross-discount;

   return {
    saleLineId:line.id,
    variantId:line.variantId,
    quantity:line.quantity,
    catalogUnitPrice:line.unitPrice.toString(),
    gross:fmt(gross),
    clearanceDiscount:fmt(clearanceDiscount),
    manualDiscount:fmt(manualDiscount),
    discount:fmt(discount),
    net:fmt(net),
    clearanceCampaign:allocation?{
     id:allocation.campaign.id,
     code:allocation.campaign.code,
     title:allocation.campaign.title
    }:null
   };
  });

  const subtotal=lines.reduce(
   (sum,line)=>sum+Math.round(Number(line.gross)*100),
   0
  );

  const clearanceDiscount=allocations.reduce(
   (sum,a)=>sum+cents(a.discountAmount),
   0
  );

  const manualDiscount=
   manualFinancials?.manualCents??0;

  const discount=clearanceDiscount+manualDiscount;

  const net=lines.reduce(
   (sum,line)=>sum+Math.round(Number(line.net)*100),
   0
  );

  const total=cents(sale.total);

  const tenderTotal=sale.tenders.reduce(
   (sum,t)=>sum+cents(t.amount),
   0
  );

  const hasClearance=allocations.length>0||manualFinancials!==null;

  const allocationValid=
   hasClearance&&
   allocationMap.size===allocations.length&&
   allocations.every(a=>
    sale.lines.some(l=>
     l.id===a.saleLineId&&
     l.variantId===a.variantId&&
     l.quantity===a.quantity&&
     cents(a.grossAmount)===
      cents(l.unitPrice)*l.quantity&&
     cents(a.grossAmount)===
      cents(a.discountAmount)+cents(a.netAmount)
    )
   )&&
   subtotal-discount===net&&
   net===total&&
   tenderTotal===total;

  if(!hasClearance){
   return {
    found:true,
    clearanceSale:false,
    id:sale.id,
    localSaleId:sale.localSaleId,
    status:sale.status,
    action:
     'This sale has no clearance allocation. '+
     'Use the appropriate standard sale recovery workflow.'
   };
  }

  return {
   found:true,
   clearanceSale:true,
   id:sale.id,
   deviceId,
   localSaleId:sale.localSaleId,
   locationId:sale.locationId,
   shiftId:sale.shiftId,
   status:sale.status,
   soldAt:sale.soldAt,
   currency:'PKR',
   receipt:{
    subtotal:fmt(subtotal),
    clearanceDiscount:fmt(clearanceDiscount),
    manualDiscount:fmt(manualDiscount),
    discount:fmt(discount),
    total:sale.total.toString(),
    lines,
    tenders:sale.tenders.map(t=>({
     type:t.type,
     amount:t.amount.toString(),
     reference:t.reference
    }))
   },
   integrity:{
    allocationValid,
    tenderMatchesTotal:tenderTotal===total,
    netMatchesTotal:net===total
   },
   paymentState:
    sale.status==='ACCEPTED'&&allocationValid
     ?'SALE_RECORDED'
     :'REVIEW_REQUIRED',
   action:
    sale.status==='ACCEPTED'&&allocationValid
     ?'Sale recorded. Do not charge again. Use receipt details.'
     :'Manager review required. Do not collect payment again.',
   checkoutMode:'ONLINE_ONLY',
   offlineReplayAllowed:false
  };
 }
 async discountedSaleStatus(deviceId:string,localSaleId:string,u:Principal){
  if(!/^[0-9a-fA-F-]{36}$/.test(deviceId)||!/^[0-9a-fA-F-]{36}$/.test(localSaleId))throw new BadRequestException('Valid UUIDs required');
  const device=await this.db.posDevice.findUniqueOrThrow({where:{id:deviceId}});
  this.branchAccess(u,device.locationId);
  const sale=await this.db.posSale.findUnique({where:{deviceId_localSaleId:{deviceId,localSaleId}}});
  if(!sale)return {found:false,deviceId,localSaleId,action:'Check connectivity and retry identical checkout payload with same localSaleId; do not charge again.'};
  const redemption = await this.db.promotionRedemption.findFirst({
    where: { saleId: sale.id }
  });

  const promotion = redemption
    ? await this.db.retailPromotion.findUnique({
      where: { id: redemption.promotionId },
      select: { code: true }
     })
    : null;
  return {found:true,id:sale.id,localSaleId:sale.localSaleId,status:sale.status,total:sale.total.toString(),
   promotionCode: promotion?.code ?? null,discount:redemption?.discountAmount.toString()??'0.00',
   action:'Do not resubmit payment. Retrieve receipt using accepted sale details.'};
 }
  async shiftSummary(id:string,u:Principal){
    const shift=await this.db.posShift.findUniqueOrThrow({where:{id}});
    this.branchAccess(u,shift.locationId);
    if (
      shift.cashierId !== u.id &&
      !u.roles.includes('SUPER_ADMIN') &&
      !u.roles.includes('BRANCH_MANAGER')
    ) {
      throw new ForbiddenException('Not shift owner');
    }
    if(shift.status==='CLOSED'){
      const snapshot=await this.db.posShiftClosingSnapshot.findUnique({where:{shiftId:id}});
      if(!snapshot)throw new ConflictException('Closed legacy shift has no verified closing snapshot; manual review required');
      const lateSales=await this.db.posSale.findMany({
        where:{shiftId:id,status:'ACCEPTED',syncedAt:{gt:snapshot.closedAt}},
        select:{id:true,syncedAt:true,tenders:{select:{type:true,amount:true}}}
      });
      const lateTender=(type:PosTenderType)=>lateSales.flatMap(s=>s.tenders)
        .filter(t=>t.type===type).reduce((sum,t)=>sum+Math.round(t.amount.toNumber()*100),0);
      return {
        shiftId:id,status:shift.status,snapshotVerified:true,closedAt:snapshot.closedAt,
        openingCash:snapshot.openingCash,closingCash:snapshot.countedCash,
        acceptedSales:snapshot.acceptedSales,conflictedSales:snapshot.conflictedSales,
        cashSales:snapshot.cashSales,cardSales:snapshot.cardSales,otherSales:snapshot.otherSales,
        exchangeCredit:snapshot.exchangeCredit,
        drawerAdjustment:snapshot.drawerAdjustment,approvedMovements:snapshot.approvedMovements,
        expectedCash:snapshot.expectedCash,variance:snapshot.variance,
        lateSync:{acceptedSales:lateSales.length,cashSales:(lateTender('CASH')/100).toFixed(2),
          cardSales:(lateTender('CARD')/100).toFixed(2),
          otherSales:(lateTender('OTHER')/100).toFixed(2),
          exchangeCredit:(lateTender('EXCHANGE_CREDIT')/100).toFixed(2),
          note:'Late-sync sales are excluded from immutable closing totals.'}
      };
    }
    const sales=await this.db.posSale.findMany({where:{shiftId:id},include:{tenders:true}});
    const accepted=sales.filter(s=>s.status==='ACCEPTED');
    const total=(type:PosTenderType)=>accepted.flatMap(s=>s.tenders)
      .filter(t=>t.type===type).reduce((sum,t)=>sum+Math.round(t.amount.toNumber()*100),0);
    const movements=await this.db.drawerMovement.findMany({where:{shiftId:id,status:'APPROVED'}});
    const adjustment=movements.reduce((sum,m)=>sum+(m.type==='CASH_IN'?1:-1)*Math.round(m.amount.toNumber()*100),0);
    const expected=Math.round(shift.openingCash.toNumber()*100)+total('CASH')+adjustment;
    return {shiftId:id,status:shift.status,snapshotVerified:false,openingCash:shift.openingCash,
      closingCash:shift.closingCash,acceptedSales:accepted.length,conflictedSales:sales.length-accepted.length,
      cashSales:(total('CASH')/100).toFixed(2),cardSales:(total('CARD')/100).toFixed(2),
      // R10_3D23B_SHIFT_ACCOUNTING
      otherSales:(total('OTHER')/100).toFixed(2),
      exchangeCredit:(total('EXCHANGE_CREDIT')/100).toFixed(2),
      drawerAdjustment:(adjustment/100).toFixed(2),
      expectedCash:(expected/100).toFixed(2),variance:null};
  }
 async deviceStatus(deviceId:string,u:Principal){
  const device=await this.db.posDevice.findUniqueOrThrow({where:{id:deviceId},include:{location:{select:{name:true,code:true,active:true}}}});
  this.branchAccess(u,device.locationId);
  const shift=await this.db.posShift.findFirst({where:{deviceId,status:'OPEN'},orderBy:{openedAt:'desc'},select:{id:true,openedAt:true,cashierId:true,openingCash:true}});
  return {id:device.id,code:device.code,active:device.active,locationId:device.locationId,location:device.location,openShift:shift};
 }
 async offlineSaleStatus(deviceId:string,localSaleId:string,u:Principal){
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if(!uuid.test(deviceId)||!uuid.test(localSaleId)){
   throw new BadRequestException('Valid device and local sale UUIDs required');
  }

  const device=await this.db.posDevice.findUniqueOrThrow({
   where:{id:deviceId}
  });
  this.branchAccess(u,device.locationId);

  const sale=await this.db.posSale.findUnique({
   where:{deviceId_localSaleId:{deviceId,localSaleId}},
   select:{
    id:true,
    localSaleId:true,
    status:true,
    conflictReason:true
   }
  });

  if(!sale){
   return {found:false,deviceId,localSaleId};
  }

  return {
   found:true,
   id:sale.id,
   localSaleId:sale.localSaleId,
   status:sale.status,
   conflictReason:sale.conflictReason
  };
 }
  // R10_3D24C_REFUND_STATUS
 async refundSettlementStatus(key:string,u:Principal){

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Manager authorization required'
   );
  }

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)){
   throw new BadRequestException(
    'Invalid settlement identity'
   );
  }

  const settlement=await this.db.posRefundSettlement.findUnique({
   where:{idempotencyKey:key},
   include:{
    return:{
     select:{locationId:true,status:true}
    }
   }
  });

  // R10_3D24C_AUTHORITATIVE_REFUND_STATUS
  const attempt=await this.db.posRefundAttempt.findUnique({
   where:{id:key}
  });

  if(attempt){
   this.branchAccess(u,attempt.locationId);
  }

  if(!settlement){

   if(!attempt){
    return {
     found:false,
     status:'NOT_FOUND',
     idempotencyKey:key
    };
   }

   if(attempt.status==='ACCEPTED'){
    throw new ConflictException(
     'Accepted refund has no linked settlement'
    );
   }

   const payload=
    attempt.payload as unknown as RegisterPosRefundDto;

   if(
    payload.idempotencyKey!==attempt.id||
    payload.returnId!==attempt.returnId||
    payload.locationId!==attempt.locationId||
    payload.deviceId!==attempt.deviceId||
    payload.shiftId!==attempt.shiftId||
    payload.method!==attempt.method||
    Math.round(payload.amount*100)!==
     Math.round(attempt.amount.toNumber()*100)||
    this.refundPayloadHash(payload)!==attempt.payloadHash
   ){
    throw new ConflictException(
     'Central refund payload integrity failed'
    );
   }

    // R10_3D24C_REFUND_CONFIRMATION_DISCOVERY

    const pendingInvestigation=
     await this.db.posPaymentReconciliation.findFirst({
      where:{
       refundAttemptId:key,
       status:'PENDING'
      },
      select:{id:true}
     });

    const abandonedExecution=
     await this.db.posPaymentReconciliation.findFirst({
      where:{
       refundAttemptId:key,
       kind:'REFUND_PAYOUT',
       proposedOutcome:'NOT_PAID',
       executionAbandoned:true
      },
      select:{id:true}
     });

    return {
     found:true,
     status:attempt.status,
     investigationPending:!!pendingInvestigation,
     executionAbandoned:!!abandonedExecution,
     canConfirmPayment:
      attempt.status==='PAYMENT_AUTHORIZED'&&
      attempt.paymentState==='UNKNOWN'&&
      !!attempt.authorizedAt&&
      attempt.authorizedById===u.id&&
      !pendingInvestigation&&
      !abandonedExecution,
    paymentState:attempt.paymentState,
    idempotencyKey:attempt.id,
    returnId:attempt.returnId,
    locationId:attempt.locationId,
    deviceId:attempt.deviceId,
    shiftId:attempt.shiftId,
    amount:attempt.amount.toString(),
    method:attempt.method,
    payload,
    registeredAt:attempt.createdAt,
    resolutionReason:attempt.resolutionReason,
    evidenceReference:attempt.evidenceReference,
    authorizedById:attempt.authorizedById,
    authorizedAt:attempt.authorizedAt,
    confirmedById:attempt.confirmedById,
    confirmedAt:attempt.confirmedAt,
    resolvedById:attempt.resolvedById,
    resolvedAt:attempt.resolvedAt,
    paymentAuthorized:false
   };
  }

  if(attempt){
   if(
    attempt.status!=='ACCEPTED'||
    attempt.paymentState!=='CONFIRMED'||
    attempt.settlementId!==settlement.id||
    attempt.returnId!==settlement.returnId||
    attempt.locationId!==settlement.return.locationId||
    attempt.method!==settlement.method||
    !attempt.amount.equals(settlement.amount)||
    (
     settlement.method==='CASH'&&
     settlement.payoutShiftId!==attempt.shiftId
    )
   ){
    throw new ConflictException(
     'Refund settlement and central attempt do not match'
    );
   }
  }

  this.branchAccess(u,settlement.return.locationId);

  if(settlement.return.status!=='APPROVED'){
   throw new ConflictException(
    'Settlement requires return reconciliation'
   );
  }

  if(settlement.method==='CASH'){

   const movements=await this.db.drawerMovement.findMany({
    where:{
     externalReference:`POS_REFUND:${settlement.id}`
    },
    take:2
   });

   if(
    movements.length!==1||
    movements[0].status!=='APPROVED'||
    movements[0].type!=='CASH_REFUND'||
    movements[0].shiftId!==settlement.payoutShiftId||
    movements[0].locationId!==settlement.return.locationId||
    !movements[0].amount.equals(settlement.amount)
   ){
    throw new ConflictException(
     'Refund drawer movement requires reconciliation'
    );
   }
  }

  const {return:parent,...record}=settlement;

  return {
   ...record,
   found:true,
   status:'ACCEPTED',
   locationId:parent.locationId,
   integrityVerified:true,
   centralAttemptVerified:!!attempt,
   paymentState:attempt?.paymentState??null,
   deviceId:attempt?.deviceId??null,
   shiftId:attempt?.shiftId??settlement.payoutShiftId,
   verifiedAt:new Date().toISOString()
  };
 }

// R10_3D24C_CENTRAL_REFUND_DISCOVERY
 async pendingRefundAttempts(
  locationId:string,
  u:Principal
 ){

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Manager authorization required'
   );
  }

  if(
   typeof locationId!=='string'||
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId)
  ){
   throw new BadRequestException(
    'Valid branch identity required'
   );
  }

  this.branchAccess(u,locationId);

  const attempts=await this.db.posRefundAttempt.findMany({
   where:{
    locationId,
    status:{
     notIn:['ACCEPTED','RESOLVED_NO_PAYMENT']
    }
   },
   orderBy:{createdAt:'asc'},
   take:201,
   select:{
    id:true,
    returnId:true,
    locationId:true,
    deviceId:true,
    shiftId:true,
    amount:true,
    method:true,
    status:true,
    paymentState:true,
    registeredById:true,
    createdAt:true,
    updatedAt:true
   }
  });

  const records=attempts.slice(0,200).map(a=>({
   ...a,
   idempotencyKey:a.id,
   amount:a.amount.toString(),
   requiresReconciliation:
    a.status==='PAYMENT_AUTHORIZED',
   canResume:
    a.status==='PAID'&&
    a.paymentState==='CONFIRMED',
   canCancel:
    u.roles.includes('SUPER_ADMIN')&&
    a.status==='REGISTERED'&&
    a.paymentState==='UNCONFIRMED',
   paymentAuthorized:false
  }));

  return {
   locationId,
   records,
   truncated:attempts.length>200,
   returnedCount:records.length,
   fetchedAt:new Date().toISOString()
  };
 }

// R10_3D24C_CENTRAL_REGISTRATION
 private refundPayloadHash(dto:RegisterPosRefundDto){
  return hash({
   idempotencyKey:dto.idempotencyKey,
   returnId:dto.returnId,
   locationId:dto.locationId,
   deviceId:dto.deviceId,
   shiftId:dto.shiftId,
   method:dto.method,
   amountCents:Math.round(dto.amount*100),
   payoutShiftId:dto.payoutShiftId??null,
   reference:dto.reference?.trim()||null
  });
 }

 async registerRefundAttempt(
  dto:RegisterPosRefundDto,
  u:Principal
 ){

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Manager authorization required'
   );
  }

  this.branchAccess(u,dto.locationId);
  this.assertPhysicalTender(dto.method);

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(dto.idempotencyKey)){
   throw new BadRequestException(
    'Invalid refund attempt identity'
   );
  }

  const amountCents=Math.round(dto.amount*100);

  if(
   !Number.isFinite(dto.amount)||
   !Number.isSafeInteger(amountCents)||
   amountCents<=0||
   amountCents>999999999999||
   Math.abs(dto.amount*100-amountCents)>0.000001
  ){
   throw new BadRequestException(
    'Invalid refund amount'
   );
  }

  if(
   dto.method==='CASH'&&
   dto.payoutShiftId!==dto.shiftId
  ){
   throw new BadRequestException(
    'Cash payout shift must match the registered shift'
   );
  }

  if(
   dto.method!=='CASH'&&
   (
    dto.payoutShiftId||
    !dto.reference?.trim()
   )
  ){
   throw new BadRequestException(
    'Non-cash refunds require a payment reference and no cash payout shift'
   );
  }

  const payloadHash=this.refundPayloadHash(dto);

  return withPosTransactionRetry(
   ()=>this.db.$transaction(async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${dto.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-refund-settlement:${dto.returnId}`})
     )
    `;

    const existing=await tx.posRefundAttempt.findUnique({
     where:{id:dto.idempotencyKey}
    });

    if(existing){

     this.branchAccess(u,existing.locationId);

     if(existing.payloadHash!==payloadHash){
      throw new ConflictException(
       'Refund identity reused with different details'
      );
     }

     return {
      idempotencyKey:existing.id,
      status:existing.status,
      paymentState:existing.paymentState,
      duplicate:true
     };
    }

    // R10_3D24_48D_REFUND_CORRECTION_EXCLUSIVITY
    const relatedRefundAttempts=
     await tx.posRefundAttempt.findMany({
      where:{returnId:dto.returnId},
      select:{id:true}
     });

    const activeFinancialCorrection=
     await tx.posFinancialCorrection.findFirst({
      where:{
       refundAttemptId:{
        in:relatedRefundAttempts.map(a=>a.id)
       },
       status:{in:['PENDING','APPROVED']}
      },
      select:{id:true}
     });

    if(activeFinancialCorrection){
     throw new ConflictException(
      'Return has an active financial correction. Additional refund execution is blocked.'
     );
    }

    const settled=await tx.posRefundSettlement.findUnique({
     where:{idempotencyKey:dto.idempotencyKey}
    });

    if(settled){
     throw new ConflictException(
      'Refund identity already belongs to a settlement'
     );
    }

    const device=await tx.posDevice.findUnique({
     where:{id:dto.deviceId}
    });

    if(
     !device||
     !device.active||
     device.locationId!==dto.locationId
    ){
     throw new ConflictException(
      'Active terminal at the refund branch required'
     );
    }

    const shift=await tx.posShift.findUnique({
     where:{id:dto.shiftId}
    });

    if(
     !shift||
     shift.status!=='OPEN'||
     shift.deviceId!==dto.deviceId||
     shift.locationId!==dto.locationId
    ){
     throw new ConflictException(
      'An open matching terminal shift is required'
     );
    }

    const eligibility=
     await this.validateRefundEligibility(
      tx,dto,u,amountCents
     );

    if(eligibility.ret.locationId!==dto.locationId){
     throw new ConflictException(
      'Return branch does not match refund branch'
     );
    }

    const pending=await tx.posRefundAttempt.findFirst({
     where:{
      status:{
       notIn:['ACCEPTED','RESOLVED_NO_PAYMENT']
      },
      OR:[
       {returnId:dto.returnId},
       {deviceId:dto.deviceId}
      ]
     }
    });

    if(pending){
     throw new ConflictException(
      'An unresolved refund attempt already exists'
     );
    }

    const manualMovement=await tx.drawerMovement.findFirst({
     where:{
      locationId:dto.locationId,
      type:'CASH_REFUND',
      status:{in:['PENDING','APPROVED']},
      externalReference:{
       in:[
        dto.returnId,
        `POS_RETURN:${dto.returnId}`
       ]
      }
     }
    });

    if(manualMovement){
     throw new ConflictException(
      'A manual refund movement requires reconciliation'
     );
    }

    const attempt=await tx.posRefundAttempt.create({
     data:{
      id:dto.idempotencyKey,
      returnId:dto.returnId,
      locationId:dto.locationId,
      deviceId:dto.deviceId,
      shiftId:dto.shiftId,
      registeredById:u.id,
      amount:new Prisma.Decimal(
       (amountCents/100).toFixed(2)
      ),
      method:dto.method,
      payload:JSON.parse(JSON.stringify(dto)),
      payloadHash,
      status:'REGISTERED',
      paymentState:'UNCONFIRMED'
     }
    });

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_REFUND_ATTEMPT_REGISTERED',
      entityType:'PosRefundAttempt',
      entityId:attempt.id,
      after:{
       returnId:attempt.returnId,
       locationId:attempt.locationId,
       deviceId:attempt.deviceId,
       shiftId:attempt.shiftId,
       amount:attempt.amount.toString(),
       method:attempt.method,
       status:attempt.status
      }
     }
    });

    return {
     idempotencyKey:attempt.id,
     status:attempt.status,
     paymentState:attempt.paymentState,
     duplicate:false
    };

   },{
    isolationLevel:
     Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   })
  );
 }

// R10_3D24C_STATE_ALIGNMENT
// R10_3D24C_RECOVERY_DEVICE_GUARD
// R10_3D24C_PAYMENT_AUTHORIZATION
 async authorizeRefundPayment(
  key:string,
  u:Principal
 ){

  return this.transitionRefundPayment(
   key,u,'AUTHORIZE'
  );
 }

 // R10_3D24C_PAYMENT_CONFIRMATION
 async confirmRefundPayment(
  key:string,
  u:Principal
 ){

  return this.transitionRefundPayment(
   key,u,'CONFIRM'
  );
 }

 private async transitionRefundPayment(
  key:string,
  u:Principal,
  action:'AUTHORIZE'|'CONFIRM'
 ){

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Manager authorization required'
   );
  }

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)){
   throw new BadRequestException(
    'Invalid refund attempt identity'
   );
  }

  const initial=await this.db.posRefundAttempt.findUnique({
   where:{id:key}
  });

  if(!initial){
   throw new NotFoundException(
    'Registered refund attempt not found'
   );
  }

  this.branchAccess(u,initial.locationId);

  return withPosTransactionRetry(
   ()=>this.db.$transaction(async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${initial.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-refund-settlement:${initial.returnId}`})
     )
    `;

    const attempt=await tx.posRefundAttempt.findUniqueOrThrow({
     where:{id:key}
    });

    this.branchAccess(u,attempt.locationId);

    if(
     attempt.status==='ACCEPTED'||
     attempt.status==='RESOLVED_NO_PAYMENT'
    ){
     throw new ConflictException(
      'Refund attempt is already finalized'
     );
    }

    const payload=
     attempt.payload as unknown as RegisterPosRefundDto;

    if(
     payload.idempotencyKey!==attempt.id||
     payload.returnId!==attempt.returnId||
     payload.locationId!==attempt.locationId||
     payload.deviceId!==attempt.deviceId||
     payload.shiftId!==attempt.shiftId||
     payload.method!==attempt.method||
     Math.round(payload.amount*100)!==
      Math.round(attempt.amount.toNumber()*100)||
     this.refundPayloadHash(payload)!==attempt.payloadHash
    ){
     throw new ConflictException(
      'Refund attempt payload integrity failed'
     );
    }

    const shift=await tx.posShift.findUnique({
     where:{id:attempt.shiftId}
    });

    const device=await tx.posDevice.findUnique({
     where:{id:attempt.deviceId}
    });

    if(
     !shift||
     shift.status!=='OPEN'||
     shift.deviceId!==attempt.deviceId||
     shift.locationId!==attempt.locationId||
     !device||
     (action==='AUTHORIZE'&&!device.active)||
     device.locationId!==attempt.locationId
    ){
     throw new ConflictException(
      'Refund terminal or shift requires reconciliation'
     );
    }

    if(action==='AUTHORIZE'){

     if(
      attempt.status!=='REGISTERED'||
      attempt.paymentState!=='UNCONFIRMED'
     ){
      throw new ConflictException(
       'Payment authorization already issued or unavailable. Do not pay again.'
      );
     }

     await this.validateRefundEligibility(
      tx,payload,u,
      Math.round(attempt.amount.toNumber()*100)
     );

     const manualMovement=await tx.drawerMovement.findFirst({
      where:{
       locationId:attempt.locationId,
       type:'CASH_REFUND',
       status:{in:['PENDING','APPROVED']},
       externalReference:{
        in:[
         attempt.returnId,
         `POS_RETURN:${attempt.returnId}`
        ]
       }
      }
     });

     if(manualMovement){
      throw new ConflictException(
       'Manual refund movement requires reconciliation'
      );
     }

    }else{

     if(
      attempt.status==='PAID'&&
      attempt.paymentState==='CONFIRMED'
     ){
      return {
       idempotencyKey:key,
       status:attempt.status,
       paymentState:attempt.paymentState,
       paymentAuthorized:false,
       duplicate:true
      };
     }

     if(
      attempt.status!=='PAYMENT_AUTHORIZED'||
      attempt.paymentState!=='UNKNOWN'
     ){
      throw new ConflictException(
       'Refund has not received payment authorization'
      );
     }
    }


    await this.assertOrdinaryPaymentExecutionAvailable(
     tx,key,'REFUND_PAYOUT'
    );

    // R10_3D24C_REFUND_CONFIRMATION_OWNERSHIP
    const pendingInvestigation=
     await tx.posPaymentReconciliation.findFirst({
      where:{
       refundAttemptId:key,
       status:'PENDING'
      },
      select:{id:true}
     });

    if(pendingInvestigation){
     throw new ConflictException(
      'Independent payment investigation is pending'
     );
    }

    if(
     action==='CONFIRM'&&(
      !attempt.authorizedById||
      !attempt.authorizedAt||
      attempt.authorizedById!==u.id
     )
    ){
     throw new ForbiddenException(
      'Only the original payment authorizer may confirm. '+
      'Otherwise independent HQ reconciliation is required.'
     );
    }

    const updated=await tx.posRefundAttempt.updateMany({
     where:{
      id:key,
      status:attempt.status,
      paymentState:attempt.paymentState
     },
     data:{
       // R10_3D24C_PERSISTENT_REFUND_EVIDENCE
       ...(action==='AUTHORIZE'
        ?{
          authorizedById:u.id,
          authorizedAt:new Date()
         }
        :{
          confirmedById:u.id,
          confirmedAt:new Date()
         }),

      status:action==='AUTHORIZE'?'PAYMENT_AUTHORIZED':'PAID',
      paymentState:
       action==='AUTHORIZE'
        ?'UNKNOWN'
        :'CONFIRMED'
     }
    });

    if(updated.count!==1){
     throw new ConflictException(
      'Refund attempt changed; reconcile before proceeding'
     );
    }

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:
       action==='AUTHORIZE'
        ?'POS_REFUND_PAYMENT_AUTHORIZED'
        :'POS_REFUND_PAYMENT_CONFIRMED',
      entityType:'PosRefundAttempt',
      entityId:key,
      before:{
       status:attempt.status,
       paymentState:attempt.paymentState
      },
      after:{
       status:action==='AUTHORIZE'?'PAYMENT_AUTHORIZED':'PAID',
       paymentState:
        action==='AUTHORIZE'
         ?'UNKNOWN'
         :'CONFIRMED',
       returnId:attempt.returnId,
       locationId:attempt.locationId,
       deviceId:attempt.deviceId,
       shiftId:attempt.shiftId,
       amount:attempt.amount.toString(),
       method:attempt.method
      }
     }
    });

    return {
     idempotencyKey:key,
     status:action==='AUTHORIZE'?'PAYMENT_AUTHORIZED':'PAID',
     paymentState:
      action==='AUTHORIZE'
       ?'UNKNOWN'
       :'CONFIRMED',
     paymentAuthorized:action==='AUTHORIZE',
     duplicate:false
    };

   },{
    isolationLevel:
     Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   })
  );
 }

 // R10_3D24C_REFUND_INVESTIGATION_SUBMISSION

 private reconciliationText(
  value:unknown,min:number,max:number,label:string
 ):string{
  if(typeof value!=='string'){
   throw new BadRequestException(label+' is required');
  }
  const text=value.trim();
  if(text.length<min||text.length>max){
   throw new BadRequestException(
    label+' must contain '+min+'-'+max+' characters'
   );
  }
  return text;
 }

 private reconciliationUuid(value:string){
  if(
   typeof value!=='string'||
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  ){
   throw new BadRequestException('Invalid reconciliation identity');
  }
 }

 private assertReconciliationManager(u:Principal){
  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager authorization required');
  }
 }

 private async withRefundInvestigation<T>(
  key:string,
  u:Principal,
  operation:(
   tx:Prisma.TransactionClient,
   attempt:Prisma.PosRefundAttemptGetPayload<{}>
  )=>Promise<T>
 ):Promise<T>{

  this.assertReconciliationManager(u);
  this.reconciliationUuid(key);

  const initial=await this.db.posRefundAttempt.findUnique({
   where:{id:key}
  });

  if(!initial){
   throw new NotFoundException('Refund attempt not found');
  }

  this.branchAccess(u,initial.locationId);

  return withPosTransactionRetry(
   ()=>this.db.$transaction(async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${initial.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-refund-settlement:${initial.returnId}`})
     )
    `;

    const attempt=await tx.posRefundAttempt.findUniqueOrThrow({
     where:{id:key}
    });

    this.branchAccess(u,attempt.locationId);

    if(
     attempt.status!=='PAYMENT_AUTHORIZED'||
     attempt.paymentState!=='UNKNOWN'||
     !attempt.authorizedById||
     !attempt.authorizedAt||
     attempt.settlementId
    ){
     throw new ConflictException(
      'Refund is not eligible for uncertain-payment reconciliation'
     );
    }

    const payload=
     attempt.payload as unknown as RegisterPosRefundDto;

    if(
     payload.idempotencyKey!==attempt.id||
     payload.returnId!==attempt.returnId||
     payload.locationId!==attempt.locationId||
     payload.deviceId!==attempt.deviceId||
     payload.shiftId!==attempt.shiftId||
     payload.method!==attempt.method||
     Math.round(payload.amount*100)!==
      Math.round(attempt.amount.toNumber()*100)||
     this.refundPayloadHash(payload)!==attempt.payloadHash
    ){
     throw new ConflictException('Refund payload integrity failed');
    }

    const settlement=await tx.posRefundSettlement.findUnique({
     where:{idempotencyKey:key}
    });

    if(settlement){
     throw new ConflictException('Financial settlement already exists');
    }

    const shift=await tx.posShift.findUnique({
     where:{id:attempt.shiftId}
    });

    if(
     !shift||
     shift.status!=='OPEN'||
     shift.locationId!==attempt.locationId||
     shift.deviceId!==attempt.deviceId
    ){
     throw new ConflictException(
      'Original shift requires exceptional reconciliation'
     );
    }

    return operation(tx,attempt);

   },{
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   })
  );
 }


 // R10_3D24C_EXCHANGE_INVESTIGATION_SERVICE

 private async withExchangeInvestigation<T>(
  key:string,
  u:Principal,
  operation:(
   tx:Prisma.TransactionClient,
   attempt:Prisma.PosExchangeAttemptGetPayload<{}>
  )=>Promise<T>
 ){

  this.assertReconciliationManager(u);
  this.reconciliationUuid(key);

  const initial=await this.db.posExchangeAttempt.findUnique({
   where:{id:key}
  });

  if(!initial){
   throw new NotFoundException('Exchange attempt not found');
  }

  this.branchAccess(u,initial.locationId);

  return withPosTransactionRetry(
   ()=>this.db.$transaction(async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${initial.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-exchange:${key}`})
     )
    `;

    const attempt=await tx.posExchangeAttempt.findUniqueOrThrow({
     where:{id:key}
    });

    this.branchAccess(u,attempt.locationId);
    const [disposition]=await tx.$queryRaw<{released:boolean}[]>`SELECT r26_exchange_reconciled(${key}::uuid) AS released`;
    if(disposition?.released)throw new ConflictException('Exchange already has a verified financial disposition; ordinary investigation cannot reopen it');

    if(
     attempt.locationId!==initial.locationId||
     attempt.deviceId!==initial.deviceId||
     attempt.shiftId!==initial.shiftId||
     attempt.payloadHash!==initial.payloadHash||
     !['REGISTERED','UNKNOWN'].includes(attempt.status)
    ){
     throw new ConflictException(
      'Exchange identity changed or attempt is terminal'
     );
    }

    const shift=await tx.posShift.findUnique({
     where:{id:attempt.shiftId}
    });

    if(
     !shift||
     shift.status!=='OPEN'||
     shift.locationId!==attempt.locationId||
     shift.deviceId!==attempt.deviceId
    ){
     throw new ConflictException(
      'Original exchange shift must remain open'
     );
    }

    return operation(tx,attempt);

   },{
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   })
  );
 }

 private exchangeInvestigationSnapshot(
  attempt:Prisma.PosExchangeAttemptGetPayload<{}>,
  kind:string
 ){

  const payload=attempt.payload as any;

  if(
   !payload||
   typeof payload.expectedReplacementValue!=='number'||
   typeof payload.expectedReturnValue!=='number'
  ){
   throw new ConflictException('Invalid stored exchange values');
  }

  const amount=new Prisma.Decimal(
   payload.expectedReplacementValue
  ).minus(payload.expectedReturnValue);

  if(
   !amount.isFinite()||
   amount.lte(0)||
   amount.decimalPlaces()>2||
   amount.gt('9999999999.99')
  ){
   throw new ConflictException('Invalid investigation amount');
  }


  // R10_3D24C_INVESTIGATION_PAYLOAD_INTEGRITY

  const returned=Math.round(payload.expectedReturnValue*100);
  const replacement=Math.round(payload.expectedReplacementValue*100);

  if(
   payload.idempotencyKey!==attempt.id||
   payload.locationId!==attempt.locationId||
   payload.deviceId!==attempt.deviceId||
   payload.shiftId!==attempt.shiftId||
   payload.originalSaleId!==attempt.originalSaleId||
   !Array.isArray(payload.additionalTenders)||
   !Number.isSafeInteger(returned)||
   !Number.isSafeInteger(replacement)||
   returned<0||
   replacement<=returned||
   this.exchangePayloadHash(
    payload as CreatePosExchangeDto,
    returned,
    replacement
   )!==attempt.payloadHash
  ){
   throw new ConflictException(
    'Exchange investigation payload integrity failure'
   );
  }

  let operatorId:string|null=null;

  if(kind==='EXCHANGE_COLLECTION'){

   if(
    attempt.paymentState!=='UNCONFIRMED'||
    attempt.reversalStatus!=='NONE'||
    !attempt.paymentAuthorizedById||
    !attempt.paymentAuthorizedAt||
    attempt.paymentConfirmedAt
   ){
    throw new ConflictException(
     'Exchange collection is not eligible for investigation'
    );
   }

   operatorId=attempt.paymentAuthorizedById;

  }else if(kind==='EXCHANGE_REVERSAL'){

   if(
    attempt.paymentState!=='CONFIRMED'||
    attempt.reversalStatus!=='AUTHORIZED'||
    !attempt.reversalExecutionById||
    !attempt.reversalExecutionAt||
    attempt.reversalConfirmedAt
   ){
    throw new ConflictException(
     'Exchange reversal is not eligible for investigation'
    );
   }

   operatorId=attempt.reversalExecutionById;

  }else{
   throw new BadRequestException('Invalid investigation kind');
  }

  return {amount,operatorId};
 }


 // R10_3D24C_PERMANENT_EXECUTION_ABANDONMENT

 private async assertOrdinaryPaymentExecutionAvailable(
  tx:Prisma.TransactionClient,
  key:string,
  kind:'REFUND_PAYOUT'|'EXCHANGE_COLLECTION'|'EXCHANGE_REVERSAL'
 ){

  const identity=kind==='REFUND_PAYOUT'
   ?{refundAttemptId:key}
   :{exchangeAttemptId:key};

  const pending=await tx.posPaymentReconciliation.findFirst({
   where:{
    ...identity,
    status:'PENDING'
   },
   select:{id:true}
  });

  if(pending){
   throw new ConflictException(
    'Independent payment investigation is pending. '+
    'Ordinary payment execution and confirmation are blocked.'
   );
  }

  const abandoned=await tx.posPaymentReconciliation.findFirst({
   where:{
    ...identity,
    kind,
    executionAbandoned:true,
    proposedOutcome:{
     in:['NOT_PAID','NOT_COLLECTED','NOT_REVERSED']
    }
   },
   select:{id:true}
  });

  if(abandoned){
   throw new ConflictException(
    'Original payment authorization was permanently abandoned. '+
    'Independent HQ reconciliation is required. '+
    'Do not repeat any physical payment operation.'
   );
  }
 }

 async submitExchangeInvestigation(
  key:string,
  body:any,
  u:Principal
 ){

  const kind=body?.kind;
  const outcome=body?.proposedOutcome;

  if(
   !(
    kind==='EXCHANGE_COLLECTION'&&
    ['COLLECTED','NOT_COLLECTED'].includes(outcome)
   )&&
   !(
    kind==='EXCHANGE_REVERSAL'&&
    ['REVERSED','NOT_REVERSED'].includes(outcome)
   )
  ){
   throw new BadRequestException(
    'Invalid exchange investigation outcome'
   );
  }

  const evidenceReference=this.reconciliationText(
   body?.evidenceReference,5,200,'Evidence reference'
  );

  const reason=this.reconciliationText(
   body?.reason,10,500,'Investigation reason'
  );

  const executionAbandoned=body?.executionAbandoned===true;

  return this.withExchangeInvestigation(key,u,async(tx,attempt)=>{

   const snapshot=this.exchangeInvestigationSnapshot(
    attempt,kind
   );

   if(
    ['NOT_COLLECTED','NOT_REVERSED'].includes(outcome)&&
    (
     snapshot.operatorId!==u.id||
     !executionAbandoned
    )
   ){
    throw new ForbiddenException(
     'Original operator must attest non-execution '+
     'and permanently abandon the authorization'
    );
   }

   const hold=await tx.posPaymentReconciliation.findFirst({
    where:{
     exchangeAttemptId:key,
     kind:'EXCHANGE_REVERSAL',
     proposedOutcome:'NOT_REVERSED',
     status:'APPROVED'
    }
   });

   // R10_3D24C_EXCEPTIONAL_HQ_HOLD_RESOLUTION

   if(hold){

    if(
     !u.roles.includes('SUPER_ADMIN')||
     kind!=='EXCHANGE_REVERSAL'||
     outcome!=='REVERSED'||
     snapshot.operatorId===u.id||
     executionAbandoned
    ){
     throw new ForbiddenException(
      'Financial hold requires independent HQ evidence '+
      'of an already completed reversal. '+
      'Physical payment execution remains prohibited.'
     );
    }

   }

   // R10_3D24C_DISTINCT_EXCEPTIONAL_EVIDENCE

   if(hold){

    const negativeCases=await tx.posPaymentReconciliation.findMany({
     where:{
      exchangeAttemptId:key,
      kind:'EXCHANGE_REVERSAL',
      proposedOutcome:'NOT_REVERSED',
      status:'APPROVED'
     },
     select:{
      evidenceReference:true
     }
    });

    const normalized=evidenceReference.trim().toLowerCase();

    if(
     negativeCases.some(
      item=>item.evidenceReference.trim().toLowerCase()===normalized
     )
    ){
     throw new ConflictException(
      'Exceptional resolution requires distinct positive reversal evidence. '+
      'Previously approved negative evidence cannot be reused.'
     );
    }
   }

   const pending=await tx.posPaymentReconciliation.findFirst({
    where:{
     exchangeAttemptId:key,
     status:'PENDING'
    }
   });

   if(pending){

    if(
     pending.kind===kind&&
     pending.submittedById===u.id&&
     pending.proposedOutcome===outcome&&
     pending.evidenceReference===evidenceReference&&
     pending.reason===reason&&
     pending.executionAbandoned===executionAbandoned
    ){
     return {
      ...pending,
      duplicate:true,
      paymentExecutionAuthorized:false
     };
    }

    throw new ConflictException(
     'Another exchange investigation is pending'
    );
   }

   const investigation=await tx.posPaymentReconciliation.create({
    data:{
     kind,
     exchangeAttemptId:key,
     locationId:attempt.locationId,
     deviceId:attempt.deviceId,
     shiftId:attempt.shiftId,
     paymentOperatorId:snapshot.operatorId,
     payloadHash:attempt.payloadHash,
     amount:snapshot.amount,
     originalStatus:attempt.status,
     originalPaymentState:attempt.paymentState,
     originalReversalStatus:attempt.reversalStatus,
     proposedOutcome:outcome,
     evidenceReference,
     reason,
     executionAbandoned,
     submittedById:u.id
    }
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'POS_EXCHANGE_INVESTIGATION_SUBMITTED',
     entityType:'PosPaymentReconciliation',
     entityId:investigation.id,
     after:{
      exchangeAttemptId:key,
      locationId:attempt.locationId,
      kind,
      proposedOutcome:outcome,
      amount:snapshot.amount.toString(),
      evidenceReference,
      reason,
      executionAbandoned
     }
    }
   });

   return {
    ...investigation,
    duplicate:false,
    paymentExecutionAuthorized:false
   };

  });
 }

 async exchangeInvestigationHistory(
  key:string,
  u:Principal
 ){

  this.assertReconciliationManager(u);
  this.reconciliationUuid(key);

  const attempt=await this.db.posExchangeAttempt.findUnique({
   where:{id:key}
  });

  if(!attempt){
   throw new NotFoundException('Exchange attempt not found');
  }

  this.branchAccess(u,attempt.locationId);

  const records=await this.db.posPaymentReconciliation.findMany({
   where:{exchangeAttemptId:key},
   orderBy:[
    {submittedAt:'desc'},
    {id:'desc'}
   ],
   take:201
  });

  const hold=await this.db.posPaymentReconciliation.findFirst({
   where:{
    exchangeAttemptId:key,
    kind:'EXCHANGE_REVERSAL',
    proposedOutcome:'NOT_REVERSED',
    status:'APPROVED'
   },
   select:{id:true}
  });

  // R10_3D24C_UNTRUNCATED_INVESTIGATION_FLAGS

  const [pendingCase,abandonedCollection,abandonedReversal]=
   await Promise.all([
    this.db.posPaymentReconciliation.findFirst({
     where:{exchangeAttemptId:key,status:'PENDING'},
     select:{id:true}
    }),
    this.db.posPaymentReconciliation.findFirst({
     where:{
      exchangeAttemptId:key,
      kind:'EXCHANGE_COLLECTION',
      proposedOutcome:'NOT_COLLECTED',
      executionAbandoned:true
     },
     select:{id:true}
    }),
    this.db.posPaymentReconciliation.findFirst({
     where:{
      exchangeAttemptId:key,
      kind:'EXCHANGE_REVERSAL',
      proposedOutcome:'NOT_REVERSED',
      executionAbandoned:true
     },
     select:{id:true}
    })
   ]);

  const [disposition]=await this.db.$queryRaw<{released:boolean}[]>`SELECT r26_exchange_reconciled(${key}::uuid) AS released`;
  return {
   idempotencyKey:key,
   locationId:attempt.locationId,
   deviceId:attempt.deviceId,
   shiftId:attempt.shiftId,
   status:attempt.status,
   paymentState:attempt.paymentState,
   reversalStatus:attempt.reversalStatus,
   financialCorrectionReleased:disposition?.released===true,
   // R10_3D24C_ACTIVE_FINANCIAL_HOLD_STATUS

   financialHold:
    !!hold&&attempt.reversalStatus!=='CONFIRMED'&&!disposition?.released,

   historicalFinancialHold:!!hold,

   canSubmitExceptionalResolution:
    !!hold&&!disposition?.released&&
    u.roles.includes('SUPER_ADMIN')&&
    ['REGISTERED','UNKNOWN'].includes(attempt.status)&&
    attempt.paymentState==='CONFIRMED'&&
    attempt.reversalStatus==='AUTHORIZED'&&
    !!attempt.reversalExecutionById&&
    !!attempt.reversalExecutionAt&&
    attempt.reversalExecutionById!==u.id&&
    !attempt.reversalConfirmedAt&&
    records.length<=200&&
    !pendingCase,

   // R10_3D24C_EXCHANGE_INVESTIGATION_PERMISSIONS

   investigationPending:!!pendingCase,

   collectionExecutionAbandoned:!!abandonedCollection,

   reversalExecutionAbandoned:!!abandonedReversal,

   paymentAuthorizedById:attempt.paymentAuthorizedById,
   paymentAuthorizedAt:attempt.paymentAuthorizedAt,
   reversalExecutionById:attempt.reversalExecutionById,
   reversalExecutionAt:attempt.reversalExecutionAt,

   canSubmitInvestigation:
    ['REGISTERED','UNKNOWN'].includes(attempt.status)&&
    records.length<=200&&
    !hold&&
    !pendingCase&&
    (
     (
      attempt.paymentState==='UNCONFIRMED'&&
      attempt.reversalStatus==='NONE'&&
      !!attempt.paymentAuthorizedById&&
      !!attempt.paymentAuthorizedAt&&
      !attempt.paymentConfirmedAt
     )||
     (
      attempt.paymentState==='CONFIRMED'&&
      attempt.reversalStatus==='AUTHORIZED'&&
      !!attempt.reversalExecutionById&&
      !!attempt.reversalExecutionAt&&
      !attempt.reversalConfirmedAt
     )
    ),

   canDeclareNegative:
    ['REGISTERED','UNKNOWN'].includes(attempt.status)&&
    records.length<=200&&
    !hold&&
    !pendingCase&&
    (
     (
      attempt.paymentState==='UNCONFIRMED'&&
      attempt.reversalStatus==='NONE'&&
      attempt.paymentAuthorizedById===u.id&&
      !!attempt.paymentAuthorizedAt&&
      !attempt.paymentConfirmedAt
     )||
     (
      attempt.paymentState==='CONFIRMED'&&
      attempt.reversalStatus==='AUTHORIZED'&&
      attempt.reversalExecutionById===u.id&&
      !!attempt.reversalExecutionAt&&
      !attempt.reversalConfirmedAt
     )
    ),
   records:records.slice(0,200).map(item=>({
    ...item,
    canReview:
     u.roles.includes('SUPER_ADMIN')&&
     item.status==='PENDING'&&
     item.submittedById!==u.id&&
     item.paymentOperatorId!==u.id
   })),
   truncated:records.length>200,
   paymentExecutionAuthorized:false
  };
 }

 async submitRefundInvestigation(
  key:string,
  body:any,
  u:Principal
 ){

  const outcome=body?.proposedOutcome;

  if(outcome!=='PAID'&&outcome!=='NOT_PAID'){
   throw new BadRequestException('Invalid refund investigation outcome');
  }

  const evidenceReference=this.reconciliationText(
   body?.evidenceReference,5,200,'Evidence reference'
  );

  const reason=this.reconciliationText(
   body?.reason,10,500,'Investigation reason'
  );

  const executionAbandoned=body?.executionAbandoned===true;

  return this.withRefundInvestigation(key,u,async(tx,attempt)=>{

   if(
    outcome==='NOT_PAID'&&(
     attempt.authorizedById!==u.id||
     !executionAbandoned
    )
   ){
    throw new ForbiddenException(
     'Original payment operator must attest no payout occurred '+
     'and permanently abandon the authorization'
    );
   }

   const pending=await tx.posPaymentReconciliation.findFirst({
    where:{
     refundAttemptId:key,
     status:'PENDING'
    }
   });

   if(pending){
    if(
     pending.submittedById===u.id&&
     pending.proposedOutcome===outcome&&
     pending.evidenceReference===evidenceReference&&
     pending.reason===reason&&
     pending.executionAbandoned===executionAbandoned
    ){
     return {
      ...pending,
      duplicate:true,
      paymentExecutionAuthorized:false
     };
    }

    throw new ConflictException(
     'Another refund investigation is already pending'
    );
   }

   const investigation=await tx.posPaymentReconciliation.create({
    data:{
     kind:'REFUND_PAYOUT',
     refundAttemptId:key,
     locationId:attempt.locationId,
     deviceId:attempt.deviceId,
     shiftId:attempt.shiftId,
     paymentOperatorId:attempt.authorizedById!,
     payloadHash:attempt.payloadHash,
     amount:attempt.amount,
     originalStatus:attempt.status,
     originalPaymentState:attempt.paymentState,
     proposedOutcome:outcome,
     evidenceReference,
     reason,
     executionAbandoned,
     submittedById:u.id
    }
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'POS_REFUND_INVESTIGATION_SUBMITTED',
     entityType:'PosPaymentReconciliation',
     entityId:investigation.id,
     after:{
      refundAttemptId:key,
      locationId:attempt.locationId,
      amount:attempt.amount.toString(),
      proposedOutcome:outcome,
      evidenceReference,
      reason,
      executionAbandoned
     }
    }
   });

   return {
    ...investigation,
    duplicate:false,
    paymentExecutionAuthorized:false
   };

  });
 }

 // R10_3D24C_REFUND_INVESTIGATION_REVIEW

 async refundInvestigationHistory(key:string,u:Principal){

  this.assertReconciliationManager(u);
  this.reconciliationUuid(key);

  const attempt=await this.db.posRefundAttempt.findUnique({
   where:{id:key}
  });

  if(!attempt){
   throw new NotFoundException('Refund attempt not found');
  }

  this.branchAccess(u,attempt.locationId);

  const records=await this.db.posPaymentReconciliation.findMany({
   where:{
    refundAttemptId:key,
    kind:'REFUND_PAYOUT'
   },
   orderBy:[
    {submittedAt:'desc'},
    {id:'desc'}
   ],
   take:201
  });

  return {
   idempotencyKey:key,
   locationId:attempt.locationId,
   status:attempt.status,
   paymentState:attempt.paymentState,
    authorizedById:attempt.authorizedById,

    // R10_3D24C_REFUND_INVESTIGATION_CONTRACT

    deviceId:attempt.deviceId,
    shiftId:attempt.shiftId,
    amount:attempt.amount.toString(),
    method:attempt.method,

    canDeclareNotPaid:
     attempt.status==='PAYMENT_AUTHORIZED'&&
     attempt.paymentState==='UNKNOWN'&&
     !!attempt.authorizedAt&&
     attempt.authorizedById===u.id,

    canSubmitInvestigation:
     attempt.status==='PAYMENT_AUTHORIZED'&&
     attempt.paymentState==='UNKNOWN'&&
     !!attempt.authorizedById&&
     !!attempt.authorizedAt&&
     records.length<=200&&
     !records.some(item=>item.status==='PENDING'),

    records:records.slice(0,200).map(item=>({
    ...item,
    canReview:
     u.roles.includes('SUPER_ADMIN')&&
     item.status==='PENDING'&&
     item.submittedById!==u.id&&
     item.paymentOperatorId!==u.id
   })),
   truncated:records.length>200,
   paymentExecutionAuthorized:false
  };
 }


 // R10_3D24C_EXCHANGE_INVESTIGATION_REVIEW

 async reviewExchangeInvestigation(
  key:string,
  caseId:string,
  body:any,
  u:Principal
 ){

  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('Independent HQ review required');
  }

  this.reconciliationUuid(key);
  this.reconciliationUuid(caseId);

  const decision=body?.decision;

  if(decision!=='APPROVED'&&decision!=='REJECTED'){
   throw new BadRequestException('Invalid investigation decision');
  }

  const reviewNote=this.reconciliationText(
   body?.reviewNote,10,1000,'Review note'
  );

  return this.withExchangeInvestigation(key,u,async(tx,attempt)=>{

   const investigation=await tx.posPaymentReconciliation.findUnique({
    where:{id:caseId}
   });

   if(
    !investigation||
    investigation.exchangeAttemptId!==key||
    !['EXCHANGE_COLLECTION','EXCHANGE_REVERSAL'].includes(
     investigation.kind
    )
   ){
    throw new NotFoundException('Exchange investigation not found');
   }

   if(investigation.status!=='PENDING'){
    throw new ConflictException(
     'Investigation already reviewed; refresh authoritative status'
    );
   }

   const snapshot=this.exchangeInvestigationSnapshot(
    attempt,investigation.kind
   );

   if(
    investigation.submittedById===u.id||
    investigation.paymentOperatorId===u.id||
    snapshot.operatorId===u.id
   ){
    throw new ForbiddenException(
     'Reviewer must be independent of submitter and operator'
    );
   }

   if(
    investigation.locationId!==attempt.locationId||
    investigation.deviceId!==attempt.deviceId||
    investigation.shiftId!==attempt.shiftId||
    investigation.payloadHash!==attempt.payloadHash||
    investigation.originalStatus!==attempt.status||
    investigation.originalPaymentState!==attempt.paymentState||
    investigation.originalReversalStatus!==attempt.reversalStatus||
    investigation.paymentOperatorId!==snapshot.operatorId||
    !investigation.amount.equals(snapshot.amount)
   ){
    throw new ConflictException(
     'Investigation no longer matches financial attempt'
    );
   }

   const outcome=investigation.proposedOutcome;

   if(
    !(
     investigation.kind==='EXCHANGE_COLLECTION'&&
     ['COLLECTED','NOT_COLLECTED'].includes(outcome)
    )&&
    !(
     investigation.kind==='EXCHANGE_REVERSAL'&&
     ['REVERSED','NOT_REVERSED'].includes(outcome)
    )
   ){
    throw new ConflictException('Invalid stored outcome');
   }

   if(
    ['NOT_COLLECTED','NOT_REVERSED'].includes(outcome)&&
    (
     !investigation.executionAbandoned||
     investigation.submittedById!==snapshot.operatorId
    )
   ){
    throw new ConflictException(
     'Original operator abandonment evidence missing'
    );
   }

   const reviewedAt=new Date();

   const reviewed=await tx.posPaymentReconciliation.updateMany({
    where:{
     id:caseId,
     status:'PENDING'
    },
    data:{
     status:decision,
     reviewedById:u.id,
     reviewedAt,
     reviewNote
    }
   });

   if(reviewed.count!==1){
    throw new ConflictException('Investigation changed during review');
   }

   if(decision==='APPROVED'&&outcome!=='NOT_REVERSED'){

    let data:Prisma.PosExchangeAttemptUpdateManyMutationInput;

    if(outcome==='COLLECTED'){

     data={
      paymentState:'CONFIRMED',
      paymentConfirmedById:u.id,
      paymentConfirmedAt:reviewedAt
     };

    }else if(outcome==='NOT_COLLECTED'){

     data={
      status:'RESOLVED_NO_EXCHANGE',
      paymentState:'NOT_COLLECTED',
      resolutionReason:investigation.reason,
      resolvedById:u.id,
      resolvedAt:reviewedAt
     };

    }else if(outcome==='REVERSED'){

     data={
      reversalStatus:'CONFIRMED',
      reversalConfirmedById:u.id,
      reversalConfirmedAt:reviewedAt,
      reversalEvidenceReference:investigation.evidenceReference
     };

    }else{
     throw new ConflictException('Unsupported outcome');
    }

    const updated=await tx.posExchangeAttempt.updateMany({
     where:{
      id:key,
      status:attempt.status,
      paymentState:attempt.paymentState,
      reversalStatus:attempt.reversalStatus,
      payloadHash:attempt.payloadHash
     },
     data
    });

    if(updated.count!==1){
     throw new ConflictException(
      'Exchange changed during independent review'
     );
    }

   }

   const result=await tx.posExchangeAttempt.findUniqueOrThrow({
    where:{id:key}
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'POS_EXCHANGE_INVESTIGATION_'+decision,
     entityType:'PosPaymentReconciliation',
     entityId:caseId,
     before:{
      investigationStatus:'PENDING',
      exchangeStatus:attempt.status,
      paymentState:attempt.paymentState,
      reversalStatus:attempt.reversalStatus
     },
     after:{
      investigationStatus:decision,
      exchangeAttemptId:key,
      locationId:attempt.locationId,
      kind:investigation.kind,
      proposedOutcome:outcome,
      paymentOperatorId:investigation.paymentOperatorId,
      submittedById:investigation.submittedById,
      reviewedById:u.id,
      evidenceReference:investigation.evidenceReference,
      reviewNote,
      amount:snapshot.amount.toString(),
      exchangeStatus:result.status,
      paymentState:result.paymentState,
      reversalStatus:result.reversalStatus
     }
    }
   });

   return {
    idempotencyKey:key,
    investigationId:caseId,
    decision,
    proposedOutcome:outcome,
    locationId:result.locationId,
    status:result.status,
    paymentState:result.paymentState,
    reversalStatus:result.reversalStatus,
    reviewedById:u.id,
    reviewedAt,
    financialHold:
     result.reversalStatus!=='CONFIRMED'&&
     !!(await tx.posPaymentReconciliation.findFirst({
      where:{
       exchangeAttemptId:key,
       kind:'EXCHANGE_REVERSAL',
       proposedOutcome:'NOT_REVERSED',
       status:'APPROVED'
      },
      select:{id:true}
     })),
    canResume:
     ['REGISTERED','UNKNOWN'].includes(result.status)&&
     result.paymentState==='CONFIRMED'&&
     result.reversalStatus==='NONE',
    paymentExecutionAuthorized:false
   };

  });
 }

 async reviewRefundInvestigation(
  key:string,
  caseId:string,
  body:any,
  u:Principal
 ){

  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('Independent HQ review required');
  }

  this.reconciliationUuid(key);
  this.reconciliationUuid(caseId);

  const decision=body?.decision;

  if(decision!=='APPROVED'&&decision!=='REJECTED'){
   throw new BadRequestException('Invalid investigation decision');
  }

  const reviewNote=this.reconciliationText(
   body?.reviewNote,10,1000,'Review note'
  );

  return this.withRefundInvestigation(key,u,async(tx,attempt)=>{

   const investigation=await tx.posPaymentReconciliation.findUnique({
    where:{id:caseId}
   });

   if(
    !investigation||
    investigation.kind!=='REFUND_PAYOUT'||
    investigation.refundAttemptId!==key
   ){
    throw new NotFoundException('Refund investigation not found');
   }

   if(
    investigation.submittedById===u.id||
    investigation.paymentOperatorId===u.id||
    attempt.authorizedById===u.id
   ){
    throw new ForbiddenException(
     'Reviewer must be independent of submitter and payment operator'
    );
   }

   if(investigation.status!=='PENDING'){
    throw new ConflictException(
     'Investigation already reviewed; refresh authoritative status'
    );
   }

   if(
    investigation.locationId!==attempt.locationId||
    investigation.deviceId!==attempt.deviceId||
    investigation.shiftId!==attempt.shiftId||
    investigation.payloadHash!==attempt.payloadHash||
    !investigation.amount.equals(attempt.amount)||
    investigation.paymentOperatorId!==attempt.authorizedById||
    investigation.originalStatus!==attempt.status||
    investigation.originalPaymentState!==attempt.paymentState
   ){
    throw new ConflictException(
     'Investigation no longer matches the original financial attempt'
    );
   }

   const outcome=investigation.proposedOutcome;

   if(outcome!=='PAID'&&outcome!=='NOT_PAID'){
    throw new ConflictException('Invalid stored investigation outcome');
   }

   if(
    outcome==='NOT_PAID'&&(
     !investigation.executionAbandoned||
     investigation.submittedById!==attempt.authorizedById
    )
   ){
    throw new ConflictException(
     'Original operator abandonment evidence is missing'
    );
   }

   const reviewedAt=new Date();

   const reviewed=await tx.posPaymentReconciliation.updateMany({
    where:{
     id:caseId,
     status:'PENDING'
    },
    data:{
     status:decision,
     reviewedById:u.id,
     reviewedAt,
     reviewNote
    }
   });

   if(reviewed.count!==1){
    throw new ConflictException('Investigation changed during review');
   }

   if(decision==='APPROVED'){

    const updated=await tx.posRefundAttempt.updateMany({
     where:{
      id:key,
      status:'PAYMENT_AUTHORIZED',
      paymentState:'UNKNOWN',
      payloadHash:attempt.payloadHash,
      authorizedById:attempt.authorizedById,
      settlementId:null
     },
     data:outcome==='PAID'
      ?{
       status:'PAID',
       paymentState:'CONFIRMED',
       confirmedById:u.id,
       confirmedAt:reviewedAt
      }
      :{
       status:'RESOLVED_NO_PAYMENT',
       paymentState:'NOT_PAID',
       resolutionReason:investigation.reason,
       evidenceReference:investigation.evidenceReference,
       resolvedById:u.id,
       resolvedAt:reviewedAt
      }
    });

    if(updated.count!==1){
     throw new ConflictException(
      'Refund changed during independent review'
     );
    }

   }

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'POS_REFUND_INVESTIGATION_'+decision,
     entityType:'PosPaymentReconciliation',
     entityId:caseId,
     before:{
      status:'PENDING',
      refundStatus:attempt.status,
      paymentState:attempt.paymentState
     },
     after:{
      status:decision,
      refundAttemptId:key,
      locationId:attempt.locationId,
      proposedOutcome:outcome,
      paymentOperatorId:investigation.paymentOperatorId,
      submittedById:investigation.submittedById,
      reviewedById:u.id,
      evidenceReference:investigation.evidenceReference,
      reviewNote,
      amount:attempt.amount.toString()
     }
    }
   });

   const result=await tx.posRefundAttempt.findUniqueOrThrow({
    where:{id:key}
   });

   return {
    idempotencyKey:key,
    investigationId:caseId,
    decision,
    proposedOutcome:outcome,
    locationId:result.locationId,
    status:result.status,
    paymentState:result.paymentState,
    reviewedById:u.id,
    reviewedAt,
    canResume:
     result.status==='PAID'&&
     result.paymentState==='CONFIRMED',
    paymentExecutionAuthorized:false
   };

  });
 }

// R10_3D24C_HQ_REFUND_RESOLUTION
 async resolveUnpaidRefund(
  key:string,
  reason:string,
  u:Principal,
  evidenceReference:string
 ){

  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException(
    'HQ refund resolution required'
   );
  }

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)){
   throw new BadRequestException(
    'Invalid refund attempt identity'
   );
  }

  if(typeof reason!=='string'){
   throw new BadRequestException(
    'Resolution reason required'
   );
  }

  reason=reason.trim();
  if(
   typeof evidenceReference!=='string'||
   evidenceReference.trim().length<5||
   evidenceReference.trim().length>200
  ){
   throw new BadRequestException(
    'Resolution evidence reference required'
   );
  }

  evidenceReference=evidenceReference.trim();



  if(reason.length<10||reason.length>500){
   throw new BadRequestException(
    'Resolution reason must contain 10-500 characters'
   );
  }

  const initial=await this.db.posRefundAttempt.findUnique({
   where:{id:key}
  });

  if(!initial){
   throw new NotFoundException(
    'Refund attempt not found'
   );
  }

  this.branchAccess(u,initial.locationId);

  return withPosTransactionRetry(
   ()=>this.db.$transaction(async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${initial.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-refund-settlement:${initial.returnId}`})
     )
    `;

    const attempt=await tx.posRefundAttempt.findUniqueOrThrow({
     where:{id:key}
    });

    this.branchAccess(u,attempt.locationId);

    const settlement=await tx.posRefundSettlement.findUnique({
     where:{idempotencyKey:key}
    });

    if(settlement||attempt.settlementId){
     throw new ConflictException(
      'A financial settlement already exists'
     );
    }

    if(attempt.status==='RESOLVED_NO_PAYMENT'){

     if(attempt.resolutionReason!==reason||attempt.evidenceReference!==evidenceReference){
      throw new ConflictException(
       'Refund already resolved with a different reason'
      );
     }

     return {
      idempotencyKey:key,
      status:attempt.status,
      paymentState:attempt.paymentState,
      locationId:attempt.locationId,
      resolutionReason:attempt.resolutionReason,
       evidenceReference:attempt.evidenceReference,
      resolvedById:attempt.resolvedById,
      resolvedAt:attempt.resolvedAt,
      duplicate:true
     };
    }

    if(
     attempt.status!=='REGISTERED'||
     attempt.paymentState!=='UNCONFIRMED'
    ){
     throw new ConflictException(
      'Payment authorization has already been issued. '+
      'Physical payment must be reconciled before resolution.'
     );
    }

    const resolvedAt=new Date();

    const updated=await tx.posRefundAttempt.updateMany({
     where:{
      id:key,
      status:'REGISTERED',
      paymentState:'UNCONFIRMED',
      settlementId:null
     },
     data:{
      status:'RESOLVED_NO_PAYMENT',
      paymentState:'NOT_PAID',
      resolutionReason:reason,
       evidenceReference,
       resolvedById:u.id,
      resolvedAt
     }
    });

    if(updated.count!==1){
     throw new ConflictException(
      'Refund attempt changed during resolution'
     );
    }

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_REFUND_RESOLVED_NO_PAYMENT',
      entityType:'PosRefundAttempt',
      entityId:key,
      before:{
       status:attempt.status,
       paymentState:attempt.paymentState
      },
      after:{
       status:'RESOLVED_NO_PAYMENT',
       paymentState:'NOT_PAID',
       reason,evidenceReference,
       returnId:attempt.returnId,
       locationId:attempt.locationId,
       shiftId:attempt.shiftId,
       amount:attempt.amount.toString()
      }
     }
    });

    return {
     idempotencyKey:key,
     status:'RESOLVED_NO_PAYMENT',
     paymentState:'NOT_PAID',
     locationId:attempt.locationId,
     resolutionReason:reason,evidenceReference,
     resolvedById:u.id,
     resolvedAt,
     duplicate:false
    };

   },{
    isolationLevel:
     Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   })
  );
 }

 // R10_3D24C_PAID_REFUND_RECOVERY
 async resumePaidRefund(key:string,u:Principal){

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException(
    'Manager authorization required'
   );
  }

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)){
   throw new BadRequestException(
    'Invalid refund attempt identity'
   );
  }

  const attempt=await this.db.posRefundAttempt.findUnique({
   where:{id:key}
  });

  if(!attempt){
   throw new NotFoundException(
    'Refund attempt not found'
   );
  }

  this.branchAccess(u,attempt.locationId);

  if(attempt.status==='ACCEPTED'){
   return this.refundSettlementStatus(key,u);
  }

  if(
   attempt.status!=='PAID'||
   attempt.paymentState!=='CONFIRMED'
  ){
   throw new ConflictException(
    'Only confirmed paid refunds can resume settlement'
   );
  }

  const payload=
   attempt.payload as unknown as RegisterPosRefundDto;

  if(
   payload.idempotencyKey!==key||
   this.refundPayloadHash(payload)!==attempt.payloadHash
  ){
   throw new ConflictException(
    'Registered refund payload integrity failed'
   );
  }

  await this.recordRefundSettlement({
   returnId:payload.returnId,
   idempotencyKey:payload.idempotencyKey,
   method:payload.method,
   amount:payload.amount,
   payoutShiftId:payload.payoutShiftId,
   reference:payload.reference
  },u);

  return this.refundSettlementStatus(key,u);
 }

// R10_3D24C_SHARED_REFUND_ELIGIBILITY
 private async validateRefundEligibility(
  tx:Prisma.TransactionClient,
  dto:RecordPosRefundSettlementDto,
  u:Principal,
  amountCents:number
 ){

const ret=await tx.posReturn.findUnique({
     where:{id:dto.returnId},
     include:{
      lines:true,
      settlements:true,
      exchange:true
     }
    });

    if(!ret){
     throw new NotFoundException('Approved return not found');
    }

    this.branchAccess(u,ret.locationId);

    if(ret.status!=='APPROVED'){
     throw new ConflictException('Approved return required');
    }

    // R10_3D23B_RESIDUAL_REFUND
    let exchangeCreditCents=0;

    if(ret.exchange){
     const replacement=await tx.posSale.findUniqueOrThrow({
      where:{id:ret.exchange.replacementSaleId},
      include:{tenders:true}
     });

     if(
      replacement.status!=='ACCEPTED'||
      replacement.locationId!==ret.locationId
     ){
      throw new ConflictException(
       'Exchange replacement requires reconciliation'
      );
     }

     exchangeCreditCents=replacement.tenders
      .filter(t=>t.type==='EXCHANGE_CREDIT')
      .reduce(
       (sum,t)=>sum+Math.round(t.amount.toNumber()*100),
       0
      );
    }

    // Legacy refund records have an independent payment workflow.
    // Block cross-workflow settlement until explicitly reconciled.
    const legacy=await tx.refundRecord.findUnique({
     where:{returnId:ret.id}
    });

    if(legacy){
     throw new ConflictException(
      'A legacy refund record exists for this return. '+
      'Reconcile it before using POS refund settlement.'
     );
    }

    const originalReturnCents=ret.lines.reduce(
     (sum,line)=>
      sum+Math.round(line.refundAmount.toNumber()*100),
     0
    );

    if(
     exchangeCreditCents<0||
     exchangeCreditCents>originalReturnCents
    ){
     throw new ConflictException(
      'Exchange credit requires financial reconciliation'
     );
    }

    // R10_3D24_48D3G4D4_ELIGIBILITY
    const correctionEntitlement =
     await refundCorrectionEntitlement(tx,ret.id);

    const historicalCents =
     correctionEntitlement.historicalCents;

    if(correctionEntitlement.correctionHold){
     throw new ConflictException(
      'Financial correction hold blocks additional refund execution'
     );
    }

    if(
     correctionEntitlement.unresolvedAttemptIds.some(
      id=>id!==dto.idempotencyKey
     )
    ){
     throw new ConflictException(
      'Another unresolved refund attempt reserves this return'
     );
    }

    const dueCents=originalReturnCents-exchangeCreditCents;

    const settledCents=ret.settlements.reduce(
     (sum,item)=>
      sum+Math.round(item.amount.toNumber()*100),
     0
    );

    if(
     dueCents<=0||
     settledCents+historicalCents+amountCents>dueCents
    ){
     throw new ConflictException(
      'Settlement exceeds the outstanding refund amount'
     );
    }


  if(
   !Number.isSafeInteger(originalReturnCents)||
   !Number.isSafeInteger(exchangeCreditCents)||
   !Number.isSafeInteger(settledCents)||
   !Number.isSafeInteger(dueCents)||
   !Number.isSafeInteger(settledCents+historicalCents)||
   settledCents<0||
   dueCents<0
  ){
   throw new ConflictException(
    'Refund financial allocation requires reconciliation'
   );
  }

  return {
   ret,
   originalReturnCents,
   exchangeCreditCents,
   dueCents,
   settledCents,
   historicalCents,
   outstandingCents:Math.max(
    0,dueCents-settledCents-historicalCents
   )
  };
 }

async recordRefundSettlement(
  dto:RecordPosRefundSettlementDto,
  u:Principal
 ){
  this.assertPhysicalTender(dto.method);
  const manager=
   u.roles.includes('SUPER_ADMIN')||
   u.roles.includes('BRANCH_MANAGER');

  if(!manager){
   throw new ForbiddenException('Manager authorization required');
  }

  const amountCents=Math.round(dto.amount*100);

  // R10_3D24C_REFUND_AMOUNT_GUARD
  if(
   !Number.isFinite(dto.amount)||
   !Number.isSafeInteger(amountCents)||
   amountCents<=0||
   amountCents>999999999999||
   Math.abs(dto.amount*100-amountCents)>0.000001
  ){
   throw new BadRequestException('Invalid settlement amount');
  }

  const reference=dto.reference?.trim()||null;

  if(dto.method!=='CASH'&&!reference){
   throw new BadRequestException(
    'Non-cash refunds require a payment reference'
   );
  }

  if(dto.method==='CASH'&&!dto.payoutShiftId){
   throw new BadRequestException(
    'Cash refunds require an open payout shift'
   );
  }

  if(dto.method!=='CASH'&&dto.payoutShiftId){
   throw new BadRequestException(
    'Only cash refunds may specify a payout shift'
   );
  }

  return withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{

    // R10_3D24C_SETTLEMENT_LINK
    const initialAttempt=await tx.posRefundAttempt.findUnique({
     where:{id:dto.idempotencyKey}
    });

    if(initialAttempt){
     this.branchAccess(u,initialAttempt.locationId);

     await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
       hashtext(${`pos-shift-id:${initialAttempt.shiftId}`})
      )
     `;
    }else if(dto.payoutShiftId){
     await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
       hashtext(${`pos-shift-id:${dto.payoutShiftId}`})
      )
     `;
    }

// Serialize all settlement attempts for the same return.
    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-refund-settlement:${dto.returnId}`})
     )
    `;

    // R10_3D24C_REGISTERED_SHIFT_LOCK
    const registered=await tx.posRefundAttempt.findUnique({
     where:{id:dto.idempotencyKey}
    });

    if(registered){
     this.branchAccess(u,registered.locationId);
    }

const existing=await tx.posRefundSettlement.findUnique({
     where:{idempotencyKey:dto.idempotencyKey}
    });

    if(existing){
     const previousReturn=await tx.posReturn.findUniqueOrThrow({
      where:{id:existing.returnId}
     });

     this.branchAccess(u,previousReturn.locationId);

     if(
      existing.returnId!==dto.returnId||
      existing.method!==dto.method||
      Math.round(existing.amount.toNumber()*100)!==amountCents||
      (existing.payoutShiftId??null)!==
       (dto.payoutShiftId??null)||
      (existing.reference??null)!==reference
     ){
      throw new ConflictException(
       'Settlement idempotency key reused with different details'
      );
     }

     if(registered&&(
      registered.status!=='ACCEPTED'||
      registered.paymentState!=='CONFIRMED'||
      registered.settlementId!==existing.id||
      registered.returnId!==existing.returnId||
      registered.locationId!==previousReturn.locationId||
      registered.method!==existing.method||
      !registered.amount.eq(existing.amount)
     )){
      throw new ConflictException(
       'Existing refund settlement requires financial integrity review'
      );
     }

     return {...existing,duplicate:true};
    }

    // R10_3D24_48B_SETTLEMENT_LOCK_INTEGRITY
    // A newly visible registration must not bypass the shift lock.
    if(registered&&(
     !initialAttempt||
     initialAttempt.id!==registered.id||
     initialAttempt.shiftId!==registered.shiftId||
     initialAttempt.locationId!==registered.locationId||
     initialAttempt.deviceId!==registered.deviceId||
     initialAttempt.returnId!==registered.returnId||
     initialAttempt.payloadHash!==registered.payloadHash
    )){
     throw new ConflictException(
      'Refund registration changed during settlement. Retry using the original refund identity.'
     );
    }

    // R10_3D24C_REQUIRED_RESERVATION
    if(!registered){
     throw new ConflictException(
      'Central refund registration required'
     );
    }

    if(
     registered.status!=='PAID'||
     registered.paymentState!=='CONFIRMED'
    ){
     throw new ConflictException(
      'Confirmed physical refund payment required'
     );
    }

    const registeredPayload=
     registered.payload as unknown as RegisterPosRefundDto;

    if(
     registeredPayload.idempotencyKey!==registered.id||
     registeredPayload.returnId!==registered.returnId||
     registeredPayload.locationId!==registered.locationId||
     registeredPayload.deviceId!==registered.deviceId||
     registeredPayload.shiftId!==registered.shiftId||
     registeredPayload.method!==registered.method||
     registered.returnId!==dto.returnId||
     registered.method!==dto.method||
     Math.round(registered.amount.toNumber()*100)!==amountCents||
     this.refundPayloadHash(registeredPayload)!==
      registered.payloadHash||
     this.refundPayloadHash({
      ...dto,
      locationId:registered.locationId,
      deviceId:registered.deviceId,
      shiftId:registered.shiftId
     })!==registered.payloadHash
    ){
     throw new ConflictException(
      'Settlement does not match the registered refund'
     );
    }

    const registeredShift=await tx.posShift.findUnique({
     where:{id:registered.shiftId}
    });

    if(
     !registeredShift||
     registeredShift.status!=='OPEN'||
     registeredShift.locationId!==registered.locationId||
     registeredShift.deviceId!==registered.deviceId
    ){
     throw new ConflictException(
      'Registered refund shift requires reconciliation'
     );
    }

const {
     ret,
     originalReturnCents,
     exchangeCreditCents,
     dueCents,
     settledCents
    }=await this.validateRefundEligibility(
     tx,dto,u,amountCents
    );

let shift:null|{
     id:string;
     locationId:string;
     status:string;
    }=null;

    if(dto.method==='CASH'){
     const found=await tx.posShift.findUnique({
      where:{id:dto.payoutShiftId!}
     });

     if(!found){
      throw new NotFoundException('Payout shift not found');
     }

     if(
      found.locationId!==ret.locationId||
      found.status!=='OPEN'
     ){
      throw new ConflictException(
       'Cash payout requires an open shift at the return branch'
      );
     }

     shift=found;

     // Prevent reusing a return-specific manual cash movement.
     const manualMovement=await tx.drawerMovement.findFirst({
      where:{
       shiftId:shift.id,
       type:'CASH_REFUND',
       status:{in:['PENDING','APPROVED']},
       externalReference:{in:[
        ret.id,
        `POS_RETURN:${ret.id}`
       ]}
      }
     });

     if(manualMovement){
      throw new ConflictException(
       'A cash refund movement already references this return. '+
       'Reconcile it before recording settlement.'
      );
     }
    }

    const amount=new Prisma.Decimal(
     (amountCents/100).toFixed(2)
    );

    const settlement=await tx.posRefundSettlement.create({
     data:{
      returnId:ret.id,
      payoutShiftId:shift?.id??null,
      idempotencyKey:dto.idempotencyKey,
      method:dto.method,
      amount,
      reference,
      settledById:u.id
     }
    });

    if(shift){
     // This movement is approved atomically with the
     // manager-authorized settlement. Do not approve it again.
     const movement=await tx.drawerMovement.create({
      data:{
       locationId:ret.locationId,
       shiftId:shift.id,
       type:'CASH_REFUND',
       amount,
       reason:`POS return refund ${ret.id}`,
       externalReference:`POS_REFUND:${settlement.id}`,
       status:'APPROVED',
       createdById:u.id,
       reviewedById:u.id,
       reviewNote:'Manager-authorized POS refund settlement',
       reviewedAt:new Date()
      }
     });

     await tx.auditLog.create({
      data:{
       actorId:u.id,
       action:'POS_REFUND_DRAWER_MOVEMENT_CREATED',
       entityType:'DrawerMovement',
       entityId:movement.id,
       after:{
        settlementId:settlement.id,
        returnId:ret.id,
        shiftId:shift.id,
        amount:amount.toString(),
        status:'APPROVED'
       }
      }
     });
    }

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_REFUND_SETTLEMENT_RECORDED',
      entityType:'PosRefundSettlement',
      entityId:settlement.id,
      after:{
       returnId:ret.id,
       locationId:ret.locationId,
       method:dto.method,
       amount:amount.toString(),
       reference,
       payoutShiftId:shift?.id??null,
       outstandingAfter:
        ((dueCents-settledCents-amountCents)/100).toFixed(2)
      }
     }
    });

    // R10_3D24C_ATOMIC_FINALIZATION
    const finalized=await tx.posRefundAttempt.updateMany({
     where:{
      id:registered.id,
      payloadHash:registered.payloadHash,
      status:'PAID',
      paymentState:'CONFIRMED'
     },
     data:{status:'ACCEPTED',settlementId:settlement.id}
    });

    if(finalized.count!==1){
     throw new ConflictException(
      'Refund attempt could not be finalized atomically'
     );
    }

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_REFUND_ATTEMPT_FINALIZED',
      entityType:'PosRefundAttempt',
      entityId:registered.id,
      before:{
       status:'PAID',
       paymentState:'CONFIRMED'
      },
      after:{
       status:'ACCEPTED',
       paymentState:'CONFIRMED',
       settlementId:settlement.id,
       returnId:ret.id,
       locationId:ret.locationId,
       shiftId:registered.shiftId,
       amount:amount.toString(),
       cashDrawerRecorded:!!shift
      }
     }
    });

return {
     ...settlement,
     duplicate:false,
     grossReturnValue:(originalReturnCents/100).toFixed(2),
    exchangeCredit:(exchangeCreditCents/100).toFixed(2),
    refundDue:(dueCents/100).toFixed(2),
     refundSettledAfter:
      ((settledCents+amountCents)/100).toFixed(2),
     refundOutstandingAfter:
      ((dueCents-settledCents-amountCents)/100).toFixed(2),
     cashDrawerRecorded:!!shift,
     note:'Administrative record of a refund payout; this API does not transfer funds.'
    };

   },{
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   }
  ));
 }
 // R10_3D23_RECEIPT_LOOKUP
  async quoteExchange(
  dto:CreatePosExchangeDto,
  u:Principal
 ){
  try{
   await this.createExchange({
    ...dto,
    expectedReturnValue:0,
    expectedReplacementValue:0,
    additionalTenders:[]
   },u,true);

   throw new ConflictException(
    'Exchange quotation did not complete safely'
   );

  }catch(error){
   if(error instanceof ExchangeQuoteRollback){
    return {
     status:'QUOTED',
     ...error.quote,
     quotedAt:new Date().toISOString(),
     stockReserved:false
    };
   }

   throw error;
  }
 }

 // R10_3D23B_CANONICAL_PAYLOAD
 private exchangePayloadHash(
  dto:CreatePosExchangeDto,
  expectedReturn:number,
  expectedReplacement:number
 ){
// R10_3D23B_STABLE_JSON_HASH
  const canonicalize=(value:unknown):unknown=>{

   if(Array.isArray(value)){
    return value.map(item=>canonicalize(item));
   }

   if(value!==null&&typeof value==='object'){

    const source=value as Record<string,unknown>;

    const result:Record<string,unknown>={};

    for(const key of Object.keys(source).sort()){

     if(source[key]!==undefined){
      result[key]=canonicalize(source[key]);
     }

    }

    return result;
   }

   return value;
  };

  const stableHash=(value:unknown)=>
   hash(canonicalize(value));

return stableHash({
   originalSaleId:dto.originalSaleId,
   locationId:dto.locationId,
   deviceId:dto.deviceId,
   shiftId:dto.shiftId,
   idempotencyKey:dto.idempotencyKey,
   reason:dto.reason.trim(),
   returnLines:[...dto.returnLines].sort(
    (a,b)=>a.variantId.localeCompare(b.variantId)
   ),
   replacementLines:[...dto.replacementLines].sort(
    (a,b)=>a.variantId.localeCompare(b.variantId)
   ),
   additionalTenders:dto.additionalTenders,
   expectedReturn,
   expectedReplacement
  });
 }

 // R10_3D23B_CENTRAL_REGISTRATION
 async registerExchange(
  dto:CreatePosExchangeDto,
  u:Principal
 ){

  if(runtimeSetting('POS_EXCHANGE_ENABLED')!=='true'){
   throw new ForbiddenException('Exchange checkout is disabled');
  }

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager authorization required');
  }

  this.branchAccess(u,dto.locationId);

  const cents=(value:number)=>{
   const result=Math.round(value*100);

   if(
    !Number.isSafeInteger(result)||
    result<0||
    result>999999999999||
    Math.abs(value*100-result)>0.00001
   ){
    throw new BadRequestException('Invalid monetary amount');
   }

   return result;
  };

  const returned=cents(dto.expectedReturnValue);
  const replacement=cents(dto.expectedReplacementValue);

  if(replacement<=0){
   throw new BadRequestException('Invalid replacement value');
  }

  const payloadHash=this.exchangePayloadHash(
   dto,returned,replacement
  );

  if(
   !dto.returnLines.length||
   !dto.replacementLines.length||
   dto.returnLines.length>100||
   dto.replacementLines.length>100||
   dto.additionalTenders.length>10
  ){
   throw new BadRequestException('Invalid exchange payload');
  }

  for(const lines of [
   dto.returnLines,dto.replacementLines
  ]){
   if(
    new Set(lines.map(line=>line.variantId)).size!==lines.length||
    lines.some(line=>
     !Number.isSafeInteger(line.quantity)||
     line.quantity<1||
     line.quantity>1000
    )
   ){
    throw new BadRequestException('Invalid merchandise quantities');
   }
  }

  let payment=0;

  for(const tender of dto.additionalTenders){

   this.assertPhysicalTender(tender.type);

   const amount=cents(tender.amount);

   if(
    amount<=0||
    (tender.type!=='CASH'&&!tender.reference?.trim())
   ){
    throw new BadRequestException('Invalid payment details');
   }

   payment+=amount;
  }

  if(payment!==Math.max(0,replacement-returned)){
   throw new BadRequestException('Incorrect exchange payment');
  }

  return withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${dto.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-exchange:${dto.idempotencyKey}`})
     )
    `;

    const existing=await tx.posExchangeAttempt.findUnique({
     where:{id:dto.idempotencyKey}
    });

    if(existing){

     this.branchAccess(u,existing.locationId);
      // R10_3D24C_EXCHANGE_REGISTRATION_EXCLUSION
      if(existing.reversalStatus!=='NONE'){
       throw new ConflictException(
        'Exchange reserved for reversal investigation'
       );
      }


     if(existing.payloadHash!==payloadHash){
      throw new ConflictException(
       'Exchange identity reused with different details'
      );
     }

     return {
      id:existing.id,
      status:existing.status,
      paymentState:existing.paymentState,
      duplicate:true
     };
    }

    const completed=await tx.posExchange.findUnique({
     where:{idempotencyKey:dto.idempotencyKey}
    });

    if(completed){
     throw new ConflictException('Exchange already completed');
    }

    const original=await tx.posSale.findUnique({
     where:{id:dto.originalSaleId}
    });

    const device=await tx.posDevice.findUnique({
     where:{id:dto.deviceId}
    });

    const shift=await tx.posShift.findUnique({
     where:{id:dto.shiftId}
    });

    if(
     !original||
     original.status!=='ACCEPTED'||
     original.locationId!==dto.locationId||
     !device||
     !device.active||
     device.locationId!==dto.locationId||
     !shift||
     shift.status!=='OPEN'||
     shift.deviceId!==dto.deviceId||
     shift.locationId!==dto.locationId
    ){
     throw new ConflictException(
      'Invalid original sale, terminal or shift'
     );
    }

    const [{count:unresolved}]=await tx.$queryRaw<{count:number}[]>`
     SELECT count(*)::int AS count FROM "PosExchangeAttempt"
     WHERE "deviceId"=${dto.deviceId}::uuid AND status NOT IN ('ACCEPTED','RESOLVED_NO_EXCHANGE')
       AND NOT r26_exchange_reconciled(id)
    `;

    if(unresolved){
     throw new ConflictException(
      'Terminal already has an unresolved exchange'
     );
    }

    const attempt=await tx.posExchangeAttempt.create({
     data:{
      id:dto.idempotencyKey,
      originalSaleId:dto.originalSaleId,
      deviceId:dto.deviceId,
      shiftId:dto.shiftId,
      locationId:dto.locationId,
      registeredById:u.id,
      payloadHash,
      payload:JSON.parse(JSON.stringify(dto)),
      status:'REGISTERED',
      paymentState:payment===0
       ?'NO_PAYMENT_REQUIRED'
       :'UNCONFIRMED'
     }
    });

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_EXCHANGE_REGISTERED',
      entityType:'PosExchangeAttempt',
      entityId:attempt.id,
      after:{
       locationId:attempt.locationId,
       shiftId:attempt.shiftId,
       originalSaleId:attempt.originalSaleId,
       paymentState:attempt.paymentState
      }
     }
    });

    return {
     id:attempt.id,
     status:attempt.status,
     paymentState:attempt.paymentState,
     duplicate:false
    };

   },{
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   }
  ));
 }

 // R10_3D23B_PAYMENT_CONFIRMATION
  // R10_3D24C_EXCLUSIVE_COLLECTION
 async authorizeExchangePayment(key:string,u:Principal){
  return this.transitionExchangePayment(key,u,'AUTHORIZE');
 }

 async confirmExchangePayment(key:string,u:Principal){
  return this.transitionExchangePayment(key,u,'CONFIRM');
 }

 private async transitionExchangePayment(
  key:string,
  u:Principal,
  action:'AUTHORIZE'|'CONFIRM'
 ){

  if(runtimeSetting('POS_EXCHANGE_ENABLED')!=='true'){
   throw new ForbiddenException('Exchange checkout disabled');
  }

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager authorization required');
  }

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)){
   throw new BadRequestException('Invalid exchange identity');
  }

  const initial=await this.db.posExchangeAttempt.findUnique({
   where:{id:key}
  });

  if(!initial){
   throw new NotFoundException('Exchange attempt not registered');
  }

  this.branchAccess(u,initial.locationId);

  return withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${initial.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-exchange:${key}`})
     )
    `;

    const attempt=await tx.posExchangeAttempt.findUnique({
     where:{id:key}
    });

    if(!attempt){
     throw new NotFoundException('Exchange attempt missing');
    }

    this.branchAccess(u,attempt.locationId);

    await this.assertOrdinaryPaymentExecutionAvailable(
     tx,key,'EXCHANGE_COLLECTION'
    );

    // R10_3D24C_EXCHANGE_REVERSAL_CONFIRMATION_GUARD
    if(attempt.reversalStatus!=='NONE'){
     throw new ConflictException(
      'Exchange reversal investigation is active. '+
      'Payment confirmation is blocked.'
     );
    }


    if(attempt.status==='RESOLVED_NO_EXCHANGE'){
     throw new ConflictException('Exchange already resolved');
    }

    if(action==='AUTHORIZE'&&(
     attempt.status!=='REGISTERED'||
     attempt.paymentState!=='UNCONFIRMED'||
     attempt.paymentAuthorizedById||
     attempt.paymentAuthorizedAt
    )){
     throw new ConflictException(
      'Payment collection is already authorized or unavailable. '+
      'Do not collect payment again.'
     );
    }

    if(
     attempt.status==='ACCEPTED'||
     attempt.paymentState==='CONFIRMED'||
     attempt.paymentState==='NO_PAYMENT_REQUIRED'
    ){
     return {
      id:attempt.id,
      status:attempt.status,
      paymentState:attempt.paymentState,
      duplicate:true
     };
    }

    if(
     !['REGISTERED','UNKNOWN'].includes(attempt.status)||
     attempt.paymentState!=='UNCONFIRMED'
    ){
     throw new ConflictException('Invalid exchange payment state');
    }

    const shift=await tx.posShift.findUnique({
     where:{id:attempt.shiftId}
    });

    if(
     !shift||
     shift.status!=='OPEN'||
     shift.locationId!==attempt.locationId||
     shift.deviceId!==attempt.deviceId
    ){
     throw new ConflictException('Exchange shift unavailable');
    }

    if(action==='AUTHORIZE'){

     const device=await tx.posDevice.findUnique({
      where:{id:attempt.deviceId}
     });

     if(!device?.active||device.locationId!==attempt.locationId){
      throw new ConflictException('Exchange terminal unavailable');
     }

     const payload=attempt.payload as unknown as CreatePosExchangeDto;

     const returned=Math.round(payload.expectedReturnValue*100);
     const replacement=Math.round(payload.expectedReplacementValue*100);

     if(
      payload.idempotencyKey!==key||
      payload.locationId!==attempt.locationId||
      payload.deviceId!==attempt.deviceId||
      payload.shiftId!==attempt.shiftId||
      payload.originalSaleId!==attempt.originalSaleId||
      this.exchangePayloadHash(payload,returned,replacement)!==
       attempt.payloadHash
     ){
      throw new ConflictException('Exchange payload integrity failure');
     }

     const now=new Date();

     const changed=await tx.posExchangeAttempt.updateMany({
      where:{
       id:key,
       status:'REGISTERED',
       paymentState:'UNCONFIRMED',
       reversalStatus:'NONE',
       paymentAuthorizedById:null,
       paymentAuthorizedAt:null
      },
      data:{
       paymentAuthorizedById:u.id,
       paymentAuthorizedAt:now
      }
     });

     if(changed.count!==1){
      throw new ConflictException(
       'Collection authorization unavailable. Do not collect payment.'
      );
     }

     await tx.auditLog.create({
      data:{
       actorId:u.id,
       action:'POS_EXCHANGE_PAYMENT_AUTHORIZED',
       entityType:'PosExchangeAttempt',
       entityId:key,
       after:{
        locationId:attempt.locationId,
        deviceId:attempt.deviceId,
        shiftId:attempt.shiftId,
        authorizedAt:now.toISOString(),
        additionalTenders:JSON.parse(
         JSON.stringify(payload.additionalTenders)
        )
       }
      }
     });

     return {
      id:key,
      status:'REGISTERED',
      paymentState:'UNCONFIRMED',
      paymentAuthorized:true,
      duplicate:false
     };
    }

    if(
     !attempt.paymentAuthorizedAt||
     attempt.paymentAuthorizedById!==u.id
    ){
     throw new ConflictException(
      'Only the original authorized payment operator may confirm. '+
      'Otherwise independent HQ reconciliation is required.'
     );
    }

    const updated=await tx.posExchangeAttempt.update({
     where:{id:key},
     data:{
      status:'UNKNOWN',
      paymentState:'CONFIRMED',
      paymentConfirmedById:u.id,
      paymentConfirmedAt:new Date()
     }
    });

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_EXCHANGE_PAYMENT_CONFIRMED',
      entityType:'PosExchangeAttempt',
      entityId:key,
      after:{
       paymentState:updated.paymentState,
       shiftId:attempt.shiftId,
       locationId:attempt.locationId,
       confirmationType:'MANAGER_ATTESTATION'
      }
     }
    });

    return {
     id:updated.id,
     status:updated.status,
     paymentState:updated.paymentState,
     duplicate:false
    };

   },{
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   }
  ));
 }

  // R10_3D24C_EXCLUSIVE_EXCHANGE_REVERSAL
 async transitionExchangeReversal(
  key:string,
  action:'REQUEST'|'AUTHORIZE'|'CLAIM'|'CONFIRM',
  detail:string,
  u:Principal
 ){

  const hq=u.roles.includes('SUPER_ADMIN');
  const manager=u.roles.includes('BRANCH_MANAGER');

  if(!hq&&!manager){
   throw new ForbiddenException('Manager access required');
  }

  if(action==='AUTHORIZE'&&!hq){
   throw new ForbiddenException('Independent HQ approval required');
  }

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(key)){
   throw new BadRequestException('Invalid exchange identity');
  }

  if(typeof detail!=='string'){
   throw new BadRequestException('Valid evidence or reason required');
  }

  const value=detail.trim();

  if(action==='REQUEST'&&(value.length<10||value.length>500)){
   throw new BadRequestException('Detailed investigation reason required');
  }

  if(action!=='REQUEST'&&(value.length<5||value.length>200)){
   throw new BadRequestException('Evidence reference required');
  }

  const initial=await this.db.posExchangeAttempt.findUnique({
   where:{id:key}
  });

  if(!initial){
   throw new NotFoundException('Exchange attempt not registered');
  }

  this.branchAccess(u,initial.locationId);

  return withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${initial.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-exchange:${key}`})
     )
    `;

    const attempt=await tx.posExchangeAttempt.findUnique({
     where:{id:key}
    });

    if(!attempt){
     throw new NotFoundException('Exchange attempt missing');
    }

    this.branchAccess(u,attempt.locationId);

    if(
     attempt.shiftId!==initial.shiftId||
     attempt.locationId!==initial.locationId||
     attempt.deviceId!==initial.deviceId
    ){
     throw new ConflictException('Exchange identity changed');
    }

    const completed=await tx.posExchange.findUnique({
     where:{idempotencyKey:key}
    });

    if(
     completed||
     !['REGISTERED','UNKNOWN'].includes(attempt.status)
    ){
     throw new ConflictException(
      'Finalized exchange cannot enter reversal'
     );
    }

    if(!['CONFIRMED','UNCONFIRMED'].includes(attempt.paymentState)){
     throw new ConflictException(
      'Exchange does not require a physical payment reversal'
     );
    }

    const payload=attempt.payload as unknown as CreatePosExchangeDto;

    if(
     payload.idempotencyKey!==key||
     payload.locationId!==attempt.locationId||
     payload.deviceId!==attempt.deviceId||
     payload.shiftId!==attempt.shiftId||
     payload.originalSaleId!==attempt.originalSaleId||
     !Array.isArray(payload.additionalTenders)
    ){
     throw new ConflictException('Stored exchange identity mismatch');
    }

    const returned=Math.round(payload.expectedReturnValue*100);
    const replacement=Math.round(payload.expectedReplacementValue*100);

    if(
     !Number.isSafeInteger(returned)||
     !Number.isSafeInteger(replacement)||
     returned<0||
     replacement<=returned||
     this.exchangePayloadHash(payload,returned,replacement)!==attempt.payloadHash
    ){
     throw new ConflictException('Exchange payment integrity mismatch');
    }

    const shift=await tx.posShift.findUnique({
     where:{id:attempt.shiftId}
    });

    if(
     !shift||
     shift.status!=='OPEN'||
     shift.locationId!==attempt.locationId||
     shift.deviceId!==attempt.deviceId
    ){
     throw new ConflictException('Original exchange shift unavailable');
    }


    await this.assertOrdinaryPaymentExecutionAvailable(
     tx,key,'EXCHANGE_REVERSAL'
    );

    // R10_3D24C_REVERSAL_EXECUTION_GATE

    if(action==='REQUEST'){

     if(
      attempt.paymentState==='UNCONFIRMED'&&
      !attempt.paymentAuthorizedById
     ){
      throw new ConflictException(
       'No collection authorization exists. '+
       'Use unpaid exchange reconciliation.'
      );
     }

     if(
      attempt.paymentAuthorizedById&&
      attempt.paymentAuthorizedById!==u.id
     ){
      throw new ForbiddenException(
       'Original collection operator must initiate reversal '+
       'and stop all outstanding collection activity.'
      );
     }
    }

    if(action==='AUTHORIZE'&&
       attempt.paymentAuthorizedById===u.id){
     throw new ForbiddenException(
      'Collection operator cannot approve their own reversal'
     );
    }

    // R10_3D24C_CONFIRMED_COLLECTION_REVERSAL
    if(
     attempt.paymentState!=='CONFIRMED'||
     !attempt.paymentAuthorizedById
    ){
     throw new ConflictException(
      'Confirmed collection required. Uncertain payments '+
      'must use independent payment reconciliation.'
     );
    }

    if(action==='CLAIM'){

     if(
      attempt.reversalStatus!=='AUTHORIZED'||
      attempt.reversalRequestedById!==u.id||
      !attempt.reversalApprovedById||
      !attempt.reversalApprovalEvidence||
      attempt.reversalApprovedById===u.id||
      attempt.reversalExecutionById||
      attempt.reversalExecutionAt
     ){
      throw new ConflictException(
       'Reversal execution unavailable or already claimed. '+
       'Do not perform a physical reversal.'
      );
     }

     const claimedAt=new Date();

     const claim=await tx.posExchangeAttempt.updateMany({
      where:{
       id:key,
       reversalStatus:'AUTHORIZED',
       reversalRequestedById:u.id,
       reversalExecutionById:null,
       reversalExecutionAt:null
      },
      data:{
       reversalExecutionById:u.id,
       reversalExecutionAt:claimedAt
      }
     });

     if(claim.count!==1){
      throw new ConflictException(
       'Reversal execution claim unavailable'
      );
     }

     await tx.auditLog.create({
      data:{
       actorId:u.id,
       action:'POS_EXCHANGE_REVERSAL_EXECUTION_CLAIMED',
       entityType:'PosExchangeAttempt',
       entityId:key,
       after:{
        locationId:attempt.locationId,
        shiftId:attempt.shiftId,
        claimedAt:claimedAt.toISOString(),
        executionEvidence:value,
        additionalTenders:JSON.parse(
         JSON.stringify(payload.additionalTenders)
        )
       }
      }
     });

     return {
      idempotencyKey:key,
      locationId:attempt.locationId,
      deviceId:attempt.deviceId,
      shiftId:attempt.shiftId,
      status:attempt.status,
      paymentState:attempt.paymentState,
      reversalStatus:'AUTHORIZED',
      reversalExecutionById:u.id,
      reversalExecutionAt:claimedAt,
      paymentExecutionAuthorized:true,
      duplicate:false
     };
    }

    if(action==='CONFIRM'&&(
     !attempt.reversalExecutionAt||
     attempt.reversalExecutionById!==u.id||
     !attempt.reversalApprovalEvidence
    )){
     throw new ConflictException(
      'Exclusive reversal execution claim required'
     );
    }

    const expected=
     action==='REQUEST'?'NONE':
     action==='AUTHORIZE'?'REQUESTED':
     'AUTHORIZED';

    const next=
     action==='REQUEST'?'REQUESTED':
     action==='AUTHORIZE'?'AUTHORIZED':
     'CONFIRMED';

    if(attempt.reversalStatus!==expected){
     throw new ConflictException(
      'Reversal state changed. Refresh central status. '+
      'Do not repeat any physical payment operation.'
     );
    }

    if(
     action==='AUTHORIZE'&&
     attempt.reversalRequestedById===u.id
    ){
     throw new ForbiddenException(
      'Requester cannot approve their own reversal'
     );
    }

    if(
     action==='CONFIRM'&&
     attempt.reversalRequestedById!==u.id
    ){
     throw new ForbiddenException(
      'Designated reversal requester must confirm the outcome'
     );
    }

    const now=new Date();

    const data:Prisma.PosExchangeAttemptUpdateManyMutationInput=
     action==='REQUEST'
      ?{
        reversalStatus:next,
        reversalRequestedById:u.id,
        reversalRequestedAt:now,
        reversalRequestReason:value
       }
      :action==='AUTHORIZE'
       ?{
         reversalStatus:next,
         reversalApprovedById:u.id,
         reversalApprovedAt:now,
         reversalApprovalEvidence:value
        }
       :{
         reversalStatus:next,
         reversalConfirmedById:u.id,
         reversalConfirmedAt:now,
         reversalEvidenceReference:value
        };

    const updated=await tx.posExchangeAttempt.updateMany({
     where:{
      id:key,
      status:attempt.status,
      paymentState:attempt.paymentState,
      reversalStatus:expected,
      payloadHash:attempt.payloadHash
     },
     data
    });

    if(updated.count!==1){
     throw new ConflictException('Concurrent reversal transition detected');
    }

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:`POS_EXCHANGE_REVERSAL_${action}`,
      entityType:'PosExchangeAttempt',
      entityId:key,
      before:{
       reversalStatus:expected,
       paymentState:attempt.paymentState
      },
      after:{
       reversalStatus:next,
       locationId:attempt.locationId,
       shiftId:attempt.shiftId,
       detail:value,
       paymentAmount:((replacement-returned)/100).toFixed(2)
      }
     }
    });

    return {
     idempotencyKey:key,
     locationId:attempt.locationId,
     deviceId:attempt.deviceId,
     shiftId:attempt.shiftId,
     status:attempt.status,
     paymentState:attempt.paymentState,
     reversalStatus:next,
     reversalRequestedById:
      action==='REQUEST'?u.id:attempt.reversalRequestedById,
     reversalApprovedById:
      action==='AUTHORIZE'?u.id:attempt.reversalApprovedById,
     reversalConfirmedById:
      action==='CONFIRM'?u.id:attempt.reversalConfirmedById,
     duplicate:false,
     paymentExecutionAuthorized:false
    };

   },{
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   }
  ));
 }
// R10_3D23B_MANAGER_RESOLUTION
 async resolveExchange(
  key:string,
  dto:ResolvePosExchangeDto,
  u:Principal
 ){

  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException(
    'HQ authorization required for exchange cancellation'
   );
  }

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)){
   throw new BadRequestException('Invalid exchange identity');
  }

  const reason=dto.reason.trim();

  if(reason.length<10||reason.length>500){
   throw new BadRequestException(
    'Detailed resolution reason required'
   );
  }

  const initial=await this.db.posExchangeAttempt.findUnique({
   where:{id:key}
  });

  if(!initial){
   throw new NotFoundException('Exchange attempt not registered');
  }

  this.branchAccess(u,initial.locationId);

  return withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${initial.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-exchange:${key}`})
     )
    `;

    const attempt=await tx.posExchangeAttempt.findUnique({
     where:{id:key}
    });

    if(!attempt){
     throw new NotFoundException('Exchange attempt missing');
    }

    this.branchAccess(u,attempt.locationId);

    const exchange=await tx.posExchange.findUnique({
     where:{idempotencyKey:key}
    });

    if(exchange||attempt.status==='ACCEPTED'){
     throw new ConflictException(
      'Accepted exchange cannot be cancelled'
     );
    }

    if(attempt.status==='RESOLVED_NO_EXCHANGE'){

     if(
      attempt.paymentState!==dto.paymentState||
      attempt.resolutionReason!==reason
     ){
      throw new ConflictException(
       'Existing resolution cannot be changed'
      );
     }

     return {
      status:attempt.status,
      idempotencyKey:key,
      locationId:attempt.locationId,
      paymentState:attempt.paymentState,
      resolutionReason:attempt.resolutionReason,
      resolvedById:attempt.resolvedById,
      resolvedAt:attempt.resolvedAt,
      duplicate:true
     };
    }

    if(!['REGISTERED','UNKNOWN'].includes(attempt.status)){
     throw new ConflictException('Invalid attempt status');
    }

    if(
     attempt.paymentState==='CONFIRMED'&&
     dto.paymentState!=='REVERSED'
    ){
     throw new ConflictException(
      'Confirmed payment requires documented reversal'
     );
    }

    if(
     attempt.paymentState==='NO_PAYMENT_REQUIRED'&&
     dto.paymentState!=='NO_PAYMENT_REQUIRED'
    ){
     throw new ConflictException('Payment state mismatch');
    }

    if(
     attempt.paymentState==='UNCONFIRMED'&&
     !['NOT_COLLECTED','REVERSED'].includes(dto.paymentState)
    ){
     throw new ConflictException(
      'Physical payment outcome must be reconciled'
     );
    }

    if(
     dto.paymentState==='REVERSED'&&
     (!dto.evidenceReference||
      dto.evidenceReference.trim().length<5)
    ){
     throw new BadRequestException(
      'Payment reversal evidence reference required'
     );
    }

        // R10_3D24C_EXCHANGE_REVERSAL_RESOLUTION_GUARD

// R10_3D24C_INDEPENDENT_REVERSAL_FINALIZATION

    if(dto.paymentState==='REVERSED'){

     if(
      attempt.reversalStatus!=='CONFIRMED'||
      attempt.paymentState!=='CONFIRMED'||
      !attempt.reversalRequestedById||
      !attempt.reversalApprovedById||
      !attempt.reversalApprovedAt||
      !attempt.reversalExecutionById||
      !attempt.reversalExecutionAt||
      !attempt.reversalConfirmedById||
      !attempt.reversalConfirmedAt||
      !attempt.reversalApprovalEvidence||
      !attempt.reversalEvidenceReference||
      attempt.reversalExecutionById!==attempt.reversalRequestedById||
      attempt.reversalExecutionById===attempt.reversalApprovedById||
      attempt.reversalExecutionAt<attempt.reversalApprovedAt||
      attempt.reversalConfirmedAt<attempt.reversalExecutionAt||
      attempt.reversalEvidenceReference!==dto.evidenceReference?.trim()
     ){
      throw new ConflictException(
       'Complete verified reversal evidence required'
      );
     }

     const pending=await tx.posPaymentReconciliation.findFirst({
      where:{
       exchangeAttemptId:key,
       status:'PENDING'
      },
      select:{id:true}
     });

     if(pending){
      throw new ConflictException(
       'Pending investigation prevents finalization'
      );
     }

     if(
      attempt.reversalConfirmedById!==attempt.reversalExecutionById
     ){

      const independent=await tx.posPaymentReconciliation.findFirst({
       where:{
        exchangeAttemptId:key,
        kind:'EXCHANGE_REVERSAL',
        status:'APPROVED',
        proposedOutcome:'REVERSED',
        paymentOperatorId:attempt.reversalExecutionById,
        reviewedById:attempt.reversalConfirmedById,
        reviewedAt:attempt.reversalConfirmedAt,
        evidenceReference:attempt.reversalEvidenceReference,
        payloadHash:attempt.payloadHash,
        locationId:attempt.locationId,
        deviceId:attempt.deviceId,
        shiftId:attempt.shiftId,
        originalPaymentState:'CONFIRMED',
        originalReversalStatus:'AUTHORIZED'
       }
      });

      if(!independent){
       throw new ConflictException(
        'Approved independent reversal evidence unavailable'
       );
      }

     }

     if(
      attempt.reversalExecutionById===u.id||
      attempt.reversalConfirmedById===u.id
     ){
      throw new ForbiddenException(
       'Reversal executor or confirmer cannot finalize this resolution'
      );
     }

    }else{

     if(attempt.reversalStatus!=='NONE'){
      throw new ConflictException(
       'Active reversal cannot be bypassed'
      );
     }

     if(dto.paymentState==='NOT_COLLECTED'){
      throw new ConflictException(
       'Uncertain collection requires dedicated HQ reconciliation'
      );
     }

    }

const updated=await tx.posExchangeAttempt.update({
     where:{id:key},
     data:{
      status:'RESOLVED_NO_EXCHANGE',
      paymentState:dto.paymentState,
      resolutionReason:reason,
      resolvedById:u.id,
      resolvedAt:new Date()
     }
    });

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_EXCHANGE_RESOLVED_WITHOUT_SALE',
      entityType:'PosExchangeAttempt',
      entityId:key,
      before:{
       status:attempt.status,
       paymentState:attempt.paymentState
      },
      after:{
       status:updated.status,
       paymentState:updated.paymentState,
       reason,
       evidenceReference:dto.evidenceReference?.trim()||null,
       locationId:attempt.locationId,
       shiftId:attempt.shiftId
      }
     }
    });

    return {
     status:updated.status,
     idempotencyKey:key,
     locationId:updated.locationId,
     paymentState:updated.paymentState,
     resolutionReason:updated.resolutionReason,
     resolvedById:updated.resolvedById,
     resolvedAt:updated.resolvedAt,
     duplicate:false
    };

   },{
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:15000
   }
  ));
 }

 async resumeExchange(key:string,u:Principal){

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager authorization required');
  }

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)){
   throw new BadRequestException('Invalid exchange identity');
  }

  const attempt=await this.db.posExchangeAttempt.findUnique({
   where:{id:key}
  });

  if(!attempt){
   throw new NotFoundException('Exchange attempt not registered');
  }

  this.branchAccess(u,attempt.locationId);
   // R10_3D24C_EXCHANGE_RESUME_EXCLUSION
   if(attempt.reversalStatus!=='NONE'){
    throw new ConflictException(
     'Exchange is reserved for reversal reconciliation'
    );
   }


  if(attempt.status==='ACCEPTED'){
   return this.exchangeStatus(key,u);
  }

  if(!['REGISTERED','UNKNOWN'].includes(attempt.status)){
   throw new ConflictException('Exchange cannot be resumed');
  }

  if(!['CONFIRMED','NO_PAYMENT_REQUIRED'].includes(
   attempt.paymentState
  )){
   throw new ConflictException(
    'Reconcile existing payment before resuming'
   );
  }

  const payload=attempt.payload as unknown as CreatePosExchangeDto;

  if(payload.idempotencyKey!==key){
   throw new ConflictException('Stored exchange identity mismatch');
  }

  await this.createExchange(payload,u);

  return this.exchangeStatus(key,u);
 }

 // R10_3D23B_ATOMIC_EXCHANGE
 async createExchange(
  dto:CreatePosExchangeDto,
  u:Principal,
  quoteOnly=false
 ){

  if(runtimeSetting('POS_EXCHANGE_ENABLED')!=='true'){
   throw new ForbiddenException('Exchange checkout is not enabled');
  }

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager authorization required');
  }

  this.branchAccess(u,dto.locationId);

  const cents=(value:number)=>{
   const result=Math.round(value*100);

   if(
    !Number.isFinite(value)||
    !Number.isSafeInteger(result)||
    result<0||
    result>999999999999||
    Math.abs(value*100-result)>0.00001
   ){
    throw new BadRequestException('Invalid monetary amount');
   }

   return result;
  };

  const decimal=(value:number)=>
   new Prisma.Decimal(value).div(100);

  const fmt=(value:number)=>
   (value/100).toFixed(2);

  if(
   !dto.returnLines.length||
   !dto.replacementLines.length||
   dto.returnLines.length>100||
   dto.replacementLines.length>100
  ){
   throw new BadRequestException('Invalid exchange merchandise');
  }

  if(
   new Set(dto.replacementLines.map(l=>l.variantId)).size
   !==dto.replacementLines.length
  ){
   throw new BadRequestException('Duplicate replacement variants');
  }

  for(const line of [
   ...dto.returnLines,
   ...dto.replacementLines
  ]){
   if(
    !Number.isSafeInteger(line.quantity)||
    line.quantity<=0||
    line.quantity>1000
   ){
    throw new BadRequestException('Invalid merchandise quantity');
   }
  }

  for(const tender of dto.additionalTenders){
   this.assertPhysicalTender(tender.type);

   if(cents(tender.amount)<=0){
    throw new BadRequestException('Positive tender required');
   }

   if(
    tender.type!=='CASH'&&
    !tender.reference?.trim()
   ){
    throw new BadRequestException('Payment reference required');
   }
  }

  const expectedReturn=cents(dto.expectedReturnValue);
  const expectedReplacement=cents(dto.expectedReplacementValue);

  const payloadHash=this.exchangePayloadHash(dto,expectedReturn,expectedReplacement);

  return withPosTransactionRetry(()=>this.db.$transaction(
   async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-shift-id:${dto.shiftId}`})
     )
    `;

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext(${`pos-exchange:${dto.idempotencyKey}`})
     )
    `;

    const existing=await tx.posExchange.findUnique({
     where:{idempotencyKey:dto.idempotencyKey},
     include:{
      return:{include:{lines:true}},
      replacementSale:{include:{lines:true,tenders:true}}
     }
    });

    if(existing){
     if(quoteOnly){
      throw new ConflictException(
       'Quotation identity already used'
      );
     }
     this.branchAccess(u,existing.return.locationId);

     if(existing.replacementSale.payloadHash!==payloadHash){
      throw new ConflictException(
       'Exchange identity reused with different details'
      );
     }

     return {...existing,duplicate:true};
    }

    // R10_3D23B_REQUIRED_REGISTRATION
    if(!quoteOnly){

     const attempt=await tx.posExchangeAttempt.findUnique({
      where:{id:dto.idempotencyKey}
     });

     if(!attempt){
      throw new ConflictException(
       'Central exchange registration required'
      );
     }

     this.branchAccess(u,attempt.locationId);
      // R10_3D24C_EXCHANGE_COMPLETION_EXCLUSION
      if(attempt.reversalStatus!=='NONE'){
       throw new ConflictException(
        'Exchange reversal investigation is active'
       );
      }


     if(
      attempt.payloadHash!==payloadHash||
      attempt.locationId!==dto.locationId||
      attempt.shiftId!==dto.shiftId||
      attempt.deviceId!==dto.deviceId||
      attempt.originalSaleId!==dto.originalSaleId
     ){
      throw new ConflictException(
       'Exchange differs from registered transaction'
      );
     }

     if(!['REGISTERED','UNKNOWN'].includes(attempt.status)){
      throw new ConflictException(
       'Exchange attempt is not eligible for submission'
      );
     }

     const requiredPayment=Math.max(
      0,expectedReplacement-expectedReturn
     );

     if(
      requiredPayment>0&&
      attempt.paymentState!=='CONFIRMED'
     ){
      throw new ConflictException(
       'Additional payment confirmation required'
      );
     }

     if(
      requiredPayment===0&&
      attempt.paymentState!=='NO_PAYMENT_REQUIRED'
     ){
      throw new ConflictException(
       'Exchange payment state mismatch'
      );
     }
    }

const original=await tx.posSale.findUnique({
     where:{id:dto.originalSaleId}
    });

    if(
     !original||
     original.status!=='ACCEPTED'||
     original.locationId!==dto.locationId
    ){
     throw new ConflictException(
      'Accepted original sale at this branch required'
     );
    }

    const device=await tx.posDevice.findUnique({
     where:{id:dto.deviceId}
    });

    if(
     !device||
     !device.active||
     device.locationId!==dto.locationId
    ){
     throw new ConflictException('Invalid exchange device');
    }

    const shift=await tx.posShift.findUnique({
     where:{id:dto.shiftId}
    });

    if(
     !shift||
     shift.status!=='OPEN'||
     shift.deviceId!==device.id||
     shift.locationId!==dto.locationId
    ){
     throw new ConflictException('Open branch shift required');
    }

    const returnKey=`exchange:${dto.idempotencyKey}`;

    const priorReturn=await tx.posReturn.findUnique({
     where:{idempotencyKey:returnKey}
    });

    if(priorReturn){
     throw new ConflictException(
      'Exchange return identity already exists'
     );
    }

    const ret=await this.returnSaleInTransaction({
     saleId:original.id,
     idempotencyKey:returnKey,
     reason:dto.reason.trim(),
     lines:dto.returnLines
    },u,tx);

    const returnLines=await tx.posReturnLine.findMany({
     where:{returnId:ret.id}
    });

    const returnValue=returnLines.reduce(
     (sum,line)=>sum+cents(line.refundAmount.toNumber()),
     0
    );

    // R11_D3_EXCHANGE_NET_INTEGRITY

    if(
     !Number.isSafeInteger(returnValue)||
     returnValue<0||
     returnValue>999999999999
    ){
     throw new ConflictException(
      'Invalid original net exchange entitlement'
     );
    }

    if(!quoteOnly&&returnValue!==expectedReturn){
     throw new ConflictException(
      'Original return value changed. Refresh exchange.'
     );
    }

    const replacements=[] as {
     variantId:string;
     quantity:number;
     priceCents:number;
     unitCostAtSale:Prisma.Decimal|null;
     balanceId:string;
    }[];

    for(const line of [...dto.replacementLines].sort(
     (a,b)=>a.variantId.localeCompare(b.variantId)
    )){
     await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
       hashtext(${dto.locationId+':'+line.variantId})
      )
     `;

      // R10_3D23B_REPLACEMENT_PRODUCT_GUARD
     const variant=await tx.productVariant.findUnique({
      where:{id:line.variantId},
      include:{product:true}
     });

     if(
      !variant?.active||
      !variant.product.active||
      !['FOOTWEAR','ACCESSORY'].includes(
       variant.product.enterpriseItemClass
      )
     ){
      throw new ConflictException(
       'Replacement variant inactive or non-trade'
      );
     }

     const balance=await tx.stockBalance.findUnique({
      where:{
       locationId_variantId:{
        locationId:dto.locationId,
        variantId:line.variantId
       }
      }
     });

     if(!balance){
      throw new ConflictException('Replacement stock unavailable');
     }

     const retailPosition=await inventoryPosition(tx,balance);

     const available=retailPosition.integrityValid
      ?retailPosition.retailAvailable
      :0;

     if(available<line.quantity){
      throw new ConflictException(
       'Insufficient replacement stock'
      );
     }

     replacements.push({
      unitCostAtSale:variant.cost,
      variantId:line.variantId,
      quantity:line.quantity,
      priceCents:cents(variant.price.toNumber()),
      balanceId:balance.id
     });
    }

    const replacementValue=replacements.reduce(
     (sum,line)=>sum+line.quantity*line.priceCents,
     0
    );

    if(
     !Number.isSafeInteger(replacementValue)||
     replacementValue<=0||
     replacementValue>999999999999||
     (!quoteOnly&&replacementValue!==expectedReplacement)
    ){
     throw new ConflictException(
      'Replacement price changed. Refresh exchange.'
     );
    }

    const credit=Math.min(returnValue,replacementValue);

    const additionalPayment=Math.max(
     0,replacementValue-returnValue
    );

    const residualRefund=Math.max(
     0,returnValue-replacementValue
    );

    if(
     credit+residualRefund!==returnValue||
     credit+additionalPayment!==replacementValue||
     additionalPayment<0||
     residualRefund<0||
     (additionalPayment>0&&residualRefund>0)
    ){
     throw new ConflictException(
      'Exchange financial allocation requires reconciliation'
     );
    }

    // R10_3D23B_EXCHANGE_QUOTE
    if(quoteOnly){
     throw new ExchangeQuoteRollback({
      returnValue:fmt(returnValue),
      replacementValue:fmt(replacementValue),
      exchangeCredit:fmt(credit),
      additionalPayment:fmt(additionalPayment),
      residualRefund:fmt(residualRefund),
      replacementLines:replacements.map(line=>({
       variantId:line.variantId,
       quantity:line.quantity,
       unitPrice:fmt(line.priceCents)
      }))
     });
    }

    const suppliedPayment=dto.additionalTenders.reduce(
     (sum,tender)=>sum+cents(tender.amount),0
    );

    if(suppliedPayment!==additionalPayment){
     throw new BadRequestException(
      'Additional payment must equal exchange difference'
     );
    }

    const tenders:{
     type:PosTenderType;
     amount:Prisma.Decimal;
     reference?:string;
    }[]=dto.additionalTenders.map(tender=>({
     type:tender.type,
     amount:decimal(cents(tender.amount)),
     reference:tender.reference?.trim()
    }));

    if(credit>0){
     tenders.push({
      type:'EXCHANGE_CREDIT',
      amount:decimal(credit),
      reference:ret.id
     });
    }

    const sale=await tx.posSale.create({
     data:{
      deviceId:device.id,
      localSaleId:dto.idempotencyKey,
      payloadHash,
      locationId:dto.locationId,
      shiftId:shift.id,
      cashierId:shift.cashierId,
      status:'ACCEPTED',
      soldAt:new Date(),
      total:decimal(replacementValue),
      lines:{
       create:replacements.map(line=>({
        unitCostAtSale:line.unitCostAtSale,
        variantId:line.variantId,
        quantity:line.quantity,
        unitPrice:decimal(line.priceCents)
       }))
      },
      tenders:{create:tenders}
     }
    });

    for(const line of replacements){
     await tx.stockBalance.update({
      where:{id:line.balanceId},
      data:{
       onHand:{decrement:line.quantity},
       version:{increment:1}
      }
     });

     await tx.stockMovement.create({
      data:{
       locationId:dto.locationId,
       variantId:line.variantId,
       type:'SALE',
       quantityDelta:-line.quantity,
       referenceType:'POS_SALE',
       referenceId:sale.id,
       idempotencyKey:`pos:${sale.id}:${line.variantId}`,
       actorId:u.id
      }
     });
    }

    const exchange=await tx.posExchange.create({
     data:{
      returnId:ret.id,
      replacementSaleId:sale.id,
      idempotencyKey:dto.idempotencyKey,
      approvedById:u.id
     }
    });

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_EXCHANGE_COMPLETED',
      entityType:'PosExchange',
      entityId:exchange.id,
      after:{
       originalSaleId:original.id,
       returnId:ret.id,
       replacementSaleId:sale.id,
       locationId:dto.locationId,
       shiftId:shift.id,
       returnValue:fmt(returnValue),
       replacementValue:fmt(replacementValue),
       exchangeCredit:fmt(credit),
       additionalPayment:fmt(additionalPayment),
       residualRefund:fmt(residualRefund)
      }
     }
    });

    // R10_3D23B_EXCHANGE_LOYALTY
    const originalCustomer=await tx.saleCustomerLink.findUnique({
     where:{saleId:original.id}
    });

    if(originalCustomer){

     await tx.saleCustomerLink.create({
      data:{
       saleId:sale.id,
       customerId:originalCustomer.customerId,
       linkedById:u.id
      }
     });

     const rate=pointsPer100();

     const earnedPoints=
      Math.floor(replacementValue/10000)*rate;

     if(
      !Number.isSafeInteger(earnedPoints)||
      earnedPoints<0||
      earnedPoints>2147483647
     ){
      throw new ConflictException(
       'Invalid replacement loyalty award'
      );
     }

     if(earnedPoints>0){

      await tx.loyaltyLedgerEntry.create({
       data:{
        customerId:originalCustomer.customerId,
        saleId:sale.id,
        points:earnedPoints,
        reason:'SALE_EARN'
       }
      });
     }

     await tx.auditLog.create({
      data:{
       actorId:u.id,
       action:'POS_EXCHANGE_CUSTOMER_LOYALTY',
       entityType:'PosSale',
       entityId:sale.id,
       after:{
        originalSaleId:original.id,
        customerId:originalCustomer.customerId,
        replacementValue:fmt(replacementValue),
        exchangeCredit:fmt(credit),
        awardedPoints:earnedPoints
       }
      }
     });
    }

// R10_3D23B_ATOMIC_ATTEMPT_FINALIZATION
    const finalized=await tx.posExchangeAttempt.updateMany({
     where:{
      id:dto.idempotencyKey,
      payloadHash,
      status:{in:['REGISTERED','UNKNOWN']},
       reversalStatus:'NONE',
      paymentState:{
       in:['CONFIRMED','NO_PAYMENT_REQUIRED']
      }
     },
     data:{
      status:'ACCEPTED',
      resolvedById:u.id,
      resolvedAt:new Date(),
      resolutionReason:'Exchange committed atomically'
     }
    });

    if(finalized.count!==1){
     throw new ConflictException(
      'Central exchange finalization failed'
     );
    }

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'POS_EXCHANGE_ATTEMPT_FINALIZED',
      entityType:'PosExchangeAttempt',
      entityId:dto.idempotencyKey,
      after:{
       status:'ACCEPTED',
       exchangeId:exchange.id,
       returnId:ret.id,
       replacementSaleId:sale.id
      }
     }
    });

return {
     ...exchange,
     duplicate:false,
     originalSaleId:original.id,
     returnValue:fmt(returnValue),
     replacementValue:fmt(replacementValue),
     exchangeCredit:fmt(credit),
     additionalPayment:fmt(additionalPayment),
     residualRefund:fmt(residualRefund)
    };

   },{
    isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
    timeout:30000
   }
  ));
 }

 // R10_3D23B_EXCHANGE_RECOVERY
 // R10_3D23B_EXCHANGE_ACCOUNTING
 private async exchangeCreditsByReturn(
  returnIds:string[]
 ):Promise<Map<string,number>>{

  const result=new Map<string,number>();

  const ids=[...new Set(returnIds)];

  if(!ids.length)return result;

  const exchanges=await this.db.posExchange.findMany({
   where:{
    returnId:{in:ids}
   },
   select:{
    returnId:true,
    replacementSale:{
     select:{
      status:true,
      tenders:{
       where:{type:'EXCHANGE_CREDIT'},
       select:{amount:true}
      }
     }
    }
   }
  });

  for(const exchange of exchanges){

   if(exchange.replacementSale.status!=='ACCEPTED'){
    throw new ConflictException(
     'Exchange replacement sale requires reconciliation'
    );
   }

   const credit=exchange.replacementSale.tenders.reduce(
    (sum,tender)=>
     sum+Math.round(tender.amount.toNumber()*100),
    0
   );

   result.set(exchange.returnId,credit);
  }

  return result;
 }

 private netRefundDue(
  grossCents:number,
  creditCents:number
 ):number{

  if(
   !Number.isSafeInteger(grossCents)||
   !Number.isSafeInteger(creditCents)||
   grossCents<0||
   creditCents<0||
   creditCents>grossCents
  ){
   throw new ConflictException(
    'Invalid exchange refund allocation'
   );
  }

  return grossCents-creditCents;
 }

  // R10_3D24C_CENTRAL_EXCHANGE_DISCOVERY
 async pendingExchangeAttempts(
  locationId:string,
  u:Principal
 ){

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager access required');
  }

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(locationId||'')){
   throw new BadRequestException('Valid branch required');
  }

  this.branchAccess(u,locationId);

  const unresolvedIds=await this.db.$queryRaw<{id:string}[]>`
    SELECT id FROM "PosExchangeAttempt" WHERE "locationId"=${locationId}::uuid
      AND status NOT IN ('ACCEPTED','RESOLVED_NO_EXCHANGE') AND NOT r26_exchange_reconciled(id)
    ORDER BY "createdAt",id LIMIT 201
  `;
  const attempts=await this.db.posExchangeAttempt.findMany({
   where:{
    locationId,id:{in:unresolvedIds.map(row=>row.id)},
    status:{
     notIn:['ACCEPTED','RESOLVED_NO_EXCHANGE']
    }
   },
   orderBy:[
    {createdAt:'asc'},
    {id:'asc'}
   ],
   take:201,
   select:{
    id:true,
    originalSaleId:true,
    locationId:true,
    deviceId:true,
    shiftId:true,
    registeredById:true,
    status:true,
    paymentState:true,
    reversalStatus:true,
    reversalRequestedById:true,
    reversalRequestedAt:true,
    reversalRequestReason:true,
    // R10_3D24C_EXECUTION_DISCOVERY
    paymentAuthorizedById:true,
    paymentAuthorizedAt:true,
    reversalApprovalEvidence:true,
    reversalExecutionById:true,
    reversalExecutionAt:true,
    reversalApprovedById:true,
    reversalApprovedAt:true,
    reversalConfirmedById:true,
    reversalConfirmedAt:true,
    reversalEvidenceReference:true,
    createdAt:true,
    updatedAt:true
   }
  });

  // R10_3D24C_PENDING_EXCHANGE_PERMISSIONS

  const ids=attempts.slice(0,200).map(a=>a.id);

  const cases=await this.db.posPaymentReconciliation.findMany({
   where:{
    exchangeAttemptId:{in:ids},
    OR:[
     {status:'PENDING'},
     {executionAbandoned:true}
    ]
   },
   select:{
    exchangeAttemptId:true,
    kind:true,
    status:true,
    proposedOutcome:true,
    executionAbandoned:true
   }
  });

  const pendingIds=new Set(
   cases.filter(c=>c.status==='PENDING')
    .map(c=>c.exchangeAttemptId)
  );

  const abandonedReversalIds=new Set(
   cases.filter(c=>
    c.kind==='EXCHANGE_REVERSAL'&&
    c.proposedOutcome==='NOT_REVERSED'&&
    c.executionAbandoned
   ).map(c=>c.exchangeAttemptId)
  );

  const abandonedCollectionIds=new Set(
   cases.filter(c=>
    c.kind==='EXCHANGE_COLLECTION'&&
    c.proposedOutcome==='NOT_COLLECTED'&&
    c.executionAbandoned
   ).map(c=>c.exchangeAttemptId)
  );

  const records=attempts.slice(0,200).map(attempt=>({
   investigationPending:pendingIds.has(attempt.id),
   collectionExecutionAbandoned:
    abandonedCollectionIds.has(attempt.id),
   reversalExecutionAbandoned:
    abandonedReversalIds.has(attempt.id),
   ...attempt,
   idempotencyKey:attempt.id,
   canResume:
     !pendingIds.has(attempt.id)&&
    attempt.reversalStatus==='NONE'&&
    ['CONFIRMED','NO_PAYMENT_REQUIRED'].includes(attempt.paymentState),
   canRequestReversal:
     !pendingIds.has(attempt.id)&&
     !abandonedReversalIds.has(attempt.id)&&
    attempt.reversalStatus==='NONE'&&
    attempt.paymentState==='CONFIRMED'&&
    attempt.paymentAuthorizedById===u.id,
   canAuthorizeReversal:
     !pendingIds.has(attempt.id)&&
     !abandonedReversalIds.has(attempt.id)&&
    u.roles.includes('SUPER_ADMIN')&&
    attempt.reversalStatus==='REQUESTED'&&
    attempt.paymentState==='CONFIRMED'&&
    attempt.reversalRequestedById!==u.id&&
    attempt.paymentAuthorizedById!==u.id,
   canClaimReversal:
     !pendingIds.has(attempt.id)&&
     !abandonedReversalIds.has(attempt.id)&&
    attempt.reversalStatus==='AUTHORIZED'&&
    attempt.paymentState==='CONFIRMED'&&
    attempt.reversalRequestedById===u.id&&
    attempt.paymentAuthorizedById===u.id&&
    !!attempt.reversalApprovalEvidence&&
    !attempt.reversalExecutionById&&
    !attempt.reversalExecutionAt,
   canConfirmReversal:
     !pendingIds.has(attempt.id)&&
     !abandonedReversalIds.has(attempt.id)&&
    attempt.reversalStatus==='AUTHORIZED'&&
    attempt.paymentState==='CONFIRMED'&&
    attempt.reversalRequestedById===u.id&&
    attempt.reversalExecutionById===u.id&&
    !!attempt.reversalExecutionAt,
   canFinalizeReversal:
     !pendingIds.has(attempt.id)&&
    u.roles.includes('SUPER_ADMIN')&&
    attempt.reversalStatus==='CONFIRMED'&&
    !!attempt.reversalExecutionAt&&
    !!attempt.reversalEvidenceReference&&
    // R10_3D24C_INDEPENDENT_FINALIZER_DISCOVERY
    !!attempt.reversalConfirmedById&&
    !!attempt.reversalExecutionById&&
    !!attempt.reversalApprovalEvidence&&
    attempt.reversalExecutionById!==u.id&&
    attempt.reversalConfirmedById!==u.id,
   paymentExecutionAuthorized:false
  }));

  return {
   locationId,
   records,
   truncated:attempts.length>200,
   returnedCount:records.length,
   fetchedAt:new Date().toISOString()
  };
 }
async exchangeStatus(key:string,u:Principal){

  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager authorization required');
  }

  if(!/^[0-9a-f-]{36}$/i.test(key)){
   throw new BadRequestException('Invalid exchange identity');
  }

  const exchange=await this.db.posExchange.findUnique({
   where:{idempotencyKey:key},
   include:{
    return:{
     include:{
      lines:true,
      settlements:true
     }
    },
    replacementSale:{
     include:{
      lines:true,
      tenders:true
     }
    }
   }
  });

  // R10_3D24C_ACCEPTED_CANONICAL_PAYLOAD_INTEGRITY

  const verifyStoredExchangePayload=(
   attempt:Prisma.PosExchangeAttemptGetPayload<{}>
  )=>{

   // R10_3D24C_PENDING_EXCHANGE_PAYLOAD_VERIFICATION

   const storedPayload=attempt.payload as any;

   if(
    !storedPayload||
    storedPayload.idempotencyKey!==attempt.id||
    storedPayload.originalSaleId!==attempt.originalSaleId||
    storedPayload.locationId!==attempt.locationId||
    storedPayload.deviceId!==attempt.deviceId||
    storedPayload.shiftId!==attempt.shiftId||
    !Array.isArray(storedPayload.additionalTenders)||
    !Number.isFinite(Number(storedPayload.expectedReturnValue))||
    !Number.isFinite(Number(storedPayload.expectedReplacementValue))
   ){
    throw new ConflictException(
     'Central exchange payload identity failed'
    );
   }

   // R10_3D24C_CANONICAL_STATUS_PAYLOAD_HASH

   const storedReturnCents=Math.round(
    Number(storedPayload.expectedReturnValue)*100
   );

   const storedReplacementCents=Math.round(
    Number(storedPayload.expectedReplacementValue)*100
   );

   if(
    typeof storedPayload.expectedReturnValue!=='number'||
    typeof storedPayload.expectedReplacementValue!=='number'||
    !Number.isSafeInteger(storedReturnCents)||
    !Number.isSafeInteger(storedReplacementCents)||
    storedReturnCents<0||
    storedReplacementCents<=0||
    Math.abs(
     storedPayload.expectedReturnValue*100-storedReturnCents
    )>0.000001||
    Math.abs(
     storedPayload.expectedReplacementValue*100-storedReplacementCents
    )>0.000001||
    !Array.isArray(storedPayload.returnLines)||
    !Array.isArray(storedPayload.replacementLines)||
    this.exchangePayloadHash(
     storedPayload as CreatePosExchangeDto,
     storedReturnCents,
     storedReplacementCents
    )!==attempt.payloadHash
   ){
    throw new ConflictException(
     'Central exchange canonical payload integrity failure'
    );
   }


   return {
    returnCents:storedReturnCents,
    replacementCents:storedReplacementCents
   };
  };


  // R10_3D23B_PENDING_STATUS
  if(!exchange){

   const attempt=await this.db.posExchangeAttempt.findUnique({
    where:{id:key}
   });

   if(!attempt){
    return {
     found:false,
     status:'NOT_FOUND',
     idempotencyKey:key
    };
   }

   this.branchAccess(u,attempt.locationId);

   if(attempt.status==='ACCEPTED'){
    throw new ConflictException(
     'Accepted attempt has no exchange record'
    );
   }

   verifyStoredExchangePayload(attempt);
   const [disposition]=await this.db.$queryRaw<{releaseId:string;resolvedAt:Date;resolvedById:string;resolutionReason:string;counterJournalId:string;counterEvidenceReference:string}[]>`
     SELECT r.id AS "releaseId",r."releasedAt" AS "resolvedAt",r."releasedById" AS "resolvedById",
       r."releaseNote" AS "resolutionReason",q."counterJournalId",q."counterEvidenceReference"
     FROM "R26ExchangeReleaseEvidence" q JOIN "PosFinancialCorrectionRelease" r ON r.id=q."releaseId"
     WHERE q."exchangeAttemptId"=${key}::uuid AND r26_exchange_reconciled(q."exchangeAttemptId")
   `;
   if(disposition){
    return {found:true,centralAttemptVerified:true,integrityVerified:true,financialCorrectionReleased:true,
      paymentExecutionAuthorized:false,status:'RESOLVED_NO_EXCHANGE',paymentState:'CORRECTION_RECONCILED',
      originalStatus:attempt.status,originalPaymentState:attempt.paymentState,reversalStatus:attempt.reversalStatus,
      idempotencyKey:key,locationId:attempt.locationId,deviceId:attempt.deviceId,shiftId:attempt.shiftId,
      originalSaleId:attempt.originalSaleId,correctionReleaseId:disposition.releaseId,
      resolvedAt:disposition.resolvedAt,resolvedById:disposition.resolvedById,resolutionReason:disposition.resolutionReason,
      counterJournalId:disposition.counterJournalId,counterEvidenceReference:disposition.counterEvidenceReference,
      canConfirmCollection:false,canRequestReversal:false,canClaimReversal:false,canResume:false,financialHold:false};
   }

   // R10_3D24C_EXCHANGE_STATUS_CONTRACT

   const [pendingCase,abandonedCollection,abandonedReversal]=
    await Promise.all([
     this.db.posPaymentReconciliation.findFirst({
      where:{exchangeAttemptId:key,status:'PENDING'},
      select:{id:true}
     }),
     this.db.posPaymentReconciliation.findFirst({
      where:{
       exchangeAttemptId:key,
       kind:'EXCHANGE_COLLECTION',
       proposedOutcome:'NOT_COLLECTED',
       executionAbandoned:true
      },
      select:{id:true}
     }),
     this.db.posPaymentReconciliation.findFirst({
      where:{
       exchangeAttemptId:key,
       kind:'EXCHANGE_REVERSAL',
       proposedOutcome:'NOT_REVERSED',
       executionAbandoned:true
      },
      select:{id:true}
     })
    ]);

   return {
    found:true,
    centralAttemptVerified:true,
    investigationPending:!!pendingCase,
    collectionExecutionAbandoned:!!abandonedCollection,
    reversalExecutionAbandoned:!!abandonedReversal,

    canConfirmCollection:
     ['REGISTERED','UNKNOWN'].includes(attempt.status)&&
     attempt.paymentState==='UNCONFIRMED'&&
     attempt.reversalStatus==='NONE'&&
     attempt.paymentAuthorizedById===u.id&&
     !!attempt.paymentAuthorizedAt&&
     !attempt.paymentConfirmedAt&&
     !pendingCase&&
     !abandonedCollection,

    status:attempt.status,
    idempotencyKey:key,
    paymentState:attempt.paymentState,
     reversalStatus:attempt.reversalStatus,
     reversalRequestedById:attempt.reversalRequestedById,
     reversalRequestedAt:attempt.reversalRequestedAt,
     reversalRequestReason:attempt.reversalRequestReason,
     reversalApprovedById:attempt.reversalApprovedById,
     reversalApprovedAt:attempt.reversalApprovedAt,
     paymentAuthorizedById:attempt.paymentAuthorizedById,
     paymentAuthorizedAt:attempt.paymentAuthorizedAt,
     reversalApprovalEvidence:attempt.reversalApprovalEvidence,
     reversalExecutionById:attempt.reversalExecutionById,
     reversalExecutionAt:attempt.reversalExecutionAt,
     canRequestReversal:
       !pendingCase&&
       !abandonedReversal&&
      ['REGISTERED','UNKNOWN'].includes(attempt.status)&&
      attempt.reversalStatus==='NONE'&&
      attempt.paymentState==='CONFIRMED'&&
      attempt.paymentAuthorizedById===u.id,
     canClaimReversal:
       !pendingCase&&
       !abandonedReversal&&
      ['REGISTERED','UNKNOWN'].includes(attempt.status)&&
      attempt.reversalStatus==='AUTHORIZED'&&
      attempt.paymentState==='CONFIRMED'&&
      attempt.reversalRequestedById===u.id&&
      attempt.paymentAuthorizedById===u.id&&
      !!attempt.reversalApprovalEvidence&&
      !attempt.reversalExecutionAt&&
      !attempt.reversalExecutionById,
     canConfirmReversal:
       !pendingCase&&
       !abandonedReversal&&
      ['REGISTERED','UNKNOWN'].includes(attempt.status)&&
      attempt.reversalStatus==='AUTHORIZED'&&
      attempt.paymentState==='CONFIRMED'&&
      attempt.reversalRequestedById===u.id&&
      attempt.reversalExecutionById===u.id&&
      !!attempt.reversalExecutionAt,
     reversalConfirmedById:attempt.reversalConfirmedById,
     reversalConfirmedAt:attempt.reversalConfirmedAt,
     reversalEvidenceReference:attempt.reversalEvidenceReference,
     paymentExecutionAuthorized:false,
    locationId:attempt.locationId,
    deviceId:attempt.deviceId,
    shiftId:attempt.shiftId,
    originalSaleId:attempt.originalSaleId,
    registeredAt:attempt.createdAt,
    resolvedAt:attempt.resolvedAt,
    resolutionReason:attempt.resolutionReason,
    resolvedById:attempt.resolvedById
   };
  }

  this.branchAccess(u,exchange.return.locationId);

  // R10_3D23B_AUTHORITATIVE_STATUS

  const acceptedAttempt=await this.db.posExchangeAttempt.findUnique({
   where:{id:key}
  });

  if(
   !acceptedAttempt||
   acceptedAttempt.status!=='ACCEPTED'||
    acceptedAttempt.reversalStatus!=='NONE'||
   !['CONFIRMED','NO_PAYMENT_REQUIRED'].includes(
    acceptedAttempt.paymentState
   )||
   acceptedAttempt.originalSaleId!==exchange.return.saleId||
   acceptedAttempt.locationId!==exchange.return.locationId||
   acceptedAttempt.deviceId!==exchange.replacementSale.deviceId||
   acceptedAttempt.shiftId!==exchange.replacementSale.shiftId||
   exchange.replacementSale.locationId!==exchange.return.locationId||
   exchange.replacementSale.status!=='ACCEPTED'||
   exchange.return.status!=='APPROVED'
  ){
   throw new ConflictException(
    'Exchange acceptance integrity requires HQ reconciliation'
   );
  }


  const verifiedPayload=verifyStoredExchangePayload(acceptedAttempt);

  const cents=(value:Prisma.Decimal)=>
   Math.round(value.toNumber()*100);

  const fmt=(value:number)=>
   (value/100).toFixed(2);

  const returnValue=exchange.return.lines.reduce(
   (sum,line)=>sum+cents(line.refundAmount),0
  );

  const replacementValue=cents(
   exchange.replacementSale.total
  );

  const credit=exchange.replacementSale.tenders
   .filter(t=>t.type==='EXCHANGE_CREDIT')
   .reduce((sum,t)=>sum+cents(t.amount),0);

  const additionalPayment=exchange.replacementSale.tenders
   .filter(t=>t.type!=='EXCHANGE_CREDIT')
   .reduce((sum,t)=>sum+cents(t.amount),0);

  const paid=exchange.return.settlements.reduce(
   (sum,t)=>sum+cents(t.amount),0
  );

    const creditTenders=exchange.replacementSale.tenders.filter(
   tender=>tender.type==='EXCHANGE_CREDIT'
  );

  if(
   ![
    returnValue,
    replacementValue,
    credit,
    additionalPayment,
    paid
   ].every(
    value=>Number.isSafeInteger(value)&&value>=0
   )||
   replacementValue<=0||
   returnValue!==verifiedPayload.returnCents||
   replacementValue!==verifiedPayload.replacementCents||
   acceptedAttempt.paymentState!==(
    additionalPayment>0?'CONFIRMED':'NO_PAYMENT_REQUIRED'
   )||
   credit!==Math.min(returnValue,replacementValue)||
   credit+additionalPayment!==replacementValue||
   paid>returnValue-credit||
   creditTenders.length!==(credit>0?1:0)||
   creditTenders.some(
    tender=>tender.reference!==exchange.returnId
   )||
   exchange.replacementSale.tenders.some(
    tender=>cents(tender.amount)<=0
   )
  ){
   throw new ConflictException(
    'Exchange financial allocation requires reconciliation'
   );
  }

return {
   found:true,
   status:'ACCEPTED',
   integrityVerified:true,
   centralAttemptVerified:true,
   reversalStatus:acceptedAttempt.reversalStatus,
   paymentExecutionAuthorized:false,
   paymentState:acceptedAttempt.paymentState,
   deviceId:acceptedAttempt.deviceId,
   shiftId:acceptedAttempt.shiftId,
   verifiedAt:new Date().toISOString(),
   id:exchange.id,
   idempotencyKey:key,
   originalSaleId:exchange.return.saleId,
   returnId:exchange.returnId,
   replacementSaleId:exchange.replacementSaleId,
   locationId:exchange.return.locationId,
   returnValue:fmt(returnValue),
   replacementValue:fmt(replacementValue),
   exchangeCredit:fmt(credit),
   additionalPayment:fmt(additionalPayment),
   residualRefund:fmt(Math.max(0,returnValue-credit)),
   residualRefundPaid:fmt(paid),
   residualRefundOutstanding:fmt(
    Math.max(0,returnValue-credit-paid)
   ),
   createdAt:exchange.createdAt
  };
 }

 async lookupReturnSales(
  locationId:string,
  receipt:string,
  u:Principal
 ){
  if(
   !u.roles.includes('SUPER_ADMIN')&&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager access required');
  }

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(locationId||'')){
   throw new BadRequestException('Valid branch required');
  }

  this.branchAccess(u,locationId);

  const query=(receipt||'').trim().toLowerCase();

  if(query.length<6||query.length>80){
   throw new BadRequestException(
    'Enter at least six receipt characters'
   );
  }

  const matches=await this.db.$queryRaw<
   {id:string}[]
  >`
   SELECT "id"
   FROM "PosSale"
   WHERE "locationId"=${locationId}::uuid
   AND "status"='ACCEPTED'
   AND (
    LEFT(LOWER("id"::text),${query.length})=${query}
    OR LEFT(LOWER("localSaleId"),${query.length})=${query}
   )
   ORDER BY "soldAt" DESC
   LIMIT 51
  `;

  if(matches.length>50){
   throw new BadRequestException(
    'Too many matches. Enter a longer receipt reference.'
   );
  }

  return this.db.posSale.findMany({
   where:{
    locationId,
    status:'ACCEPTED',
    id:{in:matches.map(row=>row.id)}
   },
   orderBy:{soldAt:'desc'},
   include:{
    lines:{
     include:{
      variant:{
       select:{
        sku:true,
        barcode:true,
        size:true,
        color:true
       }
      }
     }
    },
    tenders:true
   }
  });
 }

async saleReturnHistory(saleId:string,u:Principal){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saleId)){
   throw new BadRequestException('Valid sale UUID required');
  }

  const sale=await this.db.posSale.findUnique({
   where:{id:saleId},
   include:{
    lines:true,
    returns:{
     include:{
      lines:true,
      settlements:{
       orderBy:{settledAt:'asc'}
      }
     }
    }
   }
  });

  if(!sale)throw new NotFoundException('Sale not found');

  this.branchAccess(u,sale.locationId);

  if(sale.status!=='ACCEPTED'){
   throw new ConflictException('Accepted sale required');
  }

  // R11_D3_RETURN_NET_HISTORY

  const manualFinancials=
   await validateManualDiscountFinancials(
    this.db,
    sale,
    sale.lines
   );

  const clearance=
   await this.db.posClearanceAllocation.findMany({
    where:{saleId:sale.id}
   });

  const redemption=
   await this.db.promotionRedemption.findFirst({
    where:{saleId:sale.id}
   });

  const originalCents=(value:Prisma.Decimal)=>
   value.mul(100).toDecimalPlaces(
    0,Prisma.Decimal.ROUND_HALF_UP
   ).toNumber();

  const originalMoney=(value:number)=>
   (value/100).toFixed(2);

  const originalNets=new Map<string,number>();

  if(
   redemption&&
   (clearance.length>0||manualFinancials)
  ){
   throw new ConflictException(
    'Mixed historical discount allocations require reconciliation'
   );
  }

  if(manualFinancials){

   for(const [variantId,net] of manualFinancials.nets){
    originalNets.set(variantId,net);
   }

  }else if(clearance.length){

   const allocations=new Map(
    clearance.map(a=>[a.saleLineId,a])
   );

   if(
    allocations.size!==clearance.length||
    clearance.some(a=>
     !sale.lines.some(line=>line.id===a.saleLineId)
    )
   ){
    throw new ConflictException(
     'Original clearance allocation identity mismatch'
    );
   }

   for(const line of sale.lines){

    const gross=
     originalCents(line.unitPrice)*line.quantity;

    const allocation=allocations.get(line.id);

    if(!allocation){
     originalNets.set(line.variantId,gross);
     continue;
    }

    const net=originalCents(allocation.netAmount);
    const discount=originalCents(allocation.discountAmount);

    if(
     allocation.variantId!==line.variantId||
     allocation.quantity!==line.quantity||
     originalCents(allocation.grossAmount)!==gross||
     net<0||
     discount<0||
     gross!==net+discount
    ){
     throw new ConflictException(
      'Original clearance allocation requires reconciliation'
     );
    }

    originalNets.set(line.variantId,net);
   }

  }else{

   const promotionDiscount=redemption
    ?originalCents(redemption.discountAmount)
    :0;

   for(const [variantId,net] of discountedLineNets(
    sale.lines,
    promotionDiscount
   )){
    originalNets.set(variantId,net);
   }
  }

  const originalNetTotal=[...originalNets.values()]
   .reduce((sum,value)=>sum+value,0);

  if(
   !Number.isSafeInteger(originalNetTotal)||
   originalNetTotal!==originalCents(sale.total)
  ){
   throw new ConflictException(
    'Original purchase value requires financial reconciliation'
   );
  }

  const lines=sale.lines.map(line=>{
   const returned=sale.returns
    .flatMap(ret=>ret.lines)
    .filter(item=>item.variantId===line.variantId)
    .reduce((sum,item)=>sum+item.quantity,0);

   const originalNet=originalNets.get(line.variantId);

   if(
    originalNet===undefined||
    !Number.isSafeInteger(originalNet)||
    originalNet<0||
    line.quantity<=0||
    returned<0||
    returned>line.quantity
   ){
    throw new ConflictException(
     'Original return quantity or valuation requires review'
    );
   }

   const gross=
    originalCents(line.unitPrice)*line.quantity;

   const returnedValue=Number(
    BigInt(originalNet)*BigInt(returned)/
    BigInt(line.quantity)
   );

   return {
    variantId:line.variantId,
    soldQuantity:line.quantity,
    returnedQuantity:returned,
    remainingQuantity:line.quantity-returned,
    unitPrice:line.unitPrice.toString(),
    originalGrossAmount:originalMoney(gross),
    originalDiscountAmount:originalMoney(gross-originalNet),
    originalNetAmount:originalMoney(originalNet),
    returnedMerchandiseValue:originalMoney(returnedValue),
    remainingMerchandiseValue:originalMoney(
     originalNet-returnedValue
    )
   };
  });

  const toCents=(value:Prisma.Decimal)=>
   Math.round(value.toNumber()*100);

  const formatMoney=(value:number)=>
   (value/100).toFixed(2);

  // R10_3D23B_HISTORY_ACCOUNTING
  const exchangeCredits=await this.exchangeCreditsByReturn(
   sale.returns.map(ret=>ret.id)
  );

  const returns=sale.returns.map(ret=>{
   const grossReturn=ret.lines.reduce(
    (sum,line)=>sum+toCents(line.refundAmount),0
   );

   const exchangeCredit=exchangeCredits.get(ret.id)??0;

   const due=this.netRefundDue(
    grossReturn,
    exchangeCredit
   );

   const settled=ret.settlements.reduce(
    (sum,item)=>sum+toCents(item.amount),0
   );

   const outstanding=Math.max(0,due-settled);

   return {
   id:ret.id,
   reason:ret.reason,
   approvedById:ret.approvedById,
   lines:ret.lines.map(line=>({
    variantId:line.variantId,
    quantity:line.quantity,
    quarantined:line.quarantined,
    refundAmount:line.refundAmount.toString()
   })),
   grossReturnValue:formatMoney(grossReturn),
   exchangeCredit:formatMoney(exchangeCredit),
   refundDue:formatMoney(due),
   refundSettled:formatMoney(settled),
   refundOutstanding:formatMoney(outstanding),
   settlementStatus:
    settled===0?'UNSETTLED':
    outstanding===0?'SETTLED':'PARTIALLY_SETTLED',
   settlements:ret.settlements.map(item=>({
    id:item.id,
    method:item.method,
    amount:item.amount.toString(),
    reference:item.reference,
    payoutShiftId:item.payoutShiftId,
    settledById:item.settledById,
    settledAt:item.settledAt
   }))
   };
  });

  return {
   saleId:sale.id,
   locationId:sale.locationId,
   lines,
   returns,
   refundPaymentRecorded:returns.some(
    ret=>ret.settlements.length>0
   ),
   refundDueTotal:formatMoney(
    returns.reduce(
     (sum,ret)=>sum+Math.round(Number(ret.refundDue)*100),0
    )
   ),
   refundSettledTotal:formatMoney(
    returns.reduce(
     (sum,ret)=>sum+Math.round(Number(ret.refundSettled)*100),0
    )
   ),
   refundOutstandingTotal:formatMoney(
    returns.reduce(
     (sum,ret)=>sum+Math.round(Number(ret.refundOutstanding)*100),0
    )
   ),
   note:'Refund settlement status reflects recorded payments. Return approval alone does not confirm payment.'
  };
 }
 async listSales(locationId:string,u:Principal){this.branchAccess(u,locationId);return this.db.posSale.findMany({where:{locationId},orderBy:{syncedAt:'desc'},take:100,include:{lines:true,tenders:true}});}
 async retailFinanceSummary(locationId:string,u:Principal){
  const uuid=
   /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(locationId||'')){
   throw new BadRequestException('Valid locationId required');
  }

  if(
   !u.roles.includes('SUPER_ADMIN') &&
   !u.roles.includes('BRANCH_MANAGER')
  ){
   throw new ForbiddenException('Manager access required');
  }

  this.branchAccess(u,locationId);

  const limit=100;
  const cents=(v:Prisma.Decimal)=>
   Math.round(v.toNumber()*100);
  const fmt=(n:number)=>(n/100).toFixed(2);

  const [snapshots,returns,settlements,reconciliations]=
   await Promise.all([
    this.db.posShiftClosingSnapshot.findMany({
     where:{locationId},
     orderBy:{closedAt:'desc'},
     take:limit+1
    }),

    this.db.posReturn.findMany({
     where:{locationId},
     orderBy:{createdAt:'desc'},
     take:limit+1,
     include:{
      lines:true,
      settlements:true
     }
    }),

    this.db.posRefundSettlement.findMany({
     where:{return:{locationId}},
     orderBy:{settledAt:'desc'},
     take:limit+1,
     include:{
      return:{
       select:{
        id:true,
        saleId:true,
        locationId:true
       }
      }
     }
    }),

    this.db.cashReconciliation.findMany({
     where:{locationId},
     orderBy:{submittedAt:'desc'},
     take:limit+1
    })
   ]);

  const recentSettlements=settlements.slice(0,limit);

  const cashReferences=recentSettlements
   .filter(s=>s.method==='CASH')
   .map(s=>`POS_REFUND:${s.id}`);

  const movements=cashReferences.length
   ?await this.db.drawerMovement.findMany({
     where:{
      locationId,
      type:'CASH_REFUND',
      externalReference:{in:cashReferences}
     },
     select:{
      id:true,
      shiftId:true,
      amount:true,
      status:true,
      externalReference:true,
      reviewedAt:true
     }
    })
   :[];

  const shiftRows=snapshots.slice(0,limit).map(s=>({
   shiftId:s.shiftId,
   deviceId:s.deviceId,
   cashierId:s.cashierId,
   closedAt:s.closedAt,
   openingCash:s.openingCash.toString(),
   cashSales:s.cashSales.toString(),
   cardSales:s.cardSales.toString(),
   otherSales:s.otherSales.toString(),
   drawerAdjustment:s.drawerAdjustment.toString(),
   approvedMovements:s.approvedMovements,
   expectedCash:s.expectedCash.toString(),
   countedCash:s.countedCash.toString(),
   variance:s.variance.toString(),
   acceptedSales:s.acceptedSales,
   conflictedSales:s.conflictedSales,
   snapshotVerified:true
  }));

  // R10_3D23B_BRANCH_ACCOUNTING
  const exchangeCredits=await this.exchangeCreditsByReturn(
   returns.slice(0,limit).map(r=>r.id)
  );

  const returnRows=returns.slice(0,limit).map(r=>{
   const grossReturn=r.lines.reduce(
    (n,l)=>n+cents(l.refundAmount),0
   );

   const exchangeCredit=exchangeCredits.get(r.id)??0;

   const due=this.netRefundDue(
    grossReturn,
    exchangeCredit
   );

   const paid=r.settlements.reduce(
    (n,s)=>n+cents(s.amount),0
   );

   const outstanding=Math.max(0,due-paid);

   return {
    returnId:r.id,
    saleId:r.saleId,
    approvedById:r.approvedById,
    createdAt:r.createdAt,
    status:r.status,
    grossReturnValue:fmt(grossReturn),
    exchangeCredit:fmt(exchangeCredit),
    refundDue:fmt(due),
    refundSettled:fmt(paid),
    refundOutstanding:fmt(outstanding),
    settlementStatus:
     paid===0?'UNSETTLED':
     outstanding===0?'SETTLED':'PARTIALLY_SETTLED'
   };
  });

  const settlementRows=recentSettlements.map(s=>{
   const linked=s.method==='CASH'
    ?movements.filter(m=>
      m.externalReference===`POS_REFUND:${s.id}`
     )
    :[];

   const matched=
    linked.length===1 &&
    linked[0].status==='APPROVED' &&
    linked[0].shiftId===s.payoutShiftId &&
    cents(linked[0].amount)===cents(s.amount);

   return {
    settlementId:s.id,
    returnId:s.returnId,
    saleId:s.return.saleId,
    method:s.method,
    amount:s.amount.toString(),
    reference:s.reference,
    payoutShiftId:s.payoutShiftId,
    settledById:s.settledById,
    settledAt:s.settledAt,
    drawerMovements:linked.map(m=>({
     movementId:m.id,
     shiftId:m.shiftId,
     amount:m.amount.toString(),
     status:m.status,
     reviewedAt:m.reviewedAt
    })),
    drawerLinkStatus:s.method!=='CASH'
     ?'NOT_APPLICABLE'
     :matched?'MATCHED':'REVIEW_REQUIRED'
   };
  });

  const reconciliationRows=
   reconciliations.slice(0,limit).map(r=>({
    id:r.id,
    shiftId:r.shiftId,
    status:r.status,
    expectedCash:r.expectedCash.toString(),
    countedCash:r.countedCash.toString(),
    variance:r.variance.toString(),
    submittedAt:r.submittedAt,
    submittedById:r.submittedById,
    reviewedAt:r.reviewedAt,
    reviewedById:r.reviewedById
   }));

  const truncated={
   shifts:snapshots.length>limit,
   returns:returns.length>limit,
   settlements:settlements.length>limit,
   reconciliations:reconciliations.length>limit
  };

  const anyTruncated=Object.values(truncated).some(Boolean);

  const sum=(values:number[])=>
   values.reduce((n,v)=>n+v,0);

  return {
   locationId,
   generatedAt:new Date().toISOString(),
   readOnly:true,
   currency:'PKR',
   rowLimit:limit,
   truncated,
   anyTruncated,
   totalsScope:'DISPLAYED_ROWS_ONLY',
   summary:{
    closedShifts:shiftRows.length,
    netShiftVariance:fmt(
     sum(snapshots.slice(0,limit).map(s=>cents(s.variance)))
    ),
    returnsShown:returnRows.length,
    refundDue:fmt(
     sum(returnRows.map(r=>Math.round(Number(r.refundDue)*100)))
    ),
    refundSettled:fmt(
     sum(returnRows.map(r=>Math.round(Number(r.refundSettled)*100)))
    ),
    refundOutstanding:fmt(
     sum(returnRows.map(r=>Math.round(Number(r.refundOutstanding)*100)))
    ),
    cashSettlementsShown:settlementRows.filter(
     s=>s.method==='CASH'
    ).length,
    cashDrawerLinksRequiringReview:settlementRows.filter(
     s=>s.drawerLinkStatus==='REVIEW_REQUIRED'
    ).length
   },
   shifts:shiftRows,
   returns:returnRows,
   settlements:settlementRows,
   reconciliations:reconciliationRows,
   warning:anyTruncated
    ?'Results are truncated. Totals cover displayed rows only.'
    :'Totals cover displayed rows only, not the full ledger.',
   note:'Historical shift closing snapshots are not recalculated. '+
    'Refund settlements record administrative payout evidence, '+
    'not independent proof of external funds transfer.'
  };
 }

 async historicalRetailFinance(
  locationId:string|undefined,
  from:string|undefined,
  to:string|undefined,
  u:Principal
 ){
  const isHQ=u.roles.includes('SUPER_ADMIN');
  const isManager=u.roles.includes('BRANCH_MANAGER');

  if(!isHQ&&!isManager){
   throw new ForbiddenException('Manager access required');
  }

  const uuid=
   /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const selectedLocation=locationId?.trim()||undefined;

  if(selectedLocation&&!uuid.test(selectedLocation)){
   throw new BadRequestException('Invalid locationId');
  }

  if(!isHQ&&!selectedLocation){
   throw new BadRequestException(
    'Branch managers must specify an assigned locationId'
   );
  }

  if(selectedLocation){
   this.branchAccess(u,selectedLocation);
  }

  const parseDate=(value:string|undefined,name:string)=>{
   if(!value)return undefined;
   if(!/^\d{4}-\d{2}-\d{2}$/.test(value)){
    throw new BadRequestException(
     name+' must use YYYY-MM-DD'
    );
   }
   const date=new Date(value+'T00:00:00.000Z');
   if(
    Number.isNaN(date.getTime())||
    date.toISOString().slice(0,10)!==value
   ){
    throw new BadRequestException('Invalid '+name);
   }
   return date;
  };

  const start=parseDate(from,'from');
  const last=parseDate(to,'to');

  if(start&&last&&start>last){
   throw new BadRequestException('from must not exceed to');
  }

  const end=last
   ?new Date(last.getTime()+86400000)
   :undefined;

  if(start&&end&&
     end.getTime()-start.getTime()>366*86400000){
   throw new BadRequestException(
    'Maximum reporting period is 366 days'
   );
  }

  const dateWhere={
   ...(start?{gte:start}:{}),
   ...(end?{lt:end}:{})
  };

  const hasDateFilter=!!start||!!end;

  const locations=await this.db.location.findMany({
   where:{
    type:'BRANCH',
    active:true,
    ...(selectedLocation?{id:selectedLocation}:{}),
    ...(!isHQ?{id:{in:u.locations}}:{})
   },
   select:{id:true,code:true,name:true},
   orderBy:{code:'asc'}
  });

  if(selectedLocation&&locations.length===0){
   throw new BadRequestException(
    'Selected location is not an active authorized branch'
   );
  }

  const ids=locations.map(l=>l.id);

  if(ids.length===0){
   return {
    generatedAt:new Date().toISOString(),
    currency:'PKR',
    scope:isHQ?'HQ':'BRANCH_MANAGER',
    from:from||null,
    to:to||null,
    timezone:'UTC',
    liabilityScope:'ALL_TIME_CURRENT_OUTSTANDING',
    periodScope:'SHIFT_CLOSINGS_ONLY',
    branches:[],
    totals:{
     closedShifts:0,
     netShiftVariance:'0.00',
     absoluteShiftVariance:'0.00',
     refundDueAllTime:'0.00',
     refundSettledAllTime:'0.00',
     refundOutstandingAllTime:'0.00',
     cashDrawerExceptions:0
    }
   };
  }

  const snapshotGroups=
   await this.db.posShiftClosingSnapshot.groupBy({
    by:['locationId'],
    where:{
     locationId:{in:ids},
     ...(hasDateFilter?{closedAt:dateWhere}:{})
    },
    _count:{_all:true},
    _sum:{variance:true}
   });

  const snapshots=
   await this.db.posShiftClosingSnapshot.findMany({
    where:{
     locationId:{in:ids},
     ...(hasDateFilter?{closedAt:dateWhere}:{})
    },
    select:{locationId:true,variance:true}
   });

  const cents=(v:Prisma.Decimal|null|undefined)=>
   v?Math.round(v.toNumber()*100):0;

  const fmt=(n:number)=>(n/100).toFixed(2);

  // Aggregate ALL historical POS returns.
  // Do not apply the latest-100-record display limit.
  // Each return line and settlement is aggregated separately
  // to prevent multiplication of joined amounts.

  type LiabilityRow={
   locationId:string;
   due:Prisma.Decimal;
   settled:Prisma.Decimal;
   outstanding:Prisma.Decimal;
  };

  // R10_3D23B_HQ_INTEGRITY_GATE
  const exchangeIntegrityExceptions=
   await this.db.$queryRaw<
    {exchangeId:string;locationId:string}[]
   >`
   WITH allocations AS (
    SELECT
     e.id AS "exchangeId",
     r."locationId",
     r.status::text AS return_status,
     s.status::text AS sale_status,
     s."locationId" AS sale_location,
     s.total AS replacement_total,
     COALESCE((
      SELECT SUM(l."refundAmount")
      FROM "PosReturnLine" l
      WHERE l."returnId"=r.id
     ),0) AS gross_return,
     COALESCE((
      SELECT SUM(t.amount)
      FROM "PosSaleTender" t
      WHERE t."saleId"=s.id
       AND t.type::text='EXCHANGE_CREDIT'
     ),0) AS credit,
     COALESCE((
      SELECT SUM(t.amount)
      FROM "PosSaleTender" t
      WHERE t."saleId"=s.id
     ),0) AS tender_total,
     COALESCE((
      SELECT SUM(p.amount)
      FROM "PosRefundSettlement" p
      WHERE p."returnId"=r.id
     ),0) AS paid
    FROM "PosExchange" e
    JOIN "PosReturn" r ON r.id=e."returnId"
    JOIN "PosSale" s ON s.id=e."replacementSaleId"
    WHERE r."locationId" IN (
     ${Prisma.join(ids.map(id=>Prisma.sql`${id}::uuid`))}
    )
   )
   SELECT "exchangeId","locationId"
   FROM allocations
   WHERE return_status<>'APPROVED'
    OR sale_status<>'ACCEPTED'
    OR sale_location<>"locationId"
    OR gross_return<0
    OR replacement_total<=0
    OR credit<>LEAST(gross_return,replacement_total)
    OR tender_total<>replacement_total
    OR paid<0
    OR paid>gross_return-credit
   LIMIT 100
  `;

  if(exchangeIntegrityExceptions.length){
   throw new ConflictException({
    message:'HQ refund reporting requires exchange reconciliation',
    code:'EXCHANGE_FINANCIAL_INTEGRITY',
    exceptions:exchangeIntegrityExceptions
   });
  }

// R10_3D23B_HQ_ACCOUNTING
  const liabilities=await this.db.$queryRaw<LiabilityRow[]>`
   WITH return_due AS (
    SELECT
     r."id",
     r."locationId",
     COALESCE(SUM(l."refundAmount"),0)::numeric AS due
    FROM "PosReturn" r
    LEFT JOIN "PosReturnLine" l
     ON l."returnId"=r."id"
    WHERE r."locationId" IN (${Prisma.join(ids.map(id=>Prisma.sql`${id}::uuid`))})
    GROUP BY r."id",r."locationId"
   ),
   return_paid AS (
    SELECT
     s."returnId",
     COALESCE(SUM(s."amount"),0)::numeric AS paid
    FROM "PosRefundSettlement" s
    INNER JOIN "PosReturn" r
     ON r."id"=s."returnId"
    WHERE r."locationId" IN (${Prisma.join(ids.map(id=>Prisma.sql`${id}::uuid`))})
    GROUP BY s."returnId"
   )
   , exchange_credit AS (
    SELECT
     e."returnId",
     COALESCE(SUM(t."amount"),0)::numeric AS credit
    FROM "PosExchange" e
    INNER JOIN return_due d
     ON d."id"=e."returnId"
    INNER JOIN "PosSale" s
     ON s."id"=e."replacementSaleId"
    INNER JOIN "PosSaleTender" t
     ON t."saleId"=s."id"
    WHERE s."status"='ACCEPTED'
     AND s."locationId"=d."locationId"
     AND t."type"='EXCHANGE_CREDIT'
    GROUP BY e."returnId"
   )
   SELECT
    d."locationId",
    COALESCE(
     SUM(GREATEST(d.due-COALESCE(c.credit,0),0)),
     0
    )::numeric AS due,
    COALESCE(SUM(COALESCE(p.paid,0)),0)::numeric AS settled,
    COALESCE(
     SUM(
      GREATEST(
       d.due-COALESCE(c.credit,0)-COALESCE(p.paid,0),
       0
      )
     ),
     0
    )::numeric AS outstanding
   FROM return_due d
   LEFT JOIN return_paid p ON p."returnId"=d."id"
   LEFT JOIN exchange_credit c ON c."returnId"=d."id"
   GROUP BY d."locationId"
  `;

  // Cash settlement records must have exactly one
  // approved drawer movement with matching shift/amount.
  // This is a reporting check, not a payment action.

  type ExceptionRow={
   locationId:string;
   settlementId:string;
   returnId:string;
   payoutShiftId:string|null;
   amount:Prisma.Decimal;
   movementCount:bigint;
   validMovementCount:bigint;
  };

  const cashChecks=await this.db.$queryRaw<ExceptionRow[]>`
   SELECT
    r."locationId",
    s."id" AS "settlementId",
    s."returnId",
    s."payoutShiftId",
    s."amount",
    COUNT(m."id")::bigint AS "movementCount",
    COUNT(m."id") FILTER (
     WHERE m."status"='APPROVED'
      AND m."shiftId"=s."payoutShiftId"
      AND m."amount"=s."amount"
    )::bigint AS "validMovementCount"
   FROM "PosRefundSettlement" s
   INNER JOIN "PosReturn" r ON r."id"=s."returnId"
   LEFT JOIN "DrawerMovement" m
    ON m."locationId"=r."locationId"
    AND m."type"='CASH_REFUND'
    AND m."externalReference"=
     ('POS_REFUND:' || s."id"::text)
   WHERE r."locationId" IN (${Prisma.join(ids.map(id=>Prisma.sql`${id}::uuid`))})
    AND s."method"='CASH'
   GROUP BY
    r."locationId",
    s."id",
    s."returnId",
    s."payoutShiftId",
    s."amount"
  `;

  const exceptions=cashChecks.filter(
   r=>Number(r.movementCount)!==1||
      Number(r.validMovementCount)!==1
  );

  const branches=locations.map(location=>{
   const group=snapshotGroups.find(
    g=>g.locationId===location.id
   );

   const liability=liabilities.find(
    l=>l.locationId===location.id
   );

   const branchSnapshots=snapshots.filter(
    s=>s.locationId===location.id
   );

   const branchExceptions=exceptions.filter(
    e=>e.locationId===location.id
   );

   return {
    locationId:location.id,
    code:location.code,
    name:location.name,
    closedShifts:group?group._count._all:0,
    netShiftVariance:fmt(
     cents(group?group._sum.variance:null)
    ),
    absoluteShiftVariance:fmt(
     branchSnapshots.reduce(
      (sum,s)=>sum+Math.abs(cents(s.variance)),0
     )
    ),
    refundDueAllTime:fmt(
     cents(liability?.due)
    ),
    refundSettledAllTime:fmt(
     cents(liability?.settled)
    ),
    refundOutstandingAllTime:fmt(
     cents(liability?.outstanding)
    ),
    cashDrawerExceptions:branchExceptions.length
   };
  });

  const total=(key:
   'netShiftVariance'|
   'absoluteShiftVariance'|
   'refundDueAllTime'|
   'refundSettledAllTime'|
   'refundOutstandingAllTime'
  )=>fmt(branches.reduce(
   (sum,b)=>sum+Math.round(Number(b[key])*100),0
  ));

  return {
   generatedAt:new Date().toISOString(),
   currency:'PKR',
   scope:isHQ?'HQ':'BRANCH_MANAGER',
   from:from||null,
   to:to||null,
   timezone:'UTC',
   liabilityScope:'ALL_TIME_CURRENT_OUTSTANDING',
   periodScope:'SHIFT_CLOSINGS_ONLY',
   branches,
   totals:{
    closedShifts:branches.reduce(
     (sum,b)=>sum+b.closedShifts,0
    ),
    netShiftVariance:total('netShiftVariance'),
    absoluteShiftVariance:total('absoluteShiftVariance'),
    refundDueAllTime:total('refundDueAllTime'),
    refundSettledAllTime:total('refundSettledAllTime'),
    refundOutstandingAllTime:total(
     'refundOutstandingAllTime'
    ),
    cashDrawerExceptions:exceptions.length
   },
   cashDrawerExceptionDetails:exceptions
    .slice(0,100).map(e=>({
     locationId:e.locationId,
     settlementId:e.settlementId,
     returnId:e.returnId,
     payoutShiftId:e.payoutShiftId,
     amount:e.amount.toString(),
     movementCount:Number(e.movementCount),
     validMovementCount:Number(e.validMovementCount)
    })),
   exceptionsTruncated:exceptions.length>100,
   notes:[
    'Refund liabilities include all historical POS returns and recorded POS settlements.',
    'Date filters apply to shift closing snapshots only.',
    'Refund liabilities are current all-time balances, not historical as-of-date balances.',
    'Shift closing variances remain based on immutable snapshots.',
    'UTC dates are used for reporting boundaries.',
    'POS refund records are administrative evidence, not proof of bank settlement.',
    'Legacy refund records and exchange-specific obligations require separate reconciliation.'
   ]
  };
 }


 // R10_2B_FINANCE_REVIEW
 async shiftVarianceReview(locationId:string,u:Principal){
  if(!locationId){
   throw new BadRequestException('Location required');
  }

  this.branchAccess(u,locationId);

  const snapshots=await this.db.posShiftClosingSnapshot.findMany({
   where:{locationId},
   orderBy:{closedAt:'desc'},
   take:200
  });

  const cents=(value:Prisma.Decimal)=>
   Math.round(value.toNumber()*100);

  const rows=snapshots.map(s=>{
   const varianceCents=cents(s.variance);

   return {
    shiftId:s.shiftId,
    deviceId:s.deviceId,
    cashierId:s.cashierId,
    closedAt:s.closedAt,
    openingCash:s.openingCash,
    cashSales:s.cashSales,
    cardSales:s.cardSales,
    otherSales:s.otherSales,
    drawerAdjustment:s.drawerAdjustment,
    expectedCash:s.expectedCash,
    countedCash:s.countedCash,
    variance:s.variance,
    varianceType:varianceCents===0
     ?'BALANCED'
     :varianceCents>0?'OVERAGE':'SHORTAGE',
    requiresReview:varianceCents!==0,
    acceptedSales:s.acceptedSales,
    conflictedSales:s.conflictedSales,
    approvedMovements:s.approvedMovements
   };
  });

  return {
   locationId,
   generatedAt:new Date().toISOString(),
   truncated:snapshots.length===200,
   totals:{
    closedShifts:rows.length,
    balanced:rows.filter(
     r=>r.varianceType==='BALANCED'
    ).length,
    overages:rows.filter(
     r=>r.varianceType==='OVERAGE'
    ).length,
    shortages:rows.filter(
     r=>r.varianceType==='SHORTAGE'
    ).length,
    requiringReview:rows.filter(
     r=>r.requiresReview
    ).length
   },
   rows
  };
 }

 async refundSettlementReview(locationId:string,u:Principal){
  if(!locationId){
   throw new BadRequestException('Location required');
  }

  this.branchAccess(u,locationId);

  const returns=await this.db.posReturn.findMany({
   where:{locationId},
   include:{
    lines:true,
    settlements:true
   },
   orderBy:{createdAt:'desc'},
   take:200
  });

  const cents=(value:Prisma.Decimal)=>
   Math.round(value.toNumber()*100);

  // R10_3D23B_EXCEPTION_ACCOUNTING
  const exchangeCredits=await this.exchangeCreditsByReturn(
   returns.map(ret=>ret.id)
  );

  const rows=returns.map(ret=>{
   const grossReturnCents=ret.lines.reduce(
    (sum,line)=>sum+cents(line.refundAmount),0
   );

   const exchangeCreditCents=exchangeCredits.get(ret.id)??0;

   const dueCents=this.netRefundDue(
    grossReturnCents,
    exchangeCreditCents
   );

   const settledCents=ret.settlements.reduce(
    (sum,item)=>sum+cents(item.amount),0
   );

   const outstandingCents=Math.max(
    0,dueCents-settledCents
   );

   return {
    returnId:ret.id,
    saleId:ret.saleId,
    status:ret.status,
    createdAt:ret.createdAt,
    grossReturnValue:(grossReturnCents/100).toFixed(2),
    exchangeCredit:(exchangeCreditCents/100).toFixed(2),
    refundDue:(dueCents/100).toFixed(2),
    settled:(settledCents/100).toFixed(2),
    outstanding:(outstandingCents/100).toFixed(2),
    requiresReview:outstandingCents>0,
    settlements:ret.settlements.map(s=>({
     id:s.id,
     method:s.method,
     amount:s.amount,
     reference:s.reference,
     payoutShiftId:s.payoutShiftId
    }))
   };
  });

  return {
   locationId,
   generatedAt:new Date().toISOString(),
   truncated:returns.length===200,
   totals:{
    returns:rows.length,
    requiringReview:rows.filter(
     r=>r.requiresReview
    ).length,
    fullySettled:rows.filter(
     r=>!r.requiresReview
    ).length
   },
   rows,
   note:'Outstanding values are based on POS refund settlements only. Legacy refund records require separate reconciliation.'
  };
 }

 // R10_3A_BRANCH_RECONCILIATION
 async branchReconciliation(
  locationId:string,
  from:string,
  to:string,
  u:Principal
 ){
  const uuid=
   /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(locationId||'')){
   throw new BadRequestException('Valid locationId required');
  }

  this.branchAccess(u,locationId);

  const parse=(value:string,name:string)=>{
   if(!/^\d{4}-\d{2}-\d{2}$/.test(value||'')){
    throw new BadRequestException(name+' must use YYYY-MM-DD');
   }

   const date=new Date(value+'T00:00:00.000Z');

   if(
    Number.isNaN(date.getTime())||
    date.toISOString().slice(0,10)!==value
   ){
    throw new BadRequestException('Invalid '+name);
   }

   return date;
  };

  const start=parse(from,'from');
  const last=parse(to,'to');
  const end=new Date(last.getTime()+86400000);

  if(
   end<=start||
   end.getTime()-start.getTime()>31*86400000
  ){
   throw new BadRequestException(
    'Date range must cover 1 to 31 UTC days'
   );
  }

  const dateRange={gte:start,lt:end};

  const [
   location,
   sales,
   snapshots,
   shifts,
   movements,
   returns
  ]=await Promise.all([
   this.db.location.findUnique({
    where:{id:locationId},
    select:{id:true,code:true,name:true,type:true}
   }),
   this.db.posSale.findMany({
    where:{locationId,soldAt:dateRange},
    select:{
     id:true,
     shiftId:true,
     status:true,
     total:true,
     syncedAt:true,
     tenders:{
      select:{type:true,amount:true}
     }
    }
   }),
   this.db.posShiftClosingSnapshot.findMany({
    where:{locationId,closedAt:dateRange},
    orderBy:{closedAt:'desc'}
   }),
   this.db.posShift.findMany({
    where:{
     locationId,
     OR:[
      {openedAt:dateRange},
      {status:'OPEN'}
     ]
    },
    select:{
     id:true,
     deviceId:true,
     cashierId:true,
     status:true,
     openedAt:true,
     closedAt:true
    }
   }),
   this.db.drawerMovement.findMany({
    where:{locationId,createdAt:dateRange},
    select:{
     id:true,
     shiftId:true,
     type:true,
     status:true,
     amount:true
    }
   }),
   this.db.posReturn.findMany({
    where:{locationId,createdAt:dateRange},
    include:{
     lines:true,
     settlements:true
    }
   })
  ]);

  if(!location||location.type!=='BRANCH'){
   throw new BadRequestException('Branch location required');
  }

  const cents=(value:Prisma.Decimal)=>
   value.mul(100)
    .toDecimalPlaces(0,Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();

  const amount=(value:number)=>
   (value/100).toFixed(2);

  const accepted=sales.filter(s=>s.status==='ACCEPTED');
  const conflicted=sales.filter(
   s=>s.status==='STOCK_CONFLICT'
  );

  const unresolved=sales.filter(
   s=>s.status!=='ACCEPTED'&&
      s.status!=='STOCK_CONFLICT'
  );

  // R10_3D23B_DAILY_TENDERS
  const tenderTotals={
   CASH:0,
   CARD:0,
   OTHER:0,
   EXCHANGE_CREDIT:0
  };

  for(const sale of accepted){
   for(const tender of sale.tenders){
    const value=cents(tender.amount);

    if(tender.type==='EXCHANGE_CREDIT')
     tenderTotals.EXCHANGE_CREDIT+=value;

    if(tender.type==='CASH')tenderTotals.CASH+=value;
    else if(tender.type==='CARD')tenderTotals.CARD+=value;
    else tenderTotals.OTHER+=value;
   }
  }

  const acceptedSalesCents=accepted.reduce(
   (sum,sale)=>sum+cents(sale.total),0
  );

  const paymentCollectionCents=
   tenderTotals.CASH+
   tenderTotals.CARD+
   tenderTotals.OTHER;

  const tenderCents=
   paymentCollectionCents+
   tenderTotals.EXCHANGE_CREDIT;

  const shiftRows=snapshots.map(s=>({
   shiftId:s.shiftId,
   deviceId:s.deviceId,
   cashierId:s.cashierId,
   closedAt:s.closedAt,
   // R10_3D23B_CLOSING_SHIFT_DETAILS
   cashSales:amount(cents(s.cashSales)),
   cardSales:amount(cents(s.cardSales)),
   otherSales:amount(cents(s.otherSales)),
   exchangeCredit:amount(cents(s.exchangeCredit)),
   expectedCash:amount(cents(s.expectedCash)),
   countedCash:amount(cents(s.countedCash)),
   variance:amount(cents(s.variance)),
   acceptedSales:s.acceptedSales,
   conflictedSales:s.conflictedSales
  }));

  const varianceCents=snapshots.reduce(
   (sum,s)=>sum+cents(s.variance),0
  );

  const pendingMovements=movements.filter(
   m=>m.status==='PENDING'
  );

  const openShifts=shifts.filter(
   s=>s.status==='OPEN'
  );

  // R10_3D23B_DAILY_CLOSING
  const closingExchangeCredits=
   await this.exchangeCreditsByReturn(
    returns.map(ret=>ret.id)
   );

  const refundRows=returns.map(ret=>{
   const grossReturn=ret.lines.reduce(
    (sum,line)=>sum+cents(line.refundAmount),0
   );

   const exchangeCredit=
    closingExchangeCredits.get(ret.id)??0;

   const due=this.netRefundDue(
    grossReturn,
    exchangeCredit
   );

   const settled=ret.settlements.reduce(
    (sum,item)=>sum+cents(item.amount),0
   );

   return {
    returnId:ret.id,
    saleId:ret.saleId,
    status:ret.status,
    grossReturnValue:amount(grossReturn),
    exchangeCredit:amount(exchangeCredit),
    refundDue:amount(due),
    settled:amount(settled),
    outstanding:amount(Math.max(0,due-settled)),
    outstandingCents:Math.max(0,due-settled)
   };
  });

  const outstandingRefunds=refundRows.filter(
   r=>r.outstandingCents>0
  );

  const lateSyncedSales=accepted.filter(
   sale=>{
    const snapshot=snapshots.find(
     s=>s.shiftId===sale.shiftId
    );

    return !!snapshot&&sale.syncedAt>snapshot.closedAt;
   }
  );

  const issues:string[]=[];

  if(openShifts.length)
   issues.push('OPEN_SHIFTS');

  if(pendingMovements.length)
   issues.push('PENDING_DRAWER_MOVEMENTS');

  if(unresolved.length)
   issues.push('UNRESOLVED_SALES');

  if(conflicted.length)
   issues.push('STOCK_CONFLICTS');

  if(varianceCents!==0)
   issues.push('CASH_VARIANCE');

  if(outstandingRefunds.length)
   issues.push('OUTSTANDING_REFUNDS');

  if(acceptedSalesCents!==tenderCents)
   issues.push('TENDER_MISMATCH');

  if(lateSyncedSales.length)
   issues.push('LATE_SYNCED_SALES');

  const result={
   location,
   period:{from,to,timezone:'UTC'},
   generatedAt:new Date().toISOString(),
   status:issues.length
    ?'REVIEW_REQUIRED'
    :'NO_DETECTED_EXCEPTIONS',
   issues,
   sales:{
    accepted:accepted.length,
    conflicted:conflicted.length,
    unresolved:unresolved.length,
    acceptedTotal:amount(acceptedSalesCents),
    tenderTotal:amount(tenderCents),
    paymentCollections:amount(paymentCollectionCents),
    exchangeCredit:amount(tenderTotals.EXCHANGE_CREDIT),
    tenderDifference:amount(
     acceptedSalesCents-tenderCents
    ),
    tenders:{
     cash:amount(tenderTotals.CASH),
     card:amount(tenderTotals.CARD),
     other:amount(tenderTotals.OTHER),
     exchangeCredit:amount(tenderTotals.EXCHANGE_CREDIT)
    },
    lateSynced:lateSyncedSales.length
   },
   shifts:{
    open:openShifts.length,
    closedInPeriod:snapshots.length,
    totalVariance:amount(varianceCents),
    rows:shiftRows
   },
   drawer:{
    pendingMovements:pendingMovements.length,
    movementsInPeriod:movements.length
   },
   refunds:{
    returnsInPeriod:refundRows.length,
    outstandingCount:outstandingRefunds.length,
    outstandingAmount:amount(
     outstandingRefunds.reduce(
      (sum,r)=>sum+r.outstandingCents,0
     )
    ),
    rows:refundRows.map(
     ({outstandingCents,...row})=>row
    )
   },
   limitations:[
    'Sales are selected by soldAt; closing snapshots by closedAt.',
    'Refunds are selected by return creation date, not settlement date.',
    'Open shifts may include shifts opened before the reporting period.',
    'Legacy refunds and external bank settlements are not reconciled.',
    'NO_DETECTED_EXCEPTIONS is not a financial clearance certificate.'
   ]
  };

  return result;
 }


 // R10_3D10C_OWNER_DIRECTORY
 async hqEscalationOwners(u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const users=await this.db.user.findMany({
   where:{
    status:'ACTIVE',
    roles:{
     some:{
      role:{
       code:{in:['SUPER_ADMIN','BRANCH_MANAGER']}
      }
     }
    }
   },
   select:{
    id:true,
    name:true,
    email:true,
    roles:{
     select:{
      role:{select:{code:true}}
     }
    },
    locations:{
     select:{locationId:true}
    }
   },
   orderBy:{name:'asc'},
   take:500
  });

  return users.map(user=>({
   id:user.id,
   name:user.name,
   email:user.email,
   roles:user.roles.map(r=>r.role.code),
   locationIds:user.locations.map(l=>l.locationId)
  }));
 }
 // R10_3D10_ESCALATION
 async hqEscalations(u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  return this.db.hqClosingEscalation.findMany({
   orderBy:{updatedAt:'desc'},
   take:200
  });
 }

 async saveHqEscalation(
  body:{
   locationId:string;
   date:string;
   ownerId:string;
   priority:string;
   status:string;
   note:string;
   expectedUpdatedAt?:string;
  },
  u:Principal
 ){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(body.locationId||'')||
     !uuid.test(body.ownerId||'')){
   throw new BadRequestException('Valid branch and owner IDs required');
  }

  if(!/^\d{4}-\d{2}-\d{2}$/.test(body.date||'')){
   throw new BadRequestException('Valid closing date required');
  }

  const closingDate=new Date(body.date+'T00:00:00.000Z');

  if(Number.isNaN(closingDate.getTime())||
     closingDate.toISOString().slice(0,10)!==body.date){
   throw new BadRequestException('Invalid closing date');
  }

  const priorities=['CRITICAL','HIGH','MEDIUM'];
  const statuses=['OPEN','IN_PROGRESS','RESOLVED'];

  if(!priorities.includes(body.priority)||
     !statuses.includes(body.status)){
   throw new BadRequestException('Invalid priority or status');
  }

  const note=(body.note||'').trim();

  if(note.length<10||note.length>2000){
   throw new BadRequestException('Note must contain 10-2000 characters');
  }

  const [branch,owner]=await Promise.all([
   this.db.location.findUnique({
    where:{id:body.locationId}
   }),
   this.db.user.findUnique({
    where:{id:body.ownerId},
    include:{
     roles:{include:{role:true}},
     locations:true
    }
   })
  ]);

  if(!branch||branch.type!=='BRANCH'||!branch.active){
   throw new BadRequestException('Active branch required');
  }

  if(!owner||owner.status!=='ACTIVE'){
   throw new BadRequestException('Active owner required');
  }

  const globalOwner=owner.roles.some(
   r=>r.role.code==='SUPER_ADMIN'
  );

  const branchOwner=owner.roles.some(
   r=>r.role.code==='BRANCH_MANAGER'
  )&&owner.locations.some(
   l=>l.locationId===body.locationId
  );

  if(!globalOwner&&!branchOwner){
   throw new BadRequestException(
    'Owner must be an HQ administrator or assigned branch manager'
   );
  }

  // R10_3D11_AUDIT
  if(body.status==='RESOLVED'){
   if(note.length<30||
      !/(?:Evidence|Reference):\s*\S+/i.test(note)){
    throw new BadRequestException(
     'Resolution requires at least 30 characters and an Evidence: or Reference: identifier'
    );
   }
  }

  const key={
   locationId:body.locationId,
   closingDate
  };

  return this.db.$transaction(async tx=>{
   const existing=await tx.hqClosingEscalation.findUnique({
    where:{locationId_closingDate:key}
   });

   // R10_3D20_RESOLUTION_GATE
   if(existing){
    await tx.$queryRaw`
     SELECT "id" FROM "HqClosingEscalation"
     WHERE "id" = ${existing.id}::uuid
     FOR UPDATE
    `;

    if(body.status==='RESOLVED'){
     const outstanding=await tx.hqCorrectiveAction.count({
      where:{
       escalationId:existing.id,
       status:{not:'COMPLETED'}
      }
     });

     if(outstanding>0){
      throw new ConflictException(
       `${outstanding} corrective action(s) remain outstanding`
      );
     }
    }
   }

   if(existing && !body.expectedUpdatedAt){
    throw new ConflictException(
     'Reload the escalation before updating it'
    );
   }

   if(!existing && body.expectedUpdatedAt){
    throw new ConflictException(
     'Escalation was changed or removed; reload'
    );
   }

   const data={
    ownerId:body.ownerId,
    priority:body.priority,
    status:body.status,
    note,
    updatedById:u.id,
    resolvedAt:body.status==='RESOLVED'
     ?(existing?.status==='RESOLVED'
       ?existing.resolvedAt||new Date()
       :new Date())
     :null
   };

   let saved;

   if(existing){
    const expected=new Date(body.expectedUpdatedAt!);

    if(Number.isNaN(expected.getTime())){
     throw new BadRequestException('Invalid update version');
    }

    const changed=await tx.hqClosingEscalation.updateMany({
     where:{
      id:existing.id,
      updatedAt:expected
     },
     data:{
      ...data,
      updatedAt:new Date()
     }
    });

    if(changed.count!==1){
     throw new ConflictException(
      'Another administrator updated this escalation; reload'
     );
    }

    saved=await tx.hqClosingEscalation.findUniqueOrThrow({
     where:{id:existing.id}
    });
   }else{
    saved=await tx.hqClosingEscalation.create({
     data:{
      ...key,
      createdById:u.id,
      ...data
     }
    });
   }

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:existing
      ?'HQ_CLOSING_ESCALATION_UPDATED'
      :'HQ_CLOSING_ESCALATION_CREATED',
     entityType:'HqClosingEscalation',
     entityId:saved.id,
     before:existing?{
      ownerId:existing.ownerId,
      priority:existing.priority,
      status:existing.status,
      note:existing.note,
      resolvedAt:existing.resolvedAt?.toISOString()||null
     }:undefined,
     after:{
      ownerId:saved.ownerId,
      priority:saved.priority,
      status:saved.status,
      note:saved.note,
      resolvedAt:saved.resolvedAt?.toISOString()||null
     }
    }
   });

   return saved;
  });
 }
 // R10_3D11_HISTORY
 async hqEscalationHistory(id:string,u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(id)){
   throw new BadRequestException('Valid escalation ID required');
  }

  const escalation=await this.db.hqClosingEscalation.findUnique({
   where:{id}
  });

  if(!escalation){
   throw new NotFoundException('Escalation not found');
  }

  return this.db.auditLog.findMany({
   where:{
    entityType:'HqClosingEscalation',
    entityId:id
   },
   select:{
    id:true,
    actorId:true,
    action:true,
    before:true,
    after:true,
    createdAt:true
   },
   orderBy:{createdAt:'desc'},
   take:100
  });
 }
 // R10_3D19_ACTION_SERVICE
 async hqCorrectiveActionBranches(u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  return this.db.location.findMany({
   where:{type:'BRANCH',active:true},
   select:{id:true,code:true,name:true},
   orderBy:{code:'asc'}
  });
 }

 async hqCorrectiveActions(u:Principal){
  const isHq=u.roles.includes('SUPER_ADMIN');

  if(!isHq&&!u.roles.includes('BRANCH_MANAGER')){
   throw new ForbiddenException('Manager access required');
  }

  const locations=isHq?[]:
   await this.db.userLocation.findMany({
    where:{userId:u.id},
    select:{locationId:true}
   });

  const rows=await this.db.hqCorrectiveAction.findMany({
   where:isHq?{}:{
    ownerId:u.id,
    locationId:{in:locations.map(l=>l.locationId)}
   },
   orderBy:[{dueAt:'asc'},{createdAt:'desc'}],
   take:500
  });

  return rows;
 }

 async createHqCorrectiveAction(body:{
  locationId:string;
  escalationId?:string;
  ownerId:string;
  title:string;
  description:string;
  priority:string;
  dueAt:string;
 },u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const title=typeof body?.title==='string'
   ?body.title.trim():'';
  const description=typeof body?.description==='string'
   ?body.description.trim():'';

  if(!uuid.test(body?.locationId||'')||
     !uuid.test(body?.ownerId||'')){
   throw new BadRequestException('Valid branch and owner required');
  }

  if(body.escalationId&&!uuid.test(body.escalationId)){
   throw new BadRequestException('Invalid escalation ID');
  }

  if(title.length<5||title.length>200||
     description.length<10||description.length>2000){
   throw new BadRequestException('Invalid title or description');
  }

  if(!['CRITICAL','HIGH','MEDIUM'].includes(body.priority)){
   throw new BadRequestException('Invalid priority');
  }

  const dueAt=new Date(body.dueAt);

  if(!Number.isFinite(dueAt.getTime())||
     dueAt.getTime()<=Date.now()){
   throw new BadRequestException('Future deadline required');
  }

  const [location,owner,escalation]=await Promise.all([
   this.db.location.findUnique({
    where:{id:body.locationId},
    select:{type:true,active:true}
   }),
   this.db.user.findUnique({
    where:{id:body.ownerId},
    select:{
     status:true,
     roles:{select:{role:{select:{code:true}}}},
     locations:{select:{locationId:true}}
    }
   }),
   body.escalationId
    ?this.db.hqClosingEscalation.findUnique({
      where:{id:body.escalationId},
      select:{locationId:true}
     })
    :Promise.resolve(null)
  ]);

  if(!location||location.type!=='BRANCH'||!location.active){
   throw new BadRequestException('Active branch required');
  }

  if(!owner||owner.status!=='ACTIVE'){
   throw new BadRequestException('Active owner required');
  }

  const codes=owner.roles.map(r=>r.role.code);
  const eligible=codes.includes('SUPER_ADMIN')||
   (codes.includes('BRANCH_MANAGER')&&
    owner.locations.some(l=>l.locationId===body.locationId));

  if(!eligible){
   throw new BadRequestException(
    'Owner must be HQ admin or manager assigned to this branch'
   );
  }

  if(body.escalationId&&
     (!escalation||escalation.locationId!==body.locationId)){
   throw new BadRequestException(
    'Escalation must belong to selected branch'
   );
  }

  return this.db.$transaction(async tx=>{
   // R10_3D20_ACTION_CREATION_GATE
   if(body.escalationId){
    await tx.$queryRaw`
     SELECT "id" FROM "HqClosingEscalation"
     WHERE "id" = ${body.escalationId}::uuid
     FOR UPDATE
    `;

    const linked=await tx.hqClosingEscalation.findUnique({
     where:{id:body.escalationId}
    });

    if(!linked||linked.locationId!==body.locationId){
     throw new BadRequestException('Invalid linked escalation');
    }

    if(linked.status==='RESOLVED'){
     throw new ConflictException(
      'Reopen the escalation before assigning new corrective work'
     );
    }
   }

   const action=await tx.hqCorrectiveAction.create({
    data:{
     locationId:body.locationId,
     escalationId:body.escalationId||null,
     ownerId:body.ownerId,
     title,
     description,
     priority:body.priority,
     dueAt,
     status:'OPEN',
     createdById:u.id,
     updatedById:u.id
    }
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'HQ_CORRECTIVE_ACTION_CREATED',
     entityType:'HqCorrectiveAction',
     entityId:action.id,
     after:{
      locationId:action.locationId,
      escalationId:action.escalationId,
      ownerId:action.ownerId,
      title:action.title,
      priority:action.priority,
      dueAt:action.dueAt.toISOString(),
      status:action.status
     }
    }
   });

   return action;
  });
 }

 async transitionHqCorrectiveAction(
  id:string,
  body:{status:string;evidence?:string;expectedUpdatedAt?:string},
  u:Principal
 ){
  const isHq=u.roles.includes('SUPER_ADMIN');

  if(!isHq&&!u.roles.includes('BRANCH_MANAGER')){
   throw new ForbiddenException('Manager access required');
  }

  if(!body?.expectedUpdatedAt){
   throw new ConflictException('Reload action before updating');
  }

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(id||'')){
   throw new BadRequestException('Invalid action ID');
  }

  if(!['IN_PROGRESS','COMPLETED'].includes(body?.status)){
   throw new BadRequestException('Invalid target status');
  }

  const evidence=typeof body.evidence==='string'
   ?body.evidence.trim():'';

  if(body.status==='COMPLETED'&&evidence.length<30){
   throw new BadRequestException(
    'Completion evidence must contain at least 30 characters'
   );
  }

  if(evidence.length>4000){
   throw new BadRequestException('Evidence too long');
  }

  return this.db.$transaction(async tx=>{
   const existing=await tx.hqCorrectiveAction.findUnique({
    where:{id}
   });

   if(!existing){
    throw new NotFoundException('Action not found');
   }

   if(!isHq){
    if(existing.ownerId!==u.id){
     throw new ForbiddenException('Action is not assigned to you');
    }

    this.branchAccess(u,existing.locationId);

    const assignment=await tx.userLocation.findUnique({
     where:{
      userId_locationId:{
       userId:u.id,
       locationId:existing.locationId
      }
     }
    });

    if(!assignment){
     throw new ForbiddenException('Branch assignment required');
    }
   }

   const valid=
    (existing.status==='OPEN'&&body.status==='IN_PROGRESS')||
    (existing.status==='IN_PROGRESS'&&body.status==='COMPLETED');

   if(!valid){
    throw new ConflictException('Invalid action transition');
   }

   if(body.expectedUpdatedAt&&
      existing.updatedAt.toISOString()!==body.expectedUpdatedAt){
    throw new ConflictException(
     'Action changed; refresh before updating'
    );
   }

   const changed=await tx.hqCorrectiveAction.updateMany({
    where:{id,status:existing.status,updatedAt:existing.updatedAt},
    data:{
     status:body.status,
     evidence:body.status==='COMPLETED'?evidence:existing.evidence,
     completedAt:body.status==='COMPLETED'?new Date():null,
     updatedById:u.id
    }
   });

   if(changed.count!==1){
    throw new ConflictException('Action updated concurrently');
   }

   const saved=await tx.hqCorrectiveAction.findUniqueOrThrow({
    where:{id}
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'HQ_CORRECTIVE_ACTION_'+body.status,
     entityType:'HqCorrectiveAction',
     entityId:id,
     before:{status:existing.status},
     after:{
      status:saved.status,
      evidence:saved.evidence,
      completedAt:saved.completedAt?.toISOString()||null
     }
    }
   });

   return saved;
  });
 }
 // R10_3D21_GOVERNANCE_QUEUE
 async hqGovernanceQueue(u:Principal){
  const isHq=u.roles.includes('SUPER_ADMIN');

  if(!isHq&&!u.roles.includes('BRANCH_MANAGER')){
   throw new ForbiddenException('Manager access required');
  }

  const assignments=isHq?[]:
   await this.db.userLocation.findMany({
    where:{userId:u.id},
    select:{locationId:true}
   });

  const rows=await this.db.hqCorrectiveAction.findMany({
   where:{
    status:{not:'COMPLETED'},
    ...(isHq?{}:{
     ownerId:u.id,
     locationId:{
      in:assignments.map(a=>a.locationId)
     }
    })
   },
   orderBy:{dueAt:'asc'}
  });

  const locationIds=[...new Set(rows.map(r=>r.locationId))];
  const ownerIds=[...new Set(rows.map(r=>r.ownerId))];

  const [locations,owners]=await Promise.all([
   this.db.location.findMany({
    where:{id:{in:locationIds}},
    select:{id:true,name:true,code:true}
   }),
   this.db.user.findMany({
    where:{id:{in:ownerIds}},
    select:{id:true,name:true,status:true}
   })
  ]);

  const locationMap=new Map(
   locations.map(l=>[l.id,l])
  );

  const ownerMap=new Map(
   owners.map(o=>[o.id,o])
  );

  const now=Date.now();

  const priorityRank:Record<string,number>={
   CRITICAL:0,
   HIGH:1,
   MEDIUM:2
  };

  const queue=rows.map(row=>{
   const remainingMs=row.dueAt.getTime()-now;

   const overdue=remainingMs<=0;
   const dueSoon=!overdue&&remainingMs<=86400000;

   return {
    ...row,
    branch:locationMap.get(row.locationId)||null,
    owner:ownerMap.get(row.ownerId)||null,
    overdue,
    dueSoon,
    remainingHours:Math.round(remainingMs/360000)/10
   };
  }).sort((a,b)=>
   Number(b.overdue)-Number(a.overdue)||
   (priorityRank[a.priority]??3)-
    (priorityRank[b.priority]??3)||
   a.dueAt.getTime()-b.dueAt.getTime()
  );

  return {
   generatedAt:new Date(now).toISOString(),
   summary:{
    outstanding:queue.length,
    overdue:queue.filter(a=>a.overdue).length,
    dueSoon:queue.filter(a=>a.dueSoon).length,
    critical:queue.filter(
     a=>a.priority==='CRITICAL'
    ).length,
    inProgress:queue.filter(
     a=>a.status==='IN_PROGRESS'
    ).length,
    inactiveOwners:queue.filter(
     a=>!a.owner||a.owner.status!=='ACTIVE'
    ).length
   },
   queue
  };
 }

 // R10_3D20_INTEGRATION_SERVICE
 async reviseHqCorrectiveAction(
  id:string,
  body:{
   ownerId:string;
   dueAt:string;
   priority:string;
   reason:string;
   expectedUpdatedAt:string;
  },
  u:Principal
 ){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(id||'')||!uuid.test(body?.ownerId||'')){
   throw new BadRequestException('Invalid action or owner ID');
  }

  const reason=typeof body.reason==='string'
   ?body.reason.trim():'';

  if(reason.length<10||reason.length>2000){
   throw new BadRequestException('Reason must contain 10-2000 characters');
  }

  if(!['CRITICAL','HIGH','MEDIUM'].includes(body.priority)){
   throw new BadRequestException('Invalid priority');
  }

  const dueAt=new Date(body.dueAt);

  if(!Number.isFinite(dueAt.getTime())||
     dueAt.getTime()<=Date.now()){
   throw new BadRequestException('Future deadline required');
  }

  if(!body.expectedUpdatedAt){
   throw new ConflictException('Reload action before updating');
  }

  return this.db.$transaction(async tx=>{
   const existing=await tx.hqCorrectiveAction.findUnique({
    where:{id}
   });

   if(!existing){
    throw new NotFoundException('Action not found');
   }

   if(existing.status==='COMPLETED'){
    throw new ConflictException('Completed actions cannot be revised');
   }

   if(existing.updatedAt.toISOString()!==body.expectedUpdatedAt){
    throw new ConflictException('Action changed; reload');
   }

   const owner=await tx.user.findUnique({
    where:{id:body.ownerId},
    include:{
     roles:{include:{role:true}},
     locations:true
    }
   });

   if(!owner||owner.status!=='ACTIVE'){
    throw new BadRequestException('Active owner required');
   }

   const allowed=owner.roles.some(r=>r.role.code==='SUPER_ADMIN')||
    (
     owner.roles.some(r=>r.role.code==='BRANCH_MANAGER')&&
     owner.locations.some(l=>l.locationId===existing.locationId)
    );

   if(!allowed){
    throw new ForbiddenException('Owner is not eligible for this branch');
   }

   const changed=await tx.hqCorrectiveAction.updateMany({
    where:{
     id,
     updatedAt:existing.updatedAt,
     status:existing.status
    },
    data:{
     ownerId:body.ownerId,
     priority:body.priority,
     dueAt,
     updatedById:u.id
    }
   });

   if(changed.count!==1){
    throw new ConflictException('Concurrent action update');
   }

   const saved=await tx.hqCorrectiveAction.findUniqueOrThrow({
    where:{id}
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'HQ_CORRECTIVE_ACTION_REVISED',
     entityType:'HqCorrectiveAction',
     entityId:id,
     before:{
      ownerId:existing.ownerId,
      priority:existing.priority,
      dueAt:existing.dueAt.toISOString()
     },
     after:{
      ownerId:saved.ownerId,
      priority:saved.priority,
      dueAt:saved.dueAt.toISOString(),
      reason
     }
    }
   });

   return saved;
  });
 }

 async hqCorrectiveActionHistory(id:string,u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)){
   throw new BadRequestException('Invalid action ID');
  }

  return this.db.auditLog.findMany({
   where:{
    entityType:'HqCorrectiveAction',
    entityId:id
   },
   orderBy:{createdAt:'desc'},
   take:100
  });
 }

 async hqEscalationActionSummary(u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const escalations=await this.db.hqClosingEscalation.findMany({
   orderBy:{updatedAt:'desc'},
   take:200
  });

  const actions=await this.db.hqCorrectiveAction.findMany({
   where:{
    escalationId:{in:escalations.map(e=>e.id)}
   },
   orderBy:{dueAt:'asc'}
  });

  return escalations.map(e=>{
   const linked=actions.filter(a=>a.escalationId===e.id);
   const outstanding=linked.filter(a=>a.status!=='COMPLETED');

   return {
    id:e.id,
    locationId:e.locationId,
    closingDate:e.closingDate,
    status:e.status,
    priority:e.priority,
    totalActions:linked.length,
    outstandingActions:outstanding.length,
    completedActions:linked.length-outstanding.length,
    overdueActions:outstanding.filter(
     a=>a.dueAt.getTime()<Date.now()
    ).length,
    actions:linked
   };
  });
 }

 // R10_3D18_INTELLIGENCE_SERVICE
 async hqNotificationIntelligence(u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const now=new Date();
  const since=new Date(now.getTime()-90*86400000);

  const breaches=await this.db.hqClosingSlaBreach.findMany({
   where:{detectedAt:{gte:since,lte:now}},
   select:{
    id:true,
    escalationId:true,
    locationId:true,
    priority:true,
    status:true,
    detectedAt:true
   },
   orderBy:{detectedAt:'desc'}
  });

  const ids=breaches.map(b=>b.id);

  const audits=ids.length
   ?await this.db.auditLog.findMany({
     where:{
      entityType:'HqClosingSlaBreach',
      entityId:{in:ids},
      action:'HQ_SLA_NOTIFICATION_ACKNOWLEDGED'
     },
     select:{entityId:true,createdAt:true},
     orderBy:{createdAt:'asc'}
    })
   :[];

  const ackMap=new Map<string,Date>();

  for(const audit of audits){
   if(!ackMap.has(audit.entityId)){
    ackMap.set(audit.entityId,audit.createdAt);
   }
  }

  const locationIds=[...new Set(
   breaches.map(b=>b.locationId)
  )];

  const locations=locationIds.length
   ?await this.db.location.findMany({
     where:{id:{in:locationIds}},
     select:{id:true,code:true,name:true}
    })
   :[];

  const locationMap=new Map(
   locations.map(l=>[l.id,l])
  );

  const escalationIds=[...new Set(
   breaches.map(b=>b.escalationId)
  )];

  const escalations=escalationIds.length
   ?await this.db.hqClosingEscalation.findMany({
     where:{id:{in:escalationIds}},
     select:{id:true,status:true}
    })
   :[];

  const escalationMap=new Map(
   escalations.map(e=>[e.id,e.status])
  );

  const weights:Record<string,number>={
   CRITICAL:5,
   HIGH:3,
   MEDIUM:1
  };

  const groups=new Map<string,{
   locationId:string;
   code:string;
   name:string;
   total:number;
   critical:number;
   high:number;
   medium:number;
   pending:number;
   overdueUnacknowledged:number;
   lateAcknowledgements:number;
   unresolvedEscalations:number;
   riskScore:number;
   latestBreachAt:string|null;
  }>();

  for(const breach of breaches){
   const location=locationMap.get(breach.locationId);

   let group=groups.get(breach.locationId);

   if(!group){
    group={
     locationId:breach.locationId,
     code:location?.code||'UNKNOWN',
     name:location?.name||'Unknown branch',
     total:0,
     critical:0,
     high:0,
     medium:0,
     pending:0,
     overdueUnacknowledged:0,
     lateAcknowledgements:0,
     unresolvedEscalations:0,
     riskScore:0,
     latestBreachAt:null
    };

    groups.set(breach.locationId,group);
   }

   group.total++;

   if(breach.priority==='CRITICAL')group.critical++;
   if(breach.priority==='HIGH')group.high++;
   if(breach.priority==='MEDIUM')group.medium++;

   if(breach.status==='PENDING')group.pending++;

   const ack=ackMap.get(breach.id);

   const elapsedHours=ack
    ?(ack.getTime()-breach.detectedAt.getTime())/3600000
    :(now.getTime()-breach.detectedAt.getTime())/3600000;

   const overdue=!ack&&elapsedHours>4;
   const late=!!ack&&elapsedHours>4;

   if(overdue)group.overdueUnacknowledged++;
   if(late)group.lateAcknowledgements++;

   if(escalationMap.get(breach.escalationId)!=='RESOLVED'){
    group.unresolvedEscalations++;
   }

   group.riskScore+=
    (weights[breach.priority]||1)+
    (overdue?3:0)+
    (late?1:0);

   const detected=breach.detectedAt.toISOString();

   if(!group.latestBreachAt||
      detected>group.latestBreachAt){
    group.latestBreachAt=detected;
   }
  }

  const branches=[...groups.values()].map(g=>({
   ...g,
   recurring:g.total>=3,
   attentionLevel:
    g.riskScore>=30?'CRITICAL':
    g.riskScore>=15?'HIGH':
    g.riskScore>=5?'MEDIUM':'LOW'
  })).sort(
   (a,b)=>b.riskScore-a.riskScore||
    b.overdueUnacknowledged-a.overdueUnacknowledged||
    a.code.localeCompare(b.code)
  );

  return {
   generatedAt:now.toISOString(),
   periodStart:since.toISOString(),
   periodEnd:now.toISOString(),
   scoringPolicy:{
    critical:5,
    high:3,
    medium:1,
    overdueUnacknowledgedBonus:3,
    lateAcknowledgementBonus:1,
    acknowledgementTargetHours:4,
    recurringThreshold:3
   },
   summary:{
    branchesWithBreaches:branches.length,
    totalBreaches:breaches.length,
    totalRiskScore:branches.reduce(
     (sum,b)=>sum+b.riskScore,0
    ),
    recurringBranches:branches.filter(
     b=>b.recurring
    ).length,
    criticalAttentionBranches:branches.filter(
     b=>b.attentionLevel==='CRITICAL'
    ).length,
    overdueUnacknowledged:branches.reduce(
     (sum,b)=>sum+b.overdueUnacknowledged,0
    )
   },
   branches
  };
 }
 // R10_3D17_ANALYTICS_SERVICE
 async hqSlaNotificationAnalytics(u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const now=new Date();
  const today=new Date(Date.UTC(
   now.getUTCFullYear(),
   now.getUTCMonth(),
   now.getUTCDate()
  ));
  const since=new Date(today.getTime()-89*86400000);

  const breaches=await this.db.hqClosingSlaBreach.findMany({
   where:{detectedAt:{gte:since,lte:now}},
   select:{
    id:true,
    locationId:true,
    priority:true,
    status:true,
    detectedAt:true
   },
   orderBy:{detectedAt:'asc'}
  });

  const ids=breaches.map(b=>b.id);

  const audits=ids.length
   ?await this.db.auditLog.findMany({
     where:{
      entityType:'HqClosingSlaBreach',
      entityId:{in:ids},
      action:'HQ_SLA_NOTIFICATION_ACKNOWLEDGED'
     },
     select:{entityId:true,createdAt:true},
     orderBy:{createdAt:'asc'}
    })
   :[];

  const ackMap=new Map<string,Date>();

  for(const audit of audits){
   if(!ackMap.has(audit.entityId)){
    ackMap.set(audit.entityId,audit.createdAt);
   }
  }

  const locationIds=[...new Set(
   breaches.map(b=>b.locationId)
  )];

  const locations=locationIds.length
   ?await this.db.location.findMany({
     where:{id:{in:locationIds}},
     select:{id:true,code:true,name:true}
    })
   :[];

  const locationMap=new Map(
   locations.map(l=>[l.id,l])
  );

  const dayKey=(d:Date)=>d.toISOString().slice(0,10);

  const daily=new Map<string,{
   date:string;
   detected:number;
   acknowledged:number;
   acknowledgedWithin4h:number;
   averageAckHours:number|null;
   ackTotalHours:number;
  }>();

  for(let i=0;i<90;i++){
   const date=dayKey(
    new Date(since.getTime()+i*86400000)
   );

   daily.set(date,{
    date,
    detected:0,
    acknowledged:0,
    acknowledgedWithin4h:0,
    averageAckHours:null,
    ackTotalHours:0
   });
  }

  const branchMap=new Map<string,{
   locationId:string;
   code:string;
   name:string;
   total:number;
   pending:number;
   acknowledged:number;
   closed:number;
   acknowledgedWithin4h:number;
   ackHoursTotal:number;
   averageAckHours:number|null;
  }>();

  const priorityMap=new Map<string,number>();
  let totalAcknowledged=0;
  let withinTarget=0;
  let totalAckHours=0;

  for(const breach of breaches){
   const detectedDay=dayKey(breach.detectedAt);
   const detection=daily.get(detectedDay);

   if(detection)detection.detected++;

   const location=locationMap.get(breach.locationId);
   let branch=branchMap.get(breach.locationId);

   if(!branch){
    branch={
     locationId:breach.locationId,
     code:location?.code||'UNKNOWN',
     name:location?.name||'Unknown branch',
     total:0,
     pending:0,
     acknowledged:0,
     closed:0,
     acknowledgedWithin4h:0,
     ackHoursTotal:0,
     averageAckHours:null
    };
    branchMap.set(breach.locationId,branch);
   }

   branch.total++;

   if(breach.status==='PENDING')branch.pending++;
   if(breach.status==='ACKNOWLEDGED')branch.acknowledged++;
   if(breach.status==='CLOSED')branch.closed++;

   priorityMap.set(
    breach.priority,
    (priorityMap.get(breach.priority)||0)+1
   );

   const ack=ackMap.get(breach.id);
   if(!ack)continue;

   const hours=Math.max(
    0,(ack.getTime()-breach.detectedAt.getTime())/3600000
   );

   totalAcknowledged++;
   totalAckHours+=hours;
   branch.ackHoursTotal+=hours;

   if(hours<=4){
    withinTarget++;
    branch.acknowledgedWithin4h++;
   }

   // Acknowledgements are plotted on their actual UTC date.
   const ackDay=daily.get(dayKey(ack));

   if(ackDay){
    ackDay.acknowledged++;
    ackDay.ackTotalHours+=hours;
   }
  }

  for(const day of daily.values()){
   day.averageAckHours=day.acknowledged
    ?Math.round(day.ackTotalHours/day.acknowledged*100)/100
    :null;
  }

  const branches=[...branchMap.values()].map(b=>{
   const acknowledgedCount=b.acknowledgedWithin4h;
   const ackCount=breaches.filter(
    row=>row.locationId===b.locationId&&ackMap.has(row.id)
   ).length;

   return {
    locationId:b.locationId,
    code:b.code,
    name:b.name,
    total:b.total,
    pending:b.pending,
    acknowledged:b.acknowledged,
    closed:b.closed,
    acknowledgedWithin4h:acknowledgedCount,
    averageAckHours:ackCount
     ?Math.round(b.ackHoursTotal/ackCount*100)/100
     :null
   };
  }).sort((a,b)=>b.total-a.total);

  return {
   generatedAt:now.toISOString(),
   periodStart:since.toISOString(),
   periodEnd:now.toISOString(),
   acknowledgementTargetHours:4,
   summary:{
    total:breaches.length,
    pending:breaches.filter(b=>b.status==='PENDING').length,
    acknowledged:totalAcknowledged,
    acknowledgedWithin4h:withinTarget,
    acknowledgementRate:breaches.length
     ?Math.round(totalAcknowledged/breaches.length*10000)/100
     :null,
    averageAckHours:totalAcknowledged
     ?Math.round(totalAckHours/totalAcknowledged*100)/100
     :null
   },
   daily:[...daily.values()].map(
    ({ackTotalHours,...day})=>day
   ),
   branches,
   priorities:[...priorityMap.entries()].map(
    ([priority,count])=>({priority,count})
   )
  };
 }
 // R10_3D16_GOVERNANCE_SERVICE
 async hqSlaNotificationGovernance(u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const now=new Date();
  const since=new Date(now.getTime()-30*86400000);
  const acknowledgementTargetHours=4;

  const breaches=await this.db.hqClosingSlaBreach.findMany({
   where:{detectedAt:{gte:since,lte:now}},
   orderBy:{detectedAt:'desc'},
   select:{
    id:true,
    escalationId:true,
    locationId:true,
    priority:true,
    detectedAt:true,
    dueAt:true,
    status:true
   }
  });

  const ids=breaches.map(b=>b.id);

  const audits=ids.length
   ?await this.db.auditLog.findMany({
     where:{
      entityType:'HqClosingSlaBreach',
      entityId:{in:ids},
      action:'HQ_SLA_NOTIFICATION_ACKNOWLEDGED'
     },
     select:{
      entityId:true,
      actorId:true,
      createdAt:true
     },
     orderBy:{createdAt:'asc'}
    })
   :[];

  const firstAcknowledgement=new Map<
   string,{at:Date;actorId:string|null}
  >();

  for(const audit of audits){
   if(!firstAcknowledgement.has(audit.entityId)){
    firstAcknowledgement.set(audit.entityId,{
     at:audit.createdAt,
     actorId:audit.actorId
    });
   }
  }

  const locationIds=[...new Set(
   breaches.map(b=>b.locationId)
  )];

  const locations=locationIds.length
   ?await this.db.location.findMany({
     where:{id:{in:locationIds}},
     select:{id:true,code:true,name:true}
    })
   :[];

  const locationMap=new Map(
   locations.map(l=>[l.id,l])
  );

  const items=breaches.map(b=>{
   const ack=firstAcknowledgement.get(b.id);
   const ageHours=Math.max(
    0,(now.getTime()-b.detectedAt.getTime())/3600000
   );
   const ackHours=ack
    ?Math.max(
      0,(ack.at.getTime()-b.detectedAt.getTime())/3600000
     )
    :null;

   const branch=locationMap.get(b.locationId);

   return {
    id:b.id,
    escalationId:b.escalationId,
    locationId:b.locationId,
    branchCode:branch?.code||'UNKNOWN',
    branchName:branch?.name||'Unknown branch',
    priority:b.priority,
    status:b.status,
    detectedAt:b.detectedAt.toISOString(),
    dueAt:b.dueAt.toISOString(),
    ageHours:Math.round(ageHours*100)/100,
    acknowledgementHours:ackHours===null
     ?null
     :Math.round(ackHours*100)/100,
    acknowledgedAt:ack?.at.toISOString()||null,
    acknowledgedById:ack?.actorId||null,
    acknowledgementOverdue:
     !ack&&ageHours>=acknowledgementTargetHours,
    acknowledgedLate:
     ackHours!==null&&
     ackHours>acknowledgementTargetHours
   };
  });

  const acknowledged=items.filter(
   i=>i.acknowledgementHours!==null
  );

  const pending=items.filter(
   i=>i.status==='PENDING'
  );

  const overdue=pending.filter(
   i=>i.acknowledgementOverdue
  );

  const avgHours=acknowledged.length
   ?acknowledged.reduce(
     (sum,i)=>sum+(i.acknowledgementHours||0),0
    )/acknowledged.length
   :null;

  const branchGroups=new Map<string,typeof items>();

  for(const item of items){
   const group=branchGroups.get(item.locationId)||[];
   group.push(item);
   branchGroups.set(item.locationId,group);
  }

  const branches=[...branchGroups.entries()].map(
   ([locationId,group])=>({
    locationId,
    branchCode:group[0].branchCode,
    branchName:group[0].branchName,
    total:group.length,
    pending:group.filter(i=>i.status==='PENDING').length,
    acknowledged:group.filter(
     i=>i.status==='ACKNOWLEDGED'
    ).length,
    closed:group.filter(i=>i.status==='CLOSED').length,
    overdueUnacknowledged:group.filter(
     i=>i.acknowledgementOverdue
    ).length
   })
  ).sort(
   (a,b)=>
    b.overdueUnacknowledged-a.overdueUnacknowledged||
    b.pending-a.pending||
    a.branchCode.localeCompare(b.branchCode)
  );

  return {
   generatedAt:now.toISOString(),
   periodStart:since.toISOString(),
   periodEnd:now.toISOString(),
   acknowledgementTargetHours,
   summary:{
    total:items.length,
    pending:pending.length,
    acknowledged:items.filter(
     i=>i.status==='ACKNOWLEDGED'
    ).length,
    closed:items.filter(
     i=>i.status==='CLOSED'
    ).length,
    overdueUnacknowledged:overdue.length,
    acknowledgedLate:acknowledged.filter(
     i=>i.acknowledgedLate
    ).length,
    averageAcknowledgementHours:
     avgHours===null?null:Math.round(avgHours*100)/100
   },
   branches,
   items
  };
 }
 // R10_3D15_NOTIFICATION_MANAGEMENT
 async manageHqSlaNotification(
  id:string,
  body:{status:string;note:string},
  u:Principal
 ){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(id||'')){
   throw new BadRequestException('Valid notification ID required');
  }

  if(!body||!['ACKNOWLEDGED','CLOSED'].includes(body.status)){
   throw new BadRequestException('Invalid notification status');
  }

  const note=typeof body.note==='string'?body.note.trim():'';

  if(note.length<10||note.length>2000){
   throw new BadRequestException('Note must contain 10-2000 characters');
  }

  return this.db.$transaction(async tx=>{
   const existing=await tx.hqClosingSlaBreach.findUnique({
    where:{id}
   });

   if(!existing){
    throw new NotFoundException('Notification not found');
   }

   const allowed=
    (existing.status==='PENDING'&&body.status==='ACKNOWLEDGED')||
    (existing.status==='ACKNOWLEDGED'&&body.status==='CLOSED');

   if(!allowed){
    throw new ConflictException(
     'Invalid or outdated notification transition'
    );
   }

   if(body.status==='CLOSED'){
    const escalation=await tx.hqClosingEscalation.findUnique({
     where:{id:existing.escalationId},
     select:{status:true}
    });

    if(!escalation||escalation.status!=='RESOLVED'){
     throw new ConflictException(
      'Resolve the associated escalation before closing its notification'
     );
    }
   }

   const changed=await tx.hqClosingSlaBreach.updateMany({
    where:{id,status:existing.status},
    data:{status:body.status}
   });

   if(changed.count!==1){
    throw new ConflictException(
     'Notification changed concurrently; refresh'
    );
   }

   const saved=await tx.hqClosingSlaBreach.findUniqueOrThrow({
    where:{id}
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'HQ_SLA_NOTIFICATION_'+body.status,
     entityType:'HqClosingSlaBreach',
     entityId:id,
     before:{
      status:existing.status
     },
     after:{
      status:saved.status,
      note,
      escalationId:saved.escalationId,
      actorId:u.id
     }
    }
   });

   return saved;
  });
 }

 async hqSlaNotificationHistory(
  id:string,
  u:Principal
 ){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(id||'')){
   throw new BadRequestException('Valid notification ID required');
  }

  const breach=await this.db.hqClosingSlaBreach.findUnique({
   where:{id},
   select:{id:true}
  });

  if(!breach){
   throw new NotFoundException('Notification not found');
  }

  return this.db.auditLog.findMany({
   where:{
    entityType:'HqClosingSlaBreach',
    entityId:id
   },
   select:{
    id:true,
    actorId:true,
    action:true,
    after:true,
    createdAt:true
   },
   orderBy:{createdAt:'desc'},
   take:100
  });
 }
 // R10_3D13_BREACH_SCAN
 async hqClosingSlaBreaches(u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  return this.db.hqClosingSlaBreach.findMany({
   orderBy:{detectedAt:'desc'},
   take:200
  });
 }

 async scanHqClosingSlaBreaches(u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }

  const now=new Date();
  const policy:Record<string,number>={
   CRITICAL:4,
   HIGH:24,
   MEDIUM:72
  };

  const escalations=await this.db.hqClosingEscalation.findMany({
   where:{status:{not:'RESOLVED'}},
   select:{
    id:true,
    locationId:true,
    priority:true,
    createdAt:true
   }
  });

  const overdue=escalations.flatMap(row=>{
   const hours=policy[row.priority];

   if(!hours)return [];

   const dueAt=new Date(
    row.createdAt.getTime()+hours*3600000
   );

   if(dueAt>now)return [];

   return [{
    id:row.id,
    escalationId:row.id,
    locationId:row.locationId,
    priority:row.priority,
    slaHours:hours,
    dueAt
   }];
  });

  const result=await this.db.hqClosingSlaBreach.createMany({
   data:overdue.map(({id,...data})=>({
    ...data,
    id
   })),
   skipDuplicates:true
  });

  return {
   scanned:escalations.length,
   overdue:overdue.length,
   newlyRecorded:result.count,
   detectedAt:now.toISOString(),
   deliveryEnabled:false
  };
 }
 // R10_3D7_HQ_OVERSIGHT
 async hqClosingOversight(u:Principal){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ administrator access required');
  }

  const branches=await this.db.location.findMany({
   where:{type:'BRANCH',active:true},
   select:{id:true,code:true,name:true},
   orderBy:{code:'asc'}
  });

  const now=new Date();
  const today=new Date(Date.UTC(
   now.getUTCFullYear(),
   now.getUTCMonth(),
   now.getUTCDate()
  ));

  // Seven completed UTC dates; today's closing is not due yet.
  const dates=Array.from({length:7},(_,i)=>{
   const d=new Date(today);
   d.setUTCDate(d.getUTCDate()-(i+1));
   return d.toISOString().slice(0,10);
  });

  const from=new Date(dates[6]+'T00:00:00.000Z');
  const ids=branches.map(b=>b.id);

  if(ids.length===0){
   return {
    generatedAt:now.toISOString(),
    dates,
    summary:{
     branches:0,
     expectedClosings:0,
     acknowledgedClosings:0,
     missingClosings:0,
     openIncidents:0
    },
    branches:[]
   };
  }

  const [reviews,incidents]=await Promise.all([
   this.db.branchClosingReview.findMany({
    where:{
     locationId:{in:ids},
     closingDate:{gte:from,lt:today}
    },
    select:{
     locationId:true,
     closingDate:true,
     status:true,
     signedAt:true
    }
   }),
   this.db.branchClosingDriftIncident.findMany({
    where:{
     locationId:{in:ids},
     status:{not:'RESOLVED'}
    },
    select:{
     locationId:true,
     status:true,
     changedSections:true,
     currentIssues:true,
     closingDate:true
    }
   })
  ]);

  const rows=branches.map(branch=>{
   const branchReviews=reviews.filter(
    r=>r.locationId===branch.id
   );
   const branchIncidents=incidents.filter(
    i=>i.locationId===branch.id
   );

   const reviewDates=new Set(
    branchReviews.map(r=>
     r.closingDate.toISOString().slice(0,10)
    )
   );

   return {
    locationId:branch.id,
    code:branch.code,
    name:branch.name,
    expectedClosings:dates.length,
    acknowledgedClosings:reviewDates.size,
    missingClosings:dates.filter(
     date=>!reviewDates.has(date)
    ).length,
    missingDates:dates.filter(
     date=>!reviewDates.has(date)
    ),
    openIncidents:branchIncidents.length,
    incidentStatuses:branchIncidents.reduce(
     (acc:Record<string,number>,incident)=>{
      acc[incident.status]=(acc[incident.status]||0)+1;
      return acc;
     },
     {}
    ),
    lastAcknowledgedAt:branchReviews
     .map(r=>r.signedAt.toISOString())
     .sort()
     .reverse()[0]||null
   };
  });

  return {
   generatedAt:now.toISOString(),
   dates,
   summary:{
    branches:rows.length,
    expectedClosings:rows.reduce(
     (n,r)=>n+r.expectedClosings,0
    ),
    acknowledgedClosings:rows.reduce(
     (n,r)=>n+r.acknowledgedClosings,0
    ),
    missingClosings:rows.reduce(
     (n,r)=>n+r.missingClosings,0
    ),
    openIncidents:rows.reduce(
     (n,r)=>n+r.openIncidents,0
    )
   },
   branches:rows
  };
 }
 // R10_3D_CLOSING_REVIEW
 async closingReviews(locationId:string,u:Principal){
  if(!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(locationId||'')){
   throw new BadRequestException('Valid locationId required');
  }

  if(!u.roles.some(r=>
   r==='SUPER_ADMIN'||r==='BRANCH_MANAGER'
  )){
   throw new ForbiddenException('Manager access required');
  }

  this.branchAccess(u,locationId);

  return this.db.branchClosingReview.findMany({
   where:{locationId},
   orderBy:{closingDate:'desc'},
   take:90
  });
 }

 // R10_3D4_HISTORICAL_CHECK
 // R10_3D5_DRIFT_QUEUE
 // R10_3D6_INCIDENTS
 async closingIncidents(locationId:string,u:Principal){
  this.branchAccess(u,locationId);

  return this.db.branchClosingDriftIncident.findMany({
   where:{locationId},
   orderBy:{lastDetectedAt:'desc'},
   take:100
  });
 }

 async captureClosingDrift(locationId:string,u:Principal){
  this.branchAccess(u,locationId);

  const scan=await this.closingDriftQueue(locationId,u);
  let created=0;
  let updated=0;

  for(const row of scan.rows){
   if(row.integrityStatus!=='CHANGES_DETECTED')continue;

   const existing=await this.db.branchClosingDriftIncident.findUnique({
    where:{reviewId:row.reviewId}
   });

   const data={
    changedSections:row.changedSections,
    currentIssues:row.currentIssues,
    lastDetectedAt:new Date()
   };

   if(existing){
    await this.db.branchClosingDriftIncident.update({
     where:{id:existing.id},
     data
    });
    updated++;
   }else{
    try{
     await this.db.branchClosingDriftIncident.create({
      data:{
       reviewId:row.reviewId,
       locationId,
       closingDate:new Date(row.date+'T00:00:00.000Z'),
       ...data
      }
     });
     created++;
    }catch(e){
     if(
      e instanceof Prisma.PrismaClientKnownRequestError&&
      e.code==='P2002'
     ){
      await this.db.branchClosingDriftIncident.update({
       where:{reviewId:row.reviewId},
       data
      });
      updated++;
     }else{
      throw e;
     }
    }
   }
  }

  return {
   scanned:scan.scanned,
   changed:scan.changed,
   failed:scan.failed,
   created,
   updated,
   incidents:await this.closingIncidents(locationId,u)
  };
 }

 async transitionClosingIncident(
  id:string,
  body:{status:string;note:string},
  u:Principal
 ){
  if(!u.roles.some(r=>
   r==='SUPER_ADMIN'||r==='BRANCH_MANAGER'
  )){
   throw new ForbiddenException('Manager role required');
  }

  const status=body?.status;
  const note=body?.note?.trim();

  if(
   !['INVESTIGATING','RESOLVED','REOPENED'].includes(status)||
   !note||note.length>2000
  ){
   throw new BadRequestException(
    'Valid status and note (1-2000 characters) required'
   );
  }

  const incident=await this.db.branchClosingDriftIncident.findUnique({
   where:{id}
  });

  if(!incident){
   throw new NotFoundException('Closing incident not found');
  }

  this.branchAccess(u,incident.locationId);

  if(
   (status==='INVESTIGATING'&&incident.status!=='OPEN'&&incident.status!=='REOPENED')||
   (status==='RESOLVED'&&incident.status!=='INVESTIGATING')||
   (status==='REOPENED'&&incident.status!=='RESOLVED')
  ){
   throw new ConflictException('Invalid incident transition');
  }

  const nextStatus=status==='REOPENED'?'OPEN':status;

  return this.db.$transaction(async tx=>{
   const changed=await tx.branchClosingDriftIncident.updateMany({
    where:{id,status:incident.status},
    data:{
     status:nextStatus,
     ownerId:status==='INVESTIGATING'?u.id:incident.ownerId,
     resolutionNote:note,
     resolvedAt:status==='RESOLVED'?new Date():null,
     resolvedById:status==='RESOLVED'?u.id:null
    }
   });

   if(changed.count!==1){
    throw new ConflictException('Incident changed concurrently');
   }

   const result=await tx.branchClosingDriftIncident.findUniqueOrThrow({
    where:{id}
   });

   await tx.auditLog.create({
    data:{
     actorId:u.id,
     action:'BRANCH_CLOSING_DRIFT_'+status,
     entityType:'BranchClosingDriftIncident',
     entityId:id,
     before:{status:incident.status},
     after:{
      status:nextStatus,
      note,
      actorId:u.id
     }
    }
   });

   return result;
  });
 }
 async closingDriftQueue(
  locationId:string,
  u:Principal
 ){
  const uuid=
   /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(locationId||'')){
   throw new BadRequestException('Valid locationId required');
  }

  if(!u.roles.some(r=>
   r==='SUPER_ADMIN'||r==='BRANCH_MANAGER'
  )){
   throw new ForbiddenException('Manager role required');
  }

  this.branchAccess(u,locationId);

  const reviews=await this.db.branchClosingReview.findMany({
   where:{locationId},
   orderBy:{closingDate:'desc'},
   take:20,
   select:{
    id:true,
    closingDate:true,
    signedAt:true,
    signedById:true,
    status:true
   }
  });

  const rows=[];

  // Sequential execution avoids launching a large
  // number of reconciliation queries concurrently.
  for(const review of reviews){
   const date=review.closingDate.toISOString().slice(0,10);

   try{
    const integrity=await this.closingReviewIntegrity(
     locationId,date,u
    );

    rows.push({
     reviewId:review.id,
     date,
     signedAt:review.signedAt,
     signedById:review.signedById,
     acknowledgementStatus:review.status,
     integrityStatus:integrity.status,
     changed:integrity.changed,
     changedSections:integrity.changedSections,
     currentIssues:integrity.currentIssues,
     pendingPaymentCases:integrity.pendingPaymentCases,
     error:null as string|null
    });
   }catch(e){
    rows.push({
     reviewId:review.id,
     date,
     signedAt:review.signedAt,
     signedById:review.signedById,
     acknowledgementStatus:review.status,
     integrityStatus:'CHECK_FAILED',
     changed:false,
     changedSections:[] as string[],
     currentIssues:[] as string[],
     pendingPaymentCases:0,
     error:'Integrity check could not be completed'
    });
   }
  }

  return {
   locationId,
   generatedAt:new Date().toISOString(),
   scanned:rows.length,
   limit:20,
   truncated:reviews.length===20,
   changed:rows.filter(
    r=>r.integrityStatus==='CHANGES_DETECTED'
   ).length,
   unchanged:rows.filter(
    r=>r.integrityStatus==='NO_CHANGES_DETECTED'
   ).length,
   failed:rows.filter(
    r=>r.integrityStatus==='CHECK_FAILED'
   ).length,
   rows,
   note:
    'Read-only point-in-time drift scan. '+
    'Historical acknowledgements remain unchanged.'
  };
 }
 async closingReviewIntegrity(
  locationId:string,
  date:string,
  u:Principal
 ){
  const uuid=
   /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if(!uuid.test(locationId||'')){
   throw new BadRequestException('Valid locationId required');
  }

  if(!u.roles.some(r=>
   r==='SUPER_ADMIN'||r==='BRANCH_MANAGER'
  )){
   throw new ForbiddenException('Manager role required');
  }

  this.branchAccess(u,locationId);

  if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')){
   throw new BadRequestException('Date must use YYYY-MM-DD');
  }

  const closingDate=new Date(date+'T00:00:00.000Z');

  if(
   Number.isNaN(closingDate.getTime())||
   closingDate.toISOString().slice(0,10)!==date
  ){
   throw new BadRequestException('Invalid date');
  }

  const existing=await this.db.branchClosingReview.findUnique({
   where:{
    locationId_closingDate:{locationId,closingDate}
   }
  });

  if(!existing){
   throw new NotFoundException(
    'No closing acknowledgement exists for this branch date'
   );
  }

  const current=await this.branchReconciliation(
   locationId,date,date,u
  );

  const stored=existing.snapshot as Record<string,any>;

  // Compare only financial data and exception indicators.
  // Generation timestamps are intentionally excluded.
  const projection=(report:any)=>({
   status:report.status,
   issues:[...(report.issues||[])].sort(),
   sales:report.sales,
   shifts:report.shifts,
   drawer:report.drawer,
   refunds:report.refunds
  });

  const before=projection(stored);
  const after=projection(current);

  const changedSections:string[]=[];

  for(const key of [
   'status','issues','sales','shifts','drawer','refunds'
  ]){
   if(
    JSON.stringify((before as any)[key])!==
    JSON.stringify((after as any)[key])
   ){
    changedSections.push(key);
   }
  }

  const pendingPaymentCases=
   await this.db.paymentException.count({
    where:{
     locationId,
     status:{in:['OPEN','UNDER_REVIEW']}
    }
   });

  const storedPendingCases=
   Number(stored.pendingPaymentCases??0);

  if(pendingPaymentCases!==storedPendingCases){
   changedSections.push('paymentCases');
  }

  const currentIssues=[
   ...current.issues,
   ...(pendingPaymentCases>0
    ?['UNRESOLVED_PAYMENT_CASES']
    :[])
  ];

  const changed=changedSections.length>0;

  return {
   reviewId:existing.id,
   locationId,
   date,
   acknowledgedAt:existing.signedAt,
   checkedAt:new Date().toISOString(),
   changed,
   status:changed
    ?'CHANGES_DETECTED'
    :'NO_CHANGES_DETECTED',
   changedSections,
   currentIssues,
   pendingPaymentCases,
   storedPendingCases,
   originalStatus:stored.status||null,
   currentStatus:current.status,
   note:
    'Comparison reflects records visible at check time. '+
    'It is not a transactionally locked financial close.'
  };
 }
 async acknowledgeClosing(
  body:{locationId:string;date:string;note:string},
  u:Principal
 ){
  if(!u.roles.some(r=>
   r==='SUPER_ADMIN'||r==='BRANCH_MANAGER'
  )){
   throw new ForbiddenException('Manager access required');
  }

  const locationId=body?.locationId;
  const date=body?.date;
  const note=body?.note?.trim();

  if(!locationId||!date||!note||note.length>2000){
   throw new BadRequestException(
    'locationId, date and review note (max 2000 chars) required'
   );
  }

  this.branchAccess(u,locationId);

  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)){
   throw new BadRequestException('Date must use YYYY-MM-DD');
  }

  const closingDate=new Date(date+'T00:00:00.000Z');

  if(
   Number.isNaN(closingDate.getTime())||
   closingDate.toISOString().slice(0,10)!==date
  ){
   throw new BadRequestException('Invalid closing date');
  }

  const today=new Date().toISOString().slice(0,10);

  if(date>=today){
   throw new BadRequestException(
    'Only completed past UTC dates can be reviewed'
   );
  }

  // R10_3D3_CLOSING_INTEGRITY
  // Wait at least 24 hours after the selected UTC day ends.
  const closingDayEnd=new Date(
   closingDate.getTime()+86400000
  );

  const coolingOffEnds=new Date(
   closingDayEnd.getTime()+86400000
  );

  if(new Date()<coolingOffEnds){
   throw new ConflictException(
    'Closing review requires a 24-hour cooling-off period'
   );
  }

  const report=await this.branchReconciliation(
   locationId,date,date,u
  );

  const dayRange={
   gte:closingDate,
   lt:closingDayEnd
  };

  // Check every shift overlapping the selected day,
  // including shifts opened before that day.
  const shifts=await this.db.posShift.findMany({
   where:{
    locationId,
    openedAt:{lt:closingDayEnd},
    OR:[
     {closedAt:{gte:closingDate}},
     {closedAt:null}
    ]
   },
   select:{
    id:true,
    status:true,
    openedAt:true,
    closedAt:true
   }
  });

  if(shifts.some(s=>s.status!=='CLOSED'||!s.closedAt)){
   throw new ConflictException(
    'Closing review blocked: shift remains open'
   );
  }

  const shiftIds=shifts.map(s=>s.id);

  const snapshots=shiftIds.length
   ?await this.db.posShiftClosingSnapshot.findMany({
     where:{locationId,shiftId:{in:shiftIds}},
     select:{
      shiftId:true,
      closedAt:true,
      variance:true
     }
    })
   :[];

  const snapshotIds=new Set(snapshots.map(s=>s.shiftId));

  if(
   !shiftIds.length||
   shiftIds.some(id=>!snapshotIds.has(id))
  ){
   throw new ConflictException(
    'Closing review blocked: missing shift closing snapshot'
   );
  }

  if(snapshots.some(s=>!s.variance.isZero())){
   throw new ConflictException(
    'Closing review blocked: shift cash variance'
   );
  }

  const lateSales=await this.db.posSale.findMany({
   where:{
    locationId,
    shiftId:{in:shiftIds},
    status:'ACCEPTED'
   },
   select:{
    id:true,
    shiftId:true,
    syncedAt:true
   }
  });

  const closedAtByShift=new Map(
   snapshots.map(s=>[s.shiftId,s.closedAt])
  );

  if(lateSales.some(s=>{
   const closedAt=closedAtByShift.get(s.shiftId);
   return !closedAt||s.syncedAt>closedAt;
  })){
   throw new ConflictException(
    'Closing review blocked: late-synced sales require review'
   );
  }

  // Outstanding POS refund obligations may originate
  // from returns created before the selected date.
  const allReturns=await this.db.posReturn.findMany({
   where:{locationId,createdAt:{lt:closingDayEnd}},
   include:{lines:true,settlements:true}
  });

  const toCents=(v:Prisma.Decimal)=>
   v.mul(100)
    .toDecimalPlaces(0,Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();

  const unsettled=allReturns.some(ret=>{
   const due=ret.lines.reduce(
    (sum,line)=>sum+toCents(line.refundAmount),0
   );

   const settled=ret.settlements
    .filter(s=>s.settledAt<closingDayEnd)
    .reduce(
     (sum,s)=>sum+toCents(s.amount),0
    );

   return due!==settled;
  });

  if(unsettled){
   throw new ConflictException(
    'Closing review blocked: refund obligations require reconciliation'
   );
  }

  if(
   report.status!=='NO_DETECTED_EXCEPTIONS'||
   report.issues.length>0||
   report.shifts.closedInPeriod<1
  ){
   throw new ConflictException(
    'Closing review blocked: reconciliation incomplete or exceptions detected'
   );
  }

  const pendingCases=await this.db.paymentException.count({
   where:{
    locationId,
    status:{in:['OPEN','UNDER_REVIEW']}
   }
  });

  if(pendingCases>0){
   throw new ConflictException(
    'Closing review blocked: unresolved payment exception cases'
   );
  }

  const existing=await this.db.branchClosingReview.findUnique({
   where:{
    locationId_closingDate:{locationId,closingDate}
   }
  });

  if(existing){
   throw new ConflictException(
    'This branch date already has a review acknowledgement'
   );
  }

  try{
   return await this.db.$transaction(async tx=>{
    const created=await tx.branchClosingReview.create({
     data:{
      locationId,
      closingDate,
      status:'REVIEW_ACKNOWLEDGED',
      snapshot:JSON.parse(JSON.stringify({
       ...report,
       pendingPaymentCases:pendingCases,
       reviewedAt:new Date().toISOString()
      })) as Prisma.InputJsonValue,
      note,
      signedById:u.id
     }
    });

    await tx.auditLog.create({
     data:{
      actorId:u.id,
      action:'BRANCH_CLOSING_REVIEW_ACKNOWLEDGED',
      entityType:'BranchClosingReview',
      entityId:created.id,
      after:{
       locationId,
       date,
       status:created.status,
       signedById:u.id
      }
     }
    });

    return created;
   });
  }catch(e){
   if(
    e instanceof Prisma.PrismaClientKnownRequestError&&
    e.code==='P2002'
   ){
    throw new ConflictException(
     'Closing review already exists for this branch date'
    );
   }

   throw e;
  }
 }
}
@Controller('pos') @UseGuards(JwtAuthGuard,RolesGuard)
export class PosController {

 @Get('returns/:returnId/refund-position')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 refundPosition(
  @Param('returnId') returnId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.refundPosition(returnId,u);
 }

 constructor(private pos:PosService){}

 // R10_3D25_OFFLINE_AUTHORIZATION_ROUTE


 @Post('offline/authorizations/reconcile')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 reconcileOfflineAuthorizationRoute(
  @Body() dto:ReconcileOfflineAuthorizationDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.reconcileOfflineAuthorization(dto,u);
 }


 @Get('offline/authorizations')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 listOfflineAuthorizationsRoute(
  @Query('locationId') locationId:string|undefined,
  @Query('page') page:string|undefined,
  @CurrentUser() u:Principal
 ){
  return this.pos.listOfflineAuthorizations(locationId,page,u);
 }

 @Post('offline/authorizations/recover')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 recoverOfflineAuthorizationRoute(
  @Body() dto:RecoverOfflineAuthorizationDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.recoverOfflineAuthorization(dto,u);
 }

 @Post('offline/authorizations/suspend')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 suspendOfflineAuthorizationRoute(
  @Body() dto:SuspendOfflineAuthorizationDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.suspendOfflineAuthorization(dto,u);
 }


 @Get('offline/exceptions')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 listOfflineExceptionsRoute(
  @Query('locationId') locationId:string|undefined,
  @Query('page') page:string|undefined,
  @CurrentUser() u:Principal
 ){
  return this.pos.listOfflineExceptions(
   locationId,page,u
  );
 }

 @Post('offline/authorizations/resume')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 resumeOfflineAuthorizationRoute(
  @Body() dto:ResumeOfflineAuthorizationDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.resumeOfflineAuthorization(dto,u);
 }

 @Post('offline/authorizations')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 issueOfflineAuthorizationRoute(
  @Body() dto:IssueOfflineAuthorizationDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.issueOfflineAuthorization(dto,u);
 }


 // R10_3D7_HQ_OVERSIGHT_ROUTE
 // R10_3D10C_OWNER_DIRECTORY_ROUTE
 @Get('finance/hq-closing-escalation-owners')
 @Roles('SUPER_ADMIN')
 hqEscalationOwnersRoute(@CurrentUser() u:Principal){
  return this.pos.hqEscalationOwners(u);
 }
 // R10_3D11_HISTORY_ROUTE
 @Get('finance/hq-closing-escalations/:id/history')
 @Roles('SUPER_ADMIN')
 hqEscalationHistoryRoute(
  @Param('id') id:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.hqEscalationHistory(id,u);
 }
 // R10_3D19_ACTION_ROUTES
 @Get('finance/hq-corrective-action-branches')
 @Roles('SUPER_ADMIN')
 async hqCorrectiveActionBranchesRoute(
  @CurrentUser() u:Principal
 ){
  if(!u.roles.includes('SUPER_ADMIN')){
   throw new ForbiddenException('HQ access required');
  }
  return this.pos.hqCorrectiveActionBranches(u);
 }

 @Get('finance/hq-corrective-actions')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 hqCorrectiveActionsRoute(@CurrentUser() u:Principal){
  return this.pos.hqCorrectiveActions(u);
 }

 @Post('finance/hq-corrective-actions')
 @Roles('SUPER_ADMIN')
 createHqCorrectiveActionRoute(
  @Body() body:{
   locationId:string;
   escalationId?:string;
   ownerId:string;
   title:string;
   description:string;
   priority:string;
   dueAt:string;
  },
  @CurrentUser() u:Principal
 ){
  return this.pos.createHqCorrectiveAction(body,u);
 }

 @Post('finance/hq-corrective-actions/:id/status')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 transitionHqCorrectiveActionRoute(
  @Param('id') id:string,
  @Body() body:{
   status:string;
   evidence?:string;
   expectedUpdatedAt?:string;
  },
  @CurrentUser() u:Principal
 ){
  return this.pos.transitionHqCorrectiveAction(id,body,u);
 }
 // R10_3D21_GOVERNANCE_QUEUE_ROUTE
 @Get('finance/hq-governance-queue')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 hqGovernanceQueueRoute(@CurrentUser() u:Principal){
  return this.pos.hqGovernanceQueue(u);
 }

 // R10_3D20_INTEGRATION_ROUTES
 @Post('finance/hq-corrective-actions/:id/revise')
 @Roles('SUPER_ADMIN')
 reviseHqCorrectiveActionRoute(
  @Param('id') id:string,
  @Body() body:{
   ownerId:string;
   dueAt:string;
   priority:string;
   reason:string;
   expectedUpdatedAt:string;
  },
  @CurrentUser() u:Principal
 ){
  return this.pos.reviseHqCorrectiveAction(id,body,u);
 }

 @Get('finance/hq-corrective-actions/:id/history')
 @Roles('SUPER_ADMIN')
 hqCorrectiveActionHistoryRoute(
  @Param('id') id:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.hqCorrectiveActionHistory(id,u);
 }

 @Get('finance/hq-escalation-action-summary')
 @Roles('SUPER_ADMIN')
 hqEscalationActionSummaryRoute(
  @CurrentUser() u:Principal
 ){
  return this.pos.hqEscalationActionSummary(u);
 }

 // R10_3D18_INTELLIGENCE_ROUTE
 @Get('finance/hq-notification-intelligence')
 @Roles('SUPER_ADMIN')
 hqNotificationIntelligenceRoute(
  @CurrentUser() u:Principal
 ){
  return this.pos.hqNotificationIntelligence(u);
 }
 // R10_3D17_ANALYTICS_ROUTE
 @Get('finance/hq-sla-notification-analytics')
 @Roles('SUPER_ADMIN')
 hqSlaNotificationAnalyticsRoute(
  @CurrentUser() u:Principal
 ){
  return this.pos.hqSlaNotificationAnalytics(u);
 }
 // R10_3D16_GOVERNANCE_ROUTE
 @Get('finance/hq-sla-notification-governance')
 @Roles('SUPER_ADMIN')
 hqSlaNotificationGovernanceRoute(
  @CurrentUser() u:Principal
 ){
  return this.pos.hqSlaNotificationGovernance(u);
 }
 // R10_3D15_NOTIFICATION_ROUTES
 @Post('finance/hq-closing-sla-breaches/:id/transition')
 @Roles('SUPER_ADMIN')
 manageHqSlaNotificationRoute(
  @Param('id') id:string,
  @Body() body:{status:string;note:string},
  @CurrentUser() u:Principal
 ){
  return this.pos.manageHqSlaNotification(id,body,u);
 }

 @Get('finance/hq-closing-sla-breaches/:id/history')
 @Roles('SUPER_ADMIN')
 hqSlaNotificationHistoryRoute(
  @Param('id') id:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.hqSlaNotificationHistory(id,u);
 }
 // R10_3D13_BREACH_ROUTES
 @Get('finance/hq-closing-sla-breaches')
 @Roles('SUPER_ADMIN')
 hqClosingSlaBreachesRoute(@CurrentUser() u:Principal){
  return this.pos.hqClosingSlaBreaches(u);
 }

 @Post('finance/hq-closing-sla-breaches/scan')
 @Roles('SUPER_ADMIN')
 scanHqClosingSlaBreachesRoute(@CurrentUser() u:Principal){
  return this.pos.scanHqClosingSlaBreaches(u);
 }
 // R10_3D10_ESCALATION_ROUTES
 @Get('finance/hq-closing-escalations')
 @Roles('SUPER_ADMIN')
 hqEscalationsRoute(@CurrentUser() u:Principal){
  return this.pos.hqEscalations(u);
 }

 @Post('finance/hq-closing-escalations')
 @Roles('SUPER_ADMIN')
 saveHqEscalationRoute(
  @Body() body:{
   locationId:string;
   date:string;
   ownerId:string;
   priority:string;
   status:string;
   note:string;
   expectedUpdatedAt?:string;
  },
  @CurrentUser() u:Principal
 ){
  return this.pos.saveHqEscalation(body,u);
 }
 @Get('finance/hq-closing-oversight')
 @Roles('SUPER_ADMIN')
 hqClosingOversightRoute(@CurrentUser() u:Principal){
  return this.pos.hqClosingOversight(u);
 }
 @Get('finance/closing-incidents')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 closingIncidentsRoute(
  @Query('locationId') locationId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.closingIncidents(locationId,u);
 }

 @Post('finance/closing-incidents/scan')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 captureClosingDriftRoute(
  @Body() body:{locationId:string},
  @CurrentUser() u:Principal
 ){
  return this.pos.captureClosingDrift(body.locationId,u);
 }

 @Post('finance/closing-incidents/:id/transition')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 transitionClosingIncidentRoute(
  @Param('id') id:string,
  @Body() body:{status:string;note:string},
  @CurrentUser() u:Principal
 ){
  return this.pos.transitionClosingIncident(id,body,u);
 }
 @Get('finance/closing-reviews/drift-queue')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 closingDriftQueueRoute(
  @Query('locationId') locationId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.closingDriftQueue(locationId,u);
 }
 @Get('finance/closing-reviews/integrity')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 closingReviewIntegrityRoute(
  @Query('locationId') locationId:string,
  @Query('date') date:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.closingReviewIntegrity(
   locationId,date,u
  );
 }
 @Get('finance/closing-reviews')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 closingReviewsRoute(
  @Query('locationId') locationId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.closingReviews(locationId,u);
 }

 @Post('finance/closing-reviews/acknowledge')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 acknowledgeClosingRoute(
  @Body() body:{
   locationId:string;
   date:string;
   note:string;
  },
  @CurrentUser() u:Principal
 ){
  return this.pos.acknowledgeClosing(body,u);
 }

 @Get('finance/branch-reconciliation')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 branchReconciliationRoute(
  @Query('locationId') locationId:string,
  @Query('from') from:string,
  @Query('to') to:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.branchReconciliation(
   locationId,from,to,u
  );
 }

 @Get('finance/shift-variance-review')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 shiftVarianceReview(
  @Query('locationId') locationId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.shiftVarianceReview(locationId,u);
 }

 @Get('finance/refund-settlement-review')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 refundSettlementReview(
  @Query('locationId') locationId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.refundSettlementReview(locationId,u);
 }
 @Get('devices/:id/status') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER') deviceStatus(@Param('id') id:string,@CurrentUser() u:Principal){return this.pos.deviceStatus(id,u);}
 @Post('devices') @Roles('SUPER_ADMIN','BRANCH_MANAGER') register(@Body() dto:RegisterDeviceDto,@CurrentUser() u:Principal){return this.pos.registerDevice(dto,u);}
 @Get('shifts/active')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 activeShiftRoute(@CurrentUser() u:Principal){
  return this.pos.activeShift(u);
 }

@Post('shifts/open') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER') open(@Body() dto:OpenShiftDto,@CurrentUser() u:Principal){return this.pos.openShift(dto,u);}
 @Get('cashier-day/:locationId') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 cashierDay(@Param('locationId') locationId:string,@CurrentUser() u:Principal){
  return this.pos.cashierDay(locationId,u);
 }
 @Post('shifts/:id/close-counted') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 closeCounted(@Param('id') id:string,@Body() dto:CountedCloseDto,@CurrentUser() u:Principal){
  return this.pos.closeShift(id,dto,u,dto);
 }
 @Post('shifts/:id/close') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER') close(@Param('id') id:string,@Body() dto:CloseShiftDto,@CurrentUser() u:Principal){return this.pos.closeShift(id,dto,u);}
 @Post('checkout/preflight') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER') preflight(@Body() dto:PreflightDto,@CurrentUser() u:Principal){return this.pos.preflight(dto,u);}
 @Post('checkout/quote') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER') quote(@Body() dto:QuoteCartDto,@CurrentUser() u:Principal){return this.pos.quoteCart(dto,u);}
 @Get('checkout/clearance-resolution-history/:locationId')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 clearanceResolutionHistoryRoute(
  @Param('locationId') locationId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.clearanceResolutionHistory(locationId,u);
 }
 @Get('checkout/clearance-exceptions/:locationId')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 listClearanceExceptionsRoute(
  @Param('locationId') locationId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.listClearanceExceptions(locationId,u);
 }

 @Post('checkout/clearance-attempt/resolve-no-sale')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 resolveClearanceAttemptRoute(
  @Body() dto:ResolveClearanceAttemptDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.resolveClearanceAttempt(dto,u);
 }
 @Post('checkout/clearance-attempt/register')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 registerClearanceAttemptRoute(
  @Body() dto:RegisterClearanceAttemptDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.registerClearanceAttempt(dto,u);
 }

 @Get('checkout/clearance-attempt/:deviceId/:localSaleId')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 clearanceAttemptStatusRoute(
  @Param('deviceId') deviceId:string,
  @Param('localSaleId') localSaleId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.clearanceAttemptStatus(deviceId,localSaleId,u);
 }
 @Post('checkout/clearance-sale')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 clearanceSale(
  @Body() dto:ClearanceSaleDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.clearanceSale(dto,u);
 }
 @Post('checkout/online-discounted-sale') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER') discounted(@Body() dto:OnlineDiscountSaleDto,@CurrentUser() u:Principal){return this.pos.onlineDiscountSale(dto,u);}
 @Get('checkout/clearance-status/:deviceId/:localSaleId')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 clearanceStatus(
  @Param('deviceId') deviceId:string,
  @Param('localSaleId') localSaleId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.clearanceSaleStatus(
   deviceId,
   localSaleId,
   u
  );
 }
 @Get('checkout/discounted-status/:deviceId/:localSaleId') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 discountedStatus(@Param('deviceId') deviceId:string,@Param('localSaleId') localSaleId:string,@CurrentUser() u:Principal){
  return this.pos.discountedSaleStatus(deviceId,localSaleId,u);
 }
 @Get('sales/status/:deviceId/:localSaleId') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
 offlineSaleStatusRoute(
  @Param('deviceId') deviceId:string,
  @Param('localSaleId') localSaleId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.offlineSaleStatus(deviceId,localSaleId,u);
 }
 @Post('sales/sync') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER') sync(@Body() dto:SyncSaleDto,@CurrentUser() u:Principal){return this.pos.syncSale(dto,u);}
  // R10_3D24C_CENTRAL_REFUND_DISCOVERY_ROUTE
 @Get('returns/settlements/pending')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 pendingRefundAttemptsRoute(
  @Query('locationId') locationId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.pendingRefundAttempts(
   locationId,u
  );
 }

// R10_3D24C_REFUND_RECOVERY_ROUTES

 @Post('returns/settlements/register')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 registerRefundAttemptRoute(
  @Body() dto:RegisterPosRefundDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.registerRefundAttempt(dto,u);
 }

 @Post('returns/settlements/:key/authorize-payment')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 authorizeRefundPaymentRoute(
  @Param('key') key:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.authorizeRefundPayment(key,u);
 }

 @Post('returns/settlements/:key/confirm-payment')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 confirmRefundPaymentRoute(
  @Param('key') key:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.confirmRefundPayment(key,u);
 }

 @Post('returns/settlements/:key/resume')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 resumePaidRefundRoute(
  @Param('key') key:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.resumePaidRefund(key,u);
 }

  // R10_3D24C_REFUND_INVESTIGATION_ROUTES


 // R10_3D24C_EXCHANGE_INVESTIGATION_ROUTES

 @Get('exchanges/:key/reconciliation')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 exchangeInvestigationHistory(
  @Param('key') key:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.exchangeInvestigationHistory(key,u);
 }

 @Post('exchanges/:key/reconciliation')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 submitExchangeInvestigation(
  @Param('key') key:string,
  @Body() body:any,
  @CurrentUser() u:Principal
 ){
  return this.pos.submitExchangeInvestigation(key,body,u);
 }

 @Post('exchanges/:key/reconciliation/:caseId/review')
 @Roles('SUPER_ADMIN')
 reviewExchangeInvestigation(
  @Param('key') key:string,
  @Param('caseId') caseId:string,
  @Body() body:any,
  @CurrentUser() u:Principal
 ){
  return this.pos.reviewExchangeInvestigation(
   key,caseId,body,u
  );
 }

 @Get('returns/settlements/:key/reconciliation')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 refundInvestigationHistoryRoute(
  @Param('key') key:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.refundInvestigationHistory(key,u);
 }

 @Post('returns/settlements/:key/reconciliation')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 submitRefundInvestigationRoute(
  @Param('key') key:string,
  @Body() body:any,
  @CurrentUser() u:Principal
 ){
  return this.pos.submitRefundInvestigation(key,body,u);
 }

 @Post('returns/settlements/:key/reconciliation/:caseId/review')
 @Roles('SUPER_ADMIN')
 reviewRefundInvestigationRoute(
  @Param('key') key:string,
  @Param('caseId') caseId:string,
  @Body() body:any,
  @CurrentUser() u:Principal
 ){
  return this.pos.reviewRefundInvestigation(key,caseId,body,u);
 }

@Post('returns/settlements/:key/resolve-no-payment')
 @Roles('SUPER_ADMIN')
 resolveUnpaidRefundRoute(
  @Param('key') key:string,
  @Body() dto:ResolvePosRefundDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.resolveUnpaidRefund(
   key,
   dto.reason,
   u,
   dto.evidenceReference
  );
 }

@Get('returns/settlements/status/:key')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 refundSettlementStatusRoute(
  @CurrentUser() u:Principal,
  @Param('key') key:string
 ){
  return this.pos.refundSettlementStatus(key,u);
 }

@Post('returns/settlements')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 recordRefundSettlement(
  @Body() dto:RecordPosRefundSettlementDto,
  @CurrentUser() u:Principal
 ){
  return this.pos.recordRefundSettlement(dto,u);
 }
 // R10_3D23_RECEIPT_LOOKUP_ROUTE
 // R10_3D23B_EXCHANGE_ROUTE
  // R10_3D24C_CENTRAL_EXCHANGE_DISCOVERY_ROUTE
 @Get('exchanges/pending')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 pendingExchangeAttemptsRoute(
  @CurrentUser() u:Principal,
  @Query('locationId') locationId:string
 ){
  return this.pos.pendingExchangeAttempts(locationId,u);
 }
@Get('exchanges/status/:key')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 exchangeStatusRoute(
  @CurrentUser() u:Principal,
  @Param('key') key:string
 ){
  return this.pos.exchangeStatus(key,u);
 }

  // R10_3D24C_EXCHANGE_REVERSAL_ROUTES
 @Post('exchanges/:key/reversal/request')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 requestExchangeReversalRoute(
  @CurrentUser() u:Principal,
  @Param('key') key:string,
  @Body('reason') reason:string
 ){
  return this.pos.transitionExchangeReversal(
   key,'REQUEST',reason,u
  );
 }

 @Post('exchanges/:key/reversal/authorize')
 @Roles('SUPER_ADMIN')
 authorizeExchangeReversalRoute(
  @CurrentUser() u:Principal,
  @Param('key') key:string,
  @Body('evidenceReference') evidenceReference:string
 ){
  return this.pos.transitionExchangeReversal(
   key,'AUTHORIZE',evidenceReference,u
  );
 }

 @Post('exchanges/:key/reversal/confirm')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 confirmExchangeReversalRoute(
  @CurrentUser() u:Principal,
  @Param('key') key:string,
  @Body('evidenceReference') evidenceReference:string
 ){
  return this.pos.transitionExchangeReversal(
   key,'CONFIRM',evidenceReference,u
  );
 }
@Post('exchanges/:key/resolve')
 @Roles('SUPER_ADMIN')
 resolveExchangeRoute(
  @CurrentUser() u:Principal,
  @Param('key') key:string,
  @Body() dto:ResolvePosExchangeDto
 ){
  return this.pos.resolveExchange(key,dto,u);
 }

 @Post('exchanges/:key/resume')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 resumeExchangeRoute(
  @CurrentUser() u:Principal,
  @Param('key') key:string
 ){
  return this.pos.resumeExchange(key,u);
 }

 @Post('exchanges/:key/claim-reversal')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 claimExchangeReversal(
  @Param('key') key:string,
  @Body() dto:{evidenceReference:string},
  @CurrentUser() u:Principal
 ){
  return this.pos.transitionExchangeReversal(
   key,'CLAIM',dto?.evidenceReference,u
  );
 }

 @Post('exchanges/:key/authorize-payment')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 authorizeExchangePayment(
  @Param('key') key:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.authorizeExchangePayment(key,u);
 }

@Post('exchanges/:key/confirm-payment')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 confirmExchangePaymentRoute(
  @CurrentUser() u:Principal,
  @Param('key') key:string
 ){
  return this.pos.confirmExchangePayment(key,u);
 }

@Post('exchanges/register')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 registerExchangeRoute(
  @CurrentUser() u:Principal,
  @Body() dto:CreatePosExchangeDto
 ){
  return this.pos.registerExchange(dto,u);
 }

@Post('exchanges/quote')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 quoteExchangeRoute(
  @CurrentUser() u:Principal,
  @Body() dto:CreatePosExchangeDto
 ){
  return this.pos.quoteExchange(dto,u);
 }

 @Post('exchanges')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 createExchangeRoute(
  @CurrentUser() u:Principal,
  @Body() dto:CreatePosExchangeDto
 ){
  return this.pos.createExchange(dto,u);
 }

 @Get('returns/receipt-lookup')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 lookupReturnSales(
  @Query('locationId') locationId:string,
  @Query('receipt') receipt:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.lookupReturnSales(
   locationId,receipt,u
  );
 }

 @Get('returns/sale/:saleId')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 returnHistory(
  @Param('saleId') saleId:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.saleReturnHistory(saleId,u);
 }

 @Post('returns') @Roles('SUPER_ADMIN','BRANCH_MANAGER') returnSale(@Body() dto:ReturnDto,@CurrentUser() u:Principal){return this.pos.returnSale(dto,u);}
    @Get('finance/historical-summary')
 @Roles('SUPER_ADMIN','BRANCH_MANAGER')
 historicalRetailFinance(
  @Query('locationId') locationId:string,
  @Query('from') from:string,
  @Query('to') to:string,
  @CurrentUser() u:Principal
 ){
  return this.pos.historicalRetailFinance(
   locationId,from,to,u
  );
 }
@Get('finance/retail-summary')
  @Roles('SUPER_ADMIN','BRANCH_MANAGER')
  retailFinanceSummary(
   @Query('locationId') locationId:string,
   @CurrentUser() u:Principal
  ){
   return this.pos.retailFinanceSummary(locationId,u);
  }
@Get('shifts/:id/summary') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER') summary(@Param('id') id:string,@CurrentUser() u:Principal){return this.pos.shiftSummary(id,u);}
 @Get('sales/:locationId') @Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER') list(@Param('locationId') id:string,@CurrentUser() u:Principal){return this.pos.listSales(id,u);}
}
