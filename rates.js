// Tonks Towing PDF. Each row is [description, CAD, optional unit, optional timer key, optional units per hour].
// Blank prices are excluded. Only enter distance beyond the included kilometres.
function sheet(rows) {
  return rows.map(([label, amount, type = 'flat', timer, unitsPerHour]) => ({
    key: timer || label, label, amount, type, timer, unitsPerHour,
  }));
}

// ICBC August 2024. Each column is linear only inside the printed 6–46 km table.
const icbcBands=[
  ['I · Day · 1–2,999 kg',8217,248],
  ['I · Night · 1–2,999 kg',8732,248],
  ['II · Day · 3,000–6,300 kg',8678,311],
  ['II · Night · 3,000–6,300 kg',9222,311],
];

function icbcTow(band,km) {
  if (!Number.isInteger(band) || !icbcBands[band] || !Number.isInteger(km) || km<6 || km>46) return null;
  const [name,start,step]=icbcBands[band];
  return {key:'icbcTow',label:'Tow · Cat '+name+' · '+km+' km',amount:(start+(km-6)*step)/100,type:'flat'};
}

// RoadSafetyBC / ICBC impoundments, September 1, 2024.
// Class, hookup and hourly rate, per km, printed half hour, storage per day, dollies.
const rcmpBands=[
  ['GVW ≤3,000 kg',110,3.32,55,38.18,true],
  ['GVW 3,001–6,300 kg',116.16,4.16,58.08,49.63,true],
  ['GVW 6,301–9,073 kg',184.21,4.70,92.11,76.36,false],
  ['GVW 9,073+ kg',245.01,10.01,122.50,76.36,false],
  ['Motorcycle',116.16,4.16,58.08,38.09,false],
];

function rcmpRates() {
  return rcmpBands.flatMap(([name,hour,km,half,day,dollies],band)=>{
    const rows=[['Hook up',hour],['Distance',km,'per_km']];
    if (dollies) rows.push(['Dollies',40]);
    for (const service of ['Standby','Recovery','Clean up','Load and secure'])
      rows.push([service,hour,'per_hour']);
    rows.push(['Storage per day',day,'per_unit']);
    return sheet(rows).map(rate=>({...rate,band,half,service:rate.label,
      key:band+'-'+rate.key,label:rate.label+' · '+name}));
  });
}

// Keep the dispatch provider and its draft intact when using accident rates.
function billingProvider(provider,draft) {
  return provider==='RCMP' && draft?.accident?.enabled===true ? 'ICBC' : provider;
}

function invoiceRates(provider,draft) {
  provider=billingProvider(provider,draft);
  const rates=state.rates[provider] || [];
  if (provider==='RCMP') return rates.filter(rate=>rate.band===draft?.rcmpClass?.band);
  if (provider!=='ICBC') return rates;
  const tow=icbcTow(draft?.icbcTow?.band,draft?.icbcTow?.km);
  return tow ? [tow,...rates] : rates;
}

function icbcExtras() {
  const rows=[
    ['Dollies',36.05],['Triage photos',38.93],
    ['Storage · Up to 20 ft',24.03,'per_unit'],
    ['Storage · Over 20 to 35 ft',48.06,'per_unit'],
    ['Storage · Over 35 ft',72.09,'per_unit'],
    ['Fuel surcharge · 25% of eligible amount',0.25,'percent']
  ];
  for (const [category,hour] of [['I',77.85],['II',86.78],['III',137.57],['IV',182.97]]) {
    for (const service of ['Standby','Recovery','Clean up','Load and secure'])
      rows.push(['Cat '+category+' · '+service,hour,'per_hour']);
  }
  return sheet(rows);
}

