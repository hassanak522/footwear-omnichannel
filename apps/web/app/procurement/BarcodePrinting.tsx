'use client';

import React from 'react';

const patterns=[
 '212222','222122','222221','121223','121322',
 '131222','122213','122312','132212','221213',
 '221312','231212','112232','122132','122231',
 '113222','123122','123221','223211','221132',
 '221231','213212','223112','312131','311222',
 '321122','321221','312212','322112','322211',
 '212123','212321','232121','111323','131123',
 '131321','112313','132113','132311','211313',
 '231113','231311','112133','112331','132131',
 '113123','113321','133121','313121','211331',
 '231131','213113','213311','213131','311123',
 '311321','331121','312113','312311','332111',
 '314111','221411','431111','111224','111422',
 '121124','121421','141122','141221','112214',
 '112412','122114','122411','142112','142211',
 '241211','221114','413111','241112','134111',
 '111242','121142','121241','114212','124112',
 '124211','411212','421112','421211','212141',
 '214121','412121','111143','111341','131141',
 '114113','114311','411113','411311','113141',
 '114131','311141','411131','211412','211214',
 '211232','2331112'
];

function escapeHtml(value:unknown){

 return String(value??'')
  .replace(/&/g,'&amp;')
  .replace(/</g,'&lt;')
  .replace(/>/g,'&gt;')
  .replace(/"/g,'&quot;')
  .replace(/'/g,'&#39;');
}

function barcodeSvg(value:string){

 if(!/^[\x20-\x7E]{1,48}$/.test(value)){
  throw new Error(
   'Barcode must contain 1-48 printable ASCII characters.'
  );
 }

 const codes=[104];

 for(const char of value){
  codes.push(char.charCodeAt(0)-32);
 }

 let checksum=104;

 for(let i=1;i<codes.length;i++){
  checksum+=codes[i]*i;
 }

 codes.push(checksum%103,106);

 let x=10;

 const bars:string[]=[];

 for(const code of codes){

  const pattern=patterns[code];

  for(let i=0;i<pattern.length;i++){

   const width=Number(pattern[i]);

   if(i%2===0){
    bars.push(
     '<rect x="'+x+'" y="0" width="'+width+
     '" height="48" fill="#000"/>'
    );
   }

   x+=width;
  }
 }

 const width=x+10;

 // Minimum module width of 0.25 mm.
 // Reject values that do not fit the selected label.

 if(width*0.25>46){
  throw new Error(
   'Barcode is too long for a 50 mm label. Use a larger label format.'
  );
 }

 return '<svg xmlns="http://www.w3.org/2000/svg" '+
  'viewBox="0 0 '+width+' 48" '+
  'width="'+(width*0.25)+'mm" height="12mm" '+
  'shape-rendering="crispEdges">'+
  bars.join('')+'</svg>';
}

export default function BarcodePrinting({
 job,disabled=false
}:{
 job:any;
 disabled?:boolean;
}){

 function print(){

  let popup:Window|null=null;

  try{

   const value=String(job.barcodeSnapshot??'');
   const quantity=Number(job.labelQuantity);

   if(
    !Number.isSafeInteger(quantity)||
    quantity<1||
    quantity>1000000
   ){
    throw new Error('Invalid barcode label quantity.');
   }

   const entered=window.prompt(
    'Number of labels to print (maximum 500 per batch)',
    String(Math.min(quantity,500))
   );

   if(entered===null)return;

   const count=Number(entered);

   if(
    !Number.isSafeInteger(count)||
    count<1||
    count>Math.min(quantity,500)
   ){
    throw new Error('Invalid print batch quantity.');
   }

   const svg=barcodeSvg(value);

   const label=
    '<section class="label">'+
    '<div class="brand">WALKIFY</div>'+
    '<div class="sku">'+
    escapeHtml(job.skuSnapshot)+'</div>'+
    svg+
    '<div class="value">'+
    escapeHtml(value)+'</div>'+
    '</section>';

   popup=window.open(
    '','_blank','width=800,height=650'
   );

   if(!popup){
    throw new Error(
     'Allow browser pop-ups to open barcode printing.'
    );
   }

   popup.opener=null;

   popup.document.open();

   popup.document.write(
    '<!doctype html><html><head>'+
    '<meta charset="utf-8">'+
    '<title>Walkify Barcode Labels</title>'+
    '<style>'+
    '@page{size:50mm 30mm;margin:0}'+
    '*{box-sizing:border-box}'+
    'body{margin:0;font-family:Arial,sans-serif}'+
    '.label{width:50mm;height:30mm;padding:2mm;'+
    'display:flex;flex-direction:column;'+
    'align-items:center;justify-content:center;'+
    'overflow:hidden;break-after:page;'+
    'page-break-after:always}'+
    '.label:last-child{break-after:auto;page-break-after:auto}'+
    '.brand{font-size:9pt;font-weight:bold}'+
    '.sku{font-size:8pt;max-width:46mm;'+
    'overflow:hidden;white-space:nowrap}'+
    '.value{font-size:8pt;letter-spacing:.3px}'+
    '@media screen{.label{border:1px solid #ccc;margin:5px}}'+
    '</style></head><body>'+
    label.repeat(count)+
    '</body></html>'
   );

   popup.document.close();
   popup.focus();
   popup.print();

  }catch(e){

   if(popup)popup.close();

   window.alert(
    e instanceof Error?e.message:String(e)
   );
  }
 }

 return <button
  disabled={disabled}
  onClick={print}
  style={{
   padding:'9px 13px',
   background:'#172b3a',
   color:'#fff',
   border:0,
   borderRadius:6,
   cursor:'pointer',
   fontWeight:600
  }}
 >Print labels</button>;
}
