if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(()=>{});
}
if (!matchMedia('(display-mode: standalone)').matches && !navigator.standalone) {
  const panel = document.createElement('details');
  panel.className = 'phone-install';
  panel.innerHTML = '<summary>Install Tonks Fleet on your phone</summary><p>iPhone · In Safari, tap Share → Add to Home Screen → Open as Web App → Add.</p><p>Android · In Chrome, open ⋮ → Add to Home screen → Install.</p>';
  document.querySelector('header').after(panel);
  window.addEventListener('beforeinstallprompt',event=>{
    event.preventDefault();
    const button = document.createElement('button');
    button.textContent = 'Install Tonks Fleet';
    button.onclick = ()=>event.prompt();
    panel.before(button);
    window.addEventListener('appinstalled',()=>{ panel.remove(); button.remove(); },{once:true});
  });
}
