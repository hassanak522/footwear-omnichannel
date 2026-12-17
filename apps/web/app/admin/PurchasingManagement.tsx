'use client';

/* R16C_UNIFIED_PURCHASING_CUTOVER */

import type { FocusProps } from './EnterpriseRecordFocus';

const operations = [
  {
    title: 'Suppliers and commercial contracts',
    description:
      'Manage supplier profiles, commercial restrictions, negotiated rates and purchasing terms.'
  },
  {
    title: 'Carton-first purchase requisitions',
    description:
      'Prepare footwear purchases using predefined cartons, custom carton compositions and individual SKU quantities.'
  },
  {
    title: 'Independent purchasing approvals',
    description:
      'Submit requisitions for authorized review and approval before purchase order conversion.'
  },
  {
    title: 'Purchase order execution',
    description:
      'Convert approved requisitions into controlled purchase orders and prepare purchasing documents.'
  },
  {
    title: 'Warehouse receiving and quality inspection',
    description:
      'Record controlled goods receipts, inspect received merchandise and process authorized inventory acceptance.'
  },
  {
    title: 'Procurement financial controls',
    description:
      'Use the centralized procurement execution workflow for purchasing evidence and downstream financial operations.'
  }
];

export default function PurchasingManagement(
  _props: FocusProps
) {
  return (
    <section
      aria-label="Unified purchasing workspace"
      style={{
        display: 'grid',
        gap: 20
      }}
    >
      <header>
        <h2>Purchasing and Procurement</h2>

        <p>
          All new purchasing operations are managed
          through the unified procurement workspace.
        </p>
      </header>

      <div
        style={{
          border: '1px solid #cbd5e1',
          borderRadius: 12,
          padding: 24
        }}
      >
        <h3>Centralized purchasing operations</h3>

        <p>
          Create purchase requisitions, manage suppliers,
          obtain approvals, generate purchase orders and
          coordinate warehouse receiving from one workspace.
        </p>

        <a
          href="/procurement"
          style={{
            display: 'inline-block',
            background: '#0f766e',
            color: '#ffffff',
            padding: '12px 20px',
            borderRadius: 8,
            textDecoration: 'none',
            fontWeight: 600
          }}
        >
          Open Procurement Workspace
        </a>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns:
            'repeat(auto-fit,minmax(min(100%,280px),1fr))',
          gap: 14
        }}
      >
        {operations.map(operation => (
          <article
            key={operation.title}
            style={{
              border: '1px solid #cbd5e1',
              borderRadius: 10,
              padding: 18
            }}
          >
            <h3 style={{ marginTop: 0 }}>
              {operation.title}
            </h3>

            <p>{operation.description}</p>
          </article>
        ))}
      </div>
    </section>
  );
}