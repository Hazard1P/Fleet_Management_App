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

  for (const [name, title] of Object.entries({...callFields,jobNumber:"Job number (accounting)",...caseFields(job)})) {
    const label = createElement('label', {textContent:title});
    const input = createElement(name === 'notes' ? 'textarea' : 'input', {
      name, value:job?.[name] || '', required:!job && ['customer','location'].includes(name),
    });
    if (name==='jobNumber' || Object.hasOwn(caseFields(job),name)) input.maxLength=64;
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
  if (typeof updateVinLookup==='function') updateVinLookup(job);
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

// A historical Gmail invoice link is evidence only, not a new invoice or proof of payment.
// Require the exact dispatch call, its original correspondent and original Gmail thread.
function existingInvoiceEvidence(job,messages) {
  const sourceId=job.originalMessageId || job.mailIds?.[0] || job.messageId;
  const number=job.dispatchNumber || job.id;
  const recipient=invoiceRecipient(job).toLowerCase();
  if (!sourceId || !recipient || String(number).startsWith('TEMP-')) return {problem:'Confirm the call number and original Gmail sender first.'};
  const original=messages.find(m=>m.id===sourceId && m.direction==='Received');
  const threadId=job.originalThreadId || original?.threadId;
  if (!original || !threadId || original.threadId!==threadId) return {problem:'The original dispatch thread could not be verified.'};
  const matches=[];
  let ambiguous=false;
  for (const m of messages) {
    if (m.direction!=='Sent' || m.party?.toLowerCase()!==recipient || !/^[a-zA-Z0-9_-]+$/.test(m.id || '') || !Number.isFinite(m.at) || m.at<(job.received || 0)) continue;
    const text=String(m.text || '').split(/^(?:>|On .+ wrote:|-----Original Message-----)/mi)[0].trim();
    const lines=text.split(/\r?\n/).map(line=>line.trim());
    if (lines[0]!=='Tonks Towing · Call '+number) continue;
    const totals=lines.filter(line=>/^Total CAD · /i.test(line));
    if (!totals.length) continue;
    const amount=totals[0].match(/^Total CAD · (?:CA|C)?\$\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})$/i);
    const refs=lines.filter(line=>/^Tonks invoice #/i.test(line));
    const ref=refs[0]?.match(/^Tonks invoice #([a-z0-9_-]{1,32})$/i)?.[1] || '';
    if (m.threadId!==threadId || totals.length!==1 || !amount || refs.length>1 || refs.length && (!ref || !/\d/.test(ref) || ref.replace(/\D/g,'').length>=13)) { ambiguous=true;continue; }
    const cents=Math.round(Number(amount[1].replace(/,/g,''))*100);
    if (!Number.isSafeInteger(cents) || cents<0) { ambiguous=true;continue; }
    matches.push({messageId:m.id,sourceId,threadId,callNumber:String(number),number:ref,total:cents/100,sentAt:m.at});
  }
  const unique=[...new Set(matches.map(m=>JSON.stringify([m.number.toUpperCase(),m.total])))];
  if (ambiguous || unique.length>1) return {problem:'Conflicting or unverified invoice emails found. Review the original conversation manually.'};
  if (!matches.length) return {problem:'No matching sent invoice found in the original dispatch thread.'};
  const evidence=matches.sort((a,b)=>a.sentAt-b.sentAt || a.messageId.localeCompare(b.messageId))[0];
  if (evidence.number && job.payment?.invoiceNumber && evidence.number.toUpperCase()!==job.payment.invoiceNumber.trim().toUpperCase())
    return {problem:'The Gmail invoice number differs from the saved reference. Review both before linking.'};
  return {evidence};
}

function invoiceEvidenceConflict(job,evidence,jobs) {
  if (!evidence || evidence.sourceId!==(job.originalMessageId || job.mailIds?.[0] || job.messageId) || evidence.callNumber!==String(job.dispatchNumber || job.id) ||
      job.originalThreadId && evidence.threadId!==job.originalThreadId) return true;
  const number=evidence.number?.toUpperCase();
  return jobs.some(other=>other.id!==job.id && (other.invoiceEvidence?.messageId===evidence.messageId || number &&
    [other.payment?.invoiceNumber,other.invoiceEvidence?.number].some(value=>value?.trim().toUpperCase()===number)));
}

function linkedInvoiceNumberUsed(job,jobs) {
  const number=job.payment?.invoiceNumber?.trim().toUpperCase();
  return !!number && jobs.some(other=>other.id!==job.id && other.invoiceEvidence?.number?.toUpperCase()===number);
}

function linkInvoiceEvidence(job,evidence,jobs,at=Date.now()) {
  if (job.invoiceEvidence || invoiceEvidenceConflict(job,evidence,jobs)) return false;
  job.invoiceEvidence={...evidence,linkedAt:at};
  return true;
}

// Confirm an already-sent invoice only from a fresh, call-bound Gmail check
// and an unchanged, exact saved reference/amount. This never sends an email
// or marks the invoice paid; mismatches remain in review.
function matchingPriorInvoice(job,evidence,jobs) {
  if (!job || !evidence || !jobs.includes(job) || !completedCall(job) || job.status==='Historical' ||
      job.dispatchChange?.decision==='released' || job.invoiceSent || job.shiftSending ||
      ['Paid','Invoiced'].includes(job.invoiceStatus) || job.previousInvoices?.length ||
      (job.events?.length && job.events.at(-1).phase!=='Stop') ||
      invoiceEvidenceConflict(job,evidence,jobs)) return false;
  if (!invoiceRecipient(job) || !evidence.threadId || !evidence.messageId ||
      !Number.isFinite(evidence.sentAt) || evidence.sentAt<(job.received || 0)) return false;
  const reference=job.payment?.invoiceNumber?.trim().toUpperCase();
  if (!reference || evidence.number?.trim().toUpperCase()!==reference) return false;
  const stored=job.invoiceEvidence;
  if (stored && ['messageId','sourceId','threadId','callNumber','number','total','sentAt'].some(k=>stored[k]!==evidence[k])) return false;
  const {lines,total}=calculateTotal(job.provider,job.draft || {});
  return !!job.revenue && lines.length>0 && !invoiceChanged(job,lines) &&
    Number.isFinite(total) && total>=0 && job.revenue.total===total && evidence.total===total;
}

function confirmPriorInvoice(job,evidence,jobs,at=Date.now()) {
  if (!matchingPriorInvoice(job,evidence,jobs)) return false;
  if (!job.invoiceEvidence && !linkInvoiceEvidence(job,evidence,jobs,at)) return false;
  job.invoiceStatus='Invoiced';
  job.priorInvoiceConfirmed={at,messageId:evidence.messageId};
  return true;
}

// Operator attestation for a saved invoice already submitted outside Fleet
// or where the Gmail match is unavailable. Never synthesize a send receipt.
function canMarkAlreadyBilled(job,jobs) {
  if (!job || !jobs.includes(job) || jobs.filter(j=>j.id===job.id).length!==1 ||
      !['Completed','Delivered'].includes(job.status) || job.dispatchChange?.decision==='released' ||
      job.invoiceSent || job.shiftSending || job.manualBilledReceipt || job.priorInvoiceConfirmed ||
      ['Paid','Invoiced'].includes(job.invoiceStatus) ||
      (job.events?.length && job.events.at(-1).phase!=='Stop')) return false;
  const reference=job.payment?.invoiceNumber?.trim();
  if (!reference || reference.length>32 || reference.replace(/\D/g,'').length>=13 ||
      jobs.some(other=>other!==job && [other.payment?.invoiceNumber,other.invoiceEvidence?.number,other.manualBilledReceipt?.invoiceNumber]
        .some(value=>typeof value==='string' && value.trim().toUpperCase()===reference.toUpperCase()))) return false;
  const {lines,total}=calculateTotal(job.provider,job.draft || {});
  if (!job.revenue || !lines.length || invoiceChanged(job,lines) || !Number.isFinite(total) ||
      total<0 || job.revenue.total!==total) return false;
  const evidence=job.invoiceEvidence;
  return !evidence || (evidence.number?.trim().toUpperCase()===reference.toUpperCase() &&
    evidence.total===total && !invoiceEvidenceConflict(job,evidence,jobs));
}

function markAlreadyBilled(job,jobs,at=Date.now()) {
  if (!canMarkAlreadyBilled(job,jobs)) return false;
  job.manualBilledReceipt={at,callId:job.id,invoiceNumber:job.payment.invoiceNumber.trim(),
    total:job.revenue.total,method:'operator-confirmed'};
  job.invoiceStatus='Invoiced';
  return true;
}

async function clearAlreadyBilled(job,output) {
  if (!account.user || account.blocked || invoiceSending || !canMarkAlreadyBilled(job,state.jobs)) return;
  const owner=account.user.owner, snapshot=JSON.stringify(job);
  const current=()=>account.user?.owner===owner && !account.blocked &&
    state.jobs.includes(job) && JSON.stringify(job)===snapshot && canMarkAlreadyBilled(job,state.jobs);
  if (!confirm('Clear already-billed invoice #'+job.payment.invoiceNumber.trim()+' for call #'+
    (job.dispatchNumber || job.id)+' · '+formatCurrency(job.revenue.total)+'?\n'+
    'Confirm only if it has already been billed. Fleet will remove it from pending sends, keep the original invoice and record your confirmation. Nothing will be emailed or marked paid.')) return;
  invoiceSending=true;
  let notice='';
  try {
    await syncCalls();
    if (!current() || account.syncFailed || pendingCalls().some(change=>change.call.id===job.id)) {
      notice='Call changed or is not synced. Review it before clearing.';return;
    }
    if (!markAlreadyBilled(job,state.jobs)) {notice='Call changed. Review it before clearing.';return;}
    persistState();
    await syncCalls();
    if (account.user?.owner===owner)
      notice=account.blocked || account.syncFailed || pendingCalls().some(change=>change.call.id===job.id)
        ? 'Already billed saved locally. Keep Fleet open until it syncs; do not send this invoice again.'
        : 'Already billed · removed from pending sends. Invoice remains in History.';
  } catch {
    notice=job.manualBilledReceipt ? 'Already billed saved locally. Keep Fleet open until it syncs; do not send it again.' :
      'Could not verify call sync. Nothing was changed. Retry when connected.';
  } finally {
    invoiceSending=false;
    if (account.user?.owner===owner) {
      renderInvoice();renderJobs();renderSnapshot();renderShift();
      if (notice && output) output.textContent=notice;
    }
  }
}

function evidenceSummary(evidence) {
  return [evidence.number ? 'Tonks invoice #'+evidence.number : 'Sent invoice · no number recorded',
    formatCurrency(evidence.total),formatTimestamp(evidence.sentAt)].join(' · ');
}

function invoiceAssociationKey(job) {
  return JSON.stringify([job.id,job.dispatchNumber || job.id,job.originalMessageId || job.mailIds?.[0] || job.messageId || '',job.originalThreadId || '',invoiceRecipient(job),job.payment?.invoiceNumber || '',job.invoiceEvidence?.messageId || '',job.priorInvoiceConfirmed?.at || 0,job.invoiceSent?.at || 0,job.invoiceSent?.threadId || '',job.shiftSending || null,job.revenue?.total ?? null,job.timeRevision || 0]);
}

function showInvoiceAssociation(job) {
  const panel=document.querySelector('#invoiceAssociation');
  if (!panel) return;
  const source=job.originalMessageId || job.mailIds?.[0] || job.messageId;
  panel.hidden=!source;
  const status=panel.querySelector('[role=status]'),scan=panel.querySelector('.find-prior'),unlink=panel.querySelector('.unlink-prior');
  const key=invoiceAssociationKey(job);
  if (panel.associationKey!==key) {
    panel.associationKey=key;panel.dataset.job=job.id;panel.scan=null;status.textContent='';
    panel.open=!!(job.invoiceEvidence || job.shiftSending);
  }
  panel.querySelector('summary').textContent=job.priorInvoiceConfirmed?'Previously invoiced · verified Gmail':job.invoiceEvidence?'Prior invoice linked · review evidence':job.shiftSending?'Invoice send unconfirmed · verify Gmail':'Check for a previously sent invoice';
  scan.disabled=!!panel.scan || !account.user || account.blocked || invoiceSending;
  unlink.hidden=!job.invoiceEvidence;
  unlink.disabled=account.blocked || invoiceSending || !!job.priorInvoiceConfirmed;
  if (!panel.scan && !status.textContent) status.textContent=job.invoiceEvidence ? evidenceSummary(job.invoiceEvidence)+(job.priorInvoiceConfirmed?' · Previously invoiced. No email sent again; payment not confirmed.':' · Linked evidence only. Not proof of payment; new billing is held.') :
    'Find a previously sent invoice for this call before creating a new one. Checking never sends an email.';
  scan.onclick=async()=>{
    if (!account.user || account.blocked || invoiceSending || panel.scan) return;
    const owner=account.user.owner,snapshot=JSON.stringify(job),run=Symbol();panel.scan=run;scan.disabled=true;
    const current=()=>panel.scan===run && getInvoiceJob()===job && account.user?.owner===owner && !account.blocked;
    status.textContent='Checking linked Gmail history…';
    try {
      const messages=[],seen=new Set();let cursor;
      do {
        const key=JSON.stringify(cursor);if (seen.has(key)) throw Error('Gmail pagination stalled');seen.add(key);
        const result=await account.callInbox.historyPage(job,cursor);
        if (!current()) return;
        messages.push(...result.messages);cursor=result.cursor;
      } while (cursor);
      if (JSON.stringify(job)!==snapshot) throw Error('Call changed. Check again.');
      const result=existingInvoiceEvidence(job,messages);
      if (!result.evidence) {status.textContent=result.problem;return;}
      const evidence=result.evidence;
      if (matchingPriorInvoice(job,evidence,state.jobs)) {
        if (!confirm('This Gmail invoice matches the saved invoice for call #'+(job.dispatchNumber || job.id)+
            '\n'+evidenceSummary(evidence)+'\nConfirm it was already invoiced? This removes it from pending billing, keeps the original record, does not resend, and does not mark it paid.')) {
          status.textContent='Not confirmed. No records changed.';return;
        }
        if (!current() || JSON.stringify(job)!==snapshot || !confirmPriorInvoice(job,evidence,state.jobs)) {
          status.textContent='Call changed. Check again.';return;
        }
        persistState();renderSnapshot();renderInvoice();renderJobs();
        status.textContent=evidenceSummary(evidence)+' · Previously invoiced. No email resent; payment not confirmed.';
        return;
      }
      if (job.invoiceEvidence) {status.textContent=evidenceSummary(evidence)+' · Compare with the existing link. No records changed.';return;}
      if (invoiceEvidenceConflict(job,evidence,state.jobs)) {status.textContent='This invoice reference is already associated with another call.';return;}
      const compare=job.revenue && Math.round(job.revenue.total*100)!==Math.round(evidence.total*100) ? '\nSaved total differs from Gmail. Keep both for manual comparison.' : '';
      if (!confirm('Associate this sent invoice with call #'+(job.dispatchNumber || job.id)+'?\n'+evidenceSummary(evidence)+compare+'\nThis stores evidence only and prevents duplicate billing. It does not mark the call paid or change charges.')) {status.textContent='Not linked. No records changed.';return;}
      if (!current() || JSON.stringify(job)!==snapshot || !linkInvoiceEvidence(job,evidence,state.jobs)) {status.textContent='Call changed. Check again.';return;}
      persistState();renderSnapshot();renderInvoice();renderJobs();
      status.textContent=evidenceSummary(evidence)+' · Linked evidence only. New billing is held.';
    } catch { if (current()) status.textContent='Could not complete the Gmail check. Connect Gmail or retry; no records changed.'; }
    finally { if (panel.scan===run) {panel.scan=null;scan.disabled=account.blocked || invoiceSending;} }
  };
  unlink.onclick=()=>{
    if (account.blocked || invoiceSending || !job.invoiceEvidence || job.priorInvoiceConfirmed || getInvoiceJob()!==job) return;
    if (!confirm('Remove this invoice-evidence link? Verify the original invoice and payment history before any new billing. Saved invoices are unchanged.')) return;
    delete job.invoiceEvidence;persistState();renderSnapshot();renderInvoice();renderJobs();
  };
}

function showBilling(job, lines) {
  const panel = document.querySelector('#invoice');
  if (!panel) return;
  panel.hidden = document.querySelector('#billing').hidden = !job;
  if (!job) {
    const association=document.querySelector('#invoiceAssociation');
    if (association) { association.hidden=true;association.open=false;association.associationKey=null;association.scan=null; }
    return;
  }
  showInvoiceAssociation(job);
  const saved = job.revenue;
  const progress = invoiceProgress(job, lines);
  const checkpoint = (id,done,text) => {
    const item = panel.querySelector(id);
    item.classList.toggle('done',done);
    item.textContent=text;
  };
  checkpoint('#finishCheck',progress.complete,job.status==='Historical' ? 'Imported' : progress.complete ? (job.status==='Completed' ? 'Serviced' : 'Delivered') : 'Finish call');
  checkpoint('#saveCheck',progress.saved,progress.saved ? 'Saved' : saved ? 'Update' : 'Save');
  checkpoint('#sendCheck',progress.sent || !!job.manualBilledReceipt,job.manualBilledReceipt ? 'Billed' : progress.sent ? 'Sent' : 'Email');
  const next = panel.querySelector('#invoiceNext');
  next.hidden = !['call','billing'].includes(progress.next);
  panel.querySelector('#editInvoiceCharges').hidden=progress.next==='billing';
  next.href = '#'+progress.next;
  next.textContent = progress.next==='call' ? 'Return to call →' : 'Choose charges →';
  document.querySelector('#rateTitle').textContent = job.provider + ' charges · ' + job.id;
  document.querySelector('#invoiceTitle').textContent = 'Invoice ' + (job.dispatchNumber || job.id) + ' · ' + (job.billTo || job.customer || job.provider);
  const save = panel.querySelector('.attach-to-job');
  save.textContent = saved ? 'Update invoice ' + job.id : 'Save invoice ' + job.id;
  save.disabled = save.hidden = Boolean(job.invoiceEvidence || job.manualBilledReceipt) || progress.next!=='save';
  const email = panel.querySelector('#emailInvoice');
  const to = invoiceRecipient(job);
  const linked = Boolean(job.originalMessageId || job.mailIds?.[0] || job.messageId);
  email.hidden = !progress.saved || !!job.manualBilledReceipt;
  panel.querySelector('#invoiceRecipient').hidden=!progress.saved && linked && Boolean(to);
  email.disabled = !!job.manualBilledReceipt || !!job.invoiceEvidence || !!job.shiftSending || !account.user || !linked || !to || !progress.saved || !progress.complete || !lines.length || invoiceSending;
  email.textContent = job.invoiceSent ? 'Review and resend invoice' : 'Review and email invoice';
  email.onclick = ()=>sendOperatorInvoice(job);
  const already=panel.querySelector('#alreadyBilled');
  if (already) {
    already.hidden=!canMarkAlreadyBilled(job,state.jobs);
    const hint=panel.querySelector('#clearCallHint');
    if (hint) hint.hidden=already.hidden;
    already.disabled=!account.user || account.blocked || invoiceSending;
    already.onclick=()=>clearAlreadyBilled(job,panel.querySelector('#invoiceResult'));
  }
  panel.querySelector('#invoiceRecipient').textContent = !linked ? 'No original Gmail message linked to this call.' :
    !to ? 'No single original sender found in call history.' : 'Original sender · ' + to;
  const result = panel.querySelector('#invoiceResult');
  const receiptKey = JSON.stringify([job.id,job.invoiceSent?.at,job.manualBilledReceipt?.at,progress.saved]);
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
  panel.querySelector('#billingState').textContent = job.manualBilledReceipt ? 'Already billed · Operator confirmed. Excluded from sends; not marked paid.' : job.priorInvoiceConfirmed ? 'Previously invoiced · Confirmed from Gmail. Not marked paid.' : job.invoiceEvidence ? 'Prior invoice linked · Review the evidence before any new billing.' : held ? pendingRateMessage(job) : guidance[progress.next];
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
    if (name==='invoiceNumber' && job.manualBilledReceipt) input.readOnly=true;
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
    if (current.manualBilledReceipt && target.name==='invoiceNumber') {target.value=previous.invoiceNumber || '';return;}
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
    // An intentionally cleared receipt field must stay empty on later imports.
    const cleared=new Set(current.clearedPaymentFields || []);
    for (const [key,input] of Object.entries(inputs)) {
      if (input.value.trim()) cleared.delete(key);
      else if (previous[key]) cleared.add(key);
    }
    current.clearedPaymentFields=[...cleared];
    current.payment=Object.fromEntries(Object.entries(inputs).map(([key,input])=>[key,input.value.trim()]));
    for (const reference of document.querySelectorAll('.shift-reference')) {
      if (reference.dataset.call===job.id) reference.textContent=tonksInvoice(current) || 'Add Tonks invoice number';
    }
    renderPaymentSummary();
    persistState();
    for (const other of document.querySelectorAll('.payment-fields')) {
      if (other!==box && other.dataset.call===job.id) other.replaceWith(paymentEditor(current));
    }
  };
  return box;
}

