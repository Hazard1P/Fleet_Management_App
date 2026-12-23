// Keep Calendar consent separate from Gmail and calendar data out of persisted calls.
function calendarRow(event,first,after) {
  if (event.status==='cancelled' || !event.start || !event.end) return null;
  const allDay=!!event.start.date;
  const start=allDay?event.start.date+'T00:00':fleetNow(new Date(event.start.dateTime));
  const end=allDay?event.end.date+'T00:00':fleetNow(new Date(event.end.dateTime));
  if (start>=after+'T00:00' || end<=first+'T00:00') return null;
  const lastDay=allDay?shiftDay(event.end.date,-1):end.slice(0,10);
  const span=allDay?'All day':start.slice(11)+' – '+end.slice(11);
  return {start,title:event.summary || 'Busy',detail:span+(lastDay!==start.slice(0,10)?' · ends '+lastDay:'')};
}

async function calendarWeek(first,request) {
  const after=shiftDay(first,7);
  // Pad UTC bounds and filter in Vancouver time, including events already underway.
  const params=new URLSearchParams({timeMin:first+'T00:00:00Z',timeMax:shiftDay(after,1)+'T00:00:00Z',
    singleEvents:'true',orderBy:'startTime',timeZone:'America/Vancouver',maxResults:'250',
    fields:'nextPageToken,items(summary,start,end,status)'});
  const rows=[];
  while (true) {
    const page=await request('https://www.googleapis.com/calendar/v3/calendars/primary/events?'+params);
    for (const event of page.items || []) {
      const row=calendarRow(event,first,after);
      if (row) rows.push(row);
    }
    if (!page.nextPageToken) return rows;
    params.set('pageToken',page.nextPageToken);
  }
}

function wireAgenda() {
  const list=document.querySelector('#agendaRows');
  const connect=document.querySelector('#calendarConnect');
  const hide=document.querySelector('#calendarHide');
  const info=document.querySelector('#calendarStatus');
  let date,shifts=[],events=[],token='',generation=0;
  function draw() {
    const rows=shifts.filter(s=>s.date>=date && s.date<shiftDay(date,7)).map(s=>({
      start:s.date+'T'+(s.start || '00:00'),title:s.off?'Day off':'Shift',
      detail:(s.off?'':shiftLabel(s))+(s.note?' · '+s.note:''),work:true
    }));
    list.replaceChildren();
    for (const row of rows.concat(events).sort((a,b)=>a.start.localeCompare(b.start))) {
      const item=createElement('div',{className:row.work?'work':'event'});
      item.append(createElement('small',{textContent:row.start.slice(0,10)+(row.work?' · Fleet':' · Google Calendar')}),
        createElement('strong',{textContent:row.title}),createElement('span',{textContent:row.detail}));
      list.append(item);
    }
    if (!list.children.length) list.textContent='No entries for this week.';
  }
  function clear(message) {
    generation++;
    token='';
    events=[];
    hide.hidden=true;
    connect.disabled=false;
    connect.textContent='Connect Google Calendar';
    info.textContent=message;
    draw();
  }
  async function load(access,verify=false) {
    const current=++generation;
    const request=async url=>{
      const response=await fetch(url,{headers:{Authorization:'Bearer '+access},cache:'no-store'});
      if (!response.ok) throw Error(String(response.status));
      return response.json();
    };
    info.textContent='Reading calendar…';
    connect.disabled=true;
    try {
      if (verify) {
        const user=await request('https://openidconnect.googleapis.com/v1/userinfo');
        if (current!==generation) return;
        if (user.sub!==account.user.owner) return clear('Choose the same Google account as Fleet Management.');
        token=access;
      }
      const rows=await calendarWeek(date,request);
      if (current!==generation) return;
      events=rows;
      hide.hidden=false;
      connect.textContent='Refresh calendar';
      connect.disabled=false;
      info.textContent='Primary calendar · Vancouver time · Read only';
      draw();
    } catch(error) {
      if (current===generation) clear(error.message==='403'?'Check Calendar API setup and grant read access.':'Could not load Google Calendar. Reconnect to retry.');
    }
  }
  hide.onclick=()=>clear('Calendar events hidden. Shifts are unchanged.');
  connect.onclick=()=>{
    if (token) return load(token);
    if (!window.google?.accounts?.oauth2 || !date) return clear('Wait for Google and your schedule to load, then retry.');
    const failed=()=>clear('Calendar connection cancelled or unavailable. Try again.');
    try {
      google.accounts.oauth2.initTokenClient({client_id:account.clientId,hint:account.user.email,
        scope:'openid https://www.googleapis.com/auth/calendar.events.readonly',include_granted_scopes:false,
        callback:r=>r.access_token?load(r.access_token,true):failed(),error_callback:failed}).requestAccessToken();
    } catch { failed(); }
  };
  document.addEventListener('visibilitychange',()=>{if (!document.hidden && token) load(token);});
  return (day,entries)=>{
    const changed=date!==day;
    date=day;
    shifts=entries;
    if (changed) events=[];
    document.querySelector('#agenda h3').textContent='Weekly agenda · '+date;
    draw();
    if (changed && token) load(token);
  };
}
