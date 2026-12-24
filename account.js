// Account mode keeps call data in memory and uses a server-only session cookie.
const account = {user:null, clientId:'', revision:0, base:new Map(), busy:false, blocked:false};
function accountStatus(text) {
  document.querySelector('#accountStatus').textContent = text;
  const activity=document.querySelector('#callActivity');
  if (activity) activity.textContent=text;
}

function watchCalls() {
  const flush=()=>{
    if (!pendingCalls().length) return;
    clearTimeout(account.timer);
    if (account.inFlight) {
      account.inFlight.then(()=>{ if (pendingCalls().length) syncCalls(); });
    } else syncCalls();
  };
  const resume=async()=>{
    if (document.hidden || account.resuming) return;
    account.resuming=true;
    try {
      if (typeof tick==='function' && document.querySelector('#clock, #heroTime')) tick();
      // The outstanding request may predate the entire time spent away.
      if (account.inFlight) await account.inFlight;
      await syncCalls();
      if (!document.hidden) account.refreshMailbox?.();
    } finally { account.resuming=false; }
  };
  document.addEventListener('visibilitychange',()=>document.hidden ? flush() : resume());
  window.addEventListener('pagehide',flush);
  window.addEventListener('online',resume);
  window.addEventListener('offline',()=>{
    if (!account.blocked) accountStatus('Offline · Keep open to sync when connected');
  });
  setInterval(()=>{
    if (document.hidden || account.resuming || navigator.onLine===false) return;
    if (state.jobs.some(job=>callGroup(job)==='Active') || pendingCalls().length || Date.now()-account.lastCheck>=10000) syncCalls();
  },5000);
}

async function api(path, data) {
  const headers = {};
  if (account.user) headers['X-Fleet-Account'] = account.user.owner;
  if (data) headers['Content-Type'] = 'application/json';
  const body=data ? JSON.stringify(data) : undefined;
  // Keep small call edits alive during Android app switches. Larger batches use normal fetch.
  const keepalive=Boolean(body && path.startsWith('calls?') && new Blob([body]).size<60000);
  const response = await fetch('/api/' + path, {
    method:data ? 'POST' : 'GET', headers, body, keepalive, cache:'no-store',
  });
  if (!response.ok) {
    const error = new Error('Request failed');
    error.status = response.status;
    error.reason = (await response.json().catch(()=>null))?.error;
    throw error;
  }
  return response.json();
}

function pendingCalls() {
  const changes = [];
  for (const call of state.jobs) {
    const base = account.base.get(call.id);
    if (JSON.stringify(call) !== base?.text)
      changes.push({call, version:base?.version || 0});
  }
  return changes;
}

function replaceCalls(records) {
  const current = new Map(state.jobs.map(call => [call.id,call]));
  for (const {call} of records) current.set(call.id,call);
  state.jobs = [...current.values()].sort((a,b) => b.received - a.received);
  if (!followIncomingCall()) selectCall(state.invoiceJobId || state.jobs[0]?.id);
  renderJobSelect();
  renderInvoice();
  renderJobs();
  renderSnapshot();
}

function queueSync() {
  if (!account.user) return;
  if (!account.blocked && pendingCalls().length) accountStatus('Saving calls…');
  clearTimeout(account.timer);
  account.timer = setTimeout(syncCalls,350);
}

function syncCalls() {
  if (!account.inFlight) account.inFlight=syncBatch().finally(()=>{ account.inFlight=null; });
  return account.inFlight;
}

