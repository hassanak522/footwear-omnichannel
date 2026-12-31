import { registerCursor } from './register-cursor';
import {runtimeSetting} from './runtime-configuration';
import {
 BadRequestException,
 Body,
 ConflictException,
 Controller,
 ForbiddenException,
 Get,
 Param,
 Post,
 Query,
 UseGuards
} from '@nestjs/common';

import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Type } from 'class-transformer';

import {
 ArrayMaxSize,
 ArrayMinSize,
 IsArray,
 IsEmail,
 IsIn,
 IsInt,
 IsOptional,
 IsObject,
 IsString,
 IsUUID,
 Max,
 MaxLength,
 Min,
 MinLength,
 ValidateNested
} from 'class-validator';

import { Db } from './db';
import { RETAIL_CENTRAL_PROFILE } from './retail-staff-profile';

import {
 parseWholesalePacking,
 prepareWholesalePacking,
 sameWholesalePacking,
 saveWholesalePacking,
 readWholesalePacking
} from './wholesale-packing';


import {
 CurrentUser,
 JwtAuthGuard,
 Principal,
 Roles,
 RolesGuard,
 assertLocation
} from './auth';

const SALES_ROLES=[
 'SUPER_ADMIN',
 'WHOLESALE_MANAGER',
 'WHOLESALE_OFFICER'
];

const MANAGER_ROLES=[
 'SUPER_ADMIN',
 'WHOLESALE_MANAGER'
];

const CUSTOMER_TYPES=[
 'WHOLESALER',
 'RETAILER',
 'DISTRIBUTOR',
 'DEALER',
 'CORPORATE',
 'OTHER'
] as const;

type CustomerType=typeof CUSTOMER_TYPES[number];

function text(value:string|undefined){
 return value?.trim()||undefined;
}

function uuid(value:string){
 if(
  typeof value!=='string'||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
 ){
  throw new BadRequestException('Invalid identifier');
 }
 return value;
}

function money(value:string,allowZero=false){
 if(
  typeof value!=='string'||
  !/^\d{1,10}(\.\d{1,2})?$/.test(value)
 ){
  throw new BadRequestException('Invalid monetary amount');
 }

 const result=new Prisma.Decimal(value);

 if(result.lt(0)||(!allowZero&&result.eq(0))){
  throw new BadRequestException('Invalid monetary amount');
 }

 return result;
}

function available(balance:{
 onHand:number;
 reservedOnline:number;
 reservedReplenish:number;
 reservedOffline:number;
 quarantined:number;
 safetyBuffer:number;
}){
 return Math.max(
  0,
  balance.onHand-
  balance.reservedOnline-
  balance.reservedReplenish-
  balance.reservedOffline-
  balance.quarantined-
  balance.safetyBuffer
 );
}

class CustomerDto {
 @IsString() @MinLength(2) @MaxLength(160)
 businessName!:string;

 @IsIn(CUSTOMER_TYPES)
 type!:CustomerType;

 @IsOptional() @IsString() @MaxLength(120)
 contactName?:string;

 @IsOptional() @IsString() @MaxLength(40)
 phone?:string;

 @IsOptional() @IsEmail() @MaxLength(160)
 email?:string;

 @IsOptional() @IsString() @MaxLength(500)
 billingAddress?:string;

 @IsOptional() @IsString() @MaxLength(500)
 shippingAddress?:string;

 @IsOptional() @IsString() @MaxLength(100)
 city?:string;

 @IsOptional() @IsString() @MaxLength(80)
 taxNumber?:string;
}

class CreditDto {
 @IsString()
 creditLimit!:string;

 @IsInt() @Min(0) @Max(365)
 creditDays!:number;

 @IsString() @MinLength(5) @MaxLength(500)
 reason!:string;
}

