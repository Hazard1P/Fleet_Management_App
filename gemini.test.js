const test=require('node:test');
const assert=require('node:assert/strict');
const {createHelp}=require('./gemini');
const {createApp}=require('./server');
const json=(code,body)=>({code,body});

test('help requires the current account and a same-origin POST',async t=>{
  const origin='https://fleet.example.org';
  const handler=createApp({origin,handlerOnly:true,clientId:'test',
    store:{session:async()=>({owner:'operator'})}});
  const headers={origin,'content-type':'application/json','x-fleet-account':'operator'};
  const req={url:'/api/help',method:'POST',headers,body:{question:''}};
  const res={setHeader(){},writeHead(code){this.code=code},end(){}};
  await handler(req,res);
  assert.equal(res.code,401);
  headers.cookie='fleet=aaaa';
  headers['x-fleet-account']='other';
  await handler(req,res);
  assert.equal(res.code,401);
  headers['x-fleet-account']='operator';
  await handler(req,res);
  assert.equal(res.code,400);
  req.body={question:'How do I use Fleet?'};
  await handler(req,res);
  assert.equal(res.code,400);
  req.body={question:'Call #002',shareQuestion:true};
  await handler(req,res);
  assert.equal(res.code,400);
  headers.origin='https://other.example.org';
  await handler(req,res);
  assert.equal(res.code,403);
});

test('only a bounded question goes to Gemini and throttling is per operator',async t=>{
  let calls=0;
  const help=createHelp({GEMINI_API_KEY:'test-secret'});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls++;
    assert.equal(new Headers(options.headers).get('x-goog-api-key'),'test-secret');
    assert.doesNotMatch(url+options.body,/test-secret|private-value/);
    assert.deepEqual(JSON.parse(options.body).contents,[{role:'user',parts:[{text:'How?'}]}]);
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'Steps'}]}}]});
  });
  const body={question:' How? ',call:'private-value',screen:'private-value'};
  assert.equal((await help('a',{question:'a'.repeat(801)},json)).code,400);
  for(let i=0;i<6;i++) assert.deepEqual(await help('private-value',body,json),json(200,{answer:'Steps'}));
  assert.equal((await help('private-value',body,json)).code,429);
  assert.equal((await help('b',body,json)).code,200);
  assert.equal(calls,7);
});

test('missing configuration and provider failures are safe',async t=>{
  const args=['a',{question:'How?'},json];
  assert.equal((await createHelp({})(...args)).code,503);
  const help=createHelp({GEMINI_API_KEY:'key'});
  t.mock.method(globalThis,'fetch',async()=>{throw Error('sensitive')});
  assert.deepEqual(await help(...args),json(502));
});

test('confidential inputs are blocked before quota or Google access',async t=>{
  const transport=t.mock.method(globalThis,'fetch',async()=>assert.fail('unexpected Google request'));
  const help=createHelp({GEMINI_API_KEY:'test'},{sync:()=>assert.fail('unexpected quota use')});
  for(const question of ['Call #0123','File 26-31441','604 555-0199','1HGCM82633A004352',
    'Email jane@example.org','49.25, -123.1','123 Main Street','Customer: Sample',
    '4111 1111 1111 1111','password: sample','Plate ABC123','https://example.org',
    'Ｃａｌｌ ＃１２３','604\u200b5550123','Badge 77','Authorization #AB123']) {
    assert.deepEqual(await help('op',{question},json),json(400,{error:'HELP_PRIVATE'}),question);
  }
  assert.equal(transport.mock.callCount(),0);
});

test('Gemini receives vehicle checks and hazard limits alongside Fleet guidance',async t=>{
  let instructions;
  const help=createHelp({GEMINI_API_KEY:'test'});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    instructions=JSON.parse(options.body).systemInstruction.parts[0].text;
    return Response.json({error:{message:"unavailable"}},{status:503});
  });
  await help('operator',{question:'Why does it click?',screen:'photos'},json);
  for (const term of ['Current app screen: photos','Rapid clicks','calling 911','Never touch high-voltage','No repair','Review and send invoices'])
    assert.ok(instructions.includes(term),term);
});

