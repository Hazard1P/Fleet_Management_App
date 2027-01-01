// Match actual work to the planned Vancouver interval when the driver clocks in.
function scheduledWork(shifts,now) {
  const calendar=typeof module==='undefined'?{fleetNow,shiftEnd}:require('./schedule');
  const local=calendar.fleetNow(new Date(now));
  return shifts.find(s=>!s.off && s.date+'T'+s.start<=local &&
    (s.end?calendar.shiftEnd(s)>local:s.date===local.slice(0,10))) || null;
}

function plannedEndReached(work,now=Date.now()) {
  if (!work?.plan?.end || work.end!=null) return false;
  const calendar=typeof module==='undefined'?{fleetNow,shiftEnd}:require('./schedule');
  return calendar.fleetNow(new Date(now))>=calendar.shiftEnd(work.plan);
}

function clockChange(active,body,plan,now) {
  const reading=body.reading ?? null;
  if (reading!==null && (!Number.isFinite(reading) || reading<0 || reading>99999999)) throw Error('READING');
  const checks=body.checks || [];
  if (!Array.isArray(checks) || checks.length>4 || checks.some(item=>!['lights','tires','equipment','damage'].includes(item))) throw Error('CHECKS');
  const note=body.note ?? '';
  if (typeof note!=='string' || note.length>240) throw Error('NOTE');
  if (body.action==='start' && !active) {
    if (typeof body.truck!=='string' || !body.truck.trim() || body.truck.length>40) throw Error('TRUCK');
    return {truck:body.truck.trim(),start:now,opening:reading,plan,startNote:note.trim(),preTrip:checks};
  }
  if (body.action!=='end' || !active || now<active.start) throw Error('CLOCK');
  if (active.opening!==null && (reading===null || reading<active.opening)) throw Error('READING');
  return {...active,end:now,closing:reading,endNote:note.trim(),postTrip:checks};
}

async function clockRequest(store,owner,edit,json) {
  const namespace='timeclock:'+owner;
  const {changes,revision}=await store.sync(namespace,0,[]);
  const record=changes.find(row=>row.call.id==='clock');
  const active=record?.call.active || null;
  const history=changes.filter(row=>row.call.id!=='clock').map(row=>row.call.work).reverse();
  if (!edit) return json(200,{active,history,version:revision});
  if (edit.version!==revision) return json(409);
  const now=Date.now();
  let plan=null;
  const correcting=edit.action==='correctStart';
  if (!active && !correcting) {
    const schedule=await store.sync('schedule:'+owner,0,[]);
    plan=scheduledWork(schedule.changes[0]?.call.shifts || [],now);
  }
  let work;
  if (correcting) {
    const start=typeof edit.localStart==='string'?accountingLocalTime(edit.localStart):null;
    if (!active || start===null || start>now || start>(active.clockedInAt ?? active.start) || start===active.start)
      return json(400,{error:'START'});
    if (history.some(item=>!Number.isFinite(item.end) || item.end>start))
      return json(400,{error:'OVERLAP'});
    work={...active,start,clockedInAt:active.clockedInAt ?? active.start,
      corrections:[...(active.corrections || []),{from:active.start,to:start,at:now,by:owner}]};
  } else try { work=clockChange(active,edit,plan,now); }
  catch(error) { return json(400,{error:error.message}); }
  const closing=active && !correcting;
  const next=closing?null:work;
  // Closing writes the history row and clears the active clock in one transaction.
  const writes=[{version:record?.version || 0,call:{id:'clock',active:next}}];
  if (closing) writes.push({version:0,call:{id:'shift-'+revision,work}});
  const result=await store.sync(namespace,revision,writes);
  if (result.conflict) return json(409);
  if (closing) history.unshift(work);
  return json(200,{version:result.revision,active:next,history});
}

// Match the accounting report's half-open window, including overnight shifts.
function shiftCloseout(work,jobs,now=Date.now()) {
  const pending=[],active=[],uncertain=[];
  const end=work.end ?? now;
  for (const job of jobs) {
    if (job.status==='Historical' || job.dispatchChange?.decision==='released') continue;
    const at=job.workStartedAt ?? job.events?.[0]?.at ?? job.received;
    if (!Number.isFinite(at) || at<work.start || at>=end) continue;
    if (job.shiftSending) {uncertain.push(job.id);continue;}
    if (job.invoiceSent || job.invoiceEvidence || ['Paid','Invoiced'].includes(job.invoiceStatus) ||
        job.previousInvoices?.some(old=>old.sent || ['Paid','Invoiced'].includes(old.status))) continue;
    if (['Delivered','Completed'].includes(job.status)) pending.push(job.id);
    else active.push(job.id);
  }
  return {pending,active,uncertain};
}

function workTotals(work,jobs) {
  const totals={calls:0,completed:0,billed:0,drafts:0,due:0};
  for (const job of jobs) {
    if (job.status==='Historical' || job.dispatchChange?.decision==='released') continue;
    const at=job.workStartedAt ?? job.events?.[0]?.at ?? job.received;
    if (!Number.isFinite(at) || at<work.start ||
        (work.end!=null && at>=work.end)) continue;
    totals.calls++;
    if (!['Delivered','Completed'].includes(job.status)) continue;
    totals.completed++;
    const cents=Number.isFinite(job.revenue?.total)?Math.round(job.revenue.total*100):0;
    if (job.invoiceSent || ['Paid','Invoiced'].includes(job.invoiceStatus)) totals.billed+=cents;
    else if (!job.invoiceEvidence) totals.drafts+=cents;
  }
  totals.due=shiftCloseout(work,jobs).pending.length;
  return totals;
}

// Use the invoice snapshot only. Scene includes other timers and must not
// be added to them. Never infer charges from elapsed time.
function savedTaskDetail(invoice) {
  if (!Array.isArray(invoice?.times)) return '';
  const times=invoice.times.filter(pair=>Array.isArray(pair) &&
    ['Standby','Recovery','Clean-up'].includes(pair[0]) &&
    typeof pair[1]==='string' && /^\d{2,}:[0-5]\d:[0-5]\d$/.test(pair[1]) && pair[1]!=='00:00:00');
  if (!times.length) return '';
  const lines=Array.isArray(invoice.lines)?invoice.lines.filter(line=>typeof line?.label==='string' &&
    Number.isFinite(line.qty) && Number.isFinite(line.subtotal)):[];
  // Browser pages include the same renderer used for the saved invoice.
  const rows=typeof statementRows==='function'?statementRows(times,lines):times;
  return rows.map(([task,time,qty,amount])=>task+' actual '+time+
    (amount?' / billed '+qty+' '+amount:qty?' / '+qty:'')).join(' | ');
}

