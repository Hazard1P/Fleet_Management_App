// Keep only parsed call fields for import. Gmail bodies and tokens stay out of storage.
function historyCandidates(messages,jobs) {
  const existing = new Set(jobs.map(j=>j.id));
  const imported = new Set(jobs.flatMap(j=>[j.messageId,...(j.mailIds || [])]).filter(Boolean));
  const groups = new Map();
  for (const message of messages) {
    if (!message.data || !Number.isFinite(message.received)) continue;
    const id = message.data.id;
    if (!groups.has(id)) groups.set(id,[]);
    groups.get(id).push(message);
  }
  const calls = [];
  for (const [id,group] of groups) {
    if (existing.has(id) || group.some(m=>imported.has(m.messageId))) continue;
    group.sort((a,b)=>a.received-b.received);
    const distinct = key => new Set(group.map(m=>m.data[key]?.trim().toUpperCase()).filter(Boolean));
    // Avoid joining reused numbers, conflicting vehicles or different providers.
    if (distinct('provider').size !== 1 || distinct('vin').size > 1 ||
        distinct('customer').size > 1 || group.at(-1).received-group[0].received > 7*86400000) continue;
    const data = {};
    for (const message of group) {
      for (const [key,value] of Object.entries(message.data)) if (value) data[key] = value;
    }
    if (!data.customer || !data.location) continue;
    const latest = group.at(-1);
    calls.push({...data, received:group[0].received, mailAt:latest.received, mailFrom:latest.mailFrom, originalFrom:group[0].mailFrom,
      messageId:latest.messageId, mailIds:group.map(m=>m.messageId), status:'Historical',
      invoiceStatus:'Draft', notes:'', eta:'', draft:{}});
  }
  return calls.sort((a,b)=>b.received-a.received);
}

function mailDrafts(messages,jobs,now = Date.now()) {
  const calls = historyCandidates(messages,jobs);
  for (const call of calls) {
    if (call.received >= now - 86400000) {
      call.status = 'Received';
      call.eta = 'Pending';
    }
  }
  return calls;
}

if (typeof module !== 'undefined') module.exports = {mailDrafts};

function importMail(messages) {
  const calls = mailDrafts(messages,state.jobs);
  if (!calls.length) return 0;
  state.jobs = [...calls,...state.jobs].sort((a,b)=>b.received-a.received);
  const first = !state.invoiceJobId;
  if (first) selectCall(state.jobs[0].id);
  renderJobSelect();
  if (first) renderInvoice();
  renderJobs();
  renderSnapshot();
  persistState();
  return calls.length;
}

// Finish pagination before grouping so duplicate references across pages stay together.
function mailboxScanner(read, status, review) {
  const seen = new Set();
  let after = 0, busy = false;
  return async function scan() {
    if (busy || account.blocked) return;
    busy = true;
    const started = Math.floor(Date.now()/1000);
    const imported = new Set(state.jobs.flatMap(j=>[j.messageId,...(j.mailIds || [])]));
    const messages = new Map();
    const q = '-in:sent -in:drafts "Pickup at"' + (after ? ' after:' + after : '');
    let cursor;
    try {
      status('Checking Gmail…');
      do {
        const params = new URLSearchParams({q,maxResults:'100'});
        if (cursor) params.set('pageToken',cursor);
        const page = await read('messages?' + params);
        const items = (page.messages || []).filter(m=>!seen.has(m.id) && !imported.has(m.id) && !messages.has(m.id));
        for (let i=0;i<items.length;i+=4) {
          await Promise.all(items.slice(i,i+4).map(async ({id})=>{
            const mail = await read('messages/' + encodeURIComponent(id) + '?format=full');
            const header = name => mail.payload.headers?.find(h=>h.name.toLowerCase()===name)?.value || '';
            const body = decodeBody(mail.payload);
            let data;
            try { data = parseDispatch(body); } catch { /* Office can review unsupported mail. */ }
            messages.set(id,{messageId:id,received:Number(mail.internalDate),data,
              mailFrom:header('from'),...(review && {body,subject:header('subject')})});
          }));
          status('Reading Gmail · ' + messages.size + ' emails');
        }
        cursor = page.nextPageToken;
      } while (cursor);
      const count = importMail(messages.values());
      for (const id of messages.keys()) seen.add(id);
      after = started - 3600;
      review?.(messages);
      status('Gmail checked ' + new Date().toLocaleTimeString() + ' · ' + count + ' new calls');
    } catch (error) { status(error.message); }
    finally { busy = false; }
  };
}

