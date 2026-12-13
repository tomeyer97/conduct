// Builds routes.js: likely exam routes from TCS Cossonay, routed with OSRM (OpenStreetMap).
// Run: node build-routes.mjs   (needs internet). Edit ROUTES below to add/change routes.
import { writeFileSync, readFileSync, existsSync } from 'node:fs';

// Points: [lon, lat, bearing?]  bearing forces direction of travel (used on the motorway).
const P = {
  start:        [6.5066, 46.6208],          // inside TCS site, exits via Ch. de Grand-Verney -> STOP on Route de Dizy
  backToTcs:    [6.5091, 46.6214],          // TCS entrance from Rue de la Sarraz (route 9)
  end:          [6.5075, 46.6215],
  tcsReturn:    [6.5060, 46.6200, 330],     // Route de Dizy just before Ch. de Grand-Verney, heading back to the TCS
  rbtSouth:     [6.5083, 46.6188],          // roundabout Route de Dizy / Rue de la Sarraz
  grandRue:     [6.5075, 46.6160],          // Cossonay centre
  penthalaz:    [6.5230, 46.6067],          // (on a roundabout: don't use as a waypoint, it makes OSRM lap it)
  route9MidS:   [6.516420, 46.607984, 138],  // Route de Lausanne (route 9) Cossonay→Penthalaz, southbound
  route9MidN:   [6.516420, 46.607984, 318],  // same spot, northbound back to Cossonay          // roundabout near Cossonay-Penthalaz station
  grandPre:     [6.5492, 46.5995],          // roundabout before A1 jonction Cossonay
  route9North:  [6.516587, 46.626461, 45],  // route 9 TCS<->La Sarraz, travelling north
  route9South:  [6.516587, 46.626461, 225], // same point, travelling south          // Route de Cossonay towards La Sarraz
  laSarrazRbt:  [6.5310, 46.6496],          // La Graveyre roundabout, La Sarraz
  laSarraz:     [6.5124, 46.6590],
  eclepensRd:   [6.5557, 46.6497],          // Route d'Eclépens towards A1 jonction La Sarraz
  a1North:      [6.558024, 46.614974, 17],  // A1 between Cossonay and La Sarraz, northbound
  a1South:      [6.557888, 46.615, 197],    // same, southbound
  a1SouthLow:   [6.556341, 46.575031, 172], // A1 south of Cossonay, southbound (towards Lausanne)
  dizy:         [6.4950, 46.6349],
  laChaux:      [6.471229, 46.617209],     // Route de Cuarnens through La Chaux
  senarclens:   [6.4868, 46.6005],
  gollion:      [6.510112, 46.586491],     // Route de Morges through Gollion
  penthaz:      [6.5404, 46.5978],
  daillens:     [6.5487, 46.6203],
  lussery:      [6.5271, 46.6332],
  vufflens:     [6.5387, 46.5784],
  villarsStC:   [6.5616, 46.5676],
  mex:          [6.5538, 46.5784],
  // --- villages of the instructor's list that the first 7 routes do not cross (points sit ON the village's through-road)
  crissier:     [6.57669, 46.55384],        // Route de Cossonay, old village centre
  bussigny:     [6.55235, 46.55172],        // Rue du Jura / Rue des Collèges
  penthalazVil: [6.52630, 46.61082],        // Route de la Gare, Penthalaz village (not the route-9 roundabout)
  penthazVil:   [6.53948, 46.59776],        // Route de Lausanne, Penthaz centre
  eclepensVil:  [6.52830, 46.65129],        // Rue du Village
  laSarrazVil:  [6.51303, 46.65846],        // Grand-Rue
  mexRd:        [6.55154, 46.57769],        // Route de Cossonay below Mex village
  bournens:     [6.56367, 46.60419],
  bettens:      [6.57726, 46.62762],
  chavornay:    [6.56935, 46.70631],        // Grand Rue
  orny:         [6.52608, 46.66754],
  penthereaz:   [6.60369, 46.68181],
  goumoens:     [6.60488, 46.65795],
  a1NorthHigh:  [6.570272, 46.675007, 8],   // A1 between La Sarraz and Chavornay, northbound
  a1SouthHigh:  [6.570050, 46.674702, 188], // same, southbound
};

