// Google Identity Services token model. Keep access tokens in this page only.
function parseDispatch(raw) {
  const text = raw.replace(/\s+/g, ' ').trim();
  const header = text.match(/\b(\d+)\s+(\d+)\s+([^:]+)::/);
  if ((text.match(/\b\d+\s+\d+\s+[^:]+::/g) || []).length > 1)
    throw Error('Multiple calls detected. Paste only the current call.');
  const fields = text.split(/::+|:(?=PHONE#)/i).map(s => s.trim());
  const get = pattern => fields.find(s => pattern.test(s))?.replace(pattern, '').trim() || '';
  const [vehicle, vin = ''] = get(/^Vehicle Info:\s*/i).split(/\s*\/\s*/);
  const billTo = get(/^Bill to\s*-?\s*/i).replace(/[\]>]+$/, '');
  const provider = Object.keys(typeof module === "undefined" ? defaultRates : require("./rates").defaultRates).find(p =>
    (header?.[3] + ' ' + billTo).toLowerCase().includes(p.toLowerCase()));
  const i = fields.findIndex(s => /^Pickup at/i.test(s));
  const location = get(/^Pickup at\s*/i);
  if (!header || !location) throw Error('Expected two reference numbers and a pickup address.');
  return {
    id: header[2], reference: header[1] + ' ' + header[3], provider: provider || '',
    customer: get(/^RO Info:\s*/i), phone: get(/^PHONE#?\s*:?\s*/i),
    vehicle, vin, location, access: /^Tow to/i.test(fields[i+1]) ? '' : fields[i+1] || '',
    destination: get(/^Tow to\s*-?\s*/i), billTo,
  };
}

function decodeBody(part) {
  if (part.filename) return '';
  if (['text/plain','text/html'].includes(part.mimeType) && part.body?.data) {
    const binary = atob(part.body.data.replace(/-/g, '+').replace(/_/g, '/'));
    const decoded = new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
    if (part.mimeType === 'text/plain') return decoded;
    // Never insert email HTML into a document or fetch its embedded resources.
    return decoded.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&');
  }
  if (part.mimeType === 'multipart/alternative') {
    const plain = part.parts?.find(p => p.mimeType === 'text/plain');
    if (plain?.body?.data) return decodeBody(plain);
  }
  return (part.parts || []).map(decodeBody).filter(Boolean).join('\n');
}

// A thread can contain several calls. Only a provider and exact call number
// identify a candidate. A conflicting VIN or replay must never rewrite it.
function dispatchConflict(jobs, data, source) {
  const job = jobs.find(j => j.id === data.id);
  if (source && jobs.some(j => j.messageId === source.messageId || j.mailIds?.includes(source.messageId)))
    return 'Already imported';
  if (source?.data && (data.id !== source.data.id || (source.data.provider && data.provider !== source.data.provider)))
    return 'Email call number or provider changed';
  if (!job) return '';
  if (job.provider !== data.provider) return 'Provider mismatch';
  if (job.vin && data.vin && job.vin.toUpperCase() !== data.vin.toUpperCase()) return 'VIN mismatch';
  if (source && source.received <= (job.mailAt || (job.messageId && job.received) || 0))
    return 'Older or simultaneous email';
  return '';
}

function saveDispatch(jobs, data, source, now = Date.now()) {
  const conflict = dispatchConflict(jobs, data, source);
  if (conflict) throw Error(conflict);
  let job = jobs.find(j => j.id === data.id);
  if (!job) {
    job = {received:source?.received || now, status:'Received', invoiceStatus:'Draft', eta:'Pending', notes:''};
    jobs.unshift(job);
  }
  for (const [key,value] of Object.entries(data)) {
    if (value || !(key in job)) job[key] = value;
  }
  if (source) {
    if (!job.originalFrom && !(job.mailIds?.length > 1)) job.originalFrom = job.messageId ? job.mailFrom : source.mailFrom;
    job.mailIds = [...new Set([...(job.mailIds || []),job.messageId,source.messageId].filter(Boolean))];
    job.messageId = source.messageId;
    job.mailAt = source.received;
    job.mailFrom = source.mailFrom;
  }
  return job;
}

function wireMail() {
  const el = id => document.getElementById(id);
  const status = text => { el('mailStatus').textContent = text; };
  let token, selected, expiry;
  el('client').parentElement.hidden = Boolean(account.user);
  el('client').value = account.clientId || localStorage.getItem('gmailClient') || '';

  function disconnect() {
    clearTimeout(expiry);
    token = selected = null;
    inbox.clear();
    scan = null;
    showInbox();
    el('source').textContent = '';
    el('syncInfo').textContent = 'Gmail disconnected';
    el('messages').replaceChildren();
    el('review').replaceChildren();
    el('raw').value = '';
    el('sync').disabled = el('send').disabled = el('disconnect').disabled = true;
    el('connect').disabled = false;
    status('Disconnected. Connect again to refresh access.');
  }

  async function gmail(path, options = {}) {
    if (!token) throw Error('Connect Gmail first.');
    const session = token;
    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path, {
      ...options, headers: {Authorization: 'Bearer ' + token, 'Content-Type':'application/json'},
    });
    if (token !== session) throw Error('Gmail session changed.');
    if (response.status === 401 && token) disconnect();
    if (!response.ok) throw Error('Gmail request failed (' + response.status + '). Check permissions and reconnect.');
    const result = await response.json();
    if (token !== session) throw Error("Gmail session changed.");
    return result;
  }

  const inbox = new Map();
  let scan;
  const addressKey = 'dispatchEmail:' + account.user?.owner;
  if (account.user) el('recipient').value = localStorage.getItem(addressKey) || el('recipient').defaultValue;
  let dispatchAddress = el('recipient').value;
  function showInbox() {
    const recipient = el('recipient');
    const replying = el('kind').value!=='message';
    el('subject').parentElement.hidden = replying;
    if (!recipient.readOnly) dispatchAddress = recipient.value;
    recipient.readOnly = replying;
    recipient.value = replying ? invoiceRecipient(getInvoiceJob()) : dispatchAddress;
    el('addressLabel').textContent = replying ? 'Original call sender' : 'Dispatch email';
    const current = getInvoiceJob()?.id;
    el('sendingCall').textContent = el('kind').value === 'message' ? 'No call details included' :
      current ? 'Reply to original email for call ' + current : 'Choose a call below';
    if (replying && !recipient.value) el('sendingCall').textContent = 'No single original sender found. Check Gmail history.';
    el('messages').replaceChildren();
    let pending = 0, first;
    const entries = Array.from(inbox.values()).sort((a,b) => b.received - a.received);
    for (const item of entries) {
      const {data, received, mailFrom, subject, body, messageId} = item;
      const job = state.jobs.find(j => j.id === data?.id);
      const reason = data ? dispatchConflict(state.jobs, data, item) : 'Check format';
      const match = job && current === job.id && !reason;
      const label = reason || (job ? 'Update' : 'New call');
      const button = createElement('button', {
        className:match ? 'match' : '',
        textContent:[label, data?.id, data?.customer, new Date(received).toLocaleString(), mailFrom, subject].filter(Boolean).join(' · '),
      });
      button.onclick = () => {
        selected = item;
        el('source').textContent = mailFrom + ' · ' + new Date(received).toLocaleString();
        el('raw').value = body;
        el('review').replaceChildren();
        if (data) review();
        else status('Unable to identify this call. Verify the full email before manual entry.');
        el('source').scrollIntoView({block:'start'});
      };
      if (match) { pending++; first ||= button; }
      el('messages').append(button);
    }
    const alert = el('updates');
    alert.hidden = !pending;
    alert.textContent = pending + ' pending for ' + current + ' · Review newest';
    alert.onclick = () => { el('exceptions').open = true; first?.click(); };

  }
  document.addEventListener('callchange', showInbox);

  el('kind').onchange = showInbox;
  showInbox();
  const refresh = ()=>{ if (!document.hidden) scan?.(); };
  setInterval(refresh,60000);
  document.addEventListener('visibilitychange',refresh);

  el('connect').onclick = () => {
    const client_id = el('client').value.trim();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(client_id)) return status('Enter your Google web client ID. See README for setup.');
    localStorage.setItem('gmailClient', client_id);
    if (!window.google?.accounts?.oauth2) {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.onload = () => status('Ready. Click Connect Gmail again to authorize.');
      script.onerror = () => status('Google sign-in unavailable. Check your connection.');
      document.head.append(script);
      return;
    }
    google.accounts.oauth2.initTokenClient({
      client_id, scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
      hint: account.user?.email,
      callback: async result => {
        if (!result.access_token) return status('Gmail access was not granted.');
        if (account.user) {
          try { await checkMailbox(result.access_token); }
          catch (error) { return status(error.message); }
        }
        token = result.access_token;
        expiry = setTimeout(disconnect, result.expires_in * 1000);
        el('connect').disabled = true;
        el('send').disabled = el('disconnect').disabled = false;
        el('sync').disabled = false;
        status('Connected. Review the recipient before sending.');
        const session = token;
        scan = mailboxScanner(gmail,text=>{
          if (session === token) el('syncInfo').textContent = text;
        },messages=>{
          const saved = new Set(state.jobs.flatMap(j=>[j.messageId,...(j.mailIds || [])]));
          for (const [id,item] of messages) if (!saved.has(id)) inbox.set(id,item);
          showInbox();
        });
        scan();
      },
      error_callback: () => status('Sign-in closed or blocked. Try again.'),
    }).requestAccessToken();
  };
  el('disconnect').onclick = disconnect;
  el('sync').onclick = () => scan?.();
  el('raw').oninput = () => { selected = null; el('source').textContent = ''; el('review').replaceChildren(); };
  el('parse').onclick = review;
  el('linkNote').onclick = () => {
    const job = getInvoiceJob();
    const text = el('raw').value.trim();
    if (!job || !text) return status('Select a call and provide message text.');
    if (selected?.data && selected.data.id !== job.id) return status('Choose the matching call first.');
    if (!confirm('Share this text with the operator of ' + job.id + ' · ' + job.customer + '?')) return;
    postMessageToCall(job, text, 'Office · forwarded');
    el('conversation').open = true;
    status('Posted to ' + job.id);
  };

  function review() {
    const box = el('review');
    box.replaceChildren();
    let data;
    try { data = parseDispatch(el('raw').value); }
    catch (error) { return status(error.message); }
    const existing = state.jobs.find(j => j.id === data.id);
    const conflict = dispatchConflict(state.jobs, data, selected);
    if (conflict) return status(conflict + ' · No changes made.');
    status(existing ? 'Review changes to ' + data.id + '. Empty fields keep their previous values.' :
      'New call · Verify sender, references and addresses.');
    for (const [name, value] of Object.entries(data)) {
      const label = createElement('label', {textContent: name === 'id' ? 'Call ID' : name});
      const input = createElement(name === 'provider' ? 'select' : 'input');
      if (name === 'provider') for (const p of ['', ...Object.keys(defaultRates)]) input.add(new Option(p,p));
      input.value = value;
      if (selected && (name === 'id' || (name === 'provider' && value))) input.disabled = true;
      if (existing?.[name] && existing[name] !== value)
        label.append(createElement('small', {textContent:(value ? 'Previous · ' : 'Keeping · ') + existing[name]}));
      input.oninput = () => { data[name] = input.value.trim(); };
      label.append(input);
      box.append(label);
    }
    const save = createElement('button', {textContent:existing ? 'Update call ' + existing.id : 'Save call'});
    save.onclick = () => {
      const job = state.jobs.find(j => j.id === data.id);
      if (!data.provider || !data.id || !(data.customer || job?.customer) || !data.location)
        return status('Complete call ID, provider, customer and pickup.');
      if (job && !confirm('Update ' + job.id + ' for ' + job.customer + '? Existing timing and charges will stay.')) return;
      try { saveDispatch(state.jobs, data, selected); }
      catch (error) { return status(error.message); }
      el('source').textContent = '';
      selectCall(data.id);
      addActivity(data.id + ' · call ' + (job ? 'updated' : 'created'));
      renderJobSelect();
      renderInvoice();
      renderJobs();
      renderSnapshot();
      box.replaceChildren();
      el('raw').value = '';
      selected = null;
      status('Saved call ' + data.id);
    };
    box.append(save);
  }

  el('compose').onsubmit = async event => {
    event.preventDefault();
    if (!token || el('send').disabled) return;
    const job = getInvoiceJob();
    const to = el('recipient').value.trim();
    const standalone = el('kind').value === 'message';
    const note = el('dispatchText').value.trim();
    if (standalone && !note) return status('Write a message first.');
    if (!standalone && !job) return status('Choose a call below.');
    const billing = el('kind').value === 'invoice';
    if (billing) {
      const problem = invoiceProblem(job);
      if (problem || !to || to!==invoiceRecipient(job)) return status(problem || 'Check the original sender.');
    }
    const invoice = billing && job.revenue;
    const details = standalone ? '' : billing ? invoiceText(job) :
      [job.id + ' · ' + job.status,job.customer,job.location,callDetails(job),
       ...callRows(job).map(row=>row.join(' · ')),'Status update only'].join('\r\n');
    const body = [note,details].filter(Boolean).join('\r\n\r\n');
    el('send').disabled = true;
    try {
      const reply = standalone ? null : await callReply(job,gmail,body);
      if (reply && (job!==getInvoiceJob() || (billing && (invoice!==job.revenue || invoiceProblem(job)))))
        return status('Call changed. Review it again.');
      const subject = el('subject').value.trim() || 'Message for dispatch';
      if (reply ? !confirmReply(job,reply,body) :
          !confirm(['From ' + (account.user?.email || 'connected Gmail'), 'To ' + to,subject,'',body].join('\n'))) return;
      const payload = reply?.payload || {raw:encodeEmail(to,subject,body)};
      await gmail('messages/send', {method:'POST', body:JSON.stringify(payload)});
      if (billing) recordInvoiceSend(job,invoice,reply);
      status('Sent to ' + (reply?.to || to));
      if (el('dispatchText').value.trim() === note) el('dispatchText').value = '';
      el('subject').value = '';
      el('kind').value = 'message';
      showInbox();
      if (account.user && standalone) {
        try { localStorage.setItem(addressKey,to); }
        catch { status('Sent to ' + to + '. Address could not be saved on this device.'); }
      }
    } catch (error) { status(error.message); }
    finally { el('send').disabled = !token; }
  };
}

