const { Pool } = require('pg');
const lifecycle=require('./account-lifecycle');

const {databaseTLS,recordProtection} = require('./protection');

function postgresStore(config, protection = recordProtection(), trustSource = 'system') {
  const pool = new Pool({max:4, connectionTimeoutMillis:10000, idleTimeoutMillis:30000, ...config});
  pool.on('error', error => console.error('Database connection closed',error.code));
  return {
    trustSource,
    photos:require('./photo-store').postgresPhotos(pool,protection),
    mailboxes:require("./mailbox-store").mailboxes(pool,protection),
    close: () => pool.end(),
    async ready() {
      await pool.query('SELECT 1 FROM fleet_private.calls, fleet_private.sessions LIMIT 0');
    },
    async session(token) {
      const result = await pool.query(
        `SELECT s.owner,s.email,c.version,c.body FROM fleet_private.sessions s LEFT JOIN fleet_private.calls c
         ON c.owner=concat('account-lifecycle:',s.owner) AND c.id='state' WHERE s.token=$1 AND s.expires>$2`,[token,Date.now()]);
      const row=result.rows[0];if(!row)return undefined;
      const namespace=lifecycle.accountNamespace(row.owner);
      if(row.body && !lifecycle.activeRecord(JSON.parse(protection.open(row.body,['call',namespace,'state',Number(row.version)]))))return undefined;
      return {owner:row.owner,email:protection.open(row.email,['session',row.owner,token])};
    },
    async login(token, id, claims, expires) {
      await pool.query('DELETE FROM fleet_private.sessions WHERE token=$1 OR expires<=$2',[token,Date.now()]);
      await pool.query('INSERT INTO fleet_private.sessions VALUES($1,$2,$3,$4)',
        [id,claims.sub,protection.seal(claims.email,['session',claims.sub,id]),expires]);
    },
    logout: token => pool.query('DELETE FROM fleet_private.sessions WHERE token=$1',[token]),
    logoutOwner:owner=>pool.query('DELETE FROM fleet_private.sessions WHERE owner=$1',[owner]),
    accountActive(owner){return lifecycle.accountActive(this,owner);},
    activateAccount(owner){return lifecycle.activateAccount(this,owner);},
    deactivateAccount(owner){return lifecycle.deactivateAccount(this,owner);},
    async sync(owner,since,changes) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Serialize writes for this account across instances. Readers use a single snapshot.
        if (changes.length) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[owner]);
        const latest = await client.query(
          'SELECT COALESCE(MAX(version),0) AS revision FROM fleet_private.calls WHERE owner=$1',[owner]);
        let revision = Number(latest.rows[0].revision);
        for (const {call,version} of changes) {
          const existing = (await client.query(
            'SELECT version,body FROM fleet_private.calls WHERE owner=$1 AND id=$2',[owner,call.id])).rows[0];
          const body = JSON.stringify(call);
          if (existing && protection.open(existing.body,['call',owner,call.id,Number(existing.version)]) === body) continue;
          if (Number(existing?.version || 0) !== version) {
            await client.query('ROLLBACK');
            return {conflict:call.id};
          }
          revision++;
          const encrypted = protection.seal(body,['call',owner,call.id,revision]);
          await client.query(`INSERT INTO fleet_private.calls VALUES($1,$2,$3,$4)
            ON CONFLICT (owner,id) DO UPDATE SET version=EXCLUDED.version, body=EXCLUDED.body`,
            [owner,call.id,revision,encrypted]);
        }
        const result = await client.query(
          'SELECT id,version,body FROM fleet_private.calls WHERE owner=$1 AND version>$2 AND version<=$3 ORDER BY version',
          [owner,since,revision]);
        const updates = result.rows.map(row => {
          const version = Number(row.version);
          const call = JSON.parse(protection.open(row.body,['call',owner,row.id,version]));
          return {version,call};
        });
        await client.query('COMMIT');
        return {revision,changes:updates};
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
  };
}

function databaseConfig(connectionString) {
  const url = URL.parse(connectionString);
  if (!url?.hostname || !['postgres:','postgresql:'].includes(url.protocol) || url.search || url.hash)
    throw Object.assign(Error('Use the Postgres pooler URL without query parameters.'),{code:'DB_URL_INVALID'});
  const supabase = isSupabase(url.hostname);
  let custom = process.env.PG_CA_CERT?.trim() || '';
  let ssl;
  try {
    ssl = databaseTLS(custom);
  } catch (error) {
    if (!supabase || error.code !== 'DB_CA_INVALID') throw error;
    console.warn('Ignoring invalid PG_CA_CERT. Using verified Supabase and system roots.');
    custom = '';
    ssl = databaseTLS('');
  }
  if (supabase) {
    const pem = require('node:fs').readFileSync(require('node:path').join(__dirname,'certificates/prod-ca-2021.crt'),'utf8');
    const bundled = databaseTLS(pem);
    if (!bundled.ca) throw Error('Missing Supabase CA');
    if (ssl.ca) ssl.ca.push(bundled.ca.at(-1));
    else ssl.ca = bundled.ca;
  }
  const trustSource = (supabase ? 'supabase' : 'system') + (custom ? '+custom' : '');
  return {connectionString,ssl,trustSource};
}

function isSupabase(hostname) {
  const host = hostname.toLowerCase();
  return host.endsWith('.pooler.supabase.com') || host.endsWith('.supabase.co');
}

function hostedDatabase(connectionString) {
  const {trustSource,...config} = databaseConfig(connectionString);
  return postgresStore(config,recordProtection(),trustSource);
}

module.exports = {postgresStore,hostedDatabase,databaseConfig};
