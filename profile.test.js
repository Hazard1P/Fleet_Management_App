const test=require('node:test');
const assert=require('node:assert/strict');
const {profileDate,profileShiftStats,profileRosterStats,profileSessionCurrent}=require('./profile');

test('profile uses Vancouver start date for overnight shifts and keeps actual hours and odometers separate',()=>{
  const start=Date.parse('2026-12-25T17:00:00-07:00'),end=Date.parse('2026-12-26T03:00:00-07:00');
  const next=Date.parse('2026-12-26T15:00:00-07:00');
  const history=[{truck:'T1',start,end,opening:100,closing:145.2},{truck:'T2',start:next,end:next+3600000,opening:200,closing:205}, {truck:'T3',start:start-86400000,end:start-80000000,opening:0,closing:4}];
  const r=profileShiftStats(history,['2026-12-25','2026-12-25']);
  assert.equal(profileDate(start),'2026-12-25');assert.equal(profileDate(end),'2026-12-26');
  assert.equal(r.rows.length,1);assert.equal(r.hoursMs,10*3600000);assert.equal(r.distanceCents,4520);assert.equal(r.readings,1);
  assert.equal(profileShiftStats(history,['2026-12-26','2026-12-26']).rows[0].truck,'T2');
});

test('profile shift totals reject active, invalid, duplicate and overlapping records rather than double count',()=>{
  const start=Date.parse('2026-12-25T17:00:00-07:00');
  const history=[{start,end:start+3600000,opening:1,closing:11},{start,end:start+3600000},{start:start+1000,end:start+2000,opening:1,closing:3},{start:start+7200000},{start:NaN,end:start}, {start:start+10800000,end:start+14400000,opening:50,closing:40}];
  const r=profileShiftStats(history,['2026-12-25','2026-12-25']);
  assert.equal(r.rows.length,3);assert.equal(r.invalid,3);assert.equal(r.overlap,1);assert.equal(r.hoursMs,2*3600000);assert.equal(r.distanceCents,1000);assert.equal(r.readings,1);
});

test('profile roster filters all records by date and shows currently scheduled overnight shift and days off',()=>{
  const roster=[{date:'2026-12-25',start:'17:00',end:'03:00'},{date:'2026-12-26',off:true},{date:'2026-12-27',start:'15:00',end:null}];
  const r=profileRosterStats(roster,['2026-12-25','2026-12-26'],'2026-12-26T02:30');
  assert.equal(r.next.date,'2026-12-25');assert.equal(r.selected.length,2);assert.equal(r.selected[0].off,true);
  assert.equal(profileRosterStats(roster,['2026-12-25','2026-12-26'],'2026-12-26T03:00').next.date,'2026-12-27');
});

test('profile rejects stale and locked account responses, and both profile and legacy statistics routes share one source',()=>{
  assert.equal(profileSessionCurrent({user:{owner:'A'}},'A'),true);
  assert.equal(profileSessionCurrent({user:{owner:'B'}},'A'),false);
  assert.equal(profileSessionCurrent({user:{owner:'A'},blocked:true},'A'),false);
  assert.equal(profileSessionCurrent({user:{owner:'A'},lock:{}},'A'),false);
  assert.equal(profileSessionCurrent({user:null},'A'),false);
  const {assets,assetPath}=require('./server');
  assert.ok(assets.has('profile.html'));assert.ok(assets.has('profile.js'));assert.equal(assetPath('profile.html'),assetPath('statistics.html'));
  const html=require('node:fs').readFileSync(assetPath('profile.html'),'utf8');
  for(const id of ['profileOverview','profileShifts','profileRoster','profileStatistics','taxRecords','timeclock','profileClock'])assert.match(html,new RegExp(`id="${id}"`));
});
