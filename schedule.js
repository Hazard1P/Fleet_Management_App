// Shift dates and times are Vancouver wall-clock values, including on travelling devices.
function shiftDay(date,offset) {
  const day=new Date(date+'T12:00:00Z');
  day.setUTCDate(day.getUTCDate()+offset);
  return day.toISOString().slice(0,10);
}

function shiftEnd(s) {
  if (s.off || !s.end) return null;
  return (s.end<s.start ? shiftDay(s.date,1) : s.date)+'T'+s.end;
}

function shiftLength(start,end) {
  const minutes=value=>Number(value.slice(0,2))*60+Number(value.slice(3));
  const span=(minutes(end)-minutes(start)+1440)%1440;
  return Math.floor(span/60)+'h'+(span%60?' '+span%60+'m':'');
}

function updateSchedule(shifts,edit) {
  if (Array.isArray(edit.days)) {
    const dates=new Set(edit.days.map(s=>s.date));
    if (!dates.size || dates.size>62 || dates.size!==edit.days.length || edit.days.some(s=>s.days || s.remove))
      throw Error('Use 1–62 days with one line per date.');
    return edit.days.reduce(updateSchedule,shifts.filter(s=>!dates.has(s.date)));
  }
  const {date,start,end,note=''}=edit;
  if (typeof date!=='string' || !/^20\d\d-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || shiftDay(date,0)!==date) throw Error('Choose a valid date.');
  const next=shifts.filter(s=>s.date!==date);
  if (edit.remove===true) return next;
  if (typeof note!=='string' || note.length>240) throw Error('Keep notes under 241 characters.');
  const off=edit.off===true;
  const times=off?[]:end===null?[start]:[start,end];
  if (!times.every(v=>typeof v==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) || (!off && start===end))
    throw Error('Choose different start and end times.');
  const shift=off?{date,off:true}:{date,start,end};
  if (note.trim()) shift.note=note.trim();
  if (!off && next.some(s=>!s.off && (s.date<date ?
      shiftEnd(s)>date+'T'+start : shiftEnd(shift)>s.date+'T'+s.start)))
    throw Error('This overlaps another shift. Check the previous and next day.');
  return [...next,shift].sort((a,b)=>a.date.localeCompare(b.date));
}

function parseSchedule(text) {
  return text.trim().split(/\r?\n/).filter(line=>line.trim()).map(line=>{
    const [hours,...notes]=line.split('|');
    const [date,start,end,...extra]=hours.trim().toLowerCase().split(/\s+/);
    if (extra.length || (start==='off' && end)) throw Error('Check the start and end on '+date);
    const note=notes.join('|').trim();
    return start==='off'?{date,off:true,note}:{date,start,end:end==='open'?null:end,note};
  });
}

function shiftLabel(s) {
  if (s.off) return 'Day off';
  if (!s.end) return s.start+' – until slow';
  return s.start+' – '+s.end+(s.end<s.start?' (+1 day)':'')+' · '+shiftLength(s.start,s.end);
}

function fleetNow(instant=new Date()) {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',
    day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(instant);
  const p=Object.fromEntries(parts.map(v=>[v.type,v.value]));
  return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute;
}

