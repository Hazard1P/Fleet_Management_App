const minute = 60000;
const phases = ['En route', 'On scene', 'Standby', 'Recovery', 'Stop'];

function recordPhase(job, phase, at = Date.now()) {
  job.events ||= [];
  at = Math.floor(at / 1000) * 1000;
  if (job.events.at(-1)?.phase === phase) return;
  job.events.push({ phase, at });
  // Resuming makes previously copied time stale. Leave manual quantities alone.
  if (phase !== 'Stop') {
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

function callRows(job, now = Date.now()) {
  const t = measure(job, now);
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

function drawClock() {
  const panel = document.querySelector('#clock');
  if (!panel) return;
  panel.replaceChildren();
  const job = getInvoiceJob();
  if (!job) {
    panel.textContent = 'Add a call below or import a dispatch to start timing.';
    return;
  }
  const active = job.events?.at(-1)?.phase;
  const buttons = createElement('div', {className: 'clock-actions'});
  for (const phase of phases) {
    const button = createElement('button', {textContent: phase, disabled: active === phase || job.status === 'Delivered'});
    button.onclick = () => {
      if (phase === 'En route' || (phase !== 'Stop' && job.status !== 'On scene')) {
        advanceJob(job.id, phase === 'En route' ? phase : 'On scene');
      }
      recordPhase(job, phase);
      persistState();
      drawClock();
    };
    buttons.append(button);
  }
  const history = createElement('details');
  history.append(createElement('summary', {textContent: 'Time log'}));
  for (const e of job.events || []) history.append(createElement('p', {textContent: e.phase + ' · ' + new Date(e.at).toLocaleString()}));
  panel.append(createElement('strong', {textContent: [job.provider, job.location, callDetails(job)].filter(Boolean).join(' · ')}),
    createElement('div', {id:'ticks'}), buttons, history);
  const rates = state.rates[job.provider].filter(r => r.timer);
  if (rates.length) {
    const hint = {
      BCAA: 'Only complete 15-minute recovery blocks after 30 minutes on scene. Review any remainder.',
      PDG: 'Standby after 15 minutes on scene. Recovery after 20 minutes of recovery.',
      Sykes: 'Use only for winching recovery. Includes standby plus recovery beyond 15 minutes.',
    }[job.provider] || 'Choose the correct vehicle class.';
    panel.append(createElement('p', {className:'muted', textContent: hint + ' Stop first. Copy time to the draft, review and apply charges.'}));
    panel.append(createElement('div', {id:'copyStatus', role:'status'}));
    for (const rate of rates) {
      const button = createElement('button', {disabled: active !== 'Stop'});
      button.dataset.timer = rate.timer;
      button.onclick = () => {
        const qty = timedQuantity(rate.timer, measure(job));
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
      panel.append(button);
    }
  }
  tick();
}

function tick() {
  const ticks = document.querySelector('#ticks');
  if (!ticks) return;
  const job = getInvoiceJob();
  const now = Math.floor(Date.now() / 1000) * 1000;
  const t = measure(job, now);
  const rows = callRows(job, now);
  if (job.provider === 'BCAA') rows.push(['Eligible recovery', elapsed(t.eligibleRE)]);
  ticks.replaceChildren(...rows.map(([label, value]) => {
    const cell = createElement('div', {textContent: label});
    cell.append(createElement('strong', {textContent:value}));
    return cell;
  }));
  for (const button of document.querySelectorAll('[data-timer]')) {
    const rate = state.rates[job.provider].find(r => r.timer === button.dataset.timer);
    const qty = timedQuantity(rate.timer, t);
    button.disabled = !qty || job.events?.at(-1)?.phase !== 'Stop';
    button.textContent = 'Use ' + rate.label + ' × ' + Number(qty.toFixed(5)) + ' · ' + formatCurrency(roundCurrency(qty * rate.amount));
  }
}
