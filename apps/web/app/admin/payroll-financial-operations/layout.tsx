import type {ReactNode} from 'react';
import Link from 'next/link';

export default function PayrollFinancialOperationsLayout({
 children
}:{children:ReactNode}){

 return (

  <>

   <nav data-wf-u2-redundant-nav="true"
    aria-label="Payroll financial navigation"
    style={{
     display:'flex',
     flexWrap:'wrap',
     gap:16,
     padding:'14px 24px',
     borderBottom:'1px solid #a1a1aa'
    }}
   >

    <Link href="/admin/hr/payroll">
     Payroll administration
    </Link>

    <Link href="/admin/payroll-financial-operations">
     Financial operations
    </Link>

    <Link href="/admin/payroll-financial-operations/release-controls">
     Financial release and collection controls
    </Link>

    <Link href="/admin/accounting-integration">
     Accounting integration
    </Link>

    <Link href="/admin/financial-statements">
     Financial statements
    </Link>


<a
 href="/admin/payroll-financial-operations/funding-operations"
 style={{
  display:'inline-block',
  padding:'8px 12px',
  textDecoration:'none'
 }}
>
 Funding Operations
</a>
</nav>

   {children}

  </>

 );

}
