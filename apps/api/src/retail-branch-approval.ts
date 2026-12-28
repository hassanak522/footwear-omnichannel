import type {Prisma} from '@prisma/client';
import type {Principal} from './auth';

// Re-read active database staff: the existing one-location branch manager
// is eligible only when there is exactly one active operational account.
export async function singleBranchOperatorId(
 tx:Prisma.TransactionClient,locationId:string
):Promise<string|null>{
 const location=await tx.location.findUnique({
  where:{id:locationId},select:{active:true,type:true}
 });
 if(!location?.active||location.type!=='BRANCH')return null;
 const staff=await tx.user.findMany({
  where:{status:'ACTIVE',locations:{some:{locationId}},
   roles:{some:{role:{code:{in:['BRANCH_MANAGER','CASHIER']}}}}},
  select:{id:true,roles:{select:{role:{select:{code:true}}}},
   locations:{select:{locationId:true}}},
  take:2
 });
 if(staff.length!==1)return null;
 const operator=staff[0];
 return operator.roles.length===1&&
  operator.roles[0].role.code==='BRANCH_MANAGER'&&
  operator.locations.length===1&&
  operator.locations[0].locationId===locationId?operator.id:null;
}

export async function isSingleBranchOperator(
 tx:Prisma.TransactionClient,user:Principal,locationId:string
):Promise<boolean>{
 return user.roles.length===1&&user.roles[0]==='BRANCH_MANAGER'&&
  user.locations.length===1&&user.locations[0]===locationId&&
  (await singleBranchOperatorId(tx,locationId))===user.id;
}
