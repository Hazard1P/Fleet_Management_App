const test=require('node:test');
const assert=require('node:assert/strict');
const {sqliteStore}=require('./server');
const {notifications}=require('./notifications');
const webpush=require('web-push');
const {randomBytes}=require('node:crypto');

function fixture(t,send) {
  const store=sqliteStore(':memory:');
  t.after(()=>store.close());
  store.login('','token',{sub:'op',email:'test@example.org'},Date.now()+60000);
  const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/fake:phone',
    keys:{auth:randomBytes(16).toString('base64url'),p256dh:webpush.generateVAPIDKeys().publicKey}};
  const push=notifications(store,'https://example.org',send);
  const request=(action,sub=subscription)=>push.request('op','token',{action,subscription:sub,endpoint:sub.endpoint},
    (status,data)=>({status,data}));
  return {store,request,subscription,notify:push.notify};
}

test('one private alert per new or revised dispatch across concurrent imports',async t=>{
  const sent=[];
  const {notify,request,store}=fixture(t,async(sub,text,opts)=>{
    const details=webpush.generateRequestDetails(sub,text,opts);
    sent.push({text,details});
  });
  const key=await request('key');
  assert.deepEqual(Object.keys(key.data),['publicKey']);
  assert.deepEqual(await request('key'),key);
  await request('on');
  assert.equal((await request('status')).data.enabled,true);
  const now=Date.now();
  const job={id:'123',customer:'Private',status:'Received',mailAt:now,received:now,messageId:'one'};
  await notify('different',[job]);
  await notify('op',[{...job,status:'Historical'},{...job,status:'Delivered'},{...job,mailAt:now-10000}]);
  assert.equal(sent.length,0);
  await Promise.all([notify('op',[job]),notify('op',[job])]);
  await notify('op',[{...job,status:'En route'}]);
  await notify('op',[{...job,mailAt:now+1,messageId:'two'}]);
  assert.deepEqual(sent.map(s=>JSON.parse(s.text)),[{updated:false},{updated:true}]);
  assert.ok(sent[0].details.headers.Authorization);
  assert.equal(store.sync('op',0,[]).changes.length,0);
  store.logout('token');
  await notify('op',[{...job,messageId:'third'}]);
  assert.equal(sent.length,2);
});

test('rejects arbitrary targets, honors opt out and removes expired devices',async t=>{
  let count=0;
  const {notify,request,subscription}=fixture(t,async()=>{count++;throw Object.assign(Error(),{statusCode:410});});
  assert.equal((await request('on',{...subscription,endpoint:'https://example.org/send'})).status,400);
  await request('on');
  await request('off');
  const job={status:'Received',messageId:'mail',mailAt:Date.now()};
  await notify('op',[job]);
  assert.equal(count,0);
  await request('on');
  await notify('op',[{...job,mailAt:Date.now()}]);
  assert.equal(count,1);
  assert.equal((await request('status')).data.enabled,false);
});

test('service worker displays generic updates and reuses the current job screen',async()=>{
  const handlers={},shown=[],opened=[],messages=[];
  const windows=[];
  const self={
    addEventListener:(type,fn)=>{handlers[type]=fn},
    registration:{showNotification:(...args)=>shown.push(args)},
    clients:{matchAll:async()=>windows,openWindow:path=>opened.push(path)}
  };
  require('node:vm').runInNewContext(require('node:fs').readFileSync('sw.js','utf8'),{self,URL});
  const event={waitUntil:p=>{event.done=p},notification:{close(){}},data:{json:()=>({updated:true})}};
  handlers.push(event);
  await event.done;
  assert.equal(shown[0][0],'Dispatch updated');
  assert.equal(shown[0][1].silent,false);
  handlers.notificationclick(event);
  await event.done;
  assert.deepEqual(opened,['/operations.html']);
  windows.push({url:'https://example.org/operations.html?call=12#photos',focus:async()=>{},postMessage:m=>messages.push(m)});
  handlers.notificationclick(event);
  await event.done;
  assert.deepEqual(messages,['refresh-dispatch']);
  event.data={json:()=>({changed:true})};
  handlers.push(event);
  await event.done;
  assert.equal(shown.at(-1)[0],'Assignment changed');
  assert.equal(messages.length,3);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.slice(1))),[{type:'dispatch-system-alert'},'refresh-dispatch']);
  assert.equal(shown.at(-1)[1].silent,false);
  assert.equal(opened.length,1);
});

test('server test uses the registered device only and throttles concurrent requests',async t=>{
  const sent=[];
  const {request,subscription,store}=fixture(t,async(sub,payload)=>sent.push([sub.endpoint,JSON.parse(payload)]));
  const id=require('node:crypto').randomUUID();
  const testPush=(endpoint=subscription.endpoint)=>notifications(store,'https://example.org',
    async(sub,payload)=>sent.push([sub.endpoint,JSON.parse(payload)])).request('op','token',
    {action:'test',id,endpoint},code=>code);
  assert.equal(await testPush(),409);
  await request('on');
  assert.equal(await testPush(subscription.endpoint+'other'),409);
  assert.deepEqual((await Promise.all([testPush(),testPush()])).sort(),[200,429]);
  assert.deepEqual(sent,[[subscription.endpoint,{test:id}]]);
});

