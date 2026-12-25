import {NextRequest,NextResponse} from 'next/server';

const name='__Host-walkify-online';
const opts={httpOnly:true,secure:true,sameSite:'strict' as const,path:'/'};
const reply=(status:number,data:unknown={})=>NextResponse.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
const clear=(r:NextResponse)=>{r.cookies.set(name,'',{...opts,maxAge:0});return r};
export async function POST(req:NextRequest){
  const site=process.env.ECOM_ADMIN_ORIGIN,api=process.env.ECOM_API_ORIGIN;
  if(!site||!api)return reply(503);
  if(req.headers.get('origin')!==site||req.headers.get('content-type')!=='application/json'||
     req.headers.get('x-walkify')!=='partner')return reply(403);
  try{
    const url=new URL(api);
    if(url.protocol!=='https:'||url.origin!==api||new URL(site).origin!==site)return reply(503);
  }catch{return reply(503)}
  if(Number(req.headers.get('content-length'))>65536)return reply(413);
  const input=await req.json().catch(()=>null);
  if(!input||typeof input.action!=='string')return reply(400);
  const {action,days,email,password}=input;
  const token=req.cookies.get(name)?.value;
  const valid=(v:unknown)=>typeof v==='string'&&/^ec1_[A-Za-z0-9_-]{43}$/.test(v);
  let path:string,body:string|undefined;
  if(action==='login'){
    if(typeof email!=='string'||typeof password!=='string'||email.length>254||password.length>72)return reply(400);
    path='auth/login';body=JSON.stringify({email,password});
  }else{
    if(!valid(token))return clear(reply(401));
    if(action==='dashboard'&&[7,30,90].includes(days))path='dashboard?days='+days;
    else if(action==='search'&&typeof input.q==='string'&&input.q.length>=2&&input.q.length<=64)
      path='dashboard/search?q='+encodeURIComponent(input.q);
    else if(action==='products'){
      const {after='',q=''}=input;
      if(typeof after!=='string'||after.length>36||typeof q!=='string'||q.length>64)return reply(400);
      path='catalog?'+new URLSearchParams({after,q}).toString();
    }else if(action==='saveProduct'||action==='requestStock'){
      const {requestId,listingId,version,quantity,title,description,price,published,lowAt,target,media}=input;
      const common={requestId,listingId,version};
      path=action==='saveProduct'?'catalog/edit':'catalog/request';
      body=JSON.stringify(action==='saveProduct'?{...common,title,description,price,published,lowAt,target,media}:{...common,quantity});
      if(new TextEncoder().encode(body).length>65536)return reply(413);
    }
    else if(action==='operations'){
      const {op,id,after,data}=input;
      const uuid=(s:unknown)=>typeof s==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s);
      const reads=new Map([['delivery','cod/delivery'],['policy','return-admin/policy'],['carriers','shipping/carriers']]);
      const writes=new Map([['decide','orders/decision'],['advance','cod/advance'],['ship','shipping/batch'],
        ['return','return-admin/decision'],['saveDelivery','cod/delivery'],['savePolicy','return-admin/policy'],['carrier','shipping/carriers']]);
      if(reads.has(op))path=reads.get(op)!;
      else if(op==='orders'||op==='returns'){
        if(after!==undefined&&!(op==='orders'?uuid(after):typeof after==='string'&&/^WR-[0-9A-F]{20}$/.test(after)))return reply(400);
        path=(op==='orders'?'orders':'return-admin')+(after?'?after='+after:'');
      }else if((op==='order'||op==='profile'||op==='history')&&uuid(id)){
        path=op==='order'?'orders/'+id:op==='profile'?'cod/profile/'+id:'return-admin/'+id+'/history';
      }else if(writes.has(op)&&data&&typeof data==='object'&&!Array.isArray(data)){
        if(op==='advance'&&!['REQUEST','WAIVE'].includes(data.action))return reply(400);
        path=writes.get(op)!;
        body=JSON.stringify(op==='ship'?{actions:[data]}:data);
        if(new TextEncoder().encode(body).length>65536)return reply(413);
      }else return reply(400);
    }
    else if(action==='money'){
      const {op,after,carrier,state,data}=input;
      const uuid=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x);
      if(after!==undefined&&!uuid(after))return reply(400);
      const suffix=after?'?after='+after:'';
      const writes=new Map([['manual','finance/manual'],['source','finance/source'],['review','finance/review'],
        ['deposit','remittances/submit'],['verify','remittances/review'],['preview','closing/preview'],
        ['close','closing/submit'],['decide','closing/review'],['payment','closing/settlement']]);
      if(op==='ledger'&&['APPROVED','PENDING','REJECTED'].includes(state))
        path='finance/register?state='+state+(after?'&after='+after:'');
      else if(op==='balances')path='finance/balances';
      else if(op==='statement')path='closing/statement'+suffix;
      else if((op==='due'||op==='batches')&&uuid(carrier))
        path='remittances/'+(op==='due'?'outstanding/':'register/')+carrier+suffix;
      else if(writes.has(op)&&data&&typeof data==='object'&&!Array.isArray(data)){
        path=writes.get(op)!;
        body=JSON.stringify(data);
        if(new TextEncoder().encode(body).length>60000)return reply(413);
      }else return reply(400);
    }
    else if(action==='content')path='content';
    else if(action==='saveContent'){
      const {requestId,version,operation,blocks}=input;
      if(!['SAVE','RELEASE','WITHDRAW'].includes(operation)||!Array.isArray(blocks)||blocks.length>60)return reply(400);
      path='content';body=JSON.stringify({requestId,version,operation,blocks});
      if(new TextEncoder().encode(body).length>56000)return reply(413);
    }
    else if(action==='insights'&&[7,30,90].includes(days))path='dashboard/insights?days='+days;
    else if(action==='access')path='auth/session';
    else if(action==='passwordChange'){
      const {currentPassword,newPassword}=input;
      if(![currentPassword,newPassword].every(x=>typeof x==='string'&&x.length>=12&&new TextEncoder().encode(x).length<=72)
        ||currentPassword===newPassword)return reply(400);
      path='security/change-password';body=JSON.stringify({currentPassword,newPassword});
    }
    else if(action==='logout'){path='auth/logout';body='{}'}
    else if(action==='all'){path='security/logout-all';body='{}'}
    else return reply(400);
  }
  try{
    const headers:Record<string,string>={'Content-Type':'application/json'};
    if(action!=='login')headers.Authorization='Bearer '+token;
    const r=await fetch(api+'/api/v1/ecom/'+path,{method:body?'POST':'GET',body,headers,
      cache:'no-store',redirect:'error',signal:AbortSignal.timeout(25000)});
    if(action==='logout'||action==='all')return clear(reply(r.ok?200:502));
    if(action==='passwordChange'&&r.status===401)return reply(400);
    if(!r.ok)return r.status===401?clear(reply(401)):reply([400,403,404,409,413,429].includes(r.status)?r.status:502);
    const data=await r.json();
    if(action==='passwordChange')return data.passwordChanged&&data.signInRequired?clear(reply(200)):reply(502);
    if(action==='access')return Array.isArray(data.permissions)?reply(200,{permissions:data.permissions}):reply(502);
    if(action==='insights')return reply(200,data);
    if(['dashboard','search','products','saveProduct','requestStock','operations','money','content','saveContent'].includes(action))return reply(200,data);
    if(!valid(data.accessToken))return reply(502);
    const out=reply(200);out.cookies.set(name,data.accessToken,{...opts,maxAge:3600});return out;
  }catch{return ['logout','all'].includes(action)?clear(reply(502)):reply(502)}
}
