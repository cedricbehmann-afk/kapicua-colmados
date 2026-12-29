const C='kolmado-v20',SHELL=['/','/colmado/','/delivery/','/colmados.json','/manifest.webmanifest','/icon-192.png','/icon-512.png','/js/qrcode.js','/fonts/f.css','/fonts/lilita.woff2','/fonts/nunito.woff2'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin)return;
  // Los pedidos nunca salen del caché: el estado tiene que ser el de ahora.
  if(u.pathname.startsWith('/api/')&&u.pathname!=='/api/tienda'&&u.pathname!=='/api/foto')return;
  // Fotos y letras no cambian nunca: del caché primero.
  if(u.pathname==='/api/foto'||u.pathname.startsWith('/fonts/')){e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request).then(r=>{if(r.ok){const k=r.clone();caches.open(C).then(c=>c.put(e.request,k))}return r})));return}
  e.respondWith(fetch(e.request).then(r=>{if(r.ok&&!r.redirected){const k=r.clone();caches.open(C).then(c=>c.put(e.request,k))}return r})
    .catch(async()=>{const r=await caches.match(e.request)||await caches.match(u.pathname);if(r)return r;return e.request.mode==='navigate'?caches.match('/'):Response.error()}));
});
