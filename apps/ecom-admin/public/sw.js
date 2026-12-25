// Network only. Never retain sessions, HTML or business data in Cache Storage.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
  if(e.request.mode==='navigate')e.respondWith(fetch(e.request).catch(()=>new Response(
    '<title>Walkify</title><h1>Walkify is offline</h1><p>Reconnect and reload to view the store.</p>',
    {headers:{'Content-Type':'text/html','Cache-Control':'no-store'}})));
});
