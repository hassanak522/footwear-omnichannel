import {Prisma} from '@prisma/client';

type Item={parentId?:string;parentJournalId?:string;locationId?:string;available?:string;id:string;party:string;site:string;reference:string;kind:string;due:string|null;original:string;open:string;pending:string|null};
export async function financeItems(tx:Prisma.TransactionClient,side:'customers'|'suppliers',expected:string|null,siteId?:string){
 if(expected==null)return {error:'Register totals need review before listing invoices.'};
 const items=side==='customers'?await tx.$queryRaw<Item[]>`
  SELECT i.id::text AS id,c.code||' · '||c."businessName" AS party,l.code AS site,
   i."invoiceNumber" AS reference,'Wholesale' AS kind,
   to_char(i."dueAt",'YYYY-MM-DD') AS due,i.total::text AS original,
   s.outstanding::text AS "open",s."pendingPayments"::text AS pending
  FROM "WholesaleInvoice" i
  JOIN "WholesaleOrder" o ON o.id=i."orderId"
  JOIN "Location" l ON l.id=o."warehouseId"
  JOIN "WholesaleCustomer" c ON c.id=i."customerId"
  JOIN "WholesaleInvoiceSettlementSummary" s ON s."invoiceId"=i.id
  WHERE s.outstanding>0 ${siteId===undefined?Prisma.empty:Prisma.sql`AND o."warehouseId"=${siteId}::uuid`} ORDER BY i."dueAt",i.id LIMIT 5001
 `:await tx.$queryRaw<Item[]>`
  SELECT p."parentType"||':'||p."parentId"::text AS id,p.beneficiary AS party,
   l.code AS site,p.reference AS reference,
   p."parentId"::text AS "parentId",p."parentJournalId"::text AS "parentJournalId",
   p."locationId"::text AS "locationId",p."availablePayable"::text AS available,
   CASE WHEN p."parentType"='LANDED_COST' THEN 'Landed cost' ELSE 'Supplier' END AS kind,
   NULL::text AS due,p."recognizedAmount"::text AS original,
   p."outstandingPayable"::text AS "open",NULL::text AS pending
  FROM "R12F5DPayableRegister" p JOIN "Location" l ON l.id=p."locationId"
  WHERE p."outstandingPayable">0 ${siteId===undefined?Prisma.empty:Prisma.sql`AND p."locationId"=${siteId}::uuid`} ORDER BY p."eventAt",p."parentType",p."parentId" LIMIT 5001
 `;
 if(items.length>5000)return {error:'Over 5,000 items. Use the full register.'};
 const sum=items.reduce((total,i)=>total.plus(i.open),new Prisma.Decimal(0));
 if(!sum.eq(expected)||new Set(items.map(i=>i.id)).size!==items.length)
  return {error:'The invoice list differs from the register. Review the full register.'};
 return {items};
}
