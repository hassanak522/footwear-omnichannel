export const dailyFinance=[
 ['Finance home','Summary','Simple Finance','overview balances'],
 ['Customer Khata','Customer Khata','Customer Khata','receive money receivables collections'],
 ['Supplier Khata','Supplier Khata','Supplier Khata','pay suppliers payables'],
 ['Daily expenses','Expenses','Expenses & petty cash','fund return count expense'],
 ['Cash and bank','Cash & bank','Cash & bank','bank statement deposits'],
 ['Profit report','Reports','Profit & loss','margin profitability CSV'],
 ['Finance stock','Branches & stock','Branches & stock','branch sales valuation'],
 ['Check balances','Balance checks','Balance checks','ledger differences'],
 ['Finance automation','Automation','Automation','automatic journals drafts']
];
export const financePanel=(tab:string)=>dailyFinance.find(r=>r[0]===tab)?.[1];
export const financeTab=(panel:string)=>dailyFinance.find(r=>r[1]===panel)?.[0];
