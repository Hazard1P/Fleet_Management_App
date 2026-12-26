const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');

function fixture(grant='granted') {
  const persisted=new Map(),dialogs=[],requests=[],apiCalls=[],elements=[];
  let permission='default',subscription=null;
  function element(tag='div') {
    const queried=new Map(),listeners={};
    return {tag,children:[],open:false,textContent:'',hidden:false,disabled:false,
      append(...children){this.children.push(...children);},after(child){elements.push(child);},setAttribute(){},
      querySelector(selector){if(!queried.has(selector))queried.set(selector,element());return queried.get(selector);},
      querySelectorAll(selector){if(selector==='button')return [this.querySelector('button-1'),this.querySelector('button-2')];return[];},
      addEventListener(type,fn){listeners[type]=fn;},showModal(){this.open=true;},close(){this.open=false;listeners.close?.();}};
  }
  const store={getItem:key=>persisted.get(key)||null,setItem:(key,value)=>persisted.set(key,value)};
  const Notification={get permission(){return permission;},requestPermission:async()=>{requests.push('native');return permission=grant;}};
  const registration={pushManager:{getSubscription:async()=>subscription,subscribe:async options=>subscription={endpoint:'https://example.org/push',options,toJSON:()=>({endpoint:'https://example.org/push'}),unsubscribe:async()=>{subscription=null;}}}};
  const ctx=vm.createContext({window:{isSecureContext:true,PushManager:function(){},Notification},Notification,
    navigator:{serviceWorker:{ready:Promise.resolve(registration),addEventListener(){}}},
    document:{addEventListener(){},querySelector:()=>null,body:{append:d=>dialogs.push(d)},createElement:tag=>element(tag)},
    localStorage:store,sessionStorage:store,atob,Uint8Array,Promise,setTimeout,clearTimeout,console,
    createElement:(tag,options)=>Object.assign(element(tag),options),mockApi:async(path,body)=>{apiCalls.push(body.action);return body.action==='key'?{publicKey:'AQID'}:{enabled:true};},
    anchor:element(),soundCalls:[],elements});
  vm.runInContext(fs.readFileSync('account.js','utf8'),ctx);
  const run=code=>vm.runInContext(code,ctx);
  run("account.user={owner:'operator'};api=mockApi;const notifications=wireNotifications(anchor); const sound={status:()=>({supported:true,enabled:false,ready:false}),enable:async()=>{soundCalls.push('enabled');return true;}};");
  return {run,requests,apiCalls,dialogs,persisted,elements};
}

test('first permission popup is app-only, dismissal persists, and reopening does not request a native permission',()=>{
  const {run,requests,apiCalls,dialogs,persisted}=fixture();
  run('wireDispatchPermissions(anchor,notifications,sound)');
  assert.equal(dialogs[0].open,true);assert.equal(requests.length,0);assert.equal(apiCalls.length,0);
  dialogs[0].querySelector('.permission-close').onclick();assert.equal(dialogs[0].open,false);
  assert.equal(persisted.get('fleet.operator.dispatchPermissionsV1'),'seen');
  run('wireDispatchPermissions(anchor,notifications,sound)');assert.equal(dialogs[1].open,false);assert.equal(requests.length,0);
  assert.equal(run('soundCalls.length'),0);
});

test('explicit Enable notifications triggers native consent and registration; no audio is armed automatically',async()=>{
  const {run,requests,apiCalls,dialogs}=fixture();
  run('wireDispatchPermissions(anchor,notifications,sound)');
  await dialogs[0].querySelector('.allow-notify').onclick();
  assert.deepEqual(requests,['native']);assert.deepEqual(apiCalls,['key','on']);assert.equal(run('notifications.status().enabled'),true);
  assert.equal(run('soundCalls.length'),0);
  await dialogs[0].querySelector('.allow-sound').onclick();assert.equal(run('soundCalls.length'),1);assert.equal(requests.length,1);
});

test('denied native permissions cannot cause another request or a push subscription',async()=>{
  const {run,requests,apiCalls,dialogs}=fixture('denied');
  run('wireDispatchPermissions(anchor,notifications,sound)');
  await dialogs[0].querySelector('.allow-notify').onclick();
  assert.equal(run('notifications.status().enabled'),false);assert.match(dialogs[0].querySelector('.notify-state').textContent,/Chrome site settings/);
  await dialogs[0].querySelector('.allow-notify').onclick();assert.equal(requests.length,1);assert.deepEqual(apiCalls,[]);
});
