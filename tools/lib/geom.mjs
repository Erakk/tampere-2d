// Small 2D geometry toolkit working on flat coordinate arrays [x0, y0, x1, y1, ...].
// Rings are stored WITHOUT a repeated closing point.

export function isClosed(g) {
  const n = g.length;
  return n >= 8 && g[0] === g[n - 2] && g[1] === g[n - 1];
}

export function openRing(g) {
  return isClosed(g) ? g.slice(0, -2) : g;
}

export function ringArea(r) {
  let a = 0;
  const n = r.length;
  let px = r[n - 2];
  let py = r[n - 1];
  for (let i = 0; i < n; i += 2) {
    a += px * r[i + 1] - r[i] * py;
    px = r[i];
    py = r[i + 1];
  }
  return a / 2;
}

export function bboxOf(g, bb) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  if (bb) [x0, y0, x1, y1] = bb;
  for (let i = 0; i < g.length; i += 2) {
    const x = g[i];
    const y = g[i + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

export function pointInRing(x, y, r) {
  let inside = false;
  const n = r.length;
  let px = r[n - 2];
  let py = r[n - 1];
  for (let i = 0; i < n; i += 2) {
    const cx = r[i];
    const cy = r[i + 1];
    if (cy > y !== py > y && x < ((px - cx) * (y - cy)) / (py - cy) + cx) inside = !inside;
    px = cx;
    py = cy;
  }
  return inside;
}

export function pointInPoly(x, y, rings) {
  if (!pointInRing(x, y, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) if (pointInRing(x, y, rings[i])) return false;
  return true;
}

export function centroid(r) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  const n = r.length;
  let px = r[n - 2];
  let py = r[n - 1];
  for (let i = 0; i < n; i += 2) {
    const x = r[i];
    const y = r[i + 1];
    const c = px * y - x * py;
    a += c;
    cx += (px + x) * c;
    cy += (py + y) * c;
    px = x;
    py = y;
  }
  if (Math.abs(a) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i += 2) {
      sx += r[i];
      sy += r[i + 1];
    }
    return [sx / (n / 2), sy / (n / 2)];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

export function lineLength(g) {
  let l = 0;
  for (let i = 2; i < g.length; i += 2) l += Math.hypot(g[i] - g[i - 2], g[i + 1] - g[i - 1]);
  return l;
}

function clipEdge(r, axis, val, keepGreater) {
  const out = [];
  const n = r.length;
  if (n < 6) return out;
  let px = r[n - 2];
  let py = r[n - 1];
  let pv = axis === 0 ? px : py;
  let pin = keepGreater ? pv >= val : pv <= val;
  for (let i = 0; i < n; i += 2) {
    const x = r[i];
    const y = r[i + 1];
    const cv = axis === 0 ? x : y;
    const cin = keepGreater ? cv >= val : cv <= val;
    if (cin !== pin) {
      if (axis === 0) out.push(val, py + ((val - px) / (x - px)) * (y - py));
      else out.push(px + ((val - py) / (y - py)) * (x - px), val);
    }
    if (cin) out.push(x, y);
    px = x;
    py = y;
    pin = cin;
  }
  return out;
}

// Sutherland-Hodgman clip of a ring against an axis-aligned rectangle. Returns null when empty.
export function clipRing(r, x0, y0, x1, y1, bb) {
  bb = bb || bboxOf(r);
  if (bb[2] < x0 || bb[0] > x1 || bb[3] < y0 || bb[1] > y1) return null;
  if (bb[0] >= x0 && bb[2] <= x1 && bb[1] >= y0 && bb[3] <= y1) return r;
  let o = r;
  if (bb[0] < x0) o = clipEdge(o, 0, x0, true);
  if (bb[2] > x1) o = clipEdge(o, 0, x1, false);
  if (bb[1] < y0) o = clipEdge(o, 1, y0, true);
  if (bb[3] > y1) o = clipEdge(o, 1, y1, false);
  return o.length >= 6 ? o : null;
}

// Clip a polygon (outer ring + holes). Returns null when nothing visible remains.
export function clipPoly(rings, x0, y0, x1, y1) {
  const outer = clipRing(rings[0], x0, y0, x1, y1);
  if (!outer) return null;
  const out = [outer];
  let area = Math.abs(ringArea(outer));
  for (let i = 1; i < rings.length; i++) {
    const h = clipRing(rings[i], x0, y0, x1, y1);
    if (h) {
      out.push(h);
      area -= Math.abs(ringArea(h));
    }
  }
  if (area < 0.05) return null;
  return out;
}

// Douglas-Peucker simplification. closed = ring without repeated end point.
export function simplify(g, tol, closed) {
  const n = g.length / 2;
  if (n <= (closed ? 4 : 2)) return g;
  const keep = new Uint8Array(n);
  const tol2 = tol * tol;
  const stack = [];
  if (closed) {
    // split the ring at its two extreme points to get stable anchors
    let iMin = 0;
    let iMax = 0;
    for (let i = 1; i < n; i++) {
      if (g[i * 2] < g[iMin * 2]) iMin = i;
      if (g[i * 2] > g[iMax * 2]) iMax = i;
    }
    if (iMin === iMax) return g;
    const a = Math.min(iMin, iMax);
    const b = Math.max(iMin, iMax);
    keep[a] = keep[b] = 1;
    stack.push(a, b, b, a + n);
  } else {
    keep[0] = keep[n - 1] = 1;
    stack.push(0, n - 1);
  }
  while (stack.length) {
    const e = stack.pop();
    const s = stack.pop();
    if (e - s < 2) continue;
    const sx = g[(s % n) * 2];
    const sy = g[(s % n) * 2 + 1];
    const ex = g[(e % n) * 2];
    const ey = g[(e % n) * 2 + 1];
    const dx = ex - sx;
    const dy = ey - sy;
    const len2 = dx * dx + dy * dy;
    let worst = -1;
    let wi = -1;
    for (let i = s + 1; i < e; i++) {
      const px = g[(i % n) * 2] - sx;
      const py = g[(i % n) * 2 + 1] - sy;
      let d2;
      if (len2 === 0) d2 = px * px + py * py;
      else {
        let t = (px * dx + py * dy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = px - t * dx;
        const qy = py - t * dy;
        d2 = qx * qx + qy * qy;
      }
      if (d2 > worst) {
        worst = d2;
        wi = i;
      }
    }
    if (worst > tol2) {
      keep[wi % n] = 1;
      stack.push(s, wi, wi, e);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(g[i * 2], g[i * 2 + 1]);
  if (closed && out.length < 6) return g;
  return out;
}

// Stitch way fragments into closed rings (multipolygon assembly).
export function assembleRings(lines) {
  const rings = [];
  const open = [];
  for (const l of lines) {
    if (isClosed(l)) rings.push(l.slice(0, -2));
    else if (l.length >= 4) open.push(l);
  }
  if (!open.length) return rings;
  const key = (x, y) => x + ',' + y;
  const ends = new Map();
  const add = (k, i) => {
    const a = ends.get(k);
    if (a) a.push(i);
    else ends.set(k, [i]);
  };
  open.forEach((l, i) => {
    add(key(l[0], l[1]), i);
    add(key(l[l.length - 2], l[l.length - 1]), i);
  });
  const used = new Uint8Array(open.length);
  for (let i = 0; i < open.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const ring = open[i].slice();
    const sx = ring[0];
    const sy = ring[1];
    for (;;) {
      const ex = ring[ring.length - 2];
      const ey = ring[ring.length - 1];
      if (ex === sx && ey === sy && ring.length >= 8) break;
      const cands = ends.get(key(ex, ey));
      let next = -1;
      if (cands) for (const c of cands) if (!used[c]) {
        next = c;
        break;
      }
      if (next < 0) break;
      used[next] = 1;
      const l = open[next];
      if (l[0] === ex && l[1] === ey) {
        for (let j = 2; j < l.length; j++) ring.push(l[j]);
      } else {
        for (let j = l.length - 4; j >= 0; j -= 2) ring.push(l[j], l[j + 1]);
      }
    }
    if (ring.length >= 8 && ring[0] === ring[ring.length - 2] && ring[1] === ring[ring.length - 1]) {
      rings.push(ring.slice(0, -2));
    }
    // unclosed chains are dropped
  }
  return rings;
}

// Build polygons (outer + holes) from multipolygon members [{role, g}].
export function buildMultipolygon(members) {
  const outerLines = [];
  const innerLines = [];
  for (const m of members) (m.role === 'inner' ? innerLines : outerLines).push(m.g);
  const outers = assembleRings(outerLines).filter((r) => r.length >= 6);
  const inners = assembleRings(innerLines).filter((r) => r.length >= 6);
  const polys = outers.map((o) => ({ rings: [o], bb: bboxOf(o), area: Math.abs(ringArea(o)) }));
  polys.sort((a, b) => a.area - b.area); // smallest containing outer wins
  for (const h of inners) {
    const hx = h[0];
    const hy = h[1];
    for (const p of polys) {
      if (hx < p.bb[0] || hx > p.bb[2] || hy < p.bb[1] || hy > p.bb[3]) continue;
      if (pointInRing(hx, hy, p.rings[0]) || pointInRing(h[2], h[3], p.rings[0])) {
        p.rings.push(h);
        break;
      }
    }
  }
  return polys.map((p) => p.rings);
}

export function segIntersectsRect(ax, ay, bx, by, x0, y0, x1, y1) {
  // Liang-Barsky
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const p = [-dx, dx, -dy, dy];
  const q = [ax - x0, x1 - ax, ay - y0, y1 - ay];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return true;
}

// Deterministic integer hash -> [0, 1)
export function hash2(a, b, seed = 0) {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// Smooth value noise in [0, 1)
export function valueNoise(x, y, seed = 0) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(xi, yi, seed);
  const b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed);
  const d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
