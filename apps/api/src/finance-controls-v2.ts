import { BadRequestException, ConflictException, GoneException, Controller, Get, Param, Post, Body, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Db } from './db';
import { assertLocation, CurrentUser, JwtAuthGuard, Principal, Roles, RolesGuard } from './auth';

@Controller('finance-controls-v2')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN','BRANCH_MANAGER')
export class FinanceControlsV2Controller {
  constructor(private readonly db: Db) {}

  // M48: stage a balanced posting for a reviewed supplier invoice.
  // Explicitly NOT a live general-ledger posting or supplier payment.
  @Post('stage-invoice/:invoiceId')
  async stageInvoice(@Param('invoiceId') invoiceId:string,
    @Body() body:{idempotencyKey:string;expenseAccountCode:string;payableAccountCode:string;memo:string},
    @CurrentUser() user:Principal) {
    if(!body.idempotencyKey?.trim()||!body.memo?.trim()||
       !/^[A-Za-z0-9_-]{2,32}$/.test(body.expenseAccountCode||'')||
       !/^[A-Za-z0-9_-]{2,32}$/.test(body.payableAccountCode||'')||
       body.expenseAccountCode===body.payableAccountCode)
      throw new BadRequestException(
        'Valid idempotency key, distinct account codes and memo required'
      );

    try {
      return await this.db.$transaction(async tx=>{
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(
            hashtext(${`supplier-invoice-posting:${invoiceId}`})
          )
        `;

        const invoice=await tx.supplierInvoice.findUnique({
          where:{id:invoiceId}
        });

        if(!invoice)
          throw new BadRequestException('Invoice not found');

        assertLocation(user,invoice.warehouseId);

        if(invoice.status!=='REVIEWED')
          throw new BadRequestException('Invoice must be reviewed');

        if(invoice.totalAmount.lte(0))
          throw new BadRequestException('Invoice amount must be positive');

        const periodLock=await tx.financePeriodLock.findFirst({
          where:{
            locationId:invoice.warehouseId,
            periodStart:{lte:invoice.invoiceDate},
            periodEnd:{gt:invoice.invoiceDate}
          }
        });

        if(periodLock)
          throw new ConflictException(
            'Invoice accounting period is locked'
          );

        return tx.financePostingBatch.create({
          data:{
            locationId:invoice.warehouseId,
            sourceType:'SUPPLIER_INVOICE',
            sourceId:invoice.id,
            idempotencyKey:body.idempotencyKey.trim(),
            memo:body.memo.trim(),
            createdById:user.id,
            lines:{
              create:[
                {
                  accountCode:body.expenseAccountCode,
                  debit:invoice.totalAmount,
                  credit:new Prisma.Decimal(0)
                },
                {
                  accountCode:body.payableAccountCode,
                  debit:new Prisma.Decimal(0),
                  credit:invoice.totalAmount
                }
              ]
            }
          },
          include:{lines:true}
        });
      });
    }catch(e){
      if(e instanceof Prisma.PrismaClientKnownRequestError&&e.code==='P2002')
        throw new ConflictException(
          'Invoice already staged or idempotency key already used'
        );
      throw e;
    }
  }

  // M49: approval workflow only. Approval does NOT record bank settlement.
  // M57: legacy endpoint retired; use controlled-payment-request.
  @Post('payment-requests')
  async requestPayment() {
    throw new GoneException('Use /api/v1/finance-guardrails/controlled-payment-request');
  }

  // R11_E4D_PAYMENT_CHECKER

  @Post('payment-requests/:id/decision')
  @Roles('SUPER_ADMIN','FINANCE_MANAGER')
  async decide(
    @Param('id') id:string,
    @Body() body:{decision:string;note:string},
    @CurrentUser() user:Principal
  ) {
    if(
       !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)||
       !['APPROVED','REJECTED'].includes(body.decision)||
       typeof body.note!=='string'||
       body.note.trim().length<5||
       body.note.trim().length>500
    )
      throw new BadRequestException(
        'APPROVED or REJECTED and a reason required'
      );

    return this.db.$transaction(async tx=>{

      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(
          hashtext(${`supplier-payment-decision:${id}`})
        )
      `;

      const req=await tx.supplierPaymentRequest.findUnique({
        where:{id}
      });

      if(!req)
        throw new BadRequestException(
          'Payment request not found'
        );

      if(!user.roles.includes('FINANCE_MANAGER')){
        assertLocation(user,req.warehouseId);
      }

      if(req.requestedById===user.id)
        throw new BadRequestException(
          'Self-approval is prohibited'
        );

      if(req.status!=='PENDING')
        throw new ConflictException(
          'Payment request already decided'
        );

      if(body.decision==='APPROVED'){

        await tx.$queryRaw`
          SELECT id FROM "SupplierInvoice"
          WHERE id=${req.invoiceId}::uuid
          FOR UPDATE
        `;

        const invoice=await tx.supplierInvoice.findUnique({
          where:{id:req.invoiceId}
        });

        if(
          !invoice||
          invoice.status!=='REVIEWED'||
          invoice.warehouseId!==req.warehouseId||
          req.amount.lte(0)
        ){
          throw new ConflictException(
            'Payment request invoice is no longer eligible'
          );
        }

        if(await tx.procurementOrderExecution.findUnique({where:{orderId:invoice.purchaseOrderId},select:{id:true}})){
          throw new ConflictException('Legacy invoice linked to a controlled purchase order requires reconciliation before payment approval');
        }

        const committed=await tx.supplierPaymentRequest.aggregate({
          where:{
            invoiceId:invoice.id,
            status:{in:['PENDING','APPROVED']}
          },
          _sum:{amount:true}
        });

        if(
          (committed._sum.amount??new Prisma.Decimal(0))
            .gt(invoice.totalAmount)
        ){
          throw new ConflictException(
            'Invoice payment commitments exceed invoice value'
          );
        }
      }

      const updated=await tx.supplierPaymentRequest.updateMany({
        where:{
          id,
          status:'PENDING'
        },
        data:{
          status:body.decision,
          reviewedById:user.id,
          reviewedAt:new Date()
        }
      });

      if(updated.count!==1)
        throw new ConflictException(
          'Payment request already decided'
        );

      await tx.auditLog.create({
        data:{
          actorId:user.id,
          action:'SUPPLIER_PAYMENT_REQUEST_'+body.decision,
          entityType:'SupplierPaymentRequest',
          entityId:id,
          before:{
            status:req.status,
            originalNote:req.note,
            requestedById:req.requestedById
          },
          after:{
            status:body.decision,
            decisionReason:body.note.trim(),
            reviewedById:user.id,
            invoiceId:req.invoiceId,
            warehouseId:req.warehouseId,
            amount:req.amount.toFixed(2),
            paymentExecuted:false
          }
        }
      });

      return tx.supplierPaymentRequest.findUniqueOrThrow({
        where:{id}
      });

    });
  }
  // M50: location-level HQ summaries of recorded snapshots and pending approvals.
  // This is NOT automated cross-location financial consolidation.
  @Get('hq-summary')
  async summary(@Query('locationId') locationId:string,@CurrentUser() user:Principal) {
    if(!locationId)throw new BadRequestException('locationId required');
    assertLocation(user,locationId);
    const [snapshots,pending,staged]=await Promise.all([
      this.db.financeSnapshot.findMany({where:{locationId},orderBy:{snapshotDate:'desc'},take:30}),
      this.db.supplierPaymentRequest.aggregate({where:{warehouseId:locationId,status:'PENDING'},
        _count:{_all:true},_sum:{amount:true}}),
      this.db.financePostingBatch.count({where:{locationId,status:'STAGED'}})
    ]);
    return {locationId,snapshots,pendingPaymentRequests:pending._count._all,
      pendingPaymentAmount:pending._sum.amount?.toString()??'0',stagedPostingBatches:staged,
      warning:'Snapshots are manually entered; staged postings are not general-ledger entries; approvals do not confirm bank payments.'};
  }
}
