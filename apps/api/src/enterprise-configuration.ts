import {
 BadRequestException,
 ConflictException,
 Controller,
 Body,
 Get,
 Post,
 Query,
 Param,
 UseGuards
} from '@nestjs/common';

import { Prisma } from '@prisma/client';
import { Db } from './db';

import {
 CurrentUser,
 Principal,
 JwtAuthGuard,
 Roles,
 RolesGuard
} from './auth';

import {
 IsString,
 IsUUID,
 IsOptional,
 isUUID,
 IsInt,
 IsIn,
 IsArray,
 Min,
 Max,
 MinLength,
 MaxLength,
 ArrayMinSize,
 ArrayMaxSize,
 ValidateNested
} from 'class-validator';

import { Type } from 'class-transformer';

const ITEM_CLASSES=[
 'FOOTWEAR',
 'ACCESSORY',
 'PACKAGING',
 'CONSUMABLE',
 'FIXED_ASSET',
 'SERVICE'
] as const;

const PACK_POLICIES=[
 'FULL_ASSORTMENT',
 'FULL_CARTON',
 'MINIMUM_BULK',
 'INDIVIDUAL_UNIT',
 'CUSTOM_APPROVAL'
] as const;

const DEFAULT_POLICIES=[
 {
  code:'PROCUREMENT_MANAGER_APPROVAL_LIMIT',
  description:'Procurement manager approval limit in PKR',
  value:50000
 },
 {
  code:'EXPENSE_RECEIPT_THRESHOLD',
  description:'Mandatory receipt evidence threshold in PKR',
  value:1000
 },
 {
  code:'PETTY_CASH_TARGET',
  description:'Default location imprest target in PKR',
  value:25000
 },
 {
  code:'WHOLESALE_QUOTATION_VALIDITY_DAYS',
  description:'Default wholesale quotation validity',
  value:14
 },
 {
  code:'WHOLESALE_OVERDUE_DISPATCH_BLOCK',
  description:'Block dispatch for overdue accounts',
  value:true
 },
 {
  code:'WHOLESALE_CREDIT_CAP',
  description:'Enforce wholesale customer credit cap',
  value:true
 },
 {
  code:'WHOLESALE_ASSORTMENT_ENFORCEMENT',
  description:'Require approved footwear carton assortments',
  value:true
 },
 {
  code:'NON_TRADE_POS_EXCLUSION',
  description:'Exclude non-trade products from POS',
  value:true
 },
 {
  code:'INDEPENDENT_FINANCIAL_APPROVAL',
  description:'Require independent financial approval',
  value:true
 },
 {
  code:'AUTOMATIC_CHANNEL_BORROWING',
  description:'Allow automatic inter-channel borrowing',
  value:false
 },
 {
  code:'AUTOMATIC_EXTERNAL_PAYMENTS',
  description:'Allow automatic external payments',
  value:false
 }
];

function code(value:string){

 const result=value.trim().toUpperCase();

 if(!/^[A-Z0-9][A-Z0-9_-]{0,79}$/.test(result)){
  throw new BadRequestException(
   'Invalid configuration code'
  );
 }

 return result;
}

function name(value:string){

 const result=value.trim();

 if(result.length<2||result.length>160){
  throw new BadRequestException(
   'Invalid configuration name'
  );
 }

 return result;
}

async function audit(
 tx:Prisma.TransactionClient,
 user:Principal,
 action:string,
 entityType:string,
 entityId:string,
 after:Prisma.InputJsonObject
){

 await tx.auditLog.create({
  data:{
   actorId:user.id,
   action,
   entityType,
   entityId,
   after
  }
 });
}

class NamedDto {

 @IsString()
 @MinLength(1)
 @MaxLength(80)
 code!:string;

 @IsString()
 @MinLength(2)
 @MaxLength(160)
 name!:string;
}

class ConversionDto {

 @IsUUID()
 variantId!:string;

 @IsUUID()
 unitId!:string;

 @IsInt()
 @Min(1)
 @Max(100000)
 baseQuantity!:number;
}

class PackLineDto {

 @IsUUID()
 variantId!:string;

