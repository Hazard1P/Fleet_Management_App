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

const baseFleet = [
  {
    id: 'TRK-21',
    type: 'Flatbed',
    operator: 'Sam Tonks',
    contact: '604-000-2100',
    status: 'in_use',
    location: 'Maple Ridge yard',
    compliance: ['CVSE', 'First aid', 'PPE'],
  },
  {
    id: 'TRK-14',
    type: 'Wrecker',
    operator: 'Jas Dhaliwal',
    contact: '604-000-1400',
    status: 'in_use',
    location: 'HWY 1 @ 232',
    compliance: ['CVSE', 'Fall protection'],
  },
  {
    id: 'TRK-7',
    type: 'Service',
    operator: 'Leah Campos',
    contact: '604-000-0700',
    status: 'in_yard',
    location: 'Pitt Meadows shop',
    compliance: ['CVSE', 'Spill kit'],
  },
  {
    id: 'TRK-3',
    type: 'Motorcycle deck',
    operator: 'Wei Zhang',
    contact: '604-000-0300',
    status: 'on_scene',
    location: 'Lougheed Hwy',
    compliance: ['CVSE', 'First aid'],
  },
];

const baseJobs = [];

function cloneRates(rates) {
  return JSON.parse(JSON.stringify(rates));
}

function updateFleetStatus(truckId, status) {
  const truck = state.fleet.find((t) => t.id === truckId);
  if (!truck) return;
  truck.status = status;
  addActivity(`${truck.id} marked ${status.replace('_', ' ')}`);
  persistState();
  renderFleet();
  renderSnapshot();
}

function removeFleet(truckId) {
  const truck = state.fleet.find((t) => t.id === truckId);
  if (!truck) return;
  state.fleet = state.fleet.filter((t) => t.id !== truckId);
  addActivity(`${truck.id} removed from roster`);
  persistState();
  renderFleet();
  renderSnapshot();
  if (editingTruckId === truckId) resetFleetForm();
}

function startFleetEdit(truck) {
  const form = document.querySelector('#addFleetForm');
  if (!form || !truck) return;
  editingTruckId = truck.id;
  form.dataset.mode = 'edit';
  form.querySelector('input[name="id"]').value = truck.id;
  form.querySelector('input[name="type"]').value = truck.type;
  form.querySelector('input[name="operator"]').value = truck.operator;
  form.querySelector('input[name="contact"]').value = truck.contact;
  form.querySelector('input[name="location"]').value = truck.location;
  form.querySelector('select[name="status"]').value = truck.status;
  form.querySelector('input[name="compliance"]').value = Array.isArray(truck.compliance)
    ? truck.compliance.join(', ')
    : truck.compliance || '';
  const modeLabel = form.querySelector('.fleet-form-mode');
  const submit = form.querySelector('button[type="submit"]');
  if (modeLabel) modeLabel.textContent = `Editing ${truck.id}`;
  if (submit) submit.textContent = 'Save changes';
}

function resetFleetForm() {
  const form = document.querySelector('#addFleetForm');
  if (!form) return;
  form.reset();
  form.dataset.mode = 'create';
  editingTruckId = null;
  const modeLabel = form.querySelector('.fleet-form-mode');
  const submit = form.querySelector('button[type="submit"]');
  if (modeLabel) modeLabel.textContent = 'Add truck and driver';
  if (submit) submit.textContent = 'Add to roster';
}