function wireHistory() {
  const el = id => document.getElementById(id);
  const status = text => { el('historyStatus').textContent = text; };
  el('history').hidden = false;
  let scan, token, timer;
  function disconnect() {
    clearTimeout(timer);
    token = scan = null;
    el('scan').hidden = false;
    el('stopMail').hidden = true;
    status('Reconnect Gmail to resume automatic imports.');
  }
  el('stopMail').onclick = disconnect;
  el('scan').onclick = () => {
    if (!window.google?.accounts?.oauth2) return status('Google is still loading. Try again.');
    google.accounts.oauth2.initTokenClient({
      client_id:account.clientId,hint:account.user.email,include_granted_scopes:false,
      scope:'https://www.googleapis.com/auth/gmail.readonly',
      error_callback:()=>status('Permission window closed or blocked.'),
      callback:async result=>{
        if (!result.access_token) return status('Gmail read access is required.');
        try {
          const session = result.access_token;
          await checkMailbox(session);
          token = session;
          el('scan').hidden = true;
          el('stopMail').hidden = false;
          timer = setTimeout(disconnect,result.expires_in*1000);
          scan = mailboxScanner(async path=>{
            const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+path,
              {headers:{Authorization:'Bearer '+session}});
            if (token !== session) throw Error('Disconnected');
            if (res.status === 401) disconnect();
            if (!res.ok) throw Error('Gmail unavailable. Check permissions and reconnect.');
            const data = await res.json();
            if (token !== session) throw Error('Disconnected');
            return data;
          },text=>{ if (token === session) status(text); });
          scan();
        } catch (error) { status(error.message); }
      },
    }).requestAccessToken();
  };
  const refresh = ()=>{ if (!document.hidden) scan?.(); };
  setInterval(refresh,60000);
  document.addEventListener('visibilitychange',refresh);
}

// A new installation reads all matching mail. Advance the local watermark only
// after the account has acknowledged its drafts, so an interrupted save retries.
function scanOnOpen() {
  const key = 'gmailHistoryV1:' + account.user.owner;
  const status = document.createElement('small');
  status.setAttribute('role','status');
  const section = document.querySelector('#history') || document.querySelector('#mail');
  (section || document.querySelector("main")).prepend(status);
  let busy = false, generation = 0;
  async function start() {
    if (busy || account.blocked) return;
    busy = true;
    const run = generation;
    const started = Math.floor(Date.now()/1000);
    const messages = new Map();
    let cursor;
    try {
      const saved = Number(localStorage.getItem(key));
      const after = saved > 0 && saved < started ? saved : 0;
      status.textContent = 'Checking Gmail history… ';
      do {
        const page = await api('background',{action:'history',after,cursor});
        if (generation!==run || account.blocked) return;
        if (!page.messages) throw Error();
        for (const item of page.messages) messages.set(item.messageId,item);
        cursor = page.nextPageToken;
        status.textContent = 'Checking history · ' + messages.size + ' matching emails ';
      } while (cursor);
      let repaired = false;
      for (const job of state.jobs) {
        const first = messages.get(job.mailIds?.[0] || job.messageId);
        if (!job.originalFrom && first?.mailFrom && first.data.id===job.id && first.data.provider===job.provider) {
          job.originalFrom = first.mailFrom;
          repaired = true;
        }
      }
      const count = importMail(messages.values());
      if (repaired) { renderInvoice(); persistState(); }
      status.textContent = 'Gmail checked · ' + count + ' new calls ';
      if (count || repaired) await syncCalls();
      if (generation===run && !pendingCalls().length) localStorage.setItem(key,String(started-600));
    } catch (error) {
      status.textContent = error.reason==='RECONNECT' ? 'Reconnect background Gmail to scan history. ' :
        'History scan paused. Reopen to retry or connect Gmail manually. ';
    } finally { busy = false; }
  }
  return {start,stop(){ generation++; status.textContent=''; }};
}