async function syncBatch() {
  if (!account.user || account.busy || account.blocked) return;
  account.busy = true;
  account.lastCheck=Date.now();
  const changes = pendingCalls().slice(0,50);
  const sent = new Map(changes.map(({call}) => [call.id,JSON.stringify(call)]));
  try {
    const result = await api('calls?since=' + account.revision, changes.length ? {changes} : null);
    const remote = [];
    const current = new Map(state.jobs.map(call => [call.id,call]));
    for (const {call,version} of result.changes) {
      call.draft ||= {};
      const text = JSON.stringify(call);
      const previous = account.base.get(call.id)?.text;
      const here = JSON.stringify(current.get(call.id));
      // Preserve edits typed while saving. A competing edit will get a 409 on the next write.
      if (!sent.has(call.id) && here !== text) {
        if (here !== previous) continue;
        remote.push({call,version});
      }
      account.base.set(call.id,{version,text});
    }
    account.revision = result.revision;
    if (remote.length) replaceCalls(remote);
    const pending = pendingCalls().length;
    accountStatus(pending ? 'Saving calls…' : 'Calls synced · ' + new Date().toLocaleTimeString());
    if (pending) queueSync();
    else account.historySaved?.();
  } catch (error) {
    if (error.status === 409) {
      account.blocked = true;
      document.querySelector('#resolve').hidden = false;
      accountStatus('Another device changed a call. Resolve the conflict before leaving.');
    } else if (error.status === 401) {
      if (!pendingCalls().length) location.reload();
      else accountStatus('Session ended. Sign in to the same account in a new tab to resume saving.');
    } else accountStatus('Sync unavailable. Keep this page open while retrying.');
  } finally { account.busy = false; }
}

function loginFailure(error) {
  const messages = {
    ORIGIN_MISMATCH: 'Site address mismatch. Set APP_ORIGIN in Vercel to ' + location.origin + ' and redeploy.',
    ACCOUNT_NOT_ALLOWED: 'This Google email is missing from FLEET_ALLOWED_EMAILS. Ask the administrator to add it and redeploy.',
    UNVERIFIED_EMAIL: 'Choose a Google account with a verified email address.',
    GOOGLE_TOKEN: 'Google sign-in could not be verified. Retry sign-in and check the OAuth web client ID.',
    INVALID_REQUEST: 'Sign-in request incomplete. Reload the page and try again.',
    DB_CA_INVALID: 'The database CA certificate is invalid or expired. Check PG_CA_CERT in Vercel.',
    DATA_KEY_REQUIRED: 'Configure FLEET_DATA_KEY in Vercel before using encrypted storage.',
    DATA_VERIFY_FAILED: 'Unable to authenticate stored data. Check the original encryption key.',
    DATA_MIGRATION_REQUIRED: 'An administrator must encrypt existing database records before loading calls.',
    DB_URL_REQUIRED: 'Set DATABASE_URL in Vercel Production.',
    DB_URL_INVALID: 'Use the full PostgreSQL URI without quotes, query parameters or fragments in DATABASE_URL.',
    APP_ORIGIN_INVALID: 'Set APP_ORIGIN to the HTTPS site address.',
    ALLOWED_EMAILS_REQUIRED: 'Set FLEET_ALLOWED_EMAILS to the approved Google email addresses.',
    GOOGLE_CLIENT_ID_REQUIRED: 'Check GOOGLE_CLIENT_ID in Vercel Production.',
    SERVER_CONFIG: 'Check the production origin, database URL and approved emails in Vercel.',
    DB_AUTH: 'Supabase rejected the database login. Check the fleet_app username and password in DATABASE_URL.',
    DB_POOLER_USER: 'Check the Supabase pooler host and fleet_app.PROJECT_REF username in DATABASE_URL.',
    DB_CAPACITY: 'Supabase is out of available connections. Check the pooler and retry.',
    DB_UNREACHABLE: 'Supabase connection failed. Check the project status, pooler host and port.',
    DB_HOST: 'Database host unavailable. Check the Supabase pooler address in DATABASE_URL.',
    DB_SCHEMA: 'Supabase tables are missing. Check the project and fleet_private schema.',
    DB_PERMISSIONS: 'Check the fleet_app permissions on the Supabase session and call tables.',
    DB_TLS_HOSTNAME: 'The certificate does not match the database hostname. Copy the exact pooler host from Supabase Connect.',
    DB_TLS_EXPIRED: 'The database certificate chain has expired. Check the endpoint and Supabase certificate renewal.',
    DB_TLS_NOT_YET_VALID: 'The database certificate is not yet valid. Check the server clock and Supabase endpoint.',
    DB_TLS_ISSUER: 'The database certificate issuer is untrusted. Check /api/health for the active trust source and build.',
    DB_TLS: 'Database certificate verification failed. Check the pooler host and trusted CA.',
    SERVER_ERROR: 'Server error. Check /api/health and the Vercel Function logs.',
  };
  return messages[error.reason] || (error.status ? 'Sign-in failed (HTTP ' + error.status + '). Check the deployment logs.' :
    'Unable to reach the sign-in service. Check your connection and retry.');
}

