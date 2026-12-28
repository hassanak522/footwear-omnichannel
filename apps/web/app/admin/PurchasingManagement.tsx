'use client';

import type {FocusProps} from './EnterpriseRecordFocus';
import ProcurementPage from '../procurement/page';

// Old favourites and workspaceTab links still resolve without a redirect loop.
export default function PurchasingManagement(_props:FocusProps){
 return <ProcurementPage/>;
}
