// Ambient city life: cars, buses and trucks on the road graph, pedestrians on footpaths and
// crossings, trams on the tram tracks. Everything lives in a bubble around a focus point
// (usually the player) and is spawned out of sight.
import { drawTramSection, drawPerson, CAR_COLOURS } from './sprites.js';
import { drawVehicle } from './vehicles.js';

const CAR = 0;
const PED = 1;
const PLAYER = 2;
const PLAYER_CAR = 3;
const TRAM = 4;

// road class -> [how much traffic it attracts, default speed km/h]
const ROAD = {
  motorway: [6, 100], trunk: [5, 80], primary: [5, 50], secondary: [4, 50], tertiary: [3, 40], unclassified: [1.5, 40],
  residential: [1.2, 30], living_street: [0.4, 15], motorway_link: [3, 60], trunk_link: [3, 60], primary_link: [3, 50],
  secondary_link: [2, 40], tertiary_link: [2, 40], service: [0.12, 15], road: [1, 30],
};
const WALK = { footway: 1, pedestrian: 3, cycleway: 0.7, path: 0.6, steps: 0.6, living_street: 0.8 };
const SHIRTS = ['#c8402f', '#2f5f9a', '#3f7d4f', '#d9a441', '#e8e6df', '#30343c', '#8b4f9a', '#d97a3a', '#4aa3a8', '#9a2f4f', '#6f7f8f', '#f0d9c0', '#2b6f6a', '#b9c4cc'];
const HAIRS = ['#3b2a1e', '#1f1a17', '#6b4a2a', '#c9a35a', '#8f8f8f', '#a8552f', '#2a2a2a', '#d8cba8'];
const TROUSERS = ['#2f3a52', '#30343c', '#5a5348', '#3d4a3a', '#6f7f8f', '#1f2630', '#7a6a55'];

const GC = 16; // obstacle grid cell, metres
const cellKey = (i, j) => (i + 4096) * 8192 + j + 4096;
const vertKey = (x, y) => (Math.round(x * 10) + 200000) * 4194304 + Math.round(y * 10) + 200000;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- road graph
class RoadGraph {
  constructor(json, bounds) {
    const nodes = json.nodes;
    const n = nodes.length / 2;
    this.nodes = nodes;
    this.adj = new Array(n);
    this.edges = json.edges;
    this.grid = new Map(); // 128 m cells -> edges
    for (const e of this.edges) {
      const mid = e.p;
      const m = (mid ? mid.length / 2 : 0) + 2;
      const pts = new Float32Array(m * 2);
      pts[0] = nodes[e.a * 2];
      pts[1] = nodes[e.a * 2 + 1];
      if (mid) pts.set(mid, 2);
      pts[m * 2 - 2] = nodes[e.b * 2];
      pts[m * 2 - 1] = nodes[e.b * 2 + 1];
      const cum = new Float32Array(m);
      let L = 0;
      let x0 = pts[0];
      let x1 = pts[0];
      let y0 = pts[1];
      let y1 = pts[1];
      for (let i = 1; i < m; i++) {
        L += Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
        cum[i] = L;
        x0 = Math.min(x0, pts[i * 2]);
        x1 = Math.max(x1, pts[i * 2]);
        y0 = Math.min(y0, pts[i * 2 + 1]);
        y1 = Math.max(y1, pts[i * 2 + 1]);
      }
      e.pts = pts;
      e.cum = cum;
      e.L = Math.max(L, 0.01);
      e.p = null;
      const rd = ROAD[e.k];
      let wgt = rd ? rd[0] : 0;
      if (e.k === 'service') wgt = e.sv === 'parking_aisle' ? 0.04 : e.sv === 'driveway' ? 0.01 : e.sv === 'alley' ? 0.05 : wgt;
      if (e.ac === 0) wgt = 0;
      e.weight = wgt;
      e.speed = Math.min(e.ms || (rd ? rd[1] : 30), 110) / 3.6;
      e.fwd = e.ow !== -1;
      e.back = !e.ow || e.ow === -1;
      let dx = pts[2] - pts[0];
      let dy = pts[3] - pts[1];
      let l = Math.hypot(dx, dy) || 1;
      e.dax = dx / l;
      e.day = dy / l;
      dx = pts[m * 2 - 2] - pts[m * 2 - 4];
      dy = pts[m * 2 - 1] - pts[m * 2 - 3];
      l = Math.hypot(dx, dy) || 1;
      e.dbx = dx / l;
      e.dby = dy / l;
      if (e.ow) {
        e.lanes = e.ln || 1;
        e.lw = e.w / e.lanes;
      } else {
        e.lanes = Math.max(1, Math.floor((e.ln || 2) / 2));
        e.lw = e.w / (2 * e.lanes);
      }
      (this.adj[e.a] || (this.adj[e.a] = [])).push(e);
      (this.adj[e.b] || (this.adj[e.b] = [])).push(e);
      for (let j = Math.floor(y0 / 128); j <= Math.floor(y1 / 128); j++)
        for (let i = Math.floor(x0 / 128); i <= Math.floor(x1 / 128); i++) {
          const k = cellKey(i, j);
          let c = this.grid.get(k);
          if (!c) this.grid.set(k, (c = []));
          c.push(e);
        }
    }
    // junction radius: how far from the node a car must stop / how long it blocks the junction
    this.nodeR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = this.adj[i];
      if (!a) continue;
      let w = 0;
      for (const e of a) if (e.w > w) w = e.w;
      this.nodeR[i] = Math.min(9, w / 2 + 1.5);
    }
    // How far before each end node a waiting car stops. Where roads merge at a shallow angle (slip
    // roads) it must wait further back, at the point where the two carriageways are still apart.
    const outDir = (o, node, end) => (end === 0 ? [o.dax, o.day] : [-o.dbx, -o.dby]);
    for (const e of this.edges) {
      for (let end = 0; end < 2; end++) {
        const node = end === 0 ? e.a : e.b;
        const [dx, dy] = outDir(e, node, end);
        let stop = this.nodeR[node];
        for (const o of this.adj[node]) {
          if (o === e) continue;
          for (let oe = 0; oe < 2; oe++) {
            if ((oe === 0 ? o.a : o.b) !== node) continue;
            const [ox, oy] = outDir(o, node, oe);
            const cos = dx * ox + dy * oy;
            if (cos > 0.2) stop = Math.max(stop, Math.min(45, 3.2 / Math.max(0.07, Math.sqrt(Math.max(0, 1 - cos * cos)))));
          }
        }
        if (end === 0) e.stopA = stop;
        else e.stopB = stop;
      }
    }
    // ---- right of way
    // Roundabouts first, then by road class. An approach "yields" when some other road that can
    // bring traffic into the junction outranks it.
    for (const e of this.edges) {
      const rd = ROAD[e.k];
      e.prio = e.rb ? 10 : rd ? rd[0] : 0.1;
    }
    const brings = (o, node) => (o.b === node && o.fwd) || (o.a === node && o.back);
    for (const e of this.edges) {
      for (let end = 0; end < 2; end++) {
        const node = end === 0 ? e.a : e.b;
        let y = false;
        for (const o of this.adj[node]) if (o !== e && o.prio > e.prio + 0.4 && brings(o, node)) y = true;
        if (end === 0) e.yieldA = y;
        else e.yieldB = y;
      }
    }
    // ---- traffic lights: two phases, split by the direction of the approach
    this.sig = new Uint8Array(n);
    this.lamps = new Map(); // node -> [x, y, group, ...]: one lamp per approach, beside the stop line
    for (const node of json.signals || []) {
      const a = this.adj[node];
      if (!a || a.length < 3) continue;
      let ref = a[0];
      for (const o of a) if (o.prio > ref.prio) ref = o;
      const [rx, ry] = ref.a === node ? [ref.dax, ref.day] : [-ref.dbx, -ref.dby];
      const lamps = [];
      let groups = 0;
      for (const o of a) {
        for (let end = 0; end < 2; end++) {
          if ((end === 0 ? o.a : o.b) !== node) continue;
          const [dx, dy] = outDir(o, node, end);
          const grp = Math.abs(dx * rx + dy * ry) > 0.7 ? 0 : 1;
          if (end === 0) o.sgA = grp;
          else o.sgB = grp;
          if (!((end === 0 && o.back) || (end === 1 && o.fwd)) || o.weight <= 0) continue; // nothing arrives this way
          groups |= 1 << grp;
          const stop = (end === 0 ? o.stopA : o.stopB) + 0.8;
          // on the right-hand side of the approaching lane
          lamps.push(nodes[node * 2] + dx * stop + dy * (o.w / 2 + 0.8), nodes[node * 2 + 1] + dy * stop - dx * (o.w / 2 + 0.8), grp);
        }
      }
      if (groups !== 3) continue; // two crossing streams make a signal junction
      this.sig[node] = 1;
      this.lamps.set(node, lamps);
    }
    // ---- dead ends: branches that lead nowhere else (cul-de-sacs, car parks, driveways)
    const deg = new Int16Array(n);
    for (const e of this.edges) {
      if (e.weight <= 0) continue;
      deg[e.a]++;
      deg[e.b]++;
    }
    const atEdge = (i) => nodes[i * 2] < bounds.minX + 40 || nodes[i * 2] > bounds.maxX - 40 || nodes[i * 2 + 1] < bounds.minY + 40 || nodes[i * 2 + 1] > bounds.maxY - 40;
    const queue = [];
    for (let i = 0; i < n; i++) if (deg[i] === 1 && !atEdge(i)) queue.push(i);
    while (queue.length) {
      const i = queue.pop();
      if (deg[i] !== 1) continue;
      for (const e of this.adj[i]) {
        if (e.weight <= 0 || e.dead) continue;
        e.dead = true;
        deg[i] = 0;
        const o = e.a === i ? e.b : e.a;
        if (--deg[o] === 1 && !atEdge(o)) queue.push(o);
        break;
      }
    }
  }
}

