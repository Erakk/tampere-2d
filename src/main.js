// Demo: explore Tampere on foot or in any vehicle you can get your hands on.
import { MapData, SURF } from './mapdata.js';
import { MapRenderer } from './renderer.js';
import { drawPerson } from './sprites.js';
import { Traffic } from './traffic.js';
import { VEHICLE_KINDS, makeVehicle, drawVehicle, parkedCars, distToBody, pushFromBody } from './vehicles.js';
import { makeProjection } from '../tools/lib/projection.mjs';

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const JUMPS = [
  ['Keskustori', 0, 0],
  ['Näsinneula', 'näsinneula'],
  ['Railway station', 'rautatieasema'],
  ['Cathedral', 'tuomiokirkko'],
  ['Pyynikki tower', 'pyynikin näkötorni'],
  ['Nokia Arena', 'nokia arena'],
  ['Kaleva church', 'kalevan kirkko'],
  ['Pispala', 'haulitorni'],
  ['Hervanta', 'hervannan vesitorni'],
];

async function boot() {
  const data = await new MapData('map/').load();
  const R = new MapRenderer(canvas, data);
  const proj = makeProjection(data.meta.projection.lat0, data.meta.projection.lon0);
  const B = data.bounds;

  // ---------------------------------------------------------------- state
  // lv = which level a thing is on: 0 ground, 1 bridge deck, -1 tunnel (see MapData.updateLevel)
  const player = { x: 12, y: 20, a: 0, phase: 0, moving: false, veh: null, lv: { level: 0, id: 0 } };
  // every vehicle the player has driven, shoved or knocked off the road; they stay where they are left
  const vehicles = [makeVehicle({ x: 20, y: 34, colour: '#c8402f' })];
  let lastVeh = vehicles[0]; // the one that C brings back
  const taken = new Set(); // parking bays whose car has been taken or shoved away
  const runners = []; // drivers who were thrown out of their cars
  const levelNow = () => (player.veh ? player.veh.lv.level : player.lv.level);
  const traffic = new Traffic(data);
  traffic.load().catch((err) => console.error('traffic failed to load', err));
  // handy for debugging and experiments in the console
  window.tampere = { data, R, player, vehicles, traffic, taken, get car() { return player.veh || lastVeh; } };
  let mode = 'play'; // 'play' follows the player, 'map' is the free overview
  // The zoom while playing. Only the mouse wheel changes it: it stays the same on foot, in a
  // vehicle and at any speed.
  let playZoom = 8;
  const keys = new Set();
  let pendingPlace = null; // teleport target waiting for its tile to load
  let tiltOn = true;

  // start position / view from the URL hash: #x=..&y=..&z=..&m=map
  const hp = new URLSearchParams(location.hash.slice(1));
  if (hp.has('x') && hp.has('y')) {
    player.x = +hp.get('x');
    player.y = +hp.get('y');
    lastVeh.x = player.x + 5;
    lastVeh.y = player.y + 3;
  }
  if (hp.has('z')) playZoom = clamp(+hp.get('z'), 0.03, 40);
  R.cam.x = player.x;
  R.cam.y = player.y;
  R.cam.zoom = playZoom;
  if (hp.get('m') === 'map') {
    mode = 'map';
    R.cam.zoom = hp.has('z') ? +hp.get('z') : R.zoomToFit();
    if (!hp.has('x')) {
      R.cam.x = (B.minX + B.maxX) / 2;
      R.cam.y = (B.minY + B.maxY) / 2;
    }
  }
  if (hp.get('tilt') === '0') {
    tiltOn = false;
    R.setLean(false);
  }
  if (hp.get('ui') === '0') for (const id of ['where', 'jump', 'status', 'tools', 'mini', 'help', 'hint']) $(id).style.display = 'none';

  // ---------------------------------------------------------------- helpers
  const blockedFoot = (x, y) => {
    const s = data.surfaceAt(x, y);
    return s === SURF.WATER || s === -1;
  };
  function banner(text, ms = 2600) {
    const el = $('banner');
    el.textContent = text;
    el.classList.add('on');
    clearTimeout(banner.t);
    banner.t = setTimeout(() => el.classList.remove('on'), ms);
  }
  // move a point to the closest spot that is not water or inside a building
  function settle(pos) {
    if (!data.hiAt(pos.x, pos.y)) return false;
    const free = (x, y) => {
      const s = data.surfaceAt(x, y);
      return s !== SURF.WATER && s !== SURF.BUILDING && s !== -1;
    };
    if (free(pos.x, pos.y)) return true;
    for (let r = 3; r < 400; r += 3)
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2 + r;
        const x = pos.x + Math.cos(a) * r;
        const y = pos.y + Math.sin(a) * r;
        if (data.hiAt(x, y) && free(x, y)) {
          pos.x = x;
          pos.y = y;
          return true;
        }
      }
    return true;
  }
  function travel(x, y, label) {
    x = clamp(x, B.minX + 5, B.maxX - 5);
    y = clamp(y, B.minY + 5, B.maxY - 5);
    pendingPlace = { x, y };
    if (mode === 'map') setMode('play');
    R.cam.x = x;
    R.cam.y = y;
    if (label) banner(label);
  }
  function setMode(m) {
    if (m === mode) return;
    if (m === 'map') {
      mode = 'map';
      R.cam.zoom = Math.max(R.zoomToFit(), 0.05);
      R.cam.x = (B.minX + B.maxX) / 2;
      R.cam.y = (B.minY + B.maxY) / 2;
      banner('Map — drag to pan, wheel to zoom, click to travel there. M to close.', 4200);
    } else {
      mode = 'play';
      R.cam.zoom = playZoom; // back to exactly the zoom you had before opening the map
      R.cam.x = player.x;
      R.cam.y = player.y;
    }
    $('bMap').classList.toggle('on', mode === 'map');
    canvas.style.cursor = mode === 'map' ? 'grab' : 'default';
  }

  // ---------------------------------------------------------------- vehicles: taking and leaving
  // parked cars of the tiles around a point (ground level only)
  const nearParked = [];
  function parkedAround(x, y, r) {
    nearParked.length = 0;
    const s = data.meta.hi.tileSize;
    for (let ty = Math.floor((y - r - B.minY) / s); ty <= Math.floor((y + r - B.minY) / s); ty++)
      for (let tx = Math.floor((x - r - B.minX) / s); tx <= Math.floor((x + r - B.minX) / s); tx++) {
        const t = data.tile('hi', tx, ty, false);
        if (!t) continue;
        for (const pc of parkedCars(t)) {
          if (taken.has(pc.id) || Math.abs(pc.x - x) > r || Math.abs(pc.y - y) > r) continue;
          nearParked.push(pc);
        }
      }
    return nearParked;
  }
  // The vehicle the player could get into right now: their own, a parked one, or one in traffic
  // that is standing or crawling. Returns { kind, o, d } or null.
  function takeable() {
    const lvl = player.lv.level;
    let best = null;
    let bd = 1.7; // metres from the bodywork
    for (const o of vehicles) {
      if (o.lv.level !== lvl) continue;
      const d = distToBody(player.x, player.y, o);
      if (d < bd) {
        bd = d;
        best = { kind: 'own', o };
      }
    }
    for (const c of traffic.cars) {
      if (c.lvl !== lvl || c.v > 4.5 || Math.abs(c.x - player.x) > 9 || Math.abs(c.y - player.y) > 9) continue;
      const d = distToBody(player.x, player.y, c);
      if (d < bd) {
        bd = d;
        best = { kind: 'traffic', o: c };
      }
    }
    if (lvl === 0)
      for (const pc of parkedAround(player.x, player.y, 6)) {
        const d = distToBody(player.x, player.y, pc);
        if (d < bd) {
          bd = d;
          best = { kind: 'parked', o: pc };
        }
      }
    return best;
  }
  function adopt(spec) {
    const v = makeVehicle(spec);
    vehicles.push(v);
    // keep the list short: forget the oldest ones that are far away
    for (let i = 0; vehicles.length > 30 && i < vehicles.length; i++) {
      const o = vehicles[i];
      if (o === player.veh || o === lastVeh || o === v || Math.hypot(o.x - player.x, o.y - player.y) < 250) continue;
      vehicles.splice(i--, 1);
    }
    return v;
  }
  function getIn(cand) {
    let v;
    if (cand.kind === 'own') v = cand.o;
    else if (cand.kind === 'parked') {
      taken.add(cand.o.id);
      v = adopt(cand.o);
    } else {
      // pull the driver out; they run for it
      const c = cand.o;
      v = adopt(traffic.take(c));
      const lx = Math.sin(v.a);
      const ly = -Math.cos(v.a);
      runners.push({
        x: v.x + lx * (v.wid / 2 + 0.6), y: v.y + ly * (v.wid / 2 + 0.6), a: Math.atan2(ly, lx) + (Math.random() - 0.5), t: 0, phase: 0,
        shirt: ['#d9a441', '#2f5f9a', '#e8e6df', '#8b4f9a', '#3f7d4f'][Math.floor(Math.random() * 5)], hair: '#3b2a1e', trousers: '#30343c',
      });
    }
    v.vx = v.vy = v.spin = 0;
    v.v = 0;
    player.veh = v;
    lastVeh = v;
    if (cand.kind !== 'own') banner(cand.kind === 'traffic' ? `${VEHICLE_KINDS[v.type].name} taken — the driver is not happy` : `${VEHICLE_KINDS[v.type].name} taken`);
  }
  function getOut() {
    const v = player.veh;
    if (Math.abs(v.v) >= 3) return banner('Slow down first');
    player.veh = null;
    player.lv = { level: v.lv.level, id: v.lv.id, ly: v.lv.ly }; // step out onto the same level: ground, bridge deck or tunnel
    const out = { x: v.x + Math.sin(v.a) * (v.wid / 2 + 0.75), y: v.y - Math.cos(v.a) * (v.wid / 2 + 0.75) };
    if (player.lv.level === 0) data.collide(out, 0.35);
    else data.constrainLevel(player.lv, out, 0.35);
    player.x = out.x;
    player.y = out.y;
    player.a = v.a;
    v.v = 0;
    v.braking = false;
  }

  // ---------------------------------------------------------------- input
  addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    keys.add(k);
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
    if (e.repeat) return;
    if (k === 'm') setMode(mode === 'map' ? 'play' : 'map');
    else if (k === 'Escape' && mode === 'map') setMode('play');
    else if (k === 'l') toggleLabels();
    else if (k === 'p') toggleTilt();
    else if (k === 'h') $('help').classList.toggle('min');
    else if (k === 't') toggleTraffic();
    else if (k === 'e' && mode === 'play') {
      if (player.veh) getOut();
      else {
        const cand = takeable();
        if (cand) getIn(cand);
        else banner('No vehicle within reach — walk up to one, or press C to bring your last one here');
      }
    } else if (k === 'c' && mode === 'play' && !player.veh) {
      const v = lastVeh;
      v.x = player.x + 3.2;
      v.y = player.y + 1.5;
      v.v = v.vx = v.vy = 0;
      v.lv = { level: player.lv.level, id: player.lv.id, ly: player.lv.ly, car: true };
      if (v.lv.level === 0) data.collide(v, 1.4);
      else {
        v.x = player.x + 1.2;
        v.y = player.y + 0.6;
        data.constrainLevel(v.lv, v, 1);
      }
      if (!vehicles.includes(v)) vehicles.push(v);
      banner(`Your ${VEHICLE_KINDS[v.type].name.toLowerCase()} is here — press E to get in`);
    }
  });
  addEventListener('keyup', (e) => keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key));
  addEventListener('blur', () => keys.clear());
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const f = Math.exp(-e.deltaY * 0.0014);
      const before = R.screenToWorld(e.clientX, e.clientY);
      const minZ = Math.max(0.03, R.zoomToFit() * 0.7);
      R.cam.zoom = clamp(R.cam.zoom * f, minZ, 40);
      if (mode === 'map') {
        const after = R.screenToWorld(e.clientX, e.clientY);
        R.cam.x += before.x - after.x;
        R.cam.y += before.y - after.y;
      } else playZoom = R.cam.zoom;
    },
    { passive: false },
  );
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, moved: 0 };
    if (mode === 'map') canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (mode === 'map') {
      R.cam.x -= dx / R.cam.zoom;
      R.cam.y -= dy / R.cam.zoom;
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    if (drag && drag.moved < 6 && mode === 'map') {
      const w = R.screenToWorld(e.clientX, e.clientY);
      if (w.x > B.minX && w.x < B.maxX && w.y > B.minY && w.y < B.maxY) travel(w.x, w.y);
    }
    drag = null;
    if (mode === 'map') canvas.style.cursor = 'grab';
  });
  addEventListener('resize', () => R.resize());
  function toggleLabels() {
    R.showLabels = !R.showLabels;
    $('bLabels').classList.toggle('on', R.showLabels);
  }
  function toggleTilt() {
    tiltOn = !tiltOn;
    R.setLean(tiltOn);
    $('bTilt').classList.toggle('on', tiltOn);
  }
  function toggleTraffic() {
    traffic.enabled = !traffic.enabled;
    if (!traffic.enabled) traffic.clear();
    $('bTraffic').classList.toggle('on', traffic.enabled);
  }
  $('bMap').onclick = () => setMode(mode === 'map' ? 'play' : 'map');
  $('bLabels').onclick = toggleLabels;
  $('bTilt').onclick = toggleTilt;
  $('bTraffic').onclick = toggleTraffic;
  $('mini').onclick = () => setMode(mode === 'map' ? 'play' : 'map');
  for (const [label, a, b] of JUMPS) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.onclick = () => {
      if (typeof a === 'number') return travel(a, b, label);
      const lm = data.landmarks.find((l) => l.n.toLowerCase().includes(a));
      if (lm) travel(lm.x, lm.y + 30, lm.n);
    };
    $('jump').appendChild(btn);
  }

  // ---------------------------------------------------------------- simulation
  const SOLID_ROAD = new Set([SURF.ROAD, SURF.PAVED, SURF.PATH_PAVED, SURF.DECK, SURF.RAIL]);
  const P = { x: 0, y: 0 };
  // Is any part of the vehicle standing among forest trees? Vehicles cannot go there; people can.
  function inForest(v, x, y) {
    const dx = Math.cos(v.a);
    const dy = Math.sin(v.a);
    for (const off of v.circles) if (data.surfaceAt(x + dx * off, y + dy * off) === SURF.FOREST) return true;
    return false;
  }

  function drive(v, dt, up, down, left, right) {
    const kind = VEHICLE_KINDS[v.type];
    const surf = v.lv.level ? SURF.ROAD : data.surfaceAt(v.x, v.y);
    const onRoad = SOLID_ROAD.has(surf) || surf === SURF.COMMERCIAL || surf === SURF.INDUSTRIAL;
    const stuckInTrees = v.lv.level === 0 && inForest(v, v.x, v.y);
    // flat out on tarmac only; grass, gravel and soft paths are slow
    const vtop = stuckInTrees ? 2 : onRoad ? kind.vtop : surf === SURF.PATH_SOFT ? Math.min(22, kind.vtop) : 14;
    v.braking = false;
    if (up) {
      if (v.v < 0) v.v += kind.brake * 0.9 * dt;
      else if (v.v < vtop) v.v += Math.max(0.6, kind.acc * (1 - v.v / vtop)) * dt;
    }
    if (down) {
      if (v.v > 0.4) {
        v.v -= kind.brake * dt;
        v.braking = true;
      } else v.v -= kind.acc * 0.65 * dt;
    }
    if (keys.has(' ')) {
      v.v -= Math.sign(v.v) * Math.min(Math.abs(v.v), kind.brake * 1.3 * dt);
      v.braking = true;
    }
    if (!up && !down) v.v -= Math.sign(v.v) * Math.min(Math.abs(v.v), (1 + 0.02 * Math.abs(v.v)) * dt);
    if (v.v > vtop) v.v -= ((v.v - vtop) * 2.5 + 5) * dt;
    v.v = clamp(v.v, -10, 60);
    // the faster it goes, the less it can turn (keeps cornering forces believable)
    const maxSteer = Math.min(0.6, Math.atan((kind.wb * kind.grip) / Math.max(1, v.v * v.v)));
    const target = ((right ? 1 : 0) - (left ? 1 : 0)) * maxSteer;
    v.steer += (target - v.steer) * Math.min(1, dt * 7);
    // move in steps of about a metre so a fast vehicle cannot skip through a wall or a bridge end
    const steps = Math.max(1, Math.ceil((Math.abs(v.v) * dt) / 1.2));
    const h = dt / steps;
    let wallHit = false;
    let scrape = false;
    for (let i = 0; i < steps; i++) {
      v.a += ((v.v * Math.tan(v.steer)) / kind.wb) * h;
      const ox = v.x;
      const oy = v.y;
      const dirx = Math.cos(v.a);
      const diry = Math.sin(v.a);
      const sgn = v.v >= 0 ? 1 : -1;
      v.x += dirx * v.v * h;
      v.y += diry * v.v * h;
      if (Math.abs(v.v) > 0.05) data.updateLevel(v.lv, v.x, v.y, dirx * sgn, diry * sgn);
      const lv = v.lv.level;
      // forest: slide along its edge instead of driving in
      if (lv === 0 && !stuckInTrees && inForest(v, v.x, v.y)) {
        if (!inForest(v, v.x, oy)) v.y = oy;
        else if (!inForest(v, ox, v.y)) v.x = ox;
        else {
          v.x = ox;
          v.y = oy;
        }
        wallHit = true;
      }
      for (const off of v.circles) {
        P.x = v.x + dirx * off;
        P.y = v.y + diry * off;
        const px = P.x;
        const py = P.y;
        if (lv === 0) {
          if (data.collide(P, v.r)) wallHit = true;
          if (data.treeCollide(P, v.r)) wallHit = true;
        } else if (data.constrainLevel(v.lv, P, v.r)) scrape = true; // bridge railing / tunnel wall
        // traffic: a nudge makes them stop, a real hit knocks them off the road
        const hitCar = traffic.pushOut(P, v.r, lv);
        if (hitCar) {
          wallHit = true;
          if (hitCar.kind === 0 && Math.abs(v.v) > 8.5) {
            const w = adopt(traffic.take(hitCar));
            w.vx = dirx * v.v * 0.6;
            w.vy = diry * v.v * 0.6;
            w.spin = (Math.random() - 0.5) * 2.4;
            v.v *= 0.55;
          }
        }
        v.x += P.x - px;
        v.y += P.y - py;
      }
      // other standing vehicles get shoved; parked cars too once hit hard enough
      for (const o of vehicles) {
        if (o === v || o.lv.level !== lv || Math.abs(o.x - v.x) > 16 || Math.abs(o.y - v.y) > 16) continue;
        for (const off of v.circles) {
          P.x = v.x + dirx * off;
          P.y = v.y + diry * off;
          const res = pushFromBody(P, v.r, o);
          if (!res) continue;
          const closing = Math.max(0, -(dirx * res.nx + diry * res.ny) * v.v);
          v.x += res.nx * res.pen * 0.4;
          v.y += res.ny * res.pen * 0.4;
          o.x -= res.nx * res.pen * 0.6;
          o.y -= res.ny * res.pen * 0.6;
          o.vx -= res.nx * closing * 0.7;
          o.vy -= res.ny * closing * 0.7;
          o.spin += (Math.random() - 0.5) * closing * 0.12;
          if (closing > 0.5) v.v *= 0.8;
          scrape = true;
        }
      }
      if (lv === 0)
        for (const pc of parkedAround(v.x, v.y, 12)) {
          for (const off of v.circles) {
            P.x = v.x + dirx * off;
            P.y = v.y + diry * off;
            const px = P.x;
            const py = P.y;
            const res = pushFromBody(P, v.r, pc);
            if (!res) continue;
            if (Math.abs(v.v) > 6) {
              // hit hard enough to break it loose: from now on it is an ordinary loose vehicle
              taken.add(pc.id);
              const w = adopt(pc);
              w.vx = dirx * v.v * 0.5;
              w.vy = diry * v.v * 0.5;
              w.spin = (Math.random() - 0.5) * 2;
              v.v *= 0.6;
              break;
            }
            v.x += P.x - px;
            v.y += P.y - py;
            wallHit = true;
          }
        }
      const fx = v.x + dirx * sgn * (v.len / 2 - 0.2);
      const fy = v.y + diry * sgn * (v.len / 2 - 0.2);
      if ((lv === 0 && data.surfaceAt(fx, fy) === SURF.WATER) || fx < B.minX + 3 || fx > B.maxX - 3 || fy < B.minY + 3 || fy > B.maxY - 3) {
        v.x = ox;
        v.y = oy;
        v.v *= -0.25;
        break;
      }
    }
    if (wallHit) v.v *= Math.max(0, 1 - 6 * dt) * 0.92;
    else if (scrape) v.v *= Math.max(0, 1 - 1.2 * dt);
  }

  // vehicles that were shoved or knocked loose slide to a halt
  function slide(o, dt) {
    const sp = Math.hypot(o.vx, o.vy);
    if (sp < 0.05 && Math.abs(o.spin) < 0.02) {
      o.vx = o.vy = o.spin = 0;
      return;
    }
    o.x += o.vx * dt;
    o.y += o.vy * dt;
    o.a += o.spin * dt;
    const k = Math.max(0, sp - 7 * dt) / (sp || 1);
    o.vx *= k;
    o.vy *= k;
    o.spin *= Math.max(0, 1 - 2.5 * dt);
    if (o.lv.level !== 0) {
      if (data.constrainLevel(o.lv, o, o.r)) o.vx = o.vy = 0;
      return;
    }
    const dx = Math.cos(o.a);
    const dy = Math.sin(o.a);
    let hit = false;
    for (const off of o.circles) {
      P.x = o.x + dx * off;
      P.y = o.y + dy * off;
      const px = P.x;
      const py = P.y;
      if (data.collide(P, o.r) || data.treeCollide(P, o.r)) hit = true;
      o.x += P.x - px;
      o.y += P.y - py;
    }
    if (hit || data.surfaceAt(o.x, o.y) === SURF.WATER || inForest(o, o.x, o.y)) {
      o.x -= o.vx * dt;
      o.y -= o.vy * dt;
      o.vx *= -0.2;
      o.vy *= -0.2;
      o.spin *= 0.4;
    }
  }

  function update(dt) {
    if (pendingPlace) {
      if (settle(pendingPlace)) {
        player.x = pendingPlace.x;
        player.y = pendingPlace.y;
        data.snapLevel(player.lv, player.x, player.y);
        const v = player.veh || lastVeh;
        v.lv.level = player.lv.level;
        v.lv.ly = player.lv.ly;
        v.v = v.vx = v.vy = v.spin = 0;
        if (player.veh) {
          v.x = player.x;
          v.y = player.y;
        } else {
          // your last vehicle comes along
          v.x = player.x + 3.5;
          v.y = player.y + 2;
          if (v.lv.level === 0) data.collide(v, 1.4);
          else data.constrainLevel(v.lv, v, 1);
          if (!vehicles.includes(v)) vehicles.push(v);
        }
        pendingPlace = null;
      } else return;
    }
    if (mode !== 'play') return;
    const up = keys.has('w') || keys.has('ArrowUp');
    const down = keys.has('s') || keys.has('ArrowDown');
    const left = keys.has('a') || keys.has('ArrowLeft');
    const right = keys.has('d') || keys.has('ArrowRight');
    const veh = player.veh;
    if (veh) {
      drive(veh, dt, up, down, left, right);
      player.x = veh.x;
      player.y = veh.y;
      player.a = veh.a;
    } else {
      const dx = (right ? 1 : 0) - (left ? 1 : 0);
      const dy = (down ? 1 : 0) - (up ? 1 : 0);
      player.moving = dx !== 0 || dy !== 0;
      if (player.moving) {
        const sp = keys.has('Shift') ? 5.4 : 1.7;
        const l = Math.hypot(dx, dy);
        const p = { x: player.x + (dx / l) * sp * dt, y: player.y + (dy / l) * sp * dt };
        data.updateLevel(player.lv, p.x, p.y, dx / l, dy / l);
        const lv = player.lv.level;
        if (lv === 0) data.collide(p, 0.32);
        else data.constrainLevel(player.lv, p, 0.35);
        traffic.pushOut(p, 0.3, lv);
        for (const o of vehicles) if (o.lv.level === lv && Math.abs(o.x - p.x) < 9 && Math.abs(o.y - p.y) < 9) pushFromBody(p, 0.3, o);
        if (lv === 0) for (const pc of parkedAround(p.x, p.y, 6)) pushFromBody(p, 0.3, pc);
        if (lv !== 0 || !blockedFoot(p.x, p.y)) {
          player.x = clamp(p.x, B.minX + 2, B.maxX - 2);
          player.y = clamp(p.y, B.minY + 2, B.maxY - 2);
        }
        // turn smoothly towards the walking direction
        let da = Math.atan2(dy, dx) - player.a;
        da = Math.atan2(Math.sin(da), Math.cos(da));
        player.a += da * Math.min(1, dt * 12);
        player.phase += dt * sp * 4.2;
      }
    }
    for (const o of vehicles) if (o !== veh && (o.vx || o.vy || o.spin)) slide(o, dt);
    // drivers thrown out of their cars run off and are forgotten
    for (let i = runners.length - 1; i >= 0; i--) {
      const r = runners[i];
      r.t += dt;
      r.x += Math.cos(r.a) * 4.6 * dt;
      r.y += Math.sin(r.a) * 4.6 * dt;
      r.phase += dt * 19;
      if (data.collide(r, 0.3) || blockedFoot(r.x, r.y)) r.a += 1.3;
      if (r.t > 9 || Math.hypot(r.x - player.x, r.y - player.y) > 160) runners.splice(i, 1);
    }
    // camera: follows, looking a little ahead when driving; the zoom never changes by itself
    const lead = veh ? clamp(veh.v * 0.55, -6, 26) : 0;
    const k = 1 - Math.exp(-dt * 5);
    R.cam.x += (player.x + Math.cos(player.a) * lead - R.cam.x) * k;
    R.cam.y += (player.y + Math.sin(player.a) * lead - R.cam.y) * k;
    R.cam.zoom = playZoom;
  }

  // ---------------------------------------------------------------- drawing
  function drawOverlay(ctx, v) {
    // locator ring so the player is never lost behind a tall building
    const x = (player.x - v.cx) * v.z + v.W / 2;
    const y = (player.y - v.cy) * v.z + v.H / 2;
    const d = R.dpr;
    if (mode === 'map' || R.cam.zoom < 2.5) {
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.beginPath();
      ctx.arc(x, y + 2 * d, 9 * d, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = '#ff5a3c';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2.5 * d;
      ctx.beginPath();
      ctx.arc(x, y, 7 * d, 0, 6.3);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1.5 * d;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(12 * d, (player.veh ? player.veh.len / 2 + 1.2 : 0.8) * v.z), 0, 6.3);
      ctx.stroke();
    }
  }
  // everything that stands on one level: 0 ground, 1 bridge decks, -1 tunnels
  function drawLevel(ctx, v, lvl) {
    const zoom = R.cam.zoom;
    if (zoom < 1.2) return;
    if (lvl === 0 && zoom >= 2) {
      // cars in the parking bays
      const s = data.meta.hi.tileSize;
      for (let ty = Math.floor((v.y0 - 4 - B.minY) / s); ty <= Math.floor((v.y1 + 4 - B.minY) / s); ty++)
        for (let tx = Math.floor((v.x0 - 4 - B.minX) / s); tx <= Math.floor((v.x1 + 4 - B.minX) / s); tx++) {
          const t = data.tile('hi', tx, ty, false);
          if (!t) continue;
          for (const pc of parkedCars(t)) {
            if (pc.x < v.x0 - 4 || pc.x > v.x1 + 4 || pc.y < v.y0 - 4 || pc.y > v.y1 + 4 || taken.has(pc.id)) continue;
            drawVehicle(ctx, v, pc, 0);
          }
        }
    }
    R.applyWorld(ctx);
    traffic.draw(ctx, v, zoom, lvl);
    for (const o of vehicles) {
      if (o.lv.level !== lvl || o.x < v.x0 - 8 || o.x > v.x1 + 8 || o.y < v.y0 - 8 || o.y > v.y1 + 8) continue;
      drawVehicle(ctx, v, o, o === player.veh ? (o.braking ? 2 : 1) : 0);
    }
    R.applyWorld(ctx);
    if (lvl === 0) for (const r of runners) drawPerson(ctx, r.x, r.y, r.a, r.phase, true, r.shirt, r.hair, r.trousers);
    if (!player.veh && player.lv.level === lvl) drawPerson(ctx, player.x, player.y, player.a, player.phase, player.moving);
  }
  const hooks = {
    ground: (ctx, v) => drawLevel(ctx, v, 0),
    deck: (ctx, v) => drawLevel(ctx, v, 1),
    tunnel: (ctx, v) => drawLevel(ctx, v, -1),
    overlay: drawOverlay,
  };
  const mini = $('minimap');
  const mctx = mini.getContext('2d');
  function drawMini() {
    const ov = R.overview();
    mctx.fillStyle = '#26303a';
    mctx.fillRect(0, 0, mini.width, mini.height);
    if (!ov) return;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(ov, 0, 0, ov.width, ov.height, 0, 0, mini.width, mini.height);
    const sx = mini.width / (B.maxX - B.minX);
    const sy = mini.height / (B.maxY - B.minY);
    const v = R.view();
    mctx.strokeStyle = 'rgba(255,255,255,0.85)';
    mctx.lineWidth = 1;
    const vw = Math.max(4, (v.x1 - v.x0) * sx);
    const vh = Math.max(4, (v.y1 - v.y0) * sy);
    mctx.strokeRect((v.cx - B.minX) * sx - vw / 2, (v.cy - B.minY) * sy - vh / 2, vw, vh);
    mctx.fillStyle = '#ff5a3c';
    mctx.strokeStyle = '#fff';
    mctx.lineWidth = 1.5;
    mctx.beginPath();
    mctx.arc((player.x - B.minX) * sx, (player.y - B.minY) * sy, 3.6, 0, 6.3);
    mctx.fill();
    mctx.stroke();
  }
  let hudT = 0;
  let fpsAcc = 0;
  let fpsN = 0;
  function hud(dt) {
    fpsAcc += dt;
    fpsN++;
    hudT -= dt;
    if (hudT > 0) return;
    hudT = 0.2;
    const px = mode === 'map' ? R.cam.x : player.x;
    const py = mode === 'map' ? R.cam.y : player.y;
    const road = mode === 'map' ? null : data.roadAt(px, py, 26);
    const place = data.placeNear(px, py);
    $('street').textContent = road ? road.name : place ? place.n : 'Tampere';
    $('district').textContent = road && place ? place.n : mode === 'map' ? 'Map view' : ' ';
    const ll = proj.inverse(px, py);
    $('coords').textContent = `${ll[1].toFixed(5)}° N  ${ll[0].toFixed(5)}° E   ·   x ${px.toFixed(0)} m  y ${py.toFixed(0)} m`;
    const veh = player.veh;
    const where = levelNow() > 0 ? ' · on a bridge' : levelNow() < 0 ? ' · in a tunnel' : '';
    $('mode').textContent = mode === 'map' ? 'Map' : (veh ? VEHICLE_KINDS[veh.type].name : keys.has('Shift') && player.moving ? 'Running' : 'On foot') + where;
    $('speed').style.display = veh && mode === 'play' ? '' : 'none';
    $('speed').firstChild.textContent = veh ? (Math.abs(veh.v) * 3.6).toFixed(0) : '0';
    $('fps').textContent = `${(fpsN / fpsAcc).toFixed(0)} fps · ${R.cam.zoom.toFixed(2)} px/m · ${traffic.stats.cars} cars · ${traffic.stats.peds} people · ${traffic.stats.trams} trams`;
    fpsAcc = 0;
    fpsN = 0;
    // what E would do right now
    let hint = '';
    if (mode === 'play' && !veh) {
      const cand = takeable();
      if (cand) hint = cand.kind === 'own' ? 'E — get in' : `E — take this ${VEHICLE_KINDS[cand.o.type].name.toLowerCase()}`;
    }
    $('hint').textContent = hint;
    $('hint').classList.toggle('on', !!hint);
    $('loading').classList.toggle('on', data.pending > 0 || R.pendingBakes > 0);
    drawMini();
  }

  // ---------------------------------------------------------------- loop
  $('boot').style.display = 'none';
  const statics = [];
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    tick(dt);
    requestAnimationFrame(frame);
  }
  // one step of the whole game; also callable by hand (tampere.step) for tests and experiments
  function tick(dt) {
    update(dt);
    R.focus = mode === 'play' ? player : null;
    R.focusLevel = levelNow();
    R.underground = mode === 'play' && levelNow() < 0;
    if (R.cam.zoom >= 0.9 && !pendingPlace) {
      const inPlay = mode === 'play';
      const veh = player.veh;
      statics.length = 0;
      for (const o of vehicles) if (o !== veh) statics.push(o);
      traffic.update(
        dt,
        inPlay ? player : R.cam,
        R.view(),
        inPlay ? { x: player.x, y: player.y, a: player.a, v: veh ? veh.v : player.moving ? 1.7 : 0, inCar: !!veh, lvl: levelNow(), len: veh ? veh.len : 0, wid: veh ? veh.wid : 0 } : null,
        statics,
      );
    }
    R.render(hooks);
    hud(dt);
  }
  window.tampere.step = tick;
  window.tampere.keys = keys;
  pendingPlace = { x: player.x, y: player.y };
  if (mode === 'play') banner('Welcome to Tampere — WASD to move, E next to any vehicle to take it, M for the map', 7000);
  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error(err);
  $('bootmsg').className = 'err';
  $('bootmsg').textContent = 'Could not load the map: ' + err.message + '. Start the local server with start.bat (or "node tools/serve.mjs") and open http://localhost:5173/ — opening index.html directly from disk does not work.';
});
