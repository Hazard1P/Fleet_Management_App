const { Pool } = require('pg');

function postgresStore(config) {
  const pool = new Pool({max:4, connectionTimeoutMillis:10000, idleTimeoutMillis:30000, ...config});
  pool.on('error', error => console.error('Database connection closed',error.code));
  return {
    close: () => pool.end(),
    async ready() {
      await pool.query('SELECT 1 FROM fleet_private.calls, fleet_private.sessions LIMIT 0');
    },
    async session(token) {
      const result = await pool.query(
        'SELECT owner,email FROM fleet_private.sessions WHERE token=$1 AND expires>$2',[token,Date.now()]);
      return result.rows[0];
    },
    async login(token, id, claims) {
      await pool.query('DELETE FROM fleet_private.sessions WHERE token=$1 OR expires<=$2',[token,Date.now()]);
      await pool.query('INSERT INTO fleet_private.sessions VALUES($1,$2,$3,$4)',
        [id,claims.sub,claims.email,Date.now()+86400000]);
    },
    logout: token => pool.query('DELETE FROM fleet_private.sessions WHERE token=$1',[token]),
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
          if (existing?.body === body) continue;
          if (Number(existing?.version || 0) !== version) {
            await client.query('ROLLBACK');
            return {conflict:call.id};
          }
          await client.query(`INSERT INTO fleet_private.calls VALUES($1,$2,$3,$4)
            ON CONFLICT (owner,id) DO UPDATE SET version=EXCLUDED.version, body=EXCLUDED.body`,
            [owner,call.id,++revision,body]);
        }
        const result = await client.query(
          'SELECT version,body FROM fleet_private.calls WHERE owner=$1 AND version>$2 AND version<=$3 ORDER BY version',
          [owner,since,revision]);
        await client.query('COMMIT');
        return {revision,changes:result.rows.map(row=>({version:Number(row.version),call:JSON.parse(row.body)}))};
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
  };
}

function hostedDatabase(connectionString) {
  const url = new URL(connectionString);
  if (!['postgres:','postgresql:'].includes(url.protocol) || url.search)
    throw Error('Use the Postgres session pooler URL without query parameters.');
  return postgresStore({connectionString, ssl:{rejectUnauthorized:true,
    ...(process.env.PG_CA_CERT ? {ca:process.env.PG_CA_CERT.replace(/\\n/g,'\n')} : {})}});
}

module.exports = {postgresStore,hostedDatabase};
