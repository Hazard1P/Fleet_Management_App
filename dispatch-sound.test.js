const test=require('node:test');
const assert=require('node:assert/strict');
const {dispatchSoundTracker,playDispatchTone}=require('./dispatch-sound');

test('only recent new or revised active Gmail dispatches alert, never initial history or replay',()=>{
  const now=1700000000000;
  const active=(id,at=now)=>({messageId:id,mailIds:[id],mailAt:at,received:at,status:'Received'});
  const existing=active('existing');
  const tracker=dispatchSoundTracker([existing],now);
  assert.equal(tracker.observe([existing],now),0);
  assert.equal(tracker.observe([existing,active('fresh'),active('old',now-20*60000),{...active('paid'),invoiceStatus:'Paid'},
    {...active('finished'),status:'Completed'}, {...active('historical'),status:'Historical'}, {status:'Received'}],now),1);
  assert.equal(tracker.observe([existing,active('fresh')],now+1000),0);
  const revised={...existing,messageId:'revision',mailAt:now+1000,mailIds:['existing','revision']};
  assert.equal(tracker.observe([revised],now+1000),1);
  assert.equal(tracker.observe([existing,revised],now+2000),0);
  assert.equal(tracker.observe([active('second'),active('third'),active('second')],now+2000),2);
  assert.equal(tracker.observe([active('second'),active('third')],now+3000),0);
});

test('a foreground dispatch tone is three short bounded pulses with no loop',()=>{
  const starts=[],stops=[],ramps=[];
  const context={state:'running',currentTime:5,destination:{},createOscillator:()=>({frequency:{value:0},connect(){},disconnect(){},start(t){starts.push(t)},stop(t){stops.push(t)}}),
    createGain:()=>({gain:{setValueAtTime(v,t){ramps.push([v,t])},linearRampToValueAtTime(v,t){ramps.push([v,t])}},connect(){},disconnect(){}})};
  assert.equal(playDispatchTone(context),true);
  assert.equal(starts.length,3);assert.equal(stops.length,3);
  assert.ok(stops.at(-1)-starts[0]<0.6);assert.ok(ramps.every(([v])=>v<=0.18 && v>=0));
  context.state='suspended';assert.equal(playDispatchTone(context),false);assert.equal(starts.length,3);
});
