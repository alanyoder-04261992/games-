# Ridgeline Rally

A browser racing game. Race country roads over hills, farms and lakeshores, against computer cars, against up to three friends online, or against your own ghost in a time trial.

The game is part of the Game Center. It is one file, `public/games/rally/play.html`, with no build step, plus its photo textures in `public/games/rally/tex/`. Three.js r187 comes from the Game Center's shared copy in `public/vendor/three/` through an import map and draws with WebGPU (`WebGPURenderer`, which falls back to WebGL2 where WebGPU is missing) (see the 3D section of [ADDING_A_GAME.md](ADDING_A_GAME.md)), and the circuits, cars, textures and sound are all generated in code when the page loads.

## Running it

```sh
npm start        # Game Center at http://localhost:8080, Ridgeline Rally is a tile on the home page
```

`/games/rally/play.html` also opens on its own as a single-player game, with the car, circuit, laps, opponents and difficulty in its menu.

## Circuits and cars

| Circuit | Character | Light |
|---|---|---|
| Ridgeline Loop | fast sweepers and crests over farm country | midday |
| Lakeside Sprint | tighter corners round a lake | golden hour |
| Hollow Creek | hairpins and a long back straight through the woods | morning |
| Cedar Pass | switchbacks and a summit run through tall pines | morning |
| Harvest Flats | flat-out straights between the wheat fields | midday |
| Red Mesa | fast sweepers in dry red-rock canyon country | late afternoon |
| Mudline Dirt | a dirt stage: loose surface (80 % grip), dust, four jumps | overcast |

Each circuit is a closed spline. The road heights follow the land, smoothed into gentle grades, and the terrain is flattened under and beside the road. Corners get red-and-white kerbs and tyre stacks, and boards on the roadside warn of the big braking zones.

A circuit can set `surface: 'dirt'` (less grip, brown dust, no kerbs), `ground: 'dry'` (golden scrub and banded red rock instead of green fields) and `jumps: n`: kickers placed on straight stretches, each a ramp that steepens to its lip and a long landing slope, added to the road heights. Cars really leave the ground there; the gas holds the nose up in flight and the brake tips it down.

**Turbo** (human drivers only): hold for about half a g of extra thrust; a full tank lasts 3.2 s and refills in 9 s, and needs 15 % to light. Flames from the tailpipes, a field-of-view kick and a whoosh. **Easy drifts**: a brake tap (under 0.9 s) followed by the gas within 0.45 s while steering flicks a human driver's car into the drift controller; the handbrake still works on keyboard and gamepad.

**Crashes.** A big hit (another car side-on, a tree, over about 30 mph into it) spins the car out and takes the controls away for a moment; a really bad one (a side-on hit over about 47 mph, a tree head-on over about 49 mph, sliding broadside (past about 50°) into rough ground at over about 49 mph sideways, a landing nose-first or very hard) rolls or flips it. A crashing car is a tumbling box that bounces and rolls until it stops; if it ends on its side or roof it is set back on its wheels where it is, never back on the road.

| Car | Drive | Feel |
|---|---|---|
| Sparrow RS | front | light, quick to turn, easy to drive |
| Brumby V8 | rear | most power; the tail steps out under throttle |
| Vela GT | rear, mid-engine | downforce makes it the fastest through quick corners |

## Driving model

Each car is a two-axle model with slip-angle tyres. Weight shifts under braking and acceleration, every tyre has a friction circle (a braking or spinning tyre has less grip left for cornering), and drag, rolling resistance and hills all count. The rear tyres grip a little more than the fronts, so the cars understeer gently at the limit instead of spinning, except the Brumby, which has the least margin. Off the tarmac there is less grip and more drag, and trees stop you dead.

**Full steering is always the tightest turn the tyres can hold.** The steering lock narrows with speed to the angle for the car's grip plus the front tyres' peak slip, so holding a steering button never asks for an angle the tyres can't use. **Stability control** caps how fast the car can rotate at the rate its grip can sustain, so a sharp turn-in carries straight into a clean, steady arc (about 1.1–1.3 g, depending on the car) instead of overshooting into a slide. It is looser with the assist off, loosest in the V8, and off while the handbrake is held, so drifts still work.

**Driving assist** counter-steers real slides (it ignores the small slip of normal cornering) and eases the throttle when the wheels spin. **Auto accelerate** holds the gas so you only steer and brake. Both are in the settings, and the assist is on by default on phones.

## Computer drivers

They follow a racing line that cuts to the inside of each corner. They steer by pure pursuit toward a point down the line, with a pull back toward the line from where the car is now. They brake for the slowest corner within braking distance, catch slides, and move over to pass. Difficulty sets how close they run to the grip limit (Easy 80 %, Pro 100 %).