async function checkMailbox(token) {
  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile',
    {headers:{Authorization:'Bearer ' + token}});
  if (!response.ok) throw Error('Gmail access failed. Check the Gmail API and permissions.');
  const profile = await response.json();
  if (profile.emailAddress?.toLowerCase() !== account.user.email.toLowerCase())
    throw Error('Choose the same Gmail address as your signed-in account.');
}

if (typeof module !== 'undefined') module.exports = {parseDispatch,decodeBody};

function encodeEmail(to,subject,body,replyHeaders=[]) {
    const encode = text => btoa(Array.from(new TextEncoder().encode(text), n => String.fromCharCode(n)).join(''));
    const encodedSubject = (subject.match(/.{1,10}/gu) || [])
      .map(chunk=>'=?UTF-8?B?' + encode(chunk) + '?=').join('\r\n ');
    const message = ['To: ' + to, 'Subject: ' + encodedSubject, ...replyHeaders, 'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 8bit', '', body].join('\r\n');
    return encode(message)
      .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

let invoiceSending = false;

function invoiceRecipient(job) {
  if (!job) return '';
  const header = job.originalFrom || (job.mailIds?.length>1 ? '' : job.mailFrom);
  if (!header || /[\r\n]/.test(header)) return '';
  const address = header.trim().match(/^(?:(?:"[^"]*"|[^@<>,;"]*)\s*<([^<>]+)>|([^<>]+))$/);
  const email = address?.[1] || address?.[2] || '';
  return /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email) ? email : '';
}

