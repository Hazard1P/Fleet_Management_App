const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function app() {
  const context = vm.createContext({document: {addEventListener() {}}, atob, TextDecoder});
  for (const file of ['rates.js','calls.js','main.js','gmail.js'])
    vm.runInContext(fs.readFileSync(file,'utf8'), context);
  return code => vm.runInContext(code, context);
}

test('Schedule A tow, two extra km and recovery', () => {
  const run = app();
  run(`state.selection.BCAA = {};
    for (const i of [0,2,15]) {
      const r = defaultRates.BCAA[i];
      state.selection.BCAA[r.key] = {include:true, qty:i===2 ? 2 : 1};
    }`);
  assert.equal(run('calculateTotal().total'), 78.80);
});

test('travel, included time, interrupted recovery and partial quarters', () => {
  const run = app();
  run(`const job = {};
    recordPhase(job,'En route',0);
    recordPhase(job,'Recovery',10*minute);
    recordPhase(job,'Standby',45*minute);
    recordPhase(job,'Recovery',50*minute);`);
  assert.equal(run('measure(job,60*minute).travel'),600000);
  assert.equal(run("timedQuantity('bcRecovery',measure(job,60*minute-1))"),0);
  run("recordPhase(job,'Stop',60*minute)");
  assert.equal(run("timedQuantity('bcRecovery',measure(job))"),1);
  assert.equal(run("timedQuantity('pdgStandby',measure(job))"),5);
  assert.equal(run("timedQuantity('pdgRecovery',measure(job))"),25);
  assert.equal(run("timedQuantity('sykesTime',measure(job))"),35/60);
});

test('PDG standby counts only the intersection after minute 15', () => {
  const run = app();
  run("const j={};recordPhase(j,'On scene',0);recordPhase(j,'Standby',10*minute)");
  assert.equal(run("timedQuantity('pdgStandby',measure(j,15*minute))"),0);
  assert.equal(run("timedQuantity('pdgStandby',measure(j,17*minute))"),2);
});

test('dispatch fields preserve leading zeros and separate single-colon phone', () => {
  const run = app();
  const row = run(`parseDispatch('<[123456 001234 TOW SYKES:: 0 :::RO Info:Test W:PHONE# 5555555555::Vehicle Info:2023 Example / VIN123::Pickup at Main St::Parking Lot::Tow to - Shop::Bill to - Sykes Canada]>')`);
  assert.deepEqual({...row}, {id:'001234',reference:'123456 TOW SYKES',provider:'Sykes',
    customer:'Test W',phone:'5555555555',vehicle:'2023 Example',vin:'VIN123',location:'Main St',
    access:'Parking Lot',destination:'Shop',billTo:'Sykes Canada'});
  assert.throws(() => run("parseDispatch('unrelated')"));
});
