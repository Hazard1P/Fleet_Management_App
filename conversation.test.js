const test=require('node:test');
const assert=require('node:assert/strict');
const {reconcileMail}=require('./history');
const {dispatchSource}=require('./gmail');
const {messages,page}=require('./conversation');
const {background}=require('./background');

const dispatch='Dispatch@rustystowingltd.com';
const from='sender@example.org';
const text='123 0042 TOW SYKES::RO Info:Sample::Vehicle Info:Car / VIN123::Pickup at North::Tow to - Garage::Bill to - Sykes Canada';
function mail(id,body,at,options={}) {
  const headers={From:options.from || from,Subject:options.subject || 'Roadside service',To:options.to || 'op@example.org'};
  if (options.reply) headers['Reply-To']=options.reply;
  return {id,internalDate:String(at),threadId:'t1',labelIds:options.labels || [],payload:{mimeType:'text/plain',
    headers:Object.entries(headers).map(([name,value])=>({name,value})),body:{data:Buffer.from(body).toString('base64url')}}};
}
const source=dispatchSource(mail('a',text,1000),'a');
const {created:[job]}=reconcileMail([source],[],1e9);

test('backfill fills blanks but preserves corrections, source, status, timings and invoices on replay',()=>{
  const old={...job,location:'Manual',vehicle:'',destination:'',invoiceStatus:'Paid',status:'Delivered',
    corrections:[{label:'Tow destination',after:''}],events:[{at:1234,phase:'Stop'}],revenue:{total:42},draft:{Sykes:{}}};
  const newer=dispatchSource(mail('b',text.replace('North','South'),2000,{from:'second@example.org'}),'b');
  newer.threadId='t2';
  const {created,updated}=reconcileMail([newer,source,newer],[old]);
  assert.equal(created.length,0);
  assert.deepEqual(updated,[{...old,vehicle:'Car',mailAt:2000,messageId:'b',mailFrom:'second@example.org',
    mailIds:['a','b'],mailThreadIds:['t1','t2']}]);
  assert.equal(old.vehicle,'');
  assert.deepEqual(reconcileMail([source,newer],updated),{created:[],updated:[]});
  assert.ok(!JSON.stringify(updated).includes(text));
});

test('old calls link by corroborated identity only and incompatible groups never overwrite records',()=>{
  const record={id:'0042',provider:'Sykes',customer:'Sample',location:'Driver',received:950};
  const result=reconcileMail([source],[record]);
  assert.deepEqual(result.updated[0].mailIds,['a']);
  assert.equal(result.updated[0].originalFrom,from);
  for (const change of [{id:'0042',provider:'BCAA'},{vin:'other'},{customer:'Different'},{customer:''},{received:1e9}]) {
    assert.deepEqual(reconcileMail([source],[{...record,...change}]),{created:[],updated:[]});
  }
  for (const label of ['DRAFT','TRASH','SPAM','SENT']) {
    assert.equal(dispatchSource(mail('b',text,1000,{labels:[label]}),'b'),null);
  }
  assert.equal(dispatchSource(mail('c','Thanks\nOn Monday, Fred wrote:\n'+text,2000),'c'),null);
});

test('conversation includes archived dispatch, sent reply and follow-up while excluding unrelated mail',()=>{
  const thread={messages:[
    mail('a',text,1000,{reply:'reply@example.org'}),
    mail('b','En route',2000,{labels:['SENT'],to:'reply@example.org'}),
    mail('c','Thanks',3000,{from:'reply@example.org'}),
    mail('d','Unrelated',4000,{from:'other@example.org'}),
    mail('e','Spam',5000,{labels:['SPAM']}),
    mail('f','Unsent',6000,{labels:['DRAFT']}),
  ]};
  assert.deepEqual(messages(job,thread).map(m=>[m.id,m.direction]),[['a','Received'],['b','Sent'],['c','Received']]);
  thread.messages.push(mail('g',text.replace('0042','0043'),7000));
  assert.deepEqual(messages(job,thread).map(m=>m.id),['a']);
});

