const {validateMapPins}=require('./map-pins');
const lifecycle=require('./account-lifecycle');
const http = require('node:http');
const { randomBytes, createHash } = require('node:crypto');
const { readFileSync, mkdirSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { OAuth2Client } = require('google-auth-library');

function sessionDigest(value) {
  return 'sha256:' + createHash('sha256').update(value).digest('hex');
}

const barcodeBundle='node_modules/@zxing/library/umd/index.min.js';
function assetPath(name) {
  return join(__dirname,name==='barcode.js' ? barcodeBundle : name==='profile.html' ? 'statistics.html' : name);
}
const assets = new Set(['demo-dispatch.webp','demo-invoice.webp','demo-profile.webp','profile.html','profile.js','tax-export.js','improvements.js','dispatch-sound.js','timeclock.js','statistics.html','statistics.js','statistics.css','calendar.js','schedule.js','barcode.js','vin.js','roadside.svg','home.js','home.css','app.webmanifest','install.js','sw.js','offline.html','icon-192.png','icon-512.png','icon-180.png','index.html','privacy.html','terms.html','eula.html','legal.css','office.html','operations.html','dispatch.html','styles.css',
  'conversation.js','call-mail.js','dispatch-mail.js','photos.js','main.js','rates.js','calls.js','record.js','gmail.js','operator-guide.js','help-privacy.js','account.js','history.js']);

function sqliteStore(database, protection = require('./protection').recordProtection(
  database===':memory:' ? randomBytes(32).toString('hex') : process.env.FLEET_DATA_KEY
)) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(database);
  db.exec(`
    CREATE TABLE IF NOT EXISTS calls (
      owner TEXT, id TEXT, version INTEGER, body TEXT, PRIMARY KEY(owner,id)
    );
    CREATE TABLE IF NOT EXISTS photos (
      owner TEXT,id TEXT,slot TEXT,version TEXT,thumb TEXT,image TEXT,PRIMARY KEY(owner,id,slot)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, owner TEXT, email TEXT, expires INTEGER
    );
  `);
  // Verify the key before accepting writes. Upgrade legacy development data only on request.
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('CREATE TABLE IF NOT EXISTS key_check (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
    const marker=db.prepare('SELECT value FROM key_check WHERE id=1').get();
    if (marker) {
      protection.open(marker.value,['sqlite-key']);
    } else {
      const legacy=['calls','photos','sessions'].some(table=>db.prepare('SELECT 1 FROM '+table+' LIMIT 1').get());
      if (legacy && process.env.FLEET_MIGRATE_SQLITE!=='1')
        throw Error('Back up local SQLite and follow SECURITY_SETUP.md before migrating.');
      if (legacy) {
        for (const row of db.prepare('SELECT owner,id,version,body FROM calls').all()) {
          if (JSON.parse(row.body).id!==row.id) throw Error('Invalid local record');
          const body=protection.seal(row.body,['call',row.owner,row.id,row.version]);
          db.prepare('UPDATE calls SET body=? WHERE owner=? AND id=?').run(body,row.owner,row.id);
        }
        for (const row of db.prepare('SELECT owner,id,slot,version FROM photos').all()) {
          const key=[row.owner,row.id,row.slot];
          const photo=db.prepare('SELECT image,thumb FROM photos WHERE owner=? AND id=? AND slot=?').get(...key);
          const seal=field=>protection.seal(photo[field],['photo',...key,row.version,field]);
          db.prepare('UPDATE photos SET image=?,thumb=? WHERE owner=? AND id=? AND slot=?').run(seal('image'),seal('thumb'),...key);
        }
        db.exec('DELETE FROM sessions');
      }
      db.prepare('INSERT INTO key_check VALUES(1,?)').run(protection.seal('fleet',['sqlite-key']));
    }
    db.exec('COMMIT');
  } catch (error) {
    db.close(); // SQLite rolls back any uncommitted transaction.
    throw error;
  }
  const list = db.prepare('SELECT id,version,body FROM calls WHERE owner=? AND version>? ORDER BY version');
  const latest = db.prepare('SELECT COALESCE(MAX(version),0) AS revision FROM calls WHERE owner=?');
  const get = db.prepare('SELECT version,body FROM calls WHERE owner=? AND id=?');
  const save = db.prepare('INSERT OR REPLACE INTO calls VALUES(?,?,?,?)');
  return {
    photos:require('./photo-store').photoStore((sql,params)=>db.prepare(sql).all(...params),protection),
    close:()=>db.close(),
    ready:()=>db.prepare('SELECT 1').get(),
    session(token) {
      const user=db.prepare('SELECT owner,email FROM sessions WHERE token=? AND expires>?').get(token,Date.now());
      if (user) {
        const namespace=lifecycle.accountNamespace(user.owner),row=get.get(namespace,'state');
        if(row && !lifecycle.activeRecord(JSON.parse(protection.open(row.body,['call',namespace,'state',Number(row.version)]))))return undefined;
        user.email=protection.open(user.email,['session',user.owner,token]);
      }
      return user;
    },
    login(token,id,claims,expires) {
      db.prepare('DELETE FROM sessions WHERE token=? OR expires<=?').run(token,Date.now());
      db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(id,claims.sub,protection.seal(claims.email,['session',claims.sub,id]),expires);
    },
    logout:token=>db.prepare('DELETE FROM sessions WHERE token=?').run(token),
    logoutOwner:owner=>db.prepare('DELETE FROM sessions WHERE owner=?').run(owner),
    accountActive(owner){return lifecycle.accountActive(this,owner);},
    activateAccount(owner){return lifecycle.activateAccount(this,owner);},
    deactivateAccount(owner){return lifecycle.deactivateAccount(this,owner);},
    sync(owner,since,changes) {
      let revision = latest.get(owner).revision;
      if (changes.length) {
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const {call,version} of changes) {
            const existing = get.get(owner,call.id);
            const serialized = JSON.stringify(call);
            if (existing && protection.open(existing.body,['call',owner,call.id,existing.version]) === serialized) continue;
            if ((existing?.version || 0) !== version) {
              db.exec('ROLLBACK');
              return {conflict:call.id};
            }
            revision++;
            save.run(owner,call.id,revision,protection.seal(serialized,['call',owner,call.id,revision]));
          }
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      }
      return {revision,changes:list.all(owner,since).map(row=>({version:row.version,call:JSON.parse(protection.open(row.body,['call',owner,row.id,row.version]))}))};
    },
  };
}

