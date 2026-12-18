import {runtimeSetting} from './runtime-configuration';
import {
  calculateManualDiscount
} from './pos-discount-policy';

import {
  createManualDiscountApproval
} from './pos-discount-authorization';

import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
  HttpException,
  Body,
  Controller,
  Post,
  UseGuards
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsIn,
  IsNumber,
  IsString,
  IsOptional,
  MinLength,
  MaxLength,
  IsUUID,
  Min,
  ValidateNested
} from 'class-validator';
import { Prisma } from '@prisma/client';
import { Db } from './db';
import {
  CurrentUser,
  JwtAuthGuard,
  Principal,
  Roles,
  RolesGuard,
  assertLocation
} from './auth';

class ClearanceLineDto {
  @IsUUID()
  variantId!:string;

  @IsInt()
  @Min(1)
  quantity!:number;
}

// R11_D2B_COMBINED_QUOTE

class QuoteManualDiscountDto {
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

class ClearanceQuoteDto {
  @IsOptional()
  @ValidateNested()
  @Type(()=>QuoteManualDiscountDto)
  manualDiscount?:QuoteManualDiscountDto;

  @IsUUID()
  locationId!:string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({each:true})
  @Type(()=>ClearanceLineDto)
  lines!:ClearanceLineDto[];
}

class DiscountApprovalDto extends ClearanceQuoteDto {
  @IsUUID()
  deviceId!:string;

  @IsUUID()
  shiftId!:string;

  @IsUUID()
  localSaleId!:string;

  @IsOptional()
  @IsUUID()
  customerId?:string;

  @IsString()
  @MinLength(3)
  @MaxLength(254)
  managerEmail!:string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  managerPassword!:string;
}

const cents=(v:Prisma.Decimal)=>
  v.mul(100).toDecimalPlaces(0,Prisma.Decimal.ROUND_HALF_UP)
   .toNumber();

const formatted=(v:number)=>(v/100).toFixed(2);

@Controller('pos/checkout/clearance-quote')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','BRANCH_MANAGER','CASHIER')
export class PosClearanceController {
  constructor(private readonly db:Db){}

