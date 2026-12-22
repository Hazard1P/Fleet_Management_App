// Shared fields for imported calls and operator edits.
const callFields = {
  customer:'Customer', phone:'Phone', location:'Pickup', access:'Access / parking',
  destination:'Tow destination', vehicle:'Vehicle', vin:'VIN', eta:'ETA',
  billTo:'Bill to', reference:'Reference', notes:'Work notes',
};

function buildFields(form, job) {
  for (const [name, title] of Object.entries(callFields)) {
    const label = createElement('label', {textContent:title});
    const input = createElement(name === 'notes' ? 'textarea' : 'input', {
      name, value:job?.[name] || '', required:['customer','location'].includes(name),
    });
    if (name === 'phone') input.type = 'tel';
    if (job) input.onchange = () => {
      const value = input.value.trim();
      const current = getInvoiceJob();
      if (current?.id !== job.id) return;
      if (input.required && !value) {
        input.value = current[name];
        return;
      }
      if (value===current[name]) return;
      (current.corrections ||= []).push({at:Date.now(),label:title,before:current[name] || '',after:value});
      current[name] = value;
      persistState();
      renderInvoice();
      renderJobs();
      document.querySelector('#saved').textContent = title + ' updated for ' + current.id;
    };
    label.append(input);
    form.insertBefore(label, form.querySelector('button'));
  }
}

function showRecord(job) {
  const panel = document.querySelector('#record');
  if (!panel) return;
  panel.hidden = !job;
  if (!job) return;
  showPhotos(job);
  showTimeEditor(job);
  const form = document.querySelector('#callFields');
  if (panel.dataset.call !== job.id) {
    panel.dataset.call = job.id;
    form.replaceChildren();
    buildFields(form,job);
    document.querySelector('#saved').textContent = 'Changes save on leaving each field.';
  }
  for (const input of form.elements) {
    if (input !== document.activeElement) input.value = job[input.name] || '';
  }
  form.onsubmit = event => { event.preventDefault(); document.activeElement.blur(); };

}

function invoiceDetailsFor(job) {
  const keys = ['id','provider',...Object.keys(callFields)];
  return Object.fromEntries(keys.map(key => [key,job[key] || '']));
}

function invoiceChanged(job, lines) {
  const saved = job.revenue;
  if (saved && (saved.timeRevision || 0)!==(job.timeRevision || 0)) return true;
  if (saved?.details && Object.entries(invoiceDetailsFor(job)).some(([key,value]) => saved.details[key] !== value)) return true;
  // The first row is the receipt timestamp formatted in the original device's locale.
  if (saved?.times && JSON.stringify(saved.times.slice(1)) !== JSON.stringify(callRows(job).slice(1))) return true;
  return JSON.stringify(saved?.lines || []) !== JSON.stringify(lines);
}

function completedCall(job) {
  return job.status==='Delivered' || job.status==='Historical';
}

function showBilling(job, lines) {
  const panel = document.querySelector('#invoice');
  if (!panel) return;
  panel.hidden = document.querySelector('#billing').hidden = !job;
  if (!job) return;
  const saved = job.revenue;
  const changed = invoiceChanged(job, lines);
  const running = job.events?.length && job.events.at(-1).phase !== 'Stop';
  document.querySelector('#rateTitle').textContent = job.provider + ' charges · ' + job.id;
  document.querySelector('#invoiceTitle').textContent = 'Invoice ' + job.id + ' · ' + (job.billTo || job.customer);
  const save = panel.querySelector('.attach-to-job');
  save.textContent = saved ? 'Update invoice ' + job.id : 'Save invoice ' + job.id;
  save.disabled = !completedCall(job) || !lines.length || Boolean(running) || (saved && !changed);
  const email = panel.querySelector('#emailInvoice');
  const to = invoiceRecipient(job);
  email.disabled = !account.user || !to || !saved || changed || !completedCall(job) || Boolean(running) || invoiceSending;
  email.textContent = job.invoiceSent ? 'Review and resend invoice' : 'Review and email invoice';
  email.onclick = ()=>sendOperatorInvoice(job);
  panel.querySelector('#invoiceRecipient').textContent = to ? 'Original sender · ' + to : 'No single original sender found in call history.';
  const result = panel.querySelector('#invoiceResult');
  if (result.dataset.job!==job.id) {
    result.dataset.job = job.id;
    result.textContent = '';
  }
  if (job.invoiceSent) result.textContent = 'Sent to ' + job.invoiceSent.to + ' · ' + new Date(job.invoiceSent.at).toLocaleString();
  panel.querySelector('.export-csv').disabled = !saved;
  panel.querySelector('#billingState').textContent = !completedCall(job) ? 'Mark this call Delivered before saving the invoice.' : running ? 'Stop timing and review time charges before saving.' :
    saved ? job.invoiceStatus + ' · Saved ' + formatCurrency(saved.total) + (changed ? ' · Draft differs from saved invoice.' : '') :
    'Draft · Review the quantities before saving.';
}

