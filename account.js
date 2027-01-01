// Account mode keeps call data in memory and uses a server-only session cookie.
const account = {user:null, clientId:'', revision:0, base:new Map(), busy:false, blocked:false};
function operatorKey(name) {
  return 'fleet.'+(account.user?.owner || 'local')+'.'+name;
}
function accountStatus(text) {
  document.querySelector('#accountStatus').textContent = text;
  const activity=document.querySelector('#callActivity');
  if (activity) activity.textContent=text;
}

function lockWorkspace() {
  if (typeof clearSendAccess==='function') clearSendAccess();
  account.clearHelp?.();
  // Keep unsaved work in memory but conceal it until the same operator returns.
  document.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close());
  document.body.inert=true;
  document.body.style.visibility='hidden';
  const lock=document.createElement('div');
  lock.textContent='Workspace locked. Sign in to the original account in another tab to resume saving.';
  lock.style.cssText='position:fixed;inset:0;background:#11283e;color:white;padding:3rem;visibility:visible;z-index:2147483647';
  document.body.append(lock);
  if (account.lock) account.lock.remove();
  account.lock=lock;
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
    if(error.status===401 && account.user && path!=='login') {
      account.syncFailed=true;
      if (!account.lock && typeof document.body?.append==='function') lockWorkspace();
      if(!pendingCalls().length && !(typeof photoUploads!=='undefined' && photoUploads.size)) location.reload();
    }
    throw error;
  }
  return response.json();
}