  @Post()
  async quote(
    @Body() dto:ClearanceQuoteDto,
    @CurrentUser() user:Principal
  ){
    assertLocation(user,dto.locationId);

    if(dto.lines.length>1000){
      throw new BadRequestException('Too many sale lines');
    }

    const ids=dto.lines.map(l=>l.variantId);

    if(new Set(ids).size!==ids.length){
      throw new BadRequestException('Duplicate variants');
    }

    const location=await this.db.location.findUnique({
      where:{id:dto.locationId},
      select:{id:true,type:true,active:true}
    });

    if(!location||!location.active||location.type!=='BRANCH'){
      throw new BadRequestException('Active retail branch required');
    }

    const now=new Date();

    const [variants,balances,campaigns]=await Promise.all([
      this.db.productVariant.findMany({
        where:{id:{in:ids}},
        select:{
          id:true,
          sku:true,
          price:true,
          active:true,
          product:{select:{active:true,enterpriseItemClass:true}}
        }
      }),
      this.db.stockBalance.findMany({
        where:{
          locationId:dto.locationId,
          variantId:{in:ids}
        }
      }),
      this.db.clearanceCampaign.findMany({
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
      })
    ]);

    const variantMap=new Map(variants.map(v=>[v.id,v]));
    const balanceMap=new Map(balances.map(b=>[b.variantId,b]));

    let subtotalCents=0;
    let discountCents=0;
    let stockReady=true;

    const manualDiscountInputs:{
      variantId:string;
      quantity:number;
      grossCents:number;
      clearanceCents:number;
    }[]=[];

    const lines=dto.lines.map(line=>{
      const variant=variantMap.get(line.variantId);

      if(!variant||!variant.active||!variant.product.active||!['FOOTWEAR','ACCESSORY'].includes(variant.product.enterpriseItemClass)){
        throw new BadRequestException(
          'Unknown or inactive footwear variant: '+line.variantId
        );
      }

      const priceCents=cents(variant.price);

      if(!Number.isSafeInteger(priceCents)||priceCents<0){
        throw new BadRequestException('Invalid catalog price');
      }

      const gross=priceCents*line.quantity;

      if(!Number.isSafeInteger(gross)){
        throw new BadRequestException('Sale amount exceeds safe range');
      }

      const balance=balanceMap.get(line.variantId);

      const available=balance
        ?Math.max(
          0,
          balance.onHand-
          balance.reservedOnline-
          balance.reservedReplenish-balance.reservedOffline-
          balance.quarantined-
          balance.safetyBuffer
        )
        :0;

      if(available<line.quantity)stockReady=false;

      const eligible=campaigns.filter(c=>
        c.variants.some(v=>v.variantId===line.variantId)
      );

      const options=eligible
        .filter(c=>
          ['PERCENT','FIXED'].includes(c.type)&&
          c.value.gt(0)&&
          (c.type!=='PERCENT'||c.value.lte(100))
        )
        .map(c=>{
          const discount=c.type==='PERCENT'
            ?new Prisma.Decimal(gross)
              .mul(c.value)
              .div(100)
              .toDecimalPlaces(0,Prisma.Decimal.ROUND_HALF_UP)
              .toNumber()
            :cents(c.value)*line.quantity;

          return {
            campaign:c,
            discount:Math.min(gross,discount)
          };
        })
        .sort((a,b)=>
          b.discount-a.discount||
          a.campaign.code.localeCompare(b.campaign.code)
        );

      // One campaign per line. No stacking.
      const best=options[0];
      const lineDiscount=best?.discount??0;

      subtotalCents+=gross;
      discountCents+=lineDiscount;

      manualDiscountInputs.push({
        variantId:line.variantId,
        quantity:line.quantity,
        grossCents:gross,
        clearanceCents:lineDiscount
      });

      if(!Number.isSafeInteger(subtotalCents)||
         !Number.isSafeInteger(discountCents)){
        throw new BadRequestException('Cart amount exceeds safe range');
      }

      return {
        variantId:line.variantId,
        sku:variant.sku,
        quantity:line.quantity,
        available,
        stockReady:available>=line.quantity,
        catalogUnitPrice:formatted(priceCents),
        gross:formatted(gross),
        discount:formatted(lineDiscount),
        net:formatted(gross-lineDiscount),
        campaign:best?{
          id:best.campaign.id,
          code:best.campaign.code,
          title:best.campaign.title,
          type:best.campaign.type,
          value:best.campaign.value.toString()
        }:null
      };
    });

    const combined=calculateManualDiscount(
      manualDiscountInputs,
      dto.manualDiscount
    );

    if(dto.manualDiscount&&combined.netCents<=0){
      throw new BadRequestException(
        'Manual discount must leave a positive payable amount'
      );
    }

    return {
      // Existing clearance response fields remain unchanged.
      // Combined fields are authoritative for manual checkout.
      combinedDiscount:{
        subtotal:formatted(combined.grossCents),
        clearanceDiscount:formatted(combined.clearanceCents),
        afterClearance:formatted(combined.afterClearanceCents),
        manualDiscount:formatted(combined.manualCents),
        totalDiscount:formatted(combined.totalDiscountCents),
        total:formatted(combined.netCents),
        managerRequired:combined.managerRequired,
        reason:combined.reason,
        lines:combined.lines.map(line=>({
          variantId:line.variantId,
          quantity:line.quantity,
          gross:formatted(line.grossCents),
          clearanceDiscount:formatted(line.clearanceCents),
          manualDiscount:formatted(line.manualCents),
          net:formatted(line.netCents)
        }))
      },

      locationId:dto.locationId,
      quotedAt:now.toISOString(),
      expiresAt:new Date(now.getTime()+60000).toISOString(),
      stockReady,
      subtotal:formatted(subtotalCents),
      discount:formatted(discountCents),
      total:formatted(subtotalCents-discountCents),
      lines,
      policy:{
        priceSource:'SERVER_CATALOG',
        campaignScope:'ACTIVE_BRANCH_AND_VARIANT',
        stacking:'BEST_SINGLE_CAMPAIGN_PER_LINE',
        fixedDiscount:'PER_UNIT',
        offlineAllowed:false
      },
      advisoryOnly:true,
      checkoutEnabled:false,
      warning:
        'Preview only. Final sale must recalculate discounts and stock inside its database transaction.'
    };
  }