test('separate threads require a precise call number, correspondent and date',async()=>{
  const other={messages:[
    mail('b','Call #0042 is ready.',2000,{from:dispatch}),
    mail('c','Update',2500,{subject:'Call #00421'}),
    mail('d','Reminder',3000,{subject:'Call #0042',from:'other@example.org'}),
    mail('e','Call 0042',1e9),
    mail('f','Update',4000,{subject:'0042',labels:['SENT'],to:from}),
  ]};
  const read=async path=>{
    if (path.startsWith('threads?')) {
      const params=new URLSearchParams(path.split('?')[1]);
      assert.equal(params.get('q'),'-in:drafts "0042"');
      return params.has('pageToken') ? {threads:[{id:'t2'}]} : {threads:[{id:'t1'}],nextPageToken:'next'};
    }
    return path.startsWith('threads/t1?') ? {messages:[mail('a',text,1000)]} : other;
  };
  const first=await page(job,read);
  assert.deepEqual(first.messages.map(m=>m.id),['a']);
  const second=await page(job,read,first.cursor);
  assert.deepEqual(second.messages.map(m=>m.id),['f','b']);
  assert.equal(second.cursor,null);
});

test('background conversations use the signed-in owner and stored call with no token or cross-account disclosure',async t=>{
  const origin='https://example.org';
  const user={owner:'op',email:'op@example.org'};
  const boxes={forOwner:async()=>({email:user.email,refresh:'secret-grant'}),
    call:async(owner,id)=>owner===user.owner && id===job.id ? job : null};
  const handler=background({origin,store:{mailboxes:boxes},allowed:[user.email],secret:'secret',cron:'1'.repeat(32),clientId:'client'});
  const request=(owner,id)=>handler({user,url:new URL('/api/background',origin),
    req:{method:'POST',headers:{'x-fleet-account':owner}},body:{action:'conversation',id,mailThreadIds:['bad']},
    json:(status,data)=>({status,data})});
  const calls=t.mock.method(global,'fetch',async path=>{
    if (path.includes('oauth2')) return Response.json({access_token:'secret-token'});
    if (path.includes('threads?')) return Response.json({threads:[]});
    assert.match(path,/threads\/t1\?/);
    return Response.json({messages:[mail('a',text,1000),mail('b','Reply',2000)]});
  });
  assert.equal((await request('other','0042')).status,401);
  assert.equal((await request('op','9999')).status,404);
  assert.equal(calls.mock.callCount(),0);
  const result=await request('op','0042');
  assert.equal(result.status,200);
  assert.equal(result.data.messages[0].text,'Reply');
  assert.doesNotMatch(JSON.stringify(result),/secret-token|secret-grant/);
});

