// Loading, decoding and querying of the tiled Tampere map data.
// World units are metres: x east, y south, origin at Keskustori.

export const SURF = { NONE: 0, GRASS: 1, FOREST: 2, SCRUB: 3, PARK: 4, FIELD: 5, WETLAND: 6, ROCK: 7, SAND: 8, WATER: 9, YARD: 10, PAVED: 11, ROAD: 12, PATH_PAVED: 13, PATH_SOFT: 14, RAIL: 15, BUILDING: 16, SPORT: 17, CEMETERY: 18, INDUSTRIAL: 19, DECK: 20, COMMERCIAL: 21 };

const K = 0.1; // tile coordinates are decimetres
const CAR_KINDS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'raceway', 'busway', 'road', 'construction']);

function ringPath(path, r) {
  path.moveTo(r[0], r[1]);
  for (let i = 2; i < r.length; i += 2) path.lineTo(r[i], r[i + 1]);
  path.closePath();
}
function linePath(path, r) {
  path.moveTo(r[0], r[1]);
  for (let i = 2; i < r.length; i += 2) path.lineTo(r[i], r[i + 1]);
}
function toMetres(p) {
  const o = new Float32Array(p.length);
  for (let i = 0; i < p.length; i++) o[i] = p[i] * K;
  return o;
}
function bboxOf(r) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < r.length; i += 2) {
    if (r[i] < x0) x0 = r[i];
    if (r[i] > x1) x1 = r[i];
    if (r[i + 1] < y0) y0 = r[i + 1];
    if (r[i + 1] > y1) y1 = r[i + 1];
  }
  return [x0, y0, x1, y1];
}

// point in polygon (outline + holes), and in any polygon of a list of areas
function inRings(x, y, rings) {
  let inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
    }
  }
  return inside;
}
function inAreas(x, y, areas) {
  for (const a of areas) {
    const bb = a.bb;
    if (x >= bb[0] && x <= bb[2] && y >= bb[1] && y <= bb[3] && inRings(x, y, a.rings)) return true;
  }
  return false;
}

// drop repeated points (two vertices can round to the same decimetre)
function distinct(p) {
  let n = 2;
  for (let i = 2; i < p.length; i += 2) {
    if (p[i] === p[n - 2] && p[i + 1] === p[n - 1]) continue;
    p[n++] = p[i];
    p[n++] = p[i + 1];
  }
  return n === p.length || n < 4 ? p : p.subarray(0, n);
}

// Closest point of a way to a tile-local point, written into out: d distance to the centre line,
// s distance along the way, L its length, (px, py) the point, (tx, ty) the direction there and
// over = how far past an end the point lies along the end segment (0 while alongside the way).
// Returns false, leaving out alone, when the point is more than about `far` metres from the way.
function nearWay(r, lx, ly, out, far = 8) {
  const bb = r.bb;
  const m = r.w / 2 + far;
  if (lx < bb[0] - m || lx > bb[2] + m || ly < bb[1] - m || ly > bb[3] + m) return false;
  const p = r.pts;
  const n = p.length;
  let best = Infinity;
  let acc = 0;
  let bi = 0;
  let bu = 0;
  let bl = 1;
  for (let i = 2; i < n; i += 2) {
    const dx = p[i] - p[i - 2];
    const dy = p[i + 1] - p[i - 1];
    const len = Math.hypot(dx, dy) || 1e-6;
    const uu = ((lx - p[i - 2]) * dx + (ly - p[i - 1]) * dy) / (len * len);
    const u = uu < 0 ? 0 : uu > 1 ? 1 : uu;
    const qx = p[i - 2] + dx * u;
    const qy = p[i - 1] + dy * u;
    const d2 = (lx - qx) ** 2 + (ly - qy) ** 2;
    if (d2 < best) {
      best = d2;
      out.s = acc + len * u;
      out.px = qx;
      out.py = qy;
      out.tx = dx / len;
      out.ty = dy / len;
      bi = i;
      bu = uu;
      bl = len;
    }
    acc += len;
  }
  out.d = Math.sqrt(best);
  out.L = acc;
  out.over = bi === 2 && bu < 0 ? bu * bl : bi === n - 2 && bu > 1 ? (bu - 1) * bl : 0;
  return true;
}
// sideways distance from the way, also for a point that lies past one of its ends
const lateral = (q) => (q.over === 0 ? q.d : Math.sqrt(Math.max(0, q.d * q.d - q.over * q.over)));
// which of several stacked decks a bridge way belongs to; for a tunnel, how deep it runs (negative)
const deckLayer = (r) => (r.tn === 1 ? (r.ly < 0 ? r.ly : -1) : r.ly > 0 ? r.ly : 1);
const Q1 = {};
const Q2 = {};

// The piece that carries on from the end of r a mover has just passed (over < 0: its start), if the
// mover is beside it. The next piece may be narrower than r, so "beside" is generous.
function runsOn(list, r, over, lx, ly, carOnly) {
  const p = r.pts;
  const i = over < 0 ? 0 : p.length - 2;
  for (const o of list) {
    if (o === r || (carOnly && !CAR_KINDS.has(o.k))) continue;
    if (!nearWay(o, lx, ly, Q1) || Q1.over !== 0 || Q1.d - o.w / 2 > 6) continue;
    const q = o.pts;
    for (let j = 0; j < q.length; j += 2) if (Math.abs(q[j] - p[i]) < 1 && Math.abs(q[j + 1] - p[i + 1]) < 1) return o;
  }
  return null;
}

