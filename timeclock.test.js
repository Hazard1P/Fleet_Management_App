const test=require('node:test');
const assert=require('node:assert/strict');
const {scheduledWork,clockChange,workTotals}=require('./timeclock');

test('overnight work matches the previous start day even on a day off',()=>{
  const night={date:'2026-07-23',start:'17:00',end:'03:00'};
  const schedule=[night,{date:'2026-07-24',off:true}];
  assert.equal(scheduledWork(schedule,Date.parse('2026-07-24T02:30:00-07:00')),night);
  assert.equal(scheduledWork(schedule,Date.parse('2026-07-24T03:00:00-07:00')),null);
});

test('the server timestamps shifts, preserves the truck, and requires matching odometer readings',()=>{
  const start=clockChange(null,{action:'start',truck:'T7',reading:12,start:10},null,20);
  assert.equal(start.start,20);
  assert.throws(()=>clockChange(start,{action:'end'},null,30));
  const end=clockChange(start,{action:'end',truck:'T5',reading:20,note:'Early release'},null,30);
  assert.equal(end.truck,'T7');
  assert.equal(end.endNote,'Early release');
  assert.equal(end.end,30);
});

test('work started during a shift counts once and draft money stays separate',()=>{
  const calls=[
    {received:1,workStartedAt:100,status:'Delivered',invoiceStatus:'Paid',revenue:{total:53.58}},
    {received:101,status:'Historical',invoiceStatus:'Invoiced',revenue:{total:500}},
    {received:120,status:'Completed',invoiceStatus:'Draft',revenue:{total:60}},
    {received:199,status:'Received'},
    {received:200,status:'Received'}
  ];
  assert.deepEqual(workTotals({start:100,end:200},calls),{calls:3,completed:2,billed:5358,drafts:6000,due:1});
  assert.equal(workTotals({start:200},calls).calls,1);
});

const {shiftAccounting,accountingCsv,accountingText,accountingLocalTime}=require('./timeclock');
test('accounting report allocates overnight work once and leaves financial sources separate',()=>{
  const start=Date.parse('2026-12-25T17:00:00-07:00'),end=Date.parse('2026-12-26T03:00:00-07:00');
  const work={start,end,truck:'T7'};
  const calls=[
    {id:'001',jobNumber:'0008',received:start-1000,workStartedAt:start,status:'Completed',invoiceStatus:'Paid',payment:{invoiceNumber:'0009'},revenue:{total:53.58}},
    {id:'002',jobNumber:'J2',received:start+1,status:'Delivered',invoiceStatus:'Invoiced',payment:{invoiceNumber:'INV2'},revenue:{total:72}},
    {id:'003',received:start+2,status:'Completed',invoiceStatus:'Draft',payment:{invoiceNumber:'INV3'},revenue:{total:15}},
    {id:'004',received:start+3,status:'Completed',invoiceEvidence:{number:'INV4',total:99}},
    {id:'005',received:start+4,status:'Historical',invoiceEvidence:{number:'INV5',total:500}},
    {id:'006',received:start+5,status:'Received'},
    {id:'007',received:end,status:'Received'},
    {id:'008',received:start-1,status:'Completed'},
    {id:'TEMP-abc',dispatchNumber:'009',jobNumber:'J9',received:start+6,status:'Completed',payment:{invoiceNumber:'INV9'},revenue:{total:25}}
  ];
  const snapshot=JSON.stringify(calls);
  const result=shiftAccounting(work,calls);
  assert.deepEqual(result.rows.map(row=>row.call),['001','002','003','004','005','006','009']);
  assert.deepEqual(result.totals,{invoiced:7200,paid:5358,draft:4000,evidence:9900,review:2});
  assert.equal(result.rows[0].jobNumber,'0008');
  assert.equal(result.rows[0].invoice,'0009');
  assert.ok(result.rows.find(row=>row.call==='005').flags.includes('Imported only · verify worked'));
  assert.equal(JSON.stringify(calls),snapshot);
  assert.equal(shiftAccounting({start,end:start},calls).rows.length,0);
  assert.equal(shiftAccounting({start:end},calls,end+1).rows[0].call,'007');
  const out=accountingCsv(work,result);
  assert.match(out,/"001","0008","001"/);
  assert.match(out,/"0009"/);
  assert.match(accountingText(work,result),/Call 001 \| Job 0008 \| Invoice 0009/);
});

