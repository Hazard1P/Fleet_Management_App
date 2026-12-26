// Fleet records are operational evidence, not a tax return or personal earnings ledger.
const taxDateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function taxLocal(at,withTime=false) {
  if(!Number.isFinite(at) || !Number.isFinite(new Date(at).getTime())) return '';
  const p=Object.fromEntries(taxDateFormat.formatToParts(new Date(at)).map(part=>[part.type,part.value]));
  return `${p.year}-${p.month}-${p.day}`+(withTime?` ${p.hour}:${p.minute}`:'');
}
function taxBounds(from,to) {
  const valid=value=>/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value+'T12:00Z')) && new Date(value+'T12:00Z').toISOString().slice(0,10)===value;
  return valid(from)&&valid(to)&&from<=to?[from,to]:null;
}
const taxMoney=value=>Number.isFinite(value)&&value>=0?value.toFixed(2):'';
const taxText=value=>typeof value==='string'?value.trim():'';
function taxCsv(rows) {
  // CSV preserves exact identifiers in the file; import reference columns as text.
  const encode=value=>{const raw=String(value??'');const safe=/^[\s\u0000-\u001f]*[=+@-]/.test(raw)?"'"+raw:raw;return '"'+safe.replace(/"/g,'""')+'"';};
  return rows.map(row=>row.map(encode).join(',')).join('\r\n')+'\r\n';
}
function taxCallRecords(jobs,[from,to]) {
  const refs=new Map(),ids=new Map();
  for(const j of jobs) {
    ids.set(j.id,(ids.get(j.id)||0)+1);
    for(const ref of new Set([taxText(j.payment?.invoiceNumber),taxText(j.invoiceEvidence?.number)].filter(Boolean).map(n=>n.toUpperCase()))) {
      if(!refs.has(ref))refs.set(ref,new Set());refs.get(ref).add(j.id);
    }
  }
  const rows=[],seen=new Set();
  for(const j of jobs) {
    if(seen.has(j.id)) continue;seen.add(j.id);
    const received=taxLocal(j.received);
    const work=taxLocal(j.workStartedAt ?? j.events?.[0]?.at);
    const last=j.events?.at(-1);
    const completed=['Completed','Delivered'].includes(j.status)&&last?.phase==='Stop'?taxLocal(last.at):'';
    const sent=taxLocal(j.invoiceSent?.at),priorSent=taxLocal(j.invoiceEvidence?.sentAt);
    const replacementDates=(j.previousInvoices||[]).map(entry=>taxLocal(entry.at)).filter(Boolean);
    const dates=[received,work,completed,sent,priorSent,...replacementDates].filter(Boolean);
    const inside=dates.some(d=>d>=from&&d<=to);
    // Include undated records for review, not as income in the chosen period.
    if(dates.length&&!inside) continue;
    const call=taxText(j.dispatchNumber)||(/^\d{1,24}$/.test(j.id)?j.id:'');
    const job=taxText(j.jobNumber),invoice=taxText(j.payment?.invoiceNumber),prior=taxText(j.invoiceEvidence?.number);
    const flags=[];
    if(!dates.length) flags.push('No reliable date; assign period manually');
    if(dates.some(d=>d<from||d>to)) flags.push('Cross-period record; reconcile once');
    if(!completed) flags.push('Completion date not recorded');
    if(!call||!job||!(invoice||prior))flags.push('Missing call, job or invoice reference');
    if(ids.get(j.id)>1)flags.push('Duplicate record ID; reconcile');
    if((invoice&&prior&&invoice.toUpperCase()!==prior.toUpperCase())||[invoice,prior].some(n=>n&&refs.get(n.toUpperCase())?.size>1))flags.push('Invoice reference conflict or duplicate');
    if(j.previousInvoices?.length)flags.push('Replacement invoice history; reconcile credits and original amounts');
    if(j.revenue&&j.invoiceEvidence&&taxMoney(j.revenue.total)!==taxMoney(j.invoiceEvidence.total))flags.push('Saved and prior invoice totals differ');
    if(j.shiftSending)flags.push('Invoice send unconfirmed');
    const billed=['Paid','Invoiced'].includes(j.invoiceStatus)||!!j.invoiceSent;
    const needsFinancialReview=ids.get(j.id)>1 || !call || !(invoice||prior) || !!j.shiftSending || j.dispatchChange?.decision==='released' || !!j.previousInvoices?.length ||
      (invoice&&prior&&invoice.toUpperCase()!==prior.toUpperCase()) || [invoice,prior].some(n=>n&&refs.get(n.toUpperCase())?.size>1) ||
      (!!j.revenue&&!!j.invoiceEvidence&&taxMoney(j.revenue.total)!==taxMoney(j.invoiceEvidence.total));
    if(!billed)flags.push(j.invoiceEvidence?'Prior Gmail evidence only; verify':'Not confirmed invoiced');
    if(j.invoiceStatus==='Paid')flags.push('Marked paid; actual payment amount/date not captured');
    const amount=taxMoney(j.revenue?.total),evidence=taxMoney(j.invoiceEvidence?.total);
    const odo=j.mileage||{};
    const validOdo=Number.isFinite(odo.start)&&Number.isFinite(odo.end)&&odo.start>=0&&odo.end>=odo.start;
    rows.push({received,work,completed,sent,priorSent,call,job,invoice,prior,id:j.id,provider:j.provider||'',callStatus:j.status||'',invoiceStatus:j.invoiceStatus||'',payment:taxText(j.payment?.type),amount,evidence,billed,needsFinancialReview:!!needsFinancialReview,odoStart:validOdo?odo.start:'',odoEnd:validOdo?odo.end:'',km:validOdo?(odo.end-odo.start).toFixed(2):'',flags});
  }
  return rows.sort((a,b)=>(a.received||a.completed||a.sent||'9999').localeCompare(b.received||b.completed||b.sent||'9999')||String(a.id).localeCompare(String(b.id)));
}
function taxCallCsv(rows,[from,to]) {
  const headers=['Period From','Period Through','Currency','Dispatch Received Date','Work Start Date','Recorded Completion Date','Invoice Email Sent Date','Prior Invoice Email Date','Call Number','Job Number','Invoice Number','Prior Invoice Number','Fleet Record ID','Provider','Call Status','Invoice Status','Recorded Payment Method','Current Saved Call Charges CAD (not personal earnings)','Prior Invoice Evidence CAD (do not add to current charges)','Call Odometer Start km','Call Odometer End km','Recorded Call Distance km (not deductible amount)','Verified Business Revenue CAD (your own business only)','GST/HST Included CAD (verify)','Actual Personal Pay CAD (verify from pay statement)','Actual Payment Date (verify)','Review Notes'];
  return taxCsv([headers,...rows.map(r=>[from,to,'CAD',r.received,r.work,r.completed,r.sent,r.priorSent,r.call,r.job,r.invoice,r.prior,r.id,r.provider,r.callStatus,r.invoiceStatus,r.payment,r.amount,r.evidence,r.odoStart,r.odoEnd,r.km,'','','','',r.flags.join('; ')])]);
}
// Daily operational revenue uses the best recorded SERVICE date, not the
// date a call was later paid. It is not a personal income or cash-receipt log.
function taxDailyRevenue(jobs,bounds) {
  const [from,to]=bounds,days=new Map();
  let undated=0,outside=0;
  for(const row of taxCallRecords(jobs,bounds)) {
    const date=row.completed||row.work||row.received;
    if(!date){undated++;continue;}
    if(date<from||date>to){outside++;continue;}
    if(!days.has(date))days.set(date,{date,calls:0,billed:0,paid:0,outstanding:0,drafts:0,priorEvidence:0,reviewAmount:0,reviewCount:0,fallbackCount:0});
    const day=days.get(date);day.calls++;
    if(!row.completed)day.fallbackCount++;
    const amount=row.amount===''?null:Math.round(Number(row.amount)*100);
    const prior=row.evidence===''?null:Math.round(Number(row.evidence)*100);
    // Never add a saved amount and linked prior evidence together. Keep
    // unresolved or conflicting amounts visible but out of billed revenue.
    const review=row.needsFinancialReview || (row.billed&&amount===null);
    if(review) {day.reviewCount++;day.reviewAmount+=amount??prior??0;continue;}
    if(row.billed&&amount!==null) {
      day.billed+=amount;
      if(row.invoiceStatus==='Paid')day.paid+=amount;else day.outstanding+=amount;
    } else if(prior!==null) day.priorEvidence+=prior;
    else if(amount!==null) day.drafts+=amount;
    else day.reviewCount++;
  }
  return {days:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date)),undated,outside};
}
function taxDailyCsv(report,bounds) {
  const [from,to]=bounds,money=cents=>(cents/100).toFixed(2);
  const header=['Date (Vancouver service date)','Daily Billed Revenue CAD','Marked Paid CAD (not verified receipt)','Outstanding CAD','Saved Drafts CAD (excluded)','Prior Invoice Evidence CAD (excluded)','Review Amount CAD (excluded)','Call Count','Review Count','Date Fallback Count','Currency','Verified Own Business Revenue CAD','Verified Personal Earnings CAD','GST/HST Included CAD (verify)','Actual Payment Date (verify)','Notes'];
  return taxCsv([header,...report.days.map(d=>[d.date,money(d.billed),money(d.paid),money(d.outstanding),money(d.drafts),money(d.priorEvidence),money(d.reviewAmount),d.calls,d.reviewCount,d.fallbackCount,'CAD','','','','',
    ['Company billing only; reconcile own income',d.fallbackCount?'Some dates use work start or dispatch receipt':'',d.reviewCount?'Unresolved records excluded from billed revenue':'',`Selected period ${from} to ${to}`,report.undated?`${report.undated} undated records omitted; review detailed CSV`:'',report.outside?`${report.outside} cross-period records assigned outside this date range; review detailed CSV`:''].filter(Boolean).join('; ')])]);
}

