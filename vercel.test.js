const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp, assets } = require('./server');

test('Vercel handler processes parsed JSON and checks production origin', async () => {
  const origin = 'https://fleet.example.test';
  let saved = false;
  const handler = createApp({
    handlerOnly:true, origin, clientId:'test', allowed:['operator@example.test'],
    verify:async credential => ({sub:credential,email:'operator@example.test',email_verified:true}),
    store:{login:async () => {saved = true;}},
  });
  const req = {url:'/api/login',method:'POST',body:{credential:'test'},
    headers:{origin:'https://other.example.test','content-type':'application/json'}};
  const res = {setHeader(){},writeHead(code){this.code=code;},end(){}};
  await handler(req,res);
  assert.equal(res.code,403);
  assert.equal(saved,false);
  req.headers.origin = origin;
  await handler(req,res);
  assert.equal(res.code,200);
  assert.equal(saved,true);
});

test('hosted entry fails closed when database is missing',async () => {
  const handler = require('./api/[action]');
  const res = {writeHead(code){this.code=code;},end(){}};
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    await handler({method:'GET',url:'/api/session'},res);
    assert.equal(res.code,503);
  } finally {
    if (previous !== undefined) process.env.DATABASE_URL = previous;
  }
  for (const file of ['server.js','postgres.js','.env','supabase.sql','data/fleet.sqlite'])
    assert.equal(assets.has(file),false);
});

test('health reports actionable database codes without exposing private error text',async () => {
  const origin='https://fleet.example.test';
  for (const [code,message,expected] of [
    ['28P01','private credentials','DB_AUTH'],
    ['XX000','Tenant or user not found','DB_POOLER_USER'],
    ['SELF_SIGNED_CERT_IN_CHAIN','internal hostname','DB_TLS_ISSUER'],
    ['ERR_TLS_CERT_ALTNAME_INVALID','private hostname','DB_TLS_HOSTNAME'],
    ['CERT_HAS_EXPIRED','certificate details','DB_TLS_EXPIRED'],
    ['42P01','missing relation','DB_SCHEMA'],
    ['42501','restricted table','DB_PERMISSIONS'],
  ]) {
    const handler = createApp({handlerOnly:true,origin,store:{
      ready(){throw Object.assign(new Error(message),{code});},
    }});
    const res={setHeader(){},writeHead(status){this.status=status;},end(text){this.text=text;}};
    await handler({method:'GET',url:'/api/health'},res);
    assert.equal(res.status,500);
    const result = JSON.parse(res.text);
    assert.equal(result.error,expected);
    assert.ok(!res.text.includes(message));
    if (expected.startsWith('DB_TLS_')) assert.equal(result.trust,'system');
  }
});

test('origin and operator allowlist failures have distinct codes',async () => {
  const origin='https://fleet.example.test';
  const handler=createApp({handlerOnly:true,origin,clientId:'test',store:{},
    allowed:['approved@example.test'],verify:async()=>({sub:'test',email_verified:true,email:'other@example.test'})});
  const req={method:'POST',url:'/api/login',body:'{"credential":"test"}',
    headers:{origin,'content-type':'application/json; charset=utf-8'}};
  const res={setHeader(){},writeHead(status){this.status=status;},end(text){this.text=text;}};
  await handler(req,res);
  assert.equal(res.status,403);
  assert.equal(JSON.parse(res.text).error,'ACCOUNT_NOT_ALLOWED');
  req.headers.origin='https://wrong.example.test';
  await handler(req,res);
  assert.equal(res.status,403);
  assert.equal(JSON.parse(res.text).error,'ORIGIN_MISMATCH');
});