test('duplicate or conflicting invoice references are flagged across shifts and excluded from totals',()=>{
  const work={start:100,end:200};
  const calls=[
    {id:'1',received:110,invoiceStatus:'Invoiced',payment:{invoiceNumber:'X'},revenue:{total:20}},
    {id:'2',received:99,invoiceStatus:'Paid',payment:{invoiceNumber:'x'},revenue:{total:20}},
    {id:'3',received:120,payment:{invoiceNumber:'Y'},invoiceEvidence:{number:'Z',total:20},revenue:{total:15}},
    {id:'4',received:130,invoiceEvidence:{number:'Q',total:20},shiftSending:true},
    {id:'5',received:140,payment:{invoiceNumber:'P'},invoiceStatus:'Paid'},
  ];
  const report=shiftAccounting(work,calls);
  assert.deepEqual(report.totals,{invoiced:0,paid:0,draft:0,evidence:0,review:4});
  assert.ok(report.rows[0].flags.includes('Conflicting or duplicated invoice number'));
  assert.ok(report.rows[1].flags.includes('Saved and prior invoice totals differ'));
  assert.ok(report.rows[2].flags.includes('Sending unconfirmed · check Gmail Sent'));
});

test('report CSV escapes formula cells, omits private customer data, and preserves identifier strings',()=>{
  const work={start:100,end:200,truck:'=HYPERLINK("bad")'};
  const report=shiftAccounting(work,[{id:'0001',jobNumber:'+42',received:110,payment:{invoiceNumber:'@fake'},customer:'PRIVATE CUSTOMER',phone:'PRIVATE PHONE',location:'PRIVATE ADDRESS'}]);
  const csv=accountingCsv(work,report);
  assert.match(csv,/"'=HYPERLINK/);assert.match(csv,/"'\+42"/);assert.match(csv,/"'@fake"/);
  assert.match(csv,/"0001"/);assert.doesNotMatch(csv,/PRIVATE/);
  assert.doesNotMatch(accountingText(work,report),/PRIVATE/);
});

test('manual report boundaries use Vancouver time and reject DST ambiguity',()=>{
  assert.equal(accountingLocalTime('2025-12-25T17:00'),Date.parse('2025-12-25T17:00:00-08:00'));
  assert.equal(accountingLocalTime('2026-07-25T17:00'),Date.parse('2026-07-25T17:00:00-07:00'));
  assert.equal(accountingLocalTime('2025-03-09T02:30'),null);
  assert.equal(accountingLocalTime('2025-11-02T01:30'),null);
  assert.equal(accountingLocalTime('2026-02-30T12:00'),null);
});

const {shiftSummaryMessage,deliverShiftSummary}=require('./timeclock');
test('shift summary is a new email to the shared photo recipient with exact text and CSV attachment',()=>{
  const start=Date.parse('2026-12-25T17:00:00-07:00'),end=start+8*3600000;
  const work={start,end,truck:'T7\r\nBcc: attacker@example.invalid'};
  const report=shiftAccounting(work,[{id:'0001',jobNumber:'0002',received:start+1,status:'Completed',payment:{invoiceNumber:'0003'},revenue:{total:10},customer:'PRIVATE CUSTOMER',originalFrom:'customer@example.invalid',photoSending:true}]);
  const msg=shiftSummaryMessage(work,report,end+1);
  assert.equal(msg.to,require('./gmail').odometerAddress);
  const mime=Buffer.from(msg.raw,'base64url').toString();
  const headers=mime.split('\r\n\r\n')[0];
  assert.match(headers,/^To: dispatch@rustystowingltd.com\r\nSubject: Tonks Towing - Shift summary/);
  assert.doesNotMatch(headers,/Bcc:|attacker|In-Reply-To|References:/i);
  assert.match(mime,/Content-Type: text\/csv; charset=UTF-8/);
  assert.match(mime,/filename="fleet-shift-/);
  const parts=mime.split('--fleet_shift_summary').slice(1,3).map(part=>Buffer.from(part.split('\r\n\r\n')[1],'base64').toString('utf8'));
  assert.match(parts[0],/Call 0001 \| Job 0002 \| Invoice 0003/);
  assert.match(parts[1],/"0001","0002","0001"/);
  assert.doesNotMatch(parts.join(''),/PRIVATE CUSTOMER|customer@example.invalid|photoSending/);
  assert.throws(()=>shiftSummaryMessage({start,truck:'T7'},report,end),/closed shift/);
  assert.throws(()=>shiftSummaryMessage({start,end},report,start),/closed shift/);
});

test('shift email requires a verified current account, checks sent duplicates and sends once only after review',async()=>{
  const message={to:'dispatch@rustystowingltd.com',subject:'Tonks Towing - Shift summary - test',raw:'synthetic'};
  let current=true,calls=[],duplicate=false,repeat=false,attempts=0;
  const context={current:()=>current,check:async()=>calls.push('check'),sync:async()=>calls.push('sync'),
    request:async(path,body)=>{calls.push([path,body]);return body?{id:'synthetic-id'}:duplicate?{messages:[{id:'old'}]}:{};},
    repeat:()=>repeat,attempted:false,markAttempt:()=>attempts++};
  assert.equal(await deliverShiftSummary(message,context),'synthetic-id');
  assert.equal(calls[0],'check');assert.equal(calls[1],'sync');
  assert.match(decodeURIComponent(calls[2][0]),/in:sent to:dispatch@rustystowingltd.com subject:/);
  assert.deepEqual(calls[3],['messages/send',{raw:'synthetic'}]);assert.equal(attempts,1);
  calls=[];duplicate=true;assert.equal(await deliverShiftSummary(message,context),null);assert.equal(attempts,1);
  duplicate=false;assert.equal(await deliverShiftSummary(message,{...context,attempted:true}),null);assert.equal(attempts,1);
  await assert.rejects(deliverShiftSummary(message,{...context,check:async()=>{throw Error('Wrong Gmail account');}}),/Wrong Gmail account/);assert.equal(attempts,1);
  await assert.rejects(deliverShiftSummary(message,{...context,sync:async()=>{current=false;}}),/account changed/);assert.equal(attempts,1);
  current=true;await assert.rejects(deliverShiftSummary(message,{...context,request:async(path,body)=>{if(body)throw Error('offline');return {};}}),/Check Gmail Sent/);assert.equal(attempts,2);
  current=true;repeat=true;duplicate=true;assert.equal(await deliverShiftSummary(message,context),'synthetic-id');assert.equal(attempts,3);
});

const {accountingRowsForView}=require('./timeclock');
test('accounting filters search all three reference types without reducing exported totals or records',()=>{
  const work={start:100,end:200,truck:'T1'};
  const report=shiftAccounting(work,[
    {id:'001',jobNumber:'J-07',received:110,status:'Completed',payment:{invoiceNumber:'0009'},revenue:{total:10}},
    {id:'002',received:120,status:'Received'},
    {id:'003',jobNumber:'J-08',received:130,status:'Completed',invoiceEvidence:{number:'INV3',total:20}}
  ]);
  assert.deepEqual(accountingRowsForView(report.rows,'all','j-07').map(row=>row.call),['001']);
  assert.deepEqual(accountingRowsForView(report.rows,'all','0009').map(row=>row.call),['001']);
  assert.deepEqual(accountingRowsForView(report.rows,'review').map(row=>row.call),['002']);
  assert.deepEqual(accountingRowsForView(report.rows,'missing').map(row=>row.call),['002']);
  assert.deepEqual(accountingRowsForView(report.rows,'all','inv3').map(row=>row.call),['003']);
  assert.equal(report.totals.draft,1000);assert.equal(report.rows.length,3);
  assert.match(accountingCsv(work,report),/"003"/);
});

test('clock-out review selects only this overnight shift and separates open and uncertain work',()=>{
  const {shiftCloseout}=require('./timeclock');
  const start=Date.parse('2026-07-23T17:00:00-07:00'),end=Date.parse('2026-07-24T03:00:00-07:00');
  const call=(id,extra={})=>({id,status:'Completed',received:start+1,...extra});
  const jobs=[call('before',{workStartedAt:start-1}),call('at-end',{received:end}),
    call('first',{received:start-100,events:[{at:start}]}),call('last',{workStartedAt:end-1}),
    call('open',{status:'En route'}),call('sent',{invoiceSent:{at:end}}),
    call('paid',{invoiceStatus:'Paid'}),call('linked',{invoiceEvidence:{number:'777'}}),
    call('import',{status:'Historical'}),call('released',{dispatchChange:{decision:'released'}}),
    call('old',{previousInvoices:[{status:'Invoiced'}]}),call('check',{shiftSending:start})];
  const snapshot=JSON.stringify(jobs);
  assert.deepEqual(shiftCloseout({start,end},jobs),{pending:['first','last'],active:['open'],uncertain:['check']});
  assert.equal(workTotals({start,end},jobs).due,2);
  assert.equal(JSON.stringify(jobs),snapshot);
});

test('a stale or different account cannot close the newly active shift',async()=>{
  const {clockRequest}=require('./timeclock');
  let writes=0;
  const store={sync:async(key,version,changes)=>{
    if(changes.length) writes++;
    return key==='timeclock:driver'?{revision:4,changes:[{version:4,call:{id:'clock',active:{start:1,opening:null}}}]}:{revision:0,changes:[]};
  }};
  assert.equal(await clockRequest(store,'driver',{action:'end',version:2},status=>status),409);
  assert.equal(await clockRequest(store,'other',{action:'end',version:4},status=>status),409);
  assert.equal(writes,0);
});

test('scheduled end reminder follows overnight Vancouver plans and never clocks out an operator',()=>{
  const {plannedEndReached}=require('./timeclock');
  const work={plan:{date:'2026-07-23',start:'17:00',end:'03:00'}};
  const end=Date.parse('2026-07-24T03:00:00-07:00');
  assert.equal(plannedEndReached(work,end-1),false);
  assert.equal(plannedEndReached(work,end),true);
  assert.equal(work.end,undefined);
  assert.equal(plannedEndReached({...work,end},end),false);
  assert.equal(plannedEndReached({plan:{...work.plan,end:null}},end),false);
});

test('shift accounting explains clock discrepancy and exports saved task detail without adding charges',()=>{
  const work={start:100,end:200};
  const jobs=[
    {id:'1',jobNumber:'j1',received:100,status:'Completed',invoiceStatus:'Paid',timeRevision:1,
      payment:{invoiceNumber:'A'},revenue:{total:10,lines:[{subtotal:9}],
        times:[['Standby','00:10:00'],['Scene','01:00:00'],['Recovery','00:00:00'],['Private','01:00:00']]}},
    {id:'2',received:101,status:'Delivered',invoiceStatus:'Invoiced',revenue:{total:15}},
    {id:'3',dispatchNumber:'1',jobNumber:' J1 ',received:200}
  ];
  const report=shiftAccounting(work,jobs);
  assert.equal(report.clockBilled,2500);
  assert.equal(report.totals.paid,1000);
  assert.equal(report.totals.review,1);
  const msg=shiftSummaryMessage(work,report,201);
  assert.match(msg.body,/Paid plus invoiced: \$10.00/);
  assert.match(msg.body,/Clock shows \$25.00/);
  assert.match(msg.body,/Excluded from totals/);
  for(const out of [msg.body,msg.csv]){
    assert.match(out,/Duplicate call number.*Duplicate job number/);
    assert.match(out,/Clock changed.*Check saved items/);
    assert.match(out,/Standby actual 00:10:00/);
    assert.doesNotMatch(out,/Scene|Private|Recovery/);
  }
});

test('summary stops on malformed Sent results, late repeat warning or missing send id',async()=>{
  let marked=0;
  const ctx={current:()=>true,check:async()=>{},sync:async()=>{},repeat:()=>false,
    attempted:()=>false,markAttempt:()=>marked++,request:async()=>({messages:'invalid'})};
  await assert.rejects(deliverShiftSummary({},ctx),/Nothing sent/);
  ctx.request=async()=>({});
  assert.equal(await deliverShiftSummary({}, {...ctx,attempted:()=>true}),null);
  assert.equal(marked,0);
  await assert.rejects(deliverShiftSummary({},ctx),/unconfirmed/);
  assert.equal(marked,1);
});

test('late overnight correction keeps one active clock and reconciles history and preview',async t=>{
  const {clockRequest,shiftSummaryMessage}=require('./timeclock');
  const store=require('./server').sqliteStore(':memory:');
  t.after(()=>store.close());
  const start=accountingLocalTime('2025-07-04T22:00'),hour=3600000;
  let now=start-2*hour;
  t.mock.method(Date,'now',()=>now);
  let version=0;
  async function apply(action,props={},expected=200) {
    return clockRequest(store,'synthetic',{version,action,...props},(status,data)=>{
      assert.equal(status,expected);
      if (status===200) version=data.version;
      return data;
    });
  }
  const correct=(localStart,status)=>apply('correctStart',{localStart},status);
  await correct('2025-07-04T19:00',400);
  await apply('start',{truck:'Prior'});
  now=start;
  const prior=await apply('end');
  now=start+2*hour;
  const original=(await apply('start',{truck:'Test',checks:['lights'],note:'Check-in',reading:10})).active;
  now+=3*hour;
  for (const bad of ['2025-02-30T01:10','2025-03-09T02:30','2025-11-02T01:30','2025-07-05T04:00','2025-07-05T01:00',null])
    await correct(bad,400);
  assert.equal((await correct('2025-07-04T21:59',400)).error,'OVERLAP');
  await correct('2025-07-04T23:00');
  const {active,history}=await correct('2025-07-04T22:00');
  assert.deepEqual(history,prior.history);
  assert.deepEqual(active,{...original,start,clockedInAt:original.start,corrections:[
    {from:original.start,to:start+hour,at:now,by:'synthetic'},
    {from:start+hour,to:start,at:now,by:'synthetic'}]});
  const jobs=[{id:'101',received:start-1,workStartedAt:start,status:'Completed',payment:{invoiceNumber:'INV-A'},invoiceStatus:'Paid',revenue:{total:42}},
    {id:'102',received:start+3*hour,status:'Received'},{id:'C',received:start-1},{id:'D',received:now}];
  const snapshot=structuredClone(jobs);
  const closed=await apply('end',{reading:20});
  assert.equal(closed.active,null);
  const work=closed.history[0];
  assert.equal(work.end-work.start,5*hour);
  assert.deepEqual(work.corrections,active.corrections);
  const report=shiftAccounting(work,jobs);
  assert.deepEqual(report.rows.map(row=>row.call),['101','102']);
  assert.equal(report.totals.paid,4200);
  assert.equal(workTotals(work,jobs).billed,4200);
  const preview=shiftSummaryMessage(work,report);
  assert.match(preview.subject,/2025-07-04 22:00 to 2025-07-05 03:00/);
  assert.equal(preview.csv.split('INV-A').length,2);
  assert.deepEqual(jobs,snapshot);
  await correct('2025-07-04T22:00',400);
});

test('shift review isolates repeated records, job numbers and provider calls without merging different payers',()=>{
  const work={start:100,end:200,truck:'TEST'};
  const jobs=Array.from({length:11},(_,i)=>({id:'T'+i,dispatchNumber:'00'+i,jobNumber:'J'+i,provider:'Sykes',
    received:100+i,status:'Delivered',payment:{invoiceNumber:'I'+i},invoiceStatus:'Invoiced',revenue:{total:10.15}}));
  jobs[1].dispatchNumber=jobs[0].dispatchNumber;
  jobs[3].jobNumber='j2';
  jobs[5].id=jobs[4].id;
  jobs[6].provider='BCAA';jobs[6].dispatchNumber=jobs[0].dispatchNumber;
  jobs[7].shiftSending=123;
  jobs[8].invoiceStatus='Draft';
  delete jobs[9].payment;
  jobs[10].invoiceStatus='Paid';
  const snapshot=JSON.stringify(jobs);
  const report=shiftAccounting(work,jobs);
  assert.deepEqual(report.totals,{paid:1015,invoiced:1015,draft:1015,evidence:0,review:8});
  for (const [filter,n] of Object.entries({duplicate:6,uncertain:1,missing:1,unbilled:1,excluded:8}))
    assert.equal(accountingRowsForView(report.rows,filter).length,n);
  const msg=shiftSummaryMessage(work,report,201);
  assert.equal(msg.csv,'\ufeff'+accountingCsv(work,report,201));
  assert.equal(msg.body,accountingText(work,report,201));
  assert.match(msg.body,/Paid plus invoiced: \$20\.30 CAD/);
  assert.equal(msg.csv.match(/"20\.30"/g).length,1);
  assert.equal(JSON.stringify(jobs),snapshot);
  const empty=accountingCsv(work,shiftAccounting(work,[])).split('\r\n');
  assert.equal(empty[0].split(',').length,empty[1].split(',').length);
});
