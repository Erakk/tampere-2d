// Drives and walks every bridge and tunnel of the built map with the game's own level logic
// (MapData.updateLevel / constrainLevel / snapLevel) and lists the ones that do not behave like
// an ordinary road:   node tools/checklevels.mjs [--list N] [--json file]
//
//   along   travel the bridge / tunnel itself from the street before it to the street after it,
//           in the middle and along each edge of the roadway
//   lanes   travel it a little inside each edge: nothing may push or drop a mover in its own outer lane
//   joints  cross from each piece into the next, in the middle and along both walls
//   under   follow every ground-level way that passes beneath a bridge: it must stay on the ground
//   over    follow every ground-level way that passes above a tunnel: it must stay on the ground
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argOf = (name, def) => (args.includes(name) ? args[args.indexOf(name) + 1] : def);
const LIST = +argOf('--list', 12);
const JSON_OUT = argOf('--json', '');

// the browser bits MapData touches
globalThis.Path2D = class {
  moveTo() {}
  lineTo() {}
  closePath() {}
};
globalThis.fetch = async (url) => {
  const text = fs.readFileSync(path.join(root, String(url).split('?')[0]), 'utf8');
  return { json: async () => JSON.parse(text) };
};
const { MapData, offsetLine } = await import(new URL('../src/mapdata.js', import.meta.url));

const data = await new MapData('map/').load();
data.caps.hi = 1e9;
data.maxActive = 64;
data.onTile = (t) => {
  // not needed here, and there are 896 tiles
  t.trees = t.treesG = t.surf = null;
  t.bld = [];
};
const NX = data.meta.hi.nx;
const NY = data.meta.hi.ny;
for (let ty = 0; ty < NY; ty++) for (let tx = 0; tx < NX; tx++) data.tile('hi', tx, ty);
while (data.pending) await new Promise((r) => setImmediate(r));

// --near x,y[,r]: list the structures around a point and stop
if (args.includes('--near')) {
  const [nx, ny, nr = 40] = argOf('--near', '').split(',').map(Number);
  const t = data.hiAt(nx, ny, false);
  const S = data.structures(t);
  const fmt = (pts) => {
    const o = [];
    for (let i = 0; i < pts.length; i += 2) o.push(`${(pts[i] + t.ox).toFixed(1)},${(pts[i + 1] + t.oy).toFixed(1)}`);
    return o.join(' ');
  };
  const close = (bb) => !(bb[2] + t.ox < nx - nr || bb[0] + t.ox > nx + nr || bb[3] + t.oy < ny - nr || bb[1] + t.oy > ny + nr);
  for (const r of S.br) if (close(r.bb)) console.log(`bridge ${r.k} "${r.n || ''}" id ${r.id} w ${r.w} fe ${r.fe} ly ${r.ly || ''}: ${fmt(r.pts)}`);
  for (const r of S.tn) if (close(r.bb)) console.log(`tunnel ${r.k} "${r.n || ''}" id ${r.id} w ${r.w} fe ${r.fe} ly ${r.ly || ''}: ${fmt(r.pts)}`);
  for (const a of S.slabs) if (close(a.bb)) console.log(`slab id ${a.id}: ${fmt(a.rings[0])}`);
  for (const r of t.roads) if (!r.tn && !(r.ov && (r.br || r.ly > 0)) && close(r.bb) && args.includes('--roads')) console.log(`road ${r.k} "${r.n || ''}" id ${r.id} w ${r.w} br ${r.br || 0} ly ${r.ly || 0}: ${fmt(r.pts)}`);
  process.exit(0);
}

const CAR_KINDS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'raceway', 'busway', 'road', 'construction']);
const STEP = 0.25;
const POST = 25; // metres travelled on past the end of the structure
const ENTRY = 3; // must be on the structure this far in

