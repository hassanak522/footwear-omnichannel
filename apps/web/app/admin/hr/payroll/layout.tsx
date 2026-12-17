'use client';

import {useEffect,useState} from 'react';
import type {ReactNode} from 'react';
import {usePathname} from 'next/navigation';

type Session={
 authenticated:boolean;
 userId:string;
 roles:string[];
 canPrepare:boolean;
 canReview:boolean;
 canProvision:boolean;
};

export default function PayrollLayout({
 children
}:{children:ReactNode}){

 const pathname=usePathname();

 const loginPath='/admin/hr/payroll/login';

 const [session,setSession]=useState<Session|null>(null);
 const [verifiedPath,setVerifiedPath]=useState('');
 const [error,setError]=useState('');

 useEffect(()=>{

  if(pathname===loginPath)return;

  let active=true;

  setSession(null);
  setVerifiedPath('');
  setError('');

  async function verify(){

   try{

    const response=await fetch(
     '/api/v1/hr/payroll/session',
     {
      credentials:'same-origin',
      cache:'no-store'
     }
    );

    if(!active)return;

    if(response.status===401){
     window.location.replace(loginPath);
     return;
    }

    if(response.status===403){
     setError(
      'This account is not authorized for payroll.'
     );
     return;
    }

    if(!response.ok)
     throw new Error(
      'Payroll authorization service unavailable.'
     );

    const data=await response.json();

    if(!active)return;

    if(data.authenticated!==true||
       data.canPrepare!==true||
       !Array.isArray(data.roles))
     throw new Error(
      'Invalid payroll authorization response.'
     );

    setSession(data);
    setVerifiedPath(pathname);

   }catch(e){

    if(active)
     setError(
      e instanceof Error?
       e.message:'Authorization failed'
     );
   }
  }

  verify();

  return ()=>{active=false;};

 },[pathname]);

 async function logout(){

  try{

   const response=await fetch(
    '/api/admin-session/logout',
    {
     method:'POST',
     credentials:'same-origin'
    }
   );

   if(!response.ok)
    throw new Error('Unable to sign out');

   window.location.replace(loginPath);

  }catch(e){

   setError(
    e instanceof Error?e.message:'Sign-out failed'
   );
  }
 }

 if(pathname===loginPath)
  return <>{children}</>;

 if(error)
  return <main style={{padding:32}}>
   <h1>Payroll access</h1>
   <p role="alert">{error}</p>
   <a href={loginPath}>Payroll sign in</a>
  </main>;

 if(!session||verifiedPath!==pathname)
  return <main style={{padding:32}}>
   Verifying payroll authorization...
  </main>;

 if(pathname==='/admin/hr/payroll/accounts'&&
    !session.canProvision)
  return <main style={{padding:32}}>
   <h1>Access restricted</h1>
   <p>Only Super Admin can provision payroll accounts.</p>
   <a data-wf-u2-payroll-link="true" href="/admin/hr/payroll">Return to payroll</a>
  </main>;

 return <>

  <header data-wf-u2-payroll-header="true" style={{
   background:'#0f172a',
   color:'#fff',
   padding:'14px 24px',
   display:'flex',
   alignItems:'center',
   justifyContent:'space-between',
   flexWrap:'wrap',
   gap:12
  }}>

   <div>
    <strong>WALKIFY | Payroll Management</strong>
    <div style={{fontSize:12,marginTop:4}}>
     {session.roles.join(', ')}
     {' | '}
     {session.canReview?
      'Preparation and review':
      'Preparation only'}
    </div>
   </div>

   <nav style={{
    display:'flex',
    gap:16,
    flexWrap:'wrap'
   }}>

    <a data-wf-u2-payroll-link="true" style={{color:'#fff'}}
     href="/admin/hr/payroll">
     Payroll
    </a>

    <a data-wf-u2-payroll-link="true" style={{color:'#fff'}}
     href="/admin/hr/payroll/advanced">
     Compensation
    </a>

    <a data-wf-u2-payroll-link="true" style={{color:'#fff'}}
     href="/admin/hr/payroll/reporting">
     Reports
    </a>

    <a data-wf-u2-payroll-link="true" style={{color:'#fff'}}
     href="/admin/hr/payroll/settlements">
     Settlements
    </a>

    {session.canProvision&&
     <a data-wf-u2-payroll-link="true" style={{color:'#99f6e4'}}
      href="/admin/hr/payroll/accounts">
      Payroll Accounts
     </a>
    }

    <button onClick={logout}>
     Sign out
    </button>

   </nav>

  </header>

  {children}

 </>;
}
