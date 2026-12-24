// Shared fields for imported calls and operator edits.
const callFields = {
  customer:'Customer', phone:'Phone', location:'Pickup', access:'Access / parking',
  destination:'Tow destination', vehicle:'Vehicle', vin:'VIN', eta:'ETA',
  billTo:'Bill to', reference:'Reference', notes:'Work notes',
};

function caseFields(job) {
  return ['RCMP',"Jon's"].includes(job?.provider) ?
    {badgeNumber:'Badge #',fileNumber:'File #'} : {};
}

function caseEditor(job) {
  const fields=caseFields(job);
  if (!Object.keys(fields).length) return null;
  const box=createElement('fieldset',{className:'payment-fields'});
  box.append(createElement('legend',{textContent:'Call references · optional'}));
  const grid=createElement('div');
  for (const [name,title] of Object.entries(fields)) {
    const label=createElement('label',{textContent:title});
    label.append(createElement('input',{name,value:job[name] || '',autocomplete:'off',maxLength:64}));
    grid.append(label);
  }
  box.append(grid);
  return box;
}

function saveCaseFields(job,box) {
  if (!box) return;
  const fields=caseFields(job);
  for (const input of box.elements) {
    const value=input.value.trim();
    const before=job[input.name] || '';
    if (value===before) continue;
    (job.corrections ||= []).push({at:Date.now(),label:fields[input.name],before,after:value});
    job[input.name]=value;
  }
}

