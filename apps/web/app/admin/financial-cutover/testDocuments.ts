type Row=Record<string,any>;
const roles='RETAIL_CASH RETAIL_CARD_CLEARING RETAIL_OTHER_CLEARING RETAIL_SETTLEMENT_BANK ACCOUNTS_RECEIVABLE PETTY_CASH ACCOUNTS_PAYABLE GOODS_RECEIVED_NOT_INVOICED CUSTOMER_CREDIT_LIABILITY RETAIL_REFUND_LIABILITY LANDED_COST_PAYABLE'.split(' ');
export function evidenceFormat(role:string){
 if(role==='ACCOUNTS_RECEIVABLE')return 'RECEIVABLE_REGISTER';
 if(role.endsWith('PAYABLE'))return 'PAYABLE_REGISTER';
 if(role.endsWith('CASH'))return 'CASH_COUNT';
 if(role.endsWith('BANK'))return 'BANK_STATEMENT';
 if(role.endsWith('CLEARING'))return 'SETTLEMENT_STATEMENT';
 if(role.endsWith('LIABILITY'))return 'LIABILITY_REGISTER';
 return 'OTHER_DOCUMENT';
}
async function evidenceId(key:string){
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key)));
 const h=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
 return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-');
}
function equal(v:unknown,n:number){
 return /^-?\d+(\.\d+)?$/.test(String(v))&&Number(v)===n;
}
export async function schedule(entry:Row,data:Row,actor:string,cutover:string){
 const accounts:Row[]=data.accounts;
 if(!actor||!data.canOwnerAuthorize||data.cutover!==cutover||!data.location?.active||
    data.location.id!==entry.locationId||data.location.code!==entry.location||
    accounts.length!==11||new Set(accounts.map(a=>a.code)).size!==11)
  throw Error('Check owner access, cutover and mappings at '+entry.location);
 return Promise.all(roles.map(async role=>{
  const account=accounts.find(a=>a.role===role);
  if(!account?.code)throw Error('Mapping required for '+role);
  const line=entry.lines.find((l:Row)=>l.role===role);
  const amount=line?line.debit-line.credit:0;
  const ref=['WF05',entry.location,role,line?.reference||'DECLARED-ZERO'].join('/');
  const id=await evidenceId([cutover,entry.locationId,ref].join('|'));
  const d=account.document;
  const matched=equal(account.ledgerBalance,amount)&&(!line||line.account===account.code);
  const own=d&&d.id===id&&d.preparedById===actor&&d.evidenceReference===ref&&
   equal(d.operationalBalance,amount)&&equal(d.ledgerBalance,amount)&&equal(d.difference,0);
  const state=!matched?'Mismatch':!d&&account.status==='EVIDENCE_REQUIRED'?'New':
   own&&d.documentReviewStatus==='PENDING'?'Pending':
   own&&account.status==='DOCUMENT_REVIEWED'?'Reviewed':'Check manually';
  return {id,ref,role,amount,locationId:entry.locationId,site:entry.location,code:account.code,
   ledger:account.ledgerBalance,state,source:line?.reference||'Proposed zero'};
 }));
}
export type Schedule=Awaited<ReturnType<typeof schedule>>;