async function startWorkspace() {
  const main = document.querySelector('main');
  const panel = document.createElement('section');
  panel.className = 'account';
  panel.innerHTML = '<strong id="identity"></strong><span role="status" id="accountStatus"></span><div id="googleLogin"></div><button hidden id="resolve">Review conflict</button><button hidden id="logout">Sign out</button>';
  const signIn = document.querySelector('#signIn');
  if (signIn) signIn.append(panel);
  else main.before(panel);
  main.hidden = true;
  try {
    const session = await api('session');
    account.clientId = session.clientId;
    account.user = session.user;
  } catch (error) {
    if (error.status !== 404 && location.protocol !== 'file:') {
      accountStatus(error.reason ? loginFailure(error) : 'Cannot reach the account server. Reload to retry.');
      return;
    }
  }
  if (!account.clientId && location.protocol!=='file:' && !['localhost','127.0.0.1','[::1]'].includes(location.hostname)) {
    accountStatus('Account service unavailable. Check the site configuration and reconnect.');
    return;
  }
  if (!account.clientId) account.user = null;
  if (account.clientId) {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.onerror = () => accountStatus('Google sign-in unavailable. Check connectivity.');
    if (!account.user) {
      accountStatus('Sign in to open your private calls.');
      const label=document.createElement('label');
      const remember=Object.assign(document.createElement('input'),{type:'checkbox',checked:true});
      label.append(remember,' Stay signed in for 30 days on this device');
      panel.append(label);
      script.onload = () => {
        google.accounts.id.initialize({client_id:account.clientId, callback:async ({credential}) => {
          try {
            await api('login',{credential,remember:remember.checked});
            location.reload();
          } catch (error) { accountStatus(loginFailure(error)); }
        }});
        google.accounts.id.renderButton(document.querySelector('#googleLogin'),{theme:'outline',size:'large'});
      };
      document.head.append(script);
      return;
    }
    document.head.append(script);
    document.querySelector('#identity').textContent = account.user.email;
    const logout = document.querySelector('#logout');
    logout.hidden = false;
    logout.onclick = async () => {
      if (typeof photoUploads !== "undefined" && photoUploads.size) return accountStatus("Wait for photos to finish saving before signing out.");
      if (pendingCalls().length) return accountStatus('Wait for calls to sync before signing out.');
      try {
        await api('logout',{});
        sessionStorage.removeItem('operatorCall');
        window.google?.accounts.id?.disableAutoSelect();
        localStorage.setItem('fleetLogout',String(Date.now()));
        location.reload();
      } catch { accountStatus('Sign out failed. Try again.'); }
    };
    window.addEventListener('storage', e => {
      if (e.key === 'fleetLogout' && !pendingCalls().length) location.reload();
    });
    window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
    window.addEventListener('beforeunload', e => {
      if (pendingCalls().length) { e.preventDefault(); e.returnValue = true; }
    });
    document.querySelector('#resolve').onclick = async () => {
      try {
        const result = await api('calls');
        const local = new Map(pendingCalls().map(item => [item.call.id,item]));
        for (const {call,version} of result.changes) {
          const item = local.get(call.id);
          if (!item || version === item.version) continue;
          const useServer = confirm('Call ' + call.id + ' changed elsewhere. Load the server copy and discard your edits?');
          if (!useServer && !confirm('Overwrite the other device’s changes to ' + call.id + ' with this tab’s copy?')) return;
          call.draft ||= {};
          account.base.set(call.id,{version,text:JSON.stringify(call)});
          if (useServer) replaceCalls([{call}]);
        }
        account.blocked = false;
        document.querySelector('#resolve').hidden = true;
        syncCalls();
      } catch { accountStatus('Unable to fetch changes. Retry conflict review.'); }
    };
    try {
      const result = await api('calls');
      account.revision = result.revision;
      state.jobs = result.changes.map(({call,version}) => {
        call.draft ||= {};
        account.base.set(call.id,{version,text:JSON.stringify(call)});
        return call;
      }).sort((a,b) => b.received - a.received);
      state.invoiceJobId = state.jobs[0]?.id || null;
    } catch (error) { accountStatus(error.reason ? loginFailure(error) : 'Could not load calls. Reload to retry.'); return; }
    // Native navigation can otherwise interrupt the debounced save after editing a call.
    document.addEventListener('click',async event=>{
      const link=event.target.closest('a[href]');
      if (!link || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey ||
          event.shiftKey || event.altKey || link.target || link.hasAttribute('download')) return;
      const url=new URL(link.href);
      if (url.origin!==location.origin || (url.pathname===location.pathname && url.search===location.search)) return;
      if (!pendingCalls().length) return;
      event.preventDefault();
      const destination=link.href;
      account.destination=destination;
      if (account.inFlight) await account.inFlight;
      while (account.destination===destination && !account.blocked && pendingCalls().length) {
        const before=pendingCalls().length;
        await syncCalls();
        if (pendingCalls().length>=before) return;
      }
      if (account.destination===destination && !account.blocked && !pendingCalls().length) location.assign(destination);
    });
    account.lastCheck=Date.now();
    watchCalls();
    accountStatus('Calls loaded');
  } else accountStatus('Local mode · Google sign-in is not configured.');
  if (signIn) document.querySelector('#driverAccount').prepend(panel);
  main.hidden = false;
  init();
  if (typeof wireTimeclock==='function') wireTimeclock();
  if (typeof wireSchedule==='function') wireSchedule();
  if (typeof wireCallMail === "function") account.callInbox = wireCallMail();
  if (account.user) {
    const activity=document.querySelector('#syncActivity');
    if (activity) activity.hidden=false;
    wireOperatorTools();
    backgroundSettings();
  }
  if (document.querySelector('#mail')) wireMail();
  if (account.user && document.querySelector('#history')) wireHistory();
}
document.addEventListener('DOMContentLoaded',startWorkspace);

