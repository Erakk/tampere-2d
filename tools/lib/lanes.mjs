// The lane plan: one pass over all car roads so that lanes and widths make sense along each road.
//
//  1. Lane counts. A one-way piece with no lanes tag takes them from the tagged pieces of the same road
//     around it, or -- where a two-way street splits round an island -- half of that street's.
//  2. Through lanes. A short stretch with more lanes than the road before and after it is the same road
//     with turn lanes beside it. Its through lanes (ln, w) stay those of the road, so lane lines and
//     traffic carry straight on, and the extra lanes become pockets (pk) on the side the turn:lanes
//     tags put them.
//  3. Shape. Pockets are extra strips of roadway (ax) alongside the road, tapered where they begin or
//     end in mid-block. Where the roadway itself changes width between two pieces, wedges beside the
//     narrower piece take it there gradually instead of in a step.
//
// Bridges and tunnels keep all their lanes in one roadway: their decks and tubes are built from it.
import { CAR_CLASSES, laneWidth, roadWidth, defaultLanes, widthTagOk } from './classify.mjs';

export const POCKET_MAX = 220; // a widening no longer than this (m) is a pocket beside the through lanes
const FILL_REACH = 400; // how far along a road a lanes tag is looked for
const OVERLAP = 0.3; // a strip lies this far over what it is laid against
export const AUX_ID = 9e12; // ids of the strips start here (far above any OpenStreetMap way id)
const RIGHT_BY_DEFAULT = new Set(['motorway', 'trunk', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);

const r1 = (v) => Math.round(v * 10) / 10;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function cumulative(g) {
  const c = new Float64Array(g.length / 2);
  for (let i = 2; i < g.length; i += 2) c[i / 2] = c[i / 2 - 1] + Math.hypot(g[i] - g[i - 2], g[i + 1] - g[i - 1]);
  return c;
}
function pointAt(g, cum, d) {
  const n = cum.length;
  let i = 1;
  while (i < n - 1 && cum[i] < d) i++;
  const seg = cum[i] - cum[i - 1];
  const u = seg > 1e-9 ? clamp((d - cum[i - 1]) / seg, 0, 1) : 0;
  return [g[i * 2 - 2] + (g[i * 2] - g[i * 2 - 2]) * u, g[i * 2 - 1] + (g[i * 2 + 1] - g[i * 2 - 1]) * u];
}
// The stretch s0..s1 of a line, with its own vertices and extra ones at the given distances.
function cut(g, cum, s0, s1, breaks) {
  const at = [s0, s1];
  for (const c of cum) if (c > s0 + 0.05 && c < s1 - 0.05) at.push(c);
  for (const b of breaks) if (b > s0 + 0.05 && b < s1 - 0.05) at.push(b);
  at.sort((a, b) => a - b);
  const s = [at[0]];
  for (const v of at) if (v - s[s.length - 1] > 0.05) s.push(v);
  const p = [];
  for (const d of s) {
    const q = pointAt(g, cum, d);
    p.push(q[0], q[1]);
  }
  return { p, s };
}
// A line moved sideways by off(distance along it); positive is to the right of its direction.
function offsetVar(p, s, off) {
  const n = p.length / 2;
  const o = new Array(p.length);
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
    if (i === 0) {
      ax = bx;
      ay = by;
    }
    if (i === n - 1) {
      bx = ax;
      by = ay;
    }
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
    const d = off(s[i]) / Math.max(0.5, nx * -by + ny * bx);
    o[i * 2] = r1(p[i * 2] + nx * d);
    o[i * 2 + 1] = r1(p[i * 2 + 1] + ny * d);
  }
  return o;
}
function bboxOf(g) {
  const bb = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.length; i += 2) {
    if (g[i] < bb[0]) bb[0] = g[i];
    if (g[i] > bb[2]) bb[2] = g[i];
    if (g[i + 1] < bb[1]) bb[1] = g[i + 1];
    if (g[i + 1] > bb[3]) bb[3] = g[i + 1];
  }
  return bb;
}

