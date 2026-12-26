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

const calendarScope='https://www.googleapis.com/auth/calendar.events.readonly';

function calendarFailure(status,body,identity=false) {
  const error=body?.error;
  const reasons=[...(error?.errors || []),...(error?.details || [])].map(item=>item?.reason || item?.error);
  if (status===401) return 'Google access expired. Connect Google Calendar again.';
  if (status===429 || reasons.some(r=>['rateLimitExceeded','userRateLimitExceeded','quotaExceeded','dailyLimitExceeded','RATE_LIMIT_EXCEEDED'].includes(r)))
    return 'Google request limit reached. Wait and retry later.';
  if (identity) return 'Google could not verify your account. Reconnect with the same account you use for Fleet Management.';
  if (reasons.includes('SERVICE_DISABLED') || reasons.includes('accessNotConfigured'))
    return 'Google Calendar API is disabled. Enable it in the Google Cloud project that owns the Fleet OAuth client. Wait a few minutes and reconnect.';
  if (reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || reasons.includes('insufficientPermissions'))
    return 'Calendar read access is missing. Reconnect and allow Google Calendar event access.';
  if (reasons.includes('domainPolicy') || reasons.includes('admin_policy_enforced'))
    return 'Your organization restricts Calendar access. Ask your Google Workspace administrator to allow the Fleet app.';
  if (status===403) return 'Google Calendar denied access (403). Check Calendar availability for this account and your Google Workspace app policy.';
  return 'Could not load Google Calendar. Reconnect to retry.';
}

function wireAgenda() {
  const list=document.querySelector('#agendaRows');
  const connect=document.querySelector('#calendarConnect');
  const hide=document.querySelector('#calendarHide');
  const info=document.querySelector('#calendarStatus');
  const help=document.querySelector('#calendarHelp');
  const project=account.clientId.match(/^(\d+)-/)?.[1];
  if (project) for (const link of help.querySelectorAll('a')) link.search='?project='+project;
  let retryConsent=false;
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
  function clear(message,failed=true) {
    help.open=failed;
    retryConsent=failed;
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
      if (!response.ok) {
        const body=await response.json().catch(()=>null);
        const message=calendarFailure(response.status,body,url.startsWith('https://openidconnect.googleapis.com/'));
        throw Object.assign(Error('Google request failed'),{calendarMessage:message});
      }
      return response.json();
    };
    info.textContent='Reading calendar…';
    connect.disabled=true;
    try {
      if(typeof verifyFleetSession==='function')await verifyFleetSession();
      if(account.lock||account.blocked)throw Error('Fleet account is inactive.');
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
      help.open=false;
      retryConsent=false;
      info.textContent='Primary calendar · Vancouver time · Read only';
      draw();
    } catch(error) {
      if (current===generation) clear(error.calendarMessage || 'Could not load Google Calendar. Reconnect to retry.');
    }
  }
  hide.onclick=()=>clear('Calendar events hidden. Shifts are unchanged.',false);
  connect.onclick=()=>{
    if (token) return load(token);
    if (!window.google?.accounts?.oauth2 || !date) return clear('Wait for Google and your schedule to load, then retry.');
    const failed=()=>clear('Calendar connection cancelled or unavailable. Try again.');
    try {
      google.accounts.oauth2.initTokenClient({client_id:account.clientId,hint:account.user.email,
        scope:'openid '+calendarScope,include_granted_scopes:false,
        callback:r=>{
          if (r.error==='admin_policy_enforced') return clear(calendarFailure(403,{error:{errors:[r]}}));
          if (r.error==='access_denied' || (r.scope && !r.scope.split(' ').some(scope=>[calendarScope,'https://www.googleapis.com/auth/calendar.readonly','https://www.googleapis.com/auth/calendar.events','https://www.googleapis.com/auth/calendar'].includes(scope))))
            return clear('Calendar read access was not granted. Reconnect and allow Google Calendar event access.');
          if (!r.access_token) return failed();
          load(r.access_token,true);
        },error_callback:failed}).requestAccessToken(retryConsent?{prompt:'consent'}:{});
    } catch { failed(); }
  };
  document.addEventListener('visibilitychange',()=>{if (!document.hidden && token) load(token);});
  return (day,entries)=>{
    const changed=date!==day;
    date=day;
    shifts=entries;
    if (changed) events=[];
    document.querySelector('#agenda > summary').textContent='Weekly agenda · '+date;
    draw();
    if (changed && token) load(token);
  };
}
