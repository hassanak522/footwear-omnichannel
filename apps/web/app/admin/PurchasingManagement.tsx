'use client';


import {
 RecordFocusBanner
} from './EnterpriseRecordFocus';
import type {FocusProps} from './EnterpriseRecordFocus';

/* R14D2_SCAN_INTEGRATION */
import {ReceiptBarcodeScanner} from './InventoryBarcodeScanner';
import BarcodeLabelPrinter,{BarcodeLabel} from './BarcodeLabelPrinter';

import { useCallback, useEffect, useMemo, useState } from 'react';

type Item = Record<string, any>;
type Receipt = { variantId: string; quantity: number; damaged: number };
type PoLine = { variantId: string; quantity: number; unitCost: number };

const API = '/api/v1';

async function request(path: string, method = 'GET', body?: unknown) {
  const response = await fetch(API + path, {
    method,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
      ? result.message.join(', ')
      : result?.message || `HTTP ${response.status}`;
    throw new Error(message);
  }

  return result;
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '9px',
  border: '1px solid #cbd5e1',
  borderRadius: 6,
  background: 'transparent',
  color: 'inherit',
};

const buttonStyle: React.CSSProperties = {
  padding: '9px 14px',
  borderRadius: 6,
  border: '1px solid #94a3b8',
  cursor: 'pointer',
  background: 'transparent',
  color: 'inherit',
};

const panelStyle: React.CSSProperties = {
  border: '1px solid #cbd5e1',
  borderRadius: 10,
  padding: 16,
  marginBottom: 16,
};

function variantsFromProducts(products: Item[]): Item[] {
  return products.flatMap(product =>
    (product.variants || []).map((variant: Item) => ({
      ...variant,
      productTitle: product.title,
    })),
  );
}

export default function PurchasingManagement({
  recordFocus,onClearFocus
 }:FocusProps) {
  const [suppliers, setSuppliers] = useState<Item[]>([]);
  const [orders, setOrders] = useState<Item[]>([]);
  const [warehouses, setWarehouses] = useState<Item[]>([]);
  const [variants, setVariants] = useState<Item[]>([]);

  const [receiptBarcodeLabels,setReceiptBarcodeLabels]=
    useState<BarcodeLabel[]|null>(null);

  const [receiptBarcodeOrderId,setReceiptBarcodeOrderId]=
    useState<string|null>(null);

  function prepareReceiptBarcodeLabels(
    receipt:Item,
    orderId:string
  ){

    try{

      const rows:BarcodeLabel[]=[];

      for(const line of receipt.lines||[]){

        const quantity=Number(line.goodQty);

        if(!Number.isInteger(quantity)||quantity<0){
          throw new Error(
            'Invalid recorded receipt quantity'
          );
        }

        if(quantity===0)continue;

        const variant=variants.find(
          v=>v.id===line.variantId
        );

        if(!variant||!variant.barcode){
          throw new Error(
            'Receipt variant barcode unavailable. Refresh catalog.'
          );
        }

        rows.push({
          id:variant.id,
          title:variantLabel(variant.id),
          sku:String(variant.sku||''),
          barcode:String(variant.barcode),
          size:String(variant.size||''),
          color:String(variant.color||''),
          price:variant.price,
          quantity
        });

      }

      if(!rows.length){
        throw new Error(
          'No accepted product quantities available for labels'
        );
      }

      setReceiptBarcodeOrderId(orderId);
      setReceiptBarcodeLabels(rows);
      setError('');

    }catch(e:any){

      setError(
        e.message||'Unable to prepare receipt labels'
      );

    }

  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');

  const [supplierForm, setSupplierForm] = useState({
    id: '',
    code: '',
    name: '',
    phone: '',
    email: '',
    active: true,
  });

  const [po, setPo] = useState({
    supplierId: '',
    warehouseId: '',
    reference: '',
  });

  const [lines, setLines] = useState<PoLine[]>([
    { variantId: '', quantity: 1, unitCost: 0 },
  ]);

  const [receipts, setReceipts] = useState<Record<string, Receipt[]>>({});
  // R3-D2 RECEIPT HISTORY
  const [receiptHistory, setReceiptHistory] = useState<Record<string, any>>({});
  const [historyLoading, setHistoryLoading] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    const results = await Promise.allSettled([
      request('/purchasing/suppliers'),
      request('/purchasing/orders'),
      request('/inventory/locations'),
      request('/catalog/products'),
    ]);

    const names = ['suppliers', 'orders', 'locations', 'products'];
    const failures = results.flatMap((result, index) =>
      result.status === 'rejected'
        ? [`${names[index]}: ${String(result.reason?.message || result.reason)}`]
        : [],
    );

    const values = results.map(result =>
      result.status === 'fulfilled' ? result.value : [],
    );

    const asArray = (value: any): Item[] =>
      Array.isArray(value)
        ? value
        : Array.isArray(value?.items)
          ? value.items
          : Array.isArray(value?.data)
            ? value.data
            : Array.isArray(value?.products)
              ? value.products
              : [];

    setSuppliers(asArray(values[0]));
    setOrders(asArray(values[1]));
    setWarehouses(asArray(values[2]).filter(x => x.type === 'WAREHOUSE'));
    setVariants(variantsFromProducts(asArray(values[3])));

    setError(failures.join(' | '));
  }, []);

  useEffect(() => {
    load().catch(e => setError(e.message));
  }, [load]);

  async function execute(action: () => Promise<any>, success: string) {
    setBusy(true);
    setError('');
    setMessage('');

    try {
      await action();
      await load();
      setMessage(success);
      return true;
    } catch (e: any) {
      setError(e.message || 'Request failed');
      return false;
    } finally {
      setBusy(false);
    }
  }

  const activeSuppliers = suppliers.filter(s => s.active);

  const filteredOrders = useMemo(() => orders.filter(o => {

    if(recordFocus?.kind==='purchase-order'){
     return o.id===recordFocus.id;
    }
    const matchesStatus = status === 'ALL' || o.status === status;
    const query = search.trim().toLowerCase();
    const matchesSearch =
      !query ||
      String(o.reference || '').toLowerCase().includes(query) ||
      String(o.supplier?.name || '').toLowerCase().includes(query);

    return matchesStatus && matchesSearch;
  }), [orders, search, status,recordFocus]);

  const variantLabel = (id: string) => {
    const v = variants.find(x => x.id === id);
    return v
      ? `${v.productTitle || ''} | ${v.sku || ''} | ${v.size || ''} ${v.color || ''}`
      : id;
  };

  const updateLine = (index: number, change: Partial<PoLine>) => {
    setLines(current => current.map((line, i) =>
      i === index ? { ...line, ...change } : line,
    ));
  };

  const saveSupplier = async () => {
    if (!supplierForm.code.trim() || !supplierForm.name.trim()) {
      setError('Supplier code and name are required.');
      return;
    }

    const body = {
      code: supplierForm.code.trim(),
      name: supplierForm.name.trim(),
      phone: supplierForm.phone.trim(),
      ...(supplierForm.email.trim() ? { email: supplierForm.email.trim() } : {}),
      ...(supplierForm.id ? { active: supplierForm.active } : {}),
    };

    const saved = await execute(
      () => request(
        supplierForm.id
          ? `/purchasing/suppliers/${supplierForm.id}`
          : '/purchasing/suppliers',
        supplierForm.id ? 'PATCH' : 'POST',
        body,
      ),
      'Supplier saved successfully.',
    );

    if (saved) {
      setSupplierForm({
        id: '', code: '', name: '', phone: '', email: '', active: true,
      });
    }
  };

  const createOrder = async () => {
    if (!po.supplierId || !po.warehouseId || po.reference.trim().length < 5) {
      setError('Select a supplier and warehouse and enter a reference of at least 5 characters.');
      return;
    }

    if (
      lines.length === 0 ||
      lines.some(l =>
        !l.variantId ||
        !Number.isInteger(l.quantity) ||
        l.quantity < 1 ||
        !Number.isFinite(l.unitCost) ||
        l.unitCost < 0
      )
    ) {
      setError('Each PO line needs a variant, positive whole-number quantity, and valid unit cost.');
      return;
    }

    if (new Set(lines.map(l => l.variantId)).size !== lines.length) {
      setError('A variant cannot appear twice on the same purchase order.');
      return;
    }

    const saved = await execute(
      () => request('/purchasing/orders', 'POST', {
        ...po,
        reference: po.reference.trim(),
        lines,
      }),
      'Purchase order submitted.',
    );

    if (saved) {
      setPo({ supplierId: '', warehouseId: '', reference: '' });
      setLines([{ variantId: '', quantity: 1, unitCost: 0 }]);
    }
  };

  const receiptLines = (order: Item): Receipt[] => {
    return receipts[order.id] ||
      (order.lines || []).map((l: Item) => ({
        variantId: l.variantId,
        quantity: 0,
        damaged: 0,
      }));
  };

  const updateReceipt = (
    order: Item,
    variantId: string,
    change: Partial<Receipt>,
  ) => {
    setReceipts(current => ({
      ...current,
      [order.id]: receiptLines(order).map(line =>
        line.variantId === variantId ? { ...line, ...change } : line,
      ),
    }));
  };

  const scanPurchaseReceipt=(
    order:Item,
    variantId:string,
    damaged:boolean
  ):void|string=>{

    if(busy||order.status!=='SUBMITTED'){
      return 'Purchase order is not available for receiving.';
    }

    const original=(order.lines||[]).find(
      (line:Item)=>line.variantId===variantId
    );

    if(!original){
      return 'Product does not belong to this purchase order.';
    }

    const entered=receiptLines(order).find(
      line=>line.variantId===variantId
    );

    const limit=original.orderedQty-original.receivedQty;

    if(
      !entered||
      !Number.isSafeInteger(entered.quantity)||
      !Number.isSafeInteger(entered.damaged)||
      entered.quantity<0||
      entered.damaged<0||
      entered.quantity+entered.damaged>=limit
    ){
      return 'Outstanding quantity reached or invalid receipt quantities.';
    }

    setReceipts(current=>{

      const rows=current[order.id]||receiptLines(order);

      return {
        ...current,
        [order.id]:rows.map(line=>{

          if(
            line.variantId!==variantId||
            line.quantity+line.damaged>=limit
          )return line;

          return {
            ...line,
            quantity:line.quantity+(damaged?0:1),
            damaged:line.damaged+(damaged?1:0)
          };

        })
      };

    });

    setError('');

  };

  const receiveOrder = async (order: Item) => {
    const selected = receiptLines(order);
    const orderLines: Item[] = order.lines || [];

    const invalid = selected.some(line => {
      const original = orderLines.find(l => l.variantId === line.variantId);
      const remaining = original
        ? original.orderedQty - original.receivedQty
        : 0;

      return !Number.isInteger(line.quantity) ||
        !Number.isInteger(line.damaged) ||
        line.quantity < 0 ||
        line.damaged < 0 ||
        line.quantity + line.damaged > remaining;
    });

    if (invalid) {
      setError('Receipt quantities must be nonnegative whole numbers and cannot exceed remaining quantities.');
      return;
    }

    if (!selected.some(l => l.quantity + l.damaged > 0)) {
      setError('Enter at least one received or damaged unit.');
      return;
    }

    if (!window.confirm(`Post this receipt for ${order.reference}? Warehouse stock will be updated.`)) {
      return;
    }

    // R10_3D27_PERSISTENT_RECEIPT_IDENTIFIER
    const receiptLinesToPost = selected
      .filter(l => l.quantity + l.damaged > 0)
      .map(l => ({
        variantId:l.variantId,
        quantity:l.quantity,
        damaged:l.damaged
      }))
      .sort((a,b)=>a.variantId.localeCompare(b.variantId));

    const receiptStorageKey =
      `royalstep:purchase-receipt:${order.id}`;

    const receiptPayload =
      JSON.stringify(receiptLinesToPost);

    let receiptId:string;

    try {
      const existing =
        localStorage.getItem(receiptStorageKey);

      if(existing){
        const pending=JSON.parse(existing);

        if(pending.payload!==receiptPayload){
          setError(
            'An unresolved receipt submission exists. '+
            'Review receipt history before changing quantities.'
          );
          return;
        }

        receiptId=pending.receiptId;
      }else{
        receiptId=crypto.randomUUID();

        localStorage.setItem(
          receiptStorageKey,
          JSON.stringify({
            receiptId,
            payload:receiptPayload
          })
        );
      }
    }catch{
      setError(
        'Unable to preserve receipt retry information. '+
        'No receipt was submitted.'
      );
      return;
    }

    const saved = await execute(
      () => request(`/purchasing/orders/${order.id}/receive`, 'POST', {
        receiptId,
        lines:receiptLinesToPost,
      }),
      'Goods receipt posted to warehouse inventory.',
    );

    if(saved){
      try{
        localStorage.removeItem(receiptStorageKey);
      }catch{
        // Preserve the identifier if local cleanup fails.
        // The server will safely recognize a matching replay.
      }
    }

    if (saved) {
      setReceipts(current => {
        const next = { ...current };
        delete next[order.id];
        return next;
      });
    }
  };

  // R10_3D27_RECEIPT_RECOVERY
  async function recoverPendingReceipt(order: Item) {
    setError('');

    const storageKey =
      `royalstep:purchase-receipt:${order.id}`;

    try {
      const stored=localStorage.getItem(storageKey);

      if(!stored){
        setError('No unresolved local receipt exists.');
        return;
      }

      const pending=JSON.parse(stored);

      if(
        typeof pending.receiptId!=='string' ||
        typeof pending.payload!=='string'
      ){
        throw new Error(
          'Invalid local receipt recovery record.'
        );
      }

      const history=await request(
        `/purchasing/orders/${order.id}/receipts`
      );

      const recorded=(history.receipts || []).find(
        (entry:any)=>
          entry.receiptId===pending.receiptId
      );

      if(recorded){
        const expected=JSON.parse(pending.payload);

        const matches=
          Array.isArray(expected) &&
          Array.isArray(recorded.lines) &&
          recorded.lines.length===expected.length &&
          expected.every((line:any)=>
            recorded.lines.some((entry:any)=>
              entry.variantId===line.variantId &&
              Number(entry.goodQty)===line.quantity &&
              Number(entry.damagedQty)===line.damaged
            )
          );

        if(!matches){
          throw new Error(
            'Recorded receipt differs from local submission. '+
            'Contact HQ before proceeding.'
          );
        }

        localStorage.removeItem(storageKey);

        setReceipts(current=>{
          const next={...current};
          delete next[order.id];
          return next;
        });

        await load();

        window.alert(
          'Receipt confirmed in warehouse records. '+
          'Local recovery completed. Do not repost it.'
        );

        return;
      }

      if(order.status!=='SUBMITTED'){
        throw new Error(
          'Purchase order is no longer open. '+
          'Contact HQ to resolve the pending receipt.'
        );
      }

      if(!window.confirm(
        'No matching receipt was found in the server history. '+
        'Retry the original receipt using its existing identifier?'
      )){
        return;
      }

      const lines=JSON.parse(pending.payload);

      const saved=await execute(
        ()=>request(
          `/purchasing/orders/${order.id}/receive`,
          'POST',
          {
            receiptId:pending.receiptId,
            lines
          }
        ),
        'Pending goods receipt recovered successfully.'
      );

      if(saved){
        localStorage.removeItem(storageKey);

        setReceipts(current=>{
          const next={...current};
          delete next[order.id];
          return next;
        });
      }
    }catch(e){
      setError(
        e instanceof Error
          ? e.message
          : 'Receipt recovery failed.'
      );
    }
  }

  async function toggleReceiptHistory(order: Item) {
    if (historyOpen[order.id]) {
      setHistoryOpen(current => ({ ...current, [order.id]: false }));
      return;
    }

    setHistoryLoading(order.id);
    setError('');

    try {
      const history = await request(
        `/purchasing/orders/${order.id}/receipts`
      );

      setReceiptHistory(current => ({
        ...current,
        [order.id]: history,
      }));

      setHistoryOpen(current => ({
        ...current,
        [order.id]: true,
      }));
    } catch (e: any) {
      setError(e.message || 'Could not load receipt history');
    } finally {
      setHistoryLoading(null);
    }
  }
  const cancelOrder = async (order: Item) => {
    if (!window.confirm(`Cancel purchase order ${order.reference}?`)) return;

    await execute(
      () => request(`/purchasing/orders/${order.id}/cancel`, 'POST'),
      'Purchase order cancelled.',
    );
  };

  return (
    <section style={{ display: 'grid', gap: 20 }}>
      <header>
        <h2>Purchasing & Supplier Management</h2>
        <p>Manage suppliers, purchase orders, and central warehouse receiving.</p>
      </header>

      {error && (
        <div role="alert" style={{ ...panelStyle, borderColor: '#dc2626' }}>
          <strong>Error:</strong> {error}
        </div>
      )}

      {message && (
        <div role="status" style={{ ...panelStyle, borderColor: '#16a34a' }}>
          {message}
        </div>
      )}

      <div style={panelStyle}>
        <h3>{supplierForm.id ? 'Edit supplier' : 'Add supplier'}</h3>

 <RecordFocusBanner
  active={recordFocus?.kind==='supplier'}
  matched={suppliers.some(s=>s.id===recordFocus?.id)}
  onClear={onClearFocus}
 />

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 10 }}>
          <input aria-label="Supplier code" style={inputStyle}
            placeholder="Supplier code"
            value={supplierForm.code}
            onChange={e => setSupplierForm(s => ({ ...s, code: e.target.value }))} />

          <input aria-label="Supplier name" style={inputStyle}
            placeholder="Supplier name"
            value={supplierForm.name}
            onChange={e => setSupplierForm(s => ({ ...s, name: e.target.value }))} />

          <input aria-label="Supplier phone" style={inputStyle}
            placeholder="Phone"
            value={supplierForm.phone}
            onChange={e => setSupplierForm(s => ({ ...s, phone: e.target.value }))} />

          <input aria-label="Supplier email" style={inputStyle}
            placeholder="Email" type="email"
            value={supplierForm.email}
            onChange={e => setSupplierForm(s => ({ ...s, email: e.target.value }))} />
        </div>

        <div style={{ display: 'flex', gap: 10, marginTop: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          {supplierForm.id && (
            <label>
              <input type="checkbox" checked={supplierForm.active}
                onChange={e => setSupplierForm(s => ({ ...s, active: e.target.checked }))} />
              {' '}Active
            </label>
          )}

          <button style={buttonStyle} disabled={busy} onClick={saveSupplier}>
            {supplierForm.id ? 'Update supplier' : 'Create supplier'}
          </button>

          {supplierForm.id && (
            <button style={buttonStyle} onClick={() => setSupplierForm({
              id: '', code: '', name: '', phone: '', email: '', active: true,
            })}>
              Cancel edit
            </button>
          )}
        </div>

        <div style={{ overflowX: 'auto', marginTop: 16 }}>
          <table style={{ width: '100%', textAlign: 'left' }}>
            <thead>
              <tr>
                <th>Code</th><th>Name</th><th>Phone</th>
                <th>Email</th><th>Status</th><th>Action</th>
              </tr>
            </thead>
            <tbody>
              {suppliers.filter(s=>
  recordFocus?.kind!=='supplier'||s.id===recordFocus.id
 ).map(s => (
                <tr key={s.id}>
                  <td>{s.code}</td><td>{s.name}</td>
                  <td>{s.phone || '-'}</td><td>{s.email || '-'}</td>
                  <td>{s.active ? 'Active' : 'Inactive'}</td>
                  <td>
                    <button style={buttonStyle} onClick={() => setSupplierForm({
                      id: s.id,
                      code: s.code || '',
                      name: s.name || '',
                      phone: s.phone || '',
                      email: s.email || '',
                      active: Boolean(s.active),
                    })}>
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div style={panelStyle}>
        <h3>Create purchase order</h3>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 10 }}>
          <select aria-label="Purchase order supplier" style={inputStyle}
            value={po.supplierId}
            onChange={e => setPo(p => ({ ...p, supplierId: e.target.value }))}>
            <option value="">Select supplier</option>
            {activeSuppliers.map(s =>
              <option key={s.id} value={s.id}>{s.name}</option>
            )}
          </select>

          <select aria-label="Receiving warehouse" style={inputStyle}
            value={po.warehouseId}
            onChange={e => setPo(p => ({ ...p, warehouseId: e.target.value }))}>
            <option value="">Select warehouse</option>
            {warehouses.map(w =>
              <option key={w.id} value={w.id}>{w.name || w.code}</option>
            )}
          </select>

          <input aria-label="Purchase order reference" style={inputStyle}
            placeholder="PO reference (e.g. PO-2026-001)"
            value={po.reference}
            onChange={e => setPo(p => ({ ...p, reference: e.target.value }))} />
        </div>

        <h4>Order lines</h4>

        {lines.map((line, index) => (
          <div key={index} style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(180px,3fr) minmax(80px,1fr) minmax(100px,1fr) auto',
            gap: 8,
            marginBottom: 10,
          }}>
            <select aria-label={`Variant line ${index + 1}`} style={inputStyle}
              value={line.variantId}
              onChange={e => updateLine(index, { variantId: e.target.value })}>
              <option value="">Select footwear variant</option>
              {variants.map(v =>
                <option key={v.id} value={v.id}>
                  {variantLabel(v.id)}
                </option>
              )}
            </select>

            <input aria-label={`Quantity line ${index + 1}`} style={inputStyle}
              type="number" min="1" step="1"
              value={line.quantity}
              onChange={e => updateLine(index, { quantity: Number(e.target.value) })} />

            <input aria-label={`Unit cost line ${index + 1}`} style={inputStyle}
              type="number" min="0" step="0.01"
              value={line.unitCost}
              onChange={e => updateLine(index, { unitCost: Number(e.target.value) })} />

            <button style={buttonStyle} disabled={lines.length === 1}
              onClick={() => setLines(current => current.filter((_, i) => i !== index))}>
              Remove
            </button>
          </div>
        ))}

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button style={buttonStyle} onClick={() =>
            setLines(current => [...current, { variantId: '', quantity: 1, unitCost: 0 }])
          }>
            + Add line
          </button>

          <button style={buttonStyle} disabled={busy} onClick={createOrder}>
            Submit purchase order
          </button>
        </div>

        <p>
          Total estimated cost: {lines.reduce(
            (sum, line) => sum + line.quantity * line.unitCost, 0,
          ).toFixed(2)}
        </p>
      </div>

      <div style={panelStyle}>
        <h3>Purchase orders & receiving</h3>

 <RecordFocusBanner
  active={recordFocus?.kind==='purchase-order'}
  matched={filteredOrders.length>0}
  onClear={onClearFocus}
 />

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
          <input aria-label="Search purchase orders" style={{ ...inputStyle, maxWidth: 320 }}
            placeholder="Search reference or supplier"
            value={search}
            onChange={e => setSearch(e.target.value)} />

          <select aria-label="Purchase order status" style={{ ...inputStyle, maxWidth: 180 }}
            value={status}
            onChange={e => setStatus(e.target.value)}>
            {['ALL', 'DRAFT', 'SUBMITTED', 'RECEIVED', 'CANCELLED'].map(s =>
              <option key={s} value={s}>{s}</option>
            )}
          </select>

          <button style={buttonStyle} disabled={busy}
            onClick={() => load().catch(e => setError(e.message))}>
            Refresh
          </button>
        </div>

        {filteredOrders.length === 0 && <p>No purchase orders found.</p>}

        {filteredOrders.map(order => {
          const received = (order.lines || []).some((l: Item) => l.receivedQty > 0);
          const canCancel =
            ['SUBMITTED', 'DRAFT'].includes(order.status) && !received;

          return (
            <div key={order.id} style={panelStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <strong>{order.reference}</strong>
                  <div>{order.supplier?.name || 'Supplier unavailable'}</div>
                  <small>Status: {order.status}</small>
                </div>

                {canCancel && (
                  <button style={buttonStyle} disabled={busy}
                    onClick={() => cancelOrder(order)}>
                    Cancel PO
                  </button>
                )}
              </div>

              {order.status==='SUBMITTED'&&
               <ReceiptBarcodeScanner
                variants={variants
 .filter(v=>typeof v.id==='string'&&v.id.length>0)
 .map(v=>({
  id:String(v.id),
  barcode:typeof v.barcode==='string'?v.barcode:undefined,
  sku:typeof v.sku==='string'?v.sku:undefined,
  active:v.active!==false
 }))}
                disabled={busy}
                onScan={(variant,damaged)=>
                 scanPurchaseReceipt(order,variant.id,damaged)
                }
               />
              }

              <div style={{ overflowX: 'auto', marginTop: 12 }}>
                <table style={{ width: '100%', textAlign: 'left' }}>
                  <thead>
                    <tr>
                      <th>Footwear variant</th>
                      <th>Ordered</th>
                      <th>Received</th>
                      <th>Remaining</th>
                      {order.status === 'SUBMITTED' && <>
                        <th>Good qty</th><th>Damaged qty</th>
                      </>}
                    </tr>
                  </thead>
                  <tbody>
                    {(order.lines || []).map((line: Item) => {
                      const remaining = line.orderedQty - line.receivedQty;
                      const receipt = receiptLines(order).find(
                        x => x.variantId === line.variantId,
                      );

                      return (
                        <tr key={line.id}>
                          <td>{variantLabel(line.variantId)}</td>
                          <td>{line.orderedQty}</td>
                          <td>{line.receivedQty}</td>
                          <td>{remaining}</td>

                          {order.status === 'SUBMITTED' && <>
                            <td>
                              <input style={{ ...inputStyle, width: 90 }}
                                aria-label={`Good received ${line.variantId}`}
                                type="number" min="0" max={remaining} step="1"
                                value={receipt?.quantity ?? 0}
                                onChange={e => updateReceipt(order, line.variantId, {
                                  quantity: Number(e.target.value),
                                })} />
                            </td>
                            <td>
                              <input style={{ ...inputStyle, width: 90 }}
                                aria-label={`Damaged received ${line.variantId}`}
                                type="number" min="0" max={remaining} step="1"
                                value={receipt?.damaged ?? 0}
                                onChange={e => updateReceipt(order, line.variantId, {
                                  damaged: Number(e.target.value),
                                })} />
                            </td>
                          </>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div style={{ marginTop: 12 }}>
                <button
                  style={buttonStyle}
                  disabled={historyLoading === order.id}
                  onClick={() => toggleReceiptHistory(order)}
                >
                  {historyLoading === order.id
                    ? 'Loading history...'
                    : historyOpen[order.id]
                      ? 'Hide receipt history'
                      : 'View receipt history'}
                </button>

                <button
                  type="button"
                  onClick={() => void recoverPendingReceipt(order)}
                >
                  Recover pending receipt
                </button>

                {historyOpen[order.id] && receiptHistory[order.id] && (
                  <div style={{ ...panelStyle, marginTop: 12 }}>
                     <h4>Goods receipt history</h4>

                     {receiptBarcodeLabels&&receiptBarcodeOrderId===order.id&&
                      <BarcodeLabelPrinter
                       key={JSON.stringify(receiptBarcodeLabels)} labels={receiptBarcodeLabels}
                       onClose={()=>
                        setReceiptBarcodeLabels(null)
                       }
                      />
                     }

                    <div style={{
                      display: 'flex',
                      gap: 20,
                      flexWrap: 'wrap',
                      marginBottom: 12,
                    }}>
                      <span>
                        <strong>Ordered:</strong>{' '}
                        {receiptHistory[order.id].totals?.ordered ?? 0}
                      </span>
                      <span>
                        <strong>Received:</strong>{' '}
                        {receiptHistory[order.id].totals?.received ?? 0}
                      </span>
                      <span>
                        <strong>Remaining:</strong>{' '}
                        {receiptHistory[order.id].totals?.remaining ?? 0}
                      </span>
                    </div>

                    {(receiptHistory[order.id].receipts || []).length === 0 && (
                      <p>No goods receipts have been recorded for this order.</p>
                    )}

                    {(receiptHistory[order.id].receipts || []).map(
                      (receipt: any) => (
                        <div key={receipt.receiptId} style={{
                          borderTop: '1px solid #cbd5e1',
                          paddingTop: 12,
                          marginTop: 12,
                        }}>
                           <strong>Receipt: {receipt.receiptId}</strong>

                           <button type="button"
                            className="secondary"
                            onClick={()=>
                             prepareReceiptBarcodeLabels(receipt,order.id)
                            }>
                            Print received product labels
                           </button>

                          <div style={{
                            display:'flex',
                            flexWrap:'wrap',
                            gap:8,
                            marginTop:10
                          }}>
                            <button
                              type="button"
                              style={buttonStyle}
                              onClick={()=>{
                                const escapeHtml=(value:unknown)=>
                                  String(value??'')
                                    .replace(/&/g,'&amp;')
                                    .replace(/</g,'&lt;')
                                    .replace(/>/g,'&gt;')
                                    .replace(/"/g,'&quot;')
                                    .replace(/'/g,'&#39;');

                                const receiptLines=receipt.lines||[];

                                const good=receiptLines.reduce(
                                  (sum:number,line:any)=>
                                    sum+Number(line.goodQty||0),0
                                );

                                const damaged=receiptLines.reduce(
                                  (sum:number,line:any)=>
                                    sum+Number(line.damagedQty||0),0
                                );

                                const tableRows=receiptLines.map(
                                  (line:any)=>`
                                    <tr>
                                      <td>${escapeHtml(variantLabel(line.variantId))}</td>
                                      <td>${escapeHtml(line.goodQty)}</td>
                                      <td>${escapeHtml(line.damagedQty)}</td>
                                      <td>${escapeHtml(line.totalQty)}</td>
                                    </tr>
                                  `
                                ).join('');

                                const documentHtml=`
                                  <!DOCTYPE html>
                                  <html lang="en">
                                  <head>
                                    <meta charset="UTF-8">
                                    <title>Walkify Goods Receipt</title>
                                    <style>
                                      @page {
                                        size:A4;
                                        margin:18mm;
                                      }

                                      body {
                                        font-family:Arial,sans-serif;
                                        color:#1e293b;
                                        font-size:12px;
                                        margin:0;
                                      }

                                      header {
                                        border-bottom:3px solid #0f766e;
                                        padding-bottom:16px;
                                        margin-bottom:22px;
                                      }

                                      h1 {
                                        font-size:25px;
                                        margin:0;
                                        color:#172b3a;
                                      }

                                      h2 {
                                        font-size:18px;
                                        margin:12px 0;
                                      }

                                      .metadata {
                                        background:#f5f7fa;
                                        padding:14px;
                                        margin:16px 0;
                                        line-height:1.8;
                                      }

                                      table {
                                        border-collapse:collapse;
                                        width:100%;
                                        margin-top:20px;
                                      }

                                      th,td {
                                        padding:10px;
                                        border:1px solid #cbd5e1;
                                        text-align:left;
                                      }

                                      th {
                                        background:#f1f5f9;
                                      }

                                      tr {
                                        break-inside:avoid;
                                      }

                                      .totals {
                                        margin-top:20px;
                                        line-height:1.8;
                                      }

                                      footer {
                                        margin-top:35px;
                                        padding-top:12px;
                                        border-top:1px solid #cbd5e1;
                                        color:#64748b;
                                        font-size:10px;
                                      }

                                      .print {
                                        padding:10px 18px;
                                        border:0;
                                        background:#0f766e;
                                        color:white;
                                        border-radius:6px;
                                        cursor:pointer;
                                        margin-bottom:20px;
                                      }

                                      @media print {
                                        .print {
                                          display:none;
                                        }
                                      }
                                    </style>
                                  </head>

                                  <body>

                                    <button class="print"
                                      onclick="window.print()">
                                      Print / Save as PDF
                                    </button>

                                    <header>
                                      <h1>WALKIFY</h1>
                                      <p>Warehouse and Purchasing Operations</p>
                                    </header>

                                    <h2>Goods Receipt Note</h2>

                                    <div class="metadata">
                                      <strong>Purchase order:</strong>
                                      ${escapeHtml(order.reference)}
                                      <br>

                                      <strong>Receipt reference:</strong>
                                      ${escapeHtml(receipt.receiptId)}
                                      <br>

                                      <strong>Recorded date:</strong>
                                      ${escapeHtml(
                                        receipt.createdAt
                                          ?new Date(receipt.createdAt).toLocaleString()
                                          :'Unavailable'
                                      )}
                                    </div>

                                    <table>
                                      <thead>
                                        <tr>
                                          <th>Product variant</th>
                                          <th>Good units</th>
                                          <th>Damaged units</th>
                                          <th>Total units</th>
                                        </tr>
                                      </thead>

                                      <tbody>
                                        ${tableRows}
                                      </tbody>
                                    </table>

                                    <div class="totals">
                                      <strong>Good units:</strong> ${good}
                                      <br>
                                      <strong>Damaged units:</strong> ${damaged}
                                      <br>
                                      <strong>Total received:</strong> ${good+damaged}
                                    </div>

                                    <footer>
                                      Generated from recorded Walkify
                                      purchase receipt history.
                                      This document does not create or
                                      modify inventory transactions.
                                    </footer>

                                  </body>
                                  </html>
                                `;

                                const printWindow=window.open(
                                  '',
                                  '_blank',
                                  'width=900,height=800'
                                );

                                if(!printWindow){
                                  setError(
                                    'Allow browser pop-ups to print the receipt.'
                                  );
                                  return;
                                }

                                printWindow.opener=null;
                                printWindow.document.open();
                                printWindow.document.write(documentHtml);
                                printWindow.document.close();
                              }}
                            >
                              Print / Save receipt PDF
                            </button>
                          </div>

                          <p>
                            {receipt.createdAt
                              ? new Date(receipt.createdAt).toLocaleString()
                              : 'Date unavailable'}
                          </p>

                          <div style={{ overflowX: 'auto' }}>
                            <table style={{ width: '100%', textAlign: 'left' }}>
                              <thead>
                                <tr>
                                  <th>Variant</th>
                                  <th>Good</th>
                                  <th>Damaged</th>
                                  <th>Total</th>
                                </tr>
                              </thead>
                              <tbody>
                                {(receipt.lines || []).map((line: any) => (
                                  <tr key={line.variantId}>
                                    <td>{variantLabel(line.variantId)}</td>
                                    <td>{line.goodQty}</td>
                                    <td>{line.damagedQty}</td>
                                    <td>{line.totalQty}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )
                    )}
                  </div>
                )}
              </div>
              {order.status === 'SUBMITTED' && (
                <button style={{ ...buttonStyle, marginTop: 12 }}
                  disabled={busy}
                  onClick={() => receiveOrder(order)}>
                  Post goods receipt
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
