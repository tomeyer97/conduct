// Merges data/advice/part-*.json (per-frame coaching from the review agents) into advice.js for the app.
// Advice is keyed by position + heading, so the app finds it from wherever the car is (any route, any step size).
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const here = new URL('..', import.meta.url).pathname;
const { frames } = JSON.parse(readFileSync(here + 'data/frames.json'));
const ranges = [], pts = []; let bad = 0;
for (const f of readdirSync(here + 'data/advice').filter(f => /^part-\d+\.json$/.test(f)).sort()) {
  let A; try { A = JSON.parse(readFileSync(here + 'data/advice/' + f)); } catch (e) { console.error('skip', f, e.message); bad++; continue; }
  for (const a of A) {
    if (!(a.from <= a.to) || !a.keep) continue;
    const k = ranges.length;
    ranges.push({ keep: String(a.keep).replace(/\s*km\/h/i, ''), do: a.do || '', look: a.look || '', aoi: (a.aoi || []).slice(0, 2), sev: a.sev || 1, quiet: !!a.quiet });
    for (let i = a.from; i <= a.to; i++) { const fr = frames[i]; if (fr) pts.push([fr.lat, fr.lon, fr.h, k]); }
  }
}
writeFileSync(here + 'advice.js', 'window.ADVICE = ' + JSON.stringify({ ranges, pts }) + ';\n');
console.log(`advice.js: ${ranges.length} ranges, ${pts.length}/${frames.length} frames covered${bad ? `, ${bad} unreadable part files` : ''}`);
