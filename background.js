const {randomBytes,createHash,timingSafeEqual} = require('node:crypto');
const {dispatchSource,dispatchQuery,dispatchLookupQuery} = require('./gmail');
const callMail = require('./conversation');
const {dispatchAddress,dispatchMessage} = require('./dispatch-mail');

async function dispatchPage(read,cursor) {
  const params=new URLSearchParams({maxResults:'20',q:'-in:drafts {from:'+dispatchAddress+' to:'+dispatchAddress+'}'});
  if (cursor) params.set('pageToken',cursor);
  const list=await read('messages?'+params);
  const messages=[];
  const items=list.messages || [];
  for (let i=0;i<items.length;i+=4) {
    await Promise.all(items.slice(i,i+4).map(async ({id})=>{
      const mail=await read('messages/'+encodeURIComponent(id)+'?format=full');
      const item=mail && dispatchMessage(mail);
      if (item) messages.push({...item,text:item.text.slice(0,24000)});
    }));
  }
  return {messages,nextPageToken:list.nextPageToken};
}
const scope = 'https://www.googleapis.com/auth/gmail.readonly';
const redirect = origin => origin+'/api/gmail-callback';
const failure = reason => Object.assign(Error('Gmail authorization failed'),{reason});
const reconnect = () => Object.assign(failure('grant'),{reauth:true});

async function exchange(config,params) {
  const res = await fetch('https://oauth2.googleapis.com/token',{
    method:'POST',signal:AbortSignal.timeout(8000),
    body:new URLSearchParams({client_id:config.clientId,client_secret:config.secret,...params}),
  });
  const data = await res.json();
  if (data.error === 'invalid_grant') throw reconnect();
  if (['invalid_client','unauthorized_client'].includes(data.error)) throw failure('client');
  if (data.error==='redirect_uri_mismatch') throw failure('redirect');
  if (!res.ok || !data.access_token) throw Error('Token exchange failed');
  return data;
}

// Share only simultaneous exchanges on this handler for the same owner and
// exact grant. Every caller still resolves its own authorized mailbox.
function refreshAccess(config,owner,grant) {
  const pending=config.refreshes ||= new Map();
  const key=JSON.stringify([owner,grant.email,grant.refresh]);
  if (!pending.has(key)) {
    pending.set(key,exchange(config,{grant_type:'refresh_token',refresh_token:grant.refresh})
      .finally(()=>pending.delete(key)));
  }
  return pending.get(key);
}

async function gmail(token,path) {
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+path,{
    headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(6000),
  });
  if (res.status===401) throw reconnect();
  if (res.status===404 && /^(messages|threads)\//.test(path)) return null;
  if (res.status===400 && path.startsWith('messages?') && path.includes('pageToken=')) throw failure('page');
  if (res.status===403) {
    const {error} = await res.json().catch(()=>({}));
    const reason = error?.errors?.[0]?.reason;
    if (reason==='accessNotConfigured' || error?.details?.some(item=>item.reason==='SERVICE_DISABLED'))
      throw failure('api');
    if (reason==='insufficientPermissions' || error?.details?.some(item=>item.reason==='ACCESS_TOKEN_SCOPE_INSUFFICIENT'))
      throw Object.assign(failure('scope'),{reauth:true});
    throw failure('forbidden');
  }
  if (!res.ok) throw Error('Gmail temporarily unavailable');
  return res.json();
}

async function readPage(read,params) {
  const list = await read('messages?'+params);
  const messages = [];
  const items = list.messages || [];
  for (let i=0;i<items.length;i+=4) {
    await Promise.all(items.slice(i,i+4).map(async ({id})=>{
      const mail = await read('messages/'+encodeURIComponent(id)+'?format=full');
      if (!mail) return; // Deleted between list and fetch.
      const item=dispatchSource(mail,id);
      if (item) messages.push(item);
    }));
  }
  return {messages,nextPageToken:list.nextPageToken};
}

