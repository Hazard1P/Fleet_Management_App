if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(()=>{});
  navigator.serviceWorker.addEventListener('message',event=>{
    if (event.data?.type==='dispatch-foreground-alert' && event.ports?.[0]) {
      const port=event.ports[0];let handled=false;
      try {
        if (Number.isFinite(event.data.deadline) && Date.now()<=event.data.deadline && typeof account!=='undefined' && account.user)
          handled=account.dispatchSound?.foregroundPush()===true;
      } catch {}
      port.postMessage({handled});port.close();
    }
    if (event.data?.type==='dispatch-system-alert' && typeof account!=='undefined' && account.user) account.dispatchSound?.systemAlert();
    if (event.data==='refresh-dispatch' && typeof account!=='undefined' && account.user) syncCalls();
  });
}
if (!matchMedia('(display-mode: standalone)').matches && !navigator.standalone) {
  const panel = document.createElement('details');
  panel.className = 'phone-install';
  panel.innerHTML = '<summary>Install Tonks Fleet on Android</summary><p>In Chrome, open ⋮ → Add to Home screen → Install.</p>';
  const footer = document.querySelector('#driverAccount');
  if (footer) footer.append(panel);
  else document.querySelector('main').after(panel);
  window.addEventListener('beforeinstallprompt',event=>{
    event.preventDefault();
    const button = document.createElement('button');
    button.textContent = 'Install Tonks Fleet';
    button.onclick = ()=>event.prompt();
    panel.before(button);
    window.addEventListener('appinstalled',()=>{ panel.remove(); button.remove(); },{once:true});
  });
}

// Keep the existing editor and selection when the Android keyboard or rotation
// changes the layout viewport. Help sizes its own dialog via visualViewport.
window.addEventListener('resize', () => {
  const field = document.activeElement;
  if (!field?.matches('input, textarea, select') || field.closest('#operatorHelp')) return;
  requestAnimationFrame(() => {
    if (field !== document.activeElement) return;
    const bounds = field.getBoundingClientRect();
    const steps = document.querySelector('.steps');
    const top = steps && getComputedStyle(steps).position === 'sticky'
      ? steps.offsetHeight : 0;
    if (bounds.top < top || bounds.bottom > innerHeight) {
      field.scrollIntoView({block:'center', behavior:'instant'});
    }
  });
});
