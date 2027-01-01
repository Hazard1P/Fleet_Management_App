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
  const {active,focus} = driverQueue(state.jobs);
  const job=active.length ? focus : null;
  const reviewCount=jobsForReview(state.jobs).length;
  const interval = currentInterval(job);
  const url = j=>'operations.html?call='+encodeURIComponent(j.id);
  const timer = byId('heroTime');
  timer.hidden = !interval;
  if (interval) {
    timer.dataset.started = interval.at;
    updateInterval(timer);
  }
  byId('heroLabel').textContent = job ? job.provider+'  /  Call '+(job.dispatchNumber || job.id) : 'Driver dashboard';
  byId('heroTitle').textContent = !job ? 'Ready for the road' :
    job.status==='Vehicle picked up' ? 'Drive to drop-off' :
    interval?.phase || (job.status==='On scene' ? 'Finish service' : 'Next pickup');
  byId('heroText').textContent = job ? [routeStops(job)[0][1] || (job.status==='Vehicle picked up' ? 'Confirm drop-off address' : ''),job.vehicle].filter(Boolean).join(' · ') || 'Open call details' :
    'No active calls. New calls will appear here.';
  const action=byId('primaryAction');
  action.hidden=false;
  action.href = job ? url(job)+'#call' : 'operations.html';
  action.firstElementChild.textContent =
    interval ? 'Resume call' : job ? 'Open call' : 'View calls';
  byId('activeCount').textContent=active.length+' active';
  byId('dueCount').textContent=reviewCount+' to review';
  byId('allCalls').href=job ? url(job)+'#call' : '#recent';
  byId('billingLink').href='operations.html#shift';
  const list=byId('recent');
  list.replaceChildren();
  if (!active.length) list.textContent='No active calls';
  for (const call of active) {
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
