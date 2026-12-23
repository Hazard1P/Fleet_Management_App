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
    <details hidden><summary>Recent shifts</summary><div data-recent></div></details>`;
  panel.hidden=false;
  const form=panel.querySelector('form');
  const {truck,reading,note}=form.elements;
  const fields=form.querySelector('fieldset');
  const output=panel.querySelector('output');
  const timer=panel.querySelector('time');
  const retry=panel.querySelector('[data-reload]');
  const title=panel.querySelector('h2');
  const recent=panel.querySelector('[data-recent]');
  let clock,busy=false;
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
  }
  async function sync(edit) {
    if (busy) return;
    busy=true;
    fields.disabled=retry.disabled=true;
    try {
      const result=await api('timeclock',edit);
      if (edit || (clock && clock.version!==result.version)) form.reset();
      clock=result;
      const active=clock.active;
      truck.disabled=truck.parentElement.hidden=!!active;
      reading.required=!!active && active.opening!=null;
      reading.min=active?.opening ?? 0;
      panel.querySelector('[data-reading]').textContent=(active?'End':'Start')+' odometer (km)'+(reading.required?'':' · optional');
      form.querySelector('summary').textContent=active?'Post-trip checks · optional':'Pre-trip checks · optional';
      form.previousElementSibling.textContent=active?'Finish shift & post-trip checks':'Clock in & pre-trip checks';
      if (edit) {
        form.querySelector('details').open=false;
        form.parentElement.open=false;
      }
      form.querySelector('button').textContent=active?'Clock out':'Clock in';
      output.textContent=edit?(active?'Clocked in.':'Clocked out. Invoice sending remains separate.'):'';
      retry.hidden=true;
      draw();
    } catch(error) {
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
if (typeof module!=='undefined') module.exports={clockRequest,clockChange,scheduledWork,workTotals};