// Closest point on the outlines of a list of areas within max metres: { a, d, x, y, ex, ey } with
// (ex, ey) the direction of the outline there. The result is shared; null when nothing is that close.
const EDGE = { a: null, d: 0, x: 0, y: 0, ex: 1, ey: 0 };
function outlineNear(areas, lx, ly, max) {
  const out = EDGE;
  out.a = null;
  out.d = max;
  for (const a of areas) {
    const bb = a.bb;
    if (lx < bb[0] - out.d || lx > bb[2] + out.d || ly < bb[1] - out.d || ly > bb[3] + out.d) continue;
    for (const r of a.rings) {
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        const dx = r[i] - r[j];
        const dy = r[i + 1] - r[j + 1];
        const l2 = dx * dx + dy * dy;
        if (l2 < 1e-9) continue;
        let u = ((lx - r[j]) * dx + (ly - r[j + 1]) * dy) / l2;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const x = r[j] + dx * u;
        const y = r[j + 1] + dy * u;
        const d = Math.hypot(x - lx, y - ly);
        if (d < out.d) {
          const l = Math.sqrt(l2);
          out.a = a;
          out.d = d;
          out.x = x;
          out.y = y;
          out.ex = dx / l;
          out.ey = dy / l;
        }
      }
    }
  }
  return out.a ? out : null;
}

// Offset a polyline sideways by d metres (positive = right of travel direction, y down).
export function offsetLine(p, d) {
  const n = p.length / 2;
  const o = new Float32Array(p.length);
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(n - 1, i + 1);
    let ax = p[i * 2] - p[i0 * 2];
    let ay = p[i * 2 + 1] - p[i0 * 2 + 1];
    let bx = p[i1 * 2] - p[i * 2];
    let by = p[i1 * 2 + 1] - p[i * 2 + 1];
    const al = Math.hypot(ax, ay) || 1;
    const bl = Math.hypot(bx, by) || 1;
    ax /= al;
    ay /= al;
    bx /= bl;
    by /= bl;
    let nx = -(ay + by);
    let ny = ax + bx;
    const nl = Math.hypot(nx, ny);
    if (nl < 1e-6) {
      nx = -by;
      ny = bx;
    } else {
      nx /= nl;
      ny /= nl;
    }
    // miter length, limited so sharp corners do not spike (the last point only has a segment before it)
    const cos = i === n - 1 ? Math.max(0.5, nx * -ay + ny * ax) : Math.max(0.5, nx * -by + ny * bx);
    o[i * 2] = p[i * 2] + (nx * d) / cos;
    o[i * 2 + 1] = p[i * 2 + 1] + (ny * d) / cos;
  }
  return o;
}

function decodeTile(level, raw, meta) {
  const info = meta[level];
  const size = info.tileSize;
  const ox = meta.bounds.minX + raw.tx * size;
  const oy = meta.bounds.minY + raw.ty * size;
  const t = { level, tx: raw.tx, ty: raw.ty, ox, oy, size, cache: {} };
  t.areas = raw.areas.map((a) => {
    const rings = a.p.map(toMetres);
    const path = new Path2D();
    for (const r of rings) ringPath(path, r);
    return { k: a.k, sub: a.sub, sp: a.sp, sf: a.sf, n: a.n, id: a.id, ov: a.ov, rings, path, bb: bboxOf(rings[0]) };
  });
  t.lines = raw.lines.map((l) => {
    const pts = toMetres(l.p);
    const path = new Path2D();
    linePath(path, pts);
    return { k: l.k, w: l.w, sf: l.sf, pts, path, bb: bboxOf(pts) };
  });
  t.roads = raw.roads.map((r) => {
    const pts = distinct(toMetres(r.p));
    const path = new Path2D();
    linePath(path, pts);
    r.pts = pts;
    r.path = path;
    r.p = null;
    r.bb = bboxOf(pts);
    return r;
  });
  t.rails = raw.rails.map((r) => {
    const pts = distinct(toMetres(r.p));
    const path = new Path2D();
    linePath(path, pts);
    r.pts = pts;
    r.path = path;
    r.p = null;
    r.bb = bboxOf(pts);
    return r;
  });
  t.bld = raw.bld.map((b) => {
    const rings = b.p.map(toMetres);
    const path = new Path2D();
    for (const r of rings) ringPath(path, r);
    b.rings = rings;
    b.path = path;
    b.p = null;
    const bb = bboxOf(rings[0]);
    b.lbb = bb; // tile-local bbox
    b.bb = [bb[0] + ox, bb[1] + oy, bb[2] + ox, bb[3] + oy]; // world bbox
    return b;
  });
  if (level === 'hi') {
    const dec = (src) => {
      const n = src.length / 4;
      const o = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        o[i * 4] = src[i * 4] * K + ox;
        o[i * 4 + 1] = src[i * 4 + 1] * K + oy;
        o[i * 4 + 2] = src[i * 4 + 2] * K;
        o[i * 4 + 3] = src[i * 4 + 3];
      }
      return o;
    };
    t.trees = dec(raw.trees);
    t.treesG = dec(raw.treesG);
    t.pts = raw.pts;
    for (const p of t.pts) {
      p.x = p.x * K;
      p.y = p.y * K;
    }
    t.pois = raw.pois;
    for (const p of t.pois) {
      p.x = p.x * K + ox;
      p.y = p.y * K + oy;
    }
    const n = meta.surface.size;
    const surf = new Uint8Array(n * n);
    let k = 0;
    const rle = raw.surf;
    for (let i = 0; i < rle.length; i += 2) {
      surf.fill(rle[i], k, k + rle[i + 1]);
      k += rle[i + 1];
    }
    t.surf = surf;
  }
  return t;
}