// Move a circle along a world polyline the way the game does. check(s, level) is called after every step
// with the distance travelled; s0..s1 is the stretch where being pushed aside or stopped counts.
// The mover heads along each leg, easing back towards the line: a wall may hold it off the line itself.
function follow(line, st, rad, s0, s1, check) {
  const pos = { x: line[0], y: line[1] };
  let s = 0;
  let maxDev = 0;
  let stuck = false;
  let prev = st.level;
  const levels = [];
  for (let i = 2; i < line.length && !stuck; i += 2) {
    const ax = line[i - 2];
    const ay = line[i - 1];
    const seg = Math.hypot(line[i] - ax, line[i + 1] - ay);
    if (seg < 1e-6) continue;
    const ux = (line[i] - ax) / seg;
    const uy = (line[i + 1] - ay) / seg;
    let still = 0;
    let reach = -Infinity;
    for (let guard = (seg / STEP) * 6 + 400; guard > 0; guard--) {
      const at = (pos.x - ax) * ux + (pos.y - ay) * uy;
      if (at >= seg) break;
      // towards the line, at most as hard as forwards
      let cx = ax + ux * at - pos.x;
      let cy = ay + uy * at - pos.y;
      const off = Math.hypot(cx, cy);
      if (off > 1) {
        cx /= off;
        cy /= off;
      }
      let dx = ux + cx * 0.7;
      let dy = uy + cy * 0.7;
      const d = Math.hypot(dx, dy);
      dx /= d;
      dy /= d;
      pos.x += dx * STEP;
      pos.y += dy * STEP;
      data.updateLevel(st, pos.x, pos.y, dx, dy);
      if (st.level) data.constrainLevel(st, pos, rad);
      const now0 = (pos.x - ax) * ux + (pos.y - ay) * uy;
      const u = Math.max(0, Math.min(seg, now0));
      const now = s + u;
      if (st.level !== prev) {
        levels.push(`${prev}>${st.level}@${(now - s0).toFixed(1)}`);
        prev = st.level;
      }
      const inside = now >= s0 && now <= s1;
      if (st.level && inside) maxDev = Math.max(maxDev, Math.hypot(pos.x - ax - ux * u, pos.y - ay - uy * u));
      check(now, st.level, pos);
      if (now0 > reach + 0.01) {
        reach = now0;
        still = 0;
      } else if (++still > 60) {
        stuck = inside;
        break;
      }
    }
    s += seg;
  }
  return { maxDev, stuck, levels };
}

const world = (t, pts) => {
  const o = new Array(pts.length);
  for (let i = 0; i < pts.length; i += 2) {
    o[i] = pts[i] + t.ox;
    o[i + 1] = pts[i + 1] + t.oy;
  }
  return o;
};
const lengthOf = (l) => {
  let s = 0;
  for (let i = 2; i < l.length; i += 2) s += Math.hypot(l[i] - l[i - 2], l[i + 1] - l[i - 1]);
  return s;
};
const reversed = (l) => {
  const o = [];
  for (let i = l.length - 2; i >= 0; i -= 2) o.push(l[i], l[i + 1]);
  return o;
};
// the part of a polyline between distances d0 and d1
function slice(l, d0, d1) {
  const o = [];
  let acc = 0;
  for (let i = 2; i < l.length; i += 2) {
    const seg = Math.hypot(l[i] - l[i - 2], l[i + 1] - l[i - 1]);
    if (seg > 1e-6 && acc + seg > d0 && acc < d1) {
      const u0 = Math.max(0, (d0 - acc) / seg);
      const u1 = Math.min(1, (d1 - acc) / seg);
      if (!o.length) o.push(l[i - 2] + (l[i] - l[i - 2]) * u0, l[i - 1] + (l[i + 1] - l[i - 1]) * u0);
      o.push(l[i - 2] + (l[i] - l[i - 2]) * u1, l[i - 1] + (l[i + 1] - l[i - 1]) * u1);
    }
    acc += seg;
  }
  return o;
}
// interior crossings of polyline a by polyline b: distances along b
function crossings(a, b) {
  const out = [];
  let accB = 0;
  for (let j = 2; j < b.length; j += 2) {
    const cx = b[j - 2];
    const cy = b[j - 1];
    const dx = b[j] - cx;
    const dy = b[j + 1] - cy;
    for (let i = 2; i < a.length; i += 2) {
      const ax = a[i - 2];
      const ay = a[i - 1];
      const ex = a[i] - ax;
      const ey = a[i + 1] - ay;
      const den = ex * dy - ey * dx;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((cx - ax) * dy - (cy - ay) * dx) / den;
      const u = ((cx - ax) * ey - (cy - ay) * ex) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      const px = ax + ex * t;
      const py = ay + ey * t;
      // meeting within a metre of an end point is a junction, not a crossing
      if (Math.hypot(px - a[0], py - a[1]) < 1 || Math.hypot(px - a[a.length - 2], py - a[a.length - 1]) < 1) continue;
      if (Math.hypot(px - b[0], py - b[1]) < 1 || Math.hypot(px - b[b.length - 2], py - b[b.length - 1]) < 1) continue;
      out.push(accB + Math.hypot(dx, dy) * u);
    }
    accB += Math.hypot(dx, dy);
  }
  return out;
}
const bbTouch = (a, b, m) => !(a[2] + m < b[0] || a[0] - m > b[2] || a[3] + m < b[1] || a[1] - m > b[3]);

