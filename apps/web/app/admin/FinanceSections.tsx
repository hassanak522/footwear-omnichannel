'use client';

export default function FinanceSections({label,options,value,onChange,disabled=false}:{
 label:string;options:string[];value:string;onChange:(name:string)=>void;disabled?:boolean;
}){
 return <div role="group" aria-label={label} style={{display:'flex',flexWrap:'wrap',gap:6,margin:'12px 0 16px'}}>
  {options.map(name=><button type="button" key={name} disabled={disabled}
   aria-pressed={value===name} onClick={()=>onChange(name)}
   style={{border:'1px solid '+(name===value?'#104c72':'#cbd5e1'),borderRadius:8,
    background:name===value?'#104c72':'#fff',color:name===value?'#fff':'#16334d',
    fontSize:14,fontWeight:600,padding:'9px 14px',cursor:disabled?'default':'pointer'}}>
   {name}
  </button>)}
 </div>;
}