// Compare the saved invoice, never the editable draft, with the work record.
// Rate suggestions use today's configured sheet and require service-date review.
function auditInvoice(job) {
  const saved=job.revenue;
  const lines=saved?.lines || [];
  const issues=[], suggestions=[];
  const result={issues,suggestions};
  if (!lines.length) issues.push('No saved charges. Check whether this call was billable.');
  if (saved && Math.round(lines.reduce((sum,l)=>sum+l.subtotal,0)*100)!==Math.round(saved.total*100))
    issues.push('Saved total differs from the sum of the items.');
  const labels=new Set();
  for (const line of lines) {
    const name=String(line.label || '').trim().toLowerCase();
    if (!name) issues.push('An item has no description.');
    else if (labels.has(name)) issues.push('Repeated item · '+line.label);
    labels.add(name);
  }
  if (job.status==='Delivered' && !lines.some(l=>/\b(tow|towing|hook ?up|flatbed|flatdeck|tandem)\b/i.test(l.label)))
    issues.push('Delivery recorded. Verify the tow or hook up charge.');
  const notes=String(job.notes || '');
  if (saved?.details && notes!==(saved.details.notes || '')) issues.push('Work notes changed since billing. Compare the saved description.');
  if (saved && job.draft && JSON.stringify(lines)!==JSON.stringify(calculateTotal(job.provider,job.draft).lines))
    issues.push('Draft items differ from the saved invoice. Review before replacing it.');
  for (const [name,pattern] of [['Dollies',/\bdoll(?:y|ies)\b/i],['Clean up',/\bclean[ -]?up\b/i],
    ['Storage',/\bstorage\b/i],['Load and secure',/\bload (?:and|&|n) secure\b/i],
    ['Standby',/\bstand[ -]?by\b/i],['Recovery',/\b(recovery|winch(?:ing)?)\b/i]]) {
    const mention=notes.split(/[.!?;\n]/).find(s=>pattern.test(s) && !/\b(no|not|without|declined)\b/i.test(s));
    if (mention && !lines.some(l=>pattern.test(l.label))) issues.push(name+' mentioned in work notes. Verify coverage.');
  }
  const events=job.events || [];
  if (saved && ((saved.timeRevision || 0)!==(job.timeRevision || 0) ||
      (saved.events && JSON.stringify(saved.events)!==JSON.stringify(events))))
    issues.push('Timestamps changed since this invoice was saved.');
  if (events.length<2 || events.at(-1)?.phase!=='Stop' ||
      events.some((e,i)=>!Number.isFinite(e.at) || e.at<(i?events[i-1].at:job.received || 0))) {
    issues.push('Missing, open or out-of-order timestamps. Check the time log manually.');
    return result;
  }
  const t=measure(job);
  result.clock='Travel '+elapsed(t.travel)+' · Scene '+elapsed(t.scene)+' · Standby '+elapsed(t.standby)+' · Recovery '+elapsed(t.recovery)+(t.cleanup?' · Clean-up '+elapsed(t.cleanup):'');
  if (!saved?.events && saved?.times && job.status!=='Historical' &&
      JSON.stringify(saved.times.slice(1))!==JSON.stringify(callRows(job,events.at(-1).at,t).slice(1)))
    issues.push('Recorded durations differ from the saved invoice.');
  if (saved?.provider && saved.provider!==job.provider) {
    issues.push('Provider changed. Verify the original agreement.');
    return result;
  }
  const draft=job.draft?.[job.provider] || {};
  const schedule=billingProvider(job.provider,draft);
  const rates=invoiceRates(job.provider,draft);
  for (const kind of ['Standby','Recovery','Clean up']) {
    if (kind==='Clean up' && !events.some(e=>e.phase===kind)) continue;
    const duration=t[kind.toLowerCase().replace(' ','')];
    const match=kind==='Clean up'?/\bclean[ -]?up\b/i:kind==='Standby'?/\bstand[ -]?by\b/i:/\b(recovery|winch(?:ing)?)\b/i;
    const candidates=rates.filter(r=>r.service===kind || (r.timer && match.test(r.label)) ||
      (schedule==='ICBC' && r.type==='per_hour' && match.test(r.label)));
    const billed=candidates.filter(r=>lines.some(l=>l.label===r.label));
    if (schedule==='Sykes' && kind==='Recovery') continue;
    const recorded=schedule==='Sykes'?t.standby+t.recovery:duration;
    if (!recorded && !billed.length) continue;
    if (schedule==='Sykes' && !job.winchConfirmed) {
      issues.push('Verify winching approval and included recovery time.');
      continue;
    }
    const rate=billed.length===1?billed[0]:candidates.length===1?candidates[0]:null;
    if (!rate) {
      issues.push(kind+' · Verify coverage and vehicle class against the service-date sheet.');
      continue;
    }
    const raw=rate.timer?timedQuantity(rate.timer,t):duration/(60*minute);
    const qty=rate.type==='per_hour'?Math.floor(raw*2)/2:raw;
    const unit=rate.type==='per_hour'?'hr':rate.timer==='bcRecovery'?'15-min blocks':'min';
    const actual=lines.filter(l=>l.label===rate.label);
    const count=actual.reduce((sum,l)=>sum+l.qty,0);
    if (raw>qty || (rate.timer==='bcRecovery' && t.eligibleRE%(15*minute)))
      issues.push(rate.label+' · Partial interval excluded. Verify rounding.');
    if (Math.abs(count-qty)<0.00001 && actual.every(l=>l.type===rate.type)) continue;
    issues.push(rate.label+' · Clock allows '+Number(qty.toFixed(4))+' '+unit+' · '+
      (actual.length?'Saved '+count+' '+(actual[0].type===rate.type?unit:'in different units'):'No matching item'));
    if (qty>0 && !actual.length && !job.shiftSending && !job.invoiceSent &&
        !['Invoiced','Paid'].includes(job.invoiceStatus) && !draft[rate.key] &&
        !lines.some(l=>match.test(l.label)) &&
        job.status!=='Historical' && !ratesPending(job) && saved &&
        !invoiceChanged(job,calculateTotal(job.provider,job.draft || {}).lines)) {
      suggestions.push({rate,qty,amount:rateSubtotal(schedule,rate,qty,rate.amount)});
    }
  }
  return result;
}

