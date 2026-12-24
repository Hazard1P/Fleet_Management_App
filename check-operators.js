// Server-side only. No Gmail requests, call contents, addresses or tokens in output.
const {Client}=require('pg');
const {databaseConfig}=require('./postgres');
const {recordProtection}=require('./protection');
const {mailboxes}=require('./mailbox-store');

async function audit(db,protection,emails,now=Date.now()) {
  const approved=new Map();
  for (const value of emails.split(',')) {
    const email=value.trim().toLowerCase();
    if (email && !approved.has(email)) approved.set(email,[]);
  }
  if (!approved.size) throw Object.assign(new Error(),{code:'EMAILS_REQUIRED'});
  const boxes=mailboxes(db,protection);
  const {rows}=await db.query('SELECT owner,grant_data,checked_at,issue FROM fleet_private.mailboxes');
  let unreadable=0,unlisted=0;
  for (const row of rows) {
    try {
      const grant=boxes.credentials(row);
      const matches=approved.get(grant.email.toLowerCase());
      if (!matches) { unlisted++; continue; }
      const age=row.checked_at ? now-new Date(row.checked_at).getTime() : NaN;
      const status=!grant.refresh || row.issue==='reconnect' ? 'Reconnect Gmail' :
        row.issue ? 'Sync error' : !row.checked_at ? 'No successful check' :
        !(age>=-60000 && age<=300000) ? 'Check scheduler' : 'Recent check';
      matches.push({status,lastCheck:row.checked_at?.toISOString() || '-',history:grant.historyDone?'Complete':'Pending'});
    } catch { unreadable++; }
  }
  const operators=[...approved.values()].map((matches,i)=>({
    operator:i+1,...(matches.length===1 ? matches[0] :
      {status:matches.length?'Multiple connections':unreadable?'Unable to verify':'Not connected'})
  }));
  return {operators,unreadable,unlisted,ok:!unreadable && !unlisted &&
    operators.every(item=>item.status==='Recent check' && item.history==='Complete')};
}

async function main() {
  const {DATABASE_URL,FLEET_ALLOWED_EMAILS}=process.env;
  if (!DATABASE_URL) throw Object.assign(new Error(),{code:'DATABASE_URL_MISSING'});
  const protection=recordProtection();
  const db=new Client({...databaseConfig(DATABASE_URL),connectionTimeoutMillis:10000});
  try {
    await db.connect();
    const result=await audit(db,protection,FLEET_ALLOWED_EMAILS || '');
    console.log('Operators in FLEET_ALLOWED_EMAILS order (unique addresses). Last checks in UTC.');
    console.table(result.operators);
    console.log('Unreadable records:',result.unreadable,'Unlisted connections:',result.unlisted);
    if (!result.ok) process.exitCode=1;
  } finally { await db.end(); }
}
if (require.main===module) main().catch(error=>{
  console.error('Operator check failed',/^[A-Z0-9_]{1,48}$/.test(error.code || '') ? error.code : 'CHECK_FAILED');
  process.exitCode=1;
});
module.exports={audit};
