// Shared by the signed-in browser and the read-only background connection.
// The DB stores call references, never these conversation bodies.
const callMail = (() => {
  const {decodeBody:decode,dispatchSource:source,invoiceRecipient:address} =
    typeof module==='undefined' ? {decodeBody,dispatchSource,invoiceRecipient} : require('./gmail');
  const valid = value=>typeof value==='string' && /^[a-zA-Z0-9_-]+$/.test(value);
  const field = (message,name)=>(message.payload?.headers || [])
    .filter(h=>h.name.toLowerCase()===name).map(h=>h.value).join(', ').trim();
  const mailbox = value=>address({mailFrom:value}).toLowerCase();
  const allowed = message=>!message.labelIds?.some(label=>['DRAFT','SPAM','TRASH'].includes(label));

  function messages(job,thread) {
    const number=job.dispatchNumber || job.id;
    const anchors = new Set([job.originalMessageId,job.messageId,...(job.mailIds || [])].filter(Boolean));
    const participants = new Set(['dispatch@rustystowingltd.com',address(job).toLowerCase()]);
    const rows = [];
    let linked=false, mixed=false;
    for (const mail of thread.messages || []) {
      if (!valid(mail.id) || !allowed(mail) || !mail.payload) continue;
      const sent = mail.labelIds?.includes('SENT');
      const subject = field(mail,'subject');
      const text = decode(mail.payload).trim();
      const at = Number(mail.internalDate);
      if (!Number.isFinite(at)) continue;
      const item=source(mail,mail.id);
      const parsed=item?.data;
      const reassignment=item?.change && anchors.has(mail.id) && [item.changedId,parsed.id].includes(number);
      // A Tonks receipt number is independent of the call on our sent updates.
      const referenceText=sent && text.split(/\r?\n/)[0]==='Tonks Towing · Call '+number ?
        text.replace(/^Tonks invoice #[a-z0-9_-]+\r?$/gim,'') : text;
      const refs = [...(subject+'\n'+referenceText).matchAll(/\b(?:call|invoice|job)\s*(?:no\.?|number|id)?\s*[:#-]?\s*(\d+)\b/gi),
        ...text.matchAll(/\b\d+\s+(\d+)\s+[^:\n]+::/g)].map(m=>m[1]);
      if (!reassignment && (refs.some(id=>id!==number) || (parsed && ((parsed.id!==job.id && parsed.id!==number) || (parsed.provider!=='Unassigned' && parsed.provider!==job.provider) ||
          (parsed.vin && job.vin && parsed.vin.toUpperCase()!==job.vin.toUpperCase()))))) {
        mixed=true;
        continue;
      }
      const anchor = !sent && anchors.has(mail.id) && (reassignment || parsed?.id===job.id || parsed?.id===number);
      if (anchor) {
        linked=true;
        participants.add(mailbox(field(mail,'from')));
        participants.add(mailbox(field(mail,'reply-to')));
      }
      const parties = (sent ? field(mail,'to').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/) : [field(mail,'from')]).map(mailbox);
      const explicit = refs.includes(number) || subject.split(/[^a-z0-9]+/i).includes(number) ||
        [...text.matchAll(/#(\d+)\b/g)].some(match=>match[1]===number);
      rows.push({id:mail.id,threadId:valid(mail.threadId) ? mail.threadId : valid(thread.id) ? thread.id : '',subject,at,text,parties,explicit,anchor,direction:sent?'Sent':'Received'});
    }
    const result=[];
    for (const row of rows) {
      const party = row.parties.find(p=>p && participants.has(p));
      if (!row.anchor && !party) continue;
      // Untagged replies belong only to a thread with one unambiguous source.
      if (!row.anchor && (!linked || mixed) && !row.explicit) continue;
      if (!linked && (!job.received || Math.abs(row.at-job.received)>7*86400000)) continue;
      result.push({id:row.id,at:row.at,direction:row.direction,party:party || '',threadId:row.threadId,subject:row.subject.slice(0,300),
        text:row.text.length>12000 ? row.text.slice(0,12000)+'… [continued in Gmail]' : row.text});
    }
    return result;
  }

  async function page(job,read,cursor) {
    const temporary=/^TEMP-[a-zA-Z0-9_-]+$/.test(job.id);
    if (!temporary && !/^\d{1,32}$/.test(job.id)) return {messages:[]};
    const threads = [...new Set([job.originalThreadId,...(job.mailThreadIds || [])].filter(valid))];
    const sourceId = job.originalMessageId || job.mailIds?.[0] || job.messageId;
    if (!threads.length && valid(sourceId)) {
      const original = await read('messages/'+sourceId+'?format=minimal');
      if (valid(original?.threadId)) threads.push(original.threadId);
    }
    const offset = Number.isSafeInteger(cursor?.offset) && cursor.offset>=0 ? cursor.offset : 0;
    const ids = threads.slice(offset,offset+4);
    // Separate emails with the exact call number can be outside the original thread.
    const number=job.dispatchNumber || job.id;
    const params = new URLSearchParams({q:'-in:drafts "'+number+'"',maxResults:'4'});
    if (cursor?.token) params.set('pageToken',cursor.token);
    const list = !/^\d{1,32}$/.test(number) || cursor?.done ? {} : await read('threads?'+params);
    for (const t of list.threads || []) if (valid(t.id) && !threads.includes(t.id)) ids.push(t.id);
    const found = new Map();
    for (let i=0;i<ids.length;i+=4) {
      await Promise.all(ids.slice(i,i+4).map(async id=>{
        const thread = await read('threads/'+id+'?format=full');
        if (!thread) return;
        for (const item of messages(job,thread)) found.set(item.id,item);
      }));
    }
    const token = list.nextPageToken;
    const more = token || offset+4<threads.length;
    return {messages:[...found.values()].sort((a,b)=>b.at-a.at),
      cursor:more ? {token,offset:offset+4,done:!token} : null};
  }
  return {messages,page};
})();
if (typeof module!=='undefined') module.exports=callMail;
