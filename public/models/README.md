# Real 3D models

The game ships with hand-built models for every car, cart, horse, donkey and dog. You can swap any of them for a real 3D model. Put a `.glb` file in this folder and list it in `models.json`.

If a model is missing or won't load, the game falls back to the built-in one, so nothing breaks.

This folder already holds optimised real models for most cars and for the dog, donkey and horse. Their authors and licences are listed in [CREDITS.md](CREDITS.md).

## Quick way: the two tools

```sh
# 1. download (needs your own free Sketchfab API token, read from the environment only)
SKETCHFAB_TOKEN=xxxx npm run models:fetch -- models_raw mehran corolla dog
# 2. make them game-ready and list them in models.json + CREDITS.md
npm run models:optimize -- models_raw
```

**Step 1: `models:fetch`** (`tools/fetch-sketchfab.mjs`)

- It downloads the curated Sketchfab picks (cars, dog, donkey, horse) into `models_raw/`.
- It saves the author and licence of each one in `models_raw/models-meta.json`.
- The token is never written to disk or printed.
- Add `--alt` for each key's second choice, or `--force` to download again.

**Step 2: `models:optimize`** (`tools/optimize-models.mjs`) takes any `<key>.glb` / `.gltf` in a folder and:

- **Simplifies** it to a triangle budget: cars about 60k, buses and trucks about 80k, animals about 20k.
- **Resizes textures** to at most 1024 px. Opaque PNGs become JPEG.
- **Cleans up the model.** It removes:
  - showroom floors and shadow planes;
  - badges and lettering modelled as their own parts;
  - parts floating away from the car;
  - animal clips the game never plays.
- **Keeps stretched parts in place.** A part turned inside a stretched parent is baked where the source shows it, instead of drifting off when the model is flattened.
- **Compresses** the file with meshopt.
- **Writes a far-away copy** `<key>_lod.glb` for each vehicle (about 5k triangles, 1–3 draw calls). The game draws it beyond about 50 m.
- **Updates `models.json`**, guessing `rotateY` and `paint` where it can. It keeps any options you set by hand. It also adds the author to `CREDITS.md`.

Optimiser flags:

| Flag | What it does |
|---|---|
| `--out DIR` | Output folder |
| `--tex N` | Maximum texture size in pixels |
| `--budget N` | Triangle budget, instead of the category's |
| `--no-compress` | Skip meshopt compression |
| `--no-lod` | Skip the far-away copy |
| `--all-clips` | Keep every animation clip |
| `--reset` | Forget hand-set options for the model |

**Step 3: rolling wheels** (`tools/split-wheels.mjs`, run after the optimiser and `tools/debadge-models.mjs`):

```sh
node tools/split-wheels.mjs            # every vehicle in public/models (already split files are skipped)
node tools/split-wheels.mjs corolla --dry   # just report what it would cut
```

