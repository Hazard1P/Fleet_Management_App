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
 return {context,panel,status,summary,scan,unlink,run:code=>vm.runInContext(code,context)};
}
test('operator default never opens a completed or paid job, preserves explicit review',()=>{
 const {run,context}=app();
 const closed=[{id:'old1',received:8,status:'Completed',invoiceStatus:'Draft',revenue:{total:63}},{id:'old2',received:9,status:'Delivered',invoiceStatus:'Paid'}];
 const live={id:'live',received:1,status:'Received'};
 const original=JSON.stringify(closed);
 assert.equal(context.operatorInitialCall(closed,null,'old1'),null);
 assert.equal(context.operatorInitialCall(closed,'old1',null),'old1');
 assert.equal(context.operatorInitialCall([...closed,live],null,'old1'),'live');
 assert.equal(context.operatorInitialCall([...closed,live],'missing','old1'),null);
 context.jobs=closed;
 run('state.jobs=jobs;state.invoiceJobId=null');
 assert.equal(run('getInvoiceJob()'),null);
 run("state.invoiceJobId='old1'");
 assert.equal(run('getInvoiceJob().revenue.total'),63);
 assert.equal(JSON.stringify(closed),original);
});
test('repeat imported invoice prompt collapses for a saved draft without clearing receipt or amount',()=>{
 const {context,panel,status,summary,run}=app();
 const job={id:'synthetic',provider:'Sykes',status:'Completed',invoiceStatus:'Draft',revenue:{total:63},originalMessageId:'source',originalThreadId:'thread',mailFrom:'dispatch@example.test'};
 const original=JSON.stringify(job);context.job=job;
 run('showInvoiceAssociation(job)');
 assert.equal(panel.open,false);
 assert.equal(panel.hidden,false);
 assert.match(summary.textContent,/previously sent/);
 assert.equal(JSON.stringify(job),original);
 panel.open=true;status.textContent='No matching sent invoice found in the original dispatch thread.';
 run('showInvoiceAssociation(job)');
 assert.equal(panel.open,true);assert.match(status.textContent,/No matching/);
 run("job.originalThreadId='changed';showInvoiceAssociation(job)");
 assert.equal(panel.open,false);assert.match(status.textContent,/Find a previously/);
 run("job.shiftSending=1;showInvoiceAssociation(job)");
 assert.equal(panel.open,true);assert.match(summary.textContent,/unconfirmed/);
});
test('prior evidence remains visible and hold is not cleared',()=>{
 const {context,panel,summary,status,run,unlink}=app();
 context.job={id:'synthetic',provider:'Sykes',status:'Completed',originalMessageId:'source',mailFrom:'dispatch@example.test',invoiceEvidence:{messageId:'sent1',number:'ABC123',sentAt:1,total:63}};
 run('showInvoiceAssociation(job)');
 assert.equal(panel.open,true);assert.equal(unlink.hidden,false);
 assert.match(summary.textContent,/Prior invoice linked/);
 assert.match(status.textContent,/Not proof of payment/);
 assert.equal(context.job.invoiceEvidence.total,63);
});
test('operator invoice UI provides a clear return home without a write action',()=>{
 const html=fs.readFileSync('operations.html','utf8');
 assert.match(html,/<a[^>]*href="index\.html"[^>]*id="closeInvoiceReview"/);
 assert.match(html,/<details id="invoiceAssociation"[^>]*hidden>/);
 assert.match(html,/Check Gmail for existing invoice/);
});
