// Account mode keeps call data in memory and uses a server-only session cookie.
const account = {user:null, clientId:'', revision:0, base:new Map(), busy:false, blocked:false};
const accountStatus = text => { document.querySelector('#accountStatus').textContent = text; };

async function api(path, data) {
  const headers = {};
  if (account.user) headers['X-Fleet-Account'] = account.user.owner;
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/' + path, {
    method:data ? 'POST' : 'GET', headers, body:data ? JSON.stringify(data) : undefined, cache:'no-store',
  });
  if (!response.ok) {
    const error = new Error('Request failed');
    error.status = response.status;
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
  selectCall(state.invoiceJobId || state.jobs[0]?.id);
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

async function syncCalls() {
  if (!account.user || account.busy || account.blocked) return;
  account.busy = true;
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

async function startWorkspace() {
  const main = document.querySelector('main');
  const panel = document.createElement('section');
  panel.className = 'account';
  panel.innerHTML = '<strong id="identity"></strong><span role="status" id="accountStatus"></span><div id="googleLogin"></div><button hidden id="resolve">Review conflict</button><button hidden id="logout">Sign out</button>';
  main.before(panel);
  main.hidden = true;
  try {
    const session = await api('session');
    account.clientId = session.clientId;
    account.user = session.user;
  } catch (error) {
    if (error.status !== 404 && location.protocol !== 'file:') {
      accountStatus('Cannot reach the account server. Reload to retry.');
      return;
    }
  }
  if (!account.clientId) account.user = null;
  if (account.clientId) {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.onerror = () => accountStatus('Google sign-in unavailable. Check connectivity.');
    if (!account.user) {
      accountStatus('Sign in to open your private calls.');
      script.onload = () => {
        google.accounts.id.initialize({client_id:account.clientId, callback:async ({credential}) => {
          try {
            await api('login',{credential});
            location.reload();
          } catch { accountStatus('Sign-in unsuccessful. Verify your account and site configuration.'); }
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
      if (pendingCalls().length) return accountStatus('Wait for calls to sync before signing out.');
      try {
        await api('logout',{});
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
    } catch { accountStatus('Could not load calls. Reload to retry.'); return; }
    setInterval(syncCalls,10000);
    document.addEventListener('visibilitychange',()=>{ if (!document.hidden) syncCalls(); });
    accountStatus('Calls loaded');
    const note = document.querySelector('#post small');
    if (note) note.textContent = 'Private to this Google account. Messages sync across your devices.';
  } else accountStatus('Local mode · Google sign-in is not configured.');
  main.hidden = false;
  init();
  if (document.querySelector('#mail')) wireMail();
  if (account.user && document.querySelector('#history')) wireHistory();
}
document.addEventListener('DOMContentLoaded',startWorkspace);