async function poll(config,row) {
  const {boxes,allowed} = config;
  try {
    if(config.accountActive && !await config.accountActive(row.owner)){await boxes.pause(row.owner);return;}
    const grant = boxes.credentials(row);
    if (!allowed.includes(grant.email)) throw reconnect();
    const tokens = await refreshAccess(config,row.owner,grant);
    if (tokens.refresh_token) grant.refresh = tokens.refresh_token;
    const read = path=>gmail(tokens.access_token,path);
    const until = grant.until || Math.floor(Date.now()/1000);
    // Recheck delayed or newly indexed dispatches twice daily, including after upgrades.
    // Keep a fixed lower bound for every page of that replay.
    if (!grant.page && (!grant.ddAlternativeScan || until >= (grant.nextRecovery || 0))) {
      grant.agencyAfter=Math.min(Number(row.checkpoint),until-86400);
      grant.ddAlternativeScan=true;
      grant.nextRecovery=until+12*3600;
    }
    const params = new URLSearchParams({maxResults:'20',
      q:dispatchQuery+' after:'+(grant.agencyAfter ?? row.checkpoint)+' before:'+until});
    if (grant.page) params.set('pageToken',grant.page);
    const {messages,nextPageToken} = await readPage(read,params).catch(error=>{
      if (error.reason!=='page' || !grant.page) throw error;
      // A stale Gmail cursor must not stall future polls. Replay the saved
      // time window, matching existing Gmail IDs before writing changes.
      params.delete('pageToken');
      return readPage(read,params);
    });
    // A recovery scan can span several scheduler runs. Keep checking newer mail
    // without moving its fixed pagination boundary or losing the saved cursor.
    if (grant.page && grant.until && grant.until<Math.floor(Date.now()/1000)) {
      try {
        const live=await readPage(read,new URLSearchParams({maxResults:'20',
          q:dispatchQuery+' after:'+Math.max(0,grant.until-1)}));
        const ids=new Set(messages.map(m=>m.messageId));
        messages.push(...live.messages.filter(m=>!ids.has(m.messageId)));
      } catch (error) {
        if (error.reauth) throw error;
        // The next checkpoint still covers this window.
      }
    }
    grant.page = nextPageToken;
    if (!grant.page) delete grant.agencyAfter;
    grant.until = grant.page ? until : undefined;
    // Independently advance one archived page per tick. Keep the original
    // boundary fixed while the live checkpoint continues to move forward.
    if (!grant.historyDone) {
      grant.historyBefore ??= Number(row.checkpoint)+1;
      const archive=new URLSearchParams({maxResults:'20',
        q:dispatchQuery+' before:'+grant.historyBefore});
      if (grant.historyPage) archive.set('pageToken',grant.historyPage);
      try {
        const page=await readPage(read,archive);
        messages.push(...page.messages);
        grant.historyPage=page.nextPageToken;
        grant.historyDone=!grant.historyPage;
      } catch (error) {
        if (error.reauth) throw error;
        // A transient archive failure must not roll back new calls.
        if (error.reason==='page') delete grant.historyPage;
      }
    }
    if(config.accountActive && !await config.accountActive(row.owner)){await boxes.pause(row.owner);return;}
    const imported=await boxes.finish(row,grant,grant.page ? row.checkpoint : Math.max(Number(row.checkpoint),until-120),
      messages);
    if (imported?.length) await config.notify?.(row.owner,imported);
  } catch (error) {
    const issue = ['client','api','forbidden'].includes(error.reason) ? error.reason :
      error.reauth ? 'reconnect' : 'retry';
    await boxes.fail(row,issue);
  }
}

