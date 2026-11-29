# Tampere 2D

A real-scale, playable 2D map of Tampere, Finland, built from OpenStreetMap data, with a
browser renderer and a small walk/drive demo on top.

**Play it in the browser: <https://erakk.github.io/tampere-2d/>**

- **1 map unit = 1 metre.** The map covers 16.4 km × 14.3 km: the centre, Pispala, Pyynikki,
  Särkänniemi, Kaleva, Hatanpää, Lielahti, Tesoma, Kaukajärvi, Hervanta, Vuores and the lakes around them.
- **46 000 buildings** with real footprints and heights, drawn with leaning walls, windows and
  roof shapes rather than flat roofs. Landmarks (Näsinneula, the cathedral, Aleksanteri and Kaleva
  churches, Nokia Arena, Finlayson, the railway station …) have their own colours.
- **61 000 roads and paths** with lane markings, zebra crossings, bridges, tunnels, tram and
  railway tracks; 20 000 mapped parking bays with parked cars; 1.8 million trees; street lamps,
  benches, fences, hedges, piers, sports pitches, cliffs.
- **Traffic:** cars, vans, buses and trucks drive the real road network with somewhere to go: they stop at red
  lights, give way to bigger roads and to traffic on roundabouts, brake for you and steer around a car left in the road.
  Pedestrians walk the footpaths and wait at the kerb for a gap; red trams run on the tram tracks and call at the stops.
- **Any vehicle can be yours:** walk up to a parked car, or one standing in traffic, and take it. Hit one hard enough
  and it is knocked loose. Forests can be walked through but not driven through, and tree trunks are solid for vehicles.
  Off the road a vehicle is slower but not crippled: half its top speed on grass and open ground, two thirds on
  gravel, and one that leaves the road at speed loses the extra over a few seconds rather than at once.
- Game-ready extras: a surface grid (road / grass / water / building …) for physics, building
  collision, street and district names, 572 landmarks, 3 700 named places of interest and a
  drivable road network graph.

## Run it

Double-click **`start.bat`**. It starts a tiny local server and opens <http://localhost:5173/>.
(Or run `node tools/serve.mjs 5173 --open`. Node.js is the only requirement; there is nothing to install.)

Opening `index.html` straight from disk does not work, because browsers block file loading there.

### Controls

| Key | Action |
| --- | --- |
| W A S D / arrows | walk, or drive when in the car |
| Shift | run |
| E | take the vehicle you are standing next to (yours, a parked one, or one stopped in traffic) / get out |
| C | bring the last vehicle you drove to you |
| Space | handbrake |
| Mouse wheel | zoom (from the whole city down to street level) |
| M | map view: drag to pan, click anywhere to travel there |
| L / P / T / H | labels / 3D lean / traffic on-off / hide the help box |

On a phone or tablet the game shows its own controls instead:

| On the screen | Action |
| --- | --- |
| Stick (bottom left) | walk the way it points; pushed all the way, run. In a vehicle: up is the accelerator, down brakes and reverses, left and right steer |
| ENTER / EXIT | take the vehicle you are standing next to / get out |
| CAR | bring the last vehicle you drove to you |
| ▲ and ▼ (while driving) | accelerator and brake, for driving with two thumbs |
| + and −, or a pinch | zoom |
| Map | map view: drag to pan, pinch to zoom, tap anywhere to travel there |
| Places | the list of places to start from |

They appear when a touch screen is the device's main way in, or at the first touch. Add `#touch` to the address to
try them with a mouse.

The buttons along the top (behind a **Places** button unless the window is wide) take you to fourteen places
around the city: Keskustori, Näsinneula, the railway station, the cathedral, Pyynikki tower, Nokia Arena, Kaleva
church, Pispala, Hervanta, Lielahti, Tesoma, Linnainmaa, Messukylä and Peltolammi. Each is a hand-picked spot on
open ground with your car beside you (`JUMPS` in `src/main.js`). Travelling by tapping the map puts you on the
nearest ground that is not water or a building, and the car on ground it can drive away from. A link such as
`http://localhost:5173/#x=-943&y=-764&z=5` opens at a given position (metres from Keskustori) and zoom;
add `&m=map` for the free camera and `&ui=0` to hide the HUD (handy for screenshots).

## Layout