// Check the current secure Fleet session immediately before external actions
// such as sending Gmail, independent of a still-valid Google access token.
async function verifyFleetSession(owner=account.user?.owner) {
  const valid=()=>!!owner&&account.user?.owner===owner&&!account.lock&&!account.blocked;
  if(!valid())throw Error('Fleet account is no longer active. Nothing sent.');
  const session=await api('session');
  if(!valid()||session.user?.owner!==owner) {
    if(!account.lock)lockWorkspace();
    throw Error('Fleet account changed or was deactivated. Sign in again. Nothing sent.');
  }
  return true;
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
  account.dispatchSound?.observe(state.jobs);
  if (!followIncomingCall()) {
    const onCalls=document.querySelector('#clock');
    const selected=state.jobs.find(j=>j.id===state.invoiceJobId);
    selectCall(selected?.id || (onCalls ? preferredActiveCall(state.jobs)?.id : state.jobs[0]?.id) || null);
  }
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
  if (!account.user || account.busy || (account.blocked && !account.lock)) return;
  account.busy = true;
  account.lastCheck=Date.now();
  const changes = pendingCalls().slice(0,50);
  const sent = new Map(changes.map(({call}) => [call.id,JSON.stringify(call)]));
  try {
    if (account.lock) {
      const lock=account.lock;
      const session=await api('session');
      if (session.user?.owner!==account.user.owner || lock!==account.lock) return;
      lock.remove();
      account.lock=null;
      document.body.inert=false;
      document.body.style.visibility='';
    }
    if (account.blocked) return;
    const result = await api('calls?since=' + account.revision, changes.length ? {changes} : null);
    const remote = [];
    const current = new Map(state.jobs.map(call => [call.id,call]));
    for (const {call,version} of result.changes) {
      call.draft ||= {};
      const text = JSON.stringify(call);
      const previous = account.base.get(call.id)?.text;
      const here = JSON.stringify(current.get(call.id));
      // Accept server pin cleanup without overwriting edits made during the request.
      if (sent.has(call.id) && here===sent.get(call.id) && here!==text) remote.push({call,version});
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
    account.syncFailed=false;
    if (!pending) account.lastSavedSync=Date.now();
    accountStatus(pending ? 'Saving calls…' : 'Calls synced · ' + new Date().toLocaleTimeString());
    if (pending) queueSync();
    else account.historySaved?.();
  } catch (error) {
    account.syncFailed=true;
    if (error.status === 409) {
      account.blocked = true;
      document.querySelector('#resolve').hidden = false;
      accountStatus('Another device changed a call. Resolve the conflict before leaving.');
    } else if (error.status === 401) {
      if (!pendingCalls().length) location.reload();
      else if(!account.lock)lockWorkspace();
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
    SERVER_MODULE: 'Server dependency failed to load (SERVER_MODULE). Check the Vercel runtime and redeploy with Node.js 24.',
    SERVER_FILE: 'Missing server file (SERVER_FILE). Check the deployment includes the Supabase CA certificate.',
    SERVER_CONFIG: 'Server startup failed (SERVER_CONFIG). Check the latest Vercel deployment and function logs.',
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
      if(typeof showSignedOutHome==='function')showSignedOutHome();
      accountStatus('Sign in with your authorized Google account.');
      const label=document.createElement('label');
      const remember=Object.assign(document.createElement('input'),{type:'checkbox',checked:true});
      label.append(remember,' Stay signed in for 30 days on this device');
      panel.append(label);
      script.onload = () => {
        google.accounts.id.initialize({client_id:account.clientId, callback:async ({credential}) => {
          try {
            await api('login',{credential,remember:remember.checked});
            try { localStorage.setItem('fleetLogin',String(Date.now())); } catch {}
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
        if(!account.lock)lockWorkspace();
        try {
          sessionStorage.removeItem(operatorKey('operatorCall'));
          sessionStorage.removeItem(operatorKey('focusOdometer'));
          localStorage.setItem('fleetLogout',String(Date.now()));
        } catch { /* The server already cleared the session. */ }
        window.google?.accounts.id?.disableAutoSelect();
        location.reload();
      } catch { accountStatus('Sign out failed. Try again.'); }
    };
    window.addEventListener('storage', e => {
      if (!['fleetLogout','fleetLogin'].includes(e.key)) return;
      if (!account.lock) lockWorkspace();
      if (!pendingCalls().length && (typeof photoUploads==='undefined' || !photoUploads.size)) return location.reload();
      syncCalls();
    });
    window.addEventListener('pageshow', e => { if (e.persisted) {if(!account.lock)lockWorkspace();location.reload();} });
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
      state.invoiceJobId = document.querySelector('#clock') ? preferredActiveCall(state.jobs)?.id || null : state.jobs[0]?.id || null;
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
  } else {
    accountStatus('Google sign-in is not configured.');
    // The public Home must never hydrate legacy local drafts as a signed-out account.
    if(typeof showSignedOutHome==='function'){showSignedOutHome();return;}
    accountStatus('Local mode · Google sign-in is not configured.');
  }
  if (signIn) document.querySelector('#driverAccount').prepend(panel);
  if(typeof showPrivateHome==='function')showPrivateHome();
  main.hidden = false;
  init();
  if (typeof wireProfile==='function') wireProfile();
  if (typeof wireTimeclock==='function') wireTimeclock();
  if (typeof wireSchedule==='function') wireSchedule();
  if (typeof wireCallMail === "function") account.callInbox = wireCallMail();
  if (account.user) {
    const activity=document.querySelector('#syncActivity');
    if (activity) activity.hidden=false;
    wireOperatorTools();
    if (typeof wireDispatchSound==='function') account.dispatchSound=wireDispatchSound(panel);
    const notifications=wireNotifications(panel);
    wireDispatchPermissions(panel,notifications,account.dispatchSound);
    backgroundSettings();
    if (document.querySelector('#shift')) {
      const settings=createElement('details',{className:'operator-settings'});
      settings.append(createElement('summary',{textContent:'Gmail & dispatch settings'}));
      panel.after(settings);
      for (const item of document.querySelectorAll('.background-mail,.dispatch-notifications,.dispatch-sound,.dispatch-permissions-entry'))
        settings.append(item);
    }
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
    account.mailboxLabel=label;
    title.textContent='Background Gmail sync · '+label;
    if (indicator) indicator.textContent='Gmail · '+label;
  }
  account.openMailbox=()=>{
    panel.open=true;
    title.focus();
    panel.scrollIntoView({block:'center'});
  };
  if (indicator) indicator.onclick=account.openMailbox;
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
  account.scanProgress=()=>scan?.progress;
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

function syncReport(session,online,unsaved) {
  const calls=!online ? 'Offline · Keep the app open to retry' :
    session.blocked ? 'Resolve the conflict before leaving' :
    unsaved ? unsaved+' pending · Keep the app open' :
    session.syncFailed ? 'Check failed · Keep open to retry' :
    session.lastSavedSync ? 'Last successful check '+new Date(session.lastSavedSync).toLocaleString() :
    'No successful check confirmed';
  const progress=session.scanProgress?.();
  return ['Calls · '+calls,'Background Gmail · '+(session.mailboxLabel || 'Check pending'),
    progress && 'In-app scan · '+progress].filter(Boolean).join('\n');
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
  dialog.innerHTML=`
    <div class="helpHead"><span>${launch.innerHTML}</span><h2 id="helpTitle">Gemini <small>Operator assistant</small></h2>
      <button id="clearChat" hidden>Clear chat</button><button id="closeHelp" aria-label="Close help" autofocus>×</button></div>
    <div class="helpBody">
      <p id="helpStart">Ask “Is Gmail syncing?” or “What’s next?”</p>
      <details id="callReview" hidden><summary></summary><div></div></details>
      <details id="helpGuides"><summary>App and vehicle guides</summary>
        <p id="vehicleWarning">Check only when safely parked. For smoke, fire, fuel leaks or suspected EV battery damage, move away and call 911 from safety.</p>
        <input type="search" autocomplete="off" spellcheck="false" placeholder="Search guides" aria-label="Search guides" autocomplete="off"><div></div>
      </details>
      <details id="improveFleet"><summary>Improve Fleet · Feedback &amp; coding brief</summary>
        <p>Optionally describe a usability issue in general words. The app classifies it on this device and discards the text. Only reviewed screen, category and rating are saved privately. No call data or chat is sent to Gemini or a developer.</p>
        <textarea class="improve-input" aria-label="Describe a usability issue" maxlength="600" placeholder="Example: It takes too many taps to review an imported invoice"></textarea>
        <button type="button" class="secondary improve-classify">Preview improvement</button>
        <div class="improve-preview" hidden><label>Category<select class="improve-theme"></select></label><label>Impact<select class="improve-outcome"><option value="blocker">Blocked</option><option value="slow">Takes too long</option><option value="confusing">Hard to understand</option><option value="stuck">Still stuck</option><option value="helpful">Works well</option></select></label></div>
        <button type="button" class="improve-save" disabled>Save categorized feedback</button>
        <p role="status"></p><div class="improve-ideas"></div>
        <button type="button" class="secondary improve-copy" disabled>Copy coding brief</button><button type="button" class="secondary improve-reset" disabled>Clear saved feedback</button>
        <small>Suggestions prioritize the last 30 days. A developer must review and validate changes before release.</small>
        <details class="improve-connection"><summary>Connect ChatGPT scheduled review</summary>
          <p>Paste the public connection fingerprint supplied by your ChatGPT assistant. The assistant keeps its separate private reader token. Only aggregated improvement categories and coding briefs are readable for 90 days. The connection cannot read calls or change the app.</p>
          <p class="improve-link-status" role="status">Connection not checked yet.</p>
          <input class="improve-pair-code" type="text" aria-label="ChatGPT connection fingerprint" placeholder="FLEET-…" maxlength="70" autocomplete="off" spellcheck="false">
          <button type="button" class="improve-connect" disabled>Connect read-only review</button>
          <button type="button" class="secondary improve-disconnect" disabled>Disconnect review</button>
        </details>
      </details>
      <div id="helpChat" role="log" aria-label="Recent conversation"></div>
      <div id="helpState" role="status" hidden></div>
    </div>
    <form><div class="helpEntry"><textarea id="helpQuestion" autocomplete="off" spellcheck="false" aria-label="Ask Gemini" aria-describedby="helpPrivacy" rows="1" maxlength="800" required></textarea>
      <button aria-label="Send question">↑</button></div>
      <small id="helpPrivacy">Guides stay local. Confirm before sharing a question with Google. Leave out private details. Closing clears chat.</small>
    </form>`;
  document.body.append(dialog);
  const find=selector=>dialog.querySelector(selector);
  const body=find('.helpBody'), start=find('#helpStart'), chat=find('#helpChat');
  const status=find('#helpState'), field=find('#helpQuestion'), send=find('form button');
  const guides=find('#helpGuides'), search=find('input'), clear=find('#clearChat');
  const review=find('#callReview');
  const reviewTitle=review.querySelector('summary');
  const reviewList=review.querySelector('div');
  const screen=()=>document.querySelector('.steps')?.parentElement.dataset.screen ||
    (document.querySelector('#activityStats') ? 'statistics' :
     document.querySelector('#mail') ? (location.hash==='#calls' ? 'history' : 'messages') : 'home');
  const improvements=typeof wireImprovementPanel==='function'?wireImprovementPanel(dialog,screen):null;
  function refreshReview() {
    const stage=screen();
    const selected=document.querySelector('#clock') ? getInvoiceJob() : driverQueue(state.jobs).focus;
    const hint=document.querySelector('.steps') ? workflowHint(stage,selected,state.jobs,account.photoProgress) : null;
    const job=stage==='shift' ? hint?.job : selected;
    review.hidden=!job;
    if (!job) return;
    reviewTitle.textContent='Review '+job.provider+' #'+(job.dispatchNumber || job.id);
    if (hint) {
      const next=document.createElement('span');
      next.textContent=hint.text;
      reviewTitle.append(next);
    }
    if (!review.open) return;
    reviewList.replaceChildren();
    const intro=document.createElement('small');
    intro.textContent=[job.vehicle,'Checked on device · Reopen to refresh'].filter(Boolean).join(' · ');
    reviewList.append(intro);
    function row(step,text) {
      const link=document.createElement('a');
      link.href='operations.html?call='+encodeURIComponent(job.id)+'#'+step;
      const title=document.createElement('strong');
      title.textContent=({call:'Call',billing:'Charges',invoice:'Invoice',photos:'Photos'})[step]+' →';
      const description=document.createElement('span');
      description.textContent=text;
      link.append(title,description);
      link.onclick=()=>dialog.close();
      reviewList.append(link);
      return description;
    }
    if (stage==='shift') row('shift','Review pending invoices');
    const items=operatorReview(job);
    items.push(['photos','Checking saved photos…']);
    items.sort(([a],[b])=>Number(b===stage)-Number(a===stage));
    const entries=new Map(items.map(([step,text])=>[step,row(step,text)]));
    const photos=entries.get('photos');
    api('photos',{action:'inventory',id:job.id}).then(result=>{
      photos.textContent=reviewPhotos(job,result.photos);
    }).catch(()=>{photos.textContent='Could not check saved photos. Open Photos to retry.';});
    if (/\b(EV|BEV|PHEV|hybrid|electric)\b/i.test(job.vehicle || '')) {
      const tip=document.createElement('p');
      tip.textContent='Confirm powertrain · '+vehicleGuide.electric[1];
      reviewList.append(tip);
    }
  }
  review.ontoggle=()=>{ if (review.open) refreshReview(); };
  let generation=0;
  let pending=false;
  function compose() {
    field.style.height='auto';
    field.style.height=Math.min(100,field.scrollHeight+2)+'px';
    send.disabled=pending || !field.value.trim();
    field.placeholder='Ask about Fleet or a vehicle…';
  }
  function renderGuides() {
    const list=find('#helpGuides div');
    list.replaceChildren();
    const words=search.value.toLowerCase().trim().split(/\s+/);
    for (const [key,[title,steps]] of Object.entries(operatorGuide)) {

      if (!words.every(word=>(title+' '+steps).toLowerCase().includes(word))) continue;
      const item=document.createElement('details');
      item.name='operatorTips';
      const label=document.createElement('summary'), text=document.createElement('p'), ask=document.createElement('button');
      label.textContent=title;
      text.textContent=steps;
      ask.textContent='Ask about this topic';
      ask.onclick=()=>{
        if (pending) return;
        if (!field.value.trim()) field.value='Help me with this topic — '+title+'. ';
        guides.open=false;
        field.focus();
        compose();
      };
      item.append(label,text,ask);
      list.append(item);
    }
    if (!list.childElementCount) list.textContent='No matches. Try another word or ask Gemini below.';
  }
  function refreshChat() {
    guides.open=false;
    start.hidden=chat.childElementCount>0 || pending;
    status.hidden=!status.textContent;
    compose();
  }
  guides.ontoggle=()=>{ if (guides.open) renderGuides(); };
  search.oninput=renderGuides;
  const viewport=window.visualViewport;
  function fitKeyboard() {
    if (!viewport || viewport.scale!==1) return;
    const keyboard=window.innerHeight-viewport.height>110;
    dialog.classList.toggle('keyboardOpen',keyboard);
    dialog.style.setProperty('--available',viewport.height+'px');
    dialog.style.setProperty('--visibleTop',viewport.offsetTop+'px');
  }
  dialog.onclose=()=>{
    account.clearHelp();
    viewport?.removeEventListener('resize',fitKeyboard);
    viewport?.removeEventListener('scroll',fitKeyboard);
  };
  launch.onclick=()=>{
    viewport?.addEventListener('resize',fitKeyboard);
    viewport?.addEventListener('scroll',fitKeyboard);
    fitKeyboard();
    dialog.showModal();
    refreshReview();
    launch.classList.remove('hasReply');
    launch.setAttribute('aria-label',launch.title);
    refreshChat();
    body.scrollTop=pending || !status.hidden ? body.scrollHeight : chat.lastElementChild?.lastElementChild.offsetTop-12 || 0;
  };
  const invoiceReview=document.querySelector('#reviewWithGemini');
  if (invoiceReview) {
    invoiceReview.hidden=false;
    invoiceReview.onclick=()=>{
      launch.click();
      if (!review.hidden) review.open=true;
      body.scrollTop=0;
    };
  }
  find('#closeHelp').onclick=()=>dialog.close();
  window.addEventListener('pagehide',()=>account.clearHelp());
  account.clearHelp=()=>{
    generation++;
    improvements?.clearDraft();
    pending=clear.disabled=field.readOnly=false;
    search.value=escalation='';
    review.open=false;
    reviewList.replaceChildren();
    reviewTitle.textContent='';
    guides.querySelector('div').replaceChildren();
    chat.replaceChildren();
    field.value=status.textContent='';
    clear.hidden=true;
    refreshChat();
  };
  clear.onclick=()=>{account.clearHelp();refreshReview();field.focus();};
  field.oninput=compose;
  field.onkeydown=e=>{
    if (e.key==='Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer:fine)').matches) {
      e.preventDefault();
      if (!send.disabled) find('form').requestSubmit();
    }
  };
  function message(question) {
    const turn=document.createElement('div');
    const prompt=document.createElement('p');
    prompt.textContent=question;
    turn.append(prompt);
    chat.append(turn);
    return turn;
  }
  let escalation='';
  find('form').onsubmit=async event=>{
    event.preventDefault();
    const question=field.value.trim();
    if (!question || pending) return;
    const forceAI=question===escalation;
    escalation='';
    const invoiceQuestion=/\b(invoice|billing|charges?|stand[ -]?by)\b/i.test(question) &&
      /\b(review|check|audit|missing|missed|verify|compare)\b/i.test(question);
    if (invoiceQuestion || !forceAI && /^(what('s| is) next|what (do|should) i do next|review (my |this |current )?call|what('s| is) missing( on (my|this) call)?)\??$/i.test(question)) {
      refreshReview();
      if (!review.hidden) {
        field.value='';
        refreshChat();
        review.open=true;
        body.scrollTop=0;
        return;
      }
      status.textContent='No current call to review. Open My call to select a job.';
      status.hidden=false;
      body.scrollTop=body.scrollHeight;
      return;
    }
    let local=!forceAI && localHelp(question);
    const syncQuestion=local===operatorGuide.sync[1];
    const requestScreen=screen();
    const requestGeneration=generation;
    const privateWarning='Nothing sent. Remove names, contact details, locations, identifiers and payment or login information.';
    if (!local) {
      if (privateHelpText(question) || matchesCallDetail(question,state.jobs)) {
        status.textContent=privateWarning;
        status.hidden=false;
        body.scrollTop=body.scrollHeight;
        field.focus();
        return;
      }
      if (!confirm(['Share this question with Google Gemini?',question,
        'Screen · '+requestScreen,'No prior chat or call records are included. Remove any confidential details before sending.'].join('\n\n'))) return;
    }
    pending=clear.disabled=field.readOnly=true;
    field.blur();
    field.value='';
    const turn=message(question);
    review.open=false;
    status.textContent=syncQuestion?'Checking call and Gmail sync…':'Gemini is responding…';
    refreshChat();
    body.scrollTop=body.scrollHeight;
    try {
      if (syncQuestion) {
        await syncCalls();
        await account.refreshMailbox?.();
        local=syncReport(account, navigator.onLine, pendingCalls().length)+'\n\n'+local;
      }
      const {answer}=local ? {answer:local} : await api('help',{question,shareQuestion:true,screen:requestScreen});
      if (generation!==requestGeneration || !dialog.open) return;
      if (typeof answer!=='string' || !answer.trim()) throw Error('Empty reply');
      if (chat.childElementCount>6) chat.firstElementChild.remove();
      const reply=document.createElement('p');
      const name=document.createElement('strong');
      name.textContent=local?'Fleet guide · On device':'Gemini';
      reply.append(name,answer);
      turn.append(reply);
      improvements?.addFeedback(turn,question,requestScreen);
      if (syncQuestion) {
        const check=document.createElement('button');
        check.textContent='Open Gmail sync settings';
        check.onclick=()=>{dialog.close(); account.openMailbox?.();};
        turn.append(check);
      } else if (local) {
        const expand=document.createElement('button');
        expand.textContent='Ask Gemini for more detail';
        expand.onclick=()=>{
          if (pending || field.value.trim()) return field.focus();
          escalation=field.value=question;
          compose();
          find('form').requestSubmit();
        };
        turn.append(expand);
      }
      clear.hidden=false;
      status.textContent='';
      guides.open=false;
      if (dialog.open) body.scrollTop=reply.offsetTop-12;
      else {
        launch.classList.add('hasReply');
        launch.setAttribute('aria-label','Gemini help · New reply');
      }
    } catch (error) {
      if (generation!==requestGeneration || !dialog.open) return;
      turn.remove();
      field.value=question;
      status.textContent=error.reason==='HELP_PRIVATE'?privateWarning:error.reason==='HELP_CONFIG'?'Gemini needs a server API key. App and vehicle guides are available.':
        error.reason==='HELP_DAILY'?'Daily AI limit reached. App guides and call review are still available.':
        error.status===429?'Request limit reached. Try again in a minute.':
        'No reply. Check your connection and sign-in, then resend your question.';
      const topic={photos:'photos',billing:'charges',invoice:'invoice',shift:'shift',call:'service',history:'history',messages:'messages',statistics:'revenue',home:'sync'}[screen()];
      if (topic) status.textContent+='\n'+operatorGuide[topic][1];
    } finally {
      if (generation!==requestGeneration) return;
      pending=clear.disabled=field.readOnly=false;
      refreshChat();
      if (!status.hidden) body.scrollTop=body.scrollHeight;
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
  const queue=document.createElement('dialog');
  queue.id='dispatchQueue';
  queue.setAttribute('aria-labelledby','dispatchHeading');
  queue.innerHTML='<button autofocus>Close</button><h2 id="dispatchHeading">Dispatch updates</h2><p></p><div></div>';
  document.body.append(queue);
  queue.querySelector('button').onclick=()=>queue.close();
  let pendingUpdates=[];
  function acknowledge(token) {
    seen=[...seen.slice(-199),token];
    try { localStorage.setItem(key,JSON.stringify(seen)); } catch {}
    account.refreshDispatch();
  }
  function renderQueue() {
    const list=queue.querySelector('div');
    const running=state.jobs.find(job=>currentInterval(job));
    queue.querySelector('p').textContent=running?'The timer for #'+running.id+' keeps running when you open another call.':
      'Open a call to review it. Got it only dismisses the alert.';
    list.replaceChildren();
    for (const {job,at,token} of pendingUpdates) {
      const row=document.createElement('div');
      const link=document.createElement('a');
      link.href='operations.html?call='+encodeURIComponent(job.id)+'#call';
      const meta=document.createElement('small');
      meta.textContent=(job.dispatchChange?.at===at ? job.dispatchChange.kind : at>job.received?'Updated':'New')+' · '+new Date(at).toLocaleString('en-CA',{weekday:'short',hour:'numeric',minute:'2-digit'});
      link.append(meta,job.provider+' #'+(job.dispatchNumber || job.id)+' · '+(job.vehicle || 'Review call'));
      link.onclick=()=>queue.close();
      const done=document.createElement('button');
      done.textContent='Got it';
      done.setAttribute('aria-label','Dismiss alert for call '+(job.dispatchNumber || job.id));
      done.onclick=()=>acknowledge(token);
      row.append(link,done);
      list.append(row);
    }
  }
  account.refreshDispatch=()=>{
    const {active}=driverQueue(state.jobs);
    const updates=active
      .filter(job=>job.messageId || job.mailIds?.length)
      .map(job=>({job,at:job.mailAt || job.received,token:JSON.stringify([job.id,job.mailAt || job.received])}))
      .filter(item=>item.at>Date.now()-86400000 && !seen.includes(item.token))
      .sort((a,b)=>b.at-a.at);
    pendingUpdates=updates;
    if (queue.open) {
      if (updates.length) renderQueue();
      else queue.close();
    }
    notice.hidden=!updates.length;
    if (!updates.length) return;
    const {job,at,token}=updates.find(({job,at})=>job.dispatchChange?.at===at) || updates[0];
    const title=job.dispatchChange?.at===at ? job.dispatchChange.kind : at>job.received ? 'Dispatch updated' : 'New dispatch';
    const label=title+(updates.length>1?' · +'+(updates.length-1)+' more':'');
    const status=notice.firstElementChild;
    const running=active.find(other=>other.id!==job.id && currentInterval(other));
    const message=label+' · '+job.provider+' #'+(job.dispatchNumber || job.id)+
      (job.dispatchChange?.at===at?(job.dispatchChange.replacement?' · Replacement #'+job.dispatchChange.replacement:'')+(currentInterval(job)?' · Timer running':'')+' · Confirm with dispatch':at>job.received?' · Check Call emails':'')+
      (running?' · #'+running.id+' timer still running':'');
    if (status.textContent!==message) status.textContent=message;
    const link=notice.querySelector('a');
    link.href='operations.html?call='+encodeURIComponent(job.id)+'#call';
    link.textContent=updates.length>1?'View all':'Review';
    link.onclick=updates.length>1 ? event=>{
      event.preventDefault();
      renderQueue();
      queue.showModal();
    } : null;
    notice.querySelector('button').onclick=()=>acknowledge(token);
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

function wireNotifications(panel) {
  const box=document.createElement('details');
  box.className='phone-install dispatch-notifications';
  box.innerHTML=`<summary>Dispatch notifications</summary>
    <p>Get new and revised call alerts in Android Chrome while signed in. Fleet uses the in-app tone when visible and armed, otherwise Android notification sound. Keep background Gmail sync connected for alerts when the app is closed. Use Android notification settings to allow sound and choose its volume or tone.</p>
    <button type="button">Enable notifications</button> <button type="button" class="secondary" hidden>Test on this phone</button>
    <p role="status"></p>`;
  panel.after(box);
  const [toggle,test]=box.querySelectorAll('button');
  const info=box.querySelector('[role=status]');
  const supported=!!(window.isSecureContext && navigator.serviceWorker && window.PushManager && window.Notification);
  const owner=account.user?.owner;
  const current=()=>account.user?.owner===owner && !account.blocked && !account.lock;
  let enabled=false,registration,busy=false,known=false;
  function status(){return {supported,enabled,busy,known,permission:supported?Notification.permission:'unsupported',message:info.textContent};}
  function show(on,message) {
    enabled=!!on;
    toggle.disabled=!supported || busy;
    test.disabled=!supported || busy;
    toggle.textContent=on?'Turn off notifications':'Enable notifications';
    test.hidden=!on;
    info.textContent=message || (!supported?'Open the secure site in Chrome on Android. In-app alerts remain available.':on?'On for this session. Enable again after signing in again.':
      Notification.permission==='denied'?'Allow notifications in Chrome site settings, then retry.':'Off on this device.');
  }
  show(false);
  // Do not block indefinitely if the browser cannot register its service worker.
  async function getRegistration() {
    if(registration) return registration;
    let timer;
    try {registration=await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Service worker unavailable')),10000);})]);return registration;}
    finally {clearTimeout(timer);}
  }
  async function check() {
    if(!supported || busy || !current()) return status();
    if(Notification.permission!=='granted') {known=true;show(false);return status();}
    busy=true;toggle.disabled=test.disabled=true;
    try {
      const reg=await getRegistration();if(!current())return status();
      const sub=await reg.pushManager.getSubscription();
      const active=sub && (await api('push',{action:'status',endpoint:sub.endpoint})).enabled;
      if(current()){known=true;show(!!active && Notification.permission==='granted');}
    } catch { if(current()) show(false,'Unable to check alerts. Check connectivity and retry.'); }
    finally {busy=false;toggle.disabled=test.disabled=!supported;}
    return status();
  }
  async function enable() {
    if(!supported || busy || !current()) return status();
    busy=true;toggle.disabled=test.disabled=true;
    try {
      // Start the native request immediately in the explicit button handler.
      const permission=Notification.permission==='default'?await Notification.requestPermission():Notification.permission;
      if(!current()) return status();
      if(permission!=='granted'){known=true;show(false);return status();}
      const reg=await getRegistration();if(!current()) return status();
      const {publicKey}=await api('push',{action:'key'});if(!current())return status();
      let sub=await reg.pushManager.getSubscription();
      const key=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
      if(sub && String(new Uint8Array(sub.options.applicationServerKey))!==String(key)) {await sub.unsubscribe();sub=null;}
      sub ||= await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
      if(!current()) return status();
      await api('push',{action:'on',subscription:sub.toJSON()});
      if(current()){known=true;show(true);}
    } catch {if(current())show(false,'Could not enable notifications. Check the connection and Chrome permissions, then retry.');}
    finally {busy=false;toggle.disabled=test.disabled=!supported;}
    return status();
  }
  async function disable() {
    if(!enabled || busy || !current()) return status();
    busy=true;toggle.disabled=test.disabled=true;
    try {
      await api('push',{action:'off'});if(!current())return status();
      known=true;show(false);
      const reg=await getRegistration(),sub=await reg.pushManager.getSubscription();
      if(sub) await sub.unsubscribe();
    } catch {if(current())info.textContent='Could not update notifications. Check your connection and retry.';}
    finally {busy=false;toggle.disabled=test.disabled=!supported;}
    return status();
  }
  box.ontoggle=()=>{if(box.open)check();};
  toggle.onclick=()=>enabled?disable():enable();
  let pendingTest,timer;
  function finishTest(message) {
    clearTimeout(timer);pendingTest=null;busy=false;info.textContent=message;toggle.disabled=test.disabled=false;
  }
  if(supported)navigator.serviceWorker.addEventListener('message',event=>{
    if(pendingTest && event.data?.test===pendingTest)
      finishTest('Test received on this device. Check the notification tray and Android sound settings if it was silent.');
  });
  test.onclick=async()=>{
    if(!supported || !enabled || busy || !current())return;
    busy=true;toggle.disabled=test.disabled=true;
    const id=pendingTest=crypto.randomUUID();
    info.textContent='Sending a test from Fleet…';
    timer=setTimeout(()=>finishTest('Delivery unconfirmed. Check Chrome and Android notifications, then retry in a minute.'),30000);
    try {
      const reg=await getRegistration(),sub=await reg.pushManager.getSubscription();
      if(!current() || !sub) throw {status:410};
      await api('push',{action:'test',id,endpoint:sub.endpoint});
      if(pendingTest===id)info.textContent='Push service accepted the test. Waiting for this device…';
    } catch(error) {
      if(pendingTest!==id)return;
      if([409,410].includes(error.status)) {show(false);finishTest('Registration expired. Enable notifications again.');}
      else finishTest(error.status===429?'One test per minute. Please wait before retrying.':'Test failed. Check your connection and notification settings.');
    }
  };
  return {status,check,enable,disable};
}

// Separate, optional permissions. Never trigger a native browser prompt on page load.
function wireDispatchPermissions(panel,notifications,sound) {
  const owner=account.user?.owner,current=()=>account.user?.owner===owner && !account.blocked && !account.lock;
  const choice=operatorKey('dispatchPermissionsV1');
  const dismissed=()=>{try {return localStorage.getItem(choice)==='seen' || sessionStorage.getItem(choice)==='seen';}catch{try{return sessionStorage.getItem(choice)==='seen';}catch{return false;}}};
  const remember=()=>{try{localStorage.setItem(choice,'seen');}catch{try{sessionStorage.setItem(choice,'seen');}catch{}}};
  const entry=createElement('button',{type:'button',className:'secondary dispatch-permissions-entry',textContent:'Dispatch permissions'});
  (document.querySelector('#syncActivity') || panel).append(entry);
  const dialog=document.createElement('dialog');dialog.className='dispatch-permissions';dialog.setAttribute('aria-labelledby','dispatchPermissionsTitle');
  dialog.innerHTML=`<h2 id="dispatchPermissionsTitle">Enable dispatch alerts</h2>
    <p>Choose which alerts you want on this device. You can change these at any time.</p>
    <section><h3>Phone notifications</h3><p>Receive an audible Android notification when Fleet is hidden, the screen is locked, or the in-app sound is unavailable. Android controls the tone.</p><p class="notify-state" role="status"></p><button type="button" class="allow-notify">Enable notifications</button></section>
    <section><h3>In-app dispatch sound</h3><p>Play a short audible alert while Fleet is open, using media volume.</p><p class="sound-state" role="status"></p><button type="button" class="allow-sound">Enable sound</button></section>
    <p>Background Gmail sync must also be connected for closed-app delivery. No Gmail access, camera or location permissions are requested here.</p>
    <button type="button" class="secondary permission-gmail">Open Gmail sync settings</button>
    <button type="button" class="secondary permission-close">Not now</button>`;
  document.body.append(dialog);
  const notify=dialog.querySelector('.allow-notify'),audio=dialog.querySelector('.allow-sound'),close=dialog.querySelector('.permission-close');
  function draw() {
    const n=notifications.status(),s=sound?.status?.() || {supported:false};
    dialog.querySelector('.notify-state').textContent=n.enabled?'Enabled on this device.':n.message;
    notify.disabled=!n.supported || n.enabled || n.busy || !current();
    notify.textContent=n.enabled?'Notifications enabled':n.permission==='denied'?'Retry after allowing in settings':'Enable notifications';
    dialog.querySelector('.sound-state').textContent=!s.supported?'In-app sound unavailable.':s.ready?'Sound armed in this tab.':s.enabled?'Tap to arm sound in this tab.':'Sound is off.';
    audio.disabled=!s.supported || s.ready || !current();
    audio.textContent=s.ready?'Sound enabled':s.enabled?'Arm / test sound':'Enable sound';
    close.textContent=n.enabled || s.ready?'Done':'Not now';
  }
  function open(){if(!current() || dialog.open)return;remember();draw();dialog.showModal();}
  entry.onclick=()=>{open();notifications.check().then(()=>{if(dialog.open)draw();});};
  dialog.addEventListener('close',remember);
  close.onclick=()=>dialog.close();
  dialog.querySelector('.permission-gmail').onclick=()=>{dialog.close();account.openMailbox?.();};
  notify.onclick=async()=>{notify.disabled=true;dialog.querySelector('.notify-state').textContent='Waiting for browser permission…';await notifications.enable();draw();};
  audio.onclick=async()=>{audio.disabled=true;await sound?.enable?.();draw();};
  if(!dismissed()) {
    const n=notifications.status(),s=sound?.status?.();
    if(n.supported && n.permission==='granted') notifications.check().then(()=>{if(!dismissed() && (!notifications.status().enabled || s?.supported && !s.enabled))open();});
    else if(n.supported || s?.supported)open();
  }
}
