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