const fails = [];
const count = { bridges: 0, tunnels: 0, under: 0, over: 0, slabs: 0, stacked: 0, longer: 0, skipped: 0, lanes: 0, joints: 0 };
const fail = (test, type, r, w, res, extra) => {
  fails.push({ test, type, kind: r.k, name: r.n || '', id: r.id, x: Math.round(w[0]), y: Math.round(w[1]), len: Math.round(lengthOf(w)), w: r.w, fe: r.fe, dev: +res.maxDev.toFixed(2), levels: res.levels.join(' '), ...extra });
};

// The street that leads to an end of a structure: up to `max` metres of the road joined to it there,
// ending at that point, or null. (hx, hy) is the direction of travel onto the structure.
function leadIn(t, r, x, y, hx, hy, max) {
  let best = null;
  let bestDot = 0.3;
  for (const o of t.roads) {
    if (o === r || o.tn === 1 || o.fw === 'x') continue;
    const p = o.pts;
    for (let i = 0; i < p.length; i += 2) {
      if (Math.hypot(p[i] + t.ox - x, p[i + 1] + t.oy - y) > 0.3) continue;
      // walk away from the joint in both directions along o
      for (const step of [-2, 2]) {
        const line = [x, y];
        let len = 0;
        for (let j = i + step; j >= 0 && j < p.length && len < max; j += step) {
          const ax = line[line.length - 2];
          const ay = line[line.length - 1];
          let bx = p[j] + t.ox;
          let by = p[j + 1] + t.oy;
          const seg = Math.hypot(bx - ax, by - ay);
          if (seg < 1e-6) continue;
          if (len + seg > max) {
            const u = (max - len) / seg;
            bx = ax + (bx - ax) * u;
            by = ay + (by - ay) * u;
          }
          line.push(bx, by);
          len += Math.min(seg, max - len);
        }
        if (len < 6) continue;
        // direction of arrival over the last few metres
        const back = slice(line, 0, 5);
        const n = back.length;
        const dx = x - back[n - 2];
        const dy = y - back[n - 1];
        const dot = (dx * hx + dy * hy) / (Math.hypot(dx, dy) || 1);
        if (dot > bestDot) {
          bestDot = dot;
          best = reversed(line);
        }
      }
    }
  }
  return best;
}

