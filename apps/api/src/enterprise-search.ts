import {
 BadRequestException,
 Controller,
 ForbiddenException,
 HttpException,
 Get,
 Header,
 Query,
 UseGuards
} from '@nestjs/common';

import {Db} from './db';

import {
 CurrentUser,
 JwtAuthGuard,
 Principal,
 Roles,
 RolesGuard
} from './auth';

type SearchResult={
 id:string;
 category:string;
 title:string;
 subtitle:string;
 tab:string;
 href?:string;
 details:Record<string,unknown>;
};

@Controller('enterprise-search')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','WAREHOUSE_MANAGER','BRANCH_MANAGER')
export class EnterpriseSearchController {

 private readonly searchLimits=new Map<
  string,
  {started:number;count:number}
 >();

 private activeSearches=0;

 private enforceSearchLimit(userId:string){

  const now=Date.now();
  const duration=60000;

  for(const [key,value] of this.searchLimits){

   if(now-value.started>=duration){
    this.searchLimits.delete(key);
   }

  }

  const current=this.searchLimits.get(userId);

  if(current){

   if(current.count>=30){

    throw new HttpException(
     'Search limit reached. Please retry shortly.',
     429
    );

   }

   current.count++;

  }else{

   if(this.searchLimits.size>=5000){

    throw new HttpException(
     'Search capacity temporarily reached.',
     429
    );

   }

   this.searchLimits.set(userId,{
    started:now,
    count:1
   });

  }

 }

 constructor(private readonly db:Db){}

