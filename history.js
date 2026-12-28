// Persist parsed fields and Gmail references only. Message text stays in Gmail.
const mailFields = {
  rfid:'RFID', badgeNumber:'Badge #', fileNumber:'File #', jobNumber:'Job number (accounting)',
  customer:'Customer', phone:'Phone', location:'Pickup', access:'Access / parking',
  destination:'Tow destination', vehicle:'Vehicle', vin:'VIN', billTo:'Bill to', reference:'Reference',
};

// A temporary call keeps its internal ID because photos and active timers use it.
// A Gmail thread alone is insufficient evidence: dispatch may reuse a thread.
function dispatchAliases(messages,existing) {
  const temporary=new Map([...existing].filter(([id])=>id.startsWith('TEMP-')));
  const numbers=new Map();
  for (const m of messages) {
    const id=m.data?.id;
    if (!id || !m.messageId || !m.data.provider || !Number.isFinite(m.received)) continue;
    if (id.startsWith('TEMP-')) {
      if (!temporary.has(id)) temporary.set(id,{...m.data,received:m.received,
        mailFrom:m.mailFrom,mailThreadIds:[m.threadId]});
    } else if (/^\d{1,24}$/.test(id) && !existing.has(id)) {
      if (!numbers.has(id)) numbers.set(id,[]);
      numbers.get(id).push(m);
    }
  }
  const norm=value=>String(value || '').trim().replace(/\s+/g,' ').toUpperCase();
  const aliases=new Map(), counts=new Map();
  for (const [number,items] of numbers) {
    const matches=[];
    for (const job of temporary.values()) {
      if (job.dispatchNumber && job.dispatchNumber!==number) continue;
      if (!job.dispatchNumber && (job.revenue || ['Historical','Completed','Delivered'].includes(job.status))) continue;
      const delay=job.dispatchNumber ? 7*86400000 : 86400000;
      if (!items.every(m=>{
        const same=key=>norm(job[key])===norm(m.data[key]);
        const agrees=key=>!norm(job[key]) || !norm(m.data[key]) || same(key);
        const elapsed=m.received-job.received;
        if (!(elapsed>=0 && elapsed<=delay) || !m.mailFrom || !sameSender(job,m)) return false;
        if (!['vin','customer'].every(agrees) ||
            (job.provider!=='Unassigned' && m.data.provider!=='Unassigned' && !same('provider'))) return false;
        if (job.dispatchNumber) return true;
        if (!elapsed || !agrees('fileNumber') || !m.threadId || !job.mailThreadIds?.includes(m.threadId)) return false;
        return (norm(job.vin) && same('vin')) || (norm(job.fileNumber) && same('fileNumber')) ||
          (norm(job.location) && same('location') && agrees('vehicle')) ||
          (norm(job.vehicle) && same('vehicle') && agrees('location'));
      })) continue;
      matches.push(job.id);
    }
    if (matches.length===1) {
      aliases.set(number,matches[0]);
      counts.set(matches[0],(counts.get(matches[0]) || 0)+1);
    }
  }
  for (const [number,id] of aliases) if (counts.get(id)>1) aliases.delete(number);
  return aliases;

  function sameSender(job,m) {
    return norm(job.originalFrom || job.mailFrom)===norm(m.mailFrom);
  }
}

function reconcileMail(messages,jobs,now=Date.now()) {
  const batch=Array.from(messages);
  const result=reconcileAssignments(batch.filter(m=>!m.noticeOnly),jobs,now);
  const notices=batch.filter(m=>m.change && m.changedId && m.messageId && Number.isFinite(m.received));
  if (!notices.length) return result;
  const records=new Map([...jobs,...result.created,...result.updated].map(j=>[j.id,j]));
  for (const m of notices.sort((a,b)=>a.received-b.received)) {
    const matches=[...records.values()].filter(j=>(j.dispatchNumber || j.id)===m.changedId);
    if (matches.length!==1) continue;
    const job=matches[0];
    if (!job.messageId || !(m.received>=job.received && m.received-job.received<=7*86400000) ||
        m.received<(job.mailAt || job.received) || job.dispatchChange?.at>=m.received ||
        ['Completed','Delivered','Historical'].includes(job.status) ||
        job.invoiceSent || ['Invoiced','Paid'].includes(job.invoiceStatus)) continue;
    const change={kind:m.change,at:m.received};
    if (m.data.id!==m.changedId && records.has(m.data.id)) change.replacement=m.data.id;
    const revised={...job,originalMessageId:job.originalMessageId || job.mailIds?.[0] || job.messageId,originalFrom:job.originalFrom || job.mailFrom,dispatchChange:change,mailAt:m.received,messageId:m.messageId,
      mailIds:[...new Set([job.originalMessageId,...(job.mailIds || []),job.messageId,m.messageId].filter(Boolean))],
      mailThreadIds:[...new Set([...(job.mailThreadIds || []),m.threadId].filter(Boolean))]};
    const list=result.created.includes(job)?result.created:result.updated;
    if (list.includes(job)) list[list.indexOf(job)]=revised;
    else list.push(revised);
    records.set(job.id,revised);
  }
  return result;
}