// Preserve the November 2026 sheet ($5.50) for existing saved/manual bills.
// The operator-directed automatic BO bonus is $5.00.
const bcaaArrivalBonusKey='BO · Assigned to arrival within 45 min';
const bcaaArrivalBonusAmount=5;
const defaultRates = {
  Unassigned: [],
  ICBC: icbcExtras(),
  RCMP: rcmpRates(),
  "Jon's": [],
  // Schedule A, November 1 2026, PDF page 3
  BCAA: sheet([
    ['T · Tow incl. 5 km and 30 min on scene', 53.58],
    ['S · Service incl. 30 min on scene', 48.90],
    ['OM/TW · One-way km beyond 5', 2.88, 'per_km'],
    ['S1 · Hwy 91/99 service', 52.64], ['T1 · Hwy 91/99 tow', 52.64],
    ['S2 · Out of area service 2–5 am', 47.14], ['T2 · Out of area tow 2–5 am', 57.30],
    ['BA-LN · Late night 11 pm–6 am', 12.50],
    [bcaaArrivalBonusKey, 5.50],
    ['DO · Dollies, driveshaft or carrier in lieu', 31],
    ['TC · Class B van/RV, 1 ton, loaded ¾ ton 4x4 diesel or Excursion', 67.63],
    ['CO/CT · TC additional km', 3.10, 'per_km'],
    ['TA · RV 24–29 ft or fifth wheel 30 ft+', 81.46],
    ['AO/AT · TA additional km', 3.26, 'per_km'],
    ['MF · ¾ ton 4x4 diesel only', 13.90],
    ['RE · Recovery after 30 min on scene / 15 min', 19.46, 'per_unit', 'bcRecovery', 4],
    ['TM · Motorcycle hookup/transport', 84.58], ['TR · RV tire surcharge', 25.42],
    ['TS · Car carrier', 84.58], ['TZ · Tandem RV over 30 ft', 200, 'per_hour'],
    ['EZ · Tandem beyond first hour / 15 min', 50, 'per_unit', null, 4],
    ['B1 · Bridge 6:30–9:30 am', 14.25], ['B2 · Bridge 3:30–6:30 pm', 14.25],
    ['H1 · Highway AM rush', 13.25], ['H2 · Highway PM rush', 13.25],
    ['M1 · Tow and recovery', 14.25], ['M2 · Tow and tire change', 14.22],
    ['M5 · Key and release / unlock', 7.96], ['MC · Underground', 14.25],
  ]),
  Sykes: sheet([
    ['Tow or recovery up to 15 min', 60], ['Service', 52], ['Dollies', 35],
    ['Km after 5', 2.75, 'per_km'], ['Deck request', 35],
    ['Standby / winch', 85, 'per_hour', 'sykesTime'], ['Extra service', 25],
    ['MD tow ≥2700 kg curb', 90], ['MD km after 5', 2.75, 'per_km'],
    ['Heavy tow over 4500 kg curb', 190, 'per_hour'],
    ['Cancel under 10 min', 0], ['Cancel over 10 min', 25],
    ['Underground', 25], ['Underground service', 15],
    ['Bridge 6–9:30 am / 2:30–6:30 pm', 18], ['Luxury service Lexus/Porsche', 12],
    ['Secondary accident hookup', 52], ['Tandem', 225], ['EV premium', 15],
  ]),
  PDG: sheet([
    ['Tow', 67.50], ['Service', 67.50], ['Dollies or deck', 50],
    ['Km after 3', 2.90, 'per_km'], ['Recovery', 67.50],
    ['Recovery after 20 min / min', 1.75, 'per_unit', 'pdgRecovery'],
    ['Underground', 30], ['Cancelled after dispatch + km', 22.50],
    ['Bridge 6–9:30 am / 3–6:30 pm', 25], ['GOA + km', 65],
    ['Highway premium', 30], ['EV premium', 100], ['After hours', 25],
    ['Standby after 15 min on scene / min', 1.25, 'per_unit', 'pdgStandby'],
  ]),
  ParkAndFly: sheet([['Lot move', 55], ['Dollies', 40], ['Service', 45], ['Lot to lot', 65]]),
  "Rusty's": sheet([
    ['Tow', 85], ['Km after 3', 2.85, 'per_km'], ['Dollies', 55],
    ['Service (printed rate, verify annotation)', 75], ['Underground tow only', 30],
    ['Flatdeck', 140], ['Flatdeck km after 3', 3.15, 'per_km'],
    ['¾ ton F250 or 3500 single', 100], ['¾ ton km after 3', 3.15, 'per_km'],
    ['¾ ton dollies', 60], ['Driveshaft', 85], ['MD tow dually', 170],
    ['MD driveshaft', 85], ['MD km', 3.35, 'per_km'], ['MD service', 90],
    ['Tandem', 225, 'per_hour'], ['Tandem service', 112.50],
    ['Standby', 100, 'per_hour', 'standby'], ['Truck 101 + Landoll', 300, 'per_hour'],
    ['Truck 101 service towing', 225, 'per_hour'],
  ]),
  Assistenza: sheet([
    ['Tow', 60], ['Km after 3', 2.40, 'per_km'], ['Service', 50], ['Dollies', 30],
    ['Flatdeck', 85], ['Recovery', 50], ['Underground', 15], ['Rush bridge', 15],
    ['Highway blocker', 50], ['GOA', 40], ['MD tow', 85], ['MD km after 3', 2.50, 'per_km'],
    ['MD service', 65], ['MD flatdeck', 85], ['MD recovery', 65], ['MD GOA', 40],
    ['HD tow', 90], ['HD service', 60], ['HD tow C', 120, 'per_hour'],
    ['HD tow A', 150, 'per_hour'], ['HD driveshaft', 45], ['HD recovery B', 90],
    ['HD recovery C', 120], ['HD recovery A', 150], ['HD brake caging', 30],
    ['Motorcycle flatbed', 85], ['Motorcycle km after 3', 2.40, 'per_km'], ['Motorcycle service', 50],
  ]),
  AXA: sheet([
    ['Tow', 72], ['Km after 5', 2.80, 'per_km'], ['Bridge 2–6 pm', 20],
    ['Service', 68], ['Dollies', 55], ['Flatbed tow', 130], ['Recovery', 85, 'per_hour','recovery'],
    ['Underground', 25], ['After hours 8 pm–6 am', 20], ['Standby', 70, 'per_hour','standby'],
    ['GOA', 50], ['MD tow', 135, 'per_hour'], ['MD dollies', 65],
    ['MD km after 5', 3.15, 'per_km'], ['MD service', 85], ['MD recovery', 90, 'per_hour','mdRecovery'],
    ['MD driveshaft', 60], ['MD bridge 2–6 pm', 20], ['MD standby', 75, 'per_hour','mdStandby'],
    ['MD after hours 8 pm–6 am', 20], ['MD GOA', 70], ['HD tow', 165, 'per_hour'],
    ['HD driveshaft', 75], ['HD brake caging / axle', 75, 'per_unit'],
    ['HD recovery', 180, 'per_hour','hdRecovery'], ['HD standby', 150, 'per_hour','hdStandby'],
    ['HD service', 165], ['Motorcycle flatbed', 134], ['Motorcycle service', 72],
    ['Motorcycle standby', 100, 'per_hour','bikeStandby'], ['Motorcycle GOA', 70],
    ['Motorcycle km after 5', 3.15, 'per_km'], ['Motorcycle bridge 2–6 pm', 20],
  ]),
};

