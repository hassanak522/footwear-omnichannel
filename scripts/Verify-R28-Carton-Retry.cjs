const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const apiRequire = createRequire(
  path.join(root,'apps/api/package.json')
);

apiRequire('reflect-metadata');

const {Prisma} = apiRequire('@prisma/client');

function load(name) {
  const candidates = [
    path.join(root,'apps/api/dist',name+'.js'),
    path.join(root,'apps/api/dist/src',name+'.js')
  ];

  const file = candidates.find(p=>fs.existsSync(p));

  assert.ok(file,'Compiled module missing: '+name);

  return require(file);
}

const {ProcurementController} = load('procurement');
const {WholesaleController} = load('wholesale');
const {parseCartonPlan} = load('procurement-cartons');
const {parseWholesalePacking} = load('wholesale-packing');

const ids = Array.from({length:12},(_,i)=>
  '00000000-0000-4000-8000-'+
  String(i+1).padStart(12,'0')
);

const user = {
  id:ids[0],
  email:'qa@example.invalid',
  roles:['SUPER_ADMIN'],
  locations:[]
};

const lines = [
  {variantId:ids[4],quantity:2},
  {variantId:ids[5],quantity:3},
  {variantId:ids[6],quantity:3},
  {variantId:ids[7],quantity:2}
];

const packing = {
  groups:[
    {
      kind:'TEMPLATE',
      assortmentId:ids[8],
      expectedVersion:1,
      packQuantity:1
    },
    {
      kind:'CUSTOM',
      productId:ids[9],
      name:'Custom three-pair carton',
      packQuantity:1,
      lines:[
        {variantId:ids[4],quantityPerCarton:1},
        {variantId:ids[6],quantityPerCarton:2}
      ]
    }
  ],
  loose:[
    {variantId:ids[5],quantity:1}
  ]
};

function reordered(value) {
  if(Array.isArray(value)) {
    return value.map(reordered);
  }

  if(value!==null&&typeof value==='object') {
    return Object.fromEntries(
      Object.keys(value).reverse().map(key=>[
        key,reordered(value[key])
      ])
    );
  }

  return value;
}

const conflict = error=>error?.getStatus?.()===409;

function procurementFixture(withCartons=true) {
  const body = {
    requestId:ids[1],
    requestingLocationId:ids[2],
    destinationLocationId:ids[2],
    purpose:'RETAIL_MERCHANDISE',
    reason:'QA request retry verification',
    lines:lines.map(line=>({
      ...line,
      estimatedUnitCost:'1000.00'
    })),
    ...(withCartons?{
      cartonPlan:structuredClone(packing)
    }:{})
  };

  const previous = {
    id:ids[10],
    requestId:body.requestId,
    requestedById:user.id,
    requestingLocationId:body.requestingLocationId,
    destinationLocationId:body.destinationLocationId,
    supplierId:null,
    purpose:body.purpose,
    reason:body.reason,
    requiredBy:null,
    status:'DRAFT',
    lines:body.lines.map(line=>({
      ...line,
      estimatedUnitCost:new Prisma.Decimal(
        line.estimatedUnitCost
      )
    }))
  };

  const input = withCartons
    ?parseCartonPlan(body.cartonPlan)
    :null;

  if(input) {
    assert.notEqual(
      JSON.stringify(input),
      JSON.stringify(reordered(input)),
      'Regression fixture must reproduce key-order difference'
    );
  }

  const storedPlan = input?reordered({
    schemaVersion:1,
    input,
    groups:packing.groups,
    loose:packing.loose
  }):null;

  const tx = {
    $executeRaw:async()=>0,

    procurementRequisition:{
      findUnique:async()=>previous,
      create:async()=>{
        throw Error('Unexpected duplicate requisition insertion');
      }
    },

    auditLog:{
      findMany:async()=>storedPlan?[
        {entityId:previous.id,after:storedPlan}
      ]:[]
    }
  };

  return {
    body,
    previous,
    controller:new ProcurementController({
      $transaction:async fn=>fn(tx)
    })
  };
}

