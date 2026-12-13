// Builds tiles off the main thread: fetches the road graph once, then for each request fetches the tile file, runs the pure
// geometry code (build.js) and hands back typed arrays + the land-use picture as transferables (no copies).
import { expandGraph, makeTile } from './build.js';
let roads = null, ready = null;
onmessage = async e => { const m = e.data;
  try {
    if (m.type === 'init') { ready = fetch(m.graph).then(r => r.json()).then(g => { roads = expandGraph(g).roads; }); await ready; postMessage({ type: 'ready' }); }
    else if (m.type === 'tile') { await ready; const [o, tr] = await makeTile(m.url, i => roads[i]); postMessage({ type: 'tile', key: m.key, tile: o }, tr); }
  } catch (err) { postMessage({ type: 'error', key: m.key, message: String(err && err.stack || err) }); }
};
