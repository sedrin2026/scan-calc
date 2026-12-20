const CACHE='scan-calc-v17-shell',FILES=['./','./index.html','./style.css?v=17','./calc.js?v=17','./app.js?v=17','./digit-model.js?v=17','./digit-read.js?v=17','./hand-model.js?v=17','./hand-read.js?v=17','./number-view.js?v=17','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('scan-calc-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 const r=e.request,u=new URL(r.url);if(r.method!=='GET')return;
 if(u.origin===location.origin&&u.pathname.startsWith(new URL(self.registration.scope).pathname)){
    if(r.mode==='navigate')e.respondWith(fetch(r).catch(()=>caches.match('./index.html')));
    else e.respondWith(caches.match(r).then(c=>c||fetch(r)));return;
 }
 // Cache only OCR static downloads, never camera data. Browser/worker cache support varies.
 if((u.hostname==='cdn.jsdelivr.net'&&(u.pathname.startsWith('/npm/tesseract.js')||u.pathname.startsWith('/npm/@tesseract.js-data/')))||(u.hostname==='tessdata.projectnaptha.com'&&u.pathname.startsWith('/4.0.0_fast/'))){
    e.respondWith(caches.open(CACHE).then(async c=>{const hit=await c.match(r);if(hit)return hit;const resp=await fetch(r);if(resp.ok||resp.type==='opaque')await c.put(r,resp.clone()).catch(()=>{});return resp;}));
 }
});