async function backgroundSettings() {
  const panel = document.createElement('details');
  panel.className = 'background-mail';
  document.querySelector('.account').after(panel);
  const title = createElement('summary',{textContent:'Background Gmail sync'});
  const indicator=document.querySelector('#gmailActivity');
  function showMailbox(label) {
    title.textContent='Background Gmail sync · '+label;
    if (indicator) indicator.textContent='Gmail · '+label;
  }
  if (indicator) indicator.onclick=()=>{
    panel.open=true;
    title.focus();
    panel.scrollIntoView({block:'center'});
  };
  const note = createElement('p',{textContent:'Gmail read access fills call history, shows related emails and imports calls while the app is closed, even after sign-out. Disconnect here to stop imports and remove stored access.'});
  const connect = createElement('button',{textContent:'Enable background sync'});
  const stop = createElement('button',{textContent:'Disconnect background sync',className:'secondary'});
  panel.append(title,note,connect,stop);
  const messages = {
    session:'The authorization session expired. Open the production app in one Chrome tab, sign in and reconnect in that tab within 10 minutes.',
    denied:'Google declined access. Check the Google Auth Platform test users and approve Gmail read access.',
    account:'The Gmail address did not match. Choose ' + account.user.email + ' in Google.',
    client:'Google rejected the OAuth client. In Vercel Production, check GOOGLE_CLIENT_SECRET belongs to the same web client as GOOGLE_CLIENT_ID and redeploy.',
    redirect:'Add the exact callback address to the Google web client · ' + location.origin + '/api/gmail-callback',
    api:'Enable the Gmail API in the Google Cloud project that owns your OAuth client.',
    scope:'Google did not grant gmail.readonly. Allow Gmail read access when connecting.',
    forbidden:'Gmail refused the request. Check Workspace access policies and Gmail API quotas.',
    offline:'Google did not issue offline access. Reconnect and approve access using the signed-in account.',
    grant:'Google rejected the authorization code. Start again with a fresh connection.',
    schema:'Run background.sql in Supabase to create the mailbox table.',
    permissions:'Reapply background.sql to grant fleet_app access to mailbox storage.',
    storage:'Could not save the Gmail authorization. Check Supabase connectivity and Vercel logs.',
    temporary:'Google could not be reached. Retry the connection in a moment.',
    setup:'Check Vercel Production settings before connecting.',
  };
  const outcome = new URLSearchParams(location.search).get('gmail');
  if (outcome) {
    panel.open = true;
    history.replaceState(null,'',location.pathname);
    if (outcome!=='connected') note.textContent = Object.hasOwn(messages,outcome) ? messages[outcome] : messages.temporary;
  }
  const defaultNote = note.textContent;
  const guidance = {
    POSTGRES_REQUIRED:'Connect the hosted PostgreSQL database using DATABASE_URL.',
    GOOGLE_SECRET_REQUIRED:'Add GOOGLE_CLIENT_SECRET from the Google web OAuth client.',
    CRON_SECRET_REQUIRED:'Add CRON_SECRET from the Supabase schedule.sql result.',
    CRON_SECRET_SHORT:'CRON_SECRET is too short. Copy the complete Supabase fleet_cron secret.',
    EMAILS_REQUIRED:'Set FLEET_ALLOWED_EMAILS to the approved operator addresses.',
    HTTPS_REQUIRED:'Set APP_ORIGIN to the HTTPS production address.',
  };
  const scan = typeof scanOnOpen === 'function' && scanOnOpen(panel);
  let busy = false, waitingSince = Date.now();
  async function update(action) {
    if (busy) return;
    busy = true;
    connect.disabled = stop.disabled = true;
    try {
      const result = await api('background',action ? {action} : undefined);
      if (result.url) return location.assign(result.url);
      const {enabled,status} = result;
      const ready = enabled && status && status.issue!=='reconnect';
      account.callInbox?.background(Boolean(ready));
      account.dispatchInbox?.(Boolean(ready));
      if (scan && !ready) scan.stop();
      stop.hidden = !status;
      connect.hidden = !enabled || Boolean(status && status.issue!=='reconnect');
      const last = status?.checked_at && new Date(status.checked_at);
      if (!status) waitingSince = Date.now();
      const stale = status && !status.issue && Date.now()-(last?.getTime() || waitingSince)>5*60000;
      if (scan && ready && !document.hidden) scan.start(false,status.historyDone && !stale);
      const label = !enabled ? 'Setup required' : !status ? 'Off' :
        status.issue==='reconnect' ? 'Reconnect Gmail' : status.issue ? 'Retry pending' :
        stale ? 'Check scheduler' : !last ? 'Waiting for first check' : status.historyDone===false ? 'Importing older calls' : 'Last checked ' + last.toLocaleString();
      showMailbox(label);
      const steps = (result.setup || []).map(code=>guidance[code]).filter(Boolean);
      const hint = stale ? 'No successful scheduled check in five minutes. Verify fleet-gmail-minute in Supabase Cron and look for HTTP 200 on /api/mail-sync in Vercel. For 403, check CRON_SECRET against Supabase Vault.' :
        status?.issue==='reconnect' ? 'Google authorization expired or was revoked. Reconnect to resume imports.' :
        status?.issue==='retry' ? 'A temporary error interrupted sync. The scheduler will retry automatically.' :
        Object.hasOwn(messages,status?.issue) ? messages[status.issue] : defaultNote;
      note.textContent = enabled ? (outcome && outcome!=='connected' ? defaultNote : hint) : steps.length ?
        'Vercel Production • ' + steps.join(' ') + ' Save and redeploy.' :
        'Check GOOGLE_CLIENT_SECRET and CRON_SECRET in Vercel Production and redeploy.';
    } catch (error) {
      showMailbox('Check server setup');
      note.textContent = error.reason==='DB_SCHEMA' ? 'Run background.sql in Supabase SQL Editor to create mailbox storage.' :
        'Unable to check mailbox storage. Refresh the page and check Vercel logs if this continues.';
      connect.hidden = stop.hidden = true;
    } finally { busy = false; connect.disabled = stop.disabled = false; }
  }
  connect.onclick = ()=>{
    if (pendingCalls().length) return accountStatus('Wait until calls finish saving before connecting Gmail.');
    if (confirm('Allow read-only background imports from ' + account.user.email + ' until disconnected?')) update('connect');
  };
  stop.onclick = ()=>update('disconnect');
  account.refreshMailbox=()=>update();
  await update();
  setInterval(()=>{ if (!document.hidden) update(); },60000);
}

