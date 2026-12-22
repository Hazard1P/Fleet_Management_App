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