const ROUTES = [
  { id: 'L-A1-N', name: 'LEFT · Penthalaz → A1 north → exit La Sarraz → back via route 9',
    note: 'Left at the stop, through Cossonay centre, down to Penthalaz, A1 at the Cossonay junction towards Yverdon, exit at La Sarraz, back on the route cantonale.',
    pts: ['start','grandRue','route9MidS','a1North','eclepensRd','route9South','tcsReturn','start'] },
  { id: 'R-A1-S', name: 'RIGHT · Dizy → La Sarraz → A1 south → exit Cossonay → Penthalaz',
    note: 'Right at the stop towards Dizy, country roads to La Sarraz, A1 at La Sarraz towards Lausanne, exit Cossonay, back up through Penthalaz.',
    pts: ['start','dizy','laSarrazRbt','eclepensRd','a1South','route9MidN','grandRue','tcsReturn','start'] },
  { id: 'L-N-A1-S', name: 'LEFT · route 9 north → La Sarraz → A1 south → Cossonay',
    note: 'Left at the stop, roundabout, north on the route cantonale past the TCS to La Sarraz, A1 towards Lausanne, exit Cossonay.',
    pts: ['start','route9North','laSarrazRbt','eclepensRd','a1South','route9MidN','grandRue','tcsReturn','start'] },
  { id: 'L-A1-LSN', name: 'LEFT · A1 towards Lausanne → exit → Vufflens-la-Ville → Penthaz → back',
    note: 'A longer one: A1 south from Cossonay, take the next exit, country roads back through Vufflens-la-Ville and Penthaz.',
    pts: ['start','grandRue','route9MidS','a1SouthLow','vufflens','route9MidN','grandRue','tcsReturn','start'] },
  { id: 'R-COUNTRY', name: 'RIGHT · Dizy → La Chaux → Senarclens → Gollion → Cossonay (no motorway)',
    note: 'Right at the stop, villages and country roads (80 km/h, priority to the right in villages), back through Cossonay centre.',
    pts: ['start','dizy','laChaux','gollion','penthalaz','grandRue','tcsReturn','start'] },
  { id: 'L-DAILLENS', name: 'LEFT · Penthalaz → Daillens → route 9 → TCS',
    note: 'Left at the stop, Penthalaz, east to Daillens, then back along the route cantonale.',
    pts: ['start','grandRue','route9MidS','daillens','route9South','tcsReturn','start'] },
  { id: 'L-TOWN', name: 'LEFT · short Cossonay / Penthalaz / Gollion loop',
    note: 'Short urban loop: roundabouts, Grand\'Rue, station area, Penthaz and back. Good for practising priorities.',
    pts: ['start','grandRue','route9MidS','gollion','grandRue','tcsReturn','start'] },
  // --- added for the instructor's village list (every listed village is crossed by at least one route)
  { id: 'L-N-CHAVORNAY', name: 'LEFT · Lussery → Eclépens → Orny → Bavois → Chavornay → A1 south → Eclépens → La Sarraz → Cossonay',
    note: 'North loop: Lussery-Villars and Eclépens village, the plain through Orny and Bavois to Chavornay, A1 towards Lausanne, exit La Sarraz, Eclépens again the other way, La Sarraz centre and back on the main road.',
    pts: ['start','route9North','eclepensVil','orny','chavornay','a1SouthHigh','eclepensRd','eclepensVil','laSarrazVil','tcsReturn','start'] },
  { id: 'L-E-GOUMOENS', name: 'LEFT · A1 north → exit Chavornay → Penthéréaz → Goumoens-la-Ville → Bettens → Daillens → Penthalaz',
    note: 'East loop: A1 from La Sarraz to Chavornay, then the Gros-de-Vaud villages back to Penthalaz and Cossonay.',
    pts: ['start','route9North','eclepensRd','a1NorthHigh','penthereaz','goumoens','daillens','penthalazVil','grandRue','tcsReturn','start'] },
  { id: 'L-S-CRISSIER', name: 'LEFT · A1 south → Crissier → Bussigny → Villars-Sainte-Croix → Mex → Penthaz → Penthalaz',
    note: 'South loop: A1 to Crissier, town traffic in Crissier and Bussigny, back through the villages.',
    pts: ['start','grandRue','route9MidS','a1SouthLow','crissier','bussigny','villarsStC','mexRd','penthazVil','route9MidN','grandRue','tcsReturn','start'] },
  { id: 'L-E-BOURNENS', name: 'LEFT · Penthalaz → Penthaz → Bournens → Bettens → Daillens → route 9 (no motorway)',
    note: 'Villages east of Cossonay, no motorway: priority to the right, narrow village streets.',
    pts: ['start','grandRue','route9MidS','penthazVil','bournens','bettens','daillens','route9South','tcsReturn','start'] },
];

