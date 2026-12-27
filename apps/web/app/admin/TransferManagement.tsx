'use client';

import {readRegisterPages} from '../register-pages';


import {
 RecordFocusBanner
} from './EnterpriseRecordFocus';
import type {FocusProps} from './EnterpriseRecordFocus';

/* R14D2_SCAN_INTEGRATION */
import InventoryBarcodeScanner,{ReceiptBarcodeScanner}
 from './InventoryBarcodeScanner';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {buildTransferDraft,TransferCartonBuilder,TransferCartonSummary,TransferCartonReceiptFill} from './TransferCartons';
import type {CartonDraft} from './TransferCartons';

type Row = Record<string, any>;
type TransferLine = {
  variantId: string;
  quantity: number;
};

type ReceiptLine = {
  variantId: string;
  receivedQty: number;
  damagedQty: number;
};

const API = '/api/v1';

const panel: React.CSSProperties = {
  border: '1px solid #cbd5e1',
  borderRadius: 10,
  padding: 16,
  marginBottom: 16,
};

const input: React.CSSProperties = {
  width: '100%',
  padding: 9,
  border: '1px solid #94a3b8',
  borderRadius: 6,
  background: 'transparent',
  color: 'inherit',
};

const button: React.CSSProperties = {
  padding: '9px 14px',
  border: '1px solid #94a3b8',
  borderRadius: 6,
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  marginRight: 8,
  marginBottom: 8,
};

const row: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 12,
  alignItems: 'end',
};

const cell: React.CSSProperties = {
  flex: '1 1 200px',
  minWidth: 170,
};

async function request(
  path: string,
  method = 'GET',
  body?: unknown,
) {
  const response = await fetch(API + path, {
    method,
    credentials: 'include',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body) }),
  });

  const raw = await response.text();

  let result: any;
  try {
    result = raw ? JSON.parse(raw) : null;
  } catch {
    result = raw;
  }

  if (!response.ok) {
    const message = Array.isArray(result?.message)
      ? result.message.join('; ')
      : result?.message || `HTTP ${response.status}`;

    throw new Error(message);
  }

  return result;
}

function asArray(value: unknown): Row[] {
  return Array.isArray(value) ? value : [];
}

function variantLabel(variant: Row): string {
  const productName =
    variant.productTitle ||
    variant.product?.title ||
    variant.title ||
    'Product';

  return [
    productName,
    variant.sku,
    variant.size,
    variant.color,
  ].filter(Boolean).join(' / ');
}

function remaining(item: Row): number {
  return Math.max(
    0,
    Number(item.dispatchedQty || 0) -
    Number(item.receivedQty || 0) -
    Number(item.damagedQty || 0) -
    Number(item.shortageQty || 0),
  );
}

/* R4-E3 STATUS INDICATORS */
const transferStatusInfo: Record<string, {
  label: string;
  description: string;
  background: string;
  color: string;
}> = {
  REQUESTED: {
    label: 'Requested',
    description: 'Awaiting source-location approval.',
    background: '#dbeafe',
    color: '#1e40af',
  },
  APPROVED: {
    label: 'Approved',
    description: 'Stock reserved and awaiting dispatch.',
    background: '#fef3c7',
    color: '#92400e',
  },
  PICKING: {
    label: 'Picking',
    description: 'Picking in progress.',
    background: '#e0e7ff',
    color: '#3730a3',
  },
  DISPATCHED: {
    label: 'Dispatched',
    description: 'Stock dispatched; awaiting destination receipt.',
    background: '#ffedd5',
    color: '#9a3412',
  },
  PARTIALLY_RECEIVED: {
    label: 'Partially received',
    description: 'Some dispatched quantities remain outstanding.',
    background: '#fef3c7',
    color: '#92400e',
  },
  RECEIVED: {
    label: 'Received',
    description: 'All dispatched quantities accounted for.',
    background: '#dcfce7',
    color: '#166534',
  },
  SHORTAGE_CLOSED: {
    label: 'Shortage closed',
    description: 'Outstanding quantities recorded as shortages.',
    background: '#f3e8ff',
    color: '#6b21a8',
  },
  CANCELLED: {
    label: 'Cancelled',
    description: 'Transfer cancelled before dispatch.',
    background: '#f1f5f9',
    color: '#475569',
  },
};

