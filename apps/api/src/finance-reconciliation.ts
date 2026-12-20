import { assertFinanceReadLocation } from './finance-read-access';
// R11_E4B_FINANCE_READ_ACCESS
import { BadRequestException, ConflictException, Controller, Get, Post, Body, Param, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Db } from './db';
import { assertLocation, CurrentUser, JwtAuthGuard, Principal, Roles, RolesGuard } from './auth';

@Controller('finance-reconciliation')
@UseGuards(JwtAuthGuard,RolesGuard)
@Roles('SUPER_ADMIN','BRANCH_MANAGER')
export class FinanceReconciliationController {
  constructor(private readonly db:Db) {}


  // R11_E4D_SUPPLIER_BALANCE_REGISTER

  @Get('recognized-payables-summary')
  @Roles('SUPER_ADMIN','FINANCE_OFFICER','FINANCE_MANAGER')
  async recognizedPayablesSummary(){

   const [row]=await this.db.$queryRaw<{
    documents:string;
    invalid:string;
    outstanding:string
   }[]>`
    SELECT
     COUNT(*)::text AS documents,
     COUNT(*) FILTER (
      WHERE "outstandingPayable"<0
      OR "outstandingPayable" IS NULL
     )::text AS invalid,
     COALESCE(SUM("outstandingPayable"),0)::text AS outstanding
    FROM "R12F5DPayableRegister"
   `;

   return {
    documents:row.documents,
    invalid:row.invalid,
    outstanding:row.invalid==='0'?row.outstanding:null,
    basis:'RECOGNIZED_SUPPLIER_AND_LANDED_COST_PAYABLES'
   };
  }

