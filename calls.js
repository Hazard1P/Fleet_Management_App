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

// Scene is elapsed attendance. Standby, clean-up and recovery are mutually exclusive subsets.
function measure(job, now = Date.now()) {
  let travel = 0, scene = 0, standby = 0, cleanup = 0, recovery = 0, eligibleSB = 0, eligibleRE = 0;
  const events = job.events || [];
  for (const [i, event] of events.entries()) {
    const duration = Math.max(0, (events[i + 1]?.at ?? now) - event.at);
    if (event.phase === 'En route') travel += duration;
    if (!['On scene', 'Standby', 'Recovery', 'Clean up'].includes(event.phase)) continue;
    const beyond = minutes => Math.max(0, duration - Math.max(0, minutes * minute - scene));
    if (event.phase === 'Standby') {
      standby += duration;
      eligibleSB += beyond(15);
    }
    if (event.phase === 'Clean up') cleanup += duration;
    if (event.phase === 'Recovery') {
      recovery += duration;
      eligibleRE += beyond(30);
    }
    scene += duration;
  }
  return { travel, scene, standby, cleanup, recovery, eligibleSB, eligibleRE };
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
    ...(job.events?.some(e=>e.phase==='Clean up') ? [['Clean-up',elapsed(t.cleanup)]] : []),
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

function mapTarget(job,label,address) {
  const pin=job.pins?.[label==='Pickup'?'location':'destination'];
  return pin?.address===address && Number.isFinite(pin.lat) && Number.isFinite(pin.lng) &&
    Math.abs(pin.lat)<=90 && Math.abs(pin.lng)<=180 && (pin.lat || pin.lng)
    ? pin.lat+','+pin.lng : address;
}

function routeStops(job) {
  const stops=[['Pickup',job.location],['Tow to',job.destination]];
  return job.status==='Vehicle picked up' ? stops.reverse() : stops;
}

function callCard(job) {
  const card = createElement('div',{className:'call-info'});
  const heading = createElement('div',{className:'call-heading'});
  const title = createElement('div');
  title.append(createElement('small',{textContent:job.provider+'  /  #'+(job.dispatchNumber || job.id)}),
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
  const missing=[];
  if (job.id.startsWith('TEMP-') && !job.dispatchNumber) missing.push('call number');
  if (job.provider==='Unassigned') missing.push('provider');
  if (!job.location) missing.push('pickup');
  if (!job.vehicle && !job.vin) missing.push('vehicle');
  if (missing.length) {
    const edit=createElement('button',{type:'button',className:'secondary',textContent:'Add missing details · '+missing.join(', ')});
    edit.onclick=()=>{
      const info=document.querySelector('#info');
      info.open=true;
      const form=document.querySelector('#callFields');
      const target=['dispatchNumber','provider','location','vehicle'].find(name=>form.elements[name] && (!job[name] || job[name]==='Unassigned'));
      form.elements[target]?.focus();
      info.scrollIntoView({block:'center'});
    };
    card.append(edit);
  }
  const contact = [job.vehicle && job.customer,job.phone,job.eta && job.eta!=='Pending' && 'ETA '+job.eta].filter(Boolean);
  if (contact.length) title.append(createElement('span',{className:'contact-line',textContent:contact.join(' · ')}));

  const route = createElement('div',{className:'route'});
  for (const [label,address] of routeStops(job)) {
    if (!address) continue;
    const target=mapTarget(job,label,address);
    const link = createElement('a',{target:'_blank',rel:'noopener noreferrer',
      href:'https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent(target)});
    link.dataset.stop = label;
    const place = createElement('span');
    place.append(createElement('small',{textContent:target===address?label:label+' · GPS'}),document.createTextNode(address));
    if (label==='Pickup' && job.access) place.append(createElement('span',{className:'access',textContent:job.access}));
    link.append(place);
    route.append(link);
  }
  if (route.childElementCount) card.append(route);
  if (!job.location && job.access) card.append(createElement('span',{textContent:job.access}));
  const references=[job.rfid && 'RFID '+job.rfid,job.badgeNumber && 'Badge #'+job.badgeNumber,job.fileNumber && 'File #'+job.fileNumber].filter(Boolean);
  if (references.length) card.append(createElement('span',{className:'contact-line',textContent:references.join(' · ')}));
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
  const at=(status==='On scene' ? job.events?.find(e=>e.phase===phase) :
    job.events?.findLast(e=>e.phase===phase))?.at ?? job.received;
  const label=status==='Completed' ? 'Service completed' : status==='Received' ? 'Call received' : status;
  return {key:status+'-'+at,label,at};
}

const sendingUpdates=new Set();
const updateFeedback=new Map();
function progressNotice(job) {
  const notice=document.querySelector('#progressNotice');
  if (!notice) return;
  notice.textContent=job && updateFeedback.get(job.id) || '';
  notice.hidden=!notice.textContent;
}

async function sendProgress(job,automatic) {
  const {key,label,at}=milestone(job);
  if (job.id.startsWith('TEMP-') && !job.dispatchNumber) return;
  const attempt=job.id+':'+key;
  const to=invoiceRecipient(job);
  const source=job.originalMessageId || job.mailIds?.[0] || job.messageId;
  if (!account.user || !to || !source || job.statusEmails?.[key] || sendingUpdates.has(attempt)) return;
  const invoice=completedCall(job) ? tonksInvoice(job) : '';
  const current=()=>getInvoiceJob()===job && job.dispatchChange?.decision!=='released' && milestone(job).key===key &&
    (!completedCall(job) || invoice===tonksInvoice(job)) &&
    invoiceRecipient(job)===to && (job.originalMessageId || job.mailIds?.[0] || job.messageId)===source &&
    !job.statusEmails?.[key];
  if (!current()) return;
  const body=['Tonks Towing · Call '+(job.dispatchNumber || job.id),label+' · '+new Date(at).toLocaleString('en-CA',
    {timeZone:'America/Vancouver',timeZoneName:'short'}),invoice,job.vehicle,job.location && 'Pickup · '+job.location,
    ['Vehicle picked up','Delivered'].includes(job.status) && job.destination && 'Destination · '+job.destination].filter(Boolean).join('\n');
  sendingUpdates.add(attempt);
  updateFeedback.set(job.id,label+' · Checking Gmail…');
  progressNotice(job);
  try {
    const reply=await sendCallReply(job,body,current,{milestone:true,automatic});
    if (!reply) { updateFeedback.delete(job.id); return; }
    const record=state.jobs.find(j=>j.id===job.id);
    if (record) {
      (record.statusEmails ||= {})[key]={id:reply.id,to:reply.party,at:reply.at};
      persistState();
    }
    if (record && milestone(record).key===key) updateFeedback.set(job.id,label+' · Sent to '+reply.party);
  } catch(error) {
    if (milestone(job).key===key) updateFeedback.set(job.id,label+' · '+error.message+' Review on the Call tab.');
  } finally {
    sendingUpdates.delete(attempt);
    if (getInvoiceJob()?.id===job.id) drawClock();
  }
}

function progressAfterAction(job,target) {
  const arrival=target==='On scene' && job.status!==target && !job.events?.some(e=>e.phase===target);
  updateFeedback.delete(job.id);
  advanceJob(job.id,target);
  if (arrival && job.status===target) return sendProgress(job,true);
}

function updateButton(job) {
  const {key,label}=milestone(job);
  const wrap=createElement('div',{className:'status-email'});
  const sent=job.statusEmails?.[key];
  const to=invoiceRecipient(job);
  if (!account.user || !to || !(job.originalMessageId || job.mailIds?.length || job.messageId)) {
    wrap.append(createElement('small',{textContent:'Original Gmail message required for updates.'}));
    return wrap;
  }
  if (!completedCall(job)) {
    wrap.append(createElement('small',{textContent:'Automatic email on arrival only · '+to}));
  }
  if (!sent) {
    const button=createElement('button',{className:'secondary',textContent:'Email update · '+label,disabled:sendingUpdates.has(job.id+':'+key)});
    button.onclick=()=>{ button.disabled=true; sendProgress(job,false); };
    wrap.append(button);
  } else if (!updateFeedback.has(job.id)) wrap.append(createElement('small',{textContent:label+' · Sent to '+sent.to}));
  return wrap;
}

function sceneDraft(job) {
  const box=createElement('div',{className:'scene-draft'});
  box.append(createElement('strong',{textContent:job.provider+' invoice draft'}));
  const rates=state.rates[job.provider].filter(r=>r.type==='flat' && /^(T · Tow|S · Service|Tow$|Service$|Tow or recovery|Service \(|Lot move)/.test(r.label));
  const selected=rates.filter(r=>getSelection(job.provider,r.key).include);
  for (const rate of rates) {
    const button=createElement('button',{className:'secondary',textContent:rate.label+' · '+formatCurrency(unitPrice(rate,getSelection(job.provider,rate.key)))});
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
  const category=rateClassLabel(job);
  box.append(createElement('a',{href:'#billing',textContent:category?category+' →':'Review all rates and extras →'}));
  return box;
}

function eventLabel(job,event) {
  if (event.phase!=='Stop') return event.phase;
  return completedCall(job) && event===job.events.at(-1) ? 'Call completed' : 'Service ended';
}

function serviceMilestones(job) {
  const rows=[];
  let servicing=false;
  const events=job.events || [];
  for (const [i,{phase,at}] of events.entries()) {
    const time=new Date(at).toLocaleString();
    if (phase==='En route') rows.push(['En route',time]);
    if (phase==='On scene' && !servicing) {
      rows.push(['On location · Service started',time]);
      servicing=true;
    }
    if (phase==='Vehicle picked up' || phase==='Stop') {
      if (servicing) rows.push(['Service ended',time]);
      servicing=false;
      if (phase==='Vehicle picked up') rows.push([phase,time]);
      if (phase==='Stop' && i===events.length-1 && ['Completed','Delivered'].includes(job.status))
        rows.push(['Call completed',time]);
    }
  }
  return rows;
}

function timeline(job) {
  const list=createElement('dl',{className:'event-times'});
  const received=job.received ? new Date(job.received).toLocaleString() : 'Unknown';
  for (const [label,time] of [['Call received',received],...serviceMilestones(job)]) {
    list.append(createElement('dt',{textContent:label}),createElement('dd',{textContent:time}));
  }
  return list;
}

function confirmRelease(job) {
  const to=invoiceRecipient(job);
  const message=to ? 'Email the release notice to '+to+'?' : 'Original sender missing. No email can be sent.';
  return confirm('Release #'+(job.dispatchNumber || job.id)+' and stop timing? No invoice will be sent. '+message);
}

function releaseKey(job) {
  return 'Undispatched-'+job.dispatchChange.confirmedAt;
}

async function notifyRelease(job) {
  if (callGroup(job)!=='Released') return;
  const key=releaseKey(job);
  const attempt=job.id+':'+key;
  if (sendingUpdates.has(attempt) || job.statusEmails?.[key]) return;
  const to=invoiceRecipient(job);
  const number=job.dispatchNumber || job.id;
  const notice=document.querySelector('#releaseNotice');
  const owner=account.user?.owner;
  const source=j=>j.originalMessageId || j.mailIds?.[0] || j.messageId;
  const original=source(job);
  const record=()=>state.jobs.find(j=>j.id===job.id);
  const current=()=>{
    const live=record();
    return account.user?.owner===owner && live && callGroup(live)==='Released' &&
      releaseKey(live)===key && !live.statusEmails?.[key] && invoiceRecipient(live)===to &&
      source(live)===original && (live.dispatchNumber || live.id)===number;
  };
  function show(message) {
    if (!notice || account.user?.owner!==owner) return;
    notice.hidden=false;
    notice.textContent='#'+number+' · '+message;
    notice.href='operations.html?call='+encodeURIComponent(job.id)+'#call';
  }
  sendingUpdates.add(attempt);
  try {
    show('Sending release notice…');
    if (!owner || !original || !to) throw Error('Original Gmail account and call email required.');
    const time=new Date(job.dispatchChange.confirmedAt).toLocaleString('en-CA',{timeZone:'America/Vancouver',timeZoneName:'short'});
    const body=['Tonks Towing · Call '+number,'Undispatched · '+time,'I am no longer assigned to this call.'].join('\n');
    const reply=await sendCallReply(job,body,current,{milestone:true,automatic:true});
    if (owner!==account.user?.owner || !record()) return;
    (record().statusEmails ||= {})[key]={id:reply.id,to:reply.party,at:reply.at};
    persistState();
    show('Release notice sent to '+reply.party);
  } catch(error) {
    show('Release email unconfirmed. '+error.message+' Tap to review.');
  } finally {
    sendingUpdates.delete(attempt);
    if (owner===account.user?.owner && getInvoiceJob()?.id===job.id) drawClock();
  }
}

function decideAssignment(job,release) {
  if (getInvoiceJob()!==job || completedCall(job)) return;
  const change=job.dispatchChange;
  if (release ? callGroup(job)!=='Active' : !change) return;
  const now=Date.now();
  if (release && currentInterval(job)) recordPhase(job,'Stop',now);
  const manual=release && (!change || change.decision);
  job.dispatchChange={
    ...(manual ? {kind:'Undispatched',at:now} : change),
    decision:release?'released':'kept',confirmedAt:now
  };
  persistState();
  const notification=release && notifyRelease(job);
  const next=release && driverQueue(state.jobs);
  const replacement=next && next.active.find(other=>other.id===job.dispatchChange.replacement);
  selectCall(release ? replacement?.id || next.focus?.id || job.id : job.id);
  if (release && state.invoiceJobId!==job.id) {
    window.history.replaceState(null,'','?call='+encodeURIComponent(state.invoiceJobId)+'#call');
  }
  renderInvoice();
  renderJobs();
  renderSnapshot();
  return notification;
}

function drawClock() {
  const panel = document.querySelector('#clock');
  if (!panel) return;
  const job = getInvoiceJob();
  progressNotice(job);
  const charges = document.querySelector('#timeCharges');
  charges.replaceChildren();
  const picker = document.querySelector('#switchCall');
  const steps=document.querySelector('.steps');
  steps.hidden=false;
  for (const link of steps.querySelectorAll('a'))
    link.hidden=(!job && !['#call','#shift'].includes(link.hash)) || (link.hash==='#photos' && !account.user);
  if (!job) document.querySelector('#stepPhase').textContent='No call';
  showCallScreen();
  if (!picker.dataset.ready || !job) picker.open = !job;
  picker.dataset.ready = job ? 'yes' : '';
  picker.querySelector('summary').textContent = job ? 'Switch call' : 'Find a call';
  const timingsOpen=panel.dataset.call===job?.id && panel.querySelector('.timings')?.open;
  panel.dataset.call=job?.id || '';
  panel.replaceChildren();
  if (!job) {
    panel.textContent = 'No active call selected. Choose an assignment, or open Shift to review saved invoices.';
    return;
  }
  document.querySelector('#photoContext').textContent='Photos · #'+(job.dispatchNumber || job.id)+' · '+(job.vehicle || job.provider);
  document.querySelector('#invoiceTimes').replaceChildren(timeline(job));
  const nextStep=document.querySelector('#photoNext');
  nextStep.href=completedCall(job)?'#billing':'#call';
  nextStep.textContent=completedCall(job)?'Continue to charges →':'Return to active call →';
  const active = job.events?.at(-1)?.phase;
  const interval = currentInterval(job);
  const status = createElement('div',{className:'phase-strip'});
  const phaseLabel = interval?.phase || (job.status==='On scene' && active==='Stop' ? 'Clock stopped' : job.status);
  const releasedCall=callGroup(job)==='Released';
  const label = releasedCall ? 'Released' : job.status==='Completed' ? 'Serviced' : completedCall(job) ? callGroup(job) : phaseLabel;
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
  const ended=scene && active==='Stop';
  const stage=releasedCall ? 'Released call' : completedCall(job) ? 'Review completed call' : towing ? 'Drive to drop-off' :
    ended ? 'Finish the call' : scene ? 'Service on location' : job.status==='En route' ? 'Travel to pickup' : 'Review pickup';
  panel.append(createElement('h2',{className:'stage-title',textContent:stage}));
  if (!releasedCall && job.status!=='Historical') {
    const path=createElement('ol',{className:'call-path'});
    const steps=['Received','Travel','Service'];
    if (towing || job.status==='Delivered' || (job.destination && job.status!=='Completed')) steps.push('Tow');
    steps.push('Complete');
    const index=completedCall(job)?steps.length-1:towing?3:scene?2:job.status==='En route'?1:0;
    steps.forEach((name,i)=>{
      const item=createElement('li',{textContent:name,className:i<index?'done':''});
      if (i===index) item.setAttribute('aria-current','step');
      path.append(item);
    });
    panel.append(path);
  }
  const choices=towing || completedCall(job) ? [] : ended ? ['On scene'] :
    scene ? phases.slice(1).filter(p=>p!=='Standby' && !(p==='On scene' && ['Standby','Clean up'].includes(active))) : job.status==='En route' ? ['On scene'] : ['En route'];
  const names={'En route':'Start · En route','On scene':ended?'Resume service':scene?'Servicing':'On location · Start service',Stop:'End service'};
  function changeTimer(phase) {
    recordPhase(job,phase);
    refreshAutoCharges(job);
    renderRateTable();
    renderSummary();
    persistState();
    renderInvoice();
    renderJobSelect();
  }
  for (const phase of choices) {
    const button=createElement('button',{textContent:names[phase] || phase,disabled:active===phase});
    button.onclick=()=>{
      if (phase==='En route' || phase==='On scene') {
        progressAfterAction(job,phase);
        return showCallScreen(true);
      }
      changeTimer(phase);
    };
    buttons.append(button);
  }
  const history = createElement('details');
  history.append(createElement('summary', {textContent: 'Time log'}));
  for (const e of job.events || []) history.append(createElement('p', {textContent: eventLabel(job,e) + ' · ' + new Date(e.at).toLocaleString()}));
  const summary = callCard(job);
  const review = createElement('a', {className:'next-step',
    href:job.revenue ? '#invoice' : '#billing', textContent:job.revenue ? 'View invoice →' : 'Review charges →'});
  const change=job.dispatchChange;
  if (change && (!change.decision || change.decision==='released') && !completedCall(job)) {
    const released=change.decision==='released';
    panel.append(status,summary,createElement('strong',{textContent:
      (released?'Released':change.kind)+' · Confirm instructions with dispatch'+(interval?' · Timer still running':'')}));
    if (change.replacement) panel.append(createElement('a',{className:'next-step',
      href:'operations.html?call='+encodeURIComponent(change.replacement)+'#call',textContent:'Review replacement #'+change.replacement}));
    for (const decision of released?['keep']:['release','keep']) {
      const release=decision==='release';
      const text=release?(interval?'Stop timer and release call':'Release call'):(released?'Restore call':'Keep assignment');
      const button=createElement('button',{className:'secondary',textContent:text});
      button.onclick=()=>{
        if (release ? !confirmRelease(job) : !confirm('Confirmed with dispatch? '+text+' #'+(job.dispatchNumber || job.id)+'?')) return;
        decideAssignment(job,release);
      };
      panel.append(button);
    }
    if (released) {
      const key=releaseKey(job);
      const sent=job.statusEmails?.[key];
      const pending=sendingUpdates.has(job.id+':'+key);
      if (sent || pending) panel.append(createElement('small',{textContent:sent?'Release notice sent to '+sent.to:'Sending release notice…'}));
      else {
        const retry=createElement('button',{className:'secondary',textContent:'Send release notice'});
        retry.onclick=()=>{
          if (confirm('Check Gmail Sent first to avoid a duplicate. Send release notice to '+(invoiceRecipient(job) || 'the original sender')+'?')) notifyRelease(job);
        };
        panel.append(retry);
      }
    }
    panel.append(history);
    return;
  }
  if (job.status === 'Historical') {
    panel.append(summary,status,createElement('p',{textContent:'Received ' + new Date(job.received).toLocaleString() +
      ' · Imported from Gmail. Check the original rates and enter actual quantities. No time or charges inferred.'}), review);
    return;
  }
  for (const button of buttons.children) button.setAttribute('aria-pressed', String(button.disabled));
  function action(text,target) {
    const primary=target==='Delivered' || (target==='Vehicle picked up' && Boolean(job.destination?.trim()));
    const button=createElement('button',{className:primary?'milestone':'secondary',textContent:text});
    button.onclick=()=>{
      if (target==='Completed' || target==='Delivered') return finishCallDialog(job,target);
      if (!confirm(text+' for call '+(job.dispatchNumber || job.id)+'?')) return;
      progressAfterAction(job,target);
      showCallScreen(true);
    };
    buttons.append(button);
  }
  if (scene) {
    action('Vehicle picked up','Vehicle picked up');
    action('Complete service · No tow','Completed');
  }
  if (towing) action('Delivered','Delivered');
  panel.append(status,summary);
  if (scene && !ended && callGroup(job)==='Active') {
    const services=[['Standby','standby','standbyEstimate']];
    if (['RCMP','ICBC'].includes(job.provider) || active==='Clean up')
      services.push(['Clean up','clean-up','cleanupEstimate']);
    for (const [phase,label,id] of services) {
      const running=active===phase;
      const control=createElement('div',{className:'standby-control'});
      const previous=active==='Clean up'?'clean-up':active?.toLowerCase();
      const start=(previous && active!=='On scene'?'End '+previous+' · ':'')+'Start '+label;
      const toggle=createElement('button',{type:'button',className:'secondary',
        textContent:running?'End '+label+' · Resume service':start});
      toggle.setAttribute('aria-describedby',id);
      toggle.onclick=()=>{
        if (getInvoiceJob()!==job || job.events?.at(-1)?.phase!==active || job.status!=='On scene' ||
            callGroup(job)!=='Active' || (job.dispatchChange && !job.dispatchChange.decision)) return;
        changeTimer(running?'On scene':phase);
      };
      control.append(toggle,createElement('small',{id}));
      panel.append(control);
    }
  }
  if (!completedCall(job)) panel.append(buttons);
  if (callGroup(job)==='Active') {
    const release=createElement('button',{type:'button',className:'secondary',textContent:'Undispatched · Release call'});
    release.onclick=()=>{
      if (confirmRelease(job)) decideAssignment(job,true);
    };
    panel.append(release);
  }
  panel.append(updateButton(job));
  if (ratesPending(job)) panel.append(createElement('p',{className:'billing-guide',textContent:pendingRateMessage(job)}));
  else if (scene && !ended) panel.append(sceneDraft(job),createElement('div',{id:'liveEstimate',className:'billing-guide'}));
  const timings=createElement('details',{className:'timings',open:Boolean(timingsOpen)});
  timings.append(createElement('summary',{textContent:'Call times & activity'}),timeline(job));
  if (scene || towing || completedCall(job)) timings.append(createElement('div', {id:'ticks'}));
  if (job.events?.length) timings.append(history);
  panel.append(timings);
  if (scene || towing || completedCall(job)) panel.append(review);
  const rates = state.rates[job.provider].filter(r => r.timer);
  if (rates.length && (scene || towing || completedCall(job))) {
    const hint = {
      BCAA: 'Only complete 15-minute recovery blocks after 30 minutes on scene. Review any remainder.',
      PDG: 'Standby after 15 minutes on scene. Recovery after 20 minutes of recovery.',
      Sykes: 'Use only for winching recovery. Includes standby plus recovery beyond 15 minutes.',
    }[job.provider] || 'Choose the correct vehicle class.';
    charges.append(createElement('strong',{textContent:'Time-based charges'}),
      createElement('p', {className:'muted', textContent: hint + (active === 'Stop' ?
        ' Use a time below to override the draft.' : ' Stop the clock to add time.')}));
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
  const t = measure(job, Math.floor(now/1000)*1000);
  const standby=document.querySelector('#standbyEstimate');
  if (standby) standby.textContent=standbyEstimate(job,t);
  const cleanup=document.querySelector('#cleanupEstimate');
  if (cleanup) cleanup.textContent=serviceEstimate(job,t,'Clean up');
  const live=document.querySelector('#liveEstimate');
  if (live) live.textContent=liveEstimate(job,t);
  const rows = callRows(job, now, t);
  if (job.provider === 'BCAA') rows.push(['Eligible recovery', elapsed(t.eligibleRE)]);
  if (!ticks.childElementCount) {
    const title = createElement('div',{className:'totals-heading',textContent:'Call totals'});
    title.append(createElement('small',{textContent:'Received '+rows[0][1]}));
    ticks.append(title);
    for (const [i,[label]] of rows.slice(1).entries()) {
      const cell = createElement('div',{textContent:i===1 ? 'Scene time' : label});
      cell.append(createElement('strong'));
      if (i===1) cell.append(createElement('small',{textContent:'Includes all service timers'}));
      if ((i<4 && phases[i]===job.events?.at(-1)?.phase) || (label==='Clean-up' && job.events?.at(-1)?.phase==='Clean up')) cell.className='active-time';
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
    const price=unitPrice(rate,getSelection(job.provider,rate.key));
    button.textContent = 'Use ' + rate.label + ' × ' + Number(qty.toFixed(5)) + (rate.type==='per_hour'?' hr':'') + ' · ' + formatCurrency(roundCurrency(qty * price));
  }
}

function standbyEstimate(job,t) {
  return serviceEstimate(job,t,'Standby');
}

function serviceEstimate(job,t,phase) {
  const cleanup=phase==='Clean up';
  const label=cleanup?'Clean-up':'Standby';
  const duration=cleanup?t.cleanup:t.standby;
  const draft=job.draft?.[job.provider] || {};
  const schedule=billingProvider(job.provider,draft);
  const prefix=label+' '+elapsed(duration)+' · ';
  const rates=invoiceRates(job.provider,draft).filter(r=>cleanup ? r.service===phase || /\bclean up$/i.test(r.label) : /\bstandby\b/i.test(r.label));
  const selected=rates.filter(r=>draft[r.key]?.include);
  if (selected.length>1) return prefix+'Check multiple '+label.toLowerCase()+' charges.';
  let rate=selected[0] || (rates.length===1 ? rates[0] : null);
  if (!rate && schedule==='ICBC')
    rate=rates.find(r=>r.label==='Cat '+icbcTimeCategory(draft)+' · '+phase);
  if (!rate && schedule==='AXA' && billingMode(job)==='standard')
    rate=rates.find(r=>r.timer==='standby');
  if (schedule==='RCMP' && !rate) return prefix+'Choose GVW or motorcycle in Charges.';
  if (!rate) return prefix+(rates.length ?
    'Choose the '+label.toLowerCase()+' class in Charges.' : 'Time recorded only. Verify coverage.');
  if (schedule==='Sykes' && !job.winchConfirmed) return prefix+'Confirm winching eligibility in Charges.';
  const amount=unitPrice(rate,draft[rate.key]);
  const hourly=rate.type==='per_hour';
  const raw=rate.timer ? timedQuantity(rate.timer,t) : duration/(60*minute);
  const qty=hourly ? Math.floor(raw*2)/2 : raw;
  const subtotal=q=>formatCurrency(rateSubtotal(schedule,rate,q,amount));
  const parts=[hourly ? subtotal(.5)+' / 30 min' : subtotal(1)+' / min',
    (schedule==='Sykes'?'With winch ':'Estimate ')+subtotal(qty)];
  if (rate.timer==='pdgStandby' && t.scene<15*minute)
    parts.push('Included scene time left '+elapsed(15*minute-t.scene));
  else if (hourly && job.events?.at(-1)?.phase===phase)
    parts.push('Next block in '+elapsed(30*minute-Math.round(raw*60*minute)%(30*minute)));
  if (billingMode(job)==='manual' || (draft[rate.key] && !draft[rate.key].automatic))
    parts.push('Verify manual charge');
  return prefix+parts.join(' · ');
}

function liveEstimate(job,t) {
  const {plan}=billingPlan(job,t);
  const draft={...job.draft?.[job.provider]};
  for (const key of Object.keys(draft)) if (draft[key].automatic) delete draft[key];
  const {total}=calculateTotal(job.provider,{[job.provider]:{...draft,...plan}});
  const parts=['Estimated draft '+formatCurrency(total)];
  const phase=job.events.at(-1).phase;
  if (phase==='Standby') return parts[0];
  if (job.provider==='BCAA' && phase==='Recovery') {
    const wait=Math.max(0,30*minute-t.scene)+15*minute-t.eligibleRE%(15*minute);
    parts.push('Next full recovery block in '+elapsed(wait));
  } else if (job.provider==='PDG' && phase==='Recovery') {
    const wait=20*minute-t.recovery;
    parts.push(wait>0?'Included time left '+elapsed(wait):phase+' eligible for review');
  } else if (phase==='Recovery') {
    const rate=state.rates[job.provider].find(r=>r.timer && r.type==='per_hour' &&
      (r.timer==='sykesTime' || r.timer.toLowerCase().endsWith(phase.toLowerCase())));
    if (rate) {
      const included=rate.timer==='sykesTime' && phase==='Recovery'?Math.max(0,15*minute-t.recovery):0;
      const used=Math.round(timedQuantity(rate.timer,t)*60*minute);
      parts.push('Next half hour in '+elapsed(included+30*minute-used%(30*minute)));
    }
  }
  return parts.join(' · ');
}