function ratesPending(job) {
  return Boolean(job?.id?.startsWith('TEMP-') && !job.dispatchNumber);
}
function pendingRateMessage() {
  return 'Confirm the call number in Call before billing.';
}

if (typeof module !== 'undefined') module.exports = {defaultRates};

// Explicit standard-class rules. Distance is measured from the provider's
// specified origin, never inferred from the truck's full odometer change.
const standardBilling = {
  BCAA:['T · Tow incl. 5 km and 30 min on scene','S · Service incl. 30 min on scene','OM/TW · One-way km beyond 5',5],
  Sykes:['Tow or recovery up to 15 min','Service','Km after 5',5],
  PDG:['Tow','Service','Km after 3',3],
  AXA:['Tow','Service','Km after 5',5],
  Assistenza:['Tow','Service','Km after 3',3],
  "Rusty's":['Tow',null,'Km after 3',3],
};

function isBaseRate(provider,rate) {
  if (rate.timer || rate.type==='per_km') return false;
  if (provider==='BCAA') return /^(T|S|S1|T1|S2|T2|TC|TA|TM|TS|TZ) ·/.test(rate.label);
  return /^(?:(?:MD |HD |Heavy |Flatbed |Motorcycle )?(?:tow|service|flatdeck|flatbed|cancel|cancelled|GOA|tandem)\b|¾ ton F250|Truck 101|Luxury service)/i.test(rate.label);
}

function billingMode(job) {
  return job.billingMode || (job.revenue || job.status==='Historical' ? 'manual' : 'time');
}

// The clock starts at the recorded original assignment/receipt, not when
// driving starts or when a later Gmail revision arrives. Never infer arrival.
function bcaaArrivalBonus(job,now=Date.now()) {
  if (job.provider!=='BCAA' || job.status==='Historical' ||
      (job.dispatchChange && job.dispatchChange.decision!=='kept'))
    return {eligible:false,reason:'Verify assignment and service-date eligibility manually.'};
  if (!Number.isFinite(job.received) || job.received<=0 || job.received>now)
    return {eligible:false,reason:'Recorded assignment time missing or invalid.'};
  let previous=job.received;
  for (const event of job.events || []) {
    if (!Number.isFinite(event.at) || event.at<previous || event.at>now)
      return {eligible:false,reason:'Check the chronological assignment and arrival times.'};
    previous=event.at;
    if (event.phase!=='On scene') continue;
    const duration=event.at-job.received;
    const label=elapsed(Math.ceil(duration/1000)*1000);
    return {eligible:duration<=45*minute,reason:'Assignment to first on-scene arrival · '+label+
      (duration<=45*minute?' · Within 45 min':' · Over 45 min')};
  }
  return {eligible:false,reason:'No on-scene arrival recorded.'};
}

