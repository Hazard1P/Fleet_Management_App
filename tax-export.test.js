const test=require('node:test');
const assert=require('node:assert/strict');
const {taxBounds,taxLocal,taxCallRecords,taxCallCsv,taxShiftCsv,taxExpenseTemplate}=require('./tax-export');

test('tax periods use Vancouver dates and reject impossible or reversed ranges',()=>{
  assert.equal(taxLocal(Date.parse('2026-01-01T07:59:00Z')),'2025-12-31');
  assert.equal(taxLocal(Date.parse('2026-01-01T08:00:00Z')),'2026-01-01');
  assert.equal(taxBounds('2026-02-30','2026-12-31'),null);
  assert.equal(taxBounds('2026-12-31','2026-01-01'),null);
  assert.deepEqual(taxBounds('2026-01-01','2026-12-31'),['2026-01-01','2026-12-31']);
});

test('call reconciliation includes cross-year, prior evidence, duplicate references, missing dates and replacement history without fabricating personal pay',()=>{
  const inYear=Date.parse('2026-06-10T12:00:00-07:00');
  const previous=Date.parse('2025-12-31T22:00:00-08:00');
  const next=Date.parse('2027-01-01T01:00:00-07:00');
  const jobs=[{id:'0001',jobNumber:'0002',provider:'BCAA',received:previous,workStartedAt:inYear,status:'Completed',events:[{phase:'Stop',at:inYear}],invoiceStatus:'Paid',payment:{invoiceNumber:'0003',type:'Cash',authorization:'SECRET AUTH',slip:'SECRET SLIP'},invoiceSent:{at:next,to:'PRIVATE EMAIL'},revenue:{total:50},previousInvoices:[{at:inYear,invoice:{total:500}}],invoiceEvidence:{number:'0003',total:48,sentAt:inYear},customer:'PRIVATE CUSTOMER',phone:'PRIVATE PHONE',location:'PRIVATE ADDRESS',mileage:{start:12,end:14}},
    {id:'0004',received:inYear,status:'Historical',invoiceEvidence:{number:'0003',total:50,sentAt:inYear}},
    {id:'0005',received:previous,status:'Received'},
    {id:'TEMP-undated',status:'Received'},
    {id:'0004',received:inYear,status:'Historical',invoiceEvidence:{number:'0003',total:50,sentAt:inYear}}];
  const bounds=['2026-01-01','2026-12-31'];const rows=taxCallRecords(jobs,bounds);
  assert.deepEqual(rows.map(r=>r.id),['0001','0004','TEMP-undated']);
  assert.equal(rows[0].amount,'50.00');assert.equal(rows[0].evidence,'48.00');assert.equal(rows[0].km,'2.00');
  for(const flag of ['Cross-period record','Replacement invoice history','Invoice reference conflict','Saved and prior invoice totals differ','Marked paid; actual payment'])assert.ok(rows[0].flags.some(f=>f.includes(flag)),flag);
  assert.ok(rows[1].flags.some(f=>f.includes('Duplicate record ID')));
  assert.ok(rows[2].flags.some(f=>f.includes('No reliable date')));
  const csv=taxCallCsv(rows,bounds);assert.match(csv,/"0001","0002","0003"/);assert.match(csv,/"50.00","48.00","12","14","2.00","","","",""/);
  assert.doesNotMatch(csv,/PRIVATE|SECRET|500\.00/);assert.match(csv,/not personal earnings/);
});

test('shift/pay export preserves original cross-period times, flags allocation, excludes active shifts and leaves pay blank',()=>{
  const start=Date.parse('2025-12-31T17:00-08:00'),end=Date.parse('2026-01-01T03:00-08:00');
  const csv=taxShiftCsv([{truck:'T1',start,end,opening:100,closing:125,startNote:'PRIVATE NOTE'}, {truck:'T2',start:end,opening:0}],['2026-01-01','2026-12-31']);
  assert.match(csv,/"T1","2025-12-31 17:00","2026-01-01 03:00","10.00","100","125","25.00","","",""/);
  assert.match(csv,/Cross-period shift/);assert.doesNotMatch(csv,/PRIVATE NOTE|"T2"/);
});

test('expense template has no invented income or expense rows; CSV neutralizes spreadsheet formulas',()=>{
  assert.equal(taxExpenseTemplate().trim().split('\r\n').length,1);
  assert.match(taxExpenseTemplate(),/"Date","Description","Category","Amount CAD"/);
  const rows=taxCallRecords([{id:'001',jobNumber:'=BAD()',received:Date.parse('2026-06-10T12:00Z')}],['2026-01-01','2026-12-31']);
  assert.match(taxCallCsv(rows,['2026-01-01','2026-12-31']),/"'=BAD\(\)"/);
});
