// One field definition for manual intake, imported calls and operator edits.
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

function postMessageToCall(job, text, author) {
  if (!job || !text.trim()) return;
  (job.messages ||= []).push({text:text.trim(), author, at:Date.now()});
  persistState();
  showThread(job);
}

function showThread(job) {
  const messages = job.messages || [];
  document.querySelector('#threadTitle').textContent = 'Call messages · ' + messages.length;
  const thread = document.querySelector('#thread');
  thread.replaceChildren();
  for (const entry of messages) {
    const row = createElement('article');
    row.append(createElement('small', {textContent:entry.author + ' · ' + new Date(entry.at).toLocaleString()}),
      createElement('div', {textContent:entry.text}));
    thread.append(row);
  }
  thread.scrollTop = thread.scrollHeight;
}

function showRecord(job) {
  const panel = document.querySelector('#record');
  if (!panel) return;
  panel.hidden = !job;
  if (!job) return;
  showPhotos(job);
  const form = document.querySelector('#callFields');
  const post = document.querySelector('#post');
  if (panel.dataset.call !== job.id) {
    panel.dataset.call = job.id;
    form.replaceChildren();
    buildFields(form,job);
    post.reset();
    document.querySelector('#saved').textContent = 'Changes save on leaving each field.';
  }
  for (const input of form.elements) {
    if (input !== document.activeElement) input.value = job[input.name] || '';
  }
  form.onsubmit = event => { event.preventDefault(); document.activeElement.blur(); };
  showThread(job);
  post.onsubmit = event => {
    event.preventDefault();
    postMessageToCall(getInvoiceJob(), post.querySelector('textarea').value,
      document.querySelector('#clock') ? 'Operator' : 'Office');
    post.reset();
  };
}

function invoiceDetailsFor(job) {
  const keys = ['id','provider',...Object.keys(callFields)];
  return Object.fromEntries(keys.map(key => [key,job[key] || '']));
}

function invoiceChanged(job, lines) {
  const saved = job.revenue;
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
  renderFleet();
});