```
index.html, src/main.js     the demo (player, car, HUD, minimap)
src/mapdata.js              tile loading + world queries (surface, collision, street names)
src/renderer.js             camera, cached ground tiles, labels
src/ground.js               ground painter: terrain, water, roads, rails, props, shadows
src/buildings.js            leaning buildings, roofs, windows, layered tree crowns
src/traffic.js              ambient cars, buses, trams and pedestrians around a focus point
src/vehicles.js             vehicle kinds and handling, sprite drawing, the cars in the parking bays
src/style.js                palette and landmark colours — change the look here
src/textures.js, sprites.js procedural textures, tree/car/person sprites (no image files)
examples/minimal.html       40-line example of using the engine in your own page
map/                        the built map (89 MB) — this is the reusable asset
tools/                      build pipeline, the local server, and the two map checks
data/raw/                   downloaded OpenStreetMap extract (only needed for rebuilding; not in the repository)
```

## Using the map in your own game

```js
import { MapData, SURF } from './src/mapdata.js';
import { MapRenderer } from './src/renderer.js';

const data = await new MapData('map/').load();
const map = new MapRenderer(canvas, data);
map.cam.x = 0; map.cam.y = 0;   // metres; (0, 0) is Keskustori, x east, y south
map.cam.zoom = 8;               // screen pixels per metre

function frame() {
  map.render({
    ground(ctx) { map.applyWorld(ctx); /* sprites on the ground, in metres: under bridges, roofs and tree crowns */ },
    deck(ctx) { map.applyWorld(ctx); /* sprites that are up on a bridge deck */ },
    tunnel(ctx) { map.applyWorld(ctx); /* sprites inside a tunnel; only called while map.underground is true */ },
    overlay(ctx, view) { /* HUD-like things in screen pixels */ },
  });
  requestAnimationFrame(frame);
}
```

All four hooks are optional.

Useful calls:

| Call | What it gives you |
| --- | --- |
| `data.surfaceAt(x, y)` | surface code at a point (`SURF.ROAD`, `SURF.WATER`, `SURF.GRASS` …), 2 m resolution |
| `data.collide(pos, radius)` | pushes a circle out of building walls, returns `true` on contact (archways stay passable) |
| `data.roadAt(x, y)` | nearest named street: `{ name, kind, maxspeed }` |
| `data.placeNear(x, y)` | nearest district |
| `data.buildingsNear(x, y, r)` | building records around a point |
| `data.landmarks`, `data.places` | named landmarks and districts/lakes/parks with positions |
| `map.screenToWorld(px, py)` / `map.worldToScreen(x, y)` | coordinate conversion |
| `data.updateLevel(state, x, y, dirX, dirY)` | keeps `state.level` up to date after a move: 0 ground, 1 on an overpass, -1 in a tunnel (see below) |
| `data.constrainLevel(state, pos, radius)` | keeps a circle between the railings of the bridge / walls of the tunnel it is on |
| `data.snapLevel(state, x, y)` | after placing something directly (spawn, teleport): puts it on the deck if there is one at that spot |
| `data.treeCollide(pos, radius)` | pushes a circle out of tree trunks (use it for vehicles; `SURF.FOREST` marks ground vehicles should not enter) |
| `map.setLean(false)` | strict top-down view without the 3D lean |
| `map.focus = { x, y }`, `map.focusLevel` | buildings, tree crowns and bridge decks that would hide this point (your player) turn see-through |
| `map.underground = true` | tunnel view: the surface is dimmed and the tunnels with their traffic are shown |
| `map.tilt`, `map.camHeight` | strength of the lean (`tilt / camHeight` metres of wall shown per metre of height) |
| `map.overview()` | the whole city as one small canvas, for minimaps |

### Bridges and tunnels

Roads that cross at different heights are not junctions. Anything that moves carries a small state object,
`{ level: 0, id: 0 }` (add `car: true` for vehicles; `updateLevel` keeps a few notes of its own in it). Call
`data.updateLevel` after each move. The level changes only where the street really runs onto a bridge or into a
tunnel: come along the street and you are on level 1 for the whole deck -- every lane, tram track and pavement, out to
the railings -- and back on level 0 where the deck ends; cross the bridge's line from the side and you pass underneath
on level 0. While the level is not 0, use `data.constrainLevel` instead of `data.collide`. Draw each sprite in the hook
that matches its level.

A long bridge or tunnel is a chain of pieces, and pieces at different heights can cross (the service tunnels
across Rantatunneli, the ramps at Lakalaiva): the state remembers which height it is on, so a mover carries on from
piece to piece and is not grabbed by one that merely passes above or below.

