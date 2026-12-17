'use client';

import React,{useEffect,useState} from 'react';
import Link from 'next/link';

export default function CostingNavigation(){

 const [authorized,setAuthorized]=useState(false);

 useEffect(()=>{

  const controller=new AbortController();

  let mounted=true;

  async function checkAccess(){

   try{

    const response=await fetch(
     '/api/v1/inventory-costing/locations',
     {
      credentials:'same-origin',
      cache:'no-store',
      signal:controller.signal
     }
    );

    if(!response.ok){

     if(mounted)setAuthorized(false);

     return;
    }

    const data=await response.json();

    if(mounted){

     setAuthorized(
      Array.isArray(data)&&data.length>0
     );

    }

   }catch{

    if(mounted)setAuthorized(false);

   }

  }

  void checkAccess();

  return ()=>{

   mounted=false;

   controller.abort();

  };

 },[]);

 if(!authorized)return null;

 return (

  <nav data-wf-u2-redundant-nav="true"
   aria-label="Inventory costing navigation"
   style={{
    display:'flex',
    alignItems:'center',
    justifyContent:'space-between',
    flexWrap:'wrap',
    gap:12,
    padding:'14px 20px',
    background:'#fff',
    borderBottom:'1px solid #e2e8f0',
    fontFamily:'Inter,Segoe UI,Arial,sans-serif'
   }}
  >

   <div>

    <div style={{
     color:'#172b3a',
     fontSize:14,
     fontWeight:700
    }}>
     Enterprise Inventory Costing
    </div>

    <div style={{
     color:'#64748b',
     fontSize:12,
     marginTop:4
    }}>
     Valuation, cost reconciliation and profitability evidence
    </div>

   </div>

   <Link
    href="/admin/inventory-costing"
    style={{
     display:'inline-block',
     background:'#0f766e',
     color:'#fff',
     padding:'10px 16px',
     borderRadius:6,
     textDecoration:'none',
     fontSize:13,
     fontWeight:600
    }}
   >
    Inventory Valuation &amp; Costing
   </Link>

  </nav>

 );

}
