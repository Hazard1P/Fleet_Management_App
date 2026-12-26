// Fleet's small, deterministic improvement engine. Free text is classified on
// the device and discarded. Only explicitly approved categorical signals reach
// the private account store; no AI provider, code execution or deployment.
const improvementThemes=Object.freeze({
  dispatch:{title:'Dispatch intake and review',files:['gmail.js','history.js','main.js','operations.html'],guide:'missing',proposal:'Review the import and call-selection paths. Reduce steps to find missing or newly assigned calls.',check:'Replay a synthetic dispatch, including missing details and a revised assignment; preserve timers, call identity and the original email.'},
  alerts:{title:'Dispatch alerts and permissions',files:['dispatch-sound.js','sw.js','notifications.js','account.js'],guide:'sound',proposal:'Check the foreground/background alert and opt-in flow. Surface the next permission or sync action without repeat prompts.',check:'Simulate visible, hidden, muted and repeated dispatch updates; verify an audible fallback without duplicate alerts.'},
  billing:{title:'Charges and invoice review',files:['record.js','main.js','gmail.js','rates.js'],guide:'invoice',proposal:'Reduce invoice review clicks and make missing or previously billed records easier to distinguish.',check:'Use synthetic imported, paid and unbilled calls. Preserve saved amounts, rate validation and original-thread recipient checks; send no live invoice.'},
  photos:{title:'Vehicle evidence and photos',files:['photos.js','photo-store.js','operations.html'],guide:'photos',proposal:'Improve photo slot guidance, capture and retry feedback while keeping private evidence scoped to its call.',check:'Use dummy images to verify seven slots, one-slot replacement, save status and account isolation.'},
  sync:{title:'Sync and connection reliability',files:['account.js','background.js','history.js','server.js'],guide:'sync',proposal:'Reduce uncertainty around sync, retries and private account status. Show actionable recovery instructions.',check:'Simulate offline, delayed, failed and replayed imports; confirm no duplicate calls or cross-account changes.'},
  navigation:{title:'Navigation and mobile layout',files:['index.html','operations.html','main.js','styles.css'],guide:'history',proposal:'Surface the next operator action, simplify navigation and improve touch target and screen readability.',check:'At Android-size width, verify search, return navigation, keyboard access and that the selected call is not lost.'},
  speed:{title:'App responsiveness',files:['account.js','main.js','record.js','styles.css'],guide:'sync',proposal:'Profile the slow workflow, avoid unnecessary requests or repeated DOM rendering and preserve safe loading states.',check:'Measure before and after on synthetic large call history; verify no skipped pages or lost edits.'},
  help:{title:'Help and guidance',files:['operator-guide.js','account.js','gemini.js'],guide:'history',proposal:'Improve the relevant local guide and contextual next-step wording; use cloud help only after explicit consent.',check:'Verify a frequent question resolves locally and no question history or confidential details are automatically sent.'},
  other:{title:'Other workflow friction',files:['README.md','operator-guide.js'],guide:'history',proposal:'Reproduce the reported workflow using synthetic data and ask for only the missing non-sensitive detail before changing code.',check:'Document a repeatable before/after operator journey and a regression test before proposing a release.'}
});
const improvementScreens=['home','call','photos','billing','invoice','shift','history','messages','statistics','imports','other'];
const improvementOutcomes={blocker:5,slow:3,confusing:2,stuck:3,helpful:0};
const feedbackMaxAge=90*86400000,feedbackTrendAge=30*86400000,feedbackMaxEvents=200;
function classifyImprovement(text,screen='other') {
  const value=String(text || '').normalize('NFKC').toLowerCase().slice(0,600);
  const patterns=[
    ['alerts',/\b(sounds?|audible|alerts?|notifications?|permissions?|ringer|vibrat\w*)\b/],
    ['billing',/\b(invoices?|billing|bill|payments?|charges?|rates?|receipts?|paid|pricing)\b/],
    ['photos',/\b(photo\w*|camera|image|vin|picture\w*)\b/],
    ['sync',/\b(sync\w*|offline|connect\w*|gmail|reconnect|refresh\w*)\b/],
    ['dispatch',/\b(dispatch\w*|import\w*|assignment\w*|missing call|call queue)\b/],
    ['speed',/\b(slow|lag\w*|delay\w*|performance|loading|freeze\w*)\b/],
    ['navigation',/\b(search|filter|navigation|layout|button|screen|click\w*|tap\w*|ux|ui|scroll\w*)\b/],
    ['help',/\b(help|guide|gemini|instructions|explain)\b/]
  ];
  const fallback={call:'dispatch',imports:'dispatch',history:'navigation',photos:'photos',billing:'billing',invoice:'billing',shift:'billing',messages:'dispatch',home:'navigation',statistics:'navigation'};
  const theme=patterns.find(([,pattern])=>pattern.test(value))?.[0] || fallback[screen] || 'other';
  const outcome=/\b(?:cannot|can['’]?t|blocked|stuck|broken|crash\w*|fails?)\b/.test(value)?'blocker':/\b(?:slow|takes too long|lag\w*|many clicks|delay\w*|too many)\b/.test(value)?'slow':/\b(?:helpful|works? well|easy|great)\b/.test(value)?'helpful':'confusing';
  return {theme,outcome,screen:improvementScreens.includes(screen)?screen:'other'};
}
function validFeedback(event) {
  return event && typeof event.id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(event.id) &&
    typeof event.theme==='string' && typeof event.outcome==='string' && Object.hasOwn(improvementThemes,event.theme) && Object.hasOwn(improvementOutcomes,event.outcome) &&
    improvementScreens.includes(event.screen) && Number.isFinite(event.at);
}
function rankImprovements(events,now=Date.now()) {
  const recent=(Array.isArray(events)?events:[]).filter(e=>validFeedback(e) && e.at>=now-feedbackTrendAge && e.at<=now);
  const groups=new Map();
  for(const event of recent){
    const group=groups.get(event.theme)||{theme:event.theme,reported:0,helpful:0,blockers:0,score:0,days:new Set(),screens:new Map()};
    if(event.outcome==='helpful') group.helpful++;
    else {
      group.reported++;group.blockers+=Number(event.outcome==='blocker');
      group.score+=improvementOutcomes[event.outcome]*(now-event.at<=7*86400000?1:0.7);
      group.days.add(new Date(event.at).toISOString().slice(0,10));
      group.screens.set(event.screen,(group.screens.get(event.screen)||0)+1);
    }
    groups.set(event.theme,group);
  }
  return [...groups.values()].filter(g=>g.reported).map(g=>{
    const theme=improvementThemes[g.theme];const screen=[...g.screens].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]))[0]?.[0] || 'other';
    const priority=g.blockers || (g.reported>=3 && g.days.size>=2)?'High':g.reported>=2?'Medium':'Review';
    return {theme:g.theme,title:theme.title,screen,priority,score:Math.round(g.score*10)/10,reported:g.reported,helpful:g.helpful,blockers:g.blockers,days:g.days.size,guide:theme.guide,files:theme.files,proposal:theme.proposal,check:theme.check};
  }).sort((a,b)=>Number(b.blockers>0)-Number(a.blockers>0) || b.score-a.score || a.theme.localeCompare(b.theme));
}
function improvementBrief(ideas) {
  if(!ideas.length)return 'No recurring usability issues have been reported in the last 30 days.';
  return ['# Fleet improvement brief (last 30 days)','Derived from voluntary, categorical operator feedback. Priorities are heuristic, not measured time savings. No call records or chat text are included.','Review each proposed change in development, use synthetic data, and require owner authorization before production release.',...ideas.flatMap((idea,i)=>[
    `${i+1}. ${idea.title} — ${idea.priority}`,
    `Evidence: ${idea.reported} friction reports across ${idea.days} day(s); ${idea.blockers} blockers; ${idea.helpful} helpful ratings. Most reported screen: ${idea.screen}.`,
    `Review files: ${idea.files.join(', ')}.`,
    `Proposed work: ${idea.proposal}`,`Acceptance check: ${idea.check}`,''])].join('\n');
}
function improvementReport(events,version,now=Date.now()) {
  const retained=(Array.isArray(events)?events:[]).filter(e=>validFeedback(e) && e.at>=now-feedbackMaxAge && e.at<=now).slice(-feedbackMaxEvents);
  const ideas=rankImprovements(retained,now);return {version,stored:retained.length,recent:retained.filter(e=>e.at>=now-feedbackTrendAge).length,ideas,brief:improvementBrief(ideas)};
}
// Reader pairing uses the public SHA-256 fingerprint of a high-entropy token.
// Fleet never receives the token during pairing, and the reader can only GET
// this account's aggregate, not feedback events, chat, calls or invoices.
const readerLifetime=90*86400000;
const digestPattern=/^[a-f0-9]{64}$/;
async function readFeedbackState(store,owner) {
  const r=await store.sync('ux-improvements:'+owner,0,[]),call=r.changes[0]?.call || {};
  return {version:r.revision,events:Array.isArray(call.events)?call.events:[],link:call.link || null};
}
function linkedReport(current,now=Date.now()) {
  const link=current.link;
  return {...improvementReport(current.events,current.version,now),connection:{connected:!!(link && link.expires>now),expiresAt:link?.expires || null,fingerprintSuffix:link?.digest?.slice(-8) || ''}};
}
async function saveFeedbackState(store,owner,current,events,link) {
  return await store.sync('ux-improvements:'+owner,0,[{version:current.version,call:{id:'feedback',events,link:link || null}}]);
}
async function improvementFeed(store,authorization,ifNoneMatch,now=Date.now()) {
  const token=typeof authorization==='string' && authorization.match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
  if(!token)return {status:401};
  const digest=require('node:crypto').createHash('sha256').update(token,'utf8').digest('hex');
  const mapping=(await store.sync('ux-reader:'+digest,0,[])).changes[0]?.call;
  if(!mapping || typeof mapping.owner!=='string' || !mapping.owner)return {status:401};
  if(store.accountActive && !await store.accountActive(mapping.owner))return {status:401};
  const current=await readFeedbackState(store,mapping.owner);
  if(current.link?.digest!==digest || !(current.link.expires>now))return {status:401};
  // Re-check authorization even on a cached response. Ranking and retention
  // change over time without writes, so hash the actual bounded aggregate.
  const data={...improvementReport(current.events,current.version,now),expiresAt:current.link.expires};
  const etag='"feedback-'+require('node:crypto').createHash('sha256').update(JSON.stringify(data)).digest('hex')+'"';
  if(ifNoneMatch===etag)return {status:304,etag};
  return {status:200,etag,data};
}
async function improvementRequest(store,owner,body,json,now=Date.now()) {
  const read=()=>readFeedbackState(store,owner);
  if(body===null)return json(200,linkedReport(await read(),now));
  if(!body || typeof body!=='object' || Array.isArray(body) || body.consent!==true)return json(400,{error:'FEEDBACK_CONSENT'});
  const allowed=body.action==='add'?['action','id','screen','theme','outcome','consent']:
    ['clear','disconnect'].includes(body.action)?['action','version','consent']:body.action==='connect'?['action','version','code','consent']:[];
  if(!allowed.length || Object.keys(body).some(key=>!allowed.includes(key)))return json(400,{error:'FEEDBACK_INVALID'});
  if(['clear','connect','disconnect'].includes(body.action)){
    const current=await read();if(body.version!==current.version)return json(409,{error:'FEEDBACK_CHANGED'});
    let events=current.events,link=current.link;
    if(body.action==='clear')events=[];
    if(body.action==='disconnect')link=null;
    if(body.action==='connect'){
      const digest=typeof body.code==='string' && body.code.trim().match(/^FLEET-([a-f0-9]{64})$/i)?.[1].toLowerCase();
      if(!digest || !digestPattern.test(digest))return json(400,{error:'FEEDBACK_PAIR_CODE'});
      const readerNamespace='ux-reader:'+digest;
      let mapping=(await store.sync(readerNamespace,0,[])).changes[0]?.call;
      if(!mapping) {
        const result=await store.sync(readerNamespace,0,[{version:0,call:{id:'reader',owner}}]);
        if(result.conflict){mapping=(await store.sync(readerNamespace,0,[])).changes[0]?.call;if(!mapping)return json(409,{error:'FEEDBACK_CHANGED'});}
      }
      if(mapping && mapping.owner!==owner)return json(409,{error:'FEEDBACK_PAIR_CODE'});
      link={digest,expires:now+readerLifetime};
    }
    const saved=await saveFeedbackState(store,owner,current,events,link);
    return saved.conflict?json(409,{error:'FEEDBACK_CHANGED'}):json(200,linkedReport({version:saved.revision,events,link},now));
  }
  const event={id:body.id,theme:body.theme,outcome:body.outcome,screen:body.screen,at:now};
  if(!validFeedback(event))return json(400,{error:'FEEDBACK_INVALID'});
  for(let attempt=0;attempt<4;attempt++){
    const current=await read();
    const events=current.events.filter(e=>validFeedback(e) && e.at>=now-feedbackMaxAge && e.at<=now);
    const existing=events.find(e=>e.id===event.id);
    if(existing){if(['theme','outcome','screen'].some(k=>existing[k]!==event[k]))return json(409,{error:'FEEDBACK_CHANGED'});return json(200,linkedReport({...current,events},now));}
    if(events.filter(e=>e.at>=now-86400000).length>=30)return json(429,{error:'FEEDBACK_LIMIT'});
    const next=[...events,event].slice(-feedbackMaxEvents);
    const saved=await saveFeedbackState(store,owner,current,next,current.link);
    if(!saved.conflict)return json(200,linkedReport({version:saved.revision,events:next,link:current.link},now));
  }
  return json(409,{error:'FEEDBACK_CHANGED'});
}

