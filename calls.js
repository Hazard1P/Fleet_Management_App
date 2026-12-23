const minute = 60000;
const phases = ['En route', 'On scene', 'Standby', 'Recovery', 'Stop'];

function recordPhase(job, phase, at = Date.now()) {
  job.events ||= [];
  at = Math.floor(at / 1000) * 1000;
  if (job.events.at(-1)?.phase === phase) return;
  job.events.push({ phase, at });
  // Resuming makes previously copied time stale. Leave manual quantities alone.
  if (phase !== 'Stop' && phase !== 'Vehicle picked up') {
    for (const selection of Object.values(job.draft?.[job.provider] || {})) {
      if (selection.fromClock) Object.assign(selection, {include:false, qty:0, fromClock:false});
    }
  }
}

// Scene is elapsed attendance. Standby and recovery are mutually exclusive subsets.
function measure(job, now = Date.now()) {
  let travel = 0, scene = 0, standby = 0, recovery = 0, eligibleSB = 0, eligibleRE = 0;
  const events = job.events || [];
  for (const [i, event] of events.entries()) {
    const duration = Math.max(0, (events[i + 1]?.at ?? now) - event.at);
    if (event.phase === 'En route') travel += duration;
    if (!['On scene', 'Standby', 'Recovery'].includes(event.phase)) continue;
    const beyond = minutes => Math.max(0, duration - Math.max(0, minutes * minute - scene));
    if (event.phase === 'Standby') {
      standby += duration;
      eligibleSB += beyond(15);
    }
    if (event.phase === 'Recovery') {
      recovery += duration;
      eligibleRE += beyond(30);
    }
    scene += duration;
  }
  return { travel, scene, standby, recovery, eligibleSB, eligibleRE };
}

function timerChoice(rate,times,upper) {
  const hours=timedQuantity(rate.timer,times);
  if (rate.type!=='per_hour') return hours;
  const lower=Math.floor(hours*2)/2;
  if (!upper) return lower;
  return hours===lower ? 0 : lower+0.5;
}

function timedQuantity(key, times) {
  const { standby, recovery, eligibleSB, eligibleRE } = times;
  if (key === 'bcRecovery') return Math.floor(eligibleRE / (15 * minute));
  if (key === 'pdgStandby') return eligibleSB / minute;
  if (key === 'pdgRecovery') return Math.max(0, recovery / minute - 20);
  if (key === 'sykesTime') return (standby + Math.max(0, recovery - 15 * minute)) / (60 * minute);
  return (/standby/i.test(key) ? standby : recovery) / (60 * minute);
}

function elapsed(ms) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}

function callRows(job, now = Date.now(), t = measure(job, now)) {
  if (job.status === 'Historical') return [['Email received', new Date(job.received).toISOString()]];
  return [
    ['Call received', job.received ? new Date(job.received).toLocaleString() : 'Unknown'],
    ['Travel to pickup', elapsed(t.travel)], ['Scene incl. SB & recovery', elapsed(t.scene)],
    ['Standby', elapsed(t.standby)], ['Recovery', elapsed(t.recovery)],
  ];
}

function callDetails(job) {
  return [job.reference, job.access, job.phone, job.vehicle, job.vin, job.destination && 'Tow to ' + job.destination,
    job.billTo && 'Bill to ' + job.billTo].filter(Boolean).join(' · ');
}

// A single live interval is distinct from the accumulated billable times in measure().
function currentInterval(job) {
  if (!job || callGroup(job)!=='Active') return null;
  const last = job.events?.at(-1);
  return last && last.phase!=='Stop' ? last : null;
}

function updateInterval(timer, now=Date.now()) {
  timer.textContent = elapsed(Math.max(0, now-Number(timer.dataset.started)));
}

