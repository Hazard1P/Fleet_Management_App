const photoSlots = {
  frontLeft:'Front left', frontRight:'Front right', rearLeft:'Rear left', rearRight:'Rear right',
  odometer:'Odometer', vin:'VIN', keys:'Keys',
};

// The car faces up, matching the left/right labels from the driver's seat.
function shotGuide(slot) {
  const details = {
    odometer:'<path d="M8 31a16 16 0 1 1 32 0H8Zm16-5 9-11M12 24h3m18 0h3M24 12v3M15 16l2 2"/><circle cx="24" cy="26" r="2"/>',
    vin:'<rect x="4" y="11" width="40" height="26" rx="4"/><path d="M10 17v14m4-14v10m4-10v14m5-14v10m3-10v14m6-14v10m5-10v14"/>',
    keys:'<path d="M20 25a11 11 0 1 1 6 5L15 41H7v-8h5v-5h5Z"/><circle cx="32" cy="16" r="3"/>',
  };
  const x = slot.endsWith('Left') ? 14 : 34;
  const y = slot.startsWith('front') ? 7 : 41;
  const car = `<rect x="13" y="4" width="22" height="40" rx="7"/>
    <path d="M16 12q8-3 16 0l-2 7H18Zm2 19h12l2 6H16ZM9 17h4m22 0h4M16 22v6m16-6v6"/>
    <circle cx="${x}" cy="${y}" r="5" fill="#ffbe55" stroke="#15293e"/>`;
  return '<svg aria-hidden="true" viewBox="0 0 48 48">'+(details[slot] || car)+'</svg>';
}

async function preparePhoto(file) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) || file.size>32000000)
    throw Error('Choose a camera photo under 32 MB.');
  const bitmap = await createImageBitmap(file,{imageOrientation:'from-image'});
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d',{alpha:false});
    function encode(size,quality) {
      const scale = Math.min(1,size/Math.max(bitmap.width,bitmap.height));
      canvas.width = Math.max(1,Math.round(bitmap.width*scale));
      canvas.height = Math.max(1,Math.round(bitmap.height*scale));
      context.drawImage(bitmap,0,0,canvas.width,canvas.height);
      return canvas.toDataURL('image/jpeg',quality).split(',')[1];
    }
    // Re-encoding also strips EXIF location and device information.
    const thumb = encode(240,.72);
    for (const size of [2048,1600,1280]) {
      const image = encode(size,.88);
      if (image.length<=2400000 && thumb.length<=80000) return {image,thumb};
    }
    throw Error('Photo too large. Try a closer shot.');
  } finally { bitmap.close(); }
}