test('SDK honors model overrides, avoids retries and hides quota details',async t=>{
  const help=createHelp({GEMINI_API_KEY:'test',GEMINI_MODEL:'gemini-test'});
  const transport=t.mock.method(globalThis,'fetch',async()=>Response.json(
    {error:{code:429,message:'private provider diagnostics'}},{status:429}));
  assert.deepEqual(await help('op',{question:'Help'},json),json(429));
  assert.equal(transport.mock.callCount(),1);
  assert.match(String(transport.mock.calls[0].arguments[0]),/models\/gemini-test:generateContent/);
});

test('SDK output omits thought parts and incomplete replies',async t=>{
  const help=createHelp({GEMINI_API_KEY:'test'});
  let finishReason='STOP';
  t.mock.method(globalThis,'fetch',async()=>Response.json({candidates:[{finishReason,
    content:{parts:[{thought:true,text:'hidden'},{text:'Visible'}]}}]}));
  assert.deepEqual(await help('op',{question:'Help'},json),json(200,{answer:'Visible'}));
  finishReason='MAX_TOKENS';
  assert.deepEqual(await help('op',{question:'Help'},json),json(502));
});

test('fleet budget is shared across concurrent handlers, counts failed attempts and resets daily',async t=>{
  const store=require('./server').sqliteStore(':memory:');
  const env={GEMINI_API_KEY:'test',GEMINI_DAILY_LIMIT:'1'};
  const ask=owner=>createHelp(env,store)(owner,{question:'Test'},json);
  const transport=t.mock.method(globalThis,'fetch',async()=>Response.json({error:{message:'busy'}},{status:503}));
  const responses=await Promise.all([ask('a'),ask('b')]);
  assert.deepEqual(responses.map(r=>r.code).sort(),[429,502]);
  assert.equal((await ask('c')).body.error,'HELP_DAILY');
  assert.equal(transport.mock.callCount(),1);
  assert.deepEqual(store.sync('a',0,[]).changes,[]);
  const key='system:gemini-budget';
  const [row]=store.sync(key,0,[]).changes;
  assert.doesNotMatch(JSON.stringify(row),/Test/);
  row.call.day='2000-01-01';
  store.sync(key,0,[row]);
  assert.equal((await ask('b')).code,502);
  assert.equal(transport.mock.callCount(),2);
  env.GEMINI_DAILY_LIMIT='0';
  assert.equal((await ask('b')).code,429);
});

test('routine questions match locally without guessing at complex symptoms',()=>{
  const context=require('node:vm').createContext({});
  require('node:vm').runInContext(require('node:fs').readFileSync('operator-guide.js','utf8'),context);
  for (const question of ['Production sync','Is Gmail syncing?', 'Why are my calls not syncing?','Check sync'])
    assert.match(context.localHelp(question),/Background Gmail|Gmail to see/);
  assert.match(context.localHelp('How do I start a call?'),/En route/);
  assert.match(context.localHelp('How do I send an invoice?'),/Save invoice/);
  assert.match(context.localHelp('How can I send photos to dispatch?'),/odometer/);
  assert.equal(context.localHelp('How do I send an invoice after a failed email?'),'');
  assert.equal(context.localHelp('Car clicks and smells of fuel'),'');
});

test('prior exchanges never reach the model and generation is bounded',async t=>{
  let payload;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    payload=JSON.parse(options.body);
    return Response.json({candidates:[]});
  });
  const history=[{question:'older',answer:'x'.repeat(3190)},{question:'latest',answer:'use the guide'}];
  await createHelp({GEMINI_API_KEY:'test'})('op',{history,question:'next'},json);
  assert.deepEqual(payload.contents.map(m=>m.parts[0].text),['next']);
  assert.equal(payload.generationConfig.maxOutputTokens,1024);
  assert.equal(payload.generationConfig.thinkingConfig.thinkingBudget,0);
});

test('local confidentiality check compares names and payment references without sending records',()=>{
  const context=require('node:vm').createContext({});
  require('node:vm').runInContext(require('node:fs').readFileSync('help-privacy.js','utf8'),context);
  const jobs=[{customer:'Example Person',payment:{authorization:'AB-0012'}}];
  assert.equal(context.matchesCallDetail('Help with EXAMPLE person',jobs),true);
  assert.equal(context.matchesCallDetail('Verify AB0012',jobs),true);
  assert.equal(context.matchesCallDetail('Where do I enter a payment?',jobs),false);
  assert.equal(context.privateHelpText('Why does a 2023 sedan click?'),false);
});
