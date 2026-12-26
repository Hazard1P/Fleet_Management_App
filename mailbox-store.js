const {validateMapPins}=require('./map-pins');
const {reconcileMail} = require('./history');
function mailboxes(pool, protection) {
  const seal = (owner,data) => protection.seal(JSON.stringify(data),['gmail',owner]);
  const decode = (owner,row)=>JSON.parse(protection.open(row.body,['call',owner,row.id,Number(row.version)]));
  return {
    async call(owner,id) {
      const {rows}=await pool.query('SELECT id,version,body FROM fleet_private.calls WHERE owner=$1 AND id=$2',[owner,id]);
      return rows.length ? decode(owner,rows[0]) : null;
    },
    async connect(user, refresh) {
      const data = seal(user.owner,{refresh,email:user.email.toLowerCase()});
      await pool.query(`INSERT INTO fleet_private.mailboxes(owner,grant_data,checkpoint)
        VALUES($1,$2,$3) ON CONFLICT(owner) DO UPDATE SET grant_data=$2,
        lease=NULL, issue=NULL, checked_at=NULL, available_at=now()`,
        [user.owner,data,Math.floor(Date.now()/1000)-86400]);
    },
    async disconnect(owner) {
      await pool.query('DELETE FROM fleet_private.mailboxes WHERE owner=$1',[owner]);
    },
    // Preserve the encrypted grant and checkpoint, but invalidate any claimed
    // polling lease and stop scheduling this account until verified sign-in.
    async pause(owner) {
      await pool.query("UPDATE fleet_private.mailboxes SET lease=NULL,available_at='infinity' WHERE owner=$1",[owner]);
    },
    async resume(owner) {
      await pool.query("UPDATE fleet_private.mailboxes SET available_at=now() WHERE owner=$1 AND available_at='infinity'",[owner]);
    },
    async forOwner(owner) {
      const {rows} = await pool.query('SELECT owner,grant_data FROM fleet_private.mailboxes WHERE owner=$1',[owner]);
      return rows.length ? this.credentials(rows[0]) : null;
    },
    async status(owner) {
      const result = await pool.query('SELECT owner,grant_data,checked_at,issue FROM fleet_private.mailboxes WHERE owner=$1',[owner]);
      const row=result.rows[0];
      return row ? {checked_at:row.checked_at,issue:row.issue,historyDone:Boolean(this.credentials(row).historyDone)} : null;
    },
    async claim() {
      return (await pool.query(`UPDATE fleet_private.mailboxes SET lease=gen_random_uuid(),
        available_at=now()+interval '2 minutes' WHERE owner IN
        (SELECT owner FROM fleet_private.mailboxes WHERE available_at<=now()
         AND issue IS DISTINCT FROM 'reconnect' ORDER BY available_at LIMIT 8 FOR UPDATE SKIP LOCKED)
        RETURNING owner,lease,grant_data,checkpoint`)).rows;
    },
    credentials(row) {
      return JSON.parse(protection.open(row.grant_data,['gmail',row.owner]));
    },
    async fail(row,issue) {
      await pool.query(`UPDATE fleet_private.mailboxes SET issue=$3,lease=NULL,
        available_at=now()+interval '30 seconds' WHERE owner=$1 AND lease=$2`,
        [row.owner,row.lease,issue]);
    },
    async finish(row,grant,checkpoint,messages) {
      const db = await pool.connect();
      const {owner,lease} = row;
      let imported=[];
      try {
        await db.query('BEGIN');
        const updated = await db.query(`UPDATE fleet_private.mailboxes SET checked_at=now(),
          available_at=now()+interval '15 seconds',lease=NULL,issue=NULL,grant_data=$3,checkpoint=$4
          WHERE owner=$1 AND lease=$2`, [owner,lease,seal(owner,grant),checkpoint]);
        // Disconnect or reauthorization cancels any in-flight work.
        if (updated.rowCount && messages.length) {
          await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[owner]);
          const result = await db.query('SELECT COALESCE(MAX(version),0) AS n FROM fleet_private.calls WHERE owner=$1',[owner]);
          let version = Number(result.rows[0].n);
          const ids=[...new Set(messages.flatMap(message=>[message.data.id,message.changedId].filter(Boolean)))];
          const {rows}=await db.query('SELECT id,version,body FROM fleet_private.calls WHERE owner=$1 AND (id=ANY($2::text[]) OR id LIKE $3)',[owner,ids,'TEMP-%']);
          const {created,updated:revisions}=reconcileMail(messages,rows.map(record=>decode(owner,record)));
          imported=[...created,...revisions].map(validateMapPins);
          for (const call of imported) {
            version++;
            const body = protection.seal(JSON.stringify(call),['call',owner,call.id,version]);
            await db.query(`INSERT INTO fleet_private.calls(owner,id,version,body) VALUES($1,$2,$3,$4)
              ON CONFLICT(owner,id) DO UPDATE SET version=EXCLUDED.version,body=EXCLUDED.body`,[owner,call.id,version,body]);
          }
        }
        await db.query('COMMIT');
        return imported;
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally { db.release(); }
    },
  };
}
module.exports = {mailboxes};