if (process.env.TEST_POSTGRES_SOCKET) test('scheduled mail enriches an encrypted call once without replacing operator data',async t=>{
  const {randomUUID,randomBytes}=require('node:crypto');
  const config={host:process.env.TEST_POSTGRES_SOCKET,database:'postgres',user:'fleet_app'};
  const store=require('./postgres').postgresStore(config,require('./protection').recordProtection(randomBytes(32).toString('hex')));
  const boxes=store.mailboxes;
  const owner=randomUUID();
  t.after(async()=>{await boxes.disconnect(owner);await store.close();});
  const original={id:'0042',customer:'Sample',location:'Driver',provider:'Sykes',received:995,invoiceStatus:'Paid',revenue:{total:123}};
  await store.sync(owner,0,[{version:0,call:original}]);
  async function check() {
    await boxes.connect({owner,email:'driver@example.org'},'grant');
    const row=(await boxes.claim()).find(r=>r.owner===owner);
    await boxes.finish(row,boxes.credentials(row),1000,[source]);
    return store.sync(owner,0,[]);
  }
  const first=await check();
  assert.equal(first.changes.length,1);
  const linked=await boxes.call(owner,'0042');
  assert.deepEqual(linked.mailThreadIds,['t1']);
  assert.equal(linked.location,original.location);
  assert.deepEqual(linked.revenue,original.revenue);
  assert.equal(await boxes.call(randomUUID(),'0042'),null);
  assert.equal((await check()).revision,first.revision);
  const [temp]=reconcileMail([early],[],1100).created;
  await store.sync(owner,0,[{version:0,call:temp}]);
  await boxes.connect({owner,email:"driver@example.org"},"grant");
  const pending=(await boxes.claim()).find(r=>r.owner===owner);
  const route=mail('map','ICBC Call #0031::Pickup at Main::GPS: 49,-123::Tow to - Shop::Drop-off GPS: 50,-124',2000,{from:dispatch});
  route.threadId='separate-call';
  await boxes.finish(pending,boxes.credentials(pending),2100,[later,dispatchSource(route,'map')]);
  const mapped=await boxes.call(owner,"0031");
  assert.equal(mapped.pins.location.lat,49);
  assert.equal(mapped.pins.destination.lng,-124);
  assert.equal(mapped.pins.destination.messageId,"map");
  assert.equal(await boxes.call(randomUUID(),"0031"),null);
  assert.equal((await boxes.call(owner,temp.id)).dispatchNumber,"00045");
  assert.equal(await boxes.call(owner,"00045"),null);
});

test('a device with an old checkpoint backfills all pages and waits for the last batch to sync',async()=>{
  const vm=require('node:vm');
  const fs=require('node:fs');
  const storage=new Map([['gmailHistoryV1:op','123']]);
  const requests=[], batches=[];
  const noop=()=>{};
  const context=vm.createContext({
    document:{addEventListener:noop,createElement:()=>({setAttribute:noop}),querySelector:()=>({})},
    createElement:(_,options)=>options,renderInvoice:noop,renderJobs:noop,renderSnapshot:noop,
    selectCall:noop,persistState:noop,clearTimeout:noop,setTimeout:noop,
    localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},
    state:{jobs:[]},read:async(path,body)=>{
      if (path.startsWith('calls?')) {
        batches.push(body.changes.length);
        return {changes:body.changes,revision:batches.length};
      }
      requests.push(body);
      if (body.after) return {messages:[]};
      const start=Number(body.cursor || 0);
      return {messages:Array.from({length:20},(_,i)=>({...source,messageId:'email'+(start+i),
        data:{...source.data,id:String(start+i)}})),nextPageToken:start<40 ? String(start+20) : undefined};
    },
  });
  for (const file of ['account.js','history.js']) vm.runInContext(fs.readFileSync(file,'utf8'),context);
  await vm.runInContext("account.user={owner:'op'};api=read;const scan=scanOnOpen({append(){}});scan.start()",context);
  assert.deepEqual(requests.map(r=>r.after),[0,0,0]);
  assert.equal(storage.has('gmailHistoryV2:op'),false);
  assert.equal(context.state.jobs.length,60);
  await vm.runInContext('syncCalls()',context);
  assert.deepEqual(batches,[50,10]);
  assert.ok(Number(storage.get('gmailHistoryV2:op'))>123);
  await vm.runInContext('scan.start()',context);
  assert.ok(requests.at(-1).after>0);
  await vm.runInContext('scan.start(true)',context);
  assert.equal(requests.at(-1).after,0);
  assert.equal(context.state.jobs.length,60);
  context.localStorage.getItem=()=>{throw Error('Storage unavailable');};
  await vm.runInContext('scan.start(false,true)',context);
  assert.ok(requests.at(-1).after>0);
  assert.match(vm.runInContext('scan.progress',context),/Gmail checked/);
});

