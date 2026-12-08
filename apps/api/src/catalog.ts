import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, IsUUID, Min, MinLength } from 'class-validator';
import { Db } from './db';
import { Prisma } from '@prisma/client';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { JwtAuthGuard, RolesGuard, Roles, CurrentUser, Principal } from './auth';
const CATALOG_ITEM_CLASSES=[
 'FOOTWEAR',
 'ACCESSORY',
 'PACKAGING',
 'CONSUMABLE',
 'FIXED_ASSET',
 'SERVICE'
] as const;

class ProductDto {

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
class VariantDto { @IsUUID() productId!:string; @IsString() sku!:string; @IsString() barcode!:string; @IsString() size!:string; @IsString() color!:string; @IsNumber() @Min(0) price!:number; @IsOptional() @IsNumber() @Min(0) cost?:number; }
class UpdateProductDto {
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
 @IsOptional() @IsNumber() @Min(0) price?:number;
 @IsOptional() @IsNumber() @Min(0) cost?:number;
 @IsOptional() @IsBoolean() active?:boolean;
}
@Controller('catalog') @UseGuards(JwtAuthGuard,RolesGuard)
export class CatalogController {
 constructor(private db:Db){}
 @Post('categories') @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER') createCategory(@Body() dto:CategoryDto){return this.db.category.create({data:dto});}
 @Get('categories') categories(){return this.db.category.findMany({orderBy:{name:'asc'}});}
 // R12_CATALOG_TRADE_SCOPE

 private retailCatalogAccount(user:Principal):boolean{
  return user.roles.some(role=>
   role==='CASHIER'||role==='BRANCH_MANAGER'
  );
 }

 @Get('products')
 products(@CurrentUser() user:Principal){

  const retail=this.retailCatalogAccount(user);

  return this.db.product.findMany({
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
    brand:true
   },

   orderBy:{createdAt:'desc'}
  });
 }
 @Get('products/:id')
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

  return product;
 }
 @Post('products')
 @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER')
 createProduct(
  @Body() dto:ProductDto,
  @CurrentUser() user:Principal
 ){

  if(
   dto.enterpriseItemClass&&
   dto.enterpriseItemClass!=='FOOTWEAR'&&
   !user.roles.includes('SUPER_ADMIN')
  ){
   throw new BadRequestException(
    'HQ authorization required for enterprise item classification'
   );
  }

  return this.db.product.create({
   data:dto
  });
 }
 @Post('variants') @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER') createVariant(@Body() dto:VariantDto){return this.db.productVariant.create({data:dto});}
 @Patch('products/:id')
 @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER')
 async updateProduct(
  @Param('id') id:string,
  @Body() dto:UpdateProductDto
 ){
  const existing=await this.db.product.findUnique({where:{id}});
  if(!existing) throw new NotFoundException('Product not found');

  try {
   return await this.db.product.update({
    where:{id},
    data:dto,
    include:{category:true,brand:true,variants:true}
   });
  } catch(error) {
   this.handleCatalogError(error);
  }
 }

 @Patch('variants/:id')
 @Roles('SUPER_ADMIN','ECOMMERCE_MANAGER')
 async updateVariant(
  @Param('id') id:string,
  @Body() dto:UpdateVariantDto
 ){
  const existing=await this.db.productVariant.findUnique({
   where:{id}
  });
  if(!existing) throw new NotFoundException('Variant not found');

  try {
   return await this.db.productVariant.update({
    where:{id},
    data:dto
   });
  } catch(error) {
   this.handleCatalogError(error);
  }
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