function showInvoiceAudit(job) {
  const panel=document.querySelector('#savedAudit');
  if (!panel) return;
  panel.hidden=!job.revenue || callGroup(job)==='Released';
  if (panel.hidden) return;
  const {issues,suggestions,clock}=auditInvoice(job);
  panel.replaceChildren(createElement('summary',{textContent:'Saved invoice review · '+issues.length+' flagged'}));
  if (clock) panel.append(createElement('p',{textContent:clock}));
  for (const issue of issues) panel.append(createElement('p',{textContent:issue}));
  const evidence=createElement('details');
  evidence.append(createElement('summary',{textContent:'Time log, work notes and saved items'}));
  const stamp=at=>new Date(at).toLocaleString('en-CA',{timeZone:'America/Vancouver'});
  if (job.received) evidence.append(createElement('p',{textContent:'Received · '+stamp(job.received)+' Pacific'}));
  for (const event of job.events || [])
    evidence.append(createElement('p',{textContent:event.phase+' · '+stamp(event.at)}));
  const saved=job.revenue;
  if (saved.events && JSON.stringify(saved.events)!==JSON.stringify(job.events))
    for (const event of saved.events)
      evidence.append(createElement('p',{textContent:'At billing · '+event.phase+' · '+stamp(event.at)}));
  if (job.notes) evidence.append(createElement('p',{textContent:'Work notes · '+job.notes}));
  if (saved.details?.notes && saved.details.notes!==job.notes)
    evidence.append(createElement('p',{textContent:'At billing · '+saved.details.notes}));
  for (const line of saved.lines || [])
    evidence.append(createElement('p',{textContent:line.label+' × '+line.qty+' · '+formatCurrency(line.subtotal)}));
  panel.append(evidence);
  for (const {rate,qty,amount} of suggestions) {
    const button=createElement('button',{type:'button',className:'secondary',textContent:'Add to draft · '+rate.label+' · '+formatCurrency(amount)});
    button.onclick=()=>{
      if (job!==getInvoiceJob() || job.draft!==state.selection || job.shiftSending ||
          !auditInvoice(job).suggestions.some(s=>s.rate.key===rate.key && s.qty===qty && s.amount===amount)) return;
      if (!confirm('Verify the service-date rate and any prior payment. Add '+rate.label+' for '+formatCurrency(amount)+' to the draft? The saved invoice stays unchanged until you save.')) return;
      // Do not refresh unrelated automatic quantities on an old invoice.
      (job.draft[job.provider] ||= {})[rate.key]={include:true,qty,manual:true};
      persistState();
      renderRateTable();
      renderSummary();
    };
    panel.append(button);
  }
  panel.append(createElement('a',{className:'next-step',href:'#billing',textContent:'Review charges →'}));
}

const auditDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Vancouver'});
function pastCalls(jobs) {
  const rows=[];
  for (const job of jobs) {
    if (job.dispatchChange?.decision==='released') continue;
    const billed=job.invoiceSent || ['Invoiced','Paid'].includes(job.invoiceStatus);
    if (!completedCall(job) && !billed && !job.revenue) continue;
    const group=billed?'Invoiced':job.status==='Historical' && !job.revenue?'Imported':'Completed';
    const {issues,clock}=group==='Imported'?{issues:[]}:auditInvoice(job);
    const invoice=job.payment?.invoiceNumber || job.invoiceEvidence?.number || '';
    const date=Number.isFinite(job.received)?auditDate.format(job.received):'';
    const text=[job.id,job.dispatchNumber,job.jobNumber,invoice,job.invoiceEvidence?.number,job.customer,job.vehicle,job.vin,job.provider,
      job.location,job.destination,job.fileNumber,job.reference,job.notes,job.billTo,
      ...(job.revenue?.lines || []).map(line=>line.label)].join(' ').toLowerCase();
    rows.push({job,group,date,invoice,text,issues,clock});
  }
  return rows.sort((a,b)=>(b.job.received || 0)-(a.job.received || 0));
}

function historyPage(rows,{query='',group,provider,from,to,flagged},requested=1) {
  const terms=query.toLowerCase().trim().split(/\s+/).map(word=>word.replace(/^#/,''));
  const matches=rows.filter(row=>{
    if (provider && row.job.provider!==provider || flagged && !row.issues.length) return false;
    if (group==='Paid' ? row.job.invoiceStatus!=='Paid' :
        group==='Missing invoice' ? row.group==='Imported' || row.job.revenue :
        group && group!==row.group) return false;
    if ((from || to) && (!row.date || from && row.date<from || to && row.date>to)) return false;
    return terms.every(term=>row.text.includes(term));
  });
  const size=25;
  const pages=Math.max(1,Math.ceil(matches.length/size));
  const page=Math.max(1,Math.min(requested,pages));
  const cents=matches.reduce((sum,r)=>sum+Math.round((r.job.revenue?.total || 0)*100),0);
  return {matches,count:matches.length,total:cents/100,page,pages,items:matches.slice((page-1)*size,page*size)};
}

function showAuditHistory() {
  const panel=document.querySelector('#auditHistory');
  if (!panel) return;
  const rows=pastCalls(state.jobs);
  const form=panel.querySelector('form');
  const provider=form.elements.provider;
  const selected=provider.value;
  const providers=[...new Set(rows.map(r=>r.job.provider).filter(Boolean))].sort();
  provider.replaceChildren(new Option('All providers',''),...providers.map(name=>new Option(name,name)));
  if (providers.includes(selected)) provider.value=selected;
  const list=panel.querySelector('.audit-list');
  const pages=panel.querySelector('.audit-pages');
  const picker=pages.querySelector('select');
  const [prev,next]=pages.querySelectorAll('button');
  panel.querySelector('h3').textContent='Review past invoices · '+rows.filter(r=>r.issues.length).length+' flagged';
  function display(requested=1) {
    const filters=Object.fromEntries(new FormData(form));
    const result=historyPage(rows,filters,requested);
    panel.querySelector('.audit-count').textContent=filters.from && filters.to && filters.from>filters.to ?
      'Choose an end date on or after the start date.' :
      result.count+(result.count===1?' match · ':' matches · ')+formatCurrency(result.total)+' saved across all pages';
    const fill=panel.querySelector('#fillHistory');
    fill.hidden=!result.count;
    fill.disabled=invoiceSending || !result.count;
    fill.onclick=()=>reviewHistoryFill(result.matches.map(row=>row.job));
    const review=panel.querySelector('#bulkReview');
    review.hidden=!result.count;
    review.disabled=invoiceSending || !result.count;
    review.onclick=()=>reviewBulk(result.matches.map(row=>row.job.id));
    pages.hidden=result.pages===1;
    prev.disabled=result.page===1;
    next.disabled=result.page===result.pages;
    picker.replaceChildren(...Array.from({length:result.pages},(_,i)=>new Option((i+1)+' / '+result.pages,i+1)));
    picker.value=result.page;
    list.replaceChildren();
    for (const {job,invoice,group,date,issues,clock} of result.items) {
      const row=createElement('article');
      const status=job.invoiceStatus==='Paid'?'Paid':group;
      const amount=job.revenue?formatCurrency(job.revenue.total):'No saved invoice';
      const details=createElement('details');
      details.append(createElement('summary',{textContent:issues.length?issues.length+' flagged · Review':'View details'}));
      for (const text of [clock,job.location,job.notes,...issues].filter(Boolean))
        details.append(createElement('small',{textContent:text}));
      for (const line of job.revenue?.lines || [])
        details.append(createElement('small',{textContent:line.label+' × '+line.qty+' · '+formatCurrency(line.subtotal)}));
      row.append(createElement('a',{href:'operations.html?call='+encodeURIComponent(job.id)+(job.revenue?'#invoice':group==='Imported'?'#call':'#billing'),
        textContent:'#'+(job.dispatchNumber || job.id)+' · '+job.provider+' →'}),
        createElement('small',{textContent:[date,status,job.jobNumber && 'Job #'+job.jobNumber,invoice && 'Invoice #'+invoice,amount,job.vehicle].filter(Boolean).join(' · ')}),details);
      list.append(row);
    }
  }
  form.onsubmit=e=>e.preventDefault();
  form.oninput=()=>display();
  form.onreset=()=>setTimeout(()=>display(),0);
  picker.onchange=()=>display(Number(picker.value));
  prev.onclick=()=>display(Number(picker.value)-1);
  next.onclick=()=>display(Number(picker.value)+1);
  display(Number(picker.value) || 1);
}

// Bulk review never promotes a Gmail import or replaces an existing invoice.
function bulkInvoices(jobs,ids) {
  const selected=new Set(ids);
  const {duplicates}=paymentSummary(jobs.map(job=>({job,problem:true})));
  return jobs.filter(job=>selected.has(job.id)).map(job=>{
    const skip=problem=>({job,problem});
    if (job.manualBilledReceipt) return skip('Already billed · excluded from sending');
    if (job.invoiceEvidence) return skip('Prior invoice linked · review evidence');
    if (linkedInvoiceNumberUsed(job,jobs)) return skip('Invoice number linked to another call');
    if (job.invoiceSent || ['Invoiced','Paid'].includes(job.invoiceStatus) ||
        job.previousInvoices?.some(old=>old.sent || ['Paid','Invoiced'].includes(old.status)))
      return skip('Previously billed');
    if (job.shiftSending) return skip('Check Gmail Sent');
    if (job.dispatchChange && job.dispatchChange.decision!=='kept') return skip('Check assignment');
    if (!completedCall(job) || job.status==='Historical' && !job.revenue) return skip('Confirm completion individually');
    if (ratesPending(job) || duplicates.has(job.id)) return skip('Verify call or duplicate invoice number');
    const candidate=job.revenue?job:{...job,draft:JSON.parse(JSON.stringify(job.draft || {}))};
    if (!job.revenue) refreshAutoCharges(candidate);
    const {lines,total}=calculateTotal(job.provider,candidate.draft || {});
    if (!lines.length) return skip('Add approved charges');
    if (!job.revenue && candidate.billingMode==='time' &&
        Object.values(candidate.draft[job.provider] || {}).filter(item=>item.include).every(item=>item.automatic))
      return skip('Confirm base service before billing time alone');
    if (!Number.isFinite(total) || lines.some(l=>!Number.isFinite(l.subtotal) || l.subtotal<0 ||
        !(l.qty>0) || l.type==='per_hour' && !Number.isInteger(l.qty*2) ||
        job.provider==='BCAA' && l.type==='per_unit' && !Number.isInteger(l.qty)))
      return skip('Check quantities and prices');
    if (job.revenue && (invoiceChanged(job,lines) || total!==job.revenue.total)) return skip('Review changed draft');
    const issues=auditInvoice({...candidate,revenue:job.revenue || {lines,total,timeRevision:job.timeRevision}}).issues;
    issues.push(...billingConflicts(candidate,lines));
    if (issues.length) return skip(issues.join(' • '));
    const to=invoiceRecipient(job);
    if (job.revenue && (!to || !(job.originalMessageId || job.mailIds?.[0] || job.messageId)))
      return skip('Original sender missing');
    return {job,lines,total,to,draft:candidate.draft,mode:candidate.billingMode};
  });
}

function reviewBulk(ids,shiftLabel) {
  if (!account.user || account.blocked || invoiceSending) return;
  let dialog=document.querySelector('#bulkInvoices');
  if (!dialog) {
    dialog=createElement('dialog',{id:'bulkInvoices'});
    dialog.setAttribute('aria-labelledby','bulkTitle');
    dialog.innerHTML=`
          <h3 id="bulkTitle">Invoice matching calls</h3>
          <p id="bulkScope"></p>
          <label><input type="checkbox" checked> Select all eligible</label>
          <div class="bulk-list"></div>
          <p role="status"></p>
          <button type="button" id="bulkSave">Save selected drafts</button>
          <button type="button" id="bulkSend">Review and email saved invoices</button>
          <button type="button" class="secondary">Close</button>
    `;
    document.body.append(dialog);
  }
  if (dialog.open) return;
  const list=dialog.querySelector('.bulk-list');
  const all=dialog.querySelector('input');
  const save=dialog.querySelector('#bulkSave');
  const send=dialog.querySelector('#bulkSend');
  const output=document.querySelector(shiftLabel?'#closeoutStatus':'#bulkStatus');
  dialog.querySelector('#bulkTitle').textContent=shiftLabel?'Shift invoice review':'Invoice matching calls';
  dialog.querySelector('#bulkScope').textContent=(shiftLabel || 'All matching pages')+
    ' · Verify service-date rates and prior payments. Saving drafts sends no email.';
  const owner=account.user.owner;
  const rows=bulkInvoices(state.jobs,ids);
  const snapshot=JSON.stringify(rows);
  const choices=[];
  list.replaceChildren();
  const picked=()=>choices.filter(c=>c.input.checked).map(c=>c.row);
  function update() {
    const selected=picked();
    const drafts=selected.filter(r=>!r.job.revenue).length;
    const total=selected.reduce((sum,r)=>sum+r.total,0);
    all.checked=choices.length>0 && selected.length===choices.length;
    all.indeterminate=selected.length>0 && !all.checked;
    dialog.querySelector('[role=status]').textContent=selected.length+' selected · '+formatCurrency(roundCurrency(total))+
      ' · '+(rows.length-choices.length)+' skipped';
    save.hidden=!drafts;
    save.textContent='Save '+drafts+' new drafts';
    send.disabled=!selected.length || !!drafts;
  }
  for (const row of [...rows].sort((a,b)=>Boolean(a.problem)-Boolean(b.problem))) {
    const {job,problem,to,lines,total}=row;
    const label=createElement('label');
    const title='#'+(job.dispatchNumber || job.id)+' · '+job.provider;
    if (problem) label.textContent=title+' · Skipped · '+problem;
    else {
      const input=createElement('input',{type:'checkbox',checked:true});
      choices.push({row,input});
      input.onchange=update;
      label.append(input,document.createTextNode(title+' · '+formatCurrency(total)+(job.revenue?' · Saved':' · New')),
        createElement('small',{textContent:(to || 'No original sender')+' · '+(tonksInvoice(job) || 'No invoice number')}),
        createElement('small',{textContent:lines.map(l=>l.label+' × '+l.qty+' '+formatCurrency(l.subtotal)).join(' • ')}));
    }
    list.append(label);
  }
  all.onchange=()=>{ for (const c of choices) c.input.checked=all.checked; update(); };
  function valid() {
    if (owner===account.user?.owner && !account.blocked && !invoiceSending &&
        snapshot===JSON.stringify(bulkInvoices(state.jobs,ids)) && rows.every(r=>state.jobs.includes(r.job))) return true;
    dialog.close();
    output.textContent='Calls changed. Review the selection again.';
    return false;
  }
  save.onclick=()=>{
    if (!valid()) return;
    const selected=picked();
    const drafts=selected.filter(r=>!r.job.revenue);
    for (const row of drafts) {
      Object.assign(row.job,{draft:row.draft,billingMode:row.mode});
      saveCallInvoice(row.job,row);
    }
    addActivity('Saved '+drafts.length+' invoice drafts from history');
    dialog.close();
    selectCall(state.invoiceJobId);
    renderJobs();
    renderInvoice();
    renderSnapshot();
    output.textContent=drafts.length+' drafts saved. Review recipients before emailing.';
    reviewBulk(selected.map(r=>r.job.id),shiftLabel);
  };
  send.onclick=()=>{
    if (!valid()) return;
    const selection=picked().map(r=>r.job.id);
    dialog.close();
    finishShift(output,selection);
  };
  dialog.querySelector('.secondary').onclick=()=>dialog.close();
  update();
  dialog.showModal();
  list.scrollTop=0;
}

// Only collect structured fields. Never save the Gmail conversation or infer
// work durations from when the operator happened to send an email.
function historyFill(job,messages) {
  const number=job.dispatchNumber || job.id;
  const anchors=new Set([job.originalMessageId,job.messageId,...(job.mailIds || [])].filter(Boolean));
  const titles={...callFields,...caseFields(job),invoiceNumber:'Tonks invoice #',type:'Payment type',
    authorization:'Authentication #',slip:'Pay slip #'};
  const candidates=new Map(), issues=new Set(), changes={}, payment={}, preview=[];
  const add=(key,value)=>{
    if (!value || !titles[key] || /^(?:unknown|n\/?a|pending|[-/ ]+)$/i.test(value)) return;
    if (!candidates.has(key)) candidates.set(key,new Set());
    candidates.get(key).add(value.trim());
  };
  let prior=false;
  for (const mail of messages) {
    const text=mail.text.split(/^(?:>|On .+ wrote:|-----Original Message-----)/mi)[0].trim();
    if (mail.direction==='Received' && anchors.has(mail.id)) {
      let parsed;
      try { parsed=parseDispatch(text,mail.subject); } catch { continue; }
      if (![job.id,number].includes(parsed.id) || (parsed.provider!=='Unassigned' && parsed.provider!==job.provider)) continue;
      for (const key of ['vehicle','vin','customer','phone','location','destination','billTo','access','badgeNumber','fileNumber'])
        add(key,parsed[key]);
    }
    if (mail.direction!=='Sent' || mail.party?.toLowerCase()!==invoiceRecipient(job).toLowerCase()) continue;
    const lines=text.split(/\r?\n/).map(line=>line.trim());
    if (lines[0]!=='Tonks Towing · Call '+number) continue;
    if (isInvoiceBody(job,text)) prior=true;
    for (const line of lines) {
      const ref=line.match(/^(Tonks invoice|Pay slip|Credit card slip|Authentication|Authorization)\s*[#:]\s*([a-z0-9_-]{1,32})$/i);
      if (ref && /\d/.test(ref[2]) && ref[2].replace(/\D/g,'').length<13)
        add(/^Tonks/i.test(ref[1])?'invoiceNumber':/slip/i.test(ref[1])?'slip':'authorization',ref[2]);
      const method=line.match(/^Payment type:\s*(Cash|Visa|Mastercard)$/i);
      if (method) add('type',method[1][0].toUpperCase()+method[1].slice(1).toLowerCase());
    }
  }
  const locked=prior || job.invoiceEvidence || job.revenue || job.invoiceSent || job.shiftSending || ratesPending(job) ||
    ['Invoiced','Paid'].includes(job.invoiceStatus) || job.previousInvoices?.length ||
    (job.dispatchChange && job.dispatchChange.decision!=='kept');
  if (prior && !job.invoiceSent) issues.add('Prior invoice email found. Check Gmail Sent before billing.');
  if (job.invoiceEvidence) issues.add('Prior invoice evidence linked. New billing held.');
  for (const [key,values] of candidates) {
    const financial=['invoiceNumber','type','slip','authorization'].includes(key);
    const existing=financial?job.payment?.[key]:job[key];
    const [value]=values;
    const saved=job.revenue?.details?.[key];
    if (values.size!==1 || existing && existing!==value || saved && saved!==value) {
      issues.add('Check '+titles[key]+' · conflicting records');
      continue;
    }
    if (existing || job.clearedPaymentFields?.includes(key) || job.corrections?.some(c=>c.label===titles[key])) continue;
    preview.push(titles[key]+' · '+value);
    if (!locked) (financial?payment:changes)[key]=value;
  }
  if ((payment.type || job.payment?.type)==='Cash' &&
      (payment.slip || payment.authorization || job.payment?.slip || job.payment?.authorization))
    issues.add('Cash and card references conflict');
  if (!job.payment?.invoiceNumber && !candidates.has('invoiceNumber')) issues.add('Missing Tonks invoice #');
  const events=job.events || [];
  const timed=events.length>1 && events.at(-1).phase==='Stop' &&
    events.every((e,i)=>Number.isFinite(e.at) && e.at>=(i?events[i-1].at:job.received || 0));
  if (!timed) issues.add('Verify service times manually');
  // The milestone key contains the recorded event time. Its receipt's at
  // field is the email transmission time and must never drive billing.
  for (const key of Object.keys(job.statusEmails || {})) {
    const marker=key.match(/^(En route|On scene|Vehicle picked up|Delivered|Completed)-(\d+)$/);
    if (!marker) continue;
    const phase=['Delivered','Completed'].includes(marker[1])?'Stop':marker[1];
    if (!events.some(e=>e.phase===phase && e.at===Number(marker[2])))
      issues.add(marker[1]+' milestone conflicts with the time log');
  }
  const additions={};
  if (!locked && timed && ['Completed','Delivered'].includes(job.status)) {
    const draft=job.draft?.[job.provider] || {};
    const {plan}=billingPlan(job);
    for (const rate of invoiceRates(job.provider,draft)) {
      if (!plan[rate.key] || draft[rate.key] || draft.manualCharges?.items?.length) continue;
      const item=plan[rate.key];
      additions[rate.key]=item;
      preview.push(rate.label+' × '+item.qty+' · '+formatCurrency(rateSubtotal(billingProvider(job.provider,draft),rate,item.qty,unitPrice(rate,item))));
    }
  }
  if (locked && job.revenue) for (const issue of auditInvoice(job).issues) issues.add(issue);
  const blocked=!!locked || [...issues].some(s=>s.includes('conflict'));
  let evidence;
  if (prior && !job.invoiceEvidence && !job.revenue && !job.invoiceSent && !['Invoiced','Paid'].includes(job.invoiceStatus) && !job.previousInvoices?.length && !job.shiftSending && ![...issues].some(issue=>issue.includes('conflict'))) {
    evidence=existingInvoiceEvidence(job,messages).evidence;
    if (evidence) preview.push('Link prior invoice evidence · '+evidenceSummary(evidence)+' · No new billing');
  }
  return {changes,payment,additions,preview,issues:[...issues],blocked,evidence};
}

async function reviewHistoryFill(jobs) {
  const dialog=document.querySelector('#fillReview');
  const list=dialog.querySelector('.bulk-list');
  const status=dialog.querySelector('[role=status]');
  const apply=dialog.querySelector('#applyFill');
  const owner=account.user?.owner;
  if (!owner || invoiceSending || account.blocked || dialog.open) return;
  const choices=[];
  const run=Symbol();
  dialog.onclose=()=>{
    if (dialog.scan!==run) return;
    list.replaceChildren();
    apply.onclick=null;
    dialog.onclose=null;
  };
  dialog.scan=run;
  const current=()=>dialog.open && dialog.scan===run && account.user?.owner===owner && !account.blocked;
  list.replaceChildren();
  apply.disabled=true;
  dialog.querySelector('.secondary').onclick=()=>dialog.close();
  dialog.showModal();
  const numbers=new Map();
  for (const job of state.jobs) for (const value of [job.payment?.invoiceNumber,job.invoiceEvidence?.number]) if (value) numbers.set(value.trim().toUpperCase(),job.id);
  const recovery=dialog.querySelector('#scanRecovery');
  recovery.hidden=true;
  let checked=0,skipped=0;
  scan: for (const job of jobs) {
    if (!current()) return;
    status.textContent='Checking Gmail · '+(checked+skipped+1)+' of '+jobs.length;
    const snapshot=JSON.stringify(job);
    const messages=[];
    let cursor;
    const seen=new Set();
    do {
      const key=JSON.stringify(cursor);
      try {
        if (seen.has(key)) throw Error('Gmail pagination stalled.');
        const page=await account.callInbox.historyPage(job,cursor);
        if (!current()) return;
        messages.push(...page.messages);
        seen.add(key);
        cursor=page.cursor;
      } catch (error) {
        if (!current()) return;
        status.textContent='#'+(job.dispatchNumber || job.id)+' · '+
          (error.reason==='RECONNECT'?'Reconnect Gmail.':'Could not read this call.')+' '+checked+' checked.';
        recovery.hidden=false;
        const action=await new Promise(resolve=>{
          const close=()=>resolve('close');
          dialog.addEventListener('close',close,{once:true});
          recovery.onclick=e=>{
            if (e.target.tagName!=='BUTTON') return;
            dialog.removeEventListener('close',close);
            resolve(e.target.id);
          };
        });
        if (!current() || action==='close') return;
        recovery.hidden=true;
        recovery.onclick=null;
        if (action==='finishScan') break scan;
        if (action==='skipScan') {
          list.append(createElement('small',{textContent:'#'+(job.dispatchNumber || job.id)+' · Skipped'}));
          skipped++;
          continue scan;
        }
        status.textContent='Retrying #'+(job.dispatchNumber || job.id)+'…';
        continue;
      }
      if (!cursor) break;
    } while (current());
    if (!current()) return;
    const result=historyFill(job,messages);
    if (!messages.length) result.issues.push('No matching Gmail messages');
    const {preview,issues,payment}=result;
    const invoiceNumber=payment.invoiceNumber || result.evidence?.number;
    if (result.evidence && invoiceEvidenceConflict(job,result.evidence,state.jobs)) {result.evidence=undefined;issues.push('Prior invoice already linked elsewhere');}
    if (invoiceNumber) {
      const key=invoiceNumber.toUpperCase();
      if (numbers.has(key) && numbers.get(key)!==job.id) {
        issues.push('Duplicate invoice number');
        result.blocked=true;result.evidence=undefined;
        const other=choices.find(c=>(c.result.payment.invoiceNumber || c.result.evidence?.number)?.toUpperCase()===key);
        if (other) {
          other.input.checked=false;
          other.input.disabled=true;
          other.input.parentElement.append(' · Duplicate invoice number');
        }
      }
      numbers.set(key,job.id);
    }
    const label=createElement('label');
    if ((!result.blocked && preview.length) || result.evidence) {
      const input=createElement('input',{type:'checkbox',checked:true});
      choices.push({input,job,snapshot,result});
      label.append(input);
    }
    label.append(document.createTextNode('#'+(job.dispatchNumber || job.id)+(result.evidence?' · Link evidence':result.blocked?' · Compare only':'')),
      createElement('small',{textContent:[...preview,...issues].join(' • ') || 'No missing fields found'}));
    list.append(label);
    checked++;
  }
  apply.disabled=!choices.some(c=>!c.input.disabled);
  status.textContent=checked+' checked · '+(jobs.length>checked?(jobs.length-checked)+' unchecked · ':'')+choices.filter(c=>!c.input.disabled).length+' available to fill';
  apply.onclick=()=>{
    if (!current() || invoiceSending) return;
    const chosen=choices.filter(c=>c.input.checked && !c.input.disabled);
    if (!chosen.length) { status.textContent='Select at least one call.'; return; }
    if (chosen.some(({job,snapshot,result})=>!state.jobs.includes(job) || JSON.stringify(job)!==snapshot ||
        (result.payment.invoiceNumber && state.jobs.some(j=>j.id!==job.id && [j.payment?.invoiceNumber,j.invoiceEvidence?.number].some(value=>value?.trim().toUpperCase()===result.payment.invoiceNumber.toUpperCase()))) ||
        (result.evidence && (job.invoiceEvidence || invoiceEvidenceConflict(job,result.evidence,state.jobs))))) {
      status.textContent='Records changed. Close and scan again.';
      return;
    }
    for (const {job,result} of chosen) {
      if (result.evidence) {linkInvoiceEvidence(job,result.evidence,state.jobs);continue;}
      Object.assign(job,result.changes);
      if (Object.keys(result.payment).length) Object.assign(job.payment ||= {},result.payment);
      if (Object.keys(result.additions).length) Object.assign((job.draft ||= {})[job.provider] ||= {},result.additions);
    }
    dialog.close();
    const linked=chosen.filter(c=>c.result.evidence).length;
    addActivity('Reviewed '+chosen.length+' calls · '+linked+' prior invoices linked');
    selectCall(state.invoiceJobId);
    renderInvoice();
    renderJobs();
    renderSnapshot();
    document.querySelector('#bulkStatus').textContent=chosen.length+' calls updated · '+linked+' prior invoices linked. Review draft charges before billing.';
  };
}