test('pickup variants and unit numbers import one call while combined dispatches stay excluded',()=>{
  for (const label of ['Pickup at','Pick-up location:','Pickup:','Pick up at']) {
    const body=text.replace('Pickup at North',label+' 12 6400 Main Road');
    const item=dispatchSource(mail('test',body,1000),'test');
    assert.equal(item.data.location,'12 6400 Main Road');
    assert.equal(reconcileMail([item],[],1000).created[0].id,'0042');
    assert.equal(dispatchSource(mail('two',body+'::'+text,1000),'two'),null);
  }
});

test('ICBC dispatches retain original email, leading zeros and vehicle when the owner is absent',()=>{
  for (const provider of ['ICBC','I.C.B.C.','Insurance Corporation of British Columbia']) {
    const body='123 0042 TOW::Vehicle Info:Example / VIN123::Pickup at Main::Bill to - '+provider;
    const source=dispatchSource(mail('icbc1',body,1000),'icbc1');
    const {created}=reconcileMail([source],[],1000);
    assert.equal(created[0].provider,'ICBC');
    assert.equal(created[0].id,'0042');
    assert.equal(created[0].status,'Received');
    assert.equal(created[0].originalFrom,from);
    assert.equal(created[0].vehicle,'Example');
    assert.equal(reconcileMail([source],created,1000).created.length,0);
  }
});

test('RCMP and Jon’s dispatches match the header or billing name, never a pickup landmark',()=>{
  for (const [name,provider] of [['RCMP','RCMP'],['R.C.M.P.','RCMP'],['Royal Canadian Mounted Police','RCMP'],
    ["Jon's Towing","Jon's"],['JON’S',"Jon's"],['JONS',"Jon's"]]) {
    for (const source of ['header','billing']) {
      const body='111 00042 TOW '+(source==='header'?name:'')+'::Vehicle Info:Test / VIN123::Pickup at Main::Bill to - '+(source==='billing'?name:'');
      const item=dispatchSource(mail('m',body,1000),'m');
      const [job]=reconcileMail([item],[],1000).created;
      assert.equal(job.provider,provider);
      assert.equal(job.id,'00042');
      assert.equal(job.originalFrom,from);
      assert.equal(job.status,'Received');
      assert.equal(reconcileMail([item],[job],1000).created.length,0);
    }
  }
  assert.equal(dispatchSource(mail('n',text.replace('North',"RCMP near Jon's"),1000),'n').data.provider,'Sykes');
});

test('police references import separately and replay respects corrected or cleared numbers',()=>{
  for (const provider of ['RCMP',"Jon's"]) {
    const body='111 009 TOW '+provider+'::RO Info:Test::Pickup at Main::Badge #: 0045::File No. 26-0012::Tow to - Garage';
    const item=dispatchSource(mail('case',body,1000),'case');
    const [job]=reconcileMail([item],[],1000).created;
    assert.equal(job.badgeNumber,'0045');
    assert.equal(job.fileNumber,'26-0012');
    assert.equal(item.data.access,'');
    job.badgeNumber='007';
    job.fileNumber='';
    job.corrections=[{label:'Badge #'},{label:'File #'}];
    assert.equal(reconcileMail([item],[job],1000).updated.length,0);
  }
});

test('sparse RCMP dispatches appear without an owner or vehicle and preserve the dispatch number',()=>{
  for (const [subject,body] of [
    ['New tow','111 00042 TOW RCMP::Pickup at North::File #26-002'],
    ['RCMP Call #00042','Location: 12 6400 Main Road\nBadge #003\nFile #26-002'],
    ['Police request','RCMP Call #00042\nScene location: North\nFile #26-002'],
    ['RCMP dispatch','111 00042 TOW::Pickup Address: North::File #26-002']
  ]) {
    const item=dispatchSource(mail('rc',body,1000,{subject}),'rc');
    const [job]=reconcileMail([item],[],1000).created;
    assert.equal(job.id,'00042');
    assert.equal(job.provider,'RCMP');
    assert.equal(job.fileNumber,'26-002');
    assert.equal(job.status,'Received');
    assert.equal(reconcileMail([item],[job],1000).created.length,0);
  }
  for (const body of ['File #00042\nLocation: Main','Call #001\nCall #002\nLocation: Main','Call #001']) {
    assert.equal(dispatchSource(mail('x',body,1000,{subject:'RCMP'}),'x'),null);
  }
});