function TransferStatusBadge({ status }: { status: string }) {
  const info = transferStatusInfo[status];

  return (
    <span
      style={{
        display: 'inline-block',
        padding: '5px 10px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 700,
        background: info?.background || '#f1f5f9',
        color: info?.color || '#334155',
      }}
      title={info?.description || status}
    >
      {info?.label || status}
    </span>
  );
}
export default function TransferManagement({
  recordFocus,onClearFocus,operationsOnly=false
 }:FocusProps & {operationsOnly?:boolean}) {
  const [transfers, setTransfers] = useState<Row[]>([]);
  const [locations, setLocations] = useState<Row[]>([]);
  const [variants, setVariants] = useState<Row[]>([]);
  const [stockChannel,setStockChannel]=useState<'RETAIL'|'NON_TRADE'>('RETAIL');
  const operationalClasses=['PACKAGING','CONSUMABLE','FIXED_ASSET'];
  const [operationalCatalogError,setOperationalCatalogError]=useState('');
  const draftVariants=variants.filter(v=>v.active!==false&&v.productActive!==false&&(stockChannel==='NON_TRADE'?operationalClasses.includes(v.itemClass):['FOOTWEAR','ACCESSORY'].includes(v.itemClass)));

  const [direction, setDirection] = useState<'OUTGOING'|'INCOMING'>('OUTGOING');
  const [sourceId, setSourceId] = useState('');
  const [destinationId, setDestinationId] = useState('');

  const [lines, setLines] = useState<TransferLine[]>([
    { variantId: '', quantity: 1 },
  ]);
  const [cartons,setCartons]=useState<CartonDraft[]>([]);
  const operationLock=useRef(false);
  const detailSequence=useRef(0);
  const [sourcePreview,setSourcePreview]=useState<{locationId:string;rows:Row[]}|null>(null);
  const [sourcePreviewError,setSourcePreviewError]=useState('');

  const [selectedId, setSelectedId] = useState('');
  const [details, setDetails] = useState<Row | null>(null);

  const [staffRoles,setStaffRoles]=useState<string[]>([]);

  useEffect(()=>{
    let active=true;

    fetch('/api/admin-session/status',{
      cache:'no-store',
      credentials:'same-origin'
    })
    .then(async response=>{
      if(!response.ok)return;

      const identity=await response.json();

      if(active && Array.isArray(identity.roles)){
        setStaffRoles(identity.roles);
      }
    })
    .catch(()=>{});

    return ()=>{active=false};
  },[]);

  const isHQ=staffRoles.includes('SUPER_ADMIN');

  const isWarehouse=staffRoles.includes('WAREHOUSE_MANAGER');
  const isRetailCentral=staffRoles.includes('RETAIL_CENTRAL_OPERATOR');

  const isBranch=staffRoles.includes('BRANCH_MANAGER');

  const sourceAssigned=Boolean(details &&
    locations.some(l=>
      l.id===details.sourceId &&
      l.assigned===true
    )
  );

  const destinationAssigned=Boolean(details &&
    locations.some(l=>
      l.id===details.destinationId &&
      l.assigned===true
    )
  );

  const canManageSource=
    isHQ || ((isWarehouse || isBranch) && sourceAssigned);

  const canReceiveDestination=
    isHQ || ((isWarehouse || isBranch) && destinationAssigned);

  const physicalBranchTransfer=Boolean(details&&
    !String(details.transferNumber||'').startsWith('EC2-')&&
    (details.source?.type||locations.find(l=>l.id===details.sourceId)?.type)==='WAREHOUSE'&&
    (details.destination?.type||locations.find(l=>l.id===details.destinationId)?.type)==='BRANCH'
  );
  const routineDispatch=Boolean(physicalBranchTransfer&&canManageSource&&(isHQ||isRetailCentral)&&details?.status==='REQUESTED');
  const canScanDispatch=Boolean(canManageSource&&(details?.status==='APPROVED'||routineDispatch));
  const ownerShortageRequired=physicalBranchTransfer&&isRetailCentral&&!isHQ;
  const canCloseShortage=
    isHQ || (isWarehouse && sourceAssigned && !ownerShortageRequired);

  /* R14D4_WAREHOUSE_BARCODE */
  const [dispatchScans,setDispatchScans]=
    useState<Record<string,number>>({});

  const dispatchScanRef=useRef<Record<string,number>>({});

  function resetDispatchScans(){
    dispatchScanRef.current={};
    setDispatchScans({});
  }

  const dispatchItems=asArray(details?.items);

  const dispatchReady=Boolean(
    canScanDispatch &&
    dispatchItems.length>0 &&
    new Set(dispatchItems.map(x=>x.variantId)).size===
      dispatchItems.length &&
    dispatchItems.every(item=>
      Number.isSafeInteger(Number(item.requestedQty)) &&
      Number(item.requestedQty)>0 &&
      dispatchScans[item.variantId]===Number(item.requestedQty)
    )
  );

  function scanDispatch(variantId:string):void|string{

    if(busy||!canScanDispatch||!details){
      return 'Dispatch verification is unavailable.';
    }

    const matches=asArray(details.items).filter(
      item=>item.variantId===variantId
    );

    if(matches.length!==1){
      return 'Product does not uniquely belong to this transfer.';
    }

    const required=Number(matches[0].requestedQty);
    const current=dispatchScanRef.current[variantId]??0;

    if(!Number.isSafeInteger(required)||required<1||
       current>=required){
      return 'Required dispatch quantity already reached or invalid.';
    }

    const next={
      ...dispatchScanRef.current,
      [variantId]:current+1
    };

    dispatchScanRef.current=next;
    setDispatchScans(next);

  }

  function undoDispatchScan(variantId:string){

    if(busy)return;

    const current=dispatchScanRef.current[variantId]??0;

    const next={
      ...dispatchScanRef.current,
      [variantId]:Math.max(0,current-1)
    };

    dispatchScanRef.current=next;
    setDispatchScans(next);

  }

  const [receipt, setReceipt] = useState<ReceiptLine[]>([]);
  const [shortageReason, setShortageReason] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [cancelRequest, setCancelRequest] = useState<{
    transferId: string;
    reason: string;
    key: string;
  } | null>(null);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('OPEN');

  // R4-E2 RETRY PROTECTION
  // Retain the same key for an identical operation until it succeeds.
  const pendingOperations = useRef<Map<string, string>>(new Map());

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const variantMap = useMemo(
    () => new Map(variants.map(v => [v.id, v])),
    [variants],
  );

  const locationMap = useMemo(
    () => new Map(locations.map(l => [l.id, l])),
    [locations],
  );

  const load = useCallback(async () => {
    const [t, l, p] = await Promise.all([
      readRegisterPages(request,operationsOnly?'/transfers?view=OPEN':'/transfers',200),
      request('/inventory/transfer-counterparties'),
      request('/catalog/products'),
    ]);

    setTransfers(asArray(t));
    setLocations(asArray(l));

    const products = asArray(p);

    const mapped:Row[]=products.flatMap(product =>
        asArray(product.variants).map(variant => ({
          ...variant,
          productTitle: product.title,
          productId: product.id,
          productActive: product.active,
          itemClass: product.enterpriseItemClass,
        })),
      );
    const all=new Map<string,Row>(mapped.map(v=>[v.id,v]));
    setOperationalCatalogError('');
    try{const supplies=await request('/operational-supplies/catalog');for(const variant of asArray(supplies))if(!all.has(variant.id))all.set(variant.id,variant);}catch(e:any){setOperationalCatalogError(e.message);}
    setVariants(Array.from(all.values()));
  }, [operationsOnly]);

  useEffect(() => {
    load().catch(e => setError(e.message));
  }, [load]);

  const canInspectSource=Boolean(sourceId&&(isHQ||locations.some(l=>l.id===sourceId&&l.assigned===true)));
  useEffect(()=>{
    let active=true;
    setSourcePreview(null);setSourcePreviewError('');
    if(operationsOnly||!canInspectSource)return;
    request('/inventory/balances?locationId='+encodeURIComponent(sourceId))
      .then(data=>{if(active)setSourcePreview({locationId:sourceId,rows:asArray(data)});})
      .catch(e=>{if(active)setSourcePreviewError(e.message);});
    return()=>{active=false;};
  },[sourceId,canInspectSource,operationsOnly,transfers]);

  let draftPreview:ReturnType<typeof buildTransferDraft>|null=null;
  try{draftPreview=buildTransferDraft(cartons,lines);}catch{/* Incomplete draft. */}
  const sourceBalanceMap=new Map((sourcePreview?.locationId===sourceId?sourcePreview.rows:[]).map(b=>[b.variantId,b]));

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();

    return transfers.filter(t => {

      if(recordFocus?.kind==='transfer'){
       return t.id===recordFocus.id;
      }
      if (status === 'OPEN' ? !['REQUESTED','APPROVED','PICKING','DISPATCHED','PARTIALLY_RECEIVED'].includes(t.status) : status !== 'ALL' && t.status !== status) {
        return false;
      }

      const source = locationMap.get(t.sourceId);
      const destination = locationMap.get(t.destinationId);

      const searchable = [
        t.transferNumber,
        t.status,
        source?.name,
        source?.code,
        destination?.name,
        destination?.code,
      ].join(' ').toLowerCase();

      return searchable.includes(q);
    });
  }, [transfers, search, status, locationMap,recordFocus]);

  async function openTransfer(id: string) {
    if(operationLock.current)return;
    const sequence=++detailSequence.current;
    setError('');
    setNotice('');

    try {
      const transfer = await request(
        `/transfers/${encodeURIComponent(id)}`,
      );

      if(sequence!==detailSequence.current||operationLock.current)return;
      resetDispatchScans();
      setShortageReason('');setCancelReason('');
      setSelectedId(id);
      setDetails(transfer);

      setReceipt(
        asArray(transfer.items).map(item => ({
          variantId: item.variantId,
          receivedQty: 0,
          damagedQty: 0,
        })),
      );
    } catch (e: any) {
      if(sequence===detailSequence.current)setError(e.message);
    }
  }

  async function perform(
    path: string,
    body: unknown,
    confirmation?: string,
  ) {
    if(operationLock.current)return;
    if (confirmation && !window.confirm(confirmation)) {
      return;
    }

    operationLock.current=true;
    detailSequence.current++;
    setBusy(true);
    setError('');
    setNotice('');

    try {
      const original = body as Record<string, unknown>;
      const { idempotencyKey: _ignoredKey, ...payload } = original;
      const signature = JSON.stringify({ path, payload });

      let key = pendingOperations.current.get(signature);
      if (!key) {
        key = crypto.randomUUID();
        pendingOperations.current.set(signature, key);
      }

      const protectedBody = {
        ...payload,
        idempotencyKey: key,
      };

      await request(path, 'POST', protectedBody);
      // Keep the retry key until refreshed detail has replaced the submitted draft.
      await load();

      if (selectedId) {
        const updated = await request(
          `/transfers/${encodeURIComponent(selectedId)}`,
        );

        resetDispatchScans();
        setDetails(updated);

        setReceipt(
          asArray(updated.items).map(item => ({
            variantId: item.variantId,
            receivedQty: 0,
            damagedQty: 0,
          })),
        );
      }

      pendingOperations.current.delete(signature);
      /* R4-E3B OPERATION FEEDBACK */
      const operation = path.split('/').pop();

      const messages: Record<string, string> = {
        approve: 'Transfer approved. Source stock is reserved.',
        dispatch: 'Transfer dispatched. Awaiting destination receipt.',
        'retail-dispatch': 'Transfer approved and dispatched. Awaiting branch receipt.',
        'retail-receive': 'All verified good stock received. Branch inventory updated.',
        receive: 'Receipt recorded. Stock balances have been updated.',
        'close-shortage': 'Transfer shortage closed and recorded.',
      };

      setNotice(messages[operation || ''] ||
        'Transfer operation completed successfully.');
    } catch (e: any) {
      setError(e.message);
    } finally {
      operationLock.current=false;
      setBusy(false);
    }
  }

  async function createTransfer() {
    if(operationLock.current||busy)return;
    const source = locations.find(l => l.id === sourceId);
    const destination = locations.find(l => l.id === destinationId);

    if (!source || !destination || sourceId === destinationId) {
      setError('Select two different eligible locations.');
      return;
    }

    if (direction === 'OUTGOING' && source.assigned !== true) {
      setError('Select a source location assigned to your account.');
      return;
    }

    if (direction === 'INCOMING' && destination.assigned !== true) {
      setError('Select a destination branch assigned to your account.');
      return;
    }
    if (!sourceId || !destinationId) {
      setError('Select source and destination locations.');
      return;
    }

    if (sourceId === destinationId) {
      setError('Source and destination must differ.');
      return;
    }

    let draft:ReturnType<typeof buildTransferDraft>;
    try{draft=buildTransferDraft(cartons,lines);}
    catch(e){setError(e instanceof Error?e.message:'Invalid transfer draft.');return;}
         if(draft.items.some(item=>!draftVariants.some(v=>v.id===item.variantId&&v.active!==false))){setError('Select items in the current stock channel');return;}
const payload={sourceId,destinationId,items:draft.items,...(stockChannel==='NON_TRADE'?{stockChannel}:{}),...(draft.cartonPlan?{cartonPlan:draft.cartonPlan}:{})};
    const signature=JSON.stringify({path:'/transfers',payload});
    const key=pendingOperations.current.get(signature)||crypto.randomUUID();
    pendingOperations.current.set(signature,key);
    operationLock.current=true;
    detailSequence.current++;
    setBusy(true);setError('');setNotice('');
    let createdId='';
    try {
      const created=await request('/transfers','POST',{...payload,idempotencyKey:key});
      pendingOperations.current.delete(signature);
      setLines([{variantId:'',quantity:1}]);setCartons([]);
      createdId=String(created?.id??'');
      setNotice('Transfer request created.');
      await load();
    }catch(e:any){setError(e.message);}
    finally{operationLock.current=false;setBusy(false);}
    if(createdId){await openTransfer(createdId);setNotice('Transfer request created.');}
  }

  function action(
    name: string,
    confirmation: string,
  ) {
    if (!selectedId || !details || busy || !canManageSource) return;

    const dispatchAction=name==='dispatch'||name==='retail-dispatch';
    if(name==='retail-dispatch'&&!routineDispatch)return;
    if(dispatchAction&&(
      !canManageSource||
      !dispatchReady||
      !asArray(details.items).every(item=>
        dispatchScanRef.current[item.variantId]===
          Number(item.requestedQty)
      )
    )){
      setError('Scan and reconcile every requested unit before dispatch.');
      return;
    }

    const allowed: Record<string, string[]> = {
      approve: ['REQUESTED'],
      dispatch: ['APPROVED'],
      'retail-dispatch':['REQUESTED'],
    };

    if (!allowed[name]?.includes(String(details.status))) {
      setError('This action is not permitted in the current transfer status.');
      return;
    }

    perform(
      `/transfers/${encodeURIComponent(selectedId)}/${name}`,
      {
        idempotencyKey:crypto.randomUUID(),

        /* R14D5_DISPATCH_EVIDENCE */
        ...(dispatchAction?{
          items:asArray(details.items).map(item=>({
            variantId:item.variantId,
            scannedQty:dispatchScanRef.current[item.variantId]??0
          })).sort((a,b)=>a.variantId.localeCompare(b.variantId))
        }:{})
      },
      confirmation,
    );
  }

  function submitReceipt() {
    if (!selectedId || !details || busy || !canReceiveDestination) return;

    if (!['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(String(details.status))) {
      setError('Only dispatched transfers can receive stock.');
      return;
    }

    const items = receipt.map(line => ({
      variantId: line.variantId,
      receivedQty: Number(line.receivedQty),
      damagedQty: Number(line.damagedQty),
    }));

    if (items.some(line =>
      !Number.isInteger(line.receivedQty) ||
      !Number.isInteger(line.damagedQty) ||
      line.receivedQty < 0 ||
      line.damagedQty < 0
    )) {
      setError('Receipt quantities must be nonnegative integers.');
      return;
    }

    const total = items.reduce(
      (sum, line) => sum + line.receivedQty + line.damagedQty,
      0,
    );

    if (total < 1) {
      setError('Enter at least one received or damaged unit.');
      return;
    }

    for (const line of items) {
      const original = asArray(details.items).find(
        item => item.variantId === line.variantId,
      );

      if (
        !original ||
        line.receivedQty + line.damagedQty > remaining(original)
      ) {
        setError('Receipt exceeds outstanding dispatched stock.');
        return;
      }
    }

    perform(
      `/transfers/${encodeURIComponent(selectedId)}/receive`,
      {
        items,
        idempotencyKey: crypto.randomUUID(),
      },
      'Confirm the physical quantities received at this branch?',
    );
  }

  const canReceiveAllGood=Boolean(physicalBranchTransfer&&canReceiveDestination&&(isHQ||isBranch)&&
    details?.status==='DISPATCHED'&&asArray(details.items).length>0&&
    asArray(details.items).every(item=>Number(item.dispatchedQty)>0&&Number(item.dispatchedQty)===Number(item.requestedQty)&&
      Number(item.receivedQty)===0&&Number(item.damagedQty)===0&&Number(item.shortageQty)===0)&&
    receipt.every(item=>item.receivedQty===0&&item.damagedQty===0)
  );
  function receiveAllGood(){
    if(!selectedId||!details||busy||!canReceiveAllGood)return;
    const items=asArray(details.items).map(item=>({
      variantId:item.variantId,receivedQty:Number(item.dispatchedQty),damagedQty:0
    })).sort((a,b)=>a.variantId.localeCompare(b.variantId));
    const total=items.reduce((n,item)=>n+item.receivedQty,0);
    perform('/transfers/'+encodeURIComponent(selectedId)+'/retail-receive',{
      items,confirmedGoodStock:true
    },'Confirm that you physically counted all '+total+' units across '+items.length+' SKUs and checked that none are damaged or missing. Post the verified full receipt now? If any quantity differs, cancel and enter the actual quantities below.');
  }

  async function cancelTransfer() {
    if (!selectedId || !details || busy || operationLock.current || !canManageSource) return;

    const reason = cancelReason.trim();

    if (reason.length < 10) {
      setError('Cancellation reason must contain at least 10 characters.');
      return;
    }

    if (!['REQUESTED', 'APPROVED'].includes(details.status)) {
      setError('This transfer can no longer be cancelled.');
      return;
    }

    if (!window.confirm(
      'Cancel this transfer? Approved reservations will be released.'
    )) {
      return;
    }

    const existing =
      cancelRequest?.transferId === selectedId &&
      cancelRequest?.reason === reason
        ? cancelRequest
        : null;

    const pending = existing || {
      transferId: selectedId,
      reason,
      key: crypto.randomUUID(),
    };

    operationLock.current=true;
    detailSequence.current++;
    setCancelRequest(pending);
    setBusy(true);
    setError('');
    setNotice('');

    try {
      await request(
        `/transfers/${encodeURIComponent(selectedId)}/cancel`,
        'POST',
        {
          reason,
          idempotencyKey: pending.key,
        },
      );

      const updated = await request(
        `/transfers/${encodeURIComponent(selectedId)}`,
      );

      setDetails(updated);
      await load();

      setCancelRequest(null);
      setCancelReason('');
      setNotice('Transfer cancelled successfully.');
    } catch (e: any) {
      setError(e.message);
    } finally {
      operationLock.current=false;
      setBusy(false);
    }
  }
  function closeShortage() {
    if (!selectedId || !details || busy || !canCloseShortage) return;

    if (!['DISPATCHED','PARTIALLY_RECEIVED'].includes(String(details.status))) {
      setError('Shortage closure requires a dispatched or partially received transfer.');
      return;
    }

    if (shortageReason.trim().length < 10) {
      setError('Enter a shortage reason of at least 10 characters.');
      return;
    }

    perform(
      `/transfers/${encodeURIComponent(selectedId)}/close-shortage`,
      {
        reason: shortageReason.trim(),
        idempotencyKey: crypto.randomUUID(),
      },
      'Close this transfer with its remaining units recorded as shortages?',
    );
  }

  const activeLocations = locations.filter(l => l.active !== false);

  const assignedLocations = activeLocations.filter(
    l => l.assigned === true,
  );

  const sources = activeLocations.filter(l =>
    (l.type === 'WAREHOUSE' || l.type === 'BRANCH') &&
    (direction === 'INCOMING' || l.assigned === true)
  );

  const destinations = activeLocations.filter(l =>
    l.type === 'BRANCH' &&
    (direction === 'OUTGOING' || l.assigned === true)
  );

  const assignedSources = assignedLocations.filter(
    l => l.type === 'WAREHOUSE' || l.type === 'BRANCH'
  );

  const assignedBranches = assignedLocations.filter(
    l => l.type === 'BRANCH'
  );

  useEffect(() => {
    if (!locations.length) return;

    if (direction === 'OUTGOING') {
      const own = locations.filter(l =>
        l.active !== false &&
        l.assigned === true &&
        ['WAREHOUSE','BRANCH'].includes(l.type)
      );

      if (own.length === 1) setSourceId(own[0].id);
    } else {
      const own = locations.filter(l =>
        l.active !== false &&
        l.assigned === true &&
        l.type === 'BRANCH'
      );

      if (own.length === 1) setDestinationId(own[0].id);
    }
  }, [locations, direction]);

  return (
    <section className="stack">
      <h2>{operationsOnly?'Dispatch & receiving':'Warehouse & Branch Transfers'}</h2>

      <p className="muted">
        {isHQ||isRetailCentral?'For routine warehouse-to-branch transfers, scan the requested stock and approve & dispatch in one action.':'Request or receive stock at your assigned branch. Confirm actual good and damaged quantities.'}
      </p>

      {error && (
        <div role="alert" style={{ ...panel, borderColor: '#dc2626' }}>
          {error}
        </div>
      )}

      {notice && (
        <div role="status" style={panel}>
          {notice}
        </div>
      )}

      {!operationsOnly&&<details style={panel}>
        <summary style={{fontWeight:600,cursor:'pointer'}}>New stock transfer</summary>
        <h3>Create transfer request</h3>
        <label>Stock category <select style={input} value={stockChannel} disabled={busy} onChange={e=>{if((cartons.length||lines.some(l=>l.variantId))&&!window.confirm('Change category and clear the current draft?'))return;setStockChannel(e.target.value as 'RETAIL'|'NON_TRADE');setLines([{variantId:'',quantity:1}]);setCartons([]);}}><option value="RETAIL">Retail merchandise</option><option value="NON_TRADE">Operational supplies and equipment</option></select></label>

        <div className="rs-transfer-direction">
          <button
            type="button"
            className={direction === 'OUTGOING' ? 'active' : 'secondary'}
            disabled={busy || assignedSources.length === 0}
            onClick={() => {
              setSourceId('');
              setDestinationId('');
              setDirection('OUTGOING');
              setError('');
            }}
          >
            Send stock
          </button>

          {isBranch&&!isHQ&&!isWarehouse?<a href="/admin?workspaceTab=Stock%20requests">Request incoming stock</a>:<button
            type="button"
            className={direction === 'INCOMING' ? 'active' : 'secondary'}
            disabled={busy || assignedBranches.length === 0}
            onClick={() => {
              setSourceId('');
              setDestinationId('');
              setDirection('INCOMING');
              setError('');
            }}
          >
            Request incoming stock
          </button>}
        </div>

        <p className="muted">
          {direction === 'OUTGOING'
            ? 'Send stock from a location assigned to your account.'
            : 'Request stock from another location for your assigned branch.'}
        </p>

        <div style={row}>
          <label style={cell}>
            Source location
            <select
              style={input}
              value={sourceId}
              disabled={busy || (direction === 'OUTGOING' && assignedSources.length === 1)}
              onChange={e => {
                setSourceId(e.target.value);
                if (e.target.value === destinationId) setDestinationId('');
              }}
            >
              <option value="">Select source</option>
              {sources.filter(l => l.id !== destinationId).map(l => (
                <option key={l.id} value={l.id}>
                  {l.code} - {l.name}
                </option>
              ))}
            </select>
          </label>

          <label style={cell}>
            Destination branch
            <select
              style={input}
              value={destinationId}
              disabled={busy || (direction === 'INCOMING' && assignedBranches.length === 1)}
              onChange={e => {
                setDestinationId(e.target.value);
                if (e.target.value === sourceId) setSourceId('');
              }}
            >
              <option value="">Select branch</option>
              {destinations
                .filter(l => l.id !== sourceId)
                .map(l => (
                  <option key={l.id} value={l.id}>
                    {l.code} - {l.name}
                  </option>
                ))}
            </select>
          </label>
        </div>

        {stockChannel==='NON_TRADE'&&operationalCatalogError&&<p role="alert">Operational catalog unavailable: {operationalCatalogError}</p>}
        {stockChannel==='RETAIL'&&<TransferCartonBuilder variants={draftVariants} groups={cartons} setGroups={setCartons} loose={lines} disabled={busy||!sourceId||!destinationId}/>}
        <h4>{stockChannel==='RETAIL'?'Loose pairs / individual SKUs':'Operational item quantities (base units)'}</h4>

        <InventoryBarcodeScanner
         variants={draftVariants
 .filter(v=>typeof v.id==='string'&&v.id.length>0)
 .map(v=>({
  id:String(v.id),
  barcode:typeof v.barcode==='string'?v.barcode:undefined,
  sku:typeof v.sku==='string'?v.sku:undefined,
  active:v.active!==false
 }))}
         disabled={busy||!sourceId||!destinationId}
         label="Scan product into transfer (+1)"
         onMatch={variant=>{

          const existing=lines.find(
           line=>line.variantId===variant.id
          );

          if(existing&&(
           !Number.isSafeInteger(existing.quantity)||
           existing.quantity<1||
           existing.quantity>=2147483647
          )){
           return 'Invalid transfer quantity.';
          }

          setLines(old=>{

           if(old.some(line=>line.variantId===variant.id)){
            return old.map(line=>
             line.variantId===variant.id
              ?{...line,quantity:line.quantity+1}
              :line
            );
           }

           const empty=old.findIndex(line=>!line.variantId);

           if(empty>=0){
            return old.map((line,index)=>
             index===empty
              ?{variantId:variant.id,quantity:1}
              :line
            );
           }

           return [
            ...old,
            {variantId:variant.id,quantity:1}
           ];

          });

         }}
        />

        {lines.map((line, index) => (
          <div key={index} style={row}>
            <label style={{ flex: '3 1 250px' }}>
              Product / SKU
              <select
                style={input}
                value={line.variantId}
                disabled={busy}
                onChange={e => setLines(old =>
                  old.map((x, i) =>
                    i === index
                      ? { ...x, variantId: e.target.value }
                      : x
                  )
                )}
              >
                <option value="">Select variant</option>
                {draftVariants
                  .filter(v => v.active !== false)
                  .map(v => (
                    <option key={v.id} value={v.id}>
                      {variantLabel(v)}
                    </option>
                  ))}
              </select>
            </label>

            <label style={cell}>
              Quantity
              <input
                style={input}
                type="number"
                min={1}
                step={1}
                value={line.quantity}
                disabled={busy}
                onChange={e => setLines(old =>
                  old.map((x, i) =>
                    i === index
                      ? { ...x, quantity: Number(e.target.value) }
                      : x
                  )
                )}
              />
            </label>

            <button
              style={button}
              disabled={busy || lines.length === 1}
              onClick={() => setLines(old =>
                old.filter((_, i) => i !== index)
              )}
            >
              Remove
            </button>
          </div>
        ))}

        <button
          style={button}
          disabled={busy}
          onClick={() => setLines(old => [
            ...old,
            { variantId: '', quantity: 1 },
          ])}
        >
          + Add product
        </button>

        {draftPreview&&<div style={panel}>
          <strong>{draftPreview.items.reduce((sum,l)=>sum+l.quantity,0)} total {stockChannel==='RETAIL'?'pairs':'units'} across {draftPreview.items.length} SKUs</strong>
          {sourcePreviewError&&<p role="alert">Source preview unavailable: {sourcePreviewError}</p>}
          {canInspectSource&&sourcePreview?.locationId===sourceId&&<div style={{overflowX:'auto'}}>
            <table><thead><tr><th>SKU</th><th>Requested</th><th>Uncommitted at source</th><th>Preview</th></tr></thead><tbody>{draftPreview.items.map(l=>{
              const b=sourceBalanceMap.get(l.variantId);
              const value=stockChannel==='NON_TRADE'?b?.nonTradeAvailable:b?.uncommittedAvailable;
              const available=b?.integrityValid===true&&Number.isSafeInteger(value)?value:0;
              return <tr key={l.variantId}><td>{variantLabel(variantMap.get(l.variantId)||{sku:l.variantId})}</td><td>{l.quantity}</td><td>{available}</td><td>{available>=l.quantity?'Available':b?.integrityValid===false?'Review stock integrity':'Insufficient'}</td></tr>;
            })}</tbody></table>
            <p className="muted">Availability is a current preview only. The secured approval transaction rechecks protected inventory and reserves stock.</p>
          </div>}
          {!canInspectSource&&<p className="muted">Source balance details are not available outside your assigned locations. The source manager verifies availability on approval.</p>}
        </div>}
        <button
          style={button}
          disabled={busy||!draftPreview||!sourceId||!destinationId}
          onClick={createTransfer}
        >
          Create transfer
        </button>
      </details>}

      <div style={panel}>
        <h3>{operationsOnly?'Open transfer work queue':'Transfer register'}</h3>
        <p className="muted">Open a record to dispatch, receive or review stock. Open transfers are shown by default; select All to see history.</p>
        {operationsOnly&&<div className="grid">{[
          ['Awaiting warehouse action',transfers.filter(t=>t.status==='REQUESTED').length],
          ['Ready to dispatch',transfers.filter(t=>t.status==='APPROVED').length],
          ['Awaiting receipt',transfers.filter(t=>['DISPATCHED','PARTIALLY_RECEIVED'].includes(t.status)).length],
          ['Outstanding pairs',transfers.reduce((sum,t)=>sum+asArray(t.items).reduce((n,l)=>n+remaining(l),0),0)]
        ].map(([k,v])=><div className="card" key={String(k)}><span>{k}</span><strong className="metric">{v}</strong></div>)}</div>}

 <RecordFocusBanner
  active={recordFocus?.kind==='transfer'}
  matched={filtered.length>0}
  description={
   selectedId&&selectedId!==recordFocus?.id
    ?'Matching register row located. Your previous transfer editor is unchanged.'
    :'Matching transfer located. Select Manage to open its existing controls.'
  }
  onClear={onClearFocus}
 />

        <div style={row}>
          <label style={cell}>
            Search
            <input
              style={input}
              value={search}
              placeholder="Transfer number, branch or status"
              onChange={e => setSearch(e.target.value)}
            />
          </label>

          <label style={cell}>
            Status
            <select
              style={input}
              value={status}
              onChange={e => setStatus(e.target.value)}
            >
              {[
                'OPEN',
                'ALL',
                'REQUESTED',
                'APPROVED',
                'PICKING',
                'DISPATCHED',
                'PARTIALLY_RECEIVED',
                'RECEIVED',
                'SHORTAGE_CLOSED',
                'CANCELLED',
              ].filter(s=>!operationsOnly||!['RECEIVED','SHORTAGE_CLOSED','CANCELLED'].includes(s)).map(s => (
                <option key={s} value={s}>{s==='OPEN'?'Open / in progress':s==='ALL'?'All statuses':s}</option>
              ))}
            </select>
          </label>

          <button
            style={button}
            disabled={busy}
            onClick={() => {
              setError('');
              load().catch(e => setError(e.message));
            }}
          >
            Refresh
          </button>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', textAlign: 'left' }}>
            <thead>
              <tr>
                <th>Transfer</th>
                <th>Source</th>
                <th>Destination</th>
                <th>Status</th>
                <th>Created</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(t => (
                <tr key={t.id}>
                  <td>{t.transferNumber}{t.stockChannel==='NON_TRADE'&&<small> — Operational</small>}</td>
                  <td>
                    {locationMap.get(t.sourceId)?.name || t.sourceId}
                  </td>
                  <td>
                    {locationMap.get(t.destinationId)?.name ||
                      t.destinationId}
                  </td>
                  <td><TransferStatusBadge status={String(t.status)} /></td>
                  <td>
                    {t.createdAt
                      ? new Date(t.createdAt).toLocaleString()
                      : '-'}
                  </td>
                  <td>
                    <button
                      style={button}
                      disabled={busy}
                      onClick={() => openTransfer(t.id)}
                    >
                      {t.status==='REQUESTED'&&((isHQ||isRetailCentral)&&locations.some(l=>l.id===t.sourceId&&l.type==='WAREHOUSE'&&l.assigned===true)&&locations.some(l=>l.id===t.destinationId&&l.type==='BRANCH')&&!String(t.transferNumber||'').startsWith('EC2-'))?'Prepare dispatch':t.status==='REQUESTED'?'View request':['DISPATCHED','PARTIALLY_RECEIVED'].includes(t.status)&&(isHQ||locations.some(l=>l.id===t.destinationId&&l.assigned===true))?'Receive stock':'Manage'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {filtered.length === 0 && (
          <p className="muted">No matching transfers.</p>
        )}
      </div>

      {details && (
        <div style={panel}>
          <h3>Transfer details {details.stockChannel==='NON_TRADE'?'— Operational supplies / equipment':''}</h3>

          <div style={{ marginBottom: 14 }}>
            <TransferStatusBadge status={String(details.status)} />
            <p className="muted" style={{ marginTop: 8 }}>
              {transferStatusInfo[String(details.status)]?.description ||
                'Review this transfer before taking action.'}
            </p>
            {['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(String(details.status)) && (
              <p>
                <strong>Outstanding units: </strong>
                {asArray(details.items).reduce(
                  (sum, item) => sum + remaining(item),
                  0,
                )}
              </p>
            )}
          </div>

          <p>
            <strong>{details.transferNumber}</strong>
            {' — '}
            {details.status}
          </p>

          <p>
            {locationMap.get(details.sourceId)?.name ||
              details.source?.name ||
              details.sourceId}
            {' → '}
            {locationMap.get(details.destinationId)?.name ||
              details.destination?.name ||
              details.destinationId}
          </p>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', textAlign: 'left' }}>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Requested</th>
                  <th>Dispatched</th>
                  <th>Good</th>
                  <th>Damaged</th>
                  <th>Shortage</th>
                  <th>Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {asArray(details.items).map(item => (
                  <tr key={item.id}>
                    <td>
                      {variantLabel(
                        variantMap.get(item.variantId) || {
                          sku: item.variantId,
                        },
                      )}
                    </td>
                    <td>{item.requestedQty}</td>
                    <td>{item.dispatchedQty}</td>
                    <td>{item.receivedQty}</td>
                    <td>{item.damagedQty}</td>
                    <td>{item.shortageQty}</td>
                    <td>{remaining(item)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {details.cartonPlan&&<TransferCartonSummary plan={details.cartonPlan}/>}
          <details key={details.id+':reports'} style={panel}>
          <summary style={{cursor:'pointer',fontWeight:600}}>Reports, audit history and reconciliation</summary>
          {/* R4-D5 Transfer Reporting */}
          <div style={panel}>
            <h4>Transfer reporting</h4>
            <p className="muted">
              Summary of the selected transfer and its
              recorded stock quantities.
            </p>

            {(() => {
              const items = asArray(details.items);

              const sum = (field: string) =>
                items.reduce(
                  (total, item) =>
                    total + Number(item[field] || 0),
                  0,
                );

              const dispatched = sum('dispatchedQty');
              const good = sum('receivedQty');
              const damaged = sum('damagedQty');
              const shortage = sum('shortageQty');
              const outstanding =
                dispatched - good - damaged - shortage;

              const exportCsv = () => {
                const columns = [
                  'Transfer Number',
                  'Transfer ID',
                  'Status',
                  'Source ID',
                  'Destination ID',
                  'Variant ID',
                  'Requested',
                  'Dispatched',
                  'Good Received',
                  'Damaged',
                  'Shortage',
                  'Outstanding',
                ];

                const csvCell = (value: unknown) => {
                  const text = String(value ?? '');
                  const safe = /^[\s]*[=+\-@]/.test(text)
                    ? "'" + text
                    : text;

                  return '"' +
                    safe.replace(/"/g, '""') +
                    '"';
                };

                const rows = items.map(item => [
                  details.transferNumber,
                  details.id,
                  details.status,
                  details.sourceId,
                  details.destinationId,
                  item.variantId,
                  item.requestedQty,
                  item.dispatchedQty,
                  item.receivedQty,
                  item.damagedQty,
                  item.shortageQty,
                  Number(item.dispatchedQty || 0) -
                    Number(item.receivedQty || 0) -
                    Number(item.damagedQty || 0) -
                    Number(item.shortageQty || 0),
                ]);

                const csv = [columns, ...rows]
                  .map(values => values.map(csvCell).join(','))
                  .join('\r\n');

                const blob = new Blob(
                  ['\uFEFF' + csv],
                  { type: 'text/csv;charset=utf-8' },
                );

                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download =
                  'transfer-' +
                  String(details.transferNumber || details.id)
                    .replace(/[^a-zA-Z0-9_-]/g, '_') +
                  '.csv';

                document.body.appendChild(link);
                link.click();
                link.remove();
                URL.revokeObjectURL(url);
              };

              return (
                <>
                  <div style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 20,
                  }}>
                    <div>
                      <strong>Requested</strong>
                      <p>{sum('requestedQty')}</p>
                    </div>
                    <div>
                      <strong>Dispatched</strong>
                      <p>{dispatched}</p>
                    </div>
                    <div>
                      <strong>Good received</strong>
                      <p>{good}</p>
                    </div>
                    <div>
                      <strong>Damaged</strong>
                      <p>{damaged}</p>
                    </div>
                    <div>
                      <strong>Shortage</strong>
                      <p>{shortage}</p>
                    </div>
                    <div>
                      <strong>Outstanding</strong>
                      <p>{outstanding}</p>
                    </div>
                  </div>

                  <button
                    type="button"
                    style={button}
                    onClick={exportCsv}
                    disabled={items.length === 0}
                  >
                    Export transfer CSV
                  </button>

                  <p className="muted">
                    Export includes this transfer only.
                    It does not include audit records or
                    historical inventory ledger entries.
                  </p>
                </>
              );
            })()}
          </div>
          {/* R4-D3 Transfer Audit Trail */}
          <div style={panel}>
            <h4>Transfer audit history</h4>
            <p className="muted">
              Recorded transfer events in chronological order.
            </p>

            {asArray(details.audit).length === 0 ? (
              <p className="muted">
                No audit records available for this transfer.
              </p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{
                  width: '100%',
                  textAlign: 'left',
                }}>
                  <thead>
                    <tr>
                      <th>Date and time</th>
                      <th>Action</th>
                      <th>Actor ID</th>
                      <th>Recorded change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {asArray(details.audit).map(entry => (
                      <tr key={entry.id}>
                        <td>
                          {entry.createdAt
                            ? new Date(entry.createdAt).toLocaleString()
                            : '-'}
                        </td>
                        <td>{entry.action}</td>
                        <td>
                          <code>{entry.actorId || '-'}</code>
                        </td>
                        <td>
                          <details>
                            <summary>View event details</summary>
                            <pre style={{
                              whiteSpace: 'pre-wrap',
                              overflowWrap: 'anywhere',
                              fontSize: 12,
                            }}>
                              {JSON.stringify({
                                before: entry.before,
                                after: entry.after,
                              }, null, 2)}
                            </pre>
                          </details>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          {/* R4-D2 Transfer Reconciliation */}
          <div style={panel}>
            <h4>Transfer reconciliation</h4>

            {(() => {
              const items = asArray(details.items);

              const totals = items.reduce(
                (acc, item) => {
                  acc.dispatched += Number(item.dispatchedQty || 0);
                  acc.good += Number(item.receivedQty || 0);
                  acc.damaged += Number(item.damagedQty || 0);
                  acc.shortage += Number(item.shortageQty || 0);
                  return acc;
                },
                {
                  dispatched: 0,
                  good: 0,
                  damaged: 0,
                  shortage: 0,
                },
              );

              const accounted =
                totals.good + totals.damaged + totals.shortage;

              const outstanding = totals.dispatched - accounted;

              const invalid = items.some(item => {
                const values = [
                  item.dispatchedQty,
                  item.receivedQty,
                  item.damagedQty,
                  item.shortageQty,
                ].map(Number);

                return values.some(
                  n => !Number.isSafeInteger(n) || n < 0,
                ) || values[1] + values[2] + values[3] > values[0];
              });

              const active = [
                'DISPATCHED',
                'PARTIALLY_RECEIVED',
                'RECEIVED',
                'SHORTAGE_CLOSED',
              ].includes(details.status);

              const inconsistent =
                invalid ||
                (active && items.length === 0) ||
                (active && outstanding < 0) ||
                (['RECEIVED', 'SHORTAGE_CLOSED'].includes(
                  details.status,
                ) && outstanding !== 0) ||
                (details.status === 'RECEIVED' &&
                  totals.shortage > 0);

              return (
                <>
                  <div style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 20,
                    marginBottom: 12,
                  }}>
                    <div>
                      <strong>Dispatched</strong>
                      <p>{totals.dispatched}</p>
                    </div>
                    <div>
                      <strong>Good received</strong>
                      <p>{totals.good}</p>
                    </div>
                    <div>
                      <strong>Damaged</strong>
                      <p>{totals.damaged}</p>
                    </div>
                    <div>
                      <strong>Shortage recorded</strong>
                      <p>{totals.shortage}</p>
                    </div>
                    <div>
                      <strong>Outstanding</strong>
                      <p>{outstanding}</p>
                    </div>
                  </div>

                  <p>
                    <strong>Reconciliation status: </strong>
                    {!active
                      ? 'Not dispatched'
                      : inconsistent
                        ? 'REVIEW REQUIRED'
                        : outstanding > 0
                          ? 'Pending receipt / resolution'
                          : totals.shortage > 0
                            ? 'Accounted for with shortage'
                            : totals.damaged > 0
                              ? 'Accounted for with damage'
                              : 'Quantity accounted for'}
                  </p>

                  {inconsistent && (
                    <p role="alert" style={{
                      color: '#dc2626',
                      fontWeight: 600,
                    }}>
                      Quantity or status inconsistency detected.
                      Investigate before closing this transfer.
                    </p>
                  )}

                  <p className="muted">
                    This is a read-only quantity reconciliation.
                    It does not independently verify physical
                    stock, receipt provenance, or ledger entries.
                  </p>
                </>
              );
            })()}
          </div>
          <div style={panel}>
            <h4>Receipt history</h4>
            <p className="muted">
              Chronological records of stock received at the
              destination. Damaged units are tracked separately.
            </p>

            {asArray(details.receipts).length === 0 ? (
              <p className="muted">
                No receipt records for this transfer.
              </p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{
                  width: '100%',
                  textAlign: 'left',
                }}>
                  <thead>
                    <tr>
                      <th>Date and time</th>
                      <th>Product</th>
                      <th>Good</th>
                      <th>Damaged</th>
                      <th>Received by (user ID)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {asArray(details.receipts).map(r => (
                      <tr key={r.id}>
                        <td>
                          {r.createdAt
                            ? new Date(r.createdAt).toLocaleString()
                            : '-'}
                        </td>
                        <td>
                          {variantLabel(
                            variantMap.get(r.variantId) || {
                              sku: r.variantId,
                            },
                          )}
                        </td>
                        <td>{r.receivedQty}</td>
                        <td>{r.damagedQty}</td>
                        <td>
                          <code>{r.actorId || '-'}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          </details>
          {canManageSource && ['REQUESTED', 'APPROVED'].includes(details.status) && (
            <details style={panel}>
              <summary style={{cursor:'pointer'}}>Cancel transfer (exception)</summary>

              <p className="muted">
                Requested transfers can be cancelled without stock changes.
                Approved transfers release their reserved source stock.
                Dispatched transfers cannot be cancelled.
              </p>

              <label>
                Cancellation reason
                <textarea
                  style={input}
                  rows={3}
                  value={cancelReason}
                  onChange={e => {
                    setCancelReason(e.target.value);
                    setCancelRequest(null);
                  }}
                  placeholder="Explain why this transfer is being cancelled"
                />
              </label>

              <button
                style={button}
                disabled={busy || cancelReason.trim().length < 10}
                onClick={cancelTransfer}
              >
                Cancel transfer
              </button>
            </details>
          )}
          {canManageSource && details.status === 'REQUESTED' && !routineDispatch && (
            <button
              style={button}
              disabled={busy}
              onClick={() => action(
                'approve',
                'Approve this transfer and reserve source stock?',
              )}
            >
              Approve transfer
            </button>
          )}

          {canScanDispatch && (
            <div style={panel}>

              <h4>{routineDispatch?'Prepare and dispatch stock':'Physical dispatch verification'}</h4>

              <p className="muted">
                Scan every physical unit before confirming dispatch. All requested quantities must match.
                {routineDispatch&&' Stock availability and reservation are checked again when you approve & dispatch.'}
              </p>

              <InventoryBarcodeScanner
                key={details.id}
                variants={variants
                  .filter(v=>typeof v.id==='string')
                  .map(v=>({
                    id:String(v.id),
                    barcode:typeof v.barcode==='string'
                      ?v.barcode:undefined,
                    sku:typeof v.sku==='string'
                      ?v.sku:undefined,
                    active:v.active!==false
                  }))}
                disabled={busy}
                label="Scan physical dispatch unit (+1)"
                onMatch={variant=>scanDispatch(variant.id)}
              />

              <div style={{overflowX:'auto'}}>
                <table style={{width:'100%',textAlign:'left'}}>
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Required</th>
                      <th>Scanned</th>
                      <th>Remaining</th>
                      <th>Correction</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dispatchItems.map(item=>{

                      const required=Number(item.requestedQty);
                      const scanned=dispatchScans[item.variantId]??0;

                      return <tr key={item.id}>
                        <td>{variantLabel(
                          variantMap.get(item.variantId)||
                          {sku:item.variantId}
                        )}</td>
                        <td>{required}</td>
                        <td>{scanned}</td>
                        <td>{required-scanned}</td>
                        <td>
                          <button
                            type="button"
                            style={button}
                            disabled={busy||scanned===0}
                            onClick={()=>undoDispatchScan(item.variantId)}
                          >
                            Undo one
                          </button>
                        </td>
                      </tr>;

                    })}
                  </tbody>
                </table>
              </div>

              <p role="status" style={{
                fontWeight:600,
                color:dispatchReady?'#15803d':'#b45309'
              }}>
                {dispatchReady
                  ?'All requested units reconciled.'
                  :'Physical dispatch verification incomplete.'}
              </p>

              <button
                type="button"
                style={button}
                disabled={busy}
                onClick={()=>{
                  if(window.confirm('Clear all dispatch scans?')){
                    resetDispatchScans();
                  }
                }}
              >
                Reset verification
              </button>

              <button
                type="button"
                style={button}
                disabled={busy||!dispatchReady}
                onClick={()=>action(
                  routineDispatch?'retail-dispatch':'dispatch',
                  routineDispatch?'Approve this request and dispatch all physically verified units now? Source stock will be removed and held in transit.':'Confirm dispatch of all physically verified units?'
                )}
              >
                {routineDispatch?'Approve & dispatch verified stock':'Dispatch verified stock'}
              </button>
              {routineDispatch&&<details style={{marginTop:8}}>
                <summary>Reserve stock for later dispatch</summary>
                <p className="muted">Use only when the goods will not be dispatched yet.</p>
                <button style={button} disabled={busy} onClick={()=>action('approve','Reserve the requested source stock without dispatching it?')}>Reserve stock only</button>
              </details>}

            </div>
          )}

          {canReceiveDestination && ['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(
            details.status,
          ) && (
            <div style={panel}>
              <h4>Receive stock at destination</h4>
              {canReceiveAllGood&&<div style={{...panel,marginTop:8}}>
                <strong>Everything arrived in good condition?</strong>
                <p>Physically check every SKU and compare the received quantities with the dispatch record. If everything matches, confirm the full receipt. Otherwise enter actual good and damaged units below.</p>
                <button style={button} disabled={busy} onClick={receiveAllGood}>Confirm all verified stock received</button>
              </div>}
              {details.cartonPlan&&<TransferCartonReceiptFill key={details.id+':'+String(details.status)+':'+asArray(details.items).map(l=>l.receivedQty+':'+l.damagedQty).join(',')} plan={details.cartonPlan} items={asArray(details.items)} disabled={busy} onFill={values=>setReceipt(asArray(details.items).map(item=>({variantId:item.variantId,receivedQty:values[item.variantId]??0,damagedQty:0})))}/>}

              <ReceiptBarcodeScanner
               key={details.id}
               variants={variants
 .filter(v=>typeof v.id==='string'&&v.id.length>0)
 .map(v=>({
  id:String(v.id),
  barcode:typeof v.barcode==='string'?v.barcode:undefined,
  sku:typeof v.sku==='string'?v.sku:undefined,
  active:v.active!==false
 }))}
               disabled={busy}
               onScan={(variant,damaged)=>{

                const original=asArray(details.items).find(
                 item=>item.variantId===variant.id
                );

                if(!original){
                 return 'Product does not belong to this transfer.';
                }

                const entered=receipt.find(
                 line=>line.variantId===variant.id
                );

                const limit=remaining(original);

                if(
                 !entered||
                 !Number.isSafeInteger(entered.receivedQty)||
                 !Number.isSafeInteger(entered.damagedQty)||
                 entered.receivedQty<0||
                 entered.damagedQty<0||
                 entered.receivedQty+entered.damagedQty>=limit
                ){
                 return 'Outstanding quantity reached or invalid receipt quantities.';
                }

                setReceipt(old=>old.map(line=>
                 line.variantId===variant.id&&
                 line.receivedQty+line.damagedQty<limit
                  ?{
                   ...line,
                   receivedQty:line.receivedQty+(damaged?0:1),
                   damagedQty:line.damagedQty+(damaged?1:0)
                  }
                  :line
                ));

               }}
              />

              <p className="muted">
                Good quantities increase available physical stock.
                Damaged quantities are recorded as quarantined.
              </p>

              {receipt.map((line, index) => {
                const original = asArray(details.items).find(
                  item => item.variantId === line.variantId,
                );

                return (
                  <div key={line.variantId} style={row}>
                    <div style={cell}>
                      <strong>
                        {variantLabel(
                          variantMap.get(line.variantId) || {
                            sku: line.variantId,
                          },
                        )}
                      </strong>
                      <p className="muted">
                        Outstanding: {original
                          ? remaining(original)
                          : 0}
                      </p>
                    </div>

                    <label style={cell}>
                      Good quantity
                      <input
                        style={input}
                        type="number"
                        min={0}
                        step={1}
                        value={line.receivedQty}
                        disabled={busy}
                        onChange={e => setReceipt(old =>
                          old.map((x, i) =>
                            i === index
                              ? {
                                  ...x,
                                  receivedQty: Number(e.target.value),
                                }
                              : x
                          )
                        )}
                      />
                    </label>

                    <label style={cell}>
                      Damaged quantity
                      <input
                        style={input}
                        type="number"
                        min={0}
                        step={1}
                        value={line.damagedQty}
                        disabled={busy}
                        onChange={e => setReceipt(old =>
                          old.map((x, i) =>
                            i === index
                              ? {
                                  ...x,
                                  damagedQty: Number(e.target.value),
                                }
                              : x
                          )
                        )}
                      />
                    </label>
                  </div>
                );
              })}

              <button
                style={button}
                disabled={busy}
                onClick={submitReceipt}
              >
                Confirm receipt
              </button>
            </div>
          )}

          {ownerShortageRequired&&['DISPATCHED','PARTIALLY_RECEIVED'].includes(String(details.status))&&
            asArray(details.items).some(item=>remaining(item)>0)&&<p className="muted">If stock is missing, inform the owner. Only the owner can close the remaining shortage for a physical warehouse-to-branch transfer.</p>}
          {canCloseShortage && ['DISPATCHED','PARTIALLY_RECEIVED'].includes(String(details.status)) && (
            <div style={panel}>
              <h4>Close outstanding shortage</h4>

              <p className="muted">
                This records outstanding units as shortages.
                It does not add missing units to branch stock.
              </p>

              <label>
                Reason
                <textarea
                  style={input}
                  rows={3}
                  value={shortageReason}
                  onChange={e => setShortageReason(e.target.value)}
                  placeholder="Explain the missing stock"
                />
              </label>

              <button
                style={button}
                disabled={busy || shortageReason.trim().length < 10}
                onClick={closeShortage}
              >
                Close shortage
              </button>
            </div>
          )}

          <button
            style={button}
            disabled={busy}
            onClick={() => {
              detailSequence.current++;
              resetDispatchScans();
              setDetails(null);
              setSelectedId('');
              setReceipt([]);
            }}
          >
            Close details
          </button>
        </div>
      )}
    </section>
  );
}
