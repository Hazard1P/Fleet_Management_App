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