function invoiceProblem(job) {
  if (!account.user) return 'Sign in with your Google account.';
  if (!completedCall(job) || (job.events?.length && job.events.at(-1).phase!=='Stop')) return 'Complete the call first.';
  if (!invoiceRecipient(job)) return 'Check the original sender in Gmail.';
  const {lines,total} = calculateTotal();
  if (!job.revenue || !lines.length || invoiceChanged(job,lines) || job.revenue.total!==total)
    return 'Review the rates and save your invoice first.';
  if (account.blocked || pendingCalls().some(change=>change.call.id===job.id))
    return 'Wait for this invoice to sync to your account, then retry.';
  return '';
}

function invoiceText(job) {
  const {details,lines,times,total} = job.revenue;
  const d = details || job;
  return ['Tonks Towing · Invoice ' + job.id, 'Provider · ' + d.provider,
    d.billTo && 'Bill to · '+d.billTo,d.reference,d.customer,d.vehicle,
    d.location && 'Pickup · '+d.location,d.destination && 'Destination · '+d.destination,
    ...(times || []).map(row=>row.join(' · ')),
    ...lines.map(l=>l.label+' · '+(l.type==='percent' ? Number((100*l.amount).toFixed(4))+'%' :
      Number(l.qty.toFixed(6))+' × '+formatCurrency(l.amount))+' = '+formatCurrency(l.subtotal)),
    'Total CAD · '+formatCurrency(total)].filter(Boolean).join('\r\n');
}

