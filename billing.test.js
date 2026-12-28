const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function app() {
  const context = vm.createContext({window:{addEventListener() {}}, document: {addEventListener() {}}, atob, btoa, TextDecoder, TextEncoder});
  for (const file of ['rates.js','calls.js','record.js','main.js','gmail.js'])
    vm.runInContext(fs.readFileSync(file,'utf8'), context);
  return code => vm.runInContext(code, context);
}

test('Schedule A tow, two extra km and recovery', () => {
  const run = app();
  run(`state.selection.BCAA = {};
    for (const i of [0,2,15]) {
      const r = defaultRates.BCAA[i];
      state.selection.BCAA[r.key] = {include:true, qty:i===2 ? 2 : 1};
    }`);
  assert.equal(run('calculateTotal().total'), 78.80);
});

test('travel, included time, interrupted recovery and partial quarters', () => {
  const run = app();
  run(`const job = {};
    recordPhase(job,'En route',0);
    recordPhase(job,'Recovery',10*minute);
    recordPhase(job,'Standby',45*minute);
    recordPhase(job,'Recovery',50*minute);`);
  assert.equal(run('measure(job,60*minute).travel'),600000);
  assert.equal(run("timedQuantity('bcRecovery',measure(job,60*minute-1))"),0);
  run("recordPhase(job,'Stop',60*minute)");
  assert.equal(run("timedQuantity('bcRecovery',measure(job))"),1);
  assert.equal(run("timedQuantity('pdgStandby',measure(job))"),5);
  assert.equal(run("timedQuantity('pdgRecovery',measure(job))"),25);
  assert.equal(run("timedQuantity('sykesTime',measure(job))"),35/60);
});

test('PDG standby counts only the intersection after minute 15', () => {
  const run = app();
  run("const j={};recordPhase(j,'On scene',0);recordPhase(j,'Standby',10*minute)");
  assert.equal(run("timedQuantity('pdgStandby',measure(j,15*minute))"),0);
  assert.equal(run("timedQuantity('pdgStandby',measure(j,17*minute))"),2);
});

test('dispatch fields preserve leading zeros and separate single-colon phone', () => {
  const run = app();
  const row = run(`parseDispatch('<[123456 001234 TOW SYKES:: 0 :::RO Info:Test W:PHONE# 5555555555::Vehicle Info:2023 Example / VIN123::Pickup at Main St::Parking Lot::Tow to - Shop::Bill to - Sykes Canada]>')`);
  assert.deepEqual({...row}, {id:'001234',reference:'123456 TOW SYKES',provider:'Sykes',
    customer:'Test W',phone:'5555555555',vehicle:'2023 Example',vin:'VIN123',location:'Main St',
    access:'Parking Lot',destination:'Shop',billTo:'Sykes Canada'});
  assert.throws(() => run("parseDispatch('unrelated')"));
});

test('email updates preserve assignment, original receipt, timing, optional fields and charges', () => {
  const run = app();
  run(`const jobs = [];
    const data = {id:'001', provider:'Sykes', location:'A', vin:'VIN', phone:'555'};
    const job = saveDispatch(jobs, data, {messageId:'m1',received:10});
    Object.assign(job, {assignedDriver:'T1', events:[{phase:'Standby',at:20}], revenue:{total:60}});
    saveDispatch(jobs, {...data,location:'B',phone:''}, {messageId:'m2', received:30});`);
  assert.equal(run('jobs.length'),1);
  assert.equal(run('job.location'), 'B');
  assert.equal(run('job.phone'), '555');
  assert.equal(run('job.received'),10);
  assert.equal(run('job.assignedDriver'),'T1');
  assert.equal(run('job.events[0].at'),20);
  assert.equal(run('job.revenue.total'),60);
  assert.throws(() => run("saveDispatch(jobs,data,{messageId:'m1',received:40})"), /Already imported/);
  assert.throws(() => run("saveDispatch(jobs,data,{messageId:'other',received:29})"), /Older/);
  assert.equal(run('job.location'),'B');
});

test('dispatch matching rejects conflicts and preserves distinct leading zeros', () => {
  const run = app();
  run("const jobs = [{id:'001', provider:'Sykes', vin:'VIN'}]; const data = {...jobs[0]}");
  assert.throws(() => run("saveDispatch(jobs,{...data,provider:'PDG'})"), /Provider/);
  assert.throws(() => run("saveDispatch(jobs,{...data,vin:'OTHER'})"), /VIN/);
  assert.throws(() => run("saveDispatch(jobs,{...data,id:'1'},{messageId:'m3',data})"), /changed/);
  run("saveDispatch(jobs,{...data,id:'1'})");
  assert.equal(run('jobs.length'),2);
  assert.throws(() => run("parseDispatch('123 001 TOW SYKES::Pickup at A::123 002 TOW SYKES::Pickup at B')"), /Multiple/);
});

test('saved invoice retains original details and ignores internal messages', () => {
  const run = app();
  run(`const job = {id:'007',provider:'BCAA',customer:'Test',location:'Yard'};
    const lines = [{label:'Tow',subtotal:53.58}];
    job.revenue = {details:invoiceDetailsFor(job),lines,times:callRows(job)};
    job.messages = [{text:'Gate code'}];`);
  assert.equal(run("invoiceChanged(job,lines)"),false);
  assert.equal(run("'messages' in job.revenue.details"),false);
  assert.equal(run("invoiceChanged(job,[])"),true);
  run("job.location='New pickup'");
  assert.equal(run("invoiceChanged(job,lines)"),true);
  assert.equal(run("job.revenue.details.location"),'Yard');
});

test('draft charges stay separate for two calls from one provider', () => {
  const run = app();
  run(`document.querySelector=()=>null;
    document.querySelectorAll=()=>[];
    state.jobs = [{id:'1',provider:'BCAA'}, {id:'2',provider:'BCAA'}];
    selectCall('1');
    state.selection.BCAA = {[defaultRates.BCAA[0].key]:{include:true}};
    selectCall('2');`);
  assert.equal(run('calculateTotal().total'),0);
  run("selectCall('1')");
  assert.equal(run('calculateTotal().total'),53.58);
});

test('legacy calls remain billable and finishing a call leaves the fleet unchanged', () => {
  const run = app();
  run(`const original = {
    jobs:[{id:'007',status:'Dispatched',provider:'BCAA',assignedDriver:'T1',
      revenue:{total:53.58,lines:[],details:{id:'007',provider:'BCAA',assignedDriver:'T1'}}},
      {id:'008',status:'Awaiting dispatch'}],
    fleet:[{id:'T1',status:'dispatched',location:'Yard'}]
  };
  const localStorage = {getItem:()=>JSON.stringify(original),setItem(){}};
  document.querySelector=()=>null;
  document.querySelectorAll=()=>[];
  document.dispatchEvent=()=>{};
  class Event {}
  hydrateState();`);
  assert.equal(run('state.jobs.every(j=>j.status==="Received")'),true);
  assert.equal(run('getInvoiceJob().revenue.total'),53.58);
  assert.equal(run('state.fleet[0].status'),'in_use');
  run("advanceJob('007','En route'); advanceJob('007','Delivered')");
  assert.equal(run('getInvoiceJob().status'),'Delivered');
  assert.equal(run('state.fleet[0].status'),'in_use');
  assert.equal(run('state.fleet[0].location'),'Yard');
});

test('invoice uses first From address, refuses ambiguous senders and preserves it on updates',()=>{
  const run=app();
  run(`const jobs=[];
    const data={id:'007',provider:'Sykes'};
    const job=saveDispatch(jobs,data,{messageId:'1',received:1,mailFrom:'"Smith, Sam" <sender@example.org>'});
    saveDispatch(jobs,data,{messageId:'2',received:2,mailFrom:'later@example.org'});`);
  assert.equal(run('invoiceRecipient(job)'),'sender@example.org');
  for (const mailFrom of ['a@example.org, b@example.org','a@example.org\r\nBcc: b@example.org','invalid',''])
    assert.equal(run('invoiceRecipient({mailFrom:'+JSON.stringify(mailFrom)+'})'),'');
  assert.equal(run('invoiceRecipient({mailIds:["1","2"],mailFrom:"later@example.org"})'),'');
});

test('invoice body uses saved provider rates and leaves internal notes out',()=>{
  const run=app();
  run(`state.provider='Sykes';
    state.selection.Sykes={'Tow or recovery up to 15 min':{include:true,qty:1}};
    const job={id:'007',provider:'Sykes',status:'Received',notes:'Private',customer:'Test'};
    job.revenue={...calculateTotal(),details:invoiceDetailsFor(job),times:[]};`);
  assert.equal(run('completedCall(job)'),false);
  assert.equal(run("job.status='Delivered';completedCall(job)"),true);
  assert.match(run('invoiceText(job)'),/Total CAD · \$60.00/);
  assert.doesNotMatch(run('invoiceText(job)'),/Private/);
});

test('same sender, distinct calls reply to the exact original message and thread',async()=>{
  const run=app();
  const prepare=run('callReply');
  const sender='team@example.org';
  for (const id of ['007','008']) {
    const job={id,provider:'Sykes',mailIds:['first'+id,'later'],messageId:'later',originalFrom:sender};
    const data=Buffer.from('123 '+id+' TOW SYKES::RO Info:Test::Pickup at Main').toString('base64url');
    const headers=[
      {name:'From',value:sender},{name:'Reply-To',value:'call'+id+'@example.org'},
      {name:'Subject',value:'Tow '+id},{name:'Message-ID',value:'<message'+id+'@example.org>'},
      {name:'References',value:'<ancestor@example.org>'},
    ];
    const mail={id:'first'+id,threadId:'thread'+id,payload:{mimeType:'text/plain',headers,body:{data}}};
    const reply=await prepare(job,async path=>{
      assert.equal(path,'messages/first'+id+'?format=full');
      return mail;
    },'Invoice');
    assert.equal(reply.payload.threadId,'thread'+id);
    assert.equal(reply.subject,'Tow '+id);
    const raw=Buffer.from(reply.payload.raw,'base64url').toString();
    assert.ok(raw.includes('To: call'+id+'@example.org\r\n'));
    assert.ok(raw.includes('In-Reply-To: <message'+id+'@example.org>'));
    assert.ok(raw.includes('References: <ancestor@example.org>\r\n <message'+id+'@example.org>'));
    await assert.rejects(prepare({...job,id:'009'},async()=>mail,'Invoice'));
    await assert.rejects(prepare(job,async()=>({...mail,threadId:null}),'Invoice'));
    headers[1].value='test@example.org\r\nBcc: another@example.org';
    await assert.rejects(prepare(job,async()=>mail,'Invoice'));
    headers.splice(1,1);
    assert.equal((await prepare(job,async()=>mail,'Invoice')).to,sender);
    headers.splice(2,1);
    await assert.rejects(prepare(job,async()=>mail,'Invoice'));
  }
});

