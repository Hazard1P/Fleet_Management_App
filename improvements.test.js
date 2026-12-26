const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {classifyImprovement,rankImprovements,improvementBrief,improvementRequest}=require('./improvements');
const {sqliteStore,createApp}=require('./server');
const now=Date.UTC(2026,11,26), day=86400000;
const sample=(theme,outcome,screen='call',at=now)=>({id:randomUUID(),theme,outcome,screen,at});

test('free-text feedback maps to a screen, category and impact without retaining original words',()=>{
  const text='It takes too many clicks to review invoice 123456 for Private Customer';
  assert.deepEqual(classifyImprovement(text,'invoice'),{theme:'billing',outcome:'slow',screen:'invoice'});
  assert.deepEqual(classifyImprovement('Gmail syncing is broken','home'),{theme:'sync',outcome:'blocker',screen:'home'});
  assert.deepEqual(classifyImprovement('permissions work well','call'),{theme:'alerts',outcome:'helpful',screen:'call'});
  assert.ok(!JSON.stringify(classifyImprovement(text,'invoice')).includes('Private Customer'));
});

test('recent blockers and repeated friction rank ahead of old or helpful-only responses',()=>{
  const events=[sample('billing','slow','invoice',now-day),sample('billing','confusing','invoice',now-2*day),sample('billing','slow','billing',now-3*day),sample('alerts','blocker','home',now),sample('alerts','helpful','home',now),sample('photos','helpful','photos',now),sample('sync','blocker','home',now-31*day)];
  const ideas=rankImprovements(events,now);
  assert.deepEqual(ideas.map(i=>i.theme),['alerts','billing']);
  assert.equal(ideas[0].priority,'High');assert.equal(ideas[0].helpful,1);assert.equal(ideas[1].days,3);assert.equal(ideas[1].screen,'invoice');
  const brief=improvementBrief(ideas);assert.match(brief,/sw\.js/);assert.match(brief,/Acceptance check/);assert.match(brief,/human|owner authorization/i);assert.doesNotMatch(brief,/Private Customer/);
});

test('authenticated improvement data is isolated, categorical, idempotent and clearable',async t=>{
  const store=sqliteStore(':memory:');t.after(()=>store.close());
  const req=(owner,body,at=now)=>improvementRequest(store,owner,body,(status,data)=>({status,data}),at);
  const body={action:'add',id:randomUUID(),theme:'billing',outcome:'slow',screen:'invoice',consent:true};
  assert.equal((await req('alice',{...body,question:'Private dispatch description'})).status,400);
  assert.equal((await req('alice',{...body,consent:false})).status,400);
  assert.equal((await req('alice',{...body,theme:'arbitrary code'})).status,400);
  let result=await req('alice',body);assert.equal(result.status,200);assert.equal(result.data.stored,1);assert.equal(result.data.ideas[0].reported,1);
  assert.equal((await req('alice',body)).data.stored,1);
  assert.equal((await req('alice',{...body,outcome:'blocker'})).status,409);
  assert.equal((await req('bob',null)).data.stored,0);
  assert.equal((await store.sync('alice',0,[])).changes.length,0);
  const persisted=(await store.sync('ux-improvements:alice',0,[])).changes[0].call.events[0];
  assert.deepEqual(Object.keys(persisted).sort(),['at','id','outcome','screen','theme']);
  const version=result.data.version;
  assert.equal((await req('alice',{...body,id:randomUUID()},now+day)).data.stored,2);
  assert.equal((await req('alice',{action:'clear',consent:true,version},now+day)).status,409);
  result=await req('alice',null,now+day);assert.equal((await req('alice',{action:'clear',consent:true,version:result.data.version},now+day)).data.stored,0);
});

