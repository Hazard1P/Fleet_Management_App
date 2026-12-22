const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID,randomBytes} = require('node:crypto');
const {background,poll} = require('./background');
const user = {owner:'op',email:'test@example.org'};
const origin = 'https://example.org';
const cron = randomBytes(32).toString('hex');

test('scheduler requires its own secret and the OAuth callback requires a matching session and mailbox',async t=>{
  let connected = false;
  const boxes = {claim:async()=>[],status:async()=>null,connect:async()=>{ connected=true; }};
  const handler=background({store:{mailboxes:boxes},clientId:'test',allowed:[user.email],origin,secret:'secret',cron});
  let cookie,location;
  const request=(path,headers={},token='session',body)=>handler({
    url:new URL(path,origin),req:{method:body?'POST':'GET',headers},user,token,body,
    res:{setHeader:(key,value)=>{ if(key==='Set-Cookie') cookie=value.split(';')[0]; },
      writeHead:(code,h)=>{location=h.Location;},end(){}},
    json:(code,data)=>({code,data}),
  });
  assert.equal((await request('/api/mail-sync')).code,403);
  assert.equal((await request('/api/mail-sync',{authorization:'Bearer '+cron})).code,200);
  const start=await request('/api/background',{'x-fleet-account':user.owner},'session',{action:'connect'});
  const params=new URL(start.data.url).searchParams;
  assert.equal(params.get('access_type'),'offline');
  const callback='/api/gmail-callback?code=fake&state='+params.get('state');
  const headers={cookie};
  let email='other@example.org';
  const fetch=t.mock.method(global,'fetch',async path=>Response.json(path.includes('oauth2')?
    {access_token:'access',refresh_token:'refresh'}:{emailAddress:email}));
  await request(callback,headers,'different-session');
  assert.equal(fetch.mock.callCount(),0);
  await request(callback,headers);
  assert.equal(connected,false);
  email=user.email;
  await request(callback,headers);
  assert.equal(connected,true);
  assert.match(location,/gmail=connected/);
});

test('revoked background access requests consent again without moving the checkpoint',async t=>{
  t.mock.method(global,'fetch',async()=>Response.json({error:'invalid_grant'},{status:400}));
  let issue;
  await poll({allowed:[user.email],boxes:{credentials:()=>user,fail:async(_,reason)=>{issue=reason;}}},{});
  assert.equal(issue,'reconnect');
});

if(process.env.TEST_POSTGRES_SOCKET) test('scheduled Gmail imports encrypted drafts once and disconnect cancels leased work',async t=>{
  const config={host:process.env.TEST_POSTGRES_SOCKET,database:'postgres',user:'fleet_app'};
  const key=randomBytes(32).toString('hex');
  const store=require('./postgres').postgresStore(config,require('./protection').recordProtection(key));
  const boxes=store.mailboxes;
  const owner=randomUUID();
  t.after(async()=>{ await boxes.disconnect(owner); await store.close(); });
  await boxes.connect({...user,owner},'private-refresh');
  const row=(await boxes.claim()).find(r=>r.owner===owner);
  assert.ok(!row.grant_data.includes('private-refresh'));
  assert.equal((await boxes.claim()).some(r=>r.owner===owner),false);
  const data=Buffer.from('123 0042 TOW SYKES::RO Info:Sample::Pickup at Road::Bill to - Sykes Canada').toString('base64url');
  t.mock.method(global,'fetch',async path=>Response.json(path.includes('oauth2')?{access_token:'test'}:
    path.includes('messages?')?{messages:[{id:'msg'}]}:
    {internalDate:Date.now(),payload:{mimeType:'text/plain',body:{data}}}));
  const run=async()=>poll({boxes,allowed:[user.email]},(await boxes.claim()).find(r=>r.owner===owner));
  await poll({boxes,allowed:[user.email]},row);
  assert.ok((await boxes.status(owner)).checked_at);
  const first=await store.sync(owner,0,[]);
  assert.equal(first.changes[0].call.id,'0042');
  await boxes.connect({...user,owner},'new');
  await run();
  assert.equal((await store.sync(owner,0,[])).revision,first.revision);
  await boxes.connect({...user,owner},'replaced');
  const pending=(await boxes.claim()).find(r=>r.owner===owner);
  await boxes.disconnect(owner);
  await boxes.finish(pending,user,1,[{id:'late'}]);
  assert.equal((await store.sync(owner,0,[])).changes.length,1);
});

test('opening history reads archived calls without a date cutoff or exposing tokens and mail bodies',async t=>{
  const boxes={forOwner:async owner=>owner===user.owner?{email:user.email,refresh:'private-token'}:null};
  const handler=background({store:{mailboxes:boxes},clientId:'test',allowed:[user.email],origin,secret:'secret',cron});
  const data=Buffer.from('123 0042 TOW SYKES::RO Info:Sample::Pickup at Road::Bill to - Sykes Canada').toString('base64url');
  let query;
  t.mock.method(global,'fetch',async path=>{
    if(path.includes('oauth2')) return Response.json({access_token:'private-token'});
    if(path.includes('messages?')) {
      query=new URL(path).searchParams;
      return Response.json({messages:[{id:'m'}],nextPageToken:'next'});
    }
    return Response.json({internalDate:'1000',payload:{headers:[{name:'From',value:'sender@example.org'}],mimeType:'text/plain',body:{data}}});
  });
  const result=await handler({user,url:new URL('/api/background',origin),body:{action:'history'},
    req:{method:'POST',headers:{'x-fleet-account':user.owner}},json:(code,value)=>({code,value})});
  assert.equal(result.code,200);
  assert.doesNotMatch(query.get('q'),/after:|in:inbox/);
  assert.equal(result.value.messages[0].mailFrom,'sender@example.org');
  assert.equal(result.value.nextPageToken,'next');
  assert.ok(!JSON.stringify(result).includes(data));
  assert.ok(!JSON.stringify(result).includes('private-token'));
});

test('only the signed-in operator sees missing background settings, never their values',async()=>{
  for (const [secret,key,expected] of [
    ['','',['GOOGLE_SECRET_REQUIRED','CRON_SECRET_REQUIRED']],
    ['private','short',['CRON_SECRET_SHORT']],
    ['',cron,['GOOGLE_SECRET_REQUIRED']],
  ]) {
    const handler=background({store:{mailboxes:{status:async()=>null}},clientId:'test',
      allowed:[user.email],origin,secret,cron:key});
    const request=owner=>handler({user,url:new URL('/api/background',origin),
      req:{method:'GET',headers:{'x-fleet-account':owner}},json:(code,data)=>({code,data})});
    assert.deepEqual(await request('other'),{code:401,data:undefined});
    assert.deepEqual(await request(user.owner),{code:200,data:{enabled:false,setup:expected,status:null}});
  }
});
