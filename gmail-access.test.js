const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {background}=require('./background');

function page() {
  const user={owner:'a',email:'a@example.org'};
  const account={user,clientId:'test'};
  const events={requests:[],profiles:0,now:1000,email:user.email,status:200};
  const google={accounts:{oauth2:{initTokenClient:options=>({
    requestAccessToken() { events.requests.push(options); }
  })}}};
  const ctx=vm.createContext({window:{google},google,account,Date:{now:()=>events.now},
    fetch:async url=>{
      assert.ok(url.endsWith('/profile'));
      events.profiles++;
      return Response.json({emailAddress:events.email},{status:events.status});
    }});
  vm.runInContext(fs.readFileSync('gmail.js','utf8'),ctx);
  function approve(extra={}) {
    const req=events.requests.at(-1);
    assert.equal(req.prompt,'');
    assert.equal(req.login_hint,account.user.email);
    assert.equal(req.include_granted_scopes,false);
    req.callback({scope:req.scope,access_token:'mock'+events.requests.length,expires_in:3600,...extra});
  }
  return {account,events,approve,access:ctx.gmailSendAccess,clear:ctx.clearSendAccess};
}

test('concurrent send checks share authorization and profile, then revalidate until expiry',async()=>{
  const {access,events,approve}=page();
  const both=Promise.all([access(),access()]);
  approve();
  assert.deepEqual((await both).map(x=>x.token),['mock1','mock1']);
  assert.equal(events.profiles,1);
  assert.equal((await access()).token,'mock1');
  assert.equal(events.profiles,2);
  events.now+=3600000;
  const next=access();
  approve();
  assert.equal((await next).token,'mock2');
});

test('logout and account replacement discard pending and cached grants',async()=>{
  const {access,events,approve,account,clear}=page();
  const pending=access();
  approve();
  clear();
  account.lock=true;
  await assert.rejects(pending,/changed/);
  await assert.rejects(access(),/unavailable/);
  account.lock=false;
  const first=access();
  approve();
  await first;
  account.user={owner:'b',email:'b@example.org'};
  const wrong=access();
  approve();
  await assert.rejects(wrong,/same Gmail/);
  events.email=account.user.email;
  const next=access();
  approve();
  assert.equal((await next).token,'mock4');
});

test('partial consent and revocation stop without auto-retry, transient errors retain consent',async()=>{
  const {access,events,approve}=page();
  const partial=access();
  approve({scope:'https://www.googleapis.com/auth/gmail.readonly'});
  await assert.rejects(partial,/read and send/);
  assert.equal(events.profiles,0);
  const next=access();
  approve();
  await next;
  events.status=503;
  await assert.rejects(access(),/failed/);
  events.status=401;
  await assert.rejects(access(),/revoked/);
  assert.equal(events.requests.length,2);
  events.status=200;
  const retry=access();
  approve();
  assert.equal((await retry).token,'mock3');
});

test('background exchanges share only matching in-flight grants and release on failure',async t=>{
  const a={owner:'a',email:'a@example.org'},b={owner:'b',email:'b@example.org'};
  const boxes={forOwner:async owner=>({email:owner+'@example.org',refresh:'mock-'+owner})};
  const origin='https://example.org';
  const handler=background({store:{mailboxes:boxes},clientId:'test',allowed:[a.email,b.email],
    origin,secret:'test',cron:'x'.repeat(64)});
  let calls=0,error;
  t.mock.method(global,'fetch',async path=>{
    if (!path.includes('oauth2')) return Response.json({messages:[]});
    calls++;
    await new Promise(resolve=>setImmediate(resolve));
    return error?Response.json({error},{status:400}):Response.json({access_token:'mock'});
  });
  const read=user=>handler({req:{method:'POST',headers:{'x-fleet-account':user.owner}},
    url:new URL('/api/background',origin),user,body:{action:'history'},json:(code,data)=>[code,data.error]});
  assert.deepEqual((await Promise.all([read(a),read(a),read(b)])).map(r=>r[0]),[200,200,200]);
  assert.equal(calls,2);
  error='temporarily_unavailable';
  assert.deepEqual(await read(a),[503,'MAIL_UNAVAILABLE']);
  error='invalid_grant';
  assert.deepEqual(await Promise.all([read(a),read(a)]),[[403,'RECONNECT'],[403,'RECONNECT']]);
  error=null;
  assert.equal((await read(a))[0],200);
  assert.equal(calls,5);
});