function wholesaleFixture(withCartons=true) {
  const body = {
    requestId:ids[1],
    customerId:ids[3],
    warehouseId:ids[2],
    status:'DRAFT',
    notes:'QA wholesale retry verification',
    lines:structuredClone(lines),
    ...(withCartons?{
      packing:structuredClone(packing)
    }:{})
  };

  const previous = {
    id:ids[11],
    requestId:body.requestId,
    createdById:user.id,
    customerId:body.customerId,
    warehouseId:body.warehouseId,
    status:body.status,
    notes:body.notes,
    lines:structuredClone(lines)
  };

  const request = withCartons
    ?parseWholesalePacking(body.packing,body.lines)
    :null;

  if(request) {
    assert.notEqual(
      JSON.stringify(request),
      JSON.stringify(reordered(request)),
      'Regression fixture must reproduce key-order difference'
    );
  }

  const storedPacking = request?reordered({
    schemaVersion:1,
    request,
    plan:{
      groups:packing.groups,
      loose:packing.loose
    },
    pricing:{total:'15000.00'}
  }):null;

  const tx = {
    location:{
      findUnique:async()=>({
        id:body.warehouseId,
        active:true,
        type:'WAREHOUSE'
      })
    },

    wholesaleOrder:{
      findUnique:async()=>previous,
      create:async()=>{
        throw Error('Unexpected duplicate wholesale insertion');
      }
    },

    auditLog:{
      findMany:async()=>storedPacking?[
        {after:storedPacking}
      ]:[]
    }
  };

  return {
    body,
    previous,
    controller:new WholesaleController({
      $transaction:async fn=>fn(tx)
    })
  };
}

test('Procurement: identical JSONB carton retry returns original draft',async()=>{
  const f=procurementFixture();

  const result=await f.controller.createRequisition(
    f.body,user
  );

  assert.equal(result.id,f.previous.id);
});

test('Procurement: different carton quantity remains rejected',async()=>{
  const f=procurementFixture();

  f.body.cartonPlan.groups[0].packQuantity=2;

  await assert.rejects(
    f.controller.createRequisition(f.body,user),
    conflict
  );
});

test('Procurement: changed SKU quantity remains rejected',async()=>{
  const f=procurementFixture();

  f.body.lines[0].quantity++;

  await assert.rejects(
    f.controller.createRequisition(f.body,user),
    conflict
  );
});

test('Procurement: changed commercial reason remains rejected',async()=>{
  const f=procurementFixture();

  f.body.reason='Different request reason';

  await assert.rejects(
    f.controller.createRequisition(f.body,user),
    conflict
  );
});

test('Procurement: ordinary individual SKU retry remains supported',async()=>{
  const f=procurementFixture(false);

  const result=await f.controller.createRequisition(
    f.body,user
  );

  assert.equal(result.id,f.previous.id);
});

test('Wholesale: identical JSONB packing retry returns original draft',async()=>{
  const f=wholesaleFixture();

  const result=await f.controller.createOrder(
    f.body,user
  );

  assert.equal(result.id,f.previous.id);
});

test('Wholesale: changed carton version remains rejected',async()=>{
  const f=wholesaleFixture();

  f.body.packing.groups[0].expectedVersion=2;

  await assert.rejects(
    f.controller.createOrder(f.body,user),
    conflict
  );
});

test('Wholesale: changed custom carton composition remains rejected',async()=>{
  const f=wholesaleFixture();

  f.body.packing.groups[1].lines[0].quantityPerCarton=2;

  await assert.rejects(
    f.controller.createOrder(f.body,user),
    conflict
  );
});

test('Wholesale: changed order notes remain rejected',async()=>{
  const f=wholesaleFixture();

  f.body.notes='Different order notes';

  await assert.rejects(
    f.controller.createOrder(f.body,user),
    conflict
  );
});

test('Wholesale: changed individual SKU quantity remains rejected',async()=>{
  const f=wholesaleFixture();

  f.body.lines[0].quantity++;

  await assert.rejects(
    f.controller.createOrder(f.body,user),
    conflict
  );
});

test('Wholesale: ordinary individual SKU retry remains supported',async()=>{
  const f=wholesaleFixture(false);

  const result=await f.controller.createOrder(
    f.body,user
  );

  assert.equal(result.id,f.previous.id);
});

test('Wholesale: cancelled draft cannot be replayed as active draft',async()=>{
  const f=wholesaleFixture();

  f.previous.status='CANCELLED';

  await assert.rejects(
    f.controller.createOrder(f.body,user),
    conflict
  );
});
