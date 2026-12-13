// data/junction-audit.json (Street View audit of every junction, one record per junction + direction of travel)
//   -> junctions-data.js (window.JUNCTIONS for junctions.html: plain-language verdicts, per-route driving order)
// node tools/junctions-build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { ROUTES } from './geo.mjs';
const here = new URL('..', import.meta.url).pathname;
const A = JSON.parse(readFileSync(here + 'data/junction-audit.json', 'utf8'));
const TOWNS = [['Cossonay', 46.6140, 6.5060], ['Dizy', 46.6350, 6.4960], ['La Chaux', 46.6170, 6.4720], ['Chevilly', 46.6420, 6.4770], ['Lussery-Villars', 46.6310, 6.5250], ['Eclépens', 46.6490, 6.5360],
  ['La Sarraz', 46.6590, 6.5120], ['Daillens', 46.6210, 6.5490], ['Penthalaz', 46.6110, 6.5250], ['Penthaz', 46.5980, 6.5400], ['Gollion', 46.5850, 6.5080], ['Vufflens-la-Ville', 46.5750, 6.5370],
  ['Bettens', 46.6280, 6.5730], ['Oulens', 46.6440, 6.5770], ['Senarclens', 46.5970, 6.4850], ['Mex', 46.5780, 6.5530], ['Villars-Ste-Croix', 46.5670, 6.5630], ['Sullens', 46.5960, 6.5670],
  ['Crissier', 46.5500, 6.5750], ['Bussigny', 46.5510, 6.5560], ['Cuarnens', 46.6260, 6.4380], ['Bournens', 46.6050, 6.5650], ['Orny', 46.6680, 6.5270], ['Cossonay-Gare', 46.6100, 6.5200]];
const town = j => TOWNS.map(([n, la, lo]) => [n, Math.hypot((la - j.lat) * 111200, (lo - j.lon) * 76500)]).sort((a, b) => a[1] - b[1])[0];
const MK = { give_way_sign: 'has a give-way sign (Cédez le passage)', teeth: 'has give-way teeth painted across it', 'sign+teeth': 'has a give-way sign and teeth', stop: 'has a STOP', none_seen: 'no sign or marking seen', not_visible: 'could not be seen on the imagery',
  not_checked: 'not photographed', not_public: 'driveway / track / private exit: gives way to everyone' };
const mk = m => MK[m] || (/^not_public/.test(m || '') ? 'driveway / track / exit over the kerb: gives way to everyone' : String(m || '').replace(/_/g, ' '));
const nm = a => a.name || (a.hw === 'track' ? 'field track' : a.hw === 'service' ? 'access road' : 'unnamed road');
function plain(j) {
  if (j.plain) return j.plain;
  const pub = j.arms.filter(a => !/^not_public/.test(a.marking || '') && !a.osmYields?.match(/track|drive|park|service|private/));
  const right = pub.filter(a => a.side === 'right' || (a.side === 'ahead' && j.turn === 'left')), left = pub.filter(a => a.side === 'left');
  const list = as => [...new Set(as.map(nm))].join(' and ');
  switch (j.verdict) {
    case 'MAIN': return pub.length ? `You have priority: ${list(pub)} must give way to you${pub.some(a => /give_way|teeth|stop/.test(a.marking)) ? ' (give-way / STOP on the side road)' : ''}.` : 'You have priority: only driveways or tracks join here, and they give way to everyone.';
    case 'PR': return `Priorité de droite: no signs on any arm. Give way to ${right.length ? list(right) : 'the road'} on your right.`;
    case 'PR_LEFT': return `Unsigned junction, but the only side road (${list(left) || 'side road'}) is on your LEFT: it must give way to you. Lift off, look, keep going.`;
    case 'YIELD': return `Give way (Cédez le passage): you have the give-way sign / teeth. Let traffic on ${j.step?.name || j.outName || 'the other road'} pass, from both sides.`;
    case 'STOP': return `STOP: full stop at the line, then give way to everyone on ${j.step?.name || j.outName || 'the other road'}.`;
    case 'ROUNDABOUT': return 'Roundabout (giratoire): give way to vehicles already on it, coming from your left.';
    case 'LIGHTS': return 'Traffic lights (feux): obey the signal; signs apply only if the lights are off or flashing amber.';
    case 'NONE': return 'No priority question here.';
    default: return 'Not verified from imagery: treat it as priorité de droite if you see no sign and no teeth on the side road.';
  }
}
function title(j) { if (j.title) return j.title; const [t, m] = town(j); const names = [...new Set([j.inName, j.step?.name, ...j.arms.filter(a => !a.osmYields).map(a => a.name)].filter(Boolean))];
  return `${m < 1300 ? t : 'near ' + t}: ${names.slice(0, 3).join(' / ') || j.name || 'junction'}`; }