test('server enforces authenticated account and request origin on improvement endpoint',async t=>{
 const origin='https://fleet.example.test',store=sqliteStore(':memory:');t.after(()=>store.close());
 const {createHash}=require('node:crypto');const raw='abcd';const token='sha256:'+createHash('sha256').update(raw).digest('hex');
 store.login('',token,{sub:'operator',email:'op@example.org'},Date.now()+60000);
 const handler=createApp({handlerOnly:true,origin,store,clientId:'test'});
 const headers={origin,'content-type':'application/json',cookie:'fleet='+raw,'x-fleet-account':'operator'};
 const call=async(method,body,h=headers)=>{const res={setHeader(){},writeHead(status){this.status=status},end(text){this.body=JSON.parse(text)}};await handler({method,url:'/api/improvements',headers:h,body},res);return res;};
 const body={action:'add',id:randomUUID(),theme:'help',outcome:'stuck',screen:'home',consent:true};
 assert.equal((await call('GET',undefined,{...headers,cookie:''})).status,401);
 assert.equal((await call('POST',body,{...headers,origin:'https://wrong.example.test'})).status,403);
 assert.equal((await call('POST',body,{...headers,'x-fleet-account':'other'})).status,401);
 assert.equal((await call('POST',body)).status,200);
 assert.equal((await call('GET')).body.stored,1);
});

test('feedback rate limit, 90-day pruning and 30-day ranking are bounded',async t=>{
 const store=sqliteStore(':memory:');t.after(()=>store.close());
 const add=(at)=>improvementRequest(store,'op',{action:'add',id:randomUUID(),theme:'sync',outcome:'slow',screen:'home',consent:true},(status,data)=>({status,data}),at);
 assert.equal((await add(now-91*day)).status,200);
 assert.equal((await add(now-31*day)).status,200);
 for(let i=0;i<30;i++)assert.equal((await add(now)).status,200);
 assert.equal((await add(now)).status,429);
 const result=await improvementRequest(store,'op',null,(status,data)=>({status,data}),now);
 assert.equal(result.data.stored,31);assert.equal(result.data.recent,30);assert.equal(result.data.ideas[0].reported,30);
});

test('public pairing fingerprint grants only a scoped aggregate feed, with ETag, expiry and revocation',async t=>{
 const store=sqliteStore(':memory:');t.after(()=>store.close());
 const {randomBytes,createHash}=require('node:crypto');const {improvementFeed}=require('./improvements');
 const token=randomBytes(32).toString('hex'),digest=createHash('sha256').update(token).digest('hex');
 const req=(owner,body,at=now)=>improvementRequest(store,owner,body,(status,data)=>({status,data}),at);
 assert.equal((await improvementFeed(store,'Bearer '+token,undefined,now)).status,401);
 const alice=await req('alice',{action:'add',id:randomUUID(),screen:'home',theme:'sync',outcome:'blocker',consent:true});
 await req('bob',{action:'add',id:randomUUID(),screen:'invoice',theme:'billing',outcome:'slow',consent:true});
 assert.equal((await req('alice',{action:'connect',version:alice.data.version,code:'FLEET-'+digest,consent:false})).status,400);
 const connected=await req('alice',{action:'connect',version:alice.data.version,code:'FLEET-'+digest,consent:true});
 assert.equal(connected.data.connection.connected,true);assert.doesNotMatch(JSON.stringify(connected.data),new RegExp(digest));
 const bob=await req('bob',null);assert.equal((await req('bob',{action:'connect',version:bob.data.version,code:'FLEET-'+digest,consent:true})).status,409);
 assert.equal((await improvementFeed(store,'Bearer '+digest,undefined,now)).status,401); // fingerprint is not a credential
 const report=await improvementFeed(store,'Bearer '+token,undefined,now);
 assert.equal(report.status,200);assert.deepEqual(report.data.ideas.map(i=>i.theme),['sync']);
 assert.doesNotMatch(JSON.stringify(report.data),/alice|bob|customer|readerHash/);assert.equal(report.data.connection,undefined);
 assert.equal((await improvementFeed(store,'Bearer '+token,report.etag,now)).status,304);
 const changed=await req('alice',{action:'add',id:randomUUID(),screen:'home',theme:'sync',outcome:'slow',consent:true});
 assert.equal(changed.data.connection.connected,true);
 const next=await improvementFeed(store,'Bearer '+token,report.etag,now);assert.equal(next.status,200);assert.equal(next.data.ideas[0].reported,2);
 assert.equal((await improvementFeed(store,'Bearer '+token,next.etag,now+91*day)).status,401);
 const disconnected=await req('alice',{action:'disconnect',version:changed.data.version,consent:true});assert.equal(disconnected.data.connection.connected,false);
 assert.equal((await improvementFeed(store,'Bearer '+token,next.etag,now)).status,401);assert.equal(disconnected.data.stored,2);
});