class BulkPriceDto {
 @IsUUID() warehouseId!:string;
 @IsUUID() productId!:string;
 @IsOptional() @IsUUID() customerId?:string;
 @IsInt() @Min(1) @Max(100000) minimumQty!:number;
 @IsString() unitPrice!:string;
 @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsUUID('all',{each:true})
 variantIds!:string[];
 @IsIn(['preview','apply']) mode!:'preview'|'apply';
 @IsOptional() @IsString() @MaxLength(60000) expected?:string;
}

class PriceDto {
 @IsUUID()
 variantId!:string;

 @IsOptional() @IsUUID()
 customerId?:string;

 @IsInt() @Min(1) @Max(100000)
 minimumQty!:number;

 @IsString()
 unitPrice!:string;
}

class OrderLineDto {
 @IsUUID()
 variantId!:string;

 @IsInt() @Min(1) @Max(100000)
 quantity!:number;
}

class OrderDto {
 @IsUUID()
 requestId!:string;

 @IsUUID()
 customerId!:string;

 @IsUUID()
 warehouseId!:string;

 @IsIn(['DRAFT','QUOTATION'])
 status!:'DRAFT'|'QUOTATION';

 @IsOptional() @IsString() @MaxLength(1000)
 notes?:string;

 @IsOptional() @IsInt() @Min(1) @Max(90)
 validityDays?:number;

 @IsArray()
 @ArrayMinSize(1)
 @ArrayMaxSize(500)
 @ValidateNested({each:true})
 @Type(()=>OrderLineDto)
 lines!:OrderLineDto[];

 @IsOptional()
 @IsObject()
 packing?:Record<string,unknown>;
}

@Controller('wholesale')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles(...SALES_ROLES)
export class WholesaleController {

 constructor(private readonly db:Db){}

 private scope(user:Principal){
  return user.roles.includes('SUPER_ADMIN')
   ?undefined
   :{in:user.locations};
 }

 private async warehouse(
  tx:Prisma.TransactionClient,
  user:Principal,
  id:string
 ){
  uuid(id);
  assertLocation(user,id);

  const location=await tx.location.findUnique({
   where:{id}
  });

  if(
   !location||
   !location.active||
   location.type!=='WAREHOUSE'
  ){
   throw new BadRequestException(
    'Active authorized warehouse required'
   );
  }

  return location;
 }

 @Get('session')
 session(@CurrentUser() user:Principal){
  return {
   authenticated:true,
   userId:user.id,
   roles:user.roles,
   canManage:user.roles.some(
    role=>MANAGER_ROLES.includes(role)
   ),
   canManageCommercialTerms:!user.roles.includes(RETAIL_CENTRAL_PROFILE)&&user.roles.some(role=>MANAGER_ROLES.includes(role)),
   currency:'PKR',
   fulfillmentEnabled:runtimeSetting('R12_WHOLESALE_CHANNEL_EXECUTION_ENABLED')==='true'
  };
 }

 @Get('warehouses')
 warehouses(@CurrentUser() user:Principal){
  return this.db.location.findMany({
   where:{
    active:true,
    type:'WAREHOUSE',
    id:this.scope(user)
   },
   select:{id:true,code:true,name:true},
   orderBy:{name:'asc'}
  });
 }

 @Get('customers')
 async customers(@Query('q') q?:string){
  const search=text(q)?.slice(0,100);

  return this.db.wholesaleCustomer.findMany({
   where:search?{
    OR:[
     {
      businessName:{
       contains:search,
       mode:'insensitive'
      }
     },
     {
      code:{
       contains:search,
       mode:'insensitive'
      }
     },
     {phone:{contains:search}},
     {
      city:{
       contains:search,
       mode:'insensitive'
      }
     }
    ]
   }:{},
   orderBy:{businessName:'asc'},
   take:200
  });
 }

