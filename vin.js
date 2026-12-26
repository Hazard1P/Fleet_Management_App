// Only accept a whole VIN or a labelled VIN, never a substring of another ID.
function barcodeVin(raw) {
  const match=String(raw).trim().toUpperCase().match(/^(?:VIN[:\s-]*|I|V|1V)?([A-HJ-NPR-Z0-9]{17})$/);
  return match && /\d{4}$/.test(match[1]) && /[A-Z]/.test(match[1]) ? match[1] : '';
}

let barcodeLibrary;
function loadBarcodeLibrary() {
  if (!barcodeLibrary) barcodeLibrary=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='barcode.js';
    script.onload=()=>resolve(window.ZXing);
    script.onerror=()=>{ barcodeLibrary=null; reject(Error('Decoder unavailable')); };
    document.head.append(script);
  });
  return barcodeLibrary;
}

async function readVinBarcode(bitmap) {
  if (window.BarcodeDetector) {
    try {
      const results=await new BarcodeDetector().detect(bitmap);
      const vins=new Set(results.map(r=>barcodeVin(r.rawValue)).filter(Boolean));
      if (vins.size===1) return [...vins][0];
      if (vins.size>1) return '';
    } catch { /* Some browsers expose the API without a usable detector. */ }
  }
  const z=await loadBarcodeLibrary();
  const reader=new z.MultiFormatReader();
  const hints=new Map([
    [z.DecodeHintType.TRY_HARDER,true],
    [z.DecodeHintType.POSSIBLE_FORMATS,[z.BarcodeFormat.CODE_39,z.BarcodeFormat.CODE_128,z.BarcodeFormat.QR_CODE,z.BarcodeFormat.DATA_MATRIX]]
  ]);
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,2048/Math.max(bitmap.width,bitmap.height));
  const w=Math.round(bitmap.width*scale), h=Math.round(bitmap.height*scale);
  for (const rotate of [false,true]) {
    canvas.width=rotate?h:w;
    canvas.height=rotate?w:h;
    const ctx=canvas.getContext('2d',{alpha:false});
    if (rotate) { ctx.translate(h,0); ctx.rotate(Math.PI/2); }
    ctx.drawImage(bitmap,0,0,w,h);
    const source=new z.HTMLCanvasElementLuminanceSource(canvas);
    try {
      const result=reader.decode(new z.BinaryBitmap(new z.HybridBinarizer(source)),hints);
      const vin=barcodeVin(result.getText());
      if (vin) return vin;
    } catch { /* Retry a vertical barcode. */ }
  }
  return '';
}

async function scanVin(file,id,status) {
  status.textContent='Reading VIN barcode…';
  let bitmap;
  try {
    if (file.size>32000000) throw Error('Large photo');
    bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
    const vin=await readVinBarcode(bitmap);
    const job=getInvoiceJob();
    if (!status.isConnected || job?.id!==id) return;
    if (!vin) {
      status.textContent='No clear VIN. Centre one barcode in good light or enter the VIN manually.';
      return;
    }
    if (job.vin && job.vin!==vin && !confirm('Call '+id+' · Replace VIN '+job.vin+' with '+vin+'?')) {
      status.textContent='Existing VIN kept.';
      return;
    }
    const input=document.querySelector('#callFields [name="vin"]');
    input.value=vin;
    input.dispatchEvent(new Event('change'));
    status.textContent='VIN · '+vin+' · Check against the vehicle label.';
  } catch {
    status.textContent='Could not scan. Try a clear JPEG under 32 MB or enter the VIN manually.';
  } finally { bitmap?.close(); }
}

function setupVinScan(id) {
  const panel=document.querySelector('#vinScan');
  if (!panel) return;
  const status=createElement('small',{role:'status',textContent:'Frame the whole barcode. Scan-only images stay on this device.'});
  panel.replaceChildren();
  for (const camera of [true,false]) {
    const input=createElement('input',{type:'file',accept:'image/*',hidden:true});
    if (camera) input.setAttribute('capture','environment');
    const button=createElement('button',{type:'button',textContent:camera?'Scan VIN barcode':'Choose image',className:camera?'':'secondary'});
    button.onclick=()=>input.click();
    input.onchange=()=>{
      const file=input.files[0];
      input.value='';
      if (file) scanVin(file,id,status);
    };
    panel.append(input,button);
  }
  const label=createElement('label');
  const checkbox=createElement('input',{type:'checkbox',checked:!!account.user && vinLookupOwner===account.user.owner});
  const message=createElement('small',{role:'status',id:'vinLookupStatus'});
  checkbox.onchange=()=>{
    vinLookupOwner=checkbox.checked ? account.user?.owner : null;
    message.textContent='';
    delete message.dataset.vin;
    updateVinLookup(getInvoiceJob());
  };
  label.append(checkbox,' Auto-fill vehicle from VIN in this tab');
  panel.append(status,label,createElement('small',{textContent:'Uses NHTSA with a partial VIN. Serial number and images stay out of the lookup.'}),message);
}

let vinLookupOwner=null;
async function updateVinLookup(job) {
  const message=document.querySelector('#vinLookupStatus');
  const owner=account.user?.owner;
  const vin=barcodeVin(job?.vin || '');
  if (!message || !owner || owner!==vinLookupOwner || !job) return;
  if (message.dataset.vin===vin) return;
  message.dataset.vin=vin;
  message.textContent='';
  if (!vin || job.revenue || job.invoiceSent || job.status==='Historical') return;
  const current=()=>message.isConnected && owner===account.user?.owner && owner===vinLookupOwner &&
    job===getInvoiceJob() && vin===barcodeVin(job.vin) && !job.revenue && !job.invoiceSent;
  message.textContent='Checking year, make and model…';
  try {
    const {vehicle}=await api('vehicle',{pattern:vin.slice(0,8)+'*'+vin.slice(9,11)});
    if (!current()) return;
    const input=document.querySelector('#callFields [name="vehicle"]');
    if (!vehicle || !input) return;
    message.textContent='VIN suggests '+vehicle+'. Verify against the vehicle label.';
    if (job.vehicle?.trim() || input.value.trim() || document.activeElement===input) return;
    input.value=vehicle;
    input.dispatchEvent(new Event('change'));
  } catch {
    if (current()) message.textContent='Could not confirm vehicle. Enter details manually or toggle lookup to retry.';
  }
}
