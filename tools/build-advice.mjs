// Merges data/advice/part-*.json (per-frame coaching from the review agents) into advice.js for the app.
// Advice is keyed by position + heading, so the app finds it from wherever the car is (any route, any step size).
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const here = new URL('..', import.meta.url).pathname;
const { frames } = JSON.parse(readFileSync(here + 'data/frames.json'));
const ranges = [], pts = []; let bad = 0, clamped = 0;
const overrides = (() => { try { return JSON.parse(readFileSync(here + 'data/advice-overrides.json')); } catch { return []; } })();
const scrub = t => String(t || '').replace(/Cinq-Sols/g, 'Cinq-Sous').replace(/\s*\((?:[^)]*\b(?:app|data|label|frame|osm|lead)\b[^)]*)\)/gi, '').trim();   // reviewer notes never reach the learner
// the coach must never advise above the limit the roundel shows (limit of the frame's route at its distance)
const R = JSON.parse((s => s.slice(s.indexOf('['), s.lastIndexOf(']') + 1))(readFileSync(here + 'routes.js', 'utf8')));
const limitAt = fr => { const r = R.find(x => x.id === fr.route); let v = null; for (const s of r?.speed || []) if (s.d <= fr.d + 5) v = s.v; return v; };
function clampKeep(keep, lim) {
  if (!lim) return keep; const nums = String(keep).match(/\d+/g); if (!nums) return keep;
  const hi = Math.max(...nums.map(Number)); if (hi <= lim) return keep;
  clamped++; return `${Math.max(lim - 10, 0)}–${lim}`;
}
for (const f of readdirSync(here + 'data/advice').filter(f => /^part-\d+\.json$/.test(f)).sort()) {
  let A; try { A = JSON.parse(readFileSync(here + 'data/advice/' + f)); } catch (e) { console.error('skip', f, e.message); bad++; continue; }
  for (const a of A) {
    if (!(a.from <= a.to) || !a.keep) continue;
    const k = ranges.length;
    const lim = Math.min(...[...Array(a.to - a.from + 1)].map((_, j) => frames[a.from + j]).filter(Boolean).map(limitAt).filter(Boolean), 999);
    const nod = t => String(t || '').replace(/\b(is|are)\s+(in |about |approx\.? |~)?\d+(\.\d+)? ?(m|km)\b( ahead| away)?/gi, '$1 ahead').replace(/\s*\b(in )?(about |approx\.? |~)?\d+(\.\d+)? ?(m|km)\b( ahead| away| later)?/gi, '').replace(/\s+([,;:.])/g, '$1').replace(/\s{2,}/g, ' ').trim();
    for (const o of overrides) if ((a.do || '').includes(o.match)) { if (o.do) a.do = o.do; if (o.look) a.look = o.look; if (o.aoi) a.aoi = o.aoi; if (o.keep) a.keep = o.keep; }
    a.aoi = (a.aoi || []).map(x => ({ ...x, text: scrub(x.text) }));
    ranges.push({ keep: clampKeep(String(a.keep).replace(/\s*km\/h/i, ''), lim < 999 ? lim : null), do: scrub(nod(a.do)), look: scrub(nod(a.look)), aoi: (a.aoi || []).slice(0, 2), sev: a.sev || 1, quiet: !!a.quiet });
    for (let i = a.from; i <= a.to; i++) { const fr = frames[i]; if (fr) pts.push([fr.lat, fr.lon, fr.h, k, fr.h50 ?? -1]); }
  }
}
writeFileSync(here + 'advice.js', 'window.ADVICE = ' + JSON.stringify({ ranges, pts }) + ';\n');
console.log(`advice.js: ${ranges.length} ranges, ${pts.length}/${frames.length} frames covered, ${clamped} keep values clamped to the limit${bad ? `, ${bad} unreadable part files` : ''}`);
