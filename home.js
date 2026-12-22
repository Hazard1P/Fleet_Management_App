function driverQueue(jobs) {
  const ordered = [...jobs].sort((a,b)=>b.received-a.received);
  const active = ordered.filter(j=>callGroup(j)==='Active');
  const completed = ordered.filter(j=>callGroup(j)==='Completed');
  const running = active.filter(j=>currentInterval(j))
    .sort((a,b)=>currentInterval(b).at-currentInterval(a).at);
  return {ordered, active, completed, focus:running[0] || active[0] || completed[0]};
}

function renderDriverHome() {
  const byId=id=>document.getElementById(id);
  const {ordered,active,completed,focus:job} = driverQueue(state.jobs);
  const interval = currentInterval(job);
  const billing = job && !active.length;
  const url = j=>'operations.html?call='+encodeURIComponent(j.id);
  const review = j=>url(j)+(j.revenue ? '#invoice' : '#billing');
  const timer = byId('heroTime');
  timer.hidden = !interval;
  if (interval) {
    timer.dataset.started = interval.at;
    updateInterval(timer);
  }
  byId('heroLabel').textContent = job ? job.provider+'  /  Call '+job.id : 'Driver dashboard';
  byId('heroTitle').textContent = !job ? 'Ready for the road' :
    billing ? (job.revenue ? 'Invoice review' : 'Ready to bill') :
    interval?.phase || (job.events?.length ? 'Clock stopped' : 'Next pickup');
  byId('heroText').textContent = job ? [job.location,job.vehicle].filter(Boolean).join(' · ') || 'Open call details' :
    'No active calls. New calls will appear here.';
  const action=byId('primaryAction');
  action.hidden=false;
  action.href = billing ? review(job) : job ? url(job)+'#call' : 'operations.html';
  action.firstElementChild.textContent = billing ? (job.revenue ? 'Review invoice' : 'Review charges') :
    interval ? 'Resume call' : job ? 'Open call' : 'View calls';
  byId('activeCount').textContent=active.length+' active';
  byId('dueCount').textContent=completed.length+' awaiting invoice';
  byId('allCalls').href=job ? url(job) : 'operations.html';
  const billingJob=completed[0] || job || ordered[0];
  byId('billingLink').href=billingJob ? review(billingJob) : 'operations.html';
  const list=byId('recent');
  list.replaceChildren();
  if (!ordered.length) list.textContent='Connect Gmail to bring your call history into this workspace.';
  for (const call of ordered.slice(0,4)) {
    const link=createElement('a',{href:url(call)});
    const info=createElement('span');
    info.append(createElement('strong',{textContent:[call.provider,'#'+call.id].join(' · ')}),
      createElement('small',{textContent:[new Date(call.received).toLocaleDateString(),call.location].filter(Boolean).join(' · ')}));
    link.append(info,callBadge(call));
    list.append(link);
  }
}
document.addEventListener('DOMContentLoaded',()=>{
  document.getElementById('today').textContent=new Date().toLocaleDateString('en-CA',{weekday:'long',month:'short',day:'numeric'});
});