function taxShiftCsv(history,[from,to]) {
  const headers=['Period From','Period Through','Truck','Clock In Vancouver','Clock Out Vancouver','Recorded Shift Hours (not payroll)','Opening Odometer km','Closing Odometer km','Recorded Shift Distance km (do not add call distance)','Verified Actual Pay CAD','Verified Pay Date','Pay Statement Reference','Review Notes'];
  const rows=[],seen=new Set();
  for(const s of history) {
    const start=taxLocal(s.start),end=taxLocal(s.end);
    if(!start||!end||s.end<=s.start||end<from||start>to||seen.has(s.start))continue;seen.add(s.start);
    const valid=Number.isFinite(s.opening)&&Number.isFinite(s.closing)&&s.opening>=0&&s.closing>=s.opening;
    const flags=['Verify hours and actual pay against payroll or contractor statements'];
    if(start<from||end>to)flags.push('Cross-period shift; allocate hours and distance manually; do not double count');
    if(!valid) flags.push('Odometer readings incomplete');
    rows.push([from,to,taxText(s.truck),taxLocal(s.start,true),taxLocal(s.end,true),((s.end-s.start)/3600000).toFixed(2),valid?s.opening:'',valid?s.closing:'',valid?(s.closing-s.opening).toFixed(2):'','','','',flags.join('; ')]);
  }
  return taxCsv([headers,...rows.sort((a,b)=>a[3].localeCompare(b[3]))]);
}
// Intuit describes spreadsheet expense upload, but publishes no exact CSV
// schema in the cited Canadian documentation. This is a blank entry template.
function taxExpenseTemplate() {
  return taxCsv([['Date','Description','Category','Amount CAD','GST/HST Included CAD','Currency','Receipt Reference']]);
}

