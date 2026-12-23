// Shift dates and times are Vancouver wall-clock values, including on travelling devices.
function shiftDay(date,offset) {
  const day=new Date(date+'T12:00:00Z');
  day.setUTCDate(day.getUTCDate()+offset);
  return day.toISOString().slice(0,10);
}

function shiftEnd(s) {
  return (s.end<s.start ? shiftDay(s.date,1) : s.date)+'T'+s.end;
}

function shiftLength(start,end) {
  const minutes=value=>Number(value.slice(0,2))*60+Number(value.slice(3));
  const span=(minutes(end)-minutes(start)+1440)%1440;
  return Math.floor(span/60)+'h'+(span%60?' '+span%60+'m':'');
}

function updateSchedule(shifts,edit) {
  const {date,start,end}=edit;
  if (typeof date!=='string' || !/^20\d\d-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || shiftDay(date,0)!==date) throw Error('Choose a valid date.');
  const next=shifts.filter(s=>s.date!==date);
  if (edit.remove===true) return next;
  if (![start,end].every(v=>typeof v==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) || start===end)
    throw Error('Choose different start and end times.');
  const shift={date,start,end};
  if (next.some(s=>s.date+'T'+s.start<shiftEnd(shift) && shiftEnd(s)>date+'T'+start))
    throw Error('This overlaps another shift. Check the previous and next day.');
  return [...next,shift].sort((a,b)=>a.date.localeCompare(b.date));
}

function fleetNow() {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',
    day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
  const p=Object.fromEntries(parts.map(v=>[v.type,v.value]));
  return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute;
}

function wireSchedule() {
  const panel=document.querySelector('#schedule');
  if (!panel || !account.user) return;
  panel.hidden=false;
  const form=panel.querySelector('form');
  const {day,start,end}=form.elements;
  const message=panel.querySelector('output');
  const remove=panel.querySelector('#removeShift');
  const summary=panel.querySelector('#shiftNow');
  const week=panel.querySelector('#shiftWeek');
  const fields=form.querySelector('fieldset');
  let data,busy=false,dirty=false;
  day.value=fleetNow().slice(0,10);
  const label=s=>s.start+' – '+s.end+(s.end<s.start?' (+1 day)':'')+' · '+shiftLength(s.start,s.end);
  function preview() {
    panel.querySelector('#shiftLength').textContent=start.value && end.value && start.value!==end.value ?
      'Scheduled · '+label({start:start.value,end:end.value}) : 'An earlier end time means the shift ends the next day.';
  }
  function status() {
    if (!data) return;
    const now=fleetNow();
    const shift=data.shifts.find(s=>shiftEnd(s)>now);
    summary.textContent=!shift?'No upcoming shifts':(shift.date+'T'+shift.start<=now?'On shift':'Next shift')+
      ' · '+shift.date+' · '+label(shift);
  }
  function choose(date) {
    day.value=date;
    const selected=data.shifts.find(s=>s.date===date);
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
        createElement('small',{textContent:s?s.start:'—'}));
      button.title=s?label(s):'No shift starting this day';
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
        choose(day.value || fleetNow().slice(0,10));
        status();
      }
      if (edit) message.textContent=edit.remove?'Shift removed.':'Shift saved.';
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
    const edit={date:day.value,start:start.value,end:end.value,version:data.version};
    try { updateSchedule(data.shifts,edit); }
    catch(error) { message.textContent=error.message; return; }
    sync(edit);
  };
  remove.onclick=()=>{
    if (confirm('Remove your shift starting '+day.value+'?')) sync({date:day.value,remove:true,version:data.version});
  };
  panel.querySelector('#todayShift').onclick=()=>choose(fleetNow().slice(0,10));
  sync();
  setInterval(status,30000);
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) sync();});
}

if (typeof module!=='undefined') module.exports={updateSchedule,shiftEnd,shiftLength};
