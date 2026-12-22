// Read-only test of the same TLS settings and database permissions as /api/health.
const { Client } = require('pg');
const { databaseConfig } = require('./postgres');

async function check() {
  if (!process.env.DATABASE_URL) throw Object.assign(new Error(),{code:'DATABASE_URL_MISSING'});
  const config = databaseConfig(process.env.DATABASE_URL);
  const client = new Client({...config, connectionTimeoutMillis:10000});
  try {
    await client.connect();
    await client.query('SELECT 1 FROM fleet_private.calls, fleet_private.sessions LIMIT 0');
    console.log('Verified TLS connection and access to both tables.');
  } finally { await client.end(); }
}

check().catch(error=>{
  const safeCode = /^[A-Z0-9_]{1,48}$/.test(error.code || '') ? error.code : 'CONNECTION_FAILED';
  console.error('Database check failed:',safeCode);
  process.exitCode = 1;
});
