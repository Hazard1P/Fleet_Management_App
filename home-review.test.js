const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');

test('aggregate review counts calls once and retains all off-Home review actions',()=>{
  const context=vm.createContext({window:{addEventListener(){}},document:{addEventListener(){}}});
  for (const file of ['rates.js','calls.js','record.js','main.js'])
    vm.runInContext(fs.readFileSync(file,'utf8'),context);
  const jobs=Array.from({length:6},(_,i)=>({id:'closed'+i,status:'Delivered',invoiceStatus:i?'Paid':'Draft'}));
  jobs[1].photoSending={at:1};
  jobs[2].shiftSending=2;
  jobs[2].photoSending={at:2};
  jobs.push({id:'live',status:'Received'});
  const original=JSON.stringify(jobs);
  assert.deepEqual(Array.from(context.driverQueue(jobs).active,j=>j.id),['live']);
  const review=context.jobsForReview(jobs);
  assert.deepEqual(Array.from(review,j=>j.id),['closed0','closed1','closed2']);
  assert.equal(review.flatMap(j=>context.reviewActions(j)).map(a=>a[0]).join(','),'billing,photos,photos,invoice');
  assert.equal(JSON.stringify(jobs),original);
});
