// Google Identity Services token model. Keep access tokens in this page only.
// Photo and shift-accounting email share this fixed office address.
const odometerAddress='dispatch@rustystowingltd.com';
const dispatchQuery = '-in:sent -in:drafts {pickup subject:DD "pick up" "pick-up" RCMP "Royal Canadian Mounted Police" ICBC "Insurance Corporation of British Columbia" from:dispatch@rustystowingltd.com}';
function dispatchLookupNumber(value) {
  return value.trim().match(/^(?:(?:re:\s*)*dd_|#\s*)?(\d{1,24})$/i)?.[1] || '';
}

function dispatchLookupQuery(number) {
  if (!/^\d{1,24}$/.test(number)) throw Error('Invalid call number');
  return '-in:sent -in:drafts {"'+number+'" subject:"DD_'+number+'"}';
}

// Decimal degrees, latitude first. Never infer coordinates from an address.
function dispatchPoint(value) {
  const pair=/^([+-]?\d{1,2}(?:\.\d+)?)\s*,\s*([+-]?\d{1,3}(?:\.\d+)?)$/.exec(value);
  if (!pair) return null;
  const lat=Number(pair[1]),lng=Number(pair[2]);
  return Math.abs(lat)<=90 && Math.abs(lng)<=180 && (lat || lng) ? {lat,lng} : null;
}

function parseDispatch(raw,subject='',dispatchMessageId='') {
  const police=/\bR\.?\s*C\.?\s*M\.?\s*P\b|\bRoyal Canadian Mounted Police\b/i;
  const icbc=/\bI\.?\s*C\.?\s*B\.?\s*C\b|\bInsurance Corporation of (?:British Columbia|BC)\b/i;
  const text = raw.replace(/\r?\n\s*(?=(?:pick[ -]?up|scene location|location|drop[ -]?off|destination|GPS|coordinates|RO Info|vehicle info|badge|file|bill to|tow to|job (?:#|number|no\.?|id)|call (?:#|number))\b)/gi,'::')
    .replace(/\s+/g, ' ').trim();
  const geoLabel=/^(?:(pickup|pick-up|pick up|drop[ -]?off|destination|tow to)\s+)?(?:gps|coordinates)\s*[:=]\s*/i;
  const heading=text.split(/::+/,1)[0];
  const header = /^(?:pick[ -]?up|location|scene location)\b/i.test(heading) ? null : heading.match(/\b(\d+)\s+(\d+)\s+([^:]+)$/);
  // Dispatch may split the numeric header and pickup across subject and body.
  const singleHeader=/^[<\[]*\s*(\d{1,24})\s+((?:TOW\s+)?(?:R\.?\s*C\.?\s*M\.?\s*P\.?|I\.?\s*C\.?\s*B\.?\s*C\.?|Royal Canadian Mounted Police|Insurance Corporation of (?:British Columbia|BC))(?:\s+(?:RC|IC|TOW))?)\s*[\]>]*$/i;
  const subjectHeading=subject.replace(/^(?:(?:re|fw|fwd):\s*)+/i,'').split(/::+/,1)[0].trim();
  const subjectPair=subjectHeading.match(/^(\d+)\s+(\d+)\s+(.+)$/);
  const subjectId=subjectHeading.match(singleHeader)?.[1] ||
    (subjectPair && (police.test(subjectPair[3]) || icbc.test(subjectPair[3])) ? subjectPair[2] : undefined);
  // Some agency feeds repeat the provider in the service-code column.
  const single=heading.replace(/\b(RCMP|ICBC)\s+\1(?=\s*[\]>]*$)/i,'$1').match(singleHeader);
  const pickup = /^(?:pick[ -]?up(?:\s+(?:at|location|address)\b|(?=\s*[:-]))|(?:scene )?location(?=\s*[:-]))\s*[:-]?\s*/i;
  // Unit and street numbers can resemble a second dispatch header.
  if (text.split(/::+/).filter(field=>pickup.test(field.trim())).length>1 ||
      (text.match(/\b\d+\s+\d+\s+[^:]+::+\s*(?:\d+\s*::+\s*)?RO Info:/gi) || []).length>1)
    throw Error('Multiple calls detected. Paste only the current call.');
  const fields = text.split(/::+|:(?=PHONE#)/i).map(s => s.trim());
  const coordinates={location:[],destination:[]};
  for (const field of fields) {
    const match=field.match(geoLabel);
    if (!match) continue;
    const key=/^(drop|destination|tow)/i.test(match[1])?'destination':'location';
    coordinates[key].push(field.slice(match[0].length).replace(/[\]>]+$/, '').trim());
  }
  const get = pattern => fields.find(s => pattern.test(s))?.replace(pattern, '').trim() || '';
  const [vehicle, vin = ''] = get(/^Vehicle Info:\s*/i).split(/\s*\/\s*/);
  const billTo = get(/^Bill to\s*-?\s*/i).replace(/[\]>]+$/, '');
  const identify = value => {
    if (police.test(value)) return 'RCMP';
    if (/\bJon['’]?s\b/i.test(value)) return "Jon's";
    if (icbc.test(value)) return 'ICBC';
  };
  const listed = identify(header?.[3] || single?.[2] || '') || identify(billTo) || Object.keys(typeof module === "undefined" ? defaultRates : require("./rates").defaultRates).find(p =>
    (header?.[3] + ' ' + billTo).toLowerCase().includes(p.toLowerCase()));
  const agency=value=>police.test(value)?'RCMP':icbc.test(value)?'ICBC':'';
  const headingAgency=/^(?:RCMP|R\.C\.|Royal Canadian Mounted Police|ICBC|I\.C\.|Insurance Corporation|TOW\b|Call\b)/i.test(heading) ? agency(heading) : '';
  const provider=listed || headingAgency || agency(subject);
  const structured=fields.some(field=>geoLabel.test(field) || pickup.test(field) ||
    /^(?:(?:vehicle info|ro info|gps|coordinates|bill to|tow to)\s*[:\-]|phone#)/i.test(field));
  const agencyNotice=[heading,subject].some(value=>/^(?:new\s+)?(?:RCMP|ICBC)(?:\s+(?:call|dispatch|tow|RC|IC))?$/i.test(value.trim()));
  const dispatch=!!dispatchMessageId && !/^\s*(?:re|fw|fwd):/i.test(subject) &&
    (structured || agencyNotice || /\b(?:new (?:call|dispatch)|tow request|dispatch(?:ed)? call|call\s*(?:number|no\.?|#|id)\s*[:#-]?\s*\d+)\b/i.test(subject+' '+heading));
  const labelled=(provider || dispatch) ? [...(subject+'::'+text).matchAll(/\bcall\s*(?:number|no\.?|#|id)\s*[:#-]?\s*(\d{1,24})(?![\w-])/gi)].map(m=>m[1]) : [];
  if (subjectId) labelled.push(subjectId);
  // DD subjects identify sparse single-number dispatches. In a two-number
  // header the first number can be a dispatch reference, not the job ID.
  const dd=subject.trim().match(/^DD_(\d{1,24})$/i);
  const dispatchTemplate=fields.some(s=>/^vehicle info:/i.test(s)) &&
    fields.some(s=>/^(?:ro info|tow to|bill to)\b/i.test(s));
  if (dd && !header && structured && (provider || dispatch || dispatchTemplate)) labelled.push(dd[1]);
  const dispatchId=header?.[2] || single?.[1];
  if (new Set(labelled).size>1 || (dispatchId && labelled.length && labelled[0]!==dispatchId))
    throw Error('Conflicting call numbers.');
  const id=dispatchId || labelled[0] || (dispatch ? 'TEMP-'+dispatchMessageId : '');
  const i = fields.findIndex(s => !geoLabel.test(s) && pickup.test(s));
  const location = (i<0?'':fields[i].replace(pickup,'')).replace(/[\]>]+$/, '').trim();
  if ((!provider && !dispatch && !structured) || !id || !(location || dispatchId || dispatch || structured || (dispatchMessageId && provider)))
    throw Error('Expected a recognizable dispatch.');
  const pickupAddress=/^(?:gps (?:unavailable|not available)|not provided|not available|n\/?a|none|unknown|tbd|pending|null|undefined|[-.?]+|0(?:\.0+)?,\s*0(?:\.0+)?)$/i.test(location) ? '' : location;
  const stops={location:pickupAddress,destination:fields.find(f=>!geoLabel.test(f) && /^(?:tow to|destination|drop[ -]?off)\b/i.test(f))?.replace(/^(?:tow to|destination|drop[ -]?off)\s*[:-]?\s*/i,'') || ''};
  const pins={};
  for (const key of Object.keys(stops)) {
    const direct=dispatchPoint(stops[key]);
    if (!direct && /^[+-]?[\d.]+\s*,\s*[+-]?[\d.]+$/.test(stops[key])) stops[key]='';
    const values=coordinates[key];
    const point=direct || (values.length===1 && dispatchPoint(values[0]));
    if (!point) continue;
    const coordinateOnly=Boolean(direct || !stops[key]);
    stops[key] ||= values[0];
    pins[key]={...point,address:stops[key],coordinateOnly};
  }
  const refs={};
  // Import only an explicitly labelled job number, never guess from the dispatch header.
  const jobNumbers=[...new Set(raw.split(/\r?\n|::+/).map(field=>field.trim().match(/^job\s*(?:number|no\.?|#|id)\s*[:#-]?\s*([a-z0-9][a-z0-9./_-]{0,63})$/i)?.[1]).filter(Boolean))];
  if (jobNumbers.length===1) refs.jobNumber=jobNumbers[0];
  const rfid=fields.map(field=>field.match(/^RFID\s*[:#-]?\s*(\d{1,24})$/i)).find(Boolean);
  if (rfid) refs.rfid=rfid[1];
  const bareFile=i>=0 && provider==='RCMP' && /^\d{2,4}-\d{1,12}$/.test(fields[i+1]);
  if (bareFile) refs.fileNumber=fields[i+1];
  const caseLabel=/^(?:officer\s+)?(badge|file)\s*(?:number|no\.?)?\s*[:#-]*\s*([a-z0-9][a-z0-9./_-]{0,63})[\]>]*$/i;
  if (['RCMP',"Jon's"].includes(provider)) {
    for (const field of fields) {
      const match=field.match(caseLabel);
      if (match && /\d/.test(match[2])) refs[match[1].toLowerCase()+'Number']=match[2];
    }
  }
  return {
    ...refs,
    id, reference: header ? header[1] + ' ' + header[3] : single?.[0] || provider, provider: provider || 'Unassigned',
    customer: get(/^RO Info:\s*/i), phone: get(/^PHONE#?\s*:?\s*/i),
    vehicle, vin, ...stops,...(Object.keys(pins).length?{pins}:{}), access: i<0 || geoLabel.test(fields[i+1]) || fields[i+1]===rfid?.[0] || bareFile || caseLabel.test(fields[i+1]) || /^(?:Tow to|Bill to|destination|drop[ -]?off)/i.test(fields[i+1]) ? '' : fields[i+1] || '',
    billTo,
  };
}

function decodeBody(part) {
  if (part.filename) return '';
  if (['text/plain','text/html'].includes(part.mimeType) && part.body?.data) {
    const binary = atob(part.body.data.replace(/-/g, '+').replace(/_/g, '/'));
    const decoded = new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
    if (part.mimeType === 'text/plain') return decoded;
    // Never insert email HTML into a document or fetch its embedded resources.
    return decoded.replace(/<\[/g,'[').replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<(?:br\b|\/p\b|\/div\b|\/tr\b)[^>]*>/gi,'\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&');
  }
  if (part.mimeType === 'multipart/alternative') {
    const plain = part.parts?.find(p => p.mimeType === 'text/plain');
    if (plain?.body?.data) return decodeBody(plain);
  }
  return (part.parts || []).map(decodeBody).filter(Boolean).join('\n');
}

// A thread can contain several calls. Only a provider and exact call number
// identify a candidate. A conflicting VIN or replay must never rewrite it.
function dispatchConflict(jobs, data, source) {
  const job = jobs.find(j => j.id === data.id);
  if (source && jobs.some(j => j.messageId === source.messageId || j.mailIds?.includes(source.messageId)))
    return 'Already imported';
  if (source?.data && (data.id !== source.data.id || (source.data.provider && data.provider !== source.data.provider)))
    return 'Email call number or provider changed';
  if (!job) return '';
  if (job.provider !== data.provider) return 'Provider mismatch';
  if (job.vin && data.vin && job.vin.toUpperCase() !== data.vin.toUpperCase()) return 'VIN mismatch';
  if (source && source.received <= (job.mailAt || (job.messageId && job.received) || 0))
    return 'Older or simultaneous email';
  return '';
}

function saveDispatch(jobs, data, source, now = Date.now()) {
  const conflict = dispatchConflict(jobs, data, source);
  if (conflict) throw Error(conflict);
  let job = jobs.find(j => j.id === data.id);
  if (!job) {
    job = {received:source?.received || now, status:'Received', invoiceStatus:'Draft', eta:'Pending', notes:''};
    jobs.unshift(job);
  }
  for (const [key,value] of Object.entries(data)) {
    if (key==='jobNumber' && (job.jobNumber || job.corrections?.some(edit=>edit.label==='Job number (accounting)'))) continue;
    if (value || !(key in job)) job[key] = value;
  }
  if (source) {
    if (!job.originalFrom && !(job.mailIds?.length > 1)) job.originalFrom = job.messageId ? job.mailFrom : source.mailFrom;
    job.mailIds = [...new Set([...(job.mailIds || []),job.messageId,source.messageId].filter(Boolean))];
    job.originalMessageId ||= job.mailIds[0];
    if (source.messageId===job.originalMessageId && source.threadId) job.originalThreadId ||= source.threadId;
    job.messageId = source.messageId;
    job.mailAt = source.received;
    job.mailFrom = source.mailFrom;
  }
  return job;
}

async function checkSendAccount(owner=account.user?.owner) {
  if(typeof verifyFleetSession==='function') await verifyFleetSession(owner);
  if(account.lock || account.blocked || account.user?.owner!==owner)throw Error('Fleet account changed. Nothing sent.');
}

// A Fleet cookie authenticates Fleet only. Share a verified foreground grant
// within this page, never with storage or the read-only background importer.
const sendScopes='https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send';
let sendAccess;
function clearSendAccess(token) {
  if (!token || sendAccess?.token===token) sendAccess=undefined;
}

async function gmailSendAccess() {
  const {user,clientId}=account;
  const owner=user?.owner,email=user?.email;
  const active=()=>owner && email && account.user===user && user.owner===owner && user.email===email &&
    account.clientId===clientId && !account.lock && !account.blocked;
  if (!active()) throw Error('Fleet account unavailable. Nothing sent.');
  if (sendAccess?.user!==user || sendAccess.owner!==owner || sendAccess.email!==email || sendAccess.clientId!==clientId)
    clearSendAccess();
  if (sendAccess?.pending) return sendAccess.pending;
  const entry=sendAccess ||= {user,owner,email,clientId};
  // Start GIS synchronously in the operator gesture. Never reopen on failure.
  entry.pending=(async()=>{
    if (!entry.token || Date.now()>=entry.until) {
      if (!window.google?.accounts?.oauth2) throw Error('Google is loading. Try again.');
      const result=await new Promise((resolve,reject)=>{
        const fail=()=>reject(Error('Gmail permission cancelled or unavailable. Nothing sent.'));
        google.accounts.oauth2.initTokenClient({
          client_id:clientId,login_hint:email,prompt:'',include_granted_scopes:false,
          scope:sendScopes,error_callback:fail,callback:r=>r.access_token && !r.error ? resolve(r) : fail(),
        }).requestAccessToken();
      });
      if (!sendScopes.split(' ').every(scope=>result.scope?.split(' ').includes(scope)))
        throw Error('Allow Gmail read and send access. Nothing sent.');
      entry.token=result.access_token;
      const seconds=Number(result.expires_in);
      entry.until=Date.now()+(Number.isFinite(seconds)?Math.max(0,seconds-60):0)*1000;
    }
    const ensure=()=>{
      if (!active() || entry!==sendAccess) throw Error('Gmail account changed. Nothing sent.');
    };
    ensure();
    await checkMailbox(entry.token);
    ensure();
    return {token:entry.token,until:entry.until};
  })();
  try { return await entry.pending; }
  finally { delete entry.pending; }
}

async function checkMailbox(token) {
  const owner=account.user?.owner;await checkSendAccount(owner);
  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile',
    {headers:{Authorization:'Bearer ' + token}});
  if (response.status===401) {
    clearSendAccess(token);
    throw Error('Gmail authorization expired or was revoked. Reconnect Gmail. Nothing sent.');
  }
  if (!response.ok) throw Error('Gmail access failed. Check the Gmail API and permissions.');
  const profile = await response.json();
  if (account.user?.owner!==owner || account.lock || account.blocked || profile.emailAddress?.toLowerCase() !== account.user.email.toLowerCase()) {
    clearSendAccess(token);
    throw Error('Choose the same Gmail address as your signed-in account.');
  }
}

function dispatchSource(mail,id) {
  if (!mail?.payload || mail.labelIds?.some(label=>['DRAFT','SENT','TRASH','SPAM'].includes(label))) return null;
  const mailFrom = mail.payload.headers?.find(h=>h.name.toLowerCase()==='from')?.value || '';
  try {
    const subject=mail.payload.headers?.find(h=>h.name.toLowerCase()==='subject')?.value || '';
    let decoded=decodeBody(mail.payload);
    // A DD message can have a plain-text placeholder and a complete HTML alternative.
    // Never combine alternatives or override a numbered or quoted plain dispatch.
    if (/^DD_\d{1,24}$/i.test(subject.trim()) && mail.payload.mimeType==='multipart/alternative' &&
        !/\d|::|>|\b(?:cancel\w*|withdraw\w*|re-?assign\w*|re-?dispatch\w*|wrote|forwarded)\b/i.test(decoded)) {
      const html=mail.payload.parts?.find(part=>part.mimeType==='text/html' && !part.filename);
      if (html) decoded=decodeBody(html);
    }
    const body=decoded.split(/\n(?:>+|On [^\n]* wrote:|[- ]+Original Message[- ]+)/i)[0];
    const dispatch=invoiceRecipient({mailFrom}).toLowerCase()==='dispatch@rustystowingltd.com';
    // Only explicit dispatch instructions. Ignore quoted replies, questions and free-form mentions.
    if (dispatch) {
      const instruction=/^(?:please\s+)?(?:(cancel(?:led|ed)?|withdraw(?:n)?|remove[d]?|re[- ]?assign(?:ed)?|re[- ]?dispatch(?:ed)?)\s*[: -]*\s*(?:(?:call|job)\s*)?#?\s*(\d{1,24})|(?:call|job|#)\s*#?\s*(\d{1,24})\s*[: -]*\s*(?:(?:has been|is)\s+)?(cancelled|canceled|withdrawn|removed|taken away|recalled|re[- ]?assigned|re[- ]?dispatched))(?:\s+(?:from you|to (?:another driver|another operator|you)))?[.!]*$/i;
      const first=body.trim().split(/\r?\n/,1)[0].trim();
      const match=first.match(instruction) || (!/^(?:re|fw|fwd):/i.test(subject) && subject.trim().match(instruction));
      if (match && !first.includes('?')) {
        const number=match[2] || match[3];
        const action=match[1] || match[4];
        const change=/^re[- ]?(?:assign|dispatch)/i.test(action) ?
          (/dispatch/i.test(action)?'Re-dispatched':'Reassigned') : 'Withdrawn';
        const rest=first.match(instruction)?body.trim().slice(first.length).trim():body.trim();
        let replacement;
        if (rest.includes('::')) {
          try { replacement=parseDispatch(rest,'',''); } catch {}
        }
        return {messageId:id,threadId:mail.threadId,mailFrom,received:Number(mail.internalDate),
          change,changedId:number,data:replacement || {id:number,provider:'Unassigned'},noticeOnly:!replacement};
      }
    }
    // Some dispatch systems put the entire structured call in the subject.
    const subjectCall=subject.includes('::') && !/^\s*(?:re|fw|fwd):/i.test(subject);
    const source=subjectCall && !/\b(?:pick[ -]?up|location|call\s*(?:number|id|no\.?|#))\b/i.test(body) && !/call\s*#/i.test(body) ? subject : body;
    return {messageId:id,threadId:mail.threadId,mailFrom,received:Number(mail.internalDate),data:parseDispatch(source,subject,
      invoiceRecipient({mailFrom}).toLowerCase()==='dispatch@rustystowingltd.com' ? id : '')};
  } catch { return null; }
}

if (typeof module !== 'undefined') module.exports = {odometerAddress,dispatchQuery,dispatchLookupNumber,dispatchLookupQuery,parseDispatch,decodeBody,dispatchSource,invoiceRecipient};

function encodeEmail(to,subject,body,replyHeaders=[]) {
    const encode = text => btoa(Array.from(new TextEncoder().encode(text), n => String.fromCharCode(n)).join(''));
    const encodedSubject = (subject.match(/.{1,10}/gu) || [])
      .map(chunk=>'=?UTF-8?B?' + encode(chunk) + '?=').join('\r\n ');
    const message = ['To: ' + to, 'Subject: ' + encodedSubject, ...replyHeaders, 'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 8bit', '', body].join('\r\n');
    return encode(message)
      .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

let invoiceSending = false;

function invoiceRecipient(job) {
  if (!job) return '';
  const header = job.originalFrom || (job.mailIds?.length>1 ? '' : job.mailFrom);
  if (!header || /[\r\n]/.test(header)) return '';
  const address = header.trim().match(/^(?:(?:"[^"]*"|[^@<>,;"]*)\s*<([^<>]+)>|([^<>]+))$/);
  const email = address?.[1] || address?.[2] || '';
  return /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email) ? email : '';
}

function invoiceProblem(job) {
  if (job.manualBilledReceipt) return 'Already billed · excluded from invoice sends.';
  if (categoryMismatch(job)) return 'Match hourly services to the ICBC vehicle category.';
  if (job.invoiceEvidence) return 'Prior invoice linked. Review the existing evidence before sending again.';
  if (linkedInvoiceNumberUsed(job,state.jobs)) return 'Invoice number linked to another call. Verify the reference.';
  if (ratesPending(job)) return pendingRateMessage(job);
  if (!account.user) return 'Sign in with your Google account.';
  if (!completedCall(job) || (job.events?.length && job.events.at(-1).phase!=='Stop')) return 'Complete the call first.';
  if (!invoiceRecipient(job)) return 'Check the original sender in Gmail.';
  const {lines,total} = calculateTotal();
  if (!job.revenue || !lines.length || invoiceChanged(job,lines) || job.revenue.total!==total)
    return 'Review the rates and save your invoice first.';
  if (account.blocked || pendingCalls().some(change=>change.call.id===job.id))
    return 'Wait for this invoice to sync to your account, then retry.';
  return '';
}

function tonksInvoice(job) {
  const number=job.payment?.invoiceNumber?.trim();
  return number ? 'Tonks invoice #'+number : '';
}

// The dispatch terminal shows eight plain-text lines and cannot open files.
function invoiceText(job) {
  const {lines,total,details}=job.revenue;
  const d=details || job;
  const clean=value=>String(value).replace(/\s+/gu,' ').trim();
  const fit=value=>{
    const chars=Array.from(clean(value));
    return chars.length>56 ? chars.slice(0,55).join('')+'…' : chars.join('');
  };
  const rows=['Tonks Towing · Call '+(job.dispatchNumber || job.id),tonksInvoice(job),
    'Total CAD · '+formatCurrency(total)].filter(Boolean).map(fit);
  const vehicle=fit([d.provider,d.vehicle].filter(Boolean).join(' · '));
  const charges=[];
  for (const line of lines) {
    const qty=line.type==='percent' ? Number((100*line.amount).toFixed(4))+'% ' :
      line.qty && line.qty!==1 ? Number(line.qty.toFixed(6))+'× ' : '';
    const item=fit(formatCurrency(line.subtotal)+' '+qty+line.label);
    const last=charges.at(-1);
    if (last && last.text.length+item.length+3<=56) {
      last.text+=' | '+item;
      last.count++;
    } else charges.push({text:item,count:1});
  }
  if (vehicle && rows.length+charges.length<8) rows.push(vehicle);
  const available=8-rows.length;
  const visible=charges.slice(0,charges.length>available ? available-1 : available);
  rows.push(...visible.map(row=>row.text));
  const count=visible.reduce((sum,row)=>sum+row.count,0);
  if (count<lines.length) {
    const extra=lines.slice(count).reduce((sum,line)=>sum+Math.round(line.subtotal*100),0);
    rows.push('Other charges ('+(lines.length-count)+') · '+formatCurrency(extra/100));
  }
  return rows.join('\r\n');
}

function recordInvoiceSend(job,invoice,reply,deferRender=false) {
  if (!state.jobs.includes(job) || job.revenue!==invoice) return;
  job.invoiceSent = {to:reply.to,at:Date.now(),sourceId:reply.sourceId,threadId:reply.payload.threadId};
  if (job.invoiceStatus!=='Paid') job.invoiceStatus='Invoiced';
  persistState();
  if (deferRender) return;
  renderInvoice();
  renderJobs();
  renderSnapshot();
}

async function sendOperatorInvoice(job) {
  const result = document.querySelector('#invoiceResult');
  const status = text=>{ if (result.dataset.job===job.id) result.textContent=text; };
  if (invoiceSending || job.shiftSending) return;
  const problem = invoiceProblem(job);
  if (problem) return status(problem);
  const to = invoiceRecipient(job);
  const invoice = job.revenue;
  const sourceId=job.originalMessageId || job.mailIds?.[0] || job.messageId;
  const owner=account.user.owner;
  const body = invoiceText(job);
  invoiceSending = true;
  const finish = ()=>{
    invoiceSending = false;
    showBilling(getInvoiceJob(),calculateTotal().lines);
  };
  document.querySelector('#emailInvoice').disabled = true;
  try {
    const {token}=await gmailSendAccess();
    const read=async path=>{
      const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+path,
        {headers:{Authorization:'Bearer '+token}});
      if (!res.ok) throw Error('Cannot open the original call email. Nothing sent.');
      return res.json();
    };
    const reply=await callReply(job,read,body,true);
    const prior=await threadHasInvoice(job,reply,read);
    if (account.user?.owner!==owner || sourceId!==(job.originalMessageId || job.mailIds?.[0] || job.messageId) ||
        reply.sourceId!==sourceId || job!==getInvoiceJob() || invoice!==job.revenue || body!==invoiceText(job) || invoiceProblem(job) || invoiceRecipient(job)!==to)
      throw Error('Call changed. Review the invoice again.');
    if (prior && !confirm('An invoice for this call is already in Gmail Sent. Send another full invoice for #'+(job.dispatchNumber || job.id)+'?')) return finish();
    if (!confirmReply(job,reply,body)) return finish();
    await checkSendAccount(owner);
    if(job!==getInvoiceJob() || invoice!==job.revenue || body!==invoiceText(job) || invoiceProblem(job))throw Error('Call changed. Review again. Nothing sent.');
    const sent = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',{
      method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(reply.payload),
    });
    if (!sent.ok) throw Error('Send unconfirmed. Check Gmail Sent before retrying.');
    recordInvoiceSend(job,invoice,reply);
    finish();
  } catch (error) { finish(); status(error instanceof TypeError ? 'Check Gmail Sent before retrying.' : error.message); }
}

// Gmail's message resource ID, thread ID and RFC Message-ID serve different purposes.
async function callReply(job,read,body,originalSender=false) {
  const sourceId = job.originalMessageId || job.mailIds?.[0] || job.messageId;
  if (!sourceId || !/^[a-zA-Z0-9_-]+$/.test(sourceId)) throw Error('No original Gmail message linked. Nothing sent.');
  const mail = await read('messages/'+sourceId+'?format=full');
  const invalid = () => Error('Cannot verify the original call email. Nothing sent.');
  if (mail?.id!==sourceId || (job.originalThreadId && mail.threadId!==job.originalThreadId) || !mail.threadId || !mail.payload?.headers) throw invalid();
  const header = name=>{
    const matches = mail.payload.headers.filter(h=>h.name.toLowerCase()===name);
    if (matches.length>1) throw invalid();
    const value = (matches[0]?.value || '').replace(/\r?\n[ \t]+/g,' ').trim();
    if (/[\r\n\0]/.test(value)) throw invalid();
    return value;
  };
  const parsed=dispatchSource(mail,sourceId)?.data;
  if (!parsed || (job.id.startsWith('TEMP-') && !job.dispatchNumber)) throw invalid();
  const from = invoiceRecipient({mailFrom:header('from')});
  const to = originalSender ? from : invoiceRecipient({mailFrom:header('reply-to') || from});
  const parent = header('message-id');
  if (parsed.id!==job.id || (parsed.provider && parsed.provider!=='Unassigned' && parsed.provider!==job.provider) ||
      !from || from.toLowerCase()!==invoiceRecipient(job).toLowerCase() || !to ||
      !/^<[^<>\s@]+@[^<>\s@]+>$/.test(parent)) throw invalid();
  const refs = header('references').match(/<[^<>\s@]+@[^<>\s@]+>/g) || [];
  const chain = [...new Set([...refs,parent])].join('\r\n ');
  const subject = header('subject');
  const raw = encodeEmail(to,subject,body,['In-Reply-To: '+parent,'References: '+chain]);
  return {sourceId,from,to,subject,payload:{threadId:mail.threadId,raw}};
}

function confirmReply(job,reply,body) {
  return confirm(['Reply to call '+job.id,'Original sender · '+reply.from,
    'Subject · '+(reply.subject || '(no subject)'), 'From '+(account.user?.email || 'connected Gmail'),
    'To '+reply.to,'',body,'','Send reply?'].join('\n'));
}

// Match our invoice format, not completion notices that also contain a receipt number.
function isInvoiceBody(job,text) {
  const lines=text.trim().split(/\r?\n/).map(line=>line.trim());
  return lines[0]==='Tonks Towing · Call '+(job.dispatchNumber || job.id) &&
    lines.some(line=>/^Total CAD · /i.test(line));
}

async function threadHasInvoice(job,reply,read) {
  const id=reply.payload.threadId;
  const thread=await read('threads/'+encodeURIComponent(id)+'?format=full');
  if (thread.id!==id || !thread.messages?.some(mail=>mail.id===reply.sourceId))
    throw Error('Could not verify Gmail thread for #'+job.id+'. Review before retrying.');
  return thread.messages.some(mail=>mail.labelIds?.includes('SENT') &&
    !mail.labelIds.includes('DRAFT') && mail.payload && isInvoiceBody(job,decodeBody(mail.payload)));
}

// Authorize once, verify each original message, then confirm the complete recipient list.
async function finishShift(output,selectedIds=null) {
  if (invoiceSending) return;
  const owner=account.user?.owner;
  const collect=()=>selectedIds ? bulkInvoices(state.jobs,selectedIds) : shiftRows(state.jobs);
  const rows=collect();
  if (selectedIds && (rows.length!==selectedIds.length || rows.some(r=>!r.job.revenue || r.problem))) {
    output.textContent='Selection changed. Review the matching invoices again.';
    return;
  }
  if (!rows.length || rows.some(r=>r.problem)) return;
  const snapshot=JSON.stringify(rows);
  const unchanged=()=>owner===account.user?.owner && !account.blocked && snapshot===JSON.stringify(collect());
  const base='https://gmail.googleapis.com/gmail/v1/users/me/';
  let count=0;
  invoiceSending=true;
  renderShift();
  try {
    output.textContent='Checking Gmail and saved invoices…';
    const {token}=await gmailSendAccess();
    const headers={Authorization:'Bearer '+token};
    const read=async path=>{
      const res=await fetch(base+path,{headers});
      if (!res.ok) throw Error('Cannot verify original email.');
      return res.json();
    };
    await syncCalls();
    if (selectedIds) {
      // The account API accepts at most 50 changed calls at once.
      for (let left=Math.ceil(pendingCalls().length/50); left && pendingCalls().length && !account.blocked && !account.syncFailed; left--) await syncCalls();
      if (pendingCalls().length || account.syncFailed || !unchanged()) throw Error('Check sync and review the selection again.');
    }
    const batch=[],skipped=[];
    for (const {job,total} of rows) {
      if (owner!==account.user?.owner || account.blocked) throw Error('Account changed. Review again.');
      output.textContent='Checking original email '+(batch.length+skipped.length+1)+' of '+rows.length+'…';
      const reply=await callReply(job,read,invoiceText(job),true);
      if (await threadHasInvoice(job,reply,read)) {
        skipped.push('#'+(job.dispatchNumber || job.id));
        continue;
      }
      batch.push({job,reply,total,original:JSON.stringify(job)});
    }
    if (!unchanged() || pendingCalls().length) throw Error('Calls changed or are still syncing. Review again.');
    const warning=skipped.length?'Already in Gmail Sent · skipped '+skipped.join(', ')+'. ':'';
    if (!batch.length) { output.textContent=warning+'No invoices sent.'; return; }
    const question=selectedIds ?
      'Send '+batch.length+' separate invoices from '+account.user.email+' for '+formatCurrency(roundCurrency(batch.reduce((sum,r)=>sum+r.total,0)))+' to the reviewed original senders?' :
      ['Send separate invoices from '+account.user.email+'?',...batch.map(({job,reply})=>
        [reply.to,invoiceText(job)].join('\n'))].join('\n');
    if (!confirm(warning+question)) {
      output.textContent=warning+'Cancelled. No invoices sent.';
      return;
    }
    for (const {job,reply,original} of batch) {
      const invoice=job.revenue;
      if (owner!==account.user?.owner || !state.jobs.includes(job) || JSON.stringify(job)!==original || account.blocked) throw Error('Call changed. Review again.');
      job.shiftSending=Date.now();
      persistState();
      await syncCalls();
      const {shiftSending,...rest}=job;
      if (!shiftSending || account.syncFailed || owner!==account.user?.owner || account.blocked || pendingCalls().length || !state.jobs.includes(job) || JSON.stringify(rest)!==original) {
        delete job.shiftSending;
        persistState();
        throw Error('Wait for calls to sync and retry.');
      }
      await checkSendAccount(owner);
      output.textContent='Sending '+(count+1)+' of '+batch.length+' · #'+job.id+'…';
      const sent=await fetch(base+'messages/send',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
        body:JSON.stringify(reply.payload)});
      if (sent.status>=500) throw Error('Send unconfirmed. Check Gmail Sent before retrying.');
      delete job.shiftSending;
      if (!sent.ok) { persistState(); throw Error('Gmail declined invoice '+job.id+'.'); }
      recordInvoiceSend(job,invoice,reply,true);
      count++;
      await syncCalls();
      if (pendingCalls().length || account.blocked) throw Error('Keep this screen open until the send record syncs.');
    }
    output.textContent=warning+count+' invoice'+(count===1?'':'s')+' sent.';
  } catch(error) {
    output.textContent=count+' confirmed sent. '+(error instanceof TypeError ? 'Check Gmail Sent before retrying.' : error.message);
  } finally {
    invoiceSending=false;
    renderJobs();
    renderSnapshot();
    renderInvoice();
    renderShift();
  }
}