function clearRoster() {
  if (!state.fleet.length) return;
  state.fleet = [];
  addActivity('Roster cleared to start fresh');
  persistState();
  renderFleet();
  renderSnapshot();
  resetFleetForm();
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
      localStorage.setItem('fleetRoster:' + account.user.owner, JSON.stringify(state.fleet));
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
  state.selection[provider][key] = { ...current, fromClock:false, ...update };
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

function renderRateTable() {
  const guidance = document.querySelector('#guidance');
  if (guidance) guidance.textContent = ({
    BCAA: 'Schedule A · Nov 1, 2026 · Richmond incl. Sea Island. Enter only one-way km beyond 5. Cash calls use retail less 10% separately.',
    Sykes: 'Use curb weight. Enter km beyond 5. Start at Lansdowne Mall west of 5 Rd, otherwise the yard to the east.',
    PDG: 'Km start at Lansdowne. Enter only km beyond 3.',
    Assistenza: 'Km start at Lansdowne. Enter km beyond 3. MD 3001–6000 kg, HD over 6001 kg.',
    AXA: 'Km start at Lansdowne. Enter km beyond 5. MD 3001–6000 kg, HD over 6001 kg.',
  })[state.provider] || 'Verify distance and class before applying charges.';
  const container = document.querySelector('#rateTable');
  if (!container) return;
  container.innerHTML = '';

  const query = (state.rateFilter || '').toLowerCase();
  const showSelectedOnly = Boolean(state.showSelectedOnly);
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

  (state.rates[state.provider] || []).forEach((rate) => {
    const row = createElement('div', { className: 'rate-row' });
    const title = createElement('div', { textContent: rate.label });

    const selection = getSelection(state.provider, rate.key);
    const matchesQuery = !query || rate.label.toLowerCase().includes(query);
    const matchesSelected = !showSelectedOnly || selection.include;
    if (!matchesQuery || !matchesSelected) return;

    visibleCount += 1;
    if (selection.include) selectedCount += 1;

    const amountDisplay = createElement('div', {
      className: 'amount-display',
      textContent: rate.type === 'percent'
        ? `${Math.round(rate.amount * 10000) / 100}%`
        : formatCurrency(rate.amount),
    });

    const includeToggle = createElement('input', {
      type: 'checkbox',
      checked: selection.include,
    });

    const qtyInput = createElement('input', {
      type: 'number',
      min: '0',
      step: 'any',
      value: selection.qty || 0,
      className: 'qty',
    });
    qtyInput.setAttribute('aria-label',rate.label + ' quantity');
    includeToggle.setAttribute('aria-label',rate.label);
    const qtyLocked = rate.type === 'flat' || rate.type === 'percent';
    qtyInput.placeholder = qtyLocked ? 'n/a' : '0';
    qtyInput.disabled = qtyLocked;
    if (qtyLocked && !selection.qty) qtyInput.value = 1;
    qtyInput.addEventListener('input', () => {
      const qty = Number(qtyInput.value) || 0;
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
          ? 'per unit'
          : rate.type === 'percent'
            ? 'percent of subtotal'
            : 'flat';

    const amountCell = createElement('div');
    amountCell.append(amountDisplay, unitHint);

    row.append(title, amountCell, qtyInput, includeToggle);
    container.appendChild(row);
  });

  if (visibleCount === 0) {
    const empty = createElement('div', { className: 'rate-row' });
    empty.style.gridTemplateColumns = '1fr';
    empty.textContent = 'No rate lines match your filters. Clear the search or toggle to see all options.';
    container.appendChild(empty);
  }

  if (statsEl) {
    const visibleText = visibleCount ? `${visibleCount} line items shown` : 'No lines visible';
    const selectedText = `${selectedCount} selected`;
    statsEl.textContent = `${visibleText} • ${selectedText}`;
  }
}

function calculateTotal(provider = state.provider) {
  const providerRates = state.rates[provider] || [];
  let baseSubtotal = 0;
  let percentTotal = 0;
  const lines = [];
  const percentLines = [];

  providerRates.forEach((rate) => {
    const sel = getSelection(provider, rate.key);
    if (!sel.include) return;

    if (rate.type === 'percent') {
      percentLines.push({ rate, sel });
      return;
    }

    const qty = rate.type === 'flat' ? 1 : Number(sel.qty) || 0;
    const subtotal = roundCurrency(qty * rate.amount);
    baseSubtotal += subtotal;
    lines.push({
      label: rate.label,
      qty: rate.type === 'flat' ? 1 : qty,
      amount: rate.amount,
      subtotal,
      type: rate.type,
    });
  });

  baseSubtotal = roundCurrency(baseSubtotal);

  percentLines.forEach(({ rate }) => {
    const subtotal = roundCurrency(baseSubtotal * rate.amount);
    percentTotal += subtotal;
    lines.push({
      label: rate.label,
      qty: 1,
      amount: rate.amount,
      subtotal,
      type: rate.type,
    });
  });

  const total = roundCurrency(baseSubtotal + percentTotal);
  return { total, lines };
}

function renderSummary() {
  const { total, lines } = calculateTotal();
  showBilling(getInvoiceJob(), lines);
  const containers = document.querySelectorAll('.summary-panel');
  containers.forEach((container) => {
    container.innerHTML = '';

    if (!lines.length) {
      container.textContent = 'No line items selected yet. Check the boxes to include charges and set the quantities for per-km or per-hour lines.';
      return;
    }

    lines.forEach((line) => {
      const row = createElement('div', { className: 'summary-line' });
      const lhs = line.type === 'percent'
        ? line.label
        : `${line.label} ${line.type === 'flat' ? '' : `× ${Number(line.qty.toFixed(6))}`}`.trim();
      row.append(
        createElement('span', { textContent: lhs }),
        createElement('strong', { textContent: formatCurrency(line.subtotal) }),
      );
      container.appendChild(row);
    });

    const totalRow = createElement('div', { className: 'total' });
    totalRow.textContent = `Total: ${formatCurrency(total)}`;
    container.appendChild(totalRow);
  });
}

function renderJobSelect() {
  const feed = document.querySelector('#callFeed');
  if (feed) {
    feed.replaceChildren();
    if (!state.jobs.length) feed.textContent = 'No calls yet';
    for (const job of state.jobs) {
      const row = createElement('button',{className:'secondary'});
      row.append(createElement('strong',{textContent:[job.id,job.customer,job.provider].filter(Boolean).join(' · ')}),
        createElement('small',{textContent:[new Date(job.received).toLocaleString(),job.status,job.location].filter(Boolean).join(' · ')}));
      row.setAttribute('aria-pressed',String(job.id === state.invoiceJobId));
      row.onclick = ()=>{
        selectCall(job.id);
        renderInvoice();
        persistState();
        feed.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false');
        row.setAttribute('aria-pressed','true');
        document.querySelector('#clock').scrollIntoView({block:'start'});
      };
      feed.append(row);
    }
    feed.scrollTop = 0;
  }
  const selects = document.querySelectorAll('select.job-select');
  const hasJobs = state.jobs.length > 0;
  selects.forEach((select) => {
    select.innerHTML = '';
    const placeholder = createElement('option', {
      value: '',
      textContent: hasJobs ? 'No job linked' : 'No calls yet',
    });
    if (!hasJobs) select.appendChild(placeholder);
    state.jobs.forEach((job) => {
      const opt = createElement('option', { value: job.id, textContent: [job.id, job.customer, job.status].filter(Boolean).join(' · ') });
      select.appendChild(opt);
    });
    if (state.invoiceJobId) {
      select.value = state.invoiceJobId;
    }
    select.disabled = !hasJobs;
    select.onchange = (ev) => {
      selectCall(ev.target.value || state.invoiceJobId);
      persistState();
      renderInvoice();
    };
  });


}

function selectCall(id) {
  if (state.invoiceJobId !== id) {
    state.rateFilter = '';
    state.showSelectedOnly = false;
    const search = document.querySelector('#rateSearch');
    if (search) search.value = '';
    const selected = document.querySelector('#filterSelected');
    if (selected) selected.checked = false;
  }
  state.invoiceJobId = id;
  if (id && document.querySelector('#clock')) sessionStorage.setItem('operatorCall',id);
  const job = getInvoiceJob();
  if (job) {
    state.provider = job.provider;
    state.selection = job.draft ||= {};
  }
  renderProviderOptions();
  renderRateTable();
  renderSummary();
}

function getInvoiceJob() {
  const job = state.jobs.find((j) => j.id === state.invoiceJobId);
  return job || state.jobs[0] || null;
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
      createElement('strong', { textContent: job.id }),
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
    for (const line of job.revenue?.lines || []) {
      container.append(createElement('div', {textContent: line.label + ' × ' + Number(line.qty.toFixed(6)) + ' · ' + formatCurrency(line.subtotal)}));
    }
  });

  const jobSelects = document.querySelectorAll('.job-select');
  jobSelects.forEach((select) => {
    if (job?.id) select.value = job.id;
  });
}

function renderSnapshot() {
  const containers = document.querySelectorAll('#snapshot');
  containers.forEach((container) => {
    container.innerHTML = '';
    const active = state.jobs.filter(j => !['Delivered','Historical'].includes(j.status)).length;
    const delivered = state.jobs.filter((j) => j.status === 'Delivered').length;
    const readyFleet = state.fleet.filter((f) => f.status === 'available').length;
    const revenue = state.jobs.reduce((acc, job) => acc + (job.revenue?.total || 0), 0);

    const cards = [
      { label: 'Active jobs', value: active },
      { label: 'Delivered', value: delivered },
      { label: 'Fleet ready', value: readyFleet },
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
        label: 'Jobs and fleet',
        value: `${state.jobs.length} jobs · ${state.fleet.length} units`,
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

function renderFleet() {
  const containers = document.querySelectorAll('.fleet-roster, #fleet');
  containers.forEach((container) => {
    container.innerHTML = '';

    if (!state.fleet.length) {
      const empty = createElement('div', { className: 'empty-state' });
      empty.append(
        createElement('h4', { textContent: 'No trucks on the roster' }),
        createElement('p', {
          className: 'muted',
          textContent: 'Start fresh by adding trucks, drivers, and compliance tags with the form below.',
        }),
        createElement('div', { className: 'pill muted-pill', textContent: 'Roster cleared' }),
      );
      container.appendChild(empty);
      return;
    }

    state.fleet.forEach((truck) => {
      const row = createElement('div', { className: 'fleet-row' });
      const statusMap = {
        available: 'Available',
        in_use: 'In use',
        on_scene: 'On scene',
        in_yard: 'In yard',
      };

      const statusSelect = createElement('select', { value: truck.status });
      Object.entries(statusMap).forEach(([value, label]) => {
        const opt = createElement('option', { value, textContent: label });
        if (value === truck.status) opt.selected = true;
        statusSelect.appendChild(opt);
      });
      statusSelect.addEventListener('change', (ev) => updateFleetStatus(truck.id, ev.target.value));

      const compliance = Array.isArray(truck.compliance) ? truck.compliance.join(', ') : truck.compliance || 'N/A';
      const contact = truck.contact ? ` · ${truck.contact}` : '';
      const actionWrap = createElement('div', { className: 'fleet-actions' });
      const editBtn = createElement('button', {
        type: 'button',
        className: 'secondary small',
        textContent: 'Edit',
      });
      editBtn.addEventListener('click', () => startFleetEdit(truck));
      const deleteBtn = createElement('button', {
        type: 'button',
        className: 'ghost small',
        textContent: 'Remove',
      });
      deleteBtn.addEventListener('click', () => removeFleet(truck.id));
      actionWrap.append(editBtn, deleteBtn);

      row.append(
        createElement('div', { className: 'fleet-id', textContent: `${truck.id} · ${truck.type}` }),
        createElement('div', { textContent: `${truck.operator}${contact}` }),
        createElement('div', { className: 'muted', textContent: truck.location }),
        statusSelect,
        createElement('div', { className: 'muted', textContent: compliance }),
        actionWrap,
      );
      container.appendChild(row);
    });
  });
}

function renderJobs() {
  const containers = document.querySelectorAll('.job-board');
  containers.forEach((container) => {
    container.innerHTML = '';
    const list = createElement('div', { className: 'job-list' });

    if (!state.jobs.length) {
      const empty = createElement('div', { className: 'empty-state' });
      empty.append(
        createElement('h4', { textContent: 'No active calls yet' }),
        createElement('p', {
          className: 'muted',
          textContent: 'Connect Gmail or create a call manually.',
        }),

      );
      list.appendChild(empty);
    }

    state.jobs.forEach((job) => {
      const card = createElement('div', { className: 'job-card' });
      const header = createElement('div', { className: 'job-card-header' });
      header.append(
        createElement('strong', { textContent: job.id }),
        createElement('span', { className: 'badge', textContent: job.status }),
      );
      const details = createElement('div', { className: 'job-meta' });
      details.append(
        createElement('div', { textContent: `${job.customer} · ${job.provider}` }),
        createElement('div', { className: 'muted', textContent: [job.location, callDetails(job)].filter(Boolean).join(' · ') }),
        createElement('div', { className: 'muted', textContent: `ETA ${job.eta}` }),
        createElement('div', { className: 'muted', textContent: job.notes || 'No notes' }),
      );
      const actions = createElement('div', { className: 'job-actions' });
      const revenue = createElement('div', {
        className: 'muted',
        textContent: job.revenue ? `Attached: ${formatCurrency(job.revenue.total)}` : 'No charges attached',
      });
      const openCall = createElement('a', {className:'button secondary', textContent:'Open call',
        href:'operations.html?call=' + encodeURIComponent(job.id)});
      if (document.querySelector('#clock')) openCall.onclick = event => {
        event.preventDefault();
        selectCall(job.id);
        persistState();
        renderInvoice();
        document.querySelector('.operator').scrollIntoView();
      };
      const select = createElement('button', {textContent:'View details'});
      select.onclick = () => {
        selectCall(job.id);
        renderJobSelect();
        renderInvoice();
        document.querySelector('#info').open = true;
        document.querySelector('.operator').scrollIntoView();
      };
      actions.append(select, openCall, revenue);
      card.append(header, details, actions);
      list.appendChild(card);
    });

    container.append(list);
  });
}

function advanceJob(jobId, target) {
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job) return;
  if (!["En route", "On scene", "Delivered"].includes(target)) return;
  const next = target;
  job.status = next;
  if (next === 'On scene' || next === 'En route') recordPhase(job, next);
  if (next === 'Delivered') recordPhase(job, 'Stop');
  renderJobSelect();
  renderInvoice();
  renderRateTable();
  renderSummary();
  addActivity(`${job.id} moved to ${next}`);
  renderSnapshot();
  renderJobs();
}

function attachChargesToJob() {
  const jobId = state.invoiceJobId;
  if (!jobId) return;
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job) return;
  if (job.id !== state.invoiceJobId || state.provider !== job.provider) return;
  if (!completedCall(job)) return alert('Finish the call before saving an invoice.');
  if (job.status==='Historical' && !confirm('Confirm this historical job was completed and the selected rates apply on the service date.')) return;
  if (job.events?.length && job.events.at(-1).phase !== 'Stop')
    return alert('Stop the call clock and review time charges in Ticketing first.');
  const providerUsed = job.provider;
  const { total, lines } = calculateTotal(providerUsed);
  if (!lines.length) return alert('Select charges first.');
  if (job.revenue && !confirm('Replace attached charges for ' + job.id + ' and return to Draft?')) return;
  state.invoiceJobId = jobId;
  job.invoiceStatus = 'Draft';
  delete job.invoiceSent;
  job.revenue = { total, lines, provider: providerUsed, times: callRows(job), details: invoiceDetailsFor(job) };
  addActivity(`${job.id} updated with ${formatCurrency(total)} from ${providerUsed}`);
  persistState();
  renderJobs();
  renderSnapshot();
  renderInvoice();
}

function updateInvoiceStatus(status) {
  const job = getInvoiceJob();
  if (!job) return;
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
    ...(revenue.times || callRows(job)),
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
  anchor.download = `${job.id || 'job'}-ledger.csv`;
  anchor.click();
  URL.revokeObjectURL(url);

  addActivity(`${job.id} exported to CSV`);
}

function wireJobForm() {
  const form = document.querySelector('#jobForm');
  if (!form) return;
  buildFields(form);
  const providerSelect = form.elements.namedItem("provider");
  Object.keys(state.rates).forEach((provider) => {
    const opt = createElement('option', { value: provider, textContent: provider });
    providerSelect.appendChild(opt);
  });
  providerSelect.value = state.provider;

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const job = {
      ...Object.fromEntries(Object.keys(callFields).map(key => [key,data[key].trim()])),
      id: data.id.trim(),
      customer: data.customer.trim(),
      location: data.location.trim(),
      provider: data.provider || state.provider,
      eta: data.eta.trim(),
      notes: (data.notes || '').trim(),
      status: 'Received',
      invoiceStatus: 'Draft',
      revenue: null,
    };
    if (!job.customer || !job.location) return alert("Enter a customer and pickup.");
    if (!job.id || state.jobs.some(j => j.id === job.id)) return alert('Enter a unique job ID.');
    job.received = Date.now();
    state.jobs.unshift(job);
    selectCall(job.id);
    addActivity(`${job.id} created for ${job.customer}`);
    persistState();
    renderJobs();
    renderSnapshot();
    renderJobSelect();
    renderInvoice();
    form.reset();
    document.querySelector("#intake").open = false;
  });
}

function wireFleetForm() {
  const form = document.querySelector('#addFleetForm');
  if (!form) return;
  form.dataset.mode = 'create';

  const cancelBtn = form.querySelector('.cancel-fleet-edit');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      resetFleetForm();
    });
  }

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const compliance = (data.compliance || '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    const truck = {
      id: data.id.trim(),
      type: data.type.trim(),
      operator: data.operator.trim(),
      contact: (data.contact || '').trim(),
      status: data.status || 'available',
      location: data.location.trim(),
      compliance: compliance.length ? compliance : ['CVSE'],
    };

    if (form.dataset.mode === 'edit' && editingTruckId) {
      const idx = state.fleet.findIndex((t) => t.id === editingTruckId);
      if (idx >= 0) {
        state.fleet[idx] = truck;
      } else {
        state.fleet.unshift(truck);
      }
      addActivity(`${truck.id} updated for ${truck.operator}`);
    } else {
      state.fleet.unshift(truck);
      addActivity(`${truck.id} added with ${truck.operator}`);
    }
    persistState();
    renderFleet();
    renderSnapshot();
    resetFleetForm();
  });
}


