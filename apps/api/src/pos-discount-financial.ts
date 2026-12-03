import { Prisma } from '@prisma/client';
import { ConflictException } from '@nestjs/common';

type Tx = Prisma.TransactionClient;

interface OriginalSale {
  id:string;
  locationId:string;
  cashierId:string;
  total:Prisma.Decimal;
}

interface OriginalLine {
  id:string;
  variantId:string;
  quantity:number;
  unitPrice:Prisma.Decimal;
}

function cents(value:Prisma.Decimal):number {
  const result=value.mul(100).toNumber();

  if(!Number.isSafeInteger(result)||result<0){
    throw new ConflictException(
      'Invalid original discount monetary precision'
    );
  }

  return result;
}

export async function validateManualDiscountFinancials(
  tx:Tx,
  sale:OriginalSale,
  lines:OriginalLine[]
){
  const manual=await tx.posManualDiscountAllocation.findMany({
    where:{saleId:sale.id}
  });

  if(!manual.length){
    return null;
  }

  const clearance=await tx.posClearanceAllocation.findMany({
    where:{saleId:sale.id}
  });

  const promotion=await tx.promotionRedemption.findFirst({
    where:{saleId:sale.id}
  });

  if(promotion){
    throw new ConflictException(
      'Mixed promotion and manual discount requires reconciliation'
    );
  }

  const manualMap=new Map(
    manual.map(a=>[a.saleLineId,a])
  );

  const clearanceMap=new Map(
    clearance.map(a=>[a.saleLineId,a])
  );

  if(
    manual.length!==lines.length||
    manualMap.size!==manual.length||
    clearanceMap.size!==clearance.length||
    new Set(lines.map(l=>l.variantId)).size!==lines.length
  ){
    throw new ConflictException(
      'Original discount allocation identity mismatch'
    );
  }

  const nets=new Map<string,number>();

  const details=new Map<string,{
    grossCents:number;
    clearanceCents:number;
    manualCents:number;
    netCents:number;
  }>();

  let grossCents=0;
  let clearanceCents=0;
  let manualCents=0;
  let netCents=0;

  const first=manual[0];

  for(const line of lines){

    const allocation=manualMap.get(line.id);
    const campaign=clearanceMap.get(line.id);

    if(!allocation){
      throw new ConflictException(
        'Missing original manual discount allocation'
      );
    }

    const gross=cents(line.unitPrice)*line.quantity;
    const clearanceAmount=cents(allocation.clearanceAmount);
    const manualAmount=cents(allocation.manualDiscountAmount);
    const net=cents(allocation.netAmount);

    if(
      !Number.isSafeInteger(gross)||
      line.quantity<=0||
      allocation.saleId!==sale.id||
      allocation.variantId!==line.variantId||
      allocation.quantity!==line.quantity||
      allocation.locationId!==sale.locationId||
      allocation.cashierId!==sale.cashierId||
      allocation.approvalId!==first.approvalId||
      allocation.discountKind!==first.discountKind||
      !allocation.discountValue.eq(first.discountValue)||
      allocation.reason!==first.reason||
      cents(allocation.grossAmount)!==gross||
      gross!==clearanceAmount+manualAmount+net
    ){
      throw new ConflictException(
        'Original manual discount allocation inconsistent'
      );
    }

    if(campaign){

      if(
        campaign.variantId!==line.variantId||
        campaign.quantity!==line.quantity||
        cents(campaign.grossAmount)!==gross||
        cents(campaign.discountAmount)!==clearanceAmount||
        cents(campaign.netAmount)!==gross-clearanceAmount
      ){
        throw new ConflictException(
          'Original clearance allocation inconsistent'
        );
      }

    }else if(clearanceAmount!==0){

      throw new ConflictException(
        'Missing original clearance allocation'
      );
    }

    nets.set(line.variantId,net);

    details.set(line.id,{
      grossCents:gross,
      clearanceCents:clearanceAmount,
      manualCents:manualAmount,
      netCents:net
    });

    grossCents+=gross;
    clearanceCents+=clearanceAmount;
    manualCents+=manualAmount;
    netCents+=net;
  }

  if(
    clearance.some(a=>!details.has(a.saleLineId))||
    ![
      grossCents,
      clearanceCents,
      manualCents,
      netCents
    ].every(Number.isSafeInteger)||
    manualCents<=0||
    netCents<=0||
    grossCents!==clearanceCents+manualCents+netCents||
    netCents!==cents(sale.total)
  ){
    throw new ConflictException(
      'Original discount totals do not match accepted payment'
    );
  }

  const baseCents=grossCents-clearanceCents;

  const managerRequired=
    first.discountKind==='PERCENT'
      ?first.discountValue.gt(20)
      :BigInt(manualCents)*100n>
       BigInt(baseCents)*20n;

  if(managerRequired&&!first.approvalId){
    throw new ConflictException(
      'Required historical manager approval missing'
    );
  }

  if(first.approvalId){

    const approval=await tx.posManualDiscountApproval.findUnique({
      where:{id:first.approvalId}
    });

    if(
      !approval||
      !approval.consumedAt||
      approval.consumedSaleId!==sale.id||
      approval.locationId!==sale.locationId||
      approval.cashierId!==sale.cashierId||
      approval.approvedById===sale.cashierId||
      approval.discountKind!==first.discountKind||
      !approval.discountValue.eq(first.discountValue)||
      approval.reason!==first.reason||
      cents(approval.baseAmount)!==baseCents||
      cents(approval.approvedAmount)!==manualCents
    ){
      throw new ConflictException(
        'Historical discount approval requires reconciliation'
      );
    }
  }

  return {
    nets,
    details,
    grossCents,
    clearanceCents,
    manualCents,
    netCents,
    totalDiscountCents:clearanceCents+manualCents,
    approvalId:first.approvalId
  };
}