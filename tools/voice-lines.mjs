// Generates the examiner voice with ElevenLabs: every French direction line of every route + the examiner
// reactions (data/examiner-lines.json). Writes voice/<hash>.mp3 and voice/manifest.json ({ text: file }).
// Usage: node tools/voice-lines.mjs [--list] [--voice <voiceId>] [--model eleven_multilingual_v2|eleven_flash_v2_5]
//   --list  only prints the lines and the character count (no API calls, no cost)
// API key: ~/.config/elevenlabs/api_key (never printed). Already generated lines are skipped (idempotent).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
const root = new URL('..', import.meta.url).pathname;
const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const VOICE = opt('--voice') || 'onwK4e9ZLuTAKqWW03F9';            // a deep, calm male premade voice; multilingual model speaks French
const MODEL = opt('--model') || 'eleven_multilingual_v2';
// load routes + the phrase builder exactly as the apps use them
global.window = {}; global.localStorage = { getItem: () => null, setItem() {} }; global.document = { scripts: [] }; global.performance = global.performance || { now: () => Date.now() };
eval(readFileSync(root + 'routes.js', 'utf8')); eval(readFileSync(root + 'voice-fr.js', 'utf8'));
const V = window.VOICE_FR, lines = new Set();
for (const r of window.ROUTES) {
  const raw = r.steps.filter(s => s.type !== 'depart');                    // 3D uses the raw turns
  raw.forEach((t, k) => lines.add(V.phrase(t, raw, k)));
  // the Street View trainer merges close turns: same consolidation as index.html prep()
  const road = s => s.name || (s.ref ? s.ref.split(';')[0].trim() : '');
  const turns = [];
  raw.forEach((s, k) => { const prev = turns[turns.length - 1], nx = raw[k + 1];
    if (s.type === 'on ramp' && nx && nx.type === 'merge' && nx.d - s.d < 800) { nx._ramp = s.d; s._merge = nx; }
    if (prev && s.d - prev.d < 40 && /turn|end of road/.test(prev.type) && /turn|end of road/.test(s.type) && !prev.exit && !s.exit) { turns[turns.length - 1] = s; return; }
    if (prev && s.d - prev.d < 60 && (s.mod === 'straight' || s.type === 'fork' || s.type === 'continue' || s.type === 'arrive' || (road(s) && road(s) === road(prev)))) return;
    turns.push(s); });
  turns.forEach((t, k) => lines.add(V.phrase(t, turns, k)));
}
const EX = JSON.parse(readFileSync(root + 'data/examiner-lines.json', 'utf8'));
for (const [k, arr] of Object.entries(EX)) if (Array.isArray(arr)) arr.forEach(l => lines.add(l));
const all = [...lines].filter(Boolean).sort();
const chars = all.reduce((s, l) => s + l.length, 0);
console.log(`${all.length} lines, ${chars} characters (multilingual_v2 ≈ ${chars} credits, flash ≈ ${Math.ceil(chars / 2)})`);
if (args.includes('--list')) { all.forEach(l => console.log(' ', l)); process.exit(0); }
const KEY = readFileSync(homedir() + '/.config/elevenlabs/api_key', 'utf8').trim();
mkdirSync(root + 'voice', { recursive: true });
const manPath = root + 'voice/manifest.json'; const man = existsSync(manPath) ? JSON.parse(readFileSync(manPath, 'utf8')) : {};
let made = 0, skipped = 0;
for (const text of all) {
  const file = createHash('sha1').update(VOICE + '|' + MODEL + '|' + text).digest('hex').slice(0, 16) + '.mp3';
  if (man[text] === file && existsSync(root + 'voice/' + file)) { skipped++; continue; }
  const shout = /!\s*$|!!|\?!/.test(text);
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}?output_format=mp3_44100_96`, { method: 'POST',
    headers: { 'xi-api-key': KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model_id: MODEL, language_code: MODEL.includes('flash') || MODEL.includes('turbo') ? 'fr' : undefined,
      voice_settings: { stability: shout ? 0.3 : 0.55, similarity_boost: 0.8, style: shout ? 0.55 : 0.15, use_speaker_boost: true } }) });
  if (!res.ok) { const t = await res.text(); console.error(`FAILED (${res.status}) "${text}": ${t.slice(0, 200)}`); if (res.status === 401 || res.status === 402 || /quota/.test(t)) break; continue; }
  writeFileSync(root + 'voice/' + file, Buffer.from(await res.arrayBuffer())); man[text] = file; made++;
  if (made % 10 === 0) { writeFileSync(manPath, JSON.stringify(man, null, 0)); console.log(`… ${made} generated`); }
  await new Promise(r => setTimeout(r, 250));
}
writeFileSync(manPath, JSON.stringify(man, null, 0));
writeFileSync(root + 'voice/manifest.js', 'window.VOICE_MANIFEST = ' + JSON.stringify(man) + ';\n');
console.log(`done: ${made} generated, ${skipped} already there, manifest has ${Object.keys(man).length} lines`);
