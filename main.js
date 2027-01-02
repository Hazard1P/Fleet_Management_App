const STORAGE_KEY = 'tonks_towing_shared_state_v1';

const state = {
  provider: 'BCAA',
  rates: cloneRates(defaultRates),
  selection: {},
  rateFilter: '',
  showSelectedOnly: false,
  invoiceJobId: null,
  fleet: [],
  jobs: [],
  activity: [],
  lastSavedAt: null,
};

function cloneRates(rates) {
  return JSON.parse(JSON.stringify(rates));
}

function loadState() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return null;
    return JSON.parse(stored);
  } catch (err) {
    console.warn('Unable to load stored state', err);
    return null;
  }
}

function persistState() {
  try {
    state.lastSavedAt = new Date().toISOString();
    const payload = {
      provider: state.provider,
      sheetVersion: 202611,
      selection: state.selection,
      rateFilter: state.rateFilter,
      showSelectedOnly: state.showSelectedOnly,
      invoiceJobId: state.invoiceJobId,
      fleet: state.fleet,
      jobs: state.jobs,
      activity: state.activity,
      lastSavedAt: state.lastSavedAt,
    };
    if (typeof account !== 'undefined' && account.user) {
      queueSync();
    } else localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    renderDataEntryMeta();
  } catch (err) {
    console.warn('Unable to persist shared state', err);
    if (!document.querySelector('#storageError')) {
      document.body.prepend(createElement('p', {id:'storageError', role:'alert',
        textContent:'Storage failed. Recent changes are unsaved. Export your invoice before leaving.'}));
    }
  }
}

function createElement(tag, options = {}) {
  const el = document.createElement(tag);
  Object.assign(el, options);
  return el;
}

function formatCurrency(value) {
  if (Number.isNaN(value)) return '$0.00';
  return value.toLocaleString('en-CA', { style: 'currency', currency: 'CAD' });
}

