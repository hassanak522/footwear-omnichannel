// Only shell-owned records; independently loaded workspaces retain their own data.
export function workspaceReadPlan(tab:string,isHQ:boolean):string[]{
 switch(tab){
  case 'Stock':return isHQ?['/hq/stock-by-location']:[];
  case 'Attention':return isHQ?['/hq/attention']:[];
  case 'Stock counts':
  case 'Stock adjustment':return ['/catalog/products','/inventory/locations'];
  case 'Governance':return [
   '/catalog/products','/governance/price-requests',
   ...(isHQ?['/governance/branch-performance']:[])
  ];
  case 'Replenishment':return isHQ?['/catalog/products','/replenishment/requests']:[];
  default:return [];
 }
}

export function registerSearchPlan(tabs:string[]):string[]{
 const paths:string[]=[];
 if(tabs.includes('Catalog'))paths.push('/catalog/products');
 if(tabs.includes('Purchasing'))paths.push('/purchasing/suppliers','/purchasing/orders');
 if(tabs.includes('Transfers'))paths.push('/transfers');
 if(tabs.includes('Stock counts'))paths.push('/stock-counts');
 return paths;
}

export function verifyReadShape(path:string,data:unknown){
 if(path==='/hq/attention'){
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid attention response');
 }else if(!Array.isArray(data)){
  throw Error('Invalid register response');
 }
 return data;
}