export class MapData {
  constructor(base = 'map/') {
    this.base = base;
    this.tiles = new Map();
    this.queue = [];
    this.active = 0;
    this.maxActive = 6;
    this.caps = { hi: 110, lo: 60 };
    this.counts = { hi: 0, lo: 0 };
    this.frame = 0;
    this.onTile = null;
    this.timing = { fetch: 0, decode: 0, n: 0 };
  }
  async load() {
    const j = (f) => fetch(this.base + f, { cache: 'no-cache' }).then((r) => r.json());
    [this.meta, this.places, this.landmarks] = await Promise.all([j('meta.json'), j('places.json'), j('landmarks.json')]);
    this.bounds = this.meta.bounds;
    this.version = encodeURIComponent(this.meta.built || '');
    return this;
  }
  inBounds(level, tx, ty) {
    const i = this.meta[level];
    return tx >= 0 && ty >= 0 && tx < i.nx && ty < i.ny;
  }
  // Returns the decoded tile if it is in memory, otherwise schedules loading and returns null.
  tile(level, tx, ty, wantLoad = true) {
    if (!this.inBounds(level, tx, ty)) return null;
    const key = level + tx + '_' + ty;
    let e = this.tiles.get(key);
    if (e) {
      e.used = this.frame;
      return e.data;
    }
    if (!wantLoad) return null;
    e = { key, level, tx, ty, data: null, used: this.frame, state: 0 };
    this.tiles.set(key, e);
    this.queue.push(e);
    this.pump();
    return null;
  }
  pump() {
    while (this.active < this.maxActive && this.queue.length) {
      // most recently requested first
      let bi = 0;
      for (let i = 1; i < this.queue.length; i++) if (this.queue[i].used >= this.queue[bi].used) bi = i;
      const e = this.queue.splice(bi, 1)[0];
      if (this.frame - e.used > 90) {
        this.tiles.delete(e.key); // stale request, drop
        continue;
      }
      this.active++;
      const tf = performance.now();
      fetch(`${this.base}${this.meta[e.level].dir}/${e.tx}_${e.ty}.json?v=${this.version}`)
        .then((r) => r.json())
        .then((raw) => {
          const td = performance.now();
          e.data = decodeTile(e.level, raw, this.meta);
          this.timing.fetch += td - tf;
          this.timing.decode += performance.now() - td;
          this.timing.n++;
          e.state = 1;
          this.counts[e.level]++;
          this.evict(e.level);
          if (this.onTile) this.onTile(e.data);
        })
        .catch((err) => {
          console.error('tile load failed', e.key, err);
          this.tiles.delete(e.key);
        })
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }
  evict(level) {
    if (this.counts[level] <= this.caps[level]) return;
    const list = [];
    for (const e of this.tiles.values()) if (e.level === level && e.data) list.push(e);
    list.sort((a, b) => a.used - b.used);
    const drop = list.length - Math.floor(this.caps[level] * 0.85);
    for (let i = 0; i < drop; i++) {
      this.tiles.delete(list[i].key);
      this.counts[level]--;
    }
  }
  get pending() {
    return this.active + this.queue.length;
  }

  // ---------------------------------------------------------------- world queries (detail tiles)
  hiAt(x, y, wantLoad = true) {
    const s = this.meta.hi.tileSize;
    return this.tile('hi', Math.floor((x - this.bounds.minX) / s), Math.floor((y - this.bounds.minY) / s), wantLoad);
  }
  // Surface code (see SURF) at a world position; -1 if outside the map or not loaded yet.
  surfaceAt(x, y) {
    const b = this.bounds;
    if (x < b.minX || y < b.minY || x >= b.maxX || y >= b.maxY) return -1;
    const t = this.hiAt(x, y);
    if (!t) return -1;
    const c = this.meta.surface.cell;
    const n = this.meta.surface.size;
    const i = Math.min(n - 1, Math.floor((x - t.ox) / c));
    const j = Math.min(n - 1, Math.floor((y - t.oy) / c));
    return t.surf[j * n + i];
  }
  // Solid buildings whose bounding box is within r of (x, y).
  buildingsNear(x, y, r) {
    const pairs = this.nearPairs(x, y, r, []);
    const out = [];
    for (let i = 0; i < pairs.length; i += 2) out.push(pairs[i]);
    return out;
  }
  // internal: flat list of [building, tile, building, tile, ...]
  nearPairs(x, y, r, out) {
    out.length = 0;
    const t = this.hiAt(x, y);
    if (!t) return out;
    for (const b of t.bld) {
      if (b.part || b.mh > 2.5 || b.k === 'canopy' || b.k === 'bridge') continue;
      const bb = b.bb;
      if (x + r < bb[0] || x - r > bb[2] || y + r < bb[1] || y - r > bb[3]) continue;
      out.push(b, t);
    }
    return out;
  }
  // Is a point inside the outline of a building, or within `near` metres of one? Unlike collide() this
  // counts buildings that stand on pillars or on a deck too (the arena over the railway): you can walk
  // under those, but nobody should be put down there.
  insideBuilding(x, y, near = 0) {
    const t = this.hiAt(x, y, false);
    if (!t) return false;
    const lx = x - t.ox;
    const ly = y - t.oy;
    for (const b of t.bld) {
      if (b.part || b.k === 'canopy' || b.k === 'bridge') continue;
      const bb = b.bb;
      if (x + near < bb[0] || x - near > bb[2] || y + near < bb[1] || y - near > bb[3]) continue;
      let inside = false;
      let best = Infinity;
      for (const ring of b.rings) {
        const n = ring.length;
        let px = ring[n - 2];
        let py = ring[n - 1];
        for (let i = 0; i < n; i += 2) {
          const cx = ring[i];
          const cy = ring[i + 1];
          if (cy > ly !== py > ly && lx < ((px - cx) * (ly - cy)) / (py - cy) + cx) inside = !inside;
          if (near > 0) {
            const dx = cx - px;
            const dy = cy - py;
            const l2 = dx * dx + dy * dy;
            let u = l2 > 0 ? ((lx - px) * dx + (ly - py) * dy) / l2 : 0;
            u = u < 0 ? 0 : u > 1 ? 1 : u;
            const d = (lx - px - u * dx) ** 2 + (ly - py - u * dy) ** 2;
            if (d < best) best = d;
          }
          px = cx;
          py = cy;
        }
      }
      if (inside || best < near * near) return true;
    }
    return false;
  }
  // Push a circle out of building walls. Returns true if it touched something.
  collide(pos, r) {
    const list = this.nearPairs(pos.x, pos.y, r + 1, this._near || (this._near = []));
    let hit = false;
    for (let li = 0; li < list.length; li += 2) {
      const b = list[li];
      const t = list[li + 1];
      const lx = pos.x - t.ox;
      const ly = pos.y - t.oy;
      let inside = false;
      let best = Infinity;
      let bx = 0;
      let by = 0;
      for (let ri = 0; ri < b.rings.length; ri++) {
        const ring = b.rings[ri];
        const n = ring.length;
        let px = ring[n - 2];
        let py = ring[n - 1];
        for (let i = 0; i < n; i += 2) {
          const cx = ring[i];
          const cy = ring[i + 1];
          if (cy > ly !== py > ly && lx < ((px - cx) * (ly - cy)) / (py - cy) + cx) inside = !inside;
          const dx = cx - px;
          const dy = cy - py;
          const l2 = dx * dx + dy * dy;
          let u = l2 > 0 ? ((lx - px) * dx + (ly - py) * dy) / l2 : 0;
          u = u < 0 ? 0 : u > 1 ? 1 : u;
          const qx = px + u * dx;
          const qy = py + u * dy;
          const d = (lx - qx) * (lx - qx) + (ly - qy) * (ly - qy);
          if (d < best) {
            best = d;
            bx = qx;
            by = qy;
          }
          px = cx;
          py = cy;
        }
      }
      const d = Math.sqrt(best);
      if (inside) {
        if (this.inPassage(pos.x, pos.y, t)) continue;
        // push to the nearest wall and a bit beyond
        const k = d > 1e-4 ? (d + r) / d : 0;
        pos.x += (bx - lx) * k;
        pos.y += (by - ly) * k;
        hit = true;
      } else if (d < r) {
        if (this.inPassage(pos.x, pos.y, t)) continue;
        const k = d > 1e-4 ? (r - d) / d : 0;
        pos.x += (lx - bx) * k;
        pos.y += (ly - by) * k;
        hit = true;
      }
    }
    return hit;
  }
  // True when standing on a road/path that runs through a building (archways, covered passages).
  inPassage(x, y, t) {
    let list = t.cache.passages;
    if (!list) list = t.cache.passages = t.roads.filter((r) => r.tn === 2);
    const lx = x - t.ox;
    const ly = y - t.oy;
    for (const r of list) {
      const p = r.pts;
      const lim = (r.w / 2 + 1.2) ** 2;
      for (let i = 2; i < p.length; i += 2) {
        const dx = p[i] - p[i - 2];
        const dy = p[i + 1] - p[i - 1];
        const l2 = dx * dx + dy * dy;
        let u = l2 > 0 ? ((lx - p[i - 2]) * dx + (ly - p[i - 1]) * dy) / l2 : 0;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const qx = lx - p[i - 2] - u * dx;
        const qy = ly - p[i - 1] - u * dy;
        if (qx * qx + qy * qy < lim) return true;
      }
    }
    return false;
  }
  // Push a circle out of tree trunks (bushes do not count). Meant for vehicles: people walk
  // between the trees. Returns true on contact.
  treeCollide(pos, r) {
    const t = this.hiAt(pos.x, pos.y, false);
    if (!t) return false;
    let g = t.cache.treeGrid;
    if (!g) {
      // 16 m cells holding the trees of this tile and the neighbours' trees that reach into it
      const n = (t.trees.length + t.treesG.length) / 4;
      const all = new Float32Array(n * 4);
      all.set(t.trees);
      all.set(t.treesG, t.trees.length);
      const cells = new Map();
      for (let i = 0; i < n; i++) {
        if (all[i * 4 + 3] === 4) continue;
        const key = Math.floor((all[i * 4] - t.ox) / 16) * 64 + Math.floor((all[i * 4 + 1] - t.oy) / 16);
        const l = cells.get(key);
        if (l) l.push(i);
        else cells.set(key, [i]);
      }
      g = t.cache.treeGrid = { all, cells };
    }
    const ci = Math.floor((pos.x - t.ox) / 16);
    const cj = Math.floor((pos.y - t.oy) / 16);
    let hit = false;
    for (let j = cj - 1; j <= cj + 1; j++)
      for (let i = ci - 1; i <= ci + 1; i++) {
        const l = g.cells.get(i * 64 + j);
        if (!l) continue;
        for (const k of l) {
          const dx = pos.x - g.all[k * 4];
          const dy = pos.y - g.all[k * 4 + 1];
          const min = r + 0.16 + g.all[k * 4 + 2] * 0.055;
          const d2 = dx * dx + dy * dy;
          if (d2 >= min * min) continue;
          const d = Math.sqrt(d2) || 0.01;
          pos.x += (dx / d) * (min - d);
          pos.y += (dy / d) * (min - d);
          hit = true;
        }
      }
    return hit;
  }

  // ---------------------------------------------------------------- bridges and tunnels (levels)
  // A mover has a level state { level, id, car }: 0 on the ground, 1 on an overpass deck, -1 in a
  // tunnel. Roads that merely cross above or below are not junctions. You get onto a bridge where
  // the street runs onto it -- across an open end of one of its ways, or across the part of the
  // slab's outline that a bridge road crosses -- and from then on the whole deck is yours: every
  // lane, tram track and pavement on it, out to the edge of the slab, exactly like the street that
  // leads onto it. The rest of the outline is a railing from above and nothing at all from below.
  // Where one bridge passes over another the state also remembers which of the two it is on (ly).
  // car: true keeps vehicles out of foot tunnels.
  structures(t) {
    let s = t.cache.struct;
    if (!s) {
      s = t.cache.struct = { br: [], tn: [], slabs: [], lead: [] };
      for (const r of t.roads) {
        if (r.fw === 'x') continue;
        if (r.tn === 1) s.tn.push(r);
        else if (r.ov && (r.br || r.ly > 0)) s.br.push(r);
      }
      // tram and railway bridges are decks as well; an end is open unless the next bridge span follows
      const rails = [];
      for (const r of t.rails) if (r.ov && (r.br || r.ly > 0) && !r.tn) rails.push({ k: r.k, id: -r.id, pts: r.pts, bb: r.bb, w: r.k === 'tram' ? 3.2 : 4.4, ly: r.ly, fe: 0, rail: true });
      for (const r of rails) {
        const p = r.pts;
        const n = p.length;
        const joined = (x, y) => rails.some((o) => o !== r && (Math.hypot(o.pts[0] - x, o.pts[1] - y) < 0.3 || Math.hypot(o.pts[o.pts.length - 2] - x, o.pts[o.pts.length - 1] - y) < 0.3));
        r.fe = (joined(p[0], p[1]) ? 0 : 1) | (joined(p[n - 2], p[n - 1]) ? 0 : 2);
        s.br.push(r);
      }
      for (const a of t.areas) if (a.k === 'bridge' && a.ov) s.slabs.push(a);
      // A slab can be longer than the stretch of road tagged as bridge. The ordinary road that runs on
      // from a bridge way's open end inside the slab is then where the street comes onto the deck.
      if (s.slabs.length) {
        for (const b of s.br) {
          if (b.rail || !b.fe) continue;
          const p = b.pts;
          for (const i of [0, p.length - 2]) {
            if (!(b.fe & (i ? 2 : 1)) || !inAreas(p[i], p[i + 1], s.slabs) || outlineNear(s.slabs, p[i], p[i + 1], 2)) continue;
            for (const o of t.roads) {
              if (o.tn === 1 || o.fw === 'x' || (o.ov && (o.br || o.ly > 0)) || s.lead.includes(o)) continue;
              const q = o.pts;
              const n = q.length;
              if (Math.hypot(q[0] - p[i], q[1] - p[i + 1]) < 0.3 || Math.hypot(q[n - 2] - p[i], q[n - 1] - p[i + 1]) < 0.3) s.lead.push(o);
            }
          }
        }
      }
    }
    return s;
  }
  // The bridge way whose roadway (grown by `grow` metres) a tile-local point is on, the lowest one if
  // bridges are stacked; layer > 0 looks at that layer only.
  deckWay(S, lx, ly, grow = 0.3, layer = 0) {
    let best = null;
    for (const r of S.br) {
      if (layer && deckLayer(r) !== layer) continue;
      if (nearWay(r, lx, ly, Q1) && Q1.over === 0 && Q1.d <= r.w / 2 + grow && (!best || deckLayer(r) < deckLayer(best))) best = r;
    }
    return best;
  }
  // The tunnel way a tile-local point is in, its roadway grown by `grow` metres; layer < 0 looks at that depth only.
  tubeAt(S, lx, ly, grow, layer, carOnly) {
    let best = null;
    let bestGap = grow;
    for (const r of S.tn) {
      if ((carOnly && !CAR_KINDS.has(r.k)) || (layer && deckLayer(r) !== layer)) continue;
      if (!nearWay(r, lx, ly, Q1) || Q1.over !== 0 || Q1.d - r.w / 2 > bestGap) continue;
      best = r;
      bestGap = Q1.d - r.w / 2;
    }
    return best;
  }
  // Is a tile-local point on an overpass deck: inside a bridge slab, or on a bridge way?
  onDeck(S, lx, ly, grow = 0.3, layer = 0) {
    return inAreas(lx, ly, S.slabs) || !!this.deckWay(S, lx, ly, grow, layer);
  }
  // Is this point of a slab's outline (from outlineNear) an end of the bridge -- a bridge way crosses
  // the outline there -- rather than a railing running along it? Returns that way, or null.
  openEdge(S, e) {
    const x = e.x;
    const y = e.y;
    const ex = e.ex;
    const ey = e.ey;
    const at = (px, py) => {
      for (const r of S.br) {
        if (!nearWay(r, px, py, Q1, 16) || Math.abs(Q1.over) > 15 || lateral(Q1) > r.w / 2 + (Q1.over === 0 ? 1 : 0.3)) continue;
        if (Q1.over !== 0 && !(r.fe & (Q1.over < 0 ? 1 : 2))) continue; // that end carries on into the next span
        if (Math.abs(Q1.tx * ex + Q1.ty * ey) < 0.85) return r;
      }
      for (const r of S.lead) if (nearWay(r, px, py, Q1) && Q1.over === 0 && Q1.d <= r.w / 2 + 1 && Math.abs(Q1.tx * ex + Q1.ty * ey) < 0.85) return r;
      return null;
    };
    // a short stretch between two lanes that both cross the outline is not a railing either
    return at(x, y) || (at(x + ex * 1.5, y + ey * 1.5) && at(x - ex * 1.5, y - ey * 1.5));
  }
  // Did the step from (qx, qy) to (lx, ly) take something on the ground onto a bridge? Returns the way it is on now.
  ontoBridge(S, qx, qy, lx, ly) {
    const under = inAreas(qx, qy, S.slabs);
    // across an open end of a bridge way: a step ago in front of that end and in line with it, now on the way
    if (!under) {
      for (const r of S.br) {
        if (!r.fe || !nearWay(r, lx, ly, Q1) || Q1.over !== 0 || Q1.d > r.w / 2 + 1.5) continue;
        if (!nearWay(r, qx, qy, Q2) || Q2.over === 0 || Math.abs(Q2.over) > 3.5 || !(r.fe & (Q2.over < 0 ? 1 : 2))) continue;
        if (lateral(Q2) <= r.w / 2 + 1.5) return r;
      }
      // onto a slab, across the part of its outline where the road comes in
      if (S.slabs.length && inAreas(lx, ly, S.slabs)) {
        const e = outlineNear(S.slabs, (qx + lx) / 2, (qy + ly) / 2, 2.5);
        if (e) return this.openEdge(S, e);
      }
    }
    return null;
  }
  // nearest structure of a list to a tile-local point; result is shared, read it before the next call
  nearestStructure(list, lx, ly, carOnly, layer = 0) {
    const out = this._ns || (this._ns = { r: null, gap: 0, d: 0, s: 0, L: 0, over: 0, px: 0, py: 0, tx: 1, ty: 0 });
    out.r = null;
    out.gap = Infinity;
    for (const r of list) {
      if (carOnly && !CAR_KINDS.has(r.k)) continue;
      if (layer && deckLayer(r) !== layer) continue;
      if (!nearWay(r, lx, ly, Q2) || Q2.d - r.w / 2 >= out.gap) continue;
      out.r = r;
      out.gap = Q2.d - r.w / 2;
      out.d = Q2.d;
      out.s = Q2.s;
      out.L = Q2.L;
      out.over = Q2.over;
      out.px = Q2.px;
      out.py = Q2.py;
      out.tx = Q2.tx;
      out.ty = Q2.ty;
    }
    return out.r ? out : null;
  }
  // Call after moving. (mx, my) is the unit direction of travel.
  updateLevel(st, x, y, mx, my) {
    const t = this.hiAt(x, y, false);
    if (!t) return;
    const S = this.structures(t);
    const lx = x - t.ox;
    const ly = y - t.oy;
    // where it was a step ago; after a jump it was put here, it did not travel
    const qx = st.px - t.ox;
    const qy = st.py - t.oy;
    const stepped = (qx - lx) ** 2 + (qy - ly) ** 2 < 16;
    st.px = x;
    st.py = y;
    if (st.level === 0) {
      if ((S.br.length || S.slabs.length) && this.onDeck(S, lx, ly, 1.5)) {
        // drove or walked onto the bridge from the street
        const r = stepped ? this.ontoBridge(S, qx, qy, lx, ly) : null;
        if (r) {
          st.level = 1;
          st.ly = deckLayer(r);
          return;
        }
      }
      // tunnels: in through a portal -- across its line from the street in front of it, or turning
      // into it within the first few metres. A path that merely crosses above the portal stays up.
      for (const r of S.tn) {
        if (!r.fe || (st.car && !CAR_KINDS.has(r.k))) continue;
        if (!nearWay(r, lx, ly, Q1) || Q1.over !== 0 || Q1.d > r.w / 2 + 0.4) continue;
        const end = Math.max(4, r.w * 0.8);
        const along = mx * Q1.tx + my * Q1.ty;
        let enter = (Q1.s < end && r.fe & 1 && along > 0.7) || (Q1.s > Q1.L - end && r.fe & 2 && along < -0.7);
        if (!enter && stepped && nearWay(r, qx, qy, Q2) && Q2.over !== 0 && Math.abs(Q2.over) <= 3.5 && r.fe & (Q2.over < 0 ? 1 : 2)) enter = lateral(Q2) <= r.w / 2 + 1;
        if (enter) {
          st.level = -1;
          st.id = r.id;
          st.ly = deckLayer(r);
          return;
        }
      }
      return;
    }
    if (st.level > 0) {
      if (!st.ly) {
        // put here, or came on across a slab: which of several stacked decks it is on is settled by the first way under it
        const r = this.deckWay(S, lx, ly);
        if (r) st.ly = deckLayer(r);
      }
      const layer = st.ly || 0;
      if (this.onDeck(S, lx, ly, 0.3, layer)) return;
      // Off the deck: out through an end it is back to street level, anywhere else a railing stops it.
      const e = S.slabs.length ? outlineNear(S.slabs, lx, ly, 2.5) : null;
      // left the slab, outward bound, across the part of its outline where the road crosses it
      if (e && e.d > 0.4 && (lx - e.x) * mx + (ly - e.y) * my > 0 && this.openEdge(S, e)) {
        st.level = 0;
        return;
      }
      if (this.deckWay(S, lx, ly, 1.5, layer)) return; // just beside a roadway that still runs on: railing
      const p = this.nearestStructure(S.br, lx, ly, false, layer);
      if (p && p.over !== 0 && Math.abs(p.over) > 0.4) {
        if (p.r.fe & (p.over < 0 ? 1 : 2)) {
          st.level = 0;
          return;
        }
        // not an open end: the next span follows, possibly narrower, possibly tagged as another layer
        const r = this.deckWay(S, lx, ly) || runsOn(S.br, p.r, p.over, lx, ly, false);
        if (r) {
          st.ly = deckLayer(r);
          return;
        }
        if (Math.abs(p.over) > 3) {
          st.level = 0; // the continuation is missing
          return;
        }
      }
      if (e) return; // beside the slab's railing
      if (!p || p.gap > 6) st.level = 0;
      return;
    }
    // In a tunnel. A long tunnel is a chain of pieces: while the mover is in, or against the wall of, any
    // piece at its depth it simply stays in. (The nearest piece is not good enough: beside a joint a
    // wider neighbour's end can be "nearer" than the piece the mover is actually in.)
    if (!(st.ly < 0)) {
      // put here rather than driven in (a car taken from the traffic, say): its depth is that of the piece around it
      const r0 = this.tubeAt(S, lx, ly, 1.5, 0, st.car);
      if (r0) st.ly = deckLayer(r0);
    }
    const layer = st.ly < 0 ? st.ly : 0;
    let r = this.tubeAt(S, lx, ly, 1.5, layer, st.car);
    if (r) {
      st.id = r.id;
      return;
    }
    const p = this.nearestStructure(S.tn, lx, ly, st.car, layer);
    if (!p || p.gap > 5) {
      st.level = 0;
      return;
    }
    st.id = p.r.id;
    if (p.over !== 0 && Math.abs(p.over) > 0.4) {
      if (p.r.fe & (p.over < 0 ? 1 : 2)) {
        st.level = 0; // out through a portal
        return;
      }
      // a joint: the next piece carries on, perhaps narrower, perhaps tagged as another depth
      r = this.tubeAt(S, lx, ly, 1.5, 0, st.car) || runsOn(S.tn, p.r, p.over, lx, ly, st.car);
      if (r) {
        st.ly = deckLayer(r);
        st.id = r.id;
      } else if (Math.abs(p.over) > 3) st.level = 0; // the continuation is missing
    }
  }
  // After placing something directly (teleport, spawning): decide which level it stands on.
  snapLevel(st, x, y) {
    st.level = 0;
    st.ly = 0;
    st.px = x;
    st.py = y;
    const t = this.hiAt(x, y, false);
    if (!t) return;
    const S = this.structures(t);
    if (!S.br.length && !S.slabs.length) return;
    const r = this.deckWay(S, x - t.ox, y - t.oy);
    if (r || inAreas(x - t.ox, y - t.oy, S.slabs)) {
      st.level = 1;
      st.ly = r ? deckLayer(r) : 0;
    }
  }
  // Keep a circle on the deck / inside the tunnel it is travelling on. Returns true if it touched the edge.
  constrainLevel(st, pos, rad) {
    if (!st.level) return false;
    const t = this.hiAt(pos.x, pos.y, false);
    if (!t) return false;
    const S = this.structures(t);
    const lx = pos.x - t.ox;
    const ly = pos.y - t.oy;
    if (st.level < 0) {
      // tunnel: fine inside any piece at this depth, otherwise back into the one that needs the smallest push
      const depth = st.ly < 0 ? st.ly : 0;
      let mx = 0;
      let my = 0;
      let push = Infinity;
      for (const r of S.tn) {
        if ((st.car && !CAR_KINDS.has(r.k)) || (depth && deckLayer(r) !== depth) || !nearWay(r, lx, ly, Q1) || Q1.over !== 0) continue;
        const lim = Math.max(0.15, r.w / 2 - rad + 0.2);
        if (Q1.d <= lim) return false;
        if (Q1.d - lim < push) {
          push = Q1.d - lim;
          mx = ((Q1.px - lx) / Q1.d) * push;
          my = ((Q1.py - ly) / Q1.d) * push;
        }
      }
      const p = this.nearestStructure(S.tn, lx, ly, st.car, depth);
      if (p && p.over !== 0) {
        if (p.r.fe & (p.over < 0 ? 1 : 2)) return false; // out through a portal: no walls
        // past a joint: the walls of the piece that carries on from it (it may be narrower)
        const c = runsOn(S.tn, p.r, p.over, lx, ly, st.car);
        if (!c || !nearWay(c, lx, ly, Q1)) return false;
        const lim = Math.max(0.15, c.w / 2 - rad + 0.2);
        if (Q1.d <= lim) return false;
        pos.x += ((Q1.px - lx) / Q1.d) * (Q1.d - lim);
        pos.y += ((Q1.py - ly) / Q1.d) * (Q1.d - lim);
        return true;
      }
      if (push > 8) return false; // beside nothing
      pos.x += mx;
      pos.y += my;
      return true;
    }
    // bridge: anywhere inside a slab is fine, and so is the roadway of any bridge way of this deck
    if (inAreas(lx, ly, S.slabs)) return false;
    const layer = st.ly || 0;
    let tx = 0;
    let ty = 0;
    let move = Infinity;
    for (const r of S.br) {
      if ((layer && deckLayer(r) !== layer) || !nearWay(r, lx, ly, Q1) || Q1.over !== 0) continue;
      const lim = Math.max(0.15, r.w / 2 - rad + 0.2);
      if (Q1.d <= lim) return false;
      if (Q1.d - lim < move) {
        move = Q1.d - lim;
        tx = ((Q1.px - lx) / Q1.d) * move;
        ty = ((Q1.py - ly) / Q1.d) * move;
      }
    }
    const p = this.nearestStructure(S.br, lx, ly, false, layer);
    if (p && p.over !== 0) {
      if (p.r.fe & (p.over < 0 ? 1 : 2)) return false; // beyond an open end there is no railing
      // past a joint: the railings of the span that carries on from it (it may be narrower)
      const c = runsOn(S.br, p.r, p.over, lx, ly, false);
      if (!c || !nearWay(c, lx, ly, Q1)) return false;
      const lim = Math.max(0.15, c.w / 2 - rad + 0.2);
      if (Q1.d <= lim) return false;
      pos.x += ((Q1.px - lx) / Q1.d) * (Q1.d - lim);
      pos.y += ((Q1.py - ly) / Q1.d) * (Q1.d - lim);
      return true;
    }
    // ...or back inside the slab, if that is the smaller correction -- unless the road leaves the slab there
    // (a bridge way may be tagged a few metres past the slab: no railing along that stub either)
    const e = S.slabs.length ? outlineNear(S.slabs, lx, ly, Math.max(3, Math.min(move, 40))) : null;
    if (e) {
      if (e.d < 3 && this.openEdge(S, e)) return false;
      if (e.d + 0.05 < move) {
        move = e.d + 0.05;
        tx = ((e.x - lx) / (e.d || 1)) * move;
        ty = ((e.y - ly) / (e.d || 1)) * move;
      }
    }
    if (move === Infinity) return false;
    pos.x += tx;
    pos.y += ty;
    return true;
  }

  // Nearest named road within maxDist metres: { name, kind, dist } or null.
  roadAt(x, y, maxDist = 30) {
    const t = this.hiAt(x, y);
    if (!t) return null;
    const lx = x - t.ox;
    const ly = y - t.oy;
    let best = maxDist * maxDist;
    let hit = null;
    for (const r of t.roads) {
      if (!r.n) continue;
      const p = r.pts;
      for (let i = 2; i < p.length; i += 2) {
        const dx = p[i] - p[i - 2];
        const dy = p[i + 1] - p[i - 1];
        const l2 = dx * dx + dy * dy;
        let u = l2 > 0 ? ((lx - p[i - 2]) * dx + (ly - p[i - 1]) * dy) / l2 : 0;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const qx = lx - p[i - 2] - u * dx;
        const qy = ly - p[i - 1] - u * dy;
        const d = qx * qx + qy * qy - (r.w * r.w) / 4;
        if (d < best) {
          best = d;
          hit = r;
        }
      }
    }
    return hit ? { name: hit.n, kind: hit.k, maxspeed: hit.ms } : null;
  }
  // Closest place label of the given kinds.
  placeNear(x, y, kinds = ['suburb', 'neighbourhood', 'quarter']) {
    let best = Infinity;
    let hit = null;
    for (const p of this.places) {
      if (!kinds.includes(p.k)) continue;
      const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < best) {
        best = d;
        hit = p;
      }
    }
    return hit;
  }
}