test('call history separates imports, completed work and paid or invoiced work',()=>{
  const run=app();
  assert.equal(run("callGroup({status:'Received'})"),'Active');
  assert.equal(run("callGroup({status:'Historical'})"),'Imported');
  assert.equal(run("callGroup({status:'Delivered'})"),'Completed');
  for (const invoiceStatus of ['Paid','Invoiced'])
    assert.equal(run("callGroup({status:'Delivered',invoiceStatus:'"+invoiceStatus+"'})"),'Invoiced');
});

test('time corrections preserve saved invoices and invalidate copied charges',()=>{
  const run=app();
  run(`const job={received:10,events:[{phase:'En route',at:20},{phase:'Stop',at:50}],
    provider:'Sykes',draft:{Sykes:{manual:{qty:2},timer:{include:true,qty:3,fromClock:true}}},
    revenue:{lines:[],total:100}};`);
  assert.throws(()=>run('correctTimes(job,[10,60,50],100)'));
  assert.throws(()=>run('correctTimes(job,[10,20,120],100)'));
  assert.equal(run('job.events[0].at'),20);
  assert.equal(run('correctTimes(job,[10,30,50],100)'),true);
  assert.equal(run('job.draft.Sykes.manual.qty'),2);
  assert.equal(run('job.draft.Sykes.timer.include'),false);
  assert.equal(run('job.revenue.total'),100);
  assert.equal(run('invoiceChanged(job,[])'),true);
  assert.equal(run('job.corrections.length'),1);
});

test('dispatch mailbox only includes exact incoming sender and outgoing recipient',()=>{
  const run=app();
  run(fs.readFileSync('dispatch-mail.js','utf8'));
  const parse=run('dispatchMessage');
  const address='Dispatch@rustystowingltd.com';
  const mail=(name,value,label)=>parse({labelIds:[label],payload:{headers:[{name,value}]}});
  assert.equal(mail('From','Office <'+address+'>','INBOX').direction,'Received');
  assert.equal(mail('To',address.toUpperCase(),'SENT').direction,'Sent');
  assert.equal(mail('From',address+'.example','INBOX'),null);
  assert.equal(mail('From',address+' <other@example.com>','INBOX'),null);
  assert.equal(mail('To',address,'DRAFT'),null);
  assert.equal(mail('To',address,'INBOX'),null);
});

test('the first navigation stop follows the tow and never substitutes pickup for a missing destination',()=>{
  const run=app();
  run("const tow={status:'Received',location:'A',destination:'B'}");
  assert.equal(run('routeStops(tow)[0][1]'),'A');
  run("tow.status='Vehicle picked up'");
  assert.equal(run('routeStops(tow)[0][1]'),'B');
  run('delete tow.destination');
  assert.equal(run('routeStops(tow)[0][1]'),undefined);
  assert.equal(run('routeStops(tow)[1][1]'),'A');
});

test('driver dashboard prioritizes live work, then pickups, then unfinished billing',()=>{
  const run=app();
  run(fs.readFileSync('home.js','utf8'));
  run(`const older={id:'a',received:1,events:[{phase:'Standby',at:1000}]};
    const live={id:'b',received:2,events:[{phase:'Recovery',at:2000}]};
    const pickup={id:'c',status:'Received',received:3};
    const bill={id:'d',status:'Delivered',invoiceStatus:'Draft',received:4};
    const done={id:'e',status:'Delivered',invoiceStatus:'Paid',received:5};
    const imported={id:'f',status:'Historical',received:6};
    const jobs=[older,live,pickup,bill,done,imported];`);
  assert.equal(run('driverQueue(jobs).focus.id'),'b');
  assert.equal(run('driverQueue(jobs).ordered.map(j=>j.id).join("")'),'fedcba');
  assert.equal(run('jobs[0].id'),'a');
  run("recordPhase(live,'Stop',3000)");
  assert.equal(run('driverQueue(jobs).focus.id'),'a');
  run("recordPhase(older,'Stop',4000)");
  assert.equal(run('driverQueue(jobs).focus.id'),'c');
  assert.equal(run('driverQueue([bill,done,imported]).focus.id'),'d');
  assert.equal(run('driverQueue([done,imported]).focus'),undefined);
  assert.equal(run('driverQueue([]).focus'),undefined);
});

test('current interval restarts independently of accumulated standby and never goes negative',()=>{
  const run=app();
  run(`const job={status:'On scene'};
    recordPhase(job,'Standby',0);
    recordPhase(job,'On scene',5*minute);
    recordPhase(job,'Standby',7*minute);
    const timer={dataset:{started:String(currentInterval(job).at)}};`);
  run('updateInterval(timer,8*minute)');
  assert.equal(run('timer.textContent'),'00:01:00');
  assert.equal(run('callRows(job,8*minute)[3][1]'),'00:06:00');
  run('updateInterval(timer,6*minute)');
  assert.equal(run('timer.textContent'),'00:00:00');
  run("recordPhase(job,'Stop',9*minute)");
  assert.equal(run('currentInterval(job)'),null);
  assert.equal(run('currentInterval(null)'),null);
});

test('invoice review distinguishes a saved draft, manual status, sent version and later edits',()=>{
  const run=app();
  run(`const job={id:'01',customer:'Example',status:'On scene',events:[]};
    const lines=[{label:'Tow',qty:1,subtotal:60}];
    recordPhase(job,'On scene',0);`);
  assert.equal(run('invoiceProgress(job,lines).next'),'call');
  run("job.status='Delivered'");
  assert.equal(run('invoiceProgress(job,lines).next'),'call');
  run("recordPhase(job,'Stop',minute)");
  assert.equal(run('invoiceProgress(job,[]).next'),'billing');
  assert.equal(run('invoiceProgress(job,lines).next'),'save');
  run("job.revenue={details:invoiceDetailsFor(job),lines,times:callRows(job),total:60}; job.invoiceStatus='Invoiced'");
  assert.equal(run('invoiceProgress(job,lines).next'),'review');
  run("job.invoiceSent={at:123,to:'reply@example.org'}");
  assert.equal(run('invoiceProgress(job,lines).next'),'sent');
  run("job.customer='Correction'");
  assert.deepEqual({...run('invoiceProgress(job,lines)')},{complete:true,saved:false,sent:false,next:'save'});
  assert.equal(run("invoiceProgress({status:'Historical'},lines).next"),'save');
});

test('pickup ends scene billing and roadside completion needs no drop-off',()=>{
  const run=app();
  run(`const tow={status:'On scene'};
    recordPhase(tow,'On scene',0);
    recordPhase(tow,'Vehicle picked up',5*minute);
    recordPhase(tow,'Stop',35*minute);`);
  assert.equal(run('measure(tow).scene'),300000);
  assert.equal(run("completedCall({status:'Vehicle picked up'})"),false);
  assert.equal(run("completedCall({status:'Completed'})"),true);
});

test('shift review uses each separate draft and excludes sent, historical and unpaid active work',()=>{
  const run=app();
  run(`const service={status:'Completed',id:'123',shiftPending:true,provider:'Sykes',events:[{phase:'Stop',at:10}],
    mailFrom:'sender@example.org',messageId:'source',draft:{Sykes:{Service:{include:true,qty:1}}}};
    service.revenue=calculateTotal('Sykes',service.draft);
    const tow={...service,status:'Delivered',id:'124',draft:{Sykes:{[defaultRates.Sykes[0].key]:{include:true,qty:1}}}};
    tow.revenue=calculateTotal('Sykes',tow.draft);`);
  assert.equal(run("shiftRows([service,tow]).map(row=>row.total).join()"),'52,60');
  assert.equal(run("shiftRows([service,tow]).every(row=>!row.problem)"),true);
  assert.equal(run("shiftRows([{...service,invoiceSent:{}},{...service,status:'Historical',shiftPending:false},{...tow,status:'On scene'}]).length"),0);
  assert.ok(run("shiftRows([{...service,draft:{}}])[0].problem"));
});

