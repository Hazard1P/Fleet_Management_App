const dispatchAddress = 'Dispatch@rustystowingltd.com';

function dispatchMessage(mail) {
  const helpers=typeof module==='undefined' ? {invoiceRecipient,decodeBody} : require('./gmail');
  const headers = mail.payload?.headers || [];
  const field = name=>headers.filter(h=>h.name.toLowerCase()===name).map(h=>h.value).join(', ');
  const address = dispatchAddress.toLowerCase();
  const sent = mail.labelIds?.includes('SENT');
  if (mail.labelIds?.some(label=>['DRAFT','TRASH','SPAM'].includes(label))) return null;
  const parties = sent ? field('to').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/) : [field('from')];
  if (!parties.some(mailFrom=>helpers.invoiceRecipient({mailFrom}).toLowerCase()===address)) return null;
  const parent = field('message-id').trim();
  const refs = field('references').match(/<[^<>\s@]+@[^<>\s@]+>/g) || [];
  const replyHeaders = mail.threadId && /^<[^<>\s@]+@[^<>\s@]+>$/.test(parent) ?
    ['In-Reply-To: '+parent,'References: '+[...refs,parent].join('\r\n ')] : null;
  return {id:mail.id,threadId:mail.threadId,replyHeaders,subject:field('subject').replace(/[\r\n]+/g,' '),
    direction:sent?'Sent':'Received',at:Number(mail.internalDate),text:helpers.decodeBody(mail.payload)};
}

if (typeof module!=='undefined') module.exports={dispatchAddress,dispatchMessage};

