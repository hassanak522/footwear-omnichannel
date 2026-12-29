'use client';
import {useEffect,useState,type FormEvent} from 'react';
import ui from './access.module.css';

const owner='admin@walkify.pk';
const choices={change:'Change password',recover:'Forgot password?',code:'Owner backup code'};
type Mode=keyof typeof choices;

export default function PasswordPage(){
 const [mode,setMode]=useState<Mode>('change');
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [code,setCode]=useState('');
 const [done,setDone]=useState(false);
 function select(next:Mode){
  setMessage('');setCode('');setDone(false);setMode(next);
 }
 useEffect(()=>{
  if(new URLSearchParams(window.location.search).get('mode')==='recover')select('recover');
  const clear=()=>setCode('');
  window.addEventListener('pagehide',clear);
  return ()=>window.removeEventListener('pagehide',clear);
 },[]);
 useEffect(()=>{
  if(!code)return;
  const timer=setTimeout(()=>setCode(''),60000);
  return ()=>clearTimeout(timer);
 },[code]);
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(busy)return;
  const form=event.currentTarget;
  const fields=new FormData(form);
  const replacement=mode==='code'?undefined:String(fields.get('password')||'');
  if(replacement!==undefined){
   if(replacement!==fields.get('confirm'))return setMessage('Passwords do not match.');
   if(replacement.trim().length<12||new TextEncoder().encode(replacement).length>72)
    return setMessage('Use at least 12 characters and at most 72 UTF-8 bytes.');
  }
  setBusy(true);setMessage('');setCode('');
  try{
   const response=await fetch('/api/password',{method:'POST',cache:'no-store',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:mode,email:mode==='change'?String(fields.get('email')).trim():owner,
     proof:fields.get('proof'),replacement})});
   if(!response.ok){
    setMessage(response.status===429?'Too many attempts. Wait five minutes.':
     response.status===401?'Check your email and current password or recovery code.':
     response.status===400?'Check your details and choose a different new password.':
     'Could not confirm the result. Try signing in before retrying.');
    return;
   }
   const result=await response.json();
   form.reset();
   if(mode==='code'&&result.code)setCode(result.code);
   else if(result.changed)setDone(true);
   else setMessage('Unable to confirm the result.');
  }catch{setMessage('Connection interrupted. Check your sign-in before retrying.');}
  finally{setBusy(false);}
 }
 return <main className={ui.screen}><section className={ui.card}>
  <strong>Walkify · ERP</strong><h1>Account security</h1>
  <div className={ui.tabs}>{(Object.keys(choices) as Mode[]).map(key=>
   <button type="button" key={key} disabled={busy} aria-pressed={key===mode}
    onClick={()=>select(key)}>{choices[key]}</button>)}</div>
  {done?<div role="status"><h2>Password updated</h2>
   <p>Sign in again on your devices. Owners should save a new backup code now.</p></div>:
   code?<div><h2>Save this code privately</h2><p>Store it in a password manager. This view closes in one minute. Changing your password invalidates the code.</p>
    <code>{code}</code><button type="button" onClick={()=>setCode('')}>Hide code</button></div>:
   <form key={mode} onSubmit={submit} method="post" action="/api/password">
    {mode==='recover'&&<><h2>Staff accounts</h2>
     <p>Contact the owner to verify your identity and request a temporary password. Use Change password to replace it immediately.</p>
     <h2>Owner recovery</h2><p>Use the private code saved before you lost access.</p></>}
    {mode==='code'&&<p>Only the ERP owner can view this code. Save it before you need it. It stays the same until your password changes.</p>}
    {mode==='change'?<label>Email<input type="email" autoComplete="username" name="email" required/></label>:<strong>ERP owner only</strong>}
    <label>{mode==='recover'?'Private owner code':'Current password'}
     <input type="password" name="proof" required autoComplete={mode==='recover'?'off':'current-password'}/></label>
    {mode!=='code'&&<>
     <label>New password<input type="password" name="password" autoComplete="new-password" minLength={12} required/></label>
     <small>Use at least 12 characters. Maximum 72 UTF-8 bytes.</small>
     <label>Confirm new password<input type="password" name="confirm" autoComplete="new-password" required/></label>
    </>}
    {message&&<p role="alert">{message}</p>}
    <button type="submit" disabled={busy}>{busy?'Please wait…':mode==='code'?'Show private code':mode==='recover'?'Reset owner password':'Update password'}</button>
   </form>}
  <a href="/admin">ERP sign-in</a> · <a href="/employee">Employee sign-in</a>
 </section></main>;
}