const LEFTISH = /^(left|slight_left|sharp_left|reverse|merge_to_right)$/;
const RIGHTISH = /^(right|slight_right|sharp_right|merge_to_left)$/;
// How many lanes at the left and at the right edge are for turning only (turn:lanes reads left to right).
function turnSides(str) {
  if (!str) return null;
  const lanes = String(str).split('|');
  const only = (s, re) => s !== '' && s.split(';').every((x) => re.test(x.trim()));
  let L = 0;
  while (L < lanes.length && only(lanes[L], LEFTISH)) L++;
  let R = 0;
  while (R < lanes.length - L && only(lanes[lanes.length - 1 - R], RIGHTISH)) R++;
  return { L, R };
}

export function planLanes(roads, vkey) {
  const car = roads.filter((r) => CAR_CLASSES.has(r.k) && r.fw !== 'x' && r.g.length >= 4);
  const P = new Map(); // road -> its plan
  const ends = new Map(); // vertex -> [{ r, e }] ways that end there (e: 0 start, 1 end)
  const uses = new Map(); // vertex -> how many times car ways use it
  const endKey = (r, e) => (e ? vkey(r.g[r.g.length - 2], r.g[r.g.length - 1]) : vkey(r.g[0], r.g[1]));
  for (const r of car) {
    const g = r.g;
    const cum = cumulative(g);
    const p = { cum, len: cum[cum.length - 1], closed: endKey(r, 0) === endKey(r, 1), struct: !!(r.tn || r.br || r.ly > 0), tagged: r.ln || 0, n: r.ln || 0, T: 0, pl: 0, pr: 0, nb: [null, null] };
    P.set(r, p);
    for (let i = 0; i < g.length; i += 2) {
      const k = vkey(g[i], g[i + 1]);
      uses.set(k, (uses.get(k) || 0) + 1);
    }
    if (p.closed) continue;
    for (const e of [0, 1]) {
      const k = endKey(r, e);
      const l = ends.get(k);
      if (l) l.push({ r, e });
      else ends.set(k, [{ r, e }]);
    }
  }

  // ---- which way carries a road on beyond each of its ends
  // unit vector pointing out of r through its end e
  const outDir = (r, e) => {
    const g = r.g;
    const n = g.length;
    let x = 0;
    let y = 0;
    if (e) {
      for (let i = n - 2; i >= 2; i -= 2) {
        x = g[i] - g[i - 2];
        y = g[i + 1] - g[i - 1];
        if (Math.hypot(x, y) > 0.05) break;
      }
    } else {
      for (let i = 2; i < n; i += 2) {
        x = g[i - 2] - g[i];
        y = g[i - 1] - g[i + 1];
        if (Math.hypot(x, y) > 0.05) break;
      }
    }
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  };
  // does traffic on a one-way road leave it through end e?
  const flowsOut = (r, e) => (r.ow === -1 ? e === 0 : e === 1);
  const sameRoad = (a, b) => !!a.ow === !!b.ow && !!a.rb === !!b.rb && (a.n ? a.n === b.n : !b.n && a.k === b.k);
  const rawNb = (r, e) => {
    if (P.get(r).closed) return null;
    const key = endKey(r, e);
    const cands = ends.get(key).filter((x) => x.r !== r);
    if (!cands.length) return null;
    const plain = cands.length === 1 && uses.get(key) === 2; // just the two of them: no side street
    let pick = null;
    const d = outDir(r, e);
    const turn = (c) => {
      const q = outDir(c.r, c.e);
      return -(d[0] * q[0] + d[1] * q[1]); // 1: straight on
    };
    if (plain) pick = cands[0];
    else {
      let best = 0.7;
      for (const c of cands) {
        if (!sameRoad(r, c.r)) continue;
        const cos = turn(c);
        if (cos > best) {
          best = cos;
          pick = c;
        }
      }
    }
    if (!pick) return null;
    const o = pick.r;
    let cmp = !!r.ow === !!o.ow && !!r.rb === !!o.rb; // can their lane counts be compared?
    if (cmp && r.ow) cmp = flowsOut(r, e) !== flowsOut(o, pick.e);
    // straight: the two pieces run on in one line, so a strip beside one can lead into the other
    return { r: o, e: pick.e, plain, cmp, straight: turn(pick) > 0.85 };
  };
  for (const r of car) {
    for (const e of [0, 1]) {
      const nb = rawNb(r, e);
      if (!nb) continue;
      if (!nb.plain) {
        const back = rawNb(nb.r, nb.e);
        if (!back || back.r !== r) continue; // each must be the other's continuation
      }
      P.get(r).nb[e] = nb;
    }
  }

  // Does a slip road leave or join at end e of r -- another way at a shallow angle beside the one that
  // carries r on? Returns null, or { side, r, e }: the side it is on in r's own direction (1 right,
  // -1 left, 0 unclear), the slip road and which of its ends is here.
  const forkAt = (r, e) => {
    const p = P.get(r);
    if (p.closed) return null;
    const d = outDir(r, e);
    const nb = p.nb[e];
    const shallow = [];
    for (const c of ends.get(endKey(r, e))) {
      if (c.r === r) continue;
      const q = outDir(c.r, c.e);
      const cos = -(d[0] * q[0] + d[1] * q[1]);
      if (cos > 0.8) shallow.push({ r: c.r, e: c.e, cross: -(d[0] * q[1] - d[1] * q[0]) });
    }
    const cont = nb ? shallow.find((x) => x.r === nb.r) : null;
    const others = shallow.filter((x) => x !== cont);
    if (!others.length || (!nb && others.length < 2)) return null;
    if (!cont || others.length > 1) return { side: 0 };
    // right of the way we leave through end 1 is right of r; seen out of its start it is the other way round
    return { side: Math.sign(others[0].cross - cont.cross) * (e ? 1 : -1), r: others[0].r, e: others[0].e };
  };

  // ---- 1. lane counts
  const stats = { filled: 0, split: 0, pockets: 0, pocketLanes: 0, strips: 0, wedges: 0, widthTags: 0, ramps: 0 };
  // the nearest lanes tag along the road beyond end e of r
  const seek = (r, e) => {
    let cur = r;
    let ce = e;
    let dist = 0;
    for (let guard = 0; guard < 60; guard++) {
      const nb = P.get(cur).nb[ce];
      if (!nb || !nb.cmp) return { end: true, r: cur, e: ce };
      if (P.get(nb.r).tagged) return { n: P.get(nb.r).tagged };
      dist += P.get(nb.r).len;
      if (dist > FILL_REACH || nb.r === r) return {};
      cur = nb.r;
      ce = 1 - nb.e;
    }
    return {};
  };
  for (const r of car) {
    const p = P.get(r);
    if (p.tagged) continue;
    p.n = defaultLanes(r.k, r.ow);
    if (!r.ow || r.rb || r.k === 'service') continue;
    const a = seek(r, 0);
    const b = seek(r, 1);
    const found = [a.n, b.n].filter(Boolean);
    if (found.length) {
      p.n = Math.min(...found);
      stats.filled++;
      continue;
    }
    // one half of a street that has split in two: half of the street's lanes
    let half = 0;
    for (const s of [a, b]) {
      if (!s.end || !r.n) continue;
      for (const x of ends.get(endKey(s.r, s.e)) || []) {
        if (x.r.ow || x.r.n !== r.n) continue;
        const h = Math.max(1, Math.floor((P.get(x.r).tagged || 2) / 2));
        half = half ? Math.min(half, h) : h;
      }
    }
    if (half) {
      p.n = half;
      stats.split++;
    }
  }

  // ---- 2. through lanes and pockets
  // the first piece with fewer lanes than r along the road beyond its end e
  const lower = (r, e) => {
    const n = P.get(r).n;
    let cur = r;
    let ce = e;
    let dist = 0;
    for (let guard = 0; guard < 60; guard++) {
      const nb = P.get(cur).nb[ce];
      if (!nb || !nb.cmp) return { end: true, dist };
      const q = P.get(nb.r);
      if (q.n < n) return { low: nb.r, dist };
      if (q.struct) return { struct: true };
      dist += q.len;
      if (dist > POCKET_MAX || nb.r === r) return { far: true };
      cur = nb.r;
      ce = 1 - nb.e;
    }
    return { far: true };
  };
  const order = car.slice().sort((a, b) => P.get(a).n - P.get(b).n);
  for (const r of order) {
    const p = P.get(r);
    p.T = p.n;
    if (p.struct || p.closed || r.rb || p.n < 2) continue;
    const a = lower(r, 0);
    const b = lower(r, 1);
    if (a.struct || b.struct || a.far || b.far || (!a.low && !b.low)) continue;
    if (p.len + a.dist + b.dist > POCKET_MAX) continue;
    const base = Math.max(a.low ? P.get(a.low).T : 0, b.low ? P.get(b.low).T : 0);
    if (base >= 1 && base < p.n) p.T = base;
  }
  const isJunction = (r, e) => uses.get(endKey(r, e)) > 2;
  for (const r of car) {
    const p = P.get(r);
    const extra = p.n - p.T;
    if (extra <= 0) continue;
    const tg = r.tg || {};
    let pl = 0;
    let pr = 0;
    if (r.ow) {
      const ts = turnSides(tg.tl);
      if (ts && (ts.L || ts.R)) {
        pl = Math.min(extra, ts.L);
        pr = Math.min(extra - pl, ts.R);
        if (ts.L >= ts.R) pl += extra - pl - pr;
        else pr += extra - pl - pr;
      } else {
        // nothing says which side: the side a slip road leaves or joins on, else what is usual for the road
        const fork = (forkAt(r, 1) || {}).side || (forkAt(r, 0) || {}).side; // a side of the line
        // as seen in the direction of travel; -1 by default: a turn lane next to the oncoming carriageway
        const side = fork ? fork * (r.ow === -1 ? -1 : 1) : RIGHT_BY_DEFAULT.has(r.k) ? 1 : -1;
        if (side > 0) pr = extra;
        else pl = extra;
      }
      if (r.ow === -1) [pl, pr] = [pr, pl]; // sides were those of the direction of travel, which runs against the line
    } else {
      const tf = Math.ceil(p.T / 2);
      const tb = p.T - tf;
      if (tg.f || tg.b) {
        const f = tg.f || Math.max(0, p.n - tg.b);
        const b = tg.b || Math.max(0, p.n - tg.f);
        pr = clamp(f - tf, 0, extra);
        pl = clamp(b - tb, 0, extra - pr);
        pr += extra - pl - pr;
      } else {
        // not said which way the extra lane runs: it serves the traffic coming up to a junction
        const j0 = isJunction(r, 0);
        const j1 = isJunction(r, 1);
        if (j1 && !j0) pr = extra;
        else if (j0 && !j1) pl = extra;
        else {
          pr = Math.ceil(extra / 2);
          pl = extra - pr;
        }
      }
    }
    p.pl = pl;
    p.pr = pr;
    stats.pockets++;
    stats.pocketLanes += extra;
  }

  // ---- lanes and widths as the map will have them
  for (const r of car) {
    const p = P.get(r);
    const model = roadWidth(r.k, p.T, r.ow, r.sv);
    const wd = r.tg && r.tg.wd;
    const own = p.pl + p.pr === 0 && widthTagOk(wd, model, p.tagged);
    if (own) stats.widthTags++;
    r.w = r1(own ? wd : model);
    if (p.T === (r.ow ? 1 : 2)) delete r.ln;
    else r.ln = p.T;
    if (p.pl + p.pr) {
      const lw = laneWidth(r.k);
      r.pk = [p.pl, p.pr, lw];
      r.wf = r1(r.w + (p.pl + p.pr) * lw); // everything, pockets included
      r.cs = r1(((p.pr - p.pl) * lw) / 2); // how far the middle of all that lies to the right of the line
    }
  }

  // ---- 3. shape: pocket strips and wedges
  const aux = [];
  const strip = (r, g, w, ax) => {
    if (g.length < 4) return;
    aux.push({ id: AUX_ID + aux.length, k: r.k, g, bb: bboxOf(g), w: r1(w), ax, sf: r.sf, sv: r.sv, ac: r.ac, of: r.id });
  };
  for (const r of car) {
    const p = P.get(r);
    if (!(p.pl + p.pr)) continue;
    const lw = r.pk[2];
    const sw = lw + OVERLAP;
    for (const side of [-1, 1]) {
      const count = side < 0 ? p.pl : p.pr;
      if (!count) continue;
      // how many of these lanes the road already has where it arrives at each end
      const there = [0, 0];
      const plain = [false, false];
      const forks = [forkAt(r, 0), forkAt(r, 1)];
      for (const e of [0, 1]) {
        const nb = p.nb[e];
        plain[e] = !!nb && nb.plain && nb.straight;
        if (!nb) continue;
        const q = P.get(nb.r);
        if (!nb.cmp || q.T !== p.T) continue;
        const aligned = (e === 1) === (nb.e === 0);
        there[e] = (aligned ? side : -side) < 0 ? q.pl : q.pr;
      }
      for (let j = 0; j < count; j++) {
        const full = side * (r.w / 2 + j * lw + lw / 2 - OVERLAP / 2);
        // a lane that starts or ends in mid-block grows out of the roadway beside it
        const taper = [0, 0];
        const tuck = [full, full];
        for (const e of [0, 1]) {
          if (there[e] > j || !plain[e]) continue;
          tuck[e] = side * (r.w / 2 + there[e] * lw - sw / 2);
          taper[e] = clamp(Math.abs(full - tuck[e]) * 6, 8, 25);
        }
        const both = taper[0] > 0 && taper[1] > 0;
        for (const e of [0, 1]) taper[e] = Math.min(taper[e], p.len * (both ? 0.45 : 0.8));
        const { p: pts, s } = cut(r.g, p.cum, 0, p.len, [taper[0], p.len - taper[1]]);
        const off = (d) => {
          if (taper[0] > 0 && d < taper[0]) return tuck[0] + ((full - tuck[0]) * d) / taper[0];
          if (taper[1] > 0 && d > p.len - taper[1]) return tuck[1] + ((full - tuck[1]) * (p.len - d)) / taper[1];
          return full;
        };
        let g = offsetVar(pts, s, off);
        // Where a slip road leaves or joins on this side, the lane is that slip road's: it runs on along
        // it, closing in on it, the way an exit lane becomes the ramp. (The map draws the ramp from the
        // middle of the road, so without this the lane would stop dead at the fork.)
        for (const e of [0, 1]) {
          const f = forks[e];
          if (!f || f.side !== side || there[e] > j || taper[e] > 0) continue;
          const b = f.r;
          const q = P.get(b);
          const reach = Math.min(35, q.len * 0.8);
          if (reach < 3) continue;
          const s0 = f.e ? q.len - reach : 0;
          const part = cut(b.g, q.cum, s0, s0 + reach, []);
          const sideB = side * (e ? 1 : -1) * (f.e ? -1 : 1); // the same side, in the slip road's own direction
          const from = Math.abs(full);
          const to = Math.max(0, (b.w - sw) / 2); // inside the slip road's own roadway
          const tail = offsetVar(part.p, part.s, (d) => sideB * (from + ((to - from) * (f.e ? q.len - d : d)) / reach));
          if (e === f.e) {
            // turn it round so that it runs on from this end of the strip
            for (let i = 0, k = tail.length - 2; i < k; i += 2, k -= 2) {
              [tail[i], tail[k]] = [tail[k], tail[i]];
              [tail[i + 1], tail[k + 1]] = [tail[k + 1], tail[i + 1]];
            }
          }
          g = e ? g.concat(tail) : tail.concat(g);
          stats.ramps++;
        }
        strip(r, g, sw, 1);
        stats.strips++;
      }
    }
  }
  // the roadway itself changes width between two pieces: wedges beside the narrower one
  for (const r of car) {
    const p = P.get(r);
    if (p.struct || p.closed || r.rb) continue;
    const wide = [0, 0];
    for (const e of [0, 1]) {
      const nb = p.nb[e];
      if (nb && nb.plain && nb.straight && nb.r.w - r.w >= 0.5) wide[e] = nb.r.w;
    }
    const both = wide[0] > 0 && wide[1] > 0;
    for (const e of [0, 1]) {
      if (!wide[e]) continue;
      const grow = (wide[e] - r.w) / 2;
      const sw = Math.min(r.w, Math.max(1, grow + 0.4));
      const len = Math.min(clamp(grow * 8, 6, 25), p.len * (both ? 0.45 : 0.8));
      if (len < 1.5) continue;
      const s0 = e ? p.len - len : 0;
      const { p: pts, s } = cut(r.g, p.cum, s0, s0 + len, []);
      const inner = r.w / 2 - sw / 2;
      const outer = wide[e] / 2 - sw / 2;
      for (const side of [-1, 1]) {
        const off = (d) => side * (inner + (outer - inner) * (e ? (d - s0) / len : 1 - (d - s0) / len));
        strip(r, offsetVar(pts, s, off), sw, 1);
        stats.wedges++;
      }
    }
  }
  for (const r of car) delete r.tg;
  return { aux, stats, plan: P };
}
