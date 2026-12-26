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
  const lookup=callNumber=>handler({user,url:new URL('/api/background',origin),body:{action:'history',callNumber},
    req:{method:'POST',headers:{'x-fleet-account':user.owner}},json:(code,value)=>({code,value})});
  assert.equal((await lookup('0042')).value.messages.length,1);
  assert.equal(query.get('q'),'-in:sent -in:drafts {"0042" subject:"DD_0042"}');
  assert.deepEqual((await lookup('42')).value.messages,[]);
  assert.equal((await lookup('42 OR other')).code,400);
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

test('OAuth callback distinguishes client, permission, API and storage failures without leaking secrets',async t=>{
  const boxes={status:async()=>null,connect:async()=>{throw Object.assign(Error('private'),{code:'42501'});}};
  const handler=background({store:{mailboxes:boxes},clientId:'test',allowed:[user.email],origin,secret:' secret ',cron});
  let cookie,location;
  const res={setHeader:(key,value)=>{if(key==='Set-Cookie') cookie=value.split(';')[0];},
    writeHead:(code,h)=>{location=h.Location;},end(){}};
  const start=await handler({req:{method:'POST',headers:{'x-fleet-account':user.owner}},res,
    url:new URL('/api/background',origin),token:'session',user,body:{action:'connect'},json:(_,v)=>v});
  const state=new URL(start.url).searchParams.get('state');
  const req={method:'GET',headers:{cookie}};
  let mode;
  t.mock.method(global,'fetch',async(path,options)=>{
    if (path.includes('oauth2')) {
      assert.equal(options.body.get('client_secret'),'secret');
      if (mode==='client') return Response.json({error:'invalid_client',error_description:'private'},{status:401});
      return Response.json({access_token:'private',refresh_token:mode==='offline'?null:'private',scope:mode==='scope'?'openid':undefined});
    }
    if (mode==='api') return Response.json({error:{errors:[{reason:'accessNotConfigured'}]}},{status:403});
    return Response.json({emailAddress:mode==='account'?'other@example.org':user.email});
  });
  for (mode of ['denied','client','api','account','scope','offline','permissions']) {
    const query=mode==='denied'?'error=access_denied':'code=private';
    await handler({user,token:'session',req,res,url:new URL('/api/gmail-callback?state='+state+'&'+query,origin)});
    assert.equal(location,'/operations.html?gmail='+mode);
  }
});

test('scheduled checks survive stale Gmail pages and deleted messages without a browser session',async t=>{
  let done;
  const boxes={claim:async()=>[{checkpoint:100}],credentials:()=>({...user,page:'expired',until:500}),
    finish:async(_,grant,checkpoint,calls)=>{done={checkpoint,calls};}};
  t.mock.method(global,'fetch',async path=>{
    if (path.includes('oauth2')) return Response.json({access_token:'test'});
    if (path.includes('pageToken=')) return Response.json({},{status:400});
    if (path.includes('messages?')) return Response.json({messages:[{id:'deleted'}]});
    return Response.json({},{status:404});
  });
  const handler=background({store:{mailboxes:boxes},clientId:'test',allowed:[user.email],origin,secret:'secret',cron});
  const result=await handler({req:{method:'GET',headers:{authorization:'Bearer '+cron}},
    url:new URL('/api/mail-sync',origin),json:(_,v)=>v});
  assert.equal(result.processed,1);
  assert.deepEqual(done,{checkpoint:380,calls:[]});
});

test('linked dispatch inbox reads both directions and excludes unrelated mail',async t=>{
  const boxes={forOwner:async()=>({email:user.email,refresh:'secret'})};
  const handler=background({store:{mailboxes:boxes},clientId:'test',allowed:[user.email],origin,secret:'secret',cron});
  t.mock.method(global,'fetch',async path=>{
    if(path.includes('oauth2')) return Response.json({access_token:'token'});
    if(path.includes('messages?')) return Response.json({messages:['in','out','other'].map(id=>({id}))});
    const id=path.split('/').at(-1).split('?')[0];
    return Response.json({id,internalDate:1000,labelIds:id==='out'?['SENT']:[],payload:{headers:[
      {name:id==='out'?'To':'From',value:id==='other'?'unknown@example.org':'dispatch@rustystowingltd.com'}]}});
  });
  const response=await handler({user,url:new URL('/api/background',origin),body:{action:'dispatch'},
    req:{method:'POST',headers:{'x-fleet-account':user.owner}},json:(code,data)=>({code,data})});
  assert.equal(response.code,200);
  assert.deepEqual(response.data.messages.map(item=>item.direction).sort(),['Received','Sent']);
});