// Keep the call being viewed local to this tab when the other workspace saves.
window.addEventListener('storage', event => {
  if (account.user || event.key !== STORAGE_KEY || !event.newValue) return;
  const selected = state.invoiceJobId;
  const {rateFilter, showSelectedOnly} = state;
  hydrateState();
  Object.assign(state,{rateFilter,showSelectedOnly});
  selectCall(state.jobs.some(j => j.id === selected) ? selected : state.invoiceJobId);
  renderJobSelect();
  renderInvoice();
  renderJobs();
  renderSnapshot();
});

function localInputTime(at) {
  const date=new Date(at);
  return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
}

function correctTimes(job,values,now=Date.now()) {
  const events=job.events || [];
  if (values.length!==events.length+1 || values.some((at,i)=>
    !Number.isFinite(at) || at>now || (i && at<values[i-1])))
    throw Error('Enter valid times in chronological order, up to the present.');
  const old=[job.received,...events.map(e=>e.at)];
  if (old.every((at,i)=>values[i]===at)) return false;
  const labels=['Call received',...events.map(e=>e.phase)];
  for (const [i,at] of values.entries()) {
    if (old[i]===at) continue;
    (job.corrections ||= []).push({at:now,label:labels[i],before:new Date(old[i]).toISOString(),after:new Date(at).toISOString()});
    if (i===0) job.received=at;
    else events[i-1].at=at;
  }
  job.timeRevision=(job.timeRevision || 0)+1;
  for (const item of Object.values(job.draft?.[job.provider] || {})) {
    if (item.fromClock) Object.assign(item,{include:false,qty:0,fromClock:false});
  }
  return true;
}

function showTimeEditor(job) {
  const form=document.querySelector('#timeFields');
  const feedback=document.querySelector('#timeFeedback');
  const log=document.querySelector('#corrections');
  log.replaceChildren();
  for (const entry of [...(job.corrections || [])].reverse()) {
    log.append(createElement('p',{textContent:new Date(entry.at).toLocaleString()+' · '+entry.label+' · '+
      (entry.before || 'Blank')+' → '+(entry.after || 'Blank')}));
  }
  for (const previous of job.previousInvoices || []) {
    log.append(createElement('p',{textContent:'Previous invoice · '+previous.status+' · '+
      formatCurrency(previous.invoice.total)+' · Replaced '+new Date(previous.at).toLocaleString()}));
  }
  const events=[{phase:'Call received',at:job.received},...(job.events || [])];
  const key=JSON.stringify([job.id,events]);
  if (form.dataset.key===key) return;
  form.dataset.key=key;
  feedback.textContent='Local device time. Corrections clear copied time charges for review.';
  form.replaceChildren();
  const inputs=events.map(event=>{
    const label=createElement('label',{textContent:event.phase});
    const input=createElement('input',{type:'datetime-local',step:'1',required:true});
    if (Number.isFinite(event.at)) input.value=localInputTime(event.at);
    input.defaultValue=input.value;
    label.append(input);
    form.append(label);
    return input;
  });
  form.append(createElement('button',{type:'submit',textContent:'Save corrected times'}));
  form.onsubmit=event=>{
    event.preventDefault();
    const current=getInvoiceJob();
    if (current.id!==job.id || key!==form.dataset.key) return;
    const values=inputs.map((input,i)=>input.value===input.defaultValue?events[i].at:new Date(input.value).getTime());
    try {
      if (!correctTimes(current,values)) return;
      state.jobs.sort((a,b)=>b.received-a.received);
      persistState();
      renderJobs();
      renderRateTable();
      renderSummary();
      renderInvoice();
      feedback.textContent='Times corrected. Review time charges and update the invoice if needed.';
    } catch(error) { feedback.textContent=error.message; }
  };
}
