// Tonks Towing PDF. Each row is [description, CAD, optional unit, optional timer key, optional units per hour].
// Blank prices are excluded. Only enter distance beyond the included kilometres.
function sheet(rows) {
  return rows.map(([label, amount, type = 'flat', timer, unitsPerHour]) => ({
    key: timer || label, label, amount, type, timer, unitsPerHour,
  }));
}

const defaultRates = {
  // Schedule A, November 1 2026, PDF page 3
  BCAA: sheet([
    ['T · Tow incl. 5 km and 30 min on scene', 53.58],
    ['S · Service incl. 30 min on scene', 48.90],
    ['OM/TW · One-way km beyond 5', 2.88, 'per_km'],
    ['S1 · Hwy 91/99 service', 52.64], ['T1 · Hwy 91/99 tow', 52.64],
    ['S2 · Out of area service 2–5 am', 47.14], ['T2 · Out of area tow 2–5 am', 57.30],
    ['BA-LN · Late night 11 pm–6 am', 12.50],
    ['BO · Assigned to arrival within 45 min', 5.50],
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

if (typeof module !== 'undefined') module.exports = {defaultRates};