test('odometer readings and dispatch attachment are independent of charges',()=>{
  const run=app();
  run(fs.readFileSync('photos.js','utf8'));
  assert.equal(run('drivenKm(120.4,134.7)'),14.3);
  assert.equal(run('drivenKm(null,20)'),null);
  assert.equal(run('drivenKm(21,20)'),null);
  const raw=Buffer.from(run("odometerEmail({id:'0042',mileage:{start:5,end:12}},'YWJj')"),'base64url').toString();
  assert.match(raw,/^To: dispatch@rustystowingltd.com\r\nSubject: Call #0042/);
  assert.match(raw,/filename="odometer-0042.jpg"/);
  assert.match(raw,/\r\nYWJj\r\n--fleet_odo--/);
  assert.equal(run('rateGroup(defaultRates.BCAA[2])'),'Distance');
});

test('internal payment references stay out of customer invoices',()=>{
  const run=app();
  run(`const job={id:'42',provider:'Sykes',payment:{
    invoiceNumber:'T00123',type:'Mastercard',slip:'00456',authorization:'AB0012'
  }};
  job.revenue={details:invoiceDetailsFor(job),lines:[],total:0};`);
  assert.match(run('invoiceText(job)'),/Tonks invoice #T00123/);
  assert.doesNotMatch(run('JSON.stringify(job.revenue.details)+invoiceText(job)'),/Mastercard|00456|AB0012/);
});

test('shift breakdown counts ready invoices once and flags repeated references across pending calls',()=>{
  const run=app();
  run(`const summary=paymentSummary([
    {job:{id:'1',payment:{type:'Visa',invoiceNumber:'T01'}},total:10.10},
    {job:{id:'2',payment:{type:'Visa'}},total:20.20},
    {job:{id:'3'},total:32},
    {job:{id:'4',payment:{type:'Cash',invoiceNumber:' t01 '}},total:41,problem:'Review'}
  ])`);
  assert.equal(run('JSON.stringify([...summary.groups])'), JSON.stringify([
    ['Visa',{count:2,cents:3030}],['Unspecified',{count:1,cents:3200}]
  ]));
  assert.equal(run('[...summary.duplicates].join()'),'1,4');
});

test('hourly selections bill half hours at the provider rate',()=>{
  const run=app();
  for (const qty of [0.5,1.5]) {
    assert.equal(run(`calculateTotal('Sykes',{Sykes:{sykesTime:{include:true,qty:${qty}}}}).total`),85*qty);
  }
});

test('hour controls support half and whole hours and correct older fractional drafts',()=>{
  const run=app();
  assert.equal(run('nextHourlyQuantity(0,-0.5)'),0);
  assert.equal(run('nextHourlyQuantity(0.5,1)'),1.5);
  assert.equal(run('nextHourlyQuantity(35/60,-0.5)'),0.5);
  assert.equal(run('nextHourlyQuantity(35/60,0.5)'),1);
});

test('hourly timer offers adjacent billing choices without altering measured time',()=>{
  const run=app();
  run("const choices=m=>[false,true].map(up=>timerChoice({timer:'sykesTime',type:'per_hour'},{standby:m*minute,recovery:0},up)).filter(Boolean).join()");
  assert.equal(run('choices(35)'),'0.5,1');
  assert.equal(run('choices(30)'),'0.5');
  assert.equal(run('choices(1)'),'0.5');
  assert.equal(run('choices(90)'),'1.5');
});

test('BCAA recovery and additional tandem hours retain 15-minute invoice units',()=>{
  const run=app();
  run("const timed=defaultRates.BCAA.filter(r=>r.unitsPerHour)");
  assert.equal(run("timed.map(r=>rateGroup(r)).join()"),'Time,Time');
  assert.equal(run("timed.map(r=>calculateTotal('BCAA',{BCAA:{[r.key]:{include:true,qty:2.5*r.unitsPerHour}}}).total).join()"),'194.6,500');
});

test('tow service ends at pickup and completion is recorded at delivery',()=>{
  const run=app();
  run(`const job={status:'Delivered'};
    ['En route','On scene','Standby','Recovery','On scene','Vehicle picked up','Stop']
      .forEach((phase,i)=>recordPhase(job,phase,(i+1)*minute));
    const rows=serviceMilestones(job);`);
  assert.equal(run('rows.map(r=>r[0]).join("|")'),'En route|On location · Service started|Service ended|Vehicle picked up|Call completed');
  assert.equal(run('rows[2][1]===rows[3][1] && rows[3][1]!==rows[4][1]'),true);
  assert.equal(run('measure(job).scene'),240000);
});

test('ending service does not complete the call or bill the closeout delay',()=>{
  const run=app();
  run(`const job={status:'On scene',events:[{phase:'On scene',at:minute},{phase:'Stop',at:5*minute}]}`);
  assert.equal(run('serviceMilestones(job).at(-1)[0]'),'Service ended');
  run("job.status='Completed'; job.events.push({phase:'Stop',at:10*minute})");
  assert.equal(run('serviceMilestones(job).at(-1)[0]'),'Call completed');
  assert.equal(run('measure(job).scene'),240000);
  assert.equal(run('serviceMilestones({status:"Historical"}).length'),0);
});

test('BCAA standard draft combines verified distance and eligible recovery idempotently',()=>{
  const run=app();
  run(`const job={provider:'BCAA',billingMode:'standard',billingKm:17,status:'Delivered',
    events:[{phase:'On scene',at:0},{phase:'Recovery',at:30*minute},{phase:'Vehicle picked up',at:75*minute},{phase:'Stop',at:90*minute}]};
    const total=()=>calculateTotal(job.provider,job.draft).total;
    refreshAutoCharges(job); refreshAutoCharges(job);`);
  assert.equal(run('total()'),146.52);
  assert.equal(run('job.draft.BCAA.bcRecovery.qty'),3);
  assert.equal(run("job.billingKm=4;refreshAutoCharges(job);total()"),111.96);
  assert.equal(run("job.events[2].at-=minute;refreshAutoCharges(job);total()"),92.5);
});

test('manual price, quantity and excluded rates survive recalculation and stay call-specific',()=>{
  const run=app();
  run(`const job={id:'A',provider:'PDG',billingMode:'standard',billingKm:9,status:'Delivered',
      events:[{phase:'On scene',at:0},{phase:'Standby',at:10*minute},{phase:'Stop',at:25*minute}]};
    refreshAutoCharges(job);
    state.jobs=[job]; state.invoiceJobId='A'; state.selection=job.draft;
    document.querySelectorAll=()=>[]; persistState=()=>{};
    const total=()=>calculateTotal(job.provider,job.draft).total;`);
  assert.equal(run('total()'),97.4);
  run(`setSelection('PDG','pdgStandby',{qty:5,overridePrice:2});
    setSelection('PDG','Km after 3',{qty:0,include:false});
    job.billingKm=15;job.events[2].at=30*minute;refreshAutoCharges(job)`);
  assert.equal(run('total()'),77.5);
  assert.equal(run('state.rates.PDG.find(r=>r.key==="pdgStandby").amount'),1.25);
  assert.equal(run('delete job.draft.PDG.pdgStandby;refreshAutoCharges(job);total()'),86.25);
});

test('time billing respects eligibility, half hours, vehicle class and manual mode',()=>{
  const run=app();
  run(`const job={provider:'Sykes',status:'Completed',events:[{phase:'On scene',at:0},
    {phase:'Recovery',at:0},{phase:'Stop',at:50*minute}]};
    const total=()=>{refreshAutoCharges(job);return calculateTotal(job.provider,job.draft).total};`);
  assert.equal(run('total()'),0);
  assert.equal(run('job.winchConfirmed=true;total()'),42.5);
  assert.equal(run("job.provider='AXA';total()"),0);
  assert.equal(run("job.billingMode='standard';total()"),110.5);
  assert.equal(run("job.provider='PDG';job.billingMode='manual';total()"),0);
  assert.equal(run("job.status='Historical';job.billingMode='standard';total()"),0);
});

test('automatic service and mileage use standard sheet keys, leaving old invoices untouched',()=>{
  const run=app();
  assert.equal(run(`Object.entries(standardBilling).every(([provider,rule])=>rule.slice(0,3).every(key=>!key || state.rates[provider].some(r=>r.key===key)))`),true);
  run("const old={provider:'BCAA',status:'Delivered',revenue:{total:77},draft:{}};refreshAutoCharges(old)");
  assert.equal(run("JSON.stringify(old.draft)"),'{}');
});

test('My calls prioritizes service in progress, then newest pickup, with recent history as fallback',()=>{
  const run=app();
  run(`const calls=[
    {id:'new',received:20,status:'Received'},
    {id:'old',received:10,status:'On scene',events:[{phase:'Stop',at:15}]},
    {id:'history',received:30,status:'Historical'}]`);
  assert.equal(run('preferredCall(calls).id'),'old');
  assert.equal(run("calls[1].status='Completed';preferredCall(calls).id"),'new');
  assert.equal(run("preferredCall([calls[2]]).id"),'history');
  assert.equal(run('preferredCall([])'),undefined);
});

test('photo email keeps vehicle, call and exact versions together and isolates odometer',()=>{
  const run=app();
  run(fs.readFileSync('photos.js','utf8'));
  run(`const call={id:'007',vehicle:'2023 BMW X1',provider:'Sykes',location:'Main St',destination:'Shop',
    originalFrom:'external@example.org',payment:{authorization:'PRIVATE'},photosSent:{vin:{version:'a'}}};
    const files=[{slot:'vin',image:'YWJj'},{slot:'keys',image:'ZGVm'}]`);
  const raw=Buffer.from(run('dispatchEmail(call,files)'),'base64url').toString();
  assert.match(raw,/^To: dispatch@rustystowingltd.com\r\nSubject: Call #007 - 2023 BMW X1 - Vehicle photos/);
  assert.match(raw,/vin-007.jpg/);
  assert.match(raw,/keys-007.jpg/);
  const body=Buffer.from(raw.split('base64\r\n\r\n')[1].split('--fleet_vehicle')[0],'base64').toString();
  assert.match(body,/Pickup: Main St/);
  assert.match(body,/Destination: Shop/);
  assert.doesNotMatch(body+raw,/external@example.org|PRIVATE/);
  assert.throws(()=>run("dispatchEmail(call,[...files,{slot:'odometer',image:'YWJj'}])"));
  assert.equal(run("photoSent(call,{slot:'vin',version:'a'})"),true);
  assert.equal(run("photoSent(call,{slot:'vin',version:'b'})"),false);
});

test('automatic service progress uses the sender, suppresses repeats and leaves denied sends retryable',async()=>{
  const run=app();
  run(fs.readFileSync('call-mail.js','utf8'));
  run(`
    const account={user:{email:'driver@example.org',owner:'driver'}};
    const job={id:'007',provider:'Sykes',mailIds:['first','later'],originalFrom:'team@example.org',
      payment:{invoiceNumber:'00123',slip:'SLIP456',authorization:'AUTH123'},
      status:'On scene',events:[{phase:'On scene',at:1000}]};
    state.jobs=[job];
    document.querySelector=()=>null;
    drawClock=()=>{};
    persistState=()=>{};
    const sent=[];
    let deny=true;
    const google=window.google={accounts:{oauth2:{initTokenClient:opts=>({
      requestAccessToken:()=>deny?opts.error_callback():opts.callback({scope:opts.scope,access_token:'mock',expires_in:3600})
    })}}};
    const fetch=async (url,opts)=>{
      if (url.endsWith('profile')) return {ok:true,json:()=>({emailAddress:account.user.email})};
      if (url.endsWith('messages/send')) {
        sent.push(JSON.parse(opts.body));
        return {ok:true,json:()=>({id:'sent'+sent.length})};
      }
      return {ok:true,json:()=>({id:'first',threadId:'original',payload:{mimeType:'text/plain',
        body:{data:btoa('123 007 TOW SYKES::RO Info:Test::Pickup at Main')},
        headers:[{name:'From',value:job.originalFrom},{name:'Reply-To',value:'other@example.org'},
          {name:'Message-ID',value:'<first@example.org>'}]}})};
    };
  `);
  run(`const next={id:'002',status:'Received',originalFrom:'next@example.org'};
    state.jobs.push(next);
    window.history={replaceState(){}};
    selectCall=id=>state.invoiceJobId=id;
    renderInvoice=renderJobs=renderSnapshot=()=>{};`);
  await run('sendProgress(job,true)');
  assert.equal(run('job.statusEmails'),undefined);
  await run("deny=false;job.originalThreadId='wrong';sendProgress(job,true)");
  assert.equal(run('sent.length'),0);
  assert.match(run("updateFeedback.get(job.id)"),/Cannot verify/);
  await run("job.originalThreadId='original';account.blocked=true;sendProgress(job,true)");
  assert.equal(run('sent.length'),0);
  assert.equal(run('job.statusEmails'),undefined);
  await run('account.blocked=false;Promise.all([sendProgress(job,true),sendProgress(job,true)])');
  await run("job.events.push({phase:'On scene',at:3000});sendProgress(job,true)");
  assert.equal(run('sent.length'),1);
  await run("const confirm=()=>true;job.status='Completed';job.events.push({phase:'Stop',at:4000});sendProgress(job,false)");
  assert.equal(run('sent.length'),2);
  assert.equal(run('sent[1].threadId'),'original');
  assert.equal(run("job.statusEmails['Completed-4000'].to"),'team@example.org');
  const completion=Buffer.from(run('sent[1].raw'),'base64url').toString();
  assert.match(completion,/To: team@example.org/);
  assert.match(completion,/Tonks invoice #00123/);
  assert.doesNotMatch(completion,/SLIP456|AUTH123/);
  assert.doesNotMatch(Buffer.from(run('sent[0].raw'),'base64url').toString(),/00123|SLIP456|AUTH123/);
  await run("job.status='On scene'; clearSendAccess(); deny=true; decideAssignment(job,true)");
  assert.equal(run('state.invoiceJobId'),'002');
  assert.equal(run('sent.length'),2);
  await run('deny=false;Promise.all([notifyRelease(job),notifyRelease(job)])');
  await run('notifyRelease(job)');
  assert.equal(run('sent.length'),3);
  assert.equal(run('sent[2].threadId'),'original');
  const release=Buffer.from(run('sent[2].raw'),'base64url').toString();
  assert.match(release,/To: team@example.org/);
  assert.match(release,/Call 007.*Undispatched/s);
  assert.doesNotMatch(release,/next@example|00123|SLIP456|AUTH123/);
  assert.equal(run('job.statusEmails[releaseKey(job)].id'),'sent3');
  await run(`selectCall(job.id);
    Date.now=()=>5000000000000;
    job.dispatchChange={kind:'Withdrawn',at:Date.now()};
    decideAssignment(job,true)`);
  assert.equal(run('sent.length'),4);
  assert.equal(run('job.statusEmails[releaseKey(job)].id'),'sent4');
});

test('only first arrival triggers automatic mail while tow and roadside events remain recorded',async()=>{
  const run=app();
  run(`
    const sent=[];
    state.jobs=['01','02'].map(id=>({id,status:'Received',provider:'Sykes',events:[]}));
    refreshAutoCharges=renderJobSelect=renderInvoice=renderRateTable=renderSummary=addActivity=renderSnapshot=()=>{};
    sendProgress=(job,automatic)=>sent.push([job.id,job.status,automatic]);
    for (const job of state.jobs) {
      const move=target=>progressAfterAction(job,target);
      move('Completed');
      move('Vehicle picked up');
      move('En route');
      move('En route');
      move('On scene');
      move('On scene');
      recordPhase(job,'Standby');
      move('On scene');
      if (job.id==='01') {
        move('Vehicle picked up');
        move('On scene');
        move('Delivered');
      } else move('Completed');
      move('On scene');
    }
  `);
  assert.deepEqual(JSON.parse(run('JSON.stringify(sent)')),[
    ['01','On scene',true],['02','On scene',true]
  ]);
  assert.equal(run('state.jobs.every(j=>j.shiftPending)'),true);
  assert.equal(run('state.jobs.map(j=>j.status).join()'),'Delivered,Completed');
  assert.equal(run('state.jobs.map(j=>j.events.map(e=>e.phase).join()).join("|")'),
    'En route,On scene,Standby,On scene,Vehicle picked up,Stop|En route,On scene,Standby,On scene,Stop');
});

test('ICBC tow prices match the August 2024 sheet and reject unsupported distances',()=>{
  const run=app();
  for (const [km,prices] of [[6,[82.17,87.32,86.78,92.22]],[15,[104.49,109.64,114.77,120.21]],
      [30,[141.69,146.84,161.42,166.86]],[46,[181.37,186.52,211.18,216.62]]]) {
    prices.forEach((price,i)=>assert.equal(run('icbcTow('+i+','+km+').amount'),price));
  }
  for (const args of ['0,5','1,6.5','2,47','4,10','null,6']) assert.equal(run('icbcTow('+args+')'),null);
});

test('ICBC time, extras and fuel remain call specific through shift review',()=>{
  const run=app();
  run(`const job={provider:'ICBC',id:'001',status:'Delivered',shiftPending:true,originalFrom:'a@example.org',
    mailIds:['original'],events:[{phase:'Stop',at:3600000}],draft:{ICBC:{}}};
    const draft=job.draft.ICBC;
    const charge={include:true,qty:1};
    draft.icbcTow={...charge,band:1,km:6};
    draft.Dollies=charge;
    draft['Cat I · Recovery']={...charge,qty:0.5};
    draft[state.rates.ICBC.find(r=>r.type==='percent').key]={...charge,base:87.32};
    refreshAutoCharges(job);
    const invoice=calculateTotal('ICBC',job.draft);
    job.revenue=invoice;`);
  assert.equal(run('ratesPending(job)'),false);
  assert.equal(run('invoice.total'),184.13);
  assert.equal(run('shiftRows([job])[0].problem'),'');
  assert.equal(run("calculateTotal('ICBC',{}).total"),0);
  assert.equal(run("draft.icbcTow.overridePrice=90;calculateTotal('ICBC',job.draft).total"),186.81);
  assert.match(run('shiftRows([job])[0].problem'),/Review/);
  assert.equal(run("state.rates.ICBC.filter(r=>r.label.endsWith('Standby')).map(r=>rateSubtotal('ICBC',r,0.5,r.amount)).join()"),'38.93,43.39,68.79,91.49');
});

test('RCMP and Jon’s queue behind active work and ahead of unfinished billing',()=>{
  const run=app();
  run(`const working={id:'1',provider:'Sykes',received:1,status:'En route',events:[{phase:'En route',at:1}]};
    const police={id:'2',provider:'RCMP',received:3,status:'Received'};
    const jon={id:'3',provider:"Jon's",received:2,status:'Received'};
    const jobs=[working,police,jon]`);
  assert.equal(run('preferredCall(jobs).id'),'1');
  assert.equal(run("working.status='Delivered';preferredCall(jobs).id"),'2');
  assert.equal(run("police.status='Completed';preferredCall(jobs).id"),'3');
  assert.equal(run('ratesPending(police)'),false);
  assert.equal(run('ratesPending(jon)'),false);
});

test('RCMP impound sheet uses category-specific charges and printed half-hour prices',()=>{
  const run=app();
  run("const policeRates=band=>invoiceRates('RCMP',{rcmpClass:{band}})");
  assert.equal(run("invoiceRates('RCMP',{}).length"),0);
  const expected=[
    [110,3.32,55,38.18,40],[116.16,4.16,58.08,49.63,40],
    [184.21,4.70,92.11,76.36,0],[245.01,10.01,122.50,76.36,0],[116.16,4.16,58.08,38.09,0]
  ];
  expected.forEach(([hour,km,half,day,dollies],i)=>{
    const rates=run('policeRates('+i+')');
    const price=name=>rates.find(r=>r.service===name)?.amount || 0;
    assert.equal(price('Hook up'),hour);
    assert.equal(price('Distance'),km);
    assert.equal(price('Storage per day'),day);
    assert.equal(price('Dollies'),dollies);
    for (const service of ['Standby','Recovery','Clean up','Load and secure']) {
      const rate=rates.find(r=>r.service===service);
      assert.equal(rate.amount,hour);
      assert.equal(run('rateSubtotal')('RCMP',rate,0.5,hour),half);
      assert.equal(run('rateSubtotal')('RCMP',rate,1.5,hour),Number((hour+half).toFixed(2)));
    }
  });
});

test('RCMP draft bills every kilometre, preserves manual time and isolates job class at shift review',()=>{
  const run=app();
  run(`const job={id:'001',provider:'RCMP',status:'Delivered',shiftPending:true,
    events:[{phase:'Standby',at:0},{phase:'Recovery',at:31*minute},{phase:'Stop',at:91*minute}],
    draft:{RCMP:{rcmpClass:{band:3},'3-Hook up':{include:true},'3-Distance':{include:true,qty:2},
      '0-Dollies':{include:true},'3-Storage per day':{include:true,qty:1}}}};
    refreshAutoCharges(job);`);
  assert.equal(run("job.draft.RCMP['3-Standby'].qty"),0.5);
  assert.equal(run("job.draft.RCMP['3-Recovery'].qty"),1);
  assert.equal(run('shiftRows([job])[0].total'),708.90);
  run("job.draft.RCMP['3-Standby']={include:true,qty:1};refreshAutoCharges(job)");
  assert.equal(run('shiftRows([job])[0].total'),831.41);
  assert.equal(run("shiftOnHold({...job,draft:{}})"),true);
});

test('operator review reads the selected call without modifying the draft',()=>{
  const run=app();
  run(`const reviewJob={provider:'BCAA',status:'Delivered',draft:{},events:[
    {phase:'Recovery',at:0},{phase:'Stop',at:60*minute}
  ]}; const beforeReview=JSON.stringify(reviewJob)`);
  const review=run('JSON.stringify(operatorReview(reviewJob))');
  assert.match(review,/Recovery 60 min/);
  assert.match(review,/Tonks invoice number missing/);
  assert.match(review,/No charges selected/);
  assert.ok(run('beforeReview===JSON.stringify(reviewJob)'));
  assert.doesNotMatch(run("JSON.stringify(operatorReview({...reviewJob,invoiceSent:true}))"),/No charges selected/);
});

test('review distinguishes missing, replaced and sent photos',()=>{
  const result=app()(`reviewPhotos({photosSent:{vin:{version:'1'}},odometerSent:{version:'2'}},
    [{slot:'vin',version:'2'},{slot:'odometer',version:'2'}])`);
  assert.match(result,/Missing · front left/);
  assert.match(result,/Delivery unconfirmed · VIN/);
  assert.doesNotMatch(result,/odometer/);
});

test('stage tips follow active timers, saved photos and the chosen call only',()=>{
  const run=app();
  run(`const activeJob={id:'A',provider:'RCMP',status:'On scene',events:[{phase:'Standby',at:Date.now()}]}`);
  assert.match(run("workflowHint('call',activeJob,[]).text"),/Standby running/);
  assert.equal(run("workflowHint('photos',activeJob,[],{id:'B',missing:'VIN'})"),null);
  assert.match(run("workflowHint('photos',activeJob,[],{id:'A',missing:'Keys'}).text"),/Keys/);
  assert.match(run("workflowHint('billing',activeJob,[]).text"),/GVW/);
  assert.match(run("workflowHint('invoice',activeJob,[]).text"),/invoice number/);
});

test('shift assistant targets a pending invoice and rechecks duplicate numbers',()=>{
  const run=app();
  run(`const draft={ICBC:{icbcTow:{band:1,km:6,include:true,qty:1}}};
    const jobs=['A','B'].map(id=>({id,provider:'ICBC',status:'Delivered',shiftPending:true,
      originalFrom:'a@example.org',mailIds:['message'],events:[{phase:'Stop',at:10}],draft,
      payment:{invoiceNumber:id==='A'?'001':''},revenue:calculateTotal('ICBC',draft)}));`);
  assert.equal(run("workflowHint('shift',jobs[0],jobs).job.id"),'B');
  assert.match(run("jobs[1].payment.invoiceNumber='001'; workflowHint('shift',null,jobs).text"),/duplicate/);
  assert.equal(run("workflowHint('shift',null,[])"),null);
});

test('temporary dispatches stay on billing hold until the call number is confirmed',()=>{
  const run=app();
  run("const partial={id:'TEMP-msg',provider:'Unassigned',draft:{}}");
  assert.equal(run('ratesPending(partial)'),true);
  assert.equal(run("partial.provider='ICBC'; ratesPending(partial)"),true);
  assert.equal(run("partial.dispatchNumber='007'; ratesPending(partial)"),false);
  assert.equal(run("invoiceDetailsFor(partial).id"),'007');
  assert.equal(run("partial.id"),'TEMP-msg');
});

test('invoice reply fits eight lines and accounts for overflow without attachments',async()=>{
  const run=app();
  const job={id:'007',provider:'Sykes',mailIds:['first'],originalFrom:'team@example.org',
    payment:{invoiceNumber:'00012',slip:'PRIVATE',authorization:'SECRET'},
    revenue:{details:{provider:'Sykes',vehicle:'Car\r\n'+ 'x'.repeat(100),location:'Main'},
      times:[['Received','10:00']],total:120,lines:Array.from({length:12},(_,i)=>({
        label:'Charge '+i+'\nservice',amount:10,qty:1,subtotal:10}))}};
  const body=run('invoiceText')(job);

  const mail={id:'first',threadId:'original',payload:{mimeType:'text/plain',headers:[
    {name:'From',value:job.originalFrom},{name:'Message-ID',value:'<first@example.org>'}],
    body:{data:Buffer.from('123 007 TOW SYKES::Pickup at Main').toString('base64url')}}};
  const reply=await run('callReply')(job,async()=>mail,body,true);
  const raw=Buffer.from(reply.payload.raw,'base64url').toString();
  const summary=raw.split('\r\n\r\n')[1];
  assert.equal(summary,body);
  assert.equal(summary.split('\n').length,8);
  assert.ok(summary.split('\r\n').every(row=>row.length<=56));
  assert.match(summary,/Call 007.*\r\nTonks invoice #00012\r\nTotal CAD · \$120.00/);
  assert.match(summary,/Other charges \(4\) · \$40.00/);
  assert.doesNotMatch(raw,/PRIVATE|SECRET|attachment|multipart|attached/i);
  assert.equal(reply.payload.threadId,'original');
});

test('an explicit original dispatch survives reordered mail and rejects a different Gmail thread',async()=>{
  const run=app();
  const job={id:'007',provider:'Sykes',originalFrom:'dispatch@example.org',
    originalMessageId:'first',originalThreadId:'original',mailIds:['update','first'],messageId:'update'};
  const mail={id:'first',threadId:'original',payload:{mimeType:'text/plain',headers:[
    {name:'From',value:job.originalFrom},{name:'Message-ID',value:'<first@example.org>'}],
    body:{data:Buffer.from('123 007 TOW SYKES::Pickup at Main').toString('base64url')}}};
  const reply=await run('callReply')(job,async path=>{
    assert.equal(path,'messages/first?format=full');
    return mail;
  },'Invoice',true);
  assert.equal(reply.payload.threadId,'original');
  await assert.rejects(run('callReply')(job,async()=>({...mail,threadId:'other'}),'Invoice',true),/Nothing sent/);
});

test('navigation uses only the validated pin for the selected stop and current address',()=>{
  const run=app();
  const target=run('mapTarget');
  const job={pins:{location:{lat:49,lng:-123,address:'Main'},destination:{lat:50,lng:-122,address:'Shop'}}};
  assert.equal(target(job,'Pickup','Main'),'49,-123');
  assert.equal(target(job,'Tow to','Shop'),'50,-122');
  assert.equal(target(job,'Pickup','Changed'),'Changed');
  job.pins.destination.lng=181;
  assert.equal(target(job,'Tow to','Shop'),'Shop');
  assert.equal(target({},'Pickup','Main'),'Main');
});

test('RCMP accident uses ICBC charges while retaining police identity and isolating impound drafts',()=>{
  const run=app();
  run(`const job={provider:'RCMP',status:'Delivered',events:[],draft:{RCMP:{accident:{enabled:true}}}};
    const draft=job.draft.RCMP;
    const charge={include:true,qty:1};
    draft.icbcTow={...charge,band:1,km:6};
    draft.Dollies=charge;
    draft['Cat I · Recovery']={...charge,qty:0.5};
    draft[state.rates.ICBC.find(r=>r.type==='percent').key]={...charge,base:87.32};
    refreshAutoCharges(job);
    const saved=JSON.parse(JSON.stringify(job.draft));
    const invoice=calculateTotal(job.provider,saved);`);
  assert.equal(run('job.provider'),'RCMP');
  assert.equal(run('invoice.total'),184.13);
  assert.equal(run('billingConflicts(job,invoice.lines).length'),0);
  assert.equal(run('saved.RCMP.icbcTow.overridePrice=90;calculateTotal("RCMP",saved).total'),186.81);
  assert.equal(run('delete saved.RCMP.accident; saved.RCMP.rcmpClass={band:0}; calculateTotal("RCMP",saved).total'),0);
});

test('operator can release an en route call without a dispatch notice and restore it stopped',()=>{
  const run=app();
  run(`const account={}; document.querySelector=()=>null;
    const job={id:'1',status:'En route',events:[{phase:'En route',at:1000}],received:1};
    state.jobs=[job,{id:'2',status:'Received',received:2}];
    state.invoiceJobId='1';
    window.history={replaceState(){}};
    persistState=renderJobs=renderSnapshot=renderInvoice=()=>{};
    selectCall=id=>state.invoiceJobId=id;
    decideAssignment(job,true);
    advanceJob('1','On scene');`);
  assert.equal(run('state.invoiceJobId'),'2');
  assert.equal(run('callGroup(job)'),'Released');
  assert.equal(run('job.events.at(-1).phase'),'Stop');
  assert.equal(run('job.status'),'En route');
  assert.equal(run('shiftRows(state.jobs).length'),0);
  run("selectCall('1'); decideAssignment(job,false)");
  assert.equal(run('callGroup(job)'),'Active');
  assert.equal(run('currentInterval(job)'),null);
});

test('manual charges without a rate sheet survive sync and reach invoice email and shift review',()=>{
  const run=app();
  run(`const account={user:{}}, pendingCalls=()=>[];
    const job={id:'99',provider:"Jon's",status:'Completed',shiftPending:true,originalFrom:'team@example.org',mailIds:['first'],events:[]};
    const items=[{label:'Approved tow',amount:110.55},{label:'Clean up',amount:20.25}];
    job.draft=JSON.parse(JSON.stringify({[job.provider]:{manualCharges:{include:true,items}}}));
    state.provider=job.provider;
    state.selection=job.draft;
    job.revenue=calculateTotal();`);
  assert.equal(run('job.revenue.total'),130.8);
  assert.equal(run('invoiceProblem(job)'),'');
  assert.match(run('invoiceText(job)'),/Approved tow/);
  assert.equal(run('shiftRows([job])[0].problem'),'');
  assert.equal(run("job.events.push({phase:'En route',at:10});shiftRows([job])[0].problem"),'Finish timing');
  assert.equal(run('job.events=[];job.draft[job.provider].manualCharges.items.pop();invoiceChanged(job,calculateTotal().lines)'),true);
  assert.equal(run("calculateTotal('Unassigned',{}).lines.length"),0);
  assert.equal(run("manualCharge('No charge','0').subtotal"),0);
  for (const price of ['','-1','0.001','NaN','1e5']) assert.equal(run("manualCharge('Tow','"+price+"')"),null);
});

test('saved invoice review compares clock allowances and work descriptions without modifying sent work',()=>{
  const run=app();
  run(`const job={id:'12',status:'Delivered',provider:'PDG',received:1,notes:'Dollies used. No storage.',
    events:[{phase:'Standby',at:1000},{phase:'Recovery',at:1801000},{phase:'Stop',at:3601000}],
    draft:{PDG:{Tow:{include:true,qty:1}}}};
    job.revenue=calculateTotal('PDG',job.draft);
    const original=JSON.stringify(job);
    const review=auditInvoice(job);`);
  assert.equal(run('JSON.stringify(job)===original'),true);
  assert.equal(run("review.suggestions.map(s=>s.qty).sort().join()"),'10,15');
  assert.equal(run("review.suggestions.reduce((v,s)=>v+s.amount,0)"),36.25);
  assert.match(run("review.issues.join()"),/Dollies/);
  assert.doesNotMatch(run("review.issues.join()"),/Storage/);
  assert.equal(run("job.invoiceStatus='Paid'; auditInvoice(job).suggestions.length"),0);
  assert.match(run("auditInvoice(job).issues.join()"),/Clock allows/);
  assert.equal(run("job.events.pop();auditInvoice(job).suggestions.length"),0);
  assert.match(run("auditInvoice(job).issues.join()"),/Missing/);
});

test('invoice review flags overbilling, duplicates, time corrections and total mismatch',()=>{
  const run=app();
  run(`const job={id:'2',provider:'BCAA',status:'Completed',received:1,
    events:[{phase:'Recovery',at:1000},{phase:'Stop',at:2701000}],
    draft:{BCAA:{bcRecovery:{include:true,qty:2}}}};
    job.revenue=calculateTotal(job.provider,job.draft);
    job.revenue.events=job.events.map(e=>({...e}));
    const check=()=>auditInvoice(job).issues.join();`);
  assert.match(run('check()'),/Clock allows 1 .*Saved 2/);
  assert.equal(run("job.events[1].at=3601000;check()"),'Timestamps changed since this invoice was saved.');
  assert.match(run("job.revenue.lines.push(job.revenue.lines[0]);check()"),/total differs.*Repeated/);
});

test('history pages hundreds of calls newest first and totals all matching saved invoices',()=>{
  const run=app();
  run(`const jobs=Array.from({length:503},(_,i)=>({id:String(i),provider:'PDG',status:'Completed',
    received:1700000000000+i,payment:{invoiceNumber:'TN'+i},
    revenue:{total:10.01,lines:[{label:'Tow',qty:1,subtotal:10.01}]}}));
    const rows=pastCalls(jobs);
    const page=historyPage(rows,{},2);`);
  assert.equal(run('page.count'),503);
  assert.equal(run('page.total'),5035.03);
  assert.equal(run('page.items.length'),25);
  assert.equal(run('page.items[0].job.id'),'477');
  assert.equal(run('historyPage(rows,{},99).items.length'),3);
  assert.equal(run("historyPage(rows,{query:'#tn432 TOW'},21).items[0].job.id"),'432');
  assert.equal(run("historyPage(rows,{provider:'ICBC'}).count"),0);
  assert.equal(run('jobs[0].id'),'0');
});

test('history isolates imports, released work and paid invoices with Pacific receipt dates',()=>{
  const run=app();
  run(`const rows=pastCalls([{status:'Received'},{status:'Historical'},
    {status:'Delivered',dispatchChange:{decision:'released'}},{status:'Completed'},
    {status:'Delivered',invoiceStatus:'Paid',received:Date.parse('2026-01-01T05:00:00Z')},
    {status:'Completed',invoiceSent:{at:1}}]);
    const count=filters=>historyPage(rows,filters).count;`);
  assert.equal(run('rows.length'),4);
  assert.equal(run("count({group:'Paid',from:'2025-12-31',to:'2025-12-31'})"),1);
  assert.equal(run("count({group:'Invoiced'})"),2);
  assert.equal(run("count({group:'Missing invoice'})"),3);
  assert.equal(run("count({group:'Imported',flagged:true})"),0);
});

test('bulk invoicing spans matching pages, previews eligible charges without mutating and skips exceptions',()=>{
  const run=app();
  run(`const jobs=Array.from({length:105},(_,i)=>({id:String(i),provider:'PDG',status:'Completed',
    received:1,events:[{phase:'On scene',at:1000},{phase:'Stop',at:10000}],billingMode:'standard',draft:{}}));
    jobs[0].invoiceStatus='Paid';
    jobs[1].status='Historical';
    jobs[2].dispatchChange={decision:'released'};
    jobs[3].shiftSending=1;
    jobs[4].events.pop();
    jobs[5].payment=jobs[104].payment={invoiceNumber:'DUP'};
    jobs[6].previousInvoices=[{sent:{at:42}}];
    const snapshot=JSON.stringify(jobs);
    const matches=historyPage(pastCalls(jobs),{group:'Completed'}).matches;
    const batch=bulkInvoices(jobs,matches.map(r=>r.job.id));
    const ready=batch.filter(r=>!r.problem);`);
  assert.equal(run('ready.length'),97);
  assert.equal(run('ready[0].total'),67.5);
  assert.equal(run('JSON.stringify(jobs)===snapshot'),true);
  assert.equal(run("bulkInvoices(jobs,['0','1','2','3','4','5','6']).every(r=>!!r.problem)"),true);
});

test('history send requires confirmation and replies only to selected originals, once',async()=>{
  const run=app();
  run(`const account={user:{owner:'op',email:'op@example.org'}};
    const pendingCalls=()=>[],syncCalls=async()=>{},sent=[],out={};
    renderShift=renderInvoice=renderJobs=renderSnapshot=persistState=()=>{};
    const google=window.google={accounts:{oauth2:{initTokenClient:opts=>({
      requestAccessToken:()=>opts.callback({scope:opts.scope,access_token:'mock'})})}}};
    let approve=false;
    const confirm=()=>approve;
    checkMailbox=async()=>{};
    const fetch=async(url,opts)=>{
      if (url.endsWith('messages/send')) { sent.push(JSON.parse(opts.body)); return {ok:true}; }
      if (url.includes('threads/')) {
        const number=url.match(/original(\\d+)/)[1];
        const text='Tonks Towing · Call '+number+'\\nTonks invoice #321\\n'+(number==='008'?'Total CAD · $52':'Service completed');
        return {ok:true,json:()=>({id:'original'+number,messages:[{id:'m'+number},
          {labelIds:['SENT'],payload:{mimeType:'text/plain',body:{data:btoa(unescape(encodeURIComponent(text)))}}}]})};
      }
      const id=url.match(/messages\\/m(\\d+)/)[1];
      return {ok:true,json:()=>({id:'m'+id,threadId:'original'+id,payload:{mimeType:'text/plain',
        body:{data:btoa('123 '+id+' TOW SYKES::RO Info:Test::Pickup at Main')},
        headers:[{name:'From',value:'team'+id+'@example.org'},{name:'Message-ID',value:'<m'+id+'@example.org>'}]}})};
    };
    state.jobs=['007','008','009'].map(id=>{
      const j={id,provider:'Sykes',status:'Completed',received:1,originalFrom:'team'+id+'@example.org',
        mailIds:['m'+id],events:[{phase:'On scene',at:1000},{phase:'Stop',at:2000}],
        draft:{Sykes:{Service:{qty:1,include:true}}}};
      saveCallInvoice(j,calculateTotal(j.provider,j.draft));
      return j;
    });`);
  await run("finishShift(out,['007','009'])");
  assert.match(run('out.textContent'),/Cancelled/);
  assert.equal(run('sent.length'),0);
  await run("approve=true;finishShift(out,['008'])");
  assert.match(run('out.textContent'),/skipped #008/);
  assert.equal(run('sent.length'),0);
  await run("finishShift(out,['007','008','009'])");
  assert.match(run('out.textContent'),/skipped #008/);
  assert.equal(run('sent.map(s=>s.threadId).join()'),'original007,original009',run('out.textContent'));
  assert.equal(run('state.jobs[1].invoiceSent'),undefined);
  await run("finishShift(out,['007','009'])");
  assert.equal(run('sent.length'),2);
});

test('history autofill uses anchored dispatch details, explicit sent references and eligible clock intervals',()=>{
  const run=app();
  run(`const job={id:'0042',provider:'PDG',received:1000,status:'Completed',originalFrom:'team@example.org',
    mailIds:['first'],events:[{phase:'Standby',at:1000},{phase:'Stop',at:1801000}],draft:{},billingMode:'standard'};
    const dispatch={direction:'Received',id:'first',subject:'',text:'123 0042 TOW PDG::Vehicle Info:Car::Pickup at North::Tow to - Garage'};
    const sent={direction:'Sent',party:'team@example.org',text:'Tonks Towing · Call 0042\\nTonks invoice #00988\\nPayment type: VISA\\nPay slip #7712\\nAuthentication #A334'};
    const plan=historyFill(job,[dispatch,sent]);`);
  assert.equal(run('plan.blocked'),false);
  assert.equal(run('plan.changes.location'),'North');
  assert.equal(run('plan.changes.destination'),'Garage');
  assert.equal(run('plan.additions.pdgStandby.qty'),15);
  assert.equal(run('plan.additions.Service.qty'),1);
  assert.deepEqual({...run('plan.payment')},{invoiceNumber:'00988',type:'Visa',slip:'7712',authorization:'A334'});
  assert.equal(run('job.location'),undefined);
  assert.equal(run('historyFill(job,[{...dispatch,id:"unrelated"}]).changes.vehicle'),undefined);
  assert.equal(run("historyFill(job,[sent,{...sent,text:sent.text.replace('00988','00456')}]).blocked"),true);
  assert.equal(run("historyFill(job,[{...sent,text:sent.text.replace('7712','1234567890123456')}]).payment.slip"),undefined);
  assert.equal(run("historyFill(job,[{...sent,text:sent.text+'\\nTotal CAD · $30'}]).blocked"),true);
  assert.equal(run("historyFill({...job,invoiceStatus:'Paid'},[sent]).payment.invoiceNumber"),undefined);
  assert.equal(run("historyFill({...job,events:[]},[sent]).additions.Service"),undefined);
  assert.equal(run("historyFill({...job,corrections:[{label:'Pickup'}]},[dispatch]).changes.location"),undefined);
});

test('autofill compares milestone event times, preserves cleared references and never bills email delay',()=>{
  const run=app();
  run(`const job={id:'42',status:'Completed',provider:'PDG',received:1,originalFrom:'op@example.org',
    events:[{phase:'On scene',at:1000},{phase:'Stop',at:4000}],
    clearedPaymentFields:['invoiceNumber'],statusEmails:{'Completed-4000':{at:500000}}};
    const mail={direction:'Sent',party:job.originalFrom,text:'Tonks Towing · Call 42\\nTonks invoice #1234'};`);
  assert.equal(run('historyFill(job,[mail]).payment.invoiceNumber'),undefined);
  assert.equal(run('historyFill(job,[mail]).blocked'),false);
  assert.equal(run("job.statusEmails['On scene-2000']={at:90000};historyFill(job,[mail]).blocked"),true);
});

test('import review includes recent, historical and paid Gmail-linked calls but not manual calls',()=>{
  const run=app();
  run(`const calls=[
    {id:'007',provider:'PDG',status:'Received',mailIds:['a'],mailAt:30,location:'Main',vehicle:'Truck'},
    {id:'008',provider:'RCMP',status:'Historical',originalMessageId:'b',mailAt:20,location:'Yard'},
    {id:'009',provider:'ICBC',status:'Completed',invoiceStatus:'Paid',messageId:'c',mailAt:10,location:'Main',vehicle:'Car'},
    {id:'010',provider:'PDG',status:'Received',received:40},
    {id:'TEMP-1',provider:'Unassigned',status:'Received',mailIds:['d'],mailAt:40}
  ];`);
  assert.equal(run("importReviewRows(calls).map(r=>r.job.id).join(',')"),'TEMP-1,007,008,009');
  assert.equal(run("importReviewRows(calls,'missing').map(r=>r.job.id).join(',')"),'TEMP-1,008');
  assert.equal(run("importReviewRows(calls,'all','#009 car').map(r=>r.job.id).join(',')"),'009');
  assert.equal(run("importReviewRows(calls,'pending')[0].missing.join(',')"),'Call number,Provider,Pickup,Vehicle');
});

test('review is separate from billing, is stable across replays, and reopens on dispatch updates',()=>{
  const run=app();
  run(`const job={id:'007',provider:'PDG',status:'Completed',invoiceStatus:'Paid',mailIds:['a','b'],messageId:'b',mailAt:10,
    received:1,location:'Main',vehicle:'Car',revenue:{total:50},events:[{phase:'Stop',at:3}],draft:{}};
    const snapshot=JSON.stringify(job), key=importReviewKey(job);`);
  assert.equal(run('markImportReviewed(job,key,20)'),true);
  assert.equal(run('JSON.stringify(Object.fromEntries(Object.entries(job).filter(([k])=>k!=="importReview")))===snapshot'),true);
  assert.equal(run('importReviewRows([job]).length'),0);
  assert.equal(run("importReviewRows([job],'reviewed').length"),1);
  assert.equal(run("job.mailIds=['b','a','b'];importReviewRows([job]).length"),0);
  assert.equal(run("job.mailIds.push('c');job.mailAt=30;importReviewRows([job]).length"),1);
  assert.equal(run('markImportReviewed(job,key,40)'),false);
  assert.equal(run('markImportReviewed(job,importReviewKey(job),40)'),true);
  assert.equal(run('job.invoiceStatus'),'Paid');
  assert.equal(run('job.revenue.total'),50);
});

test('quick import review searches all calls and paginates without changing records',()=>{
  const run=app();
  run(`const calls=Array.from({length:103},(_,i)=>({id:String(1000+i),provider:'PDG',mailIds:['m'+i],mailAt:i,location:'Pickup '+i}));
    const before=JSON.stringify(calls);`);
  assert.equal(run('importReviewRows(calls).length'),103);
  assert.equal(run("importReviewRows(calls,'all','1000')[0].job.id"),'1000');
  assert.equal(run('JSON.stringify(calls)===before'),true);
});

test('prior invoice evidence requires the exact original thread, recipient and call number',()=>{
  const run=app();
  run(`const job={id:'0042',provider:'PDG',status:'Historical',received:1000,originalMessageId:'source',originalThreadId:'thread1',originalFrom:'dispatch@example.org',draft:{}};
    const source={id:'source',direction:'Received',threadId:'thread1',at:1000,text:'123 0042 TOW PDG::Pickup at Main'};
    const sent={id:'sent1',direction:'Sent',threadId:'thread1',party:'dispatch@example.org',at:2000,text:'Tonks Towing · Call 0042\\nTonks invoice #TK123\\nTotal CAD · $123.45'};
    const result=existingInvoiceEvidence(job,[source,sent]);`);
  assert.equal(run('result.evidence.total'),123.45);
  assert.equal(run('result.evidence.number'),'TK123');
  assert.equal(run('result.evidence.sourceId'),'source');
  assert.equal(run('result.evidence.threadId'),'thread1');
  assert.equal(run('result.evidence.messageId'),'sent1');
  assert.equal(run("existingInvoiceEvidence(job,[source,{...sent,threadId:'thread2'}]).evidence"),undefined);
  assert.equal(run("existingInvoiceEvidence(job,[source,{...sent,party:'other@example.org'}]).evidence"),undefined);
  assert.equal(run("existingInvoiceEvidence(job,[source,{...sent,text:sent.text.replace('0042','0043')}]).evidence"),undefined);
  assert.equal(run("existingInvoiceEvidence(job,[source,sent,{...sent,id:'sent2',text:sent.text.replace('123.45','222.00')}]).evidence"),undefined);
  assert.equal(run("existingInvoiceEvidence({...job,originalThreadId:undefined},[source,sent]).evidence.threadId"),'thread1');
  assert.equal(run("existingInvoiceEvidence({...job,originalThreadId:undefined},[sent]).evidence"),undefined);
});

test('linking prior invoice evidence leaves paid status, charges, and service time unchanged and holds duplicate billing',()=>{
  const run=app();
  run(`const job={id:'007',provider:'PDG',status:'Completed',invoiceStatus:'Draft',originalMessageId:'m',originalThreadId:'t',received:1,shiftPending:true,draft:{},events:[{phase:'Stop',at:3}],revenue:{total:50}};
    const evidence={sourceId:'m',threadId:'t',callNumber:'007',number:'TK123',messageId:'sent1',sentAt:2,total:50};
    const other={id:'008',payment:{invoiceNumber:'tk123'}};const snapshot=JSON.stringify(job);`);
  assert.equal(run('linkInvoiceEvidence(job,evidence,[job,other],4)'),false);
  assert.equal(run('JSON.stringify(job)===snapshot'),true);
  assert.equal(run('linkInvoiceEvidence(job,evidence,[job],4)'),true);
  assert.equal(run('job.invoiceStatus'),'Draft');assert.equal(run('job.revenue.total'),50);assert.equal(run('job.events[0].at'),3);
  assert.equal(run('job.invoiceSent'),undefined);assert.equal(run('job.payment'),undefined);
  assert.match(run('invoiceProblem(job)'),/Prior invoice linked/);
  assert.match(run("bulkInvoices([job],['007'])[0].problem"),/Prior invoice linked/);
  assert.match(run('shiftRows([job])[0].problem'),/Prior invoice linked/);
  assert.equal(run('linkedInvoiceNumberUsed(other,[job,other])'),true);
});

test('historical autofill can associate an unbilled prior invoice but saved and paid records remain comparison-only',()=>{
  const run=app();
  run(`const job={id:'0042',provider:'PDG',status:'Historical',received:1000,originalMessageId:'source',originalThreadId:'thread1',originalFrom:'dispatch@example.org',draft:{}};
    const source={id:'source',direction:'Received',threadId:'thread1',at:1000,subject:'',text:'123 0042 TOW PDG::Pickup at Main'};
    const sent={id:'sent1',direction:'Sent',threadId:'thread1',party:'dispatch@example.org',at:2000,text:'Tonks Towing · Call 0042\\nTonks invoice #TK123\\nTotal CAD · $123.45'};
    const plan=historyFill(job,[source,sent]);`);
  assert.equal(run('plan.blocked'),true);assert.equal(run('plan.evidence.number'),'TK123');
  assert.equal(run('plan.payment.invoiceNumber'),undefined);assert.equal(run('plan.changes.location'),undefined);
  assert.equal(run("historyFill({...job,invoiceStatus:'Paid'},[source,sent]).evidence"),undefined);
  assert.equal(run("historyFill({...job,revenue:{total:123.45,lines:[]}},[source,sent]).evidence"),undefined);
  assert.equal(run("historyFill(job,[source,{...sent,threadId:'thread2'}]).evidence"),undefined);
});

test('import review can find linked invoice references or calls without invoices',()=>{
  const run=app();
  run(`const jobs=[{id:'007',mailIds:['a'],provider:'PDG',invoiceEvidence:{number:'TK123',total:50}}, {id:'008',mailIds:['b'],provider:'PDG'}, {id:'009',mailIds:['c'],provider:'PDG',revenue:{total:20}}];`);
  assert.equal(run("importReviewRows(jobs,'invoiceMissing').map(r=>r.job.id).join(',')"),'008');
  assert.equal(run("importReviewRows(jobs,'invoiceLinked','tk123')[0].job.id"),'007');
});

test('bulk history review associates prior invoices without saving charges or changing paid records',async()=>{
  const run=app();
  run(`const el=()=>({children:[],textContent:'',append(...items){for(const item of items){this.children.push(item);if(item&&typeof item==='object')item.parentElement=this;}},replaceChildren(){this.children=[]}});
    const list=el(),status=el(),apply=el(),close=el(),bulkStatus=el();
    const dialog={open:false,querySelector:s=>({'.bulk-list':list,'[role=status]':status,'#applyFill':apply,'#scanRecovery':el(),'.secondary':close}[s]),showModal(){this.open=true},close(){this.open=false;this.onclose?.()}};
    document.querySelector=s=>s==='#fillReview'?dialog:bulkStatus;document.createElement=()=>el();document.createTextNode=text=>text;
    state.jobs=['101','102','103'].map(id=>({id,provider:'PDG',status:'Historical',received:100,originalMessageId:'m'+id,originalThreadId:'t'+id,originalFrom:'dispatch@example.org',draft:{},...(id==='103'?{invoiceStatus:'Paid',revenue:{total:99,lines:[]}}:{})}));
    const account={user:{owner:'operator'},callInbox:{historyPage:async job=>({messages:[{direction:'Received',id:'m'+job.id,threadId:'t'+job.id,at:100,subject:'',text:'123 '+job.id+' TOW PDG::Pickup at Main'},...(job.id==='102'?[]:[{direction:'Sent',id:'s'+job.id,threadId:'t'+job.id,party:'dispatch@example.org',at:200,text:'Tonks Towing · Call '+job.id+'\\nTonks invoice #TK'+job.id+'\\nTotal CAD · $50.00'}])]})}};
    addActivity=selectCall=renderInvoice=renderJobs=renderSnapshot=()=>{};`);
  await run('reviewHistoryFill(state.jobs)');
  assert.match(run('status.textContent'),/3 checked · 2 available/);
  run('apply.onclick()');
  assert.equal(run('state.jobs[0].invoiceEvidence.number'),'TK101');
  assert.equal(run('state.jobs[0].revenue'),undefined);assert.equal(run('state.jobs[0].invoiceStatus'),undefined);
  assert.equal(run('state.jobs[1].location'),'Main');assert.equal(run('state.jobs[1].invoiceEvidence'),undefined);
  assert.equal(run('state.jobs[2].revenue.total'),99);assert.equal(run('state.jobs[2].invoiceEvidence'),undefined);
  assert.match(run('bulkStatus.textContent'),/1 prior invoices linked/);
});

test('BCAA $5 arrival bonus is automatic once at or before 45 minutes from the recorded assignment',()=>{
 const run=app();
 run(`const received=Date.UTC(2026,11,26,0);
   const job={id:'BO-TEST',provider:'BCAA',status:'On scene',received,mailAt:received+44*minute,
     events:[{phase:'En route',at:received+10*minute},{phase:'On scene',at:received+45*minute}]};
   const bonus=()=>job.draft?.BCAA?.[bcaaArrivalBonusKey];
   const total=()=>calculateTotal(job.provider,job.draft || {}).total;
   const refresh=()=>refreshAutoCharges(job);`);
 assert.equal(run('bcaaArrivalBonus(job).eligible'),true);
 assert.equal(run('refresh();total()'),5);
 assert.equal(run('bonus().qty'),1);
 assert.equal(run('refresh();refresh();total()'),5);
 assert.equal(run("job.events.push({phase:'Stop',at:received+50*minute},{phase:'On scene',at:received+60*minute});refresh();total()"),5);
 assert.equal(run("job.events[1].at=received+45*minute+1000;refresh();total()"),0);
 assert.equal(run('bcaaArrivalBonus(job).eligible'),false);
 assert.equal(run('job.events[1].at=received+44*minute+59000;refresh();total()'),5);
 assert.equal(run("job.dispatchChange={kind:'Withdrawn',decision:'released'};refresh();total()"),0);
});

test('arrival bonus never infers missing or nonchronological timing or changes other-provider and saved invoices',()=>{
 const run=app();
 run(`const received=Date.UTC(2026,11,26);
   const fixture=()=>({provider:'BCAA',status:'Completed',received,
     events:[{phase:'En route',at:received+minute},{phase:'On scene',at:received+10*minute},{phase:'Stop',at:received+20*minute}],
     billingMode:'time',draft:{}});
   const amount=job=>{refreshAutoCharges(job);return calculateTotal(job.provider,job.draft).total;};`);
 assert.equal(run('amount(fixture())'),5);
 assert.equal(run('amount({...fixture(),received:undefined})'),0);
 assert.equal(run('amount({...fixture(),received:received+30*minute})'),0);
 assert.equal(run('amount({...fixture(),events:[{phase:"En route",at:received+minute},{phase:"Stop",at:received+20*minute}]})'),0);
 assert.equal(run('amount({...fixture(),provider:"PDG"})'),0);
 assert.equal(run('amount({...fixture(),status:"Historical"})'),0);
 assert.equal(run('amount({...fixture(),invoiceEvidence:{number:"prior"}})'),0);
 assert.equal(run('amount({...fixture(),billingMode:"manual"})'),0);
 assert.equal(run('amount({...fixture(),invoiceStatus:"Paid",revenue:{total:77}})'),0);
 assert.equal(run('const saved=fixture();amount(saved);saved.revenue={total:5,lines:calculateTotal(saved.provider,saved.draft).lines};saved.invoiceStatus="Paid";saved.events[1].at=received+48*minute;refreshAutoCharges(saved);saved.revenue.total'),5);
});

test('legacy saved BCAA $5.50 BO charge still reconciles without repricing',()=>{
 const run=app();
 run(`const job={id:'OLD',provider:'BCAA',status:'Completed',received:Date.UTC(2026,11,26),
     billingMode:'time',draft:{BCAA:{[bcaaArrivalBonusKey]:{include:true,qty:1}}}};
   job.revenue=calculateTotal('BCAA',job.draft); refreshAutoCharges(job);`);
 assert.equal(run('job.revenue.total'),5.5);
 assert.equal(run('calculateTotal(job.provider,job.draft).total'),5.5);
 assert.equal(run('invoiceChanged(job,calculateTotal(job.provider,job.draft).lines)'),false);
});

test('accounting job number is separately labelled and does not change an existing invoice snapshot',()=>{
  const run=app();
  assert.equal(run("parseDispatch('123 0042 TOW PDG::Pickup at Main::Job number: 0007').jobNumber"),'0007');
  assert.equal(run("parseDispatch('123 0042 TOW PDG::Pickup at Main').jobNumber"),undefined);
  assert.equal(run("parseDispatch('123 0042 TOW PDG::Pickup at Main::Job number: 0007::Job # 0008').jobNumber"),undefined);
  run("const job={id:'0042',provider:'PDG',jobNumber:'0007'};job.revenue={details:invoiceDetailsFor(job),lines:[]};job.jobNumber='0008';");
  assert.equal(run('invoiceChanged(job,[])'),false);
  assert.equal(run('invoiceDetailsFor(job).jobNumber'),undefined);
});

test('accounting deep link selects the Shift screen even when there is no call selected',()=>{
  const run=app();
  run(`const location={hash:'#accounting'};
    const shift={dataset:{},querySelectorAll:()=>[]};
    const links=['#call','#photos','#billing','#invoice','#shift'].map(hash=>({hash,hidden:false,setAttribute(){this.selected=true},removeAttribute(){this.selected=false}}));
    const steps={parentElement:{dataset:{}},querySelectorAll(){return links},scrollIntoView(){}};
    document.querySelector=selector=>selector==='.steps'?steps:selector==='#shift'?shift:null;
    showAuditHistory=()=>{};state.jobs=[];showCallScreen(true);`);
  assert.equal(run('steps.parentElement.dataset.screen'),'shift');
  assert.equal(run('links[4].selected'),true);
  assert.equal(run('shift.dataset.view'),'accounting');
  for (const view of ['shift-clock','past-invoices','shift']) {
    run("location.hash='#"+view+"';showCallScreen(true)");
    assert.equal(run('shift.dataset.view'),view);
    assert.equal(run('steps.parentElement.dataset.screen'),'shift');
  }
});

test('import and past-call searches resolve accounting job references without changing records',()=>{
  const run=app();
  run(`const job={id:'001',jobNumber:'JOB-007',provider:'BCAA',received:1,status:'Historical',messageId:'m1',invoiceEvidence:{number:'INV1'}};`);
  assert.equal(run("importReviewRows([job],'all','job-007')[0].job.id"),'001');
  assert.equal(run("historyPage(pastCalls([job]),{query:'JOB-007'}).count"),1);
  assert.equal(run('pastCalls([job])[0].invoice'),'INV1');
});

test('invoice send checks the source thread and distinguishes other calls, drafts and completion messages',async()=>{
  const run=app();
  run(`const call={id:'007'},reply={sourceId:'source',payload:{threadId:'t'}};
    const check=async messages=>threadHasInvoice(call,reply,async()=>({id:'t',messages}));
    const source={id:'source'};
    const message=(number,body,labels=['SENT'])=>({labelIds:labels,payload:{mimeType:'text/plain',
      body:{data:btoa(unescape(encodeURIComponent('Tonks Towing · Call '+number+'\\nTonks invoice #111\\n'+body)))}}});
    const total='Total CAD · $15.00';`);
  await assert.rejects(run("check([message('007',total)])"),/Could not verify/);
  assert.equal(await run("check([source,message('008',total),message('007','Service completed'),message('007',total,['DRAFT'])])"),false);
  assert.equal(await run("check([source,message('007',total)])"),true);
});

test('standby preview accumulates separate waits and respects PDG included scene time',()=>{
  const run=app();
  run(`const job={provider:'PDG',status:'On scene',draft:{}};
    recordPhase(job,'On scene',0);
    recordPhase(job,'Standby',10*minute);
    recordPhase(job,'On scene',20*minute);
    recordPhase(job,'Standby',22*minute);`);
  assert.match(run('standbyEstimate(job,measure(job,25*minute))'),/00:13:00.*\$10\.00/);
  run("recordPhase(job,'On scene',25*minute); recordPhase(job,'Stop',30*minute); refreshAutoCharges(job)");
  assert.equal(run('job.draft.PDG.pdgStandby.qty'),8);
});

test('standby estimates use RCMP printed half rates and require eligibility or class',()=>{
  const run=app();
  run(`const job={provider:'RCMP',draft:{RCMP:{rcmpClass:{band:3}}},events:[{phase:'Standby',at:0}]};
    const preview=()=>standbyEstimate(job,measure(job,31*minute));`);
  assert.match(run('preview()'),/\$122\.50.*Estimate \$122\.50.*00:29:00/);
  assert.match(run('job.draft.RCMP.accident={enabled:true}; preview()'),/class/);
  assert.match(run("job.provider='Sykes'; preview()"),/winching eligibility/);
  assert.match(run("job.provider='BCAA'; preview()"),/Verify coverage/);
});

test('invoice assistant checks draft and paid records locally without changing charges',()=>{
  const run=app();
  run(`const job={provider:'RCMP',status:'Completed',notes:'Dollies used',draft:{RCMP:{
    rcmpClass:{band:0},'0-Standby':{include:true,qty:1}}},
    events:[{phase:'Standby',at:0},{phase:'Stop',at:30*minute}]};
    const review=()=>JSON.stringify(operatorReview(job));`);
  assert.match(run('review()'),/Clock allows 0.5 hr · Draft 1 hr/);
  run("job.invoiceStatus='Paid'; job.revenue=calculateTotal(job.provider,job.draft); const original=JSON.stringify(job)");
  assert.match(run('review()'),/Dollies mentioned/);
  assert.match(run('review()'),/Clock allows 0.5 hr · Saved 1 hr/);
  assert.equal(run('JSON.stringify(job)'),run('original'));
});

test('RCMP clean-up accumulates separately from standby and preserves manual charges',()=>{
  const run=app();
  run(`const job={provider:'RCMP',status:'On scene',draft:{RCMP:{rcmpClass:{band:3}}}};
    recordPhase(job,'Standby',0);
    recordPhase(job,'Clean up',30*minute);
    recordPhase(job,'On scene',50*minute);
    recordPhase(job,'Clean up',60*minute);
    recordPhase(job,'Stop',71*minute);
    refreshAutoCharges(job);`);
  assert.equal(run("measure(job).scene"),71*60000);
  assert.equal(run("measure(job).cleanup"),31*60000);
  assert.equal(run("job.draft.RCMP['3-Standby'].qty"),.5);
  assert.equal(run("job.draft.RCMP['3-Clean up'].qty"),.5);
  assert.match(run("serviceEstimate(job,measure(job),'Clean up')"),/Estimate \$122\.50/);
  assert.equal(run("callRows(job).at(-1)[1]"),'00:31:00');
  run("job.draft.RCMP['3-Clean up']={include:true,qty:1}; refreshAutoCharges(job)");
  assert.equal(run("job.draft.RCMP['3-Clean up'].qty"),1);
});

test('RCMP accident clean-up uses the chosen ICBC class and audits quantities independently',()=>{
  const run=app();
  run(`const job={provider:'RCMP',status:'Completed',draft:{RCMP:{accident:{enabled:true}}},
    events:[{phase:'Clean up',at:0},{phase:'Stop',at:30*minute}]};
    const estimate=()=>serviceEstimate(job,measure(job),'Clean up');`);
  assert.match(run('estimate()'),/class/);
  run("job.draft.RCMP['Cat I · Clean up']={include:true,qty:1};refreshAutoCharges(job)");
  assert.match(run('estimate()'),/Estimate \$38\.93/);
  assert.match(run("JSON.stringify(operatorReview(job))"),/Clean up · Clock allows 0.5 hr · Draft 1 hr/);
  assert.equal(run('measure(job).standby'),0);
});

test('completed time intervals immediately enter the draft without billing the open timer twice',()=>{
  const run=app();
  run(`const job={id:'47',provider:'RCMP',status:'On scene',draft:{RCMP:{rcmpClass:{band:0}}}};
    const phase=(name,m)=>{recordPhase(job,name,m*minute);refreshAutoCharges(job)};
    const amount=()=>calculateTotal(job.provider,job.draft).total;
    phase('Standby',0);phase('Clean up',31);`);
  assert.equal(run('amount()'),55);
  assert.equal(run("phase('Recovery',61);refreshAutoCharges(job);amount()"),110);
  assert.equal(run("phase('Standby',121);phase('On scene',150);amount()"),275);
  assert.equal(run("phase('Stop',151);amount()"),275);
});

test('ICBC time requires a category, applies to accident work, and avoids duplicate manual charges',()=>{
  const run=app();
  run(`const draft={accident:{enabled:true}};
    const job={provider:'RCMP',draft:{RCMP:draft},status:'Completed',events:[
      {phase:'Clean up',at:0},{phase:'Standby',at:30*minute},{phase:'Stop',at:90*minute}]};
    const amount=()=>{refreshAutoCharges(job);return calculateTotal(job.provider,job.draft).total};`);
  assert.equal(run('amount()'),0);
  assert.equal(run('draft.icbcTow={band:1};amount()'),116.78);
  assert.equal(run("draft.timeClass={category:'III'};amount()"),116.78);
  assert.equal(run("delete draft.icbcTow;amount()"),206.36);
  assert.equal(run("draft['Cat I · Standby']={include:true,qty:0.5};amount()"),107.72);
  assert.equal(run("categoryMismatch(job)"),true);
  assert.equal(run("job.billingMode='manual';amount()"),38.93);
});

test('saved statement keeps actual elapsed time and billed half hours after clock edits',()=>{
  const run=app();
  run(`const job={id:'21',provider:'ICBC',status:'Completed',draft:{ICBC:{timeClass:{category:'II'}}},
    events:[{phase:'Standby',at:0},{phase:'Clean up',at:45*minute},{phase:'Stop',at:75*minute}]};
    refreshAutoCharges(job);
    saveCallInvoice(job,calculateTotal(job.provider,job.draft));
    job.events[1].at=60*minute;refreshAutoCharges(job);`);
  assert.deepEqual(JSON.parse(run('JSON.stringify(statementRows(job.revenue.times,job.revenue.lines).slice(-2))')),[
    ['Standby · Cat II','00:45:00','0.5 hr','$43.39'],['Clean-up · Cat II','00:30:00','0.5 hr','$43.39']]);
  assert.equal(run('job.revenue.total'),86.78);
});

test('charge groups follow the selected schedule and keep conflicting manual items reachable',()=>{
  const run=app();
  run(`const draft={accident:{enabled:true},timeClass:{category:'II'}};
    const job={provider:'RCMP',draft:{RCMP:draft}};
    const rates=()=>serviceRates(job.provider,draft);
    const hourly=()=>rates().filter(r=>r.type==='per_hour');`);
  assert.equal(run('rateClassLabel(job)'),'Accident · ICBC · CAT II');
  assert.equal(run('hourly().length'),4);
  assert.ok(run("hourly().every(r=>r.label.startsWith('Cat II · ') && rateGroup(r)==='Time')"));
  assert.ok(run("rates().some(r=>rateGroup(r)==='Storage')"));
  assert.ok(run("draft['Cat I · Standby']={include:true,qty:1};hourly().some(r=>r.label==='Cat I · Standby')"));
  assert.equal(run("delete draft.accident;draft.rcmpClass={band:0};rateClassLabel(job)"),'Impound · GVW ≤3,000 kg');
  assert.ok(run("rates().every(r=>r.band===0) && rates().some(r=>r.service==='Hook up' && rateGroup(r)==='Tow & service')"));
});
