'use client';
import ui from './record-workspace.module.css';

export default function FinanceSections({label,options,value,onChange,disabled=false}:{
 label:string;options:string[];value:string;onChange:(name:string)=>void;disabled?:boolean;
}){
 return <div role="group" aria-label={label} className={ui.finance}>
  {options.length>2&&<select className={ui.picker} aria-label={label} disabled={disabled}
   value={options.includes(value)?value:''} onChange={e=>onChange(e.target.value)}>
   {!options.includes(value)&&<option value="" disabled>Choose a task</option>}
   {options.map(name=><option key={name} value={name}>{name}</option>)}
  </select>}
  {options.map(name=><button type="button" key={name} disabled={disabled}
   aria-pressed={value===name} onClick={()=>onChange(name)}>
   {name}
  </button>)}
 </div>;
}
