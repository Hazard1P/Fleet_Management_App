const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {recordProtection}=require('./protection');
const {audit}=require('./check-operators');

test('operator audit covers the allowlist without printing private identifiers or credentials',async()=>{
  const protection=recordProtection(randomBytes(32).toString('hex'));
  const now=Date.now();
  function row(owner,minutes,issue) {
    const grant={email:owner+'@example.org',refresh:'private-token',historyDone:true};
    return {owner,grant_data:protection.seal(JSON.stringify(grant),['gmail',owner]),
      checked_at:new Date(now-minutes*60000),issue};
  }
  const rows=[row('alice',1),row('bob',6),row('carol',0,'reconnect'),row('former',2)];
  const db={query:async sql=>{assert.match(sql,/^SELECT /);return {rows};}};
  const result=await audit(db,protection,'Alice@example.org,bob@example.org,carol@example.org,d@example.org,alice@example.org',now);
  assert.deepEqual(result.operators.map(r=>r.status),['Recent check','Check scheduler','Reconnect Gmail','Not connected']);
  assert.equal(result.unlisted,1);
  assert.equal(result.ok,false);
  assert.doesNotMatch(JSON.stringify(result),/alice|example.org|private-token|former/);
  rows.splice(1);
  assert.equal((await audit(db,protection,'alice@example.org',now)).ok,true);
  rows.push({...rows[0],owner:'wrong'});
  assert.equal((await audit(db,protection,'alice@example.org',now)).unreadable,1);
});