function reconcileAssignments(messages, jobs, now) {
  const existing = new Map(jobs.map(job=>[job.id,job]));
  const batch=Array.from(messages);
  const aliases=dispatchAliases(batch,existing);
  const claimed = new Map();
  for (const job of jobs) {
    for (const id of [job.originalMessageId,...(job.mailIds || []),job.messageId]) if (id) claimed.set(id,job.id);
  }
  const groups = new Map();
  for (const message of batch) {
    const id = aliases.get(message.data?.id) || message.data?.id;
    if (!id || !message.messageId || !Number.isFinite(message.received) || !message.data.provider) continue;
    if (claimed.has(message.messageId) && claimed.get(message.messageId)!==id) continue;
    claimed.set(message.messageId,id);
    if (!groups.has(id)) groups.set(id,new Map());
    groups.get(id).set(message.messageId,message);
  }

  const created = [], updated = [];
  const norm = value=>String(value || '').trim().replace(/\s+/g,' ').toUpperCase();
  const week = 7*86400000;
  for (const [id,byMessage] of groups) {
    const job = existing.get(id);
    const ids = [...new Set([job?.originalMessageId,...(job?.mailIds || []),job?.messageId].filter(Boolean))];
    const group = [...byMessage.values()].sort((a,b)=>a.received-b.received || a.messageId.localeCompare(b.messageId));
    const first = group[0], latest = group.at(-1);
    // Never join a reused call number across providers, customers, vehicles or service weeks.
    const corrected = new Set((job?.corrections || []).map(change=>change.label));
    const allLinked = group.every(m=>ids.includes(m.messageId));
    const conflict = key=>{
      const original = allLinked && corrected.has(mailFields[key]) ? '' : job?.[key];
      return new Set([original,...group.map(m=>m.data[key])].map(norm).filter(Boolean)).size>1;
    };
    const providers=new Set([job?.provider,...group.map(m=>m.data.provider)].filter(p=>p && p!=='Unassigned'));
    if (providers.size>1 || ['vin','customer'].some(conflict) || latest.received-first.received>week) continue;
    const provider=providers.values().next().value || 'Unassigned';
    const data = {};
    for (const message of group) {
      for (const field of Object.keys(mailFields)) if (message.data[field]) data[field]=message.data[field];
    }
    if (conflict('jobNumber')) delete data.jobNumber;
    const threads = new Set(job?.mailThreadIds || []);
    for (const message of group) if (message.threadId) threads.add(message.threadId);
    const links = threads.size ? {mailThreadIds:[...threads]} : {};
    for (const key of ['location','destination']) {
      if (corrected.has(mailFields[key])) continue;
      const message=group.findLast(m=>m.data[key]);
      const pin=message?.data.pins?.[key];
      const previous=job?.pins?.[key];
      if (!pin || (previous && previous.received>=message.received)) continue;
      const street=group.findLast(m=>m.data[key] && !m.data.pins?.[key]?.coordinateOnly);
      if (pin.coordinateOnly && street && matchingSource(message)) data[key]=street.data[key];
      let address=job?.[key] || data[key];
      if (pin.address!==address && !(pin.coordinateOnly && matchingSource(message))) continue;
      if (previous?.coordinateOnly && previous.address===job[key] && /^[-+0-9., ]+$/.test(job[key]) &&
          pin.coordinateOnly && matchingSource(message)) {
        // A coordinates-only stop has no street name to preserve. Move its
        // displayed coordinates together with the pin on a newer dispatch.
        address=pin.address;
        links[key]=address;
      }
      links.pins ||= {...job?.pins};
      links.pins[key]={...pin,address,messageId:message.messageId,received:message.received};
    }
    function matchingSource(message) {
      return message.threadId && (job?.mailThreadIds || [first.threadId]).includes(message.threadId) &&
        message.mailFrom===(job?.originalFrom || first.mailFrom) && message.received>=(job?.received || first.received);
    }
    const numbered=group.find(m=>aliases.get(m.data.id)===id);
    if (numbered) links.dispatchNumber=numbered.data.id;
    if (!job) {
      const recent = first.received>=now-86400000;
      created.push({...data,id,provider,received:first.received,mailAt:latest.received,
        originalMessageId:first.messageId,originalThreadId:first.threadId,
        mailFrom:latest.mailFrom,originalFrom:first.mailFrom,messageId:latest.messageId,
        mailIds:group.map(m=>m.messageId),...links,status:recent?'Received':'Historical',
        invoiceStatus:'Draft',notes:'',eta:recent?'Pending':'',draft:{}});
      continue;
    }

    const known = ids.some(key=>byMessage.has(key));
    const matchingThread=job.mailThreadIds?.some(thread=>group.some(m=>m.threadId===thread &&
      m.mailFrom && m.mailFrom===job.mailFrom));
    const identity = numbered || matchingThread || ['vin','customer'].some(key=>data[key] && norm(job[key])===norm(data[key])) ||
      (/^\d+\s/.test(data.reference || '') && norm(job.reference)===norm(data.reference));
    const anchor = job.received || job.mailAt;
    if (!known && (!identity || !Number.isFinite(anchor))) continue;
    if (Number.isFinite(anchor) && group.some(m=>!ids.includes(m.messageId) && Math.abs(m.received-anchor)>week)) continue;
    const merged = {...job,provider,...links};
    for (const [field,value] of Object.entries(data)) {
      if (!job[field] && !corrected.has(mailFields[field])) merged[field]=value;
    }
    // Keep a previously linked invoice source first even if an older update turns up.
    merged.mailIds = [...new Set([...ids,...group.map(m=>m.messageId)])];
    merged.originalMessageId ||= merged.mailIds[0];
    const source = byMessage.get(merged.originalMessageId);
    if (source?.threadId) merged.originalThreadId ||= source.threadId;
    const original = source?.mailFrom || (ids.length===1 && job.mailFrom);
    if (!job.originalFrom && original) merged.originalFrom=original;
    if (job.messageId===latest.messageId) {
      if (!job.mailAt) merged.mailAt=latest.received;
      if (!job.mailFrom && latest.mailFrom) merged.mailFrom=latest.mailFrom;
    } else if (!job.messageId || (!ids.includes(latest.messageId) && latest.received>(job.mailAt || job.received || 0))) {
      merged.messageId=latest.messageId;
      merged.mailAt=latest.received;
      if (latest.mailFrom) merged.mailFrom=latest.mailFrom;
    }
    if (!job.received) merged.received=first.received;
    // A fresh assignment for a previously released number needs another review.
    if (job.dispatchChange?.decision==='released' && merged.mailAt>job.mailAt &&
        latest.mailFrom===job.originalFrom && latest.received>job.dispatchChange.at) {
      merged.dispatchChange={kind:'Re-dispatched',at:merged.mailAt};
    }
    if (JSON.stringify(merged)!==JSON.stringify(job)) updated.push(merged);
  }
  return {created:created.sort((a,b)=>b.received-a.received),updated};
}