 @Get()
 @Header('Cache-Control','no-store')
 async search(
  @CurrentUser() user:Principal,
  @Query('q') query:string
 ){

  // R15D3B_SCOPED_SEARCH

  const excluded=user.roles.some(role=>[
   'EMPLOYEE',
   'FINANCE_MANAGER',
   'FINANCE_OFFICER'
  ].includes(role));

  const hq=user.roles.includes('SUPER_ADMIN');

  const warehouse=user.roles.includes(
   'WAREHOUSE_MANAGER'
  );

  const branch=user.roles.includes(
   'BRANCH_MANAGER'
  );

  if(excluded||(!hq&&!warehouse&&!branch)){
   throw new ForbiddenException();
  }

  const locations=Array.isArray(user.locations)
   ?user.locations
   :[];

  if(!hq&&!locations.length){
   throw new ForbiddenException(
    'No assigned operational locations'
   );
  }

  const canPurchase=hq||warehouse;
  const canSearchSales=hq||branch;

  const locationScope=hq
   ?{}
   :{locationId:{in:locations}};

  const purchaseScope=hq
   ?{}
   :{warehouseId:{in:locations}};

  const transferScope=hq
   ?{}
   :{
    OR:[
     {sourceId:{in:locations}},
     {destinationId:{in:locations}}
    ]
   };

  if(typeof query!=='string'){
   throw new BadRequestException('Search text is required');
  }

  const term=query.trim();

  if(term.length<3||term.length>80){
   throw new BadRequestException(
    'Search text must contain 3-80 characters'
   );
  }

  if(/[%_\\]/.test(term)){
   throw new BadRequestException(
    'Wildcard characters are not supported'
   );
  }

  const match={
   contains:term,
   mode:'insensitive' as const
  };

  const exact={
   equals:term,
   mode:'insensitive' as const
  };

  this.enforceSearchLimit(user.id);

  if(this.activeSearches>=8){

   throw new HttpException(
    'Search is temporarily busy.',
    429
   );

  }

  const limit=8;

  this.activeSearches++;

  try{

  const [
   variants,
   products,
   suppliers,
   orders,
   transfers,
   counts,
   employees,
   sales,
   journals
  ]=await this.db.$transaction([

   this.db.productVariant.findMany({
    where:{...(hq?{}:{id:{in:[]}}),
     OR:[
      {sku:match},
      {barcode:match},
      {product:{title:match}}
     ]
    },
    select:{
     id:true,
     sku:true,
     barcode:true,
     size:true,
     color:true,
     active:true,
     product:{select:{title:true}}
    },
    orderBy:{sku:'asc'},
    take:limit
   }),

   this.db.product.findMany({
    where:{...(hq?{}:{id:{in:[]}}),title:match},
    select:{
     id:true,
     title:true,
     active:true,
     enterpriseItemClass:true
    },
    orderBy:{title:'asc'},
    take:limit
   }),

   this.db.supplier.findMany({
    where:{
     ...(!canPurchase?{id:{in:[]}}:{}),
     OR:[
      {name:match},
      {code:match}
     ]
    },
    select:{
     id:true,
     name:true,
     code:true,
     active:true
    },
    orderBy:{name:'asc'},
    take:limit
   }),

   this.db.purchaseOrder.findMany({
    where:{
     ...purchaseScope,
     reference:match,
     ...(!canPurchase?{id:{in:[]}}:{})
    },
    select:{
     id:true,
     reference:true,
     status:true,
     warehouseId:true,
     createdAt:true
    },
    orderBy:{createdAt:'desc'},
    take:limit
   }),

   this.db.stockTransfer.findMany({
    where:{
     ...transferScope,
     transferNumber:match
    },
    select:{
     id:true,
     transferNumber:true,
     status:true,
     sourceId:true,
     destinationId:true,
     createdAt:true
    },
    orderBy:{createdAt:'desc'},
    take:limit
   }),

   this.db.stockCount.findMany({
    where:{
     ...locationScope,
     reference:match
    },
    select:{
     id:true,
     reference:true,
     status:true,
     locationId:true,
     createdAt:true
    },
    orderBy:{createdAt:'desc'},
    take:limit
   }),

   this.db.hrEmployee.findMany({
    where:{
     ...(!hq?{id:{in:[]}}:{}),
     OR:[
      {employeeNumber:match},
      {fullName:match}
     ]
    },
    select:{
     id:true,
     employeeNumber:true,
     fullName:true,
     status:true,
     locationId:true
    },
    orderBy:{employeeNumber:'asc'},
    take:limit
   }),

   this.db.posSale.findMany({
    where:{
     ...locationScope,
     localSaleId:exact,
     ...(!canSearchSales?{id:{in:[]}}:{})
    },
    select:{
     id:true,
     localSaleId:true,
     status:true,
     locationId:true,
     soldAt:true
    },
    orderBy:{soldAt:'desc'},
    take:limit
   }),

   this.db.financeJournal.findMany({
    where:{
     externalKey:exact,
     ...(!hq?{id:{in:[]}}:{})
    },
    select:{
     id:true,
     externalKey:true,
     sourceType:true,
     status:true,
     locationId:true,
     createdAt:true
    },
    orderBy:{createdAt:'desc'},
    take:limit
   })

  ]);

  const results:SearchResult[]=[];

  for(const row of variants){

   results.push({
    id:'server-variant:'+row.id,
    category:'Product variant',
    title:row.product.title,
    subtitle:row.sku+' / '+row.barcode,
    tab:'Catalog',
    details:{
     sku:row.sku,
     barcode:row.barcode,
     size:row.size,
     color:row.color,
     status:row.active?'ACTIVE':'INACTIVE'
    }
   });

  }

  for(const row of products){

   results.push({
    id:'server-product:'+row.id,
    category:'Product',
    title:row.title,
    subtitle:row.enterpriseItemClass,
    tab:'Catalog',
    details:{
     title:row.title,
     type:row.enterpriseItemClass,
     status:row.active?'ACTIVE':'INACTIVE'
    }
   });

  }

  for(const row of suppliers){

   results.push({
    id:'server-supplier:'+row.id,
    category:'Supplier',
    title:row.name,
    subtitle:row.code,
    tab:'Purchasing',
    details:{
     code:row.code,
     name:row.name,
     status:row.active?'ACTIVE':'INACTIVE'
    }
   });

  }

  for(const row of orders){

   results.push({
    id:'server-po:'+row.id,
    category:'Purchase order',
    title:row.reference,
    subtitle:row.status,
    tab:'Purchasing',
    details:{
     reference:row.reference,
     status:row.status,
     locationId:row.warehouseId,
     createdAt:row.createdAt.toISOString()
    }
   });

  }

  for(const row of transfers){

   results.push({
    id:'server-transfer:'+row.id,
    category:'Stock transfer',
    title:row.transferNumber,
    subtitle:row.status,
    tab:'Transfers',
    details:{
     transferNumber:row.transferNumber,
     status:row.status,
     sourceId:row.sourceId,
     destinationId:row.destinationId,
     createdAt:row.createdAt.toISOString()
    }
   });

  }

  for(const row of counts){

   results.push({
    id:'server-count:'+row.id,
    category:'Stock count',
    title:row.reference,
    subtitle:row.status,
    tab:'Count history',
    details:{
     reference:row.reference,
     status:row.status,
     locationId:row.locationId,
     createdAt:row.createdAt.toISOString()
    }
   });

  }

  for(const row of employees){

   results.push({
    id:'server-employee:'+row.id,
    category:'Employee',
    title:row.fullName,
    subtitle:row.employeeNumber,
    tab:'Staff Management',
    href:'/admin/hr',
    details:{
     employeeNumber:row.employeeNumber,
     fullName:row.fullName,
     status:row.status,
     locationId:row.locationId
    }
   });

  }

  for(const row of sales){

   results.push({
    id:'server-sale:'+row.id,
    category:'POS sale',
    title:row.localSaleId,
    subtitle:row.status,
    tab:'Overview',
    href:'/retail-ops',
    details:{
     reference:row.localSaleId,
     status:row.status,
     locationId:row.locationId,
     soldAt:row.soldAt.toISOString()
    }
   });

  }

  for(const row of journals){

   results.push({
    id:'server-journal:'+row.id,
    category:'Finance journal',
    title:row.externalKey,
    subtitle:row.sourceType,
    tab:'Overview',
    href:'/admin/finance-workspace',
    details:{
     reference:row.externalKey,
     type:row.sourceType,
     status:row.status,
     locationId:row.locationId,
     createdAt:row.createdAt.toISOString()
    }
   });

  }

  const normalized=term.toLowerCase();

  results.sort((a,b)=>{

   const rank=(row:SearchResult)=>
    row.title.toLowerCase()===normalized||
    row.subtitle.toLowerCase()===normalized||
    Object.values(row.details).some(value=>
     typeof value==='string'&&
     value.toLowerCase()===normalized
    )?0:1;

   return rank(a)-rank(b);

  });

  return {
   results:results.slice(0,50),
   scope:hq?'HQ_DATABASE':'LOCATION_SCOPED_DATABASE',
   limited:true
  };

  }finally{

   this.activeSearches--;

  }

 }

}
