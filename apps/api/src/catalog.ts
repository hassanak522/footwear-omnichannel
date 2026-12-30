import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, IsUUID, Min, MinLength, Max, MaxLength, IsArray, ArrayMinSize, ArrayMaxSize, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { Db } from './db';
import { Prisma } from '@prisma/client';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { JwtAuthGuard, RolesGuard, Roles, CurrentUser, Principal, RetailCentralRead } from './auth';
import { RETAIL_CENTRAL_PROFILE } from './retail-staff-profile';
const CATALOG_ITEM_CLASSES=[
 'FOOTWEAR',
 'ACCESSORY',
 'PACKAGING',
 'CONSUMABLE',
 'FIXED_ASSET',
 'SERVICE'
] as const;

function cleanLabel(s:string){return s.trim().replace(/\s+/g,' ');}
function keyOf(s:string){return cleanLabel(s).toLowerCase();}
class ChoiceDto {
 @IsIn(['BRAND','DEPARTMENT','SUBCATEGORY','SIZE','COLOR']) kind!:string;
 @IsOptional() @IsUUID() categoryId?:string;
 @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsString({each:true}) @MaxLength(64,{each:true}) names!:string[];
}
class ArticleFields {
 @IsOptional() @IsUUID() departmentId?:string|null;
 @IsOptional() @IsUUID() subcategoryId?:string|null;
 @IsOptional() @IsString() @MaxLength(64) articleNumber?:string|null;
}
class ProductDto extends ArticleFields {

 @IsString()
 @MinLength(2)
 title!:string;

 @IsString()
 @MinLength(2)
 slug!:string;

 @IsUUID()
 categoryId!:string;

 @IsOptional()
 @IsUUID()
 brandId?:string;

 @IsOptional()
 @IsString()
 description?:string;

 @IsOptional()
 @IsIn(CATALOG_ITEM_CLASSES)
 enterpriseItemClass?:typeof CATALOG_ITEM_CLASSES[number];
}
class CategoryDto { @IsString() @MinLength(2) name!:string; @IsString() @MinLength(2) slug!:string; }


class BulkVariantLineDto {
 @IsString() @MinLength(1) @MaxLength(100)
 sku!:string;

 @IsString() @MinLength(1) @MaxLength(48)
 barcode!:string;

 @IsString() @MinLength(1) @MaxLength(64)
 size!:string;

 @IsString() @MinLength(1) @MaxLength(64)
 color!:string;

 @IsNumber({maxDecimalPlaces:2})
 @Min(0) @Max(9999999999.99)
 price!:number;

 @IsOptional()
 @IsNumber({maxDecimalPlaces:2})
 @Min(0) @Max(9999999999.99)
 cost?:number;
}

class VariantDto extends BulkVariantLineDto { @IsUUID() productId!:string; }

class BulkVariantDto {
 @IsUUID()
 productId!:string;

 @IsArray()
 @ArrayMinSize(1)
 @ArrayMaxSize(100)
 @ValidateNested({each:true})
 @Type(()=>BulkVariantLineDto)
 variants!:BulkVariantLineDto[];
}

class BulkCatalogPricingDto {
 @IsUUID()
 productId!:string;

 @IsArray()
 @ArrayMinSize(1)
 @ArrayMaxSize(100)
 @IsUUID(undefined,{each:true})
 variantIds!:string[];

 @IsOptional()
 @IsNumber({maxDecimalPlaces:2})
 @Min(0) @Max(9999999999.99)
 price?:number;

 @IsOptional()
 @IsNumber({maxDecimalPlaces:2})
 @Min(0) @Max(9999999999.99)
 cost?:number;
}

