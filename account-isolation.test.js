const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {sqliteStore,createApp}=require('./server');
const {recordProtection}=require('./protection');

for(const backend of ['SQLite',...(process.env.TEST_POSTGRES_SOCKET?['PostgreSQL']:[])]) test(backend+' two Google subjects retain independent identical call IDs, billing, photos, schedules and feedback after restart', async t=>{
  const root=mkdtempSync(join(tmpdir(),'fleet-isolation-'));
  const path=join(root,'synthetic.sqlite'), key=recordProtection(randomBytes(32).toString('hex'));
  const open=()=>backend==='SQLite'?sqliteStore(path,key):require('./postgres').postgresStore({
    host:process.env.TEST_POSTGRES_SOCKET,user:'fleet_app',database:'postgres'
  },key);
  let store=open();
  t.after(async()=>{await store.close();rmSync(root,{recursive:true,force:true});});
  const origin='https://fleet.example.test';
  const subject=()=>String(BigInt('0x'+randomBytes(9).toString('hex')));
  const identities={alice:{sub:subject(),email:'alice@example.invalid',email_verified:true},
    bob:{sub:subject(),email:'bob@example.invalid',email_verified:true}};
  identities.renamed={...identities.alice,email:'renamed@example.invalid'};
  const makeHandler=()=>createApp({handlerOnly:true,origin,store,clientId:'synthetic',
    verify:async credential=>identities[credential]});
  let handler=makeHandler();
  const request=async(path,cookie,owner,body)=>{
    const res={headers:{},setHeader(k,v){this.headers[k]=v;},writeHead(status){this.status=status;},
      end(text){this.data=text?JSON.parse(text):undefined;}};
    const headers={origin,'content-type':'application/json',cookie:cookie || ''};
    if(owner!==undefined)headers['x-fleet-account']=owner;
    await handler({method:body===undefined?'GET':'POST',url:'/api/'+path,headers,body},res);
    return res;
  };
  const login=async(credential,cookie='')=>{
    const response=await request('login',cookie,undefined,{credential});
    assert.equal(response.status,200);return response.headers['Set-Cookie'].split(';')[0];
  };
  const alice=identities.alice.sub,bob=identities.bob.sub;
  let a=await login('alice'),b=await login('bob');
  const id='0042';
  const fixture=(label,total)=>({id,provider:'BCAA',customer:label,jobNumber:label+'-JOB',revenue:{total},
    invoiceStatus:'Invoiced',invoiceSent:true,invoiceEvidence:{number:label+'-42'},draft:{amount:total}});
  const callA=fixture('ALPHA-SYNTHETIC',100),callB=fixture('BETA-SYNTHETIC',200);
  const photo=(fill)=>Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(80,fill),Buffer.from([255,217])]).toString('base64');
  const imageA=photo(10),imageB=photo(20);
  const add=async(cookie,owner,call,image,theme,truck,day)=>{
    assert.equal((await request('calls',cookie,owner,{changes:[{version:0,call}]})).status,200);
    const saved=await request('photos',cookie,owner,{id,slot:'vin',action:'save',version:'',image,thumb:image});
    assert.equal(saved.status,200);
    assert.equal((await request('schedule',cookie,owner,{date:day,start:'09:00',end:'17:00',version:0})).status,200);
    assert.equal((await request('timeclock',cookie,owner,{action:'start',version:0,truck,reading:100})).status,200);
    assert.equal((await request('improvements',cookie,owner,{action:'add',id:randomUUID(),theme,screen:'home',outcome:'blocker',consent:true})).status,200);
    return saved.data.version;
  };
  const av=await add(a,alice,callA,imageA,'billing','A-1','2026-12-26');
  const bv=await add(b,bob,callB,imageB,'dispatch','B-2','2026-12-27');
  const before=(await request("timeclock",a,alice)).data;
  const correction={action:"correctStart",version:before.version,localStart:"2025-07-04T22:00",owner:bob};
  assert.equal((await request("timeclock",b,alice,correction)).status,401);
  assert.equal((await request("timeclock",a,alice,correction)).status,200);
  assert.equal((await request("timeclock",a,alice,correction)).status,409);
  assert.equal((await request("timeclock",b,bob)).data.active.corrections,undefined);
  const token=randomBytes(32).toString('hex'),fingerprint=createHash('sha256').update(token).digest('hex');
  const report=await request('improvements',a,alice);
  assert.equal((await request('improvements',a,alice,{action:'connect',version:report.data.version,code:'FLEET-'+fingerprint,consent:true})).status,200);

  // Simulate a real process restart with the same file and key; no live data.
  if(store.mailboxes) {
    await store.mailboxes.connect({owner:alice,email:identities.alice.email},'alpha-synthetic-refresh');
    await store.mailboxes.connect({owner:bob,email:identities.bob.email},'beta-synthetic-refresh');
  }
  await store.close();store=open();handler=makeHandler();
  for(const [cookie,owner,other,call,image,version,otherVersion,theme,truck,day] of [
    [a,alice,bob,callA,imageA,av,bv,'billing','A-1','2026-12-26'],
    [b,bob,alice,callB,imageB,bv,av,'dispatch','B-2','2026-12-27']
  ]) {
    assert.deepEqual((await request('calls',cookie,owner)).data,{revision:1,changes:[{version:1,call}]});
    assert.equal((await request('calls',cookie,other)).status,401);
    assert.equal((await request('calls',cookie,other,{changes:[{version:1,call}]})).status,401);
    assert.equal((await request('photos',cookie,other,{id,action:'list'})).status,401);
    const photos=await request('photos',cookie,owner,{id,action:'list'});
    assert.deepEqual(photos.data.photos,[{slot:'vin',thumb:image,version}]);
    assert.equal((await request('photos',cookie,owner,{id,slot:'vin',action:'view',version:otherVersion})).status,409);
    assert.equal((await request('photos',cookie,owner,{id,slot:'vin',action:'remove',version:otherVersion})).status,409);
    assert.deepEqual((await request('schedule',cookie,owner)).data.shifts,[{date:day,start:'09:00',end:'17:00'}]);
    assert.equal((await request('timeclock',cookie,owner)).data.active.truck,truck);
    assert.equal((await request('improvements',cookie,owner)).data.ideas[0].theme,theme);
    for(const endpoint of ['session','schedule','timeclock','improvements','background']) {
      const wrong=await request(endpoint,cookie,other);
      assert.ok(wrong.status===401 || (endpoint==='session' && !wrong.data.user),endpoint+' must reject stale identity');
    }
  }
  if(store.mailboxes) {
    const boxes=store.mailboxes;
    assert.equal((await boxes.forOwner(alice)).refresh,'alpha-synthetic-refresh');
    assert.equal((await boxes.forOwner(bob)).refresh,'beta-synthetic-refresh');
    assert.deepEqual(await boxes.call(alice,id),callA);
    assert.deepEqual(await boxes.call(bob,id),callB);
    await boxes.disconnect(alice);
    assert.equal(await boxes.forOwner(alice),null);
    assert.equal((await boxes.forOwner(bob)).refresh,'beta-synthetic-refresh');
    await boxes.disconnect(bob);
  }
  // A second login in the same browser replaces its previous cookie, never
  // transferring old records. A fresh login with a renamed email keeps the
  // original Google subject's data.
  const old=a;
  a=await login('bob',a);
  assert.equal((await request('calls',old,alice)).status,401);
  assert.equal((await request('calls',a,alice)).status,401);
  assert.deepEqual((await request('calls',a,bob)).data.changes[0].call,callB);
  const again=await login('renamed',a);
  assert.deepEqual((await request('calls',again,alice)).data.changes[0].call,callA);
  assert.deepEqual((await request('calls',b,bob)).data.changes[0].call,callB);
  const feed=await require('./improvements').improvementFeed(store,'Bearer '+token);
  assert.equal(feed.status,200);assert.deepEqual(feed.data.ideas.map(x=>x.theme),['billing']);
  assert.equal((await request('improvements',b,bob,{action:'connect',version:1,code:'FLEET-'+fingerprint,consent:true})).status,409);
  // An explicitly inactive account retains all records, but none of its old
  // sessions, paired readers or background leases can still access them.
  const secondAlice=await login('alice');
  if(store.mailboxes)await store.mailboxes.connect({owner:alice,email:identities.alice.email},'paused-test-grant');
  assert.equal((await request('account',b,alice,{action:'deactivate'})).status,401);
  const deactivated=await request('account',again,alice,{action:'deactivate'});
  assert.equal(deactivated.status,200);assert.equal(deactivated.data.active,false);
  assert.equal(await store.accountActive(alice),false);
  assert.equal(await store.accountActive(bob),true);
  // Inactive status survives a server/database restart, not just memory.
  await store.close();store=open();handler=makeHandler();
  assert.equal(await store.accountActive(alice),false);
  for(const stale of [again,secondAlice]) {
    for(const endpoint of ['calls','schedule','timeclock','improvements','background'])assert.equal((await request(endpoint,stale,alice)).status,401,endpoint);
    assert.equal((await request('photos',stale,alice,{id,action:'list'})).status,401);
    assert.equal((await request('session',stale,alice)).data.user,undefined);
  }
  assert.deepEqual((await request('calls',b,bob)).data.changes[0].call,callB);
  assert.equal((await require('./improvements').improvementFeed(store,'Bearer '+token)).status,401);
  if(store.mailboxes) {
    assert.equal((await store.mailboxes.forOwner(alice)).refresh,'paused-test-grant');
    assert.ok(!(await store.mailboxes.claim()).some(row=>row.owner===alice));
  }
  // Reactivation requires fresh verified Google sign-in with the same subject.
  const restored=await login('renamed');
  assert.equal(await store.accountActive(alice),true);
  assert.equal((await request('calls',again,alice)).status,401);
  assert.equal((await request('calls',secondAlice,alice)).status,401);
  assert.deepEqual((await request('calls',restored,alice)).data.changes[0].call,callA);
  assert.equal((await request('timeclock',restored,alice)).data.active.truck,'A-1');
  assert.equal((await request("timeclock",restored,alice)).data.active.corrections[0].by,alice);
  assert.equal((await request('schedule',restored,alice)).data.shifts[0].date,'2026-12-26');
  assert.deepEqual((await request('photos',restored,alice,{id,action:'list'})).data.photos,[{slot:'vin',thumb:imageA,version:av}]);
  assert.equal((await require('./improvements').improvementFeed(store,'Bearer '+token)).status,200);
  if(store.mailboxes) {
    assert.ok((await store.mailboxes.claim()).some(row=>row.owner===alice));
    await store.mailboxes.disconnect(alice);
  }

});