// Keep the accounting report read-only. Assign each job to its first work
// timestamp (receipt is a fallback), never to the date an invoice was sent.
function shiftAccounting(work,jobs,now=Date.now()) {
  const end=work.end ?? now;
  const valid=Number.isFinite(work.start) && Number.isFinite(end) && end>=work.start;
  const clean=value=>typeof value==='string'?value.trim():'';
  const callOf=job=>clean(job.dispatchNumber) || (/^\d{1,24}$/.test(job.id)?String(job.id):'');
  const counts=new Map(), local=new Map();
  const workAt=job=>job.workStartedAt ?? job.events?.[0]?.at ?? job.received;
  const keys=job=>[callOf(job) && JSON.stringify([clean(job.provider),callOf(job)]),clean(job.jobNumber),String(job.id ?? '')].map((v,i)=>v && i+':'+v.toUpperCase());
  for (const job of jobs) for (const key of keys(job)) if (key) {
    counts.set(key,(counts.get(key)||0)+1);
    const at=workAt(job);
    if (Number.isFinite(at) && at>=work.start && at<end) local.set(key,(local.get(key)||0)+1);
  }
  const references=new Map();
  for (const job of jobs) for (const number of new Set([clean(job.payment?.invoiceNumber),clean(job.invoiceEvidence?.number)].filter(Boolean).map(n=>n.toUpperCase()))) {
    if (!references.has(number)) references.set(number,new Set());
    references.get(number).add(job.id);
  }
  const totals={invoiced:0,paid:0,draft:0,evidence:0,review:0};
  const rows=[];
  if (!valid) return {rows,totals};
  for (const job of jobs) {
    const first=job.workStartedAt ?? job.events?.[0]?.at;
    const at=first ?? job.received;
    if (!Number.isFinite(at) || at<work.start || at>=end) continue;
    const call=callOf(job);
    const jobNumber=clean(job.jobNumber);
    const savedNumber=clean(job.payment?.invoiceNumber), priorNumber=clean(job.invoiceEvidence?.number);
    const invoice=savedNumber || priorNumber;
    const flags=[];
    const [callKey,jobKey,recordKey]=keys(job);
    const duplicate=[callKey,jobKey,recordKey].some(key=>local.get(key)>1);
    if (local.get(recordKey)>1) flags.push('Duplicate Fleet record');
    if (duplicate) flags.push('Duplicate within shift');
    if (counts.get(callKey)>1) flags.push('Duplicate call number');
    if (counts.get(jobKey)>1) flags.push('Duplicate job number');
    if (!call) flags.push('Missing confirmed call number');
    if (!jobNumber) flags.push('Missing job number');
    if (!invoice) flags.push('Missing invoice number');
    const historical=job.status==='Historical' && !Number.isFinite(first);
    if (historical) flags.push('Imported only · verify worked');
    const conflict=!!(savedNumber && priorNumber && savedNumber.toUpperCase()!==priorNumber.toUpperCase()) ||
      [savedNumber,priorNumber].some(n=>n && references.get(n.toUpperCase())?.size>1);
    if (conflict) flags.push('Conflicting or duplicated invoice number');
    const cents=value=>Number.isFinite(value) && value>=0 && Number.isSafeInteger(Math.round(value*100)) ? Math.round(value*100) : null;
    const saved=cents(job.revenue?.total), prior=cents(job.invoiceEvidence?.total);
    const amountConflict=saved!==null && prior!==null && saved!==prior;
    if (amountConflict) flags.push('Saved and prior invoice totals differ');
    const billed=['Paid','Invoiced'].includes(job.invoiceStatus) || !!job.invoiceSent;
    const paid=job.invoiceStatus==='Paid';
    const amount=saved ?? prior;
    if (amount===null) flags.push('Missing invoice amount');
    const tasks=savedTaskDetail(job.revenue);
    if (job.revenue && (job.revenue.timeRevision || 0)!==(job.timeRevision || 0))
      flags.push('Clock changed since invoice was saved');
    if (job.dispatchChange?.decision==='released') flags.push('Released call · verify invoice');
    const lines=job.revenue?.lines;
    if (Array.isArray(lines) && lines.length && saved!==null &&
        (lines.some(line=>!Number.isFinite(line?.subtotal)) ||
         Math.round(lines.reduce((sum,line)=>sum+line.subtotal,0)*100)!==saved))
      flags.push('Check saved items against invoice total');
    let category=paid?'paid':billed?'invoiced':job.invoiceEvidence?'evidence':saved!==null?'draft':'review';
    let status=paid?'Marked paid':billed?'Invoiced':job.invoiceEvidence?'Prior invoice evidence':saved!==null?'Saved draft':'No saved invoice';
    if (job.shiftSending) { flags.push('Sending unconfirmed · check Gmail Sent'); category='review'; status='Sending unconfirmed'; }
    if (duplicate || conflict || amountConflict || historical || !call || !invoice || amount===null) category='review';
    if (category==='review') totals.review++;
    else totals[category]+=amount;
    rows.push({duplicate:duplicate || conflict || counts.get(callKey)>1 || counts.get(jobKey)>1,uncertain:!!job.shiftSending,at,call,jobNumber,id:job.id,provider:job.provider || '',invoice,savedNumber,priorNumber,
      callStatus:job.status || '',status,amount,category,flags,tasks});
  }
  rows.sort((a,b)=>a.at-b.at || String(a.id).localeCompare(String(b.id)));
  const clockBilled=workTotals({...work,end},jobs).billed;
  return {rows,totals,clockBilled};
}

function reconciliationNote(report) {
  const {totals,clockBilled}=report;
  if (clockBilled==null || clockBilled===totals.paid+totals.invoiced) return '';
  return 'Clock shows $'+(clockBilled/100).toFixed(2)+' for completed billed work. Compare review rows, status and prior evidence before submitting.';
}

// View-only filters: exports always use the full, unfiltered report.
function accountingRowsForView(rows,filter='all',query='') {
  const search=String(query).trim().toLowerCase();
  return rows.filter(row=>{
    if (filter==='review' && !row.flags.length && row.category!=='review') return false;
    if (filter==='duplicate' && !row.duplicate) return false;
    if (filter==='uncertain' && !row.uncertain) return false;
    if (filter==='unbilled' && !['Saved draft','No saved invoice'].includes(row.status)) return false;
    if (filter==='excluded' && row.category!=='review') return false;
    if (filter==='missing' && row.call && row.jobNumber && row.invoice) return false;
    if (search && ![row.call,row.jobNumber,row.invoice,row.priorNumber,row.provider,row.id].some(value=>String(value || '').toLowerCase().includes(search))) return false;
    return true;
  });
}