function roundCurrency(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function formatTimestamp(timestamp) {
  if (!timestamp) return 'Not yet saved';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return 'Not yet saved';
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function escapeCsv(value) {
  const raw = String(value ?? '');
  const stringValue = /^\s*[=+@-]/.test(raw) ? "'" + raw : raw;
  if (/[",\n]/.test(stringValue)) {
    return `"${stringValue.replace(/"/g, '""')}"`;
  }
  return stringValue;
}

function getSelection(provider, key) {
  const providerSel = state.selection[provider] || {};
  return providerSel[key] || { include: false, qty: 0, amount: null };
}

function setSelection(provider, key, update) {
  if (!state.selection[provider]) state.selection[provider] = {};
  const current = getSelection(provider, key);
  state.selection[provider][key] = { ...current, automatic:false, frozen:false, manual:true, reason:'', fromClock:false, ...update };
  const job=getInvoiceJob();
  if (job && job.draft===state.selection && (job.billingMode || key==='icbcTow' || key==='timeClass')) {
    refreshAutoCharges(job);
    // Refresh dependent rows without replacing the field being typed into.
    for (const input of document.querySelectorAll('#rateTable .qty')) {
      if (input.dataset.key===key) continue;
      const line=getSelection(provider,input.dataset.key);
      input.value=input.disabled?1:line.qty || 0;
      input.closest('.rate-row').querySelector('input[type=checkbox]').checked=!!line.include;
    }
  }
  persistState();
}

function addActivity(entry) {
  const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  state.activity.unshift({ entry, timestamp });
  if (state.activity.length > 25) state.activity.pop();
  persistState();
}

function renderProviderOptions() {
  const select = document.querySelector('#provider');
  if (!select) return;
  select.innerHTML = '';
  Object.keys(state.rates).forEach((provider) => {
    const opt = createElement('option', { value: provider, textContent: provider });
    if (provider === state.provider) opt.selected = true;
    select.appendChild(opt);
  });
  select.disabled = Boolean(getInvoiceJob());
  select.title = select.disabled ? 'Provider follows the selected call' : '';
  select.onchange = (ev) => {
    state.provider = ev.target.value;
    persistState();
    renderRateTable();
    renderSummary();
  };
}

function rateClassLabel(job) {
  if (!job) return '';
  const draft=job.draft?.[job.provider];
  const schedule=billingProvider(job.provider,draft);
  if (schedule==='RCMP') return 'Impound · '+(rcmpBands[draft?.rcmpClass?.band]?.[0] || 'Choose vehicle class');
  if (schedule!=='ICBC') return '';
  const cat=icbcTimeCategory(draft);
  return (job.provider==='RCMP'?'Accident · ICBC':'ICBC')+' · '+(cat?'CAT '+cat:'Choose CAT');
}

function serviceRates(provider,draft) {
  const schedule=billingProvider(provider,draft);
  if (schedule!=='ICBC') return invoiceRates(provider,draft);
  const category=icbcTimeCategory(draft);
  // Leave conflicting manual entries visible so the driver can remove them.
  return state.rates.ICBC.filter(rate=>rate.type!=='percent' &&
    (rate.type!=='per_hour' || draft?.[rate.key]?.include ||
      (category && rate.label.startsWith('Cat '+category+' · '))));
}

function rateGroup(rate) {
  if (/^Storage/i.test(rate.label)) return 'Storage';
  if (rate.type==='per_km') return 'Distance';
  if (rate.timer || rate.unitsPerHour || rate.type==='per_hour') return 'Time';
  if (/service|tow|recovery|lot move|hook up/i.test(rate.label)) return 'Tow & service';
  return 'Extras';
}

function nextHourlyQuantity(hours,delta) {
  // Move old fractional drafts to the next boundary in the selected direction.
  const units=hours*2;
  if (!Number.isInteger(units)) return (delta<0 ? Math.floor(units) : Math.ceil(units))/2;
  return Math.max(0,hours+delta);
}

function showIcbcRates() {
  const panel=document.querySelector('#icbcRates');
  if (!panel) return;
  panel.hidden=currentSchedule()!=='ICBC';
  document.querySelector('#autoBilling').hidden=false;
  if (panel.hidden) return;
  const band=panel.querySelector('#icbcBand');
  const distance=panel.querySelector('#icbcDistance');
  const price=panel.querySelector('#icbcPrice');
  const fuel=panel.querySelector('#icbcFuel');
  if (distance.options.length===1)
    for (let km=6;km<=46;km++) distance.add(new Option(km+' km',km));
  const timeClass=panel.querySelector('#icbcTimeClass');
  const category=icbcTimeCategory(state.selection[state.provider]) || '';
  const tow=getSelection(state.provider,'icbcTow');
  timeClass.value=category;
  const towable=['I','II'].includes(category);
  panel.querySelector('#towOptions').hidden=!towable;
  band.replaceChildren(new Option('No tow',''));
  icbcBands.forEach(([name],i)=>{
    if (name.startsWith(category+' · ')) band.add(new Option(i%2?'Night · 6 pm–7 am':'Day · 7 am–6 pm',i));
  });
  band.value=icbcBands[tow.band]?String(tow.band):'';
  distance.value=tow.km || '';
  distance.disabled=!band.value;
  const hourly=state.rates.ICBC.find(r=>r.label==='Cat '+category+' · Standby');
  panel.querySelector('#categoryHint').textContent=hourly ?
    formatCurrency(rateSubtotal('ICBC',hourly,.5,hourly.amount))+' / 30 min · '+formatCurrency(hourly.amount)+' / hour'+
    (towable?'':' · No tow rate listed for this CAT.') :
    'Choose the approved CAT to see time rates. CAT I and II also have tow rates.';
  timeClass.onchange=()=>{
    if (tow.include && !confirm('Changing CAT removes the tow price and distance. Recheck manual charges and fuel. Continue?')) {
      timeClass.value=category;
      return;
    }
    const draft=state.selection[state.provider] ||= {};
    delete draft.icbcTow;
    setSelection(state.provider,'timeClass',{category:timeClass.value});
    resetRateView(getInvoiceJob());
  };
  const change=()=>{
    const index=band.value===''?null:Number(band.value);
    const km=index===null?0:Number(distance.value);
    const draft=state.selection[state.provider] ||= {};
    draft.timeClass={category};
    setSelection(state.provider,'icbcTow',{band:index,km,qty:1,include:!!icbcTow(index,km),overridePrice:null});
    renderRateTable();
    renderSummary();
  };
  band.onchange=distance.onchange=change;
  const rate=icbcTow(tow.band,tow.km);
  price.hidden=!rate;
  if (rate) {
    price.textContent='Tow · '+formatCurrency(unitPrice(rate,tow))+' · Edit price';
    price.onclick=()=>editUnitPrice(rate);
  }
  const surcharge=state.rates.ICBC.find(r=>r.type==='percent');
  const saved=getSelection(state.provider,surcharge.key);
  fuel.value=saved.base || '';
  const fuelTitle=panel.querySelector('#fuelOptions summary');
  const preview=()=>{
    fuelTitle.textContent='Fuel surcharge'+(fuel.validity.valid && Number(fuel.value)>0?' · '+formatCurrency(icbcFuelCharge(Number(fuel.value))):'');
    panel.querySelector('#icbcFuelTotal').textContent=
      fuel.validity.valid ? '25% fuel surcharge · '+formatCurrency(icbcFuelCharge(Number(fuel.value))) : 'Invalid amount · No fuel charge applied.';
  };
  preview();
  fuel.oninput=()=>{
    const base=Number(fuel.value);
    setSelection(state.provider,surcharge.key,{base,include:base>0 && fuel.validity.valid,qty:1});
    preview();
    renderSummary();
  };
}

function icbcFuelCharge(base) {
  return Math.round(Math.round(base*100)/4)/100;
}

function showRcmpRates() {
  const panel=document.querySelector('#rcmpRates');
  if (!panel) return;
  panel.hidden=currentSchedule()!=='RCMP';
  if (panel.hidden) return;
  const select=panel.querySelector('select');
  if (select.options.length===1) rcmpBands.forEach(([name],index)=>select.add(new Option(name,index)));
  const draft=state.selection.RCMP || {};
  select.value=draft.rcmpClass?.band ?? '';
  const band=rcmpBands[select.value];
  panel.querySelector('#rcmpHint').textContent=band ?
    formatCurrency(band[1])+' hook up · '+formatCurrency(band[2])+'/km · '+formatCurrency(band[3])+'/30 min'+
    (select.value==='4'?' · Verify motorcycle storage against the original before billing.':'') : 'Select a class to see applicable charges.';
  select.onchange=()=>{
    const job=getInvoiceJob();
    if (!job || job.provider!=='RCMP') return;
    if (Object.values(state.selection.RCMP || {}).some(line=>line.include) &&
        !confirm('Changing the vehicle class clears the current RCMP draft and recalculates eligible time. Continue?')) {
      showRcmpRates();
      return;
    }
    state.selection.RCMP=select.value==='' ? {} : {rcmpClass:{band:Number(select.value)}};
    resetRateView(job);
  };
}

function currentSchedule() {
  return billingProvider(state.provider,state.selection[state.provider]);
}

function showRcmpSchedule() {
  const field=document.querySelector('#rcmpBilling');
  if (!field) return;
  field.hidden=state.provider!=='RCMP';
  if (field.hidden) return;
  const select=field.querySelector('select');
  const job=getInvoiceJob();
  const previous=currentSchedule()==='ICBC' ? 'accident' : 'impound';
  select.value=previous;
  select.onchange=()=>{
    if (!job || job!==getInvoiceJob() || job.provider!=='RCMP' || select.value===previous) return;
    const draft=state.selection.RCMP || {};
    if ((draft.rcmpClass || draft.icbcTow?.km || Object.values(draft).some(line=>line.include || line.manual)) &&
        !confirm('Switch billing schedules and clear this call’s draft charges?')) {
      select.value=previous;
      return;
    }
    state.selection.RCMP=select.value==='accident' ? {accident:{enabled:true}} : {};
    resetRateView(job);
  };
}

function resetRateView(job) {
  state.rateGroup='All';
  state.rateFilter=document.querySelector('#rateSearch').value='';
  state.showSelectedOnly=document.querySelector('#filterSelected').checked=false;
  refreshAutoCharges(job);
  persistState();
  renderRateTable();
  renderSummary();
}

function manualCharge(description,price) {
  const label=description.trim().replace(/\s+/g,' ');
  if (!label || label.length>40 || !/^\d{1,7}(\.\d{1,2})?$/.test(price.trim())) return null;
  const amount=Number(price);
  return {label,amount,subtotal:amount,type:'flat',qty:1};
}

function showManualCharges(noSheet) {
  const panel=document.querySelector('#manualCharges');
  if (!panel) return;
  const job=getInvoiceJob();
  panel.hidden=!job || ratesPending(job);
  if (panel.hidden) return;
  const provider=job.provider;
  const form=panel.querySelector('form');
  const items=getSelection(provider,'manualCharges').items || [];
  const list=panel.querySelector('.manual-list');
  const context=JSON.stringify([job.id,provider]);
  if (panel.dataset.context!==context) {
    panel.dataset.context=context;
    form.reset();
    panel.open=noSheet || items.length>0;
  }
  panel.querySelector('summary').textContent='Manual charges'+(items.length?' · '+items.length:'');
  function save(next) {
    if (getInvoiceJob()!==job || job.provider!==provider || job.draft!==state.selection) return;
    setSelection(provider,'manualCharges',{items:next,include:next.length>0});
    form.reset();
    renderRateTable();
    renderSummary();
  }
  form.onsubmit=event=>{
    event.preventDefault();
    const line=manualCharge(form.elements.description.value,form.elements.amount.value);
    if (!line) return alert('Enter a description and a nonnegative CAD amount with up to two decimal places.');
    if (!line.amount && !confirm('Add this as a no-charge item at $0.00?')) return;
    save([...items,{label:line.label,amount:line.amount}]);
  };
  list.replaceChildren();
  items.forEach((item,index)=>{
    const row=createElement('div',{className:'draft-item'});
    const remove=createElement('button',{type:'button',className:'secondary',textContent:'Remove'});
    remove.onclick=()=>save(items.filter((_,i)=>i!==index));
    row.append(createElement('span',{textContent:item.label+' · '+formatCurrency(item.amount)}),remove);
    list.append(row);
  });
}

function renderRateTable() {
  showRcmpSchedule();
  showRcmpRates();
  showIcbcRates();
  const guidance = document.querySelector('#guidance');
  const noSheet=!state.rates[currentSchedule()]?.length;
  showManualCharges(noSheet);
  document.querySelector('#billing')?.classList.toggle('manual-only',noSheet);
  if (guidance) guidance.textContent = ratesPending(getInvoiceJob()) ? pendingRateMessage() :
    noSheet ? 'No rate sheet. Add the approved charges for this call below.' : ({
    RCMP: 'Enter all billable kilometres, with no free kilometres. Select hook up and extras as applicable. Storage is per day.',
    ICBC: 'Select only approved extras below. Standby, recovery, clean up and load and secure use the same rates day and night. Enter storage in approved units.',
    BCAA: 'Schedule A · Nov 1, 2026 · Richmond incl. Sea Island. Enter only one-way km beyond 5. Cash calls use retail less 10% separately.',
    Sykes: 'Use curb weight. Enter km beyond 5. Start at Lansdowne Mall west of 5 Rd, otherwise the yard to the east.',
    PDG: 'Km start at Lansdowne. Enter only km beyond 3.',
    Assistenza: 'Km start at Lansdowne. Enter km beyond 3. MD 3001–6000 kg, HD over 6001 kg.',
    AXA: 'Km start at Lansdowne. Enter km beyond 5. MD 3001–6000 kg, HD over 6001 kg.',
  })[currentSchedule()] || 'Verify distance and class before applying charges.';
  const container = document.querySelector('#rateTable');
  if (!container) return;
  container.innerHTML = '';

  const groups=document.querySelector('#rateGroups');
  const rates=serviceRates(state.provider,state.selection[state.provider]);
  const available=new Set(rates.map(rateGroup));
  const categories=['All',...['Tow & service','Distance','Time','Storage','Extras'].filter(group=>available.has(group))];
  if (!categories.includes(state.rateGroup)) state.rateGroup='All';
  document.querySelector('#serviceHeading').hidden=!rates.length;
  document.querySelector('#jumpRates').hidden=!rates.length;
  document.querySelector('#billing .filters').hidden=!rates.length;
  groups.replaceChildren();
  for (const group of rates.length?categories:[]) {
    const button=createElement('button',{className:'secondary',textContent:group});
    button.setAttribute('aria-pressed',String(group===(state.rateGroup || 'All')));
    button.onclick=()=>{
      state.rateGroup=group;
      state.rateFilter='';
      state.showSelectedOnly=false;
      document.querySelector('#rateSearch').value='';
      document.querySelector('#filterSelected').checked=false;
      renderRateTable();
    };
    groups.append(button);
  }
  const query = (state.rateFilter || '').trim().toLowerCase().replace(/[- ]/g,'');
  const showSelectedOnly = Boolean(state.showSelectedOnly);
  const reset=document.querySelector('#resetFilters');
  reset.hidden=!query && !showSelectedOnly && state.rateGroup==='All';
  reset.onclick=()=>groups.querySelector('button')?.click();
  const statsEl = document.querySelector('#rateMeta');

  const header = createElement('div', { className: 'rate-row' });
  header.innerHTML = `
    <header>Line item</header>
    <header>Amount</header>
    <header>Quantity</header>
    <header>Include</header>
  `;
  container.appendChild(header);

  let visibleCount = 0;
  let selectedCount = 0;

  rates.forEach((rate) => {
    const row = createElement('div', { className: 'rate-row' });
    const title = createElement('div', { textContent: rate.label });

    const selection = getSelection(state.provider, rate.key);
    const matchesQuery = !query || rate.label.toLowerCase().replace(/[- ]/g,'').includes(query);
    const matchesSelected = !showSelectedOnly || selection.include;
    if (!matchesQuery || !matchesSelected) return;
    if (!query && !showSelectedOnly && state.rateGroup && state.rateGroup!=='All' && rateGroup(rate)!==state.rateGroup) return;

    visibleCount += 1;
    if (selection.include) selectedCount += 1;

    const price=unitPrice(rate,selection);
    const amountDisplay = createElement(rate.type==='percent'?'div':'button', {
      className: 'amount-display',
      textContent: rate.type === 'percent'
        ? `${Math.round(rate.amount * 10000) / 100}%`
        : formatCurrency(price),
    });

    if (rate.type!=='percent') {
      amountDisplay.type='button';
      amountDisplay.setAttribute('aria-label','Edit price for '+rate.label+' · '+formatCurrency(price));
      amountDisplay.onclick=()=>editUnitPrice(rate);
    }
    const includeToggle = createElement('input', {
      type: 'checkbox',
      checked: selection.include,
    });

    const qtyInput = createElement('input', {
      type: 'number',
      min: '0',
      step: rate.type==='per_hour' ? '0.5' : 'any',
      readOnly: rate.type==='per_hour',
      value: selection.qty || 0,
      className: 'qty',
    });
    qtyInput.dataset.key=rate.key;
    qtyInput.setAttribute('aria-label',rate.label + ' quantity');
    includeToggle.setAttribute('aria-label',rate.label);
    const qtyLocked = rate.type === 'flat' || rate.type === 'percent';
    qtyInput.placeholder = qtyLocked ? 'n/a' : '0';
    qtyInput.disabled = qtyLocked;
    if (qtyLocked && !selection.qty) qtyInput.value = 1;
    qtyInput.addEventListener('input', () => {
      const qty = Math.max(0,Number(qtyInput.value) || 0);
      const include = qty > 0;
      includeToggle.checked = include;
      setSelection(state.provider, rate.key, { qty, include });
      renderSummary();
      persistState();
    });

    includeToggle.addEventListener('change', () => {
      const include = includeToggle.checked;
      const currentQty = Math.max(0, Number(qtyInput.value) || 0);
      const needsUnit = qtyLocked && include && currentQty === 0;
      const qty = include ? (needsUnit ? 1 : currentQty || 1) : 0;
      qtyInput.value = qty;
      setSelection(state.provider, rate.key, { include, qty });
      renderSummary();
      persistState();
    });

    const unitHint = createElement('small', { style: 'color: var(--muted); display: block;' });
    unitHint.textContent = rate.type === 'per_km'
      ? 'per km'
      : rate.type === 'per_hour'
        ? 'per hour'
        : rate.type === 'per_unit'
          ? (rate.service==='Storage per day' ? 'per day' : rate.unitsPerHour ? 'per 15 min' : 'per unit')
          : rate.type === 'percent'
            ? 'percent of subtotal'
            : 'flat';

    const amountCell = createElement('div');
    amountCell.append(amountDisplay, unitHint);

    row.append(title, amountCell, qtyInput, includeToggle);
    if (rate.type === 'per_hour' || rate.unitsPerHour) {
      const controls=createElement('div',{className:'hour-controls'});
      const units=rate.unitsPerHour || 1;
      const detail=createElement('small');
      function updateDuration() {
        const qty=Number(qtyInput.value);
        detail.textContent=qty>0 ? (qty/units)+' hr · '+formatCurrency(rateSubtotal(currentSchedule(),rate,qty,price))
          : formatCurrency(rateSubtotal(currentSchedule(),rate,units/2,price))+' / 30 min';
      }
      controls.append(detail);
      updateDuration();
      qtyInput.addEventListener('input',updateDuration);
      includeToggle.addEventListener('change',updateDuration);
      for (const delta of [-0.5,0.5,1]) {
        const button=createElement('button',{type:'button',textContent:(delta<0?'− ':'+ ')+Math.abs(delta)+' hr'});
        button.setAttribute('aria-label',(delta<0?'Subtract':'Add')+' '+Math.abs(delta)+' hr for '+rate.label);
        button.onclick=()=>{
          const current=Number(qtyInput.value);
          qtyInput.value=rate.unitsPerHour ? Math.max(0,current+delta*units) : nextHourlyQuantity(current,delta);
          qtyInput.dispatchEvent(new Event('input',{bubbles:true}));
        };
        controls.append(button);
      }
      row.append(controls);
    }
    container.appendChild(row);
  });

  if (visibleCount === 0) {
    const empty = createElement('div', { className: 'rate-row' });
    empty.style.gridTemplateColumns = '1fr';
    empty.textContent = state.provider==='RCMP' && !rates.length ? 'Select a vehicle class above.' : 'No rate lines match your filters. Clear the search or toggle to see all options.';
    container.appendChild(empty);
  }

  if (statsEl) {
    const visibleText = visibleCount ? `${visibleCount} line items shown` : 'No lines visible';
    const selectedText = `${selectedCount} selected`;
    statsEl.textContent = `${visibleText} • ${selectedText}`;
  }
}

function rateSubtotal(provider,rate,qty,amount) {
  if (provider==='RCMP' && rate.type==='per_hour' && amount===rate.amount && Number.isInteger(qty*2)) {
    const cents=Math.floor(qty)*Math.round(amount*100)+(qty%1 ? Math.round(rate.half*100) : 0);
    return cents/100;
  }
  // Calculate half hours in cents, including odd-cent hourly rates.
  return provider==='ICBC' && rate.type==='per_hour' ?
    Math.round(qty*Math.round(amount*100))/100 : roundCurrency(qty*amount);
}

function calculateTotal(provider = state.provider, selection = state.selection) {
  const schedule=billingProvider(provider,selection[provider]);
  const providerRates = invoiceRates(provider,selection[provider]);
  let baseSubtotal = 0;
  let percentTotal = 0;
  const lines = [];
  const percentLines = [];

  providerRates.forEach((rate) => {
    const sel = selection[provider]?.[rate.key] || {};
    if (!sel.include) return;

    if (rate.type === 'percent') {
      percentLines.push({ rate, sel });
      return;
    }

    const qty = rate.type === 'flat' ? 1 : Number(sel.qty) || 0;
    const amount=unitPrice(rate,sel);
    const subtotal = rateSubtotal(schedule,rate,qty,amount);
    baseSubtotal += subtotal;
    lines.push({
      label: rate.label,
      qty: rate.type === 'flat' ? 1 : qty,
      amount,
      subtotal,
      type: rate.type,
    });
  });

  baseSubtotal = roundCurrency(baseSubtotal);

  percentLines.forEach(({ rate,sel }) => {
    const icbc=schedule==='ICBC';
    if (icbc && !(Number.isFinite(sel.base) && sel.base>0)) return;
    const subtotal = icbc ? icbcFuelCharge(sel.base) : roundCurrency(baseSubtotal * rate.amount);
    percentTotal += subtotal;
    lines.push({
      label: icbc ? 'Fuel surcharge on '+formatCurrency(sel.base) : rate.label,
      qty: 1,
      amount: rate.amount,
      subtotal,
      type: rate.type,
    });
  });

  // Manual amounts are final, outside percentage-based sheet calculations.
  for (const item of selection[provider]?.manualCharges?.items || []) {
    const line=manualCharge(item.label,String(item.amount));
    if (!line) continue;
    lines.push(line);
    baseSubtotal+=line.amount;
  }
  const total = roundCurrency(baseSubtotal + percentTotal);
  return { total, lines };
}

// Use the statement's own time and charge snapshots, including manual overrides.
function statementRows(times,lines) {
  const rows=[];
  for (const [name,duration] of times) {
    if (name==='Call received' || name==='Email received') continue;
    const scene=name.startsWith('Scene');
    const pattern=({Standby:/\bstandby\b/i,Recovery:/\brecovery\b/i,'Clean-up':/\bclean up\b/i})[name];
    const billed=pattern ? lines.filter(line=>['per_hour','per_unit'].includes(line.type) && pattern.test(line.label)) : [];
    const label=scene?'Scene (includes service timers)':name;
    if (!billed.length) {
      if (duration!=='00:00:00') rows.push([label,duration,'No separate time charge','']);
      continue;
    }
    for (const line of billed) {
      const unit=line.type==='per_hour'?'hr':line.label.includes('/ 15 min')?'× 15 min':'min';
      const quantity=Number(line.qty.toFixed(5))+' '+unit;
      const category=line.label.match(/^Cat (IV|I{1,3}) · /)?.[1];
      rows.push([category?label+' · Cat '+category:label,duration,quantity+(line.label.includes('/ winch')?' incl. winch':''),formatCurrency(line.subtotal)]);
    }
  }
  return rows;
}

function renderStatement(container,job,invoice,saved) {
  const details=invoice.details || job;
  const rows=statementRows(invoice.times || [],invoice.lines || []);
  container.replaceChildren();
  const add=(tag,textContent)=>container.appendChild(createElement(tag,{textContent}));
  add('strong',(saved?'Saved':'Draft')+' · Call '+(details.dispatchNumber || job.dispatchNumber || job.id));
  add('small',[details.vehicle,invoice.times?.[0]?.[1]].filter(Boolean).join(' · '));
  for (const [label,recorded,billed,amount] of rows) {
    const row=add('div',label+' · '+recorded);
    row.append(createElement('small',{textContent:amount?'Billed '+billed+' · '+amount:billed}));
  }
  if (!rows.length) add('div','No recorded service durations.');
  if (!saved && currentInterval(job)) add('small','Running timer excluded until the interval ends.');
  add('strong','Job total · '+formatCurrency(invoice.total));
}

function renderSummary() {
  renderShift();
  const { total, lines } = calculateTotal();
  showDraftReview(getInvoiceJob(),lines,total);
  const classLink=document.querySelector('#invoiceClass');
  if (classLink) {
    const label=rateClassLabel(getInvoiceJob());
    classLink.hidden=!label;
    classLink.textContent=label+' →';
  }
  const draftTotal = document.querySelector("#draftTotal");
  if (draftTotal) {
    draftTotal.textContent = ratesPending(getInvoiceJob()) ? 'On hold' : formatCurrency(total);
    const count=lines.length + (lines.length===1 ? ' item' : ' items');
    document.querySelector('#stepLines').textContent=count;
    document.querySelector('#draftCount').textContent='Draft · '+count;
    document.querySelector('#chargeTotal').textContent=draftTotal.textContent;
  }
  showBilling(getInvoiceJob(), lines);
  const statement=document.querySelector('#jobStatement');
  const job=getInvoiceJob();
  if (statement && job) {
    if (statement.dataset.job!==job.id) statement.open=false;
    statement.dataset.job=job.id;
    const end=job.events?.at(-1)?.at;
    renderStatement(statement.querySelector('.statement-body'),job,{times:callRows(job,end),lines,total},false);
  }
  const quick=document.querySelector('.scene-draft');
  if (quick && getInvoiceJob()?.status==='On scene') quick.replaceWith(sceneDraft(getInvoiceJob()));
  const containers = document.querySelectorAll('.summary-panel');
  containers.forEach((container) => {
    container.innerHTML = '';

    if (!lines.length) {
      container.textContent = ratesPending(getInvoiceJob()) ? pendingRateMessage() : 'No charges selected';
      return;
    }

    lines.forEach((line) => {
      const row = createElement('div', { className: 'summary-line' });
      const description=createElement('span',{textContent:line.label});
      if (!['flat','percent'].includes(line.type)) {
        const unit=line.type==='per_hour'?' hr':line.type==='per_km'?' km':'';
        description.append(createElement('small',{textContent:
          Number(line.qty.toFixed(6))+unit+' × '+formatCurrency(line.amount)}));
      }
      row.append(description,createElement('strong',{textContent:formatCurrency(line.subtotal)}));
      container.appendChild(row);
    });

    const totalRow = createElement('div', { className: 'total' });
    totalRow.append(createElement('span',{textContent:'Total · CAD'}),createElement('strong',{textContent:formatCurrency(total)}));
    container.appendChild(totalRow);
  });
}

function driverQueue(jobs) {
  const ordered = [...jobs].sort((a,b)=>b.received-a.received);
  const active = ordered.filter(j=>callGroup(j)==='Active');
  const completed = ordered.filter(j=>callGroup(j)==='Completed');
  const running = active.filter(j=>currentInterval(j))
    .sort((a,b)=>currentInterval(b).at-currentInterval(a).at);
  const started=active.find(j=>['En route','On scene','Vehicle picked up'].includes(j.status));
  return {ordered, active, completed, focus:running[0] || started || active[0] || completed.find(j=>!ratesPending(j)) || completed[0]};
}

function preferredCall(jobs) {
  const {focus,ordered}=driverQueue(jobs);
  return focus || ordered[0];
}

// Automatically select only an active assignment. Explicit history/Shift
// links may still open a completed job for intentional review.
function preferredActiveCall(jobs) {
  const {active,focus}=driverQueue(jobs);
  return active.length ? focus : undefined;
}
function operatorInitialCall(jobs,explicitId,rememberedId) {
  if (explicitId) return jobs.find(job=>job.id===explicitId)?.id || null;
  const remembered=jobs.find(job=>job.id===rememberedId && callGroup(job)==='Active');
  return remembered?.id || preferredActiveCall(jobs)?.id || null;
}

function followIncomingCall() {
  if (!document.querySelector('#clock') || !['','#call'].includes(location.hash) ||
      new URLSearchParams(location.search).has('call') || (document.querySelector('#switchCall')?.open && state.invoiceJobId) ||
      document.activeElement?.matches('input,textarea,select') || document.querySelector('#record details[open]')) return false;
  const current=getInvoiceJob();
  const next=preferredActiveCall(state.jobs);
  if (!next || next.id===state.invoiceJobId || (current && callGroup(current)==='Active' && current.events?.length)) return false;
  selectCall(next.id);
  return true;
}

function callGroup(job) {
  if (!job) return '';
  if (job.manualBilledReceipt || ['Invoiced','Paid'].includes(job.invoiceStatus)) return 'Invoiced';
  if (job.status==='Delivered' || job.status==='Completed' || (job.status==='Historical' && job.revenue)) return 'Completed';
  if (job.dispatchChange?.decision==='released') return 'Released';
  return job.status==='Historical' ? 'Imported' : 'Active';
}

function callBadge(job) {
  const group = callGroup(job);
  let text = group;
  if (group==='Active') text = currentInterval(job)?.phase || (job.events?.length ? 'Stopped' : 'Received');
  if (group==='Active' && job.dispatchChange && !job.dispatchChange.decision) text=job.dispatchChange.kind;
  if (group==='Completed') text = job.revenue ? 'Draft saved' : 'To bill';
  if (group==='Invoiced') text = job.invoiceStatus;
  return createElement('b',{className:'stage '+group,textContent:text});
}

// Review Gmail-linked imports independently of the work and billing lifecycle.
// Only message references are stored; reviewing never changes dispatch or charges.
function importReviewKey(job) {
  const ids=[...new Set([job.originalMessageId,job.messageId,...(job.mailIds || [])].filter(id=>typeof id==='string' && id))].sort();
  if (!ids.length) return '';
  return JSON.stringify([ids,job.mailAt || 0,job.dispatchNumber || job.id,job.provider || '']);
}

function importReviewRows(jobs,mode='pending',query='') {
  const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return jobs.flatMap(job=>{
    const key=importReviewKey(job);
    if (!key) return [];
    const reviewed=job.importReview?.key===key;
    const missing=[];
    if (String(job.id).startsWith('TEMP-') && !job.dispatchNumber) missing.push('Call number');
    if (!job.provider || job.provider==='Unassigned') missing.push('Provider');
    if (!String(job.location || '').trim()) missing.push('Pickup');
    if (!String(job.vehicle || '').trim()) missing.push('Vehicle');
    const hasInvoice=!!(job.invoiceEvidence || job.revenue || job.invoiceSent || job.payment?.invoiceNumber || ['Paid','Invoiced'].includes(job.invoiceStatus));
    if (mode==='pending' && reviewed || mode==='missing' && !missing.length || mode==='reviewed' && !reviewed || mode==='invoiceMissing' && hasInvoice || mode==='invoiceLinked' && !hasInvoice) return [];
    const haystack=[job.id,job.dispatchNumber,job.jobNumber,job.provider,job.location,job.destination,job.vehicle,job.customer,job.payment?.invoiceNumber,job.invoiceEvidence?.number].filter(Boolean).join(' ').toLowerCase();
    if (!terms.every(term=>haystack.includes(term.replace(/^#/,'')))) return [];
    return [{job,key,reviewed,missing}];
  }).sort((a,b)=>(b.job.mailAt || b.job.received || 0)-(a.job.mailAt || a.job.received || 0) || String(a.job.id).localeCompare(String(b.job.id)));
}

function markImportReviewed(job,expected,at=Date.now()) {
  if (!expected || importReviewKey(job)!==expected || job.importReview?.key===expected) return false;
  job.importReview={key:expected,at};
  return true;
}

let importReviewLimit=20;
function renderImportReview() {
  const panel=document.querySelector('#importReview');
  const pending=importReviewRows(state.jobs).length;
  const total=importReviewRows(state.jobs,'all').length;
  const label=pending ? pending+' to review' : total ? 'All reviewed' : 'No imports yet';
  const shortcut=document.querySelector('#importReviewCount');
  if (shortcut) shortcut.textContent=label;
  if (!panel) return;
  panel.querySelector('summary span').textContent=label;
  if (!panel.open) return;
  const mode=panel.querySelector('select'),search=panel.querySelector('input[type=search]');
  const list=panel.querySelector('.import-list'),count=panel.querySelector('.import-count'),more=panel.querySelector('.import-more');
  const rows=importReviewRows(state.jobs,mode.value,search.value);
  count.textContent=rows.length+' matching calls · newest dispatch first';
  list.replaceChildren();
  if (!rows.length) list.textContent=mode.value==='pending' && !search.value ? 'No imported calls awaiting review.' : 'No matching imported calls.';
  for (const {job,key,reviewed,missing} of rows.slice(0,importReviewLimit)) {
    const card=createElement('article',{className:'import-row'});
    const heading=createElement('div',{className:'feed-heading'});
    heading.append(createElement('strong',{textContent:'#'+(job.dispatchNumber || job.id)+' · '+(job.provider || 'Unassigned')}),callBadge(job));
    card.append(heading,createElement('small',{textContent:[formatTimestamp(job.mailAt || job.received),reviewed?'Reviewed':'Needs review'].join(' · ')}),
      createElement('span',{textContent:'Pickup: '+(job.location || 'Not supplied')}));
    if (job.destination) card.append(createElement('span',{textContent:'Drop-off: '+job.destination}));
    if (job.vehicle) card.append(createElement('span',{textContent:job.vehicle}));
    if (job.jobNumber) card.append(createElement('small',{textContent:'Job #'+job.jobNumber}));
    const invoiceLabel=job.invoiceEvidence ? 'Prior Gmail invoice linked · '+formatCurrency(job.invoiceEvidence.total) : job.revenue ? (job.invoiceStatus || 'Draft')+' · '+formatCurrency(job.revenue.total) : job.payment?.invoiceNumber ? 'Invoice #'+job.payment.invoiceNumber+' · no saved charges' : ['Paid','Invoiced'].includes(job.invoiceStatus) ? job.invoiceStatus+' · check saved records' : 'No linked invoice';
    const invoiceNumber=job.payment?.invoiceNumber || job.invoiceEvidence?.number;
    card.append(createElement('small',{textContent:'Invoice: '+(invoiceNumber && !invoiceLabel.startsWith('Invoice #')?'#'+invoiceNumber+' · ':'')+invoiceLabel}));
    if (missing.length) card.append(createElement('small',{className:'import-missing',textContent:'Check: '+missing.join(', ')}));
    if (job.dispatchChange && !job.dispatchChange.decision) card.append(createElement('small',{className:'import-missing',textContent:'Dispatch change · confirm with dispatch'}));
    const actions=createElement('div',{className:'import-actions'});
    const open=createElement('a',{href:'operations.html?call='+encodeURIComponent(job.id)+'#call',textContent:'Open call →'});
    actions.append(open,createElement('a',{href:'operations.html?call='+encodeURIComponent(job.id)+'#invoice',textContent:'Review invoice →'}));
    if (!reviewed) {
      const mark=createElement('button',{type:'button',className:'secondary',textContent:'Mark reviewed',disabled:typeof account!=='undefined' && !!account.blocked});
      mark.onclick=()=>{
        const current=state.jobs.find(j=>j.id===job.id);
        if (!current || (typeof account!=='undefined' && account.blocked) || !markImportReviewed(current,key)) {
          renderImportReview();
          return;
        }
        persistState();
        renderImportReview();
      };
      actions.append(mark);
    }
    card.append(actions);
    list.append(card);
  }
  more.hidden=rows.length<=importReviewLimit;
  more.onclick=()=>{importReviewLimit+=20;renderImportReview();};
}

let callFilter;
function renderJobSelect() {
  const feed = document.querySelector('#callFeed');
  if (!feed) return;
  const groups = ['Active','Completed','Invoiced','Imported'];
  if (state.jobs.some(j=>callGroup(j)==='Released')) groups.push('Released');
  if (document.querySelector('#calls')) groups.unshift('All');
  const current = getInvoiceJob();
  callFilter ||= groups[0]==='All' ? 'All' : current ? callGroup(current) : 'Active';
  const filters = document.querySelector('#callFilters');
  const rawQuery = document.querySelector('#findCall')?.value.trim().toLowerCase() || '';
  const query = dispatchLookupNumber(rawQuery) || rawQuery;
  filters.hidden = Boolean(query);
  filters.replaceChildren();
  feed.replaceChildren();
  for (const group of groups) {
    const count = group==='All' ? state.jobs.length : state.jobs.filter(job=>callGroup(job)===group).length;
    const button = createElement('button',{className:'secondary',textContent:group+' ('+count+')'});
    button.setAttribute('aria-pressed',String(group===callFilter));
    button.disabled=!count;
    button.onclick = ()=>{
      callFilter=group;
      const first=state.jobs.find(j=>callGroup(j)===group);
      if (first && callGroup(getInvoiceJob())!==group) {
        selectCall(first.id);
        renderInvoice();
      }
      renderJobSelect();
    };
    filters.append(button);
  }
  const jobs = state.jobs.filter(job=>query
    ? [job.id,job.dispatchNumber,job.jobNumber,job.payment?.invoiceNumber,job.invoiceEvidence?.number,job.reference,job.rfid,job.badgeNumber,job.fileNumber,job.customer,job.phone,job.location,job.destination,job.vehicle,job.vin,job.provider]
      .some(field=>String(field ?? '').toLowerCase().includes(query))
    : callFilter==='All' || callGroup(job)===callFilter).sort((a,b)=>b.received-a.received);
  if (!jobs.length) feed.textContent = query ? 'No matching calls' : 'No '+callFilter.toLowerCase()+' calls';
  for (const job of jobs) {
    const row = createElement('button',{className:'secondary'});
    const heading = createElement('span',{className:'feed-heading'});
    heading.append(createElement('strong',{textContent:job.provider+' · #'+(job.dispatchNumber || job.id)}),callBadge(job));
    row.append(heading, createElement('span',{textContent:[job.customer,job.location || 'Pickup pending'].filter(Boolean).join(' · ')}),
      createElement('small',{textContent:[new Date(job.received).toLocaleString(),
        job.revenue && formatCurrency(job.revenue.total)].filter(Boolean).join(' · ')}));
    row.setAttribute('aria-pressed',String(job.id===state.invoiceJobId));
    row.onclick = ()=>{
      document.querySelector('#findCall').value = '';
      const lookup=document.querySelector('#lookupCall');
      if (lookup) lookup.hidden=true;
      if (callFilter!=='All') callFilter = callGroup(job);
      const picker = document.querySelector('#switchCall');
      if (picker) picker.open = false;
      if (picker) history.replaceState(null,'','?call='+encodeURIComponent(job.id)+'#call');
      selectCall(job.id);
      renderInvoice();
      persistState();
      renderJobSelect();
      (document.querySelector('#call') || document.querySelector('#openOperator')).scrollIntoView({block:'start'});
    };
    feed.append(row);
  }
  const link = document.querySelector('#openOperator');
  if (link && current) {
    link.hidden=false;
    link.href='operations.html?call='+encodeURIComponent(current.id);
    link.textContent='Open call '+current.id+' and invoice →';
  }
}

function renderJobs() {
  const job = getInvoiceJob();
  if (job && callFilter!=='All') callFilter=callGroup(job);
  renderJobSelect();
}

function selectCall(id) {
  if (state.invoiceJobId !== id) {
    state.rateGroup='All';
    state.rateFilter = '';
    state.showSelectedOnly = false;
    const search = document.querySelector('#rateSearch');
    if (search) search.value = '';
    const selected = document.querySelector('#filterSelected');
    if (selected) selected.checked = false;
  }
  state.invoiceJobId = id;
  if (document.querySelector('#clock')) {
    if (id && location.hash && location.hash!=='#call') sessionStorage.setItem(operatorKey('operatorCall'),id);
    else if (!id) sessionStorage.removeItem(operatorKey('operatorCall'));
  }
  const job = getInvoiceJob();
  if (job) {
    state.provider = job.provider;
    state.selection = job.draft ||= {};
    if (refreshArrivalBonus(job)) persistState();
  } else if (document.querySelector('#clock')) state.selection={};
  renderProviderOptions();
  renderRateTable();
  renderSummary();
}

function getInvoiceJob() {
  const job = state.jobs.find((j) => j.id === state.invoiceJobId);
  return job || (document.querySelector?.('#clock') ? null : state.jobs[0]) || null;
}

function renderInvoice() {
  document.dispatchEvent(new Event('callchange'));
  drawClock();
  showRecord(getInvoiceJob());
  showBilling(getInvoiceJob(), calculateTotal().lines);
  const job = getInvoiceJob();
  if (job && !state.invoiceJobId) state.invoiceJobId = job.id;

  if (job && state.provider !== job.provider) {
    state.provider = job.provider;
    renderProviderOptions();
    renderRateTable();
    renderSummary();
  }

  const invoiceDetails = document.querySelectorAll('.invoice-job');
  invoiceDetails.forEach((container) => {
    container.innerHTML = '';
    if (!job) {
      container.textContent = 'Select or create a job to attach charges.';
      return;
    }

    const header = createElement('div', { className: 'job-card-header' });
    header.append(
      createElement('strong', { textContent: (job.dispatchNumber || job.id) }),
      createElement('span', { className: 'badge', textContent: job.invoiceStatus || 'Draft' }),
    );

    const savedCall = job.revenue?.details || job;
    const details = createElement('div', { className: 'job-meta' });
    details.append(
      createElement('div', { textContent: `${savedCall.customer} · ${job.provider}` }),
      createElement('div', { className: 'muted', textContent: [savedCall.location, callDetails(savedCall)].filter(Boolean).join(' · ') }),
    );

    const revenueRow = createElement('div', { className: 'summary-line' });
    revenueRow.append(
      createElement('span', { textContent: 'Attached charges' }),
      createElement('strong', { textContent: job.revenue ? formatCurrency(job.revenue.total) : 'None yet' }),
    );

    container.append(header, details, revenueRow);
    if (job.revenue) {
      const statement=createElement('div',{className:'statement-body'});
      renderStatement(statement,job,job.revenue,true);
      container.append(statement);
    }
    for (const line of job.revenue?.lines || []) {
      container.append(createElement('div', {textContent: line.label + ' × ' + Number(line.qty.toFixed(6)) + ' · ' + formatCurrency(line.subtotal)}));
    }
  });


}

function renderSnapshot() {
  renderImportReview();
  if (typeof account !== "undefined") account.refreshDispatch?.();
  if (document.querySelector('#timeclock')) document.dispatchEvent(new Event('shiftchange'));
  if (typeof renderStatistics==="function") renderStatistics();
  renderShift();
  if (typeof renderDriverHome === "function") renderDriverHome();
  const containers = document.querySelectorAll('#snapshot');
  containers.forEach((container) => {
    container.innerHTML = '';
    const active = driverQueue(state.jobs).active.length;
    const delivered = state.jobs.filter((j) => j.status === 'Delivered').length;
    const invoiced = state.jobs.filter(j=>callGroup(j)==='Invoiced').length;
    const revenue = state.jobs.reduce((acc, job) => acc + (job.revenue?.total || 0), 0);

    const cards = [
      { label: 'Active jobs', value: active },
      { label: 'Delivered', value: delivered },
      { label: 'Invoiced', value: invoiced },
      { label: 'Projected revenue', value: formatCurrency(revenue) },
    ];

    cards.forEach((card) => {
      const item = createElement('div', { className: 'snapshot-item' });
      item.append(
        createElement('p', { className: 'muted', textContent: card.label }),
        createElement('strong', { className: 'snapshot-value', textContent: card.value }),
      );
      container.appendChild(item);
    });
  });
}

function renderDataEntryMeta() {
  const containers = document.querySelectorAll('.data-entry-meta');
  containers.forEach((container) => {
    container.innerHTML = '';

    const storageSizeKb = Math.round((JSON.stringify(state).length / 1024) * 10) / 10;
    const rows = [
      {
        label: 'Last synced',
        value: formatTimestamp(state.lastSavedAt),
        tag: 'Local + offline cache',
      },
      {
        label: 'Calls',
        value: `${state.jobs.length} calls`,
        tag: 'Shared across pages',
      },
      {
        label: 'Storage footprint',
        value: `${storageSizeKb} KB cached`,
        tag: 'Ready for offline',
      },
    ];

    rows.forEach((row) => {
      const stat = createElement('div', { className: 'data-stat' });
      stat.append(
        createElement('p', { className: 'muted', textContent: row.label }),
        createElement('strong', { textContent: row.value }),
        createElement('span', { className: 'pill muted-pill', textContent: row.tag }),
      );
      container.appendChild(stat);
    });
  });
}

function advanceJob(jobId, target) {
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job) return;
  if (callGroup(job)!=='Active' || !['En route','On scene','Vehicle picked up','Completed','Delivered'].includes(target)) return;
  if (['Vehicle picked up','Completed'].includes(target) && job.status!=='On scene') return;
  if (job.status==='Vehicle picked up' && target!=='Delivered') return;
  if (!job.events?.length) job.workStartedAt=Date.now();
  const next = target;
  job.status = next;
  if (next === 'On scene' || next === 'En route') recordPhase(job, next);
  if (next==='Vehicle picked up') recordPhase(job,next);
  if (completedCall(job)) {
    // A stopped service clock can precede final closeout.
    if (job.events?.at(-1)?.phase==='Stop') job.events.push({phase:'Stop',at:Math.floor(Date.now()/1000)*1000});
    else recordPhase(job,'Stop');
    job.shiftPending=true;
  }
  refreshAutoCharges(job);
  renderJobSelect();
  renderInvoice();
  renderRateTable();
  renderSummary();
  addActivity(`${job.id} moved to ${next}`);
  renderSnapshot();
  renderJobs();
}

function saveCallInvoice(job,{total,lines}) {
  if (job.manualBilledReceipt) return false;
  const providerUsed=job.provider;
  if (job.revenue) (job.previousInvoices ||= []).push({invoice:job.revenue,status:job.invoiceStatus,sent:job.invoiceSent,at:Date.now()});
  job.invoiceStatus = 'Draft';
  if (job.status!=='Historical') job.shiftPending=true;
  delete job.invoiceSent;
  job.revenue = { events:(job.events || []).map(e=>({...e})), timeRevision:job.timeRevision || 0, total, lines, provider: providerUsed, times: callRows(job), milestones: serviceMilestones(job), details: invoiceDetailsFor(job) };
}

function attachChargesToJob() {
  const jobId = state.invoiceJobId;
  if (!jobId) return;
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job) return;
  if (job.id !== state.invoiceJobId || state.provider !== job.provider) return;
  if (job.manualBilledReceipt) return alert('Already billed. Keep the original invoice; review a formal correction separately.');
  if (job.invoiceEvidence) return alert('Prior invoice evidence is linked. Review it before creating a new invoice.');
  if (linkedInvoiceNumberUsed(job,state.jobs)) return alert('This invoice number is linked as prior evidence on another call. Verify the reference.');
  if (ratesPending(job)) return alert(pendingRateMessage(job));
  if (!completedCall(job)) return alert('Finish the call before saving an invoice.');
  if (job.status==='Historical' && !confirm('Confirm this historical job was completed and the selected rates apply on the service date.')) return;
  if (job.events?.length && job.events.at(-1).phase !== 'Stop')
    return alert('Stop the call clock and review time charges in Ticketing first.');
  const providerUsed = job.provider;
  refreshArrivalBonus(job);
  const { total, lines } = calculateTotal(providerUsed);
  if (!lines.length) return alert('Select charges first.');
  const invalid=lines.find(line=>line.type==='per_hour' && !Number.isInteger(line.qty*2));
  if (invalid) return alert('Adjust '+invalid.label+' in half-hour or whole-hour steps before saving.');
  if (lines.some(line=>!Number.isFinite(line.subtotal) || line.qty<=0 || line.subtotal<0))
    return alert('Review the amount and quantity of each charge.');
  if (job.provider==='BCAA' && lines.some(line=>line.type==='per_unit' && !Number.isInteger(line.qty)))
    return alert('Enter whole 15-minute BCAA blocks.');
  if (categoryMismatch(job)) return alert('Match hourly services to the ICBC vehicle category before saving.');
  const conflicts=billingConflicts(job,lines);
  if (conflicts.length && !confirm(conflicts.join('\n')+'\nSave these charges together?')) return;
  if (job.revenue && (job.invoiceSent || ['Paid','Invoiced'].includes(job.invoiceStatus)) &&
      !confirm('Already billed. Saving will create a replacement draft for the full amount. Verify prior payment and arrange any credit before sending again. Continue?')) return;
  if (job.revenue && !confirm('Replace attached charges for ' + (job.dispatchNumber || job.id) + ' and return to Draft?')) return;
  state.invoiceJobId = jobId;
  saveCallInvoice(job,{total,lines});
  addActivity(`${job.id} updated with ${formatCurrency(total)} from ${providerUsed}`);
  persistState();
  renderJobs();
  renderSnapshot();
  renderInvoice();
  if (job.shiftPending && document.querySelector('#clock')) location.hash='#shift';
}

function updateInvoiceStatus(status) {
  const job = getInvoiceJob();
  if (!job) return;
  if (!completedCall(job)) return alert('Complete the call first.');
  if (!job.revenue) return alert('Save the invoice before changing its status.');
  if (invoiceChanged(job, calculateTotal().lines)) return alert('Review changes in the operator invoice first.');
  job.invoiceStatus = status;
  addActivity(`${job.id} marked ${status.toLowerCase()}`);
  persistState();
  renderInvoice();
  renderJobs();
  renderSnapshot();
}

function exportCurrentJobCSV() {
  const job = getInvoiceJob();
  if (!job) return;

  if (!job.revenue) return;
  const revenue = job.revenue;
  const lines = revenue.lines?.length
    ? revenue.lines
    : [{ label: 'No charges attached', qty: 0, amount: 0, subtotal: 0, type: 'flat' }];

  const details = revenue.details || job;
  const rows = [
    ['Job ID', job.id],
    ['Customer', details.customer],
    ['Provider', details.provider],
    ['Location', details.location],
    ...Object.entries(callFields).filter(([key]) => !['customer','location','eta','notes'].includes(key)).map(([key,label]) => [label, details[key] || '']),
    ...(revenue.times || []).slice(0,1),
    ['Job statement','Recorded (hh:mm:ss)','Billed','Amount (CAD)'],
    ...statementRows(revenue.times || [],lines),
    [],
    ...(revenue.milestones || []),
    ['ETA', details.eta],
    ['Notes', details.notes || ''],
    ['Invoice status', job.invoiceStatus || 'Draft'],
    [],
    ['Line item', 'Qty', 'Unit price', 'Subtotal'],
    ...lines.map((line) => [
      line.label,
      line.qty ?? 1,
      line.type === 'percent'
        ? `${Math.round((line.amount || 0) * 10000) / 100}%`
        : formatCurrency(line.amount || 0),
      formatCurrency(line.subtotal || 0),
    ]),
    ['Total', '', '', formatCurrency(revenue.total || 0)],
  ];

  const csv = rows.map((row) => row.map(escapeCsv).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${job.id || 'job'}-job-statement.csv`;
  anchor.click();
  URL.revokeObjectURL(url);

  addActivity(`${job.id} exported to CSV`);
}

function showCallScreen(scroll=false) {
  const steps=document.querySelector('.steps');
  if (!steps) return;
  const links=[...steps.querySelectorAll('a')];
  const screenHash=['#accounting','#shift-clock','#past-invoices'].includes(location.hash)?'#shift':location.hash;
  const current=links.find(link=>link.hash===screenHash && !link.hidden &&
    (getInvoiceJob() || link.hash==='#shift')) || links[0];
  steps.parentElement.dataset.screen=current.hash.slice(1);
  if (current.hash==='#shift') {
    const shift=document.querySelector('#shift');
    if (shift) {
      const view=location.hash.slice(1);
      shift.dataset.view=view;
      for (const link of shift.querySelectorAll('.shift-nav a')) {
        if (link.hash===location.hash) link.setAttribute('aria-current','page');
        else link.removeAttribute('aria-current');
      }
      if (view==='past-invoices') showAuditHistory();
    }
  }
  if (location.hash==='#imports') {
    const imports=document.querySelector('#importReview');
    if (imports) { imports.open=true;renderImportReview();if (scroll) imports.scrollIntoView({block:'start'}); }
  }
  if (current.hash!=='#call' && state.invoiceJobId) sessionStorage.setItem(operatorKey('operatorCall'),state.invoiceJobId);
  for (const link of links) {
    if (link===current) link.setAttribute('aria-current','step');
    else link.removeAttribute('aria-current');
  }
  if (scroll && location.hash!=='#imports') {
    steps.scrollIntoView({block:'start'});
    if (current.hash==='#photos' && sessionStorage.getItem(operatorKey('focusOdometer'))) {
      sessionStorage.removeItem(operatorKey('focusOdometer'));
      document.querySelector('[data-slot="odometer"]')?.scrollIntoView({block:'center'});
    }
  }
}

function wireControls() {
  const imports=document.querySelector('#importReview');
  if (imports) {
    imports.ontoggle=()=>renderImportReview();
    const reset=()=>{importReviewLimit=20;renderImportReview();};
    imports.querySelector('select').onchange=reset;
    imports.querySelector('input[type=search]').oninput=reset;
  }
  document.querySelector('#findCall')?.addEventListener('input', renderJobSelect);
  const steps = document.querySelector('.steps');
  if (steps) {
    window.addEventListener('hashchange',()=>showCallScreen(true));
    showCallScreen(true);
  }
  if (steps) {
    wireDraftBilling();
    const jump=(target)=>{
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'start'});
    };
    document.querySelector('#jumpRates').onclick=()=>jump(document.querySelector('#serviceHeading'));
    document.querySelector('#jumpManual').onclick=()=>{
      const manual=document.querySelector('#manualCharges');
      manual.open=true;
      jump(manual.querySelector('summary'));
    };
  }
  const resetRatesBtn = document.querySelector('#resetRates');
  if (resetRatesBtn) {
    resetRatesBtn.addEventListener('click', () => {
      state.rates = cloneRates(defaultRates);
      state.selection[state.provider] = {};
      const job=getInvoiceJob();
      if (job) job.billingMode="manual";
      persistState();
      renderRateTable();
      renderSummary();
    });
  }

  const clearSelectionBtn = document.querySelector('#clearSelection');
  if (clearSelectionBtn) {
    clearSelectionBtn.addEventListener('click', () => {
      if (!confirm('Clear charges for ' + state.invoiceJobId + ' and switch to manual billing? Vehicle class and saved invoices stay unchanged.')) return;
      const draft=state.selection[state.provider] || {};
      const retained={};
      if (draft.accident?.enabled) retained.accident=draft.accident;
      if (draft.rcmpClass) retained.rcmpClass=draft.rcmpClass;
      if (currentSchedule()==='ICBC') retained.timeClass={category:icbcTimeCategory(draft)};
      state.selection[state.provider]=retained;
      const job=getInvoiceJob();
      if (job) job.billingMode='manual';
      resetRateView(job);
    });
  }

  const rateSearch = document.querySelector('#rateSearch');
  if (rateSearch) {
    rateSearch.value = state.rateFilter;
    rateSearch.addEventListener('input', () => {
      state.rateGroup='All';
      state.rateFilter = rateSearch.value;
      renderRateTable();
      persistState();
    });
  }

  const selectedToggle = document.querySelector('#filterSelected');
  if (selectedToggle) {
    selectedToggle.checked = state.showSelectedOnly;
    selectedToggle.addEventListener('change', () => {
      state.rateGroup='All';
      state.showSelectedOnly = selectedToggle.checked;
      renderRateTable();
      persistState();
    });
  }

  const recalcBtns = document.querySelectorAll('.recalculate');
  recalcBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      renderSummary();
    });
  });

  const attachBtns = document.querySelectorAll('.attach-to-job');
  attachBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      attachChargesToJob();
    });
  });

  const logButtons = document.querySelectorAll('.log-activity');
  logButtons.forEach((button) => {
    button.addEventListener('click', () => {
      addActivity('Security check performed via Synaptics Systems stack');
      renderJobs();
    });
  });

  const invoiceStatusButtons = document.querySelectorAll('.mark-invoiced, .mark-paid');
  invoiceStatusButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const status = btn.classList.contains('mark-paid') ? 'Paid' : 'Invoiced';
      updateInvoiceStatus(status);
    });
  });

  const exportButtons = document.querySelectorAll('.export-csv');
  exportButtons.forEach((btn) => {
    btn.addEventListener('click', exportCurrentJobCSV);
  });

  const customItemForm = document.querySelector('#customItemForm');
  if (customItemForm) {
    const lockedNote = createElement('p', {
      className: 'muted locked-note',
      textContent: 'Rates are locked to the approved sheet and cannot be edited or extended.',
    });
    const wrapper = customItemForm.closest('.custom-add');
    if (wrapper) {
      wrapper.innerHTML = '';
      wrapper.appendChild(lockedNote);
    } else {
      customItemForm.replaceWith(lockedNote);
    }
  }
}

function hydrateState() {
  const stored = loadState();
  if (stored) {
    state.provider = stored.provider || state.provider;
    // Always load the current schedule. Attached invoices retain their original lines.
    state.selection = stored.sheetVersion === 202611 ? stored.selection || {} : {};
    state.rateFilter = stored.rateFilter || state.rateFilter;
    state.showSelectedOnly = stored.showSelectedOnly || state.showSelectedOnly;
    state.jobs = stored.jobs || [];
    for (const job of state.jobs) {
      if (["Awaiting dispatch", "Dispatched"].includes(job.status)) job.status = "Received";
    }
    state.invoiceJobId = stored.invoiceJobId || state.jobs[0]?.id || state.invoiceJobId;
    state.fleet = stored.fleet || [];
    for (const truck of state.fleet) {
      if (truck.status === "dispatched") truck.status = "in_use";
    }
    state.activity = stored.activity || [];
    state.lastSavedAt = stored.lastSavedAt || state.lastSavedAt;
    return;
  }

  state.jobs = [];
  state.invoiceJobId = null;
  state.lastSavedAt = state.lastSavedAt || new Date().toISOString();
}

function init() {
  if (!account.user) hydrateState();
  const onCalls=document.querySelector('#clock');
  const requested=new URLSearchParams(location.search).get('call');
  const remembered=onCalls && location.hash && location.hash!=='#call' && sessionStorage.getItem(operatorKey('operatorCall'));
  if (onCalls) state.invoiceJobId=operatorInitialCall(state.jobs,requested,remembered);
  else if (requested && state.jobs.some(j=>j.id===requested)) state.invoiceJobId=requested;
  selectCall(state.invoiceJobId);

  if (document.querySelector('#clock, #heroTime')) setInterval(tick, 1000);
  if (!state.activity.length) addActivity('System ready with Synaptics Systems hardening');
  renderProviderOptions();
  renderRateTable();
  renderSummary();
  renderDataEntryMeta();
  renderJobSelect();
  renderInvoice();
  renderSnapshot();
  renderJobs();
  wireControls();
  if (['#shift','#call','#photos','#invoice','#billing','#calls','#mail'].includes(location.hash))
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

function pendingShiftInvoice(j) {
  return j.shiftPending && completedCall(j) && !j.manualBilledReceipt && !j.invoiceSent && !['Paid','Invoiced'].includes(j.invoiceStatus);
}
function shiftOnHold(job) {
  // Calls closed before the sheet was available have no priced draft yet.
  return ratesPending(job) || categoryMismatch(job) || (['ICBC','RCMP'].includes(job.provider) && !job.revenue &&
    !calculateTotal(job.provider,job.draft || {}).lines.length);
}
function shiftRows(jobs) {
  return jobs.filter(j=>pendingShiftInvoice(j) && !shiftOnHold(j)).map(job=>{
    const {lines,total}=calculateTotal(job.provider,job.draft || {});
    const to=invoiceRecipient(job);
    const problem=job.invoiceEvidence ? 'Prior invoice linked · review evidence' : linkedInvoiceNumberUsed(job,jobs) ? 'Invoice number linked to another call' : job.shiftSending ? 'Check Gmail Sent before retrying' :
      !job.revenue || !lines.length || invoiceChanged(job,lines) || total!==job.revenue.total ? 'Review and save invoice' :
      job.events?.length && job.events.at(-1).phase!=='Stop' ? 'Finish timing' :
      !to || !(job.originalMessageId || job.mailIds?.[0] || job.messageId) ? 'Original email missing' : '';
    return {job,lines,total,to,problem};
  });
}

// Home counts distinct calls. Shift provides each applicable review action,
// even for unresolved sends outside the current billing batch.
function jobsForReview(jobs) {
  return jobs.filter(j=>j.photoSending || j.shiftSending ||
    (callGroup(j)==='Completed' && !j.invoiceSent && !j.invoiceEvidence));
}

function reviewActions(job) {
  const actions=[];
  if (job.photoSending) actions.push(['photos','Verify photo delivery']);
  if (job.shiftSending) actions.push(['invoice','Verify invoice delivery']);
  else if (callGroup(job)==='Completed' && !job.invoiceSent && !job.invoiceEvidence)
    actions.push(job.revenue?['invoice','Review invoice']:['billing','Review charges']);
  return actions;
}

function renderShift() {
  const panel=document.querySelector('#shift');
  if (!panel) return;
  if (location.hash==='#past-invoices') showAuditHistory();
  const review=panel.querySelector('#deliveryReview');
  const outstanding=jobsForReview(state.jobs);
  review.hidden=!outstanding.length;
  review.replaceChildren(createElement('h3',{textContent:'Billing and delivery review'}));
  for (const job of outstanding) {
    const row=createElement('article');
    for (const [screen,label] of reviewActions(job)) row.append(createElement('a',{
      href:'operations.html?call='+encodeURIComponent(job.id)+'#'+screen,
      textContent:'#'+(job.dispatchNumber || job.id)+' · '+label+' →'}));
    review.append(row);
  }
  const rows=shiftRows(state.jobs);
  const list=panel.querySelector('.shift-items');
  const expanded=new Set([...list.querySelectorAll('details[open]')].map(el=>el.dataset.id));
  list.replaceChildren();
  const held=state.jobs.filter(j=>pendingShiftInvoice(j) && shiftOnHold(j));
  for (const job of held) {
    const row=createElement('article');
    const pending=ratesPending(job);
    row.append(createElement('a',{href:'operations.html?call='+encodeURIComponent(job.id)+(pending?'#call':'#billing'),
      textContent:job.provider+' · #'+(job.dispatchNumber || job.id)+(pending?' · Confirm call number →':categoryMismatch(job)?' · Review ICBC category →':' · On hold · Add charges →')}));
    list.append(row);
  }
  for (const {job,lines,total,to,problem} of rows) {
    const row=createElement('article');
    row.append(createElement('a',{textContent:job.provider+' · #'+(job.dispatchNumber || job.id)+' →',href:'operations.html?call='+encodeURIComponent(job.id)+'#invoice'}),
      createElement('small',{textContent:to || 'No verified sender'}));
    const details=createElement('details',{open:expanded.has(job.id)});
    details.dataset.id=job.id;
    details.append(createElement('summary',{textContent:'Items, photos & payment'}));
    for (const line of lines) {
      const item=createElement('div',{className:'summary-line'});
      item.append(createElement('span',{textContent:line.label+' × '+Number(line.qty.toFixed(6))}),
        createElement('strong',{textContent:formatCurrency(line.subtotal)}));
      details.append(item);
    }
    const reference=createElement('small',{className:'shift-reference',textContent:tonksInvoice(job) || 'Add Tonks invoice number'});
    reference.dataset.call=job.id;
    row.append(createElement('strong',{textContent:formatCurrency(total)+' · '+(problem || 'Saved · not sent')}),reference);
    if (canMarkAlreadyBilled(job,state.jobs)) {
      const already=createElement('button',{className:'clear-call-control already-billed',type:'button',
        textContent:'Clear call',disabled:!account.user || account.blocked || invoiceSending});
      const hint=createElement('small',{className:'clear-call-hint',id:'clear-call-'+encodeURIComponent(job.id),
        textContent:'Already billed? Remove from pending, keep in History.'});
      already.setAttribute('aria-describedby',hint.id);
      already.onclick=()=>clearAlreadyBilled(job,panel.querySelector('#shiftResult'));
      row.append(already,hint);
    }
    if (job.shiftSending && !invoiceSending) {
      const retry=createElement('button',{textContent:'I checked Gmail Sent · Allow retry'});
      retry.onclick=()=>{
        if (!confirm('Confirm invoice '+(job.dispatchNumber || job.id)+' was NOT sent. If already sent, mark it invoiced in History instead.')) return;
        delete job.shiftSending;
        persistState();
        renderShift();
        renderInvoice();
      };
      row.append(retry);
    }
    const dispatch=createElement('a',{href:'operations.html?call='+encodeURIComponent(job.id)+'#photos',
      textContent:job.photoSending?'Check Gmail Sent · Photo delivery uncertain →':'Review dispatch photos →'});
    const photoLink=createElement('small');
    photoLink.append(dispatch);
    details.append(photoLink,paymentEditor(job));
    row.append(details);
    list.append(row);
  }
  const {active,focus}=driverQueue(state.jobs);
  const next=active.length ? focus : null;
  const upcoming=document.querySelector('#upcomingCall');
  const waiting=next?.id===state.invoiceJobId ? active.find(call=>call.id!==state.invoiceJobId) : next;
  if (upcoming) {
    upcoming.hidden=!waiting;
    if (waiting) {
      upcoming.href='operations.html?call='+encodeURIComponent(waiting.id)+'#call';
      upcoming.textContent='Next call · '+waiting.provider+' #'+waiting.id+' →';
    }
  }
  const link=panel.querySelector('#nextCall');
  link.hidden=!next;
  if (next) {
    link.textContent='Next active call · '+next.provider+' #'+next.id+' →';
    link.href='operations.html?call='+encodeURIComponent(next.id)+'#call';
  }
  const ready=rows.filter(r=>!r.problem);
  renderPaymentSummary(rows);
  const pending=rows.length+held.length;
  const amount=formatCurrency(roundCurrency(ready.reduce((sum,r)=>sum+r.total,0)));
  const summary=panel.querySelector('.shift-total');
  summary.replaceChildren(createElement('strong',{textContent:pending?amount:outstanding.length?'Review outstanding items':'All caught up'}),
    createElement('span',{textContent:pending?ready.length+' of '+pending+' invoices ready':'No pending invoices'}));
  const issue=panel.querySelector('#firstIssue');
  const blocked=rows.find(r=>r.problem);
  const target=blocked?.job || held[0];
  issue.hidden=!target;
  if (target) {
    const screen=ratesPending(target)?'call':target.revenue?'invoice':'billing';
    issue.href='operations.html?call='+encodeURIComponent(target.id)+'#'+screen;
    issue.textContent='Review #'+(target.dispatchNumber || target.id)+' · '+(blocked?.problem || 'Check charges')+' →';
  }
  const finish=panel.querySelector('#sendShift');
  finish.hidden=!rows.length;
  finish.disabled=!account.user || invoiceSending || !ready.length || ready.length!==rows.length;
  finish.textContent=finish.disabled?'Review and send invoices':'Review and send '+ready.length+' invoice'+(ready.length===1?'':'s');
  finish.onclick=()=>finishShift(panel.querySelector('#shiftResult'));
}

function paymentSummary(rows) {
  const groups=new Map();
  const invoices=new Map();
  const duplicates=new Set();
  for (const {job,total,problem} of rows) {
    const number=job.payment?.invoiceNumber?.trim().toUpperCase();
    if (number) {
      if (invoices.has(number)) {
        duplicates.add(invoices.get(number));
        duplicates.add(job.id);
      }
      invoices.set(number,job.id);
    }
    if (problem) continue;
    const method=job.payment?.type;
    const key=['Cash','Visa','Mastercard'].includes(method) ? method : 'Unspecified';
    const group=groups.get(key) || {count:0,cents:0};
    group.count++;
    group.cents+=Math.round(total*100);
    groups.set(key,group);
  }
  return {groups,duplicates};
}

function renderPaymentSummary(rows) {
  const panel=document.querySelector('#payment-summary');
  if (!panel) return;
  const {groups,duplicates}=paymentSummary(rows || shiftRows(state.jobs));
  panel.replaceChildren();
  if (groups.size) {
    panel.append(createElement('strong',{textContent:'Ready invoices by payment type'}));
    for (const [method,{count,cents}] of groups) {
      const line=createElement('div',{className:'summary-line'});
      line.append(createElement('span',{textContent:method+' · '+count+(count===1?' call':' calls')}),
        createElement('strong',{textContent:formatCurrency(cents/100)}));
      panel.append(line);
    }
    panel.append(createElement('small',{textContent:'Full invoice amounts in CAD. Verify collections against your receipts.'}));
  }
  if (duplicates.size) panel.append(createElement('p',{className:'shift-total',
    textContent:'Check repeated Tonks invoice numbers on calls #'+[...duplicates].join(', #')+'.'}));
}

function unitPrice(rate,selection) {
  const value=selection?.overridePrice;
  return Number.isFinite(value) && value>=0 ? value : rate.amount;
}

function editUnitPrice(rate) {
  const job=getInvoiceJob();
  if (!job) return;
  const line=getSelection(job.provider,rate.key);
  const price=unitPrice(rate,line);
  const raw=prompt(rate.label+' · Unit price in CAD for call '+job.id+'. Leave blank to restore '+formatCurrency(rate.amount)+'.',price.toFixed(2));
  if (raw===null) return;
  if (raw.trim() && !/^\d{1,7}(\.\d{1,2})?$/.test(raw.trim())) return alert('Enter a nonnegative price with up to two decimal places.');
  const value=raw.trim()?Number(raw):rate.amount;
  if (value===price) return;
  if (!line.include && !confirm('Add '+rate.label+' at '+formatCurrency(value)+' for one unit?')) return;
  const reason=prompt('Reason for the price change (internal record)');
  if (!reason?.trim()) return;
  (job.corrections ||= []).push({at:Date.now(),label:rate.label+' · '+reason.trim(),before:formatCurrency(price),after:formatCurrency(value)});
  setSelection(job.provider,rate.key,{overridePrice:value===rate.amount?null:value,include:true,qty:line.include?line.qty:1});
  showTimeEditor(job);
  renderRateTable();
  renderSummary();
}

function wireDraftBilling() {
  for (const name of ['billingMode','billingKm','winchConfirmed']) {
    const input=document.getElementById(name);
    input.onchange=()=>{
      const job=getInvoiceJob();
      if (!job || job.status==='Historical') return;
      if (!input.checkValidity()) {
        input.reportValidity();
        input.value=job[name] ?? '';
        return;
      }
      if (name==='billingMode' && input.value!=='manual') {
        for (const [key,item] of Object.entries(job.draft[job.provider] || {}))
          if (item.frozen) delete job.draft[job.provider][key];
      }
      if (name==='billingMode' && input.value==='manual') {
        for (const item of Object.values(job.draft[job.provider] || {})) {
          item.frozen=!!item.automatic;
          item.automatic=false;
          item.fromClock=false;
        }
      }
      job[name]=input.type==='checkbox'?input.checked:input.type==='number'?(input.value===''?null:input.valueAsNumber):input.value;
      refreshAutoCharges(job);
      persistState();
      renderRateTable();
      renderSummary();
    };
  }
}

function showDraftReview(job,lines,total) {
  const box=document.querySelector('#draftReview');
  if (!box || !job) return;
  showInvoiceAudit(job);
  const mode=billingMode(job);
  const select=document.querySelector('#billingMode');
  select.value=mode;
  select.disabled=job.status==='Historical';
  select.querySelector('[value="standard"]').disabled=!standardBilling[job.provider];
  document.querySelector('#distanceLabel').hidden=mode!=='standard' || !['Delivered','Vehicle picked up'].includes(job.status);
  document.querySelector('#winchLabel').hidden=mode==='manual' || job.provider!=='Sykes';
  document.querySelector('#winchConfirmed').checked=!!job.winchConfirmed;
  const km=document.querySelector('#billingKm');
  if (document.activeElement!==km) km.value=job.billingKm ?? '';
  const draft=job.draft?.[job.provider] || {};
  const {notes}=billingPlan(job);
  box.replaceChildren(createElement('strong',{textContent:'Draft · '+formatCurrency(total)}));
  const rates=invoiceRates(job.provider,draft);
  for (const rate of rates) {
    const item=draft[rate.key];
    if (!item || (!item.include && !(item.manual && mode!=='manual'))) continue;
    const row=createElement('div',{className:'draft-item'});
    const line=lines.find(l=>l.label===rate.label);
    const note=item.automatic?item.reason:item.fromClock?'Copied from timer':'Manual';
    row.append(createElement('span',{textContent:rate.label+' · '+(line?formatCurrency(line.subtotal):'Excluded')+' · '+note}));
    if (!item.automatic && mode!=='manual') {
      const reset=createElement('button',{type:'button',className:'secondary',textContent:'Reset'});
      reset.onclick=()=>{
        if (job!==getInvoiceJob() || !confirm('Remove the manual choice for '+rate.label+' and reapply eligible automatic charges?')) return;
        delete draft[rate.key];
        refreshAutoCharges(job);
        persistState();
        renderRateTable();
        renderSummary();
      };
      row.append(reset);
    }
    box.append(row);
  }
  notes.push(...billingConflicts(job,lines));
  const review=document.querySelector('#invoiceReview');
  const warnings=document.querySelector('#chargeWarnings');
  warnings.replaceChildren();
  review.replaceChildren();
  for (const text of new Set(notes)) {
    const p=createElement('p',{className:'billing-note',textContent:text});
    warnings.append(p);
    review.append(p.cloneNode(true));
  }
}

function billingConflicts(job,lines) {
  const draft=job.draft?.[job.provider] || {};
  const rates=invoiceRates(job.provider,draft);
  const notes=[];
  const selected=rates.filter(rate=>draft[rate.key]?.include);
  if (billingProvider(job.provider,draft)==='RCMP') {
    if (draft.rcmpClass?.band===4 && selected.some(rate=>rate.service==='Storage per day'))
      notes.push('Verify the motorcycle storage price against the original sheet.');
    if (job.status==='Delivered' && !selected.some(rate=>rate.service==='Hook up'))
      notes.push('No hook up charge selected. Confirm this is intentional.');
  }
  if (billingProvider(job.provider,draft)==='ICBC') {
    const tow=draft.icbcTow;
    if (job.status==='Delivered' && !tow?.include) notes.push('No ICBC tow selected. Verify the distance and rate period.');
    if (categoryMismatch(job)) notes.push('Match hourly services to the ICBC vehicle category before saving.');
    if (selected.filter(r=>r.label.startsWith('Storage')).length>1) notes.push('Check multiple storage lengths.');
    const fuel=selected.find(r=>r.type==='percent');
    if (fuel && draft[fuel.key].base>roundCurrency(lines.filter(l=>l.type!=='percent').reduce((sum,l)=>sum+l.subtotal,0)))
      notes.push('Fuel surcharge base exceeds selected charges. Check eligibility.');
  }
  if (selected.filter(rate=>isBaseRate(job.provider,rate)).length>1)
    notes.push('Multiple base services selected. Verify authorization.');
  if (job.provider==='BCAA' && selected.some(r=>r.key===bcaaArrivalBonusKey) && !bcaaArrivalBonus(job).eligible)
    notes.push('BO arrival bonus selected manually without verified arrival within 45 minutes. Confirm documented eligibility before saving.');
  if (!job.revenue && job.provider==='BCAA' && lines.some(l=>l.label===bcaaArrivalBonusKey && l.amount!==bcaaArrivalBonusAmount))
    notes.push('BO automatic arrival amount is '+formatCurrency(bcaaArrivalBonusAmount)+'. Verify any manually adjusted amount before saving.');
  if (job.provider==='BCAA' && selected.some(r=>r.key.startsWith('EZ ·')) && selected.some(r=>r.key.startsWith('TZ ·') && draft[r.key].qty>1))
    notes.push('Check tandem time beyond the first hour for overlap between TZ and EZ.');
  if (lines.filter(l=>l.type==='per_km').length>1) notes.push('Multiple mileage rates selected. Check for duplicate distance.');
  if (job.provider==='AXA') for (const kind of ['standby','recovery']) {
    if (rates.filter(r=>r.timer?.toLowerCase().endsWith(kind) && draft[r.key]?.include).length>1)
      notes.push('Multiple AXA '+kind+' classes selected. Check for duplicate time.');
  }
  return notes;
}

// Read-only operator review. Keep this output separate from the Gemini conversation.
function operatorReview(job) {
  const rows=[];
  const running=currentInterval(job);
  const times=measure(job,Math.floor(Date.now()/1000)*1000);
  const minutes=ms=>Number((ms/60000).toFixed(2));
  rows.push(['call',[
    running ? running.phase+' timer running' : job.status,
    'Standby '+minutes(times.standby)+' min · Recovery '+minutes(times.recovery)+' min',
    job.mailAt>job.received ? 'Check the latest dispatch in Call emails.' : ''
  ].filter(Boolean).join('\n')]);
  const locked=job.invoiceSent || ['Paid','Invoiced'].includes(job.invoiceStatus);
  const saved=job.revenue;
  const audit=saved ? auditInvoice(job) : null;
  if (locked) {
    const summary=[job.invoiceStatus==='Paid'?'Paid':'Already invoiced · Check before resending'];
    if (saved) summary.push('Saved '+formatCurrency(saved.total),...audit.issues);
    else summary.push('Saved invoice unavailable. Verify the original.');
    rows.push(['invoice',summary.join('\n')]);
    return rows;
  }
  if (ratesPending(job)) {
    rows.push(['billing',pendingRateMessage()]);
    return rows;
  }
  const draft=job.draft || {};
  const {lines,total}=calculateTotal(job.provider,draft);
  const {plan,notes}=billingPlan(job,times);
  const checks=billingConflicts(job,lines);
  if (completedCall(job) && lines.length && (!saved || invoiceChanged(job,lines))) {
    const draftAudit=auditInvoice({...job,revenue:{lines,total,timeRevision:job.timeRevision}});
    for (const issue of draftAudit.issues) checks.push(issue.replace('Saved ','Draft '));
  }
  if (billingProvider(job.provider,draft.RCMP)==='RCMP' && !Number.isInteger(draft.RCMP?.rcmpClass?.band))
    checks.push('Choose a GVW class or motorcycle before checking RCMP rates.');
  for (const rate of invoiceRates(job.provider,draft[job.provider])) {
    const suggested=plan[rate.key], actual=draft[job.provider]?.[rate.key];
    if (suggested && (!actual?.include || Number(actual.qty)!==suggested.qty))
      checks.push(rate.label+' · Suggested quantity '+Number(suggested.qty.toFixed(4))+' · '+suggested.reason);
  }
  rows.push(['billing',[lines.length ? lines.length+' items · '+formatCurrency(total)+' draft':'No charges selected',
    ...new Set([...checks,...notes,...(times.cleanup?[serviceEstimate(job,times,'Clean up')]:[]),...(times.standby?[standbyEstimate(job,times)]:[])])].join('\n')]);
  const invoice=[];
  if (job.shiftSending) invoice.push('Check Gmail Sent before retrying.');
  if (!job.payment?.invoiceNumber?.trim()) invoice.push('Tonks invoice number missing');
  if (!job.revenue) invoice.push('Invoice not saved');
  else if (invoiceChanged(job,lines) || total!==job.revenue.total) invoice.push('Draft differs from saved invoice');
  if (!(job.originalMessageId || job.mailIds?.[0] || job.messageId)) invoice.push('Original email missing');
  if (audit) invoice.push(...audit.issues,'Saved '+formatCurrency(saved.total));
  rows.push(['invoice',[...new Set(invoice)].join('\n')]);
  return rows;
}

function reviewPhotos(job,photos) {
  const slots={frontLeft:'front left',frontRight:'front right',rearLeft:'rear left',rearRight:'rear right',
    odometer:'odometer',vin:'VIN',keys:'keys'};
  const missing=[],unsent=[];
  for (const [slot,label] of Object.entries(slots)) {
    const photo=photos.find(item=>item.slot===slot);
    const sent=slot==='odometer'?job.odometerSent:job.photosSent?.[slot];
    if (!photo) missing.push(label);
    else if (sent?.version!==photo.version) unsent.push(label);
  }
  return [missing.length?'Missing · '+missing.join(', '):'All seven photos saved',
    job.photoSending?'Check Gmail Sent before retrying.':unsent.length?'Delivery unconfirmed · '+unsent.join(', '):''].filter(Boolean).join('\n');
}

// Stage checks use the same local records as the screen, never a model request.
function workflowHint(step,job,jobs,photos) {
  if (step==='shift') {
    const rows=shiftRows(jobs);
    const {duplicates}=paymentSummary(rows);
    const held=jobs.find(j=>pendingShiftInvoice(j) && shiftOnHold(j));
    const issue=rows.find(r=>r.problem || duplicates.has(r.job.id) || !r.job.payment?.invoiceNumber?.trim());
    if (issue) return {job:issue.job,text:issue.problem || (duplicates.has(issue.job.id)?
      'Check duplicate invoice number':'Add the Tonks invoice number')};
    if (held) return {job:held,text:'Billing on hold · Check rates and charges'};
    if (!rows.length) return null;
    return {text:'Check recipients and payment details for '+rows.length+' pending',job:rows[0].job};
  }
  if (!job) return null;
  if (step==='photos') {
    if (!photos || photos.id!==job.id) return null;
    const text=job.photoSending?'Check Gmail Sent before retrying':photos.error?'Retry loading photos':
      photos.missing?'Next photo · '+photos.missing:photos.remaining?photos.remaining+' awaiting dispatch email':'All seven photos sent';
    return {job,text};
  }
  if (step==='call') {
    const phase=currentInterval(job)?.phase || job.status;
    const text=!job.location && ['Received','En route'].includes(job.status)?'Confirm pickup with dispatch':
      job.mailAt>job.received?'Check revised instructions in Call emails':
      completedCall(job)?'Check recorded time and charges':
      phase==='En route'?'When parked at pickup, start service':
      phase==='Clean up'?'Clean-up running · Tap End clean-up to resume service':
      phase==='Standby'?'Standby running · Tap End standby to resume service':
      phase==='Recovery'?'Recovery running · Return to service when finished':
      phase==='On scene'?'Record standby and recovery separately':
      phase==='Vehicle picked up'?'Verify the drop-off before departure':
      'Confirm vehicle and pickup before starting';
    return {job,text};
  }
  const review=new Map(operatorReview(job));
  const charges=review.get('billing')?.split('\n');
  const text=step==='billing' && charges ? charges[1] || charges[0] :
    review.get('invoice')?.split('\n')[0] || charges?.[0];
  return text ? {job,text} : null;
}