 @IsInt()
 @Min(1)
 @Max(10000)
 quantity!:number;
}

class PackDto extends NamedDto {

 @IsOptional()
 @IsInt()
 @Min(0)
 expectedVersion?:number;

 @IsUUID()
 productId!:string;

 @IsIn(PACK_POLICIES)
 policy!:typeof PACK_POLICIES[number];

 @IsInt()
 @Min(1)
 @Max(10000)
 minimumPacks!:number;

 @IsArray()
 @ArrayMinSize(1)
 @ArrayMaxSize(100)
 @ValidateNested({each:true})
 @Type(()=>PackLineDto)
 lines!:PackLineDto[];
}

class NumericPolicyDto {

 @IsInt()
 @Min(0)
 @Max(100000000)
 value!:number;

 @IsInt()
 @Min(1)
 expectedVersion!:number;
}

class ItemClassificationDto {

 @IsIn(ITEM_CLASSES)
 itemClass!:typeof ITEM_CLASSES[number];

 @IsIn(ITEM_CLASSES)
 expectedClass!:typeof ITEM_CLASSES[number];

 @IsString()
 @MinLength(5)
 @MaxLength(500)
 reason!:string;
}
@Controller('enterprise-configuration')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN')
export class EnterpriseConfigurationController {

 constructor(private readonly db:Db){}

 // =========================================================
 // DEFAULT ENTERPRISE CONFIGURATION
 // =========================================================

  // R12_ITEM_CLASSIFICATION_MANAGEMENT

 @Get('item-classifications')
 async itemClassifications(){

  const products=await this.db.product.findMany({
   select:{
    id:true,
    title:true,
    active:true,
    enterpriseItemClass:true,
    _count:{
     select:{variants:true}
    }
   },
   orderBy:{title:'asc'},
   take:5001
  });

  if(products.length>5000){
   throw new BadRequestException(
    'Product register exceeds supported size'
   );
  }

  return products.map(product=>({
   id:product.id,
   title:product.title,
   active:product.active,
   itemClass:product.enterpriseItemClass,
   variants:product._count.variants,
   tradeEligible:[
    'FOOTWEAR','ACCESSORY'
   ].includes(product.enterpriseItemClass)
  }));
 }

 @Post('item-classifications/:id')
 async classifyItem(
  @Param('id') id:string,
  @Body() dto:ItemClassificationDto,
  @CurrentUser() user:Principal
 ){

  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)){
   throw new BadRequestException(
    'Invalid product identifier'
   );
  }

  const reason=dto.reason.trim();

  if(reason.length<5){
   throw new BadRequestException(
    'Classification reason required'
   );
  }

  return this.db.$transaction(async tx=>{

   // Prevent concurrent inventory writes while
   // checking whether reclassification is safe.
   await tx.$executeRaw`
    LOCK TABLE
     "StockBalance",
     "StockMovement",
     "StockReservation",
     "EnterpriseChannelStock",
     "EnterpriseChannelMovement",
     "WholesaleOrderLine",
     "EnterpriseAssortment"
    IN SHARE ROW EXCLUSIVE MODE
   `;

   const product=await tx.product.findUnique({
    where:{id},
    include:{
     variants:{select:{id:true}}
    }
   });

   if(!product){
    throw new BadRequestException(
     'Product not found'
    );
   }

   if(
    product.enterpriseItemClass!==
    dto.expectedClass
   ){
    throw new ConflictException(
     'Product classification changed; reload register'
    );
   }

   if(
    product.enterpriseItemClass===
    dto.itemClass
   ){
    return {
     id:product.id,
     itemClass:product.enterpriseItemClass,
     changed:false
    };
   }

   const variantIds=product.variants.map(
    variant=>variant.id
   );

   const [
    balances,
    movements,
    reservations,
    channels,
    channelHistory,
    wholesaleLines,
    assortments
   ]=await Promise.all([

    tx.stockBalance.count({
     where:{
      variantId:{in:variantIds},
      OR:[
       {onHand:{not:0}},
       {reservedOnline:{not:0}},
       {reservedReplenish:{not:0}},
       {reservedOffline:{not:0}},
       {quarantined:{not:0}},
       {safetyBuffer:{not:0}}
      ]
     }
    }),

    tx.stockMovement.count({
     where:{variantId:{in:variantIds}}
    }),

    tx.stockReservation.count({
     where:{variantId:{in:variantIds}}
    }),

    tx.enterpriseChannelStock.count({
     where:{
      variantId:{in:variantIds},
      OR:[
       {allocated:{not:0}},
       {reserved:{not:0}}
      ]
     }
    }),

    tx.enterpriseChannelMovement.count({
     where:{variantId:{in:variantIds}}
    }),

    tx.wholesaleOrderLine.count({
     where:{variantId:{in:variantIds}}
    }),

    tx.enterpriseAssortment.count({
     where:{productId:id}
    })
   ]);

   if(
    balances||
    movements||
    reservations||
    channels||
    channelHistory||
    wholesaleLines||
    assortments
   ){
    throw new ConflictException(
     'Product has inventory or commercial history; controlled reclassification required'
    );
   }

   const changed=await tx.product.updateMany({
    where:{
     id,
     enterpriseItemClass:dto.expectedClass
    },
    data:{
     enterpriseItemClass:dto.itemClass
    }
   });

   if(changed.count!==1){
    throw new ConflictException(
     'Product classification changed concurrently'
    );
   }

   await audit(
    tx,user,
    'ENTERPRISE_ITEM_CLASSIFICATION_CHANGED',
    'Product',
    id,
    {
     previousClass:product.enterpriseItemClass,
     itemClass:dto.itemClass,
     reason,
     physicalStockChanged:false,
     financialTransactionsCreated:false
    }
   );

   return {
    id,
    itemClass:dto.itemClass,
    changed:true
   };

  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.Serializable,
   timeout:60000
  });
 }