`node tools/checklevels.mjs` drives and walks every bridge and tunnel of the built map with this same logic -- along
it in both directions from the street that leads to it, a little inside each of its edges, across every joint between
its pieces, and along every way that passes beneath or above it -- and lists the ones that do not behave like a road.
`--near x,y[,radius]` lists the structures around a point.

### Traffic

```js
import { Traffic } from './src/traffic.js';

const traffic = new Traffic(data, { density: 1 });   // 0.3 = quiet night, 2 = rush hour
await traffic.load();                                 // reads map/roadgraph.json

// every frame:
// the last two arguments let traffic react to the player and to vehicles standing about
traffic.update(dt, player, map.view(), { x, y, a, v, inCar, lvl, len, wid }, standingVehicles);
map.render({
  ground(ctx, view) { map.applyWorld(ctx); traffic.draw(ctx, view, map.cam.zoom, 0); },   // street level
  deck(ctx, view) { map.applyWorld(ctx); traffic.draw(ctx, view, map.cam.zoom, 1); },     // on overpasses
  tunnel(ctx, view) { map.applyWorld(ctx); traffic.draw(ctx, view, map.cam.zoom, -1); },  // in tunnels
});

const hit = traffic.pushOut(pos, radius, level);   // keeps the player out of vehicles; returns the one touched
const spec = traffic.take(hit);                    // remove a car from the traffic to drive or wreck it yourself
```

Vehicles and people only exist in a bubble around the focus point and appear outside the camera view.
`src/vehicles.js` has the rest of what a driving game needs: `makeVehicle(spec)` turns that spec (or a parked car from
`parkedCars(tile)`) into a drivable object, `VEHICLE_KINDS` holds top speed, acceleration and grip per kind, and
`drawVehicle(ctx, view, vehicle, lights)` draws any of them from a shared sprite atlas.
`traffic.cars`, `traffic.peds` and `traffic.trams` are plain arrays of objects with `x`, `y` and heading, if a game needs to inspect or draw them itself.
Cars follow `map/roadgraph.json`; pedestrians and trams follow the footpaths and tram tracks of the loaded detail tiles.

`tools/lib/projection.mjs` converts between map metres and GPS coordinates
(`makeProjection(lat0, lon0).forward(lon, lat)` / `.inverse(x, y)`), so real-world positions can be placed on the map.

### How it stays fast

- Below 1.25 px/m everything, buildings included, is baked into cached ground tiles.
- From 1.25 to 5 px/m (typical when driving fast) buildings and tree crowns come from a second, transparent tile
  layer drawn above the vehicles, so nothing is redrawn as vector shapes per frame.
- Above 5 px/m buildings and trees are drawn live and lean with the camera. They are drawn as single simple shapes
  (one outline per fill, window grids as one texture per wall, all tree sprites from one atlas image). Browsers handle
  thousands of those per frame, but compound paths and wide strokes are slow, so avoid them in per-frame drawing.

## Map data format (`map/`)

Plain JSON, independent of the renderer, so it can be loaded into any engine.

