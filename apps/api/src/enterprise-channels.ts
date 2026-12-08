import {
 BadRequestException,
 ConflictException,
 Controller,
 Body,
 Get,
 Post,
 Query,
 UseGuards
} from '@nestjs/common';

import { Prisma } from '@prisma/client';

import {
 IsUUID,
 IsInt,
 IsIn,
 IsString,
 Min,
 Max,
 MinLength,
 MaxLength
} from 'class-validator';

import { Db } from './db';

import {
 CurrentUser,
 Principal,
 JwtAuthGuard,
 Roles,
 RolesGuard,
 assertLocation
} from './auth';

class ChannelAllocationDto {

 @IsUUID()
 requestId!:string;

 @IsUUID()
 warehouseId!:string;

 @IsUUID()
 variantId!:string;

 @IsIn(['RETAIL','WHOLESALE'])
 from!:'RETAIL'|'WHOLESALE';

 @IsIn(['RETAIL','WHOLESALE'])
 to!:'RETAIL'|'WHOLESALE';

 @IsInt()
 @Min(1)
 @Max(1000000)
 quantity!:number;

 @IsString()
 @MinLength(5)
 @MaxLength(500)
 reason!:string;
}

function retailCapacity(balance:{
 onHand:number;
 reservedOnline:number;
 reservedReplenish:number;
 reservedOffline:number;
 quarantined:number;
 safetyBuffer:number;
}){

 return balance.onHand
  -balance.reservedOnline
  -balance.reservedReplenish
  -balance.reservedOffline
  -balance.quarantined
  -balance.safetyBuffer;
}

@Controller('enterprise-channels')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN')
export class EnterpriseChannelsController {

 constructor(private readonly db:Db){}

 @Get('balances')
 @Roles(
  'SUPER_ADMIN',
  'WAREHOUSE_MANAGER',
  'WHOLESALE_MANAGER',
  'WHOLESALE_OFFICER',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER'
 )
 async balances(
  @Query('warehouseId') warehouseId:string,
  @CurrentUser() user:Principal
 ){

  if(
   !warehouseId||
   !/^[0-9a-f-]{36}$/i.test(warehouseId)
  ){
   throw new BadRequestException(
    'Warehouse identifier required'
   );
  }

  assertLocation(user,warehouseId);

  const warehouse=await this.db.location.findUnique({
   where:{id:warehouseId}
  });

  if(!warehouse?.active||warehouse.type!=='WAREHOUSE'){
   throw new BadRequestException(
    'Active warehouse required'
   );
  }

  return this.db.$transaction(async tx=>{

   const balances=await tx.stockBalance.findMany({
    where:{locationId:warehouseId},
    include:{
     variant:{
      include:{product:true}
     }
    },
    take:10001
   });

   if(balances.length>10000){
    throw new BadRequestException(
     'Warehouse register exceeds supported size'
    );
   }

   const channels=
    await tx.enterpriseChannelStock.findMany({
     where:{locationId:warehouseId}
    });

   const index=new Map(
    channels.map(row=>[
     row.variantId+':'+row.channel,
     row
    ])
   );

   return balances.map(balance=>{

    const wholesale=index.get(
     balance.variantId+':WHOLESALE'
    );

    const nonTrade=index.get(
     balance.variantId+':NON_TRADE'
    );

    const wholesaleOwned=wholesale?.allocated??0;
    const wholesaleReserved=wholesale?.reserved??0;
    const nonTradeOwned=nonTrade?.allocated??0;

    const trade=[
     'FOOTWEAR','ACCESSORY'
    ].includes(
     balance.variant.product.enterpriseItemClass
    );

    const remaining=
     retailCapacity(balance)
     -wholesaleOwned
     -nonTradeOwned;

    return {
     variantId:balance.variantId,
     sku:balance.variant.sku,
     itemClass:
      balance.variant.product.enterpriseItemClass,
     physicalOnHand:balance.onHand,
     retailAvailable:trade
      ?Math.max(0,remaining):0,
     wholesaleOwned,
     wholesaleReserved,
     wholesaleAvailable:trade
      ?wholesaleOwned-wholesaleReserved:0,
     nonTradeOwned,
     integrityException:remaining<0
    };
   });

  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.RepeatableRead
  });
 }

