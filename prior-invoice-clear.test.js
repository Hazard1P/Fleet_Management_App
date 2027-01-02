const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');

function app(){
 const status={textContent:''},summary={textContent:''},scan={},unlink={};
 const panel={dataset:{},open:true,querySelector(selector){return {'[role=status]':status,'.find-prior':scan,'.unlink-prior':unlink,'summary':summary}[selector]}};
 const document={addEventListener(){},querySelector(selector){return selector==='#clock'?{}:selector==='#invoiceAssociation'?panel:null;}};
 const context=vm.createContext({window:{addEventListener(){}},document,account:{user:{owner:'synthetic'},blocked:false},atob,btoa,TextEncoder,TextDecoder});
 for(const file of ['rates.js','calls.js','record.js','main.js','gmail.js']) vm.runInContext(fs.readFileSync(file,'utf8'),context);
 const run=code=>vm.runInContext(code,context);
 run(`var job={id:'000123',provider:'Sykes',status:'Completed',invoiceStatus:'Draft',received:1000,shiftPending:true,
    originalMessageId:'source',originalThreadId:'thread1',originalFrom:'dispatch@example.test',
    payment:{invoiceNumber:'TEST8400'}, draft:{Sykes:{}},events:[{phase:'Stop',at:2000}]};
  job.draft.Sykes[defaultRates.Sykes[1].key]={include:true,qty:1,overridePrice:63};
  job.revenue={...calculateTotal(job.provider,job.draft),details:invoiceDetailsFor(job),times:callRows(job)};
  var source={id:'source',direction:'Received',threadId:'thread1',at:1000,text:'Synthetic dispatch'};
  var sent={id:'sent1',direction:'Sent',threadId:'thread1',party:'dispatch@example.test',at:3000,
    text:'Tonks Towing · Call 000123\\nTonks invoice #TEST8400\\nTotal CAD · $63.00'};
  var evidence=existingInvoiceEvidence(job,[source,sent]).evidence;
  state.jobs=[job]; state.invoiceJobId=job.id;`);
 return {context,run,status,panel,scan,unlink};
}
test('matching saved prior invoice clears only the pending invoice, never financial history',()=>{
 const {run}=app();
 assert.equal(run('shiftRows([job])[0].problem'),'');
 assert.equal(run('pendingShiftInvoice(job)'),true);
 assert.equal(run('jobsForReview([job]).length'),1);
 assert.equal(run('job.revenue.total'),63);
 assert.equal(run('matchingPriorInvoice(job,evidence,[job])'),true);
 const history=run('JSON.stringify([job.revenue,job.events,job.payment,job.received])');
 assert.equal(run('confirmPriorInvoice(job,evidence,[job],4000)'),true);
 assert.equal(run('JSON.stringify([job.revenue,job.events,job.payment,job.received])'),history);
 assert.equal(run('job.invoiceStatus'),'Invoiced');
 assert.equal(run('job.invoiceSent'),undefined);
 assert.equal(run('job.priorInvoiceConfirmed.messageId'),'sent1');
 assert.equal(run('pendingShiftInvoice(job)'),false);
 assert.equal(run('shiftRows([job]).length'),0);
 assert.equal(run('jobsForReview([job]).length'),0);
 assert.equal(run('pastCalls([job])[0].group'),'Invoiced');
 assert.equal(run('confirmPriorInvoice(job,evidence,[job],5000)'),false);
});
test('wrong amount, reference, source, call, thread and duplicate references stay pending',()=>{
 const {run}=app();
 for(const change of ["total:62.99","number:'WRONG99'","sourceId:'other'","callNumber:'000124'","threadId:'other'","messageId:''","sentAt:1"]){
  const before=run('JSON.stringify(job)');
  assert.equal(run('confirmPriorInvoice(job,{...evidence,'+change+'},[job])'),false,change);
  assert.equal(run('JSON.stringify(job)'),before);
 }
 assert.equal(run("confirmPriorInvoice(job,evidence,[job,{id:'b',payment:{invoiceNumber:'test8400'}}])"),false);
 assert.equal(run('pendingShiftInvoice(job)'),true);
});
test('uncertain send, changed draft, and mismatched linked evidence cannot be cleared',()=>{
 const {run}=app();
 run('job.shiftSending={id:"uncertain"}');
 assert.equal(run('confirmPriorInvoice(job,evidence,[job])'),false);
 run('delete job.shiftSending;job.timeRevision=1');
 assert.equal(run('confirmPriorInvoice(job,evidence,[job])'),false);
 run('job.timeRevision=0;job.invoiceEvidence={...evidence,total:62}');
 assert.equal(run('confirmPriorInvoice(job,evidence,[job])'),false);
 run('job.invoiceEvidence={...evidence,linkedAt:3001}');
 assert.equal(run('confirmPriorInvoice(job,evidence,[job],4000)'),true);
 assert.equal(run('job.invoiceEvidence.linkedAt'),3001);
});
test('fresh Gmail check requires operator confirmation; no confirmation never clears',async()=>{
 const {context,run,scan,status,unlink}=app();
 let allowed=false, writes=0;
 context.confirm=()=>allowed;
 context.persistState=()=>writes++;
 context.renderSnapshot=context.renderInvoice=context.renderJobs=()=>{};
 context.account.callInbox={historyPage:async()=>({messages:[context.source,context.sent]})};
 run('showInvoiceAssociation(job)');
 await scan.onclick();
 assert.match(status.textContent,/Not confirmed/);
 assert.equal(run('job.invoiceStatus'),'Draft');
 assert.equal(writes,0);
 allowed=true;await scan.onclick();
 assert.equal(run('job.invoiceStatus'),'Invoiced');
 assert.equal(run('"invoiceSent" in job'),false);
 assert.equal(writes,1);
 run('showInvoiceAssociation(job)');
 assert.equal(unlink.disabled,true);
 assert.equal(run('jobsForReview([job]).length'),0);
});