function historyCandidates(messages,jobs) {
  return reconcileMail(messages,jobs,Infinity).created;
}

function mailDrafts(messages,jobs,now) {
  return reconcileMail(messages,jobs,now).created;
}

if (typeof module !== 'undefined') module.exports = {mailDrafts,reconcileMail};

function importMail(messages) {
  const {created,updated} = reconcileMail(messages,state.jobs);
  if (created.length || updated.length) {
    const changes=new Map(updated.map(job=>[job.id,job]));
    // Keep the selected job object (and its draft) attached to open controls.
    for (const job of state.jobs) if (changes.has(job.id)) Object.assign(job,changes.get(job.id));
    state.jobs = [...created,...state.jobs].sort((a,b)=>b.received-a.received);
    if (typeof account!=='undefined') account.dispatchSound?.observe(state.jobs);
    const first = !state.invoiceJobId;
    const switched=typeof followIncomingCall==='function' && followIncomingCall();
    if (first && !switched) selectCall(state.jobs[0].id);
    if (first || switched || changes.has(state.invoiceJobId)) renderInvoice();
    renderJobs();
    renderSnapshot();
    persistState();
  }
  return created.length+' new calls · '+updated.length+' updated';
}

// Finish pagination before grouping so duplicate references across pages stay together.
function mailboxScanner(read, status, review, after=0) {
  const seen = new Set();
  let busy = false;
  return async function scan() {
    if (busy || account.blocked) return;
    busy = true;
    const started = Math.floor(Date.now()/1000);
    const messages = new Map();
    const scanned = new Set();
    const q = dispatchQuery + (after ? ' after:' + after : '');
    let cursor;
    try {
      status('Checking Gmail…');
      do {
        const params = new URLSearchParams({q,maxResults:'100'});
        if (cursor) params.set('pageToken',cursor);
        const page = await read('messages?' + params);
        const items = (page.messages || []).filter(m=>!seen.has(m.id) && !scanned.has(m.id));
        for (let i=0;i<items.length;i+=4) {
          await Promise.all(items.slice(i,i+4).map(async ({id})=>{
            const mail = await read('messages/' + encodeURIComponent(id) + '?format=full');
            scanned.add(id);
            const item = dispatchSource(mail,id);
            if (item) messages.set(id,item);
          }));
          status('Reading Gmail · ' + messages.size + ' emails');
        }
        cursor = page.nextPageToken;
      } while (cursor);
      const count = importMail(messages.values());
      for (const id of scanned) seen.add(id);
      after = started - 3600;
      review?.(messages);
      status('Gmail checked ' + new Date().toLocaleTimeString() + ' · ' + count);
    } catch (error) { status(error.message); }
    finally { busy = false; }
  };
}

