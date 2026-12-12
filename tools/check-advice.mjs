// Validates data/advice/<part>.json against its frame range: every frame covered once, fields and lengths ok.
// Usage: node tools/check-advice.mjs <part>   (part = 1..6, ranges in data/frame-parts.json)
import { readFileSync, existsSync } from 'node:fs';
const part = process.argv[2]; const parts = JSON.parse(readFileSync(new URL('../data/frame-parts.json', import.meta.url)));
const P = parts.find(p => String(p.part) === String(part)); if (!P) { console.error('unknown part'); process.exit(1); }
const f = new URL(`../data/advice/part-${part}.json`, import.meta.url);
if (!existsSync(f)) { console.log('no file yet'); process.exit(1); }
const A = JSON.parse(readFileSync(f)); const cov = new Map(); const errs = [];
const words = s => (s || '').trim().split(/\s+/).filter(Boolean).length;
for (const a of A) {
  if (!(a.from <= a.to)) errs.push(`bad range ${a.from}-${a.to}`);
  if (!a.keep) errs.push(`#${a.from}: missing keep`);
  if (!a.quiet && !a.do) errs.push(`#${a.from}: missing do (or set quiet:true)`);
  if (words(a.do) > 16) errs.push(`#${a.from}: do > 16 words`);
  if (words(a.look) > 12) errs.push(`#${a.from}: look > 12 words`);
  for (const x of a.aoi || []) if (words(x.text) > 12) errs.push(`#${a.from}: aoi text > 12 words`);
  if (![1, 2, 3].includes(a.sev ?? 1)) errs.push(`#${a.from}: sev must be 1-3`);
  for (let k = a.from; k <= a.to; k++) { if (cov.has(k)) errs.push(`#${k} covered twice`); cov.set(k, 1); }
}
const missing = []; for (let k = P.from; k <= P.to; k++) if (!cov.has(k)) missing.push(k);
const outside = [...cov.keys()].filter(k => k < P.from || k > P.to);
console.log(`part ${part}: frames ${P.from}-${P.to} (${P.to - P.from + 1}), covered ${cov.size - outside.length}, missing ${missing.length}${missing.length ? ' e.g. ' + missing.slice(0, 12).join(',') : ''}, outside ${outside.length}`);
if (errs.length) console.log(errs.slice(0, 30).join('\n')); else console.log('fields ok');