function background({store,origin,allowed,clientId,notify,secret=process.env.GOOGLE_CLIENT_SECRET,cron=process.env.CRON_SECRET}) {
  secret = secret?.trim();
  cron = cron?.trim();
  const boxes = store.mailboxes;
  const config = {boxes,allowed,clientId,secret,notify,accountActive:store.accountActive?.bind(store)};
  const setup = [];
  if (!boxes) setup.push('POSTGRES_REQUIRED');
  if (!secret?.trim()) setup.push('GOOGLE_SECRET_REQUIRED');
  if (!cron?.trim()) setup.push('CRON_SECRET_REQUIRED');
  else if (cron.trim().length<32) setup.push('CRON_SECRET_SHORT');
  if (!allowed.length) setup.push('EMAILS_REQUIRED');
  if (!origin.startsWith('https://')) setup.push('HTTPS_REQUIRED');
  const enabled = setup.length===0;
  const hash = value=>createHash('sha256').update(value).digest();
  return async ({req,res,url,json,user,token,body})=>{
    const path = url.pathname;
    const post = req.method==='POST';
    if (path==='/api/mail-sync') {
      if (post || !enabled || !timingSafeEqual(hash(req.headers.authorization||''),hash('Bearer '+cron))) return json(403);
      const rows = await boxes.claim();
      await Promise.all(rows.map(row=>poll(config,row)));
      return json(200,{processed:rows.length});
    }
    if (path==='/api/gmail-callback') {
      const state = url.searchParams.get('state');
      const cookie = req.headers.cookie?.match(/(?:^|; *)gmail_state=([a-f0-9]+)/)?.[1];
      res.setHeader('Set-Cookie','gmail_state=; Path=/api/gmail-callback; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
      res.setHeader('Referrer-Policy','no-referrer');
      let outcome;
      try {
        if (!enabled) throw failure('setup');
        if (!user || !token || post || !state || cookie!==hash(token+state).toString('hex')) throw failure('session');
        if (url.searchParams.get('error')==='access_denied') throw failure('denied');
        if (!url.searchParams.get('code')) throw failure('grant');
        const data = await exchange(config,{grant_type:'authorization_code',code:url.searchParams.get('code'),redirect_uri:redirect(origin)});
        if (data.scope && !data.scope.split(' ').includes(scope)) throw failure('scope');
        const profile = await gmail(data.access_token,'profile');
        if (profile.emailAddress?.toLowerCase()!==user.email.toLowerCase()) throw failure('account');
        if (!data.refresh_token) throw failure('offline');
        // The browser may have signed out or deactivated during OAuth consent.
        if(store.session && (await store.session(token))?.owner!==user.owner)throw failure('session');
        try {
          await boxes.connect(user,data.refresh_token);
        } catch (error) {
          throw failure(error.code==='42P01'?'schema':error.code==='42501'?'permissions':'storage');
        }
        if(config.accountActive && !await config.accountActive(user.owner)){await boxes.pause(user.owner);throw failure('session');}
        outcome = 'connected';
      } catch (error) {
        // Only static local codes may appear in redirects and logs.
        outcome = error.reason || 'temporary';
        console.warn('Gmail background connection failed',outcome);
      }
      res.writeHead(303,{Location:'/operations.html?gmail='+outcome});
      return res.end();
    }
    if (!user || req.headers['x-fleet-account']!==user.owner) return json(401);
    if (!boxes) return json(200,{enabled,setup});
    if (post && body?.action==='disconnect') {
      await boxes.disconnect(user.owner);
      return json(200,{enabled,setup});
    }
    if (!enabled) return json(200,{enabled,setup,status:await boxes.status(user.owner).catch(()=>null)});
    if (post && ['history','conversation','dispatch'].includes(body?.action)) {
      const grant = await boxes.forOwner(user.owner);
      if (!grant || grant.email!==user.email.toLowerCase()) return json(403,{error:'RECONNECT'});
      const conversation=body.action==='conversation';
      if (conversation && (typeof body.id!=='string' || !body.id)) return json(400);
      const job=conversation && await boxes.call(user.owner,body.id);
      if (conversation && !job) return json(404);
      const lookup=body.action==='history' && body.callNumber!==undefined;
      if (lookup && !/^\d{1,24}$/.test(body.callNumber)) return json(400);
      const params = new URLSearchParams({maxResults:'20',q:lookup ?
        dispatchLookupQuery(body.callNumber) : dispatchQuery +
        (Number.isSafeInteger(body.after) && body.after>0 ? ' after:'+body.after : '')});
      if (!conversation && body.cursor) params.set('pageToken',body.cursor);
      try {
        const {access_token} = await refreshAccess(config,user.owner,grant);
        const read=path=>gmail(access_token,path);
        const page = body.action==='dispatch' ? await dispatchPage(read,body.cursor) : conversation ? await callMail.page(job,read,body.cursor) : await readPage(read,params);
        if (lookup) page.messages=page.messages.filter(item=>item.data.id===body.callNumber);
        if ((lookup || body.action!=='history') && !(await boxes.forOwner(user.owner))) return json(403,{error:'RECONNECT'});
        return json(200,page);
      } catch (error) {
        return error.reauth ? json(403,{error:'RECONNECT'}) : json(503,{error:'MAIL_UNAVAILABLE'});
      }
    }
    const status = await boxes.status(user.owner);
    if (!post) return json(200,{enabled,status});
    if (body?.action!=='connect') return json(400);
    const state = randomBytes(32).toString('hex');
    res.setHeader('Set-Cookie','gmail_state='+hash(token+state).toString('hex')+
      '; Path=/api/gmail-callback; HttpOnly; Secure; SameSite=Lax; Max-Age=600');
    const params = new URLSearchParams({client_id:clientId,redirect_uri:redirect(origin),state,
      scope,response_type:'code',access_type:'offline',prompt:'consent',login_hint:user.email});
    return json(200,{url:'https://accounts.google.com/o/oauth2/v2/auth?'+params});
  };
}
module.exports = {background,poll};
