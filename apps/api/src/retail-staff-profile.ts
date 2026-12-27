// ERP-APR-01A: Explicit retail central operations account.
// The marker is persisted with the exact component roles. It grants no
// endpoint permission by itself and cannot be mixed with additional roles.
export const RETAIL_CENTRAL_PROFILE='RETAIL_CENTRAL_OPERATOR';
export const RETAIL_CENTRAL_COMPONENTS=[
 'WAREHOUSE_MANAGER',
 'PROCUREMENT_MANAGER',
 'WHOLESALE_MANAGER',
 'FINANCE_OFFICER',
 'EXPENSE_OFFICER'
] as const;
export const RETAIL_CENTRAL_ROLE_SET=[
 RETAIL_CENTRAL_PROFILE,...RETAIL_CENTRAL_COMPONENTS
] as const;

export function isRetailCentralRoleSet(roles:readonly string[]):boolean{
 return roles.length===RETAIL_CENTRAL_ROLE_SET.length &&
  new Set(roles).size===RETAIL_CENTRAL_ROLE_SET.length &&
  RETAIL_CENTRAL_ROLE_SET.every(role=>roles.includes(role));
}

export function canRetailCentralAccess(
 roles:readonly string[],locations:readonly string[],
 required:readonly string[]|undefined
):boolean{
 return isRetailCentralRoleSet(roles)&&locations.length===1&&
  !!required?.some(role=>role===RETAIL_CENTRAL_PROFILE||RETAIL_CENTRAL_COMPONENTS.some(component=>component===role));
}
