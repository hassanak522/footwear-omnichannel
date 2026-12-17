
import Link from 'next/link';

const workspaces=[
 {
  title:'Sales and merchandise returns',
  description:'Review retail sales, returns and daily branch reconciliation.',
  href:'/admin/retail'
 },
 {
  title:'Corrective actions',
  description:'Manage assigned work, deadlines and completion evidence.',
  href:'/retail-ops/corrective-actions'
 },
 {
  title:'Retail finance',
  description:'Review branch financial activity and reconciliation.',
  href:'/admin/retail-finance'
 },
 {
  title:'Historical performance',
  description:'Review historical retail finance reports.',
  href:'/admin/retail-finance/historical'
 },
 {
  title:'Finance investigations',
  description:'Review retail financial exceptions and casework.',
  href:'/admin/retail-finance/cases'
 },
 {
  title:'Branch workforce',
  description:'Access authorized workforce management functions.',
  href:'/branch/workforce'
 }
];

export default function RetailOperationsPage(){

 return (
  <main data-wf-u2-page="retail-ops">
   <div data-wf-u2-heading="true" className="wf-ui-heading">
    <div className="wf-ui-eyebrow">Retail and POS</div>
    <h1 data-wf-u2-title="true">Retail Operations</h1>
    <p>
     Access sales, returns, reconciliation,
     accountability and workforce workspaces.
     Destination-specific access controls remain active.
    </p>
   </div>

   <h2>Operational workspaces</h2>

   <div className="wf-ui-workspace-links">
    {workspaces.map(workspace=>(
     <Link
      key={workspace.href}
      href={workspace.href}
      prefetch={false}
      className="wf-ui-workspace-link"
     >
      <strong>{workspace.title}</strong>
      <p>{workspace.description}</p>
      <span>Open workspace</span>
     </Link>
    ))}
   </div>

   <div className="wf-ui-feedback">
    <strong>Operational integrity</strong>
    <p>
     Merchandise returns, monetary refunds,
     corrective action completion and workforce
     changes remain independently controlled.
    </p>
   </div>

   <p>
    <Link
     href="/admin"
     prefetch={false}
     className="wf-ui-text-link"
    >
     Return to main workspace
    </Link>
   </p>
  </main>
 );

}