function createApp({clientId, origin, database, store, verify, allowed = [], handlerOnly = false}) {
  const google = new OAuth2Client(clientId);
  const authenticate = verify || (async idToken =>
    (await google.verifyIdToken({idToken, audience:clientId})).getPayload());
  store ||= sqliteStore(database);
  const help=require("./gemini").createHelp(process.env,store);
  const push=require('./notifications').notifications(store,origin);
  const mailbox = require("./background").background({store,origin,allowed,clientId,notify:push.notify});
  const cookie = (token, age) => 'fleet=' + token + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=' + age +
    (origin.startsWith('https:') ? '; Secure' : '');

  const handler = async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    function json(code, value = {}) {
      res.writeHead(code, {'Content-Type':'application/json'});
      res.end(JSON.stringify(value));
    }
    try {
      const url = new URL(req.url,origin);
      const path = url.pathname;
      if (path === '/api/health' && req.method === 'GET') {
        await store.ready();
        return json(200,{ok:true});
      }
      if (path==='/api/improvement-feed') {
        if (req.method!=='GET') return json(405);
        const result=await require('./improvements').improvementFeed(store,req.headers.authorization,req.headers['if-none-match']);
        if (result.etag) res.setHeader('ETag',result.etag);
        if (result.status===304) {res.writeHead(304);return res.end();}
        return json(result.status,result.data || {error:'FEEDBACK_READER_UNAUTHORIZED'});
      }
      if (!path.startsWith('/api/')) {
        const name = path === '/' ? 'index.html' : path.slice(1);
        if (!assets.has(name)) return json(404);
        const type = name.endsWith('.svg') ? 'image/svg+xml' : name.endsWith('.png') ? 'image/png' : name.endsWith('.webp') ? 'image/webp' : name.endsWith('.webmanifest') ? 'application/manifest+json' : name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
        res.setHeader('Content-Type', type.startsWith('image/') ? type : type + '; charset=utf-8');
        return res.end(readFileSync(assetPath(name)));
      }
      const post = req.method === 'POST';
      if (!post && req.method !== 'GET') return json(405);
      let body;
      if (post) {
        if (req.headers.origin !== origin) return json(403,{error:'ORIGIN_MISMATCH'});
        if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
          return json(415,{error:'INVALID_REQUEST'});
        // Vercel can provide parsed JSON. Local HTTP requests arrive as streams.
        if (req.body !== undefined) {
          try {
            body = typeof req.body === 'string' || Buffer.isBuffer(req.body)
              ? JSON.parse(req.body.toString()) : req.body;
          } catch { return json(400,{error:'INVALID_REQUEST'}); }
          if (JSON.stringify(body).length > 4000000) return json(413);
        } else {
          let text = '';
          req.setEncoding('utf8');
          for await (const chunk of req) {
            text += chunk;
            if (text.length > 4000000) return json(413);
          }
          try { body = JSON.parse(text); } catch { return json(400); }
        }
      }
      const rawToken = req.headers.cookie?.match(/(?:^|; *)fleet=([a-f0-9]+)/)?.[1] || '';
      const token = rawToken ? sessionDigest(rawToken) : '';
      let user = token ? await store.session(token) : undefined;
      if (user && allowed.length && !allowed.includes(user.email.toLowerCase())) user = undefined;
      if (['/api/mail-sync','/api/gmail-callback','/api/background'].includes(path))
        return mailbox({req,res,url,json,user,token,body}).catch(error=>json(503,{error:error.code==='42P01'?'DB_SCHEMA':'MAIL_UNAVAILABLE'}));
      if (path === '/api/session' && !post) {
        // A fresh page has no account header, but a stale tab must not learn
        // the identity of the new account now using the browser's cookie.
        const requested=req.headers['x-fleet-account'];
        if (requested!==undefined && requested!==user?.owner) return json(200,{clientId});
        return json(200,{clientId,user});
      }
      if (path === '/api/login' && post) {
        if (!clientId || typeof body?.credential !== 'string') return json(400,{error:'INVALID_REQUEST'});
        let claims;
        try { claims = await authenticate(body.credential); } catch { return json(401,{error:'GOOGLE_TOKEN'}); }
        if (!claims?.sub || !claims.email_verified || !claims.email) return json(401,{error:'UNVERIFIED_EMAIL'});
        if (allowed.length && !allowed.includes(claims.email.toLowerCase())) return json(403,{error:'ACCOUNT_NOT_ALLOWED'});
        const id = randomBytes(32).toString('hex');
        const age = body.remember===true ? 30*86400 : 86400;
        if(store.activateAccount)await store.activateAccount(claims.sub);
        await store.login(token,sessionDigest(id),claims,Date.now()+age*1000);
        res.setHeader('Set-Cookie',cookie(id,age));
        return json(200);
      }
      if (path === '/api/logout' && post) {
        if (user && req.headers['x-fleet-account']!==user.owner) return json(401);
        await store.logout(token);
        res.setHeader('Set-Cookie',cookie('',0));
        return json(200);
      }
      if (!user || !clientId) return json(401);

      const {owner} = user;
      // A tab opened under a previous account must never write into a new session.
      if (req.headers['x-fleet-account'] !== owner) return json(401);
      if(path==='/api/account' && post) {
        if(body?.action!=='deactivate' || !store.deactivateAccount) return json(400);
        await store.deactivateAccount(owner);
        res.setHeader('Set-Cookie',cookie('',0));
        return json(200,{active:false});
      }
      if (path==='/api/vehicle' && post) {
        const result=await require('./vehicle-lookup').vehicleLookup(body?.pattern);
        return json(result.status,result.data);
      }
      if (path==='/api/push' && post) return await push.request(owner,token,body,json);
      if (path==='/api/improvements') return await require('./improvements').improvementRequest(store,owner,post?body:null,json);
      if (path==='/api/help') {
        if (!post) return json(405);
        if (body?.shareQuestion!==true) return json(400,{error:'HELP_CONSENT'});
        return await help(owner,body,json);
      }
      if (path==='/api/timeclock') return await require('./timeclock').clockRequest(store,owner,post?body:null,json);
      if (path==='/api/schedule') {
        // Reuse encrypted, versioned storage under a separate server-only namespace.
        const namespace='schedule:'+owner;
        const read=async()=> {
          const {revision,changes}=await store.sync(namespace,0,[]);
          return {version:revision,shifts:changes[0]?.call.shifts || []};
        };
        const current=await read();
        if (!post) return json(200,current);
        if (body?.version!==current.version) return json(409);
        let shifts;
        try { shifts=require('./schedule').updateSchedule(current.shifts,body); }
        catch { return json(400); }
        const saved=await store.sync(namespace,0,[{version:current.version,call:{id:'schedule',shifts}}]);
        return saved.conflict ? json(409) : json(200,{version:saved.revision,shifts});
      }
      if (path==='/api/photos' && post) return await store.photos(owner,body,json);
      if (path !== '/api/calls') return json(404);
      const since = Number(url.searchParams.get('since') || 0);
      if (!Number.isSafeInteger(since) || since < 0) return json(400);
      const changes = post ? body?.changes : [];
      if (!Array.isArray(changes) || changes.length > 50 || changes.some(item =>
        typeof item?.call?.id !== 'string' || !item.call.id.trim() || typeof item.call.provider !== 'string' ||
        !Number.isSafeInteger(item.version))) return json(400);
      for (const {call} of changes) validateMapPins(call);
      const result = await store.sync(owner,since,changes);
      if (result.conflict) return json(409,{id:result.conflict});
      for (const {call} of result.changes) validateMapPins(call);
      if (changes.length) await push.notify(owner,changes.map(item=>item.call));
      return json(200,result);
    } catch (error) {
      // Never include raw database errors, email addresses or tokens in responses.
      const poolerError = [
        [/tenant or user not found/i, 'DB_POOLER_USER'],
        [/password authentication failed/i, 'DB_AUTH'],
        [/too many connections|max clients|remaining connection slots/i, 'DB_CAPACITY'],
        [/timeout|timed out|connection terminated/i, 'DB_UNREACHABLE'],
      ].find(([pattern]) => pattern.test(error.message));
      const reason = {
        DATA_MIGRATION_REQUIRED:'DATA_MIGRATION_REQUIRED', DATA_VERIFY_FAILED:'DATA_VERIFY_FAILED',
        '28P01':'DB_AUTH', '28000':'DB_AUTH', '42501':'DB_PERMISSIONS',
        '42P01':'DB_SCHEMA', '3F000':'DB_SCHEMA', ENOTFOUND:'DB_HOST',
        SELF_SIGNED_CERT_IN_CHAIN:'DB_TLS_ISSUER', UNABLE_TO_VERIFY_LEAF_SIGNATURE:'DB_TLS_ISSUER',
        DEPTH_ZERO_SELF_SIGNED_CERT:'DB_TLS_ISSUER', UNABLE_TO_GET_ISSUER_CERT:'DB_TLS_ISSUER',
        UNABLE_TO_GET_ISSUER_CERT_LOCALLY:'DB_TLS_ISSUER', CERT_HAS_EXPIRED:'DB_TLS_EXPIRED',
        CERT_NOT_YET_VALID:'DB_TLS_NOT_YET_VALID',
        ETIMEDOUT:'DB_UNREACHABLE', ECONNREFUSED:'DB_UNREACHABLE', ENETUNREACH:'DB_UNREACHABLE',
        ERR_TLS_CERT_ALTNAME_INVALID:'DB_TLS_HOSTNAME', '53300':'DB_CAPACITY',
      }[error.code] || poolerError?.[1] || 'SERVER_ERROR';
      console.error('Fleet API failure', reason);
      const details = {error:reason};
      if (req.url === '/api/health' && reason.startsWith('DB_TLS_')) {
        details.trust = store.trustSource || 'system';
        const commit = process.env.VERCEL_GIT_COMMIT_SHA;
        if (/^[a-f0-9]{40}$/i.test(commit)) details.build = commit.slice(0,7);
      }
      json(500,details);
    }
  };
  if (handlerOnly) return handler;
  const server = http.createServer(handler);
  server.on('close',()=>store.close());
  return server;
}

