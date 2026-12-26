const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');

function workspace() {
  const events={}, calls=[], status={};
  const listen=(event,callback)=>events[event]=callback;
  const context=vm.createContext({
    state:{jobs:[]},navigator:{onLine:true},Blob,clearTimeout,
    document:{hidden:false,addEventListener:listen,querySelector:()=>status},
    window:{addEventListener:listen},callGroup:()=> 'Active',
    setInterval:(callback,ms)=>{ assert.equal(ms,5000); events.poll=callback; },
    fetch:async(url,options)=>{
      calls.push({url,...options});
      const changes=options.body ? JSON.parse(options.body).changes : [];
      return {ok:true,json:async()=>({revision:calls.length,changes})};
    },
  });
  const run=code=>vm.runInContext(code,context);
  run(fs.readFileSync('account.js','utf8'));
  run("account.user={owner:'driver'};account.lastCheck=Date.now();watchCalls()");
  return {context,calls,events,status,run};
}

test('switching away flushes pending call edits once, then resume fetches changes before checking Gmail',async()=>{
  const {context,calls,events,run}=workspace();
  run("state.jobs.push({id:'47',draft:{}});account.refreshMailbox=()=>account.mailRevision=account.revision");
  context.document.hidden=true;
  events.visibilitychange();
  events.pagehide();
  await run('account.inFlight');
  events.poll();
  assert.equal(calls.length,1);
  assert.equal(calls[0].keepalive,true);
  assert.equal(calls[0].headers['X-Fleet-Account'],'driver');
  context.document.hidden=false;
  await events.visibilitychange();
  assert.equal(calls[1].url,'/api/calls?since=1');
  assert.equal(run('account.mailRevision'),2);
  events.poll();
  await run('account.inFlight');
  assert.equal(calls.length,3);
});

test('idle polling backs off, offline resumes immediately and large edits avoid keepalive limits',async()=>{
  const {context,calls,events,status,run}=workspace();
  events.poll();
  assert.equal(calls.length,0);
  context.navigator.onLine=false;
  events.offline();
  assert.match(status.textContent,/Offline/);
  run("state.jobs.push({id:'47',draft:{},note:'é'.repeat(33000)})");
  events.poll();
  assert.equal(calls.length,0);
  context.navigator.onLine=true;
  await events.online();
  assert.equal(calls.length,1);
  assert.equal(calls[0].keepalive,false);
  assert.match(status.textContent,/Calls synced/);
});

test('a locked tab keeps edits private and resumes only for the original account',async()=>{
  const {context,run}=workspace();
  context.document.body={style:{},inert:true};
  run("account.lock={remove(){}};state.jobs.push({id:'42',draft:{}})");
  const key=run("operatorKey('operatorCall')");
  assert.notEqual(key,run("account.user.owner='other';operatorKey('operatorCall')"));
  run("account.user.owner='driver'");
  let owner='other';
  const sent=[];
  context.fetch=async(url,opts)=>{
    if (url==='/api/session') return Response.json({user:{owner}});
    sent.push(opts.headers['X-Fleet-Account']);
    return Response.json({revision:1,changes:JSON.parse(opts.body).changes});
  };
  await run('syncCalls()');
  assert.deepEqual(sent,[]);
  assert.equal(context.document.body.inert,true);
  owner='driver';
  await run('syncCalls()');
  assert.equal(context.document.body.inert,false);
  assert.deepEqual(sent,['driver']);
});

test('assistant separates scheduled Gmail, in-app imports and call save failures',()=>{
  const {run}=workspace();
  const report=run("syncReport({syncFailed:true,lastSavedSync:1000,mailboxLabel:'Check scheduler',scanProgress:()=> 'Gmail checked'},true,0)");
  assert.match(report,/Calls · Check failed/);
  assert.match(report,/Background Gmail · Check scheduler/);
  assert.match(report,/In-app scan · Gmail checked/);
  assert.match(run('syncReport({},true,2)'),/2 pending/);
});

test('server map cleanup settles without a save loop or replacing newer edits',async()=>{
  const {context,run}=workspace();
  run("state.jobs.push({id:'42',draft:{},pins:{location:{lat:100}}});replaceCalls=rows=>state.jobs=rows.map(r=>r.call)");
  context.fetch=async()=>Response.json({revision:1,changes:[{version:1,call:{id:'42',draft:{}}}]});
  await run('syncCalls()');
  assert.equal(run('pendingCalls().length'),0);
  assert.equal(run('state.jobs[0].pins'),undefined);
  run("state.jobs[0].location='Main';queueSync=()=>{}");
  context.fetch=async()=>{
    run("state.jobs[0].location='New address'");
    return Response.json({revision:2,changes:[{version:2,call:{id:'42',draft:{},location:'Main'}}]});
  };
  await run('syncCalls()');
  assert.equal(run('pendingCalls()[0].call.location'),'New address');
});

test('an external action revalidates the exact Fleet account after Google consent',async()=>{
  const {context,run}=workspace();
  run('lockWorkspace=()=>{account.lock={}}');
  context.fetch=async()=>Response.json({user:{owner:'driver'}});
  assert.equal(await run('verifyFleetSession("driver")'),true);
  context.fetch=async()=>Response.json({});
  await assert.rejects(run('verifyFleetSession("driver")'),/account changed or was deactivated/);
  assert.equal(run('!!account.lock'),true);
  await assert.rejects(run('verifyFleetSession("driver")'),/no longer active/);
});