function wireHistory() {
  const el = id => document.getElementById(id);
  const status = text => { el('historyStatus').textContent = text; account.callInbox?.notice(text); };
  el('history').hidden = false;
  let scan, token, timer, manualRead;
  const recent=el('checkRecent');
  if (recent) recent.onclick=async()=>{
    if (account.blocked) return status('Resolve the sync conflict first.');
    recent.disabled=true;
    status('Checking the last 24 hours…');
    try {
      await syncCalls();
      if (account.blocked) return status('Resolve the sync conflict first.');
      if (manualRead) return await mailboxScanner(manualRead,status,undefined,Math.floor(Date.now()/1000)-86400)();
      const after=Math.floor(Date.now()/1000)-86400;
      const messages=[];
      let cursor;
      do {
        const page=await api('background',{action:'history',after,cursor});
        if (!page.messages) return status('Tap Connect Gmail to check for calls.');
        messages.push(...page.messages);
        cursor=page.nextPageToken;
      } while (cursor);
      const summary=importMail(messages);
      status('Last 24 hours · '+summary+' · Check Active or search by number.');
      if (pendingCalls().length) await syncCalls();
    } catch (error) {
      status(error.reason==='RECONNECT' ? 'Tap Connect Gmail and approve read access.' : 'Gmail check failed. Check your connection and try again.');
    } finally {
      recent.disabled=false;
      if (state.jobs.some(job=>callGroup(job)==='Active')) {
        el('findCall').value='';
        el('lookupCall').hidden=true;
        callFilter='Active';
        renderJobSelect();
      }
    }
  };
  const lookup=el('lookupCall');
  if (lookup) {
    const search=el('findCall');
    search.addEventListener('input',()=>{ lookup.hidden=!dispatchLookupNumber(search.value); });
    lookup.onclick=async()=>{
      const callNumber=dispatchLookupNumber(search.value);
      if (!/^\d{1,24}$/.test(callNumber)) return;
      if (account.blocked) return status('Resolve the sync conflict first.');
      lookup.disabled=true;
      status('Checking Gmail for #'+callNumber+'…');
      try {
        const matches=[];
        let cursor;
        do {
          let page;
          if (manualRead) {
            const read=manualRead;
            const params=new URLSearchParams({q:dispatchLookupQuery(callNumber),maxResults:'20'});
            if (cursor) params.set('pageToken',cursor);
            const list=await read('messages?'+params);
            page={messages:[],nextPageToken:list.nextPageToken};
            for (const {id} of list.messages || []) {
              const item=dispatchSource(await read('messages/'+encodeURIComponent(id)+'?format=full'),id);
              if (item?.data.id===callNumber) page.messages.push(item);
            }
            if (read!==manualRead) throw Error();
          } else page=await api('background',{action:'history',callNumber,cursor});
          if (!page.messages) return status('Connect Gmail to check for calls.');
          matches.push(...page.messages);
          cursor=page.nextPageToken;
        } while (cursor);
        if (!matches.length) return status('No recognized dispatch for #'+callNumber+'. Check the full number including leading zeros and the signed-in Gmail account.');
        const result=importMail(matches);
        renderJobSelect();
        status(state.jobs.some(job=>(job.dispatchNumber || job.id)===callNumber) ? '#'+callNumber+' · '+result+' · Tap the call below.' :
          'Dispatch found but details are incomplete or conflicting. Check the original Gmail message.');
        if (pendingCalls().length) await syncCalls();
      } catch (error) {
        status(error.reason==='RECONNECT' ? 'Reconnect background Gmail to search by number.' : 'Could not check Gmail. Check your connection and retry.');
      } finally { lookup.disabled=false; }
    };
  }
  function disconnect() {
    clearTimeout(timer);
    token = scan = manualRead = null;
    account.callInbox?.manual(null);
    el('scan').hidden = false;
    el('stopMail').hidden = true;
    status('Reconnect Gmail to resume automatic imports.');
  }
  el('stopMail').onclick = disconnect;
  el('scan').onclick = () => {
    if (!window.google?.accounts?.oauth2) return status('Google is still loading. Try again.');
    google.accounts.oauth2.initTokenClient({
      client_id:account.clientId,login_hint:account.user.email,prompt:'',include_granted_scopes:false,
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
          const read=async path=>{
            if(account.lock || account.blocked || token!==session)throw Error('Fleet account is inactive.');
            const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+path,
              {headers:{Authorization:'Bearer '+session}});
            if (token !== session) throw Error('Disconnected');
            if (res.status === 401) disconnect();
            if (res.status===404) return null;
            if (!res.ok) throw Error('Gmail unavailable. Check permissions and reconnect.');
            const data = await res.json();
            if (token !== session) throw Error('Disconnected');
            return data;
          };
          manualRead=read;
          account.callInbox?.manual(read);
          scan=mailboxScanner(read,text=>{ if (token === session) status(text); });
          scan();
        } catch (error) { status(error.message); }
      },
    }).requestAccessToken();
  };
  const refresh = async()=>{if(document.hidden||!scan||account.lock||account.blocked)return;try{await checkSendAccount();if(!account.lock)scan?.();}catch{disconnect();}};
  setInterval(refresh,60000);
  document.addEventListener('visibilitychange',refresh);
}

