// Web Push is ESM-only. Sign-in and health checks must not load it.
async function sendPush(...args) {
  const {sendNotification}=await import('web-push');
  return sendNotification(...args);
}
const {randomUUID,createHash}=require('node:crypto');

// Reuse the encrypted, versioned store under server-only namespaces.
async function update(store,namespace,change) {
  for (let i=0;i<4;i++) {
    const {changes}=await store.sync(namespace,0,[]);
    const previous=changes[0];
    const value=change(previous?.call.value);
    if (value===undefined) return previous?.call.value;
    const call={id:'push',value,revision:randomUUID()};
    const saved=await store.sync(namespace,0,[{version:previous?.version || 0,call}]);
    if (!saved.conflict) return value;
  }
  throw Error('Push storage busy');
}

function valid(subscription) {
  const {endpoint,keys}=subscription || {};
  // Android Chrome only. Never let a browser provide an arbitrary network target.
  return typeof endpoint==='string' && endpoint.length<2048 &&
    /^https:\/\/fcm\.googleapis\.com\/(?:fcm\/send|wp)\/[\w:-]+$/.test(endpoint) &&
    typeof keys?.auth==='string' && /^[\w-]{22}$/.test(keys.auth) &&
    typeof keys.p256dh==='string' && /^[\w-]{87}$/.test(keys.p256dh);
}

function notifications(store,origin,send=sendPush) {
  const devices=(owner,fn)=>update(store,'push:'+owner,fn);
  // A service-worker subscription is browser-scoped, not Google-account-scoped.
  // Claim each endpoint globally using only its hash in the namespace. A
  // re-used endpoint must never remain an active target of the previous account.
  const binding=(endpoint,fn)=>update(store,'push-endpoint:'+createHash('sha256').update(endpoint).digest('hex'),fn);
  async function ownsEndpoint(owner,device) {
    const bound=await binding(device.subscription.endpoint,()=>undefined);
    return bound?.owner===owner && bound.token===device.token;
  }
  const keys=async()=>{
    const {generateVAPIDKeys}=await import('web-push');
    return update(store,'system:push-keys',old=>old?undefined:generateVAPIDKeys());
  };
  async function request(owner,token,body,json) {
    if (body?.action==='test') {
      if (typeof body.id!=='string' || !/^[a-f0-9-]{36}$/.test(body.id)) return json(400);
      const list=await devices(owner,()=>undefined);
      const device=list?.find(d=>d.token===token && d.subscription.endpoint===body.endpoint);
      if (!device || !await ownsEndpoint(owner,device)) return json(409);
      const nonce=randomUUID();
      const reservation=await update(store,'push-test:'+owner,old=>
        old?.at>Date.now()-60000 ? undefined : {at:Date.now(),nonce});
      if (reservation.nonce!==nonce) return json(429);
      try {
        if (!await ownsEndpoint(owner,device) || (await store.session(token))?.owner!==owner) return json(409);
        await send(device.subscription,JSON.stringify({test:body.id}),{
          vapidDetails:{subject:origin,...await keys()},TTL:60,urgency:'high',timeout:4000
        });
        return json(200,{accepted:true});
      } catch (error) {
        if ([404,410].includes(error.statusCode)) {
          await devices(owner,(rows=[])=>rows.filter(d=>d.token!==token || d.since!==device.since));
          return json(410);
        }
        return json(502);
      }
    }
    if (body?.action==='status') {
      const list=await devices(owner,()=>undefined);
      const device=list?.find(d=>d.token===token && d.subscription.endpoint===body.endpoint);
      return json(200,{enabled:!!device && await ownsEndpoint(owner,device)});
    }
    if (body?.action==='off') {
      await devices(owner,(list=[])=>list.filter(d=>d.token!==token));
      return json(200);
    }
    if (body?.action==='key') return json(200,{publicKey:(await keys()).publicKey});
    if (body?.action!=='on' || !valid(body.subscription)) return json(400);
    const {endpoint,keys:{auth,p256dh}}=body.subscription;
    const subscription={endpoint,keys:{auth,p256dh}};
    await binding(endpoint,()=>({owner,token}));
    await devices(owner,(list=[])=>[
      ...list.filter(d=>d.token!==token && d.subscription.endpoint!==endpoint).slice(-7),
      {token,subscription,since:Date.now(),seen:[]}
    ]);
    return json(200);
  }

  async function deliver(owner,calls) {
    const now=Date.now();
    const recent=calls.filter(c=>typeof c.messageId==='string' && c.messageId.length>0 && c.messageId.length<=256 && c.mailAt>now-86400000 && c.mailAt<=now+300000 &&
      !c.invoiceSent && !['Paid','Invoiced'].includes(c.invoiceStatus) &&
      ['Received','En route','On scene','Vehicle picked up','Standby','Recovery'].includes(c.status));
    if (!recent.length) return;
    let targets;
    await devices(owner,(list=[])=>{
      targets=[];
      for (const device of list) {
        const fresh=recent.filter(c=>c.mailAt>=device.since && !device.seen.includes(c.messageId));
        if (!fresh.length) continue;
        device.seen=[...device.seen,...fresh.map(c=>c.messageId)].slice(-200);
        targets.push({device,updated:fresh.every(c=>c.mailAt>c.received),
          changed:fresh.some(c=>c.dispatchChange?.at===c.mailAt) || undefined});
      }
      return targets.length?list:undefined;
    });
    if (!targets.length) return;
    const vapidDetails={subject:origin,...await keys()};
    await Promise.allSettled(targets.map(async ({device,updated,changed})=>{
      const user=await store.session(device.token);
      if (user?.owner===owner && await ownsEndpoint(owner,device)) {
        try {
          await send(device.subscription,JSON.stringify({updated,changed}),{vapidDetails,TTL:900,urgency:'high',timeout:4000});
          return;
        } catch (error) {
          if (![404,410].includes(error.statusCode)) return;
        }
      }
      await devices(owner,(list=[])=>list.filter(d=>d.token!==device.token || d.since!==device.since));
    }));
  }
  // A notification failure must never undo a call save or Gmail checkpoint.
  return {request,notify:(owner,calls)=>deliver(owner,calls).catch(()=>{})};
}
module.exports={notifications};
