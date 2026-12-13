// The world for the Three.js renderer (3d/next/) is baked as tiles now: this name is kept so the old command still works.
//   node tools/next-bake.mjs   ==   node tools/next-bake-tiles.mjs
// (The first prototype baked one 1 x 1.5 km area into 3d/next/world.json; that file is no longer read.)
await import('./next-bake-tiles.mjs');
