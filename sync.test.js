const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createApp} = require('./server');
const fs = require('node:fs');
const vm = require('node:vm');

async function testSync(t,store) {
  const origin='http://localhost:8000';
  const aliceId = require('node:crypto').randomUUID();
  const server=createApp({origin,store,database:':memory:',clientId:'test',verify:async id=>{
    if(id==='invalid') throw Error();
    return {email:id+'@example.invalid',sub:id,email_verified:true};
  }});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  function request(path,cookie='',owner=aliceId,data) {
    return fetch(url+'/api/'+path,{method:data?'POST':'GET',
      headers:{origin,cookie,'X-Fleet-Account':owner,'Content-Type':'application/json'},
      body:data && JSON.stringify(data)});
  }
  assert.equal((await fetch(url+'/api/health')).status,200);
  const login=async id=>(await request('login','','',{credential:id})).headers.get('set-cookie')?.split(';')[0];
  assert.equal((await request('calls')).status,401);
  assert.equal(await login('invalid'),undefined);
  const alice=await login(aliceId), bob=await login('bob');
  assert.equal((await request('logout',bob,aliceId,{})).status,401);
  const shift={date:'2026-12-22',start:'20:00',end:'04:00'};
  assert.equal((await request('schedule',alice,aliceId,{...shift,version:0})).status,200);
  assert.deepEqual(await (await request('schedule',alice)).json(),{version:1,shifts:[shift]});
  assert.deepEqual((await (await request('schedule',bob,'bob')).json()).shifts,[]);
  assert.equal((await request('schedule',bob,aliceId)).status,401);
  assert.equal((await request('schedule',alice,aliceId,{...shift,version:0})).status,409);
  assert.equal((await request('schedule',alice,aliceId,{...shift,date:'2026-12-23',start:'03:00',version:1})).status,400);
  assert.equal((await request('schedule',alice,aliceId,{...shift,start:'19:30',version:1})).status,200);
  assert.deepEqual((await (await request('schedule',alice,aliceId,{date:shift.date,remove:true,version:2})).json()).shifts,[]);
  assert.equal((await (await request('calls',alice)).json()).revision,0);
  const start={version:0,action:'start',truck:' 47 ',reading:300};
  const punch=await (await request('timeclock',alice,aliceId,start)).json();
  assert.equal(punch.active.truck,'47');
  assert.equal((await request('timeclock',alice,aliceId,start)).status,409);
  assert.equal((await request('timeclock',alice,aliceId,{...start,version:punch.version})).status,400);
  assert.equal((await request('timeclock',bob,aliceId)).status,401);
  assert.equal((await (await request('timeclock',bob,'bob')).json()).active,null);
  const end={action:'end',version:punch.version,reading:290};
  assert.equal((await request('timeclock',alice,aliceId,end)).status,400);
  const closed=await (await request('timeclock',alice,aliceId,{...end,reading:355})).json();
  assert.equal(closed.active,null);
  assert.equal(closed.history[0].closing,355);
  assert.equal((await (await request('timeclock',alice)).json()).history.length,1);
  assert.equal((await (await request('calls',alice)).json()).revision,0);
  const write={changes:[{call:{id:'001',provider:'Sykes'},version:0}]};
  assert.equal((await request('calls',alice,aliceId,write)).status,200);
  const otherDevice=await login(aliceId);
  assert.equal((await (await request('calls',otherDevice)).json()).changes[0].call.id,'001');
  assert.equal((await request('calls',bob,aliceId,write)).status,401);
  assert.equal((await (await request('calls',bob,'bob')).json()).changes.length,0);
  write.changes[0].call.customer='change';
  assert.equal((await request('calls',otherDevice,aliceId,write)).status,409);
  assert.equal((await (await request('calls?since=1',alice)).json()).changes.length,0);
  const pin={lat:49.25,lng:-123.1,address:'Main',coordinateOnly:false,messageId:'source',received:100};
  const mapped={id:'001',provider:'Sykes',location:'Main',destination:'Shop',mailIds:['source'],
    pins:{location:pin,destination:{...pin,address:'Shop',messageId:'other'}}};
  const save=await request('calls',alice,aliceId,{changes:[{version:1,call:mapped}]});
  assert.equal(save.status,200);
  const synced=await (await request('calls?since=1',otherDevice)).json();
  assert.deepEqual(synced.changes[0].call.pins,{location:pin});
  assert.equal((await (await request('calls',bob,'bob')).json()).changes.length,0);
  mapped.location='Corrected';
  const corrected=await request('calls?since=2',otherDevice,aliceId,{changes:[{version:2,call:mapped}]});
  assert.equal((await corrected.json()).changes[0].call.pins,undefined);
  await request('logout',alice,aliceId,{});
  assert.equal((await request('calls',alice)).status,401);
  assert.equal((await fetch(url+'/data/fleet.sqlite')).status,404);
}

