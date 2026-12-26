// Cache only the public offline notice. No customer, API or OAuth data.
const cacheName = 'tonks-offline-v3';
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(cacheName).then(cache=>cache.add('/offline.html')).then(()=>self.skipWaiting()));
});
self.addEventListener('fetch',event=>{
  const url = new URL(event.request.url);
  if (event.request.mode !== 'navigate' || url.origin !== self.location.origin ||
      !['/','/index.html','/operations.html','/office.html','/profile.html','/statistics.html'].includes(url.pathname)) return;
  event.respondWith(fetch(event.request).catch(()=>caches.match('/offline.html',{cacheName})));
});

self.addEventListener('activate',event=>event.waitUntil(caches.delete('tonks-offline-v2').then(()=>self.clients.claim())));
// Web Push still requires a user-visible notification; when a focused tab
// confirms the in-app sound, use a silent notification instead of a second alert.
function foregroundDispatch(page) {
  if (!page || typeof MessageChannel==='undefined') return Promise.resolve(false);
  return new Promise(resolve=>{
    const channel=new MessageChannel(),deadline=Date.now()+600;
    let done=false;
    const finish=handled=>{if(done)return;done=true;clearTimeout(timer);channel.port1.close();resolve(handled===true);};
    const timer=setTimeout(()=>finish(false),650);
    channel.port1.onmessage=event=>finish(event.data?.handled===true);
    try{page.postMessage({type:'dispatch-foreground-alert',deadline},[channel.port2]);}
    catch{finish(false);}
  });
}
self.addEventListener('push',event=>{
  const data=event.data?.json();
  if (data?.test) {
    event.waitUntil((async()=>{
      await self.registration.showNotification('Tonks Fleet · Test',{
        body:'This device received a server notification.',icon:'/icon-192.png',
        tag:'fleet-test',data:{test:true}
      });
      const pages=await self.clients.matchAll({type:'window',includeUncontrolled:true});
      for (const page of pages) page.postMessage({test:data.test});
    })());
    return;
  }
  const updated=data?.updated===true;
  event.waitUntil((async()=>{
    let pages=[];
    try {pages=await self.clients.matchAll({type:'window',includeUncontrolled:true});} catch {}
    const focused=pages.find(page=>page.visibilityState==='visible' && page.focused===true);
    const inApp=await foregroundDispatch(focused).catch(()=>false);
    let displayed=false;
    try {
      await self.registration.showNotification(data?.changed?'Assignment changed':updated?'Dispatch updated':'New dispatch',{
        body:inApp?'Dispatch alert played in Fleet. Review your calls when safely parked.':'Open Tonks Fleet when safely parked to review your calls.',
        icon:'/icon-192.png',tag:'fleet-dispatch',renotify:!inApp,silent:inApp
      });
      displayed=true;
    } finally {
      for (const page of pages) {
        if (displayed && (!inApp || page!==focused)) page.postMessage({type:'dispatch-system-alert'});
        page.postMessage('refresh-dispatch');
      }
    }
  })());
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    // Focus an existing call screen without disturbing timers or unsaved edits.
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    if (event.notification.data?.test) {
      const home=windows.find(client=>['/','/index.html'].includes(new URL(client.url).pathname));
      return home ? home.focus() : self.clients.openWindow('/index.html');
    }
    const screen=windows.find(client=>new URL(client.url).pathname==='/operations.html');
    if (screen) {
      await screen.focus();
      screen.postMessage('refresh-dispatch');
    } else await self.clients.openWindow('/operations.html');
  })());
});
