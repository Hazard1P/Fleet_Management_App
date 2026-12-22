// Cache only the public offline notice. No customer, API or OAuth data.
const cacheName = 'tonks-offline-v2';
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(cacheName).then(cache=>cache.add('/offline.html')));
});
self.addEventListener('fetch',event=>{
  const url = new URL(event.request.url);
  if (event.request.mode !== 'navigate' || url.origin !== self.location.origin ||
      !['/','/index.html','/operations.html','/office.html'].includes(url.pathname)) return;
  event.respondWith(fetch(event.request).catch(()=>caches.match('/offline.html',{cacheName})));
});