function wireControls() {
  const resetRatesBtn = document.querySelector('#resetRates');
  if (resetRatesBtn) {
    resetRatesBtn.addEventListener('click', () => {
      state.rates = cloneRates(defaultRates);
      state.selection[state.provider] = {};
      persistState();
      renderRateTable();
      renderSummary();
    });
  }

  const clearSelectionBtn = document.querySelector('#clearSelection');
  if (clearSelectionBtn) {
    clearSelectionBtn.addEventListener('click', () => {
      if (!confirm('Clear draft charges for ' + state.invoiceJobId + '? Saved invoices stay unchanged.')) return;
      state.selection[state.provider] = {};
      persistState();
      renderRateTable();
      renderSummary();
    });
  }

  const rateSearch = document.querySelector('#rateSearch');
  if (rateSearch) {
    rateSearch.value = state.rateFilter;
    rateSearch.addEventListener('input', () => {
      state.rateFilter = rateSearch.value;
      renderRateTable();
      persistState();
    });
  }

  const selectedToggle = document.querySelector('#filterSelected');
  if (selectedToggle) {
    selectedToggle.checked = state.showSelectedOnly;
    selectedToggle.addEventListener('change', () => {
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

  const rotateBtns = document.querySelectorAll('.rotate-roster');
  rotateBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.fleet.length) return;
      const last = state.fleet.pop();
      state.fleet.unshift(last);
      persistState();
      renderFleet();
      renderSnapshot();
    });
  });

  const clearButtons = document.querySelectorAll('.clear-roster');
  clearButtons.forEach((btn) => btn.addEventListener('click', () => clearRoster()));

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
    state.fleet = stored.fleet || cloneRates({ baseFleet }).baseFleet || baseFleet;
    for (const truck of state.fleet) {
      if (truck.status === "dispatched") truck.status = "in_use";
    }
    state.activity = stored.activity || [];
    state.lastSavedAt = stored.lastSavedAt || state.lastSavedAt;
    return;
  }

  state.fleet = cloneRates({ baseFleet }).baseFleet || baseFleet;
  state.jobs = [];
  state.invoiceJobId = null;
  state.lastSavedAt = state.lastSavedAt || new Date().toISOString();
}

function init() {
  if (account.user) {
    state.fleet = JSON.parse(localStorage.getItem('fleetRoster:' + account.user.owner) || 'null') || cloneRates(baseFleet);
  } else hydrateState();
  const requested = new URLSearchParams(location.search).get('call') ||
    (document.querySelector('#clock') && sessionStorage.getItem('operatorCall'));
  if (requested && state.jobs.some(j => j.id === requested)) {
    state.invoiceJobId = requested;
    history.replaceState(null, '', location.pathname);
  }
  selectCall(state.invoiceJobId);

  if (document.querySelector('#clock')) setInterval(tick, 1000);
  if (!state.activity.length) addActivity('System ready with Synaptics Systems hardening');
  renderProviderOptions();
  renderRateTable();
  renderSummary();
  renderDataEntryMeta();
  renderJobSelect();
  renderInvoice();
  renderSnapshot();
  renderFleet();
  renderJobs();
  wireJobForm();
  wireFleetForm();
  wireControls();
}