  // Process-local protection against repeated credential attempts.
  // Distributed throttling is required for multi-replica deployment.

  private readonly approvalAttempts=
    new Map<string,{count:number;until:number}>();

  private recordApprovalAttempt(key:string):void {

    const now=Date.now();

    for(const [id,entry] of this.approvalAttempts){
      if(entry.until<=now){
        this.approvalAttempts.delete(id);
      }
    }

    const existing=this.approvalAttempts.get(key);

    if(existing&&existing.count>=5){
      throw new HttpException(
        'Too many manager authorization attempts. Retry later.',
        429
      );
    }

    if(existing){
      existing.count++;
    }else{
      this.approvalAttempts.set(key,{
        count:1,
        until:now+5*60*1000
      });
    }
  }

  @Post('approve')
  async approve(
    @Body() dto:DiscountApprovalDto,
    @CurrentUser() user:Principal
  ){

    assertLocation(user,dto.locationId);

    // Prevent approval issuance before financial integration.
    // This flag must remain disabled until final publication.

    if(runtimeSetting('POS_CLEARANCE_CHECKOUT_ENABLED')!=='true'||runtimeSetting('POS_MANUAL_DISCOUNT_CHECKOUT_ENABLED')!=='true'||runtimeSetting('POS_MANUAL_DISCOUNT_APPROVAL_ENABLED')!=='true'){
      throw new ForbiddenException(
        'Manual discount authorization is not enabled'
      );
    }

    if(!dto.manualDiscount){
      throw new BadRequestException(
        'Manual discount request required'
      );
    }

    const shift=await this.db.posShift.findUnique({
      where:{id:dto.shiftId}
    });

    if(
      !shift||
      shift.status!=='OPEN'||
      shift.cashierId!==user.id||
      shift.locationId!==dto.locationId||
      shift.deviceId!==dto.deviceId
    ){
      throw new ForbiddenException(
        'Active cashier shift required'
      );
    }

    const device=await this.db.posDevice.findUnique({
      where:{id:dto.deviceId}
    });

    if(
      !device||
      !device.active||
      device.locationId!==dto.locationId
    ){
      throw new ForbiddenException(
        'Active branch device required'
      );
    }

    if(dto.customerId){

      const customer=await this.db.retailCustomer.findUnique({
        where:{id:dto.customerId}
      });

      if(!customer){
        throw new BadRequestException(
          'Customer not found'
        );
      }
    }

    const quote=await this.quote(dto,user);

    if(!quote.stockReady){
      throw new ConflictException(
        'Insufficient sellable stock'
      );
    }

    const combined=quote.combinedDiscount;

    const calculation=calculateManualDiscount(
      combined.lines.map(line=>({
        variantId:line.variantId,
        quantity:line.quantity,
        grossCents:cents(
          new Prisma.Decimal(line.gross)
        ),
        clearanceCents:cents(
          new Prisma.Decimal(line.clearanceDiscount)
        )
      })),
      dto.manualDiscount
    );

    if(!calculation.managerRequired){
      throw new BadRequestException(
        'Discount is within cashier authorization limit'
      );
    }

    this.recordApprovalAttempt(
      'cashier:'+user.id
    );

    this.recordApprovalAttempt(
      'manager:'+dto.managerEmail.trim().toLowerCase()
    );

    const request=dto.manualDiscount;

    const approval=await this.db.$transaction(
      async tx=>{

        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(
            hashtext(${`pos-shift-id:${dto.shiftId}`})
          )
        `;

        return createManualDiscountApproval(
          tx,
          {
            locationId:dto.locationId,
            deviceId:dto.deviceId,
            shiftId:dto.shiftId,
            localSaleId:dto.localSaleId,
            cashierId:user.id,
            customerId:dto.customerId
          },
          request,
          calculation,
          {
            email:dto.managerEmail,
            password:dto.managerPassword
          },
          user
        );
      },
      {
        isolationLevel:
          Prisma.TransactionIsolationLevel.Serializable,
        timeout:15000
      }
    );

    return {
      ...approval,
      quote:combined
    };
  }
}