test('single-number RCMP RC dispatch keeps the standalone file number separate from access notes',()=>{
  const body='000123        RCMP    RC::  0 :::RO Info::PHONE# ::Vehicle Info: Example Sedan /  / ::Pickup at N/B 100 MAIN RD::26-00123::Tow to -  ::Bill to -';
  const item=dispatchSource(mail('single',body,1000),'single');
  const [job]=reconcileMail([item],[],1000).created;
  assert.equal(job.id,'000123');
  assert.equal(job.provider,'RCMP');
  assert.equal(job.status,'Received');
  assert.equal(job.fileNumber,'26-00123');
  assert.equal(job.vehicle,'Example Sedan');
  assert.equal(job.location,'N/B 100 MAIN RD');
  for (const key of ['access','customer','phone','vin','destination','billTo']) assert.equal(item.data[key],'');
  assert.equal(reconcileMail([item],[job],1000).created.length,0);
  assert.equal(dispatchSource(mail('x',body,1000,{subject:'Call #999'}),'x'),null);
});

test('agency dispatches with a single call number, subject header or sparse HTML appear once',()=>{
  const cases=[
    ['RCMP','174036','Dispatch','174036        RCMP    RC::  0 :::RO Info::PHONE# ::Vehicle Info: Volkswagen Jetta /  / ::Pickup at N/B 5500 NO 2RDRICHMOND::26-31441::Tow to -  ::Bill to -'],
    ['ICBC','00124','Dispatch','00124 ICBC IC::0:::RO Info::PHONE# ::Pickup at Main::Tow to - ::Bill to -'],
    ['ICBC','00125','ICBC Call #00125','<div>Vehicle Info: Sedan / </div><div>Location: Main</div><div>Tow to - Garage</div>'],
    ['RCMP','00126','00126 RCMP RC','Vehicle Info: Truck::Pickup at Main'],
    ['ICBC','00127','123 00127 TOW ICBC','Pickup at Road'],
    ['ICBC','00128','00128 ICBC::Pickup at Road','Sent from dispatch'],
    ['ICBC','00129','ICBC Dispatch','Call #00129\nScene location: Main']
  ];
  for(const [provider,id,subject,body] of cases) {
    const message=mail(id,body,5000,{subject,from:dispatch});
    if(body.startsWith('<div>')) message.payload.mimeType='text/html';
    const item=dispatchSource(message,id);
    assert.ok(item,id);
    const [job]=reconcileMail([item],[],5100).created;
    assert.equal(job.id,id);
    assert.equal(job.provider,provider);
    assert.equal(job.originalFrom,dispatch);
    assert.equal(job.status,'Received');
    assert.deepEqual(reconcileMail([item],[job],5100).created,[]);
    if(id==='00125') assert.equal(job.location,'Main');
    if(id==='174036') assert.equal(job.fileNumber,'26-31441');
  }
  for (const body of ['Claim #123\nLocation: Main','File #123\nLocation: Main','Call #123','Call #123::Call #345::Pickup at Main'])
    assert.equal(dispatchSource(mail('x',body,5000,{subject:'ICBC'}),'x'),null);
});