function configuredApp(hosted = false) {
  const port = Number(process.env.PORT || 8000);
  const dir = process.env.FLEET_DATA_DIR || join(__dirname,'data');
  const production = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const origin = URL.parse(process.env.APP_ORIGIN || (hosted && production ? 'https://' + production : 'http://localhost:' + port))?.origin;
  if (!origin || (!origin.startsWith('https://') && (hosted || !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))))
    throw Object.assign(Error('Use an HTTPS origin for hosting.'),{code:'APP_ORIGIN_INVALID'});
  // Public web client ID, also provided to Google Identity Services via /api/session.
  const clientId = process.env.GOOGLE_CLIENT_ID ??
    '10128082876-dqv1u0es8crj7o71s0842l2mp337k2dp.apps.googleusercontent.com';
  if (origin.startsWith('https:') && !clientId.trim())
    throw Object.assign(Error('Set GOOGLE_CLIENT_ID before hosting.'),{code:'GOOGLE_CLIENT_ID_REQUIRED'});
  const allowed = (process.env.FLEET_ALLOWED_EMAILS || '').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
  if (hosted && !process.env.DATABASE_URL?.trim())
    throw Object.assign(Error('Set DATABASE_URL.'),{code:'DB_URL_REQUIRED'});
  if (hosted && !allowed.length)
    throw Object.assign(Error('Set FLEET_ALLOWED_EMAILS.'),{code:'ALLOWED_EMAILS_REQUIRED'});
  if (!process.env.DATABASE_URL) mkdirSync(dir,{recursive:true,mode:0o700});
  const store = process.env.DATABASE_URL ? require('./postgres').hostedDatabase(process.env.DATABASE_URL) : null;
  let database=join(dir,'fleet.sqlite');
  if (!store && !process.env.FLEET_DATA_KEY && !existsSync(database)) {
    console.warn('Development only: no FLEET_DATA_KEY. SQLite data will expire on restart.');
    database=':memory:';
  }
  return createApp({origin,database,clientId,allowed,store,handlerOnly:hosted});
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8000);
  configuredApp().listen(port,process.env.HOST || '127.0.0.1',()=>console.log('Fleet server ready on port ' + port));
}
module.exports = {sqliteStore, createApp, configuredApp, assets, assetPath};
