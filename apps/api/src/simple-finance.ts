import {Prisma} from '@prisma/client';

type Site={id:string;code:string;active:boolean};
type Line={site:string;code:string;balance:string;sample:string};
type Fund={site:string;amount:string};
const dec=(v:string)=>new Prisma.Decimal(v);
const roles=['RETAIL_CASH','RETAIL_SETTLEMENT_BANK','PETTY_CASH','ACCOUNTS_RECEIVABLE','ACCOUNTS_PAYABLE','LANDED_COST_PAYABLE'];
export function compareBooks(sites:Site[],lines:Line[],funds:Fund[],maps:Record<string,Record<string,string>>,
 classes:Record<string,string>,ar:string|null,ap:string|null,bad:number){
 const active=sites.filter(s=>s.active||lines.some(r=>r.site===s.id)||funds.some(f=>f.site===s.id&&!dec(f.amount).eq(0)));
 const errors:string[]=[];
 if(!active.length||!lines.length)errors.push('No posted opening balances available.');
 if(bad!==0)errors.push('Check journal integrity.');
 if(lines.some(r=>!sites.some(s=>s.id===r.site)))errors.push('Review unassigned locations.');
 const totals=roles.map(()=>dec('0'));
 const samples=roles.map(()=>dec('0'));
 let funded=dec('0');
 const locations=[];
 for(const site of active){
  const map=maps?.[site.id]||{};
  const codes=roles.map(role=>map[role]);
  const fund=funds.find(f=>f.site===site.id);
  if(codes.some((code,i)=>!code||classes?.[code]!== (i>=4?'LIABILITY':'ASSET')||
     Object.values(map).filter(v=>v===code).length!==1)||fund?.amount==null){
   errors.push('Review accounts or petty cash at '+site.code+'.');
   continue;
  }
  const local=lines.filter(r=>r.site===site.id);
  const values=codes.map((code,i)=>{
   const line=local.find(r=>r.code===code);
   const sign=i>=4?-1:1;
   const value=dec(line?.balance??'0').mul(sign);
   totals[i]=totals[i].plus(value);
   samples[i]=samples[i].plus(dec(line?.sample??'0').mul(sign));
   return value.toFixed(2);
  });
  funded=funded.plus(fund.amount);
  locations.push({site:site.code,drawer:values[0],bank:values[1],petty:values[2],funded:dec(fund.amount).toFixed(2)});
 }
 if(errors.length)return {errors,locations:[],checks:[]};
 const checks=[ar,ap,funded.toString()].map((op,i)=>{
  const n=[3,4,2][i];
  const ledger=i===1?totals[n].plus(totals[5]):totals[n];
  return {name:['Customer balances','Supplier & landed costs','Petty cash'][i],
   ledger:ledger.toFixed(2),sample:samples[n].toFixed(2),register:op==null?null:dec(op).toFixed(2),
   gap:op==null?null:ledger.minus(op).toFixed(2)};
 });
 return {errors,locations,checks};
}