if(process.env.TEST_POSTGRES_SOCKET) test('PostgreSQL concurrent registrations keep one account per notification endpoint',async t=>{
  const store=require('./postgres').postgresStore({host:process.env.TEST_POSTGRES_SOCKET,user:'fleet_app',database:'postgres'},
    recordProtection(randomBytes(32).toString('hex')));
  t.after(()=>store.close());
  const {notifications}=require('./notifications');
  const {generateVAPIDKeys}=await import('web-push');
  const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/'+randomUUID(),keys:{
    auth:randomBytes(16).toString('base64url'),p256dh:generateVAPIDKeys().publicKey}};
  const a=randomUUID(),b=randomUUID();
  for(const owner of [a,b]) await store.login('',owner,{sub:owner,email:owner+'@example.invalid'},Date.now()+60000);
  // Do not send a test notification; only mock network delivery and check
  // registration ownership across two independent backend transactions.
  const sent=[];
  const push=notifications(store,'https://fleet.example.test',async (...args)=>sent.push(args));
  const req=(owner,action)=>push.request(owner,owner,{action,subscription,endpoint:subscription.endpoint},(status,data)=>({status,data}));
  await Promise.all([req(a,'on'),req(b,'on')]);
  const states=await Promise.all([req(a,'status'),req(b,'status')]);
  assert.equal(states.filter(x=>x.data.enabled).length,1);
  const active=states[0].data.enabled?a:b,stale=active===a?b:a;
  assert.equal((await req(stale,'off')).status,200);
  assert.equal((await req(active,'status')).data.enabled,true);
  assert.equal(sent.length,0);
});

test('partial deactivation cannot restore old sessions on a later verified reactivation',async()=>{
  const store=sqliteStore(':memory:');
  try {
    await store.login('','old-cookie',{sub:'owner',email:'test@example.invalid'},Date.now()+60000);
    await store.login('','other-cookie',{sub:'other',email:'other@example.invalid'},Date.now()+60000);
    const revoke=store.logoutOwner;store.logoutOwner=()=>{throw Error('synthetic revoke failure');};
    await assert.rejects(store.deactivateAccount('owner'),/synthetic revoke failure/);
    assert.equal(await store.accountActive('owner'),false);
    assert.equal(await store.session('old-cookie'),undefined);
    assert.equal((await store.session('other-cookie')).owner,'other');
    store.logoutOwner=revoke;await store.activateAccount('owner');
    assert.equal(await store.accountActive('owner'),true);assert.equal(await store.session('old-cookie'),undefined);
    await store.login('','new-cookie',{sub:'owner',email:'renamed@example.invalid'},Date.now()+60000);
    assert.equal((await store.session('new-cookie')).owner,'owner');
  }finally{store.close();}
});
