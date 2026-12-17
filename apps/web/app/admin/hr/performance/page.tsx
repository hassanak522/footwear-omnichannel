'use client';

import PerformanceWorkspace from './PerformanceWorkspace';

export default function PerformanceManagementPage(){

 return (
  <main data-wf-u2-page="admin/hr/performance" style={{
   minHeight:'100vh',
   background:'#f1f5f9',
   padding:24
  }}>

   <div data-wf-u2-container="true" style={{
    maxWidth:1400,
    margin:'0 auto'
   }}>

    <nav style={{
     display:'flex',
     gap:20,
     flexWrap:'wrap',
     marginBottom:20
    }}>

     <a href="/admin/hr">HR workspace</a>

     <a href="/admin/hr/administration">
      HR administration
     </a>

     <a href="/branch/workforce">
      Branch workforce
     </a>

     <a href="/admin/hr/login">
      HR sign in
     </a>

    </nav>

    <PerformanceWorkspace/>

   </div>

  </main>
 );

}
