const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
test('operator controls share Fleet typography and public sign-in remains separate',()=>{
  const css=fs.readFileSync('styles.css','utf8');
  assert.match(css,/:is\(\.operations,\.office,\.statistics,\.index main\) :is\(button,input,textarea,select\) \{ font-family:inherit; \}/);
  for(const file of ['styles.css','legal.css','offline.html']){
    const content=fs.readFileSync(file,'utf8');
    assert.match(content,/"Inter",\s*system-ui,\s*-apple-system,\s*BlinkMacSystemFont,\s*"Segoe UI",\s*sans-serif/);
  }
  const signedOut=fs.readFileSync('index.html','utf8').split('<main hidden>')[0];
  assert.match(signedOut,/review imported calls, record service progress, prepare billing and close a shift/);
  assert.match(signedOut,/fictional records/);
});