function canAutoArrivalBonus(job) {
  return job.provider==='BCAA' && job.status!=='Historical' && !job.revenue &&
    !job.invoiceEvidence && !job.invoiceSent && !job.shiftSending &&
    !['Invoiced','Paid'].includes(job.invoiceStatus) && billingMode(job)!=='manual';
}

// Apply the single flat bonus as soon as the recorded arrival qualifies.
// Existing explicit manual choices and saved invoice snapshots are untouched.
function refreshArrivalBonus(job) {
  if (!job || !canAutoArrivalBonus(job)) return false;
  const existing=job.draft?.BCAA?.[bcaaArrivalBonusKey];
  if (existing && !existing.automatic) return false;
  const result=bcaaArrivalBonus(job);
  const next=result.eligible?{qty:1,include:true,automatic:true,reason:result.reason,overridePrice:bcaaArrivalBonusAmount}:null;
  if (!existing && !next || next && JSON.stringify(existing)===JSON.stringify(next)) return false;
  const draft=(job.draft ||= {}).BCAA ||= {};
  if (next) draft[bcaaArrivalBonusKey]=next;
  else delete draft[bcaaArrivalBonusKey];
  return true;
}

function icbcTimeCategory(draft) {
  const selected=draft?.timeClass?.category;
  const tow=icbcBands[draft?.icbcTow?.band]?.[0].split(' ')[0];
  return tow || (['I','II','III','IV'].includes(selected) ? selected : undefined);
}

function categoryMismatch(job) {
  const draft=job.draft?.[job.provider];
  if (billingProvider(job.provider,draft)!=='ICBC') return false;
  const categories=new Set([icbcTimeCategory(draft)].filter(Boolean));
  for (const rate of invoiceRates(job.provider,draft))
    if (rate.type==='per_hour' && draft?.[rate.key]?.include) categories.add(rate.label.split(' ')[1]);
  return categories.size>1;
}

function validClock(events=[]) {
  return events.every((event,i)=>Number.isFinite(event.at) && (!i || event.at>=events[i-1].at));
}

