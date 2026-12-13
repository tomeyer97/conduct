# Task: read Street View contact sheets of road junctions (canton Vaud, Switzerland) and record who has priority

A learner driver has the Swiss practical exam tomorrow. For each junction on the exam routes we took Street View screenshots
(contact sheets, JPEG, 3 tiles per row, each tile captioned in yellow). You READ the sheets assigned to you (Read tool on the JPEG)
and write one JSON record per junction. Do NOT take new screenshots, do NOT launch a browser, do NOT edit any project file.
Only write your one output JSON file. Be honest about what you cannot see: a wrong confident answer is worse than "unknown".

## Tiles
- "A approach 45 m before", "B approach 16 m before": the LEARNER's view driving toward the junction (direction of travel).
- "C<i> FROM side road <side> "<name>" 24 m out, looking at junction": camera placed on side road i, looking TOWARD the junction, i.e. what a
  driver coming out of that side road sees (their give-way sign / STOP / teeth would face this camera). CAUTION: if the side road has no
  Street View coverage the camera snaps to the nearest panorama (often on the main road itself): then the tile does not show the side
  road approach. Check the address box at top-left of the tile and the scene; say so.
- "D<i> from main road looking INTO <side> "<name>"": camera on the learner's road at the junction, looking into side road i. Here you see
  the road surface at the mouth of the side road (teeth / line) and the BACK of any sign facing side-road drivers (an inverted triangle
  seen from behind = give-way sign back; octagon = STOP back).
- "Z approach 90 m before", "Y 12 m after, looking back": used when the junction has no public side arm in our data (route turn, roundabout…).

## What to look for (Swiss signs)
- Learner's own approach: STOP (3.01 octagon + thick solid stop line + "STOP" painted), give way (3.02 inverted red-bordered triangle; row of
  white triangles "shark teeth" across the lane = ligne d'attente), priority road (3.03 yellow diamond with white border) / end of priority
  road (3.04, diamond with black diagonal stripes), warning "junction with priority to the right" (1.22? red-bordered triangle with a black X /
  cross of equal arms), warning "junction with a non-priority side road" (triangle with thick vertical arrow and thin crossbar), roundabout
  (blue disc with 3 arrows + give way), Zone 30 / zone 20 entry or exit signs, mini-roundabout, traffic lights.
