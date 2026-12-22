function renderDriverHome() {
  const byId=id=>document.getElementById(id);
  const ordered=[...state.jobs].sort((a,b)=>b.received-a.received);
  const active=ordered.filter(j=>callGroup(j)==='Active');
  const completed=ordered.filter(j=>callGroup(j)==='Completed');
  const running=active.filter(j=>j.events?.length && j.events.at(-1).phase!=='Stop')
    .sort((a,b)=>b.events.at(-1).at-a.events.at(-1).at);
  const job=running[0] || active[0];
  const url=j=>'operations.html?call='+encodeURIComponent(j.id);
  byId('heroLabel').textContent=job ? [job.provider,'Call '+job.id].join('   /   ') : 'Driver dashboard';
  byId('heroTitle').textContent=job ? (running.length ? job.events.at(-1).phase : 'Next pickup') : 'Ready for the road';
  byId('heroText').textContent=job ? [job.location,job.vehicle].filter(Boolean).join(' · ') || 'Open call details' :
    'No active calls. New calls will appear here.';
  const action=byId('primaryAction');
  action.hidden=false;
  action.href=job ? url(job) : 'operations.html';
  action.firstElementChild.textContent=job ? (running.length ? 'Resume call' : 'Open call') : 'View calls';
  byId('activeCount').textContent=active.length+' active';
  byId('dueCount').textContent=completed.length+' awaiting invoice';
  byId('allCalls').href=job ? url(job) : 'operations.html';
  const billingJob=completed[0] || job || ordered[0];
  byId('billingLink').href=billingJob ? url(billingJob)+'#billing' : 'operations.html';
  const list=byId('recent');
  list.replaceChildren();
  if (!ordered.length) list.textContent='Connect Gmail to bring your call history into this workspace.';
  for (const call of ordered.slice(0,4)) {
    const link=createElement('a',{href:url(call)});
    const info=createElement('span');
    info.append(createElement('strong',{textContent:[call.provider,'#'+call.id].join(' · ')}),
      createElement('small',{textContent:[new Date(call.received).toLocaleDateString(),call.location].filter(Boolean).join(' · ')}));
    const group=callGroup(call);
    link.append(info,createElement('b',{className:'stage '+group,textContent:group==='Invoiced'?call.invoiceStatus:group}));
    list.append(link);
  }
}
document.getElementById('today').textContent=new Date().toLocaleDateString('en-CA',{weekday:'long',month:'short',day:'numeric'});
