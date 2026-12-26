// One foreground sound per newly observed, recent Gmail dispatch message.
// The tracker holds message references only in memory; preferences store a boolean.
const dispatchSoundWindow=15*60*1000;
function dispatchSoundTracker(initial=[],now=Date.now()) {
  const seen=new Map();
  const validId=id=>typeof id==='string' && id.length>0 && id.length<=256;
  const remember=(id,at)=>{if(validId(id)) seen.set(id,at);};
  const rememberJob=(job,at)=>{
    for(const id of [job.originalMessageId,job.messageId,...(Array.isArray(job.mailIds)?job.mailIds:[])]) remember(id,at);
  };
  for(const job of initial) rememberJob(job,now);
  return {
    observe(jobs,at=Date.now()) {
      for(const [id,last] of seen) if(last<at-dispatchSoundWindow*2) seen.delete(id);
      const fresh=new Set();
      for(const job of jobs) {
        const id=job.messageId,received=Number(job.mailAt);
        const active=['Received','En route','On scene','Vehicle picked up','Standby','Recovery'].includes(job.status);
        if(validId(id) && !seen.has(id) && active && !job.invoiceSent && !['Invoiced','Paid'].includes(job.invoiceStatus) &&
            Number.isFinite(received) && received>=at-dispatchSoundWindow && received<=at+60000) fresh.add(id);
        rememberJob(job,at);
      }
      return fresh.size;
    }
  };
}

// Short, bounded-volume signal, not a ringtone or music. No looping or recording.
function playDispatchTone(context) {
  if(!context || context.state!=='running') return false;
  const start=context.currentTime+0.015;
  for(const delay of [0,0.19,0.38]) {
    const oscillator=context.createOscillator(),gain=context.createGain();
    oscillator.type='sine';oscillator.frequency.value=880;
    oscillator.connect(gain);gain.connect(context.destination);
    const t=start+delay;
    gain.gain.setValueAtTime(0,t);
    gain.gain.linearRampToValueAtTime(0.18,t+0.015);
    gain.gain.setValueAtTime(0.18,t+0.095);
    gain.gain.linearRampToValueAtTime(0,t+0.14);
    oscillator.start(t);oscillator.stop(t+0.15);
    oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
  }
  return true;
}

// The push payload is deliberately generic (no customer/call IDs). Coordinate
// the two delivery paths locally and consume only one recent batch at a time.
function dispatchAlertRouter(initial,canPlay,play,now=Date.now()) {
  const tracker=dispatchSoundTracker(initial,now);
  let suppressUntil=0,unclaimedAt=0;
  const signal=()=>{try{return !!play();}catch{return false;}};
  return {
    systemAlert(at=Date.now()) {suppressUntil=at+15000;unclaimedAt=0;},
    foregroundPush(at=Date.now()) {
      if(!canPlay())return false;
      // A sync may already have sounded before its push reached this device.
      // Claim that recent signal once instead of repeating it.
      if(unclaimedAt && at>=unclaimedAt && at-unclaimedAt<=5000) {unclaimedAt=0;return true;}
      if(!signal())return false;
      suppressUntil=at+15000;unclaimedAt=0;
      return true;
    },
    observe(jobs,at=Date.now()) {
      const fresh=tracker.observe(jobs,at);
      if(!fresh)return false;
      if(at<suppressUntil){suppressUntil=0;return false;}
      if(!canPlay() || !signal())return false;
      unclaimedAt=at;return true;
    }
  };
}

function wireDispatchSound(anchor) {
  const Audio=window.AudioContext || window.webkitAudioContext;
  const box=document.createElement('details');box.className='phone-install dispatch-sound';
  box.innerHTML='<summary>Dispatch sound · Off</summary><p>A short alert sounds in Fleet while it is visible. Android notifications provide the audible fallback when Fleet is hidden, locked, closed or sound is not armed.</p><button type="button" class="sound-toggle">Enable sound</button> <button type="button" class="secondary sound-test" hidden>Test sound</button><p role="status"></p>';
  (document.querySelector('#syncActivity') || anchor).after(box);
  const summary=box.querySelector('summary'),toggle=box.querySelector('.sound-toggle'),test=box.querySelector('.sound-test'),info=box.querySelector('[role=status]');
  const preference=operatorKey('dispatchSound');
  let enabled=false,context,arming;
  try {enabled=localStorage.getItem(preference)==='on';} catch {}
  const supported=typeof Audio==='function';
  function show(message) {
    const ready=enabled && context?.state==='running';
    summary.textContent='Dispatch sound · '+(!supported?'Unavailable':ready?'On':enabled?'Tap to arm':'Off');
    toggle.textContent=enabled?'Turn off sound':'Enable sound';
    toggle.disabled=!supported;test.hidden=!supported || !enabled;
    info.textContent=message || (!supported?'In-app audio unavailable. Use Android notifications.':ready?'Armed for this tab. Adjust media volume on your phone.':enabled?'Tap Test sound or interact with Fleet to arm the sound in this tab.':'Sound is off. Enable it while safely parked.');
  }
  async function arm() {
    if(!supported || !enabled) return false;
    if(context?.state==='running') return true;
    if(!arming) {
      const pending=(async()=>{
        try {context ||= new Audio(); context.onstatechange=()=>show();await context.resume();return enabled && context.state==='running';}
        catch {return false;}
      })();
      arming=pending;
      pending.finally(()=>{if(arming===pending)arming=null;show();});
    }
    return arming;
  }
  function settings(on) {enabled=on;try{localStorage.setItem(preference,on?'on':'off');}catch{}}
  function signal() {try{return playDispatchTone(context);}catch{return false;}}
  async function enable() {
    if(!supported || !account.user || account.blocked || account.lock) return false;
    settings(true);show();if(await arm() && signal()) {show('Test signal played. Sound armed for this tab.');return true;}
    show('Browser has not armed audio. Tap Test sound to retry.');return false;
  }
  toggle.onclick=async()=>{
    if(enabled) {settings(false);if(context?.state==='running') await context.suspend().catch(()=>{});show();return;}
    await enable();
  };
  test.onclick=async()=>{if(await arm() && signal()) {show('Test signal played. Check your phone media volume.');}else show('Could not arm audio. Check browser sound permissions.');};
  // After a normal reload Chrome may require another real touch or click.
  document.addEventListener('pointerdown',()=>{if(enabled && context?.state!=='running') arm();});
  document.addEventListener('keydown',()=>{if(enabled && context?.state!=='running') arm();});
  window.addEventListener('storage',event=>{if(event.key===preference){enabled=event.newValue==='on';if(!enabled && context?.state==='running')context.suspend().catch(()=>{});show();}});
  show();
  const canPlay=()=>enabled && context?.state==='running' && !document.hidden && document.hasFocus() &&
    !!account.user && !account.blocked && !account.lock;
  const router=dispatchAlertRouter(state.jobs,canPlay,signal);
  return {enable,status:()=>({supported,enabled,ready:enabled && context?.state==='running'}),...router};
}
if(typeof module!=='undefined') module.exports={dispatchSoundTracker,playDispatchTone,dispatchAlertRouter};
