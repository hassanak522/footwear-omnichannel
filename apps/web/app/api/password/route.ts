export const maxDuration = 180;
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
function apiBase() {
  // R10_3D39_UPSTREAM_CONFIGURATION
  const value = process.env.INTERNAL_API_URL ||
    (process.env.NODE_ENV === 'production'
      ? ''
      : 'http://127.0.0.1:3001');

  if (!value.trim()) {
    throw new Error('INTERNAL_API_URL is required');
  }

  const url = new URL(value);

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new Error('Invalid INTERNAL_API_URL');
  }

  return url.origin;
}
export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== request.nextUrl.origin) return NextResponse.json({ message: 'Invalid origin' }, { status: 403 });
  if (!request.headers.get('content-type')?.startsWith('application/json')) return NextResponse.json({ message: 'JSON required' }, { status: 415 });
  try {
    const data=await request.json();
    if(!data||!['change','recover','code'].includes(data.action)||typeof data.email!=='string'||
       typeof data.proof!=='string'||data.email.length>320||data.proof.length>1024||
       (data.action!=='code'&&(typeof data.replacement!=='string'||data.replacement.length>72))){
      return NextResponse.json({error:true},{status:400});
    }
    const {action,email,proof,replacement}=data;
    const upstream=await fetch(apiBase()+'/api/v1/auth/password',{
      method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',
      body:JSON.stringify({action,email,proof,replacement}),redirect:'error',signal:AbortSignal.timeout(90000)
    });
    const headers={'Cache-Control':'private, no-store'};
    if(!upstream.ok){
      await upstream.body?.cancel();
      return NextResponse.json({error:true},{headers,status:[400,401,429].includes(upstream.status)?upstream.status:502});
    }
    const answer=await upstream.json();
    if(action==='code'&&typeof answer?.code==='string'&&/^[a-f0-9]{64}$/.test(answer.code)){
      return NextResponse.json({code:answer.code},{headers});
    }
    if(action!=='code'&&answer?.changed===true)return NextResponse.json({changed:true},{headers});
    return NextResponse.json({error:true},{status:502});
  }catch{
    return NextResponse.json({error:true},{status:502});
  }
}