test('SQLite account isolation, login, incremental reads, conflict protection and logout',t=>testSync(t));

if (process.env.TEST_POSTGRES_SOCKET) {
  test('PostgreSQL sync using restricted fleet_app role',async t=>{
    const config = {
      host:process.env.TEST_POSTGRES_SOCKET,user:'fleet_app',database:'postgres',
    };
    const key = require('node:crypto').randomBytes(32).toString('hex');
    const store = require('./postgres').postgresStore(config,require('./protection').recordProtection(key));
    await testSync(t,store);
    const owner = require('node:crypto').randomUUID();
    const writes = await Promise.all(['A','B'].map(customer =>
      store.sync(owner,0,[{version:0,call:{id:'race',customer}}])));
    assert.equal(writes.filter(r=>r.conflict).length,1);
    const batch = await store.sync(owner,0,[
      {version:0,call:{id:'other'}},{version:0,call:{id:'race',customer:'C'}}]);
    assert.equal(batch.conflict,'race');
    assert.equal((await store.sync(owner,0,[])).changes.length,1);
  });
}

test('historical email groups preserve earliest receipt and latest pickup, skip conflicts and existing calls',()=>{
  const context=vm.createContext({});
  vm.runInContext(fs.readFileSync('history.js','utf8'),context);
  const message=(id,received,vin='V')=>({messageId:id+received,received,
    data:{id,customer:'Example',location:'Pickup '+received,vin,provider:'BCAA'}});
  const calls=context.historyCandidates([message('001',2),message('001',1),message('2',3),
    message('3',4),message('3',5,'other'),{}],[{id:'2'}]);
  assert.equal(calls.length,1);
  assert.equal(calls[0].id,'001');
  assert.equal(calls[0].received,1);
  assert.equal(calls[0].location,'Pickup 2');
  assert.equal(calls[0].mailIds.length,2);
  assert.equal(calls[0].revenue,undefined);
});

test('Gmail sync automatically imports all pages newest first without switching active calls or duplicating mail',async()=>{
  const active = {id:'active',received:1,draft:{fee:10}};
  const state = {jobs:[active],invoiceJobId:active.id};
  let saves=0,reads=0;
  const noop = ()=>{};
  const context=vm.createContext({state,account:{},URLSearchParams,atob,TextDecoder,
    renderJobSelect:noop,renderJobs:noop,renderSnapshot:noop,persistState:()=>saves++});
  for (const file of ['rates.js','gmail.js','history.js'])
    vm.runInContext(fs.readFileSync(file,'utf8'),context);
  const scan=context.mailboxScanner(async path=>{
    if (path.startsWith('messages?')) return path.includes('pageToken=')
      ? {messages:[{id:'02'}]} : {messages:[{id:'01'}],nextPageToken:'more'};
    reads++;
    const id=path.split('/')[1].split('?')[0];
    const body='111 '+id+' TOW SYKES::RO Info:Test::Pickup at Road::Bill to - Sykes Canada';
    return {internalDate:id==='01'?Date.now():2,payload:{mimeType:'text/plain',
      body:{data:Buffer.from(body).toString('base64url')}}};
  },noop);
  await scan();
  await scan();
  assert.equal(state.jobs.map(j=>j.id).join(','),'01,02,active');
  assert.equal(state.jobs[0].status,'Received');
  assert.equal(state.jobs[1].status,'Historical');
  assert.equal(state.invoiceJobId,active.id);
  assert.equal(state.jobs[2],active);
  assert.equal(reads,2);
  assert.equal(saves,1);
});

