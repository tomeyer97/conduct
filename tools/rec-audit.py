#!/usr/bin/env python3
"""Recording audit: hunt for sim bugs / tuning issues in recordings/*.json (3d/telemetry.js format).
   python3 tools/rec-audit.py [name-substring ...]      (default: all recordings)
Per drive: faults/warnings grouped by text with positions, plus automatic suspicion flags:
  STILL   fault while the learner had been standing still (v<0.5 for 2 s) -> likely an AI / judge bug
  RIGHT   'oncoming lane' / 'keep right' while side >= 1.0 m right of the map centreline (minus centre-fix not known here)
  REPEAT  same fault text >= 3 times within 60 s -> spam / missing cooldown
  JUMP    fault within 3 s after a jump / route change -> teleport artefact
  AUTO    fault while autopilot on
plus fps by speed and per-fault context (speed, limit, lane side, signal)."""
import json, sys, bisect, glob, os, re, collections, statistics as st
here = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'recordings')
pats = sys.argv[1:]
files = sorted(glob.glob(os.path.join(here, '2*.json')))
if pats: files = [f for f in files if any(p in f for p in pats)]
norm = lambda t: re.sub(r'\d+(\.\d+)?', '#', t)[:90]
for f in files:
    j = json.load(open(f)); m = j['meta']; s = j['samples']; T = s['t']; ev = j['events']
    if len(T) < 20: continue
    print(f"\n=== {os.path.basename(f)[:-5]}  {m['route']['name'][:60]}  {m['duration']:.0f}s  {m['km']:.1f} km")
    def at(t): i = min(len(T) - 1, max(0, bisect.bisect_left(T, t))); return i
    jumps = [e['t'] for e in ev if e['type'] in ('jump', 'start') or (e['type'] == 'scenario' and 'route' in e)]
    auto = [(e['t'], e.get('on')) for e in ev if e['type'] == 'mode' and 'auto' in json.dumps(e)]
    bad = [e for e in ev if e['type'] == 'toast' and (e.get('cls') == 's3' or (e.get('text') or '').startswith('⚠'))]
    groups = collections.defaultdict(list)
    for e in bad:
        i = at(e['t']); i0 = at(e['t'] - 2)
        still = max(s['v'][i0:i + 1] or [0]) < 0.5
        flags = []
        if still and e.get('cls') == 's3': flags.append('STILL')
        if re.search(r'oncoming lane|keep right|left of the centre', e['text'], re.I) and (s['side'][i] or 0) >= 1.0: flags.append('RIGHT')
        if any(0 <= e['t'] - jt < 3 for jt in jumps): flags.append('JUMP')
        groups[(e.get('cls') or 'warn', norm(e['text']))].append((e['t'], s['d'][i], s['v'][i] * 3.6, s['lim'][i], s['side'][i], s['sig'][i], flags))
    rows = sorted(groups.items(), key=lambda kv: -len(kv[1]))
    for (cls, txt), L in rows:
        rep = any(sum(1 for y in L if 0 <= y[0] - x[0] <= 60) >= 3 for x in L)
        fl = collections.Counter(f for x in L for f in x[6]); tag = ' '.join(f'{k}x{v}' for k, v in fl.items()) + (' REPEAT' if rep else '')
        print(f"  {len(L):3d} [{'FAULT' if cls == 's3' else 'warn '}] {txt}  {tag}")
        for x in L[:4]: print(f"        t={x[0]:7.1f} d={x[1]:6.0f} {x[2]:3.0f}km/h lim={x[3]} side={x[4]} sig={x[5]} {' '.join(x[6])}")
    fps = [(a, b) for a, b in zip(s['fps'], s['v']) if a]
    mv = [a for a, b in fps if b > 8]
    if mv: print(f"  fps moving: median {st.median(mv):.0f}  p10 {sorted(mv)[len(mv) // 10]:.0f}")
