"use client";

import Link from "next/link";
import {usePathname,useRouter} from "next/navigation";

const groups = [
 {
  label:"Overview",
  links:[
   {href:"/admin/finance-command-center",label:"Finance overview"},
   {href:"/admin/accounting-integration",label:"Enterprise accounting"}
  ]
 },
 {
  label:"Purchasing & suppliers",
  links:[
   {href:"/admin/finance-operations",label:"Supplier finance"},
   {href:"/admin/finance-casework",label:"Supplier investigations"}
  ]
 },
 {
  label:"Cash & shifts",
  links:[
   {href:"/admin/retail-finance",label:"Branch finance"},
   {href:"/admin/expenses",label:"Expenses and petty cash"},
   {href:"/admin/retail",label:"Retail operations"}
  ]
 },
 {
  label:"Payments & refunds",
  links:[
   {href:"/admin/finance-reconciliation",label:"Payment reconciliation"},
   {href:"/admin/payment-reconciliation",label:"Payment exceptions"},
   {href:"/admin/retail-finance/cases",label:"Retail investigations"}
  ]
 },
 {
  label:"Reports",
  links:[
   {href:"/admin/retail-finance/historical",label:"Historical finance reports"}
  ]
 },
 {
  label:"Controls",
  links:[
   {href:"/admin/finance-controls",label:"Accounting controls"}
  ]
 }
];

export default function FinanceNav(){

 const pathname=usePathname();
 const router=useRouter();

 async function signOut(){

  const response=await fetch(
   "/api/admin-session/logout",
   {
    method:"POST",
    credentials:"same-origin"
   }
  );

  if(response.ok){
   router.replace("/admin/finance-login");
   router.refresh();
  }else{
   alert("Sign out failed. Please try again.");
  }
 }

 return (

  <nav
   aria-label="Walkify Finance"
   className="rs-finance-nav"
  >

   <div className="rs-finance-brand">

    <Link href="/admin">
     Walkify
    </Link>

    <span>Finance & Governance</span>

   </div>

   <div className="rs-finance-groups">

    {groups.map(group=>{

     const active=group.links.some(
      item=>pathname===item.href
     );

     if(group.links.length===1){

      const item=group.links[0];

      return (
       <Link
        key={group.label}
        href={item.href}
        aria-current={active?"page":undefined}
        className={
         "rs-finance-tab"+(active?" active":"")
        }
       >
        {group.label}
       </Link>
      );
     }

     return (

      <details
       key={group.label}
       className="rs-finance-dropdown"
      >

       <summary
        className={
         "rs-finance-tab"+(active?" active":"")
        }
       >
        {group.label}
        <span aria-hidden="true"> ▾</span>
       </summary>

       <div className="rs-finance-menu">

        {group.links.map(item=>(

         <Link
          key={item.href}
          href={item.href}
          aria-current={
           pathname===item.href?"page":undefined
          }
          onClick={event=>{
           event.currentTarget
            .closest("details")
            ?.removeAttribute("open");
          }}
         >
          {item.label}
         </Link>

        ))}

       </div>

      </details>

     );

    })}

   </div>

   <button
    type="button"
    className="rs-finance-signout"
    onClick={()=>void signOut()}
   >
    Sign out
   </button>

   <style jsx global>{`

    .rs-finance-nav {
     display:flex;
     align-items:center;
     flex-wrap:wrap;
     gap:18px;
     padding:16px 24px;
     background:#fff;
     border-bottom:1px solid #e2e8f0;
     font-family:Inter,"Segoe UI",Arial,sans-serif;
     color:#172b3a;
    }

    .rs-finance-brand {
     display:flex;
     flex-direction:column;
     gap:4px;
     min-width:165px;
    }

    .rs-finance-brand a {
     color:#172b3a;
     font-size:18px;
     font-weight:750;
     text-decoration:none;
    }

    .rs-finance-brand span {
     color:#64748b;
     font-size:11px;
     font-weight:500;
    }

    .rs-finance-groups {
     display:flex;
     align-items:center;
     flex-wrap:wrap;
     gap:6px;
     flex:1;
    }

    .rs-finance-tab {
     display:inline-flex;
     align-items:center;
     gap:5px;
     padding:10px 13px;
     border-radius:8px;
     color:#475569;
     font-size:13px;
     font-weight:600;
     text-decoration:none;
     cursor:pointer;
     list-style:none;
     white-space:nowrap;
    }

    .rs-finance-tab::-webkit-details-marker {
     display:none;
    }

    .rs-finance-tab:hover {
     background:#f5f7fa;
     color:#172b3a;
    }

    .rs-finance-tab.active {
     color:#0f766e;
     background:#f0fdfa;
    }

    .rs-finance-dropdown {
     position:relative;
    }

    .rs-finance-menu {
     position:absolute;
     top:calc(100% + 6px);
     left:0;
     min-width:235px;
     z-index:50;
     padding:7px;
     background:#fff;
     border:1px solid #e2e8f0;
     border-radius:10px;
     box-shadow:0 8px 24px rgba(23,43,58,.10);
    }

    .rs-finance-menu a {
     display:block;
     padding:11px 12px;
     border-radius:6px;
     color:#334155;
     font-size:13px;
     text-decoration:none;
    }

    .rs-finance-menu a:hover,
    .rs-finance-menu a[aria-current="page"] {
     color:#0f766e;
     background:#f0fdfa;
    }

    .rs-finance-signout {
     padding:9px 14px;
     border:1px solid #cbd5e1;
     border-radius:8px;
     background:#fff;
     color:#475569;
     font-size:13px;
     cursor:pointer;
    }

    @media(max-width:900px){
     .rs-finance-nav {
      padding:14px;
      gap:12px;
     }

     .rs-finance-groups {
      flex-basis:100%;
      order:3;
     }

     .rs-finance-signout {
      margin-left:auto;
     }
    }

   `}</style>

  </nav>

 );
}