  @Get('supplier-balances')
  @Roles('SUPER_ADMIN','FINANCE_OFFICER','FINANCE_MANAGER')
  async supplierBalances(
    @Query('supplierId') supplierId:string,
    @Query('warehouseId') warehouseId:string,
    @CurrentUser() user:Principal
  ){

    const validId=(value:string)=>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

    if(
      (supplierId&&!validId(supplierId))||
      (warehouseId&&!validId(warehouseId))
    ){
      throw new BadRequestException(
        'Invalid supplier or warehouse identifier'
      );
    }

    return this.db.$transaction(async tx=>{

      const invoices=await tx.supplierInvoice.findMany({
        where:{
          status:'REVIEWED',
          ...(supplierId?{supplierId}:{}),
          ...(warehouseId?{warehouseId}:{})
        },
        orderBy:{invoiceDate:'desc'},
        take:5001
      });

      if(invoices.length>5000){
        throw new BadRequestException(
          'Select a supplier or warehouse to reduce report size'
        );
      }

      const invoiceIds=invoices.map(row=>row.id);

      const supplierIds=Array.from(
        new Set(invoices.map(row=>row.supplierId))
      );

      const [suppliers,requests,settlements]=await Promise.all([

        tx.supplier.findMany({
          where:{id:{in:supplierIds}},
          select:{id:true,code:true,name:true}
        }),

        tx.supplierPaymentRequest.findMany({
          where:{invoiceId:{in:invoiceIds}},
          orderBy:{createdAt:'desc'},
          take:20001
        }),

        tx.supplierPaymentSettlement.findMany({
          where:{invoiceId:{in:invoiceIds}},
          orderBy:{settledAt:'desc'},
          take:20001
        })

      ]);

      if(requests.length>20000||settlements.length>20000){
        throw new BadRequestException(
          'Payment history exceeds report capacity; narrow the filters'
        );
      }

      const zero=()=>new Prisma.Decimal(0);

      const supplierMap=new Map(
        suppliers.map(row=>[row.id,row])
      );

      const requestsByInvoice=new Map<
        string,typeof requests
      >();

      const settlementsByInvoice=new Map<
        string,typeof settlements
      >();

      for(const request of requests){
        const rows=requestsByInvoice.get(
          request.invoiceId
        )??[];

        rows.push(request);

        requestsByInvoice.set(
          request.invoiceId,rows
        );
      }

      for(const settlement of settlements){
        const rows=settlementsByInvoice.get(
          settlement.invoiceId
        )??[];

        rows.push(settlement);

        settlementsByInvoice.set(
          settlement.invoiceId,rows
        );
      }

      const totals={
        invoiced:zero(),
        recordedSettlements:zero(),
        outstanding:zero(),
        pendingRequests:zero(),
        approvedUnsettled:zero(),
        uncommitted:zero()
      };

      const grouped=new Map<string,{
        supplierId:string;
        supplierName:string;
        invoices:number;
        invoiced:Prisma.Decimal;
        recordedSettlements:Prisma.Decimal;
        outstanding:Prisma.Decimal;
        pendingRequests:Prisma.Decimal;
        approvedUnsettled:Prisma.Decimal;
        uncommitted:Prisma.Decimal;
      }>();

      const rows=invoices.map(invoice=>{

        const invoiceRequests=
          requestsByInvoice.get(invoice.id)??[];

        const invoiceSettlements=
          settlementsByInvoice.get(invoice.id)??[];

        const requestMap=new Map(
          invoiceRequests.map(row=>[row.id,row])
        );

        const settledRequestIds=new Set<string>();

        const issues:string[]=[];

        let recorded=zero();
        let pending=zero();
        let approved=zero();

        for(const settlement of invoiceSettlements){

          recorded=recorded.plus(settlement.amount);

          const request=requestMap.get(
            settlement.paymentRequestId
          );

          if(
            !request||
            request.status!=='APPROVED'||
            request.warehouseId!==invoice.warehouseId||
            settlement.warehouseId!==invoice.warehouseId||
            !request.amount.eq(settlement.amount)||
            settlement.amount.lte(0)||
            settledRequestIds.has(settlement.paymentRequestId)
          ){
            issues.push(
              'Invalid settlement linkage: '+settlement.id
            );
          }

          settledRequestIds.add(
            settlement.paymentRequestId
          );
        }

        for(const request of invoiceRequests){

          if(
            request.amount.lte(0)||
            request.warehouseId!==invoice.warehouseId
          ){
            issues.push(
              'Invalid payment request: '+request.id
            );
          }

          if(request.status==='PENDING'){
            pending=pending.plus(request.amount);
          }

          if(
            request.status==='APPROVED'&&
            !settledRequestIds.has(request.id)
          ){
            approved=approved.plus(request.amount);
          }
        }

        const outstanding=
          invoice.totalAmount.minus(recorded);

        const uncommitted=
          outstanding.minus(pending).minus(approved);

        if(
          invoice.totalAmount.lte(0)||
          outstanding.lt(0)||
          uncommitted.lt(0)
        ){
          issues.push(
            'Invoice balance or commitment integrity requires review'
          );
        }

        const supplier=supplierMap.get(invoice.supplierId);

        if(!supplier){
          issues.push('Supplier record missing');
        }

        const group=grouped.get(invoice.supplierId)??{
          supplierId:invoice.supplierId,
          supplierName:supplier?.name??'Unknown supplier',
          invoices:0,
          invoiced:zero(),
          recordedSettlements:zero(),
          outstanding:zero(),
          pendingRequests:zero(),
          approvedUnsettled:zero(),
          uncommitted:zero()
        };

        const amounts={
          invoiced:invoice.totalAmount,
          recordedSettlements:recorded,
          outstanding,
          pendingRequests:pending,
          approvedUnsettled:approved,
          uncommitted
        };

        for(const key of Object.keys(amounts) as
          Array<keyof typeof amounts>){

          totals[key]=totals[key].plus(amounts[key]);
          group[key]=group[key].plus(amounts[key]);
        }

        group.invoices++;

        grouped.set(invoice.supplierId,group);

        return {
          invoiceId:invoice.id,
          invoiceNumber:invoice.invoiceNumber,
          invoiceDate:invoice.invoiceDate,
          purchaseOrderId:invoice.purchaseOrderId,
          supplierId:invoice.supplierId,
          supplierName:group.supplierName,
          warehouseId:invoice.warehouseId,
          invoiced:invoice.totalAmount.toFixed(2),
          recordedSettlements:recorded.toFixed(2),
          outstanding:outstanding.toFixed(2),
          pendingRequests:pending.toFixed(2),
          approvedUnsettled:approved.toFixed(2),
          uncommitted:uncommitted.toFixed(2),
          integrityValid:issues.length===0,
          issues,
          requests:invoiceRequests.map(request=>({
            ...request,
            canDecide:
              issues.length===0&&
              request.status==='PENDING'&&
              request.requestedById!==user.id&&
              user.roles.some(role=>[
                'SUPER_ADMIN',
                'FINANCE_MANAGER'
              ].includes(role)),
            settlementRecorded:
              settledRequestIds.has(request.id),
            canRecordSettlement:
              issues.length===0&&
              request.status==='APPROVED'&&
              !settledRequestIds.has(request.id)&&
              request.requestedById!==user.id&&
              user.roles.some(role=>[
                'SUPER_ADMIN',
                'FINANCE_MANAGER'
              ].includes(role))
          })),
          settlements:invoiceSettlements
        };
      });

      const integrityIssues=rows.filter(
        row=>!row.integrityValid
      ).length;

      return {
        currency:'PKR',
        generatedAt:new Date().toISOString(),
        basis:'REVIEWED_SUPPLIER_INVOICES',
        integrityValid:integrityIssues===0,
        summary:{
          invoices:rows.length,
          suppliers:grouped.size,
          invoicesRequiringReview:integrityIssues,
          invoiced:totals.invoiced.toFixed(2),
          recordedSettlements:
            totals.recordedSettlements.toFixed(2),
          outstanding:totals.outstanding.toFixed(2),
          pendingRequests:
            totals.pendingRequests.toFixed(2),
          approvedUnsettled:
            totals.approvedUnsettled.toFixed(2),
          uncommitted:totals.uncommitted.toFixed(2)
        },
        suppliers:Array.from(grouped.values()).map(row=>({
          ...row,
          invoiced:row.invoiced.toFixed(2),
          recordedSettlements:
            row.recordedSettlements.toFixed(2),
          outstanding:row.outstanding.toFixed(2),
          pendingRequests:row.pendingRequests.toFixed(2),
          approvedUnsettled:
            row.approvedUnsettled.toFixed(2),
          uncommitted:row.uncommitted.toFixed(2)
        })),
        rows,
        warnings:[
          'Only reviewed supplier invoices are included.',
          'Purchase order commitments are reported separately.',
          'Payment approval is not payment execution.',
          'Recorded settlement evidence is not bank verified.',
          'Outstanding balances are based on recorded settlement evidence.',
          'Integrity exceptions must be investigated before relying on totals.'
        ]
      };

    },{
      isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead
    });
  }

