# Spike: making the 3D drive look like the real Cossonay

Question: can the 3D practice app look true enough to reality that the learner gets their bearings in the game as on the road?

## Short answer

- **Done (no key, no cost):** `facades.js` turns the grey swissBUILDINGS3D blocks into plastered houses with windows, shutters, doors and the **real roofs** (from the swisstopo aerial photo); `landmarks.js` adds the **real shop/restaurant/bank/bus-stop names** from OpenStreetMap as street signboards, plus hedges, walls, fountains, pavements and church beacons. Both are now switched on in `3d/index.html` (`?facades=0` / `?landmarks=0` to disable).
- **Real vs decoration:** real = building shapes, roofs, business names and positions, hedges, fountains, bus stops. Decoration = wall colours, window positions, doors.
- **Only route to real facades:** Google Photorealistic 3D Tiles — needs a Google Cloud key with billing from the learner (free at this usage), ~30–45 min to wire in; Cossonay coverage and eye-level quality unverified.
- **Street View photos as facade textures:** not allowed by Google's terms and days of work. The Street View trainer stays the true-to-life reference.

## Comparison (recognisability 1 = anonymous blocks, 5 = like the photo)

| Option | Recognisability at street level | Feasible | Effort | Cost / licence | Main risks |
|---|---|---|---|---|---|
| Before (grey blocks) | 1 — `shots/before-d900.png` | – | – | free | – |
| **d) Procedural village look** (`facades.js`) | 3 — `shots/after-d900.png`, `shots/after-d960L-35.png`, `shots/roofs-aerial.png` | **Yes (integrated)** | done | free (© swisstopo) | invented facades; plinth band too tall in places; untested on a real GPU; mosaic rebuild every ~105 m |
| **e) OSM landmarks** (`landmarks.js`) | +1 on top of d) in the old town | **Yes (integrated)** | done; data covers Cossonay town only | free (© OpenStreetMap contributors, ODbL) | signs show through walls within 140 m; sign at the OSM point, not the shop front |
| a) Google Photorealistic 3D Tiles | est. 3–4 at eye height, 5 from above (not tested) | needs learner's key | ~30–45 min | free < 1,000 loads/month, then USD 6/1,000; billing required | coverage unverified; smeared facades at eye height; overlays need re-aligning; no caching; Google logo |
| b) Richer swisstopo / open data | no gain | No | – | free | nothing textured exists |
| c) Street View photos on facades | 5 square-on, 2 occluded (paper only) | No | days | not permitted by Street View terms | licence, occlusion, alignment |
| f) Gaussian splats / own photogrammetry | 5 | No | own video + GPU hours | free tools | no capture exists |

## d) Procedural look — how it works
One Cesium `CustomShader` on `SIM.buildings`: roofs sample the SWISSIMAGE aerial photo straight down (5×5 mosaic of level-18 tiles following the car, level-16 mosaic for far roofs); walls get a plaster colour per building (hash of feature id), a plinth, window rows every 2.8 m with frames and shutters, doors on some bays; ground height from a 64×64 height texture refreshed every 4 s.
Known defects: plinth ~2 m tall on some walls at d=900 (ground-height estimate), windows not aligned to wall corners, rows follow the slope on hills.

## e) Landmarks — what is drawn (bbox 46.610–46.620 N, 6.500–6.514 E)
67 named shops/restaurants/banks/post/town hall/pharmacy signboards, 217 hedges, 8 walls/fences, 10 fountains, 12 bus stops, 33 pavements, 2 church beacons. Not in OSM here: street lamps, kerbs (none invented). Other villages need a wider Overpass extract.

## a) Google 3D Tiles — what the learner would need
1. Check coverage: Google Earth web at 46.615 N, 6.507 E, tilt the view — do the houses stand up as textured 3D?
2. If yes: a Google Cloud project with billing, "Map Tiles API" enabled, an API key restricted to `http://127.0.0.1:8765/*` (Swiss billing address fine).
3. Integration: `Cesium.GoogleMaps.defaultApiKey = key; const g = await Cesium.createGooglePhotorealistic3DTileset(undefined, { showCreditsOnScreen: true }); scene.primitives.add(g);` hide buildings/trees/tlm/globe, keep swisstopo terrain for `groundAt`, re-drape overlays (`ClassificationType.CESIUM_3D_TILE`), behind `?google=1`.

## b) Open data checked
geo.admin 3D layers (buildings/vegetation/TLM, all already used) have no textures; STAC: swissBUILDINGS3D 2.0/3.0 (file downloads), swissSURFACE3D (LAS), solar suitability; no oblique imagery. OSM around Cossonay: building:colour 0, roof:colour 0, roof:shape 66, building:levels 139.

## f) Other idea
Picture-in-picture Street View embed in the 3D app at the current position (~30 min): real facades beside the 3D view, no licence issue.

## Files
`facades.js`, `landmarks.js`, `landmarks-data.json`, `index.html` (test page), `shots/` (before/after/Street View references).