function wireMail() {
  let linked=false, generation=0;
  const el=id=>document.getElementById(id);
  const status=text=>{el('syncInfo').textContent=text;account.callInbox?.notice(text);};
  const feedback=text=>{el('mailStatus').textContent=text;};
  const messages=new Map();
  let token,expiry,cursor,reply,busy=false,direction='All';
  function compose(item) {
    reply=item;
    el('composeTitle').textContent=item?'Reply to dispatch':'New message to dispatch';
    el('subject').readOnly=Boolean(item);
    el('subject').value=item?.subject || '';
    el('cancelReply').hidden=!item;
    feedback('');
  }
  function render() {
    const box=el('dispatchList');
    const open=new Set([...box.querySelectorAll('details[open]')].map(row=>row.dataset.id));
    box.replaceChildren();
    el('mailFilters').replaceChildren();
    for (const name of ['All','Received','Sent']) {
      const button=createElement('button',{className:'secondary',textContent:name});
      button.setAttribute('aria-pressed',String(direction===name));
      button.onclick=()=>{ direction=name; render(); };
      el('mailFilters').append(button);
    }
    for (const item of [...messages.values()].sort((a,b)=>b.at-a.at)) {
      if (direction!=='All' && item.direction!==direction) continue;
      const row=createElement('details',{open:open.has(item.id)});
      row.dataset.id=item.id;
      const summary=createElement('summary');
      summary.append(createElement('small',{textContent:item.direction+' · '+new Date(item.at).toLocaleString()}),
        createElement('strong',{textContent:item.subject || '(No subject)'}));
      row.append(summary,createElement('p',{textContent:item.text || 'No readable text. Check Gmail for attachments.'}));
      const linked=state.jobs.find(job=>job.messageId===item.id || job.mailIds?.includes(item.id));
      if (linked) row.append(createElement('a',{className:'linked-call',
        href:'operations.html?call='+encodeURIComponent(linked.id)+'#callMail',textContent:'Open call #'+linked.id+' and replies →'}));
      if (item.replyHeaders) {
        const button=createElement('button',{textContent:'Reply to dispatch',className:'secondary'});
        button.onclick=()=>{
          if (el('dispatchText').value && !confirm('Use the current draft for this reply?')) return;
          compose(item);
          el('dispatchText').focus();
        };
        row.append(button);
      }
      box.append(row);
    }
    if (!box.children.length && (token || linked)) box.textContent='No matching messages loaded.';
    el('olderMail').hidden=!cursor;
  }
  function disconnect() {
    clearTimeout(expiry);
    token=cursor=null;
    account.callInbox?.manual(null);
    messages.clear();
    el('compose').reset();
    compose(null);
    render();
    el('connect').disabled=!account.user;
    el('disconnect').disabled=el('send').disabled=el('sync').disabled=true;
    if (linked) { refresh(); return; }
    status(account.user?'Connect Gmail to read and send dispatch messages.':'Sign in with Google to view dispatch messages.');
  }
  async function gmail(path,options={}) {
    const session=token;
    if (!session || account.lock || account.blocked) throw Error('Reconnect Gmail.');
    if(options.method==='POST') {await checkSendAccount();if(token!==session)throw Error('Gmail session changed.');}
    const res=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+path,{
      ...options,headers:{Authorization:'Bearer '+session,'Content-Type':'application/json'}});
    if (token!==session) throw Error('Gmail session changed.');
    if (res.status===401) disconnect();
    if (res.status===404 && !options.method) return null;
    if (!res.ok) throw Error('Gmail request failed ('+res.status+'). Check permissions and reconnect.');
    const result=await res.json();
    if (token!==session) throw Error('Gmail session changed.');
    return result;
  }
  async function refresh(older=false) {
    if ((!token && !linked) || busy) return;
    const run=generation;
    busy=true;
    const session=token;
    el('sync').disabled=el('olderMail').disabled=true;
    try {
      status('Checking dispatch mail…');
      if (!token) {
        const page=await api('background',{action:'dispatch',cursor:older ? cursor : undefined});
        if (run!==generation || token) return;
        if (!page.messages) throw Error('Reconnect background Gmail.');
        for (const item of page.messages) messages.set(item.id,item);
        if (older || !cursor) cursor=page.nextPageToken;
        render();
        status('Inbox synced · '+new Date().toLocaleTimeString()+' · Connect Gmail to send.');
        return;
      }
      const params=new URLSearchParams({maxResults:'20',q:'-in:drafts {from:'+dispatchAddress+' to:'+dispatchAddress+'}'});
      if (older && cursor) params.set('pageToken',cursor);
      const list=await gmail('messages?'+params);
      const items=(list.messages || []).filter(item=>!messages.has(item.id));
      for (let i=0;i<items.length;i+=4) {
        await Promise.all(items.slice(i,i+4).map(async({id})=>{
          const mail=await gmail('messages/'+encodeURIComponent(id)+'?format=full');
          const item=mail && dispatchMessage(mail);
          if (item && token===session) messages.set(id,item);
        }));
      }
      if (token!==session) return;
      if (older || !cursor) cursor=list.nextPageToken;
      render();
      status('Checked '+new Date().toLocaleTimeString()+' · '+messages.size+' messages loaded');
    } catch (error) { if (run===generation && token===session) status(error.message); }
    finally { busy=false; el('sync').disabled=el('olderMail').disabled=!token && !linked; }
  }
  account.dispatchInbox=ready=>{
    if (linked===ready) return;
    linked=ready;
    generation++;
    if (!token) {
      if (ready) refresh();
      else disconnect();
    }
  };
  disconnect();
  el('connect').onclick=()=>{
    if (!account.user || !window.google?.accounts?.oauth2) return status('Google is loading. Try again.');
    el('connect').disabled=true;
    const fail=text=>{ el('connect').disabled=false; status(text); };
    google.accounts.oauth2.initTokenClient({
      client_id:account.clientId,hint:account.user.email,include_granted_scopes:false,
      scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
      error_callback:()=>fail('Gmail permission window closed.'),
      callback:async result=>{
        if (!result.access_token) return fail('Authorize Gmail read and send access.');
        try { await checkMailbox(result.access_token); } catch(error) { return fail(error.message); }
        token=result.access_token;
        account.callInbox?.manual(gmail);
        expiry=setTimeout(disconnect,result.expires_in*1000);
        el('disconnect').disabled=el('send').disabled=false;
        refresh();
      },
    }).requestAccessToken();
  };
  el('disconnect').onclick=disconnect;
  el('sync').onclick=()=>refresh();
  el('olderMail').onclick=()=>refresh(true);
  el('cancelReply').onclick=()=>compose(null);
  el('compose').onsubmit=async event=>{
    event.preventDefault();
    if (!token || el('send').disabled) return;
    const subject=reply ? reply.subject : el('subject').value.trim();
    const body=el('dispatchText').value.trim();
    if (!body || (!reply && !subject)) return feedback('Enter a subject and message.');
    if (!confirm(['From '+account.user.email,'To '+dispatchAddress,subject,'',body,'','Send email?'].join('\n'))) return;
    const payload={raw:encodeEmail(dispatchAddress,subject,body,reply?.replyHeaders)};
    if (reply) payload.threadId=reply.threadId;
    el('send').disabled=true;
    try {
      const result=await gmail('messages/send',{method:'POST',body:JSON.stringify(payload)});
      if (result.id) messages.set(result.id,{id:result.id,at:Date.now(),direction:'Sent',subject,text:body});
      if (el('dispatchText').value.trim()===body) { el('dispatchText').value=''; compose(null); }
      feedback('Sent to '+dispatchAddress);
      direction='All';
      render();
      refresh();
    } catch { feedback('Send could not be confirmed. Check Gmail Sent before retrying.'); }
    finally { el('send').disabled=!token; }
  };
  document.addEventListener('callchange',()=>{ if (messages.size) render(); });
  const check=()=>{if(!document.hidden) refresh();};
  setInterval(check,60000);
  document.addEventListener('visibilitychange',check);
}