for (const backend of ['SQLite',...(process.env.TEST_POSTGRES_SOCKET?['Postgres']:[])]) {
  test(backend+' photos are private per call, versioned and excluded from normal sync',async t=>{
    const origin='http://localhost:8000';
    const owner=require('node:crypto').randomUUID();
    const key=require('node:crypto').randomBytes(32).toString('hex');
    const store=backend==='Postgres' ? require('./postgres').postgresStore({
      host:process.env.TEST_POSTGRES_SOCKET,user:'fleet_app',database:'postgres',
    },require('./protection').recordProtection(key)) : undefined;
    const server=createApp({store,origin,database:':memory:',clientId:'test',verify:async sub=>
      ({sub,email:sub+'@example.org',email_verified:true})});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const endpoint='http://127.0.0.1:'+server.address().port+'/api/';
    const request=(path,cookie,account,data)=>fetch(endpoint+path,{
      method:data?'POST':'GET',headers:{origin,cookie,'X-Fleet-Account':account,'Content-Type':'application/json'},
      body:data && JSON.stringify(data),
    });
    const login=async credential=>(await request('login','','',{credential})).headers.get('set-cookie').split(';')[0];
    const cookie=await login(owner);
    const other=await login(owner+'b');
    for (const [session,account] of [[cookie,owner],[other,owner+'b']]) {
      await request('calls',session,account,{changes:['01','02'].map(id=>({call:{id,provider:'BCAA'},version:0}))});
    }
    const photo=data=>request('photos',cookie,owner,{id:'01',slot:'vin',...data});
    const image=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(80),Buffer.from([255,217])]).toString('base64');
    const save={action:'save',image,thumb:image,version:''};
    assert.equal((await photo({...save,slot:'other'})).status,400);
    assert.equal((await photo({...save,image:'not a JPEG'})).status,400);
    assert.equal((await photo({...save,id:'missing'})).status,404);
    const {version}=await (await photo(save)).json();
    assert.ok(version);
    assert.equal((await photo(save)).status,409);
    assert.equal((await request('photos',other,owner,{id:'01',action:'list'})).status,401);
    assert.deepEqual(await (await request('photos',other,owner+'b',{id:'01',action:'list'})).json(),{photos:[]});
    assert.deepEqual(await (await photo({id:'02',action:'list'})).json(),{photos:[]});
    assert.deepEqual(await (await photo({action:'inventory'})).json(),{photos:[{slot:'vin',version}]});
    assert.deepEqual(await (await request('photos',other,owner+'b',{id:'01',action:'inventory'})).json(),{photos:[]});
    assert.deepEqual(await (await photo({action:'list'})).json(),{photos:[{slot:'vin',thumb:image,version}]});
    assert.deepEqual(await (await photo({action:'view',version})).json(),{image});
    assert.ok(!(await (await request('calls',cookie,owner)).text()).includes(image));
    const next=await (await photo({...save,version})).json();
    assert.equal((await photo({action:'remove',version})).status,409);
    assert.equal((await photo({action:'remove',version:next.version})).status,200);
    assert.deepEqual(await (await photo({action:'list'})).json(),{photos:[]});
  });
}

