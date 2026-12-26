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
