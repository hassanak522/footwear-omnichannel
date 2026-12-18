import {Prisma} from '@prisma/client';

type Balance={
 locationId:string;
 variantId:string;
 onHand:number;
 reservedOnline:number;
 reservedReplenish:number;
 reservedOffline:number;
 quarantined:number;
 safetyBuffer:number;
};

type Ownership={
 wholesaleOwned:number;
 wholesaleReserved:number;
 nonTradeOwned:number;
 nonTradeReserved?:number;
};

export function retailPosition(
 balance:Balance,
 ownership:Ownership,
 tradeEligible:boolean
){

 const physicalAvailable=
  balance.onHand-
  balance.reservedOnline-
  balance.reservedReplenish-
  balance.reservedOffline-
  balance.quarantined-
  balance.safetyBuffer;

 const protectedUnits=
  ownership.wholesaleOwned+
  ownership.nonTradeOwned;

 const residual=physicalAvailable-protectedUnits;
 const nonTradeReserved=ownership.nonTradeReserved??0;

 return {
  physicalAvailable,
  wholesaleOwned:ownership.wholesaleOwned,
  wholesaleReserved:ownership.wholesaleReserved,
  wholesaleAvailable:tradeEligible
   ?Math.max(
     0,
     ownership.wholesaleOwned-
     ownership.wholesaleReserved
    ):0,
  nonTradeOwned:ownership.nonTradeOwned,
  nonTradeReserved,
  nonTradeAvailable:residual>=0&&nonTradeReserved>=0&&nonTradeReserved<=ownership.nonTradeOwned?ownership.nonTradeOwned-nonTradeReserved:0,
  protectedUnits,
  uncommittedAvailable:Math.max(0,residual),
  retailAvailable:tradeEligible
   ?Math.max(0,residual):0,
  tradeEligible,
  integrityValid:
   residual>=0&&
   ownership.wholesaleReserved>=0&&
   ownership.wholesaleReserved<=ownership.wholesaleOwned&&
   nonTradeReserved>=0&&nonTradeReserved<=ownership.nonTradeOwned
 };
}

export async function channelOwnership(
 tx:Prisma.TransactionClient,
 locationId:string,
 variantId:string
):Promise<Ownership>{

 const rows=await tx.enterpriseChannelStock.findMany({
  where:{
   locationId,
   variantId,
   channel:{in:['WHOLESALE','NON_TRADE']}
  },
  select:{
   channel:true,
   allocated:true,
   reserved:true
  }
 });

 const wholesale=rows.find(
  row=>row.channel==='WHOLESALE'
 );

 const nonTrade=rows.find(
  row=>row.channel==='NON_TRADE'
 );

 return {
  wholesaleOwned:wholesale?.allocated??0,
  wholesaleReserved:wholesale?.reserved??0,
  nonTradeOwned:nonTrade?.allocated??0,
  nonTradeReserved:nonTrade?.reserved??0
 };
}

export async function inventoryPosition(
 tx:Prisma.TransactionClient,
 balance:Balance
){

 const [ownership,variant]=await Promise.all([
  channelOwnership(
   tx,balance.locationId,balance.variantId
  ),
  tx.productVariant.findUnique({
   where:{id:balance.variantId},
   select:{
    active:true,
    product:{
     select:{
      active:true,
      enterpriseItemClass:true
     }
    }
   }
  })
 ]);

 const tradeEligible=!!(
  variant?.active&&
  variant.product.active&&
  ['FOOTWEAR','ACCESSORY'].includes(
   variant.product.enterpriseItemClass
  )
 );

 return retailPosition(
  balance,ownership,tradeEligible
 );
}

export async function enrichRetailBalances<T extends Balance>(
 tx:Prisma.TransactionClient,
 balances:T[]
){

 if(!balances.length)return [];

 const locationIds=[
  ...new Set(balances.map(row=>row.locationId))
 ];

 const variantIds=[
  ...new Set(balances.map(row=>row.variantId))
 ];

 const [channels,variants]=await Promise.all([
  tx.enterpriseChannelStock.findMany({
   where:{
    locationId:{in:locationIds},
    variantId:{in:variantIds},
    channel:{in:['WHOLESALE','NON_TRADE']}
   },
   select:{
    locationId:true,
    variantId:true,
    channel:true,
    allocated:true,
    reserved:true
   }
  }),
  tx.productVariant.findMany({
   where:{id:{in:variantIds}},
   select:{
    id:true,
    active:true,
    product:{
     select:{
      active:true,
      enterpriseItemClass:true
     }
    }
   }
  })
 ]);

 const ownership=new Map<string,Ownership>();

 for(const channel of channels){

  const key=channel.locationId+':'+channel.variantId;

  const row=ownership.get(key)??{
   wholesaleOwned:0,
   wholesaleReserved:0,
   nonTradeOwned:0
  };

  if(channel.channel==='WHOLESALE'){
   row.wholesaleOwned=channel.allocated;
   row.wholesaleReserved=channel.reserved;
  }else{
   row.nonTradeOwned=channel.allocated;
   row.nonTradeReserved=channel.reserved;
  }

  ownership.set(key,row);
 }

 const variantMap=new Map(
  variants.map(row=>[row.id,row])
 );

 return balances.map(balance=>{

  const variant=variantMap.get(balance.variantId);

  const tradeEligible=!!(
   variant?.active&&
   variant.product.active&&
   ['FOOTWEAR','ACCESSORY'].includes(
    variant.product.enterpriseItemClass
   )
  );

  const position=retailPosition(
   balance,
   ownership.get(
    balance.locationId+':'+balance.variantId
   )??{
    wholesaleOwned:0,
    wholesaleReserved:0,
    nonTradeOwned:0
   },
   tradeEligible
  );

  return {
   ...balance,
   ...position,
   itemClass:variant?.product.enterpriseItemClass??null,
   available:position.retailAvailable,
   sellable:position.retailAvailable
  };
 });
}
