// Show the public presentation only after the session check confirms that
// no account is signed in. A session error never unlocks the private dashboard.
function showSignedOutHome() {
  if(account.user)return;
  const landing=document.getElementById('publicLanding');if(!landing)return;
  document.body.dataset.homeState='signed-out';landing.hidden=false;
  document.querySelector('main').hidden=true;
  document.getElementById('heroLabel').textContent='AUTHORIZED OPERATOR WORKSPACE';
  document.getElementById('heroTitle').textContent='Fleet management, made simple.';
  document.getElementById('heroText').textContent='Sign in with your authorized Google account to open your private Fleet workspace.';
  document.getElementById('primaryAction').hidden=true;
  document.getElementById('heroTime').hidden=true;
}
function showPrivateHome() {
  const landing=document.getElementById('publicLanding');if(!landing)return;
  landing.hidden=true;document.body.dataset.homeState='private';
}

function renderDriverHome() {
  if(document.body?.dataset.homeState==='signed-out')return;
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
  byId('heroLabel').textContent = job ? job.provider+'  /  Call '+(job.dispatchNumber || job.id) : 'Driver dashboard';
  byId('heroTitle').textContent = !job ? 'Ready for the road' :
    billing && ratesPending(job) ? 'Confirm call number' :
    billing ? (job.revenue ? 'Invoice review' : 'Ready to bill') :
    job.status==='Vehicle picked up' ? 'Drive to drop-off' :
    interval?.phase || (job.status==='On scene' ? 'Finish service' : 'Next pickup');
  byId('heroText').textContent = job ? [routeStops(job)[0][1] || (job.status==='Vehicle picked up' ? 'Confirm drop-off address' : ''),job.vehicle].filter(Boolean).join(' · ') || 'Open call details' :
    'No active calls. New calls will appear here.';
  const action=byId('primaryAction');
  action.hidden=false;
  action.href = billing ? review(job) : job ? url(job)+'#call' : 'operations.html';
  action.firstElementChild.textContent = billing ? (job.revenue ? 'Review invoice' : 'Review charges') :
    interval ? 'Resume call' : job ? 'Open call' : 'View calls';
  byId('activeCount').textContent=active.length+' active';
  byId('dueCount').textContent=completed.length+' awaiting invoice';
  byId('allCalls').href='operations.html';
  const billingJob=completed.find(j=>!ratesPending(j)) || completed[0] || job || ordered[0];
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
