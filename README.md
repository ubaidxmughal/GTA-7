# M-2 Motorway Rush

A multiplayer highway racer on the Lahore → Islamabad M-2 motorway. Weave through Pakistani traffic (Mehrans, Corollas, decorated trucks, coaches, donkey carts, stray dogs), chase close calls, and crash spectacularly. Up to 8 players per room, in the browser, on desktop or phone.

## Run it

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install
npm start
```

Open **http://localhost:3000**.

- **Solo:** click *Solo Ride*.
- **With friends on the same Wi-Fi:** click *Create Room*. The server prints a LAN address when it starts, such as `http://192.168.1.20:3000`. Friends open that address and enter the room code, or open the share link from the lobby.
- **Different port:** `PORT=8080 npm start`

## Play online

Deploy the folder to any host that runs Node and supports WebSockets, such as [Render](https://render.com), [Railway](https://railway.app) or [Fly.io](https://fly.io):

- Build command: `npm install`
- Start command: `npm start`

The server reads `PORT` from the host. The game connects over `wss://` automatically when served over HTTPS.

## Controls

| Action | Keyboard | Phone |
|---|---|---|
| Accelerate | ↑ / W | GAS |
| Brake | ↓ / S / Space | BRAKE |
| Steer | ← → / A D | ◀ ▶ |
| Nitro (horse: whip for a burst) | Shift / N | NITRO |
| Horn (hold for a long blast) | H | HORN |
| Camera (chase → first-person cockpit → hood) | C | CAM button |
| Glance left/right (cockpit) | Q / E | - |
| Reopen the pump panel in a service-area bay | E | tap the panel |
| Watch another player after you finish | Tab / V | |
| Reset if stuck | R | |
| Pause / menu (volume, mute, quit) | Esc | |
| Mute / fullscreen | M / F | SOUND / FULL buttons |

A gamepad also works.

## Routes

The road is the real M-2 with its real interchanges, rivers, Salt Range and service areas, compressed 1:10 so a race fits in a few minutes. Speeds are real.

| Route | Length | Time |
|---|---|---|
| Sprint: Lahore → Sheikhupura | 34 km | ~1.5 min |
| Lahore → Bhera | 186 km | ~6 min |
| Salt Range: Lilla → Balkasar | 50 km | ~2 min |
| Full M-2: Lahore → Islamabad | 337 km (real M-2) | ~11 min |

Weather can be clear day, sunset, night or fog. Traffic can be light, normal or heavy.

## Settings

- **Lobby (host):** route, time & weather, traffic (light / normal / heavy), fuel system (Auto = on for the long routes / On / Off) and Motorway Police (On / Off, your game only).
- **Garage:** upgrades, looks, your own number plate (Punjab, Islamabad, Sindh, KP or fancy plate; other players see it) and paid repairs.
- **Main menu and pause menu:** master volume slider and Mute (remembered in this browser).
- **Graphics quality** is automatic: `high` on computers, `low` on phones; it steps down if the frame rate stays low and back up when it recovers. To force one, type `__m2.fx.setQuality('high' | 'low' | 'min')` in the browser console.

## Stage Tune Garage (upgrades)

Every race pays rupees into your wallet, solo or multiplayer: distance, finishing place, score, close calls and a clean-ride bonus, minus repairs for crashes. New players start with Rs 60,000.

Spend them in the **Tune Garage** (the button next to your wallet in the menu or lobby):

- **Performance:** Engine Stage 1–3, Turbo (big-bore kit on bikes), Nitrous, Tyres, Brakes, Suspension (also lowers the car) and Weight reduction. A full build adds about 19% top speed and 30% acceleration.
- **Looks:** Rims, window tint, lip spoiler or GT wing, underglow neon and racing stripes. Bikes get rims and underglow.

Other players see your stage and your visual mods in the lobby, in the race and on the results screen. The server checks every tune it receives. Your wallet and upgrades are saved in this browser (`localStorage`, key `m2-profile`).

## Fuel and service areas (rest areas)

- Every vehicle has a tank (CD-70 4.5 L ... Land Cruiser 93 L, see `TANK` in `public/js/fuel.js`). Consumption depends on speed, throttle, nitro and engine stage; a full Lahore -> Islamabad run needs about one stop for the thirsty cars, bikes sip. The state is `S.fuel = { litres, capacity, enabled, grade }`.
- HUD: a fuel gauge under the nitro bar, a flashing **LOW FUEL** warning below 16 %, and a "next pump" line with the distance to the next service area. Lobby setting **Fuel system**: Auto (on for the long routes, off for the sprint) / On / Off (stored locally).
- Service areas (config `SERVICE_AREAS` / `SERVICE`) have a deceleration lane, a slip road, a forecourt with a petrol station (canopy, pumps, shop, price totem), a food stall + cart, a village mosque, a painted parking area with parked cars, streetlights (lit at night), trees and people (attendants, vendors, men on charpais, a family). The left guardrail opens over the lane, and the player can drive off the carriageway there (`restlayout.js` / `Rest.limitX`).
- Steer into the lane, follow the slip road, stop in a **green bay** at a pump: the refuel panel opens (Petrol / Hi-Octane / Diesel at Rs 264.61 / 298.50 / 272.98 per litre, paid from the garage wallet), plus chai (nitro), samosa (score) and a workshop repair (calls `S.repairCar?.()` if the damage system exists). Press **E** to reopen it; the race clock keeps running, so a pit stop costs time.
- Out of fuel: the engine cuts and you coast; once stopped you can call a tow (Rs 3,500, free when you are broke) that puts you in the next service area's pump bay.
- The Faisal Mosque stands as a landmark north-east of the Islamabad end (last ~10 km).
- Code: `fuel.js` (tank + HUD), `rest.js` (areas, people, pump stop UI, tow, landmark), `restlayout.js` (layout maths shared with `world.js`).

## Realistic world

- **Sky and light:** each weather uses a real photographed sky (CC0 HDRIs from Poly Haven). Sunlight, ambient light, reflections on cars and the fog colour all come from that photo. Phones get a smaller sky image.
- **Road and ground:** photo-textured asphalt, kerbs, grass verges and crop fields at real-world scale.
- **Trees:** safeda (eucalyptus) with lime-washed trunks, shisham, neem, kikar, poplar, pine and olive, built from real leaf and bark scans, with an oleander hedge in the median. Far trees switch to cheap impostors.
- **Real 3D models:** 11 car types (Mehran, Alto, Cultus, Corolla, Civic, City, Fortuner, Land Cruiser, Hilux, Bolan, coach), a decorated Pakistani truck and an oil tanker, plus animated stray dogs, donkeys and tanga horses, all from Sketchfab under Creative Commons licences. Vehicles switch to a light far-away copy beyond about 50 m.

Each feature falls back to the older built-in look if its files are missing or fail to load. Phones (touch devices) get lighter versions of the sky, ground, trees and animations.

Credits and licences: [public/assets/CREDITS.md](public/assets/CREDITS.md) (sky, textures, vegetation) and [public/models/CREDITS.md](public/models/CREDITS.md) (3D models). The Corolla model is **CC BY-NC (non-commercial only)**; replace it before any commercial use.

## Real people

Real rigged men and women (shalwar kameez, kurta, beard, hijab, saree, modern and office wear, a police officer) live in `public/models/people/` and are loaded by `public/js/people.js` (about 4.5 MB "core" kinds at boot, the rest a few seconds later; nothing waits for them).

- Every traffic car, lorry, bus and van has a driver, many have a passenger or a family on the back seat (deterministic from the vehicle's seed). The player's own car has a driver in the chase view. Occupants are built only within about 75 m of the camera (45 m on phones) and are frozen beyond about 30 m.
- Donkey carts and tangas have a coachman holding the reins (tanga: and sometimes a passenger).
- `public/js/ambient.js`: villagers walking and chatting beyond the fence, street dogs walking at 0.47 m/s, men riding horses on the farm tracks. Cosmetic, same every race, never on the carriageway.

People API (`people.js`, for other features): `loadPeople(stage)`, `pickKind({role, gender, seed})`, `createPerson({kind, clip, seed})`, `seatVehicle(view, type, seed, opts)`, `seatCart(view, kind, seed)`, `placeSeated`, `mountRider(animal, opts)`, `spawnStanding(parent, opts)`, `createOfficer()`, `tick(camera, dt)`, `setCaps()`. See the header comment of `people.js`.

## Real 3D models: download and optimise

The models in `public/models/` were made with two tools. Use them to add or replace models.

1. **Get a free Sketchfab API token.** Log in at [sketchfab.com](https://sketchfab.com) in your own browser and open *Settings → Password & API*. Keep the token private: put it only in the environment variable, never in a file or chat.
2. **Download** the curated picks into `models_raw/`:

   ```bash
   SKETCHFAB_TOKEN=your-token npm run models:fetch -- models_raw            # all keys
   SKETCHFAB_TOKEN=your-token npm run models:fetch -- models_raw horse --alt # one key, its alternative pick
   ```

   The token is sent only to `api.sketchfab.com`. Author and licence of each download are saved to `models_raw/models-meta.json`. The list of picks (key → Sketchfab model id) is the `MODELS` table at the top of `tools/fetch-sketchfab.mjs`.
3. **Optimise** them into game-ready files:

   ```bash
   npm run models:optimize -- models_raw            # every model in the folder
   npm run models:optimize -- models_raw corolla    # just one
   ```

   This simplifies each model to a triangle budget, shrinks textures to 1024 px, removes separate badges and number plates, writes a far-away copy `<key>_lod.glb`, compresses the files, and updates `public/models/models.json` and `public/models/CREDITS.md`.
4. Refresh the browser.

You can also drop any `.glb` into `public/models/` and add one line to `models.json` by hand:

```json
{ "corolla": { "file": "corolla.glb" } }
```

See [public/models/README.md](public/models/README.md) for every key, option and flag, and how to fix a model that faces the wrong way or doesn't take the car colour.

## Project layout

```
server.js            HTTP + WebSocket server (rooms, race sync)
public/index.html    UI
public/js/main.js    game loop, cameras, race flow
public/js/traffic.js traffic AI (car following, lane changes), carts, dogs, wrecks
public/js/player.js  driving physics, collisions
public/js/cars.js    car body builder and per-model shapes
public/js/vehicles.js all vehicle models and materials
public/js/models.js  .glb loader for real cars and animals (animation, far-away copies)
public/js/world.js   road, scenery, sky, weather
public/js/trees.js   trees, median hedge, far-tree impostors
public/js/tuning.js  Tune Garage: upgrades, prices, earnings, visual mods
public/js/effects.js crashes, sparks, fire, smoke, skid marks
public/js/postfx.js  post-processing, shadows, quality presets   (warmup.js: shader warm-up in the menu)
public/js/road.js    real M-2 road furniture, bridges, Salt Range cuttings (barriers.js: guardrails, fence)
public/js/buildings.js villages, dhabas, kilns, factories (buildkit.js, buildlayout.js)
public/js/cockpit.js first-person view (cockpitint.js interior, cockpitdriver.js arms)
public/js/audio.js   recorded engines, horns, ambience (audiomap.js: sound sprite offsets)
public/js/people.js  rigged people in cars, carts, rest areas (ambient.js: villagers, riders)
public/js/police.js  wanted level; fuel.js / rest.js service areas; damage.js / damagefx.js crashes
public/assets/       sky photos, ground and vegetation textures (CC0), recorded sounds, road profile
public/models/       real 3D models, models.json, credits
tools/               model download and optimise tools
```

## Motorway Police (wanted level)
`public/js/police.js` (+ `css/police.css`): client-local 1-5 star wanted level. Radar posts at `POLICE_POSTS`, patrols, chasers (tail/flank/ram/block), roadblocks with spike strips (4-5 stars), helicopter (5), escape by losing sight, busted -> e-challan fine from the tuning wallet. State: `S.wanted = { stars, seen }`. Toggle in the lobby (`localStorage m2-police`). Not part of the shared traffic sim; other players do not see it.

## Car damage, crashes and engine feel (damage track)
- `public/js/damage.js` - per-vehicle dents (geometry cloned on first hit, falloff + crumple), paint wear, cracked/shattered glass (crack decal via box-projected UVs), detachable panels cut out of joined GLB meshes by zone (hood, bumpers, doors), wreck look from the wreck id, repair pricing + garage repair row.
- `public/js/damagefx.js` - runtime: `S.damage` (0..1), `S.repairCar()`, hits on player + traffic, flying panels, shards, engine-bay smoke/fire, burning-wreck light, HUD "CAR" bar, handling penalty hooks (player.js).
- `public/js/crashsim.js` - rigid-body (8 corner contacts, quaternion, inertia) used live for the player's crash and pre-simulated deterministically (seed = wreck id) for traffic wrecks; pile-ups are extra normal wrecks created by the crasher.
- `public/js/enginefx.js` - turbo whistle + blow-off, per-stage exhaust, backfire pops + flames (Stage 3), nitro purge. `audio.js` `engine(rpm, load, kind, on, stage, dmg)` colours the note per stage.
- Damage persists per vehicle in `profile.dmg[vehicleKey]` until repaired in the Stage Tune Garage (Rs, via the wallet).

### First-person cockpit [cockpit2]
`js/cockpit.js` (per-frame camera, mirrors, gauges, hood, glass) + `js/cockpitint.js` (CC-BY "Car interior" GLB split into PBR material zones, fitted per car; right-hand drive) + `js/cockpitdriver.js` (the player's real rigged arms from `people.js`, 2-bone IK onto the turning steering wheel / bike grips). One shared low-res rear-view render feeds the rear-view and both side mirrors. Bikes use the same arms on their handlebars.

## Rendering pipeline (post-fx, shadows, warm-up)

`public/js/postfx.js` replaces the plain `renderer.render()`: the scene is drawn into a half-float MSAA target, then
half-resolution screen-space AO (computed from the *bent* depth buffer, so it follows the curved world), a bloom pyramid,
ACES tone mapping with a per-weather grade, a light vignette and dithering are composited to the screen. The sky shader
pre-inverts ACES so the photo sky is reproduced exactly. One sun shadow map follows the camera in the straight world (the
bend is applied after the shadow lookup, so it stays correct); vehicles, horses and people cast, lit surfaces receive.
Quality presets: `high` (MSAA 4x, AO, 2048 shadows), `low` (phones: FXAA, no AO, 1024 shadows), `min` (plain renderer);
the game steps down automatically after two slow 4 s windows. `public/js/warmup.js` compiles every vehicle / person
shader during the menu. Tweak the look in `GRADE` at the top of `postfx.js`. In the console: `__m2.fx.setQuality('low')`.

## What makes it look and sound real (Part 3)

- **Rendering:** HDR post-processing (4x MSAA, ambient occlusion, bloom, filmic tone mapping with a grade per weather), real sun shadows from cars, people and animals, and a procedural worn-asphalt road (wheel paths, repair patches, sealed cracks, milled rumble strips, worn paint). Shaders are compiled while you are in the menu, so the first race does not stutter. See *Rendering pipeline* above.
- **Villages and towns:** real 3D mud and brick houses, a roadside dhaba, a village mosque, kilns with smoke, factory chimneys and hand pumps, walled compounds with charpais, water tanks and animals, and Urdu shop rows near the towns (`buildings.js`, `buildkit.js`, `buildlayout.js`, models in `public/models/buildings/`). In the Salt Range the road runs through benched red and grey rock cuttings.
- **Road furniture:** galvanised W-beam guardrails on posts with reflectors, end terminals at every opening, New-Jersey barriers on the river bridges, a chain-link fence with barbed wire, km posts, cat's eyes, gantry signs and motorway streetlights (`barriers.js`, `road.js`).
- **Cars:** real wheels that turn, steer and bounce (`wheels.js`), real interiors in first person (`cockpitint.js`) with the driver's own arms on the wheel (`cockpitdriver.js`), working mirrors and a lit instrument cluster.
- **Sound:** recorded engines per vehicle class (small car, sedan, sport, diesel, truck, CD-70, heavy bike), each crossfading between steady-rpm loops. There are also recorded horns, air horns, tyre roar and squeal, wind, crashes and glass, sirens, helicopter, horse hooves and neigh, birds by day and crickets at night (`audio.js`, `audiomap.js`). Nearby traffic is heard with Doppler and distance, and the first-person view sounds muffled like inside a cabin. The synth engine (`engine-worklet.js`) is only a fallback.

## Number plates, horse and multiplayer extras

- **Plates (`plates.js`, `plateText.js`):** every car has a Pakistani plate (Punjab, Islamabad, Sindh, KP styles), and trucks carry painted truck art. Your custom plate from the garage is checked by the server (allowed characters, length and a clean-words filter) and shown to other players.
- **Horse (`horse.js`):** pick *Horse* as your vehicle. It has gaits from walk to gallop, stamina, a whip burst on Shift, a saddle and reins, and no lights. Other players see your horse and rider.
- **Multiplayer:** other players see your car, plate, tune, horse, crashes and damage. Everyone who finishes gets paid into their own garage wallet.
