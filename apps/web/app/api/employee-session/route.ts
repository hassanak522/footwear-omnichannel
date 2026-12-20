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
  let credentials: { email?: unknown; password?: unknown };
  try { credentials = await request.json(); } catch { return NextResponse.json({ message: 'Invalid JSON' }, { status: 400 }); }
  if (typeof credentials.email !== 'string' || typeof credentials.password !== 'string' || credentials.email.length > 320 || credentials.password.length > 1024) return NextResponse.json({ message: 'Invalid credentials' }, { status: 400 });
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    let upstream: Response;
    let data: { accessToken?: unknown } = {};

    try {
      upstream = await fetch(
        `${apiBase()}/api/v1/auth/login`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(credentials),
          cache: 'no-store',
          signal: controller.signal,
          redirect: 'manual'
        }
      );

      if (upstream.ok) {
        data = await upstream.json();
      } else {
        await upstream.body?.cancel();
      }
    } finally {
      clearTimeout(timeout);
    }
    if (!upstream.ok) {
      const headers = {
        'Cache-Control': 'no-store'
      };

      if (upstream.status === 401 ||
          upstream.status === 403) {
        return NextResponse.json({
          message: 'Invalid credentials'
        }, { status: 401, headers });
      }

      if (upstream.status === 429) {
        const retryAfter =
          upstream.headers.get('retry-after');

        return NextResponse.json({
          message: 'Too many login attempts. Try again later.'
        }, {
          status: 429,
          headers: {
            ...headers,
            ...(retryAfter ? {
              'Retry-After': retryAfter
            } : {})
          }
        });
      }

      if (upstream.status === 400) {
        return NextResponse.json({
          message: 'Invalid login request'
        }, { status: 400, headers });
      }

      return NextResponse.json({
        message: 'Authentication service unavailable'
      }, { status: 503, headers });
    }
    // Successful login response already read above.
    if (typeof data.accessToken !== 'string' || !data.accessToken) return NextResponse.json({ message: 'Invalid login response' }, { status: 502 });
    const profile=await fetch(
      apiBase()+'/api/v1/hr/self-service/dashboard',{
       headers:{Authorization:'Bearer '+data.accessToken},
       cache:'no-store',
       redirect:'manual',
       signal:AbortSignal.timeout(60000)
      }
    );

    if(!profile.ok){
     return NextResponse.json({
      message:profile.status>=500
       ?'Employee service unavailable'
       :'Employee profile access required'
     },{
      status:profile.status>=500?503:403,
      headers:{'Cache-Control':'no-store'}
     });
    }

    const dashboard=await profile.json();

    if(!dashboard?.employee?.id){
     return NextResponse.json({
      message:'Employee profile unavailable'
     },{status:403});
    }

    const response=NextResponse.json({
     authenticated:true,
     dashboard
    });

    response.cookies.set('rs_employee_session', data.accessToken, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: 3300 });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch { return NextResponse.json({ message: 'Authentication service unavailable' }, { status: 502 }); }
}


export async function DELETE(request:NextRequest){

 if(request.headers.get('origin')!==request.nextUrl.origin){
  return NextResponse.json({
   message:'Invalid origin'
  },{status:403});
 }

 const response=NextResponse.json({
  authenticated:false
 },{
  headers:{'Cache-Control':'no-store'}
 });

 response.cookies.set('rs_employee_session','',{
  httpOnly:true,
  secure:process.env.NODE_ENV==='production',
  sameSite:'strict',
  path:'/',
  maxAge:0
 });

 return response;
}