function wireOperatorTools() {
  const launch=document.createElement('button');
  launch.id='geminiBubble';
  launch.type='button';
  launch.title='Gemini help';
  launch.setAttribute('aria-label',launch.title);
  launch.setAttribute('aria-haspopup','dialog');
  launch.setAttribute('aria-controls','operatorHelp');
  launch.innerHTML='<svg width="30" height="30" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true"><path d="M14 3Q15 15 27 17Q15 18 14 31Q12 19 1 17Q12 15 14 3M25 0Q26 6 32 7Q26 8 25 14Q24 8 18 7Q24 6 25 0"/></svg>';
  const dialog=document.createElement('dialog');
  dialog.id='operatorHelp';
  dialog.setAttribute('aria-labelledby','helpTitle');
  dialog.innerHTML=`<div class="helpHead"><div><small>TONKS · OPERATOR GUIDE</small><h2 id="helpTitle">Gemini help</h2></div>
    <button type="button" aria-label="Close help">×</button></div>
    <section class="helpTopics"><h3></h3>
      <button type="button" id="vehicleTips" aria-pressed="false">Vehicle troubleshooting</button>
      <small id="vehicleWarning" hidden>Check only when safely parked. For smoke, fire, fuel leaks or suspected EV battery damage, move away and call 911 from safety.</small>
      <input type="search" aria-label="Search all guides" placeholder="Search all guides" autocomplete="off">
      <div></div></section>
    <div id="helpChat" role="log" aria-label="Recent conversation"></div>
    <button type="button" id="clearChat" hidden>Clear chat</button>
    <form><label for="helpQuestion">Ask about Fleet or a vehicle</label>
      <textarea id="helpQuestion" required maxlength="800" rows="2" placeholder="How do I check my standby time?" aria-describedby="helpPrivacy"></textarea>
      <small id="helpPrivacy">Google receives your question and up to three previous exchanges. Leave out personal, call and payment details.</small>
      <button>Ask Gemini</button></form>
    <div role="status" tabindex="-1" hidden></div>
    <small>Use while parked. AI can make mistakes. Verify vehicle advice with the owner’s manual or a qualified technician.</small>`;
  document.body.append(dialog);
  const topics=dialog.querySelector('.helpTopics div');
  const answer=dialog.querySelector('[role=status]');
  const submit=dialog.querySelector('form button');
  const field=dialog.querySelector('textarea');
  const screens={
    home:['Home','clock','missing','shift'],call:['My call','change','missing','time'],
    photos:['Photos','photos','change','mail'],billing:['Charges','charges','time','invoice'],
    invoice:['Invoice','invoice','charges','shift'],shift:['Shift','shift','clock','invoice'],
    mail:['Messages','mail','change','missing'],calls:['History','history','missing','invoice'],
    statistics:['Statistics','revenue','history','shift']
  };
  const search=dialog.querySelector('input');
  const chat=dialog.querySelector('#helpChat');
  const clear=dialog.querySelector('#clearChat');
  const history=[];
  clear.onclick=()=>{
    history.length=0;
    chat.replaceChildren();
    answer.hidden=clear.hidden=true;
    answer.textContent=field.value='';
    search.oninput();
    field.focus();
  };
  const vehicleTips=dialog.querySelector('#vehicleTips');
  const warning=dialog.querySelector('#vehicleWarning');
  vehicleTips.onclick=()=>{
    warning.hidden=!warning.hidden;
    vehicleTips.setAttribute('aria-pressed',String(!warning.hidden));
    vehicleTips.textContent=warning.hidden?'Vehicle troubleshooting':'Back to app guides';
    search.value='';
    search.placeholder=warning.hidden?'Search all guides':'Search vehicle symptoms';
    search.oninput();
  };
  let lastScreen;
  launch.onclick=()=>{
    const screen=document.querySelector('.workspace')?.dataset.screen ||
      (document.body.matches('.office') ? (location.hash==='#mail'?'mail':'calls') :
       document.body.matches('.statistics')?'statistics':'home');
    if (screen!==lastScreen) {
      lastScreen=screen;
      const [name,...keys]=screens[screen] || screens.home;

      search.value='';
      search.oninput=()=>{
        topics.replaceChildren();
        const query=search.value.trim().toLowerCase();
        const vehicle=!warning.hidden;
        dialog.querySelector('.helpTopics h3').textContent=vehicle?'Vehicle troubleshooting':name+' · Quick answers';
        if (!history.length) field.placeholder=vehicle?'Example: 2019 Civic clicks but won’t start':'How do I check my standby time?';
        const matches=query ? Object.keys(vehicle?vehicleGuide:operatorGuide).filter(key=>{
          const guide=operatorGuide[key].join(' ').toLowerCase();
          return query.split(/\s+/).every(term=>guide.includes(term));
        }) : vehicle ? Object.keys(vehicleGuide) : keys;
        if (!matches.length) topics.textContent='No guide found. Try another word or ask Gemini below.';
        for (const key of matches) {
          const [title,steps]=operatorGuide[key];
          const detail=document.createElement('details');
          detail.name='operatorTips';
          const summary=document.createElement('summary');
          summary.textContent=title;
          const text=document.createElement('p');
          text.textContent=steps;
          detail.append(summary,text);
          topics.append(detail);
        }
      };
      search.oninput();
    }
    dialog.showModal();
  };
  dialog.querySelector('button').onclick=()=>dialog.close();
  dialog.querySelector('form').onsubmit=async event=>{
    event.preventDefault();
    const question=field.value.trim();
    if (!question || submit.disabled) return;
    clear.disabled=submit.disabled=true;
    field.readOnly=true;
    answer.hidden=false;
    answer.textContent='Asking Gemini…';
    try {
      const result=await api('help',{question,history});
      history.push({question,answer:result.answer.slice(0,4000)});
      if (history.length>3) {
        history.shift();
        chat.firstElementChild.remove();
      }
      const turn=document.createElement('div');
      for (const [speaker,text] of [['You',question],['Gemini',result.answer]]) {
        const line=document.createElement('p');
        const name=document.createElement('strong');
        name.textContent=speaker;
        line.append(name,text);
        turn.append(line);
      }
      chat.append(turn);
      clear.hidden=false;
      answer.hidden=true;
      field.value='';
      field.placeholder='Ask a follow-up…';
    }
    catch (error) {
      answer.textContent=error.reason==='HELP_CONFIG' ? 'Gemini is not configured. Use Quick answers above or contact your administrator.' :
        error.status===429 ? 'Request limit reached. Try again in a minute.' :
        'Gemini is unavailable. Try Quick answers above or check your connection and sign-in.';
    } finally {
      clear.disabled=submit.disabled=false;
      field.readOnly=false;
      if (dialog.open) (answer.hidden ? chat.lastElementChild : answer).scrollIntoView({block:'start'});
    }
  };

  const notice=document.createElement('aside');
  notice.id='dispatchNotice';
  notice.hidden=true;
  notice.innerHTML='<div role="status"></div><a></a><button>Got it</button>';
  const dock=document.createElement('div');
  dock.id='operatorDock';
  dock.append(launch,notice);
  document.body.append(dock);
  const key='fleet.dispatch.'+account.user.owner;
  let seen=[];
  try {
    const stored=JSON.parse(localStorage.getItem(key));
    if (Array.isArray(stored)) seen=stored;
  } catch {}
  account.refreshDispatch=()=>{
    const {active}=driverQueue(state.jobs);
    const updates=active
      .filter(job=>job.messageId || job.mailIds?.length)
      .map(job=>({job,at:job.mailAt || job.received,token:JSON.stringify([job.id,job.mailAt || job.received])}))
      .filter(item=>item.at>Date.now()-86400000 && !seen.includes(item.token))
      .sort((a,b)=>b.at-a.at);
    notice.hidden=!updates.length;
    if (!updates.length) return;
    const {job,at,token}=updates[0];
    const title=at>job.received ? 'Dispatch updated' : 'New dispatch';
    const label=title+(updates.length>1?' · +'+(updates.length-1)+' more':'');
    const status=notice.firstElementChild;
    const running=active.find(other=>other.id!==job.id && currentInterval(other));
    const message=label+' · '+job.provider+' #'+job.id+
      (at>job.received?' · Check Call emails':'')+
      (running?' · #'+running.id+' timer still running':'');
    if (status.textContent!==message) status.textContent=message;
    const link=notice.querySelector('a');
    link.href='operations.html?call='+encodeURIComponent(job.id)+'#call';
    link.textContent='Review';
    notice.querySelector('button').onclick=()=>{
      seen=[...seen.slice(-199),token];
      try { localStorage.setItem(key,JSON.stringify(seen)); } catch {}
      account.refreshDispatch();
    };
  };
  window.addEventListener('storage',event=>{
    if (event.key===key) {
      try {
        const next=JSON.parse(event.newValue);
        if (Array.isArray(next)) seen=next;
      } catch {}
      account.refreshDispatch();
    }
  });
  account.refreshDispatch();
}