## Graphics (Three.js r187, WebGPU)

The game draws with `WebGPURenderer`: WebGPU where the browser has it, WebGL2 otherwise (it checks for a GPU adapter first and picks the backend itself). Custom shading is written in TSL node materials.


- **Photo textures:** `tex/*.webp`, about 2.7 MB in all, made by `tools/rally-photos.py` from CC0 (public domain) originals on [Poly Haven](https://polyhaven.com) and [ambientCG](https://ambientcg.com). The script holds the list of originals; run `python3 tools/rally-photos.py <cache-dir> [sky|ground|trees|grass]` to rebuild them. `GROUND` in play.html holds each ground tile's average colour, so a tile can be laid over any colour as pure texture; if a tile changes, update its average (the script prints it). If a file can't be loaded, the game uses a plain colour and still plays.
- **Sky:** the upper half of a real HDR panorama for each kind of light (`SKIES`), stored as `(x / (1 + x)) ^ (1 / 2.2)` and undone in `skyAt()`. It is turned so that its sun stands where the circuit's sun is.
- **Auto-exposure:** at load, the game renders the sky a pixel at a time all the way round the horizon. It sets the sky's brightness from the log-average, like a camera's meter, so a sunset glow doesn't black out the rest.
- **Haze:** distant things fade into a blurred copy of the sky just above the horizon behind them, so the haze is warm toward the sun and cool away from it.
- **Reflections:** cars, road and lake reflect that same sky.
- **Ground:** `groundColor()` lays grass, stubble, soil or rock over the field map at two scales. The shoulders use it too, so gravel gives way raggedly to grass. The road (`tarmacMaterial()`) is worked out per pixel from the position across and along it, so nothing repeats: asphalt, polished wheel tracks, repaired patches, sealed cracks, worn paint and dusty edges.
- **Trees and grass:** photographed boughs, leaf sprays and tufts cut out on cards (`treeGeo()`, `buildTufts()`), with the sun shining through them. They are laid out in tiles (`addTiled()`); a tile far from the camera swaps to a simpler shape, and far grass isn't drawn. Bushes are scenery only: you can drive through them.
- **Car models:** bodies are lofted. A rounded cross-section is swept from nose to tail, following each model's side profile, with sills that rise to cut real wheel arches and wings that swell into fenders. The glasshouse is a second, narrower loft that tumbles in toward the roof, framed by body-coloured A-, B- and C-pillars and a roof panel. Details: smoked headlamps with paired projectors that follow the bonnet, tail lamps in a dark panel that brighten when braking, a grille, number plates, mirrors, exhausts, a splitter, a diffuser and side skirts. The hatch has a roof spoiler, the V8 a ducktail and the GT a wing and bonnet vents. Wheels have lathed tyres with rounded shoulders, five-spoke rims (silver, black or gold by model), brake discs and calipers.
- **Car paint:** `MeshPhysicalMaterial` with a clear coat. The livery is projected from the side onto the flanks (stripe, door lines, roundel) and from above onto the bonnet, roof and deck (twin racing stripes, roof number). The stripes run on down the nose and tail. Dust gathers on the sills, most on dirt. A soft contact shadow sits under every car.
- **High setting:** adds sun shadows (r187's `PCFShadowMap`) and a `RenderPipeline`: half-resolution ground-truth ambient occlusion (the TSL `ao()` node, denoised) for soft shading under cars and buildings and among the trees, and a light `bloom()` on the sun, lights and glints, plus 4× multisampling, a finer terrain and more trees.

Medium and Low skip the post chain entirely: each material tone-maps itself and draws straight to the screen, as WebGL did, so there is no extra full-screen pass. Phones default to Medium. Terrain and tree detail change the next time a circuit loads.

## Phone layout

On a phone the map sits at the top centre and the speedometer at the bottom centre, between the thumbs. On short screens (under 430 px tall, typical in landscape with the browser bars and the Game Center header showing), TURBO moves beside BRAKE and the buttons and readouts shrink a size. Under 300 px they shrink again and the best-lap line is hidden.

## Playing online

In the Game Center the host picks the circuit, laps, computer cars and their skill as table options. Everyone picks their own car and colour; if two drivers pick the same colour, the lower seat keeps it. Each device drives its own car and streams it 15 times a second. The host drives the computer cars, including any computer players seated at the table. The host ends the race when every human driver has finished, or 45 seconds after the first finisher. Everyone sees the same results, and the host can start a new race for everyone.

## Testing hooks

`window.__sim(seconds)` runs the race headless and returns the player's state. `window.__autodrive = true` hands the player's car to the computer driver. `#autopilot` in the URL starts a one-lap race on its own. `tools/rally-thumbnail.cjs` stages and renders the tile art.