 @Post('reassign')
 async reassign(
  @Body() dto:ChannelAllocationDto,
  @CurrentUser() user:Principal
 ){

  assertLocation(user,dto.warehouseId);

  if(dto.from===dto.to){
   throw new BadRequestException(
    'Source and destination must differ'
   );
  }

  if(dto.reason.trim().length<5){
   throw new BadRequestException(
    'Allocation reason required'
   );
  }

  return this.db.$transaction(async tx=>{

   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext(${'enterprise-channel-request:'+dto.requestId})
    )
   `;

   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext(${dto.warehouseId+':'+dto.variantId})
    )
   `;

   const key='enterprise-channel:'+dto.requestId;

   const delta=dto.to==='WHOLESALE'
    ?dto.quantity:-dto.quantity;

   const prior=
    await tx.enterpriseChannelMovement.findUnique({
     where:{idempotencyKey:key}
    });

   if(prior){

    if(
     prior.locationId!==dto.warehouseId||
     prior.variantId!==dto.variantId||
     prior.allocatedDelta!==delta||
     prior.actorId!==user.id||
     prior.reason!==dto.reason.trim()
    ){
     throw new ConflictException(
      'Allocation request identifier already used'
     );
    }

    return {
     movement:prior,
     replayed:true
    };
   }

   const warehouse=await tx.location.findUnique({
    where:{id:dto.warehouseId}
   });

   if(!warehouse?.active||warehouse.type!=='WAREHOUSE'){
    throw new BadRequestException(
     'Active warehouse required'
    );
   }

   const variant=
    await tx.productVariant.findUnique({
     where:{id:dto.variantId},
     include:{product:true}
    });

   if(
    !variant?.active||
    !variant.product.active||
    !['FOOTWEAR','ACCESSORY'].includes(
     variant.product.enterpriseItemClass
    )
   ){
    throw new BadRequestException(
     'Active trade variant required'
    );
   }

   const locked=await tx.$queryRaw<Array<{id:string}>>`
    SELECT "id"
    FROM "StockBalance"
    WHERE "locationId"=${dto.warehouseId}::uuid
    AND "variantId"=${dto.variantId}::uuid
    FOR UPDATE
   `;

   if(locked.length!==1){
    throw new ConflictException(
     'Physical inventory balance required'
    );
   }

   const balance=
    await tx.stockBalance.findUniqueOrThrow({
     where:{id:locked[0].id}
    });

   const ownership=
    await tx.enterpriseChannelStock.findMany({
     where:{
      locationId:dto.warehouseId,
      variantId:dto.variantId
     }
    });

   const wholesale=ownership.find(
    row=>row.channel==='WHOLESALE'
   );

   const nonTrade=ownership.find(
    row=>row.channel==='NON_TRADE'
   );

   const allocated=wholesale?.allocated??0;
   const reserved=wholesale?.reserved??0;

   const retailAvailable=
    retailCapacity(balance)
    -allocated
    -(nonTrade?.allocated??0);

   if(retailAvailable<0){
    throw new ConflictException(
     'Existing channel balance requires reconciliation'
    );
   }

   if(delta>0&&retailAvailable<delta){
    throw new ConflictException(
     'Insufficient uncommitted retail inventory'
    );
   }

   if(delta<0&&allocated-reserved<dto.quantity){
    throw new ConflictException(
     'Cannot reassign committed wholesale inventory'
    );
   }

   const updated=
    await tx.enterpriseChannelStock.upsert({
     where:{
      locationId_variantId_channel:{
       locationId:dto.warehouseId,
       variantId:dto.variantId,
       channel:'WHOLESALE'
      }
     },
     create:{
      locationId:dto.warehouseId,
      variantId:dto.variantId,
      channel:'WHOLESALE',
      allocated:delta,
      reserved:0
     },
     update:{
      allocated:{increment:delta},
      version:{increment:1}
     }
    });

   const movement=
    await tx.enterpriseChannelMovement.create({
     data:{
      locationId:dto.warehouseId,
      variantId:dto.variantId,
      channel:'WHOLESALE',
      type:'CHANNEL_TRANSFER',
      allocatedDelta:delta,
      reservedDelta:0,
      referenceType:'CHANNEL_REASSIGNMENT',
      referenceId:dto.requestId,
      idempotencyKey:key,
      reason:dto.reason.trim(),
      actorId:user.id
     }
    });

   await tx.auditLog.create({
    data:{
     actorId:user.id,
     action:'ENTERPRISE_CHANNEL_REASSIGNED',
     entityType:'EnterpriseChannelStock',
     entityId:updated.id,
     after:{
      from:dto.from,
      to:dto.to,
      quantity:dto.quantity,
      previousAllocated:allocated,
      allocated:updated.allocated,
      reserved:updated.reserved,
      reason:dto.reason.trim(),
      physicalStockChanged:false
     }
    }
   });

   return {
    movement,
    balance:updated,
    physicalStockChanged:false,
    replayed:false
   };

  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.Serializable,
   timeout:60000
  });
 }
}