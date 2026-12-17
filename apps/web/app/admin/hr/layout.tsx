import type {ReactNode} from 'react';

export default function PayrollNavigationLayout({
 children
}:{
 children:ReactNode;
}){

 return <>

  <nav data-wf-u2-redundant-nav="true" data-wf-u4-hr-legacy="true" style={{

   display:'flex',

   flexWrap:'wrap',

   gap:12,

   padding:'10px 20px',

   borderBottom:'1px solid #e2e8f0',

   background:'#f8fafc',

   color:'#0f172a'

  }}>

   <a href="/admin/hr">
    Human resources
   </a>

   <a href="/admin/hr/payroll">
    Payroll
   </a>

   <a href="/admin/payroll-financial-operations">
    Payroll financial operations
   </a>

  </nav>

  {children}

 </>;

}
