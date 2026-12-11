# Asset credits

Third-party assets used by M-2 Motorway Rush.

## Vegetation (public/assets/vegetation/)

All of these files are CC0 (public domain) and need no attribution; the authors are listed out of courtesy.
The leaf scans are cropped and packed into 1024 px RGBA WebP files (colour + opacity). The bark files are the diffuse maps, downscaled to 512 px.
At runtime, trees.js recolours and arranges them into twig cards for each species.

| File | Asset | Site | Author | License | URL |
|---|---|---|---|---|---|
| leaf_narrow.webp | LeafSet013 | ambientCG | ambientCG (Lennart Demes) | CC0 1.0 | https://ambientcg.com/view?id=LeafSet013 |
| leaf_ovate.webp | LeafSet024 | ambientCG | ambientCG (Lennart Demes) | CC0 1.0 | https://ambientcg.com/view?id=LeafSet024 |
| leaf_deltoid.webp | LeafSet004 | ambientCG | ambientCG (Lennart Demes) | CC0 1.0 | https://ambientcg.com/view?id=LeafSet004 |
| leaf_pinnate.webp | LeafSet002 | ambientCG | ambientCG (Lennart Demes) | CC0 1.0 | https://ambientcg.com/view?id=LeafSet002 |
| bark_bluegum.jpg | Bark Blue gum | Poly Haven | Dimitrios Savva | CC0 1.0 | https://polyhaven.com/a/bark_bluegum |
| bark_brown_02.jpg | Bark Brown 02 | Poly Haven | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/bark_brown_02 |
| bark_willow.jpg | Bark Willow | Poly Haven | Dimitrios Savva (photography), Dario Barresi (processing) | CC0 1.0 | https://polyhaven.com/a/bark_willow |
| pine_bark.jpg | Pine Bark | Poly Haven | Dimitrios Savva | CC0 1.0 | https://polyhaven.com/a/pine_bark |
| bark_platanus.jpg | Bark Platanus | Poly Haven | Dimitrios Savva | CC0 1.0 | https://polyhaven.com/a/bark_platanus |

## Sky (public/assets/sky/)

CC0 HDRIs from Poly Haven ("pure sky" variants). Each was baked offline (4K .hdr source) into three files per weather:
`<name>.jpg` (4096 px wide, desktop) and `<name>_m.jpg` (2048 px, phones) — the visible sky band from +90° to −4° elevation,
ACES-tonemapped to sRGB and rotated so the sun/moon sits at the game's sun azimuth (night also gets a soft highlight roll-off
on the moon halo; sunset a warmer white balance); and `<name>_env.hdr` — a 512×256 Radiance HDR used for reflections/IBL
(same rotation, sun clamped, lower hemisphere replaced by lit ground that fades into the horizon colour).

| Files | Asset | Site | Author | License | URL |
|---|---|---|---|---|---|
| day.jpg, day_m.jpg, day_env.hdr | Kloofendal 48d Partly Cloudy (Pure Sky) | Poly Haven | Greg Zaal (original), Jarod Guest (sky edits) | CC0 1.0 | https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky |
| sunset.jpg, sunset_m.jpg, sunset_env.hdr | Kloppenheim 06 (Pure Sky) | Poly Haven | Greg Zaal (original), Jarod Guest (sky edits) | CC0 1.0 | https://polyhaven.com/a/kloppenheim_06_puresky |
| night.jpg, night_m.jpg, night_env.hdr | Kloppenheim 02 (Pure Sky) | Poly Haven | Greg Zaal (original), Jarod Guest (sky edits) | CC0 1.0 | https://polyhaven.com/a/kloppenheim_02_puresky |
| fog.jpg, fog_m.jpg, fog_env.hdr | Kloofendal Misty Morning (Pure Sky) | Poly Haven | Greg Zaal | CC0 1.0 | https://polyhaven.com/a/kloofendal_misty_morning_puresky |

## Ground textures (public/assets/textures/)

