// Shared route geometry for the tools (same maths as the app).
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../routes.js', import.meta.url), 'utf8');
export const ROUTES = JSON.parse(src.slice(src.indexOf('['), src.lastIndexOf(']') + 1));
const toRad = d => d * Math.PI / 180;
export function dist(a, b) { const R = 6371000, dLat = toRad(b[1] - a[1]), dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
export function bearing(a, b) { const y = Math.sin(toRad(b[0] - a[0])) * Math.cos(toRad(b[1]));
  const x = Math.cos(toRad(a[1])) * Math.sin(toRad(b[1])) - Math.sin(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.cos(toRad(b[0] - a[0]));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360; }
export function route(id) { const r = ROUTES.find(r => r.id === id || String(ROUTES.indexOf(r) + 1) === String(id));
  if (!r) throw new Error('unknown route ' + id + ' (ids: ' + ROUTES.map(r => r.id).join(', ') + ')');
  if (!r._cum) { r._cum = [0]; for (let i = 1; i < r.line.length; i++) r._cum.push(r._cum[i - 1] + dist(r.line[i - 1], r.line[i])); r._len = r._cum.at(-1); }
  return r; }
export function pointAt(r, d) { const c = r._cum, L = r.line; d = Math.max(0, Math.min(d, r._len));
  let lo = 0, hi = c.length - 1; while (lo < hi - 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; }
  const t = (d - c[lo]) / ((c[hi] - c[lo]) || 1); return [L[lo][0] + (L[hi][0] - L[lo][0]) * t, L[lo][1] + (L[hi][1] - L[lo][1]) * t]; }
// heading of travel at d: direction of the incoming 15 m (what a driver at d faces)
export function headingAt(r, d) { return d < 15 ? bearing(pointAt(r, 0), pointAt(r, 15)) : bearing(pointAt(r, d - 15), pointAt(r, d)); }
export const svUrl = (p, h, pitch = -3) => `https://www.google.com/maps/embed?origin=mfe&pb=!6m7!1m6!2m2!1d${p[1].toFixed(6)}!2d${p[0].toFixed(6)}!3f${(((h % 360) + 360) % 360).toFixed(1)}!4f${pitch}!5f0.78`;