test('closed app backfills old mail across runs while live imports continue',async t=>{
  let grant={...user},checkpoint=1000;
  const archive=[],live=[];
  const boxes={credentials:()=>grant,fail:async()=>assert.fail('unexpected failure'),
    finish:async(_,next,stamp,items)=>{grant=JSON.parse(JSON.stringify(next));checkpoint=stamp;live.push(items.map(i=>i.messageId));}};
  t.mock.method(global,'fetch',async url=>{
    if(url.includes('oauth2')) return Response.json({access_token:'test'});
    if(url.includes('messages?')) {
      const params=new URL(url).searchParams;
      if(params.get('q').includes('after:')) return Response.json({messages:[{id:'live'}]});
      archive.push(params.get('q'));
      return params.has('pageToken') ? Response.json({messages:[{id:'older'}]}) :
        Response.json({messages:[{id:'old'}],nextPageToken:'next'});
    }
    const data=Buffer.from('123 0042 TOW SYKES::RO Info:Sample::Pickup at Road::Bill to - Sykes Canada').toString('base64url');
    return Response.json({internalDate:'100',payload:{mimeType:'text/plain',body:{data}}});
  });
  for(let i=0;i<3;i++) await poll({boxes,allowed:[user.email]},{checkpoint});
  assert.deepEqual(live,[['live','old'],['live','older'],['live']]);
  assert.equal(archive[0],archive[1]);
  assert.match(archive[0],/before:1001/);
  assert.equal(grant.historyDone,true);
});

test('scheduled agency replay recovers missed ICBC and RCMP dispatches and resumes live checks',async t=>{
  const now=Date.now(),checkpoint=Math.floor(now/1000)-120,queries=[],calls=[],alerts=[];
  let grant={...user,historyDone:true,partialDispatchScan:true,nextRecovery:checkpoint+3600};
  const boxes={credentials:()=>grant,fail:async()=>assert.fail('unexpected failure'),
    finish:async(_,next,stamp,items)=>{
      grant=next;
      const {created}=require('./history').reconcileMail(items,calls,now);
      calls.push(...created);
      return created;
    }};
  t.mock.method(global,'fetch',async url=>{
    if(url.includes('oauth2')) return Response.json({access_token:'test'});
    if(url.includes('messages?')) {
      queries.push(new URL(url).searchParams.get('q'));
      return Response.json({messages:[{id:'rc'},{id:'ic'}]});
    }
    const body=url.includes('/rc?')?'174036 RCMP RCMP::Pickup at Main::26-31441':'174037 ICBC::Pickup at Road';
    return Response.json({internalDate:now-600000,payload:{mimeType:'text/plain',body:{data:Buffer.from(body).toString('base64url')}}});
  });
  for(let i=0;i<2;i++) await poll({boxes,allowed:[user.email],notify:async(_,items)=>alerts.push(...items)},{owner:user.owner,checkpoint});
  assert.match(queries[0],/RCMP.*ICBC.*from:dispatch@rustystowingltd.com/);
  assert.ok(Number(queries[0].match(/after:(\d+)/)[1])<=checkpoint-86000);
  assert.ok(queries[1].includes('after:'+checkpoint+' '));
  grant.nextRecovery=checkpoint;
  await poll({boxes,allowed:[user.email],notify:async(_,items)=>alerts.push(...items)},{owner:user.owner,checkpoint});
  assert.ok(Number(queries[2].match(/after:(\d+)/)[1])<=checkpoint-86000);
  assert.deepEqual(alerts.map(j=>j.provider).sort(),['ICBC','RCMP']);
  assert.ok(calls.every(j=>j.status==='Received'));
});

test('scheduled recovery pages also deliver new dispatch withdrawals immediately',async t=>{
  const grant={...user,page:'cursor',until:500,historyDone:true};
  let saved;
  const boxes={credentials:()=>grant,fail:async()=>assert.fail('unexpected failure'),
    finish:async(_,next,stamp,items)=>{saved={next,stamp,items};}};
  t.mock.method(global,'fetch',async url=>{
    if(url.includes('oauth2')) return Response.json({access_token:'test'});
    if(url.includes('messages?')) {
      const params=new URL(url).searchParams;
      if(params.has('pageToken')) return Response.json({nextPageToken:'next'});
      assert.match(params.get('q'),/after:499$/);
      return Response.json({messages:[{id:'change'}]});
    }
    return Response.json({internalDate:'600000',payload:{mimeType:'text/plain',
      headers:[{name:'From',value:'dispatch@rustystowingltd.com'}],
      body:{data:Buffer.from('Call #174036 taken away').toString('base64url')}}});
  });
  await poll({boxes,allowed:[user.email]},{checkpoint:100});
  assert.equal(saved.next.page,'next');
  assert.equal(saved.stamp,100);
  assert.equal(saved.items[0].change,'Withdrawn');
});

test('inactive account background poll pauses only its own lease without opening Gmail',async t=>{
  const fetch=t.mock.method(global,'fetch',async()=>{throw Error('No Gmail access should occur');});
  const paused=[];await poll({allowed:[user.email],accountActive:async owner=>owner!=='inactive',boxes:{pause:async owner=>paused.push(owner)}},{owner:'inactive'});
  assert.deepEqual(paused,['inactive']);assert.equal(fetch.mock.callCount(),0);
});