function accountingTime(at) {
  if (!Number.isFinite(at)) return '';
  const calendar=typeof module==='undefined'?{fleetNow}:require('./schedule');
  return calendar.fleetNow(new Date(at)).replace('T',' ');
}
function accountingCsv(work,report,now=Date.now()) {
  // Neutralize spreadsheet formula injection; quote all cells as CSV text.
  const cell=value=>{const raw=String(value ?? '');const safe=/^[\s\u0000-\u001f]*[=+@-]/.test(raw)?"'"+raw:raw;return '"'+safe.replace(/"/g,'""')+'"';};
  const money=value=>value===null?'':(value/100).toFixed(2);
  const prefix=[work.truck,accountingTime(work.start),accountingTime(work.end),work.manual?'Manual window':work.end==null?'In progress':'Closed',accountingTime(now)];
  const header=['Truck','Shift start (Vancouver)','Shift end (Vancouver)','Shift state','Report generated (Vancouver)','Work start or receipt (Vancouver)','Provider dispatch call number','Internal job number','Fleet record ID','Provider','Call status','Invoice number','Prior invoice number','Invoice status','Saved charge CAD','Accounting category','Review flags','Saved task details'];
  const lines=report.rows.map(r=>[...prefix,accountingTime(r.at),r.call,r.jobNumber,r.id,r.provider,r.callStatus,r.invoice,r.priorNumber,r.status,money(r.amount),r.category,r.flags.join('; '),r.tasks]);
  // Keep one record per job. Report-wide totals appear once, outside charge columns.
  if (!lines.length) lines.push([...prefix,...Array(11).fill(''),'No matching calls','']);
  const t=report.totals;
  header.push('Shift paid CAD','Shift invoiced unpaid CAD','Shift billed CAD','Shift drafts CAD','Shift evidence CAD','Shift review count');
  lines.forEach((line,i)=>line.push(...(i ? Array(6).fill('') :
    [money(t.paid),money(t.invoiced),money(t.paid+t.invoiced),money(t.draft),money(t.evidence),t.review])));
  return [header,...lines].map(row=>row.map(cell).join(',')).join('\r\n');
}
function accountingText(work,report,now=Date.now()) {
  const money=cents=>'$'+(cents/100).toFixed(2);
  const {totals,rows}=report;
  return ['TONKS TOWING · SHIFT ACCOUNTING',`${work.manual?'Manual reporting window':'Recorded shift'} | Truck: ${work.truck || 'not recorded'} | ${accountingTime(work.start)} to ${work.end==null?'in progress':accountingTime(work.end)} (Vancouver)`,
    `Generated: ${accountingTime(now)} | ${rows.length} call(s)`,
    `Marked paid: ${money(totals.paid)} | Invoiced (not marked paid): ${money(totals.invoiced)} | Drafts: ${money(totals.draft)} | Prior evidence only: ${money(totals.evidence)} | Financial review: ${totals.review} call(s)`,
    'Paid plus invoiced: '+money(totals.paid+totals.invoiced)+' CAD. Task details are included in saved amounts.',
    ...(reconciliationNote(report)?[reconciliationNote(report)]:[]),
    'Amounts are saved records, not confirmed collections. Financial review rows are excluded from totals.',
    'Drafts and calls without a saved invoice are unbilled. Review excluded rows separately.',
    'Call = provider dispatch number | Job = internal job number | Saved charges in CAD',
    ...rows.map(r=>`Call ${r.call || 'not recorded'} | Job ${r.jobNumber || 'not recorded'} | Invoice ${r.invoice || 'not recorded'}${r.priorNumber && r.priorNumber!==r.invoice?' (prior '+r.priorNumber+')':''} | ${r.provider} | ${r.callStatus} | ${r.status} | ${r.category==='review'?'Excluded from totals | ':''}${r.amount===null?'amount not recorded':money(r.amount)+' CAD'}${r.flags.length?' | '+r.flags.join('; '):''}${r.tasks?'\n  '+r.tasks:''}`),
    ...(!rows.length?['No matching calls.']:[])].join('\n');
}

// Accounting email is a new message to the existing photo recipient, never
// a reply to individual call senders and never a change to invoice state.
function shiftSummaryMessage(work,report,now=Date.now()) {
  if (!Number.isFinite(work.start) || !Number.isFinite(work.end) || work.end<=work.start || work.end>now)
    throw Error('Choose a closed shift or completed manual window first.');
  const to=typeof module==='undefined'?odometerAddress:require('./gmail').odometerAddress;
  const subject='Tonks Towing - Shift summary - '+accountingTime(work.start)+' to '+accountingTime(work.end);
  const filename='fleet-shift-'+accountingTime(work.start).replace(/[: ]/g,'-')+'.csv';
  const body=accountingText(work,report,now);
  const csv='\ufeff'+accountingCsv(work,report,now);
  const encode=value=>btoa(Array.from(new TextEncoder().encode(value),byte=>String.fromCharCode(byte)).join(''));
  const wrap=value=>encode(value).match(/.{1,76}/g).join('\r\n');
  const boundary='fleet_shift_summary';
  const mime=['To: '+to,'Subject: '+subject,'MIME-Version: 1.0','Content-Type: multipart/mixed; boundary="'+boundary+'"','',
    '--'+boundary,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',wrap(body),
    '--'+boundary,'Content-Type: text/csv; charset=UTF-8','Content-Disposition: attachment; filename="'+filename+'"',
    'Content-Transfer-Encoding: base64','',wrap(csv),'--'+boundary+'--',''].join('\r\n');
  const raw=btoa(mime).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  if (raw.length>25*1024*1024) throw Error('Summary too large to email. Download the CSV instead.');
  return {to,subject,filename,body,csv,raw};
}

async function deliverShiftSummary(message,{check,current,sync,request,repeat,attempted,markAttempt}) {
  const ensure=()=>{if (!current()) throw Error('Shift or account changed. Review the summary again. Nothing sent.');};
  ensure();await check();ensure();await sync();ensure();
  // Check Gmail Sent from this account for an existing matching subject before
  // permitting a second copy. Do not fetch unrelated message content.
  const query='in:sent to:'+message.to+' subject:"'+message.subject+'"';
  const existing=await request('messages?maxResults=5&q='+encodeURIComponent(query));
  ensure();
  if (!existing || (existing.messages!==undefined && !Array.isArray(existing.messages)))
    throw Error('Unable to verify Gmail Sent. Nothing sent.');
  const prior=typeof attempted==='function'?attempted():attempted;
  if ((prior || existing.messages?.length) && !repeat()) return null;
  ensure();markAttempt();
  try {
    const result=await request('messages/send',{raw:message.raw});
    if (!result?.id) throw Error();
    return result.id;
  } catch (error) {
    if (error?.notSubmitted) throw error;
    throw Error('Send unconfirmed. Check Gmail Sent before retrying.');
  }
}

// Reject ambiguous or nonexistent local times at DST changes rather than
// silently moving an accounting boundary. Vancouver offsets are UTC-7/-8.
function accountingLocalTime(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const calendar=typeof module==='undefined'?{fleetNow}:require('./schedule');
  const base=Date.parse(value+'Z');
  if (!Number.isFinite(base)) return null;
  const matches=[7,8].map(offset=>base+offset*3600000).filter(at=>calendar.fleetNow(new Date(at))===value);
  return matches.length===1?matches[0]:null;
}

function wireTimeclock() {
  const panel=document.querySelector('#timeclock');
  if (!panel || !account.user) return;
  panel.innerHTML=`
    <div class="work-heading"><h2>Shift clock</h2><time></time></div>
    <small data-clock-owner></small>
    <div data-summary></div>
    <p data-end-reminder role="status" hidden>Scheduled end reached. Still on duty until you clock out.</p>
    <div class="closeout-review" hidden></div>
    <details class="shift-entry">
      <summary>Shift details</summary>
    <form>
      <fieldset disabled>
        <label>Truck number<input name="truck" required maxlength="40" placeholder="Truck ID"></label>
        <label><span data-reading>Odometer (km)</span><input type="number" name="reading" step="0.01" min="0" max="99999999" inputmode="decimal"></label>
        <label>Shift notes<input name="note" maxlength="240" placeholder="Optional · defects or early release"></label>
        <details class="trip-checks">
          <summary>Truck checks · optional</summary>
          <label><input type="checkbox" value="lights"> Lights checked</label>
          <label><input type="checkbox" value="tires"> Tires checked</label>
          <label><input type="checkbox" value="equipment"> Equipment checked</label>
          <label><input type="checkbox" value="damage"> Damage checked</label>
        </details>
        <button type="submit">Loading shift…</button>
      </fieldset>
    </form>
    <small>Vancouver time · Calls count from the first work event or, if unavailable, the time received.</small>
    </details>
    <details class="shift-entry" data-correction hidden>
      <summary>Correct shift start</summary>
      <form>
        <label>Actual start (Vancouver)<input required type="datetime-local" name="localStart"></label>
        <small>Include earlier work since your last shift. The original clock-in and correction history are kept. Invoice amounts stay unchanged.</small>
        <button type="submit">Review start time</button>
      </form>
    </details>
    <output role="status"></output>
    <button type="button" data-reload hidden>Reload shift</button>
    <details hidden><summary>Recent shifts</summary><div data-recent></div></details>
    <section class="accounting-report" id="accountingReport">
      <h3>Accounting shift summary</h3>
      <div class="accounting-content">
      <label>Reporting period<select data-accounting-shift></select></label>
      <div class="accounting-window" hidden>
        <label>From (Vancouver)<input type="datetime-local" data-accounting-from></label>
        <label>To (Vancouver)<input type="datetime-local" data-accounting-to></label>
        <label>Truck number (optional)<input maxlength="40" data-accounting-truck></label>
      </div>
      <button type="button" data-review-shift hidden></button>
      <p id="closeoutStatus" role="status"></p>
      <div data-accounting-report aria-live="polite"></div>
      <div class="accounting-actions">
        <button type="button" data-accounting-email disabled>Review &amp; email summary</button>
        <button type="button" class="secondary" data-accounting-copy disabled>Copy summary</button>
        <button type="button" class="secondary" data-accounting-csv disabled>Download CSV</button>
      </div>
      <small data-accounting-hint></small>
      <p data-accounting-status role="status"></p>
      <section class="accounting-call-list" hidden>
        <h3>Calls in this report</h3>
        <div class="import-controls">
          <label>Show<select data-accounting-filter><option value="all">All calls</option><option value="review">Needs review</option><option value="excluded">Excluded from totals</option><option value="duplicate">Duplicate or conflicting</option><option value="missing">Missing references</option><option value="unbilled">Unbilled or draft</option><option value="uncertain">Unconfirmed sends</option></select></label>
          <label>Search<input type="search" data-accounting-search placeholder="Call, job or invoice number"></label>
        </div>
        <p data-accounting-count role="status"></p>
        <div class="import-list" data-accounting-rows></div>
        <button type="button" class="secondary import-more" data-accounting-more hidden>Show 20 more</button>
        <small>Copy, CSV and email always include the whole selected period, regardless of filters.</small>
      </section>
      <a class="accounting-shortcut" href="profile.html#taxRecords"><span>Annual tax records &amp; TurboTax CSV</span><span aria-hidden="true">→</span></a>
      <details class="accounting-info"><summary>How this report works</summary><p>Calls use the first work event or original received time, including overnight shifts. Imported-only calls are flagged. Current invoice records are shown, not a frozen clock-out snapshot. Review amounts against receipts; financial review rows are excluded from totals.</p></details>
      </div>
      <dialog data-accounting-mail class="finish-call accounting-mail" aria-labelledby="accountingMailTitle">
        <h2 id="accountingMailTitle">Review shift summary email</h2><dl class="event-times accounting-mail-meta" data-mail-header></dl><pre data-mail-body></pre><details data-mail-attachment><summary>Review attached CSV</summary><pre data-mail-csv></pre></details><p data-mail-status role="status"></p>
        <button type="button" data-mail-send>Send summary and CSV</button><button type="button" data-mail-cancel class="secondary">Cancel</button>
      </dialog>
    </section>
`;
  panel.hidden=false;
  const form=panel.querySelector('form');
  const {truck,reading,note}=form.elements;
  const correction=panel.querySelector('[data-correction]');
  const adjust=correction.querySelector('form');
  const save=adjust.querySelector('button');
  const fields=form.querySelector('fieldset');
  const output=panel.querySelector('output');
  const timer=panel.querySelector('time');
  const retry=panel.querySelector('[data-reload]');
  const title=panel.querySelector('h2');
  const recent=panel.querySelector('[data-recent]');
  let clock,busy=false,clockVerified=false;
  const owner=account.user.owner;
  const finishWork=document.querySelector('#finishWork');
  const reminder=panel.querySelector('[data-end-reminder]');
  const checklist=panel.querySelector('.closeout-review');
  const onHome=!finishWork;
  const reviewShift=panel.querySelector('[data-review-shift]');
  const closeoutStatus=panel.querySelector('#closeoutStatus');
  panel.querySelector('[data-clock-owner]').textContent='Signed in as '+account.user.email;
  const reportSelect=panel.querySelector('[data-accounting-shift]');
  const reportPanel=panel.querySelector('[data-accounting-report]');
  const copy=panel.querySelector('[data-accounting-copy]'), csv=panel.querySelector('[data-accounting-csv]');
  const reportStatus=panel.querySelector('[data-accounting-status]');
  const email=panel.querySelector('[data-accounting-email]'),mailDialog=panel.querySelector('[data-accounting-mail]');
  const mailHeader=mailDialog.querySelector('[data-mail-header]'),mailBody=mailDialog.querySelector('[data-mail-body]'),mailStatus=mailDialog.querySelector('[data-mail-status]');
  const mailSend=mailDialog.querySelector('[data-mail-send]'),mailCancel=mailDialog.querySelector('[data-mail-cancel]');
  let mailBusy=false,mailPreview=null;
  // Retain only an account/window marker across reloads in this tab.
  const attemptedSubjects=new Set();
  function attempted(key) {
    if (attemptedSubjects.has(key)) return true;
    try { return sessionStorage.getItem(key)==='1'; } catch { return true; }
  }
  const reportHint=panel.querySelector('[data-accounting-hint]');
  const listSection=panel.querySelector('.accounting-call-list'),list=panel.querySelector('[data-accounting-rows]');
  const filter=panel.querySelector('[data-accounting-filter]'),search=panel.querySelector('[data-accounting-search]');
  const count=panel.querySelector('[data-accounting-count]'),more=panel.querySelector('[data-accounting-more]');
  let reportLimit=20,viewReport=null,reportSignature='',choiceSignature='';
  function drawRows() {
    if (!viewReport) return;
    const rows=accountingRowsForView(viewReport.rows,filter.value,search.value);
    list.replaceChildren();
    count.textContent=rows.length?`Showing ${Math.min(reportLimit,rows.length)} of ${rows.length} matching calls · ${viewReport.rows.length} in report`:'No matching calls';
    for (const row of rows.slice(0,reportLimit)) {
      const item=createElement('article',{className:'import-row accounting-row'});
      const head=createElement('div',{className:'accounting-row-head'});
      head.append(createElement('strong',{textContent:'Dispatch call '+(row.call?'#'+row.call:'not recorded')}),createElement('span',{className:'accounting-provider',textContent:row.provider || 'Unassigned'}));
      const refs=createElement('dl',{className:'accounting-refs'});
      for (const [label,value] of [['Internal job number',row.jobNumber],['Invoice number',row.invoice],...(row.priorNumber && row.priorNumber!==row.invoice?[['Prior invoice',row.priorNumber]]:[])]) {
        const field=createElement('div');field.append(createElement('dt',{textContent:label}),createElement('dd',{className:value?'':'accounting-missing',textContent:value || 'Not recorded'}));refs.append(field);
      }
      const line=createElement('div',{className:'accounting-row-total'});
      line.append(createElement('span',{textContent:[row.category==='review'?'Excluded':row.category==='draft'?'Unbilled':'',row.callStatus,row.status].filter(Boolean).join(' · ')}),createElement('strong',{textContent:row.amount===null?'Amount not recorded':formatCurrency(row.amount/100)+' CAD'}));
      item.append(head,refs,line);
      if (row.tasks) item.append(createElement('small',{textContent:row.tasks}));
      if (row.flags.length) item.append(createElement('small',{className:'import-missing',textContent:row.flags.join(' · ')}));
      const actions=createElement('div',{className:'import-actions'});
      actions.append(createElement('a',{href:'operations.html?call='+encodeURIComponent(row.id)+'#invoice',textContent:'Review invoice'}));
      if (!row.jobNumber || !row.call) actions.append(createElement('a',{href:'operations.html?call='+encodeURIComponent(row.id)+'#call',textContent:'Edit call details'}));
      item.append(actions);list.append(item);
    }
    more.hidden=rows.length<=reportLimit;
  }
  function resetRowView() {reportLimit=20;drawRows();}
  filter.onchange=resetRowView;search.oninput=resetRowView;
  more.onclick=()=>{reportLimit+=20;drawRows();};
  const manual=panel.querySelector('.accounting-window');
  const from=manual.querySelector('[data-accounting-from]'),to=manual.querySelector('[data-accounting-to]'),manualTruck=manual.querySelector('[data-accounting-truck]');
  from.value=fleetNow().slice(0,10)+'T00:00';to.value=fleetNow();
  let selectedShift='';
  const mayExport=()=>clockVerified && account.user?.owner===owner && !account.blocked && !account.lock;
  const shiftKey=work=>String(work.start);
  const choices=()=>[clock?.active,...(clock?.history || [])].filter(Boolean);
  const selectedWork=()=>{
    if (selectedShift!=='manual') return choices().find(work=>shiftKey(work)===selectedShift);
    const start=accountingLocalTime(from.value),end=accountingLocalTime(to.value);
    if (start===null || end===null || end<=start || end>Date.now()) return null;
    return {start,end,truck:manualTruck.value.trim(),manual:true};
  };
  const drawReport=()=>{
    if (onHome) return;
    const works=choices();
    if (selectedShift!=='manual' && !works.some(work=>shiftKey(work)===selectedShift)) selectedShift=works.length?shiftKey(works[0]):'manual';
    const options=JSON.stringify(works.map(w=>[w.start,w.end,w.truck]));
    if (options!==choiceSignature) {
      reportSelect.replaceChildren(...works.map(work=>createElement('option',{value:shiftKey(work),textContent:accountingTime(work.start)+' · '+work.truck+(work.end==null?' · On duty':' · Closed')})),createElement('option',{value:'manual',textContent:'Manual time window'}));
      choiceSignature=options;
    }
    if (reportSelect.value!==selectedShift) reportSelect.value=selectedShift;
    manual.hidden=selectedShift!=='manual';
    const work=selectedWork();
    copy.disabled=csv.disabled=!work || !mayExport();
    email.disabled=!work || work.end==null || !mayExport() || mailBusy;
    reportHint.textContent=!clockVerified?'Shift not verified. Reload or reconnect.':!work?'Select a valid reporting period.':work.end==null?'Clock out to email a completed shift. Copy or download a provisional report now.':'Email is sent separately to dispatch after you review and confirm.';
    const due=work?.end && !work.manual ? shiftCloseout(work,state.jobs).pending : [];
    reviewShift.hidden=!due.length;
    reviewShift.disabled=!mayExport() || invoiceSending;
    reviewShift.textContent='Review '+due.length+' pending invoice'+(due.length===1?'':'s')+' from this shift';
    reviewShift.onclick=()=>{
      if (!mayExport() || invoiceSending || !work?.end || work.manual) return;
      const ids=shiftCloseout(work,state.jobs).pending;
      if (ids.length) reviewBulk(ids,'Truck '+work.truck+' · '+accountingTime(work.start)+' to '+accountingTime(work.end));
    };
    const report=work?shiftAccounting(work,state.jobs):null;
    const signature=JSON.stringify([work,report]);
    if (signature===reportSignature) return;
    reportSignature=signature;
    reportPanel.replaceChildren();
    viewReport=report;listSection.hidden=!report;
    if (!report) { reportPanel.append(createElement('p',{className:'accounting-empty',textContent:'Choose a valid past Vancouver time window. Ambiguous clock-change times require a recorded shift.'}));return; }
    const {totals,rows}=report;
    const heading=createElement('div',{className:'accounting-period'});
    heading.append(createElement('strong',{textContent:work.manual?'Manual report':work.end==null?'On duty':'Completed shift'}),
      createElement('span',{className:'accounting-provider',textContent:work.truck?'Truck '+work.truck:'Truck not recorded'}),
      createElement('small',{textContent:accountingTime(work.start)+' → '+(work.end==null?'Now':accountingTime(work.end))+' · Vancouver time'}));
    reportPanel.append(heading,createElement('p',{className:'accounting-count',textContent:`${rows.length} call${rows.length===1?'':'s'} · ${totals.review} financial review · ${rows.filter(r=>r.flags.length).length} with flags`}));
    const grid=createElement('div',{className:'work-metrics accounting-metrics'});
    for (const [label,cents] of [['Marked paid',totals.paid],['Invoiced, not marked paid',totals.invoiced],['Saved drafts',totals.draft],['Prior evidence only',totals.evidence]]) {
      const tile=createElement('div');tile.append(createElement('small',{textContent:label}),createElement('strong',{textContent:formatCurrency(cents/100)}));grid.append(tile);
    }
    reportPanel.append(createElement('strong',{className:'accounting-billed',textContent:'Paid plus invoiced · '+formatCurrency((totals.paid+totals.invoiced)/100)+' CAD'}),grid,
      createElement('small',{textContent:'Drafts, prior evidence and excluded rows do not increase billed totals.'}));
    if (reconciliationNote(report)) reportPanel.append(createElement('p',{textContent:reconciliationNote(report)}));
    for (const option of filter.options) {
      option.dataset.label ||= option.textContent;
      option.textContent=option.dataset.label+' ('+accountingRowsForView(rows,option.value).length+')';
    }
    drawRows();
  };
  reportSelect.onchange=()=>{closeoutStatus.textContent='';selectedShift=reportSelect.value;reportStatus.textContent='';reportLimit=20;search.value='';filter.value='all';drawReport();};
  for(const input of [from,to,manualTruck]) input.onchange=()=>{reportStatus.textContent='';reportLimit=20;drawReport();};
  const reportNow=()=>{
    if (!mayExport()) return null;
    const work=selectedWork();if (!work) return null;
    if (account.syncFailed || pendingCalls().length) {reportStatus.textContent='Calls are not fully synced. Wait for saving to finish and retry.';return null;}
    const now=Date.now();return {work,now,report:shiftAccounting(work,state.jobs,now)};
  };
  copy.onclick=async()=>{
    const data=reportNow();if (!data) return;
    try {await navigator.clipboard.writeText(accountingText(data.work,data.report,data.now));reportStatus.textContent='Copied. Paste into an accounting message after reviewing.';}
    catch {reportStatus.textContent='Clipboard unavailable. Download the CSV instead.';}
  };
  csv.onclick=()=>{
    const data=reportNow();if (!data) return;
    const url=URL.createObjectURL(new Blob(['\ufeff',accountingCsv(data.work,data.report,data.now)],{type:'text/csv;charset=utf-8'}));
    const link=createElement('a',{href:url,download:'fleet-shift-'+accountingTime(data.work.start).replace(/[: ]/g,'-')+'.csv'});
    link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    reportStatus.textContent='CSV downloaded. Import number columns as text to preserve leading zeros.';
  };
  email.onclick=()=>{
    const data=reportNow();if (!data || mailBusy || data.work.end==null) return;
    try {
      const message=shiftSummaryMessage(data.work,data.report,data.now);
      const key=JSON.stringify(['fleet.shiftSummary',owner,data.work.start,data.work.end]);
      mailPreview={...data,work:{...data.work},message,key,owner,email:account.user.email};
      mailDialog.querySelector('[data-mail-attachment]').open=false;
      mailDialog.querySelector('[data-mail-csv]').textContent=message.csv;
      mailHeader.replaceChildren();
      for(const [label,value] of [['From',mailPreview.email],['To',message.to],['Subject',message.subject],['CSV',message.filename]]) mailHeader.append(createElement('dt',{textContent:label}),createElement('dd',{textContent:value}));
      mailBody.textContent=message.body;mailStatus.textContent=attempted(key)?'Previous submission attempt. Check Gmail Sent before sending another copy.':'Review the report and CSV before sending this separate email.';
      mailSend.disabled=false;mailDialog.showModal();
    } catch(error) {reportStatus.textContent=error.message;}
  };
  mailCancel.onclick=()=>mailDialog.close();
  mailDialog.oncancel=event=>{if (mailCancel.disabled) event.preventDefault();};
  mailSend.onclick=async()=>{
    if (mailBusy || !mailPreview || !mailDialog.open) return;
    const preview=mailPreview;
    let submitted=false;
    const current=()=>{
      const work=selectedWork();
      return mailDialog.open && mailPreview===preview && mayExport() && account.user?.email===preview.email &&
        !account.syncFailed && !pendingCalls().length && !!work && JSON.stringify(work)===JSON.stringify(preview.work) &&
        JSON.stringify(shiftAccounting(work,state.jobs,preview.now))===JSON.stringify(preview.report);
    };
    if (!current()) {mailStatus.textContent='Shift or account changed. Close and review again.';return;}
    mailBusy=true;mailSend.disabled=email.disabled=true;mailStatus.textContent='Verifying Gmail account…';
    try {
      const {token}=await gmailSendAccess();
      const request=async(path,body)=>{
        if (body) {
          try { await checkSendAccount(owner); }
          catch { throw Object.assign(Error('Account verification failed. Nothing sent.'),{notSubmitted:true}); }
          if (!current()) throw Object.assign(Error('Report or account changed. Nothing sent.'),{notSubmitted:true});
        }
        if (body) submitted=mailCancel.disabled=true;
        const response=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+path,{method:body?'POST':'GET',
          headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
        if (body && [400,401,403,404,413,429].includes(response.status))
          throw Object.assign(Error('Gmail rejected the summary ('+response.status+'). Nothing sent.'),{notSubmitted:true});
        if (!response.ok) throw Error('Gmail check failed. Verify permissions.');
        return response.json();
      };
      const id=await deliverShiftSummary(preview.message,{check:()=>checkSendAccount(owner),current,
        sync:async()=>{if(account.inFlight)await account.inFlight;await syncCalls();},request,
        attempted:()=>attempted(preview.key),markAttempt:()=>{
          attemptedSubjects.add(preview.key);
          try { sessionStorage.setItem(preview.key,'1'); } catch { /* In-memory guard remains. */ }
          mailStatus.textContent='Sending summary…';
        },
        repeat:()=>confirm('A matching shift summary was already sent or attempted. Check Gmail Sent first. Send another copy or revised summary now?')});
      if (account.user?.owner!==owner || account.user.email!==preview.email || account.blocked || account.lock) return;
      if (id) {reportStatus.textContent='Shift summary sent to '+preview.message.to;mailDialog.close();}
      else mailStatus.textContent='Cancelled. No additional summary sent.';
    } catch(error) {
      if (account.user?.owner!==owner || account.blocked || account.lock) return;
      mailStatus.textContent=reportStatus.textContent=submitted ?
        error.message : 'Submission stopped before sending. '+error.message;
    }
    finally {mailBusy=false;mailCancel.disabled=mailSend.disabled=false;drawReport();}
  };
  function duration() {
    timer.textContent=clock?.active?elapsed(Math.max(0,Date.now()-clock.active.start)):'';
  }
  function describe(work) {
    const details=['Truck '+work.truck,fleetNow(new Date(work.start)).replace('T',' ')];
    if (work.clockedInAt!=null) {
      details.push('Original clock-in '+accountingTime(work.clockedInAt));
      for (const change of work.corrections) details.push('Changed '+accountingTime(change.from)+' to '+accountingTime(change.to)+' at '+accountingTime(change.at)+' (Vancouver)');
    }
    if (work.end) details.push('Out '+fleetNow(new Date(work.end)).replace('T',' '),elapsed(work.end-work.start)+' worked');
    if (work.plan) {
      details.push('Planned '+shiftLabel(work.plan));
      if (work.plan.end && work.end) {
        const diff=(Date.parse(fleetNow(new Date(work.end))+'Z')-Date.parse(shiftEnd(work.plan)+'Z'))/60000;
        if (diff) details.push(Math.abs(diff)+' min '+(diff<0?'early':'past scheduled end'));
      }
    } else details.push('Outside scheduled hours at clock-in');
    if (work.opening!=null) details.push(work.end?Number((work.closing-work.opening).toFixed(2))+' km':'Start '+work.opening+' km');
    if (work.preTrip?.length) details.push('Pre-trip checked · '+work.preTrip.join(', '));
    if (work.postTrip?.length) details.push('Post-trip checked · '+work.postTrip.join(', '));
    return [...details,work.startNote,work.endNote].filter(Boolean).join(' · ');
  }
  function draw() {
    if (!clock) return;
    const duty=document.querySelector('#dutyLink');
    if (duty) {
      duty.dataset.active=String(!!clock.active);
      duty.textContent=clock.active?'On duty · Truck '+clock.active.truck:'Off duty';
    }
    const work=clock.active || clock.history[0];
    if (finishWork) {
      finishWork.hidden=!clock.active;
      finishWork.onclick=()=>{form.parentElement.open=true;};
    }
    reminder.hidden=!plannedEndReached(clock.active);
    checklist.hidden=!clock.active;
    checklist.replaceChildren();
    if (clock.active) {
      const {pending,active,uncertain}=shiftCloseout(work,state.jobs);
      checklist.append(createElement('strong',{textContent:'Before clock-out'}));
      checklist.append(createElement('small',{textContent:pending.length+' pending invoices · '+active.length+' open calls'}));
      if (uncertain.length) checklist.append(createElement('a',{href:'operations.html#shift',textContent:'Check Gmail Sent for '+uncertain.length+' unconfirmed sends →'}));
      for (const id of active) checklist.append(createElement('a',{
        href:'operations.html?call='+encodeURIComponent(id)+'#call',textContent:'Review open call #'+id+' →'}));
    }
    title.textContent=clock.active?'On duty':work?'Last shift':'Start a shift';
    duration();
    const summary=panel.querySelector('[data-summary]');
    summary.replaceChildren();
    if (work) {
      const totals=workTotals(work,state.jobs);
      summary.append(createElement('p',{textContent:describe(work)}));
      const grid=createElement('div',{className:'work-metrics'});
      for (const [label,value] of [['Calls completed',totals.completed+' / '+totals.calls],
          ['Invoiced',formatCurrency(totals.billed/100)],['Awaiting invoice',totals.due],['Saved drafts',formatCurrency(totals.drafts/100)]]) {
        const tile=createElement('div');
        tile.append(createElement('small',{textContent:label}),createElement('strong',{textContent:value}));
        grid.append(tile);
      }
      summary.append(grid);
    }
    recent.replaceChildren();
    for (const item of clock.history.slice(0,10)) {
      const totals=workTotals(item,state.jobs);
      recent.append(createElement('p',{textContent:describe(item)+' · '+totals.completed+' completed · '+formatCurrency(totals.billed/100)+' invoiced'}));
    }
    recent.parentElement.hidden=!clock.history.length;
    drawReport();
  }
  async function sync(edit) {
    if (busy || account.user?.owner!==owner || account.lock || account.blocked) return;
    busy=true;
    save.disabled=fields.disabled=retry.disabled=true;
    try {
      if (edit?.action==='end') {
        output.textContent='Checking shift and syncing calls…';
        if (account.inFlight) await account.inFlight;
        await syncCalls();
        if (account.user?.owner!==owner || account.lock || account.blocked) throw Error('ACCOUNT');
        const {active,pending,uncertain}=shiftCloseout(clock.active,state.jobs);
        const summary=['Clock out of truck '+clock.active.truck+' now?',account.user.email,
          active.length && active.length+' open calls will stay open. Running timers will continue.',
          uncertain.length && uncertain.length+' unconfirmed sends need review.',
          pending.length+' pending invoice'+(pending.length===1?'':'s')+'. No email will be sent.',
          (account.syncFailed || pendingCalls().length) && 'Call sync incomplete. Review invoices later in Reports.'];
        if (!confirm(summary.filter(Boolean).join('\n'))) {output.textContent='Still on duty.';return;}
      }
      if (account.user?.owner!==owner || account.lock || account.blocked) return;
      const result=await api('timeclock',edit);
      if (account.user?.owner!==owner || account.lock || account.blocked) return;
      if (edit || (clock && clock.version!==result.version)) {
        if (edit?.action!=='correctStart') form.reset();
        adjust.reset();
        correction.open=false;
      }
      correction.hidden=!result.active;
      clock=result;clockVerified=true;
      if (typeof renderProfileClock==='function') renderProfileClock(result,owner);
      const active=clock.active;
      truck.disabled=truck.parentElement.hidden=!!active;
      reading.required=!!active && active.opening!=null;
      reading.min=active?.opening ?? 0;
      panel.querySelector('[data-reading]').textContent=(active?'End':'Start')+' odometer (km)'+(reading.required?'':' · optional');
      form.querySelector('summary').textContent=active?'Post-trip checks · optional':'Pre-trip checks · optional';
      form.previousElementSibling.textContent=active?'Finish shift & post-trip checks':'Clock in & pre-trip checks';
      if (edit) {
        selectedShift=shiftKey(active || clock.history[0]);
        closeoutStatus.textContent='';
        filter.value='all';search.value='';reportLimit=20;
        if (!active && location.hash==='#shift-clock') location.hash='#accounting';
        reportStatus.textContent='';
        form.querySelector('details').open=false;
        form.parentElement.open=false;
      }
      form.querySelector('button').textContent=active?'Finish shift & clock out':'Clock in';
      output.textContent=edit?.action==='correctStart'?'Start updated. Still on duty.':edit?(active?'Clocked in.':'Clocked out. Invoice sending remains separate.'):'';
      retry.hidden=true;
      draw();
    } catch(error) {
      if (account.user?.owner!==owner || account.lock || account.blocked) return;
      if (edit?.action==='correctStart' && error.status===400) {
        output.textContent=error.reason==='OVERLAP'?'Start must follow the previous shift.':'Choose a different valid start at or before your original clock-in.';
        return;
      }
      clockVerified=false;copy.disabled=csv.disabled=email.disabled=true;
      if (typeof renderProfileClock==='function') renderProfileClock(null,owner);
      output.textContent=error.status===409?'Shift changed on another device. Reload before continuing.':
        error.reason==='READING'?'Check the closing odometer against the opening reading.':'Unable to verify shift. Reload and check before retrying.';
      retry.hidden=false;
    } finally {
      busy=false;
      save.disabled=fields.disabled=!retry.hidden;
      retry.disabled=false;
    }
  }
  adjust.onsubmit=e=>{
    e.preventDefault();
    if (!clockVerified || !clock?.active || busy || account.user?.owner!==owner || account.lock || account.blocked) return;
    if (invoiceSending || mailBusy) {output.textContent='Wait for email sending to finish.';return;}
    const localStart=adjust.elements.localStart.value;
    const start=accountingLocalTime(localStart);
    const work=clock.active;
    if (start===null || start>(work.clockedInAt ?? work.start) || start===work.start) {
      output.textContent='Choose a different, unambiguous Vancouver start at or before your original clock-in.';
      return;
    }
    if (confirm(['Change shift start for '+account.user.email+' · Truck '+work.truck+'?',
      accountingTime(work.start)+' → '+accountingTime(start)+' (Vancouver)',
      'Hours and included calls will update. You will stay on duty.'].join('\n')))
      sync({action:'correctStart',version:clock.version,localStart});
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if (!clock || busy) return;
    if (invoiceSending || mailBusy) {output.textContent='Wait for email sending to finish.';return;}
    const ending=clock.active;
    await sync({version:clock.version,action:clock.active?'end':'start',truck:truck.value,
      checks:[...form.querySelectorAll('input:checked')].map(item=>item.value),
      reading:reading.value===''?null:reading.valueAsNumber,note:note.value});
    if (!ending || !mayExport() || clock.active || clock.history[0]?.start!==ending.start) return;
    const closed=clock.history[0];
    const {pending,active,uncertain}=shiftCloseout(closed,state.jobs);
    const ready=!account.syncFailed && !pendingCalls().length;
    output.textContent='Clocked out · '+elapsed(closed.end-closed.start)+' worked · '+pending.length+' pending invoice'+(pending.length===1?'':'s');
    closeoutStatus.textContent=[!ready && 'Sync calls before reviewing invoices.',
      active.length && active.length+' calls remain open.',uncertain.length && 'Check Gmail Sent before retrying.'].filter(Boolean).join(' ');

    if (!onHome && ready && pending.length && location.hash==='#accounting' && !document.querySelector('dialog[open]')) reviewShift.click();
  };
  // Keep the clock and aggregate totals here. Individual records and the
  // accounting email preview belong to Operations → Shift → Reports.
  if (onHome) panel.querySelector('#accountingReport').replaceWith(createElement('a',{
    className:'accounting-shortcut',href:'operations.html#accounting',textContent:'Review shift report →'}));
  retry.onclick=()=>sync();
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) sync();});
  document.addEventListener('callchange',draw);
  document.addEventListener('shiftchange',draw);
  setInterval(duration,1000);
  setInterval(()=>{reminder.hidden=!plannedEndReached(clock?.active);},30000);
  sync();
}
if (typeof module!=='undefined') module.exports={plannedEndReached,shiftCloseout,clockRequest,clockChange,scheduledWork,workTotals,shiftAccounting,accountingCsv,accountingText,accountingLocalTime,shiftSummaryMessage,deliverShiftSummary,accountingRowsForView};
