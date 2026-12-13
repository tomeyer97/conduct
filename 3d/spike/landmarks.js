// SPIKE: real-world bearings from OpenStreetMap around Cossonay old town (data: spike/landmarks-data.json, © OpenStreetMap contributors, ODbL).
//   window.LANDMARKS = { init(SIM), show(on), debug() }
// Draws: shop / restaurant / bank names as small signboards on the street, hedges and walls as real volumes, fountains, bus-stop shelters,
// church "beacons" (name high above the tower, visible from far), and pavements as light ground strips.
// Not drawn: lamp posts (OSM has none mapped here; inventing them would not help bearings).
(function () {
  let SIM, C, ds, stats = {};
  const ICON = { pharmacy: '✚ ', restaurant: '🍴 ', cafe: '☕ ', bar: '🍺 ', pub: '🍺 ', bank: '🏦 ', post_office: '✉ ', fuel: '⛽ ', townhall: '🏛 ', library: '📖 ', cinema: '🎬 ', theatre: '🎭 ', school: '🏫 ', kindergarten: '🧒 ', hotel: '🛏 ' };
  const BG = { pharmacy: '#0b7a3b', restaurant: '#7a2b1b', cafe: '#6b4a2b', bar: '#3b2b5a', pub: '#3b2b5a', bank: '#1b3f7a', post_office: '#c9a400', shop: '#22303c', fuel: '#a02020' };
  async function init(sim) {
    SIM = sim; C = SIM.Cesium; const v = SIM.viewer;
    if (new URLSearchParams(location.search).get('landmarks') === '0') return;
    const base = (document.currentScript && document.currentScript.src) || '';
    let D; try { D = await (await fetch(LANDMARKS.dataUrl)).json(); } catch (e) { console.warn('LANDMARKS: no data', e); return; }
    ds = new C.CustomDataSource('landmarks'); v.dataSources.add(ds); const E = ds.entities;
    // terrain heights for every point we use, in one request batch
    const pts = []; const reg = p => { const c = C.Cartographic.fromDegrees(p[0], p[1]); pts.push(c); return c; };
    const pois = D.pois.map(o => ({ ...o, c: reg(pull(o.p)) })), fts = D.fountains.map(p => reg(p)), bus = D.bus.map(o => ({ ...o, c: reg(o.p) })), tw = D.towers.map(o => ({ ...o, c: reg(o.p) }));
    const hedges = D.hedges.map(l => l.map(reg)), walls = D.walls.map(l => l.map(reg));
    try { await SIM.sampleHeights(pts); } catch (e) { console.warn('LANDMARKS: terrain sample failed', e); }
    const at = (c, up = 0) => C.Cartesian3.fromRadians(c.longitude, c.latitude, (c.height || 560) + up);
    const col = s => C.Color.fromCssColorString(s);
    // --- signboards: the name of the place, at first-floor height on the street side
    if ((window.LANDMARKS || {}).shopLabels) for (const o of pois) E.add({ position: at(o.c, 3.3), label: { text: (ICON[o.kind] || '') + o.name, font: '600 30px system-ui, sans-serif', scale: 0.5,
      fillColor: C.Color.WHITE, showBackground: true, backgroundColor: col(BG[o.kind] || '#22303c').withAlpha(0.92), backgroundPadding: new C.Cartesian2(12, 7),
      verticalOrigin: C.VerticalOrigin.CENTER, distanceDisplayCondition: new C.DistanceDisplayCondition(0, 120), scaleByDistance: new C.NearFarScalar(8, 1.5, 110, 0.55),
      disableDepthTestDistance: 140 } });
    // --- church / temple: a beacon above the tower, readable from far
    if ((window.LANDMARKS || {}).shopLabels) for (const o of tw) E.add({ position: at(o.c, 34), label: { text: '⛪ ' + o.name, font: '700 30px system-ui, sans-serif', scale: 0.5, fillColor: C.Color.WHITE, showBackground: true,
      backgroundColor: col('#5a3b1b').withAlpha(0.9), distanceDisplayCondition: new C.DistanceDisplayCondition(0, 900), scaleByDistance: new C.NearFarScalar(30, 1.4, 800, 0.7), disableDepthTestDistance: 1000 },
      polyline: { positions: [at(o.c, 12), at(o.c, 33)], width: 2, material: col('#ffffff').withAlpha(0.6) } });
    // --- villages: a name above each village centre, seen from afar; hidden once you are in it (the chip shows it then)
    const clean = n => String(n).replace(/ VD$/, '').replace(/ \(.*\)$/, '').replace(/^Cossonay-Ville$/, 'Cossonay');
    const vil = (D.villages || []).map(v => ({ name: clean(v.name), lon: v.p[0], lat: v.p[1], c: C.Cartographic.fromDegrees(v.p[0], v.p[1]) }));
    try { if (vil.length) await SIM.sampleHeights(vil.map(v => v.c)); } catch (e) {}
    for (const v of vil) E.add({ position: at(v.c, 90), label: { text: v.name.toUpperCase(), font: '800 34px system-ui, sans-serif', scale: 0.6, fillColor: C.Color.WHITE,
      outlineColor: C.Color.BLACK, outlineWidth: 4, style: C.LabelStyle.FILL_AND_OUTLINE, verticalOrigin: C.VerticalOrigin.BOTTOM,
      distanceDisplayCondition: new C.DistanceDisplayCondition(600, 4500), scaleByDistance: new C.NearFarScalar(600, 1.0, 4000, 0.6), disableDepthTestDistance: 0 } });   // depth-tested: never drawn through houses
    if (vil.length) {
      const chip = document.createElement('div'); chip.id = 'village';
      chip.style.cssText = 'position:absolute;top:192px;left:18px;z-index:10;font:700 13px system-ui,sans-serif;color:#e8eaed;background:rgba(15,17,21,.72);padding:4px 10px;border-radius:8px;pointer-events:none;display:none';
      document.body.appendChild(chip); let last = '';
      setInterval(() => { const p = SIM.cameraPose && SIM.cameraPose(); if (!p) return; const kx = 111320 * Math.cos(p.lat * Math.PI / 180);
        let best = null, bd = 1e9; for (const v of vil) { const d = Math.hypot((v.lon - p.lon) * kx, (v.lat - p.lat) * 110540); if (d < bd) { bd = d; best = v; } }
        const t = best && bd < 1300 ? '📍 ' + best.name : ''; if (t !== last) { last = t; chip.textContent = t; chip.style.display = t ? '' : 'none'; } }, 1000);
    }
    // --- hedges and walls as volumes
    const rect = (w, h) => [new C.Cartesian2(-w / 2, -h / 2), new C.Cartesian2(w / 2, -h / 2), new C.Cartesian2(w / 2, h / 2), new C.Cartesian2(-w / 2, h / 2)];
    const vol = (line, w, h, color) => { if (line.length < 2) return; E.add({ polylineVolume: { positions: line.map(c => at(c, h / 2 - 0.1)), shape: rect(w, h), cornerType: C.CornerType.MITERED, material: color } }); };
    hedges.forEach((l, i) => vol(l, 0.8, 1.3 + (i % 3) * 0.2, col(['#3f6b2f', '#476f33', '#39622b'][i % 3])));
    walls.forEach(l => vol(l, 0.4, 1.2, col('#a9a59b')));
    // --- fountains: stone basin + column
    for (const c of fts) { E.add({ position: at(c, 0.35), cylinder: { length: 0.7, topRadius: 1.3, bottomRadius: 1.2, material: col('#b8b3a6') } });
      E.add({ position: at(c, 0.72), cylinder: { length: 0.06, topRadius: 1.1, bottomRadius: 1.1, material: col('#4f8fb8').withAlpha(0.9) } });
      E.add({ position: at(c, 1.0), cylinder: { length: 2.0, topRadius: 0.18, bottomRadius: 0.25, material: col('#a39d8f') } }); }
    // --- bus stops: glass shelter + sign
    for (const o of bus) { E.add({ position: at(o.c, 1.25), box: { dimensions: new C.Cartesian3(3.2, 1.4, 2.5), material: col('#9fc4d8').withAlpha(0.35), outline: true, outlineColor: col('#39424e') } });
      if ((window.LANDMARKS || {}).shopLabels) E.add({ position: at(o.c, 3.0), label: { text: '🚌 ' + (o.name || 'Bus'), font: '600 28px system-ui, sans-serif', scale: 0.5, fillColor: C.Color.BLACK, showBackground: true, backgroundColor: col('#ffd200').withAlpha(0.95),
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, 150), disableDepthTestDistance: 150 } }); }
    // --- pavements: light strips on the ground
    for (const l of D.sidewalks) if (l.length > 1) E.add({ corridor: { positions: C.Cartesian3.fromDegreesArray(l.flat()), width: 1.7, material: col('#d9d4c8').withAlpha(0.55), classificationType: C.ClassificationType.TERRAIN, cornerType: C.CornerType.MITERED } });
    stats = { pois: pois.length, hedges: hedges.length, walls: walls.length, fountains: fts.length, bus: bus.length, sidewalks: D.sidewalks.length, towers: tw.length };
    console.info('LANDMARKS: on', JSON.stringify(stats));
  }
  // move a POI 3 m towards the road if it is close to the current route, so the sign hangs on the street side of its building
  function pull(p) { try { const [d, off] = SIM.projectToRoute(p[0], p[1], SIM.state.d); if (!(off < 30) || off < 4) return p; const q = SIM.pointAt(d), k = 3 / off; return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]; } catch { return p; } }
  const LANDMARKS = window.LANDMARKS = { init, dataUrl: new URL('landmarks-data.json', document.currentScript.src).href, show(on) { if (ds) ds.show = !!on; }, debug: () => stats };
})();
