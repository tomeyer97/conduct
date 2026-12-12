// Cossonay 3D Drive — humans: procedural, articulated pedestrian models (glTF built in JS) + their walk / idle / look poses.
// ====================================================================================================
// window.HUMANS
//   HUMANS.random({child, senior, rain, hivis}) -> descriptor (one of a bank of deterministic variants, so models pool well):
//       { key, child, senior, h (metres), speed (suggested walking speed m/s), umbrella, top, bottom, ... }
//       rain: 0..1 (default: window.WEATHER?.rain, 0 if there is no WEATHER) -> above 0.3 ~60 % of adults carry an umbrella
//       or wear a hooded raincoat.
//   HUMANS.url(desc)                 -> blob URL of the glTF for this descriptor (cached)
//   HUMANS.bind(model, desc)         -> call once the Cesium Model is ready: looks up the joints
//   HUMANS.state()                   -> a fresh per-pedestrian animation state
//   HUMANS.pose(model, st, dt, v, look) -> poses the figure: v = walking speed m/s (legs/arms swing, cadence = v / step length,
//       so the feet do not slide; v = 0 => idle stance with a slow weight shift), look = wanted head yaw relative to the body
//       in radians (positive = to the figure's right, i.e. compass-clockwise).
// Figure: x = its left, y = up, z = forward; feet on y = 0; real metres (adults 1.55–1.95 m, children 1.05–1.45 m).
// Nodes: root > body > head, armL > foreL, armR > foreR, legL > shinL, legR > shinR (rigid parts, rounded joints).
(() => {
  const H = window.HUMANS = {};
  const lin = css => { const n = parseInt(css.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map(v => Math.pow(v, 2.2)); };
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, t) => a + (b - a) * t;
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  // ------------------------------------------------------------------ geometry helpers (smooth-shaded grids)
  class Part { constructor() { this.p = []; this.n = []; this.c = []; }
    // grid surface: f(i, j) -> [x, y, z] for i = 0..nu, j = 0..nv (wrap: column nv == column 0). col: [r,g,b] or (i, j) => [r,g,b] for the band below row i
    surf(nu, nv, f, col, wrap = true) {
      const P = []; for (let i = 0; i <= nu; i++) { const row = []; for (let j = 0; j <= nv; j++) row.push(f(i, wrap && j === nv ? 0 : j)); P.push(row); }
      const N = []; for (let i = 0; i <= nu; i++) { const row = []; for (let j = 0; j <= nv; j++) {
        const a = P[Math.max(0, i - 1)][j], b = P[Math.min(nu, i + 1)][j];
        const jl = j > 0 ? j - 1 : wrap ? nv - 1 : 0, jr = j < nv ? j + 1 : wrap ? 1 : nv, c = P[i][jl], d = P[i][jr];
        const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - c[0], vy = d[1] - c[1], vz = d[2] - c[2];
        let nx = vy * uz - vz * uy, ny = vz * ux - vx * uz, nz = vx * uy - vy * ux, l = Math.hypot(nx, ny, nz);
        if (l < 1e-9) {   // pole: point away from the neighbouring ring
          const r = P[i === 0 ? 1 : i === nu ? nu - 1 : i]; let cx = 0, cy = 0, cz = 0; for (let k = 0; k < nv; k++) { cx += r[k][0]; cy += r[k][1]; cz += r[k][2]; }
          nx = P[i][j][0] - cx / nv; ny = P[i][j][1] - cy / nv; nz = P[i][j][2] - cz / nv; l = Math.hypot(nx, ny, nz) || 1; }
        row.push([nx / l, ny / l, nz / l]); } N.push(row); }
      const put = (i, j, cc) => { this.p.push(...P[i][j]); this.n.push(...N[i][j]); this.c.push(...cc); };
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const cc = typeof col === 'function' ? col(i, j) : col;
        const a = P[i][j], b = P[i][j + 1], c = P[i + 1][j + 1], d = P[i + 1][j];
        if (a !== b && (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2])) { put(i, j, cc); put(i, j + 1, cc); put(i + 1, j + 1, cc); }
        if (c[0] !== d[0] || c[1] !== d[1] || c[2] !== d[2]) { put(i, j, cc); put(i + 1, j + 1, cc); put(i + 1, j, cc); } }
      return this; }
    // stacked elliptical rings (top to bottom): [y, rx, rz, cx = 0, cz = 0, colourOfBandBelow]; closed with caps
    rings(list, col, n = 10) { const L = [[list[0][0], 0, 0, list[0][3], list[0][4], list[0][5]], ...list, [list[list.length - 1][0], 0, 0, list[list.length - 1][3], list[list.length - 1][4]]];
      return this.surf(L.length - 1, n, (i, j) => { const r = L[i], a = j / n * 2 * Math.PI; return [(r[3] || 0) + r[1] * Math.cos(a), r[0], (r[4] || 0) + r[2] * Math.sin(a)]; },
        (i) => L[i][5] || (i > 0 && L[i][1] === 0 ? null : null) || bandCol(L, i, col)); }
    // tube between two points (any direction), radii r0 -> r1, rounded-ish caps
    tube(p0, p1, r0, r1, col, n = 8, sx = 1) {
      let ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2]; const l = Math.hypot(ax, ay, az) || 1; ax /= l; ay /= l; az /= l;
      let e1 = Math.abs(ay) > 0.9 ? [1, 0, 0] : [0, 1, 0]; const d = e1[0] * ax + e1[1] * ay + e1[2] * az; e1 = [e1[0] - d * ax, e1[1] - d * ay, e1[2] - d * az];
      const l1 = Math.hypot(...e1); e1 = e1.map(v => v / l1); const e2 = [ax * 0 + (e1[1] * az - e1[2] * ay) * -1, -(e1[2] * ax - e1[0] * az), -(e1[0] * ay - e1[1] * ax)];   // e2 = axis × e1  => e1 × e2 = axis
      const st = [[0, 0], [0, r0 * 0.7], [0.04, r0], [0.96, r1], [1, r1 * 0.7], [1, 0]];
      return this.surf(5, n, (i, j) => { const t = st[i][0] * l, r = st[i][1], a = j / n * 2 * Math.PI, c = Math.cos(a) * r * sx, s = Math.sin(a) * r;
        return [p0[0] + ax * t + e1[0] * c + e2[0] * s, p0[1] + ay * t + e1[1] * c + e2[1] * s, p0[2] + az * t + e1[2] * c + e2[2] * s]; }, col); }
    ball(c, r, col, nu = 5, nv = 8) { return this.surf(nu, nv, (i, j) => { const la = i / nu * Math.PI, a = j / nv * 2 * Math.PI, s = Math.sin(la);
      return [c[0] + r[0] * s * Math.cos(a), c[1] + r[1] * Math.cos(la), c[2] + r[2] * s * Math.sin(a)]; }, col); }
  }
  function bandCol(L, i, col) { for (let k = i; k >= 0; k--) if (L[k][5]) return L[k][5]; return col; }

  // ------------------------------------------------------------------ palettes
  const SKIN = ['#f1d0b8', '#eac3a4', '#e0b08f', '#d09f7e', '#bf8a64', '#a67450', '#8b5a3c', '#6d442a', '#553320', '#3f2718'], SKIN_W = [0.17, 0.22, 0.2, 0.14, 0.09, 0.06, 0.05, 0.04, 0.02, 0.01];
  const HAIR = ['#16120f', '#2a1c14', '#3d291a', '#573a22', '#775430', '#a07843', '#c4a05c', '#7a3a1f'], HAIR_W = [0.14, 0.2, 0.2, 0.16, 0.1, 0.09, 0.07, 0.04], GREY = ['#8a8a86', '#b5b3ad', '#d8d6d0', '#6d6c69'];
  const TOP = ['#22262d', '#2c3443', '#3a3f45', '#4a4f57', '#5c5f60', '#6e665a', '#7a705c', '#3d4a3a', '#55402f', '#8a8478', '#b9b3a6', '#d6d3cc', '#34495e', '#506a85', '#6b2d2d', '#1b1c1f'];
  const BRIGHT = ['#c0392b', '#d9a514', '#2f7fc1', '#2e9a6a', '#d2691e', '#b84a8c', '#7d4fa3', '#e6e2d8', '#3bb3c4', '#c0392b'];
  const TROUSERS = ['#1e2024', '#2a2d33', '#3b3d42', '#4b4a44', '#5d5648', '#7b7362', '#2b2f3d'], JEANS = ['#2a3a55', '#34496b', '#465f85', '#5c7799', '#1f2836'];
  const SKIRT = ['#22262d', '#55402f', '#6b2d2d', '#34495e', '#8a8478', '#3d4a3a', '#2c3443'];
  const SHOES = ['#141414', '#141414', '#2a1f18', '#4a3423', '#e8e8e6', '#6b6b6b', '#7a2222', '#2c3443'];
  const RAINCOAT = ['#d9b514', '#1f2c47', '#b0302a', '#3d4a3a', '#2f6f9f', '#22262d', '#c75a1c'];
  const UMBRELLA = ['#15171a', '#15171a', '#15171a', '#1d2b45', '#5a1f1f', '#2f4a3a', '#b33a3a', '#3a6ea8', '#c9a514', '#6b6f77'];
  const BAGCOL = ['#1b1c1f', '#3a2a1c', '#5a4632', '#2c3443', '#6b2d2d', '#4a4f57'];
  const pick = (r, arr) => arr[(r() * arr.length) | 0];
  const pickW = (r, arr, w) => { let x = r(), k = 0; for (; k < arr.length - 1; k++) { x -= w[k]; if (x < 0) break; } return arr[k]; };

  // ------------------------------------------------------------------ descriptors (a deterministic bank per category)
  const COUNT = { a: 64, s: 20, c: 28 }, bank = new Map();
  function describe(cat, idx, rain, hivis) {
    const key = cat + (rain ? 'r' : '') + (hivis ? 'v' : '') + idx; let d = bank.get(key); if (d) return d;
    const r = rng((cat.charCodeAt(0) * 7919 + idx * 104729 + (rain ? 13 : 0) + (hivis ? 977 : 0)) | 0); for (let k = 0; k < 4; k++) r();
    const child = cat === 'c', senior = cat === 's', fem = r() < 0.5, g = () => (r() + r() + r() - 1.5) / 1.5;   // ~normal in -1..1
    d = { key, child, senior, fem };
    d.h = child ? 1.05 + r() * 0.4 : clamp((fem ? 1.645 : 1.765) + g() * 0.13 - (senior ? 0.035 : 0), 1.55, 1.95);
    d.w = child ? 0.95 + r() * 0.12 : clamp(1.02 + g() * 0.14 + (senior ? 0.04 : 0), 0.88, 1.22);
    d.skin = pickW(r, SKIN, SKIN_W);
    d.hair = senior ? pick(r, GREY) : !child && r() < 0.1 ? pick(r, GREY) : pickW(r, HAIR, HAIR_W);
    const hs = r(); d.hairStyle = child ? (fem ? (hs < 0.7 ? 'long' : 'short') : (hs < 0.9 ? 'short' : 'long'))
      : fem ? (hs < 0.56 ? 'long' : hs < 0.9 ? 'short' : 'bob') : (hs < (senior ? 0.5 : 0.78) ? 'short' : hs < (senior ? 0.85 : 0.9) ? 'bald' : 'long');
    if (fem && d.hairStyle === 'short' && r() < 0.5) d.hairStyle = 'bob';
    d.hat = r() < (child ? 0.2 : 0.12) ? pick(r, r() < 0.5 ? TOP : BRIGHT) : null;
    const bright = r() < (child ? 0.55 : senior ? 0.06 : 0.16), tt = r();
    d.top = tt < 0.3 ? 'jacket' : tt < 0.5 ? 'coat' : tt < 0.66 ? 'shirt' : tt < 0.86 ? 'hoodie' : tt < 0.93 ? 'raincoat' : 'jacket';
    if (child && d.top === 'coat') d.top = 'jacket';
    d.topCol = d.top === 'raincoat' ? pick(r, RAINCOAT) : bright ? pick(r, BRIGHT) : pick(r, TOP);
    d.shortSleeve = d.top === 'shirt' && r() < 0.45;
    const bt = r(); d.bottom = fem && bt < (child ? 0.3 : 0.22) ? 'skirt' : bt < 0.62 ? 'jeans' : child && bt > 0.9 ? 'shorts' : 'trousers';
    d.botCol = d.bottom === 'skirt' ? pick(r, SKIRT) : d.bottom === 'jeans' ? pick(r, JEANS) : pick(r, TROUSERS);
    d.tights = d.bottom === 'skirt' && r() < 0.6 ? pick(r, ['#1b1c1f', '#2a2d33', '#3a2f2a']) : null;
    d.shoes = pick(r, SHOES);
    const bg = r(); d.bag = child ? (bg < 0.6 ? 'backpack' : null) : bg < 0.2 ? 'backpack' : bg < 0.36 ? 'shoulder' : bg < 0.48 ? 'hand' : null;
    d.bagCol = child || r() < 0.2 ? pick(r, BRIGHT) : pick(r, BAGCOL);
    d.hood = false; d.umbrella = null;
    if (rain) { const x = r();
      if (!child && x < 0.36) d.umbrella = pick(r, UMBRELLA);
      else if (x < (child ? 0.55 : 0.6)) { d.top = 'raincoat'; d.topCol = pick(r, child ? ['#d9b514', '#b0302a', '#2f6f9f', '#d9b514'] : RAINCOAT); d.hood = true; d.shortSleeve = false; }
      if (d.shortSleeve) { d.shortSleeve = false; d.top = 'jacket'; } if (d.bottom === 'shorts') d.bottom = 'trousers'; }
    if (d.umbrella && d.bag === 'hand') d.bag = 'shoulder';
    if (hivis) { d.hivis = true; d.top = 'jacket'; d.topCol = r() < 0.6 ? '#e2ea1e' : '#ff6a13'; d.bottom = 'trousers'; d.botCol = r() < 0.5 ? d.topCol : '#1f2836'; d.shoes = '#141414'; d.hat = r() < 0.5 ? '#f0f0ee' : null; d.bag = null; d.shortSleeve = false; d.hood = false; d.umbrella = null; }
    d.speed = child ? 1.2 + r() * 0.7 : senior ? 0.7 + r() * 0.3 : 1.15 + r() * 0.45;
    d.seed = r() * 100;
    bank.set(key, d); return d;
  }
  H.random = (o = {}) => {
    const rainV = o.rain != null ? +o.rain : (window.WEATHER && +window.WEATHER.rain) || 0, rain = rainV > 0.3;
    const cat = o.child ? 'c' : o.senior ? 's' : 'a', hv = !o.child && (o.hivis ?? (!o.senior && Math.random() < 0.03));
    return describe(cat, o.index != null ? o.index % COUNT[cat] : (Math.random() * COUNT[cat]) | 0, rain, !!hv);
  };

  // ------------------------------------------------------------------ figure builder
  function build(d) {
    const h = d.h, W = d.w, skin = lin(d.skin), hair = lin(d.hair), top = lin(d.topCol), bot = lin(d.botCol), shoe = lin(d.shoes);
    const t = clamp((h - 1.05) / 0.6, 0, 1);
    const headH = 0.12 + 0.065 * h, chin = h - headH, hipY = chin * lerp(0.55, 0.605, t), kneeY = hipY * 0.53, ankY = 0.05 * h;
    const shY = chin - 0.075 * h, sx = 0.108 * h * W * (d.fem ? 0.93 : 1) * lerp(0.92, 1, t), hx = 0.05 * h * W * (d.fem ? 1.08 : 1);
    const ua = 0.165 * h, fa = 0.145 * h;
    const fat = d.top === 'jacket' || d.top === 'coat' || d.top === 'raincoat' ? 1.12 : d.top === 'hoodie' ? 1.07 : 1, longCoat = d.top === 'coat' || d.top === 'raincoat';
    const legSkin = d.bottom === 'skirt' ? (d.tights ? lin(d.tights) : skin) : null, legFat = d.bottom === 'skirt' ? 0.92 : d.bottom === 'jeans' ? 1.05 : 1.14;
    const band = lin('#b9bdc2');
    const parts = {};
    // --- body: torso + hips (+ coat tail / skirt / backpack / shoulder bag / umbrella), local origin at the hip joint height
    const B = parts.body = new Part(), y = v => v - hipY;
    const chestZ = 0.066 * h * W * fat, shR = sx + 0.012 * h * fat, waistX = 0.088 * h * W * (d.fem ? 0.9 : 1) * fat, belly = Math.max(0, W - 1.05) * 0.12 * h;
    const hipX = (hx + 0.047 * h * W) * (fat > 1 ? 1.06 : 1), hipZ = 0.064 * h * W * (fat > 1 ? 1.08 : 1), hemY = longCoat ? hipY - 0.2 * h : hipY - 0.005 * h;
    const T = [[y(chin - 0.035 * h), 0.034 * h, 0.034 * h, 0, -0.005 * h, top],
      [y(shY + 0.022 * h), shR * 0.8, chestZ * 0.75, 0, -0.006 * h], [y(shY - 0.012 * h), shR, chestZ * 0.95, 0, -0.004 * h],
      [y(shY - 0.085 * h), sx * 0.97 * fat, chestZ * 1.06, 0, 0.004 * h, d.hivis ? band : null], [y(shY - 0.105 * h), sx * 0.95 * fat, chestZ * 1.05, 0, 0.004 * h, d.hivis ? top : null],
      [y(hipY + 0.11 * h), waistX, 0.058 * h * W * fat + belly, 0, belly * 0.6, d.hivis ? band : null], [y(hipY + 0.09 * h), waistX * 1.01, 0.059 * h * W * fat + belly, 0, belly * 0.6, d.hivis ? top : null]];
    if (longCoat) { T.push([y(hipY), hipX * 1.04, hipZ * 1.06], [y(hemY), hipX * 1.1, hipZ * 1.2]); B.rings(T, top, 12);
      B.rings([[y(hipY + 0.02 * h), hipX * 0.96, hipZ * 0.95], [y(hipY - 0.055 * h), 0.075 * h * W, 0.052 * h * W]], legSkin || bot, 10); }
    else { T.push([y(hipY + 0.012 * h), hipX * (fat > 1 ? 1.03 : 1), hipZ, 0, 0, bot], [y(hipY - 0.02 * h), hipX, hipZ], [y(hipY - 0.058 * h), 0.075 * h * W, 0.052 * h * W]); B.rings(T, top, 12); }
    if (d.bottom === 'skirt') B.rings([[y(hipY + 0.1 * h), waistX * 0.97, 0.056 * h * W], [y(hipY), hipX * 1.05, hipZ * 1.1], [y(kneeY + 0.035 * h), hipX * 1.2, 0.115 * h]], bot, 12);
    B.tube([0, y(chin + 0.02 * h), 0.004 * h], [0, y(chin - 0.05 * h), -0.006 * h], 0.029 * h, 0.033 * h, skin, 8);                // neck
    if ((d.top === 'hoodie' || d.top === 'raincoat') && !d.hood) B.ball([0, y(chin - 0.045 * h), -0.05 * h], [0.06 * h, 0.035 * h, 0.035 * h], top, 4, 8);   // hood lying on the back
    if (d.top === 'jacket' || d.top === 'coat') B.ball([0, y(chin - 0.04 * h), -0.004 * h], [0.045 * h, 0.016 * h, 0.045 * h], top, 4, 8);           // collar
    const backZ = -(chestZ + 0.035 * h);
    if (d.bag === 'backpack') { const bc = lin(d.bagCol); B.ball([0, y(shY - 0.115 * h), backZ], [0.085 * h, 0.115 * h, 0.05 * h], bc, 6, 8);
      for (const s of [-1, 1]) B.tube([s * sx * 0.6, y(shY + 0.02 * h), -0.03 * h], [s * sx * 0.62, y(shY - 0.16 * h), chestZ * 0.9], 0.011 * h, 0.011 * h, bc, 4); }
    if (d.bag === 'shoulder') { const bc = lin(d.bagCol), bx = -(hipX + 0.03 * h); B.ball([bx, y(hipY + 0.02 * h), 0.01 * h], [0.032 * h, 0.065 * h, 0.085 * h], bc, 5, 8);
      B.tube([bx + 0.01 * h, y(hipY + 0.07 * h), 0.03 * h], [sx * 0.55, y(shY + 0.025 * h), 0.03 * h], 0.008 * h, 0.008 * h, bc, 4);
      B.tube([bx + 0.01 * h, y(hipY + 0.07 * h), -0.02 * h], [sx * 0.55, y(shY + 0.025 * h), -0.05 * h], 0.008 * h, 0.008 * h, bc, 4); }
    // umbrella: held in the left hand (arm pose fixed), rigid with the torso
    let umb = null;
    if (d.umbrella) { const a1 = 0.3, a2 = a1 + 1.75, hl = fa + 0.04 * h;
      const hp = [sx + 0.012 * h, y(shY) - ua * Math.cos(a1) - hl * Math.cos(a2), ua * Math.sin(a1) + hl * Math.sin(a2)], topP = [sx * 0.35, y(h + 0.2), 0.06];
      const uc = lin(d.umbrella), R = 0.5, dir = [topP[0] - hp[0], topP[1] - hp[1], topP[2] - hp[2]], below = [hp[0] - dir[0] * 0.09, hp[1] - dir[1] * 0.09, hp[2] - dir[2] * 0.09];
      B.tube(below, topP, 0.009, 0.007, lin('#2a2a2a'), 5); B.tube([topP[0], topP[1], topP[2]], [topP[0], topP[1] + 0.05, topP[2]], 0.008, 0.004, lin('#2a2a2a'), 4);
      const cr = [[0, 0.03], [0.045, 0.24], [0.11, 0.4], [0.2, R]];
      B.surf(3, 8, (i, j) => { const a = j / 8 * 2 * Math.PI; return [topP[0] + cr[i][1] * Math.cos(a), topP[1] - cr[i][0], topP[2] + cr[i][1] * Math.sin(a)]; }, uc);
      umb = { a1, a2: 1.75 }; }
    // --- head (origin at the neck base = chin height)
    const Hd = parts.head = new Part(), hr = [headH * 0.335, headH * 0.5, headH * 0.41], hc = [0, headH * 0.5, 0.012 * h];
    Hd.surf(7, 10, (i, j) => { const la = i / 7 * Math.PI, a = j / 10 * 2 * Math.PI, s = Math.sin(la), jaw = la > 1.7 ? 1 - (la - 1.7) * 0.22 : 1;
      return [hc[0] + hr[0] * s * Math.cos(a) * jaw, hc[1] + hr[1] * Math.cos(la), hc[2] + hr[2] * s * Math.sin(a) * (la > 1.7 && Math.sin(a) < 0 ? jaw * 0.92 : 1)]; }, skin);
    const dark = lin('#1c1512');
    for (const s of [-1, 1]) { Hd.ball([s * hr[0] * 0.43, hc[1] + headH * 0.02, hc[2] + hr[2] * 0.86], [headH * 0.055, headH * 0.03, headH * 0.03], dark, 3, 6);    // eyes
      Hd.ball([s * hr[0] * 0.43, hc[1] + headH * 0.085, hc[2] + hr[2] * 0.84], [headH * 0.085, headH * 0.016, headH * 0.03], d.hairStyle === 'bald' ? lin('#6b5a4c') : hair, 3, 6);   // brows
      Hd.ball([s * hr[0] * 0.98, hc[1] - headH * 0.02, hc[2] - hr[2] * 0.08], [headH * 0.03, headH * 0.075, headH * 0.05], skin, 3, 6); }                         // ears
    Hd.tube([0, hc[1] + headH * 0.02, hc[2] + hr[2] * 0.9], [0, hc[1] - headH * 0.115, hc[2] + hr[2] * 1.06], headH * 0.03, headH * 0.05, skin, 5);                // nose
    Hd.ball([0, hc[1] - headH * 0.235, hc[2] + hr[2] * 0.8], [headH * 0.1, headH * 0.016, headH * 0.03], skin.map(v => v * 0.55), 3, 6);                        // mouth
    // hair / hat / hood: a cap over the skull whose lower edge depends on the direction (high at the face, low at the nape)
    const cap = (k, front, side, back, col, stretch = 1, n = 12) => Hd.surf(5, n, (i, j) => { const a = j / n * 2 * Math.PI, sa = Math.sin(a), ca = Math.abs(Math.cos(a));
      const f = sa > 0 ? lerp(side, front, sa * sa) : lerp(side, back, sa * sa) * (1 - 0 * ca), la = f * i / 5, s = Math.sin(la), yy = Math.cos(la);
      return [hc[0] + hr[0] * k * s * Math.cos(a), hc[1] + hr[1] * k * (yy < 0 ? yy * stretch : yy) + headH * 0.01, hc[2] - headH * 0.012 + hr[2] * k * s * sa]; }, col);
    if (d.hood) cap(1.16, 1.0, 1.9, 2.7, top, 1.25);
    else {
      if (d.hairStyle === 'short') cap(1.07, 0.86, 1.45, 2.2, hair);
      else if (d.hairStyle === 'bob') cap(1.1, 0.9, 2.0, 2.45, hair, 1.25);
      else if (d.hairStyle === 'long') { cap(1.1, 0.9, 1.95, 2.5, hair, 1.3);
        Hd.rings([[headH * 0.42, hr[0] * 0.95, hr[2] * 0.5, 0, -hr[2] * 0.62], [headH * 0.02, hr[0] * 1.08, hr[2] * 0.42, 0, -hr[2] * 0.72], [-headH * (d.child ? 0.3 : 0.55), hr[0] * 0.9, hr[2] * 0.3, 0, -hr[2] * 0.8]], hair, 8); }
      else if (d.senior || d.fem === false) cap(1.04, 0.2, 1.75, 2.2, hair.map(v => v * 0.9));   // bald: a fringe round the back (reads as very short hair)
      if (d.hat) { const hcol = lin(d.hat); cap(1.14, 1.12, 1.35, 1.6, hcol); if (d.hivis) Hd.ball([0, hc[1] + hr[1] * 0.55, hc[2] + hr[2] * 0.9], [hr[0] * 0.8, headH * 0.03, hr[2] * 0.55], hcol, 3, 8); }
    }
    // --- arms (origin at the shoulder), forearms (origin at the elbow)
    const sleeve = top, r0 = 0.034 * h * W * fat, r1 = 0.027 * h * fat, r2 = 0.021 * h * (fat > 1 ? 1.15 : 1);
    for (const s of ['L', 'R']) { const A = parts['arm' + s] = new Part(), F = parts['fore' + s] = new Part();
      A.ball([0, 0, 0], [r0 * 1.12, r0 * 1.1, r0 * 1.15], sleeve, 4, 8); A.tube([0, 0.01 * h, 0], [0, -ua, 0], r0, r1, sleeve, 8);
      if (d.hivis) A.tube([0, -ua * 0.62, 0], [0, -ua * 0.74, 0], r0 * 1.02, r0, band, 8);
      F.ball([0, 0, 0], [r1 * 1.02, r1 * 1.02, r1 * 1.02], d.shortSleeve ? skin : sleeve, 4, 8);
      F.tube([0, 0, 0], [0, -fa, 0], d.shortSleeve ? r1 * 0.85 : r1, d.shortSleeve ? r2 * 0.9 : r2, d.shortSleeve ? skin : sleeve, 8);
      F.ball([0, -fa - 0.042 * h, 0.004 * h], [0.016 * h, 0.05 * h, 0.03 * h], skin, 4, 8);   // hand
      if (s === 'R' && d.bag === 'hand') { const bc = lin(d.bagCol), by = -fa - 0.09 * h; F.tube([0, by + 0.035 * h, 0.03 * h], [0, by - 0.04 * h, 0.035 * h], 0.006 * h, 0.006 * h, bc, 4); F.tube([0, by + 0.035 * h, -0.03 * h], [0, by - 0.04 * h, -0.035 * h], 0.006 * h, 0.006 * h, bc, 4);
        F.rings([[by - 0.035 * h, 0.03 * h, 0.085 * h], [by - 0.19 * h, 0.04 * h, 0.09 * h]], bc, 8); } }
    // --- legs (origin at the hip joint), shins (origin at the knee) with shoes
    const thL = hipY - kneeY, shL = kneeY - ankY, tr0 = 0.056 * h * W * legFat, tr1 = 0.037 * h * legFat, tr2 = 0.027 * h * (legSkin ? 1 : legFat);
    const thCol = legSkin || bot, shCol = d.bottom === 'shorts' ? skin : legSkin || bot;
    for (const s of ['L', 'R']) { const Lg = parts['leg' + s] = new Part(), S = parts['shin' + s] = new Part();
      Lg.tube([0, 0.02 * h, 0], [0, -thL, 0], tr0, tr1, thCol, 8); if (d.bottom === 'shorts') Lg.tube([0, -thL * 0.7, 0], [0, -thL, 0], tr1 * 0.95, tr1 * 0.9, skin, 8);
      S.ball([0, 0, 0], [tr1, tr1, tr1], shCol, 4, 8); S.tube([0, 0, 0], [0, -shL - 0.005 * h, 0], tr1 * (d.bottom === 'shorts' ? 0.9 : 1), tr2, shCol, 8);
      if (d.hivis && d.botCol === d.topCol) S.tube([0, -shL * 0.5, 0], [0, -shL * 0.62, 0], tr1 * 0.98, tr1 * 0.95, band, 8);
      const fy = -kneeY + 0.028 * h; S.tube([0, fy + 0.004 * h, -0.045 * h], [0, fy - 0.004 * h, 0.105 * h], 0.03 * h, 0.022 * h, shoe, 8, 1.25);
      S.tube([0, fy + 0.02 * h, -0.02 * h], [0, fy + 0.01 * h, 0.03 * h], 0.027 * h, 0.022 * h, shoe, 6, 1.15); }
    // --- root: a small soft contact shadow
    const Rt = parts.root = new Part(), sh = [0.02, 0.02, 0.02], sr = 0.19 * h / 1.7;
    Rt.surf(1, 10, (i, j) => { const a = j / 10 * 2 * Math.PI, r = i ? sr : 0; return [r * Math.cos(a) * 1.15, 0.012, r * Math.sin(a) * 0.9 + 0.02]; }, sh);
    const dims = { h, hipY, kneeY, sx, hx, shY, chin, ua, legLen: hipY - 0.03 * h, umb, bagHand: d.bag === 'hand', senior: d.senior, child: d.child, fat, seed: d.seed, skirt: d.bottom === 'skirt' || longCoat };
    return { parts, dims };
  }
  const NODES = ['root', 'body', 'head', 'armL', 'foreL', 'armR', 'foreR', 'legL', 'shinL', 'legR', 'shinR'];
  function toGltf(parts, dm) {
    const tr = { root: [0, 0, 0], body: [0, dm.hipY, 0], head: [0, dm.chin - dm.hipY, 0], armL: [dm.sx, dm.shY - dm.hipY, 0], armR: [-dm.sx, dm.shY - dm.hipY, 0], foreL: [0, -dm.ua, 0], foreR: [0, -dm.ua, 0],
      legL: [dm.hx, 0, 0], legR: [-dm.hx, 0, 0], shinL: [0, -(dm.hipY - dm.kneeY), 0], shinR: [0, -(dm.hipY - dm.kneeY), 0] };
    const kids = { root: ['body'], body: ['head', 'armL', 'armR', 'legL', 'legR'], armL: ['foreL'], armR: ['foreR'], legL: ['shinL'], legR: ['shinR'] };
    let total = 0; for (const n of NODES) total += parts[n].p.length * 3;
    const f = new Float32Array(total), nodes = [], meshes = [], views = [], acc = []; let o = 0;
    NODES.forEach((name, k) => { const P = parts[name], n = P.p.length / 3; const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
      for (let i = 0; i < n * 3; i++) { const q = i % 3, v = P.p[i]; if (v < mn[q]) mn[q] = v; if (v > mx[q]) mx[q] = v; }
      const b = views.length; for (const arr of [P.p, P.n, P.c]) { f.set(arr, o); views.push({ buffer: 0, byteOffset: o * 4, byteLength: n * 12, target: 34962 }); o += n * 3; }
      acc.push({ bufferView: b, componentType: 5126, count: n, type: 'VEC3', min: mn, max: mx }, { bufferView: b + 1, componentType: 5126, count: n, type: 'VEC3' }, { bufferView: b + 2, componentType: 5126, count: n, type: 'VEC3' });
      meshes.push({ primitives: [{ attributes: { POSITION: b, NORMAL: b + 1, COLOR_0: b + 2 }, material: 0, mode: 4 }] });
      const nd = { name, mesh: k, translation: tr[name] }; if (kids[name]) nd.children = kids[name].map(c => NODES.indexOf(c)); nodes.push(nd); });
    const u8 = new Uint8Array(f.buffer); let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    const g = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes, meshes,
      materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 }, doubleSided: true }],
      buffers: [{ uri: 'data:application/octet-stream;base64,' + btoa(bin), byteLength: u8.length }], bufferViews: views, accessors: acc };
    return { url: URL.createObjectURL(new Blob([JSON.stringify(g)], { type: 'model/gltf+json' })), tris: total / 27 };
  }
  const urls = new Map();
  H.url = d => { let u = urls.get(d.key); if (!u) { const b = build(d), g = toGltf(b.parts, b.dims); u = { url: g.url, dims: b.dims, tris: g.tris }; urls.set(d.key, u); } return u.url; };
  H.info = d => { H.url(d); return urls.get(d.key); };

  // ------------------------------------------------------------------ posing
  H.bind = (m, d) => { const j = {}; for (const n of NODES) { j[n] = m.getNode(n); if (!j[n]) return false; } m._hj = j; m._hd = H.info(d).dims; return true; };
  H.state = () => ({ phase: Math.random(), w: 0, look: 0, t: Math.random() * 60, v: 0 });
  let M4 = null;
  function setNode(node, tx, ty, tz, rx, ry, rz) {   // matrix = T · Ry · Rx · Rz  (column-major)
    if (!M4) M4 = new Cesium.Matrix4();
    const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
    M4[0] = cy * cz + sy * sx * sz; M4[1] = cx * sz; M4[2] = -sy * cz + cy * sx * sz; M4[3] = 0;
    M4[4] = -cy * sz + sy * sx * cz; M4[5] = cx * cz; M4[6] = sy * sz + cy * sx * cz; M4[7] = 0;
    M4[8] = sy * cx; M4[9] = -sx; M4[10] = cy * cx; M4[11] = 0;
    M4[12] = tx; M4[13] = ty; M4[14] = tz; M4[15] = 1; node.matrix = M4;
  }
  // step length (m) for a walking speed: ~0.41 × height at a normal pace, longer when hurrying, shorter for seniors
  H.stepLength = (dm, v) => dm.h * clamp(0.24 + 0.125 * v / Math.sqrt(dm.h / 1.7), 0.2, 0.56) * (dm.senior ? 0.85 : 1);
  H.pose = (m, st, dt, v, look = 0) => {
    const j = m._hj, dm = m._hd; if (!j) return;
    const h = dm.h; st.t += dt; st.v += (v - st.v) * Math.min(1, dt * 8); const vv = st.v;
    const step = H.stepLength(dm, Math.max(vv, 0.3)); st.phase = (st.phase + v * dt / (2 * step)) % 1;
    const w = st.w += (clamp(vv / 0.35, 0, 1) - st.w) * Math.min(1, dt * 6);
    st.look += clamp(look - st.look, -5.5 * dt, 5.5 * dt);
    const th = st.phase * 2 * Math.PI, sn = Math.sin(th), cs = Math.cos(th);
    const A = Math.asin(clamp(step / (2 * dm.legLen), 0, 0.75)) * w;
    // hip swing: mostly linear in time while the foot is on the ground (no sliding), eased at the ends
    const tri = x => { const p = ((x / (2 * Math.PI)) % 1 + 1) % 1; return p < 0.25 ? p * 4 : p < 0.75 ? 2 - p * 4 : p * 4 - 4; }, sw = x => 0.65 * tri(x) + 0.35 * Math.sin(x);
    const hipL = A * sw(th), hipR = -hipL, kMax = clamp(A * 2.6, 0, 1.15);
    const knee = c => 0.05 * w + kMax * (c > 0 ? c * c : 0) + (c < 0 ? 0.1 * w * c * c * 0 : 0);
    const kL = knee(cs), kR = knee(-cs);
    const idle = 1 - w, sway = Math.sin(st.t * 0.9 + dm.seed), breath = Math.sin(st.t * 1.7 + dm.seed * 2);
    const bob = -dm.legLen * (1 - Math.cos(A * sn)) + 0.004 * h * w * Math.cos(2 * th), lean = (dm.senior ? 0.12 : 0.03) + 0.035 * w * clamp(vv / 1.4, 0, 2);
    const shiftX = idle * 0.014 * h * sway - w * 0.012 * h * sn, roll = idle * 0.02 * sway - w * 0.025 * sn, twist = w * 0.07 * sn;
    setNode(j.body, shiftX, dm.hipY + bob - idle * 0.004 * h * (1 - Math.abs(sway)), 0, lean, twist, roll);
    setNode(j.head, 0, dm.chin - dm.hipY, 0, -lean * 0.8 + idle * 0.02 * breath, -st.look - twist * 0.8, -roll);
    // legs: forward flex = rotation by -angle about x; knees bend backwards (+). Counter the torso lean / twist so the feet track straight.
    const thL = dm.hipY - dm.kneeY;
    setNode(j.legL, dm.hx, 0, 0, -hipL - lean + 0.5 * kL * 0.35, -twist, -roll); setNode(j.shinL, 0, -thL, 0, kL, 0, 0);
    setNode(j.legR, -dm.hx, 0, 0, -hipR - lean + 0.5 * kR * 0.35, -twist, -roll); setNode(j.shinR, 0, -thL, 0, kR, 0, 0);
    // arms: swing against the legs, elbows slightly bent, a little away from the body
    const sy = dm.shY - dm.hipY, ab = 0.07 + (dm.fat > 1 ? 0.05 : 0), as = (dm.child ? 1.15 : dm.senior ? 0.6 : 0.95) * A;
    const aL = -as * sn, aR = as * sn, e0 = 0.16 + 0.1 * w;
    if (dm.umb) { setNode(j.armL, dm.sx, sy, 0, -dm.umb.a1 - lean, 0, 0.04); setNode(j.foreL, 0, -dm.ua, 0, -dm.umb.a2, 0, 0); }
    else { setNode(j.armL, dm.sx, sy, 0, -aL - lean + idle * 0.02 * sway, 0, ab); setNode(j.foreL, 0, -dm.ua, 0, -(e0 + 0.45 * Math.max(0, aL)), 0, 0); }
    const bg = dm.bagHand ? 0.3 : 1;
    setNode(j.armR, -dm.sx, sy, 0, -aR * bg - lean - idle * 0.02 * sway, 0, -ab); setNode(j.foreR, 0, -dm.ua, 0, -(e0 * bg + 0.45 * bg * Math.max(0, aR)), 0, 0);
  };
})();
