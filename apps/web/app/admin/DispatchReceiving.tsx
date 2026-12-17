'use client';

import TransferManagement from './TransferManagement';

// R17: a single operational workflow for warehouse and branch transfers.
// All lifecycle actions, scans, role gates and reconciliation are shared.
export default function DispatchReceiving(){
 return <TransferManagement operationsOnly/>;
}