test('remembered login survives reopening and expires alongside its cookie',async t=>{
  const origin='https://example.org';
  const app=createApp({origin,database:':memory:',clientId:'test',verify:async()=>({sub:'driver',email:'driver@example.org',email_verified:true})});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  t.after(()=>app.close());
  const url='http://127.0.0.1:'+app.address().port+'/api/';
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  for (const remember of [true,false]) {
    const response=await fetch(url+'login',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({credential:'test',remember})});
    const header=response.headers.get('set-cookie');
    const days=remember?30:1;
    assert.ok(header.includes('Max-Age='+days*86400));
    assert.match(header,/HttpOnly.*Secure/);
    const session=async()=> (await (await fetch(url+'session',{headers:{cookie:header.split(';')[0]}})).json()).user;
    now+=days*86400000-1;
    assert.equal((await session()).owner,'driver');
    now+=2;
    assert.equal(await session(),undefined);
  }
});

test('Vancouver schedule supports adjacent overnight shifts across the year boundary',()=>{
  const {shiftEnd,updateSchedule,shiftLength}=require('./schedule');
  const night={date:'2026-12-31',start:'21:30',end:'06:00'};
  assert.equal(shiftLength(night.start,night.end),'8h 30m');
  assert.equal(shiftEnd(night),'2027-01-01T06:00');
  const next={date:'2027-01-01',start:'06:00',end:'14:00'};
  assert.deepEqual(updateSchedule([next],night),[night,next]);
  for (const edit of [{start:'06:00'},{date:'2026-02-30'},{end:'24:00'}])
    assert.throws(()=>updateSchedule([],{...night,...edit}));
});

test('schedule import keeps unlisted dates, notes and open ends across midnight',()=>{
  const {parseSchedule,updateSchedule,shiftEnd}=require('./schedule');
  const days=parseSchedule('2026-12-30 17:00 03:00 | May finish early\n2026-12-31 off\n2027-01-01 15:00 open');
  const result=updateSchedule([{date:'2026-12-29',off:true}],{days});
  assert.equal(result.length,4);
  assert.equal(result[1].note,'May finish early');
  assert.equal(result[2].off,true);
  assert.equal(shiftEnd(result[3]),null);
  assert.throws(()=>updateSchedule([],{days:[...days,days[0]]}));
  assert.throws(()=>updateSchedule([],{days:[days[0],{date:'2026-12-31',start:'02:00',end:null}]}));
});

test('backend drops invalid map coordinates without dropping the call',()=>{
  const {validateMapPins}=require('./map-pins');
  for(const [lat,lng,address] of [[91,0,'Main'],[0,-181,'Main'],[0,0,'Main'],['49',-123,'Main'],[49,-123,'50,-124']]) {
    const call={id:'42',location:address,messageId:'mail',pins:{location:{lat,lng,address,messageId:'mail',received:1}}};
    assert.deepEqual(validateMapPins(call),{id:'42',location:address,messageId:'mail'});
  }
});

test('landing page legal notices are public and independent of Google sign-in',async t=>{
  const server=createApp({origin:'http://localhost:8000',database:':memory:',clientId:'test'});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  const home=await (await fetch(url)).text();
  for (const path of ['/privacy.html','/terms.html','/eula.html']) {
    assert.ok(home.split('<main hidden>')[0].includes('href="'+path+'"'));
    const response=await fetch(url+path);
    assert.equal(response.status,200);
    const html=await response.text();
    assert.match(html,/Central Synaptic Intelligence Systems/);
    assert.match(html,/draft pending professional legal review/);
    assert.ok(html.includes('href="mailto:brainandbodyai@gmail.com"'));
    if (path==='/terms.html') {
      assert.ok(html.includes('id="billing"'));
      assert.ok(html.includes('id="damage"'));
    }
    assert.match(html,/Tonk's Fleet App/);
    assert.doesNotMatch(html,/<script/i);
  }
  assert.equal((await fetch(url+'/legal.css')).status,200);
});
