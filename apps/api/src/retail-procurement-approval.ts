import type {Prisma} from '@prisma/client';
import type {Principal} from './auth';
import {isRetailCentralRoleSet} from './retail-staff-profile';

export const RETAIL_APPROVAL_ACTION='PROCUREMENT_RETAIL_APPROVAL_SCOPE';
export const RETAIL_APPROVAL_MODE='OWNER_DELEGATED';

export function retailCentral(user:Principal){
 return isRetailCentralRoleSet(user.roles)&&user.locations.length===1;
}

export async function retailPurchaseActor(
 tx:Prisma.TransactionClient,
 user:Principal,
 locationId:string,
 purpose:string
):Promise<boolean>{
 if(!['RETAIL_MERCHANDISE','WHOLESALE_MERCHANDISE'].includes(purpose)){
  return false;
 }
 if(!user.roles.includes('SUPER_ADMIN')&&
    !(retailCentral(user)&&user.locations.includes(locationId))){
  return false;
 }
 const location=await tx.location.findUnique({
  where:{id:locationId},select:{active:true,type:true}
 });
 return !!location?.active&&location.type==='WAREHOUSE';
}

export async function recordedRetailScope(
 tx:Prisma.TransactionClient,
 requisitionId:string
):Promise<boolean>{
 const row=await tx.auditLog.findFirst({
  where:{
   entityType:'ProcurementRequisition',entityId:requisitionId,
   action:RETAIL_APPROVAL_ACTION,
   after:{path:['mode'],equals:RETAIL_APPROVAL_MODE}
  },select:{id:true}
 });
 return !!row;
}
