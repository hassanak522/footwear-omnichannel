
'use client';

export type RecordFocus={
 kind:
  'product'|'variant'|'supplier'|
  'purchase-order'|'transfer'|'stock-count'|'employee';
 id:string;
 tab:string;
};

export type FocusProps={
 recordFocus?:RecordFocus|null;
 onClearFocus?:()=>void;
};

const destinations:
 Record<string,{kind:RecordFocus['kind'];tab:string}>={
 'server-product':{kind:'product',tab:'Catalog'},
 'Product':{kind:'product',tab:'Catalog'},
 'server-variant':{kind:'variant',tab:'Catalog'},
 'Variant':{kind:'variant',tab:'Catalog'},
 'server-supplier':{kind:'supplier',tab:'Purchasing'},
 'Supplier':{kind:'supplier',tab:'Purchasing'},
 'server-po':{kind:'purchase-order',tab:'Purchasing'},
 'Purchase order':{kind:'purchase-order',tab:'Purchasing'},
 'server-transfer':{kind:'transfer',tab:'Transfers'},
 'Transfer':{kind:'transfer',tab:'Transfers'},
 'server-count':{kind:'stock-count',tab:'Count history'},
 'Stock count':{kind:'stock-count',tab:'Count history'},
 'server-employee':{kind:'employee',tab:'Staff Management'}
};

function validId(id:string){
 return /^[A-Za-z0-9_-]{1,128}$/.test(id);
}

export function recordFocusFor(value:string):RecordFocus|null{

 const position=value.indexOf(':');

 if(position<1)return null;

 const prefix=value.slice(0,position);
 const id=value.slice(position+1);

 if(!Object.prototype.hasOwnProperty.call(
  destinations,prefix
 ))return null;

 if(!validId(id))return null;

 return {...destinations[prefix],id};

}

/*
 Employee record identifiers are placed in a temporary
 URL fragment, not sent as server query parameters.
*/

export function employeeFocusHref(id:string){

 if(!validId(id))return '/admin/hr';

 return '/admin/hr#wf-employee='+encodeURIComponent(id);

}

export function consumeEmployeeFocus():string{

 if(typeof window==='undefined')return '';

 const prefix='#wf-employee=';

 if(!window.location.hash.startsWith(prefix))return '';

 let id='';

 try{
  const value=decodeURIComponent(
   window.location.hash.slice(prefix.length)
  );

  if(validId(value))id=value;

 }catch{}

 window.history.replaceState(
  window.history.state,
  '',
  window.location.pathname+window.location.search
 );

 return id;

}

export function RecordFocusBanner({
 active,
 matched,
 description,
 onClear
}:{
 active:boolean;
 matched:boolean;
 description?:string;
 onClear?:()=>void;
}){

 if(!active)return null;

 return <div className="wf-record-focus" role="status">

  <div>

   <strong>Record focus active</strong>

   <p>{
    matched
     ?description||'Showing the exact matching loaded record.'
     :'Waiting for the record, or it is unavailable in the loaded register.'
   }</p>

  </div>

  {onClear&&
   <button type="button"
    className="secondary"
    onClick={onClear}>
    Clear record focus
   </button>
  }

 </div>;

}
