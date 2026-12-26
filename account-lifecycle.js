// The immutable Google subject identifies the account, never the email address
// or currently selected browser account. Use the existing encrypted store;
// existing users are active by default, with no schema migration or data copy.
const accountNamespace=owner=>'account-lifecycle:'+owner;
function activeRecord(record) {return record==null || record.active===true;}
async function accountActive(store,owner) {
  const {changes}=await store.sync(accountNamespace(owner),0,[]);
  return activeRecord(changes.find(row=>row.call.id==='state')?.call);
}
async function setAccountActive(store,owner,active) {
  for(let i=0;i<4;i++) {
    const {revision,changes}=await store.sync(accountNamespace(owner),0,[]);
    const prior=changes.find(row=>row.call.id==='state');
    if(activeRecord(prior?.call)===active) return false;
    const result=await store.sync(accountNamespace(owner),revision,[{version:prior?.version||0,call:{id:'state',active,changedAt:Date.now()}}]);
    if(!result.conflict)return true;
  }
  throw Error('Account state changed. Retry.');
}
async function activateAccount(store,owner) {
  // Delete any old sessions before reactivating so even a failed/partial
  // deactivation cannot allow previous device cookies to spring back to life.
  if(await accountActive(store,owner))return;
  await store.logoutOwner(owner);
  await setAccountActive(store,owner,true);
  // No mailbox table means no background grant existed. Active first-time
  // accounts never depend on optional mailbox configuration.
  try {await store.mailboxes?.resume(owner);}
  catch(error){if(error.code!=='42P01'){await setAccountActive(store,owner,false);throw error;}}
}
async function deactivateAccount(store,owner) {
  await setAccountActive(store,owner,false);
  // Invalidate ongoing background leases and all device sessions, not records.
  await store.logoutOwner(owner);
  try {await store.mailboxes?.pause(owner);}
  catch(error){if(error.code!=='42P01')throw error;}
}
module.exports={accountNamespace,activeRecord,accountActive,activateAccount,deactivateAccount};
