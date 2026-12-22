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

test('Supabase pooler trusts the supplied root without changing other hosts',t=>{
  const {databaseConfig} = require('./postgres');
  const previous = process.env.PG_CA_CERT;
  delete process.env.PG_CA_CERT;
  t.after(()=>{ if (previous !== undefined) process.env.PG_CA_CERT = previous; });
  const ssl = databaseConfig('postgresql://aws-0-example.pooler.supabase.com:6543/postgres').ssl;
  const cert = new X509Certificate(ssl.ca.at(-1));
  assert.equal(cert.fingerprint256,'80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA');
  assert.ok(cert.ca && cert.verify(cert.publicKey));
  assert.ok(ssl.rejectUnauthorized);
  assert.equal(databaseConfig('postgresql://db.example.org/postgres').ssl.ca,undefined);
});

test('custom CA supplements the bundled root in the PostgreSQL driver', t=>{
  const previous = process.env.PG_CA_CERT;
  t.after(()=>{ if (previous === undefined) delete process.env.PG_CA_CERT; else process.env.PG_CA_CERT = previous; });
  process.env.PG_CA_CERT = require('node:tls').rootCertificates.find(pem=>{
    const cert = new X509Certificate(pem);
    return cert.ca && Date.parse(cert.validTo)>Date.now();
  });
  const config = require('./postgres').databaseConfig('postgresql://example.pooler.supabase.com:6543/postgres');
  const {ssl} = new (require('pg').Client)(config).connectionParameters;
  assert.equal(ssl.rejectUnauthorized,true);
  assert.match(new X509Certificate(ssl.ca.at(-1)).subject,/Supabase Root 2021/);
  assert.equal(ssl.ca.at(-2),process.env.PG_CA_CERT.trim());
});

test('invalid extra CA leaves Supabase verification intact and fails elsewhere', t => {
  const {databaseConfig} = require('./postgres');
  const previous = process.env.PG_CA_CERT;
  t.after(()=>{ if (previous === undefined) delete process.env.PG_CA_CERT; else process.env.PG_CA_CERT = previous; });
  process.env.PG_CA_CERT = 'invalid-placeholder';
  const warn = t.mock.method(console,'warn',()=>{});
  const url = 'postgresql://aws-0-us-west-2.pooler.supabase.com:6543/postgres';
  const config = databaseConfig(url);
  assert.equal(config.trustSource,'supabase');
  assert.equal(config.ssl.rejectUnauthorized,true);
  assert.equal(warn.mock.callCount(),1);
  assert.throws(()=>databaseConfig('postgresql://db.example.org/postgres'),{code:'DB_CA_INVALID'});
  delete process.env.PG_CA_CERT;
  assert.deepEqual(config,databaseConfig(url));
});