// Travel a bridge (lvl 1) or tunnel (lvl -1) from end to end. The run-up is the real street that leads to
// it (straight on for 12 m where none is joined to it), or with close = true just the last 3 m.
function along(t, r, w, lvl, dir, close, side = 0) {
  const fe = dir > 0 ? r.fe : ((r.fe & 1) << 1) | ((r.fe & 2) >> 1);
  let line = dir > 0 ? w.slice() : reversed(w);
  const L = lengthOf(line);
  if (L < 1) return;
  const car = CAR_KINDS.has(r.k);
  const st = { level: 0, id: 0, car };
  const off = r.w / 2 - (car ? 1 : 0.3) - 0.25;
  if (side && off < 0.4) return;
  const slack = side ? 4 : 0; // an edge line is a little longer or shorter than the middle one on a bend
  let s0 = 0;
  if (fe & 1) {
    const dx = line[2] - line[0];
    const dy = line[3] - line[1];
    const d = Math.hypot(dx, dy) || 1;
    let street = close ? null : leadIn(t, r, line[0], line[1], dx / d, dy / d, 120);
    if (street) {
      // 40 m of it, or more where that would still start on (or under) a deck
      const all = lengthOf(street);
      const probe = { level: 0 };
      for (let run = 40; ; run += 10) {
        const part = slice(street, Math.max(0, all - run), all);
        data.snapLevel(probe, part[0], part[1]);
        if (!probe.level || run >= all) {
          street = part;
          break;
        }
      }
      s0 = lengthOf(street);
      line = street.concat(line.slice(2));
    } else {
      s0 = close ? 3 : 12;
      line.unshift(line[0] - (dx / d) * s0, line[1] - (dy / d) * s0);
    }
    if (close && lvl > 0) {
      // three metres out is still under the deck where the slab starts before the road does: nothing to test
      const probe = { level: 0 };
      data.snapLevel(probe, line[0], line[1]);
      if (probe.level) return;
    }
  } else if (close) return; // nothing new to learn from a second run
  else if (lvl > 0) data.snapLevel(st, line[0], line[1]);
  else {
    st.level = -1;
    st.id = r.id;
  }
  if (fe & 2) {
    const n = line.length;
    const dx = line[n - 2] - line[n - 4];
    const dy = line[n - 1] - line[n - 3];
    const d = Math.hypot(dx, dy) || 1;
    line.push(line[n - 2] + (dx / d) * POST, line[n - 1] + (dy / d) * POST);
  }
  if (side) line = Array.from(offsetLine(line, side * off));
  let entered = false;
  let dropped = null;
  let left = false;
  let early = false;
  const last = { x: 0, y: 0 };
  const res = follow(line, st, car ? 1 : 0.3, s0, s0 + L, (s, level, pos) => {
    last.x = pos.x;
    last.y = pos.y;
    if (s < s0 - 4 && level !== 0) early = true;
    if (s >= s0 + (fe & 1 ? ENTRY : 0.5) + slack && s <= s0 + L - 0.5 - slack) {
      if (level === lvl) entered = true;
      else if (!dropped) dropped = { at: +(s - s0).toFixed(1), got: level, px: +pos.x.toFixed(1), py: +pos.y.toFixed(1) };
    }
    if (s > s0 + L - 0.5 - slack && level === 0) left = true;
  });
  if (early) {
    count.skipped++; // the run-up went through some other bridge or tunnel first: says nothing about this one
    return;
  }
  // still up (or down) after the last metre: fine if the deck or the tunnel simply goes on, wrong if it hangs in the air
  if (fe & 2 && !left) {
    const tl = data.hiAt(last.x, last.y, false);
    const Sl = tl && data.structures(tl);
    if (Sl && (lvl > 0 ? data.onDeck(Sl, last.x - tl.ox, last.y - tl.oy) : (data.nearestStructure(Sl.tn, last.x - tl.ox, last.y - tl.oy, car) || { gap: 9 }).gap <= 0.4)) {
      count.longer++;
      left = true;
    }
  }
  const what = lvl > 0 ? 'bridge' : 'tunnel';
  const extra = { dir, close, side, ...dropped };
  if (dropped) fail(what, entered ? 'drops off part-way' : fe & 1 ? 'cannot be entered from the street' : 'start not recognised', r, w, res, extra);
  else if (res.stuck) fail(what, 'gets stuck', r, w, res, extra);
  else if (fe & 2 && !left) fail(what, 'does not let go after the end', r, w, res, extra);
  else if (!side && res.maxDev > 0.5) fail(what, 'pushed off its own line', r, w, res, extra);
}

// A mover that is already on the structure (as after driving onto it).
function aboard(r, lvl, car, x, y) {
  const st = { level: 0, id: 0, car };
  if (lvl > 0) {
    data.snapLevel(st, x, y);
    if (st.level) st.ly = r.ly > 0 ? r.ly : 1;
  } else {
    st.level = -1;
    st.id = r.id;
    st.ly = r.ly < 0 ? r.ly : -1;
  }
  return st;
}
const where = (s, level, pos) => ({ at: +s.toFixed(1), got: level, px: +pos.x.toFixed(1), py: +pos.y.toFixed(1) });

