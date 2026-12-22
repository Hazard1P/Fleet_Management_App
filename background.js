const {randomBytes,createHash,timingSafeEqual} = require('node:crypto');
const {parseDispatch,decodeBody} = require('./gmail');
const {mailDrafts} = require('./history');
const scope = 'https://www.googleapis.com/auth/gmail.readonly';
const redirect = origin => origin+'/api/gmail-callback';
const reconnect = () => Object.assign(Error('Google authorization required'),{reauth:true});

async function exchange(config,params) {
  const res = await fetch('https://oauth2.googleapis.com/token',{
    method:'POST',signal:AbortSignal.timeout(8000),
    body:new URLSearchParams({client_id:config.clientId,client_secret:config.secret,...params}),
  });
  const data = await res.json();
  if (data.error === 'invalid_grant') throw reconnect();
  if (!res.ok || !data.access_token) throw Error('Token exchange failed');
  return data;
}

async function gmail(token,path) {
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+path,{
    headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(6000),
  });
  if (res.status===401) throw reconnect();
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
      const mailFrom = mail.payload.headers?.find(h=>h.name.toLowerCase()==='from')?.value || '';
      try {
        messages.push({messageId:id,mailFrom,received:Number(mail.internalDate),
          data:parseDispatch(decodeBody(mail.payload))});
      } catch { /* Unsupported messages remain available for Office review. */ }
    }));
  }
  return {messages,nextPageToken:list.nextPageToken};
}

async function poll(config,row) {
  const {boxes,allowed} = config;
  try {
    const grant = boxes.credentials(row);
    if (!allowed.includes(grant.email)) throw reconnect();
    const tokens = await exchange(config,{grant_type:'refresh_token',refresh_token:grant.refresh});
    if (tokens.refresh_token) grant.refresh = tokens.refresh_token;
    const read = path=>gmail(tokens.access_token,path);
    const until = grant.until || Math.floor(Date.now()/1000);
    const params = new URLSearchParams({maxResults:'20',
      q:'-in:sent -in:drafts "Pickup at" after:'+row.checkpoint+' before:'+until});
    if (grant.page) params.set('pageToken',grant.page);
    const {messages,nextPageToken} = await readPage(read,params);
    grant.page = nextPageToken;
    grant.until = grant.page ? until : undefined;
    await boxes.finish(row,grant,grant.page ? row.checkpoint : Math.max(Number(row.checkpoint),until-120),
      mailDrafts(messages,[]));
  } catch (error) {
    await boxes.fail(row,error.reauth?'reconnect':'retry');
  }
}

function background({store,origin,allowed,clientId,secret=process.env.GOOGLE_CLIENT_SECRET,cron=process.env.CRON_SECRET}) {
  const boxes = store.mailboxes;
  const config = {boxes,allowed,clientId,secret};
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
    if (!user) return json(401);
    if (path==='/api/gmail-callback') {
      const state = url.searchParams.get('state');
      const cookie = req.headers.cookie?.match(/(?:^|; *)gmail_state=([a-f0-9]+)/)?.[1];
      res.setHeader('Set-Cookie','gmail_state=; Path=/api/gmail-callback; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
      res.setHeader('Referrer-Policy','no-referrer');
      let outcome = 'failed';
      try {
        if (!enabled || post || !state || cookie!==hash(token+state).toString('hex') || !url.searchParams.has('code')) throw reconnect();
        const data = await exchange(config,{grant_type:'authorization_code',code:url.searchParams.get('code'),redirect_uri:redirect(origin)});
        const profile = await gmail(data.access_token,'profile');
        if (!data.refresh_token || profile.emailAddress?.toLowerCase()!==user.email.toLowerCase()) throw reconnect();
        await boxes.connect(user,data.refresh_token);
        outcome = 'connected';
      } catch { /* Never echo Google errors or codes. */ }
      res.writeHead(303,{Location:'/operations.html?gmail='+outcome});
      return res.end();
    }
    if (req.headers['x-fleet-account']!==user.owner) return json(401);
    if (!boxes) return json(200,{enabled,setup});
    if (post && body?.action==='disconnect') {
      await boxes.disconnect(user.owner);
      return json(200,{enabled,setup});
    }
    if (!enabled) return json(200,{enabled,setup,status:await boxes.status(user.owner).catch(()=>null)});
    if (post && body?.action==='history') {
      const grant = await boxes.forOwner(user.owner);
      if (!grant || grant.email!==user.email.toLowerCase()) return json(403,{error:'RECONNECT'});
      const params = new URLSearchParams({maxResults:'20',q:'-in:sent -in:drafts "Pickup at"' +
        (Number.isSafeInteger(body.after) && body.after>0 ? ' after:'+body.after : '')});
      if (body.cursor) params.set('pageToken',body.cursor);
      try {
        const {access_token} = await exchange(config,{grant_type:'refresh_token',refresh_token:grant.refresh});
        const page = await readPage(path=>gmail(access_token,path),params);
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
