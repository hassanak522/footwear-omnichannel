import { BadRequestException, ConflictException, Controller, Get, Param, Post, Body, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Db } from './db';
import { assertLocation, CurrentUser, JwtAuthGuard, Principal, Roles, RolesGuard } from './auth';

@Controller('finance-guardrails')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN','BRANCH_MANAGER')
export class FinanceGuardrailsController {
  constructor(private readonly db:Db) {}

  // M54: controlled payment request endpoint. Legacy payment-request routes remain unaffected.
  // R11_E4D_PAYMENT_MAKER

  @Post('controlled-payment-request')
  @Roles('SUPER_ADMIN','FINANCE_OFFICER','FINANCE_MANAGER')
  async controlledPayment(@Body() body:{
    invoiceId:string; amount:number; reference:string; idempotencyKey:string; note:string
  },@CurrentUser() user:Principal) {
    if(!body.invoiceId||!Number.isFinite(body.amount)||body.amount<=0||
      !body.reference?.trim()||!body.idempotencyKey?.trim()||!body.note?.trim())
      throw new BadRequestException('Invoice, positive amount, reference, idempotency key and note required');
    if(
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.invoiceId)||
      body.amount>999999999999.99||
      Math.abs(body.amount*100-Math.round(body.amount*100))>0.0001||
      body.reference.trim().length>160||
      body.idempotencyKey.trim().length>160||
      body.note.trim().length<5||
      body.note.trim().length>500
    ){
      throw new BadRequestException(
        'Invalid invoice, payment amount, reference or supporting note'
      );
    }

