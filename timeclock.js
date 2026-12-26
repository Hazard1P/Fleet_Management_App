// Match actual work to the planned Vancouver interval when the driver clocks in.
function scheduledWork(shifts,now) {
  const calendar=typeof module==='undefined'?{fleetNow,shiftEnd}:require('./schedule');
  const local=calendar.fleetNow(new Date(now));
  return shifts.find(s=>!s.off && s.date+'T'+s.start<=local &&
    (s.end?calendar.shiftEnd(s)>local:s.date===local.slice(0,10))) || null;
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
  if (!active) {
    const schedule=await store.sync('schedule:'+owner,0,[]);
    plan=scheduledWork(schedule.changes[0]?.call.shifts || [],now);
  }
  let work;
  try { work=clockChange(active,edit,plan,now); }
  catch(error) { return json(400,{error:error.message}); }
  const next=active?null:work;
  // Closing writes the history row and clears the active clock in one transaction.
  const writes=[{version:record?.version || 0,call:{id:'clock',active:next}}];
  if (active) writes.push({version:0,call:{id:'shift-'+revision,work}});
  const result=await store.sync(namespace,revision,writes);
  if (result.conflict) return json(409);
  if (active) history.unshift(work);
  return json(200,{version:result.revision,active:next,history});
}

function workTotals(work,jobs) {
  const totals={calls:0,completed:0,billed:0,drafts:0,due:0};
  for (const job of jobs) {
    if (job.status==='Historical') continue;
    const at=job.workStartedAt ?? job.events?.[0]?.at ?? job.received;
    if (!Number.isFinite(at) || at<work.start ||
        (work.end!=null && at>=work.end)) continue;
    totals.calls++;
    if (!['Delivered','Completed'].includes(job.status)) continue;
    totals.completed++;
    const cents=Number.isFinite(job.revenue?.total)?Math.round(job.revenue.total*100):0;
    if (['Paid','Invoiced'].includes(job.invoiceStatus)) totals.billed+=cents;
    else { totals.drafts+=cents; totals.due++; }
  }
  return totals;
}

