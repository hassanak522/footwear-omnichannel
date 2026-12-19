// Native Node 24 test runner; no database connection, no Jest module loader.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const path=require('node:path');
const fs=require('node:fs');
const root=path.resolve(__dirname,'..');
const apiRequire=createRequire(path.join(root,'apps/api/package.json'));
const {Prisma}=apiRequire('@prisma/client');
const candidates=['apps/api/dist/catalog.js','apps/api/dist/src/catalog.js'];
const compiled=candidates.map(p=>path.join(root,p)).find(p=>fs.existsSync(p));
assert.ok(compiled,'API compilation output missing');
const {CatalogController}=require(compiled);
const actor={id:'actor-1',email:'test@example.invalid',roles:['SUPER_ADMIN'],locations:[]};
const product={id:'product-1',active:true};
const variant={id:'variant-1',productId:product.id,sku:'SKU-1',barcode:'123456789012',size:'42',color:'Black',active:true,product:{active:true}};
function fixture(){
 const audit=[],updates=[];
 const zero={count:async()=>0};
 const tx={
  $executeRaw:async()=>0,$queryRaw:async()=>[{found:false}],
  product:{findUnique:async()=>({...product}),update:async ({where,data})=>{updates.push(where);return {...product,...data};}},
  productVariant:{findUnique:async()=>({...variant}),findMany:async()=>[],count:async()=>0,update:async ({where,data})=>{updates.push(where);return {...variant,...data};}},
  auditLog:{create:async ({data})=>audit.push(data)},
  enterpriseAssortmentLine:zero,stockBalance:zero,stockTransferItem:zero,wholesaleOrderLine:zero,purchaseOrderLine:zero,procurementRequisitionLine:zero,procurementRateContractLine:zero,replenishmentRequest:zero,stockCountLine:zero,stockMovement:{count:async()=>0}
 };
 return {tx,audit,updates,controller:new CatalogController({$transaction:async fn=>fn(tx)})};
}
const status=n=>error=>error?.getStatus?.()===n;
test('product update preserves ID and records actor',async()=>{
 const f=fixture();const x=await f.controller.updateProduct(product.id,{title:'Updated'},actor);
 assert.equal(x.id,product.id);assert.equal(f.audit[0].actorId,actor.id);assert.equal(f.audit[0].action,'CATALOG_PRODUCT_UPDATED');
});
test('variant update preserves ID and records actor',async()=>{
 const f=fixture();const x=await f.controller.updateVariant(variant.id,{price:2500},actor);
 assert.equal(x.id,variant.id);assert.equal(f.audit[0].actorId,actor.id);assert.equal(f.audit[0].action,'CATALOG_VARIANT_UPDATED');
});
test('missing product',async()=>{const f=fixture();f.tx.product.findUnique=async()=>null;await assert.rejects(f.controller.updateProduct('missing',{title:'Test'},actor),status(404));assert.equal(f.updates.length,0);});
test('missing variant',async()=>{const f=fixture();f.tx.productVariant.findUnique=async()=>null;await assert.rejects(f.controller.updateVariant('missing',{price:100},actor),status(404));});
test('unique constraint',async()=>{const f=fixture();f.tx.productVariant.update=async()=>{throw new Prisma.PrismaClientKnownRequestError('Duplicate',{code:'P2002',clientVersion:'6.19.0'});};await assert.rejects(f.controller.updateVariant(variant.id,{sku:'DUPLICATE'},actor),status(409));});
test('foreign key constraint',async()=>{const f=fixture();f.tx.product.update=async()=>{throw new Prisma.PrismaClientKnownRequestError('FK',{code:'P2003',clientVersion:'6.19.0'});};await assert.rejects(f.controller.updateProduct(product.id,{categoryId:'00000000-0000-4000-8000-000000000001'},actor),status(400));});
test('unexpected failure propagates',async()=>{const f=fixture();f.tx.productVariant.update=async()=>{throw Error('Unexpected DB failure');};await assert.rejects(f.controller.updateVariant(variant.id,{price:200},actor),/Unexpected DB failure/);});
test('existing stock history protects SKU identity',async()=>{const f=fixture();f.tx.stockMovement.count=async()=>1;await assert.rejects(f.controller.updateVariant(variant.id,{sku:'NEW'},actor),status(409));assert.equal(f.updates.length,0);});
test('active variants prevent product retirement',async()=>{const f=fixture();f.tx.productVariant.count=async()=>1;await assert.rejects(f.controller.updateProduct(product.id,{active:false},actor),status(409));assert.equal(f.updates.length,0);});
const ts=apiRequire('typescript');
const routeSource=fs.readFileSync(path.join(root,'apps/web/app/api/v1/[...path]/restored-access.ts'),'utf8');
const routeModule={exports:{}};
const code=ts.transpileModule(routeSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
new Function('module','exports',code)(routeModule,routeModule.exports);
const {restoredAccess}=routeModule.exports;
test('six audited proxy routes are restored, other methods and sensitive paths stay denied',()=>{
 const get=['enterprise-search','retail-finance/supplier-invoices','cash-reconciliation/finance/variances','customer-finance/refunds','customer-finance/promotions','finance-guardrails/period-locks'];
 for(const p of get)assert.ok(restoredAccess('GET',p.split('/')),p);
 const id='489bd54a-40de-42c7-ae41-99d196ab9cd4';
 assert.ok(restoredAccess('POST',['customer-finance','refunds',id,'approve']));
 assert.ok(restoredAccess('PATCH',['retail-finance','supplier-invoices',id,'review']));
 for(const [method,p] of [['POST','enterprise-search'],['POST','auth/login'],['POST','finance-controls-v2/stage-invoice/'+id],['GET','customer-finance/refunds/'+id],['PATCH','retail-finance/supplier-invoices/invalid/review'],['DELETE','finance-guardrails/period-locks']])assert.equal(restoredAccess(method,p.split('/')),false,p);
});