test('read-only feed rejects POST, missing token, and cross-account access; honors 304 after authentication',async t=>{
 const origin='https://fleet.example.test',store=sqliteStore(':memory:');t.after(()=>store.close());
 const {randomBytes,createHash}=require('node:crypto');const token=randomBytes(32).toString('hex'),digest=createHash('sha256').update(token).digest('hex');
 await improvementRequest(store,'one',{action:'connect',version:0,code:'FLEET-'+digest,consent:true},(status,value)=>{assert.equal(status,200);return value;});
 const handler=createApp({handlerOnly:true,origin,store,clientId:'test'});
 const call=async(method,headers)=>{const res={headers:{},setHeader(k,v){this.headers[k]=v;},writeHead(status){this.status=status;},end(text){this.body=text?JSON.parse(text):undefined;}};await handler({method,url:'/api/improvement-feed',headers},res);return res;};
 assert.equal((await call('POST',{authorization:'Bearer '+token})).status,405);
 assert.equal((await call('GET',{})).status,401);
 const res=await call('GET',{authorization:'Bearer '+token});assert.equal(res.status,200);assert.equal(res.headers['Cache-Control'],'no-store');assert.equal(res.body.stored,0);
 assert.equal((await call('GET',{authorization:'Bearer '+token,'if-none-match':res.headers.ETag})).status,304);
 assert.equal((await call('GET',{'if-none-match':res.headers.ETag})).status,401);
});

test('conditional feed refreshes when feedback ages without a database write', async t => {
 const store=sqliteStore(':memory:');t.after(()=>store.close());
 const {randomBytes,createHash}=require('node:crypto');const {improvementFeed}=require('./improvements');
 const token=randomBytes(32).toString('hex'),digest=createHash('sha256').update(token).digest('hex');
 const req=(body,at=now)=>improvementRequest(store,'operator',body,(status,data)=>({status,data}),at);
 const first=await req({action:'add',id:randomUUID(),theme:'sync',outcome:'blocker',screen:'home',consent:true},now-6*day);
 const paired=await req({action:'connect',version:first.data.version,code:'FLEET-'+digest,consent:true});
 assert.equal(paired.status,200);
 const read=(at,tag)=>improvementFeed(store,'Bearer '+token,tag,at);
 const initial=await read(now);assert.equal(initial.status,200);assert.equal(initial.data.ideas[0].score,5);
 assert.equal((await read(now+day,initial.etag)).status,304);
 const aged=await read(now+2*day,initial.etag);
 assert.equal(aged.status,200);assert.equal(aged.data.version,initial.data.version);
 assert.equal(aged.data.ideas[0].score,3.5);assert.notEqual(aged.etag,initial.etag);
 assert.equal((await read(now+3*day,aged.etag)).status,304);
 const expiredTrend=await read(now+25*day,aged.etag);
 assert.equal(expiredTrend.status,200);assert.equal(expiredTrend.data.recent,0);
 assert.deepEqual(expiredTrend.data.ideas,[]);
 const expiredRetention=await read(now+85*day,expiredTrend.etag);
 assert.equal(expiredRetention.status,200);assert.equal(expiredRetention.data.stored,0);
 assert.equal((await read(now+90*day,expiredRetention.etag)).status,401);
});
