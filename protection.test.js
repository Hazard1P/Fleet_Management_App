const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes,X509Certificate} = require('node:crypto');
const {databaseTLS,recordProtection} = require('./protection');
const fresh = () => recordProtection(randomBytes(32).toString('hex'));

test('authenticated records bind the account, call number and revision',()=>{
  const protect = fresh();
  const context = ['call','operator','001',7];
  const text = 'Customer · 555-1234';
  const value = protect.seal(text,context);
  assert.equal(protect.open(value,context),text);
  assert.notEqual(protect.seal(text,context),value);
  assert.throws(()=>protect.open(value,['call','other','001',7]));
  assert.throws(()=>protect.open(value,['call','operator','002',7]));
  assert.throws(()=>protect.open(value,['call','operator','001',8]));
  assert.throws(()=>fresh().open(value,context));
  assert.throws(()=>protect.open(text,context),/DATA_MIGRATION_REQUIRED/);
  assert.throws(()=>recordProtection('bad key'),/DATA_KEY_REQUIRED/);
});

test('TLS keeps verified roots and accepts multiline, escaped and base64 CA input',()=>{
  const root = require('node:tls').rootCertificates.find(pem=>{
    const cert = new X509Certificate(pem);
    return cert.ca && Date.parse(cert.validTo)>Date.now();
  });
  for (const input of [root,root.replaceAll('\n','\\n'),Buffer.from(root).toString('base64')]) {
    const ssl = databaseTLS(input);
    assert.equal(ssl.rejectUnauthorized,true);
    assert.equal(ssl.minVersion,'TLSv1.2');
    assert.ok(ssl.ca.length>1);
  }
  assert.throws(()=>databaseTLS('invalid'),/DB_CA_INVALID/);
});

if (process.env.TEST_POSTGRES_SOCKET) {
  test('legacy call migration and rotation preserve records and invalidate sessions',async t=>{
    const client = new (require('pg').Client)({host:process.env.TEST_POSTGRES_SOCKET,user:'agent',database:'postgres'});
    await client.connect();
    t.after(()=>client.end());
    // Isolate this test from any existing account data in the development database.
    await client.query('CREATE TEMP TABLE test_calls (owner text,id text,version bigint,body text)');
    await client.query('CREATE TEMP TABLE test_sessions (token text)');
    const isolated = {query:(sql,params)=>client.query(sql.replaceAll('fleet_private.','test_'),params)};
    await client.query("INSERT INTO test_calls VALUES('A','1',1,$1)",['{"id":"1"}']);
    await client.query("INSERT INTO test_sessions VALUES('test')");
    const {migrate} = require('./encrypt-existing');
    const old = fresh(), current = fresh();
    assert.equal(await migrate(isolated,old),1);
    await assert.rejects(migrate(isolated,current));
    assert.equal(await migrate(isolated,current,old),1);
    const {body} = (await client.query('SELECT body FROM test_calls')).rows[0];
    assert.equal(current.open(body,['call','A','1',1]),'{"id":"1"}');
    assert.equal((await client.query('SELECT * FROM test_sessions')).rowCount,0);
  });
}
