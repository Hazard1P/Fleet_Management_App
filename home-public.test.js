const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {assets,assetPath}=require('./server');

test('signed-out landing never reveals private state and private sign-in hides public introduction',()=>{
  const elements=Object.fromEntries(['publicLanding','heroLabel','heroTitle','heroText','primaryAction','heroTime','main'].map(id=>[id,{hidden:true,textContent:''}]));
  const document={body:{dataset:{}},addEventListener(){},getElementById:id=>elements[id],querySelector:id=>elements[id]};
  const context=vm.createContext({document,account:{user:null},state:{get jobs(){throw Error('private data must not be read');}}});
  vm.runInContext(fs.readFileSync('home.js','utf8'),context);
  context.showSignedOutHome();
  assert.equal(elements.publicLanding.hidden,false);
  assert.equal(elements.main.hidden,true);
  assert.equal(elements.primaryAction.hidden,true);
  assert.equal(elements.heroTime.hidden,true);
  assert.equal(document.body.dataset.homeState,'signed-out');
  assert.match(elements.heroText.textContent,/authorized Google account/);
  assert.doesNotThrow(()=>context.renderDriverHome());
  context.account.user={owner:'account-private'};
  context.showPrivateHome();
  assert.equal(elements.publicLanding.hidden,true);
  assert.equal(document.body.dataset.homeState,'private');
  context.showSignedOutHome();assert.equal(elements.publicLanding.hidden,true);
});

test('every served HTML page has exactly one consistent copyright notice and the public shell starts hidden',()=>{
  const htmlAssets=[...assets].filter(name=>name.endsWith('.html'));
  assert.ok(htmlAssets.includes('profile.html'));
  for(const name of htmlAssets){
    const html=fs.readFileSync(assetPath(name),'utf8');
    assert.equal((html.match(/Copyright &copy; 2026 Central Synaptic Intelligence Systems/g)||[]).length,1,name);
  }
  const home=fs.readFileSync(assetPath('index.html'),'utf8');
  const publicPart=home.split('<main hidden>')[0];
  assert.match(publicPart,/<section id="publicLanding"[^>]*\bhidden\b/);
  assert.match(publicPart,/<a hidden id="primaryAction"/);
  assert.doesNotMatch(publicPart,/dispatch@rustystowingltd\.com|@gmail\.com|data-accounting-report|id="activeCount"|id="recent"/);
  assert.match(home,/<body class="index" data-home-state="checking">/);
  assert.match(fs.readFileSync('account.js','utf8'),/if\s*\(!account\.user\)\s*\{\s*if\(typeof showSignedOutHome/);
});

test('signed-out benefits gallery uses only static fictional demonstration screenshot assets',()=>{
  const home=fs.readFileSync(assetPath('index.html'),'utf8');
  const landing=home.split('id="publicLanding"')[1].split('</section>\n  <nav class="legal-links"')[0];
  const files=['demo-dispatch.webp','demo-invoice.webp','demo-profile.webp'];
  assert.match(landing,/fictional records/i);
  for(const name of files){
    assert.ok(landing.includes('src="'+name+'"'));assert.ok(assets.has(name));
    const data=fs.readFileSync(assetPath(name));assert.equal(data.toString('ascii',0,4),'RIFF');assert.equal(data.toString('ascii',8,12),'WEBP');
    assert.ok(data.length<250000,'mobile screenshot budget');
  }
  assert.doesNotMatch(home.split('<main hidden>')[1],/demo-(dispatch|invoice|profile)\.webp/);
  assert.equal(assets.has('scripts/render-demo-previews.py'),false);
});