CC0 PBR textures from Poly Haven, diffuse maps re-encoded as 1024 px JPEG (concrete: 512 px).
world.js blends them with the procedural road/field layout at real-world scale.

| File | Asset | Site | Author | License | URL |
|---|---|---|---|---|---|
| asphalt_diff.jpg | Asphalt 04 (diffuse) | Poly Haven | Sergej Majboroda (photography), Jenelle van Heerden (processing) | CC0 1.0 | https://polyhaven.com/a/asphalt_04 |
| asphalt_macro.jpg | Aerial Asphalt 01 | Poly Haven | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/aerial_asphalt_01 |
| grass_aerial.jpg | Aerial Grass Rock | Poly Haven | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/aerial_grass_rock |
| grass_ground.jpg | Grass Ground | Poly Haven | Charlotte Baglioni | CC0 1.0 | https://polyhaven.com/a/grass_ground |
| grass_dry.jpg | Withered Grass | Poly Haven | Charlotte Baglioni | CC0 1.0 | https://polyhaven.com/a/withered_grass |
| soil_field.jpg | Dry Mud Field 001 | Poly Haven | Rob Tuytel (photography), Rico Cilliers (processing) | CC0 1.0 | https://polyhaven.com/a/dry_mud_field_001 |
| dirt_aerial.jpg | Dirt Aerial 02 | Poly Haven | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/dirt_aerial_02 |
| concrete.jpg | Concrete Floor Worn 02 | Poly Haven | Dimitrios Savva | CC0 1.0 | https://polyhaven.com/a/concrete_floor_worn_02 |
| cliff_side.jpg, cliff_side_nor.jpg | Cliff Side (diffuse + normal) | Poly Haven | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/cliff_side | <!-- [road] Salt Range cuttings -->

## Road profile data (public/assets/road/)

`m2_profile.json` (with its loader `roadProfile.js`) holds the real M-2 alignment: curvature, heading, elevation, bridges and
places every 25 m. It drives the visual bend, bridges, speed zones and km posts ([road]). Because it is used, the OpenStreetMap attribution below must stay visible
(ODbL), for example in the game's credits.

| File | Data | Source | License | URL |
|---|---|---|---|---|
| m2_profile.json | M-2 motorway geometry, junctions, tolls, service areas, rivers (snapshot 2026-12-10) | © OpenStreetMap contributors | ODbL 1.0 | https://www.openstreetmap.org/copyright |
| m2_profile.json | Elevation, SRTM 1 arc-second (30 m), via OpenTopoData | NASA SRTM | Public domain | https://www.opentopodata.org/datasets/srtm/ |

## Terrain elevation (real mountains: `public/assets/road/m2_terrain.bin`, built by `tools/build-terrain.mjs`)

- Terrain Tiles (Mapzen / Linux Foundation), hosted on the AWS Registry of Open Data (Terrarium encoding). Underlying data includes SRTM (NASA / USGS, public domain), GMTED2010 (USGS), ETOPO1 (NOAA) and others — see https://github.com/tilezen/joerd/blob/master/docs/attribution.md

## Audio (public/assets/audio/*.m4a) [audio] [sound]