function wireSchedule() {
  const panel=document.querySelector('#schedule');
  if (!panel || !account.user) return;
  panel.hidden=false;
  const agenda=wireAgenda();
  if (location.hash.startsWith('#schedule=')) {
    try {
      const text=decodeURIComponent(location.hash.slice(10));
      updateSchedule([],{days:parseSchedule(text)});
      panel.querySelector('#scheduleText').value=text;
      for (const section of panel.querySelectorAll('details')) section.open=true;
      history.replaceState(null,'',location.pathname+location.search+'#schedule');
      panel.querySelector('#scheduleText').scrollIntoView({block:'center'});
    } catch { panel.querySelector('#scheduleText').placeholder='Invalid link. Paste your schedule here.'; }
  }
  const form=panel.querySelector('form');
  const {day,start,end,kind,note}=form.elements;
  const message=panel.querySelector('output');
  const remove=panel.querySelector('#removeShift');
  const summary=panel.querySelector('#shiftNow');
  const week=panel.querySelector('#shiftWeek');
  const fields=form.querySelector('fieldset');
  let data,busy=false,dirty=false;
  day.value=fleetNow().slice(0,10);
  function preview() {
    start.disabled=start.parentElement.hidden=kind.value==='off';
    end.disabled=end.parentElement.hidden=kind.value!=='fixed';
    panel.querySelector('#shiftLength').textContent=kind.value==='off'?'No shift starts on this date.':
      kind.value==='open'?'Update the end time when released.':
      start.value && end.value && start.value!==end.value ?
      'Scheduled · '+shiftLabel({start:start.value,end:end.value}) : 'An earlier end time means the shift ends the next day.';
  }
  function status() {
    if (!data) return;
    const now=fleetNow(), today=now.slice(0,10);
    const shift=data.shifts.find(s=>!s.off && (s.end?shiftEnd(s)>now:s.date>=today));
    const off=data.shifts.some(s=>s.off && s.date===today);
    const active=shift && shift.date+'T'+shift.start<=now;
    const pending=data.shifts.find(s=>s.end===null && shiftDay(s.date,1)===today);
    summary.textContent=(off && !active?'Day off today · ':'')+(!shift?'No upcoming shifts':
      (active?(shift.end?'Scheduled now':'End unconfirmed'):'Next shift')+' · '+shift.date+' · '+
      shiftLabel(shift)+(shift.note?' · '+shift.note:''));
    if (pending) summary.textContent+=' · Previous shift end unconfirmed ('+pending.date+')';
  }
  function choose(date) {
    day.value=date;
    agenda(date,data.shifts);
    const selected=data.shifts.find(s=>s.date===date);
    kind.value=selected?.off?'off':selected?.end===null?'open':'fixed';
    note.value=selected?.note || '';
    start.value=selected?.start || '';
    end.value=selected?.end || '';
    remove.hidden=!selected;
    preview();
    dirty=false;
    message.textContent='';
    week.replaceChildren();
    for (let i=0;i<7;i++) {
      const d=shiftDay(date,i);
      const s=data.shifts.find(entry=>entry.date===d);
      const button=createElement('button',{type:'button',className:'secondary'});
      button.setAttribute('aria-pressed',String(date===d));
      button.append(new Date(d+'T12:00:00Z').toLocaleDateString('en-CA',{weekday:'short',day:'numeric',timeZone:'UTC'}),
        createElement('small',{textContent:s?.off?'Off':s?s.start:'—'}));
      button.title=s?shiftLabel(s):'No shift starting this day';
      button.onclick=()=>choose(d);
      week.append(button);
    }
  }
  async function sync(edit) {
    if (busy || (!edit && dirty)) return;
    busy=true;
    if (edit || !data) fields.disabled=true;
    panel.querySelector('#retrySchedule').disabled=true;
    try {
      const result=await api('schedule',edit);
      if (!edit && dirty) return;
      if (!data || result.version!==data.version || edit) {
        data=result;
        choose(edit?.days?.[0].date || day.value || fleetNow().slice(0,10));
        status();
      }
      if (edit?.days) panel.querySelector('#scheduleText').value='';
      if (edit) message.textContent=edit.days?'Schedule saved.':edit.remove?'Shift removed.':'Shift saved.';
    } catch(error) {
      if (error.status===409) {
        dirty=false;
        data=null;
        message.textContent='Schedule changed on another device. Reload the schedule before editing.';
      } else message.textContent='Schedule unavailable. Check your connection and retry.';
    } finally {
      fields.disabled=!data;
      panel.querySelector('#retrySchedule').disabled=false;
      panel.querySelector('#retrySchedule').hidden=!!data;
      busy=false;
    }
  }
  panel.querySelector('#retrySchedule').onclick=()=>sync();
  day.onchange=()=>{ if (day.value && day.validity.valid) choose(day.value); };
  form.oninput=()=>{preview();dirty=true;message.textContent='Unsaved changes';};
  form.onsubmit=e=>{
    e.preventDefault();
    const edit={date:day.value,start:start.value,end:kind.value==='open'?null:end.value,
      off:kind.value==='off',note:note.value,version:data.version};
    try { updateSchedule(data.shifts,edit); }
    catch(error) { message.textContent=error.message; return; }
    sync(edit);
  };
  panel.querySelector('#importDays').onclick=()=>{
    try {
      const days=parseSchedule(panel.querySelector('#scheduleText').value);
      const edit={days,version:data.version};
      updateSchedule(data.shifts,edit);
      const existing=days.filter(d=>data.shifts.some(s=>s.date===d.date)).map(d=>d.date);
      const warning=existing.length?'Replacing '+existing.join(', ')+'.':'Only listed dates will change.';
      const list=days.map(s=>s.date+' · '+shiftLabel(s)+(s.note?' · '+s.note:'')).join('\n');
      if (confirm('Save to '+account.user.email+'? '+warning+'\n\n'+list)) sync(edit);
    } catch(error) { message.textContent=error.message; }
  };
  remove.onclick=()=>{
    if (confirm('Remove your shift starting '+day.value+'?')) sync({date:day.value,remove:true,version:data.version});
  };
  panel.querySelector('#todayShift').onclick=()=>choose(fleetNow().slice(0,10));
  sync();
  setInterval(status,30000);
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) sync();});
}

if (typeof module!=='undefined') module.exports={fleetNow,updateSchedule,shiftEnd,shiftLength,parseSchedule};
