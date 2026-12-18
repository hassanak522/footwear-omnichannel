
'use client';

import type {FocusProps} from './EnterpriseRecordFocus';

// Historical purchasing entry retained as a canonical handoff.
export default function PurchasingManagement(_props:FocusProps){

 return <section className="card stack"
  aria-label="Unified purchasing workspace">

  <h2>Purchasing workspace</h2>

  <p>
   Manage suppliers, carton and individual-SKU requisitions,
   approvals, purchase orders, receiving and supplier evidence
   in the unified procurement workspace.
  </p>

  <div className="row">
   <a href="/procurement"
    style={{
     display:'inline-block',
     background:'#0f766e',
     color:'#fff',
     padding:'12px 18px',
     borderRadius:8,
     textDecoration:'none',
     fontWeight:600
    }}>
    Open procurement
   </a>
  </div>

 </section>;
}