- **`meta.json`** — bounds, projection, tile grids, surface codes, attribution.
- **`hi/X_Y.json`** — 32 × 28 detail tiles of 512 m. Tile `X_Y` starts at
  `(minX + X·512, minY + Y·512)`. Coordinates inside a tile are integers in **decimetres** from that corner.
  - `areas` — ground cover polygons in draw order (`k`: `forest`, `water`, `park`, `residential`,
    `parking`, `pitch` …), clipped to the tile with a 16 m overlap. `p` = rings; the first is the outline, the rest are holes.
  - `roads` — whole centre lines: class `k` (`primary`, `residential`, `footway` …), width `w` in metres,
    name `n`, lanes `ln`, one-way `ow`, bridge `br`, tunnel `tn` (2 = passage through a building), layer `ly`,
    surface `sf` (`g` gravel, `d` dirt, `p` paving stones, `c` cobbles, `w` wood), speed limit `ms`.
    `ov: 1` marks a bridge that other roads, paths or tracks pass beneath (an overpass), and every other bridge way on
    the same slab. `fe` says which ends of an overpass or tunnel are open to the ordinary road (1 = start, 2 = end,
    3 = both): the ends where an ordinary road joins. Other ends continue into the next overpass / tunnel way.
    `ln` and `w` are the road's *through* lanes and their roadway (left out when it is the usual 2, or 1 for a one-way road).
    Turn lanes beside them are `pk: [left, right, laneWidth]`, counted in the direction of the line. The roadway of
    those turn lanes, and the wedges where a road changes width, are extra entries with `ax: 1` and `of` = the id of
    the road they belong to: draw and collide with them like road, but they are not roads to name or to route along.
  - `rails` — `rail` and `tram` centre lines (`ov` as for roads).
  - `bld` — buildings: kind `k`, height `h` and base height `mh` in metres, levels `lv`, roof shape `rs`, roof
    height `rh`, the compass bearing a one-plane roof falls towards `rd`, tagged colours `c` / `rc`, name `n`.
    `g: 1` marks a copy of a building whose home is a neighbouring tile; `part: 1` marks 3D building parts
    (`of` = the building they belong to, `pn` its name), `hp: 1` an outline that is replaced by its parts when drawn.
  - `trees` — flat list `x, y, crownRadius, type` (0 broadleaf, 1 birch, 2 spruce, 3 pine, 4 bush); `treesG` are neighbours' trees overlapping this tile.
  - `lines` — fences, hedges, walls, streams, cliffs, piers. `pts` — lamps, crossings (with road angle `a` and width `w`), benches, bus stops … `pois` — named shops, restaurants, services.
  - `surf` — 256 × 256 surface grid (2 m cells), run-length encoded as `code, count, code, count …`.
- **`lo/X_Y.json`** — 8 × 7 simplified tiles of 2048 m for zoomed-out views (same structure, no trees or props).
- **`roadgraph.json`** — the drivable network: `nodes` (`x, y` pairs in metres), `edges`
  (`a`, `b` node indices, class, length, name, one-way, speed limit, roundabout `rb`, shape points `p`) and
  `signals`, the indices of the junctions that have traffic lights.
- **`landmarks.json`**, **`places.json`** — named landmarks and districts / lakes / parks / peaks, in metres.

All polygon outlines have positive signed area in map coordinates (clockwise on screen), holes negative.

## Rebuilding or enlarging the map

1. Download `pirkanmaa.osm.pbf` from <https://download.openstreetmap.fr/extracts/europe/finland/>
   into `data/raw/`. The folder is not kept in the repository (the files are over 50 MB each), so a
   fresh clone needs this once; download again whenever you want fresher data.
2. `node tools/extract.mjs` — cuts the Tampere area out of the regional file (about 6 s).
3. `node --max-old-space-size=8000 tools/build.mjs` — writes `map/` (about 20 s).
4. `node tools/checklevels.mjs` — checks that every bridge and tunnel can be driven like a road (about 10 s).
5. `node tools/checkroads.mjs` — checks that no road's edge jumps sideways along its length (about 10 s).

The covered area is set in `tools/config.mjs` (`MIN_X`, `MIN_Y`, `TILES_X`, `TILES_Y`; keep the tile counts multiples of 4).
Tag-to-map rules live in `tools/lib/classify.mjs`; tree density and the surface grid are in `tools/build.mjs`.

### Landmarks

Churches, towers and other landmarks are mostly mapped in OpenStreetMap as many 3D parts: a nave, towers, spire
wedges, the rings of a tower's pod. The renderer draws the parts of one building as one thing, in sections from
the ground up (`prepGroup` in `src/buildings.js`), so a spire stands on the roof it rises from instead of being
sorted under it. Roofs follow the tagged shape and height: gables with their end walls, lean-to roofs, pyramids,
domes and onion domes. A church has tall pointed windows and crosses on its spires; a mast or a water tower has
plain walls. Colours and a few special looks by name are in `src/style.js` (`NAMED`, `LOOKS`).

Where OpenStreetMap has only a flat outline, `tools/lib/landmarks.mjs` adds hand-made parts at build time: the
onion domes of the Orthodox church, the tower of Messukylä church, the cabin of the Pispala shot tower, the
gallery of the Pyynikki look-out tower. They are stylised, not surveyed.

### Frame rate

Close up, buildings and tree crowns are drawn every frame so that they lean with the camera, and that is most of
the cost of a frame; the busiest view in the city is Keskustori. What keeps it fast:

- The walls of a building are filled in runs and their windows drawn after each run, from one prepared sheet of
  windows per building type. The browser sends such runs to the graphics card in batches; wall, windows, wall,
  windows it cannot batch. A run ends where the next wall would cover one already in it.