const chg = j => { if (j.changedText) return j.changedText; const o = j.old, v = j.verdict;
  if (/likely|pr/.test(o) && v === 'MAIN') return 'the app warned "priorité de droite" here; in fact you have priority';
  if (/main/.test(o) && !/pr|likely/.test(o) && /^PR$/.test(v)) return 'the app assumed you had priority; in fact it is priorité de droite';
  if (/main/.test(o) && !/pr|likely|own/.test(o) && /^(STOP|YIELD)$/.test(v)) return 'the app assumed you had priority; in fact you must give way';
  if (o === 'likely' && /^PR/.test(v)) return 'was only a guess; now confirmed';
  return ''; };
const armTxt = a => ({ side: a.side, name: nm(a), markingText: mk(a.marking) + (a.evidence ? '' : '') });
const junctions = A.junctions.map(j => ({ n: j.n, lat: j.lat, lon: j.lon, hIn: j.hIn, verdict: j.verdict, conf: j.conf, title: title(j), plain: plain(j), look: j.look, own: /^none/i.test(j.own || '') ? '' : j.own,
  arms: j.arms.filter(a => a.side !== 'behind').map(armTxt), evidence: j.evidence + (j.coverage && j.coverage !== 'ok' ? ' [imagery: ' + j.coverage + ']' : ''), note: j.note, tiles: j.tiles.map(t => ({ f: t.f, lab: t.lab.replace(/^[A-Z]\d? /, ''), lat: t.lat, lon: t.lon, h: t.h })),
  uses: j.uses.map(u => ({ r: u.r, id: u.id, d: u.d })), changed: chg(j) }));
const order = {}; for (const r of ROUTES) order[r.id] = [];
for (const j of A.junctions) for (const u of j.uses) order[u.id].push({ n: j.n, d: u.d });
for (const k in order) { order[k].sort((a, b) => a.d - b.d); order[k] = order[k].filter((u, i, a) => !(i && a[i - 1].n === u.n && u.d - a[i - 1].d < 40)); }
const rulesHtml = `<h2>How to read any junction in 3 seconds</h2><ol>
<li><b>Look at YOUR lane first.</b> STOP sign / thick line = full stop. Upside-down triangle (Cédez le passage) or a row of white triangles (teeth, « dents de requin ») across your lane = give way to everyone. Blue disc with arrows = roundabout (giratoire): give way to the left.</li>
<li><b>Then look at the side road's mouth.</b> Teeth, a line or the back of a triangle / octagon on the side road = it waits, <b>you have priority</b>. A yellow diamond (route principale) on your road says the same for every junction until it is cancelled.</li>
<li><b>Nothing on your lane and nothing on the side road = priorité de droite.</b> Whoever comes from the right goes first, even from a tiny street. A road on your left waits for you.</li>
<li><b>Never a "road":</b> driveways, car parks, petrol stations, yards, field tracks and exits across a pavement always give way (OCR art. 15 al. 3). A dashed white edge line across a side road is NOT a give-way marking on its own.</li>
<li>Having priority is not a licence to charge: lift off and glance into every side road. In villages with no markings at all (Dizy, Lussery-Villars, parts of Daillens, Penthalaz and Vufflens-la-Ville) drive at 30 or less, foot over the brake.</li></ol>
<h2 style="margin-top:12px">The start: leaving the TCS</h2><ol>
<li><b>Out of the TCS yard, right onto Chemin de Grand-Verney:</b> you leave private ground, so you give way to the lane (buses from the depot).</li>
<li><b>On Chemin de Grand-Verney (90 m):</b> the bus-depot exits on the left and the gated site access on the right are exits, not roads: they wait for you. No priorité de droite here (imagery 2021–2024: check the gate is still there).</li>
<li><b>End of the lane: STOP</b> (sign, line, STOP painted). Full stop, then both directions of Route de Dizy go first.</li>
<li><b>On Route de Dizy you DO have priority</b>, towards Cossonay and towards Dizy: Chemin de Champ-Vionnet has a give-way sign and teeth, Chemin du Chalet (on your right, 180 m after the STOP) has teeth across its mouth, the farm road towards Dizy is on your left. The teeth at Chemin du Chalet are almost invisible from your direction, which is why an instructor may tell you to be careful there: stay alert, but you do not have to give way.</li></ol>
<p style="margin:8px 0 0;color:var(--mute);font-size:.9rem">Evidence: Google Street View imagery (mostly 2021–2024, some user photospheres). Signs can change: what you see on the road tomorrow always wins. Tap a photo to enlarge it or open the spot in Street View.</p>`;
writeFileSync(here + 'junctions-data.js', 'window.JUNCTIONS = ' + JSON.stringify({ generated: A.generated, routes: ROUTES.map(r => ({ id: r.id, name: r.name })), junctions, order, rulesHtml }) + ';\n');
const c = {}; for (const j of junctions) c[j.verdict] = (c[j.verdict] || 0) + 1; console.log('junctions-data.js:', junctions.length, 'junctions', c, 'changed', junctions.filter(j => j.changed).length);