class UpdateProductDto extends ArticleFields {
 @IsOptional() @IsString() @MinLength(2) title?:string;
 @IsOptional() @IsString() @MinLength(2) slug?:string;
 @IsOptional() @IsUUID() categoryId?:string;
 @IsOptional() @IsUUID() brandId?:string;
 @IsOptional() @IsString() description?:string;
 @IsOptional() @IsBoolean() active?:boolean;
}
class UpdateVariantDto {
 @IsOptional() @IsString() @MinLength(1) sku?:string;
 @IsOptional() @IsString() @MinLength(1) barcode?:string;
 @IsOptional() @IsString() @MinLength(1) size?:string;
 @IsOptional() @IsString() @MinLength(1) color?:string;
 @IsOptional() @IsNumber({maxDecimalPlaces:2}) @Min(0) @Max(9999999999.99) price?:number;
 @IsOptional() @IsNumber({maxDecimalPlaces:2}) @Min(0) @Max(9999999999.99) cost?:number;
 @IsOptional() @IsBoolean() active?:boolean;
}
@Controller('catalog') @UseGuards(JwtAuthGuard,RolesGuard)
export class CatalogController {

 // R14B1_BARCODE_VALIDATION
 private validateBarcode(value: string): string {
  if (typeof value !== 'string') {
   throw new BadRequestException('Barcode is required');
  }

  if (
   value.length < 1 ||
   value.length > 48 ||
   value !== value.trim() ||
   !/^[\x20-\x7E]+$/.test(value)
  ) {
   throw new BadRequestException(
    'Barcode must contain 1-48 printable ASCII characters without outer whitespace'
   );
  }

  return value;
 }
 constructor(private db:Db){}
 @Get('choices') @RetailCentralRead()
 async catalogChoices(){
  const [brands,choices]=await Promise.all([
   this.db.brand.findMany({orderBy:{name:'asc'}}),
   this.db.catalogChoice.findMany({orderBy:{name:'asc'}})
  ]);
  return [...choices,...brands.map(b=>({id:b.id,name:b.name,kind:'BRAND',categoryId:null}))];
 }
 @Post('choices') @Roles('SUPER_ADMIN',RETAIL_CENTRAL_PROFILE)
 async addChoices(@Body() dto:ChoiceDto,@CurrentUser() user:Principal){
  const kind=dto.kind;
  const categoryId=kind==='SUBCATEGORY'?dto.categoryId?.toLowerCase():null;
  if(kind==='SUBCATEGORY'&&!categoryId)throw new BadRequestException('Select a parent category.');
  const names=dto.names.map(cleanLabel);
  if(names.some(n=>!n||n.length>64||/[;,\\\r\n]/.test(n))||new Set(names.map(keyOf)).size!==names.length)
   throw new BadRequestException('Enter distinct names of 1–64 characters.');
  try{
   return await this.db.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('walkify:catalog:options'))`;
    let added=0;
    if(kind==='BRAND'){
     const known=new Set((await tx.brand.findMany()).map(b=>keyOf(b.name)));
     for(const name of names){
      if(known.has(keyOf(name)))continue;
      const slug=keyOf(name).replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'brand';
      await tx.brand.create({data:{name,slug:slug+'-'+randomUUID().slice(0,8)}});added++;
     }
    }else{
     added=(await tx.catalogChoice.createMany({data:names.map(name=>({
      kind,categoryId,scope:categoryId||'GLOBAL',name,normalized:keyOf(name)
     })),skipDuplicates:true})).count;
    }
    if(added)await tx.auditLog.create({data:{entityType:'CatalogChoice',entityId:categoryId||kind,
     actorId:user.id,action:'CATALOG_CHOICES_ADDED',after:{kind,names,added}}});
    return {added};
   },{timeout:20000});
  }catch(error){this.handleCatalogError(error);}
 }
 private async saveArticle(tx:Prisma.TransactionClient,productId:string,categoryId:string,fields:ArticleFields){
  const previous=await tx.catalogArticle.findUnique({where:{productId}});
  if(!previous&&fields.articleNumber===undefined&&fields.departmentId===undefined&&fields.subcategoryId===undefined)return;
  const departmentId=fields.departmentId===undefined?previous?.departmentId??null:fields.departmentId;
  const subcategoryId=fields.subcategoryId===undefined?previous?.subcategoryId??null:fields.subcategoryId;
  const articleNumber=fields.articleNumber===undefined?previous?.articleNumber??null:fields.articleNumber?.trim()||null;
  if(departmentId&&!await tx.catalogChoice.findFirst({where:{id:departmentId,kind:'DEPARTMENT'}}))
   throw new BadRequestException('Select a valid department.');
  if(subcategoryId&&!await tx.catalogChoice.findFirst({where:{id:subcategoryId,kind:'SUBCATEGORY',categoryId}}))
   throw new BadRequestException('Select a subcategory belonging to this category.');
  const values={departmentId,subcategoryId,articleNumber};
  await tx.catalogArticle.upsert({where:{productId},create:{productId,...values},update:values});
 }
 private async standardize(tx:Prisma.TransactionClient,rows:{size?:string;color?:string}[]){
  const choices=new Map<string,{kind:string;scope:string;name:string;normalized:string}>();
  for(const row of rows)for(const k of ['size','color'] as const){
   if(row[k]===undefined)continue;
   const name=cleanLabel(row[k]??'');
   if(!name||name.length>64)throw new BadRequestException('Enter one valid size or color per variant.');
   const normalized=keyOf(name),kind=k.toUpperCase();
   if(!choices.has(kind+normalized))choices.set(kind+normalized,{kind,scope:'GLOBAL',name,normalized});
  }
  if(!choices.size)return;
  await tx.catalogChoice.createMany({data:[...choices.values()],skipDuplicates:true});
  const saved=await tx.catalogChoice.findMany({where:{kind:{in:['SIZE','COLOR']},scope:'GLOBAL'}});
  const names=new Map(saved.map(v=>[v.kind+v.normalized,v.name] as const));
  for(const row of rows)for(const k of ['size','color'] as const){
   if(row[k]!==undefined)row[k]=names.get(k.toUpperCase()+keyOf(row[k]!))||row[k];
  }
 }

 @Post('categories') @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER',RETAIL_CENTRAL_PROFILE) async createCategory(@Body() dto:CategoryDto){
  const name=cleanLabel(dto.name),slug=dto.slug.trim();
  if(name.length<2||slug.length<2)throw new BadRequestException('Enter a name and slug.');
  try{
   return await this.db.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('walkify:catalog:categories'))`;
    if(await tx.category.findFirst({where:{OR:[{name:{equals:name,mode:'insensitive'}},{slug:{equals:slug,mode:'insensitive'}}]}}))
     throw new ConflictException('Category name or slug already exists.');
    return tx.category.create({data:{name,slug}});
   });
  }catch(error){this.handleCatalogError(error);}
 }
 @Get('categories') @RetailCentralRead() categories(){return this.db.category.findMany({orderBy:{name:'asc'}});}
 // R12_CATALOG_TRADE_SCOPE

 private retailCatalogAccount(user:Principal):boolean{
  return user.roles.some(role=>
   role==='CASHIER'||role==='BRANCH_MANAGER'
  );
 }

 @Get('products')
 @RetailCentralRead()
 async products(@CurrentUser() user:Principal){

  const retail=this.retailCatalogAccount(user);

  const products=await this.db.product.findMany({
   where:retail?{
    active:true,
    enterpriseItemClass:{
     in:['FOOTWEAR','ACCESSORY']
    }
   }:undefined,

   include:{
    variants:retail?{
     where:{active:true}
    }:true,
    category:true,
    article:!retail&&user.roles.some(role=>['SUPER_ADMIN',RETAIL_CENTRAL_PROFILE,'ECOMMERCE_MANAGER'].includes(role)),
    brand:true
   },

   orderBy:{createdAt:'desc'}
  });
  return retail?products.map(p=>({...p,variants:p.variants.map(v=>({...v,cost:null}))})):products;
 }
 @Get('products/:id')
 @RetailCentralRead()
 async product(
  @Param('id') id:string,
  @CurrentUser() user:Principal
 ){

  const retail=this.retailCatalogAccount(user);

  const product=await this.db.product.findFirst({
   where:{
    id,
    ...(retail?{
     active:true,
     enterpriseItemClass:{
      in:['FOOTWEAR','ACCESSORY'] as
       Array<'FOOTWEAR'|'ACCESSORY'>
     }
    }:{})
   },
   include:{
    variants:retail?{
     where:{active:true}
    }:true
   }
  });

  if(!product){
   throw new NotFoundException(
    'Product not found or unavailable'
   );
  }

  return retail?{...product,variants:product.variants.map(v=>({...v,cost:null}))}:product;
 }
 @Post('products')
 @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER',RETAIL_CENTRAL_PROFILE)
 async createProduct(
  @Body() dto:ProductDto,
  @CurrentUser() user:Principal
 ){

  if(
   dto.enterpriseItemClass&&
   dto.enterpriseItemClass!=='FOOTWEAR'&&
   !(user.roles.includes(RETAIL_CENTRAL_PROFILE)&&dto.enterpriseItemClass==='ACCESSORY')&&
   !user.roles.includes('SUPER_ADMIN')
  ){
   throw new BadRequestException(
    'HQ authorization required for enterprise item classification'
   );
  }

  const {departmentId,subcategoryId,articleNumber,...data}=dto;
  try{
   return await this.db.$transaction(async tx=>{
    const created=await tx.product.create({data});
    await this.saveArticle(tx,created.id,created.categoryId,{departmentId,subcategoryId,articleNumber});
    await tx.auditLog.create({data:{actorId:user.id,entityType:'Product',entityId:created.id,
     action:'CATALOG_PRODUCT_CREATED',after:JSON.parse(JSON.stringify(dto))}});
    return created;
   });
  }catch(error){this.handleCatalogError(error);}
 }
 @Post('variants') @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER',RETAIL_CENTRAL_PROFILE)
 async createVariant(@Body() dto:VariantDto,@CurrentUser() user:Principal){
  const {productId,...row}=dto;
  const result=await this.createBulkVariants({productId,variants:[row]},user);
  if(!result||result.variants.length!==1)throw new ConflictException('Single variant creation did not reconcile');
  return result.variants[0];
 }

 @Post('variants/bulk')
 @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER',RETAIL_CENTRAL_PROFILE)
 async createBulkVariants(
  @Body() dto:BulkVariantDto,
  @CurrentUser() user:Principal
 ){
  const lower=(value:string)=>value.trim().toLowerCase();

  const combination=(size:string,color:string)=>
   JSON.stringify([lower(size),lower(color)]);

  const rows=dto.variants.map(row=>{
   const sku=row.sku.trim();
   const size=row.size.trim();
   const color=row.color.trim();
   const barcode=this.validateBarcode(row.barcode);

   if(!sku||!size||!color){
    throw new BadRequestException(
     'SKU, size and color are required for every variant'
    );
   }

   if(!/^[\x21-\x7E]+$/.test(sku)){
    throw new BadRequestException(
     'SKU must use printable characters without spaces'
    );
   }

   return {
    productId:dto.productId,
    sku,barcode,size,color,
    price:row.price,
    ...(row.cost==null?{}:{cost:row.cost})
   };
  });

  if(new Set(rows.map(row=>lower(row.sku))).size!==rows.length){
   throw new ConflictException('Duplicate SKU in the proposed batch');
  }

  if(new Set(rows.map(row=>lower(row.barcode))).size!==rows.length){
   throw new ConflictException('Duplicate barcode in the proposed batch');
  }

  if(
   new Set(rows.map(row=>
    combination(row.size,row.color)
   )).size!==rows.length
  ){
   throw new ConflictException(
    'Duplicate size/color combination in the proposed batch'
   );
  }

  try{
   return await this.db.$transaction(async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext('walkify:catalog:barcode')
     )
    `;

    const product=await tx.product.findUnique({
     where:{id:dto.productId},
     select:{id:true,active:true,enterpriseItemClass:true}
    });

    if(user.roles.includes(RETAIL_CENTRAL_PROFILE)&&product&&!['FOOTWEAR','ACCESSORY'].includes(product.enterpriseItemClass)){
     throw new BadRequestException('Central operations can create footwear and accessory SKUs only');
    }
    if(!product?.active){
     throw new BadRequestException(
      'An active product is required'
     );
    }

    const existing=await tx.productVariant.findMany({
     where:{
      OR:[
       {productId:dto.productId},
       ...rows.map(row=>({
        sku:{
         equals:row.sku,
         mode:'insensitive' as const
        }
       })),
       ...rows.map(row=>({
        barcode:{
         equals:row.barcode,
         mode:'insensitive' as const
        }
       }))
      ]
     },
     select:{
      id:true,productId:true,sku:true,
      barcode:true,size:true,color:true
     }
    });

    if(['FOOTWEAR','ACCESSORY'].includes(product.enterpriseItemClass)){
     await this.standardize(tx,rows);
     if(new Set(rows.map(row=>combination(row.size,row.color))).size!==rows.length)
      throw new ConflictException('Duplicate size and color after standardization.');
    }
    const existingSkus=new Set(
     existing.map(row=>lower(row.sku))
    );

    const existingBarcodes=new Set(
     existing.map(row=>lower(row.barcode))
    );

    const existingCombinations=new Set(
     existing
      .filter(row=>row.productId===dto.productId)
      .map(row=>combination(row.size,row.color))
    );

    for(const row of rows){
     if(existingSkus.has(lower(row.sku))){
      throw new ConflictException(
       'SKU already exists: '+row.sku
      );
     }

     if(existingBarcodes.has(lower(row.barcode))){
      throw new ConflictException(
       'Barcode already exists: '+row.barcode
      );
     }

     if(existingCombinations.has(
      combination(row.size,row.color)
     )){
      throw new ConflictException(
       'Size/color already exists: '+row.size+' / '+row.color
      );
     }
    }

    const inserted=await tx.productVariant.createMany({
     data:rows
    });

    if(inserted.count!==rows.length){
     throw new ConflictException(
      'Bulk variant count could not be reconciled'
     );
    }

    const variants=await tx.productVariant.findMany({
     where:{
      productId:dto.productId,
      sku:{in:rows.map(row=>row.sku)}
     },
     orderBy:[
      {color:'asc'},
      {size:'asc'}
     ]
    });

    if(variants.length!==rows.length){
     throw new ConflictException(
      'Created variant register could not be reconciled'
     );
    }

    await tx.auditLog.create({
     data:{
      actorId:user.id,
      action:'CATALOG_BULK_VARIANTS_CREATED',
      entityType:'Product',
      entityId:dto.productId,
      after:{
       count:variants.length,
       variants:variants.map(row=>({
        id:row.id,
        sku:row.sku,
        barcode:row.barcode,
        size:row.size,
        color:row.color,
        price:String(row.price),
        cost:row.cost==null?null:String(row.cost)
       }))
      }
     }
    });

    return {
     count:variants.length,
     variants
    };

   },{timeout:20000});

  }catch(error){
   this.handleCatalogError(error);
  }
 }

 @Patch('variants/bulk-pricing')
 @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER')
 async bulkCatalogPricing(
  @Body() dto:BulkCatalogPricingDto,
  @CurrentUser() user:Principal
 ){
  if(dto.price==null&&dto.cost==null){
   throw new BadRequestException(
    'Specify selling price or catalog cost'
   );
  }

  if(new Set(dto.variantIds).size!==dto.variantIds.length){
   throw new BadRequestException(
    'Duplicate variant selection'
   );
  }

  try{
   return await this.db.$transaction(async tx=>{

    await tx.$executeRaw`
     SELECT pg_advisory_xact_lock(
      hashtext('walkify:catalog:barcode')
     )
    `;

    const previous=await tx.productVariant.findMany({
     where:{
      productId:dto.productId,
      id:{in:dto.variantIds}
     },
     select:{
      id:true,sku:true,price:true,cost:true
     }
    });

    if(previous.length!==dto.variantIds.length){
     throw new BadRequestException(
      'Every selected variant must belong to the product'
     );
    }

    const result=await tx.productVariant.updateMany({
     where:{
      productId:dto.productId,
      id:{in:dto.variantIds}
     },
     data:{
      ...(dto.price==null?{}:{price:dto.price}),
      ...(dto.cost==null?{}:{cost:dto.cost})
     }
    });

    if(result.count!==dto.variantIds.length){
     throw new ConflictException(
      'Bulk price update could not be reconciled'
     );
    }

    await tx.auditLog.create({
     data:{
      actorId:user.id,
      action:'CATALOG_BULK_PRICING_UPDATED',
      entityType:'Product',
      entityId:dto.productId,
      before:{
       variants:previous.map(row=>({
        id:row.id,
        sku:row.sku,
        price:String(row.price),
        cost:row.cost==null?null:String(row.cost)
       }))
      },
      after:{
       variantIds:dto.variantIds,
       count:result.count,
       ...(dto.price==null?{}:{price:dto.price}),
       ...(dto.cost==null?{}:{cost:dto.cost})
      }
     }
    });

    return {count:result.count};

   },{timeout:20000});

  }catch(error){
   this.handleCatalogError(error);
  }
 }

 @Patch('products/:id')
 @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER')
 async updateProduct(
  @Param('id') id:string,
  @Body() dto:UpdateProductDto,
  @CurrentUser() user:Principal
 ){
  try{
   return await this.db.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('walkify:catalog:barcode'))`;
    const existing=await tx.product.findUnique({where:{id}});
    if(!existing)throw new NotFoundException('Product not found');
    if(dto.active===false&&existing.active){
     const variants=await tx.productVariant.count({where:{productId:id,active:true}});
     if(variants)throw new ConflictException('Retire the active variants after resolving stock and open commitments before deactivating this product');
    }
    const {departmentId,subcategoryId,articleNumber,...data}=dto;
    const oldArticle=await tx.catalogArticle.findUnique({where:{productId:id}});
    await this.saveArticle(tx,id,dto.categoryId??existing.categoryId,{departmentId,subcategoryId,articleNumber});
    const updated=await tx.product.update({where:{id},data,include:{category:true,brand:true,variants:true}});
    await tx.auditLog.create({data:{actorId:user.id,entityType:'Product',entityId:id,action:'CATALOG_PRODUCT_UPDATED',
     before:JSON.parse(JSON.stringify({...existing,article:oldArticle})),after:JSON.parse(JSON.stringify({...dto}))}});
    return updated;
   },{timeout:20000});
  }catch(error){this.handleCatalogError(error);}
 }

 @Patch('variants/:id')
 @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER')
 async updateVariant(
  @Param('id') id:string,
  @Body() dto:UpdateVariantDto,
  @CurrentUser() user:Principal
 ){
  try{
   return await this.db.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('walkify:catalog:barcode'))`;
    const existing=await tx.productVariant.findUnique({where:{id},include:{product:{select:{active:true,enterpriseItemClass:true}}}});
    if(!existing)throw new NotFoundException('Variant not found');
    const lower=(value:string)=>value.trim().toLowerCase();
    if(dto.sku!==undefined){
     dto.sku=dto.sku.trim();
     if(dto.sku.length>100||!/^[\x21-\x7E]+$/.test(dto.sku))throw new BadRequestException('SKU must contain 1-100 printable characters without spaces');
    }
    if(dto.barcode!==undefined)dto.barcode=this.validateBarcode(dto.barcode);
    if(dto.size!==undefined){
     dto.size=dto.size.trim();
     if(!dto.size||dto.size.length>64)throw new BadRequestException('Size must contain 1-64 characters');
    }
    if(dto.color!==undefined){
     dto.color=dto.color.trim();
     if(!dto.color||dto.color.length>64)throw new BadRequestException('Color must contain 1-64 characters');
    }
    if(dto.active===true&&!existing.product.active)throw new ConflictException('Activate the parent product first');
    if(['FOOTWEAR','ACCESSORY'].includes(existing.product.enterpriseItemClass))await this.standardize(tx,[dto]);
    const identityChanged=(dto.sku!==undefined&&dto.sku!==existing.sku)||
     (dto.barcode!==undefined&&dto.barcode!==existing.barcode)||
     (dto.size!==undefined&&dto.size!==existing.size)||(dto.color!==undefined&&dto.color!==existing.color);
    const retiring=dto.active===false&&existing.active;
    if(identityChanged){
     const peers=await tx.productVariant.findMany({
      where:{id:{not:id},OR:[{productId:existing.productId},
       {sku:{equals:dto.sku??existing.sku,mode:'insensitive'}},
       {barcode:{equals:dto.barcode??existing.barcode,mode:'insensitive'}}]},
      select:{productId:true,sku:true,barcode:true,size:true,color:true}
     });
     if(peers.some(p=>lower(p.sku)===lower(dto.sku??existing.sku)||lower(p.barcode)===lower(dto.barcode??existing.barcode)||
      (p.productId===existing.productId&&lower(p.size)===lower(dto.size??existing.size)&&lower(p.color)===lower(dto.color??existing.color))))
      throw new ConflictException('Duplicate SKU, barcode or product size/color combination');
    }
    if(identityChanged||retiring){
     const [templates,balances,transfers,orders,procurement,requests,contracts,legacyRequests,counts,history,drafts]=await Promise.all([
      tx.enterpriseAssortmentLine.count({where:{variantId:id,assortment:{active:true}}}),
      tx.stockBalance.count({where:{variantId:id,OR:[{onHand:{not:0}},{reservedOnline:{not:0}},{reservedReplenish:{not:0}},{reservedOffline:{not:0}},{quarantined:{not:0}}]}}),
      tx.stockTransferItem.count({where:{variantId:id,transfer:{status:{in:['REQUESTED','APPROVED','PICKING','DISPATCHED','PARTIALLY_RECEIVED']}}}}),
      tx.wholesaleOrderLine.count({where:{variantId:id,order:{status:{in:['DRAFT','QUOTATION','CONFIRMED','PARTIALLY_DISPATCHED']}}}}),
      tx.purchaseOrderLine.count({where:{variantId:id,order:{status:{notIn:['RECEIVED','CANCELLED']}}}}),
      tx.procurementRequisitionLine.count({where:{variantId:id,requisition:{status:{in:['DRAFT','SUBMITTED','MANAGER_APPROVED','APPROVED']}}}}),
      tx.procurementRateContractLine.count({where:{variantId:id,contract:{status:'ACTIVE'}}}),
      tx.replenishmentRequest.count({where:{variantId:id,status:'REQUESTED',transferId:null}}),
      tx.stockCountLine.count({where:{variantId:id,count:{status:'OPEN'}}}),
      identityChanged?tx.stockMovement.count({where:{variantId:id}}):Promise.resolve(0),
      tx.$queryRaw<{found:boolean}[]>`SELECT EXISTS(SELECT 1 FROM "IntegrationEvent" e
       WHERE e.source='R22_BRANCH_REQUEST_DRAFT'
        AND e.payload->'transfer'->'items' @> ${JSON.stringify([{variantId:id}])}::jsonb
        AND NOT EXISTS(SELECT 1 FROM "IntegrationEvent" d WHERE d."idempotencyKey"='r22b:decision:'||e."eventType")) AS found`
     ]);
     if(history)throw new ConflictException('SKU identifiers with recorded stock history are immutable; retain the historical SKU and create a replacement as needed');
     if(templates||balances||transfers||orders||procurement||requests||contracts||legacyRequests||counts||drafts[0]?.found)
      throw new ConflictException('Resolve active carton templates, stock, contracts and open count/request/transfer/wholesale/procurement commitments before changing identifiers or retiring this SKU');
    }
    const updated=await tx.productVariant.update({where:{id},data:dto});
    await tx.auditLog.create({data:{actorId:user.id,entityType:'ProductVariant',entityId:id,action:'CATALOG_VARIANT_UPDATED',
     before:JSON.parse(JSON.stringify(existing)),after:JSON.parse(JSON.stringify(updated))}});
    return updated;
   },{timeout:20000,isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  }catch(error){this.handleCatalogError(error);}
 }

 private handleCatalogError(error:unknown):never {
  if(error instanceof Prisma.PrismaClientKnownRequestError) {
   if(error.code==='P2002') {
    throw new ConflictException(
     'Duplicate SKU, barcode, slug or size/color combination'
    );
   }
   if(error.code==='P2003') {
    throw new BadRequestException(
     'Referenced category or brand does not exist'
    );
   }
   if(error.code==='P2025') {
    throw new NotFoundException('Catalog record not found');
   }
  }
  throw error;
 }
}
