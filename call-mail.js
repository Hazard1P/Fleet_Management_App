// Keep conversations in this view only. A changed call, grant or account invalidates pending reads.
function wireCallMail() {
  const panel = document.querySelector('#callMail');
  if (!panel || !account.user) return;
  panel.hidden=false;
  const status=panel.querySelector('[role=status]');
  const list=panel.querySelector('.conversation');
  const connect=panel.querySelector('.connect-mail');
  const refresh=panel.querySelector('.refresh-mail');
  const older=panel.querySelector('.older-mail');
  const form=panel.querySelector('form');
  const draft=form.querySelector('textarea');
  const send=form.querySelector('button');
  const feedback=form.querySelector('output');
  const messages=new Map();
  let manual,background=false,key,revision=0,busy=false,cursor;
  const identity=job=>JSON.stringify([job?.id,job?.dispatchNumber,job?.provider,job?.originalMessageId,job?.originalThreadId,job?.mailIds,job?.messageId,job?.mailThreadIds,job?.originalFrom,job?.mailFrom]);
  const connected=()=>Boolean(manual || background);
  connect.onclick=()=>document.querySelector('#scan, #connect')?.click();

  function render() {
    const opened=new Set([...list.querySelectorAll('details[open]')].map(row=>row.dataset.id));
    list.replaceChildren();
    for (const item of [...messages.values()].sort((a,b)=>b.at-a.at)) {
      const row=createElement('details',{className:item.direction==='Sent'?'outgoing':'incoming',open:opened.has(item.id)});
      row.dataset.id=item.id;
      const heading=createElement('summary');
      heading.append(createElement('small',{textContent:item.direction+' · '+new Date(item.at).toLocaleString()}),
        createElement('strong',{textContent:item.subject || '(No subject)'}));
      row.append(heading,createElement('small',{textContent:item.party}),
        createElement('p',{textContent:item.text || 'Open Gmail to view attachments.'}));
      list.append(row);
    }
    older.hidden=!cursor;
    status.textContent=messages.size ? messages.size+(messages.size===1 ? ' message' : ' messages')+' · Newest first' : 'No matching messages found.';
  }

  async function load(more=false) {
    const job=getInvoiceJob();
    if (!panel.open || !connected() || !job || busy) return;
    const run=revision;
    busy=refresh.disabled=older.disabled=true;
    status.textContent='Checking Gmail for call '+(job.dispatchNumber || job.id)+'…';
    try {
      const pageToken=more ? cursor : undefined;
      const page=manual ? await callMail.page(job,manual,pageToken) :
        await api('background',{action:'conversation',id:job.id,cursor:pageToken});
      if (revision!==run) return;
      if (!page.messages) throw Error();
      if (more || !messages.size || !cursor) cursor=page.cursor;
      for (const item of page.messages) messages.set(item.id,item);
      render();
    } catch (error) {
      if (revision!==run) return;
      status.textContent=error.reason==='RECONNECT' ? 'Reconnect Gmail to see this conversation.' :
        error.status===404 ? 'Wait for this call to sync, then refresh.' : 'Could not load messages. Refresh to retry.';
    } finally {
      if (revision===run) busy=refresh.disabled=older.disabled=false;
    }
  }

  function select(force=false) {
    const job=getInvoiceJob();
    if (!force && key===identity(job)) return;
    key=identity(job);
    panel.querySelector('summary').textContent=job ? 'Call emails · #'+(job.dispatchNumber || job.id) : 'Call emails';
    revision++;
    cursor=null;
    messages.clear();
    list.replaceChildren();
    busy=refresh.disabled=older.disabled=false;
    older.hidden=true;
    refresh.hidden=!connected();
    connect.hidden=connected();
    status.textContent=connected() ? '' : 'Connect the signed-in Gmail account to read replies.';
    const to=invoiceRecipient(job);
    form.hidden=!connected() || !to || !(job?.originalMessageId || job?.mailIds?.[0] || job?.messageId);
    form.querySelector('label').firstChild.textContent='Reply to original call · '+to;
    if (draft.dataset.id!==job?.id) draft.value='';
    draft.dataset.id=job?.id || '';
    send.disabled=false;
    feedback.textContent='';
    load();
  }
  panel.ontoggle=()=>{ if (panel.open) load(); };
  older.onclick=()=>load(true);
  refresh.onclick=()=>load();
  document.addEventListener('callchange',()=>select());
  const check=()=>{ if (!document.hidden) load(); };
  setInterval(check,60000);
  document.addEventListener('visibilitychange',check);

  form.onsubmit=async event=>{
    event.preventDefault();
    const job=getInvoiceJob();
    const run=revision;
    const body=draft.value.trim();
    if (!body || send.disabled || form.hidden || !job) return;
    const current=()=>run===revision && getInvoiceJob()===job && body===draft.value.trim();
    send.disabled=true;
    feedback.textContent='Checking the original email…';
    try {
      const result=await sendCallReply(job,body,current);
      if (revision!==run) return;
      if (!result) { feedback.textContent='Reply cancelled.'; return; }
      if (current()) draft.value='';
      messages.set(result.id,result);
      render();
      feedback.textContent='Sent to '+result.party;
    } catch (error) {
      if (revision===run) feedback.textContent=error.message;
    } finally { if (revision===run) send.disabled=false; }
  };
  select();
  if (location.hash==='#callMail' && !location.search.includes('call=')) {
    panel.open=true;
    panel.scrollIntoView();
  }
  return {
    async historyPage(job,cursor) {
      if (manual) return callMail.page(job,manual,cursor);
      if (!background) throw Error('Connect Gmail first.');
      return api('background',{action:'conversation',id:job.id,cursor});
    },
    notice(text) { if (!connected() && panel.open) status.textContent=text; },
    manual(read) { manual=read; select(true); },
    background(ready) {
      if (background===ready) return;
      background=ready;
      if (!manual) select(true);
    },
  };
}

