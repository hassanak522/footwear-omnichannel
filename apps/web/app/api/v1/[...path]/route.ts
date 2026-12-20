export const maxDuration = 180;
import { NextRequest, NextResponse } from 'next/server';
import {restoredAccess} from './restored-access';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const allowed = new Set(['hr',
  'business-intelligence',
  'catalog',
  'drawer-movements',
  'enterprise-configuration',
  'expenses',
  'finance-casework',
  'finance-command-center',
  'finance-management',
  'finance-operations',
  'finance-reconciliation',
  'finance-verification',
  'governance',
  'hq',
  'inventory',
  'inventory-costing',
  'orders',
  'operational-supplies',
  'payment-exceptions',
  'payment-reports',
  'pos',
  'pos-financial-corrections',
  'procurement',
  'purchasing',
  'replenishment',
  'retail',
  'retail-ops',
  'settlements',
  'staff',
  'staff-management',
  'stock-counts',
  'transfers',
  'wholesale',
]);
const methods = ['GET','POST','PATCH'];
function upstreamOrigin() {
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
async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const segments = (await context.params).path;
  if (!segments?.length || (!allowed.has(segments[0]) && !restoredAccess(request.method,segments)) || segments.some(s => !/^[a-zA-Z0-9_-]{1,120}$/.test(s))) return NextResponse.json({ message: 'Not found' }, { status: 404 });
  const employee=request.headers.get('x-walkify-employee')==='1';

  if(employee&&!(segments[0]==='hr'&&(
   segments[1]==='self-service'||
   (
    segments[1]==='performance'&&segments.length===3&&(
     request.method==='GET'&&segments[2]==='workspace'||
     request.method==='POST'&&[
      'acknowledgements',
      'correction-requests',
      'correction-acknowledgements'
     ].includes(segments[2])
    )
   )
  ))){
   return NextResponse.json({
    message:'Employee route unavailable'
   },{status:403});
  }

  const cookie=employee
   ?'rs_employee_session'
   :'rs_admin_session';

  const token=request.cookies.get(cookie)?.value;
  if (!token) return NextResponse.json({ message: 'Sign in to Walkify' }, { status: 401 });
  if (!methods.includes(request.method)) return NextResponse.json({ message: 'Method not allowed' }, { status: 405 });
  if (request.method !== 'GET') {
    if (request.headers.get('origin') !== request.nextUrl.origin) return NextResponse.json({ message: 'Invalid origin' }, { status: 403 });
    if (!request.headers.get('content-type')?.startsWith('application/json')) return NextResponse.json({ message: 'JSON required' }, { status: 415 });
  }
  try {
    const url = `${upstreamOrigin()}/api/v1/${segments.map(encodeURIComponent).join('/')}${request.nextUrl.search}`;
    const body = request.method === 'GET' ? undefined : await request.text();
    if (body && body.length > 65536) return NextResponse.json({ message: 'Payload too large' }, { status: 413 });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    let upstream: Response;
    let text: string;

    try {
      upstream = await fetch(url, {
        method: request.method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? {
            'Content-Type': 'application/json'
          } : {})
        },
        body,
        cache: 'no-store',
        signal: controller.signal,
        redirect: 'manual'
      });

      text = await upstream.text();
    } finally {
      clearTimeout(timeout);
    }
    const response = new NextResponse(text, { status: upstream.status, headers: { 'Content-Type': upstream.headers.get('content-type')?.startsWith('application/json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    if (upstream.status === 401) response.cookies.set(cookie, '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: 0 });
    return response;
  } catch (error) {
    const timedOut =
      error instanceof Error &&
      error.name === 'AbortError';

    return NextResponse.json({
      message: timedOut
        ? 'API request timed out. Check the operation status before retrying.'
        : 'Walkify API unavailable'
    }, {
      status: timedOut ? 504 : 502,
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  }
}
export { proxy as GET, proxy as POST, proxy as PATCH };