// Help-screen UI: free text never leaves this page. An operator confirms a
// generalized category/impact, and can reset or export a coding brief.
function wireImprovementPanel(dialog,screen) {
  const panel=dialog.querySelector('#improveFleet');
  if(!panel)return null;
  const input=panel.querySelector('textarea'),theme=panel.querySelector('.improve-theme'),outcome=panel.querySelector('.improve-outcome');
  const preview=panel.querySelector('.improve-preview'),save=panel.querySelector('.improve-save'),status=panel.querySelector('[role=status]');
  const ideas=panel.querySelector('.improve-ideas'),copy=panel.querySelector('.improve-copy'),reset=panel.querySelector('.improve-reset');
  const linkStatus=panel.querySelector('.improve-link-status'),pairCode=panel.querySelector('.improve-pair-code'),connect=panel.querySelector('.improve-connect'),disconnect=panel.querySelector('.improve-disconnect');
  const owner=account.user?.owner,current=()=>account.user?.owner===owner && !account.blocked && !account.lock;
  let report,busy=false,draft=null,generation=0;
  for(const [key,value] of Object.entries(improvementThemes))theme.append(new Option(value.title,key));
  function render(){
    ideas.replaceChildren();
    if(!report)return;
    status.textContent=report.recent+' signals in the past 30 days · '+report.stored+' stored privately';
    if(!report.ideas.length)ideas.textContent='No friction reports yet.';
    for(const idea of report.ideas.slice(0,4)){
      const article=document.createElement('article');
      const title=document.createElement('strong');title.textContent=idea.priority+' · '+idea.title;
      const evidence=document.createElement('small');evidence.textContent=idea.reported+' reports · '+idea.days+' days · '+idea.blockers+' blockers';
      const plan=document.createElement('p');plan.textContent=idea.proposal;
      article.append(title,evidence,plan);
      const guide=typeof operatorGuide!=='undefined' && operatorGuide[idea.guide];
      if(guide){const tip=document.createElement('details'),heading=document.createElement('summary'),text=document.createElement('p');heading.textContent='Quick guide: '+guide[0];text.textContent=guide[1];tip.append(heading,text);article.append(tip);}
      ideas.append(article);
    }
    copy.disabled=!report.ideas.length;reset.disabled=!report.stored;
    linkStatus.textContent=report.connection?.connected ? 'Read-only ChatGPT review linked · expires '+new Date(report.connection.expiresAt).toLocaleDateString() : 'No scheduled feedback reader connected.';
    connect.disabled=false;disconnect.disabled=!report.connection?.connected;
  }
  function accept(result){if(!report || result.version>=report.version){report=result;render();}}
  async function refresh(){if(!current())return;const run=generation;try{const result=await api('improvements');if(current() && generation===run){accept(result);}}catch{if(generation===run)status.textContent='Could not load optional feedback. Help remains available.';}}
  function clearDraft(){generation++;input.value='';pairCode.value='';draft=null;preview.hidden=true;save.disabled=true;panel.open=false;}
  panel.ontoggle=()=>{if(panel.open)refresh();};
  panel.querySelector('.improve-classify').onclick=()=>{
    const value=input.value.trim();if(!value)return;
    draft=classifyImprovement(value,screen());input.value='';theme.value=draft.theme;outcome.value=draft.outcome;
    draft.id=crypto.randomUUID();preview.hidden=false;save.disabled=false;
    status.textContent='Only these selected categories will be saved. Your text was discarded.';
  };
  async function record(event){
    if(!current() || busy)return false;
    busy=true;try{const result=await api('improvements',{action:'add',id:event.id,screen:event.screen,theme:event.theme,outcome:event.outcome,consent:true});if(!current())return false;accept(result);return true;}
    catch(error){status.textContent=error.status===429?'Daily feedback limit reached. Try tomorrow.':'Could not save feedback. Retry when connected.';return false;}
    finally{busy=false;}
  }
  save.onclick=async()=>{if(!draft || busy)return;const captured={...draft,theme:theme.value,outcome:outcome.value};save.disabled=true;
    if(await record(captured)){draft=null;preview.hidden=true;status.textContent+=' · Feedback saved.';}else save.disabled=false;};
  copy.onclick=async()=>{
    if(!report?.ideas.length)return;
    try{await navigator.clipboard.writeText(report.brief);status.textContent='Coding brief copied. Review it in Codex before making changes.';}
    catch{const url=URL.createObjectURL(new Blob([report.brief],{type:'text/plain;charset=utf-8'}));const link=document.createElement('a');link.href=url;link.download='fleet-improvement-brief.txt';link.click();URL.revokeObjectURL(url);status.textContent='Coding brief downloaded.';}
  };
  reset.onclick=async()=>{
    if(!report?.stored || busy || !current() || !confirm('Clear your saved improvement feedback? Calls, invoices and Help chat are unchanged.'))return;
    reset.disabled=true;busy=true;try{const result=await api('improvements',{action:'clear',version:report.version,consent:true});if(current()){accept(result);}}catch{status.textContent='Could not clear feedback. Reopen and retry.';reset.disabled=false;}finally{busy=false;}
  };
  connect.onclick=async()=>{
    const code=pairCode.value.trim();
    if(!report || busy || !current() || !/^FLEET-[a-f0-9]{64}$/i.test(code)) {linkStatus.textContent='Paste the connection fingerprint provided by your ChatGPT assistant.';return;}
    if(!confirm('Allow this reader to access only your aggregated Fleet improvement feedback for 90 days? No call records, chat, photos, payments or write access are shared. You can disconnect at any time.'))return;
    busy=true;connect.disabled=true;pairCode.value='';
    try{const result=await api('improvements',{action:'connect',version:report.version,code,consent:true});if(current()){accept(result);linkStatus.textContent+=' · Tell your assistant the connection is ready.';}}
    catch{linkStatus.textContent='Could not connect. Reopen Help and verify the fingerprint.';connect.disabled=false;}finally{busy=false;}
  };
  disconnect.onclick=async()=>{
    if(!report?.connection?.connected || busy || !current() || !confirm('Disconnect the scheduled feedback reader? Your Fleet records and feedback are unchanged.'))return;
    busy=true;disconnect.disabled=true;
    try{const result=await api('improvements',{action:'disconnect',version:report.version,consent:true});if(current())accept(result);}
    catch{linkStatus.textContent='Could not disconnect. Reopen Help and retry.';disconnect.disabled=false;}finally{busy=false;}
  };
  function addFeedback(turn,question,requestScreen){
    const row=document.createElement('div');row.className='improve-rating';
    const label=document.createElement('small');label.textContent='Optional usability feedback — only screen, category and rating saved.';row.append(label);
    const id=crypto.randomUUID(),category=classifyImprovement(question,requestScreen);
    for(const [text,rating] of [['Helpful','helpful'],['Still stuck','stuck']]){
      const button=document.createElement('button');button.type='button';button.textContent=text;
      button.onclick=async()=>{for(const b of row.querySelectorAll('button'))b.disabled=true;
        if(await record({id,screen:category.screen,theme:category.theme,outcome:rating})){row.textContent='Feedback recorded. No chat text saved.';}
        else{label.textContent='Feedback not saved. Retry when connected.';for(const b of row.querySelectorAll('button'))b.disabled=false;}};
      row.append(button);
    }
    turn.append(row);
  }
  return {clearDraft,addFeedback};
}
if(typeof module!=='undefined')module.exports={classifyImprovement,rankImprovements,improvementBrief,improvementReport,improvementRequest,improvementFeed};
