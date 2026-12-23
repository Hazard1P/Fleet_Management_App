const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {calendarWeek,calendarFailure}=vm.runInNewContext(['schedule.js','calendar.js'].map(f=>fs.readFileSync(f,'utf8')).join('\n')+'\n;({calendarWeek,calendarFailure})',{URLSearchParams});

test('calendar follows page tokens and respects Vancouver boundaries and exclusive all-day ends',async()=>{
  const pages=[];
  const rows=await calendarWeek('2026-12-21',async url=>{
    const query=new URL(url).searchParams;
    pages.push(query.get('pageToken'));
    assert.equal(query.get('singleEvents'),'true');
    if (!query.has('pageToken')) return {nextPageToken:'next',items:[
      {summary:'Day',start:{date:'2026-12-21'},end:{date:'2026-12-22'}},
      {summary:'Old',start:{date:'2026-12-20'},end:{date:'2026-12-21'}},
      {status:'cancelled',start:{date:'2026-12-22'},end:{date:'2026-12-23'}}
    ]};
    return {items:[{start:{dateTime:'2026-12-28T04:00:00Z'},end:{dateTime:'2026-12-28T10:00:00Z'}},
      {start:{date:'2026-12-28'},end:{date:'2026-12-29'}}]};
  });
  assert.deepEqual(pages,[null,'next']);
  assert.equal(rows.length,2);
  assert.equal(rows[0].detail,'All day');
  assert.equal(rows[1].start,'2026-12-27T21:00');
  assert.equal(rows[1].title,'Busy');
});

test('Google errors separate configuration, permissions, policy and quota without exposing response data',()=>{
  const failure=reason=>calendarFailure(403,{error:{details:[{reason}],message:'private data'}});
  assert.match(failure('SERVICE_DISABLED'),/Enable it/);
  assert.match(failure('ACCESS_TOKEN_SCOPE_INSUFFICIENT'),/read access/);
  assert.match(calendarFailure(403,{error:{errors:[{reason:'domainPolicy'}]}}),/administrator/);
  assert.match(failure('userRateLimitExceeded'),/limit reached/);
  assert.match(calendarFailure(403,null,true),/verify your account/);
  assert.doesNotMatch(failure('unknown'),/private data|disabled/);
});
