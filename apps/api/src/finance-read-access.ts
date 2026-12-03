import { assertLocation, Principal } from './auth';

// R11_E4B_FINANCE_READ_ACCESS

export function hasCentralFinanceReadAccess(
 user:Principal
):boolean{
 return user.roles.some(role=>
  [
   'SUPER_ADMIN',
   'FINANCE_OFFICER',
   'FINANCE_MANAGER'
  ].includes(role)
 );
}

export function assertFinanceReadLocation(
 user:Principal,
 locationId:string
):void{
 if(hasCentralFinanceReadAccess(user)){
  return;
 }

 assertLocation(user,locationId);
}