// Group by receipt date so that changes in payment status do not move a call between periods.
const dateFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'});
function statisticsDate(time) {
  const p=Object.fromEntries(dateFormatter.formatToParts(time).map(part=>[part.type,part.value]));
  return p.year+"-"+p.month+"-"+p.day;
}
function reportBounds(range,today,from,to) {
  if (range==='all') return ['', '9999-12-31'];
  if (range==='custom') return from && to && from<=to ? [from,to] : null;
  if (range==='year') return [today.slice(0,4)+'-01-01',today];
  if (range==='month') return [today.slice(0,8)+'01',today];
  if (range==='week') return [shiftDay(today,-((new Date(today+'T12:00Z').getUTCDay()+6)%7)),today];
  return [today,today];
}

function operatorReport(jobs,[from,to]) {
  const report={rows:[],providers:new Map(),paid:0,outstanding:0,drafts:0,billedCount:0,
    active:0,released:0,imported:0,reviewed:0,completed:0,unbilled:0,delivered:0,service:0,timed:0,
    travel:0,scene:0,standby:0,recovery:0,km:0,readings:0};
  for (const job of jobs) {
    const date=Number.isFinite(job.received)?statisticsDate(job.received):'';
    if (date<from || date>to) continue;
    const saved=Number.isFinite(job.revenue?.total);
    const cents=saved ? Math.round(job.revenue.total*100) : 0;
    const group=callGroup(job);
    const billed=group==='Invoiced' && saved;
    let status;
    if (group==='Active') {report.active++; status='Active';}
    else if (group==='Released') {report.released++; status='Released';}
    else if (group==='Imported') {report.imported++; status='Imported';}
    else {
      report.completed++;
      if (job.status==='Historical') report.reviewed++;
      if (job.status==='Delivered') report.delivered++;
      if (job.status==='Completed') report.service++;
      if (billed) {
        status=job.invoiceStatus;
        report.billedCount++;
        if (status==='Paid') report.paid+=cents;
        else report.outstanding+=cents;
        const provider=job.revenue.provider || job.provider || 'Unknown';
        report.providers.set(provider,(report.providers.get(provider)||0)+cents);
      } else {
        report.unbilled++;
        status=saved?'Draft':'Needs invoice';
        if (saved) report.drafts+=cents;
      }
      if (job.events?.length>1 && job.events.at(-1).phase==='Stop') {
        const t=measure(job);
        report.timed++;
        for (const key of ['travel','scene','standby','recovery']) report[key]+=t[key];
      }
      const km=drivenKm(job.mileage?.start,job.mileage?.end);
      if (km!==null) {report.readings++;report.km+=km;}
    }
    report.rows.push({job,date,status,cents:saved?cents:null});
  }
  report.billed=report.paid+report.outstanding;
  return report;
}

let reportRange='month', reportLimit=20;
const statEl=id=>document.getElementById(id);
const cad=cents=>formatCurrency(cents/100);
function statLines(id,entries) {
  statEl(id).replaceChildren(...entries.map(([label,value])=>{
    const row=createElement('div',{className:'summary-line'});
    row.append(createElement('span',{textContent:label}),createElement('strong',{textContent:value}));
    return row;
  }));
}

function displayReportPeriod(text) {
  statEl('period').textContent=text;
  statEl('reportPeriod').textContent=text;
}

function renderStatistics() {
  const today=statisticsDate(new Date());
  const bounds=reportBounds(reportRange,today,statEl('fromDay').value,statEl('toDay').value);
  for (const button of document.querySelectorAll('[data-range]')) button.setAttribute('aria-pressed',String(reportRange===button.dataset.range));
  statEl('customRange').hidden=reportRange!=='custom';
  statEl('report').hidden=!bounds;
  if (typeof renderProfileRange==='function') renderProfileRange(bounds);
  if (!bounds) {
    displayReportPeriod('Select a start date on or before the end date.');
    return;
  }
  const s=operatorReport(state.jobs,bounds);
  displayReportPeriod((bounds[0]?bounds.join(' – '):'All dates')+' · Received in Vancouver time · '+s.rows.length+(s.rows.length===1?' call':' calls'));
  statEl('billed').textContent=cad(s.billed);
  statEl('average').textContent=s.billedCount?s.billedCount+' billed · '+cad(s.billed/s.billedCount)+' average invoice':'No invoices in this period';
  statLines('split',[['Marked paid',cad(s.paid)],['Awaiting payment',cad(s.outstanding)],['Drafts (excluded)',cad(s.drafts)]]);
  statLines('activityStats',[['Active',s.active],['Released',s.released],['Completed',s.completed],['Delivered',s.delivered],['Service only',s.service],['Reviewed imports',s.reviewed],
    ['Completed without invoice',s.unbilled],['Imported without review',s.imported]]);
  const providers=statEl('providers');
  providers.replaceChildren();
  if (!s.billedCount) providers.textContent='No billed calls yet.';
  for (const [name,cents] of [...s.providers].sort((a,b)=>b[1]-a[1])) {
    const row=createElement('div',{className:'summary-line'});
    row.append(createElement('span',{textContent:name}),createElement('strong',{textContent:cad(cents)}));
    const bar=createElement('progress',{max:Math.max(1,s.billed),value:cents});
    bar.setAttribute('aria-label',name+' share of invoiced revenue');
    providers.append(row,bar);
  }
  const time=ms=>s.timed?elapsed(ms):'—';
  statLines('workStats',[['Travel to pickup',time(s.travel)],['Scene time',time(s.scene)],['Standby',time(s.standby)],
    ['Recovery',time(s.recovery)],['Timed calls',s.timed],['Distance · '+s.readings+' readings',s.readings?s.km.toFixed(2)+' km':'—']]);
  const filter=statEl('recordFilter').value;
  const rows=s.rows.filter(r=>!filter || r.status===filter);
  const list=statEl('recordRows');
  list.replaceChildren();
  if (!rows.length) list.textContent='No matching calls.';
  for (const {job,date,status,cents} of rows.slice(0,reportLimit)) {
    const link=createElement('a',{href:'operations.html?call='+encodeURIComponent(job.id)+(cents===null?'#call':'#invoice')});
    const caption=createElement('span',{textContent:(job.provider || 'Unknown')+' · #'+job.id});
    caption.append(createElement('small',{textContent:(date || 'Undated')+' · '+status}));
    link.append(caption,createElement('strong',{textContent:cents===null?'View →':cad(cents)+' →'}));
    list.append(link);
  }
  statEl('moreRecords').hidden=rows.length<=reportLimit;
}

function wireStatistics() {
  const today=statisticsDate(new Date());
  statEl('fromDay').value=today.slice(0,8)+'01';
  statEl('toDay').value=today;
  const refresh=()=>{reportLimit=20;renderStatistics();};
  for (const button of document.querySelectorAll('[data-range]')) button.onclick=()=>{reportRange=button.dataset.range;refresh();};
  for (const id of ['fromDay','toDay','recordFilter']) statEl(id).onchange=refresh;
  statEl('moreRecords').onclick=()=>{reportLimit+=20;renderStatistics();};
}
document.addEventListener('DOMContentLoaded',wireStatistics);
