# M-2 Motorway Rush — Unreal Engine 5 port (branch `claude/wonderful-cori-llytcl`)

`main` is untouched. The browser game (Three.js) keeps working; this branch adds an `unreal/` folder.

## Scope: reduced route
Full M-2 is 336.8 km. The port uses the game's existing **Salt Range: Lilla → Balkasar** slice
(km 201.25 → 252.52, **51.3 km real**, +692 m climb, max grade 6.8 %, 10 bridges, Kallar Kahar + Simbal + Pir Khara service
areas, Motorway Police checkpoint). It is the most scenic part and is already tuned in `config.js` (`ROUTES.salt`).
Real geometry is exported by `tools/export-route-ue.mjs` → `unreal/Data/salt_range_route.{csv,json}` (done, verified).
Distance scale: start at the game's 1:10 compression (≈5.1 km of road) so speeds/traffic tuning carry over; switch to 1:1 later if wanted.

## Size budget: target ≈ 10–12 GB packaged, hard cap 20 GB
| Item | Budget |
|---|---|
| Engine runtime + plugins (stripped) | 0.5 GB |
| Terrain/landscape (Salt Range, 51 km corridor, World Partition) | 1.5–2 GB |
| Road, barriers, signs, bridges, toll/service areas (modular) | 0.5 GB |
| Vehicles: ~20 hero/traffic cars + trucks/coaches/bikes/horse (LODs, 2K textures; 4K for player car only) | 2.5–3 GB |
| Pedestrians, props, buildings, vegetation (Nanite foliage, instanced) | 1.5–2 GB |
| Sky/HDRI/weather, VFX (crash, smoke, rain, fog) | 0.5 GB |
| Audio (engines, crashes, ambience; Ogg/Opus, not raw WAV) | 0.4 GB |
| Shaders/DDC/pak overhead | 0.8 GB |
| **Total** | **≈ 8–10 GB (+ buffer to 12)** |
Rules to stay under: 2K default textures with BC7/BC5, ASTC for mobile, no 8K, texture streaming on, shared material atlas for traffic,
Oodle compression, shipping build strips editor-only data. Check size per milestone with `-cook -pak` and the Size Map tool.

## Milestones and time (1 developer working with Claude; needs UE 5.5+ installed locally)
| # | Milestone | Output | Time |
|---|---|---|---|
| 0 | Plan, route export, repo layout | this branch | **done** |
| 1 | UE project, import route as spline, road mesh + barriers, Landscape from SRTM | drivable empty road | 1–1.5 wk |
| 2 | Player vehicle (Chaos Vehicles), camera modes (chase/cockpit/hood), input, HUD | one car driving | 1.5–2 wk |
| 3 | Traffic AI (lanes, speeds 70/90/110 km/h), trucks, donkey carts, dogs, crash/damage | gameplay loop | 2 wk |
| 4 | Convert + re-texture glb assets (67 models), LODs, pedestrians, service areas, toll, police post | content complete | 2–3 wk |
| 5 | Lumen lighting, 4 weather/time sets (day/sunset/night/fog), audio, VFX | visual target | 1.5–2 wk |
| 6 | 8-player multiplayer (UE replication, dedicated server) replacing `server.js` | online rooms | 2–3 wk |
| 7 | Optimise, size pass (<12 GB), bug fixing, packaging for Windows | release build | 1.5–2 wk |
**Total ≈ 12–16 weeks** for the full game; a **playable single-player vertical slice (milestones 1–3) in ≈ 5 weeks**.
Multiplayer is the biggest risk to the schedule; ship single-player first if time is tight.

## "Fix all issues"
Static check of the current game: all 50 JS files + server + tools pass `node --check`, no TODO/FIXME markers.
Runtime bugs need the game running (`npm install && npm start`). Issues will be tracked in `unreal/ISSUES.md`
once the list is known; each one gets fixed on this branch in the browser version and/or designed out in the UE port.

## What can and cannot be done in this cloud container
Unreal Engine is not installed here and is not downloadable through this network, so I **cannot compile or run the UE project here**.
Here I can: write the plan, data/export tooling (Node), asset conversion scripts, C++ source and config, and fix browser-game bugs
(testable with Playwright). The UE editor steps (import, Landscape, packaging) happen on your machine.