- Each side road: give-way sign, STOP, shark teeth or a stop line at its mouth; OR it is clearly not a public road with normal priority:
  a driveway / car park / farm or field track / private yard / a road that reaches the main road across a continuous pavement or lowered
  kerb ("trottoir traversant") — all of those must give way to everyone (OCR art. 15 al. 3).
  NOTE: a plain dashed white edge line running across the mouth of the side road (continuation of the main road's edge marking) is NOT a
  give-way marking by itself. Mention it, but look for teeth or a sign.
- Rule: no sign and no teeth on ANY arm, and the side road is a normal public road => priorité de droite: whoever comes from the right goes first.

## Verdict (from the LEARNER's direction of travel given in the info file: `hIn` heading, `turn`, `uses`)
- "MAIN": learner has priority over the side road(s) (side road has give-way/STOP/teeth, or learner's road has the diamond, or side road is a driveway/track/over the kerb).
- "PR": unsigned junction and there is a public road on the learner's RIGHT (or the learner turns left across an unsigned arm): learner must give way to the right.
- "PR_LEFT": unsigned junction, but the only public side road is on the learner's LEFT (it must give way to the learner).
- "YIELD": learner has a give-way sign / teeth (not a roundabout).
- "STOP": learner has a STOP.
- "ROUNDABOUT": learner enters a roundabout / mini-roundabout (give way to traffic already on it, from the left). Say if give-way sign + teeth visible.
- "LIGHTS": traffic signals.
- "NONE": not really a junction for the learner (e.g. motorway, a road that just continues, sheet shows no side road).
- "UNKNOWN": cannot tell from these tiles (say exactly what view would settle it).

## Output: write a JSON array to the output path given to you; one object per junction:
{ "n": <junction number>, "verdict": "...", "confidence": 0..1,
  "own": "what signs/markings face the learner on the approach (or 'none seen')",
  "arms": [ { "name": "...", "side": "right|left|ahead", "marking": "give_way_sign|teeth|sign+teeth|stop|none_seen|not_public(driveway/track/kerb)|not_visible", "evidence": "tile C1: ...; tile D1: ..." } ],
  "signs_seen": ["every relevant sign you can make out on the learner's approach incl. zone 30, crossroads warning, diamond, STOP ahead distance plates"],
  "evidence": "one or two plain sentences: what in which tile supports the verdict",
  "look_for": "one short tip for the learner: what to look at / do there",
  "coverage": "ok | side road has no coverage | imagery old/blurry | tile misplaced",
  "reshoot": "" or "what extra shot would settle it (position/heading)" }
Confidence guide: 0.9+ only when the deciding sign/marking (or its clear absence on a clearly visible arm) is plainly visible; 0.6–0.8 when inferred
(e.g. sign back seen, or side road obviously a track); <=0.5 when guessing.
Work through ALL sheets assigned to you, in order. Keep each record factual and short. When done, reply with a 5-line summary: how many of each verdict,
and the list of junction numbers where your verdict is PR / PR_LEFT / STOP / YIELD / UNKNOWN or differs from the `old` status in the info file
(old: main = we assumed learner has priority; pr/pr_left/likely = we assumed priority to the right; own = learner has own sign; step = route turn).

## SECOND PASS (only if your prompt says "second pass")
Your input file lists junctions that were uncertain after the first pass. For each: `reshootSheet` = new closer / zoomed tiles ("R ..." captions:
approach 28 m zoomed and 7 m; per side road: FROM the side road 11 m and 42 m out looking at the junction, and from the main road looking INTO it, zoomed),
`originalSheet` = the first sheet, `firstPassRecord` = what the first reader concluded (may be null if not yet read). Look at the reshoot sheet (and the
original when useful; you may crop/upscale existing images in a scratch subfolder to read small signs) and write a FULL updated record (same schema) per junction.
Keep the first verdict unless the new tiles change it; raise or lower confidence honestly. A tile may again be misplaced or "No Street View available": say so.
Knowledge note: in Switzerland there is no special road marking that announces priority to the right; decide from signs / teeth / STOP lines / nature of the side road only.

## THIRD PASS (only if your prompt says "third pass") — final adjudication
Lesson from the first pass: give-way teeth at a side-road mouth are often INVISIBLE from the learner's approach and only show from the main road PAST the
junction looking back at the mouth, or from beside it. Example: junction #4 was read as "priorité de droite" (only a dashed edge line seen) but a view from
22 m past the junction plainly showed a row of white triangles across the side road => learner has priority. So "PR" needs positive evidence that the mouth
surface is clearly visible and bare.
Your input lists junctions with: `mouthSheet` (NEW "X ..." tiles: from the main road 20 m AFTER the junction, 9 m AFTER and 20 m BEFORE it, each aimed
at the mouth of one side road, zoomed), `reshootSheet` (closer "R ..." tiles, may be null), `originalSheet`, `firstPassRecord`.
Look at the mouth sheet first, then the others; crop/upscale existing images in your own scratch subfolder when signs or markings are small (python PIL or
ImageMagick if available). Write a FULL final record per junction (same schema as the first pass). Rules:
- teeth / stop line / give-way or STOP sign (front or back) at the side-road mouth => that arm yields.
- learner's own lane: teeth or stop line across it => YIELD / STOP for the learner (check the approach tiles AND any tile looking back at the learner's arm).
- a yellow diamond (3.03) on the learner's road, also seen just after the junction, => learner is on a priority road => MAIN.
- PR / PR_LEFT only if the mouth surface is clearly visible in at least one tile and shows no teeth/line, and no sign is seen; give confidence >= 0.8 only then.
- if tiles are user photospheres, misplaced, or "No Street View available", say so; UNKNOWN is acceptable.
Knowledge note: there is no special road marking for priority to the right in Switzerland.