const photoUploads = new Set();
function showPhotos(job) {
  const panel = document.querySelector('#photos');
  if (!panel || !account.user) return;
  const id = job.id;
  if (panel.dataset.id===id) return;
  panel.dataset.id = id;
  panel.hidden = false;
  const grid = createElement('div',{className:'photo-grid'});
  const count = createElement('strong');
  const refresh = createElement('button',{type:'button',className:'secondary',textContent:'Refresh'});
  const header = createElement('div',{className:'photo-heading'});
  header.append(count,refresh);
  const step = document.querySelector('#stepPhotos');
  const slots = Object.keys(photoSlots);
  const track = createElement('div',{className:'photo-track',hidden:true});
  track.setAttribute('aria-hidden','true');
  const next = createElement('button',{className:'next-photo',type:'button',hidden:true});
  const notice = createElement('small');
  notice.setAttribute('role','status');
  const dialog = createElement('dialog',{className:'photo-preview'});
  const close = createElement('button',{textContent:'Close',type:'button'});
  close.onclick = ()=>dialog.close();
  const full = createElement('img');
  dialog.onclose = ()=>full.removeAttribute('src');
  dialog.append(close,full);
  const vinStatus=createElement('small',{role:'status'});
  const send=createElement('button',{type:'button',className:'next-photo',hidden:true});
  const receipt=createElement('output',{role:'status'});
  const feedback=createElement('small',{role:'status'});
  panel.replaceChildren(header,track,notice,vinStatus,next,grid,receipt,send,feedback,dialog);
  const photos = new Map();
  const src = text=>'data:image/jpeg;base64,'+text;
  const request = data=>api('photos',{id,...data});
  const active = ()=>panel.contains(grid) && getInvoiceJob()?.id===id;
  const unsent=()=>Array.from(photos.values()).filter(p=>!photoSent(getInvoiceJob(),p));
  const onward=document.querySelector('#photoNext');
  if (onward) onward.onclick=e=>{
    if (send.disabled || refresh.disabled || grid.querySelector('[aria-busy]')) {
      e.preventDefault();
      feedback.textContent='Wait for photo processing to finish.';
    } else if ((grid.querySelector('[data-unsaved]') || !grid.childElementCount) &&
        !confirm('Photos are unavailable or unsaved. Continue without verifying photo delivery?')) e.preventDefault();
    else if (completedCall(getInvoiceJob()) && unsent().length && !confirm('Continue without sending the remaining photos to dispatch?')) e.preventDefault();
  };
  async function deliver(items) {
    if (!active() || !items.length || send.disabled || grid.querySelector('[aria-busy]')) return;
    if (grid.querySelector('[data-unsaved]')) {
      feedback.textContent='A photo did not save. Retry it or refresh to review the saved versions before sending.';
      return;
    }
    const current=getInvoiceJob();
    if (current?.id!==id) return;
    const sending=Symbol(id);
    photoUploads.add(sending);
    grid.inert=true;
    refresh.disabled=send.disabled=next.disabled=true;
    try {
      const success=await sendDispatchPhotos(current,items,request,active,feedback);
      if (active() && success) {
        for (const item of items) {
          const cell=grid.querySelector('[data-slot="'+item.slot+'"]');
          cell.replaceWith(tile(item.slot,photoSlots[item.slot]));
        }
        if (!unsent().length && completedCall(current) && location.hash==='#photos') location.hash='#billing';
      }
    } catch(error) { feedback.textContent=problem(error); }
    finally {
      photoUploads.delete(sending);
      grid.inert=false;
      refresh.disabled=send.disabled=next.disabled=false;
      progress();
    }
  }
  send.onclick=()=>deliver(unsent());
  function progress() {
    if (!active()) return;
    const missing = slots.find(slot=>!photos.has(slot));
    const remaining=unsent().length;
    account.photoProgress={id,remaining,missing:photoSlots[missing]};
    updateWorkflowHelp();
    if (step) step.title=remaining+' saved photos awaiting email';
    send.hidden=!remaining;
    send.textContent='Review & send '+remaining+' to dispatch';
    receipt.textContent=photos.size ? (photos.size-remaining)+' of '+photos.size+' saved photos sent to dispatch.' : '';
    if (onward && completedCall(getInvoiceJob())) onward.textContent=remaining?'Continue without sending →':'Continue to charges →';
    count.textContent = 'Vehicle photos · '+photos.size+' of '+slots.length;
    if (step) {
      step.textContent = photos.size+' / '+slots.length;
      step.classList.toggle('complete',!missing);
    }
    track.hidden=false;
    track.replaceChildren(...slots.map(slot=>createElement('span',{className:photos.has(slot)?'filled':''})));
    next.hidden=!missing;
    if (missing) {
      next.textContent='Take photo · '+photoSlots[missing];
      next.onclick=()=>grid.querySelector('[data-slot="'+missing+'"] .photo-image').click();
    }
  }
  function problem(error) {
    if (error.reason==='DB_PERMISSIONS') return 'Photo access denied. Reapply photos.sql in Supabase.';
    if (error.status===413) return 'Photo too large. Try a smaller image.';
    if (error.status===400) return 'Invalid photo. Choose a JPEG from Gallery.';
    if (error.status===409) return 'Changed on another device. Refresh before retrying.';
    if (error.status===404) return 'Wait for this call to sync, then refresh.';
    if (error.status===401) return 'Sign in again to access photos.';
    if (error.reason==='DB_SCHEMA') return 'Photo storage needs setup. Run photos.sql in Supabase.';
    if (error.name==='InvalidStateError') return 'Cannot read photo. Try a JPEG.';
    if (error.status) return 'Photo storage unavailable · '+(error.reason || error.status)+'. Tap Refresh.';
    return error instanceof TypeError ? 'Check connection and retry.' : error.message;
  }
  function tile(slot,label) {
    const item = createElement('div',{className:'photo-slot'});
    item.dataset.slot=slot;
    const photo = photos.get(slot);
    item.classList.toggle('has-photo',Boolean(photo));
    const version = photo?.version || '';
    const action = (text,fn)=>{
      const button = createElement('button',{type:'button',className:'secondary',textContent:text});
      button.setAttribute('aria-label',text+' · '+label);
      button.onclick = fn;
      return button;
    };
    const info = createElement('small',{textContent:photo?'Saved':''});
    info.setAttribute('role','status');
    async function run(fn) {
      item.querySelectorAll('button').forEach(b=>b.disabled=true);
      next.disabled=refresh.disabled=true;
      item.setAttribute('aria-busy','true');
      try { await fn(); }
      catch (error) { info.textContent=problem(error); }
      finally {
        item.removeAttribute('aria-busy');
        item.querySelectorAll('button').forEach(b=>b.disabled=false);
        next.disabled=refresh.disabled=Boolean(grid.querySelector('[aria-busy]'));
      }
    }
    const preview = action(photo?'View':'Take photo',()=>photo ? run(async()=>{
      info.textContent='Opening…';
      const result = await request({action:'view',slot,version});
      if (!active()) return;
      full.alt=label;
      full.src=src(result.image);
      dialog.showModal();
      info.textContent='Saved';
    }) : camera.click());
    preview.classList.add('photo-image');
    if (photo) preview.replaceChildren(createElement('img',{src:src(photo.thumb),alt:label}));
    else preview.innerHTML=shotGuide(slot);
    let pending;
    const retry=action('Retry upload',()=>run(upload));
    retry.hidden=true;
    async function upload() {
      const key=Symbol(slot);
      photoUploads.add(key);
      info.textContent='Saving…';
      try {
        const saved=await request({action:'save',slot,version,...pending});
        if (!active()) return;
        photos.set(slot,{slot,thumb:pending.thumb,version:saved.version});
        pending=null;
        item.replaceWith(tile(slot,label));
        progress();
      } finally {
        photoUploads.delete(key);
        retry.hidden=!pending;
      }
    }
    function picker(capture) {
      const input = createElement('input',{type:'file',accept:'image/*',hidden:true});
      if (capture) input.setAttribute('capture','environment');
      input.onchange = ()=>{
        const file=input.files[0];
        input.value='';
        if (!file || !active()) return;
        if (photo && !confirm('Replace '+label+' for call '+id+'?')) return;
        run(async()=>{
          item.dataset.unsaved='true';
          pending=null;
          retry.hidden=true;
          info.textContent='Preparing…';
          pending=await preparePhoto(file);
          if (slot==='vin' && active()) await scanVin(file,id,vinStatus);
          if (active()) await upload();
        });
      };
      return input;
    }
    const camera=picker(true), gallery=picker(false);
    const controls=createElement('div',{className:'photo-actions'});
    controls.append(action(photo?'Retake':'Camera',()=>camera.click()),action('Gallery',()=>gallery.click()));
    item.append(createElement('strong',{textContent:label}),preview,camera,gallery,controls,info,retry);
    if (slot==='vin' && photo) item.append(action('Read barcode',()=>run(async()=>{
      const {image}=await request({action:'view',slot,version});
      if (active()) await scanVin(new Blob([Uint8Array.from(atob(image),c=>c.charCodeAt(0))],{type:'image/jpeg'}),id,vinStatus);
    })));
    if (photo && photoSent(getInvoiceJob(),photo)) info.textContent='Sent to dispatch';
    if (slot==='odometer' && photo && !photoSent(getInvoiceJob(),photo))
      item.append(action('Send to dispatch',()=>deliver([photo])));
    if (photo) item.append(action('Remove',()=>{
      if (!confirm('Remove '+label+' from call '+id+'?')) return;
      run(async()=>{
        await request({action:'remove',slot,version});
        photos.delete(slot);
        item.replaceWith(tile(slot,label));
        progress();
      });
    }));
    return item;
  }
  async function load() {
    refresh.disabled=true;
    track.hidden=next.hidden=send.hidden=true;
    feedback.textContent=receipt.textContent='';
    photos.clear();
    if (step) {
      step.classList.remove('complete');
      step.textContent='Loading';
    }
    account.photoProgress=null;
    updateWorkflowHelp();
    notice.textContent='Loading photos…';
    count.textContent='Vehicle photos';
    grid.replaceChildren();
    try {
      if (!account.base.has(id)) await syncCalls();
      const result=await request({action:'list'});
      if (!active()) return;
      photos.clear();
      for (const photo of result.photos) photos.set(photo.slot,photo);
      for (const [key,label] of Object.entries(photoSlots)) grid.append(tile(key,label));
      progress();
      notice.textContent='Call '+id+' · Left and right are from the driver’s seat. Tap a saved photo to enlarge.';
    } catch (error) {
      if (!active()) return;
      account.photoProgress={id,error:true};
      updateWorkflowHelp();
      if (step) step.textContent='Retry';
      notice.textContent=problem(error);
    }
    finally { refresh.disabled=false; }
  }
  refresh.onclick=load;
  load();
}
window.addEventListener('beforeunload',event=>{
  if (photoUploads.size) { event.preventDefault(); event.returnValue=true; }
});