function recordInvoiceSend(job,invoice,reply) {
  if (!state.jobs.includes(job) || job.revenue!==invoice) return;
  job.invoiceSent = {to:reply.to,at:Date.now(),sourceId:reply.sourceId,threadId:reply.payload.threadId};
  if (job.invoiceStatus!=='Paid') job.invoiceStatus='Invoiced';
  persistState();
  renderInvoice();
  renderJobs();
  renderSnapshot();
}

function sendOperatorInvoice(job) {
  const result = document.querySelector('#invoiceResult');
  const status = text=>{ if (result.dataset.job===job.id) result.textContent=text; };
  if (invoiceSending) return;
  const problem = invoiceProblem(job);
  if (problem) return status(problem);
  if (!window.google?.accounts?.oauth2) return status('Google is loading. Try again.');
  const to = invoiceRecipient(job);
  const invoice = job.revenue;
  const body = invoiceText(job);
  invoiceSending = true;
  const finish = ()=>{
    invoiceSending = false;
    showBilling(getInvoiceJob(),calculateTotal().lines);
  };
  document.querySelector('#emailInvoice').disabled = true;
  const fail = ()=>{ finish(); status('Gmail access was cancelled or unavailable.'); };
  try {
    google.accounts.oauth2.initTokenClient({
      client_id:account.clientId,hint:account.user.email,include_granted_scopes:false,
      scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
      error_callback:fail,
      callback:async response=>{
        const token = response.access_token;
        if (!token) return fail();
        try {
          await checkMailbox(token);
          const reply = await callReply(job,async path=>{
            const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+path,
              {headers:{Authorization:'Bearer '+token}});
            if (!res.ok) throw Error('Cannot open the original call email. Nothing sent.');
            return res.json();
          },body);
          if (job!==getInvoiceJob() || invoice!==job.revenue || invoiceProblem(job) || invoiceRecipient(job)!==to)
            throw Error('Call changed. Review the invoice again.');
          if (!confirmReply(job,reply,body)) return finish();
          const sent = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',{
            method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
            body:JSON.stringify(reply.payload),
          });
          if (!sent.ok) throw Error('Gmail declined the send. Check send permissions.');
          recordInvoiceSend(job,invoice,reply);
          finish();
        } catch (error) { finish(); status(error instanceof TypeError ? 'Check Gmail Sent before retrying.' : error.message); }
      },
    }).requestAccessToken();
  } catch { fail(); }
}