@Post('initialize')
 async initialize(
  @CurrentUser() user:Principal
 ){

  return this.db.$transaction(async tx=>{

   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext('enterprise-configuration-initialize')
    )
   `;

   for(const unit of [
    {code:'PAIR',name:'Pair'},
    {code:'PIECE',name:'Piece'},
    {code:'CARTON',name:'Carton'},
    {code:'BOX',name:'Box'},
    {code:'PACK',name:'Pack'},
    {code:'SET',name:'Set'},
    {code:'ROLL',name:'Roll'}
   ]){

    await tx.enterpriseUnit.upsert({
     where:{code:unit.code},
     create:unit,
     update:{}
    });
   }

   for(const tier of [
    {
     code:'TIER_A',
     name:'Tier A Distributor'
    },
    {
     code:'TIER_B',
     name:'Tier B Multi-brand Retailer'
    },
    {
     code:'CORPORATE',
     name:'Corporate Client'
    },
    {
     code:'STANDARD',
     name:'Standard Wholesale Buyer'
    }
   ]){

    await tx.enterpriseBuyerTier.upsert({
     where:{code:tier.code},
     create:tier,
     update:{}
    });
   }

   for(const policy of DEFAULT_POLICIES){

    await tx.enterprisePolicy.upsert({
     where:{code:policy.code},
     create:{
      ...policy,
      updatedById:user.id
     },
     update:{}
    });
   }

   const locations=await tx.location.findMany({
    where:{
     active:true,
     type:{
      in:['BRANCH','WAREHOUSE']
     }
    }
   });

   for(const location of locations){

    const type=location.type==='BRANCH'
     ?'BRANCH':'WAREHOUSE';

    const existing=
     await tx.enterpriseCostCenter.findFirst({
      where:{
       locationId:location.id,
       type,
       active:true
      }
     });

    if(!existing){

     const centerCode='LOC-'+location.id;

     const prior=
      await tx.enterpriseCostCenter.findUnique({
       where:{code:centerCode}
      });

     if(prior){

      if(
       prior.locationId!==location.id||
       prior.type!==type
      ){
       throw new ConflictException(
        'Existing cost center identity conflict'
       );
      }

      await tx.enterpriseCostCenter.update({
       where:{id:prior.id},
       data:{
        active:true,
        name:location.name
       }
      });

     }else{

      await tx.enterpriseCostCenter.create({
       data:{
        code:centerCode,
        name:location.name,
        type,
        locationId:location.id
       }
      });
     }
    }
   }

   for(const center of [
    {
     code:'HQ',
     name:'Head Office',
     type:'HEAD_OFFICE' as const
    },
    {
     code:'WHOLESALE',
     name:'Wholesale Division',
     type:'WHOLESALE' as const
    }
   ]){

    await tx.enterpriseCostCenter.upsert({
     where:{code:center.code},
     create:center,
     update:{}
    });
   }

   await audit(
    tx,
    user,
    'ENTERPRISE_CONFIGURATION_INITIALIZED',
    'EnterpriseConfiguration',
    user.id,
    {
     locations:locations.length,
     inventoryChanged:false,
     financialTransactionsCreated:false
    }
   );

   return {
    initialized:true,
    locations:locations.length,
    inventoryChanged:false,
    financialTransactionsCreated:false
   };

  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.Serializable,
   timeout:60000
  });
 }

 // =========================================================
 // CONFIGURATION REGISTER
 // =========================================================

 @Get()
 @Roles(
  'SUPER_ADMIN',
  'WHOLESALE_MANAGER',
  'WHOLESALE_OFFICER',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER',
  'FINANCE_MANAGER',
  'FINANCE_OFFICER',
  'EXPENSE_OFFICER'
 )
 async configuration(){

  const [units,tiers,centers,policies]=
   await Promise.all([

    this.db.enterpriseUnit.findMany({
     where:{active:true},
     orderBy:{name:'asc'}
    }),

    this.db.enterpriseBuyerTier.findMany({
     where:{active:true},
     orderBy:{name:'asc'}
    }),

    this.db.enterpriseCostCenter.findMany({
     where:{active:true},
     orderBy:{name:'asc'}
    }),

    this.db.enterprisePolicy.findMany({
     where:{AND:[{code:{not:{startsWith:'R22_SUPPLY_MIN:'}}},{code:{not:{startsWith:'R24_OFFLINE_DEVICE:'}}},{code:{notIn:['R22_RUNTIME_CONFIGURATION','R22_ACCOUNTING_AUTOMATION']}}]},
     orderBy:{code:'asc'}
    })
   ]);

  return {
   units,
   tiers,
   centers,
   policies,
   itemClasses:ITEM_CLASSES,
   assortmentPolicies:PACK_POLICIES
  };
 }

 // =========================================================
 // UNITS OF MEASURE
 // =========================================================

 @Post('units')
 async createUnit(
  @Body() dto:NamedDto,
  @CurrentUser() user:Principal
 ){

  return this.db.$transaction(async tx=>{

   const unit=await tx.enterpriseUnit.create({
    data:{
     code:code(dto.code),
     name:name(dto.name)
    }
   });

   await audit(
    tx,user,
    'ENTERPRISE_UNIT_CREATED',
    'EnterpriseUnit',
    unit.id,
    {
     code:unit.code,
     name:unit.name
    }
   );

   return unit;
  });
 }

 // =========================================================
 // WHOLESALE BUYER TIERS
 // =========================================================

 @Post('buyer-tiers')
 async createTier(
  @Body() dto:NamedDto,
  @CurrentUser() user:Principal
 ){

  return this.db.$transaction(async tx=>{

   const tier=await tx.enterpriseBuyerTier.create({
    data:{
     code:code(dto.code),
     name:name(dto.name)
    }
   });

   await audit(
    tx,user,
    'ENTERPRISE_BUYER_TIER_CREATED',
    'EnterpriseBuyerTier',
    tier.id,
    {
     code:tier.code,
     name:tier.name
    }
   );

   return tier;
  });
 }

 // =========================================================
 // PACKAGING AND UNIT CONVERSIONS
 // =========================================================

 @Get('unit-conversions')
 @Roles(
  'SUPER_ADMIN',
  'WHOLESALE_MANAGER',
  'WHOLESALE_OFFICER',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER'
 )
 async conversions(){

  const rows=
   await this.db.enterpriseUnitConversion.findMany({
    where:{active:true},
    include:{
     unit:true,
     variant:{
      select:{
       id:true,
       sku:true,
       productId:true
      }
     }
    },
    take:5001
   });

  if(rows.length>5000){
   throw new BadRequestException(
    'Unit conversion register exceeds supported size'
   );
  }

  return rows;
 }

 @Post('unit-conversions')
 async conversion(
  @Body() dto:ConversionDto,
  @CurrentUser() user:Principal
 ){

  return this.db.$transaction(async tx=>{

   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext(${
      'enterprise-conversion:'+
      dto.variantId+':'+dto.unitId
     })
    )
   `;

   const [variant,unit]=await Promise.all([

    tx.productVariant.findUnique({
     where:{id:dto.variantId},
     include:{product:true}
    }),

    tx.enterpriseUnit.findUnique({
     where:{id:dto.unitId}
    })
   ]);

   if(
    !variant?.active||
    !variant.product.active||
    !unit?.active
   ){
    throw new BadRequestException(
     'Active product variant and unit required'
    );
   }

   const previous=
    await tx.enterpriseUnitConversion.findUnique({
     where:{
      variantId_unitId:{
       variantId:dto.variantId,
       unitId:dto.unitId
      }
     }
    });

   const conversion=
    await tx.enterpriseUnitConversion.upsert({
     where:{
      variantId_unitId:{
       variantId:dto.variantId,
       unitId:dto.unitId
      }
     },
     create:{
      variantId:dto.variantId,
      unitId:dto.unitId,
      baseQuantity:dto.baseQuantity
     },
     update:{
      baseQuantity:dto.baseQuantity,
      active:true
     }
    });

   await audit(
    tx,user,
    'ENTERPRISE_UNIT_CONVERSION_SAVED',
    'EnterpriseUnitConversion',
    conversion.id,
    {
     variantId:dto.variantId,
     unitId:dto.unitId,
     previousBaseQuantity:
      previous?.baseQuantity??null,
     baseQuantity:conversion.baseQuantity
    }
   );

   return conversion;

  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.Serializable
  });
 }

 // =========================================================
 // VERSIONED CARTON ASSORTMENTS
 // =========================================================

 @Get('assortments')
 @Roles(
  'SUPER_ADMIN',
  'WHOLESALE_MANAGER',
  'WHOLESALE_OFFICER',
  'PROCUREMENT_MANAGER',
  'PROCUREMENT_OFFICER'
 )
 async assortments(@Query('productId') productId?:string){

  if(productId!==undefined&&!isUUID(productId)){
   throw new BadRequestException('Invalid product identifier');
  }

  const rows=
   await this.db.enterpriseAssortment.findMany({
    where:{
     active:true,
     ...(productId?{productId}:{})
    },
    include:{
     lines:{
      include:{
       variant:{
        select:{
         id:true,
         sku:true,
         productId:true,
         size:true,
         color:true
        }
       }
      }
     }
    },
    orderBy:{code:'asc'},
    take:1001
   });

  if(rows.length>1000){
   throw new BadRequestException(
    'Assortment register exceeds supported size'
   );
  }

  return rows.map(row=>({
   ...row,
   unitsPerPack:row.lines.reduce(
    (sum,line)=>sum+line.quantity,
    0
   )
  }));
 }

 @Post('assortments')
 async createAssortment(
  @Body() dto:PackDto,
  @CurrentUser() user:Principal
 ){

  const packCode=code(dto.code);

  if(
   new Set(
    dto.lines.map(line=>line.variantId)
   ).size!==dto.lines.length
  ){
   throw new BadRequestException(
    'Duplicate assortment variants'
   );
  }

  const unitsPerPack=dto.lines.reduce(
   (sum,line)=>sum+line.quantity,
   0
  );

  if(unitsPerPack>100000){
   throw new BadRequestException(
    'Assortment quantity exceeds supported limit'
   );
  }

  return this.db.$transaction(async tx=>{

   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext(${'enterprise-pack:'+packCode})
    )
   `;

   const product=await tx.product.findUnique({
    where:{id:dto.productId}
   });

   if(!product?.active){
    throw new BadRequestException(
     'Active product required'
    );
   }

   if(
    !['FOOTWEAR','ACCESSORY'].includes(
     product.enterpriseItemClass
    )
   ){
    throw new BadRequestException(
     'Trade product required for wholesale assortment'
    );
   }

   const variants=
    await tx.productVariant.findMany({
     where:{
      id:{
       in:dto.lines.map(line=>line.variantId)
      },
      productId:dto.productId,
      active:true
     }
    });

   if(variants.length!==dto.lines.length){
    throw new BadRequestException(
     'Every assortment variant must belong to the product'
    );
   }

   const previous=
    await tx.enterpriseAssortment.findFirst({
     where:{code:packCode},
     orderBy:{version:'desc'}
    });

   if(
    dto.expectedVersion!==undefined&&
    dto.expectedVersion!==(previous?.version??0)
   ){
    throw new ConflictException(
     'Carton version changed. Refresh or use a new carton code.'
    );
   }

   if(
    previous&&
    previous.productId!==dto.productId
   ){
    throw new ConflictException(
     'Assortment code belongs to another product'
    );
   }

   await tx.enterpriseAssortment.updateMany({
    where:{
     code:packCode,
     active:true
    },
    data:{active:false}
   });

   const assortment=
    await tx.enterpriseAssortment.create({
     data:{
      code:packCode,
      name:name(dto.name),
      productId:dto.productId,
      version:(previous?.version??0)+1,
      policy:dto.policy,
      minimumPacks:dto.minimumPacks,
      lines:{
       create:dto.lines.map(line=>({
        variantId:line.variantId,
        quantity:line.quantity
       }))
      }
     },
     include:{lines:true}
    });

   await audit(
    tx,user,
    'ENTERPRISE_ASSORTMENT_VERSION_CREATED',
    'EnterpriseAssortment',
    assortment.id,
    {
     code:packCode,
     version:assortment.version,
     previousVersion:previous?.version??null,
     unitsPerPack,
     policy:dto.policy,
     minimumPacks:dto.minimumPacks,
     lines:dto.lines.map(line=>({
      variantId:line.variantId,
      quantity:line.quantity
     }))
    }
   );

   return {
    ...assortment,
    unitsPerPack
   };

  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.Serializable
  });
 }

 // =========================================================
 // CONFIGURABLE NUMERIC BUSINESS POLICIES
 // =========================================================


 // R32-B: PROCUREMENT APPROVAL POLICY

 @Get('procurement-settings')
 async procurementSettings(){
  const code='PROCUREMENT_MANAGER_APPROVAL_LIMIT';

  const policy=await this.db.enterprisePolicy.findUnique({
   where:{code}
  });

  const valid=!!policy&&
   typeof policy.value==='number'&&
   Number.isSafeInteger(policy.value)&&
   policy.value>=0&&policy.value<=10000000;

  const history=policy?await this.db.auditLog.findMany({
   where:{
    entityType:'EnterprisePolicy',
    entityId:policy.id,
    action:{in:[
     'PROCUREMENT_APPROVAL_POLICY_INITIALIZED',
     'PROCUREMENT_APPROVAL_POLICY_UPDATED',
     'ENTERPRISE_POLICY_UPDATED'
    ]}
   },
   select:{
    id:true,action:true,createdAt:true,
    actorId:true,after:true
   },
   orderBy:{createdAt:'desc'},
   take:50
  }):[];

  return {
   code,
   ready:valid,
   initialized:!!policy,
   value:valid?policy!.value:null,
   version:policy?.version??0,
   defaultValue:50000,
   minimum:0,
   maximum:10000000,
   currency:'PKR',
   history
  };
 }

 @Post('procurement-settings')
 async saveProcurementSettings(
  @Body() body:any,
  @CurrentUser() user:Principal
 ){
  if(!user.roles.includes('SUPER_ADMIN')){
   throw new BadRequestException('Super Admin authorization required');
  }

  const value=body?.value;
  const expectedVersion=body?.expectedVersion;
  const reason=typeof body?.reason==='string'?body.reason.trim():'';

  if(typeof value!=='number'||!Number.isSafeInteger(value)||
     value<0||value>10000000){
   throw new BadRequestException(
    'Approval limit must be a whole PKR amount from 0 to 10000000'
   );
  }

  if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0){
   throw new BadRequestException('Invalid policy version');
  }

  if(reason.length<5||reason.length>500){
   throw new BadRequestException(
    'Enter a change reason of 5-500 characters'
   );
  }

  return this.db.$transaction(async tx=>{
   await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
     hashtext('enterprise-configuration-initialize')
    )
   `;

   const code='PROCUREMENT_MANAGER_APPROVAL_LIMIT';
   const previous=await tx.enterprisePolicy.findUnique({
    where:{code}
   });

   if((previous?.version??0)!==expectedVersion){
    throw new ConflictException(
     'Policy changed; reload settings before saving'
    );
   }

   if(previous&&previous.value===value){
    return {changed:false,policy:previous};
   }

   let policy;

   if(!previous){
    policy=await tx.enterprisePolicy.create({
     data:{
      code,
      description:'Procurement manager approval limit in PKR',
      value,
      updatedById:user.id
     }
    });
   }else{
    const updated=await tx.enterprisePolicy.updateMany({
     where:{code,version:expectedVersion},
     data:{
      value,
      version:{increment:1},
      updatedById:user.id
     }
    });

    if(updated.count!==1){
     throw new ConflictException(
      'Policy changed; reload settings before saving'
     );
    }

    policy=await tx.enterprisePolicy.findUniqueOrThrow({
     where:{code}
    });
   }

   await tx.auditLog.create({
    data:{
     actorId:user.id,
     action:previous
      ?'PROCUREMENT_APPROVAL_POLICY_UPDATED'
      :'PROCUREMENT_APPROVAL_POLICY_INITIALIZED',
     entityType:'EnterprisePolicy',
     entityId:policy.id,
     after:{
      code,
      previousValue:previous?.value??null,
      value,
      version:policy.version,
      reason
     }
    }
   });

   return {changed:true,policy};
  },{
   isolationLevel:Prisma.TransactionIsolationLevel.Serializable,
   timeout:60000
  });
 }

 @Post('policies/:code')
 async updatePolicy(
  @Param('code') rawCode:string,
  @Body() dto:NumericPolicyDto,
  @CurrentUser() user:Principal
 ){

  const policyCode=code(rawCode);

  const limits:Record<string,number>={
   PROCUREMENT_MANAGER_APPROVAL_LIMIT:10000000,
   EXPENSE_RECEIPT_THRESHOLD:100000,
   PETTY_CASH_TARGET:1000000,
   WHOLESALE_QUOTATION_VALIDITY_DAYS:90
  };

  const maximum=limits[policyCode];

  if(
   maximum===undefined||
   dto.value>maximum||
   (
    policyCode==='WHOLESALE_QUOTATION_VALIDITY_DAYS'&&
    dto.value<1
   )
  ){
   throw new BadRequestException(
    'Unsupported policy or value'
   );
  }

  return this.db.$transaction(async tx=>{

   const previous=
    await tx.enterprisePolicy.findUnique({
     where:{code:policyCode}
    });

   if(!previous){
    throw new ConflictException(
     'Policy is not initialized'
    );
   }

   const result=
    await tx.enterprisePolicy.updateMany({
     where:{
      code:policyCode,
      version:dto.expectedVersion
     },
     data:{
      value:dto.value,
      version:{increment:1},
      updatedById:user.id
     }
    });

   if(result.count!==1){
    throw new ConflictException(
     'Policy changed; reload configuration'
    );
   }

   const updated=
    await tx.enterprisePolicy.findUniqueOrThrow({
     where:{code:policyCode}
    });

   await audit(
    tx,user,
    'ENTERPRISE_POLICY_UPDATED',
    'EnterprisePolicy',
    updated.id,
    {
     code:policyCode,
     previousValue:previous.value,
     previousVersion:previous.version,
     value:dto.value,
     version:updated.version
    }
   );

   return updated;
  });
 }
}
