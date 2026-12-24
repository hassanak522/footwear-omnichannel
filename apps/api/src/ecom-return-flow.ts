import {ConflictException} from '@nestjs/common';
export type Rules={version:number,refundDays:number,exchangeDays:number,sendDays:number,branch:boolean,courier:boolean};
export function valid(ok:unknown,msg:string):asserts ok{
  if(!ok)throw new ConflictException(msg);
}
export function within(at:Date,days:number,now:Date){
  return days>0 && now>=at && now.getTime()<=at.getTime()+days*86400000;
}
export function budget(sold:number,prior:{quantity:number,status:string}[],requested:number){
  const used=prior.reduce((n,r)=>n+(['REJECTED','EXPIRED'].includes(r.status)?0:r.quantity),0);
  valid(requested>0&&used+requested<=sold,'Quantity already requested or exceeds delivered quantity');
}
export function review(state:string,action:string,expires:Date|null,now:Date){
  const allowed:Record<string,string[]>={
    REQUESTED:['APPROVE','REJECT'],APPROVED:['EXPIRE'],ROUTED:['RECEIVE','EXPIRE'],
    DECLARED:['RECEIVE'],RECEIVED:['RECEIVE','INSPECT'],INSPECTED:['AUTHORIZE','DECLINE']
  };
  valid(allowed[state]?.includes(action),'Invalid return transition');
  if(action==='EXPIRE')valid(expires&&now>expires,'Return deadline has not passed');
}
export function inspect(total:number,good:number,bad:number,held:number){
  valid([good,bad,held].every(n=>Number.isInteger(n)&&n>=0)&&good+bad+held===total,
    'Classify every received pair exactly once');
}