// The wall lanes: travel the structure a little inside each of its edges. Nothing may push or drop a mover there.
function lanes(r, w, lvl) {
  const L = lengthOf(w);
  const car = CAR_KINDS.has(r.k);
  const rad = car ? 1 : 0.3;
  const off = r.w / 2 - rad - 0.25;
  if (L < 8 || off < 0.4) return;
  const what = lvl > 0 ? 'bridge' : 'tunnel';
  const mid = slice(w, 1.5, L - 1.5);
  for (const side of [-1, 1]) {
    const line = Array.from(offsetLine(mid, side * off));
    const st = aboard(r, lvl, car, line[0], line[1]);
    count.lanes++;
    if (st.level !== lvl) {
      fail(what, 'outer lane is not part of it', r, w, { maxDev: 0, levels: [] }, { side, at: 0, got: st.level, px: +line[0].toFixed(1), py: +line[1].toFixed(1) });
      continue;
    }
    let bad = null;
    const res = follow(line, st, rad, 0, 1e9, (s, level, pos) => {
      if (level !== lvl && !bad) bad = where(s, level, pos);
    });
    if (bad) fail(what, 'drops out in its own outer lane', r, w, res, { side, ...bad });
    else if (res.stuck) fail(what, 'gets stuck in its own outer lane', r, w, res, { side });
    else if (res.maxDev > 0.4) fail(what, 'pushed about in its own outer lane', r, w, res, { side });
  }
}

// Where one piece of a bridge or tunnel runs on into the next: drive across the joint in the middle and
// along both walls. The level has to hold, also where the next piece is narrower or carries another layer tag.
function joints(t, r, w, lvl, list) {
  const car = CAR_KINDS.has(r.k);
  const rad = car ? 1 : 0.3;
  const L = lengthOf(w);
  const off = Math.max(0, r.w / 2 - rad - 0.25);
  const what = lvl > 0 ? 'bridge' : 'tunnel';
  for (const end of [0, 1]) {
    if (r.fe & (end ? 2 : 1)) continue; // an open end: along() covers it
    const jx = end ? w[w.length - 2] : w[0];
    const jy = end ? w[w.length - 1] : w[1];
    const lead = end ? slice(w, Math.max(0, L - 40), L) : reversed(slice(w, 0, Math.min(40, L)));
    const n = lead.length;
    const hx = lead[n - 2] - lead[n - 4];
    const hy = lead[n - 1] - lead[n - 3];
    for (const c of list) {
      if (c === r || c.rail || (car && !CAR_KINDS.has(c.k))) continue;
      if (!bbTouch(c.bb, r.bb, 2)) continue;
      const cw = world(t, c.pts);
      for (let i = 0; i < cw.length; i += 2) {
        if (Math.hypot(cw[i] - jx, cw[i + 1] - jy) > 1) continue;
        for (const dir of [1, -1]) {
          const part = dir > 0 ? cw.slice(i) : reversed(cw.slice(0, i + 2));
          const pl = lengthOf(part);
          if (part.length < 4 || pl < 5) continue;
          if (hx * (part[2] - part[0]) + hy * (part[3] - part[1]) <= 0) continue; // doubles back: not the way on
          const line0 = lead.concat(slice(part, 0, Math.min(40, pl - 1.5)).slice(2));
          const total = lengthOf(line0);
          for (const side of off > 0.4 ? [0, 1, -1] : [0]) {
            const line = side ? Array.from(offsetLine(line0, side * off)) : line0;
            const st = aboard(r, lvl, car, line[0], line[1]);
            if (st.level !== lvl) continue;
            count.joints++;
            let bad = null;
            const res = follow(line, st, rad, 0, 1e9, (s, level, pos) => {
              if (level !== lvl && s < total - 2.5 && !bad) bad = where(s, level, pos);
            });
            const extra = { side, structure: `into ${c.k} ${c.n || ''} ${c.id} (w ${c.w}, layer ${c.ly || ''})`.replace('  ', ' ') };
            if (bad) fail(what, 'pops out where two pieces join', r, w, res, { ...bad, ...extra });
            else if (res.stuck) fail(what, 'gets stuck where two pieces join', r, w, res, extra);
          }
        }
      }
    }
  }
}

// Follow a ground-level way where it crosses a structure: it has to stay on the ground.
function cross(r, w, other, ow, test) {
  const wrong = test === 'under' ? 1 : -1;
  const whole = lengthOf(ow);
  for (const c of crossings(w, ow)) {
    // the first and last metres of a way are its junctions: joining a tunnel or a bridge there is right
    const line = slice(ow, Math.max(c - 25, 6), Math.min(c + 25, whole - 6));
    if (line.length < 4 || lengthOf(line) < 4) continue;
    count[test]++;
    for (const dir of [1, -1]) {
      const car = CAR_KINDS.has(other.k);
      const st = { level: 0, id: 0, car };
      const path = dir > 0 ? line : reversed(line);
      if (test === 'over') data.snapLevel(st, path[0], path[1]); // a way above a tunnel may itself be a bridge
      let bad = null;
      const res = follow(path, st, car ? 1 : 0.3, 0, 0, (s, level, pos) => {
        if (level === wrong && !bad) bad = { at: +s.toFixed(1), got: level, px: +pos.x.toFixed(1), py: +pos.y.toFixed(1) };
      });
      if (bad) fail(test, test === 'under' ? 'ground way lifted onto the bridge' : 'ground way pulled into the tunnel', other, ow, res, { dir, ...bad, structure: `${r.k} ${r.n || ''} ${r.id}`.trim() });
    }
  }
}

