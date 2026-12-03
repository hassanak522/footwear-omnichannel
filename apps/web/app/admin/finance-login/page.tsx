'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
export default function FinanceLogin() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  function returnDestination() {
    const requested = new URLSearchParams(window.location.search).get('next') || '';
    return /^\/admin\/(finance-reconciliation|finance-operations|finance-casework|finance-command-center|retail|payment-reconciliation|finance-controls)(?:\/|\?|$)/.test(requested) && !requested.includes('\\') && !requested.includes('//') ? requested : '/admin/finance-command-center';
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const r = await fetch('/api/admin-session/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ email, password }) });
      if (!r.ok) throw new Error(r.status === 401 ? 'Invalid credentials' : 'Unable to sign in');
      setPassword('');

      const sessionResponse=await fetch(
       '/api/admin-session/status',
       {
        credentials:'same-origin',
        cache:'no-store'
       }
      );

      const session=await sessionResponse.json()
       .catch(()=>null);

      const allowedRoles=[
       'SUPER_ADMIN',
       'BRANCH_MANAGER',
       'FINANCE_OFFICER',
       'FINANCE_MANAGER'
      ];

      if(
       !sessionResponse.ok||
       !Array.isArray(session?.roles)||
       !session.roles.some(
        (role:string)=>allowedRoles.includes(role)
       )
      ){

       await fetch('/api/admin-session/logout',{
        method:'POST',
        credentials:'same-origin'
       });

       throw new Error(
        'This account is not authorized for the finance portal.'
       );
      }

      const workspaceSessionResponse=await fetch(
 '/api/admin-session/status',
 {cache:'no-store',credentials:'same-origin'}
);

if(!workspaceSessionResponse.ok){
 throw new Error('Unable to verify finance workspace access');
}

const workspaceSession=await workspaceSessionResponse.json();

if(
 !workspaceSession.sessionPresent||
 !Array.isArray(workspaceSession.roles)
){
 throw new Error('Invalid authenticated session');
}

const dedicatedFinance=
 workspaceSession.roles.includes('FINANCE_OFFICER')||
 workspaceSession.roles.includes('FINANCE_MANAGER');

router.replace(
 dedicatedFinance
  ?'/admin/finance-workspace'
  :returnDestination()
);
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to sign in'); }
    finally { setBusy(false); }
  }
  return <main style={{ maxWidth: 430, margin: '70px auto', padding: 24, fontFamily: 'system-ui' }}>
    <h1>Walkify Finance Sign In</h1>
    <p>
     Sign in with an authorized Finance Officer,
     Finance Manager, HQ or branch manager account.
    </p>
    <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
      <label>Email<input required type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} style={{ display: 'block', width: '100%', padding: 9 }} /></label>
      <label>Password<input required type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} style={{ display: 'block', width: '100%', padding: 9 }} /></label>
      <button disabled={busy}>{busy ? 'Signing in...' : 'Sign in'}</button>
    </form>
    {error && <p role="alert" style={{ color: 'crimson' }}>{error}</p>}
  </main>;
}