// Keep the accounting report read-only. Assign each job to its first work
// timestamp (receipt is a fallback), never to the date an invoice was sent.
function shiftAccounting(work,jobs,now=Date.now()) {
  const end=work.end ?? now;
  const valid=Number.isFinite(work.start) && Number.isFinite(end) && end>=work.start;
  const clean=value=>typeof value==='string'?value.trim():'';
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
    const call=clean(job.dispatchNumber) || (/^\d{1,24}$/.test(job.id)?job.id:'');
    const jobNumber=clean(job.jobNumber);
    const savedNumber=clean(job.payment?.invoiceNumber), priorNumber=clean(job.invoiceEvidence?.number);
    const invoice=savedNumber || priorNumber;
    const flags=[];
    if (!call) flags.push('Missing confirmed call number');
    if (!jobNumber) flags.push('Missing job number');
    if (!invoice) flags.push('Missing invoice number');
    const historical=job.status==='Historical' && !Number.isFinite(first);
    if (historical) flags.push('Imported only · verify worked');
    const conflict=!!(savedNumber && priorNumber && savedNumber.toUpperCase()!==priorNumber.toUpperCase()) ||
      [savedNumber,priorNumber].some(n=>n && references.get(n.toUpperCase())?.size>1);
    if (conflict) flags.push('Conflicting or duplicated invoice number');
    const cents=value=>Number.isFinite(value) && value>=0?Math.round(value*100):null;
    const saved=cents(job.revenue?.total), prior=cents(job.invoiceEvidence?.total);
    const amountConflict=saved!==null && prior!==null && saved!==prior;
    if (amountConflict) flags.push('Saved and prior invoice totals differ');
    const billed=['Paid','Invoiced'].includes(job.invoiceStatus) || !!job.invoiceSent;
    const paid=job.invoiceStatus==='Paid';
    const amount=saved ?? prior;
    let category=paid?'paid':billed?'invoiced':job.invoiceEvidence?'evidence':saved!==null?'draft':'review';
    let status=paid?'Marked paid':billed?'Invoiced':job.invoiceEvidence?'Prior invoice evidence':saved!==null?'Saved draft':'No saved invoice';
    if (job.shiftSending) { flags.push('Sending unconfirmed · check Gmail Sent'); category='review'; status='Sending unconfirmed'; }
    if (conflict || amountConflict || historical || !call || !invoice || amount===null) category='review';
    if (category==='review') totals.review++;
    else totals[category]+=amount;
    rows.push({at,call,jobNumber,id:job.id,provider:job.provider || '',invoice,savedNumber,priorNumber,
      callStatus:job.status || '',status,amount,category,flags});
  }
  rows.sort((a,b)=>a.at-b.at || String(a.id).localeCompare(String(b.id)));
  return {rows,totals};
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
  const header=['Truck','Shift start (Vancouver)','Shift end (Vancouver)','Shift state','Report generated (Vancouver)','Work start or receipt (Vancouver)','Call number','Job number','Fleet record ID','Provider','Call status','Invoice number','Prior invoice number','Invoice status','Amount CAD','Accounting category','Review flags'];
  const lines=report.rows.map(r=>[...prefix,accountingTime(r.at),r.call,r.jobNumber,r.id,r.provider,r.callStatus,r.invoice,r.priorNumber,r.status,money(r.amount),r.category,r.flags.join('; ')]);
  return [header,...(lines.length?lines:[[...prefix,'','','','','','','','','','','','No matching calls']])].map(row=>row.map(cell).join(',')).join('\r\n');
}
function accountingText(work,report,now=Date.now()) {
  const money=cents=>'$'+(cents/100).toFixed(2);
  const {totals,rows}=report;
  return ['TONKS TOWING · SHIFT ACCOUNTING',`${work.manual?'Manual reporting window':'Recorded shift'} | Truck: ${work.truck || 'not recorded'} | ${accountingTime(work.start)} to ${work.end==null?'in progress':accountingTime(work.end)} (Vancouver)`,
    `Generated: ${accountingTime(now)} | ${rows.length} call(s)`,
    `Marked paid: ${money(totals.paid)} | Invoiced (not marked paid): ${money(totals.invoiced)} | Drafts: ${money(totals.draft)} | Prior evidence only: ${money(totals.evidence)} | Financial review: ${totals.review} call(s)`,
    'Amounts are saved records, not confirmed collections. Financial review rows are excluded from totals.',
    ...rows.map(r=>`Call ${r.call || 'not recorded'} | Job ${r.jobNumber || 'not recorded'} | Invoice ${r.invoice || 'not recorded'}${r.priorNumber && r.priorNumber!==r.invoice?' (prior '+r.priorNumber+')':''} | ${r.provider} | ${r.callStatus} | ${r.status} | ${r.amount===null?'amount not recorded':money(r.amount)}${r.flags.length?' | '+r.flags.join('; '):''}`),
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
  return {to,subject,filename,body,raw};
}

async function deliverShiftSummary(message,{check,current,sync,request,repeat,attempted,markAttempt}) {
  const ensure=()=>{if (!current()) throw Error('Shift or account changed. Review the summary again. Nothing sent.');};
  ensure();await check();ensure();await sync();ensure();
  // Check Gmail Sent from this account for an existing matching subject before
  // permitting a second copy. Do not fetch unrelated message content.
  const query='in:sent to:'+message.to+' subject:"'+message.subject+'"';
  const existing=await request('messages?maxResults=5&q='+encodeURIComponent(query));
  ensure();
  if ((attempted || existing.messages?.length) && !repeat()) return null;
  ensure();markAttempt();
  try {
    const result=await request('messages/send',{raw:message.raw});
    if (!result?.id) throw Error();
    return result.id;
  } catch { throw Error('Send unconfirmed. Check Gmail Sent before retrying.'); }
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
    <div data-summary></div>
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
    <output role="status"></output>
    <button type="button" data-reload hidden>Reload shift</button>
    <details hidden><summary>Recent shifts</summary><div data-recent></div></details>
    <details class="accounting-report">
      <summary>Accounting shift summary</summary>
      <label>Choose recorded shift or manual report<select data-accounting-shift></select></label>
      <div class="accounting-window" hidden>
        <label>From (Vancouver)<input type="datetime-local" data-accounting-from></label>
        <label>To (Vancouver)<input type="datetime-local" data-accounting-to></label>
        <label>Truck number (optional)<input maxlength="40" data-accounting-truck></label>
      </div>
      <p class="muted">Uses the first work event or received time, including overnight shifts. Imported-only calls are flagged. Current invoice records are shown, not a frozen snapshot at clock-out.</p>
      <div data-accounting-report></div>
      <div class="accounting-actions"><button type="button" data-accounting-copy disabled>Copy summary</button><button type="button" data-accounting-csv disabled>Download CSV</button><button type="button" data-accounting-email disabled>Review &amp; email summary</button></div>
      <dialog data-accounting-mail aria-label="Review shift summary email">
        <h3>Review shift summary email</h3><p data-mail-header></p><pre data-mail-body></pre><p data-mail-status role="status"></p>
        <button type="button" data-mail-send>Send summary and CSV</button><button type="button" data-mail-cancel class="secondary">Cancel</button>
      </dialog>
      <p data-accounting-status role="status"></p>
    </details>`;
  panel.hidden=false;
  const form=panel.querySelector('form');
  const {truck,reading,note}=form.elements;
  const fields=form.querySelector('fieldset');
  const output=panel.querySelector('output');
  const timer=panel.querySelector('time');
  const retry=panel.querySelector('[data-reload]');
  const title=panel.querySelector('h2');
  const recent=panel.querySelector('[data-recent]');
  let clock,busy=false,clockVerified=false;
  const owner=account.user.owner;
  const reportSelect=panel.querySelector('[data-accounting-shift]');
  const reportPanel=panel.querySelector('[data-accounting-report]');
  const copy=panel.querySelector('[data-accounting-copy]'), csv=panel.querySelector('[data-accounting-csv]');
  const reportStatus=panel.querySelector('[data-accounting-status]');
  const email=panel.querySelector('[data-accounting-email]'),mailDialog=panel.querySelector('[data-accounting-mail]');
  const mailHeader=mailDialog.querySelector('[data-mail-header]'),mailBody=mailDialog.querySelector('[data-mail-body]'),mailStatus=mailDialog.querySelector('[data-mail-status]');
  const mailSend=mailDialog.querySelector('[data-mail-send]'),mailCancel=mailDialog.querySelector('[data-mail-cancel]');
  let mailBusy=false,mailPreview=null;
  const attemptedSubjects=new Set();
  const reportDetails=panel.querySelector('.accounting-report');
  reportDetails.open=!!document.querySelector('#shift');
  const shortcut=document.querySelector('#accountingShortcut');
  if (shortcut) {shortcut.hidden=false;shortcut.onclick=event=>{event.preventDefault();reportDetails.open=true;reportDetails.scrollIntoView({block:'start'});};}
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
    const works=choices();
    if (selectedShift!=='manual' && !works.some(work=>shiftKey(work)===selectedShift)) selectedShift=works.length?shiftKey(works[0]):'manual';
    reportSelect.replaceChildren(...works.map(work=>createElement('option',{value:shiftKey(work),textContent:accountingTime(work.start)+' · '+work.truck+(work.end==null?' · On duty':' · Closed')})),createElement('option',{value:'manual',textContent:'Manual time window'}));
    reportSelect.value=selectedShift;manual.hidden=selectedShift!=='manual';
    reportPanel.replaceChildren();
    const work=selectedWork();
    copy.disabled=csv.disabled=!work || !mayExport();
    email.disabled=!work || work.end==null || !mayExport() || mailBusy;
    if (!work) { reportPanel.append(createElement('p',{textContent:'Choose a valid past Vancouver time window. Ambiguous clock-change times require a recorded shift.'}));return; }
    const report=shiftAccounting(work,state.jobs);
    const {totals,rows}=report;
    reportPanel.append(createElement('p',{textContent:`${rows.length} calls · ${totals.review} financial review · ${rows.filter(r=>r.flags.length).length} with flags`}));
    const grid=createElement('div',{className:'work-metrics'});
    for (const [label,cents] of [['Marked paid',totals.paid],['Invoiced, not marked paid',totals.invoiced],['Saved drafts',totals.draft],['Prior evidence only',totals.evidence]]) {
      const tile=createElement('div');tile.append(createElement('small',{textContent:label}),createElement('strong',{textContent:formatCurrency(cents/100)}));grid.append(tile);
    }
    reportPanel.append(grid,createElement('small',{textContent:'Financial review rows are excluded from totals. Verify all amounts against receipts.'}));
    for (const row of rows) {
      const item=createElement('article',{className:'accounting-row'});
      item.append(createElement('a',{href:'operations.html?call='+encodeURIComponent(row.id)+'#invoice',textContent:'Call '+(row.call || 'not recorded')+' · '+row.provider+' →'}),
        createElement('p',{textContent:'Job '+(row.jobNumber || 'not recorded')+' · Invoice '+(row.invoice || 'not recorded')+(row.priorNumber && row.priorNumber!==row.invoice?' · Prior '+row.priorNumber:'')}),
        createElement('p',{textContent:row.callStatus+' · '+row.status+' · '+(row.amount===null?'Amount not recorded':formatCurrency(row.amount/100))}));
      if(row.flags.length) item.append(createElement('small',{textContent:row.flags.join(' · ')}));
      if (!row.jobNumber) item.append(createElement('a',{className:'accounting-edit',href:'operations.html?call='+encodeURIComponent(row.id)+'#call',textContent:'Edit job number →'}));
      reportPanel.append(item);
    }
  };
  reportSelect.onchange=()=>{selectedShift=reportSelect.value;reportStatus.textContent='';drawReport();};
  for(const input of [from,to,manualTruck]) input.onchange=()=>{reportStatus.textContent='';drawReport();};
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
      mailPreview={...data,message,owner,email:account.user.email};
      mailHeader.textContent='From: '+mailPreview.email+'\nTo: '+message.to+'\nSubject: '+message.subject+'\nAttachment: '+message.filename;
      mailBody.textContent=message.body;mailStatus.textContent='Review the report and CSV before sending this separate email.';
      mailSend.disabled=false;mailDialog.showModal();
    } catch(error) {reportStatus.textContent=error.message;}
  };
  mailCancel.onclick=()=>mailDialog.close();
  mailSend.onclick=async()=>{
    if (mailBusy || !mailPreview || !mailDialog.open) return;
    const preview=mailPreview;
    const current=()=>{
      const work=selectedWork();
      return mailDialog.open && mailPreview===preview && mayExport() && account.user?.email===preview.email &&
        !account.syncFailed && !pendingCalls().length && !!work && JSON.stringify(work)===JSON.stringify(preview.work) &&
        JSON.stringify(shiftAccounting(work,state.jobs,preview.now))===JSON.stringify(preview.report);
    };
    if (!current()) {mailStatus.textContent='Shift or account changed. Close and review again.';return;}
    if (!window.google?.accounts?.oauth2) {mailStatus.textContent='Google is loading. Try again.';return;}
    mailBusy=true;mailSend.disabled=email.disabled=true;mailStatus.textContent='Verifying Gmail account…';
    try {
      const token=await new Promise((resolve,reject)=>{
        const fail=()=>reject(Error('Gmail permission cancelled or unavailable. Nothing sent.'));
        google.accounts.oauth2.initTokenClient({client_id:account.clientId,hint:preview.email,
          scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',include_granted_scopes:false,
          error_callback:fail,callback:r=>r.access_token?resolve(r.access_token):fail()}).requestAccessToken();
      });
      const request=async(path,body)=>{
        const response=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+path,{method:body?'POST':'GET',
          headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
        if (!response.ok) throw Error('Gmail check failed. Verify permissions.');
        return response.json();
      };
      const id=await deliverShiftSummary(preview.message,{check:()=>checkMailbox(token),current,
        sync:async()=>{if(account.inFlight)await account.inFlight;await syncCalls();},request,
        attempted:attemptedSubjects.has(preview.message.subject),markAttempt:()=>{attemptedSubjects.add(preview.message.subject);mailStatus.textContent='Sending summary…';},
        repeat:()=>confirm('A matching shift summary was already sent or attempted. Check Gmail Sent first. Send another copy or revised summary now?')});
      if (id) {reportStatus.textContent='Shift summary sent to '+preview.message.to;mailDialog.close();}
      else mailStatus.textContent='Cancelled. No additional summary sent.';
    } catch(error) {mailStatus.textContent=error.message;reportStatus.textContent=error.message;}
    finally {mailBusy=false;mailSend.disabled=false;drawReport();}
  };
  function duration() {
    timer.textContent=clock?.active?elapsed(Math.max(0,Date.now()-clock.active.start)):'';
  }
  function describe(work) {
    const details=['Truck '+work.truck,fleetNow(new Date(work.start)).replace('T',' ')];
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
    const work=clock.active || clock.history[0];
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
    if (busy) return;
    busy=true;
    fields.disabled=retry.disabled=true;
    try {
      const result=await api('timeclock',edit);
      if (edit || (clock && clock.version!==result.version)) form.reset();
      clock=result;clockVerified=true;
      const active=clock.active;
      truck.disabled=truck.parentElement.hidden=!!active;
      reading.required=!!active && active.opening!=null;
      reading.min=active?.opening ?? 0;
      panel.querySelector('[data-reading]').textContent=(active?'End':'Start')+' odometer (km)'+(reading.required?'':' · optional');
      form.querySelector('summary').textContent=active?'Post-trip checks · optional':'Pre-trip checks · optional';
      form.previousElementSibling.textContent=active?'Finish shift & post-trip checks':'Clock in & pre-trip checks';
      if (edit) {
        selectedShift=shiftKey(active || clock.history[0]);
        if (!active) reportDetails.open=true;
        reportStatus.textContent='';
        form.querySelector('details').open=false;
        form.parentElement.open=false;
      }
      form.querySelector('button').textContent=active?'Clock out':'Clock in';
      output.textContent=edit?(active?'Clocked in.':'Clocked out. Invoice sending remains separate.'):'';
      retry.hidden=true;
      draw();
    } catch(error) {
      clockVerified=false;copy.disabled=csv.disabled=email.disabled=true;
      output.textContent=error.status===409?'Shift changed on another device. Reload before continuing.':
        error.reason==='READING'?'Check the closing odometer against the opening reading.':'Unable to verify shift. Reload and check before retrying.';
      retry.hidden=false;
    } finally {
      busy=false;
      fields.disabled=!retry.hidden;
      retry.disabled=false;
    }
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if (!clock || busy) return;
    if (clock.active && !confirm('Clock out of truck '+clock.active.truck+' now? Pending invoices will remain available.')) return;
    sync({version:clock.version,action:clock.active?'end':'start',truck:truck.value,
      checks:[...form.querySelectorAll('input:checked')].map(item=>item.value),
      reading:reading.value===''?null:reading.valueAsNumber,note:note.value});
  };
  retry.onclick=()=>sync();
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) sync();});
  document.addEventListener('callchange',draw);
  document.addEventListener('shiftchange',draw);
  setInterval(duration,1000);
  sync();
}
if (typeof module!=='undefined') module.exports={clockRequest,clockChange,scheduledWork,workTotals,shiftAccounting,accountingCsv,accountingText,accountingLocalTime,shiftSummaryMessage,deliverShiftSummary};