test('test push confirms receipt only after display and leaves dispatch tag untouched',async()=>{
  const handlers={},events=[];
  const self={
    addEventListener:(type,fn)=>{handlers[type]=fn},
    registration:{showNotification:async(title,opts)=>events.push(opts.tag)},
    clients:{matchAll:async()=>[{postMessage:m=>events.push(m.test)}]}
  };
  require('node:vm').runInNewContext(require('node:fs').readFileSync('sw.js','utf8'),{self,URL});
  const event={waitUntil:p=>{event.done=p},data:{json:()=>({test:'sample'})}};
  handlers.push(event);
  await event.done;
  assert.deepEqual(events,['fleet-test','sample']);
});

test('focused and armed Fleet receives foreground sound; hidden or declined pages receive standard Android notification',async()=>{
  const {MessageChannel}=require('node:worker_threads');
  const handlers={},shown=[],messages=[];let handled=true;
  const visible={visibilityState:'visible',focused:true,postMessage(message,ports){messages.push(message);if(message.type==='dispatch-foreground-alert')ports[0].postMessage({handled});}};
  const hidden={visibilityState:'hidden',focused:false,postMessage(m){messages.push(m);}};
  let windows=[visible,hidden];
  const self={addEventListener:(type,fn)=>{handlers[type]=fn},registration:{showNotification:async(...args)=>shown.push(args)},clients:{matchAll:async()=>windows}};
  require('node:vm').runInNewContext(require('node:fs').readFileSync('sw.js','utf8'),{self,URL,MessageChannel,setTimeout,clearTimeout});
  const event={data:{json:()=>({updated:false})},waitUntil:p=>{event.done=p;}};
  handlers.push(event);await event.done;
  assert.equal(shown[0][1].silent,true);assert.equal(shown[0][1].renotify,false);
  assert.equal(messages.filter(m=>m.type==='dispatch-foreground-alert').length,1);
  assert.equal(messages.filter(m=>m.type==='dispatch-system-alert').length,1); // only the other tab
  assert.equal(messages.filter(m=>m==='refresh-dispatch').length,2);
  handled=false;messages.length=0;handlers.push(event);await event.done;
  assert.equal(shown.at(-1)[1].silent,false);assert.equal(shown.at(-1)[1].renotify,true);
  assert.equal(messages.filter(m=>m.type==='dispatch-system-alert').length,2);
  windows=[hidden];messages.length=0;handlers.push(event);await event.done;
  assert.equal(shown.at(-1)[1].silent,false);assert.equal(messages.some(m=>m.type==='dispatch-foreground-alert'),false);
});

test('foreground acknowledgement timeout falls back to audible Android notification',async()=>{
  const {MessageChannel}=require('node:worker_threads');const handlers={},shown=[];
  const page={visibilityState:'visible',focused:true,postMessage(message,ports){if(ports)ports[0].close();}};
  const self={addEventListener:(type,fn)=>{handlers[type]=fn},registration:{showNotification:async(...args)=>shown.push(args)},clients:{matchAll:async()=>[page]}};
  require('node:vm').runInNewContext(require('node:fs').readFileSync('sw.js','utf8'),{self,URL,MessageChannel,setTimeout,clearTimeout});
  const event={data:{json:()=>({changed:true})},waitUntil:p=>{event.done=p;}};
  handlers.push(event);await event.done;assert.equal(shown[0][0],'Assignment changed');assert.equal(shown[0][1].silent,false);
});

test('a reused Android push endpoint belongs only to its latest signed-in account',async t=>{
  const sent=[];
  const {store,request,subscription,notify}=fixture(t,async(sub,payload)=>sent.push([sub.endpoint,JSON.parse(payload)]));
  const secondToken='other-session';
  store.login('',secondToken,{sub:'second',email:'second@example.org'},Date.now()+60000);
  const service=notifications(store,'https://example.org',async(sub,payload)=>sent.push([sub.endpoint,JSON.parse(payload)]));
  const second=(action,body={})=>service.request('second',secondToken,{action,subscription,endpoint:subscription.endpoint,...body},(status,data)=>({status,data}));
  await request('on');
  assert.equal((await request('status')).data.enabled,true);
  assert.equal((await second('on')).status,200);
  assert.equal((await request('status')).data.enabled,false);
  assert.equal((await second('status')).data.enabled,true);
  // An older valid session (such as a different tab) must not send to the
  // endpoint now registered by a different Google account.
  const staleTest=await service.request('op','token',{action:'test',id:require('node:crypto').randomUUID(),endpoint:subscription.endpoint},status=>status);
  assert.equal(staleTest,409);
  await notify('op',[{status:'Received',messageId:'old-account',mailAt:Date.now()}]);
  assert.equal(sent.length,0);
  await service.notify('second',[{status:'Received',messageId:'new-account',mailAt:Date.now()}]);
  assert.equal(sent.length,1);
  await request('off');
  assert.equal((await second('status')).data.enabled,true);
});

test('legacy unbound endpoints are inactive until the current account explicitly enables them',async t=>{
  const sent=[];
  const {store,request,subscription,notify}=fixture(t,async(sub,payload)=>sent.push([sub.endpoint,JSON.parse(payload)]));
  store.sync('push:op',0,[{version:0,call:{id:'push',value:[{token:'token',subscription,since:Date.now()-1000,seen:[]}]}}]);
  assert.equal((await request('status')).data.enabled,false);
  await notify('op',[{status:'Received',messageId:'legacy',mailAt:Date.now()}]);
  assert.equal(sent.length,0);
  await request('on');
  assert.equal((await request('status')).data.enabled,true);
  await notify('op',[{status:'Received',messageId:'new',mailAt:Date.now()}]);
  assert.equal(sent.length,1);
});
