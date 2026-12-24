import {Prisma} from '@prisma/client';

type Money=Prisma.Decimal;
export function reconcile(lines:{due:Money,collected:Money,freight:Money,rto:Money,other:Money}[],received:Money){
  let gross=new Prisma.Decimal(0),charges=new Prisma.Decimal(0),reported=new Prisma.Decimal(0),exceptions=0;
  for(const l of lines){
    gross=gross.plus(l.due);
    charges=charges.plus(l.freight).plus(l.rto).plus(l.other);
    reported=reported.plus(l.collected);
    if(!l.due.eq(l.collected))exceptions++;
  }
  const net=gross.minus(charges),difference=received.minus(net);
  return {gross,charges,reported,exceptions,net,difference,state:exceptions||!difference.eq(0)?'DISPUTED':'PENDING'};
}