  // M60: read-only accounting lock coverage and outstanding controls, not global enforcement.
  @Get('period-exposure')
  @Roles('SUPER_ADMIN','BRANCH_MANAGER','FINANCE_OFFICER','FINANCE_MANAGER')
  async periodExposure(@Query('locationId') locationId:string,@CurrentUser() user:Principal){
    if(!locationId)throw new BadRequestException('locationId required');
    assertFinanceReadLocation(user,locationId);
    const [locks,staged,pending]=await Promise.all([
      this.db.financePeriodLock.findMany({where:{locationId},orderBy:{periodStart:'desc'},take:100}),
      this.db.financePostingBatch.count({where:{locationId,status:'STAGED'}}),
      this.db.supplierPaymentRequest.count({where:{warehouseId:locationId,status:'PENDING'}})
    ]);
    return {locationId,locks,stagedBatches:staged,pendingPaymentRequests:pending,
      warning:'Diagnostic only. Some legacy financial write routes may still bypass period locks.'};
  }

  // M61: capture external settlement evidence for an approved request, once.
  @Post('settlements/:requestId')
  @Roles('SUPER_ADMIN','BRANCH_MANAGER','FINANCE_MANAGER')
  async recordSettlement(@Param('requestId') requestId:string,
    @Body() body:{settledAt:string;bankReference:string;evidenceNote:string},
    @CurrentUser() user:Principal){
    if(!body.bankReference?.trim()||!body.evidenceNote?.trim()||!body.settledAt)
      throw new BadRequestException('Settlement date, bank reference and evidence note required');
    const settledAt=new Date(body.settledAt);
    if(Number.isNaN(settledAt.getTime())||settledAt.getTime()>Date.now())
      throw new BadRequestException('Settlement date must be valid and not in the future');
    try {
      return await this.db.$transaction(async tx=>{
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(
            hashtext(${`supplier-payment-settlement:${requestId}`})
          )
        `;

        const request=await tx.supplierPaymentRequest.findUnique({
          where:{id:requestId}
        });

        if(!request)
          throw new BadRequestException('Payment request not found');

        // Finance managers have explicitly authorized
        // settlement evidence access only.
        // Other roles retain their original location scope.

        if(!user.roles.includes('FINANCE_MANAGER')){
          assertLocation(user,request.warehouseId);
        }

        if(request.status!=='APPROVED')
          throw new ConflictException('Payment request must be approved');

        if(request.requestedById===user.id)
          throw new ConflictException(
            'Requester cannot record own settlement evidence'
          );

        const lock=await tx.financePeriodLock.findFirst({
          where:{
            locationId:request.warehouseId,
            periodStart:{lte:settledAt},
            periodEnd:{gt:settledAt}
          }
        });

        if(lock)
          throw new ConflictException(
            'Settlement date is within a locked accounting period'
          );

        const settlement=await tx.supplierPaymentSettlement.create({
          data:{
            paymentRequestId:request.id,
            invoiceId:request.invoiceId,
            warehouseId:request.warehouseId,
            amount:request.amount,
            settledAt,
            bankReference:body.bankReference.trim(),
            evidenceNote:body.evidenceNote.trim(),
            recordedById:user.id
          }
        });

        await tx.auditLog.create({
          data:{
            actorId:user.id,
            action:'SUPPLIER_SETTLEMENT_EVIDENCE_RECORDED',
            entityType:'SupplierPaymentSettlement',
            entityId:settlement.id,
            after:{
              paymentRequestId:request.id,
              invoiceId:request.invoiceId,
              warehouseId:request.warehouseId,
              amount:request.amount.toString(),
              bankReference:settlement.bankReference,
              settledAt:settledAt.toISOString(),
              externallyVerified:false
            }
          }
        });

        return settlement;
      });
    }catch(e){
      if(e instanceof Prisma.PrismaClientKnownRequestError&&e.code==='P2002')
        throw new ConflictException(
          'Settlement evidence already recorded for this request'
        );
      throw e;
    }
  }

  @Get('invoice/:invoiceId')
  @Roles('SUPER_ADMIN','BRANCH_MANAGER','FINANCE_OFFICER','FINANCE_MANAGER')
  async invoiceReconciliation(@Param('invoiceId') invoiceId:string,@CurrentUser() user:Principal){
    const invoice=await this.db.supplierInvoice.findUnique({where:{id:invoiceId}});
    if(!invoice)throw new BadRequestException('Invoice not found');
    assertFinanceReadLocation(user,invoice.warehouseId);
    const [requests,settlements,requestCount,settlementTotals]=await Promise.all([
      this.db.supplierPaymentRequest.findMany({where:{invoiceId},orderBy:{createdAt:'asc'},take:1000}),
      this.db.supplierPaymentSettlement.findMany({where:{invoiceId},orderBy:{settledAt:'asc'},take:1000}),
      this.db.supplierPaymentRequest.count({where:{invoiceId}}),
      this.db.supplierPaymentSettlement.aggregate({
        where:{invoiceId},
        _sum:{amount:true},
        _count:{_all:true}
      })
    ]);
    const settled=settlementTotals._sum.amount??new Prisma.Decimal(0);
    const detailsTruncated=requestCount>requests.length||
      settlementTotals._count._all>settlements.length;
    return {invoiceId,invoiceTotal:invoice.totalAmount.toString(),
      recordedSettlements:settled.toString(),
      remainingByRecordedEvidence:invoice.totalAmount.minus(settled).toString(),
      requests,settlements,
      requestCount,
      settlementCount:settlementTotals._count._all,
      detailsTruncated,
      warning:detailsTruncated
        ?'Evidence is not bank-verified. Detail lists are truncated to 1000 records; financial totals include all records.'
        :'Evidence entered by users; no external bank verification.'};
  }

  // M62: location-scoped HQ overview, with explicit data-source provenance.
  @Get('hq-overview')
  @Roles('SUPER_ADMIN','BRANCH_MANAGER','FINANCE_OFFICER','FINANCE_MANAGER')
  async hqOverview(@Query('locationId') locationId:string,@CurrentUser() user:Principal){
    if(!locationId)throw new BadRequestException('locationId required');
    assertFinanceReadLocation(user,locationId);
    const [latest,pending,approved,settled,staged,locks]=await Promise.all([
      this.db.financeSnapshot.findFirst({where:{locationId},orderBy:{snapshotDate:'desc'}}),
      this.db.supplierPaymentRequest.aggregate({where:{warehouseId:locationId,status:'PENDING'},_sum:{amount:true},_count:{_all:true}}),
      this.db.supplierPaymentRequest.aggregate({where:{warehouseId:locationId,status:'APPROVED'},_sum:{amount:true},_count:{_all:true}}),
      this.db.supplierPaymentSettlement.aggregate({where:{warehouseId:locationId},_sum:{amount:true},_count:{_all:true}}),
      this.db.financePostingBatch.count({where:{locationId,status:'STAGED'}}),
      this.db.financePeriodLock.count({where:{locationId}})
    ]);
    return {locationId,latestManagementSnapshot:latest,
      pendingRequests:{count:pending._count._all,amount:pending._sum.amount?.toString()??'0'},
      approvedRequests:{count:approved._count._all,amount:approved._sum.amount?.toString()??'0'},
      recordedSettlementEvidence:{count:settled._count._all,amount:settled._sum.amount?.toString()??'0'},
      stagedPostingBatches:staged,registeredPeriodLocks:locks,
      warning:'Backend overview only. Settlement evidence is not bank-verified; snapshots are manually entered; no automatic P&L or cross-branch consolidation.'};
  }
}