function callCard(job) {
  const card = createElement('div',{className:'call-info'});
  const heading = createElement('div',{className:'call-heading'});
  const title = createElement('div');
  title.append(createElement('small',{textContent:job.provider+'  /  #'+job.id}),
    createElement('strong',{textContent:job.vehicle || job.customer || 'Vehicle details pending'}));
  heading.append(title);
  const actions=createElement('div',{className:'contact-actions'});
  if (account.user) {
    const emails=createElement('button',{type:'button',textContent:'Emails',className:'secondary'});
    emails.onclick=()=>{
      const inbox=document.querySelector('#callMail');
      inbox.open=true;
      inbox.querySelector('summary').focus({preventScroll:true});
      inbox.scrollIntoView({block:'start'});
    };
    actions.append(emails);
  }
  if (job.phone && /^\+?[0-9 ()-]{7,22}$/.test(job.phone)) {
    const phone = createElement('a',{className:'phone-link',href:'tel:'+job.phone.replace(/[^+0-9]/g,''),textContent:'Call'});
    phone.setAttribute('aria-label','Call '+[job.customer,job.phone].filter(Boolean).join(' '));
    actions.append(phone);
  }
  if (actions.childElementCount) heading.append(actions);
  card.append(heading);
  const contact = [job.vehicle && job.customer,job.phone,job.eta && job.eta!=='Pending' && 'ETA '+job.eta].filter(Boolean);
  if (contact.length) card.append(createElement('span',{className:'contact-line',textContent:contact.join(' · ')}));

  const route = createElement('div',{className:'route'});
  for (const [label,address] of [['Pickup',job.location],['Tow to',job.destination]]) {
    if (!address) continue;
    const link = createElement('a',{target:'_blank',rel:'noopener noreferrer',
      href:'https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent(address)});
    link.dataset.stop = label;
    const place = createElement('span');
    place.append(createElement('small',{textContent:label}),document.createTextNode(address));
    if (label==='Pickup' && job.access) place.append(createElement('span',{className:'access',textContent:job.access}));
    link.append(place);
    route.append(link);
  }
  if (route.childElementCount) card.append(route);
  if (!job.location && job.access) card.append(createElement('span',{textContent:job.access}));
  if (job.notes) card.append(createElement('div',{className:'work-note',textContent:job.notes}));
  const extra = [job.vin && 'VIN '+job.vin,job.reference,job.billTo && 'Bill to '+job.billTo].filter(Boolean);
  if (extra.length) {
    const info = createElement('details');
    info.append(createElement('summary',{textContent:'Vehicle and billing details'}));
    for (const line of extra) info.append(createElement('div',{textContent:line}));
    card.append(info);
  }
  return card;
}

function milestone(job) {
  const status=job.status;
  const phase=['Completed','Delivered'].includes(status) ? 'Stop' : status;
  const at=job.events?.findLast(e=>e.phase===phase)?.at ?? job.received;
  const label=status==='Completed' ? 'Service completed' : status==='Received' ? 'Call received' : status;
  return {key:status+'-'+at,label,at};
}

const sendingUpdates=new Set();
function updateButton(job) {
  const {key,label,at}=milestone(job);
  const wrap=createElement('div',{className:'status-email'});
  const sent=job.statusEmails?.[key];
  const output=createElement('small',{role:'status'});
  const button=createElement('button',{className:'secondary',textContent:'Email update · '+label});
  const linked=account.user && invoiceRecipient(job) && (job.mailIds?.length || job.messageId);
  button.disabled=!!sent || !linked || sendingUpdates.has(job.id);
  if (sent) output.textContent='Sent to '+sent.to+' · '+new Date(sent.at).toLocaleString();
  else if (!linked) output.textContent='Original Gmail message required for updates.';
  button.onclick=async()=>{
    const current=()=>getInvoiceJob()===job && milestone(job).key===key;
    if (!current() || sendingUpdates.has(job.id)) return;
    const body=['Tonks Towing · Call '+job.id,label+' · '+new Date(at).toLocaleString(),
      job.vehicle,job.location && 'Pickup · '+job.location,
      ['Vehicle picked up','Delivered'].includes(job.status) && job.destination && 'Destination · '+job.destination].filter(Boolean).join('\n');
    sendingUpdates.add(job.id);
    button.disabled=true;
    output.textContent='Checking Gmail…';
    try {
      const reply=await sendCallReply(job,body,current);
      if (!reply) { output.textContent='Update cancelled.'; return; }
      const record=state.jobs.find(j=>j.id===job.id);
      if (record) {
        (record.statusEmails ||= {})[key]={id:reply.id,to:reply.party,at:reply.at};
        persistState();
      }
    } catch(error) { output.textContent=error.message; }
    finally {
      sendingUpdates.delete(job.id);
      if (button.isConnected && !job.statusEmails?.[key]) button.disabled=false;
      else if (getInvoiceJob()?.id===job.id) drawClock();
    }
  };
  wrap.append(button,output);
  return wrap;
}

function sceneDraft(job) {
  const box=createElement('div',{className:'scene-draft'});
  box.append(createElement('strong',{textContent:job.provider+' invoice draft'}));
  const rates=state.rates[job.provider].filter(r=>r.type==='flat' && /^(T · Tow|S · Service|Tow$|Service$|Tow or recovery|Service \(|Lot move)/.test(r.label));
  const selected=rates.filter(r=>getSelection(job.provider,r.key).include);
  for (const rate of rates) {
    const button=createElement('button',{className:'secondary',textContent:rate.label+' · '+formatCurrency(rate.amount)});
    button.setAttribute('aria-pressed',String(selected.includes(rate)));
    button.onclick=()=>{
      if (getInvoiceJob()!==job) return;
      if (selected.includes(rate)) return;
      if (selected.length && !confirm('Replace the selected base charge with '+rate.label+'?')) return;
      for (const old of selected) setSelection(job.provider,old.key,{include:false,qty:0});
      setSelection(job.provider,rate.key,{include:true,qty:1});
      renderRateTable();
      renderSummary();
    };
    box.append(button);
  }
  box.append(createElement('a',{href:'#billing',textContent:'Review all rates and extras →'}));
  return box;
}

function drawClock() {
  const panel = document.querySelector('#clock');
  if (!panel) return;
  const job = getInvoiceJob();
  const charges = document.querySelector('#timeCharges');
  charges.replaceChildren();
  const picker = document.querySelector('#switchCall');
  document.querySelector('.steps').hidden = !job;
  document.querySelector('.steps a[href="#photos"]').hidden = !account.user;
  if (!picker.dataset.ready || !job) picker.open = !job;
  picker.dataset.ready = job ? 'yes' : '';
  picker.querySelector('summary').textContent = job ? 'Switch call' : 'Find a call';
  panel.replaceChildren();
  if (!job) {
    panel.textContent = 'Connect Gmail to load your calls.';
    return;
  }
  const active = job.events?.at(-1)?.phase;
  const interval = currentInterval(job);
  const status = createElement('div',{className:'phase-strip'});
  const phaseLabel = interval?.phase || (active==='Stop' ? 'Clock stopped' : job.status);
  const label = job.status==='Completed' ? 'Serviced' : completedCall(job) ? callGroup(job) : phaseLabel;
  document.querySelector('#stepPhase').textContent = label==='Clock stopped' ? 'Stopped' : label;
  status.append(createElement('strong',{textContent:label}));
  if (interval) {
    const timer = createElement('span',{className:'interval',role:'timer'});
    timer.dataset.started = interval.at;
    timer.setAttribute('aria-label','Current interval');
    status.append(timer);
  } else {
    const received = job.received ? new Date(job.received).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : '';
    status.append(createElement('small',{textContent:received}));
  }
  const buttons = createElement('div', {className: 'clock-actions'});
  const scene=job.status==='On scene';
  const towing=job.status==='Vehicle picked up';
  const choices=towing ? [] : scene ? phases.slice(1) : ['En route','On scene'];
  for (const phase of choices) {
    const button=createElement('button',{textContent:phase,disabled:active===phase});
    button.onclick=()=>{
      if (phase==='En route' || phase==='On scene') return advanceJob(job.id,phase);
      recordPhase(job,phase);
      persistState();
      renderInvoice();
      renderJobSelect();
    };
    buttons.append(button);
  }
  const history = createElement('details');
  history.append(createElement('summary', {textContent: 'Time log'}));
  for (const e of job.events || []) history.append(createElement('p', {textContent: e.phase + ' · ' + new Date(e.at).toLocaleString()}));
  const summary = callCard(job);
  const review = createElement('a', {className:'next-step',
    href:job.revenue ? '#invoice' : '#billing', textContent:job.revenue ? 'View invoice →' : 'Review charges →'});
  if (job.status === 'Historical') {
    panel.append(summary,status,createElement('p',{textContent:'Received ' + new Date(job.received).toLocaleString() +
      ' · Imported from Gmail. Check the original rates and enter actual quantities. No time or charges inferred.'}), review);
    return;
  }
  for (const button of buttons.children) button.setAttribute('aria-pressed', String(button.textContent === active));
  function action(text,target) {
    const button=createElement('button',{className:'milestone',textContent:text});
    button.onclick=()=>{
      if (!confirm(text+' for call '+job.id+'?')) return;
      advanceJob(job.id,target);
      if (completedCall(job)) document.querySelector('#billing').scrollIntoView();
    };
    buttons.append(button);
  }
  if (scene) {
    action('Vehicle picked up','Vehicle picked up');
    action('Complete service · No tow','Completed');
  }
  if (towing) action('Delivered','Delivered');
  panel.append(summary,status);
  if (!completedCall(job)) panel.append(buttons);
  panel.append(updateButton(job));
  if (scene) panel.append(sceneDraft(job));
  panel.append(createElement('div', {id:'ticks'}), history, review);
  const rates = state.rates[job.provider].filter(r => r.timer);
  if (rates.length) {
    const hint = {
      BCAA: 'Only complete 15-minute recovery blocks after 30 minutes on scene. Review any remainder.',
      PDG: 'Standby after 15 minutes on scene. Recovery after 20 minutes of recovery.',
      Sykes: 'Use only for winching recovery. Includes standby plus recovery beyond 15 minutes.',
    }[job.provider] || 'Choose the correct vehicle class.';
    charges.append(createElement('strong',{textContent:'Time-based charges'}),
      createElement('p', {className:'muted', textContent: hint + (active === 'Stop' ?
        ' Select eligible time to add it to the draft.' : ' Stop the clock to add time.')}));
    charges.append(createElement('div', {id:'copyStatus', role:'status'}));
    for (const rate of rates) {
      for (const upper of rate.type==='per_hour' ? [false,true] : [false]) {
        const button = createElement('button', {disabled: active !== 'Stop'});
        button.dataset.timer = rate.timer;
        if (upper) button.dataset.upper='true';
        button.onclick = () => {
          const qty = timerChoice(rate,measure(job),upper);
          if (!qty) return;
          if (job.provider === 'AXA') {
            for (const other of rates) {
              if (/standby/i.test(other.timer) === /standby/i.test(rate.timer))
                setSelection(job.provider, other.key, {include:false, qty:0});
            }
          }
          setSelection(job.provider, rate.key, {include:true, qty, fromClock:true});
          renderRateTable();
          renderSummary();
          document.querySelector('#copyStatus').textContent = rate.label + ' copied to draft. Review the summary below.';
        };
        charges.append(button);
      }
    }
  }
  tick();
}

function tick() {
  const now = Date.now();
  const timer = document.querySelector('.interval[data-started]:not([hidden])');
  if (timer) updateInterval(timer, now);
  const ticks = document.querySelector('#ticks');
  if (!ticks) return;
  const job = getInvoiceJob();
  const t = measure(job, now);
  const rows = callRows(job, now, t);
  if (job.provider === 'BCAA') rows.push(['Eligible recovery', elapsed(t.eligibleRE)]);
  if (!ticks.childElementCount) {
    const title = createElement('div',{className:'totals-heading',textContent:'Call totals'});
    title.append(createElement('small',{textContent:'Received '+rows[0][1]}));
    ticks.append(title);
    for (const [i,[label]] of rows.slice(1).entries()) {
      const cell = createElement('div',{textContent:i===1 ? 'Scene time' : label});
      cell.append(createElement('strong'));
      if (i===1) cell.append(createElement('small',{textContent:'Incl. standby & recovery'}));
      if (phases[i]===job.events?.at(-1)?.phase && i<4) cell.className='active-time';
      ticks.append(cell);
    }
  }
  for (let i=1; i<rows.length; i++) {
    const value = ticks.children[i].querySelector('strong');
    if (value.textContent!==rows[i][1]) value.textContent=rows[i][1];
  }
  for (const button of document.querySelectorAll('[data-timer]')) {
    const rate = state.rates[job.provider].find(r => r.timer === button.dataset.timer);
    const qty = timerChoice(rate,t,button.dataset.upper==='true');
    button.hidden=rate.type==='per_hour' && !qty;
    button.disabled = !qty || job.events?.at(-1)?.phase !== 'Stop';
    button.textContent = 'Use ' + rate.label + ' × ' + Number(qty.toFixed(5)) + (rate.type==='per_hour'?' hr':'') + ' · ' + formatCurrency(roundCurrency(qty * rate.amount));
  }
}
