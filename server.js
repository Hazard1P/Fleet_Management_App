const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');
const { readFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { OAuth2Client } = require('google-auth-library');

const assets = new Set(['index.html','office.html','operations.html','dispatch.html','styles.css',
  'main.js','rates.js','calls.js','record.js','gmail.js','account.js','history.js']);

function createApp({clientId, origin, database, verify, allowed = []}) {
  const google = new OAuth2Client(clientId);
  const authenticate = verify || (async idToken =>
    (await google.verifyIdToken({idToken, audience:clientId})).getPayload());
  const db = new DatabaseSync(database);
  db.exec(`
    CREATE TABLE IF NOT EXISTS calls (
      owner TEXT, id TEXT, version INTEGER, body TEXT, PRIMARY KEY(owner,id)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, owner TEXT, email TEXT, expires INTEGER
    );
  `);
  const list = db.prepare('SELECT version,body FROM calls WHERE owner=? AND version>? ORDER BY version');
  const latest = db.prepare('SELECT COALESCE(MAX(version),0) AS revision FROM calls WHERE owner=?');
  const get = db.prepare('SELECT version,body FROM calls WHERE owner=? AND id=?');
  const save = db.prepare('INSERT OR REPLACE INTO calls VALUES(?,?,?,?)');
  const cookie = (token, age) => 'fleet=' + token + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=' + age +
    (origin.startsWith('https:') ? '; Secure' : '');

  const server = http.createServer(async (req,res) => {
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
      if (!path.startsWith('/api/')) {
        const name = path === '/' ? 'index.html' : path.slice(1);
        if (!assets.has(name)) return json(404);
        const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
        res.setHeader('Content-Type', type + '; charset=utf-8');
        return res.end(readFileSync(join(__dirname,name)));
      }
      const post = req.method === 'POST';
      if (!post && req.method !== 'GET') return json(405);
      let body;
      if (post) {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(403);
        let text = '';
        req.setEncoding('utf8');
        for await (const chunk of req) {
          text += chunk;
          if (text.length > 4000000) return json(413);
        }
        try { body = JSON.parse(text); } catch { return json(400); }
      }
      const token = req.headers.cookie?.match(/(?:^|; *)fleet=([a-f0-9]+)/)?.[1] || '';
      let user = db.prepare('SELECT owner,email FROM sessions WHERE token=? AND expires>?').get(token,Date.now());
      if (user && allowed.length && !allowed.includes(user.email.toLowerCase())) user = undefined;
      if (path === '/api/session' && !post) return json(200,{clientId,user});
      if (path === '/api/login' && post) {
        if (!clientId || typeof body?.credential !== 'string') return json(400);
        let claims;
        try { claims = await authenticate(body.credential); } catch { return json(401); }
        if (!claims?.sub || !claims.email_verified || !claims.email) return json(401);
        if (allowed.length && !allowed.includes(claims.email.toLowerCase())) return json(403);
        const id = randomBytes(32).toString('hex');
        db.prepare('DELETE FROM sessions WHERE token=? OR expires<=?').run(token,Date.now());
        db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(id,claims.sub,claims.email,Date.now()+86400000);
        res.setHeader('Set-Cookie',cookie(id,86400));
        return json(200);
      }
      if (path === '/api/logout' && post) {
        db.prepare('DELETE FROM sessions WHERE token=?').run(token);
        res.setHeader('Set-Cookie',cookie('',0));
        return json(200);
      }
      if (!user || !clientId) return json(401);
      if (path !== '/api/calls') return json(404);
      const {owner} = user;
      // A tab opened under a previous account must never write into a new session.
      if (req.headers['x-fleet-account'] !== owner) return json(401);
      const since = Number(url.searchParams.get('since') || 0);
      if (!Number.isSafeInteger(since) || since < 0) return json(400);
      let revision = latest.get(owner).revision;
      if (post) {
        const changes = body?.changes;
        if (!Array.isArray(changes) || changes.some(({call,version}) =>
          typeof call?.id !== 'string' || !call.id.trim() || typeof call.provider !== 'string' ||
          !Number.isSafeInteger(version))) return json(400);
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const {call,version} of changes) {
            const existing = get.get(owner,call.id);
            const serialized = JSON.stringify(call);
            if (existing?.body === serialized) continue;
            if ((existing?.version || 0) !== version) {
              db.exec('ROLLBACK');
              return json(409,{id:call.id});
            }
            save.run(owner,call.id,++revision,serialized);
          }
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      }
      return json(200,{revision,changes:list.all(owner,since).map(row=>({version:row.version,call:JSON.parse(row.body)}))});
    } catch { json(500); }
  });
  server.on('close',()=>db.close());
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8000);
  const dir = process.env.FLEET_DATA_DIR || join(__dirname,'data');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const origin = new URL(process.env.APP_ORIGIN || 'http://localhost:' + port).origin;
  if (!origin.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
    throw Error('Use HTTPS for hosted installations.');
  if (origin.startsWith('https:') && !process.env.GOOGLE_CLIENT_ID)
    throw Error('Set GOOGLE_CLIENT_ID before hosting.');
  createApp({origin, database:join(dir,'fleet.sqlite'),clientId:process.env.GOOGLE_CLIENT_ID || '',
    allowed:(process.env.FLEET_ALLOWED_EMAILS || '').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean)})
    .listen(port,process.env.HOST || '127.0.0.1',()=>console.log('Fleet server ready at ' + origin));
}
module.exports = {createApp};