// Routes already in data/routes-base.json are KEPT as they are (all their per-route data - Street View labels, coach advice,
// junction audit, 3D heights... - is tied to that exact line): only ids that are not there yet are routed. --all re-routes everything.
const basePath = new URL('./data/routes-base.json', import.meta.url);
const have = existsSync(basePath) && !process.argv.includes('--all') ? JSON.parse(readFileSync(basePath, 'utf8')) : [];
const only = process.argv.includes('--redo') ? process.argv[process.argv.indexOf('--redo') + 1].split(',') : [];   // --redo id,id : route these again
const out = [];
for (const r of ROUTES) {
  const kept = have.find(x => x.id === r.id);
  if (kept && !only.includes(r.id)) { out.push(kept); console.log(`${r.id.padEnd(14)} kept (${kept.km} km)`); continue; }
  const pts = r.pts.map(k => { if (!P[k]) throw new Error('unknown point ' + k); return P[k]; });
  const coords = pts.map(p => `${p[0]},${p[1]}`).join(';');
  const bearings = pts.map(p => (p[2] != null ? `${p[2]},40` : '')).join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${coords}?steps=true&overview=full&geometries=geojson&continue_straight=true&bearings=${bearings}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'route-practice-tool' } });
  const j = await res.json();
  if (j.code !== 'Ok') { console.error(r.id, j.code, j.message); continue; }
  const route = j.routes[0];
  const steps = [];
  for (const leg of route.legs) for (const s of leg.steps) {
    const t = s.maneuver.type;
    if (t === 'depart' && steps.length) continue;                       // via-point departures
    if (t === 'arrive' && leg !== route.legs[route.legs.length - 1]) continue; // via-point arrivals
    if (t === 'new name' || t === 'exit roundabout' || t === 'exit rotary') continue; // noise
    steps.push({ type: t, mod: s.maneuver.modifier || '', name: s.name || '', ref: s.ref || '',
      dest: s.destinations || '', exit: s.maneuver.exit || null, loc: s.maneuver.location });
  }
  const g = route.geometry.coordinates; let rev = [];
  { const br = (a, b) => (Math.atan2((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]) * 180 / Math.PI + 360) % 360;
    let acc = 0; for (let i = 2; i < g.length; i++) { const d = Math.abs(br(g[i - 2], g[i - 1]) - br(g[i - 1], g[i])) % 360;
      if ((d > 360 - d ? 360 - d : d) > 160) rev.push(g[i - 1].map(x => x.toFixed(5)).join(',')); } }
  const uturns = steps.filter(s => s.mod === 'uturn').length + rev.length;
  if (rev.length) console.log('   reversals at', rev.join(' | '));
  console.log(`${r.id.padEnd(10)} ${(route.distance / 1000).toFixed(1)} km  ${Math.round(route.duration / 60)} min  steps=${steps.length}  uturns=${uturns}`);
  out.push({ id: r.id, name: r.name, note: r.note, km: +(route.distance / 1000).toFixed(1),
    min: Math.round(route.duration / 60), line: route.geometry.coordinates.map(c => [+c[0].toFixed(6), +c[1].toFixed(6)]), steps });
  await new Promise(res => setTimeout(res, 1100));
}
writeFileSync(basePath, JSON.stringify(out));
console.log('wrote data/routes-base.json (now run: node annotate.mjs)');
