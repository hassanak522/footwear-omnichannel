export const defaults: [string,string,string][]=[
 ['RETAIL_CASH','WF-1010','ASSET'],
 ['RETAIL_CARD_CLEARING','WF-1020','ASSET'],
 ['RETAIL_OTHER_CLEARING','WF-1030','ASSET'],
 ['RETAIL_SETTLEMENT_BANK','WF-1040','ASSET'],
 ['ACCOUNTS_RECEIVABLE','WF-1050','ASSET'],
 ['INVENTORY','WF-1060','ASSET'],
 ['RESALABLE_INVENTORY','WF-1070','ASSET'],
 ['QUARANTINED_INVENTORY','WF-1080','ASSET'],
 ['INVENTORY_IN_TRANSIT','WF-1090','ASSET'],
 ['PETTY_CASH','WF-1100','ASSET'],
 ['RECOVERABLE_INPUT_TAX','WF-1110','ASSET'],
 ['SUPPLIER_BANK_PAYMENT','WF-1120','ASSET'],
 ['LANDED_COST_BANK_PAYMENT','WF-1130','ASSET'],
 ['COLLECTION_CASH','WF-1140','ASSET'],
 ['COLLECTION_BANK_TRANSFER','WF-1150','ASSET'],
 ['COLLECTION_CARD','WF-1160','ASSET'],
 ['COLLECTION_CHEQUE','WF-1170','ASSET'],
 ['CASH_FUNDING_SOURCE_BANK_TRANSFER','WF-1180','ASSET'],
 ['CASH_RETURN_DESTINATION_BANK_TRANSFER','WF-1190','ASSET'],
 ['EXPENSE_PAYMENT_BANK_TRANSFER','WF-1200','ASSET'],
 ['ACCOUNTS_PAYABLE','WF-2010','LIABILITY'],
 ['GOODS_RECEIVED_NOT_INVOICED','WF-2020','LIABILITY'],
 ['CUSTOMER_CREDIT_LIABILITY','WF-2030','LIABILITY'],
 ['RETAIL_REFUND_LIABILITY','WF-2040','LIABILITY'],
 ['LANDED_COST_PAYABLE','WF-2050','LIABILITY'],
 ['OTHER_LIABILITY','WF-2060','LIABILITY'],
 ['OPENING_EQUITY','WF-3020','EQUITY'],
 ['INVENTORY_OPENING_OFFSET','WF-3010','EQUITY'],
 ['RETAIL_SALES','WF-4010','REVENUE'],
 ['WHOLESALE_SALES','WF-4020','REVENUE'],
 ['SALES_RETURNS','WF-4910','CONTRA_REVENUE'],
 ['COST_OF_GOODS_SOLD','WF-5010','COGS'],
 ['PAYMENT_PROCESSING_EXPENSE','WF-6010','OPERATING_EXPENSE'],
 ['CASH_SHORTAGE_EXPENSE','WF-6020','OPERATING_EXPENSE'],
 ['INVENTORY_LOSS_EXPENSE','WF-6030','OPERATING_EXPENSE'],
 ['EXPENSE_RENT','WF-6040','OPERATING_EXPENSE'],
 ['EXPENSE_UTILITIES','WF-6050','OPERATING_EXPENSE'],
 ['EXPENSE_TRANSPORT','WF-6060','OPERATING_EXPENSE'],
 ['EXPENSE_MAINTENANCE','WF-6070','OPERATING_EXPENSE'],
 ['EXPENSE_OFFICE_SUPPLIES','WF-6080','OPERATING_EXPENSE'],
 ['EXPENSE_MARKETING','WF-6090','OPERATING_EXPENSE'],
 ['EXPENSE_PACKAGING','WF-6100','OPERATING_EXPENSE'],
 ['EXPENSE_STAFF_WELFARE','WF-6110','OPERATING_EXPENSE'],
 ['EXPENSE_PROFESSIONAL_SERVICES','WF-6120','OPERATING_EXPENSE'],
 ['EXPENSE_COMMUNICATION','WF-6130','OPERATING_EXPENSE'],
 ['EXPENSE_OTHER','WF-6140','OPERATING_EXPENSE'],
 ['INVENTORY_GAIN','WF-7010','OTHER_INCOME'],
 ['INVENTORY_REVALUATION_GAIN','WF-7020','OTHER_INCOME'],
 ['INVENTORY_REVALUATION_LOSS','WF-8010','OTHER_EXPENSE'],
 ['PAYROLL_SALARY_EXPENSE','WF-6201','OPERATING_EXPENSE'],
 ['PAYROLL_COMMISSION_EXPENSE','WF-6202','OPERATING_EXPENSE'],
 ['PAYROLL_EMPLOYER_CONTRIBUTION_EXPENSE','WF-6203','OPERATING_EXPENSE'],
 ['PAYROLL_SETTLEMENT_EXPENSE','WF-6204','OPERATING_EXPENSE'],
 ['PAYROLL_GRATUITY_EXPENSE','WF-6205','OPERATING_EXPENSE'],
 ['PAYROLL_LEAVE_ENCASHMENT_EXPENSE','WF-6206','OPERATING_EXPENSE'],
 ['PAYROLL_SALARY_PAYABLE','WF-2207','LIABILITY'],
 ['PAYROLL_DEDUCTION_CLEARING','WF-2208','LIABILITY'],
 ['PAYROLL_INCOME_TAX_PAYABLE','WF-2209','LIABILITY'],
 ['PAYROLL_EOBI_PAYABLE','WF-2210','LIABILITY'],
 ['PAYROLL_SESSI_PAYABLE','WF-2211','LIABILITY'],
 ['PAYROLL_PROVIDENT_FUND_PAYABLE','WF-2212','LIABILITY'],
 ['PAYROLL_OTHER_DEDUCTION_PAYABLE','WF-2213','LIABILITY'],
 ['PAYROLL_SETTLEMENT_PAYABLE','WF-2214','LIABILITY'],
 ['PAYROLL_LOAN_RECEIVABLE','WF-1215','ASSET'],
 ['PAYROLL_ADVANCE_RECEIVABLE','WF-1216','ASSET'],
 ['PAYROLL_SETTLEMENT_RECEIVABLE','WF-1217','ASSET'],
 ['PAYROLL_BANK','WF-1218','ASSET'],
 ['PAYROLL_CASH','WF-1219','ASSET'],
]
type Dict=Record<string,string>;
export type Site={id:string;code:string;name:string;type:string;cashiers:number;devices:number;units:number};
export type Snapshot={version:number;pending:boolean;sites:Site[];counts:Record<string,number>;checkedAt:string;checks:{key:string;detail:string;ready:boolean}[];financialLocations:{code:string;required:number;reviewed:number}[]};
export const chart='R12_STATEMENT_ACCOUNT_CLASS_MAP',mapping='R12_ACCOUNTING_ACCOUNT_MAP',pos='POS_FINANCIAL_CORRECTION_ACCOUNT_MAP';
export type Values=Record<string,string|null>;
function object(v:unknown):Record<string,unknown>{
 if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Invalid saved configuration. Review the existing mappings.');
 return v as Record<string,unknown>;
}
function read(raw?:string|null){return object(JSON.parse(raw||'{}'))}
export function propose(values:Values,sites:Site[],core:Dict,includePayroll:boolean){
 const classes=read(values[chart]),maps=read(values[mapping]);
 const list=defaults.filter(([role])=>includePayroll||!role.startsWith('PAYROLL_'));
 const additions:{site:string;role:string;code:string;kind:string}[]=[];
 if(!sites.length)throw Error('No active locations found.');
 for(const [role,kind] of Object.entries(core)){
  if(!list.some(([r,,c])=>r===role&&c===kind))throw Error('Review the new core role '+role);
 }
 for(const site of sites){
  const current=object(maps[site.id]??{});
  const used=new Set(Object.values(current).map(v=>String(v).toUpperCase()));
  for(const [role,code,kind] of list){
   const prior=current[role];
   if(prior!==undefined){
    if(typeof prior!=='string'||classes[prior]!==kind)throw Error(site.code+' · check existing classification for '+role);
    continue;
   }
   if(used.has(code)||Object.keys(classes).some(k=>k!==code&&k.toUpperCase()===code)||
      (classes[code]!==undefined&&classes[code]!==kind))throw Error('Account conflict at '+site.code+' / '+code);
   used.add(code);classes[code]=kind;current[role]=code;
   additions.push({site:site.code,role,code,kind});
  }
  maps[site.id]=current;
 }
 const result={[chart]:JSON.stringify(classes),[mapping]:JSON.stringify(maps)};
 if(Object.values(result).some(v=>v.length>45000))throw Error('Configuration too large. Review manually.');
 return {result,additions,classes:classes as Dict};
}
export const header='location,role,reference,quantity,unit_cost_pkr,debit_pkr,credit_pkr';
export const clientHeader=header+',party_code,invoice_date,due_date';
export const isInvoice=(role:string)=>role==='ACCOUNTS_RECEIVABLE'||role==='ACCOUNTS_PAYABLE';
function validDay(v:string){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
 const d=new Date(v+'T00:00:00Z');
 return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;
}
export const roles=['STOCK','RETAIL_CASH','PETTY_CASH','RETAIL_SETTLEMENT_BANK','ACCOUNTS_RECEIVABLE','ACCOUNTS_PAYABLE','OTHER_LIABILITY','OPENING_EQUITY','FIXED_ASSET','EMPLOYEE_ADVANCE','LOAN_PAYABLE','ACCUMULATED_DEPRECIATION','RETAIL_CARD_CLEARING','RETAIL_OTHER_CLEARING','GOODS_RECEIVED_NOT_INVOICED','CUSTOMER_CREDIT_LIABILITY','RETAIL_REFUND_LIABILITY','LANDED_COST_PAYABLE'];
export const credits=new Set(['ACCOUNTS_PAYABLE','OTHER_LIABILITY','OPENING_EQUITY','LOAN_PAYABLE','ACCUMULATED_DEPRECIATION','GOODS_RECEIVED_NOT_INVOICED','CUSTOMER_CREDIT_LIABILITY','RETAIL_REFUND_LIABILITY','LANDED_COST_PAYABLE']);
export function money(cents:number){return (cents/100).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2})}
function parseLine(text:string){
 const cells:string[]=[];
 let field='',quoted=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(c==='"'){
   if(quoted&&text[i+1]==='"'){field+='"';i++;}
   else quoted=!quoted;
  }else if(!quoted&&c===','){cells.push(field.trim());field='';}
  else field+=c;
 }
 if(quoted)throw Error('Unclosed quotation mark');
 return [...cells,field.trim()];
}
export function verify(csv:string,sites:Site[],skus:string[],client=false){
 const lines=csv.replace(/^\uFEFF/,'').split(/\r?\n/);
 const fields=parseLine(lines[0]);
 const extended=client&&fields.length===10&&fields.join(',')===clientHeader;
 if(!extended&&(fields.length!==7||fields.join(',')!==header))throw Error('Use the template for the selected worksheet purpose.');
 const invoices:{location:string;role:string;ref:string;party:string;issued:string;due:string;amount:number}[]=[];
 if(lines.length>5002||csv.length>1000000)throw Error('Use up to 5,000 lines and 1 MB.');
 const seen=new Set<string>(),allowed=new Set(skus);
 const errors:string[]=[];
 let debit=0,credit=0,stock=0,units=0,count=0;
 const totals=new Map<string,number>();
 function cents(v:string){
  if(!/^\d{1,10}(\.\d{1,2})?$/.test(v))throw Error('Use positive PKR amounts without separators, up to two decimals.');
  const [a,b='']=v.split('.');
  return Number(a)*100+Number(b.padEnd(2,'0'));
 }
 lines.forEach((line,index)=>{
  if(!index||!line.trim())return;
  try{
   const cells=parseLine(line);
   const [location,role,ref,q,cost,d,c,party='',issued='',due='']=cells;
   if(cells.length!==fields.length||!sites.some(s=>s.code===location)||!roles.includes(role))throw Error('Check columns, location and role.');
   if(!ref||ref.length>160||/^[=+@-]/.test(ref))throw Error('Enter a safe SKU or reference.');
   if(client&&/^TEST[-_]/i.test(ref))throw Error('Test references cannot be posted in client openings. Check the source document.');
   if(client&&isInvoice(role)){
    if(!extended)throw Error('Use the client template with party_code, invoice_date and due_date for open invoices.');
    if(!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(party))throw Error('Enter a customer or supplier code.');
    if(!validDay(issued)||!validDay(due)||issued>due)throw Error('Check invoice and due dates (YYYY-MM-DD).');
   }else if(party||issued||due)throw Error('Only customer and supplier invoices use party and date fields.');
   const key=JSON.stringify([location,role,party.toUpperCase(),ref.toUpperCase()]);
   if(seen.has(key))throw Error('Duplicate location, role and reference.');
   let amount=0;
   if(role==='STOCK'){
    if(!allowed.has(ref))throw Error('Unknown or inactive SKU '+ref);
    if(!/^[1-9]\d{0,5}$/.test(q)||d||c)throw Error('Stock needs quantity and unit cost only.');
    amount=Number(q)*cents(cost);
   }else{
    if(q||cost||(credits.has(role)?d:c))throw Error('Use only the '+(credits.has(role)?'credit':'debit')+' column for '+role);
    amount=cents(credits.has(role)?c:d);
   }
   if(amount<=0||!Number.isSafeInteger(debit+credit+amount)||debit+credit+amount>999999999999999)throw Error('Amount is zero or exceeds the worksheet limit.');
   if(client&&isInvoice(role))invoices.push({location,role,ref,party,issued,due,amount});
   seen.add(key);count++;
   if(role==='STOCK'){stock+=amount;units+=Number(q);}
   if(credits.has(role))credit+=amount;else debit+=amount;
   const summary=location+' / '+role;
   totals.set(summary,(totals.get(summary)??0)+amount);
  }catch(e){errors.push('Row '+(index+1)+' · '+(e instanceof Error?e.message:'Invalid row'))}
 });
 const locations=sites.map(({code})=>{
  let dr=0,cr=0;
  for(const role of roles){
   const amount=totals.get(code+' / '+role)??0;
   if(credits.has(role))cr+=amount;else dr+=amount;
  }
  return {code,dr,cr,difference:dr-cr};
 });
 return {errors,debit,credit,stock,units,count,totals,invoices,locations,balanced:count>0&&!errors.length&&debit===credit};
}
export function example(sites:Site[],skus:string[]){
 const wh=sites.find(s=>s.type==='WAREHOUSE'),branches=sites.filter(s=>s.type==='BRANCH');
 if(!wh||branches.length!==2||sites.length!==3||skus.length!==10)throw Error('The sample requires one warehouse, two branches and ten active merchandise SKUs.');
 const out=[header];
 for(const site of sites){
  for(const sku of skus){
   if(/^[=+@-]|[,\r\n"]/.test(sku))throw Error('Enter these SKU references manually in a quoted CSV.');
   out.push([site.code,'STOCK',sku,site.id===wh.id?48:16,2500,'',''].join(','));
  }
  if(site.id!==wh.id)out.push(site.code+',RETAIL_CASH,TEST-DRAWER,,,25000,');
 }
 for(const line of ['PETTY_CASH,TEST-HQ,,,100000,','RETAIL_SETTLEMENT_BANK,TEST-BANK,,,1000000,',
  'ACCOUNTS_RECEIVABLE,TEST-CUSTOMER-INV01,,,350000,','ACCOUNTS_PAYABLE,TEST-SUPPLIER-INV01,,,,800000',
  'OTHER_LIABILITY,TEST-OTHER,,,,200000','OPENING_EQUITY,TEST-EQUITY,,,,2500000'])out.push(wh.code+','+line);
 return out.join('\r\n');
}