function billingPlan(job,t=measure(job)) {
  const provider=job.provider;
  const draft=job.draft?.[provider] || {};
  const schedule=billingProvider(provider,draft);
  const rates=invoiceRates(provider,draft);
  const mode=billingMode(job);
  const rule=standardBilling[provider];
  const standard=rule && mode==='standard';
  const tow=['Vehicle picked up','Delivered'].includes(job.status);
  const plan={}, notes=[];
  const manual=rates.filter(r=>draft[r.key]?.include && !draft[r.key].automatic);
  function propose(key,qty,reason) {
    const rate=rates.find(r=>r.key===key);
    if (!rate || !(qty>0)) return;
    const existing=draft[key];
    if (existing && !existing.automatic) {
      if (!existing.include || existing.qty!==qty) notes.push(rate.label+' · Manual choice kept. Calculated quantity '+Number(qty.toFixed(5))+'.');
      return;
    }
    plan[key]={qty,include:true,automatic:true,reason};
  }
  if (!validClock(job.events)) return {plan,notes:['Check out-of-order or missing timestamps before billing.']};
  if (job.status==='Historical') return {plan,notes:['Imported call · Verify the original rates and enter charges manually.']};
  if (mode==='manual') return {plan,notes:['Manual billing · Check time, base charge and distance.']};
  if (canAutoArrivalBonus(job)) {
    const arrival=bcaaArrivalBonus(job);
    if (arrival.eligible) {
      propose(bcaaArrivalBonusKey,1,arrival.reason);
      if (plan[bcaaArrivalBonusKey]) plan[bcaaArrivalBonusKey].overridePrice=bcaaArrivalBonusAmount;
    }
    else if (job.events?.some(event=>event.phase==='On scene'))
      notes.push('BO arrival bonus excluded · '+arrival.reason);
  }
  if (schedule==='RCMP' || schedule==='ICBC') {
    const category=icbcTimeCategory(draft);
    if (schedule==='ICBC') notes.push('Confirm the approved distance, category, time and any eligible fuel charges.');
    for (const [service,duration] of [['Standby',t.standby],['Recovery',t.recovery],['Clean up',t.cleanup]]) {
      if (!duration) continue;
      const candidates=rates.filter(r=>r.service===service || r.label.endsWith(' · '+service));
      const rate=schedule==='RCMP' ? candidates[0] : candidates.find(r=>r.label==='Cat '+category+' · '+service);
      if (!rate) {
        notes.push(service+' · Choose '+(schedule==='RCMP'?'a GVW class or motorcycle':'an ICBC time category')+' to calculate time.');
        continue;
      }
      if (candidates.some(r=>r!==rate && draft[r.key]?.include && !draft[r.key].automatic)) {
        notes.push(service+' · Manual category kept. Verify the time charge.');
        continue;
      }
      if (duration%(30*minute)) notes.push(service+' · Partial half hour excluded. Review recorded time.');
      propose(rate.key,Math.floor(duration/(30*minute))/2,'Completed half hours from clock');
    }
    return {plan,notes};
  }
  if (standard && (tow || job.status==='Completed')) {
    const key=rule[tow?0:1];
    const otherBase=manual.some(r=>r.key!==key && isBaseRate(provider,r));
    if (otherBase || !key) notes.push('Check the base charge. Another service or special rate may apply.');
    else propose(key,1,tow?'Standard tow':'Service without tow');
    if (tow && !otherBase && (plan[key] || draft[key]?.include)) {
      const km=job.billingKm;
      if (!Number.isFinite(km)) notes.push('Enter provider distance to check extra kilometres.');
      else if (!manual.some(r=>r.type==='per_km' && r.key!==rule[2]))
        propose(rule[2],roundCurrency(km-rule[3]),km+' km less '+rule[3]+' included');
    }
  } else if (tow || job.status==='Completed') notes.push('Review base rates and distance or select standard billing.');
  for (const rate of rates.filter(r=>r.timer)) {
    const key=rate.timer;
    const raw=timedQuantity(key,t);
    if (!(raw>0)) continue;
    if (provider==='Sykes' && !job.winchConfirmed) {
      notes.push('Confirm winching eligibility before adding Sykes time.');
      continue;
    }
    if (provider==='AXA') {
      if (!standard || !['standby','recovery'].includes(key)) continue;
      if (manual.some(r=>r.timer && r.timer!==key && r.timer.toLowerCase().endsWith(key))) continue;
    }
    const qty=timerChoice(rate,t,false);
    if (raw>qty) notes.push(rate.label+' · Partial half hour excluded. Check the agreed interval.');
    propose(key,qty,rate.type==='per_hour'?'Completed half hours':key==='bcRecovery'?'Full recovery blocks after 30 min on scene':'Eligible minutes from clock');
  }
  if (provider==='AXA' && !standard && (t.standby || t.recovery)) notes.push('Choose vehicle class for AXA time charges.');
  if (provider==='BCAA' && t.eligibleRE%(15*minute)) notes.push('Incomplete 15-minute recovery block excluded.');
  if (t.recovery && !rates.some(r=>r.timer && /recovery|sykesTime/i.test(r.timer))) notes.push('Review recovery rates manually.');
  if (t.standby && !rates.some(r=>r.timer && /standby|sykesTime/i.test(r.timer))) notes.push('Check whether standby is covered.');
  return {plan,notes};
}

function refreshAutoCharges(job) {
  if (!job || job.status==='Historical' || (job.revenue && !job.billingMode)) return;
  // Bill only closed intervals. The open interval remains a live estimate.
  const events=job.events || [];
  const last=events.at(-1);
  const {plan}=billingPlan(job,measure(job,last?.at));
  const draft=(job.draft ||= {})[job.provider] ||= {};
  for (const [key,line] of Object.entries(draft)) if (line.automatic && key!==bcaaArrivalBonusKey) delete draft[key];
  if (['Stop','Vehicle picked up'].includes(job.events?.at(-1)?.phase) || ['Completed','Delivered'].includes(job.status))
    Object.assign(draft,plan);
  else if (job.status==='On scene') {
    for (const rate of invoiceRates(job.provider,draft))
      if (plan[rate.key] && (rate.timer || rate.type==='per_hour')) draft[rate.key]=plan[rate.key];
  }
  refreshArrivalBonus(job);
  job.billingMode=billingMode(job);
}