    const amount=new Prisma.Decimal(body.amount.toFixed(2));
    if(amount.lte(0))throw new BadRequestException('Amount must be at least 0.01');
    try {
      return await this.db.$transaction(async tx=>{
        // Lock invoice row to serialize aggregate-cap checks for this endpoint.
        await tx.$queryRaw`SELECT id FROM "SupplierInvoice" WHERE id = ${body.invoiceId}::uuid FOR UPDATE`;
        const invoice=await tx.supplierInvoice.findUnique({where:{id:body.invoiceId}});
        if(!invoice)throw new BadRequestException('Invoice not found');
        if(await tx.procurementOrderExecution.findUnique({where:{orderId:invoice.purchaseOrderId},select:{id:true}}))throw new ConflictException('Use controlled procurement settlement; legacy invoice requires reconciliation');
        // Central financial preparation authority is
        // granted only to this controlled endpoint.

        if(!user.roles.some(role=>[
          'SUPER_ADMIN',
          'FINANCE_OFFICER',
          'FINANCE_MANAGER'
        ].includes(role))){
          assertLocation(user,invoice.warehouseId);
        }

        if(invoice.status!=='REVIEWED'){
          throw new BadRequestException(
            'Invoice must be reviewed'
          );
        }
        const existing=await tx.supplierPaymentRequest.aggregate({
          where:{invoiceId:invoice.id,status:{in:['PENDING','APPROVED']}},_sum:{amount:true}
        });
        const reserved=existing._sum.amount??new Prisma.Decimal(0);
        if(reserved.plus(amount).gt(invoice.totalAmount))
          throw new ConflictException('Pending and approved requests exceed invoice total');
        const request=await tx.supplierPaymentRequest.create({
          data:{
            invoiceId:invoice.id,
            warehouseId:invoice.warehouseId,
            amount,
            reference:body.reference.trim(),
            idempotencyKey:body.idempotencyKey.trim(),
            note:body.note.trim(),
            requestedById:user.id
          }
        });

        await tx.auditLog.create({
          data:{
            actorId:user.id,
            action:'SUPPLIER_PAYMENT_REQUEST_PREPARED',
            entityType:'SupplierPaymentRequest',
            entityId:request.id,
            after:{
              invoiceId:invoice.id,
              supplierId:invoice.supplierId,
              warehouseId:invoice.warehouseId,
              amount:amount.toFixed(2),
              reference:request.reference,
              note:request.note,
              status:'PENDING',
              paymentExecuted:false
            }
          }
        });

        return request;
      },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});
    }catch(e){
      if(e instanceof Prisma.PrismaClientKnownRequestError&&e.code==='P2002')
        throw new ConflictException('Duplicate payment request');
      throw e;
    }
  }

  // M55: lock a calendar period; overlapping periods prohibited by transaction + location lock.
  @Post('period-locks')
  @Roles('SUPER_ADMIN','FINANCE_MANAGER')
  async lockPeriod(@Body() body:{locationId:string;periodStart:string;periodEnd:string;reason:string},
    @CurrentUser() user:Principal) {
    if(!body.locationId||!body.reason?.trim())throw new BadRequestException('Location and reason required');
    if(
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.locationId)||
      body.reason.trim().length<10||
      body.reason.trim().length>500
    ){
      throw new BadRequestException(
        'Valid location and documented locking reason required'
      );
    }

    const location=await this.db.location.findUnique({
      where:{id:body.locationId}
    });

    if(!location){
      throw new BadRequestException('Location not found');
    }

    const start=new Date(body.periodStart),end=new Date(body.periodEnd);

    if(end>new Date()){
      throw new BadRequestException(
        'Future financial periods cannot be locked'
      );
    }
    if(Number.isNaN(start.getTime())||Number.isNaN(end.getTime())||start>=end)
      throw new BadRequestException('Valid periodStart < periodEnd required');
    try{
      return await this.db.$transaction(async tx=>{
        // PostgreSQL advisory lock scoped to the location prevents concurrent overlapping inserts here.
                // R10_3D24_48D3F_PERIOD_LOCK_ORDER

        await tx.$executeRaw`
          LOCK TABLE "FinancePeriodLock"
          IN SHARE ROW EXCLUSIVE MODE
        `;

        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${body.locationId}))`;
        const overlap=await tx.financePeriodLock.findFirst({where:{
          locationId:body.locationId,periodStart:{lt:end},periodEnd:{gt:start}
        }});
        if(overlap)throw new ConflictException('Period overlaps existing lock');

        // R12_F5C_APPROVED_CLOSING_REVIEW

        const approved=await tx.$queryRaw<Array<{id:string}>>`
          SELECT c.id
          FROM "R12FinanceCompletionCase" c
          JOIN "R12FinanceCompletionDecision" d
            ON d."caseId"=c.id
            AND d.decision='ACCEPTED'
          WHERE c.kind='CLOSING_REVIEW'
            AND c."locationId"=${body.locationId}::uuid
            AND c."periodStart"::timestamp=${start}
            AND c."periodEnd"::timestamp=${end}
            AND d."decidedById"=${user.id}::uuid
            AND c."preparedById"<>${user.id}::uuid
          LIMIT 1
        `;

        if(!approved.length){
          throw new ConflictException(
            'Independent accepted closing review required for this exact period'
          );
        }

        const record=await tx.financePeriodLock.create({data:{
          locationId:body.locationId,periodStart:start,periodEnd:end,
          reason:body.reason.trim(),lockedById:user.id
        }});

        await tx.auditLog.create({
          data:{
            actorId:user.id,
            action:'FINANCE_PERIOD_LOCK_CREATED',
            entityType:'FinancePeriodLock',
            entityId:record.id,
            after:{
              locationId:body.locationId,
              periodStart:start.toISOString(),
              periodEnd:end.toISOString(),
              reason:body.reason.trim(),
              fullAccountingClose:false
            }
          }
        });

        return record;
      });
    }catch(e){
      if(e instanceof Prisma.PrismaClientKnownRequestError&&e.code==='P2002')
        throw new ConflictException('Period lock already exists');
      throw e;
    }
  }

  @Get('period-locks')
  @Roles('SUPER_ADMIN','BRANCH_MANAGER','FINANCE_OFFICER','FINANCE_MANAGER')
  async periodLocks(@Query('locationId') locationId:string,@CurrentUser() user:Principal){
    if(typeof locationId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(locationId))throw new BadRequestException('Valid single location UUID required');

    if(!user.roles.some(role=>[
      'SUPER_ADMIN','FINANCE_OFFICER','FINANCE_MANAGER'
    ].includes(role))){
      assertLocation(user,locationId);
    }
    return this.db.financePeriodLock.findMany({
      where:{locationId},orderBy:{periodStart:'desc'},take:100
    });
  }

  // M56: aligned date rollup; snapshots are manually supplied, not audited.
  @Get('hq-period-report')
  async report(@Query('locationIds') locationIds:string,@Query('snapshotDate') snapshotDate:string,
    @CurrentUser() user:Principal){
    const ids=[...new Set((locationIds||'').split(',').map(s=>s.trim()).filter(Boolean))];
    if(!ids.length||ids.length>25||ids.some(id=>!/^[0-9a-fA-F-]{36}$/.test(id)))
      throw new BadRequestException('Provide 1–25 location UUIDs');
    ids.forEach(id=>assertLocation(user,id));
    const date=new Date(snapshotDate);
    if(!snapshotDate||Number.isNaN(date.getTime()))
      throw new BadRequestException('Valid snapshotDate required');
    const rows=await this.db.financeSnapshot.findMany({
      where:{locationId:{in:ids},snapshotDate:date},take:26
    });
    const keys=['cashSales','receivables','payables','estimatedStockValue'] as const;
    const totals={} as Record<string,string>;
    for(const key of keys)totals[key]=rows.reduce(
      (sum,row)=>sum.plus(row[key]),new Prisma.Decimal(0)
    ).toString();
    const present=new Set(rows.map(r=>r.locationId));
    return {snapshotDate:date.toISOString(),currency:'PKR',
      requestedLocations:ids.length,reportedLocations:rows.length,
      missingLocationIds:ids.filter(id=>!present.has(id)),totals,rows,
      complete:rows.length===ids.length,
      warning:'Management-entered snapshot totals only. No intercompany eliminations, ledger verification or audited P&L.'};
  }
}