Engines, horns, tyres, wind, crashes, sirens, animals and ambience are real recordings (only the menu/countdown beeps, the police-radio squelch, the turbo whistle and the low thump under bumps are still synthesised). All recordings are CC0 1.0 (public domain dedication): no attribution is required, the authors are credited out of courtesy.
They come from OpenGameArt.org and Freesound.org (Freesound sounds were taken from the public 128 kbps preview of each sound, which needs no login; each sound's licence was checked on its page).
For the game they were cut, mono-mixed, filtered, loudness-normalised, looped (crossfaded at the loop point) and re-encoded to AAC (.m4a).
Engine loops were cut at steady engine speeds; a few short ones were pitch-flattened (resampled so the engine note stays constant) from slow rev sweeps.
Several clips are packed into one file ("sprites"); the offsets are in `public/js/audiomap.js`.
The old WebAudio synthesis (`engine-worklet.js`, `enginelib.js`, parts of `audio.js`) is only used as a fallback if a file cannot be loaded.

| File | Content | Author | License | URL |
|---|---|---|---|---|
| amb_birds.m4a | birds (park ambience, 900 Hz high-passed) | Thimras | CC0 | https://opengameart.org/content/park-ambiences |
| amb_crickets.m4a | night crickets loop | Wolfgang | CC0 | https://opengameart.org/content/crickets-ambient-noise-loopable |
| amb_traffic.m4a | distant road traffic bed | ignasd | CC0 | https://opengameart.org/content/high-traffic-road-sounds |
| amb_wind.m4a | low wind bed | OpenGameArt contributor ("Mild Wind Background Noise") | CC0 | https://opengameart.org/content/mild-wind-background-noise |
| crash1.m4a | metal impact | qubodup | CC0 | https://opengameart.org/content/crash-collision |
| engine_start.m4a | starter motor + engine catching | ggbotnet | CC0 | https://opengameart.org/content/car-sound-effects-pack-low-quality |
| eng_small.m4a | small-car engine (Mehran, Alto, Cultus, Bolan): idle + 4 steady rev holds of an IZ-412 1.5 L four | Mihacappy | CC0 | https://freesound.org/people/Mihacappy/sounds/871625/ |
| eng_sedan.m4a | sedan engine, idle / off-throttle layer (Corolla, City, Civic, police): idle + rev holds of a 2004 Hyundai Elantra | microman502 | CC0 | https://freesound.org/people/microman502/sounds/865228/ |
| eng_sport.m4a | sedan engine, on-throttle layer: 5 loops from a full-throttle dyno pull of a Scion FR-S (exhaust + engine bay) | dezoris | CC0 | https://freesound.org/people/dezoris/sounds/183654/ |
| eng_diesel.m4a | turbo-diesel (Land Cruiser pitched lower, Fortuner, Hilux, Hiace, tractor): Peugeot 1.5 BlueHDi idle + holds to 3,500 rpm | Mihacappy | CC0 | https://freesound.org/people/Mihacappy/sounds/827860/ |
| eng_heavy.m4a | trucks / coaches / tankers: MAN/Solaris bus diesel idle, low, ~2000 rpm cruise, high rev ("bus_idle_long", "buslow2", "busmid", "bushigh2") | Mihacappy | CC0 | https://freesound.org/people/Mihacappy/sounds/803762/ , https://freesound.org/people/Mihacappy/sounds/803767/ , https://freesound.org/people/Mihacappy/sounds/803761/ , https://freesound.org/people/Mihacappy/sounds/803766/ |
| eng_bike.m4a | CD-70 / small bike: single-cylinder Yamaha Tenere 250 idle + revs | Singular_Estudio | CC0 | https://freesound.org/people/Singular_Estudio/sounds/510231/ |
| eng_sbike.m4a | heavy bike 1000: Suzuki Hayabusa idle + rev | Heigh-hoo | CC0 | https://freesound.org/people/Heigh-hoo/sounds/49326/ |
| sfx.m4a: horn_car | car horn (held horn, traffic honks) | keweldog | CC0 | https://freesound.org/people/keweldog/sounds/182474/ |
| sfx.m4a: beep_car | double honk of a Toyota Hilux | MicktheMicGuy | CC0 | https://freesound.org/people/MicktheMicGuy/sounds/434878/ |
| sfx.m4a: horn_truck | truck air horn ("Industrial Air Horn") | mcpable | CC0 | https://freesound.org/people/mcpable/sounds/131930/ |
| sfx.m4a: horn_ship | deep air horn, used as a second truck horn ("powerfull horn") | trezz77 | CC0 | https://freesound.org/people/trezz77/sounds/546528/ |
| sfx.m4a: backfire1 | backfire ("S012_Engine_Backfire_Mono") | Pól | CC0 | https://freesound.org/people/P%C3%B3l/sounds/385935/ |
| sfx.m4a: backfire2 | backfire ("BACKFIRE") | CeebFrack | CC0 | https://freesound.org/people/CeebFrack/sounds/105351/ |
| sfx.m4a: pop1-3 | exhaust pops ("Car Antilag") | modusmogulus | CC0 | https://freesound.org/people/modusmogulus/sounds/797835/ |
| sfx.m4a: blowoff | turbo blow-off "pssh" (air pressure release, pitched up) | brunoboselli | CC0 | https://freesound.org/people/brunoboselli/sounds/457294/ |
| sfx.m4a: airhiss | air release (tyre spikes, nitro purge) ("air_brakes_loud_fade_out") | rabbydaw | CC0 | https://freesound.org/people/rabbydaw/sounds/504865/ |
| sfx.m4a: crash_a | crash with glass | magnuswaker | CC0 | https://freesound.org/people/magnuswaker/sounds/592388/ |
| sfx.m4a: crash_b | car crash | squareal | CC0 | https://freesound.org/people/squareal/sounds/237375/ |
| sfx.m4a: clank | metal clank (crashes, bumps) | qubodup | CC0 | https://freesound.org/people/qubodup/sounds/151624/ |
| sfx.m4a: glass_a | window breaking ("break-window") | Kneeling | CC0 | https://freesound.org/people/Kneeling/sounds/448004/ |
| sfx.m4a: glass_b | glass break | avrahamy | CC0 | https://freesound.org/people/avrahamy/sounds/141563/ |
| sfx.m4a: squeak | tyre chirp at the start of hard braking | RutgerMuller | CC0 | https://freesound.org/people/RutgerMuller/sounds/104026/ |
| sfx.m4a: whoosh | car passing by (near misses) | hinzebeat | CC0 | https://freesound.org/people/hinzebeat/sounds/171447/ |
| sfx.m4a: explosion | explosion ("Bomb Explosion") | LilMati | CC0 | https://freesound.org/people/LilMati/sounds/523365/ |
| sfx.m4a: whip | whip crack | SciFiSounds | CC0 | https://freesound.org/people/SciFiSounds/sounds/529925/ |
| sfx.m4a: neigh_a, neigh_b | horse neighing | Lydmakeren | CC0 | https://freesound.org/people/Lydmakeren/sounds/510903/ |
| sfx.m4a: clop1-6 | single hoof steps on asphalt ("Horse carriage in Vienna") | Urkki69 | CC0 | https://freesound.org/people/Urkki69/sounds/628351/ |
| sfx.m4a: bark | dog barking | ken788 | CC0 | https://freesound.org/people/ken788/sounds/386766/ |
| sfx.m4a: bray | donkeys braying at the market of Assem Souk | felix.blume | CC0 | https://freesound.org/people/felix.blume/sounds/246406/ |
| loops.m4a: road | tyre / road roar (highway, inside a Toyota Prius) | bmacphail | CC0 | https://freesound.org/people/bmacphail/sounds/795866/ |
| loops.m4a: wind | wind rising with speed ("Strong Wind") | florianreichelt | CC0 | https://freesound.org/people/florianreichelt/sounds/459981/ |
| loops.m4a: squeal | tyre squeal (Chrysler LHS) | audible-edge | CC0 | https://freesound.org/people/audible-edge/sounds/71739/ |
| loops.m4a: scrape | guard-rail scrape ("S023_Metal_Rail_Scrape_Mono") | Pól | CC0 | https://freesound.org/people/P%C3%B3l/sounds/385939/ |
| loops.m4a: rumble | rumble strip (from inside a car) | bsumusictech | CC0 | https://freesound.org/people/bsumusictech/sounds/62652/ |
| loops.m4a: heli | police helicopter (Bell 407) | bzamecnik | CC0 | https://freesound.org/people/bzamecnik/sounds/348991/ |
| loops.m4a: siren_wail | police siren, wail | sofialomba | CC0 | https://freesound.org/people/sofialomba/sounds/469411/ |
| loops.m4a: siren_yelp | police siren, yelp | vlammenos | CC0 | https://freesound.org/people/vlammenos/sounds/52906/ |

