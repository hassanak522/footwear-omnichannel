import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CatalogController } from './catalog';
import { Db } from './db';
import type { Principal } from './auth';

const actor:Principal={id:'actor-1',email:'test@example.invalid',roles:['SUPER_ADMIN'],locations:[]};
const variant={id:'variant-1',productId:'product-1',sku:'SKU-1',barcode:'123456789012',size:'42',color:'Black',active:true,product:{active:true}};

describe('R2-B2 Catalog editing', () => {
  let controller: CatalogController;
  let productFind: jest.Mock;
  let productUpdate: jest.Mock;
  let variantFind: jest.Mock;
  let variantUpdate: jest.Mock;
  let audit: jest.Mock;
  let stockHistory: jest.Mock;
  let activeVariants: jest.Mock;

  beforeEach(() => {
    productFind = jest.fn();
    productUpdate = jest.fn();
    variantFind = jest.fn();
    variantUpdate = jest.fn();

    audit=jest.fn();
    stockHistory=jest.fn().mockResolvedValue(0);
    activeVariants=jest.fn().mockResolvedValue(0);
    const zero={count:jest.fn().mockResolvedValue(0)};
    const tx = {
      $executeRaw:jest.fn().mockResolvedValue(0),
      $queryRaw:jest.fn().mockResolvedValue([{found:false}]),
      auditLog:{create:audit},
      enterpriseAssortmentLine:zero,stockBalance:zero,stockTransferItem:zero,
      wholesaleOrderLine:zero,purchaseOrderLine:zero,procurementRequisitionLine:zero,
      procurementRateContractLine:zero,replenishmentRequest:zero,stockCountLine:zero,
      stockMovement:{count:stockHistory},
      product: {
        findUnique: productFind,
        update: productUpdate,
      },
      productVariant: {
        findUnique: variantFind,
        update: variantUpdate,
        findMany:jest.fn().mockResolvedValue([]),
        count:activeVariants,
      },
    };
    const db = {$transaction:async (fn:(value:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as Db;

    controller = new CatalogController(db);
  });

  it('updates an existing product without replacing its ID', async () => {
    productFind.mockResolvedValue({ id: 'product-1',active:true });
    productUpdate.mockResolvedValue({
      id: 'product-1',
      title: 'Updated Product',
    });

    const result = await controller.updateProduct(
      'product-1',
      { title: 'Updated Product' },
      actor,
    );

    expect(result.id).toBe('product-1');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({actorId:actor.id,action:'CATALOG_PRODUCT_UPDATED'})}));
    expect(productUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'product-1' },
        data: { title: 'Updated Product' },
      }),
    );
  });

  it('rejects a missing product', async () => {
    productFind.mockResolvedValue(null);

    await expect(
      controller.updateProduct('missing', { title: 'Test' },actor),
    ).rejects.toThrow(NotFoundException);

    expect(productUpdate).not.toHaveBeenCalled();
  });

  it('updates a variant without changing its ID', async () => {
    variantFind.mockResolvedValue({...variant});
    variantUpdate.mockResolvedValue({
      id: 'variant-1',
      price: 2500,
    });

    const result = await controller.updateVariant(
      'variant-1',
      { price: 2500 },
      actor,
    );

    expect(result.id).toBe('variant-1');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({actorId:actor.id,action:'CATALOG_VARIANT_UPDATED'})}));
    expect(variantUpdate).toHaveBeenCalledWith({
      where: { id: 'variant-1' },
      data: { price: 2500 },
    });
  });

  it('rejects a missing variant', async () => {
    variantFind.mockResolvedValue(null);

    await expect(
      controller.updateVariant('missing', { price: 100 },actor),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects duplicate SKU or barcode constraints', async () => {
    variantFind.mockResolvedValue({...variant});

    variantUpdate.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed',
        { code: 'P2002', clientVersion: '6.19.0' },
      ),
    );

    await expect(
      controller.updateVariant('variant-1', { sku: 'DUPLICATE' },actor),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects invalid category or brand references', async () => {
    productFind.mockResolvedValue({ id: 'product-1',active:true });

    productUpdate.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError(
        'Foreign key constraint failed',
        { code: 'P2003', clientVersion: '6.19.0' },
      ),
    );

    await expect(
      controller.updateProduct('product-1', {
        categoryId: '00000000-0000-4000-8000-000000000001',
      },actor),
    ).rejects.toThrow(BadRequestException);
  });

  it('propagates unexpected database errors', async () => {
    variantFind.mockResolvedValue({...variant});
    variantUpdate.mockRejectedValue(new Error('Unexpected DB failure'));

    await expect(
      controller.updateVariant('variant-1', { price: 200 },actor),
    ).rejects.toThrow('Unexpected DB failure');
  });
  it('rejects a historical SKU identity change',async()=>{
    variantFind.mockResolvedValue({...variant});
    stockHistory.mockResolvedValue(1);
    await expect(controller.updateVariant('variant-1',{sku:'NEW'},actor)).rejects.toThrow(ConflictException);
    expect(variantUpdate).not.toHaveBeenCalled();
  });

  it('rejects deactivation while variants are active',async()=>{
    productFind.mockResolvedValue({id:'product-1',active:true});
    activeVariants.mockResolvedValue(1);
    await expect(controller.updateProduct('product-1',{active:false},actor)).rejects.toThrow(ConflictException);
    expect(productUpdate).not.toHaveBeenCalled();
  });
});