const SIG_CYCLE = 34;
// state of a traffic light for one of the two approach groups: 0 red, 1 green, 2 amber
function sigState(node, group, time) {
  const ph = (time + (node % 17) * 2) % SIG_CYCLE;
  const t = group ? ph - 17 : ph;
  return t >= 0 && t < 14 ? 1 : t >= 14 && t < 16.5 ? 2 : 0;
}

// 1 on an overpass deck, -1 in a tunnel, 0 on the ground
const edgeLevel = (e) => (e.tn === 1 ? -1 : e.br && e.ov ? 1 : 0);

function laneOffset(e, lane) {
  if (e.ow) return (lane + 0.5 - e.lanes / 2) * e.lw;
  if (e.w < 4.6) return e.w * 0.2;
  return (lane + 0.5) * e.lw;
}

// Position on an edge: s metres from the start in travel direction, shifted to the lane.
function edgePos(e, dir, s, lane, out) {
  const L = e.L;
  let sa = dir > 0 ? s : L - s;
  sa = sa < 0 ? 0 : sa > L ? L : sa;
  const cum = e.cum;
  let i = 1;
  const m = cum.length;
  while (i < m - 1 && cum[i] < sa) i++;
  const seg = cum[i] - cum[i - 1] || 1;
  const t = (sa - cum[i - 1]) / seg;
  const p = e.pts;
  const ax = p[i * 2 - 2];
  const ay = p[i * 2 - 1];
  const dx = p[i * 2] - ax;
  const dy = p[i * 2 + 1] - ay;
  const tx = (dx / seg) * dir;
  const ty = (dy / seg) * dir;
  const off = laneOffset(e, lane);
  out.x = ax + dx * t - ty * off;
  out.y = ay + dy * t + tx * off;
  out.tx = tx;
  out.ty = ty;
}