test('incomplete calls import without a pickup or GPS, keep source and reject unrelated mail',()=>{
  for (const [body,provider,number] of [
    ['RCMP Call #0001','RCMP','0001'],
    ['ICBC Call #0002::GPS: not mapped','ICBC','0002'],
    ['123 0003 TOW SYKES::Pickup at N/A::Bill to - Sykes','Sykes','0003'],
    ['0004 RCMP RC::Pickup at ::Vehicle Info: Sedan','RCMP','0004'],
    ['Call #0005','Unassigned','0005'],
    ['ICBC dispatch','ICBC','TEMP-raw'],
    ['New dispatch','Unassigned','TEMP-raw']
  ]) {
    const item=dispatchSource(mail('raw',body,1000,{from:dispatch}),'raw');
    assert.ok(item,body);
    const [job]=reconcileMail([item],[],1000).created;
    assert.equal(job.id,number);
    assert.equal(job.provider,provider);
    assert.equal(job.originalFrom,dispatch);
    assert.equal(job.status,'Received');
    assert.ok(!job.location);
    assert.equal(reconcileMail([item],[job],1000).created.length,0);
  }
  for(const body of ['Please confirm pickup tomorrow','Thanks','Any GPS issues?','Call #12::Call #14'])
    assert.equal(dispatchSource(mail('m',body,1000,{from:dispatch}),'m'),null);
});

test('same-thread dispatch details fill missing fields without replacing operator edits',()=>{
  const item=(id,body,at)=>dispatchSource(mail(id,body,at,{from:dispatch}),id);
  const [job]=reconcileMail([item('one','Call #0005',1000)],[],1000).created;
  job.vehicle='Manual edit';
  const [updated]=reconcileMail([item('two','ICBC Call #0005::Vehicle Info: Sedan::GPS: 49.25,-123.1',2000)],[job],2000).updated;
  assert.equal(updated.vehicle,'Manual edit');
  assert.equal(updated.provider,'ICBC');
  assert.equal(updated.location,'49.25,-123.1');
  assert.deepEqual(updated.mailIds,['one','two']);
});

const partial=mail('tmp','ICBC dispatch::Vehicle Info: Example Sedan::Pickup at Main',1000,{from:dispatch});
const numbered=mail('new','ICBC Call #00045::Vehicle Info: Example Sedan::Pickup at Main::Tow to - Shop',2000,{from:dispatch});
const early=dispatchSource(partial,'tmp'), later=dispatchSource(numbered,'new');

test('numbered follow-up retains the temporary call, original reply source and work in progress',()=>{
  const {created:[initial]}=reconcileMail([early],[],1100);
  const active={...initial,status:'En route',events:[{at:1200,phase:'En route'}],notes:'Driver',draft:{ICBC:{km:3}}};
  const {created,updated:[linked]}=reconcileMail([later],[active],2100);
  assert.equal(created.length,0);
  assert.equal(linked.id,'TEMP-tmp');
  assert.equal(linked.originalMessageId,'tmp');
  assert.equal(linked.originalThreadId,'t1');
  assert.equal(linked.dispatchNumber,'00045');
  assert.equal(linked.destination,'Shop');
  for (const key of ['received','events','notes','draft','status']) assert.deepEqual(linked[key],active[key]);
  assert.deepEqual(linked.mailIds,['tmp','new']);
  assert.equal(messages(linked,{messages:[partial,numbered]}).length,2);
  assert.deepEqual(reconcileMail([later,early],[linked],2200),{created:[],updated:[]});
  const batch=reconcileMail([later,early],[],2100);
  assert.equal(batch.created.length,1);
  assert.equal(batch.created[0].dispatchNumber,'00045');
});

test('separate or ambiguous assignments never claim a temporary call',()=>{
  for (const change of [{threadId:'elsewhere'},{mailFrom:from},{received:90000000},
    {data:{...later.data,vehicle:'Van'}}]) {
    assert.equal(reconcileMail([early,{...later,...change}],[],2100).created.length,2);
  }
  const other={...later,messageId:'other',data:{...later.data,id:'46'}};
  assert.equal(reconcileMail([early,later,other],[],2100).created.length,3);
});

