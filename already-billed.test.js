const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
function app(){
 const context=vm.createContext({window:{addEventListener(){}},document:{addEventListener(){}},
  account:{user:{owner:'owner'},blocked:false,syncFailed:false},atob,btoa,TextEncoder,TextDecoder});
 for(const file of ['rates.js','calls.js','record.js','main.js','gmail.js']) vm.runInContext(fs.readFileSync(file,'utf8'),context);
 const run=code=>vm.runInContext(code,context);
 run(`var job={id:'000123',provider:'Sykes',status:'Completed',invoiceStatus:'Draft',received:1000,shiftPending:true,
  originalMessageId:'source',originalThreadId:'thread1',originalFrom:'dispatch@example.test',
  payment:{invoiceNumber:'TEST8400'}, draft:{Sykes:{}},events:[{phase:'Stop',at:2000}]};
 job.draft.Sykes[defaultRates.Sykes[1].key]={include:true,qty:1,overridePrice:63};
 job.revenue={...calculateTotal(job.provider,job.draft),details:invoiceDetailsFor(job),times:callRows(job)};
 var other=JSON.parse(JSON.stringify(job));other.id='000124';other.payment.invoiceNumber='TEST8401';other.revenue.details=invoiceDetailsFor(other);
 state.jobs=[job,other];state.invoiceJobId=job.id;`);
 return {context,run};
}
test('manual confirmation keeps exact saved data, removes only matching invoice and blocks every send path',()=>{
 const {run}=app();
 assert.equal(run('shiftRows(state.jobs).length'),2);
 assert.equal(run('canMarkAlreadyBilled(job,state.jobs)'),true);
 const original=run('JSON.stringify([job.revenue,job.payment,job.events,job.received,other])');
 assert.equal(run('markAlreadyBilled(job,state.jobs,4000)'),true);
 assert.equal(run('JSON.stringify([job.revenue,job.payment,job.events,job.received,other])'),original);
 assert.equal(run('job.invoiceStatus'),'Invoiced');
 assert.equal(run('job.manualBilledReceipt.method'),'operator-confirmed');
 assert.equal(run('job.manualBilledReceipt.total'),63);
 assert.equal(run('job.invoiceSent'),undefined);
 assert.equal(run('shiftRows(state.jobs)[0].job.id'),'000124');
 assert.equal(run('jobsForReview(state.jobs)[0].id'),'000124');
 assert.match(run('invoiceProblem(job)'),/Already billed/);
 assert.match(run("bulkInvoices(state.jobs,[job.id])[0].problem"),/Already billed/);
 assert.equal(run('pastCalls(state.jobs).find(x=>x.job===job).group'),'Invoiced');
 assert.equal(run('saveCallInvoice(job,{total:1,lines:[]})'),false);
 assert.equal(run('job.revenue.total'),63);
 assert.equal(run('markAlreadyBilled(job,state.jobs,5000)'),false);
 run("job.invoiceStatus='Draft'"); // marker remains fail-closed even if status is reset
 assert.equal(run('shiftRows(state.jobs).length'),1);
 assert.equal(run('jobsForReview(state.jobs).length'),1);
 assert.match(run('invoiceProblem(job)'),/Already billed/);
});
test('unsafe or unresolved candidates are not dismissible',()=>{
 const {run}=app();
 for(const change of ["job.status='Received'","job.shiftSending=3","job.timeRevision=2","job.payment.invoiceNumber=''","other.payment.invoiceNumber=job.payment.invoiceNumber","job.invoiceEvidence={total:30}"]) {
   const original=run('JSON.stringify([job,other])');
   run(change);
   const blocked=run('JSON.stringify([job,other])');
   assert.equal(run('markAlreadyBilled(job,state.jobs,4000)'),false,change);
   assert.equal(run('JSON.stringify([job,other])'),blocked);
   run('var restore='+original+';job=restore[0];other=restore[1];state.jobs=[job,other]');
 }
});
test('operator prompt decline and changed account fail closed, verified sync persists one attestation',async()=>{
 const {run,context}=app();let writes=0,accept=false,switchOwner=false;
 context.confirm=()=>accept;
 context.persistState=()=>writes++;
 context.renderInvoice=context.renderJobs=context.renderSnapshot=context.renderShift=()=>{};
 context.syncCalls=async()=>{if(switchOwner)context.account.user={owner:'other'};};
 context.pendingCalls=()=>[];
 const output={};
 await context.clearAlreadyBilled(context.job,output);
 assert.equal(run('job.invoiceStatus'),'Draft');assert.equal(writes,0);
 accept=true;switchOwner=true;await context.clearAlreadyBilled(context.job,output);
 assert.equal(run('job.invoiceStatus'),'Draft');assert.equal(writes,0);
 switchOwner=false;context.account.user={owner:'owner'};
 await context.clearAlreadyBilled(context.job,output);
 assert.equal(run('job.invoiceStatus'),'Invoiced');assert.equal(writes,1);
 assert.match(output.textContent,/removed from pending/);
});
test('manual receipt blocks the original direct send and bulk selection after reload',()=>{
 assert.match(fs.readFileSync('gmail.js','utf8'),/function invoiceProblem\(job\) \{\s*if \(job.manualBilledReceipt\)/);
 assert.match(fs.readFileSync('operations.html','utf8'),/id="alreadyBilled"[^>]*>Clear call</);
 assert.match(fs.readFileSync('main.js','utf8'),/textContent:'Clear call'/);
});