function wireTaxExport() {
  const panel=document.querySelector('#taxRecords');if(!panel)return;
  const from=panel.querySelector('[data-tax-from]'),to=panel.querySelector('[data-tax-to]');
  const year=taxLocal(Date.now()).slice(0,4);from.value=year+'-01-01';to.value=year+'-12-31';
  const status=panel.querySelector('[data-tax-status]');
  const buttons=[...panel.querySelectorAll('[data-tax-export]')];
  let busy=false;
  const download=(filename,csv)=>{
    const url=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
    const link=createElement('a',{href:url,download:filename});link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const validate=()=>{const bounds=taxBounds(from.value,to.value);for(const b of buttons)b.disabled=busy||(!bounds&&b.dataset.taxExport!=='expenses');return bounds;};
  from.onchange=to.onchange=()=>{status.textContent=validate()?'':'Choose valid start and end dates.';};validate();
  for(const button of buttons)button.onclick=async()=>{
    if(busy)return;
    if(button.dataset.taxExport==='expenses') {download('tax-expense-entry-template.csv',taxExpenseTemplate());status.textContent='Blank expense template downloaded. Enter actual eligible expenses from your receipts; confirm TurboTax accepts your file format.';return;}
    const bounds=validate();if(!bounds)return;
    const owner=account.user?.owner;
    if(!owner||account.blocked||account.lock){status.textContent='Sign in to your own Fleet account before exporting.';return;}
    const current=()=>account.user?.owner===owner&&!account.blocked&&!account.lock&&JSON.stringify(taxBounds(from.value,to.value))===JSON.stringify(bounds);
    busy=true;validate();status.textContent='Verifying your account and syncing records…';
    try {
      if(account.inFlight)await account.inFlight;await syncCalls();
      if(!current()||account.syncFailed||pendingCalls().length)throw Error('Wait for calls to sync and try again.');
      const range=bounds.join('_to_');
      if(button.dataset.taxExport==='daily') {
        const report=taxDailyRevenue(state.jobs,bounds);download('fleet-daily-revenue_'+range+'.csv',taxDailyCsv(report,bounds));
        status.textContent=report.days.length+' daily revenue rows exported. '+(report.undated?report.undated+' undated records require detail review. ':'')+(report.outside?report.outside+' cross-period records assigned outside the range. ':'')+'Paid is a recorded status, not proof of actual personal income.';
      } else if(button.dataset.taxExport==='calls') {
        const report=taxCallRecords(state.jobs,bounds);download('fleet-tax-call-reconciliation_'+range+'.csv',taxCallCsv(report,bounds));status.textContent=report.length+' call records exported for reconciliation. These charges are not your personal taxable earnings.';
      } else {
        const clock=await api('timeclock');if(!current()||account.syncFailed||pendingCalls().length)throw Error('Account or period changed. Review and retry.');
        download('fleet-tax-shift-pay-log_'+range+'.csv',taxShiftCsv(clock.history||[],bounds));status.textContent='Closed shift/pay log downloaded. Enter verified pay amounts and dates from statements.';
      }
    } catch(error) {status.textContent=error.message||'Export unavailable. Try again.';}
    finally {busy=false;validate();}
  };
}
if(typeof document!=='undefined') document.addEventListener('DOMContentLoaded',wireTaxExport);
if(typeof module!=='undefined') module.exports={taxBounds,taxLocal,taxCallRecords,taxCallCsv,taxShiftCsv,taxExpenseTemplate,taxCsv,taxDailyRevenue,taxDailyCsv};