 @Post('customers')
 async createCustomer(
  @Body() dto:CustomerDto,
  @CurrentUser() user:Principal
 ){
  const businessName=dto.businessName.trim();

  if(businessName.length<2){
   throw new BadRequestException(
    'Business name required'
   );
  }

  return this.db.$transaction(async tx=>{

   const customer=await tx.wholesaleCustomer.create({
    data:{
     code:'B2B-'+randomUUID().toUpperCase(),
     businessName,
     type:dto.type,
     contactName:text(dto.contactName),
     phone:text(dto.phone),
     email:text(dto.email)?.toLowerCase(),
     billingAddress:text(dto.billingAddress),
     shippingAddress:text(dto.shippingAddress),
     city:text(dto.city),
     taxNumber:text(dto.taxNumber),
     createdById:user.id
    }
   });

   await tx.auditLog.create({
    data:{
     actorId:user.id,
     action:'WHOLESALE_CUSTOMER_CREATED',
     entityType:'WholesaleCustomer',
     entityId:customer.id,
     after:{
      code:customer.code,
      businessName,
      type:dto.type
     }
    }
   });

   return customer;
  });
 }

 @Post('customers/:id/credit')
 @Roles(...MANAGER_ROLES)
 async setCredit(
  @Param('id') id:string,
  @Body() dto:CreditDto,
  @CurrentUser() user:Principal
 ){
  uuid(id);

  if(user.roles.includes(RETAIL_CENTRAL_PROFILE)){
   throw new ForbiddenException('Owner authorization required to change customer credit terms');
  }
  const limit=money(dto.creditLimit,true);
  const reason=dto.reason.trim();

  if(reason.length<5){
   throw new BadRequestException(
    'Credit authorization reason required'
   );
  }

  return this.db.$transaction(async tx=>{

   const existing=
    await tx.wholesaleCustomer.findUnique({
     where:{id}
    });

   if(!existing?.active){
    throw new BadRequestException(
     'Active business customer required'
    );
   }

   const customer=
    await tx.wholesaleCustomer.update({
     where:{id},
     data:{
      creditLimit:limit,
      creditDays:dto.creditDays
     }
    });

   await tx.auditLog.create({
    data:{
     actorId:user.id,
     action:'WHOLESALE_CREDIT_TERMS_CHANGED',
     entityType:'WholesaleCustomer',
     entityId:id,
     before:{
      creditLimit:existing.creditLimit.toFixed(2),
      creditDays:existing.creditDays
     },
     after:{
      creditLimit:limit.toFixed(2),
      creditDays:dto.creditDays,
      reason
     }
    }
   });

   return customer;
  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.Serializable
  });
 }

