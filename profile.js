// Private operator profile. The authenticated Fleet APIs are the sole sources
// for roster & clock records; call statistics use the account's synced jobs.
const profileDateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'});
function profileDate(at) {
  if(!Number.isFinite(at)||!Number.isFinite(new Date(at).getTime()))return '';
  const parts=Object.fromEntries(profileDateFormat.formatToParts(new Date(at)).map(p=>[p.type,p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function profileShiftStats(history,bounds) {
  const result={rows:[],hoursMs:0,distanceCents:0,readings:0,invalid:0,overlap:0};
  if(!bounds)return result;
  const [from,to]=bounds,seen=new Set();
  for(const shift of history||[]) {
    const day=profileDate(shift?.start);
    if(!day){result.invalid++;continue;}
    if(day<from||day>to)continue;
    if(!Number.isFinite(shift.end)||shift.end<shift.start||seen.has(shift.start)){result.invalid++;continue;}
    seen.add(shift.start);
    result.rows.push(shift);
  }
  // Clock records should not overlap. Flag unexpected overlap instead of
  // counting the same time or distance twice in profile totals.
  let previousEnd=-Infinity;
  for(const shift of [...result.rows].sort((a,b)=>a.start-b.start)) {
    if(shift.start<previousEnd){result.overlap++;previousEnd=Math.max(previousEnd,shift.end);continue;}
    previousEnd=shift.end;
    result.hoursMs+=shift.end-shift.start;
    if(Number.isFinite(shift.opening)&&Number.isFinite(shift.closing)&&shift.opening>=0&&shift.closing>=shift.opening){
      result.distanceCents+=Math.round((shift.closing-shift.opening)*100);result.readings++;
    }
  }
  result.rows.sort((a,b)=>b.start-a.start);
  return result;
}
function profileRosterStats(shifts,bounds,nowLocal) {
  const rows=(Array.isArray(shifts)?shifts:[]).filter(s=>s&&typeof s.date==='string').slice().sort((a,b)=>a.date.localeCompare(b.date));
  const today=nowLocal.slice(0,10);
  const schedule=typeof module==='undefined'?{shiftEnd}:require('./schedule');
  const next=rows.find(s=>!s.off&&(s.end?schedule.shiftEnd(s)>nowLocal:s.date>=today))||null;
  const selected=bounds?rows.filter(s=>s.date>=bounds[0]&&s.date<=bounds[1]).reverse():[];
  return {next,selected};
}
function profileSessionCurrent(session,owner) {return !!owner && session?.user?.owner===owner && !session.blocked && !session.lock;}
let profileController=null,profileBounds=null;
function renderProfileRange(bounds) {
  const changed=JSON.stringify(profileBounds)!==JSON.stringify(bounds);
  profileBounds=bounds;
  profileController?.draw(changed);
}
function renderProfileClock(clock,owner) {
  profileController?.clock(clock,owner);
}
function wireProfile() {
  const hero=document.querySelector('#profileOverview');if(!hero)return;
  const identity=hero.querySelector('[data-profile-email]');
  if(!account.user) {identity.textContent='Sign in to view your private shift and schedule records.';return;}
  const owner=account.user.owner;
  const current=()=>profileSessionCurrent(account,owner);
  identity.textContent=account.user.email+' · Active account';
  const deactivate=hero.querySelector('[data-profile-deactivate]'),accountStatusEl=hero.querySelector('[data-profile-account-status]');
  deactivate.disabled=false;
  deactivate.onclick=async()=>{
    if(!current()||deactivate.disabled)return;
    if(account.busy||pendingCalls().length||(typeof photoUploads!=='undefined'&&photoUploads.size)||invoiceSending){accountStatusEl.textContent='Finish saving calls, photos and emails before deactivating.';return;}
    if(!confirm('Deactivate Fleet for '+account.user.email+' on all devices? Calls, invoices, photos, shifts and statistics will be retained. Background Gmail imports and alerts pause until you sign in with this same Google account again. You may need to re-enable phone notifications after reactivation.'))return;
    deactivate.disabled=true;accountStatusEl.textContent='Deactivating your account…';
    try {
      if(!current()||pendingCalls().length)throw Error('Account changed or calls need saving. Review again.');
      await api('account',{action:'deactivate'});
      lockWorkspace();
      try {localStorage.setItem('fleetLogout',String(Date.now()));}catch{}
      window.google?.accounts.id?.disableAutoSelect();location.reload();
    }catch(error){accountStatusEl.textContent='Deactivation could not be confirmed. Reload to verify your account status before retrying.';deactivate.disabled=false;}
  };
  const duty=document.querySelector('[data-profile-duty]'),metrics=document.querySelector('[data-profile-metrics]');
  const history=document.querySelector('[data-profile-history]'),more=document.querySelector('[data-profile-more]');
  const roster=document.querySelector('[data-profile-roster]'),rosterStatus=document.querySelector('[data-profile-roster-status]');
  const rosterMore=document.querySelector('[data-profile-roster-more]'),rosterNext=document.querySelector('[data-profile-next]'),refresh=document.querySelector('[data-profile-refresh]');
  const daily=document.querySelector('[data-profile-daily]'),dailyTotal=document.querySelector('[data-profile-daily-total]'),dailyMore=document.querySelector('[data-profile-daily-more]');
  let clock=null,schedule=null,limit=20,rosterLimit=20,dailyLimit=20,busy=false,clockFailed=false;
  const card=(label,value)=>{
    const el=createElement('div',{className:'profile-metric'});el.append(createElement('small',{textContent:label}),createElement('strong',{textContent:value}));return el;
  };
  function openReport(start) {
    if(!current())return;
    const wrapper=document.querySelector('#profileClock');const report=document.querySelector('#accountingReport');
    const select=report?.querySelector('[data-accounting-shift]');
    if(!wrapper||!report||!select||![...select.options].some(option=>option.value===String(start)))return;
    wrapper.open=true;if(report.parentElement.tagName==='DETAILS')report.parentElement.open=true;
    select.value=String(start);select.dispatchEvent(new Event('change'));
    report.scrollIntoView({block:'start'});
  }
  function drawShifts() {
    if(!current())return;
    if(!clock){duty.textContent=clockFailed?'Shift records could not be verified. Open Shift clock to retry.':'Loading your shift records…';metrics.replaceChildren();history.replaceChildren();more.hidden=true;return;}
    const active=clock.active;
    duty.textContent=active?'On duty · Truck '+active.truck+' · Since '+accountingTime(active.start):'Off duty · No active shift';
    if(!profileBounds){metrics.replaceChildren();history.textContent='Choose a valid reporting period.';more.hidden=true;return;}
    const result=profileShiftStats(clock.history,profileBounds);
    metrics.replaceChildren(card('Closed shifts',String(result.rows.length)),card('Hours clocked',elapsed(result.hoursMs)),card('Shift distance',result.readings?(result.distanceCents/100).toFixed(2)+' km':'Not recorded'),card('Odometer records',String(result.readings)));
    history.replaceChildren();
    if(result.invalid||result.overlap)history.append(createElement('p',{className:'profile-warning',textContent:`${result.invalid+result.overlap} invalid or overlapping shift records need review. Overlaps excluded from hours and distance totals.`}));
    if(!result.rows.length)history.append(createElement('p',{textContent:'No closed shifts in this period.'}));
    for(const shift of result.rows.slice(0,limit)){
      const row=createElement('article',{className:'import-row profile-shift-row'}),head=createElement('div',{className:'accounting-row-head'});
      const totals=workTotals(shift,state.jobs);
      head.append(createElement('strong',{textContent:accountingTime(shift.start).slice(0,10)+' · Truck '+shift.truck}),createElement('span',{className:'accounting-provider',textContent:elapsed(shift.end-shift.start)}));
      const dist=Number.isFinite(shift.opening)&&Number.isFinite(shift.closing)&&shift.opening>=0&&shift.closing>=shift.opening?(shift.closing-shift.opening).toFixed(2)+' km':'Distance not recorded';
      row.append(head,createElement('p',{textContent:accountingTime(shift.start)+' → '+accountingTime(shift.end)}),createElement('small',{textContent:`${totals.completed} / ${totals.calls} completed · ${formatCurrency(totals.billed/100)} billed · ${dist}`}));
      if(shift.plan)row.append(createElement('small',{textContent:'Planned: '+shiftLabel(shift.plan)}));
      if(shift.startNote||shift.endNote)row.append(createElement('small',{textContent:[shift.startNote,shift.endNote].filter(Boolean).join(' · ')}));
      const review=createElement('button',{type:'button',className:'secondary',textContent:'Review shift report →'});review.onclick=()=>openReport(shift.start);row.append(review);history.append(row);
    }
    more.hidden=result.rows.length<=limit;
  }
  function drawRoster() {
    if(!current()||!schedule)return;
    const {next,selected}=profileRosterStats(schedule.shifts,profileBounds,fleetNow());
    rosterNext.textContent=next?'Next planned shift · '+next.date+' · '+shiftLabel(next):'No upcoming planned shift';
    rosterStatus.textContent=profileBounds?`${selected.length} scheduled day${selected.length===1?'':'s'} in selected period (actual clock records are separate).`:'Choose a valid reporting period.';
    roster.replaceChildren();
    for(const shift of selected.slice(0,rosterLimit)){
      const row=createElement('article',{className:'import-row profile-shift-row'});
      row.append(createElement('strong',{textContent:shift.date+' · '+(shift.off?'Day off':shiftLabel(shift))}));
      if(shift.note)row.append(createElement('small',{textContent:shift.note}));roster.append(row);
    }
    if(!selected.length&&profileBounds)roster.append(createElement('p',{textContent:'No scheduled days in this period.'}));
    rosterMore.hidden=selected.length<=rosterLimit;
  }
  function drawDaily() {
    if(!current()||!profileBounds||typeof taxDailyRevenue!=='function')return;
    const report=taxDailyRevenue(state.jobs,profileBounds);
    const days=report.days.slice().reverse();
    const total=days.reduce((sum,d)=>sum+d.billed,0);
    dailyTotal.textContent=formatCurrency(total/100)+' billed · '+days.length+' recorded days'+(report.undated?' · '+report.undated+' undated records require review':'');
    daily.replaceChildren();
    if(!days.length)daily.append(createElement('p',{textContent:'No dated call records in this period.'}));
    for(const d of days.slice(0,dailyLimit)) {
      const row=createElement('article',{className:'import-row profile-shift-row'}),head=createElement('div',{className:'accounting-row-head'});
      head.append(createElement('strong',{textContent:d.date}),createElement('strong',{className:'profile-revenue',textContent:formatCurrency(d.billed/100)}));
      row.append(head,createElement('small',{textContent:`${d.calls} calls · ${formatCurrency(d.paid/100)} marked paid · ${formatCurrency(d.outstanding/100)} outstanding`}));
      if(d.reviewCount||d.fallbackCount)row.append(createElement('small',{className:'profile-warning',textContent:[d.reviewCount&&`${d.reviewCount} for review`,d.fallbackCount&&`${d.fallbackCount} fallback dates`].filter(Boolean).join(' · ')}));
      daily.append(row);
    }
    dailyMore.hidden=days.length<=dailyLimit;
  }
  async function fetchRoster(){
    if(busy||!current())return;busy=true;refresh.disabled=true;
    try {const data=await api('schedule');if(!current())return;schedule=data;refresh.hidden=true;drawRoster();}
    catch {if(!current())return;schedule=null;roster.replaceChildren();rosterNext.textContent='';rosterStatus.textContent='Unable to verify schedule. Retry when connected.';refresh.hidden=false;rosterMore.hidden=true;}
    finally {busy=false;refresh.disabled=false;}
  }
  more.onclick=()=>{limit+=20;drawShifts();};rosterMore.onclick=()=>{rosterLimit+=20;drawRoster();};dailyMore.onclick=()=>{dailyLimit+=20;drawDaily();};refresh.onclick=fetchRoster;
  profileController={draw(reset){if(reset){limit=20;rosterLimit=20;dailyLimit=20;}drawShifts();drawRoster();drawDaily();},clock(result,clockOwner){if(clockOwner!==owner||!current())return;clock=result;clockFailed=!result;drawShifts();}};
  profileController.draw(false);fetchRoster();
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)fetchRoster();});
  if(location.hash)requestAnimationFrame(()=>document.getElementById(location.hash.slice(1))?.scrollIntoView({block:'start'}));
}
if(typeof module!=='undefined')module.exports={profileDate,profileShiftStats,profileRosterStats,profileSessionCurrent};