- The parts of a multi-part building are cut into sections only where that changes the picture (see Landmarks).
- Place and street names are drawn once each and kept as small pictures.
- `MapRenderer.detail` runs from 3 (everything) to 0: 2 keeps windows on large walls only and drops roof outlines,
  1 has no windows, 0 takes buildings from baked tiles with a fixed lean, as the zoomed-out view does. The game
  lowers it a step when frames keep arriving late and raises it again when they are on time, waiting longer each
  time a raise turns out to be too much. The counter in the corner shows the true frame rate, and the detail level
  when it is not full.

### Lanes and widths

OpenStreetMap gives lanes piece by piece: two lanes, three where a turn lane starts, two again after the junction,
nothing at all on the next piece. Drawn as tagged, a road jumps in width every hundred metres. `tools/lib/lanes.mjs`
plans each road as a whole instead:

- A one-way piece without a lanes tag takes its lanes from the tagged pieces of the same road around it; where a
  two-way street splits round an island, each half gets half of the street's lanes.
- A stretch of up to 220 m with more lanes than the road before and after it is that road with turn lanes beside it.
  Its through lanes keep their place, so lane lines and traffic run straight on, and the extra lanes become pockets
  on the side the `turn:lanes` tags give (where nothing says: the side a slip road leaves or joins on, else next to
  the oncoming carriageway, or the outside of a motorway).
- A pocket that starts or ends in mid-block tapers; one that leads to or from a slip road runs on along it; one
  that ends at a junction ends square, like a stop line.
- Where the roadway itself changes width between two pieces (a real lane drop, another road class, a width tag),
  wedges beside the narrower piece take it there over 6-25 m.
- Widths come from one rule (`roadWidth` in `classify.mjs`): big roads are as wide as their lanes, streets are as
  wide as streets are however their one or two lanes happen to be tagged, and a `width` tag is used when it is in
  the range such a road could have.

`node tools/checkroads.mjs` measures the result: at every joint between two pieces of a road it walks 40 m either
way and reports any place where an edge of the roadway moves more than 0.8 m sideways within a metre. It also lists
the roads whose through lanes change most often. `--road "Lempääläntie"` prints one road piece by piece, and
`--at x,y` the measurements of the joint nearest to a position.

## Licence of the map data

The map is derived from OpenStreetMap, © OpenStreetMap contributors, under the
[Open Database License](https://www.openstreetmap.org/copyright). Any game or app that uses it must show the credit
“Map data © OpenStreetMap contributors”, and if you publish a modified version of the map *data* it has to stay under the same licence.
Your own game code and art are not affected.

## Known limits

- Heights are real where OpenStreetMap has them (about 20 % of buildings); the rest are estimated from building type and size.
- Landmarks are as detailed as their mapping. The cathedral, Aleksanteri church, the Old Church, Näsinneula and
  the Hervanta water tower are mapped in 3D; most other churches and the other water towers are plain outlines
  with a guessed height, apart from the few with hand-made parts.
- Trees inside forests, parks and gardens are generated (deterministically); only about 7 600 are individually mapped.
- Terrain elevation is not included — the ridge at Pyynikki and the hill of Pispala are flat here, with cliffs drawn as lines.
- Bridges are real over/under crossings, but their decks are drawn at street position with a shadow and a side face
  rather than leaning like buildings, and there are no ramps: a deck is level from end to end. Where one bridge
  crosses another (four places, all at motorway interchanges) you stay on the one you drove onto, but the two decks
  are drawn in one pass and things on them can bump into each other.
- Bridges and tunnels keep all their lanes in one roadway, without pockets or tapers, because their decks and tubes
  are built from it. At eight of their ends the road therefore still changes width in a step of about a metre.
- Lane counts are OpenStreetMap's. Where it says a road really narrows to one lane for a short stretch (Lempääläntie
  south of Koivistonkylä does, twice), the map narrows too, with tapers.
- The level logic follows OpenStreetMap's bridge and tunnel tags. Around the railway station the tracks are tagged
  as one long bridge and the pedestrian tunnels as a web of short pieces, so levels there can change in odd places.
- Traffic is still simple: lights have two fixed phases without turn arrows, drivers head for a random far-away
  point rather than a real destination, and pedestrians ignore the lights and each other. At busy merges two cars
  occasionally clip through each other, and now and then one runs a red light at a complicated junction.
- Vehicles knocked loose slide and stop but do not tumble, and only cars can be taken from the parking bays.