function buildFields(form, job) {
  // Keep the storage ID stable so photos, timers and Gmail links stay attached.
  if (job?.provider==='Unassigned' || job?.id?.startsWith('TEMP-')) {
    const add=(name,title,input)=>{
      const label=createElement('label',{textContent:title});
      input.name=name;
      input.onchange=()=>{
        const current=getInvoiceJob();
        if (current?.id!==job.id) return;
        const value=input.value.trim();
        if (value===current[name]) return;
        if (name==='dispatchNumber' && (!/^\d{1,24}$/.test(value) ||
            state.jobs.some(j=>j.id!==job.id && (j.id===value || j.dispatchNumber===value)))) {
          input.value=current[name] || '';
          document.querySelector('#saved').textContent='Enter a unique numeric call number. Check My Call for an existing record.';
          return;
        }
        if (name==='provider' && (!Object.hasOwn(state.rates,value) || value==='Unassigned' ||
            !confirm('Use '+value+' rates for this call?'))) {
          input.value=current.provider;
          return;
        }
        (current.corrections ||= []).push({at:Date.now(),label:title,before:current[name] || '',after:value});
        current[name]=value;
        persistState();
        selectCall(current.id);
        renderInvoice();
        renderJobs();
      };
      label.append(input);
      form.append(label);
    };
    if (job.id.startsWith('TEMP-')) add('dispatchNumber','Confirmed dispatch number',
      createElement('input',{inputMode:'numeric',maxLength:24}));
    if (job.provider==='Unassigned') {
      const select=document.createElement('select');
      for (const name of Object.keys(state.rates))
        select.append(createElement('option',{value:name,textContent:name}));
      add('provider','Confirm service provider',select);
    }
  }

  for (const [name, title] of Object.entries({...callFields,...caseFields(job)})) {
    const label = createElement('label', {textContent:title});
    const input = createElement(name === 'notes' ? 'textarea' : 'input', {
      name, value:job?.[name] || '', required:!job && ['customer','location'].includes(name),
    });
    if (Object.hasOwn(caseFields(job),name)) input.maxLength=64;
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
      if (name==='location' || name==='destination') delete current.pins?.[name];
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
  showMileage(job);
  showPhotos(job);
  showTimeEditor(job);
  panel.querySelector(".payment-fields")?.remove();
  if (completedCall(job)) panel.append(paymentEditor(job));
  const form = document.querySelector('#callFields');
  if (panel.dataset.call !== job.id || panel.dataset.provider !== job.provider) {
    panel.dataset.provider=job.provider;
    panel.dataset.call = job.id;
    form.replaceChildren();
    buildFields(form,job);
    setupVinScan(job.id);
    document.querySelector('#saved').textContent = 'Changes save on leaving each field.';
  }
  for (const input of form.elements) {
    if (input !== document.activeElement) input.value = job[input.name] || '';
  }
  form.onsubmit = event => { event.preventDefault(); document.activeElement.blur(); };

}

function invoiceDetailsFor(job) {
  const keys = ['id','provider',...Object.keys(callFields)];
  return Object.fromEntries(keys.map(key => [key,key==='id' ? job.dispatchNumber || job.id : job[key] || '']));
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
  return ['Completed','Delivered','Historical'].includes(job.status);
}

function invoiceProgress(job, lines) {
  const running = Boolean(job.events?.length && job.events.at(-1).phase !== 'Stop');
  const complete = completedCall(job) && !running;
  const changed = invoiceChanged(job, lines);
  const saved = Boolean(job.revenue && !changed);
  const sent = Boolean(saved && job.invoiceSent);
  const next = !complete ? 'call' : !lines.length ? 'billing' : !saved ? 'save' : sent ? 'sent' : 'review';
  return {complete, saved, sent, next};
}

function showBilling(job, lines) {
  const panel = document.querySelector('#invoice');
  if (!panel) return;
  panel.hidden = document.querySelector('#billing').hidden = !job;
  if (!job) return;
  const saved = job.revenue;
  const progress = invoiceProgress(job, lines);
  const checkpoint = (id,done,text) => {
    const item = panel.querySelector(id);
    item.classList.toggle('done',done);
    item.textContent=text;
  };
  checkpoint('#finishCheck',progress.complete,job.status==='Historical' ? 'Imported' : progress.complete ? (job.status==='Completed' ? 'Serviced' : 'Delivered') : 'Finish call');
  checkpoint('#saveCheck',progress.saved,progress.saved ? 'Saved' : saved ? 'Update' : 'Save');
  checkpoint('#sendCheck',progress.sent,progress.sent ? 'Sent' : 'Email');
  const next = panel.querySelector('#invoiceNext');
  next.hidden = !['call','billing'].includes(progress.next);
  next.href = '#'+progress.next;
  next.textContent = progress.next==='call' ? 'Return to call →' : 'Choose charges →';
  document.querySelector('#rateTitle').textContent = job.provider + ' charges · ' + job.id;
  document.querySelector('#invoiceTitle').textContent = 'Invoice ' + (job.dispatchNumber || job.id) + ' · ' + (job.billTo || job.customer || job.provider);
  const save = panel.querySelector('.attach-to-job');
  save.textContent = saved ? 'Update invoice ' + job.id : 'Save invoice ' + job.id;
  save.disabled = save.hidden = progress.next!=='save';
  const email = panel.querySelector('#emailInvoice');
  const to = invoiceRecipient(job);
  const linked = Boolean(job.originalMessageId || job.mailIds?.[0] || job.messageId);
  email.hidden = !progress.saved;
  email.disabled = !!job.shiftSending || !account.user || !linked || !to || !progress.saved || !progress.complete || !lines.length || invoiceSending;
  email.textContent = job.invoiceSent ? 'Review and resend invoice' : 'Review and email invoice';
  email.onclick = ()=>sendOperatorInvoice(job);
  panel.querySelector('#invoiceRecipient').textContent = !linked ? 'No original Gmail message linked to this call.' :
    !to ? 'No single original sender found in call history.' : 'Original sender · ' + to;
  const result = panel.querySelector('#invoiceResult');
  const receiptKey = JSON.stringify([job.id,job.invoiceSent?.at,progress.saved]);
  if (result.dataset.receipt!==receiptKey) {
    result.dataset.job = job.id;
    result.dataset.receipt = receiptKey;
    result.textContent = '';
  }
  if (job.invoiceSent) result.textContent = (progress.sent ? 'Sent to ' : 'Previous version sent to ') + job.invoiceSent.to + ' · ' + new Date(job.invoiceSent.at).toLocaleString();
  const snapshot = panel.querySelector('#savedInvoice');
  snapshot.hidden = !saved;
  if (snapshot.dataset.job!==job.id) {
    snapshot.open=false;
    snapshot.dataset.job=job.id;
  }
  const savedLabel = saved && (job.invoiceStatus || 'Draft') + ' · Saved ' + formatCurrency(saved.total);
  const guidance = {
    call:'Finish the call and stop timing before saving.',
    billing: saved ? 'No charges selected. The saved invoice is unchanged.' : 'Select charges to build this invoice.',
    save: saved ? 'The draft has changed. Review it before replacing the saved invoice.' :
      job.status==='Historical' ? 'Confirm the service date and applicable rates before saving.' : 'Check the quantities before saving.',
    review:savedLabel,
    sent:savedLabel,
  };
  const held=ratesPending(job);
  document.querySelector('#billing').classList.toggle('rates-pending',held);
  panel.classList.toggle('rates-pending',held);
  panel.querySelector('#billingState').textContent = held ? pendingRateMessage(job) : guidance[progress.next];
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
  const labels=['Call received',...events.map(e=>eventLabel(job,e))];
  for (const [i,at] of values.entries()) {
    if (old[i]===at) continue;
    (job.corrections ||= []).push({at:now,label:labels[i],before:new Date(old[i]).toISOString(),after:new Date(at).toISOString()});
    if (i===0) job.received=at;
    else {
      events[i-1].at=at;
      if (i===1) job.workStartedAt=at;
    }
  }
  job.timeRevision=(job.timeRevision || 0)+1;
  for (const item of Object.values(job.draft?.[job.provider] || {})) {
    if (item.fromClock) Object.assign(item,{include:false,qty:0,fromClock:false});
  }
  refreshAutoCharges(job);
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
    const label=createElement('label',{textContent:eventLabel(job,event)});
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

// Internal references live outside invoiceDetailsFor and customer correspondence.
function finishCallDialog(job,target) {
  const dialog=createElement('dialog',{className:'finish-call'});
  const title=createElement('h2',{id:'finishTitle',textContent:'Finish call #'+job.id});
  dialog.setAttribute('aria-labelledby',title.id);
  const editor=paymentEditor(job,true);
  const references=caseEditor(job);
  const submit=createElement('button',{textContent:target==='Delivered'?'Confirm delivery':'Complete service'});
  const cancel=createElement('button',{className:'secondary',textContent:'Cancel'});
  const snapshot=()=>JSON.stringify([job.payment,job.badgeNumber,job.fileNumber]);
  const initial=snapshot();
  const stage=job.status;
  cancel.onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  submit.onclick=()=>{
    if (getInvoiceJob()!==job || stage!==job.status || snapshot()!==initial) {
      dialog.close();
      return alert('Call changed. Review the current call before completing it.');
    }
    const payment=Object.fromEntries([...editor.elements].map(input=>[input.name,input.value.trim()]));
    if (Object.values(payment).some(value=>value.replace(/\D/g,'').length>=13))
      return alert('Use short receipt references only.');
    if (!payment.invoiceNumber && !confirm('Finish without an invoice number? You can add it later for the final invoice.')) return;
    saveCaseFields(job,references);
    job.payment=payment;
    dialog.close();
    progressAfterAction(job,target);
    if (completedCall(job)) location.hash=account.user?'#photos':'#billing';
  };
  dialog.append(title,editor);
  if (references) dialog.append(references);
  dialog.append(submit,cancel);
  document.body.append(dialog);
  dialog.showModal();
  editor.elements.invoiceNumber.focus();
}

function paymentEditor(job,finishing=false) {
  const box=createElement('fieldset',{className:'payment-fields'});
  box.dataset.call=job.id;
  box.append(createElement('legend',{textContent:'Tonks invoice & payment'}));
  const grid=createElement('div');
  const inputs={};
  for (const [name,title] of Object.entries({
    invoiceNumber:'Tonks invoice #', type:'Payment type',
    slip:'Pay slip # (optional)', authorization:'Authentication # (optional)'
  })) {
    const label=createElement('label',{textContent:title});
    const input=createElement(name==='type'?'select':'input',{name,autocomplete:'off'});
    if (name==='type') {
      for (const method of ['','Cash','Visa','Mastercard']) input.add(new Option(method || 'Select payment',method));
    } else input.maxLength=32;
    input.value=job.payment?.[name] || '';
    label.append(input);
    grid.append(label);
    inputs[name]=input;
  }
  box.append(grid,createElement('small',{textContent:(finishing ?
    'The invoice number goes in the completion email and final invoice. ' :
    'Changes save when you leave each field. The invoice number appears on the final invoice. ')+
    'Slip and authentication references stay internal. Never enter card numbers, PINs or security codes.'}));
  function showCardFields() {
    const card=inputs.type.value!=='Cash';
    for (const input of [inputs.slip,inputs.authorization]) {
      input.parentElement.hidden=!card;
      if (!card) input.value='';
    }
  }
  showCardFields();
  box.onchange=({target})=>{
    const current=state.jobs.find(j=>j.id===job.id);
    if (!current) return;
    const previous=current.payment || {};
    if (target.value.replace(/\D/g,'').length>=13) {
      target.value=previous[target.name] || '';
      alert('Reference not saved. Enter a short receipt reference only.');
      return;
    }
    if (target===inputs.type && (inputs.slip.value || inputs.authorization.value) &&
        target.value==='Cash' && !confirm('Clear the card slip and authentication numbers for this call?')) {
      target.value=previous.type;
      return;
    }
    showCardFields();
    if (finishing) return;
    current.payment=Object.fromEntries(Object.entries(inputs).map(([key,input])=>[key,input.value.trim()]));
    renderPaymentSummary();
    persistState();
    for (const other of document.querySelectorAll('.payment-fields')) {
      if (other!==box && other.dataset.call===job.id) other.replaceWith(paymentEditor(current));
    }
  };
  return box;
}
