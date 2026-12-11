# M-2 Motorway Rush — Unreal Engine 5 port (branch `claude/wonderful-cori-llytcl`)

`main` is untouched. The browser game (Three.js) keeps working; this branch adds `unreal/` and `tools/export-route-ue.mjs`.

## Routes (each one 5–10 minutes of play)
Game pace today: 1 real km = 100 game m (1:10), full 336.8 km ≈ 11 min, so the motorway runs ≈ 30 km of real road per minute.
Time = (real km ÷ 10) ÷ speed, because only the distance is compressed, not the speed. At the motorway's observed pace 5–10 min = 153–306 km.
Mountain at ~45 km/h average: 5–10 min = 37–75 km. Offroad at ~30 km/h average: 5–10 min = 25–50 km.

| # | Route | Terrain | Real length | Target time | Data status |
|---|---|---|---|---|---|
| 1 | **Motorway: Sial Mor → Chakri** (Chenab-side plains, Bhera, Jhelum, Salt Range climb, Kallar Kahar, Soan) | M-2, 3 lanes, fast traffic | 178.3 km, +808 m, 35 bridges | ≈ 5.8 min (extend to ≈ 250 km for ≈ 8 min if wanted) | **exported** (`unreal/Data/motorway_route.*`) |
| 2 | **Mountain: Islamabad → Murree → Nathia Gali** (hairpins, steep grades, fog, tunnels/cliffs) | narrow 2-lane, slow traffic | ≈ 60 km | ≈ 8 min at ~45 km/h avg | needs OSM + SRTM export (same pipeline as the M-2 profile) |
| 3 | **Offroad: Cholistan / Salt Range dirt tracks** (sand, rock, dry riverbed, villages, donkey carts) | unpaved, no lane traffic | ≈ 40 km | ≈ 8 min at ~30 km/h avg | needs OSM tracks + SRTM; track is partly hand-authored |
The existing short **Salt Range** slice (51.3 km, ≈ 2 min, `unreal/Data/salt_range_route.*`) stays as a quick-play option.
Route and duration numbers for 2 and 3 are estimates until their data is exported; the exporter takes any km range:
`node tools/export-route-ue.mjs <fromKm> <toKm> <outDir> <name>`.
Routes 2 and 3 are not on the M-2, so they need a new source profile built from OpenStreetMap and SRTM. The browser game's data tools reached those sources earlier. I have not checked that this container can reach them.

## Size budget: all three routes under 20 GB (target 14–16 GB)
Shared content is built once and reused by every route, which is what keeps the total low.
| Item | Size |
|---|---|
| Engine runtime + plugins (stripped) | 0.5 GB |
| **Shared:** vehicles (~20 cars/trucks/coaches/bikes/horse, LODs, 2K textures, 4K for player car only) | 3 GB |
| **Shared:** pedestrians, animals, props, VFX, sky/HDRI/weather, UI | 2 GB |
| **Shared:** audio (engines, crashes, ambience, Opus/Ogg) | 0.5 GB |
| **Shared:** materials, shaders, pak overhead | 1 GB |
| Route 1 motorway (178 km corridor landscape, road kit, bridges, toll/service areas, trees) | 3 GB |
| Route 2 mountain (denser terrain, rock/cliff meshes, pine forest, mist) | 2.5–3 GB |
| Route 3 offroad (terrain, sand/dirt/rock materials, village props) | 2–2.5 GB |
| **Total** | **≈ 15–17 GB, hard cap 20 GB** |
How the cap holds: World Partition landscape streamed along the road corridor only (not a full-world map), 2K BC7/BC5 textures,
no 8K, Nanite for rocks/buildings only, instanced foliage, shared material atlas for traffic, Oodle compression, shipping cook.
Route 2 and 3 can ship as separate downloadable packs, so the base install is ≈ 9 GB and nobody needs all 17 GB at once.
Size is measured at the end of every milestone (`-cook -pak` + Size Map); anything above 18 GB total blocks the next milestone.

## "Make it faster"
- **Faster to build:** reuse one codebase and one asset set for three routes; build the motorway first, then add routes as data + a terrain pass, not as new games.
- **Faster to run:** Nanite + LODs, route chunks streamed along the road, instanced traffic, HLOD for distant terrain, 60 fps target on a mid GPU (RTX 3060 class), medium/low presets for weaker PCs.

## Milestones and time (1 developer + Claude, UE 5.5+ installed locally)
| # | Milestone | Time |
|---|---|---|
| 0 | Plan, route exporter, motorway + Salt Range data | **done** |
| 1 | UE project, spline import, road kit, Landscape from SRTM (route 1) | 1–1.5 wk |
| 2 | Player vehicle (Chaos), camera modes, input, HUD | 1.5–2 wk |
| 3 | Traffic AI, trucks/carts/dogs, crash + damage → **playable motorway slice** | 2 wk |
| 4 | Convert and re-texture the 67 glb assets, pedestrians, service areas, toll, police | 2–3 wk |
| 5 | Lumen, weather/time of day, audio, VFX | 1.5–2 wk |
| 6 | Route 2 Mountain: data export, terrain, hairpins, fog, slow traffic | 3 wk |
| 7 | Route 3 Offroad: data + hand-authored track, surface physics (sand/dirt), no-lane traffic | 3 wk |
| 8 | 8-player multiplayer (UE replication + dedicated server) | 2–3 wk |
| 9 | Optimise, size pass (<20 GB), bug fixing, Windows packaging | 2 wk |
**Playable motorway slice ≈ 5 weeks. All three routes + multiplayer ≈ 21–26 weeks (about 5–6 months).** The longer 5–10 min routes add roughly 1 week of terrain and content work.
Cut options if you need it sooner: ship motorway + mountain only (≈ 18 weeks), or defer multiplayer (−2–3 weeks).

## "Fix all issues"
All 50 JS files plus server and tools pass `node --check`, and there are no TODO/FIXME markers. Runtime bugs need the game running
(`npm install && npm start`). Known issues will be listed in `unreal/ISSUES.md` once confirmed.

## What this container can and cannot do
Unreal Engine is not installed here and is not downloadable through this network, so I cannot compile or run the UE project here.
Here I can: write the plan, Node data/export/asset-conversion tools, C++ source and config, and fix browser-game bugs (tested with Playwright).
UE editor steps (import, Landscape, packaging) run on your machine.
