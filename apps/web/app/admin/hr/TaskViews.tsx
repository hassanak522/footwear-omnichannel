'use client';

import {useState,type ReactNode} from 'react';
import SectionButtons from '../FinanceSections';

export default function TaskViews({label,views,busy=false}:{
 label:string; views:Record<string,ReactNode>; busy?:boolean;
}){
 const [choice,setChoice]=useState('');
 const names=Object.keys(views).filter(name=>views[name]!=null&&views[name]!==false);
 const active=names.includes(choice)?choice:names[0];
 return <>
  {names.length>1&&<SectionButtons label={label} options={names} value={active} disabled={busy} onChange={setChoice}/>}
  {names.map(name=><div key={name} hidden={active!==name}>{views[name]}</div>)}
 </>;
}
