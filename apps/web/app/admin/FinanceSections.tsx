'use client';
import ui from './record-workspace.module.css';

export default function FinanceSections({label,options,value,onChange,disabled=false}:{
 label:string;options:string[];value:string;onChange:(name:string)=>void;disabled?:boolean;
}){
 return <div role="group" aria-label={label} className={ui.finance}>
  {options.map(name=><button type="button" key={name} disabled={disabled}
   aria-pressed={value===name} onClick={()=>onChange(name)}>
   {name}
  </button>)}
 </div>;
}
