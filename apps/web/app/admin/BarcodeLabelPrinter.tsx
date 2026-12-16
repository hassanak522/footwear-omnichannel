'use client';

import {useState} from 'react';
import JsBarcode from 'jsbarcode';

export type BarcodeLabel = {
 id:string;
 title:string;
 sku:string;
 barcode:string;
 size:string;
 color:string;
 price?:number|string;
 quantity:number;
};

type Format='CODE128'|'EAN13';

const MAX_LABELS=2000;

function escapeHtml(value:unknown){
 return String(value??'')
  .replace(/&/g,'&amp;')
  .replace(/</g,'&lt;')
  .replace(/>/g,'&gt;')
  .replace(/"/g,'&quot;')
  .replace(/'/g,'&#39;');
}

function validEan13(value:string){

 if(!/^\d{13}$/.test(value))return false;

 const digits=value.split('').map(Number);

 const sum=digits.slice(0,12).reduce(
  (total,digit,index)=>
   total+digit*(index%2===0?1:3),
  0
 );

 return (10-sum%10)%10===digits[12];

}

export function generateInternalBarcode(
 existing:string[]=[]
){

 const used=new Set(
  existing.map(v=>v.trim().toLowerCase())
 );

 for(let attempt=0;attempt<100;attempt++){

  const bytes=new Uint8Array(6);

  crypto.getRandomValues(bytes);

  const value='W'+Array.from(bytes)
   .map(v=>v.toString(16).padStart(2,'0'))
   .join('').toUpperCase();

  if(!used.has(value.toLowerCase()))return value;

 }

 throw new Error(
  'Could not generate an unused barcode'
 );

}

function barcodeSvg(
 barcode:string,
 format:Format
){

 if(!barcode||barcode!==barcode.trim()){
  throw new Error(
   'Barcode is empty or contains outer whitespace'
  );
 }

 if(!/^[\x20-\x7E]+$/.test(barcode)){
  throw new Error(
   'Barcode contains unsupported characters'
  );
 }

 if(format==='EAN13'&&!validEan13(barcode)){
  throw new Error(
   `Invalid EAN-13 checksum: ${barcode}`
  );
 }

 const svg=document.createElementNS(
  'http://www.w3.org/2000/svg',
  'svg'
 );

 JsBarcode(svg,barcode,{
  format,
  width:2,
  height:65,
  margin:20,
  displayValue:false,
  lineColor:'#000000',
  background:'#ffffff'
 });

 /* R14A1_SVG_DIMENSION_COMPATIBILITY */

 const readDimension=(value:string|null):number=>{

  if(!value)return NaN;

  const normalized=value.trim();

  if(!/^\d+(?:\.\d+)?(?:px)?$/i.test(normalized)){
   return NaN;
  }

  const result=Number.parseFloat(normalized);

  return Number.isFinite(result)&&result>0
   ?result
   :NaN;

 };

 const existingViewBox=(
  svg.getAttribute('viewBox')||''
 ).trim().split(/[\s,]+/).map(Number);

 const validViewBox=
  existingViewBox.length===4&&
  existingViewBox.every(Number.isFinite)&&
  existingViewBox[2]>0&&
  existingViewBox[3]>0;

 let originalWidth=readDimension(
  svg.getAttribute('width')
 );

 let originalHeight=readDimension(
  svg.getAttribute('height')
 );

 if(!Number.isFinite(originalWidth)&&validViewBox){
  originalWidth=existingViewBox[2];
 }

 if(!Number.isFinite(originalHeight)&&validViewBox){
  originalHeight=existingViewBox[3];
 }

 if(
  !Number.isFinite(originalWidth)||
  !Number.isFinite(originalHeight)||
  originalWidth<=0||
  originalHeight<=0
 ){

  throw new Error(
   `Barcode rendering failed: ${barcode}. `+
   `SVG width=${svg.getAttribute('width')}, `+
   `height=${svg.getAttribute('height')}, `+
   `viewBox=${svg.getAttribute('viewBox')}`
  );

 }

 svg.setAttribute(
  'viewBox',
  `0 0 ${originalWidth} ${originalHeight}`
 );

 svg.removeAttribute('width');
 svg.removeAttribute('height');

 svg.setAttribute(
  'preserveAspectRatio',
  'xMidYMid meet'
 );

 return {
  markup:new XMLSerializer()
   .serializeToString(svg),
  modules:originalWidth/2
 };

}

/* R14B2_SHARED_PRINTING */
export default function BarcodeLabelPrinter({
 labels,
 onClose,
 maxQuantity,
 initialShowPrice=true
}:{
 labels:BarcodeLabel[];
 onClose:()=>void;
 maxQuantity?:number;
 initialShowPrice?:boolean;
}){

 const [rows,setRows]=useState(
  labels.map(v=>({...v}))
 );

 const [width,setWidth]=useState(60);
 const [height,setHeight]=useState(40);
 const [format,setFormat]=useState<Format>(
  'CODE128'
 );

 const [showPrice,setShowPrice]=useState(initialShowPrice);

 const [layout,setLayout]=useState<
  'THERMAL'|'A4'
 >('THERMAL');

 const [error,setError]=useState('');

 const total=rows.reduce(
  (sum,row)=>sum+row.quantity,
  0
 );

 function print(){

  if(maxQuantity!==undefined){

   const requested=rows.reduce(
    (sum,row)=>sum+row.quantity,0
   );

   if(
    !Number.isSafeInteger(maxQuantity)||
    maxQuantity<1||
    !Number.isSafeInteger(requested)||
    requested<1||
    requested>maxQuantity
   ){
    setError(
     `Print quantity must be between 1 and ${maxQuantity}`
    );
    return;
   }

  }

  setError('');

  let popup:Window|null=null;

  try{

   if(
    !Number.isInteger(width)||
    !Number.isInteger(height)||
    width<40||width>100||
    height<30||height>100
   ){
    throw new Error(
     'Use label width 40-100 mm and height 30-100 mm'
    );
   }

   if(
    rows.some(row=>
     !Number.isInteger(row.quantity)||
     row.quantity<0
    )||
    total<1||total>MAX_LABELS
   ){
    throw new Error(
     `Enter between 1 and ${MAX_LABELS} whole labels`
    );
   }

   const selected=rows.filter(
    row=>row.quantity>0
   );

   const rendered=selected.map(row=>{

    const svg=barcodeSvg(
     row.barcode,
     format
    );

    // Avoid excessively compressed barcode bars.
    // Approximate minimum module width: 0.25 mm.

    if((width-4)/svg.modules<0.25){
     throw new Error(
      `Barcode ${row.barcode} requires a wider label`
     );
    }

    const price=Number(row.price);

    const priceHtml=
     showPrice&&
     row.price!==undefined&&
     row.price!==null&&
     row.price!==''&&
     Number.isFinite(price)
      ?`<div class="price">PKR ${
        escapeHtml(price.toFixed(2))
       }</div>`
      :'';

    const label=`
     <article class="label">
      <div class="brand">WALKIFY</div>
      <div class="title">${
       escapeHtml(row.title)
      }</div>
      <div class="details">
       Size ${escapeHtml(row.size)}
       | ${escapeHtml(row.color)}
      </div>
      <div class="sku">
       SKU: ${escapeHtml(row.sku)}
      </div>
      <div class="barcode">${svg.markup}</div>
      <div class="number">${
       escapeHtml(row.barcode)
      }</div>
      ${priceHtml}
     </article>
    `;

    return label.repeat(row.quantity);

   }).join('');

   const thermal=layout==='THERMAL';

   const columns=Math.max(
    1,
    Math.floor(194/width)
   );

   const documentHtml=`
    <!doctype html>
    <html>
    <head>
     <meta charset="utf-8">
     <title>Walkify Product Barcode Labels</title>
     <style>
      @page {
       size: ${
        thermal
         ?`${width}mm ${height}mm`
         :'A4'
       };
       margin:${thermal?'0':'8mm'};
      }

      * {box-sizing:border-box}

      body {
       margin:0;
       color:#000;
       background:#fff;
       font-family:Arial,sans-serif;
      }

      .toolbar {
       padding:12px;
       background:#f1f5f9;
       margin-bottom:12px;
      }

      .toolbar button {
       padding:10px 18px;
       cursor:pointer;
      }

      .labels {
       display:${thermal?'block':'grid'};
       grid-template-columns:
        repeat(${columns},${width}mm);
       gap:0;
       align-content:start;
      }

      .label {
       width:${width}mm;
       height:${height}mm;
       padding:1.5mm 2mm;
       display:flex;
       flex-direction:column;
       align-items:center;
       justify-content:center;
       overflow:hidden;
       text-align:center;
       break-inside:avoid;
       page-break-inside:avoid;
       ${
        thermal
         ?'break-after:page;'
         :'border:0.2mm solid #ddd;'
       }
      }

      .label:last-child {
       break-after:auto;
      }

      .brand {
       font-size:9pt;
       font-weight:700;
       line-height:1.05;
      }

      .title {
       font-size:7.5pt;
       font-weight:700;
       line-height:1.1;
       max-width:100%;
       overflow:hidden;
       text-overflow:ellipsis;
       white-space:nowrap;
      }

      .details,.sku {
       font-size:7pt;
       line-height:1.1;
       max-width:100%;
       overflow:hidden;
       text-overflow:ellipsis;
       white-space:nowrap;
      }

      .barcode {
       width:100%;
       height:${Math.max(9,height-22)}mm;
       flex-shrink:0;
      }

      .barcode svg {
       width:100%;
       height:100%;
       display:block;
      }

      .number {
       font-size:7pt;
       line-height:1.1;
       letter-spacing:.2mm;
      }

      .price {
       font-size:8pt;
       font-weight:700;
       line-height:1.1;
      }

      @media print {
       .toolbar {display:none}
       body {margin:0}
      }

      @media screen {
       .label {
        outline:1px solid #ddd;
       }
      }
     </style>
    </head>
    <body>
     <div class="toolbar">
      <button onclick="window.print()">
       Print / Save as PDF
      </button>
      <strong>${total} labels</strong>
      <p>
       Select the correct printer and paper size.
       Use actual size / 100% scaling.
       Disable browser headers and footers.
      </p>
     </div>
     <main class="labels">${rendered}</main>
    </body>
    </html>
   `;

   popup=window.open(
    '',
    '_blank',
    'width=1000,height=800'
   );

   if(!popup){
    throw new Error(
     'Allow browser pop-ups to print labels'
    );
   }

   popup.opener=null;

   popup.document.open();
   popup.document.write(documentHtml);
   popup.document.close();

  }catch(e){

   if(popup)popup.close();

   setError(
    e instanceof Error
     ?e.message
     :'Unable to generate barcode labels'
   );

  }

 }

 return <section className="card stack"
  style={{
   border:'2px solid #64748b',
   margin:'12px 0',
   padding:16
  }}>

  <div className="row">
   <h3>Print product barcode labels</h3>
   <button type="button"
    className="secondary"
    onClick={onClose}>
    Close
   </button>
  </div>

  {error&&<p role="alert" className="error">
   {error}
  </p>}

  <div className="row"
   style={{flexWrap:'wrap'}}>

   <label>Barcode format
    <select value={format}
     onChange={e=>setFormat(
      e.target.value as Format
     )}>
     <option value="CODE128">Code 128</option>
     <option value="EAN13">EAN-13</option>
    </select>
   </label>

   <label>Print layout
    <select value={layout}
     onChange={e=>setLayout(
      e.target.value as 'THERMAL'|'A4'
     )}>
     <option value="THERMAL">
      Thermal label roll
     </option>
     <option value="A4">
      A4 label sheet
     </option>
    </select>
   </label>

   <label>Label width (mm)
    <input type="number"
     min={40} max={100}
     value={width}
     onChange={e=>setWidth(
      Number(e.target.value)
     )}/>
   </label>

   <label>Label height (mm)
    <input type="number"
     min={30} max={100}
     value={height}
     onChange={e=>setHeight(
      Number(e.target.value)
     )}/>
   </label>

   <label>
    <input type="checkbox"
     checked={showPrice}
     onChange={e=>setShowPrice(
      e.target.checked
     )}/>
    Include selling price
   </label>

  </div>

  <div style={{overflowX:'auto'}}>
   <table>
    <thead><tr>
     <th>Product</th>
     <th>SKU / Barcode</th>
     <th>Size / Color</th>
     <th>Labels</th>
    </tr></thead>
    <tbody>
     {rows.map((row,index)=><tr key={index}>
      <td>{row.title}</td>
      <td>{row.sku}<br/>{row.barcode}</td>
      <td>{row.size} / {row.color}</td>
      <td>
       <input type="number"
        min={0} max={MAX_LABELS}
        step={1}
        aria-label={`Label quantity ${row.sku}`}
        value={row.quantity}
        onChange={e=>setRows(current=>
         current.map((v,i)=>
          i===index
           ?{
             ...v,
             quantity:Number(e.target.value)
            }
           :v
         )
        )}/>
      </td>
     </tr>)}
    </tbody>
   </table>
  </div>

  <p><strong>{total} labels selected</strong></p>

  <p className="muted">
   Printing does not change inventory quantities
   or confirm physical printer completion.
  </p>

  <button type="button"
   disabled={!total||total>MAX_LABELS}
   onClick={print}>
   Generate print preview
  </button>

 </section>;

}