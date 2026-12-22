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
  panel.replaceChildren(header,track,notice,next,grid,dialog);
  const photos = new Map();
  const src = text=>'data:image/jpeg;base64,'+text;
  const request = data=>api('photos',{id,...data});
  const active = ()=>panel.contains(grid);
  function progress() {
    if (!active()) return;
    const missing = slots.find(slot=>!photos.has(slot));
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
    if (error.status===409) return 'Changed on another device. Refresh before retrying.';
    if (error.status===404) return 'Wait for this call to sync, then refresh.';
    if (error.status===401) return 'Sign in again to access photos.';
    if (error.reason==='DB_SCHEMA') return 'Photo storage needs setup. Run photos.sql in Supabase.';
    if (error.name==='InvalidStateError') return 'Cannot read photo. Try a JPEG.';
    return error.status || error instanceof TypeError ? 'Check connection and retry.' : error.message;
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
    function picker(capture) {
      const input = createElement('input',{type:'file',accept:'image/*',hidden:true});
      if (capture) input.setAttribute('capture','environment');
      input.onchange = ()=>{
        const file=input.files[0];
        input.value='';
        if (!file || !active()) return;
        if (photo && !confirm('Replace '+label+' for call '+id+'?')) return;
        run(async()=>{
          const key=Symbol(slot);
          photoUploads.add(key);
          info.textContent='Saving…';
          try {
            const data=await preparePhoto(file);
            const saved=await request({action:'save',slot,version,...data});
            if (!active()) return;
            photos.set(slot,{thumb:data.thumb,version:saved.version});
            item.replaceWith(tile(slot,label));
            progress();
          } finally { photoUploads.delete(key); }
        });
      };
      return input;
    }
    const camera=picker(true), gallery=picker(false);
    const controls=createElement('div',{className:'photo-actions'});
    controls.append(action(photo?'Retake':'Camera',()=>camera.click()),action('Gallery',()=>gallery.click()));
    item.append(createElement('strong',{textContent:label}),preview,camera,gallery,controls,info);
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
    track.hidden=next.hidden=true;
    if (step) {
      step.classList.remove('complete');
      step.textContent='Loading';
    }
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