const layerOf = (r) => r.ly || (r.br ? 1 : 0);
for (const e of data.tiles.values()) {
  const t = e.data;
  const S = data.structures(t);
  const owns = (pts) => pts[0] >= 0 && pts[0] < t.size && pts[1] >= 0 && pts[1] < t.size;
  for (const a of S.slabs) if (owns(a.rings[0])) count.slabs++;
  for (const r of S.br) {
    if (r.rail || !owns(r.pts)) continue; // nobody is expected to travel the rails
    const w = world(t, r.pts);
    count.bridges++;
    for (const close of [false, true]) {
      along(t, r, w, 1, 1, close);
      if (!(r.ow && CAR_KINDS.has(r.k))) along(t, r, w, 1, -1, close);
    }
    for (const side of [-1, 1]) {
      along(t, r, w, 1, 1, false, side);
      along(t, r, w, 1, -1, false, side);
    }
    lanes(r, w, 1);
    joints(t, r, w, 1, S.br);
    for (const o of t.roads) {
      if (o === r || o.fw === 'x' || o.tn === 1 || !bbTouch(o.bb, r.bb, 1)) continue;
      if (layerOf(o) >= (r.ly || 1)) continue;
      if (o.ov && (o.br || o.ly > 0)) {
        if (crossings(w, world(t, o.pts)).length) count.stacked++;
        continue;
      }
      cross(r, w, o, world(t, o.pts), 'under');
    }
  }
  for (const r of S.tn) {
    if (!owns(r.pts)) continue;
    const w = world(t, r.pts);
    count.tunnels++;
    for (const close of [false, true]) {
      along(t, r, w, -1, 1, close);
      if (!(r.ow && CAR_KINDS.has(r.k))) along(t, r, w, -1, -1, close);
    }
    for (const side of [-1, 1]) {
      along(t, r, w, -1, 1, false, side);
      along(t, r, w, -1, -1, false, side);
    }
    lanes(r, w, -1);
    joints(t, r, w, -1, S.tn);
    for (const o of t.roads) {
      if (o === r || o.fw === 'x' || o.tn === 1 || o.ly < 0 || !bbTouch(o.bb, r.bb, 1)) continue;
      cross(r, w, o, world(t, o.pts), 'over');
    }
  }
}

console.log(`checked ${count.bridges} bridge ways, ${count.tunnels} tunnel ways, ${count.lanes} wall lanes, ${count.joints} runs across joints, ${count.under} crossings under bridges, ${count.over} crossings over tunnels (${count.slabs} bridge slabs, ${count.stacked} bridge-over-bridge crossings; ${count.longer} runs ended on a deck or in a tunnel that goes on, ${count.skipped} skipped because the street leading there runs through another one)`);
const groups = new Map();
for (const f of fails) {
  const key = f.test + ': ' + f.type;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(f);
}
if (!fails.length) console.log('all of them behave like the road that leads to them');
for (const [key, list] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`\n${key} -- ${list.length}`);
  for (const f of list.slice(0, LIST)) {
    const where = f.at === undefined ? '' : ` level ${f.got} at ${f.at} m (${f.px},${f.py})`;
    console.log(`  ${f.kind} ${f.name ? '"' + f.name + '" ' : ''}id ${f.id} from ${f.x},${f.y} len ${f.len} w ${f.w} fe ${f.fe}${f.dir < 0 ? ' reversed' : ''}${f.close ? ' from 3 m' : ''}${f.side ? (f.side > 0 ? ' right wall' : ' left wall') : ''}:${where} dev ${f.dev} [${f.levels}]${f.structure ? ' <- ' + f.structure : ''}`);
  }
  if (list.length > LIST) console.log(`  ... and ${list.length - LIST} more`);
}
if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(fails, null, 1));
process.exitCode = fails.length ? 1 : 0;
