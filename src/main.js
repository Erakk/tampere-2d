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

// Places to start from: a name and a spot in map metres. Each spot is open ground or a quiet street
// just south of the place, so that it stands in view above you, with room for the car beside you.
// They are picked and checked by hand: a point worked out from the landmark can be indoors, in a
// forest or on a main road.
const JUMPS = [
  ['Keskustori', 0, 0],
  ['Näsinneula', -937, -730],
  ['Railway station', 623, -6],
  ['Cathedral', 456, -450],
  ['Pyynikki tower', -1524, 214],
  ['Nokia Arena', 700, 580],
  ['Kaleva church', 1755, -60],
  ['Pispala', -2640, -761],
  ['Hervanta', 3816, 4983],
  ['Lielahti', -4907, -2377],
  ['Tesoma', -7003, -778],
  ['Linnainmaa', 6691, 262],
  ['Messukylä', 4656, 1620],
  ['Peltolammi', -623, 4850],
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
  // Phones and tablets get a stick and buttons on the screen. stick: how far it is pushed, -1..1 each way.
  const stick = { x: 0, y: 0 };
  let touchUI = false;
  function useTouch() {
    touchUI = true;
    document.body.classList.add('touch');
  }
  let pendingPlace = null; // teleport target waiting for its tile to load
  let tiltOn = true;

  // start position / view from the URL hash: #x=..&y=..&z=..&m=map
  const hp = new URLSearchParams(location.hash.slice(1));
  // touch screen as the main way in (or #touch in the address, to try it with a mouse); a first touch turns it on too
  if (hp.has('touch') || matchMedia('(hover: none) and (pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent))) useTouch();
  addEventListener('pointerdown', (e) => e.pointerType === 'touch' && !touchUI && useTouch(), true);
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
  if (hp.get('ui') === '0') for (const id of ['where', 'jump', 'status', 'tools', 'mini', 'help', 'hint', 'touch']) $(id).style.display = 'none';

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
      return s !== SURF.WATER && s !== SURF.BUILDING && s !== -1 && !data.insideBuilding(x, y, 0.8);
    };
    if (free(pos.x, pos.y)) return true;
    // Outwards in rings, as far as it takes: the middle of Näsijärvi is kilometres from the shore.
    // A ring that reaches into map that is not loaded yet waits for it (the answer may be there).
    for (let r = 3; r < 6000; r += Math.max(3, r * 0.05)) {
      const n = r < 60 ? 16 : 32;
      let unknown = false;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + r;
        const x = pos.x + Math.cos(a) * r;
        const y = pos.y + Math.sin(a) * r;
        if (x < B.minX + 5 || x > B.maxX - 5 || y < B.minY + 5 || y > B.maxY - 5) continue;
        if (!data.hiAt(x, y)) unknown = true;
        else if (free(x, y)) {
          pos.x = x;
          pos.y = y;
          return true;
        }
      }
      if (unknown) return false;
    }
    return true;
  }
  // The closest ground to (x, y) that a vehicle can stand on: not water, forest or a building.
  function carSpot(x, y) {
    const ok = (px, py) => {
      const s = data.surfaceAt(px, py);
      return s !== SURF.WATER && s !== SURF.BUILDING && s !== SURF.FOREST && s !== -1 && !data.insideBuilding(px, py, 1.8);
    };
    if (ok(x, y)) return { x, y };
    for (let r = 2; r < 80; r += 2)
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + r;
        const px = x + Math.cos(a) * r;
        const py = y + Math.sin(a) * r;
        if (Math.hypot(px - player.x, py - player.y) > 2.2 && ok(px, py)) return { x: px, y: py };
      }
    return { x, y };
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
      banner(touchUI ? 'Map — drag to pan, pinch to zoom, tap to travel there' : 'Map — drag to pan, wheel to zoom, click to travel there. M to close.', 4200);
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
        else banner(touchUI ? 'No vehicle within reach — walk up to one, or tap CAR to bring your last one here' : 'No vehicle within reach — walk up to one, or press C to bring your last one here');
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
      banner(`Your ${VEHICLE_KINDS[v.type].name.toLowerCase()} is here — ${touchUI ? 'tap ENTER' : 'press E'} to get in`);
    }
  });
  addEventListener('keyup', (e) => keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key));
  addEventListener('blur', () => keys.clear());
  // Zoom by a factor about a point of the screen: the wheel, the + and - buttons, a pinch. Nothing else zooms.
  function zoomAt(f, cx, cy) {
    const before = R.screenToWorld(cx, cy);
    const minZ = Math.max(0.03, R.zoomToFit() * 0.7);
    R.cam.zoom = clamp(R.cam.zoom * f, minZ, 40);
    if (mode === 'map') {
      const after = R.screenToWorld(cx, cy);
      R.cam.x += before.x - after.x;
      R.cam.y += before.y - after.y;
    } else playZoom = R.cam.zoom;
  }
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * 0.0014), e.clientX, e.clientY);
    },
    { passive: false },
  );
  // keep getting a pointer's moves when it slides off the thing it went down on
  const capture = (el, id) => {
    try {
      el.setPointerCapture(id);
    } catch {
      // not a pointer the browser can capture: it still works while it stays on the element
    }
  };
  let drag = null;
  const fingers = new Map(); // the pointers that are down on the map
  let pinch = 0; // how far apart two fingers are, while there are two
  const spread = () => {
    const [a, b] = [...fingers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  canvas.addEventListener('pointerdown', (e) => {
    capture(canvas, e.pointerId);
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size >= 2) {
      pinch = spread().d;
      if (drag) drag.moved = 99; // a pinch is not a tap
      return;
    }
    drag = { x: e.clientX, y: e.clientY, moved: 0 };
    if (mode === 'map') canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', (e) => {
    const f = fingers.get(e.pointerId);
    if (f) {
      f.x = e.clientX;
      f.y = e.clientY;
    }
    if (fingers.size >= 2) {
      const s = spread();
      if (pinch > 0 && s.d > 0) zoomAt(s.d / pinch, s.x, s.y);
      pinch = s.d;
      return;
    }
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
  const lift = (e) => {
    fingers.delete(e.pointerId);
    pinch = 0;
    if (fingers.size) {
      // one finger of a pinch is still down: it carries on as a drag, never as a tap
      const [f] = [...fingers.values()];
      drag = { x: f.x, y: f.y, moved: 99 };
      return;
    }
    // a finger wobbles more than a mouse does while it taps
    if (drag && e.type === 'pointerup' && drag.moved < (e.pointerType === 'touch' ? 14 : 6) && mode === 'map') {
      const w = R.screenToWorld(e.clientX, e.clientY);
      if (w.x > B.minX && w.x < B.maxX && w.y > B.minY && w.y < B.maxY) travel(w.x, w.y);
    }
    drag = null;
    if (mode === 'map') canvas.style.cursor = 'grab';
  };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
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
  $('bZoomIn').onclick = () => zoomAt(1.35, innerWidth / 2, innerHeight / 2);
  $('bZoomOut').onclick = () => zoomAt(1 / 1.35, innerWidth / 2, innerHeight / 2);

  // ---- the stick and buttons on the screen
  {
    const base = $('stick');
    const knob = $('knob');
    let held = null;

    const push = (e) => {
      const r = base.getBoundingClientRect();
      const reach = (r.width / 2) * 0.72; // fully pushed a little inside the rim
      let x = (e.clientX - r.left - r.width / 2) / reach;
      let y = (e.clientY - r.top - r.height / 2) / reach;
      const m = Math.hypot(x, y);
      if (m > 1) {
        x /= m;
        y /= m;
      }
      stick.x = x;
      stick.y = y;
      knob.style.transform = `translate(${(x * reach).toFixed(1)}px, ${(y * reach).toFixed(1)}px)`;
    };
    const letGo = (e) => {
      if (e.pointerId !== held) return;
      held = null;
      stick.x = stick.y = 0;
      knob.style.transform = '';
    };
    base.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      held = e.pointerId;
      capture(base, held);
      push(e);
    });
    base.addEventListener('pointermove', (e) => e.pointerId === held && push(e));
    base.addEventListener('pointerup', letGo);
    base.addEventListener('pointercancel', letGo);
    // a button that is a key held down for as long as it is touched
    const hold = (el, key) => {
      const up = () => {
        keys.delete(key);
        el.classList.remove('down');
      };
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        capture(el, e.pointerId);
        keys.add(key);
        el.classList.add('down');
      });
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    };
    // a button that is one press of a key
    const press = (el, key) =>
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        dispatchEvent(new KeyboardEvent('keydown', { key }));
        dispatchEvent(new KeyboardEvent('keyup', { key }));
      });
    hold($('tGas'), 'w');
    hold($('tBrake'), 's');
    press($('tUse'), 'e');
    press($('tCar'), 'c');
    $('touch').addEventListener('contextmenu', (e) => e.preventDefault()); // a long press is not a right click
  }
  for (const [label, a, b] of JUMPS) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.onclick = () => {
      document.body.classList.remove('places');
      travel(a, b, label);
    };
    $('jump').appendChild(btn);
  }
  // on a small or a touch screen the list of places opens from a button
  $('bPlaces').onclick = () => document.body.classList.toggle('places');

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
    // Flat out on tarmac only. Gravel and soft paths cost a third of the top speed, grass and other
    // open ground half of it (a car: about 125 and 95 km/h). Among forest trees nothing moves fast.
    const vtop = stuckInTrees ? 2 : onRoad ? kind.vtop : kind.vtop * (surf === SURF.PATH_SOFT ? 0.65 : 0.5);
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
    // Faster than the ground allows: a car that leaves the road at speed runs on and loses the extra
    // over a few seconds, as on wet grass. Only undergrowth stops it short.
    if (v.v > vtop) v.v -= (stuckInTrees ? (v.v - vtop) * 2.5 + 5 : (v.v - vtop) * 0.22 + 1.5) * dt;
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
        // put down far from where the map was tapped (on the shore of a lake, say): look there at once
        if (Math.hypot(R.cam.x - player.x, R.cam.y - player.y) > 60) {
          R.cam.x = player.x;
          R.cam.y = player.y;
        }
        data.snapLevel(player.lv, player.x, player.y);
        const v = player.veh || lastVeh;
        v.lv.level = player.lv.level;
        v.lv.ly = player.lv.ly;
        v.v = v.vx = v.vy = v.spin = 0;
        if (player.veh) {
          v.x = player.x;
          v.y = player.y;
        } else {
          // your last vehicle comes along, on ground it can drive away from
          const spot = carSpot(player.x + 3.5, player.y + 2);
          v.x = spot.x;
          v.y = spot.y;
          if (v.lv.level === 0) data.collide(v, 1.4);
          else data.constrainLevel(v.lv, v, 1);
          if (!vehicles.includes(v)) vehicles.push(v);
        }
        pendingPlace = null;
      } else return;
    }
    if (mode !== 'play') return;
    let up = keys.has('w') || keys.has('ArrowUp');
    let down = keys.has('s') || keys.has('ArrowDown');
    let left = keys.has('a') || keys.has('ArrowLeft');
    let right = keys.has('d') || keys.has('ArrowRight');
    // the stick on the screen: pushed well to one side it is the key for that side
    const pushed = Math.hypot(stick.x, stick.y);
    if (pushed > 0.2) {
      if (stick.y < -0.38) up = true;
      if (stick.y > 0.38) down = true;
      if (stick.x < -0.38) left = true;
      if (stick.x > 0.38) right = true;
    }
    const veh = player.veh;
    if (veh) {
      drive(veh, dt, up, down, left, right);
      player.x = veh.x;
      player.y = veh.y;
      player.a = veh.a;
    } else {
      let dx = (right ? 1 : 0) - (left ? 1 : 0);
      let dy = (down ? 1 : 0) - (up ? 1 : 0);
      let run = keys.has('Shift');
      if (pushed > 0.2) {
        // on foot the stick points the way exactly, and pushed all the way it means run
        dx = stick.x;
        dy = stick.y;
        run = run || pushed > 0.8;
      }
      player.moving = dx !== 0 || dy !== 0;
      player.running = player.moving && run;
      if (player.moving) {
        const sp = run ? 5.4 : 1.7;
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
  function hud(dt, real) {
    fpsAcc += real; // the time that really passed: the step is capped, and would never show under 20 fps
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
    $('mode').textContent = mode === 'map' ? 'Map' : (veh ? VEHICLE_KINDS[veh.type].name : player.running ? 'Running' : 'On foot') + where;
    $('speed').style.display = veh && mode === 'play' ? '' : 'none';
    $('speed').firstChild.textContent = veh ? (Math.abs(veh.v) * 3.6).toFixed(0) : '0';
    const fps = `${(fpsN / fpsAcc).toFixed(0)} fps${R.detail < 3 ? ` · detail ${R.detail + 1}/4` : ''}`;
    $('fps').textContent = touchUI ? fps : `${fps} · ${R.cam.zoom.toFixed(2)} px/m · ${traffic.stats.cars} cars · ${traffic.stats.peds} people · ${traffic.stats.trams} trams`;
    // the buttons on a touch screen follow what the player is doing
    document.body.classList.toggle('driving', !!veh && mode === 'play');
    document.body.classList.toggle('map', mode === 'map');
    $('tUse').textContent = veh ? 'EXIT' : 'ENTER';
    fpsAcc = 0;
    fpsN = 0;
    // what E would do right now
    let hint = '';
    if (mode === 'play' && !veh) {
      const cand = takeable();
      const key = touchUI ? 'ENTER' : 'E';
      if (cand) hint = cand.kind === 'own' ? `${key} — get in` : `${key} — take this ${VEHICLE_KINDS[cand.o.type].name.toLowerCase()}`;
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
  // Keeps the game smooth on a slower machine or in a heavy spot. When frames keep arriving late the
  // buildings are drawn in less detail, a step at a time (see MapRenderer.detail); the detail comes
  // back when frames are on time again, and stays away longer each time that turns out to be too much.
  const pace = { best: 40, sum: 0, n: 0, late: 0, good: 0, wait: 10, raised: -1e9 };
  function keepPace(ms, now) {
    if (ms > 250 || data.pending > 0 || R.pendingBakes > 0) return; // loading or away, not slowness
    pace.sum += ms;
    if (++pace.n < 45) return;
    const avg = pace.sum / pace.n;
    pace.sum = pace.n = 0;
    pace.best = Math.min(pace.best + 0.05, avg, 40); // the fastest it has run lately; creeps up to re-learn it
    // on time means the screen's own rate, taken to be 50 to 60 a second: a faster screen is not a
    // reason to give up detail, and a machine that never gets there should still try
    const due = clamp(pace.best, 16.7, 20);
    if (avg > due * 1.3) {
      pace.good = 0;
      if (++pace.late >= 2 && R.detail > 0) {
        R.detail--;
        pace.late = 0;
        if (now - pace.raised < 8000) pace.wait = Math.min(pace.wait * 2, 300); // coming back was too much
      }
    } else {
      pace.late = 0;
      if (avg <= due * 1.12) pace.good += (avg * 45) / 1000;
      if (pace.good >= pace.wait && R.detail < 3) {
        R.detail++;
        pace.good = 0;
        pace.raised = now;
      }
    }
  }
  function frame(now) {
    const real = now - last;
    const dt = Math.min(0.05, real / 1000);
    last = now;
    keepPace(real, now);
    tick(dt, real / 1000);
    requestAnimationFrame(frame);
  }
  // one step of the whole game; also callable by hand (tampere.step) for tests and experiments
  function tick(dt, real = dt) {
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
    hud(dt, real);
  }
  window.tampere.step = tick;
  window.tampere.keepPace = keepPace; // for tests: feed it frame times
  window.tampere.keys = keys;
  pendingPlace = { x: player.x, y: player.y };
  if (mode === 'play') banner(touchUI ? 'Welcome to Tampere — the stick moves you, ENTER next to any vehicle takes it' : 'Welcome to Tampere — WASD to move, E next to any vehicle to take it, M for the map', 7000);
  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error(err);
  $('bootmsg').className = 'err';
  $('bootmsg').textContent = 'Could not load the map: ' + err.message + '. Start the local server with start.bat (or "node tools/serve.mjs") and open http://localhost:5173/ — opening index.html directly from disk does not work.';
});
