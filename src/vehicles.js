// Vehicles as game objects: kinds and how they drive, fast sprite drawing, and the cars that
// stand in the city's mapped parking bays.
import { obbOf } from './buildings.js';
import { hash01, SHADOW } from './style.js';
import { CAR_COLOURS, drawCar, drawBus, drawTruck } from './sprites.js';

// type: 0 car, 1 van, 2 bus, 3 truck (the same numbers the traffic uses)
// vtop m/s on tarmac, acc and brake m/s^2, wb wheelbase m, grip = cornering limit m/s^2
export const VEHICLE_KINDS = [
  { name: 'Car', len: 4.4, wid: 1.82, vtop: 53, acc: 9, brake: 20, wb: 2.65, grip: 15 },
  { name: 'Van', len: 5.3, wid: 1.98, vtop: 44, acc: 6.5, brake: 17, wb: 3.3, grip: 12 },
  { name: 'Bus', len: 12, wid: 2.55, vtop: 30, acc: 3.4, brake: 13, wb: 6.2, grip: 8 },
  { name: 'Truck', len: 8, wid: 2.45, vtop: 33, acc: 4, brake: 13, wb: 4.6, grip: 8 },
];

// A vehicle the player can drive, push around or leave standing.
export function makeVehicle(o) {
  const kind = VEHICLE_KINDS[o.type || 0];
  const len = o.len || kind.len;
  const wid = o.wid || kind.wid;
  const r = wid / 2 + 0.07;
  const half = Math.max(0, len / 2 - r);
  return {
    x: o.x, y: o.y, a: o.a || 0, v: 0, steer: 0, type: o.type || 0, len, wid, colour: o.colour || '#c8402f', box: o.box || '#e6e4dc',
    lv: { level: o.lvl || 0, id: 0, car: true }, // 0 ground, 1 bridge deck, -1 tunnel
    vx: 0, vy: 0, spin: 0, // sliding after being shoved
    braking: false, r, half,
    // collision circles along the body, as distances from the centre
    circles: len > 6.5 ? [half, half / 3, -half / 3, -half] : [half, -half],
  };
}

// ---------------------------------------------------------------- sprites
// Every vehicle look is drawn once into one shared atlas image; after that a vehicle costs two
// drawImage calls per frame (shadow + body). Because all of them come from the same image the
// browser can batch them, which keeps hundreds of parked cars cheap.
const PPM = 24; // sprite pixels per metre
const PAD = 0.35; // metres of margin around the body (tyres, lights)
const ATLAS_W = 2048;
const ATLAS_H = 1024;
const slots = new Map();
let atlas = null;
let actx = null;
let shelfX = 0;
let shelfY = 0;
let shelfH = 0;
let shadowSlot = null;

function alloc(w, h) {
  if (!atlas) {
    atlas = document.createElement('canvas');
    atlas.width = ATLAS_W;
    atlas.height = ATLAS_H;
    actx = atlas.getContext('2d');
  }
  if (shelfX + w > ATLAS_W) {
    shelfX = 0;
    shelfY += shelfH + 2;
    shelfH = 0;
  }
  const r = { x: shelfX, y: shelfY, w, h };
  shelfX += w + 2;
  shelfH = Math.max(shelfH, h);
  return r;
}
function spriteFor(type, colour, box, lights) {
  // trucks: the cab keeps one colour so the number of different looks stays small
  const key = type === 3 ? '3' + box + lights : type + colour + lights;
  let s = slots.get(key);
  if (s) return s;
  const kind = VEHICLE_KINDS[type];
  s = alloc(Math.ceil((kind.len + PAD * 2) * PPM), Math.ceil((kind.wid + PAD * 2) * PPM));
  s.kl = kind.len + PAD * 2;
  s.kw = kind.wid + PAD * 2;
  s.len = kind.len;
  s.wid = kind.wid;
  actx.save();
  actx.beginPath();
  actx.rect(s.x, s.y, s.w, s.h);
  actx.clip();
  actx.setTransform(PPM, 0, 0, PPM, s.x + s.w / 2, s.y + s.h / 2);
  if (type === 2) drawBus(actx, 0, 0, 0, colour, kind.len, kind.wid, lights === 2, false);
  else if (type === 3) drawTruck(actx, 0, 0, 0, '#c9cdd2', box || '#e6e4dc', kind.len, kind.wid, lights === 2, false);
  else drawCar(actx, 0, 0, 0, colour, kind.len, kind.wid, lights, false);
  actx.restore();
  slots.set(key, s);
  return s;
}
function getShadow() {
  if (shadowSlot) return shadowSlot;
  const s = alloc(96, 48);
  actx.setTransform(1, 0, 0, 1, 0, 0);
  actx.fillStyle = 'rgba(12,16,34,0.30)';
  actx.beginPath();
  actx.roundRect(s.x + 4, s.y + 4, 88, 40, 10);
  actx.fill();
  shadowSlot = s;
  return s;
}

