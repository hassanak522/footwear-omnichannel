const uuid='[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
// Restore only application-consumed routes. Nest guards remain authoritative.
const rules:Record<string,RegExp[]>={
 GET:[
  /^enterprise-search$/,
  /^retail-finance\/supplier-invoices$/,
  /^finance-guardrails\/period-locks$/,
  /^cash-reconciliation\/finance\/variances$/,
  new RegExp('^cash-reconciliation/finance/'+uuid+'/history$'),
  new RegExp('^cash-reconciliation/operations/'+uuid+'$'),
  /^customer-finance\/(customer-sales|refunds|refund-positions|promotions)$/,
  /^pos-review\/(shifts|conflicts|reviews)$/
 ],
 POST:[
  /^retail-finance\/supplier-invoices$/,
  /^finance-guardrails\/(period-locks|controlled-payment-request)$/,
  new RegExp('^finance-controls-v2/payment-requests/'+uuid+'/decision$'),
  new RegExp('^cash-reconciliation/finance/'+uuid+'/resolve$'),
  /^cash-reconciliation\/submit$/,
  new RegExp('^cash-reconciliation/operations/'+uuid+'/(denominations|handover|handover/acknowledge)$'),
  /^customer-finance\/(sale-customer|refunds|promotions)$/,
  new RegExp('^customer-finance/refunds/'+uuid+'/(approve|mark-paid)$'),
  new RegExp('^pos-review/(conflicts|shifts)/'+uuid+'/review$')
 ],
 PATCH:[
  new RegExp('^retail-finance/supplier-invoices/'+uuid+'/review$'),
  new RegExp('^cash-reconciliation/'+uuid+'/review$')
 ]
};
export function restoredAccess(method:string,segments:string[]):boolean{
 return (rules[method]??[]).some(rule=>rule.test(segments.join('/')));
}