 @Get('catalog')
 async catalog(
  @CurrentUser() user:Principal,
  @Query('warehouseId') warehouseId:string,
  @Query('q') q?:string,
  @Query('productId') productId?:string
 ){
  await this.warehouse(this.db,user,warehouseId);

  const search=text(q)?.slice(0,100);

  const variants=await this.db.productVariant.findMany({
   where:{
    active:true,
    product:{active:true,enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY']}},
    ...(productId?{productId:uuid(productId)}:{}),
    ...(search&&!productId?{
     OR:[
      {product:{article:{is:{articleNumber:{contains:search,mode:'insensitive'}}}}},
      {
       sku:{
        contains:search,
        mode:'insensitive'
       }
      },
      {
       barcode:{
        contains:search,
        mode:'insensitive'
       }
      },
      {
       product:{
        title:{
         contains:search,
         mode:'insensitive'
        }
       }
      }
     ]
    }:{})
   },
   select:{
    id:true,
    sku:true,
    barcode:true,
    size:true,
    color:true,
    price:true,
    product:{
     select:{id:true,title:true,article:{select:{articleNumber:true}}}
    },
    enterpriseChannelStocks:{
     where:{
      locationId:warehouseId,
      channel:{
       in:['WHOLESALE','NON_TRADE']
      }
     },
     select:{
      channel:true,
      allocated:true,
      reserved:true
     }
    },
    balances:{
     where:{locationId:warehouseId},
     select:{
      onHand:true,
      reservedOnline:true,
      reservedReplenish:true,
      reservedOffline:true,
      quarantined:true,
      safetyBuffer:true
     }
    }
   },
   orderBy:{sku:'asc'},
   take:501
  });

  if(variants.length>500){
   throw new BadRequestException(
    'Narrow the product or SKU search'
   );
  }

  const prices=await this.db.wholesalePrice.findMany({
   where:{
    active:true,
    customerId:null,
    variantId:{in:variants.map(v=>v.id)}
   },
   orderBy:{minimumQty:'asc'}
  });

  return variants.map(v=>({
   id:v.id,
   sku:v.sku,
   barcode:v.barcode,
   size:v.size,
   color:v.color,
   productId:v.product.id,
   articleNumber:v.product.article?.articleNumber,
   product:v.product.title,
   retailPrice:v.price.toFixed(2),
   available:(()=>{

    // R12_WHOLESALE_CATALOG_OWNERSHIP

    const physical=v.balances[0];

    const wholesale=v.enterpriseChannelStocks.find(
     row=>row.channel==='WHOLESALE'
    );

    const nonTrade=v.enterpriseChannelStocks.find(
     row=>row.channel==='NON_TRADE'
    );

    if(!physical||!wholesale){
     return 0;
    }

    if(
     wholesale.allocated<0||
     wholesale.reserved<0||
     wholesale.reserved>wholesale.allocated||
     available(physical)<
      wholesale.allocated+(nonTrade?.allocated??0)
    ){
     return 0;
    }

    return Math.max(
     0,
     wholesale.allocated-wholesale.reserved
    );

   })(),
   wholesaleAllocated:
    v.enterpriseChannelStocks.find(
     row=>row.channel==='WHOLESALE'
    )?.allocated??0,
   wholesaleReserved:
    v.enterpriseChannelStocks.find(
     row=>row.channel==='WHOLESALE'
    )?.reserved??0,
   wholesaleTiers:prices
    .filter(p=>p.variantId===v.id)
    .map(p=>({
     minimumQty:p.minimumQty,
     unitPrice:p.unitPrice.toFixed(2)
    }))
  }));
 }

 @Get('cartons')
 async cartons(
  @CurrentUser() user:Principal,
  @Query('warehouseId') warehouseId:string,
  @Query('productId') productId:string
 ){

  uuid(productId);

  const variants=await this.catalog(
   user,warehouseId,undefined,productId
  );

  const definitions=await this.db.enterpriseAssortment.findMany({
   where:{
    productId,
    active:true,
    policy:{in:['FULL_CARTON','FULL_ASSORTMENT']}
   },
   include:{lines:true},
   orderBy:{code:'asc'}
  });

  const templates=definitions.filter(definition=>
   definition.lines.length>0&&
   definition.lines.length<=100&&
   definition.lines.every(line=>
    variants.some(variant=>variant.id===line.variantId)
   )
  ).map(definition=>({
   id:definition.id,
   code:definition.code,
   name:definition.name,
   version:definition.version,
   minimumPacks:definition.minimumPacks,
   lines:definition.lines.map(line=>({
    variantId:line.variantId,
    quantityPerCarton:line.quantity
   }))
  }));

  return {variants,templates};
 }

 @Get('prices')
 @Roles(...MANAGER_ROLES)
 async prices(
  @Query('variantId') variantId:string
 ){
  uuid(variantId);

  return this.db.wholesalePrice.findMany({
   where:{variantId,active:true},
   include:{
    customer:{
     select:{id:true,businessName:true}
    }
   },
   orderBy:{minimumQty:'asc'},
   take:500
  });
 }

 @Post('prices/bulk')
 @Roles(...MANAGER_ROLES)
 async bulkPrices(@Body() dto:BulkPriceDto,@CurrentUser() user:Principal){
  if(user.roles.includes(RETAIL_CENTRAL_PROFILE)){
   throw new ForbiddenException('Owner authorization required to change wholesale price tiers');
  }
  const price=money(dto.unitPrice);
  const ids=dto.variantIds.map(id=>uuid(id).toLowerCase()).sort();
  if(new Set(ids).size!==ids.length)throw new BadRequestException('Duplicate SKU selection');
  return this.db.$transaction(async tx=>{
   await this.warehouse(tx,user,dto.warehouseId);
   const valid=await tx.productVariant.count({where:{
    id:{in:ids},productId:dto.productId,active:true,
    product:{active:true,enterpriseItemClass:{in:['FOOTWEAR','ACCESSORY']}}
   }});
   if(valid!==ids.length)throw new ConflictException('Article or SKU changed. Reload the catalog.');
   if(dto.customerId){
    const customer=await tx.wholesaleCustomer.findUnique({where:{id:dto.customerId}});
    if(!customer?.active)throw new BadRequestException('Active customer required');
   }
   const scope={customerId:dto.customerId??null,minimumQty:dto.minimumQty,active:true};
   const existing=await tx.wholesalePrice.findMany({
    where:{...scope,variantId:{in:ids}},select:{id:true,variantId:true,unitPrice:true}
   });
   const byId=new Map(existing.map(p=>[p.variantId,p]));
   if(existing.length!==byId.size)throw new ConflictException('Duplicate active tiers require review');
   const rows=ids.map(variantId=>{
    const prior=byId.get(variantId);
    return {variantId,previous:prior?.unitPrice.toFixed(2)??null,changed:!prior?.unitPrice.eq(price)};
   });
   const expected=JSON.stringify([dto.productId,scope,price.toFixed(2),
    ids.map(id=>[id,byId.get(id)?.id??null,byId.get(id)?.unitPrice.toFixed(2)??null])]);
   if(dto.mode==='preview')return {rows,expected};
   if(dto.mode!=='apply'||expected!==dto.expected)
    throw new ConflictException('Prices changed. Preview again before saving.');
   const changed=rows.filter(r=>r.changed);
   if(!changed.length)return {saved:0};
   const priorIds=changed.flatMap(r=>byId.get(r.variantId)?.id?[byId.get(r.variantId)!.id]:[]);
   if(priorIds.length){
    const retired=await tx.wholesalePrice.updateMany({
     where:{id:{in:priorIds},...scope},data:{active:false}
    });
    if(retired.count!==priorIds.length)throw new ConflictException('Reload prices and retry');
   }
   const batchId=randomUUID();
   const inserts=changed.map(r=>({...scope,id:randomUUID(),variantId:r.variantId,unitPrice:price,createdById:user.id}));
   await tx.wholesalePrice.createMany({data:inserts});
   await tx.auditLog.createMany({data:inserts.map(r=>({
    actorId:user.id,entityId:r.id,entityType:'WholesalePrice',action:'WHOLESALE_PRICE_CONFIGURED',
    after:{batchId,variantId:r.variantId,customerId:r.customerId,minimumQty:r.minimumQty,
     unitPrice:price.toFixed(2),previousPrice:byId.get(r.variantId)?.unitPrice.toFixed(2)??null}
   }))});
   return {saved:inserts.length};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:20000});
 }

 @Post('prices')
 @Roles(...MANAGER_ROLES)
 async setPrice(
  @Body() dto:PriceDto,
  @CurrentUser() user:Principal
 ){
  if(user.roles.includes(RETAIL_CENTRAL_PROFILE)){
   throw new ForbiddenException('Owner authorization required to change wholesale price tiers');
  }
  const price=money(dto.unitPrice);

  return this.db.$transaction(async tx=>{

   const variant=await tx.productVariant.findUnique({
    where:{id:dto.variantId},
    include:{product:true}
   });

   if(!variant?.active||!variant.product.active||!['FOOTWEAR','ACCESSORY'].includes(variant.product.enterpriseItemClass)){
    throw new BadRequestException(
     'Active product variant required'
    );
   }

   if(dto.customerId){
    const customer=
     await tx.wholesaleCustomer.findUnique({
      where:{id:dto.customerId}
     });

    if(!customer?.active){
     throw new BadRequestException(
      'Active customer required'
     );
    }
   }

   const scope={
    variantId:dto.variantId,
    customerId:dto.customerId??null,
    minimumQty:dto.minimumQty,
    active:true
   };

   await tx.wholesalePrice.updateMany({
    where:scope,
    data:{active:false}
   });

   const row=await tx.wholesalePrice.create({
    data:{
     ...scope,
     unitPrice:price,
     createdById:user.id
    }
   });

   await tx.auditLog.create({
    data:{
     actorId:user.id,
     action:'WHOLESALE_PRICE_CONFIGURED',
     entityType:'WholesalePrice',
     entityId:row.id,
     after:{
      variantId:dto.variantId,
      customerId:dto.customerId??null,
      minimumQty:dto.minimumQty,
      unitPrice:price.toFixed(2)
     }
    }
   });

   return row;
  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.Serializable
  });
 }

 @Get('orders')
 orders(
  @CurrentUser() user:Principal,
  @Query('warehouseId') warehouseId?:string,
  @Query('after') after?:string
 ){

  if(warehouseId!==undefined){
   uuid(warehouseId);
   assertLocation(user,warehouseId);
  }

  return this.db.wholesaleOrder.findMany({
   where:{warehouseId:warehouseId??this.scope(user)},
   include:{
    lines:true,
    warehouse:{select:{name:true,code:true}}
   },
   orderBy:[{createdAt:'desc'},{id:'desc'}],
   ...registerCursor(after),
   take:200
  });
 }

 @Get('orders/:id')
 async order(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){
  uuid(id);

  const order=await this.db.wholesaleOrder.findUnique({
   where:{id},
   include:{
    lines:true,
    warehouse:{select:{name:true,code:true}}
   }
  });

  if(!order){
   throw new BadRequestException('Order not found');
  }

  assertLocation(user,order.warehouseId);

  return {...order,salePacking:await readWholesalePacking(this.db,order.id)};
 }

 @Post('orders')
 async createOrder(
  @Body() dto:OrderDto,
  @CurrentUser() user:Principal
 ){
  assertLocation(user,dto.warehouseId);

  const packingRequest=parseWholesalePacking(dto.packing,dto.lines);

  if(
   new Set(dto.lines.map(l=>l.variantId)).size
   !==dto.lines.length
  ){
   throw new BadRequestException(
    'Combine duplicate footwear variants'
   );
  }

  return this.db.$transaction(async tx=>{

   await this.warehouse(
    tx,user,dto.warehouseId
   );

   const existing=await tx.wholesaleOrder.findUnique({
    where:{requestId:dto.requestId},
    include:{lines:true}
   });

   if(existing){
    assertLocation(user,existing.warehouseId);

    if(!await sameWholesalePacking(tx,existing.id,packingRequest)){
     throw new ConflictException(
      'Order retry contains a different packing plan'
     );
    }

    const matches=
     existing.createdById===user.id&&
     existing.customerId===dto.customerId&&
     existing.warehouseId===dto.warehouseId&&
     existing.status===dto.status&&
     (existing.notes??'')===(text(dto.notes)??'')&&
     existing.lines.length===dto.lines.length&&
     dto.lines.every(line=>
      existing.lines.some(saved=>
       saved.variantId===line.variantId&&
       saved.quantity===line.quantity
      )
     );

    if(!matches){
     throw new ConflictException(
      'Request ID already used for another order'
     );
    }

    return existing;
   }

   const customer=
    await tx.wholesaleCustomer.findUnique({
     where:{id:dto.customerId}
    });

   if(!customer?.active){
    throw new BadRequestException(
     'Active business customer required'
    );
   }

   const packingPlan=await prepareWholesalePacking(
    tx,packingRequest,dto.lines
   );

   const lines:Prisma.WholesaleOrderLineCreateWithoutOrderInput[]=[];

   let subtotal=new Prisma.Decimal(0);

   for(const input of dto.lines){

    const variant=
     await tx.productVariant.findUnique({
      where:{id:input.variantId},
      include:{product:true}
     });

    if(!variant?.active||!variant.product.active||!['FOOTWEAR','ACCESSORY'].includes(variant.product.enterpriseItemClass)){
     throw new BadRequestException(
      'Inactive or unknown footwear variant'
     );
    }

    const eligible={
     variantId:variant.id,
     active:true,
     minimumQty:{lte:input.quantity}
    };

    const specific=await tx.wholesalePrice.findFirst({
     where:{
      ...eligible,
      customerId:customer.id
     },
     orderBy:{minimumQty:'desc'}
    });

    const price=specific??
     await tx.wholesalePrice.findFirst({
      where:{
       ...eligible,
       customerId:null
      },
      orderBy:{minimumQty:'desc'}
     });

    if(!price){
     throw new BadRequestException(
      `No applicable wholesale price for ${variant.sku}`
     );
    }

    const lineTotal=price.unitPrice.mul(input.quantity);

    subtotal=subtotal.plus(lineTotal);

    if(subtotal.gt('9999999999.99')){
     throw new BadRequestException(
      'Order exceeds supported monetary limit'
     );
    }

    lines.push({
     variant:{connect:{id:variant.id}},
     sku:variant.sku,
     productName:variant.product.title,
     color:variant.color,
     size:variant.size,
     quantity:input.quantity,
     unitPrice:price.unitPrice,
     lineTotal
    });
   }

   const order=await tx.wholesaleOrder.create({
    data:{
     requestId:dto.requestId,
     orderNumber:'WS-'+randomUUID().toUpperCase(),
     customerId:customer.id,
     warehouseId:dto.warehouseId,
     customerName:customer.businessName,
     customerAddress:customer.billingAddress,
     customerTaxNo:customer.taxNumber,
     status:dto.status,
     subtotal,
     total:subtotal,
     notes:text(dto.notes),
     validUntil:dto.status==='QUOTATION'
      ?new Date(
       Date.now()+
       (dto.validityDays??14)*86400000
      )
      :null,
     createdById:user.id,
     lines:{create:lines}
    },
    include:{lines:true}
   });

   const salePacking=await saveWholesalePacking(
    tx,order.id,user.id,
    packingRequest,packingPlan,
    order.lines,subtotal
   );

   await tx.auditLog.create({
    data:{
     actorId:user.id,
     action:'WHOLESALE_ORDER_CREATED',
     entityType:'WholesaleOrder',
     entityId:order.id,
     after:{
      orderNumber:order.orderNumber,
      status:order.status,
      customerId:customer.id,
      warehouseId:dto.warehouseId,
      total:subtotal.toFixed(2),
      inventoryReserved:false
     }
    }
   });

   return {...order,salePacking};
  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.Serializable,
   timeout:60000
  });
 }

 @Post('orders/:id/cancel')
 @Roles(...MANAGER_ROLES)
 async cancelOrder(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){
  uuid(id);

  return this.db.$transaction(async tx=>{

   const order=await tx.wholesaleOrder.findUnique({
    where:{id}
   });

   if(!order){
    throw new BadRequestException('Order not found');
   }

   assertLocation(user,order.warehouseId);

   const updated=await tx.wholesaleOrder.updateMany({
    where:{
     id,
     status:{in:['DRAFT','QUOTATION']}
    },
    data:{status:'CANCELLED'}
   });

   if(updated.count!==1){
    throw new ConflictException(
     'Only drafts and quotations can be cancelled here'
    );
   }

   await tx.auditLog.create({
    data:{
     actorId:user.id,
     action:'WHOLESALE_ORDER_CANCELLED',
     entityType:'WholesaleOrder',
     entityId:id,
     before:{status:order.status},
     after:{status:'CANCELLED'}
    }
   });

   return {success:true,id,status:'CANCELLED'};
  },{
   isolationLevel:
    Prisma.TransactionIsolationLevel.Serializable
  });
 }
}