test('dispatch withdrawal requires review, preserves work and links the replacement once',()=>{
  const original={...job,status:'En route',events:[{phase:'En route',at:1500}],notes:'Saved',draft:{km:5}};
  const raw=mail('swap','Cancel call #0042\n174036 RCMP RC::Pickup at Main',2000,{from:dispatch});
  const swap=dispatchSource(raw,'swap');
  const {created,updated}=reconcileMail([swap],[original],2500);
  assert.equal(created[0].id,'174036');
  const [changed]=updated;
  assert.deepEqual(changed.dispatchChange,{kind:'Withdrawn',at:2000,replacement:'174036'});
  for(const key of ['status','events','draft','notes','originalFrom']) assert.deepEqual(changed[key],original[key]);
  assert.equal(messages(changed,{messages:[raw]}).length,1);
  changed.dispatchChange.decision='released';
  assert.deepEqual(reconcileMail([swap],[changed,...created],3000),{created:[],updated:[]});
  const again=dispatchSource(mail('again','Call #0042 re-dispatched',3100,{from:dispatch}),'again');
  assert.equal(reconcileMail([again],[changed],3200).updated[0].dispatchChange.kind,'Re-dispatched');
});

test('only explicit dispatch notices affect an existing current assignment',()=>{
  const notice=dispatchSource(mail('n','Call 0042 reassigned to another driver',2100,{from:dispatch}),'n');
  assert.equal(notice.change,'Reassigned');
  assert.equal(reconcileMail([notice],[],2200).created.length,0);
  for(const j of [{...job,status:'Completed'},{...job,mailAt:3000},{...job,invoiceStatus:'Paid'}])
    assert.equal(reconcileMail([notice],[j],3200).updated.length,0);
  for (const [body,sender] of [['Cancel call 0042',from],['Cancel call 0042?',dispatch],['Do not cancel call 0042',dispatch]])
    assert.equal(dispatchSource(mail('x',body,2000,{from:sender}),'x')?.change,undefined);
});

test('both map pins stay with their call and preserve readable addresses on replay',()=>{
  const item=(id,text,time)=>dispatchSource(mail(id,'ICBC Call #0031::'+text,time,{from:dispatch}),id);
  const first=item('start','Pickup at Main::Tow to - Garage',1000);
  const geo=item('gps','Pickup GPS: 49.25,-123.1\nDrop-off coordinates: 49.31, -123.22',2000);
  const [original]=reconcileMail([first],[],1100).created;
  const [updated]=reconcileMail([geo],[original],2200).updated;
  const [batch]=reconcileMail([geo,first],[],2200).created;
  for(const job of [updated,batch]) {
    assert.equal(job.location,'Main');
    assert.equal(job.destination,'Garage');
    assert.equal(job.pins.location.lat,49.25);
    assert.equal(job.pins.destination.lng,-123.22);
    assert.equal(job.pins.destination.messageId,'gps');
    assert.equal(job.originalMessageId,'start');
    assert.deepEqual(reconcileMail([geo,first],[job],2300).updated,[]);
  }
  const corrected={...original,location:'New street',corrections:[{label:'Pickup'}]};
  assert.equal(reconcileMail([geo],[corrected],2300).updated[0].pins.location,undefined);
  const invalid=item('bad','Pickup at Main::GPS: 91,-123::Tow to GPS: 0,0',3000);
  assert.equal(invalid.data.pins,undefined);
  assert.equal(invalid.data.location,'Main');
  assert.equal(invalid.data.destination,'');
});

test('a revised GPS-only stop moves the displayed coordinate and pin together',()=>{
  const item=(id,lat,time)=>dispatchSource(mail(id,'ICBC Call #0051::GPS: '+lat+',-123',time,{from:dispatch}),id);
  const first=item('old',49,1000), next=item('new',50,2000);
  const [job]=reconcileMail([first],[],1100).created;
  const [updated]=reconcileMail([next],[job],2200).updated;
  assert.equal(updated.location,'50,-123');
  assert.equal(updated.pins.location.address,updated.location);
  assert.deepEqual(reconcileMail([first],[updated],2300).updated,[]);
});