function drivenKm(start,end) {
  if ([start,end].some(n=>!Number.isFinite(n) || n<0) || end<start) return null;
  return Math.round((end-start)*100)/100;
}

function showMileage(job) {
  const panel=document.querySelector('#mileage');
  if (!panel) return;
  const key=JSON.stringify([job.id,job.mileage]);
  if (panel.dataset.key===key) return;
  panel.dataset.key=key;
  panel.innerHTML='<strong>Truck mileage · km</strong><div class="fields"><label>Start odometer<input type="number" min="0" step="0.01" inputmode="decimal"></label><label>End odometer<input type="number" min="0" step="0.01" inputmode="decimal"></label></div><output></output><a href="#photos">Odometer photo ↓</a>';
  const [start,end]=panel.querySelectorAll('input');
  start.value=job.mileage?.start ?? '';
  end.value=job.mileage?.end ?? '';
  function update(save) {
    const a=start.valueAsNumber,b=end.valueAsNumber;
    const km=drivenKm(a,b);
    const invalid=!start.validity.valid || !end.validity.valid || (start.value && end.value && km===null);
    panel.querySelector('output').textContent=invalid ? 'Check readings. End must be at least start. Changes not saved.' :
      km===null ? 'Enter both readings to calculate distance.' : km+' km driven · Review billable km separately.';
    if (!save || invalid || getInvoiceJob()?.id!==job.id) return;
    const current=getInvoiceJob();
    current.mileage={start:start.value?a:null,end:end.value?b:null};
    panel.dataset.key=JSON.stringify([current.id,current.mileage]);
    persistState();
  }
  start.onchange=end.onchange=()=>update(true);
  panel.querySelector('a').hidden=!account.user;
  panel.querySelector('a').onclick=e=>{
    const tile=document.querySelector('[data-slot="odometer"]');
    if (tile && document.querySelector('.steps')) sessionStorage.setItem('focusOdometer','yes');
    else if (tile) { e.preventDefault(); tile.scrollIntoView({block:'center'}); }
  };
  update(false);
}