// ---------------------------------------------------------------- per-tile path networks
function buildIndex(t, list, weightOf, extra) {
  const ways = [];
  const verts = new Map();
  let total = 0;
  const cum = [];
  for (const r of list) {
    const w = weightOf(r);
    if (!w) continue;
    const p = r.pts;
    let len = 0;
    for (let i = 2; i < p.length; i += 2) len += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
    const way = { id: r.id, pts: p, n: p.length / 2, ox: t.ox, oy: t.oy, k: r.k, w: r.w || 2, weight: w, len, hidden: r.tn === 1, cross: r.fw === 'x', ow: r.ow, sv: r.sv, lvl: r.tn === 1 ? -1 : r.ov && (r.br || r.ly > 0) ? 1 : 0 };
    ways.push(way);
    total += len * w;
    cum.push(total);
    for (let i = 0; i < way.n; i++) {
      const k = vertKey(t.ox + p[i * 2], t.oy + p[i * 2 + 1]);
      const a = verts.get(k);
      if (a) a.push(way, i);
      else verts.set(k, [way, i]);
    }
  }
  return { ways, verts, total, cum, ...extra };
}
function walkIndex(t) {
  return t.cache.walk || (t.cache.walk = buildIndex(t, t.roads, (r) => {
    let w = WALK[r.k];
    if (!w || r.ac === 0 || r.ax) return 0;
    if (r.sf === 'd' || r.sf === 'g') w *= 0.3;
    return w;
  }));
}
function tramIndex(t) {
  if (t.cache.tram) return t.cache.tram;
  const stops = [];
  for (const p of t.pts) if (p.k === 'tram_stop' && !p.g) stops.push({ x: p.x + t.ox, y: p.y + t.oy, key: vertKey(p.x + t.ox, p.y + t.oy) });
  return (t.cache.tram = buildIndex(t, t.rails, (r) => (r.k === 'tram' && !r.tn ? (r.sv ? 0.001 : 1) : 0), { stops }));
}
function pickWay(idx, r) {
  const x = r * idx.total;
  const c = idx.cum;
  let lo = 0;
  let hi = c.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (c[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return idx.ways[lo];
}

// ---------------------------------------------------------------- the simulation
export class Traffic {
  constructor(data, opts = {}) {
    this.data = data;
    this.enabled = true;
    this.density = opts.density ?? 1; // 1 = normal weekday, 0.3 = quiet night, 2 = rush hour
    this.cars = [];
    this.peds = [];
    this.trams = [];
    this.graph = null;
    this.locks = new Map();
    this.byId = new Map();
    this.grid = new Map();
    this.rand = mulberry(opts.seed ?? 20261128);
    this.nextId = 1;
    this.time = 0;
    this.warm = 0;
    this.lastFocus = null;
    this.frame = 0;
    this.tmp = { x: 0, y: 0, tx: 1, ty: 0 };
    this.stats = { cars: 0, peds: 0, trams: 0 };
  }
  async load(base = this.data.base) {
    const json = await fetch(base + 'roadgraph.json?v=' + (this.data.version || '')).then((r) => r.json());
    this.graph = new RoadGraph(json, this.data.bounds);
    this.warm = 30;
    return this;
  }
  clear() {
    this.cars.length = 0;
    this.peds.length = 0;
    this.trams.length = 0;
    this.locks.clear();
    this.byId.clear();
    this.grid.clear();
    this.warm = 30;
  }

  // ------------------------------------------------------------ obstacle grid
  put(o) {
    const k = cellKey(Math.floor(o.x / GC), Math.floor(o.y / GC));
    const c = this.grid.get(k);
    if (c) c.push(o);
    else this.grid.set(k, [o]);
  }
  // Highest safe speed for mover c given what is in the corridor ahead of it.
  limitFor(c, D, decel, strict) {
    let lim = Infinity;
    this._blk = null;
    const hx = c.hx;
    const hy = c.hy;
    const cx = c.x;
    const cy = c.y;
    const ex = cx + hx * D;
    const ey = cy + hy * D;
    const i0 = Math.floor((Math.min(cx, ex) - 6) / GC);
    const i1 = Math.floor((Math.max(cx, ex) + 6) / GC);
    const j0 = Math.floor((Math.min(cy, ey) - 6) / GC);
    const j1 = Math.floor((Math.max(cy, ey) + 6) / GC);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const cell = this.grid.get(cellKey(i, j));
        if (!cell) continue;
        for (const o of cell) {
          if (o === c || o.owner === c || o.lvl !== c.lvl) continue;
          const dx = o.x - cx;
          const dy = o.y - cy;
          const along = dx * hx + dy * hy;
          if (along <= 0.2) continue;
          const dot = o.hx * hx + o.hy * hy;
          const ad = Math.abs(dot);
          const oa = o.rl * ad + o.rw * (1 - ad);
          const ol = o.rw * ad + o.rl * (1 - ad);
          if (Math.abs(dy * hx - dx * hy) > c.rw + ol + 0.3) continue;
          const gap = along - oa - c.rl;
          if (gap > D) continue;
          let lead = 0;
          if (o.kind === CAR && strict) lead = 0;
          else if (o.kind === CAR) {
            if (dot < -0.5) continue; // oncoming, other lane
            if (dot < 0.6) {
              // crossing or merging at an angle: junction rules normally keep us apart
              if (o.v > 1.5 && gap > 3) continue;
              // close call or a stopped car across my path: the older vehicle goes first, so two
              // cars can never wait for each other
              if (c.id < o.id) continue;
            } else lead = o.v * 0.9;
          } else if (o.kind === TRAM) {
            if (dot < -0.7) continue;
            if (dot > 0.6) lead = o.v * 0.9;
          } else if (o.kind === PLAYER_CAR && dot > 0.6) lead = Math.max(0, o.v) * 0.9;
          const keep = c.kind === TRAM && o.kind === TRAM ? 45 : 2;
          const v = Math.sqrt(2 * decel * Math.max(0, gap - keep)) + lead;
          if (v < lim) {
            lim = v;
            this._blk = o;
          }
        }
      }
    return lim;
  }
  vehicleNear(x, y, r, minSpeed = 0, lvl) {
    const i0 = Math.floor((x - r) / GC);
    const i1 = Math.floor((x + r) / GC);
    const j0 = Math.floor((y - r) / GC);
    const j1 = Math.floor((y + r) / GC);
    const r2 = r * r;
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const cell = this.grid.get(cellKey(i, j));
        if (!cell) continue;
        for (const o of cell) {
          if (o.kind === PED || o.kind === PLAYER || (lvl !== undefined && o.lvl !== lvl)) continue;
          if (o.v < minSpeed) continue;
          if ((o.x - x) ** 2 + (o.y - y) ** 2 < r2) return true;
        }
      }
    return false;
  }
  // Is another vehicle inside junction N, or about to enter it with priority over c?
  junctionBusy(N, R, c, nx) {
    const g = this.graph;
    const x = g.nodes[N * 2];
    const y = g.nodes[N * 2 + 1];
    const r = R + 7;
    const i0 = Math.floor((x - r) / GC);
    const i1 = Math.floor((x + r) / GC);
    const j0 = Math.floor((y - r) / GC);
    const j1 = Math.floor((y + r) / GC);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const cell = this.grid.get(cellKey(i, j));
        if (!cell) continue;
        for (const o of cell) {
          if (o === c || o.kind !== CAR || o.lvl !== c.lvl || o.v < 1) continue; // only moving traffic counts
          if (o.passed === N) {
            if (o.e !== nx) return true; // crossing my path right now
          } else if (o.id < c.id && o.e !== c.e && (o.dir > 0 ? o.e.b : o.e.a) === N && o.e.L - o.s < R + o.rl + 5) return true;
        }
      }
    return false;
  }
  laneFree(x, y, self) {
    const r = 9 + self.v * 0.6;
    const i0 = Math.floor((x - r) / GC);
    const i1 = Math.floor((x + r) / GC);
    const j0 = Math.floor((y - r) / GC);
    const j1 = Math.floor((y + r) / GC);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const cell = this.grid.get(cellKey(i, j));
        if (!cell) continue;
        for (const o of cell) {
          if (o === self || o.kind === PED || o.kind === PLAYER || o.lvl !== self.lvl) continue;
          if (o.hx * self.hx + o.hy * self.hy < 0) continue; // oncoming lanes do not matter
          if ((o.x - x) ** 2 + (o.y - y) ** 2 < r * r) return false;
        }
      }
    return true;
  }
  // Push a circle (the player, or part of the player's car) out of vehicles.
  // Returns the car or tram that was touched, or null.
  pushOut(pos, r, lvl = 0) {
    if (!this.enabled) return null;
    let hit = null;
    const i0 = Math.floor((pos.x - 9) / GC);
    const i1 = Math.floor((pos.x + 9) / GC);
    const j0 = Math.floor((pos.y - 9) / GC);
    const j1 = Math.floor((pos.y + 9) / GC);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const cell = this.grid.get(cellKey(i, j));
        if (!cell) continue;
        for (const o of cell) {
          if ((o.kind !== CAR && o.kind !== TRAM) || o.lvl !== lvl) continue;
          const half = Math.max(0, o.rl - o.rw);
          let u = (pos.x - o.x) * o.hx + (pos.y - o.y) * o.hy;
          u = u < -half ? -half : u > half ? half : u;
          const qx = o.x + o.hx * u;
          const qy = o.y + o.hy * u;
          let dx = pos.x - qx;
          let dy = pos.y - qy;
          let d = Math.hypot(dx, dy);
          const min = r + o.rw;
          if (d >= min) continue;
          if (d < 1e-3) {
            dx = -o.hy;
            dy = o.hx;
            d = 1;
          }
          pos.x += (dx / d) * (min - d);
          pos.y += (dy / d) * (min - d);
          const who = o.owner || o;
          who.stopT = Math.max(who.stopT || 0, 1.4);
          hit = who;
        }
      }
    return hit;
  }

  // ------------------------------------------------------------ cars
  pickNext(c) {
    const g = this.graph;
    const e = c.e;
    const N = c.dir > 0 ? e.b : e.a;
    const ix = c.dir > 0 ? e.dbx : -e.dax;
    const iy = c.dir > 0 ? e.dby : -e.day;
    const adj = g.adj[N];
    // every driver is heading somewhere: a far-away point that is replaced when reached
    const nx0 = g.nodes[N * 2];
    const ny0 = g.nodes[N * 2 + 1];
    let gx = c.gx - nx0;
    let gy = c.gy - ny0;
    let gl = Math.hypot(gx, gy);
    if (!(gl > 220)) {
      const an = this.rand() * 6.2832;
      const far = 1200 + this.rand() * 2200;
      c.gx = nx0 + Math.cos(an) * far;
      c.gy = ny0 + Math.sin(an) * far;
      gx = c.gx - nx0;
      gy = c.gy - ny0;
      gl = Math.hypot(gx, gy);
    }
    gx /= gl;
    gy /= gl;
    let total = 0;
    const opts = this._opts || (this._opts = []);
    opts.length = 0;
    for (let ai = 0; ai < adj.length; ai++) {
      const o = adj[ai];
      if (o === e || o.weight <= 0) continue;
      const fromA = o.a === N;
      // a loop edge (a === b) can be entered either way
      if (!(fromA ? o.fwd : o.back)) continue;
      const ox = fromA ? o.dax : -o.dbx;
      const oy = fromA ? o.day : -o.dby;
      const cos = ix * ox + iy * oy;
      let w = o.weight * (cos < -0.7 ? 0.04 : 1 + 1.6 * Math.max(0, cos));
      if (c.type >= 2 && ROAD[o.k] && ROAD[o.k][0] < 1.5) w *= 0.05; // buses and trucks stick to bigger roads
      if (o.dead && !e.dead) w *= 0.03; // do not wander into cul-de-sacs and car parks
      w *= 0.5 + Math.max(0, ox * gx + oy * gy);
      total += w;
      opts.push(o, fromA ? 1 : -1, cos, total);
    }
    if (!opts.length) {
      const b = this.data.bounds;
      const nx = g.nodes[N * 2];
      const ny = g.nodes[N * 2 + 1];
      const edge = nx < b.minX + 30 || nx > b.maxX - 30 || ny < b.minY + 30 || ny > b.maxY - 30;
      c.exit = edge;
      if (!edge && e.fwd && e.back && c.type < 2) {
        c.next = e; // dead end: turn around
        c.nextDir = -c.dir;
        c.turnCos = -1;
      } else c.next = null;
      return;
    }
    const r = this.rand() * total;
    let k = 0;
    while (k < opts.length - 4 && opts[k + 3] < r) k += 4;
    c.next = opts[k];
    c.nextDir = opts[k + 1];
    c.turnCos = opts[k + 2];
  }
  spawnCar(focus, view, Rin, Rout, anywhere) {
    const g = this.graph;
    const rnd = this.rand;
    const ang = rnd() * Math.PI * 2;
    const rad = anywhere ? Math.sqrt(rnd()) * Rout : Rin + rnd() * (Rout - Rin);
    const px = focus.x + Math.cos(ang) * rad;
    const py = focus.y + Math.sin(ang) * rad;
    const cell = g.grid.get(cellKey(Math.floor(px / 128), Math.floor(py / 128)));
    if (!cell) return false;
    const e = cell[Math.floor(rnd() * cell.length)];
    if (e.weight <= 0 || e.L < 14 || e.tn === 2 || rnd() > e.weight / 5) return false;
    if (e.dead && rnd() > 0.25) return false;
    const dir = e.fwd && e.back ? (rnd() < 0.5 ? 1 : -1) : e.fwd ? 1 : -1;
    const lane = Math.floor(rnd() * e.lanes);
    const tail = Math.min(e.L * 0.5, (dir > 0 ? e.stopB : e.stopA) + 24);
    const s = 2 + rnd() * Math.max(1, e.L - 2 - tail);
    const p = this.tmp;
    edgePos(e, dir, s, lane, p);
    const d = Math.hypot(p.x - focus.x, p.y - focus.y);
    if (d > Rout) return false;
    if (!anywhere && p.x > view.x0 - 30 && p.x < view.x1 + 30 && p.y > view.y0 - 30 && p.y < view.y1 + 60) return false;
    if (this.vehicleNear(p.x, p.y, clamp(60 / e.weight, 12, 80))) return false;
    const tr = rnd();
    const major = ROAD[e.k][0] >= 3;
    const type = major && tr < 0.05 ? 2 : major && tr < 0.09 ? 3 : tr < 0.16 ? 1 : 0; // 0 car, 1 van, 2 bus, 3 truck
    const len = type === 2 ? 12 : type === 3 ? 7.4 + rnd() * 1.6 : type === 1 ? 5.3 : 4.05 + rnd() * 0.75;
    const wid = type === 2 ? 2.55 : type === 3 ? 2.45 : type === 1 ? 1.98 : 1.76 + rnd() * 0.12;
    const c = {
      id: this.nextId++, kind: CAR, type, e, dir, s, lane, next: null, nextDir: 1, turnCos: 1,
      v: e.speed * 0.7, fac: 0.86 + rnd() * 0.2, x: p.x, y: p.y, hx: p.tx, hy: p.ty, a: Math.atan2(p.ty, p.tx),
      len, wid, rl: len / 2, rw: wid / 2, lvl: edgeLevel(e), braking: false,
      colour: type === 2 ? '#1d5fae' : type === 1 ? (rnd() < 0.6 ? '#e8e9ea' : '#8f959c') : CAR_COLOURS[Math.floor(rnd() * CAR_COLOURS.length)],
      box: ['#e6e4dc', '#d9d2c0', '#c9d3d9', '#e0c9a8', '#b9c7b0'][Math.floor(rnd() * 5)],
      lock: -1, lockWait: 0, passed: -1, passedDist: 0, stopT: 0, stuck: 0, dead: false, exit: false, hold: 0, cool: 0, from: null,
      gx: NaN, gy: NaN, blockT: 0, dodge: 0, dodgeLeft: 0,
    };
    this.pickNext(c);
    this.cars.push(c);
    this.byId.set(c.id, c);
    this.put(c);
    return true;
  }
  releaseLocks(c) {
    if (c.lock >= 0 && this.locks.get(c.lock) === c.id) this.locks.delete(c.lock);
    if (c.passed >= 0 && this.locks.get(c.passed) === c.id) this.locks.delete(c.passed);
    c.lock = -1;
    c.passed = -1;
  }
  updateCar(c, dt) {
    const g = this.graph;
    let e = c.e;
    const remain = e.L - c.s;
    let vt = e.speed * c.fac;
    const nx = c.next;
    const N = c.dir > 0 ? e.b : e.a;
    if (nx) {
      // slow for the turn and for a slower road ahead
      const vturn = c.turnCos < -0.3 ? 3 : c.turnCos < 0.3 ? 5 : c.turnCos < 0.8 ? 8.5 : 99;
      const vn = Math.min(vturn, nx.speed * c.fac);
      if (vn < vt) vt = Math.min(vt, Math.sqrt(vn * vn + 2 * 2.6 * Math.max(0, remain - 3)));
    } else if (!c.exit) {
      vt = Math.min(vt, Math.sqrt(2 * 2.6 * Math.max(0, remain - 2.5)));
      if (c.stuck > 2.5 && remain < 6) {
        c.dead = true; // reached a dead end it cannot turn around in
        return;
      }
    }

    // the vehicle ahead along my route: first on this road, then on the road I am about to enter
    let gapMin = Infinity;
    let leadV = 0;
    let exitFree = Infinity; // free length at the start of the next road
    if (e.occF === this.frame)
      for (const o of e.occ) {
        if (o === c || o.e !== e || o.dir !== c.dir || (e.lanes > 1 && o.lane !== c.lane)) continue;
        const d = o.s - c.s;
        if (d < 0 || (d === 0 && o.id > c.id)) continue;
        const gap = d - o.rl - c.rl;
        if (gap < gapMin) {
          gapMin = gap;
          leadV = o.v;
        }
      }
    if (nx && nx !== e) {
      if (nx.occF === this.frame) {
        const ln = Math.min(c.lane, nx.lanes - 1);
        for (const o of nx.occ) {
          if (o.e !== nx || o.dir !== c.nextDir || (nx.lanes > 1 && o.lane !== ln)) continue;
          const gap = remain + o.s - o.rl - c.rl;
          if (gap < gapMin) {
            gapMin = gap;
            leadV = o.v;
          }
          if (o.v < 2 && o.s - o.rl < exitFree) exitFree = o.s - o.rl;
        }
      }
      // if the junction after a short next road is taken, stay slow enough to stop before it
      const N2 = c.nextDir > 0 ? nx.b : nx.a;
      if (g.adj[N2].length >= 3) {
        const own2 = this.locks.get(N2);
        if (own2 !== undefined && own2 !== c.id) {
          const stop2 = c.nextDir > 0 ? nx.stopB : nx.stopA;
          vt = Math.min(vt, Math.sqrt(2 * 3.2 * Math.max(0.5, remain + nx.L - stop2 - c.rl - 0.6)));
        }
      }
    }
    if (gapMin < Infinity) vt = Math.min(vt, Math.sqrt(2 * 3.4 * Math.max(0, gapMin - 2)) + 0.9 * leadV);

    // junctions: one vehicle at a time, first come first served
    if (c.cool > 0) c.cool -= dt;
    if (g.adj[N].length >= 3) {
      const stop = c.dir > 0 ? e.stopB : e.stopA;
      const near = remain < (c.v * c.v) / 6 + 7 + stop;
      // red light (hold 1) or giving way to a road with priority (hold 2)
      let hold = 0;
      if (near && g.sig[N]) {
        const st = sigState(N, c.dir > 0 ? e.sgB : e.sgA, this.time);
        const room = remain - stop - c.rl - 0.6;
        // on amber only stop if it can be done comfortably; on red always, unless already on the junction
        if (st !== 1 && room > -1.5 && (st === 0 || room > (c.v * c.v) / 9)) {
          hold = 1;
          if (c.lock === N) {
            // the light changed while approaching with the junction already reserved: give it back
            if (this.locks.get(N) === c.id) this.locks.delete(N);
            c.lock = -1;
          }
        }
      } else if (near && c.lock !== N && (c.dir > 0 ? e.yieldB : e.yieldA) && this.priorityTraffic(N, e)) hold = 2;
      if (c.lock === N) {
        // holding the junction without moving into it (queue ahead, someone in the way): let others go
        if (c.v < 0.3 && remain > c.rl + 1.5 && this.locks.get(N) === c.id) {
          c.hold += dt;
          if (c.hold > 1.5) {
            this.locks.delete(N);
            c.lock = -1;
            c.hold = 0;
            c.cool = 2.5;
          }
        } else c.hold = 0;
      } else if (near) {
        const owner = this.locks.get(N);
        const o = owner === undefined || owner === c.id ? null : this.byId.get(owner);
        // do not enter a junction that cannot be cleared because traffic is standing just beyond it
        const boxed = hold > 0 || exitFree < g.nodeR[N] + c.len + 2 || c.cool > 0;
        if (!boxed && (!o || (o.passed === N && o.e === nx && o.from === e))) {
          // free, or the car ahead of me in the same stream has just gone through: follow it in
          this.locks.set(N, c.id);
          c.lock = N;
          c.lockWait = 0;
        } else if (boxed || !(o.e === e && o.dir === c.dir && o.s > c.s)) {
          // cross traffic has the junction: stop short of it. (If the holder is simply the car
          // ahead of me on my own road, I just keep following it.)
          vt = Math.min(vt, Math.sqrt(2 * 3.4 * Math.max(0, remain - stop - c.rl - 0.6)));
          if (c.v < 0.4 && hold !== 1) c.lockWait += hold === 2 ? dt * 0.3 : dt;
          if (c.lockWait > 5 + (c.id % 5) * 0.7) {
            c.lock = N; // waited long enough: creep through (breaks rare gridlocks)
            c.lockWait = 0;
          }
        }
      }
      // last line of defence: never drive into a junction that another vehicle is physically in
      const R = g.nodeR[N];
      if (remain < R + c.rl + 5 && remain > 1.2 && this.junctionBusy(N, R, c, nx)) {
        vt = Math.min(vt, Math.sqrt(2 * 5 * Math.max(0, remain - R - c.rl)));
      }
    }

    const D = (c.v * c.v) / 7 + 7 + c.rl;
    const lim = this.limitFor(c, D, 3.4);
    if (lim < vt) vt = lim;
    // Something is standing in my lane (a parked or abandoned car, the player's car): after a
    // moment look for room beside it and steer around.
    const blk = lim < 1 ? this._blk : null;
    if (blk && blk.kind === PLAYER_CAR && blk.v < 0.5 && c.v < 1 && !c.dodge) {
      c.blockT += dt;
      if (c.blockT > 2) {
        const ox = c.x;
        const oy = c.y;
        for (const side of [-1, 1]) {
          const off = side * (c.rw + blk.rw + 1.1);
          c.x = ox - c.hy * off;
          c.y = oy + c.hx * off;
          const free = this.limitFor(c, 18, 3.4, true) > 4;
          c.x = ox;
          c.y = oy;
          if (free) {
            c.dodge = off;
            c.dodgeLeft = c.len + blk.rl * 2 + 16;
            break;
          }
        }
        c.blockT = c.dodge ? 0 : 1;
      }
    } else if (!blk) c.blockT = 0;
    if (c.stopT > 0) {
      c.stopT -= dt;
      vt = 0;
    }
    c.braking = vt < c.v - 0.4;
    if (c.v < vt) c.v = Math.min(vt, c.v + 2.3 * dt);
    else c.v = Math.max(vt, c.v - (c.v - vt > 2.5 ? 7.5 : 3.6) * dt);
    c.stuck = c.v < 0.2 ? c.stuck + dt : 0;
    const ds = c.v * dt;
    c.s += ds;
    if (c.passed >= 0) {
      c.passedDist += ds;
      if (c.passedDist > g.nodeR[c.passed] + c.rl + 1) {
        if (this.locks.get(c.passed) === c.id) this.locks.delete(c.passed);
        c.passed = -1;
      }
    }
    while (c.s >= e.L) {
      if (!c.next) {
        c.dead = true;
        return;
      }
      const over = c.s - e.L;
      const node = c.dir > 0 ? e.b : e.a;
      if (c.passed >= 0 && this.locks.get(c.passed) === c.id) this.locks.delete(c.passed);
      c.passed = c.lock === node ? node : -1;
      c.passedDist = over;
      c.lock = -1;
      c.lockWait = 0;
      c.hold = 0;
      c.from = e;
      e = c.e = c.next;
      c.dir = c.nextDir;
      c.s = over;
      c.lane = Math.min(c.lane, e.lanes - 1);
      if (e.lanes > 1 && this.rand() < 0.3) {
        // change lane only into a gap
        const nl = Math.floor(this.rand() * e.lanes);
        if (nl !== c.lane) {
          const q = this.tmp;
          edgePos(e, c.dir, c.s, nl, q);
          if (this.laneFree(q.x, q.y, c)) c.lane = nl;
        }
      }
      c.lvl = edgeLevel(e);
      this.pickNext(c);
    }
    const p = this.tmp;
    edgePos(e, c.dir, c.s, c.lane, p);
    if (c.dodge) {
      p.x -= p.ty * c.dodge;
      p.y += p.tx * c.dodge;
      c.dodgeLeft -= ds;
      if (c.dodgeLeft <= 0) c.dodge = 0;
    }
    const k = 1 - Math.exp(-dt * (c.dodge ? 4 : 11));
    c.x += (p.x - c.x) * k;
    c.y += (p.y - c.y) * k;
    let da = Math.atan2(p.ty, p.tx) - c.a;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    c.a += da * (1 - Math.exp(-dt * (4 + c.v * 0.5)));
    c.hx = Math.cos(c.a);
    c.hy = Math.sin(c.a);
  }

  // Is anything on a road with priority about to reach junction N? (e = my own approach)
  priorityTraffic(N, e) {
    const g = this.graph;
    for (const o of g.adj[N]) {
      if (o === e || o.prio <= e.prio + 0.4 || o.occF !== this.frame) continue;
      for (const q of o.occ) {
        if (q.e !== o || (q.dir > 0 ? o.b : o.a) !== N) continue;
        const left = o.L - q.s;
        if (left < 16 || left < q.v * 3.8) return true;
      }
    }
    return false;
  }
  // Remove a car from the traffic (the player takes it, or it has been knocked off the road).
  // Returns what is needed to carry on with it as an ordinary vehicle.
  take(c) {
    c.dead = true;
    const lvl = c.lvl;
    c.lvl = 99; // not drawn, not hit, until the next update drops it
    return { x: c.x, y: c.y, a: c.a, type: c.type, len: c.len, wid: c.wid, colour: c.colour, box: c.box, lvl, v: c.v };
  }

  // ------------------------------------------------------------ pedestrians
  pedSegment(p) {
    const w = p.way;
    const a = p.i * 2;
    const b = (p.i + p.dir) * 2;
    p.ax = w.ox + w.pts[a];
    p.ay = w.oy + w.pts[a + 1];
    const dx = w.pts[b] - w.pts[a];
    const dy = w.pts[b + 1] - w.pts[a + 1];
    p.segLen = Math.hypot(dx, dy) || 0.01;
    p.dx = dx / p.segLen;
    p.dy = dy / p.segLen;
    p.hidden = w.hidden;
    p.lvl = w.lvl;
    p.off = Math.min(0.75, w.w * 0.27);
  }
  // Decide where to go from the vertex the pedestrian stands on.
  // Returns 0 if it should disappear, 1 when a new segment was chosen, 2 to keep waiting at the kerb.
  pedVertex(p) {
    const w = p.way;
    const wx = w.ox + w.pts[p.i * 2];
    const wy = w.oy + w.pts[p.i * 2 + 1];
    const t = this.data.hiAt(wx, wy, false);
    if (!t) return 0;
    const list = walkIndex(t).verts.get(vertKey(wx, wy));
    const opts = this._popts || (this._popts = []);
    opts.length = 0;
    let total = 0;
    let back = null;
    let backI = 0;
    if (list)
      for (let k = 0; k < list.length; k += 2) {
        const w2 = list[k];
        const j = list[k + 1];
        const same = w2.id === w.id;
        for (let d = -1; d <= 1; d += 2) {
          const j2 = j + d;
          if (j2 < 0 || j2 >= w2.n) continue;
          if (same && d === -p.dir) {
            back = w2;
            backI = j;
            continue;
          }
          total += same ? w2.weight * 4 : w2.weight;
          opts.push(w2, j, d, total);
        }
      }
    if (!opts.length) {
      if (!back) return 0;
      p.way = back; // dead end: walk back
      p.i = backI;
      p.dir = -p.dir;
    } else {
      const r = this.rand() * total;
      let k = 0;
      while (k < opts.length - 4 && opts[k + 3] < r) k += 4;
      const w2 = opts[k];
      // wait at the kerb while a vehicle is coming
      if (w2.cross && !w.cross && p.waited < 7 && this.vehicleNear(wx, wy, 11, 2, p.lvl)) {
        p.wait = 0.5;
        p.waited += 0.5;
        return 2;
      }
      p.waited = 0;
      p.way = w2;
      p.i = opts[k + 1];
      p.dir = opts[k + 2];
      if (this.rand() < 0.025) p.wait = 2 + this.rand() * 6; // stop for a moment: phone, shop window, view
    }
    this.pedSegment(p);
    return 1;
  }
  spawnPed(focus, view, R, anywhere) {
    const rnd = this.rand;
    const s = this.data.meta.hi.tileSize;
    const b = this.data.bounds;
    const tx = Math.floor((focus.x + (rnd() * 2 - 1) * R - b.minX) / s);
    const ty = Math.floor((focus.y + (rnd() * 2 - 1) * R - b.minY) / s);
    const t = this.data.tile('hi', tx, ty);
    if (!t) return false;
    const idx = walkIndex(t);
    if (!idx.ways.length) return false;
    const w = pickWay(idx, rnd());
    const i = Math.floor(rnd() * w.n);
    const x = w.ox + w.pts[i * 2];
    const y = w.oy + w.pts[i * 2 + 1];
    if (Math.hypot(x - focus.x, y - focus.y) > R) return false;
    if (!anywhere && x > view.x0 - 6 && x < view.x1 + 6 && y > view.y0 - 6 && y < view.y1 + 14) return false;
    if (!this.data.hiAt(x, y, false)) return false;
    const dir = i === 0 ? 1 : i === w.n - 1 ? -1 : rnd() < 0.5 ? 1 : -1;
    const p = {
      kind: PED, way: w, i, dir, t: 0, segLen: 1, ax: x, ay: y, dx: 1, dy: 0, off: 0.5, x, y, a: 0, hx: 1, hy: 0,
      v: 0, speed: 1.05 + rnd() * 0.65, phase: rnd() * 6, wait: 0, waited: 0, hidden: w.hidden, rl: 0.35, rw: 0.35, lvl: w.lvl,
      shirt: SHIRTS[Math.floor(rnd() * SHIRTS.length)], hair: HAIRS[Math.floor(rnd() * HAIRS.length)], trousers: TROUSERS[Math.floor(rnd() * TROUSERS.length)], dead: false,
    };
    this.pedSegment(p);
    p.t = rnd() * p.segLen;
    p.x = p.ax + p.dx * p.t - p.dy * p.off;
    p.y = p.ay + p.dy * p.t + p.dx * p.off;
    p.a = Math.atan2(p.dy, p.dx);
    this.peds.push(p);
    return true;
  }
  updatePed(p, dt) {
    if (p.wait > 0) {
      p.wait -= dt;
      p.v = 0;
      if (p.wait > 0) return;
      if (p.t >= p.segLen && !this.pedVertexStep(p)) return;
    }
    p.v = p.speed;
    p.t += p.speed * dt;
    p.phase += dt * p.speed * 4.4;
    while (p.t >= p.segLen && p.wait <= 0) if (!this.pedVertexStep(p)) return;
    const u = Math.min(p.t, p.segLen);
    const tx = p.ax + p.dx * u - p.dy * p.off;
    const ty = p.ay + p.dy * u + p.dx * p.off;
    const k = 1 - Math.exp(-dt * 7);
    p.x += (tx - p.x) * k;
    p.y += (ty - p.y) * k;
    let da = Math.atan2(p.dy, p.dx) - p.a;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    p.a += da * (1 - Math.exp(-dt * 8));
    p.hx = Math.cos(p.a);
    p.hy = Math.sin(p.a);
  }
  pedVertexStep(p) {
    const over = p.t - p.segLen;
    p.i += p.dir;
    const r = this.pedVertex(p);
    if (r === 0) {
      p.dead = true;
      return false;
    }
    if (r === 2) {
      // still standing at the kerb: undo the step so the choice is made again after waiting
      p.i -= p.dir;
      p.t = p.segLen;
      return false;
    }
    p.t = p.wait > 0 ? 0 : Math.max(0, over);
    return p.wait <= 0;
  }

  // ------------------------------------------------------------ trams
  tramSegment(tr) {
    const w = tr.way;
    const a = tr.i * 2;
    const b = (tr.i + tr.dir) * 2;
    tr.ax = w.ox + w.pts[a];
    tr.ay = w.oy + w.pts[a + 1];
    const dx = w.pts[b] - w.pts[a];
    const dy = w.pts[b + 1] - w.pts[a + 1];
    tr.segLen = Math.hypot(dx, dy) || 0.01;
    tr.dx = dx / tr.segLen;
    tr.dy = dy / tr.segLen;
    tr.lvl = w.lvl;
  }
  tramVertex(tr) {
    const w = tr.way;
    const wx = w.ox + w.pts[tr.i * 2];
    const wy = w.oy + w.pts[tr.i * 2 + 1];
    const t = this.data.hiAt(wx, wy, false);
    if (!t) return false;
    const list = tramIndex(t).verts.get(vertKey(wx, wy));
    if (!list) return false;
    const opts = this._topts || (this._topts = []);
    opts.length = 0;
    let total = 0;
    for (let k = 0; k < list.length; k += 2) {
      const w2 = list[k];
      const j = list[k + 1];
      const same = w2.id === w.id;
      if (w2.sv && !same) continue; // depot and crossover tracks
      for (let d = -1; d <= 1; d += 2) {
        if (d === -1 && w2.ow) continue;
        const j2 = j + d;
        if (j2 < 0 || j2 >= w2.n) continue;
        if (same && d === -tr.dir) continue;
        const dx = w2.pts[j2 * 2] - w2.pts[j * 2];
        const dy = w2.pts[j2 * 2 + 1] - w2.pts[j * 2 + 1];
        const l = Math.hypot(dx, dy) || 1;
        if ((dx * tr.dx + dy * tr.dy) / l < 0.6) continue; // points only diverge gently
        total += same ? 5 : 1;
        opts.push(w2, j, d, total);
      }
    }
    if (!opts.length) return false;
    const r = this.rand() * total;
    let k = 0;
    while (k < opts.length - 4 && opts[k + 3] < r) k += 4;
    tr.way = opts[k];
    tr.i = opts[k + 1];
    tr.dir = opts[k + 2];
    this.tramSegment(tr);
    return true;
  }
  tramAdvance(tr, ds) {
    tr.t += ds;
    tr.dist += ds;
    while (tr.t >= tr.segLen) {
      const over = tr.t - tr.segLen;
      tr.i += tr.dir;
      if (!this.tramVertex(tr)) {
        tr.i -= tr.dir;
        tr.t = tr.segLen;
        tr.ended = true;
        break;
      }
      tr.t = over;
    }
    tr.x = tr.ax + tr.dx * tr.t;
    tr.y = tr.ay + tr.dy * tr.t;
    tr.hx = tr.dx;
    tr.hy = tr.dy;
    const tl = tr.trail;
    const last = tl[tl.length - 1];
    if (!last || tr.dist - last.d >= 0.6) {
      tl.push({ x: tr.x, y: tr.y, d: tr.dist });
      while (tl.length > 2 && tl[1].d < tr.dist - 44) tl.shift();
    }
  }
  // point on the trail `back` metres behind the head
  trailPoint(tr, back, out) {
    const tl = tr.trail;
    const d = tr.dist - back;
    let i = tl.length - 1;
    while (i > 0 && tl[i].d > d) i--;
    const a = tl[i];
    const b = tl[Math.min(i + 1, tl.length - 1)];
    const span = b.d - a.d;
    let u = span > 0 ? (d - a.d) / span : 0;
    if (i === tl.length - 1) {
      // between the last stored point and the head itself
      const sp = tr.dist - a.d;
      u = sp > 0 ? (d - a.d) / sp : 0;
      out.x = a.x + (tr.x - a.x) * u;
      out.y = a.y + (tr.y - a.y) * u;
      return;
    }
    u = u < 0 ? 0 : u;
    out.x = a.x + (b.x - a.x) * u;
    out.y = a.y + (b.y - a.y) * u;
  }
  tramSections(tr) {
    const secs = tr.secs;
    const A = this._ta || (this._ta = { x: 0, y: 0 });
    const B = this._tb || (this._tb = { x: 0, y: 0 });
    for (let k = 0; k < 3; k++) {
      this.trailPoint(tr, 0.2 + k * 12.5, A);
      this.trailPoint(tr, 12.2 + k * 12.5, B);
      const s = secs[k];
      s.x = (A.x + B.x) / 2;
      s.y = (A.y + B.y) / 2;
      const l = Math.hypot(A.x - B.x, A.y - B.y) || 1;
      s.hx = (A.x - B.x) / l;
      s.hy = (A.y - B.y) / l;
      s.v = tr.v;
      s.lvl = tr.lvl;
    }
  }
  spawnTram(focus, view, R, anywhere) {
    const rnd = this.rand;
    const s = this.data.meta.hi.tileSize;
    const b = this.data.bounds;
    const tx = Math.floor((focus.x + (rnd() * 2 - 1) * R - b.minX) / s);
    const ty = Math.floor((focus.y + (rnd() * 2 - 1) * R - b.minY) / s);
    const t = this.data.tile('hi', tx, ty);
    if (!t) return false;
    const idx = tramIndex(t);
    if (idx.total < 60) return false;
    const w = pickWay(idx, rnd());
    if (w.sv || w.n < 2) return false;
    const dir = w.ow || rnd() < 0.5 ? 1 : -1;
    const i = dir > 0 ? Math.floor(rnd() * (w.n - 1)) : 1 + Math.floor(rnd() * (w.n - 1));
    const x = w.ox + w.pts[i * 2];
    const y = w.oy + w.pts[i * 2 + 1];
    if (Math.hypot(x - focus.x, y - focus.y) > R || !this.data.hiAt(x, y, false)) return false;
    if (!anywhere && x > view.x0 - 60 && x < view.x1 + 60 && y > view.y0 - 60 && y < view.y1 + 80) return false;
    for (const o of this.trams) if (Math.hypot(o.x - x, o.y - y) < 320) return false;
    const tr = {
      way: w, i, dir, t: 0, segLen: 1, ax: x, ay: y, dx: 1, dy: 0, x, y, hx: 1, hy: 0, v: 7, vmax: 9.5 + rnd() * 1.5, dist: 0, trail: [],
      id: 0, rl: 1.6, rw: 1.3, lvl: w.lvl, kind: TRAM, stopT: 0, lastStop: 0, ended: false, endT: 0, dead: false, secs: [],
    };
    for (let k = 0; k < 3; k++) tr.secs.push({ x, y, hx: 1, hy: 0, v: 0, rl: 6.1, rw: 1.33, kind: TRAM, owner: tr, lvl: w.lvl });
    this.tramSegment(tr);
    // roll forward so the whole vehicle has a path behind it
    for (let k = 0; k < 70 && !tr.ended; k++) this.tramAdvance(tr, 0.6);
    if (tr.ended) return false;
    this.tramSections(tr);
    this.trams.push(tr);
    return true;
  }
  updateTram(tr, dt) {
    let vt = tr.vmax;
    if (tr.ended) vt = 0;
    const t = this.data.hiAt(tr.x, tr.y, false);
    if (!t) {
      tr.dead = true;
      return;
    }
    for (const s of tramIndex(t).stops) {
      if (s.key === tr.lastStop) continue;
      const dx = s.x - tr.x;
      const dy = s.y - tr.y;
      const along = dx * tr.hx + dy * tr.hy;
      if (along < -1.5 || along > 70 || Math.abs(dy * tr.hx - dx * tr.hy) > 3.5) continue;
      vt = Math.min(vt, Math.sqrt(2 * 0.9 * Math.max(0, along - 0.4)) + 0.4);
      if (along < 1.2) {
        tr.stopT = 7 + this.rand() * 6; // doors open
        tr.lastStop = s.key;
      }
    }
    const lim = this.limitFor(tr, (tr.v * tr.v) / 3 + 55, 1.6);
    if (lim < vt) vt = lim;
    if (tr.stopT > 0) {
      tr.stopT -= dt;
      vt = 0;
    }
    if (tr.v < vt) tr.v = Math.min(vt, tr.v + 0.9 * dt);
    else tr.v = Math.max(vt, tr.v - (tr.v - vt > 3 ? 2.6 : 1.3) * dt);
    if (tr.v > 0.001 && !tr.ended) this.tramAdvance(tr, tr.v * dt);
    if (tr.ended) tr.endT += dt;
    this.tramSections(tr);
  }

  // ------------------------------------------------------------ frame
  // focus: { x, y } centre of the active bubble. view: the renderer's view rectangle (x0, y0, x1, y1).
  // player: optional { x, y, a, v, inCar } so traffic reacts to the player.
  // statics: optional list of standing vehicles { x, y, a, len, wid, lv: { level } } to drive around.
  update(dt, focus, view, player, statics) {
    if (!this.enabled || !this.graph) return;
    this.frame++;
    this.time += dt;
    if (this.lastFocus && Math.hypot(focus.x - this.lastFocus.x, focus.y - this.lastFocus.y) > 250) this.clear();
    this.lastFocus = { x: focus.x, y: focus.y };
    const halfDiag = Math.hypot(view.x1 - view.x0, view.y1 - view.y0) / 2;
    const R = clamp(halfDiag + 150, 380, 900);
    const Rp = clamp(halfDiag + 45, 130, 330);
    // right after a jump, or when zoomed far out, vehicles may appear inside the view
    const anywhere = this.warm > 0 || halfDiag > 700;
    if (this.warm > 0) this.warm--;

    // obstacle grid from last frame's positions
    const grid = this.grid;
    grid.clear();
    for (const c of this.cars) this.put(c);
    for (const p of this.peds) this.put(p);
    for (const tr of this.trams) for (const s of tr.secs) this.put(s);
    if (player) {
      const o = this._player || (this._player = { owner: null, lvl: 0 });
      o.lvl = player.lvl || 0;
      o.x = player.x;
      o.y = player.y;
      o.hx = Math.cos(player.a);
      o.hy = Math.sin(player.a);
      o.v = player.v || 0;
      o.kind = player.inCar ? PLAYER_CAR : PLAYER;
      o.rl = player.inCar ? (player.len || 4.6) / 2 : 0.45;
      o.rw = player.inCar ? (player.wid || 2) / 2 : 0.45;
      this.put(o);
    }
    if (statics) {
      const pool = this._statics || (this._statics = []);
      for (let i = 0; i < statics.length; i++) {
        const sv = statics[i];
        const q = pool[i] || (pool[i] = { owner: null, kind: PLAYER_CAR });
        q.x = sv.x;
        q.y = sv.y;
        q.hx = Math.cos(sv.a);
        q.hy = Math.sin(sv.a);
        q.rl = sv.len / 2;
        q.rw = sv.wid / 2;
        q.lvl = sv.lv ? sv.lv.level : 0;
        q.v = Math.hypot(sv.vx || 0, sv.vy || 0);
        this.put(q);
      }
    }

    // cars
    const far2 = (R + 90) ** 2;
    let n = 0;
    for (const c of this.cars) {
      const e = c.e;
      if (e.occF !== this.frame) {
        e.occF = this.frame;
        if (e.occ) e.occ.length = 0;
        else e.occ = [];
      }
      e.occ.push(c);
    }
    for (const c of this.cars) {
      this.updateCar(c, dt);
      const d2 = (c.x - focus.x) ** 2 + (c.y - focus.y) ** 2;
      const seen = c.x > view.x0 - 10 && c.x < view.x1 + 10 && c.y > view.y0 - 10 && c.y < view.y1 + 10;
      if (c.dead || d2 > far2 || (c.stuck > 30 && !seen)) {
        this.releaseLocks(c);
        this.byId.delete(c.id);
        continue;
      }
      this.cars[n++] = c;
    }
    this.cars.length = n;
    const wantCars = Math.min(260, Math.PI * R * R * 2e-4) * this.density;
    for (let k = anywhere ? 70 : 10; k > 0 && this.cars.length < wantCars; k--) this.spawnCar(focus, view, 170, R, anywhere);

    // pedestrians
    const farP2 = (Rp + 60) ** 2;
    n = 0;
    for (const p of this.peds) {
      this.updatePed(p, dt);
      if (p.dead || (p.x - focus.x) ** 2 + (p.y - focus.y) ** 2 > farP2) continue;
      this.peds[n++] = p;
    }
    this.peds.length = n;
    const ft = this.data.hiAt(focus.x, focus.y, false);
    if (ft) {
      const urban = walkIndex(ft).total;
      const wantPeds = clamp((urban / 55) * ((Math.PI * Rp * Rp) / (512 * 512)), 2, 120) * this.density;
      for (let k = anywhere ? 50 : 8; k > 0 && this.peds.length < wantPeds; k--) this.spawnPed(focus, view, Rp, anywhere);
    }

    // trams
    n = 0;
    for (const tr of this.trams) {
      this.updateTram(tr, dt);
      const seen = tr.x > view.x0 - 45 && tr.x < view.x1 + 45 && tr.y > view.y0 - 45 && tr.y < view.y1 + 45;
      if (tr.dead || (tr.x - focus.x) ** 2 + (tr.y - focus.y) ** 2 > far2 || (tr.ended && (!seen || tr.endT > 25))) continue;
      this.trams[n++] = tr;
    }
    this.trams.length = n;
    if (this.trams.length < 4 * Math.min(1.5, this.density) && (this.warm > 0 || this.frame % 10 === 0)) for (let k = this.warm > 0 ? 12 : 3; k > 0; k--) this.spawnTram(focus, view, R, anywhere);

    this.stats.cars = this.cars.length;
    this.stats.peds = this.peds.length;
    this.stats.trams = this.trams.length;
  }

  // Draw everything on one level in world metres (call map.applyWorld(ctx) first).
  // zoom = pixels per metre. lvl: 0 ground, 1 bridge decks, -1 tunnels.
  draw(ctx, view, zoom = 8, lvl = 0) {
    if (!this.enabled) return;
    const x0 = view.x0 - 16;
    const x1 = view.x1 + 16;
    const y0 = view.y0 - 16;
    const y1 = view.y1 + 16;
    const g = this.graph;
    if (lvl === 0 && zoom >= 2.5 && g) {
      // traffic lights: a dark housing with the lamp that is lit
      for (const [node, lamps] of g.lamps) {
        const nx = g.nodes[node * 2];
        const ny = g.nodes[node * 2 + 1];
        if (nx < x0 - 30 || nx > x1 + 30 || ny < y0 - 30 || ny > y1 + 30) continue;
        for (let i = 0; i < lamps.length; i += 3) {
          const st = sigState(node, lamps[i + 2], this.time);
          ctx.fillStyle = '#1b1d21';
          ctx.beginPath();
          ctx.arc(lamps[i], lamps[i + 1], 0.62, 0, 6.3);
          ctx.fill();
          ctx.fillStyle = st === 1 ? '#39e06a' : st === 2 ? '#ffc43a' : '#ff4438';
          ctx.beginPath();
          ctx.arc(lamps[i], lamps[i + 1], 0.4, 0, 6.3);
          ctx.fill();
        }
      }
    }
    if (zoom >= 2.4) {
      for (const p of this.peds) {
        if (p.lvl !== lvl || p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue;
        drawPerson(ctx, p.x, p.y, p.a, p.phase, p.v > 0, p.shirt, p.hair, p.trousers);
      }
    }
    for (const tr of this.trams) {
      if (tr.lvl !== lvl || tr.x < x0 - 40 || tr.x > x1 + 40 || tr.y < y0 - 40 || tr.y > y1 + 40) continue;
      for (let k = 2; k >= 0; k--) {
        const s = tr.secs[k];
        drawTramSection(ctx, s.x, s.y, Math.atan2(s.hy, s.hx), 12.1, 2.65, k === 0 ? 1 : k === 2 ? -1 : 0);
      }
    }
    // vehicles last: they are drawn as sprites with their own transform
    for (const c of this.cars) {
      if (c.lvl !== lvl || c.x < x0 || c.x > x1 || c.y < y0 || c.y > y1) continue;
      drawVehicle(ctx, view, c, c.braking ? 2 : 1);
    }
  }
}