The optimiser joins the wheels into the body. This pass finds them again by shape (round tyres standing on the ground at the corners, and everything inside their cylinder: rim, spokes, nuts, brake disc), and turns them into one skinned mesh with a joint per wheel (`wheel_FL`, `wheel_FR`, `wheel_R` for an axle that doesn't steer, `wheelfix_FL` for callipers that only steer). The body and the far copy are untouched, and a car costs about the same draw calls. The game (`public/js/wheels.js`) rolls them by distance / radius and steers the front ones. A model whose tyres it can't find is left as it is (the game then simply doesn't turn its wheels). `--force --from DIR` re-cuts from unsplit copies in `DIR`.

## By hand

1. Copy a **glTF binary (.glb)** file into this folder.
2. Add it to `models.json` with the key it replaces:

```json
{
  "corolla": { "file": "corolla.glb", "paint": ["Body"] },
  "mehran":  { "file": "mehran.glb", "rotateY": 0 },
  "dog":     { "file": "dog.glb" },
  "horse":   { "file": "horse.glb", "clips": { "walk": "Take 001@3.1-4.466" } }
}
```

3. Refresh the browser.

## Keys

**Vehicles.** Each vehicle model is scaled to that vehicle's real length, set on the road and given the car's paint colour:

- `mehran`, `alto`, `cultus`, `corolla`, `civic`, `city`
- `police`, `fortuner`, `landcruiser`, `hilux`
- `bolan`, `hiace`, `coach`, `truck`, `tanker`, `tractor`

The motorbikes (`bike70`, `bike1000`) carry a rider, so keep the built-in ones. `tractor` includes its trolley, so a tractor on its own would be the wrong size.

**Animals and carts.** These are generic assets: real size, standing on the ground and facing forward.

| Key | What | Size it gets |
|---|---|---|
| `dog` | Stray dogs (tinted in five coats) | 0.82 m tall including the head, about 0.6 m at the shoulder |
| `donkey` | Pulls the donkey carts | 1.7 m including the ears, about 1.2 m at the shoulder |
| `horse` | Pulls the tangas | 2.25 m including the head, about 1.6 m at the withers |
| `cart_donkey` | Cart body behind the donkey (optional) | 2.4 m long |
| `cart_tanga` | Tanga body behind the horse (optional) | 3.2 m long |

Animals play their clips by speed:

- **Gait.** `idle` plays when standing. Moving, the game picks whichever of `walk`, `trot`, `run` (canter) or `gallop` is closest to the speed. It speeds the clip up or slows it down to match, so the feet don't slide, and cross-fades when it changes gait.
- **Clip names.** Clips are found by name, for example `Walk`, `horse_trot` or `Armature|Canter`. Turns, attacks and jumps are skipped.
- **Root motion.** Clips that walk off are made to walk in place.
- **No walk or run clip.** The game finds the four legs in the skeleton and swings them itself. The included dog works this way.

## Options

| Option | For | What it does | Default |
|---|---|---|---|
| `file` | all | File name in this folder (required) | |
| `rotateY` | all | Turn the model, in degrees, if it faces the wrong way | vehicles `180` (`90` if longer sideways); animals turn to face their head forward |
| `scale` | all | Fixed scale factor | real size |
| `height` / `length` | animals, carts | Real height or length in metres | see the table above |
| `lift` | all | Raise (+) or lower (−) the model, in metres | `0`, on the ground |
| `paint` | vehicles | Material (or mesh) names that take the car colour, matched exactly if one matches exactly, else by part of the name | names containing "paint", "body", "exterior" or "shell" |
| `lod` | vehicles | Far-away copy drawn beyond about 50 m | written by the optimiser |
| `clips` | animals | `{ "walk": "<clip name>" }` picks a clip per gait (`idle`, `walk`, `trot`, `run`, `gallop`). `"<clip>@from-to"` cuts a looping range, in seconds, out of one long take | found by name |
| `speeds` | animals | `{ "walk": 1.4 }` sets the ground speed (m/s) at which a clip plays at normal speed | the clip's root motion, else typical gait speeds |
| `drop` | optimiser | Part or material names to leave out, such as badges or number plates | |
| `dropIn` | optimiser, vehicles | Boxes `[x0, y0, z0, x1, y1, z1]` in fractions (0–1) of the source model's bounds, on its own axes before `rotateY`. Every loose piece lying wholly inside a box is cut out. Use it for emblems merged into a bigger part. `DEBUG_BADGES=1` lists small pieces near the front and back as ready-made boxes | |

**`"<key>": false`** turns a model off. The game uses the built-in one, and the optimiser skips that key unless you pass `--reset`. The included `hiace` and `tractor` are off, so they use the built-in ones.

**If a car drives backwards**, set `"rotateY": 0`. **If it drives sideways**, try `90` or `-90`. **If it drives slanted** (crabwise, and too wide), the source is turned off its axes. The optimiser prints a warning with the `rotateY` to use; the included `bolan` needs `224.8`.

**If it doesn't change colour**, run `DEBUG_PAINT=1 npm run models:optimize -- models_raw <key>`. That lists the material names. Put the body's name in `paint`.

## Tips

- **Keep models light.** There can be dozens of cars on screen. Use the optimiser, or aim for tens of thousands of triangles and a few MB per car.
- **Meshopt-compressed files load.** Draco does not, so re-export those without Draco.
- **Converting other formats.** Open `.fbx`, `.obj` or `.blend` in [Blender](https://www.blender.org/), then use *File → Export → glTF 2.0 (.glb)*.
- **Licences.**
  - CC0 and CC-BY are fine; credit CC-BY authors in `CREDITS.md`.
  - CC-BY-NC is only for non-commercial use. The included `corolla` is CC-BY-NC; see CREDITS.md.
  - Don't use models ripped from other games.
- **No brand logos.** The optimiser removes badges that are separate parts, `drop` and `dropIn` remove the rest. Marks painted into a texture, or too fine to cut out, are left: the `landcruiser` still has its "VX-R" and "5.7 V8" lettering and a plate texture, and the `bolan` hubcaps show a small "S".