// Draw a vehicle { x, y, a, type, colour, box, len, wid }. view = the renderer's view object.
// lights: 0 off, 1 on, 2 braking. Sets its own transform (call map.applyWorld again afterwards
// if you go on drawing in metres).
export function drawVehicle(ctx, view, o, lights = 0) {
  const z = view.z;
  const cos = Math.cos(o.a) * z;
  const sin = Math.sin(o.a) * z;
  const sx = (o.x - view.cx) * z + view.W / 2;
  const sy = (o.y - view.cy) * z + view.H / 2;
  const lift = o.type >= 2 ? 1.7 : 0.9;
  const sh = getShadow();
  const s = spriteFor(o.type, o.colour, o.box, lights);
  ctx.setTransform(cos, sin, -sin, cos, sx + SHADOW.x * lift * z, sy + SHADOW.y * lift * z);
  ctx.drawImage(atlas, sh.x, sh.y, sh.w, sh.h, -o.len / 2 - 0.1, -o.wid / 2 - 0.1, o.len + 0.2, o.wid + 0.2);
  // the sprite is drawn at its kind's standard size and stretched to this vehicle's size
  const L = (s.kl * o.len) / s.len;
  const Wd = (s.kw * o.wid) / s.wid;
  ctx.setTransform(cos, sin, -sin, cos, sx, sy);
  ctx.drawImage(atlas, s.x, s.y, s.w, s.h, -L / 2, -Wd / 2, L, Wd);
}

// ---------------------------------------------------------------- parked cars
// Cars standing in the mapped parking bays of a tile: [{ id, x, y, a, type, colour, len, wid }],
// world coordinates. Which bays are occupied and by what is fixed by the bay's id, so the city
// looks the same on every visit.
export function parkedCars(t) {
  let list = t.cache.parked;
  if (list) return list;
  list = t.cache.parked = [];
  for (const a of t.areas) {
    if (a.k !== 'pspace' || a.id === undefined || a.rings[0].length > 16) continue;
    if (hash01(a.id, 7) >= 0.46) continue;
    const ob = obbOf(a.rings[0]);
    if (!ob || ob.hu < 1.9 || ob.hu > 4.2 || ob.hv < 0.95 || ob.hv > 2.2) continue;
    // bays near a tile edge are stored in both tiles: the tile that holds the centre owns the car
    if (ob.cx < 0 || ob.cx >= t.size || ob.cy < 0 || ob.cy >= t.size) continue;
    const flip = hash01(a.id, 8) < 0.5 ? Math.PI : 0;
    list.push({
      id: a.id, x: t.ox + ob.cx, y: t.oy + ob.cy, a: Math.atan2(ob.uy, ob.ux) + flip, type: 0, box: '',
      colour: CAR_COLOURS[Math.floor(hash01(a.id, 9) * CAR_COLOURS.length)],
      len: Math.min(4.7, ob.hu * 2 - 0.5) * (0.9 + hash01(a.id, 10) * 0.1), wid: Math.min(1.85, ob.hv * 2 - 0.4),
    });
  }
  return list;
}

// Distance from a point to the body of a vehicle-like { x, y, a, len, wid } (0 when touching).
export function distToBody(px, py, o) {
  const hx = Math.cos(o.a);
  const hy = Math.sin(o.a);
  const half = Math.max(0, o.len / 2 - o.wid / 2);
  let u = (px - o.x) * hx + (py - o.y) * hy;
  u = u < -half ? -half : u > half ? half : u;
  return Math.max(0, Math.hypot(px - o.x - hx * u, py - o.y - hy * u) - o.wid / 2);
}

// Push a circle out of a standing vehicle-like body. Returns the push direction { nx, ny } or null.
const PUSH = { nx: 0, ny: 0, pen: 0 };
export function pushFromBody(pos, r, o) {
  const hx = Math.cos(o.a);
  const hy = Math.sin(o.a);
  const half = Math.max(0, o.len / 2 - o.wid / 2);
  let u = (pos.x - o.x) * hx + (pos.y - o.y) * hy;
  u = u < -half ? -half : u > half ? half : u;
  let dx = pos.x - o.x - hx * u;
  let dy = pos.y - o.y - hy * u;
  let d = Math.hypot(dx, dy);
  const min = r + o.wid / 2;
  if (d >= min) return null;
  if (d < 1e-3) {
    dx = -hy;
    dy = hx;
    d = 1;
  }
  PUSH.nx = dx / d;
  PUSH.ny = dy / d;
  PUSH.pen = min - d;
  pos.x += PUSH.nx * PUSH.pen;
  pos.y += PUSH.ny * PUSH.pen;
  return PUSH;
}