test('DD agency dispatch imports once despite repeated RCMP, empty fields and a sent confirmation',()=>{
  const body='123456     RCMP    RCMP:: 0 :::RO Info::PHONE# ::Vehicle Info: / / / / ::Pickup at HWY 91 E/B ON RAMP KNIGHT STRICHMOND::RFID 00123456::Tow to - ::Bill to -';
  const options={subject:'DD_123456',from:'dd@example.org'};
  const item=dispatchSource(mail('dd',body,1000,options),'dd');
  const result=reconcileMail([item],[],1100);
  const [call]=result.created;
  assert.equal(call.id,'123456');
  assert.equal(call.provider,'RCMP');
  assert.equal(call.location,'HWY 91 E/B ON RAMP KNIGHT STRICHMOND');
  assert.equal(call.rfid,'00123456');
  assert.equal(call.originalFrom,options.from);
  assert.equal(call.status,'Received');
  for (const key of ['fileNumber','access','vehicle','destination','customer','phone']) assert.ok(!call[key]);
  assert.deepEqual(reconcileMail([item],[call],1200),{created:[],updated:[]});
  assert.equal(dispatchSource(mail('sent','Confirmed!',1200,{...options,labels:['SENT']}),'sent'),null);
  assert.equal(dispatchSource(mail('other','Thanks',1200,options),'other'),null);
  assert.equal(dispatchSource(mail('bad',body,1200,{...options,subject:'DD_999999'}),'bad'),null);
  const sparse=dispatchSource(mail('sparse','RCMP::Pickup at Main',1000,options),'sparse');
  assert.equal(sparse.data.id,'123456');
});

test('DD lookup preserves leading zeros and limits Gmail search to a validated number',()=>{
  const {dispatchLookupNumber,dispatchLookupQuery}=require('./gmail');
  for(const value of ['DD_0042','Re: dd_0042','#0042',' 0042 ']) assert.equal(dispatchLookupNumber(value),'0042');
  for(const value of ['DD_0042 OR other','DD_','42-43']) {
    assert.equal(dispatchLookupNumber(value),'');
    assert.throws(()=>dispatchLookupQuery(value));
  }
});

test('DD mail recovers an HTML alternative without treating a reply or attachment as a call',()=>{
  const raw=mail('html','View this message in HTML',1000,{subject:'DD_0042'});
  const html={mimeType:'text/html',body:{data:Buffer.from('<p>RCMP::Vehicle Info: / /::Pickup at North::Tow to -</p>').toString('base64url')}};
  raw.payload={headers:raw.payload.headers,mimeType:'multipart/alternative',parts:[raw.payload,html]};
  const result=dispatchSource(raw,'html');
  assert.equal(result.data.id,'0042');
  assert.equal(result.data.location,'North');
  html.filename='file.html';
  assert.equal(dispatchSource(raw,'html'),null);
  delete html.filename;
  raw.labelIds=['SENT'];
  assert.equal(dispatchSource(raw,'html'),null);
  const sparse=dispatchSource(mail('sparse','RO Info::Vehicle Info: Sedan::Tow to -',1000,{subject:'DD_0042'}),'sparse');
  assert.equal(sparse.data.provider,'Unassigned');
  assert.equal(sparse.data.id,'0042');
});

test('a Tonks invoice reference is distinct from the explicit call on a sent reply',()=>{
  const sent=body=>mail('reply',body,2000,{labels:['SENT'],to:from,from:'op@example.org'});
  const update='Tonks Towing · Call 0042\nService completed\nTonks invoice #8765';
  const linked=body=>messages(job,{messages:[mail('a',text,1000),sent(body)]}).map(m=>m.id);
  assert.deepEqual(linked(update),['a','reply']);
  assert.deepEqual(linked(update+'\nCall 0043'),['a']);
  assert.deepEqual(linked(update.replace('0042','0043')),['a']);
});