// A new installation reads all matching mail. Advance the local watermark only
// after the account has acknowledged its drafts, so an interrupted save retries.
function scanOnOpen(panel) {
  const key = 'gmailHistoryV2:' + account.user.owner;
  const providerScanKey='providerScanV8:'+account.user.owner;
  const status = document.createElement('small');
  status.setAttribute('role','status');
  const rescan=createElement('button',{className:'secondary',textContent:'Rescan all Gmail history',hidden:true});
  rescan.onclick=()=>start(true);
  panel.append(rescan,status);
  let busy = false, generation = 0;
  async function start(full=false,recentOnly=false) {
    rescan.hidden=false;
    if (busy || account.blocked) return;
    busy = true;
    rescan.disabled=true;
    const run = generation;
    const started = Math.floor(Date.now()/1000);
    const messages = new Map();
    let cursor;
    try {
      // Storage restrictions must not prevent a connected operator from checking Gmail.
      let saved=recentOnly ? started-86400 : 0, upgraded=false;
      try {
        saved=Number(localStorage.getItem(key)) || saved;
        upgraded=Boolean(localStorage.getItem(providerScanKey));
      } catch { /* Use the server's history completion state. */ }
      const after = !full && saved > 0 && saved < started ?
        (upgraded ? saved : Math.min(saved,started-86400)) : 0;
      status.textContent = 'Checking Gmail history… ';
      do {
        const page = await api('background',{action:'history',after,cursor});
        if (generation!==run || account.blocked) return;
        if (!page.messages) throw Error();
        for (const item of page.messages) messages.set(item.messageId,item);
        cursor = page.nextPageToken;
        status.textContent = 'Checking history · ' + messages.size + ' matching emails ';
      } while (cursor);
      const summary = importMail(messages.values());
      const finish = ()=>{
        if (generation!==run) return;
        account.historySaved=null;
        status.textContent='Gmail checked · '+summary;
        try { localStorage.setItem(key,String(started-600)); localStorage.setItem(providerScanKey,'1'); }
        catch { /* A browser without storage will safely replay the scan. */ }
      };
      if (pendingCalls().length) {
        // syncCalls writes up to 50 at a time and retries in the background.
        status.textContent='Saving history · '+summary;
        account.historySaved=finish;
        await syncCalls();
      } else finish();
    } catch (error) {
      status.textContent = error.reason==='RECONNECT' ? 'Reconnect background Gmail to scan history. ' :
        'History scan paused. Reopen to retry or connect Gmail manually. ';
    } finally { rescan.disabled=busy=false; }
  }
  return {start,get progress(){return status.textContent;},stop(){ account.historySaved=null; rescan.hidden=true; generation++; status.textContent=''; }};
}