// Gmail's message resource ID, thread ID and RFC Message-ID serve different purposes.
async function callReply(job,read,body) {
  const sourceId = job.mailIds?.[0] || job.messageId;
  if (!sourceId || !/^[a-zA-Z0-9_-]+$/.test(sourceId)) throw Error('No original Gmail message linked. Nothing sent.');
  const mail = await read('messages/'+sourceId+'?format=full');
  const invalid = () => Error('Cannot verify the original call email. Nothing sent.');
  if (mail.id!==sourceId || !mail.threadId || !mail.payload?.headers) throw invalid();
  const header = name=>{
    const matches = mail.payload.headers.filter(h=>h.name.toLowerCase()===name);
    if (matches.length>1) throw invalid();
    const value = (matches[0]?.value || '').replace(/\r?\n[ \t]+/g,' ').trim();
    if (/[\r\n\0]/.test(value)) throw invalid();
    return value;
  };
  let parsed;
  try { parsed = parseDispatch(decodeBody(mail.payload)); } catch { throw invalid(); }
  const from = invoiceRecipient({mailFrom:header('from')});
  const to = invoiceRecipient({mailFrom:header('reply-to') || from});
  const parent = header('message-id');
  if (parsed.id!==job.id || (parsed.provider && parsed.provider!==job.provider) ||
      !from || from.toLowerCase()!==invoiceRecipient(job).toLowerCase() || !to ||
      !/^<[^<>\s@]+@[^<>\s@]+>$/.test(parent)) throw invalid();
  const refs = header('references').match(/<[^<>\s@]+@[^<>\s@]+>/g) || [];
  const chain = [...new Set([...refs,parent])].join('\r\n ');
  const subject = header('subject');
  const raw = encodeEmail(to,subject,body,['In-Reply-To: '+parent,'References: '+chain]);
  return {sourceId,from,to,subject,payload:{threadId:mail.threadId,raw}};
}

function confirmReply(job,reply,body) {
  return confirm(['Reply to call '+job.id,'Original sender · '+reply.from,
    'Subject · '+(reply.subject || '(no subject)'), 'From '+(account.user?.email || 'connected Gmail'),
    'To '+reply.to,'',body,'','Send reply?'].join('\n'));
}
