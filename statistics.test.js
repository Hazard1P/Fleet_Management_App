const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const context=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}}});
for (const file of ['rates.js','schedule.js','calls.js','photos.js','main.js','statistics.js'])
  vm.runInContext(fs.readFileSync(file,'utf8'),context);
const {operatorReport,reportBounds,statisticsDate}=context;

test('Vancouver receipt periods include both endpoints and start weeks on Monday',()=>{
  assert.equal(statisticsDate(Date.parse('2026-01-01T07:59Z')),'2025-12-31');
  assert.equal(statisticsDate(Date.parse('2026-01-01T08:00Z')),'2026-01-01');
  assert.deepEqual([...reportBounds('week','2026-01-01')],['2025-12-29','2026-01-01']);
  assert.equal(reportBounds('custom','2026-01-01','2026-02-01','2026-01-01'),null);
});

test('only current paid and invoiced totals contribute to provider revenue',()=>{
  const received=Date.parse('2026-01-01T08:00Z');
  const call={received,provider:'BCAA',status:'Delivered',revenue:{total:19.46},previousInvoices:[{invoice:{total:200}}]};
  const report=operatorReport([
    {...call,invoiceStatus:'Paid'}, {...call,invoiceStatus:'Invoiced'},
    {...call,invoiceStatus:'Draft',payment:{type:'Cash'}},
    {...call,invoiceStatus:'Paid',received:received-1},
    {received,status:'Historical'}, {received,status:'Received'}
  ],['2026-01-01','2026-01-01']);
  assert.equal(report.billed,3892);
  assert.equal(report.providers.get('BCAA'),3892);
  assert.equal(report.drafts,1946);
  assert.equal(report.paid,1946);
  assert.equal(report.outstanding,1946);
  assert.equal(report.completed,3);
  assert.equal(report.unbilled,1);
  assert.equal(report.active,1);
  assert.equal(report.imported,1);
});

test('completed work sums recorded intervals and valid odometers only',()=>{
  const events=['En route','On scene','Standby','Recovery','Stop'].map((phase,i)=>({phase,at:i*60000}));
  const report=operatorReport([{status:'Completed',events,mileage:{start:20,end:23.52}},
    {status:'Delivered',mileage:{start:123,end:111}},{status:'On scene',events}],reportBounds('all'));
  assert.equal(report.km,3.52);
  assert.equal(report.readings,1);
  assert.equal(report.travel,60000);
  assert.equal(report.scene,180000);
  assert.equal(report.standby,60000);
  assert.equal(report.recovery,60000);
});

test('released calls stay visible without inflating completed work or outstanding billing',()=>{
  const report=operatorReport([{received:Date.parse('2026-01-01T08:00Z'),status:'En route',
    dispatchChange:{decision:'released'},revenue:{total:100}}],['2026-01-01','2026-01-01']);
  assert.equal(report.released,1);
  assert.equal(report.completed+report.active+report.unbilled+report.drafts,0);
});
