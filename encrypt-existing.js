// Run only during maintenance, after backing up the database and the original key.
const {Client} = require('pg');
const {recordProtection} = require('./protection');
const {databaseConfig} = require('./postgres');

async function migrate(client, current, previous = current) {
  await client.query('BEGIN');
  try {
    const {rows} = await client.query('SELECT owner,id,version,body FROM fleet_private.calls FOR UPDATE');
    for (const {owner,id,version,body} of rows) {
      const context = ['call',owner,id,Number(version)];
      const text = body.startsWith('v1.') ? previous.open(body,context) : body;
      if (JSON.parse(text).id !== id) throw Error('Invalid record');
      await client.query('UPDATE fleet_private.calls SET body=$1 WHERE owner=$2 AND id=$3',
        [current.seal(text,context),owner,id]);
    }
    if ((await client.query("SELECT to_regclass('fleet_private.photos') AS photos")).rows[0].photos) {
      const keys = await client.query('SELECT owner,id,slot,version FROM fleet_private.photos FOR UPDATE');
      for (const {owner,id,slot,version} of keys.rows) {
        const key = [owner,id,slot,version];
        const {rows:[photo]} = await client.query('SELECT thumb,image FROM fleet_private.photos WHERE owner=$1 AND id=$2 AND slot=$3',key.slice(0,3));
        const rotate = field=>{
          const context = ['photo',...key,field];
          return current.seal(previous.open(photo[field],context),context);
        };
        await client.query('UPDATE fleet_private.photos SET thumb=$1,image=$2 WHERE owner=$3 AND id=$4 AND slot=$5',
          [rotate('thumb'),rotate('image'),owner,id,slot]);
      }
    }
    if ((await client.query("SELECT to_regclass('fleet_private.mailboxes') AS mailboxes")).rows[0].mailboxes) {
      const grants=await client.query('SELECT owner,grant_data FROM fleet_private.mailboxes FOR UPDATE');
      for (const {owner,grant_data} of grants.rows) {
        const context=['gmail',owner];
        const sealed=current.seal(previous.open(grant_data,context),context);
        await client.query('UPDATE fleet_private.mailboxes SET grant_data=$1 WHERE owner=$2',[sealed,owner]);
      }
    }
    await client.query('DELETE FROM fleet_private.sessions');
    await client.query('COMMIT');
    return rows.length;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function run() {
  const client = new Client(databaseConfig(process.env.DATABASE_URL));
  const current = recordProtection();
  const previous = process.env.FLEET_PREVIOUS_KEY ? recordProtection(process.env.FLEET_PREVIOUS_KEY) : current;
  await client.connect();
  try {
    console.log('Protected calls:',await migrate(client,current,previous));
  } finally { await client.end(); }
}
if (require.main === module) run().catch(()=>{
  console.error('Migration failed. Check the database connection, backup and keys before retrying.');
  process.exitCode = 1;
});
module.exports = {migrate};
