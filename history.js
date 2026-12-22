// Keep only parsed call fields in the preview. Gmail bodies and tokens stay out of storage.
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
    calls.push({...data, received:group[0].received, mailAt:latest.received, mailFrom:latest.mailFrom,
      messageId:latest.messageId, mailIds:group.map(m=>m.messageId), status:'Historical',
      invoiceStatus:'Draft', notes:'', eta:'', draft:{}});
  }
  return calls.sort((a,b)=>b.received-a.received);
}

function wireHistory() {
  const el = id => document.getElementById(id);
  const status = text => { el('historyStatus').textContent = text; };
  el('history').hidden = false;
  const messages = new Map();
  let token, cursor, query;
  async function read(path) {
    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path,
      {headers:{Authorization:'Bearer ' + token}});
    if (!response.ok) throw Error('Gmail returned ' + response.status + '. Reconnect or retry later.');
    return response.json();
  }
  function preview() {
    const calls = historyCandidates(messages.values(),state.jobs);
    const box = el('candidates');
    const checked = new Set([...box.querySelectorAll(':checked')].map(input=>input.value));
    box.replaceChildren();
    for (const call of calls) {
      const row = createElement('label');
      const checkbox = createElement('input',{type:'checkbox',value:call.id,checked:checked.has(call.id)});
      row.append(checkbox,document.createTextNode([new Date(call.received).toLocaleDateString(),call.id,
        call.provider,call.customer,call.vehicle,call.location,call.destination,call.mailFrom,
        call.mailIds.length + ' email(s)'].filter(Boolean).join(' · ')));
      box.append(row);
    }
    const skipped = messages.size - calls.reduce((n,c)=>n+c.mailIds.length,0);
    status(messages.size + ' emails checked · ' + calls.length + ' new calls · ' + skipped +
      ' existing, incomplete or conflicting emails skipped. Verify senders and historical rates before billing.');
    el('build').hidden = !calls.length;
  }
  async function scan() {
    el('scan').disabled = el('older').disabled = el('build').disabled = true;
    try {
      const params = new URLSearchParams({q:query,maxResults:'100'});
      if (cursor) params.set('pageToken',cursor);
      const list = await read('messages?' + params);
      for (const {id} of list.messages || []) {
        if (messages.has(id)) continue;
        status('Reading call emails · ' + messages.size + ' checked');
        const message = await read('messages/' + encodeURIComponent(id) + '?format=full');
        const mailFrom = message.payload.headers?.find(h=>h.name.toLowerCase()==='from')?.value || '';
        let data;
        try { data = parseDispatch(decodeBody(message.payload)); } catch { /* Unrecognized message. */ }
        messages.set(id,{data,mailFrom,received:Number(message.internalDate),messageId:id});
      }
      cursor = list.nextPageToken;
      el('older').hidden = !cursor;
      preview();
    } catch (error) { status(error.message); }
    finally { el('scan').disabled = el('older').disabled = el('build').disabled = false; }
  }
  el('scan').onclick = () => {
    if (!window.google?.accounts?.oauth2) return status('Google sign-in is still loading. Try again.');
    const from = el('afterDate').value;
    const before = el('beforeDate').value;
    if (from && before && from >= before) return status('Choose an earlier start date.');
    if (!el('sender').reportValidity()) return;
    const sender = el('sender').value.trim();
    google.accounts.oauth2.initTokenClient({
      client_id:account.clientId, hint:account.user.email, include_granted_scopes:false,
      scope:'https://www.googleapis.com/auth/gmail.readonly',
      error_callback:()=>status('Gmail permission window closed or blocked.'),
      callback:async result=>{
        if (!result.access_token) return status('Gmail read access is needed to load history.');
        try {
          await checkMailbox(result.access_token);
          token = result.access_token;
          query = ['-in:sent -in:drafts "Pickup at"',from && 'after:'+from.replaceAll('-','/'),
            before && 'before:'+before.replaceAll('-','/'),sender && 'from:'+sender].filter(Boolean).join(' ');
          cursor = null;
          messages.clear();
          el('candidates').replaceChildren();
          el('older').hidden = el('build').hidden = true;
          await scan();
        } catch (error) { status(error.message); }
      },
    }).requestAccessToken();
  };
  el('older').onclick = scan;
  el('build').onclick = () => {
    const selected = new Set([...el('candidates').querySelectorAll(':checked')].map(input=>input.value));
    const calls = historyCandidates(messages.values(),state.jobs).filter(c=>selected.has(c.id));
    if (!calls.length) return status('Select new calls to import. Existing calls are skipped.');
    if (!confirm('Import ' + calls.length + ' historical calls to ' + account.user.email + '?')) return;
    state.jobs.push(...calls);
    state.jobs.sort((a,b)=>b.received-a.received);
    selectCall(calls[0].id);
    renderJobSelect();
    renderInvoice();
    persistState();
    preview();
    status('Added ' + calls.length + ' call(s). Review each draft against the applicable rate sheet.');
  };
}