const odometerAddress='dispatch@rustystowingltd.com';
function photoSent(job,photo) {
  return (photo.slot==='odometer'?job.odometerSent:job.photosSent?.[photo.slot])?.version===photo.version;
}

function dispatchSubject(job,odo) {
  const vehicle=String(job.vehicle || 'Vehicle unspecified').replace(/[\x00-\x1f\x7f]/g,' ').trim();
  return 'Call #'+(job.dispatchNumber || job.id)+' - '+vehicle+' - '+(odo?'Odometer':'Vehicle photos');
}

function dispatchEmail(job,files) {
  const odo=files.length===1 && files[0].slot==='odometer';
  if (!/^[a-zA-Z0-9_-]+$/.test(job.id) || (job.dispatchNumber && !/^\d{1,24}$/.test(job.dispatchNumber)) || !files.length ||
      files.some(file=>!Object.hasOwn(photoSlots,file.slot) || (!odo && file.slot==='odometer') || !file.image))
    throw Error('Check call number and attachments.');
  const encode=str=>btoa(Array.from(new TextEncoder().encode(str),n=>String.fromCharCode(n)).join(''));
  const wrap=str=>str.match(/.{1,76}/g).join('\r\n');
  const {start,end}=job.mileage || {};
  const km=drivenKm(start,end);
  const text=['Tonks Towing · Call '+(job.dispatchNumber || job.id),job.provider,job.vehicle,
    job.location && 'Pickup: '+job.location,job.destination && 'Destination: '+job.destination,
    odo && start!=null && 'Start: '+start+' km',odo && end!=null && 'End: '+end+' km',
    odo && km!==null && 'Driven: '+km+' km','Attachments: '+files.map(f=>photoSlots[f.slot]).join(', ')
  ].filter(Boolean).join('\r\n');
  const title=dispatchSubject(job,odo);
  const subject=/^[ -~]{1,68}$/.test(title)?title:
    title.match(/.{1,10}/gu).map(part=>'=?UTF-8?B?'+encode(part)+'?=').join('\r\n ');
  const boundary=odo?'fleet_odo':'fleet_vehicle';
  const parts=['To: '+odometerAddress,'Subject: '+subject,'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="'+boundary+'"','','--'+boundary,'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64','',wrap(encode(text))];
  for (const {slot,image} of files) parts.push('--'+boundary,'Content-Type: image/jpeg',
    'Content-Disposition: attachment; filename="'+slot+'-'+(job.dispatchNumber || job.id)+'.jpg"','Content-Transfer-Encoding: base64','',wrap(image));
  parts.push('--'+boundary+'--','');
  return btoa(parts.join('\r\n')).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

function odometerEmail(job,image) {
  return dispatchEmail(job,[{slot:'odometer',image}]);
}

async function sendDispatchPhotos(job,items,request,active,info) {
  if (!window.google?.accounts?.oauth2) throw Error('Google is loading. Try again.');
  if (job.id.startsWith('TEMP-') && !job.dispatchNumber) throw Error('Confirm the dispatch number in Call before sending photos.');
  const groups=[items.filter(p=>p.slot!=='odometer'),items.filter(p=>p.slot==='odometer')].filter(g=>g.length);
  const preview=groups.map(group=>dispatchSubject(job,group[0].slot==='odometer')+'\n'+group.map(p=>photoSlots[p.slot]).join(', '));
  if (job.photoSending && !confirm('Previous photo send unconfirmed for #'+job.id+'. Check Gmail Sent first. Retry only if missing.')) return;
  if (!confirm(['From '+account.user.email+' to '+odometerAddress, ...preview,job.location,job.destination,'Send saved photos?'].filter(Boolean).join('\n'))) return;
  const details=()=>JSON.stringify([job.id,job.dispatchNumber,job.vehicle,job.provider,job.location,job.destination,job.mileage]);
  const original=details();
  const check=()=>{
    if (!active() || getInvoiceJob()!==job || account.blocked || original!==details())
      throw Error('Call changed. Review and retry.');
  };
  info.textContent='Verifying Gmail…';
  const token=await new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('Gmail permission cancelled.'));
    google.accounts.oauth2.initTokenClient({client_id:account.clientId,hint:account.user.email,
      scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
      include_granted_scopes:false,error_callback:fail,callback:r=>r.access_token?resolve(r.access_token):fail()}).requestAccessToken();
  });
  await checkMailbox(token);
  for (const group of groups) {
    check();
    info.textContent='Loading saved photos…';
    const files=[];
    for (const {slot,version} of group) {
      const {image}=await request({action:'view',slot,version});
      files.push({slot,image});
    }
    check();
    const raw=group[0].slot==='odometer' ? odometerEmail(job,files[0].image) : dispatchEmail(job,files);
    job.photoSending={at:Date.now(),slots:group.map(p=>p.slot)};
    persistState();
    if (account.inFlight) await account.inFlight;
    await syncCalls();
    check();
    if (pendingCalls().length) throw Error('Wait for call sync before retrying.');
    info.textContent='Sending to dispatch…';
    try {
      const response=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',{method:'POST',
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({raw})});
      const result=await response.json();
      if (!response.ok || !result.id) throw Error();
      for (const {slot,version} of group) {
        const sent={version,at:Date.now(),id:result.id};
        if (slot==='odometer') job.odometerSent=sent;
        else (job.photosSent ||= {})[slot]=sent;
      }
      delete job.photoSending;
      persistState();
      if (account.inFlight) await account.inFlight;
      await syncCalls();
      if (account.blocked || pendingCalls().length) throw Error();
    } catch { throw Error('Send or sync unconfirmed. Check Gmail Sent before retrying.'); }
  }
  info.textContent='Sent to '+odometerAddress;
  return true;
}