// Reuse the operator's short-lived Gmail permission in memory for milestone updates only.
let updateGrant;
// Never use the read-only background grant or accept an arbitrary recipient.
async function sendCallReply(job,body,current,{milestone=false,automatic=false}={}) {
  if (!window.google?.accounts?.oauth2) throw Error('Google is loading. Try again.');
  const owner=account.user.owner;
  const cached=milestone && updateGrant?.owner===owner && updateGrant.until>Date.now();
  const grant=cached ? updateGrant : await new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('Gmail permission cancelled or unavailable.'));
    google.accounts.oauth2.initTokenClient({
      client_id:account.clientId,hint:account.user.email,include_granted_scopes:false,
      scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
      error_callback:fail,callback:result=>result.access_token ? resolve({
        owner,token:result.access_token,until:Date.now()+Math.max(0,Number(result.expires_in || 0)-60)*1000
      }) : fail(),
    }).requestAccessToken();
  });
  const token=grant.token;
  try { await checkMailbox(token); }
  catch (error) { if (milestone) updateGrant=null; throw error; }
  if (milestone) updateGrant=grant;
  const headers={Authorization:'Bearer '+token};
  const base='https://gmail.googleapis.com/gmail/v1/users/me/';
  const reply=await callReply(job,async path=>{
    const response=await fetch(base+path,{headers});
    if (!response.ok) throw Error('Cannot open the original call email.');
    return response.json();
  },body,milestone);
  if (!current() || account.blocked) throw Error('Call or message changed. Review before sending.');
  if (!(milestone && automatic) && !confirmReply(job,reply,body)) return null;
  await checkSendAccount(owner);
  if(!current())throw Error('Call changed. Nothing sent.');
  try {
    const response=await fetch(base+'messages/send',{method:'POST',
      headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(reply.payload)});
    const result=await response.json();
    if (!response.ok || !result.id) throw Error();
    return {id:result.id,at:Date.now(),party:reply.to,direction:'Sent',subject:reply.subject,text:body};
  } catch { throw Error('Send unconfirmed. Check Gmail Sent before retrying.'); }
}
