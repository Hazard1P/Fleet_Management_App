// Google Identity Services token model. Keep access tokens in this page only.
function parseDispatch(raw) {
  const text = raw.replace(/\s+/g, ' ').trim();
  const header = text.match(/\b(\d+)\s+(\d+)\s+([^:]+)::/);
  const fields = text.split(/::+|:(?=PHONE#)/i).map(s => s.trim());
  const get = pattern => fields.find(s => pattern.test(s))?.replace(pattern, '').trim() || '';
  const [vehicle, vin = ''] = get(/^Vehicle Info:\s*/i).split(/\s*\/\s*/);
  const billTo = get(/^Bill to\s*-?\s*/i).replace(/[\]>]+$/, '');
  const provider = Object.keys(defaultRates).find(p =>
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

function wireMail() {
  const el = id => document.getElementById(id);
  const status = text => { el('mailStatus').textContent = text; };
  let token, selected, expiry;
  el('client').value = localStorage.getItem('gmailClient') || '';

  function disconnect() {
    clearTimeout(expiry);
    token = selected = null;
    el('messages').replaceChildren();
    el('review').replaceChildren();
    el('raw').value = '';
    el('sync').disabled = el('send').disabled = el('disconnect').disabled = true;
    el('connect').disabled = false;
    status('Disconnected. Connect again to refresh access.');
  }

  async function gmail(path, options = {}) {
    if (!token) throw Error('Connect Gmail first.');
    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path, {
      ...options, headers: {Authorization: 'Bearer ' + token, 'Content-Type':'application/json'},
    });
    if (response.status === 401) disconnect();
    if (!response.ok) throw Error('Gmail request failed (' + response.status + '). Check permissions and reconnect.');
    return response.json();
  }

  async function sync() {
    const session = token;
    el('sync').disabled = true;
    el('messages').replaceChildren();
    status('Checking inbox…');
    try {
      const q = encodeURIComponent('in:inbox "Pickup at"');
      const list = await gmail('messages?maxResults=10&q=' + q);
      for (const item of list.messages || []) {
        if (session !== token) return;
        const message = await gmail('messages/' + encodeURIComponent(item.id) + '?format=full');
        if (session !== token) return;
        const body = decodeBody(message.payload);
        const header = name => message.payload.headers.find(h => h.name.toLowerCase() === name)?.value || '';
        const received = Number(message.internalDate);
        const button = createElement('button', {textContent: new Date(received).toLocaleString() + ' · ' + header('from') + ' · ' + header('subject')});
        button.onclick = () => {
          selected = {received, messageId:message.id};
          el('raw').value = body || message.snippet;
          el('review').replaceChildren();
          if (body) review();
          else status('No readable body. Paste the full dispatch before review.');
        };
        el('messages').append(button);
      }
      status('Latest matches · ' + el('messages').childElementCount + ' · Refresh to check for updates.');
    } catch (error) { status(error.message); }
    finally { el('sync').disabled = !token; }
  }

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
      callback: result => {
        if (!result.access_token) return status('Gmail access was not granted.');
        token = result.access_token;
        expiry = setTimeout(disconnect, result.expires_in * 1000);
        el('connect').disabled = true;
        el('send').disabled = el('disconnect').disabled = false;
        sync();
      },
      error_callback: () => status('Sign-in closed or blocked. Try again.'),
    }).requestAccessToken();
  };
  el('disconnect').onclick = disconnect;
  el('sync').onclick = sync;
  el('raw').oninput = () => { selected = null; el('review').replaceChildren(); };
  el('parse').onclick = review;

  function review() {
    const box = el('review');
    box.replaceChildren();
    let data;
    try { data = parseDispatch(el('raw').value); }
    catch (error) { return status(error.message); }
    status('Verify both references, addresses, provider and sender. Saving an existing ID updates its dispatch details.');
    for (const [name, value] of Object.entries(data)) {
      const label = createElement('label', {textContent: name === 'id' ? 'Call ID' : name});
      const input = createElement(name === 'provider' ? 'select' : 'input');
      if (name === 'provider') for (const p of ['', ...Object.keys(defaultRates)]) input.add(new Option(p,p));
      input.value = value;
      input.oninput = () => { data[name] = input.value.trim(); };
      label.append(input);
      box.append(label);
    }
    const save = createElement('button', {textContent:'Save dispatch'});
    save.onclick = () => {
      if (!data.provider || !data.id || !data.customer || !data.location) return status('Complete call ID, provider, customer and pickup.');
      const job = state.jobs.find(j => j.id === data.id);
      if (job && job.provider !== data.provider) return status('Provider mismatch. Check the call ID.');
      if (job && !confirm('Update ' + job.id + ' for ' + job.customer + '? Existing timing and charges will stay.')) return;
      if (job) Object.assign(job, data, selected && {messageId:selected.messageId});
      else state.jobs.unshift({...data, ...selected, received:selected?.received || Date.now(),
        status:'Awaiting dispatch', invoiceStatus:'Draft', eta:'Pending', notes:''});
      selectCall(data.id);
      addActivity(data.id + ' · dispatch ' + (job ? 'updated' : 'created'));
      renderJobSelect();
      renderInvoice();
      renderJobs();
      renderSnapshot();
      renderWorkflowBoard();
      box.replaceChildren();
      el('raw').value = '';
      selected = null;
      status('Saved call ' + data.id);
    };
    box.append(save);
  }

  el('send').onclick = async () => {
    const job = getInvoiceJob();
    if (!job || !el('recipient').reportValidity()) return status('Choose a call and enter a valid email address.');
    const to = el('recipient').value.trim();
    const billing = el('kind').value === 'invoice';
    const invoice = billing && job.revenue;
    if (billing && !invoice) return status('Apply the reviewed charges to this call first.');
    const body = [job.id + ' · ' + job.status, job.customer, job.location, callDetails(job),
      ...(invoice?.times || callRows(job)).map(row => row.join(' · ')),
      ...(invoice?.lines || []).map(l => l.label + ' · ' + Number(l.qty.toFixed(6)) + ' × ' + formatCurrency(l.amount) + ' = ' + formatCurrency(l.subtotal)),
      invoice ? job.invoiceStatus + ' · Total ' + formatCurrency(invoice.total) : 'Status update only',
    ].join('\r\n');
    if (!confirm('Send to ' + to + '?\n\n' + body)) return;
    const subject = job.id.replace(/[^A-Za-z0-9_-]/g,'');
    const message = ['To: ' + to, 'Subject: Towing ' + (billing ? 'invoice ' : 'update ') + subject, 'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 8bit', '', body].join('\r\n');
    const raw = btoa(Array.from(new TextEncoder().encode(message), n => String.fromCharCode(n)).join(''))
      .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    el('send').disabled = true;
    try {
      await gmail('messages/send', {method:'POST', body:JSON.stringify({raw})});
      status('Sent call ' + job.id);
    } catch (error) { status(error.message); }
    finally { el('send').disabled = !token; }
  };
}
document.addEventListener('DOMContentLoaded', wireMail);
